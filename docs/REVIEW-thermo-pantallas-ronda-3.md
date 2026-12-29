# Revisión thermo-nuclear: pantallas nuevas y audio — ronda 3

VEREDICTO: APROBADO CON RESERVAS

## Resumen para David (10 líneas)

1. Los dos fallos que se podían arreglar (N1 y N3) están cerrados y comprobados.
2. N1: en el entrenador de tonos, el foco ya no se pierde. Lo probé en un Chrome real usando solo el teclado.
3. Tras elegir un tono, el foco pasa a la sílaba siguiente. Al terminar la palabra, va a «Siguiente», y al pulsar «Siguiente» vuelve a la primera sílaba.
4. La prueba de esto ahora es de verdad: falla con el código viejo y pasa con el nuevo. La ayuda de pruebas que mentía está arreglada.
5. N3: la práctica (entrenador, examen y examen de nivel) da 50 puntos una vez al día **en total**, no una vez por pantalla. Está apuntado y es una decisión razonable.
6. Repetir «Terminar» 10 veces ya no da logros ni infla la semana: lo comprobé con los logros reales.
7. N2 (un commit viejo de otra tarjeta que dejó el proyecto roto en el historial) no se puede arreglar sin reescribir la historia, y eso está prohibido. Está anotado. Los commits nuevos ya no mezclan ficheros de otras tarjetas.
8. Las pruebas pasan (1716 bien, 0 fallos, 1 omitida) y la web se construye bien (3128 ficheros, 1921 mp3).
9. No hay frases de tus mazos ni la clave de Azure en los cambios, en el historial ni en la web construida.
10. Las reservas son menores: N2 queda en el historial, el foco se pierde tras «Añadir al repaso», y juegos, dictado y mecanografía todavía no usan el tope de práctica. Nada de esto bloquea.

---

Revisado: los commits de la tarjeta t_55bf655a, `9da03c8` (N1), `6e13dc0` (prueba
estable), `9f6bcc1` (N3) y `72db932` (PENDIENTES). La base es `4e3ac88` (revisión de la
ronda 2). `HEAD` = `a42e096` al revisar. **Solo lectura:** no he cambiado código, datos
ni pruebas. Este fichero es lo único que se añade.

Comprobaciones hechas:

- `npm test`: **1717 pruebas, 1716 pasan, 0 fallan, 1 omitida**. No hay avisos de
  «asynchronous activity» ni `unhandledRejection` en el log.
- `OUT_DIR=<scratch> node scripts/build.mjs`: correcto, **3128 ficheros, 1921 mp3**.
- Privacidad. El diff `9da03c8^..72db932` tiene **0** de las 860 frases de ejemplo del
  mazo privado (búsqueda exacta) y **0** veces la clave de Azure. La clave aparece **0** veces en
  todo el historial (`git log --all -p`), en `HEAD` (`git grep`) y en la web construida.
- Alcance: desde `4e3ac88`, de este alcance solo cambian `gamification.js`, `exam.js`,
  `placement.js`, `tone-trainer.js`, `tests/helpers/fake-dom.mjs` y sus pruebas.
  `dictionary.js` y `sync/*` son de otras tarjetas. No cambian `audio.js`, diálogos, `palabra`,
  `phrase`, `home`, `build-audio-azure.py` ni `public/audio`.
- Sondas propias en el directorio temporal (no en el repo):
  - **S1** `probe-r3-focus.mjs`: el entrenador de tonos en Chromium real (Playwright)
    sobre la web construida, usado solo con teclado.
  - **S2** `probe-r3-practice.mjs`: `createGamification` con `public/data/achievements.json`
    real, 2 días, las tres pantallas de práctica, lecciones reales y juegos.
  - **S3**: árbol de `HEAD` en scratch (`git archive`) con el `tone-trainer.js` de antes
    de `9da03c8`, para ver si la prueba nueva de verdad falla con el código viejo.

---

## Estado de los hallazgos de `REVIEW-thermo-pantallas-ronda-2.md`

No había críticos (🔴). Los importantes (🟠) eran N1, N2 y N3. El hallazgo 5 de la primera
revisión quedaba «a medias» por N1.

| # | Hallazgo | Estado | Prueba |
|---|---|---|---|
| N1 (y 5) | El foco del entrenador de tonos se perdía en cada tono; la prueba pasaba por el DOM falso **[PUBLICAR]** | **Cerrado** | `draw()` calcula `hadFocus = container.contains(document.activeElement)` **antes** de `reset` (`tone-trainer.js:686-704`), y `restoreFocus()` ya no recibe el nodo viejo. `fake-dom.mjs:71-79`: `replaceChildren` pone `parent = null` en los hijos que quita. **S1 (Chromium real, solo teclado):** «Empezar» con Enter → `.tt-tone` col. 0. Enter en un tono de la col. 0 → `.tt-tone` col. 1. Otro Enter sin mover el foco → `.tt-next` (sale la corrección). Enter en «Siguiente» → `.tt-tone` col. 0 de la ronda nueva. Clic con ratón → col. siguiente. 0 errores de página. **S3:** con el código viejo y el DOM falso nuevo, la prueba **falla** («el foco pasa a la columna siguiente»). Con el código viejo y el DOM falso viejo, **pasa**, así que el DOM falso era el que mentía. El atajo Enter con el foco en `body` ya no hace falta, porque el foco no se va. Queda un caso menor: ver M7 |
| N2 | El borrado de «Hanzi del día» entró en el commit `1da7924` de otra tarjeta | **Anotado (no se puede arreglar)** | Reescribir la historia está prohibido. `HEAD` está bien. Está en `PENDIENTES-thermo.md` (ronda 3) con la norma `git commit --only -- <rutas>`. `git show --name-only` de los 12 commits desde `4e3ac88`: cada uno toca solo ficheros de su tarjeta (`9f6bcc1` solo `gamification`, las 3 pantallas y sus pruebas; `9da03c8` solo el entrenador, el DOM falso y su prueba). La norma se cumple |
| N3 | Tope de práctica en una lista fija y tres contadores que no cuadraban | **Cerrado** | Las tres pantallas mandan `practice: true` (`tone-trainer.js:390`, `placement.js:76`, `exam.js:284`). `gamification.js:249-261` aplica **una** regla: la clave es `practice_done`, con `DAILY_CAPS.practice_done = 1`, y por encima del tope no se suma a `events`, `dayEvents` ni `dayPoints`. `PRACTICE_LESSONS` y `capKey` ya no existen (`git grep` vacío). La semana suma `lesson_done + practice_done` (`:129`). **S2, con los logros reales:** día 1, 10 entrenamientos + examen + examen de nivel = **50** puntos, semana **1**, **0** logros. Día 2, examen = +50 y racha 2. 2 lecciones reales = sin tope y salta «Primera lección». Pruebas: `gamification` «N3: diez «Terminar»…» y «…dos pantallas el mismo día paga una sola vez» |
| M1-M6 | Menores de la ronda 2 | **Sin tocar**, por alcance | Siguen igual (por ejemplo, `exam.js:521` cuenta también las tarjetas que ya estaban, M6) |
| 11-21 | Menores de la primera revisión | **Sin tocar**, por alcance | Están en `docs/PENDIENTES-thermo.md` |

---

## Hallazgos nuevos de esta ronda

No hay hallazgos nuevos críticos ni importantes. Marcas: ⚪ menor.

### M7. ⚪ «Añadir al repaso» deja el foco en `body`.

- **Dónde:** `tone-trainer.js:454-457`. El `onclick` hace `button.disabled = true`, y un
  botón desactivado pierde el foco en el navegador. Esto no pasa por `draw()`, así que
  `hadFocus` no lo cubre.
- **S1:** Enter en «Añadir al repaso» → la ronda no cambia (bien), pero el foco queda en
  `body`. En Chromium el siguiente Tab sigue desde ese punto y llega a «Siguiente», así que
  el daño es pequeño. Un lector de pantalla puede no anunciar nada.
- **Arreglo posible:** antes de desactivarlo, pasar el foco a `.tt-next`, o usar
  `aria-disabled` en vez de `disabled`.

### M8. ⚪ Juegos, dictado y mecanografía todavía no usan el tope de práctica.

- **Dónde:** `src/learn/games/*.js`, `dictation.js`, `typing.js` y `tone-pairs.js`
  lanzan `lesson_done` sin `practice: true`. **S2:** 5 juegos seguidos = +250 puntos y
  5 en `events.lesson_done`, que cuentan para «10 lecciones».
- **Por qué es menor:** son pantallas fuera de este alcance, y hay que terminar la partida (no
  es «Terminar» sin contestar). La regla ya está hecha: basta con añadir `practice: true`
  a cada pantalla. Mejor anotarlo en PENDIENTES, que hoy no lo dice.

### M9. ⚪ La práctica paga una vez al día en total, no por pantalla (decisión anotada).

- Hacer el entrenador de tonos y luego el examen de nivel el mismo día da 50 puntos, no 100.
  `PENDIENTES-thermo.md` lo explica, y la prueba «dos pantallas el mismo día» lo deja fijo.
  Es coherente con «una sola regla» y no lo bloqueo.
- La frase de PENDIENTES «es la única forma de que puntos, logros y semana digan lo mismo» no es
  exacta. Un tope por pantalla también cuadraría, pero haría falta otra vez el id en la
  clave (lo que era `capKey`). La decisión vale. Solo el motivo está mal escrito.

### Notas sin hallazgo

- `example_played` por encima de su tope ya no suma a `events.example_played`. Ningún
  logro ni pantalla lee ese contador (`git grep`), así que no cambia nada que se vea.
- `state.days[today]` (racha y «días estudiados») sigue sumando los eventos por encima del
  tope. No cambia la racha, porque ese día ya tenía un evento.
- Tamaños: `tone-trainer.js` 728 líneas, `gamification.js` 331. Ninguno pasa de 1000.

---

## Lo que queda para la ronda 4

1. Nada bloquea. Si se quiere dejar limpio: M7 (foco tras «Añadir al repaso») y anotar
   M8 en PENDIENTES.
2. N2 se queda en el historial. Hay que seguir con `git commit --only -- <rutas>`.
3. M1-M6 y 11-21 pueden esperar.

## Qué no se ha podido comprobar

- Lector de pantalla real (NVDA/VoiceOver). S1 mira `document.activeElement` en Chromium.
- iOS/Safari: allí un clic con el ratón no enfoca el botón, así que `hadFocus` es falso y no se
  mueve el foco (igual que antes). No hay aparato para probarlo.
- Sincronización de `practice_done` entre dos aparatos. `merge.js` lo fusiona como cualquier otra
  clave (`maxPerKey`), pero eso es del alcance de «Cuentas y sincronización».
