"""Replay vectors-11399 fixtures through a Python model of PR #14415's
crates/goose/src/permission/shell_policy.rs decision() at head 5cff8c5.

This is a local consistency check: it models is_simple() and the
max(deny>ask>allow) / non-simple=>ask decision, it does NOT run the Rust
implementation. Requires PyYAML.
"""
import re
import sys
from pathlib import Path

import yaml

VECTOR_DIR = Path(__file__).resolve().parent
ORDER = {"allow": 1, "ask": 2, "deny": 3}
ALLOWED_EXTRA = set(" \t_-/.")
REQUIRED_KEYS = {"command", "policy", "expected_verdict", "reason"}


def is_simple(command: str) -> bool:
    parts = command.split(None, 1)
    first = parts[0] if parts else ""
    if not first or not first[0].isascii() or not first[0].isalpha():
        return False
    return all(ch.isascii() and (ch.isalnum() or ch in ALLOWED_EXTRA) for ch in command)


def normalize(command: str) -> str:
    return " ".join(command.split())


def decision(fixture):
    policy = fixture["policy"]
    assert set(policy.keys()) == {"rules"}, policy.keys()
    rules = policy["rules"]
    assert rules, "policy must have rules"
    for rule in rules:
        assert set(rule.keys()) == {"pattern", "action"}, rule.keys()
        assert rule["action"] in ORDER, rule["action"]

    command = fixture["command"]
    simple = is_simple(command)
    normalized = normalize(command) if simple else None

    matched = []
    for rule in rules:
        raw_hit = re.fullmatch(rule["pattern"], command) is not None
        norm_hit = (
            simple
            and rule["action"] != "allow"
            and re.fullmatch(rule["pattern"], normalized) is not None
        )
        if raw_hit or norm_hit:
            matched.append((rule["action"], rule["pattern"], "raw" if raw_hit else "normalized"))

    actions = [m[0] for m in matched]
    worst = max(actions, key=lambda a: ORDER[a]) if actions else None
    if worst == "deny":
        verdict = "deny"
    elif not simple:
        verdict = "ask"
    elif worst is not None:
        verdict = worst
    else:
        verdict = None  # falls through to SmartApprove / tool-level permission
    return verdict, simple, actions, matched


def main():
    files = sorted(p for p in VECTOR_DIR.glob("*.yaml"))
    if len(files) != 5:
        print(f"FAIL: expected 5 yaml files, found {len(files)}")
        sys.exit(1)
    ok = True
    for path in files:
        fixture = yaml.safe_load(path.read_text(encoding="utf-8"))
        missing = REQUIRED_KEYS - set(fixture)
        extra = set(fixture) - REQUIRED_KEYS
        if missing or extra:
            print(f"FAIL {path.name}: missing={missing} extra={extra}")
            ok = False
            continue
        verdict, simple, actions, matched = decision(fixture)
        expected = fixture["expected_verdict"]
        status = "PASS" if verdict == expected else "FAIL"
        if verdict != expected:
            ok = False
        print(f"{status} {path.name}")
        print(f"     command : {fixture['command']!r}")
        print(f"     is_simple={simple} matched={actions} expected={expected} got={verdict}")
        for action, pattern, how in matched:
            print(f"       - {action:5} via {how:10} pattern={pattern!r}")
    print("\nALL PASS" if ok else "\nSOME FAILED")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
