"""Calculadora de riesgo: tamaño de posición y apalancamiento para arriesgar como máximo el 5%."""
import argparse
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from config import (ATR_SL_FLOOR, EXPIRY_CANDLES_DEFAULT, EXPIRY_CANDLES_GOLDEN,  # noqa: E402
                    GOLDEN_RR, MAX_ENTRY_ATR_MULT, MAX_ENTRY_DISTANCE_PCT, MAX_RISK_PCT, MIN_RR)

MAX_MARGIN_FRACTION = 0.5  # usar como máximo 50% del presupuesto como margen


def calculate_sniper_risk(budget, entry, sl, tp, max_risk_pct=MAX_RISK_PCT, max_leverage=20, atr=None, price=None):
    """Si se da `atr` (ATR 14 en 15m), el SL tiene un piso de ATR_SL_FLOOR x ATR: si la estructura
    deja el SL más cerca, se ALEJA hasta el piso (nunca se acorta) y el R:R se recalcula."""
    if budget <= 0 or entry <= 0 or sl <= 0 or tp <= 0:
        return {"error": "Todos los valores deben ser positivos."}
    if sl == entry:
        return {"error": "El Stop Loss no puede ser igual al precio de entrada."}

    direction = "LONG" if tp > entry else "SHORT"
    if direction == "LONG" and not sl < entry:
        return {"error": "En LONG el Stop Loss debe estar por debajo de la entrada."}
    if direction == "SHORT" and not sl > entry:
        return {"error": "En SHORT el Stop Loss debe estar por encima de la entrada."}

    # Alcanzabilidad de la orden Limit respecto al precio actual (si se da `price`).
    entry_dist_pct = entry_dist_atr = None
    entry_too_far = False
    if price:
        entry_dist_pct = abs(entry - price) / price
        entry_too_far = entry_dist_pct > MAX_ENTRY_DISTANCE_PCT
        if atr:
            entry_dist_atr = abs(entry - price) / atr
            entry_too_far = entry_too_far or entry_dist_atr > MAX_ENTRY_ATR_MULT

    sl_original, sl_adjusted = sl, False
    if atr:
        floor = ATR_SL_FLOOR * atr
        if abs(entry - sl) < floor:
            sl = entry - floor if direction == "LONG" else entry + floor
            sl_adjusted = True
            if sl <= 0:
                return {"error": "El piso ATR deja el Stop Loss en precio no positivo."}

    risk_amount = budget * max_risk_pct / 100.0
    sl_dist = abs(entry - sl) / entry
    tp_dist = abs(tp - entry) / entry
    rr = round(tp_dist / sl_dist, 2)

    # Posición para que tocar el SL pierda exactamente el riesgo permitido.
    position = risk_amount / sl_dist
    # Apalancamiento mínimo para que el margen no supere el 50% del presupuesto.
    leverage = max(1, math.ceil(position / (budget * MAX_MARGIN_FRACTION)))
    capped = leverage > max_leverage
    leverage = min(leverage, max_leverage)
    margin = position / leverage
    # Si ni con 20x cabe, se reduce la posición (el riesgo real baja).
    if margin > budget * MAX_MARGIN_FRACTION:
        position = budget * MAX_MARGIN_FRACTION * leverage
        margin = position / leverage
    real_risk = position * sl_dist

    # Liquidación aproximada ~ 100/lev % (sin fees ni maintenance margin): debe estar lejos del SL.
    liq_dist_pct = 100.0 / leverage
    liq_safe = liq_dist_pct > sl_dist * 100 * 1.5

    reasons = []
    if rr < MIN_RR:
        reasons.append(f"R:R 1:{rr} menor al mínimo 1:{MIN_RR}.")
    if not liq_safe:
        reasons.append("La liquidación queda demasiado cerca del Stop Loss.")
    approved = not reasons

    return {
        "direction": direction,
        "sniper_approved": approved,
        "rejection_reason": " ".join(reasons) or None,
        "budget_usdt": budget,
        "max_loss_usdt": round(real_risk, 2),
        "risk_pct_of_budget": round(real_risk / budget * 100, 2),
        "potential_profit_usdt": round(real_risk * rr, 2),
        "risk_reward_ratio": f"1:{rr}",
        "rr_value": rr,
        "sl_used": round(sl, 8),
        "sl_original": sl_original,
        "sl_adjusted_for_atr": sl_adjusted,
        "atr_15m": atr,
        "entry_too_far": entry_too_far,
        "entry_distance_pct": round(entry_dist_pct * 100, 2) if entry_dist_pct is not None else None,
        "entry_distance_atr": round(entry_dist_atr, 2) if entry_dist_atr is not None else None,
        "plan_label": "PLAN CONDICIONAL (ESPERAR ACERCAMIENTO)" if entry_too_far else None,
        "golden_opportunity": rr >= GOLDEN_RR,
        "expiry_candles_15m": EXPIRY_CANDLES_GOLDEN if rr >= GOLDEN_RR else EXPIRY_CANDLES_DEFAULT,
        "sl_distance_pct": round(sl_dist * 100, 2),
        "recommended_leverage": f"{leverage}x",
        "position_reduced_by_leverage_cap": bool(capped or real_risk < risk_amount - 0.005),
        "position_size_usdt": round(position, 2),
        "margin_used_usdt": round(margin, 2),
        "approx_liquidation_distance_pct": round(liq_dist_pct, 2),
        "note": "Estimación sin fees, funding ni maintenance margin; verifica en Bybit.",
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--budget", type=float, required=True)
    parser.add_argument("--entry", type=float, required=True)
    parser.add_argument("--sl", type=float, required=True)
    parser.add_argument("--tp", type=float, required=True)
    parser.add_argument("--atr", type=float, default=None, help="ATR(14) 15m: activa el piso 1.2xATR del SL")
    parser.add_argument("--price", type=float, default=None, help="Precio actual: marca si la entrada Limit queda inalcanzable")
    a = parser.parse_args()
    print(json.dumps(calculate_sniper_risk(a.budget, a.entry, a.sl, a.tp, atr=a.atr, price=a.price), indent=2))
