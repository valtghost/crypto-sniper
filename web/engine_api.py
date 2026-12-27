"""Operaciones de la web sobre el motor. La usan web/server.py (modo local) y el motor en el navegador (modo proxy),
así los gates G1-G10, la firma y las protecciones de la bitácora existen UNA sola vez."""
import re
import uuid
from datetime import timedelta

import config as cfg
import scanner_bybit as sb
import sniper_engine as se
import trade_journal as tj

SCANS = {}  # scan_id -> resultado del motor; el navegador nunca envía niveles ni puntaje al registrar
_STATUS_RANK = {"PENDING": 0, "OPEN": 1, "CLOSED": 2}
_NOT_TRADED = ("CANCELLED", "EXPIRED", "INVALIDATED")


def check_budget(value):
    b = float(value or cfg.DEFAULT_BUDGET_USDT)
    if not 1 <= b <= 1_000_000:
        raise ValueError("Presupuesto fuera de rango (1 a 1.000.000 USDT).")
    return b


def check_symbol(value):
    s = str(value or "").upper()
    if not re.fullmatch(r"[A-Z0-9]{2,30}USDT", s):
        raise ValueError("Par no válido.")
    return s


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
    budget = check_budget(budget)
    return {"session": se.classify_session(), "protections": protections(budget),
            "trades": [{**r, "deletable": deletable(r)} for r in tj.list_trades()[::-1][:30]], "stats": tj.stats(),
            "rules": {"min_score": cfg.MIN_SCORE, "min_rr": cfg.MIN_RR, "default_budget": cfg.DEFAULT_BUDGET_USDT,
                      "hash_max_age_min": cfg.SCAN_HASH_MAX_AGE_MIN}}


def radar(limit=12):
    """Perpetuos cripto líquidos ordenados por variación 24 h, con estado en la bitácora."""
    pairs = sb.get_top_volatile_pairs(limit=400)
    if not pairs:
        raise RuntimeError("Bybit no devolvió perpetuos.")
    active = tj.active_symbols()
    for p in pairs:
        p["in_journal"] = p["symbol"] in active
        p["funding_alert"] = abs(p["fundingRate_pct"]) >= cfg.MAX_FUNDING_RATE * 100
    return {"top": pairs[:limit], "universe": pairs}


def scan(budget, symbol=None):
    budget = check_budget(budget)
    res = se.evaluate(check_symbol(symbol) if symbol else None, budget)
    if res.get("blocked") or res.get("error"):
        return {"blocked": True, "message": res.get("message") or res.get("error"), "symbol": res.get("symbol") or symbol}
    res["candles"] = {tf: sb.get_klines(res["symbol"], tf, 200) for tf in ("15", "240")}
    res["scan_id"] = uuid.uuid4().hex
    SCANS[res["scan_id"]] = res
    while len(SCANS) > 20:
        SCANS.pop(next(iter(SCANS)))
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


def deletable(r):
    """Solo se borra lo que nunca se operó y ya no cuenta para nada: CLOSED + CANCELLED/EXPIRED/INVALIDATED con más de 24 h.
    Borrar un resultado real evadiría el enfriamiento, y borrar algo reciente, el límite de señales en 24 h."""
    date = tj._parse(r["date"])
    return (r["status"] == "CLOSED" and r["result"] in _NOT_TRADED
            and date is not None and tj._now() - date > timedelta(hours=24))


def delete_trade(trade_id):
    rows = tj._read()
    r = tj._find(rows, trade_id)
    if not r:
        return {"error": f"No existe la operación {trade_id}."}
    if not deletable(r):
        return {"error": "Solo se pueden borrar señales canceladas, caducadas o invalidadas con más de 24 h."}
    tj._write([x for x in rows if x is not r])
    return {"deleted": True, "trade": r}


def restore_trade(raw):
    """Deshace un borrado. Acepta solo filas que cumplen la misma regla: no sirve para añadir resultados ni señales."""
    if not isinstance(raw, dict):
        raise ValueError("Fila no válida.")
    r = _clean_row(raw)
    if not deletable(r):
        return {"error": "Esa fila no se puede restaurar."}
    rows = tj._read()
    if any((x["symbol"], x["date"]) == (r["symbol"], r["date"]) for x in rows):
        return {"error": "Esa operación ya está en la bitácora."}
    used = {int(x["id"]) for x in rows}
    if not r["id"].isdigit() or int(r["id"]) in used:   # su número ya lo tiene otra
        r["id"] = max(used, default=0) + 1
    tj._write(sorted(rows + [r], key=lambda x: x["date"]))
    return {"restored": True, "trade": r}


def trade(action, trade_id, exit_price=None):
    if action == "delete":
        return delete_trade(int(trade_id))
    if action == "close":
        price = float(exit_price or 0)
        if not price > 0:
            raise ValueError("Precio de salida no válido.")
        return tj.close_trade(int(trade_id), price)
    if action not in ("fill", "cancel"):
        raise ValueError("Acción no válida.")
    return (tj.fill_trade if action == "fill" else tj.cancel_trade)(int(trade_id))


def export_journal():
    return {"app": "crypto-sniper", "version": 1, "trades": tj.list_trades()}


def _clean_row(raw):
    """Valida una fila importada; lanza ValueError si no es una operación coherente."""
    r = {k: str(raw.get(k, "") if raw.get(k) is not None else "")[:200] for k in tj.FIELDS}
    check_symbol(r["symbol"])
    if r["status"] not in _STATUS_RANK or r["direction"] not in ("LONG", "SHORT") or not tj._parse(r["date"]):
        raise ValueError("fila no válida")
    for k in ("entry", "sl", "tp", "position_usdt", "risk_usdt"):
        float(r[k])
    for k in ("exit_price", "pnl_usdt", "r_multiple", "budget_usdt", "margin_usdt"):
        float(r[k] or 0)
    if r["result"] not in ("", "WIN", "LOSS", "BE", "CANCELLED", "EXPIRED", "INVALIDATED"):
        raise ValueError("resultado no válido")
    return r


def import_journal(data):
    """Fusiona una copia exportada: añade lo que falta y avanza estados (PENDING < OPEN < CLOSED). Nunca borra."""
    if not isinstance(data, dict) or data.get("app") != "crypto-sniper" or not isinstance(data.get("trades"), list):
        raise ValueError("El archivo no es una copia de la bitácora de Crypto Sniper.")
    incoming = [_clean_row(x) for x in data["trades"][:5000]]
    rows = {(r["symbol"], r["date"]): r for r in tj._read()}
    added = updated = 0
    for r in incoming:
        key = (r["symbol"], r["date"])
        if key not in rows:
            rows[key] = r
            added += 1
        elif _STATUS_RANK[r["status"]] > _STATUS_RANK[rows[key]["status"]]:
            rows[key] = r
            updated += 1
    out = sorted(rows.values(), key=lambda r: r["date"])
    for i, r in enumerate(out, 1):
        r["id"] = i
    tj._write(out)
    return {"added": added, "updated": updated, "total": len(out)}
