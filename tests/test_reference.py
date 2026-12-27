"""SL/TP teórico y «¿qué pasaría si…?» (web/engine_api.py): nunca se firman, nunca se registran y nunca tocan la bitácora."""
import os
import sys
import tempfile
import unittest
from unittest import mock

os.environ.setdefault("TRADE_JOURNAL_PATH", os.path.join(tempfile.mkdtemp(), "journal.csv"))
os.environ.setdefault("SNIPER_SECRET", "prueba")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [os.path.join(ROOT, "web"), os.path.join(ROOT, ".claude", "skills", "crypto-sniper", "scripts")]
import config as cfg  # noqa: E402
import engine_api as api  # noqa: E402
import trade_journal as tj  # noqa: E402

assert tj.JOURNAL_PATH.startswith(tempfile.gettempdir())


def analysis(trend="BULLISH", price=100.0, atr=1.0):
    up = trend != "BEARISH"
    return {"trend_4h": trend, "current_price": price, "atr_15m": atr,
            "fibonacci_15m_40candles": {"swing_high": 104.0, "swing_low": 94.0, "last_impulse": "BULLISH (x)" if up else "BEARISH (x)"}}


def result(trend="BULLISH", plan=None, **extra):
    return {"symbol": "TESTUSDT", "budget_usdt": 200, "analysis": analysis(trend), "plan": plan or {"available": False, "reason": "sin FVG"}, "risk": None,
            "simulation": None, "score": 45, "gates": [], "validated": False, "scan_hash": None, "scan_timestamp": None, "session_status": "OFF_HOURS", **extra}


class Reference(unittest.TestCase):
    def setUp(self):
        api.SCANS.clear()
        tj._write([])
        with open(tj.JOURNAL_PATH, "rb") as fh:
            self.journal = fh.read()

    def tearDown(self):
        with open(tj.JOURNAL_PATH, "rb") as fh:
            self.assertEqual(fh.read(), self.journal)   # ninguna prueba escribe la bitácora

    def scan(self, res):
        with mock.patch.object(api.se, "evaluate", return_value=res), mock.patch.object(api.sb, "get_klines", return_value=[]):
            return api.scan(200, "TESTUSDT")

    def test_niveles_segun_la_tendencia(self):
        for trend, side in (("BULLISH", 1), ("BEARISH", -1)):
            x = api.reference(analysis(trend), 200)
            self.assertEqual(x["direction"], "LONG" if side > 0 else "SHORT")
            self.assertAlmostEqual(x["sl"], 100 - side * cfg.ATR_SL_FLOOR)
            self.assertAlmostEqual(x["tp"], 100 + side * cfg.ATR_SL_FLOOR * cfg.MIN_RR)
            self.assertEqual((x["rr"], x["loss_usdt"], x["gain_usdt"]), (2.5, 10.0, 25.0))

    def test_sin_tendencia_no_hay_direccion(self):
        for trend in ("RANGE", None, "OTRA"):
            x = api.reference(analysis(trend), 200)
            self.assertEqual((x["available"], x["direction"]), (False, None))
            self.assertFalse({"entry", "sl", "tp"} & set(x))
            self.assertIn("tendencia", x["reason"])
        self.assertFalse(api.reference({**analysis(), "atr_15m": None}, 200)["available"])

    def test_no_cambia_el_resultado_ni_se_firma_ni_se_registra(self):
        before = result()
        r = self.scan(dict(before))
        self.assertTrue(r["reference"]["available"])
        for k, v in before.items():
            self.assertEqual(r[k], v, k)
        self.assertFalse({"scan_hash", "scan_timestamp", "validated", "sniper_approved", "score"} & set(r["reference"]))
        self.assertIsNone(r["scan_hash"])
        self.assertIn("error", api.register(r["scan_id"]))

    def test_con_plan_del_motor_no_hay_referencia(self):
        plan = {"available": True, "entry": 97.0, "sl": 95.0, "tp": 103.0}
        self.assertNotIn("reference", self.scan(result(plan=plan, risk={"direction": "LONG"})))
        self.assertIn("reference", self.scan(result(plan=plan, risk={"rejection_reason": "x"})))

    def test_que_pasaria_si(self):
        plan = {"available": True, "entry": 97.0, "sl": 95.0, "tp": 103.0}
        r = self.scan(result(plan=plan, risk={"direction": "LONG"}))
        copy = repr(api.SCANS[r["scan_id"]])
        x = api.what_if(r["scan_id"], 400)
        self.assertEqual((x["entry"], x["rr"], x["loss_usdt"], x["gain_usdt"], x["hypothetical"]), (97.0, 3.0, 20.0, 60.0, True))
        deep = api.what_if(r["scan_id"], 200, "0.9")   # 95: el SL baja con la entrada hasta el piso ATR
        self.assertAlmostEqual(deep["sl"], 95 - cfg.ATR_SL_FLOOR)
        self.assertGreater(deep["rr"], x["rr"])
        self.assertFalse(api.what_if(r["scan_id"], 200, 0.35)["meets_min_rr"])
        self.assertFalse({"scan_hash", "validated", "score"} & set(x))
        self.assertEqual(repr(api.SCANS[r["scan_id"]]), copy)
        self.assertIn("error", api.register(r["scan_id"]))

    def test_que_pasaria_si_rechaza_lo_que_no_se_puede_calcular(self):
        flat = self.scan(result("RANGE"))["scan_id"]
        ok = self.scan(result("BEARISH"))["scan_id"]
        self.assertEqual(api.what_if(ok, 200)["direction"], "SHORT")
        for args in ((flat, 200), ("nada", 200), (ok, 0.5), (ok, 200, 2), (ok, 200, "x")):
            with self.assertRaises(ValueError):
                api.what_if(*args)


if __name__ == "__main__":
    unittest.main()
