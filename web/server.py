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
import uuid
from datetime import timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

WEB = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(WEB)
sys.path.insert(0, os.path.join(ROOT, ".claude", "skills", "crypto-sniper", "scripts"))
import config as cfg  # noqa: E402
import scanner_bybit as sb  # noqa: E402
import sniper_engine as se  # noqa: E402
import trade_journal as tj  # noqa: E402

STATIC = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"), "/style.css": ("style.css", "text/css")}
LOCK = threading.Lock()   # un escaneo o una escritura de bitácora a la vez
SCANS = {}                # scan_id -> resultado del motor (el navegador nunca envía niveles ni puntaje)


def protections(budget):
    """Enfriamiento de 24 h y límite de señales en 24 h móviles."""
    cd = tj.cooldown_status(budget)
    now = tj._now()
    dates = sorted(d for d in (tj._parse(r["date"]) for r in tj.list_trades()) if d and d > now - timedelta(hours=24))
    blocks = []
    if cd["blocked"]:
        blocks.append({"code": "COOLDOWN", "reason": cd["reason"], "seconds": cd["remaining_seconds"]})
    if len(dates) >= cfg.MAX_SIGNALS_PER_24H:
        unlock = dates[-cfg.MAX_SIGNALS_PER_24H] + timedelta(hours=24)
        blocks.append({"code": "LIMIT", "reason": f"Máximo {cfg.MAX_SIGNALS_PER_24H} señales en 24 h.",
                       "seconds": int((unlock - now).total_seconds())})
    return {"blocks": blocks, "signals_24h": len(dates), "max_signals": cfg.MAX_SIGNALS_PER_24H}


def status(budget):
    return {"session": se.classify_session(), "protections": protections(budget),
            "trades": tj.list_trades()[::-1][:30], "stats": tj.stats(),
            "rules": {"min_score": cfg.MIN_SCORE, "min_rr": cfg.MIN_RR, "default_budget": cfg.DEFAULT_BUDGET_USDT,
                      "hash_max_age_min": cfg.SCAN_HASH_MAX_AGE_MIN}}


def candles(symbol, tf):
    if not symbol.isalnum() or tf not in ("15", "240"):
        raise ValueError("Par o temporalidad no válidos.")
    return sb.get_klines(symbol.upper(), tf, 200)


def scan(budget):
    res = se.evaluate(None, budget)
    if res.get("blocked") or res.get("error"):
        return {"blocked": True, "message": res.get("message") or res.get("error")}
    res["candles"] = {tf: candles(res["symbol"], tf) for tf in ("15", "240")}
    res["scan_id"] = uuid.uuid4().hex
    SCANS.clear()
    SCANS[res["scan_id"]] = res
    return res


def register(scan_id):
    """Registro MANUAL de un plan validado. Todo sale del escaneo guardado; la bitácora verifica la firma."""
    r = SCANS.get(scan_id)
    if not r:
        return {"error": "Ese escaneo ya no está disponible. Vuelve a escanear."}
    if not r["validated"]:
        return {"error": "Solo se puede registrar un PLAN VALIDADO."}
    return tj.add_signal(r["symbol"], r["budget_usdt"], r["plan"]["entry"], r["risk"]["sl_used"], r["plan"]["tp"],
                         reasons="web", atr=r["analysis"]["atr_15m"], score=r["score"], scan_hash=r["scan_hash"],
                         scan_ts=r["scan_timestamp"], session_status=r["session_status"])


def _budget(value):
    b = float(value or cfg.DEFAULT_BUDGET_USDT)
    if not 1 <= b <= 1_000_000:
        raise ValueError("Presupuesto fuera de rango (1 a 1.000.000 USDT).")
    return b


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", f"{ctype}; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'self'")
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
        if u.path in STATIC:
            name, ctype = STATIC[u.path]
            with open(os.path.join(WEB, name), "rb") as fh:
                return self._send(200, fh.read(), ctype)
        if u.path == "/api/status":
            return self._run(lambda: status(_budget(q.get("budget"))))
        if u.path == "/api/candles":
            return self._run(lambda: candles(q.get("symbol", "BTCUSDT"), q.get("tf", "15")))
        self._send(404, {"error": "no encontrado"})

    def do_POST(self):
        # La cabecera propia obliga a preflight CORS: otra web no puede escribir en tu bitácora.
        if not self._local() or self.headers.get("X-Sniper") != "1":
            return self._send(403, {"error": "petición no permitida"})
        try:
            body = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length") or 0), 10_000)) or b"{}")
        except ValueError:
            return self._send(400, {"error": "JSON no válido"})
        routes = {"/api/scan": lambda: scan(_budget(body.get("budget"))),
                  "/api/register": lambda: register(body.get("scan_id")),
                  "/api/trade/fill": lambda: tj.fill_trade(int(body["id"])),
                  "/api/trade/cancel": lambda: tj.cancel_trade(int(body["id"])),
                  "/api/trade/close": lambda: tj.close_trade(int(body["id"]), _price(body.get("exit")))}
        fn = routes.get(urlparse(self.path).path)
        if not fn:
            return self._send(404, {"error": "no encontrado"})
        with LOCK:
            self._run(fn)

    def log_message(self, *args):
        pass


def _price(value):
    p = float(value or 0)
    if not p > 0:
        raise ValueError("Precio de salida no válido.")
    return p


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    args = ap.parse_args()
    print(f"Crypto Sniper en http://127.0.0.1:{args.port}  (Ctrl+C para salir)")
    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()
