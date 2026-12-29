# Audio con Azure AI Speech — informe

Regeneración completa del audio de la app con voces neuronales de Azure Speech
(cuenta de David, plan gratuito **F0**). Sustituye a Kokoro. Este documento
guarda los números y las decisiones; el funcionamiento del audio en la app está
en [`AUDIO.md`](AUDIO.md).

## Qué se ha generado

| | |
| --- | --- |
| Textos únicos | **1 921** (1 557 voz A + 364 voz B) |
| Ficheros MP3 | **1 921** (uno por texto y voz, mismo nombre que antes) |
| `index.json` | 1 921 entradas, 79 KB — **sin cambios** de claves ni de nombres |
| Tamaño total | **18.13 MB** (18 126 956 bytes) — presupuesto < 30 MB |
| Duración | 2 094 s en total; media 1.09 s, mínima 0.35 s, máxima 4.09 s |
| Formato | MP3 mono, 24 kHz, **64 kbps**, pico normalizado a −1 dBFS |
| Caracteres consumidos | **10 225** de los 500 000 del plan F0 (**2.0 %**) |

Cobertura: HSK 1–3, ejemplos de las lecciones, palabras y frases de los temas,
todas las líneas de los diálogos y todas las lecturas HSK 1–3 (incluidas las que
se añadieron después del primer lote de audio).

Voces:

- **A** y todas las palabras y frases sueltas: `zh-CN-XiaoxiaoNeural`.
- **B** de los diálogos y lecturas (claves con prefijo `b:`): `zh-CN-YunyangNeural`.

Las dos voces son distintas de verdad: el índice guarda la misma línea dos veces
(`你好！` y `b:你好！`) con ficheros distintos, así que «escuchar todo» alterna dos
personas.

## Cómo se genera

`scripts/build-audio-azure.py` (Python estándar, `urllib`, sin dependencias):

- Reutiliza de `scripts/build-audio.py` la recogida de textos, el esquema de
  nombres (`sha1(texto)[:16].mp3`, y `sha1("b\x00" + texto)` para la voz B) y el
  constructor del índice, para que la app no cambie ni una línea.
- SSML por texto, con la velocidad un poco más lenta para estudiar:

  ```xml
  <speak version='1.0' xml:lang='zh-CN'><voice name='zh-CN-XiaoxiaoNeural'>
    <prosody rate='-5%'>你好</prosody></voice></speak>
  ```

  El texto va escapado en XML y **no se añaden puntos ni pausas** que no estén
  en el original.
- Endpoint `https://northeurope.tts.speech.microsoft.com/cognitiveservices/v1`,
  cabeceras `Ocp-Apim-Subscription-Key`, `X-Microsoft-OutputFormat:
  audio-24khz-96kbitrate-mono-mp3` y `User-Agent`.
- Una petición cada ~0.3 s, reintentos con espera creciente ante 429/5xx
  (respetando `Retry-After`), y **nunca** se imprime la clave ni las cabeceras:
  un error se reporta solo con el código de estado.
- Reanudable: `public/audio/.azure-done.json` (sí va al repo, sin secretos)
  apunta los ficheros ya hechos con Azure y los caracteres de cada uno. Un
  fichero antiguo de Kokoro nunca cuenta como hecho, así que una tanda cortada
  se retoma donde estaba.
- `--dry-run` (lista lo que falta y los caracteres), `--limit N` (tandas),
  `--force` (rehacer), `--only 长,重` (textos concretos) y `--control-check`
  (ver abajo).

Postproceso con ffmpeg (`~/.hermes/tools/ffmpeg-9.0.1-linux-x64/bin/ffmpeg`):

1. Recorte de silencio en los dos extremos (umbral suave −45 dB; solo los
   extremos, los silencios internos de una frase se quedan), 80 ms de cola y un
   mínimo de 0.35 s para que una sílaba suelta no quede por debajo de 0.3 s.
2. Normalización de pico a −1 dBFS medida fichero a fichero, para que el
   volumen no baile entre palabras y frases.
3. MP3 mono 24 kHz 64 kbps.

En tandas de 200 con `nice -n 19`, un commit por tanda («audio: voces neuronales
(tanda n)»). Cada tanda tarda ~2 min y consume ~700–1 900 caracteres.

## Palabras de control (lectura difícil)

`scripts/audio-control.json` tiene **60 palabras** con tono o lectura ambigua y
la lectura que enseña la app. Para cada una se sintetizan dos homófonos
inequívocos —el de la lectura esperada (`ref`) y el de la lectura rival (`other`)—
y se compara el audio con cada uno por correlación cruzada (1.00 = misma sílaba,
~0.2 = lectura distinta). Gana el más alto. Así no hay que «escuchar»: la medida
dice qué lectura tiene el fichero.

Resultado (`scripts/build-audio-azure.py --control-check`): **53 medidas, 0
leídas al revés**. 46 quedan `ok`, 5 en `DUDA` y 2 hubo que forzarlas.

Correcciones con SSML (`<sub alias>`; Azure **rechaza** `alphabet='sapi'` para
zh-CN con HTTP 400, así que el homófono es la forma fiable de fijar la lectura):

| Palabra | Esperada | Azure leía | Forzada con | En la app |
| --- | --- | --- | --- | --- |
| 种 | zhǒng | zhòng | `<sub alias='肿'>` | sí, regenerada |
| 差 | chà | chā | `<sub alias='岔'>` | sí, regenerada |
| 数 | shù | shǔ | `<sub alias='树'>` | no se dice suelta |
| 干 | gān | gàn | `<sub alias='甘'>` | no se dice suelta |
| 相 | xiāng | xiàng | `<sub alias='香'>` | no se dice suelta |
| 好好 | hǎohǎo | hǎohāo | `<sub alias='郝郝'>` | no se dice suelta |

Las cuatro últimas no están en el índice (la app no las dice sueltas; dentro de
una frase decide el contexto), pero la corrección queda puesta por si algún día
se añaden.

`DUDA` significa que la medida no distingue (los dos homófonos son cadenas raras
y el motor les da otra entonación): 不 (`ref` 0.84, sin rival), 觉得, 你好, 打算
y 差 (forzada, así que su lectura es la buena por construcción). En palabras de
dos o más caracteres el contexto manda y Azure acierta; el índice no gana ni
pierde nada con ellas.

## Comprobación

- 1 921 ficheros del índice presentes, todos ≥ 2 KB (el más pequeño 3.1 KB),
  duración 0.35–4.09 s, ninguno mudo ni recortado en seco (pico > −2 dBFS en
  todos, RMS de habla real).
- Nombres = `sha1` del texto (o de `b\x00texto`), 0 huérfanos en disco,
  `index.json` válido con 1 921 claves (364 con prefijo `b:`).
- La app no cambia: mismas claves, mismos nombres de fichero, mismo tamaño de
  índice. El navegador pide los mismos archivos que antes.

## Repetir

```sh
scripts/build-audio-azure.py --dry-run        # qué falta y cuántos caracteres
nice -n 19 scripts/build-audio-azure.py --limit 200
scripts/build-audio-azure.py --control-check  # lectura de las 60 de control
```

La clave se lee en tiempo de ejecución de `/home/homelab/anki-privado/azure.env`
(`AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`), fuera del repositorio. No está en
el repo, ni en la salida, ni en los errores, y no se commitea.
