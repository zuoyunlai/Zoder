import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
});
