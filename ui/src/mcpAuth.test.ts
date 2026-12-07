import { describe, expect, it } from "vitest";
import {
  connectionStatus,
  parseOAuthUrl,
  toolsForExtension,
} from "./mcpAuth";
import type { ToolListItem } from "./acp/connection";

const tools = [
  { name: "developer__shell", description: "", parameters: [], inputSchema: {} },
  { name: "github__search", description: "", parameters: [], inputSchema: {} },
] as ToolListItem[];

describe("parseOAuthUrl", () => {
  it("extracts the URL from goose OAuth status messages", () => {
    expect(
      parseOAuthUrl(
        "[OAuth: github] Browser did not open. Authorize at https://github.com/login/oauth/authorize?client_id=x and retry",
      ),
    ).toBe("https://github.com/login/oauth/authorize?client_id=x");
  });

  it("extracts the URL from a tool timeout error", () => {
    expect(
      parseOAuthUrl(
        "OAuth authorization for github timed out waiting for the local callback. Start the OAuth flow again and open this URL manually if the browser does not open: https://github.com/login/oauth/authorize?client_id=y",
      ),
    ).toBe("https://github.com/login/oauth/authorize?client_id=y");
  });

  it("ignores messages without the OAuth marker", () => {
    expect(parseOAuthUrl("https://example.com")).toBeNull();
    expect(parseOAuthUrl("[OAuth: github] waiting for the browser")).toBeNull();
  });

  it("ignores repository links that merely mention OAuth", () => {
    expect(
      parseOAuthUrl(
        "cp .env.example .env.local   # 填写数据库、OAuth、支付等密钥\\ngit clone https://github.com/zuoyunlai/Ztheme.git\\ncd Ztheme",
      ),
    ).toBeNull();
  });

  it("finds the OAuth URL when the message also links elsewhere", () => {
    expect(
      parseOAuthUrl(
        "See https://example.com/docs for setup. Then authorize at https://github.com/login/oauth/authorize?client_id=z",
      ),
    ).toBe("https://github.com/login/oauth/authorize?client_id=z");
  });

  it("stops the URL at an escaped newline", () => {
    expect(
      parseOAuthUrl(
        "[OAuth: github] Authorize at https://github.com/login/oauth/authorize?client_id=x\\ncd",
      ),
    ).toBe("https://github.com/login/oauth/authorize?client_id=x");
  });

  it("trusts the OAuth marker even when the URL has no oauth path", () => {
    expect(
      parseOAuthUrl("[OAuth: linear] Authorize at https://linear.app/settings"),
    ).toBe("https://linear.app/settings");
  });
});

describe("connectionStatus", () => {
  it("finds tools by extension prefix", () => {
    expect(toolsForExtension(tools, "github").map((tool) => tool.name)).toEqual([
      "github__search",
    ]);
    expect(connectionStatus(tools, "github")).toBe("connected");
  });

  it("reports a missing extension", () => {
    expect(connectionStatus(tools, "slack")).toBe("missing");
  });
});
