#!/usr/bin/env python3
"""Recover a RustCode goose sessions.db whose header page count is stale.

The common failure is a truncated SQLite file whose header still records the
old page count, which makes SQLite report "database disk image is malformed"
even though the remaining pages are readable. This script backs up the
database, repairs a copy's page count, verifies it, VACUUMs a clean database,
and optionally installs it in place.

Usage:
    python scripts/recover-sessions-db.py
    python scripts/recover-sessions-db.py --db <path> --apply
    python scripts/recover-sessions-db.py --db <path> --quarantine
"""

from __future__ import annotations

import argparse
import datetime as dt
import os
import shutil
import sqlite3
import sys
from pathlib import Path

MAGIC = b"SQLite format 3\x00"
HEADER_SIZE = 100


def default_db_path() -> Path:
    local = os.environ.get("LOCALAPPDATA")
    if not local:
        raise SystemExit("LOCALAPPDATA is not set; pass --db explicitly")
    root = Path(local)
    current = (
        root
        / "Zoder"
        / "goose-home"
        / "Block"
        / "goose"
        / "data"
        / "sessions"
        / "sessions.db"
    )
    legacy = (
        root
        / "RustCode"
        / "goose-home"
        / "Block"
        / "goose"
        / "data"
        / "sessions"
        / "sessions.db"
    )
    if current.exists() or not legacy.exists():
        return current
    return legacy


def page_size(data: bytes) -> int:
    raw = int.from_bytes(data[16:18], "big")
    size = 65536 if raw == 1 else raw
    if size < 512 or size > 65536 or size & (size - 1):
        raise SystemExit(f"unsupported SQLite page size: {size}")
    return size


def quarantine_active(db_path: Path, backup_dir: Path) -> None:
    target_dir = backup_dir / "quarantine"
    target_dir.mkdir(parents=True, exist_ok=True)
    for suffix in ("", "-wal", "-shm"):
        target = Path(str(db_path) + suffix)
        if target.exists():
            os.replace(target, target_dir / target.name)
    print(f"quarantined:   {db_path} -> {target_dir}")


def recover(db_path: Path, apply: bool, quarantine: bool) -> int:
    if not db_path.is_file():
        raise SystemExit(f"database not found: {db_path}")

    data = db_path.read_bytes()
    if len(data) < HEADER_SIZE or not data.startswith(MAGIC):
        raise SystemExit(f"not a SQLite database: {db_path}")

    size = page_size(data)
    actual_pages = len(data) // size
    header_pages = int.from_bytes(data[28:32], "big")
    print(f"db:            {db_path}")
    print(f"page size:     {size}")
    print(f"header pages:  {header_pages}")
    print(f"actual pages:  {actual_pages}")

    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    backup_dir = db_path.parent / f"recovery-{stamp}"
    backup_dir.mkdir(parents=True, exist_ok=True)
    for suffix in ("", "-wal", "-shm"):
        source = Path(str(db_path) + suffix)
        if source.exists():
            shutil.copy2(source, backup_dir / source.name)
    print(f"backup:        {backup_dir}")

    working = backup_dir / "working.db"
    patched = bytearray(data)
    patched[28:32] = actual_pages.to_bytes(4, "big")
    working.write_bytes(patched)

    try:
        con = sqlite3.connect(working)
        check = con.execute("pragma quick_check").fetchone()
        print(f"quick_check:   {check}")
        if not check or check[0] != "ok":
            if quarantine:
                quarantine_active(db_path, backup_dir)
                return 0
            raise SystemExit("quick_check failed; pass --quarantine to move it aside")
        sessions = con.execute("select count(*) from sessions").fetchone()[0]
        messages = con.execute("select count(*) from messages").fetchone()[0]
        print(f"sessions:      {sessions}")
        print(f"messages:      {messages}")
        recovered = backup_dir / "recovered.db"
        con.execute("VACUUM INTO ?", (str(recovered),))
        con.close()
    except sqlite3.DatabaseError as error:
        if quarantine:
            quarantine_active(db_path, backup_dir)
            return 0
        raise SystemExit(
            f"recovery failed: {error}; pass --quarantine to move it aside"
        ) from error

    verify = sqlite3.connect(recovered)
    integrity = verify.execute("pragma integrity_check").fetchone()
    print(f"integrity:     {integrity}")
    verify.close()
    if not integrity or integrity[0] != "ok":
        raise SystemExit("recovered database failed integrity_check")

    if not apply:
        print(f"recovered:     {recovered}")
        print("dry run only; pass --apply to replace the active database")
        return 0

    replacement = db_path.with_name(db_path.name + ".recovered.tmp")
    shutil.copy2(recovered, replacement)
    for suffix in ("-wal", "-shm"):
        target = Path(str(db_path) + suffix)
        if target.exists():
            os.replace(target, backup_dir / (target.name + ".replaced"))
    os.replace(replacement, db_path)
    print(f"applied:       {db_path}")
    print("restart Zoder to load the recovered sessions")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=None, help="sessions.db path")
    parser.add_argument(
        "--apply",
        action="store_true",
        help="replace the active database after a successful recovery",
    )
    parser.add_argument(
        "--quarantine",
        action="store_true",
        help="back up and move the active database aside if recovery fails",
    )
    args = parser.parse_args()
    db_path = args.db or default_db_path()
    return recover(db_path, args.apply, args.quarantine)


if __name__ == "__main__":
    sys.exit(main())
