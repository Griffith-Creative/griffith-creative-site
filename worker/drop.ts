// Client drop link: Jacob makes a one-time link, the client pastes a key or login into it,
// Jacob reads it on /drop/admin/ and deletes it. Everything lives in one KV namespace whose
// entries carry an expiry, so Cloudflare deletes a link by itself at its close date.
//
// Takes env as an argument (no cloudflare:workers import) so worker/drop.test.ts can run it under Node.

interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts: { expiration: number; metadata: Meta }): Promise<void>;
  delete(key: string): Promise<void>;
  list(): Promise<{ keys: { name: string; metadata?: Meta }[] }>;
}
interface Meta { label: string; created: number; closes: number; received?: number }
interface Rec extends Meta { secret?: string }
export interface DropEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  DROPS?: KV;
  DROP_KEY?: string; // secret: 32 random bytes, base64
  ACCESS_TEAM_DOMAIN?: string; // e.g. example.cloudflareaccess.com
  ACCESS_AUD?: string; // the Access application's audience tag
}

const MAX_SECRET = 10_000;
const MAX_DAYS = 30;
const enc = new TextEncoder();
const b64 = (b: ArrayBuffer | Uint8Array) => Buffer.from(b as ArrayBuffer).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
const notFound = () => new Response('Not found', { status: 404 });
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

// --- encryption at rest: AES-GCM, the link id bound in so a stored value cannot be moved to another link
const aesKey = (env: DropEnv) =>
  crypto.subtle.importKey('raw', unb64(env.DROP_KEY!), 'AES-GCM', false, ['encrypt', 'decrypt']);
async function seal(env: DropEnv, id: string, text: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(id) }, await aesKey(env), enc.encode(text));
  return `${b64(iv)}.${b64(ct)}`;
}
async function unseal(env: DropEnv, id: string, sealed: string) {
  const [iv, ct] = sealed.split('.');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: enc.encode(id) }, await aesKey(env), unb64(ct));
  return new TextDecoder().decode(pt);
}

// --- owner sign-in: Cloudflare Access sits in front of /drop/admin/ and signs each request.
// The Worker checks that signature itself, so the page stays shut even if the Access rule is removed.
let certs: { at: number; keys: (JsonWebKey & { kid: string })[] } | undefined;
async function accessOk(request: Request, env: DropEnv) {
  const jwt = request.headers.get('cf-access-jwt-assertion');
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !jwt) return false;
  try {
    const [h, p, s] = jwt.split('.');
    const part = (x: string) => JSON.parse(Buffer.from(x, 'base64url').toString());
    const header = part(h), payload = part(p);
    if (header.alg !== 'RS256') return false;
    // Refetch hourly, or for a key id not seen yet (Access rotates keys) but at most once a minute,
    // so a stranger sending made-up key ids cannot make the Worker fetch on every request.
    const age = certs ? Date.now() - certs.at : Infinity;
    if (age > 3_600_000 || (age > 60_000 && !certs!.keys.some((k) => k.kid === header.kid))) {
      const res = await fetch(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
      const keys = res.ok ? ((await res.json()) as { keys?: (JsonWebKey & { kid: string })[] }).keys : undefined;
      if (Array.isArray(keys)) certs = { at: Date.now(), keys };
    }
    const jwk = certs?.keys.find((k) => k.kid === header.kid);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const good = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, Buffer.from(s, 'base64url'), enc.encode(`${h}.${p}`));
    return good
      && ([] as string[]).concat(payload.aud).includes(env.ACCESS_AUD)
      && payload.iss === `https://${env.ACCESS_TEAM_DOMAIN}`
      && payload.exp * 1000 > Date.now()
      && (payload.nbf ?? 0) * 1000 <= Date.now() + 60_000;
  } catch {
    return false;
  }
}

// --- pages are static files built by Astro; the Worker only picks which one to send
async function page(env: DropEnv, request: Request, name: string, closes?: number) {
  const res = await env.ASSETS.fetch(new Request(new URL(`/drop/${name}/`, request.url)));
  let html = await res.text();
  if (closes) {
    html = html.replaceAll('%CLOSES%', new Date(closes).toLocaleDateString('en-US', {
      month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles',
    }));
  }
  const headers = new Headers(res.headers);
  for (const h of ['content-length', 'etag', 'content-encoding']) headers.delete(h);
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('Referrer-Policy', 'no-referrer');
  return new Response(html, { status: name === 'closed' ? 410 : 200, headers });
}

const read = async (kv: KV, id: string) => {
  const raw = await kv.get(id);
  return raw ? (JSON.parse(raw) as Rec) : null;
};
const write = (kv: KV, id: string, rec: Rec) => {
  const { secret: _, ...meta } = rec;
  return kv.put(id, JSON.stringify(rec), { expiration: Math.floor(rec.closes / 1000), metadata: meta });
};

async function admin(request: Request, env: DropEnv, kv: KV, path: string[]) {
  if (!(await accessOk(request, env))) return notFound();
  if (path.length === 0) return request.method === 'GET' ? page(env, request, 'admin') : notFound();
  if (path[0] !== 'api' || path[1] !== 'links') return notFound();
  const id = path[2];
  // A cross-site page cannot set this Origin, so it cannot ride the owner's sign-in.
  if (request.method !== 'GET' && request.headers.get('origin') !== new URL(request.url).origin) return notFound();

  if (!id && request.method === 'GET') {
    // ponytail: one list call, 1000 links at most. Page through the cursor if it ever gets near that.
    const { keys } = await kv.list();
    const links = keys.map((k) => ({ id: k.name, ...k.metadata! })).sort((a, b) => b.created - a.created);
    return json({ links });
  }
  if (!id && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { label?: unknown; days?: unknown };
    const label = String(body.label ?? '').trim().slice(0, 80);
    const days = Number(body.days);
    if (!label || !Number.isInteger(days) || days < 1 || days > MAX_DAYS) return json({ error: 'bad input' }, 400);
    const newId = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
    const rec: Rec = { label, created: Date.now(), closes: Date.now() + days * 86_400_000 };
    await write(kv, newId, rec);
    return json({ id: newId, ...rec });
  }
  if (id && request.method === 'GET') {
    const rec = await read(kv, id);
    if (!rec?.secret) return json({ error: 'nothing here' }, 404);
    try {
      return json({ secret: await unseal(env, id, rec.secret) });
    } catch {
      return json({ error: 'cannot decrypt, DROP_KEY changed since this was sent' }, 500);
    }
  }
  if (id && request.method === 'DELETE') {
    await kv.delete(id);
    return json({ ok: true });
  }
  return notFound();
}

export async function drop(request: Request, env: DropEnv): Promise<Response> {
  const kv = env.DROPS;
  if (!kv || !env.DROP_KEY) return notFound(); // not set up: the whole feature is off
  const path = new URL(request.url).pathname.split('/').filter(Boolean).slice(1); // after "drop"
  if (path[0] === 'admin') return admin(request, env, kv, path.slice(1));
  if (path.length !== 1) return notFound();
  if (path[0] === 'sent' && request.method === 'GET') return page(env, request, 'sent');

  const id = path[0];
  const rec = /^[\w-]{22}$/.test(id) ? await read(kv, id) : null;
  const open = rec && !rec.secret && rec.closes - Date.now() > 90_000; // KV refuses an expiry under a minute away
  if (request.method === 'GET') return open ? page(env, request, 'open', rec.closes) : page(env, request, 'closed');
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  if (!open) return page(env, request, 'closed');

  const form = await request.formData().catch(() => null);
  const text = String(form?.get('secret') ?? ''); // stored as pasted, spaces and all
  if (!text.trim() || text.length > MAX_SECRET) return Response.redirect(request.url, 303);
  // ponytail: KV reads can lag a write by up to a minute, so "works once" has a one-minute soft edge: a second
  // submit in that window replaces the first, and a submit just after the owner deletes brings the entry back.
  // Fine for one client pasting one key. For a hard once-only, move the record to a Durable Object.
  await write(kv, id, { ...rec, received: Date.now(), secret: await seal(env, id, text) });
  return Response.redirect(new URL('/drop/sent/', request.url).href, 303);
}
