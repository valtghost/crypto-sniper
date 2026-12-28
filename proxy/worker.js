// Proxy ligero de Crypto Sniper (Cloudflare Workers). Solo GET a endpoints PÚBLICOS: sin claves, sin órdenes, sin datos de usuario.
// Variables (todas opcionales): ALLOWED_ORIGINS ("*" o lista separada por comas; sin ella, DEFAULT_ORIGINS), CACHE_TTL_SECONDS (15-60), RATE_LIMIT_PER_MIN, BYBIT_BASE.

const UA = { "User-Agent": "crypto-sniper-research" };
const BYBIT_PATHS = new Set(["tickers", "kline", "open-interest", "funding/history", "instruments-info"]);
const CG_PATHS = new Set(["search", "coins/markets"]);
const RSS = {
  CoinDesk: "https://www.coindesk.com/arc/outboundfeeds/rss/",
  Cointelegraph: "https://cointelegraph.com/rss",
  Decrypt: "https://decrypt.co/feed",
  "The Block": "https://www.theblock.co/rss.xml",
};
const LLAMA = "https://defillama-datasets.llama.fi";

const cache = new Map(); // caché en memoria del isolate (best-effort)
const hits = new Map(); // límite por IP en memoria del isolate (best-effort, no global)

const clamp = (v, lo, hi, d) => (Number.isFinite(+v) && v !== "" && v != null ? Math.min(hi, Math.max(lo, +v)) : d);
const bybitBase = (env) => (env.BYBIT_BASE || "https://api.bybit.com").replace(/\/$/, "");

async function cached(key, ttl, fn) {
  const c = cache.get(key);
  if (c && Date.now() - c.t < ttl * 1000) return c.v;
  const v = await fn();
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  cache.set(key, { t: Date.now(), v });
  return v;
}

async function getText(url, init = {}) {
  const res = await fetch(url, { ...init, headers: { ...UA, ...init.headers }, signal: AbortSignal.timeout(12000) });
  return { status: res.status, text: await res.text() };
}
async function getJson(url, init) {
  const r = await getText(url, init);
  if (r.status !== 200) throw Object.assign(new Error("HTTP " + r.status), { status: r.status });
  return JSON.parse(r.text);
}

/* ---------- CoinGecko: dato secundario con cuota muy corta ---------- */
const CG_TTL = 150; // s en caché como dato fresco
const CG_STALE = 6 * 3600; // s que vale la última respuesta buena si CoinGecko falla

// Nunca propaga el fallo (429, 5xx, red): última respuesta buena o, sin ella, un vacío con la forma que espera el motor.
async function coingecko(target, sub) {
  // La búsqueda (símbolo -> id) casi no cambia: guardarla mucho ahorra la mitad de la cuota.
  const [fresh, old_ok] = sub === "search" ? [CG_STALE, 7 * 86400] : [CG_TTL, CG_STALE];
  try {
    const body = await cached(target, fresh, async () => {
      const x = await getText(target);
      if (x.status !== 200) throw new Error("upstream " + x.status);
      JSON.parse(x.text); // una página de error con 200 no se guarda
      return x.text;
    });
    return { body, state: "ok" };
  } catch {
    const old = cache.get(target); // cached() solo guarda respuestas buenas y no las borra al caducar
    if (old && Date.now() - old.t < old_ok * 1000) return { body: old.v, state: "stale" };
    return { body: sub === "search" ? { coins: [] } : [], state: "degraded" };
  }
}

/* ---------- open interest agregado ---------- */
async function openInterest(env, symbol, price) {
  const m = symbol.match(/^(\d+)?(.+?)USDT$/) || [null, null, symbol];
  const mult = m[1] ? +m[1] : 1, base = m[2];
  const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
  // Cada fuente devuelve USD, o null si el par no está listado; lanza si la fuente falló.
  const sources = {
    Bybit: async () => num((await getJson(`${bybitBase(env)}/v5/market/tickers?category=linear&symbol=${symbol}`)).result.list[0]?.openInterestValue),
    Binance: async () => {
      const r = await getText(`https://fapi.binance.com/fapi/v1/openInterest?symbol=${symbol}`);
      if (r.status === 400) return null;
      if (r.status !== 200) throw new Error("HTTP " + r.status);
      return num(JSON.parse(r.text).openInterest) * price;
    },
    OKX: async () => num((await getJson(`https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=${base}-USDT-SWAP`)).data?.[0]?.oiUsd),
    Gate: async () => {
      const r = await getText(`https://api.gateio.ws/api/v4/futures/usdt/contracts/${base}_USDT`);
      if (r.status === 400 || r.status === 404) return null;
      const j = JSON.parse(r.text);
      return num(j.position_size) * num(j.quanto_multiplier, 1) * num(j.mark_price, price);
    },
    Bitget: async () => {
      const r = await getText(`https://api.bitget.com/api/v2/mix/market/open-interest?symbol=${symbol}&productType=USDT-FUTURES`);
      return num(JSON.parse(r.text).data?.openInterestList?.[0]?.size) * price;
    },
    Hyperliquid: async () => {
      const [meta, ctxs] = await cached("hl", 60, () => getJson("https://api.hyperliquid.xyz/info",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "metaAndAssetCtxs" }) }));
      const i = meta.universe.findIndex((u) => u.name === (mult === 1000 ? "k" : "") + base && !u.isDelisted);
      return i < 0 ? null : num(ctxs[i].openInterest) * num(ctxs[i].markPx);
    },
  };
  const per = {}, failed = [];
  await Promise.all(Object.entries(sources).map(async ([name, fn]) => {
    try { const v = await fn(); if (v > 0) per[name] = Math.round(v); } catch { failed.push(name); }
  }));
  const total = Object.values(per).reduce((a, b) => a + b, 0);
  return { per_exchange_usd: per, total_usd: total || null, exchanges: Object.keys(per).sort(), failed };
}

/* ---------- calendario y noticias ---------- */
async function calendar() {
  try {
    const list = await getJson("https://nfs.faireconomy.media/ff_calendar_thisweek.json");
    const events = list.filter((e) => e.impact === "High" && e.country === "USD")
      .map((e) => ({ time_utc: new Date(e.date).toISOString().replace(/\.\d+Z$/, "Z"), name: e.title, impact: "high", source: "ForexFactory" }));
    return { ok: true, events };
  } catch { return { ok: false, events: [] }; }
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, e) => e[0] === "#"
    ? String.fromCodePoint(parseInt(e.slice(e[1] === "x" ? 2 : 1), e[1] === "x" ? 16 : 10) || 32) : ENTITIES[e] ?? all).trim();
const tag = (xml, name) => decode((xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)) || [])[1] || "");

async function rss(source, url) {
  const r = await getText(url);
  if (r.status !== 200) throw new Error("HTTP " + r.status);
  return r.text.split(/<item[\s>]/).slice(1).map((x) => ({ source, title: tag(x, "title"), link: tag(x, "link"), ts: Date.parse(tag(x, "pubDate")) / 1000 }))
    .filter((i) => i.title && i.ts);
}
async function news(env, base, name, ttl) {
  const general = await cached("news", ttl, async () => {
    const items = [], sources_ok = [];
    const jobs = Object.entries(RSS).map(([s, url]) => [s, () => rss(s, url)]);
    for (const type of ["delistings", "new_crypto", "latest_bybit_news"]) {
      jobs.push([`Bybit/${type}`, async () => (await getJson(`${bybitBase(env)}/v5/announcements/index?locale=en-US&type=${type}&limit=30`)).result.list
        .map((a) => ({ source: `Bybit/${type}`, title: `${a.title} ${a.description || ""}`.trim(), link: a.url, ts: a.dateTimestamp / 1000 }))]);
    }
    await Promise.all(jobs.map(async ([s, fn]) => { try { items.push(...(await fn())); sources_ok.push(s); } catch { /* fuente caída */ } }));
    return { items, sources_ok };
  });
  const out = { items: [...general.items], sources_ok: [...general.sources_ok] };
  try {
    const q = name && name.length >= 4 ? `"${name}" OR "$${base}"` : `"$${base}"`;
    out.items.push(...(await rss("GoogleNews", `https://news.google.com/rss/search?q=${encodeURIComponent(q + " crypto when:2d")}&hl=en-US&gl=US&ceid=US:en`)));
    out.sources_ok.push("GoogleNews(activo)");
  } catch { /* fuente caída */ }
  return out;
}

/* ---------- desbloqueos (DefiLlama) ---------- */
const norm = (x) => (x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const strip = (x) => norm(x).replace(/(foundation|protocol|network|labs|dao|token)$/, "");
async function unlocks(base, name) {
  const index = await cached("llama_index", 3600, async () =>
    Object.entries(await getJson(`${LLAMA}/emissionsBreakdown`)).map(([k, v]) => [k, v.name]));
  const names = new Set([norm(name), norm(base)].filter(Boolean));
  const match = index.find(([k, n]) => names.has(norm(n)) || names.has(norm(k))) || index.find(([k, n]) => names.has(strip(n)) || names.has(strip(k)));
  const slugs = [...new Set([(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), base.toLowerCase(), match?.[0]].filter(Boolean))];
  let doc = null, events = [];
  for (const slug of slugs) {
    const r = await getText(`${LLAMA}/emissions/${encodeURIComponent(slug)}`);
    if (r.status !== 200 || !r.text.startsWith("{")) continue;
    const d = JSON.parse(r.text);
    if (!d.documentedData) continue;
    const ev = d.metadata?.unlockEvents || d.unlockEvents || [];
    if (!doc || ev.length) { doc = d; events = ev; }
    if (ev.length) break;
  }
  if (!doc) return { covered: false, events: [] };
  const now = Date.now() / 1000;
  return {
    covered: true, protocol: doc.name,
    events: events.filter((e) => e.timestamp >= now && e.timestamp <= now + 30 * 86400).map((e) => ({
      timestamp: e.timestamp,
      amount: (e.cliffAllocations || []).filter((c) => c.category !== "noncirculating").reduce((a, c) => a + c.amount, 0),
    })).filter((e) => e.amount > 0),
  };
}

/* ---------- enrutado ---------- */
// Si no hay variable en Cloudflare, solo entra el frontend publicado.
const DEFAULT_ORIGINS = "https://valtghost.github.io";

function corsHeaders(req, env) {
  // Un origen no lleva barra final ni ruta: se quita la barra por si la variable se escribió con ella.
  const allowed = (env.ALLOWED_ORIGINS || DEFAULT_ORIGINS).split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
  const origin = req.headers.get("Origin");
  const h = { "Vary": "Origin", "X-Content-Type-Options": "nosniff" };
  if (!origin) return { headers: h, ok: true };
  if (allowed.includes("*")) return { headers: { ...h, "Access-Control-Allow-Origin": "*" }, ok: true };
  if (allowed.includes(origin)) return { headers: { ...h, "Access-Control-Allow-Origin": origin }, ok: true };
  return { headers: h, ok: false };
}

function limited(req, env) {
  const ip = req.headers.get("CF-Connecting-IP") || "local", now = Date.now();
  const max = clamp(env.RATE_LIMIT_PER_MIN, 10, 2000, 180);
  const h = hits.get(ip);
  if (!h || now - h.t > 60000) { if (hits.size > 5000) hits.clear(); hits.set(ip, { t: now, n: 1 }); return false; }
  return ++h.n > max;
}

export default {
  async fetch(req, env = {}) {
    const cors = corsHeaders(req, env);
    const reply = (body, status = 200, extra = {}) =>
      new Response(typeof body === "string" ? body : JSON.stringify(body),
        { status, headers: { "Content-Type": "application/json; charset=utf-8", ...cors.headers, ...extra } });
    if (!cors.ok) return reply({ error: "origen no permitido" }, 403);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors.headers,
      "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" } });
    try {
      if (req.method !== "GET") return reply({ error: "solo GET" }, 405);
      if (limited(req, env)) return reply({ error: "demasiadas peticiones" }, 429, { "Retry-After": "60" });

      const url = new URL(req.url), path = url.pathname, q = url.searchParams;
      const ttl = clamp(env.CACHE_TTL_SECONDS, 15, 60, 30);
      const safe = (v, max = 40) => String(v || "").replace(/[^\p{L}\p{N} .\-]/gu, "").slice(0, max);
      if (path === "/api/health") return reply({ ok: true, service: "crypto-sniper-proxy" });
      if (path.startsWith("/bybit/v5/market/") || path.startsWith("/coingecko/")) {
        const isBybit = path.startsWith("/bybit/");
        const sub = path.slice(isBybit ? "/bybit/v5/market/".length : "/coingecko/".length);
        if (!(isBybit ? BYBIT_PATHS : CG_PATHS).has(sub)) return reply({ error: "ruta no permitida" }, 404);
        const target = (isBybit ? `${bybitBase(env)}/v5/market/` : "https://api.coingecko.com/api/v3/") + sub + url.search;
        if (!isBybit) {
          const { body, state } = await coingecko(target, sub);
          return reply(body, 200, { "X-Data-State": state });
        }
        // El listado de instrumentos casi no cambia y se pide en cada escaneo: se guarda 1 h para no agotar la cuota de Bybit.
        try {
          return reply(await cached(target, sub === "instruments-info" ? 3600 : ttl, async () => {
            const x = await getText(target);
            if (x.status !== 200) throw new Error("upstream " + x.status);
            if (JSON.parse(x.text).retCode !== 0) throw Object.assign(new Error("Bybit"), { body: x.text }); // no cachear errores
            return x.text;
          }));
        } catch (e) {
          // Un rechazo de Bybit (p. ej. el par no existe en spot) no es un fallo del proxy: se entrega tal cual y el motor lee retCode.
          if (e.body) return reply(e.body);
          throw e;
        }
      }
      if (path === "/api/oi") {
        const symbol = safe(q.get("symbol")).toUpperCase(), price = +q.get("price");
        if (!/^[A-Z0-9]+USDT$/.test(symbol) || !(price > 0)) return reply({ error: "parámetros no válidos" }, 400);
        return reply(await cached("oi:" + symbol, ttl, () => openInterest(env, symbol, price)));
      }
      if (path === "/api/calendar") return reply(await cached("cal", 60, calendar));
      if (path === "/api/news" || path === "/api/unlocks") {
        const base = safe(q.get("base")).toUpperCase(), name = safe(q.get("name"));
        if (!/^[A-Z0-9]{1,20}$/.test(base)) return reply({ error: "parámetros no válidos" }, 400);
        const key = `${path}:${base}:${name}`;
        return reply(await cached(key, ttl, () => (path === "/api/news" ? news(env, base, name, ttl) : unlocks(base, name))));
      }
      return reply({ error: "no encontrado" }, 404);
    } catch (e) {
      return reply({ error: "fuente no disponible: " + e.message }, 502);
    }
  },
};
