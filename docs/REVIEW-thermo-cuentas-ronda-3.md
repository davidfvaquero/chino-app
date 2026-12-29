# Revisión thermo-nuclear: Cuentas y sincronización — ronda 3 de 4

Revisor: opus (solo lectura). Commits revisados: `efe6a21`, `0d2557e`,
`1da7924`, `d8353c6`, `ee62f05`, `dbcb499` y `be6cfa4` (tarjeta t_7f1f3b25)
sobre `758f1da`. Fecha: 29-dic-2026. Alcance: el de
`docs/REVIEW-thermo-cuentas.md` (`src/sync/*`, `src/auth/*`, `login.js`,
`account.js`, `main.js`, `pwa.js`, `sw.js`, copia, esquema SQL).

VEREDICTO: NO APROBADO

## Resumen para David (10 líneas)

1. Los tres fallos de datos de la ronda 2 están bien arreglados y probados: dos aparatos que sincronizan a la vez ya no se pisan (90 puntos y 6 repasos en los dos y en el servidor).
2. Dos pestañas abiertas ya no pierden cambios, y tras «Borrar copia del servidor» el otro aparato vuelve a subirlo todo, como dice el texto.
3. Comprobé que la regla nueva («si lo mío no coincide con el servidor, lo subo») no deja a los aparatos subiendo lo mismo sin parar: 0 filas tras converger.
4. Lo que sigue mal es de seguridad: el formulario de contraseña ya no se ve, pero **el servidor sigue aceptando registros con contraseña**.
5. Lo miré en tu proyecto de Supabase (solo leer los ajustes públicos): el correo está activo, el registro está abierto y el correo se da por confirmado.
6. Así que alguien puede registrar tu correo sin usar la app (con una sola petición) y quedarse con tu entrada de Google. El arreglo que propuse en la ronda 2 se quedaba corto: es culpa mía.
7. Arreglo: apagar el proveedor «Email» en Supabase (un interruptor) y corregir el paso 4 de `SYNC.md`, que todavía dice que lo dejes encendido.
8. Fallo nuevo pequeño: el historial del examen de nivel de dos aparatos se recorta y se pierden resultados (probado: 1 + 1 = 1). Se arregla borrando una línea.
9. Las 1703 pruebas pasan (1702 + 1 omitida), el build sale bien y no hay mazos ni claves en el repo.
10. Arreglar antes de publicar: N4 (en Supabase y en `SYNC.md`) y N5. Lo demás son detalles menores.

## Comprobaciones

- `npm test`: 1703 pruebas, 1702 pasan, 1 omitida («sin configurar»), 0 fallan.
- Build: `OUT_DIR=<scratch> node scripts/build.mjs` → 3128 ficheros, `sw version 952a8066af46`. El `sw.js` construido solo llama a `skipWaiting` dentro del mensaje `SKIP_WAITING`.
- Privacidad: `git log -p 758f1da..HEAD` sin JWT, `sb_secret_`, `service_role` (solo el aviso de `SYNC.md`), `sk-or-` ni ficheros de mazo (`.apkg`, `.colpkg`, `.anki2`). En los ficheros de este alcance no se añade texto chino. Correos: solo el de autor y ejemplos (`me@example.com`, `tu@gmail.com`). La única «contraseña» es la de una prueba (`supersecret9`). `git grep` sin secretos fuera de `docs/`. La clave de `src/sync/config.js` es la `sb_publishable_`, que es pública a propósito. Todos los commits son de `davidfvaquero`, sin `Co-authored-by`.
- Ajustes públicos de Auth del proyecto real (`GET /auth/v1/settings`, solo lectura, no se creó nada): `external.email: true`, `external.google: true`, `disable_signup: false`, `mailer_autoconfirm: true`.
- Sondas: script fuera del repo (`scratch/probe-cuentas3/probe.mjs`) con `createSync`, `createStorage(memoryDriver())`, un servidor falso con el mismo disparador «gana el más nuevo» y, en Q1, el orden de claves de `jsonb`. Web Locks falso compartido entre «pestañas». Solo datos inventados:

```
P1  servidor tras el envío de A (esperado 90): 90
P1  tras 3 rondas A/B/servidor (90 90 90): 90 90 90
P1b repasos A/B/servidor (6 6 6): 6 6 6
P2  locks=false pendientes (2): 1; servidor x/y (2 2): 2 2; pendientes tras sync (0): 0
P2  locks=true  pendientes (2): 2; servidor x/y (2 2): 2 2; pendientes tras sync (0): 0
P3  filas tras B (3): 3 ; aparato nuevo C (3): 3
Q1  filas subidas en 3 rondas tras converger (0): 0 ; puntos A/B/servidor: 40 40 40 ; historial A/B: 1 1
Q2  pendientes tras borrar algo nunca subido (0): 1 ; cola: ["settings/tmp"]
Q3  sellos de la cuenta anterior tras cerrar sesión durante un pull (0): 2 ; sesión: null
Q4  tarjeta borrada en A llega a B: sí (servidor deleted: true)
Q5  mergeProgressList([a1],[b1]) (2): 1 ; ([a1,a2],[a1,b1]) (3): [3,2]  ← se pierde a1
```

P2 sin cerrojo ya converge en el servidor (lo repara la regla de N1/N3), aunque la cola pierda la entrada. Con cerrojo no se pierde nada.

## Estado de los hallazgos anteriores

### Ronda 2 (nuevos y menores)

| # | Hallazgo | Estado | Comprobación |
|---|---|---|---|
| N1 | La ronda 2 del envío pisaba al otro aparato sin fusionar | **Cerrado** | Sin bucle `round` ni re-sellado: una fila rechazada se queda en la cola (`client.js:239-277`) y `syncNow` repite pull+envío como mucho 3 veces (`:432-453`). El paso 3 del pull encola toda clave cuyo ganador ≠ fila del servidor (`:391-393`). `canonical` evita reenvíos por el orden de `jsonb` (`dbcb499`). Sondas P1, P1b y Q1. |
| N2 | Dos pestañas perdían entradas de la cola | **Cerrado** | `mutate` = `navigator.locks.request('chino-sync-state', …)` con la cadena por pestaña de respaldo (`client.js:119-121`). Ninguna `fn` de `mutate` escribe en almacenes sincronizados, así que el cerrojo no puede anidarse. Sonda P2 con cerrojo. |
| N3 | El servidor no se reparaba tras «Borrar copia» | **Cerrado** | Tras el pull se encola toda clave con sello que no está en el servidor (`client.js:396-407`). El texto `account.deleteConfirm` ahora dice la verdad. Sonda P3. Ver M6 por un efecto lateral menor. |
| N4 | La decisión del hallazgo 6 se apoyaba en un ajuste inexistente | **Cerrado en la app, abierto en el servidor** | `password: enabled:false` y la pantalla no dibuja el formulario (`providers.js:26`, `login.js:120`, `account.js:128`). Pero el registro con contraseña está abierto en Supabase y `SYNC.md:107-112` pide dejarlo así. Ver N4 abajo. |
| M1 | `signOut` vaciaba el motor fuera de la cadena | **Cerrado a medias** | `sync.signOut` vacía el estado dentro de `mutate` y `session.js` ya no conoce `syncState`. Un **pull** en curso vuelve a guardar sellos después (Q3): ver M7. |
| M2 | Nombres duplicados | **Abierto** (declarado) | `client.js:585-592` sigue renombrando `adopt`/`exchangeCode`/`refresh`. |
| M3 | «Recargar» recarga todas las pestañas | **Abierto** (declarado) | `pwa.js` sin cambios. |
| M4 | Google sin `crypto.subtle` falla en silencio | **Abierto** (declarado) | Sin cambios. Con la contraseña apagada, por `http://` en la red local **no hay ninguna forma de entrar** y el botón no avisa. Sube algo de prioridad. |
| M5 | Hueco de una lectura en el pull | **Abierto** (declarado) | `client.js:352-360`. |

### Ronda 1

| # | Hallazgo | Estado |
|---|---|---|
| 1 | Puntos y listas de `progress` como un bloque | **Cerrado para puntos** (también a la vez, N1). **Las listas pierden entradas**: ver N5. |
| 2 | Reloj atrasado | **Cerrado el síntoma**. El modelo `rev` del servidor queda como límite declarado. |
| 3 | Escrituras durante el pull | **Cerrado** (queda M5). |
| 4 | «Borrar copia» se deshace | **Cerrado**, y el texto ya es cierto (N3). |
| 5 | `#access_token` en la vuelta de Google | **Cerrado**. |
| 6 | Registro sin confirmar el correo + Google | **Abierto en el servidor** (N4). |
| 7 | El pull no pagina | **Cerrado** (los tombstones siguen sin limpiarse, declarado). |
| 8 | Sube y baja todo | **A medias**: el envío es por diferencias, el pull sigue bajándolo todo (declarado). |
| 9 | `skipWaiting` | **Cerrado** (queda M3). |
| 10 | Restaurar con sesión | **Cerrado con el aviso** (sin `epoch`, declarado). |
| 11 | Reparto de `client.js` | **A medias**: falta `provider-button.js` (declarado). `client.js` 608 líneas. |
| 12 | `syncState` al cerrar sesión | **A medias**: vaciado en la cadena, falta la pregunta al entrar (y M7). |
| 13 | Errores de sesión | **A medias** (declarado). |
| 14-17, 19 | `persist()`, SQL, CSP, accesibilidad, `ensureStyles` | **Abiertos** (declarados). |
| 18 | Privacidad (`user` entero) | **A medias**: el registro con contraseña ya no se dibuja, pero `session.js` lo sigue guardando entero si se vuelve a encender. |

---

## Hallazgos

### N4 (sigue abierto). 🟠 Importante — Ocultar el formulario no apaga el registro con contraseña. **Arreglar antes de publicar.** (comprobado en el proyecto real)

- **Dónde:** el ajuste del proyecto Supabase y `docs/SYNC.md:107-112` (paso 4: «make sure **Email** is enabled, **Confirm email** is **disabled** … **Allow new users to sign up** is enabled»).
- **Por qué importa:** el ataque no pasa por la pantalla. La clave `sb_publishable_` va dentro de la app (es pública a propósito), así que basta con una petición `POST /auth/v1/signup` con el correo de otra persona y cualquier contraseña. `GET /auth/v1/settings` del proyecto real da `email: true`, `disable_signup: false` y `mailer_autoconfirm: true`: el correo sale ya confirmado, y luego Supabase enlaza la entrada con Google de la víctima a esa cuenta. Quitar el formulario (`efe6a21`) solo quita el camino cómodo. En la ronda 2 propuse justo ese cambio de una línea como arreglo: me equivoqué, se quedaba corto.
- **Arreglo:** en Supabase → Authentication → Sign In / Providers → **Email → desactivado**. Así `/signup` y `grant_type=password` dejan de funcionar en el servidor y Google sigue igual. No hay que tocar «Allow new users to sign up», porque eso también bloquearía a los usuarios nuevos de Google. Reescribir el paso 4 de `SYNC.md`: Email **apagado** mientras no haya SMTP. Cuando haya SMTP: Email encendido + Confirm email encendido + `password: enabled:true`, en ese orden. El código no cambia.
- **Cómo comprobarlo:** `GET /auth/v1/settings` devuelve `"email": false`, y `SYNC.md` no pide encender lo que la app considera inseguro.

### N5. 🟠 Importante — La fusión de listas de `progress` recorta y pierde resultados del examen de nivel. **Arreglar antes de publicar** (una línea). (probado)

- **Dónde:** `src/sync/merge.js:159`, `return list.slice(-Math.max(local.length, remote.length))`. Entró en `cb1f3a8` (ronda 2), y ni la ronda 2 ni ninguna prueba lo vieron (no hay prueba de `mergeProgressList`).
- **Por qué importa:** el comentario dice que «la app recorta estas listas», pero no lo hace: `appendHistory` y `normalizeHistory` (`src/learn/placement*.js`) no tienen límite. El recorte se hace contra un tope que no existe. Si cada aparato hace un examen antes de sincronizar, la unión de 1 + 1 se queda en 1. Con `[a1,a2]` contra `[a1,b1]` se pierde `a1` (Q5). Cada vez que los dos añaden a la vez se borran los resultados más antiguos. Justo lo que el hallazgo 1 quería evitar («keeping only the last writer's list dropped lessons studied elsewhere»).
- **Arreglo (borra código):** devolver la lista unida y ordenada, sin `slice`. Si algún día hace falta un tope, que sea una constante en `placement.js`, el dueño de la lista, y no una suposición en la fusión.
- **Cómo comprobarlo:** prueba en `sync-merge.test.mjs`: `mergeProgressList([a1],[b1])` tiene 2 entradas y `([a1,a2],[a1,b1])` tiene 3, en orden de fecha. Una de convergencia: A y B hacen un examen cada uno y, tras sincronizar, los dos y el servidor tienen los 2.

## Menores nuevos

- **M6. Borrar algo que el servidor no tiene deja una entrada colgada en la cola para siempre.** `client.js:411-414` quita el tombstone cuando el servidor no tiene la fila, pero no saca el id de `state.queue`. El envío lo salta para siempre (`:208-210`) y Cuenta muestra «1 cambio(s) esperando sincronizarse» sin fin (Q2: crear y borrar un ajuste antes de los 5 s del envío). Arreglo: en ese mismo bucle, quitar también el id de la cola.
- **M7. Un pull en curso vuelve a sellar después de cerrar sesión.** El paso 3 del pull (`client.js:366-417`) se ejecuta después del `mutate(reset)` de `signOut` y guarda los sellos de la cuenta anterior (Q3: 2 sellos). Ahora N3 lo arregla solo en la siguiente cuenta (encola lo que el servidor nuevo no tiene), así que no se pierden datos. Pero M1 solo está cerrado para el envío. Arreglo mínimo: que el paso 3 no haga nada si ya no hay sesión, o un contador de «generación» que suba con `signOut` y que miren los pasos 3 del envío y del pull.
- **M8. `refusedLastPush` es una bandera de módulo para que `push` le pase un dato a `syncNow`** (`client.js:172`, `:186`, `:279`, `:452`). Mejor que `push()` devuelva `{ ok, pushed, refused }` y que `syncNow` lea `pushed.refused`: un estado menos y `push()` sigue sirviendo llamado sola.
- **M9. Hay dos formas de comparar valores.** `canonical` (sin depender del orden de claves) vive en `client.js:56`, pero la fusión, que es la dueña de comparar valores, sigue con `JSON.stringify` para desempatar (`merge.js:47`) y para quitar duplicados de las listas (`merge.js:156`). Con `jsonb`, dos aparatos pueden desempatar distinto la misma pareja en el mismo milisegundo, y dos copias iguales de una entrada con claves en otro orden no se tratan como duplicadas. Hoy no falla (las entradas del historial ya salen en el orden de `jsonb`). Arreglo: mover `canonical` a `merge.js`, exportarlo y usarlo en los tres sitios.
- **M10. El commit `1da7924` (N3) lleva borrados de otra tarjeta.** Incluye la eliminación de `hanzi-dia-logic.js`, `hanzi-dia-practice.js`, `hanzi-dia.css.js` y sus pruebas, que son de «Hanzi del día» (hallazgo 6 de pantallas), y en ese commit `src/learn/hanzi-write-board.js:23-24` todavía los importa: el árbol de ese commit no arranca (no se puede usar `git bisect` sobre él). HEAD está bien (`935698b` añade lo que falta). No se puede arreglar sin reescribir la historia, y eso está prohibido. Para la próxima vez: con varios trabajadores en el mismo índice, `git add <rutas>` no basta si otro ya dejó cambios preparados. Hay que usar `git commit --only -- <rutas>` o mirar `git diff --cached --stat` antes de cada commit.

## Lo que está bien

- N1 se arregló **borrando** código, como se pidió: fuera la segunda ronda y el re-sellado, y una sola regla en el pull («si el ganador no es lo que tiene el servidor, se encola») cubre la unión, «más repasos» y el reloj atrasado.
- Se previó el efecto lateral de esa regla con `jsonb` (`dbcb499`) y está probado. Mi sonda Q1, con el orden real de `jsonb`, confirma que tras converger no se sube nada.
- El cerrojo entre pestañas es el patrón estándar, con respaldo, y no se puede anidar.
- La sesión ya no conoce `syncState`: un solo dueño.
- `client.js` 608, `merge.js` 231, `session.js` 250: ninguno se acerca a 1000 líneas.
- `PENDIENTES-thermo.md` declara cada cosa que no se tocó, con su motivo.

## Orden recomendado para la ronda 4

1. N4: apagar **Email** en Supabase (paso de operador, lo hace David) y reescribir el paso 4 y «Limitaciones» de `SYNC.md`.
2. N5: quitar el `slice` de `mergeProgressList` y añadir sus pruebas.
3. M6 y M7 (dos o tres líneas cada uno), M8 y M9 si caben.
4. M4 si la app se va a usar por `http://` en la red local: sin contraseña, Google es la única entrada.
