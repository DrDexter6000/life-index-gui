"""Provenance Ledger, bounded conversation store, and query_response.v1 builder.

Core invariants:
1. Every evidence `rel_path` in the final response MUST exist in the per-turn /
   per-conversation Provenance Ledger populated exclusively from real read-only
   Life Index tool outputs (never fabricated by model prose).
2. `top-level mode` MUST equal `answer.mode` (matching GUI Zod `superRefine`).
3. If surviving grounded evidence is empty, `mode` MUST be `"UNGROUNDED"` with
   `evidence == []` — never `"GROUNDED"` with empty evidence.
4. Conversation history stays strictly in bounded LRU+TTL memory; diary prose is
   never written to disk logs by Orbit.
"""

from __future__ import annotations

from collections import Counter, OrderedDict
from dataclasses import dataclass, field
import re
import time
from typing import Any


@dataclass(frozen=True)
class VerifiedEvidence:
    """Single canonical evidence item populated solely from CLI/MCP tool output."""

    id: str
    rel_path: str
    title: str
    date: str
    snippet: str = ""
    entry_kind: str = "journal"
    source: str = "life-index"

    def to_wire_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "rel_path": self.rel_path,
            "title": self.title,
            "date": self.date,
            "snippet": self.snippet,
            "entry_kind": self.entry_kind,
            "source": self.source,
        }


def normalize_rel_path(value: str | None) -> str:
    if not value or not isinstance(value, str):
        return ""
    cleaned = value.strip().replace("\\", "/")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    return cleaned


_MD_H1_RE = re.compile(r"^\s*#\s+(.+?)\s*$")
_ISO_DATE_IN_PATH_RE = re.compile(r"(\d{4}-\d{2}-\d{2})")
_RAW_JOURNAL_FILENAME_RE = re.compile(
    r"^(?:Journals/\d{4}/\d{2}/)?life-index_\d{4}-\d{2}-\d{2}_\d+(?:\.md)?$",
    re.I,
)
_CITE_TOKEN_RE = re.compile(r"\[\[cite:([^\]]+)\]\]")


def _strip_mark_tags(text: str) -> str:
    return re.sub(r"</?mark>", "", text).strip()


def _extract_heading_title(text: str) -> str:
    for line in (text or "").splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        match = _MD_H1_RE.match(stripped)
        if match:
            return match.group(1).strip()
        break
    return ""


def _clean_snippet(raw_text: str, title: str = "") -> str:
    cleaned = _strip_mark_tags(raw_text)
    if not cleaned:
        return ""
    # Strip leading `# Heading` markdown decoration from legacy entries
    cleaned = re.sub(r"^\s*#{1,6}\s+", "", cleaned).strip()
    if title and cleaned.startswith(title):
        remainder = cleaned[len(title):].lstrip(" ：:—-\n\t")
        if remainder:
            cleaned = remainder
    return cleaned


#: A phrase whose object is the citation itself ("出自 [[cite:…]]", "例如 [[cite:…]]、[[cite:…]]").
_DANGLING_SOURCE_RE = re.compile(r"((?:出自|来自|参见|详见|源自|例如|比如|从|、)[ \t：:]*)\[\[cite:([^\]]+)\]\]")
#: ``Journals/….md`` typed as text: not inside a token, a link target or a URL.
_BARE_PATH_RE = re.compile(
    r"(?<![\w/:(\[])`?(Journals/\d{4}/\d{2}/[\w.-]+?\.md)`?(?![\w\]])"
)
_CITE_FOOTER_RE = re.compile(
    r"\s*[\[【](?:已核验引文|已核验引用|Verified citations?)\s*[:：][^\]】]*[\]】]",
    re.IGNORECASE,
)
#: Retriever telemetry fields the model must never echo in prose.
_TELEMETRY_KV_RE = re.compile(
    r"[\"'`]?(?:has_more|partial_reasons|threshold_excluded)[\"'`]?\s*[:=]\s*"
    r"(?:[\"'][^\"'\n]*[\"']|\[[^\]\n]*\]|\{[^}\n]*\}|[^\s,，。；;）)\n]+)",
    re.IGNORECASE,
)
_TELEMETRY_COMPLETE_RE = re.compile(
    r"[\"'`]?complete[\"'`]?\s*[:=]\s*[\"'`]?(?:true|false)[\"'`]?",
    re.IGNORECASE,
)
_TELEMETRY_BARE_RE = re.compile(
    r"`?(?:has_more|partial_reasons|threshold_excluded)`?",
    re.IGNORECASE,
)
_ABSENCE_CLAIM_ZH_RE = re.compile(
    r"(?:未找到|没有找到|没找到|未检索到|没有检索到|查不到|找不到|无任何|没有任何"
    r"|没有[^。！？\n]{0,24}(?:记录|日记|内容|条目|信息|相关)"
    r"|无相关记录|无匹配记录|不存在[^。！？\n]{0,12}记录|档案(?:里|中)?(?:没有|无)"
    r"|没有关于[^。！？\n]{0,24}的(?:记录|记载))"
)
_ABSENCE_CLAIM_EN_RE = re.compile(
    r"\b(?:no records? found|not found|no matching (?:records?|entries)|"
    r"(?:did not|didn't|could not|couldn't) find|no evidence|nothing found|no relevant records?)\b",
    re.IGNORECASE,
)


def _strip_retriever_telemetry(text: str) -> str:
    """Remove echoed internal retriever JSON/protocol fields from prose."""
    if not text:
        return ""
    cleaned = _TELEMETRY_KV_RE.sub("", text)
    cleaned = _TELEMETRY_COMPLETE_RE.sub("", cleaned)
    cleaned = _TELEMETRY_BARE_RE.sub("", cleaned)
    cleaned = re.sub(r"[（(]\s*[)）]", "", cleaned)
    cleaned = re.sub(r"[\[【]\s*[\]】]", "", cleaned)
    cleaned = re.sub(r"([,，、]\s*){2,}", r"\1", cleaned)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    cleaned = re.sub(r"[ \t]+\n", "\n", cleaned)
    return re.sub(r"\n{3,}", "\n\n", cleaned)


def _citation_link(raw_path: str, ledger: ProvenanceLedger | None, line: str) -> str:
    """Citation as visible text: a Markdown link when the ledger verified the entry.

    The link target stays archive-relative (``Journals/….md``); the reader UI
    owns its own routes. A title the line already shows is not repeated.
    """
    label, item = _citation_label(raw_path, ledger)
    if item is None:
        return label
    title = (item.title or "").strip()
    if item.date and title and title in line:
        label = item.date.strip()
    safe_label = label.replace("[", "［").replace("]", "］").replace("|", "｜")
    return f"[{safe_label}]({item.rel_path})"


def _citation_label(
    raw_path: str, ledger: ProvenanceLedger | None
) -> tuple[str, VerifiedEvidence | None]:
    """Human-readable label (never empty) and the ledger entry behind it, if any."""
    norm = normalize_rel_path(raw_path)
    item: VerifiedEvidence | None = None
    if ledger is not None:
        resolved = ledger.resolve_cited([norm])
        if not resolved and norm and not norm.startswith("Journals/"):
            resolved = ledger.resolve_cited([f"Journals/{norm.lstrip('/')}"])
        if resolved:
            item = resolved[0]
        else:
            basename = norm.rsplit("/", 1)[-1]
            if basename:
                for candidate in ledger.all_evidence():
                    if candidate.rel_path.rsplit("/", 1)[-1] == basename:
                        item = candidate
                        break

    if item is not None:
        title = (item.title or "").strip()
        date_val = (item.date or "").strip()
        filename = item.rel_path.rsplit("/", 1)[-1]
        title_usable = (
            bool(title)
            and title != filename
            and not _RAW_JOURNAL_FILENAME_RE.match(title)
        )
        if title_usable:
            return (f"《{title}》({date_val})" if date_val else f"《{title}》"), item
        if date_val:
            return date_val, item

    date_match = _ISO_DATE_IN_PATH_RE.search(norm)
    if date_match:
        return date_match.group(1), item
    stem = norm.rsplit("/", 1)[-1]
    if stem.endswith(".md"):
        stem = stem[:-3]
    return stem or "相关记录", item


def _cite_bare_paths(line: str) -> str:
    """Treat an archive path the model typed out as the citation it stands for.

    A path repeated next to its own token is dropped; a lone one becomes a
    source phrase's object or a table cell, so readers never see a file name.
    """
    cited = {normalize_rel_path(token) for token in _CITE_TOKEN_RE.findall(line)}

    def _replace(match: re.Match[str]) -> str:
        path = normalize_rel_path(match.group(1))
        return "" if path in cited else f"[[cite:{path}]]"

    return _BARE_PATH_RE.sub(_replace, line)


def strip_cite_tokens(text: str, ledger: ProvenanceLedger | None = None) -> str:
    """Clean internal `[[cite:...]]` markers from prose without emptying table cells.

    Inside Markdown table rows (lines containing ``|``), citation tokens are
    replaced with a link to the verified entry so a citation-only cell never
    renders blank. In prose, tokens and ``[已核验引文: ...]`` footers are
    stripped cleanly, except right after a phrase that needs it ("出自 …"), where
    dropping the token would leave the sentence dangling.
    """
    lines: list[str] = []
    for raw_line in (text or "").split("\n"):
        raw_line = _cite_bare_paths(raw_line)
        if "|" in raw_line:
            line = _CITE_TOKEN_RE.sub(
                lambda match, row=_CITE_TOKEN_RE.sub("", raw_line): _citation_link(
                    match.group(1), ledger, row
                ),
                raw_line,
            )
            line = _CITE_FOOTER_RE.sub("", line)
            line = re.sub(r"[ \t]{2,}", " ", line)
        else:
            line = _DANGLING_SOURCE_RE.sub(
                lambda match: match.group(1) + _citation_link(match.group(2), ledger, ""),
                raw_line,
            )
            line = _CITE_TOKEN_RE.sub("", line)
            line = _CITE_FOOTER_RE.sub("", line)
            line = re.sub(r"[\[【]\s*[\]】]", "", line)
            line = re.sub(r"[ \t]{2,}", " ", line)
            line = re.sub(r" +([，。！？；、.,!?;])", r"\1", line)
        lines.append(line.strip())
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def _states_absence(summary: str) -> bool:
    return bool(
        _ABSENCE_CLAIM_ZH_RE.search(summary or "")
        or _ABSENCE_CLAIM_EN_RE.search(summary or "")
    )


def _evidence_referenced_in_prose(item: VerifiedEvidence, prose: str) -> bool:
    title = (item.title or "").strip()
    if title and not _RAW_JOURNAL_FILENAME_RE.match(title) and title in prose:
        return True
    date_val = (item.date or "").strip()
    if not date_val:
        return False
    if date_val in prose:
        return True
    date_match = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})", date_val)
    if date_match:
        year, month, day = date_match.groups()
        zh_full = f"{year}年{int(month)}月{int(day)}日"
        zh_padded = f"{year}年{month}月{day}日"
        return zh_full in prose or zh_padded in prose
    return False


def _month_day(date_val: str | None) -> tuple[int, int] | None:
    match = re.match(r"^\d{4}-(\d{1,2})-(\d{1,2})", (date_val or "").strip())
    return (int(match.group(1)), int(match.group(2))) if match else None


def _prose_names_day(date_val: str, prose: str) -> bool:
    """``12月21日``, with the right year whenever the prose gives one."""
    day = _month_day(date_val)
    if day is None:
        return False
    if date_val[:10] in prose:
        return True
    mentions = re.finditer(rf"(?:(\d{{4}})年)?(?<!\d)0?{day[0]}月0?{day[1]}日", prose)
    return any(mention.group(1) in (None, date_val[:4]) for mention in mentions)


def _uniquely_referenced(items: list[VerifiedEvidence], prose: str) -> list[VerifiedEvidence]:
    """Entries the prose can only mean: named by title, or the sole entry read for a date it names."""
    day_counts = Counter(_month_day(item.date) for item in items)
    found: list[VerifiedEvidence] = []
    for item in items:
        title = (item.title or "").strip()
        named = len(title) >= 4 and not _RAW_JOURNAL_FILENAME_RE.match(title) and title in prose
        dated = day_counts[_month_day(item.date)] == 1 and _prose_names_day(item.date or "", prose)
        if named or dated:
            found.append(item)
    return found


def describe_tool_call(name: str, arguments: dict[str, Any], ledger: ProvenanceLedger) -> str:
    """What a tool call is doing, in the reader's words."""
    if name == "search":
        words = " ".join(str(arguments.get("query") or "").split())
        if words:
            return f"正在查找“{words[:24]}{'…' if len(words) > 24 else ''}”"
        return "正在按日期翻看日记"
    if name == "journal_get":
        path = normalize_rel_path(str(arguments.get("path") or arguments.get("rel_path") or ""))
        known = next((item for item in ledger.all_evidence() if item.rel_path == path), None)
        title = (known.title or "").strip() if known else ""
        if title and not _RAW_JOURNAL_FILENAME_RE.match(title):
            return f"正在读《{title}》"
        return "正在读其中一篇日记"
    if name == "brief":
        return "正在看近期的概况"
    return "正在查阅日记"


def extract_evidence_from_tool_result(tool_name: str, payload: Any) -> list[VerifiedEvidence]:
    """Deterministically harvest verified archive evidence from a read-only CLI/MCP result."""
    if not isinstance(payload, dict):
        return []

    items: list[VerifiedEvidence] = []
    seen: set[str] = set()

    def _record(raw: dict[str, Any]) -> None:
        rel_path = normalize_rel_path(raw.get("rel_path") or raw.get("path"))
        if not rel_path or rel_path in seen:
            return
        seen.add(rel_path)

        entry_id = str(raw.get("id") or raw.get("entry_id") or rel_path)
        raw_content = raw.get("content") if isinstance(raw.get("content"), str) else ""
        raw_snippet_text = str(raw.get("snippet") or raw.get("abstract") or raw.get("excerpt") or "")

        raw_title = str(raw.get("title") or "").strip()
        if not raw_title or _RAW_JOURNAL_FILENAME_RE.match(raw_title):
            heading_title = _extract_heading_title(raw_content) or _extract_heading_title(raw_snippet_text)
            display_label = str(raw.get("display_label") or "").strip()
            raw_title = heading_title or (
                display_label if display_label and not _RAW_JOURNAL_FILENAME_RE.match(display_label) else ""
            ) or raw_title

        date_val = str(raw.get("date") or "").strip()
        if not date_val:
            date_match = _ISO_DATE_IN_PATH_RE.search(rel_path)
            if date_match:
                date_val = date_match.group(1)

        if not raw_snippet_text and raw_content:
            raw_snippet_text = raw_content[:260]
        # CLI v2.1.0 (TOKENIZER_VERSION=3) emits lossless snippets, so the
        # author's spacing is kept verbatim: no CJK tokenizer-gap repair here.
        snippet = _clean_snippet(raw_snippet_text, title=raw_title)[:240]
        entry_kind = str(raw.get("entry_kind") or raw.get("kind") or "journal").strip() or "journal"

        items.append(
            VerifiedEvidence(
                id=entry_id,
                rel_path=rel_path,
                title=raw_title or rel_path.rsplit("/", 1)[-1],
                date=date_val,
                snippet=snippet,
                entry_kind=entry_kind,
            )
        )

    if tool_name == "search":
        data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
        for key in ("merged_results", "results", "l2_results", "l1_results", "items"):
            bucket = data.get(key)
            if isinstance(bucket, list):
                for entry in bucket:
                    if isinstance(entry, dict):
                        _record(entry)
    elif tool_name == "journal_get":
        data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
        journal = data.get("journal") if isinstance(data.get("journal"), dict) else data
        if isinstance(journal, dict):
            _record(journal)
    elif tool_name == "brief":
        data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
        for key in ("on_this_day", "recent_entries", "recently_touched"):
            bucket = data.get(key)
            if isinstance(bucket, list):
                for entry in bucket:
                    if isinstance(entry, dict):
                        _record(entry)
        digest_status = data.get("digest_status")
        if isinstance(digest_status, dict):
            touched = digest_status.get("recently_touched")
            if isinstance(touched, list):
                for entry in touched:
                    if isinstance(entry, dict):
                        _record(entry)

    return items


class ProvenanceLedger:
    """Per-conversation ledger of every `rel_path` actually returned by read-only tools."""

    def __init__(self) -> None:
        self._entries: dict[str, VerifiedEvidence] = {}
        self._turn_paths: list[str] = []

    def begin_turn(self) -> None:
        self._turn_paths = []

    def record(self, items: list[VerifiedEvidence]) -> list[VerifiedEvidence]:
        newly_added: list[VerifiedEvidence] = []
        for item in items:
            key = item.rel_path
            if key not in self._entries:
                self._entries[key] = item
                newly_added.append(item)
            else:
                # Upgrade snippet/title if a later `journal_get` returned richer metadata
                existing = self._entries[key]
                if len(item.snippet) > len(existing.snippet) or (
                    existing.title == existing.rel_path.rsplit("/", 1)[-1] and item.title != existing.title
                ):
                    self._entries[key] = item
            if key not in self._turn_paths:
                self._turn_paths.append(key)
        return newly_added

    def all_evidence(self) -> list[VerifiedEvidence]:
        return list(self._entries.values())

    def turn_evidence(self) -> list[VerifiedEvidence]:
        return [self._entries[p] for p in self._turn_paths if p in self._entries]

    def resolve_cited(self, claimed_paths: list[str]) -> list[VerifiedEvidence]:
        """Return strictly the intersection of model-claimed paths and ledger-verified paths."""
        resolved: list[VerifiedEvidence] = []
        seen: set[str] = set()
        for raw in claimed_paths:
            norm = normalize_rel_path(raw)
            if not norm or norm in seen:
                continue
            item = self._entries.get(norm)
            if item is not None:
                seen.add(norm)
                resolved.append(item)
        return resolved


@dataclass
class ConversationSession:
    conversation_id: str
    messages: list[dict[str, str]] = field(default_factory=list)
    ledger: ProvenanceLedger = field(default_factory=ProvenanceLedger)
    updated_at: float = field(default_factory=time.monotonic)


class ConversationStore:
    """Bounded LRU + TTL in-memory conversation store (zero disk persistence)."""

    def __init__(self, max_conversations: int = 64, ttl_seconds: int = 3600, max_turns: int = 16) -> None:
        self._max_conversations = max_conversations
        self._ttl_seconds = ttl_seconds
        self._max_turns = max_turns
        self._sessions: OrderedDict[str, ConversationSession] = OrderedDict()

    def _evict_expired(self, now: float) -> None:
        expired = [cid for cid, sess in self._sessions.items() if now - sess.updated_at > self._ttl_seconds]
        for cid in expired:
            self._sessions.pop(cid, None)

    def get_or_create(self, conversation_id: str) -> tuple[ConversationSession, bool]:
        """Return `(session, existed)` so callers can report restart/new-session state honestly."""
        now = time.monotonic()
        self._evict_expired(now)
        existing = self._sessions.get(conversation_id)
        if existing is not None:
            existing.updated_at = now
            self._sessions.move_to_end(conversation_id)
            return existing, True

        session = ConversationSession(conversation_id=conversation_id, updated_at=now)
        self._sessions[conversation_id] = session
        while len(self._sessions) > self._max_conversations:
            self._sessions.popitem(last=False)
        return session, False

    def append_turn(
        self,
        conversation_id: str,
        user_query: str,
        assistant_answer: str,
        cited_paths: list[str] | None = None,
    ) -> None:
        session, _ = self.get_or_create(conversation_id)
        session.messages.append({"role": "user", "content": user_query})
        stored_answer = assistant_answer
        if cited_paths:
            cite_footer = " ".join(f"[[cite:{path}]]" for path in cited_paths[:12])
            stored_answer = f"{assistant_answer}\n\n[已核验引文: {cite_footer}]"
        session.messages.append({"role": "assistant", "content": stored_answer})
        max_messages = self._max_turns * 2
        if len(session.messages) > max_messages:
            session.messages = session.messages[-max_messages:]
        session.updated_at = time.monotonic()

    def clear(self) -> int:
        """Clear all in-memory conversations and return how many were removed."""
        count = len(self._sessions)
        self._sessions.clear()
        return count


_REL_PATH_PATTERN = re.compile(r"(?:Journals|Fragments|Digests)/\d{4}/\d{2}/[A-Za-z0-9._-]+\.md")
_DSML_BLOCK_RE = re.compile(
    r"<\s*(?:[｜|]\s*)+DSML\s*(?:[｜|]\s*)+[^>]*>[\s\S]*?(?:</\s*(?:[｜|]\s*)+DSML\s*(?:[｜|]\s*)+[^>]*>|$)",
    re.IGNORECASE,
)
_DSML_TAG_RE = re.compile(
    r"</?\s*(?:[｜|]\s*)+DSML\s*(?:[｜|]\s*)+[^>]*>",
    re.IGNORECASE,
)
_DSML_LINE_FRAGMENT_RE = re.compile(
    r"(?:^|\n)\s*(?:[｜|]\s*)+DSML\s*(?:[｜|]\s*)+[^\n>]*>",
    re.IGNORECASE,
)
_XML_TOOL_BLOCK_RE = re.compile(
    r"<(?:function_calls|tool_call|minimax:tool_call)\b[^>]*>[\s\S]*?(?:</(?:function_calls|tool_call|minimax:tool_call)>|$)",
    re.IGNORECASE,
)


def contains_raw_tool_markup(text: str) -> bool:
    """Detect leaked raw model tool-call markup (e.g. DeepSeek DSML or XML calls)."""
    if not text:
        return False
    return bool(
        _DSML_TAG_RE.search(text)
        or _DSML_LINE_FRAGMENT_RE.search(text)
        or _XML_TOOL_BLOCK_RE.search(text)
        or ("DSML" in text and ("｜" in text or "|" in text))
    )


def strip_raw_tool_markup(text: str) -> str:
    """Remove leaked raw DSML / XML tool-call markup from model synthesis output."""
    if not text:
        return ""
    cleaned = _DSML_BLOCK_RE.sub("", text)
    cleaned = _DSML_TAG_RE.sub("", cleaned)
    cleaned = _DSML_LINE_FRAGMENT_RE.sub("", cleaned)
    cleaned = _XML_TOOL_BLOCK_RE.sub("", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


def extract_mentioned_rel_paths(text: str) -> list[str]:
    """Extract candidate canonical paths from `[[cite:...]]` tokens and inline mentions."""
    raw = text or ""
    found: list[str] = []
    for token in _CITE_TOKEN_RE.findall(raw):
        norm = normalize_rel_path(token)
        if norm:
            found.append(norm)
    for match in _REL_PATH_PATTERN.findall(raw):
        norm = normalize_rel_path(match)
        if norm:
            found.append(norm)
    return list(dict.fromkeys(found))


def _format_work_summary(
    tool_trace: list[dict[str, Any]],
    verified_count: int,
    *,
    reused_only: bool,
) -> str:
    parts: list[str] = []
    if tool_trace:
        parts.append(f"查阅 {len(tool_trace)} 次")
    elif reused_only:
        parts.append("用的是刚才读过的日记")
    if verified_count > 0:
        parts.append(f"引用 {verified_count} 篇")
    return " · ".join(parts)


def build_query_response_v1(
    *,
    request_id: str,
    conversation_id: str,
    query: str,
    summary: str,
    ledger: ProvenanceLedger,
    claimed_paths: list[str] | None = None,
    tool_trace: list[dict[str, Any]] | None = None,
    reason: str | None = None,
    suggestions: list[str] | None = None,
) -> dict[str, Any]:
    """Build a schema-exact `gui.host_agent.query_response.v1` envelope.

    Enforces GUI Zod `superRefine` invariants:
    - `evidence` is strictly drawn from `ledger`.
    - Explicit `[[cite:...]]` / path citations resolve against the session ledger
      (enabling honest reuse of already-read records on follow-up turns).
    - If no explicit citations were emitted but real tools ran in THIS turn,
      reuse only turn items referenced by title/date in a positive answer
      (capped at 4); absence answers never fall back to unrelated turn items.
    - If surviving evidence is empty, force `mode = "UNGROUNDED"` and
      `evidence = []` with an honest `gap`.
    - `top-level mode` always matches `answer.mode`.
    """
    trace = tool_trace or []
    sanitized_summary = _strip_retriever_telemetry(strip_raw_tool_markup(summary or ""))
    candidates = claimed_paths if claimed_paths is not None else extract_mentioned_rel_paths(sanitized_summary)
    verified = ledger.resolve_cited(candidates)
    turn_items = ledger.turn_evidence()
    turn_paths = {item.rel_path for item in turn_items}
    reused_only = False

    if verified:
        reused_only = not any(item.rel_path in turn_paths for item in verified)
    elif turn_items and sanitized_summary.strip() and not _states_absence(sanitized_summary):
        # Model called real tools this turn but omitted explicit [[cite:...]] syntax:
        # only reuse turn entries explicitly referenced by title/date in prose —
        # NEVER fall back to unrelated turn_items when matched_turn is empty.
        matched_turn = [
            item for item in turn_items if _evidence_referenced_in_prose(item, sanitized_summary)
        ]
        verified = matched_turn[:4] or _uniquely_referenced(turn_items, sanitized_summary)[:4]
    if verified and not _states_absence(sanitized_summary):
        # The answer leans on these too, though the model cited only some of them.
        cited = {item.rel_path for item in verified}
        verified = [
            *verified,
            *(
                item
                for item in _uniquely_referenced(turn_items, sanitized_summary)
                if item.rel_path not in cited
            ),
        ]

    cleaned_summary = strip_cite_tokens(sanitized_summary, ledger=ledger)

    if verified:
        mode = "GROUNDED"
        wire_evidence = [item.to_wire_dict() for item in verified]
        default_reason = "reused_session_evidence" if reused_only else "verified_tool_evidence"
        effective_reason = reason or default_reason
    else:
        mode = "UNGROUNDED"
        wire_evidence = []
        default_reason = "no_tool_retrieval_performed" if not trace else "no_verified_archive_evidence"
        effective_reason = reason or default_reason

    work_summary = _format_work_summary(trace, len(verified), reused_only=reused_only)
    answer_payload: dict[str, Any] = {
        "mode": mode,
        "reason": effective_reason,
        "summary": cleaned_summary,
        "insights": [],
        "gap": None if verified else (
            "本轮未执行档案检索，无法确认档案中是否存在相关依据。"
            if not trace
            else "未在当前档案中检索到直接匹配的记录。"
        ),
        "suggestions": suggestions or [],
    }
    if work_summary:
        answer_payload["work_summary"] = work_summary

    return {
        "schema_version": "gui.host_agent.query_response.v1",
        "request_id": request_id,
        "conversation_id": conversation_id,
        "source": "orbit-companion",
        "mode": mode,
        "reason": effective_reason,
        "query": query,
        "answer": answer_payload,
        "evidence": wire_evidence,
        "tool_trace": trace,
    }
