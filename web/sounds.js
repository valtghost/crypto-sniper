// Sonidos de interfaz sintetizados con Web Audio, sin archivos. Un gesto, un sonido: si el mismo clic pide varios, gana el más importante.
"use strict";
const SOUND_KEY = "sniper.sound";   // { on, volume: 0-100 }
const RANK = { tick: 0, tap: 1, check: 2, nav: 3, blip: 4, lock: 5, confirm: 6, alert: 7 };
const GAP = 70;   // ms como mínimo entre dos sonidos
const cleanSound = (x) => ({ on: x?.on !== false, volume: Number.isFinite(x?.volume) ? Math.round(Math.min(100, Math.max(0, x.volume))) : 40 });

// Qué suena al pulsar un elemento, antes de que la página reaccione. data-sound: "nav" · "tick" · "off" · "result" (solo suena el resultado).
function soundOf(el) {
  const x = el?.closest?.("button, summary, a[href], input, label");
  if (!x || x.disabled || x.matches(".hold")) return null;
  const mode = x.closest("[data-sound]")?.getAttribute("data-sound");
  if (mode === "off" || mode === "result") return null;
  if (x.matches("label")) return x.control ? null : "tap";   // el clic de su campo llega después y es el que cuenta
  if (x.matches("input")) return x.type === "checkbox" ? (x.checked ? "check" : "tap") : x.type === "radio" ? "tap" : null;
  if (mode === "nav") return x.getAttribute("aria-pressed") === "true" ? null : "nav";   // ya estaba ahí
  if (mode === "tick") return "tick";
  return x.getAttribute("aria-pressed") === "false" ? "check" : "tap";
}

// Decide si suena y qué. play(kind, volume) hace el ruido.
function createSounds({ prefs, play, now = () => performance.now(), hidden = () => document.hidden, later = (fn) => setTimeout(fn, 0) }) {
  let want = null, last = -Infinity, lastRank = 0, gesture = -Infinity;
  const quiet = () => { const { on, volume } = prefs(); return !on || !volume || hidden(); };
  const flush = () => {
    const kind = want, t = now();
    want = null;
    if (!kind || quiet() || t - last < GAP && RANK[kind] <= lastRank) return;
    last = t; lastRank = RANK[kind];
    play(kind, prefs().volume);
  };
  return {
    gesture() { gesture = now(); },
    // Solo si el usuario acaba de hacer algo (within, ms): lo que cambia solo no suena.
    ask(kind, within = 1000) {
      if (!(kind in RANK) || quiet() || now() - gesture > within) return false;
      if (want) { if (RANK[kind] > RANK[want]) want = kind; return true; }
      want = kind;
      later(flush);
      return true;
    },
  };
}

/* ---------- síntesis ---------- */
function tone(c, out, t, { from, to = from, len, vol, attack = 0.003, type = "sine" }) {
  const osc = c.createOscillator(), g = c.createGain();
  osc.type = type; osc.frequency.setValueAtTime(from, t);
  if (to !== from) osc.frequency.exponentialRampToValueAtTime(to, t + len);
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  osc.connect(g); g.connect(out); osc.start(t); osc.stop(t + len + 0.01);
  return osc;
}
let noise = null;
function click(c, out, t, { from, len, vol }) {
  if (!noise) {
    noise = c.createBuffer(1, Math.round(c.sampleRate * 0.05), c.sampleRate);
    const x = noise.getChannelData(0);
    for (let i = 0; i < x.length; i++) x[i] = Math.random() * 2 - 1;
  }
  const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  src.buffer = noise; f.type = "lowpass"; f.frequency.setValueAtTime(from, t);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  src.connect(f); f.connect(g); g.connect(out); src.start(t); src.stop(t + len + 0.01);
}
// Cada receta devuelve la fuente que termina la última.
const RECIPE = {
  tick: (c, o, t) => { click(c, o, t, { from: 3200, len: 0.008, vol: 0.32 }); return tone(c, o, t, { from: 420, to: 300, len: 0.022, vol: 0.26 }); },
  tap: (c, o, t) => { click(c, o, t, { from: 1800, len: 0.014, vol: 0.45 }); return tone(c, o, t, { from: 240, to: 150, len: 0.05, vol: 0.55 }); },
  check: (c, o, t) => { click(c, o, t, { from: 2200, len: 0.012, vol: 0.4 }); tone(c, o, t, { from: 300, to: 200, len: 0.045, vol: 0.45 }); return tone(c, o, t + 0.018, { from: 587, len: 0.09, vol: 0.22 }); },
  nav: (c, o, t) => { tone(c, o, t, { from: 587.33, to: 554.37, len: 0.12, vol: 0.06, attack: 0.028 }); return tone(c, o, t, { from: 392, to: 370, len: 0.15, vol: 0.2, attack: 0.028 }); },
  // De 64 bits: solo suenan si se activan en Ajustes (eggs.js).
  blip: (c, o, t) => { tone(c, o, t, { from: 660, len: 0.05, vol: 0.12, type: "square" }); return tone(c, o, t + 0.06, { from: 990, len: 0.08, vol: 0.12, type: "square" }); },
  lock: (c, o, t) => { for (const i of [0, 1]) tone(c, o, t + i * 0.09, { from: 880, len: 0.05, vol: 0.12, type: "square" }); return tone(c, o, t + 0.18, { from: 1320, len: 0.16, vol: 0.14, type: "square" }); },
  confirm: (c, o, t) => { tone(c, o, t, { from: 523.25, len: 0.17, vol: 0.38, attack: 0.008 }); return tone(c, o, t + 0.085, { from: 783.99, len: 0.28, vol: 0.32, attack: 0.008 }); },
  alert: (c, o, t) => { tone(c, o, t, { from: 440, len: 0.18, vol: 0.38, attack: 0.012 }); return tone(c, o, t + 0.12, { from: 349.23, len: 0.28, vol: 0.34, attack: 0.012 }); },
};

/* ---------- en la página ---------- */
let sound = () => {}, soundPrefs = cleanSound(null), setSound = () => {};
if (typeof document !== "undefined") {
  try { soundPrefs = cleanSound(JSON.parse(localStorage.getItem(SOUND_KEY))); } catch { /* valor dañado */ }
  let ctx = null, idle = 0;
  const wake = () => {   // se crea y se reanuda dentro de un gesto; a los 20 s sin sonar se suspende
    try {
      ctx ||= new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state !== "running") ctx.resume().catch(() => {});
      clearTimeout(idle);
      idle = setTimeout(() => ctx.suspend().catch(() => {}), 20000);
    } catch { /* sin Web Audio: en silencio */ }
  };
  const ui = createSounds({ prefs: () => soundPrefs, play: async (kind, volume) => {
    wake();
    if (!ctx) return;
    const asked = performance.now();
    if (ctx.state !== "running") await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
    if (ctx.state !== "running" || performance.now() - asked > 300 || document.hidden) return;   // tarde: mejor callar
    const out = ctx.createGain(), t = ctx.currentTime + 0.003;
    out.gain.setValueAtTime(0.5 * (volume / 100) ** 2, t);
    out.connect(ctx.destination);
    RECIPE[kind](ctx, out, t).onended = () => out.disconnect();
  } });
  sound = ui.ask;
  setSound = (next) => { soundPrefs = cleanSound({ ...soundPrefs, ...next }); try { localStorage.setItem(SOUND_KEY, JSON.stringify(soundPrefs)); } catch { /* sin almacenamiento */ } };
  const on = { capture: true, passive: true };
  const mark = (e) => { if (e.isTrusted) ui.gesture(); };
  document.addEventListener("pointerdown", mark, on);
  document.addEventListener("keydown", mark, on);
  document.addEventListener("input", mark, on);
  document.addEventListener("click", (e) => { if (e.isTrusted) { ui.gesture(); sound(soundOf(e.target)); } }, on);
}
if (typeof module !== "undefined") module.exports = { RANK, GAP, cleanSound, soundOf, createSounds };
