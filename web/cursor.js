// Cursor propio (solo ratón). El del sistema se oculta con <html data-cursor>, que solo existe mientras el propio está pintado en su sitio:
// si algo falla, o el puntero sale de la ventana, vuelve el del sistema.
"use strict";
const CURSOR_KEY = "sniper.cursor";
const CURSORS = [["ring", "Anillo con punto"], ["halo", "Punto con halo"], ["reticle", "Retícula"], ["magnet", "Imán"], ["system", "Sistema"]];
const cleanCursor = (x) => (CURSORS.some(([id]) => id === x) ? x : "ring");
// Táctil, contraste forzado o movimiento reducido: siempre el del sistema.
const effectiveCursor = (style, { fine, forced, reduced }) => (!fine || forced || reduced ? "system" : cleanCursor(style));

// Aquí manda el del sistema: texto, arrastre, deshabilitados. El gráfico ya dibuja su propia mira. La misma lista está en style.css.
const NATIVE = "input:not([type=checkbox], [type=radio], [type=range]), textarea, :disabled, .grip, #chart";
const OVER = "button, a[href], summary, label, input, canvas[tabindex]";
const DENSE = ".toggles, .journal, #gates, #scoreRows, .context, .cells, .hud";   // muchas cosas pequeñas juntas: se encoge a un punto
const CTA = ".primary";

// Qué forma toma sobre un elemento. Puro, para poder probarlo.
function cursorState(el, style) {
  if (!el?.closest || el.closest(NATIVE)) return { native: true, over: false, small: false, cta: false };
  const cta = style === "magnet" && !!el.closest(CTA), over = !!el.closest(OVER);
  const text = !over && [...(el.childNodes || [])].some((n) => n.nodeType === 3 && n.data.trim());
  return { native: false, over, small: !cta && (text || !!el.closest(DENSE)), cta };
}

function mountCursor(style) {
  const html = document.documentElement, root = document.createElement("div");
  const ring = "<b class='cur-ring'></b>", dot = "<b class='cur-dot'></b>";
  const art = { ring: ["", ring + dot], halo: [ring, dot], reticle: ["", "<b class='cur-ticks'><i></i><i></i><i></i><i></i></b>"], magnet: [ring, dot] }[style];
  root.className = "cur"; root.dataset.style = style; root.setAttribute("aria-hidden", "true");
  root.innerHTML = `<span>${art[0]}</span><span>${art[1]}</span>`;   // el que sigue con retardo · el que va clavado
  document.body.append(root);
  const [trail, lead] = root.children, LAG = { halo: 60, magnet: 45 }[style] || 0;
  const stop = new AbortController();
  let x = 0, y = 0, tx = 0, ty = 0, frame = 0, then = 0, shown = false, seen = null, native = true, center = null, picking = false;
  const at = (el, a, b) => { el.style.transform = `translate3d(${a.toFixed(1)}px,${b.toFixed(1)}px,0)`; };
  const rest = () => { cancelAnimationFrame(frame); frame = 0; shown = false; root.removeAttribute("data-on"); };
  const leave = () => { rest(); seen = null; html.removeAttribute("data-cursor"); };
  const end = () => { stop.abort(); leave(); root.remove(); };
  const safe = (fn) => (e) => { try { fn(e); } catch { end(); } };
  const look = (el) => {   // solo al cambiar de elemento: nada de medir en cada movimiento
    if (el === seen) return;
    seen = el;
    const s = cursorState(el, style);
    native = s.native;
    center = null;
    if (s.cta) { const r = el.closest(CTA).getBoundingClientRect(); center = [r.left + r.width / 2, r.top + r.height / 2]; }
    for (const k of ["over", "small", "cta"]) root.toggleAttribute("data-" + k, s[k]);
  };
  const tick = safe((now) => {
    frame = 0;
    const gx = center ? x + (center[0] - x) * 0.4 : x, gy = center ? y + (center[1] - y) * 0.4 : y;
    const k = shown && LAG ? 1 - Math.exp(-Math.min(50, Math.max(0, now - then)) / LAG) : 1;
    then = now;
    tx += (gx - tx) * k; ty += (gy - ty) * k;
    const near = Math.abs(gx - tx) + Math.abs(gy - ty) < 0.3;
    if (near) { tx = gx; ty = gy; }
    at(lead, x, y); at(trail, tx, ty);
    if (!shown) { shown = true; root.toggleAttribute("data-on", true); html.toggleAttribute("data-cursor", true); }
    if (!near) frame = requestAnimationFrame(tick);
  });
  const move = (e) => {
    if (e.pointerType !== "mouse" || html.hasAttribute("data-dragging")) return leave();
    if (!e.buttons) picking = false;
    if (picking) return leave();   // seleccionando texto
    x = e.clientX; y = e.clientY;
    look(e.target);
    if (native) return rest();
    if (!frame) { then = performance.now(); frame = requestAnimationFrame(tick); }
  };
  const press = (e) => {
    const down = e.type === "pointerdown" && e.pointerType === "mouse";
    if (down) { picking = false; move(e); picking = !root.hasAttribute("data-over") && !native && e.button === 0; } else picking = false;
    root.toggleAttribute("data-down", down);
  };
  const on = { capture: true, passive: true, signal: stop.signal };
  for (const [type, fn] of [["pointermove", move], ["pointerover", move], ["pointerdown", press], ["pointerup", press], ["pointercancel", leave],
    ["pointerout", (e) => { if (!e.relatedTarget) leave(); }], ["dragstart", leave], ["visibilitychange", leave]]) document.addEventListener(type, safe(fn), on);
  addEventListener("blur", (e) => { if (e.target === window) leave(); }, on);
  return end;
}

// Aplica el estilo guardado y lo revisa si cambia el equipo (p. ej. al conectar un ratón).
let setCursor = () => {};
if (typeof document !== "undefined") {
  const env = { fine: matchMedia("(hover: hover) and (pointer: fine)"), forced: matchMedia("(forced-colors: active)"), reduced: matchMedia("(prefers-reduced-motion: reduce)") };
  let style = "ring", end = null;
  const apply = () => {
    end?.(); end = null;
    const now = effectiveCursor(style, Object.fromEntries(Object.entries(env).map(([k, q]) => [k, q.matches])));
    if (now !== "system") end = mountCursor(now);
  };
  try { style = cleanCursor(JSON.parse(localStorage.getItem(CURSOR_KEY))); } catch { /* valor dañado: el de siempre */ }
  setCursor = (next) => { style = cleanCursor(next); try { localStorage.setItem(CURSOR_KEY, JSON.stringify(style)); } catch { /* sin almacenamiento */ } apply(); };
  for (const q of Object.values(env)) q.addEventListener("change", apply);
  apply();
  setCursor.now = () => style;
}
if (typeof module !== "undefined") module.exports = { CURSORS, cleanCursor, effectiveCursor, cursorState, NATIVE };
