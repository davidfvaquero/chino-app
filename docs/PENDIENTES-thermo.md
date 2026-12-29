# Pendientes tras las revisiones thermo-nucleares

## Cuentas y sincronización (ronda 2, `docs/REVIEW-thermo-cuentas.md`)

Arreglados y con prueba de comportamiento en Node: los hallazgos 1, 2, 3, 4, 5,
7, 8, 9, 10 (aviso) y 11 (sesión con un solo dueño). Lo que **no** se cierra
aquí y por qué:

### Hallazgo 6 (ronda 2) — cerrado en la ronda 3 apagando la contraseña

- **Correo sin confirmar + Google.** El ajuste «Link accounts with the same
  email» que pedía `SYNC.md` no existe en Supabase, así que aquella mitigación
  no se podía aplicar. En la ronda 3 se tomó la opción «a»: el proveedor
  `password` está **apagado** en `src/sync/providers.js` y la app solo entra con
  Google (o sin cuenta), de modo que nadie puede registrar con contraseña el
  correo de otra persona. `SYNC.md` ya no nombra ajustes inexistentes. Queda
  como paso de operador, cuando haya SMTP: activar **Confirm email** y volver a
  poner `password: enabled:true`.

### Límites conocidos que quedan (con motivo)

- **Hallazgo 2 — el reloj sigue siendo del cliente.** Se arregló el síntoma que
  se notaba (una edición nueva ya no pierde contra una copia remota más nueva:
  la clave pendiente gana en la fusión, y si el servidor la rechaza por llevar
  un sello menor, se vuelve a sellar por encima y se reenvía). No se cambió al
  modelo de `rev` del servidor que propone la revisión: eso obliga a migrar la
  tabla (`rev bigint` + cursor) y a tocar todos los clientes a la vez, y este
  repo solo tiene un cliente. Queda como mejora si algún día hay más de uno.
- **Hallazgo 10 — restaurar con sesión abierta.** Implementado el aviso de la
  opción mínima (la pantalla de copia lo dice y pide cerrar sesión). El `epoch`
  por cuenta que permitiría «volver atrás» de verdad no está: es un cambio de
  modelo de datos (tabla + fusión) y no cabía en esta ronda sin ampliar alcance.
- **Hallazgo 7 — los borrados (tombstones) no se limpian nunca.** El pull ya
  pagina y lo trae todo, así que el problema de las 1000 filas está cerrado,
  pero las filas `deleted` se acumulan. Limpiarlas necesita una tarea en el
  servidor (pg_cron) o una fecha de caducidad en el cliente; no se hizo.
- **Hallazgo 11 — reparto de ficheros.** Hecho: `src/auth/session.js` (único
  dueño de `SESSION_KEY`), `src/sync/transport.js` (petición autenticada con
  una sola renovación) y `src/sync/client.js` (cola y fusión). Falta mover el
  botón de proveedor de `src/sync/providers.js` a `src/auth/provider-button.js`:
  es cosmético y cambia imports de dos pantallas.

### Menores (no pedidos en esta ronda, siguen abiertos)

- **12.** `signOut` ya borra `syncState` (el siguiente usuario del aparato no
  hereda sellos ni borrados). Falta la pregunta «¿añadir el progreso de este
  aparato a esta cuenta?» al entrar.
- **13.** Hecho: una renovación en vuelo compartida y un fallo de red al
  renovar ya no se confunde con sesión muerta. Falta avisar «tu sesión
  terminó» cuando el servidor la revoca a mitad de uso y validar la forma de
  cada fila remota antes de aplicarla.
- **14.** `navigator.storage.persist()` se sigue pidiendo en cada arranque
  (Firefox vuelve a mostrar el aviso si se cerró sin elegir).
- **15.** El esquema SQL no limita `store` ni el tamaño de `value` y la función
  del disparador no fija `search_path`.
- **16.** La CSP sigue con `connect-src 'self' https:` (demasiado abierta).
- **17.** El botón de enviar del formulario de contraseña no se desactiva
  mientras envía y el aviso lleva `role="alert"` + `aria-live`.
- **18.** El texto de privacidad y el `user` guardado en la sesión: la sesión
  ya guarda solo `{ id, email }`; el texto de «sin terceros» sigue igual.
- **19.** `ensureStyles` sigue copiado en cada módulo.

## Anki (ronda 2, `docs/REVIEW-thermo-anki.md`)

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

## Anki (ronda 3, `docs/REVIEW-thermo-anki-ronda-3.md`)

Ronda 3 dejó un solo hallazgo importante abierto, **N5**, y cuatro menores.

### Lo que arregló la ronda 4

| Hallazgo | Commit | Prueba |
|---|---|---|
| N5 · la regla única separaba «bàba» de «bà ba» y duplicaba palabras | `46b7216` | `tests/srs.test.mjs` «one reading, two spellings: the HSK list and the dictionary are the same word» y `tests/anki.test.mjs` «the TSV door knows the HSK spelling of a word already in the deck» |

N5 se cerró en su sitio, `readingKey` (`src/srs.js`): se quitan espacios,
apóstrofos, guiones y el punto de sílaba, `v`/`u:` pasan a `ü`, y los tonos se
quedan, así que `好 hǎo` y `好 hào` siguen siendo dos tarjetas. La pantalla del
diccionario marca «Añadido» con esa misma regla (`createIdentity`), no solo por
id, así que una palabra que ya está en el mazo desde una lección sale como
añadida y el botón no engaña.

### Menores que quedan abiertos (no bloquean, con motivo)

- **M1 · caída entre la anotación del recibo y las estadísticas.** Cerrarlo pide
  escribir recibo y `stats:*` en una sola transacción (o anotar día a día lo ya
  escrito). El almacén no tiene transacciones y añadirlas es un cambio de
  `src/storage.js` que toca toda la app, no solo Anki; en esta ronda no cabía
  sin ampliar el alcance. El error máximo es el delta de una importación, solo
  si la pestaña muere en esa ventana.
- **M2 · `revertCounter` borra el registro entero si no existía antes.** Solo
  pasa si el usuario no tenía ese registro, otra pestaña escribe durante la
  importación y además la importación falla. El arreglo propuesto (borrar solo
  si lo que queda es exactamente lo que escribimos) obliga a que el recibo
  guarde el valor que se escribió campo a campo; es más superficie de la que
  toca esta ronda y el caso es muy improbable.
- **M3 · el aviso de «demasiado grande» no dice los 512 MB.** Es una línea de
  texto en `src/extras/anki.js`, pero ese módulo no tiene arnés de pruebas en
  Node (necesita DOM y un paquete de más de 512 MB para provocarlo). Queda
  anotado para hacerlo junto con una prueba de navegador del formulario.
- **M4 · `importCards` escribe dos veces cada tarjeta planificada.** Unir las
  dos escrituras (la tarjeta y su planificación de Anki) pide que `addMany`
  acepte campos extra para `makeCard` o una transacción; hoy `addMany` es el
  único escritor del mazo y se prefiere no abrir esa puerta por un fallo que
  solo se ve si la app muere entre las dos escrituras. La rama `created: false`
  sigue sin prueba porque `planImport` ya filtra esa fila.

### Comprobación que sigue pendiente de otro entorno

- Abrir el `.apkg` exportado en Anki Desktop y AnkiDroid (hallazgos 4 y 5 de la
  ronda 3) sigue sin hacerse: esta máquina no tiene Anki instalado.
