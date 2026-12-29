# Pendientes tras la ronda 3 de «Anki»

Los cuatro hallazgos nuevos de `docs/REVIEW-thermo-anki-ronda-2.md` (N1–N4) y la
parte que quedaba del hallazgo 8 están arreglados, cada uno con su prueba de
comportamiento en Node. Esto es lo que **no** se cerró aquí y por qué.

## Lo que arregló esta ronda

| Hallazgo | Commit | Prueba |
|---|---|---|
| N1 · el recibo pendiente perdía lo ya importado | `25663a1` | `tests/anki-collections.test.mjs` «a tab that dies mid-import keeps what earlier imports already counted» |
| N2 · «conservar lo más nuevo» no servía para contadores | `8292642` | «rollback subtracts the imported counters and keeps another tab review» |
| N3 · reintentar podía dar «demasiado grande» | `4786ef4` | «retrying after a failed import is not refused for bytes already counted» |
| N4 · dos reglas de identidad | `4786ef4` (código, con N3) + `5eee5a7` (prueba) | `tests/anki.test.mjs` «one identity rule for both doors: the dictionary and the TSV agree» |
| Hallazgo 8 (resto) · todo el paquete en memoria | `3da0a60` | «media is stored one file at a time, as each one is read» y «a media read that fails mid-way leaves nothing behind» |

## Verificación que necesita otro entorno

- **Abrir el `.apkg` exportado en Anki Desktop y AnkiDroid.** El arreglo de los
  milisegundos en `revlog.id` y las dos caras de dos notas con el mismo `mid`
  se comprueban leyendo el SQLite y con pruebas de ida y vuelta propias; abrirlo
  en Anki real no se hizo porque esta máquina no tiene Anki instalado.
- **Memoria máxima real en un móvil** con un mazo grande. Ahora los medios se
  leen y guardan de uno en uno, pero el pico de un archivo concreto (audio
  grande o imagen grande) no se puede medir desde aquí.
- **IndexedDB con cuota real, lector de pantalla y Cancelar en un móvil.** Los
  fallos de cuota se prueban con almacenes falsos, no con el navegador.

## Límites conocidos que quedan

- **zstd se comprueba después de descomprimir.** `fzstd` no ofrece lectura por
  streaming: el presupuesto de salida del `collection.anki21b` y de los medios
  comprimidos se aplica al resultado ya materializado. Frena un paquete enorme
  antes de escribir nada, pero no evita el pico de ese único frame.
- **El recibo pendiente anota las estadísticas antes de escribirlas.** Si la
  app muere entre el recibo y la primera escritura, deshacer resta días que no
  llegaron a sumarse; la resta se corta en cero (`Math.max(0, …)`) y no toca la
  racha propia. Se prefiere eso a perder la cuenta (N1).
- **Importación interrumpida:** el recibo queda marcado como pendiente y se ve
  en «Mis colecciones» para poder deshacerlo, pero la app no la reanuda sola.
- **Abrir paquetes sigue necesitando `document` + WebAssembly** (`sql.js`); en
  un entorno sin navegador (o sin WASM) el lector no arranca, como antes.

## Menores de la revisión que no se tocaron (no bloquean)

- `src/extras/anki.js` (874 líneas) sigue mezclando el flujo de paquetes con el
  formulario TSV. Separarlo es un cambio de estructura que no cambia
  comportamiento y no se pidió en esta ronda.
- `OWN_MODEL_ID` sigue copiado en `src/anki/import-deck.js` con la misma
  detección por nombre «Chino app». Importarlo del exportador ataría dos módulos
  solo para una constante; queda anotado.
- `revlogId` (`src/anki/exporter.js`) conserva el `for` y el `while` que hacen
  lo mismo, y `showUndo` puede enseñar «quita las 0 tarjetas» con el botón
  activo. Cosmético, sin efecto en los datos.
