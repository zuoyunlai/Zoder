/**
 * The three ports one e2e run needs, resolved from a single env var.
 *
 * `ZODER_E2E_PORT` used to move only the vite preview port, so the two
 * fake-agent servers stayed pinned to 4399/4400 and two worktrees running the
 * e2e lane in parallel fought over them.  The shapes below keep the defaults
 * byte-identical to the pinned ones while letting one value move all three:
 *
 * - unset              -> preview 4173, fake agent 4399, bridge 4400
 * - `<n>`              -> preview `<n>`, fake agent `<n> + 1`, bridge `<n> + 2`
 * - `<p>,<f>,<b>`      -> the three ports spelled out, in that order
 *
 * The single-value form is what the presubmit gate uses (`ZODER_E2E_PORT=4520`
 * -> 4520/4521/4522), so one command moves every listener off the pinned pair.
 */

const DEFAULT_PREVIEW_PORT = 4173;
const DEFAULT_FAKE_AGENT_PORT = 4399;
const DEFAULT_BRIDGE_AGENT_PORT = 4400;

function parsePort(value, label) {
  const port = Number(value);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`invalid ${label} port in ZODER_E2E_PORT: ${value}`);
  }
  return port;
}

/**
 * @param {string | undefined | null} raw the raw `ZODER_E2E_PORT` value
 * @returns {{preview: number, fake: number, bridge: number}}
 */
export function resolvePorts(raw) {
  const value = (raw ?? "").trim();
  if (!value) {
    return {
      preview: DEFAULT_PREVIEW_PORT,
      fake: DEFAULT_FAKE_AGENT_PORT,
      bridge: DEFAULT_BRIDGE_AGENT_PORT,
    };
  }
  const parts = value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 1) {
    const base = parsePort(parts[0], "preview");
    return { preview: base, fake: base + 1, bridge: base + 2 };
  }
  if (parts.length === 3) {
    return {
      preview: parsePort(parts[0], "preview"),
      fake: parsePort(parts[1], "fake agent"),
      bridge: parsePort(parts[2], "bridge"),
    };
  }
  throw new Error(
    `ZODER_E2E_PORT must be one port or three comma-separated ports: ${value}`,
  );
}

const ports = resolvePorts(process.env.ZODER_E2E_PORT);

export const PREVIEW_PORT = ports.preview;
export const FAKE_AGENT_PORT = ports.fake;
export const BRIDGE_AGENT_PORT = ports.bridge;

/** The ACP websocket the specs hand to the app through the pairing URL. */
export const FAKE_AGENT_WS_URL = `ws://127.0.0.1:${FAKE_AGENT_PORT}/acp`;
/** The stdio-bridge flavour of the same fake agent. */
export const BRIDGE_AGENT_WS_URL = `ws://127.0.0.1:${BRIDGE_AGENT_PORT}/acp`;
