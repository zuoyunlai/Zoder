import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { TranscriptItem } from "./acp/transcript";

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

const STATUS_LABEL: Record<string, string> = {
  pending: "等待中",
  in_progress: "执行中",
  completed: "已完成",
  failed: "失败",
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttribute(text: string): string {
  return escapeHtml(text).replace(/\n/g, "&#10;");
}

function markdownHtml(text: string): string {
  return renderToStaticMarkup(
    <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>,
  );
}

function attachmentsHtml(item: Extract<TranscriptItem, { kind: "user" }>): string {
  return (item.attachments ?? [])
    .map((attachment) => {
      if (attachment.kind === "image" && attachment.dataUrl) {
        return `<figure class="attachment"><img src="${escapeAttribute(
          attachment.dataUrl,
        )}" alt="${escapeAttribute(attachment.name)}"><figcaption>${escapeHtml(
          attachment.name,
        )}</figcaption></figure>`;
      }
      const text = attachment.text ?? "";
      return `<details class="attachment"><summary>${escapeHtml(
        attachment.name,
      )}</summary><pre>${escapeHtml(text)}</pre></details>`;
    })
    .join("");
}

function diffsHtml(item: Extract<TranscriptItem, { kind: "tool" }>): string {
  return (item.diffs ?? [])
    .map(
      (diff) =>
        `<details class="diff"><summary>${escapeHtml(
          diff.path,
        )}</summary><pre class="old">${escapeHtml(
          diff.oldText ?? "",
        )}</pre><pre class="new">${escapeHtml(diff.newText)}</pre></details>`,
    )
    .join("");
}

function itemHtml(item: TranscriptItem): string {
  switch (item.kind) {
    case "user":
      return `<section class="msg user"><div class="bubble">${escapeHtml(
        item.text,
      ).replace(/\n/g, "<br>")}</div>${attachmentsHtml(item)}</section>`;
    case "assistant":
      return `<section class="msg assistant"><div class="md">${markdownHtml(
        item.text ?? "",
      )}</div></section>`;
    case "thought":
      return `<details class="thought"><summary>思考过程</summary><div class="md">${markdownHtml(
        item.text ?? "",
      )}</div></details>`;
    case "tool":
      return `<details class="tool"><summary>${escapeHtml(
        item.title,
      )} · ${escapeHtml(STATUS_LABEL[item.status] ?? item.status)}</summary>${
        item.output ? `<pre>${escapeHtml(item.output)}</pre>` : ""
      }${diffsHtml(item)}</details>`;
    case "error":
      return `<p class="error">${escapeHtml(item.text)}</p>`;
  }
}

const STYLE = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#f6f7f9;color:#1f2328;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
main{max-width:900px;margin:0 auto;padding:32px 20px 60px}
header h1{margin:0 0 4px;font-size:22px}
header p{margin:0 0 24px;color:#6b7280;font-size:13px}
.msg{margin:0 0 14px;display:flex;flex-direction:column}
.msg.user{align-items:flex-end}
.bubble{max-width:80%;background:#2563eb;color:#fff;padding:10px 14px;border-radius:10px;white-space:pre-wrap}
.msg.assistant .md{max-width:100%;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:12px 14px}
.md>*:first-child{margin-top:0}.md>*:last-child{margin-bottom:0}
.md pre,.tool pre,.attachment pre{background:#0f172a;color:#e2e8f0;padding:10px 12px;border-radius:8px;overflow:auto;font:12px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}
.md code{background:#eef2f7;padding:1px 4px;border-radius:4px;font-size:0.92em}
.md pre code{background:transparent;padding:0}
.thought,.tool,.diff,.attachment{margin:0 0 10px;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:8px 12px}
summary{cursor:pointer;font-weight:600;color:#374151}
.tool pre{margin:8px 0 0}
.diff pre{max-height:320px}
.diff .old{background:#3f1d1d}
.diff .new{background:#14301f}
.error{color:#b91c1c;background:#fee2e2;padding:8px 12px;border-radius:8px}
figure.attachment{margin:8px 0 0;text-align:right}
figure.attachment img{max-width:100%;max-height:320px;border-radius:8px;border:1px solid #e5e7eb}
figcaption{color:#6b7280;font-size:12px}
.attachment pre{max-height:280px}
.truncated{color:#92400e;background:#fef3c7;padding:8px 12px;border-radius:8px;margin-top:16px}
@media print{body{background:#fff}main{padding:0}.thought,.tool,.diff{break-inside:avoid}}
`;

export interface ExportSessionInput {
  title: string;
  exportedAt: number;
  items: TranscriptItem[];
}

export interface ExportSessionResult {
  html: string;
  truncated: boolean;
}

export function sessionToHtml(
  input: ExportSessionInput,
  maxBytes = DEFAULT_MAX_BYTES,
): ExportSessionResult {
  const header = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(
    input.title,
  )}</title><style>${STYLE}</style></head><body><main><header><h1>${escapeHtml(
    input.title,
  )}</h1><p>导出于 ${escapeHtml(
    new Date(input.exportedAt).toISOString(),
  )}</p></header>`;

  const sections: string[] = [];
  let size = header.length;
  let truncated = false;
  for (const item of input.items) {
    const section = itemHtml(item);
    if (size + section.length > maxBytes) {
      truncated = true;
      break;
    }
    sections.push(section);
    size += section.length;
  }

  const notice = truncated
    ? '<p class="truncated">会话较大，导出已截断；完整内容请使用 Markdown 或 JSON 导出。</p>'
    : "";
  return {
    html: `${header}${sections.join("")}${notice}</main></body></html>`,
    truncated,
  };
}
