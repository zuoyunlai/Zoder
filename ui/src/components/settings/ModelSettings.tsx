import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Cpu, Plus, Trash2 } from "lucide-react";
import { PROVIDERS } from "../../providers";

interface ModelEntry {
  name: string;
  context_limit?: number | null;
}

interface ModelRow {
  name: string;
  contextLimit: string;
}

export interface ModelSettingsProps {
  onOpenAccount?: () => void;
}

export function ModelSettings({ onOpenAccount }: ModelSettingsProps) {
  const [provider, setProvider] = useState(PROVIDERS[0].shortName);
  const [rows, setRows] = useState<ModelRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setMessage(null);
    void invoke<ModelEntry[]>("list_provider_models", { provider })
      .then((models) => {
        if (cancelled) return;
        setRows(
          models.map((model) => ({
            name: model.name,
            contextLimit: model.context_limit
              ? String(model.context_limit)
              : "",
          })),
        );
      })
      .catch((loadError) => {
        if (!cancelled) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : String(loadError),
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [provider]);

  if (!isTauri()) {
    return (
      <p className="text-sm text-muted-foreground">
        浏览器模式无法编辑模型配置，请在桌面端操作。
      </p>
    );
  }

  function updateRow(index: number, patch: Partial<ModelRow>) {
    setRows((previous) =>
      previous.map((row, current) =>
        current === index ? { ...row, ...patch } : row,
      ),
    );
  }

  async function save() {
    const models = rows.map((row) => {
      const limit = row.contextLimit.trim();
      return {
        name: row.name.trim(),
        context_limit: limit ? Number(limit) : null,
      };
    });
    if (models.some((model) => !model.name)) {
      setMessage(null);
      setError("模型名称不能为空");
      return;
    }
    if (
      models.some(
        (model) =>
          model.context_limit !== null &&
          (!Number.isFinite(model.context_limit) || model.context_limit <= 0),
      )
    ) {
      setMessage(null);
      setError("上下文上限必须是正整数");
      return;
    }
    try {
      await invoke("save_provider_models", { provider, models });
      setError(null);
      setMessage("已保存，重启应用后生效");
    } catch (saveError) {
      setMessage(null);
      setError(
        saveError instanceof Error ? saveError.message : String(saveError),
      );
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Cpu className="h-4 w-4 text-muted-foreground" />
          模型列表
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          选择 Provider 后编辑其可用模型；模型名称必须与平台 API
          一致，保存后重启应用生效。API Key 请在“账号与密钥”中配置。
        </p>
        {onOpenAccount ? (
          <button
            type="button"
            onClick={onOpenAccount}
            className="mt-2 rounded-md border border-border px-3 py-1.5 text-xs"
          >
            去配置 API Key
          </button>
        ) : null}
      </div>

      <label
        htmlFor="model-provider"
        className="block text-sm font-medium"
      >
        Provider
      </label>
      <select
        id="model-provider"
        value={provider}
        onChange={(event) => setProvider(event.target.value)}
        className="w-full max-w-sm rounded-md border border-input bg-background p-2 text-sm"
      >
        {PROVIDERS.map((item) => (
          <option key={item.shortName} value={item.shortName}>
            {item.displayName}
          </option>
        ))}
      </select>

      {loading ? (
        <p className="text-xs text-muted-foreground">加载中…</p>
      ) : (
        <div className="space-y-2">
          {rows.map((row, index) => (
            <div key={index} className="flex flex-wrap gap-2">
              <input
                aria-label={`模型名称 ${index + 1}`}
                value={row.name}
                onChange={(event) =>
                  updateRow(index, { name: event.target.value })
                }
                placeholder="模型名称"
                className="min-w-40 flex-1 rounded-md border border-input bg-background p-2 text-sm"
              />
              <input
                aria-label={`上下文上限 ${index + 1}`}
                value={row.contextLimit}
                onChange={(event) =>
                  updateRow(index, { contextLimit: event.target.value })
                }
                placeholder="上下文上限（tokens）"
                inputMode="numeric"
                className="w-40 rounded-md border border-input bg-background p-2 text-sm"
              />
              <button
                type="button"
                aria-label={`删除模型 ${index + 1}`}
                title="删除模型"
                onClick={() =>
                  setRows((previous) =>
                    previous.filter((_, current) => current !== index),
                  )
                }
                className="rounded-md border border-border px-2 text-muted-foreground hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              setRows((previous) => [
                ...previous,
                { name: "", contextLimit: "" },
              ])
            }
            className="flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm"
          >
            <Plus className="h-4 w-4" />
            添加模型
          </button>
        </div>
      )}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="text-sm text-muted-foreground">{message}</p>
      ) : null}

      <button
        type="button"
        onClick={() => void save()}
        className="rounded-md bg-primary px-4 py-1.5 text-sm text-primary-foreground"
      >
        保存模型
      </button>
    </div>
  );
}
