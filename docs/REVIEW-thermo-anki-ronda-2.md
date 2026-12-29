# Anki — ronda 2 de 4

VEREDICTO: NO APROBADO

1. David: va mucho mejor. 10 de los 14 problemas antiguos están arreglados.
2. «Deshacer» de la importación de tabla ya solo quita lo que acaba de entrar.
3. Si falla una escritura a mitad, la app vuelve atrás de verdad. Lo he probado.
4. El aviso de privacidad ya dice la verdad: con cuenta se envía el texto de las tarjetas.
5. Queda un hueco: si el móvil cierra la app mientras actualizas una colección ya importada, se pierde la cuenta de lo que sumó antes.
6. Después, «Deshacer» deja repasos de más en tus estadísticas, y volver a importar los cuenta dos veces.
7. Si falla una importación y pulsas otra vez «Importar», puede salir «demasiado grande» aunque no lo sea.
8. El paquete aún se guarda entero en memoria antes de escribir los audios. En un móvil puede cerrarse la pestaña.
9. Ahora hay dos reglas distintas para saber si una palabra ya está: una al importar y otra al añadir desde el diccionario.
10. Pasan las 1666 pruebas y la web se construye. No hay mazos tuyos ni claves en Git. No se ha probado en Anki ni en un móvil.

## Estado de los hallazgos de `docs/REVIEW-thermo-anki.md`

| # | Hallazgo (gravedad) | Estado | Prueba |
|---|---|---|---|
| 1 | Deshacer TSV borra por origen (crítico) | **Cerrado** | `importCards` devuelve `ids`; `undoImport(ids)` borra solo esas (`src/anki.js:324-356`); prueba `tests/anki.test.mjs` «undoImport removes exactly the batch». |
| 2 | Escritura fallida sin reversión (crítico) | **Parcial** | Cerrado para excepciones: `try/catch` + diario + recibo restaurado (`src/anki/importer.js:390-492`), con pruebas de cuota en medio, tarjeta y registro final. Sigue abierto si la app **muere** a mitad: ver N1. La regla «no pisar lo más nuevo» se aplica también a contadores: ver N2. |
| 3 | Aviso de privacidad falso (importante) | **Cerrado** | Texto nuevo en `src/locales/es.d/anki.json:46`, `docs/ANKI.md:11-16`; `tests/anki-privacy.test.mjs` captura la petición con un `fetch` falso y comprueba que en invitado no hay envío. |
| 4 | `revlog.id` en unidad propia (importante) | **Cerrado en código** | `revlogIdFor(ms, n) = ms + n` (`src/anki/package.js:86-88`); la prueba lee el id bruto. Falta abrirlo en Anki Desktop (no hay Anki aquí). |
| 5 | Dos colecciones, una plantilla (importante) | **Cerrado en código** | `outputModelId` por pareja colección/`mid` (`src/anki/exporter.js:180-196`) + prueba. Falta comprobar las dos caras en Anki real. |
| 6 | Frase pierde el significado español (importante) | **Cerrado** | Campo `MeaningEs` en la plantilla y `ownCardFromFields` al volver (`src/anki/import-deck.js:231-258`) + prueba de ida y vuelta. |
| 7 | Vista previa y botón no son la misma operación (importante) | **Cerrado** | `createOperationQueue` (`src/anki/operation.js`); el botón lleva su `operation`; sin `await` entre la comprobación y `accept` (`src/extras/anki.js:376-549`). La prueba es unitaria de la cola, no de la pantalla. |
| 8 | El límite no limita lo descomprimido (importante) | **Parcial** | Presupuesto por entrada y por paquete (`src/anki/zip.js:157-215`, `src/anki/package.js:474-516`) + prueba. Pero todos los medios elegidos siguen en un array en memoria antes de guardarlos (`src/anki/importer.js:355-364`); no hay lotes. Y el contador no se reinicia al reintentar: ver N3. |
| — | Reintento de carga del lector sin red (importante) | **Cerrado** | Promesa compartida, se borra al fallar y se quita el `<script>` (`src/anki/sqlite.js:45-101`); dos pruebas con DOM falso. |
| — | Configuración protobuf del formato nuevo (importante) | **Cerrado en código** | `configOf` decodifica `Notetype.Config` (1 kind, 3 css) y `Template.Config` (1 qfmt, 2 afmt), números correctos; tipos sin caras se avisan y se saltan. Prueba sintética; falta un paquete exportado por Anki real. |
| — | Duplicados TSV con tonos (importante) | **Cerrado dentro del TSV** | `identityOf` común a vista previa y alta, conserva tonos. Pero deja dos reglas en el código: ver N4. |
| — | Enlaces de HTML ajeno (importante) | **Cerrado** | Solo `href="#fragmento"` (`src/anki/template.js:128`); ninguna ruta puede resolver a otro origen. |
| — | Progreso sin nombre accesible (menor) | **Cerrado** | `aria-labelledby="anki-progress-label"` (`src/extras/anki.js:160-166`). |

## Problemas nuevos o que siguen abiertos

**N1 · Importante — El recibo «pendiente» borra la memoria de importaciones anteriores.** `src/anki/importer.js:416-423`. Al reimportar sobre una colección existente, el recibo pendiente es `{...collection, importedAt, updatedAt, pending: true}`. `collection` viene de `buildImport` y no lleva `revlogSeen` ni `statsAdded`. Sobrescribe el registro anterior. Si la pestaña muere antes del recibo final (el caso para el que existe), se pierden. Probado con datos sintéticos: tras simular la caída, `undoCollection` deja **3 repasos** en estadísticas (esperado 0); volver a importar sube de **3 a 6**. Si la caída ocurre durante `importRevlog`, tampoco quedan anotadas las estadísticas ya sumadas. **Arreglo:** el recibo pendiente parte de `previousRecord` (`{...previousRecord, ...collection, pending: true}`). Antes de escribir estadísticas, anotar en él las que se van a sumar. **Comprobar:** importar, reimportar con el recibo pendiente en disco sin el final, deshacer y exigir estadísticas a cero; reimportar y exigir que no se dupliquen.

**N2 · Importante (poco probable) — «Conservar lo más nuevo» no sirve para contadores.** `src/anki/importer.js:274-293`. Para una tarjeta, no revertir si otra pestaña la cambió es correcto. `gamification/state` y `progress/stats:*` son sumas: si otra pestaña los toca, la reversión los deja con lo importado dentro y el recibo ya no existe. Probado: importación fallida con un cambio ajeno en `gamification` deja `days {"20520":1,"20560":2}` y racha 1, con 0 tarjetas y 0 colecciones. El `{ kept }` que devuelve `rollback()` lo ignora `rollbackAll` y nadie lo ve. **Arreglo:** para contadores, revertir restando el delta propio sobre el valor actual (como ya hace `undoCollection`), no comparando valores. **Comprobar:** el mismo caso debe dejar `days` sin los días importados y conservar el cambio ajeno.

**N3 · Importante — Reintentar tras un fallo puede dar «demasiado grande».** `src/anki/zip.js:157-162,198-208`; `src/anki/package.js:504-516`; `src/extras/anki.js:617-622`. `readBytes` y `mediaOutput` cuentan durante toda la vida del resultado leído. Tras un error, la pantalla conserva la vista previa y el mismo `result`. El segundo intento vuelve a leer los medios y suma otra vez. Probado con un presupuesto igual al tamaño real: primer intento con error de cuota; el reintento falla con `too-large`. Con la lectura nueva del mismo archivo y el mismo presupuesto entra bien. En uso real: paquete de más de ~256 MB, fallo, reintento, «no se pudo». Además, el límite de entrada (1 GB) es mayor que el de salida (512 MB), así que el primero no sirve de nada. **Arreglo:** presupuesto por llamada a `importCollection` (o reiniciarlo al empezar). Un solo límite coherente y avisar del límite real. **Comprobar:** fallo provocado en el primer medio y reintento con el mismo `result` y presupuesto justo: debe importar.

**N4 · Importante (estructura) — Dos reglas de identidad y una escritura que salta el API del mazo.** `src/anki.js:222-268,324-341` frente a `src/srs.js:273-288,297-334`. `importCards` dejó `deck.addMany` y escribe con `makeCard` + `db.set` sin comprobar si el id ya existe. La regla de duplicados con tonos vive ahora solo en `anki.js`; `addToReview`/`addMany` siguen fundiendo tonos con `tonelessKey`. Probado: con `好 hǎo` en el mazo, el diccionario rechaza `好 hào` (`created: false`) y el TSV lo da de alta. El caso tonal antiguo (`docs/REVIEW-2.md:268`) queda cerrado en una puerta y abierto en otra. **Arreglo:** una sola función de identidad en `srs.js` (dueña del concepto), usada por `addToReview`, `addMany`, la vista previa y la importación. `importCards` debe volver a `addMany` (que ya devuelve `createdCards` para sacar los ids). **Comprobar:** la prueba de tonos, pasada por las dos puertas, da el mismo resultado; una escritura con un id existente no lo pisa.

## Menores (no bloquean)

- `OWN_MODEL_ID = 9900000001` copiado en `src/anki/import-deck.js:56`; debe importarse del mismo sitio que `SYNTH_MODEL` del exportador. Detectar por el nombre «Chino app» puede atrapar un tipo de nota ajeno con ese nombre.
- `revlogId` (`src/anki/exporter.js:341-347`): el `for` hasta 1000 y el `while` hacen lo mismo; basta el `while`.
- Comentario caducado en `src/anki/importer.js:514` («exported ids are `ms * 1000 + n`»).
- `showUndo` enseña «quita las 0 tarjetas» con un botón activo si no entró ninguna.
- `src/extras/anki.js` sube de 857 a 874 líneas (<1000). Sigue mezclando el flujo de paquetes con el formulario TSV; no se separó como se pidió.

## Verificación

- Base revisada: `6267c76` (los 14 commits de t_423b7a4d sobre `e179fcc`). Autor `davidfvaquero` en todos, sin `Co-authored-by`.
- `npm test`: **1667 pruebas, 1666 pasan, 0 fallan, 1 omitida**. `node --test tests/anki*.test.mjs`: **80 pasan, 0 fallan**.
- `OUT_DIR=<scratch> npm run build`: correcto (3125 archivos), fuera de `dist/` y del repo; `git status` limpio.
- Las sondas de N1–N4 usaron el paquete sintético de `tests/anki-collections.test.mjs`, en un directorio temporal fuera del repo. No se añadieron al repo.
- Privacidad: ningún `.apkg/.colpkg/.anki2/.anki21*/.db/.sqlite` en el árbol ni en el historial (`git log --all --name-only`). No aparecen el nombre del mazo privado ni su carpeta salvo la ruta de `azure.env` ya documentada en `docs/AUDIO*.md` (solo la ruta, sin clave). En los commits revisados no hay claves ni tokens; los textos chinos nuevos de las pruebas son inventados (`记号甲`, `我很高兴`). No se abrió ningún mazo de David.
- Límites: sin Anki Desktop/AnkiDroid, sin IndexedDB con cuota real, sin lector de pantalla y sin medir memoria en un móvil. Esta revisión no cambió código, datos ni pruebas.
