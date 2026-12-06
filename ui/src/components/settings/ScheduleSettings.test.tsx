import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const { storeState } = vi.hoisted(() => ({
  storeState: {
    listSchedules: vi.fn(),
    createSchedule: vi.fn(),
    updateSchedule: vi.fn(),
    deleteSchedule: vi.fn(),
    pauseSchedule: vi.fn(),
    unpauseSchedule: vi.fn(),
    runScheduleNow: vi.fn(),
    listScheduleSessions: vi.fn(),
  },
}));

vi.mock("../../state/store", () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) =>
    selector(storeState),
}));

import { ScheduleSettings } from "./ScheduleSettings";

const job = {
  id: "每日代码巡检",
  source: "每日代码巡检.yaml",
  cron: "0 9 * * *",
  lastRun: null,
  currentlyRunning: false,
  paused: false,
};

describe("ScheduleSettings", () => {
  beforeEach(() => {
    for (const fn of Object.values(storeState)) {
      fn.mockReset();
    }
    storeState.listSchedules.mockResolvedValue([job]);
    storeState.createSchedule.mockResolvedValue(undefined);
    storeState.updateSchedule.mockResolvedValue(undefined);
    storeState.deleteSchedule.mockResolvedValue(undefined);
    storeState.pauseSchedule.mockResolvedValue(undefined);
    storeState.unpauseSchedule.mockResolvedValue(undefined);
    storeState.runScheduleNow.mockResolvedValue({ status: "completed" });
    storeState.listScheduleSessions.mockResolvedValue([]);
  });

  afterEach(cleanup);

  it("lists scheduled jobs with their cron and status", async () => {
    render(<ScheduleSettings />);

    expect(await screen.findByText("每日代码巡检")).toBeInTheDocument();
    expect(screen.getByText("0 9 * * *")).toBeInTheDocument();
    expect(screen.getByText("每天 09:00")).toBeInTheDocument();
    expect(screen.getByText(/上次运行：从未运行/)).toBeInTheDocument();
  });

  it("filters scheduled jobs by name", async () => {
    storeState.listSchedules.mockResolvedValue([
      job,
      { ...job, id: "夜间构建", cron: "0 22 * * *" },
    ]);
    render(<ScheduleSettings />);
    await screen.findByText("每日代码巡检");
    expect(screen.getByText("2 个任务")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("搜索定时任务"), {
      target: { value: "夜间" },
    });

    expect(screen.getByText("夜间构建")).toBeInTheDocument();
    expect(screen.queryByText("每日代码巡检")).not.toBeInTheDocument();
    expect(screen.getByText("1 个任务")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("搜索定时任务"), {
      target: { value: "不存在" },
    });
    expect(screen.getByText("没有匹配的定时任务")).toBeInTheDocument();
  });

  it("creates a job from its name, prompt, and cron", async () => {
    render(<ScheduleSettings />);
    await screen.findByText("每日代码巡检");

    fireEvent.change(screen.getByLabelText("任务名称"), {
      target: { value: "夜间构建" },
    });
    fireEvent.change(screen.getByLabelText("任务提示词"), {
      target: { value: "检查构建失败并总结原因" },
    });
    fireEvent.change(screen.getByLabelText("执行频率"), {
      target: { value: "0 22 * * *" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建定时任务" }));

    await waitFor(() =>
      expect(storeState.createSchedule).toHaveBeenCalledWith({
        id: "夜间构建",
        prompt: "检查构建失败并总结原因",
        cron: "0 22 * * *",
      }),
    );
    expect(await screen.findByText("已创建定时任务“夜间构建”")).toBeInTheDocument();
  });

  it("rejects invalid names before calling the backend", async () => {
    render(<ScheduleSettings />);
    await screen.findByText("每日代码巡检");

    fireEvent.change(screen.getByLabelText("任务名称"), {
      target: { value: "a/b" },
    });
    fireEvent.change(screen.getByLabelText("任务提示词"), {
      target: { value: "检查构建" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建定时任务" }));

    expect(await screen.findByText(/不能包含/)).toBeInTheDocument();
    expect(storeState.createSchedule).not.toHaveBeenCalled();
  });

  it("updates a job's cron expression", async () => {
    render(<ScheduleSettings />);
    await screen.findByText("每日代码巡检");

    fireEvent.click(
      screen.getByRole("button", { name: "修改频率 每日代码巡检" }),
    );
    fireEvent.change(screen.getByLabelText("新的 CRON 表达式"), {
      target: { value: "0 22 * * *" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "保存频率 每日代码巡检" }),
    );

    await waitFor(() =>
      expect(storeState.updateSchedule).toHaveBeenCalledWith(
        "每日代码巡检",
        "0 22 * * *",
      ),
    );
    expect(
      await screen.findByText("已更新定时任务“每日代码巡检”的执行频率"),
    ).toBeInTheDocument();
  });

  it("pauses and resumes a job", async () => {
    storeState.listSchedules.mockResolvedValue([{ ...job, paused: true }]);
    render(<ScheduleSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "恢复 每日代码巡检" }),
    );

    await waitFor(() =>
      expect(storeState.unpauseSchedule).toHaveBeenCalledWith("每日代码巡检"),
    );
  });

  it("runs a job immediately", async () => {
    render(<ScheduleSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "立即运行 每日代码巡检" }),
    );

    await waitFor(() =>
      expect(storeState.runScheduleNow).toHaveBeenCalledWith("每日代码巡检"),
    );
    expect(await screen.findByText("“每日代码巡检”已运行完成")).toBeInTheDocument();
  });

  it("lists recent runs and opens one", async () => {
    const onOpenSession = vi.fn();
    storeState.listScheduleSessions.mockResolvedValue([
      {
        sessionId: "run-1",
        cwd: "C:\\work",
        title: "定时运行 1",
        updatedAt: "2026-12-05T01:00:00Z",
      },
    ]);
    render(<ScheduleSettings onOpenSession={onOpenSession} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "运行记录 每日代码巡检" }),
    );

    expect(await screen.findByText("定时运行 1")).toBeInTheDocument();
    expect(storeState.listScheduleSessions).toHaveBeenCalledWith(
      "每日代码巡检",
      5,
    );

    fireEvent.click(screen.getByText("定时运行 1"));
    expect(onOpenSession).toHaveBeenCalledWith("run-1");
  });

  it("deletes a job after confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<ScheduleSettings />);

    fireEvent.click(
      await screen.findByRole("button", { name: "删除 每日代码巡检" }),
    );

    await waitFor(() =>
      expect(storeState.deleteSchedule).toHaveBeenCalledWith("每日代码巡检"),
    );
    confirm.mockRestore();
  });
});
