import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { z } from 'zod';
import * as contracts from 'libs/contracts/src/schema';
import { ResponseMemberWithRelationsSchema } from 'libs/contracts/src/schema';
import { buildQueryableFieldsFromZod, prismaQueryableFieldsFromZod } from './prisma-queryable-fields-from-zod';

const SRC = join(__dirname, '..');

/** The schema names every controller passes in, read from the source, so a new caller is covered too. */
function schemasInUse(): string[] {
  const names = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) {
        const source = readFileSync(path, 'utf8');
        for (const match of source.matchAll(/prismaQueryableFieldsFromZod\(\s*([^)]*?)\s*\)/g)) {
          names.add(match[1]);
        }
      }
    }
  };
  walk(SRC);
  names.delete('zodSchema: any');
  return [...names].sort();
}

describe('prismaQueryableFieldsFromZod (LAB-3824)', () => {
  const names = schemasInUse();

  it('finds the callers', () => {
    expect(names).toEqual(
      expect.arrayContaining(['ResponseMemberWithRelationsSchema', 'ResponseTeamWithRelationsSchema'])
    );
    expect(names.length).toBeGreaterThan(10);
  });

  it.each(names)('gives the same fields as a fresh build, on the first and on later calls: %s', (name) => {
    const schema = (contracts as Record<string, unknown>)[name];
    expect(schema).toBeDefined();
    const fresh = buildQueryableFieldsFromZod(schema);
    expect(Object.keys(fresh).length).toBeGreaterThan(0);
    for (let call = 0; call < 3; call++) {
      const cached = prismaQueryableFieldsFromZod(schema);
      // JSON too: the key order counts, and toEqual does not see it.
      expect(JSON.stringify(cached)).toBe(JSON.stringify(fresh));
      expect(cached).toEqual(fresh);
    }
  });

  it('builds the fields of a schema once', () => {
    const schema = z.object({ uid: z.string(), team: z.object({ name: z.string() }) });
    const shape = jest.spyOn(schema._def, 'shape');
    prismaQueryableFieldsFromZod(schema);
    const reads = shape.mock.calls.length;
    expect(reads).toBeGreaterThan(0);
    prismaQueryableFieldsFromZod(schema);
    prismaQueryableFieldsFromZod(schema);
    expect(shape.mock.calls.length).toBe(reads);
  });

  it('keeps two schemas apart', () => {
    expect(prismaQueryableFieldsFromZod(z.object({ a: z.string() }))).toEqual({ a: { _type: 'string' } });
    expect(prismaQueryableFieldsFromZod(z.object({ b: z.number() }))).toEqual({ b: { _type: 'number' } });
  });

  it('a field one caller removes or adds is not seen by the next caller', () => {
    const before = JSON.stringify(prismaQueryableFieldsFromZod(ResponseMemberWithRelationsSchema));
    const mine = prismaQueryableFieldsFromZod(ResponseMemberWithRelationsSchema) as Record<string, unknown>;
    // As MemberController does before it builds the query.
    delete mine.jobSearchStatus;
    delete mine.email;
    mine.extra = { _type: 'string' };
    expect(JSON.stringify(prismaQueryableFieldsFromZod(ResponseMemberWithRelationsSchema))).toBe(before);
    expect(JSON.parse(before)).toHaveProperty('email');
  });

  it('refuses a change inside a nested field, which all callers share', () => {
    const fields = prismaQueryableFieldsFromZod(z.object({ team: z.object({ name: z.string() }) })) as any;
    expect(() => {
      delete fields.team.name;
    }).toThrow(TypeError);
    expect(() => {
      fields.team.name._type = 'number';
    }).toThrow(TypeError);
  });
});
