/**
 * The Candidates launch modal (LAB-3729) is shown only while this is `true`, in any letter case and spacing: SSM may
 * hold `True`. Read on each request, so a change needs no restart. Nothing else reads it: not the launch email run
 * (LAB-3728), not the audience rule, not who may open the Candidates page.
 */
export function isCandidatesLaunchModalEnabled(): boolean {
  return process.env.CANDIDATES_LAUNCH_MODAL_ENABLED?.trim().toLowerCase() === 'true';
}
