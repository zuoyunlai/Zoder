import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { remoteBrowseProfileId } from "../remoteStatus";
import { useAppStore } from "../state/store";
import type { DirListing } from "../workspace";
import {
  isMediaKind,
  loadPreviewForFile,
  releaseWorkspaceHtml,
  releaseWorkspaceMedia,
  type FileMeta,
} from "../filePreview/registry";
import { preloadNeighborPreviews } from "../filePreview/neighbors";

export interface FilePreviewState {
  fileContent: string | null;
  setFileContent: (content: string | null) => void;
  fileImage: string | null;
  fileUrl: string | null;
  fileMeta: FileMeta | null;
  fileError: string | null;
}

export function useFilePreview(
  selectedFile: string | null,
  workspace: string,
  fileEpoch: number,
  listDir: (path: string) => Promise<DirListing>,
): FilePreviewState {
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [fileImage, setFileImage] = useState<string | null>(null);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [fileMeta, setFileMeta] = useState<FileMeta | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const mediaActiveRef = useRef(false);
  const htmlActiveRef = useRef(false);

  useEffect(() => {
    if (!selectedFile || !isTauri()) {
      setFileContent(null);
      setFileImage(null);
      setFileUrl(null);
      setFileMeta(null);
      setFileError(null);
      if (mediaActiveRef.current) {
        mediaActiveRef.current = false;
        void releaseWorkspaceMedia().catch(() => {});
      }
      if (htmlActiveRef.current) {
        htmlActiveRef.current = false;
        void releaseWorkspaceHtml().catch(() => {});
      }
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setFileContent(null);
    setFileImage(null);
    setFileUrl(null);
    setFileMeta(null);
    setFileError(null);
    // Captured once so the read and its failure path agree on which filesystem the
    // answer came from.
    const remote = remoteBrowseProfileId(useAppStore.getState());

    void loadPreviewForFile(workspace, selectedFile, {
      signal: controller.signal,
      remote,
    })
      .then(({ meta, payload }) => {
        if (cancelled) return;
        setFileMeta(meta);
        setFileContent(payload.content ?? null);
        setFileImage(payload.image ?? null);
        setFileUrl(payload.url ?? null);
        if (isMediaKind(meta.kind)) {
          mediaActiveRef.current = true;
        } else if (mediaActiveRef.current) {
          mediaActiveRef.current = false;
          void releaseWorkspaceMedia().catch(() => {});
        }
        if (meta.kind === "html") {
          htmlActiveRef.current = true;
        } else if (htmlActiveRef.current) {
          htmlActiveRef.current = false;
          void releaseWorkspaceHtml().catch(() => {});
        }
      })
      .catch((readError) => {
        if (!cancelled) {
          // A remote read rejected after the session stopped being remote is a result
          // nobody is waiting for: the panel is already re-reading locally. Without this
          // the disconnect paints the preview red with the backend's
          // "此操作只在远程工作区模式下可用" for a directory that is fine. Still browseable
          // means the refusal is the real answer (out of root, over 200 KB, not UTF-8,
          // dead channel) and the sanitized Chinese string is shown verbatim.
          //
          // The browse gate is re-checked rather than the scope, because that is what the
          // read was admitted by: `disconnectRemote` clears `remoteState` — and
          // `remoteProfileId` as well, on the branch where the stop succeeded — in its
          // closing `set`, before it awaits the scope handover, so for that whole window
          // the scope still reads "remote" while the backend is already refusing. Keying
          // on the scope alone let the refusal through.
          if (remote && !remoteBrowseProfileId(useAppStore.getState())) {
            return;
          }
          setFileError(
            readError instanceof Error ? readError.message : String(readError),
          );
          if (mediaActiveRef.current) {
            mediaActiveRef.current = false;
            void releaseWorkspaceMedia().catch(() => {});
          }
          if (htmlActiveRef.current) {
            htmlActiveRef.current = false;
            void releaseWorkspaceHtml().catch(() => {});
          }
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [selectedFile, workspace, fileEpoch]);

  useEffect(() => {
    if (!selectedFile || !isTauri()) return;
    const controller = new AbortController();
    void preloadNeighborPreviews(workspace, selectedFile, listDir, {
      radius: 1,
      signal: controller.signal,
      // Passing the profile is what stops the fan-out: without it a single click on a
      // remote file would cost a listing of the parent plus a stat and a read for each
      // neighbour, and every one of those can open an ssh channel (`with_channel`).
      remote: remoteBrowseProfileId(useAppStore.getState()),
    });
    return () => controller.abort();
  }, [selectedFile, workspace, listDir]);

  return {
    fileContent,
    setFileContent,
    fileImage,
    fileUrl,
    fileMeta,
    fileError,
  };
}
