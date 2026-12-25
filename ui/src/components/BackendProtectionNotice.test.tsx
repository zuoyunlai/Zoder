import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BackendProtectionNotice, formatProtectionLines, protectionLines } from "./BackendProtectionNotice";
import { useAppStore } from "../state/store";
import { bundledContractHandshake } from "../backendContract";
import type { AgentCapabilities } from "@agentclientprotocol/sdk";

afterEach(() => {
  cleanup();
  useAppStore.setState({ backendInfo: null });
});

function handshakeWith(declared: boolean) {
  return {
    protocolVersion: 1,
    agentInfo: { name: "goose", version: "1.63.0" },
    agentCapabilities: (declared
      ? {
          _meta: {
            zoder: { deepContract: bundledContractHandshake() },
          },
        }
      : {}) as unknown as AgentCapabilities,
  };
}

describe("BackendProtectionNotice (backend-contract FR-001/FR-003)", () => {
  it("shows bridge partial and unavailable buckets for external backends", () => {
    useAppStore.setState({ backendInfo: null });
    render(<BackendProtectionNotice kind="stdio" />);
    const notice = screen.getByRole("note", { name: "后端保障范围" });
    expect(notice.textContent).toContain("桥基线（所有后端）：");
    expect(notice.textContent).toContain("MCP 凭据在桥内解析且不写入日志");
    expect(notice.textContent).toContain("方法级审计");
    expect(notice.textContent).toContain("桥层部分：");
    expect(notice.textContent).toContain("工作区信任");
    expect(notice.textContent).toContain("不可用：");
    expect(notice.textContent).toContain("Claude hooks 兼容");
    expect(notice.textContent).toContain(
      "不保障：不继承 Zoder 的 goose 深度能力",
    );
    expect(notice.textContent).not.toContain("完整（内置 goose 进程内）");
  });

  it("shows the full bucket only when bundled goose declares the deep contract", () => {
    useAppStore.setState({
      backendInfo: handshakeWith(true) as never,
    });
    render(<BackendProtectionNotice kind="bundled" />);
    const notice = screen.getByRole("note", { name: "后端保障范围" });
    expect(notice.textContent).toContain("桥基线（所有后端）：");
    expect(notice.textContent).toContain("完整（内置 goose 进程内）：");
    expect(notice.textContent).toContain("工作区信任");
    expect(notice.textContent).toContain("命令策略");
    expect(notice.textContent).toContain("工具输出脱敏与密钥代理");
    expect(notice.textContent).toContain("不保障项：无。");
    expect(notice.textContent).not.toContain("不保障：不继承");
  });

  it("degrades a bundled backend with no declared deep contract", () => {
    useAppStore.setState({
      backendInfo: handshakeWith(false) as never,
    });
    render(<BackendProtectionNotice kind="bundled" />);
    const notice = screen.getByRole("note", { name: "后端保障范围" });
    expect(notice.textContent).toContain("内置 goose 未声明深度契约");
    expect(notice.textContent).toContain("桥层部分：");
    expect(notice.textContent).toContain("不可用：");
    expect(notice.textContent).not.toContain("完整（内置 goose 进程内）");
    expect(notice.textContent).toContain("不保障：未标为完整的项");
  });

  it("shows the structured-capability degradation for terminal-hosted backends", () => {
    useAppStore.setState({ backendInfo: null });
    render(<BackendProtectionNotice kind="terminal" />);
    const notice = screen.getByRole("note", { name: "后端保障范围" });
    expect(notice.textContent).toContain("终端托管降级");
    expect(notice.textContent).toContain("不提供结构化审批卡");
    expect(notice.textContent).toContain("在终端视图直接回答");
    expect(notice.textContent).not.toContain("完整（内置 goose 进程内）");
  });

  it("stays hidden while the backend kind is unknown", () => {
    render(<BackendProtectionNotice kind={undefined} />);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("formats manifest-driven lines through the translation function", () => {
    const lines = protectionLines("bundled", bundledContractHandshake());
    const rendered = formatProtectionLines(lines, (text, params) =>
      params ? `${text}|${params.items}` : text,
    );
    expect(rendered.some((line) => line.startsWith("完整（内置 goose 进程内）："))).toBe(true);
    expect(rendered).toContain("不保障项：无。");
  });
});
