/** Where the applications to a team's roles go (LAB-3818). Only signed-in people get them in a response. */
export const APPLICATION_ADDRESS_FIELDS: readonly string[] = ['jobReferEmail', 'jobReferCcEmails'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * A copy without the addresses, at any depth. The key goes, and is not set to null: a page that was read signed out
 * sends its team back on a save, and a null would clear the stored address. A null stays, for a contract that needs
 * the key. Dates, buffers and streams are not touched.
 */
export function withoutApplicationAddresses<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutApplicationAddresses) as unknown as T;
  if (!isPlainObject(value)) return value;
  const kept: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    const isEmpty = field === null || (Array.isArray(field) && field.length === 0);
    if (isEmpty || !APPLICATION_ADDRESS_FIELDS.includes(key)) kept[key] = withoutApplicationAddresses(field);
  }
  return kept as T;
}
