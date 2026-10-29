/** Sets a new password for a user (default: admin) and prints it.  Usage: npm run reset-admin [-- username] */
require('./config');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { db } = require('./db');

const username = process.argv[2] || 'admin';
const pwd = process.env.NEW_PASSWORD || crypto.randomBytes(9).toString('base64url');
const info = db.prepare('UPDATE users SET password_hash = ?, must_change = 1, active = 1 WHERE username = ?').run(bcrypt.hashSync(pwd, 11), username);
if (!info.changes) {
  console.error(`No user named "${username}". Existing users: ${db.prepare('SELECT username FROM users').all().map((u) => u.username).join(', ') || '(none — just run npm start)'}`);
  process.exit(1);
}
console.log(`\nPassword for "${username}" reset.\n  username: ${username}\n  password: ${pwd}\nYou will be asked to change it at next sign-in.\n`);
