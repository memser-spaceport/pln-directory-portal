## Why

Polina's Figma update of "Update your team" (LAB-3606, frame "F1 · Who viewed your team · checklist with icons"): icons in the rows, new card title and deal copy, medium card titles. Oleg's phone showed the black masthead logo invisible in Gmail's dark mode.

## What Changes

- Each row starts with a 20px Phosphor icon (target, clock, tag, calendar-blank) as a 60x60 PNG from the frontend; the empty circle is gone. Office Hours has no icon in Figma; `clock` is a stand-in.
- Checklist card title: "Increase your product’s reach by keeping your profile up to date". Deal detail: "Increase your product’s reach with a deal, like 10% off.".
- Both card titles are Inter 16/24 medium (500), as F1's card. Row titles get a 24px line.
- The shared masthead (`emailShell`) uses the digest's outlined logo, already on production, at 198x49. This touches every email on the shared layout.
- No dark-mode logo swap by `prefers-color-scheme`: the emails keep a white background in clients that honour that query without darkening the email (Apple Mail with explicit backgrounds), where a white logo would be invisible.

## Capabilities

### Modified Capabilities

- `activation-emails`: the rows and titles of "Update your team"; the masthead logo of the shared layout.

## Impact

- `team-update-email.ts`, `team-viewers-email.ts` (`card` loses its weight option), `job-match/emails/email-layout.ts`, their specs. Frontend: four new PNGs in `public/images/email/`. No schema or env change.
