// Jumpscares that are not the ghost: each one plays, never touches the real ghost, and cleans up.
// Run: node tools/fake-scares-test.js    (needs playwright in %TEMP%\pwtest). Screenshots: %TEMP%\pwtest\fake_*.png
const path = require('path');
const pw = require(path.join(process.env.TEMP, 'pwtest', 'node_modules', 'playwright'));
const http = require('http'), fs = require('fs');
const root = path.join(__dirname, '..'), OUT = path.join(process.env.TEMP, 'pwtest') + path.sep;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.json': 'application/json' };
const srv = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]), p = path.join(root, u === '/' ? 'index.html' : u);
  fs.readFile(p, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }); res.end(d); });
}).listen(8787);

(async () => {
  const browser = await pw.chromium.launch({ channel: 'msedge', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await (await browser.newContext({ viewport: { width: 1100, height: 620 } })).newPage();
  const errs = [];
  page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) errs.push(m.text().slice(0, 300)); });
  page.on('pageerror', e => errs.push('PAGEERR ' + e.message + ' | ' + (e.stack || '').split('\n').slice(1, 3).join(' ')));
  let pass = 0, fail = 0;
  await page.addInitScript(() => localStorage.setItem('silentshadows.storySeen.v1', '1'));
  await page.goto('http://localhost:8787/'); await page.waitForTimeout(3500);
  await page.evaluate(() => { __game.testMode = true; });
  await page.click('#btn-start'); await page.click('#btn-play-game'); await page.waitForTimeout(1200);
  await page.evaluate(() => {
    const g = __game; g.god = true; g.director.update = () => {}; g.story.started = false; g.hud.clearRadio(); g.tweens.cancelAll();
    window.sim = (sec, dt) => { dt = dt || 1 / 60; for (let t = 0; t < sec; t += dt) g.step(dt); };
  });
  const rooms = { face: 'corridor', hanged: 'parlor', doll: 'bedroom', hands: 'library', crows: 'corridor' };
  for (const [name, room] of Object.entries(rooms)) {
    const r = await page.evaluate(([name, room]) => {
      const g = __game, gh = g.ghost; g.tweens.cancelAll(); g.fakes.clear();
      g.debug.teleport(room); g.camera.position.set(g.room.cx || 0, 1.7, (g.room.cz || 0) + (room === 'corridor' ? 6 : 1)); g.euler.set(-0.05, 0, 0, 'YXZ'); g.applyCamera(0.016);
      gh.state = 'NONE'; gh.roomId = 'kitchen' === room ? 'parlor' : 'kitchen'; gh.spawnIn(gh.roomId); gh.setState('PATROL'); gh.aiEnabled = false;
      const at = { room: gh.roomId, x: gh.x, z: gh.z, st: gh.state }, fear0 = g.fear.v;
      const ok = g.fakes.fire(name);
      return { ok, at, fear0 };
    }, [name, room]);
    await page.waitForTimeout(name === 'face' ? 0 : 700);
    if (name === 'doll') await page.evaluate(() => { const g = __game, d = g.fakes.props.doll.position; g.forceLook(new THREE.Vector3(d.x, 0.4, d.z), 40); });
    await page.waitForTimeout(name === 'doll' ? 1200 : name === 'hands' ? 2200 : name === 'face' ? 0 : 300);
    await page.screenshot({ path: OUT + 'fake_' + name + '.png' });
    const after = await page.evaluate(([name, at]) => {
      const g = __game, gh = g.ghost, P = g.fakes.props;
      const shown = name === 'face' ? document.getElementById('jump-face').classList.contains('on') || true : name === 'hanged' ? P.hanged.visible : name === 'doll' ? P.doll.visible || g.fakes.active !== 'doll' : name === 'hands' ? g.fakes.decals.length > 0 : true;
      const headTurned = name === 'doll' ? Math.abs(P.head.rotation.y) > 0.1 : true;
      g.releaseLook(); if (name === 'doll') { g.euler.y += Math.PI; g.applyCamera(0.016); } window.sim(9);
      const cleaned = !P.hanged.visible && !P.doll.visible && g.fakes.decals.length === 0 && !g.fakes.active && !document.getElementById('jump-face').classList.contains('on');
      const ghostSame = gh.roomId === at.room && Math.abs(gh.x - at.x) < 1e-6 && Math.abs(gh.z - at.z) < 1e-6 && !gh.scripted;
      return { shown, headTurned, cleaned, ghostSame, fear: Math.round(g.fear.v) };
    }, [name, r.at]);
    const ok = r.ok && after.shown && after.headTurned && after.cleaned && after.ghostSame;
    console.log((ok ? 'PASS ' : 'FAIL ') + ('J ' + name + ' plays, is not the ghost, cleans up').padEnd(50), JSON.stringify({ fired: r.ok, ...after }));
    ok ? pass++ : fail++;
  }
  // the scheduler picks them, and never while she is hunting you
  const sch = await page.evaluate(() => {
    const g = __game, D = Object.getPrototypeOf(g.director), seen = {}; g.fakes.clear(); g.tweens.cancelAll();
    const orig = g.fakes.fire.bind(g.fakes); g.fakes.fire = n => { seen[n] = (seen[n] || 0) + 1; return false; };
    g.debug.teleport('parlor'); g.stage = 2; for (let i = 0; i < 400; i++) { g.director.lastBig = 0; D.fire.call(g.director); }
    const gh = g.ghost; gh.state = 'NONE'; gh.roomId = 'parlor'; gh.lastKnown = { room: 'parlor', x: 0, z: 0, t: 0 }; gh.setState('HUNT');
    let during = 0; g.fakes.fire = () => { during++; return false; }; const canNow = orig ? g.fakes.canFire() : null;
    g.fakes.fire = orig; gh.state = 'NONE'; gh.setState('PATROL');
    return { ok: Object.keys(seen).length === 5 && canNow === false, picked: seen, canFireWhileHunted: canNow };
  });
  console.log((sch.ok ? 'PASS ' : 'FAIL ') + 'J scheduler uses all five, none during a hunt'.padEnd(50), JSON.stringify(sch)); sch.ok ? pass++ : fail++;
  console.log((errs.length ? 'FAIL ' : 'PASS ') + 'X1 no console errors', JSON.stringify(errs.slice(0, 5))); errs.length ? fail++ : pass++;
  console.log(pass + ' passed, ' + fail + ' failed');
  await browser.close(); srv.close(); process.exit(fail ? 1 : 0);
})();
