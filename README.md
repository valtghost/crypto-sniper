# Crypto Sniper

Motor determinista de análisis de futuros cripto en Python. Escanea Bybit, elige el par más volátil y entrega un informe en tres bloques (auditoría, plan de entrada y cuadro resumen) listo para leer de un vistazo.

> **Proyecto educativo y de portafolio.** Solo lee APIs públicas: no usa claves, no coloca órdenes y no maneja fondos. No es asesoría financiera.

## Qué hace

- **Análisis técnico determinista:** tendencia 4H (EMA20/50 y estructura HH/HL), ATR de Wilder, FVG sin mitigar, Fibonacci OTE y zonas de liquidez (EQH/EQL).
- **Simulación Monte Carlo:** 10.000 corridas con bootstrap por bloques para estimar la probabilidad de TP y la esperanza matemática antes de proponer un plan.
- **Puntuación 0-100 y 10 filtros (G1-G10):** R:R, expectativa positiva, confluencia FVG∩OTE, margen libre, riesgo de barrido, distancia de entrada, reloj de Lima (ver modos abajo), pump apalancado, noticias adversas y desbloqueos de tokens. Un puntaje alto es necesario, no suficiente: todos los filtros deben pasar.
- **Reloj de Lima en la web:** `Ventanas / Pesos` (por defecto: en ventana +5 puntos; fuera exige 90, solape FVG/OTE y R:R 1:2.5, a medio tamaño como SIM/PRÁCTICA), `Estricto` (ventana obligatoria) y `Libre` (solo referencia). La bitácora mide `LIMA_OPEN` y `OFF_WINDOW` por separado. La línea de comandos y el skill siguen en estricto.
- **Alarma y copiado:** sirena por zona OTE/FVG o por precio objetivo (con la página abierta) y botones para copiar Entrada, SL, TP y el pack para Bybit.
- **Tamaño para Bybit y RIESGO_FLUJO:** margen, apalancamiento (con tope configurable) y cantidad a partir del riesgo en USDT, con las comisiones maker/taker incluidas, y un indicador heurístico de sobreextensión, divergencia precio/OI, funding, volumen y mechas. Es un indicio, no una predicción, y no cambia el puntaje.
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

- **Tres zonas en PC:** radar con buscador y «Auto: más volátil libre» a la izquierda, centro con pestañas (`Mira`, `Análisis y Monte Carlo`, `Bitácora`)
  y ficha de tiro fija a la derecha. En el móvil se apilan en ese orden, con los niveles y las pestañas fijos abajo.
- **HUD de SL/TP siempre visible:** entrada, stop, objetivo, R:R y ganancia o pérdida para tu presupuesto. Si el motor no arma un plan, muestra un
  «SL/TP teórico de referencia» (precio actual, 1,2 × ATR y 1:2.5 a favor de la tendencia 4H): no está firmado, no se puede registrar y no entra en el
  puntaje. Con la tendencia 4H en rango no propone dirección.
- Resumen «¿Qué falta esperar?» en lenguaje simple, medidor de paciencia (reloj de Lima y filtros listos) y modo Simple/Técnico.
- Gráfico 15m/4H con mira, zoom y capas activables (EMA, FVG, OTE, liquidez, entrada, SL, TP).
- Puntaje, filtros G1-G10, contexto, Monte Carlo y «¿Qué pasaría si…?» (otro presupuesto u otro retroceso, hipotético).
- **Disciplina, aparte de la bitácora:** práctica con velas sintéticas y veredictos del motor real, aviso opcional al acercarse a la zona OTE/FVG en la
  ventana de Lima (con la página abierta), tarjeta para compartir sin niveles ni importes e historial de los últimos 60 escaneos en este navegador.
- Bitácora manual con exportar/importar JSON y enlace de respaldo. Solo se pueden borrar (y deshacer) las señales canceladas, caducadas o
  invalidadas con más de 24 h: los resultados reales y lo reciente cuentan para el enfriamiento y el límite de señales, y no se tocan.
- Ajustes: tema claro u oscuro (neón o mate), cursor propio, sonidos sintetizados y guiños de 64 bits (su sonido viene apagado). Se guardan en el navegador.
- Animaciones solo con `opacity`, `transform` y `translate`; con «reducir movimiento» se quitan, y en táctil no hay imán, lupa ni cursor propio.

### Publicarla (acceso desde el móvil)

```
navegador (motor Python en Pyodide)  ->  proxy (Cloudflare Worker)  ->  APIs públicas
```

1. **Proxy:** `cd proxy` y `npx wrangler deploy`. Antes, pon tu dominio en `ALLOWED_ORIGINS` (`proxy/wrangler.toml`).
2. **Web:** en GitHub activa Pages con *Source: GitHub Actions* y crea la variable `SNIPER_PROXY_URL` con la URL del Worker.
   Para Vercel o Cloudflare Pages: comando `python tools/build_static.py --proxy URL` y carpeta `dist`.
3. **Probar en local:** `node proxy/dev.mjs`, luego `python tools/build_static.py --proxy http://127.0.0.1:8787` y
   `python -m http.server 8790 -d dist`.

| Variable del Worker | Qué hace | Por defecto |
|---|---|---|
| `ALLOWED_ORIGINS` | dominios que pueden usar el proxy (coma; `*` = cualquiera) | ninguno |
| `CACHE_TTL_SECONDS` | caché de datos de mercado (15-60) | 30 |
| `RATE_LIMIT_PER_MIN` | peticiones por IP y minuto | 180 |
| `BYBIT_BASE` | dominio de la API de Bybit | `https://api.bybit.com` |

Ninguna es secreta: no hay API keys. Dos listados que casi no cambian se guardan 1 h: `instruments-info` de Bybit (para no agotar su cuota) y el índice de DefiLlama.

**Fuentes y fallback:** proxy configurado, si no el servidor local, y si ninguno responde, datos en caché con aviso y registro bloqueado.
El servidor MCP usa stdio y un navegador no puede conectarse a él; el servidor local usa esos mismos módulos.

**Límites del modo publicado:**
- La bitácora vive en el navegador (`localStorage`). Se sincroniza a mano con JSON o enlace; borrar los datos del navegador la elimina junto con sus protecciones.
- La firma detecta datos alterados por error, pero el dueño del navegador tiene acceso a la clave: no es a prueba de manipulación.
- El límite por IP y la caché del proxy son por instancia del Worker, no globales.
- Bybit y Binance bloquean algunas regiones; según dónde se ejecute el Worker pueden fallar. Si falta el OI de Binance o Bybit, G8 no aprueba.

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
web/                               interfaz web (servidor local, frontend y arranque del motor en el navegador)
  look.js motion.js dialogs.js     tema, movimiento, ventanas y borrado
  cursor.js sounds.js settings.js  cursor propio, sonidos y ajustes
  layout.js hud.js                 pestañas, HUD de SL/TP y ficha
  discipline.js practice.js eggs.js  paciencia, historial, avisos, tarjeta, práctica y guiños
  scenarios.json                   velas de práctica (se regeneran con python tests/test_scenarios.py --write)
tests/                             pruebas sin dependencias
proxy/                             Cloudflare Worker y ejecutor local
tools/build_static.py              genera la web estática en dist/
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

Pruebas de la interfaz, la referencia teórica, la práctica y la regla de borrado (no tocan la bitácora real):

```bash
node --test tests/*.test.js
python -m unittest discover -s tests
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
