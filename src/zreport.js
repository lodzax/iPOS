/** Renders X / Z reports (80mm thermal layout) as printable HTML and PDF from one list of lines. */
const PDFDocument = require('pdfkit');
const { esc, fmtMoney } = require('./util');
const { METHOD_LABELS, sendPdf, RW } = require('./pdf');
const { page } = require('./render');

const n3 = (n) => String(Number(Number(n).toFixed(3)));
const signed = (n) => (n > 0 ? '+' : '') + fmtMoney(n);

function lines(r) {
  const b = r.business;
  const L = [];
  const c = (s, bold) => L.push({ t: 'c', s, bold });
  const row = (a, v, bold) => L.push({ t: 'r', a, b: v, bold });
  const hr = () => L.push({ t: 'hr' });
  const h = (s) => L.push({ t: 'h', s });

  c(b.name, true);
  [b.address, b.phone && `Tel: ${b.phone}`, b.tin && `TIN: ${b.tin}`, b.vat && `VAT No: ${b.vat}`].filter(Boolean).forEach((s) => c(s));
  hr();
  c(r.kind === 'Z' ? 'Z REPORT — END OF DAY' : 'X REPORT — INTERIM (session still open)', true);
  if (r.z_number) c(r.z_number, true);
  hr();
  row('Session #', String(r.session_id));
  row('Cashier', r.cashier);
  row('Opened', r.opened_at);
  if (r.price_list) { row('Price list', r.price_list.name || '—'); if (r.price_list.approved_by) row('Approved by', r.price_list.approved_by); }
  if (r.closed_at) row('Closed', r.closed_at);
  if (r.close_reason) row('Closed by', r.close_reason === 'auto' ? 'AUTO (24h limit)' : 'Cashier/manager');
  row('Printed', r.generated_at);
  hr();
  h('SALES');
  row('Completed sales', String(r.sales));
  row('Items sold', n3(r.items));
  if (r.first_sale) row('First / last', `${r.first_sale} / ${r.last_sale}`);
  row('Gross sales', fmtMoney(r.subtotal));
  row('Discounts', r.discount > 0 ? `-${fmtMoney(r.discount)}` : fmtMoney(0));
  row('NET TAKINGS (USD)', fmtMoney(r.total), true);
  row('Voided sales', `${r.voided} (${fmtMoney(r.voided_total)})`);
  hr();
  h('VAT (included in takings)');
  if (!r.vat.length) row('—', '');
  r.vat.forEach((v) => { row(`Rate ${n3(v.rate)}%  net`, fmtMoney(v.net)); row(`Rate ${n3(v.rate)}%  VAT`, fmtMoney(v.tax)); });
  row('Total VAT', fmtMoney(r.tax), true);
  hr();
  h('PAYMENTS RECEIVED');
  if (!r.payments.length) row('None', '');
  const sy = (code) => (r.cash.by_currency && (r.cash.by_currency.find((x) => x.code === code) || {}).symbol) || { USD: '$', ZAR: 'R' }[code] || code;
  r.payments.forEach((p) => {
    row(`${METHOD_LABELS[p.method]} x${p.count}`, `${sy(p.currency)} ${fmtMoney(p.tendered)}`);
    if (p.currency !== 'USD') row('   USD value', fmtMoney(p.usd));
  });
  const cb = r.cash.change_by_currency;   // reports closed before change was currency-specific only have the USD total
  if (cb) { if (!cb.length) row('Change given (USD)', fmtMoney(0)); cb.forEach((x) => row(`Change given (${x.code})`, `${sy(x.code)} ${fmtMoney(x.amount)}`)); } else row('Change given (USD)', fmtMoney(r.change_usd));
  if (r.change_prepaid > 0) row('Change to prepaid (USD)', fmtMoney(r.change_prepaid));
  if (r.topups && r.topups.length) {
    hr();
    h('PREPAID TOP-UPS (not sales)');
    r.topups.forEach((p) => row(`${METHOD_LABELS[p.method]} x${p.count}`, `${sy(p.currency)} ${fmtMoney(p.tendered)}`));
    row('Total credited (USD)', fmtMoney(r.topup_usd), true);
  }
  hr();
  h('CASH DRAWER');
  const k = r.cash;
  // reports closed before multi-currency support only carry USD and ZAR figures
  const by = k.by_currency || [
    { code: 'USD', symbol: '$', float: r.float_usd, expected: k.expected_usd, counted: k.counted_usd, variance: k.variance_usd },
    { code: 'ZAR', symbol: 'R', float: r.float_zar, expected: k.expected_zar, counted: k.counted_zar, variance: k.variance_zar },
  ];
  for (const x of by) row(`Opening float ${x.code}`, `${x.symbol} ${fmtMoney(x.float)}`);
  for (const x of by) row(`Expected ${x.code}`, `${x.symbol} ${fmtMoney(x.expected)}`, true);
  if (by.every((x) => x.counted === null || x.counted === undefined)) {
    c(r.kind === 'Z' ? 'Cash not counted (auto-closed)' : 'Cash not yet counted');
  } else {
    for (const x of by) {
      if (x.counted === null || x.counted === undefined) continue;
      row(`Counted ${x.code}`, `${x.symbol} ${fmtMoney(x.counted)}`); row(`Variance ${x.code}`, signed(x.variance), true);
    }
  }
  if (r.notes) { hr(); h('NOTES'); c(r.notes); }
  hr();
  c(r.kind === 'Z' ? 'End of day report. Retain for your records.' : 'Interim report — not a final Z report.');
  return L;
}

function zHtml(r, autoPrint) {
  const body = lines(r).map((l) => {
    if (l.t === 'hr') return '<hr>';
    if (l.t === 'h') return `<div class="b">${esc(l.s)}</div>`;
    if (l.t === 'c') return `<div class="c${l.bold ? ' b' : ''}">${esc(l.s)}</div>`;
    return `<div class="r${l.bold ? ' b' : ''}"><span>${esc(l.a)}</span><span>${esc(l.b)}</span></div>`;
  }).join('');
  return page({ title: `${r.kind} report ${r.z_number || r.session_id}`, body: `<div class="receipt">${body}</div>`, autoPrint, css: '@page{size:80mm auto;margin:0}' });
}

function draw(doc, r) {
  const m = 10, w = RW - 20;
  doc.fillColor('#000');
  doc.y = 10;
  for (const l of lines(r)) {
    if (l.t === 'hr') { doc.moveDown(0.15); doc.save().moveTo(m, doc.y).lineTo(RW - m, doc.y).dash(2, { space: 2 }).lineWidth(0.5).strokeColor('#000').stroke().restore(); doc.moveDown(0.35); continue; }
    doc.font(l.bold || l.t === 'h' ? 'Helvetica-Bold' : 'Helvetica').fontSize(l.t === 'c' && l.bold ? 9.5 : 8);
    if (l.t === 'r') {
      const y = doc.y;
      doc.text(l.a, m, y, { width: w * 0.55 });
      const bottom = doc.y;
      doc.text(l.b, m + w * 0.55, y, { width: w * 0.45, align: 'right' });
      doc.y = Math.max(bottom, doc.y);
    } else doc.text(l.s, m, doc.y, { width: w, align: l.t === 'c' ? 'center' : 'left' });
  }
  return doc.y + 14;
}

function zPdf(res, r) {
  const probe = new PDFDocument({ size: [RW, 4000], margin: 0 });
  probe.on('data', () => {});
  const h = draw(probe, r);
  probe.end();
  const doc = new PDFDocument({ size: [RW, Math.ceil(h)], margin: 0, info: { Title: `${r.kind} report` } });
  draw(doc, r);
  sendPdf(res, `${r.kind.toLowerCase()}-report-${r.z_number || 'session-' + r.session_id}.pdf`, doc);
}

module.exports = { zHtml, zPdf };
