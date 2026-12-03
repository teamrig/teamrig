/** The window of a team's own its tabs open in when `open.teamWindow` is on, apart from other teams' tabs (T1427). */
export function teamWindowOf(teamWindow, team) {
    return teamWindow ? `teamrig-${team}` : undefined;
}
