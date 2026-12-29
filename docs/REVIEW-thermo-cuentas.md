# Revisión thermo-nuclear: Cuentas y sincronización

Revisor: opus (solo lectura). Commit revisado: `6267c76`. Fecha: 29-dic-2026.
Alcance: `src/sync/*`, `src/auth/password-form.js`, `src/screens/login.js`,
`src/extras/account.js`, arranque en `src/main.js`, vuelta de Google,
`src/pwa.js`, `sw.js`, `src/backup.js` (aviso semanal y `storage.persist()`),
`deploy/supabase-schema.sql`.

## Veredicto: **NO APROBADO**

## Resumen para David (15 líneas)

1. El servidor de cuentas ya existe y responde (antes no). La app funciona sin red y sin cuenta.
2. Las claves están bien: solo la pública en el código, nunca la secreta. Los tokens no salen en la copia ni en la sincronización.
3. Problema 1: si estudias en dos aparatos antes de sincronizar, **se pierden los puntos y días** de uno de ellos (probado).
4. Problema 2: si un aparato tiene la **hora atrasada**, sus cambios nuevos pierden contra cambios viejos del otro (probado).
5. Problema 3: si respondes una tarjeta **mientras la app baja datos al abrir**, ese cambio no se apunta para subir (probado).
6. Problema 4: «Borrar copia del servidor» **se deshace sola** en la siguiente sincronización (probado).
7. Problema 5: un enlace malicioso puede **meterte en la cuenta de otra persona** sin que lo notes, y tu progreso se sube allí.
8. Problema 6: con «confirmar correo» apagado, alguien puede crear antes una cuenta con tu correo; revisa cómo enlaza Google.
9. Problema 7: el servidor da como mucho 1000 filas por petición; con más de 1000 tarjetas, otro aparato **no recibe todo**.
10. Problema 8: cada sincronización sube y baja **todo** tu progreso; en el móvil gasta datos y agota el plan gratis.
11. Problema 9: al salir una versión nueva, la app puede **mezclar código viejo y nuevo** antes de que pulses «Recargar».
12. Problema 10: restaurar una copia con la cuenta abierta deja **la mitad restaurada**: las tarjetas vuelven a lo del servidor.
13. El código de sincronización mezcla demasiadas cosas en un fichero y la pantalla de entrada decide si la sesión vale.
14. Las 118 pruebas de esta parte pasan, pero ninguna prueba los 10 problemas de arriba.
15. Arreglar antes de publicar: 1, 2, 3, 4, 5, 6 y 7. El resto puede esperar un poco.

## Estado de los hallazgos anteriores (`docs/REVIEW-app-chino.md`)

| Hallazgo | Estado | Comprobación |
|---|---|---|
| 🔴 C1 servidor inexistente | **Cerrado** | `dns.google` da `Status:0`; `GET /auth/v1/health` = 200; `GET /rest/v1/sync_blobs` sin sesión = `[]` (RLS activo). |
| 🔴 C2 progreso sin protección | **Cerrado** | `requestPersistentStorage()` en `src/main.js:161`; aviso semanal en `src/screens/home.js:394-403` con `backupReminder` (`src/backup.js:213`). |
| 🟠 I1 cola sin sesión | **Cerrado** | `attach()` solo con sesión (`src/main.js:135-137`), `enqueue` exige sesión (`src/sync/client.js:519`), `pruneQueue` al arrancar (`:505`). Pruebas `tests/sync-offline-i1.test.mjs`. |
| Propuesta «quitar la pantalla de entrada al abrir» | **Abierta (decisión de producto)** | La puerta sigue y `GATE_VERSION = 2` (`src/screens/login.js:71`) la vuelve a mostrar una vez a quien eligió «sin cuenta». |

Los hallazgos de `REVIEW-2` I17 y `REVIEW-3` I11/I12 (reloj adelantado, escritura durante el envío, envío fuera de la cadena de estado) siguen cerrados y con prueba. El hallazgo 2 de abajo es el caso contrario (reloj **atrasado**), que no estaba cubierto.

Ejecutado: `node --test tests/sync-*.test.mjs tests/login-gate.test.mjs tests/backup.test.mjs` → 119 pruebas, 118 pasan, 1 omitida (la de «sin configurar», porque el repo está configurado), 0 fallan.

Los hallazgos marcados «probado» se reprodujeron con un script fuera del repo que usa `createSync` y un servidor falso igual al de `tests/sync-convergence.test.mjs`:

```
1 gamification A/B after sync (expected 90 if no loss): 40 40
2 clock-behind: B edited last to light; now A/B = dark dark
3 user write during pull: stamped? false queued? false
4 rows after delete: 0
4 rows after next sync (visibility/online/debounce): 1
```

---

## Hallazgos

### 1. 🟠 Importante — La fusión trata `gamification/state` como un único bloque: se pierden puntos y días. **Arreglar antes de publicar.** (probado)

- **Dónde:** `src/sync/merge.js:47-74` (`mergeRecord` elige un valor entero), `src/gamification.js:175-176` (todo el estado de logros vive en una sola clave `state`: `points`, `days`, `dayPoints`, `events`, `achievements`, `freezesUsed`). Pasa lo mismo con las listas de `progress` (`src/learn/placement.js:63`, `src/learn/hanzi-dia-practice.js:27`).
- **Por qué importa:** el aparato A gana 50 puntos sin red y el B gana 30. Tras sincronizar, ambos muestran el valor del último que escribió. En la prueba, 10+50+30 terminó en 40. También se pierden días de racha y logros. Es la pérdida de datos que más se nota al usar dos aparatos.
- **Arreglo:** dejar en `merge.js` una tabla de fusión por almacén y no un caso especial más dentro de `mergeRecord`, por ejemplo `MERGERS = { srs: mergeSrs, gamification: mergeGamification }`, con LWW por defecto. Para `gamification`: unir `days`/`dayPoints`/`dayEvents` día a día con `max`, unir `achievements`, `levels` y `freezesUsed`, y recalcular `points`, `streak` y `bestStreak` a partir de los días fusionados (no guardarlos como total). Para las listas de `progress`: unión por id.
- **Cómo comprobarlo:** prueba en `tests/sync-convergence.test.mjs` con dos clientes que suman puntos sin red. Tras `syncNow` en los dos, ambos tienen los puntos de los dos aparatos y la unión de `days`.

### 2. 🟠 Importante — La hora del aparato decide quién gana: un reloj atrasado pierde ediciones nuevas. **Arreglar antes de publicar.** (probado)

- **Dónde:** el sello lo pone el cliente (`src/sync/client.js:165`, `:522`, `:540`). El servidor solo frena la hora **adelantada** (`deploy/supabase-schema.sql:50-52`) y compara sellos del cliente (`:55`).
- **Por qué importa:** si el aparato B va 1 día atrasado, lo que cambias en B hoy lleva un sello anterior a lo que cambiaste ayer en A, y se descarta. En la prueba, el último cambio real (`light`) se perdió en los dos aparatos. Hoy el modelo lo compensa con varios parches: tope de +5 min, adoptar el sello capado (`client.js:376-384`), volver a sellar por encima del remoto (`client.js:446-452`), la regla de repasos de `srs` y el desempate por JSON. Cada parche es una rama más que entender, y aun así no cubre este caso.
- **Arreglo (simplifica mucho):** que el servidor sea el único reloj. Añadir `rev bigint` (o `server_at timestamptz`) que el disparador fija siempre (`new.rev := nextval(...)` o `now()`). El cliente guarda por clave el `rev` que vio la última vez (`baseRev`) y lo envía. Si en el servidor `old.rev <> new.base_rev`, hay conflicto: el servidor conserva su fila y el cliente fusiona en el siguiente pull con el hallazgo 1. Así sobran el tope de reloj, `adopt stamp` y `restamp`. Además se gana un cursor fiable para el pull por diferencias (hallazgos 7 y 8).
- **Cómo comprobarlo:** la misma prueba del script (cliente B con `now` −1 día, edita después que A): ambos terminan con el valor de B. Las pruebas I11/I17 actuales deben seguir pasando o quedar obsoletas por diseño.

### 3. 🟠 Importante — Lo que haces mientras la app aplica el pull no se apunta, y puede quedar pisado. **Arreglar antes de publicar.** (probado)

- **Dónde:** bandera global `applying` (`src/sync/client.js:57`), activa durante todo el bucle de escrituras del pull (`:426-459`). El gancho descarta **cualquier** escritura mientras está activa (`:516`, `:534`, `:574`).
- **Por qué importa:** al abrir, `startApp` lanza `syncNow` (`src/main.js:137`). Con cientos o miles de filas, el bucle escribe en IndexedDB durante segundos. Si respondes una tarjeta en ese momento, esa escritura no recibe sello ni entra en la cola. Después pasan dos cosas: (a) si esa clave viene más abajo en el bucle, el pull escribe encima el valor remoto calculado **antes** de tu respuesta; (b) si no, tu valor se sube con el sello viejo, el disparador lo rechaza y el siguiente pull lo borra. Resultado: se pierde un repaso real, sin aviso.
- **Arreglo:** quitar la bandera global. Marcar solo las escrituras propias del pull, por ejemplo con `store.set(name, key, value, { origin: 'sync' })` y un gancho que ignore solo `origin === 'sync'`. Antes de escribir el ganador, volver a leer la clave y saltarla si cambió desde la foto `local` (comparar y escribir).
- **Cómo comprobarlo:** almacén que, al aplicar la primera fila del pull, hace una escritura de usuario en otra clave y en una clave que también viene del servidor. Después del pull, las dos tienen sello en `syncState.updatedAt` y el valor del usuario sigue en local.

### 4. 🟠 Importante — «Borrar copia del servidor» se deshace en la siguiente sincronización. **Arreglar antes de publicar.** (probado)

- **Dónde:** `src/sync/client.js:550-562` (solo `DELETE`, la sesión y `syncState` siguen iguales), `src/extras/account.js:108-119`. Texto `account.deleteConfirm`/`account.deleted` en `src/locales/es.d/account.json`.
- **Por qué importa:** después de borrar, cualquier `syncNow` vuelve a subirlo todo: el temporizador de 5 s, pasar la app a segundo plano (`src/main.js:186-188`) o volver la red (`:185`). Cualquier otro aparato con sesión también lo vuelve a subir. La pantalla dice «Datos del servidor borrados», pero en segundos vuelven a estar. Es una promesa de privacidad que no se cumple. Tampoco se puede borrar la cuenta (el correo sigue en `auth.users`).
- **Arreglo:** que «borrar copia» = borrar filas + `signOut()` en este aparato, y decirlo en la confirmación («se cerrará la sesión; tus otros aparatos la volverán a subir si siguen con sesión»). Para borrar de verdad la cuenta: una función RPC `delete_my_account()` `security definer` que borre `auth.users where id = auth.uid()` (las filas caen por `on delete cascade`, `deploy/supabase-schema.sql:18`).
- **Cómo comprobarlo:** prueba: `deleteRemoteData()` y luego `syncNow()` → servidor con 0 filas y `getSession()` = null.

### 5. 🟠 Importante — La vuelta de Google acepta cualquier `#access_token=` aunque no hayas pulsado Google (y el camino PKCE está muerto). **Arreglar antes de publicar.**

- **Dónde:** `src/sync/providers.js:57-78` (cualquier hash que no empiece por `/` con `access_token`), `src/main.js:174-179` (lo adopta sin más), `src/sync/client.js:256-274` (`adoptSession` guarda la sesión **antes** de validarla, y si `/auth/v1/user` falla la deja guardada). `exchangeOAuthCode` (`client.js:277-292`) lee `meta/oauthVerifier`, pero **nada lo escribe** (`grep -rn oauthVerifier src` solo da la lectura), y `signInWithOAuth` (`providers.js:37-42`) no envía `code_challenge`: la rama `?code=` nunca puede funcionar.
- **Por qué importa:** un enlace `https://<app>/#access_token=<token de la cuenta del atacante>&refresh_token=…` deja a la víctima dentro de la cuenta del atacante. Como el envío es de todo el estado (hallazgo 8), su progreso (con texto de tarjetas Anki) se sube a esa cuenta. Es el clásico «login CSRF». Además, el token se queda en la barra de direcciones mientras esperan `adoptSession` y su petición de red, y si algo falla se queda ahí para siempre (`replaceState` va después, `main.js:178`). Un `kind:'error'` (cancelaste en Google) se ignora sin mensaje.
- **Arreglo:** usar PKCE de verdad y quitar el flujo implícito. Al pulsar: generar `verifier`, guardarlo en `sessionStorage` junto al destino (`rememberOAuthReturn` ya existe), y añadir `code_challenge` + `code_challenge_method=s256` a `oauthAuthorizeUrl`. A la vuelta: aceptar `?code=` **solo** si hay `verifier` pendiente, limpiar la URL con `replaceState` **antes** de cualquier `await`, canjear y borrar el `verifier`. Borrar la rama `kind:'tokens'`. Mostrar un aviso cuando vuelva `error`.
- **Cómo comprobarlo:** prueba de arranque con `location.hash = '#access_token=x'` sin flujo pendiente → no hay sesión guardada. Con flujo pendiente y `?code=` → se canjea con `code_verifier`. En el navegador, la URL queda limpia aunque el canje falle.

### 6. 🟠 Importante — Registro sin confirmar el correo + Google: riesgo de que otro se quede con tu cuenta antes que tú. **Arreglar antes de publicar** (si la app es pública).

- **Dónde:** `src/sync/client.js:219-235` (cualquiera crea cuenta con cualquier correo, sin verificarlo; comentario en `:21-23`). Google está activado (`src/sync/providers.js:23`).
- **Por qué importa:** con «Confirm email» apagado, Supabase da por confirmado el correo de quien se registra. Alguien puede registrar `tu@gmail.com` con una contraseña suya. Si Supabase enlaza después tu inicio con Google a ese mismo usuario por coincidir el correo, el atacante, que conoce la contraseña, lee tus datos. Aunque no enlace, ya no puedes registrarte con tu correo y no hay recuperación de contraseña (`account.noRecovery`).
- **Arreglo:** elegir una de estas: (a) quitar correo+contraseña y dejar solo Google; (b) activar «Confirm email» con SMTP; (c) desactivar el enlace automático de identidades en Supabase. Documentar la decisión en `docs/SYNC.md`.
- **Cómo comprobarlo:** en un proyecto de prueba: registrar `X@gmail.com` con contraseña y luego entrar con Google como `X@gmail.com`. Debe salir otro usuario o un error, nunca el mismo `user.id`.

### 7. 🟠 Importante — El pull no pagina: Supabase devuelve como mucho 1000 filas. **Arreglar antes de publicar.**

- **Dónde:** `src/sync/client.js:396-398` (un solo `GET`, sin `order`, sin `Range`, sin `limit`/`offset`).
- **Por qué importa:** PostgREST en Supabase corta en `max_rows` (1000 por defecto). Con más de 1000 filas entre tarjetas, progreso y borrados (los borrados nunca se limpian, `client.js:172-176`), un aparato nuevo recibe 1000 al azar y nunca el resto. No falla: simplemente le faltan tarjetas, sin aviso. Las pruebas no lo ven porque el servidor falso devuelve todo (`tests/sync-convergence.test.mjs:67`).
- **Arreglo:** paginar con `order=store,key` y la cabecera `Range` (o `limit`/`offset`) hasta recibir menos de una página. Mejor aún: pull por diferencias con el cursor `rev` del hallazgo 2 (`rev=gt.<último>`). Limpiar borrados con más de N días.
- **Cómo comprobarlo:** servidor falso que corta a 1000 filas; con 2500 filas, un cliente nuevo termina con 2500.

### 8. 🟠 Importante — Cada sincronización sube y baja todo, y la cola no sirve para nada.

- **Dónde:** `push` envía el estado completo (`src/sync/client.js:316-388`, comentario `:15-16`). `pull` baja todo (`:391-464`). Cada escritura programa `syncNow` completo 5 s después (`:78-87`). También al pasar a segundo plano y al volver la red (`src/main.js:185-188`). `syncNow` no evita ejecuciones a la vez (arranque + temporizador + segundo plano + botón). La cola guarda el valor entero (`:525`), pero solo se usa su longitud (`:564`): el envío nunca la lee.
- **Por qué importa:** con 2000 tarjetas (~1 MB), cada tanda de repasos cuesta ~2 MB de datos móviles y otra vez cada vez que bloqueas el móvil. Además, cada fila subida es un `UPDATE` con disparador en Postgres. Con pocos usuarios activos se acaba el plan gratis de Supabase (5 GB de tráfico al mes). Y cada respuesta reescribe en IndexedDB todo `syncState` (mapa de sellos + cola con valores), como ya señalaba I1 para el caso sin sesión.
- **Arreglo:** que la cola sea el conjunto de claves sucias: `queue: Set<id>` sin valores. `push` sube solo esas claves (leyendo el valor actual) y `pull` baja solo lo nuevo desde el cursor (hallazgo 7). `syncNow` en vuelo único: si llega otra petición durante una ejecución, se marca «otra vez» y corre una sola vez al terminar.
- **Cómo comprobarlo:** prueba que cuenta filas enviadas: tras un primer `syncNow` y una sola escritura, el siguiente envío lleva 1 fila. Tres `syncNow` simultáneos hacen como mucho 2 GET.

### 9. 🟠 Importante — Versión nueva: `skipWaiting` y el borrado de la caché vieja mezclan código viejo y nuevo antes de pulsar «Recargar».

- **Dónde:** `sw.js:42` (`skipWaiting` en `install`), `sw.js:50-53` (borra la caché de la versión anterior y `clients.claim`), `src/pwa.js:58-64` (solo muestra el aviso). Los módulos tienen siempre la misma ruta, sin hash (`scripts/build.mjs:5`), y se cargan bajo demanda (`src/screens/extras.js:36`, `src/screens/learn.js:45`, `src/extras/anki.js:251…`).
- **Por qué importa:** la página abierta sigue con los módulos viejos ya cargados. Al abrir una pantalla que no habías visitado, `import()` trae el fichero **nuevo**, que importa `i18n.js`, `dom.js` y otros en su versión **vieja** ya cargada. Si cambió alguna exportación, la pantalla se rompe («does not provide an export named…») antes de que pulses «Recargar». El aviso (REVIEW-3 I1) evita perder trabajo, pero no esta mezcla.
- **Arreglo:** patrón estándar: no llamar a `skipWaiting` en `install`. En `pwa.js`, mostrar el aviso cuando haya `registration.waiting` (y en `updatefound`). Al pulsar «Recargar», `waiting.postMessage('SKIP_WAITING')`; el SW llama a `skipWaiting()` y la página recarga en `controllerchange`. La caché vieja se borra solo cuando ya no queda ninguna página vieja.
- **Cómo comprobarlo:** prueba del SW (como `tests/review2-critical.test.mjs:188`) en la que `install` no llama a `skipWaiting` y el mensaje sí. En el navegador: abrir la app, publicar otra versión con un cambio de exportación y abrir una pantalla no visitada: no falla y sale el aviso.

### 10. 🟠 Importante — Restaurar una copia con sesión abierta deja una restauración a medias.

- **Dónde:** `src/backup.js:104-161` (cada escritura pasa por el gancho y recibe sello `now()`). La regla «más repasos gana» de `src/sync/merge.js:61-66` va antes que la fecha.
- **Por qué importa:** restauras una copia de hace un mes. Ajustes y progreso se quedan como en la copia (sello nuevo, ganan), pero cada tarjeta del servidor tiene más repasos y gana en el siguiente pull. Quedan tarjetas de hoy con ajustes y logros de hace un mes, sin avisar. Tampoco puede «volver atrás» un aparato que reinicia una tarjeta.
- **Arreglo:** cuando haya sesión, la restauración en modo `replace` debe ser una decisión explícita. Opción mínima: avisar en `src/extras/backup.js` («con la cuenta abierta, el servidor conserva tus repasos más recientes; cierra sesión para restaurar solo este aparato»). Opción completa: un `epoch` por cuenta que la restauración incrementa y que `mergeSrs` compara antes que `reviews`.
- **Cómo comprobarlo:** prueba: cliente con sesión, el servidor tiene una tarjeta con `reviews: 9`, se importa una copia con `reviews: 2` y luego `syncNow`. El resultado es el documentado (aviso o epoch), no una mezcla en silencio.

### 11. 🟠 Importante (estructura) — `client.js` hace cuatro trabajos y la pantalla de entrada decide si la sesión vale.

- **Dónde:** `src/sync/client.js` (606 líneas): autenticación (`:180-311`), transporte con renovación (`:102-152`), estado y cola (`:56-100`, `:505-547`) y algoritmo de sincronización (`:313-475`). `src/screens/login.js:73-113` decodifica el JWT (`tokenExpiry`), renueva la sesión y **borra `SESSION_KEY` directamente** del almacén, saltándose al cliente. `src/sync/providers.js` mezcla análisis de URL, CSS y DOM.
- **Por qué importa:** la validez de la sesión tiene dos dueños. Si mañana `signOut` limpia más cosas (hallazgo 12), la sesión caducada en `login.js` no lo hará. Los hallazgos 2, 3, 5 y 8 tocan las cuatro partes a la vez, y en un solo fichero cuesta ver qué invariante protege cada rama.
- **Arreglo:** dividir en `src/auth/session.js` (iniciar/registrar/OAuth/salir/`liveSession`/`tokenExpiry`; único dueño de `SESSION_KEY`), `src/sync/transport.js` (`authedFetch` + renovación) y `src/sync/engine.js` (estado, cola, pull/push). `login.js` solo llama a `session.live()`. `providers.js` queda en datos y URL, y el botón pasa a `src/auth/provider-button.js`.
- **Cómo comprobarlo:** `grep -rn "SESSION_KEY" src` solo aparece en `src/auth/session.js`. Las pruebas actuales pasan sin cambiar lo que prueban.

### 12. 🟡 Menor — Cerrar sesión no limpia `syncState`: la siguiente cuenta en el mismo aparato recibe datos y borrados de la anterior.

- **Dónde:** `src/sync/client.js:294-311`.
- **Por qué importa:** si en un aparato compartido sale A y entra B, el primer `syncNow` sube a la cuenta de B todo el progreso local de A y sus borrados (`state.deleted`), que pueden borrar filas de B. Es una fuga de datos entre personas.
- **Arreglo:** `signOut` borra `syncState`. Al entrar con un aparato que ya tiene progreso, preguntar «¿Añadir el progreso de este aparato a esta cuenta?».
- **Cómo comprobarlo:** prueba: entra A, escribe, sale y entra B. El primer envío de B no lleva borrados de A, y la pregunta aparece.

### 13. 🟡 Menor — Errores de sesión mal clasificados o en silencio.

- **Dónde:** `src/sync/client.js:146-149` (si la renovación falla por **red**, devuelve `unauthorized`, no `offline`; la pantalla no marca «servidor caído», `src/extras/account.js:180-183`). Una sesión revocada a mitad de uso no se borra ni se avisa: «Sincronizar» falla hasta el siguiente arranque tras caducar. Dos peticiones con 401 renuevan a la vez con el mismo `refresh_token` (`:108-130`). En `pull`, un JSON roto se informa como `offline` (`:401`) y las filas remotas se aplican sin validar su forma (`:409-418`).
- **Arreglo:** propagar `refreshed.reason`. Si es `rejected`, borrar la sesión y avisar «tu sesión terminó». Renovar en vuelo único (una promesa compartida). Validar fila (`value` objeto en `srs`, etc.) y descartar las malas con un contador.
- **Cómo comprobarlo:** pruebas con renovación que lanza `TypeError` (→ `offline`) y que devuelve 400 (→ sin sesión y aviso).

### 14. 🟡 Menor — `navigator.storage.persist()` en cada arranque.

- **Dónde:** `src/backup.js:224-239`, `src/main.js:161`.
- **Por qué importa:** en Firefox, `persist()` abre un aviso de permiso. Si lo cierras sin elegir, vuelve en cada arranque. Además escribe `meta` en cada inicio.
- **Arreglo:** pedirlo una vez (marcar `persistAsked`) o tras un gesto (al guardar la primera copia), y al arrancar solo `persisted()`.
- **Cómo comprobarlo:** prueba con `nav.storage.persist` espía: dos arranques = una llamada.

### 15. 🟡 Menor — Esquema SQL: sin límites ni `search_path`.

- **Dónde:** `deploy/supabase-schema.sql:17-25`, `:43-46`.
- **Por qué importa:** `store` acepta cualquier texto y `value` cualquier tamaño (un fallo del cliente puede llenar la cuota). La función no fija `search_path` (aviso del linter de Supabase `function_search_path_mutable`). RLS está bien: una política `for all` con `using` y `with check` sobre `auth.uid()`, y `user_id` por defecto.
- **Arreglo:** `check (store in ('srs','progress','gamification','settings'))`, `check (pg_column_size(value) < 65536)`, `set search_path = ''` en la función.
- **Cómo comprobarlo:** en el editor SQL, un insert con `store='x'` falla; el linter de Supabase no da avisos para la tabla.

### 16. 🟡 Menor — CSP demasiado abierta para `connect-src`.

- **Dónde:** `index.html:10` (`connect-src 'self' https:`).
- **Por qué importa:** si alguna vez se cuela HTML ajeno, el script podría enviar el token de `meta` a cualquier web https. La CSP es la última barrera.
- **Arreglo:** `connect-src 'self' https://hlnobuhxrcwbuunguokw.supabase.co` más los orígenes de audio o diccionario que se usen de verdad (generarlo en `scripts/build.mjs` desde `config.js`).
- **Cómo comprobarlo:** en DevTools, un `fetch('https://example.com')` lo bloquea la CSP y la sincronización sigue funcionando.

### 17. 🟡 Menor — Accesibilidad y respuesta del formulario.

- **Dónde:** `src/auth/password-form.js:105` (el botón de enviar no se desactiva ni dice «Entrando…»: doble pulsación = dos registros), `:201-208` (`role="alert"` + `aria-live="assertive"` + foco: el lector lo lee dos veces). `src/extras/account.js:133`, `:137-147` (cuando llega la respuesta del `ping`, se repinta todo y el foco salta al contenedor: se pierde la posición del teclado o lector).
- **Arreglo:** `aria-busy` y `disabled` durante el envío. Solo `role="alert"`. Actualizar solo el aviso de servidor caído en lugar de `paint()` completo.
- **Cómo comprobarlo:** prueba con DOM falso: dos `submit` seguidos = una llamada a `onSubmit`. El `ping` no cambia `document.activeElement`.

### 18. 🟡 Menor — Privacidad: texto y datos de sesión.

- **Dónde:** `account.privacy` en `src/locales/es.d/account.json` dice «Sin terceros», pero Supabase (servidor) y Google (inicio) lo son. La sesión guarda el `user` completo de Google (nombre, foto, identidades) en `meta` (`src/sync/client.js:228-233`, `:258-266`), aunque solo se muestra el correo.
- **Arreglo:** «Sin analíticas ni anuncios. El servidor es Supabase; si entras con Google, Google sabe que usas la app». Guardar solo `{ id, email }`.
- **Cómo comprobarlo:** tras entrar con Google, `meta/syncSession.user` solo tiene `id` y `email`.

### 19. 🟡 Menor — `ensureStyles` copiado en cada módulo.

- **Dónde:** `src/sync/providers.js:129`, `src/screens/login.js:50`, `src/extras/account.js:45` (otra firma, sin protección para `doc.head`), `src/auth/password-form.js:63`; en total 40 copias en `src/`.
- **Arreglo:** un `ensureStyle(id, css)` en `src/dom.js` y borrar las copias (o mover el CSS a `styles.css`).
- **Cómo comprobarlo:** `grep -rn "function ensureStyles" src` = 0.

---

## Pruebas

- Las pruebas de sincronización (`sync-client`, `sync-convergence`, `sync-merge`, `sync-offline-i1`, `login-gate`, `backup`) prueban **comportamiento** con un servidor y un almacén falsos. Bien.
- Las del SW (`tests/review2-critical.test.mjs:188-290`, `tests/final-minors-b.test.mjs:74`) leen `sw.js` como texto, pero lo **ejecutan** con `caches` y `fetch` falsos: es aceptable. `login-gate` y `sync-offline-i1` leen ficheros solo para cargar textos de idioma.
- Faltan pruebas: fusión de `gamification` (1), reloj atrasado (2), escritura durante el pull (3), borrado que no vuelve (4), vuelta OAuth sin flujo pendiente (5), corte a 1000 filas en el servidor falso (7), número de filas por envío (8), restauración con sesión (10).

## Lo que está bien

- Sin `service_role` ni secretos en el repo; `config.js` solo lleva la clave publicable. No hay correos ni mazos personales en el repo (búsqueda de JWT, `sb_secret_` y correos: nada).
- `syncSession`, `syncState` y la clave antigua de OpenRouter no salen ni en la copia ni en la sincronización (`src/secrets.js:7-10`, `client.js:161`, `:411`, `backup.js:38`).
- Sin red o sin sesión, ninguna función lanza errores y la app abre (puerta con «sin cuenta», sesión conservada si no hay red, `login.js:110`).
- La cadena `mutate` serializa el estado y el envío va fuera de ella (REVIEW-3 I12): correcto.
- RLS bien planteada y probada contra el servidor real (`[]` sin sesión).

## Orden recomendado

1. Hallazgos 5 y 6 (seguridad de la cuenta).
2. Hallazgos 2, 7 y 8 juntos: reloj del servidor + cursor + cola de claves sucias. Es un solo cambio de modelo y borra ramas.
3. Hallazgos 1 y 3 (pérdida de datos al fusionar).
4. Hallazgo 4 y luego 9, 10 y 11.
