import type { Stream } from "@agentclientprotocol/sdk";

export interface AcpSocket {
  send(data: string): void;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  removeEventListener?(
    type: string,
    listener: (event: { data?: unknown }) => void,
  ): void;
  close(): void;
}

export function createWebSocketStream(socket: AcpSocket): Stream {
  let closed = false;
  const cleanups: Array<() => void> = [];

  const detach = () => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  };
  const closeSocket = () => {
    detach();
    try {
      socket.close();
    } catch {
      // Closing an already-closed socket is a no-op.
    }
  };

  const readable = new ReadableStream({
    start(controller) {
      const finish = (error?: Error) => {
        if (closed) return;
        closed = true;
        if (error) {
          closeSocket();
        } else {
          detach();
        }
        try {
          if (error) controller.error(error);
          else controller.close();
        } catch {
          // The consumer cancelled the stream first.
        }
      };

      const onMessage = (event: { data?: unknown }) => {
        if (closed) return;
        if (typeof event.data !== "string") {
          finish(new Error("invalid ACP frame"));
          return;
        }
        try {
          controller.enqueue(JSON.parse(event.data));
        } catch {
          finish(new Error("invalid ACP frame"));
        }
      };
      const onClose = () => finish();
      const onError = () => finish(new Error("websocket error"));

      socket.addEventListener("message", onMessage);
      socket.addEventListener("close", onClose);
      socket.addEventListener("error", onError);
      cleanups.push(
        () => socket.removeEventListener?.("message", onMessage),
        () => socket.removeEventListener?.("close", onClose),
        () => socket.removeEventListener?.("error", onError),
      );
    },
    cancel() {
      closed = true;
      closeSocket();
    },
  });

  const writable = new WritableStream({
    write(message) {
      if (closed) throw new Error("websocket closed");
      socket.send(JSON.stringify(message));
    },
    close() {
      closed = true;
      closeSocket();
    },
    abort() {
      closed = true;
      closeSocket();
    },
  });

  return { readable, writable };
}
