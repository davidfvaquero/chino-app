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

---

## 2. Producto

### La verdad en una frase

La app tiene **muchísimo** (37 pantallas, 1506 pruebas, diccionario enorme, PDF, Anki, IA…), pero **le falla lo central del método Refold**: el repaso no se llena solo con lo que aprendes, repasa palabras sueltas en vez de frases con audio, y casi todo lo que se puede escuchar (lecturas) suena con la voz del navegador. Sobran cosas y falta pulir el núcleo.

### Qué hacen bien otras apps y aquí falta

| App o método | Lo que hace bien | Aquí |
|---|---|---|
| **Anki** | Lo que fallas vuelve en la misma sesión. Tope de tarjetas nuevas al día. Tarjetas de frase y de audio | Lo fallado vuelve **mañana** (`src/srs.js:96-99`). **Sin tope** de nuevas (`src/srs.js:155-163`): todo entra para hoy. Solo tarjetas de palabra (con 4 caras) |
| **Pleco** | Toca cualquier palabra de un texto y añádela al repaso | Sí en Leer y Pegar texto. Bien hecho |
| **HelloChinese** | Lecciones cortas, con hablar y oír, y el repaso sale solo de la lección | Lecciones cortas sí. **Acabar una lección no añade sus palabras al repaso** (`src/learn/lessons.js:600-664`: solo las falladas, o si pulsas «Añadir todas») |
| **Dong Chinese** | Lecturas graduadas de verdad y origen de los caracteres | Etimología sí. Lecturas de HSK 1 demasiado difíciles (ver apartado 5) |
| **Hanly** | Aprender con frases de uso real y audio | Hay 3000 frases de Tatoeba, pero 1 % con audio propio y 15 % sin traducir al español |
| **Refold** | Minar frases (i+1), repasarlas con audio, escuchar mucho | No hay botón «guardar esta frase» en lecturas ni diálogos. No hay modo «escuchar seguido» ni velocidad lenta en Leer o Diálogos |

### Ideas, de más a menos impacto por esfuerzo (12)

Tamaño: **S** = una tarde, **M** = 1-3 días, **L** = una semana o más.

1. **Que cada lección termine metiendo sus palabras (y su frase de ejemplo) en el repaso.** S. Hoy puedes acabar todo HSK 1 con todo bien y tener 0 tarjetas. Es el agujero más grande.
2. **Tope de tarjetas nuevas al día** (por ejemplo 10, ajustable) y que las nuevas salgan después de las pendientes. S. Un «Añadir todas» de un tema mete 30-50 de golpe para hoy y el repaso se vuelve una montaña.
3. **Lo que fallas vuelve en la misma sesión** (al final de la cola) y la primera vez los botones dan intervalos distintos (hoy los 4 dicen «1 d», captura `docs/review-shots/m390-17-repaso-respuesta.png`). S.
4. **Pantalla de repaso que cabe en el móvil:** esconder los 4 modos tras un botón y que el audio suene solo al girar la tarjeta. S. Hoy los modos ocupan media pantalla y hay que bajar en **cada** tarjeta para puntuar (misma captura).
5. **Tarjetas de frase con audio delante** («escucha y entiende»). M. Hay 289 líneas de diálogo y 293 de temas con audio propio: material listo para empezar.
6. **Botón «Guardar frase» en cada línea de Leer y Diálogos** (minado estilo Refold). S-M. La función de añadir ya existe (`src/srs.js` `addToReview`); falta el botón y la cara de frase.
7. **Audio propio para las 605 líneas de lectura y los ejemplos de HSK 3-4.** M. El generador Kokoro ya existe (`scripts/build-audio.py`); son ~1500 textos más, unos 4-6 MB.
8. **«Escuchar seguido»:** reproducir un diálogo o lectura entero sin tocar, con botón de velocidad 0,75. M. Es la parte «escuchar mucho» de Refold, para el metro o la cocina.
9. **Lista de la clase del martes:** pegar las palabras de clase y que vayan a un mazo «Clase». M. Se empezó y se deshizo (`git log`: `3dba844` y su revert `a8a4ee1`). Es lo que une la app con tu clase real.
10. **Botón único «Sesión de hoy» en Inicio:** pendientes, luego nuevas con tope, luego un diálogo para escuchar, y vuelta a Inicio con «hecho». M. Hoy al acabar el repaso te manda al Diccionario.
11. **Lecturas graduadas de verdad:** pasar a HSK 2-3 las 35 de HSK 1 que se pasan de nivel y escribir historias cortas narradas (no diálogos). M-L.
12. **Barajar las opciones de las lecciones** (también en el apartado 4). S. Hoy la respuesta buena es la primera en 226 de 270 preguntas.

### Candidatos a QUITAR o esconder (8)

1. **La pantalla de cuenta al abrir** (`src/screens/login.js`, `src/main.js:178-182`). El servidor configurado no existe (apartado 6) y es lo primero que ves (captura `docs/review-shots/m390-01-entrada.png`). Quitar la pantalla de entrada y dejar la cuenta en Más.
2. **Chat con IA** (`src/extras/conversation.js`, `src/chat/`, ~1250 líneas). El modelo del navegador (0,5-1,5 B, ~1 GB) escribe chino con fallos, y un principiante no los ve. OpenRouter pide una clave de pago. Esconder como «experimental».
3. **Cuatro pantallas de estadísticas** (Perfil y progreso, Estadísticas, Calendario y progreso, Logros). Dejar una: «Progreso».
4. **Dos caminos guiados:** el camino de Inicio (lecciones HSK) y el «Plan de 30 días» (captura `docs/review-shots/m390-11-plan.png`). Dicen cosas distintas sobre qué toca hoy. Dejar uno.
5. **Diálogos (Aprender) y Lecturas (Leer) repetidos:** 72 de 80 lecturas son diálogos, y `reading-01` y `dialogue-01` son el mismo «你好！». Juntar en «Leer y escuchar».
6. **Seis juegos, Dictado, Escritura de pinyin y Palabras difíciles** hacen casi lo mismo que los modos del repaso. Dejar 1-2 juegos y mover el resto a «Extra».
7. **Hoja de caligrafía en PDF y Dibujar** (~1500 líneas). Escribir a mano no ayuda a hablar ni a entender. Refold lo deja para más tarde. Mover a «Más > Escritura».
8. **«Código del examen»** (captura `docs/review-shots/m390-10-examen.png`). Para un solo usuario es un campo que confunde. Quitar del formulario.

---

## 3. Flujo diario

**¿En 2 toques llegas a lo de hoy?** Casi. Al abrir, el botón grande «Continuar» lleva al repaso si hay pendientes y, si no, a la siguiente lección (`src/screens/home.js:182-186`). Es buena idea. Pero repaso y algo nuevo no van juntos, y hay roces:

| # | Roce | Marca | Captura |
|---|---|---|---|
| 1 | En un móvil nuevo, lo primero es una pantalla de cuenta que no puede funcionar (servidor inexistente). Hay que saber pulsar «Continuar sin cuenta» | 🔴 | `docs/review-shots/m390-01-entrada.png`, `docs/review-shots/d1280-01-entrada.png` |
| 2 | En el repaso, los 4 modos ocupan ~400 de 844 px. Los botones Otra vez/Difícil/Bien/Fácil quedan **debajo** y hay que bajar en cada tarjeta | 🟠 | `docs/review-shots/m390-17-repaso-respuesta.png` |
| 3 | Tarjeta nueva: los 4 botones dicen «1 d». Elegir no cambia nada | 🟠 | `docs/review-shots/m390-17-repaso-respuesta.png` |
| 4 | Al acabar el repaso, el botón principal es «Ir al diccionario» (`src/locales/es.d/review.json`, `review.done.action`; `src/screens/review.js:520-530`). Lo lógico es «Siguiente lección» o volver a Inicio. El otro botón dice «Buscar más» y en realidad recarga la cola | 🟠 | `docs/review-shots/m390-06-repasar-vacio.png` |
| 5 | «Terminar» una lección vuelve a la lista de lecciones, no a Inicio (`src/learn/lessons.js:657-664`). Y no añade las palabras al repaso | 🟠 | `docs/review-shots/m390-07-leccion.png` |
| 6 | Aprender tiene 17 tarjetas (1422 px). El Plan de 30 días, que es «la guía», está la última | ⚪ | `docs/review-shots/m390-04-aprender.png` |
| 7 | Más tiene 13 tarjetas, 4 de ellas de estadísticas | ⚪ | `docs/review-shots/m390-05-mas.png` |
| 8 | Inicio: palabra del día y camino de lecciones bien; en el ordenador es la misma columna de móvil con la barra abajo. Se usa bien, solo desaprovecha espacio | ⚪ | `docs/review-shots/m390-02-inicio.png`, `docs/review-shots/d1280-02-inicio.png` |

Lo bueno: carga rápida (216 KB), sin errores en consola en todo el recorrido, letra grande y botones de 44 px.
