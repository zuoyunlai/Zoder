import { useEffect, useRef, useState } from "react";
import type { CreateElicitationRequest } from "@agentclientprotocol/sdk";
import { useT } from "../i18n";
import { useShortcutScope } from "../shortcuts/ShortcutProvider";

interface LooseProperty {
  type?: string;
  title?: string | null;
  description?: string | null;
  default?: unknown;
  enum?: string[];
  oneOf?: Array<{ const: string; title: string }>;
  items?: { type?: string; enum?: string[] };
  format?: string;
  minLength?: number;
  maxLength?: number;
}

interface LooseSchema {
  title?: string | null;
  description?: string | null;
  properties?: Record<string, LooseProperty>;
  required?: string[] | null;
}

export interface ElicitationDialogProps {
  request: CreateElicitationRequest;
  index?: number;
  total?: number;
  onSubmit: (content: Record<string, unknown>) => void;
  onDecline: () => void;
  onCancel: () => void;
}

function initialValues(schema: LooseSchema): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [name, property] of Object.entries(schema.properties ?? {})) {
    if (property.default !== undefined && property.default !== null) {
      values[name] = property.default;
    } else if (property.type === "boolean") {
      values[name] = false;
    } else if (property.type === "array") {
      values[name] = [];
    }
  }
  return values;
}

function isSupported(property: LooseProperty): boolean {
  switch (property.type) {
    case "string":
    case "number":
    case "integer":
    case "boolean":
      return true;
    case "array":
      return property.items?.type === "string" && !!property.items.enum;
    default:
      return false;
  }
}

function isMultiline(property: LooseProperty): boolean {
  return property.format === "multiline" || property.format === "textarea";
}

function stringHint(
  property: LooseProperty,
  t: (text: string, params?: Record<string, string | number>) => string,
): string | null {
  if (property.format === "date") return t("格式：YYYY-MM-DD");
  if (property.format === "date-time") return t("格式：YYYY-MM-DD HH:mm");
  if (property.minLength != null && property.maxLength != null) {
    return t("长度 {min}–{max} 个字符", {
      min: property.minLength,
      max: property.maxLength,
    });
  }
  if (property.minLength != null) {
    return t("不少于 {min} 个字符", { min: property.minLength });
  }
  if (property.maxLength != null) {
    return t("不超过 {max} 个字符", { max: property.maxLength });
  }
  return null;
}

export function ElicitationDialog({
  request,
  index,
  total,
  onSubmit,
  onDecline,
  onCancel,
}: ElicitationDialogProps) {
  const t = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  useShortcutScope("dialog", { onEscape: onCancel });
  const isForm = request.mode === "form";
  const schema: LooseSchema = isForm
    ? (((request as { requestedSchema?: LooseSchema }).requestedSchema ??
        {}) as LooseSchema)
    : {};
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    initialValues(schema),
  );
  // Audit C14: the dialog is reused for the next queued request; without a
  // reset, the previous form's answers pre-filled a different elicitation.
  useEffect(() => {
    setValues(initialValues(schema));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- schema derives from request
  }, [request]);

  useEffect(() => {
    openerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      opener?.focus?.();
    };
  }, []);

  useEffect(() => {
    dialogRef.current?.focus();
  }, [request]);

  function setValue(name: string, value: unknown) {
    setValues((previous) => ({ ...previous, [name]: value }));
  }

  const entries = Object.entries(schema.properties ?? {});
  const unsupported = entries.filter(([, property]) => !isSupported(property));
  const missing = (schema.required ?? []).filter((name) => {
    const value = values[name];
    if (value === undefined || value === null) return true;
    if (typeof value === "string") return value.trim() === "";
    if (Array.isArray(value)) return value.length === 0;
    return false;
  });
  const canSubmit = isForm && unsupported.length === 0 && missing.length === 0;

  function submit() {
    const content: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined || value === "") continue;
      content[name] = value;
    }
    onSubmit(content);
  }

  return (
    <div className="app-overlay fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-label={t("需要补充信息")}
        ref={dialogRef}
        tabIndex={-1}
        className="app-dialog w-[32rem] max-w-full rounded-2xl p-4"
      >
        <h2 className="text-sm font-medium">
          {schema.title ? t(schema.title) : t("需要补充信息")}
        </h2>
        {total && total > 1 ? (
          <p className="mt-1 text-[11px] text-muted-foreground">
            {t("第 {index} 个，共 {total} 个", { index: index ?? 1, total })}
          </p>
        ) : null}
        <p className="mt-2 text-sm whitespace-pre-wrap">{request.message}</p>
        {schema.description ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {schema.description}
          </p>
        ) : null}

        {!isForm ? (
          <p className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            {t("该表单需要在浏览器中完成，当前版本暂不支持")}
          </p>
        ) : (
          <div className="mt-3 space-y-3">
            {entries.map(([name, property]) => {
              const label = property.title ?? name;
              const value = values[name];
              if (!isSupported(property)) {
                return (
                  <p
                    key={name}
                    className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
                  >
                    {t("不支持的表单类型：{type}", {
                      type: property.type ?? "unknown",
                    })}
                  </p>
                );
              }
              const options =
                property.enum ??
                property.oneOf?.map((option) => option.const) ??
                null;
              const optionLabel = (option: string) =>
                property.oneOf?.find((item) => item.const === option)?.title ??
                option;
              const hint = stringHint(property, t);
              return (
                <label key={name} className="block text-xs">
                  <span className="mb-1 block text-muted-foreground">
                    {label}
                    {(schema.required ?? []).includes(name) ? " *" : ""}
                  </span>
                  {property.type === "string" && options ? (
                    <select
                      aria-label={label}
                      value={typeof value === "string" ? value : ""}
                      onChange={(event) =>
                        setValue(name, event.target.value || undefined)
                      }
                      className="w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
                    >
                      <option value="">{t("请选择…")}</option>
                      {options.map((option) => (
                        <option key={option} value={option}>
                          {optionLabel(option)}
                        </option>
                      ))}
                    </select>
                  ) : property.type === "string" && isMultiline(property) ? (
                    <textarea
                      aria-label={label}
                      value={typeof value === "string" ? value : ""}
                      onChange={(event) => setValue(name, event.target.value)}
                      rows={3}
                      minLength={property.minLength}
                      maxLength={property.maxLength}
                      className="w-full resize-y rounded-md border border-input bg-background px-2 py-1 text-sm"
                    />
                  ) : property.type === "string" &&
                    (property.format === "date" ||
                      property.format === "date-time") ? (
                    <input
                      aria-label={label}
                      type={
                        property.format === "date" ? "date" : "datetime-local"
                      }
                      value={typeof value === "string" ? value : ""}
                      onChange={(event) => setValue(name, event.target.value)}
                      className="w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
                    />
                  ) : property.type === "string" ? (
                    <input
                      aria-label={label}
                      value={typeof value === "string" ? value : ""}
                      onChange={(event) => setValue(name, event.target.value)}
                      minLength={property.minLength}
                      maxLength={property.maxLength}
                      className="w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
                    />
                  ) : property.type === "boolean" ? (
                    <input
                      type="checkbox"
                      aria-label={label}
                      checked={value === true}
                      onChange={(event) =>
                        setValue(name, event.target.checked)
                      }
                    />
                  ) : property.type === "number" ||
                    property.type === "integer" ? (
                    <input
                      type="number"
                      aria-label={label}
                      value={value === undefined ? "" : String(value)}
                      onChange={(event) =>
                        setValue(
                          name,
                          event.target.value === ""
                            ? undefined
                            : Number(event.target.value),
                        )
                      }
                      className="w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
                    />
                  ) : property.type === "array" ? (
                    <span className="flex flex-wrap gap-3">
                      {(property.items?.enum ?? []).map((option) => (
                        <label
                          key={option}
                          className="flex items-center gap-1 text-sm"
                        >
                          <input
                            type="checkbox"
                            aria-label={option}
                            checked={
                              Array.isArray(value) && value.includes(option)
                            }
                            onChange={(event) => {
                              const selected = Array.isArray(value)
                                ? value.filter(
                                    (item) => typeof item === "string",
                                  )
                                : [];
                              setValue(
                                name,
                                event.target.checked
                                  ? [...selected, option]
                                  : selected.filter((item) => item !== option),
                              );
                            }}
                          />
                          {option}
                        </label>
                      ))}
                    </span>
                  ) : null}
                  {property.description ? (
                    <span className="mt-0.5 block text-[11px] text-muted-foreground">
                      {property.description}
                    </span>
                  ) : null}
                  {hint ? (
                    <span className="mt-0.5 block text-[11px] text-muted-foreground">
                      {hint}
                    </span>
                  ) : null}
                </label>
              );
            })}
          </div>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border border-border px-3 py-1 text-xs"
          >
            {t("取消")}
          </button>
          <button
            type="button"
            onClick={onDecline}
            className="rounded-md border border-border px-3 py-1 text-xs"
          >
            {t("拒绝")}
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!canSubmit}
            className="rounded-md bg-primary px-3 py-1 text-xs text-primary-foreground disabled:opacity-50"
          >
            {t("提交")}
          </button>
        </div>
      </div>
    </div>
  );
}
