import { ClientSideConnection } from "@agentclientprotocol/sdk";
import type {
  LoadSessionResponse,
  McpServer,
  NewSessionResponse,
  PromptResponse,
  SessionNotification,
  SetSessionConfigOptionResponse,
} from "@agentclientprotocol/sdk";
import { createWebSocketStream, type AcpSocket } from "./stream";

export interface ConnectOptions {
  acpUrl: string;
  token: string;
  WebSocketImpl?: typeof WebSocket;
  retryDelayMs?: number;
}

export interface AcpConnection {
  initialize(): Promise<unknown>;
  listSessions(cwd: string): Promise<unknown>;
  listAllSessions?: () => Promise<unknown>;
  newSession(cwd: string, mcpServers?: McpServer[]): Promise<NewSessionResponse>;
  loadSession(
    sessionId: string,
    cwd: string,
    mcpServers?: McpServer[],
  ): Promise<LoadSessionResponse>;
  prompt(sessionId: string, text: string): Promise<PromptResponse>;
  cancel(sessionId: string): Promise<void>;
  setMode(sessionId: string, modeId: string): Promise<unknown>;
  setConfigOption(
    sessionId: string,
    configId: string,
    value: string,
  ): Promise<SetSessionConfigOptionResponse>;
  deleteSession?: (sessionId: string) => Promise<unknown>;
  archiveSession?: (sessionId: string) => Promise<unknown>;
  unarchiveSession?: (sessionId: string) => Promise<unknown>;
  renameSession?: (sessionId: string, title: string) => Promise<unknown>;
  exportSession?: (
    sessionId: string,
    format: "markdown" | "json",
  ) => Promise<string>;
  onSessionUpdate(handler: (notification: SessionNotification) => void): void;
  onCustomNotification?(handler: (params: unknown) => void): void;
  onPermissionRequest(handler: (request: unknown) => Promise<unknown>): void;
  onClosed(handler: () => void): void;
  close(): void;
}

async function openSocket(
  WebSocketCtor: typeof WebSocket,
  url: string,
  retryDelayMs: number,
): Promise<AcpSocket> {
  const attempts = 20;
  let lastError: unknown = new Error("websocket error");

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let socket: AcpSocket | null = null;
    try {
      socket = new WebSocketCtor(url) as unknown as AcpSocket;
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        socket?.addEventListener("open", () => {
          if (settled) return;
          settled = true;
          resolve();
        });
        socket?.addEventListener("error", () => {
          if (settled) return;
          settled = true;
          reject(new Error("websocket error"));
        });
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
  const url = `${options.acpUrl}?token=${encodeURIComponent(options.token)}`;
  const WebSocketCtor = options.WebSocketImpl ?? WebSocket;
  const retryDelay = options.retryDelayMs ?? 300;
  const socket = await openSocket(WebSocketCtor, url, retryDelay);

  const stream = createWebSocketStream(socket);

  let updateHandler = (_notification: SessionNotification) => {};
  let customNotificationHandler = (_params: unknown) => {};
  let permissionHandler: (request: unknown) => Promise<unknown> = async () => ({
    outcome: { outcome: "cancelled" },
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

  socket.addEventListener("close", notifyClosed);
  void conn.closed.then(notifyClosed).catch(() => {});

  return {
    initialize: () =>
      conn.initialize({
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          _meta: { goose: { customNotifications: true } },
        },
        clientInfo: { name: "RustCode", version: "0.1.0" },
      }),
    listSessions: (cwd) => conn.listSessions({ cwd }),
    listAllSessions: () => conn.listSessions({}),
    newSession: (cwd, mcpServers = []) =>
      conn.newSession({ cwd, mcpServers }),
    loadSession: (sessionId, cwd, mcpServers = []) =>
      conn.loadSession({ sessionId, cwd, mcpServers }),
    prompt: (sessionId, text) =>
      conn.prompt({ sessionId, prompt: [{ type: "text", text }] }),
    cancel: async (sessionId) => {
      await conn.cancel({ sessionId });
    },
    setMode: (sessionId, modeId) =>
      conn.setSessionMode({ sessionId, modeId }),
    setConfigOption: (sessionId, configId, value) =>
      conn.setSessionConfigOption({ sessionId, configId, value }),
    deleteSession: (sessionId) => conn.deleteSession({ sessionId }),
    archiveSession: (sessionId) =>
      conn.request("_goose/unstable/session/archive", { sessionId }),
    unarchiveSession: (sessionId) =>
      conn.request("_goose/unstable/session/unarchive", { sessionId }),
    renameSession: (sessionId, title) =>
      conn.request("_goose/unstable/session/rename", { sessionId, title }),
    exportSession: async (sessionId, format) => {
      const response = await conn.request<{ data: string }, Record<string, unknown>>(
        "_goose/unstable/session/export",
        { sessionId, format },
      );
      return response.data;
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
    onClosed: (handler) => {
      closedHandler = handler;
    },
    close: () => socket.close(),
  };
}
