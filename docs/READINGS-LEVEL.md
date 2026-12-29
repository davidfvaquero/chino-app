# Lecturas por nivel: informe antes/después

Fecha: 29-12-2026 · tarjeta `t_b898a7d7` (mejora 7/12) · apartado 5 de
`docs/REVIEW-app-chino.md` («las lecturas de HSK 1 tienen un 27 % de caracteres
de niveles más altos»).

## Qué se ha hecho

- Las **37 lecturas de HSK 1** que pasaban del 5 % se han reescrito con
  vocabulario de HSK 1 (lista acumulada: HSK 1 + nombres propios del catálogo).
  Se quedan las 3 que ya cumplían (`reading-01` 1,9 %, `reading-07` 3,8 %,
  `reading-31` 3,9 %).
- Cada lectura mantiene su género (diálogo o texto), su título y su tema del
  índice, su pinyin y su traducción. La versión inglesa
  (`public/data/readings/hsk1/*.json`) y la española
  (`public/data/es/readings/hsk1/*.json`) se han reescrito a la vez: el chino y
  el pinyin son idénticos, solo cambia la traducción.
- `reading-32` cambia de tema («Sports» → «Watching TV», título `看电视`): con
  150 palabras de HSK 1 no se puede hablar de deporte sin salirse del nivel
  (球, 跑, 运动 son HSK 2-3). Se ha sustituido por una lectura del mismo nivel.
  El índice inglés y el español se han actualizado.
- Las lecturas de **HSK 2 y HSK 3 ya estaban al 0 %**; no se han tocado.

## Cómo se ha medido (reproducible)

`scripts/check-readings-level.mjs` lee `public/data/hsk/1..3.json`, construye la
lista acumulada por nivel y cuenta, para cada lectura, los ideogramas que no
pertenecen a esa lista:

```sh
node scripts/check-readings-level.mjs          # tabla + falla si algo pasa del límite
node scripts/check-readings-level.mjs --json   # mismo informe en JSON
```

Límites: **5 % en HSK 1**, **8 % en HSK 2 y 3**. El script también comprueba el
pinyin de las lecturas de HSK 1 contra el diccionario (lista HSK + CC-CEDICT):
cada sílaba guardada debe existir en él. Sale con código 1 si una lectura pasa
del límite o si un pinyin no cuadra.

La misma regla está en la batería de pruebas
(`tests/readings-levels.test.mjs`, una prueba por lectura), así que `npm test`
falla si alguien vuelve a meter texto por encima del nivel. Se ha retirado la
lista de excepciones `LEGACY_HSK1` que blindaba los textos viejos: ya no hace
falta.

Pinyin: se ha generado palabra a palabra con el pinyin de la lista HSK 1 y, para
los caracteres que solo aparecen dentro de palabras compuestas, con la entrada
de una letra de CC-CEDICT (`public/data/dict/shards`). El sandhi de 一 y 不 se
aplica con una regla fija (一 + 4.º tono → yí; 一 + 1.º/2.º/3.º → yì; 不 + 4.º
→ bú). Después se comprueba que el número de sílabas cuadra con el número de
ideogramas (prueba existente) y que cada sílaba existe en el diccionario.

## Antes / después por lectura

| Lectura | Antes | Después | Límite | ¿Reescrita? |
| --- | --- | --- | --- | --- |
| `hsk1/reading-01` | 1.9 % (1/54) | 1.9 % (1/54) | 5 % | no |
| `hsk1/reading-02` | 8.6 % (6/70) | 0.0 % (0/56) | 5 % | yes |
| `hsk1/reading-03` | 13.3 % (8/60) | 0.0 % (0/40) | 5 % | yes |
| `hsk1/reading-04` | 15.4 % (8/52) | 0.0 % (0/44) | 5 % | yes |
| `hsk1/reading-05` | 15.5 % (11/71) | 0.0 % (0/35) | 5 % | yes |
| `hsk1/reading-06` | 21.1 % (16/76) | 0.0 % (0/54) | 5 % | yes |
| `hsk1/reading-07` | 3.8 % (3/78) | 3.8 % (3/78) | 5 % | no |
| `hsk1/reading-08` | 32.9 % (25/76) | 0.0 % (0/38) | 5 % | yes |
| `hsk1/reading-09` | 41.3 % (31/75) | 0.0 % (0/38) | 5 % | yes |
| `hsk1/reading-10` | 10.2 % (12/118) | 0.0 % (0/66) | 5 % | yes |
| `hsk1/reading-11` | 26.0 % (26/100) | 0.0 % (0/53) | 5 % | yes |
| `hsk1/reading-12` | 31.4 % (33/105) | 0.0 % (0/46) | 5 % | yes |
| `hsk1/reading-13` | 23.3 % (24/103) | 0.0 % (0/41) | 5 % | yes |
| `hsk1/reading-14` | 42.3 % (33/78) | 0.0 % (0/29) | 5 % | yes |
| `hsk1/reading-15` | 37.7 % (26/69) | 0.0 % (0/47) | 5 % | yes |
| `hsk1/reading-16` | 31.0 % (18/58) | 0.0 % (0/30) | 5 % | yes |
| `hsk1/reading-17` | 44.6 % (29/65) | 0.0 % (0/24) | 5 % | yes |
| `hsk1/reading-18` | 30.6 % (19/62) | 0.0 % (0/29) | 5 % | yes |
| `hsk1/reading-19` | 41.0 % (32/78) | 0.0 % (0/35) | 5 % | yes |
| `hsk1/reading-20` | 37.8 % (31/82) | 0.0 % (0/48) | 5 % | yes |
| `hsk1/reading-21` | 34.2 % (25/73) | 0.0 % (0/34) | 5 % | yes |
| `hsk1/reading-22` | 24.7 % (20/81) | 0.0 % (0/36) | 5 % | yes |
| `hsk1/reading-23` | 21.8 % (17/78) | 0.0 % (0/50) | 5 % | yes |
| `hsk1/reading-24` | 19.2 % (19/99) | 0.0 % (0/43) | 5 % | yes |
| `hsk1/reading-25` | 30.2 % (19/63) | 0.0 % (0/29) | 5 % | yes |
| `hsk1/reading-26` | 41.4 % (29/70) | 0.0 % (0/37) | 5 % | yes |
| `hsk1/reading-27` | 34.9 % (29/83) | 0.0 % (0/30) | 5 % | yes |
| `hsk1/reading-28` | 32.8 % (19/58) | 0.0 % (0/43) | 5 % | yes |
| `hsk1/reading-29` | 18.0 % (11/61) | 0.0 % (0/41) | 5 % | yes |
| `hsk1/reading-30` | 29.1 % (16/55) | 0.0 % (0/34) | 5 % | yes |
| `hsk1/reading-31` | 3.9 % (2/51) | 3.9 % (2/51) | 5 % | no |
| `hsk1/reading-32` | 43.1 % (22/51) | 0.0 % (0/31) | 5 % | yes |
| `hsk1/reading-33` | 19.0 % (8/42) | 0.0 % (0/33) | 5 % | yes |
| `hsk1/reading-34` | 21.2 % (11/52) | 0.0 % (0/33) | 5 % | yes |
| `hsk1/reading-35` | 29.5 % (18/61) | 0.0 % (0/44) | 5 % | yes |
| `hsk1/reading-36` | 32.8 % (22/67) | 0.0 % (0/37) | 5 % | yes |
| `hsk1/reading-37` | 27.4 % (20/73) | 0.0 % (0/48) | 5 % | yes |
| `hsk1/reading-38` | 12.2 % (9/74) | 0.0 % (0/33) | 5 % | yes |
| `hsk1/reading-39` | 22.1 % (15/68) | 0.0 % (0/35) | 5 % | yes |
| `hsk1/reading-40` | 37.8 % (28/74) | 0.0 % (0/40) | 5 % | yes |

_La columna «¿Reescrita?» dice si la lectura se ha reescrito; las tres con «no»
ya estaban por debajo del límite y no se han tocado._

**Total HSK 1: 26,2 % de ideogramas fuera del nivel antes → 0,4 % después**
(6 de 1647 ideogramas, todos en las tres lecturas antiguas que ya cumplían).

- HSK 2: 20 lecturas, 0 % antes y 0 % después.
- HSK 3: 20 lecturas, 0 % antes y 0 % después.

## Límites conocidos

- El **título** de la lectura es la etiqueta del índice y no entra en la
  medida; algunos vienen del catálogo con palabras de HSK 2-3 (咖啡店, 地铁,
  图书馆, 手机, 名片...). El cuerpo del texto sí es todo de HSK 1.
- Las lecturas no tienen preguntas de comprensión en el esquema actual
  (`docs/reading-schema.md`); no se han añadido.
