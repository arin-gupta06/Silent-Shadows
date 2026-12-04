'use strict';
// ==========================================================================
// Silent Shadows multiplayer server.
//   node server/server.js            (PORT=8080 HOST=0.0.0.0 by default)
//
// One process does two jobs:
//   1. serves the game files (so friends only need your address)
//   2. runs the rooms: create / join by code, up to 4 players, host = first player
//
// The server does not know anything about the game. It manages rooms and relays messages
// between the players of one room (JSON text frames) and voice (binary frames). The host's
// browser runs the ghost and the clock; everybody else follows it.
// ==========================================================================
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = path.join(__dirname, '..');
const MAX_PLAYERS = 4;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';     // no 0/O/1/I/L: easy to read out loud
const MAX_JSON = 8 * 1024;                                  // bytes per text frame
const MAX_VOICE = 6 * 1024;                                 // bytes per voice frame
const RATE = { perSec: 120, burst: 240 };                   // messages per second per player
const AVATARS = 4;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.svg': 'image/svg+xml'
};
// only these parts of the repo are served: never the server code, .env, .git or node_modules
const PUBLIC = ['index.html', 'favicon.ico', 'css', 'lib', 'src', 'assets'];

const httpServer = http.createServer((req, res) => {
  let url;
  try { url = decodeURIComponent((req.url || '/').split('?')[0]); } catch (e) { res.writeHead(400); res.end(); return; }
  if (url === '/') url = '/index.html';
  if (url === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); return; }
  const rel = path.normalize(url).replace(/^([/\\])+/, '');
  const top = rel.split(/[\\/]/)[0];
  const file = path.join(ROOT, rel);
  if (rel.includes('..') || !PUBLIC.includes(top) || !file.startsWith(ROOT)) { res.writeHead(404); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});

// ---- rooms --------------------------------------------------------------------------------------
const rooms = new Map();              // code -> room
let nextId = 1;

function makeCode() {
  for (let tries = 0; tries < 200; tries++) {
    let c = ''; for (let i = 0; i < 5; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
  return null;
}
const cleanName = s => String(s || '').replace(/[^\p{L}\p{N} _\-.]/gu, '').trim().slice(0, 14) || 'Player';
const send = (ws, obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };
const members = room => Array.from(room.players.values());
const roster = room => members(room).map(p => ({ id: p.id, name: p.name, avatar: p.avatar, host: p.id === room.host, ready: !!p.ready, role: p.role, voice: !!p.voice }));
// What still stops the host from starting. Empty means the night can begin.
function startProblem(room) {
  const list = members(room), ghosts = list.filter(p => p.role === 'ghost');
  if (list.length < 2) return 'You need at least 2 players: one ghost and one hunter.';
  if (ghosts.length !== 1) return 'One player has to choose to be the ghost.';
  if (list.some(p => !p.voice)) return 'Everyone needs voice chat on. Ask them to allow the microphone.';
  return '';
}
const broadcast = (room, obj, exceptId) => { const s = JSON.stringify(obj); members(room).forEach(p => { if (p.id !== exceptId && p.ws.readyState === 1) p.ws.send(s); }); };
function pushLobby(room) { broadcast(room, { t: 'lobby', code: room.code, host: room.host, started: room.started, players: roster(room), opts: room.opts }); }
function freeAvatar(room, want) {
  const used = new Set(members(room).map(p => p.avatar));
  if (Number.isInteger(want) && want >= 0 && want < AVATARS && !used.has(want)) return want;
  for (let i = 0; i < AVATARS; i++) if (!used.has(i)) return i;
  return 0;
}

function leave(ws, why) {
  const room = ws.room; if (!room) return;
  const me = ws.player; ws.room = null; ws.player = null;
  room.players.delete(me.id);
  if (!room.players.size) { rooms.delete(room.code); return; }
  // the host keeps the clock and the shared items, and the ghost is a player: without either the night cannot go on
  if (room.host === me.id || (room.started && me.role === 'ghost')) {
    const reason = room.host === me.id ? (room.started ? 'The host left. The night is over.' : 'The host closed the room.') : 'The ghost left. The night is over.';
    broadcast(room, { t: 'closed', reason });
    members(room).forEach(p => { p.ws.room = null; p.ws.player = null; });
    rooms.delete(room.code); return;
  }
  broadcast(room, { t: 'left', id: me.id, name: me.name, why: why || 'left' });
  pushLobby(room);
}

function onJson(ws, msg) {
  switch (msg.t) {
    case 'create': {
      if (ws.room) return;
      const code = makeCode(); if (!code) return send(ws, { t: 'error', msg: 'The server is full. Try again in a moment.' });
      const p = { id: nextId++, name: cleanName(msg.name), avatar: freeAvatar({ players: new Map() }, msg.avatar), ws, ready: true, role: 'hunter', voice: false };
      const room = { code, host: p.id, players: new Map([[p.id, p]]), started: false, opts: { voice: 'near', diff: 'normal' }, born: Date.now() };
      rooms.set(code, room); ws.room = room; ws.player = p;
      send(ws, { t: 'joined', code, you: p.id, host: true });
      pushLobby(room); return;
    }
    case 'join': {
      if (ws.room) return;
      const code = String(msg.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      const room = rooms.get(code);
      if (!room) return send(ws, { t: 'error', msg: 'No room with that code.' });
      if (room.started) return send(ws, { t: 'error', msg: 'That night has already begun.' });
      if (room.players.size >= MAX_PLAYERS) return send(ws, { t: 'error', msg: 'That room is full (4 players).' });
      const p = { id: nextId++, name: cleanName(msg.name), avatar: freeAvatar(room, msg.avatar), ws, ready: false, role: 'hunter', voice: false };
      room.players.set(p.id, p); ws.room = room; ws.player = p;
      send(ws, { t: 'joined', code, you: p.id, host: false });
      pushLobby(room); return;
    }
    case 'avatar': {
      const room = ws.room; if (!room || room.started) return;
      const want = Number(msg.avatar);
      if (Number.isInteger(want) && want >= 0 && want < AVATARS && !members(room).some(p => p.avatar === want)) { ws.player.avatar = want; pushLobby(room); }
      return;
    }
    case 'ready': { const room = ws.room; if (!room || room.started) return; ws.player.ready = !!msg.ready; pushLobby(room); return; }
    case 'role': {
      // hunter or ghost. Only one player can be the ghost; roles change only between nights.
      const room = ws.room; if (!room || room.started) return;
      const want = msg.role === 'ghost' ? 'ghost' : 'hunter';
      if (want === 'ghost' && members(room).some(p => p.role === 'ghost' && p.id !== ws.player.id)) return send(ws, { t: 'error', msg: 'Someone else is already the ghost.' });
      ws.player.role = want; pushLobby(room); return;
    }
    case 'voice': {
      // voice chat is required in multiplayer: the lobby shows who has a live microphone
      const room = ws.room; if (!room) return;
      const on = !!msg.on; if (ws.player.voice === on) return;
      ws.player.voice = on; pushLobby(room); return;
    }
    case 'opts': {
      const room = ws.room; if (!room || room.started || room.host !== ws.player.id) return;
      if (msg.voice === 'near' || msg.voice === 'radio') room.opts.voice = msg.voice;
      if (['easy', 'normal', 'nightmare'].includes(msg.diff)) room.opts.diff = msg.diff;
      pushLobby(room); return;
    }
    case 'start': {
      const room = ws.room; if (!room || room.host !== ws.player.id) return;
      const why = startProblem(room); if (why) return send(ws, { t: 'error', msg: why });
      // the host starts (or restarts, after a night ends) with a seed; everyone builds the same house from it
      const seed = String(msg.seed || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || Math.random().toString(36).slice(2, 10).toUpperCase();
      room.started = true;
      const ghost = members(room).find(p => p.role === 'ghost');
      broadcast(room, { t: 'start', seed, diff: room.opts.diff, voice: room.opts.voice, players: roster(room), host: room.host, ghost: ghost.id });
      return;
    }
    case 'end': { const room = ws.room; if (!room || room.host !== ws.player.id) return; room.started = false; members(room).forEach(p => { p.ready = p.id === room.host; }); pushLobby(room); return; }
    case 'relay': {
      // { t:'relay', to:'all'|'host'|<id>, k:'pos', d:{...} } -> everyone else gets { t:'m', from, k, d }
      const room = ws.room; if (!room || typeof msg.k !== 'string' || msg.k.length > 16) return;
      const out = JSON.stringify({ t: 'm', from: ws.player.id, k: msg.k, d: msg.d });
      if (msg.to === 'host') { const h = room.players.get(room.host); if (h && h.id !== ws.player.id) h.ws.send(out); return; }
      if (typeof msg.to === 'number') { const p = room.players.get(msg.to); if (p && p.id !== ws.player.id) p.ws.send(out); return; }
      members(room).forEach(p => { if (p.id !== ws.player.id && p.ws.readyState === 1) p.ws.send(out); });
      return;
    }
    case 'leave': leave(ws, 'left'); return;
    default: return;
  }
}

const wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: MAX_JSON > MAX_VOICE ? MAX_JSON : MAX_VOICE });
wss.on('connection', ws => {
  ws.room = null; ws.player = null; ws.alive = true; ws.tokens = RATE.burst; ws.tokenT = Date.now();
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', (data, isBinary) => {
    // token bucket: a broken or hostile client cannot flood the room
    const now = Date.now(); ws.tokens = Math.min(RATE.burst, ws.tokens + (now - ws.tokenT) / 1000 * RATE.perSec); ws.tokenT = now;
    if (ws.tokens < 1) return; ws.tokens--;
    if (isBinary) {
      // voice: [pcm16...] in, [senderId][pcm16...] out, to everyone else in the room
      const room = ws.room; if (!room || data.length < 2 || data.length > MAX_VOICE) return;
      const out = Buffer.allocUnsafe(data.length + 1); out[0] = ws.player.id & 255; data.copy(out, 1);
      members(room).forEach(p => { if (p.id !== ws.player.id && p.ws.readyState === 1) p.ws.send(out, { binary: true }); });
      return;
    }
    if (data.length > MAX_JSON) return;
    let msg; try { msg = JSON.parse(data.toString()); } catch (e) { return; }
    if (!msg || typeof msg.t !== 'string') return;
    try { onJson(ws, msg); } catch (e) { console.error('[server]', e); }
  });
  ws.on('close', () => leave(ws, 'disconnected'));
  ws.on('error', () => { /* the close event follows */ });
});

// drop players whose connection died without saying goodbye
const beat = setInterval(() => { wss.clients.forEach(ws => { if (!ws.alive) { ws.terminate(); return; } ws.alive = false; try { ws.ping(); } catch (e) { /* closing */ } }); }, 15000);
wss.on('close', () => clearInterval(beat));

if (require.main === module) {
  httpServer.listen(PORT, HOST, () => {
    const ifs = require('os').networkInterfaces(), ips = [];
    Object.values(ifs).forEach(l => (l || []).forEach(i => { if (i.family === 'IPv4' && !i.internal) ips.push(i.address); }));
    console.log('Silent Shadows server running.');
    console.log('  You:      http://localhost:' + PORT);
    ips.forEach(ip => console.log('  Friends:  http://' + ip + ':' + PORT + '   (same network)'));
    console.log('Share the 5-letter room code once you create a room.');
  });
}
module.exports = { httpServer, wss, rooms };
