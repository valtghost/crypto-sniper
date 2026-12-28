"""Inteligencia de mercado AUTOMÁTICA con fuentes públicas sin clave (solo lectura).

- Calendario macro: feed semanal de Forex Factory (impacto High, USD) + eventos manuales de macro_events.json.
- Noticias: anuncios públicos de Bybit (listados/delistados) y RSS de CoinDesk, Cointelegraph, Decrypt y The Block.
- Open interest AGREGADO: Bybit + Binance + OKX + Gate (endpoints públicos de futuros USDT).

Cada función devuelve `ok` / `sources_ok` para que el motor sepa si el dato quedó verificado. Cachés en .intel_cache.json.
Solo se envían a terceros símbolos de tokens y peticiones GET estándar; nunca datos del usuario.
"""
import json
import os
import re
import sys
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

import requests

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import config as cfg  # noqa: E402

UA = {"User-Agent": "crypto-sniper-research"}
CACHE_PATH = os.path.join(cfg.PROJECT_ROOT, ".intel_cache.json")
FF_URLS = ["https://nfs.faireconomy.media/ff_calendar_thisweek.json",
           "https://nfs.faireconomy.media/ff_calendar_nextweek.json"]
RSS = {"CoinDesk": "https://www.coindesk.com/arc/outboundfeeds/rss/",
       "Cointelegraph": "https://cointelegraph.com/rss",
       "Decrypt": "https://decrypt.co/feed",
       "The Block": "https://www.theblock.co/rss.xml"}

# Palabras que BLOQUEAN (noticia adversa específica del activo) y que solo avisan.
ADVERSE = ["delist", "scam", "fraud", "ponzi", "frozen", "freeze", "withdrawals paused", "attack", "vulnerab", "outage", "sec sues", "subpoena", "wells notice", "hack", "exploit", "drained", "stolen", "rug pull", "rugpull", "lawsuit", "sues ", "sued", "charges",
           "halt", "suspend", "depeg", "insolven", "bankrupt", "emergency", "investigation", "breach"]
WARN = ["unlock", "vesting", "airdrop", "migration", "token swap", "maintenance", "upgrade", "listing", "burn"]


def _cache_get(key, ttl_s):
    try:
        with open(CACHE_PATH, encoding="utf-8") as fh:
            c = json.load(fh).get(key)
        if c and time.time() - c["t"] < ttl_s:
            return c["v"]
    except (OSError, ValueError, KeyError):
        pass
    return None


def _cache_put(key, value):
    try:
        try:
            with open(CACHE_PATH, encoding="utf-8") as fh:
                data = json.load(fh)
        except (OSError, ValueError):
            data = {}
        data[key] = {"t": time.time(), "v": value}
        with open(CACHE_PATH, "w", encoding="utf-8") as fh:
            json.dump(data, fh)
    except OSError:
        pass


def _f(v, d=0.0):
    try:
        return float(v)
    except (TypeError, ValueError):
        return d


# ------------------------------------------------------------------ calendario macro
def fetch_macro_calendar(now=None):
    """Eventos macro de alto impacto (USD) automáticos + manuales. ok=True si el feed respondió (dato verificado)."""
    now = now or datetime.now(timezone.utc)
    events, ok = _cache_get("macro", 1200), True
    if events is None:
        events, ok = [], False
        for url in FF_URLS:
            try:
                r = requests.get(url, headers=UA, timeout=10)
                if r.status_code != 200:
                    continue
                for e in r.json():
                    if e.get("impact") == "High" and e.get("country") == "USD":
                        t = datetime.fromisoformat(e["date"]).astimezone(timezone.utc)
                        events.append({"time_utc": t.strftime("%Y-%m-%dT%H:%M:%SZ"), "name": e["title"], "impact": "high",
                                       "source": "ForexFactory"})
                ok = ok or url == FF_URLS[0]  # el feed de esta semana es el que da validez
            except (requests.RequestException, ValueError, KeyError):
                continue
        if ok:
            _cache_put("macro", events)
        else:  # feed caído: usa la última descarga buena (hasta 7 días) y marca la antigüedad
            stale = _cache_get("macro", 7 * 86400)
            if stale:
                events = stale
    # Eventos manuales (macro_events.json), por si el usuario quiere añadir algo
    manual = []
    try:
        with open(cfg.MACRO_EVENTS_PATH, encoding="utf-8") as fh:
            for e in json.load(fh).get("events", []):
                manual.append({**e, "source": "manual"})
    except (OSError, ValueError, AttributeError):
        pass
    allev = []
    for e in events + manual:
        try:
            t = datetime.fromisoformat(str(e["time_utc"]).replace("Z", "+00:00"))
            if t.tzinfo is None:
                t = t.replace(tzinfo=timezone.utc)
            if str(e.get("impact", "high")).lower() == "low":
                continue
            allev.append({**e, "_t": t})
        except (KeyError, ValueError):
            continue
    allev.sort(key=lambda e: e["_t"])
    upcoming = [e for e in allev if timedelta(0) <= e["_t"] - now <= timedelta(days=3)]
    in_window = [e for e in upcoming if e["_t"] - now <= timedelta(minutes=cfg.CALENDAR_WINDOW_MIN)]
    lima = timezone(timedelta(hours=cfg.TZ_FALLBACK_UTC_OFFSET))
    fmt = lambda e: {"name": e["name"], "time_utc": e["_t"].strftime("%Y-%m-%d %H:%M UTC"),
                     "time_lima": e["_t"].astimezone(lima).strftime("%a %H:%M Lima"),
                     "minutes": int((e["_t"] - now).total_seconds() // 60), "source": e.get("source")}
    return {"ok": ok, "stale": (not ok) and bool(events), "source": "ForexFactory" if ok else None, "in_window": [fmt(e) for e in in_window],
            "upcoming": [fmt(e) for e in upcoming[:8]]}


# ------------------------------------------------------------------ noticias
def _rss_items(name, url):
    r = requests.get(url, headers=UA, timeout=10)
    r.raise_for_status()
    out = []
    for it in ET.fromstring(r.content).iter("item"):
        try:
            t = parsedate_to_datetime(it.findtext("pubDate")).astimezone(timezone.utc)
        except (TypeError, ValueError):
            continue
        out.append({"source": name, "title": (it.findtext("title") or "").strip(), "link": it.findtext("link"), "ts": t.timestamp()})
    return out


def _all_news():
    cached = _cache_get("news", 600)
    if cached is not None:
        return cached
    items, ok_src = [], []
    for name, url in RSS.items():
        try:
            items += _rss_items(name, url)
            ok_src.append(name)
        except (requests.RequestException, ET.ParseError):
            continue
    for typ in ("delistings", "new_crypto", "latest_bybit_news"):
        try:
            lst = requests.get("https://api.bybit.com/v5/announcements/index",
                               params={"locale": "en-US", "type": typ, "limit": 30}, headers=UA, timeout=10).json()["result"]["list"]
            for a in lst:
                items.append({"source": f"Bybit/{typ}", "title": f"{a['title']} {a.get('description', '')}".strip(),
                              "link": a.get("url"), "ts": a["dateTimestamp"] / 1000})
            ok_src.append(f"Bybit/{typ}")
        except (requests.RequestException, KeyError, ValueError):
            continue
    val = {"items": items, "sources_ok": ok_src}
    if ok_src:
        _cache_put("news", val)
    return val


def _google_news(base, project_name):
    """Búsqueda por activo en Google News RSS (gratis, sin clave). Complementa los feeds generales."""
    q = f'"{project_name}" OR "${base}"' if project_name and len(project_name) >= 4 else f'"${base}"'
    r = requests.get("https://news.google.com/rss/search", params={"q": f"{q} crypto when:2d", "hl": "en-US", "gl": "US", "ceid": "US:en"},
                     headers=UA, timeout=10)
    r.raise_for_status()
    out = []
    for it in ET.fromstring(r.content).iter("item"):
        try:
            t = parsedate_to_datetime(it.findtext("pubDate")).astimezone(timezone.utc)
        except (TypeError, ValueError):
            continue
        out.append({"source": "GoogleNews", "title": (it.findtext("title") or "").strip(), "link": it.findtext("link"), "ts": t.timestamp()})
    return out


def fetch_news(base, project_name=None, hours=24):
    """Titulares del activo (símbolo $TICKER / TICKER en mayúsculas / nombre del proyecto) en las últimas `hours` horas.

    adverse = titulares con palabras de riesgo (delist, hack, exploit, demanda, suspensión...): bloquean (G9).
    Los delistados de Bybit que nombran el par cuentan 14 días. ok=False si ninguna fuente respondió.
    """
    data = _all_news()
    data = {"items": list(data["items"]), "sources_ok": list(data["sources_ok"])}
    try:
        data["items"] += _google_news(base, project_name)
        data["sources_ok"].append("GoogleNews(activo)")
    except (requests.RequestException, ET.ParseError):
        pass
    now = time.time()
    pats = [re.compile(rf"\${re.escape(base)}\b", re.I)]
    if len(base) >= 4:
        pats.append(re.compile(rf"\b{re.escape(base)}\b"))              # TICKER en mayúsculas (sensible a mayúsculas)
        pats.append(re.compile(rf"\b{re.escape(base)}USDT\b"))
    if project_name and len(project_name) >= 4:
        pats.append(re.compile(rf"\b{re.escape(project_name)}\b", re.I))
    sym_pat = re.compile(rf"\b{re.escape(base)}USDT\b")
    mine = []
    for it in data["items"]:
        age_h = (now - it["ts"]) / 3600
        is_delist = it["source"] == "Bybit/delistings" and (sym_pat.search(it["title"]) or re.search(rf"\b{re.escape(base)}\b", it["title"]))
        if (age_h <= hours and any(p.search(it["title"]) for p in pats)) or (is_delist and age_h <= 24 * 14):
            low = it["title"].lower()
            kind = "adverse" if any(k in low for k in ADVERSE) else "warn" if any(k in low for k in WARN) else "info"
            mine.append({**it, "age_h": round(age_h, 1), "kind": kind})
    mine.sort(key=lambda x: x["ts"], reverse=True)
    market = sorted([i for i in data["items"] if i["source"] in RSS and now - i["ts"] <= 6 * 3600], key=lambda x: x["ts"], reverse=True)[:5]
    return {"ok": bool(data["sources_ok"]), "sources_ok": data["sources_ok"], "asset_items": mine[:8],
            "adverse": [m for m in mine if m["kind"] == "adverse"], "warnings": [m for m in mine if m["kind"] == "warn"],
            "market_headlines": [{"source": m["source"], "title": m["title"][:140], "age_h": round((now - m["ts"]) / 3600, 1)} for m in market]}


# ------------------------------------------------------------------ desbloqueos de tokens (DefiLlama, gratis)
LLAMA = "https://defillama-datasets.llama.fi"


def _norm(x):
    return re.sub(r"[^a-z0-9]", "", (x or "").lower())


def _events(d):
    return (d.get("metadata") or {}).get("unlockEvents") or d.get("unlockEvents") or []


def _unlock_source(base, project_name):
    """(protocolo, [{timestamp, amount}]) de DefiLlama, o None si el token no está cubierto."""
    idx = _cache_get("llama_index", 86400)
    if idx is None:
        raw = requests.get(f"{LLAMA}/emissionsBreakdown", headers=UA, timeout=30).json()
        idx = {k: v.get("name") for k, v in raw.items()}
        _cache_put("llama_index", idx)
    names = {_norm(project_name), _norm(base)} - {""}
    strip = lambda x: re.sub(r"(foundation|protocol|network|labs|dao|token)$", "", _norm(x))
    slug = next((k for k, n in idx.items() if _norm(n) in names or _norm(k) in names), None) or             next((k for k, n in idx.items() if strip(n) in names or strip(k) in names), None)
    cands = []
    for c in (re.sub(r"[^a-z0-9]+", "-", (project_name or "").lower()).strip("-"), base.lower(), slug):
        if c and c not in cands:
            cands.append(c)
    d = None
    for c in cands:  # el slug directo ("arbitrum") suele traer los eventos; el del índice ("arbitrum-foundation") a veces no
        r = requests.get(f"{LLAMA}/emissions/{c}", headers=UA, timeout=30)
        if r.status_code != 200 or not r.headers.get("content-type", "").startswith("application/json"):
            continue
        dd = r.json()
        if dd.get("documentedData"):
            if d is None or _events(dd):
                d = dd
            if _events(dd):
                break
    if d is None:
        return None
    return d.get("name"), [{"timestamp": e["timestamp"], "amount": sum(c["amount"] for c in e.get("cliffAllocations", [])
                                                                      if c.get("category") != "noncirculating")} for e in _events(d)]


def fetch_unlocks(base, project_name, price, market_cap, days=7):
    """Próximos desbloqueos (cliff) del token según el dataset público de emisiones de DefiLlama.

    Devuelve covered=False si el token no está en el dataset (no se puede afirmar nada: se informa, no se bloquea).
    pct_circ = tokens del cliff / suministro circulante (market cap / precio). Excluye tesorerías ('noncirculating').
    """
    out = {"covered": False, "events": [], "max_pct_circ": 0.0, "next_hours": None}
    try:
        found = _unlock_source(base, project_name)
        if not found:
            return out
        out["covered"], out["protocol"] = True, found[0]
        supply = market_cap / price if market_cap and price else None
        now = time.time()
        for ev in found[1]:
            dt, amt = ev["timestamp"] - now, ev["amount"]
            if not 0 <= dt <= days * 86400 or amt <= 0:
                continue
            pct = amt / supply if supply else None
            out["events"].append({"hours": round(dt / 3600, 1), "tokens": round(amt), "pct_circ": round(pct, 4) if pct is not None else None,
                                  "usd": round(amt * price) if price else None})
        out["events"].sort(key=lambda e: e["hours"])
        pcts = [e["pct_circ"] for e in out["events"] if e["pct_circ"] is not None]
        out["max_pct_circ"] = max(pcts) if pcts else 0.0
        out["next_hours"] = out["events"][0]["hours"] if out["events"] else None
    except Exception as e:  # noqa: BLE001
        out["error"] = str(e)[:80]
    return out


# ------------------------------------------------------------------ open interest agregado
def _try(fn):
    try:
        return fn()
    except Exception:
        return None


def _hyperliquid():
    """OI en USD por activo de Hyperliquid (una sola llamada; caché 5 min)."""
    c = _cache_get("hl", 300)
    if c is not None:
        return c
    out = {}
    try:
        meta, ctxs = requests.post("https://api.hyperliquid.xyz/info", json={"type": "metaAndAssetCtxs"}, headers=UA, timeout=15).json()
        for u, x in zip(meta["universe"], ctxs):
            if not u.get("isDelisted"):
                out[u["name"]] = _f(x.get("openInterest")) * _f(x.get("markPx"))
    except Exception:
        return {}
    _cache_put("hl", out)
    return out


def alias_symbol(symbol, price):
    """Bybit llama SKYAI1USDT a lo que otros llaman SKYAIUSDT. Solo se cambia si Binance confirma ese nombre al mismo precio (±5 %)."""
    m = re.match(r"^(.*[A-Z])\d+USDT$", symbol)
    if not m or not price:
        return symbol
    alt = m.group(1) + "USDT"
    j = _try(lambda: requests.get("https://fapi.binance.com/fapi/v1/premiumIndex", params={"symbol": alt}, headers=UA, timeout=10).json())
    mark = _f(j.get("markPrice")) if isinstance(j, dict) else 0
    return alt if mark and abs(mark / price - 1) <= 0.05 else symbol


def aggregate_open_interest(symbol, price, bybit_oi_usd=None):
    """OI en USD sumando Bybit, Binance, OKX, Gate, Bitget y Hyperliquid. Devuelve por exchange y total; exchanges sin el par se omiten."""
    symbol = alias_symbol(symbol, price)
    m = re.match(r"^(\d+)?(.+?)USDT$", symbol)
    mult, base = (int(m.group(1)) if m.group(1) else 1), (m.group(2) if m else symbol)
    per = {}
    if bybit_oi_usd is not None:
        per["Bybit"] = float(bybit_oi_usd)
    j = _try(lambda: requests.get("https://fapi.binance.com/fapi/v1/openInterest", params={"symbol": symbol}, headers=UA, timeout=10).json())
    if j and "openInterest" in j:
        per["Binance"] = _f(j["openInterest"]) * price
    j = _try(lambda: requests.get("https://www.okx.com/api/v5/public/open-interest",
                                  params={"instType": "SWAP", "instId": f"{base}-USDT-SWAP"}, headers=UA, timeout=10).json())
    if j and j.get("data"):
        per["OKX"] = _f(j["data"][0].get("oiUsd"))
    j = _try(lambda: requests.get(f"https://api.gateio.ws/api/v4/futures/usdt/contracts/{base}_USDT", headers=UA, timeout=10).json())
    if j and "position_size" in j:
        per["Gate"] = _f(j["position_size"]) * _f(j.get("quanto_multiplier"), 1) * _f(j.get("mark_price"), price)
    j = _try(lambda: requests.get("https://api.bitget.com/api/v2/mix/market/open-interest",
                                  params={"symbol": symbol, "productType": "USDT-FUTURES"}, headers=UA, timeout=10).json())
    try:
        per["Bitget"] = _f(j["data"]["openInterestList"][0]["size"]) * price
    except (TypeError, KeyError, IndexError):
        pass
    hl = _hyperliquid().get(("k" if mult == 1000 else "") + base)
    if hl:
        per["Hyperliquid"] = hl
    per = {k: round(v) for k, v in per.items() if v and v > 0}
    return {"per_exchange_usd": per, "total_usd": sum(per.values()) or None, "exchanges": sorted(per)}


def maybe_recalibrate():
    """Si calibration.json tiene más de CALIBRATION_MAX_AGE_DAYS días (o no existe), lanza calibrate_oi.py en segundo plano.
    Devuelve el estado para mostrarlo en el informe. La nueva calibración se usa desde el siguiente escaneo."""
    import subprocess
    try:
        age = (datetime.now(timezone.utc) - datetime.strptime(cfg.CALIBRATION_DATE, "%Y-%m-%d").replace(tzinfo=timezone.utc)).days
    except (TypeError, ValueError):
        age = None
    if age is not None and age <= cfg.CALIBRATION_MAX_AGE_DAYS:
        return {"age_days": age, "refreshing": False}
    lock = os.path.join(cfg.PROJECT_ROOT, ".calibrating")
    if os.path.exists(lock) and time.time() - os.path.getmtime(lock) < 1800:
        return {"age_days": age, "refreshing": True}
    try:
        open(lock, "w").close()
        subprocess.Popen([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "calibrate_oi.py")],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return {"age_days": age, "refreshing": True}
    except OSError:
        return {"age_days": age, "refreshing": False}


def gather(symbol, price, project_name=None, now=None, market_cap=None):
    """Calendario + noticias del activo en un solo paso."""
    m = re.match(r"^(\d+)?(.+?)USDT$", symbol)
    base = m.group(2) if m else symbol
    return {"calendar": fetch_macro_calendar(now), "news": fetch_news(base, project_name),
            "unlocks": fetch_unlocks(base, project_name, price, market_cap), "calibration": maybe_recalibrate()}


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    sym = sys.argv[1] if len(sys.argv) > 1 else "EDENUSDT"
    out = gather(sym, 0, sys.argv[2] if len(sys.argv) > 2 else None)
    print(json.dumps(out, indent=2, ensure_ascii=False, default=str))
