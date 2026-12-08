# ADR-0014: Compatibilidad de versiones entre web y servidor

- Estado: Propuesto
- Fecha: 2026-12-08
- Relacionados: ADR-0002, ADR-0005, ADR-0015, ADR-0018

## Contexto

La web se despliega en Vercel y el servidor en Railway (ADR-0002), cada uno por su lado. Durante unos minutos tras cada deploy, o durante horas si un jugador deja la pestaña abierta, puede haber una web vieja hablando con un servidor nuevo, o al revés. Si el formato de los eventos de Socket.IO o de la API HTTP cambia de forma incompatible, la partida se rompe sin un error claro.

## Opciones consideradas

1. **Versión del protocolo en el *handshake* (elegida).** Un número entero compartido; el servidor acepta la versión actual y la anterior y rechaza las demás con un error tipado.
   - A favor: detecta el desfase de forma explícita, el jugador ve un mensaje útil y cuesta pocas líneas.
   - En contra: hay que acordarse de subir el número en cada cambio incompatible, y mantener la versión anterior durante una transición.
2. **Solo disciplina de deploy** (cambios siempre compatibles, primero el servidor).
   - A favor: no requiere código.
   - En contra: un error humano pasa desapercibido, y una pestaña abierta durante horas sigue rompiéndose.
3. **Servir la web desde el mismo deploy de Railway** (deploy atómico).
   - A favor: web y servidor siempre coinciden en un deploy nuevo.
   - En contra: se pierde Vercel y sus previews, lo que contradice ADR-0002. Las pestañas abiertas siguen con la versión vieja.
4. **Skew Protection de Vercel.**
   - En contra: según su documentación fija a un mismo deploy los assets, la navegación y los prefetch del frontend en Vercel, no un backend externo. Además solo está en los planes Pro y Enterprise. No resuelve este problema.

## Decisión

- `packages/game/src/protocol.ts` exporta `PROTOCOL_VERSION`, un entero que empieza en `1`.
- La web la envía en el `auth` del *handshake* de Socket.IO (`{ protocolVersion }`) y en la cabecera HTTP `X-Protocol-Version` de cada petición a la API.
- El servidor acepta `PROTOCOL_VERSION` y `PROTOCOL_VERSION - 1` (N-1).
  - Socket con otra versión: rechaza la conexión con el error tipado `version-unsupported`.
  - Petición HTTP con otra versión: responde `426` con `{ error: 'version-unsupported' }`.
  - Sin cabecera: se trata como incompatible, salvo `/health` y `/api/auth/*`.
- Al recibir `version-unsupported`, la web muestra un aviso traducido ("Hay una versión nueva, recarga la página" / "A new version is available, reload the page") con un botón para recargar.
- Reglas de cambio:
  - Preferir cambios aditivos (*expand/contract*): agregar campos o eventos opcionales sin quitar los viejos, y quitarlos en un cambio posterior.
  - Subir `PROTOCOL_VERSION` solo en cambios incompatibles.
  - Orden de deploy en cambios de protocolo: primero el servidor (que acepta N y N-1), después la web.
- La CI (ADR-0015) incluye un test que conecta un cliente que declara `PROTOCOL_VERSION - 1` y verifica que el servidor lo acepta, y otro con `PROTOCOL_VERSION - 2`, que debe ser rechazado.

## Consecuencias

- Positivas: un desfase se ve como un aviso claro y no como una partida rota; los cambios del protocolo tienen un proceso explícito.
- Negativas: el servidor carga temporalmente con la compatibilidad de la versión anterior, y la regla N-1 hay que revisarla en cada PR que toque `protocol.ts`.
- Pendiente: agregar `version-unsupported` a los tipos de error de `protocol.ts`, el texto a `translations.ts` (es/en) y los tests de compatibilidad al implementar la sala (fase de retos y sala).
