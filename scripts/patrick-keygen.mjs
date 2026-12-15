#!/usr/bin/env node
// Patrick worker key. Generates a 256-bit secret into ~/.patrick/worker-secret (mode 600)
// and prints ONLY the SQL to register its SHA-256 in patrick_worker_keys (migration 450).
// The raw secret never leaves this Mac. Refuses to overwrite an existing secret
// unless --force (revoke the old row: update patrick_worker_keys set revoked_at = now() ...).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const dir = process.env.PATRICK_HOME || path.join(os.homedir(), '.patrick');
const file = path.join(dir, 'worker-secret');
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
if (fs.existsSync(file) && !process.argv.includes('--force')) {
  console.error(`${file} exists; pass --force to replace it`);
  process.exit(2);
}
const secret = crypto.randomBytes(32).toString('hex');
fs.writeFileSync(file, secret + '\n', { mode: 0o600 });
fs.chmodSync(file, 0o600);
const hash = crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
console.log(`insert into patrick_worker_keys(key_sha256) values ('${hash}');`);
