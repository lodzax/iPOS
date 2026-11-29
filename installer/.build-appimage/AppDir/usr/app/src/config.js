/**
 * Optional config file (KEY=VALUE per line) named by INVENTORY_CONFIG; used by the Windows installer so
 * non-technical users can change the port without touching environment variables. Real environment
 * variables win, and only the keys below are honoured.
 */
const fs = require('fs');

const ALLOWED = new Set(['PORT', 'HOST', 'TRUST_PROXY', 'TZ', 'JWT_SECRET']);
const file = process.env.INVENTORY_CONFIG;
if (file && fs.existsSync(file)) {
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(raw);
    if (!m || raw.trim().startsWith('#') || !ALLOWED.has(m[1]) || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
}
