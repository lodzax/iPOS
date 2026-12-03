'use strict';
/**
 * Server-driven data table: live search, filters, sorting, pagination, totals and PDF / Excel export.
 * new DataTable(container, { dataset, params, filters, cell, actions, onAction, toolbar, pdf, xlsx })
 */
class DataTable {
  constructor(el, opts) {
    this.el = el;
    this.o = Object.assign({ params: {}, filters: [], cell: {}, pdf: true, xlsx: false, pageSize: 10, empty: 'No records found' }, opts);
    this.state = { q: '', page: 1, limit: this.o.pageSize, sort: '', dir: 'asc', filters: {} };
    this.rows = [];
    this.seq = 0;
    this.build();
    this.load();
  }

  build() {
    const o = this.o;
    this.el.innerHTML = `
      <div class="dt-toolbar">
        <div class="search"><input type="search" placeholder="${esc(o.searchPlaceholder || 'Search…')}" aria-label="Search"></div>
        ${o.filters.map((f, i) => `<label class="filter small">${esc(f.label)}${f.type === 'date'
          ? `<input type="date" data-f="${i}">`
          : `<select data-f="${i}"><option value="">All</option>${(f.options || []).map((x) => `<option value="${esc(x.value)}">${esc(x.label)}</option>`).join('')}</select>`}</label>`).join('')}
        <div class="spacer"></div>
        <div class="dt-extra"></div>
        ${o.pdf ? '<button class="btn" data-pdf title="Download the filtered records as PDF">⬇ PDF</button>' : ''}
        ${o.xlsx ? '<button class="btn" data-xlsx title="Download the filtered records as an Excel workbook">⬇ Excel</button>' : ''}
      </div>
      <div class="table-wrap"><table class="dt"><thead></thead><tbody><tr><td class="empty">Loading…</td></tr></tbody><tfoot></tfoot></table></div>
      <div class="dt-foot"><div class="info muted small"></div>
        <div class="per-page">Rows <select data-limit>${[10, 25, 50, 100].map((n) => `<option${n === this.state.limit ? ' selected' : ''}>${n}</option>`).join('')}</select></div>
        <div class="pager"></div></div>`;
    if (o.toolbar) o.toolbar($('.dt-extra', this.el), this);
    const search = $('input[type=search]', this.el);
    search.addEventListener('input', debounce(() => { this.state.q = search.value; this.state.page = 1; this.load(); }, 250));
    $$('[data-f]', this.el).forEach((inp) => inp.addEventListener('change', () => {
      this.state.filters[o.filters[inp.dataset.f].param] = inp.value; this.state.page = 1; this.load();
    }));
    // filters whose options load asynchronously
    o.filters.forEach((f, i) => {
      if (f.load) f.load().then((list) => {
        const sel = $(`[data-f="${i}"]`, this.el);
        sel.insertAdjacentHTML('beforeend', list.map((x) => `<option value="${esc(x.value)}">${esc(x.label)}</option>`).join(''));
      });
    });
    $('[data-limit]', this.el).addEventListener('change', (e) => { this.state.limit = Number(e.target.value); this.state.page = 1; this.load(); });
    const pdfBtn = $('[data-pdf]', this.el);
    if (pdfBtn) pdfBtn.addEventListener('click', () => window.open(`/api/data/${o.dataset}/pdf?${this.query(true)}`, '_blank'));
    const xlsxBtn = $('[data-xlsx]', this.el);
    if (xlsxBtn) xlsxBtn.addEventListener('click', () => { window.location.href = `/api/data/${o.dataset}/xlsx?${this.query(true)}`; });   // downloads as an attachment
    $('tbody', this.el).addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b || !o.onAction) return;
      o.onAction(b.dataset.act, this.rows[Number(b.closest('tr').dataset.i)], this);
    });
    $('.pager', this.el).addEventListener('click', (e) => {
      const b = e.target.closest('button[data-p]');
      if (b && !b.disabled) { this.state.page = Number(b.dataset.p); this.load(); }
    });
    $('thead', this.el).addEventListener('click', (e) => {
      const th = e.target.closest('th[data-sort]');
      if (!th) return;
      const k = th.dataset.sort;
      this.state.dir = this.state.sort === k && this.state.dir === 'asc' ? 'desc' : 'asc';
      this.state.sort = k; this.state.page = 1; this.load();
    });
  }

  query(forPdf) {
    const p = new URLSearchParams();
    const s = this.state;
    Object.entries(this.o.params).forEach(([k, v]) => v !== undefined && v !== '' && p.set(k, v));
    Object.entries(s.filters).forEach(([k, v]) => v !== '' && p.set(k, v));
    if (s.q) p.set('q', s.q);
    if (s.sort) { p.set('sort', s.sort); p.set('dir', s.dir); }
    if (!forPdf) { p.set('page', s.page); p.set('limit', s.limit); }
    return p.toString();
  }

  async load() {
    const my = ++this.seq;
    const wrap = $('.table-wrap', this.el);
    wrap.classList.add('loading');
    try {
      const d = await api.get(`/data/${this.o.dataset}?${this.query()}`);
      if (my !== this.seq || !this.el.isConnected) return; // a newer request superseded this one
      this.data = d; this.rows = d.rows; this.state.page = d.page;
      this.render(d);
    } catch (e) {
      if (my === this.seq) $('tbody', this.el).innerHTML = `<tr><td class="empty" colspan="20">${esc(e.message)}</td></tr>`;
    } finally {
      if (my === this.seq) wrap.classList.remove('loading');
    }
  }

  cellHtml(col, row) {
    const custom = this.o.cell[col.key];
    if (custom) return custom(row[col.key], row);
    const v = row[col.key];
    if (v === null || v === undefined || v === '') return '<span class="muted">—</span>';
    switch (col.type) {
      case 'money': return fmt.money(v);
      case 'int': return String(Math.round(v));
      case 'num': return fmt.num(v);
      case 'pct': return fmt.num(v) + '%';
      case 'datetime': return esc(fmt.dt(v));
      case 'default': return v ? '<span class="badge ok">Default</span>' : '<span class="muted">—</span>';
      case 'active': return `<span class="badge ${v ? 'active' : 'inactive'}">${v ? 'Active' : 'Inactive'}</span>`;
      case 'status': return `<span class="badge ${esc(v)}">${esc(String(v).replace(/_/g, ' '))}</span>`;
      case 'method': return esc(methodOf(v).label);
      default: return esc(v);
    }
  }

  render(d) {
    const cols = d.columns;
    const hasActions = !!this.o.actions;
    const numeric = (c) => ['money', 'int', 'num', 'pct'].includes(c.type);
    $('thead', this.el).innerHTML = '<tr>' + cols.map((c) => {
      const on = d.sort === c.key;
      return `<th data-sort="${c.key}" class="sortable ${numeric(c) ? 'num' : ''}" aria-sort="${on ? (d.dir === 'asc' ? 'ascending' : 'descending') : 'none'}">${esc(c.label)}<span class="arrow">${on ? (d.dir === 'asc' ? '▲' : '▼') : ''}</span></th>`;
    }).join('') + (hasActions ? '<th></th>' : '') + '</tr>';
    $('tbody', this.el).innerHTML = d.rows.length ? d.rows.map((r, i) =>
      `<tr data-i="${i}">` + cols.map((c) => `<td class="${numeric(c) ? 'num' : ''}">${this.cellHtml(c, r)}</td>`).join('') +
      (hasActions ? `<td class="actions">${this.o.actions(r)}</td>` : '') + '</tr>').join('')
      : `<tr><td class="empty" colspan="${cols.length + 1}">${esc(this.o.empty)}</td></tr>`;
    $('tfoot', this.el).innerHTML = d.totals && d.rows.length
      ? '<tr>' + cols.map((c, i) => `<td class="${numeric(c) ? 'num' : ''}">${c.sum ? this.cellHtml({ ...c, key: '__t' }, { __t: d.totals[c.key] }) : (i === 0 ? `Totals (${d.total})` : '')}</td>`).join('') + (hasActions ? '<td></td>' : '') + '</tr>'
      : '';
    const from = d.total ? (d.page - 1) * d.limit + 1 : 0;
    $('.info', this.el).textContent = d.total ? `Showing ${from}–${Math.min(d.page * d.limit, d.total)} of ${d.total}` : '0 records';
    this.renderPager(d);
  }

  renderPager(d) {
    const { page, pages } = d;
    const nums = [];
    for (let p = 1; p <= pages; p++) if (p === 1 || p === pages || Math.abs(p - page) <= 1) nums.push(p);
    let html = `<button data-p="1" ${page === 1 ? 'disabled' : ''} aria-label="First page">«</button><button data-p="${page - 1}" ${page === 1 ? 'disabled' : ''} aria-label="Previous page">‹</button>`;
    let last = 0;
    for (const p of nums) {
      if (p - last > 1) html += '<span class="dots">…</span>';
      html += `<button data-p="${p}" class="${p === page ? 'cur' : ''}" ${p === page ? 'aria-current="page"' : ''}>${p}</button>`;
      last = p;
    }
    html += `<button data-p="${page + 1}" ${page === pages ? 'disabled' : ''} aria-label="Next page">›</button><button data-p="${pages}" ${page === pages ? 'disabled' : ''} aria-label="Last page">»</button>`;
    $('.pager', this.el).innerHTML = html;
  }

  reload() { return this.load(); }
  setParam(k, v) { this.o.params[k] = v; this.state.page = 1; return this.load(); }
}

const btn = (act, label, cls = '') => `<button class="btn small ${cls}" data-act="${act}">${esc(label)}</button>`;
