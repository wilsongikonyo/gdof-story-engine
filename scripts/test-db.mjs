#!/usr/bin/env node
// Runs the pgTAP files in supabase/tests/database against the LOCAL Supabase
// database (Docker). Each file runs in its own transaction and rolls back.
//
//   npm run test:db
//
// Uses `psql` with DATABASE_URL when it is set (CI), otherwise `docker exec`
// into the local container supabase_db_<project_id>. It refuses any
// DATABASE_URL that is not on localhost, so it can never touch production.
import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const dir = join(process.cwd(), 'supabase', 'tests', 'database');
const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
const databaseUrl = process.env.DATABASE_URL;

if (databaseUrl && !/@(127\.0\.0\.1|localhost)(:\d+)?\//.test(databaseUrl)) {
  console.error('Refusing to run tests against a non-local database.');
  process.exit(2);
}

function run(sql) {
  const args = ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-f', '-'];
  const result = databaseUrl
    ? spawnSync('psql', [databaseUrl, ...args], { input: sql, encoding: 'utf8' })
    : spawnSync('docker', ['exec', '-i', 'supabase_db_' + (process.env.SUPABASE_PROJECT_ID || 'gdof-story-engine'), 'psql', '-U', 'postgres', ...args], { input: sql, encoding: 'utf8' });
  if (result.error) throw result.error;
  return { out: (result.stdout || '') + (result.stderr || ''), code: result.status };
}

let failed = 0;
let passed = 0;
for (const file of files) {
  const { out, code } = run(readFileSync(join(dir, file), 'utf8'));
  const oks = out.split('\n').filter((l) => /^ok \d+/.test(l)).length;
  const bad = out.split('\n').filter((l) => /^not ok \d+|^# Looks like|ERROR:/.test(l));
  passed += oks;
  if (code !== 0 || bad.length) {
    failed += 1;
    console.log('FAIL ' + file + ' (' + oks + ' passed)');
    console.log(out.split('\n').filter((l) => !/^ok \d+/.test(l) && l.trim()).join('\n'));
  } else {
    console.log('ok   ' + file + ' (' + oks + ' assertions)');
  }
}
console.log('\n' + passed + ' assertions passed, ' + failed + ' file(s) failed.');
process.exit(failed ? 1 : 0);
