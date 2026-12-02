/** POS sessions (shifts): open with a cash float, close with a cash count, auto-close after 24h, Z report on close. */
const { db, getSettings, nextNumber } = require('./db');
const { HttpError, round2 } = require('./util');
const { can } = require('./perms');
const cur = require('./currency');
const bcrypt = require('bcryptjs');

const SESSION_HOURS = 24;

/** Cash by currency from a request body: { float: {USD: 50, BWP: 100} }, or the older float_usd / float_zar fields. */
function cashFrom(obj, legacyPrefix, data) {
  const src = data && data[obj] && typeof data[obj] === 'object' ? data[obj] : null;
  const out = {};
  if (src) { for (const [k, v] of Object.entries(src)) if (v !== '' && v !== null && v !== undefined) out[String(k).toUpperCase()] = Number(v); }
  else for (const code of ['USD', 'ZAR']) { const v = data && data[`${legacyPrefix}_${code.toLowerCase()}`]; if (v !== undefined && v !== '') out[code] = Number(v); }
  return out;
}
/** Float / counted cash of a stored session as { CODE: amount } (sessions from before multi-currency only have USD and ZAR columns). */
const floatOf = (s) => (s.float_cash ? JSON.parse(s.float_cash) : { USD: s.float_usd, ZAR: s.float_zar });
const countedOf = (s) => (s.counted_cash ? JSON.parse(s.counted_cash) : s.counted_usd !== null && s.counted_usd !== undefined ? { USD: s.counted_usd, ZAR: s.counted_zar } : null);

const getSession = (id) => db.prepare(`SELECT s.*, u.full_name AS cashier, pl.name AS price_list_name, au.full_name AS price_approved_by_name
  FROM pos_sessions s JOIN users u ON u.id = s.user_id LEFT JOIN price_lists pl ON pl.id = s.price_list_id LEFT JOIN users au ON au.id = s.price_approved_by WHERE s.id = ?`).get(id);

/** Price lists a session can be opened with. The default list is what the product prices already are, so it needs no approval. */
const priceListsForSession = () => db.prepare('SELECT id, name, is_default FROM price_lists ORDER BY is_default DESC, name COLLATE NOCASE').all();

let dummyHash;
/** A manager or administrator approves a non-default price list by entering their own username and password. */
function approverFrom(data) {
  const name = String((data && data.approver_username) || '').trim();
  const u = name ? db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(name) : null;
  // always run a bcrypt compare so a wrong username takes as long as a wrong password
  const ok = bcrypt.compareSync(String((data && data.approver_password) || ''), u ? u.password_hash : (dummyHash ||= bcrypt.hashSync('not-a-real-password', 11)));
  if (!u || !ok || !can(u, 'pricelists.approve'))
    throw new HttpError(403, 'Approval failed. A manager or administrator must enter their own username and password.');
  return u;
}

/** The price and cost a product sells at in a session: from its price list when it has one and lists the product, else the product's own (default) price. */
function listPrice(session, product) {
  if (session && session.price_list_id) {
    const i = db.prepare('SELECT price, cost FROM price_list_items WHERE price_list_id = ? AND product_id = ?').get(session.price_list_id, product.id);
    if (i) return { price: i.price, cost: i.cost };
  }
  return { price: product.price, cost: product.cost };
}

/** Close every open session older than SESSION_HOURS, stamped at its exact deadline. Cheap; called on every session/sale request and by a timer. */
function expireSessions() {
  const stale = db.prepare(`SELECT id, datetime(opened_at, '+${SESSION_HOURS} hours') AS deadline FROM pos_sessions
                            WHERE status = 'open' AND datetime(opened_at, '+${SESSION_HOURS} hours') <= datetime('now','localtime')`).all();
  for (const s of stale) {
    try { closeSession(s.id, {}, null, { reason: 'auto', at: s.deadline }); } catch (e) { console.error('Auto-close failed for session', s.id, e.message); }
  }
  return stale.length;
}

function currentSession(userId) {
  expireSessions();
  return db.prepare("SELECT * FROM pos_sessions WHERE user_id = ? AND status = 'open'").get(userId) || null;
}

function openSession(data, user) {
  expireSessions();
  const dl = db.prepare('SELECT id FROM price_lists WHERE is_default = 1').get();
  const wanted = Number(data.price_list_id) || null;
  let listId = null, approver = null;
  if (wanted && !(dl && wanted === dl.id)) {   // anything but the default list needs approval
    if (!db.prepare('SELECT 1 FROM price_lists WHERE id = ?').get(wanted)) throw new HttpError(400, 'That price list no longer exists');
    approver = approverFrom(data);
    listId = wanted;
  }
  const raw = cashFrom('float', 'float', data);
  const float = {};
  for (const c of cur.list(true)) {
    const v = raw[c.code] === undefined ? 0 : raw[c.code];
    if (!(v >= 0) || !Number.isFinite(v)) throw new HttpError(400, `Opening float for ${c.code} must be zero or more`);
    float[c.code] = round2(v);
  }
  if (db.prepare("SELECT 1 FROM pos_sessions WHERE user_id = ? AND status = 'open'").get(user.id))
    throw new HttpError(409, 'You already have an open session');
  const id = db.prepare('INSERT INTO pos_sessions(user_id, float_usd, float_zar, float_cash, price_list_id, price_approved_by) VALUES (?,?,?,?,?,?)').run(user.id, float.USD || 0, float.ZAR || 0, JSON.stringify(float), listId, approver ? approver.id : null).lastInsertRowid;
  return getSession(id);
}

/** Aggregate a session's trading into a report snapshot (kind 'X' = interim, 'Z' = final). */
function computeReport(id, kind) {
  const s = getSession(id);
  if (!s) throw new HttpError(404, 'Session not found');
  const st = getSettings();
  const one = (sql) => db.prepare(sql).get(id);
  const t = one(`SELECT COUNT(*) n, COALESCE(SUM(subtotal),0) subtotal, COALESCE(SUM(discount),0) discount, COALESCE(SUM(total),0) total,
                        COALESCE(SUM(tax),0) tax, COALESCE(SUM(change_usd - change_prepaid),0) change_usd, COALESCE(SUM(change_prepaid),0) change_prepaid, MIN(number) first_sale, MAX(number) last_sale
                 FROM sales WHERE session_id = ? AND status = 'completed'`);
  const v = one("SELECT COUNT(*) n, COALESCE(SUM(total),0) total FROM sales WHERE session_id = ? AND status = 'voided'");
  const items = one("SELECT COALESCE(SUM(i.qty),0) q FROM sale_items i JOIN sales x ON x.id = i.sale_id WHERE x.session_id = ? AND x.status = 'completed'").q;
  const vat = db.prepare(`SELECT i.tax_rate AS rate, ROUND(SUM(i.total - i.tax),2) AS net, ROUND(SUM(i.tax),2) AS tax
                          FROM sale_items i JOIN sales x ON x.id = i.sale_id WHERE x.session_id = ? AND x.status = 'completed' GROUP BY i.tax_rate ORDER BY i.tax_rate DESC`).all(id);
  const payments = db.prepare(`SELECT p.method, p.currency, COUNT(*) AS count, ROUND(SUM(p.tendered),2) AS tendered, ROUND(SUM(p.amount_usd),2) AS usd
                               FROM payments p JOIN sales x ON x.id = p.sale_id WHERE x.session_id = ? AND x.status = 'completed' GROUP BY p.method ORDER BY p.method`).all(id);
  const tend = (m) => (payments.find((p) => p.method === m) || {}).tendered || 0;
  const topups = db.prepare(`SELECT method, currency, COUNT(*) AS count, ROUND(SUM(tendered),2) AS tendered, ROUND(SUM(amount_usd),2) AS usd
                             FROM prepaid_txns WHERE session_id = ? AND type = 'topup' GROUP BY method ORDER BY method`).all(id);
  // cash change handed back, by currency (sales from before change was currency-specific gave it in USD)
  const changeBy = {};
  for (const r of db.prepare(`SELECT COALESCE(currency,'USD') AS code, COALESCE(SUM(COALESCE(change_amount, change_usd - change_prepaid)),0) AS amt
                              FROM sales WHERE session_id = ? AND status = 'completed' GROUP BY COALESCE(currency,'USD')`).all(id)) changeBy[r.code] = round2(r.amt);
  const topCash = (m) => (topups.find((p) => p.method === m) || {}).tendered || 0;   // cash taken for prepaid top-ups is in the drawer too
  // cash drawer, per currency: float + cash taken − change handed out (change is always given in USD)
  const fl = floatOf(s), cn = countedOf(s);
  const codes = [...new Set([...cur.list(true).map((c) => c.code), ...Object.keys(fl), ...payments.filter((p) => /^cash_/.test(p.method)).map((p) => p.currency), ...topups.filter((p) => /^cash_/.test(p.method)).map((p) => p.currency), ...Object.keys(changeBy).filter((k) => changeBy[k] > 0)])];
  const rates = Object.fromEntries(cur.list().map((c) => [c.code, c.rate]));
  const by = codes.map((code) => {
    const c = cur.get(code) || {};
    const float = fl[code] || 0;
    const expected = round2(float + tend('cash_' + code.toLowerCase()) + topCash('cash_' + code.toLowerCase()) - (changeBy[code] || 0));
    const counted = cn ? (cn[code] === undefined ? null : cn[code]) : null;
    return { code, symbol: c.symbol || code, float, expected, counted, variance: counted === null ? null : round2(counted - expected) };
  });
  const get = (code, k) => (by.find((b) => b.code === code) || {})[k];
  const variance_other_usd = cn ? round2(by.filter((b) => b.code !== 'USD' && b.variance !== null).reduce((a, b) => a + b.variance / (rates[b.code] || 1), 0)) : null;
  const counted = !!cn;
  return {
    kind, session_id: s.id, z_number: s.z_number, cashier: s.cashier, opened_at: s.opened_at, closed_at: s.closed_at, close_reason: s.close_reason,
    float_usd: fl.USD || 0, float_zar: fl.ZAR || 0, notes: s.notes,
    price_list: s.price_list_id ? { name: s.price_list_name, approved_by: s.price_approved_by_name } : null,
    sales: t.n, voided: v.n, voided_total: round2(v.total), items: items, first_sale: t.first_sale, last_sale: t.last_sale,
    subtotal: round2(t.subtotal), discount: round2(t.discount), total: round2(t.total), tax: round2(t.tax), net: round2(t.total - t.tax), change_usd: round2(t.change_usd), change_prepaid: round2(t.change_prepaid),
    vat, payments, topups, topup_usd: round2(topups.reduce((a, p) => a + p.usd, 0)),
    cash: {
      by_currency: by, change_by_currency: Object.entries(changeBy).filter(([, v]) => v > 0).map(([code, amount]) => ({ code, amount })),
      // kept for the Z-report list and older consumers
      expected_usd: get('USD', 'expected') || 0, expected_zar: get('ZAR', 'expected') || 0,
      counted_usd: counted ? get('USD', 'counted') : null, counted_zar: counted ? (get('ZAR', 'counted') ?? null) : null,
      variance_usd: counted ? get('USD', 'variance') : null, variance_zar: counted ? (get('ZAR', 'variance') ?? null) : null,
      variance_other_usd,
    },
    business: { name: st.business_name, address: st.business_address, phone: st.business_phone, tin: st.business_tin, vat: st.business_vat },
    generated_at: db.prepare("SELECT datetime('now','localtime') t").get().t,
  };
}

/**
 * Close a session and store its Z report. Manual closes need a cash count; automatic ones do not
 * (the report then shows expected cash only). opts: { reason: 'manual'|'auto', at: 'YYYY-MM-DD HH:MM:SS' }
 */
function closeSession(id, data, user, opts = {}) {
  return db.transaction(() => {
    const s = getSession(id);
    if (!s) throw new HttpError(404, 'Session not found');
    if (s.status === 'closed') throw new HttpError(400, 'This session is already closed');
    if (user && s.user_id !== user.id && !can(user, 'sessions.close_others')) throw new HttpError(403, 'You can only close your own session');
    const reason = opts.reason || 'manual';
    let counted = null;
    if (reason === 'manual') {
      const raw = cashFrom('counted', 'counted', data);
      const need = new Set([...cur.list(true).map((c) => c.code), ...Object.keys(floatOf(s)).filter((k) => floatOf(s)[k] > 0),
        ...db.prepare("SELECT DISTINCT p.currency FROM payments p JOIN sales x ON x.id = p.sale_id WHERE x.session_id = ? AND p.method LIKE 'cash\\_%' ESCAPE '\\'").all(id).map((r) => r.currency),
        ...db.prepare("SELECT DISTINCT currency FROM prepaid_txns WHERE session_id = ? AND type = 'topup' AND method LIKE 'cash\\_%' ESCAPE '\\'").all(id).map((r) => r.currency)]);
      counted = {};
      for (const code of need) {
        const v = raw[code];
        if (v === undefined || !(v >= 0) || !Number.isFinite(v)) throw new HttpError(400, `Enter the counted cash for ${[...need].join(', ')} (0 if none)`);
        counted[code] = round2(v);
      }
    }
    const at = opts.at || db.prepare("SELECT datetime('now','localtime') t").get().t;
    db.prepare(`UPDATE pos_sessions SET status='closed', closed_at=?, closed_by=?, close_reason=?, counted_usd=?, counted_zar=?, counted_cash=?, notes=?, z_number=? WHERE id=?`)
      .run(at, user ? user.id : null, reason, counted ? counted.USD ?? 0 : null, counted ? counted.ZAR ?? 0 : null, counted ? JSON.stringify(counted) : null, String((data && data.notes) || '').trim().slice(0, 500) || null, nextNumber('z', 'Z-'), id);
    const report = computeReport(id, 'Z');
    db.prepare('UPDATE pos_sessions SET report = ? WHERE id = ?').run(JSON.stringify(report), id);
    return report;
  })();
}

/** Stored snapshot for closed sessions (immutable); live X report for open ones. */
function reportFor(id) {
  const s = getSession(id);
  if (!s) throw new HttpError(404, 'Session not found');
  return s.status === 'closed' && s.report ? JSON.parse(s.report) : computeReport(id, 'X');
}

function sessionStatus(userId) {
  const s = currentSession(userId);
  if (!s) return null;
  const remaining = db.prepare(`SELECT CAST(strftime('%s', opened_at, '+${SESSION_HOURS} hours') AS INTEGER) - CAST(strftime('%s','now','localtime') AS INTEGER) AS r FROM pos_sessions WHERE id = ?`).get(s.id).r;
  return { ...getSession(s.id), report: undefined, remaining_sec: remaining, hours: SESSION_HOURS, live: computeReport(s.id, 'X') };
}

module.exports = { priceListsForSession, listPrice, SESSION_HOURS, expireSessions, currentSession, openSession, closeSession, computeReport, reportFor, sessionStatus, getSession };
