const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const fs = require('fs');
const { db, getSecret } = require('./db');
const { HttpError, clean, asyncH, friendlyPassword } = require('./util');
const perms = require('./perms');

const SECRET = getSecret();
const COOKIE = 'inv_token';
const TTL_HOURS = 12;
/** Where a cashier is working. Chosen at sign-in and printed on the receipts they issue, so customers collect from the right place. */
const WORK_AREAS = ['VIP', 'Restaurant A', 'Restaurant B', 'Media'];

const publicUser = (u) => ({
  id: u.id, username: u.username, full_name: u.full_name, role: u.role, must_change: !!u.must_change, work_area: u.work_area || null, permissions: [...(u.perms || perms.effective(u))],
});

/** Populate req.user from the session cookie (401 if missing/invalid). */
function authenticate(req, res, next) {
  const token = req.cookies && req.cookies[COOKIE];
  if (!token) return next(new HttpError(401, 'Not signed in'));
  try {
    const { id, area } = jwt.verify(token, SECRET);
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(id);
    if (!user) return next(new HttpError(401, 'Session expired'));
    user.perms = perms.effective(user);
    user.work_area = user.role === 'cashier' && WORK_AREAS.includes(area) ? area : null;
    req.user = user;
    next();
  } catch {
    next(new HttpError(401, 'Session expired'));
  }
}

const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user.role) ? next() : next(new HttpError(403, 'You do not have permission to do that'));

/** Require every listed permission. */
const requirePerm = (...need) => (req, res, next) =>
  need.every((p) => perms.can(req.user, p)) ? next() : next(new HttpError(403, 'You do not have permission to do that'));

function ensureAdmin() {
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c > 0) return;
  const pwd = process.env.ADMIN_PASSWORD || friendlyPassword();
  db.prepare("INSERT INTO users(username,full_name,password_hash,role,must_change) VALUES ('admin','Administrator',?,'admin',?)")
    .run(bcrypt.hashSync(pwd, 11), process.env.ADMIN_PASSWORD ? 0 : 1);
  if (!process.env.ADMIN_PASSWORD && process.env.INITIAL_PASSWORD_FILE) {
    // installed (Windows) mode: no console to read, so the launcher shows this file once; it is deleted when the password is changed
    fs.writeFileSync(process.env.INITIAL_PASSWORD_FILE, `username: admin\r\npassword: ${pwd}\r\n`, { mode: 0o600 });
  } else if (!process.env.ADMIN_PASSWORD) {
    console.log('\n=====================================================');
    console.log(' First run: administrator account created');
    console.log(`   username: admin`);
    console.log(`   password: ${pwd}   (you must change it at first sign-in)`);
    console.log('=====================================================\n');
  }
}

const router = express.Router();
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: Number(process.env.LOGIN_RATE_LIMIT) || 20, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many login attempts. Try again in 15 minutes.' },
});

router.post('/login', loginLimiter, asyncH(async (req, res) => {
  const { username, password, work_area } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(String(username || ''));
  // compare against a dummy hash when the user is unknown to keep timing similar
  const hash = user ? user.password_hash : '$2a$11$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi';
  const ok = await bcrypt.compare(String(password || ''), hash);
  if (!user || !ok) throw new HttpError(401, 'Invalid username or password');
  // cashiers say where they are working (checked only after the password, so the form does not reveal who is a cashier)
  let area = null;
  if (user.role === 'cashier') {
    if (!WORK_AREAS.includes(work_area)) throw new HttpError(400, 'Select your Restaurant/Work Area');
    area = work_area;
  }
  const token = jwt.sign({ id: user.id, area }, SECRET, { expiresIn: `${TTL_HOURS}h` });
  user.perms = perms.effective(user);
  user.work_area = area;
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'strict', secure: req.secure, maxAge: TTL_HOURS * 3600 * 1000,
  });
  res.json(publicUser(user));
}));

router.get('/work-areas', (req, res) => res.json(WORK_AREAS));

router.post('/logout', (req, res) => {
  res.clearCookie(COOKIE);
  res.json({ ok: true });
});

// Session probe used on page load: answers 200 with null when signed out, so the browser console stays clean.
router.get('/me', (req, res) => authenticate(req, res, (err) => res.json(err ? null : publicUser(req.user))));

router.post('/password', authenticate, asyncH(async (req, res) => {
  const { current, password } = req.body || {};
  if (!(await bcrypt.compare(String(current || ''), req.user.password_hash))) throw new HttpError(400, 'Current password is incorrect');
  checkPassword(password);
  db.prepare('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?').run(bcrypt.hashSync(password, 11), req.user.id);
  if (process.env.INITIAL_PASSWORD_FILE) fs.rmSync(process.env.INITIAL_PASSWORD_FILE, { force: true });
  res.json({ ok: true });
}));

function checkPassword(p) {
  if (typeof p !== 'string' || p.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
}

// ---- user administration (admin only) ----
const users = express.Router();
const userSpec = {
  username: { type: 'string', required: true, max: 40, label: 'Username' },
  full_name: { type: 'string', required: true, max: 100, label: 'Full name' },
  role: { type: 'enum', values: ['admin', ...perms.ROLES], required: true, label: 'Role' },
  active: { type: 'bool', default: 1 },
};
const adminCount = () => db.prepare("SELECT COUNT(*) c FROM users WHERE role='admin' AND active=1").get().c;

users.get('/:id', (req, res) => {
  const u = db.prepare('SELECT id,username,full_name,role,active,created_at FROM users WHERE id=?').get(req.params.id);
  if (!u) throw new HttpError(404, 'User not found');
  res.json(u);
});
users.post('/', (req, res) => {
  const d = clean(userSpec, req.body);
  checkPassword(req.body.password);
  const info = db.prepare('INSERT INTO users(username,full_name,role,active,password_hash,must_change) VALUES (?,?,?,?,?,1)')
    .run(d.username, d.full_name, d.role, d.active, bcrypt.hashSync(req.body.password, 11));
  res.status(201).json({ id: info.lastInsertRowid });
});
users.put('/:id', (req, res) => {
  const d = clean(userSpec, req.body);
  const cur = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
  if (!cur) throw new HttpError(404, 'User not found');
  if (cur.role === 'admin' && cur.active && (d.role !== 'admin' || !d.active) && adminCount() <= 1)
    throw new HttpError(400, 'At least one active administrator is required');
  if (cur.id === req.user.id && !d.active) throw new HttpError(400, 'You cannot deactivate your own account');
  db.prepare('UPDATE users SET username=?, full_name=?, role=?, active=? WHERE id=?').run(d.username, d.full_name, d.role, d.active, cur.id);
  if (req.body.password) {
    checkPassword(req.body.password);
    db.prepare('UPDATE users SET password_hash=?, must_change=1 WHERE id=?').run(bcrypt.hashSync(req.body.password, 11), cur.id);
  }
  res.json({ ok: true });
});

users.get('/:id/permissions', (req, res) => {
  const u = db.prepare('SELECT id, username, full_name, role FROM users WHERE id = ?').get(req.params.id);
  if (!u) throw new HttpError(404, 'User not found');
  res.json({ user: u, role_permissions: u.role === 'admin' ? [] : perms.rolePerms(u.role), overrides: perms.userOverrides(u.id), effective: [...perms.effective(u)], catalogue: perms.CATALOGUE });
});
users.put('/:id/permissions', (req, res) => {
  const u = db.prepare('SELECT id, role FROM users WHERE id = ?').get(req.params.id);
  if (!u) throw new HttpError(404, 'User not found');
  if (u.role === 'admin') throw new HttpError(400, 'Administrators always have every permission');
  perms.setUserOverrides(u.id, req.body && req.body.overrides);
  res.json({ ok: true, effective: [...perms.effective(u)] });
});

module.exports = { authRouter: router, requirePerm, usersRouter: users, authenticate, requireRole, ensureAdmin };
