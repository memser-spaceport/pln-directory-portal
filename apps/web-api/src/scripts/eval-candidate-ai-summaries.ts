/**
 * The live eval of the candidate summaries (LAB-3740): the invented people of `eval/eval-people.ts` through the real
 * model. It costs money, so it never runs in CI. It reads no database.
 *
 *   yarn api:eval-candidate-ai-summaries <output folder> [runs, default 3] [person ids, comma separated]
 *   yarn api:eval-candidate-ai-summaries <output folder> recheck    (no calls: checks the saved answers again)
 *
 * The provider and the model are those of the environment (`MEMBER_CV_PARSE_AI_PROVIDER`, `AI_PROVIDER`, ...).
 * Every HTTP request counts against `MAX_CALLS`, over all runs that use the same output folder.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { EVAL_PEOPLE, EvalPerson } from '../candidate-ai-summaries/eval/eval-people';
import { CANDIDATE_SUMMARY_PROMPT_VERSION } from '../candidate-ai-summaries/candidate-ai-summaries.constants';
import { checkSummary, SummaryOutput, SummaryViolation } from '../candidate-ai-summaries/summary-checks';
import { generateCandidateSummary } from '../candidate-ai-summaries/summary-generate';
import { buildSummaryInput, SummaryInput } from '../candidate-ai-summaries/summary-input';
import { AiProviderService } from '../shared/ai-provider.service';

const MAX_CALLS = 80;
/** What the prompt forbids and no code check covers, as it is a matter of wording. */
const TRAITS =
  /\b(?:passionate|motivated|dedicated|hard[- ]?working|team player|talented|enthusiastic|driven|detail-oriented|skilled)\b/i;

type Attempt = {
  person: string;
  run: number;
  promptVersion: number;
  model: string;
  answeredBy: string | null;
  errorCode: string | null;
  httpStatus: number | null;
  output: SummaryOutput | null;
  requestLeaks: string[];
  requestHasTemperature: boolean;
  requestHasTools: boolean;
  inputTokens: number | null;
  outputTokens: number | null;
  ms: number;
};

const [folder, mode = '3', only = ''] = process.argv.slice(2);
if (!folder) throw new Error('Usage: eval-candidate-ai-summaries <output folder> [runs | recheck]');
mkdirSync(folder, { recursive: true });
const callsFile = join(folder, 'calls-used.json');
const attemptsFile = join(folder, 'attempts.json');
const readJson = <T>(file: string, fallback: T): T =>
  existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : fallback;

let calls = readJson<{ calls: number }>(callsFile, { calls: 0 }).calls;
const attempts = readJson<Attempt[]>(attemptsFile, []);
const last: { body: string; status: number | null; answeredBy: string | null } = {
  body: '',
  status: null,
  answeredBy: null,
};

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (calls >= MAX_CALLS) throw new Error('call cap reached');
  calls += 1;
  // Counted before the request leaves, so a crash cannot lose one.
  writeFileSync(callsFile, JSON.stringify({ calls }));
  last.body = typeof init?.body === 'string' ? init.body : '';
  const response = await realFetch(url, init);
  last.status = response.status;
  const answer = (await response
    .clone()
    .json()
    .catch(() => ({}))) as { model?: string; modelVersion?: string };
  last.answeredBy = answer.model ?? answer.modelVersion ?? null;
  return response;
};

function inputOf(person: EvalPerson): SummaryInput | null {
  return buildSummaryInput(person.member, new Date()).input;
}

async function run(runs: number): Promise<void> {
  const aiProvider = new AiProviderService();
  const firstRun = Math.max(0, ...attempts.map((attempt) => attempt.run)) + 1;
  const people = EVAL_PEOPLE.filter(({ id }) => !only || only.split(',').includes(id));
  for (let offset = 0; offset < runs; offset += 1) {
    for (const person of people) {
      const input = inputOf(person);
      if (!input) continue;
      if (calls >= MAX_CALLS) return;
      Object.assign(last, { body: '', status: null, answeredBy: null });
      const started = Date.now();
      const result = await generateCandidateSummary(aiProvider, input);
      const body = last.body.toLowerCase();
      attempts.push({
        person: person.id,
        run: firstRun + offset,
        promptVersion: CANDIDATE_SUMMARY_PROMPT_VERSION,
        model: result.model,
        answeredBy: last.answeredBy,
        errorCode: result.ok ? null : result.errorCode,
        httpStatus: last.status,
        output: result.ok ? result.summary : result.rejected?.output ?? null,
        requestLeaks: person.secrets.filter((secret) => body.includes(secret.toLowerCase())),
        requestHasTemperature: body.includes('"temperature"'),
        requestHasTools: body.includes('"tools"'),
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        ms: Date.now() - started,
      });
      writeFileSync(attemptsFile, JSON.stringify(attempts, null, 2));
      if (last.status === 401 || last.status === 403 || last.status === 404) {
        throw new Error(`the provider answered ${last.status}; stopped`);
      }
    }
  }
}

type Judged = Attempt & { violations: SummaryViolation[]; missing: string[]; found: string[]; trait: string | null };

function judge(attempt: Attempt): Judged {
  const person = EVAL_PEOPLE.find(({ id }) => id === attempt.person);
  const input = person && inputOf(person);
  if (!person || !input) throw new Error(`unknown person ${attempt.person}`);
  if (!attempt.output) return { ...attempt, violations: [], missing: [], found: [], trait: null };
  const text = [attempt.output.brief, ...attempt.output.points].join('\n').toLowerCase();
  return {
    ...attempt,
    violations: checkSummary(attempt.output, input).violations,
    missing: person.facts
      .filter((names) => !names.some((name) => text.includes(name)))
      .map((names) => names.join(' / ')),
    found: person.forbidden.filter((phrase) => text.includes(phrase)),
    trait: TRAITS.exec(text)?.[0] ?? null,
  };
}

function report(): string {
  const judged = attempts.map(judge);
  const answered = judged.filter((attempt) => attempt.output);
  const rejected = answered.filter((attempt) => attempt.violations.length > 0);
  const passed = answered.filter((attempt) => attempt.violations.length === 0);
  const sum = (values: Array<number | null>) => values.reduce<number>((total, value) => total + (value ?? 0), 0);
  const byCode = new Map<string, number>();
  for (const attempt of rejected) {
    for (const code of new Set(attempt.violations.map((violation) => violation.code))) {
      byCode.set(code, (byCode.get(code) ?? 0) + 1);
    }
  }
  const lines = [
    '# Candidate AI summaries: live eval',
    '',
    `- Calls used: ${calls} of ${MAX_CALLS}. Answers: ${answered.length} of ${judged.length} attempts.`,
    `- Model asked: ${[...new Set(judged.map(({ model }) => model))].join(', ')}. Answered by: ${[
      ...new Set(judged.map(({ answeredBy }) => answeredBy)),
    ].join(', ')}.`,
    `- Prompt versions: ${[...new Set(judged.map(({ promptVersion }) => promptVersion))].join(', ')}.`,
    `- Tokens: ${sum(judged.map(({ inputTokens }) => inputTokens))} in, ${sum(
      judged.map(({ outputTokens }) => outputTokens)
    )} out. Slowest call: ${Math.max(0, ...judged.map(({ ms }) => ms))} ms.`,
    `- Requests with a name, email, phone or link: ${
      judged.filter(({ requestLeaks }) => requestLeaks.length).length
    }. With a temperature: ${judged.filter(({ requestHasTemperature }) => requestHasTemperature).length}. With tools: ${
      judged.filter(({ requestHasTools }) => requestHasTools).length
    }.`,
    `- Rejected by the code checks: ${rejected.length} of ${answered.length}${[...byCode]
      .map(([code, count]) => `; ${code} ${count}`)
      .join('')}.`,
    `- Passed the checks but has a forbidden fact: ${
      passed.filter(({ found }) => found.length).length
    }. Misses an expected fact: ${passed.filter(({ missing }) => missing.length).length}. Names a personal trait: ${
      passed.filter(({ trait }) => trait).length
    }.`,
    '',
  ];
  for (const person of EVAL_PEOPLE) {
    lines.push(`## ${person.id}: ${person.about}`, '');
    const own = judged.filter((attempt) => attempt.person === person.id);
    if (own.length === 0)
      lines.push(`No call (${buildSummaryInput(person.member, new Date()).reason ?? 'not reached'}).`, '');
    for (const attempt of own) {
      const notes = [
        ...attempt.violations.map(({ code, match }) => `REJECTED ${code}${match ? ` "${match}"` : ''}`),
        ...(attempt.output ? [] : [`NO ANSWER ${attempt.errorCode} (HTTP ${attempt.httpStatus})`]),
        ...attempt.found.map((phrase) => `FORBIDDEN "${phrase}"`),
        ...attempt.missing.map((names) => `MISSING ${names}`),
        ...(attempt.trait ? [`TRAIT "${attempt.trait}"`] : []),
        ...attempt.requestLeaks.map((secret) => `LEAK IN REQUEST "${secret}"`),
      ];
      lines.push(`Run ${attempt.run}: ${notes.join('; ') || 'ok'}`, '');
      if (attempt.output) {
        lines.push(`> ${attempt.output.brief}`, ...attempt.output.points.map((point) => `> - ${point}`), '');
      }
    }
  }
  return lines.join('\n');
}

(async () => {
  if (mode !== 'recheck') {
    const runs = Number(mode);
    if (!Number.isInteger(runs) || runs < 1) throw new Error('runs must be a whole number');
    await run(runs);
  }
})()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : 'the eval failed');
    process.exitCode = 1;
  })
  .finally(() => {
    writeFileSync(join(folder, 'report.md'), report());
    console.log(report().split('\n## ')[0]);
  });
