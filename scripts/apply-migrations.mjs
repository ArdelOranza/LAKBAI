// Apply all supabase/migrations/*.sql files in lexical order via the Supabase CLI.
// Usage:
//   SUPABASE_PROJECT_REF=<ref> SUPABASE_DB_PASSWORD=<pw> node scripts/apply-migrations.mjs
//   (or pass SUPABASE_DB_URL directly; run from repo root)
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';

const DB_URL = process.env.SUPABASE_DB_URL || (() => {
  const projectRef = process.env.SUPABASE_PROJECT_REF;
  const password = process.env.SUPABASE_DB_PASSWORD;
  const poolerHost = process.env.SUPABASE_POOLER_HOST || 'aws-1-eu-west-3.pooler.supabase.com';
  if (!projectRef || !password) {
    console.error('Set SUPABASE_PROJECT_REF and SUPABASE_DB_PASSWORD (or SUPABASE_DB_URL) first.');
    process.exit(1);
  }
  return `postgresql://postgres.${projectRef}:${encodeURIComponent(password)}@${poolerHost}:5432/postgres`;
})();

const migrationsDir = join(process.cwd(), 'supabase', 'migrations');
const files = readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort((a, b) => a.localeCompare(b))
  .map((name) => join(migrationsDir, name));

if (files.length === 0) {
  console.log('No migration files found in supabase/migrations.');
  process.exit(0);
}

const isWin = process.platform === 'win32';
const npxBin = isWin ? 'npx.cmd' : 'npx';

for (const file of files) {
  const label = relative(process.cwd(), file);
  try {
    execFileSync(
      npxBin,
      ['supabase', 'db', 'query', '--db-url', DB_URL, '-f', file],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: isWin }
    );
    console.log('OK  ', label);
  } catch (e) {
    const out = e.stdout || '';
    const msg = (e.stderr || e.message || '').slice(0, 300);
    if (/already exists|duplicate/i.test(out) || /already exists|duplicate/i.test(msg)) {
      console.log('SKIP', label, '(already exists)');
    } else {
      console.error('FAIL', label, '\n    ', msg.replace(/\s+/g, ' '));
      process.exitCode = 1;
    }
  }
}

console.log('migrations finished');
