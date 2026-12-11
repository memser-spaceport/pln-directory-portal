## Context

The F2 and F4 checks were private methods of the classes that also sent the emails, and part of the F3 checks was inside its run. LAB-3606 is built in parallel and imports the rules from their current files.

## Decisions

- **Files, modules and classes keep their names** (`add-deal-email`, `team-events-email`, `office-hours-email`, `*EmailRunner`), though they no longer send. A rename now would break the parallel branch. It can follow later.
- **One read per rule.** F2: `AddDealEmailRunner.teams`. F3: `TeamEventsEmailRunner.eligibility`. F4: `OfficeHoursEmailRunner.eligibility`, with `candidates` and `status` public for a caller that counts the viewers itself. Each gives the first failed check, so a run report can say why an item is missing.
- **The modules are not in `AppModule`.** They have no controller and no cron. The module of the email that uses a rule imports them.
- **The migration and its column stay.** `lab-3561` environments have run it. Dropping the file would break `prisma migrate deploy` there, and a second migration to drop an empty column is not worth it.
- **`ActivationEmailService.skipReason` stays.** It belongs to the shared send path, which this change does not touch. Only F2 called it, so today nothing does.
