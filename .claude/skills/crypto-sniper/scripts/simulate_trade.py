"""Simulador Monte Carlo ("máquina del tiempo") de una operación planeada en Bybit.

Uso:
  python simulate_trade.py SYMBOL --entry E --sl SL --tp TP [--interval 15] [--horizon 96] [--runs 10000]

Dos pruebas con datos públicos (sin API key):
  1. Monte Carlo: remuestrea bloques de velas recientes (movimientos relativos open->high/low/close),
     con la deriva (tendencia) eliminada para no sesgar a favor del LONG por un pump pasado, y
     cuenta cuántas veces el precio toca TP antes que SL dentro del horizonte.
  2. Replay histórico: aplica las mismas distancias % (SL/TP) desde cada vela pasada y cuenta aciertos.
Si en una vela se tocan SL y TP a la vez, se asume SL primero (conservador).
Es una estimación estadística, no una garantía.
"""
import argparse
import json
import math
import random
import sys
import os

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from scanner_bybit import get_klines  # noqa: E402


def _outcome(long, entry, sl, tp, path):
    """path: lista de (high, low). Devuelve 'TP', 'SL' o 'NONE'."""
    for n, (hi, lo) in enumerate(path, 1):
        hit_sl = lo <= sl if long else hi >= sl
        hit_tp = hi >= tp if long else lo <= tp
        if hit_sl:
            return "SL", n
        if hit_tp:
            return "TP", n
    return "NONE", len(path)


def simulate(candles, entry, sl, tp, horizon=96, runs=10000, block=8, seed=7):
    long = tp > entry
    if (long and not sl < entry < tp) or (not long and not tp < entry < sl):
        return {"error": "Niveles incoherentes: LONG requiere SL<entrada<TP; SHORT requiere TP<entrada<SL."}
    if len(candles) < horizon + 50:
        return {"error": "Pocas velas históricas para simular."}
    rel = [(c["high"] / c["open"], c["low"] / c["open"], c["close"] / c["open"]) for c in candles]
    drift = sum(math.log(r[2]) for r in rel) / len(rel)
    adj = [(h * math.exp(-drift), l * math.exp(-drift), c * math.exp(-drift)) for h, l, c in rel]

    rng = random.Random(seed)
    counts = {"TP": 0, "SL": 0, "NONE": 0}
    tp_times, sl_times, finals = [], [], []
    for _ in range(runs):
        price, path = entry, []
        while len(path) < horizon:
            start = rng.randrange(0, len(adj) - block)
            for h, l, c in adj[start:start + block]:
                path.append((price * h, price * l))
                price *= c
                if len(path) >= horizon:
                    break
        res, n_c = _outcome(long, entry, sl, tp, path)
        counts[res] += 1
        if res == "TP":
            tp_times.append(n_c)
        elif res == "SL":
            sl_times.append(n_c)
        finals.append(abs(tp - entry) / abs(entry - sl) if res == "TP" else -1.0 if res == "SL"
                      else (price - entry) / abs(entry - sl) * (1 if long else -1))

    # Replay histórico con las mismas distancias porcentuales
    sl_pct, tp_pct = (sl - entry) / entry, (tp - entry) / entry
    hist = {"TP": 0, "SL": 0, "NONE": 0}
    for i in range(len(candles) - horizon):
        e = candles[i]["close"]
        path = [(c["high"], c["low"]) for c in candles[i + 1:i + 1 + horizon]]
        hist[_outcome(long, e, e * (1 + sl_pct), e * (1 + tp_pct), path)[0]] += 1
    n_hist = sum(hist.values())

    risk, reward = abs(entry - sl), abs(tp - entry)
    rr = reward / risk
    p_tp, p_sl = counts["TP"] / runs, counts["SL"] / runs
    ev_r = p_tp * rr - p_sl
    breakeven = 1 / (1 + rr)
    # Datos solo para visualizar (no intervienen en la esperanza): curva acumulada TP/SL e histograma del resultado en R.
    curve = [{"candle": n, "tp_pct": round(sum(t <= n for t in tp_times) / runs * 100, 2),
              "sl_pct": round(sum(t <= n for t in sl_times) / runs * 100, 2)} for n in range(0, horizon + 1, 4)]
    lo_r, hi_r, nbins = -1.0, max(rr, 1.0), 24
    width = (hi_r - lo_r) / nbins
    bins = [0] * nbins
    for v in finals:
        bins[min(nbins - 1, max(0, int((v - lo_r) / width)))] += 1
    histogram = [{"r_from": round(lo_r + i * width, 2), "r_to": round(lo_r + (i + 1) * width, 2), "count": c} for i, c in enumerate(bins)]
    return {
        "curve": curve, "histogram": histogram,
        "direction": "LONG" if long else "SHORT",
        "rr": round(rr, 2), "horizon_candles": horizon, "runs": runs,
        "monte_carlo": {"prob_tp_pct": round(p_tp * 100, 1), "prob_sl_pct": round(p_sl * 100, 1),
                        "prob_neither_pct": round(counts["NONE"] / runs * 100, 1)},
        "historical_replay": {"samples": n_hist,
                              "prob_tp_pct": round(hist["TP"] / n_hist * 100, 1),
                              "prob_sl_pct": round(hist["SL"] / n_hist * 100, 1),
                              "prob_neither_pct": round(hist["NONE"] / n_hist * 100, 1)},
        "prob_tp": round(p_tp, 4),
        "median_candles_to_tp": sorted(tp_times)[len(tp_times) // 2] if tp_times else None,
        "breakeven_prob_tp_pct": round(breakeven * 100, 1),
        "expected_R_monte_carlo": round(ev_r, 2),
        "verdict": ("Estadística a favor (esperanza > 0 y prob. TP > punto de equilibrio)."
                    if ev_r > 0 and p_tp > breakeven else
                    "Estadística en contra o neutra: refuerza ESPERAR / revisa niveles."),
        "note": "Simulación sobre velas recientes sin tendencia; no ve noticias ni liquidez. No es garantía.",
    }


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("symbol")
    p.add_argument("--entry", type=float, required=True)
    p.add_argument("--sl", type=float, required=True)
    p.add_argument("--tp", type=float, required=True)
    p.add_argument("--interval", default="15")
    p.add_argument("--horizon", type=int, default=96)
    p.add_argument("--runs", type=int, default=10000)
    a = p.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    c = get_klines(a.symbol.upper(), a.interval, 1000)
    print(json.dumps(simulate(c, a.entry, a.sl, a.tp, a.horizon, a.runs), indent=2, ensure_ascii=False))
