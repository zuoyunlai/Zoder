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
    <div className="my-3 overflow-hidden rounded-lg border border-border/80 bg-background/60">
      <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/40 px-3 py-1.5 text-[11px] text-muted-foreground">
        <span className="truncate font-mono">{language ?? t("代码")}</span>
        <span className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            aria-label={t("自动换行")}
            aria-pressed={wrap}
            onClick={() => setWrap((value) => !value)}
            className={`rounded px-1.5 py-0.5 transition-colors hover:bg-accent hover:text-foreground ${
              wrap ? "text-foreground" : ""
            }`}
          >
            {t("自动换行")}
          </button>
          <button
            type="button"
            aria-label={copied ? t("已复制") : t("复制代码")}
            onClick={() => void copy()}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-accent hover:text-foreground"
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            {copied ? t("已复制") : t("复制")}
          </button>
        </span>
      </div>
      <pre
        className={`overflow-x-auto p-3.5 text-xs leading-[1.65] ${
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
      return <pre className="overflow-x-auto text-xs leading-[1.65]">{children}</pre>;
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
    if (/language-/.test(className ?? "")) {
      return <code className={className}>{children}</code>;
    }
    return (
      <code className="rounded-md border border-border/60 bg-muted/60 px-1.5 py-0.5 font-mono text-[0.85em] text-foreground">
        {children}
      </code>
    );
  },
  p({ children, node }) {
    return (
      <p
        data-line={sourceLine(node)}
        className="my-2.5 leading-[1.7] first:mt-0 last:mb-0"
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
        className="font-medium text-primary underline decoration-primary/40 underline-offset-[3px] transition-colors hover:decoration-primary"
      >
        {children}
      </a>
    );
  },
  strong({ children }) {
    return <strong className="font-semibold text-foreground">{children}</strong>;
  },
  del({ children }) {
    return (
      <del className="text-muted-foreground decoration-muted-foreground/60">
        {children}
      </del>
    );
  },
  img({ src, alt }) {
    return (
      <img
        src={src}
        alt={alt ?? ""}
        loading="lazy"
        referrerPolicy="no-referrer"
        className="my-3 max-h-80 max-w-full rounded-lg border border-border/70 object-contain shadow-[var(--shadow-raised)]"
      />
    );
  },
  ul({ children }) {
    return (
      <ul className="my-2 list-disc space-y-1 pl-5 marker:text-muted-foreground">
        {children}
      </ul>
    );
  },
  ol({ children }) {
    return (
      <ol className="my-2 list-decimal space-y-1 pl-5 marker:text-muted-foreground">
        {children}
      </ol>
    );
  },
  li({ children, node }) {
    return (
      <li data-line={sourceLine(node)} className="leading-[1.7]">
        {children}
      </li>
    );
  },
  input({ type, checked }) {
    if (type !== "checkbox") return null;
    return (
      <input
        type="checkbox"
        checked={Boolean(checked)}
        disabled
        readOnly
        className="mr-1.5 h-3.5 w-3.5 translate-y-[1px] accent-primary"
      />
    );
  },
  h1({ children, node }) {
    return (
      <h1
        data-line={sourceLine(node)}
        className="mb-2 mt-5 text-[1.0625rem] font-semibold leading-snug tracking-tight first:mt-0"
      >
        {children}
      </h1>
    );
  },
  h2({ children, node }) {
    return (
      <h2
        data-line={sourceLine(node)}
        className="mb-1.5 mt-4 text-[0.95rem] font-semibold leading-snug tracking-tight first:mt-0"
      >
        {children}
      </h2>
    );
  },
  h3({ children, node }) {
    return (
      <h3
        data-line={sourceLine(node)}
        className="mb-1 mt-3 text-sm font-semibold leading-snug first:mt-0"
      >
        {children}
      </h3>
    );
  },
  h4({ children, node }) {
    return (
      <h4
        data-line={sourceLine(node)}
        className="mb-1 mt-2.5 text-sm font-medium leading-snug first:mt-0"
      >
        {children}
      </h4>
    );
  },
  blockquote({ children, node }) {
    return (
      <blockquote
        data-line={sourceLine(node)}
        className="my-3 rounded-r-lg border-l-2 border-primary/50 bg-primary/5 py-1 pl-3 pr-2 text-muted-foreground"
      >
        {children}
      </blockquote>
    );
  },
  hr({ node }) {
    return <hr data-line={sourceLine(node)} className="my-4 border-border/70" />;
  },
  table({ children, node }) {
    return (
      <div
        data-line={sourceLine(node)}
        className="my-3 overflow-hidden rounded-lg border border-border/80"
      >
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[13px]">{children}</table>
        </div>
      </div>
    );
  },
  tr({ children }) {
    return <tr className="even:bg-muted/20">{children}</tr>;
  },
  th({ children, node }) {
    return (
      <th
        data-line={sourceLine(node)}
        className="border-b border-border bg-muted/60 px-2.5 py-1.5 text-left font-medium text-foreground"
      >
        {children}
      </th>
    );
  },
  td({ children, node }) {
    return (
      <td
        data-line={sourceLine(node)}
        className="border-b border-border/60 px-2.5 py-1.5 align-top"
      >
        {children}
      </td>
    );
  },
};

const REMARK_PLUGINS = [remarkGfm];

function MarkdownMessageComponent({ text }: { text: string }) {
  return (
    <div className="markdown-body text-sm">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

export const MarkdownMessage = memo(MarkdownMessageComponent);
