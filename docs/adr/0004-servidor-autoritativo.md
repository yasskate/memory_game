# ADR-0004: Servidor autoritativo y tablero oculto

- Estado: Propuesto
- Fecha: 2026-12-08
- Relacionados: ADR-0001, ADR-0005, ADR-0013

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
- **El paquete compartido sirve al frontend** por los tipos del protocolo, la proyección del tablero, las constantes y las reglas del modo solitario, no por ejecutar `versusReducer`.

## Consecuencias

- Hacer trampa requiere comprometer el servidor.
- La latencia de red es visible en cada volteo; con un servidor cercano es aceptable para un juego por turnos.
- Los tests de reglas viven en `packages/game` y cubren al servidor.
