/**
 * The public interface's data: what `teamrig read` answers, built from what the commands already hold. Everything
 * here is pure: no disk, no clock, no `node:` module, so the same builders serve a reader that runs without Node
 * built-ins, and `interface/index.test.ts` fails if anything reachable from here imports one. The command
 * (src/cli/commands/read.ts) gathers through the ports and calls these.
 */
export {
  actAnswer,
  ACT_REFUSALS,
  ACTOR_FLAGS,
  readAct,
  type Act,
  type ActAnswer,
  type ActArgs,
  type ActedOn,
  type ActedOnKind,
  type ActOutcome,
  type ActRefusal,
  type ActRun,
  type MovedThing,
  type ReadAct,
} from './act.ts';
export {
  budgetBody,
  type BudgetBody,
  type BudgetClassInput,
  type BudgetInput,
  type BudgetPaceState,
  type BudgetRateSource,
  type BudgetTeamInput,
  type BudgetWeekInput,
  type FiveHourInput,
  type ServedBudgetTeam,
  type ServedBudgetToday,
  type ServedBudgetWeek,
  type ServedClass,
  type ServedFiveHour,
  type ServedWeekForecast,
} from './budget.ts';
export { servedCard, type ServedCard, type ServedSecurityVerdict } from './card.ts';
export {
  configBody,
  KEPT_NOTE,
  SETTING_PROBLEM,
  type ConfigBody,
  type ConfigInput,
  type ServedSetting,
  type ServedValue,
  type SettingInput,
} from './config.ts';
export { CONNECTION_STATES, isConnectionState, stateMessage, type ConnectionState, type StateMessage } from './connection-state.ts';
export { type Connector, type ConnectorItem, type ConnectorName } from './connector.ts';
export { answerOf, DOCUMENTS, isDocumentName, unchangedAnswer, type Answer, type DocumentName, type EnvelopeHead, type UnchangedAnswer } from './envelope.ts';
export { changedFrame, EVENTS, helloFrame, movedDocuments, type DocumentRevision, type EventFrame, type EventName } from './events.ts';
export { featuresAnswer, type FeaturesAnswer, type SpokenRange } from './features.ts';
export { goalsBody, type GoalsBody, type GoalsInput, type HeldGoals, type ServedGoal, type ServedSlip } from './goals.ts';
export {
  eventKeyOf,
  historyBody,
  type HistoryBody,
  type HistoryInput,
  type ServedCreate,
  type ServedEvent,
  type ServedFields,
  type ServedImported,
  type ServedMoved,
  type ServedStatusChange,
  type ServedUpdate,
} from './history.ts';
export { inboxBody, type InboxBody, type InboxInput, type ServedLine } from './inbox.ts';
export { meetingsBody, type MeetingInput, type MeetingsBody, type MeetingsInput, type ServedMeeting, type ServedMeetingStatus } from './meetings.ts';
export {
  ownerBatchBody,
  type OwnerBatchBody,
  type OwnerBatchInput,
  type ServedLater,
  type ServedOwnerBatchCard,
  type ServedOwnerWait,
  type ServedRunFile,
  type ServedTrigger,
} from './owner-batch.ts';
export {
  planBody,
  type FinishedTask,
  type PlanBody,
  type PlanInput,
  type PlannedTask,
  type PlanTurns,
  type ServedDue,
  type ServedGoalRank,
  type ServedLaterCard,
  type ServedMove,
  type ServedNeed,
  type ServedNeeder,
  type ServedOwnerCards,
  type ServedUnblocks,
} from './plan.ts';
export { decisionsBody, type BudgetCut, type BudgetLift, type DecisionsBody, type DecisionsInput, type HoldKind, type ServedCall, type ServedFieldChange, type ServedHold } from './decisions.ts';
export { refOf, type ServedRef } from './ref.ts';
export { repliesBody, type RepliesBody, type RepliesInput, type ReplyInput, type ServedReply, type ServedThreadKind } from './replies.ts';
export { usageBody, type ServedProjectUse, type ServedSessionPart, type ServedSessionUse, type ServedTaskUse, type UsageBody, type UsageBodyInput } from './usage.ts';
export { revisionText, type RevisionParts } from './revision.ts';
export {
  sessionsBody,
  type LaunchInput,
  type MemberInput,
  type RetiredInput,
  type ServedAsk,
  type ServedHire,
  type ServedHost,
  type ServedLaunch,
  type ServedRetire,
  type ServedSession,
  type ServedTeam,
  type ServedWeek,
  type SessionPlace,
  type SessionsBody,
  type SessionsInput,
  type SessionState,
  type TabInput,
  type TeamFailure,
  type TeamInput,
  type TeamReach,
} from './sessions.ts';
export {
  statsBody,
  type ServedActive,
  type ServedArea,
  type ServedAreaCell,
  type ServedAreaGroup,
  type ServedBand,
  type ServedBehind,
  type ServedGoalProgress,
  type ServedGoalStats,
  type ServedHealth,
  type ServedNewWork,
  type ServedSpread,
  type ServedStatsAll,
  type ServedStatsDay,
  type ServedStatsTask,
  type ServedWaitStats,
  type StatsBody,
  type StatsBodyInput,
} from './stats.ts';
export { sourceOf,type ServedSource, type SourceKind, type SourceNames } from './source.ts';
export { stepsBody, type ServedStep, type StepInput, type StepsBody, type StepsInput } from './steps.ts';
export {
  tasksBody,
  UnknownCursorError,
  type ServedAnswer,
  type ServedDecision,
  type ServedDescriptionCut,
  type ServedPrep,
  type ServedSizeBase,
  type ServedTask,
  type ServedWait,
  type TasksBody,
  type TasksInput,
  type TasksPage,
} from './tasks.ts';
export { cutText, ServedText, type Cut, type MarkedText, type SecretShapes, type TextSource } from './text.ts';
export { checkInterfaceRange, INTERFACE_MAJOR, INTERFACE_MINOR, INTERFACE_VERSION, parseInterfaceVersion, type InterfaceVersion, type RangeCheck } from './version.ts';
