import { settings, currentKey, translateVideo, generateSigning, speak, sendFeedback, toVtt, ApiError } from './api.js';
import { LiveDesk } from './live.js';
import { compare, criticalItems, VERDICT_TEXT } from './readback.js';

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : v);
  }
  kids.flat().forEach((c) => n.append(c instanceof Node ? c : document.createTextNode(String(c))));
  return n;
};
const store = {
  get(k, d) { try { const v = localStorage.getItem('desksign.' + k); return v === null ? d : JSON.parse(v); } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem('desksign.' + k, JSON.stringify(v)); } catch (_) { /* private mode */ } },
};

// ---------- toast + errors ----------
let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 7000 : 3500);
}
function explain(err) {
  if (err instanceof ApiError) {
    if (err.code === 'missing_api_key') return 'No API key yet. Open Settings and add a Sign-Speak key.';
    if (err.status === 402) return 'The API key is out of credits.';
    if (err.code === 'quota_exceeded') return 'This key reached its credit budget for now.';
    if (err.status === 401) return 'The API key was not accepted.';
    return err.message;
  }
  if (err && err.name === 'NotAllowedError') return 'Camera or microphone permission was blocked.';
  return (err && err.message) || String(err);
}

// ---------- tabs ----------
const TABS = ['live', 'board', 'msg', 'about'];
function showTab(name) {
  TABS.forEach((t) => {
    const on = t === name;
    $('#tab-' + t).setAttribute('aria-selected', on);
    $('#view-' + t).hidden = !on;
  });
  if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
}
TABS.forEach((t) => $('#tab-' + t).addEventListener('click', () => showTab(t)));
showTab(TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'live');

// ---------- settings ----------
function loadSettings() {
  Object.assign(settings, store.get('settings', {}));
  try { settings.ownKey = sessionStorage.getItem('desksign.ownKey') || ''; } catch (_) { settings.ownKey = ''; }
  document.documentElement.dataset.large = settings.large ? '1' : '';
  document.documentElement.dataset.contrast = settings.contrast ? 'high' : '';
  updateKeyPill();
}
function updateKeyPill() {
  const p = $('#keyPill');
  const has = !!currentKey();
  p.textContent = !has ? 'No key: offline mode' : settings.keymode === 'own' ? 'Your key' : 'Demo key';
  p.className = 'pill ' + (has ? 'ok' : 'bad');
}
$('#btnSettings').addEventListener('click', () => {
  const d = $('#settings');
  d.querySelectorAll('input[name=keymode]').forEach((r) => { r.checked = r.value === settings.keymode; });
  $('#ownKey').value = settings.ownKey;
  $('#setLive').value = settings.live; $('#setBatch').value = settings.batch; $('#setAvatar').value = settings.avatar;
  $('#setLarge').checked = !!settings.large; $('#setContrast').checked = !!settings.contrast;
  d.showModal();
});
$('#settings').addEventListener('close', () => {
  settings.keymode = document.querySelector('input[name=keymode]:checked').value;
  settings.ownKey = $('#ownKey').value.trim();
  settings.live = $('#setLive').value; settings.batch = $('#setBatch').value; settings.avatar = $('#setAvatar').value;
  settings.large = $('#setLarge').checked; settings.contrast = $('#setContrast').checked;
  if (settings.ownKey.startsWith('s8k_sk_')) toast('That is a secret key. It works, but a publishable key (s8k_pk_) is safer in a browser.');
  try { sessionStorage.setItem('desksign.ownKey', settings.ownKey); } catch (_) { /* ignore */ }
  const { ownKey, ...persist } = settings; store.set('settings', persist);
  loadSettings();
});
loadSettings();

// ---------- text card ----------
function showCard(node, text, result, ms = 15000) {
  const items = result ? result.items : criticalItems(text).map((i) => ({ ...i, ok: true }));
  if (!items.length && (!result || result.verdict === 'clear')) { node.hidden = true; return; }
  const labels = new Set(items.map((i) => i.label.toLowerCase()));
  const words = text.split(/(\s+)/).map((w) => {
    const bare = w.replace(/[^\w:'*-]/g, '').replace(/\*/g, '').toLowerCase();
    return labels.has(bare) ? el('span', { class: 'k' }, w.replace(/\*/g, '')) : w.replace(/\*/g, '');
  });
  node.replaceChildren(el('small', {}, result && result.verdict !== 'clear' ? 'Please also read:' : 'Key words'), ...words);
  node.hidden = false;
  clearTimeout(node._t);
  if (ms) node._t = setTimeout(() => { node.hidden = true; }, ms);
}

function reportTable(intended, readback, r) {
  const rows = [
    el('tr', {}, el('td', {}, 'Staff meant'), el('td', {}, intended)),
    el('tr', {}, el('td', {}, 'Avatar reads back as'), el('td', {}, readback || '(nothing recognized)')),
  ];
  if (r.items.length) {
    rows.push(el('tr', {}, el('td', {}, 'Must survive'), el('td', {},
      ...r.items.map((i) => el('span', { class: i.ok ? 'yes' : 'no' }, (i.ok ? 'yes ' : 'LOST ') + i.label + '  ')))));
  }
  if (r.lostKeyWords && r.lostKeyWords.length) rows.push(el('tr', {}, el('td', {}, 'Key words not back'), el('td', { class: 'no' }, r.lostKeyWords.join(', '))));
  return el('div', {},
    el('p', {}, el('span', { class: 'badge ' + r.verdict }, el('span', { class: 'dot ' + r.verdict }), VERDICT_TEXT[r.verdict]),
      ' ', el('span', { class: 'small muted' }, `word overlap ${Math.round(r.overlap * 100)}%`)),
    el('table', {}, rows));
}

// Generate avatar clip, read it back with IRIS 5, compare. Used by board, live desk and replies.
async function makeAndCheck(text, status) {
  status('Rendering the signing avatar...');
  const { job, url } = await generateSigning(text, () => status('Rendering the signing avatar...'));
  status('Reading the clip back with IRIS 5...');
  // Read back by URL: Sign-Speak fetches its own output, nothing is re-uploaded.
  const tr = await translateVideo(url, () => status('Reading the clip back with IRIS 5...'));
  const result = compare(text, tr.text || '');
  return { job, url, readback: tr.text || '', result, segments: job.segments || [] };
}

// ---------- phrase pack ----------
let PACK = [];
let packName = store.get('pack', 'Pharmacy');
async function loadPack() {
  try {
    PACK = await (await fetch('pack/index.json')).json();
    PACK.forEach((p) => { p.result = compare(p.text, p.readback); });
  } catch (e) { PACK = []; }
  const packs = [...new Set(PACK.map((p) => p.pack))];
  if (!packs.includes(packName)) packName = packs[0];
  $('#quickPack').replaceChildren(...packs.map((p) => el('option', { value: p, selected: p === packName }, p)));
  $('#packTabs').replaceChildren(...packs.map((p) => el('button', { role: 'radio', 'aria-checked': p === packName, onclick: () => { packName = p; store.set('pack', p); renderPack(); } }, p)));
  renderPack();
}
$('#quickPack').addEventListener('change', (e) => { packName = e.target.value; store.set('pack', packName); renderPack(); });

function renderPack() {
  $('#quickPack').value = packName;
  $('#packTabs').querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', b.textContent === packName));
  const items = PACK.filter((p) => p.pack === packName);
  $('#quickList').replaceChildren(...items.map((p) => el('button', {
    title: VERDICT_TEXT[p.result.verdict] + ' - reads back as: ' + p.readback, onclick: () => sayPhrase(p),
  }, el('span', { class: 'dot ' + p.result.verdict }), p.text)));
  $('#boardList').replaceChildren(...items.map((p) => el('li', {}, el('button', { 'data-id': p.id, onclick: (e) => playBoard(p, e.currentTarget) },
    el('span', {}, p.text), el('span', { class: 'badge ' + p.result.verdict }, p.result.verdict),
    el('span', { class: 'rb' }, 'Reads back as: "' + p.readback + '"')))));
}

function playBoard(p, btn) {
  document.querySelectorAll('#boardList button').forEach((b) => b.removeAttribute('aria-current'));
  if (btn) btn.setAttribute('aria-current', 'true');
  const v = $('#boardVideo');
  v.src = p.clip; v.play().catch(() => {});
  showCard($('#boardCard'), p.text, p.result, 0);
  $('#boardReport').replaceChildren(reportTable(p.text, p.readback, p.result));
}

$('#newPhrase').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('#newPhraseInput').value.trim();
  if (!text) return;
  const rep = $('#boardReport');
  const btn = e.submitter || e.target.querySelector('button'); btn.disabled = true;
  try {
    const r = await makeAndCheck(text, (s) => rep.replaceChildren(el('p', { class: 'muted' }, s)));
    const v = $('#boardVideo'); v.src = r.url; v.play().catch(() => {});
    showCard($('#boardCard'), text, r.result, 0);
    rep.replaceChildren(reportTable(text, r.readback, r.result),
      el('p', {}, el('a', { href: r.url, target: '_blank', rel: 'noopener' }, 'Open clip to save it (link valid for about an hour)')));
  } catch (err) { rep.replaceChildren(el('p', { class: 'no' }, explain(err))); }
  btn.disabled = false;
});

// ---------- live desk ----------
const desk = new LiveDesk();
window.__desk = desk; // handy for debugging in the console
const logList = $('#log');
const transcript = [];
let demoVideo = null;
let camStream = null; let micStream = null;
let usageSeconds = 0;

// Live segments can be rated once their utterance is finished (slr.transcript.done).
// Ratings given earlier are queued and sent then.
const itemsDone = new Set();
const pendingFeedback = new Map();
function whenRatable(entry, send) {
  const run = () => send().then(() => toast('Thanks: feedback sent to Sign-Speak.')).catch((err) => toast(explain(err), true));
  if (!entry.item || itemsDone.has(entry.item)) run();
  else {
    if (!pendingFeedback.has(entry.item)) pendingFeedback.set(entry.item, []);
    pendingFeedback.get(entry.item).push(run);
    toast('Noted. It is sent when this phrase is finished.');
  }
}

function addLog(entry) {
  transcript.push(entry);
  $('#logEmpty').hidden = true;
  const time = new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const li = el('li', { class: entry.who },
    el('div', { class: 'who' }, el('b', {}, entry.who === 'visitor' ? 'Visitor' : 'Staff'), time),
    el('div', {}, el('div', { class: 'txt' }, entry.text), entry.meta ? el('div', { class: 'meta' }, entry.meta) : ''),
    el('div', { class: 'fb' }));
  if (entry.who === 'visitor' && entry.segments) {
    const fb = li.querySelector('.fb');
    const right = el('button', { 'aria-pressed': 'false', title: 'The caption is what the visitor signed' }, 'Right');
    const wrong = el('button', { 'aria-pressed': 'false', title: 'The caption is wrong; type what was meant' }, 'Wrong');
    right.onclick = () => {
      right.setAttribute('aria-pressed', 'true'); wrong.disabled = true; entry.feedback = 'good';
      whenRatable(entry, () => Promise.all(entry.segments.map((s) => sendFeedback(s.id, 'good'))));
    };
    wrong.onclick = () => {
      const f = el('form', { class: 'say' }, el('input', { placeholder: 'What was meant?', 'aria-label': 'Correction' }), el('button', { class: 'primary small' }, 'Send'));
      f.onsubmit = async (ev) => {
        ev.preventDefault();
        const corr = f.querySelector('input').value.trim();
        entry.feedback = 'bad'; entry.correction = corr; wrong.setAttribute('aria-pressed', 'true'); right.disabled = true;
        f.replaceWith(el('div', { class: 'meta' }, 'Correction: ' + corr));
        whenRatable(entry, () => (entry.segments.length === 1
          ? sendFeedback(entry.segments[0].id, 'bad', corr)
          : Promise.all(entry.segments.map((s, i) => sendFeedback(s.id, 'bad', i === 0 ? corr : undefined)))));
      };
      li.children[1].append(f); f.querySelector('input').focus();
    };
    fb.append(right, wrong);
  }
  logList.append(li);
  logList.scrollTop = logList.scrollHeight;
  entry.li = li;
  return entry;
}

function setSignState(text, cls = '') { const s = $('#signState'); s.textContent = text; s.className = 'state ' + cls; }

function renderCaption(node, segments, fallback) {
  if (!segments || !segments.length) { node.replaceChildren(fallback ? el('span', {}, fallback) : ''); return; }
  node.replaceChildren(...segments.slice(-3).map((s) => el('span', { class: s.status && s.status !== 'final' ? 'tent' : '' }, s.text + ' ')));
}

// Demo source: the visible <video> plays a sample signing clip and its captureStream()
// is sent as the camera, so what you see is exactly what IRIS 5 receives.
async function getDemoStream() {
  const cam = $('#camVideo');
  cam.srcObject = null; cam.src = 'assets/visitor-demo.mp4'; cam.muted = true; cam.loop = false;
  await new Promise((r) => { if (cam.readyState >= 2) r(); else cam.addEventListener('loadeddata', r, { once: true }); });
  cam.currentTime = 0;
  await cam.play(); cam.pause();
  const s = cam.captureStream ? cam.captureStream(25) : cam.mozCaptureStream(25);
  demoVideo = cam;
  cam.onended = () => { if (desk.state === 'live') desk.stopSigning(); };
  return new MediaStream(s.getVideoTracks());
}

$('#btnStart').addEventListener('click', async () => {
  const btn = $('#btnStart'); btn.disabled = true;
  try {
    if (!currentKey()) throw new ApiError(401, { error: { code: 'missing_api_key' } });
    const src = $('#srcSelect').value;
    setSignState('Starting camera...');
    camStream = src === 'camera'
      ? await navigator.mediaDevices.getUserMedia({ video: { width: 960, height: 720 }, audio: false })
      : await getDemoStream();
    micStream = null;
    if ($('#optAutoSpeech').checked) {
      try { micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
      catch (_) { toast('No microphone: staff can still type replies.'); }
    }
    const cam = $('#camVideo');
    if (src !== 'demo') { cam.removeAttribute('src'); cam.srcObject = camStream; cam.play().catch(() => {}); }
    $('#camEmpty').hidden = true;
    setSignState('Connecting...');
    await desk.open({ videoStream: camStream, micStream });
    $('#btnStop').disabled = false; $('#btnHold').disabled = false;
  } catch (err) {
    toast(explain(err), true); setSignState('Not connected'); btn.disabled = false; stopMedia();
  }
});

function stopMedia() {
  [camStream, micStream].forEach((s) => s && s.getTracks().forEach((t) => t.stop()));
  camStream = micStream = null;
  if (demoVideo) { demoVideo.pause(); demoVideo = null; }
}

$('#btnStop').addEventListener('click', async () => { await desk.close(); });

desk.addEventListener('state', (e) => {
  const s = e.detail;
  if (s === 'waiting') setSignState('Waiting for a free slot...');
  if (s === 'live') {
    setSignState('Live: waiting for signing', 'live'); toast('Desk is open. Sign toward the camera.');
    if (demoVideo && $('#srcSelect').value === 'demo') {
      // Give the video link a few seconds to ramp up its bitrate before the sample signer starts.
      setSignState('Live: warming up the video link...', 'live');
      setTimeout(() => { if (demoVideo) { demoVideo.currentTime = 0; demoVideo.play().catch(() => {}); } }, 4000);
    }
  }
  if (s === 'closed') {
    setSignState('Not connected'); stopMedia();
    $('#btnStart').disabled = false; $('#btnStop').disabled = true; $('#btnHold').disabled = true;
    const cv = $('#camVideo'); cv.srcObject = null; cv.removeAttribute('src'); cv.load(); $('#camEmpty').hidden = false; closeEntry();
    const av = $('#avatarVideo'); if (av.srcObject) { av.srcObject = null; $('#avatarEmpty').hidden = false; }
    $('#visitorCaption').replaceChildren();
  }
});
desk.addEventListener('queue', (e) => setSignState('In line: position ' + (e.detail ?? '?')));
desk.addEventListener('activity', (e) => {
  if (e.detail === 'signing') setSignState('Visitor is signing', 'signing'); else setSignState('Live: waiting for signing', 'live');
});
// Live captions come from slr.transcript.delta (continuous mode: phrases lock while the visitor signs).
// The conversation log gets one line per turn from slr.transcript.done: that is the final decoding,
// and its segment ids are the ones Sign-Speak accepts feedback for.
function closeEntry() { /* kept for the close handler */ }
desk.addEventListener('slr-delta', (e) => renderCaption($('#visitorCaption'), e.detail.segments, e.detail.text));
desk.addEventListener('slr-done', async (e) => {
  const ev = e.detail;
  itemsDone.add(ev.item_id);
  (pendingFeedback.get(ev.item_id) || []).forEach((run) => run());
  pendingFeedback.delete(ev.item_id);
  renderCaption($('#visitorCaption'), (ev.segments || []).map((s) => ({ ...s, status: 'final' })), ev.text);
  if (!ev.text || !ev.text.trim()) return;
  const meta = (ev.model || settings.live) + (ev.confidence != null ? ` - relative confidence ${ev.confidence.toFixed(2)}` : '');
  addLog({ who: 'visitor', text: ev.text.trim(), at: Date.now(), segments: ev.segments || [], meta, item: ev.item_id });
  if ($('#optVoice').checked) {
    try { const a = new Audio(URL.createObjectURL(await speak(ev.text))); a.play(); } catch (err) { toast(explain(err), true); }
  }
});
desk.addEventListener('asr-delta', (e) => renderCaption($('#avatarCaption'), null, 'You: ' + e.detail.text));
desk.addEventListener('asr-done', (e) => {
  const text = (e.detail.text || '').trim();
  if (!text) return;
  addLog({ who: 'staff', text, at: Date.now(), meta: 'spoken' + ($('#optAutoSpeech').checked ? ', signed by avatar' : '') });
  if ($('#optAutoSpeech').checked) { desk.render(text); showCard($('#textCard'), text, null, 0); }
});
desk.addEventListener('avatar-track', (e) => {
  const v = $('#avatarVideo'); v.removeAttribute('src'); v.muted = true; v.srcObject = e.detail; v.play().catch(() => {});
  $('#avatarEmpty').hidden = true;
});
desk.addEventListener('slg-started', (e) => renderCaption($('#avatarCaption'), null, e.detail.text));
desk.addEventListener('slg-done', () => setTimeout(() => $('#avatarCaption').replaceChildren(), 2500));
desk.addEventListener('usage', (e) => {
  usageSeconds = (e.detail && e.detail.input_seconds) || usageSeconds;
  $('#usage').textContent = `${usageSeconds.toFixed(1)} s billed this session`;
});
desk.addEventListener('error', (e) => toast(e.detail.message, true));
desk.addEventListener('ended', (e) => { if (e.detail !== 'hung_up') toast('Session ended: ' + e.detail, true); });

// Staff typed text
$('#sayForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#sayInput');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  await staffSay(text, 'typed');
});

async function staffSay(text, how, known) {
  let result = known || null;
  let meta = how;
  if (!result && $('#optCheck').checked && currentKey()) {
    const cap = $('#avatarCaption');
    try {
      const r = await makeAndCheck(text, (s) => renderCaption(cap, null, s));
      result = r.result;
      meta += ` - read-back: "${r.readback}" (${result.verdict})`;
      if (desk.state !== 'live') playClip($('#avatarVideo'), r.url);
    } catch (err) { toast(explain(err), true); }
  }
  if (result) meta += result.verdict === 'clear' ? '' : ' - text card shown';
  if (desk.state === 'live') desk.render(text);
  addLog({ who: 'staff', text, at: Date.now(), meta });
  showCard($('#textCard'), text, result, 0);
  if (desk.state !== 'live') renderCaption($('#avatarCaption'), null, text);
}

function playClip(video, src) {
  video.srcObject = null; video.src = src; video.muted = true; video.play().catch(() => {});
  $('#avatarEmpty').hidden = true;
}

function sayPhrase(p) {
  if (desk.state === 'live') { staffSay(p.text, 'phrase board', p.result); return; }
  // Offline: play the pre-rendered, pre-checked clip.
  playClip($('#avatarVideo'), p.clip);
  addLog({ who: 'staff', text: p.text, at: Date.now(), meta: `phrase board clip - read-back: "${p.readback}" (${p.result.verdict})` });
  showCard($('#textCard'), p.text, p.result, 0);
  renderCaption($('#avatarCaption'), null, p.text);
}

// Manual capture (fallback to Sign Activity Detection)
const hold = $('#btnHold');
const holdOn = () => { if (desk.state === 'live') { desk.startSigning(); hold.classList.add('primary'); } };
const holdOff = () => { if (desk.state === 'live') { desk.stopSigning(); hold.classList.remove('primary'); } };
hold.addEventListener('pointerdown', holdOn); hold.addEventListener('pointerup', holdOff); hold.addEventListener('pointerleave', holdOff);
const typing = () => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName) || document.activeElement.isContentEditable;
document.addEventListener('keydown', (e) => {
  if (typing() || e.repeat || $('#settings').open) return;
  if (e.code === 'Space' && !$('#view-live').hidden) { e.preventDefault(); holdOn(); }
  const n = Number(e.key); if (n >= 1 && n <= 4) showTab(TABS[n - 1]);
});
document.addEventListener('keyup', (e) => { if (e.code === 'Space' && !typing()) holdOff(); });

$('#btnFlip').addEventListener('click', (e) => {
  const on = e.currentTarget.getAttribute('aria-pressed') !== 'true';
  e.currentTarget.setAttribute('aria-pressed', on); $('#staffPanel').classList.toggle('flipped', on);
});

$('#btnClear').addEventListener('click', () => { transcript.length = 0; logList.replaceChildren(); $('#logEmpty').hidden = false; });
$('#btnDownload').addEventListener('click', () => {
  const lines = transcript.map((t) => `[${new Date(t.at).toLocaleString()}] ${t.who === 'visitor' ? 'Visitor (ASL, machine captions)' : 'Staff'}: ${t.text}` +
    (t.correction ? `\n    corrected by visitor: ${t.correction}` : '') + (t.meta ? `\n    (${t.meta})` : ''));
  const blob = new Blob(['DeskSign conversation\nMachine translation can be wrong.\n\n' + lines.join('\n') + '\n'], { type: 'text/plain' });
  const a = el('a', { href: URL.createObjectURL(blob), download: 'desksign-conversation.txt' }); a.click();
});

// ---------- video messages ----------
let inBlob = null;
function setInput(blob, label) {
  inBlob = blob;
  const v = $('#inVideo'); v.querySelectorAll('track').forEach((t) => t.remove());
  v.src = URL.createObjectURL(blob); $('#inEmpty').hidden = true;
  $('#btnTranslate').disabled = false;
  $('#inResult').replaceChildren(el('p', { class: 'muted' }, label + ' ready. Press Translate.'));
}
$('#inFile').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) setInput(f, f.name); });
$('#btnSample').addEventListener('click', async () => setInput(await (await fetch('assets/visitor-demo.mp4')).blob(), 'Sample clip'));

let recorder = null;
$('#btnRec').addEventListener('click', async () => {
  const btn = $('#btnRec');
  if (recorder) { recorder.stop(); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 960, height: 720 }, audio: false });
    const v = $('#inVideo'); v.src = ''; v.srcObject = stream; v.muted = true; v.play(); $('#inEmpty').hidden = true;
    const chunks = [];
    recorder = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported('video/webm') ? 'video/webm' : '' });
    recorder.ondataavailable = (ev) => chunks.push(ev.data);
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop()); v.srcObject = null; recorder = null; btn.textContent = 'Record (max 30 s)';
      setInput(new Blob(chunks, { type: 'video/webm' }), 'Recording');
    };
    recorder.start(); btn.textContent = 'Stop recording';
    setTimeout(() => recorder && recorder.stop(), 30000);
  } catch (err) { toast(explain(err), true); }
});

function addTrack(video, segments) {
  video.querySelectorAll('track').forEach((t) => t.remove());
  const tr = el('track', { kind: 'captions', srclang: 'en', label: 'English', default: true,
    src: URL.createObjectURL(new Blob([toVtt(segments)], { type: 'text/vtt' })) });
  video.append(tr);
  tr.addEventListener('load', () => { tr.track.mode = 'showing'; });
}

$('#btnTranslate').addEventListener('click', async () => {
  if (!inBlob) return;
  const out = $('#inResult'); const btn = $('#btnTranslate'); btn.disabled = true;
  try {
    out.replaceChildren(el('p', { class: 'muted' }, `Translating with ${settings.batch}...`));
    const job = await translateVideo(inBlob, (j) => out.replaceChildren(el('p', { class: 'muted' }, `Translating (${j.status})...`)));
    addTrack($('#inVideo'), job.segments);
    const segList = el('ol', { class: 'small' }, ...(job.segments || []).map((s) => el('li', {}, `${s.start.toFixed(1)}-${s.end.toFixed(1)} s: ${s.text}`)));
    out.replaceChildren(el('p', { class: 'txt' }, el('b', {}, 'They signed: '), job.text || '(nothing recognized)'), segList,
      el('p', { class: 'small muted' }, `${job.model} - ${job.usage ? job.usage.input_seconds.toFixed(1) : '?'} s billed`),
      el('button', { class: 'ghost small', onclick: () => { $('#replyText').focus(); } }, 'Write a reply'));
  } catch (err) { out.replaceChildren(el('p', { class: 'no' }, explain(err))); }
  btn.disabled = false;
});

$('#replyForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('#replyText').value.trim(); if (!text) return;
  const out = $('#outResult'); const btn = e.submitter || e.target.querySelector('button'); btn.disabled = true;
  try {
    const r = await makeAndCheck(text, (s) => out.replaceChildren(el('p', { class: 'muted' }, s)));
    const v = $('#outVideo'); v.src = r.url; $('#outEmpty').hidden = true;
    addTrack(v, r.segments.length ? r.segments : [{ start: 0, end: (r.job.usage && r.job.usage.input_seconds) || 5, text }]);
    v.play().catch(() => {});
    showCard($('#outCard'), text, r.result, 0);
    const vtt = URL.createObjectURL(new Blob([toVtt(r.segments)], { type: 'text/vtt' }));
    out.replaceChildren(reportTable(text, r.readback, r.result),
      el('p', { class: 'row wrap' }, el('a', { href: r.url, target: '_blank', rel: 'noopener' }, 'Open signed reply (MP4) to save or send'),
        el('a', { href: vtt, download: 'desksign-reply.vtt' }, 'Captions (VTT)')));
  } catch (err) { out.replaceChildren(el('p', { class: 'no' }, explain(err))); }
  btn.disabled = false;
});

loadPack();
window.addEventListener('beforeunload', () => { desk.close(); });
