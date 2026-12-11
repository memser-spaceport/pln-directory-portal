/** Display name on the digest From header (`digest-from.ts` in the notification service). */
export const MEMBER_SERVICES_SENDER_NAME = 'Protocol Labs - Member Services';

/** Mailbox used when a caller has no `SES_SOURCE_EMAIL` and still needs a default address. */
export const DEFAULT_MEMBER_SERVICES_EMAIL = 'no-reply@plnetwork.io';

/**
 * From header for LabOS mail that uses the shared member-services mailbox.
 * The display name is fixed. The mailbox stays the given address.
 */
export function memberServicesFromAddress(senderEmail?: string | null): string {
  const raw = (senderEmail ?? '').trim();
  if (!raw) return '';
  const mailbox = raw.match(/<([^>]+)>/)?.[1]?.trim() || raw;
  if (!mailbox) return '';
  return `"${MEMBER_SERVICES_SENDER_NAME}" <${mailbox}>`;
}

/** `SES_SOURCE_EMAIL` when set, otherwise `fallback`. Empty when both are empty. */
export function defaultMemberServicesFrom(fallback = ''): string {
  const source = process.env.SES_SOURCE_EMAIL?.trim();
  return memberServicesFromAddress(source || fallback);
}

/**
 * Adds the member-services display name when `from` is the shared mailbox with no name.
 * A From header that already has a display name, or a different mailbox, stays as given.
 */
export function ensureMemberServicesFrom(from: string | undefined | null): string {
  const raw = (from ?? '').trim();
  if (!raw || raw.includes('<')) return from ?? '';
  const source = process.env.SES_SOURCE_EMAIL?.trim() ?? '';
  if (raw === source || raw === DEFAULT_MEMBER_SERVICES_EMAIL) return memberServicesFromAddress(raw);
  return from ?? '';
}

type EmailPayload = {
  deliveryChannel?: string;
  recipientsInfo?: { from?: unknown; [key: string]: unknown };
};

/**
 * Sets the shared From header on an email notification that does not already name a sender.
 * A different mailbox, or a From header that already has a display name, stays as given.
 * With no `from` and no `SES_SOURCE_EMAIL`, the payload stays unchanged.
 */
export function withDefaultMemberServicesFrom<T extends EmailPayload>(payload: T): T {
  if (payload?.deliveryChannel !== 'EMAIL') return payload;
  const info = payload.recipientsInfo ?? {};
  const from = typeof info.from === 'string' ? info.from.trim() : '';
  if (from.includes('<')) return payload;
  const source = process.env.SES_SOURCE_EMAIL?.trim() || '';
  if (from && from !== source && from !== DEFAULT_MEMBER_SERVICES_EMAIL) return payload;
  const mailbox = from || source;
  if (!mailbox) return payload;
  return {
    ...payload,
    recipientsInfo: { ...info, from: memberServicesFromAddress(mailbox) },
  };
}
