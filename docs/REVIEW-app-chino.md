# Revisión completa de la app de chino (producto y código)

- **Base revisada:** `main` en `6e90484` (29-dic-2026) y la web publicada <https://davidfvaquero.github.io/chino-app/> (service worker `d5859718c793`).
- **Revisor:** opus, tarea t_c02ce296. Solo lectura: no se ha tocado código, datos ni pruebas. Solo se añaden este informe y las capturas de `docs/review-shots/`.
- **En curso, no se juzga como terminado:** t_69edde60 (examen de nivel y hanzi del día) y t_5415a0fd (entrenador de tonos). Mientras se revisaba, otras tarjetas cambiaban archivos en la misma carpeta (`src/learn/exam.js`, `src/screens/home.js`, `src/screens/learn.js`, `placement*`, `tone-trainer*`). Esos cambios se citan como «en curso».
- **Marcas:** 🔴 crítico · 🟠 importante · ⚪ menor.

## Resumen para David (15 líneas)

_(se rellena al final)_

---

## 1. Inventario (medido)

### Pantallas y rutas

- **6 pestañas abajo:** Inicio, Diccionario, Repaso, Aprender, Leer y Más (`src/main.js:42-49`). Antes, una pantalla de entrada con cuenta (`src/screens/login.js`).
- **Aprender (`#/learn/<zona>`): 17 zonas** (`src/screens/learn.js:22-40`): lecciones, tonos, pares de tonos, tabla de pinyin, trazos, frases, diálogos, temas, dictado, juegos (6 juegos en `src/learn/games/`), radicales, palabras difíciles, gramática, plan de 30 días, examen, escritura de pinyin y listas HSK.
- **Más (`#/extras/<zona>`): 13 zonas** (`src/screens/extras.js:22-36`): perfil, estadísticas, calendario y progreso, logros, pegar texto, dibujar, pronunciar, ajustes, copia de seguridad, hoja de caligrafía (PDF), Anki, cuenta y conversación con IA.
- **Total:** unas **37 pantallas** más 6 juegos. La captura de Aprender mide 1422 px de alto en el móvil, la de Más lleva 13 tarjetas.

### Tamaño

| Qué | Medida |
|---|---|
| Código de la app (`src/`, JS + CSS) | 199 archivos, 26 106 líneas. El mayor: `src/learn/dictation.js` (774) |
| Pruebas (`tests/`) | 106 archivos, 18 233 líneas, **1506 pruebas: 1505 bien, 1 saltada, 0 fallos** (`npm test`, 4,9 s) |
| Scripts de datos y comprobación (`scripts/*.mjs`) | 6797 líneas |
| `public/data` | **81 MB**. Trazos 30 MB, diccionario 23 MB, español 11 MB, ejemplos 7,7 MB, búsqueda en español 3,9 MB |
| `public/audio` | **1381 mp3, 8,5 MB** en disco (33 min de voz Kokoro, 2 voces) |
| Primera carga en la web real | **55 peticiones, 216 KB, 1,1–2,4 s** (medido con Chrome sin caché, 390×844 y 1280×800). Muy bien |
| Precarga del service worker | 525 archivos (código y lecciones/lecturas). **Ningún mp3**: el audio solo funciona sin red si ya se oyó antes |
| Dependencias en tiempo de ejecución | **0**. Puppeteer/Playwright solo para comprobaciones |

### Contenido por nivel

| | HSK 1 | HSK 2 | HSK 3 | HSK 4 | HSK 5-6 |
|---|---|---|---|---|---|
| Palabras HSK 2.0 | 150 | 151 | 297 | 598 | 1300 + 2499 |
| Palabras HSK 3.0 | 300 | 198 | 499 | 997 | 1595 + 1794 (+5585 de 7-9) |
| Lecciones (ejercicios) | 10 (76) | 10 (80) | 10 (80) | 20 (155) | — |
| Lecturas (líneas) | 40 (305) | 20 (123) | 20 (177) | — | — |
| Diálogos (líneas) | 10 | 10 | 10 (289 líneas en total) | — | — |
| Audio propio de las palabras (HSK 2.0) | 100 % | 100 % | 100 % | 4 % | ~0 % |
| Audio propio de las palabras (HSK 3.0) | 78 % | 63 % | 52 % | 3 % | — |
| Audio propio de los ejemplos de lección | 100 % | 100 % | **1 %** | **0 %** | — |
| Audio propio de las lecturas | **2 %** | **2 %** | **1 %** | — | — |

Además: 5 lecciones «prácticas» (81 palabras), 1 lección de tonos, 15 puntos de gramática + clasificadores (73 ejemplos, 8 % con audio propio), 12 temas (293 palabras y frases, 100 % con audio), 3000 frases de Tatoeba (1 % con audio propio), un plan de 30 días (solo HSK 1) y 25 logros.

- **De las 80 lecturas, 72 son diálogos** (`"type": "dialogue"`) y solo 8 son texto narrado. Se solapan con los 30 diálogos de Aprender.
- Lo que no tiene mp3 propio suena con la voz del navegador (`src/audio.js:149-152`). Esa voz cambia en cada móvil. Es justo el problema que el audio propio quería quitar (`docs/AUDIO.md`).

### Funciones aparte del estudio

- **Gamificación:** racha, puntos, nivel, 25 logros, meta diaria de 20 tarjetas (`src/gamification.js`, `src/screens/home.js:575-605`).
- **Estadísticas:** 4 pantallas que se pisan: Perfil y progreso, Estadísticas, Calendario y progreso, Logros.
- **Cuentas y sincronización:** Supabase con correo y contraseña (`src/sync/`, 4 archivos, 551 líneas solo en `client.js`). Ver 🔴 en el apartado 6: el servidor configurado **no existe** hoy.
- **Copia de seguridad:** exportar e importar JSON (`src/extras/backup.js`).
- **Anki:** exportar e importar tarjetas (`src/anki.js` + `src/extras/anki.js`, 449 líneas).
- **PDF:** hoja de caligrafía con cuadrícula, con escritor de PDF propio (`src/pdf.js`, `src/extras/worksheet*.js`, ~1100 líneas).
- **Chat con IA:** OpenRouter (con clave propia) o un modelo dentro del navegador de ~1 GB por WebGPU (`src/chat/webllm-provider.js:41-42`).
- **Otros:** pegar texto y colorear tonos, dibujar un carácter, pronunciar con micrófono, radicales y etimología, diccionario CC-CEDICT con traducción automática al español (CC BY-SA).
