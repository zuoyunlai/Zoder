import { useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { AttentionItem } from "../state/attention";
import { ShortcutProvider } from "../shortcuts/ShortcutProvider";
import { AttentionCenter } from "./AttentionCenter";

function item(overrides: Partial<AttentionItem> = {}): AttentionItem {
  return {
    id: "a1",
    sessionId: "s1",
    kind: "done",
    title: "会话已完成",
    summary: "会话一",
    createdAt: 1,
    read: false,
    ...overrides,
  };
}

/**
 * AttentionCenter contributes a `dialog` entry through `useShortcutScope`, which
 * requires a provider; `commands={[]}` is enough because the entry carries its own
 * `onEscape` and `isEnabled`.
 */
function renderInbox(ui: ReactElement) {
  return render(<ShortcutProvider commands={[]}>{ui}</ShortcutProvider>);
}

describe("AttentionCenter", () => {
  afterEach(cleanup);

  it("announces the unread count on the bell", () => {
    renderInbox(
      <AttentionCenter
        items={[item({ id: "d1" })]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    expect(
      screen.getByRole("button", { name: "通知（1 条未读）" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 条未读")).toBeInTheDocument();
  });

  it("shows the unread badge and opens the inbox", () => {
    const items = [
      item({
        id: "p1",
        kind: "permission",
        title: "写文件",
        summary: "会话二",
      }),
      item({ id: "d1", title: "会话已完成", summary: "会话一", read: true }),
    ];
    renderInbox(
      <AttentionCenter
        items={items}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    expect(screen.getByRole("button", { name: /通知/ })).toBeInTheDocument();
    expect(screen.getByText("1")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    expect(screen.getByText("写文件")).toBeInTheDocument();
    expect(screen.getByText("会话已完成")).toBeInTheDocument();
  });

  it("groups items by session and shows relative time", () => {
    const now = Date.now();
    renderInbox(
      <AttentionCenter
        items={[
          item({
            id: "a1",
            sessionId: "s1",
            summary: "会话一",
            title: "A",
            createdAt: now,
          }),
          item({
            id: "b1",
            sessionId: "s2",
            summary: "会话二",
            title: "B",
            createdAt: now - 3_600_000,
          }),
        ]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    expect(screen.getByText("会话一")).toBeInTheDocument();
    expect(screen.getByText("会话二")).toBeInTheDocument();
    expect(screen.getByText(/刚刚/)).toBeInTheDocument();
    expect(screen.getByText(/1 小时前/)).toBeInTheDocument();
  });

  it("focuses the first item and supports arrow-key navigation", () => {
    renderInbox(
      <AttentionCenter
        items={[
          item({ id: "a", title: "A", createdAt: 2 }),
          item({ id: "b", title: "B", createdAt: 1 }),
        ]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    const bell = screen.getByRole("button", { name: /通知/ });
    fireEvent.click(bell);

    const first = screen.getByText("A").closest("button") as HTMLElement;
    const second = screen.getByText("B").closest("button") as HTMLElement;
    expect(first).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowDown" });
    expect(second).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowUp" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "End" });
    expect(second).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Home" });
    expect(first).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(bell).toHaveFocus();
  });

  it("does not steal focus when closing on an outside click", () => {
    renderInbox(
      <>
        <button type="button" data-testid="outside">
          outside
        </button>
        <AttentionCenter
          items={[item({ id: "d1" })]}
          onActivate={() => {}}
          onMarkAllRead={() => {}}
          onDismiss={() => {}}
        />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    const outside = screen.getByTestId("outside");
    outside.focus();
    fireEvent.mouseDown(outside);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(outside).toHaveFocus();
  });

  it("refreshes relative times while the inbox is open", () => {
    vi.useFakeTimers();
    const now = Date.now();
    renderInbox(
      <AttentionCenter
        items={[item({ id: "d1", createdAt: now })]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    expect(screen.getByText(/刚刚/)).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(screen.getByText(/1 分钟前/)).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("separates groups and titles for colliding session ids on different backends", () => {
    renderInbox(
      <AttentionCenter
        items={[
          item({
            id: "a",
            sessionId: "shared",
            backendId: "alpha",
            summary: "Alpha summary",
            title: "A",
            createdAt: 2,
          }),
          item({
            id: "b",
            sessionId: "shared",
            backendId: "beta",
            summary: "Beta summary",
            title: "B",
            createdAt: 1,
          }),
        ]}
        sessions={[
          {
            sessionId: "shared",
            cwd: "C:\\work",
            title: "Alpha active",
          } as never,
        ]}
        activeBackendId="alpha"
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    expect(screen.getAllByRole("group")).toHaveLength(2);
    expect(
      screen.getByRole("group", { name: "Alpha active，1 条未读" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: "Beta summary，1 条未读" }),
    ).toBeInTheDocument();
  });

  it("shows the unread count per session group", () => {
    renderInbox(
      <AttentionCenter
        items={[
          item({ id: "a", sessionId: "s1", summary: "会话一", createdAt: 2 }),
          item({ id: "b", sessionId: "s1", summary: "会话一", createdAt: 1 }),
        ]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    expect(
      screen.getByRole("group", { name: "会话一，2 条未读" }),
    ).toBeInTheDocument();
  });

  it("labels elicitation items as waiting for input", () => {
    renderInbox(
      <AttentionCenter
        items={[item({ id: "e1", kind: "elicitation", title: "发布信息" })]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    expect(screen.getByText("发布信息")).toBeInTheDocument();
    expect(screen.getByText(/等待输入/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "忽略通知" }),
    ).not.toBeInTheDocument();
  });

  it("collapses and expands a session group", () => {
    renderInbox(
      <AttentionCenter
        items={[
          item({ id: "a", sessionId: "s1", summary: "会话一", title: "A" }),
        ]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    const header = screen.getByRole("button", { name: /会话一/ });
    expect(header).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("A")).not.toBeInTheDocument();

    fireEvent.click(header);
    expect(screen.getByText("A")).toBeInTheDocument();
  });

  it("filters to unread items", () => {
    renderInbox(
      <AttentionCenter
        items={[
          item({ id: "u1", title: "Unread", read: false }),
          item({ id: "r1", title: "Read", read: true }),
        ]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    expect(screen.getByText("Unread")).toBeInTheDocument();
    expect(screen.getByText("Read")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "只看未读" }));
    expect(screen.getByText("Unread")).toBeInTheDocument();
    expect(screen.queryByText("Read")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "只看未读" }));
    expect(screen.getByText("Read")).toBeInTheDocument();
  });

  it("activates an item and closes the panel", () => {
    const onActivate = vi.fn();
    renderInbox(
      <AttentionCenter
        items={[item({ id: "p1", kind: "permission", title: "写文件" })]}
        onActivate={onActivate}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    const bell = screen.getByRole("button", { name: /通知/ });
    fireEvent.click(bell);
    fireEvent.click(screen.getByText("写文件"));

    expect(onActivate).toHaveBeenCalledWith("p1");
    expect(screen.queryByText("写文件")).not.toBeInTheDocument();
    expect(bell).toHaveFocus();
  });

  it("moves focus to the next item after dismissing", () => {
    function DismissHarness() {
      const [items, setItems] = useState([
        item({ id: "a", title: "A", createdAt: 2 }),
        item({ id: "b", title: "B", createdAt: 1 }),
      ]);
      return (
        <AttentionCenter
          items={items}
          onActivate={() => {}}
          onMarkAllRead={() => {}}
          onDismiss={(id) =>
            setItems((previous) =>
              previous.filter((entry) => entry.id !== id),
            )
          }
        />
      );
    }

    renderInbox(<DismissHarness />);
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    fireEvent.click(
      screen.getAllByRole("button", { name: "忽略通知" })[0],
    );

    expect(
      screen.getByText("B").closest("button"),
    ).toHaveFocus();
  });

  it("marks all items read", () => {
    const onMarkAllRead = vi.fn();
    renderInbox(
      <AttentionCenter
        items={[item({ id: "d1", title: "会话已完成" })]}
        onActivate={() => {}}
        onMarkAllRead={onMarkAllRead}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    fireEvent.click(screen.getByRole("button", { name: "全部已读" }));

    expect(onMarkAllRead).toHaveBeenCalled();
  });

  it("disables mark all read when only permissions are unread", () => {
    renderInbox(
      <AttentionCenter
        items={[item({ id: "p1", kind: "permission", title: "写文件" })]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    expect(screen.getByRole("button", { name: "全部已读" })).toBeDisabled();
  });

  it("clears read items", () => {
    const onClearRead = vi.fn();
    renderInbox(
      <AttentionCenter
        items={[item({ id: "d1", read: true }), item({ id: "d2" })]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
        onClearRead={onClearRead}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    fireEvent.click(screen.getByRole("button", { name: "清除已读" }));

    expect(onClearRead).toHaveBeenCalled();
  });

  it("disables clear read when nothing is read", () => {
    renderInbox(
      <AttentionCenter
        items={[item({ id: "d1" })]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    expect(screen.getByRole("button", { name: "清除已读" })).toBeDisabled();
  });

  it("dismisses an item without activating it", () => {
    const onActivate = vi.fn();
    const onDismiss = vi.fn();
    renderInbox(
      <AttentionCenter
        items={[item({ id: "d1", title: "会话已完成" })]}
        onActivate={onActivate}
        onMarkAllRead={() => {}}
        onDismiss={onDismiss}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    fireEvent.click(screen.getByRole("button", { name: "忽略通知" }));

    expect(onDismiss).toHaveBeenCalledWith("d1");
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("does not render a dismiss action for a permission item", () => {
    renderInbox(
      <AttentionCenter
        items={[item({ id: "p1", kind: "permission", title: "写文件" })]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    expect(
      screen.queryByRole("button", { name: "忽略通知" }),
    ).not.toBeInTheDocument();
  });

  it("localizes a missing title from the item kind", () => {
    renderInbox(
      <AttentionCenter
        items={[item({ id: "d1", kind: "done", title: "", summary: "Two" })]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    expect(screen.getByText("会话已完成")).toBeInTheDocument();
  });

  it("falls back to the localized tool label for a permission without a title", () => {
    renderInbox(
      <AttentionCenter
        items={[
          item({ id: "p1", kind: "permission", title: "", summary: "Two" }),
        ]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    expect(screen.getByText("工具调用")).toBeInTheDocument();
  });

  it("shows an empty state", () => {
    renderInbox(
      <AttentionCenter
        items={[]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    expect(screen.getByText("暂无通知")).toBeInTheDocument();
  });

  it("shows the backend that produced an item (P0 T008)", () => {
    renderInbox(
      <AttentionCenter
        items={[item({ id: "p1", backendId: "claude-code" })]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    expect(screen.getByText((text) => text.includes("claude-code"))).toBeInTheDocument();
  });

  it("closes on Escape", () => {
    renderInbox(
      <AttentionCenter
        items={[item({ id: "p1", title: "会话已完成" })]}
        onActivate={() => {}}
        onMarkAllRead={() => {}}
        onDismiss={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    expect(screen.getByText("会话已完成")).toBeInTheDocument();

    expect(fireEvent.keyDown(document, { key: "Escape" })).toBe(false);

    expect(screen.queryByText("会话已完成")).not.toBeInTheDocument();
  });
});
