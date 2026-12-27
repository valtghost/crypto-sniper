// Práctica con velas congeladas (scenarios.json: sintéticas, veredictos del motor real). Aciertos aparte: no toca la bitácora.
"use strict";
const PRACTICE_KEY = "sniper.practice", REPLAY_MS = 160, REPLAY_VIEW = 70;
let practiceData = null;

// Se puntúa el proceso, no el resultado: acierta quien decide lo mismo que el motor con sus reglas.
function grade(s, shoot) {
  const should = s.engine.validated;
  return { right: shoot === should, text: shoot === should ? (should ? "Bien: cumplía las reglas." : "Bien esperado: no cumplía las reglas.") :
    should ? "Cumplía las 10 reglas: era un tiro válido." : "Disparo precipitado: no cumplía las reglas." };
}
function outcomeText(s) {
  const o = s.outcome;
  if (!o) return "No había plan que seguir.";
  if (o.filled == null) return "La orden limit no se habría llenado.";
  return `La orden se habría llenado en la vela ${o.filled + 1} y ` + (o.result === "TP" ? `tocado el objetivo en la ${o.at + 1}.` : o.result === "SL" ? `tocado el stop en la ${o.at + 1}.` : "no tocó ni objetivo ni stop.");
}

function drawReplay(cv, s, shown, decided) {
  const [g, W, H] = fit(cv), z = u(), all = [...s.candles, ...s.after.slice(0, shown)], vis = all.slice(-REPLAY_VIEW), p = decided ? s.engine.plan : null;
  if (!W) return;
  let lo = Math.min(...vis.map((c) => c[2]), ...(p ? [p.sl, p.tp] : [])), hi = Math.max(...vis.map((c) => c[1]), ...(p ? [p.sl, p.tp] : []));
  const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
  const pw = W - 64 * z, step = pw / (REPLAY_VIEW + 1), x = (i) => (i + 0.5) * step, y = (v) => ((hi - v) / (hi - lo)) * H;
  for (let i = 0; i <= 4; i++) { const v = lo + ((hi - lo) * i) / 4; line(g, 0, y(v), pw, y(v), css("--line")); g.fillStyle = css("--dim"); g.fillText(num(Number(v.toPrecision(5))), pw + 6 * z, Math.min(H - 3, Math.max(10 * z, y(v) + 4 * z))); }
  vis.forEach(([o, h, l, c], i) => {
    const col = css(c >= o ? "--up" : "--down");
    line(g, x(i), y(h), x(i), y(l), col); g.fillStyle = col; g.fillRect(x(i) - step * 0.32, y(Math.max(o, c)), Math.max(1, step * 0.64), Math.max(1, Math.abs(y(o) - y(c))));
  });
  if (shown) { const at = x(vis.length - shown - 0.5); line(g, at, 0, at, H, css("--dim"), [3, 4]); }   // aquí se decidió
  if (p) for (const [k, label, color] of [["entry", "ENTRADA", "--text"], ["sl", "SL", "--down"], ["tp", "TP", "--up"]]) {
    line(g, 0, y(p[k]), pw, y(p[k]), css(color), [8, 5]); g.fillStyle = css(color); g.fillText(label, 4 * z, y(p[k]) - 4 * z);
  }
}

async function openPractice() {
  try { practiceData ||= await fetchJson("scenarios.json"); } catch (e) { return fail("No se pudo cargar la práctica: " + e.message); }
  const list = practiceData.scenarios, TREND = { BULLISH: "alcista", BEARISH: "bajista", RANGE: "sin rumbo" };
  let s = list[0], shown = 0, decided = null, timer = 0, ro = null;
  const stop = () => { clearInterval(timer); timer = 0; };
  await modal({ title: "Práctica con velas", ok: "Cerrar", cancel: "", wide: true,
    html: `<p class="dim">Velas sintéticas, no son de ningún mercado. Lo que hagas aquí no llega a la bitácora.</p>
      <div class="choices scenes">${list.map((x, i) => `<label class="choice"><input type="radio" name="scene" value="${i}" ${i ? "" : "checked"}><span>${esc(x.title)}</span></label>`).join("")}</div>
      <p data-facts></p><canvas class="replay" role="img" aria-label="Velas del escenario"></canvas><div class="toolbar" data-actions></div><div data-out role="status"></div>`,
    ready(form) {
      const cv = form.querySelector("canvas"), out = form.querySelector("[data-out]"), bar = form.querySelector("[data-actions]");
      const button = (act, label) => `<button type="button" data-do="${act}"><span>${label}</span></button>`;
      const paint = () => drawReplay(cv, s, shown, decided != null);
      const load = (i) => {
        stop(); s = list[i]; shown = 0; decided = null; out.innerHTML = "";
        const [y, m, d, h, min] = s.lima, day = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
        form.querySelector("[data-facts]").innerHTML = `${day} ${h}:${String(min).padStart(2, "0")} en Lima · 4H ${TREND[s.engine.trend]} · ${s.news ? `<span class="AVISO">Titular: ${esc(s.news)}</span>` : "sin noticias del activo"}`;
        bar.innerHTML = button("shoot", "Dispararía") + button("wait", "Esperaría");
        paint();
      };
      const finish = () => { stop(); bar.innerHTML = button("again", "Repetir"); out.insertAdjacentHTML("beforeend", `<p>${esc(outcomeText(s))}</p><p>${esc(s.lesson)}</p>`); };
      const go = (n) => { shown = Math.min(s.after.length, shown + n); paint(); if (shown === s.after.length) finish(); };
      const play = () => { if (calm()) return go(s.after.length); timer = setInterval(() => go(1), REPLAY_MS); bar.innerHTML = button("pause", "Pausa") + button("end", "Ir al final"); };
      const decide = (shoot) => {
        const g = grade(s, shoot), tally = store.get(PRACTICE_KEY, { n: 0, right: 0 });
        decided = shoot; tally.n++; tally.right += g.right; store.set(PRACTICE_KEY, tally);
        const missing = [...new Set(s.engine.failed.map(([id]) => WAIT_TAGS[id] || id))].join(", ");
        out.innerHTML = `<p class="${g.right ? "OK" : "AVISO"}"><b>${g.text}</b></p><p>Motor: ${s.engine.score}/100, ${s.engine.validated ? "10 filtros en verde" : "pendiente: " + esc(missing)}. <span class="dim">Aciertos de práctica: ${tally.right} de ${tally.n}.</span></p>`;
        play();
      };
      bar.onclick = (e) => {
        const act = e.target.closest("[data-do]")?.dataset.do;
        if (act === "shoot" || act === "wait") decide(act === "shoot");
        if (act === "pause") { stop(); bar.innerHTML = button("play", "Seguir") + button("step", "Una vela") + button("end", "Ir al final"); }
        if (act === "play") play();
        if (act === "step") go(1);
        if (act === "end") go(s.after.length);
        if (act === "again") load(list.indexOf(s));
        if (act && !bar.contains(document.activeElement)) bar.querySelector("button")?.focus({ preventScroll: true });
      };
      form.addEventListener("change", (e) => { if (e.target.name === "scene") load(Number(e.target.value)); });
      ro = new ResizeObserver(paint); ro.observe(cv);
      load(0);
    } });
  stop(); ro?.disconnect();
}
if (typeof module !== "undefined") module.exports = { grade, outcomeText };
