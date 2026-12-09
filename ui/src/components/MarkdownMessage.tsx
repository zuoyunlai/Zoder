import { isValidElement, memo, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";
import { useT } from "../i18n";
import { HighlightedCode } from "./HighlightedCode";

function CodeBlock({ code, language }: { code: string; language?: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be unavailable in some webviews.
    }
  }

  return (
    <div className="my-2 overflow-hidden rounded-md border border-border">
      <div className="flex items-center justify-between border-b border-border bg-muted/50 px-3 py-1 text-[11px] text-muted-foreground">
        <span>{language ?? t("代码")}</span>
        <span className="flex items-center gap-2">
          <button
            type="button"
            aria-label={t("自动换行")}
            aria-pressed={wrap}
            onClick={() => setWrap((value) => !value)}
            className={`rounded px-1 py-0.5 hover:text-foreground ${
              wrap ? "text-foreground" : ""
            }`}
          >
            {t("自动换行")}
          </button>
          <button
            type="button"
            aria-label={copied ? t("已复制") : t("复制代码")}
            onClick={() => void copy()}
            className="flex items-center gap-1 rounded px-1 py-0.5 hover:text-foreground"
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            {copied ? t("已复制") : t("复制")}
          </button>
        </span>
      </div>
      <pre
        className={`overflow-x-auto bg-background p-3 text-xs leading-relaxed ${
          wrap ? "whitespace-pre-wrap break-words" : ""
        }`}
      >
        <HighlightedCode
          code={code}
          language={language}
          className="shiki-code"
        />
      </pre>
    </div>
  );
}

const SAFE_LINK = /^(https?:|mailto:|#|\/|\.{1,2}\/)/i;
function safeHref(href: string | undefined): string | null {
  if (!href) return null;
  const value = href.trim();
  return SAFE_LINK.test(value) ? value : null;
}

type NodeWithPosition = {
  position?: { start?: { line?: number } };
};

function sourceLine(node?: NodeWithPosition): number | undefined {
  return node?.position?.start?.line;
}

type CodeElementProps = { className?: string; children?: ReactNode };

const components: Components = {
  pre({ children, node }) {
    if (!isValidElement<CodeElementProps>(children)) {
      return <pre className="overflow-x-auto text-xs">{children}</pre>;
    }
    const code = String(children.props.children ?? "").replace(/\n$/, "");
    const language = /language-([\w-]+)/.exec(
      children.props.className ?? "",
    )?.[1];
    return (
      <div data-line={sourceLine(node)}>
        <CodeBlock code={code} language={language} />
      </div>
    );
  },
  code({ children, className }) {
    return (
      <code
        className={`rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] ${
          className ?? ""
        }`}
      >
        {children}
      </code>
    );
  },
  p({ children, node }) {
    return (
      <p
        data-line={sourceLine(node)}
        className="my-1.5 leading-relaxed first:mt-0 last:mb-0"
      >
        {children}
      </p>
    );
  },
  a({ href, children }) {
    const target = safeHref(href);
    if (!target) {
      return <span className="underline underline-offset-2">{children}</span>;
    }
    return (
      <a
        href={target}
        target="_blank"
        rel="noreferrer noopener"
        className="text-sky-600 underline underline-offset-2 dark:text-sky-400"
      >
        {children}
      </a>
    );
  },
  img({ src, alt }) {
    return (
      <img
        src={src}
        alt={alt ?? ""}
        loading="lazy"
        referrerPolicy="no-referrer"
        className="my-2 max-h-80 max-w-full rounded-md border border-border object-contain"
      />
    );
  },
  ul({ children }) {
    return (
      <ul className="my-1.5 list-disc space-y-0.5 pl-5">{children}</ul>
    );
  },
  ol({ children }) {
    return (
      <ol className="my-1.5 list-decimal space-y-0.5 pl-5">{children}</ol>
    );
  },
  li({ children, node }) {
    return (
      <li data-line={sourceLine(node)} className="leading-relaxed">
        {children}
      </li>
    );
  },
  h1({ children, node }) {
    return (
      <h1
        data-line={sourceLine(node)}
        className="mb-1 mt-3 text-base font-semibold first:mt-0"
      >
        {children}
      </h1>
    );
  },
  h2({ children, node }) {
    return (
      <h2
        data-line={sourceLine(node)}
        className="mb-1 mt-3 text-sm font-semibold first:mt-0"
      >
        {children}
      </h2>
    );
  },
  h3({ children, node }) {
    return (
      <h3
        data-line={sourceLine(node)}
        className="mb-1 mt-2 text-sm font-semibold first:mt-0"
      >
        {children}
      </h3>
    );
  },
  blockquote({ children, node }) {
    return (
      <blockquote
        data-line={sourceLine(node)}
        className="my-2 border-l-2 border-border pl-3 text-muted-foreground"
      >
        {children}
      </blockquote>
    );
  },
  hr({ node }) {
    return <hr data-line={sourceLine(node)} className="my-3 border-border" />;
  },
  table({ children, node }) {
    return (
      <div data-line={sourceLine(node)} className="my-2 overflow-x-auto">
        <table className="w-full border-collapse text-xs">{children}</table>
      </div>
    );
  },
  th({ children, node }) {
    return (
      <th
        data-line={sourceLine(node)}
        className="border border-border bg-muted/50 px-2 py-1 text-left font-medium"
      >
        {children}
      </th>
    );
  },
  td({ children, node }) {
    return (
      <td
        data-line={sourceLine(node)}
        className="border border-border px-2 py-1 align-top"
      >
        {children}
      </td>
    );
  },
};

const REMARK_PLUGINS = [remarkGfm];

function MarkdownMessageComponent({ text }: { text: string }) {
  return (
    <div className="text-sm">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

export const MarkdownMessage = memo(MarkdownMessageComponent);
