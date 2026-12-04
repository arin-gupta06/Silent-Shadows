'use strict';
// ==========================================================================
// SILENT SHADOWS: THE SAMHAIN EXTRACTION
// HorrorGame: renderer, camera, input, main loop. Systems live in other files:
//   core / world-data / audio / items / interact / doors / world / spots / rooms /
//   decor / hiding / ghost / ghost-ai / jumpscares / director / hud / run / debug
// ==========================================================================
const ROOM_CUTSCENES = ['parlor', 'bedroom', 'kitchen', 'library', 'nursery', 'cellar', 'crypt'];

class HorrorGame {
  constructor() {
    this.container = document.getElementById('game-container');
    I18N.load();
    this.cfg = CONFIG.difficulties.normal;
    // The soft female narrator is voiced by default. Character conversation (Dacre, Rowan) is text only
    // unless "Voice character dialogue" is turned on. Both choices are remembered.
    let narr = true, dlg = false;
    try { narr = localStorage.getItem('silentshadows.narration.v2') !== '0'; dlg = localStorage.getItem('silentshadows.dialogue.v1') === '1'; } catch (e) { /* storage blocked */ }
    this.access = { reduceFlashing: false, reduceScares: false, subtitles: true, narration: narr, dialogue: dlg };
    this.keys = {}; this.isLocked = false;
    this.isPlaying = false; this.isDead = false; this.hasWon = false;
    this.transitioning = false; this.inputLocked = false; this.testMode = false; this.paused = false; this.midnight = false;
    this.clockT = 0; this.time = 0; this.stage = 0;
    // Two seeded streams. rng: gameplay decisions (ghost, scares). frng: per-frame chances.
    this.rng = new RNG('boot'); this.frng = new RNG('boot:frame');
    this.currentRoom = 'corridor'; this.room = null; this.currentRoomChanged = false;
    this.unlocked = new Set(); this.prevLayout = null; this.seed = '';
    this.flashlightOn = true; this.battery = 100; this.lighterOn = false; this.flashFlicker = 0;
    this.isCrouching = false; this.isSprinting = false; this.stamina = 1; this.winded = false; this.sprintHold = 0;
    this.micActive = false; this.micLevel = 0; this.analyser = null; this.audioCtx = null;
    this.redAlert = false; this.looseItems = []; this.shakeA = 0; this.look = null;
    this.camHeight = CONFIG.player.eye; this.bobAmp = 0; this.headBob = 0; this.lastStep = 0;
    this.euler = new THREE.Euler(0, 0, 0, 'YXZ'); this.baseFov = CONFIG.player.fov;
    this.lagDir = new THREE.Vector3(0, 0, -1);
    this.clock = new THREE.Clock();

    this.initThree();
    this.tweens = new Tweens();
    this.audio = new AudioEngine(this);
    this.voice = Voice; Voice.attach(this);
    this.net = Net; Net.attach(this); this.replaying = false; this.mpLives = NET_CFG.lives; this.mpShieldUntil = 0; this.mpSpectating = false;
    this.inventory = new Inventory(this);
    this.hud = new HUD(this);
    this.world = new World(this);
    this.interact = new InteractionSystem(this);
    this.hiding = new Hiding(this);
    this.scares = new Jumpscares(this);
    this.fakes = new FakeScares(this);
    this.fear = new FearSystem(this);
    this.screenFX = new ScreenFX(this);
    this.atmosphere = new Atmosphere(this);
    this.director = new ScareDirector(this);
    this.story = new StoryDirector(this);
    this.ghost = new Ghost(this);
    this.power = new PowerGrid(this);
    this.missions = new MissionSystem(this);
    this.combat = new Combat(this);
    this.canTake = item => this.missions.canTake(item);
    this.cinema = new Cinema(this);
    this.menu = new MenuScene(this);
    this.initHardware();
    this.initMenu();
    this.initLanguage();
    this.setupEvents();
    this.newRun(null);
    this.warmup();
    this.hud.setBattery(100);
    this.animate();
  }

  // ------------------------------------------------------------------------
  // Renderer, lights
  // ------------------------------------------------------------------------
  initThree() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x010101);
    this.scene.fog = new THREE.FogExp2(0x030203, 0.1);
    this.camera = new THREE.PerspectiveCamera(CONFIG.player.fov, innerWidth / innerHeight, 0.05, 80);
    this.camera.position.set(0, CONFIG.player.eye, 9);
    this.scene.add(this.camera);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', stencil: false });
    try { this.quality = localStorage.getItem('silentshadows.gfx.v1') || 'high'; } catch (e) { this.quality = 'high'; }
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.setSize(innerWidth, innerHeight);
    this.renderer.outputEncoding = THREE.sRGBEncoding;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.85;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // washed-out, dirty film look for the whole house
    this.renderer.domElement.style.filter = 'saturate(0.55) sepia(0.18) contrast(1.15) brightness(0.92)';
    this.container.appendChild(this.renderer.domElement);

    // Flashlight lives in the scene (not on the camera) so the beam can lag behind the view
    this.flashBase = 2.8;
    this.flashlight = new THREE.SpotLight(0xfff1dc, this.flashBase, 24, Math.PI / 6, 0.55, 1.3);
    this.flashlight.castShadow = true;
    const sm = this.quality === 'high' ? 2048 : 1024; this.flashlight.shadow.mapSize.set(sm, sm); this.flashlight.shadow.camera.near = 0.1; this.flashlight.shadow.camera.far = 24; this.flashlight.shadow.bias = -0.0002;
    // pushes the shadow lookup off the surface along its normal: no striped "shadow acne" when the beam grazes walls and floors
    this.flashlight.shadow.normalBias = 0.025;
    this.flashTarget = new THREE.Object3D();
    this.scene.add(this.flashlight, this.flashTarget); this.flashlight.target = this.flashTarget;
    // faint glow around the player so nearby floor is never fully black
    this.fillOn = 0.2; this.fillOff = 0.03;
    this.fillLight = new THREE.PointLight(0xffe2c0, this.fillOn, 7, 2); this.camera.add(this.fillLight);
    // lighter flame (intensity only, never toggled, to keep shaders stable)
    this.lighterLight = new THREE.PointLight(0xff9a40, 0, 6, 2); this.camera.add(this.lighterLight); this.lighterLight.position.set(0.25, -0.2, -0.4);
    this.ambient = new THREE.AmbientLight(0x404660, 0.12); this.scene.add(this.ambient);
    this.lightningLight = null;
    // dust motes that follow the player
    const n = 420, pos = new Float32Array(n * 3);
    // (never right in front of your eyes, where a mote is drawn as a big block)
    for (let i = 0; i < n * 3; i += 3) { do { pos[i] = (Math.random() - 0.5) * 8; pos[i + 2] = (Math.random() - 0.5) * 8; } while (Math.hypot(pos[i], pos[i + 2]) < 0.9); pos[i + 1] = Math.random() * 3; }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    // soft round specks: plain points are hard-edged squares that read as broken pixels
    this.dust = new THREE.Points(geo, new THREE.PointsMaterial({ map: softDot(), color: 0xb8b0a0, size: 0.022, transparent: true, opacity: 0.4, depthWrite: false }));
    this.dust.frustumCulled = false; this.scene.add(this.dust);
  }

  // Graphics quality: High renders at the screen's full sharpness (up to 2x on high-DPI screens) with
  // crisp flashlight shadows; Balanced caps at 1.5x; Performance renders a little under 1x for slow GPUs.
  pixelRatio() {
    const dpr = window.devicePixelRatio || 1;
    return this.quality === 'performance' ? Math.min(dpr, 1) * 0.85 : this.quality === 'balanced' ? Math.min(dpr, 1.5) : Math.min(dpr, 2);
  }
  setQuality(q) {
    this.quality = q === 'balanced' || q === 'performance' ? q : 'high';
    try { localStorage.setItem('silentshadows.gfx.v1', this.quality); } catch (e) { /* storage blocked */ }
    this.renderer.setPixelRatio(this.pixelRatio()); this.renderer.setSize(innerWidth, innerHeight);
    const sm = this.quality === 'high' ? 2048 : 1024, sh = this.flashlight.shadow;
    if (sh.mapSize.x !== sm) { sh.mapSize.set(sm, sm); if (sh.map) { sh.map.dispose(); sh.map = null; } }
  }

  // Compile every room's shader variant once, behind the menu, so room changes never hitch
  warmup() {
    const rooms = Object.values(this.world.rooms), keep = this.room;
    rooms.forEach(r => { rooms.forEach(o => { o.group.visible = o === r; }); this.renderer.compile(this.scene, this.camera); this.renderer.render(this.scene, this.camera); });
    rooms.forEach(o => { o.group.visible = o === keep; });
    // weapon viewmodels: build and compile them once so the first draw never hitches
    ['bat', 'crowbar', 'flaregun', 'pistol'].forEach(id => { this.combat.model(id).visible = true; });
    this.combat.rig.matrix.copy(this.camera.matrixWorld); this.renderer.compile(this.combat.viewScene, this.camera);
    Object.values(this.combat.models).forEach(m => { m.visible = false; });
    // the non-ghost jumpscare props, compiled now so the first one never stalls the frame
    try { this.fakes.prewarm(this.renderer, this.camera); } catch (e) { console.warn('fake scare prewarm failed', e); }
    // the opening cutscene is built and compiled now, so pressing Begin the night never stalls
    try { this.cinema.prepare('opening'); } catch (e) { console.warn('opening prepare failed', e); }
  }

  rand() { return this.rng.next(); }
  frand() { return this.frng.next(); }

  // locks opened with a key this run (rooms that started open do not count)
  get keysUsed() { return this.unlocked.size - (this.layout && this.layout.open ? this.layout.open.length : 0); }
  get hasRelic() { return this.inventory.has('relic'); }
  get hasKey() { return this.inventory.keys().some(k => k.def.keyId !== 'fake'); }
  eyeHeight() { return this.isCrouching ? CONFIG.player.crouchEye : CONFIG.player.eye; }
  canAct() { return this.isPlaying && !this.isDead && !this.hasWon && !this.transitioning && !this.inputLocked && !this.hud.noteOpen && (this.isLocked || this.testMode); }
  spotPos(def) { return { x: def.x, y: 1.0, z: def.z }; }

  // ------------------------------------------------------------------------
  // Camera control: pose override, forced look, shake
  // ------------------------------------------------------------------------
  setCameraPose(x, y, z, yaw, pitch) { this.camera.position.set(x, y, z); this.euler.set(pitch || 0, yaw, 0, 'YXZ'); }
  forceLook(target, rate) { this.look = { target, rate: rate || 8 }; }
  releaseLook() { this.look = null; }
  cameraShake(a) { this.shakeA = Math.max(this.shakeA, a); }

  applyCamera(dt) {
    const cam = this.camera, t = this.time;
    if (this.look) {
      const d = TMP.v1.copy(this.look.target).sub(cam.position);
      const yaw = Math.atan2(-d.x, -d.z), pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
      this.euler.y += angleDiff(this.euler.y, yaw) * Math.min(1, dt * this.look.rate);
      this.euler.x += (pitch - this.euler.x) * Math.min(1, dt * this.look.rate);
    }
    const f = this.fear.level, sway = f * f;
    this.shakeA = Math.max(0, this.shakeA - dt * 1.6);
    const s = this.shakeA;
    TMP.e1.set(this.euler.x + (Math.random() - 0.5) * s * 0.06 + Math.sin(t * 0.7) * sway * 0.01, this.euler.y + (Math.random() - 0.5) * s * 0.06, (Math.sin(t * 0.9) * sway * 0.02) + (Math.random() - 0.5) * s * 0.05, 'YXZ');
    cam.quaternion.setFromEuler(TMP.e1);
    const fov = this.baseFov + (this.isSprinting ? CONFIG.player.sprintFov - CONFIG.player.fov : 0) * 1 + (this.hiding.active ? -8 : 0);
    if (!this.tweens.list.some(tw => tw.key === 'deathfov')) {
      const nf = Math.abs(cam.fov - fov) < 0.01 ? fov : damp(cam.fov, fov, 6, dt);
      if (nf !== cam.fov) { cam.fov = nf; cam.updateProjectionMatrix(); }
    }
  }

  // Flashlight: beam trails the view a little, flickers with fear and low battery
  updateFlashlight(dt) {
    const cam = this.camera, fwd = TMP.v1.set(0, 0, -1).applyQuaternion(cam.quaternion);
    this.lagDir.lerp(fwd, Math.min(1, dt * 9)).normalize();
    const right = TMP.v2.set(1, 0, 0).applyQuaternion(cam.quaternion);
    this.flashlight.position.copy(cam.position).addScaledVector(right, 0.18).addScaledVector(TMP.v3.set(0, -1, 0), 0.16);
    this.flashTarget.position.copy(cam.position).addScaledVector(this.lagDir, 8);
    let on = this.flashlightOn && this.battery > 0 && !(this.hiding.active);
    let k = on ? 1 : 0;
    if (on && this.flashFlicker > 0.05 && Math.random() < this.flashFlicker * 0.12) k = this.access.reduceFlashing ? 0.6 : (Math.random() < 0.5 ? 0.1 : 0.5);
    this.flashlight.intensity = damp(this.flashlight.intensity, this.flashBase * k, k < 0.3 ? 40 : 14, dt);
    this.fillLight.intensity = this.flashlightOn && this.battery > 0 ? this.fillOn : this.fillOff;
    this.lighterLight.intensity = this.lighterOn ? 1.1 + Math.sin(this.time * 12) * 0.2 : 0;
    if (this.flashlightOn && this.isPlaying && !this.isDead) {
      this.battery = Math.max(0, this.battery - dt * 0.33 * this.cfg.drain * (this.midnight ? CONFIG.midnight.battery : 1) * (1 + this.ghost.presence() * 1.8));
      if (Math.floor(this.battery) !== this.lastBatInt) { this.lastBatInt = Math.floor(this.battery); this.hud.setBattery(this.battery); if (this.battery === 0) this.hud.toast('The flashlight dies'); if (this.lastBatInt === 20) this.story.onLowBattery(); }
    }
  }
  setFlashlight(on) { this.flashlightOn = on; }

  // ------------------------------------------------------------------------
  // Input
  // ------------------------------------------------------------------------
  setupEvents() {
    this.container.addEventListener('click', () => {
      if (!this.isLocked && this.isPlaying && !this.isDead && !this.hasWon && !this.hud.noteOpen && (!this.paused || this.clickHold)) this.container.requestPointerLock();
    });
    document.addEventListener('pointerlockchange', () => {
      this.isLocked = document.pointerLockElement === this.container;
      // losing the mouse (Esc, alt-tab) freezes the whole simulation. Getting it back resumes.
      if (!this.isLocked) { if (this.shouldPauseOnUnlock()) this.pause(); }
      else if (this.paused) this.resume();
    });
    document.addEventListener('pointerlockerror', () => { if (this.paused) document.getElementById('pause-sub').textContent = T('The browser needs a moment. Click Resume again'); });
    document.addEventListener('visibilitychange', () => { if (document.hidden && !this.testMode) this.pause(true); });
    document.addEventListener('mousemove', e => {
      if (!(this.isLocked || this.testMode) || this.look || this.inputLocked) return;
      this.euler.y -= (e.movementX || 0) * 0.0024;
      this.euler.x = clamp(this.euler.x - (e.movementY || 0) * 0.0024, -1.35, 1.35);
      const h = this.hiding;
      if (h.active) {
        this.euler.y = h.baseYaw + clamp(angleDiff(h.baseYaw, this.euler.y), -h.arc.yaw, h.arc.yaw);
        this.euler.x = clamp(this.euler.x, -h.arc.pitch, h.arc.pitch);
      }
    });
    window.addEventListener('keydown', e => {
      if (e.code === 'Backquote') { this.debug && this.debug.toggle(); return; }
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
      if (e.code === 'Space') e.preventDefault();
      if (e.code === 'Tab') { e.preventDefault(); if (!e.repeat && this.isPlaying && !this.isGhostPlayer) this.hud.toggleInventory(); return; }
      this.keys[e.code] = true;
      if (e.repeat) return;
      if (this.hud.noteOpen && (e.code === 'KeyE' || e.code === 'Escape' || e.code === 'Space')) { this.hud.closeNote(); return; }
      if (!this.isPlaying || this.isDead || this.hasWon) return;
      if (this.isGhostPlayer) {
        // the ghost has doors and four powers, nothing else
        if (e.code === 'KeyE') this.pressInteract();
        const m = /^Digit([1-4])$/.exec(e.code); if (m) GhostPlayer.ability(['hunt', 'flicker', 'blackout', 'sense'][Number(m[1]) - 1]);
        return;
      }
      if (e.code === 'KeyI') this.hud.toggleInventory();
      if (e.code === 'KeyE') this.pressInteract();
      if (e.code === 'KeyR') this.useSelected();
      if (e.code === 'KeyQ') this.dropSelected(e.shiftKey);
      if (/^Digit[1-8]$/.test(e.code)) this.inventory.select(Number(e.code.slice(5)) - 1);
      if ((e.code === 'KeyC' || e.code === 'ControlLeft') && !this.hiding.active && !this.inputLocked) {
        this.isCrouching = !this.isCrouching; this.paintStance();
      }
      if (e.code === 'KeyF' && !this.hiding.active) {
        this.flashlightOn = !this.flashlightOn; this.audio.click();
      }
    });
    window.addEventListener('keyup', e => {
      this.keys[e.code] = false;
      if (e.code === 'KeyE') this.interact.release();
    });
    window.addEventListener('mousedown', e => {
      if (!this.isLocked) return;
      if (this.isGhostPlayer) { if (e.button === 0 && this.isPlaying) GhostPlayer.attack(); return; }
      // left click swings or fires a weapon in hand, unless something interactable is under the reticle
      if (e.button === 0) { if (this.combat.wantsAttack()) this.combat.attack(); else this.pressInteract(); }
      else if (e.button === 2) this.useSelected();
    });
    window.addEventListener('mouseup', e => { if (e.button === 0) this.interact.release(); });
    window.addEventListener('contextmenu', e => e.preventDefault());
    // (the pixel ratio is re-read too: moving the window to another monitor keeps it sharp)
    window.addEventListener('resize', () => { this.camera.aspect = innerWidth / innerHeight; this.camera.updateProjectionMatrix(); this.renderer.setPixelRatio(this.pixelRatio()); this.renderer.setSize(innerWidth, innerHeight); });
    window.addEventListener('blur', () => { this.keys = {}; if (!this.testMode) this.pause(true); });
  }

  // ------------------------------------------------------------------------
  // Pause: nothing simulates (ghost, clock, tweens, audio) until the mouse is back
  // ------------------------------------------------------------------------
  shouldPauseOnUnlock() {
    return this.isPlaying && !this.isDead && !this.hasWon && !this.testMode && !this.hud.noteOpen && !this.cinema.active && !(this.debug && this.debug.open);
  }
  pause(releaseLock) {
    if (this.paused || !this.isPlaying || this.isDead || this.hasWon || this.cinema.active) return;
    this.paused = true; this.keys = {}; this.interact.cancelPending();
    if (this.audio.ctx && !(this.net && this.net.active)) this.audio.ctx.suspend();
    Voice.pause();
    this.paintPause();
    this.hud.showModal(document.getElementById('pause-modal'));
    if (releaseLock && document.pointerLockElement) document.exitPointerLock();
  }
  paintPause() {
    document.getElementById('pause-sub').textContent = T(this.net && this.net.active ? 'The night goes on without you. Be quick' : 'Nothing moves while you are away');
    document.getElementById('pause-stats').textContent = T('Time') + '  ' + document.getElementById('hud-clock').textContent + '\n' + T('Seed') + '  ' + this.seed;
  }
  resume() {
    if (!this.paused) return;
    this.paused = false;
    if (this.clickHold) { this.clickHold = false; document.getElementById('click-resume').classList.remove('on'); }
    else this.hud.hideModal(document.getElementById('pause-modal'));
    if (this.audio.ctx) this.audio.ctx.resume();
    Voice.resume();
    this.clock.getDelta();
  }
  paintStance() { document.getElementById('stance-indicator').textContent = T(this.isCrouching ? 'Crouching' : 'Standing'); }
  resumeClicked() {
    if (this.testMode || document.pointerLockElement === this.container) { this.resume(); return; }
    this.container.requestPointerLock();
  }

  pressInteract() {
    if (this.hiding.active) { if (!this.interact.focus) this.hiding.leave(); else this.interact.press(); return; }
    this.interact.press();
  }

  // ------------------------------------------------------------------------
  // Movement (sliding collision against furniture, walls and open doors)
  // ------------------------------------------------------------------------
  canStandAt(x, z) { return !this.room.blocked(x, z, CONFIG.player.radius); }
  // If the player ends up inside a collider (an arrival spot under furniture, a door leaf swinging into
  // them), move them to the nearest free floor so they can never be trapped where they stand.
  unstick() {
    const p = this.camera.position, nav = this.room && this.room.nav;
    if (!nav || this.canStandAt(p.x, p.z)) return false;
    const c = nav.nearestFree(...nav.cellOf(p.x, p.z)); if (!c) return false;
    const q = nav.center(c[0], c[1]); p.x = q.x; p.z = q.z; return true;
  }

  // Sprinting burns stamina. Empty means winded: you walk, gasp (a noise), and wait for it to refill.
  updateStamina(dt, sprinting) {
    const P = CONFIG.player;
    if (sprinting) {
      this.stamina = Math.max(0, this.stamina - dt * P.sprintDrain); this.sprintHold = P.sprintDelay;
      if (this.stamina <= 0 && !this.winded) { this.winded = true; this.audio.gasp(); this.makeNoise(this.camera.position.x, this.camera.position.z, this.currentRoom, 0.45, 'gasp'); this.hud.toast('You are winded'); }
    } else {
      this.sprintHold -= dt;
      if (this.sprintHold <= 0) this.stamina = Math.min(1, this.stamina + dt * P.sprintRegen * (this.isCrouching ? 1.4 : 1));
    }
    if (this.winded && this.stamina >= P.sprintMin) this.winded = false;
    this.hud.setSprint(this.stamina, this.winded);
  }

  updateMovement(dt) {
    if (!this.vel) this.vel = new THREE.Vector3();
    if (!this.canAct() || this.hiding.active) { this.vel.set(0, 0, 0); this.isSprinting = false; this.updateStamina(dt, false); return; }
    const k = this.keys, P = CONFIG.player, ghostP = !!this.isGhostPlayer;
    const wantsMove = !!(k.KeyW || k.KeyA || k.KeyS || k.KeyD || k.ArrowUp || k.ArrowDown || k.ArrowLeft || k.ArrowRight);
    // the ghost player never sprints or tires: her pace comes from her state (see GhostPlayer.speed)
    this.isSprinting = !ghostP && !!(k.ShiftLeft || k.ShiftRight) && !this.isCrouching && !this.winded && this.stamina > 0 && wantsMove;
    if (!ghostP) this.updateStamina(dt, this.isSprinting);
    const speed = ghostP ? GhostPlayer.speed() : this.isCrouching ? P.crouch : this.isSprinting ? P.sprint : P.walk;
    const mz = Number(!!(k.KeyW || k.ArrowUp)) - Number(!!(k.KeyS || k.ArrowDown)), mx = Number(!!(k.KeyD || k.ArrowRight)) - Number(!!(k.KeyA || k.ArrowLeft));
    const target = this.isCrouching ? P.crouchEye : P.eye;
    this.camHeight = damp(this.camHeight, target, 10, dt);
    const fwd = TMP.v1.set(0, 0, -1).applyQuaternion(this.camera.quaternion); fwd.y = 0; fwd.normalize();
    const right = TMP.v2.set(1, 0, 0).applyQuaternion(this.camera.quaternion); right.y = 0; right.normalize();
    const mv = TMP.v3.set(0, 0, 0); if (mz) mv.addScaledVector(fwd, mz); if (mx) mv.addScaledVector(right, mx);
    // velocity eases toward the input (about 0.1 s to full speed, a little quicker to stop): smooth, still responsive
    const wants = mv.lengthSq() > 0, p = this.camera.position;
    if (wants) mv.normalize().multiplyScalar(speed);
    const v = this.vel; v.lerp(mv, 1 - Math.exp(-(wants ? 14 : 20) * dt));
    if (v.lengthSq() < 1e-4) v.set(0, 0, 0);
    let moving = false;
    if (v.lengthSq() > 0) {
      const nx = p.x + v.x * dt, nz = p.z + v.z * dt;
      // already overlapping something: let the player walk out of it (inside the room bounds) instead of freezing
      const b = this.room.bounds, r = P.radius, stuck = !this.canStandAt(p.x, p.z);
      const ok = (x, z) => this.canStandAt(x, z) || (stuck && x > b.minX + r && x < b.maxX - r && z > b.minZ + r && z < b.maxZ - r);
      if (ok(nx, p.z)) p.x = nx; else v.x = 0;
      if (ok(p.x, nz)) p.z = nz; else v.z = 0;
    }
    if (wants) {
      moving = true;
      this.headBob += dt * (this.isSprinting ? 12 : this.isCrouching ? 6 : 8);
      const now = performance.now(), interval = this.isSprinting ? 320 : this.isCrouching ? 700 : 480;
      if (now - this.lastStep > interval && !ghostP) {
        this.lastStep = now;
        const loud = this.isCrouching ? 0 : (this.isSprinting ? CONFIG.loudness.sprint : CONFIG.loudness.walk);
        this.audio.footstep(this.room.def.floor, this.isCrouching ? 0.35 : 1);
        if (loud > 0) this.makeNoise(p.x, p.z, this.currentRoom, loud, 'step');
      }
    }
    const bobT = moving ? (this.isSprinting ? 0.06 : this.isCrouching ? 0.012 : 0.03) : 0;
    this.bobAmp = damp(this.bobAmp, bobT, 8, dt);
    this.camera.position.y = this.camHeight + Math.sin(this.headBob) * this.bobAmp;
  }

  // Everything that makes sound feeds the ghost's hearing model
  makeNoise(x, z, roomId, loud, type, byGhost) {
    if (byGhost || !this.ghost || this.isGhostPlayer) return;          // the ghost player makes no noise for herself
    if (this.replaying) return;                                   // somebody else's action replayed here: they already told the host
    if (type === 'step' || type === 'door' || type === 'thrown' || type === 'gasp') this.noiseDisplay = Math.max(this.noiseDisplay || 0, loud * 55);
    if (this.net && this.net.active) { this.net.noise(x, z, roomId, loud, type); return; }   // co-op: the host's ghost does the listening
    this.ghost.hear({ x, z, room: roomId, loud, type });
  }

  // ------------------------------------------------------------------------
  // Main loop
  // ------------------------------------------------------------------------
  animate() {
    requestAnimationFrame(() => this.animate());
    const dt = Math.min(this.clock.getDelta(), 0.1);
    this.readMic(dt);
    // the voice keeps its own timing in game seconds: frozen while paused, running during cutscenes
    if (!this.paused) Voice.update(dt);
    // a cutscene or the menu backdrop takes over the renderer: same context, different scene and camera
    if (this.cinema && this.cinema.active) { this.cinema.update(dt); if (this.cinema.ctx) this.renderer.render(this.cinema.ctx.scene, this.cinema.ctx.camera); return; }
    if (this.menu && this.menu.active && this.menu.built) { this.menu.update(dt); this.renderer.render(this.menu.scene, this.menu.camera); return; }
    this.step(dt);
    if (this.room && this.room.mirror) renderMirror(this, this.room.mirror);
    this.renderer.render(this.scene, this.camera);
    this.combat.renderView(this.renderer, this.camera);
  }

  step(dt) {
    const mp = !!(this.net && this.net.active);
    if ((this.paused && !mp) || (this.cinema && this.cinema.active)) return;     // in co-op the night does not wait for one player
    this.time += dt;
    const alive = this.isPlaying && !this.isDead && !this.hasWon;
    const world = this.isPlaying && !this.hasWon && (alive || mp);              // ...and goes on while you are down
    if (world) { this.clockT += dt; }
    this.tweens.update(dt);
    if (!this.room) return;
    if (world) {
      this.updateStage(); this.updateClock(); this.updateNight(); this.updateWards(dt);
      if (alive && this.isGhostPlayer) {
        // multiplayer, playing the ghost: walk, doors, powers. No items, story, scares or nerves.
        this.updateMovement(dt);
        this.interact.update(dt);
        GhostPlayer.update(dt);
      } else if (alive) {
        this.updateMovement(dt);
        this.story.update(dt); this.updateRoomCutscene();
        this.interact.update(dt);
        this.hiding.update(dt);
        this.updateLooseItems(dt);
        this.updateMicrophone(dt);
        this.checkExitApproach();
        this.updateResupply(dt);
        this.director.update(dt);
        this.fear.update(dt);
        this.missions.update(dt);
      } else if (this.mpSpectating) this.mpSpectate(dt);
    }
    if (mp) this.net.update(dt);
    this.ghost.update(dt);
    this.power.update(dt);
    this.combat.update(dt);
    if (this.doorSrc !== this.world.doors) { this.doorSrc = this.world.doors; this.doorList = Object.values(this.world.doors); }
    const doors = this.doorList;
    for (let i = 0; i < doors.length; i++) doors[i].update(dt);
    this.room.updaters.forEach(fn => fn(dt, this.time));
    this.atmosphere.update(dt);
    this.updateFlashlight(dt);
    this.applyCamera(dt);
    this.updateDust(dt);
    this.screenFX.update(dt);
    this.hud.updateGrain(dt);
    this.updateAudioState(dt);
    this.currentRoomChanged = false;
  }

  updateDust(dt) {
    const p = this.dust.geometry.attributes.position.array, c = this.camera.position;
    this.dust.position.set(c.x, 0, c.z);
    for (let i = 0; i < p.length; i += 3) { p[i + 1] += dt * 0.03; p[i] += Math.sin(this.time * 0.3 + i) * dt * 0.02; if (p[i + 1] > 3) p[i + 1] = 0; }
    this.dust.geometry.attributes.position.needsUpdate = true;
  }

  updateAudioState(dt) {
    const gh = this.ghost, pres = this.isGhostPlayer ? 0 : gh.presence();
    let pan = 0;
    if (gh.inPlayerRoom()) { const r = TMP.v1.set(1, 0, 0).applyQuaternion(this.camera.quaternion); pan = (gh.x - this.camera.position.x) * r.x + (gh.z - this.camera.position.z) * r.z; pan = clamp(pan / 6, -1, 1); }
    this.audio.setState(this.fear.v, this.stage / 3, pres, pan);
    this.audio.update(dt, this.camera);
    this.bpmT = (this.bpmT || 0) - dt;
    if (!this.domBpm) { this.domBpm = document.getElementById('hud-bpm'); this.domFear = document.getElementById('fear-fill'); }
    if (this.bpmT <= 0) { this.bpmT = 1.1; this.domBpm.textContent = Math.round(66 + this.fear.v * 0.95 + pres * 40 + Math.random() * 4) + ' bpm'; }
    this.paintPresence(pres, dt);
    // only touch the layout when the bar actually changes
    const fw = this.fear.v.toFixed(0); if (fw !== this.lastFearW) { this.lastFearW = fw; this.domFear.style.width = fw + '%'; }
  }

  // How near she is, in words and a bar (the edge glow and the heartbeat come from the same number).
  // First time she gets really close, a line says so, so the glow and the thumping are not a mystery.
  paintPresence(pres, dt) {
    if (!this.domPres) { this.domPres = { box: document.getElementById('hud-audio-meter'), fill: document.getElementById('presence-fill'), text: document.getElementById('presence-text') }; }
    this.presCd = (this.presCd || 0) - dt;
    const lvl = pres < 0.04 ? 0 : pres < 0.3 ? 1 : pres < 0.65 ? 2 : 3, key = lvl + ':' + Math.round(pres * 50);
    if (key === this.lastPresKey) return; this.lastPresKey = key;
    const P = this.domPres; P.fill.style.width = Math.round(pres * 100) + '%'; P.box.dataset.presence = lvl;
    const words = ['Quiet', 'Cold air', 'She is near', 'Right behind you'];
    if (P.text.dataset.lvl !== String(lvl)) { P.text.dataset.lvl = lvl; P.text.textContent = lvl ? T(words[lvl]) : '-'; }
    if (lvl >= 2 && (this.lastPresLvl || 0) < 2 && this.presCd <= 0 && this.isPlaying && !this.isDead) { this.presCd = 45; this.hud.toast(lvl === 3 ? 'She is right behind you' : 'The air turns cold. She is near'); }
    this.lastPresLvl = lvl;
  }

  // Called from the Begin / Skip click, so pointer lock is allowed here
  beginPlaying() {
    if (this.menu) this.menu.dispose();
    this.isPlaying = true; this.clockT = 0; this.clock.getDelta(); this.revivesLeft = this.maxRevives;
    this.audio.startAmbience(); this.container.requestPointerLock();
    document.getElementById('hud-layer').classList.add('live');
    this.story.start();
  }

  // In-game clock. Minutes since 11:00 PM. 11:14 PM at the start, midnight (60) at night.midnightAt
  // seconds of play, 6:00 AM (420) at night.dawnAt. Dawn is the deadline.
  gameMinutes() {
    const N = CONFIG.night, t = this.clockT;
    return t < N.midnightAt ? 14 + (t / N.midnightAt) * 46 : 60 + ((t - N.midnightAt) / (N.dawnAt - N.midnightAt)) * 360;
  }

  // Midnight changes the rules. Dawn ends the night.
  updateNight() {
    const N = CONFIG.night, m = this.gameMinutes();
    if (!this.midnight && this.clockT >= N.midnightAt) this.startMidnight();
    if (this.midnight && !this.warned4 && m >= 300) { this.warned4 = true; this.hud.toast('Two hours until dawn'); }
    if (this.midnight && !this.warned5 && m >= 360) { this.warned5 = true; this.hud.toast('One hour until dawn'); this.fear.add(8); }
    if (this.midnight && !this.warned6 && m >= 405) { this.warned6 = true; this.hud.toast('The sky is greying'); this.hud.alert('Dawn is close'); }
    if (this.clockT >= N.dawnAt) this.triggerDawn();
  }
  startMidnight() {
    this.midnight = true; this.warned4 = this.warned5 = this.warned6 = false;
    this.story.midnightToll();
    // the quiet rooms are not quiet any more, and the whole house loses power for a few seconds
    Object.values(this.world.rooms).forEach(r => {
      if (r.role !== 'safe') return;
      r.role = 'hostile'; r.lightLevel = Math.min(r.lightLevel, 0.25);
      if (r.baseLight !== undefined) r.baseLight = Math.min(r.baseLight, 0.25);
    });
    this.power.blackout(7); this.audio.buzz(null, 1.2);
    this.ghost.dormantT = 0; this.ghost.senseT = 20;
    if (this.isGhostPlayer) { this.tweens.after(2.5, () => { this.hud.alert('Midnight'); this.hud.toast('You are quicker now. The night is yours'); }); return; }
    this.tweens.after(2.5, () => { this.hud.toast('The quiet rooms are not quiet any more'); this.hud.alert('The house is awake'); });
    this.tweens.after(6.5, () => this.hud.toast('She can feel where you are'));
    this.fear.add(12); this.updateObjective();
  }
  triggerDawn() {
    if (this.net && this.net.active) { this.mpTeamOver('dawn'); return; }
    if (this.isDead || this.hasWon) return;
    this.isDead = true; this.inputLocked = true; this.audio.setChase(false); this.hud.clearRadio();
    this.hud.fade(true, 1400);
    this.tweens.after(1.5, () => this.showDeath('dawn'));
  }
  updateClock() {
    const m = Math.floor(this.gameMinutes()), total = 23 * 60 + m, day = total >= 1440, mm = total % 1440, h24 = Math.floor(mm / 60), min = mm % 60;
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    // a VHS camcorder timestamp: kept in its own format in every language
    this.hud.setClock((day ? 'Nov 1 1998 ' : 'Oct 31 1998 ') + h12 + ':' + String(min).padStart(2, '0') + (h24 >= 12 ? ' PM' : ' AM'));
  }

  // ------------------------------------------------------------------------
  // A run: seed -> layout -> world. Restart rebuilds everything (no page reload).
  // ------------------------------------------------------------------------
  newRun(seedText, keepSeed) {
    const seed = (seedText && String(seedText).trim().toUpperCase()) || RNG.randomSeed();
    let layout = null, tries = 0;
    do { layout = WORLD_DATA.generateLayout(new RNG(seed + (tries ? '#' + tries : '')), this.prevLayout); tries++; } while (!WORLD_DATA.validate(layout).ok && tries < 8);
    layout.seed = seed; this.seed = seed; this.layout = layout;
    this.rng = new RNG(seed + ':events'); this.frng = new RNG(seed + ':frame');
    this.prevLayout = { relicSpot: layout.relicSpot, keySpots: layout.keySpots };
    this.tweens.cancelAll(); this.atmosphere.phantomClear();
    this.combat.reset(); Voice.stop();
    this.world.build(layout);
    if (this.net) this.net.iaIndex = null;
    this.inventory.reset(); this.hiding.reset(); this.director.reset(); this.atmosphere.reset(); this.fear.reset();
    this.scares.saved = null; this.scares.busy = false; this.scares.exitDone = false;
    this.unlocked = new Set(layout.open || []); this.looseItems = []; this.seenCuts = new Set(); this.pendingCut = null;
    this.isDead = false; this.hasWon = false; this.inputLocked = false; this.transitioning = false; this.redAlert = false; this.look = null;
    this.lie = null; this.lieT = 8; this.lieWarned = false;
    this.midnight = false; this.paused = false; this.clickHold = false; document.getElementById('click-resume').classList.remove('on'); this.stamina = 1; this.winded = false; this.sprintHold = 0;
    this.battery = 100; this.lighterOn = false; this.flashlightOn = true; this.isCrouching = false; this.clockT = 0; this.stage = 0; this.relicTaken = false; this.wards = {}; this.revivesLeft = this.maxRevives; this.resupplyT = 0; this.resupplied = 0;
    this.camHeight = CONFIG.player.eye;
    this.hud.setBattery(100); this.hud.setHidden(false); this.hud.blackout(false);
    this.camera.fov = this.baseFov; this.camera.updateProjectionMatrix();
    this.ghost.reset();
    Object.values(this.world.rooms).forEach(r => { r.visited = false; });
    this.switchRoom('corridor', null);
    this.camera.position.set(0, CONFIG.player.eye, 9); this.euler.set(0, 0, 0, 'YXZ');
    this.updateObjective();
    const s = document.getElementById('menu-seed'); if (s) s.placeholder = seed;
    document.getElementById('hud-seed').textContent = T('Seed') + ' ' + seed;
    this.paintStance();
    console.log('[run] seed', seed, 'relic', layout.relicSpot, 'keys', JSON.stringify(layout.keySpots), 'locks', JSON.stringify(layout.keyForSlot));
  }

  switchRoom(roomId, arrivalDoor) {
    const room = this.world.rooms[roomId], prev = this.room;
    Object.values(this.world.rooms).forEach(r => { r.group.visible = r === room; });
    this.room = room; this.currentRoom = roomId; this.currentRoomChanged = true; room.visited = true;
    this.scene.fog.color.setHex(room.def.fog[0]); this.scene.fog.density = room.def.fog[1] * 1.6;
    this.ambient.color.setHex(room.def.ambient[0]); this.ambient.intensity = room.def.ambient[1] * 0.3;
    // the ghost sees in the dark
    if (this.isGhostPlayer) { this.ambient.color.setHex(0x9ab4c8); this.ambient.intensity = 0.85; this.scene.fog.density *= 0.55; }
    this.audio.setRoom(room);
    this.interact.clearFocus(); this.interact.cancelPending();
    if (this.vel) this.vel.set(0, 0, 0);
    if (this.fakes) this.fakes.clear();          // a doll or hanged figure never follows you into the next room
    if (arrivalDoor) {
      const s = arrivalDoor.spawn;
      this.camera.position.set(s[0], this.eyeHeight(), s[1]);
      this.euler.set(0, yawFromDir(arrivalDoor.n[0], arrivalDoor.n[1]), 0, 'YXZ');
      arrivalDoor.snap(true); arrivalDoor.autoClose = true;
      this.unstick();
    }
    if (prev && prev !== room) this.ghost.onPlayerRoomChange(prev.id, roomId);
    const human = this.isPlaying && !this.isGhostPlayer;       // the ghost player gets no story, flashbacks or traps
    if (human && prev !== room) this.story.onRoom(roomId);
    // first visit to a room: its flashback plays once nothing dangerous is happening
    if (human && prev !== room) this.pendingCut = (ROOM_CUTSCENES.includes(roomId) && !this.seenCuts.has(roomId) && !RoomStoryFlag.seen(roomId) && !this.relicTaken) ? { id: roomId, door: arrivalDoor } : null;
    this.updateObjective();
    if (room.trap && !room.trapDone && arrivalDoor && human) {
      if (this.pendingCut && this.pendingCut.id === roomId) room.trapAfterCut = arrivalDoor;   // the flashback goes first, then the trap
      else this.fireTrap(room, arrivalDoor);
    }
    this.hud.renderInventory();
  }

  // ------------------------------------------------------------------------
  // Room flashbacks. They tell the Hollow story piece by piece, once per room per run.
  // They wait while the ghost is hunting or you are hiding, and never play after the skull is taken.
  // ------------------------------------------------------------------------
  canPlayCutscene() {
    if (this.net && this.net.active) return false;          // co-op: nobody stands frozen watching a flashback while the others are in the dark
    if (this.testMode && !this.testCutscenes) return false;
    if (this.cinema.active || this.transitioning || this.isDead || this.hasWon || this.inputLocked || this.paused || this.hud.noteOpen) return false;
    if (this.hiding.active || this.hiding.busy || this.scares.busy) return false;
    const gh = this.ghost;
    if (gh.state === 'HUNT' || gh.state === 'STUNNED' || gh.scripted) return false;
    if (gh.inPlayerRoom() && gh.state !== 'DORMANT' && gh.state !== 'PATROL' && gh.distToPlayer() < 7) return false;
    return true;
  }
  updateRoomCutscene() {
    const pc = this.pendingCut; if (!pc || this.cinema.active) return;
    if (this.relicTaken || this.hasRelic || this.currentRoom !== pc.id) { this.pendingCut = null; return; }   // leaving the room defers it to the next first entry
    if (this.canPlayCutscene()) this.playRoomCutscene(pc);
  }
  playRoomCutscene(pc) {
    this.pendingCut = null; this.seenCuts.add(pc.id); RoomStoryFlag.mark(pc.id);
    this.inputLocked = true; this.keys = {}; this.interact.cancelPending(); this.interact.clearFocus(); this.hud.setPrompt(null, false); this.hud.clearRadio();
    // room stories are told by the narrator's voice, like the opening (character lines stay as text)
    this.cinema.play(pc.id, { skippable: true, narrate: true, fadeOut: 0.6, onDone: () => this.endRoomCutscene(pc) });
  }
  endRoomCutscene(pc) {
    this.inputLocked = false; this.clock.getDelta(); this.keys = {};
    const room = this.world.rooms[pc.id];
    // Skipping with Esc makes the browser release the mouse. That is not a request to pause:
    // go straight back to the house. Try to take the mouse back at once (works after a click or Space);
    // if the browser wants a click first, hold the world still behind a small "click to continue" hint.
    if (!this.isLocked && !this.testMode && !this.isDead) { this.holdForClick(); try { this.container.requestPointerLock(); } catch (e) { /* needs a click */ } }
    if (room && room.trapAfterCut) { const d = room.trapAfterCut; room.trapAfterCut = null; this.fireTrap(room, d); }
  }
  // Frozen like a pause (nothing moves, so she cannot catch you), but no menu: one click resumes.
  holdForClick() {
    if (this.paused || !this.isPlaying || this.isDead || this.hasWon) return;
    this.paused = true; this.clickHold = true; this.keys = {}; this.interact.cancelPending();
    if (this.audio.ctx) this.audio.ctx.suspend();
    Voice.pause();
    document.getElementById('click-resume').classList.add('on');
  }

  // Walk through an open doorway: ease to black, swap rooms, ease back in
  useDoor(door) {
    if (this.transitioning || !door.pair) return;
    if (this.isGhostPlayer && GhostPlayer.blockedDoor(door)) {          // a warded room: she is pushed back from the threshold
      const p = this.camera.position; p.x += door.n[0] * 0.7; p.z += door.n[1] * 0.7; if (this.vel) this.vel.set(0, 0, 0); return;
    }
    this.transitioning = true; this.interact.cancelPending(); this.keys = Object.assign({}, this.keys);
    this.hud.fade(true, 260);
    this.tweens.after(0.3, () => {
      const dest = door.pair.room.id;
      door.snap(false); door.autoClose = false;
      this.switchRoom(dest, door.pair);
      this.hud.fade(false, 420);
      this.tweens.after(0.2, () => { this.transitioning = false; });
    });
  }

  // Trap rooms: non-lethal, telegraphed, and never block the way out for long
  fireTrap(room, door) {
    room.trapDone = true;
    const kind = room.trap;
    if (kind === 'slam') {
      this.tweens.after(1.4, () => { door.slam(1); door.jam(11); this.lightsOut(6); this.audio.whisper(null, 0.6); this.cameraShake(0.3); this.fear.add(20); this.hud.toast('The door will not open'); this.audio.say('[The door slams shut]'); });
    } else if (kind === 'dark') {
      room.dark = true; this.hud.toast('The air is wrong in here');
      this.tweens.after(14, () => { room.dark = false; });
      for (let i = 0; i < 4; i++) this.tweens.after(1 + i * 2.2, () => this.audio.whisper(this.director.behind(), 0.5));
    } else if (kind === 'ghostwait' && !this.scares.ghostNear()) {
      // she is not near enough to be waiting in here: the room only sounds like she was
      const d = room.doors[0]; this.audio.growl(d ? { x: d.bx, y: 1.4, z: d.bz } : null); this.flickerLights(1.2); this.fear.add(10);
    } else if (kind === 'ghostwait' && !(this.net && this.net.active)) {
      const gh = this.ghost; this.scares.beginScript();
      const far = room.waypoints.slice().sort((a, b) => dist2D(b.x, b.z, this.camera.position.x, this.camera.position.z) - dist2D(a.x, a.z, this.camera.position.x, this.camera.position.z))[0];
      gh.formTarget = 1; gh.form = 0.9; gh.setPose({ headTilt: 0.2 });
      gh.place(far.x, far.z, Math.atan2(this.camera.position.x - far.x, this.camera.position.z - far.z), 0); gh.group.visible = true;
      this.fear.add(15); this.audio.growl({ x: far.x, y: 1.4, z: far.z });
      this.tweens.after(3.2, () => { this.scares.endScript(); });
    }
  }

  // ---- pistol resupply: with the pistol in your pack and no rounds left, a box turns up on the floor nearby ----
  updateResupply(dt) {
    const R = CONFIG.resupply, inv = this.inventory;
    const need = inv.has('pistol') && this.combat.ammo.pistol <= 0 && !this.looseItems.some(w => w.item.id === 'pistol_ammo') && (this.resupplied || 0) < R.max;
    if (!need || this.hiding.active || this.inputLocked) { if (!need) this.resupplyT = 0; return; }
    this.resupplyT = (this.resupplyT || 0) + dt;
    if (this.resupplyT < R.after) return;
    const p = this.camera.position, spots = this.room.waypoints.filter(w => { const d = dist2D(w.x, w.z, p.x, p.z); return d > 2.5 && d < 8; });
    if (!spots.length) { this.resupplyT = R.after - 10; return; }
    const w = spots[Math.floor(this.rand() * spots.length)];
    this.resupplyT = 0; this.resupplied = (this.resupplied || 0) + 1;
    this.spawnLoose(inv.makeItem('pistol_ammo'), w.x, 0.06, w.z, null, true);
    this.hud.toast('Something small glints on the floor nearby');
  }

  // ---- wards: a room the ghost cannot enter for a while (crucifix, holy water) ----------------------
  isWarded(roomId) { return !!(this.wards && this.wards[roomId] > 0); }
  wardRoom(roomId, sec, remote) { if (!remote && this.net && this.net.active) this.net.toAll('ward', { r: roomId, s: sec }); this.wards = this.wards || {}; this.wards[roomId] = Math.max(this.wards[roomId] || 0, sec); this.wardWarned = this.wardWarned || {}; this.wardWarned[roomId] = false; }
  updateWards(dt) {
    if (!this.wards) return;
    for (const id in this.wards) {
      const before = this.wards[id]; this.wards[id] -= dt;
      const here = id === this.currentRoom;
      if (before > CONFIG.ward.warn && this.wards[id] <= CONFIG.ward.warn && here && !this.wardWarned[id]) { this.wardWarned[id] = true; this.hud.toast('The ward is weakening'); }
      if (this.wards[id] <= 0) { delete this.wards[id]; if (here) { this.hud.toast('The ward has faded. She can come back'); this.audio.whisper(null, 0.4); } }
    }
  }

  flickerLights(sec) { this.atmosphere.flicker(this.access.reduceFlashing ? sec * 0.5 : sec); }
  lightsOut(sec, red) { this.atmosphere.lightsOut(sec); if (red) this.redAlert = true; }

  // ------------------------------------------------------------------------
  // Progress: stage (calm, uneasy, dread, panic), objective text
  // ------------------------------------------------------------------------
  updateStage() {
    const t = this.clockT, S = CONFIG.stageSeconds;
    const ts = t > S[2] ? 3 : t > S[1] ? 2 : t > S[0] ? 1 : 0;
    const ps = this.hasRelic ? (this.ghost.relicChase && this.ghost.relicT > CONFIG.relicChase.grace + 25 ? 3 : 2) : this.keysUsed >= 2 ? 2 : (this.keysUsed >= 1 || this.hasKey) ? 1 : 0;
    const st = Math.max(ts, ps);
    if (st !== this.stage) { this.stage = st; if (!this.isGhostPlayer) this.hud.toast(['', 'The house stirs', 'Something is hunting for you', 'It is awake'][st] || ''); this.scene.fog.density = this.room.def.fog[1] * 1.6 * (1 + st * 0.12); }
  }

  // The objective comes from the mission chain (src/gameplay/missions.js), read from live game state
  updateObjective() { if (this.missions) this.missions.refresh(); }

  // ------------------------------------------------------------------------
  // Events from the interaction layer
  // ------------------------------------------------------------------------
  onDoorUnlocked(door, key) {
    if (door.def.slot === 'crypt') this.story.onGateUnlocked();
    this.unlocked.add(door.def.slot); this.inventory.removeItem(key);
    this.makeNoise(door.bx, door.bz, door.room.id, 0.3, 'unlock'); this.updateObjective();
  }
  onExitOpened(door) {
    this.scares.exitScare();
    if (door.chains) door.chains.forEach(c => { c.visible = false; });
    this.hud.toast('The chains fall away');
  }
  checkExitApproach() {
    const g = this.world.doors.c_exit;
    if (this.hasRelic && this.currentRoom === 'corridor' && this.camera.position.z > 5) this.story.onNearExit();
    if (this.hasRelic && this.currentRoom === 'corridor' && this.camera.position.z > 9.2 && !this.scares.exitDone && this.ghost.state !== 'HUNT') this.scares.exitScare();
    if (g && g.st === 'open' && g.t > 0.6 && this.currentRoom === 'corridor' && this.camera.position.z > 11.2 && !this.hasWon) this.triggerVictory();
  }
  onItemPickedUp(wi) {
    const it = wi.item, g = this;
    this.missions.onPickup(it); this.combat.onPickup(it);
    this.story.onPickup(it);
    this.looseItems = this.looseItems.filter(x => x !== wi);
    this.updateObjective();
    if (it.def.mimic === 'key') {
      this.tweens.after(0.4, () => { this.scares.fakeout('painting'); this.makeNoise(g.camera.position.x, g.camera.position.z, g.currentRoom, 0.8, 'crash'); this.hud.toast('It was a trap'); this.fear.add(16); });
    } else if (it.def.mimic === 'relic') {
      this.tweens.after(0.3, () => { this.audio.growl(null); this.makeNoise(g.camera.position.x, g.camera.position.z, g.currentRoom, 0.95, 'curse'); this.hud.toast('A false relic. It heard that'); this.fear.add(20); });
    } else if (it.id === 'relic' && !this.relicTaken) {
      this.relicTaken = true; if (this.net && this.net.active) this.mpRelicTaken();
      const p = wi.mesh.position;
      this.scares.relic({ x: p.x, y: p.y, z: p.z });
    }
  }
  triggerVictory() {
    if (this.hasWon) return;
    if (this.net && this.net.active && !this.mpWinRemote) this.net.toAll('win', { by: this.net.id });
    this.hasWon = true; this.story.onEscaped(); this.audio.setChase(false); this.audio.stopAmbience(3); document.exitPointerLock();
    this.hud.fade(true, 900);
    this.tweens.after(1.0, () => {
      this.endScreen = { kind: 'win' }; this.paintEndScreen();
      this.hud.showModal(document.getElementById('victory-modal')); this.hud.fade(false, 100);
    });
  }
  // ---- second chances: a ghost kill does not have to end the night ------------------------------------
  get maxRevives() { const r = CONFIG.revives[this.cfg.label]; return r === undefined ? 2 : r; }
  // Brings you back where you fell, with everything you carry and every door you opened. She is sent far
  // away and your room is warded for a short while, so you get a breath before she comes again.
  revive() {
    if (!this.isDead || this.revivesLeft <= 0 || !this.endScreen || this.endScreen.type === 'dawn' || this.hasWon) return;
    this.revivesLeft--;
    this.hud.hideModal(document.getElementById('game-over-modal')); this.endScreen = null;
    const gh = this.ghost;
    this.releaseLook(); this.scares.busy = false; this.scares.endScript(false);
    gh.scripted = false; gh.hiddenByScript = false; gh.checking = null; gh.banishT = 0; gh.setLayers(0);
    gh.banishRoom = this.currentRoom;          // she re-forms far from where you died (not from an old crucifix room)
    gh.reappearFar();
    this.isDead = false; this.inputLocked = false; this.keys = {}; this.transitioning = false;
    this.camera.fov = this.baseFov; this.camera.updateProjectionMatrix();
    this.hud.blackout(false); this.hud.fade(false, 700); this.hud.setHidden(false);
    this.fear.set(45); this.wardRoom(this.currentRoom, 20);
    this.audio.setChase(false); this.audio.startAmbience(); this.container.requestPointerLock();
    this.tweens.after(0.1, () => { this.clock.getDelta(); });
    if (this.hiding.active) { this.hiding.busy = false; this.hiding.leave(true); }
    this.hud.alert('You are back on your feet');
    this.hud.toast(this.revivesLeft > 0 ? T('She lets go. {n} second chances left', { n: this.revivesLeft }) : 'She lets go. That was your last chance');
    this.screenFX.glitch(0.5);
  }
  showDeath(type) {
    if (this.net && this.net.active && type !== 'dawn') { this.mpOnDeath(type); return; }
    this.story.onDeath();
    this.audio.setChase(false); this.audio.stopAmbience(1.5); document.exitPointerLock();
    const lines = DEATH_TEXT[type] || DEATH_TEXT.ghost;
    this.endScreen = { kind: 'death', type, line: lines[Math.floor(Math.random() * lines.length)] };
    this.paintEndScreen();
    this.hud.showModal(document.getElementById('game-over-modal'));
  }
  // end screens are painted from English source text so a language switch can repaint them
  paintEndScreen() {
    const e = this.endScreen; if (!e) return;
    if (e.kind === 'mp') { this.mpPaintEnd(); return; }
    if (e.kind === 'win') { document.getElementById('win-stats').textContent = T('Escape time') + '  ' + this.formatElapsed() + '\n' + T('Seed') + '  ' + this.seed; if (this.net && this.net.active) this.mpPaintWin(); return; }
    document.querySelector('#game-over-modal .end-title').textContent = T(e.type === 'dawn' ? 'Dawn' : 'You died');
    document.getElementById('btn-retry').textContent = T('New house');
    const cont = document.getElementById('btn-continue'), can = e.type !== 'dawn' && this.revivesLeft > 0;
    cont.style.display = can ? '' : 'none';
    if (can) cont.textContent = T('Rise again') + ' (' + this.revivesLeft + ')';
    document.getElementById('death-sub').textContent = T(e.line);
    document.getElementById('death-stats').textContent = T(e.type === 'dawn' ? 'Night survived' : 'Time survived') + '  ' + this.formatElapsed() + '\n' + T('Seed') + '  ' + this.seed;
  }
  formatElapsed() { const s = Math.round(this.clockT); return Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's'; }

  // Retry without reloading: tear down and rebuild with a new (or the same) seed
  restart(sameSeed) {
    ['game-over-modal', 'victory-modal'].forEach(id => this.hud.hideModal(document.getElementById(id)));
    this.endScreen = null;
    const seed = sameSeed ? this.seed : null;
    this.prevLayout = sameSeed ? null : this.prevLayout;
    this.newRun(seed);
    this.isPlaying = true; this.hud.blackout(false); this.hud.fade(false, 100);
    this.audio.startAmbience(); this.container.requestPointerLock(); this.hud.clearRadio(); this.story.start();
    this.tweens.after(0.1, () => { this.clock.getDelta(); });
  }

  // ------------------------------------------------------------------------
  // Items: use, drop, throw
  // ------------------------------------------------------------------------
  useSelected() {
    const inv = this.inventory, it = inv.current;
    if (!it || this.hiding.busy) return;
    if (this.interact.use()) return;
    const gh = this.ghost, k = it.def.kind, hud = this.hud, p = this.camera.position;
    if (k === 'weapon') { if (!this.hiding.active) this.combat.attack(); return; }
    if (k === 'ritual') { hud.toast('An offering. It belongs on the crypt altar'); return; }
    const near = gh.inPlayerRoom() && gh.state !== 'DORMANT' && gh.distToPlayer();
    if (k === 'battery') {
      if (this.battery > 92) { hud.toast('The flashlight is nearly full'); return; }
      this.battery = Math.min(100, this.battery + 60); inv.removeItem(it); this.audio.battery(); hud.setBattery(this.battery); hud.toast('Battery replaced');
    } else if (k === 'lighter') { this.lighterOn = !this.lighterOn; this.audio.click(); hud.toast(this.lighterOn ? 'Lighter lit' : 'Lighter out'); }
    else if (k === 'crucifix') {
      // hold it up to her: she is cast out of this room, and the room is closed to her for a while
      if (near && near < CONFIG.ward.crucifixRange && gh.banish()) {
        this.wardRoom(this.currentRoom, CONFIG.ward.crucifix); it.charges--; this.fear.add(-12);
        hud.toast('She is cast out of this room'); this.audio.say('[A shriek, then silence]');
        if (it.charges <= 0) { inv.removeItem(it); hud.toast('The crucifix cracks'); } inv.emit('change');
      } else hud.toast('Nothing here to drive back');
    } else if (k === 'holywater') {
      const W = CONFIG.ward, spray = () => this.audio.noise({ filter: 'highpass', f0: 3000, dur: 0.6, gain: 0.12, pink: true });
      const used = () => { it.charges = Math.max(0, (it.charges || 1) - 1); if (it.charges <= 0) { inv.removeItem(it); hud.toast('The flask is empty'); } inv.emit('change'); };
      // sprayed straight at her: she is held where she stands for two minutes
      if (this.holyAimed(gh) && gh.bind(W.holyBind)) {
        spray(); used(); this.fear.add(-18); this.cameraShake(0.15);
        hud.toast('The holy water binds her. She cannot move for two minutes'); this.audio.say('[She shrieks, frozen in place]');
        return;
      }
      // sprinkled: the room is warded whether or not she is here; if she is here but not hit, she is cast out
      if (this.isWarded(this.currentRoom)) { hud.toast('This room is already warded'); return; }
      const cast = gh.inPlayerRoom() && gh.state !== 'BOUND' && gh.banish();
      this.wardRoom(this.currentRoom, W.holywater); used(); this.fear.add(cast ? -14 : -6); spray();
      hud.toast(cast ? 'The holy water burns her. She is gone from this room' : 'You sprinkle the holy water. She cannot enter this room for now');
    } else if (k === 'locket') {
      if (near && near < 10) { gh.stun(4); inv.removeItem(it); hud.toast('The locket crumbles to dust'); } else hud.toast('The locket stays cold');
    } else if (k === 'mirror') {
      if (it.charges <= 0) return;
      it.charges--; inv.emit('change');
      let msg = T('Nothing in the glass');
      if (gh.state !== 'DORMANT') {
        if (gh.inPlayerRoom()) { const dx = gh.x - p.x, dz = gh.z - p.z, f = TMP.v1.set(0, 0, -1).applyQuaternion(this.camera.quaternion), r = TMP.v2.set(1, 0, 0).applyQuaternion(this.camera.quaternion); const fa = dx * f.x + dz * f.z, ra = dx * r.x + dz * r.z; msg = T('In the glass: {where}, {m} m away', { where: T(Math.abs(fa) > Math.abs(ra) ? (fa > 0 ? 'ahead of you' : 'behind you') : (ra > 0 ? 'to your right' : 'to your left')), m: Math.round(Math.hypot(dx, dz)) }); }
        else msg = T('In the glass: it is in the {room}', { room: lc(T(gh.room.def.name)) }); }
      hud.toast(msg); this.audio.click(); if (it.charges <= 0) { inv.removeItem(it); hud.toast('The shard slips and shatters'); this.audio.glass(null); }
    } else if (k === 'musicbox') {
      inv.removeItem(it); const wi = this.spawnLoose(it, p.x + 0, 0.06, p.z, null, true);
      this.audio.musicBox({ x: wi.mesh.position.x, y: 0.3, z: wi.mesh.position.z }, 0.35, true); wi.active = 9;
      this.makeNoise(p.x, p.z, this.currentRoom, 0.8, 'music'); hud.toast('You wind the music box and set it down');
    } else if (k === 'fuse') hud.toast('It fits the fuse box in the cellar');
    else if (k === 'junk') this.dropSelected(true);
    else if (k === 'key') hud.toast('Use it on a lock');
  }

  // Holy water reaches her if she is awake, in this room, within range, roughly in front of you, nothing in between
  holyAimed(gh) {
    if (!gh.inPlayerRoom() || gh.state === 'DORMANT' || gh.state === 'BOUND' || gh.banishT > 0) return false;
    const p = this.camera.position, d = dist2D(gh.x, gh.z, p.x, p.z);
    if (d > CONFIG.ward.holyRange) return false;
    const to = TMP.v1.set(gh.x - p.x, 0, gh.z - p.z).normalize(), f = TMP.v2.set(0, 0, -1).applyQuaternion(this.camera.quaternion); f.y = 0; f.normalize();
    return (d < 1.6 || f.dot(to) > 0.8) && this.room.lineClear(p.x, p.z, gh.x, gh.z, 0.1);
  }

  dropSelected(throwIt) {
    const inv = this.inventory, it = inv.current, p = this.camera.position;
    if (!it || this.hiding.active) return;
    inv.remove(inv.selected);
    const f = TMP.v1.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const vel = throwIt ? new THREE.Vector3(f.x * 7.5, f.y * 7.5 + 2.2, f.z * 7.5) : new THREE.Vector3(f.x * 0.8, 0.5, f.z * 0.8);
    const wi = this.spawnLoose(it, p.x + f.x * 0.5, p.y - 0.25, p.z + f.z * 0.5, vel);
    wi.throwLoud = throwIt ? CONFIG.loudness.thrown : CONFIG.loudness.drop * 0.5;
    this.hud.toast(T(throwIt ? 'Threw {item}' : 'Dropped {item}', { item: lc(T(it.def.name)) }));
  }

  spawnLoose(item, x, y, z, vel, still) {
    const wi = new WorldItem(this, item);
    wi.attach(this.room.group, x, y, z); wi.room = this.room; wi.vel = vel || null; wi.spin = Math.random() * 6; wi.throwLoud = 0.4;
    const hit = new THREE.Mesh(Cache.geo('hit.sph', () => new THREE.SphereGeometry(0.22, 8, 6)), Cache.mat('hit.mat', () => new THREE.MeshBasicMaterial({ visible: false }))); hit.position.y = 0.08; wi.mesh.add(hit);
    const meshes = []; wi.mesh.traverse(o => { if (o.isMesh) meshes.push(o); });
    wi.interactable = new Interactable(this, { id: 'loose' + item.uid, room: this.room, meshes, reach: 2.8, prompt: () => itemPrompt(item), onInteract: () => wi.pickUp() });
    wi.interactable.enabled = !vel;
    this.looseItems.push(wi);
    return wi;
  }

  updateLooseItems(dt) {
    for (const wi of this.looseItems) {
      if (wi.picking) continue;
      if (wi.active > 0) {
        wi.active -= dt; wi.noiseT = (wi.noiseT || 0) - dt;
        if (wi.noiseT <= 0) { wi.noiseT = 1.4; this.makeNoise(wi.mesh.position.x, wi.mesh.position.z, this.currentRoom, 0.55, 'music'); }
      }
      if (!wi.vel) continue;
      const m = wi.mesh, v = wi.vel;
      v.y -= 9.8 * dt;
      const nx = m.position.x + v.x * dt, nz = m.position.z + v.z * dt;
      if (wi.room.blocked(nx, nz, 0.06)) { v.x *= -0.3; v.z *= -0.3; } else { m.position.x = nx; m.position.z = nz; }
      m.position.y += v.y * dt; m.rotation.y += dt * 8; m.rotation.x += dt * 3;
      if (m.position.y <= 0.06) {
        m.position.y = 0.06;
        const impact = Math.abs(v.y);
        if (impact > 1.4) { v.y = impact * 0.35; v.x *= 0.6; v.z *= 0.6; this.audio.land(clamp(impact / 7, 0.2, 1), { x: m.position.x, y: 0.2, z: m.position.z }); this.makeNoise(m.position.x, m.position.z, wi.room.id, wi.throwLoud * clamp(impact / 6, 0.4, 1), 'thrown'); }
        else { wi.vel = null; m.rotation.x = 0; wi.interactable.enabled = true; }
      }
    }
  }

  // ------------------------------------------------------------------------
  // Language: menu, options and pause pickers switch it live. Nothing restarts,
  // and inventory, progress and the run are untouched; only the words change.
  // ------------------------------------------------------------------------
  initLanguage() {
    I18N.bindPickers();
    I18N.onChange(() => {
      this.hud.relabel(); this.paintStance(); this.paintEndScreen();
      this.paintPause();
      document.getElementById('hud-seed').textContent = T('Seed') + ' ' + this.seed;
      if (this.hud.invOpen) this.hud.renderPanel();
      this.paintVoiceStatus();
      if (this.micStatus) document.getElementById('mic-status-label').textContent = T(this.micStatus);
      this.lastLvl = null;
    });
  }

  // ------------------------------------------------------------------------
  // Microphone (optional; the game runs without it). The game never asks for the camera.
  // ------------------------------------------------------------------------
  initHardware() {
    const btnMic = document.getElementById('btn-toggle-mic');
    btnMic.addEventListener('click', async () => {
      try {
        // raw microphone: the browser's auto gain, noise suppression and echo cancel would pump the level up and down
        this.micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
        if (!this.audioCtx) this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (this.audioCtx.state === 'suspended') this.audioCtx.resume();
        const src = this.audioCtx.createMediaStreamSource(this.micStream); this.analyser = this.audioCtx.createAnalyser(); this.analyser.fftSize = 1024; this.analyser.smoothingTimeConstant = 0; src.connect(this.analyser);
        this.micBuf = new Float32Array(this.analyser.fftSize); this.micFloor = null; this.micSm = 0; this.micWarm = 0.9;
        this.micActive = true; btnMic.classList.add('active'); this.micStatus = 'Connected, live level'; document.getElementById('mic-status-label').textContent = T(this.micStatus);
      } catch (err) { console.warn('Microphone unavailable:', err); this.micStatus = 'Unavailable. Keyboard noise only'; document.getElementById('mic-status-label').textContent = T(this.micStatus); }
    });
  }

  // Measures the microphone every frame (menu included, so the preview meter moves before play).
  //  1. real signal level: RMS of the waveform in dB, not the spectrum bytes the old meter averaged
  //  2. an adaptive noise floor: the quietest level it has recently heard (a fan, a hum, a cheap mic's hiss).
  //     It drops quickly when the room gets quieter and creeps up slowly, and almost freezes while you speak.
  //  3. loudness is measured above that floor, so it works the same on any microphone and any gain setting
  //  4. quick to rise, slower to fall, so the meter does not flicker
  readMic(dt) {
    if (!this.mfEl) this.mfEl = document.getElementById('menu-mic-fill');
    if (!this.micActive || !this.analyser) { this.micLevel = 0; return; }
    if (this.audioCtx && this.audioCtx.state === 'suspended') this.audioCtx.resume();
    this.analyser.getFloatTimeDomainData(this.micBuf);
    let sum = 0; const b = this.micBuf; for (let i = 0; i < b.length; i++) sum += b[i] * b[i];
    const db = 20 * Math.log10(Math.max(Math.sqrt(sum / b.length), 1e-5));        // about -100 (silence) .. 0 (full scale)
    if (this.micFloor === null || this.micFloor === undefined) this.micFloor = db;
    const above = db - this.micFloor;
    if (db < this.micFloor) this.micFloor += (db - this.micFloor) * Math.min(1, dt * 3);
    else {
      // speech has gaps; a fan or a hum does not. Sound that never lets up for 8 s is treated as the room's own noise.
      this.micSus = above >= 12 ? (this.micSus || 0) + dt : 0;
      this.micFloor += dt * (above < 12 ? 0.6 : this.micSus > 8 ? 2.5 : 0.05);
    }
    this.micFloor = Math.max(this.micFloor, -80);
    if (this.micWarm > 0) { this.micWarm -= dt; this.micLevel = 0; return; }       // learn the room first
    const rel = Math.max(0, db - this.micFloor - 3) * (this.micSens || 1);         // 3 dB dead zone
    const target = clamp(rel / 40 * 100, 0, 100);                                  // 40 dB above the room = full scale
    this.micSm = (this.micSm || 0) + (target - (this.micSm || 0)) * Math.min(1, dt * (target > this.micSm ? 25 : 5));
    this.micLevel = Math.round(this.micSm);
    if (this.mfEl) this.mfEl.style.width = this.micLevel + '%';
  }

  updateMicrophone(dt) {
    const dec = this.micLevel || 0;          // measured every frame by readMic(), also in the menu
    this.noiseDisplay = Math.max(dec, (this.noiseDisplay || 0) - dt * 60);
    const shown = Math.round(this.noiseDisplay), thr = this.hiding.active ? CONFIG.micThresholdHidden : CONFIG.micThreshold;
    // High fear: the meter lies. Sometimes it screams danger over silence, sometimes it hides
    // real noise. Only the display lies. The ghost still hears the true level.
    this.lieT = (this.lieT === undefined ? 8 : this.lieT) - dt;
    if (this.lieT <= 0) {
      const can = this.fear.level > CONFIG.fear.lieAt && !this.access.reduceScares;
      this.lieT = can ? 6 + this.rand() * 8 : 2;
      if (can) {
        this.lie = { until: this.time + 1.8, kind: this.rand() < 0.65 ? 'false' : 'hide' };
        if (!this.lieWarned) { this.lieWarned = true; this.hud.toast('Your nerves are failing. Do not trust the meter'); }
      }
    }
    let disp = shown;
    if (this.lie && this.time < this.lie.until) disp = this.lie.kind === 'false' ? Math.max(shown, thr + 6 + Math.round(Math.sin(this.time * 13) * 4)) : Math.round(shown * 0.15);
    const fill = document.getElementById('audio-fill'), mf = document.getElementById('menu-mic-fill'), st = document.getElementById('audio-status');
    fill.style.width = Math.max(4, disp) + '%'; document.getElementById('db-display').textContent = disp + ' dB'; if (mf) mf.style.width = dec + '%';
    const lvl = disp >= thr ? 'danger' : disp > thr * 0.5 ? 'caution' : 'safe';
    if (st.dataset.level !== lvl || this.lastLvl !== lvl) { st.dataset.level = lvl; this.lastLvl = lvl; st.textContent = T(lvl === 'danger' ? 'Too loud' : lvl === 'caution' ? 'Breathing audible' : 'Quiet'); }
    this.micT = (this.micT || 0) - dt;
    // a real sound has to last a moment: a single click or a spike in the signal is not a shout
    this.micHold = dec >= thr ? (this.micHold || 0) + dt : 0;
    if (this.micHold >= 0.12 && this.micT <= 0) { this.micT = 0.5; this.makeNoise(this.camera.position.x, this.camera.position.z, this.currentRoom, clamp(dec / 55, 0.45, 1.1), 'mic'); this.fear.add(2); }
  }

  // ------------------------------------------------------------------------
  // Start menu
  // ------------------------------------------------------------------------
  initMenu() {
    const $ = id => document.getElementById(id);
    $('btn-play-game').addEventListener('click', () => {
      this.audio.ensure();
      this.cfg = CONFIG.difficulties[$('menu-diff').value] || CONFIG.difficulties.normal;
      this.readAccess();
      const typed = $('menu-seed').value.trim().toUpperCase();
      if (typed && typed !== this.seed) this.newRun(typed); else this.ghost.reset();
      this.hud.hideModal($('start-menu')); this.menu.stop();
      if (this.testMode) { this.menu.dispose(); this.beginPlaying(); return; }
      // Single player: the opening story plays every night, and Skip (or Space / Esc) is always there.
      // It ends on a Begin button, which supplies the click pointer lock needs. (Multiplayer plays it for
      // everyone at once and cannot be skipped: see mpStart.)
      this.cinema.play('opening', {
        skippable: true, narrate: true, endButton: true, endLabel: 'Begin',
        onStart: () => this.audio.startAmbience(),
        onDone: completed => { if (completed || StoryFlag.seen()) StoryFlag.markSeen(); this.beginPlaying(); }
      });
    });
    $('menu-daily').addEventListener('click', e => { e.preventDefault(); const d = new Date(); $('menu-seed').value = 'D' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0'); });
    $('btn-resume').addEventListener('click', () => this.resumeClicked());
    $('btn-pause-restart').addEventListener('click', () => { this.resume(); this.restart(false); });
    $('btn-retry').addEventListener('click', () => this.restart(false));
    $('btn-continue').addEventListener('click', () => this.revive());
    // microphone sensitivity (how far above the room's noise a sound must be to register)
    const ms = $('menu-micsens');
    if (ms) {
      try { const v = Number(localStorage.getItem('silentshadows.micsens.v1')); if (v >= 50 && v <= 200) ms.value = v; } catch (e) { /* storage blocked */ }
      this.micSens = Number(ms.value) / 100;
      ms.addEventListener('input', () => { this.micSens = Number(ms.value) / 100; try { localStorage.setItem('silentshadows.micsens.v1', ms.value); } catch (e) { /* storage blocked */ } });
    }
    $('btn-retry-same').addEventListener('click', () => this.restart(true));
    $('btn-play-again').addEventListener('click', () => this.restart(false));
    $('note-modal').addEventListener('click', () => this.hud.closeNote());
    // accessibility and voice switches apply at once (menu and pause both have them)
    $('menu-narr').checked = this.access.narration; if ($('pause-narr')) $('pause-narr').checked = this.access.narration;
    if ($('menu-dlg')) $('menu-dlg').checked = this.access.dialogue;
    Voice.setEnabled(this.access.narration); Voice.dialogue = this.access.dialogue;
    ['menu-flash', 'menu-scares', 'menu-subs', 'menu-narr', 'menu-dlg'].filter(id => $(id)).forEach(id => $(id).addEventListener('change', () => this.readAccess()));
    const pn = $('pause-narr'); if (pn) pn.addEventListener('change', () => { $('menu-narr').checked = pn.checked; this.readAccess(); });
    const vol = $('menu-vol');
    if (vol) vol.addEventListener('input', () => { this.audio.setVolume(Number(vol.value) / 100); });
    // narration / characters / effects each have their own level; the browser fallback voice follows narration
    [['menu-vnarr', 'narr'], ['menu-vchar', 'char'], ['menu-vfx', 'env']].forEach(([id, bus]) => {
      const el = $(id); if (!el) return;
      el.value = Math.round(Voice.vol[bus] * 100);
      el.addEventListener('input', () => { Voice.setVolume(bus, Number(el.value) / 100); if (bus === 'narr') Narrator.volume = Voice.vol.narr; });
    });
    Narrator.volume = Voice.vol.narr;
    const gfx = $('menu-gfx'); if (gfx) { gfx.value = this.quality; gfx.addEventListener('change', () => this.setQuality(gfx.value)); }
    const fb = $('menu-vfb'); if (fb) { fb.value = Voice.fallback; fb.addEventListener('change', () => Voice.setFallback(fb.value)); }
    Voice.onStatus(() => this.paintVoiceStatus()); this.paintVoiceStatus();
    // Narrator voice picker: browser voices, most human first. Natural/neural voices are marked.
    const nv = $('menu-nvoice'), nt = $('btn-nvoice-test');
    if (nv) {
      const fill = () => {
        const list = Narrator.choices();
        nv.innerHTML = '';
        const auto = document.createElement('option'); auto.value = ''; auto.textContent = T('Best available') + (list[0] ? ' (' + list[0].name.replace(/^Microsoft /, '').replace(/ - English.*$/, '') + ')' : ''); nv.appendChild(auto);
        list.forEach(v => {
          const o = document.createElement('option'); o.value = v.voiceURI;
          o.textContent = (/natural|neural|google/i.test(v.name) ? '\u2605 ' : '') + v.name.replace(/^Microsoft /, '').replace(/ - English/, ' \u00b7') + ' (' + v.lang + ')';
          nv.appendChild(o);
        });
        nv.value = list.some(v => v.voiceURI === Narrator.chosen) ? Narrator.chosen : '';
      };
      fill(); Narrator.onVoices(fill);
      nv.addEventListener('change', () => Narrator.setChosen(nv.value));
    }
    if (nt) nt.addEventListener('click', e => {
      e.preventDefault(); Narrator.stop();
      Narrator.speak(T('Hollow Manor had been silent for forty-seven years.'), 'NARRATOR', { src: 'Hollow Manor had been silent for forty-seven years.' });
    });
  }
  // The Options panel always says which voice you are getting: studio clips, or what the game fell back to
  paintVoiceStatus() {
    const el = document.getElementById('voice-status'); if (!el) return;
    const s = Voice.statusInfo(); el.textContent = T(s.s, s.p); el.dataset.level = s.level;
  }
  readAccess() {
    const $ = id => document.getElementById(id);
    this.access = { reduceFlashing: $('menu-flash').checked, reduceScares: $('menu-scares').checked, subtitles: $('menu-subs').checked, narration: $('menu-narr').checked, dialogue: !!($('menu-dlg') && $('menu-dlg').checked) };
    Voice.setEnabled(this.access.narration); Voice.dialogue = this.access.dialogue;
    try { localStorage.setItem('silentshadows.narration.v2', this.access.narration ? '1' : '0'); localStorage.setItem('silentshadows.dialogue.v1', this.access.dialogue ? '1' : '0'); } catch (e) { /* storage blocked */ }
    const pn = $('pause-narr'); if (pn) pn.checked = this.access.narration;
  }
}

window.addEventListener('load', () => {
  try {
    window.__game = new HorrorGame();
    window.__game.debug = new DebugPanel(window.__game);
  } catch (e) { console.error(e); document.body.insertAdjacentHTML('beforeend', '<pre style="position:fixed;inset:0;z-index:999;background:#000;color:#e88;padding:24px;overflow:auto">Could not start: ' + String(e && e.stack || e) + '</pre>'); }
});
