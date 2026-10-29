/** Goods receiving (GRNs), PO close-short and low-stock order suggestions. */
const PDFDocument = require('pdfkit');
const { db, getSettings, nextNumber, moveStock } = require('./db');
const { HttpError, round2, fmtMoney } = require('./util');
const { sendPdf } = require('./pdf');

const round3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const num = (n) => String(Number(Number(n).toFixed(3)));

function loadReceipt(id) {
  const g = db.prepare(`SELECT g.*, s.name AS supplier_name, s.address AS supplier_address, s.phone AS supplier_phone, o.number AS po_number, u.full_name AS received_by
                        FROM goods_receipts g JOIN suppliers s ON s.id = g.supplier_id LEFT JOIN purchase_orders o ON o.id = g.po_id LEFT JOIN users u ON u.id = g.user_id WHERE g.id = ?`).get(id);
  if (!g) throw new HttpError(404, 'Goods received note not found');
  g.items = db.prepare('SELECT i.*, p.sku, p.name, p.unit FROM grn_items i JOIN products p ON p.id = i.product_id WHERE grn_id = ? ORDER BY i.id').all(id);
  return g;
}

/**
 * Receive stock, optionally against a purchase order. Creates a GRN, raises stock, and updates unit cost to the
 * cost actually invoiced. body: { po_id?, supplier_id?, supplier_ref?, notes?, items:[{ po_item_id?, product_id?, qty, cost? }] }
 */
function receiveGoods(body, user) {
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) throw new HttpError(400, 'Add at least one item to receive');
  return db.transaction(() => {
    let po = null;
    let supplierId;
    if (body.po_id) {
      po = db.prepare('SELECT * FROM purchase_orders WHERE id = ?').get(body.po_id);
      if (!po) throw new HttpError(404, 'Purchase order not found');
      if (!['draft', 'ordered', 'partial'].includes(po.status)) throw new HttpError(400, `Purchase order ${po.number} is ${po.status} and cannot be received`);
      supplierId = po.supplier_id;
    } else {
      supplierId = Number(body.supplier_id);
      if (!db.prepare('SELECT 1 FROM suppliers WHERE id = ?').get(supplierId)) throw new HttpError(400, 'Choose a supplier');
    }

    const lines = [];
    const seenPoItems = new Set();
    for (const it of items) {
      const qty = Number(it.qty);
      if (!Number.isFinite(qty) || qty < 0) throw new HttpError(400, 'Invalid quantity');
      if (qty === 0) continue;
      const hasCost = it.cost !== undefined && it.cost !== null && it.cost !== '';
      let cost = hasCost ? Number(it.cost) : undefined;
      let productId, poItem = null;
      if (po) {
        poItem = db.prepare('SELECT i.*, p.name FROM purchase_items i JOIN products p ON p.id = i.product_id WHERE i.id = ? AND i.po_id = ?').get(Number(it.po_item_id), po.id);
        if (!poItem) throw new HttpError(400, 'Line does not belong to this purchase order');
        if (seenPoItems.has(poItem.id)) throw new HttpError(400, 'Duplicate purchase order line');
        seenPoItems.add(poItem.id);
        const remaining = round3(poItem.qty - poItem.received_qty);
        if (qty > remaining + 1e-9) throw new HttpError(400, `Cannot receive ${num(qty)} of ${poItem.name}: only ${num(remaining)} still outstanding`);
        productId = poItem.product_id;
        if (cost === undefined) cost = poItem.cost;
      } else {
        productId = Number(it.product_id);
        if (!db.prepare('SELECT 1 FROM products WHERE id = ?').get(productId)) throw new HttpError(400, 'Unknown product');
        if (cost === undefined) throw new HttpError(400, 'Enter the unit cost for every item');
      }
      if (!Number.isFinite(cost) || cost < 0) throw new HttpError(400, 'Invalid unit cost');
      lines.push({ productId, poItem, qty, cost });
    }
    if (!lines.length) throw new HttpError(400, 'Enter a quantity for at least one item');

    const number = nextNumber('grn', 'GRN-');
    const total = round2(lines.reduce((a, l) => a + l.qty * l.cost, 0));
    const gid = db.prepare('INSERT INTO goods_receipts(number,po_id,supplier_id,supplier_ref,notes,total,user_id) VALUES (?,?,?,?,?,?,?)')
      .run(number, po ? po.id : null, supplierId, String(body.supplier_ref || '').trim().slice(0, 80) || null, String(body.notes || '').trim().slice(0, 500) || null, total, user.id).lastInsertRowid;
    const ins = db.prepare('INSERT INTO grn_items(grn_id,product_id,po_item_id,qty,cost) VALUES (?,?,?,?,?)');
    for (const l of lines) {
      ins.run(gid, l.productId, l.poItem ? l.poItem.id : null, l.qty, l.cost);
      moveStock({ productId: l.productId, type: 'purchase', qty: l.qty, reference: number, note: body.supplier_ref ? `Supplier ref ${String(body.supplier_ref).slice(0, 80)}` : null, userId: user.id });
      db.prepare('UPDATE products SET cost = ? WHERE id = ?').run(l.cost, l.productId);
      if (l.poItem) db.prepare('UPDATE purchase_items SET received_qty = received_qty + ? WHERE id = ?').run(l.qty, l.poItem.id);
    }
    if (po) {
      const open = db.prepare('SELECT COUNT(*) c FROM purchase_items WHERE po_id = ? AND received_qty < qty - 0.0000001').get(po.id).c;
      db.prepare("UPDATE purchase_orders SET status = ?, received_at = datetime('now','localtime') WHERE id = ?").run(open ? 'partial' : 'received', po.id);
    }
    return loadReceipt(gid);
  })();
}

/** Stop waiting for the balance of a partially received order. */
function closeShort(poId) {
  const po = db.prepare('SELECT status FROM purchase_orders WHERE id = ?').get(poId);
  if (!po) throw new HttpError(404, 'Purchase order not found');
  if (po.status !== 'partial') throw new HttpError(400, 'Only partially received orders can be closed short');
  db.prepare("UPDATE purchase_orders SET status = 'received', short_closed = 1 WHERE id = ?").run(poId);
}

/** Low-stock products grouped by supplier, net of stock already on order. */
function suggestOrders() {
  const rows = db.prepare(`
    SELECT p.id AS product_id, p.sku, p.name, p.stock, p.reorder_level, p.cost, s.id AS supplier_id, s.name AS supplier,
           COALESCE((SELECT SUM(i.qty - i.received_qty) FROM purchase_items i JOIN purchase_orders o ON o.id = i.po_id
                     WHERE i.product_id = p.id AND o.status IN ('ordered','partial')), 0) AS on_order
    FROM products p JOIN suppliers s ON s.id = p.supplier_id
    WHERE p.active = 1 AND s.active = 1 AND p.stock <= p.reorder_level ORDER BY s.name, p.name`).all();
  const bySupplier = new Map();
  for (const r of rows) {
    const qty = Math.ceil(r.reorder_level * 2 - r.stock - r.on_order);
    if (qty <= 0) continue;
    if (!bySupplier.has(r.supplier_id)) bySupplier.set(r.supplier_id, { supplier_id: r.supplier_id, supplier: r.supplier, items: [] });
    bySupplier.get(r.supplier_id).items.push({ product_id: r.product_id, sku: r.sku, name: r.name, stock: r.stock, on_order: r.on_order, qty, cost: r.cost });
  }
  return [...bySupplier.values()];
}

function grnPdf(res, g) {
  const st = getSettings();
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Goods Received Note ${g.number}` } });
  const left = 40, W = doc.page.width - 80, BRAND = '#1d4ed8', INK = '#1f2933', MUTED = '#6b7280';
  doc.font('Helvetica-Bold').fontSize(17).fillColor(BRAND).text('GOODS RECEIVED NOTE', left, 40, { width: W, align: 'right' });
  doc.font('Helvetica-Bold').fontSize(14).fillColor(INK).text(st.business_name, left, 40, { width: W / 2 });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(st.business_address || '', left, doc.y, { width: W / 2 });
  doc.fillColor(INK);
  [['GRN No', g.number], ['Date', g.received_at], ['Purchase order', g.po_number || 'Direct receipt'], ['Supplier ref', g.supplier_ref || '—'], ['Received by', g.received_by || '—']].forEach(([k, v], i) => {
    doc.font('Helvetica-Bold').fontSize(9).text(k, left + W / 2, 64 + i * 13, { width: 100 });
    doc.font('Helvetica').text(String(v), left + W / 2 + 100, 64 + i * 13, { width: W / 2 - 100, align: 'right' });
  });
  doc.y = 140;
  doc.font('Helvetica-Bold').fontSize(9).fillColor(INK).text('SUPPLIER', left, doc.y);
  doc.font('Helvetica').text(g.supplier_name);
  doc.fillColor(MUTED).text([g.supplier_address, g.supplier_phone].filter(Boolean).join('  •  '));
  doc.moveDown();
  const cols = [{ l: 'SKU', w: 0.17, a: 'left' }, { l: 'Item', w: 0.41, a: 'left' }, { l: 'Qty received', w: 0.12, a: 'right' }, { l: 'Unit cost', w: 0.14, a: 'right' }, { l: 'Line total', w: 0.16, a: 'right' }];
  const th = () => {
    const y = doc.y;
    doc.save().rect(left, y, W, 18).fill(BRAND).restore();
    let x = left;
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#fff');
    cols.forEach((c) => { doc.text(c.l, x + 4, y + 5, { width: W * c.w - 8, align: c.a, lineBreak: false }); x += W * c.w; });
    doc.y = y + 18;
  };
  th();
  g.items.forEach((i, idx) => {
    if (doc.y > doc.page.height - 170) { doc.addPage(); th(); }
    const y = doc.y;
    if (idx % 2) doc.save().rect(left, y, W, 18).fill('#f9fafb').restore();
    let x = left;
    doc.font('Helvetica').fontSize(8.5).fillColor(INK);
    [i.sku, i.name, `${num(i.qty)} ${i.unit}`, fmtMoney(i.cost), fmtMoney(i.qty * i.cost)].forEach((v, k) => { doc.text(v, x + 4, y + 5, { width: W * cols[k].w - 8, align: cols[k].a, lineBreak: false }); x += W * cols[k].w; });
    doc.y = y + 18;
  });
  doc.moveDown();
  doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(`Total value received: $${fmtMoney(g.total)}`, left, doc.y, { width: W, align: 'right' });
  if (g.notes) doc.moveDown().font('Helvetica').fontSize(9).fillColor(MUTED).text(`Notes: ${g.notes}`, left, doc.y, { width: W });
  const sy = Math.max(doc.y + 50, 640);
  doc.save().lineWidth(0.5).strokeColor('#9ca3af');
  doc.moveTo(left, sy).lineTo(left + 200, sy).stroke(); doc.moveTo(left + W - 200, sy).lineTo(left + W, sy).stroke(); doc.restore();
  doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text('Received by (signature)', left, sy + 4).text('Delivered by (signature)', left + W - 200, sy + 4);
  sendPdf(res, `${g.number}.pdf`, doc);
}

module.exports = { receiveGoods, loadReceipt, closeShort, suggestOrders, grnPdf };
