import { useCallback, useEffect, useRef, useState } from "react";
import type { PromptAttachment } from "../attachments";
import {
  hydrateDrafts,
  loadDrafts,
  saveDrafts,
  scheduleRemoteDraftSave,
} from "../drafts";
import { useT } from "../i18n";
import { useAppStore } from "../state/store";
import { BUNDLED_BACKEND_ID } from "../workspace";
import { scopedSessionKey } from "../sessionKeys";

export function useDrafts() {
  const t = useT();
  const [drafts, setDrafts] = useState<Record<string, string>>(loadDrafts);
  const [attachmentsBySession, setAttachmentsBySession] = useState<
    Record<string, PromptAttachment[]>
  >({});
  const draftNotice = useRef<string | null>(null);

  function notifyDraftNotice(message: string) {
    if (draftNotice.current === message) return;
    draftNotice.current = message;
    useAppStore.setState({ notice: message });
  }

  const updateSessionAttachments = useCallback(
    (items: PromptAttachment[]) => {
      const state = useAppStore.getState();
      const sessionId = state.currentId;
      if (!sessionId) return;
      const key = scopedSessionKey(
        sessionId,
        state.backendStatus?.activeId ?? BUNDLED_BACKEND_ID,
      );
      setAttachmentsBySession((previous) => ({
        ...previous,
        [key]: items,
      }));
    },
    [],
  );

  useEffect(() => {
    const { dropped } = saveDrafts(drafts);
    if (dropped > 0) {
      notifyDraftNotice(t("草稿总长度超过上限，较早的草稿未保存"));
    }
    scheduleRemoteDraftSave(
      { drafts, attachments: attachmentsBySession },
      {
        onAdopt: (adopted) => {
          setDrafts((previous) => {
            const next = { ...previous };
            for (const [sessionId, value] of Object.entries(adopted)) {
              next[sessionId] = value.text;
            }
            return next;
          });
          setAttachmentsBySession((previous) => {
            const next = { ...previous };
            for (const [sessionId, value] of Object.entries(adopted)) {
              next[sessionId] = value.attachments;
            }
            return next;
          });
        },
        onError: (message) => {
          notifyDraftNotice(t("草稿保存失败：{message}", { message }));
        },
      },
    );
    // Language changes must not reschedule the debounced save.
  }, [drafts, attachmentsBySession]);

  useEffect(() => {
    let cancelled = false;
    void hydrateDrafts().then((merged) => {
      if (cancelled) return;
      setDrafts(merged.drafts);
      setAttachmentsBySession(merged.attachments);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return { drafts, setDrafts, attachmentsBySession, updateSessionAttachments };
}
