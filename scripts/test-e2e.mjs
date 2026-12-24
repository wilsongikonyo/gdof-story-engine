#!/usr/bin/env node
// Runs tests/e2e against the LOCAL Supabase stack. Reads the local API URL and
// keys from `supabase status` (the local stack's own development keys) and
// refuses to run if the API URL is not on this machine.
import { spawnSync } from 'node:child_process';

const status = spawnSync('npx', ['supabase', 'status', '-o', 'json'], { encoding: 'utf8', shell: process.platform === 'win32' });
let info;
try {
  info = JSON.parse(status.stdout.slice(status.stdout.indexOf('{')));
} catch {
  console.error('Could not read `supabase status`. Start the local stack first (see README, "Local development").');
  process.exit(2);
}
const api = info.API_URL;
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(api || '')) {
  console.error('Refusing to run end-to-end tests: API_URL is not local.');
  process.exit(2);
}
const result = spawnSync('npx', ['vitest', 'run', 'tests/e2e'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    E2E_SUPABASE_URL: api,
    E2E_ANON_KEY: info.ANON_KEY,
    E2E_SERVICE_KEY: info.SERVICE_ROLE_KEY,
  },
});
process.exit(result.status ?? 1);
