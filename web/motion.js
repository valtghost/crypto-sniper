// Movimiento: entradas, listas que no se repintan y fundidos. Solo opacity, transform y translate.
"use strict";
const MOVE = { duration: 200, easing: "cubic-bezier(.22, 1, .36, 1)" };   // igual que --dur y --ease (style.css)
const STAGGER = 28, MAX_STAGGER = 10;   // ms entre elementos de una lista y cuántos se escalonan
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ---------- entradas ---------- */
// Aparece subiendo 6 px, en cascada. Al terminar no deja nada puesto (la fila puede atenuarse después).
function enter(els) {
  if (calm() || document.hidden) return;
  [...els].forEach((el, i) => el.animate([{ opacity: 0, transform: "translate3d(0,6px,0)", offset: 0 }],
    { ...MOVE, delay: Math.min(i, MAX_STAGGER - 1) * STAGGER, fill: "backwards" }));
}

// Pinta una lista por claves: lo que no cambió no se toca y solo entra con animación lo que es nuevo.
// Así un refresco periódico no repite entradas, no quita el foco y no corta una pulsación en curso.
const painted = new WeakMap();
function renderList(box, items) {
  const keys = new Set(items.map((x) => x.key)), old = new Map(), fresh = [], focus = document.activeElement;
  for (const el of [...box.childNodes]) {
    const key = el.dataset?.key;
    if (key != null && keys.has(key)) old.set(key, el); else el.remove();
  }
  items.forEach(({ key, html }, i) => {
    let el = old.get(key);
    if (!el || painted.get(el) !== html) {
      const tpl = document.createElement("template");
      tpl.innerHTML = html.trim();
      const next = tpl.content.firstElementChild;
      if (el) {
        for (const a of next.attributes) if (el.getAttribute(a.name) !== a.value) el.setAttribute(a.name, a.value);
        el.replaceChildren(...next.childNodes);
      } else { el = next; el.dataset.key = key; fresh.push(el); }
      painted.set(el, html);
    }
    if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null);
  });
  if (focus !== document.activeElement && box.contains(focus)) focus.focus({ preventScroll: true });
  enter(fresh);
}

/* ---------- fundido cruzado ---------- */
// Copia inmóvil de lo que se ve: sin ids, sin lo oculto y con el dibujo de los canvas.
function frozen(el) {
  const copy = el.cloneNode(true), from = [el, ...el.querySelectorAll("*")], to = [copy, ...copy.querySelectorAll("*")];
  from.forEach((src, i) => {
    const dst = to[i];
    if (i && getComputedStyle(src).display === "none") return dst.remove();
    dst.removeAttribute("id"); dst.classList.remove("plain", "tech");
    if (src.localName === "canvas" && src.width && src.height) dst.getContext("2d").drawImage(src, 0, 0);
  });
  copy.inert = true; copy.setAttribute("aria-hidden", "true");
  return copy;
}
// El panel viejo se apila sobre el nuevo y los dos se funden. `update` cambia el contenido de `els`.
function crossfade(els, update) {
  els = calm() || document.hidden ? [] : els.filter((el) => el.offsetParent);
  const ghosts = els.map(frozen);
  update();
  const at = els.map((el) => [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight]);
  els.forEach((el, i) => {
    const [x, y, w, h] = at[i];
    ghosts[i].style.cssText = `position:absolute;overflow:hidden;pointer-events:none;margin:0;left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
    el.parentElement.append(ghosts[i]);
    ghosts[i].animate({ opacity: [1, 0] }, { ...MOVE, fill: "forwards" }).finished.finally(() => ghosts[i].remove());
    el.animate({ opacity: [0, 1] }, MOVE);
  });
}

// Barra que se llena con scaleX desde donde estaba.
function fillBar(bar, value) {
  const i = bar.firstElementChild, from = i.style.transform || "scaleX(0)", to = `scaleX(${Math.max(0, Math.min(1, value))})`;
  i.style.transform = to;
  if (!calm() && from !== to) i.animate({ transform: [from, to] }, { ...MOVE, duration: MOVE.duration * 2 });
}

/* ---------- pastilla deslizante ---------- */
// Fotogramas de `from` a `to` ({ left, width }), relativos a `to`. El borde delantero va por delante: se estira a mitad de camino.
function slideFrames(from, to) {
  const at = (left, width) => `translate3d(${(left - to.left).toFixed(2)}px,0,0) scaleX(${(width / to.width).toFixed(4)})`;
  const mix = (a, b, k) => a + (b - a) * k, right = to.left >= from.left;
  const left = mix(from.left, to.left, right ? 0.35 : 0.85), end = mix(from.left + from.width, to.left + to.width, right ? 0.85 : 0.35);
  return [{ transform: at(from.left, from.width) }, { transform: at(left, end - left), offset: 0.4 }, { transform: at(to.left, to.width) }];
}
// Fondo único detrás de los botones de un .seg. Va al botón .on; al cambiar de tamaño se recoloca sin animar.
const pills = new Map();   // .seg -> { pill, box }
function placePill(seg, animate = true) {
  const s = pills.get(seg), on = seg.querySelector("button.on");
  if (!s || !on || !seg.offsetWidth) return;
  const o = seg.getBoundingClientRect(), r = on.getBoundingClientRect();
  const next = { left: r.left - o.left, top: r.top - o.top, width: r.width, height: r.height };
  if (s.box && Object.keys(next).every((k) => Math.abs(next[k] - s.box[k]) < 0.1)) return;
  let from = s.box;
  if (s.pill.getAnimations().length) { const p = s.pill.getBoundingClientRect(); from = { left: p.left - o.left, width: p.width }; }   // a medio camino: sigue desde ahí
  s.pill.getAnimations().forEach((a) => a.cancel());
  s.pill.style.cssText = `left:${next.left}px;top:${next.top}px;width:${next.width}px;height:${next.height}px`;
  s.box = next;
  if (animate && from && !calm()) s.pill.animate(slideFrames(from, next), MOVE);
}
function mountPill(seg) {
  const pill = document.createElement("i");
  pill.className = "seg-pill"; pill.setAttribute("aria-hidden", "true");
  seg.append(pill);
  pills.set(seg, { pill, box: null });
  new ResizeObserver(() => { if (!pill.getAnimations().length) placePill(seg, false); }).observe(seg);
  magnify(seg);
}
// Marca el botón elegido de un control segmentado y lleva la pastilla hasta él.
function pickSeg(seg, chosen) {
  for (const b of seg.querySelectorAll("button")) {
    b.classList.toggle("on", b === chosen);
    b.setAttribute("aria-pressed", b === chosen);
  }
  placePill(seg);
}

/* ---------- lupa tipo dock ---------- */
const mouseOnly = matchMedia("(hover: hover) and (pointer: fine)");
function magnify(bar, max = 0.2, sigma = 40) {
  let items = [], x = 0, frame = 0;
  const apply = () => {
    frame = 0;
    for (const { el, center } of items) el.style.transform = `scale(${(1 + max * Math.exp(-((x - center) ** 2) / (2 * sigma * sigma))).toFixed(3)})`;
  };
  bar.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || !mouseOnly.matches || calm()) return;
    if (!items.length) items = [...bar.querySelectorAll("[data-mag]")].map((el) => {
      const r = el.parentElement.getBoundingClientRect();
      return { el, center: r.left + r.width / 2 };
    });
    x = e.clientX;
    frame ||= requestAnimationFrame(apply);
  }, { passive: true });
  bar.addEventListener("pointerleave", () => {
    cancelAnimationFrame(frame); frame = 0;
    for (const { el } of items) el.style.transform = "";
    items = [];
  });
}

/* ---------- imán ---------- */
// [data-magnet] se acerca al cursor hasta 8 px (a menos de 150) y su contenido hasta 14. --magnet-strength lo atenúa en zonas densas.
// Un solo listener y un cálculo por fotograma; las posiciones se miden solo cuando algo se movió, nunca en cada fotograma.
const magnet = (() => {
  const RADIUS = 150, PULL = 8, INNER = 14, STEP = 32;   // STEP: entre dos destinos, la transición sigue sola en el compositor
  const on = new Set();
  let items = [], dirty = true, paused = false, moved = 0, frame = 0, scrolling = 0, px = null, py = 0;
  const release = (el, instant) => {
    el.style.setProperty("--magnet-t", instant ? "0s" : "var(--dur)");
    el.style.removeProperty("--magnet-xy"); el.style.removeProperty("--magnet-inner-xy");
    on.delete(el);
  };
  const releaseAll = (instant) => { for (const el of [...on]) release(el, instant); };
  const measure = () => {
    dirty = false;
    for (const el of on) if (!el.isConnected) on.delete(el);
    items = document.querySelector("[data-overlay]") ? [] : [...document.querySelectorAll("[data-magnet]")].map((el) => {
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el), k = parseFloat(cs.getPropertyValue("--magnet-strength"));
      const [tx = 0, ty = 0] = cs.translate === "none" ? [] : cs.translate.split(" ").map(parseFloat);   // sin contar lo ya desplazado
      return { el, k: Number.isFinite(k) ? k : 1, l: r.left - tx, t: r.top - ty, r: r.right - tx, b: r.bottom - ty };
    }).filter((it) => it.r > it.l && it.b > -RADIUS && it.t < innerHeight + RADIUS);
    const live = new Set(items.map((it) => it.el));
    for (const el of on) if (!live.has(el)) release(el);
  };
  const tick = (now) => {
    frame = 0;
    if (paused || px == null) return releaseAll(paused);
    if (now - moved < STEP) { frame = requestAnimationFrame(tick); return; }
    moved = now;
    if (dirty) measure();
    for (const { el, k, l, t, r, b } of items) {
      const d = Math.hypot(Math.max(l - px, 0, px - r), Math.max(t - py, 0, py - b));
      if (el.disabled || d >= RADIUS) { if (on.has(el)) release(el); continue; }
      let s = 1 - d / RADIUS; s = s * s * (3 - 2 * s);
      const vx = px - (l + r) / 2, vy = py - (t + b) / 2, len = Math.hypot(vx, vy) || 1;
      const f = (k * s * Math.min(1, len / 40)) / len;   // se atenúa al llegar al centro: no tiembla
      if (!on.has(el)) { el.style.removeProperty("--magnet-t"); on.add(el); }
      el.style.setProperty("--magnet-xy", `${(vx * f * PULL).toFixed(2)}px ${(vy * f * PULL).toFixed(2)}px`);
      el.style.setProperty("--magnet-inner-xy", `${(vx * f * (INNER - PULL)).toFixed(2)}px ${(vy * f * (INNER - PULL)).toFixed(2)}px`);
    }
  };
  const schedule = () => { if (!frame && !scrolling && px != null) frame = requestAnimationFrame(tick); };
  const leave = () => { px = null; releaseAll(); };
  const invalidate = () => { dirty = true; schedule(); };
  addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || !mouseOnly.matches || calm()) { if (px != null) leave(); return; }
    px = e.clientX; py = e.clientY; schedule();
  }, { passive: true });
  addEventListener("scroll", () => {   // al desplazarse vuelven a su sitio; se retoma al parar
    dirty = true;
    if (px == null) return;
    if (!scrolling) { cancelAnimationFrame(frame); frame = 0; releaseAll(); }
    clearTimeout(scrolling);
    scrolling = setTimeout(() => { scrolling = 0; schedule(); }, 120);
  }, { passive: true, capture: true });
  addEventListener("resize", invalidate);
  addEventListener("blur", leave);
  document.addEventListener("pointerout", (e) => { if (!e.relatedTarget) leave(); });
  // Un texto que cambia (el reloj) no cuenta; si mueve algo de sitio, lo ve el ResizeObserver.
  const isEl = (n) => n.nodeType === 1;
  new MutationObserver((list) => { if (list.some((m) => m.type === "attributes" || [...m.addedNodes, ...m.removedNodes].some(isEl))) invalidate(); })
    .observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "disabled", "hidden", "open"] });
  const ro = new ResizeObserver(invalidate);
  document.querySelectorAll("header, header > *, main > *, .side > *, .center > *, .tab > *, .toolbar > *").forEach((el) => ro.observe(el));
  return { pause(yes) { paused = yes; if (yes) releaseAll(true); else invalidate(); } };
})();

/* ---------- detalles con vida ---------- */
// Una animación continua solo corre (data-live) si su elemento está en pantalla, la pestaña se ve y no hay una ventana encima. Máximo 6 a la vez.
const MAX_LIVE = 6;
const stage = (() => {
  const seen = new Map();
  const update = () => {
    const off = document.hidden || !!document.querySelector("[data-overlay]");
    let used = 0;
    for (const [el, on] of seen) {
      if (!el.isConnected) { seen.delete(el); io.unobserve(el); continue; }
      el.toggleAttribute("data-live", !off && on && used++ < MAX_LIVE);
    }
  };
  const io = new IntersectionObserver((list) => { for (const e of list) if (seen.has(e.target)) seen.set(e.target, e.isIntersecting); update(); });
  document.addEventListener("visibilitychange", update);
  new MutationObserver(update).observe(document.body, { childList: true });   // las ventanas son hijas directas de <body>
  return { watch(el) { if (el && !seen.has(el)) { seen.set(el, false); io.observe(el); } } };
})();

/* ---------- pantalla de carga ---------- */
// Sale cuando la página está lista, o si algo falla. Si ni siquiera llega a correr este código, la quita style.css a los 12 s.
let ready = () => {
  ready = () => {};
  const box = document.getElementById("splash");
  if (!box) return;
  enter(document.querySelectorAll("main section, main > details"));
  if (calm() || document.hidden) return box.remove();
  box.lastElementChild.animate([{ opacity: 0, transform: "scale(1.8)" }], { ...MOVE, fill: "forwards" });
  box.animate({ opacity: [1, 0] }, { ...MOVE, fill: "forwards" }).finished.finally(() => box.remove());
};
for (const type of ["error", "unhandledrejection"]) addEventListener(type, () => ready());
