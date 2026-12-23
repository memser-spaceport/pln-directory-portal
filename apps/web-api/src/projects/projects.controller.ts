import { Req, Controller, Body, Param, UsePipes, NotFoundException, UseGuards } from '@nestjs/common';
import { ApiParam } from '@nestjs/swagger';
import { Api, ApiDecorator, initNestServer } from '@ts-rest/nest';
import { ApiOkResponseFromZod } from '../decorators/api-response-from-zod';
import { ProjectsService } from './projects.service';
import { parseProjectBody } from './project-save-fields';
import { parseProjectStatusFilter } from './project-status-filter';
import { PrismaQueryBuilder } from '../utils/prisma-query-builder';
import { prismaQueryableFieldsFromZod } from '../utils/prisma-queryable-fields-from-zod';
import { apiProjects } from '../../../../libs/contracts/src/lib/contract-project';
import { CreateProjectDto, UpdateProjectDto } from 'libs/contracts/src/schema/project';
import { NoCache } from '../decorators/no-cache.decorator';
import { ResponseProjectWithRelationsSchema } from 'libs/contracts/src/schema';
import { ZodValidationPipe } from 'nestjs-zod';
import { UserTokenValidation } from '../guards/user-token-validation.guard';
import { OptionalUserTokenCheckGuard } from '../guards/user-token-check.guard';
import { isRequestAuthenticated, sanitizeMemberContactsForViewer } from '../members/member-contact-sanitizer';

const server = initNestServer(apiProjects);
type RouteShape = typeof server.routeShapes;

@Controller()
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  @Api(server.route.getProjectFilters)
  @NoCache()
  async getProjectFilters(@Req() req) {
    // return await this.projectsService.getProjectFilters();
    const queryableFields = prismaQueryableFieldsFromZod(ResponseProjectWithRelationsSchema);
    const builder = new PrismaQueryBuilder(queryableFields);
    const builtQuery = builder.build(req.query);
    const { focusAreas, tags, status }: any = req.query;
    if (tags) {
      delete builtQuery.where.tags;
    }
    delete builtQuery.where?.status;
    builtQuery.where = {
      AND: [
        {
          isDeleted: false,
        },
        builtQuery.where ? builtQuery.where : {},
        parseProjectStatusFilter(status),
        this.projectsService.buildFocusAreaFilters(focusAreas),
        this.projectsService.buildRecentProjectsFilter(req.query),
        this.projectsService.buildAskTagFilter(req.query),
        this.projectsService.buildTagFilter(tags),
      ],
    };
    return await this.projectsService.getProjectFilters(builtQuery);
  }

  @Api(server.route.createProject)
  @UseGuards(UserTokenValidation)
  async create(@Body() body: CreateProjectDto, @Req() request): Promise<any> {
    const data = parseProjectBody(CreateProjectDto, body);
    return await this.projectsService.createProject(data as any, request.userEmail);
  }

  @Api(server.route.modifyProject)
  @UseGuards(UserTokenValidation)
  update(@Param('uid') uid: string, @Body() body: UpdateProjectDto, @Req() request) {
    const data = parseProjectBody(UpdateProjectDto, body);
    return this.projectsService.updateProjectByUid(uid, data as any, request.userEmail);
  }

  @Api(server.route.getProjects)
  @ApiOkResponseFromZod(ResponseProjectWithRelationsSchema.array())
  @UseGuards(OptionalUserTokenCheckGuard)
  async findAll(@Req() req) {
    const queryableFields = prismaQueryableFieldsFromZod(ResponseProjectWithRelationsSchema);
    const builder = new PrismaQueryBuilder(queryableFields);
    const { focusAreas, tags, status, memberCollection, teamCollection }: any = req.query;
    const listQuery = { ...req.query };
    delete listQuery.memberCollection;
    delete listQuery.teamCollection;
    delete listQuery.status;
    const builtQuery = builder.build(listQuery);
    if (tags) {
      delete builtQuery.where.tags;
    }
    const memberProjects = await this.projectsService.memberSetProjectsWhere(memberCollection);
    const teamProjects = await this.projectsService.teamSetProjectsWhere(teamCollection);
    builtQuery.where = {
      AND: [
        {
          isDeleted: false,
        },
        builtQuery.where ? builtQuery.where : {},
        parseProjectStatusFilter(status),
        this.projectsService.buildFocusAreaFilters(focusAreas),
        this.projectsService.buildRecentProjectsFilter(req.query),
        this.projectsService.buildAskTagFilter(req.query),
        this.projectsService.buildTagFilter(tags),
        ...(memberProjects ? [memberProjects] : []),
        ...(teamProjects ? [teamProjects] : []),
      ],
    };
    const result = await this.projectsService.getProjects(builtQuery);
    return {
      ...result,
      projects: sanitizeMemberContactsForViewer(result?.projects, isRequestAuthenticated(req)),
    };
  }

  @Api(server.route.getProject)
  @ApiParam({ name: 'uid', type: 'string' })
  @ApiOkResponseFromZod(ResponseProjectWithRelationsSchema)
  @UseGuards(OptionalUserTokenCheckGuard)
  async findOne(@Req() request, @ApiDecorator() { params: { uid } }: RouteShape['getProject']) {
    const project = await this.projectsService.getProjectByUid(uid);
    if (!project || project.isDeleted) {
      throw new NotFoundException(`Project not found with uid: ${uid}.`);
    }
    return sanitizeMemberContactsForViewer(project, isRequestAuthenticated(request));
  }

  @Api(server.route.removeProject)
  @UsePipes(ZodValidationPipe)
  @UseGuards(UserTokenValidation)
  remove(@Param('uid') uid: string, @Req() request) {
    return this.projectsService.removeProjectByUid(uid, request.userEmail);
  }
}
