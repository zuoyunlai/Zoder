import { afterEach, describe, expect, it } from "vitest";
import { setLanguage, translate } from "./i18n";
import { localizeBackendMessage } from "./backendMessages";

const tZh = (text: string, params?: Record<string, string | number>) =>
  translate(text, params, "zh");
const tEn = (text: string, params?: Record<string, string | number>) =>
  translate(text, params, "en");

describe("localizeBackendMessage", () => {
  afterEach(() => {
    setLanguage("zh");
  });

  it("keeps Chinese messages in Chinese", () => {
    expect(localizeBackendMessage("后端名称不能为空", tZh)).toBe("后端名称不能为空");
    expect(
      localizeBackendMessage("不存在的后端配置 id：prod", tZh),
    ).toBe("不存在的后端配置 id：prod");
  });

  it("localizes backend profile validation messages", () => {
    const cases: Array<[string, string]> = [
      [
        "后端 id 只能使用小写字母、数字、点、下划线和连字符，以字母或数字开头，不超过 64 个字符",
        "A backend id may only contain lower-case letters, digits, dots, underscores and hyphens, start with a letter or digit, and use at most 64 characters",
      ],
      [
        "「bundled」是 goose（内置）的保留 id，不能用作自定义后端",
        "“bundled” is reserved for goose (built-in) and cannot be used for a custom backend",
      ],
      [
        "后端名称不能超过 80 个字符",
        "Backend name must be at most 80 characters",
      ],
      [
        'stdio 后端的第 2 个参数包含控制字符',
        "The stdio argument #2 contains control characters",
      ],
      [
        '环境变量名 "A=B" 不合法：不能为空，也不能包含 = 或 NUL',
        'Invalid environment variable name "A=B": it must not be empty or contain = or NUL',
      ],
      [
        "WebSocket 后端只支持 ws:// 或 wss://，当前是 http://",
        "WebSocket backends only support ws:// or wss://; the URL uses http://",
      ],
      [
        "token 引用不是合法的凭据名：只允许字母、数字和 . _ - :，长度 1–64；这里只能填引用名，不能填 token 明文",
        "The token reference is not a valid credential name: use only letters, digits and . _ - :, length 1–64; enter only the reference name, never the token itself",
      ],
      [
        "明文 ws:// 只允许本机回环地址；远程后端请使用 wss://",
        "Plain ws:// is only allowed for loopback addresses; use wss:// for remote backends",
      ],
      [
        "SSH 后端的用户名不能以 - 开头",
        "The SSH backend field (Username) must not start with -",
      ],
      [
        "SSH 后端的私钥路径不存在，或不是普通文件",
        "The SSH identity file does not exist or is not a regular file",
      ],
      [
        "SSH 后端的远程工作目录必须是 POSIX 绝对路径",
        "The SSH remote workspace must be an absolute POSIX path",
      ],
      ["「bundled」是 goose（内置），不能删除", "“bundled” is goose (built-in) and cannot be deleted"],
      ["不存在的后端配置 id：prod", "No backend profile with id “prod” exists"],
      ["后端配置超过 64 KiB 上限", "The backend configuration exceeds the 64 KiB limit"],
    ];
    for (const [source, expected] of cases) {
      const localized = localizeBackendMessage(source, tEn);
      expect(localized, source).toBe(expected);
      expect(/\p{Script=Han}/u.test(localized), localized).toBe(false);
    }
  });

  it("localizes terminal and operation errors", () => {
    const cases: Array<[string, string]> = [
      ["未选择工作区", "No workspace"],
      ["无法定位工作区：没有那个文件", "Could not resolve the workspace: 没有那个文件"],
      ["SSH 远程工作目录必须是 POSIX 绝对路径", "The SSH remote workspace must be an absolute POSIX path"],
      ["SSH 远程工作目录包含控制字符", "The SSH remote workspace contains control characters"],
      ["SSH 后端配置缺少传输信息", "The SSH backend profile is missing transport details"],
      ["terminal_start_ssh 仅支持 SSH 后端配置", "terminal_start_ssh only supports SSH backend profiles"],
      ["后端配置已变更，请重新确认信任", "The backend profile changed; confirm trust again"],
      ["终端数量已达上限", "The terminal limit has been reached"],
      ["终端未启动", "The terminal is not running"],
      ["SSH 终端不支持直接输入", "SSH terminals do not support direct input"],
      ["无法创建终端输出管道", "Could not create the terminal output pipe"],
      ["无法创建终端会话（HRESULT -2147024809）", "Could not create the terminal session (HRESULT -2147024809)"],
      ["无法启动终端进程（错误 2）", "Could not start the terminal process (error 2)"],
      ["无法调整终端尺寸（HRESULT -1）", "Could not resize the terminal (HRESULT -1)"],
      [
        "未找到 OpenSSH 客户端：PATH 中没有 ssh.exe，请安装 Windows OpenSSH 客户端后重试",
        "OpenSSH client not found: no ssh.exe on PATH. Install the Windows OpenSSH client and retry.",
      ],
      ["外部后端启动失败：boom", "The external backend failed to start: boom"],
    ];
    for (const [source, expected] of cases) {
      expect(localizeBackendMessage(source, tEn), source).toBe(expected);
    }
  });

  it("localizes joined validation messages and keeps commas inside one sentence", () => {
    expect(
      localizeBackendMessage(
        "后端名称不能为空；SSH 后端的用户名不能为空",
        tEn,
      ),
    ).toBe("Backend name is required; The SSH username is required");
    expect(
      localizeBackendMessage(
        "明文 ws:// 只允许本机回环地址；远程后端请使用 wss://；后端名称不能为空",
        tEn,
      ),
    ).toBe(
      "Plain ws:// is only allowed for loopback addresses; use wss:// for remote backends; Backend name is required",
    );
  });

  it("leaves unknown process output untouched", () => {
    expect(localizeBackendMessage("ssh: connect to host x port 22: No route to host", tEn)).toBe(
      "ssh: connect to host x port 22: No route to host",
    );
  });
});
