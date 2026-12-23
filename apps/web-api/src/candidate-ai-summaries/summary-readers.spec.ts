import * as fs from 'fs';
import * as path from 'path';
import { Prisma } from '@prisma/client';

/**
 * LAB-3740: only the leads who can open the Candidates page may read a summary. It must be in no member, search, CV
 * import, MCP or LabOS agent response. A summary is reached by the table or by the relation on Member, so this pins
 * every file that names one of them.
 */
const SRC = path.resolve(__dirname, '..');
const CONTRACTS = path.resolve(__dirname, '../../../../libs/contracts/src');

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [full] : [];
  });
}

const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const filesNaming = (root: string, pattern: RegExp) =>
  sourceFiles(root)
    .filter((file) => pattern.test(stripComments(fs.readFileSync(file, 'utf-8'))))
    .map((file) => path.relative(root, file).split(path.sep).join('/'))
    .filter((file) => !file.startsWith('candidate-ai-summaries/'))
    .sort();

describe('who can read a candidate summary', () => {
  it('only the Candidates list reads it; the CV import only deletes it', () => {
    expect(filesNaming(SRC, /\b(aiSummary|memberAiSummary|MemberAiSummary)\b/)).toEqual([
      'candidate-pool/candidate-pool.service.ts',
      'member-cv-imports/member-cv-imports.service.ts',
      // Specs only: the fake database.
      'pl-events/fixtures/in-memory-prisma.ts',
      // Its own `aiSummary` of a team's activity.
      'team-activity-scorecard/team-activity-scorecard.service.ts',
    ]);
    const cvImports = stripComments(
      fs.readFileSync(path.join(SRC, 'member-cv-imports/member-cv-imports.service.ts'), 'utf-8')
    );
    expect(cvImports.match(/\b(aiSummary|memberAiSummary|MemberAiSummary)\b[.\w]*/g)).toEqual([
      'memberAiSummary.deleteMany',
    ]);
  });

  it('only the Candidates contract has it, so `GET /v1/members` cannot be asked for it', () => {
    expect(filesNaming(CONTRACTS, /\b(aiSummary|memberAiSummary|MemberAiSummary)\b/)).toEqual([
      'schema/candidate-pool.ts',
    ]);
  });

  it('nothing but the Candidates controller calls the list that returns it', () => {
    expect(filesNaming(SRC, /\bcandidatePool(Service)?\.list\(/)).toEqual([
      'candidate-pool/candidate-pool.controller.ts',
    ]);
  });

  it('is a relation and no column of Member, so a member read without a select leaves it out', () => {
    const member = Prisma.dmmf.datamodel.models.find((model) => model.name === 'Member');
    const fields = member?.fields.filter((field) => /summary/i.test(field.name)) ?? [];
    expect(fields.map(({ name, kind }) => [name, kind])).toEqual([
      ['aiSummary', 'object'],
      ['aiSummaryCalls', 'object'],
    ]);
  });
});
