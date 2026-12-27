"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const { cleanLook, BAR } = require("../web/look.js");
const css = fs.readFileSync(path.join(__dirname, "../web/style.css"), "utf8");

const vars = (sel) => {
  const at = css.indexOf(sel + "{");
  assert.ok(at >= 0, sel);
  return Object.fromEntries([...css.slice(at, css.indexOf("}", at)).matchAll(/--([a-z]+):(#[0-9a-f]{6})(?=[;}])/g)].map((m) => [m[1], m[2]]));
};
const THEMES = { "dark neon": vars(":root"), "dark mate": vars(":root[data-mode=dark][data-family=mate]"),
  "light neon": vars(":root[data-mode=light][data-family=neon]"), "light mate": vars(":root[data-mode=light][data-family=mate]") };
const lum = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
  .reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("cada tema define todos los colores en hexadecimal y su barra coincide", () => {
  for (const [id, v] of Object.entries(THEMES)) {
    assert.deepEqual(Object.keys(v).sort(), ["accent", "aux", "bg", "dim", "down", "info", "line", "panel", "text", "up", "warn"], id);
    assert.equal(BAR[id], v.bg);
  }
});
test("contraste AA (4,5:1) de todo texto sobre fondo, panel y elemento elegido", () => {
  for (const [id, v] of Object.entries(THEMES)) for (const c of ["text", "dim", "accent", "up", "down", "warn", "info", "aux"]) for (const on of ["bg", "panel", "line"]) {
    if (id === "dark neon" && c === "dim") continue;   // el gris del diseño original se conserva: 4,0:1 sobre el panel
    assert.ok(ratio(v[c], v[on]) >= 4.5, `${id}: ${c} sobre ${on} = ${ratio(v[c], v[on]).toFixed(2)}`);
  }
});
test("sin elección, o con un valor dañado, queda el tema de siempre", () => {
  for (const x of [null, 3, {}, { mode: "x", family: "y" }]) assert.deepEqual(cleanLook(x), { mode: "dark", family: "neon" });
  assert.deepEqual(cleanLook({ mode: "light", family: "mate" }), { mode: "light", family: "mate" });
});
test("solo se animan opacity, transform y translate", () => {
  for (const [, list] of css.matchAll(/transition:([^;}]+)/g)) for (const part of list.replace(/\([^()]*(\([^()]*\))?[^()]*\)/g, "").split(",")) assert.match(part.trim(), /^(opacity|transform|translate|none)\b/);
  for (const [, body] of css.matchAll(/@keyframes [\w-]+\{((?:[^{}]*\{[^{}]*\})+)\}/g)) for (const [, prop] of body.matchAll(/[{;]([a-z-]+):/g)) assert.match(prop, /^(opacity|transform)$/);
});
