import { describe, expect, it } from "vitest";
import { createWebSocketStream, type AcpSocket } from "./stream";

class FakeSocket implements AcpSocket {
  sent: string[] = [];
  closeCount = 0;
  private listeners = new Map<string, Set<(event: { data?: string }) => void>>();

  send(data: string) {
    this.sent.push(data);
  }

  addEventListener(type: string, listener: (event: { data?: string }) => void) {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(
    type: string,
    listener: (event: { data?: string }) => void,
  ) {
    this.listeners.get(type)?.delete(listener);
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  close() {
    this.closeCount += 1;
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

  it("closes the readable side only once", async () => {
    const socket = new FakeSocket();
    const stream = createWebSocketStream(socket);
    const reader = stream.readable.getReader();

    expect(() => {
      socket.close();
      socket.close();
    }).not.toThrow();
    await expect(reader.read()).resolves.toEqual({
      done: true,
      value: undefined,
    });
    expect(socket.listenerCount("message")).toBe(0);
  });

  it("ignores messages that arrive after close", async () => {
    const socket = new FakeSocket();
    const stream = createWebSocketStream(socket);
    const reader = stream.readable.getReader();

    socket.close();
    expect(() => socket.emit("message", { data: "{}" })).not.toThrow();
    await expect(reader.read()).resolves.toEqual({ done: true, value: undefined });
  });

  it("detaches socket listeners and closes the socket on cancel", async () => {
    const socket = new FakeSocket();
    const stream = createWebSocketStream(socket);
    const reader = stream.readable.getReader();
    expect(socket.listenerCount("message")).toBe(1);

    await reader.cancel();

    expect(socket.closeCount).toBe(1);
    expect(socket.listenerCount("message")).toBe(0);
    expect(socket.listenerCount("close")).toBe(0);
    expect(socket.listenerCount("error")).toBe(0);
  });

  it("rejects writes after the stream is closed", async () => {
    const socket = new FakeSocket();
    const stream = createWebSocketStream(socket);
    const writer = stream.writable.getWriter();

    await writer.close();

    expect(socket.closeCount).toBe(1);
    expect(socket.listenerCount("message")).toBe(0);
    await expect(
      writer.write({ jsonrpc: "2.0", id: 3, method: "ping" }),
    ).rejects.toThrow();
    expect(socket.sent).toEqual([]);
  });

  it("errors the readable side on malformed JSON", async () => {
    const socket = new FakeSocket();
    const stream = createWebSocketStream(socket);
    const reader = stream.readable.getReader();

    socket.emit("message", { data: "not-json" });

    await expect(reader.read()).rejects.toThrow("invalid ACP frame");
    expect(socket.closeCount).toBe(1);
    expect(socket.listenerCount("message")).toBe(0);
    expect(socket.listenerCount("close")).toBe(0);
  });
});
