import zodToJsonSchema from 'zod-to-json-schema';
import { PrismaQueryableFields } from './prisma-query-builder/prisma-fields';

/** The fields built for each schema. The keys are weak, so a schema made for one request does not stay in memory. */
const builtFields = new WeakMap<object, PrismaQueryableFields>();

/**
 * Helper method to easily convert zod schemas
 * into Prisma Query Builder fields configuration.
 *
 * The fields of a schema are built once (LAB-3824): building them was a large part of the CPU of a member or team
 * read. Every call returns its own top level, so a caller may delete or add fields. The nested fields are shared by
 * all callers and frozen.
 *
 * @param zodSchema
 * @returns PrismaQueryableFields
 */
export const prismaQueryableFieldsFromZod = (zodSchema: any): PrismaQueryableFields => {
  let fields = builtFields.get(zodSchema);
  if (!fields) {
    fields = deepFreeze(buildQueryableFieldsFromZod(zodSchema));
    builtFields.set(zodSchema, fields);
  }
  return { ...fields };
};

function deepFreeze<T extends object>(value: T): T {
  Object.values(value).forEach((child) => {
    if (typeof child === 'object' && child !== null) deepFreeze(child);
  });
  return Object.freeze(value);
}

/** Builds the fields from scratch. Use `prismaQueryableFieldsFromZod`; this one is exported for its test. */
export const buildQueryableFieldsFromZod = (zodSchema: any): PrismaQueryableFields => {
  // Generate JSON Schema from Zod schema:
  const jsonSchema = zodToJsonSchema(zodSchema, {
    // Disable schema references as they bring unnecessary complexity:
    $refStrategy: 'none',
  }) as any;

  // Get field options from each property:
  const getQueryableFieldOptions = (properties) => {
    // Handle null/undefined properties
    if (!properties || typeof properties !== 'object') {
      return {};
    }

    return Object.entries(properties).reduce((allFields, [field, options]: [string, any]) => {
      const type =
        options?.type ||
        options?.anyOf?.find((schema) => 'type' in schema && schema.type !== 'null')?.type ||
        options?.anyOf?.[0]?.anyOf.find((schema) => 'type' in schema)?.type;
      const isNullable = 'anyOf' in options && options.anyOf.some((any) => any?.type === 'null');
      const isNested = ['object', 'array'].includes(options.type);
      const hasMany = isNested && options.type === 'array';

      // Get nested properties with null checks
      const nestedProperties = hasMany ? options.items?.properties : options.properties;
      const nestedFields = isNested ? getQueryableFieldOptions(nestedProperties) : {};

      return {
        ...allFields,
        [field]: {
          ...(type && !isNested && { _type: type }),
          ...(isNullable && { _nullable: true }),
          ...(hasMany && { _many: true }),
          ...nestedFields,
        },
      };
    }, {});
  };

  return getQueryableFieldOptions(jsonSchema?.properties);
};
