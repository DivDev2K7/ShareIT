import os
from pathlib import Path
import re
import boto3

UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)


def validate_uuid_key(key: str) -> None:
    if not isinstance(key, str) or not UUID_RE.match(key):
        raise ValueError(f"Invalid storage key: {key!r}")


class LocalStorage:
    def __init__(self, root: str | Path) -> None:
        self.root = Path(root)

    def delete(self, key: str) -> None:
        validate_uuid_key(key)
        (self.root / key).unlink(missing_ok=True)


class S3Storage:
    def __init__(self, bucket: str, endpoint: str | None = None, client=None) -> None:
        self.bucket = bucket
        self.client = client or boto3.client(
            "s3",
            endpoint_url=endpoint,
            region_name=os.environ.get("S3_REGION", "auto"),
        )

    def delete(self, key: str) -> None:
        validate_uuid_key(key)
        self.client.delete_object(Bucket=self.bucket, Key=key)
