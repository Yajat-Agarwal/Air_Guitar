// AIR GUITAR — stretch glowing strings between your hands and pluck them.
// Webcam + MediaPipe Hand Landmarker + Canvas 2D + Web Audio.
import { FilesetResolver, HandLandmarker } from './lib/vision_bundle.js';

const $ = (s) => document.querySelector(s);
const canvas = $('#c');
const screenCtx = canvas.getContext('2d', { alpha: false });
let ctx = screenCtx;   // drawing target: the screen, or the glow layer while strings are drawn
const video = $('#v');
const params = new URLSearchParams(location.search);
const SIM = params.has('sim');

const MODEL_LOCAL = './models/hand_landmarker.task';
const MODEL_REMOTE = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------------------------------------------------------------- settings
const store = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem('airguitar.' + k)); return v ?? d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('airguitar.' + k, JSON.stringify(v)); } catch (e) { /* private window */ } },
};
const CFG = {
  layout: clamp(parseInt(params.get('layout') ?? store.get('layout', 0), 10) || 0, 0, 3),
  mirror: true,
  skin: 0,
  dimIdx: 0,
  hud: true,
  noteLabels: true,
  log: true,        // the "live tracking" panel
  maxStrings: 28,
  title: store.get('title', 'I play guitar\nin thin air'),
};
const DIMS = [0, 0.22, 0.42];
const LAYOUTS = [
  { name: 'Landscape 16:9', tag: '16x9', w: 1920, h: 1080, stacked: false },
  { name: 'Vertical 9:16 (full crop)', tag: '9x16', w: 1080, h: 1920, stacked: false },
  { name: 'Vertical 9:16 (stacked, whole camera view)', tag: '9x16-stacked', w: 1080, h: 1920, stacked: true },
  { name: 'Reel 9:16 (black with your title, T to edit)', tag: 'reel', w: 1080, h: 1920, stacked: true, title: true },
];
const LAYOUT_SHORT = ['16:9', '9:16', '9:16 stacked', 'Reel'];
const SKINS = ['Red lines, green dots', 'Neon skeleton', 'Fingertips only'];
const SCALES = [
  { name: 'C minor', root: 0, steps: [0, 2, 3, 5, 7, 8, 10] },
  { name: 'A minor pentatonic', root: 9, steps: [0, 3, 5, 7, 10] },
  { name: 'C major pentatonic', root: 0, steps: [0, 2, 4, 7, 9] },
  { name: 'C major (white keys, for melodies)', root: 0, steps: [0, 2, 4, 5, 7, 9, 11] },
  { name: 'D Hirajoshi (dreamy)', root: 2, steps: [0, 2, 3, 7, 8] },
  { name: 'E minor blues', root: 4, steps: [0, 3, 5, 6, 7, 10] },
  { name: 'Free (chromatic)', root: 0, steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
];
let scaleIdx = 0;
const NOTE_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
const noteName = (m) => NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

let W = 1920, H = 1080, S = 1, G = 1;  // canvas size, drawing scale, gesture scale (camera px vs a 1920-wide frame)

// ---------------------------------------------------------------- helpers
const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
const mid = (p, q) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
const rand = (a, b) => a + Math.random() * (b - a);

function segCross(p, q, a, b) {
  // returns position u (0..1) along a->b where segment p->q crosses it, else -1
  const rx = q.x - p.x, ry = q.y - p.y, sx = b.x - a.x, sy = b.y - a.y;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-6) return -1;
  const ax = a.x - p.x, ay = a.y - p.y;
  const t = (ax * sy - ay * sx) / den;
  const u = (ax * ry - ay * rx) / den;
  return (t >= 0 && t <= 1 && u >= 0 && u <= 1) ? u : -1;
}

class OneEuro {
  constructor(minCutoff = 1.6, beta = 0.012, dCutoff = 1.0) {
    this.minCutoff = minCutoff; this.beta = beta; this.dCutoff = dCutoff;
    this.x = null; this.dx = 0; this.t = null;
  }
  static alpha(cutoff, dt) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt); }
  filter(x, t) {
    if (this.x === null) { this.x = x; this.t = t; return x; }
    const dt = Math.max(1e-3, t - this.t); this.t = t;
    const dx = (x - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (dx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * (x - this.x);
    return this.x;
  }
}

// ---------------------------------------------------------------- audio
const PRESETS = ['Guitar', 'Harp', 'Electric', 'Glass'];
const GUITAR = 0, ELECTRIC = 2, GLASS = 3;

class Sound {
  constructor() { this.ctx = null; this.preset = 0; this.cache = new Map(); this.voices = []; }

  init() {
    if (this.ctx) { this.ctx.resume(); return; }
    const ac = this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    this.comp = ac.createDynamicsCompressor();
    this.comp.threshold.value = -16; this.comp.knee.value = 12; this.comp.ratio.value = 4;
    this.comp.attack.value = 0.003; this.comp.release.value = 0.25;
    this.master = ac.createGain(); this.master.gain.value = 0.95;
    this.bus = ac.createGain();
    const dry = ac.createGain(); dry.gain.value = 0.9;
    this.reverb = ac.createConvolver(); this.reverb.buffer = this.makeIR(3.4, 2.6);
    this.wet = ac.createGain(); this.wet.gain.value = 0.34;
    this.bus.connect(dry).connect(this.comp);
    this.bus.connect(this.reverb).connect(this.wet).connect(this.comp);
    this.comp.connect(this.master).connect(ac.destination);
    this.recDest = ac.createMediaStreamDestination();
    this.master.connect(this.recDest);

    // per-preset input chains
    this.inputs = [];
    // guitar: the string through a few wooden-body resonances
    const guitar = ac.createGain(); guitar.gain.value = 0.95;
    let node = guitar;
    for (const [f, q, gain] of [[108, 2.2, 5], [205, 2.4, 4], [410, 1.6, 2.5], [2600, 0.9, 3]]) {
      const b = ac.createBiquadFilter(); b.type = 'peaking'; b.frequency.value = f; b.Q.value = q; b.gain.value = gain;
      node.connect(b); node = b;
    }
    node.connect(this.bus);
    const harp = ac.createGain(); harp.gain.value = 1.0; harp.connect(this.bus);
    const elIn = ac.createGain(); elIn.gain.value = 1.0;
    const shaper = ac.createWaveShaper(); shaper.curve = this.distCurve(28); shaper.oversample = '4x';
    const cab = ac.createBiquadFilter(); cab.type = 'lowpass'; cab.frequency.value = 4200; cab.Q.value = 0.8;
    const mids = ac.createBiquadFilter(); mids.type = 'peaking'; mids.frequency.value = 900; mids.gain.value = 4; mids.Q.value = 0.9;
    const elOut = ac.createGain(); elOut.gain.value = 0.32;
    elIn.connect(shaper).connect(cab).connect(mids).connect(elOut).connect(this.bus);
    const glass = ac.createGain(); glass.gain.value = 0.9; glass.connect(this.bus);
    this.inputs = [guitar, harp, elIn, glass];
  }

  makeIR(sec, decay) {
    const ac = this.ctx, sr = ac.sampleRate, n = Math.floor(sr * sec);
    const buf = ac.createBuffer(2, n, sr);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c); let lp = 0;
      for (let i = 0; i < n; i++) {
        lp += 0.55 * ((Math.random() * 2 - 1) - lp);
        d[i] = lp * Math.pow(1 - i / n, decay) * (i < sr * 0.012 ? i / (sr * 0.012) : 1);
      }
    }
    return buf;
  }

  distCurve(k) {
    const n = 2048, c = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = (1 + k) * x / (1 + k * Math.abs(x)); }
    return c;
  }

  // Karplus-Strong plucked string, or additive "glass" bell. Returns {buf, f0}
  getBuffer(midi) {
    const key = this.preset + ':' + midi;
    if (this.cache.has(key)) return this.cache.get(key);
    const ac = this.ctx, sr = ac.sampleRate, freq = mtof(midi);
    let out;
    if (this.preset === GLASS) {
      const dur = 3.2, n = Math.floor(sr * dur), buf = ac.createBuffer(1, n, sr), d = buf.getChannelData(0);
      const parts = [[1, 1, 1.0], [2.0, 0.32, 0.55], [3.0, 0.16, 0.38], [4.01, 0.07, 0.25], [5.98, 0.03, 0.16]];
      const tau = clamp(2.6 * Math.sqrt(220 / freq), 0.7, 3.0);
      for (const [mul, amp, tmul] of parts) {
        const f = freq * mul; if (f > sr / 2.2) continue;
        const w = 2 * Math.PI * f / sr, t2 = tau * tmul * sr;
        for (let i = 0; i < n; i++) d[i] += amp * Math.sin(w * i) * Math.exp(-i / t2);
      }
      for (let i = 0; i < 200; i++) d[i] *= i / 200;
      this.normalize(d, n);
      out = { buf, f0: freq };
    } else {
      const electric = this.preset === ELECTRIC, guitar = this.preset === GUITAR;
      const dur = electric ? 4.5 : 3.6, n = Math.floor(sr * dur);
      const buf = ac.createBuffer(1, n, sr), d = buf.getChannelData(0);
      const N = Math.max(2, Math.round(sr / freq - 0.5));
      const f0 = sr / (N + 0.5);
      const bright = electric ? 0.85 : guitar ? 0.75 : 0.55;
      let lp = 0, mean = 0;
      for (let i = 0; i < N; i++) { lp += bright * ((Math.random() * 2 - 1) - lp); d[i] = lp; mean += lp; }
      mean /= N; for (let i = 0; i < N; i++) d[i] -= mean;
      if (guitar) {   // plucked near the sound hole: notch out the harmonics that have a node there
        const src = d.slice(0, N), at = Math.max(1, Math.round(N * 0.21));
        for (let i = 0; i < N; i++) d[i] = src[i] - 0.85 * src[(i - at + N) % N];
      }
      const perSecond = electric ? 0.55 : guitar ? 0.3 : 0.2;
      const g = Math.pow(perSecond, 1 / f0) * 0.5;
      d[N] = g * d[0];
      for (let i = N + 1; i < n; i++) d[i] = g * (d[i - N] + d[i - N - 1]);
      const fade = Math.floor(sr * 0.08);
      for (let i = 0; i < fade; i++) d[n - 1 - i] *= i / fade;
      this.normalize(d, n);
      out = { buf, f0 };
    }
    this.cache.set(key, out);
    return out;
  }

  // build the buffers for the current scale in idle time, so the first pluck of a note is never late
  warm() {
    if (!this.ctx) return;
    const token = this.warmToken = {}, todo = [];
    for (let m = LOW_NOTE; m <= HIGH_NOTE; m++) if (inScale(m)) todo.push(m);
    const step = () => { if (this.warmToken !== token || !todo.length) return; this.getBuffer(todo.shift()); setTimeout(step, 30); };
    setTimeout(step, 200);
  }

  normalize(d, n) { let pk = 1e-6; for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(d[i])); const k = 0.9 / pk; for (let i = 0; i < n; i++) d[i] *= k; }

  pluck(str, vel, x) {
    if (!this.ctx) return;
    const ac = this.ctx, now = ac.currentTime;
    if (str.voice) this.release(str.voice, now);
    const { buf, f0 } = this.getBuffer(str.midi);
    const src = ac.createBufferSource(); src.buffer = buf;
    const rate = mtof(str.midi) / f0;
    src.playbackRate.value = rate;
    const lp = ac.createBiquadFilter(); lp.type = 'lowpass';
    lp.frequency.value = 1800 + 11000 * vel * vel; lp.Q.value = 0.5;
    const g = ac.createGain(); g.gain.value = 0.18 + 0.62 * vel;
    const pan = ac.createStereoPanner ? ac.createStereoPanner() : null;
    src.connect(lp).connect(g);
    if (pan) { pan.pan.value = clamp((x / W) * 2 - 1, -1, 1) * 0.65; g.connect(pan).connect(this.inputs[this.preset]); }
    else g.connect(this.inputs[this.preset]);
    src.start(now);
    const v = { src, g, rate, freq: mtof(str.midi), start: now };
    src.onended = () => { const i = this.voices.indexOf(v); if (i >= 0) this.voices.splice(i, 1); if (str.voice === v) str.voice = null; };
    this.voices.push(v);
    str.voice = v;
    while (this.voices.length > 36) this.release(this.voices.shift(), now);
  }

  release(v, now) {
    try { v.g.gain.cancelScheduledValues(now); v.g.gain.setTargetAtTime(0, now, 0.015); v.src.stop(now + 0.12); } catch (e) { /* already stopped */ }
  }

  bend(str, liveFreq) {
    const v = str.voice; if (!v || !this.ctx) return;
    v.src.playbackRate.setTargetAtTime(v.rate * liveFreq / v.freq, this.ctx.currentTime, 0.02);
  }
}
const sound = new Sound();

// ---------------------------------------------------------------- world state
const strings = [];
const particles = [];
const flashes = [];
let hands = [];
let nextHandId = 1;
const stats = { plucks: 0, fps: 0, ms: 0 };
let snapLatch = false;
let bothFistSince = 0;
let crop = { s: 1, dw: 1920, dh: 1080, ox: 0, oy: 0 };

const LOW_NOTE = 43, HIGH_NOTE = 91;
const freqFromLen = (L) => 172.5 * (960 * G / Math.max(40 * G, L));   // half the string, twice the pitch
const inScale = (k) => { const sc = SCALES[scaleIdx]; return sc.steps.includes(((k - sc.root) % 12 + 12) % 12); };
function quantize(f, current = null) {
  const m = clamp(69 + 12 * Math.log2(f / 440), LOW_NOTE, HIGH_NOTE);
  let best = Math.round(m), bd = 99;
  for (let k = Math.floor(m) - 4; k <= Math.ceil(m) + 4; k++) {
    if (inScale(k)) { const d = Math.abs(k - m); if (d < bd) { bd = d; best = k; } }
  }
  // stay on the current note until the hand clearly moves on, so it never flickers between two
  if (current !== null && inScale(current) && Math.abs(current - m) < bd + 0.35) return current;
  return best;
}
// soft light colours per scale degree: pink, blue, mint, peach, yellow, lavender, aqua...
const DEGREE_HUES = [310, 205, 160, 25, 54, 262, 185, 340, 90, 285, 130, 40];
const hueOf = (m) => {
  const sc = SCALES[scaleIdx], pc = ((m - sc.root) % 12 + 12) % 12;
  const deg = sc.steps.indexOf(pc);
  return DEGREE_HUES[deg >= 0 ? deg : pc];
};

// ---------------------------------------------------------------- "live tracking" log
const logLines = [];
function log(text, result, hue = null, kind = '') {
  logLines.push({ text, result, hue, kind });
  if (logLines.length > 10) logLines.shift();
}

class Str {
  constructor(a, b) {
    this.a = { ...a }; this.b = { ...b };
    this.born = performance.now(); this.dying = 0; this.drag = 0; this.midi = null;
    this.amp = 0; this.t0 = 0; this.p = 0.5; this.voice = null; this.lastPluck = 0; this.labelT = 0;
    this.retune();
  }
  get len() { return dist(this.a, this.b); }
  get tooShort() { return this.len < 55 * G; }
  retune() {
    const old = this.midi;
    this.midi = quantize(freqFromLen(this.len), old);
    this.freq = mtof(this.midi);
    this.hue = hueOf(this.midi);
    this.tau = clamp(2.0 * Math.sqrt(196 / this.freq), 0.55, 2.6);
    this.fv = 8 + 7 * (1 - clamp(this.len / (1300 * G), 0, 1));
    return old !== this.midi;
  }
}

function pluckString(s, u, vel, x, y, quiet = false) {
  const now = performance.now();
  if (now - s.lastPluck < 60) return false;
  s.lastPluck = now; s.labelT = now;
  s.amp = Math.min((14 + 46 * vel) * S, s.len * 0.2); s.t0 = now / 1000; s.p = clamp(u, 0.08, 0.92);
  sound.pluck(s, vel, x);
  if (quiet) return true;
  sparks(x, y, s.hue, Math.round(14 + 46 * vel), 0.7 + vel);
  // dust shaken off along the whole string
  for (let i = 0; i < 6 + 16 * vel; i++) { const t = Math.random(); sparks(s.a.x + (s.b.x - s.a.x) * t, s.a.y + (s.b.y - s.a.y) * t, s.hue, 1, 0.3); }
  flashes.push({ x, y, r: (46 + 90 * vel) * S, life: 0.28, max: 0.28, hue: s.hue });
  return true;
}

function sparks(x, y, hue, n, power = 1) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, sp = rand(180, 760) * power * S;
    particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 120 * S, life: rand(0.45, 1.5), max: 1.5,
      hue, white: Math.random() < 0.7 });
  }
  if (particles.length > 1400) particles.splice(0, particles.length - 1400);
}

function liveCount() { return strings.reduce((n, s) => n + (s.dying ? 0 : 1), 0); }

// both hands are pinching: a string appears between them and stays in their fingers
function pullString(h1, h2) {
  const s = new Str(h1.pinchPt, h2.pinchPt);
  s.drag = 2; s.fresh = true; strings.push(s);
  h1.mode = h2.mode = 'drag'; h1.drag = { s, end: 'a' }; h2.drag = { s, end: 'b' };
  const live = strings.filter((x) => !x.dying);
  if (live.length > CFG.maxStrings) live[0].dying = performance.now();
  log('both hands pinch', 'pull a string', null, 'pinch');
}

function undoString() {
  for (let i = strings.length - 1; i >= 0; i--) if (!strings[i].dying) { strings[i].dying = performance.now(); toast('Removed last string'); return; }
}

function snapAll() {
  const live = strings.filter((s) => !s.dying).sort((p, q) => (p.a.y + p.b.y) - (q.a.y + q.b.y));
  if (!live.length) return;
  log('two fists', `snap ${live.length} string${live.length > 1 ? 's' : ''}`, null, 'warn');
  for (const h of hands) { h.drag = null; if (h.pinch) h.mode = 'spent'; }
  live.forEach((s, i) => setTimeout(() => {
    const m = mid(s.a, s.b);
    for (let k = 0; k <= 14; k++) { const t = k / 14; sparks(s.a.x + (s.b.x - s.a.x) * t, s.a.y + (s.b.y - s.a.y) * t, s.hue, 3, 1.3); }
    s.lastPluck = 0; pluckString(s, 0.5, 0.95, m.x, m.y);
    s.drag = 0; s.dying = performance.now();
  }, i * 55));
  flashes.push({ x: W / 2, y: H / 2, r: Math.max(W, H), life: 0.35, max: 0.35, hue: 0, full: true });
}

// ---------------------------------------------------------------- hands
const TIPS = [4, 8, 12, 16, 20];
const CONN = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];

function newHand(raw) {
  return { id: nextHandId++, pts: raw.map((p) => ({ ...p })), raw, fx: raw.map(() => new OneEuro()), fy: raw.map(() => new OneEuro()),
    pinch: false, mode: null, drag: null, pinchPt: { ...raw[8] }, gap: 1, trail: [], quietUntil: 0, prev: null, prevT: 0, frames: 0, fist: false, lastSeen: 0, logT: 0 };
}

function toCanvas(lm) {
  const x = CFG.mirror ? 1 - lm.x : lm.x;
  return { x: crop.ox + x * crop.dw, y: crop.oy + lm.y * crop.dh };
}

function handleHands(rawHands, nowMs) {
  const t = nowMs / 1000;
  // match detections to tracked hands by wrist proximity
  const pairs = [];
  rawHands.forEach((r, i) => hands.forEach((h) => pairs.push({ i, h, d: dist(r[0], h.raw[0]) + dist(r[9], h.raw[9]) })));
  pairs.sort((p, q) => p.d - q.d);
  const usedR = new Set(), usedH = new Set(), assigned = [];
  for (const p of pairs) {
    if (usedR.has(p.i) || usedH.has(p.h) || p.d > 0.5 * crop.dw) continue;
    usedR.add(p.i); usedH.add(p.h); assigned.push([p.h, rawHands[p.i]]);
  }
  rawHands.forEach((r, i) => { if (!usedR.has(i)) { const h = newHand(r); hands.push(h); assigned.push([h, r]); log('new hand, 21 points', 'follow it', null, 'good'); } });

  for (const [h, raw] of assigned) {
    h.raw = raw; h.lastSeen = nowMs; h.frames++;
    h.pts = raw.map((p, k) => ({ x: h.fx[k].filter(p.x, t), y: h.fy[k].filter(p.y, t) }));
    gesture(h, nowMs);
  }
  // drop hands that left the frame
  hands = hands.filter((h) => {
    // a pinching hand gets longer: tracking often blinks for a moment while the hands are moving
    if (nowMs - h.lastSeen < (h.pinch ? 500 : 250)) return true;
    if (h.pinch) endPinch(h);
    log('hand left the picture', 'let it go', null, 'warn');
    return false;
  });
  // two free pinching hands make a string
  const free = hands.filter((h) => h.pinch && h.mode === 'create' && nowMs - h.lastSeen < 200);
  if (free.length >= 2 && dist(free[0].pinchPt, free[1].pinchPt) > 45 * G) pullString(free[0], free[1]);
  // two-fist snap
  const fists = hands.filter((h) => h.fist && nowMs - h.lastSeen < 100);
  if (fists.length >= 2) {
    if (!bothFistSince) bothFistSince = nowMs;
    if (!snapLatch && nowMs - bothFistSince > 600) { snapLatch = true; snapAll(); }
  } else { bothFistSince = 0; snapLatch = false; }
}

function gesture(h, nowMs) {
  const p = h.pts, wrist = p[0];
  // palm length, or palm width when the hand is tilted towards the camera and looks short
  const size = Math.max(dist(wrist, p[9]), 1.35 * dist(p[5], p[17])) || 1;
  h.gap = dist(p[4], p[8]) / size;
  h.fist = [8, 12, 16, 20].every((i) => dist(p[i], wrist) < dist(p[i - 3], wrist) * 1.08);
  h.pinchPt = mid(p[4], p[8]);

  if (!h.pinch && h.gap < 0.3 && !h.fist && h.frames > 2) startPinch(h);
  else if (h.pinch && (h.gap > 0.48 || h.fist)) endPinch(h);
  if (h.pinch) movePinch(h, nowMs);
  else checkPlucks(h, nowMs);

  if (nowMs - h.logT > 520 + 90 * (h.id % 3)) {
    h.logT = nowMs;
    const n = (v, o, d) => clamp((v - o) / d, 0, 1).toFixed(3);
    log(`index tip ${n(p[8].x, crop.ox, crop.dw)}, ${n(p[8].y, crop.oy, crop.dh)}`, `gap ${h.gap.toFixed(2)}`);
  }
  h.prev = TIPS.map((i) => ({ x: p[i].x, y: p[i].y }));
  h.prevT = nowMs;
}

function startPinch(h) {
  h.pinch = true; h.trail = [];
  log(`fingers touch, gap ${h.gap.toFixed(2)}`, 'pinch', null, 'pinch');
  // grab a string end if close
  let best = null, bd = 80 * G;
  for (const s of strings) {
    if (s.dying) continue;
    for (const end of ['a', 'b']) {
      if (hands.some((o) => o.drag && o.drag.s === s && o.drag.end === end)) continue;
      const d = dist(s[end], h.pinchPt); if (d < bd) { bd = d; best = { s, end }; }
    }
  }
  if (best) { h.mode = 'drag'; h.drag = best; best.s.drag++; sparks(h.pinchPt.x, h.pinchPt.y, best.s.hue, 6, 0.4); }
  else { h.mode = 'create'; sparks(h.pinchPt.x, h.pinchPt.y, 0, 4, 0.3); }
}

function movePinch(h, nowMs) {
  // opening the fingers drags the midpoint away, so remember where the hand was while they were closed
  if (h.gap < 0.36 || !h.trail.length) { h.trail.push({ t: nowMs, x: h.pinchPt.x, y: h.pinchPt.y }); if (h.trail.length > 6) h.trail.shift(); }
  if (h.mode !== 'drag' || !h.drag) return;
  const { s, end } = h.drag;
  s[end] = { ...h.pinchPt };
  if (s.retune()) {
    const ringing = s.voice && nowMs / 1000 - s.t0 < s.tau;
    if (ringing) sound.bend(s, s.freq);
    else if (!s.tooShort && nowMs - s.lastPluck > 110) { const m = mid(s.a, s.b); pluckString(s, 0.5, 0.12, m.x, m.y, true); }
  }
}

function endPinch(h) {
  const nowMs = performance.now();
  if (h.mode === 'drag' && h.drag) {
    const { s, end } = h.drag, last = h.trail[h.trail.length - 1];
    if (last) s[end] = { x: last.x, y: last.y };
    s.drag = Math.max(0, s.drag - 1); s.retune(); s.labelT = nowMs;
    if (s.voice) sound.bend(s, s.freq);
    if (s.tooShort) { if (!s.drag) s.dying = nowMs; }
    else if (!s.dying) {
      const px = Math.round(s.len / crop.dw * 1280);   // as if the camera were 1280 wide
      const live = strings.filter((x) => !x.dying);
      log(`let go, ${px} px`, `string ${live.indexOf(s) + 1} is ${noteName(s.midi)}`, null, 'pinch');
      if (s.fresh) { const m = mid(s.a, s.b); pluckString(s, 0.5, 0.4, m.x, m.y); s.fresh = false; }
    }
  }
  h.pinch = false; h.mode = null; h.drag = null;
  h.quietUntil = nowMs + 130;   // the opening fingers must not pluck the string they just let go
}

function checkPlucks(h, nowMs) {
  if (!h.prev || nowMs - h.prevT > 160 || h.frames < 3 || nowMs < h.quietUntil || h.fist) return;
  const dt = Math.max(0.008, (nowMs - h.prevT) / 1000), wrist = h.pts[0];
  TIPS.forEach((tip, k) => {
    // only stretched-out fingers play; curled ones pass through
    if (tip !== 4 && dist(h.pts[tip], wrist) < dist(h.pts[tip - 2], wrist)) return;
    const p0 = h.prev[k], p1 = h.pts[tip], move = dist(p0, p1);
    if (move < 2 || move > 0.35 * crop.dw) return;
    for (const s of strings) {
      if (s.dying || s.tooShort) continue;
      const u = segCross(p0, p1, s.a, s.b);
      if (u < 0) continue;
      const speed = move / dt, vel = clamp((speed - 120 * G) / (1700 * G), 0.2, 1);
      const x = s.a.x + (s.b.x - s.a.x) * u, y = s.a.y + (s.b.y - s.a.y) * u;
      if (pluckString(s, u, vel, x, y)) { log(`flick ${Math.round(speed / crop.dw * 1280)} px/s`, `play ${noteName(s.midi)}`, s.hue, 'play'); stats.plucks++; }
    }
  });
}

// ---------------------------------------------------------------- rendering
let vignette = null;
function buildVignette() {
  vignette = document.createElement('canvas'); vignette.width = W; vignette.height = H;
  const v = vignette.getContext('2d');
  const g = v.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.6);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.55)');
  v.fillStyle = g; v.fillRect(0, 0, W, H);
}

const blurC = document.createElement('canvas'); blurC.width = 36; blurC.height = 64;
const blurX = blurC.getContext('2d');
function drawVideo(x, y, w, h, target = ctx, tw = W) {
  target.save();
  if (CFG.mirror) { target.translate(tw, 0); target.scale(-1, 1); }
  target.drawImage(video, x, y, w, h);
  target.restore();
}

function drawBackground(t) {
  ctx.globalCompositeOperation = 'source-over';
  const { stacked, title } = LAYOUTS[CFG.layout];
  if (title) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); }
  if (!SIM && video.readyState >= 2) {
    if (stacked && !title) {
      // soft, blurred fill above and below the camera band (tiny canvas scaled up = cheap blur)
      const vw = video.videoWidth, vh = video.videoHeight, k = Math.max(blurC.width / vw, blurC.height / vh);
      drawVideo((blurC.width - vw * k) / 2, (blurC.height - vh * k) / 2, vw * k, vh * k, blurX, blurC.width);
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(blurC, 0, 0, W, H);
      ctx.fillStyle = 'rgba(6,5,12,0.62)'; ctx.fillRect(0, 0, W, H);
    }
    drawVideo(crop.ox, crop.oy, crop.dw, crop.dh);
  } else {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#1a1624'); g.addColorStop(1, '#0b0a10');
    ctx.fillStyle = g; if (title) ctx.fillRect(crop.ox, crop.oy, crop.dw, crop.dh); else ctx.fillRect(0, 0, W, H);
    if (stacked) { ctx.fillStyle = 'rgba(255,255,255,0.035)'; ctx.fillRect(crop.ox, crop.oy, crop.dw, crop.dh); }
    if (SIM) { ctx.fillStyle = 'rgba(255,255,255,0.06)'; ctx.font = `600 ${22 * S}px -apple-system, sans-serif`; ctx.textAlign = 'left'; ctx.fillText('DEMO: simulated hands', crop.dw > W ? 30 * S : crop.ox + 30 * S, Math.max(0, crop.oy) + 50 * S); }
  }
  if (stacked && !title) {
    // feather the band edges into the blurred fill
    const f = 70 * S;
    let g = ctx.createLinearGradient(0, crop.oy, 0, crop.oy + f);
    g.addColorStop(0, 'rgba(6,5,12,0.75)'); g.addColorStop(1, 'rgba(6,5,12,0)');
    ctx.fillStyle = g; ctx.fillRect(0, crop.oy, W, f);
    g = ctx.createLinearGradient(0, crop.oy + crop.dh - f, 0, crop.oy + crop.dh);
    g.addColorStop(0, 'rgba(6,5,12,0)'); g.addColorStop(1, 'rgba(6,5,12,0.75)');
    ctx.fillStyle = g; ctx.fillRect(0, crop.oy + crop.dh - f, W, f);
  }
  const dim = DIMS[CFG.dimIdx];
  if (dim > 0) { ctx.fillStyle = `rgba(0,0,0,${dim})`; ctx.fillRect(0, 0, W, H); }
  if (dim > 0 && vignette && !title) ctx.drawImage(vignette, 0, 0);
}

function frameOf(s) {
  const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y, L = Math.hypot(dx, dy) || 1;
  let nx = -dy / L, ny = dx / L;
  if (ny > 0) { nx = -nx; ny = -ny; }
  return { L, ux: dx / L, uy: dy / L, nx, ny };
}

function drawEnd(p, f, hue, alpha) {
  ctx.strokeStyle = `hsla(${hue},90%,95%,${alpha})`;
  ctx.lineWidth = 3 * S;
  ctx.beginPath(); ctx.moveTo(p.x - f.nx * 11 * S, p.y - f.ny * 11 * S); ctx.lineTo(p.x + f.nx * 11 * S, p.y + f.ny * 11 * S); ctx.stroke();
}

function stringPath(s, f, A, tt) {
  const N = 56, path = new Array(N + 1);
  let norm = 0; const c = [];
  for (let n = 1; n <= 4; n++) { c[n] = Math.sin(n * Math.PI * s.p) / (n * n); norm += c[n] * Math.sin(n * Math.PI * s.p); }
  norm = Math.max(0.3, norm);
  const ph = tt - s.t0;
  for (let i = 0; i <= N; i++) {
    const u = i / N; let d = 0;
    for (let n = 1; n <= 4; n++) d += c[n] * Math.sin(n * Math.PI * u) * Math.cos(2 * Math.PI * s.fv * n * ph);
    d *= A / norm;
    path[i] = { x: s.a.x + f.ux * f.L * u + f.nx * d, y: s.a.y + f.uy * f.L * u + f.ny * d };
  }
  return path;
}
function strokePath(path) { ctx.beginPath(); ctx.moveTo(path[0].x, path[0].y); for (let i = 1; i < path.length; i++) ctx.lineTo(path[i].x, path[i].y); ctx.stroke(); }

function amplitude(s, t) { return s.amp * Math.exp(-(t - s.t0) / s.tau); }
const lifeOf = (s, nowMs) => (s.dying ? clamp(1 - (nowMs - s.dying) / 350, 0, 1) : clamp((nowMs - s.born) / 160, 0, 1));

// a faint dark edge under each string keeps it readable on white walls and windows
function drawStringShadow(s, nowMs) {
  const life = lifeOf(s, nowMs); if (life <= 0) return;
  ctx.lineCap = 'round';
  for (const [w, a] of [[16, 0.07], [8, 0.13]]) {
    ctx.strokeStyle = `rgba(10,6,20,${a * life})`; ctx.lineWidth = w * S;
    ctx.beginPath(); ctx.moveTo(s.a.x, s.a.y); ctx.lineTo(s.b.x, s.b.y); ctx.stroke();
  }
}

function drawString(s, nowMs) {
  const t = nowMs / 1000, f = frameOf(s), life = lifeOf(s, nowMs);
  if (life <= 0) return;
  const A = amplitude(s, t), e = clamp(A / (40 * S), 0, 1), hue = s.hue;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const still = A < 0.5 * S;
  const path = still ? [s.a, s.b] : stringPath(s, f, A, t);
  if (!still) {
    // thin trailing copies of the last few moments
    for (let k = 5; k >= 1; k--) {
      ctx.strokeStyle = `hsla(${hue},100%,86%,${(0.5 - 0.08 * k) * life})`; ctx.lineWidth = 1.5 * S;
      strokePath(stringPath(s, f, A * (1 + 0.1 * k), t - k * 0.012));
    }
  }
  ctx.strokeStyle = `hsla(${hue},100%,68%,${(0.16 + 0.16 * e) * life})`; ctx.lineWidth = (13 + 15 * e) * S; strokePath(path);
  ctx.strokeStyle = `hsla(${hue},100%,72%,${(0.5 + 0.2 * e) * life})`; ctx.lineWidth = (6.5 + 3 * e) * S; strokePath(path);
  ctx.strokeStyle = `hsla(${hue},100%,96%,${life})`; ctx.lineWidth = (3 + 1 * e) * S; strokePath(path);
  drawEnd(s.a, f, hue, 0.95 * life);
  drawEnd(s.b, f, hue, 0.95 * life);
}

function drawNoteLabel(s, nowMs) {
  const a = s.dying ? 0 : s.drag ? 1 : clamp(1.4 - (nowMs - s.labelT) / 700, 0, 1);
  if (a <= 0 || s.tooShort) return;
  const f = frameOf(s), c = mid(s.a, s.b), off = 34 * S + amplitude(s, nowMs / 1000) * 0.8;
  const y = c.y + f.ny * off, x = c.x + f.nx * off;
  ctx.font = `800 ${27 * S}px ui-monospace, Menlo, monospace`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  ctx.strokeStyle = `rgba(0,0,0,${0.55 * a})`; ctx.lineWidth = 5 * S; ctx.strokeText(noteName(s.midi), x, y);
  ctx.fillStyle = `rgba(255,255,255,${a})`; ctx.fillText(noteName(s.midi), x, y);
}

function roundRect(x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }

function drawParticles(dt) {
  ctx.lineCap = 'round';
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt; if (p.life <= 0) { particles.splice(i, 1); continue; }
    const drag = Math.max(0, 1 - 2.4 * dt);
    p.vx *= drag; p.vy = p.vy * drag + 420 * S * dt;
    p.x += p.vx * dt; p.y += p.vy * dt;
    const a = clamp(p.life / p.max, 0, 1);
    ctx.strokeStyle = p.white ? `hsla(${p.hue},100%,94%,${a})` : `hsla(${p.hue},100%,70%,${a})`;
    ctx.lineWidth = 2.2 * S;
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 0.02, p.y - p.vy * 0.02); ctx.stroke();
  }
  for (let i = flashes.length - 1; i >= 0; i--) {
    const fl = flashes[i]; fl.life -= dt; if (fl.life <= 0) { flashes.splice(i, 1); continue; }
    const a = fl.life / fl.max;
    if (fl.full) { ctx.fillStyle = `rgba(255,255,255,${0.12 * a})`; ctx.fillRect(0, 0, W, H); continue; }
    const g = ctx.createRadialGradient(fl.x, fl.y, 0, fl.x, fl.y, fl.r);
    g.addColorStop(0, `hsla(${fl.hue},100%,96%,${0.9 * a})`);
    g.addColorStop(0.25, `hsla(${fl.hue},100%,70%,${0.35 * a})`);
    g.addColorStop(1, `hsla(${fl.hue},100%,60%,0)`);
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(fl.x, fl.y, fl.r, 0, Math.PI * 2); ctx.fill();
  }
}

function drawHands() {
  ctx.globalCompositeOperation = CFG.skin === 1 ? 'lighter' : 'source-over';
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const nowMs = performance.now();
  for (const h of hands) {
    if (nowMs - h.lastSeen > 90) continue;   // briefly lost: keep its state, don't draw a frozen skeleton
    const p = h.pts;
    if (CFG.skin === 0) {
      ctx.strokeStyle = 'rgb(255,42,30)'; ctx.lineWidth = 3 * S;
      ctx.beginPath(); for (const [i, j] of CONN) { ctx.moveTo(p[i].x, p[i].y); ctx.lineTo(p[j].x, p[j].y); } ctx.stroke();
      ctx.fillStyle = 'rgb(132,255,72)';
      for (const q of p) { ctx.beginPath(); ctx.arc(q.x, q.y, 6 * S, 0, Math.PI * 2); ctx.fill(); }
    } else if (CFG.skin === 1) {
      ctx.strokeStyle = 'rgba(120,230,255,0.28)'; ctx.lineWidth = 9 * S;
      ctx.beginPath(); for (const [i, j] of CONN) { ctx.moveTo(p[i].x, p[i].y); ctx.lineTo(p[j].x, p[j].y); } ctx.stroke();
      ctx.strokeStyle = 'rgba(230,250,255,0.9)'; ctx.lineWidth = 2 * S;
      ctx.beginPath(); for (const [i, j] of CONN) { ctx.moveTo(p[i].x, p[i].y); ctx.lineTo(p[j].x, p[j].y); } ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      for (const q of p) { ctx.beginPath(); ctx.arc(q.x, q.y, 3 * S, 0, Math.PI * 2); ctx.fill(); }
    }
    ctx.globalCompositeOperation = 'source-over';
    if (CFG.skin !== 0) {
    const ring = h.pinch ? 'rgb(255,155,45)' : 'rgba(255,255,255,0.95)';
    ctx.strokeStyle = ring; ctx.lineWidth = 2.6 * S;
    for (const i of [4, 8]) { ctx.beginPath(); ctx.arc(p[i].x, p[i].y, (h.pinch ? 9 : 8) * S, 0, Math.PI * 2); ctx.stroke(); }
    }
    if (h.pinch && h.mode === 'create') {
      const g = ctx.createRadialGradient(h.pinchPt.x, h.pinchPt.y, 0, h.pinchPt.x, h.pinchPt.y, 26 * S);
      g.addColorStop(0, 'rgba(255,220,170,0.9)'); g.addColorStop(1, 'rgba(255,160,60,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(h.pinchPt.x, h.pinchPt.y, 26 * S, 0, Math.PI * 2); ctx.fill();
    }
    if (CFG.skin === 1) ctx.globalCompositeOperation = 'lighter';
  }
  ctx.globalCompositeOperation = 'source-over';
}

// the "live tracking" panel is part of the picture, so it ends up in recordings too
function drawPanel() {
  const left = Math.max(0, crop.ox), right = Math.min(W, crop.ox + crop.dw), bottom = Math.min(H, crop.oy + crop.dh);
  const landscape = W > H, k = landscape ? 1 : LAYOUTS[CFG.layout].stacked ? 0.62 : 0.95;
  const w = 600 * k, line = 24 * k, h = 78 * k + line * 10, x = right - w - (landscape ? 24 : 0);
  const y = bottom - h - (landscape ? 24 : LAYOUTS[CFG.layout].stacked ? 0 : 330);
  const font = (px, weight = 500) => { ctx.font = `${weight} ${px * k}px ui-monospace, "SF Mono", Menlo, monospace`; };
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.beginPath(); ctx.rect(Math.max(left, x), y, w, h); ctx.fillStyle = 'rgba(4,5,8,0.88)'; ctx.fill(); ctx.clip();
  ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 2 * k; ctx.strokeRect(x + k, y + k, w - 2 * k, h - 2 * k);
  ctx.beginPath(); ctx.moveTo(x, y + 32 * k); ctx.lineTo(x + w, y + 32 * k); ctx.lineWidth = 1.2 * k; ctx.stroke();
  ctx.textBaseline = 'middle';
  font(18, 600); ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.fillText('live tracking', x + 14 * k, y + 17 * k);
  ctx.textAlign = 'right'; ctx.fillStyle = 'rgb(132,255,110)'; ctx.fillText(`${stats.fps} fps  ${Math.round(stats.ms)} ms`, x + w - 14 * k, y + 17 * k);
  const seen = hands.filter((q) => performance.now() - q.lastSeen < 120).length;
  ctx.textAlign = 'left'; ctx.fillStyle = 'rgb(255,222,110)';
  ctx.fillText(`hands ${seen}   points ${seen * 21}   strings ${liveCount()}   notes ${stats.plucks}`, x + 14 * k, y + 52 * k);
  const colours = { pinch: '120,215,255', good: '150,255,130', warn: '255,170,90', '': '150,152,160' };
  logLines.forEach((l, i) => {
    const a = 0.45 + 0.55 * (i + 1) / logLines.length, ly = y + 82 * k + i * line;
    ctx.fillStyle = l.hue !== null ? `hsla(${l.hue},95%,78%,${a})` : `rgba(${colours[l.kind]},${a})`;
    font(17, l.kind ? 600 : 500);
    ctx.fillText('> ' + l.text, x + 14 * k, ly);
    ctx.fillStyle = `rgba(240,240,245,${l.kind ? a : a * 0.7})`;
    ctx.fillText('→ ' + l.result, x + 348 * k, ly);
  });
  ctx.restore();
}

function drawTitle() {
  const lines = CFG.title.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3);
  let y = crop.oy - 46 - lines.length * 100;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  lines.forEach((text) => {
    let px = 62; ctx.font = `800 ${px}px -apple-system, BlinkMacSystemFont, sans-serif`;
    const tw = ctx.measureText(text).width;
    if (tw > 940) { px *= 940 / tw; ctx.font = `800 ${px}px -apple-system, BlinkMacSystemFont, sans-serif`; }
    const w = ctx.measureText(text).width + 46;
    ctx.fillStyle = '#fff'; roundRect(W / 2 - w / 2, y, w, 90, 16); ctx.fill();
    ctx.fillStyle = '#000'; ctx.fillText(text, W / 2, y + 47);
    y += 102;
  });
}

const glow = document.createElement('canvas'), glowCtx = glow.getContext('2d');
const bloom = document.createElement('canvas'), bloomCtx = bloom.getContext('2d');
let lastFrame = performance.now();
function render(nowMs) {
  const dt = clamp((nowMs - lastFrame) / 1000, 0, 0.05); lastFrame = nowMs;
  ctx = screenCtx;
  drawBackground(nowMs);
  const { stacked } = LAYOUTS[CFG.layout];
  ctx.save();
  if (stacked) { ctx.beginPath(); ctx.rect(crop.ox, crop.oy, crop.dw, crop.dh); ctx.clip(); }
  for (let i = strings.length - 1; i >= 0; i--) if (strings[i].dying && nowMs - strings[i].dying > 360) strings.splice(i, 1);
  drawHands();
  for (const s of strings) drawStringShadow(s, nowMs);

  // strings, sparks and flashes go on their own layer, which is added to the picture with a soft bloom
  if (strings.length || particles.length || flashes.length) {
    ctx = glowCtx;
    ctx.globalCompositeOperation = 'source-over'; ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    for (const s of strings) drawString(s, nowMs);
    drawParticles(dt);
    ctx = screenCtx;
    bloomCtx.globalCompositeOperation = 'copy'; bloomCtx.filter = `blur(${3 * S}px)`;
    bloomCtx.drawImage(glow, 0, 0, bloom.width, bloom.height);
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(glow, 0, 0);
    ctx.imageSmoothingQuality = 'high'; ctx.globalAlpha = 0.75; ctx.drawImage(bloom, 0, 0, W, H); ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  if (CFG.noteLabels) for (const s of strings) drawNoteLabel(s, nowMs);
  ctx.restore();
  if (CFG.log) drawPanel();
  if (LAYOUTS[CFG.layout].title) drawTitle();
}

// ---------------------------------------------------------------- layout / camera / model
function setLayout() {
  const L = LAYOUTS[CFG.layout];
  W = L.w; H = L.h;
  canvas.width = glow.width = W; canvas.height = glow.height = H;
  bloom.width = W / 6; bloom.height = H / 6;
  computeCrop(); buildVignette(); fit();
  strings.length = 0; particles.length = 0; hands = [];
}
function computeCrop() {
  const vw = SIM ? 1920 : (video.videoWidth || 1280), vh = SIM ? 1080 : (video.videoHeight || 720);
  // stacked = whole camera frame fitted to width; otherwise fill the canvas (cover crop)
  const s = LAYOUTS[CFG.layout].stacked ? Math.min(W / vw, H / vh) : Math.max(W / vw, H / vh);
  crop = { s, dw: vw * s, dh: vh * s, ox: (W - vw * s) / 2, oy: (H - vh * s) / 2 };
  G = crop.dw / 1920;
  S = clamp(G, 0.8, 1.25);
}
function fit() {
  const ar = W / H; let w = innerWidth, h = innerHeight;
  if (w / h > ar) w = h * ar; else h = w / ar;
  canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
}
addEventListener('resize', fit);

let cams = [], camIdx = 0, stream = null;
const isVirtual = (label) => /obs|virtual|snap camera|ndi/i.test(label || '');
async function openStream(deviceId) {
  const v = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } };
  if (deviceId) v.deviceId = { exact: deviceId };
  return navigator.mediaDevices.getUserMedia({ video: v, audio: false });
}
async function startCamera(deviceId = store.get('camera', null)) {
  if (!navigator.mediaDevices) throw Object.assign(new Error('no camera API'), { name: 'InsecureError' });
  if (stream) stream.getTracks().forEach((t) => t.stop());
  try { stream = await openStream(deviceId); }
  catch (e) { if (!deviceId || e.name === 'NotAllowedError') throw e; store.set('camera', null); stream = await openStream(null); deviceId = null; }
  cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  // a virtual camera (OBS etc.) as the system default only gives a black picture, so prefer a real one
  if (!deviceId && isVirtual(stream.getVideoTracks()[0].label)) {
    const real = cams.find((c) => !isVirtual(c.label));
    if (real) { stream.getTracks().forEach((t) => t.stop()); stream = await openStream(real.deviceId); }
  }
  video.srcObject = stream;
  await video.play();
  if (!video.videoWidth) await new Promise((r) => video.addEventListener('loadedmetadata', r, { once: true }));
  computeCrop();
  hands = []; lastVT = -1; pictureAt = performance.now();
  const cur = stream.getVideoTracks()[0], set = cur.getSettings();
  cur.addEventListener('ended', () => toast('The camera was disconnected. Press P or pick a camera to reconnect.', 6000));
  camIdx = Math.max(0, cams.findIndex((c) => c.deviceId === set.deviceId));
  fillCameraMenu();
  return `${cur.label || 'Camera'} · ${set.width}×${set.height} at ${Math.round(set.frameRate || 30)} fps`;
}
async function useCamera(i) {
  camIdx = i;
  try { toast(await startCamera(cams[i].deviceId), 3000); store.set('camera', cams[i].deviceId); }
  catch (err) { toast(explain(err), 6000); }
}

// Two trackers, one for each side of the picture. MediaPipe shrinks whatever it is given to a small
// square before it looks for hands; giving it a square half instead of the wide frame makes each hand
// about 1.8x bigger to it, and the second hand is found far more often.
let trackers = [], splitView = true, trackErrors = 0, fileset = null, modelPath = MODEL_REMOTE, busyFrames = 0;
// MediaPipe stops working for good if a timestamp ever goes backwards
let clock = 0;
const tick = () => (clock = Math.max(clock + 1, performance.now()));
const newTracker = (delegate) => HandLandmarker.createFromOptions(fileset, {
  baseOptions: { modelAssetPath: modelPath, delegate }, runningMode: 'VIDEO', numHands: 2,
  minHandDetectionConfidence: 0.3, minHandPresenceConfidence: 0.4, minTrackingConfidence: 0.4 });
async function makeTrackers(delegate) {
  const made = [];
  for (let i = 0; i < 2; i++) {
    const c = document.createElement('canvas');
    made.push({ c, g: c.getContext('2d'), lm: await newTracker(delegate) });
  }
  // the first run compiles the model and takes a moment; do it now, not during the first pinch
  for (const t of made) { t.c.width = t.c.height = 256; t.lm.detectForVideo(t.c, tick()); }
  trackers = made;
}
async function loadModel(status) {
  fileset = await FilesetResolver.forVisionTasks(new URL('./lib/wasm', location.href).href.replace(/\/$/, ''));
  try { const r = await fetch(MODEL_LOCAL, { method: 'HEAD' }); if (r.ok) modelPath = MODEL_LOCAL; } catch (e) { /* use remote */ }
  status('Loading hand tracking…');
  try { await makeTrackers('GPU'); }
  catch (e) { console.warn('GPU tracking failed, using the CPU', e); splitView = false; await makeTrackers('CPU'); }
}

const palm = (h) => dist(h[0], h[9]) + dist(h[5], h[17]);
function detectHands() {
  const vw = video.videoWidth, vh = video.videoHeight, found = [], t0 = performance.now(), stamp = tick();
  const side = splitView && vw > vh * 1.15 ? vh : vw;
  const tiles = side === vw ? [0] : [0, vw - side];
  tiles.forEach((x, i) => {
    const t = trackers[i];
    if (t.c.width !== side || t.c.height !== vh) { t.c.width = side; t.c.height = vh; }
    t.g.drawImage(video, -x, 0);
    for (const hand of t.lm.detectForVideo(t.c, stamp).landmarks || []) {
      const pts = hand.map((q) => ({ x: x + q.x * side, y: q.y * vh }));
      const cx = (pts[0].x + pts[9].x) / 2 - x;
      found.push({ pts, room: tiles.length < 2 ? 0 : i === 0 ? side - cx : cx });   // distance from the cut edge
    }
  });
  // where the halves overlap both can see the same hand: keep the view that is further from the cut
  found.sort((p, q) => q.room - p.room);
  const keep = [];
  for (const f of found) {
    const near = keep.some((k) => [0, 5, 9, 17].reduce((sum, i) => sum + dist(f.pts[i], k.pts[i]), 0) / 4 < palm(f.pts) * 0.45);
    if (!near) keep.push(f);
  }
  const ms = performance.now() - t0;
  stats.ms += (ms - stats.ms) * 0.1;
  // slow computer: fall back to one view of the whole picture
  busyFrames = stats.ms > 45 ? busyFrames + 1 : 0;
  if (splitView && busyFrames > 80) { splitView = false; busyFrames = 0; stats.ms = 0; }
  return keep.slice(0, 4).map((k) => k.pts.map((q) => toCanvas({ x: q.x / vw, y: q.y / vh })));
}

// ---------------------------------------------------------------- recording
let rec = null, recChunks = [], recStart = 0, recTimer = 0, counting = false;
function pickMime() {
  const types = ['video/mp4;codecs=avc1.640033,mp4a.40.2', 'video/mp4;codecs=avc1.4d0033,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
}
async function toggleRecord() {
  if (counting) return;
  if (rec) { rec.stop(); return; }
  sound.init();
  counting = true;
  const c = $('#count'); c.style.display = 'flex';
  for (const n of ['3', '2', '1']) { c.textContent = n; await new Promise((r) => setTimeout(r, 800)); }
  c.style.display = 'none'; counting = false;
  const vs = canvas.captureStream(60);
  const tracks = [...vs.getVideoTracks(), ...sound.recDest.stream.getAudioTracks()];
  const mime = pickMime();
  recChunks = [];
  try { rec = new MediaRecorder(new MediaStream(tracks), { mimeType: mime || undefined, videoBitsPerSecond: 24_000_000, audioBitsPerSecond: 256_000 }); }
  catch (e) { toast('Recording not supported in this browser — use Chrome'); rec = null; return; }
  rec.ondataavailable = (e) => e.data.size && recChunks.push(e.data);
  rec.onstop = () => {
    const type = rec.mimeType || mime || 'video/webm';
    const ext = type.includes('mp4') ? 'mp4' : 'webm';
    const blob = new Blob(recChunks, { type });
    const a = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    a.href = URL.createObjectURL(blob); a.download = `air-guitar-${LAYOUTS[CFG.layout].tag}-${stamp}.${ext}`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    toast(`Saved ${a.download}${ext === 'webm' ? ' (WebM — convert to MP4 for Instagram)' : ''}`, 4000);
    rec = null; clearInterval(recTimer); $('#rec').style.display = 'none';
  };
  rec.start(500);
  recStart = performance.now();
  $('#rec').style.display = 'flex';
  recTimer = setInterval(() => {
    const s = Math.floor((performance.now() - recStart) / 1000);
    $('#recTime').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }, 250);
}

// ---------------------------------------------------------------- UI
let toastT = 0;
function toast(msg, ms = 1800) {
  const t = $('#toast'); t.textContent = msg; t.style.opacity = 1;
  clearTimeout(toastT); toastT = setTimeout(() => (t.style.opacity = 0), ms);
}
function updateHud() {
  $('#hudInfo').textContent = ` · ${PRESETS[sound.preset]} · ${SCALES[scaleIdx].name} · ${LAYOUT_SHORT[CFG.layout]}`;
  $('#hud').style.opacity = CFG.hud ? '' : 0;
  $('#bar').classList.toggle('off', !CFG.hud);
  if (!CFG.hud) $('#help').style.display = 'none';
}
function fillCameraMenu() {
  const m = $('#cam'); m.replaceChildren(...cams.map((c, i) => new Option(c.label || `Camera ${i + 1}`, i)));
  m.value = camIdx; m.style.display = cams.length > 1 ? '' : 'none';
}
$('#cam').addEventListener('change', (e) => { useCamera(+e.target.value); e.target.blur(); });

// one short tip at a time, depending on what the camera sees right now (never recorded)
let pictureAt = 0, lumaT = 0, dark = false, tipText = '';
const probe = document.createElement('canvas'); probe.width = 16; probe.height = 9;
const probeCtx = probe.getContext('2d', { willReadFrequently: true });
function coach(nowMs) {
  let tip = '';
  const seen = hands.filter((h) => nowMs - h.lastSeen < 250), pinching = seen.filter((h) => h.pinch).length;
  if (started && !SIM) {
    if (nowMs - lumaT > 700 && video.readyState >= 2) {
      lumaT = nowMs; probeCtx.drawImage(video, 0, 0, 16, 9);
      const d = probeCtx.getImageData(0, 0, 16, 9).data; let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
      dark = sum / (d.length / 4 * 3) < 7;
    }
    if (nowMs - pictureAt > 3000) tip = 'The camera stopped sending pictures. Close other apps that use it, or press P for the next camera';
    else if (dark) tip = 'The camera picture is black. Uncover the lens, or press P for the next camera';
  }
  if (started && !tip && stats.plucks < 3) {
    if (liveCount() && !strings.some((s) => s.drag)) tip = 'Now flick a fingertip through the string to play it';
    else if (strings.some((s) => s.drag)) tip = 'Pull your hands apart, then open your fingers to let go';
    else if (!seen.length) tip = 'Hold both hands up so the camera can see them';
    else if (seen.length === 1) tip = pinching ? 'Good. Now pinch with your other hand too' : 'Bring your other hand into the picture';
    else tip = 'Touch thumb and index finger together on both hands';
  }
  if (!CFG.hud) tip = '';
  if (tip !== tipText) { tipText = tip; const el = $('#hint'); if (tip) el.textContent = tip; el.style.opacity = tip ? 1 : 0; }
}

const actions = {
  record: toggleRecord,
  layout() { if (rec) return toast('Stop recording first'); CFG.layout = (CFG.layout + 1) % LAYOUTS.length; store.set('layout', CFG.layout); setLayout(); toast(LAYOUTS[CFG.layout].name); },
  sound() { sound.preset = (sound.preset + 1) % PRESETS.length; sound.warm(); toast('Sound: ' + PRESETS[sound.preset]); },
  scale() { scaleIdx = (scaleIdx + 1) % SCALES.length; strings.forEach((s) => { s.midi = null; s.retune(); }); sound.warm(); toast('Scale: ' + SCALES[scaleIdx].name); },
  hands() { CFG.skin = (CFG.skin + 1) % SKINS.length; toast(SKINS[CFG.skin]); },
  dim() { CFG.dimIdx = (CFG.dimIdx + 1) % DIMS.length; toast(`Background dim ${Math.round(DIMS[CFG.dimIdx] * 100)}%`); },
  notes() { CFG.noteLabels = !CFG.noteLabels; toast(CFG.noteLabels ? 'Note names on' : 'Note names off'); },
  panel() { CFG.log = !CFG.log; toast(CFG.log ? 'Tracking panel on' : 'Tracking panel off'); },
  undo: undoString,
  snap: snapAll,
  mirror() { CFG.mirror = !CFG.mirror; strings.length = 0; hands = []; toast(CFG.mirror ? 'Mirrored' : 'Not mirrored'); },
  full() { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen(); },
  hud() { CFG.hud = !CFG.hud; },
  help() { const hp = $('#help'); hp.style.display = hp.style.display === 'block' ? 'none' : 'block'; },
  camera() { if (SIM) return; if (cams.length < 2) return toast('Only one camera found'); useCamera((camIdx + 1) % cams.length); },
  title() {
    if (!LAYOUTS[CFG.layout].title) return toast('Titles show in the Reel layout. Press V to get there.', 2600);
    $('#titleText').value = CFG.title; $('#titleBox').style.display = 'flex'; $('#titleText').focus(); $('#titleText').select();
  },
};
const KEYS = { ' ': 'record', r: 'record', v: 'layout', s: 'sound', k: 'scale', h: 'hands', b: 'dim', n: 'notes', l: 'panel', z: 'undo', c: 'snap',
  backspace: 'snap', m: 'mirror', f: 'full', u: 'hud', '?': 'help', '/': 'help', p: 'camera', t: 'title' };
function closeTitle(save) {
  if (save) { CFG.title = $('#titleText').value; store.set('title', CFG.title); }
  $('#titleBox').style.display = 'none'; $('#titleText').blur();
}
$('#titleOk').addEventListener('click', () => closeTitle(true));
$('#titleText').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Escape') closeTitle(false);
  else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); closeTitle(true); }
});
addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || !started) return;
  const act = KEYS[e.key.toLowerCase()];
  if (!act) return;
  e.preventDefault(); actions[act](); updateHud();
});
document.querySelectorAll('#bar [data-act]').forEach((b) => b.addEventListener('click', () => { actions[b.dataset.act](); b.blur(); updateHud(); }));
let idleT = 0;
function wakeBar() {
  document.body.classList.remove('idle'); clearTimeout(idleT);
  idleT = setTimeout(() => started && document.body.classList.add('idle'), 3500);
}
addEventListener('mousemove', wakeBar);

// ---------------------------------------------------------------- simulated hands (demo + testing)
const HAND_OPEN = [[0, 0], [-.35, .25], [-.6, .5], [-.75, .75], [-.85, .95], [-.25, 1], [-.3, 1.4], [-.32, 1.65], [-.33, 1.85],
  [0, 1.05], [0, 1.5], [0, 1.78], [0, 2], [.22, 1], [.25, 1.4], [.27, 1.65], [.28, 1.85], [.42, .88], [.5, 1.2], [.55, 1.4], [.58, 1.58]];
const HAND_PINCH = HAND_OPEN.map((p) => [...p]);
Object.assign(HAND_PINCH, { 3: [-.68, .85], 4: [-.56, 1.22], 6: [-.36, 1.38], 7: [-.47, 1.4], 8: [-.56, 1.27] });
const HAND_FIST = HAND_OPEN.map((p) => [...p]);
Object.assign(HAND_FIST, { 3: [-.4, .7], 4: [-.15, .85], 6: [-.25, 1.25], 7: [-.22, .95], 8: [-.2, .78], 10: [0, 1.3], 11: [0, 1.0], 12: [0, .82],
  14: [.22, 1.25], 15: [.22, .97], 16: [.2, .78], 18: [.42, 1.1], 19: [.4, .9], 20: [.38, .75] });
function synth(pose, cx, cy, side, size = 130) {
  // (cx, cy) = pinch-ish point (index tip area); side = +1 right, -1 left (in screen)
  const base = pose === 'pinch' ? HAND_PINCH : pose === 'fist' ? HAND_FIST : HAND_OPEN;
  const ref = base[8];
  return base.map(([x, y]) => ({ x: cx + (x - ref[0]) * side * size, y: cy - (y - ref[1]) * size }));
}
const lerp = (a, b, t) => a + (b - a) * clamp(t, 0, 1);
function simScript(t) {
  // 16 s loop, coordinates in a 1920x1080 camera frame
  const T = t % 16, sx = 1, sy = 1, out = [];
  const H2 = (pose, x, y, side) => out.push(synth(pose, x * sx, y * sy, side));
  const build = (t0, a0, b0, a1, b1) => {     // pinch near a0/b0, pull to a1/b1 over 0.9s, release at t0+1.1
    const k = (T - t0) / 0.9;
    const pose = T < t0 + 1.1 ? 'pinch' : 'open';
    H2(pose, lerp(a0[0], a1[0], k), lerp(a0[1], a1[1], k), -1);
    H2(pose, lerp(b0[0], b1[0], k), lerp(b0[1], b1[1], k), 1);
  };
  const swing = (x0, x1, y0, y1, hz, t0) => { const k = 0.5 - 0.5 * Math.cos((T - t0) * hz * Math.PI * 2); return [lerp(x0, x1, k), lerp(y0, y1, k)]; };
  if (T < 0.6) { H2('open', 760, 560, -1); H2('open', 1160, 560, 1); }
  else if (T < 1.7) build(0.6, [880, 460], [1040, 460], [430, 420], [1400, 330]);
  else if (T < 5.6) {   // keep holding the right end, slide it, and flick with the left hand
    const k = 0.5 - 0.5 * Math.cos((T - 2.2) * 1.9), hold = T < 2.2 ? [1400, 330] : [lerp(1400, 800, k), lerp(330, 390, k)];
    H2('open', ...swing(560, 590, 640, 220, 1.4, 1.7), -1); H2('pinch', ...hold, 1);
  }
  else if (T < 5.9) { H2('open', 760, 760, -1); H2('open', 1160, 700, 1); }
  else if (T < 7.1) build(5.9, [850, 640], [1080, 640], [560, 700], [1350, 650]);
  else if (T < 8.6) build(7.1, [700, 860], [900, 860], [380, 920], [1100, 800]);
  else if (T < 10.2) { H2('open', 300, 1000, -1); H2('open', ...swing(1050, 700, 150, 1000, 0.65, 8.6), 1); }
  else if (T < 13.2) { H2('open', ...swing(620, 660, 1000, 200, 0.8, 10.2), -1); H2('open', ...swing(1010, 960, 200, 1000, 0.8, 10.2), 1); }
  else if (T < 14.4) { H2('fist', 760, 560, -1); H2('fist', 1160, 560, 1); }
  else { H2('open', 760, 560, -1); H2('open', 1160, 560, 1); }
  return out;
}

// ---------------------------------------------------------------- main loop
let lastVT = -1, fpsT = performance.now(), fpsN = 0, started = false, trackedAt = 0;
function track(nowMs) {
  if (video.readyState < 2 || video.currentTime === lastVT) return;
  pictureAt = nowMs;
  // on 60 fps cameras a heavy tracker would eat every frame; 30 looks a second is plenty and keeps drawing smooth
  if (stats.ms > 11 && nowMs - trackedAt < 28) return;
  lastVT = video.currentTime; trackedAt = nowMs; fpsN++;
  try { handleHands(detectHands(), nowMs); trackErrors = 0; }
  catch (err) {
    console.error('tracking', err);
    if (++trackErrors === 5) {   // the graphics context was lost: start again on the CPU instead of silently doing nothing
      trackers = []; splitView = false;
      toast('Restarting hand tracking…', 3000);
      makeTrackers('CPU').catch((e) => toast(explain(e), 8000));
    }
  }
}
function loop(nowMs) {
  requestAnimationFrame(loop);
  try {
    if (SIM) { if (started) { handleHands(simScript((nowMs - simStart) / 1000).map((hd) => hd.map((p) => ({ x: crop.ox + p.x / 1920 * crop.dw, y: crop.oy + p.y / 1080 * crop.dh }))), nowMs); fpsN++; } }
    else if (trackers.length) track(nowMs);
    render(nowMs);
    coach(nowMs);
  } catch (err) { console.error(err); }
  if (nowMs - fpsT > 1000) { stats.fps = Math.round(fpsN * 1000 / (nowMs - fpsT)); fpsN = 0; fpsT = nowMs; }
}

function explain(err) {
  const name = err && err.name, msg = (err && err.message) || String(err);
  if (name === 'NotAllowedError' && /system/i.test(msg)) return 'macOS is blocking the camera for this browser. Open System Settings → Privacy & Security → Camera, switch it on for your browser, then quit and reopen the browser.';
  if (name === 'NotAllowedError') return 'The camera is blocked for this page. Click the camera icon in the address bar, choose Allow, then press Start again.';
  if (name === 'NotReadableError') return 'Another app is using the camera. Close Zoom, FaceTime, Photo Booth or OBS, then press Start again.';
  if (name === 'NotFoundError') return 'No camera was found. Plug one in, then press Start again.';
  if (name === 'InsecureError') return 'The browser only allows the camera on http://localhost. Start the app with "Start Air Guitar.command".';
  return `Could not start: ${msg}`;
}

let simStart = 0;
async function boot() {
  const status = (m) => ($('#status').textContent = m);
  $('#go').disabled = true;
  sound.init();
  try {
    if (!SIM) {
      status('Asking for the camera… choose Allow if the browser asks.');
      const info = await startCamera();
      if (!trackers.length) await loadModel(status);
      toast(info, 3000);
    }
    simStart = pictureAt = performance.now();
    started = true; logLines.length = 0;
    $('#start').style.display = 'none';
    sound.warm(); wakeBar();
  } catch (err) {
    console.error(err);
    $('#go').disabled = false;
    status(explain(err));
  }
}

setLayout();
updateHud();
requestAnimationFrame(loop);
$('#go').addEventListener('click', boot);
if (SIM) { $('#go').textContent = 'Start demo'; $('#start p').textContent = 'Demo mode: simulated hands show how it works. Turn your sound on.'; }
window.__app = { strings, get hands() { return hands; }, particles, CFG, sound, stats, logLines, get split() { return splitView; } };
