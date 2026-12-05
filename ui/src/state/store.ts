import { create } from "zustand";
import type {
  ListSessionsResponse,
  PermissionOption,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionInfo,
  SessionNotification,
} from "@agentclientprotocol/sdk";
import type { AcpConnection } from "../acp/connection";
import { connectAcp } from "../acp/connection";
import { applyUpdate, type TranscriptItem } from "../acp/transcript";
import {
  promptContent,
  type PromptAttachment,
} from "../attachments";
import { resolveBootstrap, type Bootstrap } from "../bootstrap";
import { getDefaultMode } from "../preferences";
import { errorMessage } from "../errors";
import { loadMcpServers, toAcpMcpServers } from "../mcp";
import {
  loadLastModel,
  loadLastProvider,
  saveLastModel,
  saveLastProvider,
} from "../providers";
import {
  forgetLastSession,
  loadLastSession,
  loadWorkspace,
  saveLastSession,
  saveWorkspace,
} from "../workspace";
import type {
  CreateScheduleInput,
  RunScheduleResult,
  ScheduledJob,
} from "../schedules";
import type { RecipeDefinition, RecipeEntry } from "../recipes";
import type { ExtensionList, GooseExtension } from "../extensions";
import type { SkillEntry, SkillInput } from "../skills";
import type { GooseApp } from "../apps";
import type { SlashCommand } from "../slashCommands";

export type ConnectionStatus = "connecting" | "ready" | "streaming" | "error";

export interface Usage {
  used: number;
  size: number;
}

export interface AppState {
  status: ConnectionStatus;
  sessions: SessionInfo[];
  workspace: string;
  currentId: string | null;
  items: TranscriptItem[];
  usage: Usage | null;
  modes: unknown;
  configOptions: unknown;
  error: string | null;
  notice: string | null;
  permission: {
    title: string;
    options: PermissionOption[];
    kind?: string;
    details?: string;
    description?: string;
  } | null;
  init(): Promise<void>;
  newSession(recipeId?: string): Promise<void>;
  openSession(id: string): Promise<void>;
  renameSession(id: string, title: string): Promise<void>;
  moveSession(id: string, workingDir: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  archiveSession(id: string): Promise<void>;
  unarchiveSession(id: string): Promise<void>;
  exportSession(id: string, format: "markdown" | "json"): Promise<string>;
  searchSessions(query: string): Promise<SessionInfo[]>;
  listSchedules(): Promise<ScheduledJob[]>;
  createSchedule(input: CreateScheduleInput): Promise<void>;
  updateSchedule(id: string, cron: string): Promise<void>;
  deleteSchedule(id: string): Promise<void>;
  pauseSchedule(id: string): Promise<void>;
  unpauseSchedule(id: string): Promise<void>;
  runScheduleNow(id: string): Promise<RunScheduleResult>;
  listScheduleSessions(id: string, limit?: number): Promise<SessionInfo[]>;
  listRecipes(): Promise<RecipeEntry[]>;
  saveRecipe(recipe: RecipeDefinition, id?: string): Promise<string>;
  decodeRecipe(deeplink: string): Promise<RecipeDefinition>;
  encodeRecipe(recipe: RecipeDefinition): Promise<string>;
  recipeToYaml(recipe: RecipeDefinition): Promise<string>;
  parseRecipe(content: string): Promise<RecipeDefinition>;
  deleteRecipe(id: string): Promise<void>;
  listExtensions(): Promise<ExtensionList>;
  setExtensionEnabled(configKey: string, enabled: boolean): Promise<void>;
  addExtension(extension: GooseExtension, enabled: boolean): Promise<void>;
  removeExtension(configKey: string): Promise<void>;
  listSkills(): Promise<SkillEntry[]>;
  createSkill(input: SkillInput): Promise<void>;
  updateSkill(
    entry: SkillEntry,
    input: Omit<SkillInput, "global">,
  ): Promise<void>;
  deleteSkill(entry: SkillEntry): Promise<void>;
  exportSkill(entry: SkillEntry): Promise<{ json: string; filename: string }>;
  importSkill(data: string, global: boolean): Promise<number>;
  listApps(): Promise<GooseApp[]>;
  importApp(html: string): Promise<string>;
  exportApp(name: string): Promise<string>;
  deleteApp(name: string): Promise<void>;
  listSlashCommands(): Promise<SlashCommand[]>;
  setWorkspace(path: string): Promise<void>;
  send(text: string, attachments?: PromptAttachment[]): Promise<void>;
  regenerate(): Promise<void>;
  cancel(): Promise<void>;
  answerPermission(optionId: string): void;
  rejectPermission(): void;
  setProvider(providerId: string): Promise<void>;
  setMode(modeId: string): Promise<void>;
  setModel(modelId: string): Promise<void>;
  setThinkingEffort(value: string): Promise<void>;
}

type SetState = (
  partial: Partial<AppState> | ((state: AppState) => Partial<AppState>),
) => void;
type GetState = () => AppState;

function formatDetails(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    const text = JSON.stringify(value, null, 2);
    return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
  } catch {
    return String(value).slice(0, 2000);
  }
}

function textFromToolCallContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const text = content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const entry = block as { type?: unknown; content?: unknown };
      if (entry.type !== "content") return "";
      if (!entry.content || typeof entry.content !== "object") return "";
      const inner = entry.content as { type?: unknown; text?: unknown };
      return inner.type === "text" && typeof inner.text === "string"
        ? inner.text
        : "";
    })
    .join("\n")
    .trim();
  return text || undefined;
}

function configOptionsFrom(response: unknown): unknown | null {
  if (
    response &&
    typeof response === "object" &&
    Array.isArray((response as { configOptions?: unknown }).configOptions)
  ) {
    return (response as { configOptions: unknown }).configOptions;
  }
  return null;
}

function withConfigValue(
  configOptions: unknown,
  configId: string,
  value: string,
): unknown {
  if (!Array.isArray(configOptions)) return configOptions;
  return configOptions.map((option) =>
    typeof option === "object" &&
    option !== null &&
    (option as { id?: string }).id === configId
      ? { ...option, currentValue: value }
      : option,
  );
}

interface ConfigOptionView {
  currentValue?: string;
  options?: Array<{ value: string }>;
}

function findConfigOption(
  configOptions: unknown,
  configId: string,
): ConfigOptionView | undefined {
  if (!Array.isArray(configOptions)) return undefined;
  return configOptions.find(
    (option) =>
      typeof option === "object" &&
      option !== null &&
      (option as { id?: string }).id === configId,
  ) as ConfigOptionView | undefined;
}

function configValue(
  configOptions: unknown,
  configId: string,
): string | undefined {
  return findConfigOption(configOptions, configId)?.currentValue;
}

function modelAvailable(configOptions: unknown, modelId: string): boolean {
  return (
    findConfigOption(configOptions, "model")?.options?.some(
      (option) => option.value === modelId,
    ) ?? false
  );
}

function createState(
  set: SetState,
  get: GetState,
  connectionFactory: () => Promise<AcpConnection>,
  bootstrapProvider: () => Promise<Bootstrap>,
): AppState {
  let connection: AcpConnection | null = null;
  let bootstrap: Bootstrap | null = null;
  let connecting: Promise<AcpConnection> | null = null;
  let closedSignal: Promise<never> | null = null;
  let pendingPermissions: Array<{
    request: RequestPermissionRequest;
    resolve: (response: RequestPermissionResponse) => void;
  }> = [];
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let backendRestartAttempted = false;
  let actionEpoch = 0;
  let reconnectInterrupted = false;

  function stopNotice(response: unknown): string | null {
    const reason = (response as { stopReason?: string } | undefined)?.stopReason;
    if (reason === "max_tokens") return "已达到输出上限，回复可能不完整";
    if (reason === "cancelled") return "已停止生成";
    return null;
  }

  const RECONNECT_DELAYS_MS = [1000, 3000, 6000, 12000, 20000];

  function cancelReconnect() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    reconnectAttempt = 0;
    backendRestartAttempted = false;
    actionEpoch += 1;
    reconnectInterrupted = false;
  }

  async function tryRestartBackend(): Promise<boolean> {
    try {
      const core = await import("@tauri-apps/api/core");
      if (!core.isTauri()) return false;
      await core.invoke("restart_backend");
      return true;
    } catch {
      return false;
    }
  }

  function cwdForSession(id: string): string {
    const info = get().sessions.find((session) => session.sessionId === id);
    return info?.cwd || get().workspace;
  }

  function scheduleReconnect() {
    if (reconnectTimer !== null) return;
    if (reconnectAttempt >= RECONNECT_DELAYS_MS.length) {
      set({ status: "error", error: "连接已断开，请重连" });
      return;
    }
    const delay =
      RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
    set({ status: "connecting", error: null });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      const epoch = actionEpoch;
      void (async () => {
        let conn: AcpConnection;
        try {
          conn = await ensureConnection();
          await conn.initialize();
        } catch {
          if (epoch !== actionEpoch) return;
          // Only connection-level failures restart the shared backend. A
          // failing session reload below must not, or a deleted workspace or
          // stale session would kill and respawn the sidecar forever.
          reconnectAttempt += 1;
          if (!backendRestartAttempted) {
            backendRestartAttempted = true;
            await tryRestartBackend();
          }
          scheduleReconnect();
          return;
        }

        // A send or session switch happened while connecting; it owns the
        // connection now, so do not reload over it or reset its status.
        if (epoch !== actionEpoch) return;

        reconnectAttempt = 0;
        backendRestartAttempted = false;
        set({ status: "ready", error: null });

        await loadSessions(conn);
        const currentId = get().currentId;
        if (!currentId) return;
        try {
          set({ items: [] });
          await conn.loadSession(
            currentId,
            cwdForSession(currentId),
            toAcpMcpServers(loadMcpServers()),
          );
        } catch (error) {
          set({ error: errorMessage(error) });
        }
        if (reconnectInterrupted) {
          reconnectInterrupted = false;
          set({ notice: "上一轮回复因连接中断而停止" });
        }
      })();
    }, delay);
  }

  function syncPermissionState() {
    const first = pendingPermissions[0];
    set({
      permission: first
        ? {
            title: first.request.toolCall?.title ?? "工具调用",
            options: first.request.options,
            kind: first.request.toolCall?.kind ?? undefined,
            details: formatDetails(first.request.toolCall?.rawInput),
            description: textFromToolCallContent(
              first.request.toolCall?.content,
            ),
          }
        : null,
    });
  }

  function resolveAllPermissions(response: RequestPermissionResponse) {
    for (const pending of pendingPermissions) {
      pending.resolve(response);
    }
    pendingPermissions = [];
    syncPermissionState();
  }

  async function ensureConnection(): Promise<AcpConnection> {
    if (connection) return connection;
    if (!connecting) {
      connecting = (async () => {
        bootstrap = await bootstrapProvider();
        if (!get().workspace) {
          set({ workspace: loadWorkspace(bootstrap.cwd) });
        }
        const conn = await connectionFactory();
        let rejectClosed: ((error: Error) => void) | null = null;
        const closed = new Promise<never>((_, reject) => {
          rejectClosed = reject;
        });
        closed.catch(() => {});
        closedSignal = closed;

        conn.onSessionUpdate((notification: SessionNotification) => {
          if (notification.sessionId !== get().currentId) return;
          if (notification.update.sessionUpdate === "config_option_update") {
            set({ configOptions: notification.update.configOptions });
            return;
          }
          if (notification.update.sessionUpdate === "usage_update") {
            set({
              usage: {
                used: notification.update.used,
                size: notification.update.size,
              },
            });
            return;
          }
          set((state) => ({ items: applyUpdate(state.items, notification) }));
        });
        conn.onCustomNotification?.((params) => {
          const update = (
            params as {
              update?: {
                sessionUpdate?: string;
                status?: { type?: string; message?: string };
              };
            }
          ).update;
          if (
            update?.sessionUpdate === "status_message" &&
            update.status?.message
          ) {
            set({ notice: update.status.message });
          }
        });
        conn.onClosed(() => {
          if (connection === conn) {
            connection = null;
            connecting = null;
            closedSignal = null;
          }
          const wasStreaming = get().status === "streaming";
          resolveAllPermissions({ outcome: { outcome: "cancelled" } });
          if (wasStreaming) {
            set((state) => ({
              items: [
                ...state.items,
                {
                  kind: "error",
                  id: `error-${Date.now()}`,
                  text: "连接已断开，正在重连…",
                },
              ],
            }));
          }
          rejectClosed?.(new Error("连接已断开，请重连"));
          if (!connection) {
            if (wasStreaming) reconnectInterrupted = true;
            scheduleReconnect();
          }
        });
        conn.onPermissionRequest((request) => {
          const target = (request as RequestPermissionRequest).sessionId;
          if (target !== get().currentId) {
            return Promise.resolve({
              outcome: { outcome: "cancelled" },
            } as RequestPermissionResponse);
          }
          return new Promise<RequestPermissionResponse>((resolve) => {
            pendingPermissions.push({
              request: request as RequestPermissionRequest,
              resolve,
            });
            syncPermissionState();
          });
        });
        connection = conn;
        return conn;
      })().catch((error) => {
        connecting = null;
        throw error;
      });
    }
    return connecting;
  }

  async function loadSessions(conn: AcpConnection) {
    try {
      if (conn.listAllSessions) {
        const result = (await conn.listAllSessions()) as ListSessionsResponse;
        set({ sessions: result.sessions ?? [] });
      } else {
        const result = (await conn.listSessions(
          get().workspace,
        )) as ListSessionsResponse;
        set({ sessions: result.sessions ?? [] });
      }
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  }

  return {
    status: "connecting",
    sessions: [],
    workspace: "",
    currentId: null,
    items: [],
    usage: null,
    modes: null,
    configOptions: null,
    error: null,
    notice: null,
    permission: null,

    async init() {
      cancelReconnect();
      set({ status: "connecting", error: null });
      try {
        const conn = await ensureConnection();
        await conn.initialize();
        await loadSessions(conn);
        let currentId = get().currentId;
        if (!currentId) {
          const saved = loadLastSession(get().workspace);
          const session = get().sessions.find(
            (item) => item.sessionId === saved,
          ) as { _meta?: { archivedAt?: string } } | undefined;
          if (session && !session._meta?.archivedAt) {
            currentId = saved;
          }
        }
        if (currentId) {
          await get().openSession(currentId);
        }
        if (get().status !== "error") {
          set({ status: "ready" });
        }
      } catch (error) {
        set({ status: "error", error: errorMessage(error) });
      }
    },

    async newSession(recipeId) {
      cancelReconnect();
      try {
        const conn = await ensureConnection();
        const created = await conn.newSession(
          get().workspace,
          toAcpMcpServers(loadMcpServers()),
          recipeId,
        );
        set({
          currentId: created.sessionId,
          items: [],
          modes: created.modes ?? null,
          configOptions: created.configOptions ?? null,
          usage: null,
          error: null,
          notice: null,
        });

        const preferredMode = getDefaultMode();
        const availableModes = created.modes?.availableModes ?? [];
        if (
          created.modes &&
          created.modes.currentModeId !== preferredMode &&
          availableModes.some((mode) => mode.id === preferredMode)
        ) {
          try {
            await conn.setMode(created.sessionId, preferredMode);
            set({
              modes: { ...created.modes, currentModeId: preferredMode },
            });
          } catch {
            // Keep the backend default mode.
          }
        }

        const savedProvider = loadLastProvider();
        const configOptions = created.configOptions as
          | Array<{ id: string; currentValue?: string }>
          | undefined;
        const currentProvider = configOptions?.find(
          (option) => option.id === "provider",
        )?.currentValue;
        if (savedProvider && savedProvider !== currentProvider) {
          await get().setProvider(savedProvider);
        }

        const providerId = configValue(get().configOptions, "provider");
        const savedModel = providerId ? loadLastModel(providerId) : null;
        if (
          savedModel &&
          modelAvailable(get().configOptions, savedModel) &&
          configValue(get().configOptions, "model") !== savedModel
        ) {
          await get().setModel(savedModel);
        }
      } catch (error) {
        set({ status: "error", error: errorMessage(error) });
      }
    },

    async renameSession(id, title) {
      try {
        const conn = await ensureConnection();
        if (!conn.renameSession) {
          throw new Error("当前后端不支持重命名会话");
        }
        await conn.renameSession(id, title);
        await loadSessions(conn);
      } catch (error) {
        set({ error: errorMessage(error) });
        throw error;
      }
    },

    async moveSession(id, workingDir) {
      try {
        const conn = await ensureConnection();
        if (!conn.updateSessionWorkingDir) {
          throw new Error("当前后端不支持移动会话");
        }
        await conn.updateSessionWorkingDir(id, workingDir);
        forgetLastSession(id);
        await loadSessions(conn);
      } catch (error) {
        set({ error: errorMessage(error) });
        throw error;
      }
    },

    async deleteSession(id) {
      try {
        const conn = await ensureConnection();
        if (!conn.deleteSession) {
          throw new Error("当前后端不支持删除会话");
        }
        await conn.deleteSession(id);
        forgetLastSession(id);
        const removingCurrent = get().currentId === id;
        await loadSessions(conn);
        if (removingCurrent) {
          set({ currentId: null, items: [], usage: null });
        }
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    async archiveSession(id) {
      try {
        const conn = await ensureConnection();
        if (!conn.archiveSession) {
          throw new Error("当前后端不支持归档会话");
        }
        await conn.archiveSession(id);
        forgetLastSession(id);
        const archivingCurrent = get().currentId === id;
        await loadSessions(conn);
        if (archivingCurrent) {
          set({ currentId: null, items: [], usage: null });
        }
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    async unarchiveSession(id) {
      try {
        const conn = await ensureConnection();
        if (!conn.unarchiveSession) {
          throw new Error("当前后端不支持恢复会话");
        }
        await conn.unarchiveSession(id);
        await loadSessions(conn);
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    async exportSession(id, format) {
      const conn = await ensureConnection();
      if (!conn.exportSession) {
        throw new Error("当前后端不支持导出会话");
      }
      try {
        return await conn.exportSession(id, format);
      } catch (error) {
        set({ error: errorMessage(error) });
        throw error;
      }
    },

    async searchSessions(query) {
      const conn = await ensureConnection();
      if (conn.searchSessions) {
        const result = (await conn.searchSessions(query)) as ListSessionsResponse;
        return result.sessions ?? [];
      }
      const keyword = query.trim().toLowerCase();
      if (!keyword) return get().sessions;
      return get().sessions.filter((session) =>
        (session.title ?? session.sessionId).toLowerCase().includes(keyword),
      );
    },

    async listSchedules() {
      const conn = await ensureConnection();
      if (!conn.listSchedules) {
        throw new Error("当前后端不支持定时计划");
      }
      return conn.listSchedules();
    },

    async createSchedule(input) {
      const conn = await ensureConnection();
      if (!conn.createSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await conn.createSchedule(input);
    },

    async updateSchedule(id, cron) {
      const conn = await ensureConnection();
      if (!conn.updateSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await conn.updateSchedule(id, cron);
    },

    async deleteSchedule(id) {
      const conn = await ensureConnection();
      if (!conn.deleteSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await conn.deleteSchedule(id);
    },

    async pauseSchedule(id) {
      const conn = await ensureConnection();
      if (!conn.pauseSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await conn.pauseSchedule(id);
    },

    async unpauseSchedule(id) {
      const conn = await ensureConnection();
      if (!conn.unpauseSchedule) {
        throw new Error("当前后端不支持定时计划");
      }
      await conn.unpauseSchedule(id);
    },

    async runScheduleNow(id) {
      const conn = await ensureConnection();
      if (!conn.runScheduleNow) {
        throw new Error("当前后端不支持定时计划");
      }
      return conn.runScheduleNow(id);
    },

    async listScheduleSessions(id, limit = 5) {
      const conn = await ensureConnection();
      if (!conn.listScheduleSessions) {
        return [];
      }
      const result = (await conn.listScheduleSessions(
        id,
        limit,
      )) as ListSessionsResponse;
      return result.sessions ?? [];
    },

    async listRecipes() {
      const conn = await ensureConnection();
      if (!conn.listRecipes) {
        throw new Error("当前后端不支持配方");
      }
      return conn.listRecipes();
    },

    async saveRecipe(recipe, id) {
      const conn = await ensureConnection();
      if (!conn.saveRecipe) {
        throw new Error("当前后端不支持配方");
      }
      const saved = await conn.saveRecipe(recipe, id);
      return saved.id;
    },

    async decodeRecipe(deeplink) {
      const conn = await ensureConnection();
      if (!conn.decodeRecipe) {
        throw new Error("当前后端不支持配方");
      }
      return conn.decodeRecipe(deeplink);
    },

    async parseRecipe(content) {
      const conn = await ensureConnection();
      if (!conn.parseRecipe) {
        throw new Error("当前后端不支持配方");
      }
      return conn.parseRecipe(content);
    },

    async encodeRecipe(recipe) {
      const conn = await ensureConnection();
      if (!conn.encodeRecipe) {
        throw new Error("当前后端不支持配方");
      }
      return conn.encodeRecipe(recipe);
    },

    async recipeToYaml(recipe) {
      const conn = await ensureConnection();
      if (!conn.recipeToYaml) {
        throw new Error("当前后端不支持配方");
      }
      return conn.recipeToYaml(recipe);
    },

    async deleteRecipe(id) {
      const conn = await ensureConnection();
      if (!conn.deleteRecipe) {
        throw new Error("当前后端不支持配方");
      }
      await conn.deleteRecipe(id);
    },

    async listExtensions() {
      const conn = await ensureConnection();
      if (!conn.listExtensions) {
        throw new Error("当前后端不支持扩展管理");
      }
      return conn.listExtensions();
    },

    async setExtensionEnabled(configKey, enabled) {
      const conn = await ensureConnection();
      if (!conn.setExtensionEnabled) {
        throw new Error("当前后端不支持扩展管理");
      }
      await conn.setExtensionEnabled(configKey, enabled);
    },

    async addExtension(extension, enabled) {
      const conn = await ensureConnection();
      if (!conn.addExtension) {
        throw new Error("当前后端不支持扩展管理");
      }
      await conn.addExtension(extension, enabled);
    },

    async removeExtension(configKey) {
      const conn = await ensureConnection();
      if (!conn.removeExtension) {
        throw new Error("当前后端不支持扩展管理");
      }
      await conn.removeExtension(configKey);
    },

    async listSkills() {
      const conn = await ensureConnection();
      if (!conn.listSkills) {
        throw new Error("当前后端不支持技能");
      }
      return conn.listSkills(get().workspace);
    },

    async createSkill(input) {
      const conn = await ensureConnection();
      if (!conn.createSkill) {
        throw new Error("当前后端不支持技能");
      }
      await conn.createSkill(input, get().workspace);
    },

    async updateSkill(entry, input) {
      const conn = await ensureConnection();
      if (!conn.updateSkill) {
        throw new Error("当前后端不支持技能");
      }
      await conn.updateSkill(entry, input);
    },

    async deleteSkill(entry) {
      const conn = await ensureConnection();
      if (!conn.deleteSkill) {
        throw new Error("当前后端不支持技能");
      }
      await conn.deleteSkill(entry);
    },

    async exportSkill(entry) {
      const conn = await ensureConnection();
      if (!conn.exportSkill) {
        throw new Error("当前后端不支持技能");
      }
      return conn.exportSkill(entry);
    },

    async importSkill(data, global) {
      const conn = await ensureConnection();
      if (!conn.importSkill) {
        throw new Error("当前后端不支持技能");
      }
      const imported = await conn.importSkill(data, get().workspace, global);
      return imported.length;
    },

    async listApps() {
      const conn = await ensureConnection();
      if (!conn.listApps) {
        throw new Error("当前后端不支持应用");
      }
      return conn.listApps();
    },

    async importApp(html) {
      const conn = await ensureConnection();
      if (!conn.importApp) {
        throw new Error("当前后端不支持应用");
      }
      const result = await conn.importApp(html);
      return result.name;
    },

    async exportApp(name) {
      const conn = await ensureConnection();
      if (!conn.exportApp) {
        throw new Error("当前后端不支持应用");
      }
      return conn.exportApp(name);
    },

    async deleteApp(name) {
      const conn = await ensureConnection();
      if (!conn.deleteApp) {
        throw new Error("当前后端不支持应用");
      }
      await conn.deleteApp(name);
    },

    async listSlashCommands() {
      const conn = await ensureConnection();
      if (!conn.listSlashCommands) {
        return [];
      }
      try {
        return await conn.listSlashCommands(
          get().workspace,
          get().currentId ?? undefined,
        );
      } catch {
        return [];
      }
    },

    async openSession(id: string) {
      cancelReconnect();
      const previousId = get().currentId;
      if (previousId !== id) {
        resolveAllPermissions({ outcome: { outcome: "cancelled" } });
      }
      set({ currentId: id, items: [], usage: null, error: null, notice: null });
      if (previousId !== id && get().status === "streaming") {
        set({ status: "ready" });
      }
      try {
        const conn = await ensureConnection();
        const cwd = cwdForSession(id);
        const loaded = await conn.loadSession(
          id,
          cwd,
          toAcpMcpServers(loadMcpServers()),
        );
        let configOptions = loaded.configOptions ?? get().configOptions;
        if (!configOptions) {
          const session = get().sessions.find((item) => item.sessionId === id) as
            | { _meta?: { providerId?: string; modelId?: string } }
            | undefined;
          const meta = session?._meta;
          const providerId = meta?.providerId ?? loadLastProvider();
          if (providerId) {
            const response = await conn.setConfigOption(
              id,
              "provider",
              providerId,
            );
            configOptions = configOptionsFrom(response) ?? configOptions;
            if (meta?.modelId) {
              const modelResponse = await conn.setConfigOption(
                id,
                "model",
                meta.modelId,
              );
              configOptions =
                configOptionsFrom(modelResponse) ?? configOptions;
            }
          }
        }
        set({
          modes: loaded.modes ?? get().modes,
          configOptions,
        });
        saveLastSession(cwd, id);
      } catch (error) {
        set({ status: "error", error: errorMessage(error) });
      }
    },

    async setWorkspace(path: string) {
      if (get().status === "streaming") return;

      saveWorkspace(path);
      resolveAllPermissions({ outcome: { outcome: "cancelled" } });
      set({
        workspace: path,
        currentId: null,
        items: [],
        usage: null,
        permission: null,
        error: null,
        notice: null,
      });

      try {
        await get().init();
      } catch (error) {
        set({ status: "error", error: errorMessage(error) });
      }
    },

    async send(text: string, attachments: PromptAttachment[] = []) {
      if (!get().workspace) {
        set({ status: "error", error: "请先选择工作区" });
        return;
      }
      cancelReconnect();
      let sessionId: string | null = null;
      try {
        const conn = await ensureConnection();
        sessionId = get().currentId;
        if (!sessionId) {
          await get().newSession();
          sessionId = get().currentId;
        }
        if (!sessionId) throw new Error("没有可用的会话");

        set((state) => ({
          status: "streaming",
          notice: null,
          items: [
            ...state.items,
            {
              kind: "user",
              id: `user-${Date.now()}`,
              text,
              attachments:
                attachments.length > 0
                  ? attachments.map((attachment) => ({
                      name: attachment.name,
                      kind: attachment.kind,
                      mimeType: attachment.mimeType,
                      dataUrl: attachment.dataUrl,
                      text: attachment.text,
                    }))
                  : undefined,
            },
          ],
        }));

        const response = await Promise.race([
          conn.prompt(sessionId, promptContent(text, attachments)),
          closedSignal ?? Promise.resolve(),
        ]);
        await loadSessions(conn);
        if (get().currentId === sessionId) {
          if (get().status === "streaming") {
            set({ status: "ready" });
          }
          const notice = stopNotice(response);
          if (notice) set({ notice });
        }
      } catch (error) {
        if (get().currentId === sessionId) {
          set({ status: "error", error: errorMessage(error) });
        }
      }
    },

    async regenerate() {
      if (get().status === "streaming") return;
      cancelReconnect();
      const items = get().items;
      let lastUser = -1;
      for (let index = items.length - 1; index >= 0; index -= 1) {
        if (items[index].kind === "user") {
          lastUser = index;
          break;
        }
      }
      if (lastUser < 0) return;
      const userItem = items[lastUser];
      if (userItem.kind !== "user") return;
      const text = userItem.text;
      const attachments = userItem.attachments ?? [];
      const sessionId = get().currentId;
      if (!sessionId) return;

      try {
        const conn = await ensureConnection();
        // Drop the stored user message and the reply after it; the prompt
        // below writes the message again exactly once.
        await conn.truncateLastUser?.(sessionId);
        resolveAllPermissions({ outcome: { outcome: "cancelled" } });
        set({
          items: items.slice(0, lastUser + 1),
          status: "streaming",
          notice: null,
          permission: null,
        });
        const response = await Promise.race([
          conn.prompt(sessionId, promptContent(text, attachments)),
          closedSignal ?? Promise.resolve(),
        ]);
        if (get().currentId === sessionId) {
          if (get().status === "streaming") {
            await loadSessions(conn);
            set({ status: "ready" });
          }
          const notice = stopNotice(response);
          if (notice) set({ notice });
        }
      } catch (error) {
        if (get().currentId === sessionId) {
          set({ status: "error", error: errorMessage(error) });
        }
      }
    },

    async cancel() {
      const sessionId = get().currentId;
      resolveAllPermissions({ outcome: { outcome: "cancelled" } });
      set({ status: "ready" });
      if (sessionId && connection) {
        await connection.cancel(sessionId);
      }
    },

    answerPermission(optionId: string) {
      const first = pendingPermissions.shift();
      first?.resolve({
        outcome: { outcome: "selected", optionId },
      });
      syncPermissionState();
    },

    rejectPermission() {
      const first = pendingPermissions.shift();
      if (!first) return;
      const rejectOption = first.request.options.find(
        (option) =>
          option.kind === "reject_once" || option.kind === "reject_always",
      );
      first.resolve(
        rejectOption
          ? {
              outcome: {
                outcome: "selected",
                optionId: rejectOption.optionId,
              },
            }
          : { outcome: { outcome: "cancelled" } },
      );
      syncPermissionState();
    },

    async setMode(modeId: string) {
      const sessionId = get().currentId;
      if (sessionId && connection) {
        await connection.setMode(sessionId, modeId);
        const modes = get().modes as {
          currentModeId?: string;
        } | null;
        if (modes) {
          set({ modes: { ...modes, currentModeId: modeId } });
        }
      }
    },

    async setProvider(providerId: string) {
      const sessionId = get().currentId;
      if (!sessionId || !connection) return;
      try {
        const response = await connection.setConfigOption(
          sessionId,
          "provider",
          providerId,
        );
        const options = configOptionsFrom(response);
        const nextOptions =
          options ??
          withConfigValue(get().configOptions, "provider", providerId);
        set({ configOptions: nextOptions });
        saveLastProvider(providerId);

        const savedModel = loadLastModel(providerId);
        if (
          savedModel &&
          modelAvailable(nextOptions, savedModel) &&
          configValue(nextOptions, "model") !== savedModel
        ) {
          try {
            const modelResponse = await connection.setConfigOption(
              sessionId,
              "model",
              savedModel,
            );
            set({
              configOptions:
                configOptionsFrom(modelResponse) ??
                withConfigValue(get().configOptions, "model", savedModel),
            });
          } catch {
            // Ignore a stale saved model; the provider switch stands.
          }
        }
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    async setModel(modelId: string) {
      const sessionId = get().currentId;
      if (!sessionId || !connection) return;
      try {
        const response = await connection.setConfigOption(
          sessionId,
          "model",
          modelId,
        );
        const options = configOptionsFrom(response);
        set({
          configOptions:
            options ?? withConfigValue(get().configOptions, "model", modelId),
        });
        const providerId = configValue(get().configOptions, "provider");
        if (providerId) saveLastModel(providerId, modelId);
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    async setThinkingEffort(value: string) {
      const sessionId = get().currentId;
      if (!sessionId || !connection) return;
      try {
        const response = await connection.setConfigOption(
          sessionId,
          "thinking_effort",
          value,
        );
        const options = configOptionsFrom(response);
        set({
          configOptions:
            options ??
            withConfigValue(get().configOptions, "thinking_effort", value),
        });
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },
  };
}

export function createAppStore(
  connectionFactory: () => Promise<AcpConnection>,
  bootstrap: Bootstrap,
) {
  return create<AppState>()((set, get) =>
    createState(set, get, connectionFactory, async () => bootstrap),
  );
}

export const useAppStore = create<AppState>()((set, get) =>
  createState(
    set,
    get,
    async () => {
      const boot = await resolveBootstrap();
      return connectAcp({ acpUrl: boot.acpUrl, token: boot.token });
    },
    resolveBootstrap,
  ),
);
