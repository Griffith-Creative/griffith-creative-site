// Run: node worker/drop.test.ts
// Walks one link through its whole life against a fake key store and a fake Access signer.
import assert from 'node:assert/strict';
import { drop, type DropEnv } from './drop.ts';

const store = new Map<string, { value: string; metadata: any }>();
const team = 'team.example';
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' };
globalThis.fetch = (async () => Response.json({ keys: [jwk] })) as typeof fetch;
const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = async (claims: object) => {
  const body = `${b({ alg: 'RS256', kid: 'k1' })}.${b({ aud: ['aud1'], iss: `https://${team}`, exp: Date.now() / 1000 + 60, ...claims })}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(sig).toString('base64url')}`;
};

const env: DropEnv = {
  ASSETS: { fetch: async (r) => new Response(`page:${new URL(r.url).pathname} closes %CLOSES%`) },
  DROPS: {
    get: async (k) => store.get(k)?.value ?? null,
    put: async (k, value, o) => { assert(o.expiration > Date.now() / 1000); store.set(k, { value, metadata: o.metadata }); },
    delete: async (k) => { store.delete(k); },
    list: async () => ({ keys: [...store].map(([name, v]) => ({ name, metadata: v.metadata })) }),
  },
  DROP_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'),
  ACCESS_TEAM_DOMAIN: team,
  ACCESS_AUD: 'aud1',
};
const origin = 'https://www.example.test';
const call = (path: string, init: RequestInit = {}) => drop(new Request(origin + path, init), env);
const owner = async (path: string, init: RequestInit = {}, claims = {}) =>
  call(path, { ...init, headers: { 'cf-access-jwt-assertion': await token(claims), origin, ...init.headers } });

// the owner page is shut without a good Access signature
assert.equal((await call('/drop/admin/')).status, 404);
assert.equal((await call('/drop/admin/api/links')).status, 404);
assert.equal((await owner('/drop/admin/api/links', {}, { aud: ['other'] })).status, 404);
assert.equal((await owner('/drop/admin/api/links', {}, { exp: 1 })).status, 404);
assert.equal((await call('/drop/admin/', { headers: { 'cf-access-jwt-assertion': (await token({})).slice(0, -4) + 'AAAA' } })).status, 404);
assert.equal((await owner('/drop/admin/')).status, 200);
// a signed-in owner's browser on another site cannot make or delete links
assert.equal((await owner('/drop/admin/api/links', { method: 'POST', headers: { origin: 'https://evil.test' }, body: '{"label":"x","days":7}' })).status, 404);
assert.equal((await owner('/drop/admin/api/links', { method: 'POST', body: '{"label":"","days":7}' })).status, 400);
assert.equal((await owner('/drop/admin/api/links', { method: 'POST', body: '{"label":"x","days":99}' })).status, 400);

// make a link
const made = await (await owner('/drop/admin/api/links', { method: 'POST', body: '{"label":"Wix site key","days":7}' })).json() as any;
assert.match(made.id, /^[\w-]{22}$/);
const link = `/drop/${made.id}/`;

// the client sees the open page with the close date, then sends
const openPage = await call(link);
assert.equal(openPage.status, 200);
assert.match(await openPage.text(), /page:\/drop\/open\/ closes \w+ \d+, \d{4}/);
assert.equal(openPage.headers.get('cache-control'), 'no-store');
assert.equal((await call('/drop/aaaaaaaaaaaaaaaaaaaaaa/')).status, 410); // unknown link reads as closed
const form = (secret: string) => ({ method: 'POST', body: new URLSearchParams({ secret }) });
assert.equal((await call(link, form('   '))).headers.get('location'), origin + link); // empty: back to the form
assert.equal((await call(link, { method: 'POST', body: '{"not":"a form"}' })).status, 303); // a non-form body does not crash
const sent = await call(link, form('s3cret-value\nline two'));
assert.equal(sent.status, 303);
assert.equal(sent.headers.get('location'), origin + '/drop/sent/');

// stored scrambled, and the link is now closed to a second use
assert(!store.get(made.id)!.value.includes('s3cret-value'));
assert.equal((await call(link)).status, 410);
assert.equal((await call(link, form('overwrite'))).status, 410);

// the owner lists, reads, deletes
const { links } = await (await owner('/drop/admin/api/links')).json() as any;
assert.equal(links.length, 1);
assert.equal(links[0].label, 'Wix site key');
assert(links[0].received && !('secret' in links[0]));
assert.equal(((await (await owner(`/drop/admin/api/links/${made.id}`)).json()) as any).secret, 's3cret-value\nline two');
assert.equal((await call(`/drop/admin/api/links/${made.id}`)).status, 404);
assert.equal((await owner(`/drop/admin/api/links/${made.id}`, { method: 'DELETE' })).status, 200);
assert.equal(store.size, 0);

// with the key store or the key missing, the feature is off
assert.equal((await drop(new Request(origin + link), { ...env, DROP_KEY: undefined })).status, 404);
console.log('drop link: all checks pass');
