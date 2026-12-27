// Guiños de 64 bits: pocos, sin tapar las velas y desactivables en Ajustes. Los sonidos nacen apagados.
"use strict";
const EGGS_KEY = "sniper.eggs";
const cleanEggs = (x) => ({ on: x?.on !== false, blip: x?.blip === true, badge: x?.badge === true });
const CARTRIDGE = ["Soplando el cartucho…", "Cartucho dentro. Pulsa START.", "Cargando nivel: paciencia…", "Mando conectado en el puerto 1."];
const KONAMI = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"];
// Recibe teclas de una en una; devuelve true al completar la secuencia.
function createKonami() {
  let last = [];
  return (key) => { last = [...last, key.length === 1 ? key.toLowerCase() : key].slice(-KONAMI.length); return last.length === KONAMI.length && last.every((k, i) => k === KONAMI[i]); };
}

let eggs = cleanEggs(null);
function setEggs(next) {
  eggs = cleanEggs({ ...eggs, ...next });
  store.set(EGGS_KEY, eggs);
  $("badge").hidden = !(eggs.on && eggs.badge);
}
// kind: "blip" al empezar, "lock" al fijar el blanco.
function eggSound(kind) { if (eggs.on && eggs.blip) sound(kind, 120000); }
function eggScan(busy) { $("cart").textContent = busy && eggs.on ? CARTRIDGE[Math.floor(Math.random() * CARTRIDGE.length)] : ""; eggSound(busy ? "blip" : "lock"); }
function mountEggs() {
  setEggs(store.get(EGGS_KEY));
  const typed = createKonami();
  addEventListener("keydown", (e) => {
    if (e.target.closest?.("input, textarea, select") || !typed(e.key) || !eggs.on || eggs.badge) return;
    setEggs({ badge: true }); eggSound("lock");
    enter([$("badge")]);
    if (!document.querySelector(".toast")) toast("Insignia N64-HUD desbloqueada", "Bien", () => {});   // no pisa un «Deshacer»
  });
}
if (typeof module !== "undefined") module.exports = { cleanEggs, createKonami, KONAMI };
