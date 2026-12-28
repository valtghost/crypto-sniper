// Calculadora de tamaño para Bybit y aviso RIESGO_FLUJO. No registran ni cambian nada del plan.
"use strict";
if (typeof module !== "undefined") Object.assign(globalThis, require("./hud.js"));
const SIZE_KEY = "sniper.levMax", MARGIN_SHARE = 0.5;   // como el motor: el margen no pasa de la mitad del presupuesto

// Cantidad que pierde como mucho `risk` si toca el SL, comisiones incluidas, y el menor apalancamiento que la hace caber.
// Comisiones en fracción: entrada limit (maker), salida en SL a mercado (taker) y salida en TP limit (maker).
function sizeFor({ entry, sl, tp, risk, budget, levCap, instrument, maker = 0, taker = 0 }) {
  const gap = Math.abs(entry - sl), ins = instrument || {}, step = ins.qty_step || 0;
  if (!(entry > 0) || !(gap > 0) || !(risk > 0) || !(budget > 0)) return { error: "Escribe un riesgo mayor que 0." };
  const unitFee = entry * maker + sl * taker;
  // Tope: el tuyo, el del par y el que deja la liquidación a 1,5 veces la distancia del SL.
  const cap = Math.max(1, Math.floor(Math.min(levCap || 1, ins.max_leverage || Infinity, entry / (gap * 1.5))));
  const floor = (q) => (step ? Number((Math.floor(q / step + 1e-9) * step).toFixed(10)) : q);
  let qty = floor(risk / (gap + unitFee));
  const leverage = Math.min(cap, Math.max(1, Math.ceil((qty * entry) / (budget * MARGIN_SHARE))));
  const reduced = qty * entry / leverage > budget * MARGIN_SHARE;
  if (reduced) qty = floor((budget * MARGIN_SHARE * leverage) / entry);
  if (!(qty > 0) || qty < (ins.min_qty || 0) || qty * entry < (ins.min_notional || 0))
    return { error: "Con ese riesgo no llega al tamaño mínimo de Bybit para este par." };
  const loss = qty * (gap + unitFee), feeWin = tp > 0 ? qty * (entry + tp) * maker : 0, gain = tp > 0 ? qty * Math.abs(tp - entry) - feeWin : 0;
  return { qty, leverage, cap, reduced, notional: qty * entry, margin: (qty * entry) / leverage, loss, gain, feeLoss: qty * unitFee, feeWin, rr: gain / loss };
}

/* ---------- en la página ---------- */
const FEE_KEY = "sniper.fees", FEES = { maker: 0.02, taker: 0.055 };   // % sin nivel VIP; el usuario los ajusta
const round2 = (v) => String(Math.round(v * 100) / 100);
let sizedFor = "";

// Única fuente del panel anclado y del detalle: niveles del escaneo + presupuesto, riesgo, tope y comisiones de ahora.
function positionFor(r) {
  const x = levelsOf(r), money = budget();
  if (!r || x.entry == null) return { x, s: null, budget: money };
  const key = r.scan_id + "|" + money;
  if (sizedFor !== key) {   // escaneo o presupuesto nuevo: se propone el riesgo del plan, o el 5 %
    sizedFor = key;
    $("riskMax").value = round2(money * (planOk(r) ? r.risk.max_loss_usdt / r.budget_usdt : 0.05 * (r.size_factor || 1)));
  }
  const pct = (id) => Math.max(0, Number($(id).value) || 0) / 100;
  const s = sizeFor({ entry: x.entry, sl: x.sl, tp: x.tp, risk: Number($("riskMax").value), budget: money, levCap: Number($("levMax").value),
    instrument: r.instrument, maker: pct("feeMaker"), taker: pct("feeTaker") });
  return { x, s, budget: money };
}

// Valores que van a los campos de Bybit: solo el número.
const sizeValues = (s) => ({ margin: round2(s.margin), leverage: String(s.leverage), qty: String(s.qty) });

function sizeWarnings(r, s, money) {
  return [
    Number($("riskMax").value) > money * 0.05 + 0.005 && "⚠ Arriesgas más del 5 % del presupuesto: fuera de tus reglas.",
    s.reduced && `Reducido: con ${s.cap}x el margen no cabe en la mitad del presupuesto.`,
    !r.instrument && "Sin datos del par: revisa el paso de cantidad y el apalancamiento máximo en Bybit.",
  ].filter(Boolean);
}

function renderSizing(r) {
  const { x, s, budget: money } = positionFor(r), box = $("sizing");
  box.hidden = !r || x.entry == null;
  if (box.hidden) return;
  if (s.error) { $("sizeOut").innerHTML = `<p class="dim">${esc(s.error)}</p>`; return; }
  const notes = [
    `Margen, apalancamiento y cantidad están en el panel anclado. Posición ${num(round2(s.notional))} USDT.`,
    `Comisión si toca el SL: ${round2(s.feeLoss)} USDT (ya incluida en los ${round2(s.loss)} USDT de pérdida). Si toca el TP: ${round2(s.feeWin)} USDT (ya restada).`,
    "Supone entrada limit (maker), SL a mercado (taker) y TP limit (maker). No incluye funding ni deslizamiento.",
    r.validated && planOk(r) && (s.leverage + "x" !== r.risk.recommended_leverage || Math.abs(s.margin - r.risk.margin_used_usdt) > 0.5) &&
      `La bitácora registraría el plan firmado, sin comisiones: ${num(r.risk.margin_used_usdt)} USDT a ${r.risk.recommended_leverage}.`,
  ].filter(Boolean);
  $("sizeOut").innerHTML = notes.map((t) => `<p class="dim">${esc(t)}</p>`).join("");
}

function mountSizing() {
  const fees = { ...FEES, ...store.get(FEE_KEY) };
  $("levMax").value = store.get(SIZE_KEY, 10);
  $("feeMaker").value = fees.maker; $("feeTaker").value = fees.taker;
  const redraw = () => { renderHud(state.scan); renderSizing(state.scan); };
  $("levMax").oninput = () => { store.set(SIZE_KEY, Math.max(1, Math.min(100, Number($("levMax").value) || 10))); redraw(); };
  $("feeMaker").oninput = $("feeTaker").oninput = () => { store.set(FEE_KEY, { maker: Number($("feeMaker").value) || 0, taker: Number($("feeTaker").value) || 0 }); redraw(); };
  $("riskMax").oninput = redraw;
  $("budget").addEventListener("input", redraw);
  // En pantallas estrechas el panel va fijo abajo: la página deja libre justo su alto.
  if (self.ResizeObserver) new ResizeObserver(() => {
    const narrow = matchMedia("(max-width:1099.98px)").matches;
    if (narrow) document.documentElement.style.setProperty("--dock", $("hud").offsetHeight + document.querySelector(".tabs").offsetHeight + "px");
    else document.documentElement.style.removeProperty("--dock");
  }).observe($("hud"));
}

let warned = "";
function renderFlow(r) {
  const f = r?.flow_risk, box = $("flow");
  box.hidden = !f;
  if (!f) return;
  box.className = "panel flow " + ({ PELIGRO: "danger", "PRECAUCIÓN": "care" }[f.level] || "");
  box.innerHTML = `<h3>RIESGO_FLUJO</h3><p><b>${esc(f.level)}</b>${f.side && f.level !== "CALMA" ? ` · riesgo de movimiento brusco hacia ${f.side}` : ""}</p>` +
    (f.signals.length ? `<ul>${f.signals.map((s) => `<li>${esc(s.text)}</li>`).join("")}</ul>` : `<p class="dim">Sin anomalías de volumen, OI, funding ni mechas.</p>`) +
    `<p class="dim">Indicio, no certeza. No cambia el puntaje ni los filtros.</p>`;
  if (!f.alert || r.stale || warned === r.scan_id) return;
  warned = r.scan_id;
  box.classList.add("flash");
  sound("alert", Infinity);
}
if (typeof module !== "undefined") module.exports = { sizeFor };
