"""Regla de borrado de la bitácora (web/engine_api.py). Usa una bitácora temporal, nunca la real.

    python -m unittest discover -s tests
"""
import os
import sys
import tempfile
import unittest
from datetime import timedelta

TMP = tempfile.mkdtemp()
os.environ["TRADE_JOURNAL_PATH"] = os.path.join(TMP, "journal.csv")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [os.path.join(ROOT, "web"), os.path.join(ROOT, ".claude", "skills", "crypto-sniper", "scripts")]
import engine_api as api  # noqa: E402
import trade_journal as tj  # noqa: E402

assert tj.JOURNAL_PATH.startswith(TMP)


def row(i, status, result, hours, symbol=None):
    r = {k: "" for k in tj.FIELDS}
    r.update(id=str(i), date=tj._fmt(tj._now() - timedelta(hours=hours)), symbol=symbol or f"T{i}AUSDT", direction="LONG", entry="100", sl="98",
             tp="106", risk_usdt="5", position_usdt="250", status=status, result=result)
    return r


class DeleteRule(unittest.TestCase):
    def setUp(self):
        self.rows = [row(1, "CLOSED", "CANCELLED", 30), row(2, "CLOSED", "EXPIRED", 25), row(3, "CLOSED", "INVALIDATED", 48),
                     row(4, "CLOSED", "WIN", 99), row(5, "CLOSED", "LOSS", 99), row(6, "CLOSED", "BE", 99), row(7, "OPEN", "", 99),
                     row(8, "PENDING", "", 99), row(9, "CLOSED", "CANCELLED", 23.9), row(10, "CLOSED", "EXPIRED", -5)]
        tj._write(self.rows)

    def ids(self):
        return [int(r["id"]) for r in tj._read()]

    def test_borra_solo_lo_permitido(self):
        for i in range(1, 11):
            res = api.trade("delete", i)
            self.assertEqual("deleted" in res, i in (1, 2, 3), i)
        self.assertEqual(self.ids(), [4, 5, 6, 7, 8, 9, 10])

    def test_fecha_ilegible_no_se_borra(self):
        self.rows[0]["date"] = "ayer"
        tj._write(self.rows)
        self.assertIn("error", api.trade("delete", 1))

    def test_deshacer_devuelve_la_misma_fila(self):
        before = sorted(tj._read(), key=lambda r: r["date"])
        gone = api.trade("delete", 2)["trade"]
        self.assertTrue(api.restore_trade({**gone, "deletable": True, "otro": "x"})["restored"])
        self.assertEqual(tj._read(), before)
        self.assertIn("error", api.restore_trade(gone))   # ya está

    def test_deshacer_no_cuela_otras_filas(self):
        for r in (row(20, "CLOSED", "WIN", 99), row(21, "CLOSED", "LOSS", 99), row(22, "OPEN", "", 99), row(23, "PENDING", "", 99),
                  row(24, "CLOSED", "CANCELLED", 1)):
            self.assertIn("error", api.restore_trade(r))
        for bad in (None, [], {}, {**row(25, "CLOSED", "CANCELLED", 99), "symbol": "../x"}):
            with self.assertRaises(ValueError):
                api.restore_trade(bad)
        self.assertEqual(len(tj._read()), 10)

    def test_id_ocupado_recibe_otro(self):
        gone = api.trade("delete", 3)["trade"]
        self.assertEqual(int(api.restore_trade({**gone, "id": "4"})["trade"]["id"]), 11)

    def test_las_protecciones_no_cambian(self):
        rows = [row(1, "CLOSED", "LOSS", 3), row(2, "CLOSED", "LOSS", 2), row(3, "CLOSED", "CANCELLED", 1), row(4, "CLOSED", "CANCELLED", 40)]
        for r in rows[:2]:
            r.update(closed_date=tj._fmt(tj._now()), pnl_usdt="-15")
        tj._write(rows)
        before = {b["code"] for b in api.protections(200)["blocks"]}
        for i in range(1, 5):
            api.trade("delete", i)
        self.assertEqual({b["code"] for b in api.protections(200)["blocks"]}, before)
        self.assertEqual(before, {"COOLDOWN", "LIMIT"})


if __name__ == "__main__":
    unittest.main()
