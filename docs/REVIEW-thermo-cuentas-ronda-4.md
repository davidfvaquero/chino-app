# Revisión thermo-nuclear: Cuentas y sincronización — ronda 4 de 4

Revisor: opus (solo lectura). Commits revisados: `95a8d9c`, `e2792c4`,
`6a9c7c3`, `f20ebd3`, `7a72a64`, `a7089dc` y `4e848ee` (tarjeta t_d9366397)
sobre `b4f6936`. Fecha: 29-dic-2026. Alcance: el de
`docs/REVIEW-thermo-cuentas.md` (`src/sync/*`, `src/auth/*`, `login.js`,
`account.js`, `main.js`, `pwa.js`, `sw.js`, copia, esquema SQL).

VEREDICTO: APROBADO CON RESERVAS

## Resumen para David (10 líneas)

1. El código de cuentas y sincronización queda aprobado: ya no queda abierto ningún fallo importante del código.
2. N5 está arreglado y probado: si haces un examen de nivel en cada aparato, los dos y el servidor se quedan con los 2 resultados, y no se vuelve a subir nada.
3. También quedan bien la cola que se quedaba colgada (M6), la bandera de módulo (M8) y la forma única de comparar valores (M9).
4. **La reserva es tuya y es de seguridad:** hoy tu Supabase sigue con el correo encendido (`"email":true`). Lo miré solo leyendo los ajustes públicos.
5. Mientras siga así, cualquiera puede registrar tu correo con una sola petición, sin pasar por la app, y quedarse con tu entrada de Google.
6. Arreglo: Supabase → Authentication → Sign In / Providers → **Email → apagado**. Es un interruptor. `SYNC.md` (paso 4) ya lo explica bien y trae la orden para comprobarlo.
7. **No publiques la app hasta haber apagado ese interruptor.**
8. M7 está arreglado a medias: si cierras sesión justo mientras se sincroniza, todavía puede quedar 1 marca de la cuenta anterior. No se pierden datos. El arreglo es cambiar dos líneas de orden y lo probé fuera del repo.
9. Encontré otros dos detalles menores (abajo, M11 y M12). Ninguno pierde datos con el uso normal.
10. Las 1715 pruebas pasan (1714 + 1 omitida), el build sale bien y no hay mazos ni claves en el repo.

## Comprobaciones

- `npm test` sobre una copia limpia de HEAD (`git archive 9da03c8`, fuera del
  repo): 1715 pruebas, 1714 pasan, 1 omitida («sin configurar»), 0 fallan. En el
  árbol de trabajo compartido falló una vez `tone-trainer-ui.test.mjs:429`. Era
  por cambios sin commit de otra tarjeta (`tone-trainer.js`,
  `tests/helpers/fake-dom.mjs`), que entraron en `9da03c8` unos segundos
  después. Está fuera de este alcance y aislado pasa 5 de 5.
- Build: `OUT_DIR=<scratch> node scripts/build.mjs` → 3128 ficheros,
  `sw version 31c74bbe33b5`. El `sw.js` construido solo llama a `skipWaiting`
  dentro del mensaje `SKIP_WAITING` (línea 599).
- Privacidad: `git log -p b4f6936..HEAD` sin JWT, `sb_secret_`, `sk-or-` ni
  ficheros de mazo (`.apkg`, `.colpkg`, `.anki2`). `service_role` solo aparece
  en el aviso de `SYNC.md`. En las líneas añadidas de `src/sync`, `src/auth`,
  `SYNC.md` y las pruebas de sync no hay texto chino. `git grep` sin secretos
  fuera de `docs/`, y en `git ls-files` no hay ficheros de mazo. El `curl` del
  paso 4 usa `$PUBLISHABLE_KEY`, no la clave real. `src/sync/config.js` sigue sin
  cambios (`sb_publishable_`, pública a propósito). Todos los commits son de
  `davidfvaquero <davidfvaquero@users.noreply.github.com>` y ninguno lleva
  `Co-authored-by`.
- Ajustes públicos de Auth del proyecto real (`GET /auth/v1/settings`, solo
  lectura, no se creó nada): `email: true`, `google: true`,
  `disable_signup: false`, `mailer_autoconfirm: true`. **Sin cambios desde la
  ronda 3.**
- Sondas: un script fuera del repo (`scratch/probe-cuentas4/probe.mjs` y
  `tomb.mjs`) con `createSync`, `createStorage(memoryDriver())` y un servidor
  falso con el disparador «gana el más nuevo». Ese servidor guarda los objetos
  con las claves en otro orden, como `jsonb`. Solo datos inventados:

```
R1  cerrar sesión durante un pull, con el /logout aún en vuelo: sellos (0): 1   ← M7 a medias
R1b lo mismo con el /logout ya terminado (el caso de la prueba M7): sellos (0): 0
R1' R1 con signOut reordenado (copia en scratch, ver M7): sellos (0): 0 ; pruebas sync/auth/account de la copia: 76 pasan + 1 omitida, 0 fallan
Q2  crear y borrar antes del envío: pendientes (0): 0 ; tombstones: []           ← M6 cerrado
Q2b borrar algo que el servidor sí tiene: llega a B (sí), servidor deleted: true; pendientes en A tras esa sync: 1, tras la siguiente: 0  ← M12
Q5  mergeProgressList([a1],[b1]) (2): 2 ; ([a1,a2],[a1,b1]) (3): 3                ← N5 cerrado
Q5b misma entrada con las claves en otro orden (1): 1                            ← M9 cerrado
P5  un examen en A y otro en B: historial A/B/servidor (2 2 2): 2 2 2 ; filas subidas tras converger (0): 0
P6  dos entradas con la MISMA fecha en A y en B: filas subidas en 3 rondas tras converger (0): 6 ; A=[a,b] B=[b,a]  ← M11
```

## Estado de los hallazgos anteriores

### Ronda 3 (importantes y menores)

| # | Hallazgo | Estado | Comprobación |
|---|---|---|---|
| N4 | El registro con contraseña sigue abierto en el servidor | **Cerrado en la app y en los docs, abierto en el servidor** (reserva, paso de David) | El paso 4 de `SYNC.md:109-124` pide apagar Email, explica por qué y da el `curl` que debe dar `"email":false`. «Limitaciones» (`:65-86`) ya no describe el ajuste al revés y da el orden correcto para volver a encenderlo (SMTP → Confirm email → Email → `password: enabled:true`). `PENDIENTES-thermo.md` lo anota con fecha. El proyecto real sigue en `email: true`. |
| N5 | La fusión de listas recortaba resultados | **Cerrado** | Fuera el `slice` (`merge.js:172-178`), y el comentario dice dónde iría un tope futuro (en el dueño de la lista). Tiene pruebas de la función y de convergencia. Sondas Q5 y P5. |
| M6 | La cola se quedaba colgada tras borrar algo que el servidor no tiene | **Cerrado** | `client.js:405-410` quita a la vez el tombstone y el id de la cola. Los borrados de claves secretas siguen en la cola. Sonda Q2. Q2b confirma que un borrado de algo que el servidor sí tiene sigue llegando al otro aparato. |
| M7 | Un pull en curso volvía a sellar tras cerrar sesión | **A medias** | `client.js:357` mira la sesión dentro del cerrojo. Pero `sync.signOut` vacía el estado **antes** de `session.signOut()`, y la sesión sigue guardada mientras dura el `POST /logout`. Ver M7 abajo (sonda R1). |
| M8 | `refusedLastPush`, una bandera de módulo | **Cerrado** | `push()` devuelve `{ ok, pushed, refused }` (`:269`) y `syncNow` lee `pushed.refused` (`:448`). Hay un estado menos. |
| M9 | Dos formas de comparar valores | **Cerrado** | Hay un solo `canonical`, exportado desde `merge.js:49`, y se usa en el desempate (`:64`), en quitar duplicados (`:175`) y en `client.js`. Sonda Q5b. |
| M10 | `1da7924` lleva borrados de otra tarjeta | **Abierto, no se puede arreglar** (declarado) | Arreglarlo pide reescribir la historia. La lección quedó anotada en `PENDIENTES-thermo.md`. Esta ronda: cada commit toca solo sus rutas (`git show --stat` de los 7). |
| M2-M5 | Nombres duplicados, «Recargar» en todas las pestañas, Google sin `crypto.subtle`, hueco de lectura en el pull | **Abiertos** (declarados) | Sin cambios. Lo de M4 sigue en pie: por `http://` en la red local no hay forma de entrar. |

### Rondas 1 y 2

| # | Hallazgo | Estado |
|---|---|---|
| R2 N1, N2, N3 | Envío que pisaba, dos pestañas, servidor sin reparar | **Cerrados** (siguen cerrados: P5 sin bucles, suite verde). |
| R2 M1 | `signOut` fuera de la cadena | **Cerrado para el envío. Para el pull, como M7.** |
| 1 | Puntos y listas como un bloque | **Cerrado** (puntos en la ronda 2, listas con N5). |
| 2 | Reloj atrasado | **Cerrado el síntoma**. El modelo `rev` del servidor queda como límite declarado. |
| 3, 4, 5, 7, 9 | Escrituras durante el pull, «Borrar copia», `#access_token`, paginación, `skipWaiting` | **Cerrados** (quedan M3 y M5, declarados). |
| 6 | Registro sin confirmar el correo + Google | **Abierto en el servidor** (N4, reserva). |
| 8 | Sube y baja todo | **A medias**: el envío es por diferencias y el pull lo baja todo (declarado). |
| 10 | Restaurar con sesión | **Cerrado con el aviso** (sin `epoch`, declarado). |
| 11 | Reparto de `client.js` | **A medias** (declarado). `client.js` 604 líneas, `merge.js` 249: lejos de 1000. |
| 12, 13 | `syncState` al cerrar sesión, errores de sesión | **A medias** (declarados; ver M7). |
| 14-17, 19 | `persist()`, SQL, CSP, accesibilidad, `ensureStyles` | **Abiertos** (declarados). |
| 18 | `user` entero en la sesión | **A medias** (declarado). |

---

## Hallazgos

### N4 (reserva). 🟠 Importante, del operador — Apagar **Email** en Supabase antes de publicar.

En el repo ya no hay nada más que hacer: el código no dibuja el formulario y
`SYNC.md` dice lo correcto. Pero el servidor real sigue aceptando
`POST /auth/v1/signup` (`email: true`, `mailer_autoconfirm: true`). Por eso el
veredicto es «con reservas» y no «aprobado»: la app no es segura para publicar
hasta que se cumpla `curl …/auth/v1/settings | grep '"email"'` → `"email":false`.
Es un interruptor del panel. No hace falta ninguna clave de administrador en el
repo ni en ninguna tarjeta.

## Menores (nuevos o reabiertos)

- **M7 (a medias). Hay que cerrar sesión antes de vaciar el estado, no al revés.**
  `sync.signOut` (`client.js:531-536`) hace `mutate(reset)` y después
  `session.signOut()`, que espera al `POST /auth/v1/logout` antes de borrar la
  sesión. Si el paso 3 de un pull llega en ese hueco, ve la sesión, pasa la
  comprobación nueva de `:357` y guarda los sellos de la cuenta anterior
  (sonda R1: 1 sello). La prueba de M7 no lo ve porque espera a que termine
  `signOut` dentro del GET. No se pierden datos: N3 encola en la cuenta
  siguiente lo que su servidor no tiene. **Arreglo, sin código nuevo:**
  `const out = await session.signOut(); await mutate(reset); return out;`. Así
  cualquier paso 3 que llegue antes del vaciado queda borrado por él, y el que
  llega después ya no ve sesión. En el paso 3 del envío, `updatedAt` está vacío y
  `state.updatedAt[id] !== original.at`, así que no escribe nada. Lo probé en una
  copia en scratch: R1 da 0 sellos y 76 pruebas de sync/auth/account pasan (+1
  omitida). Añadir a la prueba M7 una variante con el `/logout` bloqueado.
- **M11. Dos entradas con la misma fecha hacen que los aparatos se reenvíen la
  lista sin fin.** `mergeProgressList` ordena solo por `date`/`day`, y
  `[...local, ...remote]` cambia de orden según el aparato. Si hay empate, A se
  queda con `[a,b]` y B con `[b,a]`. Como el ganador no coincide con la fila del
  servidor, cada sync encola y sube la lista otra vez: 6 filas en 3 rondas, para
  siempre (P6). El comentario «every device keeps the same list» no se cumple en
  ese caso. Hoy solo `placement:history` es una lista, y sus fechas son ISO con
  milisegundos (`normalizeHistory`), así que un empate real es casi imposible. No
  es una regresión: el orden ya era así antes de N5. **Arreglo de una línea:**
  desempatar con lo que ya existe,
  `when(x).localeCompare(when(y)) || canonical(x).localeCompare(canonical(y))`, y
  una prueba con `mergeProgressList([x],[y])` igual a `([y],[x])`.
- **M12. Un borrado subido sigue saliendo como «1 cambio esperando» hasta la
  siguiente sync.** En el paso 3 del envío, `if (state.updatedAt[id] !==
  original.at) continue;` (`client.js:249`) trata un tombstone como «reescrito
  mientras volaba», porque en los tombstones `updatedAt` siempre es `undefined`.
  El borrado sí llega (Q2b), y el pull siguiente lo quita de la cola sin volver a
  subirlo (`tomb.mjs`: 1 → 0, 0 filas). Ya pasaba antes de esta ronda.
  Arreglo: comparar contra `original.deleted ? state.deleted[id] :
  state.updatedAt[id]`.

## Lo que está bien

- N5 se cerró **borrando** una línea y una suposición falsa, y el comentario dice
  quién sería el dueño de un tope. Era lo que se pedía.
- M8 quita un estado de módulo y `push()` vuelve a ser una función con una
  respuesta clara. M9 deja la comparación de valores en la fusión, que es su
  dueña, sin copias.
- M6 es una línea dentro del bucle que ya existía y no deja ninguna rama nueva.
- Cada arreglo trae su prueba de comportamiento real (convergencia con dos
  clientes), no solo de la función.
- La disciplina de commits mejoró: los 7 commits tocan solo sus rutas, aunque en
  medio hubo commits de otras tarjetas (`df6aecf`, `4e3ac88`, `9da03c8`).
- Tamaños: `client.js` 604, `merge.js` 249, `session.js` 250.

## Si hay una ronda más (opcional)

1. David: apagar Email en Supabase y comprobarlo con el `curl` del paso 4.
2. M7: reordenar `sync.signOut` y añadir la variante de la prueba.
3. M11 y M12: una línea cada uno, con su prueba.
