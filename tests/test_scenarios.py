"""Escenarios de práctica (web/scenarios.json): velas sintéticas y veredictos del motor real, recalculados aquí. Sin red ni bitácora real.

    python -m unittest discover -s tests            # comprueba que lo guardado es lo que dice el motor
    python tests/test_scenarios.py --write          # vuelve a generar el archivo
"""
import json
import os
import random
import sys
import tempfile
import unittest
from datetime import datetime
from unittest import mock

os.environ.setdefault("TRADE_JOURNAL_PATH", os.path.join(tempfile.mkdtemp(), "journal.csv"))
os.environ.setdefault("SNIPER_SECRET", "prueba")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [os.path.join(ROOT, "web"), os.path.join(ROOT, ".claude", "skills", "crypto-sniper", "scripts")]
import market_intel as mi  # noqa: E402
import scanner_bybit as sb  # noqa: E402
import simulate_trade as st  # noqa: E402
import sniper_engine as se  # noqa: E402
import trade_journal as tj  # noqa: E402

assert tj.JOURNAL_PATH.startswith(tempfile.gettempdir())
PATH = os.path.join(ROOT, "web", "scenarios.json")
BUDGET, SHOWN, AFTER, SYMBOL = 200, 200, 60, "PRACTICAUSDT"
KEYS = ("open", "high", "low", "close", "vol")

# id, título, lo que se busca, hora de Lima, noticia adversa, lección
CASES = [
    ("pullback", "Retroceso ordenado", "TP", (2026, 12, 8, 9, 0), None,
     "Todo estaba alineado antes de disparar: tendencia, zona, horario y noticias. Eso es lo que se repite, no el resultado."),
    ("range", "Mercado sin rumbo", "RANGE", (2026, 12, 9, 10, 0), None,
     "Sin tendencia 4H no hay lado bueno. Esperar también es una decisión."),
    ("hours", "Gráfico bonito a mala hora", "TP", (2026, 12, 10, 15, 0), None,
     "Mismo tipo de gráfico, pero fuera de la ventana de Lima. Aunque llegara al objetivo, no cumplía las reglas."),
    ("stopped", "Buen tiro, mal resultado", "SL", (2026, 12, 11, 8, 30), None,
     "El plan cumplía los 10 filtros y aun así tocó el stop. Por eso se arriesga poco: ninguna entrada está garantizada."),
    ("news", "La noticia que lo cambia todo", "SL", (2026, 12, 14, 9, 30), "Exploit drains funds from protocol (titular ficticio)",
     "El gráfico parecía perfecto, pero había una noticia adversa. El filtro G9 existe para esto."),
]


def candle(rng, o, move, noise, vol, thin=1.0):
    c = o * (1 + move)
    hi, lo = max(o, c) * (1 + abs(rng.gauss(0, noise)) * thin), min(o, c) * (1 - abs(rng.gauss(0, noise)) * thin)
    return [round(x, 4) for x in (o, hi, lo, c)] + [round(vol)]


def build(seed, trend):
    """200 velas de 15m: ruido, impulso con hueco y retroceso (o ruido puro si no hay tendencia), y 60 más para después de decidir."""
    rng, out, price = random.Random(seed), [], 40 + seed % 60
    start, s = price, 0.0022
    def push(move, noise=s, vol=1000, thin=1.0):
        nonlocal price
        out.append(candle(rng, price, move, noise * 0.6, vol * rng.uniform(0.7, 1.3), thin))
        price = out[-1][3]
    if trend == "RANGE":
        for _ in range(SHOWN):
            push(rng.gauss(0, s) - (price / start - 1) * 0.03)
    else:
        for _ in range(172):
            push(rng.gauss(0.00025, s))
        for i in range(13):   # impulso; en medio, un tirón que deja el hueco
            push(rng.uniform(0.007, 0.010) if i in (3, 4, 5) else rng.gauss(0.0018, s * 0.6), vol=1500, thin=0.25 if 2 <= i <= 6 else 1)
        while len(out) < SHOWN:
            push(rng.gauss(-0.0012, s * 0.7), vol=1500)
    for _ in range(AFTER):
        push(rng.gauss(0, s * 1.25))
    # 4H: historia previa + las mismas velas de 15m agrupadas de 16 en 16
    h4, p = [], start
    for _ in range(68):
        prev = p / (1 + (rng.gauss(0, 0.012) - (p / start - 1) * 0.1 if trend == "RANGE" else rng.gauss(0.004, 0.009)))
        h4.append([round(prev, 4), round(max(prev, p) * (1 + abs(rng.gauss(0, 0.003))), 4), round(min(prev, p) * (1 - abs(rng.gauss(0, 0.003))), 4), round(p, 4), 16000])
        p = prev
    h4.reverse()
    shown = out[:SHOWN]
    for i in range(0, SHOWN, 16):
        g = shown[i:i + 16]
        h4.append([g[0][0], max(c[1] for c in g), min(c[2] for c in g), g[-1][3], sum(c[4] for c in g)])
    return shown, out[SHOWN:], h4


def evaluate(shown, h4, lima, news):
    """El motor de verdad; solo se sustituye de dónde salen los datos y qué hora es."""
    end = datetime(*lima, tzinfo=se._tz())
    now = int(end.timestamp() * 1000)
    def rows(cs, step):
        return [{"ts": now - (len(cs) - 1 - i) * step, **dict(zip(KEYS, c))} for i, c in enumerate(cs)]
    klines = {"15": rows(shown, 900_000), "240": rows(h4, 14_400_000)}
    price, session = shown[-1][3], se.classify_session(end)
    adverse = [{"source": "Ficticio", "age_h": 1, "title": news}] if news else []
    intel = {"calendar": {"ok": True, "source": "sintético", "in_window": [], "upcoming": []}, "calibration": {},
             "news": {"ok": True, "sources_ok": ["sintético"], "asset_items": adverse, "adverse": adverse, "warnings": [], "market_headlines": []},
             "unlocks": {"covered": True, "events": [], "max_pct_circ": 0.0, "next_hours": None}}
    patches = {(sb, "get_klines"): lambda symbol, tf="15", limit=60: klines[tf][-limit:],
               (st, "get_klines"): None, (sb, "get_top_volatile_pairs"): lambda limit=5: [],
               (sb, "get_ticker"): lambda s: {"symbol": s, "lastPrice": price, "fundingRate_pct": 0.005, "openInterestValue": 2e7, "turnover24h": 1e8},
               (sb, "get_open_interest"): lambda s: [], (sb, "get_funding_history"): lambda s: [], (sb, "get_spot_turnover"): lambda s: 5e7,
               (sb, "get_market_data"): lambda s, p: {"id": "practica", "name": "Práctica", "market_cap_usd": 2e9, "volume_24h_usd": 1e8},
               (mi, "aggregate_open_interest"): lambda *a: {"total_usd": 4e7, "exchanges": ["Bybit"], "failed": []},
               (mi, "gather"): lambda *a, **k: intel, (tj, "active_symbols"): lambda: set(), (tj, "free_margin"): lambda b: float(b),
               (tj, "cooldown_status"): lambda b=None: {"blocked": False}, (se, "classify_session"): lambda now=None: session}
    with mock.patch.multiple(st, get_klines=patches[(sb, "get_klines")]):
        ctx = [mock.patch.object(mod, name, fn) for (mod, name), fn in patches.items() if fn]
        for c in ctx:
            c.start()
        try:
            return se.evaluate(SYMBOL, BUDGET)
        finally:
            for c in ctx:
                c.stop()


def engine_part(r):
    plan, risk, ok = r["plan"], r["risk"] or {}, r["plan"].get("available") and (r["risk"] or {}).get("direction")
    return {"score": r["score"], "validated": r["validated"], "verdict": r["verdict"], "trend": r["analysis"]["trend_4h"],
            "failed": [[g["id"], g["detail"]] for g in r["gates"] if g["status"] == "FAIL"],
            "plan": {"direction": risk["direction"], "entry": plan["entry"], "sl": risk["sl_used"], "tp": plan["tp"], "rr": risk["rr_value"],
                     "loss_usdt": risk["max_loss_usdt"], "gain_usdt": risk["potential_profit_usdt"], "expiry": risk["expiry_candles_15m"]} if ok else None,
            "reason": None if ok else plan.get("reason")}


def outcome(plan, after):
    """Qué pasó después: en qué vela se llenó la orden (dentro de su vigencia) y qué se tocó primero, con la regla del simulador."""
    if not plan:
        return None
    long = plan["direction"] == "LONG"
    fill = next((i for i, c in enumerate(after[:plan["expiry"]]) if (c[2] <= plan["entry"] if long else c[1] >= plan["entry"])), None)
    if fill is None:
        return {"filled": None, "result": "NONE", "at": None}
    res, n = st._outcome(long, plan["entry"], plan["sl"], plan["tp"], [(c[1], c[2]) for c in after[fill:]])
    return {"filled": fill, "result": res, "at": fill + n - 1}


def generate():
    out, seed = [], 0
    for sid, title, want, lima, news, lesson in CASES:
        while True:
            seed += 1
            shown, after, h4 = build(seed, "RANGE" if want == "RANGE" else "UP")
            # filtro barato antes del motor completo
            if (sb.classify_trend_4h([dict(zip(KEYS, c)) for c in h4[:-1]])["trend"] == "RANGE") != (want == "RANGE"):
                continue
            r = evaluate(shown, h4, lima, news)
            e = engine_part(r)
            o = outcome(e["plan"], after)
            fails = [g for g, _ in e["failed"]]
            expected = {"hours": ["G7"], "news": ["G9"]}.get(sid, [])
            if want == "RANGE" or (fails == expected and e["score"] >= 80 and e["plan"] and o["result"] == want and o["at"] - o["filled"] > 8):
                break
        out.append({"id": sid, "title": title, "lima": list(lima), "news": news, "candles": shown, "after": after, "h4": h4, "engine": e, "outcome": o, "lesson": lesson})
        print(sid, "semilla", seed, e["score"], e["verdict"], fails, o)
    return {"note": "Velas sintéticas, no son de ningún mercado. Los veredictos los calculó el motor real con tests/test_scenarios.py --write.",
            "budget_usdt": BUDGET, "scenarios": out}


class Scenarios(unittest.TestCase):
    def test_los_veredictos_son_los_del_motor(self):
        with open(PATH, encoding="utf-8") as fh:
            data = json.load(fh)
        self.assertIn("sintéticas", data["note"])
        self.assertEqual([s["id"] for s in data["scenarios"]], [c[0] for c in CASES])
        for s in data["scenarios"]:
            with self.subTest(s["id"]):
                self.assertEqual((len(s["candles"]), len(s["after"])), (SHOWN, AFTER))
                e = json.loads(json.dumps(engine_part(evaluate(s["candles"], s["h4"], s["lima"], s["news"]))))
                self.assertEqual(e, s["engine"])
                self.assertEqual(outcome(e["plan"], s["after"]), s["outcome"])
                self.assertNotIn("scan_hash", json.dumps(s))   # nada firmado: no se puede registrar


if __name__ == "__main__":
    if "--write" in sys.argv:
        with open(PATH, "w", encoding="utf-8", newline="\n") as fh:
            json.dump(generate(), fh, ensure_ascii=False, separators=(",", ":"))
    else:
        unittest.main()
