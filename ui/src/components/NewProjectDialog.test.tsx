import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  
  screen,
  waitFor,
} from "@testing-library/react";
import { NewProjectDialog } from "./NewProjectDialog";

import { renderWithShortcuts as render } from "../test-utils";

describe("NewProjectDialog", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(cleanup);

  it("offers recently used folders", () => {
    localStorage.setItem(
      "zoder.recentProjects",
      JSON.stringify(["G:\\projects\\old"]),
    );
    render(
      <NewProjectDialog open onClose={() => {}} onSubmit={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "G:\\projects\\old" }));

    expect(screen.getByLabelText("工作区目录")).toHaveValue(
      "G:\\projects\\old",
    );
    expect(screen.getByLabelText("工作区名称")).toHaveValue("old");
  });

  it("remembers a folder after creating a workspace", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <NewProjectDialog open onClose={() => {}} onSubmit={onSubmit} />,
    );

    fireEvent.change(screen.getByLabelText("工作区目录"), {
      target: { value: "G:\\projects\\demo" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建工作区" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(JSON.parse(localStorage.getItem("zoder.recentProjects") ?? "{}").value).toEqual([
      "G:\\projects\\demo",
    ]);
  });

  it("derives the name from the folder and submits", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <NewProjectDialog open onClose={onClose} onSubmit={onSubmit} />,
    );

    fireEvent.change(screen.getByLabelText("工作区目录"), {
      target: { value: "G:\\projects\\demo" },
    });
    expect(screen.getByLabelText("工作区名称")).toHaveValue("demo");

    fireEvent.click(screen.getByRole("button", { name: "创建工作区" }));

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith("demo", "G:\\projects\\demo"),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("keeps a custom name", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <NewProjectDialog open onClose={() => {}} onSubmit={onSubmit} />,
    );

    fireEvent.change(screen.getByLabelText("工作区名称"), {
      target: { value: "自定义项目" },
    });
    fireEvent.change(screen.getByLabelText("工作区目录"), {
      target: { value: "G:\\projects\\demo" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建工作区" }));

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith("自定义项目", "G:\\projects\\demo"),
    );
  });

  it("submits from the name field with Enter", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <NewProjectDialog open onClose={() => {}} onSubmit={onSubmit} />,
    );

    fireEvent.change(screen.getByLabelText("工作区目录"), {
      target: { value: "G:\\projects\\demo" },
    });
    fireEvent.keyDown(screen.getByLabelText("工作区名称"), { key: "Enter" });

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith("demo", "G:\\projects\\demo"),
    );
  });

  it("restores focus to the opener when closed", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    const view = render(
      <NewProjectDialog open onClose={() => {}} onSubmit={vi.fn()} />,
    );
    expect(
      screen.getByRole("dialog").contains(document.activeElement),
    ).toBe(true);
    view.rerender(
      <NewProjectDialog open={false} onClose={() => {}} onSubmit={vi.fn()} />,
    );
    expect(trigger).toHaveFocus();
    trigger.remove();
  });

  it("closes on Escape and consumes the key", () => {
    const onClose = vi.fn();
    render(<NewProjectDialog open onClose={onClose} onSubmit={vi.fn()} />);

    expect(
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
    ).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("requires a directory", async () => {
    const onSubmit = vi.fn();
    render(
      <NewProjectDialog open onClose={() => {}} onSubmit={onSubmit} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "创建工作区" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("请输入工作区目录");
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
