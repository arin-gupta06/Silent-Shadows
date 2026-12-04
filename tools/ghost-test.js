// Ghost chase and holy water test.
// Run: node tools/ghost-test.js        (needs playwright in %TEMP%\pwtest)
const path = require('path');
const pw = require(path.join(process.env.TEMP, 'pwtest', 'node_modules', 'playwright'));
const http = require('http'), fs = require('fs');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.json': 'application/json' };
const srv = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]), p = path.join(root, u === '/' ? 'index.html' : u);
  fs.readFile(p, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }); res.end(d); });
}).listen(8786);

(async () => {
  const browser = await pw.chromium.launch({ channel: 'msedge', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await (await browser.newContext({ viewport: { width: 1000, height: 600 } })).newPage();
  const errs = [];
  page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) errs.push(m.text().slice(0, 300)); });
  page.on('pageerror', e => errs.push('PAGEERR ' + e.message + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' ')));
  let pass = 0, fail = 0;
  const T = async (name, fn) => {
    try { await page.evaluate(() => window.prep()); const r = await page.evaluate(fn); const ok = r && r.ok !== false; console.log((ok ? 'PASS ' : 'FAIL ') + name.padEnd(58), JSON.stringify(r).slice(0, 330)); ok ? pass++ : fail++; }
    catch (e) { fail++; console.log('FAIL ' + name.padEnd(58), 'THREW', e.message.slice(0, 400)); }
  };
  await page.goto('http://localhost:8786/'); await page.waitForTimeout(3500);
  await page.evaluate(() => { __game.testMode = true; });
  await page.click('#btn-start'); await page.click('#btn-play-game'); await page.waitForTimeout(1200);
  await page.evaluate(() => {
    const g = __game; if (g.cinema.active) g.cinema.finish(true, true);
    g.isPlaying = true; g.director.update = () => {}; g.story.started = false; g.hud.clearRadio();
    window.sim = (sec, dt) => { dt = dt || 1 / 30; for (let t = 0; t < sec; t += dt) g.step(dt); };
    // a fresh, quiet stage for every check: the player in the middle of the corridor, the ghost awake in front of them
    window.prep = () => {
      const gh = g.ghost; g.tweens.cancelAll(); g.scares.busy = false; if (g.scares.saved) g.scares.endScript(false);
      g.isDead = false; g.inputLocked = false; g.god = false; g.flashlightOn = false; g.midnight = false; g.stage = 0; g.cfg = CONFIG.difficulties.normal; g.wards = {};
      g.debug.teleport('corridor'); g.camera.position.set(0, 1.7, 6); g.euler.set(0, 0, 0, 'YXZ'); g.applyCamera(0.016); g.keys = {};
      gh.aiEnabled = true; gh.scripted = false; gh.banishT = 0; gh.state = 'NONE'; gh.roomId = 'corridor'; gh.place(0, 0, Math.PI); gh.setState('PATROL'); gh.dwellT = 99; gh.stunCd = 0; gh.resist = 0; gh.wResist = 0;
    };
  });

  await T('C1 hunt speed never beats most of your sprint (nightmare, midnight, long chase)', () => {
    const g = __game, gh = g.ghost; g.cfg = CONFIG.difficulties.nightmare; g.midnight = true; g.stage = 3; g.god = true;
    gh.lastKnown = { room: 'corridor', x: 0, z: 6, t: 0 }; gh.startHunt(); gh.huntT = 999; gh.tickHunt(1 / 30);
    return { ok: gh.huntSpeedNow <= CONFIG.player.sprint * 0.85 + 1e-6 && gh.huntSpeedNow < CONFIG.player.sprint, speed: +gh.huntSpeedNow.toFixed(2), sprint: CONFIG.player.sprint };
  });
  await T('C2 steady pace: no sudden lunges while she sees you', () => {
    const g = __game, gh = g.ghost; g.god = true; gh.place(0, -6, 0); gh.lastKnown = { room: 'corridor', x: 0, z: 6, t: 0 }; gh.startHunt();
    let worst = 0, sp = 0; for (let i = 0; i < 60; i++) { const x = gh.x, z = gh.z; gh.update(1 / 30); sp = gh.huntSpeedNow; worst = Math.max(worst, Math.hypot(gh.x - x, gh.z - z) / (sp / 30)); }
    return { ok: gh.sees && worst <= 1.02, worstRatio: +worst.toFixed(2), sees: gh.sees };
  });
  await T('C3 she heads for where you are now, not where you were', () => {
    const g = __game, gh = g.ghost; g.god = true; gh.place(0, -4, 0); gh.lastKnown = { room: 'corridor', x: 0, z: 6, t: 0 }; gh.startHunt(); gh.update(1 / 30);
    g.camera.position.set(1.0, 1.7, 4); gh.update(1 / 30);
    const t = gh.path[gh.path.length - 1];
    return { ok: gh.sees && !!t && Math.hypot(t.x - 1.0, t.z - 4) < 0.05, target: t && { x: +t.x.toFixed(2), z: +t.z.toFixed(2) } };
  });
  await T('C4 lost sight: she walks your footsteps (no shortcut)', () => {
    const g = __game, gh = g.ghost; g.god = true; gh.lastKnown = { room: 'corridor', x: 0, z: 6, t: 0 }; gh.startHunt();
    gh.trail = [{ room: 'corridor', x: 0, z: 1 }, { room: 'corridor', x: 0.8, z: 2 }, { room: 'corridor', x: 0.8, z: 3.5 }, { room: 'corridor', x: 0, z: 5 }];
    gh.sees = false; gh.lostT = 0.5; gh.trailDirty = true; gh.lastKnown = { room: 'corridor', x: 0, z: 5, t: 0 };
    gh.updateSight = function () { this.sees = false; this.lostT += 1 / 30; };          // keep her blind for this check
    gh.tickHunt(1 / 30); const p = gh.path.map(q => [+q.x.toFixed(1), +q.z.toFixed(1)]);
    delete gh.updateSight;
    return { ok: p.length >= 3 && p.some(q => q[0] === 0.8 && q[1] === 2) && p.some(q => q[0] === 0.8 && q[1] === 3.5), path: p };
  });
  await T('K1 brushing past with her back to you is not a death', () => {
    const g = __game, gh = g.ghost; gh.lastKnown = { room: 'corridor', x: 0, z: 6, t: 0 }; gh.startHunt();
    gh.place(0, 5.2, Math.PI); gh.checkKills();                                  // 0.8 m away, facing away from you
    return { ok: !g.isDead, dead: g.isDead };
  });
  await T('K2 when she does catch you, she stays where she really is', () => {
    const g = __game, gh = g.ghost; gh.lastKnown = { room: 'corridor', x: 0, z: 6, t: 0 }; gh.startHunt();
    g.euler.set(0, Math.PI, 0, 'YXZ'); g.applyCamera(0.016);                      // you face away: she is behind you
    gh.place(0, 5.1, 0); gh.checkKills();
    const r = { ok: g.isDead && Math.abs(gh.x - 0) < 1e-6 && Math.abs(gh.z - 5.1) < 1e-6, dead: g.isDead, at: { x: +gh.x.toFixed(2), z: +gh.z.toFixed(2) } };
    g.tweens.cancelAll(); g.releaseLook(); return r;
  });
  await T('H1 holy water sprayed at her: frozen for two minutes', () => {
    const g = __game, gh = g.ghost, inv = g.inventory; inv.reset(); const it = inv.makeItem('holywater'); inv.add(it); inv.select(0);
    gh.place(0, 3.5, 0); gh.lastKnown = { room: 'corridor', x: 0, z: 6, t: 0 }; gh.startHunt();
    g.useSelected(); const st0 = gh.state, ch = it.charges, x = gh.x, z = gh.z;
    sim(100); const mid = { st: gh.state, moved: +Math.hypot(gh.x - x, gh.z - z).toFixed(3) };
    g.camera.position.set(0, 1.7, 3.9); sim(1);                                // walk right up to her: safe
    const safe = !g.isDead;
    g.god = true; sim(25); const after = gh.state;
    return { ok: st0 === 'BOUND' && ch === 1 && mid.st === 'BOUND' && mid.moved === 0 && safe && after !== 'BOUND', st0, charges: ch, mid, safe, after };
  });
  await T('H2 a flashlight or a weapon cannot cut the binding short', () => {
    const g = __game, gh = g.ghost; gh.place(0, 3.5, 0); gh.bind(120);
    gh.stun(3); gh.repel(3); const w = gh.weaponHit('bat', 3);
    return { ok: gh.state === 'BOUND' && w === 'reeling' && gh.boundT > 100, st: gh.state, w, left: +gh.boundT.toFixed(1) };
  });
  await T('H3 sprayed into the air (she is behind you): the room is warded', () => {
    const g = __game, gh = g.ghost, inv = g.inventory; inv.reset(); const it = inv.makeItem('holywater'); inv.add(it); inv.select(0);
    g.debug.teleport('parlor'); g.camera.position.set(0, 1.7, 0); g.euler.set(0, 0, 0, 'YXZ'); g.applyCamera(0.016);
    gh.state = 'NONE'; gh.roomId = 'kitchen'; gh.spawnIn('kitchen'); gh.setState('PATROL');
    g.useSelected();
    return { ok: gh.state !== 'BOUND' && g.isWarded('parlor') && it.charges === 1, st: gh.state, warded: g.isWarded('parlor'), charges: it.charges };
  });

  console.log((errs.length ? 'FAIL ' : 'PASS ') + 'X1 no console errors', JSON.stringify(errs.slice(0, 5))); errs.length ? fail++ : pass++;
  console.log(pass + ' passed, ' + fail + ' failed');
  await browser.close(); srv.close(); process.exit(fail ? 1 : 0);
})();
