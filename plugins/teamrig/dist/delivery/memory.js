import { execFile, execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { freemem, totalmem } from 'node:os';
import { treeOf, wholeNumberLines } from "./processes.js";
const MB = 2 ** 20;
/** Bytes a process list may print: a host with thousands of processes stays far under it. */
const LIST_MAX_BUFFER = 16 * MB;
/** The limit a commit charge is judged against: the most it can grow to, else the limit now. */
export function commitCeilingMb(charge) {
    return charge.reachMb ?? charge.limitMb;
}
/** How many of the programs holding the most memory a refusal names. */
export const TOP_HOLDERS = 3;
/** A timer that does not keep the process alive. */
export const nodeEvery = (ms, tick) => {
    const timer = setInterval(tick, ms);
    timer.unref();
    return () => clearInterval(timer);
};
/** The MB the tree of `root` holds; 0 when `root` is not listed. */
export function treeMb(root, rows) {
    return Math.round(treeOf(root, rows).reduce((total, row) => total + row.bytes, 0) / MB);
}
/** The MB the tree of `root` has committed; undefined when a process of it is listed without it (a `ps` list). */
export function treeCommittedMb(root, rows) {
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
function processKey(row) {
    return `${row.pid}@${row.startedMs ?? ''}`;
}
/**
 * The CPU time the tree of `root` used from the list `before` to the list `after`, in ms: each process of the tree in
 * `after` counts what it used since `before` listed it, all of its time when it started in between. A process that
 * ended in between is missed. Undefined when a process of it is listed without its CPU time.
 */
export function treeCpuDeltaMs(root, before, after) {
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
export function watchMemory(probe, root, intervalMs, every) {
    let peakTreeMb;
    // Keyed by pid and start: a pid the host reuses for a new process of the tree is another process, its time its own.
    const cpuByProcess = new Map();
    const startFreeMb = probe.freeMb();
    let lowFreeMb = startFreeMb;
    let inFlight;
    const sample = async () => {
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
    const tick = () => {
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
export function parseProcessRows(text) {
    return wholeNumberLines(text, [3, 4, 5, 6]).flatMap(([pid, parent, bytes, startedMs, committed, cpuMs]) => {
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
export function psTimeMs(text) {
    const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)(?:\.(\d+))?$/.exec(text);
    if (match === null) {
        return undefined;
    }
    const [, days, hours, minutes, seconds, fraction] = match;
    const wholeSeconds = Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(minutes) * 60 + Number(seconds);
    return wholeSeconds * 1000 + (fraction === undefined ? 0 : Math.round(Number(`0.${fraction}`) * 1000));
}
/** Rows of `ps -o pid=,ppid=,rss=,time=` lines, the resident set in KB as printed; any other line is left out. */
export function parsePsRows(text) {
    return text.split(/\r?\n/).flatMap((line) => {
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
function inBytes(row, bytesPerUnit) {
    const bytes = row.bytes * bytesPerUnit;
    return row.committed === undefined ? { ...row, bytes } : { ...row, bytes, committed: row.committed * bytesPerUnit };
}
/** Win32_OperatingSystem's `<total>,<free>` virtual memory in KB: the commit limit, and what is left of it. */
export function parseWindowsCommit(text) {
    const cells = text.trim().split(',').map(Number);
    const [limitKb, freeKb] = cells;
    if (cells.length !== 2 || limitKb === undefined || freeKb === undefined || !cells.every(Number.isSafeInteger) || limitKb === 0 || freeKb > limitKb) {
        return undefined;
    }
    return { usedMb: Math.round((limitKb - freeKb) / 1024), limitMb: Math.round(limitKb / 1024) };
}
/** A `page,<allocated>,<max | auto>,<volume free>,<volume size>` line, in MB; undefined when it is not one. */
function pageFileRowOf(line) {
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
function pageFileGrowthMb(row, ramMb) {
    const maxMb = row.maxMb ?? Math.min(Math.max(3 * ramMb, AUTO_PAGE_FILE_MIN_MB), Math.floor(row.volumeMb / 8));
    return Math.max(0, Math.min(maxMb, row.allocatedMb + row.volumeFreeMb) - row.allocatedMb);
}
/**
 * The Windows commit report: Win32_OperatingSystem's `<total>,<free>` line (`parseWindowsCommit`), then a `page,…`
 * line per page file. The page files' room to grow sets `reachMb`; a damaged page line leaves it out, so the gate falls
 * back to the limit now rather than count room that may not be there.
 */
export function parseWindowsCommitReport(text, ramMb) {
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
export function parseMeminfoCommit(text) {
    const kbOf = (key) => {
        const match = new RegExp(`^${key}:\\s+(\\d+) kB$`, 'm').exec(text);
        return match?.[1] === undefined ? undefined : Number(match[1]);
    };
    const usedKb = kbOf('Committed_AS');
    const limitKb = kbOf('CommitLimit');
    return usedKb === undefined || limitKb === undefined || limitKb === 0 ? undefined : { usedMb: Math.round(usedKb / 1024), limitMb: Math.round(limitKb / 1024) };
}
/**
 * Win32_Process lists every process with its parent, working set, start, private bytes (`PrivatePageCount`, in bytes
 * despite its name) and CPU time (KernelModeTime plus UserModeTime, in 100 ns units); `ps` prints the resident set in
 * KB and the CPU time, and has no column for what a process committed or when it started.
 */
function listCommand(platform) {
    if (platform === 'win32') {
        const started = '$(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 })';
        const cpu = '[long][math]::Floor(([double]$_.KernelModeTime + [double]$_.UserModeTime) / 10000)';
        const script = `Get-CimInstance Win32_Process | ForEach-Object { '{0},{1},{2},{3},{4},{5}' -f $_.ProcessId,$_.ParentProcessId,$_.WorkingSetSize,${started},$_.PrivatePageCount,${cpu} }`;
        return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script], rows: parseProcessRows };
    }
    return { file: 'ps', args: ['-A', '-o', 'pid=,ppid=,rss=,time='], rows: (stdout) => parsePsRows(stdout).map((row) => inBytes(row, 1024)) };
}
/** A `<memory> <name>` or `<memory>,<name>` line of a named process list. */
const HOLDER_LINE = /^\s*(\d+)(?:,|\s+)(.*\S)\s*$/;
/**
 * A process's program as a holder names it: the last part of a full path (`ps` on macOS prints one) and no `.exe`. A
 * name with a slash that is no path, such as Linux's `kworker/0:1`, stays whole.
 */
function programOf(listed) {
    const program = listed.startsWith('/') ? listed.slice(listed.lastIndexOf('/') + 1) : listed;
    return program.replace(/\.exe$/i, '');
}
/**
 * The programs a named process list holds memory in, most first (then by name), each process's memory, in the
 * lister's unit (`bytesPerUnit` bytes), summed by program; a line that is not a whole number and a name is left out.
 */
export function parseHolders(text, bytesPerUnit, listed = 'program') {
    const held = new Map();
    for (const line of text.split(/\r?\n/)) {
        const match = HOLDER_LINE.exec(line);
        const amount = Number(match?.[1]);
        const shown = match?.[2];
        if (shown === undefined || !Number.isSafeInteger(amount)) {
            continue;
        }
        const name = programOf(listed === 'commandLine' ? (shown.split(/\s/)[0] ?? shown) : shown);
        const sum = held.get(name) ?? { bytes: 0, processes: 0 };
        held.set(name, { bytes: sum.bytes + amount * bytesPerUnit, processes: sum.processes + 1 });
    }
    return [...held]
        .map(([name, sum]) => ({ name, mb: Math.round(sum.bytes / MB), processes: sum.processes }))
        .sort((a, b) => b.mb - a.mb || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
/** `mb` as a person reads it: GB with one decimal from 1 GB, else MB. */
function sizeText(mb) {
    return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`;
}
/** The first `count` of `holders` as a refusal names them, such as `top memory holders: vmmem 22.4 GB, msedge 20.9 GB in 35 processes`; undefined for none. */
export function holdersText(holders, count = TOP_HOLDERS) {
    const named = holders.slice(0, count).map((holder) => `${holder.name} ${sizeText(holder.mb)}${holder.processes > 1 ? ` in ${holder.processes} processes` : ''}`);
    return named.length === 0 ? undefined : `top memory holders: ${named.join(', ')}`;
}
/**
 * Lists every process's working set (resident memory) and program name: Win32_Process in bytes, `ps` in KB. Apart
 * from `listCommand`, whose whole-number lines every watch sample parses. `ps` gets `-ww`: a hook inherits Claude
 * Code's COLUMNS, and `ps` cuts its last column to that width even into a pipe, so a long program path lost its tail.
 */
export function namedListCommand(platform) {
    if (platform === 'win32') {
        const script = "Get-CimInstance Win32_Process | ForEach-Object { '{0},{1}' -f $_.WorkingSetSize,$_.Name }";
        return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script], bytesPerUnit: 1, listed: 'program' };
    }
    if (platform === 'linux') {
        // Linux's comm is the main thread's name, which a program may set: Node 24 names its main thread MainThread, so
        // every node process would be listed as that. The command line's first word is the program as it was started.
        return { file: 'ps', args: ['-A', '-ww', '-o', 'rss=,args='], bytesPerUnit: 1024, listed: 'commandLine' };
    }
    return { file: 'ps', args: ['-A', '-ww', '-o', 'rss=,comm='], bytesPerUnit: 1024, listed: 'program' };
}
/** The host's programs by the memory they hold; undefined when the list fails. The lister itself is counted: a few dozen MB. */
async function holdersOf(platform) {
    const { file, args, bytesPerUnit, listed } = namedListCommand(platform);
    const text = await outputOf(file, args);
    return text === undefined ? undefined : parseHolders(text, bytesPerUnit, listed);
}
/** What `file` printed, or undefined when it failed. */
function outputOf(file, args) {
    return new Promise((resolve) => {
        execFile(file, args, { windowsHide: true, maxBuffer: LIST_MAX_BUFFER }, (error, stdout) => resolve(error === null ? stdout : undefined));
    });
}
/**
 * The commit charge: Win32_OperatingSystem and the page files' room to grow on Windows, `/proc/meminfo` on Linux
 * under strict overcommit (whose limit does not grow), nothing elsewhere.
 */
async function commitOf(platform) {
    if (platform === 'win32') {
        const text = await outputOf('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_COMMIT_SCRIPT]);
        return text === undefined ? undefined : parseWindowsCommitReport(text, Math.round(totalmem() / MB));
    }
    if (platform !== 'linux') {
        return undefined;
    }
    try {
        return linuxCommitOf(await readFile('/proc/sys/vm/overcommit_memory', 'utf8'), await readFile('/proc/meminfo', 'utf8'));
    }
    catch {
        return undefined;
    }
}
/**
 * Linux's commit charge, read only under strict overcommit (`vm.overcommit_memory` 2), the one mode in which the
 * kernel refuses memory past CommitLimit. Under the default heuristic (0) and always (1) modes Committed_AS passes the
 * limit on a busy host without harm, so a gate on it would hold every queued step on such a host for good (#599);
 * the free-memory check still guards those hosts.
 */
export function linuxCommitOf(overcommitMode, meminfo) {
    return overcommitMode.trim() === '2' ? parseMeminfoCommit(meminfo) : undefined;
}
/** The page counts vm_stat prints whose sum is the memory macOS hands out without paging. */
const VM_STAT_AVAILABLE = ['free', 'inactive', 'speculative'];
/**
 * The bytes macOS can hand out now, from `vm_stat`: its free, inactive and speculative pages times its page size.
 * Inactive and speculative (read-ahead) pages are reclaimed at once without paging, and vm_stat's "Pages free" leaves
 * the speculative ones out, so the three never overlap. Undefined unless the page size and all three counts are there.
 */
export function parseVmStatAvailable(text) {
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
/** How long a `vm_stat` read may take before the probe falls back to Node's count: it prints in a few ms. */
const VM_STAT_TIMEOUT_MS = 2000;
/** Runs `file` and returns what it printed, undefined when it fails or outlasts VM_STAT_TIMEOUT_MS. */
export const nodeRunSync = (file, args) => {
    try {
        return execFileSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: VM_STAT_TIMEOUT_MS });
    }
    catch {
        return undefined;
    }
};
/**
 * The MB the host can hand out now without paging. Node's freemem() is that on Windows (free plus standby) and Linux
 * (MemAvailable), but on macOS it counts only free pages, a few hundred MB on a Mac with GBs to give, so the queue's
 * memory gate held its steps for memory the host had (T2634). There `vm_stat` is read instead, freemem() only when
 * that read fails.
 */
export function freeMbOf(platform, run, nodeFreeBytes) {
    const vmStat = platform === 'darwin' ? run('vm_stat', []) : undefined;
    const available = vmStat === undefined ? undefined : parseVmStatAvailable(vmStat);
    return Math.round((available ?? nodeFreeBytes()) / MB);
}
/**
 * The real probe: the host's free memory (`freeMbOf`, `run` reading vm_stat on macOS) and total memory, the host's
 * process list from PowerShell on Windows or `ps` elsewhere, and its commit charge. The lister and every process it
 * started are left out, so a watch does not count its own sampling.
 */
export function nodeMemoryProbe(platform, run = nodeRunSync) {
    const { file, args, rows: rowsOf } = listCommand(platform);
    return {
        freeMb: () => freeMbOf(platform, run, freemem),
        totalMb: () => Math.round(totalmem() / MB),
        processes: () => new Promise((resolve) => {
            const lister = execFile(file, args, { windowsHide: true, maxBuffer: LIST_MAX_BUFFER }, (error, stdout) => {
                if (error !== null) {
                    resolve(undefined);
                    return;
                }
                const rows = rowsOf(stdout);
                const own = new Set(lister.pid === undefined ? [] : treeOf(lister.pid, rows).map((row) => row.pid));
                resolve(rows.filter((row) => !own.has(row.pid)));
            });
        }),
        commit: () => commitOf(platform),
    };
}
/** The real host memory: the node probe, its watches timed by `nodeEvery`, and the host's named process list. */
export function nodeHostMemory(platform) {
    const probe = nodeMemoryProbe(platform);
    return { ...probe, watch: (root, intervalMs) => watchMemory(probe, root, intervalMs, nodeEvery), holders: () => holdersOf(platform) };
}
