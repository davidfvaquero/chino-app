# Pendientes tras la ronda 2 de «Anki»

Todo lo crítico e importante de `docs/REVIEW-thermo-anki.md` está arreglado y
con prueba de comportamiento en Node. Esto es lo que **no** se pudo cerrar aquí
y por qué.

## Verificación que necesita otro entorno

- **Abrir el `.apkg` exportado en Anki Desktop y AnkiDroid.** El arreglo del
  hallazgo 4 (milisegundos estándar en `revlog.id`) se comprueba leyendo la
  columna SQLite directamente y con una prueba de ida y vuelta propia; abrir el
  paquete en Anki real y comparar día y hora no se hizo porque esta máquina no
  tiene Anki instalado. También queda pendiente comprobar en Anki real las dos
  caras de dos notas con el mismo `mid` (hallazgo 5).
- **Memoria máxima en un móvil y respuesta de Cancelar** con un mazo grande
  (hallazgo 8). El presupuesto de bytes descomprimidos está implementado y
  probado en Node, pero la medición de memoria real en un navegador móvil no se
  puede hacer desde aquí.

## Límites conocidos que quedan

- **zstd se comprueba después de descomprimir.** `fzstd` no ofrece lectura por
  streaming, así que el presupuesto de salida del `collection.anki21b` y de los
  medios comprimidos se aplica al resultado ya materializado. Frena el caso de
  un paquete enorme antes de escribir nada, pero no evita el pico de memoria de
  ese único frame.
- **Los medios se guardan uno a uno** con registro para revertirlos, no por
  lotes. Un fallo a mitad deja el estado exacto de antes, pero reintentar vuelve
  a escribir los ya guardados.
- **Importación interrumpida:** el recibo queda marcado como pendiente y se ve
  en «Mis colecciones» para poder deshacerlo, pero la app no la reanuda sola.
- **Una revisión hecha en otra pestaña durante la reversión de un error no se
  pisa:** se conserva la tarjeta más nueva y esa tarjeta no se revierte (se
  informa en el resultado interno del diario). Preferimos no borrar un repaso
  real antes que dejar el paquete exactamente como estaba.
- **Abrir paquetes sigue necesitando `document` + WebAssembly** (`sql.js`); en
  un entorno sin navegador (o sin WASM) el lector no arranca, como antes.

## Fuera de alcance (sin cambios)

- El aviso de privacidad se ha corregido para decir la verdad (texto de las
  tarjetas + planificación con cuenta; medios solo en el aparato). No se cambió
  el modelo de sincronización para enviar solo fechas e intervalos: las tarjetas
  tienen que llegar con su texto a otro dispositivo.
