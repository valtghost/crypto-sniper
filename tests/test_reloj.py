"""Modos del reloj de Lima: exigencia fuera de ventana, modo libre sin firma, tamaño reducido y métricas separadas. Sin red."""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_scenarios import BUDGET, PATH, SYMBOL, evaluate  # noqa: E402
import engine_api as api  # noqa: E402
import sniper_engine as se  # noqa: E402
import trade_journal as tj  # noqa: E402

with open(PATH, encoding="utf-8") as fh:
    DATA = {s["id"]: s for s in json.load(fh)["scenarios"]}


def run(sid, clock, full_size=False):
    """El escenario sintético, con el modo de reloj pedido."""
    s, real = DATA[sid], se.evaluate
    se.evaluate = lambda symbol, budget: real(symbol, budget, clock=clock, full_size=full_size)
    try:
        return evaluate(s["candles"], s["h4"], s["lima"], s["news"])
    finally:
        se.evaluate = real


def g7(r):
    return next(g for g in r["gates"] if g["id"] == "G7")["status"]


class Clock(unittest.TestCase):
    def test_estricto_fuera_de_ventana_no_valida(self):
        r = run("hours", "strict")
        self.assertEqual((r["validated"], g7(r), r["session_tag"], r["min_score"]), (False, "FAIL", "OFF_WINDOW", 80))

    def test_en_ventana_suma_bonus(self):
        a, b = run("pullback", "strict"), run("pullback", "weighted")
        self.assertEqual(b["score"], min(100, a["score"] + 5))
        self.assertEqual((b["session_tag"], b["min_score"], b["size_factor"], b["validated"]), ("LIMA_OPEN", 80, 1, True))

    def test_fuera_de_ventana_exige_90_y_reduce_tamano(self):
        r = run("hours", "weighted")
        self.assertEqual((r["min_score"], r["size_factor"], r["practice"]), (90, 0.5, True))
        self.assertEqual(r["validated"], r["score"] >= 90)
        self.assertEqual(g7(r), "PASS" if r["score"] >= 90 else "FAIL")
        full = run("hours", "weighted", full_size=True)
        self.assertEqual((full["size_factor"], full["practice"]), (1, False))
        self.assertAlmostEqual(r["risk"]["max_loss_usdt"], full["risk"]["max_loss_usdt"] / 2, places=1)

    def test_libre_nunca_firma(self):
        for sid in ("pullback", "hours"):
            r = run(sid, "free")
            self.assertEqual((r["validated"], r["scan_hash"], r["verdict"]), (False, None, "SOLO REFERENCIA (MODO LIBRE)"))

    def test_registro_fuera_de_ventana(self):
        r = run("hours", "weighted")
        args = (SYMBOL, BUDGET, r["plan"]["entry"], r["risk"]["sl_used"], r["plan"]["tp"])
        kw = dict(atr=r["analysis"]["atr_15m"], score=r["score"], scan_hash=r["scan_hash"], scan_ts=r["scan_timestamp"])
        self.assertIn("error", tj.add_signal(*args, **{**kw, "score": 85}, session_status="OFF_WINDOW"))
        self.assertIn("error", tj.add_signal(*args, **kw, session_status="OFF_HOURS"))
        if r["validated"]:
            done = tj.add_signal(*args, **kw, session_status=r["session_status"], size_factor=r["size_factor"])
            self.assertTrue(done.get("logged"), done)
            self.assertAlmostEqual(float(done["signal"]["risk_usdt"]), r["risk"]["max_loss_usdt"], places=1)
            os.remove(tj.JOURNAL_PATH)

    def test_metricas_por_sesion(self):
        row = lambda s, res, rm: {"status": "CLOSED", "result": res, "session": s, "r_multiple": rm, "pnl_usdt": rm * 10}
        out = api.session_stats([row("OPTIMAL_SESSION", "WIN", 2.5), row("SECONDARY_SESSION", "LOSS", -1), row("OFF_WINDOW", "LOSS", -1), row("", "WIN", 3)])
        self.assertEqual((out["LIMA_OPEN"]["closed"], out["LIMA_OPEN"]["winrate_pct"], out["LIMA_OPEN"]["expectancy_r"]), (2, 50.0, 0.75))
        self.assertEqual((out["OFF_WINDOW"]["closed"], out["OFF_WINDOW"]["winrate_pct"]), (1, 0.0))


if __name__ == "__main__":
    unittest.main()
