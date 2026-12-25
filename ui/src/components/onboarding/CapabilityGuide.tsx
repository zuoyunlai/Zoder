import { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { useT } from "../../i18n";
import { useShortcutScope } from "../../shortcuts/ShortcutProvider";
import { errorText as errorMessage } from "../../errors";
import {
  isFeatureEnabled,
  setFeatureEnabled,
  syncFeatureFlagsToBackend,
  useFeature,
} from "../../features";
import {
  PROTECTION_MATRIX_KINDS,
  formatProtectionLines,
  protectionLines,
} from "../BackendProtectionNotice";
import { bundledContractHandshake } from "../../backendContract";

export interface CapabilityGuideProps {
  open: boolean;
  onClose: () => void;
  onConfigure: () => void;
  onOpenExample?: () => void;
}

const RECOMMENDED = [
  "ExternalBackend",
  "MultiBackend",
  "SharedLibrary",
] as const;

/**
 * Capability discovery guide (differentiation-visibility FR-001). It explains
 * the differentiating capabilities, shows their current state and the
 * protection matrix, and offers "open settings" / "later" with equal weight.
 * It never starts a process, sends a network request or writes backend config;
 * enabling recommended switches only updates the local feature flags.
 */
export function CapabilityGuide({
  open,
  onClose,
  onConfigure,
  onOpenExample,
}: CapabilityGuideProps) {
  const t = useT();
  const multiBackend = useFeature("MultiBackend");
  const sharedLibrary = useFeature("SharedLibrary");
  const externalBackend = useFeature("ExternalBackend");
  const zoderMcp = useFeature("ZoderMcp");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const firstActionRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useShortcutScope("dialog", {
    onEscape: onClose,
    isEnabled: () => open,
  });

  useEffect(() => {
    if (!open) return;
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    firstActionRef.current?.focus();
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      opener?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  const status = (enabled: boolean) => (enabled ? "已开启" : "已关闭");
  const recommendedOn = externalBackend && multiBackend && sharedLibrary;

  async function enableRecommended() {
    setError(null);
    setBusy(true);
    try {
      for (const id of RECOMMENDED) {
        if (!isFeatureEnabled(id)) setFeatureEnabled(id, true);
      }
      await syncFeatureFlagsToBackend();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="capability-guide-title"
        className="app-dialog max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl p-6"
      >
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-primary" />
          <h2 id="capability-guide-title" className="text-lg font-semibold">
            {t("认识 Zoder 的差异化能力")}
          </h2>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          {t(
            "默认路径上可见的能力与保障范围。选择稍后再说也会记住，之后可在设置中随时调整。",
          )}
        </p>

        <ul className="mt-4 space-y-2 text-sm">
          <li>
            <span className="font-medium">{t("多后端并发")}</span>
            <span className="ml-2 text-xs text-muted-foreground">
              {t(status(multiBackend))}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "在同一个工作区并行使用 goose（内置）与已发现的外部后端，线程各自绑定后端。",
              )}
            </span>
          </li>
          <li>
            <span className="font-medium">{t("共享资产库")}</span>
            <span className="ml-2 text-xs text-muted-foreground">
              {t(status(sharedLibrary))}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "MCP 与技能集中登记，按后端授权或投影，凭据只存系统凭据管理器。",
              )}
            </span>
          </li>
          <li>
            <span className="font-medium">{t("Zoder MCP 协作")}</span>
            <span className="ml-2 text-xs text-muted-foreground">
              {t(status(zoderMcp))}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "按需开启：把子任务委派给其他后端，支持并行扇出与审批冒泡。",
              )}
            </span>
          </li>
          <li>
            <span className="font-medium">{t("保护与信任")}</span>
            <span className="ml-2 text-xs text-muted-foreground">
              {t(status(true))}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t(
                "工作区信任、命令审批、工具输出脱敏与密钥代理；下方矩阵列出三类后端的保障范围。",
              )}
            </span>
          </li>
        </ul>

        <div className="mt-4 rounded-md border border-border bg-muted/30 p-3">
          <h3 className="text-sm font-medium">{t("保护矩阵")}</h3>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {PROTECTION_MATRIX_KINDS.map(({ kind, label }) => (
              <div key={kind}>
                <p className="text-xs font-medium">{t(label)}</p>
                <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                  {formatProtectionLines(
                    protectionLines(
                      kind,
                      kind === "bundled" ? bundledContractHandshake() : null,
                    ),
                    t,
                  ).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>

        {error ? (
          <p role="alert" className="mt-3 text-xs text-destructive">
            {error}
          </p>
        ) : null}

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          {!recommendedOn ? (
            <button
              ref={firstActionRef}
              type="button"
              disabled={busy}
              onClick={() => void enableRecommended()}
              className="rounded-md border border-primary/60 bg-primary/10 px-3 py-1.5 text-sm"
            >
              {t("启用推荐能力")}
            </button>
          ) : null}
          <button
            ref={recommendedOn ? firstActionRef : undefined}
            type="button"
            onClick={onConfigure}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          >
            {t("前往配置")}
          </button>
          {onOpenExample ? (
            <button
              type="button"
              onClick={onOpenExample}
              className="rounded-md border border-border px-3 py-1.5 text-sm"
            >
              {t("打开示例工作区")}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border px-3 py-1.5 text-sm"
          >
            {t("稍后再说")}
          </button>
        </div>
      </section>
    </div>
  );
}
