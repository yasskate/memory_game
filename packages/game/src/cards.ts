/**
 * Card faces available for decks, by number. The web app has one image per id
 * (`apps/web/src/assets/cards/001.webp`, ...) and a test fails when the two drift apart,
 * so adding a face means adding its image and its id here.
 */
export const CARD_FACE_IDS: readonly number[] = Array.from({ length: 16 }, (_, index) => index + 1)
