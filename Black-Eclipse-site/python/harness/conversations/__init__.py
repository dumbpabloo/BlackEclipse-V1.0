"""Persistent multi-bot group conversations.

A conversation is a named room with ordered bot members and a durable,
paged transcript. A room post creates one TeamRun/task per turn through the
existing TeamService -> A2A -> TaskScheduler path, so room turns and team_run
steps share the same execution primitive, budgets and approvals.
"""

from .bootstrap import install_conversation_layer
from .service import (
    CONVERSATION_POLICIES,
    ConversationError,
    ConversationService,
    conversation_for,
)
from .tools import CONVERSATION_TOOLS, register_conversation_tools

__all__ = [
    "CONVERSATION_POLICIES",
    "CONVERSATION_TOOLS",
    "ConversationError",
    "ConversationService",
    "conversation_for",
    "install_conversation_layer",
    "register_conversation_tools",
]
