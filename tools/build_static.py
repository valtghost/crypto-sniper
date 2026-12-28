"""Genera dist/: la web estática (GitHub Pages, Vercel o Cloudflare Pages) con una copia del motor Python.

    python tools/build_static.py [--proxy https://tu-proxy.workers.dev]
"""
import argparse
import json
import pathlib
import shutil

ROOT = pathlib.Path(__file__).resolve().parent.parent
WEB, SCRIPTS, DIST = ROOT / "web", ROOT / ".claude" / "skills" / "crypto-sniper" / "scripts", ROOT / "dist"
PAGES = ("index.html", "style.css", "app.js", "source.js", "humanize.js", "look.js", "motion.js", "dialogs.js", "cursor.js", "sounds.js", "settings.js",
         "layout.js", "hud.js", "alarm.js", "riesgo.js", "practice.js", "discipline.js", "eggs.js", "scenarios.json", "config.js", "engine-worker.js")
ENGINE = ("config", "scanner_bybit", "market_intel", "risk_calculator", "simulate_trade", "sniper_engine", "trade_journal", "chart_generator")

ap = argparse.ArgumentParser()
ap.add_argument("--proxy", default="", help="URL del proxy desplegado (se escribe en dist/config.js)")
args = ap.parse_args()

shutil.rmtree(DIST, ignore_errors=True)
(DIST / "py").mkdir(parents=True)
for name in PAGES:
    shutil.copy(WEB / name, DIST / name)
for name in ENGINE:
    shutil.copy(SCRIPTS / f"{name}.py", DIST / "py" / f"{name}.py")
for src in (WEB / "engine_api.py", WEB / "browser_boot.py", ROOT / "calibration.json", ROOT / "macro_events.json"):
    shutil.copy(src, DIST / "py" / src.name)
if args.proxy:
    (DIST / "config.js").write_text(f"self.SNIPER_CONFIG = {{ proxyUrl: {json.dumps(args.proxy.rstrip('/'))} }};\n", encoding="utf-8")
print(f"Listo: {DIST} ({sum(1 for p in DIST.rglob('*') if p.is_file())} archivos)")
