/**
 * Receipt verification. Every sales receipt carries a code that only this system can produce (an HMAC of the receipt's
 * number, time, total and the business TIN, keyed with the server's secret) and a QR code that opens a public page
 * confirming the receipt is genuine. Nothing extra is stored: the code is recomputed from the sale when checked.
 */
const crypto = require('crypto');
const { db, getSecret, getSettings } = require('./db');
const { esc, fmtMoney } = require('./util');

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';   // no look-alike characters

function code(sale, tin) {
  const msg = ['R', sale.number, sale.created_at, Number(sale.total).toFixed(2), tin || ''].join('|');
  const h = crypto.createHmac('sha256', getSecret()).update(msg).digest();
  let out = '';
  for (let i = 0; i < 12; i++) out += ALPHABET[h[i] % 32];
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}`;
}

/** Public base address for the QR code: the "public web address" setting if the administrator set one, else the address this request came in on. */
function origin(req) {
  const configured = String(getSettings().public_url || '').trim().replace(/\/+$/, '');
  return configured || `${req.protocol}://${req.get('host')}`;
}

/** Stamp a new sale with its code. The code is stored so it never changes (even if the business TIN is edited later) and can be searched. */
function assign(saleId) {
  const s = db.prepare('SELECT number, created_at, total FROM sales WHERE id = ?').get(saleId);
  db.prepare('UPDATE sales SET verify_code = ? WHERE id = ?').run(code(s, getSettings().business_tin), saleId);
}
/** Codes for sales made before codes were stored. */
function backfill() {
  const rows = db.prepare('SELECT id FROM sales WHERE verify_code IS NULL').all();
  if (rows.length) db.transaction(() => rows.forEach((r) => assign(r.id)))();
}
/** Turn what a cashier typed (any case, with or without dashes/spaces) into the printed format, or null. */
function normalise(input) {
  const t = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return t.length === 12 ? `${t.slice(0, 4)}-${t.slice(4, 8)}-${t.slice(8, 12)}` : null;
}
/** Id of the sale carrying this code, or null. */
function findByCode(input) {
  const c = normalise(input);
  const r = c && db.prepare('SELECT id FROM sales WHERE verify_code = ?').get(c);
  return r ? r.id : null;
}

/** { code, url } for a loaded sale. */
function forSale(sale, base) {
  const c = sale.verify_code || code(sale, sale.settings.business_tin);
  return { code: c, url: `${base}/verify/${encodeURIComponent(sale.number)}/${c}` };
}

/** Check a code. Returns the minimal public facts about the receipt, or null if it does not match (all failures look the same). */
function check(number, given) {
  const s = db.prepare('SELECT number, created_at, total, status, verify_code FROM sales WHERE number = ?').get(String(number || '').slice(0, 30));
  if (!s) return null;
  const st = getSettings();
  const want = Buffer.from(s.verify_code || code(s, st.business_tin));
  const got = Buffer.from(String(given || '').toUpperCase().slice(0, 40));
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  return { number: s.number, date: s.created_at, total: s.total, status: s.status, business: st.business_name };
}

function page(result) {
  const ok = !!result;
  const voided = ok && result.status === 'voided';
  const body = ok
    ? `<div class="badge ${voided ? 'warn' : 'ok'}">${voided ? '⚠ Genuine receipt — VOIDED' : '✓ Genuine receipt'}</div>
       <p>${voided ? 'This receipt was issued by the business below but the sale has since been cancelled.' : 'This receipt was issued by the business below.'}</p>
       <dl><dt>Business</dt><dd>${esc(result.business)}</dd><dt>Receipt number</dt><dd>${esc(result.number)}</dd>
       <dt>Date</dt><dd>${esc(result.date)}</dd><dt>Total (USD)</dt><dd>$${fmtMoney(result.total)}</dd></dl>`
    : `<div class="badge bad">✗ Could not be verified</div>
       <p>This receipt number and code do not match any receipt issued by this system. It may be forged or altered. Check the code printed on the receipt, or contact the business.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Receipt verification</title><style>
body{margin:0;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f6efdc;color:#1f2937;display:grid;place-items:center;min-height:100vh;padding:16px}
.card{background:#fff;max-width:420px;width:100%;border-radius:12px;padding:24px;box-shadow:0 4px 18px rgba(0,0,0,.12)}
h1{font-size:15px;margin:0 0 14px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:.06em}
.badge{font-weight:700;font-size:20px;padding:12px 14px;border-radius:10px;margin-bottom:12px}
.ok{background:#dcfce7;color:#15803d}.warn{background:#fef3c7;color:#b45309}.bad{background:#fee2e2;color:#b91c1c}
dl{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;margin:0}dt{color:#6b7280}dd{margin:0;font-weight:600;text-align:right}
</style></head><body><div class="card"><h1>Receipt verification</h1>${body}</div></body></html>`;
}

module.exports = { code, forSale, check, page, origin, assign, backfill, normalise, findByCode };
