# Proceso de desarrollo de Memo Clash

Adaptado del proceso de Huitzillin (decisión del usuario, 2026-12-10), con Codex `gpt-6.1-terra` en los roles que allá tiene `gpt-sol`. Cualquier sesión nueva debe leerlo antes de trabajar en el proyecto.

## Roles

- **Sesión principal (Claude Opus): orquesta.**
  - Define specs con el usuario, revisa planes, delega, verifica hallazgos, mergea y hace la verificación final.
  - No implementa cortes grandes en persona.
- **Idioma:** el usuario escribe en español. Las respuestas y los documentos van en español. Los textos de la interfaz van en **español e inglés**, con el sistema de traducciones (`translations.ts`). El código, los comentarios, los commits y los PRs van en inglés.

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
   - **Antes de mergear, el orquestador inspecciona el diff final** del commit que se va a fusionar, incluidas las correcciones posteriores a la última ronda y las resoluciones de conflictos de un rebase. Si hay cambios sustanciales o dudas, se detiene y los revisa (sin abrir una quinta ronda automática).
   - **Squash merge** (`gh pr merge --squash --delete-branch`), solo con la CI en verde.
   - **Autorización del usuario (2026-12-10):** el orquestador mergea los PRs cuando las revisiones se completaron, se cumplen las specs y los requisitos están bien implementados.
   - Después de cada merge, rebasar el siguiente PR sobre `origin/main`, resolver los conflictos, esperar la CI y seguir, sin que lo pidan.
9. **Limpieza.** Borrar las ramas y los worktrees al terminar.
10. **Verificación y publicación.** Dependen del estado de la infraestructura (ver "Publicación" en las reglas de git):
    - **Hoy (hasta terminar la fase 3b): el merge a `main` es la publicación.** Por eso la tabla de verificación manual del plan se recorre **antes del merge**. El preview de Vercel del PR sirve para el modo solitario y la interfaz. Lo que el preview no puede probar, porque no comparte sitio con el API (multijugador, sesiones; ADR-0016), se verifica en local: el servidor con `docker compose up -d server` y la web con `pnpm dev`. En la práctica, esas funciones llegan después de la fase 3b, cuando ya existe staging. Después del merge, se comprueba producción.
    - **Con la fase 3b activa:** después del merge, recorrer la tabla en staging, sobre el mismo contenido que se va a publicar (para el multijugador incluye una partida completa entre dos navegadores limpios, ADR-0016). Con la autorización del usuario se publica con un tag `vX.Y.Z`, y después se comprueba producción.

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
- **Publicación:**
  - **Estado actual (hasta terminar la fase 3b):** no hay staging ni workflow de releases. En Vercel, la rama de producción sigue siendo `main`, así que **cada merge a `main` publica el juego en producción**. No hay que crear tags `v*`.
  - **Diseño aceptado (ADR-0016), activo cuando la fase 3b esté implementada y el cambio de Vercel autorizado:** cada merge a `main` despliega a staging, y producción se publica con un tag `vX.Y.Z` y el workflow `release.yml`, que verifica la CI y staging antes de mover la rama `production`. Actualizar este documento cuando se active.

## Reglas de pruebas

- `pnpm verify` en la raíz, con salida 0, antes de cada PR.
- **Tests de integración del servidor:** **vacían tablas** (`TRUNCATE`), así que corren en un proyecto de docker-compose **aislado** (`-p memo-clash-test`), con su propio volumen, y nunca contra la base de desarrollo. En la máquina del usuario, el puerto 5432 lo usa otro proyecto: **no tocarlo**.

  Se corre como un solo bloque que se detiene ante cualquier fallo. El puerto lo asigna Docker (`POSTGRES_PORT=0`) y se lee del propio contenedor de pruebas, así que nunca apunta a otra base:

  ```bash
  (
    set -euo pipefail
    export POSTGRES_PORT=0
    docker compose -p memo-clash-test up -d --wait db
    port="$(docker compose -p memo-clash-test port db 5432 | cut -d: -f2)"
    export DATABASE_URL="postgres://memory:memory@localhost:${port}/memory_game"
    pnpm --filter @memory-game/server db:migrate
    pnpm --filter @memory-game/server test:integration
  ); status=$?
  POSTGRES_PORT=0 docker compose -p memo-clash-test down -v   # solo el proyecto de tests: su volumen es desechable
  test "$status" -eq 0   # el resultado final es el de los tests, no el de la limpieza
  ```

- No detener otros proyectos ni contenedores de Docker que ya estuvieran corriendo.
- Cada cambio de reglas del juego lleva tests de reducer en `packages/game`.

## Operaciones en cuentas externas

- Cada acción del orquestador sobre Railway, GitHub (ajustes del repo, protecciones), Vercel u otros servicios se **confirma con el usuario antes de ejecutarla**.
- Lo que solo el usuario puede hacer (autorizar apps, dashboards, cuentas nuevas) se le pide con pasos concretos, en el momento en que hace falta.

## Memoria

Las decisiones y el estado del proyecto se guardan en Hippo con un artefacto con nombre (número de PR, ADR, ruta de spec).
