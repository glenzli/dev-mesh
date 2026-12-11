from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

from dev_mesh_coord import work_results
from dev_mesh_coord.control_plane import initialize, resolve
from dev_mesh_coord.interactions import send
from dev_mesh_coord.lifecycle import create_claim, join_run, leave_run
from dev_mesh_observer import retention
from dev_mesh_observer.catalog import Catalog, workspace_id

from helpers import GitWorkspaceTest


OLD = "2001-01-01T00:00:00.000000Z"


class ObserverRetentionTest(GitWorkspaceTest):
    def setUp(self) -> None:
        super().setUp()
        initialize(self.root)
        self.database = Path(self.temporary.name) / "observer.sqlite3"
        self.workspace = workspace_id(self.root)

    def old_run(self, run_id: str, *, close: bool = True) -> dict[str, object]:
        with patch("dev_mesh_coord.lifecycle.now", return_value=OLD), patch(
            "dev_mesh_coord.events.now", return_value=OLD,
        ):
            run = join_run(self.root, owner="agent", run_id=run_id, task="original task detail")
            if close:
                leave_run(self.root, owner="agent", run_id=run_id, outcome="completed", summary="done")
        return run

    def test_retention_preserves_exact_payload_and_audit_and_repeats_safely(self) -> None:
        old = self.old_run("old")
        self.old_run("active", close=False)
        self.old_run("recent", close=False)
        leave_run(self.root, owner="agent", run_id="recent", outcome="completed", summary="recent")
        event_dir = resolve(self.root).state_root / "events"
        originals = {path: path.read_bytes() for path in event_dir.glob("*.json")}
        event_id = str(old["joined_event_id"])

        with Catalog(self.database) as catalog:
            catalog.collect_workspace(self.root)
            connection = catalog.connection
            before = catalog.report()
            detail = retention.event_detail(connection, workspace=self.workspace, event_id=event_id)
            self.assertEqual(retention.preview(connection)["event_count"], 2)
            self.assertEqual(retention.months(connection), [])

            self.assertEqual(catalog.collect_roots([self.root])["archived_events"], 2)
            self.assertEqual(retention.preview(connection)["event_count"], 0)
            self.assertEqual(retention.months(connection)[0]["event_count"], 2)
            archive_page = retention.archive_page(connection, month="2001-01", workspace=self.workspace)
            self.assertEqual({row["run_id"] for row in archive_page["events"]}, {"old"})
            restored = retention.event_detail(connection, workspace=self.workspace, event_id=event_id)
            self.assertEqual(restored["record"], detail["record"])
            self.assertEqual(restored["source_sha256"], detail["source_sha256"])
            self.assertEqual(restored["archive_month"], "2001-01")
            record_json = connection.execute(
                "SELECT record_json FROM events WHERE event_id = ?", (event_id,)
            ).fetchone()[0]
            self.assertNotIn("task", json.loads(record_json))
            self.assertEqual(catalog.report()["event_counts"], before["event_counts"])
            self.assertEqual(catalog.collect_roots([self.root])["archived_events"], 0)
            self.assertEqual({path: path.read_bytes() for path in event_dir.glob("*.json")}, originals)

            path = next(path for path in originals if event_id in path.name)
            path.unlink()
            catalog.collect_workspace(self.root)
            self.assertEqual(catalog.report()["integrity"]["counts"], {"event.source-missing": 1})
            self.assertEqual(retention.event_detail(
                connection, workspace=self.workspace, event_id=event_id,
            )["record"], detail["record"])

            connection.execute("UPDATE event_archives SET payload_sha256 = 'corrupt'")
            with self.assertRaisesRegex(retention.ArchiveError, "checksum mismatch"):
                retention.event_detail(connection, workspace=self.workspace, event_id=event_id)

    def test_live_dirty_baseline_holds_older_result_run(self) -> None:
        self.old_run("old-result", close=False)
        with patch("dev_mesh_coord.lifecycle.now", return_value=OLD), patch(
            "dev_mesh_coord.events.now", return_value=OLD,
        ), patch("dev_mesh_coord.work_results.now", return_value=OLD):
            create_claim(
                self.root, scope="old-scope", owner="agent", run_id="old-result", task="edit",
                paths=["app.txt"],
            )
            (self.root / "app.txt").write_text("edited\n", encoding="utf-8")
            work_results.complete_claim(
                self.root, result_id="old-result", scope="old-scope", owner="agent",
                run_id="old-result", summary="dirty result", validation_evidence="reviewed",
            )
            leave_run(self.root, owner="agent", run_id="old-result", outcome="completed", summary="done")
        join_run(self.root, owner="agent", run_id="later", task="continue")
        claim = create_claim(
            self.root, scope="later-scope", owner="agent", run_id="later", task="continue",
            paths=["app.txt"],
        )
        self.assertEqual(claim["baseline"]["related_result_ids"], ["old-result"])
        with Catalog(self.database) as catalog:
            self.assertEqual(catalog.collect_roots([self.root])["archived_events"], 0)
            self.assertEqual(retention.preview(catalog.connection)["event_count"], 0)

    def test_failed_archive_leaves_hot_details_and_can_retry(self) -> None:
        self.old_run("old")
        with Catalog(self.database) as catalog:
            with patch("dev_mesh_observer.retention.gzip.compress", side_effect=OSError("test failure")):
                with self.assertRaisesRegex(OSError, "test failure"):
                    catalog.collect_roots([self.root])
            self.assertEqual(catalog.report()["event_count"], 2)
            self.assertEqual(retention.preview(catalog.connection)["event_count"], 2)
            self.assertEqual(retention.months(catalog.connection), [])
            self.assertEqual(catalog.collect_roots([self.root])["archived_events"], 2)

    def test_only_ordinary_messages_are_archived(self) -> None:
        self.old_run("messages", close=False)
        with patch("dev_mesh_coord.events.now", return_value=OLD), patch(
            "dev_mesh_coord.lifecycle.now", return_value=OLD,
        ):
            for kind in ("notice", "request"):
                send(
                    self.root, source_owner="agent", source_run_id="messages", target_owner="peer",
                    subject=kind, body="recorded coordination", interaction_kind=kind,
                    requires_ack=kind == "request",
                )
            leave_run(self.root, owner="agent", run_id="messages", outcome="completed", summary="done")
        with Catalog(self.database) as catalog:
            self.assertEqual(catalog.collect_roots([self.root])["archived_events"], 3)
            rows = catalog.connection.execute(
                "SELECT record_json, archive_id FROM events WHERE event = 'message-sent'"
            ).fetchall()
            self.assertEqual(
                {json.loads(row["record_json"])["interaction_kind"]: row["archive_id"] is not None for row in rows},
                {"notice": True, "request": False},
            )
