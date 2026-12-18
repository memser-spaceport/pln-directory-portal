import {
  BadRequestException,
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { LogService } from '../shared/log.service';
import { PrismaService } from '../shared/prisma.service';
import { Member, PLEvent, Prisma } from '@prisma/client';
import { PLEventGuestsService } from './pl-event-guests.service';
import { NotificationService } from '../notifications/notifications.service';
import { MembersService } from '../members/members.service';
import { PLEventLocationsService } from './pl-event-locations.service';
import moment from 'moment-timezone';
import { ResponseUpcomingEvents } from '@protocol-labs-network/contracts';
import { EventsToolingService } from '../events/events-tooling.service';
import { CacheService } from '../utils/cache/cache.service';
import {IrlGatheringPushCandidatesService} from "./push/irl-gathering-push-candidates.service";
import {
  UpcomingEventsOptions,
  countableUpcomingEventUids,
  goingCountsByEvent,
  toUpcomingEvent,
  upcomingEventsFindArgs,
} from './upcoming-events-query';
import {
  GUEST_PERSON_SELECT,
  SENT_ASSOCIATIONS_SELECT,
  eventReadAccess,
  facesFindArgs,
  hidesEventAttendance,
  listedGuestWhere,
  listedGuestsWhereIn,
  toPLEventDetail,
} from './pl-event-detail';
import type { ResponsePLEventDetail } from 'libs/contracts/src/schema/pl-event-attendance';
import { ONLINE_GATHERING_NAME } from './pl-event-online-gathering';
import { VISIBLE_PL_EVENT_WHERE, withoutPrivateEventFields } from './pl-event-visibility';
import {
  attendanceByEvent,
  EVENT_LIST_SELECT,
  eventListGuestsFindArgs,
  eventListWhere,
  EventListOptions,
  listHidesAttendance,
  toEventListItem,
} from './pl-event-list';
import { ResponsePLEventList } from 'libs/contracts/src/schema/pl-event-list';
import { assembleEventDetails } from './pl-event-details.mapper';
import { eventHostRefs, HostMatcher, hostRefsList } from './pl-event-host-match';


@Injectable()
export class PLEventsService {
  constructor(
    private prisma: PrismaService,
    private logger: LogService,
    @Inject(forwardRef(() => PLEventGuestsService))
    private eventGuestsService: PLEventGuestsService,
    private notificationService: NotificationService,
    private memberService: MembersService,
    private locationService: PLEventLocationsService,
    private eventsToolingService: EventsToolingService,
    private cacheService: CacheService,
    private readonly irlGatheringPushCandidatesService: IrlGatheringPushCandidatesService
  ) { }

  /**
   * This method creates a new event associated with a specific location.
   *
   * @param event The event creation payload containing the required event details, such as name, type, description,
   *             startDate, endDate, resources, and locationUid.
   * @param tx - The transaction object.
   * @returns The newly created event object with details such as name, type, start and end dates, and location.
   */
  async createPLEvent(event, tx?) {
    const createdEvent = await (tx || this.prisma).pLEvent.create({ data: event });
    this.cacheService.reset({ service: 'PLEventGuest' });

    if (!tx) {
      await this.irlGatheringPushCandidatesService.refreshCandidatesForEvents([createdEvent.uid]);
    }

    return createdEvent;
  }

  /**
   * This method retrieves multiple events based on the provided query options.
   * @param queryOptions Options for querying events, including filters and sorting
   * @param tx - Optional transaction object
   * @returns An array of event objects with additional details such as logo, banner, event guests, and location.
   */
  async getPLEvents(queryOptions: Prisma.PLEventFindManyArgs, tx?): Promise<PLEvent[]> {
    const events = await (tx || this.prisma).pLEvent.findMany({
      ...queryOptions,
      where: {
        ...queryOptions.where,
        ...VISIBLE_PL_EVENT_WHERE,
      },
      include: {
        logo: true,
        banner: true,
        eventGuests: {
          select: {
            eventUid: true
          }
        },
        location: true
      }
    });
    return withoutPrivateEventFields(events);
  };

  /**
   * This method retrieves a specific event by its slug URL, with different details based on whether the user is logged in.
   * And also provides filtered result based on the provided query param.
   * @param slug The slug URL of the event
   * @param query where clause query for applying filter.
   * @param isUserLoggedIn A boolean indicating whether the user is logged in
   * @returns The event object with its logo, banner, and event guests (with sensitive data restricted based on login status).
   *   - Filters private resources and applies member preferences on event guests' details like telegramId and office hours.
   *   - Throws NotFoundException if the event is not found with the given slug.
   */
  async getPLEventBySlug(slug, query, isUserLoggedIn): Promise<PLEvent> {
    try {
      const plEvent = await this.prisma.pLEvent.findFirst({
        where: {
          slugURL: slug,
          ...VISIBLE_PL_EVENT_WHERE,
        },
        include: {
          logo: { select: { url: true } },
          banner: { select: { url: true } },
          eventGuests: {
            where: query.where,
            select: {
              uid: true,
              reason: true,
              memberUid: true,
              teamUid: true,
              topics: true,
              additionalInfo: true,
              isHost: true,
              isSpeaker: true,
              isSponsor: true,
              createdAt: true,
              telegramId: isUserLoggedIn ? true : false,
              officeHours: isUserLoggedIn ? true : false,
              event: {
                include: {
                  logo: { select: { url: true } }
                }
              },
              member: {
                select: {
                  image: { select: { url: true } },
                  name: true,
                  preferences: true,
                  telegramHandler: isUserLoggedIn ? true : false,
                  officeHours: isUserLoggedIn ? true : false,
                  teamMemberRoles: {
                    select: {
                      team: {
                        select: {
                          uid: true,
                          name: true,
                          logo: { select: { url: true } }
                        }
                      }
                    }
                  },
                  projectContributions: {
                    select: {
                      project: {
                        select: {
                          name: true,
                          isDeleted: true
                        }
                      }
                    }
                  },
                  createdProjects: {
                    select: {
                      name: true,
                      isDeleted: true
                    }
                  }
                }
              },
              team: {
                select: {
                  uid: true,
                  name: true,
                  logo: { select: { url: true } }
                }
              }
            },
            take: query.take,
            skip: query.skip
          }
        }
      });
      if (plEvent) {
        this.filterPrivateResources(plEvent, query.isUserLoggedIn);
        plEvent.eventGuests = this.eventGuestsService.restrictTelegramBasedOnMemberPreference(plEvent?.eventGuests, query.isUserLoggedIn);
        // plEvent.eventGuests = this.eventGuestsService.restrictOfficeHours(plEvent?.eventGuests, isUserLoggedIn);
      }
      return withoutPrivateEventFields(plEvent) as PLEvent;
    } catch (err) {
      return this.handleErrors(err, query.slug);
    }
  };

  async searchPLEvents(filters: { search?: string; limit?: number }): Promise<{ events: PLEvent[]; limit: number }> {
    const limit = Math.min(Math.max(filters.limit ?? 20, 1), 50);
    const where: Prisma.PLEventWhereInput = { ...VISIBLE_PL_EVENT_WHERE };
    const term = filters.search?.trim();
    if (term) {
      where.OR = [
        { name: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } },
        { location: { location: { contains: term, mode: 'insensitive' } } },
      ];
    }
    // pl-event-visibility: `where` starts from VISIBLE_PL_EVENT_WHERE above.
    const events = await this.prisma.pLEvent.findMany({
      where,
      take: limit,
      orderBy: { startDate: 'desc' },
      select: {
        uid: true,
        name: true,
        slugURL: true,
        startDate: true,
        endDate: true,
        logo: { select: { url: true } },
        location: { select: { location: true } },
      },
    });
    return { events: events as unknown as PLEvent[], limit };
  }

  async getPLEventForViewer(uid: string, { isUserLoggedIn }: { isUserLoggedIn: boolean }): Promise<PLEvent> {
    try {
      const plEvent = await this.prisma.pLEvent.findFirst({
        where: { uid, ...VISIBLE_PL_EVENT_WHERE },
        include: {
          logo: { select: { url: true } },
          banner: { select: { url: true } },
          location: { select: { location: true, timezone: true } },
          eventGuests: {
            select: {
              uid: true,
              reason: true,
              memberUid: true,
              teamUid: true,
              topics: true,
              additionalInfo: true,
              isHost: true,
              isSpeaker: true,
              isSponsor: true,
              createdAt: true,
              telegramId: isUserLoggedIn,
              officeHours: isUserLoggedIn,
              member: {
                select: {
                  image: { select: { url: true } },
                  name: true,
                  preferences: true,
                  telegramHandler: isUserLoggedIn,
                  officeHours: isUserLoggedIn,
                  teamMemberRoles: {
                    select: {
                      team: {
                        select: { uid: true, name: true, logo: { select: { url: true } } },
                      },
                    },
                  },
                  projectContributions: {
                    select: { project: { select: { name: true, isDeleted: true } } },
                  },
                  createdProjects: {
                    select: { name: true, isDeleted: true },
                  },
                },
              },
              team: {
                select: { uid: true, name: true, logo: { select: { url: true } } },
              },
            },
          },
        },
      });
      if (!plEvent) {
        throw new NotFoundException(`Event not found with uid: ${uid}.`);
      }
      this.filterPrivateResources(plEvent, isUserLoggedIn);
      plEvent.eventGuests = this.eventGuestsService.restrictTelegramBasedOnMemberPreference(
        plEvent.eventGuests,
        isUserLoggedIn
      );
      return withoutPrivateEventFields(plEvent) as PLEvent;
    } catch (err) {
      return this.handleErrors(err, uid);
    }
  }

  /**
   * One event for the event drawer (LAB-3213, `GET /v1/irl/events/:uid`): the event, its gathering and the gathering's
   * other visible events, hosts, a going count with three faces, and the viewer's own attendance. Lean on purpose:
   * `getPLEventForViewer` loads every guest with contact fields and stays as it is for MCP.
   *
   * A signed-out viewer of an invite-only event (`type` INVITE_ONLY or `accessOption` INVITE) gets no count and no
   * faces. `showOnProfile` affects neither: hiding an event is about the profile, not about going.
   */
  async getPLEventDetail(uid: string, viewer: Member | null): Promise<ResponsePLEventDetail> {
    // pl-event-visibility: the submitter and a directory admin also read an event that is not approved;
    // eventReadAccess below answers 404 to everyone else.
    const event = await this.prisma.pLEvent.findFirst({
      where: { uid, isDeleted: false },
      select: {
        uid: true,
        status: true,
        submitterUid: true,
        reviewNote: true,
        privateDetails: true,
        updatedAt: true,
        logoUid: true,
        bannerUid: true,
        eventAssociations: SENT_ASSOCIATIONS_SELECT,
        name: true,
        slugURL: true,
        type: true,
        startDate: true,
        endDate: true,
        description: true,
        shortDescription: true,
        websiteURL: true,
        externalId: true,
        resources: true,
        additionalInfo: true,
        timezone: true,
        isAllDay: true,
        format: true,
        accessOption: true,
        tags: true,
        hostName: true,
        venueAddress: true,
        latitude: true,
        longitude: true,
        registrationUrl: true,
        meetingUrl: true,
        logo: { select: { url: true } },
        banner: { select: { url: true } },
        location: {
          select: {
            uid: true,
            location: true,
            flag: true,
            timezone: true,
            resources: true,
            events: {
              where: {
                ...VISIBLE_PL_EVENT_WHERE,
                // One Online gathering holds every event with no city. Those are not one city's siblings.
                location: {
                  is: { NOT: { location: { equals: ONLINE_GATHERING_NAME, mode: 'insensitive' } } },
                },
              },
              select: { uid: true, name: true, type: true, startDate: true, endDate: true },
              orderBy: { startDate: 'asc' },
            },
          },
        },
      },
    });
    const access = event ? eventReadAccess(event, viewer) : { canRead: false, isEditor: false };
    if (!event || !access.canRead) {
      throw new NotFoundException(`Event not found with uid: ${uid}.`);
    }

    const isUserLoggedIn = !!viewer;
    const hideAttendance = hidesEventAttendance(event, isUserLoggedIn);

    const [hostRows, goingGroups, faceRows, viewerRow, locationEvents, hostMatches] = await Promise.all([
      this.prisma.pLEventGuest.findMany({
        where: { ...listedGuestWhere(uid), isHost: true },
        distinct: ['memberUid'],
        orderBy: { createdAt: 'asc' },
        select: GUEST_PERSON_SELECT,
      }),
      hideAttendance
        ? Promise.resolve([])
        : this.prisma.pLEventGuest.groupBy({ by: ['memberUid'], where: listedGuestWhere(uid) }),
      hideAttendance ? Promise.resolve([]) : this.prisma.pLEventGuest.findMany(facesFindArgs(uid)),
      viewer
        ? this.prisma.pLEventGuest.findFirst({
            where: { eventUid: uid, memberUid: viewer.uid },
            select: { showOnProfile: true, isHost: true, isSpeaker: true, isSponsor: true },
          })
        : Promise.resolve(null),
      // The same invite-only rule as the attendee list: hidden from signed-out viewers, and for members unless they go.
      this.eventGuestsService.filterEventsByAttendanceAndAdminStatus(undefined, event.location?.events ?? [], viewer),
      // LAB-3637: the directory member or team each host and co-host is; the same for every viewer. LAB-3655: a saved
      // link comes before the name.
      HostMatcher.resolve(
        this.prisma,
        hostRefsList(eventHostRefs(assembleEventDetails(event.additionalInfo, event), event.privateDetails))
      ),
    ]);

    return toPLEventDetail(event as any, {
      locationEvents,
      hosts: hostRows.map((row) => row.member),
      goingCount: goingGroups.length,
      faces: faceRows.map((row) => row.member),
      viewerRow,
      isUserLoggedIn,
      isEditor: access.isEditor,
      hostMatches,
    });
  }

  /** The events a member submitted, whatever their status, newest first (`GET /v1/irl/events/mine`). */
  async listMyPLEvents(memberUid: string) {
    // pl-event-visibility: a member lists their own submissions in every status.
    const events = await this.prisma.pLEvent.findMany({
      where: { submitterUid: memberUid, isDeleted: false },
      orderBy: [{ createdAt: 'desc' }, { uid: 'asc' }],
      select: {
        uid: true,
        name: true,
        slugURL: true,
        startDate: true,
        endDate: true,
        isAllDay: true,
        timezone: true,
        status: true,
        reviewNote: true,
        createdAt: true,
        updatedAt: true,
        logo: { select: { url: true } },
        location: { select: { location: true, timezone: true } },
      },
    });
    return events.map((event) => ({
      uid: event.uid,
      name: event.name,
      slugURL: event.slugURL,
      startDate: event.startDate.toISOString(),
      endDate: event.endDate.toISOString(),
      allDay: event.isAllDay,
      timezone: event.timezone ?? event.location?.timezone ?? null,
      status: event.status,
      reviewNote: event.reviewNote ?? null,
      logo: event.logo?.url ?? null,
      location: event.location?.location ?? null,
      createdAt: event.createdAt.toISOString(),
      updatedAt: event.updatedAt.toISOString(),
    }));
  }

  /**
   * This method retrieves events associated with a specific member.
   * @param member The member object, including the member UID
   * @param locationUid The unique identifier of the event location
   * @returns An array of event objects where the member is a guest
   *   - Throws errors if there are issues with the query, including validation or database errors.
   */
  async getPLEventsByMemberAndLocation(member: Member, locationUid: string): Promise<PLEvent[]> {
    try {
      const events = await this.prisma.pLEvent.findMany({
        where: {
          locationUid,
          ...VISIBLE_PL_EVENT_WHERE,
          eventGuests: {
            some: {
              memberUid: member?.uid
            }
          }
        }
      });
      return withoutPrivateEventFields(events);
    } catch (err) {
      return this.handleErrors(err);
    }
  }

  /**
   * The events list (`GET /v1/irl/events`): approved events, earliest first, with search, filters and paging. Three
   * queries for a page whatever its size: the events with their count, one guest query for every card's going count
   * and faces, and (for a signed-in viewer) the events of the page they go to. LAB-3637 adds one members query and one
   * teams query for the host matches of the whole page (none when no event of the page has a host name).
   */
  async listPLEvents(options: EventListOptions, viewer: { uid: string } | null): Promise<ResponsePLEventList> {
    const where = eventListWhere(options, new Date(), viewer?.uid ?? null);
    const [events, total] = await Promise.all([
      // pl-event-visibility: `where` comes from eventListWhere, which starts from VISIBLE_PL_EVENT_WHERE.
      this.prisma.pLEvent.findMany({
        where,
        select: EVENT_LIST_SELECT,
        orderBy: [{ startDate: 'asc' }, { uid: 'asc' }],
        skip: (options.page - 1) * options.limit,
        take: options.limit,
      }),
      // pl-event-visibility: the same `where` as the list above.
      this.prisma.pLEvent.count({ where }),
    ]);

    const eventUids = events.map((event) => event.uid);
    const counted = events.filter((event) => !listHidesAttendance(event)).map((event) => event.uid);
    const [guestRows, viewerRows, hostMatches] = await Promise.all([
      counted.length ? this.prisma.pLEventGuest.findMany(eventListGuestsFindArgs(counted)) : Promise.resolve([]),
      viewer && eventUids.length
        ? this.prisma.pLEventGuest.findMany({
            where: { memberUid: viewer.uid, eventUid: { in: eventUids } },
            distinct: ['eventUid'],
            select: { eventUid: true },
          })
        : Promise.resolve([]),
      // LAB-3637: one members query and one teams query for every host and co-host of the page (LAB-3655: saved
      // links and names together).
      HostMatcher.resolve(
        this.prisma,
        events.flatMap((event) =>
          hostRefsList(eventHostRefs(assembleEventDetails(event.additionalInfo, event), event.privateDetails))
        )
      ),
    ]);
    const attendance = attendanceByEvent(guestRows);
    const going = new Set(viewerRows.map((row) => row.eventUid));

    return {
      page: options.page,
      limit: options.limit,
      total,
      items: events.map((event) =>
        toEventListItem(event, attendance.get(event.uid), going.has(event.uid), hostMatches)
      ),
    };
  }

  async getUpcomingPLEvents(options: UpcomingEventsOptions = {}): Promise<ResponseUpcomingEvents[]> {
    return (await this.listUpcomingPLEvents(options)).items;
  }

  /**
   * Upcoming IRL events. With no options: every event that hasn't started, `startDate` descending (the member page's
   * widget relies on this). `days`, `limit` and `sort: 'soonest'` narrow it for Home's events rail (LAB-3071); `total`
   * counts every event in the window, before `limit`.
   */
  async listUpcomingPLEvents(
    options: UpcomingEventsOptions = {},
  ): Promise<{ items: ResponseUpcomingEvents[]; total: number }> {
    try {
      const { where, orderBy, take } = upcomingEventsFindArgs(options, new Date());
      const [events, total] = await Promise.all([
        // pl-event-visibility: `where` comes from upcomingEventsFindArgs, which applies VISIBLE_PL_EVENT_WHERE.
        this.prisma.pLEvent.findMany({
          where,
          select: {
            uid: true,
            name: true,
            externalId: true,
            locationUid: true,
            websiteURL: true,
            type: true,
            accessOption: true,
            startDate: true,
            endDate: true,
            timezone: true,
            logo: {
              select: {
                url: true,
              },
            },
            location: {
              select: {
                location: true,
                flag: true,
                timezone: true,
              },
            },
          },
          orderBy,
          ...(take ? { take } : {}),
        }),
        // pl-event-visibility: the same `where` as the list above.
        take ? this.prisma.pLEvent.count({ where }) : Promise.resolve(undefined),
      ]);

      // LAB-3271: the drawer's going count for each card, in one query.
      const counted = countableUpcomingEventUids(events);
      const goingGroups = counted.length
        ? await this.prisma.pLEventGuest.groupBy({ by: ['eventUid', 'memberUid'], where: listedGuestsWhereIn(counted) })
        : [];
      const counts = goingCountsByEvent(goingGroups);
      const countedSet = new Set(counted);
      const items = events.map((event) =>
        toUpcomingEvent(event, countedSet.has(event.uid) ? counts.get(event.uid) ?? 0 : null)
      );
      return { items, total: total ?? items.length };
    } catch (err) {
      return this.handleErrors(err);
    }
  }

  /**
   * This method filters out private resources from an event's resources if the user is not logged in.
   * @param plEvent The event object containing the resources array
   * @param isUserLoggedIn A boolean indicating whether the user is logged in
   * @returns The event object with private resources removed for non-logged-in users
   */
  filterPrivateResources(plEvent: PLEvent, isUserLoggedIn: boolean) {
    if (plEvent?.resources && plEvent?.resources.length && !isUserLoggedIn) {
      plEvent.resources = plEvent?.resources.filter((resource: any) => {
        return !resource.isPrivate
      });
    }
    return plEvent;
  };

  /**
   * This method handles errors that occur during database operations, specifically Prisma-related errors.
   * @param error The error object caught during operations
   * @param message Optional additional message to include in the exception
   *   - Throws specific exceptions like ConflictException for unique constraint violations, BadRequestException for foreign key or validation errors, and NotFoundException if an event is not found.
   */
  private handleErrors(error, message?): any {
    this.logger.error(error);
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      switch (error?.code) {
        case 'P2002':
          throw new ConflictException('Unique key constraint error on Event Guest:', error.message);
        case 'P2003':
          throw new BadRequestException('Foreign key constraint error on Event Guest', error.message);
        case 'P2025':
          throw new NotFoundException('Event is not found with uid:' + message);
        default:
          throw error;
      }
    } else if (error instanceof Prisma.PrismaClientValidationError) {

      throw new BadRequestException('Database field validation error on Event Guest', error.message);
    }
    throw error;
  };


  /**
   * This method construct the dynamic query to search the given text in either
   * by member name , project name or by team name from query params
   * This method builts a query to enable search by team name or member name.
   * @param query name of the team or member which is to be fetched
   * @returns Constructed query based on given text(name) input.
   */
  buildSearchFilter(query) {
    const { searchBy } = query;
    if (searchBy) {
      return {
        OR: [
          {
            member: {
              name: {
                contains: searchBy,
                mode: 'insensitive',
              },
            }
          },
          {
            member: {
              projectContributions: {
                some: {
                  project: {
                    name: {
                      contains: searchBy,
                      mode: 'insensitive',
                    },
                  },
                },
              },
            }
          },
          {
            team: {
              name: {
                contains: searchBy,
                mode: 'insensitive'
              }
            }
          },
        ]
      }
    }
    return {};
  };

  /**
   * Notifies subscribers about specific actions related to an entity.
   *
   * @param event - The event data containing information about the entity or action.
   * @param entityUid - The unique identifier of the entity being acted upon.
   * @param actionType - The type of action triggering the notification (e.g., "EVENT_ADDED").
   * @param requestorEmail - The email address of the user initiating the action, used to fetch additional details.
   */
  private async notifySubscribers(event, entityUid, actionType, requestorEmail) {
    const notification = await this.notificationService.getNotificationPayload(entityUid, actionType);
    switch (actionType) {
      case "EVENT_ADDED":
        const payload = this.buildEventAdditionPayload(event, notification, requestorEmail)
        await this.notificationService.sendNotification(await payload)
    }
  }

  /**
   * Constructs an event addition payload for notifications.
   *
   * @param event - The event data used to populate the notification payload.
   * @param notification - The base notification object to be augmented with additional information.
   * @param requestorEmail - The email address of the user who initiated the event addition, used to fetch requester details.
   * @returns The updated notification object with additional information about the source (requestor).
   */
  private async buildEventAdditionPayload(event, notification, requestorEmail) {
    const location = await this.locationService.findLocationByUid(event.locationUid)
    const requestor = await this.memberService.findMemberByEmail(requestorEmail);
    notification.additionalInfo = {
      eventName: event.name,
      startDate: event.startDate,
      eventDescription: event.description,
      sourceUid: requestor.uid,
      sourceName: requestor.name,
      venue: location
    }
    return notification;
  }


  /**
   * This method updates an event by its unique identifier.
   * @param uid - The unique identifier of the event to update.
   * @param event - The event data containing the updated information.
   * @param tx - The transaction object.
   * @returns The updated event object.
   */
  async updateEventByUid(uid: string, event: Prisma.PLEventUncheckedUpdateInput, tx?) {
    try {
      const updatedEvent = await (tx || this.prisma).pLEvent.update({
        where: { uid },
        data: event
      });
      await this.irlGatheringPushCandidatesService.refreshCandidatesForEvents([uid]);
      this.cacheService.reset({ service: 'PLEventGuest' });
      return updatedEvent;
    } catch (error) {
      this.handleErrors(error);
    }
  }

  /**
   * This method deletes an event by its unique identifier.
   * @param uid - The unique identifier of the event to delete.
   * @param tx - The transaction object.
   * @returns The deleted event object.
   */
  async deleteEventByUid(uid: string, tx?) {
    try {
      const deletedEvent = await (tx || this.prisma).pLEvent.update({
        where: { uid },
        data: {
          isDeleted: true
        }
      });
      await this.irlGatheringPushCandidatesService.refreshCandidatesForEvents([uid]);
      this.cacheService.reset({ service: 'PLEventGuest' });
      return deletedEvent;
    } catch (error) {
      this.handleErrors(error);
    }
  }
}

