# Companion Preview Dock Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a “可视化” mode to the right dock that renders the existing companion panel at full size.

**Architecture:** Extend `RightMode` with `companion`, render `CompanionPanel` in `RightDock`, and pass the chat send callback down from `App`. `CompanionPanel` gains an optional empty state so the dock can explain how to trigger a screen.

**Tech Stack:** React + TypeScript, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-09-companion-preview-dock-design.md`

## Global Constraints

- Keep the existing chat-area `CompanionPanel`; the dock mode is an additional entry.
- Reuse `CompanionPanel`, `companionDocument`, and the existing `events.jsonl` write path; no Rust changes.
- All user-visible strings go through `ui/src/i18n.ts` with zh/en pairs.
- No automatic mode switch when a screen appears.

## Review Focus

- A workspace with no `screen.html`: the dock must show a hint, not a blank pane or a crash.
- A screen with `[data-choice]` buttons: clicking in the dock must still append to `events.jsonl` and offer “发送给智能体”.
- Switching between dock modes must not remount or lose the companion panel unexpectedly; the screen reloads on transcript revision.
- Clicking “可视化” from “从这里开始” must switch the dock, not close it.

---

### Task 1: Companion dock mode

**Files:**
- Modify: `ui/src/components/RightDock.tsx`
- Modify: `ui/src/components/CompanionPanel.tsx`
- Modify: `ui/src/App.tsx`
- Modify: `ui/src/i18n.ts`
- Test: `ui/src/components/RightDock.test.tsx` (create)

**Interfaces:**
- `export type RightMode = "home" | "files" | "browser" | "changes" | "git" | "companion";`
- `RightDockProps` gains `onSend?: (text: string) => void`.
- `CompanionPanelProps` gains `empty?: ReactNode`; when no screen is loaded it returns `empty ?? null`.

- [ ] **Step 1: Write the failing tests**

Create `ui/src/components/RightDock.test.tsx` with the invoke mock and minimal props:

```tsx
const props = {
  workspace: "G:\\work",
  listDir: async () => [],
  selectedFile: null,
  fileContent: null,
  fileError: null,
  onOpenFile: () => {},
  onCloseFile: () => {},
  onClosePanel: () => {},
  items: [],
  previewUrl: null,
  onClosePreview: () => {},
  desktop: true,
};

it("renders the companion panel in companion mode", async () => {
  invokeMock.mockResolvedValue('<button data-choice="a">A</button>');
  render(<RightDock {...props} mode="companion" onModeChange={() => {}} />);

  expect(await screen.findByText("可视化选项")).toBeInTheDocument();
});

it("shows a hint when there is no companion screen", async () => {
  invokeMock.mockRejectedValue(new Error("not found"));
  render(<RightDock {...props} mode="companion" onModeChange={() => {}} />);

  expect(
    await screen.findByText(/还没有可视化屏幕/),
  ).toBeInTheDocument();
});

it("switches to companion mode from home", () => {
  const onModeChange = vi.fn();
  render(<RightDock {...props} mode="home" onModeChange={onModeChange} />);

  fireEvent.click(screen.getByText("可视化"));
  expect(onModeChange).toHaveBeenCalledWith("companion");
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix ui test -- --run src/components/RightDock.test.tsx`
Expected: FAIL — `companion` is not a `RightMode` and no “可视化” entry exists.

- [ ] **Step 3: Implement**

- `RightDock.tsx`: add `"companion"` to `RightMode`; add `Sparkles` to the icon map; add `onSend` to props; add `"companion"` to the mode-button array with label `t("可视化")`; render:

```tsx
mode === "companion" ? (
  <div className="app-scroll min-h-0 flex-1 overflow-y-auto p-2">
    <CompanionPanel
      workspace={panelProps.workspace}
      revision={items.length}
      onSend={onSend}
      empty={
        <p className="text-xs text-muted-foreground">
          {t("还没有可视化屏幕。智能体写入 .zoder/companion/screen.html 后会显示在这里。")}
        </p>
      }
    />
  </div>
) : ...
```

- Add a “可视化” `HomeItem` with description `t("智能体推送的可视化选项")`.
- `CompanionPanel.tsx`: add `empty?: ReactNode`; change `if (!screen) return null;` to `if (!screen) return empty ?? null;`.
- `App.tsx`: pass `onSend={(text) => void send(text, [])}` to `RightDock`.
- `i18n.ts`: add zh/en pairs for `可视化`, `智能体推送的可视化选项`, `还没有可视化屏幕。智能体写入 .zoder/companion/screen.html 后会显示在这里。`
- Ensure the mode is persisted like the others (`onModeChange` already writes `RIGHT_MODE_KEY`).

- [ ] **Step 4: Run tests and build**

Run: `npm --prefix ui test -- --run src/components/RightDock.test.tsx src/components/CompanionPanel.test.tsx`
Expected: PASS.
Run: `npm --prefix ui run build`
Expected: build succeeds.

- [ ] **Step 5: Commit**

```bash
git add ui/src/components/RightDock.tsx ui/src/components/CompanionPanel.tsx ui/src/App.tsx ui/src/i18n.ts ui/src/components/RightDock.test.tsx
git commit -m "feat: add the companion mode to the right dock"
```

---

### Task 2: Final verification

- [ ] **Step 1: Run the full UI suite and build**

Run: `npm --prefix ui test -- --run`
Run: `npm --prefix ui run build`
Expected: all green.

- [ ] **Step 2: Run presubmit**

Run: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/presubmit.ps1 -SkipE2e -SkipPatchCompat`
Expected: `presubmit passed`.

- [ ] **Step 3: Commit and push**

```bash
git push origin feat/preview-ui
```

## 需求追溯

本计划为历史实施计划，暂无直接对应的结构化规格；`docs/specs/spec-panel/PRODUCT.md` 只覆盖结构化规格视图，本计划不涉及该视图。若补规格，至少需要覆盖以下用户可见行为：

- 右侧 dock 新增「可视化」模式，全尺寸渲染现有 companion 面板（Task 1）。
- companion 面板的空状态说明如何触发一个 screen（Task 1）。
