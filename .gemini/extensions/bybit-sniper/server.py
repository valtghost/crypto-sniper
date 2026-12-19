"""Servidor MCP (stdio, JSON-RPC 2.0) para Bybit v5 público (solo lectura, sin API key).

Reutiliza la lógica de .claude/skills/crypto-sniper/scripts. No ejecuta órdenes.
IMPORTANTE: stdout es solo para el protocolo; los logs van a stderr.
"""
import base64
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.normpath(os.path.join(
    HERE, "..", "..", "..", ".claude", "skills", "crypto-sniper", "scripts"))
sys.path.insert(0, SCRIPTS)

import chart_generator as cg  # noqa: E402
import market_intel as mi  # noqa: E402
import risk_calculator as rc  # noqa: E402
import sniper_engine as se  # noqa: E402
import scanner_bybit as sb  # noqa: E402
import simulate_trade as st  # noqa: E402
import trade_journal as tj  # noqa: E402

PROTOCOL_VERSION = "2024-11-05"
SYMBOL = {"type": "string", "description": "Par de futuros lineales, p. ej. SOLUSDT"}
INTERVAL = {"type": "string", "default": "15",
            "description": "Minutos: 1,3,5,15,30,60,120,240,360,720 o D,W,M"}
NUM = {"type": "number"}


def _chart(a):
    path = cg.build_chart(
        a["symbol"].upper(), str(a.get("interval", "15")), int(a.get("limit", 80)),
        a.get("out"), a.get("entry"), a.get("sl"), a.get("tp"))
    with open(path, "rb") as fh:
        b64 = base64.b64encode(fh.read()).decode()
    return {"content": [
        {"type": "text", "text": f"Gráfico generado: {path}\nRevísalo visualmente antes de aprobar el disparo."},
        {"type": "image", "data": b64, "mimeType": "image/png"},
    ]}


def _text(data):
    return {"content": [{"type": "text", "text": json.dumps(data, indent=2, ensure_ascii=False)}]}


def _evaluate(a):
    r = se.evaluate(a.get("symbol"), float(a["budget"]) if a.get("budget") else None, a.get("calendar_evidence"), int(a.get("runs", 10000)))
    if r.get("blocked") or r.get("error"):
        return _text(r)
    return _text({"report": se.render_report(r), **{k: v for k, v in r.items() if k != "analysis"}})


TOOLS = {
    "get_top_volatile_pairs": {
        "description": "Top de pares USDT perpetuos por variación 24h (volumen > 50M USDT), con funding y OI.",
        "schema": {"type": "object", "properties": {"limit": {"type": "integer", "default": 5}}},
        "run": lambda a: _text(sb.get_top_volatile_pairs(int(a.get("limit", 5)))),
    },
    "get_klines": {
        "description": "Velas OHLCV cronológicas de un par (la última puede estar abierta).",
        "schema": {"type": "object", "required": ["symbol"], "properties": {
            "symbol": SYMBOL, "interval": INTERVAL,
            "limit": {"type": "integer", "default": 60, "maximum": 200}}},
        "run": lambda a: _text(sb.get_klines(a["symbol"].upper(), str(a.get("interval", "15")),
                                             min(int(a.get("limit", 60)), 200))),
    },
    "get_funding_history": {
        "description": "Últimos funding rates (%) de un par.",
        "schema": {"type": "object", "required": ["symbol"], "properties": {"symbol": SYMBOL}},
        "run": lambda a: _text(sb.get_funding_history(a["symbol"].upper())),
    },
    "get_open_interest": {
        "description": "Open interest por hora de un par (últimas 6 horas).",
        "schema": {"type": "object", "required": ["symbol"], "properties": {"symbol": SYMBOL}},
        "run": lambda a: _text(sb.get_open_interest(a["symbol"].upper())),
    },
    "get_market_analysis": {
        "description": "Datos deterministas 4H + 15m (velas cerradas): trend_4h (EMA20/50), atr_15m, ote_fvg_confluence, FVG, Fibonacci, "
                       "liquidez, sweep_risk, leverage_pump (OI agregado Bybit+Binance+OKX+Gate / market cap) y plan tentativo. Sin símbolo usa el par más volátil sin operación PENDING/OPEN; "
                       "respeta el enfriamiento de 24 h. Para el veredicto usa sniper_evaluate.",
        "schema": {"type": "object", "properties": {"symbol": SYMBOL, "budget": NUM}},
        "run": lambda a: _text(sb.build_analysis(a.get("symbol"), a.get("budget"))),
    },
    "generate_chart": {
        "description": "Genera y devuelve un gráfico PNG (velas, FVG sin mitigar, Fibonacci/OTE, EQH/EQL) con "
                       "líneas opcionales de entrada, SL y TP. Revísalo SIEMPRE antes de aprobar un disparo.",
        "schema": {"type": "object", "required": ["symbol"], "properties": {
            "symbol": SYMBOL, "interval": INTERVAL, "limit": {"type": "integer", "default": 80},
            "entry": NUM, "sl": NUM, "tp": NUM,
            "out": {"type": "string", "description": "Ruta de salida opcional (.png)"}}},
        "run": _chart,
    },
    "calculate_risk": {
        "description": "Tamaño de posición y apalancamiento arriesgando máx. 5% del presupuesto. "
                       "Aprueba solo con R:R >= 1:2.5.",
        "schema": {"type": "object", "required": ["budget", "entry", "sl", "tp"],
                   "properties": {**{k: NUM for k in ("budget", "entry", "sl", "tp")},
                                  "atr": {"type": "number", "description": "ATR(14) 15m: activa el piso 1.2xATR del SL"}}},
        "run": lambda a: _text(rc.calculate_sniper_risk(
            float(a["budget"]), float(a["entry"]), float(a["sl"]), float(a["tp"]),
            atr=float(a["atr"]) if a.get("atr") else None)),
    },
    "news_and_calendar": {
        "description": "Calendario macro AUTOMÁTICO (Forex Factory, alto impacto USD, con hora Lima) y noticias de las últimas 24 h del activo "
                       "(RSS CoinDesk/Cointelegraph/Decrypt/The Block + anuncios de Bybit: listados y delistados), con noticias adversas marcadas.",
        "schema": {"type": "object", "required": ["symbol"], "properties": {"symbol": SYMBOL,
                   "project_name": {"type": "string", "description": "Nombre del proyecto (opcional) para afinar la búsqueda"}}},
        "run": lambda a: _text(mi.gather(a["symbol"].upper(), 0, a.get("project_name"))),  # incluye desbloqueos (necesita precio/mcap para el % y no los tiene aquí)
    },
    "session_status": {
        "description": "Clasifica la hora actual en America/Lima (UTC-5): OPTIMAL_SESSION (L-V 07:30-11:30), SECONDARY_SESSION "
                       "(L-V 19:00-22:00), OFF_HOURS (resto L-V) o WEEKEND. Fuera de las dos primeras no puede haber PLAN VALIDADO.",
        "schema": {"type": "object", "properties": {}},
        "run": lambda a: _text(se.classify_session()),
    },
    "sniper_evaluate": {
        "description": "MOTOR PRINCIPAL. Escaneo + plan + riesgo + simulación + matriz de puntuación (0-100) + hard gates. "
                       "Devuelve el informe de 3 bloques (auditoría, veredicto + resumen, invalidación) y los números. "
                       "Puntaje >= 80 y todos los gates PASS (incl. sesión institucional hora Lima y filtro de pump apalancado y noticia adversa) = PLAN VALIDADO; si no, PLAN CONDICIONAL (solo referencia). "
                       "Devuelve scan_hash, scan_timestamp y session_status para journal_log_signal.",
        "schema": {"type": "object", "properties": {
            "symbol": SYMBOL, "budget": {"type": "number", "description": "USDT; por defecto DEFAULT_BUDGET_USDT (200)"},
            "calendar_evidence": {"type": "string", "description": "Fuente verificada de que NO hay eventos macro de alto impacto en 60 min (si no hay, omítelo: 0 pts)"},
            "runs": {"type": "integer", "default": 10000}}},
        "run": lambda a: _evaluate(a),
    },
    "simulate_trade": {
        "description": "Monte Carlo (10.000 corridas) + replay histórico de la operación planeada: probabilidad de tocar "
                       "TP antes que SL con velas recientes de Bybit. Ejecutar tras calculate_risk.",
        "schema": {"type": "object", "required": ["symbol", "entry", "sl", "tp"], "properties": {
            "symbol": SYMBOL, **{k: NUM for k in ("entry", "sl", "tp")},
            "interval": {"type": "string", "description": "Temporalidad en minutos (default 15)"},
            "horizon": {"type": "integer", "description": "Velas de duración máxima (default 96)"}}},
        "run": lambda a: _text(st.simulate(
            sb.get_klines(a["symbol"].upper(), a.get("interval", "15"), 1000),
            float(a["entry"]), float(a["sl"]), float(a["tp"]), int(a.get("horizon", 96)))),
    },
    "journal_log_signal": {
        "description": "Registra como PENDING (orden limit) una señal VALIDADA. Exige score >= 80 con scan_hash/scan_ts emitidos por "
                       "sniper_evaluate (firma HMAC), riesgo aprobado con piso ATR, sin enfriamiento, par libre y margen libre. "
                       "Caduca solo (8/16 velas de 15m).",
        "schema": {"type": "object", "required": ["symbol", "budget", "entry", "sl", "tp", "score", "scan_hash", "scan_ts", "session_status"], "properties": {
            "symbol": SYMBOL, **{k: NUM for k in ("budget", "entry", "sl", "tp", "score", "atr")},
            "scan_hash": {"type": "string", "description": "scan_hash que devolvió sniper_evaluate"},
            "scan_ts": {"type": "integer", "description": "scan_timestamp que devolvió sniper_evaluate"},
            "session_status": {"type": "string", "description": "session_status que devolvió sniper_evaluate (OPTIMAL_SESSION o SECONDARY_SESSION)"},
            "expiry_candles": {"type": "integer"},
            "reasons": {"type": "string", "description": "Argumentos clave de la señal"}}},
        "run": lambda a: _text(tj.add_signal(a["symbol"], a["budget"], a["entry"], a["sl"], a["tp"],
                                             a.get("reasons", ""), atr=a.get("atr"), score=a["score"],
                                             expiry_candles=a.get("expiry_candles"),
                                             scan_hash=a.get("scan_hash"), scan_ts=a.get("scan_ts"),
                                             session_status=a.get("session_status"))),
    },
    "journal_fill": {
        "description": "Marca una orden PENDING como ejecutada (OPEN). Precio de ejecución opcional.",
        "schema": {"type": "object", "required": ["id"], "properties": {"id": {"type": "integer"}, "price": NUM}},
        "run": lambda a: _text(tj.fill_trade(a["id"], a.get("price"))),
    },
    "journal_cancel": {
        "description": "Cancela una orden PENDING que no se ejecutó.",
        "schema": {"type": "object", "required": ["id"], "properties": {"id": {"type": "integer"}}},
        "run": lambda a: _text(tj.cancel_trade(a["id"])),
    },
    "journal_cooldown": {
        "description": "Estado del enfriamiento en 24 h móviles (2 pérdidas seguidas o pérdida >= 10% del presupuesto) con tiempo restante.",
        "schema": {"type": "object", "properties": {"budget": NUM}},
        "run": lambda a: _text(tj.cooldown_status(a.get("budget"))),
    },
    "journal_close_trade": {
        "description": "Cierra una operación OPEN con su precio de salida (una PENDING usa journal_fill o journal_cancel).",
        "schema": {"type": "object", "required": ["id", "exit_price"],
                   "properties": {"id": {"type": "integer"}, "exit_price": NUM}},
        "run": lambda a: _text(tj.close_trade(a["id"], a["exit_price"])),
    },
    "journal_stats": {
        "description": "Estadísticas acumuladas: señales, winrate y esperanza matemática (en R y USDT).",
        "schema": {"type": "object", "properties": {}},
        "run": lambda a: _text(tj.stats()),
    },
    "journal_list": {
        "description": "Lista la bitácora (open_only = solo PENDING y OPEN).",
        "schema": {"type": "object", "properties": {"open_only": {"type": "boolean", "default": False}}},
        "run": lambda a: _text(tj.list_trades(bool(a.get("open_only", False)))),
    },
}


def handle(msg):
    method, mid = msg.get("method"), msg.get("id")
    if method == "initialize":
        return {"protocolVersion": PROTOCOL_VERSION, "capabilities": {"tools": {}},
                "serverInfo": {"name": "bybit-sniper", "version": "3.0.0"}}
    if method == "tools/list":
        return {"tools": [{"name": n, "description": t["description"], "inputSchema": t["schema"]}
                          for n, t in TOOLS.items()]}
    if method == "tools/call":
        p = msg.get("params", {})
        tool = TOOLS.get(p.get("name"))
        if not tool:
            raise KeyError(f"Herramienta desconocida: {p.get('name')}")
        try:
            return tool["run"](p.get("arguments") or {})
        except Exception as exc:  # error de la herramienta, no del protocolo
            return {"isError": True, "content": [{"type": "text", "text": f"Error: {exc}"}]}
    if method == "ping":
        return {}
    if mid is None:  # notificación (p. ej. notifications/initialized)
        return None
    raise NotImplementedError(method)


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg = {}
        try:
            msg = json.loads(line)
            result = handle(msg)
            if msg.get("id") is None or result is None:
                continue
            out = {"jsonrpc": "2.0", "id": msg["id"], "result": result}
        except NotImplementedError as exc:
            out = {"jsonrpc": "2.0", "id": msg.get("id"),
                   "error": {"code": -32601, "message": f"Método no soportado: {exc}"}}
        except Exception as exc:
            print(f"server error: {exc}", file=sys.stderr)
            out = {"jsonrpc": "2.0", "id": msg.get("id"),
                   "error": {"code": -32603, "message": str(exc)}}
        sys.stdout.write(json.dumps(out) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
