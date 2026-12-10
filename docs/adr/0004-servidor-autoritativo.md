# ADR-0004: Servidor autoritativo y tablero oculto

- Estado: Aceptado
- Fecha: 2026-12-08
- Revisado: 2026-12-09 (tiempo para ver un fallo en versus y alcance de la protección contra trampas)
- Relacionados: ADR-0001, ADR-0005, ADR-0011, ADR-0013

## Contexto

En una partida entre dos personas, si el cliente decidiera los resultados podría hacer trampa: inventar aciertos o leer el tablero completo desde las herramientas del navegador.

Además, al recomendar el monorepo se dijo que el frontend usaría el reducer compartido "para pintar el estado". La arquitectura, en cambio, dice que en modo versus el cliente no lo ejecuta. Este ADR resuelve esa contradicción.

## Opciones consideradas para el cliente en modo versus

1. **El cliente solo muestra lo que manda el servidor.**
   - A favor: imposible desincronizarse; el cliente es simple.
   - En contra: cada volteo espera la respuesta del servidor (normalmente 50–150 ms).
2. **Predicción optimista** (el cliente aplica el reducer y corrige después).
   - En contra: el cliente **no conoce** la cara de una carta boca abajo (está oculta, ver Decisión), así que no puede predecir lo único que importa: qué imagen aparece. Solo agrega complejidad.

## Decisión

- **El servidor decide todo**: turnos, volteos y resultado, aplicando `versusReducer` de `packages/game`. Los clientes mandan intenciones (`card:flip { cardIndex }`), nunca estado.
- **Tablero oculto**: el servidor envía `toBoardView`, donde las cartas boca abajo no llevan `pairId`. Los ids internos de carta no salen del servidor.
- **En modo versus, el cliente solo muestra el `RoomView` recibido** (opción 1). Para que se sienta inmediato, la carta pulsada puede mostrar un estado visual de "volteando" mientras llega la respuesta, sin revelar nada.
- **Tiempo para ver un fallo en versus: 2000 ms.** Tras un fallo, las dos cartas quedan visibles 2 s antes de taparse, para que el rival, que las ve con el retraso de la red, tenga tiempo de memorizarlas. Es la constante `VERSUS_MISMATCH_DELAY_MS` en `packages/game/src/timing.ts`. El solitario conserva sus 900 ms (`MISMATCH_DELAY_MS`).
- **Alcance de la protección contra trampas**: se previene la trampa técnica (enviar estado falso o leer información oculta). La asistencia externa (notas, programas que leen la pantalla, otra persona ayudando) queda fuera del alcance.
- **El paquete compartido sirve al frontend** por los tipos del protocolo, la proyección del tablero, las constantes y las reglas del modo solitario, no por ejecutar `versusReducer`.

## Consecuencias

- Hacer trampa requiere comprometer el servidor.
- La latencia de red es visible en cada volteo; con un servidor cercano es aceptable para un juego por turnos.
- Los tests de reglas viven en `packages/game` y cubren al servidor.
- `VERSUS_MISMATCH_DELAY_MS` se agrega a `timing.ts` en la fase 5.
