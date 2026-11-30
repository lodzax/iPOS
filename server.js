require('./src/config');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const path = require('path');
require('./src/db');
const { ensureAdmin } = require('./src/auth');
const api = require('./src/routes');

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      'default-src': ["'self'"],
      'script-src': ["'self'"],
      'style-src': ["'self'", "'unsafe-inline'"],
      'img-src': ["'self'", 'data:'],
      'frame-ancestors': ["'none'"],
      'upgrade-insecure-requests': null,
    },
  },
}));
app.use('/api/import', express.json({ limit: '12mb' })); // CSV product lists
app.use(express.json({ limit: '200kb' }));
app.use(cookieParser());
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use('/api', api);
// public receipt verification (the QR code on a receipt opens this); rate-limited, reveals only number/date/total/status of a receipt whose code matches
const verifyLimiter = require('express-rate-limit')({ windowMs: 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false, message: 'Too many attempts. Try again in a minute.' });
app.get('/verify/:number/:code', verifyLimiter, (req, res) => {
  const v = require('./src/verify');
  res.set('Cache-Control', 'no-store').type('html').send(v.page(v.check(req.params.number, req.params.code)));
});
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0, etag: true }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  let status = err.status || 500;
  let message = err.message;
  if (typeof err.code === 'string' && err.code.startsWith('SQLITE_CONSTRAINT')) {
    status = 409;
    if (err.code.includes('UNIQUE')) {
      const col = (err.message.match(/\.(\w+)$/) || [])[1];
      message = `${col ? col.replace(/_/g, ' ') : 'That value'} already exists`;
    } else if (err.code.includes('FOREIGNKEY')) message = 'This record is in use and cannot be changed that way';
    else message = 'The data violates a database constraint';
  } else if (err.type === 'entity.parse.failed') {
    status = 400; message = 'Invalid JSON';
  } else if (status >= 500) {
    console.error(err);
    message = 'Internal server error';
  }
  if (req.path.endsWith('.html') && req.method === 'GET') return res.status(status).type('text').send(message);
  res.status(status).json({ error: message });
});

require('./src/perms').seed();
require('./src/verify').backfill();
ensureAdmin();
const { expireSessions } = require('./src/session');
expireSessions();
setInterval(() => { try { expireSessions(); } catch (e) { console.error(e); } }, 60 * 1000).unref();
const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, process.env.HOST || '0.0.0.0', () => console.log(`Inventory & POS running on http://localhost:${PORT}`));
