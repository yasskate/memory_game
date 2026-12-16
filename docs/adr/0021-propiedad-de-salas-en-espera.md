# ADR-0021: Propiedad de las salas en espera entre procesos

- Estado: Propuesto
- Fecha: 2026-12-16
- Precisa: ADR-0011, secciones 2 y 4 (latido y propiedad). El latido pasa de 30 s a 20 s y se añade la concesión de las salas en espera; las partidas en curso conservan la regla de 2 minutos sin latido.
- Relacionados: ADR-0005, ADR-0011, ADR-0016

## Contexto

Con una sola instancia activa por entorno, Railway superpone procesos durante un deploy. Una sala en espera vive en Postgres y cualquier proceso la reconstruye al recibir una entrada, así que dos procesos podían servir a la vez la misma sala (presencia y estados contradictorios) y dos podrían intentar iniciarla.

## Decisión

- **Concesión.** Una sala en espera la sirve el proceso en `matches.owner_instance` mientras `lease_expires_at` esté en el futuro. Dura 60 s (`ROOM_LEASE_MS`) y el proceso la renueva con su latido cada 20 s (`INSTANCE_HEARTBEAT_MS`). Se adquiere o renueva en la transacción de admisión, bajo el bloqueo de la fila de la partida, y solo si la admisión tuvo éxito. Se devuelve al vaciarse la sala y en `SIGTERM`.
- **Otro proceso.** Mientras la concesión esté viva, `room:join` responde `moved` con `retryAfterSeconds` y no sienta a nadie. El cliente espera y vuelve a preguntar por una conexión nueva (Railway enruta las conexiones nuevas a la instancia nueva) hasta `ROOM_LEASE_MS` + 30 s.
- **Cercado.** La publicación de un estado (el aumento de `state_version`) se condiciona a la concesión en la misma sentencia; además cada proceso deja de emitir 10 s antes del vencimiento que él mismo calculó. `claimStart` exige la concesión. Un proceso que la pierde cierra el transporte de sus sockets (no `disconnect(true)`), para que los clientes se reconecten solos.
- **Cambios por HTTP** (cancelar, liberar) los atiende cualquier proceso y llegan al dueño por Postgres `LISTEN/NOTIFY`; el latido revalida desde la base lo que una notificación perdida no entregó.

## Consecuencias

- Un proceso que muere sin liberar deja sus salas sin servir hasta 60 s.
- Riesgo residual aceptado: un proceso detenido más allá de su plazo local entre la comprobación y el envío podría emitir una instantánea de presencia de una sala en espera; el siguiente estado la corrige al reconectar. No afecta a partidas ni resultados.
- Cambiar el latido o la concesión requiere un ADR nuevo.
- Supuesto del cercado local: el reloj de Postgres (un host gestionado sincronizado por NTP) y el reloj monotónico del proceso no divergen más que el margen de seguridad de 10 s durante una concesión. Un salto mayor del reloj de la base queda fuera de ese supuesto, y su efecto se limita a una instantánea de presencia obsoleta de una sala en espera, que se corrige al reconectar (el mismo riesgo residual documentado arriba).
