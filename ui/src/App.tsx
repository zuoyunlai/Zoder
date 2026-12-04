import { useCallback, useEffect, useState } from "react";
import { isTauri, invoke } from "@tauri-apps/api/core";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import { ChatPane } from "./components/ChatPane";
import { ConnectionBanner } from "./components/ConnectionBanner";
import { FilePreview } from "./components/FilePreview";
import { NewProjectDialog } from "./components/NewProjectDialog";
import { PermissionDialog } from "./components/PermissionDialog";
import { SessionList } from "./components/SessionList";
import { SessionRenameDialog } from "./components/SessionRenameDialog";
import { SettingsDialog } from "./components/SettingsDialog";
import { StatusBar } from "./components/StatusBar";
import { ThemeImportDialog } from "./components/ThemeImportDialog";
import { WorkspaceTree } from "./components/WorkspaceTree";
import { PROVIDERS } from "./providers";
import {
  createProject,
  loadProjects,
  projectForPath,
  saveProjects,
  type Project,
} from "./projects";
import { restoreTheme } from "./theme/restore";
import type { DirEntry } from "./workspace";
import { normalizeWorkspacePath, workspaceName } from "./workspace";
import { useAppStore } from "./state/store";

interface ModeState {
  currentModeId?: string;
  availableModes?: Array<{ id: string; name: string }>;
}

interface ModelState {
  current?: string;
  options: Array<{ value: string; name: string }>;
}

function parseModes(value: unknown): ModeState | null {
  if (!value || typeof value !== "object") return null;
  const modes = value as ModeState;
  return Array.isArray(modes.availableModes) ? modes : null;
}

const MODE_LABELS: Record<string, string> = {
  auto: "自动",
  approve: "审批",
  smart_approve: "智能审批",
};

function parseModels(value: unknown): ModelState | null {
  if (!Array.isArray(value)) return null;
  const option = value.find(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      (item as { id?: string }).id === "model",
  ) as { currentValue?: string; options?: Array<{ value: string; name?: string }> } | undefined;
  if (!option?.options) return null;
  return {
    current: option.currentValue,
    options: option.options.map((item) => ({
      value: item.value,
      name: item.name ?? item.value,
    })),
  };
}

interface ProviderState {
  currentValue?: string;
  options: Array<{ value: string; name: string }>;
}

function parseProviders(value: unknown): ProviderState | null {
  if (!Array.isArray(value)) return null;
  const option = value.find(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      (item as { id?: string }).id === "provider",
  ) as { currentValue?: string; options?: Array<{ value: string; name?: string }> } | undefined;
  if (!option?.options) return null;
  return {
    currentValue: option.currentValue,
    options: option.options.map((item) => ({
      value: item.value,
      name: item.name ?? item.value,
    })),
  };
}

export default function App() {
  const status = useAppStore((state) => state.status);
  const sessions = useAppStore((state) => state.sessions);
  const workspace = useAppStore((state) => state.workspace);
  const currentId = useAppStore((state) => state.currentId);
  const usage = useAppStore((state) => state.usage);
  const modes = useAppStore((state) => state.modes);
  const configOptions = useAppStore((state) => state.configOptions);
  const error = useAppStore((state) => state.error);
  const items = useAppStore((state) => state.items);
  const permission = useAppStore((state) => state.permission);
  const init = useAppStore((state) => state.init);
  const newSession = useAppStore((state) => state.newSession);
  const openSession = useAppStore((state) => state.openSession);
  const renameSession = useAppStore((state) => state.renameSession);
  const deleteSession = useAppStore((state) => state.deleteSession);
  const setWorkspace = useAppStore((state) => state.setWorkspace);
  const send = useAppStore((state) => state.send);
  const cancel = useAppStore((state) => state.cancel);
  const answerPermission = useAppStore((state) => state.answerPermission);
  const rejectPermission = useAppStore((state) => state.rejectPermission);
  const setMode = useAppStore((state) => state.setMode);
  const setModel = useAppStore((state) => state.setModel);
  const setProvider = useAppStore((state) => state.setProvider);

  const [themeOpen, setThemeOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [projects, setProjects] = useState<Project[]>(() => loadProjects());
  const [sidebarTab, setSidebarTab] = useState<"sessions" | "files">("sessions");
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<SessionInfo | null>(null);

  useEffect(() => {
    if (!workspace) return;
    if (projectForPath(projects, workspace)) return;
    const next = [...projects, createProject(workspace)];
    setProjects(next);
    saveProjects(next);
  }, [workspace, projects]);

  const listDir = useCallback(
    async (relative: string) =>
      invoke<DirEntry[]>("list_workspace_dir", { workspace, relative }),
    [workspace],
  );

  const modeState = parseModes(modes);
  const modelState = parseModels(configOptions);
  const providerState = parseProviders(configOptions);
  const catalogIds = new Set(PROVIDERS.map((provider) => provider.id));
  const providerOptions =
    providerState?.options.filter(
      (option) =>
        catalogIds.has(option.value) ||
        option.value === providerState.currentValue,
    ) ?? [];
  const activeProject = projectForPath(projects, workspace);

  useEffect(() => {
    restoreTheme(
      document.documentElement.classList.contains("dark") ? "dark" : "light",
    );
  }, []);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    if (!selectedFile || !isTauri()) {
      setFileContent(null);
      setFileError(null);
      return;
    }
    let cancelled = false;
    setFileContent(null);
    setFileError(null);
    void invoke<string>("read_workspace_file", {
      workspace,
      relative: selectedFile,
    })
      .then((text) => {
        if (!cancelled) setFileContent(text);
      })
      .catch((readError) => {
        if (!cancelled) {
          setFileError(
            readError instanceof Error ? readError.message : String(readError),
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedFile, workspace]);

  function updateProjects(next: Project[]) {
    setProjects(next);
    saveProjects(next);
  }

  async function openSessionInProject(session: SessionInfo) {
    const path = normalizeWorkspacePath(session.cwd);
    await setWorkspace(path);
    if (!projectForPath(projects, path)) {
      updateProjects([...projects, createProject(path)]);
    }
    await openSession(session.sessionId);
  }

  async function startSessionInProject(project: Project) {
    await setWorkspace(project.path);
    await newSession();
  }

  async function submitNewProject(name: string, path: string) {
    const canonical = await invoke<string>("create_workspace", { path });
    const existing = projectForPath(projects, canonical);
    const project = existing
      ? { ...existing, name }
      : createProject(canonical, name);
    updateProjects(
      existing
        ? projects.map((item) =>
            item.id === existing.id ? project : item,
          )
        : [...projects, project],
    );
    await setWorkspace(project.path);
    setSelectedFile(null);
  }

  async function submitRename(title: string) {
    if (!renameTarget) return;
    await renameSession(renameTarget.sessionId, title);
  }

  async function confirmDelete(session: SessionInfo) {
    const name = session.title ?? session.sessionId;
    if (!window.confirm(`删除会话“${name}”？此操作不可恢复。`)) return;
    await deleteSession(session.sessionId);
  }

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-card">
          <div className="flex border-b border-border text-sm">
            <button
              type="button"
              onClick={() => setSidebarTab("sessions")}
              className={`flex-1 px-3 py-2 ${
                sidebarTab === "sessions"
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground"
              }`}
            >
              会话
            </button>
            <button
              type="button"
              onClick={() => setSidebarTab("files")}
              className={`flex-1 px-3 py-2 ${
                sidebarTab === "files"
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground"
              }`}
            >
              文件
            </button>
          </div>
          {sidebarTab === "sessions" ? (
            <SessionList
              projects={projects}
              sessions={sessions}
              currentId={currentId}
              activePath={workspace}
              onOpen={(session) => void openSessionInProject(session)}
              onNewSession={(project) => void startSessionInProject(project)}
              onRename={(session) => setRenameTarget(session)}
              onDelete={(session) => void confirmDelete(session)}
              onNewProject={() => setNewProjectOpen(true)}
            />
          ) : isTauri() ? (
            <WorkspaceTree
              root={workspace}
              listDir={listDir}
              onOpenFile={setSelectedFile}
            />
          ) : (
            <p className="p-3 text-xs text-muted-foreground">
              项目树仅桌面端可用
            </p>
          )}
        </aside>
        <main className="flex min-h-0 flex-1 flex-col">
          <header className="flex items-center gap-2 border-b border-border px-3 py-2">
            <span
              className="max-w-48 truncate text-sm font-medium"
              title={workspace}
            >
              {activeProject?.name ??
                (workspaceName(workspace) || "未选择项目")}
            </span>
            <div className="ml-auto flex items-center gap-2">
            {providerState?.currentValue ? (
              <select
                aria-label="厂商"
                value={providerState.currentValue}
                onChange={(event) => void setProvider(event.target.value)}
                className="rounded-md border border-input bg-background px-2 py-1 text-sm"
              >
                {providerOptions.map((provider) => (
                  <option key={provider.value} value={provider.value}>
                    {provider.name}
                  </option>
                ))}
              </select>
            ) : null}
            {modeState?.currentModeId ? (
              <select
                aria-label="模式"
                value={modeState.currentModeId}
                onChange={(event) => void setMode(event.target.value)}
                className="rounded-md border border-input bg-background px-2 py-1 text-sm"
              >
                {modeState.availableModes?.map((mode) => (
                  <option key={mode.id} value={mode.id}>
                    {MODE_LABELS[mode.id] ?? mode.name}
                  </option>
                ))}
              </select>
            ) : null}
            {modelState ? (
              <select
                aria-label="模型"
                value={modelState.current ?? ""}
                onChange={(event) => void setModel(event.target.value)}
                className="rounded-md border border-input bg-background px-2 py-1 text-sm"
              >
                {modelState.options.map((model) => (
                  <option key={model.value} value={model.value}>
                    {model.name}
                  </option>
                ))}
              </select>
            ) : null}
            <button
              type="button"
              onClick={() => setThemeOpen(true)}
              className="rounded-md border border-border px-3 py-1 text-sm"
            >
              主题
            </button>
            {isTauri() ? (
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="rounded-md border border-border px-3 py-1 text-sm"
              >
                设置
              </button>
            ) : null}
            </div>
          </header>

          <ConnectionBanner
            status={status}
            error={error}
            onReconnect={() => void init()}
          />

          <div className="flex min-h-0 flex-1 overflow-hidden">
            <div className="flex min-w-0 flex-1 flex-col">
              {currentId ? (
                <ChatPane
                  items={items}
                  streaming={status === "streaming"}
                  onSend={(text) => void send(text)}
                  onCancel={() => void cancel()}
                  onSwitchToApprove={
                    modeState?.availableModes?.some(
                      (mode) => mode.id === "approve",
                    )
                      ? () => void setMode("approve")
                      : undefined
                  }
                />
              ) : (
                <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                  选择或新建会话开始
                </div>
              )}
            </div>
            {selectedFile ? (
              <aside className="flex w-96 shrink-0 flex-col border-l border-border">
                {fileError ? (
                  <p className="p-3 text-sm text-destructive">{fileError}</p>
                ) : fileContent !== null ? (
                  <FilePreview
                    path={selectedFile}
                    content={fileContent}
                    onClose={() => setSelectedFile(null)}
                  />
                ) : (
                  <p className="p-3 text-xs text-muted-foreground">加载中…</p>
                )}
              </aside>
            ) : null}
          </div>
        </main>
      </div>

      <StatusBar
        status={status}
        model={modelState?.current}
        usage={usage}
      />

      <ThemeImportDialog
        open={themeOpen}
        onClose={() => setThemeOpen(false)}
      />
      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
      <NewProjectDialog
        open={newProjectOpen}
        onClose={() => setNewProjectOpen(false)}
        onSubmit={submitNewProject}
      />
      <SessionRenameDialog
        open={renameTarget !== null}
        initialTitle={renameTarget?.title ?? ""}
        onClose={() => setRenameTarget(null)}
        onSubmit={submitRename}
      />
      {permission ? (
        <PermissionDialog
          permission={permission}
          onAllow={answerPermission}
          onReject={rejectPermission}
        />
      ) : null}
    </div>
  );
}
