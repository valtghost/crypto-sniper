"""Escáner de mercado Bybit v5 (API pública, sin API key, solo lectura)."""
import json
import os
import sys

import requests

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import config as cfg  # noqa: E402

BASE_URL = "https://api.bybit.com/v5/market"
MIN_TURNOVER_24H = 50_000_000  # USDT


def _get(path, params):
    resp = requests.get(f"{BASE_URL}/{path}", params=params, timeout=10)
    resp.raise_for_status()
    data = resp.json()
    if data.get("retCode") != 0:
        raise RuntimeError(f"Bybit error: {data.get('retMsg')}")
    return data.get("result", {})


def _f(value, default=0.0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def get_non_crypto_symbols():
    """Perpetuos de Bybit que NO son cripto (acciones/TradFi: symbolType != ''). Se excluyen del universo cripto."""
    out, cursor = set(), None
    try:
        for _ in range(5):
            params = {"category": "linear", "limit": 1000}
            if cursor:
                params["cursor"] = cursor
            res = _get("instruments-info", params)
            out |= {i["symbol"] for i in res.get("list", []) if i.get("symbolType")}
            cursor = res.get("nextPageCursor")
            if not cursor:
                break
    except Exception:
        pass
    return out


def get_top_volatile_pairs(limit=5):
    tickers = _get("tickers", {"category": "linear"}).get("list", [])
    skip = get_non_crypto_symbols()
    pairs = [
        t for t in tickers
        if t["symbol"].endswith("USDT") and t["symbol"] not in skip and _f(t.get("turnover24h")) > MIN_TURNOVER_24H
    ]
    pairs.sort(key=lambda x: abs(_f(x.get("price24hPcnt"))), reverse=True)
    return [
        {
            "symbol": p["symbol"],
            "lastPrice": _f(p["lastPrice"]),
            "change24h_pct": round(_f(p["price24hPcnt"]) * 100, 2),
            "volume24h_usdt": round(_f(p["turnover24h"])),
            "fundingRate_pct": round(_f(p.get("fundingRate")) * 100, 4),
            "openInterestValue": round(_f(p.get("openInterestValue"))),
            "range24h_pct": round((_f(p.get("highPrice24h")) - _f(p.get("lowPrice24h"))) / _f(p["lastPrice"]) * 100, 2) if _f(p["lastPrice"]) else 0.0,
        }
        for p in pairs[:limit]
    ]


def get_ticker(symbol):
    lst = _get("tickers", {"category": "linear", "symbol": symbol}).get("list", [])
    if not lst:
        raise RuntimeError(f"Ticker no encontrado: {symbol}")
    t = lst[0]
    return {
        "symbol": symbol,
        "lastPrice": _f(t.get("lastPrice")),
        "fundingRate_pct": round(_f(t.get("fundingRate")) * 100, 4),
        "openInterestValue": round(_f(t.get("openInterestValue"))),
        "turnover24h": _f(t.get("turnover24h")),
    }


def get_klines(symbol, interval="15", limit=60):
    raw = _get("kline", {"category": "linear", "symbol": symbol,
                         "interval": interval, "limit": limit}).get("list", [])
    # Bybit devuelve de la más reciente a la más antigua: se invierte.
    return [
        {"ts": int(c[0]), "open": _f(c[1]), "high": _f(c[2]),
         "low": _f(c[3]), "close": _f(c[4]), "vol": _f(c[5])}
        for c in reversed(raw)
    ]


def detect_fvgs(candles, keep=4):
    """FVG de 3 velas. Marca si ya fue mitigado por velas posteriores."""
    fvgs = []
    for i in range(2, len(candles)):
        c1, c3 = candles[i - 2], candles[i]
        if c3["low"] > c1["high"]:
            fvgs.append({"type": "BULLISH_FVG", "bottom": c1["high"],
                         "top": c3["low"], "index": i})
        elif c3["high"] < c1["low"]:
            fvgs.append({"type": "BEARISH_FVG", "top": c1["low"],
                         "bottom": c3["high"], "index": i})
    for g in fvgs:
        later = candles[g["index"] + 1:]
        if g["type"] == "BULLISH_FVG":
            g["mitigated"] = any(c["low"] <= g["bottom"] for c in later)
        else:
            g["mitigated"] = any(c["high"] >= g["top"] for c in later)
        g["candles_ago"] = len(candles) - 1 - g["index"]
    unmitigated = [g for g in fvgs if not g["mitigated"]]
    return unmitigated[-keep:]


def calc_fibonacci(candles, window=40, direction=None):
    """Fibonacci del impulso en la ventana. Con `direction` ("LONG"/"SHORT") ancla el impulso A FAVOR de la tendencia:
    LONG = máximo de la ventana y el mínimo ANTERIOR a ese máximo (inicio del impulso); SHORT = espejo.
    Sin dirección: usa el extremo más reciente (comportamiento anterior).
    """
    seg = candles[-window:]
    hi_c = max(seg, key=lambda c: c["high"])
    lo_c = min(seg, key=lambda c: c["low"])
    if direction == "LONG":
        before = [c for c in seg if c["ts"] < hi_c["ts"]]
        if before:
            lo_c = min(before, key=lambda c: c["low"])
    elif direction == "SHORT":
        before = [c for c in seg if c["ts"] < lo_c["ts"]]
        if before:
            hi_c = max(before, key=lambda c: c["high"])
    hi, lo = hi_c["high"], lo_c["low"]
    diff = hi - lo
    # Si el mínimo es posterior al máximo el impulso fue bajista (retroceso hacia arriba).
    bearish_leg = lo_c["ts"] > hi_c["ts"]
    digits = 6 if hi >= 1 else 10   # 6 decimales borran el precio de las monedas baratas
    if bearish_leg:
        levels = {k: round(lo + diff * r, digits) for k, r in
                  (("0.5", 0.5), ("0.618", 0.618), ("0.786", 0.786))}
    else:
        levels = {k: round(hi - diff * r, digits) for k, r in
                  (("0.5", 0.5), ("0.618", 0.618), ("0.786", 0.786))}
    return {
        "swing_high": hi,
        "swing_low": lo,
        "last_impulse": "BEARISH (retroceso hacia arriba, buscar SHORT)" if bearish_leg
        else "BULLISH (retroceso hacia abajo, buscar LONG)",
        "retracement_levels": levels,
        "ote_zone": sorted([levels["0.618"], levels["0.786"]]),
    }


# ------------------------------------------------- Indicadores deterministas

def ema(values, period):
    """EMA clásica (semilla = SMA de las primeras `period`). None si no hay datos suficientes."""
    if len(values) < period:
        return None
    k = 2.0 / (period + 1)
    e = sum(values[:period]) / period
    for v in values[period:]:
        e = v * k + e * (1 - k)
    return e


def atr(candles, period=None):
    """ATR de Wilder sobre velas cerradas. None si hay menos de period+1 velas."""
    period = period or cfg.ATR_PERIOD
    if len(candles) < period + 1:
        return None
    trs = []
    for i in range(1, len(candles)):
        h, l, pc = candles[i]["high"], candles[i]["low"], candles[i - 1]["close"]
        trs.append(max(h - l, abs(h - pc), abs(l - pc)))
    a = sum(trs[:period]) / period
    for tr in trs[period:]:
        a = (a * (period - 1) + tr) / period
    return a


def classify_trend_4h(c4h_closed):
    """BULLISH / BEARISH / RANGE. Única definición de tendencia del sistema.

    BULLISH: EMA20 > EMA50, cierre > EMA50 y (estructura HH+HL de pivotes, o cierre rompiendo el máximo de las 20 velas previas).
    BEARISH: espejo. Cualquier otro caso (o datos insuficientes) = RANGE.
    """
    closes = [c["close"] for c in c4h_closed]
    e20, e50 = ema(closes, 20), ema(closes, 50)
    detail = {"ema20": e20, "ema50": e50, "candles_used": len(closes)}
    if e20 is None or e50 is None or len(closes) < 25:
        return {"trend": "RANGE", "reason": "velas 4H insuficientes para EMA50", **detail}
    ph = _swing_points(c4h_closed, "high", 2)
    pl = _swing_points(c4h_closed, "low", 2)
    hh = len(ph) >= 2 and ph[-1][1] > ph[-2][1]
    hl = len(pl) >= 2 and pl[-1][1] > pl[-2][1]
    lh = len(ph) >= 2 and ph[-1][1] < ph[-2][1]
    ll = len(pl) >= 2 and pl[-1][1] < pl[-2][1]
    prior = c4h_closed[-21:-1]
    break_up = closes[-1] > max(c["high"] for c in prior)
    break_dn = closes[-1] < min(c["low"] for c in prior)
    detail.update({"HH": hh, "HL": hl, "LH": lh, "LL": ll, "break_up_20": break_up, "break_down_20": break_dn})
    if e20 > e50 and closes[-1] > e50 and ((hh and hl) or break_up):
        return {"trend": "BULLISH", "reason": "EMA20>EMA50, cierre>EMA50 y estructura/ruptura alcista", **detail}
    if e20 < e50 and closes[-1] < e50 and ((lh and ll) or break_dn):
        return {"trend": "BEARISH", "reason": "EMA20<EMA50, cierre<EMA50 y estructura/ruptura bajista", **detail}
    return {"trend": "RANGE", "reason": "EMAs/estructura sin alineación clara", **detail}


def ote_fvg_confluence(fvgs, fib, trend, atr15):
    """Verifica solapamiento real (rangos) entre un FVG sin mitigar a favor de la tendencia y la OTE 0.618-0.786.

    confluence=True solo con solapamiento. adjacent=True si no solapa pero el hueco es <= ADJACENT_MAX_GAP_ATR x ATR.
    """
    out = {"confluence": False, "adjacent": False, "direction": None, "fvg": None,
           "overlap_zone": None, "gap": None, "closest_fvg": None, "reason": None}
    if trend not in ("BULLISH", "BEARISH"):
        out["reason"] = "tendencia 4H en RANGE"
        return out
    long = trend == "BULLISH"
    out["direction"] = "LONG" if long else "SHORT"
    if not fib["last_impulse"].startswith("BULLISH" if long else "BEARISH"):
        out["reason"] = "el impulso 15m de Fibonacci es contrario a la tendencia 4H"
        return out
    want = "BULLISH_FVG" if long else "BEARISH_FVG"
    cands = [g for g in fvgs if g["type"] == want]
    if not cands:
        out["reason"] = f"sin {want} sin mitigar en 15m"
        return out
    lo_o, hi_o = fib["ote_zone"]
    best_ov, best_gap = None, None
    for g in cands:
        ov_lo, ov_hi = max(g["bottom"], lo_o), min(g["top"], hi_o)
        if ov_lo <= ov_hi:
            if best_ov is None or (ov_hi - ov_lo) > (best_ov[1] - best_ov[0]):
                best_ov = (ov_lo, ov_hi, g)
        else:
            gap = (lo_o - g["top"]) if g["top"] < lo_o else (g["bottom"] - hi_o)
            if best_gap is None or gap < best_gap[0]:
                best_gap = (gap, g)
    if best_ov:
        out.update({"confluence": True, "fvg": best_ov[2], "overlap_zone": [best_ov[0], best_ov[1]],
                    "closest_fvg": best_ov[2], "reason": "FVG solapa con la OTE"})
        return out
    out["gap"], out["closest_fvg"] = best_gap[0], best_gap[1]
    if atr15 and best_gap[0] <= cfg.ADJACENT_MAX_GAP_ATR * atr15:
        out.update({"adjacent": True, "fvg": best_gap[1],
                    "reason": f"FVG adyacente a la OTE (hueco {best_gap[0]:.6g} <= {cfg.ADJACENT_MAX_GAP_ATR}xATR)"})
    else:
        out["reason"] = "FVG sin solapamiento con la OTE"
    return out


def volume_and_volatility(c15_closed, atr15):
    """RVOL (media 3 velas / media 20 previas) y rango máximo de las últimas N velas en múltiplos de ATR."""
    vols = [c["vol"] for c in c15_closed]
    rvol = None
    if len(vols) >= 23 and sum(vols[-23:-3]) > 0:
        rvol = round((sum(vols[-3:]) / 3) / (sum(vols[-23:-3]) / 20), 2)
    last = c15_closed[-cfg.NEWS_LOOKBACK_CANDLES:]
    max_rng = max((c["high"] - c["low"] for c in last), default=0.0)
    return {"rvol_15m": rvol,
            "max_range_atr_last8": round(max_rng / atr15, 2) if atr15 else None}


def build_plan(direction, price, zone, fvg, fib, c15c, liq15, liq4h, atr15):
    """Plan tentativo determinista (entrada limit, SL estructural con piso ATR, TP estructural)."""
    if not atr15:
        return {"available": False, "reason": "ATR no disponible"}
    long = direction == "LONG"
    buf = cfg.SL_BUFFER_ATR * atr15
    lo, hi = zone
    mid = lo + (hi - lo) * cfg.ENTRY_ZONE_POSITION
    entry = min(mid, price) if long else max(mid, price)

    anchors = []
    if fvg:
        anchors.append(fvg["bottom"] if long else fvg["top"])
    piv = [v for _, v in _swing_points(c15c, "low" if long else "high", 2) if (v < entry if long else v > entry)]
    if piv:
        anchors.append(max(piv) if long else min(piv))      # pivote más cercano por detrás de la entrada
    if not anchors:
        anchors.append(lo if long else hi)
    sl = (min(anchors) - buf) if long else (max(anchors) + buf)
    anchor_txt = "extremo del FVG / swing " + ("low" if long else "high")

    # Fuera de EQL/EQH: el SL no puede quedar pegado por delante de un nivel de liquidez.
    eq_levels = [lv["level"] for liq in (liq15, liq4h)
                 for lv in liq.get("equal_lows" if long else "equal_highs", [])]
    for lvl in sorted(eq_levels, reverse=long):
        if long and lvl < sl and sl - lvl <= cfg.EQ_SL_PROXIMITY_ATR * atr15:
            sl = lvl - buf
        if (not long) and lvl > sl and lvl - sl <= cfg.EQ_SL_PROXIMITY_ATR * atr15:
            sl = lvl + buf

    # Piso ATR: solo aleja el SL, nunca lo acorta.
    atr_adjusted = False
    floor = cfg.ATR_SL_FLOOR * atr15
    if abs(entry - sl) < floor:
        sl = entry - floor if long else entry + floor
        atr_adjusted = True

    # TP estructural: extremo del impulso o primer EQH/EQL no barrido en el camino.
    targets = [fib["swing_high"] if long else fib["swing_low"]]
    for liq in (liq15, liq4h):
        for lv in liq.get("equal_highs" if long else "equal_lows", []):
            targets.append(lv["level"])
    ahead = [t for t in targets if (t > entry if long else t < entry)]
    if not ahead:
        return {"available": False, "reason": "sin objetivo estructural más allá de la entrada"}
    tp = (min(ahead) - buf) if long else (max(ahead) + buf)
    if (long and tp <= entry) or ((not long) and tp >= entry):
        return {"available": False, "reason": "el objetivo estructural queda demasiado cerca de la entrada"}
    # Distancia del precio a la zona OTE/FVG (borde más cercano).
    zone_dist = (lo - price) if price < lo else (price - hi) if price > hi else 0.0
    zone_dist_pct = zone_dist / price
    zone_dist_atr = zone_dist / atr15
    too_far = zone_dist_pct > cfg.MAX_ENTRY_DISTANCE_PCT or zone_dist_atr > cfg.MAX_ENTRY_ATR_MULT
    return {"available": True, "direction": direction, "zone": [round(lo, 8), round(hi, 8)],
            "zone_distance_pct": round(zone_dist_pct * 100, 2), "zone_distance_atr": round(zone_dist_atr, 2),
            "too_far": too_far, "label": "PLAN CONDICIONAL (ESPERAR ACERCAMIENTO)" if too_far else None,
            "entry": round(entry, 8), "sl": round(sl, 8), "tp": round(tp, 8),
            "sl_anchor": anchor_txt, "sl_adjusted_for_atr": atr_adjusted,
            "distance_to_entry_pct": round((entry - price) / price * 100, 2)}


# ---------------------------------------------------------------- Liquidez

def _swing_points(candles, key, k=2):
    """Pivotes: vela cuyo high (o low) es el extremo de ±k velas. Excluye las últimas k velas."""
    pts = []
    fn = max if key == "high" else min
    for i in range(k, len(candles) - k):
        window = [c[key] for c in candles[i - k:i + k + 1]]
        if candles[i][key] == fn(window):
            pts.append((i, candles[i][key]))
    return pts


def find_equal_levels(candles, tol_pct=0.1, k=2, keep=3):
    """Máximos iguales (EQH) y mínimos iguales (EQL) aún NO barridos.

    Dos o más pivotes dentro de tol_pct entre sí forman una zona donde se acumulan stops.
    """
    price = candles[-1]["close"]
    out = {}
    for name, key in (("equal_highs", "high"), ("equal_lows", "low")):
        pts = sorted(_swing_points(candles, key, k), key=lambda p: p[1])
        groups, cur = [], []
        for p in pts:
            if cur and abs(p[1] - cur[0][1]) / cur[0][1] * 100 <= tol_pct:
                cur.append(p)
            else:
                if len(cur) >= 2:
                    groups.append(cur)
                cur = [p]
        if len(cur) >= 2:
            groups.append(cur)

        levels = []
        for g in groups:
            lvl = max(p[1] for p in g) if key == "high" else min(p[1] for p in g)
            last_idx = max(p[0] for p in g)
            later = candles[last_idx + 1:]
            margin = lvl * tol_pct / 100 / 2
            swept = any((c["high"] > lvl + margin) if key == "high" else (c["low"] < lvl - margin)
                        for c in later)
            if swept:
                continue
            levels.append({
                "level": round(lvl, 6),
                "touches": len(g),
                "distance_pct": round((lvl - price) / price * 100, 2),
                "candles_since_last_touch": len(candles) - 1 - last_idx,
            })
        levels.sort(key=lambda x: abs(x["distance_pct"]))
        out[name] = levels[:keep]
    return out


def assess_sweep_risk(price, funding_pct, oi_series, liq_15m, liq_4h):
    """Cruza liquidez (EQH/EQL) con funding y OI para estimar riesgo de barrida/cascada."""
    score, notes = 0, []

    oi_change = None
    if isinstance(oi_series, list) and len(oi_series) >= 2 and oi_series[0]["oi"]:
        oi_change = round((oi_series[-1]["oi"] - oi_series[0]["oi"]) / oi_series[0]["oi"] * 100, 2)
        if oi_change >= 8:
            score += 2
            notes.append(f"OI +{oi_change}% en ~6h: apalancamiento acumulándose rápido.")
        elif oi_change >= 3:
            score += 1
            notes.append(f"OI +{oi_change}% en ~6h: posiciones nuevas entrando.")

    bias = None
    if funding_pct >= 0.05:
        score += 2
        bias = "LONGS_CROWDED"
    elif funding_pct >= 0.03:
        score += 1
        bias = "LONGS_CROWDED"
    elif funding_pct <= -0.05:
        score += 2
        bias = "SHORTS_CROWDED"
    elif funding_pct <= -0.03:
        score += 1
        bias = "SHORTS_CROWDED"
    if bias == "LONGS_CROWDED":
        notes.append(f"Funding {funding_pct}%: longs saturados, riesgo de cascada de liquidaciones hacia abajo.")
    elif bias == "SHORTS_CROWDED":
        notes.append(f"Funding {funding_pct}%: shorts saturados, riesgo de short squeeze hacia arriba.")

    nearest = None
    for tf, liq in (("15m", liq_15m), ("4H", liq_4h)):
        for side, label in (("equal_highs", "EQH"), ("equal_lows", "EQL")):
            for lv in liq.get(side, []):
                cand = {"tf": tf, "type": label, **lv}
                if nearest is None or abs(cand["distance_pct"]) < abs(nearest["distance_pct"]):
                    nearest = cand
    if nearest:
        d = abs(nearest["distance_pct"])
        if d <= 1.0:
            score += 2
            notes.append(f"{nearest['type']} {nearest['tf']} a {d}% del precio: stops retail muy cerca, barrida probable.")
        elif d <= 2.5:
            score += 1
            notes.append(f"{nearest['type']} {nearest['tf']} a {d}% del precio: imán de liquidez cercano.")

    # Funding/OI apuntan al lado vulnerable; si coincide con una EQ cercana, el riesgo es mayor.
    if bias == "LONGS_CROWDED" and nearest and nearest["type"] == "EQL" and abs(nearest["distance_pct"]) <= 2.5:
        score += 1
        notes.append("Longs saturados + EQL cercano: barrida de mínimos antes de cualquier subida.")
    if bias == "SHORTS_CROWDED" and nearest and nearest["type"] == "EQH" and abs(nearest["distance_pct"]) <= 2.5:
        score += 1
        notes.append("Shorts saturados + EQH cercano: barrida de máximos antes de cualquier bajada.")

    level = "HIGH" if score >= 4 else "MEDIUM" if score >= 2 else "LOW"
    return {
        "risk_level": level,
        "score": score,
        "funding_pct": funding_pct,
        "oi_change_6h_pct": oi_change,
        "crowded_side": bias,
        "nearest_liquidity": nearest,
        "notes": notes or ["Sin señales fuertes de barrida inminente."],
        "advice": ("Alto riesgo: no entrar antes de ver barrida y recuperación (sweep + reclaim) del nivel."
                   if level == "HIGH" else
                   "Riesgo medio: SL fuera de las zonas de liquidez y tamaño prudente."
                   if level == "MEDIUM" else
                   "Riesgo bajo de barrida; se aplican las reglas normales."),
    }


# ------------------------------------------------- Apalancamiento especulativo (OI vs market cap)

def get_spot_turnover(symbol):
    """Volumen spot 24h (USDT) en Bybit, o None si el par no existe en spot."""
    try:
        lst = _get("tickers", {"category": "spot", "symbol": symbol}).get("list", [])
        return _f(lst[0].get("turnover24h")) if lst else None
    except Exception:
        return None


def get_market_data(symbol, price):
    """Market cap circulante y volumen 24h desde CoinGecko (API pública). Solo acepta un token cuyo precio coincida
    con el de Bybit (±MARKET_CAP_PRICE_TOLERANCE): evita tokens homónimos y datos viejos. None si no se puede verificar."""
    import re
    m = re.match(r"^(\d+)?(.+?)(USDT|USDC)$", symbol)
    mult, base = (int(m.group(1)) if m.group(1) else 1), (m.group(2) if m else symbol)
    ua = {"User-Agent": "crypto-sniper-research"}
    try:
        # Bybit añade a veces un número al final (SKYAI1): si así no existe, se prueba sin él. El precio confirma que es el mismo.
        for name in dict.fromkeys([base, base.rstrip("0123456789") or base]):
            coins = requests.get(f"{cfg.COINGECKO_BASE}/search", params={"query": name}, headers=ua, timeout=10).json().get("coins", [])
            ids = [c["id"] for c in coins if str(c.get("symbol", "")).upper() == name.upper()][:6]
            if ids:
                break
        if not ids:
            return None
        rows = requests.get(f"{cfg.COINGECKO_BASE}/coins/markets", params={"vs_currency": "usd", "ids": ",".join(ids)},
                            headers=ua, timeout=10).json()
        ref = price / mult
        best = None
        for r in rows:
            p, mc = _f(r.get("current_price")), _f(r.get("market_cap"))
            if p > 0 and mc > 0 and abs(p - ref) / ref <= cfg.MARKET_CAP_PRICE_TOLERANCE:
                if best is None or abs(p - ref) < best[0]:
                    best = (abs(p - ref), r)
        if not best:
            return None
        r = best[1]
        return {"id": r["id"], "name": r.get("name"), "market_cap_usd": _f(r["market_cap"]), "volume_24h_usd": _f(r.get("total_volume")),
                "source": "coingecko"}
    except Exception:
        return None


def assess_leverage_pump(oi_total_usdt, futures_turnover, spot_turnover, market, oi_bybit_usdt=None, exchanges=None):
    """Detecta pumps apalancados: OI AGREGADO (Bybit+Binance+OKX+Gate) / market cap (principal) y futuros/spot (apoyo).

    HIGH/MEDIUM según OI/market cap (umbrales de config / calibration.json); sin market cap se usa futuros/spot;
    UNKNOWN si no hay ninguna ratio verificable.
    """
    mcap = market["market_cap_usd"] if market else None
    oi_mcap = round(oi_total_usdt / mcap, 3) if mcap and oi_total_usdt else None
    bybit_ratio = round(oi_bybit_usdt / mcap, 3) if mcap and oi_bybit_usdt else None
    spot_v, spot_src = (spot_turnover, "spot Bybit") if spot_turnover else (
        (market["volume_24h_usd"], "volumen CoinGecko") if market and market.get("volume_24h_usd") else (None, None))
    fut_spot = round(futures_turnover / spot_v, 2) if spot_v and futures_turnover else None
    if oi_mcap is None and fut_spot is None:
        level, notes = "UNKNOWN", ["Sin market cap ni volumen spot verificables: no se puede descartar un pump apalancado."]
        if oi_total_usdt and futures_turnover:
            notes.append(f"Orientativo: OI {oi_total_usdt / 1e6:.1f} M USDT, {oi_total_usdt / futures_turnover:.2f}x el volumen 24h de futuros.")
    else:
        notes = []
        if oi_mcap is not None:
            # La razón principal es OI/market cap. Futuros/spot es normalmente alto en majors (BTC ~8x): solo sube a MEDIUM.
            level = "HIGH" if oi_mcap >= cfg.OI_MCAP_HIGH else "MEDIUM" if oi_mcap >= cfg.OI_MCAP_WARN else "LOW"
            if level == "LOW" and fut_spot is not None and fut_spot >= cfg.FUT_SPOT_HIGH:
                level = "MEDIUM"
        else:  # sin market cap verificable: único indicador disponible
            level = "HIGH" if fut_spot >= cfg.FUT_SPOT_HIGH else "MEDIUM" if fut_spot >= cfg.FUT_SPOT_WARN else "LOW"
        if oi_mcap is not None:
            notes.append(f"OI agregado ({'+'.join(exchanges or [])}) = {oi_mcap * 100:.1f}% del market cap "
                         f"(aviso {cfg.OI_MCAP_WARN * 100:.0f}%, alto {cfg.OI_MCAP_HIGH * 100:.0f}%; calibración {cfg.CALIBRATION_DATE or 'por defecto'}).")
        if fut_spot is not None:
            notes.append(f"Futuros/spot = {fut_spot}x ({spot_src}; aviso {cfg.FUT_SPOT_WARN}x, alto {cfg.FUT_SPOT_HIGH}x).")
    return {"level": level, "oi_mcap_ratio": oi_mcap, "oi_mcap_bybit_only": bybit_ratio, "futures_spot_ratio": fut_spot,
            "oi_value_usdt": oi_total_usdt, "oi_exchanges": exchanges or [], "market_cap_usd": mcap,
            "market_id": market["id"] if market else None, "market_name": market.get("name") if market else None,
            "notes": notes}


def engine_fibonacci(symbol, direction=None):
    """Fibonacci/OTE exacto del motor (15m cerradas, anclado a la dirección de la tendencia 4H). Lo usan los gráficos."""
    c15 = get_klines(symbol, "15", cfg.CANDLES_15M)[:-1]
    return calc_fibonacci(c15, direction=direction)


# ------------------------------------------------- Candado de integridad del score

def _secret():
    import secrets
    env = os.environ.get("SNIPER_SECRET")
    if env:
        return env.encode()
    if not os.path.exists(cfg.SECRET_PATH):
        with open(cfg.SECRET_PATH, "w", encoding="utf-8") as fh:
            fh.write(secrets.token_hex(32))
    with open(cfg.SECRET_PATH, encoding="utf-8") as fh:
        return fh.read().strip().encode()


def _scan_payload(symbol, entry, sl, tp, score, ts, session=""):
    return f"{symbol.upper()}|{float(entry):.8g}|{float(sl):.8g}|{float(tp):.8g}|{int(round(float(score)))}|{int(ts)}|{session or ''}"


def sign_scan(symbol, entry, sl, tp, score, ts, session=""):
    """Firma HMAC-SHA256 (16 hex) de par, entrada, SL, TP, score, timestamp del escaneo y session_status."""
    import hashlib
    import hmac
    return hmac.new(_secret(), _scan_payload(symbol, entry, sl, tp, score, ts, session).encode(), hashlib.sha256).hexdigest()[:16]


def verify_scan(symbol, entry, sl, tp, score, ts, scan_hash, max_age_min=None, session=""):
    """(ok, mensaje). Valida firma y frescura del escaneo."""
    import hmac
    import time
    if not scan_hash or ts is None:
        return False, "Falta scan_hash/scan_ts: el score solo es válido si lo emitió el motor (sniper_engine)."
    try:
        expected = sign_scan(symbol, entry, sl, tp, score, ts, session)
    except (TypeError, ValueError):
        return False, "Parámetros inválidos para verificar scan_hash."
    if not hmac.compare_digest(expected, str(scan_hash).strip()):
        return False, "scan_hash inválido: par/entrada/SL/TP/score/sesión no coinciden con un escaneo del motor."
    age = (time.time() - int(ts)) / 60
    limit = max_age_min or cfg.SCAN_HASH_MAX_AGE_MIN
    if age > limit:
        return False, f"El escaneo firmado tiene {age:.0f} min (> {limit}). Repite el escaneo."
    return True, "ok"


def get_open_interest(symbol):
    try:
        lst = _get("open-interest", {"category": "linear", "symbol": symbol,
                                      "intervalTime": "1h", "limit": 6}).get("list", [])
        return [{"ts": int(x["timestamp"]), "oi": _f(x["openInterest"])} for x in reversed(lst)]
    except Exception as exc:  # no es crítico
        return {"error": str(exc)}


def get_funding_history(symbol):
    try:
        lst = _get("funding/history", {"category": "linear", "symbol": symbol,
                                        "limit": 6}).get("list", [])
        return [{"ts": int(x["fundingRateTimestamp"]),
                 "rate_pct": round(_f(x["fundingRate"]) * 100, 4)} for x in reversed(lst)]
    except Exception as exc:
        return {"error": str(exc)}


def build_analysis(symbol=None, budget=None):
    """Análisis determinista 4H + 15m sobre velas CERRADAS. Sin símbolo usa el par más volátil NO ocupado.

    Antes de analizar consulta la bitácora: enfriamiento (24 h móviles) y pares PENDING/OPEN excluidos.
    """
    import trade_journal as tj  # import diferido: evita ciclo scanner <-> bitácora

    cd = tj.cooldown_status(budget)
    if cd["blocked"]:
        return {"blocked": True, "code": "COOLDOWN",
                "message": f"ENFRIAMIENTO ACTIVO: {cd['reason']} Tiempo restante: {cd['remaining_text']}.", **cd}
    active = tj.active_symbols()
    if symbol and symbol.upper() in active:
        return {"blocked": True, "code": "ACTIVE_PAIR", "symbol": symbol.upper(),
                "message": "OPERACIÓN ACTIVA O PENDIENTE EN ESTE PAR. ESPERAR CIERRE O CANCELACIÓN."}

    top = get_top_volatile_pairs(limit=10)
    candidates = [t for t in top if t["symbol"] not in active]
    symbol = (symbol or (candidates[0]["symbol"] if candidates else "")).upper()
    if not symbol:
        raise ValueError("No hay pares disponibles (filtro de volumen o todos ocupados en la bitácora).")

    c15 = get_klines(symbol, "15", cfg.CANDLES_15M)
    c4h = get_klines(symbol, "240", cfg.CANDLES_4H)
    if not c15 or not c4h:
        raise ValueError(f"Sin velas para {symbol}. ¿Existe el par en futuros lineales?")
    c15c, c4hc = c15[:-1], c4h[:-1]  # se descarta la vela abierta

    ticker = get_ticker(symbol)
    oi = get_open_interest(symbol)
    liq15 = find_equal_levels(c15, tol_pct=0.10)
    liq4h = find_equal_levels(c4h, tol_pct=0.25)
    price = c15[-1]["close"]

    atr15 = atr(c15c)
    tr = classify_trend_4h(c4hc)
    fib = calc_fibonacci(c15c, direction={"BULLISH": "LONG", "BEARISH": "SHORT"}.get(tr["trend"]))
    fvgs15 = detect_fvgs(c15c, keep=60)
    conf = ote_fvg_confluence(fvgs15, fib, tr["trend"], atr15)
    sweep = assess_sweep_risk(price, ticker["fundingRate_pct"], oi, liq15, liq4h)
    import market_intel as mi
    agg = mi.aggregate_open_interest(symbol, price, ticker["openInterestValue"])
    lev = assess_leverage_pump(agg["total_usd"], ticker["turnover24h"], get_spot_turnover(symbol),
                               get_market_data(symbol, price), ticker["openInterestValue"], agg["exchanges"])
    missing = [x for x in agg.get("failed", []) if x in ("Binance", "Bybit")]
    if missing and lev["level"] in ("LOW", "MEDIUM"):  # OI incompleto: no se puede descartar el pump (falla cerrado)
        lev["level"] = "UNKNOWN"
        lev["notes"].insert(0, f"OI parcial: no respondió {', '.join(missing)}.")

    plan = {"available": False, "reason": conf["reason"] or "sin dirección"}
    if conf["direction"] and conf["closest_fvg"] is not None:
        zone = conf["overlap_zone"] or [conf["closest_fvg"]["bottom"], conf["closest_fvg"]["top"]]
        plan = build_plan(conf["direction"], price, zone, conf["closest_fvg"], fib, c15c, liq15, liq4h, atr15)

    margin_info = {}
    if budget:
        margin_info = {"free_margin_usdt": round(tj.free_margin(budget), 2)}

    return {
        "top_5_volatile_market": top[:5],
        "excluded_active_symbols": sorted(active),
        "analyzed_symbol": symbol,
        "current_price": price,
        "note": "Indicadores sobre velas CERRADAS; el precio actual viene de la vela en curso.",
        "trend_4h": tr["trend"],
        "trend_4h_detail": tr,
        "atr_15m": atr15,
        "unmitigated_fvgs_15m": fvgs15[-4:],
        "unmitigated_fvgs_4h": detect_fvgs(c4hc),
        "fibonacci_15m_40candles": fib,
        "ote_fvg_confluence": conf["confluence"],
        "ote_fvg_detail": conf,
        "liquidity_15m": liq15,
        "liquidity_4h": liq4h,
        "sweep_risk": sweep,
        "leverage_pump": lev,
        "funding_current_pct": ticker["fundingRate_pct"],
        "funding_history": get_funding_history(symbol),
        "open_interest_1h": oi,
        **volume_and_volatility(c15c, atr15),
        "plan": plan,
        **margin_info,
        "last_10_candles_15m": c15[-10:],
        "last_6_candles_4h": c4h[-6:],
    }


if __name__ == "__main__":
    try:
        args = [a for a in sys.argv[1:] if not a.startswith("--")]
        bud = None
        if "--budget" in sys.argv:
            bud = float(sys.argv[sys.argv.index("--budget") + 1])
            args = [a for a in args if a != str(sys.argv[sys.argv.index("--budget") + 1])]
        print(json.dumps(build_analysis(args[0] if args else None, bud), indent=2, ensure_ascii=False))
    except (requests.RequestException, RuntimeError, ValueError) as exc:
        sys.exit(f"Error: {exc}")
