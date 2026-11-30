/** Prepaid customer accounts. The ledger (prepaid_txns) holds signed USD amounts; the balance is their sum and can never go below zero. */
const { db } = require('./db');
const { HttpError, round2, esc, fmtMoney } = require('./util');
const cur = require('./currency');
const { currentSession } = require('./session');

const balance = (customerId) => round2(db.prepare('SELECT COALESCE(SUM(amount_usd),0) b FROM prepaid_txns WHERE customer_id = ?').get(customerId).b);
const account = (customerId) => db.prepare('SELECT * FROM prepaid_accounts WHERE customer_id = ?').get(customerId) || null;

function customerOr404(id) {
  const c = db.prepare('SELECT id, name, phone, active FROM customers WHERE id = ?').get(id);
  if (!c) throw new HttpError(404, 'Customer not found');
  return c;
}

function summary(customerId) {
  const c = customerOr404(customerId);
  const a = account(customerId);
  return { customer: c, account: !!a && !!a.active, balance: a ? balance(customerId) : 0 };
}

function open(customerId, user) {
  const c = customerOr404(customerId);
  if (!c.active) throw new HttpError(400, 'This customer is inactive');
  if (account(customerId)) throw new HttpError(409, 'This customer already has a prepaid account');
  db.prepare('INSERT INTO prepaid_accounts(customer_id, created_by) VALUES (?,?)').run(customerId, user.id);
  return summary(customerId);
}

/** Money received into the account: cash in any active currency or a mobile-money wallet. It is counted in the cashier's session. */
function topup(customerId, body, user) {
  const s = summary(customerId);
  if (!s.account) throw new HttpError(400, 'This customer has no prepaid account. Open one first.');
  const session = currentSession(user.id);
  if (!session) throw new HttpError(409, 'Open a POS session before taking a top-up, so the money is counted in your cash-up.');
  const m = cur.methodInfo(String(body.method || ''));
  if (!m || m.prepaid) throw new HttpError(400, 'Choose how the customer is paying (cash in an active currency, or mobile money)');
  const amount = Number(body.amount);
  if (!(amount > 0) || !Number.isFinite(amount) || amount > 1e9) throw new HttpError(400, 'Enter the amount received');
  const rate = m.currency === 'USD' ? 1 : cur.get(m.currency).rate;
  const phone = String(body.phone || '').replace(/[\s()-]/g, '');
  const reference = String(body.reference || '').trim().slice(0, 60);
  if (m.mobile) {
    if (!/^\+?\d{9,13}$/.test(phone)) throw new HttpError(400, 'Enter a valid mobile number');
    if (!reference) throw new HttpError(400, 'Enter the transaction reference');
  }
  const usd = round2(amount / rate);
  if (!(usd > 0)) throw new HttpError(400, 'That amount is too small to credit');
  const id = db.prepare(`INSERT INTO prepaid_txns(customer_id,type,amount_usd,method,currency,tendered,rate,reference,phone,session_id,user_id,note)
                         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(customerId, 'topup', usd, body.method, m.currency, round2(amount), rate, reference || null, phone || null, session.id, user.id,
      String(body.note || '').trim().slice(0, 200) || null).lastInsertRowid;
  return { id: Number(id), credited_usd: usd, balance: balance(customerId) };
}

/** Manual correction (e.g. a refund handed back, or a mistake). It changes the balance only; it does not move drawer cash. */
function adjust(customerId, body, user) {
  const s = summary(customerId);
  if (!s.account) throw new HttpError(400, 'This customer has no prepaid account');
  const amount = round2(Number(body.amount));
  if (!Number.isFinite(amount) || amount === 0) throw new HttpError(400, 'Enter an amount (use a minus sign to take money off the balance)');
  const note = String(body.note || '').trim().slice(0, 200);
  if (!note) throw new HttpError(400, 'A reason is required');
  if (s.balance + amount < -0.005) throw new HttpError(400, `The balance is only $${fmtMoney(s.balance)}`);
  const id = db.prepare('INSERT INTO prepaid_txns(customer_id,type,amount_usd,user_id,note) VALUES (?,?,?,?,?)').run(customerId, 'adjustment', amount, user.id, note).lastInsertRowid;
  return { id: Number(id), balance: balance(customerId) };
}

/** Called inside the sale transaction: spend the balance (validated against the balance at that moment). */
function spend(customerId, amountUsd, saleId, sessionId, userId) {
  const a = account(customerId);
  if (!a || !a.active) throw new HttpError(400, 'This customer has no active prepaid account');
  const bal = balance(customerId);
  if (amountUsd > bal + 0.005) throw new HttpError(400, `Insufficient prepaid balance (available $${fmtMoney(bal)})`);
  db.prepare("INSERT INTO prepaid_txns(customer_id,type,amount_usd,method,sale_id,session_id,user_id) VALUES (?,?,?,?,?,?,?)")
    .run(customerId, 'payment', -amountUsd, 'prepaid', saleId, sessionId, userId);
}

/** Change from a sale, credited to the account instead of being handed back in cash. */
function creditChange(customerId, amountUsd, saleId, sessionId, userId, saleNumber) {
  db.prepare("INSERT INTO prepaid_txns(customer_id,type,amount_usd,sale_id,session_id,user_id,note) VALUES (?,?,?,?,?,?,?)")
    .run(customerId, 'change', round2(amountUsd), saleId, sessionId, userId, `Change from sale ${saleNumber}`);
}

/** Voiding a sale gives back whatever it took from the prepaid balance, and takes back any change it credited. */
function refundSale(sale, userId) {
  const paid = db.prepare("SELECT COALESCE(SUM(amount_usd),0) a FROM payments WHERE sale_id = ? AND method = 'prepaid'").get(sale.id).a;
  const credited = sale.change_prepaid || 0;
  if (credited > 0 && sale.customer_id) {
    if (balance(sale.customer_id) + round2(paid) - credited < -0.005)
      throw new HttpError(400, `The change from this sale ($${fmtMoney(credited)}) was credited to the customer's prepaid account and has already been spent, so the sale can no longer be voided.`);
    db.prepare("INSERT INTO prepaid_txns(customer_id,type,amount_usd,sale_id,user_id,note) VALUES (?,?,?,?,?,?)")
      .run(sale.customer_id, 'adjustment', -round2(credited), sale.id, userId, `Change credited by sale ${sale.number} taken back (sale voided)`);
  }
  if (paid > 0 && sale.customer_id)
    db.prepare("INSERT INTO prepaid_txns(customer_id,type,amount_usd,sale_id,user_id,note) VALUES (?,?,?,?,?,?)")
      .run(sale.customer_id, 'refund', round2(paid), sale.id, userId, `Sale ${sale.number} voided`);
}

/** 80mm top-up receipt. */
function receiptHtml(txnId, autoPrint) {
  const { page } = require('./render');
  const { getSettings } = require('./db');
  const t = db.prepare(`SELECT t.*, c.name AS customer, u.full_name AS cashier FROM prepaid_txns t JOIN customers c ON c.id = t.customer_id
                        LEFT JOIN users u ON u.id = t.user_id WHERE t.id = ?`).get(txnId);
  if (!t || t.type !== 'topup') throw new HttpError(404, 'Top-up not found');
  const st = getSettings();
  const bal = round2(db.prepare('SELECT COALESCE(SUM(amount_usd),0) b FROM prepaid_txns WHERE customer_id = ? AND id <= ?').get(t.customer_id, t.id).b);
  const row = (a, b, cls = '') => `<div class="r ${cls}"><span>${esc(a)}</span><span>${esc(b)}</span></div>`;
  const body = `<div class="receipt"><div class="c b">${esc(st.business_name)}</div><div class="c">${esc(st.business_address)}</div><div class="c">${esc(st.business_phone)}</div><hr>
    <div class="c b">PREPAID TOP-UP</div><hr>
    ${row('Date', t.created_at)}${row('Customer', t.customer)}${row('Cashier', t.cashier || '')}${row('Receipt', 'TU-' + String(t.id).padStart(6, '0'))}<hr>
    ${row(cur.methodLabel(t.method), `${cur.symbolOf(t.currency)} ${fmtMoney(t.tendered)}`)}
    ${t.currency !== 'USD' ? row(`Rate (1 USD = ${t.rate} ${t.currency})`, '') : ''}${t.reference ? row('Reference', t.reference) : ''}
    ${row('Credited (USD)', '$' + fmtMoney(t.amount_usd), 'big b')}${row('Balance after', '$' + fmtMoney(bal), 'b')}<hr>
    <div class="c">Thank you!</div></div>`;
  return page({ title: 'Prepaid top-up', body, autoPrint, css: '@page{size:80mm auto;margin:0}' });
}

module.exports = { balance, account, summary, open, topup, adjust, spend, creditChange, refundSale, receiptHtml };
