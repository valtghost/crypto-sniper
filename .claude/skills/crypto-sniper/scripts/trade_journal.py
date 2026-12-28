"""Bitácora de señales del francotirador (CSV) con estados PENDING / OPEN / CLOSED, enfriamiento y multi-par.

Uso:
  python trade_journal.py add --symbol SOLUSDT --budget 200 --entry 100 --sl 98 --tp 106 --score 85 --atr A --scan-hash H --scan-ts T --session S
      (score, scan-hash y scan-ts los emite sniper_engine solo en PLAN VALIDADO; la firma HMAC se verifica aquí)
  python trade_journal.py fill --id 1 [--price P]      # PENDING -> OPEN (la orden limit se ejecutó)
  python trade_journal.py cancel --id 1                # PENDING -> CLOSED (CANCELLED)
  python trade_journal.py close --id 1 --exit 105.5    # OPEN -> CLOSED con resultado
  python trade_journal.py stats | list [--open] | cooldown [--budget B]

Estados: PENDING (orden limit puesta, sin ejecutar), OPEN (ejecutada), CLOSED (WIN/LOSS/BE o CANCELLED/EXPIRED/INVALIDATED).
`add` recalcula el riesgo (con piso ATR), exige score >= MIN_SCORE y SOLO registra si todo está aprobado.
Las órdenes PENDING caducan solas (expiry_candles x 15m) o se invalidan si una vela 4H cierra más allá del SL.
"""
import argparse
import csv
import json
import os
import sys
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import config as cfg  # noqa: E402
from risk_calculator import calculate_sniper_risk  # noqa: E402

JOURNAL_PATH = os.environ.get("TRADE_JOURNAL_PATH", os.path.join(cfg.PROJECT_ROOT, "trade_journal.csv"))
DT_FMT = "%Y-%m-%d %H:%M:%S UTC"
REAL_RESULTS = ("WIN", "LOSS", "BE")  # CANCELLED / EXPIRED / INVALIDATED no cuentan en estadísticas

FIELDS = ["id", "date", "symbol", "direction", "entry", "sl", "tp", "leverage", "risk_usdt",
          "rr", "position_usdt", "reasons", "status", "exit_price", "result", "pnl_usdt",
          "r_multiple", "closed_date", "budget_usdt", "margin_usdt", "score", "atr",
          "expiry_candles", "expires_at", "filled_date", "session"]


# ------------------------------------------------------------------ utilidades
def _now():
    return datetime.now(timezone.utc)


def _fmt(dt):
    return dt.strftime(DT_FMT)


def _parse(s):
    try:
        return datetime.strptime(s, DT_FMT).replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


def _f(v, default=0.0):
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def _fmt_td(seconds):
    seconds = max(0, int(seconds))
    return f"{seconds // 3600} h {seconds % 3600 // 60:02d} min"


def _read():
    if not os.path.exists(JOURNAL_PATH):
        return []
    with open(JOURNAL_PATH, newline="", encoding="utf-8") as fh:
        return [{k: (r.get(k) or "") for k in FIELDS} for r in csv.DictReader(fh)]


def _write(rows):
    os.makedirs(os.path.dirname(os.path.abspath(JOURNAL_PATH)), exist_ok=True)
    with open(JOURNAL_PATH, "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)


def _close_row(r, result, pnl=0.0, r_mult=0.0, exit_price=""):
    r.update({"status": "CLOSED", "result": result, "exit_price": exit_price,
              "pnl_usdt": round(pnl, 2), "r_multiple": round(r_mult, 2), "closed_date": _fmt(_now())})


def _refresh_pending(rows):
    """Caduca/invalida órdenes PENDING. Devuelve True si cambió algo. La parte de red es best-effort."""
    changed, now = False, _now()
    pend = [r for r in rows if r["status"] == "PENDING"]
    for r in pend:
        exp = _parse(r["expires_at"])
        if exp and now >= exp:
            _close_row(r, "EXPIRED")
            changed = True
    pend = [r for r in rows if r["status"] == "PENDING"]
    if pend:
        try:
            from scanner_bybit import get_klines
            cache = {}
            for r in pend:
                sym = r["symbol"]
                if sym not in cache:
                    cache[sym] = get_klines(sym, "240", 30)[:-1]
                created = _parse(r["date"])
                for c in cache[sym]:
                    close_dt = datetime.fromtimestamp(c["ts"] / 1000 + 4 * 3600, timezone.utc)
                    if created and close_dt > created and close_dt <= now:
                        sl = _f(r["sl"])
                        if (r["direction"] == "LONG" and c["close"] < sl) or (r["direction"] == "SHORT" and c["close"] > sl):
                            _close_row(r, "INVALIDATED")
                            changed = True
                            break
        except Exception:  # sin red: se conserva el estado
            pass
    return changed


def _load(refresh=True):
    rows = _read()
    if refresh and _refresh_pending(rows):
        _write(rows)
    return rows


# ------------------------------------------------------------------ consultas
def active_symbols():
    return {r["symbol"] for r in _load() if r["status"] in ("PENDING", "OPEN")}


def free_margin(budget):
    used = sum(_f(r["margin_usdt"]) for r in _load() if r["status"] in ("PENDING", "OPEN"))
    return float(budget) - used


def cooldown_status(budget=None):
    """Bloqueo en 24 h móviles: 2 pérdidas seguidas o pérdida acumulada >= 10 % del presupuesto."""
    rows = _load()
    now = _now()
    window = now - timedelta(hours=24)
    closed = []
    for r in rows:
        dt = _parse(r["closed_date"])
        if r["status"] == "CLOSED" and r["result"] in REAL_RESULTS and dt:
            closed.append((dt, r))
    closed.sort(key=lambda x: x[0])

    if budget is None:
        budget = next((_f(r["budget_usdt"]) for _, r in reversed(closed) if _f(r["budget_usdt"]) > 0), None)

    unlocks, reasons = [], []
    last = closed[-cfg.MAX_CONSECUTIVE_LOSSES:]
    if (len(last) == cfg.MAX_CONSECUTIVE_LOSSES and all(r["result"] == "LOSS" and dt > window for dt, r in last)):
        unlocks.append(last[0][0] + timedelta(hours=24))
        reasons.append(f"{cfg.MAX_CONSECUTIVE_LOSSES} pérdidas consecutivas en 24 h.")

    losses = [(dt, -_f(r["pnl_usdt"])) for dt, r in closed if r["result"] == "LOSS" and dt > window]
    if budget and losses:
        thr = cfg.DAILY_MAX_LOSS_PCT * float(budget)
        total = sum(v for _, v in losses)
        if total >= thr:
            i = 0
            while total >= thr and i < len(losses):
                total -= losses[i][1]
                i += 1
            unlocks.append(losses[i - 1][0] + timedelta(hours=24))
            reasons.append(f"Pérdida acumulada en 24 h >= {cfg.DAILY_MAX_LOSS_PCT * 100:.0f}% del presupuesto ({thr:.2f} USDT).")

    if not unlocks:
        return {"blocked": False, "reason": None, "remaining_seconds": 0, "remaining_text": "0 h 00 min", "unlock_utc": None}
    unlock = max(unlocks)
    rem = (unlock - now).total_seconds()
    return {"blocked": rem > 0, "reason": " ".join(reasons), "remaining_seconds": max(0, int(rem)),
            "remaining_text": _fmt_td(rem), "unlock_utc": _fmt(unlock)}


# ------------------------------------------------------------------ operaciones
def add_signal(symbol, budget, entry, sl, tp, reasons="", atr=None, score=None, expiry_candles=None,
               scan_hash=None, scan_ts=None, session_status=None, size_factor=None):
    symbol = symbol.upper()
    budget, entry, sl, tp = float(budget), float(entry), float(sl), float(tp)
    off = session_status == cfg.OFF_WINDOW   # solo lo firma el motor en modo weighted, con su propio mínimo
    min_score = cfg.OFF_WINDOW_MIN_SCORE if off else cfg.MIN_SCORE
    if size_factor is None:
        size_factor = cfg.OFF_WINDOW_SIZE_FACTOR if off else 1
    size_factor = min(1.0, max(0.0, float(size_factor)))   # solo puede reducir
    if score is None or float(score) < min_score:
        return {"error": f"Señal NO registrada: puntaje {score} < {min_score}/100 (obligatorio pasar la matriz)."}
    from scanner_bybit import verify_scan
    if session_status not in cfg.VALID_SESSIONS and not off:
        return {"error": f"Señal NO registrada: sesión {session_status!r} no permitida (solo {', '.join(cfg.VALID_SESSIONS)})."}
    ok, msg = verify_scan(symbol, entry, sl, tp, score, scan_ts, scan_hash, session=session_status)
    if not ok:
        return {"error": f"Señal NO registrada: {msg}"}
    cd = cooldown_status(budget)
    if cd["blocked"]:
        return {"error": f"ENFRIAMIENTO ACTIVO: {cd['reason']} Tiempo restante: {cd['remaining_text']}."}
    rows = _load()
    if any(r["symbol"] == symbol and r["status"] in ("PENDING", "OPEN") for r in rows):
        return {"error": "OPERACIÓN ACTIVA O PENDIENTE EN ESTE PAR. ESPERAR CIERRE O CANCELACIÓN."}
    window = _now() - timedelta(hours=24)
    if sum(1 for r in rows if (_parse(r["date"]) or window) > window) >= cfg.MAX_SIGNALS_PER_24H:
        return {"error": f"Límite alcanzado: máximo {cfg.MAX_SIGNALS_PER_24H} señales en 24 h móviles."}

    if atr is None:
        try:
            from scanner_bybit import atr as _atr, get_klines
            atr = _atr(get_klines(symbol, "15", 100)[:-1])
        except Exception as exc:
            return {"error": f"No se pudo verificar el ATR 15m para el piso del SL: {exc}"}
    calc = calculate_sniper_risk(budget, entry, sl, tp, atr=atr)
    if "error" in calc:
        return {"error": calc["error"]}
    if calc["sl_adjusted_for_atr"]:
        return {"error": f"SL demasiado pegado (< {cfg.ATR_SL_FLOOR}xATR). Usa sl={calc['sl_used']} y vuelve a validar R:R."}
    if not calc["sniper_approved"]:
        return {"error": f"Señal NO aprobada, no se registra: {calc['rejection_reason']}"}
    for key in ("position_size_usdt", "margin_used_usdt", "max_loss_usdt"):
        calc[key] = round(calc[key] * size_factor, 2)
    if calc["margin_used_usdt"] > free_margin(budget) + 1e-9:
        return {"error": f"Margen libre insuficiente: {free_margin(budget):.2f} USDT < {calc['margin_used_usdt']} USDT."}

    exp_c = int(expiry_candles or calc["expiry_candles_15m"])
    now = _now()
    next_id = max((int(r["id"]) for r in rows), default=0) + 1
    row = {
        "id": next_id, "date": _fmt(now), "symbol": symbol, "direction": calc["direction"],
        "entry": entry, "sl": sl, "tp": tp,
        "leverage": calc["recommended_leverage"], "risk_usdt": calc["max_loss_usdt"],
        "rr": calc["rr_value"], "position_usdt": calc["position_size_usdt"],
        "reasons": reasons, "status": "PENDING", "exit_price": "", "result": "",
        "pnl_usdt": "", "r_multiple": "", "closed_date": "",
        "budget_usdt": budget, "margin_usdt": calc["margin_used_usdt"], "score": score,
        "atr": atr, "expiry_candles": exp_c, "expires_at": _fmt(now + timedelta(minutes=15 * exp_c)),
        "filled_date": "", "session": session_status,
    }
    rows.append(row)
    _write(rows)
    return {"logged": True, "id": next_id, "status": "PENDING", "expires_at": row["expires_at"],
            "journal": JOURNAL_PATH, "signal": row}


def _find(rows, trade_id):
    return next((r for r in rows if int(r["id"]) == int(trade_id)), None)


def fill_trade(trade_id, price=None):
    rows = _load()
    r = _find(rows, trade_id)
    if not r:
        return {"error": f"No existe la operación {trade_id}."}
    if r["status"] != "PENDING":
        return {"error": f"La operación {trade_id} está {r['status']}; solo una PENDING puede ejecutarse."}
    if price is not None:
        r["entry"] = float(price)
    r.update({"status": "OPEN", "filled_date": _fmt(_now()), "expires_at": ""})
    _write(rows)
    return {"filled": True, "trade": r}


def cancel_trade(trade_id):
    rows = _load()
    r = _find(rows, trade_id)
    if not r:
        return {"error": f"No existe la operación {trade_id}."}
    if r["status"] != "PENDING":
        return {"error": f"La operación {trade_id} está {r['status']}; solo una PENDING puede cancelarse."}
    _close_row(r, "CANCELLED")
    _write(rows)
    return {"cancelled": True, "trade": r}


def close_trade(trade_id, exit_price):
    rows = _load()
    r = _find(rows, trade_id)
    if not r:
        return {"error": f"No existe la operación {trade_id}."}
    if r["status"] == "CLOSED":
        return {"error": f"La operación {trade_id} ya está cerrada."}
    if r["status"] == "PENDING":
        return {"error": f"La operación {trade_id} sigue PENDING (sin ejecutar): usa `fill` si se ejecutó o `cancel`."}
    entry, pos, risk = float(r["entry"]), float(r["position_usdt"]), float(r["risk_usdt"])
    sign = 1 if r["direction"] == "LONG" else -1
    pnl = pos * (float(exit_price) - entry) / entry * sign
    _close_row(r, "WIN" if pnl > 0 else "LOSS" if pnl < 0 else "BE", pnl, pnl / risk if risk else 0.0, exit_price)
    _write(rows)
    return {"closed": True, "trade": r}


def list_trades(open_only=False):
    rows = _load()
    return [r for r in rows if r["status"] in ("PENDING", "OPEN")] if open_only else rows


def stats():
    rows = _load()
    closed = [r for r in rows if r["status"] == "CLOSED" and r["result"] in REAL_RESULTS]
    wins = [r for r in closed if r["result"] == "WIN"]
    losses = [r for r in closed if r["result"] == "LOSS"]
    out = {
        "total_signals": len(rows),
        "pending": sum(1 for r in rows if r["status"] == "PENDING"),
        "open": sum(1 for r in rows if r["status"] == "OPEN"),
        "closed": len(closed),
        "not_filled": sum(1 for r in rows if r["result"] in ("CANCELLED", "EXPIRED", "INVALIDATED")),
        "wins": len(wins), "losses": len(losses),
        "breakeven": len(closed) - len(wins) - len(losses),
        "journal": JOURNAL_PATH,
    }
    if not closed:
        out["note"] = "Aún no hay operaciones cerradas: registra resultados con `close` para ver winrate y esperanza."
        return out
    winrate = len(wins) / len(closed)
    avg_win_r = sum(float(r["r_multiple"]) for r in wins) / len(wins) if wins else 0.0
    avg_loss_r = abs(sum(float(r["r_multiple"]) for r in losses) / len(losses)) if losses else 0.0
    expectancy_r = sum(float(r["r_multiple"]) for r in closed) / len(closed)
    out.update({
        "winrate_pct": round(winrate * 100, 1),
        "avg_win_R": round(avg_win_r, 2),
        "avg_loss_R": round(avg_loss_r, 2),
        "expectancy_R_per_trade": round(expectancy_r, 3),
        "expectancy_usdt_per_trade": round(sum(float(r["pnl_usdt"]) for r in closed) / len(closed), 2),
        "total_pnl_usdt": round(sum(float(r["pnl_usdt"]) for r in closed), 2),
        "sample_warning": "Muestra pequeña (<30 operaciones): no concluyente." if len(closed) < 30 else None,
    })
    return out


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("add")
    for k in ("budget", "entry", "sl", "tp"):
        a.add_argument(f"--{k}", type=float, required=True)
    a.add_argument("--symbol", required=True)
    a.add_argument("--score", type=float, required=True)
    a.add_argument("--scan-hash", default=None)
    a.add_argument("--scan-ts", type=int, default=None)
    a.add_argument("--session", default=None, help="session_status del motor (OPTIMAL_SESSION / SECONDARY_SESSION)")
    a.add_argument("--atr", type=float, default=None)
    a.add_argument("--expiry", type=int, default=None)
    a.add_argument("--reasons", default="")
    f = sub.add_parser("fill")
    f.add_argument("--id", type=int, required=True)
    f.add_argument("--price", type=float, default=None)
    x = sub.add_parser("cancel")
    x.add_argument("--id", type=int, required=True)
    c = sub.add_parser("close")
    c.add_argument("--id", type=int, required=True)
    c.add_argument("--exit", type=float, required=True)
    sub.add_parser("stats")
    l = sub.add_parser("list")
    l.add_argument("--open", action="store_true")
    cd = sub.add_parser("cooldown")
    cd.add_argument("--budget", type=float, default=None)
    args = p.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    if args.cmd == "add":
        res = add_signal(args.symbol, args.budget, args.entry, args.sl, args.tp, args.reasons,
                         atr=args.atr, score=args.score, expiry_candles=args.expiry,
                         scan_hash=args.scan_hash, scan_ts=args.scan_ts, session_status=args.session)
    elif args.cmd == "fill":
        res = fill_trade(args.id, args.price)
    elif args.cmd == "cancel":
        res = cancel_trade(args.id)
    elif args.cmd == "close":
        res = close_trade(args.id, args.exit)
    elif args.cmd == "list":
        res = list_trades(args.open)
    elif args.cmd == "cooldown":
        res = cooldown_status(args.budget)
    else:
        res = stats()
    print(json.dumps(res, indent=2, ensure_ascii=False))
