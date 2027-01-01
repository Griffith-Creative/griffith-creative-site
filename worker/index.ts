// The whole site is static files in dist/. This Worker sits in front of them for three jobs:
// the bare domain redirect, the contact form's two endpoints, and the client drop link (worker/drop.ts).
import { contact } from './contact';
import { drop, type DropEnv } from './drop';
import { signToken } from './form-token';

type Env = DropEnv;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === 'griffithcreative.co') {
      url.hostname = 'www.griffithcreative.co';
      return Response.redirect(url.href, 308);
    }
    if (url.pathname === '/api/form-token/') {
      if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });
      return Response.json({ token: signToken(Date.now()) }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (url.pathname === '/api/contact/') {
      if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      return contact(request);
    }
    if (url.pathname.startsWith('/drop/') || url.pathname === '/drop') return drop(request, env);
    return env.ASSETS.fetch(request);
  },
};
