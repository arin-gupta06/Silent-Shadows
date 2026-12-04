'use strict';
// ==========================================================================
// VOICE CHAT: your microphone, to your team, through the same server.
//   Out: the mic is cut to 12 kHz mono 16-bit and sent only while you are speaking.
//   In:  each teammate plays through their own chain: louder when close, muffled through a door,
//        silent further away. Or the radio mode: everyone hears everyone, thin and a little tinny.
// Talking is NOT private. The game's microphone meter turns your voice into noise the ghost can
// hear (see updateMicrophone). A whisper stays under the threshold; speaking up does not.
// ==========================================================================
const VoiceChat = {
  RATE: 12000, on: false, muted: false, speaking: false, hang: 0, proc: null, src: null, sink: null, ph: 0, voices: new Map(), lastLevel: 0,

  // Turns the microphone on (the same switch as Options > Devices) and starts sending
  async enable() {
    const g = Net.game;
    if (!g.micActive) {
      document.getElementById('btn-toggle-mic').click();
      for (let i = 0; i < 80 && !g.micActive; i++) await new Promise(r => setTimeout(r, 100));
    }
    if (!g.micActive) return false;
    return this.start();
  },
  start() {
    const g = Net.game;
    if (this.on) return true;
    if (!g.micActive || !g.micStream || !g.audioCtx) return false;
    const ctx = g.audioCtx;
    try {
      this.src = ctx.createMediaStreamSource(g.micStream);
      this.proc = ctx.createScriptProcessor(2048, 1, 1);
      this.sink = ctx.createGain(); this.sink.gain.value = 0;                 // the processor only runs while it is connected to an output
      this.src.connect(this.proc); this.proc.connect(this.sink); this.sink.connect(ctx.destination);
      this.ratio = ctx.sampleRate / this.RATE; this.ph = 0;
      this.proc.onaudioprocess = e => this.capture(e.inputBuffer.getChannelData(0), ctx.sampleRate);
      this.on = true; this.muted = false; this.emit();
      // voice chat is required in multiplayer: tell the room this microphone is live, and notice if it dies
      Net.setVoice(true);
      const track = g.micStream.getAudioTracks && g.micStream.getAudioTracks()[0];
      if (track) track.onended = () => { this.stop(); if (Net.game && Net.active) Net.game.hud.alert('Your microphone stopped. Voice chat is required'); };
      return true;
    } catch (e) { console.warn('[voice chat]', e); this.stop(); return false; }
  },
  stop() {
    const was = this.on;
    try { if (this.proc) { this.proc.onaudioprocess = null; this.proc.disconnect(); } if (this.src) this.src.disconnect(); if (this.sink) this.sink.disconnect(); } catch (e) { /* already gone */ }
    this.proc = this.src = this.sink = null; this.on = false; this.speaking = false;
    this.voices.forEach(v => { try { v.out.disconnect(); } catch (e) { /* gone */ } }); this.voices.clear(); this.emit();
    if (was) Net.setVoice(false);
  },
  // (There is no mute and no off switch in multiplayer: everybody can always hear everybody nearby.)
  emit() {
    const s = document.getElementById('mp-voice-state'), b = document.getElementById('mp-voice');
    if (s) { s.dataset.on = this.on ? '1' : '0'; s.textContent = T(this.on ? 'Microphone on. Voice chat is live' : 'Microphone off. Voice chat is required'); }
    if (b) b.hidden = this.on;
    if (typeof Lobby !== 'undefined' && Lobby.ready) Lobby.renderChecks();
  },

  // ---- out ----------------------------------------------------------------------------------------
  capture(buf, rate) {
    const ws = Net.ws; if (!(Net.active || Net.state === 'lobby') || !ws || ws.readyState !== 1) return;
    const g = Net.game, lvl = g.micLevel || 0;
    // speech detection: above the room's own noise (see readMic), and a short tail so words are not clipped
    if (lvl >= 5) this.hang = 0.35; else this.hang -= buf.length / rate;
    this.speaking = this.hang > 0; if (!this.speaking) return;
    if (ws.bufferedAmount > 64 * 1024) return;                                  // a slow link: drop rather than lag behind
    const r = this.ratio, n = Math.floor((buf.length - this.ph) / r), out = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      const p = this.ph + i * r, i0 = Math.floor(p), f = p - i0, s = buf[i0] * (1 - f) + (buf[Math.min(buf.length - 1, i0 + 1)]) * f;
      out[i] = Math.max(-1, Math.min(1, s)) * 32767;
    }
    this.ph = (this.ph + n * r) - buf.length; if (this.ph < 0) this.ph = 0;
    ws.send(out.buffer);
  },

  // ---- in -----------------------------------------------------------------------------------------
  // where this teammate's voice reaches you, and how it sounds there
  route(p) {
    const g = Net.game, cam = g.camera.position;
    // in the lobby, the story and the end screens everybody hears everybody
    if (!Net.active || !g.isPlaying || g.cinema.active || g.endScreen) return { gain: 0.8, lp: 6000, pan: 0 };
    // the ghost's voice carries only in the room she is in, low and muffled
    if (p.isGhost) {
      if (p.room !== g.currentRoom) return null;
      const d = Math.hypot(p.cx - cam.x, p.cz - cam.z);
      return { gain: Math.max(0.2, Math.min(0.8, 0.9 - d / 18)), lp: 1400, pan: 0 };
    }
    // radio links the hunters only. The ghost hears them the way anybody in the house would.
    if (Net.opts.voice === 'radio' && !Net.isGhost) return { gain: 0.8, lp: 3400, pan: 0 };
    if (p.room === g.currentRoom) {
      const d = Math.hypot(p.cx - cam.x, p.cz - cam.z), r = TMP.v1.set(1, 0, 0).applyQuaternion(g.camera.quaternion);
      return { gain: Math.max(0.25, Math.min(1, 1.1 - d / 20)), lp: 9000, pan: Math.max(-1, Math.min(1, ((p.cx - cam.x) * r.x + (p.cz - cam.z) * r.z) / 6)) };
    }
    const path = WORLD_DATA.roomPath(p.room, g.currentRoom, g.unlocked);
    if (path && path.length === 1) return { gain: 0.3, lp: 650, pan: 0 };       // through a door: a muffled voice
    return null;                                                                  // too far to hear
  },
  receive(buf) {
    const g = Net.game, A = g.audio; if (!(Net.active || Net.state === 'lobby') || !A.ready || buf.byteLength < 3) return;
    const id = new Uint8Array(buf, 0, 1)[0], p = Net.peers.get(id) || this.lobbyPeer(id); if (!p) return;
    p.talk = performance.now();
    const route = this.route(p); if (!route) return;
    const ctx = A.ctx, now = ctx.currentTime, body = buf.slice(1);
    if (body.byteLength % 2) return;
    const pcm = new Int16Array(body), ab = ctx.createBuffer(1, pcm.length, this.RATE), ch = ab.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    let v = this.voices.get(id);
    if (!v) {
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.6;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 120;
      const gain = ctx.createGain(); const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      lp.connect(hp); hp.connect(gain); let out = gain; if (pan) { gain.connect(pan); out = pan; }
      out.connect(A.charBus || A.master);
      v = { lp, gain, pan, out, next: 0 }; this.voices.set(id, v);
    }
    const t = now;
    v.gain.gain.setTargetAtTime(route.gain, t, 0.04); v.lp.frequency.setTargetAtTime(route.lp, t, 0.04); if (v.pan) v.pan.pan.setTargetAtTime(route.pan, t, 0.04);
    if (v.next - now > 0.6) v.next = 0;                                           // behind by more than a breath: catch up
    const s = ctx.createBufferSource(); s.buffer = ab; s.connect(v.lp);
    const at = Math.max(now + 0.07, v.next); s.start(at); v.next = at + ab.duration;
  },
  update() { },
  // in the lobby there are no player bodies yet: a small record per roster entry carries "is talking"
  lobbyPeer(id) {
    if (Net.state !== 'lobby' || !Net.roster.some(r => r.id === id)) return null;
    this.lobby = this.lobby || new Map();
    let p = this.lobby.get(id); if (!p) { p = { id, talk: 0, room: '', cx: 0, cz: 0 }; this.lobby.set(id, p); }
    return p;
  },
  talking(id) { const p = Net.peers.get(id) || (this.lobby && this.lobby.get(id)); return !!p && performance.now() - p.talk < 450; }
};
