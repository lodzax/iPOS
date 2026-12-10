const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, process.env.DB_FILE || 'inventory.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const NOW = "datetime('now','localtime')";

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','manager','cashier','stock_controller','kitchen')),
  active INTEGER NOT NULL DEFAULT 1,
  must_change INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT,
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  contact_person TEXT, email TEXT, phone TEXT, address TEXT, tin TEXT, notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT, phone TEXT, address TEXT, tin TEXT, vat_number TEXT, notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE COLLATE NOCASE,
  barcode TEXT UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  category_id INTEGER REFERENCES categories(id),
  supplier_id INTEGER REFERENCES suppliers(id),
  unit TEXT NOT NULL DEFAULT 'each',
  cost REAL NOT NULL DEFAULT 0,
  price REAL NOT NULL DEFAULT 0,
  tax_rate REAL NOT NULL DEFAULT 15,
  stock REAL NOT NULL DEFAULT 0,
  reorder_level REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE INDEX IF NOT EXISTS idx_products_name ON products(name);
CREATE TABLE IF NOT EXISTS stock_movements (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  type TEXT NOT NULL CHECK (type IN ('opening','purchase','sale','void','adjustment')),
  qty REAL NOT NULL,
  balance REAL NOT NULL,
  reference TEXT, note TEXT,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE INDEX IF NOT EXISTS idx_movements_product ON stock_movements(product_id);

CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  customer_id INTEGER REFERENCES customers(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','voided')),
  subtotal REAL NOT NULL, discount REAL NOT NULL DEFAULT 0, total REAL NOT NULL, tax REAL NOT NULL,
  zar_rate REAL NOT NULL, change_usd REAL NOT NULL DEFAULT 0,
  void_reason TEXT, voided_by INTEGER REFERENCES users(id), voided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(created_at);
CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  sku TEXT NOT NULL, name TEXT NOT NULL,
  qty REAL NOT NULL, price REAL NOT NULL, cost REAL NOT NULL, tax_rate REAL NOT NULL,
  discount REAL NOT NULL DEFAULT 0, total REAL NOT NULL, tax REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('cash_usd','cash_zar','ecocash','onemoney','innbucks')),
  currency TEXT NOT NULL,
  tendered REAL NOT NULL,
  rate REAL NOT NULL,
  amount_usd REAL NOT NULL,
  reference TEXT, phone TEXT
);
CREATE INDEX IF NOT EXISTS idx_payments_sale ON payments(sale_id);
CREATE TABLE IF NOT EXISTS fiscal_invoices (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  sale_id INTEGER NOT NULL UNIQUE REFERENCES sales(id),
  buyer_name TEXT, buyer_tin TEXT, buyer_vat TEXT, buyer_address TEXT,
  verification_code TEXT NOT NULL,
  device_serial TEXT, fiscal_day TEXT,
  issued_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE TABLE IF NOT EXISTS purchase_orders (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ordered','partial','received','cancelled')),
  notes TEXT, total REAL NOT NULL DEFAULT 0,
  received_at TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE TABLE IF NOT EXISTS purchase_items (
  id INTEGER PRIMARY KEY,
  po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty REAL NOT NULL, cost REAL NOT NULL, received_qty REAL NOT NULL DEFAULT 0
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS pos_sessions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  opened_at TEXT NOT NULL DEFAULT (${NOW}),
  float_usd REAL NOT NULL DEFAULT 0, float_zar REAL NOT NULL DEFAULT 0,
  closed_at TEXT, closed_by INTEGER REFERENCES users(id),
  close_reason TEXT CHECK (close_reason IN ('manual','auto')),
  counted_usd REAL, counted_zar REAL, notes TEXT,
  z_number TEXT UNIQUE,
  report TEXT
);
-- a user can only ever have one open session
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_open_session ON pos_sessions(user_id) WHERE status = 'open';
`);
if (!db.prepare('PRAGMA table_info(sales)').all().some((c) => c.name === 'session_id')) {
  db.exec('ALTER TABLE sales ADD COLUMN session_id INTEGER REFERENCES pos_sessions(id)');
}
db.exec('CREATE INDEX IF NOT EXISTS idx_sales_session ON sales(session_id)');

db.exec(`
CREATE TABLE IF NOT EXISTS goods_receipts (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  po_id INTEGER REFERENCES purchase_orders(id),
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  supplier_ref TEXT, notes TEXT,
  total REAL NOT NULL DEFAULT 0,
  user_id INTEGER REFERENCES users(id),
  received_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE INDEX IF NOT EXISTS idx_grn_po ON goods_receipts(po_id);
CREATE TABLE IF NOT EXISTS grn_items (
  id INTEGER PRIMARY KEY,
  grn_id INTEGER NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  po_item_id INTEGER REFERENCES purchase_items(id),
  qty REAL NOT NULL, cost REAL NOT NULL
);
`);
if (!db.prepare('PRAGMA table_info(goods_receipts)').all().some((c) => c.name === 'status')) {
  db.exec("ALTER TABLE goods_receipts ADD COLUMN status TEXT NOT NULL DEFAULT 'posted'");   // 'draft' = saved but stock not yet received
}
for (const [col, ddl] of [['expected_date', 'TEXT'], ['short_closed', 'INTEGER NOT NULL DEFAULT 0']]) {
  if (!db.prepare('PRAGMA table_info(purchase_orders)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE purchase_orders ADD COLUMN ${col} ${ddl}`);
}

db.exec(`
CREATE TABLE IF NOT EXISTS role_permissions (role TEXT NOT NULL, permission TEXT NOT NULL, PRIMARY KEY (role, permission));
CREATE TABLE IF NOT EXISTS user_permissions (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission TEXT NOT NULL, granted INTEGER NOT NULL CHECK (granted IN (0,1)),
  PRIMARY KEY (user_id, permission)
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS price_lists (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  source TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_default_price_list ON price_lists(is_default) WHERE is_default = 1;
CREATE TABLE IF NOT EXISTS price_list_items (
  price_list_id INTEGER NOT NULL REFERENCES price_lists(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  cost REAL NOT NULL, price REAL NOT NULL,
  PRIMARY KEY (price_list_id, product_id)
);
`);

// ---- prepaid customer accounts: a ledger of signed USD amounts; the balance is the sum
db.exec(`
CREATE TABLE IF NOT EXISTS prepaid_accounts (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id),
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE TABLE IF NOT EXISTS prepaid_txns (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  type TEXT NOT NULL CHECK (type IN ('topup','payment','refund','adjustment')),
  amount_usd REAL NOT NULL,            -- + adds to the balance, - spends it
  method TEXT, currency TEXT, tendered REAL, rate REAL, reference TEXT, phone TEXT,   -- how a top-up was paid
  sale_id INTEGER REFERENCES sales(id),
  session_id INTEGER REFERENCES pos_sessions(id),
  user_id INTEGER REFERENCES users(id),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE INDEX IF NOT EXISTS idx_prepaid_customer ON prepaid_txns(customer_id);
CREATE INDEX IF NOT EXISTS idx_prepaid_session ON prepaid_txns(session_id);
`);

// prepaid_txns gained a 'change' type (change from a sale credited to the account): widen the CHECK, and add the other new columns
if (!db.prepare("SELECT sql FROM sqlite_master WHERE name = 'prepaid_txns'").get().sql.includes("'change'")) {
  db.transaction(() => {
    db.exec(`CREATE TABLE prepaid_txns_new (
      id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id),
      type TEXT NOT NULL CHECK (type IN ('topup','payment','refund','adjustment','change')), amount_usd REAL NOT NULL,
      method TEXT, currency TEXT, tendered REAL, rate REAL, reference TEXT, phone TEXT,
      sale_id INTEGER REFERENCES sales(id), session_id INTEGER REFERENCES pos_sessions(id), user_id INTEGER REFERENCES users(id),
      note TEXT, created_at TEXT NOT NULL DEFAULT (${NOW}));
      INSERT INTO prepaid_txns_new SELECT id,customer_id,type,amount_usd,method,currency,tendered,rate,reference,phone,sale_id,session_id,user_id,note,created_at FROM prepaid_txns;
      DROP TABLE prepaid_txns; ALTER TABLE prepaid_txns_new RENAME TO prepaid_txns;
      CREATE INDEX IF NOT EXISTS idx_prepaid_customer ON prepaid_txns(customer_id);
      CREATE INDEX IF NOT EXISTS idx_prepaid_session ON prepaid_txns(session_id);`);
  })();
}
for (const [tbl, col, ddl] of [['sales', 'change_prepaid', 'REAL NOT NULL DEFAULT 0'], ['customers', 'national_id', 'TEXT'], ['sales', 'verify_code', 'TEXT'], ['sales', 'currency', 'TEXT'], ['sales', 'change_amount', 'REAL'], ['sales', 'work_area', 'TEXT'], ['pos_sessions', 'price_list_id', 'INTEGER'], ['pos_sessions', 'price_approved_by', 'INTEGER']])
  if (!db.prepare(`PRAGMA table_info(${tbl})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${tbl} ADD COLUMN ${col} ${ddl}`);

db.exec('CREATE INDEX IF NOT EXISTS idx_sales_verify_code ON sales(verify_code)');

// ---- kitchen orders: one per sale; items track how much of each has been collected
db.exec(`
CREATE TABLE IF NOT EXISTS kitchen_orders (
  id INTEGER PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  sale_id INTEGER NOT NULL UNIQUE REFERENCES sales(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','ready','partial','collected','cancelled')),
  created_at TEXT NOT NULL DEFAULT (${NOW}),
  processing_at TEXT, processing_by INTEGER REFERENCES users(id),
  ready_at TEXT, ready_by INTEGER REFERENCES users(id),
  collected_at TEXT, collected_by INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_kitchen_status ON kitchen_orders(status);
CREATE TABLE IF NOT EXISTS kitchen_order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES kitchen_orders(id) ON DELETE CASCADE,
  sale_item_id INTEGER REFERENCES sale_items(id),
  sku TEXT, name TEXT NOT NULL,
  qty REAL NOT NULL, collected_qty REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_kitchen_items_order ON kitchen_order_items(order_id);
CREATE TABLE IF NOT EXISTS kitchen_events (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES kitchen_orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL, user_id INTEGER REFERENCES users(id), note TEXT,
  at TEXT NOT NULL DEFAULT (${NOW})
);
CREATE INDEX IF NOT EXISTS idx_kitchen_events_order ON kitchen_events(order_id);
`);
// an order can be put on hold (paused) with a reason; it keeps its status underneath
for (const [col, ddl] of [['paused_at', 'TEXT'], ['paused_by', 'INTEGER'], ['pause_reason', 'TEXT']])
  if (!db.prepare('PRAGMA table_info(kitchen_orders)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE kitchen_orders ADD COLUMN ${col} ${ddl}`);

// users.role used to allow only admin/manager/cashier; rebuild the table (same data) so the Stock Controller role fits.
if (!db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get().sql.includes("'kitchen'")) {
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(`CREATE TABLE users_new (
        id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, full_name TEXT NOT NULL, password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin','manager','cashier','stock_controller','kitchen')),
        active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (${NOW}));
        INSERT INTO users_new(id,username,full_name,password_hash,role,active,must_change,created_at)
          SELECT id,username,full_name,password_hash,role,active,must_change,created_at FROM users;
        DROP TABLE users; ALTER TABLE users_new RENAME TO users;`);
      if (db.pragma('foreign_key_check').length) throw new Error('users migration would break foreign keys');
    })();
  } finally { db.pragma('foreign_keys = ON'); }
}

const DEFAULT_SETTINGS = {
  business_name: 'My Business (Pvt) Ltd',
  business_address: '1 Main Street, Harare, Zimbabwe',
  business_phone: '+263 77 000 0000',
  business_email: 'info@example.com',
  business_tin: '',
  business_vat: '',
  zar_rate: '18.50',
  receipt_change_usd_zar: '1', // show the change in both USD and ZAR on receipts and tax invoices
  kitchen_enabled: '1',     // every sale also becomes a kitchen order
  public_url: '',           // optional address for receipt QR codes, e.g. https://pos.example.com
  theme_brand: '#972828',   // maroon
  theme_bg: '#f6efdc',      // cream
  theme_side: '#5a1717',    // deep maroon
  vat_rate: '15',
  receipt_footer: 'Thank you for shopping with us!',
  max_cashier_discount_pct: '10',
  allow_negative_stock: '0',
  fiscal_device_serial: '',
  fiscal_day: '1',
};
const insSetting = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)');
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insSetting.run(k, v);

// ---- currencies: USD is the base (rate 1); every other currency's rate is "units per 1 USD", set by the administrator.
db.exec(`
CREATE TABLE IF NOT EXISTS currencies (
  code TEXT PRIMARY KEY CHECK (code GLOB '[A-Z][A-Z][A-Z]'),
  name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  rate REAL NOT NULL CHECK (rate > 0),
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (${NOW})
);`);
if (!db.prepare('SELECT 1 FROM currencies').get()) {
  const zar = Number(db.prepare("SELECT value FROM settings WHERE key = 'zar_rate'").get()?.value) || 18.5;
  const ins = db.prepare('INSERT INTO currencies(code,name,symbol,rate) VALUES (?,?,?,?)');
  ins.run('USD', 'US Dollar', '$', 1); ins.run('ZAR', 'South African Rand', 'R', zar); ins.run('BWP', 'Botswana Pula', 'P', 13.5);
}
// payments.method used to be restricted to five fixed values; any currency now needs cash_<code>, so drop that CHECK.
if (/CHECK\s*\(\s*method\s+IN/i.test(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'payments'").get().sql)) {
  db.transaction(() => {
    db.exec(`CREATE TABLE payments_new (
      id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE, method TEXT NOT NULL, currency TEXT NOT NULL,
      tendered REAL NOT NULL, rate REAL NOT NULL, amount_usd REAL NOT NULL, reference TEXT, phone TEXT);
      INSERT INTO payments_new SELECT id,sale_id,method,currency,tendered,rate,amount_usd,reference,phone FROM payments;
      DROP TABLE payments; ALTER TABLE payments_new RENAME TO payments;
      CREATE INDEX IF NOT EXISTS idx_payments_sale ON payments(sale_id);`);
  })();
}
for (const [tbl, col, ddl] of [['sales', 'rates', 'TEXT'], ['pos_sessions', 'float_cash', 'TEXT'], ['pos_sessions', 'counted_cash', 'TEXT']])
  if (!db.prepare(`PRAGMA table_info(${tbl})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${tbl} ADD COLUMN ${col} ${ddl}`);

function getSettings() {
  const out = {};
  for (const r of db.prepare('SELECT key,value FROM settings').all()) out[r.key] = r.value;
  return out;
}

/** Atomically allocate the next number of a sequence, e.g. nextNumber('S','S-') -> S-000001 */
function nextNumber(name, prefix) {
  const row = db
    .prepare('INSERT INTO counters(name,value) VALUES (?,1) ON CONFLICT(name) DO UPDATE SET value=value+1 RETURNING value')
    .get(name);
  return prefix + String(row.value).padStart(6, '0');
}

function getSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const f = path.join(DATA_DIR, '.secret');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  const s = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(f, s, { mode: 0o600 });
  return s;
}

/** Record a stock movement and update the product balance. Must run inside a transaction. */
function moveStock({ productId, type, qty, reference, note, userId }) {
  const p = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ? RETURNING stock').get(qty, productId);
  db.prepare(
    'INSERT INTO stock_movements(product_id,type,qty,balance,reference,note,user_id) VALUES (?,?,?,?,?,?,?)'
  ).run(productId, type, qty, p.stock, reference || null, note || null, userId || null);
  return p.stock;
}

module.exports = { db, getSettings, nextNumber, getSecret, moveStock, DATA_DIR };
