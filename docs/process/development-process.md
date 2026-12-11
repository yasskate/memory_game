# Proceso de desarrollo de Memo Clash

Adaptado del proceso de Huitzillin (decisión del usuario, 2026-12-10), con Codex `gpt-6.1-terra` en los roles que allá tiene `gpt-sol`. Cualquier sesión nueva debe leerlo antes de trabajar en el proyecto.

## Roles

- **Sesión principal (Claude Opus): orquesta.**
  - Define specs con el usuario, revisa planes, delega, verifica hallazgos, mergea y hace la verificación final.
  - No implementa cortes grandes en persona.
- **Idioma:** el usuario escribe en español. Las respuestas, los textos de la interfaz y los documentos van en español. El código, los comentarios, los commits y los PRs van en inglés.

## Flujo por feature

1. **Exploración y definición.** Contrastar la idea del usuario con la spec, los ADRs (`docs/adr/`) y el código existente. Proponer definiciones, señalar huecos y recomendar.
2. **Spec con el skill `spec-builder`.**
   - Se listan los supuestos, el usuario rechaza números y se resuelven uno por uno con 4 opciones más "Otro".
   - La spec vive en `docs/specs/`, con historia, tabla de supuestos resueltos, alcance, criterios de aceptación y estado "Aprobada".
   - Las decisiones técnicas van en ADRs, que se revisan uno por uno con el usuario hasta quedar "Aceptado".
3. **Plan con Codex `gpt-6.1-terra`.**
   - terra **solo planea**: nunca implementa.
   - Recibe la spec, los ADRs y el código, y produce `docs/plans/<feature>-plan.md` con:
     - cortes de máximo ~800 líneas, con sus dependencias y los que pueden ir en paralelo;
     - contratos compartidos;
     - pruebas;
     - tabla de verificación manual;
     - definición de terminado.
   - Corre en solo lectura (`codex exec -m gpt-6.1-terra -c model_reasoning_effort=high -s read-only`). El plan sale como su respuesta final, y el orquestador lo guarda en el repo.
4. **Revisión del plan (orquestador).**
   - Leer el plan completo y contrastarlo con la spec, los ADRs y el código.
   - Agregar al plan una sección **"Ajustes de la ronda N de revisión"**, que **prevalece** sobre el resto.
   - Resumirle al usuario qué cambió y arrancar.
5. **Implementación con ingenieros baratos.**
   - Subagentes Claude **Sonnet**, uno por corte.
   - El prompt incluye las reglas del proyecto (`AGENTS.md`), la spec, los ADRs relevantes y las secciones del plan.
   - Los cortes independientes van en paralelo, cada uno en su worktree. Los dependientes esperan el merge de su dependencia y parten del `origin/main` actualizado.
6. **Revisión de cada PR con Codex.**
   - Codex `gpt-6.1-terra` con razonamiento alto y el skill `$code-review`, **en solo lectura**. **Nunca publica en GitHub.**
   - Recibe el diff contra `main`, la spec, los ADRs y el plan, y escribe un reporte con hallazgos P1, P2 y P3 (archivo, línea, escenario y arreglo).
   - Los reportes y diffs viven en `.git/reviews/pr<N>/`, fuera del control de versiones.
   - **El orquestador verifica cada hallazgo** contra el código antes de actuar, y descarta los falsos positivos.
   - Las correcciones las hace el mismo ingeniero (retomado con `SendMessage`) o uno nuevo.
7. **Rondas: máximo 4.**
   - Si una ronda sale limpia, se mergea.
   - Si la ronda 4 todavía tiene hallazgos, se corrigen y se mergea con la CI en verde, sin ronda 5.
   - Los P3 se pueden aceptar como residuales, anotados en el ADR o el plan que corresponda.
   - Cuando el orquestador descarta una sugerencia a propósito, se lo dice a Codex en la ronda siguiente para que no la repita.
8. **Merge.**
   - **Squash merge** (`gh pr merge --squash --delete-branch`), solo con la CI en verde.
   - **Autorización del usuario (2026-12-10):** el orquestador mergea los PRs cuando las revisiones se completaron, se cumplen las specs y los requisitos están bien implementados.
   - Después de cada merge, rebasar el siguiente PR sobre `origin/main`, resolver los conflictos, esperar la CI y seguir, sin que lo pidan.
9. **Limpieza.** Borrar las ramas y los worktrees al terminar.
10. **Verificación final (orquestador).** Recorrer la tabla de verificación manual del plan en staging y en producción, y revisar los residuales.

## Asignación de modelos

| Trabajo | Modelo |
|---|---|
| Orquestación, specs y ADRs con el usuario, revisión de planes y hallazgos | Sesión principal (Claude Opus) |
| Planeación | Codex `gpt-6.1-terra` (solo planea) |
| Implementación | Subagentes Claude Sonnet |
| Piezas realmente difíciles | Claude Opus, solo si hace falta |
| Revisión de PRs | Codex `gpt-6.1-terra`, razonamiento alto, skill `$code-review` |
| Revisión externa de documentos (specs, ADRs) | Codex `gpt-6.1-terra` |

Elegir siempre el modelo más barato que pueda con la tarea, y decir qué modelo usa cada agente.

## Reglas de git

- **Todo PR sale de `origin/main`. Nunca commit ni push a `main`.**
- Las ramas usan prefijos `feat/`, `fix/`, `chore/` y `docs/`. Los commits y los PRs terminan con la línea de atribución de la herramienta.
- **Nunca `git stash`** (se comparte entre worktrees). Nunca force-push sin `--force-with-lease`.
- Los cortes en paralelo usan worktrees hermanos (`../memory_game-<feature>`): avisar al crearlos y borrarlos al terminar.
- **Releases:** producción se publica con un tag `vX.Y.Z` y su workflow (ADR-0016); `main` despliega a staging.

## Reglas de pruebas

- `pnpm verify` en la raíz, con salida 0, antes de cada PR.
- Los tests de integración del servidor necesitan Postgres: `POSTGRES_PORT=5433 docker compose up -d db`, después `db:migrate` y `test:integration` con `DATABASE_URL` apuntando al puerto 5433. En la máquina del usuario, el puerto 5432 lo usa otro proyecto: **no tocarlo**.
- Apagar el stack al terminar (`docker compose down`, sin `-v`).
- Cada cambio de reglas del juego lleva tests de reducer en `packages/game`.

## Operaciones en cuentas externas

- Cada acción del orquestador sobre Railway, GitHub (ajustes del repo, protecciones), Vercel u otros servicios se **confirma con el usuario antes de ejecutarla**.
- Lo que solo el usuario puede hacer (autorizar apps, dashboards, cuentas nuevas) se le pide con pasos concretos, en el momento en que hace falta.

## Memoria

Las decisiones y el estado del proyecto se guardan en Hippo con un artefacto con nombre (número de PR, ADR, ruta de spec).
