# Shana Skin Lab

Product landing pages in Arabic and English, with an owner panel for orders and products. Runs on Cloudflare Workers, with D1 for data and KV for photos and videos.

## Addresses

- `/admin`: owner panel
- `/p/<product>`: one landing page per product. Use this link in ads.
- `/p/<product>#order`: the same page with the order form already open
- `/order?n=5`: shown after an order is placed
- `/track`: the customer sees which step the order is at, by private link, or by order number and phone number
- `/admin?order=5`: opens the panel on that one order (owner sign-in needed)
- `/policies`: returns, privacy, terms and complaints, filled in from the panel's Settings
- `/admin/invoice/<order>`: Arabic invoice to print (owner only)
- `/`: all products that are live

## Put it online

Every push to `main` is built and deployed by Cloudflare. `wrangler.jsonc` points at one account's database and media store. To deploy to a different account, remove `database_id` and the KV `id` first.

After the first deploy, add a secret named `SETUP_KEY` (a long code you make up) under Settings, Variables and Secrets. Then open `/admin`, enter that code, and choose the owner's email and password. The owner account cannot be created until the secret is set.

The database tables and two hidden starter products are created on the first visit.

## Forgotten password

Change the `SETUP_KEY` secret in the Cloudflare dashboard, then choose "Forgot your password?" at `/admin` and enter the new code. Orders and products are kept.

## Profit

Set the cost price, selling price, packing and courier cost once under Profit. Each order keeps the costs of the day it was placed, and counts once it is marked delivered. A returned order counts as a loss made of the money kept, both courier trips, packing, and the item's cost if it cannot be sold again. Orders that come by WhatsApp are added under Orders by pasting the customer's message.

## Limits

Photos are made smaller in the browser. Videos can be up to 20 MB. The panel shows the latest 500 orders.
