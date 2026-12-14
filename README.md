# Car soccer: game and online server

Everything here runs from one folder: the game page, the shared simulation, the match engine, the bots
(scripted and self-trained) and the online server.

## Run it

You need Node.js 20 or newer.

```
npm install
npm start
```

Then open http://localhost:8080 in two browser windows (or on two computers on the same network, using this
computer's address). Go to **Drive**, then **Online**: pick a quick match, or type the same private code in each
window. Bots take any seat that is still empty after 8 seconds, or when the host of a private match presses Start.

Without a database the server runs guest-only (quick and private matches). For accounts and ranked play, give it a
Postgres database: `DATABASE_URL=postgres://user:pass@host/db npm start`. It creates its tables on first start.

### Settings (environment variables, all optional)

| Setting | Default | What it does |
|---|---|---|
| `PORT` | 8080 | HTTP and WebSocket port |
| `DATABASE_URL` | none | Postgres for accounts, loadouts, ratings, ranked records, reports |
| `PUBLIC_URL` | none | The site's address (https://...), used in emailed links. Set it in production |
| `RESEND_API_KEY`, `MAIL_FROM` | none | Send confirmation and reset emails through Resend. Without them, links go to the server log |
| `REQUIRE_VERIFIED` | 1 with mail, else 0 | Ranked needs a confirmed email |
| `SECURE_COOKIES` | 0 | Mark the login cookie Secure (set 1 behind HTTPS) |
| `TRUST_PROXY` | 0 | Read the client address and https from `X-Forwarded-For` / `-Proto` (set 1 behind a proxy you control) |
| `WORKERS` | CPU cores, at most 4 and what memory allows (about 150 MB each) | Match threads; rooms are spread over them |
| `MAX_ROOMS` | 400 | Matches at once |
| `QUEUE_WAIT_MS` | 8000 | Quick match: bots fill empty seats after this |
| `BOTS` | pro | Bots in quick and private matches: rookie, pro, allstar or learned |
| `RANKED_MINUTES` | 5 | Ranked match length |
| `KEEP_INPUT_DAYS` | 90 | How long ranked match inputs are kept for review |
| `ALLOWED_ORIGINS` | none | Other origins (comma-separated) that may use a player's login, e.g. the phone app's `capacitor://localhost,https://localhost` |
| `CROSS_SITE_COOKIES` | 0 | Set 1 for the phone app: the login cookie becomes `SameSite=None; Secure` |

## Put it online

Any host that runs a Node process and allows WebSockets works (Railway, Fly.io, Render, a small VPS). Start
command `npm start`, port from `PORT`. Serve it over HTTPS: the page then connects with `wss://` by itself.
One process holds many matches; each 3v3 room uses about 22 KB/s per player.

## Files

| File | What it is |
|---|---|
| index.html | the game page (garage, arena, play, online) |
| carFactory.js, meridian-dome.glb | the supplied cars and map, unchanged |
| meridian-dome-lite.glb | the same map with textures at most 1024 px, for phones and tablets (iPad and iPhone browsers crash on the full one); same geometry and collision data. Made with `npx @gltf-transform/cli resize meridian-dome.glb meridian-dome-lite.glb --width 1024 --height 1024 --vertex-layout separate` |
| sim.js | physics: cars, ball, pads, goals; runs the same in the browser and on the server |
| match.js | the match: countdown, kickoff, clock, goals, replay, overtime, results, modes, training pack |
| bots.js | the scripted bot (Rookie, Pro, All-Star): predicts the ball, picks shots, clears, saves, rotates, kickoffs |
| brain.js, bot-policy.json | the learning bot: observations, the 90-action set, the network and its trained weights |
| rl/ | training: env.js (1v1 environment and rewards), train.mjs (imitation, then PPO self-play), eval.mjs, onnx.mjs |
| net.js | the wire format: inputs, quantized snapshots |
| netclient.js | the player's side: prediction, rollback, smoothing, clock sync |
| server/room.js, server/server.js | one authoritative match; the HTTP and WebSocket server, matchmaking |
| fx.js, audio.js | effects and synthesized sound |
| loadout.js | car customization: paints, colors, rims, race number; checked the same way by page and server |
| perf.js | rendering optimizations (merged meshes, distance detail) and the graphics quality levels |
| server/db.js, server/api.js, server/auth.js | Postgres storage, the account API, passwords, sessions, rate limits, email |
| server/glicko2.js | Glicko-2 ratings |
| server/room-worker.js | a match thread |
| manifest.webmanifest, sw.js, icon-*.png | the installable app (PWA) |
| privacy.html, terms.html | privacy policy and terms (fill in the operator details) |
| capacitor.config.json, tools/build-www.mjs | the Android and iOS apps |
| tools/ | tests, load test, review tool (see below) |

## Tests

`npm test` runs the physics checks, the ball model checks, a full recorded 5-minute bot match and a networked
2v2 over a simulated 100 ms, 1% loss connection. `node tools/test-accounts.mjs` runs the account, ranked and
security checks against a throwaway Postgres (needs the dev dependency embedded-postgres).

## Bots and training

In the page, **Play** has a **Bots** choice: Rookie, Pro, All-Star, or the learning bot (it drives the other team;
your teammates are Pro). Training runs on the CPU with no extra packages:

```
STAGE=bc SAMPLES=120000 EPOCHS=8 node rl/train.mjs      # imitation of the Pro bot, a warm start
STAGE=ppo SECONDS=3600 node rl/train.mjs                # PPO self-play from there; continue with IT0=<last iteration>
POLICY=rl/ckpt/policy.json OPP=scripted:pro N=10 MIN=5 node rl/eval.mjs   # full 5-minute 1v1 matches
cp rl/ckpt/policy.json bot-policy.json                  # use it in the game
node rl/onnx.mjs bot-policy.json rl/policy.onnx         # the same network as ONNX, for onnxruntime-web or -node
```

Checkpoints go to rl/ckpt/ every 10 iterations, and a copy every 50 joins the self-play opponent pool.

## Accounts, ranked and moderation

Players sign up with email and password (Drive → Menu → Online), confirm the email, and can then queue for ranked
1v1, 2v2 or 3v3. Matchmaking pairs the closest ratings and widens the range the longer someone waits; teams are
balanced by rating. Ratings use Glicko-2 (team games: each player against the other team's average). A player who
drops can rejoin their ranked match from the Online menu; one who never returns loses the match.

Every ranked match keeps its inputs, so it can be replayed exactly. Moderation runs from the command line:

```
DATABASE_URL=... node tools/review.mjs reports            # open reports
DATABASE_URL=... node tools/review.mjs match 42           # replay match 42, check its result, show each seat's activity
DATABASE_URL=... node tools/review.mjs verify 50          # check the last 50 ranked matches
DATABASE_URL=... node tools/review.mjs ban 17             # suspend account 17 and log it out (unban to restore)
DATABASE_URL=... node tools/review.mjs close 3 upheld     # mark report 3 handled
```

Players can download their data or delete their account from Online → Your data.

## Install as an app

Served over HTTPS, the game is installable (Add to Home Screen / Install app) and works offline for bots, training
and free play. **Bump `VERSION` in sw.js on every release** so players get the new files.

Phone apps (Capacitor):

```
npm i -D @capacitor/cli @capacitor/core @capacitor/android @capacitor/ios
GAME_SERVER=https://play.example.com node tools/build-www.mjs
npx cap add android && npx cap add ios    # once
npx cap sync && npx cap open android      # build in Android Studio (iOS: Xcode on a Mac)
```

On the server set `ALLOWED_ORIGINS=capacitor://localhost,https://localhost` and `CROSS_SITE_COOKIES=1` so the app's
login works.

## Load test

```
QUEUE_WAIT_MS=120000 npm start                                  # bots never fill seats: every seat is a test player
PLAYERS=500 SECONDS=90 URL=ws://localhost:8080/ws node tools/load-test.mjs
```

It passes when every player gets at least 99% of snapshots within 50 ms of the last. Run the load generator on a
different machine from the server for a true reading. `node tools/bench-room.mjs` shows the CPU cost of one room.

## Launch checklist

Done in this build:
- [x] Accounts with email confirmation and password reset; sessions in HttpOnly cookies; rate limits; CSRF and origin checks
- [x] Ranked 1v1, 2v2, 3v3 with Glicko-2, rejoin after a dropped connection, leaver loss, recorded inputs and a review tool
- [x] Reports, suspensions, data download and account deletion; inputs kept 90 days
- [x] Privacy policy and terms pages (fill in the operator name, contact and country; have them reviewed)
- [x] Installable web app with offline bots and training; phone app config and bundle script
- [x] Rendering: about 145 draw calls and 1.2 M triangles in a 3v3 (from 679 and 2.5 M); quality levels with auto step-down
- [x] Map served brotli-compressed (11 MB instead of 26.5 MB) with ETags

Before opening to the public:
- [ ] A host with HTTPS: `PUBLIC_URL`, `SECURE_COOKIES=1`, `TRUST_PROXY=1` behind its proxy
- [ ] Postgres with backups (daily, kept 14 days); `DATABASE_URL`
- [ ] Email: a Resend account, a verified sending domain (SPF, DKIM), `RESEND_API_KEY`, `MAIL_FROM`
- [ ] Size the game server from the load test on that host (see below), with the load generator on another machine
- [ ] Bump `VERSION` in sw.js for each release
- [ ] Regions: one server per region (e.g. EU, US East, Asia); players pick or are sent to the nearest
- [ ] Store builds: `npx cap add android/ios`, icons and splash, signing keys; age rating questionnaires (IARC on Google Play, App Store age rating); privacy labels matching privacy.html
- [ ] Watch: server log health line (players, rooms, thread load), `node tools/review.mjs verify 50` daily, open reports

### Server sizing (measured)

Room CPU, one core, recorded real play: about 15 ms per second for a 1v1 room, 25 for 2v2, 30 to 60 for 3v3 (more when
cars pile into walls). Memory: about 13 MB per room. On the 2-core machine used for development, with the load
generator on the same machine, 100 concurrent players passed (99.6% of snapshots within 50 ms) and 120 did not.
From those numbers, 500 players need about 6 match-thread cores plus one for the main thread and around 3 GB of
memory: an 8-vCPU, 8 GB server, confirmed with `tools/load-test.mjs` before launch. Starting a room pauses the other
matches on its thread for about 0.1 s while the arena is built; `ARENA_TILES=2` shortens that to about 25 ms for
roughly 15% more CPU.
