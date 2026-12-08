import { describe, expect, it } from "vitest";
import { ledgerTotals, parseLedger } from "./ledger";

const valid = JSON.stringify({
  version: 1,
  plan: "2026-12-08-workspace-trust",
  updatedAt: "2026-12-08T12:00:00.000Z",
  tasks: [
    {
      id: "1",
      title: "Add the trust registry",
      status: "done",
      base: "abc1234",
      head: "def5678",
      review: "clean",
      notes: "merged",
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

describe("parseLedger", () => {
  it("parses a valid ledger", () => {
    const ledger = parseLedger(valid);

    expect(ledger?.plan).toBe("2026-12-08-workspace-trust");
    expect(ledger?.tasks).toHaveLength(3);
    expect(ledger?.tasks[0]).toMatchObject({
      id: "1",
      status: "done",
      base: "abc1234",
      head: "def5678",
      review: "clean",
    });
  });

  it("rejects invalid JSON", () => {
    expect(parseLedger("{")).toBeNull();
  });

  it("rejects a ledger without a task list", () => {
    expect(parseLedger(JSON.stringify({ version: 1 }))).toBeNull();
  });

  it("rejects an unknown task status", () => {
    expect(
      parseLedger(
        JSON.stringify({
          version: 1,
          tasks: [{ id: "1", title: "x", status: "running" }],
        }),
      ),
    ).toBeNull();
  });

  it("rejects a task without a title", () => {
    expect(
      parseLedger(
        JSON.stringify({
          version: 1,
          tasks: [{ id: "1", status: "pending" }],
        }),
      ),
    ).toBeNull();
  });

  it("keeps an optional task brief path", () => {
    const ledger = parseLedger(
      JSON.stringify({
        version: 1,
        tasks: [
          {
            id: "1",
            title: "x",
            status: "pending",
            brief: ".zoder/sdd/tasks/1.brief.md",
          },
        ],
      }),
    );

    expect(ledger?.tasks[0].brief).toBe(".zoder/sdd/tasks/1.brief.md");
  });

  it("parses a task without a brief", () => {
    expect(parseLedger(valid)?.tasks[1].brief).toBeUndefined();
  });
});

describe("ledgerTotals", () => {
  it("counts tasks by status", () => {
    const totals = ledgerTotals(parseLedger(valid)!.tasks);

    expect(totals).toEqual({
      total: 3,
      done: 1,
      inProgress: 1,
      blocked: 1,
      pending: 0,
    });
  });
});
