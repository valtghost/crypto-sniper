// Sirena sintetizada y alarma de precio. La usan el aviso de zona (discipline.js) y el umbral que fija el usuario. Solo avisa: no opera.
"use strict";
const ALARM_KEY = "sniper.alarm", SIREN_KEY = "sniper.siren", SIREN_MAX_S = 60, POLL_MS = 15000;
// De qué lado está el objetivo al armar, y si ya se llegó.
const alarmDir = (price, target) => (price < target ? "up" : "down");
const reached = (alarm, price) => price > 0 && (alarm.dir === "up" ? price >= alarm.price : price <= alarm.price);

/* ---------- sirena antiaérea ---------- */
let sirenCtx = null, sirenNodes = null, sirenEnd = 0, sirenVolume = 60;
const sirenGain = (v) => 0.5 * (v / 100) ** 2;
function unlockSiren() {   // hay que llamarla desde un gesto del usuario
  try {
    sirenCtx ||= new (window.AudioContext || window.webkitAudioContext)();
    if (sirenCtx.state !== "running") return sirenCtx.resume().catch(() => {});
  } catch { /* sin Web Audio */ }
  return Promise.resolve();
}
async function startSiren() {
  stopSiren();
  if (!sirenVolume) return false;
  await Promise.race([unlockSiren(), new Promise((r) => setTimeout(r, 400))]);
  if (sirenCtx?.state !== "running") return false;
  const c = sirenCtx, out = c.createGain(), low = c.createBiquadFilter(), lfo = c.createOscillator(), depth = c.createGain();
  low.type = "lowpass"; low.frequency.value = 2400;
  out.gain.setValueAtTime(0, c.currentTime); out.gain.linearRampToValueAtTime(sirenGain(sirenVolume), c.currentTime + 0.3);
  low.connect(out); out.connect(c.destination);
  lfo.type = "triangle"; lfo.frequency.value = 0.42; depth.gain.value = 320; lfo.connect(depth);   // sube y baja: unos 2,4 s por vuelta
  const voices = [1, 1.012].map((k) => {   // dos voces algo desafinadas: suena a sirena y no a pitido
    const o = c.createOscillator();
    o.type = "sawtooth"; o.frequency.value = 680 * k; depth.connect(o.frequency); o.connect(low); o.start();
    return o;
  });
  lfo.start();
  sirenNodes = { out, all: [...voices, lfo] };
  sirenEnd = setTimeout(stopSiren, SIREN_MAX_S * 1000);
  return true;
}
function stopSiren() {
  clearTimeout(sirenEnd);
  if (sirenNodes) { for (const n of sirenNodes.all) n.stop(); sirenNodes.out.disconnect(); sirenNodes = null; }
  const b = typeof document !== "undefined" && document.getElementById("sirenStop");
  if (b) b.hidden = true;
}

// Aviso completo: pantalla, notificación (si se activó) y sirena.
async function ringAlarm(text) {
  $("nearBanner").firstElementChild.textContent = text; $("nearBanner").hidden = false;
  $("sirenStop").hidden = false;
  if (nearPrefs.push && self.Notification?.permission === "granted") try { new Notification("La Mira", { body: text, tag: "sniper-near" }); } catch { /* Android solo las admite desde un service worker */ }
  if (await startSiren() || !sirenVolume) return;
  // El navegador aún no deja sonar (página recién cargada): arranca con el primer toque.
  $("nearBanner").firstElementChild.textContent = text + " Toca la página para oír la sirena.";
  document.addEventListener("pointerdown", (e) => { if (!$("nearBanner").hidden && !e.target.closest("#nearBanner")) startSiren(); }, { once: true });
}

/* ---------- umbral de precio ---------- */
let priceAlarm = null, polling = 0;
const lastPrice = async (symbol) => (await source.candles(symbol, "15")).at(-1)?.close;
function renderAlarm(note) {
  const a = priceAlarm;
  $("alarmArm").firstElementChild.textContent = a ? "Desarmar" : "Armar";
  $("alarmArm").setAttribute("aria-pressed", !!a);
  $("alarmNow").textContent = note ?? (a ? `Armada: ${a.symbol} ${a.dir === "up" ? "≥" : "≤"} ${a.price}` : "");
  $("nearPush").disabled = !nearPrefs.on && !a;
}
function setAlarm(next) {
  priceAlarm = next;
  store.set(ALARM_KEY, next);
  clearInterval(polling);
  if (next) polling = setInterval(checkAlarm, POLL_MS);
  renderAlarm();
}
async function checkAlarm() {
  const a = priceAlarm;
  if (!a || !source) return;
  let price;
  try { price = await lastPrice(a.symbol); } catch { return renderAlarm(`Sin precio de ${a.symbol}: reintentando.`); }
  if (a !== priceAlarm) return;
  if (!reached(a, price)) return renderAlarm();
  setAlarm(null);   // suena una vez
  ringAlarm(`${a.symbol} llegó a ${num(price)} (objetivo ${a.price}). No es una señal: revisa los filtros.`);
}
function mountAlarm() {
  sirenVolume = store.get(SIREN_KEY, 60);
  $("sirenVolume").value = sirenVolume; $("sirenVolumeNow").textContent = sirenVolume + " %";
  $("sirenVolume").oninput = () => {
    sirenVolume = Number($("sirenVolume").value); store.set(SIREN_KEY, sirenVolume);
    $("sirenVolumeNow").textContent = sirenVolume + " %";
    if (sirenNodes) sirenNodes.out.gain.setTargetAtTime(sirenGain(sirenVolume), sirenCtx.currentTime, 0.05);
  };
  $("sirenTest").onclick = async () => {
    if (sirenNodes) return stopSiren();
    $("sirenStop").hidden = false; $("nearBanner").hidden = false;
    $("nearBanner").firstElementChild.textContent = sirenVolume ? "Prueba de sirena." : "La sirena está al 0 %.";
    await startSiren();
  };
  $("sirenStop").onclick = stopSiren;
  $("alarmEntry").onclick = () => {
    const x = levelsOf(state.scan);
    if (x.entry == null || state.scan.symbol !== state.symbol) return renderAlarm("Escanea este par para tener una entrada.");
    $("alarmPrice").value = cleanPrice(x.entry, decimalsOf(state.scan.candles?.["15"]));
  };
  $("alarmArm").onclick = async () => {
    if (priceAlarm) return setAlarm(null);
    unlockSiren();
    const target = Number($("alarmPrice").value), symbol = state.symbol;
    if (!(target > 0)) return renderAlarm("Escribe un precio mayor que 0.");
    if (!source) return renderAlarm("Sin fuente de datos.");
    let price;
    try { price = await lastPrice(symbol); } catch { return renderAlarm("No se pudo leer el precio actual."); }
    if (!(price > 0)) return renderAlarm("No se pudo leer el precio actual.");
    setAlarm({ symbol, price: target, dir: alarmDir(price, target) });
  };
  const saved = store.get(ALARM_KEY);
  setAlarm(saved?.symbol && saved.price > 0 ? saved : null);
}
if (typeof module !== "undefined") module.exports = { alarmDir, reached };
