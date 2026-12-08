# ADR-0017: Retención, borrado de datos y respaldos

- Estado: Propuesto
- Fecha: 2026-12-08
- Relacionados: ADR-0007, ADR-0008, ADR-0012, ADR-0016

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
| Invitaciones `expired` o `cancelled` | Se borran 30 días después de `created_at`. |
| Usuarios anónimos sin actividad en 12 meses | Se borra el usuario. Sus filas en `match_players` se anonimizan (`user_id = null`) y la app las muestra como "Invitado eliminado". |
| Borrado de cuenta pedido por el usuario | Disponible en la app. Borra el usuario, sus sesiones, cuentas vinculadas y correo. Sus filas en `match_players` se anonimizan y se muestran como "Jugador eliminado". |
| Sesiones y tokens de verificación vencidos | Los purga Better Auth y el job de limpieza. |

- "Actividad" es la fecha de la última sesión o la última partida, lo que sea más reciente.
- **Job de limpieza diario: servicio *cron* de Railway.**
  - Según su documentación, Railway ejecuta el comando de inicio del servicio según el *cron* configurado, y el proceso debe terminar al acabar, sin dejar conexiones abiertas.
  - Usa la misma imagen del servidor con otro comando (`node dist/cleanup.js`).
  - Se prefiere a un intervalo dentro del servidor porque los deploys reinician el proceso y reprogramarían el intervalo. Además, si un día hay varias réplicas, cada una correría la limpieza.
- **Respaldos de Postgres:**
  - **Producción:** respaldos programados del volumen en Railway, diarios y semanales. Según su documentación, los diarios se conservan 6 días y los semanales 27. Restaurar crea un volumen nuevo y deja el anterior desmontado.
  - **Staging:** sin respaldos; sus datos son desechables.
  - **A confirmar:** qué incluye el plan de Railway del usuario. En Pro y Enterprise, las bases creadas desde plantillas arrancan con estos calendarios activos y se facturan aparte.
  - **Fuera de alcance por ahora:** la recuperación a un punto en el tiempo (PITR) que ofrece Railway.

**Impacto en el modelo de datos (ADR-0012):**

- `match_players.user_id` debe permitir `null`.
- La llave foránea a `user` se define con `on delete set null`.
- Las consultas de rivales y rachas ignoran las filas anónimas o las agrupan como un rival sin identidad.

## Consecuencias

- Positivas: la base no crece sin límite; borrar a un jugador no rompe el historial ni las rachas de su rival; hay un camino claro ante una solicitud de borrado.
- Negativas: se necesita un servicio *cron* más en Railway; un anónimo que vuelva después de 12 meses empieza de cero; los respaldos tienen costo.
- Pendiente: hacer nullable `match_players.user_id` en el esquema del PR #16; implementar `cleanup.ts`, la pantalla de borrado de cuenta (textos es/en) y la configuración de respaldos al crear el entorno de producción (ADR-0016).
