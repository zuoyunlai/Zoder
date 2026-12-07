export interface DictationDeps {
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createRecorder?: (stream: MediaStream, mimeType: string) => MediaRecorder;
  encode?: (chunks: Blob[], mimeType: string) => Promise<string>;
}

export interface DictationResult {
  base64: string;
  mimeType: string;
}

export interface DictationRecorder {
  stop(): Promise<DictationResult>;
}

const MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
];

function pickMimeType(): string {
  if (
    typeof MediaRecorder === "undefined" ||
    typeof MediaRecorder.isTypeSupported !== "function"
  ) {
    return "";
  }
  return MIME_CANDIDATES.find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
}

function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

function defaultGetUserMedia(
  constraints: MediaStreamConstraints,
): Promise<MediaStream> {
  const media = globalThis.navigator?.mediaDevices;
  if (!media?.getUserMedia) {
    return Promise.reject(new Error("当前环境不支持麦克风"));
  }
  return media.getUserMedia(constraints);
}

function encodeAudio(chunks: Blob[], mimeType: string): Promise<string> {
  const blob = new Blob(chunks, { type: mimeType });
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      resolve(result.includes(",") ? result.split(",")[1] : result);
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error("无法读取录音数据"));
    reader.readAsDataURL(blob);
  });
}

export async function startDictation(
  deps: DictationDeps = {},
): Promise<DictationRecorder> {
  const getUserMedia = deps.getUserMedia ?? defaultGetUserMedia;
  const createRecorder =
    deps.createRecorder ??
    ((stream: MediaStream, mimeType: string) =>
      new MediaRecorder(stream, mimeType ? { mimeType } : undefined));
  const encode = deps.encode ?? encodeAudio;

  const stream = await getUserMedia({ audio: true });
  const mimeType = pickMimeType();
  let recorder: MediaRecorder;
  try {
    recorder = createRecorder(stream, mimeType);
  } catch (error) {
    stopTracks(stream);
    throw error;
  }

  const chunks: Blob[] = [];
  recorder.addEventListener("dataavailable", (event) => {
    if (event.data && event.data.size > 0) chunks.push(event.data);
  });
  recorder.start();

  return {
    stop: () =>
      new Promise((resolve, reject) => {
        recorder.addEventListener(
          "stop",
          () => {
            stopTracks(stream);
            const actualType = recorder.mimeType || mimeType || "audio/webm";
            encode(chunks, actualType)
              .then((base64) => resolve({ base64, mimeType: actualType }))
              .catch(reject);
          },
          { once: true },
        );
        try {
          recorder.stop();
        } catch (error) {
          stopTracks(stream);
          reject(error);
        }
      }),
  };
}
