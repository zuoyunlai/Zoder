import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { KeyRound } from "lucide-react";
import { useT } from "../../i18n";
import { useShortcutScope } from "../../shortcuts/ShortcutProvider";
import { errorText as errorMessage } from "../../errors";
import { saveLastModel, saveLastProvider } from "../../providers";
import { reloadAfterProviderChange } from "../../providerReload";
import { openExampleWorkspace } from "../../examples";
import { useAppStore } from "../../state/store";

interface SetupProvider {
  id: string;
  file: string;
  displayName: string;
  baseUrl: string;
  hasKey: boolean;
  models: Array<{ name: string }>;
}

type Step = "provider" | "model" | "workspace";

export interface FirstRunSetupProps {
  open: boolean;
  onClose: () => void;
  onOpenExample?: () => void;
}

/**
 * First-run provider setup guide (differentiation-visibility FR-006): choose a
 * provider, enter its key, test the connection, pick a default model and open a
 * workspace. Every step is skippable; nothing is sent to the model and no
 * session is created automatically.
 */
export function FirstRunSetup({
  open,
  onClose,
  onOpenExample,
}: FirstRunSetupProps) {
  const t = useT();
  const [step, setStep] = useState<Step>("provider");
  const [providers, setProviders] = useState<SetupProvider[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState("");
  const [testing, setTesting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useShortcutScope("dialog", {
    onEscape: onClose,
    isEnabled: () => open,
  });

  useEffect(() => {
    if (!open) return;
    setStep("provider");
    setKeyInput("");
    setModels([]);
    setSelectedModel("");
    setStatus(null);
    setError(null);
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    primaryRef.current?.focus();
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      opener?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open || !isTauri()) return;
    let cancelled = false;
    void invoke<SetupProvider[]>("list_model_providers")
      .then((list) => {
        if (cancelled) return;
        const next = Array.isArray(list) ? list : [];
        setProviders(next);
        const preferred =
          next.find((provider) => provider.hasKey) ?? next[0];
        if (preferred) {
          setSelectedId(preferred.id);
          setModels(preferred.models.map((model) => model.name));
          setSelectedModel(preferred.models[0]?.name ?? "");
        }
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open) return null;

  const selected = providers.find((provider) => provider.id === selectedId);

  function chooseProvider(id: string) {
    setSelectedId(id);
    const provider = providers.find((item) => item.id === id);
    setModels(provider?.models.map((model) => model.name) ?? []);
    setSelectedModel(provider?.models[0]?.name ?? "");
    setStatus(null);
    setError(null);
  }

  async function testConnection() {
    if (!selected) return;
    setTesting(true);
    setError(null);
    setStatus(null);
    try {
      const fetched = await invoke<Array<{ id: string }>>(
        "fetch_provider_models",
        {
          baseUrl: selected.baseUrl,
          key: keyInput.trim() || null,
          providerId: selected.id,
          file: selected.file,
        },
      );
      const names = Array.isArray(fetched)
        ? fetched.map((model) => model.id)
        : [];
      if (names.length > 0) {
        setModels(names);
        if (!names.includes(selectedModel)) setSelectedModel(names[0]);
      }
      setStatus(t("连接成功，返回 {count} 个模型", { count: names.length }));
    } catch (cause) {
      setError(t("连接失败：{message}", { message: errorMessage(cause) }));
    } finally {
      setTesting(false);
    }
  }

  async function saveProviderAndContinue() {
    if (!selected) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const key = keyInput.trim();
      if (key) {
        await invoke("set_model_provider_key", {
          id: selected.id,
          key,
          file: selected.file,
        });
        await reloadAfterProviderChange();
      }
      if (models.length === 0) {
        setModels(selected.models.map((model) => model.name));
        setSelectedModel(selected.models[0]?.name ?? "");
      }
      setStep("model");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function confirmModel() {
    if (selected) saveLastProvider(selected.id);
    if (selected && selectedModel) saveLastModel(selected.id, selectedModel);
    setStep("workspace");
  }

  async function chooseWorkspace() {
    setError(null);
    try {
      const picked = await invoke<string | null>("pick_workspace_folder");
      if (!picked) return;
      const store = useAppStore as unknown as {
        getState?: () => { setWorkspace?: (path: string) => Promise<void> };
      };
      const setWorkspace = store.getState?.()?.setWorkspace;
      if (setWorkspace) {
        onClose();
        await setWorkspace(picked);
      } else {
        onClose();
      }
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  async function openExample() {
    if (onOpenExample) {
      onOpenExample();
      return;
    }
    try {
      onClose();
      await openExampleWorkspace();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  return (
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="first-run-title"
        className="app-dialog max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl p-6"
      >
        <div className="flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-primary" />
          <h2 id="first-run-title" className="text-lg font-semibold">
            {t("首次使用配置")}
          </h2>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("第 {step} 步，共 3 步", {
            step: step === "provider" ? 1 : step === "model" ? 2 : 3,
          })}
        </p>

        {step === "provider" ? (
          <div className="mt-4 space-y-3 text-sm">
            <label className="block">
              <span className="block font-medium">
                {t("选择模型供应商")}
              </span>
              <select
                aria-label={t("选择模型供应商")}
                value={selectedId}
                onChange={(event) => chooseProvider(event.target.value)}
                className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5"
              >
                {providers.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.displayName}
                  </option>
                ))}
              </select>
            </label>
            {selected ? (
              <p className="text-xs text-muted-foreground">
                {selected.hasKey ? t("已保存密钥") : t("未保存密钥")}
              </p>
            ) : null}
            <label className="block">
              <span className="block font-medium">{t("API 密钥")}</span>
              <input
                type="password"
                value={keyInput}
                onChange={(event) => setKeyInput(event.target.value)}
                placeholder={t("输入 API 密钥（可跳过，稍后在设置中填写）")}
                className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5"
              />
            </label>
            <p className="text-xs text-muted-foreground">
              {t("将写入 Windows 凭据管理器；保存后自动重连内置后端生效。")}
            </p>
            {status ? (
              <p role="status" className="text-xs text-muted-foreground">
                {status}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={!selected || testing}
                onClick={() => void testConnection()}
                className="rounded-md border border-border px-3 py-1.5"
              >
                {testing ? t("测试中…") : t("测试连接")}
              </button>
              <button
                ref={primaryRef}
                type="button"
                disabled={!selected || busy}
                onClick={() => void saveProviderAndContinue()}
                className="rounded-md border border-primary/60 bg-primary/10 px-3 py-1.5"
              >
                {t("保存并继续")}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-border px-3 py-1.5"
              >
                {t("稍后配置")}
              </button>
            </div>
          </div>
        ) : null}

        {step === "model" ? (
          <div className="mt-4 space-y-3 text-sm">
            <p className="font-medium">{t("选择默认模型")}</p>
            {models.length > 0 ? (
              <fieldset className="space-y-1">
                <legend className="sr-only">{t("选择默认模型")}</legend>
                {models.map((name) => (
                  <label key={name} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="first-run-model"
                      checked={selectedModel === name}
                      onChange={() => setSelectedModel(name)}
                    />
                    <span>{name}</span>
                  </label>
                ))}
              </fieldset>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("暂无可用模型，可稍后在设置中填写。")}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                ref={primaryRef}
                type="button"
                disabled={models.length > 0 && !selectedModel}
                onClick={confirmModel}
                className="rounded-md border border-primary/60 bg-primary/10 px-3 py-1.5"
              >
                {models.length > 0 ? t("设为默认并继续") : t("跳过")}
              </button>
            </div>
          </div>
        ) : null}

        {step === "workspace" ? (
          <div className="mt-4 space-y-3 text-sm">
            <p className="font-medium">{t("打开工作区")}</p>
            <p className="text-xs text-muted-foreground">
              {t(
                "选择已有文件夹，或先打开示例工作区完成一次 3 分钟任务。",
              )}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                ref={primaryRef}
                type="button"
                onClick={() => void chooseWorkspace()}
                className="rounded-md border border-primary/60 bg-primary/10 px-3 py-1.5"
              >
                {t("选择工作区并打开")}
              </button>
              <button
                type="button"
                onClick={() => void openExample()}
                className="rounded-md border border-border px-3 py-1.5"
              >
                {t("打开示例工作区")}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-border px-3 py-1.5"
              >
                {t("完成")}
              </button>
            </div>
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="mt-3 text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </section>
    </div>
  );
}
