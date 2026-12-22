import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Accounts } from './accounts.ts';
import { readConfig } from './config.ts';
import { readableCode } from './crypto.ts';
import { Database } from './database.ts';

/** Way back in for someone who controls the server: `node src/reset-password.ts person@example.org`. */
const email = process.argv[2]?.trim().toLowerCase();
const file = join(readConfig().dataDir, 'planar.sqlite');
if (!email || !existsSync(file)) {
  console.error(email ? `No Planar database in ${file}` : 'Usage: node src/reset-password.ts person@example.org');
  process.exit(1);
}
const accounts = new Accounts(new Database(file));
const user = accounts.list().find((person) => person.email === email);
if (!user) {
  console.error('No account uses this email address');
  process.exit(1);
}
const password = readableCode(4);
await accounts.setPassword(user.id, password);
accounts.record('password_reset', { userId: user.id });
console.log(`\n  New password: ${password}\n\n  Every browser of this account was signed out. Change it in Account.\n  Phones stay connected: remove the ones you do not know in Phones.`);
