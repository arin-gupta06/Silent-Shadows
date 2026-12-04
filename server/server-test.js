'use strict';
// Run: npm run test:server   (starts its own server on a random port)
const WebSocket = require('ws');
const { httpServer } = require('./server');

let fails = 0;
const ok = (cond, name) => { if (!cond) { fails++; console.log('FAIL', name); } else console.log('ok  ', name); };
const wait = ms => new Promise(r => setTimeout(r, ms));

function client(port) {
  return new Promise((res, rej) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws'); ws.inbox = []; ws.bin = [];
    ws.on('message', (d, isBin) => { if (isBin) ws.bin.push(Buffer.from(d)); else ws.inbox.push(JSON.parse(d.toString())); });
    ws.on('open', () => res(ws)); ws.on('error', rej);
    ws.say = o => ws.send(JSON.stringify(o));
    ws.last = t => { for (let i = ws.inbox.length - 1; i >= 0; i--) if (ws.inbox[i].t === t) return ws.inbox[i]; return null; };
  });
}

httpServer.listen(0, '127.0.0.1', async () => {
  const port = httpServer.address().port;
  try {
    const host = await client(port); host.say({ t: 'create', name: 'Alice' }); await wait(80);
    const j = host.last('joined'); ok(j && j.host && /^[A-Z2-9]{5}$/.test(j.code), 'host creates a room with a 5-letter code');
    const code = j.code;

    const b = await client(port); b.say({ t: 'join', code: code.toLowerCase(), name: 'Bob<script>' }); await wait(80);
    ok(b.last('joined') && !b.last('joined').host, 'second player joins by code (any case)');
    const lob = host.last('lobby'); ok(lob && lob.players.length === 2, 'lobby lists both players');
    ok(lob.players.find(p => p.name.indexOf('<') < 0), 'names are sanitised');
    ok(new Set(lob.players.map(p => p.avatar)).size === 2, 'each player gets a different avatar');

    const c = await client(port); c.say({ t: 'join', code, name: 'Cara' }); await wait(40);
    const d = await client(port); d.say({ t: 'join', code, name: 'Dev' }); await wait(80);
    ok(host.last('lobby').players.length === 4, 'four players fit');
    const e = await client(port); e.say({ t: 'join', code, name: 'Eve' }); await wait(80);
    ok(e.last('error') && /full/i.test(e.last('error').msg), 'a fifth player is refused');
    const z = await client(port); z.say({ t: 'join', code: 'ZZZZZ', name: 'Zed' }); await wait(60);
    ok(z.last('error') && /No room/i.test(z.last('error').msg), 'wrong code is refused');

    b.say({ t: 'avatar', avatar: host.last('lobby').players.find(p => p.host).avatar }); await wait(60);
    ok(new Set(host.last('lobby').players.map(p => p.avatar)).size === 4, 'a taken avatar cannot be chosen');

    // roles and voice: one ghost, everyone else hunts, and every microphone must be on
    const bId = b.last('joined').you;
    ok(host.last('lobby').players.every(p => p.role === 'hunter' && p.voice === false), 'everyone starts as a hunter with voice off');
    host.say({ t: 'start', seed: 'X' }); await wait(60);
    ok(!host.last('start') && host.last('error') && /ghost/i.test(host.last('error').msg), 'cannot start without a ghost');
    b.say({ t: 'role', role: 'ghost' }); await wait(60);
    ok(host.last('lobby').players.find(p => p.id === bId).role === 'ghost', 'a player can choose to be the ghost');
    c.say({ t: 'role', role: 'ghost' }); await wait(60);
    ok(c.last('error') && /already the ghost/i.test(c.last('error').msg) && host.last('lobby').players.filter(p => p.role === 'ghost').length === 1, 'only one ghost at a time');
    host.say({ t: 'start', seed: 'X' }); await wait(60);
    ok(!host.last('start') && /voice/i.test(host.last('error').msg), 'cannot start until every microphone is on');
    [host, b, c, d].forEach(w => w.say({ t: 'voice', on: true })); await wait(80);
    ok(host.last('lobby').players.every(p => p.voice), 'voice state reaches the lobby');

    b.say({ t: 'start', seed: 'HACK' }); await wait(60);
    ok(!host.last('start'), 'only the host can start');
    host.say({ t: 'start', seed: 'abc 123!' }); await wait(80);
    const st = c.last('start'); ok(st && st.seed === 'ABC123' && st.players.length === 4, 'host starts: everyone gets the same cleaned seed');
    ok(st && st.ghost === bId, 'the start message names the ghost player');
    c.say({ t: 'role', role: 'ghost' }); await wait(60);
    ok(host.last('lobby').players.find(p => p.id === bId).role === 'ghost', 'roles are locked during a night');

    // relays
    const hostId = j.you;
    b.say({ t: 'relay', to: 'all', k: 'pos', d: { x: 1 } }); await wait(60);
    const m = host.inbox.filter(x => x.t === 'm' && x.k === 'pos')[0];
    ok(m && m.from === bId && m.d.x === 1, 'relay to all carries the sender id');
    ok(!b.inbox.some(x => x.t === 'm'), 'sender does not get its own relay');
    c.say({ t: 'relay', to: 'host', k: 'noise', d: { loud: 1 } }); await wait(60);
    ok(host.inbox.some(x => x.k === 'noise') && !d.inbox.some(x => x.k === 'noise'), 'relay to host reaches only the host');
    host.say({ t: 'relay', to: bId, k: 'kill', d: {} }); await wait(60);
    ok(b.inbox.some(x => x.k === 'kill') && !c.inbox.some(x => x.k === 'kill'), 'relay to one player reaches only them');

    // voice
    b.send(Buffer.from([1, 2, 3, 4, 5, 6]), { binary: true }); await wait(60);
    ok(host.bin.length === 1 && host.bin[0][0] === bId && host.bin[0].length === 7 && b.bin.length === 0, 'voice frames are relayed with the sender id');
    b.send(Buffer.alloc(7000), { binary: true }); await wait(60);
    ok(host.bin.length === 1, 'oversized voice frame is dropped');

    // flood protection
    for (let i = 0; i < 1000; i++) b.say({ t: 'relay', to: 'all', k: 'spam', d: i });
    await wait(300);
    ok(host.inbox.filter(x => x.k === 'spam').length < 400, 'a flood is rate limited');

    // a non-host leaves, then the host closes the room
    c.close(); await wait(150);
    ok(host.last('left') && host.last('lobby').players.length === 3, 'a player leaving updates everybody');
    host.close(); await wait(150);
    ok(b.last('closed') && /host left/i.test(b.last('closed').reason), 'host leaving closes the room for the others');
    const late = await client(port); late.say({ t: 'join', code, name: 'Late' }); await wait(60);
    ok(late.last('error') && /No room/i.test(late.last('error').msg), 'a closed room can no longer be joined');

    // a two-player night: the ghost leaving ends it for the hunter
    const h2 = await client(port); h2.say({ t: 'create', name: 'Hana' }); await wait(60);
    const code2 = h2.last('joined').code, g2 = await client(port); g2.say({ t: 'join', code: code2, name: 'Gus' }); await wait(60);
    g2.say({ t: 'role', role: 'ghost' }); h2.say({ t: 'voice', on: true }); g2.say({ t: 'voice', on: true }); await wait(60);
    h2.say({ t: 'start', seed: 'TWO' }); await wait(60);
    ok(h2.last('start') && g2.last('start') && g2.last('start').ghost === g2.last('joined').you, 'two players are enough: one ghost, one hunter');
    g2.close(); await wait(150);
    ok(h2.last('closed') && /ghost left/i.test(h2.last('closed').reason), 'the ghost leaving ends the night');

    // static files: the game is served, the server code and secrets are not
    const get = p => new Promise(r => require('http').get({ host: '127.0.0.1', port, path: p }, res => { res.resume(); r(res.statusCode); }));
    ok(await get('/') === 200, 'serves index.html');
    ok(await get('/src/game.js') === 200, 'serves game scripts');
    ok(await get('/server/server.js') === 404, 'does not serve server code');
    ok(await get('/package.json') === 404, 'does not serve package.json');
    ok(await get('/.env') === 404, 'does not serve .env');
    ok(await get('/src/../server/server.js') === 404, 'blocks path traversal');
  } catch (err) { fails++; console.log('ERROR', err); }
  console.log(fails ? '\n' + fails + ' FAILED' : '\nall passed');
  process.exit(fails ? 1 : 0);
});
