# Revisión thermo-nuclear: Cuentas y sincronización — ronda 2 de 4

Revisor: opus (solo lectura). Commits revisados: `cb1f3a8..758f1da` (tarjeta
t_7ea9949e) sobre `f16e2f7`. Fecha: 29-dic-2026. Alcance: el de
`docs/REVIEW-thermo-cuentas.md` (`src/sync/*`, `src/auth/*`, `login.js`,
`account.js`, `main.js`, `pwa.js`, `sw.js`, copia, esquema SQL).

VEREDICTO: NO APROBADO

## Resumen para David (10 líneas)

1. Se arreglaron bien 7 de los 11 problemas importantes: Google ya no acepta enlaces trampa, la versión nueva espera a «Recargar», el pull pide por páginas, etc.
2. Los puntos de dos aparatos ya se suman cuando cada uno sincroniza a su turno (probado).
3. Problema nuevo 1: si el otro aparato sincroniza **justo mientras** este sincroniza, este pisa el servidor y se pierden puntos o repasos del otro (probado: 90 puntos → 60; 6 repasos → 4).
4. Y después los dos aparatos se quedan distintos para siempre: el que tiene más no lo vuelve a subir (probado).
5. Problema nuevo 2: con la app abierta en **dos pestañas**, un cambio puede no subirse nunca (probado).
6. Problema nuevo 3: tras «Borrar copia del servidor», el otro aparato **no** vuelve a subir nada (el texto dice lo contrario) y un aparato nuevo entra vacío (probado).
7. Problema 6 (alguien registra antes tu correo) sigue abierto, y el ajuste que pide `SYNC.md` («desactivar el enlace por correo») **no existe** en Supabase.
8. Lo que se arregla con un aviso (restaurar copia con sesión) vale como arreglo mínimo.
9. Las 1683 pruebas pasan (1682 + 1 omitida), el build sale bien y no hay mazos ni claves en el repo.
10. Arreglar antes de publicar: nuevos 1, 2 y 3, y el 6 (quitar la contraseña hasta tener correo de confirmación).

## Comprobaciones

- `npm test`: 1683 pruebas, 1682 pasan, 1 omitida («sin configurar»), 0 fallan.
- Build: `OUT_DIR=<scratch> node scripts/build.mjs` → 3128 ficheros, `sw version 50ca96b91a39`. El `sw.js` construido solo llama a `skipWaiting` dentro del mensaje `SKIP_WAITING`.
- Privacidad: `git log -p f16e2f7..758f1da` sin JWT, `sb_secret_`, `service_role`, `sk-or-`, texto chino ni ficheros de mazo; el único correo es el ejemplo `tu@gmail.com` de `SYNC.md`. `git grep` sin secretos fuera de `docs/`. Los 6 commits son de `davidfvaquero`, sin `Co-authored-by`.
- Sondas: un script fuera del repo con `createSync`, `createStorage(memoryDriver())` y un servidor falso igual al de `tests/sync-convergence.test.mjs` (mismo disparador «gana el más nuevo»). Solo datos inventados:

```
P1  servidor tras el envío de A (esperado 90): 60
P1  tras 3 rondas más A/B/servidor:            60 90 60
P1b repasos A/B/servidor tras 3 rondas (6 6 6): 4 6 4
P2  pendientes tras escribir una clave en cada pestaña (esperado 2): 1
P2  servidor x/y tras sincronizar las dos (esperado 2 2): 1 2
P3  borrar copia: ok, sesión de A después: true null
P3  filas en el servidor tras sincronizar B: 0
P3  aparato nuevo C: 0 tarjetas de 3 que tiene B
```

## Estado de los hallazgos de la ronda 1

| # | Hallazgo | Estado | Comprobación |
|---|---|---|---|
| 1 | `gamification` y listas de `progress` como un bloque | **Cerrado** si cada aparato sincroniza a su turno | `MERGERS` en `src/sync/merge.js:163-166`, `mergeGamification` recalcula los puntos desde `dayPoints`. Prueba en `sync-convergence`. Falla si los dos sincronizan a la vez: ver N1. |
| 2 | Reloj atrasado pierde ediciones | **Cerrado el síntoma; el arreglo abre N1** | La clave sucia gana (`preferLocal`, `merge.js:206`) y el pull vuelve a sellarla por encima (`client.js:356-358`). La segunda ronda del envío (`client.js:159`, `:244-249`) vuelve a sellar a ciegas cualquier fila rechazada. No se pasó al reloj del servidor (`rev`), como indica `PENDIENTES-thermo.md`. |
| 3 | Escrituras durante el pull no se apuntan | **Cerrado** | La bandera global se cambió por `origin: 'sync'` (`src/storage.js`, `client.js:506`) y se vuelve a leer antes de escribir (`client.js:327-329`). Queda un hueco de una lectura (ver «Menores»). |
| 4 | «Borrar copia» se deshace | **Cerrado en este aparato; abre N3** | `deleteRemoteData` borra y cierra la sesión (`client.js:480-493`). `signOut` borra `syncState`. El texto nuevo dice algo que no pasa (N3). |
| 5 | Vuelta de Google acepta `#access_token` | **Cerrado** | Rama `tokens` borrada (`providers.js`), PKCE S256 con el verificador en `sessionStorage`, `replaceState` antes del primer `await` (`main.js:177-178`), `adopt` valida antes de guardar y guarda `{id, email}`, aviso `account.oauthFailed`. |
| 6 | Registro sin confirmar el correo + Google | **Abierto, con una mitigación que no existe** | `SYNC.md:79-82` pide desactivar «Link accounts with the same email». Supabase no tiene ese ajuste: el enlace automático por correo no se puede apagar (docs «Auth identities» e issue supabase/auth#313). Con «Confirm email» apagado, el correo del registro con contraseña cuenta como confirmado, así que Google **sí** se enlaza a esa cuenta. Ver N4. |
| 7 | El pull no pagina | **Cerrado** | `order=store.asc,key.asc&limit=1000&offset=…` (`client.js:274-284`). Prueba con 2500 filas. Los tombstones siguen sin limpiarse (pendiente declarado). |
| 8 | Sube y baja todo; varias sincronizaciones a la vez | **Cerrado a medias** | Envío solo de claves sucias (`client.js:163-192`) y `syncNow` de vuelo único (`:381-401`): bien. El pull **sigue bajando todas las filas** en cada sincronización, también al pasar a segundo plano. Sin cursor no hay pull por diferencias. |
| 9 | `skipWaiting` mezcla código viejo y nuevo | **Cerrado** | Sin `skipWaiting` en `install`; mensaje `SKIP_WAITING` (`sw.js`); aviso con `registration.waiting` y `updatefound` (`pwa.js:65-79`); recarga en `controllerchange`. Ver menor M3. |
| 10 | Restaurar con sesión deja la copia a medias | **Cerrado (opción mínima: aviso)** | `restoreWarningNeeded` + `backupScreen.import.syncWarning` (`src/extras/backup.js`). El `epoch` sigue pendiente, como estaba previsto. |
| 11 | `client.js` hace cuatro trabajos y `login.js` decide la sesión | **Cerrado a medias** | `src/auth/session.js` es el dueño de la sesión, `transport.js` el del envío autenticado, y `login.js` solo llama a `live()`. Pendiente: el botón en `provider-button.js`. Ahora `session.js` borra el estado del motor de sincronización (M1). |
| 12 | Cerrar sesión no limpia `syncState` | **Cerrado a medias** | `signOut` borra `syncState`, pero fuera de la cadena `mutate` (M1). Falta la pregunta «¿añadir el progreso de este aparato?». |
| 13 | Errores de sesión mal clasificados | **Cerrado a medias** | Renovación única y `offline` propagado (`transport.js:32`). Una sesión rechazada sigue sin borrarse ni avisarse en mitad del uso. Un JSON roto en el pull sigue saliendo como `offline`. |
| 14-17, 19 | `persist()`, SQL, CSP, accesibilidad, `ensureStyles` | **Abiertos** (declarados en `PENDIENTES-thermo.md`) | `persist()` en cada arranque (`backup.js:229`), sin `check`/`search_path`, `connect-src https:`, 40 copias de `ensureStyles`. |
| 18 | Privacidad: texto y `user` completo | **Cerrado a medias** | `adopt` guarda solo `{id, email}`, pero el registro y el inicio con contraseña siguen guardando `data.user` entero (`session.js:104`, `:114`). `account.privacy` sigue diciendo «sin terceros». |

---

## Hallazgos nuevos

### N1. 🟠 Importante — La segunda ronda del envío pisa el servidor sin fusionar, y el pull no vuelve a subir lo fusionado. **Arreglar antes de publicar.** (probado)

- **Dónde:** `src/sync/client.js:159-255`. Si el servidor rechaza una fila porque guarda otra más nueva, la ronda 2 la vuelve a sellar por encima (`:246`) y vuelve a enviar **el mismo valor local**, sin fusionarlo con la fila que acaba de devolver el servidor (`back.value`). Después, en el pull (`:361-364`), un ganador fusionado que no coincide con el servidor solo se sube si ya estaba en la cola. Si no estaba sucio, se queda solo en local.
- **Por qué importa:** A hace pull. Mientras tanto, B sincroniza sus puntos o un repaso. Luego A envía, el servidor lo rechaza, y A lo reenvía y gana. Se pierde lo de B: 90 puntos quedan en 60 y 6 repasos en 4 (P1, P1b). Después B fusiona y tiene el valor bueno, pero no lo sube porque no está sucio. Los aparatos se quedan distintos hasta que B vuelva a tocar esa clave. En una tarjeta concreta eso puede no pasar nunca. La ronda 2 sobra: el pull siguiente ya vuelve a sellar una clave sucia por encima del servidor (`:356-358`). Es justo la protección del disparador que la ronda 2 desactiva.
- **Arreglo (borra ramas):** quitar el bucle `round` y la rama de volver a sellar del envío. Una fila rechazada se queda en la cola y `syncNow` repite el ciclo (`again = true`), así que el siguiente pull la fusiona con la fila nueva. En el paso 3 del pull, encolar **cualquier** clave cuyo valor ganador no coincida con `remoteRow.value`, esté sucia o no. Una sola regla («si local ≠ servidor tras fusionar, se encola») cubre las uniones, la regla de más repasos y el reloj atrasado.
- **Cómo comprobarlo:** prueba en `sync-convergence` con `server.onGet` que hace sincronizar a B entre el pull y el envío de A, para `gamification/state` y para una tarjeta `srs`. Tras dos `syncNow` por aparato, A, B y el servidor tienen 90 puntos y 6 repasos.

### N2. 🟠 Importante — Dos pestañas pierden cambios de la cola, y ahora eso es perder datos. **Arreglar antes de publicar.** (probado)

- **Dónde:** `mutate` (`client.js:83-94`) solo ordena el trabajo **dentro de una pestaña**. Dos pestañas leen y guardan `meta/syncState` cada una a su ritmo. El envío solo sube lo que hay en la cola (`:173`).
- **Por qué importa:** antes de esta ronda, el envío subía todo y se tapaba el problema. Ahora una entrada perdida es un cambio que no llega nunca al servidor ni a los otros aparatos (P2: el servidor se queda con `x = 1` y las dos pestañas tienen `x = 2`). Abrir la app en dos pestañas del ordenador es normal.
- **Arreglo:** envolver `mutate` en `navigator.locks.request('chino-sync-state', …)` cuando exista, y dejar la cadena actual de respaldo. Con N1 arreglado, la mayoría de los casos se recupera solos en el siguiente pull, pero no un empate de sello en el que gana el valor remoto.
- **Cómo comprobarlo:** prueba con dos `createStorage` sobre el mismo driver y un `locks` falso: dos escrituras a la vez dejan 2 claves pendientes y las dos llegan al servidor.

### N3. 🟠 Importante — El servidor nunca se repara: tras «Borrar copia», un aparato nuevo entra vacío. **Arreglar antes de publicar.** (probado)

- **Dónde:** `client.js:173` (una clave con sello y sin marcar como sucia no se envía nunca) y `:322` (una clave local sin fila en el servidor se salta en el pull). Texto `account.deleteConfirm` en `src/locales/*/account.json`.
- **Por qué importa:** cada aparato cree que el servidor tiene lo que subió alguna vez. Si el servidor lo pierde, nadie lo vuelve a subir. Esto pasa con «Borrar copia» en otro aparato, con una restauración de Supabase o con un borrado a mano. En P3, B tiene 3 tarjetas y el servidor 0, y un aparato C nuevo entra con 0. El texto nuevo dice «si otro aparato sigue con la sesión abierta, volverá a subirla», y no es verdad. Solo sube lo que se cambie a partir de entonces.
- **Arreglo:** el pull ya baja todo, así que basta con una regla: tras un pull completo, una clave local con sello que no está en `remote` se encola (o se le borra el sello para que el envío la trate como nunca subida). Después, ajustar el texto a lo que pase de verdad.
- **Cómo comprobarlo:** la sonda P3 como prueba. Tras `deleteRemoteData` en A y `syncNow` en B, el servidor vuelve a tener 3 filas y C recibe 3.

### N4. 🟠 Importante — La decisión del hallazgo 6 se apoya en un ajuste que Supabase no tiene. **Arreglar antes de publicar** (si la app es pública).

- **Dónde:** `docs/SYNC.md:79-82`. El proveedor `password` sigue activado (`src/sync/providers.js:22`).
- **Por qué importa:** la mitigación «mientras no haya SMTP» no se puede aplicar. Supabase enlaza siempre las identidades con el mismo correo. Con «Confirm email» apagado, el correo de quien se registra con contraseña cuenta como confirmado, así que alguien puede registrar tu correo y luego tu entrada con Google cae en su cuenta. Hoy el riesgo sigue entero.
- **Arreglo:** mientras no haya SMTP, `password: enabled:false` en `PROVIDERS` y registrar solo con Google (opción «a» de la ronda 1, un cambio de una línea). Con SMTP propio, activar «Confirm email» y volver a activar la contraseña. Corregir `SYNC.md`.
- **Cómo comprobarlo:** la pantalla de entrada no dibuja el formulario de contraseña, y `SYNC.md` no nombra ajustes que no existen.

## Menores nuevos o que quedan

- **M1. `session.signOut` borra el estado del motor por un texto suelto y fuera de la cadena.** `session.js:215` repite `'syncState'` (el dueño es `STATE_KEY` en `client.js:41`). Además se salta `mutate`: un envío en curso que termina después de cerrar la sesión vuelve a guardar el `syncState` de la cuenta anterior (`client.js:257`). Arreglo: `sync.signOut` = `mutate(reset)` + `session.signOut()`, y que la sesión no sepa nada de `syncState`.
- **M2. Nombres duplicados.** `session.js:243-247` exporta `adopt`/`adoptSession`, `exchangeCode`/`exchangeOAuthCode` y `refresh`/`refreshSession`, y `client.js:516-523` los vuelve a renombrar. Dejar un nombre por cosa. `login.js` todavía comprueba `typeof syncClient.live === 'function'`. En `storage.js`, `emit` crea y borra `origin` en dos pasos para no mandar `origin: undefined`: basta con `...(origin ? { origin } : {})`.
- **M3. Varias pestañas se recargan solas.** El clic en «Recargar» de una pestaña activa el SW nuevo con `clients.claim()`, y el `controllerchange` recarga **todas** las pestañas (`pwa.js:80`), aunque estés trabajando en otra. Arreglo: recargar solo la pestaña que pulsó (marcarlo en el clic) y en las demás mostrar el aviso.
- **M4. Google sin `crypto.subtle` falla en silencio.** Por `http://` en la red local, `challengeFor` lanza un error dentro de un `onclick` asíncrono (`providers.js:90`, `:211`) y el botón no hace nada. Mostrar `account.oauthFailed`.
- **M5. Hueco de una lectura en el pull.** Entre `store.get` (`client.js:327`) y `store.set` (`:335`) puede terminar una escritura del usuario que ya estaba en marcha. El paso 3 la pisa con el sello y la quita de la cola (`:364`). Es raro. Se cerraría si el driver diera «comparar y escribir» en una sola transacción.

## Lo que está bien

- PKCE hecho como se pidió: el verificador es de un solo uso, la URL se limpia antes de esperar y nada en la URL puede crear una sesión.
- La sesión tiene un solo dueño y `login.js` ya no borra claves por su cuenta.
- `MERGERS` es la tabla por almacén que se pidió, y los puntos salen de los días, no de un total.
- Pull paginado y `syncNow` de vuelo único, con pruebas de comportamiento.
- SW: patrón estándar de «esperar y activar al pulsar», probado ejecutando `sw.js`.
- Ningún fichero pasa de 1000 líneas (`client.js` 539, `session.js` 252).

## Orden recomendado para la ronda 3

1. N4: apagar la contraseña (una línea) y corregir `SYNC.md`.
2. N1 y N3 juntos: una sola regla en el pull («si lo local no coincide con el servidor, o el servidor no lo tiene, se encola») y quitar la ronda 2 del envío.
3. N2: `navigator.locks` en `mutate`.
4. M1 y M3.
