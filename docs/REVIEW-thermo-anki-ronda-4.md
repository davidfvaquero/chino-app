# Anki — ronda 4 de 4

VEREDICTO: NO APROBADO

1. David: el fallo de la ronda 3 (N5) está arreglado. 爸爸 y 北京 ya no entran dos veces.
2. Con los datos reales, 4891 de las 4990 palabras HSK casan con su entrada del diccionario. Antes eran 813.
3. 好 hǎo y 好 hào siguen siendo dos tarjetas distintas, como debe ser.
4. Lo de las rondas anteriores sigue cerrado. Esta ronda solo tocó `src/srs.js` y la pantalla del diccionario.
5. Pero el arreglo de la pantalla del diccionario trae un fallo nuevo (N6). Lo he probado.
6. Si tienes 好 hǎo en el mazo y buscas «hao», 好 hào sale como «Añadido» y su botón no se puede pulsar.
7. Pasa con cualquier carácter que tenga varias lecturas (长, 行, 还, 了, 得…). En el diccionario hay 1250 así.
8. El arreglo es de una línea: que la pantalla pregunte con la misma forma de entrada que usa al añadir.
9. Quedan 99 palabras HSK (2 %) que el diccionario escribe con otro tono (一起 yìqǐ / yī qǐ). Es menor (M5).
10. Pasan 1698 pruebas y la web se construye. No hay mazos tuyos ni claves en Git. No se ha probado en Anki ni en un móvil.

## Estado de los hallazgos antiguos

Base revisada: `HEAD` = `935698b`. Los cambios de la tarjeta t_c57e31a2 son `46b7216` (código y pruebas) y `dbcd289` (`docs/PENDIENTES-thermo.md`). Desde la ronda 3 (`473bc99`), ningún otro commit toca el alcance: `src/anki.js`, `src/anki/`, `src/extras/anki.js` y `src/screens/review.js` no cambian.

| # | Hallazgo (gravedad) | Estado ronda 4 | Prueba |
|---|---|---|---|
| 1 | Deshacer TSV borra por origen (crítico) | **Cerrado** | Sin cambios desde ronda 3. |
| 2 | Escritura fallida sin reversión (crítico) | **Cerrado** (queda M1) | Sin cambios. |
| 3 | Aviso de privacidad falso (importante) | **Cerrado** | Sin cambios; `tests/anki-privacy.test.mjs` pasa. |
| 4 | `revlog.id` en unidad propia (importante) | **Cerrado en código** | Sin cambios. Falta abrirlo en Anki Desktop. |
| 5 | Dos colecciones, una plantilla (importante) | **Cerrado en código** | Sin cambios. Falta Anki real. |
| 6 | Frase pierde el significado español (importante) | **Cerrado** | Sin cambios. |
| 7 | Vista previa y botón no son la misma operación (importante) | **Cerrado** | Sin cambios. |
| 8 | El límite no limita lo descomprimido (importante) | **Cerrado** | Sin cambios. |
| — | Reintento de carga del lector sin red (importante) | **Cerrado** | Sin cambios. |
| — | Configuración protobuf del formato nuevo (importante) | **Cerrado en código** | Sin cambios. Falta un paquete de Anki real. |
| — | Duplicados TSV con tonos (importante) | **Cerrado** | La regla con tonos sigue en `createIdentity`; prueba «好 hǎo / 好 hào are two cards». |
| — | Enlaces de HTML ajeno (importante) | **Cerrado** | Sin cambios. |
| — | Progreso sin nombre accesible (menor) | **Cerrado** | Sin cambios. |
| N1 | El recibo pendiente borra la memoria de importaciones anteriores (importante) | **Cerrado** (queda M1) | Sin cambios. |
| N2 | «Conservar lo más nuevo» no sirve para contadores (importante) | **Cerrado** (queda M2) | Sin cambios. |
| N3 | Reintentar tras un fallo puede dar «demasiado grande» (importante) | **Cerrado** (queda M3) | Sin cambios. |
| N4 | Dos reglas de identidad y una escritura que salta el API del mazo (importante) | **Cerrado** | Sigue habiendo una sola regla (`createIdentity`). |
| N5 | La regla única separa «bàba» de «bà ba» (importante, regresión) | **Cerrado** | `readingKey` (`src/srs.js:237-243`) quita espacios, apóstrofos, guiones y `·`, y pasa `v`/`u:` a `ü`. Prueba «one reading, two spellings» con `addToReview` y `addMany`. Prueba TSV «the TSV door knows the HSK spelling». Sonda con datos reales: HSK 1-6 contra CEDICT, casan **4891 de 4990** (con la clave de la ronda 3, 813). De extremo a extremo, 爸爸 de la lección y luego del diccionario dan `created: false` y 1 tarjeta. |
| M1–M4 | Menores de la ronda 3 | **Abiertos, con motivo** | `docs/PENDIENTES-thermo.md` explica por qué no se tocan. Los motivos son razonables. |

## Problemas nuevos

**N6 · Importante (regresión) — El diccionario marca como «Añadido» todas las lecturas de un carácter si una ya está en el mazo, y bloquea el botón.** `src/screens/dictionary.js:705` (`added.has(entry)`), junto con `src/srs.js:255-256`.

- `46b7216` cambió `added.has(cardId(entry))` por `added.has(entry)` con `createIdentity`. Pero `entry` es un resultado de búsqueda (`toResult`, `src/dictionary.js:238-246`), que trae `pinyinTone`/`pinyinNum` y no `pinyin`/`pinyinNumeric`.
- `readingOf` solo lee `pinyin || pinyinNumeric`, así que la lectura sale vacía. Sin lectura, `find` devuelve la primera tarjeta con el mismo hanzi (es la regla para tarjetas sin lectura).
- Sonda: mazo con `好 hǎo`. `has(toResult(好 hào))` da **`true`**. Con la forma que usa el botón (`pinyin: entry.pinyinTone`, líneas 376-385) da `false`. Antes de `46b7216` la fila salía con «Añadir» y pulsarlo creaba la tarjeta correcta.
- La fila se pinta con `disabled: isAdded` (línea 371). El usuario no puede añadir 好 hào, 长 zhǎng, 行 háng, 还 huán, 了 liǎo… desde el diccionario. En CEDICT hay **1250 caracteres con más de una lectura**, y 218 palabras HSK tienen más de una lectura en el diccionario.
- `docs/PENDIENTES-thermo.md:152` dice que «el botón no engaña». Para estos caracteres no es cierto.
- La causa es de contrato: la pantalla construye dos formas distintas de la misma entrada, una para preguntar y otra para añadir, y `createIdentity` acepta formas a medias (`hanzi ?? simp`, `pinyin || pinyinNumeric`) sin quejarse.
- **Arreglo:** construir la entrada del mazo una sola vez por fila y usarla para las dos cosas. Por ejemplo, `const deckEntry = reviewEntryFrom(entry, 'dict')` (`src/reading/model.js:66`, ya existe). Luego `added.has(deckEntry)` y `addToReview({ ...deckEntry, defsEs })`. Así no hace falta ninguna capa nueva y desaparece el objeto copiado a mano de las líneas 376-385.
- **Comprobar:** una prueba con el mazo `好 hǎo` y la forma real de `search()` (o de `toResult`). 好 hào no sale como añadido y 好 hǎo sí. Lo mismo con 爸爸 de HSK frente a `bà ba` del diccionario: sale como añadido.

## Menores (no bloquean)

- **M5 · 99 palabras HSK siguen sin casar con su entrada del diccionario.** Las causas: 72 por cambios de tono al hablar o tono neutro (`一起 yìqǐ` / `yī qǐ`, `知道 zhīdao` / `zhī dào`, `不客气 bú kèqi` / `bù kè qi`), 25 por entradas HSK con dos lecturas separadas por coma (`长 cháng, zhǎng`) y 2 por otros motivos. Por nivel: 4 en HSK 1, 5 en HSK 2, 16 en HSK 3 y 74 en HSK 4-6. No es regresión de esta ronda: con la clave de la ronda 3 también fallaban. Es el precio de que los tonos cuenten (好 hǎo ≠ 好 hào). Si se ataca, que sea en `readingKey`/`createIdentity`: tratar 一/不 y el tono neutro como equivalentes, y partir las lecturas HSK con coma en los datos.
- **M6 · El pinyin numérico sin espacios da una clave rota.** `readingKey('ba4ba5')` = `ba4ba` y `readingKey('Bei3jing1')` = `bēi3jing`, porque `pinyinToMarks` solo separa sílabas por espacios. Hoy no se nota: todas las puertas mandan también `pinyin` con marcas, y ese gana. Pero la prueba nueva usa justo `pinyinNumeric: 'Bei3jing1'`. Si una puerta manda solo el numérico, falla. Arreglo en `src/pinyin.js`: partir también tras cada dígito de tono.
- Siguen abiertos M1–M4 de la ronda 3 y los menores de la ronda 2, todos en `docs/PENDIENTES-thermo.md`.

## Estructura

- El arreglo de N5 está en el sitio correcto (`readingKey`, una función pura en `srs.js`), sin capas nuevas. `src/srs.js` gana 9 líneas.
- Llevar la pantalla del diccionario a `createIdentity` es la dirección correcta: una sola regla también para la marca «Añadido». El fallo es la forma de la entrada (N6), no la idea.
- `createIdentity` tolera demasiadas formas de entrada (`hanzi`/`simp`, `pinyin`/`pinyinNumeric`) y no conoce la tercera (`pinyinTone`/`pinyinNum`). Si se vuelve a tocar, conviene que todas las puertas le pasen la forma de `reviewEntryFrom` y que la regla lea solo `hanzi` y `pinyin`.
- Tamaños: `src/srs.js` y `src/screens/dictionary.js` siguen muy por debajo de 1000 líneas.

## Verificación

- `npm test` sobre una copia limpia de `HEAD` (`git archive HEAD`, fuera del repo, porque el árbol compartido tiene cambios sin commitear de otras tarjetas): **1699 pruebas, 1698 pasan, 0 fallan, 1 omitida**.
- `OUT_DIR=<scratch> npm run build` sobre esa copia: correcto, **3127 archivos**, fuera de `dist/` y del repo.
- Sondas, sin añadir nada al repo:
  - N6: `createIdentity` con un mazo sintético `好 hǎo` y entradas con la forma de `toResult`.
  - N5 y M5: todas las listas `public/data/es/hsk/*.json` contra `public/data/dict/shards/*.json`, que son datos públicos de la app y no mazos.
  - M6: `readingKey` con cadenas sueltas.
- Autoría: los 16 commits de `473bc99..HEAD` son de `davidfvaquero <davidfvaquero@users.noreply.github.com>`, sin `Co-authored-by`.
- Privacidad: no hay ningún `.apkg/.colpkg/.anki2/.anki21*/.db/.sqlite/.env` en el historial (`git log --all --name-only`). En `HEAD` no aparecen rutas `/mnt/c` ni `Users/david` fuera de `docs/AUDIO*` y de la cita en el informe de la ronda 3. En `git log -p 473bc99..HEAD` no hay claves ni tokens: solo el correo y la contraseña falsos de las pruebas de sesión (`me@example.com`, `hunter2-hunter2`). El texto chino nuevo en el alcance es `好`, `爸爸` y `北京`, palabras comunes de las pruebas. No se abrió ningún mazo de David.
- Límites: no hay Anki Desktop ni AnkiDroid, ni navegador para pulsar el botón de verdad. N6 se comprobó llamando a `createIdentity` con la forma de `toResult`. Esta revisión no cambió código, datos ni pruebas.
