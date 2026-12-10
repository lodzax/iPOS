const express = require('express');
const { db, getSettings, nextNumber, moveStock } = require('./db');
const { HttpError, clean, asyncH, round2 } = require('./util');
const { authRouter, usersRouter, authenticate, requirePerm } = require('./auth');
const perms = require('./perms');
const { datasets, runDataset } = require('./datasets');
const { loadSale, createSale, voidSale, issueInvoice } = require('./sales');
const pdf = require('./pdf');
const xlsx = require('./xlsx');
const verify = require('./verify');
const kitchen = require('./kitchen');
const prepaid = require('./prepaid');
const render = require('./render');
const sessions = require('./session');
const zreport = require('./zreport');
const receiving = require('./receiving');
const importer = require('./importer');

const api = express.Router();
const P = requirePerm;
const can = perms.can;
const id = (req) => {
  const n = Number(req.params.id);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'Invalid id');
  return n;
};

api.use('/auth', authRouter);
// the theme is public so the sign-in page can be coloured too (colours only, nothing else)
api.get('/theme', (req, res) => { const s = getSettings(); res.json({ brand: s.theme_brand, bg: s.theme_bg, side: s.theme_side }); });
api.use(authenticate);
api.use('/users', P('users.manage'), usersRouter);

/* ---------- generic CRUD ---------- */
function crud(path, table, spec, { read, write, remove = write, after, canSoftDelete = true } = {}) {
  const r = express.Router();
  const [mRead, mWrite, mRemove] = [P(read), P(write), P(remove)];
  r.get('/:id', mRead, (req, res) => {
    const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id(req));
    if (!row) throw new HttpError(404, 'Not found');
    res.json(row);
  });
  const save = (insert) => (req, res) => {
    const d = clean(spec, req.body);
    const cols = Object.keys(d);
    const run = db.transaction(() => {
      let rid;
      if (insert) {
        rid = db.prepare(`INSERT INTO ${table}(${cols.join(',')}) VALUES (${cols.map((c) => '@' + c).join(',')})`).run(d).lastInsertRowid;
      } else {
        rid = id(req);
        const info = db.prepare(`UPDATE ${table} SET ${cols.map((c) => `${c}=@${c}`).join(',')} WHERE id=@__id`).run({ ...d, __id: rid });
        if (!info.changes) throw new HttpError(404, 'Not found');
      }
      if (after) after(Number(rid), d, req, insert);
      return rid;
    });
    const rid = run();
    res.status(insert ? 201 : 200).json(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(rid));
  };
  r.post('/', mWrite, save(true));
  r.put('/:id', mWrite, save(false));
  r.delete('/:id', mRemove, (req, res) => {
    const rid = id(req);
    try {
      const info = db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(rid);
      if (!info.changes) throw new HttpError(404, 'Not found');
      res.json({ deleted: true });
    } catch (e) {
      if (String(e.code).startsWith('SQLITE_CONSTRAINT') && canSoftDelete) {
        db.prepare(`UPDATE ${table} SET active = 0 WHERE id = ?`).run(rid);
        return res.json({ deactivated: true });
      }
      throw e;
    }
  });
  api.use(path, r);
}

const money = { type: 'number', min: 0, max: 1e9 };
crud('/categories', 'categories', {
  name: { type: 'string', required: true, max: 80, label: 'Name' },
  description: { type: 'string', max: 250 },
}, { read: 'products.view', write: 'products.manage', canSoftDelete: false });

crud('/suppliers', 'suppliers', {
  name: { type: 'string', required: true, max: 120, label: 'Name' },
  contact_person: { type: 'string', max: 100 }, email: { type: 'email', label: 'Email' },
  phone: { type: 'string', max: 40 }, address: { type: 'string', max: 250 }, tin: { type: 'string', max: 40 },
  notes: { type: 'string', max: 500 }, active: { type: 'bool', default: 1 },
}, { read: 'suppliers.view', write: 'suppliers.manage' });

crud('/customers', 'customers', {
  name: { type: 'string', required: true, max: 120, label: 'Name' },
  email: { type: 'email', label: 'Email' }, phone: { type: 'string', max: 40 }, address: { type: 'string', max: 250 },
  tin: { type: 'string', max: 40 }, vat_number: { type: 'string', max: 40 }, notes: { type: 'string', max: 500 },
  national_id: { type: 'string', max: 30, label: 'National ID / Passport number' },
  active: { type: 'bool', default: 1 },
}, { read: 'customers.view', write: 'customers.manage', remove: 'customers.delete' });

crud('/products', 'products', {
  sku: { type: 'string', required: true, max: 40, label: 'SKU' },
  barcode: { type: 'string', max: 50 },
  name: { type: 'string', required: true, max: 150, label: 'Name' },
  description: { type: 'string', max: 500 },
  category_id: { type: 'int', min: 1 }, supplier_id: { type: 'int', min: 1 },
  unit: { type: 'string', max: 20, default: 'each' },
  cost: { ...money, default: 0, label: 'Cost' }, price: { ...money, required: true, label: 'Price' },
  tax_rate: { type: 'number', min: 0, max: 100, default: 15, label: 'VAT rate' },
  reorder_level: { ...money, default: 0, label: 'Reorder level' },
  active: { type: 'bool', default: 1 },
}, {
  read: 'products.view', write: 'products.manage',
  after(pid, d, req, created) {
    const opening = Number(req.body.opening_stock);
    if (created && opening > 0) moveStock({ productId: pid, type: 'opening', qty: opening, note: 'Opening stock', userId: req.user.id });
    importer.syncDefaultList(pid, d.cost, d.price);   // hand edits keep the default price list in step
  },
});

/* ---------- product / price list import ---------- */
const importOpts = (b) => ({ ...(b.options || {}), filename: b.filename });
api.post('/import/products/preview', P('products.manage'), (req, res) => res.json(importer.preview(req.body.csv, importOpts(req.body))));
api.post('/import/products', P('products.manage'), (req, res) => res.status(201).json(importer.importProducts(req.body.csv, importOpts(req.body), req.user)));
api.post('/price-lists/:id/default', P('products.manage'), (req, res) => res.json({ products_updated: importer.setDefault(id(req)) }));
api.delete('/price-lists/:id', P('products.manage'), (req, res) => { importer.deleteList(id(req)); res.json({ deleted: true }); });

/* ---------- lookups for dropdowns ---------- */
api.get('/lookup/:what', (req, res) => {
  const map = {
    categories: 'SELECT id, name FROM categories ORDER BY name',
    suppliers: 'SELECT id, name FROM suppliers WHERE active = 1 ORDER BY name',
    users: 'SELECT id, full_name AS name FROM users ORDER BY full_name',
    price_lists: 'SELECT id, name FROM price_lists ORDER BY is_default DESC, name',
  };
  if (!map[req.params.what]) throw new HttpError(404, 'Unknown lookup');
  res.json(db.prepare(map[req.params.what]).all());
});

/* ---------- datasets (tables + PDF reports) ---------- */
api.get('/data/:name', (req, res) => res.json(runDataset(req.params.name, req.query, req.user)));

api.get('/data/:name/pdf', (req, res) => {
  const out = runDataset(req.params.name, req.query, req.user, { all: true });
  const bits = [];
  if (out.search) bits.push(`search "${out.search}"`);
  for (const [k, v] of Object.entries(out.filters)) bits.push(`${k.replace(/_/g, ' ')}: ${lookupLabel(k, v)}`);
  pdf.tableReport({
    res, filename: `${req.params.name}-${new Date().toISOString().slice(0, 10)}.pdf`, title: out.title,
    filterText: bits.join(', '), columns: out.columns, rows: out.rows, totals: out.totals, total: out.total,
    settings: getSettings(), user: req.user,
  });
});

api.get('/data/:name/xlsx', (req, res) => {
  const out = runDataset(req.params.name, req.query, req.user, { all: true });
  const bits = [];
  if (out.search) bits.push(`search "${out.search}"`);
  for (const [k, v] of Object.entries(out.filters)) bits.push(`${k.replace(/_/g, ' ')}: ${lookupLabel(k, v)}`);
  const st = getSettings();
  const buf = xlsx.workbook({
    title: out.title,
    lines: [st.business_name, `Generated ${new Date().toLocaleString('en-GB')} by ${req.user.full_name}`, `Filters: ${bits.join(', ') || 'None'}   •   ${out.total} record${out.total === 1 ? '' : 's'}`],
    columns: out.columns, rows: out.rows, totals: out.totals,
  });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.name}-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  res.send(buf);
});

function lookupLabel(key, v) {
  const tables = { category_id: ['categories', 'name'], supplier_id: ['suppliers', 'name'], customer_id: ['customers', 'name'], user_id: ['users', 'full_name'], product_id: ['products', 'name'] };
  if (tables[key]) {
    const row = db.prepare(`SELECT ${tables[key][1]} AS n FROM ${tables[key][0]} WHERE id = ?`).get(v);
    return row ? row.n : v;
  }
  return v;
}

/* ---------- POS ---------- */
api.get('/pos/scan', P('pos.sell'), (req, res) => {
  const code = String(req.query.code || '').trim();
  if (!code) throw new HttpError(400, 'No code supplied');
  const p = db.prepare('SELECT id, sku, barcode, name, price, cost, tax_rate, stock FROM products WHERE active = 1 AND (barcode = ? OR sku = ?)').get(code, code);
  if (!p) throw new HttpError(404, 'No product with that code');
  const lp = sessions.listPrice(sessions.currentSession(req.user.id), p);   // priced from the session's price list
  res.json({ id: p.id, sku: p.sku, barcode: p.barcode, name: p.name, price: lp.price, tax_rate: p.tax_rate, stock: p.stock });
});

api.post('/sales', P('pos.sell'), (req, res) => res.status(201).json(createSale(req.body || {}, req.user)));

api.get('/sales/:id', (req, res) => {
  const s = loadSale(id(req));
  if (s.user_id !== req.user.id && !can(req.user, 'sales.view_all')) throw new HttpError(403, 'You can only view your own sales');
  delete s.settings;
  res.json(s);
});
api.post('/sales/:id/void', P('sales.void'), (req, res) => {
  voidSale(id(req), req.body && req.body.reason, req.user);
  res.json({ ok: true });
});
api.post('/sales/:id/invoice', P('sales.invoice'), (req, res) => {
  const sid = id(req);
  guardSaleAccess(sid, req.user);
  res.status(201).json(issueInvoice(sid, req.body, req.user));
});

function guardSaleAccess(sid, user) {
  const s = db.prepare('SELECT user_id FROM sales WHERE id = ?').get(sid);
  if (!s) throw new HttpError(404, 'Sale not found');
  if (s.user_id !== user.id && !can(user, 'sales.view_all')) throw new HttpError(403, 'You can only access your own sales');
}
const html = (res, body) => { res.type('html').send(body); };
// ?copy=1 prints a reprint of an existing receipt with a COPY watermark (used for everything printed from Sales History)
api.get('/sales/:id/receipt.html', asyncH(async (req, res) => { guardSaleAccess(id(req), req.user); html(res, await render.receiptHtml(loadSale(id(req)), req.query.print === '1', verify.origin(req), req.query.copy === '1')); }));
api.get('/sales/:id/receipt.pdf', asyncH(async (req, res) => { guardSaleAccess(id(req), req.user); await pdf.receiptPdf(res, loadSale(id(req)), verify.origin(req), req.query.copy === '1'); }));

// cashier enters the code printed on a receipt; works without internet (the QR needs a reachable web address, this does not)
const lookupLimiter = require('express-rate-limit')({ windowMs: 60 * 1000, limit: 40, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many lookups. Try again in a minute.' } });
api.get('/receipt-verification', lookupLimiter, P('receipts.verify'), (req, res) => {
  const sid = verify.findByCode(req.query.code);
  if (!sid) throw new HttpError(404, verify.normalise(req.query.code) ? 'No receipt matches that code. It may be forged or mistyped.' : 'Enter the 12-character code printed on the receipt (like 3UGK-G3QD-EKJ5).');
  const s = loadSale(sid);
  delete s.settings;
  res.json({ ...s, verified: true });
});
api.get('/sales/:id/invoice.html', asyncH(async (req, res) => {
  guardSaleAccess(id(req), req.user);
  const s = loadSale(id(req));
  if (!s.invoice) throw new HttpError(404, 'No fiscal tax invoice has been issued for this sale');
  html(res, await render.invoiceHtml(s, req.query.print === '1'));
}));
api.get('/sales/:id/invoice.pdf', asyncH(async (req, res) => {
  guardSaleAccess(id(req), req.user);
  const s = loadSale(id(req));
  if (!s.invoice) throw new HttpError(404, 'No fiscal tax invoice has been issued for this sale');
  await pdf.invoicePdf(res, s);
}));

/* ---------- POS sessions & Z reports ---------- */
api.get('/session/current', P('pos.sell'), (req, res) => res.json(sessions.sessionStatus(req.user.id)));
api.get('/session/price-lists', P('pos.sell'), (req, res) => res.json(sessions.priceListsForSession()));
// guesses at a manager's password are limited (failed approvals only)
const approvalLimiter = require('express-rate-limit')({ windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many failed approvals. Try again in 15 minutes.' } });
api.post('/session/open', P('pos.sell'), (req, res, next) => (req.body && req.body.approver_password ? approvalLimiter(req, res, next) : next()), (req, res) => { sessions.openSession(req.body || {}, req.user); res.status(201).json(sessions.sessionStatus(req.user.id)); });
api.post('/session/:id/close', (req, res) => res.json(sessions.closeSession(id(req), req.body || {}, req.user)));
function guardSession(sid, user) {
  const s = sessions.getSession(sid);
  if (!s) throw new HttpError(404, 'Session not found');
  if (s.user_id !== user.id && !can(user, 'sessions.view_all')) throw new HttpError(403, 'You can only access your own sessions');
}
api.get('/session/:id/report', (req, res) => { guardSession(id(req), req.user); res.json(sessions.reportFor(id(req))); });
api.get('/session/:id/z.html', (req, res) => { guardSession(id(req), req.user); html(res, zreport.zHtml(sessions.reportFor(id(req)), req.query.print === '1')); });
api.get('/session/:id/z.pdf', (req, res) => { guardSession(id(req), req.user); zreport.zPdf(res, sessions.reportFor(id(req))); });

/* ---------- stock adjustments ---------- */
api.post('/stock/adjust', P('stock.adjust'), (req, res) => {
  const d = clean({
    product_id: { type: 'int', required: true, min: 1, label: 'Product' },
    mode: { type: 'enum', values: ['add', 'remove', 'set'], required: true, label: 'Mode' },
    qty: { type: 'number', required: true, min: 0, max: 1e9, label: 'Quantity' },
    reason: { type: 'string', required: true, max: 200, label: 'Reason' },
  }, req.body);
  const out = db.transaction(() => {
    const p = db.prepare('SELECT id, stock, name FROM products WHERE id = ?').get(d.product_id);
    if (!p) throw new HttpError(404, 'Product not found');
    const delta = d.mode === 'add' ? d.qty : d.mode === 'remove' ? -d.qty : d.qty - p.stock;
    if (p.stock + delta < 0) throw new HttpError(400, 'Stock cannot go below zero');
    if (delta === 0) throw new HttpError(400, 'That would not change the stock level');
    return { balance: moveStock({ productId: p.id, type: 'adjustment', qty: delta, note: d.reason, reference: 'ADJ', userId: req.user.id }) };
  })();
  res.json(out);
});

/* ---------- purchase orders ---------- */
const poItemsSpec = (items) => {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'Add at least one item');
  return items.map((i) => {
    const d = clean({
      product_id: { type: 'int', required: true, min: 1 }, qty: { type: 'number', required: true, min: 0.001, max: 1e9, label: 'Quantity' },
      cost: { type: 'number', required: true, min: 0, max: 1e9, label: 'Cost' },
    }, i);
    if (!db.prepare('SELECT 1 FROM products WHERE id = ?').get(d.product_id)) throw new HttpError(400, 'Unknown product on order');
    return d;
  });
};
const poHead = clean2({
  supplier_id: { type: 'int', required: true, min: 1, label: 'Supplier' },
  notes: { type: 'string', max: 500 }, expected_date: { type: 'date', label: 'Expected delivery date' },
  status: { type: 'enum', values: ['draft', 'ordered'], default: 'draft' },
});
function clean2(spec) { return (b) => clean(spec, b); }
const loadPo = (pid) => {
  const po = db.prepare(`SELECT o.*, s.name AS supplier_name, s.address AS supplier_address, s.phone AS supplier_phone, s.email AS supplier_email
                         FROM purchase_orders o JOIN suppliers s ON s.id = o.supplier_id WHERE o.id = ?`).get(pid);
  if (!po) throw new HttpError(404, 'Purchase order not found');
  po.items = db.prepare(`SELECT i.*, p.sku, p.name, p.unit FROM purchase_items i JOIN products p ON p.id = i.product_id WHERE po_id = ? ORDER BY i.id`).all(pid);
  po.receipts = db.prepare("SELECT id, number, received_at, supplier_ref, total FROM goods_receipts WHERE po_id = ? AND status = 'posted' ORDER BY id").all(pid);
  po.drafts = db.prepare("SELECT id, number, received_at, total FROM goods_receipts WHERE po_id = ? AND status = 'draft' ORDER BY id").all(pid);
  return po;
};
api.get('/purchases/open', P('purchases.view'), (req, res) => res.json(db.prepare(`SELECT o.id, o.number, o.supplier_id, s.name AS supplier, o.total FROM purchase_orders o JOIN suppliers s ON s.id = o.supplier_id
  WHERE o.status IN ('draft','ordered','partial') ORDER BY o.id DESC LIMIT 200`).all()));
api.get('/purchases/suggest', P('purchases.manage'), (req, res) => res.json(receiving.suggestOrders()));
api.get('/purchases/:id', P('purchases.view'), (req, res) => res.json(loadPo(id(req))));
api.get('/purchases/:id/pdf', P('purchases.view'), (req, res) => pdf.purchaseOrderPdf(res, loadPo(id(req)), getSettings()));
api.post('/purchases', P('purchases.manage'), (req, res) => {
  const h = poHead(req.body);
  const items = poItemsSpec(req.body.items);
  const pid = db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM suppliers WHERE id = ?').get(h.supplier_id)) throw new HttpError(400, 'Unknown supplier');
    const total = round2(items.reduce((a, i) => a + i.qty * i.cost, 0));
    const pid = db.prepare('INSERT INTO purchase_orders(number,supplier_id,status,notes,expected_date,total,created_by) VALUES (?,?,?,?,?,?,?)')
      .run(nextNumber('po', 'PO-'), h.supplier_id, h.status, h.notes, h.expected_date, total, req.user.id).lastInsertRowid;
    const ins = db.prepare('INSERT INTO purchase_items(po_id,product_id,qty,cost) VALUES (?,?,?,?)');
    items.forEach((i) => ins.run(pid, i.product_id, i.qty, i.cost));
    return pid;
  })();
  res.status(201).json(loadPo(pid));
});
api.put('/purchases/:id', P('purchases.manage'), (req, res) => {
  const pid = id(req);
  const h = poHead(req.body);
  const items = poItemsSpec(req.body.items);
  db.transaction(() => {
    const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ?').get(pid);
    if (!po) throw new HttpError(404, 'Purchase order not found');
    if (!['draft', 'ordered'].includes(po.status)) throw new HttpError(400, 'Only draft or ordered purchase orders can be edited');
    const total = round2(items.reduce((a, i) => a + i.qty * i.cost, 0));
    db.prepare('UPDATE purchase_orders SET supplier_id=?, status=?, notes=?, expected_date=?, total=? WHERE id=?').run(h.supplier_id, h.status, h.notes, h.expected_date, total, pid);
    db.prepare('DELETE FROM purchase_items WHERE po_id = ?').run(pid);
    const ins = db.prepare('INSERT INTO purchase_items(po_id,product_id,qty,cost) VALUES (?,?,?,?)');
    items.forEach((i) => ins.run(pid, i.product_id, i.qty, i.cost));
  })();
  res.json(loadPo(pid));
});
api.post('/purchases/:id/receive', P('purchases.receive'), (req, res) => {
  const pid = id(req);
  const po = loadPo(pid);
  const given = Array.isArray(req.body.items) ? req.body.items : [];
  // no items given = receive everything still outstanding
  const items = given.length ? given.map((i) => ({ po_item_id: i.po_item_id ?? i.id, qty: i.qty, cost: i.cost }))
    : po.items.map((i) => ({ po_item_id: i.id, qty: round2(i.qty - i.received_qty) }));
  const receipt = receiving.receiveGoods({ po_id: pid, supplier_ref: req.body.supplier_ref, notes: req.body.notes, items }, req.user);
  res.json({ ...loadPo(pid), receipt });
});
api.post('/purchases/:id/close', P('purchases.manage'), (req, res) => { receiving.closeShort(id(req)); res.json(loadPo(id(req))); });
api.post('/purchases/:id/cancel', P('purchases.manage'), (req, res) => {
  const po = db.prepare('SELECT status FROM purchase_orders WHERE id = ?').get(id(req));
  if (!po) throw new HttpError(404, 'Purchase order not found');
  if (!['draft', 'ordered'].includes(po.status)) throw new HttpError(400, 'Only draft or ordered orders can be cancelled');
  db.prepare("UPDATE purchase_orders SET status='cancelled' WHERE id=?").run(id(req));
  res.json({ ok: true });
});

/* ---------- goods receiving ---------- */
api.get('/receipts/:id', P('purchases.view'), (req, res) => res.json(receiving.loadReceipt(id(req))));
api.get('/receipts/:id/pdf', P('purchases.view'), (req, res) => receiving.grnPdf(res, receiving.loadReceipt(id(req))));
api.post('/receipts', P('purchases.receive'), (req, res) => {
  const b = req.body || {};
  res.status(201).json(b.draft ? receiving.saveDraft(b, req.user) : receiving.receiveGoods(b, req.user));
});
// drafts: update, complete (post) or delete. A draft never changes stock or the purchase order until posted.
api.put('/receipts/:id', P('purchases.receive'), (req, res) => res.json(receiving.saveDraft(req.body || {}, req.user, id(req))));
api.post('/receipts/:id/post', P('purchases.receive'), (req, res) => {
  const b = req.body && Array.isArray(req.body.items) ? req.body : receiving.draftAsBody(id(req));
  res.json(receiving.receiveGoods(b, req.user, id(req)));
});
api.delete('/receipts/:id', P('purchases.receive'), (req, res) => { receiving.deleteDraft(id(req)); res.json({ deleted: true }); });

/* ---------- kitchen orders ---------- */
api.get('/kitchen/orders', P('kitchen.view'), (req, res) => res.json(kitchen.board()));
api.get('/kitchen/orders/:id', P('kitchen.view'), (req, res) => {
  const o = kitchen.load(id(req));
  o.events = db.prepare('SELECT e.status, e.note, e.at, u.full_name AS by FROM kitchen_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.order_id = ? ORDER BY e.id').all(o.id);
  res.json(o);
});
api.post('/kitchen/orders/:id/status', P('kitchen.process'), (req, res) => res.json(kitchen.setStatus(id(req), String((req.body || {}).status || ''), req.user)));
api.post('/kitchen/orders/:id/pause', P('kitchen.process'), (req, res) => res.json(kitchen.pause(id(req), (req.body || {}).reason, req.user)));
api.post('/kitchen/orders/:id/resume', P('kitchen.process'), (req, res) => res.json(kitchen.resume(id(req), req.user)));
api.post('/kitchen/orders/:id/collect', P('kitchen.collect'), (req, res) => res.json(kitchen.collect(id(req), req.body || {}, req.user)));

/* ---------- prepaid customer accounts ---------- */
api.get('/prepaid/:customerId', P('prepaid.view'), (req, res) => res.json(prepaid.summary(Number(req.params.customerId))));
api.post('/prepaid/:customerId/open', P('prepaid.topup'), (req, res) => res.status(201).json(prepaid.open(Number(req.params.customerId), req.user)));
api.post('/prepaid/:customerId/topup', P('prepaid.topup'), (req, res) => res.status(201).json(prepaid.topup(Number(req.params.customerId), req.body || {}, req.user)));
api.post('/prepaid/:customerId/adjust', P('prepaid.adjust'), (req, res) => res.status(201).json(prepaid.adjust(Number(req.params.customerId), req.body || {}, req.user)));
api.get('/prepaid/topups/:id/receipt.html', P('prepaid.view'), (req, res) => html(res, prepaid.receiptHtml(Number(req.params.id), req.query.print === '1')));

/* ---------- currencies (rates are set by the administrator; USD is the base) ---------- */
const currency = require('./currency');
api.get('/currencies', (req, res) => res.json(currency.list()));
api.post('/currencies', P('settings.manage'), (req, res) => res.status(201).json(currency.create(req.body || {})));
api.put('/currencies/:code', P('settings.manage'), (req, res) => res.json(currency.update(req.params.code, req.body || {})));
api.delete('/currencies/:code', P('settings.manage'), (req, res) => res.json(currency.remove(req.params.code)));

/* ---------- settings ---------- */
const SETTING_KEYS = {
  business_name: 'string', business_address: 'string', business_phone: 'string', business_email: 'string', business_tin: 'string',
  business_vat: 'string', vat_rate: 'percent', receipt_footer: 'string', max_cashier_discount_pct: 'percent',
  allow_negative_stock: 'bool', kitchen_enabled: 'bool', receipt_change_usd_zar: 'bool', fiscal_device_serial: 'string', fiscal_day: 'string', public_url: 'url', theme_brand: 'color', theme_bg: 'color', theme_side: 'color',
};
const APP_VERSION = require('../package.json').version;
api.get('/settings', (req, res) => res.json({ ...getSettings(), app_version: APP_VERSION }));
api.put('/settings', P('settings.manage'), (req, res) => {
  const up = db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  db.transaction(() => {
    for (const [k, type] of Object.entries(SETTING_KEYS)) {
      if (req.body[k] === undefined) continue;
      let v = String(req.body[k]).trim().slice(0, 300);
      if (type === 'positive' && !(Number(v) > 0)) throw new HttpError(400, `${k.replace(/_/g, ' ')} must be a positive number`);
      if (type === 'percent' && !(Number(v) >= 0 && Number(v) <= 100)) throw new HttpError(400, `${k.replace(/_/g, ' ')} must be between 0 and 100`);
      if (type === 'url' && v && !/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(v)) throw new HttpError(400, 'Public web address must start with http:// or https://');
      if (type === 'color' && !/^#[0-9a-fA-F]{6}$/.test(v)) throw new HttpError(400, `${k.replace(/_/g, ' ')} must be a colour like #972828`);
      if (type === 'color') v = v.toLowerCase();
      if (type === 'bool') v = v === '1' || v === 'true' ? '1' : '0';
      if (k === 'business_name' && !v) throw new HttpError(400, 'Business name is required');
      up.run(k, v);
    }
  })();
  res.json(getSettings());
});

/* ---------- dashboard ---------- */
api.get('/dashboard', (req, res) => {
  const mgr = can(req.user, 'dashboard.financials');
  const scope = can(req.user, 'sales.view_all') ? '' : ' AND s.user_id = ' + Number(req.user.id);
  const q1 = (sql, ...a) => db.prepare(sql).get(...a);
  const sumSales = (cond) => q1(`SELECT COUNT(*) n, COALESCE(SUM(total),0) total FROM sales s WHERE status='completed' AND ${cond}${scope}`);
  const out = {
    today: sumSales("date(created_at) = date('now','localtime')"),
    month: sumSales("strftime('%Y-%m', created_at) = strftime('%Y-%m','now','localtime')"),
    products: q1('SELECT COUNT(*) n FROM products WHERE active = 1').n,
    customers: q1('SELECT COUNT(*) n FROM customers WHERE active = 1').n,
    low_stock: q1("SELECT COUNT(*) n FROM products WHERE active = 1 AND stock <= reorder_level").n,
    rates: Object.fromEntries(currency.list(true).filter((c) => c.code !== 'USD').map((c) => [c.code, { rate: c.rate, symbol: c.symbol }])),
    daily: db.prepare(`
      WITH RECURSIVE d(day) AS (SELECT date('now','localtime','-13 day') UNION ALL SELECT date(day,'+1 day') FROM d WHERE day < date('now','localtime'))
      SELECT day, COALESCE((SELECT SUM(total) FROM sales s WHERE status='completed' AND date(created_at) = day${scope}),0) AS total FROM d`).all(),
    recent: db.prepare(`SELECT s.id, s.number, s.created_at, s.total, s.status, COALESCE(c.name,'Walk-in') AS customer FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
                        WHERE 1=1${scope} ORDER BY s.id DESC LIMIT 8`).all(),
    top: db.prepare(`SELECT i.name, SUM(i.qty) qty, SUM(i.total) revenue FROM sale_items i JOIN sales s ON s.id = i.sale_id
                     WHERE s.status='completed' AND date(s.created_at) >= date('now','localtime','-29 day')${scope} GROUP BY i.product_id ORDER BY revenue DESC LIMIT 5`).all(),
    methods: db.prepare(`SELECT p.method, SUM(p.amount_usd) total FROM payments p JOIN sales s ON s.id = p.sale_id
                         WHERE s.status='completed' AND strftime('%Y-%m', s.created_at) = strftime('%Y-%m','now','localtime')${scope} GROUP BY p.method ORDER BY total DESC`).all(),
  };
  if (mgr) {
    out.stock_value = q1('SELECT COALESCE(SUM(stock*cost),0) v FROM products WHERE active = 1').v;
    out.retail_value = q1('SELECT COALESCE(SUM(stock*price),0) v FROM products WHERE active = 1').v;
    out.month_profit = q1(`SELECT COALESCE(SUM(i.total - i.tax - i.qty*i.cost),0) v FROM sale_items i JOIN sales s ON s.id = i.sale_id
                           WHERE s.status='completed' AND strftime('%Y-%m', s.created_at) = strftime('%Y-%m','now','localtime')`).v;
  }
  res.json(out);
});

api.get('/reports', (req, res) =>
  res.json(Object.entries(datasets).filter(([, d]) => can(req.user, d.perm)).map(([key, d]) => ({ key, title: d.title }))));

/* ---------- roles & permissions ---------- */
api.get('/permissions', P('permissions.manage'), (req, res) => res.json({
  catalogue: perms.CATALOGUE, role_labels: perms.ROLE_LABELS, roles: Object.fromEntries(perms.ROLES.map((r) => [r, perms.rolePerms(r)])),
  defaults: Object.fromEntries(perms.ROLES.map((r) => [r, perms.defaultsFor(r)])),
}));
api.put('/permissions/roles/:role', P('permissions.manage'), (req, res) => {
  if (!Array.isArray(req.body.permissions)) throw new HttpError(400, 'permissions must be a list');
  perms.setRolePerms(req.params.role, req.body.permissions);
  res.json({ permissions: perms.rolePerms(req.params.role) });
});

api.use((req, res, next) => next(new HttpError(404, 'Not found')));

module.exports = api;
