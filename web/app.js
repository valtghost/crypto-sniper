"use strict";
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v) => (v == null || v === "" ? "–" : Number(v).toLocaleString("en-US", { maximumSignificantDigits: 6 }));
const hhmmss = (s) => [s / 3600, (s % 3600) / 60, s % 60].map((x) => String(Math.floor(x)).padStart(2, "0")).join(":");
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

const LAYERS = [["ema20", "EMA20", "--blue"], ["ema50", "EMA50", "--violet"], ["fvg", "FVG", "--amber"], ["ote", "OTE", "--green"],
  ["liq", "Liquidez", "--dim"], ["entry", "Entrada", "--text"], ["sl", "SL", "--red"], ["tp", "TP", "--green"]];
const state = { scan: null, status: null, tf: "15", symbol: "BTCUSDT", candles: [], view: { count: 110, offset: 0 },
  mouse: null, on: Object.fromEntries(LAYERS.map((l) => [l[0], true])), blockUntil: 0, registered: false, scanning: false };

async function api(path, body) {
  const res = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json", "X-Sniper": "1" }, body: JSON.stringify(body) } : {});
  const data = await res.json();
  if (data && data.error) throw new Error(data.error);
  return data;
}
function alertMsg(text) { $("alert").hidden = !text; $("alert").textContent = text || ""; }
function setState(cls, text) { $("state").className = "state " + cls; $("stateText").textContent = text; }
const budget = () => Math.max(1, Number($("budget").value) || 200);

/* ---------- estado, reloj y protecciones ---------- */
async function refreshStatus() {
  try {
    state.status = await api("/api/status?budget=" + budget());
  } catch (e) { alertMsg("Sin conexión con el servidor local: " + e.message); return; }
  const { session, protections, trades, stats } = state.status;
  $("g7").textContent = session.allowed ? "G7 VENTANA ACTIVA" : "G7 EN ESPERA";
  $("g7").className = "pill " + (session.allowed ? "ok" : "wait");
  $("g7").title = session.label;
  $("g7next").textContent = session.allowed ? session.label : session.next_window ? "próxima: " + session.next_window.text.split(" (en")[0] : "";
  state.blockUntil = protections.blocks.length ? Date.now() + Math.max(...protections.blocks.map((b) => b.seconds)) * 1000 : 0;
  state.blockReason = protections.blocks.map((b) => b.reason).join(" ");
  $("counter").textContent = `${protections.signals_24h}/${protections.max_signals} señales en 24 h`;
  $("stats").textContent = stats.closed ? `${stats.closed} cerradas · winrate ${stats.winrate_pct}% · P&L simulado ${stats.total_pnl_usdt} USDT` : "Sin operaciones cerradas todavía.";
  renderJournal(trades);
  tick();
}
function tick() {
  const lima = new Date(Date.now() - 5 * 3600e3);
  $("clock").textContent = lima.toISOString().slice(11, 19);
  const left = Math.ceil((state.blockUntil - Date.now()) / 1000);
  const btn = $("register");
  if (left > 0) alertMsg(`PROTECCIÓN ACTIVA — ${state.blockReason} Desbloqueo en ${hhmmss(left)}`);
  else if (state.blockUntil) { state.blockUntil = 0; alertMsg(""); refreshStatus(); }
  if (!btn) return;
  const r = state.scan, age = r && r.scan_timestamp ? Date.now() / 1000 - r.scan_timestamp : 0;
  const expired = age > state.status.rules.hash_max_age_min * 60;
  btn.disabled = !r.validated || left > 0 || expired || state.registered;
  btn.textContent = state.registered ? "Registrado como PENDING" : left > 0 ? `Bloqueado ${hhmmss(left)}` :
    !r.validated ? "Registro deshabilitado (no validado)" : expired ? "Firma caducada: vuelve a escanear" : "Registrar en bitácora";
}

/* ---------- escaneo ---------- */
async function scan() {
  state.scanning = true; $("scan").disabled = true; alertMsg("");
  setState("scanning", "HOLD / ESCANEANDO…");
  try {
    const r = await api("/api/scan", { budget: budget() });
    if (r.blocked) { setState("blocked", "BLOQUEADO"); alertMsg(r.message); return; }
    state.scan = r; state.registered = false; state.symbol = r.symbol; state.view.offset = 0;
    state.candles = r.candles[state.tf];
    setState(r.validated ? "locked" : "reference", r.validated ? "VALIDADO — LISTO PARA DISPARAR" : "SOLO REFERENCIA");
    renderReport(r);
  } catch (e) { setState("blocked", "ERROR DE ESCANEO"); alertMsg(e.message); }
  finally { state.scanning = false; $("scan").disabled = false; draw(); refreshStatus(); }
}

/* ---------- informe ---------- */
function renderReport(r) {
  const a = r.analysis, i = r.intel, lp = a.leverage_pump;
  $("report").hidden = false;
  $("symbol").textContent = r.symbol;
  $("scoreNum").textContent = r.score;
  $("scoreNum").className = r.score >= 80 ? "up" : "down";
  $("verdict").textContent = r.verdict;
  $("scoreRows").innerHTML = r.score_rows.map((x) => `<tr title="${esc(x.detail)}"><td>${esc(x.criterion)}</td><td>${x.points}/${x.max}</td></tr>`).join("");
  $("gates").innerHTML = r.gates.map((g) => `<tr><td>${g.id}</td><td class="${g.status}">${g.status}</td><td>${esc(g.name)}<div class="dim">${esc(g.detail)}</div></td></tr>`).join("");

  const cal = i.calendar.upcoming[0], ul = i.unlocks || {};
  const rows = [
    ["Tendencia 4H", `${a.trend_4h} — ${a.trend_4h_detail.reason || ""}`],
    ["Precio / ATR 15m", `${num(a.current_price)} / ${num(a.atr_15m)}`],
    ["RVOL / funding", `${a.rvol_15m} / ${a.funding_current_pct}%`],
    ["Riesgo de barrida", `${a.sweep_risk.risk_level} — ${(a.sweep_risk.notes || []).join(" ")}`],
    ["Open interest", `${lp.oi_value_usdt ? (lp.oi_value_usdt / 1e6).toFixed(1) + " M USDT" : "sin dato"} (${(lp.oi_exchanges || []).join(", ")}) · ${lp.level}`],
    ["Calendario macro", (i.calendar.ok ? "" : "NO VERIFICADO · ") + (cal ? `${cal.name} en ${Math.floor(cal.minutes / 60)} h ${cal.minutes % 60} min (${cal.time_lima})` : "sin eventos próximos en el feed")],
    ["Noticias del activo", `${i.news.asset_items.length} titulares, ${i.news.adverse.length} adversos` + (i.news.asset_items.length ? ": " + i.news.asset_items.slice(0, 3).map((n) => n.title).join(" · ") : "")],
    ["Desbloqueos", !ul.covered ? "sin cobertura en DefiLlama (no bloquea)" : ul.events.length ? `próximo en ${ul.next_hours} h` : "ninguno en 7 días"],
  ];
  $("context").innerHTML = rows.map((x) => `<dt>${esc(x[0])}</dt><dd>${esc(x[1])}</dd>`).join("");

  renderMonteCarlo(r.simulation);
  renderTicket(r);
}

function renderTicket(r) {
  const box = $("ticket"), p = r.plan, k = r.risk;
  box.className = "panel ticket " + (r.validated ? "valid" : "ref");
  const stamp = `<div class="stamp ${r.validated ? "up" : ""}">${r.validated ? "◎ OBJETIVO VALIDADO" : "SOLO REFERENCIA — NO EJECUTAR"}</div>`;
  if (!p.available || !k || !k.direction) {
    box.innerHTML = stamp + `<p>Sin plan para ${esc(r.symbol)}: ${esc(p.reason || (k && k.rejection_reason) || "no hay confluencia")}.</p><button id="register" disabled></button>`;
    return tick();
  }
  const cell = (t, v, cls = "") => `<div><span class="dim">${t}</span><b class="${cls}">${v}</b></div>`;
  box.innerHTML = stamp + `<div class="cells">` +
    cell("Par · dirección", `${esc(r.symbol)} ${k.direction}`, k.direction) +
    cell("Entrada (limit)", num(p.entry)) + cell("Stop Loss", num(k.sl_used), "down") + cell("Take Profit", num(p.tp), "up") +
    cell("Posición", `${num(k.position_size_usdt)} USDT`) + cell("Cantidad", `${num(k.position_size_usdt / p.entry)} ${esc(r.symbol.replace("USDT", ""))}`) +
    cell("Margen", `${num(k.margin_used_usdt)} USDT`) + cell("Apalancamiento", esc(k.recommended_leverage)) +
    cell("Ganancia potencial", `+${k.potential_profit_usdt} USDT`, "up") + cell("Pérdida potencial", `-${k.max_loss_usdt} USDT`, "down") +
    cell("Ganancia/riesgo", esc(k.risk_reward_ratio)) + cell("Temporalidad", `15m · contexto 4H`) +
    `</div><p class="dim">Vigencia de la orden: ${k.expiry_candles_15m} velas de 15m. Cifras sin comisiones ni funding.</p>` +
    `<button id="register" class="primary"></button> ` +
    (r.scan_hash ? `<code>firma ${esc(r.scan_hash)} · ts ${r.scan_timestamp}</code>` : `<code>sin firma: el motor solo firma planes validados</code>`);
  $("register").onclick = async () => {
    try { await api("/api/register", { scan_id: r.scan_id }); state.registered = true; }
    catch (e) { alertMsg(e.message); }
    refreshStatus();
  };
  tick();
}

function renderJournal(trades) {
  const btn = (act, id, label) => `<button data-act="${act}" data-id="${esc(id)}">${label}</button>`;
  $("journal").innerHTML = !trades.length ? "<tr><td class='dim'>Bitácora vacía. Nada se registra solo.</td></tr>" :
    "<tr><th>#</th><th>Par</th><th>Lado</th><th>Entrada</th><th>SL</th><th>TP</th><th>Estado</th><th>P&L</th><th></th></tr>" +
    trades.map((t) => `<tr><td>${esc(t.id)}</td><td>${esc(t.symbol)}</td><td class="${esc(t.direction)}">${esc(t.direction)}</td><td>${num(t.entry)}</td><td>${num(t.sl)}</td><td>${num(t.tp)}</td>
      <td>${esc(t.status)} ${esc(t.result)}</td><td>${esc(t.pnl_usdt)}</td><td>${t.status === "PENDING" ? btn("fill", t.id, "Ejecutada") + " " + btn("cancel", t.id, "Cancelar") : t.status === "OPEN" ? btn("close", t.id, "Cerrar") : ""}</td></tr>`).join("");
}
$("journal").onclick = async (ev) => {
  const b = ev.target.closest("button[data-act]");
  if (!b) return;
  const body = { id: Number(b.dataset.id) };
  if (b.dataset.act === "close") { body.exit = prompt("Precio de salida (simulado):"); if (!body.exit) return; }
  try { await api("/api/trade/" + b.dataset.act, body); } catch (e) { alertMsg(e.message); }
  refreshStatus();
};

/* ---------- canvas ---------- */
function fit(cv) {
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  cv.width = w * dpr; cv.height = h * dpr;
  const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.font = "11px ui-monospace,Consolas,monospace";
  return [g, w, h];
}
function line(g, x1, y1, x2, y2, color, dash = []) {
  g.strokeStyle = color; g.setLineDash(dash); g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); g.setLineDash([]);
}
function ema(values, n) {
  if (values.length < n) return values.map(() => null);
  const k = 2 / (n + 1);
  let e = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
  return values.map((v, i) => (i < n - 1 ? null : i === n - 1 ? e : (e = v * k + e * (1 - k))));
}

function draw() {
  const [g, W, H] = fit($("chart"));
  const all = state.candles;
  if (!all.length) return;
  const count = Math.min(state.view.count, all.length);
  state.view.offset = Math.max(0, Math.min(state.view.offset, all.length - count));
  const start = all.length - count - state.view.offset, vis = all.slice(start, start + count);
  const r = state.scan && state.scan.symbol === state.symbol ? state.scan : null;
  const a = r && r.analysis, plan = r && r.plan.available ? r.plan : null;
  const levels = plan ? { entry: plan.entry, sl: (r.risk && r.risk.sl_used) || plan.sl, tp: plan.tp } : {};

  let lo = Math.min(...vis.map((c) => c.low)), hi = Math.max(...vis.map((c) => c.high));
  for (const k in levels) if (state.on[k]) { lo = Math.min(lo, levels[k]); hi = Math.max(hi, levels[k]); }
  const pad = (hi - lo) * 0.06 || 1; lo -= pad; hi += pad;
  const R = 74, B = 20, pw = W - R, ph = H - B, step = pw / (count + 4);
  const x = (i) => i * step + step / 2, y = (p) => ((hi - p) / (hi - lo)) * ph, price = (py) => hi - (py / ph) * (hi - lo);

  for (let i = 0; i <= 5; i++) {
    const p = lo + ((hi - lo) * i) / 5;
    line(g, 0, y(p), pw, y(p), css("--line"));
    g.fillStyle = css("--dim"); g.fillText(num(p), pw + 6, Math.max(10, y(p) + 4));
  }
  g.save(); g.beginPath(); g.rect(0, 0, pw, ph); g.clip();
  const zone = (bottom, top, color, label) => {
    g.fillStyle = color + "22"; g.fillRect(0, y(top), pw, Math.max(1, y(bottom) - y(top)));
    g.fillStyle = color; g.fillText(label, 6, y(top) + 12);
  };
  if (a && state.on.ote && a.fibonacci_15m_40candles.ote_zone) zone(...a.fibonacci_15m_40candles.ote_zone, css("--green"), "OTE 0.618–0.786");
  if (a && state.on.fvg) for (const f of state.tf === "15" ? a.unmitigated_fvgs_15m : a.unmitigated_fvgs_4h) zone(f.bottom, f.top, css("--amber"), "FVG");
  if (a && state.on.liq) {
    const liq = state.tf === "15" ? a.liquidity_15m : a.liquidity_4h;
    for (const [key, tag] of [["equal_highs", "EQH"], ["equal_lows", "EQL"]]) for (const l of liq[key]) {
      line(g, 0, y(l.level), pw, y(l.level), css("--dim"), [2, 4]); g.fillStyle = css("--dim"); g.fillText(tag, pw - 30, y(l.level) - 3);
    }
  }
  vis.forEach((c, i) => {
    const col = css(c.close >= c.open ? "--green" : "--red");
    line(g, x(i), y(c.high), x(i), y(c.low), col);
    g.fillStyle = col; g.fillRect(x(i) - step * 0.32, y(Math.max(c.open, c.close)), Math.max(1, step * 0.64), Math.max(1, Math.abs(y(c.open) - y(c.close))));
  });
  const closes = all.map((c) => c.close);
  for (const [key, n, color] of [["ema20", 20, "--blue"], ["ema50", 50, "--violet"]]) {
    if (!state.on[key]) continue;
    const e = ema(closes, n).slice(start, start + count);
    g.strokeStyle = css(color); g.beginPath();
    e.forEach((v, i) => v != null && (i && e[i - 1] != null ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v))));
    g.stroke();
  }
  g.restore();
  for (const [k, label, color] of [["entry", "ENTRADA", "--text"], ["sl", "SL", "--red"], ["tp", "TP", "--green"]]) {
    if (!(k in levels) || !state.on[k]) continue;
    const py = y(levels[k]);
    line(g, 0, py, pw, py, css(color), r.validated ? [] : [8, 5]);
    g.fillStyle = css(color); g.fillRect(pw, py - 8, R, 16);
    g.fillStyle = css("--bg"); g.fillText(num(levels[k]), pw + 6, py + 4);
    g.fillStyle = css(color); g.fillText(label, pw - label.length * 7 - 40, py - 4);
  }
  // Mira: sigue al cursor; en reposo se fija sobre la entrada (objetivo) o la última vela.
  const m = state.mouse && state.mouse.x < pw && state.mouse.y < ph ? state.mouse : null;
  const cx = m ? m.x : x(count - 1), cy = m ? m.y : y(levels.entry ?? vis[count - 1].close);
  const col = css(r ? (r.validated ? "--green" : "--amber") : "--dim");
  line(g, 0, cy, pw, cy, col + "55"); line(g, cx, 0, cx, ph, col + "55");
  g.strokeStyle = col; g.lineWidth = 1.2;
  for (const radius of [9, 26]) { g.beginPath(); g.arc(cx, cy, radius, 0, Math.PI * 2); g.stroke(); }
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) line(g, cx + dx * 20, cy + dy * 20, cx + dx * 40, cy + dy * 40, col);
  g.lineWidth = 1;
  const stamp = (t) => new Date(t - 5 * 3600e3).toISOString().slice(5, 16).replace("T", " ");
  for (let i = 0; i < count; i += Math.ceil(110 / step)) { g.fillStyle = css("--dim"); g.fillText(stamp(vis[i].ts), x(i) - 30, H - 6); }
  if (m) {
    const i = Math.max(0, Math.min(count - 1, Math.floor(m.x / step))), c = vis[i];
    $("readout").textContent = `${stamp(c.ts)} Lima  O ${num(c.open)}  H ${num(c.high)}  L ${num(c.low)}  C ${num(c.close)}  · mira ${num(price(m.y))}`;
  }
}

function renderMonteCarlo(s) {
  if (!s || s.error) {
    $("mcStats").innerHTML = `<div class="dim">Sin simulación: ${esc((s && s.error) || "no hay plan calculable")}.</div>`;
    for (const id of ["curve", "hist"]) fit($(id));
    return;
  }
  const mc = s.monte_carlo, st = (t, v, cls = "") => `<div><b class="${cls}">${v}</b><span class="dim">${t}</span></div>`;
  $("mcStats").innerHTML = st("esperanza matemática", `${s.expected_R_monte_carlo} R`, s.expected_R_monte_carlo > 0 ? "up" : "down") +
    st("probabilidad TP", mc.prob_tp_pct + "%", "up") + st("probabilidad SL", mc.prob_sl_pct + "%", "down") +
    st("ninguno", mc.prob_neither_pct + "%") + st("TP de equilibrio", s.breakeven_prob_tp_pct + "%");
  let [g, W, H] = fit($("curve"));
  const top = Math.max(1, ...s.curve.map((p) => Math.max(p.tp_pct, p.sl_pct))), h = H - 16, last = s.curve[s.curve.length - 1].candle;
  for (const f of [0, 0.5, 1]) { const py = h - f * (h - 12); line(g, 0, py, W, py, css("--line")); g.fillStyle = css("--dim"); g.fillText((top * f).toFixed(0) + "%", 2, py - 2); }
  for (const [key, color] of [["tp_pct", "--green"], ["sl_pct", "--red"]]) {
    g.strokeStyle = css(color); g.lineWidth = 2; g.beginPath();
    s.curve.forEach((p, i) => { const px = (p.candle / last) * W, py = h - (p[key] / top) * (h - 12); i ? g.lineTo(px, py) : g.moveTo(px, py); });
    g.stroke();
  }
  g.fillStyle = css("--dim"); g.fillText(`${last} velas`, W - 58, H - 3);
  [g, W, H] = fit($("hist"));
  const max = Math.max(...s.histogram.map((b) => b.count)), bw = W / s.histogram.length, hh = H - 16;
  s.histogram.forEach((b, i) => {
    g.fillStyle = css(b.r_to <= 0 ? "--red" : "--green") + "aa";
    const bh = (b.count / max) * (hh - 4); g.fillRect(i * bw + 1, hh - bh, bw - 2, bh);
  });
  g.fillStyle = css("--dim"); g.fillText(s.histogram[0].r_from + " R", 0, H - 3); g.fillText(s.histogram[s.histogram.length - 1].r_to + " R", W - 52, H - 3);
}

/* ---------- interacción ---------- */
async function loadCandles() {
  if (state.scan && state.scan.symbol === state.symbol) state.candles = state.scan.candles[state.tf];
  else try { state.candles = await api(`/api/candles?symbol=${state.symbol}&tf=${state.tf}`); } catch (e) { alertMsg("Sin velas: " + e.message); }
  draw();
}
document.querySelectorAll("[data-tf]").forEach((b) => (b.onclick = () => {
  state.tf = b.dataset.tf; state.view.offset = 0;
  document.querySelectorAll("[data-tf]").forEach((o) => o.classList.toggle("on", o === b));
  loadCandles();
}));
for (const [key, label, color] of LAYERS) {
  const b = document.createElement("button");
  b.textContent = label; b.className = "on"; b.style.setProperty("--c", `var(${color})`); b.setAttribute("aria-pressed", "true");
  b.onclick = () => { state.on[key] = !state.on[key]; b.classList.toggle("on"); b.setAttribute("aria-pressed", state.on[key]); draw(); };
  $("toggles").appendChild(b);
}
const cv = $("chart");
let dragX = null;
cv.onpointerdown = (e) => { dragX = e.offsetX; cv.setPointerCapture(e.pointerId); };
cv.onpointerup = () => (dragX = null);
cv.onpointerleave = () => { state.mouse = null; draw(); };
cv.onpointermove = (e) => {
  state.mouse = { x: e.offsetX, y: e.offsetY };
  if (dragX != null) {
    const moved = Math.trunc((e.offsetX - dragX) / ((cv.clientWidth - 74) / state.view.count));
    if (moved) { state.view.offset += moved; dragX = e.offsetX; }
  }
  draw();
};
cv.addEventListener("wheel", (e) => { e.preventDefault(); state.view.count = Math.max(30, Math.min(200, Math.round(state.view.count * (e.deltaY > 0 ? 1.12 : 0.89)))); draw(); }, { passive: false });
window.addEventListener("resize", () => { draw(); if (state.scan) renderMonteCarlo(state.scan.simulation); });
$("scan").onclick = scan;
$("budget").value = localStorage.getItem("sniper.budget") || 200;
$("budget").onchange = () => { localStorage.setItem("sniper.budget", budget()); refreshStatus(); };
setInterval(tick, 1000);
setInterval(refreshStatus, 60000);
setInterval(() => { if (!state.scan && !state.scanning) loadCandles(); }, 30000);
refreshStatus();
loadCandles();
