# ADR-0013: Catálogo de cartas como constante compartida

- Estado: Aceptado (implementado en el PR #15)
- Fecha: 2026-12-07
- Revisado: 2026-12-09 (nombres de las cartas y compatibilidad del catálogo)
- Relacionados: ADR-0001, ADR-0004, ADR-0009, ADR-0011, ADR-0014

## Contexto

Antes, cada imagen numerada en `apps/web/src/assets/cards/` se sumaba al mazo sola, mediante un `import.meta.glob` de Vite. El servidor también reparte cartas, pero no puede leer los assets de la web.

## Decisión

- `CARD_FACE_IDS` en `packages/game/src/cards.ts` es la lista de caras disponibles (hoy 1–16).
- Las cartas solo llevan `pairId`, y la web lo traduce a la URL de su imagen.
- `apps/web/src/utils/images.test.ts` falla si la lista y las imágenes no coinciden.
- **Cada carta tiene nombre**, en es y en, en `translations.ts` (por ejemplo, `1: { es: 'Zorro', en: 'Fox' }`). Lo usan los anuncios accesibles ("Tu rival volteó la carta 5: zorro", ADR-0011), el nombre accesible de una carta boca arriba en solitario y los apodos sugeridos (ADR-0009). Un test exige un nombre en ambos idiomas para cada número de `CARD_FACE_IDS`. Los nombres se escriben al implementarlo, mirando las ilustraciones.
- **Compatibilidad entre versiones**: cada jugador declara al conectarse qué cartas conoce, y la partida reparte solo de las que conocen ambos (ADR-0014).

## Consecuencias

- Agregar una carta requiere su imagen, su número en `CARD_FACE_IDS` y su nombre en es y en. Las cartas nunca se quitan de la lista (ADR-0014).
- El servidor reparte sin depender de Vite.
