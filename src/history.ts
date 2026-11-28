import type { Activity, Message } from "./api";

// Old histories have timestamps but no turnId. Infer ownership without rewriting them.
export function groupActivities(messages: Message[], activities: Activity[]) {
  const users = messages.filter((m) => m.role === "user");
  const ids = new Set(users.map((m) => m.id));
  const groups = new Map<string, Activity[]>();
  for (const activity of activities) {
    if (!["tool", "proposal"].includes(activity.type)) continue;
    const owner = activity.turnId
      ? ids.has(activity.turnId)
        ? activity.turnId
        : undefined
      : users.filter((m) => m.createdAt <= (activity.createdAt ?? -1)).at(-1)
          ?.id;
    if (!owner) continue;
    const entries = groups.get(owner) || [];
    entries.push(activity);
    groups.set(owner, entries);
  }
  return groups;
}
