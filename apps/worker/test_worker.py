from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import subprocess
import sys
import uuid
import psycopg
import pytest

from storage import LocalStorage, S3Storage
from worker import run_cleanup

WORKER = str(Path(__file__).with_name("worker.py"))


DATABASE_URL = os.environ.get(
    "DATABASE_URL", "postgresql://shareit:shareit@127.0.0.1:5432/shareit_test"
)


@pytest.fixture()
def conn():
    with psycopg.connect(DATABASE_URL) as c:
        with c.cursor() as cur:
            cur.execute("TRUNCATE TABLE download_events, transfers, users CASCADE")
        c.commit()
        yield c


def insert_user(conn, email="worker@example.com"):
    user_id = str(uuid.uuid4())
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO users (id, email, password_hash) VALUES (%s, %s, %s)",
            (user_id, email, "hash"),
        )
    conn.commit()
    return user_id


def insert_transfer(
    conn,
    user_id,
    *,
    status="active",
    deleted_reason=None,
    downloads_left=3,
    created_at,
    expires_at=None,
    last_grant_at=None,
    deleted_at=None,
    object_deleted_at=None,
):
    tid = str(uuid.uuid4())
    key = str(uuid.uuid4())
    token = f"tok-{tid}"
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO transfers (
                id, user_id, share_token, storage_key, encrypted_meta,
                size_bytes, expiry_seconds, max_downloads, downloads_left,
                status, deleted_reason, created_at, expires_at, last_grant_at,
                deleted_at, object_deleted_at
            ) VALUES (
                %s, %s, %s, %s, 'meta', 64, 3600, 3, %s,
                %s, %s, %s, %s, %s, %s, %s
            )
            """,
            (
                tid,
                user_id,
                token,
                key,
                downloads_left,
                status,
                deleted_reason,
                created_at,
                expires_at,
                last_grant_at,
                deleted_at,
                object_deleted_at,
            ),
        )
    conn.commit()
    return tid, key


def test_cleans_four_cases_and_leaves_active_and_recent_grant(conn, tmp_path: Path):
    now = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    user_id = insert_user(conn)
    storage = LocalStorage(tmp_path)

    def make_file(key: str):
        (tmp_path / key).write_bytes(b"cipher")

    # 1. Expired
    exp_id, exp_key = insert_transfer(
        conn,
        user_id,
        status="active",
        downloads_left=2,
        created_at=now - timedelta(hours=2),
        expires_at=now - timedelta(minutes=10),
    )
    make_file(exp_key)

    # 2. Exhausted
    exh_id, exh_key = insert_transfer(
        conn,
        user_id,
        status="active",
        downloads_left=0,
        created_at=now - timedelta(hours=2),
        expires_at=now + timedelta(hours=2),
        last_grant_at=now - timedelta(minutes=10),
    )
    make_file(exh_key)

    # 3. Pending > 1 hour (abandoned)
    abn_id, abn_key = insert_transfer(
        conn,
        user_id,
        status="pending",
        created_at=now - timedelta(hours=1, minutes=5),
    )
    make_file(abn_key)

    # 4. Deleted by user with remaining object
    del_id, del_key = insert_transfer(
        conn,
        user_id,
        status="deleted",
        deleted_reason="user",
        created_at=now - timedelta(hours=2),
        deleted_at=now - timedelta(minutes=10),
    )
    make_file(del_key)

    # 5. Active transfer (untouched)
    act_id, act_key = insert_transfer(
        conn,
        user_id,
        status="active",
        downloads_left=2,
        created_at=now - timedelta(minutes=30),
        expires_at=now + timedelta(hours=1),
    )
    make_file(act_key)

    # 6. Exhausted with grant 1 minute ago (skipped)
    recent_id, recent_key = insert_transfer(
        conn,
        user_id,
        status="active",
        downloads_left=0,
        created_at=now - timedelta(hours=1),
        expires_at=now + timedelta(hours=1),
        last_grant_at=now - timedelta(minutes=1),
    )
    make_file(recent_key)

    res = run_cleanup(conn, storage, now)
    assert res.purged == 4
    assert res.failed == 0

    for key in (exp_key, exh_key, abn_key, del_key):
        assert not (tmp_path / key).exists()
    for key in (act_key, recent_key):
        assert (tmp_path / key).exists()

    with conn.cursor() as cur:
        cur.execute("SELECT id, status, deleted_reason, object_deleted_at FROM transfers")
        rows = {str(r[0]): r for r in cur.fetchall()}

    assert rows[exp_id][1] == "deleted" and rows[exp_id][2] == "expired" and rows[exp_id][3] is not None
    assert rows[exh_id][1] == "deleted" and rows[exh_id][2] == "exhausted" and rows[exh_id][3] is not None
    assert rows[abn_id][1] == "deleted" and rows[abn_id][2] == "abandoned" and rows[abn_id][3] is not None
    assert rows[del_id][1] == "deleted" and rows[del_id][2] == "user" and rows[del_id][3] is not None
    assert rows[act_id][1] == "active" and rows[act_id][3] is None
    assert rows[recent_id][1] == "active" and rows[recent_id][3] is None

    # Running twice is harmless
    res2 = run_cleanup(conn, storage, now)
    assert res2.purged == 0
    assert res2.failed == 0


def test_storage_failure_does_not_block_other_rows_and_retries_next_run(conn, tmp_path: Path):
    now = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    user_id = insert_user(conn)

    id1, key1 = insert_transfer(
        conn,
        user_id,
        status="active",
        created_at=now - timedelta(hours=2),
        expires_at=now - timedelta(minutes=10),
    )
    id2, key2 = insert_transfer(
        conn,
        user_id,
        status="active",
        created_at=now - timedelta(hours=2),
        expires_at=now - timedelta(minutes=10),
    )
    (tmp_path / key1).write_bytes(b"a")
    (tmp_path / key2).write_bytes(b"b")

    real_storage = LocalStorage(tmp_path)

    class FlakyStorage:
        def __init__(self):
            self.fail_key = key1

        def delete(self, key: str) -> None:
            if key == self.fail_key:
                raise OSError("disk busy")
            real_storage.delete(key)

    flaky = FlakyStorage()
    res1 = run_cleanup(conn, flaky, now)
    assert res1.purged == 1
    assert res1.failed == 1
    assert (tmp_path / key1).exists()
    assert not (tmp_path / key2).exists()

    # Next run succeeds
    flaky.fail_key = None
    res2 = run_cleanup(conn, flaky, now)
    assert res2.purged == 1
    assert res2.failed == 0
    assert not (tmp_path / key1).exists()


def test_local_storage_refuses_non_uuid_and_deletes_nothing(tmp_path: Path):
    secret = tmp_path / "secret.txt"
    secret.write_bytes(b"do-not-delete")
    storage = LocalStorage(tmp_path)

    with pytest.raises(ValueError):
        storage.delete("../secret.txt")
    with pytest.raises(ValueError):
        storage.delete("secret.txt")

    assert secret.exists()
    # Missing valid UUID does not raise
    storage.delete(str(uuid.uuid4()))


def test_late_upload_after_delete_is_cleaned_once_row_is_one_hour_old(conn, tmp_path: Path):
    now = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    user_id = insert_user(conn, "late-del@example.com")
    storage = LocalStorage(tmp_path)

    # Deleted when created 10 minutes ago; a late PUT writes the file
    tid, key = insert_transfer(
        conn,
        user_id,
        status="deleted",
        deleted_reason="user",
        created_at=now - timedelta(minutes=10),
        deleted_at=now - timedelta(minutes=5),
        object_deleted_at=None,
    )
    (tmp_path / key).write_bytes(b"late-put")

    # While < 1 hour old, worker skips it so it can catch late uploads later
    res1 = run_cleanup(conn, storage, now)
    assert res1.purged == 0
    assert (tmp_path / key).exists()

    # Once >= 1 hour old, worker deletes the file and sets object_deleted_at
    res2 = run_cleanup(conn, storage, now + timedelta(minutes=51))
    assert res2.purged == 1
    assert not (tmp_path / key).exists()

    with conn.cursor() as cur:
        cur.execute("SELECT object_deleted_at FROM transfers WHERE id = %s", (tid,))
        assert cur.fetchone()[0] is not None


def test_newer_expired_transfer_marks_deleted_with_null_object_deleted_at_until_one_hour_old(
    conn, tmp_path: Path
):
    now = datetime(2026, 6, 1, 12, 0, 0, tzinfo=timezone.utc)
    user_id = insert_user(conn, "new-exp@example.com")
    storage = LocalStorage(tmp_path)

    # Created 5 minutes ago, expired 4 minutes ago
    tid, key = insert_transfer(
        conn,
        user_id,
        status="active",
        downloads_left=2,
        created_at=now - timedelta(minutes=5),
        expires_at=now - timedelta(minutes=4),
    )
    (tmp_path / key).write_bytes(b"cipher")

    # First run: deletes object and marks row deleted, but leaves object_deleted_at NULL
    res1 = run_cleanup(conn, storage, now)
    assert res1.purged == 1
    assert not (tmp_path / key).exists()

    with conn.cursor() as cur:
        cur.execute(
            "SELECT status, deleted_reason, object_deleted_at FROM transfers WHERE id = %s",
            (tid,),
        )
        status, reason, obj_del = cur.fetchone()
        assert status == "deleted"
        assert reason == "expired"
        assert obj_del is None

    # Simulate a late upload appearing while < 1 hour old
    (tmp_path / key).write_bytes(b"late")
    res2 = run_cleanup(conn, storage, now + timedelta(minutes=56))
    assert res2.purged == 1
    assert not (tmp_path / key).exists()

    with conn.cursor() as cur:
        cur.execute("SELECT object_deleted_at FROM transfers WHERE id = %s", (tid,))
        assert cur.fetchone()[0] is not None


def test_s3_storage_deletes_uuid_and_refuses_non_uuid():
    calls = []

    class StubS3Client:
        def delete_object(self, **kwargs):
            calls.append(kwargs)

    storage = S3Storage("my-bucket", "https://fly.storage.tigris.dev", client=StubS3Client())

    with pytest.raises(ValueError):
        storage.delete("../bad-key")
    assert calls == []

    valid_key = str(uuid.uuid4())
    storage.delete(valid_key)
    assert calls == [{"Bucket": "my-bucket", "Key": valid_key}]


def test_worker_once_cli_exit_codes(conn, tmp_path: Path):
    env_ok = {
        **os.environ,
        "DATABASE_URL": DATABASE_URL,
        "STORAGE_DRIVER": "local",
        "LOCAL_STORAGE_DIR": str(tmp_path),
    }
    res_ok = subprocess.run([sys.executable, WORKER, "--once"], env=env_ok, capture_output=True)
    assert res_ok.returncode == 0

    env_bad = {
        **os.environ,
        "DATABASE_URL": "postgresql://shareit:shareit@127.0.0.1:59999/nope",
        "STORAGE_DRIVER": "local",
        "LOCAL_STORAGE_DIR": str(tmp_path),
    }
    res_bad = subprocess.run([sys.executable, WORKER, "--once"], env=env_bad, capture_output=True)
    assert res_bad.returncode != 0


def test_worker_once_exits_nonzero_when_one_delete_fails_and_cleans_others(conn, tmp_path: Path):
    now = datetime.now(timezone.utc)
    user_id = insert_user(conn, "once-fail@example.com")

    # Row 1 has a valid UUID file that will be deleted
    id_ok, key_ok = insert_transfer(
        conn,
        user_id,
        status="active",
        created_at=now - timedelta(hours=2),
        expires_at=now - timedelta(minutes=10),
    )
    (tmp_path / key_ok).write_bytes(b"clean-me")

    # Row 2 has a non-UUID storage_key so LocalStorage.delete raises ValueError
    id_bad = str(uuid.uuid4())
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO transfers (
                id, user_id, share_token, storage_key, encrypted_meta,
                size_bytes, expiry_seconds, max_downloads, downloads_left,
                status, created_at, expires_at
            ) VALUES (
                %s, %s, %s, 'not-a-uuid', 'meta', 64, 3600, 3, 3,
                'active', %s, %s
            )
            """,
            (id_bad, user_id, f"tok-{id_bad}", now - timedelta(hours=2), now - timedelta(minutes=10)),
        )
    conn.commit()

    env = {
        **os.environ,
        "DATABASE_URL": DATABASE_URL,
        "STORAGE_DRIVER": "local",
        "LOCAL_STORAGE_DIR": str(tmp_path),
    }
    res = subprocess.run([sys.executable, WORKER, "--once"], env=env, capture_output=True)
    assert res.returncode != 0
    assert not (tmp_path / key_ok).exists()
