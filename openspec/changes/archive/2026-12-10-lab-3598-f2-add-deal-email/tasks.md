## 1. Shared rules

- [x] 1.1 Kind `add-deal` and its once-ever rule per member and team in `ActivationEmailService`
- [x] 1.2 Export `TeamViewersEmailRunner` and make its `leads` public

## 2. add-deal-email module

- [x] 2.1 Contract `libs/contracts/src/schema/add-deal-email.ts`
- [x] 2.2 Template from Figma 13465:3712 (subject, preview text, example card, common offers, button and link)
- [x] 2.3 Runner: audience, per-team status, one email per lead, send through `ActivationEmailService.send`, render-only mode
- [x] 2.4 Service route with a strict body; module wired in `AppModule`

## 3. Tests and docs

- [x] 3.1 Specs for the audience, the once-ever rule, the gap, the flag, the template and the route; mutation check of the main conditions
- [x] 3.2 `AGENTS.md` and `.env.example`: the module and its env var
- [x] 3.3 Type check, touched specs, Prettier; archive this change into `openspec/specs/activation-emails`
