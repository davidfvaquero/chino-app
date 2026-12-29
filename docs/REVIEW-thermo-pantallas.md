# Revisión thermo-nuclear: pantallas nuevas y audio

Commit revisado: `b0d1ef6`. Solo lectura: no se ha cambiado código, datos ni pruebas.
Alcance: `src/learn/placement*.js`, `src/learn/tone-trainer*.js`,
`src/learn/palabra*.js`, `src/learn/hanzi-dia*.js` + `hanzi-write-board.js` (la
escritura a mano de la palabra del día del diccionario), `src/phrase.js`,
`src/learn/exam*.js`, `src/screens/home.js`, el botón de Google en Cuenta,
`src/audio.js` (y su uso en `dialogues.js` y `read.js`),
`scripts/build-audio-azure.py`, `public/audio/`.

Pruebas del alcance: `node --test` sobre 18 ficheros (placement, tone-trainer, palabra,
hanzi-dia, home, phrases, exam, audio, dialogues): **231 pasan, 0 fallan**.
Sondas propias en el directorio temporal (no en el repo): `probe-pantallas.mjs`,
`probe-audio.mjs`, `probe-cov.mjs`. Sus resultados se citan como **P1…P6**.

---

## Resumen para David (15 líneas)

1. **Veredicto: NO APROBADO.** No hay nada roto del todo, pero hay 10 fallos importantes y 5 son para arreglar antes de publicar.
2. El audio propio va muy bien. Hay 1921 mp3, el índice cuadra con los ficheros (0 que falten y 0 sobrantes) y las 597 líneas de las lecturas ya tienen voz.
3. El script de Azure no guarda la clave en el repo ni en el historial. La lee de un fichero privado fuera del proyecto.
4. Fallo 1: el entrenador de tonos da **50 puntos y salva la racha** si pulsas «Terminar» sin contestar nada. Se puede repetir sin límite.
5. Fallo 2: el examen de práctica sigue poniendo **signos («。», «？») como respuesta** en la mitad de las preguntas de «falta una palabra». Ya salió en la revisión anterior.
6. Fallo 3: si el móvil no tiene voz del navegador, el examen **escribe la respuesta** en la pregunta de escuchar. Pasa aunque el mp3 exista.
7. Fallo 4: si un mp3 falla (sin red, por ejemplo), «Escuchar todo» en Diálogos y Leer se queda **mudo** y no usa la voz del navegador.
8. Fallo 5: en el entrenador de tonos, **con teclado no puedes pulsar «Añadir al repaso»**: la tecla Enter siempre pasa a la siguiente palabra.
9. Fallo 10: en el examen de nivel, un dato del historial roto (puede llegar de otro aparato) **deja la pantalla en blanco**.
10. Hay código muerto: «Hanzi del día» ya no existe, pero su lógica y sus pruebas siguen en el proyecto.
11. Hay código repetido. La lista HSK se carga de 3 formas distintas y hay 3 reglas para elegir el significado corto. El entrenador de tonos trae su propio barajado y su propia forma de poner los tonos.
12. Añadir varias palabras al repaso relee todo el mazo una vez por palabra. Con un mazo grande de Anki eso va lento en el móvil.
13. El estilo repartido entre muchos ficheros ha ido a más: ahora son 46 (antes 41).
14. Lo bueno: la lógica está bien separada de la pantalla, las pruebas nuevas comprueban comportamiento real y el examen de nivel coloca bien (P5b).
15. Haz primero los hallazgos 1, 2, 3, 5 y 10 (marcados [PUBLICAR]). Son cambios pequeños.

---

## Estado de lo que ya se dijo antes (afecta a este alcance)

| Hallazgo anterior | Estado | Prueba |
|---|---|---|
| `REVIEW-app-chino` §4 🟠 «Las lecturas casi no tienen voz propia» | **Cerrado** | 597 de 597 líneas de `public/data/readings/*` tienen mp3 (`probe-audio.mjs`) |
| §4 🟠 «Falta una palabra» ofrece signos | **Abierto** | P3: 204 de 400 preguntas «falta» (200 semillas, HSK 1) llevan un signo como opción o respuesta. Hallazgo 2 |
| §4 🟠 Ordenar con 13-16 fichas | **Abierto** | P3: 34 de 1000 preguntas de ordenar tienen más de 10 fichas, con un máximo de 15. Hallazgo 2 |
| §4 ⚪ Sin voz del navegador, «escuchar» se responde sola (`exam.js:449`) | **Abierto (ha empeorado)** | Ahora pasa aunque haya mp3. Hallazgo 3 |
| §6 ⚪ M3 «Sin red no hay audio nuevo» | **Abierto** | Hallazgo 13 |
| §6 🟠 I3 CSS repartido en 41 módulos | **Abierto, ha crecido a 46** | Hallazgo 19 |
| §6 🟠 I2 Pruebas que leen el código como texto | **Mejor en lo nuevo** | `placement`, `tone-trainer`, `audio-chain` y `phrases` prueban comportamiento. Queda `tests/tone-trainer-ui.test.mjs:341` (hallazgo 19) |
| §7 «Oigo y entiendo» + «Guardar frase» | **Hecho** | `src/phrase.js` y el modo `listen` de `src/screens/review.js:796-798` |
| §7 «Sesión de hoy» | **Hecho** | `src/screens/home.js:707-713` |
| `REVIEW-thermo-cuentas` 5 y 6 (vuelta de Google, enlace de cuentas) y 19 (`ensureStyles` copiado) | **No se repiten** | El botón de Google (`src/sync/providers.js:160-171`) no tiene hallazgos nuevos aparte de esos |

---

## Hallazgos

Marcas: 🔴 crítico · 🟠 importante · ⚪ menor. **[PUBLICAR]** = arreglar antes de publicar.

### 1. 🟠 Puntos y racha gratis desde el entrenador de tonos (y un «nivel» falso en logros). **[PUBLICAR]**

- **Dónde:** `src/learn/tone-trainer.js:538` (botón «Terminar» del modo «sin límite», visible desde la primera ronda) → `finishSession` `:409-419`, que lanza `chino:lesson_done` aunque `sessionAnswered === 0`. En `src/gamification.js:53` `lesson_done` da 50 puntos, y `DAILY_CAPS` (`:63-65`) solo pone tope a `example_played`. Además el detalle lleva `level: 'tone-trainer'` (`tone-trainer.js:416`), así que `gamification.js:245-246` apunta una «lección» en `state.levels['tone-trainer']`. Eso es justo lo que `exam.js:16-19` evita a propósito usando `examLevel`.
- **Por qué importa:** en cada toque de «Empezar» y luego «Terminar» sumas 50 puntos y un día de racha sin estudiar. El examen de nivel hace lo mismo si saltas las 30 preguntas (`placement.js:66`). Los números de Inicio (puntos, nivel, racha) dejan de decir la verdad. Además hay dos contratos para el mismo evento.
- **Arreglo:** no lanzar el evento si `sessionAnswered === 0` (ni en el examen de nivel si todo fue «saltar»). Usar `examLevel` (o un campo `area`) en vez de `level` en el entrenador. Poner tope diario a `lesson_done` por `lessonId` de práctica (`tone-trainer`, `placement`, `exam`).
- **Cómo comprobarlo:** una prueba con `window.dispatchEvent` espiado: «Empezar», «Terminar» sin respuestas → 0 eventos. Tras 10 rondas, `getStats().points` sube 50 y `state.levels` no tiene la clave `tone-trainer`.

### 2. 🟠 El examen de práctica sigue haciendo preguntas con signos y ordenaciones de 15 fichas. **[PUBLICAR]**

- **Dónde:** `src/learn/exam-gen.js:251-285` (`readingQuestion` trocea la frase con `segmentSentence`, signos incluidos, y usa como distractores fichas de otras frases) y `:287-299` (`orderQuestion` sin tope de fichas). Las frases llegan de `exam.js:68-105` con su «。».
- **Por qué importa:** P3: **204 de 400** preguntas «falta una palabra» tienen un signo como opción o respuesta, y hay ordenaciones de hasta **15 fichas** en HSK 1. El examen de nivel ya lo resolvió: `placement-gen.js:47-61` quita los signos del final, exige solo hanzi, mínimo 3 fichas y todas de la lista HSK. Hay dos reglas para la misma idea («una frase usable en un examen») y la buena solo la usa una pantalla.
- **Arreglo:** mover el filtro de `splitSentences` a `exam-gen.js` como `examSentence(row, wordLevels)` (sin signos, solo hanzi, de 3 a 8 fichas, todas conocidas). Que `buildExam` lo aplique a `sentencePool` y que el examen de nivel lo importe. Los distractores de «falta» deben salir de `wordPool`, no de trozos de frases.
- **Cómo comprobarlo:** volver a pasar P3 (`probe-pantallas.mjs`): 0 preguntas con signos y como mucho 8 fichas. Y una prueba en `tests/exam.test.mjs` que recorra 200 semillas con los datos reales.

### 3. 🟠 Sin voz del navegador, «escucha y elige» enseña la respuesta, aunque el mp3 exista. **[PUBLICAR]**

- **Dónde:** `src/learn/exam.js:187` (`noTts: !isTtsAvailable()`), `:437` (aviso «no hay voz») y `:449` (pinta `question.prompt`, que en modo `hanzi` es la respuesta: P4, 2 de 2). `src/learn/placement.js:74` decide el aviso solo con `isTtsAvailable()`.
- **Por qué importa:** HSK 1-3 tienen mp3 para el 100 % de las palabras (`probe-cov.mjs`: 150/150, 151/151, 297/297). En un navegador sin `speechSynthesis` (algunos Android WebView, Firefox en Linux) el audio sí suena, pero la pantalla dice que no y además escribe la respuesta. En el examen de nivel pasa lo contrario: HSK 4-6 casi no tienen mp3 (21/598, 8/1300, 1/2499). Sin voz del navegador esas preguntas de escuchar no se pueden contestar, el aviso no lo explica y saltarlas no puntúa.
- **Arreglo:** que `audio.js` exporte `canSpeak(text)`, que devuelve true si el índice tiene el texto o si hay voz del navegador, usando el índice que ya tiene en caché. `buildExam` y `createPlacement` reciben un predicado `playable` y no crean preguntas `listen` que no se puedan oír. Se borra la rama `exam.js:449`.
- **Cómo comprobarlo:** una prueba con `globalThis.speechSynthesis = undefined` y un índice con la palabra: no hay aviso, no se pinta el hanzi y el audio suena. Con un índice vacío no se generan preguntas `listen`.

### 4. 🟠 «Escuchar todo» se queda mudo si un mp3 falla: no cae a la voz del navegador.

- **Dónde:** `src/audio.js:136-139` (el evento `error` resuelve la espera igual que `ended`) y `:176-179` (`Promise.race([end, …])` devuelve el `audio` como éxito). El comentario de `:10` promete «a file that fails → speechSynthesis».
- **Por qué importa:** P1: con un fichero que da `error`, `speakAndWait` devuelve `{ ok: true }` y la voz del navegador se usa **0 veces**. En el navegador real el evento `error` llega antes de que `play()` falle, así que gana la carrera. `speakAll` (Diálogos, `dialogues.js:377`, y Leer, `read.js:293`) se salta esa línea en silencio. Sin red y con mp3 no guardados (hallazgo 13), el diálogo entero «suena» en milisegundos sin sonido y el botón vuelve a «Escuchar todo». Un `speak()` suelto sí cae a la voz del navegador: el mismo fallo se trata de dos maneras.
- **Arreglo:** que `waitForAudioEnd` resuelva con un motivo (`'ended' | 'error' | 'timeout' | 'stopped'`). Si es `'error'` antes de sonar, `speakFile` devuelve `null` y `runSpeak` pasa a `speakTts`. Un solo camino para los dos modos.
- **Cómo comprobarlo:** añadir a `tests/audio-chain.test.mjs` un `FakeAudio` que emita `error`. `speechSynthesis.speak` debe llamarse una vez y `speakAll` debe tardar lo que dura la voz, no 0 ms.

### 5. 🟠 Entrenador de tonos: el teclado no llega a «Añadir al repaso» y el foco se pierde en cada tono. **[PUBLICAR]**

- **Dónde:** `src/learn/tone-trainer.js:685-690` y `:710`: un `keydown` en **todo el documento** cancela Enter y Espacio y pasa de ronda en cuanto hay resultado, esté donde esté el foco. `:382-387` y `:693-707`: cada tono elegido repinta toda la tarjeta (`reset(container)`) y el botón con foco desaparece.
- **Por qué importa:** con teclado o lector de pantalla, tras contestar no se pueden usar «Añadir al repaso», «Más despacio», «Terminar» ni el enlace de créditos: Enter siempre lleva a «Siguiente». Con dos o más sílabas, tras elegir el primer tono el foco vuelve al principio de la página y hay que tabular otra vez por toda la pantalla. Es la única pantalla nueva sin gestión de foco (`palabra.js:413` y `placement.js:37` sí la tienen).
- **Arreglo:** escuchar en `container`, no en `document`, e ignorar la tecla si `event.target.closest('button, a, input, select')` no es el propio botón «Siguiente». Tras `draw()`, devolver el foco a `[data-column="<siguiente>"] [aria-pressed]`, o a «Siguiente» cuando hay resultado.
- **Cómo comprobarlo:** en el navegador, contestar con teclado una palabra de 2 sílabas sin tocar el ratón, ir con Tab a «Añadir al repaso», pulsar Enter → aparece «Añadida» y la ronda no cambia.

### 6. 🟠 Código muerto de «Hanzi del día», y el lienzo «puro» depende de almacenamiento y red.

- **Dónde:** `src/learn/hanzi-dia-practice.js:11-28` (`getPracticeLevel`, `savePracticeLevel`, `loadPractice`) y `src/learn/hanzi-dia-logic.js:40-69` y `:87-93` (`selectHanzi`, `screenData`, `writingStreak`) **no los importa ningún módulo de `src/`**: solo `tests/hanzi-dia.test.mjs` y `tests/hanzi-dia-ui.test.mjs`. `palabra.js:10-11` dice que esa pantalla ya no existe. Mientras, `hanzi-write-board.js:24` importa `gradeAttempt` de `hanzi-dia-practice.js`, que a su vez importa `storage`, `settings` y `fetchData` (`:2-6`). `loadPractice` además falla con `entry` nulo (`:27`, `entry.hanzi`).
- **Por qué importa:** unas 90 líneas y dos ficheros de pruebas protegen algo que el usuario no ve. Los nombres (`hanzi-dia`, `hanziDia.*` en las traducciones, `ensureDailyHanziStyles`) engañan: hoy es el lienzo de escritura de «Descomponer una palabra». El lienzo, que solo dibuja, carga la capa de datos por un import mal puesto.
- **Arreglo:** mover `gradeAttempt` a `hanzi-dia-logic.js`. Borrar `hanzi-dia-practice.js`, `selectHanzi`, `screenData`, `writingStreak` y sus pruebas. Renombrar `hanzi-dia-*` a `handwriting-*` (lógica, CSS y claves).
- **Cómo comprobarlo:** `grep -rn "hanzi-dia-practice" src` vacío. `hanzi-write-board.js` no importa nada de `storage`, `settings` ni `data-url`. `npm test` en verde.

### 7. 🟠 Tres cargadores de la lista HSK, tres reglas de «significado corto» y el índice de audio descargado dos veces.

- **Dónde:**
  - Carga: `placement.js:16-24` (6 listas HSK, todas las frases de Tatoeba y 4 índices de lecciones, con `Promise.all`; si falla uno, falla todo), `exam.js:51-105` (HSK 1-3 más lecturas y lecciones; se degrada por nivel) y `tone-trainer.js:202-236` (su **propio `fetch`**, sin `fetchData`: se salta la caché `jsonCache` y la elección de idioma de `data-url.js`, y mezcla `es/hsk` a mano).
  - Significado: `exam-gen.js:92-116` (`shortGloss` + `CROSS_REFERENCE`), `palabra-logic.js:45-54` (`isClean`/`glossOf`, otra lista de «véase/variante») y `tone-trainer.js:262` (`es ?? english`, sin limpiar).
  - Índice de audio: `tone-trainer.js:218` vuelve a bajar `audio/index.json` (81 KB), que `audio.js:68-80` ya tiene en caché.
- **Por qué importa:** la misma palabra muestra un significado distinto en el examen, en «Descomponer» y en el entrenador. Un arreglo en la lista de remisiones hay que hacerlo dos veces. El examen y el examen de nivel miden «nivel HSK» con frases de fuentes distintas: Tatoeba en uno, lecturas y lecciones en el otro.
- **Arreglo:** un `src/learn/hsk-data.js` con `loadHskWords(levels)` sobre `fetchData`, que ya resuelve el idioma, y una sola `gloss(entry)` en `exam-gen.js` (o en un `gloss.js`) que usen las tres pantallas. `audio.js` exporta `hasAudio(text)` (ver hallazgo 3) y el entrenador deja de bajar el índice.
- **Cómo comprobarlo:** `grep -rn "\bfetch(" src/learn` vacío. En la pestaña Red, `audio/index.json` se pide una sola vez por sesión. Una prueba: `gloss()` de 书 da «libro» en las tres pantallas.

### 8. 🟠 `tone-trainer-gen.js` copia utilidades que ya existen y exporta API solo para las pruebas.

- **Dónde:** `src/learn/tone-trainer-gen.js:106-113` (otro Fisher-Yates: `src/random.js:8` es «the one shuffle»), `:100-103` (`createRng` = `makeRng` de `exam-gen.js:80`), `:117-224` (`normalizeUmlaut`, `MARKS`, `markIndex`, `toneMark`: `src/pinyin.js:43` ya tiene `syllableToMarks`) y `:50-52` (vuelve a exportar `hashSeed`/`mulberry32`). Exportaciones que solo usan las pruebas: `pairKeyOf`, `pairKeyOfWord`, `poolPairs`, `wordsWithSyllables`, `sessionProgress`, `answerSyllables`, más el envoltorio idéntico `totalsOf` (`tone-trainer.js:148-150`). El comentario de `:87` dice «oldest dropped», pero `:614` ordena por `dueRound` y `slice(0, 12)` tira el fallo **más nuevo**.
- **Por qué importa:** unas 110 líneas repetidas. Dos reglas para poner la tilde del tono pueden dar resultados distintos, y cada copia hay que mantenerla por separado. El fichero (632 líneas) y su prueba (375) crecen por una API que la pantalla no usa.
- **Arreglo:** importar `shuffle` de `random.js`, `makeRng` de `exam-gen.js` y `syllableToMarks(\`${text}${tone}\`)` de `pinyin.js`. Borrar las exportaciones sin uso y `totalsOf`. Corregir el comentario o el recorte de la cola.
- **Cómo comprobarlo:** `grep -c "Math.floor(rng() \* (i + 1))" src -r` = 1 fichero (`random.js`). Las pruebas del entrenador siguen en verde.

### 9. 🟠 Añadir varias palabras al repaso relee el mazo entero una vez por palabra, y el botón del examen no maneja errores.

- **Dónde:** `src/learn/exam.js:522-527` (`for … await addToReview`, sin `try/catch`; el botón no se desactiva hasta el final, así que un doble toque lanza dos bucles; un fallo deja un rechazo sin atender y el texto sin cambiar), `src/learn/palabra.js:434-438` (la palabra y cada hanzi, en bucle). Cada `addToReview` llama a `listCards()` (`src/srs.js:280`). `addPhrase` (`srs.js:346-351`) también lee todo el mazo y comprueba el tope antes de escribir sin bloqueo: dos frases guardadas a la vez pueden pasar de 10.
- **Por qué importa:** `addMany` existe para esto (`srs.js:297`, «una sola `listCards()` por lote», REVIEW-2 I12). Con un mazo de Anki de miles de tarjetas, «Añadir todas» del examen (hasta 20) hace 20 lecturas completas en el móvil.
- **Arreglo:** `addMany(cards)` en el examen y en «Añadir la palabra y sus hanzis». Desactivar el botón antes de empezar, con `try/catch` y mensaje de error.
- **Cómo comprobarlo:** una prueba que espía `listCards`: «Añadir todas» con 10 fallos → 1 llamada. Un `addMany` que falla → el botón vuelve a estar activo y dice «Reintentar».

### 10. 🟠 Examen de nivel: un historial roto deja la pantalla en blanco, y `state.error` mezcla tres errores. **[PUBLICAR]**

- **Dónde:** `src/learn/placement.js:122` lee `placement:history` del almacén `progress`, que se sincroniza (`src/sync/merge.js:22`), y solo comprueba que sea un array. `:31` hace `Intl.DateTimeFormat(…).format(new Date(date))` con cada fila: P6, una fecha no válida lanza `RangeError: Invalid time value` y `draw()` revienta. `state.error` (`:28`) se usa para «no cargaron los datos» (`:122`), «no se pudo empezar» (`:51`) y «no se guardó el historial» (`:63`). Tras fallar el guardado, «Otra vez» enseña en la pantalla de inicio el aviso `placement.error` de datos que sí cargaron.
- **Por qué importa:** el historial viene de otros aparatos sin validar (`REVIEW-thermo-cuentas` 13). Una sola fila rara, de una versión vieja o de otro aparato, deja «Examen de nivel» inutilizable para siempre, y ningún botón lo arregla.
- **Arreglo:** un `normalizeHistory(value)` en `placement-gen.js` que se quede solo con `{ date: ISO válido, level: entero 0-6 }`, aplicado al leer. Separar `loadError` y `saveError`.
- **Cómo comprobarlo:** `storage.set('progress', 'placement:history', [{ date: 'x', level: 'a' }, { date: '2026-12-01T00:00:00Z', level: 2 }])` → la pantalla abre y enseña solo la fila buena. Con un fallo de guardado simulado, «Otra vez» no muestra el aviso de carga.

### 11. ⚪ Examen y examen de nivel repintan toda la pregunta en cada ficha y mueven el foco.

- **Dónde:** `src/learn/placement.js:32-38`: cada `draw()` lleva el foco al título, así que en «ordenar» el lector de pantalla vuelve a leer «Pregunta n de 30» con cada ficha. `exam.js:203-211` hace `container.focus()` en cada repintado. `placement.js:78`: `aria-label` en un `div` sin `role`, que el lector no lee. En el examen, tras contestar, «Correcto/Incorrecto» (`exam.js:486`) no tiene `role="status"`.
- **Arreglo:** repintar solo las zonas «elegidas» y «fichas», dejar el foco en la siguiente ficha libre, poner `role="group"` en el contenedor y `role="status"` en la respuesta.
- **Cómo comprobarlo:** con NVDA o VoiceOver, ordenar una frase de 4 fichas: se anuncia cada ficha y no el título.

### 12. ⚪ El tope de espera del audio no tiene en cuenta la velocidad.

- **Dónde:** `src/audio.js:115-118`: el tope es `duration × 1000 + 1500` y no divide entre `playbackRate`.
- **Por qué importa:** P2: un clip de 1 s a velocidad 0,25 (dura 4 s) se corta a los 2,5 s (`paused: true`, no había terminado). Hoy no pasa porque Diálogos usa 0,9, pero en cuanto «Escuchar todo» tenga velocidad lenta, se cortarán las frases largas.
- **Arreglo:** `audio.duration / (audio.playbackRate || 1) * 1000 + WAIT_MARGIN_MS`.
- **Cómo comprobarlo:** P2 debe resolver a unos 4000 ms con `paused: false`.

### 13. ⚪ Sin red no hay audio, y la caché de mp3 se borra en cada versión (M3 sigue abierto).

- **Dónde:** `sw.js:107-124`: los mp3 no son `/data/*.json`, así que pasan por `shellStrategy` (`:90-105`). El `<audio>` pide por rangos, y el servidor contesta `206`, que `cache.put` no acepta. Esa promesa rechazada no se recoge (`:96`). Además `SHELL_CACHE` lleva un hash de todo `dist`, mp3 incluidos (`scripts/build.mjs:96-101`), y `activate` (`sw.js:47-55`) borra todo lo que no sea la caché actual.
- **Por qué importa:** son 18 MB de audio (`probe-audio.mjs`, 9,4 KB de media) que en la práctica nunca quedan guardados, y si alguno se guarda, desaparece en el siguiente despliegue. Junto con el hallazgo 4, Diálogos sin red se queda mudo. Esto sale de leer el código; no lo he comprobado en un navegador.
- **Arreglo:** una caché `chino-audio-<hash de index.json>` propia. Al pedir un mp3, hacer `fetch(new URL(url))` sin rango, guardar el `200` y contestar los rangos desde ese fichero completo (o devolver el fichero entero). Que `activate` no borre la caché de audio si su hash no cambia.
- **Cómo comprobarlo:** DevTools → escuchar un diálogo → desconectar → recargar → «Escuchar todo» suena. Application → Cache Storage → `chino-audio-*` con los mp3.

### 14. ⚪ `build-audio-azure.py`: sin claves, pero con rutas de tu máquina y una lista interna que se publica.

- **Bien:** ni la clave ni el fichero `.env` están en el repo ni en el historial (`git log --all -S "AZURE_SPEECH_KEY="` vacío; ningún `[0-9a-f]{32}` en `scripts/`, `src/` ni `docs/AUDIO-AZURE.md`). El fichero está fuera del repo con permisos `0600` (carpeta `0700`). Los errores HTTP solo dan el código (`:154-167`).
- **Dónde:** `scripts/build-audio-azure.py:61` (`/home/homelab/anki-privado/azure.env`) y `:63` (`/home/homelab/.hermes/tools/ffmpeg-…`) son rutas fijas de tu servidor. `read_env` (`:96-114`) no rechaza un fichero que otros puedan leer. `ssml()` llama a `legacy()` (`:124`), que vuelve a cargar `build-audio.py` en **cada** clip (unas 1900 veces). `DONE_PATH` (`:59`) está en `public/audio/`, así que `.azure-done.json` (52 KB) se sube con la web.
- **Arreglo:** `--env` sin valor por defecto (o `~/.config/chino-app/azure.env`) y salir si `stat().st_mode & 0o077`. `FFMPEG` desde `PATH` o una variable de entorno. Pasar `mod` a `ssml()`. Llevar `DONE_PATH` a `scripts/audio/`.
- **Cómo comprobarlo:** `grep -n homelab scripts/build-audio-azure.py` vacío. `ls dist/audio/.azure-done.json` no existe tras `npm run build`.

### 15. ⚪ «Descomponer una palabra»: esperas que no se cancelan y errores que se tragan en silencio.

- **Dónde:** `src/learn/palabra.js:388-414`: cada recorrido de escritura solo comprueba `disposed` (de toda la pantalla) y su `index` local. Si cierras, repites en «Solo» o haces otra búsqueda mientras cargan los trazos, el recorrido viejo crea un lienzo en un panel que ya no está en la página (temporizadores y foco perdidos). `:486-491`: al elegir una opción no se mira `runToken`, así que un clic lento pinta encima de una búsqueda más nueva. `:390` y `:414`: un hanzi sin trazos, o con error al cargarlos, se salta sin avisar.
- **Arreglo:** un `alive` por recorrido, que `closeWriter` pone a false y que se comprueba en el `then`. `const token = runToken` en el clic de opción. Avisar con `palabra.noStrokes` en vez de saltar.
- **Cómo comprobarlo:** una prueba con `loadStrokes` lento: abrir el recorrido, cerrarlo antes de que cargue → no se crea ningún lienzo.

### 16. ⚪ Con teclado, el lienzo «escribe solo» y suma como escrito bien.

- **Dónde:** `src/learn/hanzi-write-board.js:257-263`: Enter envía la mediana exacta del trazo. `palabra.js:395-397` lo cuenta como `'ok'` y, al terminar, como «Escrita hoy» (`:421-422`).
- **Por qué importa:** pulsar Enter 10 veces da «Escrito N veces» y «Escrita hoy ✓» sin escribir nada. Está bien tener un acceso por teclado, pero no debe sumar como práctica.
- **Arreglo:** pasar `{ assisted: true }` a `onComplete` cuando se ha usado el teclado y no contarlo en `hanziWrites` ni en «Escrita hoy».
- **Cómo comprobarlo:** una prueba en `tests/palabra-write.test.mjs` que pulsa Enter en todos los trazos: `hanziWrites` no cambia.

### 17. ⚪ `phrase.js`: un fallo sin atender y un campo `english` que a veces lleva español.

- **Dónde:** `src/phrase.js:123` llama a `showWords()` sin `await` dentro del `try`. Si `segment` falla (`:148`), el rechazo queda sin atender y no salen las fichas ni ningún mensaje. `:55-66`: `phraseEntry` copia la traducción en `english` **y** en `meaningEs`, así que en español `english` contiene español. `:157`: `aria-pressed` en un botón que es una acción, no un interruptor, y después queda desactivado.
- **Arreglo:** `await showWords()` con `try/catch` y `say('phrase.error')`. Un solo campo `translation` con `lang` (o `meaningEs` solo si el idioma es `es`). Quitar `aria-pressed` y anunciar el resultado en `status`.
- **Cómo comprobarlo:** una prueba con `segmentFn` que lanza un error: aparece «phrase.error» y no hay `unhandledRejection`.

### 18. ⚪ Inicio: 50 lecturas una detrás de otra, exportaciones sin uso y tres caminos al repaso.

- **Dónde:** `src/screens/home.js:372-380` (`progressMapOf` espera cada `getProgress` en serie, unas 50 lecturas de IndexedDB cada vez que se abre Inicio). Sin uso en `src/` y usadas solo por las pruebas: `findNextLesson` (`:64-70`), `chooseNextStep` (`:76-81`) y los alias `dayKey`/`dayNumber` (`:32-35`). Arriba hay tres botones a lo ancho («Sesión de hoy», «Continuar», «Examen de nivel», `:707-722`) más la tarjeta de repaso (`:609-634`): con tarjetas pendientes, el repaso se abre desde tres sitios.
- **Arreglo:** una sola lectura de todo el progreso (`storage.getAll('progress')`) o un `Promise.all`. Borrar las exportaciones muertas y sus pruebas. Enseñar «Examen de nivel» solo mientras no haya resultado guardado.
- **Cómo comprobarlo:** contar las transacciones de IndexedDB al abrir Inicio: 1 en vez de unas 50.

### 19. ⚪ Lo anterior que ha ido a más: CSS repartido y pruebas que leen el código.

- **Dónde:** 46 módulos inyectan su propio `<style>` (`probe-cov.mjs`; eran 41 en `REVIEW-app-chino` I3). Cada pantalla de este alcance añadió el suyo: `tone-trainer.js:46-107` (60 líneas), `home.js:182-341` (160), `palabra.js:54-74`, `phrase.js:22-27`, `providers.js:115-127`, y `placement.js:7` usa el CSS del examen importando **toda** la pantalla `exam.js`. Pruebas: `tests/tone-trainer-ui.test.mjs:341-342` busca una regla CSS con una expresión regular en el código fuente. `tests/placement-ui.test.mjs` solo prueba dos utilidades exportadas para la prueba; `render()` (fases, guardar el historial, errores) no tiene prueba.
- **Arreglo:** sacar los CSS a `src/styles/<zona>.css` (I3). Que `placement` importe un `exam.css.js` y no la pantalla entera. Una prueba de `render()` del examen de nivel con almacenamiento falso: 30 respuestas → historial guardado → resultado.
- **Cómo comprobarlo:** `grep -rln "createElement('style')" src | wc -l` baja en vez de subir.

### 20. ⚪ Comentarios que no dicen la verdad y código sin uso en el examen.

- **Dónde:** `src/learn/exam.js:4` y `exam-gen.js:39` («solo niveles cuyo fichero existe», «level 3+ only when the data file exists»): `LEVELS` está fijo en `[1, 2, 3]` y los ficheros HSK 4-6 existen. `exam.js:201` (`correctSoFar`) no se usa. `palabra-logic.js:38` documenta una conversión de pinyin encima de `toList`, que no la hace.
- **Arreglo:** corregir los comentarios (o leer los niveles del manifiesto) y borrar `correctSoFar`.

### 21. ⚪ Dos pitidos distintos, uno de ellos crea un `AudioContext` por acierto.

- **Dónde:** `src/learn/tone-trainer.js:171-190` crea un `AudioContext` nuevo en cada acierto. `hanzi-write-board.js:168-183` reutiliza uno. iOS limita los contextos y avisa cuando se crean muchos.
- **Arreglo:** un `beep({ frequency, duration })` en `audio.js` con un único contexto perezoso, que usen los dos.

---

## Qué falta o no se ha podido comprobar

- Hallazgo 13 (mp3 en la caché del service worker) y el comportamiento del foco (5 y 11) salen de leer el código; no los he probado en un navegador real.
- El flujo de Google en un iPhone con la app instalada (si la vuelta de OAuth regresa a la app o a Safari) no lo he probado; necesita un aparato.
- No se ha medido memoria ni tiempo en un móvil real. `createPlacement` tarda 59 ms en Node (P5); en un móvil lento, de 5 a 10 veces más en cada «Empezar».
