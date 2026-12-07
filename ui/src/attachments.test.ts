import { describe, expect, it } from "vitest";
import {
  attachmentLine,
  attachmentToContentBlock,
  estimateAttachmentTokens,
  fileToAttachment,
  isTextFileName,
  promptContent,
  textAttachment,
  type PromptAttachment,
} from "./attachments";

function imageFile(name = "shot.png", size = 4): File {
  const file = new File([new Uint8Array(size)], name, { type: "image/png" });
  return file;
}

describe("fileToAttachment", () => {
  it("reads images into a data URL", async () => {
    const attachment = await fileToAttachment(imageFile());

    expect(attachment).toMatchObject({
      name: "shot.png",
      kind: "image",
      mimeType: "image/png",
    });
    expect(attachment.dataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it("reads text files by extension even without a MIME type", async () => {
    const attachment = await fileToAttachment(
      new File(["fn main() {}"], "main.rs", { type: "" }),
    );

    expect(attachment).toMatchObject({ kind: "text", name: "main.rs" });
    expect(attachment.text).toBe("fn main() {}");
    expect(attachment.mimeType).toBe("text/plain");
  });

  it("rejects unsupported files", async () => {
    await expect(
      fileToAttachment(new File(["x"], "tool.exe", { type: "" })),
    ).rejects.toThrow("仅支持图片和文本文件");
  });

  it("rejects oversized images", async () => {
    await expect(
      fileToAttachment(imageFile("big.png", 5 * 1024 * 1024 + 1)),
    ).rejects.toThrow("图片不能超过 5 MB");
  });
});

describe("isTextFileName", () => {
  it("recognizes extensionless text files", () => {
    expect(isTextFileName("Dockerfile")).toBe(true);
    expect(isTextFileName("src/Makefile")).toBe(true);
    expect(isTextFileName("src/Button.tsx")).toBe(true);
    expect(isTextFileName("src/logo.png")).toBe(false);
  });
});

describe("textAttachment", () => {
  it("wraps workspace text for a resource block", () => {
    const attachment = textAttachment({
      name: "src/Button.tsx",
      text: "export {}",
    });
    expect(attachment).toMatchObject({
      name: "src/Button.tsx",
      kind: "text",
      mimeType: "text/plain",
      text: "export {}",
    });
  });
});

describe("estimateAttachmentTokens", () => {
  it("estimates text tokens and skips images", () => {
    expect(
      estimateAttachmentTokens({
        kind: "text",
        text: "a".repeat(400),
      } as PromptAttachment),
    ).toBe(100);
    expect(
      estimateAttachmentTokens({ kind: "image" } as PromptAttachment),
    ).toBe(0);
  });
});

describe("promptContent", () => {
  const image: PromptAttachment = {
    id: "a1",
    name: "shot.png",
    mimeType: "image/png",
    kind: "image",
    size: 3,
    dataUrl: "data:image/png;base64,AAAA",
  };
  const note: PromptAttachment = {
    id: "a2",
    name: "notes.md",
    mimeType: "text/markdown",
    kind: "text",
    size: 3,
    text: "# hi",
  };

  it("sends text first, then an image block", () => {
    expect(promptContent("看看这个", [image])).toEqual([
      { type: "text", text: "看看这个" },
      {
        type: "image",
        data: "AAAA",
        mimeType: "image/png",
        uri: "zoder://attachment/shot.png",
      },
    ]);
  });

  it("embeds text files as resources", () => {
    expect(promptContent("", [note])).toEqual([
      {
        type: "resource",
        resource: {
          uri: "zoder://attachment/notes.md",
          mimeType: "text/markdown",
          text: "# hi",
        },
      },
    ]);
  });
});

describe("attachmentToContentBlock", () => {
  it("keeps an empty image payload safe", () => {
    const block = attachmentToContentBlock({
      name: "empty.png",
      mimeType: "image/png",
      kind: "image",
    });
    expect(block).toMatchObject({ type: "image", data: "" });
  });
});

describe("attachmentLine", () => {
  it("reads the line from symbol and selection names", () => {
    expect(attachmentLine("src/a.ts:12")).toBe(12);
    expect(attachmentLine("src/a.ts:12-14")).toBe(12);
  });

  it("ignores names without a trailing line", () => {
    expect(attachmentLine("src/a.ts")).toBeNull();
    expect(attachmentLine("dir/")).toBeNull();
    expect(attachmentLine("src/a.ts:0")).toBeNull();
  });
});
