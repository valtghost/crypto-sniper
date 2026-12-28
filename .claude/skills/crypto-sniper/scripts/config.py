"""Constantes centrales del francotirador. Todos los umbrales viven aquí (único lugar a editar)."""
import os

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.normpath(os.path.join(HERE, "..", "..", "..", ".."))

# --- Umbrales pedidos ---------------------------------------------------------
MIN_SCORE = 80                 # puntaje mínimo (condición necesaria, no suficiente)
MIN_RR = 2.5                   # R:R mínimo
GOLDEN_RR = 3.5                # "Oportunidad Dorada"
MIN_SIM_WINRATE = 0.42         # P(TP) Monte Carlo exigida en la excepción FVG adyacente (equilibrio con R:R 2.5 = 28.6%; 0.42 => esperanza +0.47R)
ATR_SL_FLOOR = 1.2             # piso del SL: 1.2 x ATR(14) en 15m
MAX_FUNDING_RATE = 0.0003      # 0.03 % (fracción). LONG: funding <= esto; SHORT: funding >= -esto
EXPIRY_CANDLES_DEFAULT = 8     # 2 h en 15m
EXPIRY_CANDLES_GOLDEN = 16     # 4 h en 15m
DAILY_MAX_LOSS_PCT = 0.10      # 10 % del presupuesto en 24 h móviles
MAX_CONSECUTIVE_LOSSES = 2

DEFAULT_BUDGET_USDT = 200       # presupuesto por defecto (modo arranque rápido); el usuario puede indicar otro

# --- Parámetros auxiliares (supuestos míos, ajustables) -----------------------
MAX_RISK_PCT = 5.0             # riesgo máximo por operación (% del presupuesto)
MAX_SIGNALS_PER_24H = 3        # señales registradas por ventana de 24 h móviles
ATR_PERIOD = 14
CANDLES_4H = 200               # velas 4H descargadas (EMA50 fiable)
CANDLES_15M = 200
NEWS_LOOKBACK_CANDLES = 8      # velas 15m revisadas por rango anómalo
NEWS_CANDLE_ATR_MULT = 3.0     # rango > 3.0 x ATR = vela errática
MIN_RVOL = 1.0                 # volumen relativo mínimo (media 3 velas / media 20 previas)
ADJACENT_MAX_GAP_ATR = 0.5     # FVG "adyacente" a la OTE: hueco <= 0.5 x ATR
SL_BUFFER_ATR = 0.1            # colchón del SL/TP más allá del nivel estructural
ENTRY_ZONE_POSITION = 0.5      # entrada limit en el punto medio de la zona
EQ_SL_PROXIMITY_ATR = 0.5      # el SL no puede quedar pegado a un EQH/EQL (<= 0.5 x ATR)
CALENDAR_WINDOW_MIN = 120      # ventana de eventos macro registrados en macro_events.json (2 h)
# --- Distancia máxima de la zona de entrada al precio (evita Limit inalcanzables) ---
MAX_ENTRY_DISTANCE_PCT = 0.045 # 4.5 %
MAX_ENTRY_ATR_MULT = 3.5       # 3.5 x ATR(14) 15m (se marca si se supera CUALQUIERA de los dos)

# --- Candado de integridad del score (HMAC-SHA256 truncado) ---
SCAN_HASH_MAX_AGE_MIN = 30     # edad máxima de un escaneo firmado al registrarlo
SECRET_PATH = os.environ.get("SNIPER_SECRET_PATH", os.path.join(PROJECT_ROOT, ".sniper_secret"))
MACRO_EVENTS_PATH = os.environ.get("MACRO_EVENTS_PATH", os.path.join(PROJECT_ROOT, "macro_events.json"))

# --- Horario institucional (Killzones), hora de Lima ---
TIMEZONE = "America/Lima"                 # UTC-5, sin horario de verano
TZ_FALLBACK_UTC_OFFSET = -5               # si el sistema no tiene base de zonas horarias (tzdata)
OPERATING_WEEKDAYS = (0, 1, 2, 3, 4)      # lunes a viernes (datetime.weekday()); 5 y 6 = fin de semana, baja liquidez
KILLZONE_PRIMARY = ("07:30", "11:30")     # Londres / apertura Nueva York: máxima liquidez
KILLZONE_SECONDARY = ("19:00", "22:00")   # apertura sesión asiática: liquidez moderada
VALID_SESSIONS = ("OPTIMAL_SESSION", "SECONDARY_SESSION")  # únicas que permiten PLAN VALIDADO

# --- Modos del reloj de Lima: "strict" (ventana obligatoria), "weighted" (la ventana pesa) y "free" (solo referencia) ---
CLOCK_MODES = ("strict", "weighted", "free")
OFF_WINDOW = "OFF_WINDOW"            # sesión firmada de un plan validado fuera de ventana (solo modo weighted)
LIMA_BONUS = 5                       # puntos extra en ventana, modo weighted (tope 100)
OFF_WINDOW_MIN_SCORE = 90            # fuera de ventana se exige más que MIN_SCORE, además de solape FVG/OTE y MIN_RR
OFF_WINDOW_SIZE_FACTOR = 0.5         # tamaño sugerido fuera de ventana (SIM/PRÁCTICA)

# --- Apalancamiento especulativo (pump apalancado) ---
# OI AGREGADO = Bybit + Binance + OKX + Gate (endpoints públicos). Umbrales por defecto; si existe calibration.json
# (generado con calibrate_oi.py a partir de datos reales: WARN = percentil 90, HIGH = percentil 97) lo sobrescribe.
OI_MCAP_WARN = 0.30                  # OI agregado / market cap circulante >= 30 %  -> MEDIUM
OI_MCAP_HIGH = 0.70                  # >= 70 %  -> HIGH (hard gate G8)
CALIBRATION_PATH = os.path.join(PROJECT_ROOT, "calibration.json")
CALIBRATION_MAX_AGE_DAYS = 30
UNLOCK_BLOCK_PCT = 0.03              # desbloqueo (cliff) >= 3 % del circulante en 72 h -> bloquea (G10)
UNLOCK_WARN_PCT = 0.01               # >= 1 % en 7 días -> aviso
UNLOCK_BLOCK_HOURS = 72
CALIBRATION_DATE = None
FUT_SPOT_WARN = 5.0                  # volumen futuros Bybit 24h / volumen spot 24h
FUT_SPOT_HIGH = 10.0
MARKET_CAP_PRICE_TOLERANCE = 0.20    # el precio de CoinGecko debe coincidir con el de Bybit (±20 %) para aceptar el token
COINGECKO_BASE = "https://api.coingecko.com/api/v3"   # API pública sin clave (solo se envía el símbolo del token)

# --- Puntuación (suma 100) ----------------------------------------------------
PTS_TREND = 25
PTS_FVG = 25
PTS_OTE = 20
PTS_LIQ = 15                   # 5 sweep_risk + 5 funding + 5 volumen relativo
PTS_NEWS = 15                  # 10 rango de velas (Python) + 5 calendario macro


# --- Carga de la calibración con datos reales (si existe) ---
try:
    import json as _json
    with open(CALIBRATION_PATH, encoding="utf-8") as _fh:
        _cal = _json.load(_fh)
    OI_MCAP_WARN, OI_MCAP_HIGH = float(_cal["OI_MCAP_WARN"]), float(_cal["OI_MCAP_HIGH"])
    CALIBRATION_DATE = _cal.get("date")
except (OSError, ValueError, KeyError):
    pass
