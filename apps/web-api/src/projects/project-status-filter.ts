import { BadRequestException } from '@nestjs/common';
import { Prisma, ProjectStatus } from '@prisma/client';

const toStatus = (value: unknown) => (typeof value === 'string' ? value.trim().toUpperCase() : null);
const isStatus = (value: string | null): value is ProjectStatus => !!value && value in ProjectStatus;

/** The `status` query param of the project lists: ACTIVE, INACTIVE or ALL in any case; no value means ALL. */
export function parseProjectStatusFilter(value: unknown): Prisma.ProjectWhereInput {
  if (value === undefined || value === '') return {};
  const status = toStatus(value);
  if (isStatus(status)) return { status };
  if (status === 'ALL') return {};
  throw new BadRequestException('status must be ACTIVE, INACTIVE or ALL');
}

/** The same filter for an endpoint that gets a page's raw URL params: a value it does not know adds no filter. */
export function lenientProjectStatusFilter(value: unknown): Prisma.ProjectWhereInput {
  const status = toStatus(value);
  return isStatus(status) ? { status } : {};
}
