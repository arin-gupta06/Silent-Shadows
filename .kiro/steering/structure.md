# Project structure

- `index.html`, `css/style.css`, `lib/`, `assets/`: the page, styles, three.js and media.
- `src/core`: config, RNG, cache, small helpers.
- `src/data/world-data.js`: the fixed room and door graph, seeded layout generation and its validation.
- `src/world`: building rooms, doors, item spots, textures, decor.
- `src/gameplay`: ghost model and AI, hiding, items, weapons, power, missions, jumpscares, director.
- `src/story`: narrator lines, puppets, the cinema player and the cutscene scripts.
- `src/net`: multiplayer client (`net.js`), lobby screen, voice chat, the ghost player controller.
- `src/ui`: HUD, menu backdrop, debug panel.
- `src/i18n`: English source strings are the keys; `hi.js` holds Hinglish.
- `server/`: the Node server and its test.
- `tools/`: headless test and screenshot scripts.
