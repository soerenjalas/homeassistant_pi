// Approval notifications via Home Assistant persistent notifications.
// When a write approval stays pending past `delayMs` (the user is probably not watching the
// panel), create a persistent notification deep-linking back into the Pi panel; dismiss it as
// soon as the approval resolves (answered, denied, stopped, or expired). Best-effort: callers
// catch failures so HA API problems never block the approval flow itself.

const DEFAULT_BASE_URL = "http://supervisor/core/api";
export const DEFAULT_NOTIFY_DELAY_MS = 20000;

export function createNotifier({ token, baseUrl = DEFAULT_BASE_URL, enabled = true, delayMs = DEFAULT_NOTIFY_DELAY_MS, redact = (t) => t, fetchImpl = fetch, log = () => {} }) {
  if (!enabled || !token) return null;
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const notificationId = (userId) => `pi_approval_${String(userId || "unknown").toLowerCase().replace(/[^a-z0-9_]/g, "_")}`;

  async function post(path, body) {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`HA API ${path} returned ${response.status}`);
  }

  return {
    delayMs,
    async notifyPending({ userId, tool, input }) {
      const name = String(tool).replace(/^mcp__[a-z0-9_]+__/, "");
      let args = "{}";
      try { args = JSON.stringify(input, null, 2).slice(0, 600); } catch { /* keep {} */ }
      const message = redact(
        `Pi wartet auf deine Bestätigung für \`${name}\`:\n\n\`\`\`\n${args}\n\`\`\`\n\n[Pi öffnen](/pi_ha/)`,
      );
      await post("/persistent_notification/create", {
        notification_id: notificationId(userId),
        title: "Pi: Aktion bestätigen",
        message,
      });
    },
    async dismiss(userId) {
      await post("/persistent_notification/dismiss", { notification_id: notificationId(userId) });
    },
    log,
  };
}
