import {
  BadRequestException,
  CACHE_MANAGER,
  Controller,
  HttpException,
  HttpStatus,
  Inject,
  Req,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common';
import { Cache } from 'cache-manager';
import { Api, initNestServer } from '@ts-rest/nest';
import { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { ZodError, ZodType } from 'zod';
import { apiJobOpenings } from 'libs/contracts/src/lib/contract-job-openings';
import { CreateJobApplicationSchema, JobBoardSignUpSchema } from 'libs/contracts/src/schema/job-application';
import {
  JobsListQueryParams,
  MarkJobInterestSchema,
  MarkTeamInterestSchema,
} from 'libs/contracts/src/schema/job-opening';
import {
  CreateJobSubmissionSchema,
  JobSubmissionListQuerySchema,
  PatchJobSubmissionSchema,
  SetJobInactiveSchema,
} from 'libs/contracts/src/schema/job-opening-submission';
import { CreateJobReferralSchema, JobReferralDraftQuerySchema } from 'libs/contracts/src/schema/job-referral';
import { NoCache } from '../decorators/no-cache.decorator';
import { UserAuthValidateGuard } from '../guards/user-auth-validate.guard';
import { JobOpeningsApplicationService } from './job-openings-application.service';
import { JobOpeningsForYouService } from './job-openings-for-you.service';
import { JobOpeningsInterestService } from './job-openings-interest.service';
import { JobOpeningSubmissionsService } from './job-opening-submissions.service';
import { JobOpeningsQueryService } from './job-openings-query.service';
import { JobOpeningsReferralService } from './job-openings-referral.service';
import { JobOpeningsSavedService } from './job-openings-saved.service';
import { JobOpeningsSignUpService } from './job-openings-sign-up.service';

const server = initNestServer(apiJobOpenings);

@Controller()
export class JobOpeningsController {
  constructor(
    private readonly jobOpeningsQueryService: JobOpeningsQueryService,
    private readonly jobOpeningsReferralService: JobOpeningsReferralService,
    private readonly jobOpeningsApplicationService: JobOpeningsApplicationService,
    private readonly jobOpeningsSignUpService: JobOpeningsSignUpService,
    private readonly jobOpeningsInterestService: JobOpeningsInterestService,
    private readonly jobOpeningsSavedService: JobOpeningsSavedService,
    private readonly jobOpeningsForYouService: JobOpeningsForYouService,
    private readonly jobOpeningSubmissionsService: JobOpeningSubmissionsService,
    @Inject(CACHE_MANAGER) private readonly cache: Cache
  ) {}

  @Api(server.route.getJobs)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async getJobs(@Req() request: Request & { userEmail?: string }) {
    const params = this.parse(JobsListQueryParams, request.query);
    return this.jobOpeningsQueryService.listJobOpenings(params, request.userEmail);
  }

  @Api(server.route.getForYouJobs)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async getForYouJobs(@Req() request: Request & { userEmail?: string }) {
    return this.jobOpeningsForYouService.listForYou(request.userEmail);
  }

  // Guarded since the facets learned the saved scope: the guard still admits a
  // tokenless GET, so an anonymous caller reads the board's facets as before.
  @Api(server.route.getJobFilters)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async getJobFilters(@Req() request: Request & { userEmail?: string }) {
    const params = this.parse(JobsListQueryParams, request.query);
    return this.jobOpeningsQueryService.getFilters(params, request.userEmail);
  }

  @Api(server.route.getCrawlIndex)
  @NoCache()
  async getCrawlIndex() {
    return this.jobOpeningsQueryService.listCrawlIndex();
  }

  @Api(server.route.signUp)
  @NoCache()
  async signUp(@Req() request: Request) {
    const input = this.parse(JobBoardSignUpSchema, request.body);
    return this.jobOpeningsSignUpService.signUp(input);
  }

  @Api(server.route.getMyApplications)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async getMyApplications(@Req() request: Request & { userEmail?: string }) {
    return this.jobOpeningsApplicationService.listMine(request.userEmail);
  }

  @Api(server.route.applyToJob)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async applyToJob(@Req() request: Request & { userEmail?: string }) {
    const input = this.parse(CreateJobApplicationSchema, request.body);
    return this.jobOpeningsApplicationService.apply(request.params.uid, request.userEmail, input);
  }

  @Api(server.route.getReferralDraft)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async getReferralDraft(@Req() request: Request & { userEmail?: string }) {
    const query = this.parse(JobReferralDraftQuerySchema, request.query);
    return this.jobOpeningsReferralService.getReferralDraft(request.params.uid, request.userEmail, query);
  }

  @Api(server.route.referJob)
  @UseGuards(UserAuthValidateGuard)
  @Throttle(30, 3600)
  @NoCache()
  async referJob(@Req() request: Request & { userEmail?: string }) {
    const input = this.parse(CreateJobReferralSchema, request.body);
    // Per-member cap on top of the per-IP throttle: 10 sends per member per fixed hour.
    // ponytail: get/set is not atomic; concurrent bursts can overshoot slightly.
    const key = `job-referral-cap:${request.userEmail?.toLowerCase()}:${Math.floor(Date.now() / 3600000)}`;
    const count = Number((await this.cache.store.get(key)) ?? 0);
    if (count >= 10) {
      throw new HttpException('Too many requests. Please try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }
    await this.cache.store.set(key, count + 1, { ttl: 3600 });
    return this.jobOpeningsReferralService.referJob(request.params.uid, request.userEmail, input);
  }

  @Api(server.route.getMyInterests)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async getMyInterests(@Req() request: Request & { userEmail?: string }) {
    return this.jobOpeningsInterestService.listMine(request.userEmail);
  }

  @Api(server.route.getMySavedJobs)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async getMySavedJobs(@Req() request: Request & { userEmail?: string }) {
    return this.jobOpeningsSavedService.listMine(request.userEmail);
  }

  @Api(server.route.getSubmissionTeams)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async getSubmissionTeams(@Req() request: Request & { userEmail?: string }) {
    return this.jobOpeningSubmissionsService.listTeams(request.userEmail);
  }

  @Api(server.route.listSubmissions)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async listSubmissions(@Req() request: Request & { userEmail?: string }) {
    const query = this.parse(JobSubmissionListQuerySchema, request.query);
    return this.jobOpeningSubmissionsService.list(request.userEmail, query.page, query.limit, {
      status: query.status,
      teamUid: query.teamUid,
    });
  }

  @Api(server.route.createSubmission)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async createSubmission(@Req() request: Request & { userEmail?: string }) {
    const body = this.parseSubmission(CreateJobSubmissionSchema, request.body);
    return this.jobOpeningSubmissionsService.create(request.userEmail, body);
  }

  @Api(server.route.patchSubmission)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async patchSubmission(@Req() request: Request & { userEmail?: string }) {
    const body = this.parseSubmission(PatchJobSubmissionSchema, request.body);
    return this.jobOpeningSubmissionsService.patch(request.userEmail, request.params.uid, body);
  }

  @Api(server.route.getJob)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async getJob(@Req() request: Request & { userEmail?: string }) {
    return this.jobOpeningsQueryService.getJobOpening(request.params.uid, request.userEmail);
  }

  @Api(server.route.markJobInterest)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async markJobInterest(@Req() request: Request & { userEmail?: string }) {
    const input = this.parse(MarkJobInterestSchema, request.body ?? {});
    return this.jobOpeningsInterestService.markInterest(request.params.uid, request.userEmail, input);
  }

  @Api(server.route.removeJobInterest)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async removeJobInterest(@Req() request: Request & { userEmail?: string }) {
    return this.jobOpeningsInterestService.removeInterest(request.params.uid, request.userEmail);
  }

  @Api(server.route.saveJob)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async saveJob(@Req() request: Request & { userEmail?: string }) {
    return this.jobOpeningsSavedService.save(request.params.uid, request.userEmail);
  }

  @Api(server.route.unsaveJob)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async unsaveJob(@Req() request: Request & { userEmail?: string }) {
    return this.jobOpeningsSavedService.unsave(request.params.uid, request.userEmail);
  }

  @Api(server.route.setJobInactive)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async setJobInactive(@Req() request: Request & { userEmail?: string }) {
    const body = this.parseSubmission(SetJobInactiveSchema, request.body);
    return this.jobOpeningSubmissionsService.setInactive(request.userEmail, request.params.uid, body.inactive);
  }

  @Api(server.route.markTeamInterest)
  @UseGuards(UserAuthValidateGuard)
  @NoCache()
  async markTeamInterest(@Req() request: Request & { userEmail?: string }) {
    const input = this.parse(MarkTeamInterestSchema, request.body ?? {});
    return this.jobOpeningsInterestService.markTeamInterest(request.params.uid, request.userEmail, input);
  }

  // Schema.parse() throws a raw ZodError, which the global exception filter
  // doesn't recognize as an HttpException — it falls through to a generic
  // 500 instead of a 400. Route contract-schema parsing through here so
  // invalid input surfaces as a proper 400.
  private parse<T>(schema: ZodType<T, any, any>, data: unknown): T {
    return this.parseWith(schema, data, (message) => new BadRequestException(message));
  }

  private parseSubmission<T>(schema: ZodType<T, any, any>, data: unknown): T {
    return this.parseWith(schema, data, (message) => new UnprocessableEntityException(message));
  }

  private parseWith<T>(
    schema: ZodType<T, any, any>,
    data: unknown,
    toError: (message: string) => BadRequestException | UnprocessableEntityException
  ): T {
    try {
      return schema.parse(data);
    } catch (err) {
      if (err instanceof ZodError) {
        throw toError(err.errors.map((e) => `${e.path.join('.')}: ${e.message}`).join('; '));
      }
      throw err;
    }
  }
}
