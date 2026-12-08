# ADR-0012: Modelo de datos de partidas e historial

- Estado: Propuesto
- Fecha: 2026-12-08
- Relacionados: ADR-0006, ADR-0008, ADR-0009, ADR-0017

## Contexto

La spec pide guardar, por partida: modo, dificultad, rival, movimientos y pares de cada jugador, movimientos totales, resultado y si hubo abandono. Pide también estadísticas y racha contra cada rival.

## Decisión

**Tablas**

- Better Auth crea `user`, `session`, `account` y `verification`. A `user` se le agrega `nickname` (ADR-0009).
- `matches`: `id`, `code` (único; obligatorio en versus), `mode`, `difficulty`, `status` (`waiting`, `playing`, `finished`, `expired`, `cancelled`), `created_by`, fechas (`created_at`, `expires_at`, `started_at`, `finished_at`), `total_moves`, `end_reason` (`completed`, `forfeit`) y `rematch_of`.
- `match_players`: clave `(match_id, seat)`, con `user_id`, `nickname` (el apodo al momento de jugar), `moves`, `pairs` y `outcome` (`win`, `loss`, `draw`; nulo en solitario).

**Cálculos**

- Las estadísticas por rival y la racha **se calculan con consultas**, no se guardan: unir `match_players` consigo misma por `match_id`, filtrando partidas `finished`, y recorrer los resultados del más reciente al más antiguo.

**Llaves foráneas**

- `user_id` y `created_by` se crean como texto en la primera migración (fase 3). Las llaves foráneas hacia `user` se agregan en la migración que crea las tablas de Better Auth (fase 4).
- `match_players.user_id` admite nulo, para anonimizar a jugadores borrados (ADR-0017).

**Partidas en solitario**

- Se registran **solo si el jugador ya tiene identidad**. Las que juega alguien sin identidad no se guardan: es el comportamiento esperado y la spec se actualiza para decirlo.

## Consecuencias

- Sin contadores desnormalizados que mantener; si las consultas se vuelven lentas, se agrega una vista materializada.
- Índice `(user_id, match_id)` en `match_players` para el historial y las estadísticas.
- El borrador del PR #16 debe ajustarse: `user_id` nulo y las FK en la fase 4.
