# griffithcreative.co

Marketing site for Griffith Creative. Astro, Tailwind v4, deployed on Cloudflare Workers.

## Stack

- Astro (static output, no adapter). `worker/index.ts` serves the built files, redirects the bare domain to www, and runs the contact form's two endpoints
- Response headers for static files: `public/_headers`. Cloudflare settings: `wrangler.jsonc`
- Tailwind v4 via `@tailwindcss/vite`, tokens in `src/styles/global.css`
- Fonts self-hosted from `public/fonts` (Archivo 800, Inter 400 to 700, IBM Plex Mono 400 and 500)
- Contact form posts to `/api/contact/` (`worker/contact.ts`), which sends via Resend
- Sitemap from `@astrojs/sitemap`, SEO tags from `astro-seo`

## Environment

Set on the Worker (`npx wrangler secret put NAME`), never committed. For local runs put them in `.dev.vars`:

- `RESEND_API_KEY`
- `CONTACT_FORM_SECRET` (signs the form's timestamp; falls back to the Resend key)
- `CONTACT_TO_ADDRESS` (inbox that receives inquiries)
- `CONTACT_FROM_ADDRESS` (verified sender on griffithcreative.co)

## Commands

```
npm install
npm run dev
npm run build
npx wrangler dev      # the built site and the form endpoints, locally
```

## Deploy

`npm run build && npx wrangler deploy`. Nothing deploys on push.

## Layout

- `src/layouts/Base.astro`: head, nav, footer, JSON-LD
- `src/pages/`: one file per route
- `src/assets/work/`: site thumbnails, optimised at build time
- `public/`: icons, fonts, robots, llms.txt
