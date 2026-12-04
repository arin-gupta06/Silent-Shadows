'use strict';
// ==========================================================================
// Co-op rules on the game side: starting a night together, three lives each, spectating while you
// wait to respawn, passing the skull on, and how a night ends for the whole team.
// ==========================================================================
Object.assign(HorrorGame.prototype, {
  // The stand-in ghost a death plays out on. Only you see it, so your death never moves the real ghost.
  getPropGhost() {
    if (!this.propGhost) { const pg = new Ghost(this); pg.aiEnabled = false; pg.puppet = false; this.propGhost = pg; }
    return this.propGhost;
  },

  // ---- a night begins (the host pressed Start, on every screen) -----------------------------------
  // Everyone builds the same house, then watches the opening story together. In multiplayer it
  // cannot be skipped. Its Begin button is the click pointer lock needs, then the night starts.
  mpStart(m) {
    const N = this.net, $ = id => document.getElementById(id);
    ['game-over-modal', 'victory-modal', 'pause-modal'].forEach(id => this.hud.hideModal($(id)));
    $('mp-down').classList.remove('on'); $('mp-wait').classList.remove('on'); $('mp-team').classList.remove('on');
    if (typeof Lobby !== 'undefined') Lobby.hide();
    this.hud.hideModal($('start-menu')); if (this.menu) this.menu.stop();
    if (typeof GhostPlayer !== 'undefined') GhostPlayer.stop();
    this.cfg = CONFIG.difficulties[m.diff] || CONFIG.difficulties.normal;
    this.audio.ensure();
    this.endScreen = null; this.mpWinRemote = false; this.mpLives = NET_CFG.lives; this.mpShieldUntil = 0; this.mpSpectating = false; N.frozen = null; N.over = false; N.relicCarrier = 0;
    this.hasWon = false; this.isDead = false; this.isPlaying = false; this.inputLocked = false;
    this.newRun(m.seed);                                      // the same seed on every screen: the same house, the same items
    this.ghost.setRole(N.isGhost);                            // no AI: the ghost player moves her, everyone else follows
    if (this.propGhost) { this.propGhost.scripted = false; this.propGhost.group.visible = false; }
    this.hud.blackout(false); this.hud.fade(false, 100); this.hud.clearRadio();
    if (this.cinema.active) this.cinema.finish(false, true);
    this.cinema.play('opening', {
      skippable: false, narrate: true, endButton: true, endLabel: N.isGhost ? 'Rise' : 'Begin',
      onStart: () => this.audio.startAmbience(),
      onDone: () => this.mpBeginNight()
    });
  },
  mpBeginNight() {
    const N = this.net, $ = id => document.getElementById(id);
    if (!N.active) return;
    if (this.menu && this.menu.built) this.menu.dispose();
    this.isPlaying = true; this.clock.getDelta();
    this.hud.blackout(false); this.hud.fade(false, 400);
    $('hud-layer').classList.add('live');
    this.audio.startAmbience(); this.container.requestPointerLock();
    if (N.isGhost) GhostPlayer.start(this);
    else {
      this.switchRoom('corridor', null);
      this.camera.position.set((N.slot - 1.5) * 0.8, CONFIG.player.eye, 9); this.euler.set(0, 0, 0, 'YXZ');   // spread along the hall
      this.story.start();
      this.hud.toast(T('{name} is the ghost. Stay together, stay quiet', { name: N.ghostName() || T('Someone') }));
    }
    $('mp-team').classList.add('on'); this.mpTeamSig = ''; this.mpPaintTeam(0, true);
    if (!document.pointerLockElement) $('mp-enter').classList.add('on');
  },
  // the host sent everybody back to the lobby (to change roles): the room stays, the night ends
  mpBackToLobby() {
    const $ = id => document.getElementById(id);
    if (typeof GhostPlayer !== 'undefined') GhostPlayer.stop();
    if (this.cinema.active) this.cinema.finish(false, true);
    ['game-over-modal', 'victory-modal', 'pause-modal'].forEach(id => this.hud.hideModal($(id)));
    ['mp-down', 'mp-team', 'mp-enter', 'mp-wait'].forEach(id => $(id).classList.remove('on'));
    this.isPlaying = false; this.isDead = false; this.hasWon = false; this.mpSpectating = false; this.endScreen = null; this.paused = false;
    this.audio.setChase(false); this.audio.stopAmbience(1); Voice.stop();
    if (document.pointerLockElement) document.exitPointerLock();
    $('hud-layer').classList.remove('live');
    this.ghost.puppet = false; this.ghost.aiEnabled = true; this.ghost.hiddenByScript = false;
    this.hud.showModal($('start-menu'));
    if (typeof Lobby !== 'undefined') Lobby.show('lobby');
  },

  // ---- dying ------------------------------------------------------------------------------------------
  // The host's ghost caught you. You lose a life and watch a teammate until the respawn timer runs out.
  mpKilled(d) {
    if (this.isDead || this.hasWon || this.net.over || this.god || this.isGhostPlayer || !this.isPlaying) return;
    const spot = d.type === 'hiding' && d.spot ? this.world.hideSpots[d.spot] : null;
    if (spot) this.scares.hidingKill(this.ghost, spot); else this.scares.death('ghost');
  },
  mpOnDeath(type) {
    const N = this.net; if (this.mpSpectating) return;
    this.mpLives = Math.max(0, this.mpLives - 1);
    this.mpSpectating = true; this.mpRespawnT = this.mpLives > 0 ? NET_CFG.respawn : 0;
    const c = this.camera.position;
    N.frozen = { x: r2(c.x), y: r2(c.y), z: r2(c.z), yw: r2(this.euler.y), pt: 0, r: this.currentRoom, c: 0, f: 0, h: 0, hc: 0, hn: 0, al: 0 };
    N.toAll('died', { l: this.mpLives, type });
    this.story.onDeath(); this.audio.setChase(false);
    if (this.hasRelic) this.mpPassSkull();
    // give the view back: the death animation is over
    this.look = null; this.tweens.cancel('deathfov'); this.camera.fov = this.baseFov; this.camera.updateProjectionMatrix();
    this.hud.blackout(false); this.hud.fade(false, 900); this.hud.setHidden(false); this.hud.setHold(0);
    if (this.hiding.active) { const s = this.hiding.active; s.occupied = false; s.tweenOpen(0, 0.3); this.hiding.reset(); }
    const pg = this.propGhost; if (pg) { pg.scripted = false; pg.group.visible = false; pg.setPose({}); }
    this.scares.busy = false;
    const near = N.alivePeers().sort((a, b) => (a.room === this.currentRoom ? 0 : 1) - (b.room === this.currentRoom ? 0 : 1))[0];
    this.mpSpecId = near ? near.id : 0;
    document.getElementById('mp-down').classList.add('on'); this.mpDownT = 0; this.mpPaintDown();
    this.mpCheckTeam();
  },
  mpSpectate(dt) {
    const N = this.net;
    if (this.mpLives > 0 && !N.over) { this.mpRespawnT -= dt; if (this.mpRespawnT <= 0) { this.mpRespawn(); return; } }
    let p = N.peers.get(this.mpSpecId);
    if (!p || !p.alive) { p = N.alivePeers()[0] || null; this.mpSpecId = p ? p.id : 0; }
    if (p) {
      if (p.room !== this.currentRoom) this.switchRoom(p.room, null);
      this.camera.position.set(p.cx, p.y, p.cz); this.euler.set(p.pitch, p.cyaw, 0, 'YXZ');
    }
    this.mpDownT = (this.mpDownT || 0) - dt; if (this.mpDownT <= 0) { this.mpDownT = 0.25; this.mpPaintDown(); }
  },
  mpCycle(dir) {
    const list = this.net.alivePeers(); if (!list.length) return;
    const i = Math.max(0, list.findIndex(p => p.id === this.mpSpecId));
    this.mpSpecId = list[(i + dir + list.length) % list.length].id; this.mpDownT = 0;
  },
  mpRespawn() {
    const N = this.net, now = performance.now();
    this.mpSpectating = false; this.isDead = false; this.inputLocked = false; this.transitioning = false; this.keys = {}; if (this.vel) this.vel.set(0, 0, 0);
    this.look = null; this.hasWon = false; this.scares.busy = false;
    this.switchRoom('corridor', null);
    this.camera.position.set((N.slot - 1.5) * 0.8, CONFIG.player.eye, 9); this.euler.set(0, 0, 0, 'YXZ');
    this.camHeight = CONFIG.player.eye; this.isCrouching = false; this.paintStance();
    this.fear.set(40); this.mpShieldUntil = now + NET_CFG.shield * 1000;
    N.frozen = null; N.toAll('respawn', {});
    this.hud.blackout(false); this.hud.fade(false, 500); this.hud.setHidden(false);
    document.getElementById('mp-down').classList.remove('on');
    this.audio.startAmbience(); this.audio.setChase(false); this.screenFX.glitch(0.4);
    this.hud.alert('You are back. Stay quiet'); this.hud.toast(T('{n} lives left', { n: this.mpLives }));
  },
  mpPaintDown() {
    const N = this.net, $ = id => document.getElementById(id), sp = N.peers.get(this.mpSpecId);
    const out = this.mpLives <= 0;
    $('mp-down-title').textContent = T(out ? 'You are out of lives' : 'You were taken');
    $('mp-down-timer').textContent = out ? T('You can still watch and talk to your team') : T('Back in {s} s', { s: Math.max(0, Math.ceil(this.mpRespawnT)) });
    let pips = ''; for (let i = 0; i < NET_CFG.lives; i++) pips += i < this.mpLives ? '\u25CF' : '\u25CB';
    $('mp-down-lives').textContent = pips;
    $('mp-down-watch').textContent = sp ? T('Watching {name}  (Q / E to switch)', { name: sp.name }) : T('Nobody is left to watch');
  },
  mpPeerDied(p, d) {
    const left = d.l;
    this.hud.toast(T(left > 0 ? '{name} was taken. {n} lives left' : '{name} was taken. No lives left', { name: p.name, n: left }));
    if (!this.isDead && p.room === this.currentRoom) { this.fear.add(20); this.screenFX.glitch(0.4); }
    this.mpCheckTeam();
  },
  mpPeerRespawned(p) { this.hud.toast(T('{name} is back on their feet', { name: p.name })); },

  // the hunters lose when none of them is standing and none has a life left. The ghost never dies.
  mpCheckTeam() {
    const N = this.net; if (!N.active || N.over || !this.isPlaying) return;
    const meLeft = !N.isGhost && (!this.isDead || this.mpLives > 0);
    const left = meLeft || N.hunterPeers().some(p => p.alive || p.lives > 0);
    if (left) return;
    if (N.isHost || N.isGhost) N.toAll('over', { why: 'dead' });
    this.mpTeamOver('dead');
  },
  mpTeamOver(why, remote) {
    const N = this.net; if (!N.active || N.over || this.hasWon) return;
    N.over = true; this.mpOverWhy = why;
    document.getElementById('mp-down').classList.remove('on');
    this.audio.setChase(false); this.audio.stopAmbience(2); document.exitPointerLock();
    this.endScreen = { kind: 'mp', why }; this.mpPaintEnd();
    this.hud.showModal(document.getElementById('game-over-modal'));
  },
  // one end screen, two sides: what the hunters lost is what the ghost won
  mpPaintEnd() {
    const N = this.net, $ = id => document.getElementById(id), why = this.mpOverWhy, ghost = N.isGhost;
    const carrier = N.nameOf(N.winner || 0);
    const title = why === 'escaped' ? (ghost ? 'They escaped' : 'You escaped') : ghost ? 'The ghost wins' : (why === 'dawn' ? 'Dawn' : 'The night is lost');
    const sub = why === 'escaped' ? T('{name} carried the skull out of the house', { name: carrier })
      : ghost ? T(why === 'dawn' ? 'Dawn came and the skull never left the house' : 'Every hunter is gone')
      : T(why === 'dawn' ? 'The sun rose on an empty house' : 'No one is left standing');
    document.querySelector('#game-over-modal .end-title').textContent = T(title);
    $('death-sub').textContent = sub;
    const lines = [T('Night survived') + '  ' + this.formatElapsed(), T('Seed') + '  ' + this.seed, ''];
    if (!ghost) lines.push(N.name + '  ' + this.mpPips(this.mpLives));
    N.hunterPeers().forEach(p => lines.push(p.name + '  ' + this.mpPips(p.lives)));
    lines.push(T('Ghost') + '  ' + (N.ghostName() || '-'));
    $('death-stats').textContent = lines.join('\n');
    this.mpEndButtons('game-over-modal');
  },
  mpPips(n) { let s = ''; for (let i = 0; i < NET_CFG.lives; i++) s += i < n ? '\u25CF' : '\u25CB'; return s; },
  mpPaintWin() {
    const N = this.net, who = N.winner === N.id ? T('You') : N.nameOf(N.winner);
    document.getElementById('win-stats').textContent += '\n' + T('Escaped with the skull') + '  ' + who + '\n' + T('Ghost') + '  ' + (N.ghostName() || '-');
    this.mpEndButtons('victory-modal');
  },
  // after a night only the host can start the next one (or take everyone back to the lobby); everybody can leave
  mpEndButtons(modalId) {
    const N = this.net, m = document.getElementById(modalId);
    m.querySelectorAll('[data-mp="new"]').forEach(b => { b.style.display = N.isHost ? '' : 'none'; });
    m.querySelectorAll('[data-mp="wait"]').forEach(b => { b.style.display = N.isHost ? 'none' : ''; });
    m.querySelectorAll('[data-mp="hide"]').forEach(b => { b.style.display = 'none'; });
    m.querySelectorAll('.mp-leave').forEach(b => { b.style.display = ''; });
  },
  mpWin(from) {
    const N = this.net; if (this.hasWon || N.over) return;
    N.winner = from;
    // the ghost lost: the skull is out of the house
    if (N.isGhost) { this.mpTeamOver('escaped'); return; }
    N.over = true; this.mpWinRemote = true; this.triggerVictory(); this.mpWinRemote = false;
  },

  // ---- the skull ----------------------------------------------------------------------------------------
  // Whoever lifts it from the altar wakes the house for everybody. They are the one the ghost wants.
  mpRelicTaken() {
    const N = this.net; N.relicCarrier = N.id; N.winner = N.id;
    N.toAll('relic', { by: N.id });
  },
  mpRelic(from, d) {
    const N = this.net, name = N.nameOf(from); N.relicCarrier = from; N.winner = from; this.relicTaken = true;
    if (N.isGhost) { if (!(d && d.pass)) GhostPlayer.onRelic(from); else this.hud.toast(T('{name} carries the skull now', { name })); return; }
    if (d && d.pass) { this.hud.toast(T('{name} carries the skull now', { name })); return; }
    this.hud.alert(T('{name} has the skull', { name })); this.hud.toast('Get them to the front door');
    this.scares.houseAwakens();
    this.updateObjective();
  },
  // a carrier who falls drops it to the nearest teammate still standing
  mpPassSkull() {
    const N = this.net, inv = this.inventory, it = inv.slots.find(s => s && s.id === 'relic'); if (!it) return;
    const c = this.camera.position, list = N.alivePeers(); if (!list.length) return;     // nobody else is up: it stays with you
    const near = list.sort((a, b) => ((a.room === this.currentRoom ? 0 : 1000) + Math.hypot(a.x - c.x, a.z - c.z)) - ((b.room === this.currentRoom ? 0 : 1000) + Math.hypot(b.x - c.x, b.z - c.z)))[0];
    inv.removeItem(it); N.toPeer(near.id, 'skull', {}); N.relicCarrier = near.id; N.winner = near.id;
    this.hud.toast(T('The skull falls from your hand to {name}', { name: near.name }));
  },
  mpSkullPassed(from) {
    const N = this.net, inv = this.inventory; N.relicCarrier = N.id; N.winner = N.id; this.relicTaken = true;
    if (!inv.has('relic')) inv.add(inv.makeItem('relic'));
    this.hud.alert('The skull is yours now. Run'); this.hud.toast(T('{name} fell. The skull is yours now', { name: N.nameOf(from) }));
    N.toAll('relic', { by: N.id, pass: 1 }); this.updateObjective();
  },

  // ---- the team panel ---------------------------------------------------------------------------------
  mpPaintTeam(dt, force) {
    const N = this.net; this.mpTeamT = (this.mpTeamT || 0) - dt; if (this.mpTeamT > 0 && !force) return; this.mpTeamT = 0.25;
    const rows = [{ id: N.id, name: N.name, av: N.avatarIdx, lives: this.mpLives, alive: N.isGhost || !this.isDead, talk: typeof VoiceChat !== 'undefined' && VoiceChat.speaking, me: true, ghost: N.isGhost }];
    N.peerList().forEach(p => rows.push({ id: p.id, name: p.name, av: p.avatarIdx, lives: p.lives, alive: p.isGhost || p.alive, talk: !!p.talkLive, me: false, carrier: N.relicCarrier === p.id, ghost: !!p.isGhost }));
    rows[0].carrier = N.relicCarrier === N.id;
    rows.sort((a, b) => (a.ghost ? 1 : 0) - (b.ghost ? 1 : 0));          // the hunters first, the ghost at the bottom
    const sig = rows.map(r => [r.id, r.name, r.lives, r.alive ? 1 : 0, r.talk ? 1 : 0, r.carrier ? 1 : 0].join(',')).join('|');
    if (sig === this.mpTeamSig) return; this.mpTeamSig = sig;
    const box = document.getElementById('mp-team'); box.textContent = '';
    rows.forEach(r => {
      const d = document.createElement('div'); d.className = 'mp-row' + (r.alive ? '' : ' down') + (r.me ? ' me' : '') + (r.talk ? ' talk' : '') + (r.ghost ? ' ghost' : '');
      const sw = document.createElement('i'); sw.style.background = r.ghost ? '#bfe6ee' : AVATAR_COLORS[r.av % AVATAR_COLORS.length]; d.appendChild(sw);
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = r.name + (r.carrier ? ' \u2620' : ''); d.appendChild(nm);
      const lv = document.createElement('span'); lv.className = 'lv'; lv.textContent = r.ghost ? T('Ghost') : this.mpPips(r.lives); d.appendChild(lv);
      const st = document.createElement('span'); st.className = 'st'; st.textContent = r.talk ? '\u266A' : (r.alive ? '' : '\u2020'); d.appendChild(st);
      box.appendChild(d);
    });
  }
});

// ---- a thing another player took leaves the world on your screen too ----------------------------------------
WorldItem.prototype.remoteTaken = function (by) {
  const g = this.game, N = g.net, it = this.item; this.picking = true;
  if (this.interactable) this.interactable.enabled = false;
  if (this.mesh.parent) this.mesh.parent.remove(this.mesh);
  if (this.light) this.light.visible = false;
  if (this.spot && this.spot.items) this.spot.items = this.spot.items.filter(x => x !== this);
  if (!by) return;
  if (it.def.kind === 'note') {
    // notes and clues are shared: whoever finds one, the whole team can read it
    const copy = g.inventory.makeItem('note', { text: it.text, truthful: it.truthful, tpl: it.tpl, clue: it.clue });
    g.inventory.add(copy); if (g.missions) g.missions.onPickup(copy);
    g.hud.toast(T('{name} found {what}', { name: N.nameOf(by), what: T(it.clue ? 'a clue' : 'a note') }));
  } else if (it.def.kind === 'key') g.hud.toast(T('{name} found the {item}', { name: N.nameOf(by), item: lc(T(it.def.name)) }));
};
