// 음성·영상통화 (WebRTC mesh). 새로 들어온 사람이 이미 있는 사람들에게 offer 를 보낸다.
// space: 'c<대화방 id>' 또는 'r<스터디방 id>'
import { post, bus, session, whenConnected } from './api.js';
import { h, toast, fmtDur } from './util.js';

class Call {
  constructor() {
    this.space = null;
    this.peers = new Map(); // clientId → { pc, name, tile, video, stream }
    this.local = null;
    this.video = false;
    this.mic = true;
    this.cam = true;
    this.screen = null;
    this.host = null;      // 타일을 놓을 곳 (없으면 떠 있는 창)
    this.title = '';
    bus.on('rtc', (d) => this._signal(d));
    bus.on('call-peer-joined', (d) => { if (d.space === this.space) this._peer(d.clientId, d.name, false); });
    bus.on('call-peer-left', (d) => { if (d.space === this.space) this._drop(d.clientId); });
    bus.on('call-peer-state', (d) => {
      const p = this.peers.get(d.clientId);
      if (d.space === this.space && p) p.tile.classList.toggle('muted', !d.mic);
    });
    bus.on('disconnected', () => { if (this.space) this.leave(true); });
  }

  get active() { return !!this.space; }

  async join(space, { video = true, title = '' } = {}) {
    if (this.space === space) return;
    if (this.space) await this.leave();
    const clientId = await whenConnected();
    try {
      this.local = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: video ? { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' } : false,
      });
    } catch (e) {
      if (video) {
        toast('카메라를 쓸 수 없어 음성으로 참가합니다');
        try { this.local = await navigator.mediaDevices.getUserMedia({ audio: true }); video = false; } catch { toast('마이크 권한이 필요합니다', { kind: 'error' }); return; }
      } else { toast('마이크 권한이 필요합니다', { kind: 'error' }); return; }
    }
    this.space = space;
    this.video = video;
    this.mic = true;
    this.cam = video;
    this.title = title;
    this.started = Date.now();
    this._ui();
    let r;
    try {
      r = await post('/api/calls/join', { space, clientId, video });
    } catch (e) {
      toast(e.message, { kind: 'error' });
      this.leave(true);
      return;
    }
    this.ice = r.iceServers;
    for (const p of r.participants) this._peer(p.clientId, p.name, true);
    bus.emit('call-changed', { space });
  }

  async leave(silent) {
    const space = this.space;
    if (!space) return;
    this.space = null;
    for (const id of [...this.peers.keys()]) this._drop(id);
    this.local?.getTracks().forEach((t) => t.stop());
    this.screen?.getTracks().forEach((t) => t.stop());
    this.local = null;
    this.screen = null;
    clearInterval(this.timer);
    this.box?.remove();
    this.box = null;
    if (!silent && session.clientId) post('/api/calls/leave', { space, clientId: session.clientId }).catch(() => {});
    bus.emit('call-changed', { space: null });
  }

  // 타일을 놓을 곳을 정한다 (스터디방 화면 등). null 이면 떠 있는 창
  mount(host) {
    this.host = host;
    if (this.box) this._place();
  }

  _place() {
    const target = this.host && document.body.contains(this.host) ? this.host : document.body;
    this.box.classList.toggle('floating', target === document.body);
    target.append(this.box);
  }

  _ui() {
    this.grid = h('div', { class: 'call-grid' });
    const me = h('video', { autoplay: true, muted: true, playsinline: true });
    me.srcObject = this.local;
    this.meTile = h('div', { class: `call-tile me ${this.video ? '' : 'audio'}` }, me, h('span', { class: 'call-name', text: '나' }));
    this.grid.append(this.meTile);
    this.timeEl = h('span', { class: 'call-time', text: '00:00' });
    const micBtn = h('button', { class: 'call-btn', title: '마이크', text: '🎙️', onclick: () => this.toggleMic(micBtn) });
    const camBtn = this.video ? h('button', { class: 'call-btn', title: '카메라', text: '📷', onclick: () => this.toggleCam(camBtn) }) : null;
    const flipBtn = this.video && /Android|iPhone|iPad/i.test(navigator.userAgent) ? h('button', { class: 'call-btn', title: '카메라 전환', text: '🔄', onclick: () => this.flip() }) : null;
    const scrBtn = this.video && navigator.mediaDevices.getDisplayMedia ? h('button', { class: 'call-btn', title: '화면 공유', text: '🖥️', onclick: () => this.toggleScreen(scrBtn) }) : null;
    const minBtn = h('button', { class: 'call-btn', title: '작게', text: '➖', onclick: () => this.box.classList.toggle('mini') });
    this.box = h('div', { class: 'call-box' },
      h('div', { class: 'call-head' }, h('strong', { text: this.title || '통화' }), this.timeEl),
      this.grid,
      h('div', { class: 'call-controls' }, micBtn, camBtn, flipBtn, scrBtn, minBtn,
        h('button', { class: 'call-btn hang', title: '끊기', text: '📞', onclick: () => this.leave() })));
    this._place();
    this.timer = setInterval(() => { this.timeEl.textContent = fmtDur(Date.now() - this.started); }, 1000);
  }

  _state() { post('/api/calls/state', { space: this.space, clientId: session.clientId, mic: this.mic, cam: this.cam, screen: !!this.screen }).catch(() => {}); }

  toggleMic(btn) {
    this.mic = !this.mic;
    this.local.getAudioTracks().forEach((t) => { t.enabled = this.mic; });
    btn.classList.toggle('off', !this.mic);
    this._state();
  }
  toggleCam(btn) {
    this.cam = !this.cam;
    this.local.getVideoTracks().forEach((t) => { t.enabled = this.cam; });
    btn.classList.toggle('off', !this.cam);
    this._state();
  }
  async flip() {
    const cur = this.local.getVideoTracks()[0];
    const facing = cur?.getSettings().facingMode === 'environment' ? 'user' : 'environment';
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing } });
      const t = s.getVideoTracks()[0];
      this._replace(t);
      cur?.stop();
      this.local.removeTrack(cur);
      this.local.addTrack(t);
    } catch { toast('카메라를 바꿀 수 없습니다'); }
  }
  async toggleScreen(btn) {
    if (this.screen) {
      this.screen.getTracks().forEach((t) => t.stop());
      this.screen = null;
      this._replace(this.local.getVideoTracks()[0]);
      btn.classList.remove('on');
      this._state();
      return;
    }
    try {
      this.screen = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const t = this.screen.getVideoTracks()[0];
      t.onended = () => { if (this.screen) this.toggleScreen(btn); };
      this._replace(t);
      btn.classList.add('on');
      this._state();
    } catch { /* 취소 */ }
  }
  _replace(track) {
    for (const p of this.peers.values()) {
      const tr = p.pc.getTransceivers().find((x) => x.receiver.track?.kind === 'video');
      tr?.sender.replaceTrack(track);
    }
    this.meTile.querySelector('video').srcObject = this.screen || this.local;
  }

  _peer(clientId, name, offer) {
    if (this.peers.has(clientId)) return this.peers.get(clientId);
    const pc = new RTCPeerConnection({ iceServers: this.ice || [] });
    const vid = h('video', { autoplay: true, playsinline: true });
    const tile = h('div', { class: 'call-tile' }, vid, h('span', { class: 'call-name', text: name || '' }));
    this.grid.append(tile);
    this._layout();
    const p = { pc, name, tile };
    this.peers.set(clientId, p);
    for (const t of this.local.getTracks()) pc.addTrack(t, this.local);
    if (!this.video) pc.addTransceiver('video', { direction: 'recvonly' }); // 상대가 영상을 보내면 받는다
    pc.ontrack = (e) => {
      vid.srcObject = e.streams[0] || new MediaStream([e.track]);
      tile.classList.toggle('audio', !vid.srcObject.getVideoTracks().length);
      e.track.onunmute = () => tile.classList.toggle('audio', !vid.srcObject.getVideoTracks().some((t) => !t.muted));
    };
    pc.onicecandidate = (e) => { if (e.candidate) this._send(clientId, { type: 'ice', candidate: e.candidate }); };
    pc.onconnectionstatechange = () => {
      tile.classList.toggle('connecting', pc.connectionState !== 'connected');
      if (pc.connectionState === 'failed') pc.restartIce?.();
    };
    tile.classList.add('connecting');
    if (offer) {
      (async () => {
        const o = await pc.createOffer();
        await pc.setLocalDescription(o);
        this._send(clientId, { type: 'offer', sdp: pc.localDescription.sdp });
      })().catch((e) => console.error(e));
    }
    return p;
  }

  _drop(clientId) {
    const p = this.peers.get(clientId);
    if (!p) return;
    p.pc.close();
    p.tile.remove();
    this.peers.delete(clientId);
    this._layout();
  }

  _layout() { if (this.grid) this.grid.dataset.n = String(this.peers.size + 1); }

  _send(to, signal) {
    post('/api/rtc', { space: this.space, clientId: session.clientId, to, signal }).catch(() => {});
  }

  async _signal({ space, from, signal }) {
    if (space !== this.space) return;
    let p = this.peers.get(from);
    try {
      if (signal.type === 'offer') {
        if (!p) p = this._peer(from, '', false);
        await p.pc.setRemoteDescription({ type: 'offer', sdp: signal.sdp });
        const a = await p.pc.createAnswer();
        await p.pc.setLocalDescription(a);
        this._send(from, { type: 'answer', sdp: p.pc.localDescription.sdp });
        if (!p.name) this._nameFromServer(from, p);
      } else if (signal.type === 'answer' && p) {
        await p.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
      } else if (signal.type === 'ice' && p) {
        await p.pc.addIceCandidate(signal.candidate).catch(() => {});
      }
    } catch (e) { console.error('rtc', e); }
  }

  async _nameFromServer(clientId, p) {
    try {
      const r = await (await import('./api.js')).get(`/api/calls?space=${encodeURIComponent(this.space)}`);
      const x = r.participants.find((y) => y.clientId === clientId);
      if (x) { p.name = x.name; p.tile.querySelector('.call-name').textContent = x.name; }
    } catch { /* 이름 없이 */ }
  }
}

export const call = new Call();
