import type { SessionInfo } from "@agentclientprotocol/sdk";

export function isArchived(session: SessionInfo): boolean {
  const value = session._meta?.archivedAt;
  return typeof value === "string" && value.length > 0;
}

export function formatSessionTime(value?: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
