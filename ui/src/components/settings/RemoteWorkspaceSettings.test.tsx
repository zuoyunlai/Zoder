import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { RemoteWorkspaceSettings } from "./RemoteWorkspaceSettings";

describe("RemoteWorkspaceSettings", () => {
  afterEach(cleanup);

  it("renders_settings_section", () => {
    render(<RemoteWorkspaceSettings />);
    expect(
      document.querySelector(".remote-workspace-settings, .space-y-4"),
    ).toBeTruthy();
  });

  it("shows_title_and_description", () => {
    render(<RemoteWorkspaceSettings />);
    expect(screen.getByText("远程工作区")).toBeInTheDocument();
    expect(
      screen.getByText("配置到远程后端的 SSH 连接"),
    ).toBeInTheDocument();
  });
});
