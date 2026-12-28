"use strict";
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v) => (v == null || v === "" ? "–" : Number(v).toLocaleString("en-US", { maximumSignificantDigits: 6 }));
const hhmmss = (s) => [s / 3600, (s % 3600) / 60, s % 60].map((x) => String(Math.floor(x)).padStart(2, "0")).join(":");
const colours = new Map();   // colores ya leídos; se vacía al cambiar de tema (repaint)
const css = (n) => colours.get(n) || colours.set(n, getComputedStyle(document.documentElement).getPropertyValue(n).trim()).get(n);
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* cuota llena: se omite la caché */ } },
};

const LAYERS = [["ema20", "EMA20", "--info"], ["ema50", "EMA50", "--aux"], ["fvg", "FVG", "--warn"], ["ote", "OTE", "--up"],
  ["liq", "Liquidez", "--dim"], ["entry", "Entrada", "--text"], ["sl", "SL", "--down"], ["tp", "TP", "--up"]];
const state = { scan: null, status: null, tf: "15", symbol: "BTCUSDT", candles: [], view: { count: window.innerWidth < 640 ? 60 : 110, offset: 0 },
  mouse: null, on: Object.fromEntries(LAYERS.map((l) => [l[0], true])), blockUntil: 0, blockReason: "", scanning: false, wanted: undefined,
  registered: new Set(), radar: null,
  clock: ["strict", "weighted", "free"].includes(localStorage.getItem("sniper.clock")) ? localStorage.getItem("sniper.clock") : "weighted",
  full: localStorage.getItem("sniper.fullSize") === "1" };
let source = null, fadeTf = false;

const budget = () => Math.max(1, Number($("budget").value) || 200);
function alertMsg(text) { $("alert").hidden = !text; $("alert").textContent = text || ""; }
// Error de algo que acaba de pedir el usuario: además del aviso, suena.
function fail(text) { alertMsg(text); sound("alert", 8000); }
function offline(text) { $("offline").hidden = !text; $("offline").textContent = text || ""; }
function offlineSince(ts) {
  offline("Datos en caché / sin conexión" + (ts ? ` — guardados hace ${Math.max(1, Math.round((Date.now() - ts) / 60000))} min.` : " — no hay datos guardados todavía.") +
    " No se puede registrar nada con datos antiguos.");
}
function setState(cls, text) { $("state").className = "state " + cls; $("stateText").textContent = text; }

/* ---------- reloj y protecciones ---------- */
const lima = () => new Date(Date.now() - 5 * 3600e3);
const sessionLocal = () => windowAt(Date.now()).open;   // solo para el reloj: G7 lo decide el motor
function tick() {
  const put = (el, text) => { if (el.textContent !== text) el.textContent = text; };   // solo lo que cambia
  put($("clock"), lima().toISOString().slice(11, 19));
  const open = sessionLocal();
  put($("g7"), state.clock === "free" ? "MODO LIBRE" : open ? "G7 VENTANA ACTIVA" : state.clock === "strict" ? "G7 EN ESPERA" : "FUERA DE VENTANA");
  const g7 = "pill " + (open && state.clock !== "free" ? "ok" : "wait");
  if ($("g7").className !== g7) $("g7").className = g7;
  renderPatience();
  const left = Math.ceil((state.blockUntil - Date.now()) / 1000);
  if (left > 0) alertMsg(`PROTECCIÓN ACTIVA — ${state.blockReason} Desbloqueo en ${hhmmss(left)}`);
  else if (state.blockUntil) { state.blockUntil = 0; alertMsg(""); refreshStatus(); }
  const btn = $("register"), r = state.scan;
  if (!btn || !r) return;
  const expired = r.scan_timestamp && Date.now() / 1000 - r.scan_timestamp > (state.status?.rules.hash_max_age_min || 30) * 60;
  const done = state.registered.has(r.scan_id);
  const off = !r.validated || r.stale || !source || !state.status || left > 0 || expired || done;
  if (btn.disabled !== off) btn.disabled = off;
  put(btn.firstElementChild, done ? "Registrado como PENDING" : left > 0 ? `Bloqueado ${hhmmss(left)}` :
    !r.validated ? "Registro deshabilitado (no validado)" : r.stale || expired ? "Datos antiguos: vuelve a escanear" : "Registrar en bitácora");
}
let asked = 0, busy = 0;   // busy: hay una fila borrándose; la lista no se repinta hasta que termine
async function refreshStatus() {
  if (!source || busy) return;
  const turn = ++asked;
  let status;
  try { status = await source.status(budget()); } catch (e) { if (turn === asked) alertMsg("No se pudo leer la bitácora: " + e.message); return; }
  if (turn !== asked || busy) return;   // respuesta anterior a un cambio más reciente
  state.status = status;
  const { protections, trades, stats } = state.status;
  state.blockUntil = protections.blocks.length ? Date.now() + Math.max(...protections.blocks.map((b) => b.seconds)) * 1000 : 0;
  state.blockReason = protections.blocks.map((b) => b.reason).join(" ");
  $("counter").textContent = `${protections.signals_24h}/${protections.max_signals} señales en 24 h`;
  // Cada sesión por separado: mezclarlas taparía cuál de las dos funciona.
  const by = Object.entries(state.status.session_stats || {}).filter(([, s]) => s.closed);
  $("stats").innerHTML = by.length ? by.map(([tag, s]) => `<div><b>${esc(tag)}</b> ${s.closed} cerradas · winrate ${s.winrate_pct}% · esperanza ${s.expectancy_r} R · P&amp;L simulado ${s.pnl_usdt} USDT</div>`).join("") :
    stats.closed ? "Operaciones cerradas sin sesión registrada." : "Sin operaciones cerradas todavía.";
  renderJournal(trades);
  tick();
}

/* ---------- radar y selección ---------- */
async function loadRadar() {
  if (!source) return;
  try { state.radar = await source.radar(); store.set("sniper.radar", { ts: Date.now(), radar: state.radar }); }
  catch (e) {
    const saved = store.get("sniper.radar");
    if (saved) state.radar = saved.radar;
    offlineSince(saved?.ts);
  }
  renderRadar(); checkNear();
}
function renderRadar() {
  if (!state.radar) { $("radar").innerHTML = "<span class='dim'>Radar sin datos.</span>"; return; }
  const list = [...state.radar.top];
  const picked = state.radar.universe.find((p) => p.symbol === state.symbol);
  if (picked && !list.some((p) => p.symbol === picked.symbol)) list.unshift(picked);
  renderList($("radar"), list.map((p) => ({ key: p.symbol, html: `<button class="coin ${p.symbol === state.symbol ? "on" : ""}" aria-pressed="${p.symbol === state.symbol}" data-magnet data-symbol="${esc(p.symbol)}">
    <b>${esc(p.symbol.replace("USDT", ""))} <small class="${p.change24h_pct >= 0 ? "up" : "down"}">${p.change24h_pct > 0 ? "+" : ""}${p.change24h_pct}%</small></b>
    <span>${p.in_journal ? "● En bitácora" : "○ Listo"} · rango ${p.range24h_pct}%</span>
    <span class="more ${p.funding_alert ? "flag" : ""}">funding ${p.fundingRate_pct}%${p.funding_alert ? " ⚠" : ""} · OI ${(p.openInterestValue / 1e6).toFixed(1)} M</span></button>` })));
  const options = state.radar.universe.map((p) => `<option value="${esc(p.symbol)}">`).join("");
  if (renderRadar.options !== options) $("universe").innerHTML = renderRadar.options = options;
}
function select(symbol) {
  state.symbol = symbol; state.picked = true; state.view.offset = 0; state.scan = null;
  $("symbol").textContent = symbol;
  if (document.body.dataset.tab === "journal") setTab("aim");
  renderRadar(); loadCandles();
  const saved = store.get("sniper.cache", {})[symbol];
  if (saved && Date.now() - saved.ts < 180000 && saved.result.budget_usdt === budget() && sameRules(saved.result)) return show(saved.result);
  clearReport(`Analizando ${symbol}…`);
  scan(symbol);
}
function clearReport(message) {
  state.scan = null; $("report").hidden = true; $("reportEmpty").hidden = false;
  renderTicket(null); renderFlow(null); renderSizing(null); renderPatience(); checkNear();
  $("headline").textContent = message; $("waiting").innerHTML = ""; $("next").textContent = "";
}

/* ---------- escaneo ---------- */
let shown = null;   // último análisis pintado: el mismo no vuelve a entrar
function show(r) {
  state.scan = r; state.symbol = r.symbol; state.candles = r.candles[state.tf];
  $("symbol").textContent = r.symbol;
  setState(r.validated ? "locked" : "reference", r.validated ? (r.practice ? "VALIDADO — SIM/PRÁCTICA" : "VALIDADO — LISTO PARA DISPARAR") : "SOLO REFERENCIA");
  const isNew = shown !== r;
  shown = r;
  renderReport(r); renderRadar(); draw(); renderPatience(); checkNear();
  if (!isNew) return;
  resetWhatIf(r);
  enter([$("headline"), ...$("waiting").children, $("next")]);
  enter($("report").children);
  for (const id of ["gates", "context"]) enter($(id).children);
  enter($("scoreRows").rows);
}
async function scan(symbol = null) {
  if (!source) return showCached(symbol || state.symbol);
  if (state.scanning) { state.wanted = symbol; return; }   // se analiza al terminar el escaneo en curso
  state.scanning = true; $("scan").disabled = true;
  setState("scanning", "HOLD / ESCANEANDO…"); eggScan(true);
  if (!state.scan) $("headline").textContent = "Analizando… puede tardar hasta un minuto.";
  try {
    const full = state.full, r = await source.scan(budget(), symbol, state.clock, full);
    if (r.blocked) { setState("blocked", "BLOQUEADO"); clearReport(r.message); }
    else {
      r.live = true; r.at = Date.now(); r.full = full;
      logScan(r);
      const cache = store.get("sniper.cache", {});
      cache[r.symbol] = { ts: Date.now(), result: r };
      store.set("sniper.cache", Object.fromEntries(Object.entries(cache).sort((a, b) => b[1].ts - a[1].ts).slice(0, 5)));
      if (!sameRules(r)) { if (state.wanted === undefined) state.wanted = symbol; }   // cambiaron las reglas a mitad
      else if (state.wanted === undefined) { offline(""); show(r); }
    }
  } catch (e) {
    setState("blocked", "ERROR DE ESCANEO");
    fail(e.message);
    showCached(symbol || state.symbol);
  } finally {
    state.scanning = false; $("scan").disabled = false; eggScan(false);
    if (state.wanted !== undefined) { const next = state.wanted; state.wanted = undefined; scan(next); }
    else refreshStatus();
  }
}
function showCached(symbol) {
  const cache = store.get("sniper.cache", {});
  const saved = cache[symbol] || Object.values(cache).sort((a, b) => b.ts - a.ts)[0];
  offlineSince(saved?.ts);
  if (saved) show({ ...saved.result, stale: true });
  else clearReport("Sin conexión y sin análisis guardado.");
}

/* ---------- reglas del reloj ---------- */
const sameRules = (r) => r.clock_mode === state.clock && !!r.full === state.full;
const CLOCK_NOTES = {
  strict: "Fuera de la ventana de Lima (L-V 07:30–11:30 y 19:00–22:00) nada se valida.",
  weighted: "En ventana suma 5 puntos. Fuera se exige 90, solape FVG/OTE y R:R 1:2.5, a medio tamaño (SIM/PRÁCTICA).",
  free: "Solo referencia: analiza a cualquier hora, pero nada se valida ni se registra.",
};
function mountClock() {
  const paintClock = () => {
    pickSeg($("clockMode"), $("clockMode").querySelector(`[data-clock="${state.clock}"]`));
    $("clockNote").textContent = CLOCK_NOTES[state.clock];
    $("fullSizeBox").hidden = state.clock !== "weighted";
    $("fullSize").checked = state.full;
  };
  const changed = () => {
    localStorage.setItem("sniper.clock", state.clock); localStorage.setItem("sniper.fullSize", state.full ? "1" : "0");
    paintClock(); tick(); checkNear();
    if (!state.scan) return;
    setState("idle", "HOLD — EN ESPERA"); clearReport("Cambiaste las reglas del reloj: vuelve a escanear.");
  };
  for (const b of $("clockMode").querySelectorAll("[data-clock]")) b.onclick = () => { if (state.clock !== b.dataset.clock) { state.clock = b.dataset.clock; changed(); } };
  $("fullSize").onchange = () => { state.full = $("fullSize").checked; changed(); };
  paintClock();
}

/* ---------- informe ---------- */
function renderReport(r) {
  const a = r.analysis, i = r.intel, lp = a.leverage_pump, sum = summarize(r);
  $("report").hidden = false; $("reportEmpty").hidden = true;
  $("headline").textContent = sum.headline;
  const TOP = 4, rest = sum.items.length - TOP;
  $("waiting").innerHTML = sum.items.slice(0, TOP).map((x) => `<li><b>${esc(x.tag)}</b> ${esc(x.text)}</li>`).join("") +
    (rest > 0 ? `<li><button data-go="analysis" data-sound="nav">y ${rest} más en el análisis</button></li>` : "");
  $("next").textContent = "Siguiente hito: " + sum.next;
  $("scoreNum").textContent = r.score;
  const min = r.min_score || 80;
  $("minScore").textContent = min;
  $("scoreNum").className = r.score >= min ? "up" : "down";
  $("scoreBar").classList.toggle("pass", r.score >= min);
  $("scoreBar").classList.toggle("min90", min === 90);
  $("scoreBar").setAttribute("aria-valuenow", r.score);
  fillBar($("scoreBar"), r.score / 100);
  $("verdict").textContent = r.verdict;
  $("scoreRows").innerHTML = r.score_rows.map((x) => `<tr><td>${esc(x.criterion)}<div class="detail dim">${esc(x.detail)}</div></td><td>${x.points}/${x.max}</td></tr>`).join("");
  const tech = !document.body.classList.contains("simple");
  $("gates").innerHTML = r.gates.map((g) => {
    const level = gateLevel(g, r), [title, what] = GATES[g.id] || [g.name, ""];
    return `<div class="gate"><div class="top"><span class="lvl ${level}"><i></i>${level}</span><span><b>${g.id}</b> <span class="plain">${esc(title)}</span><span class="tech">${esc(g.name)}</span></span></div>
      <p class="plain dim">${esc(level === "FALTA" ? waitFor(g, r) : what)}</p><details ${tech ? "open" : ""}><summary>Ver detalle técnico</summary>${esc(g.detail)}</details></div>`;
  }).join("");

  const cal = i.calendar.upcoming[0], ul = i.unlocks || {};
  const rows = [
    ["trend", "Tendencia 4H", `${a.trend_4h} — ${a.trend_4h_detail.reason || ""}`],
    ["price", "Precio / ATR 15m", `${num(a.current_price)} / ${num(a.atr_15m)}`],
    ["volume", "Volumen relativo / funding", `${a.rvol_15m} / ${a.funding_current_pct}%`],
    ["sweep", "Riesgo de barrida", `${a.sweep_risk.risk_level} — ${(a.sweep_risk.notes || []).join(" ")}`],
    ["oi", "Open interest", `${lp.oi_value_usdt ? (lp.oi_value_usdt / 1e6).toFixed(1) + " M USDT" : "sin dato"} (${(lp.oi_exchanges || []).join(", ")}) · ${lp.level}`],
    ["calendar", "Calendario macro", (i.calendar.ok ? "" : "NO VERIFICADO · ") + (cal ? `${cal.name} en ${Math.floor(cal.minutes / 60)} h ${cal.minutes % 60} min (${cal.time_lima})` : "sin eventos próximos en el feed")],
    ["news", "Noticias del activo", `${i.news.asset_items.length} titulares, ${i.news.adverse.length} adversos` + (i.news.asset_items.length ? ": " + i.news.asset_items.slice(0, 3).map((n) => n.title).join(" · ") : "")],
    ["unlock", "Desbloqueos de tokens", !ul.covered ? "sin cobertura en DefiLlama (no bloquea)" : ul.events.length ? `próximo en ${ul.next_hours} h` : "ninguno en 7 días"],
  ];
  $("context").innerHTML = rows.map(([k, title, value]) => `<div><small>${esc(title)}</small>${esc(value)}<em class="plain">Qué significa para ti: ${esc(METRICS[k])}</em></div>`).join("");

  renderMonteCarlo(r);
  renderTicket(r);
  renderFlow(r); renderSizing(r);
}

/* ---------- bitácora, respaldo y sincronización ---------- */
function renderJournal(trades) {
  const hold = (act, t, label, done) => `<button class="hold" data-act="${act}" data-id="${esc(t.id)}" data-magnet title="Mantén pulsado para ${label.toLowerCase()}" aria-label="${label} #${esc(t.id)} ${esc(t.symbol)} (mantener pulsado)">${holdHtml(label, done)}</button>`;
  const btn = (act, id, label) => `<button data-act="${act}" data-id="${esc(id)}" data-magnet ${act === "fill" ? 'data-sound="result"' : ""}><span>${label}</span></button>`;
  renderList($("journal"), !trades.length ? [{ key: "vacia", html: "<p class='dim'>Bitácora vacía. Nada se registra solo.</p>" }] :
    trades.map((t) => ({ key: t.symbol + t.date, html: `<div class="row">${t.deletable ? `<span class="grip" title="Arrastra a la papelera" aria-hidden="true">⠿</span>` : ""}<b>#${esc(t.id)} ${esc(t.symbol)}</b><span class="${esc(t.direction)}">${esc(t.direction)}</span><span class="dim">${esc(t.tag || "")}</span>
      <span>entrada ${num(t.entry)}</span><span>SL ${num(t.sl)}</span><span>TP ${num(t.tp)}</span><span>${esc(t.status)} ${esc(t.result)} ${t.pnl_usdt ? esc(t.pnl_usdt) + " USDT" : ""}</span>
      <span>${t.status === "PENDING" ? btn("fill", t.id, "Ejecutada") + " " + hold("cancel", t, "Cancelar", "Cancelada") : t.status === "OPEN" ? btn("close", t.id, "Cerrar") : t.deletable ? hold("delete", t, "Eliminar", "Eliminado") : ""}</span></div>` })));
}
$("journal").onclick = async (ev) => {
  const b = ev.target.closest("button[data-act]:not(.hold)");
  if (!b || !source) return;
  let exit;
  if (b.dataset.act === "close") {
    exit = await modal({ title: "Cerrar operación", ok: "Cerrar operación", result: true, value: (f) => f.querySelector("input").value,
      html: `<label>Precio de salida (simulado)<input type="number" inputmode="decimal" step="any" min="0.000000000001" required autocomplete="off" data-error="Escribe un precio mayor que 0."></label>` });
    if (!exit) return;
  }
  try { await source.trade(b.dataset.act, Number(b.dataset.id), exit); sound("confirm", 8000); } catch (e) { fail(e.message); }
  refreshStatus(); loadRadar();
};
// Cancelar una PENDING y eliminar una fila: siempre tras mantener pulsado (o arrastrar a la papelera). La regla la comprueba el motor.
async function applyHold(btn, byKey = true) {
  const { act, id } = btn.dataset, row = btn.closest(".row");
  if (!source) return delete btn.dataset.state;
  busy++;
  try {
    const res = await source.trade(act, Number(id));
    btn.dataset.state = "done"; sound("confirm", 8000);
    await new Promise((r) => setTimeout(r, 350));   // da tiempo a leer «Eliminado»
    if (act === "delete") { shatter(row, () => row.remove()); offerUndo(res.trade, byKey); }
  } catch (e) { delete btn.dataset.state; fail(e.message); }
  busy--; refreshStatus(); loadRadar();
}
async function dropRow(row) {
  const btn = row.querySelector("[data-act=delete]");
  if (!btn || !source) return;
  busy++;
  try { const res = await source.trade("delete", Number(btn.dataset.id)); row.remove(); offerUndo(res.trade); sound("confirm", 8000); }
  catch (e) { fail(e.message); }
  busy--; refreshStatus(); loadRadar();
}
function offerUndo(trade, focus) {
  const btn = toast(`#${trade.id} ${trade.symbol} eliminada`, "Deshacer", async () => {
    try { await source.restore(trade); sound("confirm", 8000); } catch (e) { fail("No se pudo deshacer: " + e.message); }
    refreshStatus(); loadRadar();
  });
  if (focus) btn.focus();
}
$("journal").addEventListener("hold", (e) => applyHold(e.target, e.detail.byKey));
$("journal").addEventListener("holdtip", (e) => journalMsg(e.target.title + " (1,5 s)."));
$("journal").addEventListener("holdask", async (e) => {
  const b = e.target, text = b.dataset.act === "delete" ? "Eliminar" : "Cancelar";
  if (await modal({ title: `${text} operación`, html: `<p>¿${text} la operación #${esc(b.dataset.id)}?</p>`, ok: text, cancel: "Volver", result: true })) applyHold(b);
});
$("journal").addEventListener("pointerdown", (e) => {
  const grip = e.target.closest(".grip"), row = grip?.closest(".row");
  if (row) dragToTrash(e, row.querySelector("b").textContent, () => dropRow(row));
});
const journalMsg = (t) => ($("journalMsg").textContent = t);
async function importData(data) {
  try {
    const res = await source.importJournal(data);
    journalMsg(`Importado: ${res.added} nuevas, ${res.updated} actualizadas.`); sound("confirm", 8000);
    refreshStatus(); loadRadar();
  } catch (e) { journalMsg("No se importó: " + e.message); sound("alert", 8000); }
}
const toB64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const pipe = async (bytes, transform) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer());

$("export").onclick = async () => {
  if (!source) return journalMsg("Sin fuente de datos.");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(await source.exportJournal(), null, 2)], { type: "application/json" }));
  a.download = `crypto-sniper-bitacora-${lima().toISOString().slice(0, 10)}.json`;
  a.click(); URL.revokeObjectURL(a.href);
};
$("import").onclick = () => $("file").click();
$("file").onchange = async () => {
  const f = $("file").files[0];
  $("file").value = "";
  if (!f || !source) return;
  try { await importData(JSON.parse(await f.text())); } catch { journalMsg("El archivo no es un JSON válido."); }
};
$("backup").onclick = async () => {   // los datos van en el fragmento (#), que no se envía a ningún servidor
  if (!source) return journalMsg("Sin fuente de datos.");
  const data = new TextEncoder().encode(JSON.stringify(await source.exportJournal()));
  const link = location.href.split("#")[0] + "#backup=" + toB64(await pipe(data, new CompressionStream("gzip")));
  try { await navigator.clipboard.writeText(link); journalMsg("Enlace copiado. Ábrelo en el otro dispositivo."); }
  catch {
    modal({ title: "Enlace de respaldo", html: `<label>Copia este enlace<input readonly value="${esc(link)}"></label>`, ok: "Listo", cancel: "",
      ready: (f) => { const i = f.querySelector("input"); i.onfocus = () => i.select(); } });
  }
};
async function readBackupLink() {
  if (!location.hash.startsWith("#backup=") || !source) return;
  const payload = location.hash.slice(8);
  history.replaceState(null, "", location.pathname + location.search);
  if (!await modal({ title: "Enlace de respaldo", html: "<p>¿Fusionar la bitácora de este enlace de respaldo con la de este dispositivo?</p>", ok: "Fusionar", result: true })) return;
  try { await importData(JSON.parse(new TextDecoder().decode(await pipe(fromB64(payload), new DecompressionStream("gzip"))))); }
  catch { journalMsg("El enlace de respaldo está dañado."); }
}

/* ---------- canvas ---------- */
let scale = 0;
const u = () => (scale ||= parseFloat(getComputedStyle(document.documentElement).fontSize) / 16);   // escala de la interfaz: textos y márgenes del canvas
function fit(cv, w = cv.clientWidth, h = cv.clientHeight) {
  const dpr = window.devicePixelRatio || 1, W = Math.floor(w * dpr), H = Math.floor(h * dpr), g = cv.getContext("2d");
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }   // del mismo tamaño: se borra sin reservar otra vez
  else { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H); }
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.font = `${11 * u()}px ui-monospace,Consolas,monospace`;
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

// El gráfico va en dos capas: velas y niveles se dibujan aparte solo cuando cambian (stale) y, al mover el ratón, se copian y se pinta la mira.
// Todo pasa por draw(): como mucho un dibujo por fotograma.
const base = document.createElement("canvas");
let stale = true, frame = 0, size = null, aim = null;
const schedule = () => { frame ||= requestAnimationFrame(paint); };
const draw = () => { stale = true; schedule(); };
new ResizeObserver(() => { size = null; draw(); }).observe($("chart"));
function paint() {
  cancelAnimationFrame(frame); frame = 0;
  size ||= [$("chart").clientWidth, $("chart").clientHeight];
  if (!size[0] || !size[1]) return;   // en otra pestaña: se dibuja al volver
  if (stale) { stale = false; aim = null; drawBase(); }
  const [g] = fit($("chart"), ...size);
  if (!aim) return;
  g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(base, 0, 0); g.restore();
  drawScope(g, aim);
}
function drawBase() {
  const [g, W, H] = fit(base, ...size), z = u();
  const all = state.candles;
  if (!all.length) return;
  const count = Math.min(state.view.count, all.length);
  state.view.offset = Math.max(0, Math.min(state.view.offset, all.length - count));
  const start = all.length - count - state.view.offset, vis = all.slice(start, start + count);
  const r = state.scan && state.scan.symbol === state.symbol ? state.scan : null;
  const a = r && r.analysis, shot = levelsOf(r), levels = shot.entry == null ? {} : { entry: shot.entry, sl: shot.sl, tp: shot.tp };   // los mismos del HUD

  let lo = Math.min(...vis.map((c) => c.low)), hi = Math.max(...vis.map((c) => c.high));
  for (const k in levels) if (state.on[k]) { lo = Math.min(lo, levels[k]); hi = Math.max(hi, levels[k]); }
  const pad = (hi - lo) * 0.06 || 1; lo -= pad; hi += pad;
  const R = 74 * z, B = 20 * z, pw = W - R, ph = H - B, step = pw / (count + 4);
  const x = (i) => i * step + step / 2, y = (p) => ((hi - p) / (hi - lo)) * ph, price = (py) => hi - (py / ph) * (hi - lo);

  for (let i = 0; i <= 5; i++) {
    const p = lo + ((hi - lo) * i) / 5;
    line(g, 0, y(p), pw, y(p), css("--line"));
    g.fillStyle = css("--dim"); g.fillText(num(p), pw + 6 * z, Math.max(10 * z, y(p) + 4 * z));
  }
  g.save(); g.beginPath(); g.rect(0, 0, pw, ph); g.clip();
  const zone = (bottom, top, color, label) => {
    g.fillStyle = color + "22"; g.fillRect(0, y(top), pw, Math.max(1, y(bottom) - y(top)));
    g.fillStyle = color; g.fillText(label, 6 * z, y(top) + 12 * z);
  };
  if (a && state.on.ote && a.fibonacci_15m_40candles.ote_zone) zone(...a.fibonacci_15m_40candles.ote_zone, css("--up"), "OTE 0.618–0.786");
  if (a && state.on.fvg) for (const f of state.tf === "15" ? a.unmitigated_fvgs_15m : a.unmitigated_fvgs_4h) zone(f.bottom, f.top, css("--warn"), "FVG");
  if (a && state.on.liq) {
    const liq = state.tf === "15" ? a.liquidity_15m : a.liquidity_4h;
    for (const [key, tag] of [["equal_highs", "EQH"], ["equal_lows", "EQL"]]) for (const l of liq[key]) {
      line(g, 0, y(l.level), pw, y(l.level), css("--dim"), [2, 4]); g.fillStyle = css("--dim"); g.fillText(tag, pw - 30 * z, y(l.level) - 3 * z);
    }
  }
  vis.forEach((c, i) => {
    const col = css(c.close >= c.open ? "--up" : "--down");
    line(g, x(i), y(c.high), x(i), y(c.low), col);
    g.fillStyle = col; g.fillRect(x(i) - step * 0.32, y(Math.max(c.open, c.close)), Math.max(1, step * 0.64), Math.max(1, Math.abs(y(c.open) - y(c.close))));
  });
  const closes = all.map((c) => c.close);
  for (const [key, n, color] of [["ema20", 20, "--info"], ["ema50", 50, "--aux"]]) {
    if (!state.on[key]) continue;
    const e = ema(closes, n).slice(start, start + count);
    g.strokeStyle = css(color); g.beginPath();
    e.forEach((v, i) => v != null && (i && e[i - 1] != null ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v))));
    g.stroke();
  }
  g.restore();
  for (const [k, label, color] of [["entry", "ENTRADA", "--text"], ["sl", "SL", "--down"], ["tp", "TP", "--up"]].map(([k, t, c]) => [k, shot.kind === "theory" ? t + " REF" : t, c])) {
    if (!(k in levels) || !state.on[k]) continue;
    const py = y(levels[k]);
    line(g, 0, py, pw, py, css(color), r.validated ? [] : [8, 5]);
    g.fillStyle = css(color); g.fillRect(pw, py - 8 * z, R, 16 * z);
    g.fillStyle = css("--bg"); g.fillText(num(levels[k]), pw + 6 * z, py + 4 * z);
    g.fillStyle = css(color); g.fillText(label, pw - (label.length * 7 + 40) * z, py - 4 * z);
  }
  const stamp = (t) => new Date(t - 5 * 3600e3).toISOString().slice(5, 16).replace("T", " ");
  for (let i = 0; i < count; i += Math.ceil(110 * z / step)) { g.fillStyle = css("--dim"); g.fillText(stamp(vis[i].ts), x(i) - 30 * z, H - 6 * z); }
  aim = { pw, ph, step, count, vis, price, stamp, z, x: x(count - 1), y: y(levels.entry ?? vis[count - 1].close), col: css(r ? (r.validated ? "--up" : "--warn") : "--dim") };
}
function drawScope(g, { pw, ph, step, count, vis, price, stamp, z, col, ...rest }) {
  // Mira: sigue al cursor; en reposo se fija sobre la entrada (objetivo) o la última vela.
  const m = state.mouse && state.mouse.x < pw && state.mouse.y < ph ? state.mouse : null;
  const cx = m ? m.x : rest.x, cy = m ? m.y : rest.y;
  // Cruz corta con centro limpio; el halo del color del fondo la separa de velas, EMA y zonas.
  const arms = (color, width) => {
    g.lineWidth = width;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) line(g, cx + dx * 4 * z, cy + dy * 4 * z, cx + dx * 11 * z, cy + dy * 11 * z, color);
  };
  const dot = (color, radius) => { g.fillStyle = color; g.beginPath(); g.arc(cx, cy, radius * z, 0, Math.PI * 2); g.fill(); };
  arms(css("--bg"), 3); dot(css("--bg"), 2.6);
  arms(col, 1.25); dot(col, 1.3);
  g.lineWidth = 1;
  if (m) {
    const i = Math.max(0, Math.min(count - 1, Math.floor(m.x / step))), c = vis[i];
    $("readout").textContent = `${stamp(c.ts)} Lima  O ${num(c.open)}  H ${num(c.high)}  L ${num(c.low)}  C ${num(c.close)}  · mira ${num(price(m.y))}`;
  }
}

function renderMonteCarlo(r) {
  const s = r.simulation, ok = s && !s.error;
  $("mcBody").hidden = !ok;
  if (!ok) {
    const p = r.plan;
    const need = [["Dirección y tendencia 4H clara", r.analysis.trend_4h === "BULLISH" || r.analysis.trend_4h === "BEARISH"],
      ["Precio de entrada", p.available], ["Stop Loss", p.available], ["Take Profit", p.available]];
    $("mcEmpty").innerHTML = `<div class="mc-empty"><b>La simulación no se ejecutó.</b>
      <p>Para simular 10.000 veces hace falta un plan concreto. Motivo: ${esc((s && s.error) || p.reason || (r.risk && r.risk.rejection_reason) || "no hay plan calculable")}.</p>
      <ul>${need.map(([t, done]) => `<li class="${done ? "OK" : "FALTA"}">${esc(t)}</li>`).join("")}</ul>
      <p class="dim">Cuando haya plan verás la curva de probabilidad de TP/SL y la distribución de resultados.</p></div>`;
    return;
  }
  $("mcEmpty").innerHTML = "";
  const mc = s.monte_carlo, st = (t, v, cls = "") => `<div><b class="${cls}">${v}</b><span class="dim">${t}</span></div>`;
  $("mcStats").innerHTML = st("esperanza matemática", `${s.expected_R_monte_carlo} R`, s.expected_R_monte_carlo > 0 ? "up" : "down") +
    st("probabilidad TP", mc.prob_tp_pct + "%", "up") + st("probabilidad SL", mc.prob_sl_pct + "%", "down") +
    st("ninguno", mc.prob_neither_pct + "%") + st("TP de equilibrio", s.breakeven_prob_tp_pct + "%");
  if (!$("curve").offsetParent) return;   // en otra pestaña: lo repite setTab
  const [g, W, H] = fit($("curve")), z = u();
  const top = Math.max(1, ...s.curve.map((p) => Math.max(p.tp_pct, p.sl_pct))), h = H - 16 * z, last = s.curve[s.curve.length - 1].candle;
  for (const f of [0, 0.5, 1]) { const py = h - f * (h - 12 * z); line(g, 0, py, W, py, css("--line")); g.fillStyle = css("--dim"); g.fillText((top * f).toFixed(0) + "%", 2, py - 2); }
  for (const [key, color] of [["tp_pct", "--up"], ["sl_pct", "--down"]]) {
    g.strokeStyle = css(color); g.lineWidth = 2; g.beginPath();
    s.curve.forEach((p, i) => { const px = (p.candle / last) * W, py = h - (p[key] / top) * (h - 12 * z); i ? g.lineTo(px, py) : g.moveTo(px, py); });
    g.stroke();
  }
  g.fillStyle = css("--dim"); g.fillText(`${last} velas`, W - 58 * z, H - 3 * z);
  hist.data = s.histogram; hist.at = -1; hist.lift = s.histogram.map(() => 0); $("histNow").textContent = "";
  paintHist();
}
// Histograma: la barra bajo el cursor (o elegida con las flechas) se levanta.
const hist = { data: [], at: -1, lift: [], frame: 0, then: 0 };
function paintHist() {
  const [g, W, H] = fit($("hist")), z = u(), all = hist.data;
  const max = Math.max(...all.map((b) => b.count)), bw = W / all.length, hh = H - 16 * z, up = 7 * z;
  all.forEach((b, i) => {
    g.fillStyle = css(b.r_to <= 0 ? "--down" : "--up") + (i === hist.at ? "" : "aa");
    const bh = (b.count / max) * (hh - up); g.fillRect(i * bw + 1, hh - bh - hist.lift[i] * up, bw - 2, bh);
  });
  g.fillStyle = css("--dim"); g.fillText(all[0].r_from + " R", 0, H - 3 * z); g.fillText(all[all.length - 1].r_to + " R", W - 52 * z, H - 3 * z);
}
function liftHist(at) {
  if (at === hist.at || !hist.data.length) return;
  hist.at = at;
  const b = hist.data[at], total = hist.data.reduce((n, x) => n + x.count, 0);
  $("histNow").textContent = b ? `De ${b.r_from} a ${b.r_to} R: ${(b.count / total * 100).toFixed(1)}%` : "";
  const step = (now) => {
    const k = calm() ? 1 : 1 - Math.exp(-Math.min(50, now - hist.then) / 45);
    let moving = false;
    hist.then = now;
    hist.lift = hist.lift.map((v, i) => { const to = i === hist.at ? 1 : 0, d = to - v; if (Math.abs(d) < 0.02) return to; moving = true; return v + d * k; });
    paintHist();
    hist.frame = moving ? requestAnimationFrame(step) : 0;
  };
  if (!hist.frame) { hist.then = performance.now(); hist.frame = requestAnimationFrame(step); }
}
{
  const cv = $("hist"), last = () => hist.data.length - 1;
  cv.onpointermove = (e) => liftHist(Math.max(0, Math.min(last(), Math.floor((e.offsetX / cv.clientWidth) * hist.data.length))));
  cv.onpointerleave = cv.onblur = () => liftHist(-1);
  cv.onfocus = () => { if (cv.matches(":focus-visible")) liftHist(hist.data.reduce((m, b, i, all) => (b.count > all[m].count ? i : m), 0)); };
  cv.onkeydown = (e) => {
    const to = { ArrowLeft: Math.max(0, hist.at - 1), ArrowRight: Math.min(last(), hist.at + 1), Home: 0, End: last() }[e.key];
    if (to == null) return;
    e.preventDefault(); liftHist(to);
  };
}
function repaint() { colours.clear(); scale = 0; size = null; stale = true; paint(); if (state.scan) renderMonteCarlo(state.scan); }   // cambió el tema o el tamaño

/* ---------- interacción ---------- */
async function loadCandles() {
  const symbol = state.symbol, tf = state.tf;
  let candles = null;
  if (state.scan && state.scan.symbol === symbol) candles = state.scan.candles[tf];
  else if (source) {
    try { candles = await source.candles(symbol, tf); store.set("sniper.candles", { ts: Date.now(), symbol, tf, candles }); }
    catch (e) { offlineSince(store.get("sniper.candles")?.ts); }
  }
  if (symbol !== state.symbol || tf !== state.tf) return;   // llegó tarde: ya se eligió otra cosa
  const saved = store.get("sniper.candles");
  state.candles = candles || (saved && saved.symbol === symbol && saved.tf === tf ? saved.candles : []);
  if (fadeTf) { fadeTf = false; crossfade([$("chart")], () => { stale = true; paint(); }); } else draw();
}
document.querySelectorAll("[data-tf]").forEach((b) => (b.onclick = () => {
  fadeTf = state.tf !== b.dataset.tf;
  state.tf = b.dataset.tf; state.view.offset = 0;
  pickSeg($("tf"), b);
  loadCandles();
}));
for (const [key, label, color] of LAYERS) {
  const b = document.createElement("button");
  b.innerHTML = `<span>${label}</span>`; b.className = "on"; b.dataset.magnet = ""; b.style.setProperty("--c", `var(${color})`); b.setAttribute("aria-pressed", "true");
  b.onclick = () => { state.on[key] = !state.on[key]; b.classList.toggle("on"); b.setAttribute("aria-pressed", state.on[key]); draw(); };
  $("toggles").appendChild(b);
}
const cv = $("chart"), pointers = new Map();
let dragX = null, pinch = 0;
const zoom = (f) => { state.view.count = Math.max(30, Math.min(200, Math.round(state.view.count * f))); draw(); };
cv.onpointerdown = (e) => { pointers.set(e.pointerId, e.offsetX); dragX = e.offsetX; cv.setPointerCapture(e.pointerId); };
cv.onpointerup = cv.onpointercancel = (e) => { pointers.delete(e.pointerId); dragX = null; pinch = 0; };
cv.onpointerleave = () => { state.mouse = null; schedule(); };
cv.onpointermove = (e) => {
  state.mouse = { x: e.offsetX, y: e.offsetY };
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, e.offsetX);
  if (pointers.size === 2) {   // pellizco
    const [p, q] = [...pointers.values()], d = Math.abs(p - q);
    if (pinch && d) zoom(pinch / d);
    pinch = d;
  } else if (dragX != null) {
    const moved = Math.trunc((e.offsetX - dragX) / (((size?.[0] || cv.clientWidth) - 74 * u()) / state.view.count));
    if (moved) { state.view.offset += moved; dragX = e.offsetX; stale = true; }
  }
  schedule();
};
cv.style.touchAction = "pan-y";
cv.addEventListener("wheel", (e) => { e.preventDefault(); zoom(e.deltaY > 0 ? 1.12 : 0.89); }, { passive: false });
let resized = 0;
window.addEventListener("resize", () => { resized ||= requestAnimationFrame(() => { resized = 0; repaint(); }); });

function setMode(simple, fade = false) {
  if (fade) return simple === document.body.classList.contains("simple") ? undefined : crossfade([$("scoreRows"), $("gates"), $("context")], () => setMode(simple));
  document.body.classList.toggle("simple", simple);
  pickSeg($("mode"), $(simple ? "modeSimple" : "modeTech"));
  localStorage.setItem("sniper.mode", simple ? "simple" : "tech");
  if (state.scan) renderReport(state.scan);
}
$("modeSimple").onclick = () => setMode(true, true);
$("modeTech").onclick = () => setMode(false, true);
$("radar").onclick = (e) => { const b = e.target.closest("[data-symbol]"); if (b) select(b.dataset.symbol); };
function openSearch(open, focus) {
  $("xsearch").classList.toggle("open", open);
  $("search").inert = !open;
  $("lens").setAttribute("aria-expanded", open);
  $("lens").setAttribute("aria-label", open ? "Cerrar el buscador" : "Abrir el buscador");
  if (focus) $(open ? "search" : "lens").focus({ preventScroll: true });
}
$("lens").onpointerdown = (e) => e.preventDefault();   // el campo no pierde el foco antes del clic
$("lens").onclick = () => openSearch(!$("xsearch").classList.contains("open"), true);
$("search").onblur = () => { if (!$("search").value) openSearch(false); };
$("search").onkeydown = (e) => { if (e.key === "Escape") { $("search").value = ""; openSearch(false, true); } };
$("search").onchange = () => {
  const q = $("search").value.trim().toUpperCase(), symbol = q.endsWith("USDT") ? q : q + "USDT";
  if (state.radar?.universe.some((p) => p.symbol === symbol)) { $("search").value = ""; openSearch(false); select(symbol); }
  else fail(`${symbol} no está entre los perpetuos cripto con volumen suficiente.`);
};
$("auto").onclick = $("scan").onclick = (e) => {
  alertMsg("");
  if (e.currentTarget.id === "auto") { state.picked = false; clearReport("Buscando la más volátil libre…"); scan(null); }
  else scan(state.picked ? state.symbol : null);
};
$("budget").value = localStorage.getItem("sniper.budget") || 200;
$("budget").onchange = () => { localStorage.setItem("sniper.budget", budget()); refreshStatus(); };
$("proxy").value = localStorage.getItem("sniper.proxy") || "";
$("saveProxy").onclick = () => {
  const v = $("proxy").value.trim();
  if (v && !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost))/.test(v)) return fail("La URL del proxy debe empezar por https://");
  localStorage.setItem("sniper.proxy", v);
  location.reload();
};

async function start() {
  $("g7").title = "L-V 07:30–11:30 y 19:00–22:00 (Lima)";
  document.querySelectorAll(".seg").forEach(mountPill);
  mountLayout(); mountDiscipline(); mountAlarm(); mountClock(); mountCopy(); mountSizing(); mountEggs(); renderTicket(null);
  $("practice").onclick = openPractice;
  document.querySelectorAll(".logo, #g7").forEach(stage.watch);
  setMode(localStorage.getItem("sniper.mode") !== "tech");
  tick();
  source = await chooseSource();
  $("sourceName").textContent = source ? source.label : "sin conexión";
  if (!source) { showCached(state.symbol); const r = store.get("sniper.radar"); if (r) { state.radar = r.radar; renderRadar(); } draw(); return ready(); }
  if (source.name === "proxy") $("journalMsg").textContent = "Cargando el motor (la primera vez tarda unos segundos)…";
  loadCandles();
  if (source.name === "proxy") ready();   // el motor tarda: la página ya se puede usar mientras carga
  await refreshStatus();
  ready();
  $("journalMsg").textContent = "";
  if (!state.status) return;   // el motor no cargó: quedan el gráfico y el aviso
  await loadRadar();
  readBackupLink();
}
setInterval(tick, 1000);
setInterval(refreshStatus, 60000);
setInterval(() => { if (!state.scanning) loadRadar(); }, 60000);
setInterval(() => { if (!state.scan && !state.scanning) loadCandles(); }, 30000);
start();
