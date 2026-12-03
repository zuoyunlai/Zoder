import type { PermissionOption } from "@agentclientprotocol/sdk";

export interface PermissionDialogProps {
  permission: { title: string; options: PermissionOption[] };
  onAllow: (optionId: string) => void;
  onReject: () => void;
}

export function PermissionDialog({
  permission,
  onAllow,
  onReject,
}: PermissionDialogProps) {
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
        <h2 id="permission-dialog-title" className="text-lg font-semibold">
          需要审批
        </h2>
        <p className="mt-2 break-words text-sm text-muted-foreground">
          {permission.title}
        </p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {permission.options.map((option) => (
            <button
              key={option.optionId}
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
