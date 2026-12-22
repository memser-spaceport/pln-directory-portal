/**
 * The Candidates launch modal (LAB-3729) is shown only while this is `true`, in any letter case and spacing: SSM may
 * hold `True`. Read on each request, but a deployed service gets a new value only with a backend redeploy. Nothing
 * else reads it: not the launch email run (LAB-3728), not the audience rule, not who may open the Candidates page.
 */
export function isCandidatesLaunchModalEnabled(): boolean {
  return process.env.CANDIDATES_LAUNCH_MODAL_ENABLED?.trim().toLowerCase() === 'true';
}
