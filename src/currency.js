/** Currencies: USD is the base; other currencies carry an administrator-set rate (units per 1 USD). */
const { db } = require('./db');
const { HttpError, round2 } = require('./util');

const list = (activeOnly) => db.prepare(`SELECT code,name,symbol,rate,active,updated_at FROM currencies ${activeOnly ? 'WHERE active = 1' : ''}
                                         ORDER BY (code = 'USD') DESC, code`).all();
const get = (code) => db.prepare('SELECT * FROM currencies WHERE code = ?').get(String(code || '').toUpperCase());

/** Rates of the active currencies at this moment: { USD: 1, ZAR: 18.5, ... } (snapshotted onto each sale). */
const activeRates = () => Object.fromEntries(list(true).map((c) => [c.code, c.rate]));

/** Display amount with the currency's symbol, e.g. "P 13.50". Unknown codes fall back to the code itself. */
function money(amount, code) {
  return `${symbolOf(code)} ${require('./util').fmtMoney(amount)}`;
}

const symbolOf = (code) => (get(code) || {}).symbol || code;

/** Payment methods for a given currency code, and the reverse. Mobile money is USD only. */
const cashMethod = (code) => 'cash_' + code.toLowerCase();
function methodInfo(method) {
  if (['ecocash', 'onemoney', 'innbucks'].includes(method)) return { currency: 'USD', cash: false, mobile: true };
  if (method === 'prepaid') return { currency: 'USD', cash: false, prepaid: true };
  const m = /^cash_([a-z]{3})$/.exec(method);
  if (!m) return null;
  const c = get(m[1]);
  return c && c.active ? { currency: c.code, cash: true } : null;
}
function methodLabel(method) {
  const m = /^cash_([a-z]{3})$/.exec(method);
  if (m) return `Cash (${m[1].toUpperCase()})`;
  return { ecocash: 'EcoCash', onemoney: 'OneMoney', innbucks: 'InnBucks', prepaid: 'Prepaid account' }[method] || method;
}

/** The per-sale rate snapshot (older sales only recorded the ZAR rate). */
function saleRates(sale) {
  if (sale.rates) { try { return JSON.parse(sale.rates); } catch { /* fall through */ } }
  return { USD: 1, ZAR: sale.zar_rate };
}

function clean(data, creating) {
  const out = {};
  if (creating) {
    out.code = String(data.code || '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(out.code)) throw new HttpError(400, 'Currency code must be 3 letters (ISO 4217), e.g. BWP');
  }
  if (creating || data.name !== undefined) { out.name = String(data.name || '').trim().slice(0, 60); if (!out.name) throw new HttpError(400, 'Currency name is required'); }
  if (creating || data.symbol !== undefined) { out.symbol = String(data.symbol || '').trim().slice(0, 6) || out.code; }
  if (creating || data.rate !== undefined) {
    out.rate = Number(data.rate);
    if (!(out.rate > 0) || !Number.isFinite(out.rate) || out.rate > 1e9) throw new HttpError(400, 'Exchange rate must be a positive number (units of this currency per 1 USD)');
    out.rate = Math.round(out.rate * 1e6) / 1e6;
  }
  if (data.active !== undefined) out.active = data.active === true || data.active === 1 || data.active === '1' ? 1 : 0;
  return out;
}

function create(data) {
  const c = clean(data, true);
  if (get(c.code)) throw new HttpError(409, `${c.code} already exists`);
  db.prepare('INSERT INTO currencies(code,name,symbol,rate) VALUES (?,?,?,?)').run(c.code, c.name, c.symbol, c.rate);
  return get(c.code);
}

function update(code, data) {
  const cur = get(code);
  if (!cur) throw new HttpError(404, 'Currency not found');
  const c = clean(data, false);
  if (cur.code === 'USD') {
    if (c.rate !== undefined && c.rate !== 1) throw new HttpError(400, 'USD is the base currency and its rate is always 1');
    if (c.active === 0) throw new HttpError(400, 'USD cannot be switched off');
  }
  const m = { ...cur, ...c };
  db.prepare("UPDATE currencies SET name=?, symbol=?, rate=?, active=?, updated_at=datetime('now','localtime') WHERE code=?")
    .run(m.name, m.symbol, m.rate, m.active, cur.code);
  return get(cur.code);
}

/** A currency that was never used can be deleted; otherwise it must be deactivated (history keeps referring to it). */
function remove(code) {
  const cur = get(code);
  if (!cur) throw new HttpError(404, 'Currency not found');
  if (cur.code === 'USD') throw new HttpError(400, 'USD is the base currency and cannot be removed');
  const used = db.prepare('SELECT 1 FROM payments WHERE currency = ? LIMIT 1').get(cur.code)
    || db.prepare('SELECT 1 FROM pos_sessions WHERE float_cash LIKE ? OR counted_cash LIKE ? LIMIT 1').get(`%"${cur.code}"%`, `%"${cur.code}"%`)
    || (cur.code === 'ZAR' && db.prepare('SELECT 1 FROM pos_sessions LIMIT 1').get());
  if (used) throw new HttpError(409, `${cur.code} has been used in transactions, so it cannot be deleted. Switch it off instead.`);
  db.prepare('DELETE FROM currencies WHERE code = ?').run(cur.code);
  return { deleted: true };
}

module.exports = { list, get, activeRates, money, symbolOf, cashMethod, methodInfo, methodLabel, saleRates, create, update, remove, round2 };
