import { describe, expect, it } from "vitest";
import { hasEnglishTranslation } from "./i18n";
import {
  backendLabel,
  backendProfileKey,
  describeBackendTarget,
  hasManagedProviderConfig,
  isAcpBackendProfile,
  isBuiltinBackend,
  isTrustedBackend,
  shortFingerprint,
  type BackendProfile,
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

describe("backendProfileKey", () => {
  const stdioTransport: Extract<BackendTransport, { kind: "stdio" }> = {
    kind: "stdio",
    command: "claude",
    args: ["--acp", "--verbose"],
    cwd: "D:\\work",
    envNames: ["ANTHROPIC_API_KEY"],
  };
  const profile: BackendProfile = {
    id: "claude-code",
    name: "Claude Code",
    trustedHash: null,
    transport: stdioTransport,
  };

  it("is stable across field insertion order", () => {
    const reordered: BackendProfile = {
      transport: {
        envNames: ["ANTHROPIC_API_KEY"],
        cwd: "D:\\work",
        args: ["--acp", "--verbose"],
        command: "claude",
        kind: "stdio",
      },
      trustedHash: null,
      name: "Claude Code",
      id: "claude-code",
    };

    expect(backendProfileKey(reordered)).toBe(backendProfileKey(profile));
    expect(backendProfileKey(profile)).toBe(
      backendProfileKey({
        ...profile,
        transport: { ...stdioTransport, cwd: "D:\\work" },
      }),
    );
  });

  it("changes whenever any part of the profile changes", () => {
    const base = backendProfileKey(profile);
    const variants: BackendProfile[] = [
      { ...profile, id: "other" },
      { ...profile, name: "Other" },
      { ...profile, trustedHash: "abc" },
      { ...profile, transport: { ...stdioTransport, command: "claude2" } },
      { ...profile, transport: { ...stdioTransport, args: ["--acp"] } },
      { ...profile, transport: { ...stdioTransport, args: ["--verbose", "--acp"] } },
      { ...profile, transport: { ...stdioTransport, cwd: "D:\\other" } },
      { ...profile, transport: { ...stdioTransport, envNames: [] } },
    ];

    for (const variant of variants) {
      expect(backendProfileKey(variant)).not.toBe(base);
    }
  });

  it("keeps terminal-hosted profiles out of structured ACP pickers", () => {
    expect(
      isAcpBackendProfile({ id: "bundled", name: "goose", transport: { kind: "bundled" } }),
    ).toBe(true);
    expect(isAcpBackendProfile({ id: "claude", name: "Claude", transport: stdio })).toBe(true);
    expect(
      isAcpBackendProfile({
        id: "cli",
        name: "CLI",
        transport: {
          kind: "terminal",
          command: "node",
          args: ["agent.mjs"],
          cwd: "",
          envNames: [],
        },
      }),
    ).toBe(false);
  });

  it("keyed on the URL for a WebSocket profile", () => {
    const ws = (url: string): BackendProfile => ({
      id: "remote",
      name: "Remote",
      transport: { kind: "webSocket", url, tokenRef: null },
    });

    expect(backendProfileKey(ws("wss://a.example.com/acp"))).not.toBe(
      backendProfileKey(ws("wss://b.example.com/acp")),
    );
    expect(backendProfileKey(ws("wss://a.example.com/acp"))).toBe(
      backendProfileKey({
        transport: { tokenRef: null, url: "wss://a.example.com/acp", kind: "webSocket" },
        name: "Remote",
        id: "remote",
      }),
    );
  });

  it("recognizes the bundled backend from its flag, not its id", () => {
    const bundled: BackendProfile = {
      id: "bundled",
      name: "goose",
      transport: { kind: "bundled" },
      builtin: true,
      trusted: true,
    };
    expect(isBuiltinBackend(bundled)).toBe(true);
    expect(isBuiltinBackend({ id: "claude", name: "Claude", transport: stdio })).toBe(false);
    // A user profile that happens to be named like the bundled id is not builtin.
    expect(isBuiltinBackend({ id: "bundled", name: "Mine", transport: stdio })).toBe(false);
  });

  it("trusts the built-in backend and profiles whose list entry says trusted", () => {
    expect(
      isTrustedBackend({
        id: "bundled",
        name: "goose",
        transport: { kind: "bundled" },
        builtin: true,
        trusted: true,
      }),
    ).toBe(true);
    expect(
      isTrustedBackend({
        id: "codex",
        name: "Codex",
        transport: stdio,
        trustedHash: "abc",
        trusted: true,
      }),
    ).toBe(true);
    expect(
      isTrustedBackend({
        id: "pending",
        name: "Pending",
        transport: stdio,
        trustedHash: null,
        trusted: false,
      }),
    ).toBe(false);
    // Profiles held locally (no list flags) fall back to the stored hash.
    expect(
      isTrustedBackend({ id: "local", name: "Local", transport: stdio, trustedHash: "h" }),
    ).toBe(true);
    expect(isTrustedBackend({ id: "local", name: "Local", transport: stdio })).toBe(false);
  });

  it("localizes the built-in label and keeps user-provided names verbatim", () => {
    const t = (source: string) => `[${source}]`;
    expect(
      backendLabel(
        { id: "bundled", name: "goose", transport: { kind: "bundled" }, builtin: true },
        t,
      ),
    ).toBe("[goose（内置）]");
    expect(
      backendLabel({ id: "claude", name: "Claude", transport: stdio }, t),
    ).toBe("Claude");
  });

  it("treats provider config as a backend flag rather than a bundled identity", () => {
    expect(
      hasManagedProviderConfig({
        id: "bundled",
        name: "goose",
        transport: { kind: "bundled" },
        builtin: true,
        providerConfig: true,
      }),
    ).toBe(true);
    expect(
      hasManagedProviderConfig({
        id: "claude",
        name: "Claude",
        transport: stdio,
        providerConfig: false,
      }),
    ).toBe(false);
    // A user profile without the flag does not inherit provider config by id.
    expect(
      hasManagedProviderConfig({ id: "bundled", name: "Mine", transport: stdio }),
    ).toBe(false);
  });
});
