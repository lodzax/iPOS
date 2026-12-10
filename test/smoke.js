/* End-to-end API smoke test. Boots the server on a throw-away database.  Run: npm test */
const { spawn } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-test-'));
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, PORT, DATA_DIR: dir, ADMIN_PASSWORD: 'Admin#12345', LOGIN_RATE_LIMIT: '1000' }, stdio: 'inherit',
});

let cookie = '';
async function call(method, url, body, { raw = false } = {}) {
  const r = await fetch(BASE + url, {
    method, headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined,
  });
  const sc = r.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  if (raw) return r;
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data };
}
const ok = async (m, u, b) => { const r = await call(m, u, b); assert.ok(r.status < 300, `${m} ${u} -> ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
const fail = async (m, u, b, status) => { const r = await call(m, u, b); assert.strictEqual(r.status, status, `${m} ${u} expected ${status}, got ${r.status} ${JSON.stringify(r.data)}`); return r.data; };
let n = 0;
const step = (name) => console.log(`  ✓ ${++n}. ${name}`);

(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + '/api/auth/me'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

  await fail('GET', '/api/data/products', null, 401); step('API requires authentication');
  await fail('POST', '/api/auth/login', { username: 'admin', password: 'wrong' }, 401); step('bad password rejected');
  await ok('POST', '/api/auth/login', { username: 'admin', password: 'Admin#12345' }); step('admin login');

  await ok('PUT', '/api/settings', { business_tin: '2000123456', business_vat: '10012345', zar_rate: '18.5', fiscal_device_serial: 'T-1' }); step('settings saved');
  const cat = await ok('POST', '/api/categories', { name: 'Test Cat' });
  const sup = await ok('POST', '/api/suppliers', { name: 'ACME Supply', email: 'a@acme.example' });
  await fail('POST', '/api/suppliers', { name: 'Bad', email: 'nope' }, 400); step('validation works');
  const mk = (i, price, vat, stock) => ok('POST', '/api/products', { sku: `T${i}`, barcode: `99900${i}`, name: `Test Product ${i}`, category_id: cat.id, supplier_id: sup.id, cost: price / 2, price, tax_rate: vat, reorder_level: 5, opening_stock: stock });
  const p1 = await mk(1, 10, 15, 20); const p2 = await mk(2, 3.5, 0, 3);
  for (let i = 3; i <= 30; i++) await mk(i, 1 + i, 15, 10);
  await fail('POST', '/api/products', { sku: 'T1', name: 'dup', price: 1 }, 409); step('duplicate SKU rejected');

  // tables: pagination / search / filter / sort
  let d = await ok('GET', '/api/data/products?limit=10&page=2');
  assert.strictEqual(d.rows.length, 10); assert.strictEqual(d.total, 30); assert.strictEqual(d.pages, 3); step('pagination');
  d = await ok('GET', '/api/data/products?q=product%2012'); assert.ok(d.rows.length >= 1 && d.rows.every((r) => /12/.test(r.name))); step('live search');
  d = await ok('GET', '/api/data/products?status=low'); assert.deepStrictEqual(d.rows.map((r) => r.sku), ['T2']); step('status filter');
  d = await ok('GET', "/api/data/products?q=%25"); assert.strictEqual(d.total, 0); step('LIKE wildcards escaped');
  d = await ok('GET', '/api/data/products?sort=price&dir=desc&limit=3'); assert.ok(d.rows[0].price >= d.rows[1].price); step('sorting');
  await fail('GET', '/api/data/products?sort=1;drop%20table%20products', null, 200); step('sort injection ignored');

  // POS sessions
  await fail('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 10 }] }, 409); step('sale refused without an open session');
  assert.strictEqual(await ok('GET', '/api/session/current'), null);
  const sess = await ok('POST', '/api/session/open', { float_usd: 50, float_zar: 500 });
  await fail('POST', '/api/session/open', {}, 409); step('session opened; second open refused');

  // POS ordering: in-stock products first (across pages), then by name
  await ok('POST', '/api/products', { sku: 'AAA0', name: 'Aardvark (no stock)', price: 1, category_id: cat.id });
  const ord = (await ok('GET', '/api/data/products?sort=instock_first&limit=100')).rows;
  const firstOut = ord.findIndex((r) => r.stock <= 0);
  assert.ok(firstOut > 0 && ord.slice(firstOut).every((r) => r.stock <= 0) && ord.slice(0, firstOut).every((r) => r.stock > 0)); assert.strictEqual(ord[firstOut].name, 'Aardvark (no stock)');
  const names = ord.slice(0, firstOut).map((r) => r.name.toLowerCase()); assert.deepStrictEqual(names, [...names].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
  const pg1 = (await ok('GET', '/api/data/products?sort=instock_first&limit=10&page=1')).rows, pg4 = (await ok('GET', '/api/data/products?sort=instock_first&limit=10&page=4')).rows;
  assert.ok(pg1.every((r) => r.stock > 0) && pg4.some((r) => r.stock <= 0)); step('product list can be ordered in-stock first across pages');

  // POS: mixed payment sale
  const sale = await ok('POST', '/api/sales', {
    items: [{ product_id: p1.id, qty: 2 }, { product_id: p2.id, qty: 1 }], discount: 1,
    payments: [{ method: 'ecocash', amount: 10, phone: '0771234567', reference: 'EC123' }, { method: 'cash_zar', amount: 250 }],
  });
  assert.strictEqual(sale.total, 22.5); // 20 + 3.5 - 1
  assert.ok(sale.change_usd > 0); step(`mixed ecocash + ZAR cash sale (change $${sale.change_usd})`);
  const full = await ok('GET', `/api/sales/${sale.id}`);
  assert.strictEqual(full.tax, 2.5); // only the 15% line carries VAT; discount shared pro-rata
  assert.strictEqual((await ok('GET', `/api/data/products?q=T1&limit=1`)).rows[0].stock, 18); step('stock decremented');
  await fail('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 5 }] }, 400); step('short payment rejected');
  await fail('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'innbucks', amount: 20, phone: '0712345678', reference: 'X' }] }, 400); step('mobile money overpayment rejected');
  await fail('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'onemoney', amount: 10 }] }, 400); step('mobile money requires phone + reference');
  await fail('POST', '/api/sales', { items: [{ product_id: p2.id, qty: 50 }], payments: [{ method: 'cash_usd', amount: 500 }] }, 400); step('insufficient stock rejected');
  for (const m of ['onemoney', 'innbucks']) await ok('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: m, amount: 10, phone: '+263771234567', reference: 'R' + m }] });
  await ok('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 10 }] }); step('onemoney / innbucks / cash USD sales');

  // receipts & invoices
  for (const f of ['receipt.pdf']) { const r = await call('GET', `/api/sales/${sale.id}/${f}`, null, { raw: true }); assert.strictEqual((await r.arrayBuffer()).byteLength > 500, true); assert.match(r.headers.get('content-type'), /pdf/); }
  const rh = await call('GET', `/api/sales/${sale.id}/receipt.html?print=1`); assert.match(rh.data, /SALES RECEIPT/); step('receipt PDF + printable HTML');
  await fail('GET', `/api/sales/${sale.id}/invoice.pdf`, null, 404);
  const inv = await ok('POST', `/api/sales/${sale.id}/invoice`, { buyer_name: 'Buyer Ltd', buyer_tin: '2000999888' });
  assert.match(inv.number, /^FT-\d{6}$/); assert.match(inv.verification_code, /^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
  const inv2 = await ok('POST', `/api/sales/${sale.id}/invoice`, {}); assert.strictEqual(inv2.number, inv.number); step('fiscal invoice issued once (idempotent)');
  const ip = await call('GET', `/api/sales/${sale.id}/invoice.pdf`, null, { raw: true }); assert.strictEqual(Buffer.from(await ip.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  const ih = await call('GET', `/api/sales/${sale.id}/invoice.html`); assert.match(ih.data, /FISCAL TAX INVOICE/); assert.match(ih.data, /<svg/); step('invoice PDF + HTML with QR');
  await fail('POST', `/api/sales/${sale.id}/void`, { reason: 'x' }, 400); step('invoiced sale cannot be voided');

  // void a non-invoiced sale restores stock
  const s2 = await ok('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 5 }], payments: [{ method: 'cash_usd', amount: 50 }] });
  const before = (await ok('GET', '/api/data/products?q=T1&limit=1')).rows[0].stock;
  await ok('POST', `/api/sales/${s2.id}/void`, { reason: 'test' });
  assert.strictEqual((await ok('GET', '/api/data/products?q=T1&limit=1')).rows[0].stock, before + 5); step('void restores stock');

  // stock adjust + purchase order
  await ok('POST', '/api/stock/adjust', { product_id: p2.id, mode: 'add', qty: 10, reason: 'Recount' });
  await fail('POST', '/api/stock/adjust', { product_id: p2.id, mode: 'remove', qty: 1000, reason: 'x' }, 400); step('stock adjustments');
  const po = await ok('POST', '/api/purchases', { supplier_id: sup.id, status: 'ordered', items: [{ product_id: p2.id, qty: 10, cost: 2 }] });
  const stockBefore = (await ok('GET', '/api/data/products?q=T2&limit=1')).rows[0].stock;
  const rec = await ok('POST', `/api/purchases/${po.id}/receive`, { items: [{ id: po.items[0].id, qty: 4 }] });
  assert.strictEqual(rec.status, 'partial');
  const rec2 = await ok('POST', `/api/purchases/${po.id}/receive`, {}); assert.strictEqual(rec2.status, 'received');
  assert.strictEqual((await ok('GET', '/api/data/products?q=T2&limit=1')).rows[0].stock, stockBefore + 10); step('purchase order partial + full receive');
  const grn1 = rec.receipt; assert.match(grn1.number, /^GRN-\d{6}$/); assert.strictEqual(grn1.items[0].qty, 4); step('partial receipt creates a GRN');
  const po2 = await ok('POST', '/api/purchases', { supplier_id: sup.id, status: 'ordered', expected_date: '2026-12-01', items: [{ product_id: p2.id, qty: 10, cost: 2 }] });
  assert.strictEqual(po2.expected_date, '2026-12-01');
  await fail('POST', `/api/purchases/${po2.id}/receive`, { items: [{ po_item_id: po2.items[0].id, qty: 11 }] }, 400); step('over-receiving a PO line is refused');
  const r2 = await ok('POST', `/api/purchases/${po2.id}/receive`, { supplier_ref: 'INV-778', items: [{ po_item_id: po2.items[0].id, qty: 6, cost: 2.5 }] });
  assert.strictEqual(r2.status, 'partial'); assert.strictEqual(r2.receipt.supplier_ref, 'INV-778');
  assert.strictEqual((await ok('GET', '/api/data/products?q=T2&limit=1')).rows[0].cost, 2.5); step('receipt cost override updates product cost');
  const closed = await ok('POST', `/api/purchases/${po2.id}/close`); assert.strictEqual(closed.status, 'received'); assert.strictEqual(closed.short_closed, 1);
  await fail('POST', `/api/purchases/${po2.id}/close`, {}, 400); step('partially received PO can be closed short');
  const direct = await ok('POST', '/api/receipts', { supplier_id: sup.id, supplier_ref: 'DN-1', items: [{ product_id: p1.id, qty: 5, cost: 4 }] });
  assert.strictEqual(direct.po_id, null); assert.strictEqual(direct.total, 20);
  await fail('POST', '/api/receipts', { supplier_id: sup.id, items: [{ product_id: p1.id, qty: 5 }] }, 400); step('direct receipt without a PO (cost required)');
  const gp = await call('GET', `/api/receipts/${direct.id}/pdf`, null, { raw: true }); assert.strictEqual(Buffer.from(await gp.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  const rd = await ok('GET', '/api/data/receipts?source=direct'); assert.strictEqual(rd.total, 1); step('GRN PDF + receipts table filters');
  // draft receipts: nothing moves until posted
  const stockOf = async (q) => (await ok('GET', `/api/data/products?q=${q}&limit=1`)).rows[0].stock;
  const po3 = await ok('POST', '/api/purchases', { supplier_id: sup.id, status: 'ordered', items: [{ product_id: p2.id, qty: 10, cost: 2 }] });
  const s0 = await stockOf('T2');
  const dr = await ok('POST', '/api/receipts', { draft: true, po_id: po3.id, supplier_ref: 'DRAFT-REF', items: [{ po_item_id: po3.items[0].id, qty: 4 }] });
  assert.strictEqual(dr.status, 'draft'); assert.match(dr.number, /^DRAFT-\d{6}$/);
  assert.strictEqual(await stockOf('T2'), s0); assert.strictEqual((await ok('GET', `/api/purchases/${po3.id}`)).status, 'ordered');
  assert.strictEqual((await ok('GET', `/api/purchases/${po3.id}`)).drafts.length, 1); step('saving a draft receipt changes neither stock nor the purchase order');
  await fail('PUT', `/api/receipts/${dr.id}`, { po_id: po3.id, items: [{ po_item_id: po3.items[0].id, qty: 11 }] }, 400);
  const dr2 = await ok('PUT', `/api/receipts/${dr.id}`, { po_id: po3.id, supplier_ref: 'EDITED', items: [{ po_item_id: po3.items[0].id, qty: 6, cost: 2.5 }] });
  assert.strictEqual(dr2.id, dr.id); assert.strictEqual(dr2.number, dr.number); assert.strictEqual(dr2.items[0].qty, 6); assert.strictEqual(dr2.status, 'draft'); step('draft can be edited (and over-receiving is still refused)');
  const dl = await ok('GET', '/api/data/receipts?status=draft'); assert.strictEqual(dl.total, 1);
  const posted = await ok('POST', `/api/receipts/${dr.id}/post`, {});
  assert.strictEqual(posted.id, dr.id); assert.match(posted.number, /^GRN-\d{6}$/); assert.strictEqual(posted.status, 'posted');
  assert.strictEqual(await stockOf('T2'), s0 + 6); assert.strictEqual((await ok('GET', `/api/purchases/${po3.id}`)).status, 'partial');
  assert.strictEqual((await ok('GET', `/api/purchases/${po3.id}`)).drafts.length, 0); step('posting a draft receives the stock, assigns the GRN number and advances the PO');
  await fail('PUT', `/api/receipts/${dr.id}`, { po_id: po3.id, items: [{ po_item_id: po3.items[0].id, qty: 1 }] }, 400); await fail('DELETE', `/api/receipts/${dr.id}`, null, 400); step('a posted receipt can no longer be edited or deleted');
  const dd = await ok('POST', '/api/receipts', { draft: true, supplier_id: sup.id, items: [{ product_id: p1.id, qty: 2, cost: 3 }] });
  const dpdf = await call('GET', `/api/receipts/${dd.id}/pdf`, null, { raw: true }); assert.strictEqual(Buffer.from(await dpdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  await ok('DELETE', `/api/receipts/${dd.id}`); await fail('GET', `/api/receipts/${dd.id}`, null, 404); step('direct draft can be printed and discarded');
  const rt = await ok('GET', '/api/data/receipts?limit=100'); assert.ok(rt.rows.every((r) => r.status === 'posted')); // no leftover drafts
  await ok('POST', '/api/stock/adjust', { product_id: p1.id, mode: 'set', qty: 1, reason: 'test low' });
  const sg = await ok('GET', '/api/purchases/suggest'); assert.ok(sg.length >= 1 && sg[0].items.some((i) => i.sku === 'T1' && i.qty >= 9)); step('low-stock order suggestions');
  await ok('POST', '/api/stock/adjust', { product_id: p1.id, mode: 'set', qty: 18, reason: 'restore' });
  const pp = await call('GET', `/api/purchases/${po.id}/pdf`, null, { raw: true }); assert.strictEqual(Buffer.from(await pp.arrayBuffer()).subarray(0, 4).toString(), '%PDF');

  // every dataset exports to PDF
  const reports = await ok('GET', '/api/reports');
  for (const r of reports) {
    const res = await call('GET', `/api/data/${r.key}/pdf?q=a`, null, { raw: true });
    const buf = Buffer.from(await res.arrayBuffer());
    assert.strictEqual(res.status, 200, r.key); assert.strictEqual(buf.subarray(0, 4).toString(), '%PDF', r.key);
    const j = await ok('GET', `/api/data/${r.key}?limit=5`); assert.ok(Array.isArray(j.rows));
  }
  step(`${reports.length} datasets: JSON table + PDF export`);

  // currencies: BWP is built in; the administrator can add more and set every rate
  const curs = await ok('GET', '/api/currencies'); assert.deepStrictEqual(curs.map((c) => c.code), ['USD', 'BWP', 'ZAR']);
  await fail('PUT', '/api/currencies/USD', { rate: 2 }, 400); await fail('POST', '/api/currencies', { code: 'AB', name: 'x', rate: 1 }, 400);
  await fail('POST', '/api/currencies', { code: 'BWP', name: 'dup', rate: 1 }, 409); await fail('PUT', '/api/currencies/BWP', { rate: -1 }, 400);
  await ok('PUT', '/api/currencies/BWP', { rate: 13.5 });
  const zmw = await ok('POST', '/api/currencies', { code: 'zmw', name: 'Zambian Kwacha', symbol: 'K', rate: 27 }); assert.strictEqual(zmw.code, 'ZMW');
  const bwpSale = await ok('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_bwp', amount: 140 }] });
  assert.strictEqual(bwpSale.change_usd, Math.round((140 / 13.5 - 10) * 100) / 100);
  await ok('PUT', '/api/currencies/BWP', { rate: 14 });   // a later rate change must not touch the recorded sale
  const bwpFull = await ok('GET', `/api/sales/${bwpSale.id}`);
  assert.strictEqual(bwpFull.payments[0].currency, 'BWP'); assert.strictEqual(bwpFull.payments[0].rate, 13.5); assert.strictEqual(bwpFull.rates.BWP, 13.5); assert.strictEqual(bwpFull.rates.ZMW, 27);
  const rc = (await call('GET', `/api/sales/${bwpSale.id}/receipt.html`)).data; assert.ok(rc.includes('TOTAL (BWP)') && rc.includes('P 135.00') && rc.includes('Change (BWP)') && rc.includes('P 5.00') && rc.includes('Total (USD)') && rc.includes('1 USD = 13.5 BWP') && rc.includes('Cash (BWP)') && !rc.includes('TOTAL (USD)'));   // priced, totalled and changed in the currency paid, at the sale's recorded rate
  assert.strictEqual(bwpSale.currency, 'BWP'); assert.strictEqual(bwpSale.change_amount, 5);
  const liveB = (await ok('GET', '/api/session/current')).live.cash.by_currency; assert.strictEqual(liveB.find((c) => c.code === 'BWP').expected, 135);   // 140 taken, P5 change handed back from the BWP drawer
  const mixed = await ok('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 4 }, { method: 'cash_bwp', amount: 84 }] });   // $4 + P84 (= $6 at 14) pays $10 exactly
  assert.strictEqual(mixed.currency, 'USD'); assert.ok((await call('GET', `/api/sales/${mixed.id}/receipt.html`)).data.includes('TOTAL (USD)')); step('a sale paid in several currencies is shown in USD');
  step('BWP cash sale; rates are snapshotted per sale');
  await ok('PUT', '/api/currencies/ZMW', { active: 0 });
  await fail('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_zmw', amount: 1000 }] }, 400);
  await fail('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_xyz', amount: 1000 }] }, 400);
  await fail('DELETE', '/api/currencies/BWP', null, 409); await ok('DELETE', '/api/currencies/ZMW'); step('switched-off / unknown currencies refused; used currencies cannot be deleted');
  await ok('PUT', '/api/currencies/BWP', { rate: 13.5 });

  // prepaid accounts
  const pc = await ok('POST', '/api/customers', { name: 'Prepaid Pat', phone: '0772000111' });
  await fail('POST', '/api/sales', { customer_id: pc.id, items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'prepaid', amount: 10 }] }, 400);
  await fail('POST', `/api/prepaid/${pc.id}/topup`, { method: 'cash_usd', amount: 20 }, 400);
  const acct = await ok('POST', `/api/prepaid/${pc.id}/open`, {}); assert.strictEqual(acct.account, true); assert.strictEqual(acct.balance, 0);
  await fail('POST', `/api/prepaid/${pc.id}/open`, {}, 409);
  await fail('POST', `/api/prepaid/${pc.id}/topup`, { method: 'cash_usd', amount: -5 }, 400); await fail('POST', `/api/prepaid/${pc.id}/topup`, { method: 'ecocash', amount: 5, phone: '0771', reference: '' }, 400);
  await fail('POST', `/api/prepaid/${pc.id}/topup`, { method: 'prepaid', amount: 5 }, 400);
  const tu1 = await ok('POST', `/api/prepaid/${pc.id}/topup`, { method: 'cash_usd', amount: 20 }); assert.strictEqual(tu1.balance, 20);
  const tu2 = await ok('POST', `/api/prepaid/${pc.id}/topup`, { method: 'cash_bwp', amount: 135 }); assert.strictEqual(tu2.credited_usd, 10); assert.strictEqual(tu2.balance, 30);   // BWP rate is 13.5 here
  assert.match((await call('GET', `/api/prepaid/topups/${tu2.id}/receipt.html`)).data, /PREPAID TOP-UP[\s\S]*Cash \(BWP\)[\s\S]*30\.00/);
  step('prepaid account opened and topped up in USD and BWP; top-up receipt');
  await fail('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'prepaid', amount: 10 }] }, 400);   // no customer chosen
  await fail('POST', '/api/sales', { customer_id: pc.id, items: [{ product_id: p1.id, qty: 5 }], payments: [{ method: 'prepaid', amount: 80 }] }, 400);   // more than the balance / due
  const ps = await ok('POST', '/api/sales', { customer_id: pc.id, items: [{ product_id: p1.id, qty: 1 }, { product_id: p2.id, qty: 1 }], payments: [{ method: 'prepaid', amount: 5 }, { method: 'cash_usd', amount: 10 }] });
  assert.strictEqual(ps.total, 13.5); assert.strictEqual((await ok('GET', `/api/prepaid/${pc.id}`)).balance, 25); assert.strictEqual(ps.change_usd, 1.5);
  const ps2 = await ok('POST', '/api/sales', { customer_id: pc.id, items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'prepaid', amount: 10 }] });
  assert.strictEqual((await ok('GET', `/api/prepaid/${pc.id}`)).balance, 15); assert.strictEqual(ps2.change_usd, 0);
  await fail('POST', '/api/sales', { customer_id: pc.id, items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'prepaid', amount: 12 }] }, 400);   // overpaying: no change from prepaid
  step('prepaid used as full or part payment; never exceeds the amount due or the balance');
  await ok('POST', `/api/sales/${ps2.id}/void`, { reason: 'test' }); assert.strictEqual((await ok('GET', `/api/prepaid/${pc.id}`)).balance, 25); step('voiding a sale returns its prepaid payment');
  const stm = await ok('GET', `/api/data/prepaid_transactions?customer_id=${pc.id}&limit=50`); assert.deepStrictEqual(stm.rows.map((r) => r.type).sort(), ['payment', 'payment', 'refund', 'topup', 'topup']);
  const pa = (await ok('GET', '/api/data/prepaid_accounts')).rows.find((r) => r.id === pc.id); assert.strictEqual(pa.balance, 25); assert.strictEqual(pa.topped_up, 30);
  assert.strictEqual((await ok('GET', `/api/data/customers?q=Prepaid%20Pat`)).rows[0].prepaid_balance, 25);
  await fail('POST', `/api/prepaid/${pc.id}/adjust`, { amount: -100, note: 'x' }, 400); await fail('POST', `/api/prepaid/${pc.id}/adjust`, { amount: -5 }, 400);
  assert.strictEqual((await ok('POST', `/api/prepaid/${pc.id}/adjust`, { amount: -5, note: 'refunded in cash' })).balance, 20); step('statement, accounts report, manual adjustment (never below zero)');
  const del = await ok('DELETE', `/api/customers/${pc.id}`); assert.ok(del.deactivated, 'a customer with a prepaid account is deactivated, not deleted');
  await ok('PUT', `/api/customers/${pc.id}`, { name: 'Prepaid Pat', phone: '0772000111', active: 1 });

  // national ID on customers; change transferred to a prepaid account
  const idc = await ok('POST', '/api/customers', { name: 'ID Person', national_id: '63-123456-A-42', phone: '0773000222' });
  assert.strictEqual((await ok('GET', `/api/customers/${idc.id}`)).national_id, '63-123456-A-42');
  await ok('PUT', `/api/customers/${idc.id}`, { name: 'ID Person', national_id: 'AB123456', phone: '0773000222' });
  assert.strictEqual((await ok('GET', '/api/data/customers?q=AB123456')).rows[0].national_id, 'AB123456'); step('customers store a National ID / Passport number (searchable)');
  const cashBefore = (await ok('GET', '/api/session/current')).live.cash.by_currency.find((c) => c.code === 'USD').expected;
  await fail('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 20 }], change_to_prepaid: true }, 400);   // no customer
  await fail('POST', '/api/sales', { customer_id: idc.id, items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 20 }], change_to_prepaid: true }, 400);   // no prepaid account yet
  await ok('POST', `/api/prepaid/${idc.id}/open`, {});
  const chg = await ok('POST', '/api/sales', { customer_id: idc.id, items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 20 }], change_to_prepaid: true });
  assert.strictEqual(chg.change_usd, 10); assert.strictEqual(chg.change_prepaid, 10); assert.strictEqual(chg.prepaid_balance, 10); assert.strictEqual((await ok('GET', `/api/prepaid/${idc.id}`)).balance, 10);
  const cashAfter = (await ok('GET', '/api/session/current')).live.cash;
  assert.strictEqual(cashAfter.by_currency.find((c) => c.code === 'USD').expected, cashBefore + 20);   // 20 taken, no change handed out of the drawer
  const chgRc = (await call('GET', `/api/sales/${chg.id}/receipt.html`)).data; assert.ok(chgRc.includes('Change to prepaid acct') && !chgRc.includes('<span>Change (USD)</span>'));
  const normal = await ok('POST', '/api/sales', { customer_id: idc.id, items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 20 }] });   // change handed back in cash as usual
  assert.strictEqual(normal.change_prepaid, 0); assert.strictEqual((await ok('GET', `/api/prepaid/${idc.id}`)).balance, 10);
  assert.ok((await ok('GET', `/api/data/prepaid_transactions?customer_id=${idc.id}`)).rows.some((r) => r.type === 'change' && r.amount_usd === 10)); step('change can be transferred to a prepaid account (drawer cash unaffected); otherwise given back');
  await ok('POST', `/api/sales/${chg.id}/void`, { reason: 'test' }); assert.strictEqual((await ok('GET', `/api/prepaid/${idc.id}`)).balance, 0);
  const chg2 = await ok('POST', '/api/sales', { customer_id: idc.id, items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 20 }], change_to_prepaid: true });
  await ok('POST', '/api/sales', { customer_id: idc.id, items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'prepaid', amount: 10 }] });   // the credited change is spent
  const blocked = await fail('POST', `/api/sales/${chg2.id}/void`, { reason: 'x' }, 400); assert.match(blocked.error, /already been spent/); step('voiding takes the credited change back, unless it has already been spent');

  // xlsx export
  for (const r of ['products', 'sales', 'prepaid_accounts', 'prepaid_transactions', 'stock_valuation']) {
    const x = await call('GET', `/api/data/${r}/xlsx?limit=5`, null, { raw: true }); assert.strictEqual(x.status, 200, r);
    assert.match(x.headers.get('content-type'), /spreadsheetml\.sheet/); assert.match(x.headers.get('content-disposition'), new RegExp(`${r}-\\d{4}-\\d{2}-\\d{2}\\.xlsx`));
    const b = Buffer.from(await x.arrayBuffer()); assert.strictEqual(b.subarray(0, 2).toString(), 'PK');
    const names = b.toString('latin1'); assert.ok(names.includes('xl/worksheets/sheet1.xml') && names.includes('[Content_Types].xml'), r);
  }
  await fail('GET', '/api/data/nope/xlsx', null, 404); step('xlsx export for table reports');
  for (const r of ['sales', 'voided_sales', 'sessions', 'movements']) assert.strictEqual((await call('GET', `/api/data/${r}/xlsx`, null, { raw: true })).status, 200, r);
  assert.strictEqual((await ok('GET', '/api/settings')).app_version, require('../package.json').version); step('table Excel exports (sales, voided, Z reports, movements) and app version');

  // receipt verification (QR code)
  const rcHtml = (await call('GET', `/api/sales/${bwpSale.id}/receipt.html`)).data;
  const vcode = rcHtml.match(/Code: <b>([A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4})<\/b>/)[1];
  assert.ok(rcHtml.includes('Scan to verify this receipt') && rcHtml.includes('<svg'));
  assert.strictEqual(vcode, (await call('GET', `/api/sales/${bwpSale.id}/receipt.html`)).data.match(/Code: <b>([^<]+)<\/b>/)[1]);   // stable across reprints
  cookie = '';   // public: no sign-in needed
  const good = (await call('GET', `/verify/${bwpSale.number}/${vcode}`)).data; assert.ok(good.includes('Genuine receipt') && good.includes(bwpSale.number) && !good.includes('VOIDED'));
  assert.ok((await call('GET', `/verify/${bwpSale.number}/${vcode.toLowerCase()}`)).data.includes('Genuine receipt'));
  const forged = [`/verify/${bwpSale.number}/AAAA-BBBB-CCCC`, `/verify/S-999999/${vcode}`];
  for (const u of forged) assert.ok((await call('GET', u)).data.includes('Could not be verified'), u);
  const other = (await call('GET', `/verify/${sale.number || 'S-000001'}/${vcode}`)).data; assert.ok(other.includes('Could not be verified'));   // a code only fits its own receipt
  await ok('POST', '/api/auth/login', { username: 'admin', password: 'Admin#12345' });
  const pdfRc = await call('GET', `/api/sales/${bwpSale.id}/receipt.pdf`, null, { raw: true }); assert.strictEqual(Buffer.from(await pdfRc.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  await fail('PUT', '/api/settings', { public_url: 'ftp://x' }, 400); await ok('PUT', '/api/settings', { public_url: 'https://pos.example.com/' });
  assert.ok((await call('GET', `/api/sales/${bwpSale.id}/receipt.html`)).data.length > 1000);
  await ok('PUT', '/api/settings', { public_url: '' });
  step('receipt QR + code: stable, public verification page, forgeries and wrong-receipt codes rejected');

  // COPY watermark on reprints, and receipt lookup by code (no internet needed)
  const orig = (await call('GET', `/api/sales/${bwpSale.id}/receipt.html`)).data, copyH = (await call('GET', `/api/sales/${bwpSale.id}/receipt.html?copy=1`)).data;
  assert.ok(!orig.includes('class="wm"') && !orig.includes('*** COPY ***')); assert.ok(copyH.includes('class="wm"') && copyH.includes('<span>COPY</span>') && copyH.includes('*** COPY ***'));
  assert.ok(copyH.match(/Code: <b>([^<]+)<\/b>/)[1] === orig.match(/Code: <b>([^<]+)<\/b>/)[1]);   // a copy carries the same code as the original
  const cpdf = await call('GET', `/api/sales/${bwpSale.id}/receipt.pdf?copy=1`, null, { raw: true }); assert.strictEqual(Buffer.from(await cpdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  const lk = async (c) => call('GET', `/api/receipt-verification?code=${encodeURIComponent(c)}`);
  const code1 = orig.match(/Code: <b>([^<]+)<\/b>/)[1];
  for (const typed of [code1, code1.toLowerCase(), code1.replace(/-/g, ''), ` ${code1.replace(/-/g, ' ')} `]) { const r = await lk(typed); assert.strictEqual(r.status, 200, typed); assert.strictEqual(r.data.number, bwpSale.number); assert.strictEqual(r.data.verified, true); assert.ok(r.data.items.length >= 1 && r.data.payments.length >= 1); }
  assert.strictEqual((await lk('AAAA-BBBB-CCCC')).status, 404); assert.strictEqual((await lk('abc')).status, 404); assert.strictEqual((await lk('')).status, 404);
  const prepaidCode = (await call('GET', `/api/sales/${ps.id}/receipt.html`)).data.match(/Code: <b>([^<]+)<\/b>/)[1];
  const viaAcct = (await lk(prepaidCode)).data; assert.strictEqual(viaAcct.customer_name, 'Prepaid Pat'); assert.ok(viaAcct.payments.some((p) => p.method === 'prepaid'));
  const voidedCode = (await call('GET', `/api/sales/${ps2.id}/receipt.html`)).data.match(/Code: <b>([^<]+)<\/b>/)[1];
  const vd = (await lk(voidedCode)).data; assert.strictEqual(vd.status, 'voided'); assert.strictEqual(vd.void_reason, 'test'); assert.ok(vd.voided_by_name && vd.voided_at && vd.items.length >= 1);
  step('COPY watermark on reprints (HTML + PDF); receipts found by code incl. voided and prepaid-account details');

  // close session -> Z report
  const live = await ok('GET', '/api/session/current');
  assert.ok(live.live.sales >= 3 && live.remaining_sec > 86000 - 120); // 24h window
  await fail('POST', `/api/session/${sess.id}/close`, {}, 400); step('closing requires a cash count');
  const exp = Object.fromEntries(live.live.cash.by_currency.map((c) => [c.code, c.expected]));
  assert.ok(exp.BWP > 0 && exp.ZAR > 0 && exp.USD > 0, JSON.stringify(live.live.cash.by_currency));
  const { BWP: _omit, ...missing } = { ...exp, USD: exp.USD - 1 };
  await fail('POST', `/api/session/${sess.id}/close`, { counted: missing }, 400); step('closing needs a count for every currency in play');
  const z = await ok('POST', `/api/session/${sess.id}/close`, { counted: { ...exp, USD: exp.USD - 1, BWP: exp.BWP + 2 }, notes: 'test' });
  assert.strictEqual(z.cash.by_currency.find((c) => c.code === 'BWP').variance, 2); assert.strictEqual(z.cash.variance_other_usd, Math.round((2 / 13.5) * 100) / 100);
  assert.match(z.z_number, /^Z-\d{6}$/); assert.strictEqual(z.cash.variance_usd, -1); assert.strictEqual(z.cash.variance_zar, 0);
  assert.ok(z.payments.find((p) => p.method === 'ecocash')); assert.ok(z.vat.length >= 1); step(`Z report generated (${z.z_number}) with cash variance`);
  const zp = await call('GET', `/api/session/${sess.id}/z.pdf`, null, { raw: true }); assert.strictEqual(Buffer.from(await zp.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  assert.match((await call('GET', `/api/session/${sess.id}/z.html`)).data, /Z REPORT/); step('Z report PDF + printable HTML');
  await fail('POST', `/api/sales`, { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 10 }] }, 409);
  await fail('POST', `/api/session/${sess.id}/close`, {}, 400); step('closed session accepts no more sales or closes');
  const sd = await ok('GET', '/api/data/sessions'); assert.strictEqual(sd.rows[0].status, 'closed'); assert.strictEqual(sd.rows[0].variance_usd, -1);

  // 24h auto-close: backdate an open session directly in the database
  const sess2 = await ok('POST', '/api/session/open', { float_usd: 10 });
  const Database = require('better-sqlite3');
  const raw = new Database(path.join(dir, 'inventory.db'));
  raw.prepare("UPDATE pos_sessions SET opened_at = datetime('now','localtime','-25 hours') WHERE id = ?").run(sess2.id);
  raw.close();
  assert.strictEqual(await ok('GET', '/api/session/current'), null);
  const zr = await ok('GET', `/api/session/${sess2.id}/report`);
  assert.strictEqual(zr.kind, 'Z'); assert.strictEqual(zr.close_reason, 'auto'); assert.strictEqual(zr.cash.counted_usd, null); assert.ok(zr.z_number);
  step('session older than 24h auto-closes and produces a Z report');
  await ok('POST', '/api/session/open', { float_usd: 0 });

  const login = async (u, pw) => { await ok('POST', '/api/auth/logout'); cookie = ''; return ok('POST', '/api/auth/login', { username: u, password: pw, work_area: 'VIP' }); };
  // CSV product import + price lists
  const csvText = ['SKU,Product,Category,Unit,Cost Price,Selling Price',
    'T1,Renamed Test Product 1,test cat,each,5,11.5', 'IMP-1,"_x0002_Widget, large",Brand New Cat,each,1.00,2.30',
    'IMP-2,Widget small,BRAND NEW CAT,box,0.5,1.15', 'imp-1,Duplicate of IMP-1,Brand New Cat,each,1,2', 'IMP-3,Bad price,Brand New Cat,each,1,abc',
    ',No sku,Brand New Cat,each,1,2', 'IMP-4,Free item,Other Cat,,0,0', 'TOTAL,2 product(s),,,,'].join('\r\n');
  const pv = await ok('POST', '/api/import/products/preview', { csv: csvText, filename: 't.csv', options: { vat_rate: 15 } });
  assert.deepStrictEqual([pv.counts.valid, pv.counts.create, pv.counts.update, pv.counts.skipped, pv.counts.warnings], [4, 3, 1, 4, 1]);
  assert.strictEqual(pv.categories.new.length, 2); assert.strictEqual(pv.categories.existing[0].name, 'Test Cat'); // case-insensitive match
  assert.ok(pv.skipped.some((x) => /Duplicate/.test(x.reason)) && pv.skipped.some((x) => /Summary/.test(x.reason))); step('import preview: footer/duplicate/bad rows skipped, categories matched case-insensitively');
  await fail('POST', '/api/import/products', { csv: 'Name,Qty\nA,1' }, 400); step('file without SKU/price columns is rejected');
  const imp1 = await ok('POST', '/api/import/products', { csv: csvText, filename: 't.csv', options: { price_list_name: 'List A', vat_rate: 15 } });
  assert.strictEqual(imp1.created, 3); assert.strictEqual(imp1.categories_created, 2); assert.strictEqual(imp1.is_default, true);
  const widget = (await ok('GET', '/api/data/products?q=IMP-1')).rows[0];
  assert.strictEqual(widget.name, 'Widget, large'); assert.strictEqual(widget.price, 2.3); assert.strictEqual(widget.tax_rate, 15); assert.strictEqual(widget.stock, 0); assert.strictEqual(widget.unit, 'each');
  const t1 = (await ok('GET', '/api/data/products?q=T1&limit=1')).rows[0]; assert.strictEqual(t1.price, 11.5); assert.strictEqual(t1.name, 'Renamed Test Product 1'); assert.ok(t1.stock >= 0); step('import creates products, updates existing by SKU, cleans names, never touches stock');
  const cats = (await ok('GET', '/api/data/categories?q=Cat&limit=50')).rows.map((c) => c.name); assert.ok(cats.includes('Brand New Cat') && cats.filter((c) => /^test cat$/i.test(c)).length === 1); step('categories created from the Category column');
  await fail('POST', '/api/import/products', { csv: csvText, options: { price_list_name: 'list a' } }, 409); step('duplicate price list name refused');
  const imp2 = await ok('POST', '/api/import/products', { csv: csvText, filename: 't2.csv', options: { price_list_name: 'List B (ex VAT)', prices_include_vat: false, vat_rate: 15, make_default: false } });
  assert.strictEqual(imp2.is_default, false); assert.strictEqual((await ok('GET', '/api/data/products?q=IMP-1')).rows[0].price, 2.3); step('non-default list leaves product prices untouched');
  await ok('POST', `/api/price-lists/${imp2.price_list_id}/default`); assert.strictEqual((await ok('GET', '/api/data/products?q=IMP-1')).rows[0].price, 2.65); // 2.30 + 15%
  await fail('DELETE', `/api/price-lists/${imp2.price_list_id}`, null, 400);
  await ok('POST', `/api/price-lists/${imp1.price_list_id}/default`); assert.strictEqual((await ok('GET', '/api/data/products?q=IMP-1')).rows[0].price, 2.3);
  await ok('DELETE', `/api/price-lists/${imp2.price_list_id}`); step('switching the default price list re-prices products; default list cannot be deleted');
  await ok('PUT', `/api/products/${widget.id}`, { sku: 'IMP-1', name: 'Widget, large', price: 3, cost: 1, tax_rate: 15, category_id: widget.category_id, unit: 'each' });
  const li = await ok('GET', `/api/data/price_list_items?price_list_id=${imp1.price_list_id}&q=IMP-1`); assert.strictEqual(li.rows[0].price, 3); step('hand-editing a product updates the default price list');
  const lp = await call('GET', `/api/data/price_list_items/pdf?price_list_id=${imp1.price_list_id}`, null, { raw: true }); assert.strictEqual(Buffer.from(await lp.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  assert.strictEqual((await ok('GET', '/api/data/price_lists')).rows[0].is_default, 1); step('price list tables + PDF export');
  await ok('POST', '/api/users', { username: 'impc', full_name: 'Import Cashier', role: 'cashier', password: 'Cashier#123' });
  await login('impc', 'Cashier#123'); await fail('POST', '/api/import/products/preview', { csv: csvText }, 403); await fail('POST', `/api/price-lists/${imp1.price_list_id}/default`, {}, 403); step('importing and price list changes need products.manage');
  await login('admin', 'Admin#12345');

  // roles
  await ok('POST', '/api/users', { username: 'till1', full_name: 'Till One', role: 'cashier', password: 'Cashier#123' });
  await ok('POST', '/api/auth/logout'); cookie = '';
  await ok('POST', '/api/auth/login', { username: 'till1', password: 'Cashier#123', work_area: 'VIP' });
  await ok('POST', '/api/session/open', { float_usd: 20 });
  await fail('GET', '/api/data/suppliers', null, 403); await fail('GET', '/api/data/stock_valuation', null, 403);
  await fail('POST', '/api/products', { sku: 'Z', name: 'Z', price: 1 }, 403); await fail('GET', '/api/users/1', null, 403);
  await fail('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 10 }], discount: 30, payments: [{ method: 'cash_usd', amount: 200 }] }, 403); step('cashier role restrictions + discount cap');
  d = await ok('GET', '/api/data/sales'); assert.strictEqual(d.total, 0); step("cashier sees only own sales");

  // permissions management
  const me = await ok('GET', '/api/auth/me'); assert.ok(me.permissions.includes('pos.sell') && !me.permissions.includes('stock.adjust'));
  await fail('GET', '/api/permissions', null, 403); await fail('PUT', '/api/permissions/roles/cashier', { permissions: [] }, 403); step('cashier cannot manage permissions; /me lists permissions');
  await login('admin', 'Admin#12345');
  const cat2 = await ok('GET', '/api/permissions');
  assert.ok(cat2.catalogue.length > 20 && cat2.roles.cashier.includes('pos.sell') && cat2.roles.manager.includes('sales.void')); step('permission catalogue + role defaults served');
  const users = (await ok('GET', '/api/data/users')).rows; const till = users.find((u) => u.username === 'till1');
  await ok('PUT', '/api/permissions/roles/cashier', { permissions: [...cat2.roles.cashier, 'stock.adjust', 'users.manage'] });
  await login('till1', 'Cashier#123');
  await ok('POST', '/api/stock/adjust', { product_id: p2.id, mode: 'add', qty: 1, reason: 'granted via role' });
  await fail('GET', '/api/data/users', null, 403); step('role permission granted to every cashier (locked admin permissions ignored)');
  await login('admin', 'Admin#12345');
  await ok('PUT', `/api/users/${till.id}/permissions`, { overrides: { 'pos.sell': 'deny', 'stock.adjust': 'deny' } });
  await login('till1', 'Cashier#123');
  await fail('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 50 }] }, 403);
  await fail('POST', '/api/stock/adjust', { product_id: p2.id, mode: 'add', qty: 1, reason: 'x' }, 403);
  await fail('GET', '/api/session/current', null, 403); step('per-user deny overrides the role');
  await login('admin', 'Admin#12345');
  const up = await ok('GET', `/api/users/${till.id}/permissions`); assert.strictEqual(up.overrides['pos.sell'], 0);
  await ok('PUT', `/api/users/${till.id}/permissions`, { overrides: { 'sales.void': 'grant' } });
  await login('till1', 'Cashier#123');
  const sale3 = (await ok('GET', '/api/data/sales')).rows; assert.ok(sale3.length >= 0);
  await fail('POST', '/api/sales/1/void', { reason: 'x' }, 400); // allowed through the permission gate, rejected by business rules
  step('per-user grant lets a cashier reach a manager action');
  await fail('POST', `/api/prepaid/1/adjust`, { amount: 1, note: 'x' }, 403); await fail('GET', '/api/data/prepaid_accounts', null, 200); await fail('PUT', '/api/currencies/BWP', { rate: 20 }, 403); await fail('POST', '/api/currencies', { code: 'ZMW', name: 'K', rate: 1 }, 403); step('only the administrator can change exchange rates');
  await login('admin', 'Admin#12345');
  await ok('POST', '/api/users', { username: 'mgr1', full_name: 'Mgr One', role: 'manager', password: 'Manager#123' });
  await ok('PUT', '/api/permissions/roles/manager', { permissions: cat2.roles.manager.filter((p) => p !== 'sales.void' && p !== 'products.manage') });
  await login('mgr1', 'Manager#123');
  await fail('POST', '/api/sales/1/void', { reason: 'x' }, 403); await fail('POST', '/api/products', { sku: 'Q', name: 'Q', price: 1 }, 403);
  const lim = await ok('GET', '/api/data/products?limit=1'); assert.ok(lim.rows.length === 1); step('manager role can be restricted');
  await login('admin', 'Admin#12345');
  const adm = (await ok('GET', '/api/data/users')).rows.find((u) => u.username === 'admin');
  // Stock Controller role
  await login('admin', 'Admin#12345');
  const sc = await ok('POST', '/api/users', { username: 'stock1', full_name: 'Stock One', role: 'stock_controller', password: 'Stock#12345' });
  const rolesNow = await ok('GET', '/api/permissions'); assert.ok(rolesNow.roles.stock_controller.includes('stock.adjust') && !rolesNow.roles.stock_controller.includes('pos.sell'));
  await fail('POST', '/api/users', { username: 'bad1', full_name: 'Bad', role: 'warehouse', password: 'Whatever#123' }, 400);
  const scLogin = await login('stock1', 'Stock#12345'); assert.strictEqual(scLogin.role, 'stock_controller');
  assert.ok(scLogin.permissions.includes('purchases.receive') && scLogin.permissions.includes('products.manage') && !scLogin.permissions.includes('pos.sell'));
  await ok('GET', '/api/data/products?limit=1'); await ok('GET', '/api/data/purchases'); await ok('GET', '/api/data/movements');
  await fail('GET', '/api/receipt-verification?code=AAAA-BBBB-CCCC', null, 403); await fail('GET', '/api/session/current', null, 403); await fail('PUT', '/api/settings', { business_name: 'x' }, 403); await fail('GET', '/api/users/' + sc.id, null, 403);
  step('Stock Controller role: stock, purchasing and suppliers yes; POS, settings, users no');
  await login('admin', 'Admin#12345');
  await ok('PUT', '/api/permissions/roles/stock_controller', { permissions: ['products.view'] });
  await login('stock1', 'Stock#12345'); await fail('POST', '/api/stock/adjust', { product_id: 1, qty: 1, reason: 'x' }, 403); step('Stock Controller permissions are editable');
  await login('admin', 'Admin#12345');

  // theme colours: public read, validated admin write
  cookie = ''; const th0 = await ok('GET', '/api/theme'); assert.deepStrictEqual(th0, { brand: '#972828', bg: '#f6efdc', side: '#5a1717' });
  await login('admin', 'Admin#12345');
  await fail('PUT', '/api/settings', { theme_brand: 'red' }, 400); await fail('PUT', '/api/settings', { theme_bg: '#12345' }, 400);
  await ok('PUT', '/api/settings', { theme_brand: '#0F766E' }); cookie = ''; assert.strictEqual((await ok('GET', '/api/theme')).brand, '#0f766e');
  await login('till1', 'Cashier#123'); await fail('PUT', '/api/settings', { theme_brand: '#000000' }, 403);
  await login('admin', 'Admin#12345'); await ok('PUT', '/api/settings', { theme_brand: '#972828' }); step('theme: maroon & cream default, public read, validated admin-only write');
  // price list chosen when opening a POS session, approved by a manager/administrator
  await login('admin', 'Admin#12345');
  const wholesale = 'T1,Renamed Test Product 1,test cat,each,4,8';   // a second list that prices T1 at 8 (the default list has it at 11.5)
  const impW = await ok('POST', '/api/import/products', { csv: ['SKU,Product,Category,Unit,Cost Price,Selling Price', wholesale].join('\r\n'), filename: 'w.csv', options: { price_list_name: 'Wholesale', vat_rate: 15, make_default: false, update_existing: false } });
  assert.strictEqual(impW.is_default, false); assert.ok(impW.price_list_id);
  const pT1 = (await ok('GET', '/api/data/products?q=T1&limit=50')).rows.find((r) => r.sku === 'T1'); assert.ok(pT1 && pT1.price > 8);
  await ok('POST', '/api/users', { username: 'till2', full_name: 'Till Two', role: 'cashier', password: 'Cashier#123' });
  await login('till2', 'Cashier#123');
  assert.deepStrictEqual((await ok('GET', '/api/session/price-lists')).map((l) => l.name), ['List A', 'Wholesale']);
  const wlId = impW.price_list_id;
  await fail('POST', '/api/session/open', { float: { USD: 5 }, price_list_id: wlId }, 403);                                                         // no approval at all
  await fail('POST', '/api/session/open', { float: { USD: 5 }, price_list_id: wlId, approver_username: 'mgr1', approver_password: 'wrong-pass' }, 403);   // wrong password
  await fail('POST', '/api/session/open', { float: { USD: 5 }, price_list_id: wlId, approver_username: 'nobody', approver_password: 'Manager#123' }, 403);   // unknown approver
  await fail('POST', '/api/session/open', { float: { USD: 5 }, price_list_id: wlId, approver_username: 'till2', approver_password: 'Cashier#123' }, 403);   // a cashier cannot approve
  await fail('POST', '/api/session/open', { float: { USD: 5 }, price_list_id: 99999, approver_username: 'mgr1', approver_password: 'Manager#123' }, 400);
  assert.strictEqual(await ok('GET', '/api/session/current'), null);
  const ws = await ok('POST', '/api/session/open', { float: { USD: 5 }, price_list_id: wlId, approver_username: 'mgr1', approver_password: 'Manager#123' });
  assert.strictEqual(ws.price_list_name, 'Wholesale'); assert.ok(ws.price_approved_by_name === 'Mgr One');
  const wp = (await ok('GET', `/api/data/products?q=T1&price_list_id=${wlId}&limit=50`)).rows.find((r) => r.sku === 'T1'); assert.strictEqual(wp.price, 8);
  assert.strictEqual((await ok('GET', '/api/pos/scan?code=T1')).price, 8);
  const wsale = await ok('POST', '/api/sales', { items: [{ product_id: pT1.id, qty: 2 }], payments: [{ method: 'cash_usd', amount: 20 }] });
  assert.strictEqual(wsale.total, 16); assert.strictEqual((await ok('GET', `/api/sales/${wsale.id}`)).items[0].price, 8);   // sold at the approved list's price
  const wz = await ok('POST', `/api/session/${ws.id}/close`, { counted: { USD: 5 + 16 - 4, BWP: 0, ZAR: 0 } });
  assert.deepStrictEqual(wz.price_list, { name: 'Wholesale', approved_by: 'Mgr One' }); assert.ok((await call('GET', `/api/session/${ws.id}/z.html`)).data.includes('Price list'));
  const ds = await ok('POST', '/api/session/open', { float: { USD: 5 }, price_list_id: (await ok('GET', '/api/data/price_lists')).rows.find((r) => r.is_default).id });   // the default list needs no approval
  assert.ok(!ds.price_list_id); assert.strictEqual((await ok('GET', '/api/pos/scan?code=T1')).price, pT1.price); step('non-default price list needs a manager/administrator password; the session then sells at that list; default needs none');
  await login('admin', 'Admin#12345');
  await ok('POST', '/api/users', { username: 'till3', full_name: 'Till Three', role: 'cashier', password: 'Cashier#123' });
  await login('till3', 'Cashier#123');
  const adm2 = await ok('POST', '/api/session/open', { float: { USD: 1 }, price_list_id: wlId, approver_username: 'admin', approver_password: 'Admin#12345' });
  assert.strictEqual(adm2.price_list_name, 'Wholesale'); assert.strictEqual(adm2.price_approved_by_name, 'Administrator'); step('administrators can approve too');
  await login('admin', 'Admin#12345');
  // voided sales page: session id, cashier, reason, who voided
  await login('admin', 'Admin#12345');
  const vs = await ok('GET', '/api/data/voided_sales?limit=50');
  assert.ok(vs.total >= 2 && vs.rows.every((r) => r.session_id > 0 && r.cashier && r.void_reason && r.voided_by && r.voided_at && r.number));
  assert.ok(vs.rows.some((r) => r.number === ps2.number)); assert.ok(!vs.rows.some((r) => r.number === bwpSale.number));   // completed sales are not listed
  const one = vs.rows.find((r) => r.number === ps2.number); assert.strictEqual(one.void_reason, 'test'); assert.ok(one.items >= 1 && one.total === ps2.total && one.customer === 'Prepaid Pat');
  assert.strictEqual((await ok('GET', `/api/data/voided_sales?session_id=${one.session_id}`)).rows.every((r) => r.session_id === one.session_id), true);
  assert.ok((await ok('GET', `/api/data/voided_sales?q=${one.session_id}`)).total >= 1); assert.strictEqual((await ok('GET', '/api/data/voided_sales?q=zzznothing')).total, 0);
  assert.strictEqual((await ok('GET', '/api/data/voided_sales?from=2099-01-01')).total, 0);
  const vpdf = await call('GET', '/api/data/voided_sales/pdf', null, { raw: true }); assert.strictEqual(Buffer.from(await vpdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  const vx = await call('GET', '/api/data/voided_sales/xlsx', null, { raw: true }); assert.strictEqual(vx.status, 200);
  await login('till1', 'Cashier#123'); assert.strictEqual((await ok('GET', '/api/data/voided_sales')).total, 0);   // a cashier sees only their own voided sales
  await login('admin', 'Admin#12345'); step('voided sales list: session, cashier, reason, voided-by; filters, PDF/xlsx; cashiers see only their own');
  // kitchen orders: Pending -> Processing -> Ready -> (Partially) Collected
  await login('admin', 'Admin#12345');
  await ok('POST', '/api/users', { username: 'chef1', full_name: 'Chef One', role: 'kitchen', password: 'Kitchen#123' });
  const kSale = await ok('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 2 }, { product_id: p2.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 50 }] });
  assert.match(kSale.order_number, /^K-\d{6}$/); assert.ok((await call('GET', `/api/sales/${kSale.id}/receipt.html`)).data.includes(`Order #</span><span>${kSale.order_number}`));
  const kb0 = await ok('GET', '/api/kitchen/orders'); const kOrder = kb0.open.find((o) => o.number === kSale.order_number);
  assert.strictEqual(kOrder.status, 'pending'); assert.strictEqual(kOrder.label, 'Pending'); assert.strictEqual(kOrder.items.length, 2);
  const [kiA, kiB] = kOrder.items;   // A: qty 2, B: qty 1
  await login('chef1', 'Kitchen#123');
  assert.ok((await ok('GET', '/api/kitchen/orders')).open.some((o) => o.id === kOrder.id));
  await fail('POST', `/api/kitchen/orders/${kOrder.id}/collect`, { all: true }, 403); await fail('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 50 }] }, 403);
  await fail('GET', '/api/data/sales', null, 403);
  await fail('POST', `/api/kitchen/orders/${kOrder.id}/status`, { status: 'ready' }, 409);   // must be Processing first
  await fail('POST', `/api/kitchen/orders/${kOrder.id}/status`, { status: 'collected' }, 409);
  assert.strictEqual((await ok('POST', `/api/kitchen/orders/${kOrder.id}/status`, { status: 'processing' })).status, 'processing');
  await fail('POST', `/api/kitchen/orders/${kOrder.id}/status`, { status: 'processing' }, 409);
  await login('till1', 'Cashier#123');
  await fail('POST', `/api/kitchen/orders/${kOrder.id}/status`, { status: 'ready' }, 403);   // cashiers do not process
  await fail('POST', `/api/kitchen/orders/${kOrder.id}/collect`, { all: true }, 409);   // not ready yet
  await login('chef1', 'Kitchen#123');
  const readyO = await ok('POST', `/api/kitchen/orders/${kOrder.id}/status`, { status: 'ready' }); assert.strictEqual(readyO.label, 'Ready for Collection'); assert.strictEqual(readyO.ready_by_name, 'Chef One');
  await login('till1', 'Cashier#123');
  await fail('POST', `/api/kitchen/orders/${kOrder.id}/collect`, { items: [] }, 400); await fail('POST', `/api/kitchen/orders/${kOrder.id}/collect`, { items: [{ id: kiA.id, qty: 5 }] }, 400); await fail('POST', `/api/kitchen/orders/${kOrder.id}/collect`, { items: [{ id: 99999 }] }, 400);
  const part1 = await ok('POST', `/api/kitchen/orders/${kOrder.id}/collect`, { items: [{ id: kiA.id, qty: 1 }] });
  assert.strictEqual(part1.status, 'partial'); assert.strictEqual(part1.label, 'Partially Collected'); assert.strictEqual(part1.items.find((x) => x.id === kiA.id).collected_qty, 1);
  const part2 = await ok('POST', `/api/kitchen/orders/${kOrder.id}/collect`, { items: [{ id: kiB.id }] }); assert.strictEqual(part2.status, 'partial');   // item A still has 1 outstanding
  const fullO = await ok('POST', `/api/kitchen/orders/${kOrder.id}/collect`, { all: true }); assert.strictEqual(fullO.status, 'collected'); assert.strictEqual(fullO.label, 'Fully Collected'); assert.ok(fullO.items.every((x) => x.collected_qty === x.qty)); assert.strictEqual(fullO.collected_by_name, 'Till One');
  await fail('POST', `/api/kitchen/orders/${kOrder.id}/collect`, { all: true }, 409);
  const hist = await ok('GET', `/api/kitchen/orders/${kOrder.id}`); assert.deepStrictEqual(hist.events.map((e) => e.status), ['pending', 'processing', 'ready', 'partial', 'partial', 'collected']); assert.ok(hist.events.some((e) => /Collected: .* x1/.test(e.note || '')));
  assert.ok((await ok('GET', '/api/kitchen/orders')).done.some((o) => o.id === kOrder.id)); step('kitchen order flow: kitchen staff process it, the cashier collects it fully or in parts');
  await login('admin', 'Admin#12345');
  const vSale = await ok('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 50 }] });
  await ok('POST', `/api/sales/${vSale.id}/void`, { reason: 'kitchen test' });
  assert.strictEqual((await ok('GET', `/api/data/kitchen_orders?q=${vSale.order_number}`)).rows[0].status, 'cancelled');   // voiding cancels the order
  const pSale = await ok('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 2 }], payments: [{ method: 'cash_usd', amount: 50 }] });
  const pOrder = (await ok('GET', '/api/kitchen/orders')).open.find((o) => o.number === pSale.order_number);
  await ok('POST', `/api/kitchen/orders/${pOrder.id}/status`, { status: 'processing' }); await ok('POST', `/api/kitchen/orders/${pOrder.id}/status`, { status: 'ready' });
  await ok('POST', `/api/kitchen/orders/${pOrder.id}/collect`, { items: [{ id: pOrder.items[0].id, qty: 1 }] });
  const blockedV = await fail('POST', `/api/sales/${pSale.id}/void`, { reason: 'x' }, 400); assert.match(blockedV.error, /partly collected/);
  const kdata = await ok('GET', '/api/data/kitchen_orders?limit=50'); assert.ok(kdata.rows.some((r) => r.status_label === 'Partially Collected') && kdata.rows.some((r) => r.status_label === 'Fully Collected') && kdata.rows.some((r) => r.status_label === 'Cancelled'));
  for (const f of ['pdf', 'xlsx']) assert.strictEqual((await call('GET', `/api/data/kitchen_orders/${f}`, null, { raw: true })).status, 200);
  await ok('PUT', '/api/settings', { kitchen_enabled: '0' }); const offSale = await ok('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 50 }] }); assert.strictEqual(offSale.order_number, null);
  await ok('PUT', '/api/settings', { kitchen_enabled: '1' }); step('voiding cancels an order (refused once part was collected); order list/report; kitchen orders can be switched off');
  // pausing an order with a reason, and full order details
  await login('admin', 'Admin#12345');
  const hSale = await ok('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 2 }], payments: [{ method: 'cash_usd', amount: 50 }] });
  const hOrder = (await ok('GET', '/api/kitchen/orders')).open.find((o) => o.number === hSale.order_number);
  await login('till1', 'Cashier#123'); await fail('POST', `/api/kitchen/orders/${hOrder.id}/pause`, { reason: 'x' }, 403); await fail('POST', `/api/kitchen/orders/${hOrder.id}/resume`, {}, 403);
  await login('chef1', 'Kitchen#123');
  await fail('POST', `/api/kitchen/orders/${hOrder.id}/pause`, {}, 400); await fail('POST', `/api/kitchen/orders/${hOrder.id}/pause`, { reason: '   ' }, 400); await fail('POST', `/api/kitchen/orders/${hOrder.id}/resume`, {}, 409);
  const held = await ok('POST', `/api/kitchen/orders/${hOrder.id}/pause`, { reason: 'Waiting for bread delivery' });
  assert.ok(held.paused && held.label === 'On Hold' && held.status === 'pending' && held.pause_reason === 'Waiting for bread delivery' && held.paused_by_name === 'Chef One');
  await fail('POST', `/api/kitchen/orders/${hOrder.id}/pause`, { reason: 'again' }, 409);
  const blockedStep = await fail('POST', `/api/kitchen/orders/${hOrder.id}/status`, { status: 'processing' }, 409); assert.match(blockedStep.error, /on hold/);
  assert.ok((await ok('GET', '/api/kitchen/orders')).open.find((o) => o.id === hOrder.id).paused);
  await login('admin', 'Admin#12345');
  assert.strictEqual((await ok('GET', `/api/data/kitchen_orders?status=paused&q=${hSale.order_number}`)).rows[0].status_label, 'On Hold');
  assert.strictEqual((await ok('GET', `/api/data/kitchen_orders?status=pending&q=${hSale.order_number}`)).total, 0);
  await login('chef1', 'Kitchen#123');
  const back = await ok('POST', `/api/kitchen/orders/${hOrder.id}/resume`, {}); assert.ok(!back.paused && back.status === 'pending' && back.pause_reason === null);
  await ok('POST', `/api/kitchen/orders/${hOrder.id}/status`, { status: 'processing' }); const held2 = await ok('POST', `/api/kitchen/orders/${hOrder.id}/pause`, { reason: 'Oven fault' }); assert.strictEqual(held2.status, 'processing');
  await ok('POST', `/api/kitchen/orders/${hOrder.id}/resume`, {}); await ok('POST', `/api/kitchen/orders/${hOrder.id}/status`, { status: 'ready' });
  await fail('POST', `/api/kitchen/orders/${hOrder.id}/pause`, { reason: 'too late' }, 409);
  const det = await ok('GET', `/api/kitchen/orders/${hOrder.id}`);
  assert.ok(det.items[0].price > 0 && det.items[0].total > 0 && det.sale_total === hSale.total && det.methods === 'cash_usd');
  assert.deepStrictEqual(det.events.map((e) => e.status), ['pending', 'paused', 'resumed', 'processing', 'paused', 'resumed', 'ready']);
  assert.ok(det.events.some((e) => e.note === 'Oven fault'));
  await login('admin', 'Admin#12345'); step('orders can be paused with a reason and resumed; held orders cannot move on; full details with history');
  // work area chosen at login
  await ok('POST', '/api/auth/logout'); cookie = '';
  await fail('POST', '/api/auth/login', { username: 'till1', password: 'Cashier#123' }, 400);
  await fail('POST', '/api/auth/login', { username: 'till1', password: 'Cashier#123', work_area: 'Kitchen 9' }, 400);
  await fail('POST', '/api/auth/login', { username: 'till1', password: 'wrong', work_area: 'VIP' }, 401);
  assert.deepStrictEqual(await ok('GET', '/api/auth/work-areas'), ['VIP', 'Restaurant A', 'Restaurant B', 'Media']);
  const waUser = await ok('POST', '/api/auth/login', { username: 'till1', password: 'Cashier#123', work_area: 'Restaurant B' });
  assert.strictEqual(waUser.work_area, 'Restaurant B'); assert.strictEqual((await ok('GET', '/api/auth/me')).work_area, 'Restaurant B');
  const waSale = await ok('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 50 }] });
  assert.strictEqual((await ok('GET', `/api/sales/${waSale.id}`)).work_area, 'Restaurant B');
  assert.match((await call('GET', `/api/sales/${waSale.id}/receipt.html`)).data, /<div class="r b"><span>Area<\/span><span>Restaurant B<\/span>/);
  assert.strictEqual((await call('GET', `/api/sales/${waSale.id}/receipt.pdf`, null, { raw: true })).status, 200);
  await login('till1', 'Cashier#123'); await ok('POST', '/api/auth/login', { username: 'till1', password: 'Cashier#123', work_area: 'Media' });   // signing in again changes the area; earlier sales keep theirs
  assert.strictEqual((await ok('GET', `/api/sales/${waSale.id}`)).work_area, 'Restaurant B');
  const admUser = await login('admin', 'Admin#12345'); assert.strictEqual(admUser.work_area, null);
  await ok('POST', '/api/auth/login', { username: 'admin', password: 'Admin#12345' });   // other roles need no area
  const adminSale = await ok('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 50 }] });
  assert.ok(!(await call('GET', `/api/sales/${adminSale.id}/receipt.html`)).data.includes('<span>Area</span>'));
  step('cashiers must pick a Restaurant/Work Area at sign-in; it is stored on their sales and printed in bold on receipts');
  // change in USD and ZAR on receipts and tax invoices; work area on the kitchen board
  await login('till1', 'Cashier#123');
  const cz = await ok('POST', '/api/sales', { items: [{ product_id: p1.id, qty: 1 }], payments: [{ method: 'cash_usd', amount: 50 }] });
  const czFull = await ok('GET', `/api/sales/${cz.id}`); const czRate = czFull.rates.ZAR; const czChange = Math.round(czFull.change_usd * 100) / 100;
  const czRc = (await call('GET', `/api/sales/${cz.id}/receipt.html`)).data;
  assert.ok(czRc.includes('<span>Change (USD)</span>') && czRc.includes('<span>Change (ZAR)</span>'));
  assert.ok(czRc.includes(`R ${(Math.round(czChange * czRate * 100) / 100).toFixed(2)}`), 'ZAR change amount');
  assert.strictEqual((await call('GET', `/api/sales/${cz.id}/receipt.pdf`, null, { raw: true })).status, 200);
  const czInv = await ok('POST', `/api/sales/${cz.id}/invoice`, {});
  const czInvHtml = (await call('GET', `/api/sales/${cz.id}/invoice.html`)).data;
  assert.ok(/Change given: \$ ?[\d.,]+ USD \/ R? ?[\d.,]+ ZAR/.test(czInvHtml), 'invoice shows both');
  assert.strictEqual((await call('GET', `/api/sales/${cz.id}/invoice.pdf`, null, { raw: true })).status, 200);
  const kzo = (await ok('GET', '/api/kitchen/orders')).open.find((o) => o.number === cz.order_number);
  assert.strictEqual(kzo.work_area, 'VIP'); assert.strictEqual((await ok('GET', `/api/kitchen/orders/${kzo.id}`)).work_area, 'VIP');
  const kl = await ok('GET', '/api/data/kitchen_orders?work_area=VIP&q=VIP'); assert.ok(kl.rows.length >= 1 && kl.rows.every((r) => r.work_area === 'VIP'));
  await login('admin', 'Admin#12345'); await ok('PUT', '/api/settings', { receipt_change_usd_zar: '0' });
  const offRc = (await call('GET', `/api/sales/${cz.id}/receipt.html`)).data; assert.ok(offRc.includes('<span>Change (USD)</span>') && !offRc.includes('<span>Change (ZAR)</span>'));
  assert.ok(!(await call('GET', `/api/sales/${cz.id}/invoice.html`)).data.includes(' ZAR'));
  await ok('PUT', '/api/settings', { receipt_change_usd_zar: '1' });
  step('receipt and tax invoice show change in USD and ZAR (switchable in Settings); kitchen shows the work area');
  await fail('PUT', `/api/users/${adm.id}/permissions`, { overrides: { 'pos.sell': 'deny' } }, 400); step('administrators cannot be restricted');

  console.log(`\nAll ${n} checks passed.`);
})().then(() => { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(0); })
  .catch((e) => { console.error('\nFAILED:', e.message); srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(1); });
