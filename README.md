# Shana Skin Lab

Product landing pages in Arabic and English, with an owner panel for orders and products. Runs on Cloudflare Workers, with D1 for data and KV for photos and videos.

## Addresses

- `/admin`: owner panel
- `/p/<product>`: one landing page per product. Use this link in ads.
- `/`: all products that are live

## Put it online

1. `npm install`
2. `npx wrangler login`
3. `npx wrangler deploy --secrets-file .env.production`, where that file holds one line: `SETUP_KEY=<a long code you make up>`. Do not commit it.
4. Open `/admin`, enter the setup code, and choose the owner's email and password.

The database tables and two hidden starter products are created on the first visit.

## Forgotten password

Change the `SETUP_KEY` secret in the Cloudflare dashboard, then choose "Forgot your password?" at `/admin` and enter the new code. Orders and products are kept.

## Limits

Photos are made smaller in the browser. Videos can be up to 20 MB. The panel shows the latest 500 orders.

## One-click deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nirob0hossain-a11y/shana-skin-lab)
