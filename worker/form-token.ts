import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from 'cloudflare:workers';

// Abuse controls without a shared store: a signed timestamp on the form (rejects instant
// bot submits and stale replays) plus a per-instance IP throttle. Upgrade path is Turnstile.
// The token is minted by /api/form-token/ (worker/index.ts) so the contact page itself stays a static file.
const SECRET = env.CONTACT_FORM_SECRET ?? env.RESEND_API_KEY ?? 'dev';
const MIN_FILL_MS = 3000;
const MAX_AGE_MS = 2 * 60 * 60 * 1000;

const sign = (ts: number) => createHmac('sha256', SECRET).update(String(ts)).digest('hex');

export const signToken = (ts: number) => `${ts}.${sign(ts)}`;

export const tokenOk = (token: string) => {
  const [tsRaw, sig] = token.split('.');
  const ts = Number(tsRaw);
  if (!ts || !sig) return false;
  const expected = sign(ts);
  if (expected.length !== sig.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return false;
  const age = Date.now() - ts;
  return age >= MIN_FILL_MS && age <= MAX_AGE_MS;
};
