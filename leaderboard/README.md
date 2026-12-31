# World ranking server

A small [Cloudflare Worker](https://developers.cloudflare.com/workers/) with a D1 database that keeps the best 100 runs. The game (`js/leaderboard.js`) hides the ranking whenever this server can't be reached.

## What it stores

For each player on the list: three letters they picked (or ??? if they didn't), their best distance, a random id made by their browser, and the time. No accounts, emails, or IP addresses.

## How fake scores are blocked

- The server signs a ticket when a run starts. A score needs a valid ticket, and each ticket works for one player.
- The T. rex speeds up on a fixed curve, so every distance has a shortest possible time. Scores that arrive sooner are refused.
- The game's debug tools turn ranking off for that run.

This stops casual cheating. Someone who waits out the real time and then sends a made-up score can still get through, because the game runs in the player's own browser.

If you change the speed curve in `js/main.js`, change it in `worker.js` too.

## Set up

```sh
npx wrangler login
npx wrangler d1 create rextinction-scores      # put the database_id it prints into wrangler.toml
npx wrangler d1 execute rextinction-scores --remote --file schema.sql
npx wrangler secret put RUN_SECRET             # any long random text
npx wrangler deploy                            # put the address it prints into js/leaderboard.js
```

## Run locally

```sh
npx wrangler d1 execute rextinction-scores --local --file schema.sql
npx wrangler dev --var RUN_SECRET:test
```

The game connects to it by itself when opened at http://localhost:8080.

## Remove a score

```sh
npx wrangler d1 execute rextinction-scores --remote --command "DELETE FROM scores WHERE name = 'AAA' AND score = 12345"
```
