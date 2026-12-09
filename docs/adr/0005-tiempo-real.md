# ADR-0005: Tiempo real con Socket.IO y estado completo

- Estado: Aceptado
- Fecha: 2026-12-07
- Revisado: 2026-12-09 (detección de desconexiones, tipo de conexión y `version` por partida)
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
- El servidor emite `room:state` con el `RoomView` **completo** y un `version` creciente en cada cambio. Con 32 cartas como máximo, el mensaje es pequeño, y reconectarse es simplemente volver a recibirlo. El contrato completo está en ADR-0011.
- **Detección de desconexiones en ~15 s**: `pingInterval` de 10 s y `pingTimeout` de 5 s, en lugar de los valores por defecto de Socket.IO (25 s y 20 s, hasta ~45 s). La gracia de 60 s de ADR-0011 empieza al detectar la desconexión, así que el rival espera como máximo unos 75 s.
- **Tipo de conexión**: primero WebSocket y, si falla, *long-polling* como respaldo (`transports: ['websocket', 'polling']` en el cliente). Así conecta rápido y nadie queda fuera en redes que bloquean WebSocket. Con varias instancias, el *long-polling* exigiría sesiones fijas (*sticky sessions*).

## Consecuencias

- Un cliente que se reconecta no necesita historial de eventos.
- El cliente compara `version` solo dentro del mismo `matchId` y descarta las vistas más viejas; una partida nueva (por ejemplo, la revancha) empieza su propia secuencia.
- Cada jugador conectado envía un paquete de control cada 10 s: un costo insignificante.
- Escalar a varias instancias requerirá el adaptador de Redis (ADR-0011).
