// One WebRTC call to Sign-Speak carrying three modalities at once:
//   slr - the visitor's camera -> ASL recognition (continuous + Sign Activity Detection)
//   asr - the staff microphone -> English text
//   slg - English text -> signing avatar video track
import { API, mintClientSecret, settings } from './api.js';

export class LiveDesk extends EventTarget {
  constructor() {
    super();
    this.pc = null; this.dc = null; this.callUrl = null; this.secret = null;
    this.state = 'idle'; this.pending = []; this.localStreams = [];
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  setState(s) { this.state = s; this.emit('state', s); }

  // videoStream: MediaStream with the visitor video. micStream: optional MediaStream with staff audio.
  async open({ videoStream, micStream, avatarSize = '480p' }) {
    if (this.pc) await this.close();
    this.setState('connecting');
    const session = {
      modalities: ['slr', 'asr', 'slg'],
      slr: {
        model: settings.live, continuous: true, eagerness: 'balanced',
        sign_activity_detection: { enabled: true, autotrigger: true },
      },
      asr: { model: 'asr.1', hint: 'front desk, pharmacy, clinic, appointment, prescription' },
      slg: {
        avatar: settings.avatar, size: avatarSize, quality: 'fast',
        ...(settings.avatar.startsWith('v2-') ? { background: 'solid', background_color: settings.avatarBg } : {}),
      },
    };
    const cs = await mintClientSecret(session);
    this.secret = cs.client_secret.value;

    const pc = new RTCPeerConnection({ iceServers: cs.ice_servers || [] });
    this.pc = pc;
    const dc = pc.createDataChannel('sign-speak-events');
    this.dc = dc;
    dc.onmessage = (e) => { try { this.onEvent(JSON.parse(e.data)); } catch (err) { console.warn(err); } };
    dc.onopen = () => this.emit('channel', 'open');

    pc.ontrack = (e) => {
      if (e.track.kind === 'video') this.emit('avatar-track', e.streams[0] || new MediaStream([e.track]));
    };
    pc.onconnectionstatechange = () => {
      if (['failed', 'closed'].includes(pc.connectionState) && this.state !== 'closed') {
        this.emit('error', { message: 'Connection ' + pc.connectionState });
        this.close();
      }
    };

    // Audio section first, then video (the server reads them in that order).
    const audioTrack = micStream && micStream.getAudioTracks()[0];
    if (audioTrack) pc.addTransceiver(audioTrack, { direction: 'sendonly', streams: [micStream] });
    else pc.addTransceiver('audio', { direction: 'sendonly' });
    const videoTrack = videoStream.getVideoTracks()[0];
    // sendrecv on video: we send the visitor camera and receive the avatar.
    const vt = pc.addTransceiver(videoTrack, {
      direction: 'sendrecv', streams: [videoStream],
      sendEncodings: [{ maxBitrate: 2500000, maxFramerate: 30 }],
    });
    // Handshapes need detail: keep resolution and drop frame rate first under congestion.
    try { videoTrack.contentHint = 'detail'; } catch (_) { /* older browsers */ }
    try {
      const p = vt.sender.getParameters();
      p.degradationPreference = 'maintain-resolution';
      await vt.sender.setParameters(p);
    } catch (_) { /* not supported everywhere */ }

    pc.onicecandidate = ({ candidate }) => { this.pending.push(candidate); if (this.callUrl) this.trickle(); };
    await pc.setLocalDescription(await pc.createOffer());
    const res = await fetch(API + '/realtime/calls', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + this.secret, 'Content-Type': 'application/sdp' },
      body: pc.localDescription.sdp,
    });
    if (res.status !== 201) {
      let msg = 'HTTP ' + res.status;
      try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (_) { /* not json */ }
      throw new Error(msg);
    }
    this.callUrl = new URL(res.headers.get('Location'), API).toString();
    await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    this.trickle();
    this.setState('waiting');
  }

  trickle() {
    if (!this.pending.length || !this.callUrl) return;
    const byMid = new Map();
    let done = false;
    for (const c of this.pending.splice(0)) {
      if (!c || !c.candidate) { done = true; continue; }
      if (!byMid.has(c.sdpMid)) byMid.set(c.sdpMid, []);
      byMid.get(c.sdpMid).push('a=' + c.candidate);
    }
    const lines = [];
    for (const [mid, cands] of byMid) {
      const tr = this.pc.getTransceivers().find((t) => t.mid === mid);
      const kind = (tr && tr.receiver.track.kind) || 'audio';
      lines.push(`m=${kind} 9 UDP/TLS/RTP/SAVPF 0`, `a=mid:${mid}`, ...cands);
    }
    if (done) lines.push('a=end-of-candidates');
    if (!lines.length) return;
    fetch(this.callUrl, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer ' + this.secret, 'Content-Type': 'application/trickle-ice-sdpfrag' },
      body: lines.join('\r\n') + '\r\n',
    }).catch(() => {});
  }

  send(event) {
    if (!this.dc || this.dc.readyState !== 'open') return false;
    this.dc.send(JSON.stringify({ event_id: crypto.randomUUID(), ...event }));
    return true;
  }

  render(text) { return this.send({ type: 'slg.render', text: text.slice(0, 10000) }); }
  startSigning() { return this.send({ type: 'slr.start', preroll_frames: 8 }); }
  stopSigning() { return this.send({ type: 'slr.stop' }); }
  mute(on) { return this.send({ type: on ? 'asr.mute' : 'asr.unmute' }); }

  onEvent(ev) {
    switch (ev.type) {
      case 'session.waiting': this.setState('waiting'); this.emit('queue', ev.queue_position); break;
      case 'session.admitted': this.setState('live'); break;
      case 'session.ended': this.emit('ended', ev.reason); this.close(); break;
      case 'sign_activity_detection.activity':
      case 'hotsign.activity': this.emit('activity', ev.state); break;
      case 'slr.transcript.delta': this.emit('slr-delta', ev); break;
      case 'slr.transcript.done': this.emit('slr-done', ev); break;
      case 'asr.transcript.delta': this.emit('asr-delta', ev); break;
      case 'asr.transcript.done': this.emit('asr-done', ev); break;
      case 'slg.render.started': this.emit('slg-started', ev); break;
      case 'slg.render.done': this.emit('slg-done', ev); break;
      case 'usage.update': this.emit('usage', ev.usage); break;
      case 'error': this.emit('error', { message: (ev.error && ev.error.message) || 'Error', fatal: ev.fatal, code: ev.error && ev.error.code }); break;
      default: this.emit('other', ev);
    }
  }

  async close() {
    if (this.state === 'closed' && !this.pc) return;
    const url = this.callUrl, secret = this.secret, pc = this.pc;
    this.pc = null; this.dc = null; this.callUrl = null; this.pending = [];
    if (url) fetch(url, { method: 'DELETE', headers: { Authorization: 'Bearer ' + secret } }).catch(() => {});
    if (pc) pc.close();
    this.setState('closed');
  }
}
