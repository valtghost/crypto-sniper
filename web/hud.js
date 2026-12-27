// HUD de SL/TP y ficha de tiro. Los dos salen del mismo escaneo, así que no pueden contradecirse: el HUD lleva los niveles y la ficha, el resto.
"use strict";
if (typeof module !== "undefined") Object.assign(globalThis, require("./humanize.js"));

// Qué niveles se enseñan. kind: valid (plan validado) · plan (del motor, sin validar) · theory (referencia sin plan) · none (no hay dirección).
function levelsOf(r) {
  const REF = "SL/TP teórico de referencia";
  if (!r) return { kind: "none", label: REF, note: "Elige una moneda del radar o escanea." };
  if (planOk(r)) {
    const k = r.risk, live = r.validated && !r.stale;
    return { kind: live ? "valid" : "plan", label: live ? "SL/TP del plan validado" : REF, direction: k.direction, entry: r.plan.entry, sl: k.sl_used, tp: r.plan.tp,
      rr: k.rr_value, gain: k.potential_profit_usdt, loss: k.max_loss_usdt, note: r.stale ? "datos en caché" : live ? "" : "plan sin validar" };
  }
  const t = r.reference;
  if (t?.available) return { kind: "theory", label: REF, direction: t.direction, entry: t.entry, sl: t.sl, tp: t.tp, rr: t.rr, gain: t.gain_usdt, loss: t.loss_usdt,
    note: "sin plan: precio actual y tendencia 4H" };
  return { kind: "none", label: REF, note: t?.reason || "Sin plan ni referencia para este par." };
}

function renderHud(r) {
  const x = levelsOf(r), atr = r?.analysis.atr_15m, cell = (t, v, sub, cls = "") => `<div><span class="dim">${t}</span><b class="${cls}">${v}</b><small>${sub}</small></div>`;
  const html = `<p><b>${x.label}</b> <span class="dim">${esc(["", r && x.entry ? `para ${num(r.budget_usdt)} USDT` : "", x.note].filter((t, i) => !i || t).join(" · "))}</span></p>` +
    (x.entry == null ? "" : `<div class="hud-cells">` + cell("Entrada", num(x.entry), `<span class="${esc(x.direction)}">${esc(x.direction)}</span>`) +
      cell("Stop Loss", num(x.sl), `<span class="down">−${num(x.loss)} USDT</span>`, "down") + cell("Take Profit", num(x.tp), `<span class="up">+${num(x.gain)} USDT</span>`, "up") +
      cell("R:R", `1:${num(x.rr)}`, atr ? `SL a ${(Math.abs(x.entry - x.sl) / atr).toFixed(1)}× ATR` : "") + "</div>");
  if (renderHud.html !== html) $("hud").innerHTML = renderHud.html = html;
  $("hud").className = "hud " + x.kind;
}

function renderTicket(r) {
  const box = $("ticket"), title = "<h3>Ficha de tiro</h3>";
  renderHud(r);
  box.className = "panel ticket " + (r?.validated ? "valid" : "ref");
  if (!r) { box.innerHTML = title + "<p class='dim'>Sin escaneo todavía. La ficha se llena sola al analizar un par.</p>"; return; }
  const p = r.plan, k = r.risk;
  const stamp = title + `<div class="stamp ${r.validated ? "up" : ""}">${r.validated ? "<i>◎</i> OBJETIVO VALIDADO" : "SOLO REFERENCIA — NO EJECUTAR"}${r.stale ? " · DATOS EN CACHÉ" : ""}</div>`;
  if (!planOk(r)) {
    box.innerHTML = stamp + `<p>Sin plan para ${esc(r.symbol)}: ${esc(p.reason || (k && k.rejection_reason) || "no hay confluencia")}.</p>` +
      (r.reference?.available ? "<p class='dim'>Los niveles teóricos solo orientan: no están firmados ni se pueden registrar.</p>" : "") + `<button id="register" data-magnet disabled><span></span></button>`;
    return tick();
  }
  const cell = (t, v, cls = "") => `<div><span class="dim">${t}</span><b class="${cls}">${v}</b></div>`;
  box.innerHTML = stamp + `<div class="cells">` +
    cell("Par · dirección", `${esc(r.symbol)} ${k.direction}`, k.direction) +
    cell("Posición", `${num(k.position_size_usdt)} USDT`) + cell("Cantidad", `${num(k.position_size_usdt / p.entry)} ${esc(r.symbol.replace("USDT", ""))}`) +
    cell("Margen", `${num(k.margin_used_usdt)} USDT`) + cell("Apalancamiento", esc(k.recommended_leverage)) + cell("Temporalidad", `15m · 4H`) +
    `</div><p class="dim">Entrada limit, vigente ${k.expiry_candles_15m} velas de 15m. Cifras sin comisiones ni funding.</p>` +
    `<button id="register" class="primary" data-magnet data-sound="result"><span></span></button> ` +
    (r.scan_hash ? `<code>firma ${esc(r.scan_hash)} · ts ${r.scan_timestamp}</code>` : `<code>sin firma: el motor solo firma planes validados</code>`);
  stage.watch(box.querySelector(".stamp i"));
  $("register").onclick = async () => {
    try { await source.register(r.scan_id); state.registered.add(r.scan_id); sound("confirm", 8000); }
    catch (e) { fail(e.message); }
    refreshStatus(); loadRadar();
  };
  tick();
}
if (typeof module !== "undefined") module.exports = { levelsOf };
