"""Motor determinista del francotirador: escaneo -> plan -> riesgo -> simulación -> puntuación -> gates -> veredicto.

Uso:
  python sniper_engine.py [SYMBOL] --budget 200 [--calendar-evidence "fuente verificada"] [--chart] [--json]
  python sniper_engine.py --mock-valid --budget 200     # prueba sintética end-to-end de la ruta PLAN VALIDADO (limpia lo que escribe)

Sin símbolo analiza el par más volátil que NO tenga operación PENDING/OPEN. Salida: informe de 3 bloques
(AUDITORÍA, VEREDICTO + RESUMEN, INVALIDACIÓN). `--json` devuelve todos los números.
Matriz 0-100 = condición NECESARIA; los hard gates (R:R, esperanza > 0, OTE∩FVG, margen, sweep, distancia) son inamovibles.
Solo un PLAN VALIDADO recibe scan_hash (HMAC): sin él la bitácora rechaza la señal.
"""
import argparse
import json
import os
import sys
import time
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import config as cfg  # noqa: E402
import risk_calculator as rc  # noqa: E402
import market_intel as mi  # noqa: E402
import scanner_bybit as sb  # noqa: E402
import simulate_trade as st  # noqa: E402
import trade_journal as tj  # noqa: E402


# ------------------------------------------------------------------ sesión institucional (hora de Lima)
_DAYS = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"]


def _tz():
    try:
        from zoneinfo import ZoneInfo
        return ZoneInfo(cfg.TIMEZONE)
    except Exception:  # Windows sin tzdata: Lima es UTC-5 fijo (sin DST)
        return timezone(timedelta(hours=cfg.TZ_FALLBACK_UTC_OFFSET))


def _hm(txt):
    h, m = txt.split(":")
    return int(h), int(m)


def _windows():
    return [("OPTIMAL_SESSION", cfg.KILLZONE_PRIMARY, "Londres / apertura Nueva York"),
            ("SECONDARY_SESSION", cfg.KILLZONE_SECONDARY, "apertura sesión asiática")]


def _day_label(now, dt):
    diff = (dt.date() - now.date()).days
    return "Hoy" if diff == 0 else "Mañana" if diff == 1 else _DAYS[dt.weekday()]


def _next_window(now, only_optimal=False):
    for d in range(0, 9):
        day = now.date() + timedelta(days=d)
        if day.weekday() not in cfg.OPERATING_WEEKDAYS:
            continue
        for status, (a, b), name in sorted(_windows(), key=lambda w: _hm(w[1][0])):
            if only_optimal and status != "OPTIMAL_SESSION":
                continue
            h, m = _hm(a)
            start = datetime(day.year, day.month, day.day, h, m, tzinfo=now.tzinfo)
            if start > now:
                mins = int((start - now).total_seconds() // 60)
                return {"status": status, "name": name, "start": start.strftime("%Y-%m-%d %H:%M"),
                        "text": f"{_day_label(now, start)} {a} hora Lima (en {mins // 60} h {mins % 60:02d} min)"}
    return None


def classify_session(now=None):
    """OPTIMAL_SESSION / SECONDARY_SESSION / OFF_HOURS / WEEKEND según la hora actual en America/Lima."""
    now = (now or datetime.now(_tz())).astimezone(_tz())
    status, name, win = None, None, None
    if now.weekday() not in cfg.OPERATING_WEEKDAYS:
        status = "WEEKEND"
    else:
        status = "OFF_HOURS"
        for st_, (a, b), nm in _windows():
            if _hm(a) <= (now.hour, now.minute) < _hm(b):
                status, name, win = st_, nm, f"{a}-{b}"
    nxt, nxt_opt = _next_window(now), _next_window(now, only_optimal=True)
    allowed = status in cfg.VALID_SESSIONS
    label = {"OPTIMAL_SESSION": f"Sesión óptima: {name} ({win})",
             "SECONDARY_SESSION": f"Sesión secundaria: {name} ({win}), liquidez moderada",
             "OFF_HOURS": "Hora muerta (fuera de Killzones, L-V)",
             "WEEKEND": "Fin de semana (baja liquidez)"}[status]
    out = {"session_status": status, "allowed": allowed, "label": label,
           "lima_time": f"{_DAYS[now.weekday()]} {now.strftime('%H:%M')} hora Lima", "next_window": nxt, "next_optimal": nxt_opt}
    if not allowed and nxt:
        out["next_text"] = f"Próxima ventana operativa: {nxt['text']} ({nxt['name']})"
        if nxt_opt and nxt_opt["start"] != nxt["start"]:
            out["next_text"] += f" | Próxima ventana óptima: {nxt_opt['text']}"
    return out


# ------------------------------------------------------------------ calendario macro
def check_calendar(evidence=None, now=None, anomalous=False, calendar=None):
    """5 pts. Calendario AUTOMÁTICO (Forex Factory, impacto alto USD) + eventos manuales de macro_events.json.
    Resta los 5 pts si hay un evento en las próximas CALENDAR_WINDOW_MIN (2 h) o una vela anómala > 3xATR.
    Si el feed no respondió, aplica la regla por defecto (ventana limpia) pero lo marca NO VERIFICADO."""
    if anomalous:
        return 0, "vela anómala > 3xATR en las últimas 8"
    cal = calendar if calendar is not None else mi.fetch_macro_calendar(now)
    if cal["in_window"]:
        e = cal["in_window"][0]
        return 0, f"evento '{e['name']}' en {e['minutes']} min ({e['time_lima']})"
    extra = f"; evidencia: {evidence}" if evidence else ""
    if cal["ok"]:
        return cfg.PTS_NEWS - 10, f"VERIFICADO ({cal['source']}): sin eventos de alto impacto en {cfg.CALENDAR_WINDOW_MIN} min{extra}"
    return cfg.PTS_NEWS - 10, f"NO VERIFICADO (feed caído; ventana limpia por defecto){extra}"


# ------------------------------------------------------------------ puntuación
def score_matrix(a, direction, calendar_evidence=None, calendar=None):
    rows = []

    def add(name, pts, mx, detail):
        rows.append({"criterion": name, "points": pts, "max": mx, "detail": detail})

    tr = a["trend_4h"]
    add("Tendencia 4H (EMA20/50 + estructura)", cfg.PTS_TREND if tr in ("BULLISH", "BEARISH") else 0, cfg.PTS_TREND,
        f"{tr}: {a['trend_4h_detail'].get('reason')}")

    conf = a["ote_fvg_detail"]
    has_fvg = direction is not None and (conf["closest_fvg"] is not None)
    add("FVG 15m sin mitigar a favor", cfg.PTS_FVG if has_fvg else 0, cfg.PTS_FVG,
        f"{conf['closest_fvg']['type']} {conf['closest_fvg']['bottom']:.6g}-{conf['closest_fvg']['top']:.6g}" if has_fvg
        else (conf["reason"] or "sin FVG"))

    add("Solapamiento FVG ∩ OTE 0.618-0.786", cfg.PTS_OTE if conf["confluence"] else 0, cfg.PTS_OTE,
        f"solapa en {conf['overlap_zone']}" if conf["confluence"] else (conf["reason"] or "no solapa"))

    sw = a["sweep_risk"]["risk_level"]
    p_sw = {"LOW": 5, "MEDIUM": 2}.get(sw, 0)
    fund = a["funding_current_pct"] / 100.0
    fund_ok = direction is not None and ((fund <= cfg.MAX_FUNDING_RATE) if direction == "LONG" else (fund >= -cfg.MAX_FUNDING_RATE))
    rv = a["rvol_15m"]
    rvol_ok = rv is not None and rv >= cfg.MIN_RVOL
    add("Liquidez y volumen", p_sw + (5 if fund_ok else 0) + (5 if rvol_ok else 0), cfg.PTS_LIQ,
        f"sweep_risk {sw} ({p_sw}/5); funding {a['funding_current_pct']}% {'OK' if fund_ok else 'fuera de rango'} ({5 if fund_ok else 0}/5); "
        f"RVOL {rv} {'>=' if rvol_ok else '<'} {cfg.MIN_RVOL} ({5 if rvol_ok else 0}/5)")

    mr = a["max_range_atr_last8"]
    calm = mr is not None and mr <= cfg.NEWS_CANDLE_ATR_MULT
    p_cal, d_cal = check_calendar(calendar_evidence, anomalous=not calm, calendar=calendar)
    add("Volatilidad / noticias", (10 if calm else 0) + p_cal, cfg.PTS_NEWS,
        f"rango máx. 8 velas = {mr}xATR ({'OK' if calm else '> ' + str(cfg.NEWS_CANDLE_ATR_MULT)}) ({10 if calm else 0}/10); calendario: {d_cal} ({p_cal}/5)")
    return rows, sum(r["points"] for r in rows)


# ------------------------------------------------------------------ evaluación completa
def scale_risk(risk, factor):
    """Copia del riesgo con posición, margen y cifras en USDT reducidas. Niveles y R:R no cambian."""
    keys = ("position_size_usdt", "margin_used_usdt", "potential_profit_usdt", "max_loss_usdt", "risk_pct_of_budget")
    if not risk or factor == 1:
        return risk
    return {**risk, **{k: round(risk[k] * factor, 2) for k in keys if isinstance(risk.get(k), (int, float))}}


def _assemble(a, budget, risk, sim, calendar_evidence=None, mock=False, session=None, intel=None, clock="strict", full_size=False):
    """Puntuación + gates + veredicto + firma sobre un análisis `a`, un riesgo y una simulación ya calculados."""
    sym, plan = a["analyzed_symbol"], a["plan"]
    direction = a["ote_fvg_detail"]["direction"]
    session = session or classify_session()
    intel = intel or {"calendar": {"ok": False, "source": None, "in_window": [], "upcoming": []},
                      "news": {"ok": False, "sources_ok": [], "asset_items": [], "adverse": [], "warnings": [], "market_headlines": []}}
    rows, total = score_matrix(a, direction, calendar_evidence, intel["calendar"])
    conf = a["ote_fvg_detail"]
    gates = []
    # El reloj: dentro de ventana es LIMA_OPEN; en modo weighted pesa (bonus dentro, más exigencia fuera).
    if clock not in cfg.CLOCK_MODES:
        clock = "strict"
    in_window = session["allowed"]
    off = clock == "weighted" and not in_window
    min_score = cfg.OFF_WINDOW_MIN_SCORE if off else cfg.MIN_SCORE
    size_factor = cfg.OFF_WINDOW_SIZE_FACTOR if off and not full_size else 1
    if clock == "weighted" and in_window:
        rows.append({"criterion": "Reloj de Lima (bonus de ventana)", "points": cfg.LIMA_BONUS, "max": cfg.LIMA_BONUS,
                     "detail": f"{session['session_status']}: +{cfg.LIMA_BONUS} puntos, con tope de 100"})
        total = min(100, total + cfg.LIMA_BONUS)

    def gate(gid, name, ok, detail):
        gates.append({"id": gid, "name": name, "status": "PASS" if ok else "FAIL", "detail": detail})

    sim_ok = sim is not None and "error" not in sim
    rr = (risk or {}).get("rr_value", 0)
    g1 = bool(risk) and risk.get("sniper_approved") and rr >= cfg.MIN_RR and risk["risk_pct_of_budget"] <= cfg.MAX_RISK_PCT + 0.01
    gate("G1", f"Riesgo aprobado, R:R >= {cfg.MIN_RR}, riesgo <= {cfg.MAX_RISK_PCT}%", g1,
         f"R:R 1:{rr}, riesgo {risk['risk_pct_of_budget']}%" if risk else "sin plan calculable")
    exp_r = sim["expected_R_monte_carlo"] if sim_ok else None
    gate("G2", "Simulación: esperanza matemática > 0", sim_ok and exp_r > 0,
         f"esperanza {exp_r}R; P(TP) {sim['monte_carlo']['prob_tp_pct']}% vs equilibrio {sim['breakeven_prob_tp_pct']}%" if sim_ok else "sin simulación")
    p_tp = sim["prob_tp"] if sim_ok else 0
    if conf["confluence"]:
        g3, d3 = True, "FVG solapa con la OTE"
    elif conf["adjacent"]:
        g3 = sim_ok and p_tp >= cfg.MIN_SIM_WINRATE and rr >= cfg.MIN_RR
        d3 = f"FVG adyacente: exige P(TP) >= {cfg.MIN_SIM_WINRATE * 100:.0f}% y R:R >= {cfg.MIN_RR} (P(TP) {p_tp * 100:.1f}%, R:R {rr})"
    else:
        g3, d3 = False, conf["reason"] or "sin confluencia FVG+OTE"
    gate("G3", "Confluencia FVG + OTE (solape o excepción adyacente)", g3, d3)
    fm = tj.free_margin(budget)
    need = risk.get("margin_used_usdt", 0) if risk else 0
    gate("G4", "Margen libre suficiente", fm >= need, f"libre {fm:.2f} USDT, requerido {need} USDT")
    gate("G5", "sweep_risk distinto de HIGH", a["sweep_risk"]["risk_level"] != "HIGH", f"sweep_risk {a['sweep_risk']['risk_level']}")
    far = bool(plan.get("too_far")) or bool((risk or {}).get("entry_too_far"))
    gate("G6", f"Zona/entrada alcanzable (<= {cfg.MAX_ENTRY_DISTANCE_PCT * 100:.1f}% y <= {cfg.MAX_ENTRY_ATR_MULT}xATR del precio)", not far and bool(plan.get("available")),
         (f"zona a {plan.get('zone_distance_pct')}% / {plan.get('zone_distance_atr')}xATR; entrada a {(risk or {}).get('entry_distance_pct')}% / "
          f"{(risk or {}).get('entry_distance_atr')}xATR") if plan.get("available") else "sin plan")

    when = f"{session['session_status']}: {session['label']} — {session['lima_time']}"
    nxt = "" if in_window else f". {session.get('next_text', '')}"
    if clock == "free":
        g7, d7 = True, f"{when}. Modo Libre: el reloj no se evalúa y nada se valida."
    elif off:
        need = {f"puntaje >= {min_score} (hay {total})": total >= min_score, "solape FVG/OTE": bool(conf["confluence"]),
                f"R:R >= {cfg.MIN_RR}": rr >= cfg.MIN_RR}
        g7 = all(need.values())
        d7 = f"{when}. Fuera de ventana exige " + ", ".join(f"{k}: {'sí' if v else 'NO'}" for k, v in need.items())
    else:
        g7, d7 = in_window, when + nxt
    gate("G7", "Sesión institucional (Killzone, hora de Lima)", g7, d7)

    lp = a["leverage_pump"]
    gate("G8", "Sin pump apalancado (OI agregado / market cap)", lp["level"] in ("LOW", "MEDIUM"),
         f"nivel {lp['level']}: " + (" ".join(lp["notes"]) if lp["notes"] else "") + (" (MEDIUM: tamaño prudente)" if lp["level"] == "MEDIUM" else ""))

    nw = intel["news"]
    if not nw["ok"]:
        gate("G9", "Sin noticia adversa del activo (24 h)", False, "ninguna fuente de noticias respondió: no verificable")
    elif nw["adverse"]:
        gate("G9", "Sin noticia adversa del activo (24 h)", False,
             " | ".join(f"[{x['source']}, {x['age_h']} h] {x['title'][:90]}" for x in nw["adverse"][:3]))
    else:
        gate("G9", "Sin noticia adversa del activo (24 h)", True,
             f"{len(nw['asset_items'])} titulares del activo, 0 adversos; fuentes: {', '.join(nw['sources_ok'])}" +
             (f"; avisos: {nw['warnings'][0]['title'][:70]}" if nw["warnings"] else ""))

    ul = intel.get("unlocks") or {"covered": False, "events": [], "max_pct_circ": 0.0}
    big = [e for e in ul["events"] if (e["pct_circ"] or 0) >= cfg.UNLOCK_BLOCK_PCT and e["hours"] <= cfg.UNLOCK_BLOCK_HOURS]
    if big:
        gate("G10", "Sin desbloqueo grande de tokens (72 h)", False,
             f"desbloqueo de {big[0]['pct_circ'] * 100:.1f}% del circulante en {big[0]['hours']} h (~{big[0]['usd']} USD)")
    elif not ul["covered"]:
        gate("G10", "Sin desbloqueo grande de tokens (72 h)", True, "token NO cubierto por DefiLlama: sin dato (verifica en tokenomist/CoinGecko)")
    else:
        nx = ul["events"][0] if ul["events"] else None
        gate("G10", "Sin desbloqueo grande de tokens (72 h)", True,
             f"cubierto; próximo desbloqueo {nx['pct_circ'] * 100:.1f}% del circulante en {nx['hours']} h (aviso)" if nx else "cubierto; sin desbloqueos en 7 días")

    gates_ok = all(g["status"] == "PASS" for g in gates)
    score_ok = total >= min_score
    validated = bool(plan.get("available")) and gates_ok and score_ok and clock != "free"
    missing = [f"{g['id']} {g['name']}: {g['detail']}" for g in gates if g["status"] == "FAIL"]
    if not score_ok:
        missing.insert(0, f"Puntaje {total}/100 < {min_score}")
    if not plan.get("available"):
        missing.insert(0, f"Sin plan: {plan.get('reason')}")

    if clock == "free":
        missing.insert(0, "Modo Libre: solo referencia, ningún plan se valida ni se firma")

    if validated:
        verdict = "PLAN VALIDADO (FUERA DE VENTANA)" if off else "PLAN VALIDADO"
    elif clock == "free":
        verdict = "SOLO REFERENCIA (MODO LIBRE)"
    elif off:
        verdict = "PLAN CONDICIONAL (FUERA DE VENTANA - EXIGE MÁS)"
    elif not in_window:
        verdict = "PLAN CONDICIONAL (FUERA DE HORARIO INSTITUCIONAL)"
    elif plan.get("available") and far:
        verdict = "PLAN CONDICIONAL (ESPERAR ACERCAMIENTO)"
    else:
        verdict = "PLAN CONDICIONAL (NO EJECUTAR AÚN - SOLO REFERENCIA)"

    signed_session = cfg.OFF_WINDOW if off else session["session_status"]
    scan_ts = scan_hash = cmd = None
    if validated:
        scan_ts = int(time.time())
        scan_hash = sb.sign_scan(sym, plan["entry"], risk["sl_used"], plan["tp"], total, scan_ts, signed_session)
        cmd = (f"python .claude/skills/crypto-sniper/scripts/trade_journal.py add --symbol {sym} --budget {budget:g} "
               f"--entry {plan['entry']} --sl {risk['sl_used']} --tp {plan['tp']} --score {total} --atr {a['atr_15m']:.8g} "
               f"--scan-hash {scan_hash} --scan-ts {scan_ts} --session {signed_session}")
    return {
        "symbol": sym, "budget_usdt": budget, "analysis": a, "direction": direction, "mock": mock,
        "score_rows": rows, "score": total, "gates": gates, "plan": plan, "risk": scale_risk(risk, size_factor), "simulation": sim,
        "clock_mode": clock, "session_tag": "LIMA_OPEN" if in_window else cfg.OFF_WINDOW, "min_score": min_score,
        "size_factor": size_factor, "practice": off and not full_size,
        "verdict": verdict, "validated": validated, "missing": missing,
        "scan_hash": scan_hash, "scan_timestamp": scan_ts, "journal_command": cmd,
        "session": session, "session_status": signed_session, "intel": intel,
    }


def evaluate(symbol=None, budget=None, calendar_evidence=None, runs=10000, clock="strict", full_size=False):
    budget = budget or cfg.DEFAULT_BUDGET_USDT
    if budget <= 0:
        return {"error": "Falta el presupuesto (USDT)."}
    a = sb.build_analysis(symbol, budget)
    if a.get("blocked"):
        return a
    sym, plan = a["analyzed_symbol"], a["plan"]
    risk = sim = None
    if plan.get("available"):
        risk = rc.calculate_sniper_risk(budget, plan["entry"], plan["sl"], plan["tp"], atr=a["atr_15m"], price=a["current_price"])
        if "error" not in risk:
            sim = st.simulate(sb.get_klines(sym, "15", 1000), plan["entry"], risk["sl_used"], plan["tp"], runs=runs)
        else:
            risk = {"sniper_approved": False, "rejection_reason": risk["error"], "risk_pct_of_budget": 0, "rr_value": 0}
    try:
        intel = mi.gather(sym, a["current_price"], a["leverage_pump"].get("market_name"), market_cap=a["leverage_pump"].get("market_cap_usd"))
    except Exception:
        intel = None
    return _assemble(a, budget, risk, sim, calendar_evidence, intel=intel, clock=clock, full_size=full_size)


def mock_valid(budget=200.0, cleanup=True):
    """Prueba sintética end-to-end de la ruta PLAN VALIDADO: lectura perfecta (score >= 80, gates PASS, firma válida) ->
    informe -> registro PENDING en la bitácora -> fill -> close -> gráficos sincronizados. Restaura la bitácora al terminar."""
    import chart_generator as cg
    log, ok_all = [], True

    def check(name, cond, detail=""):
        nonlocal ok_all
        ok_all = ok_all and bool(cond)
        log.append(f"[{'OK' if cond else 'FALLO'}] {name} {detail}".rstrip())

    path = tj.JOURNAL_PATH
    existed = os.path.exists(path)
    backup = open(path, encoding="utf-8").read() if existed else None
    charts = []
    try:
        c15 = sb.get_klines("BTCUSDT", "15", 200)
        c15c, price = c15[:-1], c15[-1]["close"]
        a15 = sb.atr(c15c)
        # Impulso sintético escalado en ATR: OTE entre 1.0 y 4.4 ATR bajo el precio (zona alcanzable)
        hi, lo = price + 11.36 * a15, price - 8.64 * a15
        diff = hi - lo
        lv = {"0.5": hi - diff * 0.5, "0.618": hi - diff * 0.618, "0.786": hi - diff * 0.786}
        fib = {"swing_high": hi, "swing_low": lo, "last_impulse": "BULLISH (retroceso hacia abajo, buscar LONG)",
               "retracement_levels": lv, "ote_zone": sorted([lv["0.618"], lv["0.786"]])}
        fvg = {"type": "BULLISH_FVG", "bottom": price - 5.0 * a15, "top": price - 1.8 * a15, "index": 0, "mitigated": False, "candles_ago": 10}
        conf = sb.ote_fvg_confluence([fvg], fib, "BULLISH", a15)
        check("Confluencia OTE∩FVG sintética con solape real", conf["confluence"], str(conf["overlap_zone"]))
        plan = sb.build_plan("LONG", price, conf["overlap_zone"], fvg, fib, [], {"equal_highs": [], "equal_lows": []},
                             {"equal_highs": [], "equal_lows": []}, a15)
        check("Plan generado y alcanzable", plan.get("available") and not plan["too_far"], f"zona a {plan.get('zone_distance_pct')}% / {plan.get('zone_distance_atr')}xATR")
        a = {"analyzed_symbol": "MOCKUSDT", "current_price": price, "atr_15m": a15, "trend_4h": "BULLISH",
             "trend_4h_detail": {"reason": "MOCK: EMA20>EMA50 y estructura alcista"}, "ote_fvg_detail": conf,
             "sweep_risk": {"risk_level": "LOW"}, "leverage_pump": {"level": "LOW", "oi_mcap_ratio": 0.02, "futures_spot_ratio": 3.0, "notes": ["MOCK"], "note_scope": "MOCK"}, "funding_current_pct": 0.005, "rvol_15m": 1.4,
             "max_range_atr_last8": 1.8, "plan": plan, "fibonacci_15m_40candles": fib}
        risk = rc.calculate_sniper_risk(budget, plan["entry"], plan["sl"], plan["tp"], atr=a15, price=price)
        rr = risk["rr_value"]
        sim = {"direction": "LONG", "rr": rr, "prob_tp": 0.50, "median_candles_to_tp": 24,
               "monte_carlo": {"prob_tp_pct": 50.0, "prob_sl_pct": 40.0, "prob_neither_pct": 10.0},
               "breakeven_prob_tp_pct": round(100 / (1 + rr), 1), "expected_R_monte_carlo": round(0.5 * rr - 0.4, 2)}
        mon_9 = classify_session(datetime(2026, 12, 7, 9, 0, tzinfo=_tz()))      # lunes 09:00 Lima (sintético)
        intel_ok = {"calendar": {"ok": True, "source": "MOCK", "in_window": [], "upcoming": []},
                    "news": {"ok": True, "sources_ok": ["MOCK"], "asset_items": [], "adverse": [], "warnings": [], "market_headlines": []},
                    "unlocks": {"covered": True, "events": [], "max_pct_circ": 0.0, "next_hours": None}, "calibration": {"age_days": 0, "refreshing": False}}
        r = _assemble(a, budget, risk, sim, mock=True, session=mon_9, intel=intel_ok)
        sess = r["session_status"]
        check("Puntaje >= 80", r["score"] >= cfg.MIN_SCORE, f"({r['score']}/100)")
        check("Todos los gates PASS", all(g["status"] == "PASS" for g in r["gates"]), str([g["id"] + ":" + g["status"] for g in r["gates"]]))
        check("Veredicto PLAN VALIDADO", r["verdict"] == "PLAN VALIDADO", r["verdict"])
        check("scan_hash emitido y verificable", bool(r["scan_hash"]) and sb.verify_scan(
            "MOCKUSDT", plan["entry"], risk["sl_used"], plan["tp"], r["score"], r["scan_timestamp"], r["scan_hash"], session=sess)[0], r["scan_hash"] or "")
        report = render_report(r)
        check("Informe con cuadro unificado", "PLAN VALIDADO" in report and "| Entrada Limit |" in report and "| Caducidad |" in report)

        # Candado: sin hash o con hash/score manipulado debe rechazar
        bad1 = tj.add_signal("MOCKUSDT", budget, plan["entry"], risk["sl_used"], plan["tp"], "mock", atr=a15, score=r["score"], session_status=sess)
        check("Rechaza señal sin scan_hash", "error" in bad1, bad1.get("error", "")[:60])
        bad2 = tj.add_signal("MOCKUSDT", budget, plan["entry"], risk["sl_used"], plan["tp"], "mock", atr=a15, score=99,
                             scan_hash=r["scan_hash"], scan_ts=r["scan_timestamp"], session_status=sess)
        check("Rechaza score inventado (hash no coincide)", "error" in bad2, bad2.get("error", "")[:60])
        # Noticias y calendario: una noticia adversa bloquea (G9) y un evento en 2 h resta los 5 pts
        bad_news = {**intel_ok, "news": {**intel_ok["news"], "adverse": [{"source": "MOCK", "age_h": 1, "title": "MOCK hack drained funds"}], "asset_items": [1]}}
        rn = _assemble(a, budget, risk, sim, mock=True, session=mon_9, intel=bad_news)
        check("Noticia adversa -> G9 FAIL y sin validar", [g for g in rn["gates"] if g["id"] == "G9"][0]["status"] == "FAIL" and not rn["validated"])
        ev = {**intel_ok, "calendar": {"ok": True, "source": "MOCK", "upcoming": [], "in_window": [{"name": "CPI", "minutes": 30, "time_lima": "Thu 08:30 Lima"}]}}
        re_ = _assemble(a, budget, risk, sim, mock=True, session=mon_9, intel=ev)
        check("Evento en 30 min resta los 5 pts de calendario", re_["score"] == r["score"] - 5, f"({re_['score']} vs {r['score']})")
        big_ul = {**intel_ok, "unlocks": {"covered": True, "max_pct_circ": 0.05, "next_hours": 10,
                                           "events": [{"hours": 10, "tokens": 1, "pct_circ": 0.05, "usd": 1000}]}}
        ru = _assemble(a, budget, risk, sim, mock=True, session=mon_9, intel=big_ul)
        check("Desbloqueo 5% en 10 h -> G10 FAIL y sin validar", [g for g in ru["gates"] if g["id"] == "G10"][0]["status"] == "FAIL" and not ru["validated"])
        # Filtro horario: sábado y hora muerta nunca validan; la bitácora rechaza una sesión no permitida
        sat = _assemble(a, budget, risk, sim, mock=True, session=classify_session(datetime(2026, 12, 12, 10, 0, tzinfo=_tz())))
        check("Sábado 10:00 Lima -> FUERA DE HORARIO y sin scan_hash", sat["verdict"] == "PLAN CONDICIONAL (FUERA DE HORARIO INSTITUCIONAL)" and not sat["scan_hash"], sat["session"]["next_text"])
        dead = _assemble(a, budget, risk, sim, mock=True, session=classify_session(datetime(2026, 12, 8, 14, 0, tzinfo=_tz())))
        check("Martes 14:00 Lima -> hora muerta, bloqueado", dead["session_status"] == "OFF_HOURS" and not dead["validated"])
        sec = classify_session(datetime(2026, 12, 8, 21, 0, tzinfo=_tz()))
        check("Martes 21:00 Lima -> SECONDARY_SESSION permitida", sec["session_status"] == "SECONDARY_SESSION" and sec["allowed"])
        bad3 = tj.add_signal("MOCKUSDT", budget, plan["entry"], risk["sl_used"], plan["tp"], "x", atr=a15, score=r["score"],
                             scan_hash=r["scan_hash"], scan_ts=r["scan_timestamp"], session_status="OFF_HOURS")
        check("Bitácora rechaza sesión OFF_HOURS", "error" in bad3, bad3.get("error", "")[:50])
        # Registro real
        add = tj.add_signal("MOCKUSDT", budget, plan["entry"], risk["sl_used"], plan["tp"], "mock-valid", atr=a15, score=r["score"],
                            scan_hash=r["scan_hash"], scan_ts=r["scan_timestamp"], session_status=sess)
        check("Registro PENDING en la bitácora", add.get("status") == "PENDING", add.get("error", ""))
        if add.get("id"):
            check("Par bloqueado mientras está PENDING", "ACTIVA" in (tj.add_signal("MOCKUSDT", budget, plan["entry"], risk["sl_used"], plan["tp"], "x", atr=a15,
                  score=r["score"], scan_hash=r["scan_hash"], scan_ts=r["scan_timestamp"],
                  session_status=sess).get("error", "")))
            check("fill -> OPEN", tj.fill_trade(add["id"])["trade"]["status"] == "OPEN")
            cl = tj.close_trade(add["id"], plan["tp"])
            check("close en TP -> WIN", cl.get("trade", {}).get("result") == "WIN", f"pnl {cl.get('trade', {}).get('pnl_usdt')} USDT")
        # Gráficos sincronizados (mismo dict de Fibonacci en 15m y 4H)
        for itv, name in (("15", "mock_chart_15m.png"), ("240", "mock_chart_240m.png")):
            out = os.path.join(cfg.PROJECT_ROOT, "charts", name)
            charts.append(cg.build_chart("BTCUSDT", itv, 80, out, plan["entry"], risk["sl_used"], plan["tp"], fib=fib))
        check("Gráficos 15m y 4H generados con la misma OTE", all(os.path.exists(c) for c in charts), "; ".join(charts))
        log.append("\n" + report)
        return {"ok": ok_all, "log": "\n".join(log), "charts": charts}
    finally:
        if cleanup:
            if existed:
                open(path, "w", encoding="utf-8").write(backup)
            elif os.path.exists(path):
                os.remove(path)


# ------------------------------------------------------------------ informe de 3 bloques
def _g(x):
    return f"{x:.6g}"


def render_report(r):
    if r.get("blocked") or r.get("error"):
        return r.get("message") or r.get("error")
    a, plan, risk, sim = r["analysis"], r["plan"], r["risk"], r["simulation"]
    L = []
    if r.get("mock"):
        L.append("**[MOCK — datos sintéticos de prueba, NO operar]**")
        L.append("")
    L.append("## 1. AUDITORÍA DE PUNTUACIÓN Y GATES")
    L.append(f"Par: {r['symbol']} | Precio: {_g(a['current_price'])} | ATR15m: {_g(a['atr_15m'])} | Presupuesto: {r['budget_usdt']:g} USDT")
    lp = a["leverage_pump"]
    L.append(f"Apalancamiento especulativo: {lp['level']} | OI agregado/MCap {lp['oi_mcap_ratio']} (solo Bybit {lp.get('oi_mcap_bybit_only')}) | futuros/spot {lp['futures_spot_ratio']}x | exchanges: {'+'.join(lp.get('oi_exchanges') or [])}")
    cal, nw = r["intel"]["calendar"], r["intel"]["news"]
    nxt = cal["upcoming"][0] if cal["upcoming"] else None
    L.append(f"Calendario ({cal['source'] or 'sin feed'}): " + (f"próximo evento alto impacto: {nxt['name']} en {nxt['minutes'] // 60} h {nxt['minutes'] % 60:02d} min ({nxt['time_lima']})" if nxt else "sin eventos de alto impacto en 3 días"))
    ul, cb = r["intel"].get("unlocks") or {}, r["intel"].get("calibration") or {}
    L.append("Desbloqueos de tokens: " + ("sin cobertura (token no está en DefiLlama)" if not ul.get("covered") else
             (f"próximo en {ul['next_hours']} h = {(ul['events'][0]['pct_circ'] or 0) * 100:.1f}% del circulante" if ul.get("events") else "ninguno en 7 días")))
    if cb.get("refreshing") or (cb.get("age_days") or 0) > cfg.CALIBRATION_MAX_AGE_DAYS:
        L.append(f"Calibración OI: {cb.get('age_days')} días de antigüedad; recalibrando en segundo plano (se usa desde el próximo escaneo)")
    if cal.get("stale"):
        L.append("AVISO: calendario tomado de caché antigua (feed caído) — NO VERIFICADO")
    L.append(f"Noticias: fuentes OK {len(nw['sources_ok'])}; titulares del activo 24 h: {len(nw['asset_items'])}; adversos: {len(nw['adverse'])}" +
             (" | contexto: " + "; ".join(h['title'][:70] for h in nw['market_headlines'][:2]) if nw["market_headlines"] else ""))
    L.append(f"Sesión: {r['session']['session_status']} — {r['session']['label']} | {r['session']['lima_time']}")
    L.append("")
    L.append("| Criterio | Pts | Máx | Detalle |")
    L.append("|---|---|---|---|")
    for x in r["score_rows"]:
        L.append(f"| {x['criterion']} | {x['points']} | {x['max']} | {x['detail']} |")
    L.append(f"| **TOTAL** | **{r['score']}** | 100 | mínimo {cfg.MIN_SCORE} → {'PASS' if r['score'] >= cfg.MIN_SCORE else 'FAIL'} |")
    L.append("")
    L.append("| Gate | Estado | Detalle |")
    L.append("|---|---|---|")
    for g in r["gates"]:
        L.append(f"| {g['id']} {g['name']} | {g['status']} | {g['detail']} |")
    L.append("")
    L.append(f"## 2. VEREDICTO: {r['verdict']}")
    if not r["session"]["allowed"]:
        L.append(r["session"]["next_text"])
    if not r["validated"]:
        L.append("Falta para activarlo: " + " | ".join(r["missing"]))
    if plan.get("available") and risk and "position_size_usdt" in risk:
        exp = risk["expiry_candles_15m"]
        now = datetime.now(timezone.utc)
        until = (now + timedelta(minutes=15 * exp)).strftime("%H:%M UTC")
        med = sim.get("median_candles_to_tp") if sim and "error" not in sim else None
        dur = f"~{med * 15 // 60} h {med * 15 % 60:02d} min (mediana simulada hasta TP)" if med else "sin dato"
        prob = (f"{sim['monte_carlo']['prob_tp_pct']}% de tocar TP antes que SL (equilibrio {sim['breakeven_prob_tp_pct']}%, "
                f"esperanza {sim['expected_R_monte_carlo']}R)") if sim and "error" not in sim else "n/d"
        L.append("")
        L.append("| Parámetro | Valor |")
        L.append("|---|---|")
        L.append(f"| Par / Margen | {r['symbol']} / Aislado |")
        L.append(f"| Sesión / Horario (Hora Lima) | {r['session']['session_status']}: {r['session']['label']}; {r['session']['lima_time']} |")
        L.append(f"| Dirección | {plan['direction']} |")
        L.append(f"| Temporalidad | 15m (respaldo 4H {a['trend_4h']}); duración est. {dur} |")
        L.append(f"| Zona de entrada | {_g(plan['zone'][0])} – {_g(plan['zone'][1])} |")
        L.append(f"| Entrada Limit | {_g(plan['entry'])} ({plan['distance_to_entry_pct']}% vs precio actual) |")
        L.append(f"| Cantidad a poner | {risk['position_size_usdt']} USDT de posición ({risk['margin_used_usdt']} USDT de margen) |")
        L.append(f"| Apalancamiento | {risk['recommended_leverage']} |")
        L.append(f"| Stop Loss | {_g(risk['sl_used'])} ({risk['sl_distance_pct']}%){' — alejado al piso 1.2xATR' if risk['sl_adjusted_for_atr'] or plan['sl_adjusted_for_atr'] else ''} |")
        L.append(f"| Take Profit | {_g(plan['tp'])} |")
        L.append(f"| Caducidad | {exp} velas de 15m ({exp * 15 // 60} h), hasta {until}{' (Oportunidad Dorada)' if risk['golden_opportunity'] else ''} |")
        L.append(f"| Ganancia estimada | {risk['potential_profit_usdt']} USDT |")
        L.append(f"| Pérdida máxima | {risk['max_loss_usdt']} USDT ({risk['risk_pct_of_budget']}%) |")
        L.append(f"| R:R | {risk['risk_reward_ratio']} |")
        L.append(f"| Probabilidad simulada | {prob} |")
        if r["validated"]:
            L.append("")
            L.append("Registro: `" + r["journal_command"] + "`")
    L.append("")
    L.append("## 3. CONDICIÓN DE INVALIDACIÓN Y REEVALUACIÓN")
    if plan.get("available"):
        long = plan["direction"] == "LONG"
        side = "por debajo de" if long else "por encima de"
        sl = risk["sl_used"] if risk and "sl_used" in risk else plan["sl"]
        L.append(f"- Cancelar la orden Limit si una vela de 15m cierra {side} {_g(sl)} antes de llenarse, o si una vela 4H cierra {side} {_g(sl)} (invalidación inmediata).")
        L.append(f"- Caduca a las {cfg.EXPIRY_CANDLES_GOLDEN if (risk and risk.get('golden_opportunity')) else cfg.EXPIRY_CANDLES_DEFAULT} velas de 15m sin llenarse.")
        if not r["validated"]:
            L.append(f"- Reevaluar cuando el precio llegue a la zona {_g(plan['zone'][0])} – {_g(plan['zone'][1])} y se cumplan las condiciones faltantes.")
    else:
        L.append(f"- Sin zona de entrada: {plan.get('reason')}. Reevaluar en el siguiente escaneo.")
    L.append("")
    L.append("Análisis educativo, no asesoría financiera; ninguna entrada está garantizada.")
    return "\n".join(L)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("symbol", nargs="?")
    p.add_argument("--budget", type=float, default=cfg.DEFAULT_BUDGET_USDT)
    p.add_argument("--mock-valid", action="store_true", help="Prueba sintética end-to-end de PLAN VALIDADO")
    p.add_argument("--session", action="store_true", help="Solo clasifica la sesión actual (hora de Lima)")
    p.add_argument("--keep", action="store_true", help="Con --mock-valid: no restaurar la bitácora")
    p.add_argument("--calendar-evidence", default=None, help="Fuente verificada de que no hay eventos high en 60 min")
    p.add_argument("--runs", type=int, default=10000)
    p.add_argument("--chart", action="store_true")
    p.add_argument("--json", action="store_true")
    args = p.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if args.session:
        print(json.dumps(classify_session(), indent=2, ensure_ascii=False))
        sys.exit(0)
    if args.mock_valid:
        out = mock_valid(args.budget, cleanup=not args.keep)
        print(out["log"])
        print("\nRESULTADO MOCK:", "TODO OK" if out["ok"] else "HAY FALLOS")
        sys.exit(0 if out["ok"] else 1)
    res = evaluate(args.symbol, args.budget, args.calendar_evidence, args.runs)
    if args.json:
        print(json.dumps(res, indent=2, ensure_ascii=False, default=str))
    else:
        print(render_report(res))
    if args.chart and res.get("plan", {}).get("available"):
        import chart_generator as cg
        sl = res["risk"]["sl_used"] if res.get("risk") and "sl_used" in res["risk"] else res["plan"]["sl"]
        fibm = res["analysis"]["fibonacci_15m_40candles"]  # el MISMO Fibonacci/OTE del motor en ambos gráficos
        print("\nGráfico 15m:", cg.build_chart(res["symbol"], "15", 80, None, res["plan"]["entry"], sl, res["plan"]["tp"], fib=fibm))
        print("Gráfico 4H:", cg.build_chart(res["symbol"], "240", 80, os.path.join(cfg.PROJECT_ROOT, "charts", "chart_240m.png"),
                                           res["plan"]["entry"], sl, res["plan"]["tp"], fib=fibm))
