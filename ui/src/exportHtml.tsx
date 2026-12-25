import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { TranscriptItem } from "./acp/transcript";
import { redactText } from "./redaction";

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(text).length;
}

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
  // Audit C15: the exported file is opened from `file://` with no CSP, so a
  // remote `img` in model output would beacon the recipient's IP on open.
  // Chat attachments are embedded separately below; markdown images render
  // as nothing in the export.
  return renderToStaticMarkup(
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        img: () => null,
      }}
    >
      {text}
    </ReactMarkdown>,
  );
}

interface RenderedItem {
  html: string;
  redacted: boolean;
  hasImages: boolean;
}

function attachmentsHtml(
  item: Extract<TranscriptItem, { kind: "user" }>,
  omitImages: boolean,
): RenderedItem {
  let redacted = false;
  let hasImages = false;
  const html = (item.attachments ?? [])
    .map((attachment) => {
      if (attachment.kind === "image" && attachment.dataUrl) {
        hasImages = true;
        if (omitImages) {
          return `<p class="omitted">图片已省略：${escapeHtml(
            attachment.name,
          )}（导出体积限制）</p>`;
        }
        return `<figure class="attachment"><img src="${escapeAttribute(
          attachment.dataUrl,
        )}" alt="${escapeAttribute(attachment.name)}"><figcaption>${escapeHtml(
          attachment.name,
        )}</figcaption></figure>`;
      }
      const raw = attachment.text ?? "";
      const text = redactText(raw);
      if (text !== raw) redacted = true;
      return `<details class="attachment"><summary>${escapeHtml(
        attachment.name,
      )}</summary><pre>${escapeHtml(text)}</pre></details>`;
    })
    .join("");
  return { html, redacted, hasImages };
}

function diffsHtml(
  item: Extract<TranscriptItem, { kind: "tool" }>,
): { html: string; redacted: boolean } {
  let redacted = false;
  const html = (item.diffs ?? [])
    .map((diff) => {
      const oldText = redactText(diff.oldText ?? "");
      const newText = redactText(diff.newText);
      if (oldText !== (diff.oldText ?? "") || newText !== diff.newText) {
        redacted = true;
      }
      return `<details class="diff"><summary>${escapeHtml(
        diff.path,
      )}</summary><pre class="old">${escapeHtml(
        oldText,
      )}</pre><pre class="new">${escapeHtml(newText)}</pre></details>`;
    })
    .join("");
  return { html, redacted };
}

function itemHtml(item: TranscriptItem, omitImages = false): RenderedItem {
  let redacted = false;
  const redact = (text: string) => {
    const output = redactText(text);
    if (output !== text) redacted = true;
    return output;
  };
  switch (item.kind) {
    case "user": {
      const attachments = attachmentsHtml(item, omitImages);
      if (attachments.redacted) redacted = true;
      return {
        html: `<section class="msg user"><div class="bubble">${escapeHtml(
          redact(item.text),
        ).replace(/\n/g, "<br>")}</div>${attachments.html}</section>`,
        redacted,
        hasImages: attachments.hasImages,
      };
    }
    case "assistant":
      return {
        html: `<section class="msg assistant"><div class="md">${markdownHtml(
          redact(item.text ?? ""),
        )}</div></section>`,
        redacted,
        hasImages: false,
      };
    case "thought":
      return {
        html: `<details class="thought"><summary>思考过程</summary><div class="md">${markdownHtml(
          redact(item.text ?? ""),
        )}</div></details>`,
        redacted,
        hasImages: false,
      };
    case "tool": {
      const diffs = diffsHtml(item);
      if (diffs.redacted) redacted = true;
      return {
        html: `<details class="tool"><summary>${escapeHtml(
          redact(item.title),
        )} · ${escapeHtml(STATUS_LABEL[item.status] ?? item.status)}</summary>${
          item.output ? `<pre>${escapeHtml(redact(item.output))}</pre>` : ""
        }${diffs.html}</details>`,
        redacted,
        hasImages: false,
      };
    }
    case "error":
      return {
        html: `<p class="error">${escapeHtml(redact(item.text))}</p>`,
        redacted,
        hasImages: false,
      };
    case "notice":
      return {
        html: `<p class="notice">${escapeHtml(redact(item.text))}</p>`,
        redacted,
        hasImages: false,
      };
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
.notice{color:#6b7280;text-align:center;font-size:12px;margin:16px 0}
.redacted,.omitted-note{color:#92400e;background:#fef3c7;padding:8px 12px;border-radius:8px;margin:0 0 12px}
.omitted{color:#6b7280;font-size:12px;margin:8px 0 0}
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
  let size = byteLength(header);
  let truncated = false;
  let omittedImages = false;
  let redacted = false;
  for (const item of input.items) {
    let section = itemHtml(item);
    if (size + byteLength(section.html) > maxBytes && section.hasImages) {
      const slim = itemHtml(item, true);
      if (size + byteLength(slim.html) <= maxBytes) {
        omittedImages = true;
        section = slim;
      }
    }
    const sectionBytes = byteLength(section.html);
    if (size + sectionBytes > maxBytes) {
      truncated = true;
      break;
    }
    if (section.redacted) redacted = true;
    sections.push(section.html);
    size += sectionBytes;
  }

  const notices = [
    redacted
      ? '<p class="redacted">已按常见密钥模式脱敏。</p>'
      : "",
    omittedImages
      ? '<p class="omitted-note">部分图片因导出体积限制已省略。</p>'
      : "",
    truncated
      ? '<p class="truncated">会话较大，导出已截断；完整内容请使用 Markdown 或 JSON 导出。</p>'
      : "",
  ].join("");
  return {
    html: `${header}${notices}${sections.join("")}</main></body></html>`,
    truncated,
  };
}
