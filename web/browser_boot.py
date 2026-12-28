"""Arranque del motor dentro del navegador (Pyodide): `requests` mínimo sobre XHR y fuentes pesadas vía proxy.
Solo cambia DE DÓNDE vienen los datos; las reglas son las del motor sin modificar."""
import json
import os
import sys
import types
from urllib.parse import urlencode

import js


class RequestException(Exception):
    pass


class Response:
    def __init__(self, status, text, ctype):
        self.status_code, self.text = status, text
        self.headers = {"content-type": ctype}
        self.content = text.encode("utf-8")

    def json(self):
        return json.loads(self.text)

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RequestException(f"HTTP {self.status_code}")


def _request(url, params=None, body=None):
    if params:
        url += ("&" if "?" in url else "?") + urlencode(params)
    try:
        status, text, ctype = json.loads(js.httpSync(url, body))
    except Exception as exc:  # red caída o CORS
        raise RequestException(str(exc)[:120]) from None
    return Response(status, text, ctype)


def _install_requests():
    mod = types.ModuleType("requests")
    mod.RequestException, mod.Response = RequestException, Response
    mod.get = lambda url, params=None, **_: _request(url, params)
    mod.post = lambda url, json=None, **_: _request(url, None, __import__("json").dumps(json))
    sys.modules["requests"] = mod


def install(proxy):
    _install_requests()
    import config as cfg
    import market_intel as mi
    import scanner_bybit as sb

    def api(path, **params):
        r = _request(f"{proxy}{path}", params)
        r.raise_for_status()
        return r.json()

    sb.BASE_URL = f"{proxy}/bybit/v5/market"
    cfg.COINGECKO_BASE = f"{proxy}/coingecko"

    # CoinGecko limita mucho las IP compartidas de Cloudflare: si el proxy vuelve vacío, se pregunta desde este navegador.
    real_get = sys.modules["requests"].get

    def get(url, params=None, **kw):
        res = real_get(url, params)
        if url.startswith(cfg.COINGECKO_BASE) and res.text in ("[]", '{"coins":[]}'):
            try:
                direct = real_get(url.replace(cfg.COINGECKO_BASE, "https://api.coingecko.com/api/v3"), params)
                if direct.status_code == 200:
                    return direct
            except RequestException:
                pass
        return res

    sys.modules["requests"].get = get

    def open_interest(symbol, price, bybit_oi_usd=None):
        name = mi.alias_symbol(symbol, price)
        try:
            res = api("/api/oi", symbol=name, price=price)
        except (RequestException, ValueError):  # sin agregado: solo Bybit y marcado como parcial
            res = {"per_exchange_usd": {}, "failed": ["Binance"]}
        per, failed = dict(res.get("per_exchange_usd") or {}), list(res.get("failed") or [])
        if bybit_oi_usd:   # el de Bybit ya lo tenemos, y con su propio nombre
            per["Bybit"] = round(bybit_oi_usd)
            failed = [x for x in failed if x != "Bybit"]
        if "Binance" in failed:   # Binance bloquea al proxy de Cloudflare, no a este navegador
            try:
                r = sys.modules["requests"].get("https://fapi.binance.com/fapi/v1/openInterest", {"symbol": name})
                j = json.loads(r.text)
                if "openInterest" in j:
                    per["Binance"] = round(float(j["openInterest"]) * price)
                    failed.remove("Binance")
                elif j.get("code") == -1121:   # el par no existe en Binance: no falta nada
                    failed.remove("Binance")
            except (RequestException, ValueError):
                pass
        return {"per_exchange_usd": per, "total_usd": sum(per.values()) or None, "exchanges": sorted(per), "failed": failed}

    calendar = mi.fetch_macro_calendar

    def macro_calendar(now=None):
        try:
            res = api("/api/calendar")
            if res["ok"]:
                mi._cache_put("macro", res["events"])
        except (RequestException, ValueError, KeyError):
            pass
        return calendar(now)  # si el proxy falló, usa la última copia guardada y lo marca NO VERIFICADO

    def fetch_news_items(base, name):
        try:
            return api("/api/news", base=base, name=name or "")
        except (RequestException, ValueError):
            return {"items": [], "sources_ok": []}  # sin fuentes -> G9 falla cerrado

    state = {}

    def all_news():
        return state["news"]

    fetch_news = mi.fetch_news

    def news(base, project_name=None, hours=24):
        state["news"] = fetch_news_items(base, project_name)
        return fetch_news(base, project_name, hours)

    def unlock_source(base, project_name):
        res = api("/api/unlocks", base=base, name=project_name or "")
        return (res.get("protocol"), res["events"]) if res.get("covered") else None

    mi.FF_URLS = []
    mi.aggregate_open_interest = open_interest
    mi.fetch_macro_calendar = macro_calendar
    def google_already_included(base, name):   # el proxy ya añade Google News a las noticias
        raise RequestException("incluido en el proxy")

    mi._all_news, mi._google_news = all_news, google_already_included
    mi.fetch_news = news
    mi._unlock_source = unlock_source
    mi.maybe_recalibrate = lambda: {"age_days": None, "refreshing": False}


def handle(request):
    """Una operación de la web. La bitácora (CSV) viaja como texto: el navegador la guarda en localStorage."""
    import engine_api as api
    import trade_journal as tj

    req = json.loads(request)
    op, args = req["op"], req.get("args") or {}
    path = tj.JOURNAL_PATH
    if req.get("journal"):
        with open(path, "w", encoding="utf-8", newline="") as fh:
            fh.write(req["journal"])
    elif os.path.exists(path):
        os.remove(path)
    try:
        ops = {"init": lambda: {"ok": True}, "status": lambda: api.status(args.get("budget")), "radar": api.radar,
               "scan": lambda: api.scan(args.get("budget"), args.get("symbol"), args.get("clock"), args.get("full_size")),
               "whatif": lambda: api.what_if(args.get("scan_id"), args.get("budget"), args.get("level")),
               "register": lambda: api.register(args.get("scan_id")),
               "trade": lambda: api.trade(args.get("action"), args.get("id"), args.get("exit")),
               "restore": lambda: api.restore_trade(args.get("row")),
               "export": api.export_journal, "import": lambda: api.import_journal(args.get("data"))}
        result = ops[op]()
    except Exception as exc:  # noqa: BLE001
        result = {"error": str(exc)[:200]}
    journal = ""
    if os.path.exists(path):
        with open(path, encoding="utf-8", newline="") as fh:
            journal = fh.read()
    return json.dumps({"result": result, "journal": journal}, ensure_ascii=False, default=str)
