import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ConnectionBanner, resolveSshErrorMessage } from "./ConnectionBanner";
import type { SshErrorType } from "./ConnectionBanner";
import { setLanguage, translate } from "../i18n";

describe("ConnectionBanner", () => {
  afterEach(cleanup);

  it("shows a reconnect action on error", () => {
    const onReconnect = vi.fn();
    render(
      <ConnectionBanner
        status="error"
        error="连接已断开，请重连"
        onReconnect={onReconnect}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("连接已断开");
    fireEvent.click(screen.getByRole("button", { name: "重连" }));
    expect(onReconnect).toHaveBeenCalled();
  });

  it("shows a non-connection error without the reconnect action", () => {
    render(
      <ConnectionBanner
        status="ready"
        error="切换 provider 失败"
        onReconnect={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("切换 provider 失败");
    expect(
      screen.queryByRole("button", { name: "重连" }),
    ).not.toBeInTheDocument();
  });

  it("copies the error message", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <ConnectionBanner
        status="ready"
        error="切换 provider 失败"
        onReconnect={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "复制" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("切换 provider 失败"),
    );
    expect(
      await screen.findByRole("button", { name: "已复制" }),
    ).toBeInTheDocument();
  });

  it("shows a connecting hint", () => {
    render(
      <ConnectionBanner status="connecting" error={null} onReconnect={() => {}} />,
    );

    expect(screen.getByText("正在连接…")).toBeInTheDocument();
  });

  it("renders nothing when ready", () => {
    render(
      <ConnectionBanner status="ready" error={null} onReconnect={() => {}} />,
    );

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("正在连接…")).not.toBeInTheDocument();
  });

  // ---- T011: SSH error type tests -----------------------------------------

  it("renders auth_failed error with localized message", () => {
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="auth_failed"
        onReconnect={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("认证失败");
  });

  it("renders timeout error with localized message", () => {
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="timeout"
        onReconnect={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("连接超时");
  });

  it("renders unreachable error with localized message", () => {
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="unreachable"
        onReconnect={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("主机不可达");
  });

  it("renders unknown error with errorDetails when available", () => {
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="unknown"
        errorDetails="Some unexpected SSH error"
        onReconnect={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Some unexpected SSH error",
    );
  });

  it("falls back to generic error when errorType is unknown without details", () => {
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="unknown"
        onReconnect={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("未知错误");
  });

  // ---- T019c: the three tags T019a added must not read as "unknown" ---------

  it("renders missing_ssh as a local-OpenSSH problem, not a failed dial", () => {
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="missing_ssh"
        onReconnect={() => {}}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("本机没有 OpenSSH");
    // FR-008's bar is "the user knows what to do next"; a sentence that only
    // announces failure leaves them re-clicking 重连 against a missing binary.
    expect(alert).toHaveTextContent("可选功能");
    expect(alert).not.toHaveTextContent("远程主机");
  });

  it("renders host_key_unknown without claiming the key was accepted", () => {
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="host_key_unknown"
        onReconnect={() => {}}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("密钥未被信任");
    // T012: the client does no host-key comparison and never writes known_hosts,
    // so copy implying Zoder recorded or trusted it would be a false promise.
    expect(alert).not.toHaveTextContent("已自动");
    expect(alert).not.toHaveTextContent("已信任");
  });

  it("renders remote_command_missing as a remote-host problem", () => {
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="remote_command_missing"
        onReconnect={() => {}}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("远程主机上找不到要启动的命令");
    // The pair with `missing_ssh`: if both say "command not found", the user
    // installs OpenSSH locally and the failure repeats.
    expect(alert).toHaveTextContent("本机是否装有 OpenSSH 无关");
  });

  it("tells the two missing-executable tags apart in distinct copy", () => {
    const copyFor = (errorType: SshErrorType) =>
      resolveSshErrorMessage(translate, errorType, null, null);

    expect(copyFor("missing_ssh")).not.toBe(copyFor("remote_command_missing"));
    expect(copyFor("host_key_unknown")).not.toBe(copyFor("auth_failed"));
  });

  it("names the private-key permission cause inside auth_failed", () => {
    // T019a folded `unprotected private key file` into auth_failed instead of
    // adding a tag, so the tag's one sentence has to reach both causes or the ACL
    // user regenerates a key that is rejected for the same reason.
    expect(
      resolveSshErrorMessage(translate, "auth_failed", null, null),
    ).toContain("权限");
  });

  it("picks copy from errorType alone and keeps details intact for copy-out", async () => {
    // `remote_fs.rs`'s describe_failure embeds a tag in its detail string
    // ("… [missing_ssh]"). The UI must not re-parse it: that would copy the
    // backend's classifier into the frontend (AGENTS 6). The banner shows the
    // `timeout` line and hands the untouched detail string to the clipboard.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="timeout"
        errorDetails="ssh: connect failed [missing_ssh]"
        onReconnect={() => {}}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("连接超时");
    expect(alert).not.toHaveTextContent("本机没有 OpenSSH");

    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("ssh: connect failed [missing_ssh]"),
    );
  });

  it("renders a self-contained unknown line when details are empty", () => {
    // T019b's A8: ssh.exe can exit 255 with zero stderr, so `error_details` is ""
    // and the fallback must not render as a label with nothing after it.
    for (const details of ["", "   ", null, undefined]) {
      cleanup();
      render(
        <ConnectionBanner
          status="error"
          error={null}
          errorType="unknown"
          errorDetails={details}
          onReconnect={() => {}}
        />,
      );
      // Exact-text match, not a substring: a fallback that renders as a label with
      // nothing after it ("未知错误：") would still contain the substring.
      expect(screen.getByText("发生了未知错误。")).toBeInTheDocument();
    }
  });

  it("copies the banner's own fallback when every detail line was redacted", async () => {
    // The render path falls back to a generic sentence when the details are
    // dropped whole; the copy path used to return silently, so the user clicked
    // and got neither a clipboard text nor a "已复制" hint. What is copied must
    // be what is shown.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <ConnectionBanner
        status="error"
        error={null}
        errorType="unknown"
        errorDetails="Identity file ~/.ssh/id_ed25519 not accessible"
        onReconnect={() => {}}
      />,
    );

    const shown = screen.getByText("发生了未知错误。");
    expect(shown.textContent).toBe("发生了未知错误。");

    fireEvent.click(screen.getByRole("button", { name: "复制" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(shown.textContent),
    );
    expect(writeText).toHaveBeenCalledWith("发生了未知错误。");
  });

  it("copies errorDetails when available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    render(
      <ConnectionBanner
        status="error"
        error="generic"
        errorType="auth_failed"
        errorDetails="Permission denied (publickey)"
        onReconnect={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "复制" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("Permission denied (publickey)"),
    );
  });

  // R4c: the remote surface has to parse its copy in English too. The EN entry
  // is load-bearing here: without it the button falls back to the Chinese label
  // and the lookup below fails, so the dictionary cannot silently lose the key.
  it("renders the English copy when the language is English", () => {
    setLanguage("en");
    try {
      render(
        <ConnectionBanner
          status="error"
          error="连接已断开"
          onReconnect={() => {}}
        />,
      );

      expect(
        screen.getByRole("button", { name: "Reconnect" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "重连" }),
      ).not.toBeInTheDocument();
    } finally {
      setLanguage("zh");
    }
  });
});
