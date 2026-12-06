import type { Stream } from "@agentclientprotocol/sdk";

export interface AcpSocket {
  send(data: string): void;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  close(): void;
}

export function createWebSocketStream(socket: AcpSocket): Stream {
  let closed = false;

  const readable = new ReadableStream({
    start(controller) {
      socket.addEventListener("message", (event) => {
        if (closed) return;
        if (typeof event.data !== "string") {
          controller.error(new Error("invalid ACP frame"));
          return;
        }
        try {
          controller.enqueue(JSON.parse(event.data));
        } catch {
          controller.error(new Error("invalid ACP frame"));
        }
      });

      const closeOnce = () => {
        if (closed) return;
        closed = true;
        controller.close();
      };

      socket.addEventListener("close", closeOnce);
      socket.addEventListener("error", () => {
        if (closed) return;
        closed = true;
        controller.error(new Error("websocket error"));
      });
    },
  });

  const writable = new WritableStream({
    write(message) {
      socket.send(JSON.stringify(message));
    },
  });

  return { readable, writable };
}
