/** Server-rendered, print-optimised HTML for POS receipts and fiscal tax invoices. */
const QRCode = require('qrcode');
const verify = require('./verify');
const { esc, fmtMoney } = require('./util');
const { METHOD_LABELS, qrPayload, equivalents, sym, rview, changeBoth } = require('./pdf');

const n3 = (n) => String(Number(Number(n).toFixed(3)));

function page({ title, body, css, autoPrint }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><link rel="stylesheet" href="/css/print.css"><style>${css || ''}</style></head>
<body>${body}<div class="noprint bar"><button id="printBtn">Print</button><button id="closeBtn">Close</button></div>
<script src="/js/print.js"${autoPrint ? ' data-auto="1"' : ''}></script></body></html>`;
}

const changeRow = (code, symbol, amt) => `<div class="r b"><span>Change (${esc(code)})</span><span>${esc(symbol)} ${fmtMoney(amt)}</span></div>`;
/** Cash change on the receipt: USD and ZAR by default (plus the sale's own currency when it is another one). */
function changeHtml(s, rv) {
  const both = changeBoth(s);
  if (!both) return rv.cashChange > 0.004 ? changeRow(rv.code, rv.symbol, rv.cashChange) : '';
  return (['USD', 'ZAR'].includes(rv.code) ? '' : changeRow(rv.code, rv.symbol, rv.cashChange)) + both.map((c) => changeRow(c.code, c.symbol, c.amount)).join('');
}

async function receiptHtml(s, autoPrint, origin, copy) {
  const st = s.settings;
  const rv = rview(s);
  const v = verify.forSale(s, origin);
  const qr = await QRCode.toString(v.url, { type: 'svg', margin: 0, width: 96, errorCorrectionLevel: 'M' });
  const rows = s.items.map((i) => `
    <div class="item"><div>${esc(i.name)}</div>
    <div class="r"><span>${n3(i.qty)} x ${rv.fm(i.price)} ${i.tax_rate > 0 ? '[A]' : '[B]'}</span><span>${rv.fm(i.total + i.discount)}</span></div></div>`).join('');
  const pays = s.payments.map((p) => `<div class="r"><span>${esc(METHOD_LABELS[p.method])}${p.reference ? ` (${esc(p.reference)})` : ''}</span><span>${esc(sym(s, p.currency))} ${fmtMoney(p.tendered)}</span></div>`).join('');
  const vat = Object.entries(s.vat).map(([rate, v]) => `<div class="r"><span>VAT ${esc(rate)}% included</span><span>${rv.fm(v.tax)}</span></div>`).join('');
  const wmCount = Math.max(2, Math.ceil((s.items.length * 2 + s.payments.length + 26) / 14));
  const body = `<div class="receipt">${copy ? `<div class="wm" aria-hidden="true">${'<span>COPY</span>'.repeat(wmCount)}</div>` : ''}
    <h1>${esc(st.business_name)}</h1>
    <div class="c small">${esc(st.business_address)}<br>${st.business_phone ? 'Tel: ' + esc(st.business_phone) + '<br>' : ''}
      ${st.business_tin ? 'TIN: ' + esc(st.business_tin) + '<br>' : ''}${st.business_vat ? 'VAT No: ' + esc(st.business_vat) : ''}</div>
    <hr><div class="c b">${copy ? '*** COPY *** ' : ''}SALES RECEIPT${s.status === 'voided' ? ' — VOIDED' : ''}</div>
    <div class="r"><span>Receipt #</span><span>${esc(s.number)}</span></div>
    ${s.work_area ? `<div class="r b"><span>Area</span><span>${esc(s.work_area)}</span></div>` : ''}
    ${s.order_number ? `<div class="r b"><span>Order #</span><span>${esc(s.order_number)}</span></div>` : ''}
    <div class="r"><span>Date</span><span>${esc(s.created_at)}</span></div>
    <div class="r"><span>Cashier</span><span>${esc(s.cashier)}</span></div>
    ${s.customer_name ? `<div class="r"><span>Customer</span><span>${esc(s.customer_name)}</span></div>` : ''}
    <hr>${rows}<hr>
    <div class="r"><span>Subtotal</span><span>${rv.fm(s.subtotal)}</span></div>
    ${s.discount > 0 ? `<div class="r"><span>Discount</span><span>-${rv.fm(s.discount)}</span></div>` : ''}
    <div class="r big"><span>TOTAL (${esc(rv.code)})</span><span>${esc(rv.symbol)} ${rv.fm(s.total)}</span></div>
    ${rv.foreign ? `<div class="r"><span>Total (USD)</span><span>$ ${fmtMoney(s.total)}</span></div><div class="r"><span>Exchange rate</span><span>1 USD = ${n3(rv.rate)} ${esc(rv.code)}</span></div>` : equivalents(s).map((e) => `<div class="r"><span>Total (${esc(e.code)} @ ${n3(e.rate)})</span><span>${esc(e.symbol)} ${fmtMoney(e.amount)}</span></div>`).join('')}
    <hr>${pays}
    ${changeHtml(s, rv)}
    ${s.change_prepaid > 0 ? `<div class="r b"><span>Change to prepaid acct</span><span>${esc(rv.symbol)} ${fmtMoney(rv.prepaidChange)}${rv.foreign ? ` ($${fmtMoney(s.change_prepaid)})` : ''}</span></div>` : ''}
    <hr><div class="c small">Prices include VAT. [A] standard rated, [B] zero rated/exempt</div>${vat}
    <hr><div class="c small b">Scan to verify this receipt</div><div class="qrbox">${qr}</div><div class="c small">Code: <b>${esc(v.code)}</b></div>
    <p class="c i">${esc(st.receipt_footer)}</p>
    <div class="c tiny">This is a sales receipt, not a fiscal tax invoice.</div></div>`;
  return page({ title: `${copy ? 'COPY — ' : ''}Receipt ${s.number}`, body, autoPrint, css: '@page{size:80mm auto;margin:0}' });
}

async function invoiceHtml(s, autoPrint) {
  const st = s.settings;
  const f = s.invoice;
  const qr = await QRCode.toString(qrPayload(s), { type: 'svg', margin: 1, width: 110 });
  const rows = s.items.map((i) => `<tr><td>${esc(i.name)}<div class="muted">SKU ${esc(i.sku)}</div></td><td class="r">${n3(i.qty)}</td>
    <td class="r">${fmtMoney(i.price)}</td><td class="r">${n3(i.tax_rate)}%</td><td class="r">${fmtMoney(i.tax)}</td><td class="r">${fmtMoney(i.total)}</td></tr>`).join('');
  const vat = Object.entries(s.vat).map(([rate, v]) => `<tr><td>Taxable value @ ${esc(rate)}%</td><td class="r">${fmtMoney(v.net)}</td></tr>
    <tr><td>VAT @ ${esc(rate)}%</td><td class="r">${fmtMoney(v.tax)}</td></tr>`).join('');
  const pays = s.payments.map((p) => `<div>${esc(METHOD_LABELS[p.method])}${p.reference ? ` — ref ${esc(p.reference)}` : ''}: ${esc(sym(s, p.currency))}${fmtMoney(p.tendered)}</div>`).join('');
  const body = `<div class="invoice">
    <div class="head"><div><h1>${esc(st.business_name)}</h1><div class="muted">${esc(st.business_address)}<br>${esc(st.business_phone)} ${esc(st.business_email)}<br>
      TIN: ${esc(st.business_tin)}${st.business_vat ? `<br>VAT Reg No: ${esc(st.business_vat)}` : ''}</div></div>
      <div class="meta"><h2>FISCAL TAX INVOICE</h2><table>
        <tr><td>Invoice No</td><td>${esc(f.number)}</td></tr><tr><td>Date</td><td>${esc(f.created_at)}</td></tr>
        <tr><td>Sale / Receipt</td><td>${esc(s.number)}</td></tr><tr><td>Fiscal Day</td><td>${esc(f.fiscal_day || '—')}</td></tr>
        <tr><td>Device Serial</td><td>${esc(f.device_serial || '—')}</td></tr></table></div></div>
    <div class="bill"><b>BILL TO</b><br>${esc(f.buyer_name || 'Walk-in customer')}<div class="muted">${esc(f.buyer_address || '')}
      ${f.buyer_tin ? ` &nbsp;TIN: ${esc(f.buyer_tin)}` : ''}${f.buyer_vat ? ` &nbsp;VAT No: ${esc(f.buyer_vat)}` : ''}</div></div>
    <table class="items"><thead><tr><th>Description</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">VAT %</th><th class="r">VAT</th><th class="r">Total (incl.)</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="foot"><div class="pay"><b>PAYMENT</b>${pays}${(() => { const b = changeBoth(s); return b ? `<div>Change given: ${b.map((c) => `${esc(c.symbol)} ${fmtMoney(c.amount)} ${c.code}`).join(' / ')}</div>` : (s.change_usd - (s.change_prepaid || 0) > 0.004 ? `<div>Change given: $${fmtMoney(s.change_usd - s.change_prepaid)}</div>` : ''); })()}${s.change_prepaid > 0 ? `<div>Change credited to prepaid account: $${fmtMoney(s.change_prepaid)}</div>` : ''}</div>
      <table class="tot"><tr><td>Subtotal (incl. VAT)</td><td class="r">${fmtMoney(s.subtotal)}</td></tr>
      ${s.discount > 0 ? `<tr><td>Discount</td><td class="r">-${fmtMoney(s.discount)}</td></tr>` : ''}${vat}
      <tr><td>Total VAT</td><td class="r">${fmtMoney(s.tax)}</td></tr>
      <tr class="grand"><td>TOTAL DUE (USD)</td><td class="r">${fmtMoney(s.total)}</td></tr>
      ${equivalents(s).map((e) => `<tr><td>${esc(e.code)} equivalent @ ${n3(e.rate)}</td><td class="r">${esc(e.symbol)} ${fmtMoney(e.amount)}</td></tr>`).join('')}</table></div>
    <div class="verify"><div class="qr">${qr}</div><div><b>Verification code</b><div class="code">${esc(f.verification_code)}</div>
      <div class="muted">Prices include VAT. Validate this invoice using the QR code or verification code.</div></div></div>
    <p class="c i muted">${esc(st.receipt_footer)}</p></div>`;
  return page({ title: `Invoice ${f.number}`, body, autoPrint, css: '@page{size:A4;margin:14mm}' });
}

module.exports = { receiptHtml, invoiceHtml, page };
