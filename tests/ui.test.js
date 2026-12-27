// node --test tests/*.test.js   (sin dependencias)
"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { createSounds, cleanSound, soundOf, RANK } = require("../web/sounds.js");
const { cleanCursor, effectiveCursor, cursorState, CURSORS } = require("../web/cursor.js");

function rig({ on = true, volume = 40, hidden = false } = {}) {
  const played = [], queue = [], s = { t: 1000, on, volume, hidden };
  const ui = createSounds({ prefs: () => s, play: (k, v) => played.push([k, v]), now: () => s.t, hidden: () => s.hidden, later: (fn) => queue.push(fn) });
  return { ui, played, s, run: () => { while (queue.length) queue.shift()(); } };
}
const kinds = (r) => r.played.map(([k]) => k);

test("orden de importancia de los sonidos", () => {
  assert.deepEqual(Object.keys(RANK).sort((a, b) => RANK[a] - RANK[b]), ["tick", "tap", "check", "nav", "blip", "lock", "confirm", "alert"]);
});
test("un gesto, un sonido: gana el más importante en cualquier orden", () => {
  for (const order of [["tap", "alert", "check"], ["alert", "tap"], ["tick", "alert"]]) {
    const r = rig(); r.ui.gesture(); order.forEach((k) => r.ui.ask(k)); r.run();
    assert.deepEqual(kinds(r), ["alert"]);
  }
});
test("70 ms entre sonidos, salvo que el nuevo importe más", () => {
  const r = rig();
  const at = (t, k) => { r.s.t = t; r.ui.gesture(); r.ui.ask(k); r.run(); };
  at(1000, "tap"); at(1050, "tap"); assert.deepEqual(kinds(r), ["tap"]);
  at(1060, "confirm"); at(1131, "tap"); assert.deepEqual(kinds(r), ["tap", "confirm", "tap"]);
});
test("sin acción del usuario, en segundo plano o apagado no suena", () => {
  const idle = rig(); idle.ui.ask("alert"); idle.run(); assert.deepEqual(kinds(idle), []);
  const old = rig(); old.ui.gesture(); old.s.t += 1001; old.ui.ask("tap"); old.run(); assert.deepEqual(kinds(old), []);
  for (const o of [{ on: false }, { volume: 0 }, { hidden: true }]) { const r = rig(o); r.ui.gesture(); r.ui.ask("tap"); r.run(); assert.deepEqual(kinds(r), []); }
});
test("un sonido desconocido o vacío no suena", () => { const r = rig(); r.ui.gesture(); r.ui.ask(null); r.ui.ask("x"); r.run(); assert.deepEqual(kinds(r), []); });
test("preferencias de sonido", () => {
  assert.deepEqual(cleanSound(null), { on: true, volume: 40 });
  assert.deepEqual(cleanSound({ on: false, volume: 900 }), { on: false, volume: 100 });
  assert.equal(cleanSound({ volume: "x" }).volume, 40);
});

// Elemento mínimo: `hits` son los selectores (exactos) que cumple él o un antecesor.
const fake = (hits, { attrs = {}, type, checked, text } = {}) => {
  const el = { type, checked, control: null, getAttribute: (k) => attrs[k] ?? null, matches: (s) => hits.includes(s), childNodes: text ? [{ nodeType: 3, data: text }] : [] };
  el.closest = (s) => (s.split(",").some((x) => hits.includes(x.trim())) ? el : null);
  return el;
};
test("qué suena al pulsar", () => {
  assert.equal(soundOf(fake(["button"])), "tap");
  assert.equal(soundOf(fake(["button"], { attrs: { "aria-pressed": "false" } })), "check");
  assert.equal(soundOf(fake(["button", "[data-sound]"], { attrs: { "data-sound": "nav", "aria-pressed": "false" } })), "nav");
  assert.equal(soundOf(fake(["button", "[data-sound]"], { attrs: { "data-sound": "nav", "aria-pressed": "true" } })), null);
  assert.equal(soundOf(fake(["button", "[data-sound]"], { attrs: { "data-sound": "result" } })), null);
  assert.equal(soundOf(fake(["button", ".hold"])), null);
  assert.equal(soundOf(fake([])), null);
});

const mouse = { fine: true, forced: false, reduced: false };
test("qué cursor se usa", () => {
  assert.equal(CURSORS.length, 5);
  assert.equal(cleanCursor("nada"), "ring"); assert.equal(cleanCursor("system"), "system");
  assert.equal(effectiveCursor("halo", mouse), "halo");
  for (const o of [{ fine: false }, { forced: true }, { reduced: true }]) assert.equal(effectiveCursor("halo", { ...mouse, ...o }), "system");
});
test("forma del cursor según lo que hay debajo", () => {
  assert.equal(cursorState(null, "ring").native, true);
  assert.equal(cursorState(fake([":disabled", "button"]), "ring").native, true);
  assert.equal(cursorState(fake(["#chart"]), "ring").native, true);
  assert.deepEqual(cursorState(fake(["button"]), "ring"), { native: false, over: true, small: false, cta: false });
  assert.deepEqual(cursorState(fake(["button", ".journal"]), "ring"), { native: false, over: true, small: true, cta: false });
  assert.equal(cursorState(fake([], { text: "hola" }), "ring").small, true);
  assert.equal(cursorState(fake(["button", ".primary"]), "magnet").cta, true);
  assert.equal(cursorState(fake(["button", ".primary"]), "ring").cta, false);
});
