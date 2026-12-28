// Copiado para Bybit y disparo de la alarma de precio.
const test = require("node:test");
const assert = require("node:assert");
const { alarmDir, reached } = require("../web/alarm.js");
const { decimalsOf, cleanPrice, copyText } = require("../web/hud.js");

test("decimales del par y números limpios", () => {
  const d = decimalsOf([{ open: 0.00414, high: 0.0041525, low: 0.0041, close: 0.004141 }]);
  assert.equal(d, 7);
  assert.equal(cleanPrice(0.0039361234, d), "0.0039361");
  assert.equal(cleanPrice(64250.5, decimalsOf([{ open: 64000, high: 64300.1, low: 63900, close: 64250 }])), "64250.5");
  assert.equal(cleanPrice(1e-7, 8), "0.00000010");
});

test("el pack avisa cuando no es un plan validado", () => {
  const x = { kind: "theory", direction: "LONG", entry: 10, sl: 9.5, tp: 11.25 };
  assert.equal(copyText(x, "ABCUSDT", 2, "sl"), "9.50");
  assert.match(copyText(x, "ABCUSDT", 2, "pack"), /Entrada: 10\.00\nStop Loss: 9\.50\nTake Profit: 11\.25\nSOLO REFERENCIA/);
  assert.doesNotMatch(copyText({ ...x, kind: "valid" }, "ABCUSDT", 2, "pack"), /REFERENCIA|PRÁCTICA/);
  assert.match(copyText({ ...x, kind: "valid" }, "ABCUSDT", 2, "pack", true), /SIM\/PRÁCTICA/);
});

test("la alarma salta al llegar desde su lado", () => {
  assert.equal(alarmDir(100, 110), "up");
  assert.equal(alarmDir(100, 90), "down");
  assert.equal(reached({ price: 110, dir: "up" }, 109.9), false);
  assert.equal(reached({ price: 110, dir: "up" }, 110), true);
  assert.equal(reached({ price: 90, dir: "down" }, 89), true);
  assert.equal(reached({ price: 90, dir: "down" }, undefined), false);
});
