import { QueryString } from './query-string';
import { PrismaQuery } from './prisma-query';
import { FilterFactory } from './filter/filter-factory';
import { OptionsCollection } from './filter/options/container';
import { ConfigProfile } from './profile/config-profile';
import { loadProfile } from './profile/loader';
import { PrismaQueryableFields } from './prisma-fields';
import { OrderOption } from './filter/options/order-option';
import { OrderChildrenOption } from './filter/options/order-children-option';
import { DistinctOption } from './filter/options/distinct-option';
import { APPLICATION_ADDRESS_FIELDS } from '../../teams/application-addresses';

/**
 * Member contact fields. The API hides them from signed-out callers, so they must not be usable
 * in filters, ordering or distinct either: `email__startswith=a` changes who is returned, and
 * that gives the value away one character at a time. They can still be selected.
 */
const MEMBER_CONTACT_FIELDS = [
  'email',
  'githubHandler',
  'discordHandler',
  'telegramHandler',
  'telegramUid',
  'twitterHandler',
  'linkedinHandler',
  'blueskyHandler',
];
const MEMBER_HANDLE_FIELDS = MEMBER_CONTACT_FIELDS.filter((field) => field !== 'email');

/**
 * Drops the contact fields from every member in the tree, top level or behind a relation, and the application addresses
 * from every team (LAB-3818), for the same reason.
 */
export function withoutPrivateFields(fields: PrismaQueryableFields): PrismaQueryableFields {
  const isMember = 'email' in fields && MEMBER_HANDLE_FIELDS.some((field) => field in fields);
  return Object.entries(fields).reduce((kept, [name, options]) => {
    if ((isMember && MEMBER_CONTACT_FIELDS.includes(name)) || APPLICATION_ADDRESS_FIELDS.includes(name)) {
      return kept;
    }
    const isNested = typeof options === 'object' && options !== null && !Array.isArray(options);
    return { ...kept, [name]: isNested ? withoutPrivateFields(options as PrismaQueryableFields) : options };
  }, {} as PrismaQueryableFields);
}

export class PrismaQueryBuilder {
  private readonly profile: ConfigProfile;
  private readonly findOptions: OptionsCollection;
  private readonly filterFactory: FilterFactory;
  private readonly filterableFields: PrismaQueryableFields;
  private readonly selectableFields: PrismaQueryableFields;

  constructor(filterableFields: PrismaQueryableFields, profile?: 'enabled' | 'disabled' | ConfigProfile) {
    this.profile = loadProfile(profile);
    this.findOptions = new OptionsCollection();
    this.filterFactory = new FilterFactory();
    this.selectableFields = filterableFields;
    this.filterableFields = withoutPrivateFields(filterableFields);
  }

  public build(query: QueryString = {}): PrismaQuery {
    const prismaQuery: PrismaQuery = {};
    const requestQuery = { ...query };

    for (const option of this.findOptions.options) {
      const comparesValues =
        option instanceof OrderOption || option instanceof OrderChildrenOption || option instanceof DistinctOption;
      option.setOption(
        {
          source: requestQuery,
          target: prismaQuery,
          fields: comparesValues ? this.filterableFields : this.selectableFields,
        },
        this.profile
      );
    }

    for (const queryItem in requestQuery) {
      const filter = this.filterFactory.get({
        query: prismaQuery,
        key: queryItem,
        value: requestQuery[queryItem],
        fields: this.filterableFields,
      });
      if (filter) {
        filter.buildQuery();
      }
    }

    return prismaQuery;
  }
}
