const crypto = require('crypto');
const { db, getSettings, nextNumber, moveStock, getSecret } = require('./db');
const { HttpError, round2 } = require('./util');
const { currentSession, listPrice } = require('./session');
const { can } = require('./perms');

const cur = require('./currency');
const prepaid = require('./prepaid');
const verify = require('./verify');
const kitchen = require('./kitchen');

/** Everything needed to print a receipt / invoice for a sale. */
function loadSale(id) {
  const s = db.prepare(`
    SELECT s.*, u.full_name AS cashier, c.name AS customer_name, c.phone AS customer_phone, c.address AS customer_address,
           c.tin AS customer_tin, c.vat_number AS customer_vat, vu.full_name AS voided_by_name
    FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN users vu ON vu.id = s.voided_by WHERE s.id = ?`).get(id);
  if (!s) throw new HttpError(404, 'Sale not found');
  s.items = db.prepare('SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id').all(id);
  s.payments = db.prepare('SELECT * FROM payments WHERE sale_id = ? ORDER BY id').all(id);
  s.invoice = db.prepare('SELECT * FROM fiscal_invoices WHERE sale_id = ?').get(id) || null;
  s.settings = getSettings();
  s.rates = cur.saleRates(s);
  s.currency = s.currency || 'USD';
  s.order_number = kitchen.orderNumberForSale(id);
  s.currencies = Object.fromEntries(cur.list().map((c) => [c.code, c.symbol]));
  s.vat = {};
  for (const i of s.items) {
    const v = (s.vat[i.tax_rate] ||= { net: 0, tax: 0 });
    v.tax = round2(v.tax + i.tax);
    v.net = round2(v.net + i.total - i.tax);
  }
  return s;
}

/**
 * Create a sale. Prices, tax and totals are always computed from the database, never trusted from the client.
 * body: { customer_id?, discount?, items:[{product_id, qty}], payments:[{method, amount, reference?, phone?}] }
 */
function createSale(body, user) {
  const settings = getSettings();
  const rates = cur.activeRates();   // snapshot: every active currency's rate at the moment of sale
  if (!Array.isArray(body.items) || !body.items.length) throw new HttpError(400, 'The cart is empty');
  if (!Array.isArray(body.payments) || !body.payments.length) throw new HttpError(400, 'At least one payment is required');

  const session = currentSession(user.id);
  if (!session) throw new HttpError(409, 'No open POS session. Open a session before selling.');

  return db.transaction(() => {
    // merge duplicate product lines
    const qtyById = new Map();
    for (const it of body.items) {
      const qty = Number(it.qty);
      const pid = Number(it.product_id);
      if (!Number.isInteger(pid) || !(qty > 0) || !Number.isFinite(qty)) throw new HttpError(400, 'Invalid cart line');
      qtyById.set(pid, (qtyById.get(pid) || 0) + qty);
    }
    const lines = [];
    for (const [pid, qty] of qtyById) {
      const p = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(pid);
      if (!p) throw new HttpError(400, 'A product in the cart is no longer available');
      if (settings.allow_negative_stock !== '1' && p.stock < qty)
        throw new HttpError(400, `Insufficient stock for ${p.name} (available: ${p.stock})`);
      const lp = listPrice(session, p);   // the session's price list (approved when the session was opened), else the product's own price
      lines.push({ p, qty, price: lp.price, cost: lp.cost, gross: round2(lp.price * qty) });
    }
    const subtotal = round2(lines.reduce((a, l) => a + l.gross, 0));

    let discount = round2(Number(body.discount) || 0);
    if (discount < 0 || discount > subtotal) throw new HttpError(400, 'Invalid discount');
    const maxPct = Number(settings.max_cashier_discount_pct) || 0;
    if (discount > 0 && !can(user, 'pos.discount')) throw new HttpError(403, 'You are not allowed to give discounts');
    if (subtotal > 0 && !can(user, 'pos.discount_unlimited') && (discount / subtotal) * 100 > maxPct + 1e-9)
      throw new HttpError(403, `Your maximum discount is ${maxPct}%`);

    // allocate the discount across lines proportionally; the last line absorbs the rounding remainder
    let left = discount;
    lines.forEach((l, idx) => {
      l.discount = idx === lines.length - 1 ? left : round2(discount * (l.gross / subtotal));
      left = round2(left - l.discount);
      l.total = round2(l.gross - l.discount);
      l.tax = round2((l.total * l.p.tax_rate) / (100 + l.p.tax_rate));
    });
    const total = round2(lines.reduce((a, l) => a + l.total, 0));
    const tax = round2(lines.reduce((a, l) => a + l.tax, 0));

    // payments
    const pays = body.payments.map((p) => {
      const m = cur.methodInfo(p.method);
      if (!m) throw new HttpError(400, 'Unsupported payment method, or that currency is switched off');
      const amount = Number(p.amount);
      if (!(amount > 0) || !Number.isFinite(amount)) throw new HttpError(400, 'Invalid payment amount');
      const r = rates[m.currency];
      const phone = String(p.phone || '').replace(/[\s()-]/g, '');
      const reference = String(p.reference || '').trim().slice(0, 60);
      if (m.mobile) {
        if (!/^\+?\d{9,13}$/.test(phone)) throw new HttpError(400, `Enter a valid mobile number for ${p.method}`);
        if (!reference) throw new HttpError(400, `Enter the transaction reference for ${p.method}`);
      }
      if (m.prepaid && !can(user, 'prepaid.pay')) throw new HttpError(403, 'You are not allowed to accept prepaid balances');
      return { method: p.method, currency: m.currency, tendered: round2(amount), rate: r, amount_usd: round2(amount / r), reference: reference || null, phone: phone || null, cash: m.cash, prepaid: !!m.prepaid };
    });
    const paid = round2(pays.reduce((a, p) => a + p.amount_usd, 0));
    if (paid < total - 0.005) throw new HttpError(400, `Payment is short by $${round2(total - paid).toFixed(2)}`);
    const change = round2(Math.max(paid - total, 0));
    const cashPaid = round2(pays.filter((p) => p.cash).reduce((a, p) => a + p.amount_usd, 0));
    if (change > 0.005 && cashPaid + 0.005 < change)
      throw new HttpError(400, 'Mobile money and prepaid payments cannot exceed the amount due (no change can be given)');

    let customerId = null;
    if (body.customer_id) {
      const c = db.prepare('SELECT id FROM customers WHERE id = ? AND active = 1').get(body.customer_id);
      if (!c) throw new HttpError(400, 'Customer not found');
      customerId = c.id;
    }

    // optionally credit the change to the customer's prepaid account instead of handing it back
    const toPrepaid = !!body.change_to_prepaid && change > 0.005;
    if (toPrepaid) {
      if (!can(user, 'prepaid.topup')) throw new HttpError(403, 'You are not allowed to credit a prepaid account');
      if (!customerId) throw new HttpError(400, 'Choose the customer whose prepaid account should receive the change');
      const a = prepaid.account(customerId);
      if (!a || !a.active) throw new HttpError(400, 'This customer has no prepaid account. Open one first.');
    }
    const prepaidUsd = round2(pays.filter((p) => p.prepaid).reduce((a, p) => a + p.amount_usd, 0));
    if (prepaidUsd > 0 && !customerId) throw new HttpError(400, 'Choose the customer whose prepaid account is being used');

    // the sale's display currency: the currency everything was paid in (a single foreign currency), otherwise USD.
    // Cash change is handed back in that currency, so the drawer and the receipt agree.
    const payCurrencies = new Set(pays.map((p) => p.currency));
    const saleCurrency = payCurrencies.size === 1 ? [...payCurrencies][0] : 'USD';
    const cashChangeUsd = toPrepaid ? 0 : change;
    let changeAmount = cashChangeUsd;
    if (saleCurrency !== 'USD' && cashChangeUsd > 0) {
      const paidIn = round2(pays.reduce((a, p) => a + p.tendered, 0));
      changeAmount = round2(Math.max(paidIn - round2(total * rates[saleCurrency]), 0));
    }

    if (user.role === 'cashier' && !user.work_area) throw new HttpError(400, 'Sign out and sign in again, choosing your Restaurant/Work Area');
    const number = nextNumber('sale', 'S-');
    const saleId = db.prepare(
      'INSERT INTO sales(number,customer_id,user_id,session_id,subtotal,discount,total,tax,zar_rate,change_usd,rates,change_prepaid,currency,change_amount,work_area) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).run(number, customerId, user.id, session.id, subtotal, discount, total, tax, rates.ZAR || 0, change, JSON.stringify(rates), toPrepaid ? change : 0, saleCurrency, changeAmount, user.work_area || null).lastInsertRowid;

    verify.assign(saleId);
    const insItem = db.prepare('INSERT INTO sale_items(sale_id,product_id,sku,name,qty,price,cost,tax_rate,discount,total,tax) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    for (const l of lines) {
      insItem.run(saleId, l.p.id, l.p.sku, l.p.name, l.qty, l.price, l.cost, l.p.tax_rate, l.discount, l.total, l.tax);
      moveStock({ productId: l.p.id, type: 'sale', qty: -l.qty, reference: number, userId: user.id });
    }
    const insPay = db.prepare('INSERT INTO payments(sale_id,method,currency,tendered,rate,amount_usd,reference,phone) VALUES (?,?,?,?,?,?,?,?)');
    for (const p of pays) insPay.run(saleId, p.method, p.currency, p.tendered, p.rate, p.amount_usd, p.reference, p.phone);
    const order = kitchen.enabled() ? kitchen.createForSale(saleId, user.id) : null;
    if (prepaidUsd > 0) prepaid.spend(customerId, prepaidUsd, saleId, session.id, user.id);
    if (toPrepaid) prepaid.creditChange(customerId, change, saleId, session.id, user.id, number);
    return { id: Number(saleId), number, order_number: order ? order.number : null, total, change_usd: change, change_prepaid: toPrepaid ? change : 0, currency: saleCurrency, rate: rates[saleCurrency], change_amount: changeAmount, prepaid_balance: customerId && prepaid.account(customerId) ? prepaid.balance(customerId) : null };
  })();
}

function voidSale(id, reason, user) {
  return db.transaction(() => {
    const s = db.prepare('SELECT * FROM sales WHERE id = ?').get(id);
    if (!s) throw new HttpError(404, 'Sale not found');
    if (s.status === 'voided') throw new HttpError(400, 'Sale is already voided');
    if (db.prepare('SELECT 1 FROM fiscal_invoices WHERE sale_id = ?').get(id))
      throw new HttpError(400, 'A fiscal tax invoice has been issued for this sale. Issue a credit note through your fiscal system instead of voiding.');
    if (s.session_id && db.prepare("SELECT status FROM pos_sessions WHERE id = ?").get(s.session_id).status === 'closed')
      throw new HttpError(400, 'This sale belongs to a closed session whose Z report has been issued, so it can no longer be voided.');
    if (!reason || !String(reason).trim()) throw new HttpError(400, 'A reason is required');
    kitchen.onVoid(id, user.id);   // cancels the kitchen order; refuses if the customer already took some of it
    db.prepare("UPDATE sales SET status='voided', void_reason=?, voided_by=?, voided_at=datetime('now','localtime') WHERE id=?").run(String(reason).trim().slice(0, 300), user.id, id);
    for (const i of db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(id))
      moveStock({ productId: i.product_id, type: 'void', qty: i.qty, reference: s.number, note: 'Sale voided', userId: user.id });
    prepaid.refundSale(s, user.id);
  })();
}

function issueInvoice(saleId, body, user) {
  return db.transaction(() => {
    const s = loadSale(saleId);
    if (s.status === 'voided') throw new HttpError(400, 'Cannot invoice a voided sale');
    if (s.invoice) return s.invoice;
    const st = s.settings;
    if (!st.business_tin) throw new HttpError(400, 'Set the business TIN in Settings before issuing fiscal tax invoices');
    const b = body || {};
    const number = nextNumber('invoice', 'FT-');
    const created = db.prepare("SELECT datetime('now','localtime') AS t").get().t;
    const code = crypto.createHmac('sha256', getSecret())
      .update([number, created, st.business_tin, s.total.toFixed(2), s.tax.toFixed(2)].join('|'))
      .digest('hex').slice(0, 16).toUpperCase().match(/.{4}/g).join('-');
    db.prepare(`INSERT INTO fiscal_invoices(number,sale_id,buyer_name,buyer_tin,buyer_vat,buyer_address,verification_code,device_serial,fiscal_day,issued_by,created_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      number, saleId,
      String(b.buyer_name || s.customer_name || '').trim().slice(0, 150) || null,
      String(b.buyer_tin || s.customer_tin || '').trim().slice(0, 40) || null,
      String(b.buyer_vat || s.customer_vat || '').trim().slice(0, 40) || null,
      String(b.buyer_address || s.customer_address || '').trim().slice(0, 250) || null,
      code, st.fiscal_device_serial || null, st.fiscal_day || null, user.id, created);
    return db.prepare('SELECT * FROM fiscal_invoices WHERE sale_id = ?').get(saleId);
  })();
}

module.exports = { loadSale, createSale, voidSale, issueInvoice };
