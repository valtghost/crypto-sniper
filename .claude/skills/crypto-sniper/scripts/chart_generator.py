"""Genera un PNG con velas, FVG sin mitigar, Fibonacci/OTE, EQH/EQL y niveles de operación.

Uso:
  python chart_generator.py SYMBOL [--interval 15] [--limit 80] [--out ruta.png]
                           [--entry P] [--sl P] [--tp P]
Requiere: pip install requests mplfinance pandas matplotlib six
"""
import argparse
import os
import sys

import matplotlib

matplotlib.use("Agg")
import mplfinance as mpf  # noqa: E402
import pandas as pd  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from scanner_bybit import (atr, detect_fvgs, engine_fibonacci, find_equal_levels, get_klines,  # noqa: E402
                           ote_fvg_confluence)

PROJECT_ROOT = os.path.normpath(os.path.join(HERE, "..", "..", "..", ".."))
GREEN, RED, GOLD, BLUE = "#26a69a", "#ef5350", "#ffd54f", "#4fc3f7"


def build_chart(symbol, interval="15", limit=80, out=None, entry=None, sl=None, tp=None, fib=None):
    """`fib`: dict de Fibonacci del motor. Si es None se pide al motor (15m cerradas, anclado a la dirección de entrada/TP):
    así 15m y 4H dibujan EXACTAMENTE los mismos niveles."""
    candles = get_klines(symbol, interval, limit)
    if not candles:
        raise ValueError(f"Sin velas para {symbol}.")

    df = pd.DataFrame(candles)
    df["Date"] = pd.to_datetime(df["ts"], unit="ms")
    df = df.set_index("Date").rename(columns={
        "open": "Open", "high": "High", "low": "Low", "close": "Close", "vol": "Volume"})

    fvgs = detect_fvgs(candles, keep=6)
    dirn = None if (entry is None or tp is None) else ("LONG" if tp > entry else "SHORT")
    if fib is None:
        fib = engine_fibonacci(symbol, dirn)
    tol = 0.10 if str(interval) in ("1", "3", "5", "15", "30") else 0.25
    liq = find_equal_levels(candles, tol_pct=tol)

    mc = mpf.make_marketcolors(up=GREEN, down=RED, edge="inherit", wick="inherit", volume="in")
    style = mpf.make_mpf_style(base_mpf_style="nightclouds", marketcolors=mc)
    fig, axes = mpf.plot(
        df[["Open", "High", "Low", "Close", "Volume"]], type="candle", style=style,
        volume=True, returnfig=True, figsize=(12, 7),
        title=f"{symbol} {interval}m", warn_too_much_data=10_000)
    ax = axes[0]
    n = len(df)
    right = n + 14
    ax.set_xlim(-1, right)

    ys = [df["Low"].min(), df["High"].max()]

    # FVG sin mitigar
    for g in fvgs:
        c = GREEN if g["type"] == "BULLISH_FVG" else RED
        ax.fill_between([max(g["index"] - 2, 0), right - 1], g["bottom"], g["top"],
                        color=c, alpha=0.22, linewidth=0)
        ax.text(g["index"], g["top"], g["type"].replace("_FVG", " FVG"),
                color=c, fontsize=7, va="bottom")

    # Fibonacci y zona OTE
    ote_lo, ote_hi = fib["ote_zone"]
    ax.fill_between([0, right - 1], ote_lo, ote_hi, color=GOLD, alpha=0.18, linewidth=0)
    ys.extend([ote_lo, ote_hi])
    ax.text(right - 1, ote_hi, "OTE 0.618-0.786 (motor)", color=GOLD, fontsize=7, ha="right", va="bottom")
    for name, price in fib["retracement_levels"].items():
        ax.axhline(price, color=GOLD, linestyle="--", linewidth=0.6, alpha=0.8)
        ax.text(0, price, f"Fib {name}", color=GOLD, fontsize=7, va="bottom")
    ax.axhline(fib["swing_high"], color="white", linestyle=":", linewidth=0.5)
    ax.axhline(fib["swing_low"], color="white", linestyle=":", linewidth=0.5)

    # Confluencia OTE ∩ FVG (solo si se conoce la dirección por entrada/TP)
    atr_val = atr(candles[:-1] if str(interval) == "15" else get_klines(symbol, "15", 100)[:-1])  # siempre ATR(14) de 15m
    if entry is not None and tp is not None and str(interval) == "15":
        conf = ote_fvg_confluence(detect_fvgs(candles[:-1], keep=60), fib,
                                  "BULLISH" if tp > entry else "BEARISH", atr_val)
        if conf["overlap_zone"]:
            z_lo, z_hi = conf["overlap_zone"]
            ax.fill_between([0, right - 1], z_lo, z_hi, color="#ffffff", alpha=0.16, linewidth=0)
            ax.text(2, z_hi, "OTE ∩ FVG", color="white", fontsize=7, va="bottom")
    if atr_val and entry is not None and sl is not None:
        d = abs(entry - sl) / atr_val
        ax.set_title(f"{symbol} {interval}m | SL = {d:.2f} x ATR(14) 15m (piso 1.2x)", color="white", fontsize=9)

    # Liquidez: EQH / EQL no barridos
    for side, label, col in (("equal_highs", "EQH", "#ff8a65"), ("equal_lows", "EQL", "#81c784")):
        for lv in liq[side]:
            ax.axhline(lv["level"], color=col, linestyle="-.", linewidth=0.9)
            ax.text(n // 2, lv["level"], f"{label} x{lv['touches']}", color=col,
                    fontsize=7, va="bottom")
            ys.append(lv["level"])

    # Entrada / SL / TP
    def hline(price, label, color):
        ys.append(price)
        ax.axhline(price, color=color, linewidth=1.4)
        ax.text(right - 1, price, f" {label} {price:g}", color=color, fontsize=8,
                fontweight="bold", ha="right", va="bottom")

    if entry is not None:
        hline(entry, "ENTRADA", BLUE)
        if sl is not None:
            ax.fill_between([n - 6, right - 1], entry, sl, color=RED, alpha=0.18, linewidth=0)
        if tp is not None:
            ax.fill_between([n - 6, right - 1], entry, tp, color=GREEN, alpha=0.18, linewidth=0)
    if sl is not None:
        hline(sl, "SL", RED)
    if tp is not None:
        hline(tp, "TP", GREEN)

    pad = (max(ys) - min(ys)) * 0.05
    ax.set_ylim(min(ys) - pad, max(ys) + pad)

    out = out or os.path.join(PROJECT_ROOT, "charts", f"chart_{interval}m.png")
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    fig.savefig(out, dpi=110, bbox_inches="tight")
    return os.path.abspath(out)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("symbol")
    p.add_argument("--interval", default="15")
    p.add_argument("--limit", type=int, default=80)
    p.add_argument("--out")
    p.add_argument("--entry", type=float)
    p.add_argument("--sl", type=float)
    p.add_argument("--tp", type=float)
    a = p.parse_args()
    try:
        print(build_chart(a.symbol.upper(), a.interval, a.limit, a.out, a.entry, a.sl, a.tp))
    except Exception as exc:
        sys.exit(f"Error: {exc}")
