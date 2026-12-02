import type { SessionStatus, SessionSummary } from "@mypi/shared";

export type InboxGroupKey = "needs_you" | "running" | "ready" | "shipped" | "archived";

export interface InboxSections {
  needsYou: SessionSummary[];
  running: SessionSummary[];
  ready: SessionSummary[];
  shipped: SessionSummary[];
  archived: SessionSummary[];
}

/**
 * Derive an effective status even when talking to a pre-M2 daemon that omits `status`.
 */
export function effectiveSessionStatus(session: SessionSummary): SessionStatus {
  if (session.archivedAt) return "archived";
  if (session.status) return session.status;
  if (session.prUrl && session.prState === "open") return "shipped";
  if (session.busy) return "running";
  if (session.question) return "needs_you";
  return session.entryCount > 0 ? "done" : "idle";
}

/**
 * Group sessions into the M3 inbox order:
 * Needs you -> Running -> Ready to ship -> Shipped (+ Archived disclosure).
 * Idle sessions (freshly created, no messages yet) appear in Ready to ship so they stay accessible.
 */
export function groupSessionsForInbox(sessions: SessionSummary[]): InboxSections {
  const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
  const sections: InboxSections = {
    needsYou: [],
    running: [],
    ready: [],
    shipped: [],
    archived: [],
  };

  for (const session of sorted) {
    const status = effectiveSessionStatus(session);
    switch (status) {
      case "needs_you":
        sections.needsYou.push(session);
        break;
      case "running":
        sections.running.push(session);
        break;
      case "shipped":
        sections.shipped.push(session);
        break;
      case "archived":
        sections.archived.push(session);
        break;
      case "done":
      case "idle":
      default:
        sections.ready.push(session);
        break;
    }
  }
  return sections;
}

export function repoDisplayName(session: SessionSummary): string {
  const raw = session.repoPath || session.cwd || "";
  const cleaned = raw.replace(/\/+$/, "");
  const parts = cleaned.split("/").filter(Boolean);
  return parts[parts.length - 1] || cleaned || "workspace";
}

export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (diffSec < 45) return "now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  return new Date(timestamp).toLocaleDateString();
}
