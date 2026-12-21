import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { InitializeResponse } from "@agentclientprotocol/sdk";

const { storeState, invokeMock } = vi.hoisted(() => ({
  storeState: {
    workspace: "G:\\work" as string | undefined,
    currentId: "s1" as string | undefined,
    listTools: vi.fn(),
    backendInfo: null as InitializeResponse | null,
    backendStatus: null as
      | { generation: number; activeId: string; kind: string; state: string }
      | null,
  },
  invokeMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: () => true,
}));

vi.mock("../../state/store", () => {
  const useAppStore = (selector: (state: typeof storeState) => unknown) =>
    selector(storeState);
  (useAppStore as unknown as { getState: () => typeof storeState }).getState =
    () => storeState;
  return { useAppStore };
});

import { ClaudeAgentSettings } from "./ClaudeAgentSettings";
import {
  recordCapabilityProbe,
  resetCapabilityProbes,
} from "../../backendCapabilities";
import {
  configurePlatformCapabilities,
  resetPlatformCapabilities,
} from "../../platform/policy";

const GOOSE_INFO: InitializeResponse = {
  protocolVersion: 1,
  agentInfo: { name: "goose", version: "1.62.0" },
  agentCapabilities: { _meta: { goose: {} } } as never,
};

const CLAUDE_INFO: InitializeResponse = {
  protocolVersion: 1,
  agentInfo: { name: "claude", version: "1.0.0" },
  agentCapabilities: {},
};

const agents = [
  {
    name: "代码审查",
    description: "审查最近改动",
    model: "claude-sonnet",
    tools: ["read"],
    disallowedTools: [],
    skills: [],
    memory: null,
    permissionMode: null,
    background: false,
    isolation: null,
    color: null,
    global: false,
    path: "G:\\work\\.claude\\agents\\review.md",
  },
  {
    name: "文档整理",
    description: "整理文档",
    model: null,
    tools: [],
    disallowedTools: [],
    skills: [],
    memory: null,
    permissionMode: null,
    background: false,
    isolation: null,
    color: null,
    global: true,
    path: "C:\\Users\\me\\.claude\\agents\\docs.md",
  },
];

function useBackend(info: InitializeResponse | null): void {
  storeState.backendInfo = info;
  storeState.backendStatus = info
    ? { generation: 1, activeId: "test", kind: "bundled", state: "ready" }
    : null;
}

describe("ClaudeAgentSettings", () => {
  beforeEach(() => {
    storeState.listTools.mockReset();
    invokeMock.mockReset();
    storeState.workspace = "G:\\work";
    storeState.currentId = "s1";
    storeState.listTools.mockResolvedValue([
      { name: "read", description: "", parameters: [], inputSchema: {} },
    ]);
    invokeMock.mockResolvedValue(agents);
    configurePlatformCapabilities({ desktop: true });
  });

  afterEach(() => {
    cleanup();
    resetCapabilityProbes();
    resetPlatformCapabilities();
    useBackend(null);
  });

  it("lists local agent definitions on a goose backend", async () => {
    useBackend(GOOSE_INFO);
    render(<ClaudeAgentSettings />);

    expect(await screen.findByText("代码审查")).toBeInTheDocument();
    expect(screen.getByText("文档整理")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("list_claude_agents", {
      workspace: "G:\\work",
    });
    expect(storeState.listTools).toHaveBeenCalledWith("s1");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("keeps the local agent list on a backend without tool coverage", async () => {
    useBackend(CLAUDE_INFO);
    recordCapabilityProbe("tools", false);
    render(<ClaudeAgentSettings />);

    expect(await screen.findByText("代码审查")).toBeInTheDocument();
    expect(screen.getByText("文档整理")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "当前后端不支持该功能",
    );
    expect(storeState.listTools).not.toHaveBeenCalled();
  });
});
