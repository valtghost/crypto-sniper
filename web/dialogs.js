// Ventanas propias, avisos con «Deshacer», mantener pulsado para confirmar, polvo al borrar y papelera al arrastrar.
"use strict";
const node = (cls, html = "", tag = "div") => { const el = document.createElement(tag); el.className = cls; el.innerHTML = html; return el; };

/* ---------- ventana ---------- */
// Hoja desde abajo en el móvil, centrada en PC. Se cierra con Escape o pulsando fuera -> null; al aceptar -> fn valor().
// wide: hoja ancha. result: el botón no suena, suena el resultado. `html` es de confianza: lo que venga de datos debe llegar escapado.
function modal({ title, html, ok = "Aceptar", cancel = "Cancelar", value = () => true, result = false, wide = false, ready }) {
  return new Promise((resolve) => {
    const back = document.activeElement;
    const box = node("overlay", `<div class="shade"></div><form class="sheet${wide ? " wide" : ""}" role="dialog" aria-modal="true" aria-labelledby="sheetTitle" novalidate>
      <h3 id="sheetTitle">${title}</h3><div class="sheet-body">${html}</div><p class="sheet-error" role="alert"></p>
      <div class="sheet-foot">${cancel ? `<button type="button" data-close>${cancel}</button>` : ""}<button class="primary" ${result ? 'data-sound="result"' : ""}>${ok}</button></div></form>`);
    box.dataset.overlay = "";
    const sheet = box.querySelector("form"), shade = box.firstElementChild;
    // Todo lo de detrás queda inerte: ni foco ni clics. El cursor y los avisos siguen vivos.
    const behind = [...document.body.children].filter((el) => !el.inert && !el.matches("script, .cur, .toast"));
    behind.forEach((el) => (el.inert = true));
    document.body.append(box);
    const phone = matchMedia("(max-width: 640px)").matches, away = { transform: `translate3d(0,${phone ? "100%" : "6px"},0)`, opacity: phone ? 1 : 0 };
    if (!calm()) { shade.animate({ opacity: [0, 1] }, MOVE); sheet.animate([{ ...away, offset: 0 }], MOVE); }
    let closed = false;
    const close = (answer) => {
      if (closed) return;
      closed = true;
      document.removeEventListener("keydown", key, true);
      box.inert = true; box.style.pointerEvents = "none"; delete box.dataset.overlay;
      behind.forEach((el) => (el.inert = false));
      if (back?.isConnected) back.focus({ preventScroll: true });
      if (calm() || document.hidden) box.remove();
      else {
        shade.animate({ opacity: [1, 0] }, { ...MOVE, fill: "forwards" });
        sheet.animate([away], { ...MOVE, fill: "forwards" }).finished.finally(() => box.remove());
      }
      resolve(answer);
    };
    const key = (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); return close(null); }
      if (e.key !== "Tab") return;
      const all = [...sheet.querySelectorAll("button, input, select, textarea, a[href]")].filter((el) => !el.disabled && el.offsetParent && (el.type !== "radio" || el.checked));
      const edge = e.shiftKey ? all[0] : all[all.length - 1];
      if (document.activeElement === edge || !sheet.contains(document.activeElement)) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0].focus(); }
    };
    document.addEventListener("keydown", key, true);
    box.addEventListener("wheel", (e) => { if (!sheet.contains(e.target)) e.preventDefault(); }, { passive: false });
    shade.onclick = () => close(null);
    const no = sheet.querySelector("[data-close]");
    if (no) no.onclick = () => close(null);
    sheet.onsubmit = (e) => {
      e.preventDefault();
      const bad = [...sheet.querySelectorAll("input")].find((i) => !i.checkValidity());
      sheet.querySelector(".sheet-error").textContent = bad ? bad.dataset.error || bad.validationMessage : "";
      if (bad) return bad.focus();
      close(value(sheet));
    };
    ready?.(sheet, close);
    (sheet.querySelector("[autofocus], input") || sheet.querySelector(".primary")).focus({ preventScroll: true });
  });
}

/* ---------- aviso con acción ---------- */
function toast(text, label, action, ms = 8000) {
  document.querySelector(".toast")?.remove();
  const el = node("toast", "<span role='status'></span><button type='button' data-sound='result'></button>");
  const [msg, btn] = el.children;
  let timer = 0;
  const close = () => {
    clearTimeout(timer);
    if (calm() || document.hidden) return el.remove();
    el.animate([{ opacity: 0, transform: "translate3d(0,6px,0)" }], { ...MOVE, fill: "forwards" }).finished.finally(() => el.remove());
  };
  const arm = () => { clearTimeout(timer); timer = setTimeout(close, ms); };
  btn.textContent = label;
  btn.onclick = () => { btn.disabled = true; close(); action(); };
  el.onpointerenter = el.onfocus = () => clearTimeout(timer);   // mientras se lee o se enfoca, no se va
  el.addEventListener("focusin", () => clearTimeout(timer));
  el.addEventListener("focusout", arm);
  el.onpointerleave = arm;
  document.body.append(el);
  msg.textContent = text;
  enter([el]); arm();
  return btn;
}

/* ---------- mantener pulsado ---------- */
// Botones .hold: 1,5 s con ratón, dedo o teclado (Espacio/Intro). Al completarse lanzan «hold»; un toque corto, «holdtip»; y un clic
// sin pulsación (lector de pantalla), «holdask», para que la página lo confirme de otra forma. El relleno lo mueve style.css.
const HOLD_MS = 1500;
const holdHtml = (label, done) => `<i class="hold-fill"></i><span class="hold-std">${label}</span><span class="hold-done" aria-hidden="true">${done}</span>`;
(() => {
  let btn = null, by = "", timer = 0, began = 0, ended = -1e9, box = null;
  const say = (el, type) => el.dispatchEvent(new CustomEvent(type, { bubbles: true, detail: { byKey: by === "key" } }));
  const cancel = (tip) => {
    if (!btn) return;
    clearTimeout(timer);
    const el = btn;
    btn = null; ended = performance.now();
    delete el.dataset.state;
    if (tip && ended - began < 400) say(el, "holdtip");
  };
  const start = (el, how) => {
    if (btn || el.disabled || el.dataset.state) return;
    btn = el; by = how; began = performance.now(); box = el.getBoundingClientRect();
    el.dataset.state = "holding";
    timer = setTimeout(() => {
      btn = null; ended = performance.now();
      if (!el.isConnected) return;
      el.dataset.state = "wait";
      say(el, "hold");
    }, HOLD_MS);
  };
  const of = (e) => e.target.closest?.(".hold");
  document.addEventListener("pointerdown", (e) => { const el = of(e); if (el && e.isPrimary && !(e.pointerType === "mouse" && e.button)) start(el, "pointer"); });
  document.addEventListener("pointermove", (e) => {   // 12 px de margen: ni el imán ni un temblor lo cancelan
    if (btn && by === "pointer" && (e.clientX < box.left - 12 || e.clientX > box.right + 12 || e.clientY < box.top - 12 || e.clientY > box.bottom + 12)) cancel();
  }, { passive: true });
  document.addEventListener("pointerup", () => { if (by === "pointer") cancel(true); });
  document.addEventListener("pointercancel", () => cancel());
  addEventListener("blur", () => cancel());
  document.addEventListener("scroll", () => { if (by === "pointer") cancel(); }, { passive: true, capture: true });
  document.addEventListener("focusout", () => { if (by === "key") cancel(); });
  document.addEventListener("contextmenu", (e) => { if (of(e)) e.preventDefault(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") return cancel();
    const el = of(e);
    if (!el || (e.key !== " " && e.key !== "Enter")) return;
    e.preventDefault();
    if (!e.repeat) start(el, "key");
  });
  document.addEventListener("keyup", (e) => { if (of(e) && (e.key === " " || e.key === "Enter")) { e.preventDefault(); if (by === "key") cancel(true); } });
  document.addEventListener("click", (e) => { const el = of(e); if (el && !e.detail && !el.dataset.state && performance.now() - ended > 500) say(el, "holdask"); });
})();

/* ---------- polvo ---------- */
// La fila se deshace de izquierda a derecha con sus propios colores. Es solo adorno y va DESPUÉS de borrar. Cada lámina es un canvas pequeño
// que se pinta una vez y luego solo se mueve y se apaga; toda la capa se quita al acabar.
const SHEETS = 20, GRAINS = 2400, SWEEP = 520, DUST_LIFE = 1400;
const feather = (w) => Math.round(Math.min(150, w * 0.45));
function dustOf({ left, top, width, height }, tints, color, rand = Math.random) {
  const cols = SHEETS / 2, w = width / cols, edge = feather(width), total = tints.reduce((n, t) => n + t.w, 0);
  const out = Array.from({ length: SHEETS }, (_, i) => {
    const c = i >> 1, from = Math.max(0, (c - 0.75) * w), far = i % 2;   // de cada dos, una vuela más lejos
    return { left: left + from, top, width: Math.min(width, (c + 1.75) * w) - from, height, from, grains: [],
      x: 14 + far * 34 + rand() * 30, y: -(8 + far * 26 + rand() * 24), turn: -7 + rand() * 14, grow: 1.08 + far * 0.2 + rand() * 0.16,
      delay: (((c + 0.5) * w + edge * 0.3) / (width + edge)) * SWEEP + rand() * 40, time: 560 + far * 90 + rand() * 110 };
  });
  const clamp = (v, hi) => Math.max(0, Math.min(hi, v));
  for (let k = Math.min(GRAINS, Math.round((width * height) / 10)); k > 0; k--) {
    let t = null;
    if (total && rand() < 0.6) { let at = rand() * total; t = tints.find((x) => (at -= x.w) <= 0) || tints[tints.length - 1]; }
    const s = 0.7 + rand() * rand() * 1.5;
    const px = clamp(t ? t.x + rand() * t.w : rand() * width, width - s), py = clamp(t ? t.y + rand() * t.h : rand() * height, height - s);
    const c = clamp(Math.floor(px / w + (rand() + rand() - 1) * 0.75), cols - 1), sheet = out[c * 2 + (rand() < 0.5)];
    sheet.grains.push({ x: clamp(px - sheet.from, sheet.width - s), y: py, s, a: t ? 0.6 + rand() * 0.4 : 0.2 + rand() * 0.3, color: t?.color || color });
  }
  return out.filter((x) => x.grains.length).sort((a, b) => a.delay - b.delay);
}
// Dónde hay algo y de qué color.
function tintsOf(el, r) {
  const range = document.createRange();
  return [...el.querySelectorAll("*")].filter((x) => !x.childElementCount && x.textContent.trim()).slice(0, 24).map((x) => {
    range.selectNodeContents(x);
    const b = range.getBoundingClientRect();
    return { x: b.left - r.left, y: b.top - r.top, w: b.width, h: b.height, color: getComputedStyle(x).color };
  }).filter((t) => t.w > 3 && t.h > 3);
}
function shatter(row, remove) {
  const r = row.getBoundingClientRect(), scrolled = scrollY;
  if (calm() || document.hidden || !r.width || r.bottom < 0 || r.top > innerHeight) return remove();
  const tints = tintsOf(row, r), color = getComputedStyle(row).color, copy = row.cloneNode(true), edge = feather(r.width);
  copy.style.background = getComputedStyle(row.closest(".panel")).backgroundColor;
  remove();
  r.y += scrolled - scrollY;   // al acortarse la página puede haberse desplazado
  const layer = node("ashes"), win = node("ash-row"), hold = node("journal");
  layer.inert = true; layer.setAttribute("aria-hidden", "true");
  win.style.cssText = `left:${r.left - edge}px;top:${r.top}px;width:${r.width + edge}px;height:${r.height}px;--edge:${edge}px`;
  hold.append(copy); win.append(hold); layer.append(win); document.body.append(layer);
  const queue = dustOf(r, tints, color), born = performance.now(), scale = Math.min(2, devicePixelRatio || 1);
  const add = () => {   // pocas láminas por fotograma: las de la derecha salen más tarde y pueden esperar
    for (const s of queue.splice(0, 4)) {
      const el = node("ash", "", "canvas");
      el.width = Math.ceil(s.width * scale); el.height = Math.ceil(s.height * scale);
      const g = el.getContext("2d", { willReadFrequently: true });
      g.scale(scale, scale);
      for (const p of s.grains) { g.globalAlpha = p.a; g.fillStyle = p.color; g.fillRect(p.x, p.y, p.s, p.s); }
      el.style.cssText = `left:${s.left}px;top:${s.top}px;width:${s.width}px;height:${s.height}px;--x:${s.x}px;--y:${s.y}px;--turn:${s.turn}deg;--grow:${s.grow};` +
        `animation-delay:${s.delay - (performance.now() - born)}ms;animation-duration:${s.time}ms`;
      layer.append(el);
    }
    if (queue.length && layer.isConnected) requestAnimationFrame(add);
  };
  add();
  setTimeout(() => layer.remove(), DUST_LIFE);
}

/* ---------- arrastrar a la papelera ---------- */
let dragging = false;
// e: pointerdown en el asa. onDrop() solo llega si se suelta sobre la papelera. Escape, perder la ventana o soltar fuera lo anulan.
function dragToTrash(e, label, onDrop) {
  if (dragging || !e.isPrimary || (e.pointerType === "mouse" && e.button)) return;
  e.preventDefault();
  const from = [e.clientX, e.clientY], stop = new AbortController(), on = { signal: stop.signal, capture: true };
  let ghost = null, can = null, over = false, frame = 0, x = 0, y = 0, size = null;
  dragging = true;
  const hit = () => !!document.elementFromPoint(x, y)?.closest(".can");
  const paint = () => {
    frame = 0;
    if (!ghost) return;
    ghost.style.transform = `translate3d(${Math.max(4, Math.min(x + 10, innerWidth - size[0] - 4))}px,${Math.max(4, y - size[1] - 14)}px,0)`;
    over = hit(); can.toggleAttribute("data-over", over);
  };
  const begin = () => {
    document.documentElement.toggleAttribute("data-dragging", true);
    magnet.pause(true);
    ghost = node("drag-ghost"); ghost.textContent = label;
    can = node("can", "<i class='can-lid'></i><i class='can-bin'></i>");
    ghost.setAttribute("aria-hidden", "true"); can.setAttribute("aria-hidden", "true");
    document.body.append(can, ghost);
    size = [ghost.offsetWidth, ghost.offsetHeight];   // también fija el reposo de la papelera: así entra con transición
    can.toggleAttribute("data-on", true);
  };
  const shut = () => { const el = can; el.removeAttribute("data-on"); setTimeout(() => el.remove(), calm() ? 0 : 260); };
  const finish = (drop) => {
    stop.abort(); cancelAnimationFrame(frame);
    dragging = false;
    if (!ghost) return;
    if (drop) { over = hit(); }
    ghost.remove();
    document.documentElement.removeAttribute("data-dragging");
    magnet.pause(false);
    if (!drop || !over) { can.removeAttribute("data-over"); return shut(); }
    can.removeAttribute("data-over");
    if (calm()) shut();
    else {   // se queda abierta mientras cae y luego se cierra
      can.append(node("can-paper", "", "i"));
      can.toggleAttribute("data-full", true);
      const el = can;
      setTimeout(() => el.removeAttribute("data-full"), 460);
      setTimeout(shut, 640);
    }
    onDrop();
  };
  const mine = (fn) => (ev) => { if (ev.pointerId === e.pointerId) fn(ev); };
  addEventListener("pointermove", mine((ev) => {
    x = ev.clientX; y = ev.clientY;
    if (!ghost) { if (Math.hypot(x - from[0], y - from[1]) < 6) return; begin(); }
    frame ||= requestAnimationFrame(paint);
  }), on);
  addEventListener("pointerup", mine((ev) => { x = ev.clientX; y = ev.clientY; finish(true); }), on);
  addEventListener("pointercancel", mine(() => finish(false)), on);
  addEventListener("keydown", (ev) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); finish(false); } }, on);
  addEventListener("blur", (ev) => { if (ev.target === window) finish(false); }, on);
  document.addEventListener("selectstart", (ev) => ev.preventDefault(), on);
}
