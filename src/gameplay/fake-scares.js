// ==========================================================================
// Jumpscares that are NOT the ghost. Things in the house that make you jump: a face in the dark,
// a hanged figure dropping from the ceiling, a doll whose head turns, handprints slamming onto the
// wall, crows bursting at you. None of them can hurt you, none of them is her, and the real ghost
// is never moved for them. All props are built once (and compiled behind the menu), then reused.
// ==========================================================================
class FakeScares {
  constructor(game) { this.game = game; this.active = null; this.props = null; this.decals = []; }
  get names() { return ['face', 'hanged', 'doll', 'hands', 'crows']; }

  // ---- props -----------------------------------------------------------------------------------
  build() {
    if (this.props) return this.props;
    const g = this.game, std = (k, c, r, o) => Cache.mat('fs.' + k, () => new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: r === undefined ? 0.8 : r }, o || {})));
    const M = (geo, mat, x, y, z, parent) => { const m = new THREE.Mesh(geo, mat); m.position.set(x || 0, y || 0, z || 0); m.castShadow = true; parent.add(m); return m; };
    // a body wrapped in a grey sheet, hanging from a rope
    const hanged = new THREE.Group(), swing = new THREE.Group(); hanged.add(swing);
    // a dirty, stained sheet (dark, so the flashlight does not turn it into a white pipe), shoulders and a bowed head
    // (very dark albedo on purpose: the flashlight at arm's length is strong enough to bleach anything lighter to white)
    const sheet = std('sheet3', 0x0b0a08, 1, { metalness: 0 }), rope = std('rope', 0x2a2014, 1), skin = std('skin3', 0x0e0c0a, 1);
    const ropeM = M(new THREE.CylinderGeometry(0.012, 0.012, 1, 5), rope, 0, -0.5, 0, swing);
    const body = new THREE.Group(); swing.add(body);
    const sh = M(new THREE.SphereGeometry(0.24, 14, 10), sheet, 0, -0.42, 0, body); sh.scale.set(1, 0.45, 0.62);       // shoulders under the sheet
    M(new THREE.CylinderGeometry(0.2, 0.15, 1.05, 12, 3), sheet, 0, -0.95, 0, body).scale.set(1, 1, 0.7);              // torso, a little flat
    const hd = M(new THREE.SphereGeometry(0.13, 14, 12), sheet, 0, -0.2, 0.04, body); hd.scale.set(1, 1.15, 1); hd.rotation.x = 0.5;   // head bowed forward
    M(new THREE.CylinderGeometry(0.17, 0.2, 0.3, 12, 1, true), sheet, 0, -1.6, 0, body).scale.set(1, 1, 0.75);        // the sheet hanging loose below
    M(new THREE.CylinderGeometry(0.04, 0.03, 0.42, 6), skin, -0.06, -1.85, 0, body); M(new THREE.CylinderGeometry(0.04, 0.03, 0.42, 6), skin, 0.06, -1.85, 0, body);
    M(new THREE.CylinderGeometry(0.03, 0.022, 0.55, 6), skin, -0.21, -1.1, 0, body).rotation.z = 0.08; M(new THREE.CylinderGeometry(0.03, 0.022, 0.55, 6), skin, 0.21, -1.1, 0, body).rotation.z = -0.08;
    hanged.visible = false; g.scene.add(hanged);
    // a porcelain doll in a faded dress; the head turns on its own pivot
    const doll = new THREE.Group();
    // an old porcelain doll: grimy grey face, black glass eyes too big for it, a filthy dark dress, limp arms
    const dress = std('dress', 0x2a1a1c, 0.95), porc = std('porcelain', 0xa8a092, 0.45), hair = std('hair', 0x140c08, 0.95);
    M(new THREE.CylinderGeometry(0.07, 0.2, 0.42, 14), dress, 0, 0.21, 0, doll);
    M(new THREE.CylinderGeometry(0.018, 0.015, 0.22, 6), porc, -0.1, 0.3, 0.02, doll).rotation.z = 0.25; M(new THREE.CylinderGeometry(0.018, 0.015, 0.22, 6), porc, 0.1, 0.3, 0.02, doll).rotation.z = -0.25;
    const head = new THREE.Group(); head.position.y = 0.52; doll.add(head);
    const skull = M(new THREE.SphereGeometry(0.1, 16, 14), porc, 0, 0, 0, head); skull.scale.set(0.95, 1.05, 0.95);
    M(new THREE.SphereGeometry(0.106, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), hair, 0, 0.012, -0.015, head);
    M(new THREE.CylinderGeometry(0.06, 0.03, 0.2, 8), hair, -0.075, -0.07, -0.03, head); M(new THREE.CylinderGeometry(0.06, 0.03, 0.2, 8), hair, 0.075, -0.07, -0.03, head);
    const eye = std('eye', 0x020202, 0.05, { metalness: 0.3 });
    M(new THREE.SphereGeometry(0.026, 10, 8), eye, -0.036, 0.012, 0.08, head); M(new THREE.SphereGeometry(0.026, 10, 8), eye, 0.036, 0.012, 0.08, head);
    M(new THREE.BoxGeometry(0.035, 0.007, 0.01), std('mouth', 0x2a0606, 0.6), 0, -0.045, 0.092, head);
    M(new THREE.BoxGeometry(0.004, 0.06, 0.004), std('crack', 0x1a1612, 0.9), 0.05, 0.03, 0.085, head).rotation.z = 0.4;    // a crack down one cheek
    doll.visible = false; g.scene.add(doll);
    this.props = { hanged, swing, ropeM, body, doll, head };
    return this.props;
  }
  // compile their shaders once, behind the menu, so the first scare never stalls the frame
  prewarm(renderer, camera) {
    const p = this.build(); p.hanged.visible = p.doll.visible = true;
    p.hanged.position.set(0, -50, 0); p.doll.position.set(0, -50, 0);
    try { renderer.compile(this.game.scene, camera); } catch (e) { /* best effort */ }
    p.hanged.visible = p.doll.visible = false;
    this.faceEl();
  }
  // the face is drawn once on a canvas: pale, hollow eyes, a mouth stretched too wide
  faceEl() {
    if (this.faceDiv) return this.faceDiv;
    const el = document.getElementById('jump-face'); if (!el) return null;
    const c = document.createElement('canvas'); c.width = 512; c.height = 512; const x = c.getContext('2d');
    const blob = (cx, cy, rx, ry, inner, outer) => { const gr = x.createRadialGradient(cx, cy, 0, cx, cy, Math.max(rx, ry)); gr.addColorStop(0, inner); gr.addColorStop(1, outer); x.save(); x.translate(cx, cy); x.scale(rx / Math.max(rx, ry), ry / Math.max(rx, ry)); x.translate(-cx, -cy); x.fillStyle = gr; x.beginPath(); x.arc(cx, cy, Math.max(rx, ry), 0, Math.PI * 2); x.fill(); x.restore(); };
    x.fillStyle = '#000'; x.fillRect(0, 0, 512, 512);
    // a gaunt grey face lit from below: long skull, hollow cheeks, deep sockets
    blob(256, 250, 135, 190, 'rgba(178,172,160,1)', 'rgba(20,18,16,0)');
    blob(256, 300, 110, 120, 'rgba(120,112,100,0.9)', 'rgba(30,26,22,0)');
    blob(180, 300, 40, 60, 'rgba(20,16,14,0.75)', 'rgba(20,16,14,0)'); blob(332, 300, 40, 60, 'rgba(20,16,14,0.75)', 'rgba(20,16,14,0)');   // cheeks sunk in
    [[205, 215], [307, 215]].forEach(([ex, ey]) => { blob(ex, ey, 46, 40, 'rgba(0,0,0,1)', 'rgba(10,8,6,0)'); blob(ex, ey + 2, 20, 16, 'rgba(0,0,0,1)', 'rgba(0,0,0,0.9)'); });
    [[208, 218], [304, 218]].forEach(([ex, ey]) => blob(ex, ey, 5, 5, 'rgba(230,226,210,0.95)', 'rgba(230,226,210,0)'));                     // two pinpoints of light
    blob(256, 268, 14, 22, 'rgba(15,12,10,0.8)', 'rgba(15,12,10,0)');                                                                          // nose, barely there
    // a mouth hanging open too far, torn at the corners
    x.fillStyle = '#050302'; x.beginPath(); x.moveTo(214, 330); x.quadraticCurveTo(256, 318, 298, 330); x.quadraticCurveTo(292, 418, 256, 432); x.quadraticCurveTo(220, 418, 214, 330); x.fill();
    x.strokeStyle = 'rgba(10,6,5,0.8)'; x.lineWidth = 2; [[214, 330, 196, 322], [298, 330, 316, 322]].forEach(([a, b, c2, d]) => { x.beginPath(); x.moveTo(a, b); x.lineTo(c2, d); x.stroke(); });
    // dark wet hair down both sides
    x.strokeStyle = 'rgba(6,5,4,0.85)'; for (let i = 0; i < 70; i++) { const s = i % 2 ? 1 : -1, x0 = 256 + s * (60 + Math.random() * 90); x.lineWidth = 1 + Math.random() * 3; x.beginPath(); x.moveTo(256 + s * Math.random() * 40, 60); x.bezierCurveTo(x0, 160, x0 + s * 20, 300, x0 + s * (10 + Math.random() * 40), 512); x.stroke(); }
    // film grain over all of it, then fade the edges to black
    const im = x.getImageData(0, 0, 512, 512), d = im.data; for (let i = 0; i < d.length; i += 4) { const n = (Math.random() - 0.5) * 38; d[i] += n; d[i + 1] += n; d[i + 2] += n; } x.putImageData(im, 0, 0);
    const bg = x.createRadialGradient(256, 256, 120, 256, 256, 300); bg.addColorStop(0, 'rgba(0,0,0,0)'); bg.addColorStop(1, 'rgba(0,0,0,1)');
    x.fillStyle = bg; x.fillRect(0, 0, 512, 512);
    el.style.backgroundImage = 'url(' + c.toDataURL('image/jpeg', 0.85) + ')';
    this.faceDiv = el; return el;
  }

  // ---- helpers ---------------------------------------------------------------------------------
  fwd() { const f = TMP.v1.set(0, 0, -1).applyQuaternion(this.game.camera.quaternion); f.y = 0; return f.normalize().clone(); }
  // a free floor point d metres ahead (turned by ang radians), or null
  // (tries the asked direction first, then a little to each side, so furniture right ahead does not cancel it)
  // overhead: the spot only has to be inside the room (a body hanging from the ceiling is above the furniture)
  ahead(d, ang, r, overhead) {
    const g = this.game, p = g.camera.position, f = this.fwd(), a0 = ang || 0, b = g.room.bounds;
    const ok = (x, z) => overhead ? (x > b.minX + 0.6 && x < b.maxX - 0.6 && z > b.minZ + 0.6 && z < b.maxZ - 0.6)
      : (!g.room.blocked(x, z, r || 0.4) && g.room.lineClear(p.x, p.z, x, z, 0.1));
    for (const off of [0, 0.35, -0.35, 0.6, -0.6]) {
      const c = Math.cos(a0 + off), s = Math.sin(a0 + off), dx = f.x * c - f.z * s, dz = f.x * s + f.z * c;
      for (let k = d; k > 1.2; k -= 0.25) { const x = p.x + dx * k, z = p.z + dz * k; if (ok(x, z)) return { x, z, d: k }; }
    }
    return null;
  }
  looking(x, y, z, cos) { const g = this.game, c = g.camera.position, to = TMP.v2.set(x - c.x, y - c.y, z - c.z).normalize(), f = TMP.v3.set(0, 0, -1).applyQuaternion(g.camera.quaternion); return f.dot(to) > (cos || 0.93); }
  sting() {                                                  // a sharp hit, then a cold metallic tail: loud, but clearly not her
    const a = this.game.audio;
    [523, 554, 740].forEach((f, i) => a.tone({ type: 'sawtooth', f0: f * 2, f1: f, dur: 0.5, gain: 0.16, lp: 3200, delay: i * 0.012 }));
    a.noise({ filter: 'bandpass', f0: 2400, q: 0.8, dur: 0.3, gain: 0.35 }); a.tone({ type: 'sine', f0: 90, f1: 40, dur: 0.5, gain: 0.5 });
    a.stingSoft();
  }
  canFire() {
    const g = this.game;
    return !this.active && !g.isDead && !g.hasWon && !g.cinema.active && !g.hiding.active && !g.scares.busy && !g.inputLocked && g.ghost.state !== 'HUNT' && g.isPlaying;
  }
  done(name) {
    const g = this.game; this.active = null; g.fear.add(0);
    if (g.story && g.story.onFakeScare) g.story.onFakeScare(name);
  }
  fire(name) {
    if (!this.canFire()) return false;
    const ok = this[name] && this[name]();
    if (ok) { this.active = name; this.game.fear.add(name === 'face' ? 16 : 12); }
    return !!ok;
  }
  random() {
    const g = this.game, list = this.names.filter(n => n !== 'face' || !(g.access.reduceFlashing || g.access.reduceScares));
    for (let i = 0; i < 4; i++) { const n = list[Math.floor(g.rand() * list.length)]; if (this.fire(n)) return n; }
    return null;
  }

  // ---- 1. a face in the dark, for a fraction of a second ---------------------------------------
  face() {
    const g = this.game, el = this.faceEl(); if (!el || g.access.reduceFlashing) return false;
    this.sting(); g.cameraShake(0.35);
    el.classList.add('on'); g.audio.say('[A face, right in front of you]');
    g.tweens.after(0.16, () => el.classList.remove('on'));
    g.tweens.after(0.9, () => this.done('face'));
    return true;
  }

  // ---- 2. a hanged figure drops out of the ceiling in front of you, and swings ------------------
  hanged() {
    const g = this.game, room = g.room, P = this.build(), spot = this.ahead(2.4, (g.rand() - 0.5) * 0.4, 0.35, true); if (!spot || room.H < 2.6) return false;
    const top = room.H, hang = 0.55;                                         // rope length when it stops
    P.hanged.position.set(spot.x, top, spot.z); P.hanged.rotation.y = Math.atan2(g.camera.position.x - spot.x, g.camera.position.z - spot.z) + Math.PI * (g.rand() < 0.5 ? 0 : 1);
    P.hanged.visible = true; P.swing.rotation.set(0, 0, 0);
    const setLen = L => { P.ropeM.scale.y = Math.max(0.01, L); P.ropeM.position.y = -L / 2; P.body.position.y = -L; };
    setLen(0.01); P.body.position.y = 0.6;                                    // starts up in the dark above the light
    g.audio.creak({ x: spot.x, y: top, z: spot.z }, 0.6, 0.4);
    g.tweens.add({ dur: 0.32, ease: Ease.inQuad, update: v => setLen(Math.max(0.01, v * hang)), done: () => {
      this.sting(); g.cameraShake(0.3); g.audio.thud({ x: spot.x, y: top - hang, z: spot.z }, 0.7); g.audio.say('[A body drops from the ceiling]');
      const t0 = g.time;
      g.tweens.add({ dur: 4.2, update: () => { const t = g.time - t0; P.swing.rotation.z = Math.sin(t * 2.6) * 0.32 * Math.exp(-t * 0.5); P.swing.rotation.x = Math.sin(t * 1.9) * 0.1 * Math.exp(-t * 0.5); },
        done: () => { if (this.active === 'hanged') this.clear(); this.done('hanged'); } });
      for (let i = 1; i < 4; i++) g.tweens.after(i * 1.1, () => g.audio.creak({ x: spot.x, y: top, z: spot.z }, 0.35, 0.6));
    } });
    return true;
  }

  // ---- 3. a doll on the floor. Look at it: its head snaps round to you, and it laughs ------------
  doll() {
    const g = this.game, P = this.build(), side = g.rand() < 0.5 ? -1 : 1, spot = this.ahead(3.4, side * 0.35, 0.25); if (!spot) return false;
    const c = g.camera.position, toCam = Math.atan2(c.x - spot.x, c.z - spot.z);
    P.doll.position.set(spot.x, 0, spot.z); P.doll.rotation.y = toCam + Math.PI * 0.9; P.head.rotation.set(0, 0, 0); P.doll.visible = true;
    g.audio.musicBox({ x: spot.x, y: 0.3, z: spot.z }, 0.12, false);
    let seen = 0, last = g.time, t = 0, turned = false, gone = false;
    const tw = g.tweens.add({ dur: 14, update: () => {
      const dt = g.time - last; last = g.time; t += dt; if (gone) return;
      const look = this.looking(spot.x, 0.4, spot.z, 0.95);
      if (look && !turned) { seen += dt; if (seen > 0.6) {
        turned = true; const want = angleDiff(P.doll.rotation.y, Math.atan2(g.camera.position.x - spot.x, g.camera.position.z - spot.z));
        P.head.rotation.y = want; P.head.rotation.z = 0.25; this.sting(); g.cameraShake(0.2);
        [880, 1046, 932, 1174].forEach((f, i) => g.audio.tone({ type: 'sine', f0: f, f1: f * 0.94, dur: 0.16, gain: 0.07, delay: 0.25 + i * 0.13, pos: { x: spot.x, y: 0.4, z: spot.z } }));
        g.audio.say('[The doll turns its head and giggles]');
      } }
      // after it has turned, the moment you look away it is gone
      if (turned && !look && t > 2) { gone = true; P.doll.visible = false; g.audio.whisper({ x: spot.x, y: 0.4, z: spot.z }, 0.25); tw.dead = true; this.done('doll'); }
    }, done: () => { if (!gone) { P.doll.visible = false; this.done('doll'); } } });
    return true;
  }

  // ---- 4. handprints slam onto the wall in front of you, one after another ----------------------
  hands() {
    const g = this.game, room = g.room, b = room.bounds, p = g.camera.position, f0 = this.fwd();
    // a wall in front of you (straight ahead, else a little to either side) that is close enough to see
    let f = null, tx, tz, t;
    for (const off of [0, 0.45, -0.45, 0.8, -0.8]) {
      const c = Math.cos(off), s = Math.sin(off), d = { x: f0.x * c - f0.z * s, z: f0.x * s + f0.z * c };
      const ax = d.x > 0.01 ? (b.maxX - p.x) / d.x : d.x < -0.01 ? (b.minX - p.x) / d.x : 1e9, az = d.z > 0.01 ? (b.maxZ - p.z) / d.z : d.z < -0.01 ? (b.minZ - p.z) / d.z : 1e9;
      const at = Math.min(ax, az);
      if (at >= 1.2 && at <= 7.5) { f = d; tx = ax; tz = az; t = at; break; }
    }
    if (!f) return false;
    const onX = tx < tz, wx = onX ? (f.x > 0 ? b.maxX - 0.03 : b.minX + 0.03) : p.x + f.x * t, wz = onX ? p.z + f.z * t : (f.z > 0 ? b.maxZ - 0.03 : b.minZ + 0.03);
    const ry = onX ? (f.x > 0 ? -Math.PI / 2 : Math.PI / 2) : (f.z > 0 ? Math.PI : 0), lat = onX ? [0, 1] : [1, 0];
    for (let i = 0; i < 5; i++) g.tweens.after(0.15 + i * 0.32, () => {
      const o = (i - 2) * 0.42 + (g.rand() - 0.5) * 0.15, y = 1.05 + g.rand() * 0.75;
      const m = g.world.addDecal(room, 'hand', wx + lat[0] * o, y, wz + lat[1] * o, ry + (g.rand() - 0.5) * 0.5, 0.62);
      // fresh, wet and dark red: visible on the wall even in the dark and through the fog
      m.material.fog = false; m.material.color.setHex(0xb01414); m.material.opacity = 0.95; m.material.needsUpdate = true;
      this.decals.push({ m, room });
      g.audio.thud({ x: wx, y, z: wz }, 0.8); g.cameraShake(0.08);
      if (i === 0) { this.sting(); g.audio.say('[Hands slam against the wall]'); }
    });
    g.tweens.after(7, () => { this.clearDecals(); this.done('hands'); });
    return true;
  }

  // ---- 5. crows burst out of the dark straight at you --------------------------------------------
  crows() {
    const g = this.game, f = this.fwd(), p = g.camera.position, spot = this.ahead(4.5, 0, 0.2); if (!spot) return false;
    g.scares.batSwarm(g.room, spot.x, spot.z, -f.x, -f.z, 18);
    for (let i = 0; i < 4; i++) g.tweens.after(i * 0.18, () => g.audio.tone({ type: 'sawtooth', f0: 760 + g.rand() * 120, f1: 380, dur: 0.22, gain: 0.12, lp: 2600, pos: { x: spot.x, y: 1.6, z: spot.z } }));
    this.sting(); g.cameraShake(0.25); g.audio.say('[Crows burst out of the dark]');
    g.tweens.after(2.8, () => this.done('crows'));
    return true;
  }

  // ---- cleanup -----------------------------------------------------------------------------------
  clearDecals() { this.decals.forEach(d => { d.room.group.remove(d.m); if (d.m.material) d.m.material.dispose(); }); this.decals = []; }
  clear() {
    if (this.props) { this.props.hanged.visible = false; this.props.doll.visible = false; }
    if (this.faceDiv) this.faceDiv.classList.remove('on');
    this.clearDecals(); this.active = null;
  }
}
