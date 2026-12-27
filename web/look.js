// Tema elegido, antes del primer pintado (va en <head>; el CSP no deja scripts en línea). Los colores están en style.css.
"use strict";
const LOOK_KEY = "sniper.look", BAR = { "dark neon": "#07090b", "dark mate": "#111315", "light neon": "#f3f7f8", "light mate": "#f4f2ee" };
const cleanLook = (x) => ({ mode: x?.mode === "light" ? "light" : "dark", family: x?.family === "mate" ? "mate" : "neon" });
let look = cleanLook(null);
function setLook(next) {
  look = cleanLook({ ...look, ...next });
  document.documentElement.dataset.mode = look.mode;
  document.documentElement.dataset.family = look.family;
  document.querySelector("meta[name=theme-color]")?.setAttribute("content", BAR[`${look.mode} ${look.family}`]);
}
if (typeof document !== "undefined") {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(LOOK_KEY)); } catch { /* valor dañado: el de siempre */ }
  setLook(saved);
}
if (typeof module !== "undefined") module.exports = { cleanLook, BAR };
