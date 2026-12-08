import { EXIT_WAIT_MS } from "../../../plugin-api/index.js";
/**
 * The two Windows PowerShell 5.1 scripts over UI Automation, no package needed, by which teamrig acts on Windows
 * Terminal's tabs: one opens a tab and leaves the focus where it was, one brings a tab to the front. Nothing is typed
 * into a terminal, and what a script acts on reaches it as a variable, never inside it.
 */
/** The variable the focus script reads the tab's title from. */
export const FOCUS_TITLE_VAR = 'TEAMRIG_FOCUS_TITLE';
/** The focus script's exit codes past 0 (selected and raised): no tab of that title, the tab selected behind another app's window. Any other: the script failed. */
export const FOCUS_EXIT = { noTab: 3, behind: 4 };
/** How long the focus script waits to see the raised window take the focus, in tries 100 ms apart. */
const RAISE_TRIES = 10;
/**
 * It selects the first Windows Terminal tab whose name is the title or ends with a space and the title (after any mark
 * the session's program puts before its title), restores its window when minimized and gives it the focus. Windows'
 * foreground lock may keep another app's window in front: the tab is then selected in its window, and the script
 * exits FOCUS_EXIT.behind.
 */
export const FOCUS_SCRIPT = [
    "$ErrorActionPreference = 'Stop'",
    // Its first module load writes a progress record, which reaches a caller's stderr as CLIXML.
    "$ProgressPreference = 'SilentlyContinue'",
    'try {',
    '  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes',
    '  $element = [System.Windows.Automation.AutomationElement]',
    '  $scope = [System.Windows.Automation.TreeScope]',
    `  $title = $env:${FOCUS_TITLE_VAR}`,
    "  $windows = $element::RootElement.FindAll($scope::Children, [System.Windows.Automation.PropertyCondition]::new($element::ClassNameProperty, 'CASCADIA_HOSTING_WINDOW_CLASS'))",
    '  $tabItem = [System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem)',
    '  foreach ($window in $windows) {',
    '    foreach ($tab in $window.FindAll($scope::Descendants, $tabItem)) {',
    '      $name = $tab.Current.Name',
    "      if ($name -cne $title -and -not $name.EndsWith(' ' + $title, [StringComparison]::Ordinal)) { continue }",
    '      $tab.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()',
    '      $shape = $window.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)',
    '      if ($shape.Current.WindowVisualState -eq [System.Windows.Automation.WindowVisualState]::Minimized) { $shape.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Normal) }',
    '      try { $window.SetFocus() } catch { }',
    '      $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker',
    `      for ($try = 0; $try -lt ${RAISE_TRIES}; $try++) {`,
    '        $top = $element::FocusedElement',
    '        while ($top -ne $null) {',
    '          $parent = $walker.GetParent($top)',
    '          if ($parent -eq $null -or [System.Windows.Automation.Automation]::Compare($parent, $element::RootElement)) { break }',
    '          $top = $parent',
    '        }',
    '        if ($top -ne $null -and [System.Windows.Automation.Automation]::Compare($top, $window)) { exit 0 }',
    '        Start-Sleep -Milliseconds 100',
    '      }',
    `      exit ${FOCUS_EXIT.behind}`,
    '    }',
    '  }',
    `  exit ${FOCUS_EXIT.noTab}`,
    '} catch {',
    '  exit 1',
    '}',
].join('\n');
/** The variable the keep-focus script reads the launcher's program from. */
export const KEEP_FOCUS_PROGRAM_VAR = 'TEAMRIG_KEEP_FOCUS_PROGRAM';
/** The variable the keep-focus script reads the launcher's arguments from, as one Windows command line (windowsCommandLine). */
export const KEEP_FOCUS_ARGS_VAR = 'TEAMRIG_KEEP_FOCUS_ARGS';
/**
 * The keep-focus script's exit codes past 0 (opened, focus kept): the launcher still running after the wait, the tab
 * opened but the focus not given back, the launcher not installed, the launcher exited with an error. Any other code:
 * the script itself failed.
 */
export const KEEP_FOCUS_EXIT = { running: 10, focusLost: 11, missing: 12, launcherFailed: 13 };
/** How long the keep-focus script waits for Windows Terminal to select the new tab, and then for the recorded tabs and window to hold again, in tries 100 ms apart. */
const NEW_TAB_TRIES = 30;
const REFOCUS_TRIES = 10;
/**
 * The pause in the person's typing and clicking the keep-focus script waits for before it starts the launcher, and how
 * many tries 100 ms apart it waits for one: keys typed while the new tab holds the focus would land in it.
 */
export const KEEP_FOCUS_QUIET_MS = 1000;
const QUIET_TRIES = 100;
/**
 * The Win32 calls UI Automation lacks, as C# for Add-Type (no single quote in it, so it sits in a single-quoted
 * PowerShell string). `IdleMs` is the time since the person's last key or click. `Root` is the top-level window a
 * window belongs to: in Windows Terminal the focus sits in a child input window, never the window itself. `GiveBack`
 * hands the foreground to a window: Windows lets a background program do that only while its input is attached to the
 * thread of the window in front, so it attaches for the call and detaches after.
 */
export const KEEP_FOCUS_WIN32 = [
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class TeamrigKeepFocus {',
    '  [StructLayout(LayoutKind.Sequential)] private struct LastInput { public uint Size; public uint Time; }',
    '  [DllImport("user32.dll")] private static extern bool GetLastInputInfo(ref LastInput info);',
    '  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();',
    '  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr window, uint flags);',
    '  [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr window);',
    '  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);',
    '  [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr window);',
    '  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr process);',
    '  [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint from, uint to, bool attach);',
    '  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();',
    '  public static uint IdleMs() {',
    '    LastInput info = new LastInput();',
    '    info.Size = (uint)Marshal.SizeOf(info);',
    '    if (!GetLastInputInfo(ref info)) { return uint.MaxValue; }',
    '    return unchecked((uint)Environment.TickCount - info.Time);',
    '  }',
    // GA_ROOTOWNER: the owner chain too, since an input window may be owned rather than a child.
    '  public static IntPtr Front() { IntPtr window = GetForegroundWindow(); return window == IntPtr.Zero ? window : GetAncestor(window, 3); }',
    '  public static bool GiveBack(IntPtr window) {',
    '    if (window == IntPtr.Zero || !IsWindow(window)) { return true; }',
    '    if (Front() == window) { return true; }',
    '    uint mine = GetCurrentThreadId();',
    '    uint theirs = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);',
    '    bool attached = theirs != 0 && theirs != mine && AttachThreadInput(mine, theirs, true);',
    '    try { BringWindowToTop(window); SetForegroundWindow(window); } finally { if (attached) { AttachThreadInput(mine, theirs, false); } }',
    '    return Front() == window;',
    '  }',
    '}',
].join('\n');
/**
 * `wt.exe new-tab` always selects the new tab and raises its window, and has no flag against it (T2510). So this
 * script waits for a pause in the person's typing, records the window in front and the selected tab of every Windows
 * Terminal window, starts the launcher, and waits until Windows Terminal has selected the new tab: a tab counted, not
 * yet selected, would take the selection back after the script had restored it (T6723). It then selects the recorded
 * tabs again and hands the foreground back to the recorded window, until both hold, or exits focusLost.
 */
export const KEEP_FOCUS_SCRIPT = [
    "$ErrorActionPreference = 'Stop'",
    // Its first module load writes a progress record, which reaches a caller's stderr as CLIXML.
    "$ProgressPreference = 'SilentlyContinue'",
    'try {',
    '  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes',
    `  Add-Type -TypeDefinition '${KEEP_FOCUS_WIN32}'`,
    '  $element = [System.Windows.Automation.AutomationElement]',
    '  $scope = [System.Windows.Automation.TreeScope]',
    '  $selectionItem = [System.Windows.Automation.SelectionItemPattern]::Pattern',
    "  $isTerminal = [System.Windows.Automation.PropertyCondition]::new($element::ClassNameProperty, 'CASCADIA_HOSTING_WINDOW_CLASS')",
    '  $tabItem = [System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem)',
    '  function Find-Tabs {',
    '    $tabs = [System.Collections.Generic.List[System.Windows.Automation.AutomationElement]]::new()',
    '    foreach ($window in $element::RootElement.FindAll($scope::Children, $isTerminal)) {',
    '      foreach ($tab in $window.FindAll($scope::Descendants, $tabItem)) { $tabs.Add($tab) }',
    '    }',
    '    return ,$tabs',
    '  }',
    '  function Test-Selected($tab) { return $tab.GetCurrentPattern($selectionItem).Current.IsSelected }',
    '  function Test-Recorded($tab) {',
    '    foreach ($known in $selected) { if ([System.Windows.Automation.Automation]::Compare($known, $tab)) { return $true } }',
    '    return $false',
    '  }',
    // Selected and not recorded: Windows Terminal has selected the new tab, in its own window or the recorded one.
    '  function Test-NewSelected {',
    '    foreach ($tab in (Find-Tabs)) { try { if ((Test-Selected $tab) -and -not (Test-Recorded $tab)) { return $true } } catch { } }',
    '    return $false',
    '  }',
    // Each recorded tab selected again; a tab closed meanwhile has nothing to restore.
    '  function Restore-Tabs {',
    '    $held = $true',
    '    foreach ($tab in $selected) {',
    '      try { if (-not (Test-Selected $tab)) { $tab.GetCurrentPattern($selectionItem).Select(); $held = $held -and (Test-Selected $tab) } } catch { }',
    '    }',
    '    return $held',
    '  }',
    `  for ($try = 0; $try -lt ${QUIET_TRIES}; $try++) { if ([TeamrigKeepFocus]::IdleMs() -ge ${KEEP_FOCUS_QUIET_MS}) { break }; Start-Sleep -Milliseconds 100 }`,
    // A failed record (a secure desktop in front, say) still opens the tab, with nothing to give back.
    '  $front = [IntPtr]::Zero',
    '  $selected = [System.Collections.Generic.List[System.Windows.Automation.AutomationElement]]::new()',
    '  try {',
    '    $front = [TeamrigKeepFocus]::Front()',
    '    foreach ($tab in (Find-Tabs)) { if (Test-Selected $tab) { $selected.Add($tab) } }',
    '  } catch { $front = [IntPtr]::Zero; $selected.Clear() }',
    `  $start = [System.Diagnostics.ProcessStartInfo]::new($env:${KEEP_FOCUS_PROGRAM_VAR}, $env:${KEEP_FOCUS_ARGS_VAR})`,
    '  $start.UseShellExecute = $false',
    '  try { $launcher = [System.Diagnostics.Process]::Start($start) } catch {',
    '    $base = $_.Exception.GetBaseException()',
    `    if ($base -is [System.ComponentModel.Win32Exception] -and $base.NativeErrorCode -eq 2) { exit ${KEEP_FOCUS_EXIT.missing} }`,
    `    exit ${KEEP_FOCUS_EXIT.launcherFailed}`,
    '  }',
    '  $code = 0',
    `  if (-not $launcher.WaitForExit(${EXIT_WAIT_MS})) { $code = ${KEEP_FOCUS_EXIT.running} } elseif ($launcher.ExitCode -ne 0) { exit ${KEEP_FOCUS_EXIT.launcherFailed} }`,
    '  if ($front -eq [IntPtr]::Zero -and $selected.Count -eq 0) { exit $code }',
    `  for ($try = 0; $try -lt ${NEW_TAB_TRIES}; $try++) { if (Test-NewSelected) { break }; Start-Sleep -Milliseconds 100 }`,
    `  for ($try = 0; $try -lt ${REFOCUS_TRIES}; $try++) {`,
    '    $tabsHeld = Restore-Tabs',
    '    if ([TeamrigKeepFocus]::GiveBack($front) -and $tabsHeld) { exit $code }',
    '    Start-Sleep -Milliseconds 100',
    '  }',
    `  if ($code -eq 0) { exit ${KEEP_FOCUS_EXIT.focusLost} }`,
    '  exit $code',
    '} catch {',
    '  exit 1',
    '}',
].join('\n');
