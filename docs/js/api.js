// Sign-Speak v1 REST client for the browser. No server: the page talks to the API directly
// (the API answers CORS from any origin). Uses a publishable key by default.
import { DEMO_KEY } from './config.js';

export const API = 'https://api.sign-speak.com/v1';
const BETA = 'slr-continuous,sign-activity-detection';

export const settings = {
  keymode: 'demo', ownKey: '', live: 'iris.5.view', batch: 'iris.5.gaze', avatar: 'v2-subject-2',
  avatarBg: '#EFE9DD', slg: 'slg.2.md',
};

export function currentKey() {
  if (settings.keymode === 'own' && settings.ownKey) return settings.ownKey.trim();
  return DEMO_KEY;
}

export class ApiError extends Error {
  constructor(status, body) {
    const e = (body && body.error) || {};
    super(e.message || `HTTP ${status}`);
    this.status = status; this.code = e.code; this.body = body;
  }
}

export async function call(method, path, body, extraHeaders = {}) {
  const key = currentKey();
  if (!key) throw new ApiError(401, { error: { code: 'missing_api_key', message: 'No API key. Add one in Settings.' } });
  const headers = { Authorization: 'Bearer ' + key, ...extraHeaders };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.blob();
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Background jobs (translations, generations) return 202; poll until terminal.
export async function waitJob(kind, job, onTick) {
  const t0 = Date.now();
  let delay = 1200;
  while (!['completed', 'failed', 'canceled'].includes(job.status)) {
    if (Date.now() - t0 > 5 * 60 * 1000) throw new Error('Timed out waiting for ' + kind);
    await sleep(delay);
    delay = Math.min(delay * 1.3, 4000);
    job = await call('GET', `/${kind}/${job.id}`);
    if (onTick) onTick(job);
  }
  if (job.status !== 'completed') throw new ApiError(500, { error: job.error || { message: kind + ' ' + job.status } });
  return job;
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

// Sign language video -> English, with timed segments.
// Accepts a Blob (sent inline as base64) or an https URL (Sign-Speak fetches it itself).
export async function translateVideo(src, onTick) {
  let input;
  if (typeof src === 'string') input = { url: src };
  else input = { data: await blobToBase64(src), mime_type: (src.type || 'video/mp4').split(';')[0] };
  const job = await call('POST', '/sign/translations', { model: settings.batch, input, response_format: 'json' });
  return waitJob('sign/translations', job, onTick);
}

// English -> signing avatar video. Returns { job, url } where url is Sign-Speak's short-lived
// presigned link (fine for <video src> and for read-back by URL; it is not CORS-readable).
export async function generateSigning(text, onTick) {
  const body = { model: settings.slg, input: { text }, avatar: settings.avatar };
  if (settings.avatar.startsWith('v2-')) Object.assign(body, { background: 'solid', background_color: settings.avatarBg });
  const job = await waitJob('sign/generations', await call('POST', '/sign/generations', body), onTick);
  const url = job.output && (job.output.url || job.output.download_url);
  return { job, url };
}

export async function speak(text) {
  const blob = await call('POST', '/audio/speech', { input: text.slice(0, 4000), voice: 'default-female' });
  return blob;
}

export function sendFeedback(segmentId, rating, correction) {
  const body = { segment_id: segmentId, rating };
  if (correction) body.correction = correction;
  return call('POST', '/feedback', body);
}

export function mintClientSecret(session) {
  return call('POST', '/realtime/client_secrets', { expires_after_seconds: 120, session }, { 'Sign-Speak-Beta': BETA });
}

// WebVTT from API segments, so captions work offline from the job result.
export function toVtt(segments) {
  const ts = (s) => {
    const ms = Math.max(0, Math.round(s * 1000));
    const h = String(Math.floor(ms / 3600000)).padStart(2, '0');
    const m = String(Math.floor(ms / 60000) % 60).padStart(2, '0');
    const sec = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
    return `${h}:${m}:${sec}.${String(ms % 1000).padStart(3, '0')}`;
  };
  return 'WEBVTT\n\n' + (segments || []).map((s, i) => `${i + 1}\n${ts(s.start)} --> ${ts(s.end)}\n${s.text}\n`).join('\n');
}
