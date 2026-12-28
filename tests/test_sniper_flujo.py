"""RIESGO_FLUJO, decimales de Fibonacci y nombres con número final. Sin red."""
import os
import sys
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [os.path.join(ROOT, "web"), os.path.join(ROOT, ".claude", "skills", "crypto-sniper", "scripts")]
import engine_api as api  # noqa: E402
import market_intel as mi  # noqa: E402
import scanner_bybit as sb  # noqa: E402


def candles(n=120):
    return [{"ts": i, "open": 100.0, "high": 100.5, "low": 99.5, "close": 100.0, "vol": 1000.0} for i in range(n)]


class Flow(unittest.TestCase):
    A = {"atr_15m": 1.0, "funding_current_pct": 0.005, "open_interest_1h": [{"oi": 100}, {"oi": 100}]}

    def test_calma(self):
        r = api.flow_risk(self.A, candles())
        self.assertEqual((r["level"], r["signals"], r["alert"]), ("CALMA", [], False))

    def test_peligro_con_pico_estirado_y_mecha(self):
        c = candles()
        c[-2] = {"ts": 1, "open": 105.0, "high": 112.0, "low": 104.5, "close": 106.0, "vol": 6000.0}
        r = api.flow_risk({**self.A, "funding_current_pct": 0.08}, c)
        self.assertEqual({s["code"] for s in r["signals"]}, {"VOLUMEN", "SOBREEXTENSION", "FUNDING", "ABSORCION"})
        self.assertEqual((r["level"], r["side"], r["alert"]), ("PELIGRO", "abajo", True))

    def test_divergencia_precio_sube_oi_cae(self):
        c = candles()
        for i, x in enumerate(c[-22:]):
            x.update(open=100 + i * 0.2, close=100 + i * 0.2, high=100.5 + i * 0.2, low=99.5 + i * 0.2)
        r = api.flow_risk({**self.A, "open_interest_1h": [{"oi": 100}, {"oi": 90}]}, c)
        self.assertIn("DIVERGENCIA", [s["code"] for s in r["signals"]])
        self.assertTrue(r["alert"])


class Engine(unittest.TestCase):
    def test_alias_solo_si_el_precio_coincide(self):
        class R:
            def json(self):
                return {"markPrice": "0.081"}

        with mock.patch.object(mi.requests, "get", lambda *a, **k: R()):
            self.assertEqual(mi.alias_symbol("SKYAI1USDT", 0.0806), "SKYAIUSDT")
            self.assertEqual(mi.alias_symbol("SKYAI1USDT", 0.5), "SKYAI1USDT")
            self.assertEqual(mi.alias_symbol("HOMEUSDT", 0.081), "HOMEUSDT")

    def test_fibonacci_de_moneda_barata_no_se_redondea(self):
        c = [{"ts": 0, "high": 0.00000120, "low": 0.00000100}, {"ts": 1, "high": 0.00000200, "low": 0.00000150}]
        z = sb.calc_fibonacci(c, direction="LONG")["ote_zone"]
        self.assertAlmostEqual(z[0], 0.000002 - 0.000001 * 0.786, places=10)
        self.assertLess(z[0], z[1])

    def test_nombre_con_numero_final(self):
        asked = []

        class R:
            def __init__(self, v):
                self.v = v

            def json(self):
                return self.v

        def get(url, params=None, **_):
            if url.endswith("/search"):
                asked.append(params["query"])
                return R({"coins": [{"id": "skyai", "symbol": "SKYAI"}] if params["query"] == "SKYAI" else []})
            return R([{"id": "skyai", "name": "SkyAI", "current_price": 0.05, "market_cap": 5e7, "total_volume": 1e6}])

        with mock.patch.object(sb.requests, "get", get):
            self.assertEqual(sb.get_market_data("SKYAI1USDT", 0.05)["id"], "skyai")
        self.assertEqual(asked, ["SKYAI1", "SKYAI"])


if __name__ == "__main__":
    unittest.main()
