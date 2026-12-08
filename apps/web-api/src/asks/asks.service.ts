import { Injectable, NotFoundException } from '@nestjs/common';
import { Ask, Prisma, Team } from '@prisma/client';
import { PrismaService } from '../shared/prisma.service';
import { LogService } from '../shared/log.service';

@Injectable()
export class AskService {
  constructor(private readonly prisma: PrismaService, private readonly logger: LogService) {}

  /**
   * Formats the ask tags into a structured format with counts.
   *
   * @param {Array<{tags: string[]}>} askTags - Array of objects containing tags arrays
   * @returns {Array<{tag: string, count: number}>} Array of objects with tag name and count
   */
  formatAskFilterResponse(askTags: { tags: string[] }[]): { tag: string; count: number }[] {
    const tagCounts = askTags
      .flatMap((item) => item.tags)
      .reduce((acc, tag) => {
        acc[tag] = (acc[tag] || 0) + 1;
        return acc;
      }, {} as Record<string, number>);
    return Object.entries(tagCounts).map(([tag, count]) => ({ tag, count }));
  }

  /**
   * Finds a single ask by its unique identifier.
   *
   * @param {string} uid - The unique identifier of the ask to find.
   * @param {Prisma.AskInclude} [include] - Optional Prisma include options.
   * @returns {Promise<Ask & { team?: Team }>} A Promise that resolves to the found ask with its associated team.
   */
  async findOne(uid: string, include?: Prisma.AskInclude): Promise<Ask & { team?: Team }> {
    try {
      const result = await this.prisma.ask.findUnique({
        where: { uid },
        include,
      });

      if (!result) {
        throw new NotFoundException(`Ask with uid ${uid} not found`);
      }

      return result;
    } catch (error) {
      this.logger.error(`Error fetching ask with uid ${uid}`, error);
      throw error;
    }
  }
}
