'use strict';
// ==========================================================================
// GHOST AI: patrols the whole house, hears and sees the player, hunts, searches,
// checks hiding places, opens doors, can be stunned or repelled.
// States: DORMANT PATROL SUSPICIOUS HUNT SEARCH STUNNED REPELLED
// ==========================================================================
// Object.assign would call getters instead of copying them, so define these properly
Object.defineProperties(Ghost.prototype, {
  room: { get() { return this.game.world.rooms[this.roomId]; } },
  cfg: { get() { return this.game.cfg; } }
});

Object.assign(Ghost.prototype, {
  initAI() {
    this.roomId = 'parlor'; this.x = 0; this.z = 0; this.yaw = 0;
    this.state = 'DORMANT'; this.stateT = 0;
    this.path = []; this.routeDoors = []; this.doorStep = 0; this.goal = null;
    this.sees = false; this.noticeT = 0; this.lostT = 0; this.lastSeenT = -99;
    this.lastKnown = null;
    this.stunT = 0; this.stunCd = 0; this.repelT = 0;
    this.scripted = false; this.aiEnabled = true;
    this.dwellT = 0; this.burstT = 0; this.openT = 0; this.lookT = 0; this.repathT = 0;
    this.checking = null; this.checksLeft = 0; this.safeT = 0;
    this.entering = 0; this.dormantT = 0; this.sinceNear = 0; this.lastNoise = null;
    this.speedMul = 1; this.huntT = 0; this.resist = 0; this.wResist = 0; this.lightSlow = 1; this.revealT = 0; this.inLight = false;
    this.banishT = 0;
    this.tg = { id: 0, x: 0, z: 0, room: 'corridor', hiding: null, flash: true, crouch: false, local: true };   // the player she is thinking about
    this.puppet = false; this.banishRoom = null; this.tgId = 0;
    this.relicChase = false; this.relicT = 0; this.relicPhase = 0; this.relicFlags = {}; this.relicPulseT = 0;
  },

  // ---- skull chase: a quiet grace period, then she closes in step by step ----------
  // phase 0: house wakes, ghost is far away and cannot sense you (time to run)
  // phase 1: she starts coming, tracking your last position in pulses that get faster
  // phase 2: full hunt
  beginRelicChase() {
    if (!this.aiEnabled) return;                 // multiplayer: a player is the ghost, nothing chases on its own
    const g = this.game, W = WORLD_DATA;
    this.relicChase = true; this.relicT = 0; this.relicPhase = 0; this.relicFlags = {}; this.relicPulseT = 0;
    // start in the room farthest from the player
    let far = null, best = -1;
    Object.keys(g.world.rooms).forEach(id => {
      if (id === this.tg.room || g.world.rooms[id].role === 'safe') return;
      const p = W.roomPath(id, this.tg.room, g.unlocked); if (p && p.length > best) { best = p.length; far = id; }
    });
    this.state = 'NONE'; this.spawnIn(far || (this.tg.room === 'corridor' ? 'parlor' : 'corridor'));
    this.setState('DORMANT'); this.dormantT = 999;
  },
  tickRelicChase(dt) {
    // standing in a warded room holds her back: the chase clock waits until the ward fades or you leave
    if (this.game.isWarded(this.tg.room)) return;
    const g = this.game, R = CONFIG.relicChase, F = this.relicFlags, T = (this.relicT += dt);
    const beat = (k, at, fn) => { if (T >= at && !F[k]) { F[k] = true; fn(); } };
    if (this.relicPhase === 0) {
      this.dormantT = 999;
      beat('b1', 5, () => { g.audio.whisper(null, 0.5); });
      beat('b2', 11, () => { g.audio.growl(null); g.hud.toast('Far away, something is moving'); g.story.say('N09'); });
      beat('b3', 19, () => { g.audio.thud(null, 0.8); g.flickerLights(1.2); g.fear.add(8); });
      beat('b4', 27, () => { g.audio.whisper(null, 0.8); g.story.say('N10'); });
      if (T >= R.grace || this.state !== 'DORMANT') {
        this.relicPhase = 1; this.relicPulseT = 0;
        if (this.state === 'DORMANT') {
          g.audio.roar(); g.hud.alert('It is coming'); g.fear.add(12);
          this.lastKnown = { room: this.tg.room, x: this.px(), z: this.pz(), t: g.clockT };
          this.setState('SUSPICIOUS'); this.dwellT = 0; this.goTo(this.tg.room, this.px(), this.pz());
        }
      }
      return;
    }
    if (this.relicPhase === 1) {
      beat('c1', R.grace + 14, () => g.story.say('N11'));
      beat('c2', R.grace + 30, () => { g.flickerLights(1.5); g.story.say('N12'); });
      const k = clamp((T - R.grace) / (R.hunt - R.grace), 0, 1);
      this.relicPulseT -= dt;
      if (this.relicPulseT <= 0 && !this.tg.hiding && (this.state === 'PATROL' || this.state === 'SEARCH' || this.state === 'SUSPICIOUS')) {
        this.relicPulseT = R.pulseSlow + (R.pulseFast - R.pulseSlow) * k;
        this.lastKnown = { room: this.tg.room, x: this.px(), z: this.pz(), t: g.clockT };
        if (this.state !== 'SUSPICIOUS') this.setState('SUSPICIOUS');
        this.dwellT = 0; this.goTo(this.tg.room, this.px(), this.pz());
      }
      if (T >= R.hunt) {
        this.relicPhase = 2;
        if (!this.tg.hiding && this.state !== 'HUNT' && this.state !== 'STUNNED' && this.state !== 'REPELLED') {
          this.lastKnown = { room: this.tg.room, x: this.px(), z: this.pz(), t: g.clockT };
          g.story.say('N13'); this.startHunt();
        }
      }
      return;
    }
    // phase 2: if she loses you, she keeps pulling toward you instead of giving up for long
    this.relicPulseT -= dt;
    if (this.relicPulseT <= 0 && !this.tg.hiding && (this.state === 'PATROL' || this.state === 'SEARCH')) {
      this.relicPulseT = R.pulseFast;
      this.lastKnown = { room: this.tg.room, x: this.px(), z: this.pz(), t: g.clockT };
      this.startHunt();
    }
  },

  reset(roomId) {
    this.initAI();
    this.dissolve = 0; this.form = 0; this.formTarget = 0;
    this.setPose({});
    const cfg = this.game.cfg;
    this.dormantT = cfg.label === 'Easy' ? 40 : cfg.label === 'Nightmare' ? 14 : 24;
    const rooms = ['parlor', 'kitchen', 'library', 'bedroom'].filter(r => this.game.world.rooms[r].role !== 'safe');
    const r = roomId || rooms[Math.floor(this.game.rand() * rooms.length)] || 'parlor';
    this.spawnIn(r);
  },

  spawnIn(roomId) {
    const room = this.game.world.rooms[roomId], pts = room.waypoints, pl = this.game.camera.position;
    let best = pts[0] || { x: room.cx, z: room.cz };
    pts.forEach(p => { if (this.game.rand() < 0.35 || !best) best = p; });
    this.roomId = roomId; this.place(best.x, best.z, 0);
    this.path = []; this.routeDoors = [];
  },

  inPlayerRoom() { return this.roomId === this.game.currentRoom; },          // the LOCAL player (sound, light, screen effects)
  inTargetRoom() { return this.roomId === this.tg.room; },                    // the player she is after (decisions)
  distToTarget() { return this.inTargetRoom() ? dist2D(this.x, this.z, this.tg.x, this.tg.z) : 999; },
  localTarget() {
    const g = this.game, t = this._lt || (this._lt = { id: 0, local: true }), c = g.camera.position;
    t.id = g.net && g.net.id ? g.net.id : 0; t.x = c.x; t.z = c.z; t.room = g.currentRoom; t.hiding = g.hiding.active || null; t.flash = g.flashlightOn; t.crouch = g.isCrouching;
    return t;
  },
  // Solo: you. Co-op host: the best of every living player (see Net.pickTarget).
  refreshTarget() { const g = this.game; this.tg = (g.net && g.net.active) ? g.net.pickTarget(this) : this.localTarget(); this.tgId = this.tg.id; },
  setState(s) {
    if (this.state === s) return;
    // leaving a hiding-place check: release the spot so it can be checked again later
    if (this.checking && s !== 'SEARCH') { this.checking.spot.ghostHere = false; this.checking = null; }
    this.state = s; this.stateT = 0; this.onState(s);
  },
  onState(s) {
    const g = this.game;
    if (s === 'HUNT') { this.huntT = 0; if (!(g.net && g.net.active)) g.audio.setChase(true); this.formTarget = 2; this.eyeColor.setHex(0xff2a2a); this.P.arms = 0.7; }
    else {
      if (this.state !== 'STUNNED' && !(g.net && g.net.active)) g.audio.setChase(false);
      this.eyeColor.setHex(s === 'SUSPICIOUS' || s === 'SEARCH' ? 0xffb050 : 0xa8e8ff);
      if (s !== 'STUNNED') this.P.arms = 0;
      this.formTarget = (s === 'PATROL' || s === 'DORMANT') ? 0.85 : 1.2; if (s !== 'STUNNED' && s !== 'REPELLED') { this.P.crawl = 0; this.P.jaw = 0; this.P.scream = 0; }
      if (s === 'BOUND') { this.eyeColor.setHex(0x6fb4ff); this.formTarget = 1.1; this.P.arms = 0.15; }   // held by the holy water: pale blue eyes, arms pinned
    }
  },

  // ---- player helpers -----------------------------------------------------
  px() { return this.tg.x; }, pz() { return this.tg.z; },
  distToPlayer() { const c = this.game.camera.position; return this.inPlayerRoom() ? dist2D(this.x, this.z, c.x, c.z) : 999; },

  // Rough number of room hops to the player (for presence and noise)
  hopsToPlayer() {
    if (this.inPlayerRoom()) return 0;
    const p = this.route(this.roomId, this.game.currentRoom);
    return p ? p.length : 9;
  },
  presence() {
    if (this.state === 'DORMANT' || this.banishT > 0) return 0;
    if (this.inPlayerRoom()) return clamp(1 - this.distToPlayer() / 16, 0, 1);
    const h = this.hopsToPlayer();                   // one door away you feel her, two doors away you only sense her
    return h === 1 ? 0.3 : h === 2 ? 0.12 : 0;
  },

  // ---- sight ---------------------------------------------------------------
  updateSight(dt) {
    const g = this.game, hid = this.tg.hiding;
    let see = false;
    if (this.inTargetRoom() && !this.scripted && !(this.state === 'STUNNED')) {
      const d = this.distToTarget();
      // a lit room shows you to her from further away
      let range = this.cfg.sight * (this.tg.flash ? 1.15 : 0.85) * (this.tg.crouch ? 0.65 : 1) * (this.inLight ? CONFIG.light.sightBoost : 1);
      if (hid && !hid.compromised) range = 0;
      if (hid && hid.compromised) range = 99;
      if (d < range) {
        const toP = Math.atan2(this.px() - this.x, this.pz() - this.z), fov = this.state === 'HUNT' ? Math.PI : 1.4;
        if (Math.abs(angleDiff(this.yaw, toP)) < fov && this.room.lineClear(this.x, this.z, this.px(), this.pz(), 0.15)) see = true;
      }
    }
    this.sees = see;
    if (see) {
      this.lastSeenT = g.clockT; this.lostT = 0;
      this.lastKnown = { room: this.roomId, x: this.px(), z: this.pz(), t: g.clockT };
      this.noticeT += dt * (this.distToTarget() < 4 ? 2.4 : 1);
      if (this.noticeT > 0.5 && (this.state === 'PATROL' || this.state === 'SUSPICIOUS' || this.state === 'SEARCH' || this.state === 'DORMANT')) this.startHunt();
    } else { this.noticeT = Math.max(0, this.noticeT - dt * 0.8); this.lostT += dt; }
  },

  startHunt() {
    if (!this.aiEnabled) return;                 // a puppet (or the ghost player's body) only hunts when its player says so
    if (this.state === 'HUNT' || this.state === 'STUNNED' || this.state === 'REPELLED' || this.state === 'BOUND') return;
    this.checking = null; this.setState('HUNT');
    this.huntFx(this.tgId);
    const N = this.game.net; if (N && N.active && N.isHost) N.toAll('evt', { e: 'hunt', tg: this.tgId, r: this.roomId });
    this.path = []; this.routeDoors = []; this.trail = []; this.trailDirty = false;
  },
  // what a hunt starting feels like. Everyone hears her roar; the one she is after is told, and is afraid.
  huntFx(targetId) {
    const g = this.game, N = g.net, me = !(N && N.active) || targetId === N.id;
    g.audio.roar();
    if (me) { g.fear.add(18); g.hud.alert('It has seen you'); g.story.onHunt(); }
    else if (N && N.active) { const p = N.peers.get(targetId); if (p && !g.isDead) g.hud.toast(T('{name} has been seen', { name: p.name })); g.fear.add(6); }
  },
  // a sound from her body, heard in the room it comes from. The host plays it and tells everyone else.
  sfx(name) {
    const N = this.game.net; this.localSfx(name);
    if (N && N.active && N.isHost) N.toAll('evt', { e: 'sfx', n: name, r: this.roomId, x: this.x, z: this.z });
  },
  localSfx(name, room, x, z) {
    const g = this.game; if ((room || this.roomId) !== g.currentRoom) return;
    const pos = { x: x === undefined ? this.x : x, y: 1.4, z: z === undefined ? this.z : z };
    if (name === 'growl') g.audio.growl(pos); else if (name === 'shriek') g.audio.shriek(); else if (name === 'stun') g.audio.stun();
  },

  // ---- hearing ---------------------------------------------------------------
  hear(n) {
    if (this.state === 'DORMANT' || this.state === 'STUNNED' || this.state === 'REPELLED' || this.state === 'BOUND' || this.scripted) return;
    // busy at a hiding place: what you hear from in there is judged by the hiding rules instead
    if (this.checking && this.state === 'SEARCH') return;
    // a warded room is closed to her: sounds made in there do not draw her in
    if (this.game.isWarded(n.room) && n.room !== this.roomId) return;
    const cfg = this.cfg, range = CONFIG.hearRange * n.loud * cfg.hearing * (this.safeT > 0 ? 0.5 : 1) * (1 + this.game.stage * 0.08) * (this.game.midnight ? CONFIG.midnight.hearing : 1);
    let eff = -1;
    if (n.room === this.roomId) eff = range - dist2D(n.x, n.z, this.x, this.z);
    else {
      const path = WORLD_DATA.roomPath(this.roomId, n.room, this.game.unlocked);
      if (path && path.length <= 3) {
        let r = range / (1 + path.length * 1.5);
        path.forEach(id => { const d = this.game.world.doors[id]; if (d && d.t < 0.3) r *= 0.55; });
        eff = r - 5;
      }
    }
    if (eff <= 0) return;
    this.lastNoise = { room: n.room, x: n.x, z: n.z, t: this.game.clockT, loud: n.loud, type: n.type };
    this.P.headTilt = 0.35 * (this.game.rand() < 0.5 ? -1 : 1);
    if (this.state === 'HUNT') { this.lastKnown = { room: n.room, x: n.x, z: n.z, t: this.game.clockT }; return; }
    if (n.loud >= 0.7 && eff > range * 0.25) { this.lastKnown = { room: n.room, x: n.x, z: n.z, t: this.game.clockT }; this.startHunt(); return; }
    this.lastKnown = { room: n.room, x: n.x, z: n.z, t: this.game.clockT };
    this.setState('SUSPICIOUS');
    this.goTo(n.room, n.x, n.z);
    this.sfx('growl');
  },

  // ---- movement ----------------------------------------------------------------
  // Door route between rooms that never enters or crosses a warded room
  route(from, to) { const g = this.game; return WORLD_DATA.roomPath(from, to, g.unlocked, id => g.isWarded(id)); },

  // Crucifix / holy water: she shrieks, comes apart, and is gone from this room. She re-forms in the
  // room furthest from you and stays quiet for a while; the ward keeps her out of this room.
  banish(room) {
    const g = this.game; this.banishRoom = room || g.currentRoom;
    if (this.puppet) { if (this.state === 'DORMANT' || this.roomId !== this.banishRoom) return false; g.net.toGhost('banish', { r: this.banishRoom }); return true; }
    if (this.banishT > 0 || this.scripted || this.state === 'DORMANT') return false;
    if (this.checking) { this.checking.spot.ghostHere = false; this.checking = null; }
    this.setState('REPELLED'); this.repelT = 99; this.path = []; this.routeDoors = []; this.goal = null;
    this.banishT = 1.0; this.P.scream = 1; this.P.jaw = 1; this.P.arms = 0.3; this.formTarget = 0;
    g.audio.setChase(false); g.audio.stun(); if (g.audio.shriek) g.audio.shriek();
    g.screenFX.glitch(0.6); g.flickerLights(1.0); g.cameraShake(0.25);
    return true;
  },
  // Holy water sprayed on her: she is held where she stands for sec seconds. She cannot move, see, hear
  // or kill you while bound; you can walk right past her. Returns true if it took hold.
  bind(sec, room) {
    const g = this.game;
    if (this.puppet) { if (this.state === 'DORMANT' || this.roomId !== (room || g.currentRoom)) return false; g.net.toGhost('hit', { kind: 'holy', sec, r: room || g.currentRoom }); return true; }
    if (this.state === 'DORMANT' || this.scripted || this.banishT > 0 || this.roomId !== (room || g.currentRoom)) return false;
    if (this.checking) { this.checking.spot.ghostHere = false; this.checking = null; }
    this.path = []; this.routeDoors = []; this.goal = null; this.trail = [];
    this.setState('BOUND'); this.boundT = sec; this.boundWarned = false; this.stunCd = sec + 4;
    this.sees = false; this.noticeT = 0; this.lastKnown = null;
    g.audio.stun(); g.cameraShake(0.2); g.screenFX.pulse(0.6);
    if (g.missions && g.missions.onGhostHit) g.missions.onGhostHit();
    if (g.story && g.story.onBind) g.story.onBind();
    return true;
  },
  tickBound(dt) {
    const g = this.game;
    this.boundT -= dt;
    // she strains against it: a slow shiver through her, the head jerking now and then
    this.dissolve = 0.12 + 0.08 * Math.sin(this.time * 3);
    this.P.headTilt = Math.sin(this.time * 0.9) * 0.4; this.P.scream = this.boundT > 0 ? 0.25 + 0.2 * Math.max(0, Math.sin(this.time * 1.7)) : 0;
    if (!this.boundWarned && this.boundT <= CONFIG.ward.holyWarn) { this.boundWarned = true; g.hud.toast('The holy water is wearing off'); }
    if (this.boundT > 0) return;
    this.dissolve = 0; this.P.scream = 0; this.P.jaw = 0;
    if (this.inPlayerRoom()) g.audio.ghostRecover({ x: this.x, y: 1.6, z: this.z });
    g.hud.toast('She breaks free of the holy water'); if (g.story && g.story.onUnbind) g.story.onUnbind();
    this.setState('PATROL'); this.dwellT = 3; this.safeT = 10; this.lastKnown = null;
  },
  tickBanish(dt) {
    this.banishT -= dt;
    this.dissolve = clamp(1 - this.banishT / 1.0, 0, 1);
    if (this.banishT > 0) return;
    this.reappearFar();
  },
  // She re-forms in the room furthest from the player, calm and quiet for a while
  reappearFar() {
    const g = this.game, here = this.banishRoom || this.tg.room;
    let far = null, best = -1;
    Object.keys(g.world.rooms).forEach(id => {
      if (id === here || g.isWarded(id) || g.world.rooms[id].role === 'safe') return;
      const p = WORLD_DATA.roomPath(id, here, g.unlocked); const n = p ? p.length : 0;
      if (n > best) { best = n; far = id; }
    });
    this.banishT = 0; this.dissolve = 0; this.P.scream = 0; this.P.jaw = 0;
    this.state = 'NONE'; this.spawnIn(far || (here === 'corridor' ? 'parlor' : 'corridor'));
    this.setState('PATROL'); this.dwellT = 4; this.lastKnown = null; this.noticeT = 0; this.sinceNear = 0;
    this.safeT = CONFIG.ward.calm;
  },

  goTo(roomId, x, z) {
    this.goal = { room: roomId, x, z };
    this.routeDoors = []; this.doorStep = 0;
    if (roomId !== this.roomId) {
      const r = this.route(this.roomId, roomId);
      if (!r) { this.goal = null; this.path = []; return false; }     // (no stale path left to keep walking)
      this.routeDoors = r;
      const d = this.game.world.doors[r[0]], a = d.approach;
      this.path = this.room.nav.findPath(this.x, this.z, a[0], a[1]);
    } else this.path = this.room.nav.findPath(this.x, this.z, x, z);
    this.pathStage = 0;
    return true;
  },

  // Steps along the current path. Returns true when the path is empty.
  moveAlong(dt, speed) {
    if (!this.path.length) return true;
    const t = this.path[0], dx = t.x - this.x, dz = t.z - this.z, d = Math.hypot(dx, dz);
    const want = Math.atan2(dx, dz);
    this.yaw += angleDiff(this.yaw, want) * Math.min(1, dt * 6);
    // steady pace (the stop-motion twitch is only in her body animation, never sudden 1.7x lunges at you)
    const step = speed * (this.lightSlow || 1) * dt;
    if (d <= step + 0.05) { this.x = t.x; this.z = t.z; this.path.shift(); }
    else { this.x += (dx / d) * step; this.z += (dz / d) * step; }
    this.stepT = (this.stepT || 0) - dt;
    if (this.stepT <= 0) { this.stepT = this.state === 'HUNT' ? 0.3 : 0.62; this.stepSound(); }
    return !this.path.length;
  },
  // Her footsteps: in your room they get louder as she closes in (even when you cannot see her in the dark);
  // one door away they come muffled through that door.
  stepSound() {
    const g = this.game; if (g.isDead || this.scripted || this.banishT > 0) return;
    let pos = null, vol = 0;
    if (this.inPlayerRoom()) { const d = this.distToPlayer(); if (d > 16) return; vol = clamp(1 - d / 16, 0.12, 1) * 0.9; pos = { x: this.x, y: 0.1, z: this.z }; }
    else {
      const r = this.route(this.roomId, g.currentRoom), door = r && r.length === 1 ? g.world.doors[r[0]] : null, pair = door && door.pair;
      if (pair) { pos = { x: pair.bx, y: 0.1, z: pair.bz }; vol = 0.3; }
    }
    if (pos) g.audio.footstep(this.room.def.floor === 'stone' ? 'stone' : 'wood', vol, pos);
  },

  // Follows routeDoors across rooms, then the path to the goal. 'arrived' | 'moving' | 'failed'
  followRoute(dt, speed) {
    if (this.openT > 0) { this.openT -= dt; return 'moving'; }
    const w = this.game.world;
    if (this.routeDoors.length) {
      const door = w.doors[this.routeDoors[0]];
      if (!door) return 'failed';
      if (!this.moveAlong(dt, speed)) return 'moving';
      const a = door.approach;
      if (this.pathStage === 0) {
        if (dist2D(this.x, this.z, a[0], a[1]) > 1.2) { this.path = this.room.nav.findPath(this.x, this.z, a[0], a[1]); return 'moving'; }
        if (door.lock || door.jamT > 0) return 'failed';
        if (!door.isOpen) { door.open(false, true); this.openT = 0.95; this.yaw = yawFromDir(-door.n[0], -door.n[1]) + Math.PI; this.yaw = Math.atan2(-door.n[0], -door.n[1]); return 'moving'; }
        if (door.t < 0.7) { this.openT = 0.15; return 'moving'; }
        const dp = door.toWorld(0, 0.15); this.path = [{ x: dp[0], z: dp[1] }]; this.pathStage = 1; return 'moving';
      }
      this.passDoor(door);
      return 'moving';
    }
    if (this.moveAlong(dt, speed)) return 'arrived';
    return 'moving';
  },

  passDoor(door) {
    const g = this.game, pair = door.pair;
    if (!pair) { this.routeDoors = []; return; }
    const leaving = this.inPlayerRoom();
    this.roomId = pair.room.id;
    const a = pair.approach;
    this.place(a[0], a[1], Math.atan2(pair.n[0], pair.n[1]));
    this.routeDoors.shift(); this.pathStage = 0; this.path = [];
    const entering = this.inPlayerRoom();
    if (entering) {
      // the door opens by itself, then you see her step through it (never a pop-in inside the room)
      if (!pair.isOpen) { pair.snap(false); pair.open(false, true); }
      this.entering = pair.isOpen && pair.t > 0.6 ? 0.05 : 0.35;
      this.group.visible = false;
      g.flickerLights(1.2); g.audio.whisper({ x: pair.bx, y: 1.5, z: pair.bz }, 0.4);
      g.fear.add(6);
    } else { pair.snap(true); }
    if (leaving && !entering) g.flickerLights(0.8);
    if (this.goal) {
      if (this.goal.room !== this.roomId) { const r = this.route(this.roomId, this.goal.room); this.routeDoors = r || []; const d2 = r && r.length ? g.world.doors[r[0]] : null; if (d2) { const ap = d2.approach; this.path = this.room.nav.findPath(this.x, this.z, ap[0], ap[1]); } }
      else this.path = this.room.nav.findPath(this.x, this.z, this.goal.x, this.goal.z);
    }
    if (entering) {
      // start on the threshold and walk in to where the route begins
      const th = pair.toWorld(0, 0.1);
      this.path.unshift({ x: a[0], z: a[1] });
      this.x = th[0]; this.z = th[1];
    }
    const N = g.net; if (N && N.active && N.isHost) { N.syncDoor(door); N.syncDoor(pair); }
  },

  // Called by the game when the player walks into another room
  onPlayerRoomChange(from, to, who) {
    if (!this.aiEnabled) return;                                  // a puppet follows the host
    if (who && who.id !== this.tgId) return;                      // only the player she is after leads her through a door
    if (!who && this.game.net && this.game.net.active && this.tgId !== this.game.net.id) return;
    if (this.state === 'HUNT' && this.roomId === from && (this.game.clockT - this.lastSeenT) < 3) {
      const door = Object.values(this.game.world.doors).find(d => d.room.id === from && d.pair && d.pair.room.id === to);
      const at = who || this.game.camera.position;
      this.lastKnown = { room: to, x: at.x, z: at.z, t: this.game.clockT };
      this.goTo(to, this.lastKnown.x, this.lastKnown.z);
      if (door) this.openT = 0.4;
    }
  }
});

Object.assign(Ghost.prototype, {
  update(dt) {
    const g = this.game;
    // visibility: only drawn in the room the player is in, after it has stepped out of the door
    if (this.entering > 0) this.entering -= dt;
    const shown = this.inPlayerRoom() && this.entering <= 0 && (this.state !== 'DORMANT' || this.scripted) && !this.hiddenByScript;
    this.group.visible = shown;
    this.group.position.set(this.x, this.groundY || 0, this.z);
    this.group.rotation.y = this.yaw;
    this.animate(dt);
    const N = g.net, mp = !!(N && N.active);
    if (this.puppet) { this.puppetStep(dt); return; }
    if (!this.aiEnabled || this.scripted || (g.isDead && !mp) || g.hasWon) return;
    this.refreshTarget();
    if (mp) g.audio.setChase(this.chaseWanted());
    if (this.banishT > 0) { this.tickBanish(dt); return; }
    this.stateT += dt; this.stunCd -= dt; this.safeT -= dt;
    this.resist = Math.max(0, this.resist - dt * CONFIG.beam.resistDecay);
    this.wResist = Math.max(0, this.wResist - dt * CONFIG.weapons.resist.decay);
    // light: under a lit bulb (or a burning flare) she hunts more slowly
    this.inLight = !!(g.power && (g.power.isLit(this.roomId) || (g.combat && g.combat.flareLit(this.roomId))));
    this.lightSlow = this.inLight && this.state === 'HUNT' ? CONFIG.light.huntSlow : 1;
    if (this.revealT > 0) this.revealT -= dt;
    this.sinceNear = this.distToTarget() < 9 ? 0 : this.sinceNear + dt;
    const stage = g.stage, speedMul = (1 + stage * 0.07) * (g.midnight ? CONFIG.midnight.speed : 1);
    // after midnight the house tells her roughly where you are, every minute or so
    if (g.midnight) this.senseHouse(dt);

    if (this.relicChase) this.tickRelicChase(dt);
    if (this.state === 'DORMANT') { this.dormantT -= dt; if (this.dormantT <= 0 && g.isPlaying) { this.setState('PATROL'); this.dwellT = 0; } return; }
    if (this.state === 'BOUND') { this.tickBound(dt); return; }   // held by holy water: no sight, no movement, no kills
    this.updateSight(dt);
    this.checkFlashlight();

    switch (this.state) {
      case 'PATROL': this.tickPatrol(dt, this.cfg.walk * speedMul); break;
      case 'SUSPICIOUS': this.tickSuspicious(dt, this.cfg.walk * 1.25 * speedMul); break;
      case 'HUNT': this.tickHunt(dt); break;
      case 'SEARCH': this.tickSearch(dt, this.cfg.walk * 1.2 * speedMul); break;
      case 'STUNNED': this.tickStunned(dt); break;
      case 'REPELLED': this.tickRepelled(dt); break;
    }
    // reading the player's head: look toward noise, otherwise ahead
    this.P.headTilt = damp(this.P.headTilt, 0, 0.8, dt);
    // in the dark she is harder to make out until she is on you; a flare drags her into view
    if (this.revealT > 0) this.formTarget = Math.max(this.formTarget, 1.5);
    else if (!this.inLight && this.inTargetRoom() && (this.state === 'PATROL' || this.state === 'SUSPICIOUS') && this.distToTarget() > 3) this.formTarget = Math.min(this.formTarget, 0.7);
    // death by contact: whoever she is hunting and has caught
    if (this.state === 'HUNT') this.checkKills();
  },
  checkKills() {
    const g = this.game, N = g.net, list = N && N.active ? N.targets() : [this.localTarget()];
    for (const t of list) {
      if (t.room !== this.roomId || t.hiding || dist2D(this.x, this.z, t.x, t.z) >= 1.15 || !this.room.lineClear(this.x, this.z, t.x, t.z, 0.1)) continue;
      // she has to actually reach you, coming at you: brushing past, or with her back to you, is not a kill
      if (Math.abs(angleDiff(this.yaw, Math.atan2(t.x - this.x, t.z - this.z))) > 1.3) continue;
      if (t.local) g.scares.death('ghost'); else N.killPeer(t.id, 'ghost');
    }
  },

  // Midnight rule: she feels you. Not an instant hunt, but she comes to where you were.
  // Hiding unseen still protects you.
  senseHouse(dt) {
    const g = this.game;
    this.senseT = (this.senseT === undefined ? 20 : this.senseT) - dt;
    if (this.senseT > 0) return;
    this.senseT = 65 + g.rand() * 30;
    if (this.tg.hiding || this.scripted || g.isWarded(this.tg.room) || (this.state !== 'PATROL' && this.state !== 'SEARCH' && this.state !== 'SUSPICIOUS')) return;
    this.lastKnown = { room: this.tg.room, x: this.px(), z: this.pz(), t: g.clockT };
    this.setState('SUSPICIOUS'); this.dwellT = 0; this.goTo(this.tg.room, this.px(), this.pz());
    if (this.tg.local) { g.hud.toast('Something turns toward you'); g.fear.add(6); } else if (g.net && g.net.active) g.net.toPeer(this.tgId, 'evt', { e: 'sense' });
  },

  // Flashlight stun: aim the beam at it within 9m, with line of sight
  checkFlashlight() {
    const g = this.game;
    // the beam only has the strength to stun while the battery can pay for it
    if (!g.flashlightOn || g.battery < CONFIG.beam.cost || !this.group.visible || this.stunCd > 0 || this.state === 'STUNNED' || this.state === 'DORMANT' || this.state === 'BOUND') return;
    if (this.distToPlayer() > 9) return;
    const c = g.camera.position, d = TMP.v1.set(this.x - c.x, 1.5 - c.y, this.z - c.z).normalize();
    const f = TMP.v2.set(0, 0, -1).applyQuaternion(g.camera.quaternion);
    // the beam is the local player's: test the line from this camera (in co-op her target may be someone else)
    if (f.dot(d) > 0.94 && this.room.lineClear(this.x, this.z, c.x, c.z, 0.1)) this.beamStun();
  },

  // A stun from the flashlight burns battery, and each one makes the next weaker
  beamStun() {
    const g = this.game, B = CONFIG.beam;
    g.battery = Math.max(0, g.battery - B.cost); g.hud.setBattery(g.battery);
    const dur = Math.max(B.minStun, this.cfg.stun * (1 - this.resist));
    this.resist = Math.min(B.resistMax, this.resist + B.resistGain);
    g.hud.toast(g.battery < B.cost ? 'The beam is nearly spent' : 'The beam burns through the battery');
    if (this.puppet) { g.net.toGhost('hit', { kind: 'beam', sec: dur, r: g.currentRoom }); this.stunCd = dur + 6; g.audio.stun(); g.cameraShake(0.2); }
    else this.stun(dur);
  },

  stun(sec) {
    const g = this.game;
    if (this.state === 'BOUND') return;                  // a short stun must not cut a holy-water binding short
    this.prevState = this.state === 'STUNNED' ? this.prevState : this.state;
    this.setState('STUNNED'); this.stunT = sec; this.stunCd = sec + 6;
    this.P.scream = 1; this.P.jaw = 0.8; this.P.arms = 0.4;
    g.audio.stun(); g.cameraShake(0.25); g.screenFX.glitch(0.35);
    // shoved back a couple of metres
    const dx = this.x - this.px(), dz = this.z - this.pz(), d = Math.hypot(dx, dz) || 1;
    for (let s = 2.4; s > 0; s -= 0.4) { const nx = this.x + dx / d * s, nz = this.z + dz / d * s; if (!this.room.blocked(nx, nz, 0.4)) { this.x = nx; this.z = nz; break; } }
  },
  // Weapons: stun (bat, pistol) or drive her back (crowbar, flare). Never kills her.
  // Each hit makes the next weaker for a while. Returns true on effect, 'reeling' if already reeling.
  weaponHit(kind, sec, room) {
    const g = this.game, R = CONFIG.weapons.resist, N = g.net;
    if (this.puppet) { if (this.state === 'DORMANT' || !this.inPlayerRoom()) return false; N.toGhost('hit', { kind, sec, r: g.currentRoom }); g.fear.add(-6); return true; }
    if (this.state === 'DORMANT' || this.scripted || this.roomId !== (room || g.currentRoom)) return false;
    if (this.state === 'STUNNED' || this.state === 'REPELLED' || this.state === 'BOUND') return 'reeling';
    const dur = Math.max(R.min, sec * (1 - this.wResist));
    this.wResist = Math.min(R.max, this.wResist + R.gain);
    if (kind === 'crowbar' || kind === 'flare') this.repel(dur); else this.stun(dur);
    if (kind === 'flare') this.revealT = dur;
    if (!room) { g.fear.add(-6); g.story.onGhostHit(); if (g.missions) g.missions.onGhostHit(); }
    return true;
  },
  tickStunned(dt) {
    this.stunT -= dt;
    this.dissolve = clamp(0.35 * Math.sin(this.time * 40) * 0.5 + 0.2, 0, 0.5);
    if (this.stunT <= 0) {
      if (this.inPlayerRoom()) this.game.audio.ghostRecover({ x: this.x, y: 1.6, z: this.z });
      this.dissolve = 0; this.P.scream = 0; this.P.jaw = 0;
      this.lastKnown = { room: this.roomId, x: this.px(), z: this.pz(), t: this.game.clockT };
      this.beginSearch(10);
    }
  },
  // Crucifix / locket: it recoils and flees
  repel(sec) {
    if (this.state === 'BOUND') return;
    this.setState('REPELLED'); this.repelT = sec; this.stunCd = sec + 4;
    this.game.audio.stun(); this.P.scream = 0.7; this.P.arms = 0.2;
    const pts = this.room.waypoints; let best = pts[0], bd = -1;
    pts.forEach(p => { const d = dist2D(p.x, p.z, this.px(), this.pz()); if (d > bd) { bd = d; best = p; } });
    if (best) this.goTo(this.roomId, best.x, best.z);
  },
  tickRepelled(dt) {
    this.repelT -= dt; this.followRoute(dt, this.cfg.hunt * 0.9);
    if (this.repelT <= 0) { if (this.inPlayerRoom()) this.game.audio.ghostRecover({ x: this.x, y: 1.6, z: this.z }); this.P.scream = 0; this.beginSearch(8); }
  },

  // ---- PATROL: roams the whole house ----------------------------------------
  choosePatrolGoal() {
    const g = this.game, rooms = Object.values(g.world.rooms).filter(r => r.role !== 'safe' && r.id !== this.roomId);
    // lit rooms are uncomfortable: she mostly drifts toward the dark ones
    let reach = rooms.filter(r => this.route(this.roomId, r.id));
    if (g.power) { const dark = reach.filter(r => !g.power.isLit(r.id) || this.game.rand() > CONFIG.light.patrolAvoid); if (dark.length) reach = dark; }
    if (!reach.length) return null;
    // the longer it has been since it was near you, the more it drifts toward your room
    const bias = clamp(this.sinceNear / 45, 0, 1) * 0.65 * this.cfg.aggression;
    const target = this.game.rand() < bias ? (reach.find(r => r.id === this.tg.room) || reach[0]) : reach[Math.floor(this.game.rand() * reach.length)];
    const pts = target.waypoints, p = pts[Math.floor(this.game.rand() * pts.length)] || { x: target.cx, z: target.cz };
    return { room: target.id, x: p.x, z: p.z };
  },
  tickPatrol(dt, speed) {
    this.formTarget = this.distToTarget() < 7 ? 1 : 0.5;
    if (this.dwellT > 0) {
      this.dwellT -= dt; this.P.headYaw = Math.sin(this.time * 0.7) * 0.5; this.P.headTilt = Math.sin(this.time * 0.4) * 0.3;
      if (this.dwellT <= 0) this.P.headYaw = 0;
      return;
    }
    if (!this.goal || !this.path.length && !this.routeDoors.length) {
      const goal = this.choosePatrolGoal();
      if (goal) this.goTo(goal.room, goal.x, goal.z); else this.dwellT = 3;
      if (this.goal && this.goal.room === this.roomId && !this.path.length) this.dwellT = 2;
      return;
    }
    const r = this.followRoute(dt, speed);
    if (r === 'arrived' || r === 'failed') {
      this.goal = null; this.dwellT = 2 + this.game.rand() * 3.5;
      // now and then it rummages through a drawer, which you can hear from the next room
      if (this.inPlayerRoom() && this.game.rand() < 0.45) {
        const near = this.room.spots.filter(s => s.ia && s.ia.setT && !s.ia.isOpen && dist2D(s.def.x, s.def.z, this.x, this.z) < 4)[0];
        if (near) { near.ia.open(false, true); }
      }
    }
  },

  // ---- SUSPICIOUS: goes to the sound ---------------------------------------
  tickSuspicious(dt, speed) {
    this.formTarget = 1;
    if (this.dwellT > 0) {
      this.dwellT -= dt; this.P.headYaw = Math.sin(this.time * 1.4) * 0.8;
      if (this.dwellT <= 0) { this.P.headYaw = 0; this.beginSearch(7); }
      return;
    }
    const r = this.followRoute(dt, speed);
    if (r === 'arrived') this.dwellT = 3 + this.game.rand() * 2;
    else if (r === 'failed') this.beginSearch(5);
    if (this.stateT > 30) this.setState('PATROL');
  },

  // ---- HUNT -------------------------------------------------------------------
  tickHunt(dt) {
    const g = this.game;
    this.formTarget = 2; this.P.arms = this.sees ? 0.65 : 0.35;
    // when it sees you the jaw drops open and the head cocks
    this.P.jaw = this.sees ? 1 : 0.35; this.P.headTilt = this.sees ? 0.45 : this.P.headTilt;
    this.repathT -= dt;
    this.huntT += dt;
    const C = CONFIG.chase, ramp = 1 + clamp(this.huntT / C.huntRamp, 0, 1) * C.maxBoost;
    // never faster than most of your sprint: running always gets you away
    const speed = Math.min(CONFIG.player.sprint * C.maxSpeed, this.cfg.hunt * (1 + g.stage * 0.05) * ramp * (g.midnight ? CONFIG.midnight.speed : 1));
    this.huntSpeedNow = speed;
    const lk = this.lastKnown;
    if (!lk) { this.beginSearch(8); return; }
    // she follows where you actually walked: while she can see you, and for a moment after she loses you
    if (this.sees || this.lostT < C.trailFor) this.recordTrail();
    if (this.inTargetRoom() && this.sees) {
      this.routeDoors = []; this.goal = { room: this.roomId, x: this.px(), z: this.pz() };
      // nothing in the way: she comes straight at where you are now (never at where you were a moment ago)
      if (this.room.lineClear(this.x, this.z, this.px(), this.pz(), 0.3)) { this.path = [{ x: this.px(), z: this.pz() }]; this.repathT = 0; }
      else if (this.repathT <= 0) { this.path = this.room.nav.findPath(this.x, this.z, this.px(), this.pz()); this.repathT = 0.25; }
      this.moveAlong(dt, speed);
      this.trailDirty = true;
    } else if (this.inTargetRoom() && lk.room === this.roomId && this.trail.length) {
      // lost sight of you in this room (behind furniture, round a corner): she walks your footsteps, she does not cut through
      if (this.trailDirty) { this.path = this.trailPath(); this.trailDirty = false; }
      if (this.moveAlong(dt, speed) && this.lostT >= C.trailFor) { this.trail = []; this.beginSearch(12); }
    } else {
      if (!this.goal || this.repathT <= 0) { this.goTo(lk.room, lk.x, lk.z); this.repathT = 0.8; }
      const r = this.followRoute(dt, speed);
      if (r === 'arrived' || r === 'failed') this.beginSearch(12);
    }
    if (this.lostT > 7) this.beginSearch(12);
  },

  // Breadcrumbs of the target's real path in her room (only what she saw, or just after)
  recordTrail() {
    const t = this.trail || (this.trail = []), last = t[t.length - 1], x = this.px(), z = this.pz(), room = this.tg.room;
    if (room !== this.roomId) return;
    if (last && last.room !== room) t.length = 0;
    if (!t.length || dist2D(t[t.length - 1].x, t[t.length - 1].z, x, z) > 0.6) { t.push({ room, x, z }); if (t.length > 60) t.shift(); this.trailDirty = true; }
  },
  // her path along the trail: to the nearest breadcrumb she can reach, then every one after it
  trailPath() {
    const t = (this.trail || []).filter(p => p.room === this.roomId); if (!t.length) return [];
    let best = 0, bd = 1e9;
    t.forEach((p, i) => { const d = dist2D(p.x, p.z, this.x, this.z); if (d < bd) { bd = d; best = i; } });
    const rest = t.slice(best + 1).map(p => ({ x: p.x, z: p.z })), first = t[best];
    const lead = this.room.lineClear(this.x, this.z, first.x, first.z, 0.3) ? [{ x: first.x, z: first.z }] : this.room.nav.findPath(this.x, this.z, first.x, first.z);
    return lead.concat(rest);
  },

  // ---- SEARCH: looks around, then checks hiding places -----------------------------
  beginSearch(sec) {
    this.setState('SEARCH'); this.searchT = sec; this.checking = null; this.checksLeft = 2 + Math.floor(this.game.rand() * 2);
    this.dwellT = 0;   // a stale patrol pause must not stop it checking hiding places
    if (this.lastKnown) this.goTo(this.lastKnown.room, this.lastKnown.x, this.lastKnown.z);
    this.game.audio.setChase(false);
  },
  tickSearch(dt, speed) {
    this.formTarget = 1;
    if (this.checking) { this.tickCheck(dt, speed); return; }
    if (this.path.length || this.routeDoors.length) { this.followRoute(dt, speed); return; }
    this.searchT -= dt; this.P.headYaw = Math.sin(this.time * 1.8) * 0.9;
    if (this.searchT > 0 && this.dwellT <= 0 && this.checksLeft > 0 && this.inTargetRoom()) {
      const spot = this.game.hiding.pickSpotToCheck(this);
      if (spot) { this.checking = { spot, phase: 'walk', t: 0 }; this.checksLeft--; this.goTo(this.roomId, spot.front.x, spot.front.z); return; }
      this.checksLeft = 0;
    }
    if (this.searchT <= 0) { this.P.headYaw = 0; this.safeT = 12; this.setState('PATROL'); this.goal = null; this.dwellT = 1; }
  },
  tickCheck(dt, speed) {
    const c = this.checking, spot = c.spot, h = this.game.hiding;
    c.t += dt;
    if (c.phase === 'walk') {
      if (this.moveAlong(dt, speed) || dist2D(this.x, this.z, spot.front.x, spot.front.z) < 0.5) { c.phase = 'sniff'; c.t = 0; c.dur = 2.4 + this.game.rand() * 1.8; this.yaw = Math.atan2(spot.x - this.x, spot.z - this.z); spot.ghostHere = true; }
      return;
    }
    if (c.phase === 'sniff') {
      this.P.headTilt = 0.4; this.P.headYaw = Math.sin(this.time * 2) * 0.3;
      if (h.active === spot && (h.noise() > 0.28 || spot.compromised)) { h.foundBy(this, spot); this.checking = null; return; }
      const N = this.game.net, hider = N && N.active ? N.hiderAt(spot) : null;
      if (hider && (hider.hn > 0.28 || hider.hc)) { N.killPeer(hider.id, 'hiding', spot.def.id); this.checking = null; spot.ghostHere = false; return; }
      if (c.t > c.dur) { c.phase = 'peek'; c.t = 0; h.startPeek(this, spot); }
      return;
    }
    if (c.phase === 'peek') { if (!h.peekActive) { spot.ghostHere = false; this.checking = null; spot.burnedUntil = this.game.clockT + 60; this.dwellT = 0; } }
  }
});
