import { intInRange, isTrue } from '../team-closure-review/team-closure-config';

export const DEFAULT_AUTO_CLOSE_MIN_SCORE = 80;

/** Automatic closing of projects with a high inactivity score. Off unless "true". */
export const isProjectAutoCloseEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  isTrue(env.PROJECT_ACTIVITY_AUTO_CLOSE_ENABLED);

/** The lowest score that closes a project automatically, 50-100. Any other value falls back to the default. */
export const projectAutoCloseMinScore = (env: NodeJS.ProcessEnv = process.env): number =>
  intInRange(env.PROJECT_ACTIVITY_AUTO_CLOSE_MIN_SCORE, DEFAULT_AUTO_CLOSE_MIN_SCORE, 50, 100);
