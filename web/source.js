// Fuentes de datos con fallback: proxy (motor en el navegador) -> servidor local -> datos en caché.
"use strict";
const JOURNAL_KEY = "sniper.journal", SECRET_KEY = "sniper.secret", PROXY_KEY = "sniper.proxy";
const proxyUrl = () => (localStorage.getItem(PROXY_KEY) || self.SNIPER_CONFIG.proxyUrl || "").trim().replace(/\/$/, "");

async function fetchJson(url, options = {}, timeout = 90000) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
  const data = await res.json();
  if (data && data.error) throw new Error(data.error);
  if (!res.ok) throw new Error("HTTP " + res.status);
  return data;
}

function localSource() {
  const post = (path, body) => fetchJson(path, { method: "POST", headers: { "Content-Type": "application/json", "X-Sniper": "1" }, body: JSON.stringify(body) });
  return {
    name: "local",
    label: "Servidor local",
    status: (budget) => fetchJson("api/status?budget=" + budget),
    radar: () => fetchJson("api/radar"),
    candles: (symbol, tf) => fetchJson(`api/candles?symbol=${symbol}&tf=${tf}`),
    scan: (budget, symbol, clock, full_size) => post("api/scan", { budget, symbol, clock, full_size }),
    whatIf: (scan_id, budget, level) => fetchJson("api/whatif?" + new URLSearchParams({ scan_id, budget, level })),
    register: (scan_id) => post("api/register", { scan_id }),
    trade: (action, id, exit) => post("api/trade", { action, id, exit }),
    restore: (row) => post("api/restore", { row }),
    exportJournal: () => fetchJson("api/journal"),
    importJournal: (data) => post("api/journal", data),
  };
}

function proxySource(url) {
  let secret = localStorage.getItem(SECRET_KEY);
  if (!secret) {
    secret = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(SECRET_KEY, secret);
  }
  const worker = new Worker("engine-worker.js"), pending = new Map();
  let next = 0, chain = Promise.resolve();
  worker.onmessage = ({ data }) => pending.get(data.id)?.(data);
  worker.onerror = (e) => { for (const done of pending.values()) done({ error: "El motor no pudo cargar: " + e.message }); };
  // Una operación cada vez: cada una recibe la bitácora actual y devuelve la nueva.
  const call = (op, args = {}) => {
    const run = () => new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, (d) => {
        pending.delete(id);
        if (d.error) return reject(new Error(d.error));
        if (d.journal) localStorage.setItem(JOURNAL_KEY, d.journal);
        if (d.result && d.result.error) return reject(new Error(d.result.error));
        resolve(d.result);
      });
      worker.postMessage({ id, op, args, url, secret, journal: localStorage.getItem(JOURNAL_KEY) || "" });
    });
    const result = chain.then(run);
    chain = result.catch(() => {});
    return result;
  };
  return {
    name: "proxy",
    label: "Proxy",
    status: (budget) => call("status", { budget }),
    radar: () => call("radar"),
    candles: async (symbol, tf) => {
      const d = await fetchJson(`${url}/bybit/v5/market/kline?category=linear&symbol=${symbol}&interval=${tf}&limit=200`, {}, 15000);
      if (d.retCode !== 0) throw new Error(d.retMsg);
      return d.result.list.reverse().map((r) => ({ ts: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4] }));
    },
    scan: (budget, symbol, clock, full_size) => call("scan", { budget, symbol, clock, full_size }),
    whatIf: (scan_id, budget, level) => call("whatif", { scan_id, budget, level }),
    register: (scan_id) => call("register", { scan_id }),
    trade: (action, id, exit) => call("trade", { action, id, exit }),
    restore: (row) => call("restore", { row }),
    exportJournal: () => call("export"),
    importJournal: (data) => call("import", { data }),
  };
}

// Elige la fuente disponible. Devuelve null si ninguna responde (la interfaz usa entonces la caché).
async function chooseSource() {
  const url = proxyUrl();
  if (url) {
    try { await fetchJson(url + "/api/health", {}, 5000); return proxySource(url); } catch { /* probar el local */ }
  }
  try {
    const h = await fetchJson("api/health", {}, 4000);
    if (h.service === "crypto-sniper-local") return localSource();
  } catch { /* sin servidor local */ }
  return null;
}
