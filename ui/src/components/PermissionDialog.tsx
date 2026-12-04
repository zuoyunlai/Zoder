import { useEffect, useRef } from "react";
import type { PermissionOption } from "@agentclientprotocol/sdk";

export interface PermissionDialogProps {
  permission: {
    title: string;
    options: PermissionOption[];
    kind?: string;
    details?: string;
    description?: string;
  };
  onAllow: (optionId: string) => void;
  onReject: () => void;
}

export function PermissionDialog({
  permission,
  onAllow,
  onReject,
}: PermissionDialogProps) {
  const firstAllow = useRef<HTMLButtonElement | null>(null);
  const firstAllowIndex = permission.options.findIndex(
    (option) =>
      option.kind !== "reject_once" && option.kind !== "reject_always",
  );

  useEffect(() => {
    firstAllow.current?.focus();
  }, [permission]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="permission-dialog-title"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") onReject();
        }}
        className="w-full max-w-md rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xl"
      >
        <div className="flex items-center gap-2">
          <h2 id="permission-dialog-title" className="text-lg font-semibold">
            需要审批
          </h2>
          {permission.kind ? (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              {permission.kind}
            </span>
          ) : null}
        </div>
        <p className="mt-2 break-words text-sm text-muted-foreground">
          {permission.title}
        </p>
        {permission.description ? (
          <p className="mt-2 rounded-md bg-muted px-3 py-2 text-sm text-foreground">
            {permission.description}
          </p>
        ) : null}
        {permission.details ? (
          <pre className="mt-3 max-h-40 overflow-auto rounded-md border border-border bg-background p-2 font-mono text-xs whitespace-pre-wrap">
            {permission.details}
          </pre>
        ) : null}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {permission.options.map((option, index) => (
            <button
              key={option.optionId}
              ref={index === firstAllowIndex ? firstAllow : undefined}
              type="button"
              onClick={() =>
                option.kind === "reject_once" ||
                option.kind === "reject_always"
                  ? onReject()
                  : onAllow(option.optionId)
              }
              className="rounded-md border border-border px-3 py-1.5 text-sm"
            >
              {option.name}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
