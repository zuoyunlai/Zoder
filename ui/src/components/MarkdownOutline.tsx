import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useT } from "../i18n";
import {
  parseMarkdownSections,
  type MarkdownSection,
} from "../markdownSections";

export interface MarkdownOutlineProps {
  path: string;
  content: string;
  onSelect: (line: number) => void;
  onAttach: (section: MarkdownSection) => void;
}

export function MarkdownOutline({
  content,
  onSelect,
  onAttach,
}: MarkdownOutlineProps) {
  const t = useT();
  const [open, setOpen] = useState(true);
  const sections = useMemo(() => parseMarkdownSections(content), [content]);

  if (sections.length === 0) return null;

  return (
    <div className="border-b border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-1.5 px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
      >
        {open ? (
          <ChevronDown className="h-3.5 w-3.5" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5" />
        )}
        <span className="font-medium">{t("Markdown 大纲")}</span>
        <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground">
          {sections.length}
        </span>
      </button>
      {open ? (
        <ul className="max-h-48 overflow-auto pb-1">
          {sections.map((section) => (
            <li
              key={section.id}
              className="group flex items-center gap-1 pr-2 hover:bg-accent"
              style={{ paddingLeft: `${(section.level - 1) * 12}px` }}
            >
              <button
                type="button"
                aria-label={section.title}
                onClick={() => onSelect(section.line)}
                title={section.breadcrumb.join(" › ")}
                className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1 text-left text-xs"
              >
                <span className="w-8 shrink-0 text-right font-mono text-[10px] text-muted-foreground">
                  {section.line}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {section.title}
                </span>
              </button>
              <button
                type="button"
                aria-label={t("添加本节")}
                title={t("添加本节")}
                onClick={() => onAttach(section)}
                className="rounded p-0.5 text-muted-foreground opacity-0 hover:text-foreground focus:opacity-100 group-hover:opacity-100"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
