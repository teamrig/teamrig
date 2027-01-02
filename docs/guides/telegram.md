# Get the team's notices on Telegram

A team can send what needs you, a decision, a blocker, a page, to your private chat with a Telegram bot of your own.
This guide sets that up: about ten minutes, once. What a notice says, who may send one and how many go out in an hour
are the same for every chat app and have their own page, [Chat notices](../chat.md).

The connector sends text to one private chat. It reads no replies and sends no pictures yet, and a group or a channel
is not taken.

- [Before you start](#before-you-start)
- [Make the bot](#make-the-bot)
- [Save the bot's token](#save-the-bots-token)
- [Find your chat's id](#find-your-chats-id)
- [Tell the team where to send](#tell-the-team-where-to-send)
- [The test notice](#the-test-notice)
- [Replace or revoke the token](#replace-or-revoke-the-token)
- [When no notice arrives](#when-no-notice-arrives)

## Before you start

- **Telegram's servers can read every notice.** A chat with a bot is not end-to-end encrypted. teamrig redacts each notice
  before it is sent ([what a notice never holds](../chat.md#what-a-notice-holds-and-never-holds)); decide whether
  task ids, titles and the questions put to you may pass through Telegram at all.
- **The token is a password.** Who holds it can send as the bot and read what is written to it. Give it to no session and
  paste it in no chat with an AI: you save it yourself, in a terminal window of your own.
- **Use a bot for this alone.** A bot that another program already reads may give that program your messages.

## Make the bot

1. In Telegram, open the chat with [@BotFather](https://t.me/BotFather), the account Telegram makes bots with.
2. Send `/newbot`, then answer its two questions: a name, and a user name that ends in `bot`.
3. It answers with the bot's token. Copy it for the next step.
4. Open your new bot's chat, press **Start** and send it any message. A bot cannot write to you before you wrote to it.

## Save the bot's token

Save the token in your system's credential store as `teamrig-chat-telegram`. Each command asks for it and shows
nothing as you paste. Run it in a terminal window of your own, on each machine the team's lead runs on:

| System | Save | Remove |
| --- | --- | --- |
| Windows (Credential Manager) | `cmdkey /generic:teamrig-chat-telegram /user:teamrig /pass` | `cmdkey /delete:teamrig-chat-telegram` |
| macOS (keychain) | `security add-generic-password -U -s teamrig-chat-telegram -a teamrig -w` | `security delete-generic-password -s teamrig-chat-telegram` |
| Linux (Secret Service, `libsecret-tools`) | `secret-tool store --label=teamrig-chat-telegram service teamrig-chat-telegram` | `secret-tool clear service teamrig-chat-telegram` |

## Find your chat's id

The id is a whole number above 0. These commands ask the bot which chats wrote to it. They ask for the token without
showing it, and keep it out of your shell's history and out of the arguments other programs can see.

On macOS and Linux, in bash or zsh:

```sh
(printf 'Bot token: '; read -rs t; echo; printf 'url = "https://api.telegram.org/bot%s/getUpdates"\n' "$t" | curl -sS --config - | grep -oE '"chat":\{"id":[^}]*\}' | sort -u)
```

On Windows, in PowerShell:

```powershell
& { $s = Read-Host 'Bot token' -AsSecureString; $t = [Net.NetworkCredential]::new('', $s).Password; (Invoke-RestMethod "https://api.telegram.org/bot$t/getUpdates").result.message.chat | Sort-Object id -Unique | Format-Table id, type, first_name }
```

Take the `id` of the line with your own name and the type `private`. Anyone who finds the bot can write to it, so a
line with another name is not yours: its id would send the team's notices to that person. A name can be copied, too: if
more than one line could be yours, do not guess. Delete the bot with BotFather's `/deletebot`, make a new one and write
to it first.

If nothing is printed, send the bot a new message and run the command again: Telegram keeps a message for a bot for
a day at most. If it is still empty, or PowerShell says `404` or `401`, the token was not pasted whole.

Never open that address in a browser: the token is part of it, and would stay in the browser's history.

## Tell the team where to send

Only you, the owner, set this: a session may not. In `~/.teamrig/teams/<team>/config.json` add the chat's id, and the
kinds of notice you want on Telegram:

```json
{
  "connectors": {
    "telegram": { "chat": 987654321 }
  },
  "chat": {
    "notices": {
      "decision": ["telegram"],
      "blocker": ["telegram"],
      "page": ["telegram"]
    }
  }
}
```

[The kinds](../chat.md#the-kinds) says what each one tells you. A kind you leave out goes nowhere. Without the `chat`
section, and with Telegram the only chat connector, every kind goes to it. Then run `teamrig check`: it flags a kind
that reaches no connector.

## The test notice

Just before the team's next notice, the first with this token, one test notice arrives in the chat. That is how you see
that the token and the id are right. A new token sends one again. teamrig knows a new token by a one-way digest
it keeps of the last one, never by the token itself.

## Replace or revoke the token

- **Replace it**: send `/revoke` to @BotFather and pick the bot. The old token stops working and you get a new one: see
  that it differs from the old, then save it with the same command as before. The chat's id stays the same.
- **If the token may have leaked**, do that first, before you look for how.
- **Stop the notices**: take the `telegram` section and its name in `chat.notices` out of the config, then remove the saved token
  with the command in the table above. To end the bot itself, send `/deletebot` to @BotFather; that cannot be undone.

## When no notice arrives

The team's lead is told why in its inbox, once a notice could not go:

| What the lead reads | What to do |
| --- | --- |
| its credential `teamrig-chat-telegram` is not saved yet | [Save the token](#save-the-bots-token) on this machine, as the user the team runs as |
| its credential store is locked | Unlock the keychain or sign in to the desktop session; the next notice tries again |
| the app refused its credential | The token was revoked or not pasted whole: [replace it](#replace-or-revoke-the-token) |
| its app could not be reached | Nothing, if it passes: the next notice tries again. Else see whether a proxy or firewall stops `api.telegram.org` |
| a message was refused | Open the bot's chat and press **Start**, or unblock the bot; then see that the id is your own |
