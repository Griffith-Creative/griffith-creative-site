// The whole site is static files in dist/. This Worker sits in front of them for three jobs:
// the bare domain redirect, and the contact form's two endpoints.
import { contact } from './contact';
import { signToken } from './form-token';

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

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
    return env.ASSETS.fetch(request);
  },
};
