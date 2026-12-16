# Registro de decisiones de arquitectura (ADR)

Cada ADR documenta una decisión: su contexto, las opciones que se evaluaron, lo que se decidió y sus consecuencias. Los ADR no se reescriben: si una decisión cambia, se crea uno nuevo que reemplaza al anterior, y el viejo pasa a "Reemplazado por ADR-NNNN".

Estados: **Propuesto** (esperando aprobación), **Aceptado**, **Reemplazado**, **Descartado**.

Fuente de requisitos: [especificación del multijugador](../specs/multiplayer.md). Vista general: [arquitectura](../architecture/multiplayer.md).

| ADR | Decisión | Estado |
|---|---|---|
| [0001](0001-monorepo.md) | Monorepo con pnpm workspaces | Aceptado |
| [0002](0002-hosting.md) | Frontend en Vercel; servidor y Postgres en Railway | Aceptado |
| [0003](0003-node-24.md) | Node 24.11 | Aceptado |
| [0004](0004-servidor-autoritativo.md) | Servidor autoritativo y tablero oculto | Aceptado |
| [0005](0005-tiempo-real.md) | Tiempo real con Socket.IO y estado completo | Aceptado |
| [0006](0006-stack-del-servidor.md) | Stack del servidor | Aceptado |
| [0007](0007-identidad.md) | Identidad: invitado primero, cuenta opcional | Aceptado |
| [0008](0008-vinculacion-con-cuenta-existente.md) | Vincular un invitado con una cuenta que ya existe | Aceptado |
| [0009](0009-apodos.md) | Apodos | Aceptado |
| [0010](0010-sesion-y-subdominios.md) | Sesión con cookies en subdominios del mismo sitio | Aceptado |
| [0011](0011-salas-y-presencia.md) | Salas: estado, admisión, presencia y revancha | Aceptado |
| [0012](0012-modelo-de-datos.md) | Modelo de datos de partidas e historial | Aceptado |
| [0013](0013-catalogo-de-cartas.md) | Catálogo de cartas como constante compartida | Aceptado |
| [0014](0014-compatibilidad-del-protocolo.md) | Compatibilidad de versiones entre web y servidor | Aceptado |
| [0015](0015-ci-github-actions.md) | Integración continua con GitHub Actions | Aceptado |
| [0016](0016-entornos-staging-y-produccion.md) | Entornos: staging y producción | Aceptado (el límite de gasto, reemplazado por ADR-0020) |
| [0017](0017-retencion-y-borrado-de-datos.md) | Retención, borrado de datos y respaldos | Aceptado |
| [0018](0018-validacion-y-logs.md) | Validación de entradas y logs del servidor | Aceptado (la decisión de gasto, reemplazada por ADR-0020) |
| [0019](0019-duracion-y-revocacion-de-sesiones.md) | Duración y revocación de sesiones | Aceptado |
| [0020](0020-alerta-de-gasto-por-workspace.md) | Alerta de gasto por workspace, sin límite duro | Aceptado (reemplaza la parte de gasto de ADR-0018) |
| [0021](0021-propiedad-de-salas-en-espera.md) | Propiedad de las salas en espera entre procesos | Propuesto (precisa ADR-0011, secciones 2 y 4) |

## Plantilla

```markdown
# ADR-NNNN: Título

- Estado: Propuesto
- Fecha: AAAA-MM-DD
- Relacionados: ADR-NNNN

## Contexto
## Opciones consideradas
## Decisión
## Consecuencias
```
