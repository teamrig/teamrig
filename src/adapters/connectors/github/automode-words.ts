/**
 * How the auto-mode lines name GitHub as the team's code host: its name, the config key listing the repositories its
 * commands write on, and the login its CLI keeps on this machine, which the team's writes never use. The lines in
 * src/automode take these words through the composition, so the core text names no host.
 */
export const automodeWords = {
  name: 'GitHub',
  reposKey: 'github.repos',
  machineLogin: "this machine's gh login",
} as const;
