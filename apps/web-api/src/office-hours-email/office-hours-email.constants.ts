/**
 * The "Set up Office Hours" rule F4 (LAB-3596): team leads with no Office Hours whose profile gets views. An item rule,
 * not an email (LAB-3605). The viewers are M1's signed-in viewers (`MemberViewersService.viewerRows`,
 * `MEMBER_VIEWERS_WINDOW_DAYS`).
 */

/** The rule needs at least this many different signed-in viewers in the window. Visitors never count. */
export const F4_MIN_VIEWERS = 2;
