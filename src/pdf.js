const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const { fmtMoney, round2 } = require('./util');

const { methodLabel } = require('./currency');
const METHOD_LABELS = new Proxy({}, { get: (_, k) => methodLabel(String(k)) });   // cash_<code> works for any currency
/** A sale's amount in each non-USD currency at the rates recorded when it was made. */
const sym = (s, code) => (s.currencies && s.currencies[code]) || code;
/** How a sale is shown on its receipt: in the currency it was paid in (USD unless every payment was in one other currency), at the rate recorded for the sale. */
function rview(s) {
  const code = s.currency || 'USD';
  const rate = code === 'USD' ? 1 : ((s.rates || {})[code] || 1);
  const symbol = sym(s, code);
  const conv = (x) => round2(x * rate);
  const fm = (x) => fmtMoney(conv(x));
  const cash = s.change_amount !== null && s.change_amount !== undefined ? s.change_amount : conv(s.change_usd - (s.change_prepaid || 0));
  return { code, rate, symbol, conv, fm, foreign: code !== 'USD', cashChange: cash, prepaidChange: conv(s.change_prepaid || 0) };
}
/**
 * Cash change handed back, in USD and ZAR (on by default; Settings can turn it off). null when there is none or the setting is off.
 * ZAR uses the rate recorded for the sale. Returns [{ code, symbol, amount }] in that order.
 */
function changeBoth(s) {
  if (((s.settings || {}).receipt_change_usd_zar) === '0') return null;
  const usd = round2((s.change_usd || 0) - (s.change_prepaid || 0));
  if (!(usd > 0.004)) return null;
  const rv = rview(s);
  const zr = (s.rates || {}).ZAR || s.zar_rate || 0;
  const zar = rv.code === 'ZAR' ? rv.cashChange : round2(usd * zr);
  return [{ code: 'USD', symbol: '$', amount: rv.code === 'USD' ? rv.cashChange : usd }, { code: 'ZAR', symbol: sym(s, 'ZAR'), amount: zar }];
}
const equivalents = (s) => Object.entries(s.rates || {}).filter(([code]) => code !== 'USD').map(([code, r]) => ({ code, rate: r, symbol: sym(s, code), amount: s.total * r }));
const INK = '#1f2933';
const MUTED = '#6b7280';
const BRAND = '#1d4ed8';

const num = (n) => String(Number(Number(n).toFixed(3)));
const pretty = (s) => String(s || '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

function fmtCell(col, v) {
  if (v === null || v === undefined || v === '') return col.type === 'money' ? '' : '—';
  switch (col.type) {
    case 'money': return fmtMoney(v);
    case 'int': return String(Math.round(v));
    case 'num': return num(v);
    case 'pct': return `${num(v)}%`;
    case 'active': return v ? 'Active' : 'Inactive';
    case 'default': return v ? 'Default' : '';
    case 'method': return METHOD_LABELS[v] || v;
    case 'status': return pretty(v);
    default: return String(v);
  }
}
const isNumeric = (c) => ['money', 'int', 'num', 'pct'].includes(c.type);

function sendPdf(res, filename, doc) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  doc.pipe(res);
  doc.end();
}

/** Generic paginated table report (used for every dataset). */
function tableReport({ res, filename, title, subtitle, filterText, columns, rows, totals, total, settings, user }) {
  const landscape = columns.length > 6;
  const doc = new PDFDocument({ size: 'A4', layout: landscape ? 'landscape' : 'portrait', margin: 36, bufferPages: true, info: { Title: title } });
  const left = 36;
  const usable = doc.page.width - 72;
  const bottom = doc.page.height - 50;
  const totalW = columns.reduce((a, c) => a + (c.w || 1), 0);
  const widths = columns.map((c) => ((c.w || 1) / totalW) * usable);
  const pad = 4;

  doc.font('Helvetica-Bold').fontSize(15).fillColor(BRAND).text(settings.business_name, left, 36);
  doc.font('Helvetica').fontSize(8).fillColor(MUTED).text([settings.business_address, settings.business_phone].filter(Boolean).join('  •  '));
  doc.moveDown(0.6);
  doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(title);
  doc.font('Helvetica').fontSize(8).fillColor(MUTED);
  doc.text(`Generated ${new Date().toLocaleString('en-GB')} by ${user.full_name}`);
  if (subtitle) doc.text(subtitle);
  doc.text(`Filters: ${filterText || 'None'}   •   ${total} record${total === 1 ? '' : 's'}`);
  doc.moveDown(0.6);

  const drawHeader = () => {
    const y = doc.y;
    doc.save().rect(left, y, usable, 18).fill(BRAND).restore();
    let x = left;
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#ffffff');
    columns.forEach((c, i) => {
      doc.text(c.label, x + pad, y + 5, { width: widths[i] - pad * 2, align: isNumeric(c) ? 'right' : 'left', lineBreak: false });
      x += widths[i];
    });
    doc.y = y + 18;
  };

  const drawRow = (cells, { bold = false, shade = false } = {}) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    const h = Math.max(...cells.map((t, i) => doc.heightOfString(t, { width: widths[i] - pad * 2 })), 9) + 6;
    if (doc.y + h > bottom) { doc.addPage(); drawHeader(); }
    const y = doc.y;
    if (shade) doc.save().rect(left, y, usable, h).fill('#f3f4f6').restore();
    let x = left;
    doc.fillColor(INK);
    cells.forEach((t, i) => {
      doc.text(t, x + pad, y + 3, { width: widths[i] - pad * 2, align: isNumeric(columns[i]) ? 'right' : 'left' });
      x += widths[i];
    });
    doc.save().moveTo(left, y + h).lineTo(left + usable, y + h).lineWidth(0.3).strokeColor('#d1d5db').stroke().restore();
    doc.y = y + h;
  };

  drawHeader();
  rows.forEach((r, idx) => drawRow(columns.map((c) => fmtCell(c, r[c.key])), { shade: idx % 2 === 1 }));
  if (!rows.length) {
    doc.font('Helvetica-Oblique').fontSize(9).fillColor(MUTED).text('No records match the selected filters.', left, doc.y + 8);
  }
  if (totals) {
    let first = true;
    drawRow(columns.map((c) => {
      if (totals[c.key] !== undefined && c.sum) return fmtCell(c, round2(totals[c.key]));
      if (first) { first = false; return 'TOTALS'; }
      return '';
    }), { bold: true, shade: true });
  }

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // allow writing in the footer area without triggering a new page
    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED);
    doc.text(`${settings.business_name} — ${title}`, left, doc.page.height - 32, { width: usable / 2, lineBreak: false });
    doc.text(`Page ${i + 1} of ${range.count}`, left + usable / 2, doc.page.height - 32, { width: usable / 2, align: 'right', lineBreak: false });
  }
  sendPdf(res, filename, doc);
}

/* ---------------- 80mm POS receipt ---------------- */
const RW = 226.77; // 80mm in points

function drawReceipt(doc, s) {
  const m = 10;
  const w = RW - m * 2;
  const st = s.settings;
  const rv = rview(s);
  const line = () => { doc.moveDown(0.2); doc.save().moveTo(m, doc.y).lineTo(RW - m, doc.y).dash(2, { space: 2 }).lineWidth(0.5).strokeColor('#000').stroke().restore(); doc.moveDown(0.4); };
  const row = (a, b, opts = {}) => {
    doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.size || 8);
    const y = doc.y;
    doc.text(a, m, y, { width: w * 0.62, align: 'left' });
    const h = doc.y;
    doc.text(b, m + w * 0.62, y, { width: w * 0.38, align: 'right' });
    doc.y = Math.max(h, doc.y);
  };
  doc.fillColor('#000');
  doc.font('Helvetica-Bold').fontSize(11).text(st.business_name, m, 10, { width: w, align: 'center' });
  doc.font('Helvetica').fontSize(7.5);
  [st.business_address, st.business_phone && `Tel: ${st.business_phone}`, st.business_tin && `TIN: ${st.business_tin}`, st.business_vat && `VAT No: ${st.business_vat}`]
    .filter(Boolean).forEach((t) => doc.text(t, m, doc.y, { width: w, align: 'center' }));
  line();
  doc.font('Helvetica-Bold').fontSize(9).text(`${s.copy ? '*** COPY *** ' : ''}${s.status === 'voided' ? 'SALES RECEIPT — VOIDED' : 'SALES RECEIPT'}`, m, doc.y, { width: w, align: 'center' });
  doc.moveDown(0.3);
  row('Receipt #', s.number); if (s.work_area) row('Area', s.work_area, { bold: true }); if (s.order_number) row('Order #', s.order_number, { bold: true }); row('Date', s.created_at); row('Cashier', s.cashier);
  if (s.customer_name) row('Customer', s.customer_name);
  line();
  for (const i of s.items) {
    doc.font('Helvetica').fontSize(8).text(i.name, m, doc.y, { width: w });
    row(`  ${num(i.qty)} x ${rv.fm(i.price)}${i.tax_rate > 0 ? '  [A]' : '  [B]'}`, rv.fm(i.total + i.discount));
  }
  line();
  row('Subtotal', rv.fm(s.subtotal));
  if (s.discount > 0) row('Discount', `-${rv.fm(s.discount)}`);
  row(`TOTAL (${rv.code})`, `${rv.symbol} ${rv.fm(s.total)}`, { bold: true, size: 10 });
  if (rv.foreign) { row('Total (USD)', `$ ${fmtMoney(s.total)}`); row('Exchange rate', `1 USD = ${num(rv.rate)} ${rv.code}`); }
  else for (const e of equivalents(s)) row(`Total (${e.code} @ ${num(e.rate)})`, `${e.symbol} ${fmtMoney(e.amount)}`);
  line();
  for (const p of s.payments) {
    row(METHOD_LABELS[p.method] + (p.reference ? ` (${p.reference})` : ''), sym(s, p.currency) + ' ' + fmtMoney(p.tendered));
  }
  const both = changeBoth(s);
  if (both) {
    if (!['USD', 'ZAR'].includes(rv.code)) row(`Change (${rv.code})`, `${rv.symbol} ${fmtMoney(rv.cashChange)}`, { bold: true });
    both.forEach((c) => row(`Change (${c.code})`, `${c.symbol} ${fmtMoney(c.amount)}`, { bold: true }));
  } else if (rv.cashChange > 0.004) row(`Change (${rv.code})`, `${rv.symbol} ${fmtMoney(rv.cashChange)}`, { bold: true });
  if (s.change_prepaid > 0) row('Change to prepaid acct', `${rv.symbol} ${fmtMoney(rv.prepaidChange)}${rv.foreign ? ` ($${fmtMoney(s.change_prepaid)})` : ''}`, { bold: true });
  line();
  doc.font('Helvetica').fontSize(7.5).text('Prices include VAT.  [A] = standard rated, [B] = zero rated/exempt', m, doc.y, { width: w, align: 'center' });
  for (const [rate, v] of Object.entries(s.vat)) row(`VAT ${rate}% included`, rv.fm(v.tax));
  if (s.verify) {
    line();
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#000').text('Scan to verify this receipt', m, doc.y, { width: w, align: 'center' });
    doc.moveDown(0.3);
    const qy = doc.y;
    doc.image(s.verify.qr, (RW - 70) / 2, qy, { width: 70 });
    doc.font('Helvetica-Bold').fontSize(8).text(`Code: ${s.verify.code}`, m, qy + 78, { width: w, align: 'center' });
  }
  doc.moveDown(0.5);
  doc.font('Helvetica-Oblique').fontSize(8).text(st.receipt_footer || '', m, doc.y, { width: w, align: 'center' });
  doc.moveDown(0.3);
  doc.font('Helvetica').fontSize(6.5).fillColor(MUTED).text('This is a sales receipt, not a fiscal tax invoice.', m, doc.y, { width: w, align: 'center' });
  const end = doc.y + 12;
  if (s.copy) {   // COPY watermark across the receipt, repeated down its length
    for (let y = 70; y < end - 60; y += 170) {
      // outlined in solid black: thermal printers drop pale grey fills, so the watermark must be real black lines
      doc.save().fillColor('#000').fillOpacity(0.10).strokeColor('#000').strokeOpacity(1).lineWidth(1.4).font('Helvetica-Bold').fontSize(48).rotate(-28, { origin: [RW / 2, y + 20] })
        .text('COPY', 0, y, { width: RW, align: 'center', lineBreak: false, fill: true, stroke: true }).restore();
    }
  }
  return end;
}

async function receiptPdf(res, s, origin, copy) {
  s.copy = !!copy;
  const v = require('./verify').forSale(s, origin);
  s.verify = { code: v.code, qr: await QRCode.toBuffer(v.url, { margin: 0, width: 240, errorCorrectionLevel: 'M' }) };
  const probe = new PDFDocument({ size: [RW, 3000], margin: 0 });
  probe.on('data', () => {});
  const h = drawReceipt(probe, s);
  probe.end();
  const doc = new PDFDocument({ size: [RW, Math.ceil(h)], margin: 0, info: { Title: `Receipt ${s.number}` } });
  drawReceipt(doc, s);
  sendPdf(res, `receipt-${s.number}.pdf`, doc);
}

/* ---------------- A4 fiscal tax invoice ---------------- */
function qrPayload(s) {
  const f = s.invoice;
  return `FTI|${f.number}|${s.settings.business_tin}|${f.created_at}|TOT:${fmtMoney(s.total)}|VAT:${fmtMoney(s.tax)}|VC:${f.verification_code}`;
}

async function invoicePdf(res, s) {
  const f = s.invoice;
  const st = s.settings;
  const qr = await QRCode.toBuffer(qrPayload(s), { margin: 1, width: 220 });
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Fiscal Tax Invoice ${f.number}` } });
  const left = 40;
  const W = doc.page.width - 80;

  doc.font('Helvetica-Bold').fontSize(18).fillColor(BRAND).text('FISCAL TAX INVOICE', left, 40, { width: W, align: 'right' });
  doc.font('Helvetica-Bold').fontSize(14).fillColor(INK).text(st.business_name, left, 40, { width: W / 2 });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED);
  [st.business_address, st.business_phone && `Tel: ${st.business_phone}`, st.business_email, st.business_tin && `TIN: ${st.business_tin}`, st.business_vat && `VAT Reg No: ${st.business_vat}`]
    .filter(Boolean).forEach((t) => doc.text(t, left, doc.y, { width: W / 2 }));
  const metaY = 66;
  doc.font('Helvetica').fontSize(9).fillColor(INK);
  [['Invoice No', f.number], ['Date', f.created_at], ['Sale / Receipt', s.number], ['Fiscal Day', f.fiscal_day || '—'], ['Device Serial', f.device_serial || '—']]
    .forEach(([k, v], i) => {
      doc.font('Helvetica-Bold').text(k, left + W / 2, metaY + i * 13, { width: 100, align: 'left' });
      doc.font('Helvetica').text(String(v), left + W / 2 + 100, metaY + i * 13, { width: W / 2 - 100, align: 'right' });
    });

  doc.y = Math.max(doc.y, metaY + 5 * 13) + 14;
  const bY = doc.y;
  doc.save().rect(left, bY, W, 62).fill('#f3f4f6').restore();
  doc.font('Helvetica-Bold').fontSize(9).fillColor(INK).text('BILL TO', left + 8, bY + 6);
  doc.font('Helvetica').fontSize(9);
  doc.text(f.buyer_name || 'Walk-in customer', left + 8, bY + 19);
  const bl = [f.buyer_address, f.buyer_tin && `TIN: ${f.buyer_tin}`, f.buyer_vat && `VAT No: ${f.buyer_vat}`].filter(Boolean).join('   •   ');
  doc.fillColor(MUTED).text(bl || '', left + 8, bY + 32, { width: W - 16 });
  doc.y = bY + 76;

  const cols = [
    { l: 'Description', w: 0.42, a: 'left' }, { l: 'Qty', w: 0.08, a: 'right' }, { l: 'Unit price', w: 0.14, a: 'right' },
    { l: 'VAT %', w: 0.1, a: 'right' }, { l: 'VAT', w: 0.12, a: 'right' }, { l: 'Total (incl.)', w: 0.14, a: 'right' },
  ];
  const drawTH = () => {
    const y = doc.y;
    doc.save().rect(left, y, W, 18).fill(BRAND).restore();
    let x = left;
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#fff');
    cols.forEach((c) => { doc.text(c.l, x + 4, y + 5, { width: W * c.w - 8, align: c.a, lineBreak: false }); x += W * c.w; });
    doc.y = y + 18;
  };
  drawTH();
  s.items.forEach((i, idx) => {
    const vals = [`${i.name}\nSKU: ${i.sku}`, num(i.qty), fmtMoney(i.price), `${num(i.tax_rate)}%`, fmtMoney(i.tax), fmtMoney(i.total)];
    doc.font('Helvetica').fontSize(8.5);
    const h = Math.max(doc.heightOfString(vals[0], { width: W * cols[0].w - 8 }), 10) + 8;
    if (doc.y + h > doc.page.height - 200) { doc.addPage(); drawTH(); }
    const y = doc.y;
    if (idx % 2) doc.save().rect(left, y, W, h).fill('#f9fafb').restore();
    let x = left;
    doc.fillColor(INK);
    vals.forEach((v, k) => { doc.text(v, x + 4, y + 4, { width: W * cols[k].w - 8, align: cols[k].a }); x += W * cols[k].w; });
    doc.y = y + h;
  });
  doc.save().moveTo(left, doc.y).lineTo(left + W, doc.y).lineWidth(0.5).strokeColor('#9ca3af').stroke().restore();

  // totals block
  if (doc.y > doc.page.height - 220) doc.addPage();
  const ty = doc.y + 10;
  const tx = left + W * 0.55;
  const tw = W * 0.45;
  let y = ty;
  const trow = (a, b, bold) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 9).fillColor(INK);
    doc.text(a, tx, y, { width: tw * 0.6 }); doc.text(b, tx + tw * 0.6, y, { width: tw * 0.4, align: 'right' });
    y += bold ? 18 : 14;
  };
  trow('Subtotal (incl. VAT)', fmtMoney(s.subtotal));
  if (s.discount > 0) trow('Discount', `-${fmtMoney(s.discount)}`);
  for (const [rate, v] of Object.entries(s.vat)) {
    trow(`Taxable value @ ${rate}%`, fmtMoney(v.net));
    trow(`VAT @ ${rate}%`, fmtMoney(v.tax));
  }
  trow('Total VAT', fmtMoney(s.tax));
  trow('TOTAL DUE (USD)', fmtMoney(s.total), true);
  for (const e of equivalents(s)) trow(`${e.code} equivalent @ ${num(e.rate)}`, `${e.symbol} ${fmtMoney(e.amount)}`);

  // payments + QR on the left
  let py = ty;
  doc.font('Helvetica-Bold').fontSize(9).fillColor(INK).text('PAYMENT', left, py);
  py += 14;
  doc.font('Helvetica').fontSize(8.5);
  for (const p of s.payments) {
    doc.text(`${METHOD_LABELS[p.method]}${p.reference ? ` — ref ${p.reference}` : ''}: ${sym(s, p.currency)}${fmtMoney(p.tendered)}`, left, py, { width: W * 0.5 });
    py = doc.y + 2;
  }
  const invBoth = changeBoth(s);
  if (invBoth) { doc.text(`Change given: ${invBoth.map((c) => `${c.symbol}${c.symbol.length > 1 ? ' ' : ''}${fmtMoney(c.amount)} ${c.code}`).join('  /  ')}`, left, py, { width: W * 0.5 }); py = doc.y + 2; }
  else if (s.change_usd - (s.change_prepaid || 0) > 0.004) { doc.text(`Change given: $${fmtMoney(s.change_usd - s.change_prepaid)}`, left, py); py = doc.y + 2; }
  if (s.change_prepaid > 0) { doc.text(`Change credited to prepaid account: $${fmtMoney(s.change_prepaid)}`, left, py); py = doc.y + 2; }

  const qy = Math.max(y, py) + 16;
  doc.image(qr, left, qy, { width: 80 });
  doc.font('Helvetica-Bold').fontSize(8.5).fillColor(INK).text('Verification code', left + 92, qy + 4);
  doc.font('Courier-Bold').fontSize(11).text(f.verification_code, left + 92, qy + 17);
  doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(
    'Prices include VAT. Goods once sold are not returnable without this invoice.\n' +
    'Validate this invoice with the QR code or verification code.',
    left + 92, qy + 36, { width: W - 92 });
  doc.font('Helvetica-Oblique').fontSize(8).fillColor(MUTED).text(st.receipt_footer || '', left, qy + 96, { width: W, align: 'center' });

  sendPdf(res, `invoice-${f.number}.pdf`, doc);
}

/* ---------------- Purchase order ---------------- */
function purchaseOrderPdf(res, po, settings) {
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Purchase Order ${po.number}` } });
  const left = 40, W = doc.page.width - 80;
  doc.font('Helvetica-Bold').fontSize(18).fillColor(BRAND).text('PURCHASE ORDER', left, 40, { width: W, align: 'right' });
  doc.font('Helvetica-Bold').fontSize(14).fillColor(INK).text(settings.business_name, left, 40, { width: W / 2 });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(settings.business_address || '', left, doc.y, { width: W / 2 });
  doc.text(settings.business_phone || '', left, doc.y, { width: W / 2 });
  doc.font('Helvetica').fontSize(9).fillColor(INK);
  [['PO No', po.number], ['Date', po.created_at], ['Expected', po.expected_date || '—'], ['Status', pretty(po.status)]].forEach(([k, v], i) => {
    doc.font('Helvetica-Bold').text(k, left + W / 2, 66 + i * 13, { width: 100 });
    doc.font('Helvetica').text(v, left + W / 2 + 100, 66 + i * 13, { width: W / 2 - 100, align: 'right' });
  });
  doc.y = 140;
  doc.font('Helvetica-Bold').fontSize(9).text('SUPPLIER', left, doc.y);
  doc.font('Helvetica').text(po.supplier_name);
  doc.fillColor(MUTED).text([po.supplier_address, po.supplier_phone, po.supplier_email].filter(Boolean).join('  •  '));
  doc.moveDown();
  const cols = [{ l: 'SKU', w: 0.16, a: 'left' }, { l: 'Item', w: 0.38, a: 'left' }, { l: 'Ordered', w: 0.1, a: 'right' }, { l: 'Received', w: 0.1, a: 'right' }, { l: 'Unit cost', w: 0.12, a: 'right' }, { l: 'Line total', w: 0.14, a: 'right' }];
  const th = () => {
    const y = doc.y;
    doc.save().rect(left, y, W, 18).fill(BRAND).restore();
    let x = left;
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#fff');
    cols.forEach((c) => { doc.text(c.l, x + 4, y + 5, { width: W * c.w - 8, align: c.a, lineBreak: false }); x += W * c.w; });
    doc.y = y + 18;
  };
  th();
  po.items.forEach((i, idx) => {
    if (doc.y > doc.page.height - 100) { doc.addPage(); th(); }
    const y = doc.y;
    if (idx % 2) doc.save().rect(left, y, W, 18).fill('#f9fafb').restore();
    const vals = [i.sku, i.name, num(i.qty), num(i.received_qty), fmtMoney(i.cost), fmtMoney(i.qty * i.cost)];
    let x = left;
    doc.font('Helvetica').fontSize(8.5).fillColor(INK);
    vals.forEach((v, k) => { doc.text(v, x + 4, y + 5, { width: W * cols[k].w - 8, align: cols[k].a, lineBreak: false }); x += W * cols[k].w; });
    doc.y = y + 18;
  });
  doc.moveDown();
  doc.font('Helvetica-Bold').fontSize(11).text(`Order total: $${fmtMoney(po.total)}`, left, doc.y, { width: W, align: 'right' });
  if (po.notes) { doc.moveDown().font('Helvetica').fontSize(9).fillColor(MUTED).text(`Notes: ${po.notes}`, left, doc.y, { width: W }); }
  sendPdf(res, `${po.number}.pdf`, doc);
}

module.exports = { sendPdf, RW, tableReport, receiptPdf, invoicePdf, purchaseOrderPdf, qrPayload, METHOD_LABELS, equivalents, sym, fmtCell, rview, changeBoth };
