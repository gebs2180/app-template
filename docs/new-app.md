# Start a new app

From a copy of the template to a deployed preview.
The rules that always apply are in [AGENTS.md](../AGENTS.md). If this file contradicts it, AGENTS.md wins: report it.

## Steps

1. Zach creates the repository from this template on GitHub and clones it.
2. `npm install`, then `npm run new-app -- <slug> "<Display name>" "<One-line description>"`. The slug names the
   Worker, its databases (`<slug>-preview`, `<slug>-production`) and its preview host, `<slug>.autoshed.app`. The
   script also renames the app in `AGENTS.md`, `README.md`, `DESIGN.md` and `docs/deploy.md`.
3. `npm run setup`, `npm run dev`, and check sign-up, the emailed link (in the terminal) and the dashboard. Commit
   the renamed files.
4. Give the app its identity: accent color and voice in `DESIGN.md` and `app/app.css` together (the design-token
   test keeps them in step), and `/impeccable init` for `PRODUCT.md` if you use Impeccable.
5. Deploy the preview by following [docs/deploy.md](deploy.md): exact PowerShell commands for the database,
   the Stripe webhook endpoint (`<APP_URL>/api/stripe/webhook`, events `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
   `checkout.session.expired`, `charge.refunded`, `charge.dispute.closed`), Managed Payments on in test mode,
   the secrets, the deploy and the smoke test. Zach runs every step that changes Cloudflare or Stripe. Email needs no
   step: the `MAIL` binding already names the app.
6. Production follows the same steps with `--env production` and the `:production` scripts, after setting its database
   id and `APP_URL` in `wrangler.jsonc` (and `routes` for its host, added to `scripts/own-hosts.json` too). Live
   Stripe keys and `STRIPE_ALLOW_LIVE_KEYS: "true"` come last, from Zach, at launch.
7. Zach adds a ruleset on `main` that requires the CI jobs `typecheck`, `lint`, `test`, `build` and `e2e` and the
   `owner-paths` and `agent-hold` checks, and creates the labels `owner-approved` and `agent-pr-read`
   ([docs/deploy.md](deploy.md), "Owner-only files"). Then he runs
   `node scripts/check-repo.mjs <repo>` in `C:\Users\chief\projects\autonomy` and fixes what it lists (auto-merge
   allowed, head branches deleted on merge, the required checks, force pushes and deletion blocked). It only reads.
8. An app that is dropped gets torn down: [docs/deploy.md](deploy.md), "Tear down".
