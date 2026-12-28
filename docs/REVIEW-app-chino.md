# Revisión completa de la app de chino (producto y código)

- **Base revisada:** `main` en `6e90484` (29-dic-2026) y la web publicada <https://davidfvaquero.github.io/chino-app/> (service worker `d5859718c793`).
- **Revisor:** opus, tarea t_c02ce296. Solo lectura: no se ha tocado código, datos ni pruebas. Solo se añaden este informe y las capturas de `docs/review-shots/`.
- **En curso, no se juzga como terminado:** t_69edde60 (examen de nivel y hanzi del día) y t_5415a0fd (entrenador de tonos). Mientras se revisaba, otras tarjetas cambiaban archivos en la misma carpeta (`src/learn/exam.js`, `src/screens/home.js`, `src/screens/learn.js`, `placement*`, `tone-trainer*`). Esos cambios se citan como «en curso».
- **Marcas:** 🔴 crítico · 🟠 importante · ⚪ menor.

## Resumen para David (15 líneas)

1. La app es rápida (abre en 1-2 segundos), bonita y no da errores. Tiene muchísimo: 37 pantallas.
2. Problema grave 1: el servidor de cuentas configurado ya no existe. Al abrir, te pide entrar en una cuenta que no puede funcionar.
3. Problema grave 2: tu progreso solo está en el navegador. Nadie lo protege, y la copia de seguridad es a mano y no te la recuerda.
4. Problema grave 3: en las lecciones, la respuesta buena es la primera en 226 de 270 preguntas. Se acierta sin saber.
5. Acabar una lección no mete sus palabras en el repaso. Puedes terminar HSK 1 y tener 0 tarjetas.
6. En el repaso, lo que fallas no vuelve hasta mañana, y en una tarjeta nueva los 4 botones dan lo mismo («1 d»).
7. En el móvil, los modos del repaso ocupan media pantalla. Hay que bajar en cada tarjeta para puntuar.
8. Las lecturas casi no tienen voz propia (2 %): suenan con la voz del móvil, que cambia en cada aparato.
9. Las lecturas de HSK 1 tienen un 27 % de caracteres de niveles más altos. Para Refold son demasiado difíciles.
10. Unas 440 de las 3000 frases «en español» siguen en inglés.
11. Sobra o se repite: el chat con IA, 4 pantallas de estadísticas, 2 caminos guiados (Inicio y Plan de 30 días), diálogos que son lecturas.
12. Falta lo de Refold: guardar frases que lees y repasarlas oyendo el audio, y un modo de escuchar seguido y más lento.
13. Lo que mejor ayudaría a tu clase de los martes: pegar la lista de palabras de clase y que entren solas al repaso.
14. Haz primero: arreglar o quitar las cuentas, proteger el progreso, barajar respuestas, repaso con tope de nuevas y repetición de fallos.
15. En resumen: menos pantallas nuevas y más calidad en repaso, audio y lecturas. Detalle con archivos y capturas abajo.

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

---

## 4. Didáctica

### Repaso (SRS)

- 🟠 **Lo fallado no vuelve hoy.** «Otra vez» pone la tarjeta a 1 día (`src/srs.js:96-99`) y la cola pasa a la siguiente (`src/screens/review.js` `rate()`). Comprobado en el navegador: tras «Otra vez», 15 pendientes pasan a 14 y la tarjeta no reaparece. Anki la repite a los pocos minutos. Sin eso, una palabra nueva fallada espera un día entero sin un segundo intento.
- 🟠 **Tarjeta nueva: los 4 botones valen lo mismo.** Con `reps === 1` el intervalo es 1 día para Difícil, Bien y Fácil (`src/srs.js:102`), y «Otra vez» también da 1 día. Medido: «1 d / 1 d / 1 d / 1 d».
- 🟠 **Sin tope de nuevas.** Todo lo añadido entra con `due = ahora` y `getDueCards` lo da todo (`src/srs.js:155-163`). Medido: un «Añadir todas» en la lección HSK 1-03 puso 15 tarjetas para hoy.
- ⚪ **Solo hay tarjetas de palabra.** Delante sale el hanzi grande; el audio no suena solo. Para «entender chino hablado» falta la cara «oigo y entiendo».
- Bien: algoritmo SM-2 correcto y probado, 4 modos (clásico, inversa, escribir pinyin, solo fallos), filtro por origen, el error de guardado no avanza la tarjeta.

### Lecciones (270 preguntas de opción, 106 de ordenar, 55 de unir)

- 🔴 **La respuesta buena es casi siempre la primera.** En los datos la correcta está en la posición 1 en **226 de 270** preguntas (84 %), en la 2 en 42 y en la 3 en 2. La pantalla no baraja las opciones: `choiceBody` pinta `exercise.options` tal cual (`src/learn/exercise-view.js:130-140`); solo se barajan las de ordenar (`src/learn/lessons.js:48-52`). Comprobado en el navegador (lección `hsk1-03`): pulsando siempre la primera, 2 de 3 bien. Cómo comprobarlo: `grep -c` no basta; contar `options.indexOf(answer)` en `public/data/es/lessons/*/lesson-*.json`.
- 🟠 **Siempre 3 opciones** (160 de 160 «elige»), y los distractores no se parecen: «愿意 = estar dispuesto / la luna / aún más» (`hsk3-10#0`). Se adivina sin saber.
- 🟠 **Ordenar trocea palabras, no frases:** «注 / 意 / 安全» (`hsk3-10#5`), «生 / 病 / 了» (`hsk2-07#4`), «大夫 / 看» (`hsk4-03#5`). Ordenar caracteres de una palabra no enseña orden de la frase.
- ⚪ «Escucha y elige»: en 18 de 110 la buena es la única con ese número de sílabas («服务员 / 弟弟 / 哥哥», `hsk2-02#6`). Se acierta contando sílabas.
- ⚪ Fallo con buena explicación («Incorrecto. La respuesta es perro.», captura `docs/review-shots/m390-14-ejercicio-feedback.png`), pero sin botón de audio en la pregunta.

### Examen de práctica (20 preguntas; muestra con semilla 1234, HSK 1)

En `main` el examen sí baraja (`uniqueOptions`, `src/learn/exam-gen.js:150-163`). La buena es la más larga en 3 de 15 (lo normal por azar). Fallos vistos:

- 🟠 **«Falta una palabra» ofrece signos como respuesta:** «你要____？» con opciones «什么 / 。 / 中 / 在»; «这____» con «？ / 再 / 些 / 。». La frase «这些» partida en dos no es una pregunta de examen. Origen: `readingQuestion` corta en caracteres sueltos lo que no está en la lista HSK y no quita la puntuación (`src/learn/exam-gen.js:126-140`, `237-252`).
- 🟠 **Ordenar con 13-16 fichas de un carácter** y tres «。» iguales para HSK 1: «这件合适。我买这件。给你一百块。». Usa 合适, 礼物, 联系, que no son de HSK 1.
- ⚪ En «qué significa la frase», una opción es una frase larga y otra es «febrero» o «¿Cuál?». Se descarta por tamaño.
- ⚪ Si el navegador no tiene voz, la pregunta de escuchar enseña el hanzi y las opciones son hanzi: se responde sola (`src/learn/exam.js:449`, en `HEAD`).
- El examen de nivel nuevo (t_69edde60) está en curso: no se juzga.

### Muestra de 30 preguntas y tarjetas con ojo de profesor

| Tipo | Cuántas | Bien | Con problema |
|---|---|---|---|
| Examen HSK 1 (semilla 1234) | 20 | 13 | 7: 2 de signos, 3 de ordenar demasiado largas, 2 con distractor de otro tamaño |
| Lecciones (muestra aleatoria) | 8 | 3 | 5: 3 de ordenar que trocean palabras, 1 de sílabas, 1 de distractores sin relación |
| Tarjetas de repaso (高兴, 个) | 2 | 2 | 0 (traducción y pinyin bien) |
| **Total** | **30** | **18** | **12** |

### Dificultad y audio

- 🟠 **Las lecturas de HSK 1 no son de HSK 1.** De media, el **27 %** de sus caracteres no está en la lista HSK 1, y 35 de 40 pasan del 10 % (`readings/hsk1/reading-14` y `reading-17`: 45 %, con 师傅, 系好安全带, 高速, 钥匙, 早餐). Refold pide entender el 95-98 %. Las de HSK 2 y 3 sí están a su nivel (0-6 %).
- 🟠 **Las lecturas casi no tienen voz propia** (2 %, apartado 1). Suenan con la voz del navegador, distinta en cada móvil y a veces mala con los tonos.
- ⚪ No hay velocidad lenta en Leer, Diálogos ni Repaso (solo en Pegar texto y Pronunciar, `src/extras/paste.js:184`).
- ⚪ Sandhi del pinyin desigual: las lecciones escriben «bú kèqi» y «yí jiàn»; las frases de Tatoeba, «bù» y «yī ge» (61 frases con «bù» delante de cuarto tono); `reading-17` dice «yīdiǎn» y `reading-29` «yìdiǎnr».
- Bien: las dos voces de los diálogos (A y B distintas), mp3 de 24 kbps que pesan poco.

---

## 5. Contenido (muestra aleatoria de 40, semilla 20261229)

Referencia: CC-CEDICT (el diccionario de la propia app), MDBG y criterio de profesor para el español. Muestra: 14 palabras HSK (español), 6 palabras de lección con su ejemplo, 8 frases de Tatoeba (español), 6 líneas de lectura y 6 de diálogo.

**Resultado: 32 bien, 1 error, 1 mala traducción y 6 menores** (más 1 error de gramática encontrado justo al lado de la muestra). Pinyin y tonos: 20 de 20 bien en las palabras sueltas; el fallo está en el sandhi de las frases.

### Errores

| Id | Texto | Problema | Arreglo | Marca |
|---|---|---|---|---|
| `readings/hsk3/reading-04` línea 5 (`.json:33`, también en `es/`). Fuera de la muestra: salió al leer entera la lectura de la línea 0 | 你觉得最重要是什么？ | Gramática: falta 的 | 你觉得最重要的是什么？ | 🟠 |
| `es/sentences` `#1946795` | 这不公平。 = «It is unfair.» | **Sin traducir.** Y el pinyin «bu» debe ser «bù» | «No es justo.» | 🟠 |
| `es/sentences` `#1670073` | 我去买！ = «¡Me voy de compras!» | Mala traducción | «¡Voy yo a comprarlo!» | ⚪ |

**Lo de Tatoeba no es un caso suelto:** medido con un filtro sencillo, **439 de las 3000** frases «en español» siguen en inglés (`public/data/es/sentences/shards/*.json`, por ejemplo `#330585` 十分感谢 = «Thank you very much.», `#336262` 现在就做！ = «Do it now!»). 🟠

### Menores

| Id | Qué | Mejor |
|---|---|---|
| `es/sentences` `#4504367` | 我喜欢花 = «Adoro las flores» | «Me gustan las flores» |
| `es/sentences` `#630268` | huà yī ge quān | yí ge (las lecciones sí aplican el sandhi) |
| `es/hsk/3.json#43` | 带 = «cinta; correa; cinturón; llevar; traer…» | Poner primero «llevar; traer», que es lo de HSK 3 |
| `es/hsk/3.json#100` | 换 = «…; trocar; comerciar» | Quitar «comerciar» |
| `es/hsk/1.json#54` | 了 = «indica una acción completada» | Añadir «o un cambio de estado» |
| lección `hsk4-03`, vocabulario 27 | 地点在哪里 = «¿dónde está la ubicación?» | Chino y español poco naturales: 见面的地点在哪儿？ |

Además, en el diccionario español **9511 de 125 427** entradas llevan la notación cruda de CC-CEDICT, por ejemplo «clasificador: 個\|个[ge4], 位[wei4]» en 朋友 (captura `docs/review-shots/m390-12-diccionario.png`). Un principiante no entiende «[ge4]». ⚪

### Bien (32)

Palabras: `es/hsk/4.json#425` 讨厌, `#327` 乒乓球, `#263` 垃圾桶, `#396` 售货员, `#422` 躺; `es/hsk/3.json#240` 小心, `#226` 为, `#277` 照片, `#17` 比较; `es/hsk/2.json#102` 题, `#106` 玩. Lecciones: `hsk4-06` 国际, `hsk2-01` 百 y 从, `hsk2-10` 早上, `hsk3-10` 愿意. Tatoeba: `#916645`, `#351044`, `#4887717`, `#5092470`. Lecturas: `hsk1/reading-17#2`, `hsk3/reading-16#2`, `hsk1/reading-28#4`, `hsk3/reading-04#0`, `hsk3/reading-03#2`, `hsk1/reading-29#3`. Diálogos: `dialogue-07#9`, `dialogue-27#4`, `dialogue-22#4`, `dialogue-25#5`, `dialogue-25#3`, `dialogue-14#2`.

Lo escrito a mano (lecciones, diálogos, lecturas) es bueno. Lo flojo es lo importado de forma automática (Tatoeba y la traducción del diccionario).

---

## 6. Código y mantenimiento (revisión «thermo-nuclear»)

### Lo que está bien

- Módulos JS sencillos, sin framework y **sin dependencias** al ejecutar. Router por `#`, un solo módulo toca el almacenamiento (`src/storage.js`), la lógica pura va aparte de la pantalla (`exam-gen.js` / `exam.js`, `anki.js` / `extras/anki.js`). Ningún archivo pasa de 1000 líneas (el mayor, `src/learn/dictation.js`, 774).
- Pantallas cargadas al entrar en ellas. Primera carga de 216 KB. Política de seguridad del contenido (CSP) en `index.html:13`. La clave de OpenRouter y el historial del chat no salen del aparato (`src/secrets.js:7-10`).
- Accesibilidad básica bien (medido en el navegador): 0 botones sin nombre, campos con etiqueta, foco visible de 3 px al tabular, `lang` en la página.

### Hallazgos

**🔴 C1. El servidor de cuentas no existe.** `src/sync/config.js:26` apunta a `hlnobuhxrcwbuunguokw.supabase.co`, y ese nombre no resuelve (NXDOMAIN el 29-dic-2026). La web publicada lleva esa configuración. Por eso:
- al abrir sale la pantalla de cuenta (`src/main.js:180`, `src/screens/login.js`) y entrar o crear cuenta falla;
- la promesa «sincronización entre dispositivos» es falsa hoy;
- si alguna vez hubo datos en ese servidor, ya no están.
Comprobar: `curl -s "https://dns.google/resolve?name=hlnobuhxrcwbuunguokw.supabase.co"` da `"Status":3`. Arreglo: reactivar o crear el proyecto Supabase, o vaciar las dos constantes (la app pasa a modo local y la pantalla de cuenta desaparece sola, `src/screens/login.js` `gateState`).

**🔴 C2. El progreso solo vive en el navegador y nada lo protege.** No se pide almacenamiento persistente (`grep -rn "storage.persist" src` vacío). La sincronización no funciona (C1). La copia de seguridad es manual y no avisa nunca (`grep -rn lastBackup src` vacío). Safari en iPhone borra los datos de una web tras 7 días sin abrirla si no está instalada en la pantalla de inicio. Chrome puede borrarlos si falta espacio. Arreglo S: `navigator.storage.persist()` al arrancar, y un aviso semanal «descarga tu copia».

**🟠 I1. Usuario sin cuenta: cada escritura se copia en una cola que nunca se vacía.** Con la sincronización configurada, `sync.attach()` se engancha aunque no haya sesión (`src/main.js:169`). Cada respuesta del repaso copia la tarjeta entera en `syncState.queue` y reescribe todo ese estado (`src/sync/client.js:470-482`, `mutate` en `:62`). Sin sesión, la cola no se envía nunca. Con 1000 tarjetas, cada respuesta reescribe un bloque de cientos de KB. Comprobar: DevTools → IndexedDB → `meta/syncState` tras 50 respuestas. Arreglo: enganchar solo con sesión.

**🟠 I2. Las pruebas son muchas, pero no protegen lo didáctico.** Las 1506 pasan con la respuesta buena primera en el 84 % de las preguntas (apartado 4). No hay prueba de barajado, de tope de nuevas ni de repetición en la sesión. Y **26 archivos de prueba leen el código como texto** y lo analizan con expresiones regulares, por ejemplo `tests/design-ronda2b.test.mjs:8-16` busca `const AREAS = [...]` dentro de `src/screens/learn.js`. Cambiar el nombre de una constante rompe la prueba sin cambiar nada de lo que ve el usuario. Varios se llaman por la ronda de revisión que los creó (`review2-critical`, `review3-critical`, `review7`, `review8`, `final-minors-b`, `design-ronda2b/c`, `regression-round1`): nadie sabe qué protegen. Arreglo: pruebas por comportamiento y unas pocas de calidad de datos (posición de la respuesta, % de caracteres sobre el nivel, frases sin traducir).

**🟠 I3. El estilo está repartido en 41 módulos.** `styles.css` se declaró «congelado» (`src/screens/learn.js:56`). Desde entonces cada pantalla mete su CSS como texto desde JS (`grep -rln "createElement('style')\|STYLE_ID" src | wc -l` = 41). `learn.js` y `extras.js` inyectan hasta los emblemas de las tarjetas así (`addEmblems`, `src/screens/learn.js:59`, `src/screens/extras.js:50`). Cambiar un color o el modo oscuro obliga a tocar decenas de archivos. Arreglo: descongelar `styles.css` y mover el CSS a archivos por zona.

**🟠 I4. La CSP abre la puerta a todo jsDelivr** (`script-src 'self' https://cdn.jsdelivr.net`, `index.html:13`) solo para cargar el chat WebLLM (`src/chat/webllm-provider.js:34`). Si alguna vez hubiera una inyección, cualquier paquete de jsDelivr podría ejecutarse. Se arregla quitando el chat o sirviendo WebLLM desde el propio sitio.

**⚪ M1. El menú de Aprender descarga los 17 módulos solo para leer sus títulos** (`src/screens/learn.js:81`, `Promise.all(AREAS.map(load))`). Medido: 26 archivos JS y 104 KB en la primera visita; Más, 23 archivos y 78 KB. Los títulos ya están en `hubs.learn.<zona>` del idioma.

**⚪ M2. `learn.js` y `extras.js` repiten el mismo código de menú** (`addEmblems`, `labelKey`, `descriptionKey` y el pintado, unas 60 líneas cada uno). Un `hub.js` común lo deja en una sola copia.

**⚪ M3. Sin red no hay audio nuevo.** El service worker precarga 525 archivos pero 0 mp3 (`sw.js` publicado); un audio solo funciona sin conexión si ya se oyó con red.

**⚪ M4. Lector de pantalla:** en Leer, los 40 títulos en chino no llevan `lang="zh"` (medido en `#/read`), así que se leen con voz española.

**⚪ M5. Herramientas sin declarar:** `package.json` no tiene `devDependencies`, pero `scripts/check-*.mjs` necesitan puppeteer (en `node_modules` hay puppeteer **y** playwright). En otra máquina, `npm install` no deja listas las comprobaciones.

**⚪ M6. El tamaño ya es un coste:** 26 106 líneas de app, 18 233 de pruebas y 2 idiomas para cada texto. Cada función nueva suma unas 700 líneas, sus pruebas y dos archivos de traducción. Quitar lo del apartado 2 es también mantenimiento.

**En curso (no se juzga):** t_69edde60 añade `src/learn/placement*.js`, `src/learn/hanzi-dia*.js` y toca `home.js`, `learn.js` y `exam.js`. t_5415a0fd añade `src/learn/tone-trainer.js` (commit `6e90484`). Ojo: `home.js` (737 líneas) y `learn.js` los tocan las dos tarjetas a la vez.

---

## 7. Veredicto

### Haz esto primero (5)

1. 🔴 **Arregla o apaga la sincronización** (C1) y **quita la pantalla de cuenta al abrir**. S.
2. 🔴 **Protege el progreso:** almacenamiento persistente y aviso semanal de copia (C2). S.
3. 🔴 **Baraja las opciones de las lecciones** (apartado 4). S.
4. 🟠 **Repaso que de verdad funcione:** la lección termina metiendo sus palabras al repaso, tope de nuevas al día y lo fallado vuelve en la misma sesión. S-M.
5. 🟠 **Pantalla de repaso que cabe en el móvil:** modos plegados, botones a la vista y audio automático. S.

### Quita esto (3)

1. **La pantalla de cuenta al abrir** (y la cuenta entera si solo usas un aparato: la copia de seguridad basta).
2. **El chat con IA**, y con él la excepción de jsDelivr en la CSP.
3. **Los duplicados:** 4 pantallas de estadísticas a 1, plan de 30 días o camino (uno solo), y diálogos junto con lecturas.

### Cambia el enfoque (3)

1. **De palabras sueltas a frases con audio:** tarjeta «oigo y entiendo» y botón «guardar frase» en Leer y Diálogos. Es el corazón de Refold.
2. **De muchas pantallas a una sesión diaria:** un botón «Sesión de hoy» (repaso, nuevas, escuchar un diálogo) que termina en Inicio.
3. **De más funciones a mejor contenido:** voz propia para las lecturas, lecturas de HSK 1 que sean de HSK 1, terminar de traducir Tatoeba, y pruebas que vigilen eso en vez de leer el código como texto.

### Riesgos

| Riesgo | Marca |
|---|---|
| Perder todo el progreso (navegador borra datos, sin sync y sin copia automática) | 🔴 |
| Abrir la app y quedarse en una pantalla de cuenta que no funciona | 🔴 |
| Creer que se aprende porque las lecciones salen bien, cuando se acierta eligiendo siempre la primera | 🔴 |
| Montaña de repasos el día que se pulsa «Añadir todas» en varios temas | 🟠 |
| Malos hábitos de pronunciación por la voz del navegador en las lecturas | 🟠 |
| Frustración con lecturas de HSK 1 que tienen un 27 % de caracteres de otros niveles | 🟠 |
| Chino incorrecto del chat con IA que un principiante no detecta | 🟠 |
| Cada función nueva cuesta más por la dispersión del CSS y las pruebas atadas al texto del código | 🟠 |
| `home.js` y `learn.js` tocados por dos tarjetas a la vez (choques al unir) | ⚪ |
