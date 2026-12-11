"""Reversible retention for completed Observer history."""

from __future__ import annotations

import gzip
import hashlib
import io
import json
import re
import sqlite3
import zlib
from collections import defaultdict
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

from dev_mesh_coord.analysis_retention import project_event
from dev_mesh_coord.constants import PROTOCOL_VERSION

from .reports import ACTIVE_STATUSES


DETAIL_DAYS = 30
MAX_ARCHIVE_BYTES = 4 * 1024 * 1024
ARCHIVABLE_EVENTS = (
    "agent-joined", "agent-left", "claim-created", "claim-updated", "claim-activated",
    "claim-baseline-required", "claim-baseline-accepted", "claim-completed", "claim-released",
    "message-sent",
)
SUMMARY_FIELDS = (
    "schema", "protocol", "protocol_version", "transaction_id",
    "canonical_branch", "projection_mode", "base_revision", "completion_revision",
    "joined_revision", "left_revision", "actual_path_count", "actual_paths_sha256",
    "baseline_sha256", "evidence_sha256", "interaction_kind", "requires_ack", "topic",
)


class ArchiveError(RuntimeError):
    """A catalog archive could not be verified."""


def _workspaces(
    connection: sqlite3.Connection, workspace: str | None, *, scan_id: str | None = None,
    day: str | None = None,
) -> list[sqlite3.Row]:
    return connection.execute(
        """
        SELECT w.workspace_id, w.root FROM workspaces w
        WHERE w.protocol_version = ? AND (? IS NULL OR w.workspace_id = ?)
          AND w.last_error IS NULL AND w.not_observed_since IS NULL
          AND (? IS NULL OR w.last_seen_scan = ?)
          AND (? IS NULL OR COALESCE(w.retention_checked_on, '') < ?)
          AND NOT EXISTS (
            SELECT 1 FROM integrity_findings f
            WHERE f.workspace_id = w.workspace_id AND f.protocol_version = w.protocol_version
              AND f.resolved_at IS NULL
          )
        ORDER BY w.root
        """,
        (PROTOCOL_VERSION, workspace, workspace, scan_id, scan_id, day, day),
    ).fetchall()


def _protected_runs(connection: sqlite3.Connection, workspace: str) -> set[tuple[str, str]]:
    protected: set[tuple[str, str]] = set()
    results: set[str] = set()

    def add_actor(owner: object, run_id: object) -> None:
        if isinstance(owner, str) and isinstance(run_id, str):
            protected.add((owner, run_id))

    for row in connection.execute(
        """
        SELECT kind, status, record_json FROM snapshots
        WHERE workspace_id = ? AND protocol_version = ? AND lifecycle IN ('active', 'current')
          AND kind != 'work-result'
        """,
        (workspace, PROTOCOL_VERSION),
    ):
        if row["status"] not in ACTIVE_STATUSES.get(row["kind"], ()):
            continue
        record = json.loads(row["record_json"])
        add_actor(record.get("owner"), record.get("run_id"))
        add_actor(record.get("source_owner"), record.get("source_run_id"))
        add_actor(record.get("target_owner"), record.get("target_run_id"))
        for field in ("participants", "conflicts"):
            actors = record.get(field)
            if isinstance(actors, list):
                for actor in actors:
                    if isinstance(actor, dict):
                        add_actor(actor.get("owner"), actor.get("run_id"))
        baseline = record.get("baseline")
        for refs in (
            record.get("work_result_ids"),
            baseline.get("related_result_ids") if isinstance(baseline, dict) else None,
        ):
            if isinstance(refs, list):
                results.update(result for result in refs if isinstance(result, str))
    if results:
        for row in connection.execute(
            """
            SELECT json_extract(record_json, '$.owner') owner,
                   json_extract(record_json, '$.run_id') run_id
            FROM snapshots
            WHERE workspace_id = ? AND protocol_version = ? AND kind = 'work-result'
              AND object_id IN (SELECT value FROM json_each(?))
            """,
            (workspace, PROTOCOL_VERSION, json.dumps(sorted(results))),
        ):
            add_actor(row["owner"], row["run_id"])
    return protected


def _candidates(
    connection: sqlite3.Connection, workspace: str, cutoff: str,
) -> Iterator[list[sqlite3.Row]]:
    protected = _protected_runs(connection, workspace)
    names = ", ".join("?" for _ in ARCHIVABLE_EVENTS)
    after = ("", "")
    while True:
        rows = connection.execute(
            f"""
            SELECT e.event_id, e.at, e.event, e.owner, e.run_id, e.record_json,
                   strftime('%Y-%m', e.at) AS month
            FROM events e JOIN snapshots r ON
                r.workspace_id = e.workspace_id AND r.protocol_version = e.protocol_version
                AND r.kind = 'run' AND r.lifecycle = 'current' AND r.object_id = e.run_id
            WHERE e.workspace_id = ? AND e.protocol_version = ? AND e.archive_id IS NULL
              AND e.source_sha256 IS NOT NULL AND e.event IN ({names})
              AND e.transaction_id IS NULL AND e.contention_id IS NULL AND e.handoff_id IS NULL
              AND julianday(e.at) <= julianday(?) AND (e.at, e.event_id) > (?, ?)
              AND r.status = 'closed'
              AND json_extract(r.record_json, '$.owner') = e.owner
              AND julianday(json_extract(r.record_json, '$.left_at')) <= julianday(?)
              AND EXISTS (
                SELECT 1 FROM events terminal
                WHERE terminal.workspace_id = e.workspace_id AND terminal.protocol_version = e.protocol_version
                  AND terminal.event_id = json_extract(r.record_json, '$.left_event_id')
                  AND terminal.event = 'agent-left' AND terminal.source_sha256 IS NOT NULL
                  AND terminal.owner = e.owner AND terminal.run_id = e.run_id
                  AND julianday(terminal.at) <= julianday(?)
              )
              AND (e.event != 'message-sent' OR (
                json_type(e.record_json, '$.requires_ack') = 'false'
                AND json_extract(e.record_json, '$.interaction_kind') = 'notice'
                AND json_extract(e.record_json, '$.cross_project') IS NULL
              ))
            ORDER BY e.at, e.event_id LIMIT 512
            """,
            (workspace, PROTOCOL_VERSION, *ARCHIVABLE_EVENTS, cutoff, *after, cutoff, cutoff),
        ).fetchall()
        if not rows:
            return
        yield [row for row in rows if (row["owner"], row["run_id"]) not in protected]
        after = (rows[-1]["at"], rows[-1]["event_id"])


def _cutoff(at: datetime) -> str:
    return (at - timedelta(days=DETAIL_DAYS)).isoformat().replace("+00:00", "Z")


def preview(connection: sqlite3.Connection, *, workspace: str | None = None) -> dict[str, object]:
    cutoff = _cutoff(datetime.now(UTC))
    projects = []
    for item in _workspaces(connection, workspace):
        count = size = 0
        for rows in _candidates(connection, item["workspace_id"], cutoff):
            count += len(rows)
            size += sum(len(row["record_json"].encode("utf-8")) for row in rows)
        if count:
            projects.append({
                "workspace_id": item["workspace_id"], "root": item["root"],
                "event_count": count, "payload_bytes": size,
            })
    return {
        "detail_days": DETAIL_DAYS, "cutoff": cutoff, "workspaces": projects,
        "event_count": sum(item["event_count"] for item in projects),
        "payload_bytes": sum(item["payload_bytes"] for item in projects),
    }


def _archive_batch(
    connection: sqlite3.Connection, workspace: str, month: str,
    rows: list[tuple[str, bytes]],
) -> None:
    raw = b"".join(payload + b"\n" for _event_id, payload in rows)
    cursor = connection.execute(
        """
        INSERT INTO event_archives (
            workspace_id, protocol_version, month, event_count, payload_bytes, payload_sha256, compressed
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (workspace, PROTOCOL_VERSION, month, len(rows), len(raw), hashlib.sha256(raw).hexdigest(),
         gzip.compress(raw, compresslevel=6, mtime=0)),
    )
    for event_id, payload in rows:
        record = json.loads(payload)
        summary = project_event(record)
        summary.update({field: record[field] for field in SUMMARY_FIELDS if field in record})
        connection.execute(
            """
            UPDATE events SET archive_id = ?, record_json = ?
            WHERE workspace_id = ? AND protocol_version = ? AND event_id = ? AND archive_id IS NULL
            """,
            (cursor.lastrowid, json.dumps(summary, ensure_ascii=False, sort_keys=True),
             workspace, PROTOCOL_VERSION, event_id),
        )


def archive_due(connection: sqlite3.Connection, *, scan_id: str) -> int:
    at = datetime.now(UTC)
    cutoff = _cutoff(at)
    day = at.date().isoformat()
    if not _workspaces(connection, None, scan_id=scan_id, day=day):
        return 0
    archived = 0
    with connection:
        connection.execute("BEGIN IMMEDIATE")
        for item in _workspaces(connection, None, scan_id=scan_id, day=day):
            workspace = item["workspace_id"]
            for rows in _candidates(connection, workspace, cutoff):
                months: dict[str, list[tuple[str, bytes]]] = defaultdict(list)
                for row in rows:
                    months[row["month"]].append((row["event_id"], row["record_json"].encode("utf-8")))
                for month, events in months.items():
                    batch = []
                    size = 0
                    for event_id, payload in events:
                        if size + len(payload) + 1 > MAX_ARCHIVE_BYTES:
                            if not batch or len(payload) + 1 > MAX_ARCHIVE_BYTES:
                                raise ValueError("catalog event exceeds the archive batch limit")
                            _archive_batch(connection, workspace, month, batch)
                            batch = []
                            size = 0
                        batch.append((event_id, payload))
                        size += len(payload) + 1
                    _archive_batch(connection, workspace, month, batch)
                archived += len(rows)
            connection.execute(
                "UPDATE workspaces SET retention_checked_on = ? WHERE workspace_id = ? AND protocol_version = ?",
                (day, workspace, PROTOCOL_VERSION),
            )
    return archived


def months(connection: sqlite3.Connection, *, workspace: str | None = None) -> list[dict[str, object]]:
    return [
        dict(row) for row in connection.execute(
            """
            SELECT month, SUM(event_count) AS event_count,
                   SUM(payload_bytes) AS payload_bytes, SUM(length(compressed)) AS archived_bytes
            FROM event_archives WHERE protocol_version = ? AND (? IS NULL OR workspace_id = ?)
            GROUP BY month ORDER BY month DESC
            """,
            (PROTOCOL_VERSION, workspace, workspace),
        )
    ]


def archive_page(
    connection: sqlite3.Connection, *, month: str, workspace: str | None = None, offset: int = 0,
) -> dict[str, object]:
    if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", month) or not 0 <= offset <= 2**31 - 1:
        raise ValueError("archive month or offset is invalid")
    rows = connection.execute(
        """
        SELECT e.workspace_id, e.event_id, e.at, e.event, e.owner, e.run_id, e.scope,
               json_extract(e.record_json, '$.target_owner') AS target_owner,
               json_extract(e.record_json, '$.outcome') AS outcome,
               json_extract(e.record_json, '$.result_id') AS result_id
        FROM event_archives a JOIN events e ON e.archive_id = a.archive_id
            AND e.workspace_id = a.workspace_id AND e.protocol_version = a.protocol_version
        WHERE a.protocol_version = ? AND a.month = ? AND (? IS NULL OR a.workspace_id = ?)
        ORDER BY e.at DESC, e.workspace_id, e.event_id
        LIMIT 51 OFFSET ?
        """,
        (PROTOCOL_VERSION, month, workspace, workspace, offset),
    ).fetchall()
    return {
        "events": [dict(row) for row in rows[:50]],
        "next_offset": offset + 50 if len(rows) > 50 else None,
    }


def event_detail(connection: sqlite3.Connection, *, workspace: str | None, event_id: str) -> dict[str, object]:
    records = connection.execute(
        """
        SELECT e.workspace_id, e.record_json, e.source_sha256, e.archive_id,
               a.month, a.payload_bytes, a.payload_sha256, a.compressed
        FROM events e LEFT JOIN event_archives a ON a.archive_id = e.archive_id
            AND e.workspace_id = a.workspace_id AND e.protocol_version = a.protocol_version
        WHERE e.protocol_version = ? AND e.event_id = ? AND (? IS NULL OR e.workspace_id = ?)
        LIMIT 2
        """,
        (PROTOCOL_VERSION, event_id, workspace, workspace),
    ).fetchall()
    if not records:
        raise LookupError("event ID is absent from the selected scope")
    if len(records) != 1:
        raise ValueError("event ID occurs in more than one workspace; select a workspace")
    row = records[0]
    if row["archive_id"] is None:
        record = json.loads(row["record_json"])
    else:
        if row["compressed"] is None:
            raise ArchiveError("archive batch is missing")
        try:
            with gzip.GzipFile(fileobj=io.BytesIO(row["compressed"])) as stream:
                raw = stream.read(MAX_ARCHIVE_BYTES + 1)
        except (OSError, EOFError, zlib.error) as error:
            raise ArchiveError("archive batch is unreadable") from error
        if (
            len(raw) > MAX_ARCHIVE_BYTES or len(raw) != row["payload_bytes"]
            or hashlib.sha256(raw).hexdigest() != row["payload_sha256"]
        ):
            raise ArchiveError("archive batch checksum mismatch")
        for line in raw.split(b"\n"):
            if line:
                record = json.loads(line)
                if record.get("event_id") == event_id:
                    break
        else:
            raise ArchiveError("event is missing from its archive batch")
    return {
        "workspace_id": row["workspace_id"], "record": record,
        "archive_month": row["month"], "source_sha256": row["source_sha256"],
    }
