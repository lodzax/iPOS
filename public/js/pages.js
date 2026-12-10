'use strict';
/* Page definitions (everything except the POS screen). */

const PAGES = {};

const WORK_AREA_OPTIONS = ['VIP', 'Restaurant A', 'Restaurant B', 'Media'].map((value) => ({ value, label: value }));
const STATUS = {
  product: [{ value: 'ok', label: 'In stock' }, { value: 'low', label: 'Low stock' }, { value: 'out', label: 'Out of stock' }],
  sale: [{ value: 'completed', label: 'Completed' }, { value: 'voided', label: 'Voided' }],
  po: ['draft', 'ordered', 'partial', 'received', 'cancelled'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })),
  move: ['opening', 'purchase', 'sale', 'void', 'adjustment'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })),
  get method() { return allMethodKeys().map((value) => ({ value, label: methodOf(value).label })); },
  active: [{ value: '1', label: 'Active' }, { value: '0', label: 'Inactive' }],
};
const catFilter = () => ({ param: 'category_id', label: 'Category', load: async () => opts(await lookup('categories')) });
const supFilter = () => ({ param: 'supplier_id', label: 'Supplier', load: async () => opts(await lookup('suppliers')) });
const dateFilters = () => [{ param: 'from', label: 'From', type: 'date' }, { param: 'to', label: 'To', type: 'date' }];

function section(view, html) { view.innerHTML = `<div class="card">${html}</div>`; return view.firstElementChild; }

function typeahead({ placeholder, fetch, render, onPick, clear = true }) {
  const wrap = document.createElement('div');
  wrap.className = 'typeahead';
  wrap.innerHTML = `<input type="search" placeholder="${esc(placeholder)}" autocomplete="off" data-nofocus><div class="menu" hidden></div>`;
  const input = $('input', wrap), menu = $('.menu', wrap);
  let items = [], seq = 0;
  const run = debounce(async () => {
    const my = ++seq;
    const list = await fetch(input.value.trim()).catch(() => []);
    if (my !== seq) return;
    items = list;
    menu.innerHTML = list.length ? list.map((it, i) => `<button type="button" data-i="${i}">${render(it)}</button>`).join('') : '<div class="muted" style="padding:8px 12px">No matches</div>';
    menu.hidden = false;
  }, 200);
  input.addEventListener('input', run);
  input.addEventListener('focus', run);
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    const it = items[Number(b.dataset.i)];
    menu.hidden = true;
    input.value = clear ? '' : input.value;
    onPick(it);
  });
  document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) menu.hidden = true; });
  return { el: wrap, input };
}

/* ---------- shared sale helpers (used by Sales page and POS) ---------- */
function openDocAsync(makePath) {
  const w = window.open('', '_blank'); // opened synchronously so popup blockers allow it
  return Promise.resolve().then(makePath).then((p) => { if (w) w.location = '/api' + p; else openDoc(p); }, (e) => { if (w) w.close(); throw e; });
}

function invoiceFlow(saleId) {
  return api.get('/sales/' + saleId).then((s) => {
    if (s.invoice) return openDocAsync(() => `/sales/${saleId}/invoice.html?print=1`);
    return formModal({
      title: 'Issue Fiscal Tax Invoice', submitLabel: 'Issue & print',
      fields: [
        { name: 'buyer_name', label: 'Buyer name', full: true }, { name: 'buyer_tin', label: 'Buyer TIN' }, { name: 'buyer_vat', label: 'Buyer VAT number' },
        { name: 'buyer_address', label: 'Buyer address', type: 'textarea', full: true },
      ],
      values: { buyer_name: s.customer_name, buyer_tin: s.customer_tin, buyer_vat: s.customer_vat, buyer_address: s.customer_address },
      onSubmit: (v) => openDocAsync(async () => { await api.post(`/sales/${saleId}/invoice`, v); return `/sales/${saleId}/invoice.html?print=1`; }),
    });
  }).catch(fail);
}

/** Full details of a sale: header, items (struck through if the sale was voided), payments (naming the prepaid customer account), totals. */
function saleDetailHtml(s) {
  const voided = s.status === 'voided';
  const viaAccount = s.payments.some((p) => p.method === 'prepaid');
  return `
    ${voided ? `<div class="void-banner"><b>VOIDED</b> — this sale was cancelled${s.voided_at ? ` on ${esc(fmt.dt(s.voided_at))}` : ''}${s.voided_by_name ? ` by ${esc(s.voided_by_name)}` : ''}. All items below were voided and returned to stock.<div>Reason: ${esc(s.void_reason || '—')}</div></div>` : ''}
    <dl class="kv">
      <dt>Sale #</dt><dd><b>${esc(s.number)}</b> <span class="badge ${s.status}">${s.status}</span></dd>
      <dt>Date</dt><dd>${esc(s.created_at)}</dd><dt>Cashier</dt><dd>${esc(s.cashier)}</dd>
      <dt>Customer</dt><dd>${esc(s.customer_name || 'Walk-in')}</dd>
      ${viaAccount ? `<dt>Customer account</dt><dd><b>${esc(s.customer_name)}</b> <span class="muted small">(paid from prepaid account)</span></dd>` : ''}
      ${s.change_prepaid > 0 ? `<dt>Change credited to</dt><dd>${esc(s.customer_name)}'s prepaid account</dd>` : ''}
      ${s.invoice ? `<dt>Fiscal invoice</dt><dd><b>${esc(s.invoice.number)}</b> &nbsp;<span class="muted">${esc(s.invoice.verification_code)}</span></dd>` : ''}
    </dl>
    <div class="table-wrap" style="margin:14px 0"><table class="dt"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Disc.</th><th class="num">VAT</th><th class="num">Total</th></tr></thead><tbody>
      ${s.items.map((i) => `<tr class="${voided ? 'voided' : ''}"><td>${esc(i.name)}${voided ? ' <span class="badge voided">voided</span>' : ''}<div class="muted small">${esc(i.sku)}</div></td><td class="num">${fmt.num(i.qty)}</td><td class="num">${fmt.money(i.price)}</td><td class="num">${fmt.money(i.discount)}</td><td class="num">${fmt.money(i.tax)}</td><td class="num">${fmt.money(i.total)}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="grid halves">
      <div><h3>Payments</h3>${s.payments.map((p) => `<div class="list-row"><span>${esc(methodOf(p.method).label)}${p.method === 'prepaid' ? ` <span class="muted small">— ${esc(s.customer_name || '')}</span>` : ''}${p.reference ? ` <span class="muted small">${esc(p.reference)}</span>` : ''}${p.phone ? ` <span class="muted small">${esc(p.phone)}</span>` : ''}</span><b>${fmt.cur(p.tendered, p.currency)}</b></div>`).join('')}
        ${s.change_usd - (s.change_prepaid || 0) > 0.004 ? `<div class="list-row"><span>Change given</span><b>${fmt.money(s.change_usd - s.change_prepaid)}</b></div>` : ''}${s.change_prepaid > 0 ? `<div class="list-row"><span>Change to prepaid account</span><b>${fmt.money(s.change_prepaid)}</b></div>` : ''}</div>
      <div><div class="list-row"><span>Subtotal</span><b>${fmt.money(s.subtotal)}</b></div><div class="list-row"><span>Discount</span><b>-${fmt.money(s.discount)}</b></div>
        <div class="list-row"><span>VAT included</span><b>${fmt.money(s.tax)}</b></div><div class="list-row"><span>Total (USD)</span><b>${fmt.money(s.total)}</b></div>
        ${Object.entries(s.rates || { ZAR: s.zar_rate }).filter(([code]) => code !== 'USD').map(([code, r]) => `<div class="list-row"><span>Total (${esc(code)} @ ${fmt.num(r)})</span><b>${esc((curOf(code) || { symbol: code }).symbol)} ${fmt.plain(s.total * r)}</b></div>`).join('')}</div>
    </div>`;
}

// opts.original: opened straight after the sale at the POS, so printing gives the original receipt; anywhere else (Sales History, customer
// sales, dashboard) a printout is a reprint and carries the COPY watermark
async function showSale(saleId, onChange, opts = {}) {
  let s;
  try { s = await api.get('/sales/' + saleId); } catch (e) { return fail(e); }
  const cp = opts.original ? '' : '&copy=1';
  const body = saleDetailHtml(s);
  const m = modal({ title: `Sale ${s.number}`, size: 'mid', body, footer: '' });
  m.foot.innerHTML = `<button class="btn" data-r>🖨 Print receipt</button><button class="btn" data-rp>Receipt PDF</button>
    ${s.invoice || (s.status === 'completed' && has('sales.invoice')) ? `<button class="btn" data-i>${s.invoice ? '🖨 Print tax invoice' : 'Issue fiscal tax invoice'}</button>` : ''}${s.invoice ? '<button class="btn" data-ip>Invoice PDF</button>' : ''}
    ${s.status === 'completed' && !s.invoice && has('sales.void') ? '<button class="btn danger" data-v>Void sale</button>' : ''}`;
  const on = (sel, fn) => { const b = $(sel, m.foot); if (b) b.onclick = fn; };
  on('[data-r]', () => openDoc(`/sales/${saleId}/receipt.html?print=1${cp}`));
  on('[data-rp]', () => openDoc(`/sales/${saleId}/receipt.pdf?${cp.slice(1)}`));
  on('[data-i]', () => { if (s.status === 'voided') return toast('Cannot invoice a voided sale', 'error'); invoiceFlow(saleId).then(() => onChange && onChange()); });
  on('[data-ip]', () => openDoc(`/sales/${saleId}/invoice.pdf`));
  on('[data-v]', () => {
    m.close();
    formModal({
      title: `Void sale ${s.number}`, submitLabel: 'Void sale', fields: [{ name: 'reason', label: 'Reason', required: true, full: true }],
      onSubmit: async (v) => { await api.post(`/sales/${saleId}/void`, v); toast('Sale voided and stock restored', 'ok'); if (onChange) onChange(); },
    });
  });
}

/* ---------- POS sessions / Z reports ---------- */
async function closeSessionForm(sessionId, after) {
  let r;
  try { r = await api.get(`/session/${sessionId}/report`); } catch (e) { return fail(e); }
  const c = r.cash;
  const body = `<dl class="kv" style="margin-bottom:14px"><dt>Cashier</dt><dd>${esc(r.cashier)}</dd><dt>Opened</dt><dd>${esc(r.opened_at)}</dd>
    <dt>Sales</dt><dd>${r.sales} completed${r.voided ? `, ${r.voided} voided` : ''}</dd><dt>Net takings</dt><dd><b>${fmt.money(r.total)}</b></dd>
    ${r.payments.map((p) => `<dt>${esc(methodOf(p.method).label)}</dt><dd>${fmt.cur(p.tendered, p.currency)}</dd>`).join('')}
    ${c.by_currency.map((x) => `<dt>Expected cash ${esc(x.code)}</dt><dd><b>${esc(x.symbol)} ${fmt.plain(x.expected)}</b>${x.code === 'USD' ? ' <span class="muted small">float + cash − change</span>' : ''}</dd>`).join('')}</dl>
    <p class="muted small">Count the cash in the drawer and enter it below. Mobile money is not part of the cash count. Closing generates the Z report and cannot be undone.</p>`;
  formModal({
    title: 'Close session & end-of-day', submitLabel: 'Close session & print Z report', size: 'mid',
    fields: [
      ...c.by_currency.map((x) => ({ name: 'counted_' + x.code, label: `Counted cash — ${x.code}`, type: 'number', step: '0.01', min: 0, required: true })),
      { name: 'notes', label: 'Notes (optional)', full: true },
    ],
    onSubmit: (v) => openDocAsync(async () => { const counted = {}; for (const x of c.by_currency) counted[x.code] = v['counted_' + x.code]; await api.post(`/session/${sessionId}/close`, { counted, notes: v.notes }); return `/session/${sessionId}/z.html?print=1`; }).then(() => { toast('Session closed — Z report generated', 'ok'); if (after) after(); }),
  }).body.insertAdjacentHTML('afterbegin', body);
}

PAGES.zreports = {
  title: 'Z Reports', icon: 'Z', perm: 'sessions.view', group: 'Sales',
  render(view) {
    const el = section(view, '<div class="card-head"><h2>POS sessions &amp; Z reports</h2></div><div id="t"></div>');
    const t = new DataTable($('#t', el), {
      dataset: 'sessions', xlsx: true, searchPlaceholder: 'Search Z number or cashier…',
      filters: [{ param: 'status', label: 'Status', options: [{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }] },
        { param: 'close_reason', label: 'Closed', options: [{ value: 'manual', label: 'Manually' }, { value: 'auto', label: 'Automatically (24h)' }] }, ...dateFilters()],
      cell: {
        z_number: (v, r) => (v ? `<b>${esc(v)}</b>` : '<span class="muted">open</span>'),
        close_reason: (v) => (v ? `<span class="badge ${v === 'auto' ? 'low' : 'ok'}">${v === 'auto' ? 'auto' : 'manual'}</span>` : '<span class="muted">—</span>'),
        variance_usd: (v) => (v === null || v === undefined ? '<span class="muted">n/a</span>' : `<span style="color:var(--${v < 0 ? 'bad' : v > 0 ? 'warn' : 'ok'})">${v > 0 ? '+' : ''}${fmt.money(v)}</span>`),
        variance_zar: (v) => (v === null || v === undefined ? '<span class="muted">n/a</span>' : `<span style="color:var(--${v < 0 ? 'bad' : v > 0 ? 'warn' : 'ok'})">${v > 0 ? '+' : ''}${fmt.cur(v, 'ZAR')}</span>`),
        variance_other_usd: (v) => (v === null || v === undefined ? '<span class="muted">n/a</span>' : `<span style="color:var(--${v < 0 ? 'bad' : v > 0 ? 'warn' : 'ok'})">${v > 0 ? '+' : ''}${fmt.money(v)}</span>`),
      },
      actions: (r) => (r.status === 'closed' ? btn('print', '🖨 Z report') + btn('pdf', 'PDF')
        : btn('print', '🖨 X report') + (r.user_id === session.user.id || has('sessions.close_others') ? btn('close', 'Close', 'danger') : '')),
      onAction: (act, r) => {
        if (act === 'print') return openDoc(`/session/${r.id}/z.html?print=1`);
        if (act === 'pdf') return openDoc(`/session/${r.id}/z.pdf`);
        if (act === 'close') return closeSessionForm(r.id, () => t.reload());
      },
    });
  },
};

/* ---------- Dashboard ---------- */
PAGES.dashboard = {
  title: 'Dashboard', icon: '◧',
  async render(view) {
    const d = await api.get('/dashboard');
    const mgr = d.stock_value !== undefined;
    const max = Math.max(...d.daily.map((x) => x.total), 1);
    const mTotal = d.methods.reduce((a, m) => a + m.total, 0) || 1;
    view.innerHTML = `
      <div class="grid kpis">
        <div class="card kpi"><div class="label">Sales today</div><div class="value">${fmt.money(d.today.total)}</div><div class="sub">${d.today.n} transactions${Object.entries(d.rates).map(([code, c]) => ` · ${esc(c.symbol)} ${fmt.plain(d.today.total * c.rate)}`).join('')}</div></div>
        <div class="card kpi"><div class="label">Sales this month</div><div class="value">${fmt.money(d.month.total)}</div><div class="sub">${d.month.n} transactions</div></div>
        ${mgr ? `<div class="card kpi"><div class="label">Profit this month</div><div class="value">${fmt.money(d.month_profit)}</div><div class="sub">excl. VAT</div></div>
        <div class="card kpi"><div class="label">Stock value (cost)</div><div class="value">${fmt.money(d.stock_value)}</div><div class="sub">retail ${fmt.money(d.retail_value)}</div></div>` : ''}
        <div class="card kpi"><div class="label">Low / out of stock</div><div class="value" style="color:${d.low_stock ? 'var(--bad)' : 'inherit'}">${d.low_stock}</div><div class="sub">${d.products} active products</div></div>
        <div class="card kpi"><div class="label">Customers</div><div class="value">${d.customers}</div><div class="sub">${Object.entries(d.rates).map(([code, c]) => `1 USD = ${esc(c.symbol)} ${fmt.num(c.rate)}`).join(' · ') || 'USD only'}</div></div>
      </div>
      <div class="grid two" style="margin-bottom:16px">
        <div class="card"><div class="card-head"><h2>Sales — last 14 days</h2></div>
          <div class="bars">${d.daily.map((x) => `<div class="bar" title="${x.day}: ${fmt.money(x.total)}"><i style="height:${Math.max((x.total / max) * 100, 1)}%"></i><span>${x.day.slice(8)}</span></div>`).join('')}</div></div>
        <div class="card"><div class="card-head"><h2>Payment methods (month)</h2></div>
          ${d.methods.length ? d.methods.map((m) => `<div style="margin-bottom:10px"><div class="list-row" style="border:0;padding:0"><span>${esc(methodOf(m.method).label)}</span><b>${fmt.money(m.total)}</b></div><div class="meter"><i style="width:${(m.total / mTotal) * 100}%"></i></div></div>`).join('') : '<p class="muted">No sales yet this month.</p>'}</div>
      </div>
      <div class="grid halves">
        <div class="card"><div class="card-head"><h2>Top products (30 days)</h2></div>
          ${d.top.length ? d.top.map((t) => `<div class="list-row"><span>${esc(t.name)} <span class="muted small">× ${fmt.num(t.qty)}</span></span><b>${fmt.money(t.revenue)}</b></div>`).join('') : '<p class="muted">No sales yet.</p>'}</div>
        <div class="card"><div class="card-head"><h2>Recent sales</h2><a href="#/sales" class="small">View all</a></div>
          ${d.recent.length ? d.recent.map((r) => `<div class="list-row"><span><a href="#" data-sale="${r.id}">${esc(r.number)}</a> <span class="muted small">${esc(fmt.dt(r.created_at))} · ${esc(r.customer)}</span></span><b>${fmt.money(r.total)} <span class="badge ${r.status}">${r.status}</span></b></div>`).join('') : '<p class="muted">No sales yet.</p>'}</div>
      </div>`;
    view.addEventListener('click', (e) => { const a = e.target.closest('[data-sale]'); if (a) { e.preventDefault(); showSale(a.dataset.sale); } });
  },
};

/* ---------- Products ---------- */
async function productForm(id) {
  const [cats, sups] = await Promise.all([lookup('categories', true), lookup('suppliers', true)]);
  const p = id ? await api.get('/products/' + id) : { tax_rate: session.settings.vat_rate || 15, active: 1, unit: 'each' };
  formModal({
    title: id ? 'Edit product' : 'New product', size: 'mid', values: p,
    fields: [
      { name: 'sku', label: 'SKU', required: true }, { name: 'barcode', label: 'Barcode' },
      { name: 'name', label: 'Product name', required: true, full: true }, { name: 'description', label: 'Description', type: 'textarea', full: true, rows: 2 },
      { name: 'category_id', label: 'Category', type: 'select', options: opts(cats) }, { name: 'supplier_id', label: 'Supplier', type: 'select', options: opts(sups) },
      { name: 'cost', label: 'Cost price (USD)', type: 'number', step: '0.01', min: 0, default: 0 }, { name: 'price', label: 'Selling price (USD, VAT incl.)', type: 'number', step: '0.01', min: 0, required: true },
      { name: 'tax_rate', label: 'VAT rate %', type: 'number', step: '0.01', min: 0, max: 100, help: '0 for zero-rated / exempt items' }, { name: 'unit', label: 'Unit' },
      { name: 'reorder_level', label: 'Reorder level', type: 'number', step: '0.001', min: 0, default: 0 },
      ...(id ? [] : [{ name: 'opening_stock', label: 'Opening stock', type: 'number', step: '0.001', min: 0 }]),
      { name: 'active', label: 'Active (available for sale)', type: 'checkbox', full: true },
    ],
    onSubmit: async (v) => { await (id ? api.put('/products/' + id, v) : api.post('/products', v)); toast('Product saved', 'ok'); },
  });
}

PAGES.products = {
  title: 'Products', icon: '▤', perm: 'products.view', group: 'Inventory',
  render(view) {
    const el = section(view, '<div class="card-head"><h2>Products</h2><div id="addWrap"></div></div><div id="t"></div>');
    if (has('products.manage')) $('#addWrap', el).innerHTML = '<button class="btn" id="imp">Import product list</button> <button class="btn primary" id="add">+ New product</button>';
    const t = new DataTable($('#t', el), {
      dataset: 'products', searchPlaceholder: 'Search SKU, barcode, name, category…',
      filters: [catFilter(), supFilter(), { param: 'status', label: 'Stock', options: STATUS.product }, { param: 'active', label: 'State', options: STATUS.active }],
      cell: {
        name: (v, r) => `<b>${esc(v)}</b>${r.barcode ? `<div class="muted small">${esc(r.barcode)}</div>` : ''}${r.active ? '' : ' <span class="badge inactive">inactive</span>'}`,
        status: (v) => `<span class="badge ${v}">${{ ok: 'In stock', low: 'Low', out: 'Out' }[v]}</span>`,
        stock: (v, r) => `${fmt.num(v)} <span class="muted small">${esc(r.unit)}</span>`,
      },
      actions: (r) => btn('history', 'History') + (has('stock.adjust') ? btn('adjust', 'Adjust') : '') + (has('products.manage') ? btn('edit', 'Edit') + btn('del', 'Delete', 'danger') : ''),
      onAction: async (act, r) => {
        if (act === 'edit') return productForm(r.id).then(() => watchClose(t));
        if (act === 'adjust') return adjustForm(r, t);
        if (act === 'history') return productHistory(r);
        if (act === 'del' && await confirmDialog({ title: 'Delete product', message: `Delete "${r.name}"? Products with history are deactivated instead.`, confirmLabel: 'Delete', danger: true })) {
          const res = await api.del('/products/' + r.id).catch(fail);
          if (res) { toast(res.deactivated ? 'Product has history; it was deactivated' : 'Product deleted', 'ok'); t.reload(); }
        }
      },
    });
    const add = $('#add', el);
    if (add) add.onclick = () => productForm().then(() => watchClose(t));
    if ($('#imp', el)) $('#imp', el).onclick = () => importModal(() => { lookup('categories', true); t.reload(); });
    api.get('/data/price_lists?limit=1&sort=is_default&dir=desc').then((d) => {
      const l = d.rows[0];
      if (l && l.is_default) $('.card-head h2', el).insertAdjacentHTML('afterend', `<div class="muted small">Default price list: <b>${esc(l.name)}</b> · <a href="#/pricelists">manage</a></div>`);
    }).catch(() => {});
  },
};
// reload a table when the topmost modal closes
function watchClose(table) {
  const root = $('#modalRoot');
  const obs = new MutationObserver(() => { if (!root.children.length) { obs.disconnect(); table.reload(); } });
  obs.observe(root, { childList: true });
}

function adjustForm(p, table) {
  formModal({
    title: `Adjust stock — ${p.name}`, submitLabel: 'Apply',
    values: { mode: 'add' },
    fields: [
      { name: 'mode', label: `Current stock: ${fmt.num(p.stock)} ${p.unit}`, type: 'select', required: true, full: true,
        options: [{ value: 'add', label: 'Add to stock' }, { value: 'remove', label: 'Remove from stock' }, { value: 'set', label: 'Set to counted quantity' }] },
      { name: 'qty', label: 'Quantity', type: 'number', step: '0.001', min: 0, required: true }, { name: 'reason', label: 'Reason', required: true, placeholder: 'e.g. Stock take, damaged goods' },
    ],
    onSubmit: async (v) => { v.product_id = p.id; const r = await api.post('/stock/adjust', v); toast(`New balance: ${fmt.num(r.balance)}`, 'ok'); table.reload(); },
  });
}

function productHistory(p) {
  const m = modal({ title: `Stock history — ${p.name}`, size: 'wide', body: '<div id="h"></div>', footer: false });
  new DataTable($('#h', m.body), { dataset: 'movements', params: { product_id: p.id }, filters: [{ param: 'type', label: 'Type', options: STATUS.move }, ...dateFilters()], pageSize: 10 });
}

/* ---------- Product list import & price lists ---------- */
function importModal(onDone) {
  let csv = '', filename = '';
  const body = document.createElement('div');
  const m = modal({ title: 'Import product list (CSV)', size: 'wide', body, footer: '' });
  const foot = (html) => { m.foot.innerHTML = html; };

  const stepOptions = (prev = {}) => {
    body.innerHTML = `<p class="muted" style="margin-top:0">Upload a CSV with the columns <b>SKU, Product, Category, Unit, Cost Price, Selling Price</b>. Products are matched on SKU: new SKUs are created, existing ones are updated. The file becomes a named <b>price list</b>, and the <b>Category</b> column creates any missing categories.</p>
      <div class="form-grid">
        <label class="full">CSV file *<input type="file" id="f" accept=".csv,text/csv,.txt"></label>
        <label class="full">Price list name *<input id="n" maxlength="120" value="${esc(prev.name || '')}" placeholder="e.g. PLM Price List Nov 2026"></label>
        <label class="full">Selling prices in the file<select id="v">
          <option value="inc"${prev.exclusive ? '' : ' selected'}>already include VAT (use them as they are)</option>
          <option value="exc"${prev.exclusive ? ' selected' : ''}>exclude VAT (add VAT on top)</option></select>
          <div class="help">The POS shows and charges VAT-inclusive prices. Pick carefully: a 15% mistake changes every price.</div></label>
        <label>VAT rate for new products (%)<input id="r" type="number" min="0" max="100" step="0.01" value="${esc(prev.vat ?? session.settings.vat_rate ?? 15)}"></label><span></span>
        <label class="check full"><input type="checkbox" id="d" ${prev.makeDefault === false ? '' : 'checked'}> Make this the default price list (its prices are applied to the products now)</label>
        <label class="check full"><input type="checkbox" id="u" ${prev.update === false ? '' : 'checked'}> Update the name, category and unit of existing products that match by SKU</label>
      </div><div class="error hidden" id="e" style="margin-top:12px"></div>`;
    foot('<button class="btn" data-c>Cancel</button><button class="btn primary" data-p disabled>Preview import</button>');
    const file = $('#f', body), name = $('#n', body), go = $('[data-p]', m.foot), err = $('#e', body);
    $('[data-c]', m.foot).onclick = m.close;
    file.onchange = () => {
      const f = file.files[0];
      go.disabled = !f;
      if (f) { filename = f.name; if (!name.value) name.value = f.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' '); }
    };
    go.onclick = async () => {
      err.classList.add('hidden');
      if (!name.value.trim()) { err.textContent = 'Give the price list a name'; err.classList.remove('hidden'); return; }
      go.disabled = true; go.textContent = 'Reading…';
      try {
        csv = await file.files[0].text();
        const opt = { name: name.value.trim(), exclusive: $('#v', body).value === 'exc', vat: $('#r', body).value, makeDefault: $('#d', body).checked, update: $('#u', body).checked };
        const pv = await api.post('/import/products/preview', { csv, filename, options: { prices_include_vat: !opt.exclusive, vat_rate: opt.vat } });
        stepPreview(pv, opt);
      } catch (e) { err.textContent = e.message; err.classList.remove('hidden'); go.disabled = false; go.textContent = 'Preview import'; }
    };
  };

  const stepPreview = (pv, opt) => {
    const c = pv.counts;
    const chips = (list, cls) => list.map((x) => `<span class="badge ${cls}" style="margin:2px 4px 2px 0">${esc(x.name)} · ${x.count}</span>`).join('');
    body.innerHTML = `
      <div class="grid kpis" style="margin-bottom:12px">
        <div class="card kpi"><div class="label">Ready to import</div><div class="value">${c.valid.toLocaleString()}</div><div class="sub">of ${pv.file_rows.toLocaleString()} rows</div></div>
        <div class="card kpi"><div class="label">New products</div><div class="value">${c.create.toLocaleString()}</div><div class="sub">start with 0 stock</div></div>
        <div class="card kpi"><div class="label">Existing, changed</div><div class="value">${c.update.toLocaleString()}</div><div class="sub">${c.same.toLocaleString()} unchanged</div></div>
        <div class="card kpi"><div class="label">Skipped</div><div class="value" style="color:${c.skipped ? 'var(--warn)' : 'inherit'}">${c.skipped}</div><div class="sub">${c.warnings} warning(s)</div></div>
      </div>
      <p style="margin:0 0 6px"><b>${pv.categories.new.length}</b> new categor${pv.categories.new.length === 1 ? 'y' : 'ies'} will be created${pv.categories.existing.length ? `, ${pv.categories.existing.length} existing will be reused` : ''}:</p>
      <div style="max-height:96px;overflow:auto;margin-bottom:10px">${chips(pv.categories.new, 'ordered')}${chips(pv.categories.existing, 'ok')}</div>
      ${pv.similar.length ? `<div class="error" style="background:var(--warn-bg);color:var(--warn);margin-bottom:10px"><b>Possible duplicate categories:</b> ${pv.similar.map((p) => `“${esc(p[0])}” and “${esc(p[1])}”`).join('; ')}. They will be imported as written; fix the spelling in the file first if they are the same.</div>` : ''}
      <div class="error" style="background:var(--info-bg);color:var(--info);margin-bottom:10px">Prices: file prices are treated as <b>${pv.exclusive ? `VAT-exclusive; ${esc(pv.vat_rate)}% VAT is added` : 'VAT-inclusive; used as they are'}</b>. New products get a VAT rate of ${esc(pv.vat_rate)}%. The file has no stock quantities, so the POS can't sell these items until stock is received (or you allow selling below zero stock in Settings).</div>
      <h3 style="margin:10px 0 4px">Sample</h3>
      <div class="table-wrap"><table class="dt"><thead><tr><th>SKU</th><th>Product</th><th>Category</th><th class="num">Cost</th><th class="num">File price</th><th class="num">Price used</th><th>Action</th></tr></thead><tbody>
        ${pv.sample.map((r) => `<tr><td>${esc(r.sku)}</td><td>${esc(r.name)}</td><td>${esc(r.category)}</td><td class="num">${fmt.money(r.cost)}</td><td class="num">${fmt.money(r.file_price)}</td><td class="num"><b>${fmt.money(r.price)}</b></td><td><span class="badge ${r.action === 'create' ? 'ok' : r.action === 'update' ? 'low' : ''}">${r.action === 'create' ? 'new' : r.action === 'update' ? 'update' : 'same'}</span></td></tr>`).join('')}</tbody></table></div>
      ${(pv.skipped.length || pv.warnings.length) ? `<details style="margin-top:12px"><summary style="cursor:pointer;font-weight:600">Skipped rows and warnings (${pv.skipped.length + pv.warnings.length})</summary>
        <div class="table-wrap" style="margin-top:8px;max-height:220px;overflow:auto"><table class="dt"><thead><tr><th>Line</th><th>SKU</th><th>Issue</th></tr></thead><tbody>
        ${pv.skipped.map((s) => `<tr><td>${s.line}</td><td>${esc(s.sku)}</td><td><span class="badge out">skipped</span> ${esc(s.reason)}</td></tr>`).join('')}
        ${pv.warnings.map((s) => `<tr><td>${s.line}</td><td>${esc(s.sku)}</td><td><span class="badge low">warning</span> ${esc(s.msg)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
      <div class="error hidden" id="e" style="margin-top:12px"></div>`;
    foot(`<button class="btn" data-b>Back</button><button class="btn primary lg" data-i ${c.valid ? '' : 'disabled'}>Import ${c.valid.toLocaleString()} products as “${esc(opt.name)}”</button>`);
    $('[data-b]', m.foot).onclick = () => stepOptions(opt);
    const go = $('[data-i]', m.foot);
    go.onclick = async () => {
      go.disabled = true; go.textContent = 'Importing…';
      try {
        const r = await api.post('/import/products', { csv, filename, options: { price_list_name: opt.name, prices_include_vat: !opt.exclusive, vat_rate: opt.vat, make_default: opt.makeDefault, update_existing: opt.update } });
        stepDone(r);
        if (onDone) onDone();
      } catch (e) { const b = $('#e', body); b.textContent = e.message; b.classList.remove('hidden'); go.disabled = false; go.textContent = `Import ${c.valid.toLocaleString()} products`; }
    };
  };

  const stepDone = (r) => {
    body.innerHTML = `<div class="change-box"><div>Import complete</div><div class="big">${r.total.toLocaleString()} products</div></div>
      <dl class="kv"><dt>Price list</dt><dd><b>${esc(r.name)}</b> ${r.is_default ? '<span class="badge ok">default</span>' : ''}</dd>
        <dt>New products</dt><dd>${r.created.toLocaleString()}</dd><dt>Updated</dt><dd>${r.updated.toLocaleString()} <span class="muted small">(${r.unchanged.toLocaleString()} unchanged)</span></dd>
        <dt>Categories created</dt><dd>${r.categories_created}</dd><dt>Skipped rows</dt><dd>${r.skipped}</dd></dl>
      <p class="muted">New products have <b>0 stock</b>. Receive stock under Goods Receiving, or tick “Allow selling below zero stock” in Settings, before selling them at the POS.</p>`;
    foot('<a class="btn" href="#/pricelists" data-x>View price lists</a><a class="btn" href="#/categories" data-x>View categories</a><button class="btn primary" data-ok>Done</button>');
    $$('[data-x]', m.foot).forEach((a) => a.addEventListener('click', m.close));
    $('[data-ok]', m.foot).onclick = m.close;
  };

  stepOptions();
}

PAGES.pricelists = {
  title: 'Price Lists', icon: '$', perm: 'products.view', group: 'Inventory',
  render(view) {
    const manage = has('products.manage');
    const el = section(view, `<div class="card-head"><div><h2>Price lists</h2><div class="muted small">The <b>default</b> price list sets the cost and selling prices used by the POS. Import a CSV from the Products page to add a list; switching the default re-prices every product in that list.</div></div>${manage ? '<button class="btn primary" id="imp">Import product list</button>' : ''}</div><div id="t"></div>`);
    const t = new DataTable($('#t', el), {
      dataset: 'price_lists', searchPlaceholder: 'Search price lists…',
      cell: { name: (v) => `<b>${esc(v)}</b>`, is_default: (v) => (v ? '<span class="badge ok">Default</span>' : '<span class="muted">—</span>') },
      actions: (r) => btn('view', 'View items') + (manage && !r.is_default ? btn('default', 'Make default') + btn('del', 'Delete', 'danger') : ''),
      onAction: async (act, r) => {
        if (act === 'view') {
          const m = modal({ title: `Price list — ${r.name}`, size: 'wide', body: '<div id="h"></div>', footer: false });
          new DataTable($('#h', m.body), { dataset: 'price_list_items', params: { price_list_id: r.id }, filters: [catFilter()], searchPlaceholder: 'Search SKU, product, category…' });
        }
        if (act === 'default' && await confirmDialog({ title: 'Change default price list', message: `Make "${r.name}" the default? Cost and selling prices of the ${r.items.toLocaleString()} products in it will replace their current prices.`, confirmLabel: 'Make default' })) {
          const res = await api.post(`/price-lists/${r.id}/default`).catch(fail);
          if (res) { toast(`${res.products_updated.toLocaleString()} product prices applied`, 'ok'); t.reload(); }
        }
        if (act === 'del' && await confirmDialog({ title: 'Delete price list', message: `Delete "${r.name}"? Product prices are not changed.`, confirmLabel: 'Delete', danger: true })) {
          const res = await api.del(`/price-lists/${r.id}`).catch(fail);
          if (res) { toast('Price list deleted', 'ok'); t.reload(); }
        }
      },
    });
    if (manage) $('#imp', el).onclick = () => importModal(() => t.reload());
  },
};

/* ---------- Simple CRUD pages ---------- */
function crudPage({ key, title, icon, group, perm, writePerm, delPerm = writePerm, endpoint, dataset, fields, filters = [], search, cell = {}, singular, extraActions, size }) {
  PAGES[key] = {
    title, icon, group, perm,
    render(view) {
      const el = section(view, `<div class="card-head"><h2>${esc(title)}</h2><div id="addWrap"></div></div><div id="t"></div>`);
      const canWrite = has(writePerm);
      if (canWrite) $('#addWrap', el).innerHTML = `<button class="btn primary" id="add">+ New ${esc(singular)}</button>`;
      const open = async (id) => {
        const values = id ? await api.get(`/${endpoint}/${id}`).catch(fail) : { active: 1 };
        if (!values) return;
        const flds = typeof fields === 'function' ? await fields() : fields;
        formModal({
          title: `${id ? 'Edit' : 'New'} ${singular}`, fields: flds, values, size,
          onSubmit: async (v) => { await (id ? api.put(`/${endpoint}/${id}`, v) : api.post(`/${endpoint}`, v)); toast(`${singular[0].toUpperCase() + singular.slice(1)} saved`, 'ok'); t.reload(); },
        });
      };
      const t = new DataTable($('#t', el), {
        dataset, filters, searchPlaceholder: search, cell,
        actions: (r) => (extraActions ? extraActions(r) : '') + (canWrite ? btn('edit', 'Edit') : '') + (has(delPerm) ? btn('del', 'Delete', 'danger') : ''),
        onAction: async (act, r) => {
          if (act === 'edit') return open(r.id);
          if (act === 'del' && await confirmDialog({ title: `Delete ${singular}`, message: `Delete "${r.name}"? Records with history are deactivated instead.`, confirmLabel: 'Delete', danger: true })) {
            const res = await api.del(`/${endpoint}/${r.id}`).catch(fail);
            if (res) { toast(res.deactivated ? 'Record is in use; it was deactivated' : 'Deleted', 'ok'); lookup('categories', true); lookup('suppliers', true); t.reload(); }
            return;
          }
          if (PAGE_ACTIONS[key]) PAGE_ACTIONS[key](act, r, t);
        },
      });
      const add = $('#add', el);
      if (add) add.onclick = () => open();
    },
  };
}
const PAGE_ACTIONS = {};

crudPage({
  key: 'categories', title: 'Categories', icon: '▦', group: 'Inventory', perm: 'products.view', writePerm: 'products.manage', endpoint: 'categories', dataset: 'categories', singular: 'category',
  search: 'Search categories…', fields: [{ name: 'name', label: 'Name', required: true, full: true }, { name: 'description', label: 'Description', type: 'textarea', full: true }],
});

const contactFields = [
  { name: 'phone', label: 'Phone' }, { name: 'email', label: 'Email', type: 'email' },
  { name: 'address', label: 'Address', type: 'textarea', full: true, rows: 2 }, { name: 'tin', label: 'TIN' },
];

crudPage({
  key: 'customers', title: 'Customers', icon: '☺', group: 'People', perm: 'customers.view', writePerm: 'customers.manage', delPerm: 'customers.delete', endpoint: 'customers', dataset: 'customers', singular: 'customer',
  search: 'Search name, phone, email, TIN…', filters: [{ param: 'active', label: 'State', options: STATUS.active }, { param: 'prepaid', label: 'Prepaid', options: [{ value: '1', label: 'Has prepaid account' }, { value: '0', label: 'No prepaid account' }] }],
  fields: [{ name: 'name', label: 'Name', required: true, full: true }, { name: 'national_id', label: 'National ID / Passport No.' }, ...contactFields, { name: 'vat_number', label: 'VAT number' }, { name: 'notes', label: 'Notes', type: 'textarea', full: true, rows: 2 }, { name: 'active', label: 'Active', type: 'checkbox', full: true }],
  cell: { name: (v) => `<b>${esc(v)}</b>`, prepaid_balance: (v) => (v === null || v === undefined ? '<span class="muted">—</span>' : `<b>${fmt.money(v)}</b>`) },
  extraActions: (r) => btn('sales', 'Sales') + (has('prepaid.view') ? (r.has_prepaid ? btn('statement', 'Prepaid') + (has('prepaid.topup') ? btn('topup', 'Top up', 'primary') : '') : has('prepaid.topup') && r.active ? btn('open', 'Open prepaid') : '') : ''),
});
PAGE_ACTIONS.customers = async (act, r, table) => {
  if (act === 'open') {
    if (await confirmDialog({ title: 'Open prepaid account', message: `Open a prepaid account for ${r.name}? They can then top it up and pay with the balance at the POS.`, confirmLabel: 'Open account' })) {
      try { await api.post(`/prepaid/${r.id}/open`); toast('Prepaid account opened', 'ok'); table.reload(); prepaidTopup(r, table); } catch (e) { fail(e); }
    }
    return;
  }
  if (act === 'topup') return prepaidTopup(r, table);
  if (act === 'statement') return prepaidStatement(r, table);
  if (act !== 'sales') return;
  const m = modal({ title: `Sales — ${r.name}`, size: 'wide', body: '<div id="h"></div>', footer: false });
  new DataTable($('#h', m.body), { dataset: 'sales', params: { customer_id: r.id }, filters: [{ param: 'status', label: 'Status', options: STATUS.sale }, ...dateFilters()], onAction: (a, row) => showSale(row.id), actions: () => btn('view', 'View'), cell: { number: (v) => `<b>${esc(v)}</b>` } });
};

/* ---------- Prepaid accounts ---------- */
async function prepaidTopup(c, table) {
  let s;
  try { s = await api.get('/prepaid/' + c.id); } catch (e) { return fail(e); }
  const keys = activeMethodKeys().filter((k) => k !== 'prepaid');
  let method = 'cash_usd';
  const body = document.createElement('div');
  body.innerHTML = `<div class="pay-summary"><div class="row"><span>Customer</span><b>${esc(c.name)}</b></div><div class="row"><span>Current balance</span><b>${fmt.money(s.balance)}</b></div></div>
    <div class="pay-methods" id="pm">${keys.map((k) => `<button type="button" data-m="${k}" class="${k === method ? 'on' : ''}">${esc(methodOf(k).label)}</button>`).join('')}</div>
    <form id="tf"><div class="form-grid"><label><span id="amtLbl"></span><input id="amt" type="number" step="0.01" min="0.01" inputmode="decimal" autocomplete="off" required></label>
      <div id="mobF" style="display:contents"><label>Customer mobile number<input id="phone" inputmode="tel" placeholder="0771234567"></label>
      <label class="full">Transaction reference<input id="ref" placeholder="From the payment confirmation SMS"></label></div>
      <div class="full muted small" id="eq"></div></div><div class="error hidden" id="terr" style="margin-top:10px"></div></form>
    <p class="muted small" style="margin:10px 0 0">The money is counted in your open POS session (cash goes into the drawer total on the Z report).</p>`;
  const m = modal({ title: 'Top up prepaid account', size: 'mid', body, footer: '<button class="btn" data-c>Cancel</button><button class="btn primary lg" data-ok>Add top-up</button>' });
  const $b = (q) => $(q, body);
  const err = (t) => { const e = $b('#terr'); if (!e) return; e.textContent = t || ''; e.classList.toggle('hidden', !t); };
  const eq = () => { const mm = methodOf(method), a = Number($b('#amt').value); $b('#eq').textContent = a > 0 && mm.currency !== 'USD' ? `Credits ${fmt.money(round2(a / rateOf(mm.currency)))} at 1 USD = ${fmt.num(rateOf(mm.currency))} ${mm.currency}` : ''; };
  const setMethod = (k) => {
    method = k; const mm = methodOf(k);
    $$('#pm button', body).forEach((b) => b.classList.toggle('on', b.dataset.m === k));
    $b('#amtLbl').textContent = `Amount received (${mm.currency})`;
    $b('#mobF').style.display = mm.mobile ? 'contents' : 'none'; $b('#mobF').classList.toggle('hidden', !mm.mobile);
    eq(); $b('#amt').focus();
  };
  $b('#pm').addEventListener('click', (e) => { const b = e.target.closest('[data-m]'); if (b) { err(''); setMethod(b.dataset.m); } });
  $b('#amt').addEventListener('input', eq);
  $('[data-c]', m.foot).onclick = m.close;
  const submit = async () => {
    err('');
    const amount = Number($b('#amt').value);
    if (!(amount > 0)) return err('Enter the amount received');
    const btnOk = $('[data-ok]', m.foot); btnOk.disabled = true;
    try {
      const res = await api.post(`/prepaid/${c.id}/topup`, { method, amount, phone: $b('#phone').value, reference: $b('#ref').value });
      table.reload();
      body.innerHTML = `<div class="change-box"><div>Top-up complete for ${esc(c.name)}</div><div class="big">${fmt.money(res.credited_usd)}</div></div>
        <div class="pay-summary"><div class="row"><span>New balance</span><span class="big">${fmt.money(res.balance)}</span></div></div>`;
      m.foot.innerHTML = '<button class="btn" data-pr>🖨 Print receipt</button><button class="btn primary" data-done>Done</button>';
      $('[data-pr]', m.foot).onclick = () => openDoc(`/prepaid/topups/${res.id}/receipt.html?print=1`);
      $('[data-done]', m.foot).onclick = m.close;
    } catch (e2) { err(e2.message); btnOk.disabled = false; }
  };
  $('[data-ok]', m.foot).onclick = submit;
  $b('#tf').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  setMethod(method);
}

async function prepaidStatement(c, table) {
  let s;
  try { s = await api.get('/prepaid/' + c.id); } catch (e) { return fail(e); }
  const m = modal({ title: `Prepaid account — ${c.name}`, size: 'wide', footer: false, body: `<div class="pay-summary" style="margin-bottom:12px"><div class="row"><span>Balance</span><span class="big" id="pbal">${fmt.money(s.balance)}</span>
    ${has('prepaid.adjust') ? '<button class="btn small" id="padj">Adjust balance…</button>' : ''}</div></div><div id="h"></div>` });
  const t = new DataTable($('#h', m.body), {
    dataset: 'prepaid_transactions', params: { customer_id: c.id }, pdf: true,
    filters: [{ param: 'type', label: 'Type', options: ['topup', 'payment', 'refund', 'adjustment', 'change'].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) })) }, ...dateFilters()],
    cell: { amount_usd: (v) => `<b style="color:var(--${v < 0 ? 'bad' : 'ok'})">${v > 0 ? '+' : ''}${fmt.money(v)}</b>` },
  });
  const adj = $('#padj', m.body);
  if (adj) adj.onclick = () => formModal({
    title: 'Adjust prepaid balance', submitLabel: 'Apply',
    fields: [{ name: 'amount', label: 'Amount (USD) — negative to take off', type: 'number', step: '0.01', required: true, help: 'A correction to the balance only. It does not move cash in the drawer.' }, { name: 'note', label: 'Reason', required: true, full: true }],
    onSubmit: async (v) => { const r = await api.post(`/prepaid/${c.id}/adjust`, v); $('#pbal', m.body).textContent = fmt.money(r.balance); toast('Balance adjusted', 'ok'); t.reload(); table.reload(); },
  });
}

crudPage({
  key: 'suppliers', title: 'Suppliers', icon: '⛟', group: 'People', perm: 'suppliers.view', writePerm: 'suppliers.manage', endpoint: 'suppliers', dataset: 'suppliers', singular: 'supplier',
  search: 'Search name, contact, phone, email…', filters: [{ param: 'active', label: 'State', options: STATUS.active }],
  fields: [{ name: 'name', label: 'Supplier name', required: true, full: true }, { name: 'contact_person', label: 'Contact person' }, ...contactFields, { name: 'notes', label: 'Notes', type: 'textarea', full: true, rows: 2 }, { name: 'active', label: 'Active', type: 'checkbox', full: true }],
  cell: { name: (v) => `<b>${esc(v)}</b>` },
  extraActions: () => btn('orders', 'Orders'),
});
PAGE_ACTIONS.suppliers = (act, r) => {
  if (act !== 'orders') return;
  const m = modal({ title: `Purchase orders — ${r.name}`, size: 'wide', body: '<div id="h"></div>', footer: false });
  new DataTable($('#h', m.body), { dataset: 'purchases', params: { supplier_id: r.id }, filters: [{ param: 'status', label: 'Status', options: STATUS.po }, ...dateFilters()] });
};

/* ---------- Purchases & goods receiving ---------- */
const lineTable = (cols, rows) => `<div class="table-wrap" style="margin-top:8px"><table class="dt"><thead><tr>${cols.map((c) => `<th class="${c.num ? 'num' : ''}">${c.l}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;

async function poForm(id, table, preset) {
  const sups = await lookup('suppliers', true);
  const po = id ? await api.get('/purchases/' + id) : preset || { status: 'draft', items: [] };
  const lines = po.items.map((i) => ({ product_id: i.product_id, label: `${i.sku} — ${i.name}`, qty: i.qty, cost: i.cost }));
  const body = document.createElement('div');
  body.innerHTML = `<div class="form-grid">
      <label>Supplier *<select name="supplier_id" required>${opts(sups).map((o) => `<option value="${o.value}"${o.value === po.supplier_id ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>
      <label>Status<select name="status"><option value="draft">Draft</option><option value="ordered"${po.status === 'ordered' ? ' selected' : ''}>Ordered (sent to supplier)</option></select></label>
      <label>Expected delivery date<input type="date" name="expected_date" value="${esc(po.expected_date || '')}"></label>
      <label>Notes<input name="notes" value="${esc(po.notes || '')}"></label></div>
    <h3 style="margin:16px 0 6px">Items</h3><div id="ta"></div>
    <div class="table-wrap" style="margin-top:8px"><table class="dt"><thead><tr><th>Product</th><th class="num" style="width:110px">Qty</th><th class="num" style="width:120px">Unit cost</th><th class="num">Line total</th><th></th></tr></thead><tbody id="lines"></tbody></table></div>
    <div class="right" style="margin-top:10px;font-size:16px"><b>Total: <span id="ptotal"></span></b></div><div class="error hidden" id="perr" style="margin-top:10px"></div>`;
  const total = () => fmt.money(lines.reduce((a, l) => a + l.qty * l.cost, 0));
  const draw = () => {
    $('#lines', body).innerHTML = lines.length ? lines.map((l, i) => `<tr><td>${esc(l.label)}</td>
      <td><input type="number" min="0.001" step="0.001" value="${l.qty}" data-i="${i}" data-k="qty"></td>
      <td><input type="number" min="0" step="0.01" value="${l.cost}" data-i="${i}" data-k="cost"></td>
      <td class="num">${fmt.money(l.qty * l.cost)}</td><td><button class="btn small danger" data-rm="${i}">✕</button></td></tr>`).join('') : '<tr><td colspan="5" class="empty">Search above to add products</td></tr>';
    $('#ptotal', body).textContent = total();
  };
  const ta = typeahead({
    placeholder: 'Search product to add (SKU / name)…', render: (p) => `${esc(p.sku)} — ${esc(p.name)} <span class="muted small">cost ${fmt.money(p.cost)}</span>`,
    fetch: async (q) => (await api.get(`/data/products?q=${encodeURIComponent(q)}&active=1&limit=8`)).rows,
    onPick: (p) => { const ex = lines.find((l) => l.product_id === p.id); if (ex) ex.qty += 1; else lines.push({ product_id: p.id, label: `${p.sku} — ${p.name}`, qty: 1, cost: p.cost }); draw(); },
  });
  $('#ta', body).append(ta.el);
  body.addEventListener('input', (e) => {
    const k = e.target.dataset.k;
    if (!k) return;
    const l = lines[Number(e.target.dataset.i)];
    l[k] = Number(e.target.value) || 0;
    $('.num', e.target.closest('tr')).textContent = fmt.money(l.qty * l.cost);
    $('#ptotal', body).textContent = total();
  });
  body.addEventListener('click', (e) => { const r = e.target.closest('[data-rm]'); if (r) { lines.splice(Number(r.dataset.rm), 1); draw(); } });
  draw();
  const m = modal({ title: id ? `Edit ${po.number}` : 'New purchase order', size: 'wide', body, footer: '<button class="btn" data-c>Cancel</button><button class="btn primary" data-s>Save purchase order</button>' });
  $('[data-c]', m.foot).onclick = m.close;
  $('[data-s]', m.foot).onclick = async () => {
    const payload = { supplier_id: $('[name=supplier_id]', body).value, status: $('[name=status]', body).value, notes: $('[name=notes]', body).value,
      expected_date: $('[name=expected_date]', body).value, items: lines.map((l) => ({ product_id: l.product_id, qty: l.qty, cost: l.cost })) };
    try { await (id ? api.put('/purchases/' + id, payload) : api.post('/purchases', payload)); toast('Purchase order saved', 'ok'); m.close(); if (table) table.reload(); } catch (err) { const b = $('#perr', body); b.textContent = err.message; b.classList.remove('hidden'); }
  };
}

/** Create draft purchase orders from low-stock products, one per supplier. */
async function orderLowStock(table) {
  let groups;
  try { groups = await api.get('/purchases/suggest'); } catch (e) { return fail(e); }
  if (!groups.length) return toast('Nothing needs reordering — no low-stock products without stock already on order');
  const body = document.createElement('div');
  body.innerHTML = `<p class="muted">Products at or below their reorder level, net of stock already on order. One draft purchase order is created for each ticked supplier; you can edit quantities afterwards.</p>` +
    groups.map((g, gi) => `<div class="card" style="margin-bottom:12px"><label class="check"><input type="checkbox" data-g="${gi}" checked> <b>${esc(g.supplier)}</b> <span class="muted small">${g.items.length} item(s) · ${fmt.money(g.items.reduce((a, i) => a + i.qty * i.cost, 0))}</span></label>
      ${lineTable([{ l: 'Product' }, { l: 'In stock', num: 1 }, { l: 'On order', num: 1 }, { l: 'Order qty', num: 1 }, { l: 'Unit cost', num: 1 }],
        g.items.map((i) => `<tr><td>${esc(i.sku)} — ${esc(i.name)}</td><td class="num">${fmt.num(i.stock)}</td><td class="num">${fmt.num(i.on_order)}</td><td class="num"><b>${fmt.num(i.qty)}</b></td><td class="num">${fmt.money(i.cost)}</td></tr>`).join(''))}</div>`).join('');
  const m = modal({ title: 'Order low-stock products', size: 'mid', body, footer: '<button class="btn" data-c>Cancel</button><button class="btn primary" data-s>Create draft purchase orders</button>' });
  $('[data-c]', m.foot).onclick = m.close;
  $('[data-s]', m.foot).onclick = async () => {
    let n = 0;
    try {
      for (const cb of $$('[data-g]', body).filter((c) => c.checked)) {
        const g = groups[Number(cb.dataset.g)];
        await api.post('/purchases', { supplier_id: g.supplier_id, status: 'draft', notes: 'Auto-generated from low stock', items: g.items.map((i) => ({ product_id: i.product_id, qty: i.qty, cost: i.cost })) });
        n++;
      }
    } catch (e) { fail(e); }
    if (n) { toast(`${n} draft purchase order${n > 1 ? 's' : ''} created`, 'ok'); m.close(); if (table) table.reload(); }
  };
}

/**
 * Receive stock against a purchase order (po given) or directly from a supplier. Can be saved as a draft
 * (nothing changes in stock until it is received) and a saved draft can be reopened via `draft`.
 */
async function receiveModal({ po = null, draft = null, onDone }) {
  if (draft && draft.po_id && !po) po = await api.get('/purchases/' + draft.po_id);
  const [sups, openPos] = po ? [[], []] : await Promise.all([lookup('suppliers', true), api.get('/purchases/open')]);
  const r3 = (n) => Math.round(n * 1000) / 1000;
  const drafted = new Map(draft ? draft.items.map((i) => [i.po_item_id, i]) : []);
  let lines;
  if (po) {
    lines = po.items.map((i) => {
      const out = r3(i.qty - i.received_qty), d = drafted.get(i.id);
      return { po_item_id: i.id, product_id: i.product_id, label: `${i.sku} — ${i.name}`, ordered: i.qty, received: i.received_qty, out, qty: draft ? (d ? d.qty : 0) : out, cost: d ? d.cost : i.cost };
    }).filter((l) => l.out > 0 || drafted.has(l.po_item_id));
  } else {
    lines = draft ? draft.items.map((i) => ({ product_id: i.product_id, label: `${i.sku} — ${i.name}`, qty: i.qty, cost: i.cost })) : [];
  }
  const body = document.createElement('div');
  body.innerHTML = `${draft ? `<p style="margin-top:0"><span class="badge draft">draft</span> <b>${esc(draft.number)}</b> <span class="muted small">saved ${esc(fmt.dt(draft.received_at))} · stock has not been received yet</span></p>` : ''}
    ${po ? `<p style="margin-top:0">Receiving against <b>${esc(po.number)}</b> from <b>${esc(po.supplier_name)}</b>${po.expected_date ? ` <span class="muted">(expected ${esc(po.expected_date)})</span>` : ''}</p>` : ''}
    <div class="form-grid">
      ${po ? '' : `${draft ? '' : `<label>Against purchase order<select name="po"><option value="">Direct receipt (no purchase order)</option>${openPos.map((o) => `<option value="${o.id}">${esc(o.number)} — ${esc(o.supplier)}</option>`).join('')}</select></label>`}
      <label>Supplier *<select name="supplier_id" required>${opts(sups).map((o) => `<option value="${o.value}"${draft && o.value === draft.supplier_id ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`}
      <label>Supplier invoice / delivery note no.<input name="supplier_ref" maxlength="80" value="${esc(draft ? draft.supplier_ref || '' : '')}"></label><label>Notes<input name="notes" maxlength="500" value="${esc(draft ? draft.notes || '' : '')}"></label></div>
    ${po ? '' : '<h3 style="margin:16px 0 6px">Items received</h3><div id="ta"></div>'}
    <div id="lt"></div>
    <div class="right" style="margin-top:10px;font-size:16px"><b>Value: <span id="rtotal"></span></b></div>
    <label class="check" style="margin-top:10px"><input type="checkbox" id="printGrn" checked> Open the goods received note (PDF) after receiving</label>
    <div class="error hidden" id="rerr" style="margin-top:10px"></div>`;
  const total = () => fmt.money(lines.reduce((a, l) => a + l.qty * l.cost, 0));
  const draw = () => {
    $('#lt', body).innerHTML = lineTable(po
      ? [{ l: 'Product' }, { l: 'Ordered', num: 1 }, { l: 'Received', num: 1 }, { l: 'Outstanding', num: 1 }, { l: 'Receive now' }, { l: 'Unit cost' }]
      : [{ l: 'Product' }, { l: 'Qty received' }, { l: 'Unit cost' }, { l: '' }],
    lines.length ? lines.map((l, i) => `<tr><td>${esc(l.label)}</td>
      ${po ? `<td class="num">${fmt.num(l.ordered)}</td><td class="num">${fmt.num(l.received)}</td><td class="num">${fmt.num(l.out)}</td>` : ''}
      <td><input type="number" min="0" ${po ? `max="${l.out}"` : ''} step="0.001" value="${l.qty}" data-i="${i}" data-k="qty" style="min-width:90px"></td>
      <td><input type="number" min="0" step="0.01" value="${l.cost}" data-i="${i}" data-k="cost" style="min-width:90px"></td>
      ${po ? '' : `<td><button class="btn small danger" data-rm="${i}">✕</button></td>`}</tr>`).join('')
      : `<tr><td colspan="6" class="empty">${po ? 'Everything on this order has been received' : 'Search above to add the products you received'}</td></tr>`);
    $('#rtotal', body).textContent = total();
  };
  if (!po) {
    const ta = typeahead({
      placeholder: 'Search product received (SKU / name / barcode)…', render: (p) => `${esc(p.sku)} — ${esc(p.name)} <span class="muted small">last cost ${fmt.money(p.cost)}</span>`,
      fetch: async (q) => (await api.get(`/data/products?q=${encodeURIComponent(q)}&active=1&limit=8`)).rows,
      onPick: (p) => { const ex = lines.find((l) => l.product_id === p.id); if (ex) ex.qty += 1; else lines.push({ product_id: p.id, label: `${p.sku} — ${p.name}`, qty: 1, cost: p.cost }); draw(); },
    });
    $('#ta', body).append(ta.el);
    const poSel = $('[name=po]', body);
    if (poSel) poSel.addEventListener('change', async (e) => {
      if (!e.target.value) return;
      try { const full = await api.get('/purchases/' + e.target.value); m.close(); receiveModal({ po: full, onDone }); } catch (err) { fail(err); }
    });
  }
  body.addEventListener('input', (e) => {
    const k = e.target.dataset.k; if (!k) return;
    lines[Number(e.target.dataset.i)][k] = e.target.value === '' ? 0 : Number(e.target.value);
    $('#rtotal', body).textContent = total();
  });
  body.addEventListener('click', (e) => { const r = e.target.closest('[data-rm]'); if (r) { lines.splice(Number(r.dataset.rm), 1); draw(); } });
  draw();
  const m = modal({
    title: draft ? `Draft receipt — ${draft.number}` : po ? `Receive stock — ${po.number}` : 'Receive stock', size: 'wide', body,
    footer: `${draft ? '<button class="btn danger" data-d style="margin-right:auto">Discard draft</button>' : ''}<button class="btn" data-c>Cancel</button><button class="btn" data-draft>Save as draft</button><button class="btn primary" data-s>Receive stock</button>`,
  });
  const err = (t) => { const b = $('#rerr', body); b.textContent = t; b.classList.toggle('hidden', !t); };
  const payload = () => ({
    po_id: po ? po.id : undefined, supplier_id: po ? undefined : $('[name=supplier_id]', body).value,
    supplier_ref: $('[name=supplier_ref]', body).value, notes: $('[name=notes]', body).value,
    items: lines.map((l) => ({ po_item_id: l.po_item_id, product_id: l.product_id, qty: l.qty, cost: l.cost })),
  });
  const busy = (on) => $$('button', m.foot).forEach((b) => { b.disabled = on; });
  $('[data-c]', m.foot).onclick = m.close;

  $('[data-draft]', m.foot).onclick = async () => {
    err('');
    if (!lines.some((l) => l.qty > 0)) return err('Enter a quantity for at least one item before saving');
    busy(true);
    try {
      const saved = await (draft ? api.put('/receipts/' + draft.id, payload()) : api.post('/receipts', { ...payload(), draft: true }));
      toast(`Draft ${saved.number} saved — stock has not changed`, 'ok'); m.close(); if (onDone) onDone();
    } catch (e) { err(e.message); busy(false); }
  };

  $('[data-s]', m.foot).onclick = async () => {
    err('');
    if (!lines.some((l) => l.qty > 0)) return err('Enter a quantity for at least one item');
    busy(true);
    const go = () => (draft ? api.post(`/receipts/${draft.id}/post`, payload()) : api.post('/receipts', payload()));
    try {
      if ($('#printGrn', body).checked) await openDocAsync(async () => { const g = await go(); return `/receipts/${g.id}/pdf`; }); else await go();
      toast('Stock received', 'ok'); m.close(); if (onDone) onDone();
    } catch (e) { err(e.message); busy(false); }
  };

  const del = $('[data-d]', m.foot);
  if (del) del.onclick = async () => {
    if (!(await confirmDialog({ title: 'Discard draft', message: `Discard draft ${draft.number}? Nothing has been received, so stock is unaffected.`, confirmLabel: 'Discard', danger: true }))) return;
    try { await api.del('/receipts/' + draft.id); toast('Draft discarded', 'ok'); m.close(); if (onDone) onDone(); } catch (e) { err(e.message); }
  };
}

function continueDraft(id, onDone) {
  return api.get('/receipts/' + id).then((g) => receiveModal({ draft: g, onDone })).catch(fail);
}

async function viewReceipt(id) {
  let g;
  try { g = await api.get('/receipts/' + id); } catch (e) { return fail(e); }
  const m = modal({ title: `Goods received note ${g.number}`, size: 'mid', footer: '<button class="btn primary" data-pdf>🖨 GRN PDF</button>',
    body: `<dl class="kv"><dt>Date</dt><dd>${esc(g.received_at)}</dd><dt>Supplier</dt><dd>${esc(g.supplier_name)}</dd><dt>Purchase order</dt><dd>${esc(g.po_number || 'Direct receipt')}</dd>
      <dt>Supplier ref</dt><dd>${esc(g.supplier_ref || '—')}</dd><dt>Received by</dt><dd>${esc(g.received_by || '—')}</dd>${g.notes ? `<dt>Notes</dt><dd>${esc(g.notes)}</dd>` : ''}</dl>
      ${lineTable([{ l: 'Product' }, { l: 'Qty', num: 1 }, { l: 'Unit cost', num: 1 }, { l: 'Line total', num: 1 }], g.items.map((i) => `<tr><td>${esc(i.sku)} — ${esc(i.name)}</td><td class="num">${fmt.num(i.qty)} ${esc(i.unit)}</td><td class="num">${fmt.money(i.cost)}</td><td class="num">${fmt.money(i.qty * i.cost)}</td></tr>`).join(''))}
      <div class="right" style="margin-top:10px"><b>Total: ${fmt.money(g.total)}</b></div>` });
  $('[data-pdf]', m.foot).onclick = () => openDoc(`/receipts/${id}/pdf`);
}

async function viewPo(id, table) {
  let po;
  try { po = await api.get('/purchases/' + id); } catch (e) { return fail(e); }
  const open = ['draft', 'ordered', 'partial'].includes(po.status);
  const m = modal({ title: `Purchase order ${po.number}`, size: 'mid', footer: '',
    body: `<dl class="kv"><dt>Status</dt><dd><span class="badge ${po.status}">${po.status}</span>${po.short_closed ? ' <span class="muted small">closed short</span>' : ''}</dd><dt>Supplier</dt><dd>${esc(po.supplier_name)}</dd>
      <dt>Created</dt><dd>${esc(po.created_at)}</dd><dt>Expected</dt><dd>${esc(po.expected_date || '—')}</dd>${po.notes ? `<dt>Notes</dt><dd>${esc(po.notes)}</dd>` : ''}</dl>
      ${lineTable([{ l: 'Product' }, { l: 'Ordered', num: 1 }, { l: 'Received', num: 1 }, { l: 'Outstanding', num: 1 }, { l: 'Unit cost', num: 1 }, { l: 'Line total', num: 1 }],
        po.items.map((i) => `<tr><td>${esc(i.sku)} — ${esc(i.name)}</td><td class="num">${fmt.num(i.qty)}</td><td class="num">${fmt.num(i.received_qty)}</td><td class="num">${fmt.num(Math.max(i.qty - i.received_qty, 0))}</td><td class="num">${fmt.money(i.cost)}</td><td class="num">${fmt.money(i.qty * i.cost)}</td></tr>`).join(''))}
      <div class="right" style="margin:10px 0"><b>Order total: ${fmt.money(po.total)}</b></div>
      ${po.drafts && po.drafts.length ? `<h3>Draft receipts</h3>${po.drafts.map((r) => `<div class="list-row"><span><span class="badge draft">draft</span> <a href="#" data-draft="${r.id}">${esc(r.number)}</a> <span class="muted small">${esc(fmt.dt(r.received_at))} · not yet received</span></span><b>${fmt.money(r.total)}</b></div>`).join('')}` : ''}
      <h3>Goods received</h3>${po.receipts.length ? po.receipts.map((r) => `<div class="list-row"><span><a href="#" data-grn="${r.id}">${esc(r.number)}</a> <span class="muted small">${esc(fmt.dt(r.received_at))}${r.supplier_ref ? ' · ' + esc(r.supplier_ref) : ''}</span></span><b>${fmt.money(r.total)}</b></div>`).join('') : '<p class="muted">Nothing received yet.</p>'}` });
  m.foot.innerHTML = `<button class="btn" data-pdf>PO PDF</button>${open && has('purchases.receive') ? '<button class="btn primary" data-rec>Receive stock</button>' : ''}${po.status === 'partial' && has('purchases.manage') ? '<button class="btn danger" data-short>Close short</button>' : ''}`;
  const on = (s, fn) => { const b = $(s, m.foot); if (b) b.onclick = fn; };
  on('[data-pdf]', () => openDoc(`/purchases/${id}/pdf`));
  on('[data-rec]', () => { m.close(); receiveModal({ po, onDone: () => table && table.reload() }); });
  on('[data-short]', async () => {
    if (!(await confirmDialog({ title: 'Close short', message: `Stop waiting for the balance of ${po.number}? The outstanding quantities will not be received.`, confirmLabel: 'Close short', danger: true }))) return;
    try { await api.post(`/purchases/${id}/close`); toast('Purchase order closed', 'ok'); m.close(); if (table) table.reload(); } catch (e) { fail(e); }
  });
  m.body.addEventListener('click', (e) => { const a = e.target.closest('[data-grn]'); if (a) { e.preventDefault(); viewReceipt(a.dataset.grn); } });
  m.body.addEventListener('click', (e) => { const a = e.target.closest('[data-draft]'); if (a) { e.preventDefault(); m.close(); continueDraft(a.dataset.draft, () => table && table.reload()); } });
}

PAGES.purchases = {
  title: 'Purchase Orders', icon: '⇩', perm: 'purchases.view', group: 'Inventory',
  render(view) {
    const el = section(view, `<div class="card-head"><h2>Purchase orders</h2><div style="display:flex;gap:8px;flex-wrap:wrap">${has('purchases.manage') ? '<button class="btn" id="low">Order low-stock items</button><button class="btn primary" id="add">+ New purchase order</button>' : ''}</div></div><div id="t"></div>`);
    const t = new DataTable($('#t', el), {
      dataset: 'purchases', searchPlaceholder: 'Search PO number, supplier, notes…',
      filters: [{ param: 'status', label: 'Status', options: STATUS.po }, supFilter(), ...dateFilters()],
      cell: {
        number: (v) => `<b>${esc(v)}</b>`,
        status: (v, r) => `<span class="badge ${v}">${v}</span>${r.short_closed ? ' <span class="muted small">short</span>' : ''}`,
        expected_date: (v, r) => (v ? `<span style="${v < new Date().toISOString().slice(0, 10) && ['ordered', 'partial'].includes(r.status) ? 'color:var(--bad);font-weight:600' : ''}">${esc(v)}</span>` : '<span class="muted">—</span>'),
      },
      actions: (r) => btn('view', 'View') + (has('purchases.receive') && ['draft', 'ordered', 'partial'].includes(r.status) ? btn('receive', 'Receive') : '') + (has('purchases.manage') && ['draft', 'ordered'].includes(r.status) ? btn('edit', 'Edit') + btn('cancel', 'Cancel', 'danger') : '') + btn('pdf', 'PDF'),
      onAction: async (act, r) => {
        if (act === 'pdf') return openDoc(`/purchases/${r.id}/pdf`);
        if (act === 'view') return viewPo(r.id, t);
        if (act === 'edit') return poForm(r.id, t).catch(fail);
        if (act === 'receive') return api.get('/purchases/' + r.id).then((po) => receiveModal({ po, onDone: () => t.reload() })).catch(fail);
        if (act === 'cancel' && await confirmDialog({ title: 'Cancel purchase order', message: `Cancel ${r.number}?`, confirmLabel: 'Cancel order', danger: true })) { await api.post(`/purchases/${r.id}/cancel`).catch(fail); t.reload(); }
      },
    });
    if ($('#add', el)) { $('#add', el).onclick = () => poForm(null, t).catch(fail); $('#low', el).onclick = () => orderLowStock(t); }
  },
};

PAGES.receiving = {
  title: 'Goods Receiving', icon: '⤓', perm: 'purchases.view', group: 'Inventory',
  render(view) {
    const canReceive = has('purchases.receive');
    const el = section(view, `<div class="card-head"><div><h2>Goods received notes</h2><div class="muted small">Drafts hold a receipt for later: stock only changes when a draft is received.</div></div>${canReceive ? '<button class="btn primary" id="add">+ Receive stock</button>' : ''}</div><div id="t"></div>`);
    const t = new DataTable($('#t', el), {
      dataset: 'receipts', searchPlaceholder: 'Search GRN, supplier, PO, supplier ref…',
      filters: [supFilter(), { param: 'status', label: 'Status', options: [{ value: 'posted', label: 'Received' }, { value: 'draft', label: 'Draft' }] },
        { param: 'source', label: 'Source', options: [{ value: 'po', label: 'Against a PO' }, { value: 'direct', label: 'Direct receipt' }] }, ...dateFilters()],
      cell: {
        number: (v, r) => `<b>${esc(v)}</b>`, po_number: (v) => (v ? esc(v) : '<span class="muted">direct</span>'),
        status: (v) => `<span class="badge ${v === 'draft' ? 'draft' : 'received'}">${v === 'draft' ? 'draft' : 'received'}</span>`,
      },
      actions: (r) => (r.status === 'draft'
        ? (canReceive ? btn('continue', 'Continue') : '') + btn('pdf', 'PDF')
        : btn('view', 'View') + btn('pdf', 'GRN PDF')),
      onAction: (act, r) => {
        if (act === 'view') return viewReceipt(r.id);
        if (act === 'continue') return continueDraft(r.id, () => t.reload());
        return openDoc(`/receipts/${r.id}/pdf`);
      },
    });
    if ($('#add', el)) $('#add', el).onclick = () => receiveModal({ onDone: () => t.reload() }).catch(fail);
  },
};

/* ---------- Stock movements ---------- */
PAGES.movements = {
  title: 'Stock Movements', icon: '⇅', perm: 'stock.movements', group: 'Inventory',
  render(view) {
    const el = section(view, '<div class="card-head"><h2>Stock movements</h2></div><div id="t"></div>');
    new DataTable($('#t', el), {
      dataset: 'movements', xlsx: true, searchPlaceholder: 'Search product, SKU, reference, user…', filters: [{ param: 'type', label: 'Type', options: STATUS.move }, ...dateFilters()],
      cell: { qty: (v) => `<b style="color:var(--${v < 0 ? 'bad' : 'ok'})">${v > 0 ? '+' : ''}${fmt.num(v)}</b>` },
    });
  },
};

/* ---------- Sales ---------- */
PAGES.sales = {
  title: 'Sales', icon: '☷', perm: 'sales.view', group: 'Sales',
  render(view) {
    const el = section(view, '<div class="card-head"><h2>Sales history</h2><a class="btn primary" href="#/pos">Open POS</a></div><div id="t"></div>');
    const t = new DataTable($('#t', el), {
      dataset: 'sales', xlsx: true, searchPlaceholder: 'Search sale #, customer, cashier, invoice…',
      filters: [{ param: 'status', label: 'Status', options: STATUS.sale }, { param: 'method', label: 'Payment', options: STATUS.method }, ...dateFilters()],
      cell: { number: (v) => `<b>${esc(v)}</b>` },
      actions: (r) => btn('view', 'View') + btn('receipt', '🖨 Receipt') + (r.status === 'completed' && (r.invoice || has('sales.invoice')) ? btn('invoice', r.invoice ? '🖨 Invoice' : 'Invoice') : ''),
      onAction: (act, r) => {
        if (act === 'view') return showSale(r.id, () => t.reload());
        if (act === 'receipt') return openDoc(`/sales/${r.id}/receipt.html?print=1&copy=1`);
        if (act === 'invoice') return invoiceFlow(r.id).then(() => t.reload());
      },
    });
  },
};

/* ---------- Kitchen: orders move Pending -> Processing -> Ready for Collection -> (Partially) Collected ---------- */
const KITCHEN_COLS = [['pending', 'Pending'], ['processing', 'Processing'], ['paused', 'On Hold'], ['ready', 'Ready for Collection'], ['partial', 'Partially Collected']];
function ageText(from, nowStr) {
  const m = Math.max(0, Math.round((new Date(String(nowStr).replace(' ', 'T')) - new Date(String(from).replace(' ', 'T'))) / 60000));
  return { m, text: m < 1 ? 'just now' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min` };
}
function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)(); const o = ctx.createOscillator(); const g = ctx.createGain();
    o.connect(g); g.connect(ctx.destination); o.frequency.value = 880; g.gain.setValueAtTime(0.08, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35); o.start(); o.stop(ctx.currentTime + 0.36);
  } catch { /* sound is a nicety: browsers may block it until the page is clicked */ }
}

async function collectDialog(order, after) {
  const body = document.createElement('div');
  body.innerHTML = `<p class="muted small" style="margin:0 0 10px">Tick what the customer is taking now. Anything left stays on the order, which is then marked <b>Partially Collected</b>.</p>
    <div class="table-wrap"><table class="dt"><thead><tr><th style="width:36px"></th><th>Item</th><th class="num">Ordered</th><th class="num">Collected</th><th class="num" style="width:110px">Collect now</th></tr></thead><tbody>
    ${order.items.map((i) => { const left = Math.round((i.qty - i.collected_qty) * 1000) / 1000; return `<tr data-id="${i.id}" data-left="${left}" class="${left <= 0 ? 'done' : ''}">
      <td><input type="checkbox" ${left <= 0 ? 'disabled' : ''} aria-label="Collected: ${esc(i.name)}"></td><td>${esc(i.name)}<div class="muted small">${esc(i.sku || '')}</div></td>
      <td class="num">${fmt.num(i.qty)}</td><td class="num">${fmt.num(i.collected_qty)}</td>
      <td class="num"><input type="number" min="0.001" max="${left}" step="any" value="${left}" ${left <= 0 ? 'disabled' : ''} style="width:90px;text-align:right" aria-label="Quantity collected: ${esc(i.name)}"></td></tr>`; }).join('')}
    </tbody></table></div><div class="error hidden" id="cerr" style="margin-top:10px"></div>`;
  const m = modal({ title: `Collect — ${order.number} · ${order.customer}`, size: 'mid', body, footer: '<button class="btn" data-c>Cancel</button><button class="btn" data-all>All remaining (fully collected)</button><button class="btn primary" data-ok>Collect ticked items</button>' });
  const err = (t) => { const e = $('#cerr', body); e.textContent = t || ''; e.classList.toggle('hidden', !t); };
  $('[data-c]', m.foot).onclick = m.close;
  const send = async (payload) => { try { await api.post(`/kitchen/orders/${order.id}/collect`, payload); m.close(); toast(payload.all ? `${order.number} fully collected` : 'Collection recorded', 'ok'); after(); } catch (e) { err(e.message); } };
  $('[data-all]', m.foot).onclick = () => send({ all: true });
  $('[data-ok]', m.foot).onclick = () => {
    const items = $$('tbody tr', body).filter((tr) => $('input[type=checkbox]', tr).checked).map((tr) => ({ id: Number(tr.dataset.id), qty: Number($('input[type=number]', tr).value) }));
    if (!items.length) return err('Tick the items the customer is collecting');
    send({ items });
  };
  // changing a quantity ticks the row
  body.addEventListener('input', (e) => { if (e.target.type === 'number') $('input[type=checkbox]', e.target.closest('tr')).checked = Number(e.target.value) > 0; });
}

const KITCHEN_EVENTS = { pending: 'Pending', processing: 'Processing', paused: 'Put on hold', resumed: 'Resumed', ready: 'Ready for Collection', partial: 'Partially Collected', collected: 'Fully Collected', cancelled: 'Cancelled' };

/** The buttons an order offers to this user, in a card or in the details window. */
function kitchenButtons(o) {
  const canProcess = has('kitchen.process'), canCollect = has('kitchen.collect');
  const acts = [];
  if (o.paused) { if (canProcess) acts.push('<button class="btn primary" data-do="resume">▶ Resume</button>'); return acts.join(''); }
  if (o.status === 'pending' && canProcess) acts.push('<button class="btn primary" data-do="processing">Start processing</button>');
  if (o.status === 'processing' && canProcess) acts.push('<button class="btn primary" data-do="ready">Mark ready for collection</button>');
  if (['pending', 'processing'].includes(o.status) && canProcess) acts.push('<button class="btn" data-do="pause">⏸ Pause</button>');
  if (['ready', 'partial'].includes(o.status) && canCollect) acts.push(`<button class="btn primary" data-do="full">✓ Fully collected</button><button class="btn" data-do="part">${o.status === 'partial' ? 'Collect more…' : 'Partial collection…'}</button>`);
  return acts.join('');
}

/** Run one of those buttons; `after` refreshes whatever showed the order. */
async function kitchenAction(act, o, after) {
  const id = o.id;
  try {
    if (act === 'processing' || act === 'ready') { await api.post(`/kitchen/orders/${id}/status`, { status: act }); toast(act === 'ready' ? `${o.number} is ready for collection` : `${o.number} is being processed`, 'ok'); }
    else if (act === 'resume') { await api.post(`/kitchen/orders/${id}/resume`); toast(`${o.number} resumed`, 'ok'); }
    else if (act === 'pause') {
      return formModal({
        title: `Pause ${o.number}`, submitLabel: 'Put on hold',
        fields: [{ name: 'reason', label: 'Reason for holding the order', type: 'textarea', rows: 3, required: true, full: true, help: 'Shown on the order to the kitchen and the cashier.' }],
        onSubmit: async (v) => { await api.post(`/kitchen/orders/${id}/pause`, v); toast(`${o.number} is on hold`, 'ok'); after(); },
      });
    } else if (act === 'full') {
      if (!(await confirmDialog({ title: 'Fully collected', message: `Mark ${o.number} as fully collected? The customer has taken everything${o.status === 'partial' ? ' that was still outstanding' : ''}.`, confirmLabel: 'Fully collected' }))) return;
      await api.post(`/kitchen/orders/${id}/collect`, { all: true }); toast(`${o.number} fully collected`, 'ok');
    } else if (act === 'part') return collectDialog(o, after);
  } catch (err) { fail(err); }
  after();
}

/** Everything about one order, with its actions. */
async function orderDetails(id, onChange) {
  let o;
  try { o = await api.get('/kitchen/orders/' + id); } catch (e) { return fail(e); }
  const m = modal({ title: `Order ${o.number}`, size: 'mid', footer: '' });
  const draw = () => {
    m.body.innerHTML = `
      ${o.paused ? `<div class="hold-note"><b>On hold</b> — ${esc(o.pause_reason)}<div class="small">by ${esc(o.paused_by_name || '—')} · ${esc(fmt.dt(o.paused_at))}</div></div>` : ''}
      <dl class="kv">
        <dt>Status</dt><dd><span class="badge ${o.paused ? 'paused' : o.status}">${esc(o.label)}</span></dd>
        <dt>Order placed</dt><dd>${esc(fmt.dt(o.created_at))}</dd>${o.work_area ? `<dt>Area</dt><dd><b>${esc(o.work_area)}</b></dd>` : ''}<dt>Sale</dt><dd>${esc(o.sale_number)}</dd><dt>Cashier</dt><dd>${esc(o.cashier)}</dd>
        <dt>Customer</dt><dd>${esc(o.customer)}${o.customer_phone ? ` <span class="muted small">${esc(o.customer_phone)}</span>` : ''}</dd>
        <dt>Paid by</dt><dd>${esc(String(o.methods || '').split(',').filter(Boolean).map((x) => methodOf(x).label).join(', ') || '—')}</dd>
        ${o.processing_by_name ? `<dt>Processing</dt><dd>${esc(o.processing_by_name)} · ${esc(fmt.dt(o.processing_at))}</dd>` : ''}
        ${o.ready_by_name ? `<dt>Ready</dt><dd>${esc(o.ready_by_name)} · ${esc(fmt.dt(o.ready_at))}</dd>` : ''}
        ${o.collected_by_name ? `<dt>Collected</dt><dd>${esc(o.collected_by_name)} · ${esc(fmt.dt(o.collected_at))}</dd>` : ''}
      </dl>
      <div class="table-wrap" style="margin:12px 0"><table class="dt"><thead><tr><th>Item</th><th class="num">Ordered</th><th class="num">Collected</th><th class="num">To go</th><th class="num">Price</th><th class="num">Total</th></tr></thead><tbody>
        ${o.items.map((i) => `<tr><td>${esc(i.name)}<div class="muted small">${esc(i.sku || '')}</div></td><td class="num">${fmt.num(i.qty)}</td><td class="num">${fmt.num(i.collected_qty)}</td><td class="num"><b>${fmt.num(Math.max(i.qty - i.collected_qty, 0))}</b></td><td class="num">${fmt.money(i.price)}</td><td class="num">${fmt.money(i.total)}</td></tr>`).join('')}
        <tr><td colspan="5" class="num"><b>Order total</b></td><td class="num"><b>${fmt.money(o.sale_total)}</b></td></tr></tbody></table></div>
      <h3>History</h3>${o.events.map((e) => `<div class="list-row"><span><b>${esc(KITCHEN_EVENTS[e.status] || e.status)}</b>${e.note ? ` <span class="muted small">${esc(e.note)}</span>` : ''}</span><span class="muted small">${esc(fmt.dt(e.at))}${e.by ? ' · ' + esc(e.by) : ''}</span></div>`).join('')}`;
    m.foot.innerHTML = kitchenButtons(o) + '<button class="btn" data-close-details>Close</button>';
  };
  const reload = async () => {
    if (onChange) onChange();
    if (!m.el.isConnected) return;
    try { o = await api.get('/kitchen/orders/' + id); draw(); } catch (e) { fail(e); }
  };
  m.foot.addEventListener('click', (e) => {
    if (e.target.closest('[data-close-details]')) return m.close();
    const b = e.target.closest('[data-do]'); if (b) kitchenAction(b.dataset.do, o, reload);
  });
  draw();
}

PAGES.kitchen = {
  title: 'Kitchen', icon: '♨', perm: 'kitchen.view', group: 'Sales',
  async render(view) {
    const canProcess = has('kitchen.process');
    const el = section(view, `<div class="card-head"><div><h2>Kitchen orders</h2><div class="muted small" id="ksub">Updates every few seconds.</div></div>
      <span class="seg" role="group" aria-label="View"><button class="btn on" data-v="board">Board</button><button class="btn" data-v="list">All orders</button></span></div><div id="kbody"></div>`);
    const body = $('#kbody', el);
    let mode = 'board', seen = null, timer = null, data = null, busy = false;

    const cardHtml = (o, now) => {
      const age = ageText(o.created_at, now);
      const lines = o.items.map((i) => { const left = i.qty - i.collected_qty; return `<li class="${left <= 0.0005 ? 'got' : ''}"><b>${fmt.num(i.qty)} ×</b> ${esc(i.name)}${i.collected_qty > 0 ? ` <span class="muted small">(${fmt.num(i.collected_qty)} collected${left > 0.0005 ? `, ${fmt.num(left)} to go` : ''})</span>` : ''}</li>`; }).join('');
      const acts = kitchenButtons(o);
      return `<div class="korder ${o.paused ? 'paused' : o.status}${seen && !seen.has(o.id) ? ' fresh' : ''}" data-id="${o.id}" tabindex="0" role="button" aria-label="Order ${esc(o.number)}: show details">
        <div class="kh"><b>${esc(o.number)}</b><span class="age ${age.m > 20 ? 'bad' : age.m > 10 ? 'warn' : ''}">${age.text}</span></div>
        ${o.work_area ? `<div class="karea">${esc(o.work_area)}</div>` : ''}
        <div class="muted small">Sale ${esc(o.sale_number)} · ${esc(o.customer)} · ${esc(o.cashier)}${o.processing_by_name ? ` · cooking: ${esc(o.processing_by_name)}` : ''}</div>
        ${o.paused ? `<div class="hold-note small"><b>On hold:</b> ${esc(o.pause_reason)}</div>` : ''}<ul class="kitems">${lines}</ul>${acts ? `<div class="kacts">${acts}</div>` : ''}</div>`;
    };

    const draw = () => {
      if (!data) return;
      body.innerHTML = `<div class="kboard">${KITCHEN_COLS.map(([st, label]) => {
        const rows = data.open.filter((o) => (o.paused ? 'paused' : o.status) === st);
        return `<section class="kcol ${st}"><h3>${label} <span class="badge">${rows.length}</span></h3>${rows.map((o) => cardHtml(o, data.now)).join('') || '<div class="muted small kempty">None</div>'}</section>`;
      }).join('')}</div>
      <details class="kdone"><summary>Fully collected today (${data.done.length})</summary>${data.done.map((o) => `<div class="list-row"><span><b>${esc(o.number)}</b>${o.work_area ? ` <b>${esc(o.work_area)}</b>` : ''} <span class="muted small">${esc(o.customer)} · ${o.items.map((i) => `${fmt.num(i.qty)} × ${esc(i.name)}`).join(', ')}</span></span><span class="muted small">${esc(fmt.dt(o.collected_at))}</span></div>`).join('') || '<div class="muted small">Nothing yet.</div>'}</details>`;
      $('#ksub', el).textContent = `${data.open.length} open order${data.open.length === 1 ? '' : 's'} · updates every few seconds`;
    };

    const load = async (quiet) => {
      if (mode !== 'board' || busy) return;
      try {
        const d = await api.get('/kitchen/orders');
        const fresh = seen && d.open.some((o) => o.status === 'pending' && !seen.has(o.id));
        data = d; draw();
        seen = new Set(d.open.map((o) => o.id));
        if (fresh && canProcess) beep();
      } catch (e) { if (!quiet) fail(e); }
    };

    const openCard = async (card, target) => {
      const id = Number(card.dataset.id); const o = data.open.find((x) => x.id === id);
      const btnEl = target.closest('[data-do]');
      if (!btnEl) return orderDetails(id, () => load(true));   // a click anywhere else on the order opens its details
      busy = true;
      try { await kitchenAction(btnEl.dataset.do, o, () => { busy = false; load(); }); } finally { busy = false; }
    };
    body.addEventListener('click', (e) => { const card = e.target.closest('.korder'); if (card) openCard(card, e.target); });
    body.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('korder')) { e.preventDefault(); openCard(e.target, e.target); } });

    const showList = () => {
      body.innerHTML = '<div id="kt"></div>';
      new DataTable($('#kt', body), {
        dataset: 'kitchen_orders', searchPlaceholder: 'Search order #, sale #, area, customer, staff…',
        filters: [{ param: 'work_area', label: 'Area', options: WORK_AREA_OPTIONS }, { param: 'status', label: 'Status', options: [['pending', 'Pending'], ['processing', 'Processing'], ['paused', 'On Hold'], ['ready', 'Ready for Collection'], ['partial', 'Partially Collected'], ['collected', 'Fully Collected'], ['cancelled', 'Cancelled']].map(([value, label]) => ({ value, label })) }, ...dateFilters()],
        cell: { number: (v) => `<b>${esc(v)}</b>` }, actions: () => btn('view', 'Details'), onAction: (a, r, t) => orderDetails(r.id, () => t.reload()),
      });
    };
    $$('[data-v]', el).forEach((b) => b.addEventListener('click', () => {
      mode = b.dataset.v; $$('[data-v]', el).forEach((x) => x.classList.toggle('on', x === b));
      if (mode === 'board') { busy = false; load(); } else showList();
    }));

    await load();
    timer = setInterval(() => { if (!el.isConnected) { clearInterval(timer); return; } load(true); }, 5000);
  },
};

/* ---------- Voided sales: every cancelled sale with its session, cashier, reason and who voided it ---------- */
PAGES.voided = {
  title: 'Voided Sales', icon: '⊘', perm: 'sales.view', group: 'Sales',
  async render(view) {
    const el = section(view, '<div class="card-head"><div><h2>Voided sales</h2><div class="muted small">Sales that were cancelled, with the POS session they were made in, the cashier, the reason and who voided them. Stock for a voided sale was returned and any prepaid payment refunded.</div></div></div><div id="t"></div>');
    const seeAll = has('sales.view_all');
    const filters = [...(seeAll ? [{ param: 'user_id', label: 'Cashier', load: async () => opts(await lookup('users')) }] : []), ...dateFilters()];
    const t = new DataTable($('#t', el), {
      dataset: 'voided_sales', xlsx: true, searchPlaceholder: 'Search sale #, session, cashier, customer, reason…', filters,
      cell: {
        number: (v) => `<b class="nowrap">${esc(v)}</b>`,
        created_at: (v) => `<span class="nowrap">${esc(fmt.dt(v))}</span>`, voided_at: (v) => `<span class="nowrap">${esc(fmt.dt(v))}</span>`,
        session_id: (v, r) => (v ? `#${v}${r.z_number ? ` <span class="muted small">${esc(r.z_number)}</span>` : ' <span class="muted small">open</span>'}` : '<span class="muted">—</span>'),
        void_reason: (v) => `<span class="reason">${esc(v || '—')}</span>`,
      },
      actions: () => btn('view', 'Details') + btn('receipt', '🖨 Receipt'),
      onAction: (act, r) => (act === 'view' ? showSale(r.id) : openDoc(`/sales/${r.id}/receipt.html?print=1&copy=1`)),
    });
  },
};

/* ---------- Reports ---------- */
const REPORT_INFO = {
  kitchen_orders: { desc: 'Kitchen orders with who processed, readied and handed each one over, and when.', f: ['from', 'to'] },
  voided_sales: { desc: 'Voided sales with session, cashier, reason and who voided them.', f: ['from', 'to'] },
  stock_valuation: { desc: 'Stock on hand valued at cost and retail, per product.', f: ['category_id', 'supplier_id'] },
  low_stock: { desc: 'Products at or below reorder level with suggested order quantities.', f: ['category_id', 'supplier_id'] },
  products: { desc: 'Full product catalogue with prices, VAT and stock status.', f: ['category_id', 'supplier_id', 'status'] },
  movements: { desc: 'Every stock increase and decrease with who did it and why.', f: ['from', 'to', 'type'] },
  sales: { desc: 'All sales with discounts, VAT and totals.', f: ['from', 'to', 'status', 'method'] },
  sales_by_product: { desc: 'Quantity, revenue and profit per product.', f: ['from', 'to', 'category_id'] },
  payments: { desc: 'Cash up: payments by method (USD, ZAR, EcoCash, OneMoney, InnBucks).', f: ['from', 'to', 'method'] },
  purchases: { desc: 'Purchase orders by supplier and status.', f: ['from', 'to', 'status', 'supplier_id'] },
  receipts: { desc: 'Goods received notes: what arrived, from whom, against which order, and its value.', f: ['from', 'to', 'supplier_id'] },
  customers: { desc: 'Customer list with order count, lifetime spend and prepaid balance.', f: [] },
  prepaid_accounts: { desc: 'Prepaid accounts: amount topped up, spent and the balance each customer holds.', f: [] },
  prepaid_transactions: { desc: 'The prepaid ledger: top-ups, payments, refunds and manual adjustments.', f: ['from', 'to'] },
  suppliers: { desc: 'Supplier list with products supplied and purchase totals.', f: [] },
  categories: { desc: 'Product categories and product counts.', f: [] },
  users: { desc: 'System users and roles.', f: [] },
  sessions: { desc: 'POS sessions with takings and cash variances (open the Z Reports page for individual Z reports).', f: ['from', 'to'] },
};
PAGES.reports = {
  title: 'Reports', icon: '▥', perm: 'reports.view', group: 'Sales',
  async render(view) {
    const [list, cats, sups] = await Promise.all([api.get('/reports'), lookup('categories'), lookup('suppliers')]);
    const sel = (name, label, options) => `<label>${label}<select data-f="${name}"><option value="">All</option>${options.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}</select></label>`;
    const ctl = {
      from: () => '<label>From<input type="date" data-f="from"></label>', to: () => '<label>To<input type="date" data-f="to"></label>',
      category_id: () => sel('category_id', 'Category', opts(cats)), supplier_id: () => sel('supplier_id', 'Supplier', opts(sups)),
      status: () => sel('status', 'Status', STATUS.product), type: () => sel('type', 'Type', STATUS.move), method: () => sel('method', 'Payment', STATUS.method),
    };
    view.innerHTML = '<div class="report-grid">' + list.filter((r) => REPORT_INFO[r.key]).map((r) => {
      const info = REPORT_INFO[r.key];
      const f = info.f.map((k) => (k === 'status' && r.key === 'sales' ? sel('status', 'Status', STATUS.sale) : k === 'status' && r.key === 'purchases' ? sel('status', 'Status', STATUS.po) : ctl[k]())).join('');
      return `<div class="card report-card" data-r="${r.key}"><h2>${esc(r.title)}</h2><p>${esc(info.desc)}</p>${f ? `<div class="row">${f}</div>` : ''}
        <div class="row"><button class="btn primary" data-pdf>⬇ PDF</button><button class="btn primary" data-xlsx>⬇ Excel (.xlsx)</button><button class="btn" data-view>View table</button></div></div>`;
    }).join('') + '</div>';
    const params = (card) => Object.fromEntries($$('[data-f]', card).filter((i) => i.value).map((i) => [i.dataset.f, i.value]));
    view.addEventListener('click', (e) => {
      const card = e.target.closest('.report-card');
      if (!card) return;
      const key = card.dataset.r;
      if (e.target.closest('[data-pdf]')) window.open(`/api/data/${key}/pdf?${new URLSearchParams(params(card))}`, '_blank');
      if (e.target.closest('[data-xlsx]')) window.location.href = `/api/data/${key}/xlsx?${new URLSearchParams(params(card))}`;   // downloads as an attachment
      if (e.target.closest('[data-view]')) {
        const m = modal({ title: list.find((r) => r.key === key).title, size: 'wide', body: '<div id="h"></div>', footer: false });
        new DataTable($('#h', m.body), { dataset: key, params: params(card) });
      }
    });
  },
};

/* ---------- Verify receipt: look a receipt up by the code printed on it (works offline, unlike scanning the QR) ---------- */
PAGES.verify = {
  title: 'Verify Receipt', icon: '✓', perm: 'receipts.verify', group: 'Sales',
  render(view) {
    const el = section(view, `<div class="card-head"><div><h2>Verify a receipt</h2><div class="muted small">Type the code printed at the bottom of the receipt (like <b>3UGK-G3QD-EKJ5</b>). A match proves the receipt was issued by this system and shows its full details, including whether it was voided and which customer account paid.</div></div></div>
      <form id="vf" style="display:flex;gap:8px;max-width:520px;margin-top:6px"><input id="vc" placeholder="XXXX-XXXX-XXXX" maxlength="20" autocomplete="off" spellcheck="false" autocapitalize="characters" style="font-family:ui-monospace,monospace;text-transform:uppercase;letter-spacing:1px" aria-label="Receipt code"><button class="btn primary" type="submit">Search</button></form>
      <div id="vr" style="margin-top:16px"></div>`);
    const input = $('#vc', el), out = $('#vr', el);
    input.focus();
    // format as the cashier types: ABCD-EFGH-IJKL
    input.addEventListener('input', () => {
      const t = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
      input.value = t.replace(/(.{4})(?=.)/g, '$1-');
    });
    $('#vf', el).addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = input.value.trim();
      if (!code) return;
      out.innerHTML = '<p class="muted">Searching…</p>';
      try {
        const s = await api.get('/receipt-verification?code=' + encodeURIComponent(code));
        out.innerHTML = `<div class="verify-ok"><b>✓ Genuine receipt</b> — the code matches ${esc(s.number)} issued by this system.</div>${saleDetailHtml(s)}
          <div style="display:flex;gap:8px;margin-top:14px"><button class="btn" data-r>🖨 Print copy</button><button class="btn" data-rp>Receipt PDF (copy)</button></div>`;
        $('[data-r]', out).onclick = () => openDoc(`/sales/${s.id}/receipt.html?print=1&copy=1`);
        $('[data-rp]', out).onclick = () => openDoc(`/sales/${s.id}/receipt.pdf?copy=1`);
      } catch (err) {
        out.innerHTML = `<div class="verify-bad"><b>✗ Not verified</b> — ${esc(err.message)}</div>`;
      }
    });
  },
};

/* ---------- Users ---------- */
PAGES.users = {
  title: 'Users', icon: '⚿', perm: 'users.manage', group: 'Admin',
  render(view) {
    const el = section(view, '<div class="card-head"><h2>Users</h2><button class="btn primary" id="add">+ New user</button></div><div id="t"></div>');
    const open = async (id) => {
      const u = id ? await api.get('/users/' + id).catch(fail) : { role: 'cashier', active: 1 };
      if (!u) return;
      formModal({
        title: id ? 'Edit user' : 'New user', values: u,
        fields: [
          { name: 'username', label: 'Username', required: true, autocomplete: 'off' }, { name: 'full_name', label: 'Full name', required: true },
          { name: 'role', label: 'Role', type: 'select', required: true, options: [{ value: 'cashier', label: 'Cashier (POS only)' }, { value: 'stock_controller', label: 'Stock Controller' }, { value: 'kitchen', label: 'Kitchen Staff' }, { value: 'manager', label: 'Manager' }, { value: 'admin', label: 'Administrator' }] },
          { name: 'password', label: id ? 'New password (leave blank to keep)' : 'Password', type: 'password', required: !id, autocomplete: 'new-password', help: 'At least 8 characters. The user must change it at next sign-in.' },
          { name: 'active', label: 'Active', type: 'checkbox', full: true },
        ],
        onSubmit: async (v) => { if (!v.password) delete v.password; await (id ? api.put('/users/' + id, v) : api.post('/users', v)); toast('User saved', 'ok'); t.reload(); },
      });
    };
    const t = new DataTable($('#t', el), {
      dataset: 'users', searchPlaceholder: 'Search users…', filters: [{ param: 'role', label: 'Role', options: ['admin', 'manager', 'stock_controller', 'kitchen', 'cashier'].map((v) => ({ value: v, label: roleName(v) })) }, { param: 'active', label: 'State', options: STATUS.active }],
      actions: (r) => btn('edit', 'Edit') + (r.role === 'admin' ? '' : btn('perms', 'Permissions')),
      onAction: (a, r) => (a === 'perms' ? userPermissions(r) : open(r.id)),
    });
    $('#add', el).onclick = () => open();
  },
};

/* ---------- Roles & permissions ---------- */
const groupRows = (cat, cell) => {
  let last = '';
  return cat.map((p) => `${p.group !== last ? `<tr><td colspan="4" style="background:var(--soft);font-weight:700">${esc(last = p.group)}</td></tr>` : ''}${cell(p)}`).join('');
};

PAGES.roles = {
  title: 'Roles & Permissions', icon: '⛨', perm: 'permissions.manage', group: 'Admin',
  async render(view) {
    const d = await api.get('/permissions');
    const ROLES = Object.keys(d.roles);
    const roleSets = Object.fromEntries(ROLES.map((r) => [r, new Set(d.roles[r])]));
    const el = section(view, `<div class="card-head"><div><h2>Roles &amp; permissions</h2><div class="muted small">Choose what each role may do. Changes apply to every user in the role on their next request. Individual users can be given extra or fewer permissions from the Users page.</div></div>
      <div style="display:flex;gap:8px"><button class="btn" id="reset">Restore defaults</button><button class="btn primary" id="save">Save changes</button></div></div>
      <div class="table-wrap"><table class="dt"><thead><tr><th>Permission</th><th style="text-align:center;width:110px">Administrator</th>${ROLES.map((r) => `<th style="text-align:center;width:110px">${esc(roleName(r))}</th>`).join('')}</tr></thead>
      <tbody>${groupRows(d.catalogue, (p) => `<tr><td>${esc(p.label)}</td><td style="text-align:center" class="muted">✓</td>
        ${ROLES.map((r) => `<td style="text-align:center">${p.locked ? '<span class="muted small">admin only</span>' : `<input type="checkbox" data-r="${r}" data-p="${p.key}" ${roleSets[r].has(p.key) ? 'checked' : ''} aria-label="${esc(p.label)} for ${r}">`}</td>`).join('')}</tr>`)}</tbody></table></div>`);
    $('#reset', el).onclick = () => {
      $$('input[data-p]', el).forEach((i) => { i.checked = d.defaults[i.dataset.r].includes(i.dataset.p); });
      toast('Defaults restored — click Save to apply');
    };
    $('#save', el).onclick = async () => {
      try {
        for (const r of ROLES) await api.put(`/permissions/roles/${r}`, { permissions: $$(`input[data-r=${r}]:checked`, el).map((i) => i.dataset.p) });
        toast('Permissions saved', 'ok');
      } catch (e) { fail(e); }
    };
  },
};

async function userPermissions(u) {
  let d;
  try { d = await api.get(`/users/${u.id}/permissions`); } catch (e) { return fail(e); }
  const role = new Set(d.role_permissions);
  const body = `<p class="muted" style="margin-top:0"><b>${esc(d.user.full_name)}</b> has the <b>${esc(d.user.role)}</b> role. By default they get that role's permissions; use the choices below to grant or deny individual permissions for this user only.</p>
    <div class="table-wrap"><table class="dt"><thead><tr><th>Permission</th><th style="width:90px">From role</th><th style="width:150px">This user</th></tr></thead><tbody>
    ${groupRows(d.catalogue.filter((p) => !p.locked), (p) => `<tr><td>${esc(p.label)}</td><td>${role.has(p.key) ? '<span class="badge ok">yes</span>' : '<span class="badge inactive">no</span>'}</td>
      <td><select data-p="${p.key}"><option value="">Inherit from role</option><option value="grant"${d.overrides[p.key] === 1 ? ' selected' : ''}>Grant</option><option value="deny"${d.overrides[p.key] === 0 ? ' selected' : ''}>Deny</option></select></td></tr>`)}</tbody></table></div>`;
  const m = modal({ title: `Permissions — ${u.username}`, size: 'mid', body, footer: '<button class="btn" data-c>Cancel</button><button class="btn primary" data-s>Save</button>' });
  $('[data-c]', m.foot).onclick = m.close;
  $('[data-s]', m.foot).onclick = async () => {
    const overrides = Object.fromEntries($$('select[data-p]', m.body).filter((x) => x.value).map((x) => [x.dataset.p, x.value]));
    try { await api.put(`/users/${u.id}/permissions`, { overrides }); toast('Permissions saved', 'ok'); m.close(); } catch (e) { fail(e); }
  };
}

/* ---------- Appearance (inside Settings): theme colours for the whole system ---------- */
function themeCard(el, s) {
  const saved = { brand: s.theme_brand, bg: s.theme_bg, side: s.theme_side };
  const cur = { ...THEME_DEFAULT, ...Object.fromEntries(Object.entries(saved).filter(([, v]) => validHex(v))) };
  const FIELDS = [['brand', 'Main colour', 'Buttons, links, highlights'], ['bg', 'Background', 'Page and card tones'], ['side', 'Sidebar', 'Menu panel']];
  el.innerHTML = `<div class="card-head"><h2>Appearance</h2></div>
    <p class="help" style="margin:4px 0 12px">Pick a ready-made theme or choose your own colours. The theme applies to everyone who signs in. The default is maroon and cream.</p>
    <div class="presets">${THEME_PRESETS.map((p, i) => `<button type="button" class="preset" data-i="${i}" title="${esc(p.name)}"><span class="sw"><i style="background:${p.side}"></i><i style="background:${p.brand}"></i><i style="background:${p.bg}"></i></span>${esc(p.name)}</button>`).join('')}</div>
    <div class="form-grid" style="margin-top:14px">${FIELDS.map(([k, label, help]) => `<label>${label}<span class="colour"><input type="color" data-c="${k}" value="${cur[k]}"><input data-h="${k}" value="${cur[k]}" maxlength="7" spellcheck="false" aria-label="${label} hex"></span><div class="help">${help}</div></label>`).join('')}</div>
    <div style="display:flex;gap:8px;margin-top:14px"><button class="btn primary" id="thSave">Save theme</button><button class="btn" id="thDefault">Maroon &amp; cream (default)</button><button class="btn ghost" id="thUndo">Undo changes</button></div>`;
  const show = () => {
    for (const [k] of FIELDS) { $(`[data-c=${k}]`, el).value = cur[k]; $(`[data-h=${k}]`, el).value = cur[k]; }
    applyTheme(cur);
  };
  el.addEventListener('input', (e) => {
    const c = e.target.dataset.c, h = e.target.dataset.h;
    if (c) { cur[c] = e.target.value; $(`[data-h=${c}]`, el).value = e.target.value; applyTheme(cur); }
    else if (h && validHex(e.target.value)) { cur[h] = e.target.value.toLowerCase(); $(`[data-c=${h}]`, el).value = cur[h]; applyTheme(cur); }
  });
  el.addEventListener('click', async (e) => {
    const pr = e.target.closest('.preset');
    if (pr) { const p = THEME_PRESETS[Number(pr.dataset.i)]; Object.assign(cur, { brand: p.brand, bg: p.bg, side: p.side }); show(); }
    else if (e.target.closest('#thDefault')) { Object.assign(cur, THEME_DEFAULT); show(); }
    else if (e.target.closest('#thUndo')) { Object.assign(cur, { ...THEME_DEFAULT, ...Object.fromEntries(Object.entries(saved).filter(([, v]) => validHex(v))) }); show(); }
    else if (e.target.closest('#thSave')) {
      try {
        const r = await api.put('/settings', { theme_brand: cur.brand, theme_bg: cur.bg, theme_side: cur.side });
        Object.assign(saved, { brand: r.theme_brand, bg: r.theme_bg, side: r.theme_side }); session.settings = r;
        themeSave({ brand: r.theme_brand, bg: r.theme_bg, side: r.theme_side }); toast('Theme saved', 'ok');
      } catch (err) { fail(err); }
    }
  });
}

/* ---------- Currencies (inside Settings): USD is the base; the administrator sets every other currency's rate ---------- */
async function currencyCard(el) {
  const draw = async () => {
    try { await loadCurrencies(); } catch (e) { return fail(e); }
    el.innerHTML = `<div class="card-head"><h2>Currencies &amp; exchange rates</h2><button class="btn primary small" id="addCur">+ Add currency</button></div>
      <p class="help" style="margin:4px 0 12px">Rates are <b>units of the currency per 1 USD</b>. Each sale records the rates in force when it was made, so changing a rate never alters past sales or reports. Every switched-on currency is offered as a cash payment method and in opening / closing cash counts.</p>
      <div class="table-wrap"><table class="dt"><thead><tr><th>Code</th><th>Name</th><th>Symbol</th><th class="num">1 USD =</th><th>Status</th><th>Updated</th><th></th></tr></thead><tbody>
      ${session.currencies.map((c) => `<tr data-code="${esc(c.code)}"><td><b>${esc(c.code)}</b></td><td>${esc(c.name)}</td><td>${esc(c.symbol)}</td>
        <td class="num">${c.code === 'USD' ? '1 <span class="muted small">(base)</span>' : `<input type="number" data-rate step="any" min="0.000001" value="${c.rate}" style="width:120px;text-align:right" aria-label="${esc(c.code)} rate"> ${esc(c.code)}`}</td>
        <td>${c.code === 'USD' ? '<span class="badge active">Always on</span>' : `<label class="check"><input type="checkbox" data-active ${c.active ? 'checked' : ''}> ${c.active ? 'On' : 'Off'}</label>`}</td>
        <td class="muted small">${esc(fmt.dt(c.updated_at))}</td>
        <td class="num">${c.code === 'USD' ? '' : '<button class="btn small primary" data-save>Save rate</button> <button class="btn small ghost" data-edit>Edit</button> <button class="btn small ghost danger" data-del>Delete</button>'}</td></tr>`).join('')}
      </tbody></table></div>`;
  };
  const edit = (c) => {
    const creating = !c;
    formModal({
      title: creating ? 'Add currency' : `Edit ${c.code}`, values: c || { rate: '', symbol: '' },
      fields: [
        ...(creating ? [{ name: 'code', label: 'Code (3 letters, e.g. BWP)', required: true }] : []),
        { name: 'name', label: 'Name', required: true }, { name: 'symbol', label: 'Symbol (e.g. P)', help: 'Shown on receipts and in the POS. Defaults to the code.' },
        { name: 'rate', label: 'Units per 1 USD', type: 'number', step: 'any', min: 0.000001, required: true, help: 'How much of this currency equals 1 US dollar.' },
      ],
      onSubmit: async (v) => { await (creating ? api.post('/currencies', v) : api.put('/currencies/' + c.code, v)); toast(creating ? 'Currency added' : 'Currency updated', 'ok'); await draw(); },
    });
  };
  el.addEventListener('click', async (e) => {
    if (e.target.closest('#addCur')) return edit(null);
    const tr = e.target.closest('tr[data-code]'); if (!tr) return;
    const code = tr.dataset.code, c = curOf(code);
    try {
      if (e.target.closest('[data-save]')) { await api.put('/currencies/' + code, { rate: $('[data-rate]', tr).value }); toast(`${code} rate saved`, 'ok'); await draw(); }
      else if (e.target.closest('[data-edit]')) edit(c);
      else if (e.target.closest('[data-del]')) {
        if (await confirmDialog({ title: `Delete ${code}?`, message: `Delete ${c.name}? This only works if it has never been used; otherwise switch it off instead.`, confirmLabel: 'Delete', danger: true })) { await api.del('/currencies/' + code); toast(`${code} deleted`, 'ok'); await draw(); }
      }
    } catch (err) { fail(err); }
  });
  el.addEventListener('change', async (e) => {
    const cb = e.target.closest('[data-active]'); if (!cb) return;
    const code = cb.closest('tr').dataset.code;
    try { await api.put('/currencies/' + code, { active: cb.checked ? 1 : 0 }); toast(`${code} switched ${cb.checked ? 'on' : 'off'}`, 'ok'); } catch (err) { fail(err); }
    await draw();
  });
  await draw();
}

/* ---------- Settings ---------- */
PAGES.settings = {
  title: 'Settings', icon: '⚙', perm: 'settings.manage', group: 'Admin',
  async render(view) {
    const s = await api.get('/settings');
    const f = (name, label, type = 'text', extra = '') => `<label>${label}<input name="${name}" type="${type}" value="${esc(s[name])}" ${extra}></label>`;
    view.innerHTML = `<form class="grid halves" id="sf">
      <div class="card"><h2>Business details</h2><div class="form-grid" style="margin-top:12px">
        <div class="full">${f('business_name', 'Business name', 'text', 'required')}</div><div class="full">${f('business_address', 'Address')}</div>
        ${f('business_phone', 'Phone')}${f('business_email', 'Email')}
        ${f('business_tin', 'TIN (ZIMRA Tax Identification No.)')}${f('business_vat', 'VAT registration number')}
        <div class="full">${f('receipt_footer', 'Receipt footer message')}</div>
        <div class="full">${f('public_url', 'Public web address (for the receipt QR code)', 'url', 'placeholder="e.g. https://pos.example.com — leave blank to use this address"')}<div class="help">The QR code on every receipt opens a verification page at this address. Customers scan it with their phone, so it must be reachable from outside your shop network (a server on a private address like 192.168.x.x only works on that network). The printed code can also be checked by the business.</div></div></div></div>
      <div class="card"><h2>Currency, tax &amp; controls</h2><div class="form-grid" style="margin-top:12px">
        ${f('vat_rate', 'Default VAT rate %', 'number', 'step="0.01" min="0" max="100"')}
        ${f('max_cashier_discount_pct', 'Max discount % (users without the unlimited-discount permission)', 'number', 'step="0.01" min="0" max="100"')}
        <label class="check" style="align-self:end"><input type="checkbox" name="allow_negative_stock" ${s.allow_negative_stock === '1' ? 'checked' : ''}> Allow selling below zero stock</label>
        <label class="check" style="align-self:end"><input type="checkbox" name="kitchen_enabled" ${s.kitchen_enabled === '1' ? 'checked' : ''}> Send every sale to the Kitchen as an order</label>
        <label class="check" style="align-self:end"><input type="checkbox" name="receipt_change_usd_zar" ${s.receipt_change_usd_zar !== '0' ? 'checked' : ''}> Show the change in both USD and ZAR on receipts and tax invoices</label>
        ${f('fiscal_device_serial', 'Fiscal device serial no.')}${f('fiscal_day', 'Current fiscal day')}
        <div class="full help">Fiscal fields appear on tax invoices. Exchange rates are managed under Currencies below.</div></div></div>
      <div style="grid-column:1/-1"><button class="btn primary" type="submit">Save settings</button></div></form>
    <div class="card" id="themeCard" style="margin-top:16px"></div>
    <div class="card" id="curCard" style="margin-top:16px"></div>`;
    themeCard($('#themeCard', view), s);
    currencyCard($('#curCard', view));
    $('#sf', view).addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      body.allow_negative_stock = e.target.elements.allow_negative_stock.checked ? '1' : '0';
      body.kitchen_enabled = e.target.elements.kitchen_enabled.checked ? '1' : '0';
      body.receipt_change_usd_zar = e.target.elements.receipt_change_usd_zar.checked ? '1' : '0';
      try { session.settings = await api.put('/settings', body); document.dispatchEvent(new Event('settings-changed')); toast('Settings saved', 'ok'); } catch (err) { fail(err); }
    });
  },
};
