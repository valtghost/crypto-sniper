// CORS del Worker: la cabecera debe salir en todas las respuestas, también sin variables en Cloudflare.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ORIGIN = "https://valtghost.github.io";
const load = async () => (await import(pathToFileURL(path.join(__dirname, "..", "proxy", "worker.js")).href)).default;
const ask = async (route, { method = "GET", origin = ORIGIN, env = {} } = {}) =>
  (await load()).fetch(new Request("https://worker.test" + route, { method, headers: origin ? { Origin: origin } : {} }), env);
const allow = (r) => r.headers.get("Access-Control-Allow-Origin");

test("sin variables, el frontend publicado pasa en éxitos, preflight y errores", async () => {
  const cases = [["/api/health", "GET", 200], ["/api/health", "OPTIONS", 204], ["/nada", "GET", 404], ["/api/oi", "GET", 400], ["/api/health", "POST", 405]];
  for (const [route, method, status] of cases) {
    const r = await ask(route, { method });
    assert.equal(r.status, status, method + " " + route);
    assert.equal(allow(r), ORIGIN, method + " " + route);
  }
});

test("502 y respuesta cacheada llevan CORS", async () => {
  const real = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => { throw new Error("caída"); };
    const bad = await ask("/bybit/v5/market/tickers?symbol=X");
    assert.equal(bad.status, 502);
    assert.equal(allow(bad), ORIGIN);
    globalThis.fetch = async () => { calls++; return new Response('{"retCode":0}'); };
    for (let i = 0; i < 2; i++) assert.equal(allow(await ask("/bybit/v5/market/tickers?symbol=Y")), ORIGIN);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = real; }
});

test("otro origen se rechaza; sin Origin responde; la variable manda", async () => {
  const other = await ask("/api/health", { origin: "https://otro.example" });
  assert.equal(other.status, 403);
  assert.equal(allow(other), null);
  assert.equal((await ask("/api/health", { origin: null })).status, 200);
  assert.equal(allow(await ask("/api/health", { env: { ALLOWED_ORIGINS: ORIGIN + "/" } })), ORIGIN);
  assert.equal(allow(await ask("/api/health", { env: { ALLOWED_ORIGINS: "*" } })), "*");
});

test("CoinGecko con 429 o 5xx: última respuesta buena o vacío controlado, nunca 502", async () => {
  const real = globalThis.fetch, now = Date.now;
  const route = "/coingecko/coins/markets?vs_currency=usd&ids=bitcoin";
  const get = async (r) => { const x = await ask(r); return [x.status, allow(x), x.headers.get("X-Data-State"), await x.text()]; };
  try {
    globalThis.fetch = async () => new Response("limit", { status: 429 });
    assert.deepEqual(await get(route), [200, ORIGIN, "degraded", "[]"]);
    assert.deepEqual(await get("/coingecko/search?query=btc"), [200, ORIGIN, "degraded", '{"coins":[]}']);
    globalThis.fetch = async () => new Response('[{"id":"bitcoin"}]');
    assert.deepEqual(await get(route), [200, ORIGIN, "ok", '[{"id":"bitcoin"}]']);
    globalThis.fetch = async () => new Response("caído", { status: 503 });
    Date.now = () => now() + 200_000; // caducada como fresca
    assert.deepEqual(await get(route), [200, ORIGIN, "stale", '[{"id":"bitcoin"}]']);
    Date.now = () => now() + 7 * 3600_000; // demasiado vieja
    assert.equal((await get(route))[2], "degraded");
  } finally { globalThis.fetch = real; Date.now = now; }
});

test("un rechazo de Bybit (par sin spot) llega con 200 y retCode, sin guardarse", async () => {
  const real = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => { calls++; return new Response('{"retCode":10001,"retMsg":"Not supported symbols"}'); };
    for (let i = 0; i < 2; i++) {
      const r = await ask("/bybit/v5/market/tickers?category=spot&symbol=NOSPOT");
      assert.equal(r.status, 200);
      assert.equal(allow(r), ORIGIN);
      assert.equal((await r.json()).retCode, 10001);
    }
    assert.equal(calls, 2);
  } finally { globalThis.fetch = real; }
});
