export type SessionTab = "chat" | "review";

export interface NotificationLinkTarget {
  serverId: string;
  sessionId: string;
  tab?: SessionTab;
}

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,100}$/;

export function validateNotificationParams(params: {
  serverId?: string | string[];
  sessionId?: string | string[];
  tab?: string | string[];
}): NotificationLinkTarget | null {
  const serverId = Array.isArray(params.serverId) ? params.serverId[0] ?? "" : params.serverId ?? "";
  const sessionId = Array.isArray(params.sessionId) ? params.sessionId[0] ?? "" : params.sessionId ?? "";
  const rawTab = Array.isArray(params.tab) ? params.tab[0] : params.tab;
  if (!SAFE_ID_RE.test(serverId) || !SAFE_ID_RE.test(sessionId)) return null;
  if (rawTab === "chat" || rawTab === "review") {
    return { serverId, sessionId, tab: rawTab };
  }
  return { serverId, sessionId };
}

export function parseNotificationLink(value: string): NotificationLinkTarget | null {
  if (value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "mypi:" || url.host !== "session") return null;
    return validateNotificationParams({
      serverId: url.searchParams.get("serverId") ?? "",
      sessionId: url.searchParams.get("sessionId") ?? "",
      tab: url.searchParams.get("tab") ?? undefined,
    });
  } catch {
    return null;
  }
}
