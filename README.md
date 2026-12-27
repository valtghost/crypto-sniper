# Crypto Sniper

Motor determinista de análisis de futuros cripto en Python. Escanea Bybit, elige el par más volátil y entrega un informe en tres bloques (auditoría, plan de entrada y cuadro resumen) listo para leer de un vistazo.

> **Proyecto educativo y de portafolio.** Solo lee APIs públicas: no usa claves, no coloca órdenes y no maneja fondos. No es asesoría financiera.

## Qué hace

- **Análisis técnico determinista:** tendencia 4H (EMA20/50 y estructura HH/HL), ATR de Wilder, FVG sin mitigar, Fibonacci OTE y zonas de liquidez (EQH/EQL).
- **Simulación Monte Carlo:** 10.000 corridas con bootstrap por bloques para estimar la probabilidad de TP y la esperanza matemática antes de proponer un plan.
- **Puntuación 0-100 y 10 filtros (G1-G10):** R:R, expectativa positiva, confluencia FVG∩OTE, margen libre, riesgo de barrido, distancia de entrada, horario institucional (hora de Lima), pump apalancado, noticias adversas y desbloqueos de tokens. Un puntaje alto es necesario, no suficiente: todos los filtros deben pasar.
- **Inteligencia de mercado automática (fuentes gratuitas):**
  - calendario macro desde Forex Factory;
  - noticias por RSS, Google News y anuncios de Bybit;
  - desbloqueos de tokens con DefiLlama;
  - open interest agregado de Bybit, Binance, OKX, Gate, Bitget y Hyperliquid.
- **Umbrales calibrados con datos:** los límites de OI/market cap salen de los percentiles de unas 100 monedas y se recalibran solos cada 30 días (`calibrate_oi.py`).
- **Bitácora con controles anti-trampa:** estados PENDING/OPEN/CLOSED, enfriamiento de 24 h tras pérdidas, caducidad de señales y firma HMAC para que un puntaje no pueda inventarse.
- **Integración con IA:** skill para Claude Code y servidor MCP (stdio JSON-RPC) para Gemini CLI con las mismas funciones.

## Interfaz web: «La Mira»

HUD oscuro con estética de mira telescópica, sin dependencias de frontend (HTML, CSS y canvas propios):

```bash
python web/server.py     # http://127.0.0.1:8765
```

- Gráfico 15m/4H con mira, zoom y capas activables (EMA, FVG, OTE, liquidez, entrada, SL, TP).
- Reloj de Lima y estado de la ventana operativa.
- Escaneo de un clic, puntaje, filtros G1-G10, curva e histograma Monte Carlo y ficha de tiro.
- Bitácora manual: solo se registra un plan validado, y la firma se verifica en el servidor.

El servidor escucha únicamente en tu máquina y usa el mismo motor de Python que el agente.

## Estructura

```
.claude/skills/crypto-sniper/
  SKILL.md                 reglas del agente
  scripts/
    config.py              umbrales centralizados
    scanner_bybit.py       datos públicos e indicadores
    sniper_engine.py       puntuación, gates e informe
    simulate_trade.py      Monte Carlo y repetición histórica
    risk_calculator.py     tamaño, apalancamiento y SL con piso ATR
    market_intel.py        calendario, noticias, desbloqueos, OI agregado
    calibrate_oi.py        calibración de umbrales con datos reales
    trade_journal.py       bitácora y enfriamiento
    chart_generator.py     gráficos 15m y 4H sincronizados
.gemini/extensions/bybit-sniper/   servidor MCP para Gemini CLI
web/                               interfaz web local (server.py, index.html, app.js, style.css)
macro_events.json          eventos macro extra opcionales
calibration.json           última calibración de OI/market cap
```

## Uso

```bash
pip install -r requirements.txt

# Escaneo real (presupuesto simulado de 200 USDT)
python .claude/skills/crypto-sniper/scripts/sniper_engine.py --budget 200

# Prueba completa con datos sintéticos (valida gates, firma HMAC, bitácora y gráficos)
python .claude/skills/crypto-sniper/scripts/sniper_engine.py --mock-valid

# Recalibrar umbrales de OI/market cap
python .claude/skills/crypto-sniper/scripts/calibrate_oi.py
```

La primera ejecución crea un archivo `.sniper_secret` local (ignorado por git) para firmar las señales.

## Decisiones de diseño

- **Fallar cerrado:** si un dato crítico (noticias, market cap) no se puede verificar, el plan no se valida.
- **Determinismo:** misma entrada, mismo informe; sin juicio subjetivo en la puntuación.
- **Honestidad sobre límites:** el informe marca como «NO VERIFICADO» lo que depende de un feed caído.

## Limitaciones conocidas

- Los desbloqueos de tokens solo cubren lo que tiene DefiLlama; el informe lo indica cuando no hay cobertura.
- La detección de noticias adversas usa palabras clave y puede dejar pasar titulares redactados distinto.
- El OI agregado no incluye todos los exchanges.
- La firma HMAC no protege contra quien tenga acceso al archivo secreto.
- Los resultados no están respaldados por un backtest riguroso.

## Aviso

Material educativo. El trading de futuros apalancados puede causar pérdidas superiores al capital. No es asesoría financiera.
