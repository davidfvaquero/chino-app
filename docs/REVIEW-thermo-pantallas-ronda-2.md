# Revisión thermo-nuclear: pantallas nuevas y audio — ronda 2

VEREDICTO: NO APROBADO

## Resumen para David (10 líneas)

1. De los 10 fallos importantes de la primera revisión, 8 están cerrados del todo, 1 a medias (el 5) y 1 cerrado con una parte que se deja aparte con motivo (el 7).
2. El entrenador de tonos ya no da 50 puntos ni salva la racha si pulsas «Terminar» sin contestar.
3. El examen de práctica ya no pone signos («。») como respuesta ni ordenaciones de 15 fichas. Lo comprobé con 600 exámenes hechos con los datos reales.
4. Sin voz del navegador, el examen ya no escribe la respuesta. Si un mp3 falla, «Escuchar todo» usa la voz del navegador. Lo probé en un Chrome real.
5. Un historial roto ya no deja en blanco el examen de nivel.
6. Lo que bloquea es el fallo 5 (teclado en el entrenador de tonos). Enter ya no salta la ronda cuando estás en un botón, pero **el foco se sigue perdiendo** cada vez que eliges un tono. Lo comprobé en un Chrome real.
7. Su prueba pasa porque el DOM falso de las pruebas no se porta como un navegador. Hay que arreglar el código y también esa ayuda de pruebas.
8. Hay 2 problemas nuevos importantes: los contadores de lecciones ya no cuadran entre sí (N3) y un commit de otra tarjeta dejó el proyecto roto en el historial (N2, solo en el historial).
9. Las pruebas pasan (1702 bien, 0 fallos) y la web se construye sin problemas. No hay claves ni frases de tus mazos en los cambios.
10. Para la ronda 3: arreglar el foco del 5 con una prueba que falle con el código de ahora, y hacer que los contadores de N3 digan lo mismo.

---

Revisado: los 11 commits de la tarjeta t_cf7d03bc (`97e960c`, `051ed78`, `100baf2`,
`71bdd44`, `1e3f744`, `935698b`, `8ea7dfa`, `a409bd6`, `5e96fde`, `4e5839e`,
`639136f`), con la base `b0d1ef6` de la primera revisión y `HEAD` = `d22ede9` al revisar
(después solo ha entrado `b4f6936`, que solo añade un documento de cuentas). **Solo lectura:** no he
cambiado código, datos ni pruebas. Este fichero es lo único que se añade.

Comprobaciones hechas:

- `npm test`: **1703 pruebas, 1702 pasan, 0 fallan, 1 omitida** (la de Cuenta sin
  navegador, fuera de este alcance).
- `OUT_DIR=<scratch> node scripts/build.mjs`: correcto, 3128 ficheros, 1921 mp3,
  y el índice cuadra con los ficheros (1921 ↔ 1921).
- Privacidad. El diff de los 11 commits tiene **0** frases de ejemplo del mazo
  privado (857 frases buscadas tal cual) y **0** veces la clave de Azure. En todo el
  historial (`git log --all -p`) la clave aparece **0** veces. En `HEAD` hay 29 frases
  de manual muy comunes (de 4 a 8 hanzi) que también están en tu mazo, pero ya estaban en los
  datos públicos (diálogos, lecturas, Tatoeba) desde noviembre. No las ha traído esta
  ronda y no salen de tu mazo.
- Sondas propias en el directorio temporal (no en el repo):
  - **R1** `probe-r2-exam.mjs`: examen con los datos reales, 200 semillas por nivel, y examen de nivel con 20 semillas en 3 casos de audio.
  - **R2** `probe-r2-focus.mjs`: el entrenador de tonos en Chromium real (Playwright), usado solo con teclado.
  - **R3** `probe-r2-audio.mjs`: `speakAll` en Chromium real con todos los mp3 dando 404 y el service worker bloqueado.

---

## Estado de los hallazgos de `REVIEW-thermo-pantallas.md`

No había críticos (🔴). Los importantes (🟠) son del 1 al 10.

| # | Hallazgo | Estado | Prueba |
|---|---|---|---|
| 1 | Puntos y racha gratis desde el entrenador de tonos **[PUBLICAR]** | **Cerrado** (puntos y racha) | `tone-trainer.js:387` no lanza el evento si `sessionAnswered === 0`. Ahora manda `examLevel`, no `level`. El examen de nivel solo avisa si alguna respuesta no fue «saltar» (`placement.js:75`). Tope de 1 al día por pantalla de práctica (`gamification.js:244-254`). Pruebas: `tone-trainer-ui` y `gamification` «un entrenamiento repetido no compra puntos». Ojo: los contadores ya no cuadran, ver **N3** |
| 2 | Signos como respuesta y ordenaciones de 15 fichas **[PUBLICAR]** | **Cerrado** | Una sola regla, `examSentence` (`exam-gen.js`), para el examen y el examen de nivel. Los distractores salen de `wordPool`. **R1:** HSK 1, 2 y 3 × 200 semillas: **0** preguntas con signo, como mucho **7** fichas y siempre 20 preguntas |
| 3 | Sin voz del navegador, «escucha» enseñaba la respuesta **[PUBLICAR]** | **Cerrado** | Se borra la rama que pintaba `question.prompt`. `canSpeak`/`hasAudio` (`audio.js:92-100`) usan el índice ya cargado (`loadAudioIndex` en paralelo al cargar). `buildExam` y `createPlacement` reciben `playable`. **R1:** sin voz ni mp3, el examen tiene 16 preguntas y 0 de escuchar. El examen de nivel se crea igual en los 3 casos. Con solo mp3, las de escuchar de HSK 4/5/6 bajan a 53/11/3 (con 20 semillas), así que ya no se piden preguntas que nadie puede oír |
| 4 | «Escuchar todo» mudo si el mp3 falla | **Cerrado** | `waitForAudioEnd` devuelve el motivo y un `'error'` hace que `speakFile` devuelva `null`, así que entra la voz del navegador (`audio.js:215-220`). **R3 (Chromium real):** 3 líneas con mp3 en 404 → **3** llamadas a `speechSynthesis.speak` y 932 ms, es decir, espera de verdad a la voz. Ver el menor M4 |
| 5 | Teclado sin «Añadir al repaso» y foco perdido en cada tono **[PUBLICAR]** | **A medias** | Enter en un botón ya es del botón (`tone-trainer.js:667`), y **R2** lo confirma: «Añadir al repaso» con Enter no cambia la ronda. Pero **`restoreFocus` no hace nada en un navegador** y el foco cae en `<body>` tras cada tono. Ver la sección **N1** |
| 6 | Código muerto de «Hanzi del día» y lienzo que tocaba datos | **Cerrado** (salvo los nombres) | `hanzi-dia-practice.js`, `selectHanzi`, `screenData` y `writingStreak` ya no existen (`git grep` vacío en `src` y `tests`). `gradeAttempt` es puro y está en `handwriting-logic.js`. El lienzo ya no importa `storage`, `settings` ni `data-url`. Siguen con el nombre viejo las clases `.hanzi-dia-*` y las claves `hanziDia.*`: es solo de nombre y está anotado en PENDIENTES. **El borrado entró en un commit de otra tarjeta: ver N2** |
| 7 | Tres cargadores HSK, tres glosas y el índice de audio bajado dos veces | **Cerrado** (y lo que falta tiene motivo) | `hsk-data.js` sobre `fetchData` lo usan el examen, el examen de nivel y el entrenador. El entrenador ya no hace `fetch` propio ni vuelve a bajar `audio/index.json`. La glosa del examen y la del entrenador son la misma (`shortGloss`). `glossOf` de «Descomponer» sigue aparte porque trabaja con entradas CC-CEDICT, no con listas HSK; el motivo vale. Quedan `fetch(` propios en `strokes-data`, `radicals`, `pinyin-chart` y `tone-pairs`, pero son de otras pantallas, fuera de este alcance |
| 8 | Utilidades copiadas en `tone-trainer-gen.js` | **Cerrado** | Usa `shuffle` (`random.js`), `makeRng` (`exam-gen.js`) y `syllableToMarks` (`pinyin.js`). `Math.floor(rng() * (i + 1))` ya solo está en `src/random.js`. Se borran las exportaciones que solo usaban las pruebas y `totalsOf`, y el comentario de la cola ya dice lo que hace el código. Restos menores en M3 |
| 9 | Añadir al repaso releía el mazo por palabra | **Cerrado** (lo principal) | `addMany` en «Añadir todos» del examen y en «la palabra y sus hanzis». El botón se desactiva antes y vuelve con «Reintentar» si falla (`exam.js:514-530`). Prueba `exam-addall` (1 `listCards` por lote). **Sigue abierto** lo de `addPhrase`, que comprueba el tope sin bloqueo (estaba en el «Dónde», no en el arreglo) |
| 10 | Historial roto dejaba en blanco el examen de nivel **[PUBLICAR]** | **Cerrado** | `normalizeHistory` (`placement-gen.js:136-146`) se aplica al leer. Hay `loadError`, `startError` y `saveError`, cada uno por su lado. Prueba `placement-ui` «una fila rota…». Detalle en M5 |
| 11-21 | Menores ⚪ | **Sin tocar**, por alcance | Están listados en `docs/PENDIENTES-thermo.md`. Ejemplo: `dist/audio/.azure-done.json` (52 KB) se sigue publicando (14) |

---

## Hallazgos de esta ronda

Marcas: 🟠 importante · ⚪ menor. **[PUBLICAR]** = arreglar antes de publicar.

### N1. 🟠 El foco del entrenador de tonos se sigue perdiendo, y la prueba pasa por un fallo del DOM falso. **[PUBLICAR]**

- **Dónde:** `src/learn/tone-trainer.js:673-683` y `:685-700`. `draw()` guarda
  `document.activeElement`, hace `reset(container)` (que llama a `replaceChildren`) y luego
  `restoreFocus(previous)` sale en cuanto `!container.contains(previous)`. En un
  navegador, el botón que tenía el foco **ya no está en la página** después del `reset`, así que
  `contains` da `false` y **nunca** se devuelve el foco.
- **Comprobado en Chromium real (R2):** foco en el primer tono de una palabra de 2
  sílabas, Enter → el foco queda en `body`. Se completa la palabra con Enter → `body`, no
  «Siguiente». Enter en «Añadir al repaso» → la ronda no cambia (eso sí va bien), pero el
  foco vuelve a `body`. Con teclado o lector de pantalla hay que tabular otra vez por
  toda la página en cada tono, que era justo la segunda mitad del hallazgo 5.
- **Además, el atajo Enter ya no hace nada:** escucha en `container`, y sin foco dentro
  (que es lo normal, porque el foco está en `body`) la tecla no le llega. En R2, con el foco en
  `body`, Enter no pasa de ronda. Antes funcionaba con ratón y Enter. Si el foco
  volviera a «Siguiente», el botón ya haría ese papel, así que este punto se arregla solo
  al arreglar lo de arriba.
- **Por qué pasa la prueba:** en `tests/helpers/fake-dom.mjs:71`,
  `replaceChildren` vacía `children` pero **no pone `parent = null`** en los nodos que
  quita (`remove()` y `append` sí tocan `parent`). El `contains()` que se añadió en
  `1e3f744` sube por ese `parent` que ya no vale y responde `true` para un nodo que ya
  no está. La prueba «el foco sigue la ronda» (`tests/tone-trainer-ui.test.mjs:429`)
  comprueba un comportamiento que el navegador no tiene. Es justo el caso del criterio
  «no aceptar porque las pruebas pasan».
- **Arreglo:** antes del `reset`, calcular
  `const hadFocus = container.contains(document.activeElement)` y pasarle eso a
  `restoreFocus`, no el nodo viejo. En el DOM falso, `replaceChildren` debe poner
  `parent = null` en los hijos que quita, igual que `remove()`. Con eso la prueba actual
  tiene que **fallar** con el código de ahora y pasar con el arreglo.
- **Cómo comprobarlo:** volver a pasar `probe-r2-focus.mjs`. Tras Enter en un tono, el
  foco debe estar en `.tt-tone[data-column="1"]`. Al completar, en `.tt-next`.

### N2. 🟠 El borrado de «Hanzi del día» entró en un commit de sincronización y deja el historial roto en ese punto.

- **Dónde:** `1da7924` («sync: … (N3)», de otra tarjeta) **borra**
  `hanzi-dia-logic.js`, `hanzi-dia-practice.js`, `hanzi-dia.css.js` y sus 2 pruebas.
  `935698b` («escritura: fuera el código muerto…», de esta tarjeta) solo añade los
  `handwriting-*`, aunque su mensaje dice que borra. En `1da7924`,
  `hanzi-write-board.js` sigue importando `./hanzi-dia-practice.js` y
  `./hanzi-dia-logic.js`, que en ese commit **ya no existen**
  (`git cat-file -e 1da7924:src/learn/hanzi-dia-practice.js` → no existe). Así que
  «Descomponer una palabra» y sus pruebas no cargan en ese commit.
- **Por qué importa:** `git bisect` y cualquier vuelta atrás a `1da7924` dan una app
  rota, y el commit de sync mezcla dos cambios que no tienen nada que ver. La causa: dos
  trabajadores comparten el mismo índice de git. Un `git rm` deja el borrado preparado y
  el `git commit` del otro se lo lleva, aunque haya hecho `git add` con rutas exactas.
- **Arreglo:** no se puede deshacer sin reescribir el historial, y eso está prohibido. En
  `HEAD` todo está bien. Para el futuro: hacer commit con rutas,
  `git commit -m … -- <rutas>` (o `--only`), para que un commit no se lleve lo que otro
  dejó preparado en el índice. Anotarlo en PENDIENTES y avisar a las tarjetas que
  trabajan en paralelo.
- **Cómo comprobarlo:** en los commits siguientes,
  `git show --name-only <commit>` solo enseña ficheros de su tarjeta.

### N3. 🟠 El tope de «lección de práctica» es una lista fija en `gamification.js`, y los tres contadores de lecciones ya no cuadran.

- **Dónde:** `src/gamification.js:73` (`PRACTICE_LESSONS = ['tone-trainer',
  'placement', 'exam']`) y `:245-254`. Para esas pantallas, el evento del día se guarda
  como `lesson_done:<id>`, pero `state.events.lesson_done` (`:252`) suma **siempre**.
  Y la semana (`weekTotals`, `:126`) solo suma la clave `lesson_done`.
- **Por qué importa:**
  - Los puntos están bien: 1 vez al día por pantalla.
  - Los logros «Primera lección» y «10 lecciones» (`achievements.json`, regla
    `{ event: 'lesson_done', count }`) y la copia de seguridad (`backup.js:60`) cuentan
    **cada** repetición. 10 vueltas de «Empezar → 1 respuesta → Terminar» dan el logro
    de 10 lecciones en un minuto.
  - El resumen semanal **no cuenta nunca** el examen, el examen de nivel ni el
    entrenador, ni siquiera la primera vez del día. Antes contaba el examen como lección.
    El comentario de `:241-243` dice «repetirla no suma lecciones», pero el código hace
    otra cosa.
  - Tres números para la misma idea («lecciones hechas»), cada uno con una regla
    distinta. Además, el tope depende de un id escrito a mano en una lista. Una pantalla de
    práctica nueva (o las que ya hay: dictado, juegos, mecanografía) no queda cubierta
    si nadie se acuerda de añadirla.
- **Arreglo:** que el evento diga lo que es, por ejemplo `detail.practice: true`
  desde la pantalla que lo lanza, y que `gamification` aplique **una** regla: un evento
  por encima del tope no da puntos ni suma a `events` (o suma a otra clave, como
  `practice_done`). La semana cuenta las de práctica con su tope. Así se borra
  `PRACTICE_LESSONS` y la clave compuesta `capKey`.
- **Cómo comprobarlo:** una prueba con 10 `lesson_done` de `tone-trainer` el mismo
  día: puntos +50, `lessons_10` sin desbloquear y `week.current.lessons === 1`.

### Menores ⚪ nuevos (no bloquean)

- **M1 · Examen de nivel con todo «saltar».** Ya no da puntos (`placement.js:75`), pero
  se sigue guardando en el historial como «pre-HSK 1» (`:65-71`) y se ve en «Tu
  progreso». El comentario dice «no es una estimación», pero se guarda como si lo fuera.
  Mejor no añadir esa fila.
- **M2 · Ramas y textos muertos.** `exam.ttsUnavailable` ya no lo usa nadie (está en los
  dos locales). El aviso «defensivo» de `placement.js:86` no puede salir, porque el banco
  ya se filtra con `canSpeak`. `exam.js:520` copia cada tarjeta (`({ ...card })`) sin
  motivo.
- **M3 · Dos formas de decir lo mismo en `tone-trainer-gen.js`.** `buildPool` acepta
  `audioIndex` **o** `hasAudio` (`audioProbe`, `:233-240`). La pantalla solo usa
  `hasAudio`, y `audioIndex` sigue ahí por 7 usos en pruebas. `gloss = word.es ??
  word.english` (`tone-trainer.js:233`): `es` ya no se rellena. `export { hashSeed,
  mulberry32 }` (`:54`) se vuelve a exportar sin uso. Mejor dejar un solo camino.
- **M4 · Un `error` del mp3 a mitad de sonar repite la línea con la voz del navegador.**
  `speakFile` trata igual un `error` antes de sonar que uno a mitad (por ejemplo, se corta la red
  mientras se descarga). Hoy se oye medio mp3 y luego la frase entera otra vez.
  Bastaría con mirar `audio.currentTime > 0` (o el evento `playing`) para decidir.
- **M5 · `normalizeHistory` acepta `level: null`, `''` o `false` como nivel 0.**
  `Number(null) === 0` pasa la comprobación (`placement-gen.js:141`). Una fila con
  `level: null` sale como «pre-HSK 1» en vez de descartarse. Mejor exigir
  `typeof row.level === 'number'`.
- **M6 · «Se añadieron N tarjetas» cuenta también las que ya estaban** (`exam.js:521`).
  `addMany` devuelve `createdCards`, y ese es el número que hay que enseñar.

---

## Lo que hay que hacer en la ronda 3

1. **N1** [PUBLICAR]: decidir `hadFocus` antes del `reset`, arreglar `replaceChildren` en
   `fake-dom.mjs` y comprobar que la prueba de ahora falla antes del arreglo.
2. **N3**: una sola regla de tope para los eventos de práctica, con los tres contadores
   de acuerdo.
3. **N2**: solo anotarlo y cambiar cómo se hacen los commits (`git commit -- <rutas>`).
   El historial no se toca.
4. Los menores M1-M6 y 11-21 pueden esperar.

## Qué no se ha podido comprobar

- Lector de pantalla real (NVDA/VoiceOver). R2 mira `document.activeElement` en
  Chromium, no lo que anuncia un lector.
- iOS/Safari: allí un clic con el ratón no enfoca el botón, así que el foco tras clic
  puede portarse distinto. No hay aparato para probarlo.
- Voz real del navegador: en R3 `speechSynthesis.speak` está espiado, no suena.
