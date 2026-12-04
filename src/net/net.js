'use strict';
// ==========================================================================
// NET: co-op for up to four players over one WebSocket to the Node server.
//
//   Everybody builds the same house from the same seed and runs it locally.
//   The HOST (the player who made the room) also runs the ghost and the clock. Everybody else
//   shows a "puppet" ghost that follows the host's snapshots. What players do to the shared
//   house (doors, drawers, the fuse box, taking an item) is sent to the others and replayed there.
//   Each player keeps their own inventory, lives and nerves.
//
// Messages are { t:'relay', to, k, d } to the server, which hands them on as { t:'m', from, k, d }.
// ==========================================================================
// Where the multiplayer server lives when the page is hosted somewhere that cannot run WebSockets (Vercel).
// Paste your Render address here, e.g. 'wss://silent-shadows.onrender.com/ws'. Leave '' to use the page's own host.
const NET_SERVER = '';
const NET_CFG = { lives: 3, respawn: 35, shield: 6, posHz: 12, ghostHz: 10, clockEvery: 2, maxPlayers: 4 };

const Net = {
  game: null, ws: null, state: 'off',               // off | connecting | lobby | match
  id: 0, code: '', hostId: 0, isHost: false, active: false, name: '', roster: [], opts: { voice: 'near', diff: 'normal' },
  ghostId: 0, isGhost: false,                     // one player is the ghost; there is no AI ghost in multiplayer
  peers: new Map(), lis: {}, url: '',
  posT: 0, ghT: 0, clkT: 0, taken: new Set(), pending: new Map(), iaIndex: null, over: false, relicCarrier: 0, slot: 0, avatarIdx: 0,

  attach(game) { this.game = game; },
  on(ev, fn) { (this.lis[ev] = this.lis[ev] || []).push(fn); },
  emit(ev, a, b) { (this.lis[ev] || []).forEach(fn => { try { fn(a, b); } catch (e) { console.error('[net]', e); } }); },

  // The game normally talks to the server that served the page. A copy opened from a file, or
  // from a plain static server, can point at a server address typed in the lobby.
  defaultUrl() {
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      try { const saved = localStorage.getItem('silentshadows.server.v1'); if (saved) return saved; } catch (e) { /* storage blocked */ }
      if (NET_SERVER && !/onrender\.com$/i.test(location.hostname) && !/^(localhost|127\.)/.test(location.hostname)) return NET_SERVER;
      return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
    }
    return 'ws://localhost:8080/ws';
  },
  normalizeUrl(s) {
    s = String(s || '').trim(); if (!s) return this.defaultUrl();
    if (!/^wss?:\/\//i.test(s)) s = (location.protocol === 'https:' ? 'wss://' : 'ws://') + s.replace(/^https?:\/\//i, '');
    if (!/\/ws\/?$/i.test(s)) s = s.replace(/\/+$/, '') + '/ws';
    return s;
  },

  // ---- connection -------------------------------------------------------------------------------
  connect(url) {
    return new Promise((resolve, reject) => {
      this.close(true); this.url = this.normalizeUrl(url); this.state = 'connecting';
      let ws; try { ws = new WebSocket(this.url); } catch (e) { this.state = 'off'; reject(new Error('That server address is not valid.')); return; }
      ws.binaryType = 'arraybuffer'; this.ws = ws; let opened = false;
      const timer = setTimeout(() => { if (!opened) { try { ws.close(); } catch (e) { /* closing */ } reject(new Error('Could not reach the server. Is it running?')); } }, 7000);
      ws.onopen = () => { opened = true; clearTimeout(timer); resolve(); };
      ws.onerror = () => { if (!opened) { clearTimeout(timer); reject(new Error('Could not reach the server. Is it running?')); } };
      ws.onclose = () => { clearTimeout(timer); const was = this.state, wasMatch = this.active; if (this.ws === ws) { this.ws = null; this.teardown(); if (was !== 'off') this.emit('closed', was === 'connecting' ? 'Could not reach the server.' : 'The connection to the server was lost.', wasMatch); } };
      ws.onmessage = ev => { if (typeof ev.data === 'string') { let m; try { m = JSON.parse(ev.data); } catch (e) { return; } this.onText(m); } else this.onBinary(ev.data); };
    });
  },
  close(silent) { const ws = this.ws; this.ws = null; this.state = 'off'; if (ws) { try { ws.onclose = null; ws.close(); } catch (e) { /* closing */ } } this.teardown(); if (!silent) this.emit('closed', ''); },
  teardown() {
    this.state = 'off'; this.active = false; this.id = 0; this.code = ''; this.isHost = false; this.roster = [];
    this.peers.forEach(p => this.dropAvatar(p)); this.peers.clear(); this.pending.clear(); this.taken.clear();
    this.ghostId = 0; this.isGhost = false;
    if (typeof GhostPlayer !== 'undefined') GhostPlayer.stop();
    if (this.game && this.game.ghost) { this.game.ghost.puppet = false; this.game.ghost.aiEnabled = true; this.game.ghost.hiddenByScript = false; }
    if (typeof VoiceChat !== 'undefined') VoiceChat.stop();
  },
  send(o) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); },
  toAll(k, d) { this.send({ t: 'relay', to: 'all', k, d }); },
  toHost(k, d) { if (this.isHost) return; this.send({ t: 'relay', to: 'host', k, d }); },
  toPeer(id, k, d) { this.send({ t: 'relay', to: id, k, d }); },
  // hunters tell the ghost player what they did to her (stun, ward, holy water) and what she heard
  toGhost(k, d) { if (this.isGhost || !this.ghostId) return; this.toPeer(this.ghostId, k, d); },

  // ---- lobby --------------------------------------------------------------------------------------
  create(name) { this.name = name; this.send({ t: 'create', name, avatar: this.avatarIdx }); },
  join(code, name) { this.name = name; this.send({ t: 'join', code, name, avatar: this.avatarIdx }); },
  leave() { this.send({ t: 'leave' }); this.close(true); },
  setAvatar(i) { this.avatarIdx = i; this.send({ t: 'avatar', avatar: i }); },
  setOpts(o) { this.send(Object.assign({ t: 'opts' }, o)); },
  setRole(role) { this.send({ t: 'role', role: role === 'ghost' ? 'ghost' : 'hunter' }); },
  setVoice(on) { this.send({ t: 'voice', on: !!on }); },
  me() { return this.roster.find(p => p.id === this.id) || null; },
  startNight(seed) { this.send({ t: 'start', seed: seed || '' }); },
  endNight() { this.send({ t: 'end' }); },

  onText(m) {
    switch (m.t) {
      case 'joined': this.id = m.you; this.code = m.code; this.isHost = !!m.host; this.state = 'lobby'; this.emit('joined'); break;
      case 'lobby': {
        // the host sent everyone back to the lobby after a night (to change roles)
        const back = this.state === 'match' && !m.started;
        this.roster = m.players; this.hostId = m.host; this.opts = m.opts || this.opts; this.isHost = this.id === m.host;
        if (back) this.endMatch();
        this.emit('lobby'); break;
      }
      case 'start': this.beginMatch(m); break;
      case 'm': this.onMsg(m.from, m.k, m.d); break;
      case 'left': this.onPeerLeft(m.id, m.name); break;
      case 'closed': { const wasMatch = this.active, w = this.ws; this.ws = null; if (w) { try { w.onclose = null; w.close(); } catch (e) { /* closing */ } } this.teardown(); this.emit('closed', m.reason || 'The room was closed.', wasMatch); break; }
      case 'error': this.emit('error', m.msg); break;
    }
  },

  // ---- starting a night ---------------------------------------------------------------------------
  beginMatch(m) {
    this.state = 'match'; this.active = true; this.over = false; this.hostId = m.host; this.isHost = this.id === m.host; this.opts.voice = m.voice;
    this.ghostId = m.ghost || 0; this.isGhost = this.id === this.ghostId;
    this.taken.clear(); this.pending.clear(); this.iaIndex = null; this.relicCarrier = 0;
    this.peers.forEach(p => this.dropAvatar(p)); this.peers.clear();
    m.players.forEach((pl, i) => {
      if (pl.id === this.id) { this.slot = i; this.avatarIdx = pl.avatar; return; }
      this.peers.set(pl.id, this.makePeer(pl, i));
    });
    this.game.mpStart(m);
    this.emit('start', m);
  },
  // back to the lobby without leaving the room (the host pressed "Back to the lobby")
  endMatch() {
    this.state = 'lobby'; this.active = false; this.over = false; this.relicCarrier = 0;
    this.peers.forEach(p => this.dropAvatar(p)); this.peers.clear(); this.pending.clear(); this.taken.clear();
    this.ghostId = 0; this.isGhost = false;
    if (this.game) this.game.mpBackToLobby();
  },
  backToLobby() { if (this.isHost) this.send({ t: 'end' }); },
  makePeer(pl, slot) {
    // the ghost player has no human body: everybody sees game.ghost follow them instead
    const ghost = pl.id === this.ghostId;
    const p = { id: pl.id, name: pl.name, avatarIdx: pl.avatar, slot, isGhost: ghost, avatar: ghost ? null : new RemoteAvatar(pl.avatar, pl.name), x: 0, y: 1.7, z: 9, yaw: 0, pitch: 0, room: 'corridor', cx: 0, cz: 9, cyaw: 0, spd: 0,
      c: 0, fl: 1, h: 0, hc: 0, hn: 0, alive: true, lives: ghost ? 0 : NET_CFG.lives, shield: 0, talk: 0, seen: 0, parent: null, tgt: { id: pl.id, local: false, x: 0, z: 0, room: 'corridor', hiding: null, flash: true, crouch: false }, hidObj: { compromised: false } };
    if (p.avatar) p.avatar.group.visible = false; return p;
  },
  dropAvatar(p) { if (p.avatar) { if (p.avatar.group.parent) p.avatar.group.parent.remove(p.avatar.group); p.avatar = null; } },
  onPeerLeft(id, name) {
    const p = this.peers.get(id);
    if (p) { this.dropAvatar(p); this.peers.delete(id); if (this.active) { this.game.hud.toast(T('{name} left the night', { name: name || p.name })); this.game.mpCheckTeam(); } }
    if (!this.active) this.emit('lobby');
    if (this.relicCarrier === id) this.relicCarrier = 0;
  },

  // ---- helpers other systems use ------------------------------------------------------------------
  peerList() { return Array.from(this.peers.values()); },
  hunterPeers() { return this.peerList().filter(p => !p.isGhost); },
  ghostName() { if (this.isGhost) return this.name; const p = this.peers.get(this.ghostId); return p ? p.name : ''; },
  // everyone the ghost may go after: the living hunters, who are not in their grace period after respawning
  targets() {
    const g = this.game, out = [], now = performance.now();
    if (!this.isGhost && !g.isDead && !(g.mpShieldUntil > now)) out.push(g.ghost.localTarget());
    this.peers.forEach(p => {
      if (p.isGhost || !p.alive || p.shield > now) return;
      const t = p.tgt; t.x = p.x; t.z = p.z; t.room = p.room; t.flash = !!p.fl; t.crouch = !!p.c; p.hidObj.compromised = !!p.hc; t.hiding = p.h ? p.hidObj : null; out.push(t);
    });
    return out;
  },
  pickTarget(gh) {
    const list = this.targets(); if (!list.length) return gh.tg || gh.localTarget();
    let best = null, bc = 1e9;
    for (const t of list) {
      let c;
      if (t.room === gh.roomId) c = dist2D(gh.x, gh.z, t.x, t.z);
      else { const r = gh.route(gh.roomId, t.room); c = 25 + (r ? r.length * 8 : 90); }
      if (t.hiding && !t.hiding.compromised) c += 6;
      if (gh.state === 'HUNT' && t.id === gh.tgId) c -= 5;
      if (this.relicCarrier && t.id === this.relicCarrier) c -= 60;                // once the skull is taken, its carrier is the prey
      if (c < bc) { bc = c; best = t; }
    }
    return best;
  },
  hiderAt(spot) { for (const p of this.peers.values()) if (p.alive && p.h === spot.def.id) return p; return null; },
  alivePeers() { return this.peerList().filter(p => p.alive && !p.isGhost); },
  nameOf(id) { if (id === this.id) return this.name; const p = this.peers.get(id); return p ? p.name : 'Someone'; },

  // ---- the ghost player takes somebody -----------------------------------------------------------------
  killPeer(id, type, spotId) {
    const p = this.peers.get(id); if (!p || !p.alive || p.isGhost) return;
    p.alive = false; this.toPeer(id, 'kill', { type, spot: spotId || null });
  },

  // ---- noise: every hunter's sound reaches the ghost player ------------------------------------------
  noise(x, z, room, loud, type) {
    if (this.isGhost) return;
    this.toGhost('noise', { x: r2(x), z: r2(z), r: room, l: r2(loud), ty: type });
  },

  // ---- per frame ----------------------------------------------------------------------------------------
  myPose() {
    const g = this.game, c = g.camera.position, f = this.frozen, hs = g.hiding.active;
    if (g.isDead && f) return f;
    return { x: r2(c.x), y: r2(c.y), z: r2(c.z), yw: r2(g.euler.y), pt: r2(g.euler.x), r: g.currentRoom, c: g.isCrouching ? 1 : 0, f: g.flashlightOn ? 1 : 0,
      h: hs ? hs.def.id : 0, hc: hs && hs.compromised ? 1 : 0, hn: hs ? r2(g.hiding.noise()) : 0, al: g.isDead ? 0 : 1 };
  },
  update(dt) {
    const g = this.game; if (!this.active) return;
    // hunters send their pose; the ghost player sends the ghost's body instead (everyone draws her from it)
    if (!(g.cinema && g.cinema.active)) { this.posT -= dt; if (this.posT <= 0) { this.posT = 1 / NET_CFG.posHz; if (this.isGhost) this.toAll('gh', g.ghost.snapshot()); else this.toAll('pos', this.myPose()); } }
    if (this.isHost) { this.clkT -= dt; if (this.clkT <= 0) { this.clkT = NET_CFG.clockEvery; this.toAll('clk', { t: r2(g.clockT) }); } }
    const cam = g.camera.position, now = performance.now();
    this.peers.forEach(p => this.stepPeer(p, dt, cam, now));
    // your own death plays out on a stand-in ghost. Outside that moment it must stay out of sight
    // (a second ghost standing where you died is what made her look "doubled").
    const pg = g.propGhost; if (pg) { if (pg.scripted) pg.update(dt); else pg.group.visible = false; }
    g.mpPaintTeam(dt);
    if (typeof VoiceChat !== 'undefined') VoiceChat.update(dt);
  },
  stepPeer(p, dt, cam, now) {
    const av = p.avatar; if (!av) return;
    const w = this.game.world;
    if (p.room !== p.parent) {                       // moved to another room: the body goes with them
      const room = w.rooms[p.room]; if (av.group.parent) av.group.parent.remove(av.group);
      if (room) room.group.add(av.group); p.parent = p.room; p.cx = p.x; p.cz = p.z;
    }
    const k = Math.min(1, dt * 14), dx = p.x - p.cx, dz = p.z - p.cz;
    p.cx += dx * k; p.cz += dz * k; p.cyaw += angleDiff(p.cyaw, p.yaw) * k;
    p.spd += (Math.hypot(dx, dz) / Math.max(dt, 0.001) * 0.9 - p.spd) * Math.min(1, dt * 6);
    av.group.position.set(p.cx, 0, p.cz); av.group.rotation.y = p.cyaw + Math.PI;
    av.group.visible = !p.h && !(this.game.mpSpectating && this.game.mpSpecId === p.id);   // hidden spots hide them; you do not see your own host through their eyes
    av.flash = !!p.fl;
    av.animate(dt, p.alive ? Math.min(p.spd, 5) : 0, !!p.c, p.pitch, p.fl && p.alive, p.alive, Math.hypot(p.cx - cam.x, p.cz - cam.z));
    p.talkLive = now - p.talk < 450;
  },

  // ---- messages from other players ----------------------------------------------------------------------
  onMsg(from, k, d) {
    const g = this.game, p = this.peers.get(from);
    if (!this.active) return;
    switch (k) {
      case 'pos': if (p && !p.isGhost && [d.x, d.y, d.z, d.yw, d.pt].every(Number.isFinite)) {
        p.x = d.x; p.y = d.y; p.z = d.z; p.yaw = d.yw; p.pitch = d.pt; p.c = d.c; p.fl = d.f; p.h = d.h; p.hc = d.hc; p.hn = d.hn;
        if (d.al === 0) p.alive = false;                                   // coming back to life is announced by 'respawn'
        if (p.room !== d.r) { const prev = p.room; p.room = d.r; this.onPeerRoom(p, prev); }
        p.seen = performance.now();
      } break;
      case 'gh': if (from === this.ghostId && !this.isGhost && d && Number.isFinite(d.x) && Number.isFinite(d.z)) {
        g.ghost.applySnapshot(d);
        if (p) { p.room = String(d.r); p.x = p.cx = d.x; p.z = p.cz = d.z; p.seen = performance.now(); }   // where her voice comes from
      } break;
      case 'clk': if (!this.isHost) { if (Math.abs(g.clockT - d.t) > 1.2) g.clockT = d.t; else g.clockT += (d.t - g.clockT) * 0.4; } break;
      case 'evt': this.onEvt(from, d); break;
      case 'noise': if (this.isGhost && Number.isFinite(d.x) && Number.isFinite(d.z)) GhostPlayer.onNoise({ x: d.x, z: d.z, room: String(d.r), loud: Math.max(0, Math.min(1.3, +d.l || 0)), type: String(d.ty || '').slice(0, 12) }, from); break;
      case 'hit': if (this.isGhost) GhostPlayer.onHit(d, from); break;
      case 'banish': if (this.isGhost) GhostPlayer.banish(String(d.r), from); break;
      case 'ward': g.wardRoom(String(d.r), Math.max(0, Math.min(60, +d.s || 0)), true); break;
      case 'door': this.onDoor(d); break;
      case 'ia': this.replayIa(from, d); break;
      case 'take': if (this.isHost) this.onTake(from, d); break;
      case 'grant': this.onGrant(d); break;
      case 'deny': this.onDeny(d); break;
      case 'gone': this.applyGone(d.id, d.by); break;
      case 'kill': if (from === this.ghostId) g.mpKilled(d); break;
      case 'died': if (p) { p.alive = false; p.lives = d.l; p.frozenAt = { x: p.x, z: p.z, room: p.room }; g.mpPeerDied(p, d); } break;
      case 'respawn': if (p) { p.alive = true; p.shield = performance.now() + NET_CFG.shield * 1000; g.mpPeerRespawned(p); } break;
      case 'relic': g.mpRelic(from, d); break;
      case 'skull': g.mpSkullPassed(from, d); break;
      case 'win': g.mpWin(from, d); break;
      case 'over': g.mpTeamOver(d.why, true); break;
      case 'say': if (p) g.hud.toast(p.name + ': ' + d.m); break;
    }
  },
  onPeerRoom(p, prev) {
    const g = this.game;
    // somebody walking into your room: a quiet cue (not a scare), so you know the footsteps are a friend
    if (p.room === g.currentRoom && prev !== g.currentRoom && !g.isDead && p.alive && !p.h) g.audio.footstep('wood', 0.5, { x: p.x, y: 0.1, z: p.z });
  },
  onEvt(from, d) {
    const g = this.game, gh = g.ghost; if (!d) return;
    const fromGhost = from === this.ghostId;
    switch (d.e) {
      case 'rage': if (fromGhost) gh.huntFx(+d.tg || 0); break;          // the ghost player started a hunt: everyone hears her roar
      case 'gfx': if (fromGhost) this.onGhostFx(d); break;
      case 'searched':                                                    // she is tearing at the hiding place you are in
        if (fromGhost && !g.isDead && g.hiding.active) { g.fear.add(25); g.cameraShake(0.25); g.audio.rattle({ x: g.hiding.active.x, y: 1.2, z: g.hiding.active.z }); g.hud.alert('She is tearing at your hiding place'); g.hud.toast('Hold your breath (Space)'); }
        break;
      case 'exit': if (this.isGhost) GhostPlayer.onExit(from); break;
      case 'seal': if (this.isGhost) GhostPlayer.onSeal(from); break;
    }
  },
  // the ghost player's abilities, felt by the hunters who are in that room
  onGhostFx(d) {
    const g = this.game; if (this.isGhost || g.isDead || !g.isPlaying) return;
    const here = String(d.r) === g.currentRoom;
    if (d.k === 'flicker' && here) { g.flickerLights(1.6); g.audio.whisper({ x: +d.x || 0, y: 1.5, z: +d.z || 0 }, 0.5); g.fear.add(8); }
    else if (d.k === 'dark' && here) { g.lightsOut(Math.min(8, Math.max(1, +d.s || 6))); g.audio.whisper(null, 0.6); g.fear.add(12); g.hud.toast('The lights die'); }
    else if (d.k === 'sense') { g.hud.toast('You feel watched'); g.fear.add(4); }
  },
  onDoor(d) {
    const ia = this.findIa(d.id); if (!ia || !ia.go) return;
    const g = this.game; g.replaying = true;
    try { if (d.k === 'go') ia.go(!!d.o, !!d.s, true); else { const open = !!d.o; if (ia.isOpen !== open || Math.abs(ia.t - (open ? 1 : 0)) > 0.02) { if (d.q) ia.go(open, false, true); else ia.snap(open); } } } finally { g.replaying = false; }
  },
  // the host's ghost opened or closed a door: everybody sees it
  ghostDoor(ia, open, slow) { if (this.active && this.isHost) this.toAll('door', { id: ia.id, k: 'go', o: open ? 1 : 0, s: slow ? 1 : 0 }); },
  syncDoor(ia) { if (this.active && this.isHost && ia) this.toAll('door', { id: ia.id, k: 'st', o: ia.isOpen ? 1 : 0 }); },

  onBinary(buf) { if (typeof VoiceChat !== 'undefined') VoiceChat.receive(buf); },

  // ---- shared house: replay what another player did ---------------------------------------------------
  buildIndex() { this.iaIndex = new Map(); this.indexT = performance.now(); Object.values(this.game.world.rooms).forEach(r => r.interactables.forEach(ia => { if (ia.id && !this.iaIndex.has(ia.id)) this.iaIndex.set(ia.id, ia); })); },
  findIa(id) {
    if (!this.iaIndex) this.buildIndex();
    let ia = this.iaIndex.get(id);
    if (!ia && performance.now() - this.indexT > 400) { this.buildIndex(); ia = this.iaIndex.get(id); }       // things created after the house was built
    return ia;
  },
  invSnapshot() { const inv = this.game.inventory; return { s: inv.slots.map(i => i ? i.id : 0), sel: inv.selected }; },
  buildMirror(snap) {
    const g = this.game, m = new Inventory(g);
    (snap && snap.s || []).forEach((id, i) => { if (id && ITEM_DEFS[id]) m.slots[i] = m.makeItem(id); });
    m.selected = snap ? snap.sel : 0; return m;
  },
  // Called for every local interaction when a night is on. Returns nothing: it runs the interaction
  // here and tells the others. Taking an item goes through the host so two players cannot both get it.
  guardedActivate(ia, info) {
    const id = ia.id || '';
    if (id.indexOf('item:') === 0) { this.requestTake(ia, info); return; }
    const snap = this.invSnapshot(), openable = typeof ia.go === 'function', hadLock = !!ia.lock, wasOpen = openable ? ia.isOpen : false;
    ia.onInteract(info, ia);
    if (id.indexOf('hide:') === 0 || id.indexOf('mark:') === 0 || id === 'c_exit') return;       // hiding and reading are your own
    const d = { id, i: { slow: info && info.slow ? 1 : 0 }, inv: snap, st: -1, ul: 0 };
    if (openable) {
      if (ia.lock) return;                                                                         // still locked: nothing changed for anyone
      d.st = ia.isOpen ? 1 : 0; d.ul = hadLock ? 1 : 0;
      if (d.st === (wasOpen ? 1 : 0) && !d.ul) return;                                            // jammed or already there
    }
    this.toAll('ia', d);
  },
  replayIa(from, d) {
    const g = this.game, ia = this.findIa(d.id); if (!ia) return;
    g.replaying = true; const real = g.inventory;
    try {
      if (d.st >= 0 && typeof ia.go === 'function') {
        if (d.ul && ia.lock) { ia.unlock(); if (ia.def && ia.def.slot) g.unlocked.add(ia.def.slot); g.updateObjective(); g.audio.unlock({ x: ia.bx, y: 1.2, z: ia.bz }); }
        if (d.st === 1) ia.go(true, !!(d.i && d.i.slow), false); else ia.go(false, !!(d.i && d.i.slow), false);
      } else { g.inventory = this.buildMirror(d.inv); ia.onInteract(Object.assign({}, d.i, { remote: true }), ia); }
    } catch (e) { console.error('[net] replay', d.id, e); }
    finally { g.inventory = real; g.replaying = false; }
  },
  requestTake(ia, info) {
    const id = ia.id, g = this.game, wi = ia.wi, it = wi && wi.item, inv = g.inventory;
    // things that would be refused anyway (hands full, the skull still held by the seal) are not worth asking the host about
    if (it) {
      const full = it.def.kind !== 'note' && it.def.kind !== 'ammo' && !inv.slots.includes(null);
      const sealed = it.id === 'relic' && g.missions && (!g.missions.ritualDone || !g.missions.survived);
      if (full || sealed) { ia.onInteract(info, ia); return; }
    }
    if (this.isHost) {
      if (this.taken.has(id)) { g.hud.toast('Someone just took that'); this.applyGone(id, 0); return; }
      this.taken.add(id); this.toAll('gone', { id, by: this.id }); ia.onInteract(info, ia); return;
    }
    if (this.pending.has(id)) return;
    this.pending.set(id, { ia, info }); this.toHost('take', { id });
    setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); g.hud.toast('No answer from the host'); } }, 2500);
  },
  onTake(from, d) {
    if (this.taken.has(d.id)) { this.toPeer(from, 'deny', { id: d.id }); return; }
    this.taken.add(d.id); this.toPeer(from, 'grant', { id: d.id });
    this.peers.forEach(p => { if (p.id !== from) this.toPeer(p.id, 'gone', { id: d.id, by: from }); });
    this.applyGone(d.id, from);
  },
  onGrant(d) { const q = this.pending.get(d.id); if (!q) return; this.pending.delete(d.id); q.ia.onInteract(q.info || {}, q.ia); },
  onDeny(d) { const q = this.pending.get(d.id); if (!q) return; this.pending.delete(d.id); this.game.hud.toast('Someone just took that'); this.applyGone(d.id, 0); },
  applyGone(id, by) {
    if (by === this.id) return;
    const ia = this.findIa(id); if (!ia || !ia.wi) return;
    ia.wi.remoteTaken(by);
  }
};
const r2 = v => Math.round(v * 100) / 100;
