/** "  Zürich " and "zurich" compare equal. */
export function normalizeText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** The events app's catch-all gathering. */
export const NO_PLACE = 'others';

export function isNoPlace(label: string): boolean {
  return normalizeText(label) === NO_PLACE;
}
