/**
 * Loads DEMO data (products, customers, suppliers, sample sales) and demo logins.
 * Do not run against a production database.   Usage: npm run seed
 */
const bcrypt = require('bcryptjs');
const { db, moveStock, nextNumber } = require('./db');
const { createSale } = require('./sales');
const { computeReport, closeSession } = require('./session');
// the demo's past sales are history: do not turn them into open kitchen orders
db.prepare("UPDATE settings SET value = '0' WHERE key = 'kitchen_enabled'").run();

if (db.prepare('SELECT COUNT(*) c FROM products').get().c > 0) {
  console.log('Database already contains products; refusing to seed.');
  process.exit(0);
}

require('./perms').seed();
const hash = (p) => bcrypt.hashSync(p, 10);
const upUser = db.prepare(`INSERT INTO users(username,full_name,password_hash,role,must_change) VALUES (?,?,?,?,0)
  ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash, must_change=0`);
upUser.run('admin', 'Administrator', hash('admin123'), 'admin');
upUser.run('manager', 'Tendai Moyo', hash('manager123'), 'manager');
upUser.run('cashier', 'Rudo Chikafu', hash('cashier123'), 'cashier');

const set = db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
Object.entries({
  business_name: 'Zambezi Trading (Pvt) Ltd', business_address: '45 Samora Machel Ave, Harare', business_phone: '+263 242 700 100',
  business_email: 'sales@zambezitrading.example', business_tin: '2000123456', business_vat: '10012345', fiscal_device_serial: 'DEMO-FD-0001',
}).forEach(([k, v]) => set.run(k, v));

const cats = ['Groceries', 'Beverages', 'Household', 'Personal Care', 'Stationery', 'Electronics'];
const catId = {};
cats.forEach((c) => { catId[c] = db.prepare('INSERT INTO categories(name) VALUES (?)').run(c).lastInsertRowid; });

const sup = [
  ['Delta Distributors', 'Farai Ncube', 'orders@delta.example', '+263 77 111 2233', 'Workington, Harare', '2000765432'],
  ['Pioneer Wholesale', 'Chipo Dube', 'sales@pioneer.example', '+263 71 444 5566', 'Belmont, Bulawayo', '2000987654'],
  ['Eastern Imports', 'Tapiwa Sibanda', 'info@eastern.example', '+263 78 987 6543', 'Mutare', ''],
];
const supId = sup.map((s) => db.prepare('INSERT INTO suppliers(name,contact_person,email,phone,address,tin) VALUES (?,?,?,?,?,?)').run(...s).lastInsertRowid);

const prods = [
  ['Maize Meal 10kg', 'Groceries', 7.5, 9.8, 15, 60], ['Cooking Oil 2L', 'Groceries', 4.2, 5.9, 15, 45], ['Sugar 2kg', 'Groceries', 2.6, 3.6, 15, 80],
  ['Rice 2kg', 'Groceries', 2.9, 3.95, 15, 50], ['Salt 1kg', 'Groceries', 0.5, 0.8, 15, 120], ['White Bread', 'Groceries', 0.9, 1.3, 0, 40],
  ['Eggs Tray (30)', 'Groceries', 4.0, 5.2, 0, 25], ['Tea Bags 100s', 'Groceries', 1.8, 2.6, 15, 70], ['Peanut Butter 400g', 'Groceries', 1.6, 2.4, 15, 55],
  ['Cola 2L', 'Beverages', 1.1, 1.7, 15, 90], ['Orange Juice 1L', 'Beverages', 1.3, 2.0, 15, 48], ['Mineral Water 500ml', 'Beverages', 0.3, 0.6, 15, 200],
  ['Maheu 500ml', 'Beverages', 0.6, 1.0, 15, 60], ['Energy Drink 330ml', 'Beverages', 0.8, 1.4, 15, 8], ['Dish Soap 750ml', 'Household', 1.5, 2.3, 15, 35],
  ['Laundry Powder 2kg', 'Household', 3.8, 5.5, 15, 30], ['Bleach 1L', 'Household', 1.0, 1.7, 15, 40], ['Toilet Paper 9s', 'Household', 2.4, 3.5, 15, 60],
  ['Candles 6s', 'Household', 0.9, 1.5, 15, 3], ['Bath Soap 150g', 'Personal Care', 0.5, 0.9, 15, 150], ['Toothpaste 100ml', 'Personal Care', 1.1, 1.8, 15, 70],
  ['Roll-on Deodorant', 'Personal Care', 1.4, 2.4, 15, 45], ['Body Lotion 400ml', 'Personal Care', 2.2, 3.6, 15, 28], ['Shampoo 400ml', 'Personal Care', 2.0, 3.2, 15, 33],
  ['Exercise Book A4', 'Stationery', 0.4, 0.8, 15, 200], ['Ballpoint Pens 10s', 'Stationery', 0.7, 1.2, 15, 90], ['A4 Paper Ream', 'Stationery', 3.5, 5.0, 15, 4],
  ['Marker Pens 4s', 'Stationery', 1.1, 1.9, 15, 36], ['USB Flash Drive 32GB', 'Electronics', 4.5, 7.5, 15, 22], ['Phone Charger USB-C', 'Electronics', 3.0, 5.5, 15, 18],
  ['AA Batteries 4s', 'Electronics', 1.2, 2.2, 15, 60], ['LED Bulb 9W', 'Electronics', 1.0, 1.9, 15, 0], ['Earphones', 'Electronics', 2.0, 3.9, 15, 26],
];
const pIds = [];
prods.forEach(([name, cat, cost, price, vat, stock], i) => {
  const pid = db.prepare('INSERT INTO products(sku,barcode,name,category_id,supplier_id,cost,price,tax_rate,reorder_level) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(`SKU${String(i + 1).padStart(4, '0')}`, `600${String(1000000 + i * 7919).slice(0, 9)}`, name, catId[cat], supId[i % supId.length], cost, price, vat, Math.max(5, Math.round(stock / 4))).lastInsertRowid;
  pIds.push(pid);
  if (stock > 0) moveStock({ productId: pid, type: 'opening', qty: stock, note: 'Opening stock', userId: 1 });
});

const custs = [
  ['Mukuru Holdings', 'accounts@mukuru.example', '+263 77 200 3000', '12 Borrowdale Rd, Harare', '2000555111', '10055511'],
  ['Grace Nyathi', 'grace@example.com', '+263 71 555 1212', 'Bulawayo', '', ''],
  ['Sunrise Lodge', 'bookings@sunrise.example', '+263 78 321 4567', 'Victoria Falls', '2000333444', ''],
  ['Peter Chuma', '', '+263 77 888 9999', 'Gweru', '', ''],
];
const cIds = custs.map((c) => db.prepare('INSERT INTO customers(name,email,phone,address,tin,vat_number) VALUES (?,?,?,?,?,?)').run(...c).lastInsertRowid);

// sample purchase order (received) and an open one
const po = db.prepare("INSERT INTO purchase_orders(number,supplier_id,status,total,created_by,received_at) VALUES (?,?,'ordered',0,1,NULL)").run(nextNumber('po', 'PO-'), supId[0]).lastInsertRowid;
[[pIds[0], 40, 7.5], [pIds[1], 24, 4.2]].forEach(([p, q, c]) => db.prepare('INSERT INTO purchase_items(po_id,product_id,qty,cost) VALUES (?,?,?,?)').run(po, p, q, c));
db.prepare('UPDATE purchase_orders SET total = ? WHERE id = ?').run(40 * 7.5 + 24 * 4.2, po);

// 14 days of sample sales
const cashier = db.prepare('SELECT * FROM users WHERE username = ?').get('cashier');
const methods = [['cash_usd'], ['cash_zar'], ['ecocash'], ['onemoney'], ['innbucks'], ['cash_bwp'], ['cash_usd']];
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (let day = 13; day >= 0; day--) {
  // opened "now" so the 24h auto-close doesn't fire mid-seed; back-dated just before closing
  const sid = db.prepare('INSERT INTO pos_sessions(user_id, float_usd, float_zar) VALUES (?, 50, 500)').run(cashier.id).lastInsertRowid;
  const n = 3 + Math.floor(rnd() * 5);
  for (let k = 0; k < n; k++) {
    const items = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => ({ product_id: pIds[Math.floor(rnd() * pIds.length)], qty: 1 + Math.floor(rnd() * 3) }));
    const ids = [...new Set(items.map((i) => i.product_id))];
    const uniq = ids.map((id) => items.find((i) => i.product_id === id));
    const total = uniq.reduce((a, i) => a + db.prepare('SELECT price FROM products WHERE id=?').get(i.product_id).price * i.qty, 0);
    const m = methods[Math.floor(rnd() * methods.length)][0];
    const pay = m === 'cash_zar' ? { method: m, amount: Math.ceil(total * 18.5 * 100) / 100 + 5 }
      : m === 'cash_bwp' ? { method: m, amount: Math.ceil(total * 13.5) }
      : m === 'cash_usd' ? { method: m, amount: Math.ceil(total) }
      : { method: m, amount: Math.round(total * 100) / 100, phone: '0771234567', reference: `TX${Math.floor(rnd() * 1e8)}` };
    try {
      const r = createSale({ items: uniq, payments: [pay], customer_id: rnd() > 0.7 ? cIds[Math.floor(rnd() * cIds.length)] : null }, cashier);
      const ts = `datetime('now','localtime','-${day} day','-${Math.floor(rnd() * 600)} minutes')`;
      db.prepare(`UPDATE sales SET created_at = ${ts} WHERE id = ?`).run(r.id);
    } catch (e) { /* out of stock for random item: skip */ }
  }
  // end of day: close the shift with a small cash variance, which generates the stored Z report
  db.prepare(`UPDATE pos_sessions SET opened_at = datetime(date('now','localtime','-${day} day'), '+7 hours', '+30 minutes') WHERE id = ?`).run(sid);
  const exp = computeReport(sid, 'X').cash;
  const counted = Object.fromEntries(exp.by_currency.map((c) => [c.code, c.code === 'USD' ? Math.max(c.expected - (day % 3 === 0 ? 0.5 : 0), 0) : c.expected]));
  closeSession(sid, { counted }, null,
    { reason: 'manual', at: db.prepare(`SELECT datetime(date('now','localtime','-${day} day'), '+19 hours') t`).get().t });
}
db.prepare("UPDATE settings SET value = '1' WHERE key = 'kitchen_enabled'").run();
console.log('Demo data loaded.\n  admin/admin123   manager/manager123   cashier/cashier123\nChange these passwords before real use.');
