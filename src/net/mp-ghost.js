'use strict';
// ==========================================================================
// Co-op ghost. There is one ghost. The host's browser thinks for her (ghost-ai.js). Every other
// browser shows a "puppet": the same model, driven by the host's snapshots, with the local
// effects (footsteps, chase music, flickers when she steps into your room) played on your side.
// ==========================================================================
Object.assign(Ghost.prototype, {
  // Multiplayer has no AI ghost. On the ghost player's screen this body follows their camera (GhostPlayer);
  // on every hunter's screen it is a puppet that follows the ghost player's snapshots.
  setRole(isGhostPlayer) { this.puppet = !isGhostPlayer; this.aiEnabled = false; this.snap = null; this._chase = false; this.scripted = false; this.hiddenByScript = !!isGhostPlayer; },

  snapshot() {
    const P = this.P, q = v => Math.round(v * 100) / 100;
    return { r: this.roomId, x: q(this.x), z: q(this.z), y: q(this.yaw), s: this.state, ft: q(this.formTarget), d: q(this.dissolve), gy: q(this.groundY || 0),
      p: [P.jaw, P.arms, P.headTilt, P.headYaw, P.crawl, P.lean, P.scream].map(q), sees: this.sees ? 1 : 0, tg: this.tgId || 0, bn: this.banishT > 0 ? 1 : 0 };
  },
  applySnapshot(s) { this.snap = s; },

  // is she looking at the local player? (in co-op her eyes may be on one of your teammates)
  seesMe() { const N = this.game.net; return N && N.active ? (this.tgId === N.id && !!this.sees) : !!this.sees; },

  // she is only hunting in your ears when she is after you or close to you
  chaseWanted() {
    const N = this.game.net;
    return this.state === 'HUNT' && (!(N && N.active) || this.tgId === N.id || this.presence() > 0.2);
  },

  // she stepped into the room you are standing in: lights stutter, a whisper at the door
  enterFx() {
    const g = this.game;
    this.entering = 0.4; this.group.visible = false;
    g.flickerLights(1.0); g.audio.whisper({ x: this.x, y: 1.5, z: this.z }, 0.4); g.fear.add(4);
  },

  puppetStep(dt) {
    const g = this.game, N = g.net, s = this.snap;
    this.stunCd -= dt;
    if (!s) return;
    let moved = 0;
    if (s.r !== this.roomId) {
      this.roomId = s.r; this.x = s.x; this.z = s.z; this.yaw = s.y;
      if (s.r === g.currentRoom && s.s !== 'DORMANT') this.enterFx();
    } else {
      const k = Math.min(1, dt * 14), dx = s.x - this.x, dz = s.z - this.z;
      this.x += dx * k; this.z += dz * k; this.yaw += angleDiff(this.yaw, s.y) * k; moved = Math.hypot(dx * k, dz * k);
    }
    if (s.s !== this.state) this.setState(s.s);
    const P = this.P, n = ['jaw', 'arms', 'headTilt', 'headYaw', 'crawl', 'lean', 'scream'];
    for (let i = 0; i < n.length; i++) P[n[i]] = s.p[i];
    this.formTarget = s.ft; this.dissolve = s.d; this.groundY = s.gy; this.sees = !!s.sees; this.tgId = s.tg; this.banishT = s.bn ? 0.5 : 0; this.scripted = false;
    this.mvSpeed = (this.mvSpeed || 0) + ((moved / Math.max(dt, 0.001)) - (this.mvSpeed || 0)) * Math.min(1, dt * 6);
    this.stepT = (this.stepT || 0) - dt;
    if (this.mvSpeed > 0.5 && this.stepT <= 0) { this.stepT = this.state === 'HUNT' ? 0.3 : 0.62; this.stepSound(); }
    const want = this.chaseWanted(); if (want !== this._chase) { this._chase = want; g.audio.setChase(want); }
    this.checkFlashlight();
  },

  // after she kills somebody she loses the scent for a while
  afterKill() {
    this.lastKnown = null; this.noticeT = 0; this.safeT = 8;
    if (this.state === 'HUNT') this.beginSearch(6);
  }
});
