# fp-gist-proxy

Cloudflare Worker that holds the GitHub Gist PAT and Packiyo API token
server-side, so the browser app (`app.js` etc.) never receives them
directly. It exposes exactly four operations:

- `GET`/`PATCH /gist/e79a142da6ddbc0a77560802db1ce780` → proxies to
  `https://api.github.com/gists/:id`, injecting the real GitHub token.
  Any other gist id is rejected (403) — this is not a general GitHub API proxy.
- `GET`/`POST`/`PATCH /packiyo/*` → proxies to
  `https://fatpossum.app.packiyo.com/api/v1/*`, injecting the real Packiyo
  bearer token.
- `GET /dashboard/summary?key=…` → aggregate order counts for the warehouse
  TV screen (`tv.html`). The TV can't sign in with Google, so this route is
  gated by the `DASHBOARD_KEY` secret instead, and returns counts only — no
  names, addresses or order numbers. Cached for 60 seconds.
- `POST /error-log` → appends a client-reported JS error to
  `fp_error_log.json` in the same gist (capped at the 200 most recent).
  Viewable from Settings → Admin → Error Log in the app. Uses the same
  `GIST_TOKEN` secret as the `/gist/*` route — no separate secret needed.

## Deploy

```sh
cd worker
npx wrangler login
npx wrangler deploy
```

Then set the two secrets (use **newly rotated** values — see below, not the
ones that were previously exposed in `app.js`):

```sh
npx wrangler secret put GIST_TOKEN
npx wrangler secret put PACKIYO_TOKEN
```

`wrangler deploy` prints the Worker's URL
(`https://fp-gist-proxy.<your-subdomain>.workers.dev`). Put that in
`app.js`'s `CONFIG.WORKER_BASE`.

## Before deploying: rotate both credentials

The token values that used to live in `app.js` were shipped to every visitor
of a public GitHub Pages site and are sitting in this repo's git history.
Rotate both before putting the new values into Worker secrets:

- **GitHub**: Settings → Developer settings → Fine-grained tokens → revoke
  the old one, issue a new fine-grained PAT scoped to Gists only if possible.
- **Packiyo**: API settings → regenerate the token.

## Updating a token later

Same as above — `npx wrangler secret put GIST_TOKEN` (or `PACKIYO_TOKEN`)
from this directory. No redeploy of the app itself needed.

## Warehouse TV dashboard

```sh
npx wrangler secret put DASHBOARD_KEY   # any long random string
npx wrangler deploy
```

Then open `https://fatpossumrecords.github.io/fat-possum-inventory/tv.html?key=<that string>`
once on the TV computer (see `TV-SETUP.md` in the repo root). Change the key
to cut off a screen.

The Friday "this week" banner keeps each past week's shipment count in the
`DASH_KV` KV namespace (bound in `wrangler.toml`, key `weeks:YYYY`). On a new
account create it with `npx wrangler kv namespace create DASH_KV` and put the
id it prints in `wrangler.toml`. Add `&week=1` to the summary URL (or the TV
page URL) to see the banner on a day that isn't Friday.

### "Next up" tasks

`GET /dashboard/summary?part=tasks&key=…` feeds the TV's "Next up" panel
(`worker/tv-tasks.js`). The suggestions come from `scripts/tv-tasks.js`, run by
the **Warehouse TV Tasks** GitHub Action about every 30 minutes on weekdays
(it follows the Shipment Notification job, because GitHub skips most scheduled runs) and saved
to `fp_tv_tasks.json` in the Gist; the Worker rechecks each item against live
Packiyo stock.

Customer email counts come from Keeping's MCP server: open unassigned tickets,
plus open ones assigned to the warehouse person. Two secrets:

```sh
npx wrangler secret put KEEPING_TOKEN      # Keeping: Settings > Integrations > MCP, Your account
npx wrangler secret put KEEPING_ASSIGNEE   # that person's full name as it appears in Keeping
```

The token can also change tickets, so the Worker only ever calls
`list_conversations`, and only counts leave it. `?part=keeping-check&key=…` says
what's wrong if the counts are missing. Turning off MCP access in Keeping revokes
the token.
