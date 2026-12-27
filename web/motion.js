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
