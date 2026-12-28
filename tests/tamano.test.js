// Calculadora de tamaño para Bybit.
const test = require("node:test");
const assert = require("node:assert");
const { sizeFor } = require("../web/riesgo.js");
const ins = { qty_step: 10, min_qty: 10, min_notional: 5, max_leverage: 25 };

test("respeta el riesgo, el paso de cantidad y el margen", () => {
  const s = sizeFor({ entry: 0.008971, sl: 0.008311, risk: 10, budget: 200, levCap: 10, instrument: ins });
  assert.equal(s.qty % 10, 0);
  assert.ok(s.loss <= 10 && s.loss > 9.9);
  assert.equal(s.leverage, 2);
  assert.ok(s.margin <= 100);
});

test("el tope de apalancamiento reduce la cantidad; el mínimo de Bybit se avisa", () => {
  const s = sizeFor({ entry: 100, sl: 99.9, risk: 10, budget: 200, levCap: 3, instrument: { qty_step: 0.01 } });
  assert.deepEqual([s.leverage, s.reduced, s.qty], [3, true, 3]);
  assert.ok(sizeFor({ entry: 100, sl: 80, risk: 1, budget: 200, levCap: 10, instrument: { qty_step: 1, min_qty: 1 } }).error);
  assert.equal(sizeFor({ entry: 100, sl: 80, risk: 10, budget: 200, levCap: 50 }).cap, 3);   // la liquidación manda
});

test("las comisiones entran en el riesgo y se restan de la ganancia", () => {
  const s = sizeFor({ entry: 100, sl: 99, tp: 103, risk: 5, budget: 200, levCap: 10, instrument: { qty_step: 0.001 }, maker: 0.0002, taker: 0.00055 });
  assert.ok(s.loss <= 5 && s.loss > 4.99);
  assert.ok(Math.abs(s.feeLoss - s.qty * (100 * 0.0002 + 99 * 0.00055)) < 1e-9);
  assert.ok(Math.abs(s.gain - (s.qty * 3 - s.feeWin)) < 1e-9);
  assert.ok(s.rr < 3);
});
