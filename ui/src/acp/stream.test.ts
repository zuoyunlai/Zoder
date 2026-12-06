import { describe, expect, it } from "vitest";
import { createWebSocketStream, type AcpSocket } from "./stream";

class FakeSocket implements AcpSocket {
  sent: string[] = [];
  private listeners = new Map<string, Set<(event: { data?: string }) => void>>();

  send(data: string) {
    this.sent.push(data);
  }

  addEventListener(type: string, listener: (event: { data?: string }) => void) {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  close() {
    this.emit("close", {});
  }

  emit(type: string, event: { data?: string }) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

describe("createWebSocketStream", () => {
  it("parses incoming message frames into JSON-RPC objects", async () => {
    const socket = new FakeSocket();
    const stream = createWebSocketStream(socket);
    const reader = stream.readable.getReader();

    socket.emit("message", {
      data: JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }),
    });

    await expect(reader.read()).resolves.toEqual({
      done: false,
      value: { jsonrpc: "2.0", id: 1, result: {} },
    });
  });

  it("serializes outgoing objects into single JSON frames", async () => {
    const socket = new FakeSocket();
    const stream = createWebSocketStream(socket);
    const writer = stream.writable.getWriter();

    await writer.write({ jsonrpc: "2.0", id: 2, method: "initialize" });

    expect(socket.sent).toEqual([
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "initialize" }),
    ]);
  });

  it("closes the readable side only once", () => {
    const socket = new FakeSocket();
    createWebSocketStream(socket);

    expect(() => {
      socket.close();
      socket.close();
    }).not.toThrow();
  });

  it("ignores messages that arrive after close", async () => {
    const socket = new FakeSocket();
    const stream = createWebSocketStream(socket);
    const reader = stream.readable.getReader();

    socket.close();
    expect(() => socket.emit("message", { data: "{}" })).not.toThrow();
    await expect(reader.read()).resolves.toEqual({ done: true, value: undefined });
  });

  it("errors the readable side on malformed JSON", async () => {
    const socket = new FakeSocket();
    const stream = createWebSocketStream(socket);
    const reader = stream.readable.getReader();

    socket.emit("message", { data: "not-json" });

    await expect(reader.read()).rejects.toThrow("invalid ACP frame");
  });
});
