// Arrival spots: walking through any door must never leave you inside furniture. Run: node tools/spawn-test.js
const path = require('path');
const pw = require(path.join(process.env.TEMP, 'pwtest', 'node_modules', 'playwright'));
const http = require('http'), fs = require('fs');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.json': 'application/json' };
const srv = http.createServer((req, res) => { const u = decodeURIComponent(req.url.split('?')[0]), p = path.join(root, u === '/' ? 'index.html' : u); fs.readFile(p, (e, d) => { if (e) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }); res.end(d); }); }).listen(8791);
(async () => {
  const browser = await pw.chromium.launch({ channel: 'msedge', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } }); const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.goto('http://localhost:8791/'); await page.waitForTimeout(3000);
  await page.evaluate(() => { __game.testMode = true; });
  await page.click('#btn-start'); await page.click('#btn-play-game'); await page.waitForTimeout(800);
  const res = await page.evaluate(() => {
    const g = __game, out = { bad: [], seeds: 0, doors: 0 };
    g.god = true; g.ghost.aiEnabled = false;
    for (let s = 0; s < 25; s++) {
      g.newRun('SPAWN' + s); g.isPlaying = true; out.seeds++;
      Object.values(g.world.doors).forEach(d => {
        if (!d.pair || d.def.kind === 'fake') return; out.doors++;
        const sp = d.spawn, room = d.room;
        // the arriving door is snapped open (its leaf has a live collider), exactly as in switchRoom
        d.snap(true);
        const blocked = room.blocked(sp[0], sp[1], CONFIG.player.radius);
        d.snap(false);
        if (blocked) out.bad.push(s + ':' + d.def.id + '@' + sp.map(v => v.toFixed(2)).join(','));
      });
    }
    // the reported route: corridor -> library (first door on the right) -> nursery, then walk forward
    g.newRun('STUCK1'); g.isPlaying = true; g.unlocked.add('nursery');
    const ln = g.world.doors.l_nursery; ln.lock = null; if (ln.pair) ln.pair.lock = null;
    g.switchRoom('library', g.world.doors.l_corr);
    g.switchRoom('nursery', g.world.doors.n_library);
    const p = g.camera.position, start = { x: p.x, z: p.z }, free = g.canStandAt(p.x, p.z);
    g.keys = { KeyW: true }; for (let i = 0; i < 40; i++) g.updateMovement(0.05); g.keys = {};
    out.nursery = { free, start, moved: +Math.hypot(p.x - start.x, p.z - start.z).toFixed(2), room: g.currentRoom };
    return out;
  });
  const ok = res.bad.length === 0 && res.nursery.free && res.nursery.moved > 1.5;
  console.log((ok ? 'PASS' : 'FAIL') + ' arrival spots clear: ' + res.doors + ' door arrivals over ' + res.seeds + ' seeds, blocked: ' + res.bad.length, res.bad.slice(0, 6).join(' '));
  console.log('nursery from the library:', JSON.stringify(res.nursery));
  console.log('errors', JSON.stringify(errs.slice(0, 4)));
  await browser.close(); srv.close(); process.exit(ok && !errs.length ? 0 : 1);
})().catch(e => { console.log('FAIL', e.message); process.exit(1); });
