// Ajustes de este navegador: tema, cursor, sonidos y guiños.
"use strict";
const radios = (name, list, now) => `<div class="choices">${list.map(([id, label]) =>
  `<label class="choice"><input type="radio" name="${name}" value="${id}" ${id === now ? "checked" : ""}><span>${label}</span></label>`).join("")}</div>`;

$("settings").onclick = () => modal({ title: "Ajustes", ok: "Listo", cancel: "", html: `
  <fieldset><legend>Aspecto</legend>${radios("mode", [["dark", "Oscuro"], ["light", "Claro"]], look.mode)}${radios("family", [["neon", "Neón"], ["mate", "Mate"]], look.family)}</fieldset>
  <fieldset class="only-mouse"><legend>Cursor</legend>${radios("cursor", CURSORS, setCursor.now())}</fieldset>
  <fieldset><legend>Sonidos</legend>
    <label class="switch"><input type="checkbox" role="switch" name="on" ${soundPrefs.on ? "checked" : ""}><i></i><span>Sonidos al pulsar</span></label>
    <label class="volume">Volumen <input type="range" name="volume" min="0" max="100" step="5" value="${soundPrefs.volume}"><output>${soundPrefs.volume} %</output></label></fieldset>
  <fieldset><legend>Detalles de 64 bits</legend>
    <label class="switch"><input type="checkbox" role="switch" name="eggs" ${eggs.on ? "checked" : ""}><i></i><span>Guiños (cartucho e insignia)</span></label>
    <label class="switch"><input type="checkbox" role="switch" name="blip" ${eggs.blip ? "checked" : ""} ${eggs.on ? "" : "disabled"}><i></i><span>Sonido retro al escanear</span></label></fieldset>`,
  ready(form) {
    form.addEventListener("input", (e) => {
      const { name, value, checked } = e.target;
      if (name === "mode" || name === "family") {
        setLook({ [name]: value });
        store.set(LOOK_KEY, look);
        repaint();
      }
      if (name === "cursor") setCursor(value);
      if (name === "on") { setSound({ on: checked }); sound("check"); }
      if (name === "eggs") { setEggs({ on: checked }); form.querySelector("[name=blip]").disabled = !checked; }
      if (name === "blip") { setEggs({ blip: checked }); eggSound("lock"); }
      if (name === "volume") { setSound({ volume: Number(value) }); form.querySelector("output").textContent = value + " %"; sound("tick"); }
    });
  } });
