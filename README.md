# EngineCube

EngineCube includes a speedcubing timer, algorithm drills, scramble generation, and online 3×3 duels. A friendly challenge starts from a username or challenge link. Ranked matchmaking pairs players within 50 Elo and starts each account at 100 Elo. Unranked matchmaking works without a camera and leaves Elo unchanged.

## Run locally

Install dependencies with `npm ci` on Node.js 22. Run `npm run server` and `npm run dev` in separate terminals, then open the URL shown by Vite. The local account database is `.data/enginecube.sqlite`.

## Deploy on Render

Use the Node web service in [render.yaml](render.yaml). The service serves the app, account API, and WebSocket relays from the same HTTPS origin.

To enable account play on Render Free, create a fresh Turso database. In the Render service’s Environment settings, set `TURSO_DATABASE_URL` to the database URL and `TURSO_AUTH_TOKEN` to a write-capable token scoped to that database. Save and deploy. EngineCube creates the account and match tables on startup. The hosted database starts with its own accounts and ratings. [Turso plans](https://turso.tech/pricing) · [Render environment settings](https://render.com/docs/configure-environment-variables)

If the Render service has a persistent disk instead, set `ENGINECUBE_ACCOUNT_DB` to an absolute file path on the disk, such as `/var/data/enginecube.sqlite`. Before either database is configured, the timer, trainer, and casual room-code duels are available. [Render persistent disks](https://render.com/docs/disks)

After deploy, verify that `/health` returns `ok: true` and `/api/account` returns HTTP 200. Use two separate browser profiles to register, play a friendly duel, and join the ranked queue. Test the camera check on a phone over HTTPS. Restart the service once and confirm those accounts and ratings are still available.

The account database holds usernames, salted password hashes, sessions, ratings, and ranked results. Keep it and its backups private. For ranked camera checks, video is processed on the player’s device and the server receives the resulting motion metrics.
