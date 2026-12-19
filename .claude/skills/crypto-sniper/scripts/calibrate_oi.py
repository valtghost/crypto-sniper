"""Calibra con DATOS REALES los umbrales de OI/market cap (apalancamiento especulativo).

Universo: perpetuos USDT de Bybit cruzados con el top 500 de CoinGecko (precio coincidente ±20%).
OI agregado = Bybit + Binance + OKX + Gate (el mismo cálculo que usa el motor en vivo).
Fija WARN = percentil 90 y HIGH = percentil 97 de la distribución actual y lo guarda en calibration.json
(config.py lo lee automáticamente). Recalibra cada ~30 días: el mercado cambia.

Uso:  python calibrate_oi.py [--warn-pct 90] [--high-pct 97] [--dry]
"""
import argparse
import json
import os
import re
import sys
import time
from datetime import datetime, timezone

import requests

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import config as cfg  # noqa: E402
import market_intel as mi  # noqa: E402

UA = mi.UA


def _get(url, params=None, tries=3):
    for i in range(tries):
        r = requests.get(url, params=params, headers=UA, timeout=15)
        if r.status_code == 429:
            time.sleep(8 * (i + 1))
            continue
        r.raise_for_status()
        return r.json()
    raise RuntimeError(f"Rate limit persistente: {url}")


def pct(sorted_vals, p):
    if not sorted_vals:
        return None
    k = (len(sorted_vals) - 1) * p / 100
    f = int(k)
    c = min(f + 1, len(sorted_vals) - 1)
    return sorted_vals[f] + (sorted_vals[c] - sorted_vals[f]) * (k - f)


def run(warn_pct=90, high_pct=97, dry=False):
    tick = _get("https://api.bybit.com/v5/market/tickers", {"category": "linear"})["result"]["list"]
    import scanner_bybit as sb
    skip = sb.get_non_crypto_symbols()  # excluye acciones/TradFi
    perps = {t["symbol"]: t for t in tick if t["symbol"].endswith("USDT") and t["symbol"] not in skip and float(t.get("turnover24h") or 0) > 2_000_000}
    cg = []
    for page in (1, 2, 3, 4):
        cg += _get(f"{cfg.COINGECKO_BASE}/coins/markets", {"vs_currency": "usd", "order": "market_cap_desc", "per_page": 250, "page": page})
        time.sleep(3)
    by_sym = {}
    for c in cg:
        by_sym.setdefault(c["symbol"].upper(), []).append(c)

    rows = []
    for sym, t in perps.items():
        m = re.match(r"^(\d+)?(.+?)USDT$", sym)
        if not m:
            continue
        mult, base = (int(m.group(1)) if m.group(1) else 1), m.group(2)
        price = float(t["lastPrice"])
        ref = price / mult
        cands = [c for c in by_sym.get(base.upper(), []) if c.get("current_price") and c.get("market_cap")
                 and abs(c["current_price"] - ref) / ref <= cfg.MARKET_CAP_PRICE_TOLERANCE]
        if not cands:
            continue
        c = min(cands, key=lambda c: abs(c["current_price"] - ref))
        agg = mi.aggregate_open_interest(sym, price, float(t.get("openInterestValue") or 0))
        oi, tot = agg["per_exchange_usd"], agg["total_usd"] or 0
        rows.append({"symbol": sym, "mcap": c["market_cap"], "oi_agg": tot, "ratio": tot / c["market_cap"],
                     "ratio_bybit": oi.get("Bybit", 0) / c["market_cap"], "n_ex": len(oi)})
        time.sleep(0.1)
    ratios = sorted(r["ratio"] for r in rows)
    by = sorted(r["ratio_bybit"] for r in rows)
    out = {"date": datetime.now(timezone.utc).strftime("%Y-%m-%d"), "n": len(rows),
           "aggregate_percentiles": {f"p{p}": round(pct(ratios, p), 4) for p in (50, 75, 90, 95, 97, 99)},
           "bybit_only_percentiles": {f"p{p}": round(pct(by, p), 4) for p in (50, 75, 90, 95, 97, 99)},
           "warn_pct": warn_pct, "high_pct": high_pct,
           "OI_MCAP_WARN": round(pct(ratios, warn_pct), 3), "OI_MCAP_HIGH": round(pct(ratios, high_pct), 3),
           "top10": [{"symbol": r["symbol"], "ratio": round(r["ratio"], 3), "mcap_usd": round(r["mcap"])}
                     for r in sorted(rows, key=lambda r: -r["ratio"])[:10]]}
    if not dry:
        with open(os.path.join(cfg.PROJECT_ROOT, "calibration.json"), "w", encoding="utf-8") as fh:
            json.dump(out, fh, indent=2, ensure_ascii=False)
    try:
        os.remove(os.path.join(cfg.PROJECT_ROOT, ".calibrating"))
    except OSError:
        pass
    return out


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--warn-pct", type=float, default=90)
    ap.add_argument("--high-pct", type=float, default=97)
    ap.add_argument("--dry", action="store_true")
    a = ap.parse_args()
    print(json.dumps(run(a.warn_pct, a.high_pct, a.dry), indent=2, ensure_ascii=False))
