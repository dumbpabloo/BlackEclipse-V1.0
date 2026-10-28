import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = process.env.ECLIPSE_DB || resolve(root, 'data', 'eclipse.db');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const destination = process.argv[2] || resolve(root, 'backups', `eclipse-${stamp}.db`);

mkdirSync(dirname(destination), { recursive: true });

const db = new DatabaseSync(source);
db.exec('PRAGMA busy_timeout = 5000;');
db.exec(`VACUUM INTO '${destination.replace(/'/g, "''")}'`);
db.close();

process.stdout.write(`${destination}\n`);
