// Fixed skillcheck-preview identity; never infer it from untrusted input.
const PREVIEW_REF = 'orbyscrupgnupifzlqxp';
const DIRECT = 'db.' + PREVIEW_REF + '.supabase.co';
const POOLER = /^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$/;

export function previewSmokeConnectionString(raw) {
  const fail = () => { throw new Error('Refusing: not a supported skillcheck-preview database URL'); };
  let url;
  try { url = new URL(raw); } catch { return fail(); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.pathname !== '/postgres'
    || url.hash || !url.password) return fail();
  // Query parameters are interpreted by node-postgres and can override connection
  // options. Accept only the legacy sslmode (removed before supplying our own TLS).
  const params = [...url.searchParams];
  if (params.length && (params.length !== 1 || params[0][0] !== 'sslmode'
    || !['require', 'verify-ca', 'verify-full'].includes(params[0][1]))) return fail();
  const direct = url.hostname === DIRECT && url.username === 'postgres';
  const pool = POOLER.test(url.hostname) && url.username === 'postgres.' + PREVIEW_REF;
  if ((!direct && !pool) || (url.port && url.port !== '5432')) return fail();
  url.search = '';
  return url.href;
}

export function previewSmokeAttemptLimit(raw) {
  if (raw === undefined) return 10;
  if (!/^[0-9]+$/.test(raw)) throw new Error('MAX_ATTEMPTS must be a positive integer');
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error('MAX_ATTEMPTS must be a positive integer');
  return Math.min(n, 10);
}

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function previewSmokeFixtureIds(raw, limit) {
  const ids = typeof raw === 'string' ? raw.split(',').map(id => id.trim().toLowerCase()) : [];
  if (!ids.length || ids.length > limit || new Set(ids).size !== ids.length || !ids.every(id => UUID.test(id))) {
    throw new Error('Provide unique synthetic attempt IDs within the smoke limit');
  }
  return ids;
}

export function previewSmokePassed(expected, summary, errors) {
  return Number.isInteger(expected) && expected > 0 && summary?.completed === expected && summary?.failed === 0 && errors === 0;
}

export const previewSmokeRunnerCompleted = result => result?.status === 'completed';
