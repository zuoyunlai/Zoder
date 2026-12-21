import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BackendProtectionNotice } from "./BackendProtectionNotice";

afterEach(cleanup);

describe("BackendProtectionNotice (FR-007)", () => {
  it("shows the bridge guarantees and missing goose protections for external backends", () => {
    render(<BackendProtectionNotice kind="stdio" />);
    const notice = screen.getByRole("note", { name: "外部后端保护范围" });
    expect(notice.textContent).toContain("不继承 Zoder 的 goose 补丁");
    expect(notice.textContent).toContain("工作区信任、命令策略和工具输出脱敏");
    expect(notice.textContent).toContain("MCP 凭据在桥内解析且不写入日志");
    expect(notice.textContent).toContain("按后端隔离的审批路由");
  });

  it("stays hidden for bundled and terminal-hosted backends", () => {
    const { rerender } = render(<BackendProtectionNotice kind="bundled" />);
    expect(screen.queryByRole("note")).toBeNull();
    rerender(<BackendProtectionNotice kind="terminal" />);
    expect(screen.queryByRole("note")).toBeNull();
    rerender(<BackendProtectionNotice kind={undefined} />);
    expect(screen.queryByRole("note")).toBeNull();
  });
});
