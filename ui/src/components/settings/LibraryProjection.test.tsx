import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { LibraryProjection } from "./LibraryProjection";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const mockedInvoke = vi.mocked(invoke);

function route(handler: (cmd: string, args: Record<string, unknown>) => unknown) {
  mockedInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    return handler(cmd, (args ?? {}) as Record<string, unknown>);
  });
}

afterEach(() => {
  cleanup();
  mockedInvoke.mockReset();
});

describe("LibraryProjection", () => {
  it("reviews a plan and applies the exact digest", async () => {
    const calls: string[] = [];
    route((cmd, args) => {
      calls.push(`${cmd}:${String(args.skill ?? "")}`);
      if (cmd === "library_list") return ["demo"];
      if (cmd === "library_plan") {
        return {
          skill: "demo",
          canonicalHash: "abc",
          digest: "digest-1",
          entries: [
            { target: ".agents/skills", relativeFile: "demo/SKILL.md", action: "will-update" },
            { target: ".claude/skills", relativeFile: "demo/SKILL.md", action: "left-alone", reason: "用户修改过该副本或该文件不是 Zoder 写入的" },
          ],
        };
      }
      if (cmd === "library_apply") return { updated: 1, linked: 0, fallbackCopied: 0, skipped: 1 };
      return [];
    });
    render(<LibraryProjection workspace="G:/demo" />);
    const review = await screen.findByRole("button", { name: "查看计划" });
    fireEvent.click(review);
    expect(await screen.findByText("将更新")).toBeTruthy();
    expect(screen.getByText("保持原样")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "应用此计划" }));
    expect(await screen.findByText("已更新 1 个目标，链接 0 个，回退复制 0 个，跳过 1 个")).toBeTruthy();
    expect(calls).toContain("library_apply:demo");
    const applyCall = mockedInvoke.mock.calls.find(([cmd]) => cmd === "library_apply");
    expect(applyCall?.[1]).toEqual({ workspace: "G:/demo", skill: "demo", digest: "digest-1", junction: false });
  });

  it("shows errors from plan failures", async () => {
    route((cmd) => {
      if (cmd === "library_list") return ["demo"];
      throw new Error("工作区未受信任，不能投影技能");
    });
    render(<LibraryProjection workspace="G:/demo" />);
    fireEvent.click(await screen.findByRole("button", { name: "查看计划" }));
    expect((await screen.findByRole("alert")).textContent).toContain("工作区未受信任");
  });

  it("passes the junction option to plan and apply when enabled", async () => {
    route((cmd) => {
      if (cmd === "library_list") return ["demo"];
      if (cmd === "library_plan") {
        return {
          skill: "demo",
          canonicalHash: "abc",
          digest: "digest-link",
          entries: [
            { target: ".agents/skills", relativeFile: "demo", action: "will-link" },
            { target: ".claude/skills", relativeFile: "demo", action: "no-change" },
          ],
        };
      }
      if (cmd === "library_apply") return { updated: 0, linked: 1, fallbackCopied: 0, skipped: 1 };
      return [];
    });
    render(<LibraryProjection workspace="G:/demo" />);
    fireEvent.click(await screen.findByLabelText("使用链接（junction，默认关闭）"));
    fireEvent.click(await screen.findByRole("button", { name: "查看计划" }));
    expect(await screen.findByText("将链接")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "应用此计划" }));
    await screen.findByText("已更新 0 个目标，链接 1 个，回退复制 0 个，跳过 1 个");
    const planCall = mockedInvoke.mock.calls.find(([cmd]) => cmd === "library_plan");
    expect(planCall?.[1]).toEqual({ workspace: "G:/demo", skill: "demo", junction: true });
    const applyCall = mockedInvoke.mock.calls.find(([cmd]) => cmd === "library_apply");
    expect(applyCall?.[1]).toEqual({
      workspace: "G:/demo",
      skill: "demo",
      digest: "digest-link",
      junction: true,
    });
  });

  it("shows the reviewed plan digest and persists per-backend projection bindings", async () => {
    let bindings: Array<Record<string, unknown>> = [];
    route((cmd, args) => {
      if (cmd === "library_list") return ["demo"];
      if (cmd === "library_bindings_list") return bindings;
      if (cmd === "library_binding_set") {
        bindings = [args.binding as Record<string, unknown>];
        return bindings;
      }
      if (cmd === "library_plan") {
        return {
          skill: "demo",
          canonicalHash: "abc",
          digest: "digest-reviewed-1",
          entries: [
            { target: ".agents/skills", relativeFile: "demo/SKILL.md", action: "will-update" },
            { target: ".claude/skills", relativeFile: "demo/SKILL.md", action: "no-change" },
          ],
        };
      }
      return [];
    });
    render(<LibraryProjection workspace="G:/demo" />);
    const delivery = await screen.findByLabelText("投影方式：共享根（.agents/skills）");
    fireEvent.change(delivery, { target: { value: "junction" } });
    await screen.findByText("已保存投影绑定");
    expect(mockedInvoke.mock.calls.find(([cmd]) => cmd === "library_binding_set")?.[1]).toEqual({
      workspace: "G:/demo",
      binding: {
        hostId: "local",
        backendId: "shared",
        delivery: "junction",
        state: "on",
      },
    });
    const enabled = screen.getByLabelText("启用投影：共享根（.agents/skills）");
    fireEvent.click(enabled);
    await waitFor(() => {
      const calls = mockedInvoke.mock.calls.filter(([cmd]) => cmd === "library_binding_set");
      expect(calls.at(-1)?.[1]).toEqual({
        workspace: "G:/demo",
        binding: {
          hostId: "local",
          backendId: "shared",
          delivery: "junction",
          state: "off",
        },
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "查看计划" }));
    expect(await screen.findByText("digest-reviewed-1")).toBeTruthy();
    expect(screen.getByText(/后端：共享根/)).toBeTruthy();
  });

  it("removes every projection with one explicit action", async () => {
    const removed: string[] = [];
    route((cmd, args) => {
      if (cmd === "library_list") return ["demo", "review"];
      if (cmd === "library_bindings_list") return [];
      if (cmd === "library_remove") {
        removed.push(String(args.skill));
        return { removed: 2, retainedModified: 0 };
      }
      return [];
    });
    render(<LibraryProjection workspace="G:/demo" />);
    fireEvent.click(await screen.findByRole("button", { name: "撤销全部投影" }));
    await screen.findByText("已撤销全部投影：移除 4 份副本，保留 0 份已修改副本");
    expect(removed).toEqual(["demo", "review"]);
  });
});
