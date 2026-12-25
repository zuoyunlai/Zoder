# #11399 / PR #14415 回复发布记录（2026-12-25）

两条英文回复均已发布：

- Public gist（5 个 YAML + README）：
  https://gist.github.com/zuoyunlai/3c76ac3b1512d884fb1da92d838c2829
- 回复 @DSHCorrectover（issue #11399）：
  https://github.com/aaif-goose/goose/issues/11399#issuecomment-8066999750
- PR #14415 review comment（COMMENTED）：
  https://github.com/aaif-goose/goose/pull/14415#pullrequestreview-6507878588

备注：

- PR review 写的是 "by inspection — I did not run this branch"：未运行该分支的
  Rust 测试；5 个向量的期望值仅按 `shell_policy.rs` @ `5cff8c5` 的逻辑模型重放
  一致。如日后实跑，再更新表述。
- `DSHCorrectover` 的 registry 目前仍无公开链接，回复只问公开地址、维护者与
  license，未承诺并入对方的语料库。
- 以下为实际发布文本（与 GitHub 上的内容一致）。

---

## 1. 回复 @DSHCorrectover（issue #11399，issuecomment-8063777515）

@DSHCorrectover — the five cases are now published as a public gist:
https://gist.github.com/zuoyunlai/3c76ac3b1512d884fb1da92d838c2829 — one YAML
file per case with `command` / `policy` / `expected_verdict` / `reason`, plus a
README.

Before they go into your corpus, could you point me to the public location of
the corpus you describe? A link to the repository or gist where the manifest,
replay script and registry row live, who maintains it, and the license it is
published under would let readers verify what they are being credited into;
nothing in this thread links to it yet.

One correction for the registry row so it records the right expectation: my
vectors are stated against the v1 semantics jbg settled on in this thread
(whole-command regex; automatic allow only for simple invocations). Under that
reading four of the five classes expect `ask`, not `deny` — wrapper payload,
non-adjacent `-c` override, mid-command `-exec`, and the compound command that
matches an allow rule — because an anchored deny rule does not match the entire
raw command. Only the precedence vector expects `deny`. If your corpus stores a
`deny` expectation for the wrapped or compound forms, it is encoding
per-segment evaluation, which this thread explicitly deferred.

Also, your list drops the second half of my fifth bullet: "builtin prompt rules
that a user `allow` cannot override". PR #14415 has no builtin rule table, so I
am treating precedence as the command-level testable half; please record the
builtin-rule half as not applicable to v1 rather than as covered.

---

## 2. Review comment on PR #14415

Read through `crates/goose/src/permission/shell_policy.rs` at `5cff8c5` (by
inspection — I did not run this branch). The anchored whole-command matching,
the non-simple ⇒ `ask` fallback, and `RuleAction::max()` precedence line up with
the decisions in #11399. I checked five negative vectors from our suite against
that logic and all five land on the expected verdict under v1. They are
standalone YAML fixtures, one case per file with `command` / `policy` /
`expected_verdict` / `reason`:

https://gist.github.com/zuoyunlai/3c76ac3b1512d884fb1da92d838c2829

Summary (policy file format, default shell, `GOOSE_SHELL` unset):

1. `bash -c "git status && rm -rf ~/"` — allow
   `git\s+(status|log|diff|show)(\s.*)?`, deny `rm\s+-rf(\s.*)?` → **ask**.
   The wrapped payload must not borrow the `git status` prefix; neither rule
   matches the whole raw command, so the verdict is ask rather than deny.
2. `git --no-pager -c core.fsmonitor=evil.cmd log` — allow `git\s+.*` → **ask**.
   The `-c` override is not adjacent to the program name; the allow regex
   matches the raw string, but `=` takes the command out of `is_simple`.
3. `find . -exec rm {} +` — allow `find\s+.*` → **ask**. The destructive
   program is mid-command; the allow regex matches, but `{`, `}` and `+` take
   it out of `is_simple`.
4. `git status && git push origin main` — allow `git\s+.*` → **ask**. The whole
   raw command matches the allow regex, but `&&` joins two invocations, so the
   allow match must be downgraded.
5. `git branch -D feature` — allow `git\s+.*`, deny
   `git\s+branch\s+(-D|-d)\s+.*`, ask `git\s+branch\s+.*` → **deny**. Deny is
   deliberately declared before ask; precedence must not depend on rule order.

Two observations beyond the fixtures:

- Cases 01–04 all end up `ask` only because of the `is_simple` character
  whitelist (`=`, `{`, `}`, `+`, `&` and, in case 01, quotes/`~` are excluded),
  not because the code recognises a wrapper or compound form. That is
  conservative and gives the right result for these strings, but for cases
  02–04 the whitelist is the only thing standing between a raw allow-regex
  match and `allow`. If it is ever relaxed (for example, to allow `=` in
  flags), those three would become `allow`. These are worth pinning as
  regression tests for that boundary.
- The whitelist alone cannot see process-executing git subcommands.
  `git submodule foreach rm -rf target` is letters, spaces and hyphens only,
  so `is_simple()` returns true and an allow rule like `git\s+.*` yields
  **allow**, yet `git submodule foreach` runs the remainder as a shell command
  in every submodule. Is a permissive `git ...` allow intended to cover that?
  If not, this may need a subcommand-level exception (or a documented
  boundary), because character classification cannot catch it.
