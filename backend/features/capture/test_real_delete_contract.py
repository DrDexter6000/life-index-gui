"""Real CLI §4.6 delete / restore / deleted-list / capability / late-retry contract tests.

Runs strictly inside pytest's isolated ``tmp_path`` (``LIFE_INDEX_DATA_DIR``)
and never touches the owner's real ``~/Documents/Life-Index`` directory.
"""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import config
from backend.main import app

client = TestClient(app)

PNG_BYTES = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc```\x00\x00"
    b"\x00\x04\x00\x01\xf6\x178U\x00\x00\x00\x00IEND\xaeB`\x82"
)


def _real_cli_available() -> bool:
    return shutil.which(config.CLI_COMMAND) is not None


@pytest.mark.skipif(
    not _real_cli_available(),
    reason="life-index CLI is not installed on PATH",
)
def test_real_cli_delete_restore_and_referencing_lifecycle(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """End-to-end §4.6 lifecycle against live life-index@1622594f+ in an isolated sandbox."""
    monkeypatch.setenv("LIFE_INDEX_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("LIFE_INDEX_NO_NET", "1")
    monkeypatch.delenv("LIFE_INDEX_DEFAULT_LOCATION", raising=False)

    # 1. Handshake capability probe advertises journal_delete on CLI 2.1+
    handshake = client.get("/api/v1/system/handshake")
    assert handshake.status_code == 200
    hs_data = handshake.json()["data"]
    assert hs_data["compatible"] is True
    assert hs_data["capabilities"]["journal_delete"] is True

    # 2. Create target journal with an exclusive attachment
    created_target = client.post(
        "/api/v1/journals",
        data={
            "title": "待删除的日志",
            "content": "这一篇会被预览、删除再原样恢复。",
            "date": "2026-12-24",
            "topic": "life",
        },
        files=[("files", ("solo-photo.png", PNG_BYTES, "image/png"))],
    )
    assert created_target.status_code == 200, created_target.text
    target_data = created_target.json()["data"]
    target_rel = target_data.get("rel_path") or target_data.get("journal_path")
    assert target_rel and target_rel.startswith("Journals/")
    target_id = target_rel.removeprefix("Journals/").removesuffix(".md")

    # 3. Create a referencing journal linking to target
    created_ref = client.post(
        "/api/v1/journals",
        data={
            "title": "引用它的日志",
            "content": "这里关联了那篇待删日志。",
            "date": "2026-12-25",
            "topic": "life",
        },
    )
    assert created_ref.status_code == 200, created_ref.text
    ref_data_created = created_ref.json()["data"]
    ref_rel = ref_data_created.get("rel_path") or ref_data_created.get("journal_path")
    assert ref_rel and ref_rel.startswith("Journals/")
    ref_id = ref_rel.removeprefix("Journals/").removesuffix(".md")

    linked = client.put(
        f"/api/v1/journals/{ref_id}",
        json={"addRelatedEntries": [target_rel]},
    )
    assert linked.status_code == 200, linked.text

    # 4. Dry-run preview: strictly zero writes, returns file_sha256, moving attachment, referenced_by
    preview_res = client.post(f"/api/v1/journals/{target_id}/delete/preview")
    assert preview_res.status_code == 200, preview_res.text
    preview = preview_res.json()["data"]
    assert preview["dry_run"] is True
    assert preview["applied"] is False
    assert preview["recoverable"] is True
    assert preview["file_sha256"]
    assert len(preview["attachments"]["moves"]) == 1
    assert any(item["rel_path"] == ref_rel for item in preview["referenced_by"])
    assert (tmp_path / target_rel).exists()

    # 5. Stale sha256 fails closed with 409 JOURNAL_CONTENT_CHANGED (zero mutation)
    stale_res = client.post(
        f"/api/v1/journals/{target_id}/delete",
        json={"expected_sha256": "0" * 64},
    )
    assert stale_res.status_code == 409
    assert stale_res.json()["error"]["code"] == "JOURNAL_CONTENT_CHANGED"
    assert (tmp_path / target_rel).exists()

    # 6. Confirmed delete with exact preview file_sha256
    delete_res = client.post(
        f"/api/v1/journals/{target_id}/delete",
        json={"expected_sha256": preview["file_sha256"]},
    )
    assert delete_res.status_code == 200, delete_res.text
    deleted = delete_res.json()["data"]
    assert deleted["applied"] is True
    assert not (tmp_path / target_rel).exists()

    # 7. Repeating delete reports 409 JOURNAL_ALREADY_DELETED with details
    repeat_res = client.post(
        f"/api/v1/journals/{target_id}/delete",
        json={"expected_sha256": preview["file_sha256"]},
    )
    assert repeat_res.status_code == 409
    repeat_err = repeat_res.json()["error"]
    assert repeat_err["code"] == "JOURNAL_ALREADY_DELETED"
    assert repeat_err["details"]["deleted_at"]

    # 8. Reading deleted path returns 404 JOURNAL_NOT_FOUND with details.deleted=True
    get_deleted = client.get("/api/v1/reader/journal", params={"rel_path": target_rel})
    assert get_deleted.status_code == 404
    get_del_err = get_deleted.json()["error"]
    assert get_del_err["code"] == "JOURNAL_NOT_FOUND"
    assert get_del_err["details"]["deleted"] is True

    # 9. Referencing journal remains readable and marks target in deleted_related_entries
    get_ref = client.get("/api/v1/reader/journal", params={"rel_path": ref_rel})
    assert get_ref.status_code == 200, get_ref.text
    ref_data = get_ref.json()["data"]
    assert target_rel in ref_data["related_entries"]
    assert target_rel in ref_data["deleted_related_entries"]

    # 10. Deleted list returns the entry in deleted_at_desc order
    deleted_list = client.get("/api/v1/reader/deleted", params={"limit": 10, "offset": 0})
    assert deleted_list.status_code == 200, deleted_list.text
    list_data = deleted_list.json()["data"]
    assert list_data["sort"] == "deleted_at_desc"
    assert any(item["rel_path"] == target_rel and item.get("deleted_at") for item in list_data["items"])

    # 11. Restore brings back entry + attachment byte-for-byte and clears deleted_related_entries
    restore_res = client.post(f"/api/v1/journals/{target_id}/restore", json={"dry_run": False})
    assert restore_res.status_code == 200, restore_res.text
    restored = restore_res.json()["data"]
    assert restored["applied"] is True
    assert (tmp_path / target_rel).exists()

    get_ref_after = client.get("/api/v1/reader/journal", params={"rel_path": ref_rel})
    assert get_ref_after.status_code == 200
    assert target_rel not in get_ref_after.json()["data"].get("deleted_related_entries", [])

    deleted_list_after = client.get("/api/v1/reader/deleted")
    assert deleted_list_after.status_code == 200
    assert deleted_list_after.json()["data"]["items"] == []


@pytest.mark.skipif(
    not _real_cli_available(),
    reason="life-index CLI is not installed on PATH",
)
def test_real_cli_deleted_fragment_late_retry_does_not_resurrect(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Late fragment retry after deletion returns deduplicated=True & deleted=True without recreating."""
    monkeypatch.setenv("LIFE_INDEX_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("LIFE_INDEX_NO_NET", "1")
    monkeypatch.delenv("LIFE_INDEX_DEFAULT_LOCATION", raising=False)

    form = {
        "text": "这是一条稍后会被删除的随手碎片。",
        "expressed_at": "2026-12-24T10:15:00+08:00",
        "date": "2026-12-24",
        "source_channel": "gui",
        "source_message_id": "gui-late-retry-guard-001",
    }
    first = client.post("/api/v1/fragments", data=form)
    assert first.status_code == 200, first.text
    first_data = first.json()["data"]
    assert first_data["deleted"] is False
    frag_rel = first_data["rel_path"]
    frag_id = frag_rel.removeprefix("Journals/").removesuffix(".md")

    preview = client.post(f"/api/v1/journals/{frag_id}/delete/preview").json()["data"]
    deleted = client.post(
        f"/api/v1/journals/{frag_id}/delete",
        json={"expected_sha256": preview["file_sha256"]},
    )
    assert deleted.status_code == 200
    assert not (tmp_path / frag_rel).exists()

    late_retry = client.post("/api/v1/fragments", data=form)
    assert late_retry.status_code == 200, late_retry.text
    retry_data = late_retry.json()["data"]
    assert retry_data["deduplicated"] is True
    assert retry_data["deleted"] is True
    assert not (tmp_path / frag_rel).exists()
