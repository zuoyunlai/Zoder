import { describe, expect, it, vi } from "vitest";
import { startDictation } from "./dictation";

function fakeStream() {
  const track = { stop: vi.fn() };
  return {
    track,
    stream: { getTracks: () => [track] } as unknown as MediaStream,
  };
}

function fakeRecorder(mimeType = "audio/webm;codecs=opus") {
  const listeners = new Map<string, (event: unknown) => void>();
  return {
    mimeType,
    start: vi.fn(),
    stop: vi.fn(),
    addEventListener: vi.fn((type: string, handler: (event: unknown) => void) => {
      listeners.set(type, handler);
    }),
    emit(type: string, event: unknown) {
      listeners.get(type)?.(event);
    },
  };
}

describe("startDictation", () => {
  it("records audio and encodes it when stopped", async () => {
    const { track, stream } = fakeStream();
    const recorder = fakeRecorder();
    const handle = await startDictation({
      getUserMedia: async () => stream,
      createRecorder: () => recorder as unknown as MediaRecorder,
      encode: async () => "YXVkaW8=",
    });

    expect(recorder.start).toHaveBeenCalledTimes(1);

    const pending = handle.stop();
    recorder.emit("dataavailable", { data: { size: 3 } });
    recorder.emit("stop", {});

    await expect(pending).resolves.toEqual({
      base64: "YXVkaW8=",
      mimeType: "audio/webm;codecs=opus",
    });
    expect(recorder.stop).toHaveBeenCalledTimes(1);
    expect(track.stop).toHaveBeenCalledTimes(1);
  });

  it("propagates microphone errors", async () => {
    await expect(
      startDictation({
        getUserMedia: async () => {
          throw new Error("麦克风被拒绝");
        },
      }),
    ).rejects.toThrow("麦克风被拒绝");
  });
});
