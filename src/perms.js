/**
 * Permissions. Each role has a set of permissions an administrator can edit, and individual users can have
 * grant/deny overrides on top. The admin role always holds every permission, so it cannot be locked out.
 * Permissions marked `locked` (user, settings and permission management) are admin-only and not assignable.
 */
const { db } = require('./db');

// [key, label, manager default, cashier default]
const GROUPS = [
  ['Point of sale', [
    ['pos.sell', 'Use the POS: open/close own session and make sales', 1, 1],
    ['pos.discount', 'Give discounts (up to the discount limit in Settings)', 1, 1],
    ['pos.discount_unlimited', 'Give discounts above the limit', 1, 0],
    ['sales.invoice', 'Issue fiscal tax invoices', 1, 1],
  ]],
  ['Sales & sessions', [
    ['sales.view', 'View own sales', 1, 1],
    ['sales.view_all', "View all users' sales", 1, 0],
    ['sales.void', 'Void sales', 1, 0],
    ['sessions.view', 'View own sessions & Z reports', 1, 1],
    ['sessions.view_all', "View all users' sessions & Z reports", 1, 0],
    ['sessions.close_others', "Close other users' sessions", 1, 0],
  ]],
  ['Inventory', [
    ['products.view', 'View products and categories', 1, 1],
    ['products.manage', 'Create, edit and delete products and categories', 1, 0],
    ['stock.adjust', 'Adjust stock levels', 1, 0],
    ['stock.movements', 'View the stock movement ledger', 1, 0],
    ['purchases.view', 'View purchase orders and goods received notes', 1, 0],
    ['purchases.manage', 'Create, edit, cancel and close purchase orders', 1, 0],
    ['purchases.receive', 'Receive stock (GRNs)', 1, 0],
  ]],
  ['People', [
    ['customers.view', 'View customers', 1, 1],
    ['customers.manage', 'Create and edit customers', 1, 1],
    ['customers.delete', 'Delete customers', 1, 0],
    ['suppliers.view', 'View suppliers', 1, 0],
    ['suppliers.manage', 'Create, edit and delete suppliers', 1, 0],
  ]],
  ['Dashboard & reports', [
    ['dashboard.financials', 'See profit and stock value on the dashboard', 1, 0],
    ['reports.view', 'Open the Reports page and financial/stock reports', 1, 0],
  ]],
  ['Administration (administrators only)', [
    ['users.manage', 'Manage users', 0, 0, true],
    ['settings.manage', 'Change system settings', 0, 0, true],
    ['permissions.manage', 'Manage roles and permissions', 0, 0, true],
  ]],
];

const CATALOGUE = GROUPS.flatMap(([group, items]) => items.map(([key, label, m, c, locked]) => ({ key, label, group, manager: !!m, cashier: !!c, locked: !!locked })));
const KEYS = new Set(CATALOGUE.map((p) => p.key));
const ASSIGNABLE = new Set(CATALOGUE.filter((p) => !p.locked).map((p) => p.key));
const ROLES = ['manager', 'cashier']; // editable roles; admin is implicit

function defaultsFor(role) { return CATALOGUE.filter((p) => !p.locked && p[role]).map((p) => p.key); }

function seed() {
  if (db.prepare('SELECT COUNT(*) c FROM role_permissions').get().c > 0) return;
  const ins = db.prepare('INSERT OR IGNORE INTO role_permissions(role, permission) VALUES (?,?)');
  db.transaction(() => ROLES.forEach((r) => defaultsFor(r).forEach((p) => ins.run(r, p))))();
}

function rolePerms(role) {
  return db.prepare('SELECT permission FROM role_permissions WHERE role = ?').all(role).map((r) => r.permission).filter((p) => ASSIGNABLE.has(p));
}
function userOverrides(userId) {
  const o = {};
  for (const r of db.prepare('SELECT permission, granted FROM user_permissions WHERE user_id = ?').all(userId)) if (ASSIGNABLE.has(r.permission)) o[r.permission] = r.granted;
  return o;
}

/** Effective permission set for a user row. */
function effective(user) {
  if (user.role === 'admin') return new Set(KEYS);
  const set = new Set(rolePerms(user.role));
  for (const [p, g] of Object.entries(userOverrides(user.id))) { if (g) set.add(p); else set.delete(p); }
  return set;
}

const can = (user, perm) => {
  if (!user) return false;
  if (!user.perms) user.perms = effective(user);
  return user.perms.has(perm);
};

function setRolePerms(role, perms) {
  if (!ROLES.includes(role)) throw Object.assign(new Error('Only the manager and cashier roles can be edited'), { status: 400 });
  const list = [...new Set(perms)].filter((p) => ASSIGNABLE.has(p));
  db.transaction(() => {
    db.prepare('DELETE FROM role_permissions WHERE role = ?').run(role);
    const ins = db.prepare('INSERT INTO role_permissions(role, permission) VALUES (?,?)');
    list.forEach((p) => ins.run(role, p));
  })();
}

function setUserOverrides(userId, overrides) {
  db.transaction(() => {
    db.prepare('DELETE FROM user_permissions WHERE user_id = ?').run(userId);
    const ins = db.prepare('INSERT INTO user_permissions(user_id, permission, granted) VALUES (?,?,?)');
    for (const [p, v] of Object.entries(overrides || {})) {
      if (!ASSIGNABLE.has(p)) continue;
      if (v === 'grant' || v === 1) ins.run(userId, p, 1); else if (v === 'deny' || v === 0) ins.run(userId, p, 0);
    }
  })();
}

module.exports = { CATALOGUE, ROLES, defaultsFor, seed, rolePerms, userOverrides, effective, can, setRolePerms, setUserOverrides };
