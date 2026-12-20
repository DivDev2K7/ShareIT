from pathlib import Path
import re

UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)


class LocalStorage:
    def __init__(self, root: str | Path) -> None:
        self.root = Path(root)

    def delete(self, key: str) -> None:
        if not isinstance(key, str) or not UUID_RE.match(key):
            raise ValueError(f"Invalid storage key: {key!r}")
        (self.root / key).unlink(missing_ok=True)
