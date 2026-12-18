import { SIGN_UP_PARTNERS, SignUpPartner } from '../partner-sign-up/partner-sign-up.constants';

/**
 * Where a partner app (Neuro Atlas, LAB-3563) may receive a sign-in code: the same `SIGN_IN_PARTNER_ORIGINS` list the
 * LabOS web app reads, as comma separated `name=origin` pairs, for example `neuro-atlas=https://www.plneuro.xyz`.
 * An origin is https with no path, or http on localhost or 127.0.0.1 for local work. Any other entry is ignored, so a typo never
 * widens the list. Only partners LabOS knows (`SIGN_UP_PARTNERS`) count.
 */
export interface PartnerOrigin {
  partner: SignUpPartner;
  origin: string;
}

const isPartner = (value: string): value is SignUpPartner =>
  Object.prototype.hasOwnProperty.call(SIGN_UP_PARTNERS, value);

export function partnerOrigins(raw = process.env.SIGN_IN_PARTNER_ORIGINS ?? ''): PartnerOrigin[] {
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .flatMap((entry) => {
      const separator = entry.indexOf('=');
      const partner = entry.slice(0, separator).trim();
      if (separator < 1 || !isPartner(partner)) return [];
      try {
        const url = new URL(entry.slice(separator + 1).trim());
        const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
        const bare = !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash;
        return bare && (url.protocol === 'https:' || local) ? [{ partner, origin: url.origin }] : [];
      } catch {
        return [];
      }
    });
}

/** The partner a callback belongs to, with the callback as a URL, or null when the callback is not allowed. */
export function partnerCallback(value: unknown, raw?: string): { partner: SignUpPartner; url: URL } | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    const match = partnerOrigins(raw).find((item) => item.origin === url.origin);
    return match ? { partner: match.partner, url } : null;
  } catch {
    return null;
  }
}
