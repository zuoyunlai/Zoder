import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(() => true),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
  isTauri: isTauriMock,
}));

import { TaskLedger } from "./TaskLedger";

const ledger = JSON.stringify({
  version: 1,
  plan: "demo-plan",
  tasks: [
    {
      id: "1",
      title: "Add the trust registry",
      status: "done",
      base: "abc1234",
      head: "def5678",
      review: "clean",
    },
    {
      id: "2",
      title: "Render the trust prompt",
      status: "in_progress",
      review: "pending",
    },
    {
      id: "3",
      title: "Update the docs",
      status: "blocked",
    },
  ],
});

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
  isTauriMock.mockReset();
  isTauriMock.mockReturnValue(true);
});

describe("TaskLedger", () => {
  it("renders tasks from the ledger", async () => {
    invokeMock.mockResolvedValue(ledger);

    render(<TaskLedger workspace="G:\\work" revision={1} />);

    expect(await screen.findByLabelText("任务账本")).toBeInTheDocument();
    expect(screen.getByText("Add the trust registry")).toBeInTheDocument();
    expect(screen.getByText("已完成")).toBeInTheDocument();
    expect(screen.getByText("执行中")).toBeInTheDocument();
    expect(screen.getByText("阻塞")).toBeInTheDocument();
    expect(screen.getByText(/通过/)).toBeInTheDocument();
  });

  it("renders nothing when the ledger file is missing", async () => {
    invokeMock.mockRejectedValue(new Error("No such file or directory"));

    const { container } = render(
      <TaskLedger workspace="G:\\work" revision={1} />,
    );

    await waitFor(() => expect(invokeMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when the ledger path does not exist", async () => {
    invokeMock.mockRejectedValue("系统找不到指定的路径。 (os error 3)");

    const { container } = render(
      <TaskLedger workspace="G:\\work" revision={1} />,
    );

    await waitFor(() => expect(invokeMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("does not read the ledger outside the desktop runtime", async () => {
    isTauriMock.mockReturnValue(false);

    const { container } = render(
      <TaskLedger workspace="G:\\work" revision={1} />,
    );

    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("shows a parse error for a malformed ledger", async () => {
    invokeMock.mockResolvedValue("{");

    render(<TaskLedger workspace="G:\\work" revision={1} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "账本格式无法解析",
    );
  });

  it("loads and shows a task brief", async () => {
    invokeMock.mockImplementation(
      (command: string, args: { relative?: string }) => {
        if (
          command === "read_workspace_file" &&
          args.relative === ".zoder/sdd/ledger.json"
        ) {
          return Promise.resolve(
            JSON.stringify({
              version: 1,
              tasks: [
                {
                  id: "1",
                  title: "Task one",
                  status: "in_progress",
                  brief: ".zoder/sdd/tasks/1.brief.md",
                },
              ],
            }),
          );
        }
        if (command === "read_workspace_file") {
          return Promise.resolve("Goal: do the thing");
        }
        return Promise.reject(new Error("unexpected"));
      },
    );

    render(<TaskLedger workspace="G:\\work" revision={1} />);
    fireEvent.click(await screen.findByRole("button", { name: "查看简报" }));

    expect(await screen.findByText("Goal: do the thing")).toBeInTheDocument();
  });

  it("generates a review package for a task with a range", async () => {
    invokeMock.mockImplementation(
      (command: string, args: Record<string, string>) => {
        if (
          command === "read_workspace_file" &&
          args.relative === ".zoder/sdd/ledger.json"
        ) {
          return Promise.resolve(
            JSON.stringify({
              version: 1,
              tasks: [
                {
                  id: "1",
                  title: "Task one",
                  status: "done",
                  base: "abc1234",
                  head: "def5678",
                },
              ],
            }),
          );
        }
        if (command === "write_review_package") {
          return Promise.resolve({
            path: ".zoder/sdd/reviews/1.review.md",
            bytes: 120,
            truncated: true,
          });
        }
        return Promise.reject(new Error("unexpected"));
      },
    );

    render(<TaskLedger workspace={"G:\\work"} revision={1} />);
    fireEvent.click(await screen.findByRole("button", { name: "生成审查包" }));

    expect(
      await screen.findByText(".zoder/sdd/reviews/1.review.md"),
    ).toBeInTheDocument();
    expect(screen.getByText(/已截断/)).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("write_review_package", {
      workspace: "G:\\work",
      taskId: "1",
      base: "abc1234",
      head: "def5678",
    });
  });

  it("shows an error and its cause when generating a review package fails", async () => {
    invokeMock.mockImplementation((command: string) => {
      if (command === "read_workspace_file") {
        return Promise.resolve(
          JSON.stringify({
            version: 1,
            tasks: [
              {
                id: "1",
                title: "Task one",
                status: "done",
                base: "abc1234",
                head: "def5678",
              },
            ],
          }),
        );
      }
      if (command === "write_review_package") {
        return Promise.reject(new Error("不是 git 仓库"));
      }
      return Promise.resolve(undefined);
    });

    render(<TaskLedger workspace="G:\\work" revision={1} />);
    fireEvent.click(await screen.findByRole("button", { name: "生成审查包" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("不是 git 仓库");
  });
});
