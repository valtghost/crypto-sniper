"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const web = (f) => path.join(__dirname, "../web", f), read = (f) => fs.readFileSync(web(f), "utf8");
const { WINDOWS, HISTORY_MAX, windowAt, patience, addHistory, zonesOf, nearZone, cardText } = require("../web/discipline.js");
const { levelsOf } = require("../web/hud.js");
const { summarize } = require("../web/humanize.js");
const { grade, outcomeText } = require("../web/practice.js");
const { cleanEggs, createKonami, KONAMI } = require("../web/eggs.js");
const lima = (text) => Date.parse(text + ":00-05:00");

const gates = (failed) => Array.from({ length: 10 }, (_, i) => ({ id: "G" + (i + 1), name: "x", detail: "", status: failed.includes("G" + (i + 1)) ? "FAIL" : "PASS" }));
const scan = (o = {}) => ({ symbol: "TESTUSDT", budget_usdt: 200, score: 55, validated: false, gates: gates(["G1", "G3", "G5", "G7", "G9"]), plan: { available: false, reason: "sin FVG" }, risk: null,
  simulation: null, score_rows: [], session: {}, intel: { news: { adverse: [{}], warnings: [] }, unlocks: {} },
  analysis: { trend_4h: "BULLISH", atr_15m: 2, leverage_pump: { level: "LOW" }, sweep_risk: { risk_level: "HIGH" }, unmitigated_fvgs_15m: [{ type: "BULLISH_FVG", bottom: 90, top: 92 }, { type: "BEARISH_FVG", bottom: 105, top: 106 }],
    fibonacci_15m_40candles: { ote_zone: [95, 97], last_impulse: "BULLISH (x)" } }, ...o });
const PLAN = { plan: { available: true, entry: 96, tp: 110, zone: [95.5, 96.5] }, risk: { direction: "LONG", sl_used: 92, rr_value: 3.5, potential_profit_usdt: 35, max_loss_usdt: 10 } };

test("ventanas de Lima: las de config.py, con fines de semana", () => {
  const cfg = fs.readFileSync(path.join(__dirname, "../.claude/skills/crypto-sniper/scripts/config.py"), "utf8");
  const mins = [...cfg.matchAll(/^KILLZONE_\w+ = \("(\d+):(\d+)", "(\d+):(\d+)"\)/gm)].map((m) => [m[1] * 60 + +m[2], m[3] * 60 + +m[4]]);
  assert.deepEqual(WINDOWS, mins);
  assert.equal(windowAt(lima("2026-12-08T07:29")).open, false);
  assert.equal(windowAt(lima("2026-12-08T07:30")).open, true);
  assert.equal(windowAt(lima("2026-12-08T11:30")).open, false);
  assert.equal(windowAt(lima("2026-12-08T21:59")).open, true);
  const sat = windowAt(lima("2026-12-12T10:00"));   // sábado -> lunes 07:30
  assert.deepEqual([sat.open, sat.from, sat.to], [false, lima("2026-12-11T22:00"), lima("2026-12-14T07:30")]);
});
test("paciencia: mitad reloj, mitad filtros, sin contar G7 dos veces", () => {
  const half = lima("2026-12-08T15:15");   // a medio camino entre 11:30 y 19:00
  assert.equal(patience(half).pct, 50);
  assert.deepEqual([patience(half, gates([])).pct, patience(half, gates([])).total], [75, 9]);
  assert.equal(patience(lima("2026-12-08T09:00"), gates([])).pct, 100);
  assert.ok(patience(lima("2026-12-08T09:00"), gates(["G9"])).pct < 100);
});
test("HUD: solo un plan validado y fresco se enseña como tal", () => {
  assert.equal(levelsOf(scan({ ...PLAN, validated: true })).kind, "valid");
  for (const r of [scan(PLAN), scan({ ...PLAN, validated: true, stale: true })]) { assert.equal(levelsOf(r).kind, "plan"); assert.equal(levelsOf(r).label, "SL/TP teórico de referencia"); }
  const t = levelsOf(scan({ reference: { available: true, direction: "LONG", entry: 100, sl: 97.6, tp: 106, rr: 2.5, gain_usdt: 25, loss_usdt: 10 } }));
  assert.deepEqual([t.kind, t.label, t.sl], ["theory", "SL/TP teórico de referencia", 97.6]);
  const none = levelsOf(scan({ reference: { available: false, direction: null, reason: "La tendencia 4H no es clara" } }));
  assert.deepEqual([none.kind, none.entry, none.direction], ["none", undefined, undefined]);
  assert.match(none.note, /tendencia/);
  assert.equal(levelsOf(null).kind, "none");
});
test("resumen: reloj, estructura, barrido y noticias, en ese orden y sin repetir", () => {
  const { items } = summarize(scan());
  assert.deepEqual([...new Set(items.map((x) => x.tag))], ["Reloj de Lima", "Estructura", "Barrido", "Noticias", "Puntaje"]);
  assert.equal(new Set(items.map((x) => x.text)).size, items.length);
});
test("historial: ligero, con tope y a prueba de datos dañados", () => {
  let list = "dañado";
  for (let i = 0; i < HISTORY_MAX + 5; i++) list = addHistory(list, scan(), i);
  assert.equal(list.length, HISTORY_MAX);
  assert.equal(list[0].ts, HISTORY_MAX + 4);
  assert.deepEqual(Object.keys(list[0]).sort(), ["failed", "score", "symbol", "ts", "validated"]);
});
test("aviso de zona: a favor de la tendencia, a 0,5 ATR o menos", () => {
  assert.deepEqual(zonesOf(scan()).map((z) => z.from), [95, 90]);
  assert.deepEqual(zonesOf(scan(PLAN)).map((z) => z.from), [95.5]);
  const flat = scan(); flat.analysis.trend_4h = "RANGE";
  assert.deepEqual(zonesOf(flat), []);
  assert.equal(nearZone(98, scan()).from, 95);
  assert.equal(nearZone(98.1, scan()), null);
  assert.equal(nearZone(96, scan()).away, 0);
  assert.equal(nearZone(undefined, scan()), null);
});
test("la tarjeta no lleva niveles ni importes", () => {
  for (const r of [scan(PLAN), scan({ ...PLAN, validated: true }), null]) {
    const text = JSON.stringify(cardText(r, "2026-12-08"));
    assert.doesNotMatch(text, /LONG|SHORT|USDT"|\b(96|92|110|200)\b/);
  }
  assert.equal(cardText(scan(), "x").title, "TIRO ABORTADO");
});
test("práctica: puntúa el proceso, no el resultado", () => {
  const { scenarios } = JSON.parse(read("scenarios.json")), by = Object.fromEntries(scenarios.map((s) => [s.id, s]));
  assert.equal(grade(by.stopped, true).right, true);     // tocó el stop, pero cumplía las reglas
  assert.equal(grade(by.hours, true).right, false);      // tocó el objetivo, pero no las cumplía
  assert.equal(grade(by.range, false).right, true);
  assert.match(outcomeText(by.stopped), /stop/);
  assert.match(outcomeText(by.range), /No había plan/);
});
test("práctica, historial y guiños no tocan la bitácora", () => {
  for (const f of ["practice.js", "discipline.js", "eggs.js", "layout.js"]) assert.doesNotMatch(read(f), /JOURNAL_KEY|sniper\.journal|\.register\(|source\.(trade|restore|importJournal)|api\/(register|trade|restore|journal)/, f);
  assert.doesNotMatch(read("practice.js"), /\bsource\b/);
});
test("guiños: sonido apagado de fábrica y código Konami", () => {
  for (const x of [null, 3, {}]) assert.deepEqual(cleanEggs(x), { on: true, blip: false, badge: false });
  const typed = createKonami();
  assert.equal(["x", "ArrowUp", ...KONAMI].map(typed).pop(), true);
  assert.equal(["ArrowUp", "b"].map(createKonami()).pop(), false);
});
test("todo archivo que pide la página se sirve en local y se publica", () => {
  const used = [...read("index.html").matchAll(/(?:src|href)="([\w-]+\.(?:js|css))"/g)].map((m) => m[1]).concat("scenarios.json", "engine-worker.js");
  for (const f of ["../web/server.py", "../tools/build_static.py"]) for (const u of used) assert.ok(fs.readFileSync(path.join(__dirname, f), "utf8").includes(`"${u}"`), `${u} en ${f}`);
});
