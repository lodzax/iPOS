'use strict';
/* Point of Sale screen. Prices/tax are shown for convenience only; the server recalculates everything. */

PAGES.pos = {
  title: 'Point of Sale', icon: '⌨', perm: 'pos.sell', group: 'Sales',
  async render(view) {
    const sess = await api.get('/session/current');
    return sess ? posScreen(view, sess) : openSessionScreen(view);
  },
};

async function openSessionScreen(view) {
  let lists = [];
  try { lists = await api.get('/session/price-lists'); } catch { /* the session can still be opened on the default prices */ }
  const def = lists.find((l) => l.is_default);
  view.innerHTML = `<form class="card" style="max-width:480px;margin:6vh auto;display:flex;flex-direction:column;gap:14px" autocomplete="off">
    <h2>Open POS session</h2>
    <p class="muted" style="margin:0">Count the cash in your drawer and enter the opening float. A session closes automatically after 24 hours, and a Z end-of-day report is generated whenever it closes.</p>
    <div class="form-grid">${curActive().map((c) => `<label>Opening float (${esc(c.code)})<input data-cur="${esc(c.code)}" type="number" min="0" step="0.01" value="0"></label>`).join('')}</div>
    ${lists.length > 1 ? `<label>Price list<select name="price_list_id">${lists.map((l) => `<option value="${l.id}" ${l.is_default ? 'selected' : ''}>${esc(l.name)}${l.is_default ? ' (default)' : ''}</option>`).join('')}</select></label>
    <div id="approval" class="approval hidden"><b>Manager approval needed</b><div class="muted small">Prices from this list apply to every sale in this session. A manager or administrator must approve it with their own username and password.</div>
      <div class="form-grid" style="margin-top:8px"><label>Approver username<input name="approver_username" autocomplete="off" spellcheck="false"></label>
      <label>Approver password<input name="approver_password" type="password" autocomplete="new-password"></label></div></div>` : ''}
    <div class="error hidden"></div><button class="btn primary lg" type="submit">Open session &amp; start selling</button></form>`;
  const f = $('form', view);
  const approval = $('#approval', view);
  const sel = f.elements.price_list_id;
  const needsApproval = () => !!(sel && def && Number(sel.value) !== def.id);
  if (sel) sel.addEventListener('change', () => { approval.classList.toggle('hidden', !needsApproval()); if (needsApproval()) f.elements.approver_username.focus(); });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { float: Object.fromEntries($$('[data-cur]', f).map((i) => [i.dataset.cur, i.value])) };
    if (needsApproval()) {
      if (!f.elements.approver_username.value.trim() || !f.elements.approver_password.value) { const b = $('.error', f); b.textContent = 'Enter the approving manager’s username and password'; b.classList.remove('hidden'); return; }
      Object.assign(body, { price_list_id: Number(sel.value), approver_username: f.elements.approver_username.value, approver_password: f.elements.approver_password.value });
    }
    try { await api.post('/session/open', body); route(); } catch (err) { const b = $('.error', f); b.textContent = err.message; b.classList.remove('hidden'); if (f.elements.approver_password) f.elements.approver_password.value = ''; }
  });
}

async function posScreen(view, sess) {
    const S = {
      cart: [], customer: null, discMode: 'amt', discVal: 0, q: '', cat: '', page: 1, pages: 1, total: 0,
    };
    const LIMIT = 40;
    const HELD_KEY = 'pos_held_' + session.user.id;
    const cats = await lookup('categories', true);

    view.innerHTML = `<div class="sess-bar"><span><b>Session #${sess.id}</b> · opened ${esc(fmt.dt(sess.opened_at))} · ${esc(sess.cashier)}${sess.price_list_id ? ` · price list: <b>${esc(sess.price_list_name)}</b> <span class="muted">(approved by ${esc(sess.price_approved_by_name || '—')})</span>` : ''} · auto-closes in <b id="cd"></b></span>
      <span><button class="btn small" id="xrep">X report</button> <button class="btn small danger" id="endsess">Close session</button></span></div>
      <div class="pos">
      <section class="pos-left">
        <div class="pos-search"><input id="q" type="search" placeholder="Scan barcode or search products (F2)…" autocomplete="off" aria-label="Search products">
          <span class="seg" role="group" aria-label="Product view">
            <button class="btn" data-view="grid" title="Grid view" aria-label="Grid view">▦</button><button class="btn" data-view="list" title="List view" aria-label="List view">☰</button><button class="btn" data-view="detail" title="Detailed list view" aria-label="Detailed list view">▤</button></span>
          <button class="btn" id="held">Held (<span id="heldN">0</span>)</button></div>
        <div class="chips" id="chips"></div>
        <div class="products" id="grid"></div>
        <div class="pos-pager"><span id="pinfo"></span><span><button class="btn small" id="pprev">‹ Prev</button> <button class="btn small" id="pnext">Next ›</button></span></div>
      </section>
      <section class="pos-right"><div class="cart">
        <div class="cart-top"><div id="custBox"></div></div>
        <div class="cart-lines" id="lines"></div>
        <div class="cart-sum">
          <div class="row"><span>Subtotal</span><b id="sSub"></b></div>
          ${has('pos.discount') ? '<div class="row"><span>Discount</span><span class="disc"><select id="dMode"><option value="amt">$</option><option value="pct">%</option></select><input id="dVal" type="number" min="0" step="0.01" placeholder="0.00"></span></div>' : ''}
          <div class="row muted small"><span>VAT included</span><span id="sTax"></span></div>
          <div class="row grand"><span>Total</span><span id="sTot"></span></div>
          <div id="sOther"></div>
        </div>
        <div class="cart-actions"><button class="btn" id="hold">Hold</button><button class="btn danger" id="clear">Clear</button><button class="btn primary lg" id="charge">Charge (F9)</button></div>
      </div></section></div>`;
    document.body.classList.add('pos-mode');

    const discount = () => {
      const sub = subtotal();
      const v = Math.max(Number(S.discVal) || 0, 0);
      return Math.min(round2(S.discMode === 'pct' ? (sub * v) / 100 : v), sub);
    };
    const subtotal = () => round2(S.cart.reduce((a, l) => a + l.price * l.qty, 0));
    const total = () => round2(subtotal() - discount());
    const taxOf = () => {
      const sub = subtotal(); const d = discount();
      return round2(S.cart.reduce((a, l) => { const g = l.price * l.qty; const net = g - (sub ? d * (g / sub) : 0); return a + (net * l.tax_rate) / (100 + l.tax_rate); }, 0));
    };

    /* ----- product grid ----- */
    // view mode (grid / list / detailed list) is remembered per user on this device
    const VIEW_KEY = 'pos_view_' + session.user.id;
    const VIEWS = { grid: 40, list: 60, detail: 60 };   // products per page
    const getView = () => { try { const v = localStorage.getItem(VIEW_KEY); return VIEWS[v] ? v : 'grid'; } catch { return 'grid'; } };
    S.view = getView();
    const sellable = (r) => r.stock > 0 || session.settings.allow_negative_stock === '1';
    const stockText = (r) => (r.stock <= 0 ? 'Out of stock' : `${fmt.num(r.stock)} ${esc(r.unit)}`);
    const stockCls = (r) => (r.status === 'ok' ? '' : r.status);

    const renderProducts = (rows) => {
      const grid = $('#grid', view);
      grid.className = 'products ' + S.view;
      if (!rows.length) { grid.innerHTML = '<p class="muted">No products found.</p>'; return; }
      if (S.view === 'list') {
        grid.innerHTML = rows.map((r) => `<button class="prow" data-id="${r.id}" ${sellable(r) ? '' : 'disabled'}>
          <span class="n">${esc(r.name)}<small class="muted">${esc(r.sku)}</small></span><span class="s ${stockCls(r)}">${stockText(r)}</span><span class="p">${fmt.money(r.price)}</span></button>`).join('');
      } else if (S.view === 'detail') {
        grid.innerHTML = `<table class="dt"><thead><tr><th>SKU</th><th>Product</th><th>Category</th><th>Unit</th><th class="num">VAT</th><th class="num">Stock</th><th class="num">Price</th><th></th></tr></thead><tbody>
          ${rows.map((r) => `<tr class="drow ${sellable(r) ? '' : 'off'}" data-id="${r.id}"><td class="muted">${esc(r.sku)}</td><td><b>${esc(r.name)}</b>${r.barcode ? `<div class="muted small">${esc(r.barcode)}</div>` : ''}</td>
            <td>${esc(r.category || '—')}</td><td>${esc(r.unit)}</td><td class="num">${fmt.num(r.tax_rate)}%</td>
            <td class="num"><span class="s ${stockCls(r)}">${r.stock <= 0 ? 'Out' : fmt.num(r.stock)}</span></td><td class="num"><b>${fmt.money(r.price)}</b></td>
            <td class="num"><button class="btn small primary" data-add ${sellable(r) ? '' : 'disabled'}>Add</button></td></tr>`).join('')}</tbody></table>`;
      } else {
        grid.innerHTML = rows.map((r) => `<button class="pcard" data-id="${r.id}" ${sellable(r) ? '' : 'disabled'}>
          <span class="n">${esc(r.name)}</span><span class="p">${fmt.money(r.price)}</span><span class="s ${stockCls(r)}">${stockText(r)}</span></button>`).join('');
      }
    };

    // in-stock products always come first (server-side, so it holds across pages), then alphabetical
    const loadProducts = async () => {
      const p = new URLSearchParams({ active: 1, limit: VIEWS[S.view], page: S.page, sort: 'instock_first' });
      if (S.q) p.set('q', S.q);
      if (S.cat) p.set('category_id', S.cat);
      if (sess.price_list_id) p.set('price_list_id', sess.price_list_id);
      try {
        const d = await api.get('/data/products?' + p);
        S.pages = d.pages; S.page = d.page; S.total = d.total;
        S.rows = d.rows;
        renderProducts(d.rows);
        $('#pinfo', view).textContent = `${d.total} product${d.total === 1 ? '' : 's'} · page ${d.page}/${d.pages}`;
        $('#pprev', view).disabled = d.page <= 1; $('#pnext', view).disabled = d.page >= d.pages;
      } catch (e) { fail(e); }
    };
    const setView = (v) => {
      S.view = v; S.page = 1;
      try { localStorage.setItem(VIEW_KEY, v); } catch { /* storage unavailable: the choice just is not remembered */ }
      $$('[data-view]', view).forEach((b) => b.classList.toggle('on', b.dataset.view === v));
      loadProducts();
    };
    $$('[data-view]', view).forEach((b) => { b.classList.toggle('on', b.dataset.view === S.view); b.onclick = () => setView(b.dataset.view); });
    const reloadProducts = debounce(() => { S.page = 1; loadProducts(); }, 200);

    $('#chips', view).innerHTML = [{ id: '', name: 'All' }, ...cats].map((c) => `<button class="chip ${c.id === '' ? 'on' : ''}" data-c="${c.id}">${esc(c.name)}</button>`).join('');
    $('#chips', view).addEventListener('click', (e) => {
      const b = e.target.closest('[data-c]'); if (!b) return;
      S.cat = b.dataset.c; $$('.chip', view).forEach((c) => c.classList.toggle('on', c === b)); S.page = 1; loadProducts();
    });
    $('#pprev', view).onclick = () => { S.page--; loadProducts(); };
    $('#pnext', view).onclick = () => { S.page++; loadProducts(); };
    $('#grid', view).addEventListener('click', (e) => {
      const b = e.target.closest('.pcard, .prow, .drow'); if (!b || b.disabled || b.classList.contains('off')) return;
      addProduct(S.rows.find((r) => r.id === Number(b.dataset.id)));
    });

    const q = $('#q', view);
    q.addEventListener('input', () => { S.q = q.value.trim(); reloadProducts(); });
    q.addEventListener('keydown', async (e) => {
      if (e.key !== 'Enter' || !q.value.trim()) return;
      e.preventDefault();
      try { addProduct(await api.get('/pos/scan?code=' + encodeURIComponent(q.value.trim()))); q.value = ''; S.q = ''; loadProducts(); }
      catch {
        if (S.total === 1 && S.rows[0]) { addProduct(S.rows[0]); q.value = ''; S.q = ''; loadProducts(); } else toast('No exact match — pick from the list', 'error');
      }
    });

    /* ----- cart ----- */
    function addProduct(p) {
      if (!p) return;
      const ex = S.cart.find((l) => l.product_id === p.id);
      const nextQty = (ex ? ex.qty : 0) + 1;
      if (session.settings.allow_negative_stock !== '1' && nextQty > p.stock) return toast(`Only ${fmt.num(p.stock)} of ${p.name} in stock`, 'error');
      if (ex) ex.qty = nextQty; else S.cart.push({ product_id: p.id, name: p.name, sku: p.sku, price: p.price, tax_rate: p.tax_rate, stock: p.stock, qty: 1 });
      drawCart();
    }
    function drawCart() {
      $('#lines', view).innerHTML = S.cart.length ? S.cart.map((l, i) => `<div class="line"><div class="nm">${esc(l.name)}</div><div class="tot">${fmt.money(l.price * l.qty)}</div>
        <div class="qty"><button data-d="${i}" data-by="-1" aria-label="Decrease">−</button><input type="number" min="0.001" step="any" value="${l.qty}" data-q="${i}" aria-label="Quantity"><button data-d="${i}" data-by="1" aria-label="Increase">+</button>
          <span class="muted small">× ${fmt.money(l.price)}</span></div><div class="right"><button class="btn small ghost danger" data-rm="${i}" aria-label="Remove">✕</button></div></div>`).join('')
        : '<div class="empty-cart">Cart is empty.<br>Scan a barcode or tap a product.</div>';
      drawTotals();
    }
    function drawTotals() {
      $('#sSub', view).textContent = fmt.money(subtotal());
      $('#sTax', view).textContent = fmt.money(taxOf());
      $('#sTot', view).textContent = fmt.money(total());
      $('#sOther', view).innerHTML = curActive().filter((c) => c.code !== 'USD').map((c) => `<div class="row muted"><span>${esc(c.code)} @ ${fmt.num(c.rate)}</span><b>${fmt.cur(total() * c.rate, c.code)}</b></div>`).join('');
      $('#charge', view).disabled = !S.cart.length;
    }
    $('#lines', view).addEventListener('click', (e) => {
      const d = e.target.closest('[data-d]'), rm = e.target.closest('[data-rm]');
      if (d) {
        const l = S.cart[Number(d.dataset.d)]; const n = l.qty + Number(d.dataset.by);
        if (n <= 0) S.cart.splice(Number(d.dataset.d), 1);
        else if (session.settings.allow_negative_stock !== '1' && n > l.stock) toast(`Only ${fmt.num(l.stock)} in stock`, 'error');
        else l.qty = n;
        drawCart();
      }
      if (rm) { S.cart.splice(Number(rm.dataset.rm), 1); drawCart(); }
    });
    $('#lines', view).addEventListener('change', (e) => {
      const i = e.target.dataset.q; if (i === undefined) return;
      const l = S.cart[Number(i)]; const n = Number(e.target.value);
      if (!(n > 0)) S.cart.splice(Number(i), 1);
      else if (session.settings.allow_negative_stock !== '1' && n > l.stock) { toast(`Only ${fmt.num(l.stock)} in stock`, 'error'); }
      else l.qty = n;
      drawCart();
    });
    if ($('#dMode', view)) {
      $('#dMode', view).onchange = (e) => { S.discMode = e.target.value; drawTotals(); };
      $('#dVal', view).oninput = (e) => { S.discVal = e.target.value; drawTotals(); };
    }

    /* ----- customer picker ----- */
    function drawCustomer() {
      const box = $('#custBox', view);
      if (S.customer) {
        box.innerHTML = `<div class="list-row" style="border:0;padding:0"><span><b>${esc(S.customer.name)}</b> <span class="muted small">${esc(S.customer.phone || '')}</span></span><button class="btn small" id="cclr">Change</button></div>`;
        $('#cclr', box).onclick = () => { S.customer = null; drawCustomer(); };
        return;
      }
      const ta = typeahead({
        placeholder: 'Customer (optional) — search name or phone…', render: (c) => `${esc(c.name)} <span class="muted small">${esc(c.phone || '')}</span>`,
        fetch: async (t) => (await api.get(`/data/customers?q=${encodeURIComponent(t)}&active=1&limit=6`)).rows,
        onPick: (c) => { S.customer = c; drawCustomer(); },
      });
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:6px';
      ta.el.style.flex = '1';
      const nw = document.createElement('button');
      nw.className = 'btn'; nw.textContent = '+ New'; nw.onclick = () => formModal({
        title: 'New customer', values: { active: 1 },
        fields: [{ name: 'name', label: 'Name', required: true, full: true }, { name: 'phone', label: 'Phone' }, { name: 'national_id', label: 'National ID / Passport No.' }, { name: 'email', label: 'Email', type: 'email' }, { name: 'tin', label: 'TIN' }, { name: 'vat_number', label: 'VAT number' }, { name: 'address', label: 'Address', full: true }],
        onSubmit: async (v) => { S.customer = await api.post('/customers', v); drawCustomer(); },
      });
      row.append(ta.el, nw); box.replaceChildren(row);
    }

    /* ----- hold / recall ----- */
    const held = () => { try { return JSON.parse(localStorage.getItem(HELD_KEY) || '[]'); } catch { return []; } };
    const saveHeld = (h) => { try { localStorage.setItem(HELD_KEY, JSON.stringify(h)); } catch { /* storage unavailable */ } $('#heldN', view).textContent = h.length; };
    $('#hold', view).onclick = () => {
      if (!S.cart.length) return;
      saveHeld([...held(), { at: new Date().toLocaleTimeString(), cart: S.cart, customer: S.customer, discMode: S.discMode, discVal: S.discVal }]);
      resetSale(); toast('Sale held', 'ok');
    };
    $('#held', view).onclick = () => {
      const h = held();
      if (!h.length) return toast('No held sales');
      const m = modal({ title: 'Held sales', footer: false, body: h.map((x, i) => `<div class="list-row"><span>${esc(x.at)} · ${x.cart.length} item(s) · ${esc(x.customer ? x.customer.name : 'Walk-in')}</span>
        <span><button class="btn small primary" data-r="${i}">Recall</button> <button class="btn small danger" data-x="${i}">Delete</button></span></div>`).join('') });
      m.body.addEventListener('click', (e) => {
        const r = e.target.closest('[data-r]'), x = e.target.closest('[data-x]');
        if (r) {
          if (S.cart.length) return toast('Hold or clear the current sale first', 'error');
          const [it] = h.splice(Number(r.dataset.r), 1); saveHeld(h);
          Object.assign(S, { cart: it.cart, customer: it.customer, discMode: it.discMode, discVal: it.discVal });
          if ($('#dMode', view)) { $('#dMode', view).value = S.discMode; $('#dVal', view).value = S.discVal || ''; } drawCustomer(); drawCart(); m.close();
        }
        if (x) { h.splice(Number(x.dataset.x), 1); saveHeld(h); m.close(); }
      });
    };
    $('#clear', view).onclick = async () => { if (S.cart.length && await confirmDialog({ title: 'Clear sale', message: 'Remove all items from the cart?', confirmLabel: 'Clear', danger: true })) resetSale(); };
    function resetSale() {
      Object.assign(S, { cart: [], customer: null, discVal: 0, discMode: 'amt' });
      if ($('#dVal', view)) { $('#dVal', view).value = ''; $('#dMode', view).value = 'amt'; } drawCustomer(); drawCart(); q.focus();
    }

    /* ----- payment ----- */
    $('#charge', view).onclick = openPayment;
    async function openPayment() {
      if (!S.cart.length) return;
      const due = total();
      const maxPct = Number(session.settings.max_cashier_discount_pct) || 0;
      if (!has('pos.discount_unlimited') && subtotal() > 0 && (discount() / subtotal()) * 100 > maxPct + 1e-9) return toast(`Your maximum discount is ${maxPct}%`, 'error');
      // prepaid account of the chosen customer (if any): the balance can be spent as a payment
      let pp = S.customer && (has('prepaid.pay') || has('prepaid.topup')) ? await api.get('/prepaid/' + S.customer.id).catch(() => null) : null;
      let ppOn = !!(pp && pp.account);
      let toPrepaid = false;   // send the change to the customer's prepaid account instead of handing it back
      const pays = [];
      let method = 'cash_usd';
      const canPay = has('prepaid.pay');
      const ppLeft = () => round2(Math.max((ppOn ? pp.balance : 0) - pays.filter((p) => p.method === 'prepaid').reduce((a, p) => a + p.usd, 0), 0));
      const paidUsd = () => round2(pays.reduce((a, p) => a + p.usd, 0));
      const remaining = () => round2(Math.max(due - paidUsd(), 0));
      const changeUsd = () => round2(Math.max(paidUsd() - due, 0));
      const cashUsd = () => round2(pays.filter((p) => methodOf(p.method).cash).reduce((a, p) => a + p.usd, 0));

      const body = document.createElement('div');
      body.innerHTML = `
        <div class="pay-summary"><div class="row"><span>Amount due</span><span class="big" id="dueAmt">${fmt.money(due)}</span></div><div class="row muted small" id="dueUsd"></div>${curActive().filter((c) => c.code !== 'USD').map((c) => `<div class="row muted"><span>${esc(c.code)} equivalent @ ${fmt.num(c.rate)}</span><b>${fmt.cur(due * c.rate, c.code)}</b></div>`).join('')}</div>
        <div class="pay-methods" id="pm"></div>
        <form id="pf"><div class="form-grid">
          <label><span id="amtLbl">Amount tendered (USD)</span><input id="amt" type="number" step="0.01" min="0.01" inputmode="decimal" autocomplete="off"></label>
          <div id="mobFields" class="hidden" style="display:contents">
            <label>Customer mobile number<input id="phone" inputmode="tel" placeholder="0771234567"></label>
            <label class="full">Transaction reference / confirmation code<input id="ref" placeholder="From the payment confirmation SMS"></label>
          </div>
          <div class="full" id="quick"></div>
        </div><div class="error hidden" id="perr" style="margin-top:10px"></div><button class="btn block" type="submit" style="margin-top:10px">Add payment</button></form>
        <div id="plist" style="margin-top:12px"></div><div class="pay-summary" id="psum"></div><div id="chg"></div>`;
      const m = modal({ title: 'Payment', size: 'mid', body, footer: '<button class="btn" data-c>Back to cart</button><button class="btn primary lg" data-done disabled>Complete sale</button>' });
      const $b = (s) => $(s, body);
      const doneBtn = $('[data-done]', m.foot);
      $('[data-c]', m.foot).onclick = m.close;
      const err = (t) => { const e = $b('#perr'); e.textContent = t || ''; e.classList.toggle('hidden', !t); };

      const drawMethods = () => {
        $b('#pm').innerHTML = activeMethodKeys().filter((k) => k !== 'prepaid' || (ppOn && canPay)).map((k) => `<button type="button" data-m="${k}" class="${k === method ? 'on' : ''}">${esc(methodOf(k).label)}</button>`).join('');
      };
      drawMethods();

      const setMethod = (k) => {
        method = k; const mm = methodOf(k);
        drawSummary();
        $$('#pm button', body).forEach((b) => b.classList.toggle('on', b.dataset.m === k));
        $b('#amtLbl').textContent = mm.prepaid ? 'Amount to take from prepaid balance (USD)' : `Amount tendered (${mm.currency})`;
        $b('#mobFields').classList.toggle('hidden', !mm.mobile); $b('#mobFields').style.display = mm.mobile ? 'contents' : 'none';
        const rem = remaining();
        const foreign = mm.currency !== 'USD';
        const exact = foreign ? Math.ceil(rem * rateOf(mm.currency) * 100 - 1e-6) / 100 : mm.prepaid ? Math.min(rem, ppLeft()) : rem;
        const denoms = foreign ? [10, 20, 50, 100, 200] : mm.cash ? [1, 5, 10, 20, 50, 100] : [];
        $b('#quick').innerHTML = rem > 0 ? `<button type="button" class="btn small primary" data-fill="${exact}">Exact ${fmt.cur(exact, mm.currency)}</button> ` +
          denoms.map((d) => `<button type="button" class="btn small" data-fill="${d}">${esc(symOf(mm.currency))}${d}</button>`).join(' ') : '';
        $b('#amt').value = rem > 0 ? exact : '';
        $b('#amt').focus(); $b('#amt').select();
      };
      $b('#pm').addEventListener('click', (e) => { const b = e.target.closest('[data-m]'); if (b) { err(''); setMethod(b.dataset.m); } });
      $b('#quick').addEventListener('click', (e) => { const b = e.target.closest('[data-fill]'); if (b) { $b('#amt').value = b.dataset.fill; $b('#amt').focus(); } });

      // Amounts are shown in the currency of the payment method being used (USD value alongside); change in the currency the sale is being paid in.
      const ccy = () => methodOf(method).currency;
      const inCur = (usd, code, up) => (code === 'USD' ? usd : (up ? Math.ceil(usd * rateOf(code) * 100 - 1e-6) / 100 : round2(usd * rateOf(code))));
      const show = (usd, code, up) => fmt.cur(inCur(usd, code, up), code);
      const saleCur = () => { const set = new Set(pays.map((p) => p.currency)); return set.size === 1 ? [...set][0] : pays.length ? 'USD' : ccy(); };
      const changeShown = () => {   // matches what the server records: cash change in the single currency paid, else USD
        const code = saleCur(), ch = changeUsd();
        if (code === 'USD' || ch <= 0.005) return { code: 'USD', amount: ch };
        return { code, amount: Math.max(round2(pays.reduce((a, p) => a + p.amount, 0) - round2(due * rateOf(code))), 0) };
      };
      function drawSummary() {
        const cc = ccy(), rem = remaining(), ch = changeUsd(), cs = changeShown();
        $b('#dueAmt').textContent = show(due, cc);
        $b('#dueUsd').textContent = cc !== 'USD' ? `= ${fmt.money(due)} USD  ·  1 USD = ${fmt.num(rateOf(cc))} ${cc}` : '';
        $b('#psum').innerHTML = `${ppOn ? `<div class="row muted"><span>${esc(S.customer.name)} — prepaid balance left</span><b>${fmt.money(ppLeft())}</b></div>` : ''}<div class="row"><span>Paid</span><b>${pays.length && pays.every((p) => p.currency === cc) ? fmt.cur(round2(pays.reduce((a, p) => a + p.amount, 0)), cc) : show(paidUsd(), cc)}</b></div>
          <div class="row ${rem > 0 ? '' : 'muted'}"><span>Remaining</span><b class="${rem > 0 ? 'big' : ''}">${show(rem, cc, true)}${cc !== 'USD' ? ` <span class="muted small">(${fmt.money(rem)})</span>` : ''}</b></div>
          ${ch > 0 ? `<div class="row"><span>Change due (${cs.code})</span><b class="big" style="color:var(--ok)">${fmt.cur(cs.amount, cs.code)}${cs.code !== 'USD' ? ` <span class="muted small">(${fmt.money(ch)})</span>` : ''}</b></div>` : ''}`;
      }
      const refresh = () => {
        $b('#plist').innerHTML = pays.map((p, i) => `<div class="list-row"><span>${esc(methodOf(p.method).label)}${p.reference ? ` <span class="muted small">${esc(p.reference)}</span>` : ''}</span>
          <span><b>${fmt.cur(p.amount, p.currency)}</b>${p.currency !== 'USD' ? ` <span class="muted small">(${fmt.money(p.usd)})</span>` : ''} <button class="btn small ghost danger" data-rm="${i}">✕</button></span></div>`).join('');
        const rem = remaining();
        drawSummary();
        doneBtn.disabled = !(rem <= 0.005 && pays.length);
        drawChange();
        setMethod(method);
      };

      /* change due: hand it back, or transfer it to the customer's prepaid account (registering the customer / opening the account if needed) */
      function drawChange() {
        const box = $b('#chg'), ch = changeUsd();
        if (ch <= 0.005 || !has('prepaid.topup')) { toPrepaid = false; box.innerHTML = ''; return; }
        if (ppOn) {
          box.innerHTML = `<label class="check prepaid-change"><input type="checkbox" id="toPre" ${toPrepaid ? 'checked' : ''}> <span>Transfer the <b>${fmt.cur(changeShown().amount, changeShown().code)}</b>${changeShown().code !== 'USD' ? ` (${fmt.money(ch)})` : ''} change to <b>${esc(S.customer.name)}</b>'s prepaid account <span class="muted small">(balance ${fmt.money(pp.balance)} → ${fmt.money(round2(pp.balance + ch))})</span></span></label>`;
        } else if (S.customer) {
          box.innerHTML = `<div class="prepaid-change"><span>${esc(S.customer.name)} has no prepaid account.</span> <button type="button" class="btn small" id="openAcct">Open prepaid account &amp; transfer change</button></div>`;
        } else {
          box.innerHTML = `<div class="prepaid-change"><span>Customer not registered.</span> <button type="button" class="btn small" id="regCust">Register customer &amp; open prepaid account</button></div>`;
        }
      }
      const adopt = (customer, balance) => {   // a customer / prepaid account now exists: use it for this sale and send the change there
        S.customer = customer; drawCustomer();
        pp = { account: true, balance, customer }; ppOn = true; toPrepaid = true;
        drawMethods(); refresh();
      };
      $b('#chg').addEventListener('change', (e) => { if (e.target.id === 'toPre') toPrepaid = e.target.checked; });
      $b('#chg').addEventListener('click', async (e) => {
        if (e.target.closest('#openAcct')) {
          try { await api.post(`/prepaid/${S.customer.id}/open`); adopt(S.customer, 0); toast('Prepaid account opened', 'ok'); } catch (e2) { err(e2.message); }
        } else if (e.target.closest('#regCust')) {
          formModal({
            title: 'Register customer & open prepaid account', submitLabel: 'Register & open account', values: { active: 1 },
            fields: [{ name: 'name', label: 'Name', required: true, full: true }, { name: 'national_id', label: 'National ID / Passport No.', required: true }, { name: 'phone', label: 'Phone' },
              { name: 'email', label: 'Email', type: 'email' }, { name: 'address', label: 'Address', full: true }],
            onSubmit: async (v) => {
              const c = await api.post('/customers', { ...v, active: 1 });
              try { await api.post(`/prepaid/${c.id}/open`); } catch (e3) { S.customer = c; drawCustomer(); throw new Error(`Customer registered, but the prepaid account could not be opened: ${e3.message}`); }
              adopt(c, 0); toast(`${c.name} registered with a prepaid account — the change will be transferred`, 'ok');
            },
          });
        }
      });
      $b('#plist').addEventListener('click', (e) => { const r = e.target.closest('[data-rm]'); if (r) { pays.splice(Number(r.dataset.rm), 1); err(''); refresh(); } });

      $b('#pf').addEventListener('submit', (e) => {
        e.preventDefault(); err('');
        const mm = methodOf(method);
        const amount = round2(Number($b('#amt').value));
        if (!(amount > 0)) return err('Enter the amount tendered');
        const usd = round2(amount / rateOf(mm.currency));
        const p = { method, currency: mm.currency, amount, usd };
        if (mm.prepaid) {
          if (usd > ppLeft() + 0.005) return err(`Only ${fmt.money(ppLeft())} is left on the prepaid balance`);
          if (usd > remaining() + 0.005) return err('A prepaid payment cannot exceed the amount due — no change can be given');
        }
        if (mm.mobile) {
          p.phone = $b('#phone').value.trim(); p.reference = $b('#ref').value.trim();
          if (!/^\+?\d{9,13}$/.test(p.phone.replace(/[\s()-]/g, ''))) return err('Enter a valid mobile number');
          if (!p.reference) return err('Enter the transaction reference');
          if (usd > remaining() + 0.005) return err('Mobile money cannot exceed the amount due — no change can be given');
        }
        if (remaining() <= 0.005) return err('The sale is already fully paid');
        pays.push(p);
        if (mm.mobile) { $b('#phone').value = ''; $b('#ref').value = ''; }
        refresh();
        if (!doneBtn.disabled) doneBtn.focus();
      });

      doneBtn.onclick = async () => {
        if (changeUsd() > 0.005 && cashUsd() + 0.005 < changeUsd()) return err('Change cannot be given from mobile money');
        doneBtn.disabled = true; doneBtn.textContent = 'Processing…';
        try {
          const res = await api.post('/sales', {
            customer_id: S.customer ? S.customer.id : null, discount: discount(), change_to_prepaid: toPrepaid && ppOn && changeUsd() > 0.005,
            items: S.cart.map((l) => ({ product_id: l.product_id, qty: l.qty })),
            payments: pays.map((p) => ({ method: p.method, amount: p.amount, phone: p.phone, reference: p.reference })),
          });
          m.close(); saleComplete(res);
        } catch (e2) { err(e2.message); doneBtn.disabled = false; doneBtn.textContent = 'Complete sale'; }
      };
      refresh();
    }

    function saleComplete(res) {
      const cc = res.currency || 'USD', foreign = cc !== 'USD';
      const totalIn = foreign ? round2(res.total * res.rate) : res.total;
      const cashChange = round2(res.change_usd - (res.change_prepaid || 0));
      const body = document.createElement('div');
      body.innerHTML = `<div class="change-box"><div>Sale ${esc(res.number)} complete${res.order_number ? ` · sent to the kitchen as <b>${esc(res.order_number)}</b>` : ''}</div><div class="big">${fmt.cur(totalIn, cc)}</div>${foreign ? `<div class="muted small">${fmt.money(res.total)} USD @ 1 USD = ${fmt.num(res.rate)} ${esc(cc)}</div>` : ''}</div>
        ${res.change_prepaid > 0 ? `<div class="pay-summary"><div class="row"><span>Change credited to prepaid account</span><span class="big">${fmt.money(res.change_prepaid)}</span></div><div class="row muted"><span>${esc(S.customer ? S.customer.name : '')} — new balance</span><b>${fmt.money(res.prepaid_balance)}</b></div></div>` : ''}
        ${cashChange > 0.004 ? `<div class="pay-summary"><div class="row"><span>Change to give (${esc(cc)})</span><span class="big">${fmt.cur(res.change_amount, cc)}</span></div>${foreign ? `<div class="row muted"><span>USD value</span><b>${fmt.money(cashChange)}</b></div>` : ''}</div>` : ''}
        <div class="grid halves" style="margin-top:14px">
          <button class="btn lg" data-p="r">🖨 Print receipt</button>${has('sales.invoice') ? '<button class="btn lg" data-p="i">Fiscal tax invoice</button>' : '<span></span>'}
          <button class="btn" data-p="rp">Receipt PDF</button><button class="btn" data-p="v">View sale</button></div>`;
      const m = modal({ title: 'Sale complete', body, footer: '<button class="btn primary lg" data-new>New sale (Enter)</button>' });
      const done = () => { m.close(); resetSale(); loadProducts(); };
      $('[data-new]', m.foot).onclick = done;
      $('[data-new]', m.foot).focus();
      body.addEventListener('click', (e) => {
        const b = e.target.closest('[data-p]'); if (!b) return;
        const k = b.dataset.p;
        if (k === 'r') openDoc(`/sales/${res.id}/receipt.html?print=1`);
        if (k === 'rp') openDoc(`/sales/${res.id}/receipt.pdf`);
        if (k === 'i') invoiceFlow(res.id);
        if (k === 'v') showSale(res.id, null, { original: true });
      });
      // resetting after the modal closes by any route (Esc / backdrop) keeps the cart from being resold
      const obs = new MutationObserver(() => { if (!m.el.isConnected) { obs.disconnect(); if (S.cart.length) done(); } });
      obs.observe($('#modalRoot'), { childList: true });
    }

    /* ----- keyboard shortcuts ----- */
    const onKey = (e) => {
      if (!view.isConnected) return document.removeEventListener('keydown', onKey);
      if ($$('.overlay').length) return;
      if (e.key === 'F2') { e.preventDefault(); q.focus(); q.select(); }
      if (e.key === 'F9') { e.preventDefault(); openPayment(); }
    };
    document.addEventListener('keydown', onKey);

    saveHeld(held());
    drawCustomer(); drawCart(); loadProducts(); q.focus();

    /* ----- session bar: countdown to the 24h auto-close, X report, close ----- */
    const deadline = Date.now() + sess.remaining_sec * 1000;
    const tick = () => {
      if (!view.isConnected) return clearInterval(timer);
      const left = Math.max(Math.floor((deadline - Date.now()) / 1000), 0);
      $('#cd', view).textContent = `${Math.floor(left / 3600)}h ${String(Math.floor((left % 3600) / 60)).padStart(2, '0')}m`;
      $('.sess-bar', view).classList.toggle('warn', left < 3600);
      if (left === 0) { clearInterval(timer); toast('Session reached 24 hours and was closed automatically. A Z report was generated.', 'error'); setTimeout(route, 1500); }
    };
    const timer = setInterval(tick, 15000);
    tick();
    $('#xrep', view).onclick = () => openDoc(`/session/${sess.id}/z.html?print=1`);
    $('#endsess', view).onclick = () => closeSessionForm(sess.id, () => route());
}
