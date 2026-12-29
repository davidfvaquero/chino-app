# Anki — ronda 3 de 4

VEREDICTO: NO APROBADO

1. David: los cuatro problemas de la ronda 2 (N1–N4) están arreglados y probados.
2. Si el móvil cierra la app a mitad de una reimportación, ya no se pierde lo que sumaron las anteriores.
3. Si falla una importación, la vuelta atrás quita solo lo importado y respeta lo que hizo otra pestaña.
4. Reintentar después de un fallo ya no da «demasiado grande». Hay un solo límite: 512 MB.
5. Los audios se leen y guardan de uno en uno, así que el paquete ya no se carga entero en memoria.
6. Hay una sola regla para saber si una palabra ya está en el mazo, pero esa regla trae un fallo nuevo.
7. La regla distingue «bàba» de «bà ba». Las listas HSK escriben el pinyin junto y el diccionario lo separa.
8. Resultado: 爸爸 o 北京 entran dos veces si los añades desde una lección y luego desde el diccionario o un texto. Lo he probado.
9. Ese fallo afecta a toda la app, no solo a Anki. Se arregla con un cambio pequeño en `src/srs.js` (N5).
10. Pasan las 1673 pruebas y la web se construye. No hay mazos tuyos ni claves en Git. No se ha probado en Anki ni en un móvil.

## Estado de los hallazgos antiguos

Base revisada: `HEAD` = `f16e2f7`. Los cambios de la tarjeta t_0e7571d8 son `25663a1`, `8292642`, `4786ef4`, `5eee5a7`, `3da0a60`, `45ed942` y `f16e2f7`, sobre `42c09da` (ronda 2).

| # | Hallazgo (gravedad) | Estado ronda 3 | Prueba |
|---|---|---|---|
| 1 | Deshacer TSV borra por origen (crítico) | **Cerrado** | Sin cambio de contrato: `importCards` devuelve los `ids` que escribió y `undoImport(ids)` borra solo esos. Ahora `ids` sale de `addMany` y solo incluye `created: true` (`src/anki.js:292-309`). |
| 2 | Escritura fallida sin reversión (crítico) | **Cerrado** (queda un menor, M1) | Con excepción: diario y recibo restaurado, igual que en ronda 2. Si la app muere: el recibo pendiente parte de `previousRecord` y anota `revlogSeen`/`statsAdded` antes de escribir estadísticas (`src/anki/importer.js:452-512`). Prueba «a tab that dies mid-import keeps what earlier imports already counted». Los contadores se revierten por delta (N2). |
| 3 | Aviso de privacidad falso (importante) | **Cerrado** | Sin cambios desde ronda 2; `tests/anki-privacy.test.mjs` pasa. |
| 4 | `revlog.id` en unidad propia (importante) | **Cerrado en código** | Sin cambios; el comentario caducado de `importer.js` ya está corregido (línea 573). Falta abrirlo en Anki Desktop. |
| 5 | Dos colecciones, una plantilla (importante) | **Cerrado en código** | Sin cambios. Falta comprobarlo en Anki real. |
| 6 | Frase pierde el significado español (importante) | **Cerrado** | Sin cambios; la prueba de ida y vuelta pasa. |
| 7 | Vista previa y botón no son la misma operación (importante) | **Cerrado** | Sin cambios en `src/extras/anki.js` ni en `src/anki/operation.js`. |
| 8 | El límite no limita lo descomprimido (importante) | **Cerrado** | Lectura y guardado de un medio cada vez (`src/anki/importer.js:463-478`); prueba «media is stored one file at a time» (`save` recibe `[1, 1]`). El presupuesto se reinicia por intento (N3). |
| — | Reintento de carga del lector sin red (importante) | **Cerrado** | Sin cambios. |
| — | Configuración protobuf del formato nuevo (importante) | **Cerrado en código** | Sin cambios. Falta un paquete exportado por Anki real. |
| — | Duplicados TSV con tonos (importante) | **Cerrado**, pero ver N5 | La regla con tonos vive ahora en `createIdentity` (`src/srs.js:230-271`). |
| — | Enlaces de HTML ajeno (importante) | **Cerrado** | Sin cambios. |
| — | Progreso sin nombre accesible (menor) | **Cerrado** | Sin cambios. |
| N1 | El recibo pendiente borra la memoria de importaciones anteriores (importante) | **Cerrado** (queda M1) | `pendingRecord` = `{...previousRecord, ...collection, pending: true}`. `importRevlog` calcula los deltas primero y llama a `onStats`, que guarda el recibo anotado antes de la primera escritura de estadísticas. La prueba simula la caída: reimportar da 5 (no 8) y deshacer deja 0. |
| N2 | «Conservar lo más nuevo» no sirve para contadores (importante) | **Cerrado** (queda M2) | `isCounter` + `revertCounter` restan el delta propio sobre el valor actual (`src/anki/importer.js:269-297, 313-319`). La prueba conserva el día y la racha ajenos y deja 8 repasos (4 propios del usuario + 4 de la otra pestaña, sin el importado). `subtractGameDays` también baja la racha que creó la importación. |
| N3 | Reintentar tras un fallo puede dar «demasiado grande» (importante) | **Cerrado** (queda M3) | `result.resetBudget()` al empezar `importCollection` reinicia `mediaOutput` y `archive.readBytes`. `DEFAULT_MAX_BYTES = DEFAULT_MAX_OUTPUT_BYTES` (512 MB). Prueba con presupuesto justo: primer intento con error de cuota y reintento correcto. |
| N4 | Dos reglas de identidad y una escritura que salta el API del mazo (importante) | **Cerrado en estructura; regresión nueva N5** | `createIdentity` en `srs.js` la usan `addToReview`, `addMany`, `planImport` y, a través de `addMany`, `importCards`. `importCards` ya no escribe con `makeCard` + `db.set`. Pero la regla común no ignora espacios, así que rompe la deduplicación entre fuentes de datos (N5). |

## Problemas nuevos

**N5 · Importante (regresión) — La regla única de identidad separa «bàba» de «bà ba» y duplica palabras en toda la app.** `src/srs.js:234` (`readingKey`), usada por `createIdentity` (`src/srs.js:242-271`).

- Antes de esta ronda, `addToReview` y `addMany` comparaban con `tonelessKey`, que quita espacios, apóstrofos y tonos.
- Ahora comparan con `readingKey`, que conserva los tonos (correcto) pero también los espacios. Solo junta espacios repetidos y pasa a minúsculas.
- Las fuentes de datos escriben el mismo pinyin de dos formas. Las listas HSK (`public/data/es/hsk/1.json`) lo escriben junto: `爸爸 bàba`, `北京 Běijīng`. El diccionario (CEDICT, `public/data/dict/shards/*.json`) lo separa por sílabas: `bà ba`, `Běi jīng`.
- Las tarjetas HSK y de lección no tienen `id` de diccionario (`cardId` = `x爸爸|ba4ba5`) y las del diccionario sí (`d<n>`). Por eso el único freno era la regla de contenido.
- Sonda con `createStorage(memoryDriver())`: primero `addToReview` del dato HSK y después la entrada del diccionario.

  | Caso | `42c09da` (ronda 2) | `HEAD` |
  |---|---|---|
  | `爸爸 bàba`, luego `bà ba` | `created: false`, 1 tarjeta | `created: true`, **2 tarjetas** |
  | `北京 Běijīng`, luego `Běi jīng` | `created: false`, 1 tarjeta | `created: true`, **2 tarjetas** |
  | `好 hǎo`, luego `好 hào` | `created: false` (el fallo antiguo) | `created: true` (correcto) |

  `addMany` da el mismo resultado.
- Puertas afectadas: `src/learn/lessons.js:58` promete «words already in the deck are not created». También `hsk-lists.js`, `dictation.js`, `palabra.js`, el lector (`reviewEntryFrom` usa `pinyinTone` del diccionario), `paste.js`, los diálogos y el TSV.
- Lo empeora `src/screens/dictionary.js:105-111`: la marca «Añadido» solo mira el `id`. Una palabra HSK que ya está en el mazo sale con el botón «Añadir». Antes, pulsarlo no creaba nada; ahora crea un duplicado.
- **Arreglo:** que `readingKey` normalice la forma y conserve el tono, en el mismo sitio (`srs.js`). Por ejemplo: `prettyPinyin(...)`, minúsculas, NFC, quitar espacios, apóstrofos, guiones y `·`, y `v` pasa a `ü`. No hace falta ninguna capa nueva.
- **Comprobar:** una prueba en `tests/srs*.test.mjs` con las dos puertas reales. `爸爸 bàba` (HSK) y luego `bà ba` (diccionario) dan `created: false`. `北京 Běijīng` frente a `Běi jīng` también. `好 hǎo` frente a `好 hào` siguen siendo dos tarjetas. La vista previa del TSV da el mismo resultado.

## Menores (no bloquean)

- **M1 · Caída entre la anotación del recibo y las estadísticas.** `onStats` guarda `revlogSeen` y `statsAdded` antes de escribirlas. Si la pestaña muere entre esa nota y las escrituras de `stats:*`, el recibo afirma más de lo que hay en disco. Sonda (reimportación con 2 repasos nuevos en un día con 4 repasos propios, muerte en la primera escritura de `progress`): deshacer deja ese día en **2** (esperado 4), y reimportar lo deja en **4** (esperado 6), porque esas filas ya cuentan como vistas. El error es menor que el de N1 (como mucho el delta de una importación, en una ventana corta) y es el reverso de lo que pedía la ronda 2. Arreglo posible: anotar día a día lo ya escrito, o escribir estadísticas y recibo en una sola transacción.
- **M2 · `revertCounter` borra el registro entero si no existía antes.** Con `previous == null` devuelve `null` cuando los repasos o días propios llegan a cero, aunque otra pestaña añadiera otros campos. Sonda: `stats` con `lessons: 1, minutes: 7` de otra pestaña devuelve `null`; `gamification/state` con `xp: 40` devuelve `null` (el estado guarda también puntos y logros). Solo pasa si el usuario no tenía ese registro antes, otra pestaña escribe durante la importación y además la importación falla. Arreglo: borrar solo si lo que queda es exactamente lo que escribimos; si no, dejar el registro con el delta restado.
- **M3 · El límite real no se dice al usuario.** Ronda 2 pedía «avisar del límite real». Solo lo dice `docs/ANKI.md:121`. En pantalla, `src/extras/anki.js:360` muestra `anki.package.error` con el código `too-large`, sin decir 512 MB.
- **M4 · `importCards` escribe dos veces cada tarjeta planificada.** Primero `addMany` y después `db.set` con `importPatch` (`src/anki.js:302-303`). Si la app muere entre las dos, la tarjeta queda como nueva y sin la planificación de Anki. Además, la prueba «An entry whose id is already taken» no llega a la guarda de `addMany`, porque `planImport` ya filtra esa fila. La rama `created: false` de `importCards` no tiene prueba.
- Siguen abiertos los menores de la ronda 2 apuntados en `docs/PENDIENTES-thermo.md`: `OWN_MODEL_ID` copiado, `for` + `while` en `revlogId`, «quita las 0 tarjetas» y `src/extras/anki.js` con 874 líneas y dos flujos mezclados.

## Estructura

- `src/anki.js` baja de 360 a 328 líneas: desaparece `identityOf`, que estaba duplicada. Es la dirección correcta.
- `src/srs.js` gana una abstracción con sentido, `createIdentity` (`find`/`has`/`add`), que sustituye cuatro `Map` repetidos en `addMany` y el `find` de `addToReview`. El único defecto es la clave (N5), no la forma.
- `src/anki/importer.js` llega a 728 líneas (<1000). `longestRun` y `bestRun` repiten el filtrado y la ordenación de días, y `addGameDays` lo hace una tercera vez (`importer.js:596-635`). Se puede extraer `studiedDays(days)` si se vuelve a tocar.
- `revertCounter` distingue los dos tipos de contador por la presencia de `reviews`. Es aceptable con dos formas fijas. Si aparece una tercera, que reciba el tipo desde `isCounter`.

## Verificación

- `npm test` sobre una copia limpia de `HEAD` (`git archive HEAD`, fuera del repo, porque el árbol compartido tiene cambios sin commitear de otra tarjeta): **1674 pruebas, 1673 pasan, 0 fallan, 1 omitida**.
- `OUT_DIR=<scratch> npm run build` sobre esa copia: correcto, **3125 archivos**, fuera de `dist/` y del repo. El handoff decía 3128, pero ese build salió del árbol con cambios ajenos.
- Las sondas de N5, M1 y M2 usaron solo datos sintéticos (`好`, `爸爸`, `北京` y el paquete de `tests/anki-collections.test.mjs`), en copias de `HEAD` y de `42c09da` en un directorio temporal. No se añadieron al repo.
- Autoría: los 16 commits de `42c09da..HEAD` son de `davidfvaquero <davidfvaquero@users.noreply.github.com>`, sin `Co-authored-by`.
- Privacidad: no hay ningún `.apkg/.colpkg/.anki2/.anki21*/.db/.sqlite/.env` en el historial (`git log --all --name-only`). No aparecen rutas `/mnt/c` ni `Users/david` fuera de `docs/AUDIO*`. En `git log -p 42c09da..HEAD` no hay claves ni tokens (solo nombres de variables y el valor falso `'T'` de las pruebas de sesión). El único texto chino nuevo en pruebas y código es `好`. No se abrió ningún mazo de David.
- Límites: no hay Anki Desktop ni AnkiDroid, ni IndexedDB con cuota real, ni móvil para medir memoria. Esta revisión no cambió código, datos ni pruebas.
