import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { InitializeResponse } from "@agentclientprotocol/sdk";
import { resetCapabilityProbes } from "../backendCapabilities";
import { useAppStore } from "../state/store";
import { UnsupportedNotice } from "./UnsupportedNotice";

const GOOSE_INFO: InitializeResponse = {
  protocolVersion: 1,
  agentInfo: { name: "goose", version: "1.62.0" },
  agentCapabilities: {},
};

const CLAUDE_INFO: InitializeResponse = {
  protocolVersion: 1,
  agentInfo: { name: "claude", version: "1.0.0" },
  agentCapabilities: {},
};

function useBackend(info: InitializeResponse | null, generation = 1): void {
  useAppStore.setState({
    backendInfo: info,
    backendStatus: info
      ? { generation, activeId: "test", kind: "bundled", state: "ready" }
      : null,
  });
}

describe("UnsupportedNotice", () => {
  afterEach(() => {
    cleanup();
    resetCapabilityProbes();
    useBackend(null);
  });

  it("renders nothing before a handshake (unknown still attempts)", () => {
    useBackend(null);
    render(<UnsupportedNotice capability="diagnostics" />);

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("renders nothing when the backend serves the family", () => {
    useBackend(GOOSE_INFO);
    render(<UnsupportedNotice capability="diagnostics" />);

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(
      screen.queryByText("当前后端不支持该功能"),
    ).not.toBeInTheDocument();
  });

  it("explains the missing feature when the family is off", () => {
    useBackend(CLAUDE_INFO);
    render(<UnsupportedNotice capability="diagnostics" />);

    expect(screen.getByRole("status")).toHaveTextContent(
      "当前后端不支持该功能",
    );
    expect(screen.getByText("切换到内置后端后可用")).toBeInTheDocument();
  });
});
