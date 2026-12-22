# The disclosed price click and the results script

Part of the landing-page stack (`WAITLIST_ENABLED`, "Landing-page stack" in [AGENTS.md](../AGENTS.md)). A waitlist
counts interest; it can't say whether anyone would pay. The price click adds plans with a monthly price and a "Choose
plan" button. A click is counted, then a dialog says plainly that nothing is for sale and offers the waitlist. The
results script reads the counts against the pass mark in the page's test plan.

Decided: Zach, 2026-12-21 (demand item B1, `autonomy/docs/research/2026-12-demand-side-comparison.md`, section 3 and
rows B1 and B2). The design follows Smoketest's fake door.

## Turn it on

Set `PRICE_CLICK_PLANS` in the environment's `vars` in `wrangler.jsonc`: `"Name:price"` pairs, comma separated, the
price in US dollars a month.

```jsonc
"WAITLIST_ENABLED": "true",
"CHECKOUT_ENABLED": "false",
"PRICE_CLICK_PLANS": "Solo:19,Crew:49.50",
```

- One to four plans; names up to 40 characters, each different; prices above zero with at most two decimals.
- The price click is on only while `WAITLIST_ENABLED` is `"true"`. With it off, the plans are ignored.
- `CHECKOUT_ENABLED` must be `"false"`. While plans are set, the app refuses to serve with checkout on (a
  `config.invalid` 500 naming `PRICE_CLICK_PLANS`). The dialog promises nothing is for sale, so nothing on the site
  may sell.
- `""` turns it off: no plan cards, and `POST /price-click` answers 404.
- Changing a name or a price starts a new count: counts are kept by day, plan name and price.

Write the plans, their prices and the click target into the test plan before the page goes out.

## What the visitor sees

Above the waitlist form there's a "Plans" section, with a card for each plan: the name, "$19 a month", and a
"Choose plan" button. After a click a dialog opens:

> **Solo isn't available yet**
>
> Thanks for choosing Solo. _App name_ isn't ready yet: nothing is for sale yet, and nothing was charged. We counted
> your click to help decide whether to build it and what to charge.
>
> Join the waitlist to hear when it's ready, and what it will cost.
>
> [Close] [Join the waitlist]

The phrases **"nothing is for sale yet"** and **"nothing was charged"** are fixed (`NOT_FOR_SALE_PHRASES` in
`app/lib/price-click.ts`), so a test plan can quote them; `test/workers/price-click.test.tsx` and the end-to-end
journey `e2e/journeys/invite/price-click.spec.ts` hold both. "Join the waitlist" closes the dialog and puts the
cursor in the waitlist form's email field. The privacy note on the home page gets a "Plans" paragraph while plans
are on.

## What is counted

One click per plan, visitor and UTC day (`app/lib/price-click.server.ts`, tables `price_click` and
`price_click_visitor`).

- **The visitor** is a keyed hash (HMAC with `BETTER_AUTH_SECRET`) of the day, the plan, the network address and the
  browser. No cookie is set, and no address, browser string or email is stored. Hashes are deleted once their day is
  over, on the next click or home page view. Two people on one network with the same browser count once: an
  undercount, the safe direction for a demand test.
- **Not counted:** a filled-in honeypot field, bots (`isbot`), signed-in visitors (the owner and existing accounts),
  more than 20 tries an hour from one network, and more than 300 an hour from everyone. All of these get the same
  answer as a counted click, so scripts learn nothing. A post from another origin gets 403.
- **The owner** sees the counts by day, plan and price under "Price clicks" in `/admin`.

## No payment beside it

Three checks hold the promise:

1. The app refuses `PRICE_CLICK_PLANS` with `CHECKOUT_ENABLED` `"true"` (`parseConfig`).
2. `test/node/price-click-guard.test.ts` runs in CI's test job. It fails when an environment in `wrangler.jsonc` sets
   plans beside checkout, or when the landing page's source has a payment link (Stripe Checkout, Payment Links, the
   customer portal, Stripe.js, PayPal, a link or form to a checkout) or imports the payment code.
   `test/workers/price-click.test.tsx` checks the rendered page the same way.
3. `npm run smoke -- <url>` (CI runs it against the preview after each deploy) fails when the deployed home page
   shows "Choose plan" beside a payment link.

## The results script

`npm run results` prints a test page's counts and compares them with the pass mark from its test plan. It only reads.

```powershell
npm.cmd run results -- --local --signups 25 --clicks 6
```

Against the preview (Zach runs this: it reads the deployed database with `wrangler d1 execute --remote`, SELECTs
only), for the test's dates:

```powershell
npm.cmd run results -- --env preview --signups 25 --clicks 6 --since 2027-01-05 --until 2027-01-19
```

- **Where from** (one of): `--local`, `--env preview` or `--env production`, or `--counts <file>`, a saved JSON file
  such as `{"views": 412, "signups": 30, "clicks": [{"plan": "Solo", "monthlyCents": 1900, "clicks": 3}]}`.
- **Marks** (at least one, each "this many or more"): `--signups`, `--clicks` (all plans together), `--views`.
- **Dates** (optional, UTC days, both inclusive): `--since`, `--until`.
- **One link** (optional): `--utm-source direct-note` counts only the views and sign-ups that came with that
  `?utm_source=`. Use it whenever the pass mark is about one channel: without it, sign-ups from every channel count
  towards the mark. It can't go with `--clicks` (price clicks are stored without a source) or `--counts`.

It prints the page views, the waitlist sign-ups and the price clicks by plan, each rate with a 95% range, then
`PASS` or `FAIL` per mark, then a line starting `Sample-size caveat:`. The word "validated" never appears in its
output: the script removes it, even from a plan name. It exits 0 whether the marks pass or fail (a fail is a result),
2 on bad arguments and 1 when the counts can't be read.

Example, 30 sign-ups against a mark of 25 and 4 clicks against a mark of 6:

```text
Against the pass mark
PASS  Waitlist sign-ups: 30, mark 25 or more
FAIL  Price clicks: 4, mark 6 or more

Sample-size caveat: these are small counts from one page over one period (...)
```
