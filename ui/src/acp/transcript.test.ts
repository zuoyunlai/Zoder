import { describe, expect, it } from "vitest";
import type { SessionNotification, SessionUpdate } from "@agentclientprotocol/sdk";
import { applyUpdate } from "./transcript";

function notification(update: SessionUpdate): SessionNotification {
  return { sessionId: "s1", update };
}

describe("applyUpdate", () => {
  it("builds a user, assistant and tool transcript in order", () => {
    let items = [] as ReturnType<typeof applyUpdate>;

    items = applyUpdate(
      items,
      notification({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "读取文件" },
      }),
    );
    items = applyUpdate(
      items,
      notification({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "你" },
      }),
    );
    items = applyUpdate(
      items,
      notification({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "好" },
      }),
    );
    items = applyUpdate(
      items,
      notification({
        sessionUpdate: "tool_call",
        toolCallId: "tool-1",
        title: "shell",
        status: "pending",
      }),
    );
    items = applyUpdate(
      items,
      notification({
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-1",
        status: "completed",
        content: [
          {
            type: "content",
            content: { type: "text", text: "done" },
          },
        ],
      }),
    );
    items = applyUpdate(
      items,
      notification({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "世界" },
      }),
    );

    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ kind: "user", text: "读取文件" });
    expect(items[1]).toMatchObject({ kind: "assistant", text: "你好世界" });
    expect(items[2]).toMatchObject({
      kind: "tool",
      toolCallId: "tool-1",
      status: "completed",
      output: "done",
    });
  });

  it("keeps a single tool item when updates repeat", () => {
    let items = applyUpdate(
      [],
      notification({
        sessionUpdate: "tool_call",
        toolCallId: "tool-1",
        title: "shell",
        status: "pending",
      }),
    );
    items = applyUpdate(
      items,
      notification({
        sessionUpdate: "tool_call",
        toolCallId: "tool-1",
        title: "shell",
        status: "in_progress",
      }),
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "tool", status: "in_progress" });
  });

  it("collects structured diffs from tool updates", () => {
    const items = applyUpdate(
      [],
      notification({
        sessionUpdate: "tool_call",
        toolCallId: "tool-1",
        title: "edit",
        status: "completed",
        content: [
          {
            type: "diff",
            path: "src/a.ts",
            oldText: "a",
            newText: "b",
          },
        ],
      }),
    );

    expect(items[0]).toMatchObject({
      kind: "tool",
      diffs: [{ path: "src/a.ts", oldText: "a", newText: "b" }],
    });
    expect((items[0] as { output?: string }).output).toBeUndefined();
  });

  it("keeps images and embedded resources on user messages", () => {
    let items = applyUpdate(
      [],
      notification({
        sessionUpdate: "user_message_chunk",
        content: {
          type: "image",
          data: "AAAA",
          mimeType: "image/png",
          uri: "zoder://attachment/shot.png",
        },
      }),
    );
    items = applyUpdate(
      items,
      notification({
        sessionUpdate: "user_message_chunk",
        content: {
          type: "resource",
          resource: {
            uri: "zoder://attachment/notes.md",
            mimeType: "text/markdown",
            text: "# hi",
          },
        },
      }),
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "user",
      attachments: [
        {
          name: "shot.png",
          kind: "image",
          dataUrl: "data:image/png;base64,AAAA",
        },
        { name: "notes.md", kind: "text", text: "# hi" },
      ],
    });
  });

  it("restores an attachment that was replayed as a resource header", () => {
    const items = applyUpdate(
      [],
      notification({
        sessionUpdate: "user_message_chunk",
        content: {
          type: "text",
          text: "--- Resource: zoder://attachment/notes.md ---\n# hi\n---\n",
        },
      }),
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: "user",
      text: "",
      attachments: [{ name: "notes.md", kind: "text", text: "# hi" }],
    });
  });
});
