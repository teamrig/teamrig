import { execFile, execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { freemem, totalmem } from 'node:os';
import { treeOf, wholeNumberLines, type ProcessLink } from './processes.ts';

const MB = 2 ** 20;

/** Bytes a process list may print: a host with thousands of processes stays far under it. */
const LIST_MAX_BUFFER = 16 * MB;

/** One process as the host lists it: its id, its parent's and its working set (resident memory), in bytes. */
export interface ProcessRow extends ProcessLink {
  readonly bytes: number;
  /** The bytes it has committed (its private bytes, what it adds to the commit charge), where the host says (Windows). */
  readonly committed?: number;
  /**
   * The CPU time it has used since it started, kernel plus user, in ms, where the host says (Windows' Win32_Process,
   * `ps`'s `time`). A total, never a rate: two samples' difference is what it used between them.
   */
  readonly cpuMs?: number;
}

/**
 * The host's commit charge in MB: what its processes have committed, and the most it can commit (RAM plus page
 * files). On Linux the limit binds only under strict overcommit (`vm.overcommit_memory=2`), so use may pass it.
 */
export interface CommitCharge {
  readonly usedMb: number;
  readonly limitMb: number;
  /**
   * The most the limit can grow to, in MB, set when it can grow past `limitMb`: Windows grows a page file from its
   * initial size up to its maximum, as its volume's free space allows, once the charge nears the limit. A gate that
   * judged the charge against `limitMb` alone held every step on a host whose page file had room to grow (T5622).
   */
  readonly reachMb?: number;
}

/** The limit a commit charge is judged against: the most it can grow to, else the limit now. */
export function commitCeilingMb(charge: CommitCharge): number {
  return charge.reachMb ?? charge.limitMb;
}

/** The host's memory as a queued step reads it. */
export interface MemoryProbe {
  /** The memory the host can hand out now without paging, in MB (free plus standby on Windows, free plus inactive on macOS). */
  freeMb(): number;
  /** The host's RAM, in MB. */
  totalMb(): number;
  /** The host's processes now, the lister's own left out; undefined when they cannot be listed. */
  processes(): Promise<readonly ProcessRow[] | undefined>;
  /** The host's commit charge now; undefined where it cannot be read (neither Windows nor Linux, or a failed read). */
  commit(): Promise<CommitCharge | undefined>;
}

/** What a watch measured; a number is absent when nothing measured it (sampling off, or no process list). */
export interface MemoryPeaks {
  /** The most the watched process tree held at once, in MB. */
  readonly peakTreeMb?: number;
  /** The least free memory the host had while it was watched, in MB. */
  readonly lowFreeMb?: number;
  /** The host's free memory when the watch began, in MB: less `lowFreeMb`, what the host lost while the step ran. */
  readonly startFreeMb?: number;
  /**
   * The CPU time the watched tree used, in ms: each process's most seen, summed. A lower bound, as a process that
   * started and ended between two samples, and what one used after its last sample, are missed.
   */
  readonly cpuMs?: number;
}

/** A running watch; `stop` waits for a sample in flight and returns the peaks. */
export interface MemoryWatch {
  stop(): Promise<MemoryPeaks>;
}

/** One program's memory across its processes: its name as the host lists it (`.exe` left out), in MB. */
export interface MemoryHolder {
  readonly name: string;
  readonly mb: number;
  readonly processes: number;
}

/** One process with the program it runs, where its list names one. */
export interface NamedProcessRow extends ProcessRow {
  readonly program?: string;
}

/** One process list read both ways: each process, and the programs by the memory they hold, most first. */
export interface ProcessesWithHolders {
  readonly rows: readonly ProcessRow[];
  readonly holders: readonly MemoryHolder[];
}

/** How many of the programs holding the most memory a refusal names. */
export const TOP_HOLDERS = 3;

/**
 * The process whose tree a watch samples, read at each sample: undefined while it has not started, so a step's own
 * process is watched once it runs and nothing is counted before (T4291).
 */
export type WatchRoot = () => number | undefined;

/** The host's memory: its probe, a watch of one process tree while a queued step runs, and who holds the most. */
export interface HostMemory extends MemoryProbe {
  /** Samples the tree of `root` (no tree while it reads undefined) and the host's free memory now and every `intervalMs` until stopped. */
  watch(root: WatchRoot, intervalMs: number): MemoryWatch;
  /**
   * The host's programs by the memory they hold, most first; undefined when they cannot be listed. A look of its own,
   * apart from the process list a watch samples, since only a refusal after a wait on memory asks it.
   */
  holders(): Promise<readonly MemoryHolder[] | undefined>;
  /**
   * The host's processes and its programs by memory held, from one list: for a reader that needs both, as each list of
   * every process costs the host seconds of CPU (T8494). The lister is left out of both; undefined when the list fails.
   */
  processesWithHolders(): Promise<ProcessesWithHolders | undefined>;
}

/** Calls `tick` every `ms` until the returned function is called. */
export type Every = (ms: number, tick: () => void) => () => void;

/** A timer that does not keep the process alive. */
export const nodeEvery: Every = (ms, tick) => {
  const timer = setInterval(tick, ms);
  timer.unref();
  return () => clearInterval(timer);
};

/** The MB the tree of `root` holds; 0 when `root` is not listed. */
export function treeMb(root: number, rows: readonly ProcessRow[]): number {
  return Math.round(treeOf(root, rows).reduce((total, row) => total + row.bytes, 0) / MB);
}

/** The MB the tree of `root` has committed; undefined when a process of it is listed without it (a `ps` list). */
export function treeCommittedMb(root: number, rows: readonly ProcessRow[]): number | undefined {
  let total = 0;
  for (const row of treeOf(root, rows)) {
    if (row.committed === undefined) {
      return undefined;
    }
    total += row.committed;
  }
  return Math.round(total / MB);
}

/** One process told from an ended one that had its id: its pid and, where the host says, when it started. */
function processKey(row: ProcessRow): string {
  return `${row.pid}@${row.startedMs ?? ''}`;
}

/**
 * The CPU time the tree of `root` used from the list `before` to the list `after`, in ms: each process of the tree in
 * `after` counts what it used since `before` listed it, all of its time when it started in between. A process that
 * ended in between is missed. Undefined when a process of it is listed without its CPU time.
 */
export function treeCpuDeltaMs(root: number, before: readonly ProcessRow[], after: readonly ProcessRow[]): number | undefined {
  const earlier = new Map(before.map((row) => [processKey(row), row.cpuMs ?? 0]));
  let total = 0;
  for (const row of treeOf(root, after)) {
    if (row.cpuMs === undefined) {
      return undefined;
    }
    total += Math.max(0, row.cpuMs - (earlier.get(processKey(row)) ?? 0));
  }
  return total;
}

/**
 * Watches the tree of `root`: a sample now and every `intervalMs`, a tick skipped while the last sample still runs
 * (a slow process list never piles up), and one last look at free memory when stopped. While `root` reads undefined,
 * a sample reads only free memory, as no tree is the step's yet.
 */
export function watchMemory(probe: MemoryProbe, root: WatchRoot, intervalMs: number, every: Every): MemoryWatch {
  let peakTreeMb: number | undefined;
  // Keyed by pid and start: a pid the host reuses for a new process of the tree is another process, its time its own.
  const cpuByProcess = new Map<string, number>();
  const startFreeMb = probe.freeMb();
  let lowFreeMb = startFreeMb;
  let inFlight: Promise<void> | undefined;
  const sample = async (): Promise<void> => {
    lowFreeMb = Math.min(lowFreeMb, probe.freeMb());
    const pid = root();
    if (pid === undefined) {
      return;
    }
    const rows = await probe.processes();
    if (rows !== undefined) {
      peakTreeMb = Math.max(peakTreeMb ?? 0, treeMb(pid, rows));
      for (const row of treeOf(pid, rows)) {
        if (row.cpuMs !== undefined) {
          const key = processKey(row);
          cpuByProcess.set(key, Math.max(cpuByProcess.get(key) ?? 0, row.cpuMs));
        }
      }
    }
  };
  const tick = (): void => {
    if (inFlight === undefined) {
      inFlight = sample().finally(() => {
        inFlight = undefined;
      });
    }
  };
  tick();
  const cancel = every(intervalMs, tick);
  return {
    async stop() {
      cancel();
      await inFlight;
      lowFreeMb = Math.min(lowFreeMb, probe.freeMb());
      const cpu = cpuByProcess.size === 0 ? {} : { cpuMs: [...cpuByProcess.values()].reduce((total, ms) => total + ms, 0) };
      return peakTreeMb === undefined ? { lowFreeMb, startFreeMb, ...cpu } : { peakTreeMb, lowFreeMb, startFreeMb, ...cpu };
    },
  };
}

/**
 * Rows of `<pid>,<parent>,<bytes>[,<started ms>[,<committed bytes>[,<cpu ms>]]]` lines; a line that is not three to
 * six whole numbers is left out.
 */
export function parseProcessRows(text: string): ProcessRow[] {
  return wholeNumberLines(text, [3, 4, 5, 6]).flatMap(([pid, parent, bytes, startedMs, committed, cpuMs]): ProcessRow[] => {
    if (pid === undefined || parent === undefined || bytes === undefined) {
      return [];
    }
    return [
      {
        pid,
        parent,
        bytes,
        ...(startedMs === undefined ? {} : { startedMs }),
        ...(committed === undefined ? {} : { committed }),
        ...(cpuMs === undefined ? {} : { cpuMs }),
      },
    ];
  });
}

/**
 * `ps`'s `time` (CPU time) in ms: `[dd-]hh:mm:ss` on Linux, `[h:]m:ss.cc` on macOS, whose minutes may pass 59; and
 * its `etime` (time since the start), `[[dd-]hh:]mm:ss` on both; undefined when it is neither.
 */
export function psTimeMs(text: string): number | undefined {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)(?:\.(\d+))?$/.exec(text);
  if (match === null) {
    return undefined;
  }
  const [, days, hours, minutes, seconds, fraction] = match;
  const wholeSeconds = Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(minutes) * 60 + Number(seconds);
  return wholeSeconds * 1000 + (fraction === undefined ? 0 : Math.round(Number(`0.${fraction}`) * 1000));
}

/** Rows of `ps -o pid=,ppid=,rss=,time=` lines, the resident set in KB as printed; any other line is left out. */
export function parsePsRows(text: string): ProcessRow[] {
  return text.split(/\r?\n/).flatMap((line): ProcessRow[] => {
    const [pidText, parentText, rssText, timeText, ...rest] = line.trim().split(/\s+/);
    const [pid, parent, bytes] = [pidText, parentText, rssText].map(Number);
    const cpuMs = timeText === undefined ? undefined : psTimeMs(timeText);
    if (rest.length > 0 || pid === undefined || parent === undefined || bytes === undefined || cpuMs === undefined || ![pid, parent, bytes].every(Number.isSafeInteger)) {
      return [];
    }
    return [{ pid, parent, bytes, cpuMs }];
  });
}

/** A listed row with its memory in bytes, from the lister's unit (KB for `ps`). */
function inBytes<Row extends ProcessRow>(row: Row, bytesPerUnit: number): Row {
  const bytes = row.bytes * bytesPerUnit;
  return row.committed === undefined ? { ...row, bytes } : { ...row, bytes, committed: row.committed * bytesPerUnit };
}

/** Win32_OperatingSystem's `<total>,<free>` virtual memory in KB: the commit limit, and what is left of it. */
export function parseWindowsCommit(text: string): CommitCharge | undefined {
  const cells = text.trim().split(',').map(Number);
  const [limitKb, freeKb] = cells;
  if (cells.length !== 2 || limitKb === undefined || freeKb === undefined || !cells.every(Number.isSafeInteger) || limitKb === 0 || freeKb > limitKb) {
    return undefined;
  }
  return { usedMb: Math.round((limitKb - freeKb) / 1024), limitMb: Math.round(limitKb / 1024) };
}

/** One page file as the Windows commit report lists it, in MB; `maxMb` undefined when Windows manages its size. */
interface PageFileRow {
  readonly allocatedMb: number;
  readonly maxMb: number | undefined;
  readonly volumeFreeMb: number;
  readonly volumeMb: number;
}

/** A `page,<allocated>,<max | auto>,<volume free>,<volume size>` line, in MB; undefined when it is not one. */
function pageFileRowOf(line: string): PageFileRow | undefined {
  const [label, allocated, max, free, size, ...rest] = line.trim().split(',');
  if (label !== 'page' || allocated === undefined || max === undefined || free === undefined || size === undefined || rest.length > 0) {
    return undefined;
  }
  const numbers = [allocated, free, size, ...(max === 'auto' ? [] : [max])].map(Number);
  const [allocatedMb, volumeFreeMb, volumeMb, maxMb] = numbers;
  if (!numbers.every(Number.isSafeInteger) || numbers.some((value) => value < 0) || allocatedMb === undefined || volumeFreeMb === undefined || volumeMb === undefined) {
    return undefined;
  }
  return { allocatedMb, maxMb, volumeFreeMb, volumeMb };
}

/** The floor of a system-managed page file's maximum, in MB. */
const AUTO_PAGE_FILE_MIN_MB = 4096;

/**
 * The MB a page file can still grow by: up to its maximum, as far as its volume's free space reaches. A system-managed
 * one's maximum is Microsoft's rule: three times the RAM or 4 GB, whichever is more, at most an eighth of its volume.
 */
function pageFileGrowthMb(row: PageFileRow, ramMb: number): number {
  const maxMb = row.maxMb ?? Math.min(Math.max(3 * ramMb, AUTO_PAGE_FILE_MIN_MB), Math.floor(row.volumeMb / 8));
  return Math.max(0, Math.min(maxMb, row.allocatedMb + row.volumeFreeMb) - row.allocatedMb);
}

/**
 * The Windows commit report: Win32_OperatingSystem's `<total>,<free>` line (`parseWindowsCommit`), then a `page,…`
 * line per page file. The page files' room to grow sets `reachMb`; a damaged page line leaves it out, so the gate falls
 * back to the limit now rather than count room that may not be there.
 */
export function parseWindowsCommitReport(text: string, ramMb: number): CommitCharge | undefined {
  const [first, ...pages] = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  const charge = first === undefined ? undefined : parseWindowsCommit(first);
  if (charge === undefined) {
    return undefined;
  }
  let growthMb = 0;
  for (const line of pages) {
    const row = pageFileRowOf(line);
    if (row === undefined) {
      return charge;
    }
    growthMb += pageFileGrowthMb(row, ramMb);
  }
  return growthMb > 0 ? { ...charge, reachMb: charge.limitMb + growthMb } : charge;
}

/**
 * The PowerShell that prints the Windows commit report. A page file's maximum is `auto` when Windows manages every
 * page file or its setting's MaximumSize is 0, and its allocated size when no setting names it (it cannot grow);
 * PowerShell's `-eq` matches names case-blind, as Win32_PageFileUsage says `C:\` where the setting says `c:\`.
 */
export const WINDOWS_COMMIT_SCRIPT = [
  "$os = Get-CimInstance Win32_OperatingSystem; '{0},{1}' -f $os.TotalVirtualMemorySize,$os.FreeVirtualMemory",
  '$auto = (Get-CimInstance Win32_ComputerSystem).AutomaticManagedPagefile',
  '$settings = @(Get-CimInstance Win32_PageFileSetting)',
  'Get-CimInstance Win32_PageFileUsage | ForEach-Object {',
  '$name = $_.Name; $setting = @($settings | Where-Object { $_.Name -eq $name })[0]',
  "$max = if ($auto -or ($setting -and $setting.MaximumSize -eq 0)) { 'auto' } elseif ($setting) { $setting.MaximumSize } else { $_.AllocatedBaseSize }",
  `$disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$($name.Substring(0,2))'"`,
  "'page,{0},{1},{2},{3}' -f $_.AllocatedBaseSize,$max,[math]::Floor($disk.FreeSpace / 1MB),[math]::Floor($disk.Size / 1MB) }",
].join('; ');

/** `/proc/meminfo`'s Committed_AS (used) and CommitLimit, in kB; undefined unless both are there and the limit is not 0. */
export function parseMeminfoCommit(text: string): CommitCharge | undefined {
  const kbOf = (key: string): number | undefined => {
    const match = new RegExp(`^${key}:\\s+(\\d+) kB$`, 'm').exec(text);
    return match?.[1] === undefined ? undefined : Number(match[1]);
  };
  const usedKb = kbOf('Committed_AS');
  const limitKb = kbOf('CommitLimit');
  return usedKb === undefined || limitKb === undefined || limitKb === 0 ? undefined : { usedMb: Math.round(usedKb / 1024), limitMb: Math.round(limitKb / 1024) };
}

/** How a host lists its processes: the command, and its output as rows in bytes. */
export interface ListCommand<Row extends ProcessRow = ProcessRow> {
  readonly file: string;
  readonly args: readonly string[];
  rows(stdout: string): Row[];
}

/** The processes `command` lists, the lister and every process it started left out; undefined when it fails. */
function listedBy<Row extends ProcessRow>({ file, args, rows: rowsOf }: ListCommand<Row>): Promise<readonly Row[] | undefined> {
  return new Promise((resolve) => {
    const lister = execFile(file, args, { windowsHide: true, maxBuffer: LIST_MAX_BUFFER }, (error, stdout) => {
      if (error !== null) {
        resolve(undefined);
        return;
      }
      const rows = rowsOf(stdout);
      const own = new Set(lister.pid === undefined ? [] : treeOf(lister.pid, rows).map((row) => row.pid));
      resolve(rows.filter((row) => !own.has(row.pid)));
    });
  });
}

/** The PowerShell that prints a line per Win32_Process: `cells`, each an expression on `$_`, joined by commas. */
function windowsListScript(cells: readonly string[]): string {
  const format = cells.map((_, index) => `{${index}}`).join(',');
  return `Get-CimInstance Win32_Process | ForEach-Object { '${format}' -f ${cells.join(',')} }`;
}

/** The cells of a row `parseProcessRows` reads, in its order. */
const WINDOWS_ROW_CELLS: readonly string[] = [
  '$_.ProcessId',
  '$_.ParentProcessId',
  '$_.WorkingSetSize',
  '$(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 })',
  '$_.PrivatePageCount',
  '[long][math]::Floor(([double]$_.KernelModeTime + [double]$_.UserModeTime) / 10000)',
];

/** The arguments that run `script` in powershell.exe with no profile and no prompt. */
function powershellArgs(script: string): readonly string[] {
  return ['-NoProfile', '-NonInteractive', '-Command', script];
}

/**
 * Win32_Process lists every process with its parent, working set, start, private bytes (`PrivatePageCount`, in bytes
 * despite its name) and CPU time (KernelModeTime plus UserModeTime, in 100 ns units); `ps` prints the resident set in
 * KB and the CPU time, and has no column for what a process committed or when it started.
 */
function listCommand(platform: NodeJS.Platform): ListCommand {
  if (platform === 'win32') {
    return { file: 'powershell.exe', args: powershellArgs(windowsListScript(WINDOWS_ROW_CELLS)), rows: parseProcessRows };
  }
  return { file: 'ps', args: ['-A', '-o', 'pid=,ppid=,rss=,time='], rows: (stdout) => parsePsRows(stdout).map((row) => inBytes(row, 1024)) };
}

/** A `<memory> <name>` or `<memory>,<name>` line of a named process list. */
const HOLDER_LINE = /^\s*(\d+)(?:,|\s+)(.*\S)\s*$/;

/**
 * A process's program as a holder names it: the last part of a full path (`ps` on macOS prints one) and no `.exe`. A
 * name with a slash that is no path, such as Linux's `kworker/0:1`, stays whole.
 */
function programOf(shown: string, listed: ListedName): string {
  const started = listed === 'commandLine' ? (shown.split(/\s/)[0] ?? shown) : shown;
  const program = started.startsWith('/') ? started.slice(started.lastIndexOf('/') + 1) : started;
  return program.replace(/\.exe$/i, '');
}

/** What a named process list shows for a process: the program (`program`), or a command line whose first word is it. */
export type ListedName = 'program' | 'commandLine';

/** The memory one process holds, by its program. */
interface HeldMemory {
  readonly program: string;
  readonly bytes: number;
}

/** What each program of `held` holds across its processes, most first, then by name. */
function summedHolders(held: readonly HeldMemory[]): MemoryHolder[] {
  const sums = new Map<string, { readonly bytes: number; readonly processes: number }>();
  for (const { program, bytes } of held) {
    const sum = sums.get(program) ?? { bytes: 0, processes: 0 };
    sums.set(program, { bytes: sum.bytes + bytes, processes: sum.processes + 1 });
  }
  return [...sums]
    .map(([name, sum]) => ({ name, mb: Math.round(sum.bytes / MB), processes: sum.processes }))
    .sort((a, b) => b.mb - a.mb || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The programs a named process list holds memory in, most first (then by name), each process's memory, in the
 * lister's unit (`bytesPerUnit` bytes), summed by program; a line that is not a whole number and a name is left out.
 */
export function parseHolders(text: string, bytesPerUnit: number, listed: ListedName = 'program'): MemoryHolder[] {
  const held = text.split(/\r?\n/).flatMap((line): HeldMemory[] => {
    const match = HOLDER_LINE.exec(line);
    const amount = Number(match?.[1]);
    const shown = match?.[2];
    return shown === undefined || !Number.isSafeInteger(amount) ? [] : [{ program: programOf(shown, listed), bytes: amount * bytesPerUnit }];
  });
  return summedHolders(held);
}

/** `row` with the program `shown` names, alone when it names none; nothing when its numbers were damaged. */
function namedRow(row: ProcessRow | undefined, shown: string | undefined, listed: ListedName): NamedProcessRow[] {
  const name = shown?.trim() ?? '';
  if (row === undefined) {
    return [];
  }
  return [name === '' ? row : { ...row, program: programOf(name, listed) }];
}

/** A Windows line of a named list: the six numbers of a row, then the name, which may hold commas itself. */
const WINDOWS_NAMED_LINE = /^((?:[^,]*,){5}[^,]*)(?:,(.*))?$/;

/** Rows of `<the six numbers of parseProcessRows>,<name>` lines; a line with no name gives its row alone, a damaged one nothing. */
export function parseNamedProcessRows(text: string): NamedProcessRow[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const [, numbers = '', name] = WINDOWS_NAMED_LINE.exec(line) ?? [];
    return namedRow(parseProcessRows(numbers)[0], name, 'program');
  });
}

/** A `ps` line of a named list: the four cells of a row, then the name or command line, which may hold blanks. */
const PS_NAMED_LINE = /^\s*(\S+\s+\S+\s+\S+\s+\S+)(?:\s+(.*))?$/;

/** Rows of `ps -o pid=,ppid=,rss=,time=,<name>` lines, in KB as `parsePsRows` gives them; a line with no name gives its row alone, a damaged one nothing. */
export function parseNamedPsRows(text: string, listed: ListedName): NamedProcessRow[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const [, cells = '', name] = PS_NAMED_LINE.exec(line) ?? [];
    return namedRow(parsePsRows(cells)[0], name, listed);
  });
}

/** `listCommand` with each process's program as the last column, which alone may hold commas and blanks. */
export function namedRowsCommand(platform: NodeJS.Platform): ListCommand<NamedProcessRow> {
  if (platform === 'win32') {
    return { file: 'powershell.exe', args: powershellArgs(windowsListScript([...WINDOWS_ROW_CELLS, '$_.Name'])), rows: parseNamedProcessRows };
  }
  const { column, listed } = psNameColumn(platform);
  return {
    file: 'ps',
    args: ['-A', '-ww', '-o', `pid=,ppid=,rss=,time=,${column}`],
    rows: (stdout) => parseNamedPsRows(stdout, listed).map((row) => inBytes(row, 1024)),
  };
}

/** `listed` read both ways; a process its list names no program for is a row and no holder. */
export function withHolders(listed: readonly NamedProcessRow[]): ProcessesWithHolders {
  const held = listed.flatMap(({ program, bytes }): HeldMemory[] => (program === undefined ? [] : [{ program, bytes }]));
  return { rows: listed.map(({ program: _program, ...row }) => row), holders: summedHolders(held) };
}

/** `mb` as a person reads it: GB with one decimal from 1 GB, else MB. */
function sizeText(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
}

/** The first `count` of `holders` as a refusal names them, such as `top memory holders: vmmem 22.4 GB, msedge 20.9 GB in 35 processes`; undefined for none. */
export function holdersText(holders: readonly MemoryHolder[], count: number = TOP_HOLDERS): string | undefined {
  const named = holders.slice(0, count).map((holder) => `${holder.name} ${sizeText(holder.mb)}${holder.processes > 1 ? ` in ${holder.processes} processes` : ''}`);
  return named.length === 0 ? undefined : `top memory holders: ${named.join(', ')}`;
}

/** The `ps` column that names a process's program, and what it shows. */
function psNameColumn(platform: NodeJS.Platform): { readonly column: string; readonly listed: ListedName } {
  // Linux's comm is the main thread's name, which a program may set: Node 24 names its main thread MainThread, so
  // every node process would be listed as that. The command line's first word is the program as it was started.
  return platform === 'linux' ? { column: 'args=', listed: 'commandLine' } : { column: 'comm=', listed: 'program' };
}

/**
 * Lists every process's working set (resident memory) and program name: Win32_Process in bytes, `ps` in KB. Apart
 * from `listCommand`, whose whole-number lines every watch sample parses. `ps` gets `-ww`: a hook inherits Claude
 * Code's COLUMNS, and `ps` cuts its last column to that width even into a pipe, so a long program path lost its tail.
 */
export function namedListCommand(platform: NodeJS.Platform): {
  readonly file: string;
  readonly args: readonly string[];
  readonly bytesPerUnit: number;
  readonly listed: ListedName;
} {
  if (platform === 'win32') {
    return { file: 'powershell.exe', args: powershellArgs(windowsListScript(['$_.WorkingSetSize', '$_.Name'])), bytesPerUnit: 1, listed: 'program' };
  }
  const { column, listed } = psNameColumn(platform);
  return { file: 'ps', args: ['-A', '-ww', '-o', `rss=,${column}`], bytesPerUnit: 1024, listed };
}

/** The host's programs by the memory they hold; undefined when the list fails. The lister itself is counted: a few dozen MB. */
async function holdersOf(platform: NodeJS.Platform): Promise<readonly MemoryHolder[] | undefined> {
  const { file, args, bytesPerUnit, listed } = namedListCommand(platform);
  const text = await outputOf(file, args);
  return text === undefined ? undefined : parseHolders(text, bytesPerUnit, listed);
}

/** What `file` printed, or undefined when it failed. */
function outputOf(file: string, args: readonly string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, maxBuffer: LIST_MAX_BUFFER }, (error, stdout) => resolve(error === null ? stdout : undefined));
  });
}

/**
 * The commit charge: Win32_OperatingSystem and the page files' room to grow on Windows, `/proc/meminfo` on Linux
 * under strict overcommit (whose limit does not grow), nothing elsewhere.
 */
async function commitOf(platform: NodeJS.Platform): Promise<CommitCharge | undefined> {
  if (platform === 'win32') {
    const text = await outputOf('powershell.exe', powershellArgs(WINDOWS_COMMIT_SCRIPT));
    return text === undefined ? undefined : parseWindowsCommitReport(text, Math.round(totalmem() / MB));
  }
  if (platform !== 'linux') {
    return undefined;
  }
  try {
    return linuxCommitOf(await readFile('/proc/sys/vm/overcommit_memory', 'utf8'), await readFile('/proc/meminfo', 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Linux's commit charge, read only under strict overcommit (`vm.overcommit_memory` 2), the one mode in which the
 * kernel refuses memory past CommitLimit. Under the default heuristic (0) and always (1) modes Committed_AS passes the
 * limit on a busy host without harm, so a gate on it would hold every queued step on such a host for good (#599);
 * the free-memory check still guards those hosts.
 */
export function linuxCommitOf(overcommitMode: string, meminfo: string): CommitCharge | undefined {
  return overcommitMode.trim() === '2' ? parseMeminfoCommit(meminfo) : undefined;
}

/** The page counts vm_stat prints whose sum is the memory macOS hands out without paging. */
const VM_STAT_AVAILABLE = ['free', 'inactive', 'speculative'] as const;

/**
 * The bytes macOS can hand out now, from `vm_stat`: its free, inactive and speculative pages times its page size.
 * Inactive and speculative (read-ahead) pages are reclaimed at once without paging, and vm_stat's "Pages free" leaves
 * the speculative ones out, so the three never overlap. Undefined unless the page size and all three counts are there.
 */
export function parseVmStatAvailable(text: string): number | undefined {
  const pageSize = /page size of (\d+) bytes/.exec(text)?.[1];
  if (pageSize === undefined) {
    return undefined;
  }
  let pages = 0;
  for (const label of VM_STAT_AVAILABLE) {
    const count = new RegExp(`^Pages ${label}:\\s+(\\d+)\\.?\\s*$`, 'm').exec(text)?.[1];
    if (count === undefined) {
      return undefined;
    }
    pages += Number(count);
  }
  return pages * Number(pageSize);
}

/** A command's output, read while the caller waits; undefined when it fails. */
export type RunSync = (file: string, args: readonly string[]) => string | undefined;

/** How long a `vm_stat` read may take before the probe falls back to Node's count: it prints in a few ms. */
const VM_STAT_TIMEOUT_MS = 2000;

/** Runs `file` and returns what it printed, undefined when it fails or outlasts VM_STAT_TIMEOUT_MS. */
export const nodeRunSync: RunSync = (file, args) => {
  try {
    return execFileSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: VM_STAT_TIMEOUT_MS });
  } catch {
    return undefined;
  }
};

/**
 * The MB the host can hand out now without paging. Node's freemem() is that on Windows (free plus standby) and Linux
 * (MemAvailable), but on macOS it counts only free pages, a few hundred MB on a Mac with GBs to give, so the queue's
 * memory gate held its steps for memory the host had (T2634). There `vm_stat` is read instead, freemem() only when
 * that read fails.
 */
export function freeMbOf(platform: NodeJS.Platform, run: RunSync, nodeFreeBytes: () => number): number {
  const vmStat = platform === 'darwin' ? run('vm_stat', []) : undefined;
  const available = vmStat === undefined ? undefined : parseVmStatAvailable(vmStat);
  return Math.round((available ?? nodeFreeBytes()) / MB);
}

/**
 * The real probe: the host's free memory (`freeMbOf`, `run` reading vm_stat on macOS) and total memory, the host's
 * process list from PowerShell on Windows or `ps` elsewhere, and its commit charge. The lister and every process it
 * started are left out, so a watch does not count its own sampling.
 */
export function nodeMemoryProbe(platform: NodeJS.Platform, run: RunSync = nodeRunSync): MemoryProbe {
  const command = listCommand(platform);
  return {
    freeMb: () => freeMbOf(platform, run, freemem),
    totalMb: () => Math.round(totalmem() / MB),
    processes: () => listedBy(command),
    commit: () => commitOf(platform),
  };
}

/** The real host memory: the node probe, its watches timed by `nodeEvery`, and the host's named process list. */
export function nodeHostMemory(platform: NodeJS.Platform): HostMemory {
  const probe = nodeMemoryProbe(platform);
  return {
    ...probe,
    watch: (root, intervalMs) => watchMemory(probe, root, intervalMs, nodeEvery),
    holders: () => holdersOf(platform),
    processesWithHolders: async () => {
      const listed = await listedBy(namedRowsCommand(platform));
      return listed === undefined ? undefined : withHolders(listed);
    },
  };
}
