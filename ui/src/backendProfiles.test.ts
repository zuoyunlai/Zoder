import { describe, expect, it } from "vitest";
import { hasEnglishTranslation } from "./i18n";
import {
  describeBackendTarget,
  shortFingerprint,
  type BackendTransport,
} from "./backendProfiles";

const stdio: BackendTransport = {
  kind: "stdio",
  command: "claude",
  args: ["--acp", "--verbose"],
  cwd: "D:\\work",
  envNames: ["ANTHROPIC_API_KEY"],
};

describe("describeBackendTarget", () => {
  it("shows the resolved executable, the full arguments and the cwd", () => {
    expect(describeBackendTarget(stdio, "C:\\bin\\claude.exe").rows).toEqual([
      { labelKey: "可执行文件", value: "C:\\bin\\claude.exe" },
      { labelKey: "参数", value: "--acp --verbose" },
      { labelKey: "工作目录", value: "D:\\work" },
    ]);
  });

  it("falls back to the raw command when nothing was resolved", () => {
    const rows = describeBackendTarget(stdio, null).rows;
    expect(rows[0]).toEqual({ labelKey: "可执行文件", value: "claude" });
  });

  it("reports empty arguments as no value instead of an empty string", () => {
    const rows = describeBackendTarget({ ...stdio, args: [] }, "C:\\x.exe").rows;
    expect(rows[1]).toEqual({ labelKey: "参数", value: null });
  });

  it("keeps argument values verbatim", () => {
    const args = ["--config", "C:\\a b\\c.json", "--flag=1"];
    const rows = describeBackendTarget({ ...stdio, args }, "C:\\x.exe").rows;
    expect(rows[1].value).toBe("--config C:\\a b\\c.json --flag=1");
  });

  it("describes a WebSocket profile by its resolved URL", () => {
    const rows = describeBackendTarget(
      { kind: "webSocket", url: "wss://agent.example.com/acp", tokenRef: "ws-token" },
      "wss://agent.example.com/acp?mode=fast",
    ).rows;
    expect(rows).toEqual([
      { labelKey: "地址", value: "wss://agent.example.com/acp?mode=fast" },
    ]);
  });

  it("redacts userinfo and the query when the URL was not resolved", () => {
    const rows = describeBackendTarget({
      kind: "webSocket",
      url: "wss://user:pass@agent.example.com/acp?token=topsecret",
      tokenRef: null,
    }).rows;
    expect(rows[0].value).toBe("wss://agent.example.com/acp");
    expect(rows[0].value).not.toContain("topsecret");
    expect(rows[0].value).not.toContain("pass");
  });

  it("describes an SSH profile by target, remote command and workspace", () => {
    const rows = describeBackendTarget({
      kind: "ssh",
      host: "dev.example.com",
      user: "zoder",
      port: 2222,
      identityFile: "C:\\keys\\id_ed25519",
      remoteCommand: "goose acp",
      remoteWorkspace: "/srv/project",
      connectTimeoutMs: 5000,
    }).rows;
    expect(rows).toEqual([
      { labelKey: "远程目标", value: "zoder@dev.example.com:2222" },
      { labelKey: "远程命令", value: "goose acp" },
      { labelKey: "远程工作区", value: "/srv/project" },
    ]);
  });

  it("has nothing to describe for the bundled backend", () => {
    expect(describeBackendTarget({ kind: "bundled" }).rows).toEqual([]);
  });

  it("only uses labels that are translated", () => {
    const transports: BackendTransport[] = [
      stdio,
      { kind: "webSocket", url: "wss://agent.example.com/acp", tokenRef: null },
      {
        kind: "ssh",
        host: "dev.example.com",
        user: "zoder",
        port: 22,
        identityFile: null,
        remoteCommand: "goose acp",
        remoteWorkspace: "/srv/project",
        connectTimeoutMs: 5000,
      },
    ];
    for (const transport of transports) {
      for (const row of describeBackendTarget(transport).rows) {
        expect(hasEnglishTranslation(row.labelKey), row.labelKey).toBe(true);
      }
    }
  });
});

describe("shortFingerprint", () => {
  it("keeps the first 12 characters of the hash", () => {
    expect(shortFingerprint("0123456789abcdef0123")).toBe("0123456789ab");
  });

  it("returns a short hash unchanged", () => {
    expect(shortFingerprint("abc")).toBe("abc");
  });
});
