import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { startDictation, type DictationRecorder } from "../dictation";
import { errorMessage } from "../errors";
import { useAppStore } from "../state/store";
import { scopedSessionKey } from "../sessionKeys";

export interface DictationState {
  recording: boolean;
  busy: boolean;
  message: string | null;
}

export function useDictation(
  currentId: string | null,
  setDrafts: Dispatch<SetStateAction<Record<string, string>>>,
  backendId?: string,
) {
  const [dictation, setDictation] = useState<DictationState>({
    recording: false,
    busy: false,
    message: null,
  });
  const dictationRecorder = useRef<DictationRecorder | null>(null);
  const dictationSession = useRef<string | null>(null);

  useEffect(() => {
    const recorder = dictationRecorder.current;
    if (!recorder || dictationSession.current === currentId) return;
    dictationRecorder.current = null;
    dictationSession.current = null;
    setDictation({ recording: false, busy: false, message: null });
    void recorder.stop().catch(() => {});
  }, [currentId]);

  async function toggleDictation() {
    if (dictationRecorder.current) {
      const recorder = dictationRecorder.current;
      const sessionId = dictationSession.current;
      dictationRecorder.current = null;
      dictationSession.current = null;
      setDictation({ recording: false, busy: true, message: null });
      try {
        const audio = await recorder.stop();
        const text = await useAppStore
          .getState()
          .transcribeAudio(audio.base64, audio.mimeType);
        if (
          text.trim() &&
          sessionId &&
          useAppStore.getState().currentId === sessionId
        ) {
          const key = scopedSessionKey(sessionId, backendId);
          setDrafts((previous) => ({
            ...previous,
            [key]: `${previous[key] ?? ""}${text}`,
          }));
        }
        setDictation({ recording: false, busy: false, message: null });
      } catch (error) {
        setDictation({
          recording: false,
          busy: false,
          message: errorMessage(error),
        });
      }
      return;
    }

    const sessionId = useAppStore.getState().currentId;
    if (!sessionId) {
      setDictation({
        recording: false,
        busy: false,
        message: "请先选择会话",
      });
      return;
    }
    setDictation({ recording: false, busy: true, message: null });
    try {
      const availability = await useAppStore
        .getState()
        .dictationAvailability();
      if (!availability.ready) {
        setDictation({
          recording: false,
          busy: false,
          message: availability.message,
        });
        return;
      }
      const recorder = await startDictation();
      if (useAppStore.getState().currentId !== sessionId) {
        void recorder.stop().catch(() => {});
        setDictation({ recording: false, busy: false, message: null });
        return;
      }
      dictationRecorder.current = recorder;
      dictationSession.current = sessionId;
      setDictation({ recording: true, busy: false, message: null });
    } catch (error) {
      dictationRecorder.current = null;
      dictationSession.current = null;
      setDictation({
        recording: false,
        busy: false,
        message: errorMessage(error),
      });
    }
  }

  return { dictation, toggleDictation };
}
