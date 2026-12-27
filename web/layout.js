// Pestañas y radar plegable. La ficha y el HUD no se mueven de sitio en el DOM: hay una sola, y style.css la fija a la derecha o abajo.
"use strict";
const TABS = ["aim", "analysis", "journal"];
function setTab(name) {
  if (!TABS.includes(name) || document.body.dataset.tab === name) return;
  document.body.dataset.tab = name;
  for (const t of TABS) $("tab-" + t).hidden = t !== name;
  pickSeg($("tabs"), $("tabs").querySelector(`[data-go=${name}]`));
  if (name === "analysis" && state.scan) renderMonteCarlo(state.scan);   // oculto no tenía tamaño para dibujarse
  if (scrollY) scrollTo(0, 0);
  enter($("tab-" + name).children);
}
function mountLayout() {
  document.addEventListener("click", (e) => { const b = e.target.closest("[data-go]"); if (b) setTab(b.dataset.go); });
  $("radarMore").onclick = () => {
    const all = $("radar").classList.toggle("all");
    $("radarMore").setAttribute("aria-expanded", all);
    $("radarMore").firstElementChild.textContent = all ? "Ver menos" : "Ver más pares";
  };
}
