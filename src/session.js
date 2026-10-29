/** POS sessions (shifts): open with a cash float, close with a cash count, auto-close after 24h, Z report on close. */
const { db, getSettings, nextNumber } = require('./db');
const { HttpError, round2 } = require('./util');
const { can } = require('./perms');

const SESSION_HOURS = 24;

const getSession = (id) => db.prepare('SELECT s.*, u.full_name AS cashier FROM pos_sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?').get(id);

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
  const fusd = round2(Number(data.float_usd) || 0);
  const fzar = round2(Number(data.float_zar) || 0);
  if (fusd < 0 || fzar < 0) throw new HttpError(400, 'Opening float cannot be negative');
  if (db.prepare("SELECT 1 FROM pos_sessions WHERE user_id = ? AND status = 'open'").get(user.id))
    throw new HttpError(409, 'You already have an open session');
  const id = db.prepare('INSERT INTO pos_sessions(user_id, float_usd, float_zar) VALUES (?,?,?)').run(user.id, fusd, fzar).lastInsertRowid;
  return getSession(id);
}

/** Aggregate a session's trading into a report snapshot (kind 'X' = interim, 'Z' = final). */
function computeReport(id, kind) {
  const s = getSession(id);
  if (!s) throw new HttpError(404, 'Session not found');
  const st = getSettings();
  const one = (sql) => db.prepare(sql).get(id);
  const t = one(`SELECT COUNT(*) n, COALESCE(SUM(subtotal),0) subtotal, COALESCE(SUM(discount),0) discount, COALESCE(SUM(total),0) total,
                        COALESCE(SUM(tax),0) tax, COALESCE(SUM(change_usd),0) change_usd, MIN(number) first_sale, MAX(number) last_sale
                 FROM sales WHERE session_id = ? AND status = 'completed'`);
  const v = one("SELECT COUNT(*) n, COALESCE(SUM(total),0) total FROM sales WHERE session_id = ? AND status = 'voided'");
  const items = one("SELECT COALESCE(SUM(i.qty),0) q FROM sale_items i JOIN sales x ON x.id = i.sale_id WHERE x.session_id = ? AND x.status = 'completed'").q;
  const vat = db.prepare(`SELECT i.tax_rate AS rate, ROUND(SUM(i.total - i.tax),2) AS net, ROUND(SUM(i.tax),2) AS tax
                          FROM sale_items i JOIN sales x ON x.id = i.sale_id WHERE x.session_id = ? AND x.status = 'completed' GROUP BY i.tax_rate ORDER BY i.tax_rate DESC`).all(id);
  const payments = db.prepare(`SELECT p.method, p.currency, COUNT(*) AS count, ROUND(SUM(p.tendered),2) AS tendered, ROUND(SUM(p.amount_usd),2) AS usd
                               FROM payments p JOIN sales x ON x.id = p.sale_id WHERE x.session_id = ? AND x.status = 'completed' GROUP BY p.method ORDER BY p.method`).all(id);
  const tend = (m) => (payments.find((p) => p.method === m) || {}).tendered || 0;
  // cash drawer: float + cash taken − change handed out (change is always given in USD)
  const expUsd = round2(s.float_usd + tend('cash_usd') - t.change_usd);
  const expZar = round2(s.float_zar + tend('cash_zar'));
  const counted = s.counted_usd !== null && s.counted_usd !== undefined;
  return {
    kind, session_id: s.id, z_number: s.z_number, cashier: s.cashier, opened_at: s.opened_at, closed_at: s.closed_at, close_reason: s.close_reason,
    float_usd: s.float_usd, float_zar: s.float_zar, notes: s.notes,
    sales: t.n, voided: v.n, voided_total: round2(v.total), items: items, first_sale: t.first_sale, last_sale: t.last_sale,
    subtotal: round2(t.subtotal), discount: round2(t.discount), total: round2(t.total), tax: round2(t.tax), net: round2(t.total - t.tax), change_usd: round2(t.change_usd),
    vat, payments,
    cash: {
      expected_usd: expUsd, expected_zar: expZar,
      counted_usd: counted ? s.counted_usd : null, counted_zar: counted ? s.counted_zar : null,
      variance_usd: counted ? round2(s.counted_usd - expUsd) : null, variance_zar: counted ? round2(s.counted_zar - expZar) : null,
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
    let cu = null, cz = null;
    if (reason === 'manual') {
      cu = Number(data.counted_usd); cz = Number(data.counted_zar);
      if (!(cu >= 0) || !(cz >= 0)) throw new HttpError(400, 'Enter the counted cash for both USD and ZAR (0 if none)');
      cu = round2(cu); cz = round2(cz);
    }
    const at = opts.at || db.prepare("SELECT datetime('now','localtime') t").get().t;
    db.prepare(`UPDATE pos_sessions SET status='closed', closed_at=?, closed_by=?, close_reason=?, counted_usd=?, counted_zar=?, notes=?, z_number=? WHERE id=?`)
      .run(at, user ? user.id : null, reason, cu, cz, String((data && data.notes) || '').trim().slice(0, 500) || null, nextNumber('z', 'Z-'), id);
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

module.exports = { SESSION_HOURS, expireSessions, currentSession, openSession, closeSession, computeReport, reportFor, sessionStatus, getSession };
