# ADR-0005: Tiempo real con Socket.IO y estado completo

- Estado: Aceptado
- Fecha: 2026-12-07
- Relacionados: ADR-0004, ADR-0011, ADR-0014

## Contexto

Dos jugadores necesitan ver el mismo tablero en tiempo real, reconectarse si se cae la red y recibir eventos de presencia y revancha.

## Opciones consideradas

1. **Socket.IO.** Trae salas, reconexión automática y *acks*.
2. **WebSocket nativo (`ws`).** Más liviano, pero hay que construir reconexión, salas y *acks*.
3. **Servicio administrado (Ably, Pusher, Supabase Realtime).** Otro proveedor, otro costo, y la lógica autoritativa igual necesita servidor.

Para los mensajes: **estado completo** en cada cambio, o **diferencias**.

## Decisión

- Socket.IO en el servidor (sobre el mismo servidor HTTP de Fastify) y `socket.io-client` en la web.
- Los eventos están tipados en `packages/game/src/protocol.ts`.
- El servidor emite `room:state` con el `RoomView` **completo** y un `version` creciente en cada cambio. Con 32 cartas como máximo, el mensaje es pequeño, y reconectarse es simplemente volver a recibirlo.

## Consecuencias

- Un cliente que se reconecta no necesita historial de eventos.
- El cliente descarta vistas con `version` menor a la que ya mostró.
- Escalar a varias instancias requerirá el adaptador de Redis (ADR-0011).
