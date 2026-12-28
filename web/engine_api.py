"""Operaciones de la web sobre el motor. La usan web/server.py (modo local) y el motor en el navegador (modo proxy),
así los gates G1-G10, la firma y las protecciones de la bitácora existen UNA sola vez."""
import re
import uuid
from datetime import timedelta

import config as cfg
import risk_calculator as rc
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


def session_tag(r):
    """LIMA_OPEN u OFF_WINDOW según la sesión con la que se registró; vacío si no consta."""
    s = r.get("session")
    return "" if not s else "LIMA_OPEN" if s in cfg.VALID_SESSIONS else cfg.OFF_WINDOW


def session_stats(rows):
    """Winrate y esperanza por sesión: nunca se mezclan."""
    out = {}
    for tag in ("LIMA_OPEN", cfg.OFF_WINDOW):
        done = [r for r in rows if r["status"] == "CLOSED" and r["result"] in tj.REAL_RESULTS and session_tag(r) == tag]
        n = len(done)
        out[tag] = {"closed": n, "winrate_pct": round(100 * sum(r["result"] == "WIN" for r in done) / n, 1) if n else None,
                    "expectancy_r": round(sum(tj._f(r["r_multiple"]) for r in done) / n, 2) if n else None,
                    "pnl_usdt": round(sum(tj._f(r["pnl_usdt"]) for r in done), 2)}
    return out


def status(budget):
    budget = check_budget(budget)
    return {"session": se.classify_session(), "protections": protections(budget),
            "trades": [{**r, "deletable": deletable(r), "tag": session_tag(r)} for r in tj.list_trades()[::-1][:30]], "stats": tj.stats(),
            "session_stats": session_stats(tj.list_trades()),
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


def _figures(risk, entry, tp):
    """Solo cifras: sin aprobación, sin firma y sin nada que sirva para registrar."""
    return {"available": True, "direction": risk["direction"], "entry": entry, "sl": risk["sl_used"], "tp": tp, "rr": risk["rr_value"],
            "gain_usdt": risk["potential_profit_usdt"], "loss_usdt": risk["max_loss_usdt"], "position_usdt": risk["position_size_usdt"],
            "margin_usdt": risk["margin_used_usdt"], "leverage": risk["recommended_leverage"]}


def reference(a, budget):
    """SL/TP teórico cuando el motor no arma un plan: precio actual, SL en el piso ATR y TP en el R:R mínimo, a favor de la tendencia 4H.
    Es orientativo: no entra en puntaje, gates, Monte Carlo ni registro. Sin tendencia clara no hay dirección, y no se inventa."""
    out = {"available": False, "direction": None}
    side = {"BULLISH": 1, "BEARISH": -1}.get(a.get("trend_4h"))
    if not side:
        return {**out, "reason": "La tendencia 4H no es clara: no hay dirección que sugerir."}
    entry, atr = a.get("current_price"), a.get("atr_15m")
    if not entry or not atr:
        return {**out, "reason": "Falta el precio o el ATR."}
    gap = cfg.ATR_SL_FLOOR * atr
    tp = round(entry + side * cfg.MIN_RR * gap, 8)
    risk = rc.calculate_sniper_risk(budget, entry, entry - side * gap, tp, atr=atr, price=entry)
    if "error" in risk:
        return {**out, "reason": risk["error"]}
    return _figures(risk, entry, tp)


def flow_risk(a, candles):
    """RIESGO_FLUJO: indicios de sobreextensión, divergencia y absorción. Orientativo: no predice nada y no entra en puntaje ni filtros."""
    c = candles[:-1]   # sin la vela abierta
    atr, out, votes = a.get("atr_15m"), [], 0

    def add(code, points, text, side=0):
        nonlocal votes
        out.append({"code": code, "points": points, "text": text})
        votes += side * points   # >0: el riesgo es hacia abajo; <0: hacia arriba

    if len(c) < 60 or not atr:
        return {"level": "SIN DATOS", "score": 0, "side": None, "signals": [], "alert": False}
    usual = sorted(x["vol"] for x in c[-99:-3])[48 if len(c) >= 99 else len(c[-99:-3]) // 2] or 0
    peak = max(c[-3:], key=lambda x: x["vol"])
    ratio = peak["vol"] / usual if usual else 0
    if ratio >= 2:
        add("VOLUMEN", 2 if ratio >= 3 else 1, f"Volumen {ratio:.1f}x lo habitual en las últimas 3 velas.", 1 if peak["close"] >= peak["open"] else -1)

    closes = [x["close"] for x in c]
    stretch = (closes[-1] - sb.ema(closes, 20)) / atr
    if abs(stretch) >= 2:
        add("SOBREEXTENSION", 2 if abs(stretch) >= 3 else 1,
            f"Precio a {abs(stretch):.1f} ATR {'por encima' if stretch > 0 else 'por debajo'} de su media de 20 velas.", 1 if stretch > 0 else -1)

    oi = a.get("open_interest_1h")
    if isinstance(oi, list) and len(oi) >= 2 and oi[0]["oi"]:
        change = (oi[-1]["oi"] - oi[0]["oi"]) / oi[0]["oi"] * 100
        move = (closes[-1] - closes[-21]) / closes[-21] * 100   # las mismas ~5 h
        if move >= 2 and change <= -3:
            add("DIVERGENCIA", 2, f"El precio sube {move:.1f}% y el OI cae {abs(change):.1f}%: subida por cierres, no por compras nuevas.", 1)
        elif move <= -2 and change >= 3:
            add("DIVERGENCIA", 2, f"El precio cae {abs(move):.1f}% y el OI sube {change:.1f}%: compradores atrapados o cortos entrando.", 1)
        elif change >= 3:
            add("OI", 2 if change >= 8 else 1, f"OI +{change:.1f}% en ~5 h: mucha posición nueva apalancada.", 1 if move >= 0 else -1)

    f = a.get("funding_current_pct") or 0
    if abs(f) >= 0.03:
        add("FUNDING", 2 if abs(f) >= 0.05 else 1, f"Funding {f}%: {'compradores' if f > 0 else 'vendedores'} saturados.", 1 if f > 0 else -1)

    for side, label in ((1, "arriba"), (-1, "abajo")):
        for x in c[-4:]:
            rng = x["high"] - x["low"]
            wick = x["high"] - max(x["open"], x["close"]) if side > 0 else min(x["open"], x["close"]) - x["low"]
            if rng >= atr and usual and x["vol"] >= 1.5 * usual and wick / rng >= 0.5:
                add("ABSORCION", 2, f"Mecha larga {label} con volumen: alguien grande absorbió las órdenes.", side)
                break

    score = sum(s["points"] for s in out)
    level = "PELIGRO" if score >= 6 else "PRECAUCIÓN" if score >= 3 else "CALMA"
    sharp = any(s["code"] == "DIVERGENCIA" or (s["code"] == "SOBREEXTENSION" and s["points"] == 2) for s in out)
    return {"level": level, "score": score, "side": "abajo" if votes > 0 else "arriba" if votes < 0 else None,
            "signals": out, "alert": level == "PELIGRO" or sharp}


def instrument(symbol):
    """Paso de cantidad y apalancamiento máximo del par en Bybit, para la calculadora. None si no se pudo leer."""
    try:
        i = sb._get("instruments-info", {"category": "linear", "symbol": symbol})["list"][0]
        lot = i["lotSizeFilter"]
        return {"qty_step": float(lot["qtyStep"]), "min_qty": float(lot["minOrderQty"]), "min_notional": float(lot.get("minNotionalValue") or 0),
                "max_leverage": float(i["leverageFilter"]["maxLeverage"])}
    except Exception:  # sin estos datos la calculadora lo avisa
        return None


def what_if(scan_id, budget, level=None):
    """Hipótesis sobre un escaneo ya hecho: otro presupuesto u otro retroceso del impulso. Solo cálculo: no toca el escaneo ni la bitácora."""
    budget, r = check_budget(budget), SCANS.get(scan_id)
    if not r:
        raise ValueError("Ese escaneo ya no está disponible. Vuelve a escanear.")
    a, plan, fib = r["analysis"], r["plan"], r["analysis"]["fibonacci_15m_40candles"]
    side = {"BULLISH": 1, "BEARISH": -1}.get(a["trend_4h"])
    if not side:
        raise ValueError("Sin tendencia 4H clara no hay dirección con la que calcular.")
    if not fib["last_impulse"].startswith(a["trend_4h"]):
        raise ValueError("El último impulso va contra la tendencia 4H: no hay retroceso que medir.")
    hi, lo, atr = fib["swing_high"], fib["swing_low"], a["atr_15m"]
    if level in (None, "") and plan.get("available"):
        entry = plan["entry"]
    else:
        level = float(level or 0.618)
        if not 0.3 <= level <= 0.95:
            raise ValueError("Retroceso fuera de rango (0,30 a 0,95).")
        entry = round(hi - (hi - lo) * level if side > 0 else lo + (hi - lo) * level, 8)
    sl = plan["sl"] if plan.get("available") else (lo if side > 0 else hi)
    floor = entry - side * cfg.ATR_SL_FLOOR * atr
    sl = min(sl, floor) if side > 0 else max(sl, floor)   # si la entrada baja más que el SL, el SL baja con ella
    tp = plan["tp"] if plan.get("available") else (hi if side > 0 else lo)
    risk = rc.calculate_sniper_risk(budget, entry, sl, tp, atr=atr, price=a["current_price"])
    if "error" in risk or risk["direction"] != ("LONG" if side > 0 else "SHORT"):
        raise ValueError(risk.get("error") or "Con esa entrada el objetivo ya quedó atrás.")
    return {**_figures(risk, entry, tp), "hypothetical": True, "level": round((hi - entry if side > 0 else entry - lo) / (hi - lo), 3),
            "budget_usdt": budget, "meets_min_rr": risk["rr_value"] >= cfg.MIN_RR}


def scan(budget, symbol=None, clock=None, full_size=False):
    budget = check_budget(budget)
    clock = clock if clock in cfg.CLOCK_MODES else "strict"   # sin indicarlo, la regla más dura
    res = se.evaluate(check_symbol(symbol) if symbol else None, budget, clock=clock, full_size=full_size is True)
    if res.get("blocked") or res.get("error"):
        return {"blocked": True, "message": res.get("message") or res.get("error"), "symbol": res.get("symbol") or symbol}
    res["candles"] = {tf: sb.get_klines(res["symbol"], tf, 200) for tf in ("15", "240")}
    if not (res["plan"].get("available") and (res["risk"] or {}).get("direction")):
        ref, k = reference(res["analysis"], budget), res.get("size_factor", 1)
        res["reference"] = {**ref, **{x: round(ref[x] * k, 2) for x in ("gain_usdt", "loss_usdt", "position_usdt", "margin_usdt") if x in ref}}
    res["flow_risk"] = flow_risk(res["analysis"], res["candles"]["15"])
    res["instrument"] = instrument(res["symbol"])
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
                         scan_ts=r["scan_timestamp"], session_status=r["session_status"],
                         size_factor=r.get("size_factor", 1))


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
