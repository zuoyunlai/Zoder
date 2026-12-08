import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { parseLedger, type Ledger } from "./ledger";
import { useT } from "./i18n";

export const LEDGER_PATH = ".zoder/sdd/ledger.json";

export function useLedger(workspace: string | null, revision = 0) {
  const t = useT();
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    if (!workspace) {
      setLedger(null);
      return;
    }
    invoke<string>("read_workspace_file", {
      workspace,
      relative: LEDGER_PATH,
    })
      .then((text) => {
        if (cancelled) return;
        const parsed = parseLedger(text);
        setLedger(parsed);
        if (!parsed) setError(t("账本格式无法解析"));
      })
      .catch((loadError) => {
        if (cancelled) return;
        setLedger(null);
        const message =
          loadError instanceof Error ? loadError.message : String(loadError);
        if (!/not found|no such file|不存在/i.test(message)) {
          setError(message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, revision]);

  return { ledger, error };
}
