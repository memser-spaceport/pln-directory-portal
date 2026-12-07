/** Who to add and who to remove so that the team members going to an event become `wanted`. */
export function diffTeamEventAttendance(going: string[], wanted: string[]): { added: string[]; removed: string[] } {
  const goingSet = new Set(going);
  const wantedSet = new Set(wanted);
  return {
    added: wanted.filter((uid) => !goingSet.has(uid)),
    removed: going.filter((uid) => !wantedSet.has(uid)),
  };
}
