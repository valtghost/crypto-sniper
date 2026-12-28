"""Interfaz web local del francotirador. Solo lectura de mercado: no coloca órdenes ni usa API keys.

    python web/server.py            # abre http://127.0.0.1:8765

Reutiliza el motor de .claude/skills/crypto-sniper/scripts (las mismas reglas que la skill y el servidor MCP).
Los gates, la firma HMAC y la bitácora (trade_journal.csv) se validan AQUÍ, en Python; el navegador solo dibuja.
"""
import argparse
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

WEB = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(WEB)
sys.path.insert(0, WEB)
sys.path.insert(0, os.path.join(ROOT, ".claude", "skills", "crypto-sniper", "scripts"))
import engine_api as api  # noqa: E402
import scanner_bybit as sb  # noqa: E402

FILES = ("index.html", "style.css", "app.js", "source.js", "humanize.js", "look.js", "motion.js", "dialogs.js", "cursor.js", "sounds.js", "settings.js",
         "layout.js", "hud.js", "alarm.js", "riesgo.js", "practice.js", "discipline.js", "eggs.js", "scenarios.json", "config.js", "engine-worker.js")
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json"}
CSP = ("default-src 'self'; script-src 'self' https://cdn.jsdelivr.net https://unpkg.com 'wasm-unsafe-eval'; worker-src 'self'; "
       "style-src 'self' 'unsafe-inline'; connect-src 'self' https: http://127.0.0.1:* http://localhost:*")
LOCK = threading.Lock()   # un escaneo o una escritura de bitácora a la vez


def candles(symbol, tf):
    if tf not in ("15", "240"):
        raise ValueError("Temporalidad no válida.")
    return sb.get_klines(api.check_symbol(symbol), tf, 200)


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", f"{ctype}; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", CSP)
        self.end_headers()
        self.wfile.write(data)

    def _local(self):
        """Rechaza peticiones dirigidas a otro host (protege contra DNS rebinding)."""
        return self.headers.get("Host", "").split(":")[0] in ("127.0.0.1", "localhost")

    def _run(self, fn):
        try:
            self._send(200, fn())
        except ValueError as exc:
            self._send(400, {"error": str(exc)})
        except Exception as exc:  # red caída, etc.
            self._send(502, {"error": f"{type(exc).__name__}: {exc}"})

    def do_GET(self):
        if not self._local():
            return self._send(403, {"error": "host no permitido"})
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        name = "index.html" if u.path == "/" else u.path[1:]
        if name in FILES:
            with open(os.path.join(WEB, name), "rb") as fh:
                return self._send(200, fh.read(), TYPES[os.path.splitext(name)[1]])
        routes = {"/api/health": lambda: {"ok": True, "service": "crypto-sniper-local"},
                  "/api/status": lambda: api.status(q.get("budget")),
                  "/api/radar": api.radar,
                  "/api/journal": api.export_journal,
                  "/api/whatif": lambda: api.what_if(q.get("scan_id"), q.get("budget"), q.get("level")),
                  "/api/candles": lambda: candles(q.get("symbol", "BTCUSDT"), q.get("tf", "15"))}
        if u.path in routes:
            return self._run(routes[u.path])
        self._send(404, {"error": "no encontrado"})

    def do_POST(self):
        # La cabecera propia obliga a preflight CORS: otra web no puede escribir en tu bitácora.
        if not self._local() or self.headers.get("X-Sniper") != "1":
            return self._send(403, {"error": "petición no permitida"})
        try:
            body = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length") or 0), 2_000_000)) or b"{}")
        except ValueError:
            return self._send(400, {"error": "JSON no válido"})
        routes = {"/api/scan": lambda: api.scan(body.get("budget"), body.get("symbol"), body.get("clock"), body.get("full_size")),
                  "/api/register": lambda: api.register(body.get("scan_id")),
                  "/api/trade": lambda: api.trade(body.get("action"), body.get("id"), body.get("exit")),
                  "/api/restore": lambda: api.restore_trade(body.get("row")),
                  "/api/journal": lambda: api.import_journal(body)}
        fn = routes.get(urlparse(self.path).path)
        if not fn:
            return self._send(404, {"error": "no encontrado"})
        with LOCK:
            self._run(fn)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    args = ap.parse_args()
    print(f"Crypto Sniper en http://127.0.0.1:{args.port}  (Ctrl+C para salir)")
    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()
