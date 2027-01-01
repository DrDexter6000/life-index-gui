"""Search router — CLI-backed journal search surfaces."""

from fastapi import APIRouter
from pydantic import BaseModel, Field

from backend.adapter.cli_adapter import CLIAdapter, CLIError
from backend.adapter.error_mapper import map_cli_error
from backend.models.response import APIResponse
from backend.routers.journals import (
    JournalSummary,
    _path_to_id,
    _parse_metadata,
    _search_results,
)

router = APIRouter(tags=["search"])


class SearchRequest(BaseModel):
    query: str = ""
    topics: list[str] | None = None
    moods: list[str] | None = None
    people: list[str] | None = None
    dateStart: str | None = None
    dateEnd: str | None = None
    limit: int = Field(20, ge=1, le=100)
    level: int = 3


class SearchResponse(BaseModel):
    results: list[JournalSummary]
    total: int
    meta: dict = Field(default_factory=dict)


@router.post("/search")
async def search_journals(req: SearchRequest) -> APIResponse[SearchResponse]:
    """Search journals via CLI search command."""
    cli = CLIAdapter()
    args = build_search_args(req)

    try:
        data = await cli.run_json(args, timeout=30.0)
    except CLIError as e:
        code, msg = map_cli_error(e.stderr, e.returncode)
        return APIResponse.error_response(code, msg)
    except Exception:
        return APIResponse.error_response("SEARCH_ERROR", "搜索时遇到了问题")

    try:
        results = _search_results(data)
        people_filter = [p.strip().lower() for p in (req.people or []) if p and p.strip()]
        if people_filter:
            results = [r for r in results if _matches_people(r, people_filter)]
            total = len(results) if len(results) < _search_total(data, len(results)) else _search_total(data, len(results))
        else:
            total = _search_total(data, len(results))

        journals: list[JournalSummary] = []
        for r in results[: req.limit]:
            meta = r.get("metadata", {})
            parsed = _parse_metadata(meta)
            journals.append(
                JournalSummary(
                    id=_path_to_id(r.get("rel_path", r.get("path", ""))),
                    title=r.get("title", meta.get("title", "")),
                    date=r.get("date", meta.get("date", "")),
                    abstract=parsed["abstract"],
                    topics=parsed["topics"],
                    moods=parsed["moods"],
                    people=parsed["people"],
                    tags=parsed["tags"],
                    location=parsed["location"],
                    project=parsed["project"],
                )
            )

        cli_meta = _build_meta(data, args)
        cli_meta["has_more"] = len(results) > req.limit
        return APIResponse.success(
            SearchResponse(results=journals, total=total, meta=cli_meta),
            meta=cli_meta,
        )
    except Exception:
        return APIResponse.error_response("SEARCH_ERROR", "搜索时遇到了问题")


def build_search_args(req: SearchRequest) -> list[str]:
    """Build CLI keyword search args for the current deterministic contract."""
    args = [
        "search",
        "--level",
        str(req.level),
        "--limit",
        str(req.limit),
    ]

    if req.query:
        args.extend(["--query", req.query])

    if req.topics:
        for t in req.topics:
            args.extend(["--topic", t])

    if req.moods:
        args.extend(["--mood", ",".join(req.moods)])

    if req.people:
        args.extend(["--people", ",".join(req.people)])

    if req.dateStart:
        args.extend(["--date-from", req.dateStart])

    if req.dateEnd:
        args.extend(["--date-to", req.dateEnd])

    return args


def _matches_people(result: dict, people_filter: list[str]) -> bool:
    meta = result.get("metadata") if isinstance(result.get("metadata"), dict) else {}
    raw = result.get("people", meta.get("people"))
    if isinstance(raw, list):
        names = [str(v).strip().lower() for v in raw if str(v or "").strip()]
    elif isinstance(raw, str):
        names = [p.strip().lower() for p in raw.split(",") if p.strip()]
    else:
        names = []
    if not names:
        return False
    return any(target in name or name in target for target in people_filter for name in names)


def _search_total(data: dict | list, fallback: int) -> int:
    if not isinstance(data, dict):
        return fallback
    for key in ("total_matches", "total_available", "total_found"):
        value = data.get(key)
        if value is not None:
            try:
                return int(value)
            except (TypeError, ValueError):
                break
    return fallback


def _build_meta(data: dict, command_args: list[str]) -> dict:
    """Extract CLI metadata for the response data."""
    meta: dict = {
        "command": ["life-index", *command_args],
    }
    if isinstance(data, dict):
        sv = data.get("schema_version")
        if sv is not None:
            meta["schemaVersion"] = sv
        prov = data.get("provenance")
        if prov is not None:
            meta["provenance"] = prov
        events = data.get("events")
        if events is not None:
            meta["events"] = events
        entity_expansion = data.get("entity_expansion")
        if entity_expansion is not None:
            meta["entityExpansion"] = entity_expansion
        mode = data.get("smart_search_mode")
        if mode is not None:
            meta["smartSearchMode"] = mode
        semantic_fallback_used = data.get("semantic_fallback_used")
        if semantic_fallback_used is not None:
            meta["semanticFallbackUsed"] = semantic_fallback_used
        query_plan = data.get("query_plan")
        if isinstance(query_plan, dict):
            strategy = query_plan.get("strategy")
            if strategy is not None:
                meta["queryPlanStrategy"] = strategy
        citations = data.get("citations")
        if citations is not None:
            meta["citations"] = citations
    return meta
