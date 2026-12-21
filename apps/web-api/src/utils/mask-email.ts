export function maskEmail(email: string): string {
  const [username, domain] = email.split('@');
  const maskedUsername = username.slice(0, 3) + '*'.repeat(username.length - 3);
  const maskedDomain = domain.replace(/^(.{2}).+(.{2}\..+)$/, '$1****$2');
  return `${maskedUsername}@${maskedDomain}`;
}

/** A text for the logs with every email address in it replaced, e.g. an SES error that names the recipient (LAB-3728). */
export function redactEmails(text: unknown): string {
  return String(text ?? '').replace(/[^\s<>"',;:()@]{1,64}@[^\s<>"',;:()]{1,255}/g, '[email]');
}

export function maskText(text) {
  return text.replace(
    /(.{2})(.*)(.{2})/,
    (match, first, middle, last) =>
      `${first}${'*'.repeat(middle.length)}${last}`
  );
}
