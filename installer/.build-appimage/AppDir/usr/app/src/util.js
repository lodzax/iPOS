class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// toPrecision(12) strips binary noise first, so 2.3 * 1.15 (= 2.6449999999999996) rounds to 2.65 like a calculator would
const round2 = (n) => Math.round(Number((Number(n) * 100).toPrecision(12))) / 100;

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Validate and normalise a request body against a field spec.
 * spec: { field: { type: 'string'|'number'|'int'|'bool'|'enum'|'email', required, max, min, values, default, label } }
 */
function clean(spec, body) {
  const out = {};
  const errs = [];
  body = body || {};
  for (const [key, s] of Object.entries(spec)) {
    const label = s.label || key;
    let v = body[key];
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
      if (s.required) errs.push(`${label} is required`);
      out[key] = s.default !== undefined ? s.default : null;
      continue;
    }
    switch (s.type) {
      case 'number':
      case 'int': {
        v = Number(v);
        if (!Number.isFinite(v)) { errs.push(`${label} must be a number`); break; }
        if (s.type === 'int' && !Number.isInteger(v)) { errs.push(`${label} must be a whole number`); break; }
        if (s.min !== undefined && v < s.min) errs.push(`${label} must be at least ${s.min}`);
        if (s.max !== undefined && v > s.max) errs.push(`${label} must be at most ${s.max}`);
        out[key] = v;
        break;
      }
      case 'bool':
        out[key] = v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0;
        break;
      case 'enum':
        if (!s.values.includes(v)) errs.push(`${label} must be one of: ${s.values.join(', ')}`);
        out[key] = v;
        break;
      case 'date':
        v = String(v).trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) errs.push(`${label} must be a valid date`);
        out[key] = v;
        break;
      case 'email':
        v = String(v).trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) errs.push(`${label} is not a valid email`);
        out[key] = v;
        break;
      default:
        v = String(v).trim();
        if (v.length > (s.max || 500)) errs.push(`${label} is too long`);
        out[key] = v;
    }
  }
  if (errs.length) throw new HttpError(400, errs.join('; '));
  return out;
}

const crypto = require('crypto');
/** Random password that is easy to read aloud and type: no I/l/1/O/0 look-alikes and no punctuation. */
function friendlyPassword(len = 12) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  return Array.from({ length: len }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
}

const asyncH = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const fmtMoney = (n) =>
  Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

module.exports = { friendlyPassword, HttpError, round2, esc, clean, asyncH, fmtMoney };
