// Traduce los gates del motor a lenguaje simple. No cambia resultados: solo los explica.
"use strict";
const GATES = {
  G1: ["Ganancia frente a riesgo", "Que la ganancia posible sea al menos 2.5 veces la pérdida, arriesgando 5% o menos."],
  G2: ["Probabilidades a favor", "Que al simular la operación 10.000 veces el promedio salga positivo."],
  G3: ["Zona de entrada confirmada", "Que el hueco de precio (FVG) coincida con la zona de retroceso ideal (OTE)."],
  G4: ["Margen disponible", "Que te quede presupuesto libre para abrir la posición."],
  G5: ["Riesgo de barrida", "Que no sea probable un movimiento brusco que salte los stops."],
  G6: ["Entrada alcanzable", "Que el precio de entrada no esté demasiado lejos del actual."],
  G7: ["Horario de operación", "En ventana: lunes a viernes, 07:30–11:30 o 19:00–22:00 (Lima). Fuera, depende del modo del reloj."],
  G8: ["Sin subida inflada", "Que no haya demasiado dinero prestado (open interest) para el tamaño de la moneda."],
  G9: ["Sin malas noticias", "Sin hackeos, delistados ni demandas sobre este activo en las noticias."],
  G10: ["Sin desbloqueo grande", "Que no se vaya a liberar una cantidad grande de tokens pronto."],
};
const METRICS = {
  trend: "La dirección de fondo. Sin tendencia clara no hay hacia dónde apuntar.",
  price: "ATR es cuánto se mueve el precio en 15 minutos: cuanto mayor, más lejos va el stop.",
  volume: "Volumen relativo sobre 1 = hay participación. Funding alto = demasiada gente del mismo lado.",
  sweep: "Con riesgo alto, el precio suele saltar stops antes de avanzar.",
  oi: "Mucho dinero prestado en una moneda pequeña puede terminar en una caída violenta.",
  calendar: "Alrededor de datos macro el precio se mueve sin respetar niveles.",
  news: "Una mala noticia del activo invalida el análisis del gráfico.",
  unlock: "Si se liberan muchos tokens, suele haber presión de venta.",
};

const planOk = (r) => r.plan.available && r.risk && r.risk.direction;

function gateLevel(g, r) {
  if (g.status === "FAIL") return "FALTA";
  const lp = r.analysis.leverage_pump, ul = r.intel.unlocks || {};
  if ((g.id === "G8" && lp.level === "MEDIUM") || (g.id === "G10" && (!ul.covered || (ul.events || []).length)) ||
      (g.id === "G9" && r.intel.news.warnings.length) || (g.id === "G5" && r.analysis.sweep_risk.risk_level === "MEDIUM")) return "AVISO";
  if (g.id === "G7" && (r.clock_mode === "free" || (r.clock_mode === "weighted" && r.session_tag === "OFF_WINDOW"))) return "AVISO";
  return "OK";
}

// "Qué falta esperar" para cada gate que falla.
function waitFor(g, r) {
  const a = r.analysis, p = r.plan, s = r.simulation, lp = a.leverage_pump;
  const noPlan = "Se podrá evaluar cuando exista un plan (entrada, stop y objetivo).";
  switch (g.id) {
    case "G1": return planOk(r) ? `Mejorar la relación ganancia/riesgo: ahora ${r.risk.risk_reward_ratio}, se pide 1:2.5 o más.` : noPlan;
    case "G2": return s && !s.error ? `Que las probabilidades mejoren: hoy el promedio es ${s.expected_R_monte_carlo} R (se pide mayor que 0).` : noPlan;
    case "G3": return "Esperar que el hueco de precio (FVG) se alinee con la zona de retroceso (OTE).";
    case "G4": return "Liberar margen: cierra o cancela operaciones de la bitácora, o revisa el presupuesto.";
    case "G5": {
      const side = a.sweep_risk.crowded_side;
      return "Esperar que baje el riesgo de barrida" + (side === "LONGS_CROWDED" ? " (hay demasiados compradores apalancados)." :
        side === "SHORTS_CROWDED" ? " (hay demasiados vendedores en corto)." : " (hay stops acumulados muy cerca del precio).");
    }
    case "G6": return p.available ? `Esperar que el precio se acerque a la zona: está a ${p.zone_distance_pct}% (máximo 4.5%).` : noPlan;
    case "G7": {
      const next = r.session.next_window ? r.session.next_window.text : "lunes 07:30";
      return r.clock_mode === "weighted" ? `Fuera de ventana se exige puntaje ${r.min_score} o más, solape FVG/OTE y R:R 1:2.5; o esperar la ventana: ${next}.` :
        "Esperar la ventana de Lima: " + next + ".";
    }
    case "G8": return lp.level === "UNKNOWN" ? "No se pudo medir el apalancamiento: reintenta cuando las fuentes respondan." :
      "Esperar que baje el dinero prestado en esta moneda, o elegir otra del radar.";
    case "G9": return r.intel.news.adverse.length ? "Hay una noticia adversa: esperar a que salga de las últimas 24 h o elegir otra moneda." :
      "Las fuentes de noticias no respondieron: vuelve a escanear.";
    case "G10": return "Esperar a que pase el desbloqueo de tokens.";
    default: return g.name;
  }
}

// Etiqueta corta de cada espera. El orden es el de la lista: primero lo que depende solo del reloj.
const WAIT_TAGS = { G7: "Reloj de Lima", G3: "Estructura", G6: "Estructura", G5: "Barrido", G9: "Noticias", G1: "Ganancia/riesgo", G2: "Probabilidades",
  G4: "Margen", G8: "Apalancamiento", G10: "Desbloqueo" };

function summarize(r) {
  const failed = r.gates.filter((g) => g.status === "FAIL");
  const min = r.min_score || 80, points = Math.max(0, min - r.score);
  const items = [], order = Object.keys(WAIT_TAGS);
  const add = (tag, text) => { if (!items.some((x) => x.text === text)) items.push({ tag, text }); };
  if (failed.some((g) => g.id === "G7")) add(WAIT_TAGS.G7, waitFor(failed.find((g) => g.id === "G7"), r));
  if (!r.plan.available) add("Estructura", "Todavía no hay plan: " + (r.plan.reason || "sin confluencia") + ".");
  for (const g of [...failed].sort((x, y) => order.indexOf(x.id) - order.indexOf(y.id))) {
    const text = waitFor(g, r);
    if (!text.startsWith("Se podrá evaluar")) add(WAIT_TAGS[g.id] || g.id, text);   // ya cubierto por "no hay plan"
  }
  if (points) add("Puntaje", `Subir de ${r.score} a ${min} o más.`);
  const total = items.length;
  const headline = r.validated ? (r.practice ? "Validado fuera de ventana: solo SIM/PRÁCTICA, a tamaño reducido." : "Plan validado: cumple el puntaje y los 10 filtros (simulación).") :
    r.clock_mode === "free" ? "Modo Libre: solo referencia, nada se valida ni se registra." :
    `No operar aún — falta${total === 1 ? "" : "n"} ${total} condici${total === 1 ? "ón" : "ones"}.`;
  const gaps = r.score_rows.filter((x) => x.points < x.max).sort((x, y) => y.max - y.points - (x.max - x.points));
  let next;
  if (r.validated) next = "Revisa la ficha de tiro. Registrarla en la bitácora es opcional y manual.";
  else if (points) {
    let sum = 0;
    const need = [];
    for (const x of gaps) { need.push(`${x.criterion} (+${x.max - x.points})`); sum += x.max - x.points; if (sum >= points) break; }
    next = `Para pasar de ${r.score} a ${min} o más tendría que cumplirse: ${need.join(", ")}.`;
  } else next = "El puntaje ya alcanza. Falta resolver: " + failed.map((g) => (GATES[g.id] || [g.name])[0].toLowerCase()).join(", ") + ".";
  return { headline, items, next };
}

if (typeof module !== "undefined") module.exports = { GATES, WAIT_TAGS, planOk, gateLevel, summarize };
