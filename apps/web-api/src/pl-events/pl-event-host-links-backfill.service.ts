import { Injectable } from '@nestjs/common';
import {
  HOST_LINKS_BACKFILL_MAX_LISTED_EVENTS,
  HostLinksBackfillCounts,
  HostLinksBackfillResponse,
} from 'libs/contracts/src/schema/pl-event-host-links-backfill';
import { LogService } from '../shared/log.service';
import { PrismaService } from '../shared/prisma.service';
import { hasHostLinkChanges, hostLinksBackfillWhere, NO_HOST_LINK_CHANGES } from './pl-event-host-links-backfill';
import { PLEventWriteService } from './pl-event-write.service';

const LOG_CONTEXT = 'PLEventHostLinksBackfill';

/**
 * LAB-3681: gives the events in scope (`hostLinksBackfillWhere`) the host links and "going" rows a save would give
 * them, one event per transaction, through `PLEventWriteService.backfillHostLinks`. One failing event is logged and
 * listed, and the run goes on.
 */
@Injectable()
export class PLEventHostLinksBackfillService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly writeService: PLEventWriteService,
    private readonly logger: LogService
  ) {}

  async run(
    options: { dryRun: boolean; eventUids?: string[] },
    now: Date = new Date()
  ): Promise<HostLinksBackfillResponse> {
    const eventUids = options.eventUids ? [...new Set(options.eventUids)] : undefined;
    // pl-event-visibility: hostLinksBackfillWhere starts from VISIBLE_PL_EVENT_WHERE.
    const events = await this.prisma.pLEvent.findMany({
      where: hostLinksBackfillWhere(now, eventUids),
      select: { uid: true, name: true },
      orderBy: { startDate: 'asc' },
    });

    const totals: HostLinksBackfillCounts = { ...NO_HOST_LINK_CHANGES };
    const changed: HostLinksBackfillResponse['events'] = [];
    const errors: HostLinksBackfillResponse['errors'] = [];
    let changedEvents = 0;
    for (const event of events) {
      let changes: HostLinksBackfillCounts;
      try {
        changes = await this.writeService.backfillHostLinks(event.uid, { dryRun: options.dryRun });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Host links backfill failed for event ${event.uid}: ${message}`, error?.stack, LOG_CONTEXT);
        errors.push({ uid: event.uid, error: message });
        continue;
      }
      if (!hasHostLinkChanges(changes)) continue;
      changedEvents += 1;
      for (const key of Object.keys(totals) as Array<keyof HostLinksBackfillCounts>) totals[key] += changes[key];
      if (changed.length < HOST_LINKS_BACKFILL_MAX_LISTED_EVENTS) {
        changed.push({ uid: event.uid, name: event.name, ...changes });
      }
    }

    const mode = options.dryRun ? 'dry-run' : 'write';
    this.logger.info(
      `Host links backfill mode=${mode} scanned=${events.length} changedEvents=${changedEvents} ` +
        `linksAdded=${totals.linksAdded} linksRemoved=${totals.linksRemoved} guestRowsAdded=${totals.guestRowsAdded} ` +
        `guestRowsRemoved=${totals.guestRowsRemoved} guestRowsUpdated=${totals.guestRowsUpdated} errors=${errors.length}`,
      LOG_CONTEXT
    );
    return { mode, scanned: events.length, changedEvents, totals, events: changed, errors };
  }
}
