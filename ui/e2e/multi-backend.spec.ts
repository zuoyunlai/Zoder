import { expect, test, type Page } from "@playwright/test";
import { FAKE_AGENT_WS_URL } from "./ports.mjs";

const composerPlaceholder = "发送消息，/ 调用指令";

async function openHandoffFromMenu(page: Page) {
  await page.getByRole("button", { name: "添加", exact: true }).click();
  await page.getByRole("button", { name: /跨后端接力/ }).click();
}

/** Non-Tauri browser preview: fake ACP agent through the pairing URL. */
test.describe("browser preview", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`/?acp=${FAKE_AGENT_WS_URL}&token=test-token&cwd=C%3A%5C`);
  });

  test("handoff requires a previewable lossy seed and explicit confirmation", async ({
    page,
  }) => {
    await page.getByRole("button", { name: /^新建会话/ }).click();
    await expect(page.getByRole("heading", { name: "新会话" })).toBeVisible();
    let composer = page.getByPlaceholder(composerPlaceholder);
    await composer.fill("请帮我重构解析器");
    await composer.press("Enter");
    // The pairing page rides a real WebSocket to the fake agent; under the
    // full suite's parallel load the round trip occasionally exceeds 5 s.
    await expect(page.getByText("你好完成")).toBeVisible({ timeout: 15000 });

    // An error path never opens a handoff preview on its own.
    await composer.fill("background-error");
    await composer.press("Enter");
    await expect(
      page.getByRole("dialog", { name: "跨后端接力预览" }),
    ).toBeHidden();
    await expect(page.getByRole("alert").first()).toBeVisible({ timeout: 5000 });
    await expect(
      page.getByRole("dialog", { name: "跨后端接力预览" }),
    ).toBeHidden();

    // Start a clean source thread for the handoff preview.
    await page.getByRole("button", { name: /^新建会话/ }).click();
    await expect(page.getByRole("heading", { name: "新会话" })).toBeVisible();
    composer = page.getByPlaceholder(composerPlaceholder);
    await composer.fill("请帮我重构解析器");
    await composer.press("Enter");
    // The pairing page rides a real WebSocket to the fake agent; under the
    // full suite's parallel load the round trip occasionally exceeds 5 s.
    await expect(page.getByText("你好完成")).toBeVisible({ timeout: 15000 });

    // The user opens the preview explicitly from the composer menu.
    await openHandoffFromMenu(page);
    const preview = page.getByRole("dialog", { name: "跨后端接力预览" });
    await expect(preview).toBeVisible();
    await expect(preview.getByText(/有损：仅包含用户与助手文本/)).toBeVisible();
    const seed = preview.getByLabel("接力种子预览");
    await expect(seed).toContainText("请帮我重构解析器");
    await expect(seed).not.toContainText("shell");
    await page.getByRole("button", { name: "取消" }).click();
    await expect(preview).toBeHidden();

    // Confirming creates a new thread seeded with the lossy seed and keeps the
    // source thread in the session list.
    await openHandoffFromMenu(page);
    await page.getByRole("button", { name: "确认在新后端线程继续" }).click();
    await expect(page.getByText(/已在新后端线程继续（有损接力）/)).toBeVisible();
    await expect(
      page.getByTestId("message-list").getByText(/\[有损接力种子\]/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /请帮我重构解析器/ }).first(),
    ).toBeVisible();
  });
});

interface MockTerminalProfile {
  id: string;
  name: string;
  transport: {
    kind: "terminal";
    command: string;
    args: string[];
    cwd: string;
    envNames: string[];
  };
  trustedHash?: string | null;
}

interface MockOptions {
  terminalRaw?: string;
  terminalProfile?: MockTerminalProfile;
  terminalProfiles?: MockTerminalProfile[];
  extraProfiles?: Array<{
    id: string;
    name: string;
    transport: Record<string, unknown>;
    trustedHash?: string | null;
  }>;
  threads?: unknown[];
  orchestration?: {
    tasks: unknown[];
    dispatches: unknown[];
    messages: unknown[];
    gates: unknown[];
  };
}

/**
 * Minimal Tauri IPC mock for desktop-only P3 surfaces: bootstrap + backend
 * list/select + thread store + orchestration + worktree creation. ACP still
 * talks to the real fake agent over WebSocket.
 */
async function mockTauri(page: Page, options: MockOptions = {}) {
  await page.addInitScript(
    ({ acpUrl, initial }) => {
      const state = {
        activeId: "bundled",
        threads: (initial.threads ?? []) as Array<Record<string, unknown>>,
        orchestration: initial.orchestration ?? {
          tasks: [],
          dispatches: [],
          messages: [],
          gates: [],
        },
        terminalRaw: initial.terminalRaw ?? "\u001b[32mTerminal ready\u001b[0m\r\nPrompt>",
        terminalInputs: [] as Array<{ id: string; data: string }>,
        worktreeCalls: [] as Array<{ workspace: string; name: string }>,
        threadUpserts: [] as Array<Record<string, unknown>>,
        threadDeletes: [] as string[],
        backendSelects: [] as string[],
        backendDefaults: [] as string[],
        runtimeEnsures: [] as string[],
        terminalStarted: false,
        startedProfileIds: [] as string[],
        terminalStartCalls: [] as Array<Record<string, unknown>>,
        terminalStopCalls: [] as Array<Record<string, unknown>>,
      };
      (window as any).__mock = state;
      const terminalProfiles =
        initial.terminalProfiles ??
        (initial.terminalProfile ? [initial.terminalProfile] : []);
      const terminalIdFor = (backendId: string) =>
        backendId === terminalProfiles[0]?.id
          ? "terminal-profile"
          : `terminal-${backendId}`;
      const backendList = () => ({
        version: 1,
        activeId: state.activeId,
        profiles: [
          {
            id: "bundled",
            name: "goose",
            transport: { kind: "bundled" },
            trustedHash: null,
            builtin: true,
            trusted: true,
            providerConfig: true,
          },
          {
            id: "claude-code",
            name: "Claude Code",
            transport: { kind: "bundled" },
            trustedHash: null,
          },
          {
            id: "codex",
            name: "Codex",
            transport: { kind: "bundled" },
            trustedHash: null,
          },
          ...(initial.extraProfiles ?? []),
          ...terminalProfiles,
        ],
      });
      (window as any).__TAURI_INTERNALS__ = {
        metadata: {
          currentWindow: { label: "main" },
          currentWebview: { label: "main" },
        },
        transformCallback: (cb: unknown) => {
          const id = Math.floor(Math.random() * 1e9);
          (window as any).__callbacks = (window as any).__callbacks ?? {};
          (window as any).__callbacks[id] = cb;
          return id;
        },
        unregisterCallback: () => {},
        convertFileSrc: (path: string) => path,
        invoke: async (command: string, args: any) => {
          switch (command) {
            case "bootstrap":
              return {
                acpUrl,
                token: "test-token",
                cwd: "C:\\",
                backendId: state.activeId,
                backendKind: "bundled",
                workspaceScope: "local",
                generation: 1,
                incarnation: 1,
                liveness: "live",
              };
            case "plugin:event|listen":
              return 1;
            case "plugin:event|unlisten":
              return null;
            case "backend_status":
              return {
                state: "ready",
                activeId: state.activeId,
                kind: "bundled",
                generation: 1,
                incarnation: 1,
                liveness: "live",
              };
            case "backend_list":
              return backendList();
            case "backend_select":
              state.activeId = args.id;
              state.backendSelects.push(args.id);
              return backendList();
            case "backend_set_default":
              state.activeId = args.id;
              state.backendDefaults.push(args.id);
              return backendList();
            case "backend_runtime_ensure": {
              state.runtimeEnsures.push(args.profileId);
              return {
                acpUrl,
                token: "test-token",
                cwd: "C:\\",
                backendId: args.profileId,
                backendKind: "bundled",
                workspaceScope: "local",
                generation: 1,
                incarnation: 1,
                liveness: "live",
              };
            }
            case "backend_runtime_stop":
              return null;
            case "backend_discover":
              return [];
            case "workspace_trust_status":
              return "trusted";
            case "list_workspace_trust":
              return [];
            case "thread_list":
              return { version: 1, threads: state.threads };
            case "thread_upsert": {
              state.threadUpserts.push(args.thread);
              const index = state.threads.findIndex(
                (thread) => thread.threadId === args.thread.threadId,
              );
              if (index >= 0) state.threads[index] = args.thread;
              else state.threads.push(args.thread);
              return { version: 1, threads: state.threads };
            }
            case "thread_set_binding":
              return { version: 1, threads: state.threads };
            case "thread_delete":
              state.threadDeletes.push(args.threadId);
              state.threads = state.threads.filter(
                (thread) => thread.threadId !== args.threadId,
              );
              return { version: 1, threads: state.threads };
            case "orchestration_list":
              return state.orchestration;
            case "workspace_git_worktree_create": {
              state.worktreeCalls.push({ workspace: args.workspace, name: args.name });
              return `${args.workspace}\\.worktrees\\${args.name}`;
            }
            case "local_control_status":
              return { enabled: false };
            case "remote_status":
              return { state: "idle", profileId: null, error: null };
            case "terminal_list":
              if (terminalProfiles.length > 0) {
                return terminalProfiles
                  .filter((profile) => state.startedProfileIds.includes(profile.id))
                  .map((profile) => ({
                    id: terminalIdFor(profile.id),
                    running: true,
                    kind: "terminal-backend",
                    shell: profile.transport.command,
                    profileId: profile.id,
                    cwd: args?.workspace ?? "C:\\",
                    cols: 100,
                    rows: 30,
                  }));
              }
              return [
                {
                  id: "term1",
                  running: true,
                  kind: "terminal-backend",
                  shell: "node",
                  cwd: "C:\\",
                  cols: 100,
                  rows: 30,
                },
              ];
            case "terminal_snapshot":
              return state.terminalRaw;
            case "terminal_backend_start_saved": {
              state.terminalStarted = true;
              state.terminalStartCalls.push(args);
              if (!state.startedProfileIds.includes(args.backendId)) {
                state.startedProfileIds.push(args.backendId);
              }
              const profile = terminalProfiles.find(
                (candidate) => candidate.id === args.backendId,
              );
              return {
                id: terminalIdFor(args.backendId),
                running: true,
                kind: "terminal-backend",
                shell: profile?.transport.command ?? "node",
                profileId: args.backendId,
                cwd: args.workspace ?? "C:\\",
                cols: 100,
                rows: 30,
              };
            }
            case "terminal_backend_stop":
              state.terminalStarted = false;
              state.startedProfileIds = [];
              state.terminalStopCalls.push(args);
              return null;
            case "terminal_backend_list":
              if (terminalProfiles.length > 0) {
                return terminalProfiles
                  .filter((profile) => state.startedProfileIds.includes(profile.id))
                  .map((profile) => ({
                    terminalId: terminalIdFor(profile.id),
                    profileId: profile.id,
                    running: true,
                    liveness: "live",
                    tier: "terminal-hosted",
                  }));
              }
              return [
                {
                  terminalId: "term1",
                  profileId: "",
                  running: true,
                  liveness: "live",
                  tier: "terminal-hosted",
                },
              ];
            case "terminal_input":
              state.terminalInputs.push({ id: args.id, data: args.data });
              return null;
            case "get_redaction_rules":
            case "draft_list":
            case "list_workspace_dir":
            case "list_workspace_trust":
              return [];
            case "has_typesafe_key":
              return true;
            case "read_voice_settings":
              return {};
            case "snapshot_usage":
              return { files: 0, bytes: 0 };
            case "pairing_status":
              return { running: false };
            case "list_model_providers":
              return [];
            default:
              return null;
          }
        },
      };
      (window as any).isTauri = true;
      localStorage.setItem(
        "zoder.features",
        JSON.stringify({
          version: 1,
          values: {
            MultiBackend: true,
            SharedLibrary: true,
            ZoderMcp: true,
            TerminalBackend: true,
          },
        }),
      );
      localStorage.setItem(
        "zoder.onboarding",
        JSON.stringify({
          version: 1,
          value: {
            shown: true,
            guideShownVersion: "2026-12-v1",
            setupShownVersion: "2026-12-v1",
          },
        }),
      );
    },
    { acpUrl: FAKE_AGENT_WS_URL, initial: options },
  );
}

test.describe("multi-backend (mocked desktop IPC + fake agent)", () => {
  test("parallel fan-out creates one thread per backend with independent worktrees and sends the prompt", async ({
    page,
  }) => {
    await mockTauri(page);
    await page.goto("http://localhost:4173/");
    await page.getByRole("button", { name: /^新建会话/ }).click();
    await expect(page.getByRole("button", { name: "并行扇出后端" })).toBeVisible();
    await page.getByRole("button", { name: "并行扇出后端" }).click();
    await page.getByLabel("Claude Code").check();
    await page.getByLabel("Codex").check();
    const composer = page.getByPlaceholder(composerPlaceholder);
    await composer.fill("fanout prompt");
    await composer.press("Enter");

    await expect(page.getByText(/并行线程（各自独立 worktree）/)).toBeVisible({
      timeout: 10000,
    });
    const mock = await page.evaluate(() => {
      const state = (window as any).__mock;
      return {
        worktrees: state.worktreeCalls,
        threads: state.threads,
        selects: state.backendSelects,
        defaults: state.backendDefaults,
        runtimeEnsures: state.runtimeEnsures,
      };
    });
    expect(mock.worktrees).toHaveLength(2);
    expect(mock.worktrees[0].name).not.toBe(mock.worktrees[1].name);
    const laneThreads = mock.threads.filter((thread: any) =>
      ["claude-code", "codex"].includes(thread.backendId),
    );
    expect(laneThreads).toHaveLength(2);
    const paths = laneThreads.map(
      (thread: any) => thread.isolation?.path ?? thread.workspace,
    );
    expect(new Set(paths).size).toBe(2);
    expect(laneThreads.map((thread: any) => thread.backendId).sort()).toEqual([
      "claude-code",
      "codex",
    ]);
    expect(mock.selects).toEqual([]);
    expect(mock.runtimeEnsures).toEqual(
      expect.arrayContaining(["claude-code", "codex"]),
    );
  });

  test("shared workspace requires explicit choice and warns about concurrent edits", async ({
    page,
  }) => {
    await mockTauri(page);
    await page.goto("http://localhost:4173/");
    await page.getByRole("button", { name: /^新建会话/ }).click();
    await page.getByRole("button", { name: "并行扇出后端" }).click();
    await page.getByLabel("Codex").check();
    await page.getByLabel("共享同一工作区").check();
    await expect(page.getByText("共享工作区会有并发修改风险。")).toBeVisible();
    const composer = page.getByPlaceholder(composerPlaceholder);
    await composer.fill("shared prompt");
    await composer.press("Enter");

    await expect(
      page
        .getByRole("status")
        .filter({ hasText: "已选择共享同一工作区" }),
    ).toBeVisible({ timeout: 10000 });
    const mock = await page.evaluate(() => {
      const state = (window as any).__mock;
      return {
        worktrees: state.worktreeCalls,
        threads: state.threads,
      };
    });
    expect(mock.worktrees).toHaveLength(0);
    const sharedLane = mock.threads.find(
      (thread: any) => thread.backendId === "codex",
    );
    expect(sharedLane).toBeTruthy();
    expect((sharedLane as any).isolation).toEqual({ kind: "shared" });
  });

  test("delegation lineage renders ask/gate/worker_done states and bubbles child permission", async ({
    page,
  }) => {
    await mockTauri(page, {
      threads: [
        {
          threadId: "p1",
          backendId: "bundled",
          acpSessionId: "fake-new-1",
          workspace: "C:\\",
          workspaceScope: "local",
          hostId: "local",
          title: "Parent",
          relation: "main",
          createdAt: "1",
          updatedAt: "1",
        },
        {
          threadId: "c1",
          backendId: "bundled",
          acpSessionId: "child-session",
          workspace: "C:\\",
          workspaceScope: "local",
          hostId: "local",
          title: "Child worker",
          relation: "delegated",
          parentThreadId: "p1",
          createdAt: "1",
          updatedAt: "1",
        },
      ],
      orchestration: {
        tasks: [{ taskId: "t1", parentThreadId: "p1", status: "dispatched" }],
        dispatches: [
          {
            dispatchId: "d1",
            taskId: "t1",
            backendId: "bundled",
            threadId: "c1",
            attempt: 1,
          },
        ],
        messages: [
          {
            messageId: "m1",
            dispatchId: "d1",
            taskId: "t1",
            kind: "ask",
            body: "Which branch?",
          },
        ],
        gates: [
          {
            gateId: "g1",
            taskId: "t1",
            question: "Ship it?",
            options: ["yes", "no"],
          },
        ],
      },
    });
    await page.goto("http://localhost:4173/");
    await page.getByRole("button", { name: /^新建会话/ }).click();
    await expect(page.getByText("委派与血缘")).toBeVisible({ timeout: 5000 });
    expect(await page.getByText("Child worker").first()).toBeVisible();
    expect(await page.getByText("来自子线程：Child worker")).toBeVisible();
    expect(await page.getByText("Which branch?")).toBeVisible();
    expect(await page.getByText("Ship it?")).toBeVisible();
    expect(await page.getByText(/dispatched/).first()).toBeVisible();

    // First gate answer wins in the UI.
    await page.getByRole("button", { name: "yes" }).click();
    await expect(page.getByText("已决定：yes")).toBeVisible();

    // Orchestration state updates are reflected through the dock refresh:
    // worker_done completed, missing_worker_done failed, unverifiable/circuit blocked.
    await page.evaluate(() => {
      const state = (window as any).__mock;
      state.threads.push(
        {
          threadId: "c2",
          backendId: "codex",
          workspace: "C:\\",
          workspaceScope: "local",
          hostId: "local",
          title: "Failed worker",
          relation: "delegated",
          parentThreadId: "p1",
          createdAt: "1",
          updatedAt: "1",
        },
        {
          threadId: "c3",
          backendId: "codex",
          workspace: "C:\\",
          workspaceScope: "local",
          hostId: "local",
          title: "Blocked worker",
          relation: "delegated",
          parentThreadId: "p1",
          createdAt: "1",
          updatedAt: "1",
        },
        {
          threadId: "c4",
          backendId: "codex",
          workspace: "C:\\",
          workspaceScope: "local",
          hostId: "local",
          title: "Unverifiable worker",
          relation: "delegated",
          parentThreadId: "p1",
          createdAt: "1",
          updatedAt: "1",
        },
      );
      state.orchestration = {
        tasks: [
          { taskId: "t1", parentThreadId: "p1", status: "completed" },
          {
            taskId: "t2",
            parentThreadId: "p1",
            status: "failed",
            failureReason: "missing_worker_done",
          },
          {
            taskId: "t3",
            parentThreadId: "p1",
            status: "blocked",
            blockedReason: "circuit_open",
          },
          {
            taskId: "t4",
            parentThreadId: "p1",
            status: "blocked",
            blockedReason: "unverifiable",
          },
        ],
        dispatches: [
          {
            dispatchId: "d1",
            taskId: "t1",
            backendId: "codex",
            threadId: "c1",
            attempt: 1,
            outcome: "succeeded",
          },
          {
            dispatchId: "d2",
            taskId: "t2",
            backendId: "codex",
            threadId: "c2",
            attempt: 1,
            outcome: "failed",
          },
          {
            dispatchId: "d3",
            taskId: "t3",
            backendId: "codex",
            threadId: "c3",
            attempt: 1,
            outcome: "failed",
          },
          {
            dispatchId: "d4",
            taskId: "t4",
            backendId: "codex",
            threadId: "c4",
            attempt: 1,
          },
        ],
        messages: [],
        gates: [],
      };
    });
    await expect(page.getByText(/missing_worker_done/)).toBeVisible({
      timeout: 7000,
    });
    expect(await page.getByText(/circuit_open/).isVisible()).toBe(true);
    expect(await page.getByText(/unverifiable/).isVisible()).toBe(true);
    expect(await page.getByText(/completed/).first().isVisible()).toBe(true);

    // Delegated child approval bubbles to the parent with the child thread name.
    const composer = page.getByPlaceholder(composerPlaceholder);
    await composer.fill("child-permission");
    await composer.press("Enter");
    await expect(
      page.getByRole("dialog", { name: "需要审批" }).getByText(
        "子线程 Child worker 正在请求权限",
      ),
    ).toBeVisible({ timeout: 5000 });
    await page.getByRole("button", { name: "允许一次" }).click();
    await expect(page.getByRole("dialog", { name: "需要审批" })).toBeHidden();

    // Stopping the parent cascades session/cancel down to the delegated child.
    await page
      .getByRole("button", { name: "停止父线程并级联停止子线程" })
      .click();
    await expect(page.getByText("child cancelled")).toBeVisible({ timeout: 5000 });
  });

  test("composer backend dropdown switches the current backend and never writes set-default (FR-019)", async ({
    page,
  }) => {
    await mockTauri(page);
    await page.goto("http://localhost:4173/");
    await page.getByRole("button", { name: /^新建会话/ }).click();
    await expect(page.getByPlaceholder(composerPlaceholder)).toBeVisible();
    // `getByLabel("后端")` alone also matches the fan-out button ("并行扇出后端");
    // exact keeps the locator on the composer select.
    const select = page.getByLabel("后端", { exact: true });
    await expect(select).toBeVisible();
    await select.selectOption("claude-code");
    await expect
      .poll(async () =>
        page.evaluate(() => (window as any).__mock.backendSelects as string[]),
      )
      .toContain("claude-code");
    const recorded = await page.evaluate(() => ({
      selects: (window as any).__mock.backendSelects as string[],
      defaults: (window as any).__mock.backendDefaults as string[],
    }));
    expect(recorded.defaults).not.toContain("claude-code");
    // Same-value selection is a UI no-op: no command fires at all.
    await select.selectOption("claude-code");
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => ({
      selects: (window as any).__mock.backendSelects as string[],
      defaults: (window as any).__mock.backendDefaults as string[],
    }));
    expect(after.selects.filter((id) => id === "claude-code")).toHaveLength(1);
    expect(after.defaults).toEqual([]);
  });

  test("normal new sessions persist a ZoderThread binding with acpSessionId", async ({
    page,
  }) => {
    await mockTauri(page);
    await page.goto("http://localhost:4173/");
    await page.getByRole("button", { name: /^新建会话/ }).click();
    await expect(page.getByPlaceholder(composerPlaceholder)).toBeVisible();
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const state = (window as any).__mock;
          return state.threads.some(
            (thread: any) =>
              thread.acpSessionId === "fake-new-1" &&
              thread.backendId === "bundled" &&
              thread.relation === "main" &&
              Boolean(thread.threadId),
          );
        }),
      )
      .toBe(true);
  });

  test("continues a terminal-hosted session in chat as a lossy copy and keeps the source", async ({
    page,
  }) => {
    await mockTauri(page, { terminalRaw: "\u001b[32mPrompt> fix tests\u001b[0m" });
    await page.goto("http://localhost:4173/");
    await page.getByRole("button", { name: /^新建会话/ }).click();
    await expect(
      page.getByRole("heading", { name: "终端托管后端" }),
    ).toBeVisible({ timeout: 5000 });
    await page.getByRole("button", { name: "在对话中继续（有损）" }).click();
    const preview = page.getByRole("dialog", { name: "有损续接预览" });
    await expect(preview).toBeVisible();
    const seed = preview.getByLabel("续接种子预览");
    await expect(seed).toContainText("[有损续接种子]");
    await expect(seed).toContainText("Prompt> fix tests");
    await expect(seed).not.toContainText("\u001b[32m");
    await page.getByRole("button", { name: "确认继续（有损）" }).click();
    await expect(page.getByText(/已在新会话继续（有损续接），原会话已保留/)).toBeVisible({
      timeout: 10000,
    });
    await expect(
      page.getByTestId("message-list").getByText(/\[有损续接种子\]/),
    ).toBeVisible();
  });


  test("terminal-to-chat continuation can target a trusted external chat backend", async ({
    page,
  }) => {
    await mockTauri(page, {
      terminalRaw: "\u001b[32mPrompt> fix tests\u001b[0m",
      extraProfiles: [
        {
          id: "claude",
          name: "Claude",
          transport: {
            kind: "stdio",
            command: "node",
            args: ["fake-agent.mjs"],
            cwd: "C:\\",
            envNames: [],
          },
          trustedHash: "confirmed",
        },
      ],
    });
    await page.goto("http://localhost:4173/");
    await page.getByRole("button", { name: /^新建会话/ }).click();
    await expect(
      page.getByRole("heading", { name: "终端托管后端" }),
    ).toBeVisible({ timeout: 5000 });
    await page.getByRole("button", { name: "在对话中继续（有损）" }).click();
    const preview = page.getByRole("dialog", { name: "有损续接预览" });
    const select = preview.getByLabel("目标后端");
    await expect(select).toHaveValue("chat:bundled");
    await select.selectOption("chat:claude");
    await expect(preview.getByText(/目标：Claude（对话）/)).toBeVisible();
    await preview.getByRole("button", { name: "确认继续（有损）" }).click();
    await expect(page.getByText(/已在新会话继续（有损续接），原会话已保留/)).toBeVisible({
      timeout: 10000,
    });
    await expect
      .poll(async () =>
        page.evaluate(() => (window as any).__mock.backendSelects as string[]),
      )
      .toContain("claude");
  });

  test("continues a chat into a saved terminal-hosted profile by starting it first", async ({
    page,
  }) => {
    await mockTauri(page, {
      terminalProfile: {
        id: "cli-agent",
        name: "CLI Agent",
        transport: {
          kind: "terminal",
          command: "node",
          args: ["fake-agent.mjs", "--terminal"],
          cwd: "",
          envNames: [],
        },
        trustedHash: "confirmed",
      },
    });
    await page.goto("http://localhost:4173/");
    await page.getByRole("button", { name: /^新建会话/ }).click();
    const composer = page.getByPlaceholder(composerPlaceholder);
    await composer.fill("请重构解析器");
    await composer.press("Enter");
    // The pairing page rides a real WebSocket to the fake agent; under the
    // full suite's parallel load the round trip occasionally exceeds 5 s.
    await expect(page.getByText("你好完成")).toBeVisible({ timeout: 15000 });
    await page.getByRole("button", { name: "添加", exact: true }).click();
    await page.getByRole("button", { name: /在终端中继续（有损）/ }).click();
    const preview = page.getByRole("dialog", { name: "有损续接预览" });
    await expect(preview).toBeVisible();
    await page.getByRole("button", { name: "确认继续（有损）" }).click();
    await expect(
      page.getByText("已发送到终端（有损续接），原会话已保留"),
    ).toBeVisible({ timeout: 10000 });
    const mock = await page.evaluate(() => {
      const state = (window as any).__mock;
      return {
        starts: state.terminalStartCalls,
        inputs: state.terminalInputs,
      };
    });
    expect(mock.starts).toContainEqual(
      expect.objectContaining({ backendId: "cli-agent" }),
    );
    expect(
      mock.inputs.some(
        (entry: { id: string; data: string }) =>
          entry.id === "terminal-profile" &&
          entry.data.includes("[有损续接种子]") &&
          entry.data.includes("请重构解析器"),
      ),
    ).toBe(true);
  });

  test("handoff lets the user pick a trusted target backend and confirms against it", async ({
    page,
  }) => {
    await mockTauri(page, {
      extraProfiles: [
        {
          id: "claude",
          name: "Claude",
          transport: {
            kind: "stdio",
            command: "node",
            args: ["fake-agent.mjs"],
            cwd: "C:\\",
            envNames: [],
          },
          trustedHash: "confirmed",
        },
        {
          id: "codex",
          name: "Codex",
          transport: {
            kind: "stdio",
            command: "node",
            args: ["fake-agent.mjs"],
            cwd: "C:\\",
            envNames: [],
          },
          trustedHash: "confirmed",
        },
      ],
    });
    await page.goto("http://localhost:4173/");
    await page.getByRole("button", { name: /^新建会话/ }).click();
    const composer = page.getByPlaceholder(composerPlaceholder);
    await composer.fill("请重构解析器");
    await composer.press("Enter");
    // The pairing page rides a real WebSocket to the fake agent; under the
    // full suite's parallel load the round trip occasionally exceeds 5 s.
    await expect(page.getByText("你好完成")).toBeVisible({ timeout: 15000 });

    await openHandoffFromMenu(page);
    const preview = page.getByRole("dialog", { name: "跨后端接力预览" });
    const select = preview.getByLabel("目标后端");
    await expect(select).toHaveValue("claude");
    await expect(select.locator("option")).toHaveText([
      "goose（内置）",
      "Claude",
      "Codex",
    ]);
    await select.selectOption("codex");
    await expect(preview.getByText(/目标后端：Codex/)).toBeVisible();
    await preview.getByRole("button", { name: "确认在新后端线程继续" }).click();
    await expect(page.getByText(/已在新后端线程继续（有损接力）/)).toBeVisible();
    await expect
      .poll(async () =>
        page.evaluate(() => (window as any).__mock.backendSelects as string[]),
      )
      .toContain("codex");
    await expect(
      page.getByTestId("message-list").getByText(/\[有损接力种子\]/),
    ).toBeVisible();
  });

  test("chat-to-terminal continuation lets the user pick a trusted terminal profile", async ({
    page,
  }) => {
    const terminal = (id: string, name: string) => ({
      id,
      name,
      transport: {
        kind: "terminal" as const,
        command: "node",
        args: ["fake-agent.mjs", "--terminal"],
        cwd: "",
        envNames: [],
      },
      trustedHash: "confirmed",
    });
    await mockTauri(page, {
      terminalProfiles: [terminal("cli-a", "CLI A"), terminal("cli-b", "CLI B")],
    });
    await page.goto("http://localhost:4173/");
    await page.getByRole("button", { name: /^新建会话/ }).click();
    const composer = page.getByPlaceholder(composerPlaceholder);
    await composer.fill("请重构解析器");
    await composer.press("Enter");
    // The pairing page rides a real WebSocket to the fake agent; under the
    // full suite's parallel load the round trip occasionally exceeds 5 s.
    await expect(page.getByText("你好完成")).toBeVisible({ timeout: 15000 });
    await page.getByRole("button", { name: "添加", exact: true }).click();
    await page.getByRole("button", { name: /在终端中继续（有损）/ }).click();
    const preview = page.getByRole("dialog", { name: "有损续接预览" });
    const select = preview.getByLabel("目标后端");
    await expect(select).toHaveValue("terminal:cli-a");
    await select.selectOption("terminal:cli-b");
    await expect(preview.getByText(/目标：CLI B（终端托管）/)).toBeVisible();
    await preview.getByRole("button", { name: "确认继续（有损）" }).click();
    await expect(
      page.getByText("已发送到终端（有损续接），原会话已保留"),
    ).toBeVisible({ timeout: 10000 });
    const mock = await page.evaluate(() => {
      const state = (window as any).__mock;
      return {
        starts: state.terminalStartCalls,
        inputs: state.terminalInputs,
      };
    });
    expect(mock.starts).toContainEqual(
      expect.objectContaining({ backendId: "cli-b" }),
    );
    expect(
      mock.inputs.some(
        (entry: { id: string; data: string }) =>
          entry.id === "terminal-cli-b" &&
          entry.data.includes("[有损续接种子]") &&
          entry.data.includes("请重构解析器"),
      ),
    ).toBe(true);
  });
});
