/** Product list / price list import from CSV, plus price list management. */
const { db, getSettings } = require('./db');
const { HttpError, round2 } = require('./util');

/* ---------- CSV parsing (RFC 4180: quotes, escaped quotes, CRLF, BOM; delimiter auto-detected) ---------- */
function parseCsv(text) {
  text = String(text || '').replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0] || '';
  const delim = [',', ';', '\t'].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const norm = (h) => String(h).toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIASES = {
  sku: ['sku', 'code', 'itemcode', 'productcode', 'partno', 'partnumber'],
  name: ['product', 'productname', 'name', 'description', 'item', 'itemname'],
  category: ['category', 'group', 'department', 'productcategory'],
  unit: ['unit', 'uom', 'unitofmeasure'],
  cost: ['costprice', 'cost', 'buyingprice', 'purchaseprice'],
  price: ['sellingprice', 'price', 'retailprice', 'unitprice', 'saleprice'],
};

const cleanText = (s) => String(s ?? '')
  .replace(/_x[0-9A-Fa-f]{4}_/g, '')          // Excel's escaped control characters, e.g. _x0002_
  .replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();

function parseMoney(v) {
  const t = String(v ?? '').replace(/[^\d.,-]/g, '').replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (t === '' || t === '-' || t === '.') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function levenshtein(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** Parse + validate the file and work out what an import would do. Writes nothing. */
function analyse(csv, opts = {}) {
  const table = parseCsv(csv).filter((r) => r.some((c) => String(c).trim() !== ''));
  if (table.length < 2) throw new HttpError(400, 'The file has no data rows');
  if (table.length > 50001) throw new HttpError(400, 'The file has more than 50,000 rows');
  const header = table[0].map(norm);
  const col = {};
  for (const [k, names] of Object.entries(ALIASES)) col[k] = header.findIndex((h) => names.includes(h));
  const missing = ['sku', 'name', 'price'].filter((k) => col[k] < 0);
  if (missing.length) throw new HttpError(400, `Could not find the ${missing.map((m) => ({ sku: 'SKU', name: 'Product', price: 'Selling Price' }[m])).join(', ')} column. Found: ${table[0].join(', ')}`);

  const vatRate = opts.vat_rate !== undefined && opts.vat_rate !== '' ? Number(opts.vat_rate) : Number(getSettings().vat_rate) || 0;
  if (!(vatRate >= 0 && vatRate <= 100)) throw new HttpError(400, 'VAT rate must be between 0 and 100');
  const exclusive = opts.prices_include_vat === false || opts.prices_include_vat === 'false' || opts.prices_include_vat === 0;

  const existing = new Map(db.prepare('SELECT id, sku, name, category_id, unit, cost, price FROM products').all().map((p) => [p.sku.toLowerCase(), p]));
  const catById = new Map(db.prepare('SELECT id, name FROM categories').all().map((c) => [c.id, c.name]));
  const catByName = new Map([...catById].map(([id, n]) => [n.toLowerCase(), { id, name: n }]));

  const seen = new Set();
  const rows = [], skipped = [], warnings = [];
  const catCounts = new Map(); // lower name -> { name, count }
  let create = 0, update = 0, same = 0;

  for (let i = 1; i < table.length; i++) {
    const r = table[i];
    const line = i + 1;
    const sku = cleanText(r[col.sku]);
    const name = cleanText(r[col.name]);
    const rawPrice = r[col.price];
    if (/^total\b/i.test(sku) && parseMoney(rawPrice) === null) { skipped.push({ line, sku, reason: 'Summary/footer row' }); continue; }
    if (!sku || !name) { skipped.push({ line, sku, reason: !sku ? 'Missing SKU' : 'Missing product name' }); continue; }
    if (sku.length > 40 || name.length > 150) { skipped.push({ line, sku, reason: 'SKU or name too long' }); continue; }
    const key = sku.toLowerCase();
    if (seen.has(key)) { skipped.push({ line, sku, reason: 'Duplicate SKU in file (first one kept)' }); continue; }
    let price = parseMoney(rawPrice);
    let cost = col.cost >= 0 ? parseMoney(r[col.cost]) : null;
    if (price === null || price < 0) { skipped.push({ line, sku, reason: `Invalid selling price "${rawPrice}"` }); continue; }
    if (cost !== null && cost < 0) { skipped.push({ line, sku, reason: `Invalid cost price "${r[col.cost]}"` }); continue; }
    seen.add(key);
    cost = round2(cost ?? 0);
    const filePrice = round2(price);
    price = round2(exclusive ? price * (1 + vatRate / 100) : price);
    const category = (col.category >= 0 ? cleanText(r[col.category]) : '') || 'Uncategorised';
    const unit = (col.unit >= 0 ? cleanText(r[col.unit]) : '') || 'each';
    if (filePrice === 0) warnings.push({ line, sku, msg: 'Selling price is 0, so it would sell for free' });
    else if (filePrice < cost) warnings.push({ line, sku, msg: 'Selling price is below cost price' });

    const ck = category.toLowerCase();
    const known = catByName.get(ck);
    const cc = catCounts.get(ck) || { name: known ? known.name : category, count: 0, isNew: !known };
    cc.count++; catCounts.set(ck, cc);

    const ex = existing.get(key);
    let action = 'create';
    if (ex) {
      const changed = ex.name !== name || (catById.get(ex.category_id) || '').toLowerCase() !== ck || ex.unit !== unit || ex.cost !== cost || ex.price !== price;
      action = changed ? 'update' : 'same';
    }
    if (action === 'create') create++; else if (action === 'update') update++; else same++;
    rows.push({ line, sku, name, category: cc.name, unit, cost, price, file_price: filePrice, action, product_id: ex ? ex.id : null });
  }

  const cats = [...catCounts.values()];
  const names = cats.map((c) => c.name);
  const similar = [];
  for (let a = 0; a < names.length; a++) for (let b = a + 1; b < names.length; b++) {
    const x = names[a].toLowerCase(), y = names[b].toLowerCase();
    const dist = Math.min(x.length, y.length) >= 6 ? levenshtein(x, y) : 99;   // short names differ by one letter all the time (BOLTS/BELTS)
    if (dist <= 1 || (dist <= 2 && Math.min(x.length, y.length) >= 10)) similar.push([names[a], names[b]]);
  }
  return {
    rows, skipped, warnings, similar, vat_rate: vatRate, exclusive, file_rows: table.length - 1,
    counts: { valid: rows.length, create, update, same, skipped: skipped.length, warnings: warnings.length },
    categories: { new: cats.filter((c) => c.isNew).sort((a, b) => b.count - a.count), existing: cats.filter((c) => !c.isNew).sort((a, b) => b.count - a.count) },
  };
}

/** Preview payload: the analysis without the full row list. */
function preview(csv, opts) {
  const a = analyse(csv, opts);
  const { rows, ...rest } = a;
  return { ...rest, skipped: a.skipped.slice(0, 200), warnings: a.warnings.slice(0, 200), sample: rows.slice(0, 8) };
}

function importProducts(csv, opts, user) {
  const a = analyse(csv, opts);
  if (!a.rows.length) throw new HttpError(400, 'There are no valid products to import');
  const listName = String(opts.price_list_name || '').trim().slice(0, 120);
  if (!listName) throw new HttpError(400, 'Give the price list a name');
  if (db.prepare('SELECT 1 FROM price_lists WHERE name = ?').get(listName)) throw new HttpError(409, `A price list called "${listName}" already exists. Choose another name.`);
  const makeDefault = opts.make_default !== false && opts.make_default !== 'false';
  const updateExisting = opts.update_existing !== false && opts.update_existing !== 'false';
  const vat = a.vat_rate;

  return db.transaction(() => {
    const listId = db.prepare('INSERT INTO price_lists(name, source, created_by) VALUES (?,?,?)').run(listName, String(opts.filename || '').slice(0, 200) || null, user.id).lastInsertRowid;

    const catId = new Map(db.prepare('SELECT id, name FROM categories').all().map((c) => [c.name.toLowerCase(), c.id]));
    let catsCreated = 0;
    for (const c of [...a.categories.new, ...a.categories.existing]) {
      if (catId.has(c.name.toLowerCase())) continue;
      catId.set(c.name.toLowerCase(), db.prepare('INSERT INTO categories(name) VALUES (?)').run(c.name).lastInsertRowid);
      catsCreated++;
    }

    const ins = db.prepare('INSERT INTO products(sku, name, category_id, unit, cost, price, tax_rate) VALUES (?,?,?,?,?,?,?)');
    const upd = db.prepare('UPDATE products SET name = ?, category_id = ?, unit = ? WHERE id = ?');
    const item = db.prepare('INSERT INTO price_list_items(price_list_id, product_id, cost, price) VALUES (?,?,?,?)');
    let created = 0, updated = 0, unchanged = 0;
    for (const r of a.rows) {
      const cid = catId.get(r.category.toLowerCase());
      let pid = r.product_id;
      if (!pid) { pid = ins.run(r.sku, r.name, cid, r.unit, r.cost, r.price, vat).lastInsertRowid; created++; }
      else {
        // existing product: descriptive fields follow the file if asked; prices follow the file only via the default price list (below)
        if (updateExisting) upd.run(r.name, cid, r.unit, pid);
        if (r.action === 'update' && (updateExisting || makeDefault)) updated++; else unchanged++;
      }
      item.run(listId, pid, r.cost, r.price);
    }
    if (makeDefault) setDefault(listId, true);
    return { price_list_id: Number(listId), name: listName, is_default: makeDefault, created, updated, unchanged, categories_created: catsCreated, skipped: a.skipped.length, warnings: a.warnings.length, total: a.rows.length };
  })();
}

/** Make a list the default and apply its prices to the products it contains. Call inside a transaction. */
function setDefault(listId, inTx = false) {
  const run = () => {
    if (!db.prepare('SELECT 1 FROM price_lists WHERE id = ?').get(listId)) throw new HttpError(404, 'Price list not found');
    db.prepare('UPDATE price_lists SET is_default = 0 WHERE is_default = 1').run();
    db.prepare('UPDATE price_lists SET is_default = 1 WHERE id = ?').run(listId);
    return db.prepare(`UPDATE products SET cost = (SELECT i.cost FROM price_list_items i WHERE i.price_list_id = ? AND i.product_id = products.id),
                                          price = (SELECT i.price FROM price_list_items i WHERE i.price_list_id = ? AND i.product_id = products.id)
                       WHERE id IN (SELECT product_id FROM price_list_items WHERE price_list_id = ?)`).run(listId, listId, listId).changes;
  };
  return inTx ? run() : db.transaction(run)();
}

function deleteList(listId) {
  const l = db.prepare('SELECT is_default FROM price_lists WHERE id = ?').get(listId);
  if (!l) throw new HttpError(404, 'Price list not found');
  if (l.is_default) throw new HttpError(400, 'The default price list cannot be deleted. Make another list the default first.');
  db.prepare('DELETE FROM price_lists WHERE id = ?').run(listId);
}

/** Keep the default price list in step when a product's price is edited by hand. */
function syncDefaultList(productId, cost, price) {
  const dl = db.prepare('SELECT id FROM price_lists WHERE is_default = 1').get();
  if (dl) db.prepare(`INSERT INTO price_list_items(price_list_id, product_id, cost, price) VALUES (?,?,?,?)
                      ON CONFLICT(price_list_id, product_id) DO UPDATE SET cost = excluded.cost, price = excluded.price`).run(dl.id, productId, cost, price);
}

module.exports = { parseCsv, preview, importProducts, setDefault, deleteList, syncDefaultList };
