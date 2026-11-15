/**
 * teamrig's contract with Claude Code: the session values its mod (hooks/register.ts) keeps through `$.state`.
 */

/**
 * The reload hand's last /reload-plugins in this session (src/mod/reload-hand.ts ReloadRecord): the installs it
 * reloaded for and when, in milliseconds since the epoch. The mod the reload loads reads it back, checking its shape,
 * so it keeps the gap between reloads and never runs a second one for the same installs.
 */
export type TeamrigReload = { readonly fingerprint: string; readonly at: number }

/**
 * The clear hand's person holds in this session (src/mod/clear-hand.ts PersonHoldRecord): the person's last key or
 * prompt in the tab and the end of their "Hold", in milliseconds since the epoch, null for none. The mod a
 * /reload-plugins loads reads them back, checking their shape, so a refresh /clear still waits for the person.
 */
export type TeamrigClearHold = { readonly lastActivity: number | null; readonly holdUntil: number | null }

/**
 * The band above the prompt while a refresh's /clear is near (src/mod/clear-hand.ts BandView): the count to the
 * /clear in whole seconds, that it comes with the restart's next ask, the person's hold (their keys in the tab or
 * their Hold) with the seconds it has left, or what else holds it (a live helper, a draft). The clear hand writes
 * it each time what it draws changes, null when there is no band, and the band's drawing reads it, so a write
 * redraws the band.
 */
export type TeamrigBand =
  | { readonly kind: 'counting'; readonly secondsLeft: number }
  | { readonly kind: 'refreshing' }
  | { readonly kind: 'waiting'; readonly by: 'activity' | 'button'; readonly secondsLeft: number }
  | { readonly kind: 'held'; readonly why: string }

/** An update the band names (src/mod/update-hand.ts UpdateNotice): the plugin, its marketplace, installed and newest. */
export type TeamrigUpdateNotice = { readonly plugin: string; readonly marketplace: string; readonly installed: string; readonly newest: string }

/**
 * The update band above the prompt (src/mod/update-hand.ts UpdateView): an update out, one installing, one installed
 * and reloading, or one whose install failed and may be tried again. The update hand writes it each time what it
 * shows changes, null when it shows none, and the band's drawing reads it.
 */
export type TeamrigUpdate =
  | { readonly kind: 'available'; readonly notice: TeamrigUpdateNotice }
  | { readonly kind: 'updating'; readonly notice: TeamrigUpdateNotice }
  | { readonly kind: 'updated'; readonly plugin: string; readonly version: string }
  | { readonly kind: 'failed'; readonly notice: TeamrigUpdateNotice; readonly why: string }

/**
 * The needs-you band above the prompt (src/mod/needs-you-hand.ts NeedsYouView): the newest ask of another tab of the
 * team not dismissed here (its session, when the ask began, the tab's title and the ask's text), whether it offers
 * Focus, and how many more tabs ask. The needs-you hand writes it each time what it shows changes, null when no tab
 * asks, and the band's drawing reads it.
 */
export type TeamrigNeedsYou = {
  readonly session: string
  readonly since: string
  readonly tab: string
  readonly text: string
  readonly focus: boolean
  readonly more: number
}

/**
 * The meeting clash band above the prompt (src/mod/meeting-hand.ts MeetingClash): the meeting due at its slot while
 * another is on (its id, what it is about, the meetings on now), the session it is for, whether this tab may move it
 * and switch to it, and what holds a switch, null for nothing. The meeting hand writes it each time the clash the CLI
 * names changes, null when there is none, and the band's drawing reads it.
 */
export type TeamrigMeetingClash = {
  readonly id: string
  readonly about: string
  readonly onNow: readonly string[]
  readonly session: string
  readonly canMove: boolean
  readonly switchable: boolean
  readonly held: string | null
}

/**
 * The meeting's agenda panel in the root team lead's tab (src/mod/meeting-panel-hand.ts MeetingPanelView): when the
 * meeting started, its cards in order (each one's id, title, whether it is decided and the decision, a short summary
 * of what it asks, and whether a press moved it to the next meeting), the card on the table, how many are left, and
 * what it may press: the Later today slots its Postpone offers, or null for a booked meeting's panel, which takes no
 * presses. The meeting panel hand writes it each time it asks the CLI, null once no meeting is open, and the pane's
 * drawing reads it. T2776 added `moved` and `presses` under a new key, `meetingAgenda`, so a module reloaded over a
 * value of the old `meetingPanel` never reads one without them.
 */
export type TeamrigMeetingPanel = {
  readonly startedAt: string
  readonly items: readonly {
    readonly id: string
    readonly title: string
    readonly settled: boolean
    readonly decision: string | null
    readonly summary: string | null
    readonly moved: boolean
  }[]
  readonly current: string | null
  readonly left: number
  readonly presses: { readonly slots: readonly { readonly label: string; readonly at: string }[] } | null
}

/**
 * Where the agenda pane's header stands (T2776): its End and Postpone buttons at rest, the End confirm, the Postpone
 * choices, the Later today slots, a press running, what an End or Postpone did (shown until the pane closes), or why a
 * press did nothing.
 */
export type TeamrigMeetingPress =
  | { readonly mode: 'idle' }
  | { readonly mode: 'confirm-end' }
  | { readonly mode: 'postpone' }
  | { readonly mode: 'later' }
  | { readonly mode: 'busy' }
  | { readonly mode: 'ended'; readonly text: string }
  | { readonly mode: 'failed'; readonly why: string }

declare module 'claude-code' {
  interface PluginState {
    teamrig: {
      reload: TeamrigReload
      clearHold: TeamrigClearHold
      band: TeamrigBand | null
      updateView: TeamrigUpdate | null
      needsYou: TeamrigNeedsYou | null
      meetingClash: TeamrigMeetingClash | null
      meetingAgenda: TeamrigMeetingPanel | null
      meetingPress: TeamrigMeetingPress
    }
  }
}
