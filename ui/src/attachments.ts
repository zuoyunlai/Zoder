import type { ContentBlock } from "@agentclientprotocol/sdk";

export interface PromptAttachment {
  id: string;
  name: string;
  mimeType: string;
  kind: "image" | "text";
  size: number;
  dataUrl?: string;
  text?: string;
  path?: string;
}

export type AttachmentInput = Pick<
  PromptAttachment,
  "name" | "mimeType" | "kind" | "dataUrl" | "text" | "path"
>;

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_TEXT_BYTES = 512 * 1024;
export const ATTACHMENT_TOKEN_WARN = 8000;

const IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const TEXT_EXTENSION =
  /\.(txt|md|markdown|json|jsonc|yaml|yml|toml|ini|csv|ts|tsx|js|jsx|mjs|cjs|css|html|xml|rs|py|go|java|c|h|cpp|hpp|cs|rb|php|sh|ps1|bat|sql|log)$/i;

const TEXT_FILENAMES =
  /^(makefile|dockerfile|containerfile|license|readme|procfile|gemfile|rakefile|jenkinsfile)$/i;

let counter = 0;

function nextId(): string {
  counter += 1;
  return `attachment-${Date.now()}-${counter}`;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

export async function fileToAttachment(file: File): Promise<PromptAttachment> {
  if (IMAGE_TYPES.has(file.type)) {
    if (file.size > MAX_IMAGE_BYTES) {
      throw new Error("图片不能超过 5 MB");
    }
    return {
      id: nextId(),
      name: file.name || "图片",
      mimeType: file.type,
      kind: "image",
      size: file.size,
      dataUrl: await readAsDataUrl(file),
    };
  }

  if (file.type.startsWith("text/") || TEXT_EXTENSION.test(file.name)) {
    if (file.size > MAX_TEXT_BYTES) {
      throw new Error("文本文件不能超过 512 KB");
    }
    return {
      id: nextId(),
      name: file.name,
      mimeType: file.type || "text/plain",
      kind: "text",
      size: file.size,
      text: await file.text(),
    };
  }

  throw new Error("仅支持图片和文本文件");
}

export function attachmentUri(name: string): string {
  return `zoder://attachment/${encodeURIComponent(name)}`;
}

export function isTextFileName(name: string): boolean {
  const base = name.split(/[/\\]/).pop() ?? name;
  return TEXT_EXTENSION.test(name) || TEXT_FILENAMES.test(base);
}

export function attachmentLine(name: string): number | null {
  const match = name.match(/:(\d+)(?:-\d+)?$/);
  if (!match) return null;
  const line = Number(match[1]);
  return Number.isInteger(line) && line > 0 ? line : null;
}

export function estimateAttachmentTokens(attachment: PromptAttachment): number {
  return attachment.kind === "text"
    ? Math.ceil((attachment.text?.length ?? 0) / 4)
    : 0;
}

export function textAttachment(input: {
  name: string;
  text: string;
  mimeType?: string;
  path?: string;
}): PromptAttachment {
  return {
    id: nextId(),
    name: input.name,
    mimeType: input.mimeType ?? "text/plain",
    kind: "text",
    size: input.text.length,
    text: input.text,
    path: input.path,
  };
}

export function attachmentToContentBlock(
  attachment: AttachmentInput,
): ContentBlock {
  if (attachment.kind === "image") {
    const dataUrl = attachment.dataUrl ?? "";
    const comma = dataUrl.indexOf(",");
    return {
      type: "image",
      data: comma >= 0 ? dataUrl.slice(comma + 1) : "",
      mimeType: attachment.mimeType,
      uri: attachmentUri(attachment.name),
    };
  }

  return {
    type: "resource",
    resource: {
      uri: attachmentUri(attachment.name),
      mimeType: attachment.mimeType || "text/plain",
      text: attachment.text ?? "",
    },
  };
}

export function promptContent(
  text: string,
  attachments: AttachmentInput[],
): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  if (text.trim()) blocks.push({ type: "text", text });
  for (const attachment of attachments) {
    blocks.push(attachmentToContentBlock(attachment));
  }
  return blocks;
}
