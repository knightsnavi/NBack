// Letter playback. The letters are recordings bundled with the app. They are
// decoded up front and played through Web Audio for near-zero latency. If a
// clip is not decoded, the same recording plays through a media element, and
// only if that fails too does the device's own speech step in.

export const SFX = ['good', 'bad', 'missed', 'tick', 'go', 'levelup', 'complete', 'achievement'];

function xhrBytes(url) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'arraybuffer';
    // a local file can report status 0 and still deliver its bytes; an error page is not audio
    xhr.onload = () => {
      const fine = xhr.status === 0 || (xhr.status >= 200 && xhr.status < 300);
      if (fine && xhr.response && xhr.response.byteLength) resolve(xhr.response);
      else reject(new Error(`no data (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('request failed'));
    xhr.send();
  });
}

/**
 * The bytes of a bundled audio file.
 *
 * In the iOS app, a plain request for a media file is answered without an HTTP
 * status, which fetch reports as a failure even though the file is there. So a
 * response is judged by whether it carries data, and when it does not, the
 * file is asked for again as a byte range (answered normally), then by XHR.
 */
export async function loadBytes(url, env = globalThis) {
  const attempts = [
    () => env.fetch(url),
    () => env.fetch(url, { headers: { Range: 'bytes=0-' } }),
  ];
  for (const attempt of attempts) {
    try {
      const res = await attempt();
      if (res.ok || res.status === 0) {
        const data = await res.arrayBuffer();
        if (data.byteLength) return data;
      }
    } catch { /* try the next way */ }
  }
  return (env.xhrBytes || xhrBytes)(url);
}

export class LetterAudio {
  constructor(letters, basePath = 'audio/') {
    this.letters = letters;
    this.basePath = basePath;
    this.buffers = new Map();
    this.sfxBuffers = new Map();
    this.sfxReady = false;
    this.sfxGain = null;
    this.ctx = null;
    this.gain = null;
    this.volume = 0.9;
    this.muted = false;
    this.ready = false;
    this.failed = false;
    this.fileEl = null; // media element used when a clip is not decoded
  }

  ensureContext() {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) {
      this.failed = true;
      return null;
    }
    this.ctx = new AC();
    this.gain = this.ctx.createGain();
    this.gain.gain.value = this.volume;
    this.gain.connect(this.ctx.destination);
    this.sfxGain = this.ctx.createGain();
    this.sfxGain.gain.value = this.volume * 0.8;
    this.sfxGain.connect(this.ctx.destination);
    return this.ctx;
  }

  /** Call from a user gesture so mobile browsers let the context run. */
  async unlock() {
    const ctx = this.ensureContext();
    // "suspended" until a gesture; iOS also parks it as "interrupted" after a call or a trip to the background
    if (ctx && ctx.state !== 'running') {
      try { await ctx.resume(); } catch { /* ignore */ }
    }
  }

  async preload() {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    const results = await Promise.allSettled(this.letters.map(async (letter) => {
      const data = await loadBytes(`${this.basePath}${letter}.mp3`);
      const buffer = await new Promise((resolve, reject) => {
        // callback form for older Safari
        ctx.decodeAudioData(data, resolve, reject);
      });
      this.buffers.set(letter, buffer);
    }));
    this.ready = results.every(r => r.status === 'fulfilled');
    this.failed = !this.ready;
    return this.ready;
  }

  setVolume(v) {
    this.volume = Math.min(1, Math.max(0, v));
    if (this.gain) this.gain.gain.value = this.muted ? 0 : this.volume;
    if (this.sfxGain) this.sfxGain.gain.value = this.volume * 0.8;
  }

  /** Load the UI sound effects (generated once with ElevenLabs). */
  async preloadSfx() {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    const results = await Promise.allSettled(SFX.map(async (name) => {
      const data = await loadBytes(`${this.basePath}sfx/${name}.mp3`);
      const buffer = await new Promise((resolve, reject) => ctx.decodeAudioData(data, resolve, reject));
      this.sfxBuffers.set(name, buffer);
    }));
    this.sfxReady = results.some(r => r.status === 'fulfilled');
    return this.sfxReady;
  }

  setMuted(m) {
    this.muted = m;
    if (this.gain) this.gain.gain.value = m ? 0 : this.volume;
  }

  play(letter) {
    if (this.muted) return;
    const buffer = this.buffers.get(letter);
    if (buffer && this.ctx) {
      if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(this.gain);
      src.start();
      return;
    }
    this.playFile(letter);
  }

  /** The same recording through a media element, for when the clip is not decoded (yet). */
  playFile(letter) {
    let spoken = false;
    const giveUp = () => { if (!spoken) { spoken = true; this.speak(letter); } };
    try {
      if (this.fileEl) { this.fileEl.onerror = null; this.fileEl.pause(); }
      const el = new Audio(`${this.basePath}${letter}.mp3`);
      el.volume = this.volume;
      el.onerror = giveUp;
      this.fileEl = el;
      const started = el.play();
      if (started && started.catch) started.catch(giveUp);
    } catch {
      giveUp();
    }
  }

  /** The device's own voice: the "Device voice" setting, or the last resort when a recording cannot play. */
  speak(letter) {
    if (!('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      // lower case, or some voices announce "capital L"
      const u = new SpeechSynthesisUtterance(String(letter).toLowerCase());
      u.lang = 'en-US';
      u.rate = 0.9;
      u.volume = this.volume;
      window.speechSynthesis.speak(u);
    } catch { /* ignore */ }
  }

  /** UI sound: the recorded effect when loaded, otherwise a short synthesized tone. */
  sfx(kind) {
    const buffer = this.sfxBuffers.get(kind);
    if (buffer && this.ctx) {
      if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(this.sfxGain);
      src.start();
      return;
    }
    this.tone(kind);
  }

  /** Short synthesized tones, used until the effects are loaded. */
  tone(kind) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    const now = ctx.currentTime;
    const freq = { good: 880, levelup: 880, achievement: 1046, bad: 220, missed: 300, tick: 520, go: 660, complete: 523 }[kind] || 520;
    osc.type = kind === 'bad' ? 'sawtooth' : 'sine';
    osc.frequency.setValueAtTime(freq, now);
    if (kind === 'good' || kind === 'levelup' || kind === 'go') osc.frequency.exponentialRampToValueAtTime(freq * 1.5, now + 0.08);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(0.18 * this.volume, now + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.15);
  }
}
