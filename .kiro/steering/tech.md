# Tech and conventions

- Plain HTML, CSS and JavaScript. Classic `<script>` tags in `index.html`, no build step, no bundler.
- three.js r128 (`lib/three.min.js`). One WebGL renderer for everything: the menu backdrop and the
  cutscenes swap the scene and camera inside `HorrorGame.animate()`. Never create a second context.
- Server: `server/server.js` (Node 18+, `ws`). It serves the game files and relays multiplayer messages
  at `/ws`. It knows nothing about the game rules except rooms, roles (one ghost) and the start checks.
- Deploy: Render web service (`render.yaml`, `npm start`, health check `/healthz`).
- Script order matters: a file may only use globals defined by files loaded before it.
- Every player-facing string goes through `T()` and needs an entry in `src/i18n/hi.js`.
- Respect the accessibility switches: `access.reduceFlashing`, `access.reduceScares`, subtitles.
- Secrets (voice-generation API keys) live in `.env`, which is git-ignored. They never reach the browser.

## Tests (Playwright lives in `%TEMP%\pwtest`, channel `msedge`)
- `npm run test:server` for the room server.
- `node tools/layout-test.js` (seeded layouts are always solvable), `tools/rules-test.js`,
  `tools/spawn-test.js` (no door arrival is inside furniture), `tools/mp-test.js` (two browsers, one ghost).
