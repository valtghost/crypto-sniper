// Disciplina: paciencia, historial de escaneos, aviso de zona, «¿qué pasaría si…?» y tarjeta. Nada de esto toca la bitácora oficial.
"use strict";
if (typeof module !== "undefined") Object.assign(globalThis, require("./humanize.js"));
const HISTORY_KEY = "sniper.history", HISTORY_MAX = 60, NEAR_KEY = "sniper.near", NEAR_ATR = 0.5, NEAR_MAX_AGE = 2 * 3600e3;

/* ---------- reloj de Lima y paciencia ---------- */
const WINDOWS = [[450, 690], [1140, 1320]];   // minutos del día en Lima, L-V: los mismos de config.py
// Ventana abierta ({ from, to } = inicio y fin) o la espera entre la anterior y la próxima.
function windowAt(ms) {
  const DAY = 86400e3, LIMA = 5 * 3600e3, t = ms - LIMA, today = Math.floor(t / DAY), all = [];
  for (let d = today - 4; d <= today + 4; d++) {
    const w = new Date(d * DAY).getUTCDay();
    if (w >= 1 && w <= 5) for (const [a, b] of WINDOWS) all.push([d * DAY + a * 60e3, d * DAY + b * 60e3]);
  }
  const now = all.find(([a, b]) => t >= a && t < b);
  if (now) return { open: true, from: now[0] + LIMA, to: now[1] + LIMA };
  return { open: false, from: all.filter(([, b]) => b <= t).pop()[1] + LIMA, to: all.find(([a]) => a > t)[0] + LIMA };
}
// Mitad reloj, mitad filtros listos (G7 ya es el reloj). Sin escaneo cuenta solo el reloj.
function patience(ms, gates) {
  const w = windowAt(ms), clock = w.open ? 1 : (ms - w.from) / (w.to - w.from), rest = (gates || []).filter((g) => g.id !== "G7");
  const ready = rest.filter((g) => g.status === "PASS").length;
  return { ...w, ready, total: rest.length, pct: Math.floor(100 * (rest.length ? (clock + ready / rest.length) / 2 : clock)) };
}
const span = (ms) => { const m = Math.max(1, Math.ceil(ms / 60e3)), h = Math.floor(m / 60); return h ? `${h} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`; };
function renderPatience() {
  const now = Date.now(), p = patience(now, state.scan?.gates), box = $("patienceBar");
  const text = `Paciencia ${p.pct}% · ` + (p.open ? `ventana abierta, quedan ${span(p.to - now)}` : `próxima ventana en ${span(p.to - now)}`) +
    (p.total ? ` · ${p.ready} de ${p.total} filtros listos` : "");
  if ($("patienceText").textContent === text) return;
  $("patienceText").textContent = text;
  box.classList.toggle("pass", p.pct === 100);
  box.setAttribute("aria-valuenow", p.pct);
  fillBar(box, p.pct / 100);
}

/* ---------- historial de escaneos ---------- */
function addHistory(list, r, now) {
  const row = { ts: now, symbol: r.symbol, score: r.score, validated: !!r.validated, failed: r.gates.filter((g) => g.status === "FAIL").map((g) => g.id) };
  return [row, ...(Array.isArray(list) ? list : [])].slice(0, HISTORY_MAX);
}
function logScan(r) { store.set(HISTORY_KEY, addHistory(store.get(HISTORY_KEY, []), r, Date.now())); renderHistory(); }
function renderHistory() {
  const list = store.get(HISTORY_KEY, []);
  $("historyClear").hidden = !list.length;
  renderList($("history"), !list.length ? [{ key: "vacio", html: "<p class='dim'>Todavía no hay escaneos guardados.</p>" }] : list.map((x) => ({ key: x.ts + x.symbol,
    html: `<div class="row"><span class="dim">${new Date(x.ts - 5 * 3600e3).toISOString().slice(5, 16).replace("T", " ")}</span><b>${esc(x.symbol)}</b><span>${esc(x.score)}/100</span>
      <span class="${x.validated ? "OK" : "AVISO"}">${x.validated ? "Plan validado" : "Esperar"}</span><span class="dim">${x.failed.length ? "faltó " + esc(x.failed.join(", ")) : ""}</span></div>` })));
}

/* ---------- aviso de zona ---------- */
// Zonas a vigilar de un escaneo: la de entrada si hay plan; si no, OTE y FVG a favor de la tendencia 4H. Sin tendencia no hay nada que vigilar.
function zonesOf(r) {
  const a = r.analysis, want = { BULLISH: "BULLISH_FVG", BEARISH: "BEARISH_FVG" }[a.trend_4h];
  if (!want) return [];
  if (r.plan.available) return [{ name: "zona de entrada", from: r.plan.zone[0], to: r.plan.zone[1] }];
  const ote = a.fibonacci_15m_40candles.ote_zone, fits = a.fibonacci_15m_40candles.last_impulse.startsWith(a.trend_4h);
  return [...(fits ? [{ name: "zona OTE", from: ote[0], to: ote[1] }] : []),
    ...a.unmitigated_fvgs_15m.filter((f) => f.type === want).map((f) => ({ name: "zona FVG de 15m", from: f.bottom, to: f.top }))];
}
// La zona más cercana a menos de 0,5 ATR, o null.
function nearZone(price, r) {
  const atr = r.analysis.atr_15m;
  if (!(price > 0) || !(atr > 0)) return null;
  const all = zonesOf(r).map((z) => ({ ...z, away: Math.max(z.from - price, price - z.to, 0) / atr })).sort((x, y) => x.away - y.away);
  return all[0] && all[0].away <= NEAR_ATR ? all[0] : null;
}
let nearPrefs = { on: false, push: false }, nearLast = "";
function checkNear() {
  const r = state.scan, say = (text) => { if ($("nearNow").textContent !== text) $("nearNow").textContent = text; };
  if (!nearPrefs.on) return say("");
  if (!r || r.stale) return say("Necesita un escaneo reciente.");
  if (!windowAt(Date.now()).open) return say("Vigila solo en la ventana de Lima.");
  if (state.blockUntil) return say("En pausa por la protección activa.");
  if (Date.now() - (r.at || 0) > NEAR_MAX_AGE) return say("El escaneo tiene más de 2 h: vuelve a escanear.");
  if (!zonesOf(r).length) return say("Sin zona a favor de la tendencia.");
  const price = state.radar?.universe.find((p) => p.symbol === r.symbol)?.lastPrice, z = nearZone(price, r), key = z ? r.symbol + z.from : "";
  say(z ? `${r.symbol} está cerca: ${z.name}.` : `Vigilando ${r.symbol}.`);
  if (key === nearLast) return;   // avisa al entrar; se rearma al salir
  nearLast = key;
  if (!z) return;
  const text = `${r.symbol} ${z.away ? `a ${z.away.toFixed(1)} ATR de la` : "dentro de la"} ${z.name} (${num(z.from)}–${num(z.to)}). No es una señal: revisa los filtros.`;
  $("nearBanner").firstElementChild.textContent = text; $("nearBanner").hidden = false;
  sound("alert", Infinity);
  if (nearPrefs.push && self.Notification?.permission === "granted") try { new Notification("La Mira", { body: text, tag: "sniper-near" }); } catch { /* Android solo las admite desde un service worker */ }
}

/* ---------- ¿qué pasaría si…? ---------- */
let wiTurn = 0, wiTimer = 0, wiLevel = "";
function resetWhatIf(r) {
  wiLevel = "";
  $("wiBudget").value = r.budget_usdt;
  askWhatIf(0);
}
function askWhatIf(wait = 200) {
  const r = state.scan, out = $("wiOut"), turn = ++wiTurn;
  clearTimeout(wiTimer);
  const no = (text) => { out.innerHTML = `<p class="dim">${esc(text)}</p>`; };
  if (!r) return;
  const trend = r.analysis.trend_4h, clear = trend === "BULLISH" || trend === "BEARISH", fits = r.analysis.fibonacci_15m_40candles.last_impulse.startsWith(trend);
  $("wiBudget").disabled = $("wiLevel").disabled = !clear || !fits || !!r.stale || !source;
  if (!clear) return no("Sin tendencia 4H clara no hay dirección con la que calcular.");
  if (!fits) return no("El último impulso va contra la tendencia 4H: no hay retroceso que medir.");
  if (r.stale || !source) return no("Necesita un escaneo reciente.");
  wiTimer = setTimeout(async () => {
    let x;
    try { x = await source.whatIf(r.scan_id, $("wiBudget").value, wiLevel); } catch (e) { if (turn === wiTurn) no(e.message); return; }
    if (turn !== wiTurn) return;
    if (wiLevel === "") $("wiLevel").value = x.level;
    $("wiLevelNow").textContent = Number(x.level).toFixed(2);
    const cell = (t, v, cls = "") => `<div><span class="dim">${t}</span><b class="${cls}">${v}</b></div>`;
    out.innerHTML = `<div class="cells">` + cell("Entrada", num(x.entry)) + cell("Stop Loss", num(x.sl), "down") + cell("Take Profit", num(x.tp), "up") + cell("R:R", "1:" + num(x.rr), x.meets_min_rr ? "up" : "down") +
      cell("Ganaría", `+${num(x.gain_usdt)}`, "up") + cell("Perdería", `−${num(x.loss_usdt)}`, "down") + cell("Margen", num(x.margin_usdt)) + cell("Apalanc.", esc(x.leverage)) + "</div>" +
      `<p class="dim">${x.meets_min_rr ? "Llegaría" : "No llegaría"} al 1:2.5 mínimo. ${x.level > 0.62 ? "Más abajo mejora el R:R, pero es menos probable que la orden se llene." : ""}</p>`;
  }, wait);
}

/* ---------- tarjeta para compartir ---------- */
// Solo el proceso: sin entrada, SL, TP ni importes, para que nadie la lea como una señal.
function cardText(r, day) {
  if (!r) return { title: "DISCIPLINA", main: "Hoy también se espera.", lines: ["Sin disparar por aburrimiento."], day };
  const failed = r.gates.filter((g) => g.status === "FAIL").map((g) => WAIT_TAGS[g.id] || g.name), wait = [...new Set(failed)];
  if (r.validated) return { title: "DISCIPLINA", main: `${r.symbol} · ${r.score}/100`, lines: ["Los 10 filtros en verde (simulación).", "Revisado con calma, sin prisa por entrar."], day };
  return { title: "TIRO ABORTADO", main: `${r.symbol} · ${r.score}/100`, day,
    lines: [...wait.slice(0, 4).map((x) => "Pendiente: " + x), ...(wait.length > 4 ? [`y ${wait.length - 4} más`] : []), ...(wait.length ? [] : ["Pendiente: puntaje mínimo de 80"])] };
}
function drawCard(cv, t) {
  const g = cv.getContext("2d"), W = cv.width = 1200, H = cv.height = 630, font = (px, bold) => (g.font = `${bold ? "700 " : ""}${px}px ui-monospace,Consolas,monospace`);
  g.fillStyle = css("--bg"); g.fillRect(0, 0, W, H);
  g.strokeStyle = css("--accent"); g.lineWidth = 3;
  for (const r of [70, 120, 170]) { g.beginPath(); g.arc(960, 270, r, 0, Math.PI * 2); g.stroke(); }
  for (const [x1, y1, x2, y2] of [[960, 60, 960, 220], [960, 320, 960, 480], [750, 270, 910, 270], [1010, 270, 1170, 270]]) { g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); }
  g.save(); g.translate(W / 2, H / 2); g.rotate(-0.35); g.fillStyle = css("--dim") + "26"; font(34, true); g.textAlign = "center";   // marca de agua
  for (let y = -500; y <= 500; y += 125) g.fillText("EDUCATIVO · SIMULACIÓN · EDUCATIVO · SIMULACIÓN · EDUCATIVO", 0, y);
  g.restore();
  g.fillStyle = css("--accent"); font(64, true); g.fillText(t.title, 60, 130);
  g.fillStyle = css("--text"); font(40, true); g.fillText(t.main, 60, 205);
  font(28); t.lines.forEach((x, i) => g.fillText(x, 60, 275 + i * 46));
  g.fillStyle = css("--dim"); font(24); g.fillText(`Crypto Sniper — La Mira · ${t.day}`, 60, 545);
  g.fillText("Simulación educativa. No es asesoría financiera ni una señal.", 60, 583);
}
function openCard() {
  const t = cardText(state.scan, new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10));
  modal({ title: "Tarjeta de disciplina", ok: "Cerrar", cancel: "", wide: true, html: `<canvas class="card" role="img" aria-label="${esc([t.title, t.main, ...t.lines].join(". "))}"></canvas>
    <div class="toolbar"><button type="button" data-save><span>Descargar PNG</span></button><button type="button" data-copy data-sound="result"><span>Copiar imagen</span></button><span class="dim" role="status"></span></div>`,
  ready(form) {
    const cv = form.querySelector("canvas"), say = (x) => (form.querySelector("[role=status]").textContent = x), blob = () => new Promise((r) => cv.toBlob(r, "image/png"));
    drawCard(cv, t);
    form.querySelector("[data-save]").onclick = async () => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(await blob()); a.download = `disciplina-${t.day}.png`;
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    form.querySelector("[data-copy]").onclick = async () => {
      try { await navigator.clipboard.write([new ClipboardItem({ "image/png": blob() })]); say("Copiada."); sound("confirm"); }
      catch { say("Este navegador no deja copiar imágenes: descárgala."); sound("alert"); }
    };
  } });
}

function mountDiscipline() {
  const saved = store.get(NEAR_KEY);
  nearPrefs = { on: saved?.on === true, push: saved?.push === true && self.Notification?.permission === "granted" };
  const save = () => { store.set(NEAR_KEY, nearPrefs); $("near").checked = nearPrefs.on; $("nearPush").checked = nearPrefs.push; $("nearPush").disabled = !nearPrefs.on; checkNear(); };
  $("near").onchange = () => { nearPrefs.on = $("near").checked; nearLast = ""; if (!nearPrefs.on) $("nearBanner").hidden = true; save(); };
  $("nearPush").onchange = async () => {   // el permiso solo se pide aquí, tras el clic
    nearPrefs.push = $("nearPush").checked && !!self.Notification && await Notification.requestPermission() === "granted";
    const refused = $("nearPush").checked && !nearPrefs.push;
    save();
    if (refused) $("nearNow").textContent = "El navegador no permite notificaciones aquí.";
  };
  $("nearBanner").lastElementChild.onclick = () => { $("nearBanner").hidden = true; };
  $("share").onclick = openCard;
  $("wiBudget").oninput = () => askWhatIf();
  $("wiLevel").oninput = () => { wiLevel = $("wiLevel").value; $("wiLevelNow").textContent = Number(wiLevel).toFixed(2); askWhatIf(); };
  $("historyClear").onclick = async () => {
    if (await modal({ title: "Vaciar historial", html: "<p>Se borra solo este registro de escaneos. La bitácora no cambia.</p>", ok: "Vaciar", result: true })) { store.set(HISTORY_KEY, []); renderHistory(); sound("confirm", 8000); }
  };
  save(); renderHistory();
}
if (typeof module !== "undefined") module.exports = { WINDOWS, HISTORY_MAX, windowAt, patience, addHistory, zonesOf, nearZone, cardText };
