import argparse
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import logging
import os
import signal
import sys
import threading
import psycopg

from storage import LocalStorage, S3Storage

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
)
logger = logging.getLogger("shareit.worker")

BATCH_SIZE = 100
POLL_INTERVAL_SECONDS = 300


@dataclass(frozen=True)
class CleanupResult:
    purged: int
    failed: int


def create_storage():
    driver = os.environ.get("STORAGE_DRIVER", "local")
    if driver == "s3":
        return S3Storage(os.environ["S3_BUCKET"], os.environ.get("S3_ENDPOINT"))
    return LocalStorage(os.environ.get("LOCAL_STORAGE_DIR", "/app/storage-data"))


def _determine_reason(status: str, downloads_left: int, expires_at: datetime | None, now: datetime) -> str:
    if status == "pending":
        return "abandoned"
    if downloads_left == 0:
        return "exhausted"
    if expires_at is not None and expires_at <= now:
        return "expired"
    return "expired"


def run_cleanup(conn: psycopg.Connection, storage, now: datetime) -> CleanupResult:
    purged = 0
    failed = 0
    failed_ids: list[str] = []

    grant_cutoff = now - timedelta(minutes=5)
    abandoned_cutoff = now - timedelta(hours=1)

    while True:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, storage_key, status, downloads_left, expires_at, created_at
                FROM transfers
                WHERE object_deleted_at IS NULL
                  AND NOT (id = ANY(%s::uuid[]))
                  AND (
                    (status = 'deleted' AND created_at <= %s)
                    OR (status = 'pending' AND created_at <= %s)
                    OR (
                      status = 'active'
                      AND (expires_at <= %s OR downloads_left = 0)
                      AND (last_grant_at IS NULL OR last_grant_at <= %s)
                    )
                  )
                ORDER BY created_at ASC
                LIMIT %s
                """,
                (failed_ids, abandoned_cutoff, abandoned_cutoff, now, grant_cutoff, BATCH_SIZE),
            )
            rows = cur.fetchall()

        if not rows:
            break

        for row_id, storage_key, status, downloads_left, expires_at, created_at in rows:
            row_id_str = str(row_id)
            is_old = created_at <= abandoned_cutoff
            obj_deleted_at = now if is_old else None
            try:
                storage.delete(storage_key)
                with conn.cursor() as cur:
                    if status == "deleted":
                        cur.execute(
                            "UPDATE transfers SET object_deleted_at = %s WHERE id = %s",
                            (now, row_id),
                        )
                    else:
                        reason = _determine_reason(status, downloads_left, expires_at, now)
                        cur.execute(
                            """
                            UPDATE transfers
                            SET status = 'deleted',
                                deleted_reason = %s,
                                deleted_at = %s,
                                object_deleted_at = %s
                            WHERE id = %s
                            """,
                            (reason, now, obj_deleted_at, row_id),
                        )
                conn.commit()
                purged += 1
            except Exception as exc:
                conn.rollback()
                logger.error("Failed to clean transfer %s: %s", row_id_str, exc)
                failed += 1
                failed_ids.append(row_id_str)

        if len(rows) < BATCH_SIZE:
            break

    return CleanupResult(purged=purged, failed=failed)


def main() -> None:
    parser = argparse.ArgumentParser(description="ShareIt cleanup worker")
    parser.add_argument("--once", action="store_true", help="Run cleanup once and exit")
    args = parser.parse_args()

    database_url = os.environ["DATABASE_URL"]
    storage = create_storage()

    if args.once:
        try:
            with psycopg.connect(database_url) as conn:
                result = run_cleanup(conn, storage, datetime.now(timezone.utc))
                logger.info("Cleanup run complete: purged=%d failed=%d", result.purged, result.failed)
                if result.failed > 0:
                    sys.exit(1)
        except Exception as exc:
            logger.error("Cleanup run failed: %s", exc)
            sys.exit(1)
        return

    stop_event = threading.Event()

    def handle_signal(signum, _frame):
        logger.info("Received signal %s, stopping cleanup worker", signum)
        stop_event.set()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    while not stop_event.is_set():
        try:
            with psycopg.connect(database_url) as conn:
                result = run_cleanup(conn, storage, datetime.now(timezone.utc))
                logger.info("Cleanup run complete: purged=%d failed=%d", result.purged, result.failed)
        except Exception as exc:
            logger.error("Cleanup run failed: %s", exc)

        stop_event.wait(POLL_INTERVAL_SECONDS)


if __name__ == "__main__":
    main()
