// Modo proxy: ejecuta el MISMO motor Python (Pyodide) en un Web Worker; los datos salen del proxy.
"use strict";
// Dos CDN oficiales del mismo paquete: si uno está bloqueado en tu red, se usa el otro.
const PYODIDE_CDNS = ["https://cdn.jsdelivr.net/pyodide/v0.28.3/full/", "https://unpkg.com/pyodide@0.28.3/"];
const SCRIPTS = ["config", "scanner_bybit", "market_intel", "risk_calculator", "simulate_trade", "sniper_engine", "trade_journal", "chart_generator"];
let py, proxy;

async function text(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new Error("No se pudo cargar " + url);
  return r.text();
}

// XHR síncrono (permitido dentro de un Worker): es la base del `requests` mínimo que usa el motor.
self.httpSync = (url, body) => {
  const x = new XMLHttpRequest();
  x.open(body ? "POST" : "GET", url, false);
  if (body) x.setRequestHeader("Content-Type", "application/json");
  x.send(body || null);
  return JSON.stringify([x.status, x.responseText, x.getResponseHeader("content-type") || ""]);
};

async function init(url, secret) {
  proxy = url.replace(/\/$/, "");
  let base;
  for (const cdn of PYODIDE_CDNS) {
    try { importScripts(cdn + "pyodide.js"); base = cdn; break; } catch { /* probar el siguiente */ }
  }
  if (!base) throw new Error("No se pudo descargar el motor (CDN de Pyodide bloqueado o sin conexión).");
  py = await loadPyodide({ indexURL: base });
  const dir = "/app/.claude/skills/crypto-sniper/scripts";
  py.FS.mkdirTree(dir);
  py.FS.mkdirTree("/app/web");
  const files = [...SCRIPTS.map((n) => [`py/${n}.py`, `${dir}/${n}.py`]), ["py/engine_api.py", "/app/web/engine_api.py"],
    ["py/browser_boot.py", "/app/web/browser_boot.py"], ["py/calibration.json", "/app/calibration.json"], ["py/macro_events.json", "/app/macro_events.json"]];
  await Promise.all(files.map(async ([from, to]) => py.FS.writeFile(to, await text(from))));
  py.globals.set("PROXY", proxy);
  py.globals.set("SECRET", secret);
  py.runPython(`
import os, sys
os.environ["SNIPER_SECRET"] = SECRET
sys.path[:0] = ["/app/web", "/app/.claude/skills/crypto-sniper/scripts"]
import browser_boot
browser_boot.install(PROXY)
`);
}

let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    const { id, op, args, journal, url, secret } = data;
    try {
      if (!py) await init(url, secret);
      py.globals.set("REQ", JSON.stringify({ op, args, journal }));
      const out = JSON.parse(py.runPython("browser_boot.handle(REQ)"));
      self.postMessage({ id, ...out });
    } catch (e) {
      py = op === "init" ? null : py;
      self.postMessage({ id, error: String(e.message || e).split("\n").filter(Boolean).pop() });
    }
  });
};
