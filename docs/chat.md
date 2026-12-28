# Chat notices

A team can tell you what needs you on a chat app you read on your phone. A chat connector is the adapter that
reaches the app; teamrig decides everything else, once for every app: which events send a notice, what a notice
holds, who may send, how notices fold and how many go out in an hour. The notices go beside the local ones (the
OS notification, the tab's band, the lead's inbox, the webhook page), never in their place: with no chat connector
configured nothing changes. To set one up, follow its guide: [Get the team's notices on Telegram](guides/telegram.md).

Only the owner sets this up. The `connectors` section and the whole `chat` section are owner-gated
([Every config key](configuration.md#chat)): a session that could add a connector or map a kind could send the
team's data out.

## The kinds

| Kind | Sent when | Urgent | Fields |
| --- | --- | --- | --- |
| `decision` | The lead asks a card of the owner's batch (`teamrig decisions asked`) | no | the question, its default, its due day |
| `ask` | A tab asks for you: a permission prompt, a question, a form | no | the asking tab, the kind of ask |
| `blocker` | The lead makes a task a blocker | yes | the task's title, its status |
| `page` | The owner is paged: an expired Claude login, a security issue left unanswered, a tab held on a permission prompt | yes | where it fails, what fails, for how many hours |
| `meeting` | A booked meeting's notice is due: before its slot, at it, or missed | no | the stage, the slot, the cards it settles |
| `answer` | Typed now for the lead's answers; no event sends it yet | no | the text, a link |

An urgent notice goes on its own at once. Every other folds into one digest per sender, sent at most once each
`chat.caps.digestMinutes`; a digest held past its window goes at the next look of any tab of the team.

## Who sends

Only a team's lead and the host's own alert jobs send, and the kind says which: `decision`, `blocker` and `answer`
are the lead's; `ask`, `page` and `meeting` are the alert jobs'. A worker never sends: it reaches you through its
leader, who hears it and may send its own. So a blocker a worker sets reaches the lead's inbox, and a chat notice
only once the lead sets one.

A lead's kind goes only from the tab bound to the lead. A `--session` flag and the `TEAMRIG_SESSION` variable are the
caller's own words and never count: from an unbound tab, or a run no host session started, the command still does its
work, no notice goes, and the lead is told.

What waits to be sent is a file, the outbox in the team's `state/chat/` folder. A session's file tool may not write
in that folder, and a session's shell line may not name it
([the delivery guard](../plugins/teamrig/skills/teamrig-guide/hooks.md#before-a-file-write-the-delivery-guard) and
[the service-role guard](../plugins/teamrig/skills/teamrig-guide/hooks.md#before-a-write-or-a-shell-command-the-service-role-guard)).
Just before each send teamrig also works out the sender again from the notice's kind and checks the entry's team,
text and links. An entry that fails is dropped with a line to the lead, and never tried again.

## What a notice holds, and never holds

A notice is built from structured fields alone: ids, statuses, counts and times. Its first line names the team (or
its `chat.aliases` short name), the sending session, the task, the time on the team's clock and the notice's own
number `N<n>`, so a later reply can name it.

Free text goes only where a kind needs it: a decision's question, a blocker's title, an answer. It is cut to a
phone screen and redacted in this order: secrets the scanner knows, then a URL's user info and query values (a URL
with user info is cut whole), then absolute paths, e-mail addresses and the machine's host names. The text is then
checked again; a notice that still holds a secret or private shape is not sent, and the lead is told the shape,
never the text. A link goes as an https URL with no user info, query value or fragment, or not at all.

A needs-you notice names the asking tab and the kind of ask, never the ask's own words: those are the session's.
A meeting notice never carries the meeting's about line, and a page carries ids alone.

## The kind map

`chat.notices` maps each kind to the chat connector ids it goes to, each a section under `connectors`. A kind left
out goes nowhere. With the map empty and exactly one chat connector configured, every kind goes to it.
`teamrig check` flags a kind that names no chat connector (`CHAT-UNROUTED`), an id that is not a configured one
(`CHAT-UNKNOWN`), and a chat setting outside the owner-gated keys (`CHAT-UNGATED`).

## The caps

`chat.caps.perSenderPerHour` caps the messages one sender (a lead, or the alert jobs) sends in an hour, and
`chat.caps.treePerHour` all the senders of the tree together. Past a cap a notice is held and counted, never
dropped, and goes once the hour has room.

## When the app says no

A connector that asks to wait (`retry-after`) is waited out, three tries at most. One that refuses a message or
fails to send it is told to the lead once and the message is not sent again, since a failed send may still have
arrived. A long message goes in parts: once one part has arrived, a later one that fails ends the send, and the lead
is told how many arrived. Formatting the app refuses is dropped and the same words go once more as plain text, which
the lead is told too. At start a missing or locked credential waits and is read again at the next notice, and an app that
cannot be reached waits and is tried again then; a refused credential ends the connector until the owner replaces it;
another reader holding the same credential is an alarm, since the credential
may have leaked. The lead hears of a connector that did not start when a notice could not go for it.

The first time a connector starts with a new credential, just before the team's next notice, one test notice goes to
its chat, so you see that it works. To tell a new credential, teamrig keeps a one-way digest of the last one, never
the credential, in `state/chat/`. A test notice that does not arrive is told to the lead and not sent again.

Each message sent is a row of the notice table (ids only, kept 30 days) under the team's state folder, `chat/`,
beside the outbox.
