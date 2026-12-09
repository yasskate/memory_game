# ADR-0017: Retención, borrado de datos y respaldos

- Estado: Propuesto
- Fecha: 2026-12-08
- Revisado: 2026-12-08 (revisión externa, hallazgos R5, R6, R7, R24, R30; alineado con ADR-0019)
- Relacionados: ADR-0007, ADR-0008, ADR-0011, ADR-0012, ADR-0016, ADR-0019

## Contexto

"Retención" significa cuánto tiempo guardamos cada dato y qué pasa cuando deja de servir. Sin una regla, la base crece para siempre con invitaciones vencidas y usuarios anónimos que nunca volvieron, y no sabemos qué hacer si alguien pide borrar su cuenta.

Hay datos personales: el correo de quien vincula una cuenta (Google o enlace mágico) y el apodo. El historial y las rachas de un jugador dependen de partidas en las que también participó otra persona, así que borrar a un jugador no debería romper el historial de su rival.

Este ADR no es asesoría legal: describe la intención técnica de guardar solo lo necesario y permitir el borrado.

## Opciones consideradas

1. **Guardar todo indefinidamente.** Es simple, pero la base crece sin control y no hay respuesta ante una solicitud de borrado.
2. **Borrar al jugador y todas sus partidas.** Es simple, pero rompe el historial y las rachas del rival.
3. **Plazos por tipo de dato y anonimización de las partidas (elegida).** Se conservan las estadísticas del rival y desaparecen los datos personales.

## Decisión

| Dato | Regla |
|---|---|
| Retos en espera vencidos | La limpieza marca como `expired` los retos `waiting` cuyo `expires_at` ya pasó. |
| Partidas `playing` huérfanas | La limpieza cancela las partidas cuyo proceso dueño ya no existe (propiedad por instancia, ADR-0011). |
| Partidas `expired` o `cancelled` | Se borran 30 días después de `created_at`. |
| Usuarios anónimos sin actividad en **6 meses** | Se borran con la operación de borrado de abajo. Son 6 meses porque la sesión de invitado dura eso (ADR-0019): un invitado con la sesión vencida no puede volver nunca, así que su identidad ya no sirve. |
| Borrado de cuenta pedido por el usuario | Disponible en la app, con la operación de borrado de abajo. |
| Sesiones y tokens de verificación vencidos | Los purga Better Auth y la limpieza. |

- "Actividad" es la fecha de la última sesión o la última partida, lo que sea más reciente.

**Operación de borrado** (la misma para el borrado pedido y para la limpieza de anónimos), en este orden:

1. Si el usuario tiene una partida activa, la pierde por abandono; sus retos abiertos se cancelan.
2. Se revocan sus sesiones y se desconectan sus sockets (ADR-0019).
3. Se borran el usuario, sus cuentas vinculadas y su correo.
4. En sus partidas versus: `match_players.user_id = null`, `match_players.nickname = null` y `match_players.deleted_kind` = `'guest'` o `'player'`, para mostrar "Invitado eliminado" o "Jugador eliminado". `matches.created_by = null` (llave foránea `on delete set null`).
5. Se borran sus partidas en solitario.
6. Se anota en `deletion_log` (solo id de usuario y fecha).

Después del borrado, ninguna escritura puede usar esa identidad: el servidor rechaza cualquier operación de un id que esté en `deletion_log`.

**Estadísticas:** un rival borrado sigue apareciendo en el historial de partidas, pero **se excluye** de las estadísticas y rachas por rival. No se agrupan los rivales borrados en un "rival sin identidad", porque mezclaría personas distintas en una racha sin sentido.

**Job de limpieza diario: servicio *cron* de Railway.**

- Según su documentación, Railway ejecuta el comando de inicio del servicio según el *cron* configurado, y el proceso debe terminar al acabar, sin dejar conexiones abiertas.
- Usa la misma imagen del servidor con otro comando (`node dist/cleanup.js`, ADR-0006).
- Se prefiere a un intervalo dentro del servidor porque los deploys reinician el proceso y reprogramarían el intervalo. Además, si un día hay varias réplicas, cada una correría la limpieza.
- Registra al terminar un evento `cleanup.finished` (ADR-0018), para alertar si deja de correr.

**Respaldos de Postgres**

- **Producción:** respaldos programados del volumen en Railway, diarios y semanales. Según su documentación, los diarios se conservan 6 días y los semanales 27. Restaurar crea un volumen nuevo y deja el anterior desmontado.
- **Staging:** sin respaldos; sus datos son desechables.
- **A confirmar:** qué incluye el plan de Railway del usuario. En Pro y Enterprise, las bases creadas desde plantillas arrancan con estos calendarios activos y se facturan aparte.
- **Fuera de alcance por ahora:** la recuperación a un punto en el tiempo (PITR) que ofrece Railway.

**Recuperación**

- **Objetivos:** pérdida máxima de datos (RPO) de 24 h y tiempo de recuperación (RTO) de 4 h.
- **Procedimiento escrito** (*runbook*) y **un ensayo de restauración antes del lanzamiento**.
- Después de restaurar:
  - se reaplican los borrados posteriores al respaldo usando `deletion_log`;
  - se cancelan las partidas `playing` restauradas, porque ninguna sala en memoria les corresponde;
  - **no** se invalidan las sesiones de invitado: un invitado no tiene forma de volver a iniciar sesión, así que perdería su identidad para siempre.
- **Persistencia en respaldos:** un dato borrado sigue existiendo en los respaldos hasta que estos vencen: como máximo 6 días en los diarios y 27 en los semanales. `deletion_log` garantiza que no reaparezca tras una restauración.

**Impacto en el modelo de datos (ADR-0012):**

- `match_players.user_id` y `match_players.nickname` permiten `null`; nueva columna `match_players.deleted_kind` (`'guest' | 'player'`, nula mientras el jugador exista).
- `matches.created_by` permite `null`.
- Las llaves foráneas a `user` se definen con `on delete set null`.
- Nueva tabla `deletion_log (user_id, deleted_at)`.

## Consecuencias

- Positivas: la base no crece sin límite; borrar a un jugador no rompe el historial ni las rachas de su rival; hay un camino claro ante una solicitud de borrado.
- Negativas: se necesita un servicio *cron* más en Railway; un invitado que vuelva después de 6 meses empieza de cero; los respaldos tienen costo.
- Pendiente: ajustar el esquema del PR #16 (`user_id`, `nickname` y `created_by` nulos, `deleted_kind`, `deletion_log`); implementar `cleanup.ts`, la pantalla de borrado de cuenta (textos es/en), el *runbook* de restauración y la configuración de respaldos al crear el entorno de producción (ADR-0016).
