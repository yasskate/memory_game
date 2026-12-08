# ADR-0013: Catálogo de cartas como constante compartida

- Estado: Aceptado (implementado en el PR #15)
- Fecha: 2026-12-07
- Relacionados: ADR-0001, ADR-0004

## Contexto

Antes, cada imagen numerada en `apps/web/src/assets/cards/` se sumaba al mazo sola, mediante un `import.meta.glob` de Vite. El servidor también reparte cartas, pero no puede leer los assets de la web.

## Decisión

- `CARD_FACE_IDS` en `packages/game/src/cards.ts` es la lista de caras disponibles (hoy 1–16).
- Las cartas solo llevan `pairId`, y la web lo traduce a la URL de su imagen.
- `apps/web/src/utils/images.test.ts` falla si la lista y las imágenes no coinciden.

## Consecuencias

- Agregar una carta requiere la imagen **y** su número en `CARD_FACE_IDS`.
- El servidor reparte sin depender de Vite.
