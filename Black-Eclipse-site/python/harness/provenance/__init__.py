"""Per-execution provenance records.

`records.py` owns the SourceRecord table, its redaction/fingerprint rules and the
bounded per-turn/per-thread query. It is deliberately separate from the
large-corpus `sources/` layer (which registers file roots) and from the answer's
`SourceCollector` (which builds citations).
"""

from .records import SourceRecordStore, record_tool_execution

__all__ = ["SourceRecordStore", "record_tool_execution"]
