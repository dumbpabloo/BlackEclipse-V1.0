---
title: Group Conversations
status: Current
last-verified: 2026-12-14
---

# Group Conversations

**Who this is for:** anyone using or extending multi-bot rooms.

A **conversation** is a named, persistent room with ordered bot members and a
durable ordered transcript. Rooms are owned by the Python runtime and stored on
the same `agent-memory.db` connection as Automations, A2A, Tasks and Teams. The
Bots workspace UI is a client of the same service the agent tools call.

## Data model

Tables created idempotently by `python/harness/conversations/store.py`:

| Table | Owns |
|---|---|
| `Conversation` | `id`, `name`, `owner` (default `operator`), nullable `projectId`, `turnPolicy` (`broadcast \| routed \| round_robin \| roundtable \| debate \| pitch_room`), `rrCursor`, optional `image`, timestamps. |
| `ConversationMember` | `(conversationId, botId)` with `ordinal` and `joinedAt`; membership is explicit and ordered. |
| `ConversationMessage` | `id`, `conversationId`, monotonically ordered `seq`, `role` (`operator` or `bot:<botId>`), `botId`, `content`, `createdAt`, `status`, `error`, `taskId`/`runId`/`teamRunId`, JSON `metadata`. |

A room name is **plain user text**: trim/bound it, render it as text, and address
rooms only by id (URLs/queries encode the id). Templates/selectors use React
escaping, never the name.

## Membership and pending bots

- Creating a room with `members: "all"` (or omitting `memberIds`) resolves the
  current bots server-side from the Automation service (same bot filter as
  `bot_list`: tagged `bot`/`monitor`, excluding desks). One operation creates the
  room and adds every current bot in deterministic order.
- Newly created bots never join silently. `conversation_get` / `GET
  /conversations/{id}` returns `pendingBots` (current bots not in the room).
  Joining is always an explicit `conversation_set_members` / UI add.
- A bot deleted from Automation remains in historical attribution only; reads
  fall back to the stored id, and no live turn can run against it.

## Room references in bots

Automation validation checks referenced rooms when the conversation store is
available: an explicit `action.config.roomId` / `conversationId` / `roomName`, a
`room:<id-or-name>` delivery target, or text like "post to Eclipse-Gold-Room"
must resolve to an existing room. Structured references fail with
`ROOM_NOT_FOUND`; text references warn with the same code. Create the room (and
add the bots) through `conversation_create` / `conversation_set_members` before
relying on a bot posting to it. The shared `Eclipse-Gold-Room` room carries the
five GX/RS team bots.

## Turn policy

The policy is stored per room and can be overridden per post:

| Policy | Behaviour |
|---|---|
| `broadcast` | One operator message persists once; every member becomes one subtask in a TeamRun batch, each with its own ordered attributed placeholder message. |
| `routed` | One member: explicit target/mention/reply author, else deterministic name/token routing (first member fallback). |
| `round_robin` | One member per post, advancing the durable `rrCursor`. |

One operator post never relies on the UI to fan out. The room persists the
operator message and one placeholder per targeted member, then delegates through
`TeamService.run(..., autostart=False)` so each member is a real
`TeamService -> A2A -> TaskScheduler -> service.run` task. Synthetic A2A member
ids (`roombot_<botId>`) get an `AgentConfig` built from the bot's chosen agent
preset + bot persona/instructions + narrowed tool surface. Task metadata carries
`conversationId`, `roomId`, `roomMessageId`, `botId` and the member's private
memory bucket; `tasks/bootstrap.py` forwards `conversationId` onto the
`RunRequest`.

`ConversationService` watches the delegated tasks (resumed on boot via
`resume_pending`) and folds each terminal task's real `HarnessRun` output back
into its placeholder message. A failed/cancelled task becomes an error message;
nothing is fabricated. Team budget depth is raised for sibling fan-out in
`team/service.py`, and all members share the turn's root run budget while each
member's config narrows with its own bot `limits`.

## Tools and routes

Model-facing tools (`conversation/tools.py`, on the default agent allowlist,
registered at boot by `install_conversation_layer`):

- `conversation_create` — `name`; omit `memberIds` (or pass `allBots: true`) to
  add every current bot in one operation; optional `memberIds`, `turnPolicy`.
- `conversation_list` / `conversation_get` / `conversation_history` (paged,
  ordered, attributed).
- `conversation_update` — rename / change `turnPolicy`.
- `conversation_set_members` — `add`, `remove`, or `allBots`.
- `conversation_post` — `content`, optional `policy`, `targetBotId`; non-blocking,
  returns the persisted operator message + member placeholders and task handles.
- `conversation_delete`.

Operator-gated routes: `python/harness/routers/conversations.py` (`/conversations`,
`/conversations/{id}`, members, messages). Next proxies through
`src/app/api/conversations/[[...path]]/route.ts`.

## UI

The existing Bots workspace room surface is reused:

- `src/lib/bots/conversations-client.ts` calls the Next proxy.
- `src/lib/bots/groups-store.ts` maps server rooms/messages into the existing
  `BotGroup`/`GroupMessage` UI types, hydrates from the server, migrates legacy
  browser-only rooms on first load, and polls while messages are pending.
- `src/components/bots/group-chat-room.tsx` posts one server turn instead of
  calling the model per member; renders pending member bubbles, attributed
  replies, pending/joinable bot chips, and the room turn policy.
- `src/components/bots/group-chat-dialog.tsx` / `group-settings-dialog.tsx`
  support selecting all bots, explicit membership, and choosing
  `broadcast` / `routed` / `round_robin`.

Legacy `BotRoom`/`BotGroupMessage` Prisma rows from older builds are not the
authority anymore; the one-time migration imports local room identities into
the server conversation service.

## Tests

`python/tests/test_conversations.py`: all-bots resolution, pending new bots,
broadcast fan-out/attribution/order, routed and round-robin single-target turns,
restart/reload history, room-name text validation, and the `conversation_*` tool
flow end to end.
