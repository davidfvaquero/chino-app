# Pendientes tras las revisiones thermo-nucleares

## Pantallas nuevas y audio (ronda 2, `docs/REVIEW-thermo-pantallas.md`)

Cerrados con prueba de comportamiento en Node: los hallazgos 1-10.

| Hallazgo | Commit | Prueba de comportamiento |
|---|---|---|
| 1 · puntos y racha gratis desde el entrenador de tonos | `97e960c` | `tests/tone-trainer-ui.test.mjs` «terminar sin contestar no dispara la lección»; `tests/gamification.test.mjs` «un entrenamiento repetido no compra puntos» |
| 2 · signos como opción y ordenaciones de 15 fichas | `051ed78` | `tests/exam.test.mjs` «examSentence…» y «no exam question carries a sign… (200 semillas)» |
| 3 · escuchar sin voz del navegador enseñaba la respuesta | `100baf2` | `tests/exam-listen.test.mjs` (3 pruebas) |
| 4 · «Escuchar todo» mudo si el mp3 falla | `71bdd44` | `tests/audio-chain.test.mjs` «un mp3 que falla cae a la voz del navegador, también en la cadena» |
| 5 · teclado sin llegar a «Añadir al repaso» | `1e3f744` | `tests/tone-trainer-ui.test.mjs` «el teclado no le roba Enter a los botones y el foco sigue la ronda» |
| 6 · código muerto de «Hanzi del día» | `935698b` | `tests/handwriting.test.mjs`; `hanzi-dia-practice.js` ya no existe |
| 7 · tres cargadores HSK y tres reglas de glosa | `8ea7dfa` | `tests/hsk-data.test.mjs` (书 dice «book» en examen y entrenador; el índice de audio se pide una vez) |
| 8 · utilidades copiadas en `tone-trainer-gen.js` | `a409bd6` | `tests/tone-trainer.test.mjs` en verde con `shuffle`/`makeRng`/`syllableToMarks` compartidos |
| 9 · añadir al repaso releía el mazo por palabra | `5e96fde` | `tests/exam-addall.test.mjs` (una lectura por lote; el botón reintenta) |
| 10 · historial roto dejaba la pantalla en blanco | `4e5839e` | `tests/placement-ui.test.mjs` «una fila rota del historial no deja la pantalla en blanco» |

### Ronda 3 (`docs/REVIEW-thermo-pantallas-ronda-2.md`)

| Hallazgo | Commit | Prueba de comportamiento |
|---|---|---|
| N1 · el foco del entrenador de tonos se perdía en cada tono y la prueba pasaba por el DOM falso | `9da03c8` | `tests/tone-trainer-ui.test.mjs` «el teclado no le roba Enter a los botones y el foco sigue la ronda» (falla con el código anterior: el foco se quedaba en el nodo suelto) |
| N3 · el tope de práctica era una lista fija y los tres contadores no cuadraban | `9f6bcc1` | `tests/gamification.test.mjs` «N3: diez «Terminar» de práctica en un día dan 50 puntos, 1 lección y ningún logro de 10» y «N3: la práctica de dos pantallas el mismo día paga una sola vez» |
| N2 · el borrado de «Hanzi del día» entró en el commit `1da7924` de otra tarjeta | — (solo historial) | No se puede arreglar sin reescribir la historia, y está prohibido: `HEAD` está bien y el árbol de `1da7924` no arranca. Para el futuro, cada commit se hace con `git commit --only -- <rutas>` (así se ha hecho en esta ronda) y se mira `git diff --cached --stat` antes. Ya estaba anotado en «Cuentas y sincronización» como M10 de la ronda 4 |

N3 cambia una cosa que se notaba: **la práctica paga una vez al día en total**, no
una vez por pantalla. Antes, hacer el entrenador de tonos y además el examen el
mismo día daba 100 puntos; ahora da 50. Es la regla que pedía la revisión («una
sola regla»), y es la única forma de que puntos, logros y semana digan lo mismo.

### Lo que queda abierto de esta revisión, y por qué

- **6 · nombres `hanzi-dia` en el CSS y en las traducciones.** Los módulos ya
  son `handwriting-*` y el lienzo no toca almacenamiento ni red, pero las
  clases CSS (`.hanzi-dia-*`) y las claves `hanziDia.*` de los locales siguen
  con el nombre viejo: renombrarlas toca el lienzo, el CSS y dos ficheros de
  idioma a la vez sin cambiar lo que ve el usuario. Cosmético.
- **7 · `glossOf` de «Descomponer una palabra».** Sigue con su propia limpieza
  porque sus entradas vienen del diccionario (`defs`/`defsEs`, con la notación
  de CC-CEDICT), no de las listas HSK. Unificarla con `shortGloss` cambiaría el
  significado que ya se muestra en miles de entradas del diccionario; el
  examen y el entrenador sí comparten ya una sola regla.
- **11 en adelante (menores ⚪):** sin tocar en esta ronda, por alcance. Siguen
  abiertos: el repintado completo y el foco del examen (11), el tope de espera
  del audio con la velocidad (12), los mp3 en la caché del service worker (13),
  las rutas de `build-audio-azure.py` (14), las esperas de «Descomponer» que no
  se cancelan (15), el lienzo que suma con Enter (16), `phrase.js` (17), las 50
  lecturas de Inicio (18), el CSS repartido y las pruebas que leen el código
  (19), los comentarios del examen (20) y el `AudioContext` por acierto (21).

## Cuentas y sincronización (rondas 2 a 4)

### Ronda 3 (`docs/REVIEW-thermo-cuentas-ronda-2.md`) — cerrado

| Hallazgo | Commit | Prueba de comportamiento |
|---|---|---|
| N1 · la segunda ronda del envío pisaba al otro aparato | `0d2557e` | `tests/sync-convergence.test.mjs` «N1: no se pisa lo que el otro aparato sube durante el pull» (B sincroniza entre el pull y el envío de A: 90 puntos y 6 repasos en A, B y servidor) |
| N3 · el servidor no se reparaba tras «Borrar copia» | `1da7924` | «N3: tras borrar la copia del servidor, B vuelve a subir sus tarjetas y C las recibe» |
| N2 · dos pestañas perdían una entrada de la cola | `d8353c6` | «N2: dos pestañas escribiendo a la vez no pierden una clave de la cola» (locks falso y lecturas de `syncState` solapadas: 2 pendientes y las 2 en el servidor) |
| N4 · la decisión del hallazgo 6 se apoyaba en un ajuste inexistente | `efe6a21` | `tests/login-gate.test.mjs` «the password provider is off without SMTP (N4)» y «#/extras/account draws no password form…» |
| M1 · `signOut` vaciaba el motor fuera de la cadena | `ee62f05` | «M1: cerrar sesion vacia sellos, borrados y cola…» |

N4 cierra también el hallazgo 6 de la ronda 2: el proveedor `password` está
apagado en `src/sync/providers.js` y la app solo entra con Google (o sin
cuenta), así que nadie puede registrar con contraseña el correo de otra
persona. `SYNC.md` ya no nombra ajustes que Supabase no tiene. Queda como paso
de operador, cuando haya SMTP: activar **Confirm email** y volver a poner
`password: enabled:true`.

### Ronda 4 (`docs/REVIEW-thermo-cuentas-ronda-3.md`)

| Hallazgo | Commit | Prueba de comportamiento |
|---|---|---|
| N5 · la fusión de listas recortaba y perdía resultados del examen de nivel | `95a8d9c` | `tests/sync-merge.test.mjs` «mergeProgressList keeps the union of two placement histories», «…does not drop the older entry when the lists overlap» y `tests/sync-convergence.test.mjs` «N5: un examen de nivel en cada aparato sobrevive a la sincronizacion» (A y B hacen uno: los dos y el servidor acaban con 2) |
| M6 · borrar algo que el servidor no tiene dejaba la cola colgada | `e2792c4` | `tests/sync-convergence.test.mjs` «M6: crear y borrar antes de sincronizar no deja la cola colgada» |
| M7 · un pull en curso volvía a sellar tras cerrar sesión | `6a9c7c3` | «M7: un pull en curso no sella nada despues de cerrar sesion» |
| M8 · `refusedLastPush` era una bandera de módulo | `f20ebd3` | «M8: push() devuelve cuantos rechazo el servidor y la fila sigue en cola» |
| M9 · dos formas de comparar valores | `7a72a64` | `tests/sync-merge.test.mjs` «canonical compara valores sin depender del orden de claves» y «mergeProgressList trata como duplicada la misma entrada con las claves en otro orden» |
| N4 · `SYNC.md` pedía dejar el registro con contraseña abierto | `a7089dc` (solo docs) | Paso 4 y «Limitaciones» reescritos: Email **apagado** en el panel, con el `curl` de comprobación. El código no cambia |

**Sigue abierto de N4: el interruptor de Supabase.** Apagar Email es un cambio
en el panel del proyecto, no en el repo, y yo no tengo la clave de administrador
(no se inventa ni se pide). Hoy, 29-dic-2026,
`GET /auth/v1/settings` del proyecto real devuelve `"email":true`: mientras
David no apague **Authentication → Sign In / Providers → Email**, el registro
con contraseña por `POST /auth/v1/signup` desde fuera de la app sigue vivo. La
comprobación es la del paso 4 de `SYNC.md` (`"email":false`).


### Límites conocidos que quedan (con motivo)

- **Hallazgo 2 — el reloj sigue siendo del cliente.** Se arregló el síntoma que
  se notaba (una edición nueva ya no pierde contra una copia remota más nueva:
  la clave pendiente gana en la fusión). Desde la ronda 3, si el servidor
  rechaza la fila por llevar un sello menor, esta se queda en la cola, el pull
  siguiente fusiona las dos copias y el envío manda el ganador (N1). No se
  cambió al modelo de `rev` del servidor que propone la revisión: eso obliga a
  migrar la tabla (`rev bigint` + cursor) y a tocar todos los clientes a la vez,
  y este repo solo tiene un cliente. Queda como mejora si algún día hay más de
  uno.
- **Hallazgo 10 — restaurar con sesión abierta.** Implementado el aviso de la
  opción mínima (la pantalla de copia lo dice y pide cerrar sesión). El `epoch`
  por cuenta que permitiría «volver atrás» de verdad no está: es un cambio de
  modelo de datos (tabla + fusión) y no cabía sin ampliar alcance.
- **Hallazgo 7 — los borrados (tombstones) no se limpian nunca.** El pull ya
  pagina y lo trae todo, así que el problema de las 1000 filas está cerrado,
  pero las filas `deleted` se acumulan. Limpiarlas necesita una tarea en el
  servidor (pg_cron) o una fecha de caducidad en el cliente; no se hizo.
- **Hallazgo 11 — reparto de ficheros.** Hecho: `src/auth/session.js` (único
  dueño de `SESSION_KEY`), `src/sync/transport.js` (petición autenticada con
  una sola renovación) y `src/sync/client.js` (cola y fusión). Falta mover el
  botón de proveedor de `src/sync/providers.js` a `src/auth/provider-button.js`:
  es cosmético y cambia imports de dos pantallas.

### Menores abiertos (no pedidos en estas rondas)

- **12.** `sync.signOut` ya vacía `syncState` dentro de la cadena (M1). Falta
  la pregunta «¿añadir el progreso de este aparato a esta cuenta?» al entrar.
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
  mientras envía y el aviso lleva `role="alert"` + `aria-live`. Con el
  formulario oculto (N4) no se ve, pero el componente sigue ahí para cuando
  vuelva la contraseña.
- **18.** La privacidad: `adopt` guarda solo `{ id, email }` y, con la
  contraseña apagada (N4), el registro con contraseña que guardaba `data.user`
  entero ya no se dibuja. El texto de «sin terceros» sigue igual.
- **19.** `ensureStyles` sigue copiado en cada módulo.
- **M2.** Nombres duplicados (`adopt`/`adoptSession`, `exchangeCode`/
  `exchangeOAuthCode`, `refresh`/`refreshSession`) y `login.js` comprueba
  `typeof syncClient.live === 'function'`: cosmético, no cambia comportamiento.
- **M3.** Al pulsar «Recargar» del aviso de versión nueva, el
  `controllerchange` recarga **todas** las pestañas abiertas, no solo la que
  pulsó. Arreglarlo necesita marcar el clic y separar «recargar» de «avisar»;
  no se pidió en esta ronda.
- **M4.** Google sin `crypto.subtle` (por `http://` en la red local) falla en
  silencio: el botón no hace nada. Mostrar `account.oauthFailed` necesita un
  hueco de aviso en la pantalla de entrada; no se pidió.
- **M5.** Queda un hueco de una lectura en el pull (entre `store.get` y
  `store.set`/cola). Se cerraría con «comparar y escribir» en una sola
  transacción en el driver; el driver actual no lo ofrece.
- **M10 (ronda 4) · el commit `1da7924` (N3) lleva borrados de otra tarjeta.**
  Ese commit quita `hanzi-dia-*.js` mientras `hanzi-write-board.js` todavía los
  importa, así que su árbol no arranca (no sirve para `git bisect`); HEAD sí
  arranca. Arreglarlo pide reescribir la historia y está prohibido. Para la
  próxima vez: varios trabajadores en el mismo índice y `git commit --only --
  <rutas>`, mirando `git diff --cached --stat` antes de cada commit (ya se usó
  en esta ronda).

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
