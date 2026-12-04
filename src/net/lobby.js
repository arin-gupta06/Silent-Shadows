'use strict';
// ==========================================================================
// LOBBY: the full-screen Multiplayer screen. Create a room or join one with its 5-letter code,
// choose to hunt or to be the ghost, pick a look, and the host starts the night.
// A night needs 2 to 4 players, exactly one ghost, and every microphone on (voice chat is
// always on in multiplayer: there is no mute and no off switch).
// ==========================================================================
const Lobby = {
  g: null, $: id => document.getElementById(id), ready: false, view: 'connect', talkTimer: 0,

  init(game) {
    const $ = this.$; this.g = game;
    const saved = k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
    $('mp-name').value = saved('silentshadows.mpname.v1');
    $('mp-server').value = saved('silentshadows.server.v1');
    ['mp-name', 'mp-code', 'mp-server', 'mp-seed'].forEach(id => $(id).addEventListener('keydown', e => e.stopPropagation()));
    $('mp-code').addEventListener('input', e => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
    $('mp-code').addEventListener('keydown', e => { if (e.code === 'Enter') this.join(); });
    $('mp-create').addEventListener('click', () => this.create());
    $('mp-join').addEventListener('click', () => this.join());
    $('mp-leave').addEventListener('click', () => { Net.leave(); this.showView('connect'); this.say(''); });
    $('mp-back').addEventListener('click', () => this.back());
    $('mp-start').addEventListener('click', () => { if (this.problem()) { this.say(this.problem()); return; } Net.startNight($('mp-seed').value.trim()); });
    $('mp-copy').addEventListener('click', () => { const c = Net.code; if (navigator.clipboard) navigator.clipboard.writeText(c).then(() => this.say('Code copied'), () => this.say(T('Your code is {code}', { code: c }))); else this.say(T('Your code is {code}', { code: c })); });
    $('mp-voice').addEventListener('click', () => this.voiceOn());
    $('mp-voicemode').addEventListener('change', e => Net.setOpts({ voice: e.target.value }));
    $('mp-diff').querySelectorAll('button').forEach(b => b.addEventListener('click', () => Net.setOpts({ diff: b.dataset.v })));
    $('mp-role').querySelectorAll('button').forEach(b => b.addEventListener('click', () => { if (!b.disabled) Net.setRole(b.dataset.v); }));
    $('mp-wait-ok').addEventListener('click', () => location.reload());
    document.querySelectorAll('.mp-leave').forEach(b => b.addEventListener('click', () => { Net.leave(); location.reload(); }));
    ['btn-mp-new', 'btn-mp-new2'].forEach(id => $(id).addEventListener('click', () => { if (Net.isHost) Net.startNight(''); }));
    ['btn-mp-lobby', 'btn-mp-lobby2'].forEach(id => { const b = $(id); if (b) b.addEventListener('click', () => Net.backToLobby()); });
    document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement) $('mp-enter').classList.remove('on'); });

    Net.on('joined', () => { this.showView('lobby'); this.say(''); this.render(); this.voiceOn(); });
    Net.on('lobby', () => { if (Net.state === 'lobby') this.render(); });
    Net.on('error', msg => this.say(msg));
    Net.on('closed', (why, wasMatch) => this.closed(why, wasMatch));

    // spectating: Q / E (or the arrows) change who you watch
    window.addEventListener('keydown', e => {
      if (e.code === 'Escape' && this.isOpen() && this.view === 'connect') { e.stopPropagation(); this.back(); return; }
      if (!Net.active || (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName))) return;
      if (game.mpSpectating && ['KeyQ', 'KeyE', 'ArrowLeft', 'ArrowRight'].indexOf(e.code) >= 0) {
        e.stopImmediatePropagation(); e.preventDefault(); if (!e.repeat) game.mpCycle(e.code === 'KeyQ' || e.code === 'ArrowLeft' ? -1 : 1);
      }
    }, true);
    this.ready = true;
  },

  // ---- the screen -----------------------------------------------------------------------------------
  isOpen() { const s = this.$('mp-screen'); return !!s && !s.hidden; },
  open() {
    const s = this.$('mp-screen'); if (!s) return;
    if (this.g && this.g.menu && this.g.menu.close) this.g.menu.close();
    s.hidden = false; s.scrollTop = 0; this.$('start-menu').classList.add('mp-open');
    this.showView(Net.state === 'lobby' ? 'lobby' : 'connect');
    if (this.view === 'connect') setTimeout(() => this.$('mp-name').focus(), 50);
  },
  show(view) { this.open(); this.showView(view); this.render(); },
  hide() { const s = this.$('mp-screen'); if (s) s.hidden = true; const m = this.$('start-menu'); if (m) m.classList.remove('mp-open'); this.stopTalk(); },
  back() { if (Net.state === 'lobby') Net.leave(); this.showView('connect'); this.say(''); this.hide(); },
  showView(v) {
    this.view = v; this.$('mp-connect').hidden = v !== 'connect'; this.$('mp-lobby').hidden = v !== 'lobby';
    this.$('mp-title').textContent = T(v === 'lobby' ? 'The lobby' : 'Play together');
    if (v === 'lobby') this.startTalk(); else this.stopTalk();
  },
  say(msg) { ['mp-msg', 'mp-lobby-msg'].forEach(id => { const m = this.$(id); if (m) m.textContent = msg ? T(msg) : ''; }); },

  name() { const n = this.$('mp-name').value.trim().replace(/\s+/g, ' ') || 'Player'; try { localStorage.setItem('silentshadows.mpname.v1', n === 'Player' ? '' : n); } catch (e) { /* storage blocked */ } return n; },
  server() { const s = this.$('mp-server').value.trim(); try { localStorage.setItem('silentshadows.server.v1', s); } catch (e) { /* storage blocked */ } return s || Net.defaultUrl(); },
  async create() { await this.go(() => Net.create(this.name())); },
  async join() {
    const code = this.$('mp-code').value.trim();
    if (code.length < 5) { this.say('Type the 5-letter room code first'); return; }
    await this.go(() => Net.join(code, this.name()));
  },
  async go(then) {
    if (this.g) this.g.audio.ensure();                    // this click is the gesture the browser wants before any sound
    this.say('Connecting...');
    try { await Net.connect(this.server()); then(); } catch (e) { this.say(e.message || 'Could not connect'); }
  },
  // voice chat is always on in multiplayer: ask for the microphone as soon as you are in a room
  async voiceOn() {
    if (VoiceChat.on) { Net.setVoice(true); this.renderChecks(); return; }
    this.say('Asking for the microphone...');
    const ok = await VoiceChat.enable();
    this.say(ok ? '' : 'The microphone is needed for multiplayer. Allow it in the browser, then press Allow microphone');
    VoiceChat.emit(); this.render();
  },

  closed(why, wasMatch) {
    if (wasMatch) {
      this.$('mp-wait-title').textContent = T('Disconnected'); this.$('mp-wait-sub').textContent = T(why || 'The connection was lost');
      this.$('mp-wait').classList.add('on'); document.exitPointerLock(); return;
    }
    this.showView('connect'); this.say(why || '');
  },

  // ---- what still stops the night from starting (the server checks the same) -----------------------------
  checks() {
    const R = Net.roster, ghosts = R.filter(p => p.role === 'ghost').length;
    return [
      { ok: R.length >= 2, text: T('{n} of 2 to 4 players', { n: R.length }) },
      { ok: ghosts === 1, text: ghosts === 1 ? T('{name} is the ghost', { name: (R.find(p => p.role === 'ghost') || {}).name || '' }) : T('Nobody is the ghost yet') },
      { ok: R.length > 0 && R.every(p => p.voice), text: T('Microphones on: {n} of {m}', { n: R.filter(p => p.voice).length, m: R.length }) }
    ];
  },
  problem() {
    const c = this.checks();
    if (!c[0].ok) return 'You need at least 2 players: one ghost and one hunter.';
    if (!c[1].ok) return 'One player has to choose to be the ghost.';
    if (!c[2].ok) return 'Everyone needs voice chat on. Ask them to allow the microphone.';
    return '';
  },
  renderChecks() {
    const ul = this.$('mp-checks'); if (!ul || Net.state !== 'lobby') return;
    ul.textContent = '';
    this.checks().forEach(c => { const li = document.createElement('li'); li.className = c.ok ? 'ok' : ''; li.textContent = c.text; ul.appendChild(li); });
    const start = this.$('mp-start'), bad = !!this.problem();
    start.classList.toggle('blocked', bad); start.setAttribute('aria-disabled', bad ? 'true' : 'false');
  },

  render() {
    const $ = this.$, N = Net;
    $('mp-code-big').textContent = N.code || '-----';
    const slots = $('mp-slots'); slots.textContent = '';
    for (let i = 0; i < NET_CFG.maxPlayers; i++) {
      const p = N.roster[i], d = document.createElement('div');
      d.className = 'mp-slot' + (p ? '' : ' empty') + (p && p.id === N.id ? ' me' : '') + (p && p.role === 'ghost' ? ' is-ghost' : '');
      if (p) d.dataset.id = p.id;
      const cv = document.createElement('canvas'); cv.width = 54; cv.height = 76; drawAvatarPreview(cv, p ? p.avatar : i, { dim: !p }); d.appendChild(cv);
      const t = document.createElement('div'); t.className = 'who';
      const nm = document.createElement('b'); nm.textContent = p ? p.name : T('Waiting for a player'); t.appendChild(nm);
      if (p) {
        const role = document.createElement('span'); role.className = 'role ' + p.role; role.textContent = T(p.role === 'ghost' ? 'Ghost' : 'Hunter'); t.appendChild(role);
        const tag = document.createElement('small'); tag.textContent = [p.host ? T('Host') : '', p.id === N.id ? T('You') : ''].filter(Boolean).join(' \u00b7 '); t.appendChild(tag);
        const mic = document.createElement('span'); mic.className = 'mic' + (p.voice ? ' on' : ''); mic.title = T(p.voice ? 'Microphone on' : 'Microphone off'); mic.textContent = p.voice ? '\u25CF ' + T('mic') : '\u25CB ' + T('no mic'); t.appendChild(mic);
      }
      d.appendChild(t); slots.appendChild(d);
    }
    const mine = N.me(); if (mine) N.avatarIdx = mine.avatar;
    // role: hunter or ghost (one ghost per room)
    const ghostTaken = N.roster.some(p => p.role === 'ghost' && p.id !== N.id), myRole = mine ? mine.role : 'hunter';
    $('mp-role').querySelectorAll('button').forEach(b => {
      const on = b.dataset.v === myRole; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.disabled = b.dataset.v === 'ghost' && ghostTaken;
    });
    const gName = (N.roster.find(p => p.role === 'ghost') || {}).name;
    $('mp-role-hint').textContent = myRole === 'ghost' ? T('You hunt them. No items, no hiding: four powers on cooldowns, and they can stun you.')
      : ghostTaken ? T('{name} is the ghost. You and the others look for the skull and get out before dawn.', { name: gName }) : T('Hunters look for the skull. One player has to be the ghost.');
    // look (the ghost keeps theirs for the lobby, in the house she wears her own)
    const av = $('mp-avatars'); av.textContent = '';
    for (let i = 0; i < AVATARS.length; i++) {
      const used = N.roster.some(p => p.avatar === i && p.id !== N.id), cv = document.createElement('canvas'); cv.width = 54; cv.height = 76;
      cv.className = 'mp-av' + (N.avatarIdx === i ? ' sel' : '') + (used ? ' used' : ''); cv.title = AVATARS[i].name; drawAvatarPreview(cv, i, { dim: used });
      if (!used) cv.addEventListener('click', () => N.setAvatar(i)); av.appendChild(cv);
    }
    const host = N.isHost;
    $('mp-host-opts').hidden = !host; $('mp-guest-opts').hidden = host;
    $('mp-diff').querySelectorAll('button').forEach(b => { const on = b.dataset.v === N.opts.diff; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); });
    $('mp-voicemode').value = N.opts.voice;
    $('mp-guest-opts').textContent = T('Night: {d}  \u00b7  Voice: {v}', { d: T({ easy: 'Easy', normal: 'Normal', nightmare: 'Nightmare' }[N.opts.diff] || 'Normal'), v: T(N.opts.voice === 'radio' ? 'Radio (hunters)' : 'Nearby only') });
    $('mp-start').hidden = !host; $('mp-wait-msg').hidden = host;
    VoiceChat.emit(); this.renderChecks();
  },
  // a light on whoever is talking
  startTalk() {
    if (this.talkTimer) return;
    this.talkTimer = setInterval(() => {
      document.querySelectorAll('#mp-slots .mp-slot[data-id]').forEach(el => {
        const id = Number(el.dataset.id), me = id === Net.id;
        el.classList.toggle('talk', me ? !!VoiceChat.speaking : VoiceChat.talking(id));
      });
    }, 200);
  },
  stopTalk() { if (this.talkTimer) { clearInterval(this.talkTimer); this.talkTimer = 0; } }
};
window.addEventListener('load', () => { try { Lobby.init(window.__game); } catch (e) { console.error('[lobby]', e); } });
