import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BackendProtectionNotice } from "./BackendProtectionNotice";

afterEach(cleanup);

describe("BackendProtectionNotice (FR-007)", () => {
  it("shows the bridge guarantees and missing goose protections for external backends", () => {
    render(<BackendProtectionNotice kind="stdio" />);
    const notice = screen.getByRole("note", { name: "后端保障范围" });
    expect(notice.textContent).toContain("不继承 Zoder 的 goose 补丁");
    expect(notice.textContent).toContain("工作区信任、命令策略和工具输出脱敏");
    expect(notice.textContent).toContain("MCP 凭据在桥内解析且不写入日志");
    expect(notice.textContent).toContain("按后端隔离的审批路由");
  });

  it("shows the goose patch protections and bridge guarantees for the bundled backend", () => {
    render(<BackendProtectionNotice kind="bundled" />);
    const notice = screen.getByRole("note", { name: "后端保障范围" });
    expect(notice.textContent).toContain("来自 Zoder 的 goose 补丁");
    expect(notice.textContent).toContain("工作区信任、命令策略、工具输出脱敏与密钥代理");
    expect(notice.textContent).toContain("Zoder 桥：MCP 凭据在桥内解析");
    expect(notice.textContent).not.toContain("不继承");
  });

  it("shows the structured-capability degradation for terminal-hosted backends", () => {
    render(<BackendProtectionNotice kind="terminal" />);
    const notice = screen.getByRole("note", { name: "后端保障范围" });
    expect(notice.textContent).toContain("终端托管降级");
    expect(notice.textContent).toContain("不提供结构化审批卡");
    expect(notice.textContent).toContain("在终端视图直接回答");
  });

  it("stays hidden while the backend kind is unknown", () => {
    render(<BackendProtectionNotice kind={undefined} />);
    expect(screen.queryByRole("note")).toBeNull();
  });
});
