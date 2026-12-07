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
