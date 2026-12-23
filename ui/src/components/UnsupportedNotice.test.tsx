import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { InitializeResponse } from "@agentclientprotocol/sdk";
import {
  recordCapabilityProbe,
  resetCapabilityProbes,
} from "../backendCapabilities";
import { useAppStore } from "../state/store";
import { setLanguage } from "../i18n";
import { UnsupportedNotice } from "./UnsupportedNotice";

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
    recordCapabilityProbe("diagnostics", false);
    render(<UnsupportedNotice capability="diagnostics" />);

    expect(screen.getByRole("status")).toHaveTextContent(
      "当前后端不支持该功能",
    );
    expect(screen.getByText("切换到支持该功能的后端后可用")).toBeInTheDocument();
  });

  // R4c: the notice is part of the remote surface, so its copy has to parse in
  // English too. The EN entries are load-bearing: without them the status keeps
  // the Chinese sentences and the assertions below fail.
  it("renders the English copy when the language is English", () => {
    useBackend(CLAUDE_INFO);
    recordCapabilityProbe("diagnostics", false);
    setLanguage("en");
    try {
      render(<UnsupportedNotice capability="diagnostics" />);

      expect(screen.getByRole("status")).toHaveTextContent(
        "This feature is not supported by the current backend",
      );
      expect(
        screen.getByText("Switch to a backend that supports this feature to use it"),
      ).toBeInTheDocument();
    } finally {
      setLanguage("zh");
    }
  });
});
