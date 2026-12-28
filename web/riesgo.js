// Calculadora de tamaño para Bybit y aviso RIESGO_FLUJO. No registran ni cambian nada del plan.
"use strict";
if (typeof module !== "undefined") Object.assign(globalThis, require("./hud.js"));
const SIZE_KEY = "sniper.levMax", MARGIN_SHARE = 0.5;   // como el motor: el margen no pasa de la mitad del presupuesto

// Cantidad que pierde como mucho `risk` si toca el SL, con el paso de Bybit, y el menor apalancamiento que la hace caber.
function sizeFor({ entry, sl, risk, budget, levCap, instrument }) {
  const gap = Math.abs(entry - sl), ins = instrument || {}, step = ins.qty_step || 0;
  if (!(entry > 0) || !(gap > 0) || !(risk > 0) || !(budget > 0)) return { error: "Escribe un riesgo mayor que 0." };
  // Tope: el tuyo, el del par y el que deja la liquidación a 1,5 veces la distancia del SL.
  const cap = Math.max(1, Math.floor(Math.min(levCap || 1, ins.max_leverage || Infinity, entry / (gap * 1.5))));
  const floor = (q) => (step ? Number((Math.floor(q / step + 1e-9) * step).toFixed(10)) : q);
  let qty = floor(risk / gap);
  const leverage = Math.min(cap, Math.max(1, Math.ceil((qty * entry) / (budget * MARGIN_SHARE))));
  const reduced = qty * entry / leverage > budget * MARGIN_SHARE;
  if (reduced) qty = floor((budget * MARGIN_SHARE * leverage) / entry);
  if (!(qty > 0) || qty < (ins.min_qty || 0) || qty * entry < (ins.min_notional || 0))
    return { error: "Con ese riesgo no llega al tamaño mínimo de Bybit para este par." };
  return { qty, leverage, cap, reduced, notional: qty * entry, margin: (qty * entry) / leverage, loss: qty * gap };
}

/* ---------- en la página ---------- */
const round2 = (v) => String(Math.round(v * 100) / 100);
let sizing = null;
function drawSizing() {
  const out = $("sizeOut"), r = state.scan, x = levelsOf(r);
  if (!r || x.entry == null) return;
  const s = sizeFor({ entry: x.entry, sl: x.sl, risk: Number($("riskMax").value), budget: r.budget_usdt, levCap: Number($("levMax").value), instrument: r.instrument });
  sizing = s.error ? null : { margin: round2(s.margin), leverage: String(s.leverage), qty: String(s.qty) };
  if (s.error) { out.innerHTML = `<p class="dim">${esc(s.error)}</p>`; return; }
  const row = (key, label, shown) => `<div><span class="dim">${label}</span><b>${shown}</b><button type="button" data-size="${key}" data-sound="result" aria-label="Copiar ${label}"><span>Copiar</span></button></div>`;
  const notes = [
    `Posición ${num(round2(s.notional))} USDT · pierdes ${round2(s.loss)} USDT si toca el SL (sin comisiones ni funding).`,
    x.kind !== "valid" && "Niveles de referencia: el plan no está validado.",
    Number($("riskMax").value) > r.budget_usdt * 0.05 + 0.005 && "⚠ Arriesgas más del 5 % del presupuesto: fuera de tus reglas.",
    s.reduced && `Reducido: con ${s.cap}x el margen no cabe en la mitad del presupuesto.`,
    !r.instrument && "Sin datos del par: revisa el paso de cantidad y el apalancamiento máximo en Bybit.",
    r.validated && planOk(r) && (s.leverage + "x" !== r.risk.recommended_leverage || Math.abs(s.margin - r.risk.margin_used_usdt) > 0.5) &&
      `La bitácora registraría el plan firmado: ${num(r.risk.margin_used_usdt)} USDT a ${r.risk.recommended_leverage}.`,
  ].filter(Boolean);
  out.innerHTML = `<div class="size-rows">` + row("margin", "Margen (USDT)", num(sizing.margin)) + row("leverage", "Apalancamiento", s.leverage + "x") +
    row("qty", `Cantidad (${esc(r.symbol.replace("USDT", ""))})`, num(s.qty)) + `</div>` + notes.map((t) => `<p class="dim">${esc(t)}</p>`).join("");
}
let sizedFor = "";
function renderSizing(r) {
  const x = levelsOf(r);
  $("sizing").hidden = !r || x.entry == null;
  if ($("sizing").hidden) return;
  if (sizedFor !== r.scan_id) {   // cada escaneo propone su riesgo: el del plan, o el 5 % del presupuesto
    sizedFor = r.scan_id;
    $("riskMax").value = round2(planOk(r) ? r.risk.max_loss_usdt : r.budget_usdt * 0.05 * (r.size_factor || 1));
  }
  drawSizing();
}
function mountSizing() {
  $("levMax").value = store.get(SIZE_KEY, 10);
  $("levMax").oninput = () => { store.set(SIZE_KEY, Math.max(1, Math.min(100, Number($("levMax").value) || 10))); drawSizing(); };
  $("riskMax").oninput = drawSizing;
  $("sizeOut").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-size]");
    if (!b || !sizing) return;
    const value = sizing[b.dataset.size], label = b.firstElementChild;
    try { await navigator.clipboard.writeText(value); label.textContent = "Copiado"; sound("confirm", 8000); }
    catch { return modal({ title: "Copiar", html: `<label>Copia este valor<input readonly value="${esc(value)}"></label>`, ok: "Listo", cancel: "" }); }
    setTimeout(() => (label.textContent = "Copiar"), 1500);
  });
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
