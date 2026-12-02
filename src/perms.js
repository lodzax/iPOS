/**
 * Permissions. Each role has a set of permissions an administrator can edit, and individual users can have
 * grant/deny overrides on top. The admin role always holds every permission, so it cannot be locked out.
 * Permissions marked `locked` (user, settings and permission management) are admin-only and not assignable.
 */
const { db } = require('./db');

// [key, label, manager default, cashier default, stock controller default, locked]
const GROUPS = [
  ['Point of sale', [
    ['pos.sell', 'Use the POS: open/close own session and make sales', 1, 1, 0],
    ['pos.discount', 'Give discounts (up to the discount limit in Settings)', 1, 1, 0],
    ['pos.discount_unlimited', 'Give discounts above the limit', 1, 0, 0],
    ['sales.invoice', 'Issue fiscal tax invoices', 1, 1, 0],
  ]],
  ['Sales & sessions', [
    ['sales.view', 'View own sales', 1, 1, 0],
    ['sales.view_all', "View all users' sales", 1, 0, 0],
    ['sales.void', 'Void sales', 1, 0, 0],
    ['pricelists.approve', 'Approve the price list chosen when a POS session is opened (by entering their password)', 1, 0, 0],
    ['receipts.verify', 'Verify any receipt by its code and see its full details', 1, 1, 0],
    ['sessions.view', 'View own sessions & Z reports', 1, 1, 0],
    ['sessions.view_all', "View all users' sessions & Z reports", 1, 0, 0],
    ['sessions.close_others', "Close other users' sessions", 1, 0, 0],
  ]],
  ['Inventory', [
    ['products.view', 'View products and categories', 1, 1, 1],
    ['products.manage', 'Create, edit and delete products and categories', 1, 0, 1],
    ['stock.adjust', 'Adjust stock levels', 1, 0, 1],
    ['stock.movements', 'View the stock movement ledger', 1, 0, 1],
    ['purchases.view', 'View purchase orders and goods received notes', 1, 0, 1],
    ['purchases.manage', 'Create, edit, cancel and close purchase orders', 1, 0, 1],
    ['purchases.receive', 'Receive stock (GRNs)', 1, 0, 1],
  ]],
  ['People', [
    ['customers.view', 'View customers', 1, 1, 0],
    ['customers.manage', 'Create and edit customers', 1, 1, 0],
    ['customers.delete', 'Delete customers', 1, 0, 0],
    ['suppliers.view', 'View suppliers', 1, 0, 1],
    ['suppliers.manage', 'Create, edit and delete suppliers', 1, 0, 1],
  ]],
  ['Prepaid accounts', [
    ['prepaid.view', 'View customers\' prepaid balances and statements', 1, 1, 0],
    ['prepaid.topup', 'Open prepaid accounts and take top-ups', 1, 1, 0],
    ['prepaid.pay', 'Accept a prepaid balance as payment at the POS', 1, 1, 0],
    ['prepaid.adjust', 'Make manual corrections to a prepaid balance', 1, 0, 0],
  ]],
  ['Dashboard & reports', [
    ['dashboard.financials', 'See profit and stock value on the dashboard', 1, 0, 0],
    ['reports.view', 'Open the Reports page and financial/stock reports', 1, 0, 1],
  ]],
  ['Kitchen & orders', [
    ['kitchen.view', 'See the Kitchen page and its orders', 1, 1, 0],
    ['kitchen.process', 'Mark orders Processing and Ready for Collection', 1, 0, 0],
    ['kitchen.collect', 'Record what a customer collected (fully or partly)', 1, 1, 0],
  ]],
  ['Administration (administrators only)', [
    ['users.manage', 'Manage users', 0, 0, 0, true],
    ['settings.manage', 'Change system settings', 0, 0, 0, true],
    ['permissions.manage', 'Manage roles and permissions', 0, 0, 0, true],
  ]],
];

const KITCHEN_DEFAULTS = ['kitchen.view', 'kitchen.process'];   // kitchen staff: see and process orders, nothing else
const CATALOGUE = GROUPS.flatMap(([group, items]) => items.map(([key, label, m, c, sc, locked]) => ({ key, label, group, manager: !!m, cashier: !!c, stock_controller: !!sc, kitchen: KITCHEN_DEFAULTS.includes(key), locked: !!locked })));
const KEYS = new Set(CATALOGUE.map((p) => p.key));
const ASSIGNABLE = new Set(CATALOGUE.filter((p) => !p.locked).map((p) => p.key));
const ROLES = ['manager', 'cashier', 'stock_controller', 'kitchen']; // editable roles; admin is implicit
const LATE_PERMS = ['kitchen.view', 'kitchen.process', 'kitchen.collect', 'pricelists.approve', 'receipts.verify', 'prepaid.view', 'prepaid.topup', 'prepaid.pay', 'prepaid.adjust'];
const ROLE_LABELS = { admin: 'Administrator', manager: 'Manager', cashier: 'Cashier', stock_controller: 'Stock Controller', kitchen: 'Kitchen Staff' };

function defaultsFor(role) { return CATALOGUE.filter((p) => !p.locked && p[role]).map((p) => p.key); }

/** Give each role its default permissions once (a role added in a later version is seeded when first seen; edits are never overwritten). */
function seed() {
  const ins = db.prepare('INSERT OR IGNORE INTO role_permissions(role, permission) VALUES (?,?)');
  const mark = db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES (?, '1')");
  db.transaction(() => {
    for (const r of ROLES) {
      const seeded = db.prepare("SELECT 1 FROM settings WHERE key = ?").get('roleseed_' + r)
        || db.prepare('SELECT 1 FROM role_permissions WHERE role = ?').get(r);   // roles from before this marker already have rows
      if (seeded) { mark.run('roleseed_' + r); continue; }
      defaultsFor(r).forEach((p) => ins.run(r, p));
      mark.run('roleseed_' + r);
    }
    // permissions added after a role was first seeded are granted to that role's defaults once, never again
    for (const key of LATE_PERMS) {
      if (db.prepare('SELECT 1 FROM settings WHERE key = ?').get('permseed_' + key)) continue;
      for (const r of ROLES) if (defaultsFor(r).includes(key)) ins.run(r, key);
      mark.run('permseed_' + key);
    }
  })();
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
  if (!ROLES.includes(role)) throw Object.assign(new Error('That role cannot be edited'), { status: 400 });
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

module.exports = { CATALOGUE, ROLES, ROLE_LABELS, defaultsFor, seed, rolePerms, userOverrides, effective, can, setRolePerms, setUserOverrides };
