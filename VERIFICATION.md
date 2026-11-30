# Verification Index

This file is the index of all verification reports. Full reports have been moved to [`docs/verification-archive.md`](docs/verification-archive.md).

---

## Summary Table

| Block | Task ID | Verifier | Scope | Verdict |
|-------|---------|----------|-------|---------|
| 1 | t_0b05b382 | gratis | Dictionary engine, SRS, audio, Dictionary/Review screens, PWA shell, data pipeline | ✅ **VERIFIED** |
| 2 | t_6a4cb4e6 | gratis | Lesson engine (L1), Strokes (S), Reader (R), Strokematch (M) | ✅ **VERIFIED** |
| 3 | t_bc21fb50 | barato | LC1/LC2 (lessons 2-10), SE (sentences), RC1/RC2 (readings 2-6) | ✅ **VERIFIED** |
| 4+App | t_b6277815 | barato | Complete app + README, global checks | ✅ **VERIFIED** (3 minor fixes) |
| 5 | t_e06c00f0 | barato | NUM, THC1, THC2, G1 (games), G2 (timed quiz) | ✅ **VERIFIED** (3 minor fixes) |
| 6 | t_fea29e70 | barato | RADD/RADU, PASTE, SET | ✅ **VERIFIED** (1 minor data fallo) |
| 7 | t_cae73e1c | gratis | HARD, HOME, STROKES multi-char | ✅ **VERIFIED** |
| 8 | t_345a147d → t_59f346e3 → t_c3483c06 | barato → barato → fuerte | RD1/RD2, GRC1/GRC2, RBT, H2C1/H2C2 | ✅ **VERIFIED** (after 2 repair cycles) |
| 9 | t_420d754d | gratis | FIX (radicales), RD0, GR, MNEMO, H2D, H2I | ✅ **VERIFIED** (1 env fallo) |
| 10 | t_b507fa84 | gratis | DEPL (homelab) + GHP (GitHub Pages) | ✅ **VERIFIED** |
| 11 | t_5ade2d30 | barato | T1, T3, T5, T7, T9, T11 (Spanish content by gratis) | ✅ **VERIFIED** (1 external fallo) |
| 12 | t_35573b22 | gratis | COREA, COREB, T2, T4, T6, T8, T10, T12 (Spanish infra by barato) | ✅ **VERIFIED** (UI headless pending) |
| Mobile Layout | t_2d2d379e | gratis | Mobile card layout (English below pinyin) | ✅ **VERIFIED** |
| Spanish Interface | t_271f8b7f | gratis | Spanish UI translation by barato | ❌ **5 FALLOS** (blocked) |
| Exercises Mobile | t_6cd1b3ff | haiku | Touch exercises (MATCH, choose, order, listen) | ✅ **VERIFIED** (external fallos) |
| Block 14 | t_b6925301 | haiku | Audio, review, plan, exam | ❌ **FALLO** |

---

## Quick Links to Full Reports

All detailed reports are in [`docs/verification-archive.md`](docs/verification-archive.md):

- [Block 1](docs/verification-archive.md#verification-report--block-1-t_0b05b382)
- [Block 2](docs/verification-archive.md#verification-report--block-2-t_6a4cb4e6)
- [Bloque 3](docs/verification-archive.md#verificacion-bloque-3-t_bc21fb50)
- [Blocks 5-6 (fuerte)](docs/verification-archive.md#revision-fuerte--bloques-5-6-toneab-ton-pin-th-dict-backup-stats--t_5d7e04b5)
- [Bloque 6 (herramientas)](docs/verification-archive.md#verificacion-bloque-6-herramientas--raddradu-paste-set--t_fea29e70)
- [Bloque 5](docs/verification-archive.md#verificacion-bloque-5-num-thc1-thc2-g1-g2--t_e06c00f0)
- [Bloque 7](docs/verification-archive.md#verificacion-bloque-7-home-palabras-dificiles-y-menus--t_cae73e1c)
- [Block 4 + App](docs/verification-archive.md#verification-report--block-4--app-completa-y-readme-t_b6277815)
- [Block 10](docs/verification-archive.md#verification-report--block-10-homelab-deployment--github-pages-t_b507fa84)
- [Block 12](docs/verification-archive.md#verification-report--block-12-infraestructura-y-contenido-en-español-hechos-por-barato-t_35573b22)
- [Mobile Card Layout](docs/verification-archive.md#verification-report--mobile-card-layout-t_2d2d379e)
- [Spanish Interface](docs/verification-archive.md#verification-report--spanish-interface-t_271f8b7f)
- [Block 9](docs/verification-archive.md#verification-report--block-9-limpieza-radicales-etimologia-gramatica-motor-y-hsk-2-datos-indice-t_420d754d)
- [Bloque 8 (1er ciclo)](docs/verification-archive.md#verification-report--bloque-8-t_345a147d)
- [Bloque 11](docs/verification-archive.md#verificacion-bloque-11-contenido-en-espanol-hecho-por-gratis-t_5ade2d30)
- [Bloque 8 (2º ciclo)](docs/verification-archive.md#re-verificación-bloque-8-2º-ciclo-t_59f346e3)
- [Bloque 8 (final)](docs/verification-archive.md#bloque-8-arreglo-final-t_c3483c06--fuerte)
- [Bloque 8 (re-verificación final)](docs/verification-archive.md#bloque-8-re-verificación-final-t_59f346e3--ok)
- [Exercises Mobile](docs/verification-archive.md#verificación-t_6cd1b3ff--ejercicios-en-móvil-táctil-verificador-haiku)
- [Block 14](docs/verification-archive.md#bloque-14--verificación-de-audio-repaso-plan-y-examen-t_b6925301-verificador-haiku--fallo)

---

## Open Issues (as of 2026-11-21)

| Issue | Location | Status |
|-------|----------|--------|
| Spanish Interface: 5 fallos (radicals English meanings, Paste "Pinyin" button, missing pinyinchart locale, cut-off text on Themes/Pinyin Chart, 404 console error) | `src/learn/radicals.js`, `src/locales/es.d/paste.json`, `src/locales/es.d/pinyinchart.json` (missing), CSS, missing resource | **Blocked** — needs implementer fix |
| Block 14: Audio, review, plan, exam verification failed | Various | **Failed** — needs re-verification after fixes |
| Grammar ES index sync (external to block 11) | `public/data/es/grammar/index.json` | **Reported** — 7 missing `file` entries |

---

## Verification Protocol

Each verification follows:
1. **Clean clone** with `OUT_DIR=/tmp/chino-<id> npm run build`
2. **Headless browser** (Chrome via CDP, 390×844, touch, ES/EN × light/dark)
3. **Automated checks**: `npm test`, `check-es-data`, `validate-dict-es`, `check-contrast`, `check-layout`, `check-strokes-dark`
4. **Manual reproduction steps** documented in each report
5. **Single repair cycle** — if verification fails again, task is blocked for human decision

---

*Index generated 2026-11-21. Full history in `docs/verification-archive.md`.*

---

## Verificación Inicio visual (t_e0b28477 · verificador haiku)

Build: `OUT_DIR=/tmp/chino-t_e0b28477 npm run build` (commit f755c60). Servido con `node scripts/serve.mjs`. Chromium headless, 390×844, touch, DPR 2. Matriz: es/en × claro/oscuro × progreso vacío/avanzado (8 escenarios). Avanzado: 5 tarjetas SRS vencidas y HSK1 lecciones 01–03 completas (sembrado vía IndexedDB en la propia app). Capturas y datos: `~/.hermes/cache/scratch/home-t_e0b28477/`.

| Punto | Resultado | Evidencia |
|---|---|---|
| Primera pantalla sin scroll: botón Continuar | OK | Continuar/Repasar (5)/Review en y 69–125 en las 8 escenarios |
| Racha / meta visibles | OK | y 133–154 |
| Tarjeta de repaso visible | OK | y 174–263 (vacío) / 174–321 (avanzado) |
| Palabra del día (al menos título) visible | OK | encabezado en y ~300 y tarjeta completa hasta y 642–700 |
| No se desplaza sola al cargar | OK | scrollY = 0 a 0 / 300 / 1000 / 2500 ms en las 8 escenarios |
| Solo nivel actual desplegado; demás pliegan/despliegan | OK | HSK 2–4 cerrados (0 nodos) al cargar; al tocar abren (13 nodos) y vuelven a cerrar |
| Nodos «Repaso» conservan etiqueta | OK | «Repaso» (vacío) / «Repaso · 5» (avanzado); «Review» en en; visibles, sin recorte |
| Hanzi ≥ 22 px | OK | mínimo 22 px (marca de nodo de repaso); cabeceras 49.6 px; palabra del día 89.3 px |
| Sin scroll horizontal | OK | scrollWidth − clientWidth = 0 en las 8 escenarios; ningún elemento fuera del viewport |
| Sin texto cortado | OK | revisión visual de capturas; sin elipsis ni recortes de texto (el aviso automático solo marca el contenedor de hanzi, que se ve completo) |
| Errores de consola / página | OK | ninguno |
| Jerarquía visual clara | OK con observaciones | «Continuar» es lo primero que se lee. Ver observaciones |

Observaciones (no son fallo, sin cambios de código):
1. La acción de repaso aparece dos veces con el mismo peso visual: botón superior («Repasar (5)») y botón dentro de la tarjeta «Repaso» («Repasar»). Pasos: abrir Inicio con 5 tarjetas vencidas. Sugerencia: dejar el botón de la tarjeta como secundario.
2. En estado vacío, la tarjeta «Repaso» repite el título en el cuerpo («Repaso / Repaso al día»; «Review / Review up to date» en en). Solo copia.
3. La tarjeta «Palabra del día» ocupa unos 360 px de los 844; el camino (HSK 1) empieza al final de la primera pantalla. Decisión de diseño a valorar.

Cambios de código: ninguno. Ciclo de reparación: no abierto (sin FALLO).

---

## Verificación Inicio mecánica (t_8b703e59 · verificador gratis)

Clean clone in `/tmp/chino-t_8b703e59`. `npm test`: 1456/1456 pass. `check-i18n`: es up to date (1144 keys). `check-es-data`: 209 files, 0 errors. `OUT_DIR=/tmp/chino-build-output npm run build`: 2548 files, sw version 4b32550cb6e1. `git log --format=%B | grep -ci co-authored` = 0. No `debug_*` or `playwright` in source (only in `node_modules/`).

| Punto | Resultado | Evidencia |
|---|---|---|
| npm test | OK | 1456 tests pass |
| validadores (check-i18n, check-es-data) | OK | 1144 keys translated, 209 files clean |
| OUT_DIR build | OK | 2548 files, service worker stamped |
| home.js sin scrollIntoView en window | OK | L734–736: `container.focus({ preventScroll: true })` |
| DOM order .home-path | OK | Test `home-order.test.mjs`: path-top → review → wotd → plan → path → path-more |
| Solo nivel actual desplegado, resto `<details>` lazy | OK | Test `home-order.test.mjs`: folded levels have no `.path-nodes` until opened |
| i18n keys en/es para texto nuevo | OK | `home.review.*` keys present in both `en.d/home.json` and `es.d/home.json` |
| Sin co-autores en git log | OK | `grep -ci co-authored` = 0 |
| Sin debug_*/playwright en repo | OK | Solo en `node_modules/` |

Cambios de código: ninguno. Ciclo de reparación: no abierto (sin FALLO).

