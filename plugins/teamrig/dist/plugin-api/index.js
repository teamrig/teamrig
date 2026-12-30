/**
 * The plugin API: everything an adapter may import from teamrig. An adapter imports this file and its own folder,
 * nothing else, so moving one out of the repo changes no line of it but this import.
 */
export { API_VERSION, apiVersionNotice, isApiVersion } from "./version.js";
export { OSES, isManifest, isOs, isProofRef, isSupport, manifestProblems, provedOn, supportProblem } from "./support.js";
export { MAX_LEVEL_LABEL, NAMED_LEVELS, isLevelNames } from "../register/level-names.js";
export { ADAPTER_ID, adapterEntry, declarationProblems } from "./declaration.js";
export { defineHost, hostAdapterProblems, hostDeclarationProblems, isHostAdapter, isHostDeclaration } from "./host.js";
export { readApplyPatch } from "../hooks/apply-patch.js";
export { HOST_PORT_FEATURES, isHostPortName, portFeatureProblems } from "./port-features.js";
export { installRouteProblems } from "./install-route.js";
export { CONNECTOR_RUN_MAX_BYTES, CONNECTOR_RUN_TIMEOUT_MS, connectorAdapterProblems, chatDepsOf, connectorDeclarationProblems, defineChatConnector, defineConnector, isConnectorAdapter, isConnectorDeclaration, } from "./connector.js";
export { chatCredentialPrefix, hostLimitedHttp, isChatCredentialName, ownKeyCredentials, } from "./chat.js";
export { PANE_STATES, TERMINAL_REQUESTS, isPaneState, isTerminalRequest, KIT_MODE_ENV, KIT_REQUESTS, isKitRequest, } from "./terminal.js";
export { defineTerminal, isTerminalAdapter, isTerminalDeclaration, PLATFORMS, terminalAdapterProblems, terminalDeclarationProblems, UNIX_DESKTOPS, } from "./terminal-adapter.js";
export { CONNECTOR_FEATURES, CONNECTOR_KINDS, HOST_FEATURES, TERMINAL_FEATURES, featuresOf, isConnectorFeatureId, isConnectorKind, isHostFeatureId, isTerminalFeatureId, } from "../features/registry.js";
export { HOOK_EVENTS, INPUT_ORIGINS, SHELL_DIALECTS, START_KINDS, TOOL_KINDS, isHookEventName, refusalOf, isToolKind, isUnsupported, unsupported, jsonDenyListEdit, jsonSettingsDenyRules, jsonSettingsDocument, skippedUserHookLine, takenByMerge, takenByRemoval, teamrigLine, userHooksCounts, OBSERVED_FROM, PERMISSION_MODES, UNKNOWN_WHY, effectiveOf, hostCannotTell, knownFrom, observedPermission, } from "../ports/host/index.js";
// What an adapter reads outside JSON with, an API's answer or a host's own line: it is narrowed, never cast. And a
// thrown value's code and text.
export { errorCode, errorMessage, instantField, isNonNegativeInteger, isRecord, isStringArray, numberField, recordField, stringField, } from "../core/guards.js";
// One lowercase host label: what a connector's site name is held to before it becomes a request's host.
export { isHostLabel } from "../core/host-label.js";
// git's credential helper protocol: what a connector answers git's `get` with, and where its helper is wired.
export { CREDENTIAL_QUIT, credentialAnswer } from "../core/git-credential.js";
// Which saved key reaches a target: the narrowest scope's credential first, a failed read never falling to a wider one.
export { pickKey } from "../core/key-pick.js";
// Outside text as one printable line: what a connector puts of a tool's answer into a line a person reads.
export { plainLine } from "../core/printable.js";
// Whether two paths name one place on a platform's rules: what an adapter matches a host's folder names with.
export { pathKey, samePath } from "../core/paths.js";
// The interface version this teamrig serves: a protocol adapter sends it and holds an outside program's answers to its major.
export { INTERFACE_MAJOR, INTERFACE_VERSION, parseInterfaceVersion } from "../interface/version.js";
// The footer of a text a connector posts: put on, taken off a text already stamped, and its parts for a tool with no Markdown.
export { withoutStampFooter } from "../core/stamp-read.js";
export { stampCredit, withStampFooter } from "../core/stamp.js";
// A host's own folder an environment variable moved, as the secret guard's globs of its secret files there.
export { folderGlob, movedFolderSecrets } from "../secret-guard/folder-glob.js";
// Whether a comment's text is a claim line: a tracker matches it as it reads the comment, and drops the text.
export { isClaim } from "../issues/claim.js";
// What a connector makes of each text someone outside wrote, as it reads it, and the one question its specs and the
// conformance cases ask of a held text. Opening one stays teamrig's own.
export { isOutsideText, outsideText, sameText } from "../outside-text/outside-text.js";
// A text the gate of posts has passed, the only one a port method that posts takes, and what opens it for the tool that
// sends it. Making one stays teamrig's own, but for the fixed texts of a conformance case or a connector's own spec.
export { openPostText } from "../outside-text/post-text.js";
export { casePost } from "../outside-text/case-post.js";
export { parseRef } from "../issues/ref.js";
export { issuePage, targetText, SEARCH_PAGE, } from "../issues/host.js";
// A tracker's trust rule: whose issues become tasks as written, judged the same for every connector (sync/trust-rule.ts).
export { judgeTrust, resolveTrust } from "../sync/trust-rule.js";
export { NO_TRUST_RULE, parseTrustRule } from "../sync/trust-config.js";
// GitHub's author ties: who is inside a repository, and who of them the team named, for a tracker's post marks.
export { isInsideAuthor, isOurAuthor } from "../sync/trust.js";
// A repository's label file, and the labels teamrig keeps: the only labels a tracker may make.
export { LABEL_FILE, parseLabelFile } from "../issues/label-file.js";
export { areaLabelSpec, MANAGED_LABEL_SPECS } from "../issues/managed-labels.js";
// The shape of an account name, checked before one is put into a request.
export { isLogin } from "../issues/login.js";
// How far a scan of mentions and reviews reads: a connector pages by them, and the scan's caller counts by them.
export { MENTION_PAGE_SIZE, MENTION_PAGES_MAX, REVIEW_READS_MAX } from "../issues/scan-caps.js";
// The names an owner's key, and one repository's own key, are saved under.
export { repoTokenName, tokenName } from "../issues/token-names.js";
// The length a posted comment is held to, and why a label may not be written.
export { labelRefusal, MAX_COMMENT } from "../issues/post-refusal.js";
// How a program ended, as a failure line words it; what a terminal's adapter starts its launcher and runs its programs
// with, and how long a launcher may take to return.
export { EXIT_WAIT_MS, exitText, } from "../open/processes.js";
// A script for Windows PowerShell as one program run, and a command made into a shell's or a Windows command line's text.
export { powerShellRequest } from "../core/powershell.js";
export { shellCommand, windowsCommandLine } from "../open/quote.js";
export { ProgramOutputCapError } from "../core/program-runner.js";
