/**
 * Kitchen orders. Every sale becomes an order (when the "kitchen orders" setting is on) that moves
 *   Pending -> Processing -> Ready for Collection -> Partially Collected -> Fully Collected
 * Kitchen staff move it to Processing and Ready; the cashier records what the customer collected, per item and quantity.
 * Cancelled means the sale was voided before anything was handed over.
 */
const { db, getSettings, nextNumber } = require('./db');
const { HttpError } = require('./util');

const LABELS = { pending: 'Pending', processing: 'Processing', ready: 'Ready for Collection', partial: 'Partially Collected', collected: 'Fully Collected', cancelled: 'Cancelled' };
const isPaused = (o) => !!o.paused_at && ['pending', 'processing'].includes(o.status);
const labelOf = (o) => (isPaused(o) ? 'On Hold' : LABELS[o.status]);
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const now = () => db.prepare("SELECT datetime('now','localtime') t").get().t;

const enabled = () => getSettings().kitchen_enabled === '1';

function event(orderId, status, userId, note) {
  db.prepare('INSERT INTO kitchen_events(order_id, status, user_id, note) VALUES (?,?,?,?)').run(orderId, status, userId || null, note || null);
}

/** Create the order for a sale (inside the sale's transaction, after its items exist). */
function createForSale(saleId, userId) {
  const number = nextNumber('kitchen', 'K-');
  const id = db.prepare("INSERT INTO kitchen_orders(number, sale_id, status) VALUES (?, ?, 'pending')").run(number, saleId).lastInsertRowid;
  db.prepare(`INSERT INTO kitchen_order_items(order_id, sale_item_id, sku, name, qty)
              SELECT ?, id, sku, name, qty FROM sale_items WHERE sale_id = ? ORDER BY id`).run(id, saleId);
  event(id, 'pending', userId, 'Order placed');
  return { id: Number(id), number };
}

function load(id) {
  const o = db.prepare(`SELECT k.*, s.number AS sale_number, s.work_area, s.created_at AS sold_at, s.total AS sale_total, COALESCE(c.name, 'Walk-in') AS customer, c.phone AS customer_phone, u.full_name AS cashier,
                               (SELECT GROUP_CONCAT(DISTINCT method) FROM payments WHERE sale_id = s.id) AS methods, hu.full_name AS paused_by_name,
                               pu.full_name AS processing_by_name, ru.full_name AS ready_by_name, cu.full_name AS collected_by_name
                        FROM kitchen_orders k JOIN sales s ON s.id = k.sale_id JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id
                        LEFT JOIN users pu ON pu.id = k.processing_by LEFT JOIN users ru ON ru.id = k.ready_by LEFT JOIN users cu ON cu.id = k.collected_by
                        LEFT JOIN users hu ON hu.id = k.paused_by
                        WHERE k.id = ?`).get(id);
  if (!o) throw new HttpError(404, 'Order not found');
  o.paused = isPaused(o);
  o.label = labelOf(o);
  o.items = db.prepare(`SELECT i.id, i.sku, i.name, i.qty, i.collected_qty, x.price, x.total FROM kitchen_order_items i
                        LEFT JOIN sale_items x ON x.id = i.sale_item_id WHERE i.order_id = ? ORDER BY i.id`).all(id);
  return o;
}

function withItems(rows) {
  const items = db.prepare('SELECT id, order_id, sku, name, qty, collected_qty FROM kitchen_order_items WHERE order_id IN (' + (rows.map(() => '?').join(',') || 'NULL') + ') ORDER BY id').all(...rows.map((r) => r.id));
  rows.forEach((r) => { r.paused = isPaused(r); r.label = labelOf(r); r.items = items.filter((i) => i.order_id === r.id); });
  return rows;
}

/** The board: every open order (oldest first) plus the orders fully collected today. */
function board() {
  const base = `SELECT k.*, s.number AS sale_number, s.work_area, COALESCE(c.name, 'Walk-in') AS customer, u.full_name AS cashier,
                       pu.full_name AS processing_by_name, ru.full_name AS ready_by_name
                FROM kitchen_orders k JOIN sales s ON s.id = k.sale_id JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id
                LEFT JOIN users pu ON pu.id = k.processing_by LEFT JOIN users ru ON ru.id = k.ready_by`;
  const open = db.prepare(`${base} WHERE k.status IN ('pending','processing','ready','partial') ORDER BY k.id`).all();
  const done = db.prepare(`${base} WHERE k.status = 'collected' AND date(k.collected_at) = date('now','localtime') ORDER BY k.collected_at DESC LIMIT 30`).all();
  return { open: withItems(open), done: withItems(done), labels: LABELS, now: now() };
}

/** Kitchen staff: Pending -> Processing -> Ready for Collection (one step at a time). */
function setStatus(id, to, user) {
  return db.transaction(() => {
    const o = db.prepare('SELECT * FROM kitchen_orders WHERE id = ?').get(id);
    if (!o) throw new HttpError(404, 'Order not found');
    if (isPaused(o)) throw new HttpError(409, `The order is on hold (${o.pause_reason}). Resume it first.`);
    const ok = (o.status === 'pending' && to === 'processing') || (o.status === 'processing' && to === 'ready');
    if (!ok) throw new HttpError(409, o.status === to ? `The order is already ${LABELS[to]}.` : `An order that is ${LABELS[o.status]} cannot be set to ${LABELS[to] || to}.`);
    if (to === 'processing') db.prepare('UPDATE kitchen_orders SET status = ?, processing_at = ?, processing_by = ? WHERE id = ?').run(to, now(), user.id, id);
    else db.prepare('UPDATE kitchen_orders SET status = ?, ready_at = ?, ready_by = ? WHERE id = ?').run(to, now(), user.id, id);
    event(id, to, user.id);
    return load(id);
  })();
}

/** Kitchen staff put a Pending or Processing order on hold, saying why. It cannot move on until resumed. */
function pause(id, reason, user) {
  const why = String(reason || '').trim().slice(0, 200);
  return db.transaction(() => {
    const o = db.prepare('SELECT * FROM kitchen_orders WHERE id = ?').get(id);
    if (!o) throw new HttpError(404, 'Order not found');
    if (!['pending', 'processing'].includes(o.status)) throw new HttpError(409, `An order that is ${LABELS[o.status]} cannot be paused.`);
    if (o.paused_at) throw new HttpError(409, 'The order is already on hold.');
    if (!why) throw new HttpError(400, 'Enter the reason for holding the order');
    db.prepare('UPDATE kitchen_orders SET paused_at = ?, paused_by = ?, pause_reason = ? WHERE id = ?').run(now(), user.id, why, id);
    event(id, 'paused', user.id, why);
    return load(id);
  })();
}

/** Take an order off hold; it carries on from where it was. */
function resume(id, user) {
  return db.transaction(() => {
    const o = db.prepare('SELECT * FROM kitchen_orders WHERE id = ?').get(id);
    if (!o) throw new HttpError(404, 'Order not found');
    if (!isPaused(o)) throw new HttpError(409, 'The order is not on hold.');
    db.prepare('UPDATE kitchen_orders SET paused_at = NULL, paused_by = NULL, pause_reason = NULL WHERE id = ?').run(id);
    event(id, 'resumed', user.id);
    return load(id);
  })();
}

/**
 * Cashier: record what the customer collected. body: { all: true } collects everything still outstanding;
 * { items: [{ id, qty }] } collects those items (qty defaults to what is left). Anything left over makes the order Partially Collected.
 */
function collect(id, body, user) {
  return db.transaction(() => {
    const o = db.prepare('SELECT * FROM kitchen_orders WHERE id = ?').get(id);
    if (!o) throw new HttpError(404, 'Order not found');
    if (!['ready', 'partial'].includes(o.status)) throw new HttpError(409, o.status === 'collected' ? 'This order has already been fully collected.' : `The order is ${LABELS[o.status]}; it can be collected once it is Ready for Collection.`);
    const items = db.prepare('SELECT * FROM kitchen_order_items WHERE order_id = ?').all(id);
    const take = new Map();
    if (body && body.all) items.forEach((i) => { if (i.qty - i.collected_qty > 0.0005) take.set(i.id, r3(i.qty - i.collected_qty)); });
    else {
      if (!body || !Array.isArray(body.items) || !body.items.length) throw new HttpError(400, 'Tick the items the customer is collecting');
      for (const t of body.items) {
        const it = items.find((i) => i.id === Number(t.id));
        if (!it) throw new HttpError(400, 'That item is not part of this order');
        const left = r3(it.qty - it.collected_qty);
        const q = t.qty === undefined || t.qty === '' || t.qty === null ? left : r3(Number(t.qty));
        if (!(q > 0) || !Number.isFinite(q)) throw new HttpError(400, `Enter a quantity for ${it.name}`);
        if (q > left + 0.0005) throw new HttpError(400, `Only ${left} of ${it.name} is still to be collected`);
        take.set(it.id, (take.get(it.id) || 0) + q);
      }
    }
    if (!take.size) throw new HttpError(409, 'Nothing is outstanding on this order.');
    const upd = db.prepare('UPDATE kitchen_order_items SET collected_qty = ROUND(collected_qty + ?, 3) WHERE id = ?');
    const names = [];
    for (const [iid, q] of take) { upd.run(q, iid); names.push(`${items.find((i) => i.id === iid).name} x${q}`); }
    const left = db.prepare('SELECT COUNT(*) c FROM kitchen_order_items WHERE order_id = ? AND qty - collected_qty > 0.0005').get(id).c;
    if (left === 0) {
      db.prepare("UPDATE kitchen_orders SET status = 'collected', collected_at = ?, collected_by = ? WHERE id = ?").run(now(), user.id, id);
      event(id, 'collected', user.id, `Collected: ${names.join(', ')}`);
    } else {
      db.prepare("UPDATE kitchen_orders SET status = 'partial' WHERE id = ?").run(id);
      event(id, 'partial', user.id, `Collected: ${names.join(', ')}`);
    }
    return load(id);
  })();
}

/** A voided sale cancels its order, unless the customer already took some of it. */
function onVoid(saleId, userId) {
  const o = db.prepare('SELECT * FROM kitchen_orders WHERE sale_id = ?').get(saleId);
  if (!o || o.status === 'cancelled') return;
  const taken = db.prepare('SELECT COALESCE(SUM(collected_qty),0) q FROM kitchen_order_items WHERE order_id = ?').get(o.id).q;
  if (taken > 0) throw new HttpError(400, `Order ${o.number} has already been ${o.status === 'collected' ? 'collected' : 'partly collected'}, so this sale can no longer be voided.`);
  db.prepare("UPDATE kitchen_orders SET status = 'cancelled', paused_at = NULL, paused_by = NULL, pause_reason = NULL WHERE id = ?").run(o.id);
  event(o.id, 'cancelled', userId, 'Sale voided');
}

const orderNumberForSale = (saleId) => (db.prepare('SELECT number FROM kitchen_orders WHERE sale_id = ?').get(saleId) || {}).number || null;

module.exports = { LABELS, enabled, createForSale, load, board, setStatus, pause, resume, collect, onVoid, orderNumberForSale };
