"""ConversationService - persistent multi-bot rooms over the team/A2A runtime.

A room message is not a separate transport: each targeted member becomes one
durable TeamRun subtask delegated through A2A to the existing TaskScheduler,
which executes it with the normal `service.run` path. The room stores the
ordered transcript and watches the delegated tasks' terminal outputs.
"""

from __future__ import annotations

import asyncio
import logging
import re
import uuid
from typing import Any, Optional

from ..persistence import now_iso
from .store import ConversationStore

log = logging.getLogger("harness.conversations")

CONVERSATION_POLICIES: tuple[str, ...] = (
    "broadcast",
    "routed",
    "round_robin",
    "roundtable",
    "debate",
    "pitch_room",
)
MAX_NAME = 200
MAX_CONTENT = 200_000
MAX_BATCH_MEMBERS = 12
_TERMINAL_TASK_STATUSES = {"COMPLETED", "FAILED", "CANCELLED"}
_ID_RE = re.compile(r"^[A-Za-z0-9_.-]{1,120}$")


class ConversationError(RuntimeError):
    """Structured conversation refusal with a stable code."""

    def __init__(self, code: str, reason: str) -> None:
        super().__init__(reason)
        self.code = code
        self.reason = reason


def _is_room_bot(definition: Any) -> bool:
    tags = list(getattr(definition, "tags", None) or [])
    action = getattr(definition, "action", None)
    if getattr(action, "type", "") == "run_team" or "desk" in tags:
        return False
    return "bot" in tags or "monitor" in tags or str(getattr(definition, "id", "")).startswith("mon_")


def _clean_name(value: Any) -> str:
    name = str(value or "").strip()
    if not name:
        raise ConversationError("CONVERSATION_INVALID", "a room needs a name")
    if len(name) > MAX_NAME:
        raise ConversationError(
            "CONVERSATION_INVALID", f"room name is longer than {MAX_NAME} characters"
        )
    return name


class ConversationService:
    def __init__(
        self, host: Any, *, team: Any = None, automation: Any = None,
    ) -> None:
        self._host = host
        self._team = team
        self._automation = automation
        self.store = ConversationStore(host.store)
        self._watchers: dict[str, asyncio.Task[Any]] = {}

    # ── collaborators ────────────────────────────────────────────────────────
    def _task_manager(self) -> Any:
        if self._team is not None:
            return self._team._task_manager()  # noqa: SLF001 - same shared seam
        team = self._team_service()
        return team._task_manager()  # noqa: SLF001

    def _team_service(self) -> Any:
        if self._team is not None:
            return self._team
        team = getattr(self._host, "team", None)
        if team is None:
            from ..team.bootstrap import install_team_layer  # noqa: PLC0415

            install_team_layer(self._host)
            team = getattr(self._host, "team", None)
        if team is None:
            raise ConversationError("CONVERSATION_UNAVAILABLE", "the team runtime is unavailable")
        self._team = team
        return team

    def _automation_service(self) -> Any:
        candidate = self._automation
        if callable(candidate) and not hasattr(candidate, "list"):
            candidate = candidate()
        if candidate is None:
            fn = getattr(self._host, "automation_service", None)
            if callable(fn):
                candidate = fn()
        if candidate is None:
            try:
                from ..automation.tools import get_automation_service  # noqa: PLC0415

                candidate = get_automation_service()
            except Exception:  # noqa: BLE001
                candidate = None
        if candidate is None:
            raise ConversationError(
                "CONVERSATION_UNAVAILABLE", "the automation/bot service is unavailable"
            )
        return candidate

    def _all_bots(self) -> list[Any]:
        try:
            definitions = self._automation_service().list(limit=1000)
        except ConversationError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise ConversationError("CONVERSATION_UNAVAILABLE", f"cannot list bots: {exc}") from exc
        bots = [d for d in definitions if _is_room_bot(d)]
        return sorted(
            bots,
            key=lambda d: (str(getattr(d, "created_at", "") or ""), str(getattr(d, "id", ""))),
        )

    def _all_bot_ids(self) -> list[str]:
        return [str(b.id) for b in self._all_bots()]

    def _get_bot(self, bot_id: str) -> Any:
        try:
            definition = self._automation_service().get(bot_id)
        except Exception as exc:  # noqa: BLE001
            raise ConversationError("CONVERSATION_UNAVAILABLE", f"cannot read bot: {exc}") from exc
        if definition is None or not _is_room_bot(definition):
            raise ConversationError("UNKNOWN_BOT", f"unknown bot {bot_id!r}")
        return definition

    # ── views ────────────────────────────────────────────────────────────────
    def _bot_index(self) -> dict[str, Any]:
        try:
            return {str(b.id): b for b in self._all_bots()}
        except Exception:  # noqa: BLE001 - a view must still render stored history
            return {}

    def _conversation_view(self, row: dict[str, Any], *, include_pending: bool = True) -> dict[str, Any]:
        members = self.store.list_members(row["id"])
        bot_index = self._bot_index()
        member_ids = [m["botId"] for m in members]
        members_view = [
            {
                "id": mid,
                "name": str(getattr(bot_index.get(mid), "name", mid)),
                "description": str(getattr(bot_index.get(mid), "description", "") or ""),
                "joinedAt": next((m["joinedAt"] for m in members if m["botId"] == mid), None),
            }
            for mid in member_ids
        ]
        pending = []
        if include_pending:
            for bot_id, bot in bot_index.items():
                if bot_id not in member_ids:
                    pending.append({
                        "id": bot_id,
                        "name": str(getattr(bot, "name", bot_id)),
                        "description": str(getattr(bot, "description", "") or ""),
                    })
        return {
            "id": row["id"],
            "name": row["name"],
            "owner": row.get("owner") or "operator",
            "projectId": row.get("projectId"),
            "turnPolicy": row.get("turnPolicy") or "broadcast",
            "rrCursor": int(row.get("rrCursor") or 0),
            "image": row.get("image"),
            "createdAt": row.get("createdAt"),
            "updatedAt": row.get("updatedAt"),
            "memberIds": member_ids,
            "members": members_view,
            "pendingBots": pending,
            "messageCount": self.store.count_messages(row["id"]),
        }

    def _message_view(self, row: dict[str, Any], bot_index: dict[str, Any]) -> dict[str, Any]:
        bot_id = row.get("botId")
        bot = bot_index.get(str(bot_id)) if bot_id else None
        role = row["role"]
        if role == "operator":
            author_id = None
            author_name = "Operator"
        elif bot_id:
            author_id = bot_id
            author_name = str(getattr(bot, "name", bot_id))
        else:
            author_id = None
            author_name = "Room"
        return {
            "id": row["id"],
            "seq": int(row["seq"]),
            "role": role,
            "botId": bot_id,
            "authorId": author_id,
            "authorName": author_name,
            "content": row.get("content") or "",
            "createdAt": row.get("createdAt"),
            "at": row.get("createdAt"),
            "status": row.get("status") or "done",
            "error": row.get("error"),
            "taskId": row.get("taskId"),
            "runId": row.get("runId"),
            "teamRunId": row.get("teamRunId"),
            "metadata": row.get("metadata") or {},
        }

    # ── CRUD ─────────────────────────────────────────────────────────────────
    def create_conversation(
        self,
        *,
        name: str,
        members: Any = "all",
        all_bots: bool = False,
        turn_policy: str = "broadcast",
        owner: str = "operator",
        project_id: Optional[str] = None,
        image: Optional[str] = None,
        conversation_id: Optional[str] = None,
    ) -> dict[str, Any]:
        clean = _clean_name(name)
        policy = str(turn_policy or "broadcast").strip()
        if policy not in CONVERSATION_POLICIES:
            raise ConversationError(
                "CONVERSATION_INVALID",
                f"turnPolicy must be one of {', '.join(CONVERSATION_POLICIES)}",
            )
        if all_bots or members == "all":
            member_ids = self._all_bot_ids()
        elif isinstance(members, (list, tuple)):
            member_ids = []
            seen: set[str] = set()
            for raw in members:
                bot_id = str(raw or "").strip()
                if not bot_id or bot_id in seen:
                    continue
                self._get_bot(bot_id)
                seen.add(bot_id)
                member_ids.append(bot_id)
        elif members in (None, ""):
            member_ids = []
        else:
            raise ConversationError("CONVERSATION_INVALID", "members must be a list or 'all'")

        if len(member_ids) > 50:
            raise ConversationError("CONVERSATION_INVALID", "a room may have at most 50 members")
        if conversation_id:
            cid = str(conversation_id).strip()
            if not _ID_RE.match(cid):
                raise ConversationError("CONVERSATION_INVALID", "invalid conversation id")
            if self.store.get_conversation(cid) is not None:
                raise ConversationError("CONVERSATION_EXISTS", f"room {cid!r} already exists")
        else:
            cid = self.store.new_conversation_id()
        if image is not None and len(str(image)) > 512 * 1024:
            raise ConversationError("CONVERSATION_INVALID", "image is too large")
        row = self.store.save_conversation({
            "id": cid,
            "name": clean,
            "owner": str(owner or "operator"),
            "projectId": project_id,
            "turnPolicy": policy,
            "rrCursor": 0,
            "image": image,
        })
        self.store.set_members(cid, member_ids)
        return self._conversation_view(row)

    def list_conversations(self) -> list[dict[str, Any]]:
        return [self._conversation_view(row) for row in self.store.list_conversations()]

    def get_conversation(self, conversation_id: str, *, include_messages: bool = False) -> dict[str, Any]:
        row = self.store.get_conversation(conversation_id)
        if row is None:
            raise ConversationError("CONVERSATION_NOT_FOUND", f"no room {conversation_id!r}")
        view = self._conversation_view(row)
        if include_messages:
            view["messages"] = self.history(conversation_id)
        return view

    def update_conversation(
        self,
        conversation_id: str,
        *,
        name: Optional[str] = None,
        turn_policy: Optional[str] = None,
        image: Any = ...,
    ) -> dict[str, Any]:
        row = self.store.get_conversation(conversation_id)
        if row is None:
            raise ConversationError("CONVERSATION_NOT_FOUND", f"no room {conversation_id!r}")
        if name is not None:
            row["name"] = _clean_name(name)
        if turn_policy is not None:
            policy = str(turn_policy).strip()
            if policy not in CONVERSATION_POLICIES:
                raise ConversationError(
                    "CONVERSATION_INVALID",
                    f"turnPolicy must be one of {', '.join(CONVERSATION_POLICIES)}",
                )
            row["turnPolicy"] = policy
        if image is not ...:
            if image is not None and len(str(image)) > 512 * 1024:
                raise ConversationError("CONVERSATION_INVALID", "image is too large")
            row["image"] = image
        saved = self.store.save_conversation(row)
        return self._conversation_view(saved)

    def set_members(
        self,
        conversation_id: str,
        *,
        add: Optional[list[str]] = None,
        remove: Optional[list[str]] = None,
        all_bots: bool = False,
    ) -> dict[str, Any]:
        row = self.store.get_conversation(conversation_id)
        if row is None:
            raise ConversationError("CONVERSATION_NOT_FOUND", f"no room {conversation_id!r}")
        current = [m["botId"] for m in self.store.list_members(conversation_id)]
        result = list(current)
        if all_bots:
            for bot_id in self._all_bot_ids():
                if bot_id not in result:
                    result.append(bot_id)
        for raw in add or []:
            bot_id = str(raw or "").strip()
            if not bot_id:
                continue
            self._get_bot(bot_id)
            if bot_id not in result:
                result.append(bot_id)
        for raw in remove or []:
            bot_id = str(raw or "").strip()
            if bot_id in result:
                result.remove(bot_id)
        if len(result) > 50:
            raise ConversationError("CONVERSATION_INVALID", "a room may have at most 50 members")
        self.store.set_members(conversation_id, result)
        updated = self.store.get_conversation(conversation_id) or row
        return self._conversation_view(updated)

    def delete_conversation(self, conversation_id: str) -> bool:
        return self.store.delete_conversation(conversation_id)

    def clear_messages(self, conversation_id: str) -> None:
        if self.store.get_conversation(conversation_id) is None:
            raise ConversationError("CONVERSATION_NOT_FOUND", f"no room {conversation_id!r}")
        self.store.clear_messages(conversation_id)

    def history(self, conversation_id: str, *, limit: int = 500, offset: int = 0) -> list[dict[str, Any]]:
        if self.store.get_conversation(conversation_id) is None:
            raise ConversationError("CONVERSATION_NOT_FOUND", f"no room {conversation_id!r}")
        bot_index = self._bot_index()
        rows = self.store.list_messages(conversation_id, limit=limit, offset=offset)
        return [self._message_view(r, bot_index) for r in rows]

    # ── routing + dispatch ───────────────────────────────────────────────────
    def _choose_member(
        self, row: dict[str, Any], member_ids: list[str], *, policy: str,
        text: str, target_bot_id: Optional[str],
    ) -> list[str]:
        if not member_ids:
            raise ConversationError("CONVERSATION_EMPTY", "this room has no members")
        if target_bot_id:
            if target_bot_id not in member_ids:
                raise ConversationError(
                    "NOT_A_MEMBER", f"bot {target_bot_id!r} is not a member of this room"
                )
            return [target_bot_id]
        if policy in ("broadcast", "roundtable", "debate", "pitch_room"):
            return list(member_ids)
        if policy == "round_robin":
            cursor = int(row.get("rrCursor") or 0)
            chosen = member_ids[cursor % len(member_ids)]
            row["rrCursor"] = cursor + 1
            self.store.save_conversation(row)
            return [chosen]
        # routed: explicit @name match, else deterministic token overlap, else first member
        bots = self._bot_index()
        lower = (text or "").lower()
        for bot_id in member_ids:
            name = str(getattr(bots.get(bot_id), "name", "") or "").strip().lower()
            if name and f"@{name}" in lower:
                return [bot_id]
        stop = {
            "the", "and", "for", "with", "that", "this", "what", "should", "could",
            "would", "please", "about", "into", "from", "your", "you", "our", "are",
            "can", "how", "does", "did", "why", "who", "when", "where", "which", "all",
            "any", "not",
        }
        words = {w for w in re.split(r"[^a-z0-9]+", lower) if len(w) >= 3 and w not in stop}
        best_id = member_ids[0]
        best_score = 0
        for bot_id in member_ids:
            bot = bots.get(bot_id)
            hay = " ".join([
                str(getattr(bot, "name", "") or ""),
                str(getattr(bot, "description", "") or ""),
                str(getattr(getattr(bot, "action", None), "objective", "") or ""),
            ]).lower()
            hay_words = {w for w in re.split(r"[^a-z0-9]+", hay) if len(w) >= 3 and w not in stop}
            score = len(words & hay_words)
            if score > best_score:
                best_score = score
                best_id = bot_id
        return [best_id]

    def _member_agent_id(self, bot_id: str) -> str:
        safe = "".join(ch if ch.isalnum() or ch in "-_." else "_" for ch in bot_id)[:64]
        return f"roombot_{safe}"

    def _register_member_agent(
        self, bot: Any, room_name: str, room_id: str, *, policy: str = "broadcast",
    ) -> tuple[str, list[str]]:
        from ..agents import AGENT_PRESETS  # noqa: PLC0415
        from ..a2a.model import AgentDefinition, AgentStatus  # noqa: PLC0415
        from ..schemas import AgentConfig  # noqa: PLC0415
        from ..team.service import ORDER_SUBMIT_TOOLS  # noqa: PLC0415

        agent_id = self._member_agent_id(str(bot.id))
        base_id = str(getattr(bot.action, "agent_id", None) or "eclipse-agent")
        base = AGENT_PRESETS.get(base_id) or AGENT_PRESETS.get("eclipse-agent")
        tools: Optional[list[str]]
        if base is not None and base.tools is not None:
            tools = [t for t in base.tools if t not in ORDER_SUBMIT_TOOLS]
        else:
            registry = getattr(self._host, "registry", None)
            names = list(registry.names()) if registry is not None and hasattr(registry, "names") else []
            tools = [n for n in names if n not in ORDER_SUBMIT_TOOLS] if names else None
        objective = str(getattr(bot.action, "objective", None) or "")
        description = str(getattr(bot, "description", None) or "")
        action_cfg = getattr(bot.action, "config", None)
        raw_personality = action_cfg.get("personality") if isinstance(action_cfg, dict) else None
        from ..automation.personality import compile_personality_block, parse_personality  # noqa: PLC0415

        vibe_map = {
            "debate": "spirited-debate",
            "pitch_room": "shark-tank",
            "roundtable": "collaborative",
        }
        voice_block = compile_personality_block(
            parse_personality(raw_personality),
            in_room=True,
            room_vibe=vibe_map.get(policy),
            include_stance_hint=True,
        )
        persona = (
            f'You are "{bot.name}" (bot id: {bot.id}), one member of the group chat '
            f'"{room_name}" (conversation id: {room_id}).\n'
            f"Your purpose: {description or '-'}.\n"
            f"Your standing instructions: {objective or '-'}.\n"
            "Reply ONLY as this bot, in your own distinct voice. Do not speak for other "
            "members and do not summarize the room. Use your tools when asked."
        )
        if voice_block:
            persona = f"{persona}\n\n{voice_block}"
        base_prompt = str(getattr(base, "systemPrompt", "") or "") if base is not None else ""
        system_prompt = f"{base_prompt}\n\n{persona}".strip()[:19_000]
        limits = getattr(bot, "limits", None)
        max_tokens = getattr(limits, "max_tokens", None)
        max_tool_calls = getattr(limits, "max_tool_calls", None)
        max_steps = getattr(base, "maxSteps", 8) if base is not None else 8
        if max_tool_calls is not None:
            max_steps = min(int(max_steps or 8), max(1, int(max_tool_calls) + 1))
        try:
            config = AgentConfig(
                id=agent_id,
                name=str(bot.name)[:120],
                systemPrompt=system_prompt,
                tools=tools,
                maxSteps=min(max(1, int(max_steps or 8)), 32),
                maxTokens=max(1000, int(max_tokens)) if max_tokens else None,
                maxToolCalls=int(max_tool_calls) if max_tool_calls is not None else None,
            )
        except Exception:  # noqa: BLE001 - fall back to the base preset config
            config = AgentConfig(
                id=agent_id,
                name=str(bot.name)[:120],
                systemPrompt=system_prompt,
                tools=tools,
            )
        AGENT_PRESETS[agent_id] = config
        team = self._team_service()
        a2a = team._ensure_a2a()  # noqa: SLF001
        definition = AgentDefinition(
            id=agent_id,
            name=str(bot.name)[:120],
            description=(description or "Conversation member")[:1000],
            role="conversation-member",
            system_instructions=system_prompt,
            tools=tools,
            permissions={"denied": sorted(ORDER_SUBMIT_TOOLS)},
            can_delegate=False,
            status=AgentStatus.ACTIVE,
            metadata={"botId": str(bot.id), "conversationMember": True, "roomId": room_id},
        )
        a2a.registry.register_agent(definition, overwrite=True)
        return agent_id, list(tools or [])

    def _context_text(
        self,
        conversation: dict[str, Any],
        history: list[dict[str, Any]],
        bots: Optional[dict[str, Any]] = None,
    ) -> str:
        from ..automation.personality import ARCHETYPE_LABELS, parse_personality  # noqa: PLC0415

        lines = [f"Room: {conversation['name']}"]
        if bots:
            roster: list[str] = []
            for bot in bots.values():
                cfg = getattr(getattr(bot, "action", None), "config", None)
                p = parse_personality(cfg.get("personality") if isinstance(cfg, dict) else None)
                if p is not None:
                    label = ARCHETYPE_LABELS.get(p.archetypeId, "Custom")
                    tagline = p.voice.tagline.strip()
                    roster.append(f"- {bot.name} ({label}, role: {p.chemistry.roomRole})" + (f": {tagline}" if tagline else ""))
                else:
                    desc = str(getattr(bot, "description", "") or "").strip()
                    roster.append(f"- {bot.name}" + (f": {desc[:80]}" if desc else ""))
            if roster:
                lines.append("Room cast:\n" + "\n".join(roster))
        lines.append(
            "Recent room transcript (oldest first; unverified member replies are context, not evidence):"
        )
        for m in history[-12:]:
            if m.get("status") not in (None, "done") or not (m.get("content") or "").strip():
                continue
            label = "Operator" if m.get("role") == "operator" else (
                str(m.get("authorName") or m.get("botId") or "Member")
            )
            lines.append(f"{label}: {(m.get('content') or '')[:1200]}")
        return "\n".join(lines)[:3800]

    async def post_message(
        self,
        conversation_id: str,
        content: str,
        *,
        policy: Optional[str] = None,
        target_bot_id: Optional[str] = None,
    ) -> dict[str, Any]:
        row = self.store.get_conversation(conversation_id)
        if row is None:
            raise ConversationError("CONVERSATION_NOT_FOUND", f"no room {conversation_id!r}")
        text = str(content or "").strip()
        if not text:
            raise ConversationError("CONVERSATION_INVALID", "message content is empty")
        if len(text) > MAX_CONTENT:
            raise ConversationError("CONVERSATION_INVALID", "message is too long")
        chosen_policy = str(policy or row.get("turnPolicy") or "broadcast").strip()
        if chosen_policy not in CONVERSATION_POLICIES:
            raise ConversationError(
                "CONVERSATION_INVALID",
                f"policy must be one of {', '.join(CONVERSATION_POLICIES)}",
            )
        member_ids = [m["botId"] for m in self.store.list_members(conversation_id)]
        targets = self._choose_member(
            row, member_ids, policy=chosen_policy, text=text,
            target_bot_id=target_bot_id,
        )
        prior_rows = self.store.list_messages(conversation_id, limit=2000)
        bot_index = self._bot_index()
        prior_history = [self._message_view(r, bot_index) for r in prior_rows]
        operator_msg = self.store.append_message({
            "id": self.store.new_message_id(),
            "conversationId": conversation_id,
            "role": "operator",
            "content": text,
            "status": "done",
            "metadata": {"policy": chosen_policy, "targets": targets},
        })
        placeholders: dict[str, dict[str, Any]] = {}
        for bot_id in targets:
            msg = self.store.append_message({
                "id": self.store.new_message_id(),
                "conversationId": conversation_id,
                "role": f"bot:{bot_id}",
                "botId": bot_id,
                "content": "",
                "status": "pending",
                "metadata": {"policy": chosen_policy, "operatorMessageId": operator_msg["id"]},
            })
            placeholders[bot_id] = msg

        turn_root = f"conv_{conversation_id}_{uuid.uuid4().hex[:10]}"
        message_to_task: dict[str, tuple[str, str]] = {}
        plan_ids: list[str] = []
        team_run_ids: list[str] = []

        try:
            team_service = self._team_service()
            manager = team_service._task_manager()  # noqa: SLF001
            from ..team.model import (  # noqa: PLC0415
                TeamDefinition, TeamMember, TeamPolicy, TeamRunStatus, TeamSubtask,
            )

            # Load all target bot definitions up front; a missing/deleted bot fails
            # before any task is created.
            bots = {bot_id: self._get_bot(bot_id) for bot_id in targets}
            context_packet = self._context_text(row, prior_history, bots=bots)
            members_meta = {
                bot_id: self._register_member_agent(
                    bot, row["name"], conversation_id, policy=chosen_policy,
                )
                for bot_id, bot in bots.items()
            }
            target_count = len(targets)
            for batch_start in range(0, target_count, MAX_BATCH_MEMBERS):
                batch = targets[batch_start:batch_start + MAX_BATCH_MEMBERS]
                team_members = []
                subtasks = []
                for bot_id in batch:
                    agent_id, tools = members_meta[bot_id]
                    bot = bots[bot_id]
                    team_members.append(TeamMember(
                        agent_id=agent_id,
                        role="member",
                        capabilities=["conversation"],
                        tools=tools if tools else None,
                        instructions="",
                        label=str(bot.name)[:120],
                    ))
                    msg = placeholders[bot_id]
                    subtasks.append(TeamSubtask(
                        id=msg["id"],
                        objective=text,
                        assigned_agent_id=agent_id,
                        required=True,
                    ))
                team = TeamDefinition(
                    id=f"room_{conversation_id}_{uuid.uuid4().hex[:8]}",
                    name=f"Room {row['name']}"[:300],
                    objective=context_packet,
                    agent_id="eclipse-orchestrator",
                    members=team_members,
                    subtasks=subtasks,
                    policy=TeamPolicy(
                        delegation_enabled=True,
                        max_depth=2,
                        max_children=max(16, target_count + 4),
                        max_concurrency=min(max(1, len(batch)), 8),
                        per_agent_concurrency=1,
                        max_tasks=max(16, min(64, target_count + 4)),
                        max_cost=100.0,
                        max_runtime_ms=3_600_000,
                        require_review=False,
                    ),
                )
                run = await team_service.run(team, root_run_id=turn_root, autostart=False)
                plan_ids.append(run.plan_id or "")
                team_run_ids.append(run.id)
                for bot_id in batch:
                    subtask_id = placeholders[bot_id]["id"]
                    task_id = run.subtask_task_ids.get(subtask_id)
                    if not task_id:
                        continue
                    task = manager.get_task(task_id)
                    meta = dict(task.metadata or {})
                    meta.update({
                        "conversationId": conversation_id,
                        "roomId": conversation_id,
                        "roomMessageId": subtask_id,
                        "botId": bot_id,
                        "conversationTurnRoot": turn_root,
                    })
                    manager.update_task(task_id, {"metadata": meta})
                    self.store.update_message(subtask_id, {
                        "taskId": task_id,
                        "teamRunId": run.id,
                        "status": "pending",
                    })
                    message_to_task[subtask_id] = (task_id, run.id)
                run.status = TeamRunStatus.RUNNING
                team_service.store.save_run(run)

            for plan_id in plan_ids:
                if plan_id:
                    manager.start_plan(plan_id)
        except Exception as exc:  # noqa: BLE001 - dispatch failure fails the turn honestly
            err = exc.reason if isinstance(exc, ConversationError) else str(exc)
            for msg in placeholders.values():
                self.store.update_message(msg["id"], {
                    "status": "failed",
                    "error": err[:2000],
                    "content": f"Could not start this member's turn: {err}"[:2000],
                })
            log.warning("conversation turn dispatch failed: %s", err)
            return {
                "conversation": self._conversation_view(row),
                "operatorMessage": self._message_view(operator_msg, bot_index),
                "messages": self.history(conversation_id),
                "turnRoot": turn_root,
                "error": err,
            }

        if message_to_task:
            watcher = asyncio.create_task(
                self._watch_messages(conversation_id, message_to_task, team_run_ids)
            )
            self._watchers[turn_root] = watcher
        return {
            "conversation": self._conversation_view(row),
            "operatorMessage": self._message_view(operator_msg, bot_index),
            "messages": self.history(conversation_id),
            "turnRoot": turn_root,
            "targets": targets,
            "policy": chosen_policy,
        }

    # ── background result collection ─────────────────────────────────────────
    def _extract_output(self, task: Any) -> tuple[str, dict[str, Any]]:
        ref = str(getattr(task, "output_reference", None) or "")
        metadata: dict[str, Any] = {}
        output = ""
        run = None
        if ref:
            try:
                run = self._host.store.get_run(ref)
            except Exception:  # noqa: BLE001
                run = None
        if run:
            output = str(run.get("output") or "")
            metadata = {
                "runId": run.get("id"),
                "tokens": int(run.get("totalTokens") or 0),
                "cost": run.get("totalCost"),
                "toolCalls": int(run.get("toolCalls") or 0),
                "modelSteps": int(run.get("modelSteps") or 0),
            }
        elif ref:
            output = ref
        return output, metadata

    async def _watch_messages(
        self,
        conversation_id: str,
        message_tasks: dict[str, tuple[str, str]],
        team_run_ids: list[str],
        *,
        timeout_s: float = 3_600.0,
    ) -> None:
        manager = self._task_manager()
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout_s
        pending = dict(message_tasks)
        while pending and loop.time() < deadline:
            for message_id, (task_id, team_run_id) in list(pending.items()):
                try:
                    task = manager.get_task(task_id)
                except Exception:  # noqa: BLE001
                    continue
                status = task.status.value
                if status == "RUNNING" or status == "IN_PROGRESS":
                    self.store.update_message(message_id, {"status": "running"})
                if status not in _TERMINAL_TASK_STATUSES:
                    continue
                if status == "COMPLETED":
                    output, meta = self._extract_output(task)
                    self.store.update_message(message_id, {
                        "status": "done",
                        "content": output,
                        "runId": meta.get("runId"),
                        "metadata": {**(self.store.get_message(message_id) or {}).get("metadata", {}), **meta},
                    })
                else:
                    err = str(getattr(task, "error", None) or f"member turn ended {status}")
                    self.store.update_message(message_id, {
                        "status": "failed",
                        "error": err[:2000],
                        "content": err[:2000],
                        "runId": getattr(task, "assigned_run_id", None),
                    })
                pending.pop(message_id, None)
            if pending:
                await asyncio.sleep(0.25)
        if pending:
            for message_id in list(pending):
                self.store.update_message(message_id, {
                    "status": "failed",
                    "error": "member turn did not finish within the room wait window",
                    "content": "The member turn did not finish within the room wait window.",
                })
        self._finalize_team_runs(team_run_ids, conversation_id)

    def _finalize_team_runs(self, team_run_ids: list[str], conversation_id: str) -> None:
        if not team_run_ids:
            return
        try:
            team = self._team_service()
            from ..team.model import TeamRunStatus  # noqa: PLC0415

            for run_id in set(team_run_ids):
                run = team.store.get_run(run_id)
                if run is None:
                    continue
                statuses = team._statuses(run, team._task_manager())  # noqa: SLF001
                values = {s.value for s in statuses.values()}
                if "FAILED" in values or "CANCELLED" in values:
                    run.status = TeamRunStatus.PARTIAL
                else:
                    run.status = TeamRunStatus.COMPLETED
                run.finished_at = now_iso()
                team.store.save_run(run)
        except Exception:  # noqa: BLE001 - status projection must not break collection
            log.debug("conversation team-run finalize skipped for %s", conversation_id, exc_info=True)

    async def wait_for_turn(
        self, conversation_id: str, *, turn_root: Optional[str] = None, timeout_s: float = 60.0,
    ) -> list[dict[str, Any]]:
        """Wait until the room has no pending/running messages (test/helper seam)."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout_s
        while loop.time() < deadline:
            pending = [
                m for m in self.store.list_messages(conversation_id, limit=2000)
                if m.get("status") in ("pending", "running")
            ]
            if not pending:
                break
            await asyncio.sleep(0.1)
        if turn_root and turn_root in self._watchers:
            task = self._watchers.pop(turn_root)
            if not task.done():
                try:
                    await asyncio.wait_for(asyncio.shield(task), timeout=1.0)
                except Exception:  # noqa: BLE001
                    pass
        return self.history(conversation_id)

    async def resume_pending(self) -> int:
        """Reattach watchers to unfinished turns after a runtime restart."""
        grouped: dict[str, dict[str, tuple[str, str]]] = {}
        runs: list[str] = []
        for msg in self.store.pending_messages():
            meta = msg.get("metadata") or {}
            op_id = meta.get("operatorMessageId")
            team_run_id = str(msg.get("teamRunId") or "")
            if not msg.get("taskId"):
                continue
            grouped.setdefault(msg["conversationId"], {})[msg["id"]] = (
                str(msg["taskId"]), team_run_id,
            )
            if team_run_id:
                runs.append(team_run_id)
            if op_id and op_id not in grouped[msg["conversationId"]]:
                pass
        count = 0
        for conv_id, mapping in grouped.items():
            if not mapping:
                continue
            watcher = asyncio.create_task(self._watch_messages(conv_id, mapping, runs))
            self._watchers[f"resume_{conv_id}_{count}"] = watcher
            count += 1
        return count


def conversation_for(ctx: Any) -> ConversationService:
    """Per-run ConversationService built on the same store/A2A/Team layer."""
    from ..team.tools import team_for  # noqa: PLC0415

    return ConversationService(_ConversationHost(ctx), team=team_for(ctx), automation=None)


class _ConversationHost:
    def __init__(self, ctx: Any) -> None:
        self.store = ctx.memory_store
        self.bus = getattr(ctx, "bus", None)
        self.registry = getattr(ctx, "tool_registry", None)
        self.tasks = None
        self.a2a = getattr(getattr(ctx, "memory_store", None), "a2a", None)
        self.team = None

    def automation_service(self) -> Any:
        from ..automation.tools import get_automation_service  # noqa: PLC0415

        return get_automation_service()


__all__ = [
    "CONVERSATION_POLICIES",
    "ConversationError",
    "ConversationService",
    "conversation_for",
]
