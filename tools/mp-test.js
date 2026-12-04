// Multiplayer with a player ghost, end to end: two browsers, the real Node server, fake microphones.
// Run: node tools/mp-test.js
const path = require('path');
const pw = require(path.join(process.env.TEMP, 'pwtest', 'node_modules', 'playwright'));
const { httpServer } = require('../server/server');
const OUT = path.join(process.env.TEMP, 'pwtest') + path.sep, PORT = 8792;
let pass = 0, fail = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name.padEnd(52), info === undefined ? '' : JSON.stringify(info).slice(0, 220)); ok ? pass++ : fail++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
// a background tab gets about one frame a second: bring the page forward, then poll
const tick = (P, sec) => P.evaluate(s => { for (let t = 0; t < s; t += 1 / 30) __game.step(1 / 30); }, sec);
const until = async (P, fn, ms) => { await P.bringToFront(); const end = Date.now() + (ms || 8000); while (Date.now() < end) { if (await P.evaluate(fn)) return true; await P.waitForTimeout(150); } return false; };

httpServer.listen(PORT, '127.0.0.1', async () => {
  const browser = await pw.chromium.launch({ channel: 'msedge', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  const errs = [];
  const open = async (who) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    // a stand-in microphone: a quiet tone from an oscillator (the fake-device switch hangs Edge on some machines)
    await ctx.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => { const ac = new AudioContext(), o = ac.createOscillator(), gn = ac.createGain(), d = ac.createMediaStreamDestination(); gn.gain.value = 0.02; o.connect(gn); gn.connect(d); o.start(); return d.stream; };
    });
    const page = await ctx.newPage();
    page.on('pageerror', e => errs.push(who + ' PAGEERR ' + e.message + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' ')));
    page.on('console', m => { if (m.type() === 'error' && !/404|favicon/.test(m.text())) errs.push(who + ' ' + m.text().slice(0, 240)); });
    console.log('opening', who);
    await page.goto('http://127.0.0.1:' + PORT + '/', { waitUntil: 'domcontentloaded' });
    for (let i = 0; i < 40; i++) { if (await page.evaluate(() => !!window.__game && typeof Lobby !== 'undefined' && Lobby.ready)) break; await page.waitForTimeout(500); }
    console.log('ready', who, await page.evaluate(() => [document.readyState, !!window.__game, typeof Lobby !== 'undefined' && Lobby.ready].join(' ')));
    await page.waitForTimeout(1500);
    await page.evaluate(() => { __game.testMode = true; });
    return page;
  };
  try {
    const A = await open('A'), B = await open('B');
    // ---- menu flow: Start the game -> Single player / Multiplayer -> full-screen multiplayer ----
    await A.click('#btn-start');
    check('Start the game shows Single player and Multiplayer', await A.evaluate(() => !document.getElementById('nav-play').hidden && document.getElementById('nav-main').hidden));
    await A.click('#btn-mp');
    check('Multiplayer opens a full-screen screen', await A.evaluate(() => { const s = document.getElementById('mp-screen'), r = s.getBoundingClientRect(); return !s.hidden && r.width >= innerWidth - 2 && r.height >= innerHeight - 2 && document.getElementById('start-menu').classList.contains('mp-open'); }));
    await A.screenshot({ path: OUT + 'mp_connect.png' });
    await A.fill('#mp-name', 'Alice'); await A.click('#mp-create');
    if (!(await until(A, () => Net.state === 'lobby' && Net.code.length === 5, 15000))) console.log('A not in lobby:', await A.evaluate(() => [Net.state, Net.code, document.getElementById('mp-msg').textContent].join(' | ')));
    const code = await A.evaluate(() => Net.code);
    await B.bringToFront(); await B.click('#btn-start'); await B.click('#btn-mp'); await B.fill('#mp-name', 'Bob'); await B.fill('#mp-code', code); await B.click('#mp-join');
    if (!(await until(B, () => Net.state === 'lobby', 12000))) console.log('B not in lobby:', await B.evaluate(() => [Net.state, document.getElementById('mp-msg').textContent].join(' | ')));
    await until(A, () => Net.roster.length === 2 && Net.roster.every(p => p.voice), 10000);
    const lob = await A.evaluate(() => ({ roster: Net.roster.map(p => [p.name, p.role, p.voice]), voiceOn: VoiceChat.on, toggle: !document.getElementById('mp-voice').hidden }));
    check('voice chat turns on by itself when you join', lob.roster.every(r => r[2]) && lob.voiceOn, lob);
    check('there is no way to switch voice chat off', !lob.toggle && !(await A.evaluate(() => typeof VoiceChat.setMuted === 'function')));
    // ---- roles: start is refused until someone is the ghost ----
    const before = await A.evaluate(() => ({ blocked: document.getElementById('mp-start').classList.contains('blocked'), checks: [...document.querySelectorAll('#mp-checks li')].map(l => (l.className === 'ok' ? '+' : '-') + l.textContent) }));
    check('start is blocked without a ghost', before.blocked, before);
    await B.bringToFront(); await B.click('#mp-role button[data-v="ghost"]');
    await until(A, () => Net.roster.some(p => p.role === 'ghost'), 4000);
    const after = await A.evaluate(() => ({ blocked: document.getElementById('mp-start').classList.contains('blocked'), ghostBtnDisabled: document.querySelector('#mp-role button[data-v="ghost"]').disabled, checks: [...document.querySelectorAll('#mp-checks li')].map(l => (l.className === 'ok' ? '+' : '-') + l.textContent) }));
    check('Bob is the ghost; Alice cannot also be the ghost', !after.blocked && after.ghostBtnDisabled, after);
    await A.screenshot({ path: OUT + 'mp_lobby.png' });
    const pinned = await A.evaluate(() => { const r = document.getElementById('mp-start').getBoundingClientRect(); return { bottom: Math.round(r.bottom), vh: innerHeight }; });
    check('the Start button is on screen without scrolling', pinned.bottom <= pinned.vh, pinned);
    // ---- the night: everyone watches the opening together, no skip ----
    await A.bringToFront(); await A.click('#mp-start');
    await until(A, () => __game.cinema.active, 8000); await until(B, () => __game.cinema.active, 8000);
    const cine = async P => P.evaluate(() => ({ id: __game.cinema.ctx && __game.cinema.ctx.id, t: +(__game.cinema.ctx ? __game.cinema.ctx.t : -1).toFixed(2), skippable: __game.cinema.opts.skippable, skipShown: getComputedStyle(document.getElementById('cine-skip')).display !== 'none', menu: getComputedStyle(document.getElementById('start-menu')).display }));
    const ca = await cine(A), cb = await cine(B);
    check('both players watch the opening at the same time', ca.id === 'opening' && cb.id === 'opening' && Math.abs(ca.t - cb.t) < 1.5, { ca, cb });
    check('multiplayer story cannot be skipped', !ca.skippable && !cb.skippable && !ca.skipShown && !cb.skipShown, { ca, cb });
    await A.keyboard.press('Escape'); await A.keyboard.press('Space'); await A.waitForTimeout(400);
    check('Esc and Space do not skip it', await A.evaluate(() => __game.cinema.active));
    for (const P of [A, B]) await P.evaluate(() => { __game.cinema.ctx.t = __game.cinema.ctx.duration - 0.2; });
    await until(A, () => __game.cinema.atEnd, 5000); await until(B, () => __game.cinema.atEnd, 5000);
    await A.click('#cine-begin'); await B.click('#cine-begin');
    await until(A, () => __game.isPlaying && !__game.cinema.active, 5000); await until(B, () => __game.isPlaying && !__game.cinema.active, 5000);
    const ra = await A.evaluate(() => ({ ghostPlayer: !!__game.isGhostPlayer, puppet: __game.ghost.puppet, ai: __game.ghost.aiEnabled, room: __game.currentRoom }));
    const rb = await B.evaluate(() => ({ ghostPlayer: !!__game.isGhostPlayer, body: document.body.classList.contains('role-ghost'), abilities: document.querySelectorAll('#gp-bar .gp-ab').length, ai: __game.ghost.aiEnabled, puppet: __game.ghost.puppet, room: __game.currentRoom, hidden: __game.ghost.hiddenByScript }));
    check('Alice hunts; her ghost is a puppet, no AI', !ra.ghostPlayer && ra.puppet && !ra.ai, ra);
    check('Bob plays the ghost: powers bar, no AI', rb.ghostPlayer && rb.body && rb.abilities === 5 && !rb.ai && !rb.puppet && rb.hidden, rb);
    // ---- one ghost only: Bob walks into the corridor next to Alice ----
    await B.evaluate(() => { const g = __game; g.switchRoom('corridor', null); g.camera.position.set(0, CONFIG.player.eye, 5.4); g.euler.set(0, Math.PI, 0, 'YXZ'); });
    await A.evaluate(() => { const g = __game; g.flashlightOn = false; g.camera.position.set(0, CONFIG.player.eye, 6.6); g.euler.set(0, 0, 0, 'YXZ'); });
    await tick(B, 0.4); await A.waitForTimeout(400); await tick(A, 0.8);
    const one = await A.evaluate(() => {
      const g = __game, gh = g.ghost, ghosts = []; g.scene.traverse(o => { if (o === gh.group || (g.propGhost && o === g.propGhost.group)) ghosts.push(o.visible); });
      return { room: gh.roomId, x: +gh.x.toFixed(2), z: +gh.z.toFixed(2), visible: gh.group.visible, visibleGhosts: ghosts.filter(Boolean).length, state: gh.state, snapState: gh.snap && gh.snap.s, entering: +gh.entering.toFixed(2), hidden: gh.hiddenByScript, scripted: gh.scripted, cur: g.currentRoom };
    });
    check('Alice sees exactly one ghost, where Bob is', one.room === 'corridor' && Math.abs(one.z - 5.4) < 0.4 && one.visibleGhosts === 1, one);
    await A.screenshot({ path: OUT + 'mp_hunter_sees_ghost.png' }); await B.screenshot({ path: OUT + 'mp_ghost_view.png' });
    // ---- powers: no grab before the hunt; the hunt has a grace period and a cooldown ----
    const g1 = await B.evaluate(() => { GhostPlayer.attack(); return { huntCd: Math.round(GhostPlayer.cd.hunt), grabbedBeforeHunt: !Net.peers.get(Net.roster.find(p => p.name === 'Alice').id).alive }; });
    check('no grab outside a hunt; hunt waits for the grace period', !g1.grabbedBeforeHunt && g1.huntCd > 30, g1);
    await B.evaluate(() => { GhostPlayer.cd.hunt = 0; GhostPlayer.ability('hunt'); });
    await tick(B, 0.3); await A.waitForTimeout(400); await tick(A, 0.3);
    const hunt = await A.evaluate(() => __game.ghost.state);
    const cdAfter = await B.evaluate(() => ({ huntT: +GhostPlayer.huntT.toFixed(1), cd: Math.round(GhostPlayer.cd.hunt), speed: GhostPlayer.speed() }));
    check('Hunt: Alice sees her hunting; it then goes on cooldown', hunt === 'HUNT' && cdAfter.huntT > 8 && cdAfter.cd >= 35 && cdAfter.speed < 5.8, { hunt, cdAfter });
    // a hunter's flashlight stuns her
    await B.bringToFront(); await B.evaluate(() => { GhostPlayer.stunT = 0; GhostPlayer.immuneT = 0; });
    await A.evaluate(() => { Net.toGhost('hit', { kind: 'beam', sec: 2, r: __game.currentRoom }); });
    await B.waitForTimeout(400);
    const stun = await B.evaluate(() => ({ stunT: +GhostPlayer.stunT.toFixed(1), speed: GhostPlayer.speed(), immune: GhostPlayer.immuneT > 0 }));
    check('a flashlight hit stuns her (no movement) and gives her a short immunity', stun.stunT > 1 && stun.speed === 0 && stun.immune, stun);
    await B.evaluate(() => { GhostPlayer.stunT = 0; GhostPlayer.immuneT = 0; GhostPlayer.cd.grab = 0; });
    // Bob grabs Alice
    await B.evaluate(() => { GhostPlayer.huntT = Math.max(GhostPlayer.huntT, 5); GhostPlayer.attack(); });
    await A.waitForTimeout(500); await tick(A, 3.0);
    const dead = await A.evaluate(() => ({ dead: __game.isDead, lives: __game.mpLives, spectating: __game.mpSpectating, propVisible: !!(__game.propGhost && __game.propGhost.group.visible) }));
    check('the ghost player grabs a hunter: she loses a life', dead.dead && dead.lives === 2 && dead.spectating, dead);
    await tick(A, 0.6);
    check('the death stand-in ghost does not stay behind', !(await A.evaluate(() => !!(__game.propGhost && __game.propGhost.group.visible))));
    // ---- the host takes everyone back to the lobby to swap roles ----
    await A.evaluate(() => { const h = __game.hud, orig = h.showModal.bind(h); window.__modalLog = []; h.showModal = el => { window.__modalLog.push(el.id + ' ' + (new Error().stack || '').split('\n').slice(2, 6).map(s => s.trim()).join(' < ')); orig(el); }; });
    await A.evaluate(() => Net.backToLobby());
    await until(A, () => Net.state === 'lobby' && !document.getElementById('mp-screen').hidden, 5000); await until(B, () => Net.state === 'lobby', 5000);
    const back = await B.evaluate(() => ({ ghostPlayer: !!__game.isGhostPlayer, body: document.body.classList.contains('role-ghost'), lobby: !document.getElementById('mp-lobby').hidden, playing: __game.isPlaying }));
    check('Back to the lobby: the night ends for everyone, the room stays', !back.ghostPlayer && !back.body && back.lobby && !back.playing, back);
    const cover = async P => P.evaluate(() => { const b = document.querySelector('#mp-role button[data-v="ghost"]'), r = b.getBoundingClientRect(), top = document.elementFromPoint(r.x + r.width / 2, Math.min(innerHeight - 2, r.y + r.height / 2)); return { y: Math.round(r.y), top: top ? (top.id || top.className || top.tagName) : null }; });
    await B.bringToFront(); await B.click('#mp-role button[data-v="hunter"]', { timeout: 5000 });
    await until(A, () => !document.querySelector('#mp-role button[data-v="ghost"]').disabled, 4000);
    const ca2 = await cover(A);
    console.log('modals shown on A:', JSON.stringify(await A.evaluate(() => window.__modalLog)));
    check('back in the lobby the screen starts at the top', ca2.y > 0 && ca2.top !== null, ca2);
    await A.click('#mp-role button[data-v="ghost"]', { timeout: 5000 });
    await until(A, () => Net.roster.find(p => p.id === Net.id).role === 'ghost', 4000);
    check('roles can be swapped between nights', await A.evaluate(() => Net.roster.find(p => p.id === Net.id).role === 'ghost' && Net.roster.filter(p => p.role === 'ghost').length === 1));
  } catch (e) { fail++; console.log('FAIL', e.message.split('\n')[0]); }
  const real = errs.filter(e => !/getUserMedia|NotAllowed|AudioContext/.test(e));
  check('no console errors', real.length === 0, real.slice(0, 4));
  console.log(pass + ' passed, ' + fail + ' failed');
  await browser.close(); httpServer.close(); process.exit(fail ? 1 : 0);
});
