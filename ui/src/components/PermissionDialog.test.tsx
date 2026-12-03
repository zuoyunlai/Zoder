import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PermissionDialog } from "./PermissionDialog";

const permission = {
  title: "shell · rm -rf temp",
  options: [
    { optionId: "allow_once", name: "允许一次", kind: "allow_once" as const },
    { optionId: "reject_once", name: "拒绝", kind: "reject_once" as const },
  ],
};

describe("PermissionDialog", () => {
  afterEach(cleanup);

  it("returns the selected option", () => {
    const onAllow = vi.fn();
    render(
      <PermissionDialog
        permission={permission}
        onAllow={onAllow}
        onReject={() => {}}
      />,
    );

    expect(screen.getByText("shell · rm -rf temp")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "允许一次" }));
    expect(onAllow).toHaveBeenCalledWith("allow_once");
  });

  it("rejects on Escape", () => {
    const onReject = vi.fn();
    render(
      <PermissionDialog
        permission={permission}
        onAllow={() => {}}
        onReject={onReject}
      />,
    );

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onReject).toHaveBeenCalled();
  });
});
