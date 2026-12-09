import { describe, expect, it } from "vitest";
import { sessionToHtml } from "./exportHtml";
import type { TranscriptItem } from "./acp/transcript";

const base = {
  title: "测试会话",
  exportedAt: Date.UTC(2026, 11, 8, 10, 0, 0),
};

function html(items: TranscriptItem[], maxBytes?: number) {
  return sessionToHtml({ ...base, items }, maxBytes).html;
}

describe("sessionToHtml", () => {
  it("escapes user and tool text", () => {
    const output = html([
      { kind: "user", id: "1", text: "<script>alert(1)</script>" },
      {
        kind: "tool",
        id: "2",
        toolCallId: "t1",
        title: "shell",
        status: "completed",
        output: '<img src=x onerror="alert(1)">',
      },
    ]);
    expect(output).not.toContain("<script>alert(1)</script>");
    expect(output).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(output).not.toContain("<img src=x");
    expect(output).toContain("&lt;img src=x");
  });

  it("renders assistant markdown and folds tools and diffs", () => {
    const output = html([
      {
        kind: "assistant",
        id: "1",
        text: "**bold** and `code`",
      },
      {
        kind: "tool",
        id: "2",
        toolCallId: "t1",
        title: "edit",
        status: "completed",
        output: "done",
        diffs: [{ path: "src/a.ts", oldText: "old <x>", newText: "new" }],
      },
    ]);
    expect(output).toContain("<strong>bold</strong>");
    expect(output).toContain("<code>code</code>");
    expect(output).toContain('<details class="tool">');
    expect(output).toContain('class="diff"');
    expect(output).toContain("old &lt;x&gt;");
  });

  it("folds thinking and keeps image attachments inline", () => {
    const output = html([
      { kind: "thought", id: "1", text: "thinking" },
      {
        kind: "user",
        id: "2",
        text: "look",
        attachments: [
          {
            name: "shot.png",
            kind: "image",
            mimeType: "image/png",
            dataUrl: "data:image/png;base64,AAAA",
          },
        ],
      },
    ]);
    expect(output).toContain('<details class="thought">');
    expect(output).toContain('src="data:image/png;base64,AAAA"');
  });

  it("truncates oversized exports with a notice", () => {
    const items: TranscriptItem[] = Array.from({ length: 20 }, (_, index) => ({
      kind: "assistant",
      id: `a${index}`,
      text: "x".repeat(200),
    }));
    const result = sessionToHtml({ ...base, items }, 1200);
    expect(result.truncated).toBe(true);
    expect(result.html).toContain("已截断");
  });

  it("counts UTF-8 bytes when applying the size cap", () => {
    const items: TranscriptItem[] = [
      { kind: "assistant", id: "a1", text: "汉".repeat(100) },
    ];
    const full = html(items);
    const bytes = new TextEncoder().encode(full).length;
    expect(bytes).toBeGreaterThan(full.length);

    const cap = Math.floor((full.length + bytes) / 2);
    expect(sessionToHtml({ ...base, items }, cap).truncated).toBe(true);
  });

  it("renders notices as a divider line", () => {
    const output = html([
      { kind: "notice", id: "1", text: "上下文已压缩" },
    ]);
    expect(output).toContain('class="notice"');
    expect(output).toContain("上下文已压缩");
  });

  it("redacts common secret patterns and says so", () => {
    const secret = "sk-ant-abcdefghijklmnopqrstuvwx";
    const output = html([
      { kind: "user", id: "1", text: `token ${secret}` },
      {
        kind: "tool",
        id: "2",
        toolCallId: "t1",
        title: "shell",
        status: "completed",
        output: `key=${secret}`,
        diffs: [{ path: "a.txt", oldText: secret, newText: "clean" }],
      },
    ]);
    expect(output).not.toContain(secret);
    expect(output).toContain("已按常见密钥模式脱敏");
  });

  it("omits oversized images before truncating the export", () => {
    const image = `data:image/png;base64,${"A".repeat(600)}`;
    const headerSize = sessionToHtml({ ...base, items: [] }).html.length;
    const result = sessionToHtml(
      {
        ...base,
        items: [
          {
            kind: "user",
            id: "1",
            text: "look",
            attachments: [
              {
                name: "big.png",
                kind: "image",
                mimeType: "image/png",
                dataUrl: image,
              },
            ],
          },
          { kind: "assistant", id: "2", text: "after" },
        ],
      },
      headerSize + 300,
    );
    expect(result.truncated).toBe(false);
    expect(result.html).not.toContain("AAAAAAAA");
    expect(result.html).toContain("图片已省略");
    expect(result.html).toContain("after");
  });
});
