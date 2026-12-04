'use strict';
// ==========================================================================
// GHOST PLAYER: in multiplayer one player IS the ghost. There is no AI ghost.
//
// The ghost player walks the house in first person with the normal controller (doors, no items,
// no hiding, no flashlight, dark sight). Their position becomes game.ghost, which every hunter
// sees as a puppet (see Net 'gh'). Her powers are weaker than the AI's senses and each has a
// cooldown, so the hunters can play around them:
//   1 Hunt      faster, red eyes, a roar everybody hears. Only a hunting ghost can grab.
//   2 Flicker   lights stutter and a whisper, in her room
//   3 Blackout  the lights die in her room for a few seconds
//   4 Sense     shows which room every hunter is in, for a few seconds (they feel watched)
//   LMB Grab    takes a hunter within reach in front of her (while hunting)
//   E           doors; on a hiding place while hunting: tear it open. Whoever is inside is found
//               unless they hold their breath (they get a warning first).
// What hunters do to her arrives as 'hit' / 'banish' messages: stun, drive back, bind, cast out.
// ==========================================================================
const GHOST_CFG = {
  walk: 2.9, huntSpeed: 4.6,          // hunters walk 3.4 and sprint 5.8: running away always works
  grace: 40,                          // seconds after the night begins before she can hunt
  hunt: { dur: 10, cd: 30 },
  grab: { range: 1.7, cone: 0.9, cd: 5, miss: 2 },
  tear: { delay: 1.3, cd: 7 },
  flicker: { cd: 15, first: 15 },
  blackout: { dur: 6, cd: 50, first: 40 },
  sense: { dur: 6, cd: 40, first: 20 },
  stunMax: 3, repelMax: 4, bindMax: 12, immune: 4, banishFreeze: 4
};
const GHOST_ABILITIES = [
  { id: 'hunt', key: '1', name: 'Hunt' },
  { id: 'flicker', key: '2', name: 'Flicker' },
  { id: 'blackout', key: '3', name: 'Blackout' },
  { id: 'sense', key: '4', name: 'Sense' },
  { id: 'grab', key: 'LMB', name: 'Grab' }
];
const GHOST_VISION = 'grayscale(0.55) sepia(0.25) hue-rotate(150deg) saturate(1.3) contrast(1.12) brightness(1.08)';
const NOISE_WORDS = {
  step: 'Footsteps', door: 'A door', mic: 'A voice', gasp: 'Gasping', thrown: 'Something falls', crash: 'A crash', curse: 'A crash',
  unlock: 'A lock turns', rattle: 'A rattle', pickup: 'Something lifted', music: 'A music box', drawer: 'A drawer', lid: 'A lid',
  search: 'Rummaging', hide: 'Something hiding', power: 'Machinery', switch: 'A light switch', dial: 'Clicking', shot: 'A gunshot', gun: 'A gunshot'
};

const GhostPlayer = {
  g: null, active: false, cd: {}, pings: [], paintT: 0,

  // ---- a night begins with you as the ghost ------------------------------------------------------
  start(game) {
    const g = this.g = game, gh = g.ghost, C = GHOST_CFG;
    this.active = true; g.isGhostPlayer = true; document.body.classList.add('role-ghost');
    this.cd = { hunt: C.grace, flicker: C.flicker.first, blackout: C.blackout.first, sense: C.sense.first, grab: 0, tear: 0 };
    this.huntT = 0; this.stunT = 0; this.bindT = 0; this.repelT = 0; this.immuneT = 0; this.freezeT = 0; this.senseT = 0; this.lungeT = 0;
    this.helpT = 16; this.t = 0; this.tearing = null; this.pings = []; this.huntWas = false; this.wardToastT = 0;
    g.flashlightOn = false; g.isCrouching = false; g.lighterOn = false; g.fear.set(0);
    gh.setRole(true); gh.state = 'PATROL'; gh.formTarget = 0.9; gh.form = 0.9; gh.dissolve = 0; gh.banishT = 0; gh.setPose({});
    this.spawn();
    if (this.baseFilter === undefined || !this.filterOn) { this.baseFilter = g.renderer.domElement.style.filter; }
    g.renderer.domElement.style.filter = GHOST_VISION; this.filterOn = true;
    this.buildHud(); this.paint(true);
    g.hud.alert('You are the ghost');
    g.hud.toast(T('Your hunt wakes in {s} s. Find them first', { s: C.grace }));
  },
  stop() {
    if (!this.active) return;
    const g = this.g; this.active = false; g.isGhostPlayer = false; this.tearing = null;
    document.body.classList.remove('role-ghost');
    if (this.filterOn) { g.renderer.domElement.style.filter = this.baseFilter || ''; this.filterOn = false; }
    if (g.ghost) g.ghost.hiddenByScript = false;
    const box = document.getElementById('gp-pings'); if (box) box.textContent = '';
  },
  // She wakes in a room away from the front door, chosen by the seed (the same on every screen)
  spawn() {
    const g = this.g, ids = ['parlor', 'kitchen', 'bedroom'].filter(id => g.world.rooms[id]);
    const id = ids[Math.floor(g.rand() * ids.length)] || 'parlor';
    this.placeIn(id);
  },
  placeIn(id) {
    const g = this.g, room = g.world.rooms[id]; if (!room) return;
    g.switchRoom(id, null);
    const pts = room.waypoints || [], w = pts.length ? pts[Math.floor(g.rand() * pts.length)] : { x: room.cx || 0, z: room.cz || 0 };
    g.camera.position.set(w.x, CONFIG.player.eye, w.z); g.euler.set(0, g.rand() * Math.PI * 2, 0, 'YXZ');
    g.unstick();
  },

  canAct() { const g = this.g; return this.active && g.isPlaying && !g.hasWon && !(g.net && g.net.over); },
  frozen() { return this.stunT > 0 || this.bindT > 0 || this.freezeT > 0; },
  speed() {
    if (this.frozen() || this.tearing) return 0;
    let s = this.huntT > 0 ? GHOST_CFG.huntSpeed : GHOST_CFG.walk;
    if (this.repelT > 0) s *= 0.5;
    if (this.g.midnight) s *= 1.08;
    return s;
  },
  hunters() { return this.g.net.hunterPeers(); },
  nearestHunter(range) {
    const g = this.g, c = g.camera.position; let best = null, bd = range;
    this.hunters().forEach(p => { if (!p.alive || p.room !== g.currentRoom) return; const d = dist2D(c.x, c.z, p.x, p.z); if (d < bd) { bd = d; best = p; } });
    return best;
  },

  // ---- every frame (from game.step) -------------------------------------------------------------
  update(dt) {
    if (!this.active) return;
    const g = this.g, gh = g.ghost, c = g.camera.position;
    this.t += dt;
    for (const k in this.cd) if (this.cd[k] > 0) this.cd[k] = Math.max(0, this.cd[k] - dt);
    ['huntT', 'stunT', 'bindT', 'repelT', 'immuneT', 'freezeT', 'senseT', 'lungeT', 'helpT', 'wardToastT'].forEach(k => { if (this[k] > 0) this[k] = Math.max(0, this[k] - dt); });
    if (this.huntWas && this.huntT <= 0) { this.huntWas = false; g.hud.toast('The hunt fades'); }
    if (this.tearing) { this.tearing.t -= dt; if (this.tearing.t <= 0) this.finishTear(); }
    // the body everyone else sees
    const st = this.bindT > 0 ? 'BOUND' : this.stunT > 0 ? 'STUNNED' : this.repelT > 0 ? 'REPELLED' : this.huntT > 0 ? 'HUNT' : 'PATROL';
    if (gh.state !== st) gh.setState(st);
    gh.roomId = g.currentRoom; gh.x = c.x; gh.z = c.z; gh.yaw = g.euler.y + Math.PI;
    gh.hiddenByScript = true; gh.scripted = false; gh.entering = 0;
    const hunting = st === 'HUNT', near = this.nearestHunter(4);
    gh.formTarget = hunting ? 2 : st === 'PATROL' ? 0.9 : 1.3;
    gh.dissolve = this.freezeT > 0 ? 0.55 : 0; gh.banishT = this.freezeT > 0 ? 0.5 : 0;
    gh.sees = hunting && !!near; gh.tgId = near ? near.id : 0;
    const P = gh.P, lunge = this.lungeT > 0;
    P.jaw = lunge ? 1 : hunting ? (near ? 0.8 : 0.35) : 0; P.arms = lunge ? 1 : hunting ? 0.6 : 0.05;
    P.scream = st === 'STUNNED' || lunge ? 0.8 : 0; P.headTilt = hunting ? 0.42 : 0.22; P.crawl = 0; P.lean = hunting ? 0.25 : 0;
    this.paint();
  },

  // ---- abilities (1-4) ---------------------------------------------------------------------------
  ability(id) {
    const g = this.g, N = g.net, C = GHOST_CFG, c = g.camera.position;
    if (!this.canAct()) return;
    if (this.cd[id] > 0) { this.deny(id); return; }
    if (this.frozen()) { g.hud.toast('Not now. You are held'); return; }
    if (id === 'hunt') {
      this.huntT = C.hunt.dur; this.huntWas = true; this.cd.hunt = C.hunt.cd + C.hunt.dur;
      const tg = this.nearestHunter(14);
      g.audio.roar(); g.cameraShake(0.2); g.screenFX.pulse(0.6); g.hud.alert('Hunt');
      N.toAll('evt', { e: 'rage', tg: tg ? tg.id : 0, r: g.currentRoom });
    } else if (id === 'flicker') {
      this.cd.flicker = C.flicker.cd; g.flickerLights(1.2);
      N.toAll('evt', { e: 'gfx', k: 'flicker', r: g.currentRoom, x: r2(c.x), z: r2(c.z) });
    } else if (id === 'blackout') {
      this.cd.blackout = C.blackout.cd; g.lightsOut(C.blackout.dur);
      N.toAll('evt', { e: 'gfx', k: 'dark', r: g.currentRoom, s: C.blackout.dur });
    } else if (id === 'sense') {
      this.cd.sense = C.sense.cd; this.senseT = C.sense.dur; g.screenFX.pulse(0.5);
      N.toAll('evt', { e: 'gfx', k: 'sense' });
    }
    this.paint(true);
  },
  deny(id) {
    const el = document.querySelector('#gp-bar [data-id="' + id + '"]');
    if (el) { el.classList.remove('deny'); void el.offsetWidth; el.classList.add('deny'); }
  },

  // ---- LMB: grab a hunter in reach -----------------------------------------------------------------
  attack() {
    const g = this.g, N = g.net, C = GHOST_CFG.grab;
    if (!this.canAct() || this.tearing) return;
    if (this.huntT <= 0) { g.hud.toast('You can only grab while hunting. Press 1'); this.deny('hunt'); return; }
    if (this.cd.grab > 0 || this.frozen() || this.repelT > 0) { this.deny('grab'); return; }
    this.lungeT = 0.5;
    const c = g.camera.position, f = TMP.v1.set(0, 0, -1).applyQuaternion(g.camera.quaternion), fy = Math.atan2(f.x, f.z), now = performance.now();
    let best = null, bd = 1e9;
    this.hunters().forEach(p => {
      if (!p.alive || p.shield > now || p.room !== g.currentRoom || p.h) return;
      const d = dist2D(c.x, c.z, p.x, p.z); if (d > C.range) return;
      if (Math.abs(angleDiff(fy, Math.atan2(p.x - c.x, p.z - c.z))) > C.cone) return;
      if (!g.room.lineClear(c.x, c.z, p.x, p.z, 0.1)) return;
      if (d < bd) { bd = d; best = p; }
    });
    if (best) {
      this.cd.grab = C.cd; N.killPeer(best.id, 'ghost');
      g.audio.shriek(); g.cameraShake(0.45); g.screenFX.glitch(0.5);
      g.hud.alert(T('You took {name}', { name: best.name }));
    } else { this.cd.grab = C.miss; g.audio.growl(null); }
    this.paint(true);
  },

  // ---- E: doors, and tearing open hiding places ---------------------------------------------------
  canFocus(ia) { return (typeof Door !== 'undefined' && ia instanceof Door) || (ia.id && ia.id.indexOf('hide:') === 0); },
  promptFor(ia) {
    if (ia.id && ia.id.indexOf('hide:') === 0) return this.huntT > 0 ? (this.cd.tear > 0 ? T('Wait {s} s', { s: Math.ceil(this.cd.tear) }) : 'Tear it open') : 'Tear it open (hunt first)';
    if (ia.def && ia.def.kind === 'exit') return 'The front door is not yours';
    return ia.prompt();
  },
  interact(ia, info) {
    const g = this.g;
    if (!this.canAct()) return;
    if (ia.id && ia.id.indexOf('hide:') === 0) { const spot = g.world.hideSpots[ia.id.slice(5)]; if (spot) this.tear(spot); return; }
    if (ia.def && ia.def.kind === 'exit') { g.hud.toast('The front door is not yours to open'); return; }
    if (this.frozen()) return;
    if (this.canFocus(ia)) g.net.guardedActivate(ia, info || {});
  },
  tear(spot) {
    const g = this.g, N = g.net, C = GHOST_CFG.tear;
    if (this.tearing) return;
    if (this.huntT <= 0) { g.hud.toast('Only a hunting ghost can tear a hiding place open. Press 1'); this.deny('hunt'); return; }
    if (this.cd.tear > 0 || this.frozen()) return;
    this.cd.tear = C.cd + C.delay; this.tearing = { spot, t: C.delay };
    g.audio.rattle({ x: spot.x, y: 1.2, z: spot.z }); g.cameraShake(0.15);
    // whoever is in there gets a moment to hold their breath
    const hider = N.hiderAt(spot); if (hider) N.toPeer(hider.id, 'evt', { e: 'searched' });
  },
  finishTear() {
    const g = this.g, N = g.net, spot = this.tearing.spot; this.tearing = null;
    spot.tweenOpen(1, 0.18); g.tweens.after(0.9, () => spot.tweenOpen(0, 0.4));
    g.audio.doorSlam({ x: spot.x, y: 1.2, z: spot.z });
    const hider = N.hiderAt(spot);
    if (hider && (hider.hc || (+hider.hn || 0) >= 0.08)) {
      N.killPeer(hider.id, 'hiding', spot.def.id); this.cd.grab = GHOST_CFG.grab.cd;
      g.audio.shriek(); g.screenFX.glitch(0.5); g.hud.alert(T('You found {name}', { name: hider.name }));
    } else g.hud.toast('Nothing in there');
    this.paint(true);
  },

  // ---- what the hunters do to her -------------------------------------------------------------------
  onHit(d, from) {
    const g = this.g, C = GHOST_CFG, kind = String((d && d.kind) || ''), sec = +(d && d.sec) || 1, who = g.net.nameOf(from);
    if (!this.active || (d && d.r && String(d.r) !== g.currentRoom)) return;
    if (kind === 'holy') {
      if (this.bindT > 0) return;
      this.bindT = Math.min(C.bindMax, Math.max(2, sec)); this.immuneT = this.bindT + C.immune; this.huntT = 0;
      g.hud.alert('Bound by holy water'); g.hud.toast(T('{name} bound you. You cannot move for {s} s', { name: who, s: Math.ceil(this.bindT) }));
    } else if (this.immuneT > 0 || this.bindT > 0) return;
    else if (kind === 'crowbar' || kind === 'flare') {
      this.repelT = Math.min(C.repelMax, Math.max(1, sec)); this.immuneT = this.repelT + 2;
      g.hud.toast(T('{name} drives you back', { name: who }));
    } else {
      this.stunT = Math.min(C.stunMax, Math.max(0.5, sec)); this.immuneT = this.stunT + C.immune;
      g.hud.toast(T(kind === 'beam' ? 'The light of {name} burns you' : '{name} stunned you', { name: who }));
    }
    this.tearing = null;
    g.audio.stun(); g.screenFX.glitch(0.5); g.cameraShake(0.3); this.paint(true);
  },
  // a crucifix or holy water in her room: she comes apart and re-forms far away
  banish(room, from) {
    const g = this.g; if (!this.active || room !== g.currentRoom || this.freezeT > 0) return;
    this.huntT = 0; this.huntWas = false; this.freezeT = GHOST_CFG.banishFreeze; this.tearing = null;
    g.audio.stun(); if (g.audio.shriek) g.audio.shriek(); g.screenFX.glitch(0.8); g.cameraShake(0.3);
    g.hud.alert('Cast out'); g.hud.toast(T('{name} drove you out of this room', { name: g.net.nameOf(from) }));
    g.hud.fade(true, 500);
    g.tweens.after(0.6, () => { const to = this.farRoom(room); this.placeIn(to); g.hud.fade(false, 700); g.hud.toast(T('You gather yourself in the {room}', { room: T(g.world.rooms[to].def.name) })); });
  },
  farRoom(from) {
    const g = this.g; let best = null, bl = -1;
    Object.keys(g.world.rooms).forEach(id => {
      if (id === from || g.isWarded(id)) return;
      const p = WORLD_DATA.roomPath(from, id, g.unlocked); if (p && p.length > bl) { bl = p.length; best = id; }
    });
    return best || (from === 'corridor' ? 'parlor' : 'corridor');
  },
  // a warded room is closed to her
  blockedDoor(door) {
    const g = this.g, to = door.pair && door.pair.room.id;
    if (!to || !g.isWarded(to)) return false;
    if (this.wardToastT <= 0) { this.wardToastT = 2; g.hud.toast(T('A ward keeps you out of the {room}', { room: T(g.world.rooms[to].def.name) })); g.audio.stun(); }
    return true;
  },

  // ---- news from the hunters ----------------------------------------------------------------------
  onRelic(from) {
    const g = this.g; this.cd.hunt = 0; this.senseT = Math.max(this.senseT, 6);
    g.hud.alert(T('{name} has the skull', { name: g.net.nameOf(from) })); g.hud.toast('Stop them before they reach the front door');
    this.paint(true);
  },
  onSeal(from) { const g = this.g; this.cd.hunt = Math.min(this.cd.hunt, 0); g.hud.alert('The seal is broken'); g.hud.toast('They are in the crypt'); this.paint(true); },
  onExit(from) { const g = this.g; g.hud.alert(T('{name} is at the front door', { name: g.net.nameOf(from) })); this.cd.hunt = 0; this.paint(true); },

  // A hunter's noise, as she hears it: clear in her room, muffled one or two doors away
  onNoise(n, from) {
    const g = this.g; if (!this.active || !g.isPlaying) return;
    const c = g.camera.position, here = g.currentRoom;
    let heard = false, dir = '';
    if (n.room === here) { heard = dist2D(n.x, n.z, c.x, c.z) < CONFIG.hearRange * n.loud * 1.1 + 1.5; dir = this.arrow(n.x, n.z); }
    else { const p = WORLD_DATA.roomPath(here, n.room, g.unlocked); heard = !!p && p.length <= 2 && n.loud >= (p.length === 1 ? 0.22 : 0.5); }
    if (!heard) return;
    const room = g.world.rooms[n.room], key = n.room + ':' + n.type;
    const text = T(NOISE_WORDS[n.type] || 'A sound') + '  \u00b7  ' + (n.room === here ? T('here') + ' ' + dir : T((room && room.def.name) || n.room));
    const old = this.pings.find(p => p.key === key);
    if (old) { old.text = text; old.t = 3.2; } else { this.pings.unshift({ key, text, t: 3.2, near: n.room === here }); if (this.pings.length > 5) this.pings.length = 5; }
    this.paint(true);
  },
  arrow(x, z) {
    const g = this.g, c = g.camera.position, f = TMP.v2.set(0, 0, -1).applyQuaternion(g.camera.quaternion);
    const a = angleDiff(Math.atan2(f.x, f.z), Math.atan2(x - c.x, z - c.z));           // + is to the left
    const arrows = ['\u2191', '\u2196', '\u2190', '\u2199', '\u2193', '\u2198', '\u2192', '\u2197'];
    return arrows[((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8];
  },

  // ---- HUD ---------------------------------------------------------------------------------------------
  buildHud() {
    const bar = document.getElementById('gp-bar'); if (!bar) return;
    bar.textContent = '';
    GHOST_ABILITIES.forEach(a => {
      const d = document.createElement('div'); d.className = 'gp-ab'; d.dataset.id = a.id;
      d.innerHTML = '<i class="gp-cd"></i><kbd></kbd><b></b><small></small>';
      d.querySelector('kbd').textContent = a.key; d.querySelector('b').textContent = T(a.name);
      bar.appendChild(d);
    });
    const help = document.getElementById('gp-help');
    if (help) help.innerHTML = T('You are the ghost. <kbd>WASD</kbd> move, <kbd>E</kbd> doors, or tear open a hiding place while hunting. <kbd>1</kbd> Hunt <kbd>2</kbd> Flicker <kbd>3</kbd> Blackout <kbd>4</kbd> Sense, <kbd>LMB</kbd> grab. Their flashlights and weapons stun you. Every hunter hears your roar.');
  },
  paint(force) {
    if (!this.active) return;
    const now = this.t; if (!force && now - this.paintT < 0.12) return; this.paintT = now;
    const C = GHOST_CFG, max = { hunt: C.hunt.cd + C.hunt.dur, flicker: C.flicker.cd, blackout: C.blackout.cd, sense: C.sense.cd, grab: C.grab.cd };
    document.querySelectorAll('#gp-bar .gp-ab').forEach(el => {
      const id = el.dataset.id, left = id === 'grab' ? (this.huntT > 0 ? this.cd.grab : 0) : this.cd[id];
      const locked = id === 'grab' ? this.huntT <= 0 : false, active = (id === 'hunt' && this.huntT > 0) || (id === 'sense' && this.senseT > 0);
      el.classList.toggle('ready', !locked && left <= 0 && !active); el.classList.toggle('active', active); el.classList.toggle('locked', locked);
      el.querySelector('.gp-cd').style.transform = 'scaleY(' + clamp(left / (max[id] || 1), 0, 1).toFixed(3) + ')';
      el.querySelector('small').textContent = active ? (id === 'hunt' ? Math.ceil(this.huntT) + 's' : Math.ceil(this.senseT) + 's') : left > 0 ? Math.ceil(left) + 's' : locked ? T('hunt') : '';
    });
    const g = this.g, st = document.getElementById('gp-status');
    if (st) {
      const line = this.freezeT > 0 ? T('Cast out') : this.bindT > 0 ? T('Bound {s} s', { s: Math.ceil(this.bindT) }) : this.stunT > 0 ? T('Stunned') : this.repelT > 0 ? T('Driven back') :
        this.tearing ? T('Tearing it open...') : this.huntT > 0 ? T('Hunting {s} s', { s: Math.ceil(this.huntT) }) : this.cd.hunt > 0 && this.t < C.grace ? T('Your hunt wakes in {s} s', { s: Math.ceil(this.cd.hunt) }) : T('Prowling');
      const up = this.hunters().filter(p => p.alive).length, all = this.hunters().length;
      const txt = line + '\n' + T('Hunters standing: {n} of {m}', { n: up, m: all });
      if (st.textContent !== txt) st.textContent = txt;
      st.dataset.mode = this.huntT > 0 ? 'hunt' : this.frozen() || this.repelT > 0 ? 'held' : '';
    }
    // what she hears, and (while Sense lasts) where everyone is
    const box = document.getElementById('gp-pings');
    if (box) {
      const dt = force ? 0 : 0.12; this.pings.forEach(p => { p.t -= dt; }); this.pings = this.pings.filter(p => p.t > 0);
      const rows = this.pings.map(p => '<div class="gp-ping' + (p.near ? ' near' : '') + '">' + esc(p.text) + '</div>');
      if (this.senseT > 0) {
        const here = g.currentRoom, c = g.camera.position;
        this.hunters().forEach(p => {
          if (!p.alive) return;
          const room = g.world.rooms[p.room], where = p.room === here ? T('here') + ' ' + this.arrow(p.x, p.z) + ' ' + Math.round(dist2D(c.x, c.z, p.x, p.z)) + ' m' : T((room && room.def.name) || p.room);
          rows.push('<div class="gp-ping sense">' + esc(p.name) + '  \u00b7  ' + esc(where) + '</div>');
        });
      }
      const html = rows.join(''); if (box.innerHTML !== html) box.innerHTML = html;
    }
    const help = document.getElementById('gp-help'); if (help) help.classList.toggle('on', this.helpT > 0);
  }
};

function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
