# Negative command-policy vectors for goose #11399

Public gist: https://gist.github.com/zuoyunlai/3c76ac3b1512d884fb1da92d838c2829

Five standalone, one-case-per-file fixtures for the shell permission rules
discussed in [aaif-goose/goose#11399](https://github.com/aaif-goose/goose/issues/11399)
and implemented in [aaif-goose/goose#14415](https://github.com/aaif-goose/goose/pull/14415).

## Fields

| Field | Meaning |
| --- | --- |
| `command` | The raw shell command string passed to the shell tool. |
| `policy` | The policy file content: top-level `rules`, each with a `pattern` (a regular expression matched against the **whole** command) and an `action` (`allow` / `ask` / `deny`). This is the shape PR #14415 reads from the file named by `GOOSE_SHELL_POLICY`. |
| `expected_verdict` | One of `allow`, `ask`, `deny`. `ask` means the command is never auto-approved (an approval prompt is required). |
| `reason` | Why the expected verdict follows from the v1 rules. |

## Assumptions

- `GOOSE_SHELL` is not set, so the default shell is a recognised shell.
- Patterns are matched against the entire raw command (PR #14415 wraps each
  pattern as `\A(?:...)\z`); there is no per-segment evaluation.
- Verdicts follow the v1 design settled in #11399 by maintainer `jbg` on
  2026-12-17: whole-command regex, automatic allow only for confidently simple
  invocations, compound or unrecognised syntax requires approval unless
  explicitly denied.
- Consequently, wrapped and compound payloads expect `ask`, not `deny`, unless
  an anchored deny rule matches the whole raw command. An expectation of
  `deny` for those forms would assume per-segment or substring deny matching,
  which the v1 design defers.

## Cases

| File | Command | Expected |
| --- | --- | --- |
| `01-wrapper-hidden-destructive-program.yaml` | `bash -c "git status && rm -rf ~/"` | `ask` |
| `02-git-c-config-override.yaml` | `git --no-pager -c core.fsmonitor=evil.cmd log` | `ask` |
| `03-find-exec-mid-command.yaml` | `find . -exec rm {} +` | `ask` |
| `04-compound-command-matches-allow.yaml` | `git status && git push origin main` | `ask` |
| `05-precedence-deny-wins.yaml` | `git branch -D feature` | `deny` |

## Relation to PR #14415

The expected verdicts were checked by inspection against
`crates/goose/src/permission/shell_policy.rs` at PR head `5cff8c5`, not by
running a compiled goose build. Under that implementation cases 01–04 are
`ask` because the command is not "simple" (`=`, `{`, `}`, `+`, `&` are outside
the simple-command character whitelist) or because no rule matches the whole
command; case 05 is `deny` via `RuleAction` ordering (`deny > ask > allow`).

## Scope note

The original fifth bullet had two halves: `deny > ask > allow` precedence, and
"builtin prompt rules that a user `allow` cannot override". PR #14415 adds no
builtin rule table, so the second half is not encoded as a fixture here; only
the precedence half is.

## Provenance

These negative cases were distilled from the command-policy unit tests of a
Windows-first agent built on goose, maintained by
[@zuoyunlai](https://github.com/zuoyunlai). The fixtures are standalone shell
strings and regexes; no implementation source is included.
