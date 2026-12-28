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

/* ---------- copiado para Bybit ---------- */
// Decimales del par: los que usan sus propias velas.
const decimalsOf = (candles) => Math.min(10, Math.max(0, ...(candles || []).flatMap((c) => [c.open, c.high, c.low, c.close])
  .map((v) => (Number(v).toFixed(10).replace(/0+$/, "").split(".")[1] || "").length)));
const cleanPrice = (v, d) => (d ? Number(v).toFixed(d) : String(Number(v)));   // sin separadores de miles
// Lo que va al portapapeles. El pack avisa cuando los niveles no son de un plan validado.
function copyText(x, symbol, d, what, practice) {
  if (what !== "pack") return cleanPrice(x[what], d);
  return [`${symbol} ${x.direction}`, `Entrada: ${cleanPrice(x.entry, d)}`, `Stop Loss: ${cleanPrice(x.sl, d)}`, `Take Profit: ${cleanPrice(x.tp, d)}`,
    ...(x.kind !== "valid" ? ["SOLO REFERENCIA (no validado)"] : practice ? ["SIM/PRÁCTICA (fuera de ventana)"] : [])].join("\n");
}
function mountCopy() {
  $("hud").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-copy],[data-size]"), r = state.scan;
    if (!b || !r) return;
    const s = b.dataset.size && positionFor(r).s;
    if (b.dataset.size && (!s || s.error)) return;
    const text = s ? sizeValues(s)[b.dataset.size] : copyText(levelsOf(r), r.symbol, decimalsOf(r.candles?.["15"] || state.candles), b.dataset.copy, r.practice);
    const label = b.firstElementChild, was = b.dataset.label;
    try { await navigator.clipboard.writeText(text); label.textContent = "Copiado"; sound("confirm", 8000); }
    catch { return modal({ title: "Copiar", html: `<label>Copia este texto<textarea readonly rows="5">${esc(text)}</textarea></label>`, ok: "Listo", cancel: "",
      ready: (f) => { const t = f.querySelector("textarea"); t.onfocus = () => t.select(); } }); }
    clearTimeout(b.timer);
    b.timer = setTimeout(() => (label.textContent = was), 1500);
  });
}

function renderHud(r) {
  const { x, s, budget: money } = positionFor(r), atr = r?.analysis.atr_15m, ok = s && !s.error;
  const cell = (t, v, sub, cls = "") => `<div><span class="dim">${t}</span><b class="${cls}">${v}</b><small>${sub}</small></div>`;
  const button = (attr, label, text) => `<button type="button" ${attr} data-label="${text}" data-sound="result" aria-label="Copiar ${label}"><span>${text}</span></button>`;
  let html = `<p><b>${x.label}</b> <span class="dim">${esc(["", r && x.entry ? `para ${num(money)} USDT` : "", x.note].filter((t, i) => !i || t).join(" · "))}</span></p>`;
  if (x.entry != null) {
    html += `<div class="hud-cells">` + cell("Entrada", num(x.entry), `<span class="${esc(x.direction)}">${esc(x.direction)}</span>`) +
      cell("Stop Loss", num(x.sl), `<span class="down">${ok ? "−" + round2(s.loss) + " USDT" : "—"}</span>`, "down") +
      cell("Take Profit", num(x.tp), `<span class="up">${ok ? "+" + round2(s.gain) + " USDT" : "—"}</span>`, "up") +
      cell("R:R neto", ok ? `1:${s.rr.toFixed(2)}` : "—", `bruto 1:${num(x.rr)}` + (atr ? ` · SL ${(Math.abs(x.entry - x.sl) / atr).toFixed(1)}× ATR` : "")) + "</div>";
    if (ok) {
      const v = sizeValues(s), base = esc(r.symbol.replace("USDT", ""));
      const exec = (key, label, shown) => `<div><span class="dim">${label}</span><b>${shown}</b>${button(`data-size="${key}"`, label, "Copiar")}</div>`;
      html += `<div class="hud-exec">` + exec("margin", "Margen (USDT)", num(v.margin)) + exec("leverage", "Apalancamiento", v.leverage + "x") +
        exec("qty", "Cantidad", `${num(v.qty)} ${base}`) + "</div>" +
        `<p class="fee">Comisión Bybit: <b>${round2(s.feeWin)}</b> USDT en TP · <b>${round2(s.feeLoss)}</b> USDT en SL</p>` +
        sizeWarnings(r, s, money).map((t) => `<p class="dim">${esc(t)}</p>`).join("");
    } else html += `<p class="dim">${esc(s.error)}</p>`;
    html += `<div class="copy">` + [["entry", "Entrada"], ["sl", "SL"], ["tp", "TP"], ["pack", "Pack Bybit"]].map(([k, t]) => button(`data-copy="${k}"`, t, t)).join("") + "</div>";
  }
  if (renderHud.html !== html) $("hud").innerHTML = renderHud.html = html;
  $("hud").className = "hud " + x.kind;
}

function renderTicket(r) {
  const box = $("ticket"), title = "<h3>Ficha de tiro</h3>";
  renderHud(r);
  box.className = "panel ticket " + (r?.validated ? "valid" : "ref");
  if (!r) { box.innerHTML = title + "<p class='dim'>Sin escaneo todavía. La ficha se llena sola al analizar un par.</p>"; return; }
  const p = r.plan, k = r.risk;
  const stamp = title + `<div class="stamp ${r.validated ? (r.practice ? "warn" : "up") : ""}">${r.validated ? (r.practice ? "<i>◎</i> VALIDADO · SIM/PRÁCTICA" : "<i>◎</i> OBJETIVO VALIDADO") : "SOLO REFERENCIA — NO EJECUTAR"}${r.stale ? " · DATOS EN CACHÉ" : ""}</div>` +
    (r.session_tag ? `<p class="dim session">Sesión ${esc(r.session_tag)}${r.size_factor < 1 ? ` · tamaño sugerido ${r.size_factor * 100} %` : ""}</p>` : "");
  if (!planOk(r)) {
    box.innerHTML = stamp + `<p>Sin plan para ${esc(r.symbol)}: ${esc(p.reason || (k && k.rejection_reason) || "no hay confluencia")}.</p>` +
      (r.reference?.available ? "<p class='dim'>Los niveles teóricos solo orientan: no están firmados ni se pueden registrar.</p>" : "") + `<button id="register" data-magnet disabled><span></span></button>`;
    return tick();
  }
  const cell = (t, v, cls = "") => `<div><span class="dim">${t}</span><b class="${cls}">${v}</b></div>`;
  box.innerHTML = stamp + `<div class="cells">` +
    cell("Par · dirección", `${esc(r.symbol)} ${k.direction}`, k.direction) +
    cell("Temporalidad", `15m · 4H`) +
    `</div><p class="dim">Entrada limit, vigente ${k.expiry_candles_15m} velas de 15m. Margen, cantidad y comisiones: en el panel anclado.</p>` +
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
if (typeof module !== "undefined") module.exports = { levelsOf, decimalsOf, cleanPrice, copyText };
