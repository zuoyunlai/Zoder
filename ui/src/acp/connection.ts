import { ClientSideConnection } from "@agentclientprotocol/sdk";
import type {
  ContentBlock,
  CreateElicitationRequest,
  CreateElicitationResponse,
  ForkSessionResponse,
  InitializeResponse,
  LoadSessionResponse,
  McpServer,
  NewSessionResponse,
  PromptResponse,
  SessionNotification,
  SetSessionConfigOptionResponse,
} from "@agentclientprotocol/sdk";
import { createWebSocketStream, type AcpSocket } from "./stream";
import { usableAcpUrl } from "../bootstrap";
import {
  scheduleRecipe,
  type CreateScheduleInput,
  type RunScheduleResult,
  type ScheduledJob,
} from "../schedules";
import {
  getPromptLanguage,
  getToolCallTitlesEnabled,
} from "../preferences";
import { getLanguage } from "../i18n";
import {
  promptLanguageInstruction,
  systemPromptTransport,
} from "../promptLanguage";
import {
  type RecipeDefinition,
  type RecipeEntry,
} from "../recipes";
import type { ExtensionList, GooseExtension } from "../extensions";
import type { SkillEntry, SkillInput } from "../skills";
import type { GooseApp } from "../apps";
import type { SlashCommand } from "../slashCommands";
import { redactText } from "../redaction";

export interface ConnectOptions {
  acpUrl: string;
  token: string;
  WebSocketImpl?: typeof WebSocket;
  retryDelayMs?: number;
  connectTimeoutMs?: number;
}

export type ToolPermissionLevel =
  | "always_allow"
  | "ask_before"
  | "never_allow";

export interface ToolListItem {
  name: string;
  description: string;
  parameters: string[];
  permission?: ToolPermissionLevel;
  inputSchema: unknown;
  outputSchema?: unknown;
}

export interface AgentMention {
  name: string;
  description: string;
  sourceType: string;
  sourcePath?: string;
  mention: string;
}

export type ContextCategory =
  | "system_prompt"
  | "extension_instructions"
  | "additional_instructions"
  | "turn_context"
  | "tool_definitions"
  | "compaction_summary"
  | "messages";

export interface ContextPart {
  label: string;
  source?: string;
  tokenCount: number;
  contentPreview?: string;
}

export interface ContextSegment {
  category: ContextCategory;
  label: string;
  source?: string;
  tokenCount: number;
  contentPreview?: string;
  parts?: ContextPart[];
}

export interface ContextReportModel {
  provider?: string;
  modelName: string;
  contextLimit: number;
}

export interface ContextReport {
  model: ContextReportModel;
  totalTokens: number;
  segments: ContextSegment[];
  providerManagesContext: boolean;
  autoCompactionPending: boolean;
}

export interface AcpConnection {
  initialize(): Promise<InitializeResponse>;
  listSessions(cwd: string): Promise<unknown>;
  listAllSessions?: () => Promise<unknown>;
  searchSessions?: (query: string) => Promise<unknown>;
  newSession(
    cwd: string,
    mcpServers?: McpServer[],
    recipeId?: string,
    zoderThreadId?: string,
  ): Promise<NewSessionResponse>;
  loadSession(
    sessionId: string,
    cwd: string,
    mcpServers?: McpServer[],
  ): Promise<LoadSessionResponse>;
  forkSession?: (
    sessionId: string,
    cwd: string,
    keepThroughMessageId?: string,
  ) => Promise<ForkSessionResponse>;
  prompt(
    sessionId: string,
    prompt: string | ContentBlock[],
  ): Promise<PromptResponse>;
  cancel(sessionId: string): Promise<void>;
  setMode(sessionId: string, modeId: string): Promise<unknown>;
  applyPromptLanguage?(sessionId: string): Promise<void>;
  setConfigOption(
    sessionId: string,
    configId: string,
    value: string,
  ): Promise<SetSessionConfigOptionResponse>;
  deleteSession?: (sessionId: string) => Promise<unknown>;
  truncateLastUser?: (sessionId: string) => Promise<unknown>;
  steer?: (
    sessionId: string,
    prompt: string | ContentBlock[],
    expectedRunId: string,
  ) => Promise<unknown>;
  archiveSession?: (sessionId: string) => Promise<unknown>;
  unarchiveSession?: (sessionId: string) => Promise<unknown>;
  renameSession?: (sessionId: string, title: string) => Promise<unknown>;
  updateSessionWorkingDir?: (
    sessionId: string,
    workingDir: string,
  ) => Promise<unknown>;
  exportSession?: (
    sessionId: string,
    format: "markdown" | "json",
  ) => Promise<string>;
  suggestQuestion?: (
    sessionId: string,
    context: string,
  ) => Promise<string | null>;
  listTools?: (sessionId: string) => Promise<ToolListItem[]>;
  listAgentMentions?: (options: {
    cwd?: string;
    sessionId?: string;
  }) => Promise<AgentMention[]>;
  setToolPermissions?: (
    entries: Array<{ toolName: string; permission: ToolPermissionLevel }>,
  ) => Promise<unknown>;
  getContextReport?: (sessionId: string) => Promise<ContextReport>;
  dictationConfig?: () => Promise<{
    providers: Record<
      string,
      {
        configured: boolean;
        description?: string;
        selectedModel?: string;
      }
    >;
  }>;
  transcribeDictation?: (
    audio: string,
    mimeType: string,
    provider: string,
  ) => Promise<string>;
  getDiagnostics?: (
    sessionId: string,
    level: "summary" | "full",
  ) => Promise<unknown>;
  listSchedules?: () => Promise<ScheduledJob[]>;
  createSchedule?: (input: CreateScheduleInput) => Promise<ScheduledJob>;
  updateSchedule?: (scheduleId: string, cron: string) => Promise<ScheduledJob>;
  deleteSchedule?: (scheduleId: string) => Promise<unknown>;
  pauseSchedule?: (scheduleId: string) => Promise<unknown>;
  unpauseSchedule?: (scheduleId: string) => Promise<unknown>;
  runScheduleNow?: (scheduleId: string) => Promise<RunScheduleResult>;
  listScheduleSessions?: (
    scheduleId: string,
    limit: number,
  ) => Promise<unknown>;
  listRecipes?: () => Promise<RecipeEntry[]>;
  saveRecipe?: (recipe: RecipeDefinition, id?: string) => Promise<{ id: string }>;
  decodeRecipe?: (deeplink: string) => Promise<RecipeDefinition>;
  encodeRecipe?: (recipe: RecipeDefinition) => Promise<string>;
  recipeToYaml?: (recipe: RecipeDefinition) => Promise<string>;
  parseRecipe?: (content: string) => Promise<RecipeDefinition>;
  deleteRecipe?: (id: string) => Promise<unknown>;
  listExtensions?: () => Promise<ExtensionList>;
  setExtensionEnabled?: (
    configKey: string,
    enabled: boolean,
  ) => Promise<unknown>;
  addExtension?: (
    extension: GooseExtension,
    enabled: boolean,
  ) => Promise<unknown>;
  removeExtension?: (configKey: string) => Promise<unknown>;
  listSkills?: (projectDir: string) => Promise<SkillEntry[]>;
  listSkillLayers?: (projectDir: string) => Promise<SkillEntry[]>;
  createSkill?: (input: SkillInput, projectDir: string) => Promise<SkillEntry>;
  updateSkill?: (
    entry: SkillEntry,
    input: Omit<SkillInput, "global">,
  ) => Promise<SkillEntry>;
  deleteSkill?: (entry: SkillEntry) => Promise<unknown>;
  exportSkill?: (
    entry: SkillEntry,
  ) => Promise<{ json: string; filename: string }>;
  importSkill?: (
    data: string,
    projectDir: string,
    global: boolean,
  ) => Promise<SkillEntry[]>;
  listApps?: () => Promise<GooseApp[]>;
  importApp?: (html: string) => Promise<{ name: string; message: string }>;
  exportApp?: (name: string) => Promise<string>;
  deleteApp?: (name: string) => Promise<{ name: string; message: string }>;
  listSlashCommands?: (
    cwd: string,
    sessionId?: string,
  ) => Promise<SlashCommand[]>;
  onSessionUpdate(handler: (notification: SessionNotification) => void): void;
  onCustomNotification?(handler: (params: unknown) => void): void;
  onPermissionRequest(handler: (request: unknown) => Promise<unknown>): void;
  onElicitationRequest?(
    handler: (
      request: CreateElicitationRequest,
    ) => Promise<CreateElicitationResponse>,
  ): void;
  onClosed(handler: () => void): void;
  close(): void;
}

/** JSON-RPC error code for "The method does not exist / is not available". */
const METHOD_NOT_FOUND_CODE = -32601;

export type SafeRequestResult<T> =
  | { supported: true; result: T }
  | { supported: false };

/**
 * Runs a backend call that only some agents implement (FR-007).
 *
 * A rejection whose error carries JSON-RPC `code: -32601` resolves to
 * `{ supported: false }`, so callers can hide the entry point instead of
 * letting the failure bubble up as a global error. Anything else — server
 * errors, cancels (`-32800`), plain throws — is rethrown untouched.
 *
 * `code` is duck-typed rather than checked with `instanceof RequestError`:
 * the SDK class may be duplicated across module copies, and the check must
 * also cover non-`Error` JSON-RPC payloads. A string `"-32601"` does not
 * match. Recording the capability probe stays the caller's job (T016), since
 * only the call site knows which `CapabilityId` the request belongs to.
 */
export async function safeRequest<T>(
  run: () => Promise<T>,
): Promise<SafeRequestResult<T>> {
  try {
    return { supported: true, result: await run() };
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === METHOD_NOT_FOUND_CODE
    ) {
      return { supported: false };
    }
    throw error;
  }
}

async function openSocket(
  WebSocketCtor: typeof WebSocket,
  url: string,
  protocols: string[] | undefined,
  retryDelayMs: number,
  connectTimeoutMs: number,
): Promise<AcpSocket> {
  const attempts = 20;
  let lastError: unknown = new Error("websocket error");

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let socket: AcpSocket | null = null;
    try {
      socket = new WebSocketCtor(url, protocols) as unknown as AcpSocket;
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error("websocket handshake timeout"));
        }, connectTimeoutMs);
        const settle = (error?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error) reject(error);
          else resolve();
        };
        socket?.addEventListener("open", () => settle());
        socket?.addEventListener("error", () => settle(new Error("websocket error")));
        socket?.addEventListener("close", () =>
          settle(new Error("websocket closed before open")),
        );
      });
      return socket;
    } catch (error) {
      lastError = error;
      socket?.close();
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }

  throw lastError instanceof Error ? lastError : new Error("websocket error");
}

export async function connectAcp(options: ConnectOptions): Promise<AcpConnection> {
  // Validated before `new URL`: an empty `acp_url` is a real backend state, and
  // neither this constructor nor the WebSocket below may put its English
  // TypeError on the banner (F-3).
  const acpUrl = usableAcpUrl(options.acpUrl);
  const parsed = new URL(acpUrl);
  const ticketAuth = parsed.hash === "#ticket-auth";
  if (ticketAuth) parsed.hash = "";
  const url = ticketAuth
    ? parsed.toString()
    : `${acpUrl}?token=${encodeURIComponent(options.token)}`;
  const protocols = ticketAuth
    ? [`zoder-ticket.${options.token}`]
    : undefined;
  const WebSocketCtor = options.WebSocketImpl ?? WebSocket;
  const retryDelay = options.retryDelayMs ?? 300;
  const connectTimeout = options.connectTimeoutMs ?? 5_000;
  const socket = await openSocket(
    WebSocketCtor,
    url,
    protocols,
    retryDelay,
    connectTimeout,
  );

  const stream = createWebSocketStream(socket);

  let updateHandler = (_notification: SessionNotification) => {};
  let customNotificationHandler = (_params: unknown) => {};
  let permissionHandler: (request: unknown) => Promise<unknown> = async () => ({
    outcome: { outcome: "cancelled" },
  });
  let elicitationHandler: (
    request: CreateElicitationRequest,
  ) => Promise<CreateElicitationResponse> = async () => ({
    action: "cancel",
  });
  let closedHandler = () => {};
  let notified = false;

  const notifyClosed = () => {
    if (notified) return;
    notified = true;
    closedHandler();
  };

  const clientHandler = {
    requestPermission: (params: unknown) => permissionHandler(params),
    createElicitation: (params: CreateElicitationRequest) =>
      elicitationHandler(params),
    sessionUpdate: async (params: SessionNotification) => {
      updateHandler(params);
    },
    extNotification: async (method: string, params: Record<string, unknown>) => {
      if (method === "_goose/unstable/session/update") {
        customNotificationHandler(params);
      }
    },
  };

  const conn = new ClientSideConnection(() => clientHandler as never, stream);
  let handshake: InitializeResponse | null = null;

  const promptInstruction = () =>
    promptLanguageInstruction(getPromptLanguage(), getLanguage());
  const promptTransport = () =>
    systemPromptTransport(handshake?.agentCapabilities ?? null);
  const standardSystemPrompt = (text: string) => ({
    mode: "append" as const,
    content: [{ type: "text" as const, text }],
  });
  const setGoosePrompt = (sessionId: string, text: string) =>
    conn.request("_goose/unstable/session/system-prompt/set", {
      sessionId,
      mode: "append",
      key: "zoder-language",
      text,
    });

  socket.addEventListener("close", notifyClosed);
  void conn.closed.then(notifyClosed).catch(() => {});

  return {
    initialize: async () => {
      handshake = await conn.initialize({
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          elicitation: { form: {} },
          _meta: {
            goose: {
              customNotifications: true,
              toolCallLabelEnrichment: getToolCallTitlesEnabled(),
              toolCallLabelLanguage: getLanguage(),
            },
          },
        },
        clientInfo: { name: "Zoder", version: __APP_VERSION__ },
      });
      return handshake;
    },
    listSessions: (cwd) => conn.listSessions({ cwd }),
    listAllSessions: () => conn.listSessions({}),
    searchSessions: (query) =>
      conn.listSessions({ _meta: { query } }),
    newSession: async (cwd, mcpServers = [], recipeId, zoderThreadId) => {
      const instruction = promptInstruction();
      const transport = promptTransport();
      const created = await conn.newSession({
        cwd,
        mcpServers,
        ...(instruction && transport === "standard"
          ? { systemPrompt: standardSystemPrompt(instruction) }
          : {}),
        ...(recipeId || zoderThreadId
          ? {
              _meta: {
                ...(recipeId ? { recipeId } : {}),
                ...(zoderThreadId ? { zoder: { threadId: zoderThreadId } } : {}),
              },
            }
          : {}),
      } as never);
      if (instruction && transport === "goose") {
        try {
          await setGoosePrompt(created.sessionId, instruction);
        } catch {
          // Best effort: the language preference never blocks a session.
        }
      }
      return created;
    },
    loadSession: async (sessionId, cwd, mcpServers = []) => {
      const instruction = promptInstruction();
      const transport = promptTransport();
      const loaded = await conn.loadSession({
        sessionId,
        cwd,
        mcpServers,
        ...(instruction && transport === "standard"
          ? { systemPrompt: standardSystemPrompt(instruction) }
          : {}),
      } as never);
      if (transport === "goose") {
        try {
          // Empty text clears the stored instruction when the preference is off.
          await setGoosePrompt(sessionId, instruction ?? "");
        } catch {
          // Best effort: loading a session must not fail on the preference.
        }
      }
      return loaded;
    },
    applyPromptLanguage: async (sessionId) => {
      if (promptTransport() !== "goose") return;
      await setGoosePrompt(sessionId, promptInstruction() ?? "");
    },
    forkSession: (sessionId, cwd, keepThroughMessageId) =>
      conn.unstable_forkSession({
        sessionId,
        cwd,
        ...(keepThroughMessageId
          ? { _meta: { keepThroughMessageId } }
          : {}),
      }),
    prompt: (sessionId, content) =>
      conn.prompt({
        sessionId,
        prompt:
          typeof content === "string"
            ? [{ type: "text", text: content }]
            : content,
      }),
    cancel: async (sessionId) => {
      await conn.cancel({ sessionId });
    },
    setMode: (sessionId, modeId) =>
      conn.setSessionMode({ sessionId, modeId }),
    setConfigOption: (sessionId, configId, value) =>
      conn.setSessionConfigOption({ sessionId, configId, value }),
    deleteSession: (sessionId) => conn.deleteSession({ sessionId }),
    truncateLastUser: (sessionId) =>
      conn.request("_goose/unstable/session/conversation/truncate_last_user", {
        sessionId,
      }),
    steer: (sessionId, content, expectedRunId) =>
      conn.request("_goose/unstable/session/steer", {
        sessionId,
        prompt:
          typeof content === "string"
            ? [{ type: "text", text: content }]
            : content,
        expectedRunId,
      }),
    archiveSession: (sessionId) =>
      conn.request("_goose/unstable/session/archive", { sessionId }),
    unarchiveSession: (sessionId) =>
      conn.request("_goose/unstable/session/unarchive", { sessionId }),
    renameSession: (sessionId, title) =>
      conn.request("_goose/unstable/session/rename", { sessionId, title }),
    updateSessionWorkingDir: (sessionId, workingDir) =>
      conn.request("_goose/unstable/session/working-dir/update", {
        sessionId,
        workingDir,
      }),
    exportSession: async (sessionId, format) => {
      const response = await conn.request<{ data: string }, Record<string, unknown>>(
        "_goose/unstable/session/export",
        { sessionId, format },
      );
      return redactText(response.data);
    },
    suggestQuestion: async (sessionId, context) => {
      const response = await conn.request<
        { suggestion?: string | null },
        Record<string, unknown>
      >("_goose/unstable/session/suggest", { sessionId, context });
      const suggestion =
        typeof response.suggestion === "string"
          ? response.suggestion.trim()
          : "";
      return suggestion || null;
    },
    listTools: async (sessionId) => {
      const response = await conn.request<
        { tools: ToolListItem[] },
        Record<string, unknown>
      >("_goose/unstable/tools/list", { sessionId });
      return response.tools ?? [];
    },
    listAgentMentions: async (options) => {
      const response = await conn.request<
        { agents: AgentMention[] },
        Record<string, unknown>
      >("_goose/unstable/agent-mentions/list", options);
      return response.agents ?? [];
    },
    setToolPermissions: (entries) =>
      conn.request("_goose/unstable/tools/permissions/set", {
        toolPermissions: entries,
      }),
    getContextReport: (sessionId) =>
      conn.request<ContextReport, Record<string, unknown>>(
        "_goose/unstable/context/report",
        { sessionId },
      ),
    dictationConfig: () =>
      conn.request<
        {
          providers: Record<
            string,
            {
              configured: boolean;
              description?: string;
              selectedModel?: string;
            }
          >;
        },
        Record<string, unknown>
      >("_goose/unstable/dictation/config", {}),
    transcribeDictation: async (audio, mimeType, provider) => {
      const response = await conn.request<
        { text: string },
        Record<string, unknown>
      >("_goose/unstable/dictation/transcribe", {
        audio,
        mimeType,
        provider,
      });
      return response.text;
    },
    getDiagnostics: async (sessionId, level) => {
      const response = await conn.request<
        { report: unknown },
        Record<string, unknown>
      >("_goose/unstable/diagnostics/get", { sessionId, level });
      return response.report;
    },
    listSchedules: async () => {
      const response = await conn.request<
        { jobs: ScheduledJob[] },
        Record<string, unknown>
      >("_goose/unstable/schedules/list", {});
      return response.jobs;
    },
    createSchedule: async (input) => {
      const response = await conn.request<
        { job: ScheduledJob },
        Record<string, unknown>
      >("_goose/unstable/schedules/create", {
        id: input.id,
        cron: input.cron,
        recipe: scheduleRecipe(input),
      });
      return response.job;
    },
    updateSchedule: async (scheduleId, cron) => {
      const response = await conn.request<
        { job: ScheduledJob },
        Record<string, unknown>
      >("_goose/unstable/schedules/update", { scheduleId, cron });
      return response.job;
    },
    deleteSchedule: (scheduleId) =>
      conn.request("_goose/unstable/schedules/delete", { scheduleId }),
    pauseSchedule: (scheduleId) =>
      conn.request("_goose/unstable/schedules/pause", { scheduleId }),
    unpauseSchedule: (scheduleId) =>
      conn.request("_goose/unstable/schedules/unpause", { scheduleId }),
    runScheduleNow: async (scheduleId) => {
      const response = await conn.request<
        RunScheduleResult,
        Record<string, unknown>
      >("_goose/unstable/schedules/run-now", { scheduleId });
      return response;
    },
    listScheduleSessions: (scheduleId, limit) =>
      conn.request("_goose/unstable/schedules/sessions/list", {
        scheduleId,
        limit,
      }),
    listRecipes: async () => {
      const response = await conn.request<
        { recipes: RecipeEntry[] },
        Record<string, unknown>
      >("_goose/unstable/recipes/list", {});
      return response.recipes;
    },
    saveRecipe: async (recipe, id) => {
      const response = await conn.request<
        { id: string },
        Record<string, unknown>
      >("_goose/unstable/recipes/save", {
        recipe,
        ...(id ? { id } : {}),
      });
      return { id: response.id };
    },
    decodeRecipe: async (deeplink) => {
      const response = await conn.request<
        { recipe: RecipeDefinition },
        Record<string, unknown>
      >("_goose/unstable/recipes/decode", { deeplink });
      return response.recipe;
    },
    encodeRecipe: async (recipe) => {
      const response = await conn.request<
        { deeplink: string },
        Record<string, unknown>
      >("_goose/unstable/recipes/encode", { recipe });
      return response.deeplink;
    },
    recipeToYaml: async (recipe) => {
      const response = await conn.request<
        { yaml: string },
        Record<string, unknown>
      >("_goose/unstable/recipes/to-yaml", { recipe });
      return response.yaml;
    },
    parseRecipe: async (content) => {
      const response = await conn.request<
        { recipe: RecipeDefinition },
        Record<string, unknown>
      >("_goose/unstable/recipes/parse", { content });
      return response.recipe;
    },
    deleteRecipe: (id) =>
      conn.request("_goose/unstable/recipes/delete", { id }),
    listExtensions: async () => {
      const response = await conn.request<
        ExtensionList,
        Record<string, unknown>
      >("_goose/unstable/config/extensions/list", {});
      return {
        extensions: response.extensions ?? [],
        available: response.available ?? [],
        warnings: response.warnings ?? [],
      };
    },
    setExtensionEnabled: (configKey, enabled) =>
      conn.request("_goose/unstable/config/extensions/set-enabled", {
        configKey,
        enabled,
      }),
    addExtension: (extension, enabled) =>
      conn.request("_goose/unstable/config/extensions/add", {
        extension,
        enabled,
      }),
    removeExtension: (configKey) =>
      conn.request("_goose/unstable/config/extensions/remove", { configKey }),
    listSkills: async (projectDir) => {
      const response = await conn.request<
        { sources: SkillEntry[] },
        Record<string, unknown>
      >("_goose/unstable/sources/list", {
        type: "skill",
        projectDir,
        includeProjectSources: false,
      });
      return response.sources;
    },
    listSkillLayers: async (projectDir) => {
      const response = await conn.request<
        { sources: SkillEntry[] },
        Record<string, unknown>
      >("_goose/unstable/sources/list", {
        type: "skill",
        projectDir,
        includeProjectSources: false,
        includeShadowed: true,
      });
      return response.sources;
    },
    createSkill: async (input, projectDir) => {
      const response = await conn.request<
        { source: SkillEntry },
        Record<string, unknown>
      >("_goose/unstable/sources/create", {
        type: "skill",
        name: input.name,
        description: input.description,
        content: input.content,
        target: input.global
          ? { scope: "global" }
          : { scope: "projectDir", projectDir },
      });
      return response.source;
    },
    updateSkill: async (entry, input) => {
      const response = await conn.request<
        { source: SkillEntry },
        Record<string, unknown>
      >("_goose/unstable/sources/update", {
        type: "skill",
        path: entry.path,
        name: input.name,
        description: input.description,
        content: input.content,
      });
      return response.source;
    },
    deleteSkill: (entry) =>
      conn.request("_goose/unstable/sources/delete", {
        type: "skill",
        path: entry.path,
      }),
    exportSkill: (entry) =>
      conn.request<
        { json: string; filename: string },
        Record<string, unknown>
      >("_goose/unstable/sources/export", {
        type: "skill",
        path: entry.path,
      }),
    importSkill: async (data, projectDir, global) => {
      const response = await conn.request<
        { sources: SkillEntry[] },
        Record<string, unknown>
      >("_goose/unstable/sources/import", {
        data,
        target: global
          ? { scope: "global" }
          : { scope: "projectDir", projectDir },
      });
      return response.sources ?? [];
    },
    listApps: async () => {
      const response = await conn.request<
        { apps: GooseApp[] },
        Record<string, unknown>
      >("_goose/unstable/apps/list", {});
      return response.apps;
    },
    importApp: (html) =>
      conn.request<
        { name: string; message: string },
        Record<string, unknown>
      >("_goose/unstable/apps/import", { html }),
    exportApp: async (name) => {
      const response = await conn.request<
        { html: string },
        Record<string, unknown>
      >("_goose/unstable/apps/export", { name });
      return response.html;
    },
    deleteApp: (name) =>
      conn.request<
        { name: string; message: string },
        Record<string, unknown>
      >("_goose/unstable/apps/delete", { name }),
    listSlashCommands: async (cwd, sessionId) => {
      const response = await conn.request<
        {
          availableCommands?: Array<{
            name: string;
            description: string;
            input?: { hint?: string } | null;
          }>;
        },
        Record<string, unknown>
      >("_goose/unstable/slash-commands/list", {
        cwd,
        ...(sessionId ? { sessionId } : {}),
      });
      return (response.availableCommands ?? []).map((command) => ({
        name: command.name,
        description: command.description,
        inputHint: command.input?.hint ?? null,
      }));
    },
    onSessionUpdate: (handler) => {
      updateHandler = handler;
    },
    onCustomNotification: (handler) => {
      customNotificationHandler = handler;
    },
    onPermissionRequest: (handler) => {
      permissionHandler = handler;
    },
    onElicitationRequest: (handler) => {
      elicitationHandler = handler;
    },
    onClosed: (handler) => {
      closedHandler = handler;
    },
    close: () => socket.close(),
  };
}
