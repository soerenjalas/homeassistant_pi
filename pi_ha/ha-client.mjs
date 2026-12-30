// Minimal read-only HA core API client for approval-card enrichment: friendly names and
// current states for entity_ids referenced in a tool call. Best-effort by design — errors,
// unknown entities, and missing tokens yield null so approvals never depend on this.

// HA entity ids are domain.object_id; all real domains are at least 2 characters, which keeps
// false positives (e.g. "a.b") out of the state lookups.
const ENTITY_ID_RE = /^[a-z_][a-z0-9_]+\.[a-z0-9_]+$/;

// Recursively collect strings that look like HA entity ids (domain.object_id) from tool input.
export function extractEntityIds(value, out = new Set(), depth = 0) {
  if (depth > 6) return [...out];
  if (typeof value === "string") {
    if (ENTITY_ID_RE.test(value)) out.add(value);
  } else if (Array.isArray(value)) {
    for (const item of value) extractEntityIds(item, out, depth + 1);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) extractEntityIds(item, out, depth + 1);
  }
  return [...out];
}

export function createHaClient({ token, baseUrl = "http://supervisor/core/api", fetchImpl = fetch, cacheTtlMs = 30000 }) {
  if (!token) return null;
  const cache = new Map(); // entityId -> { at, value } — negative results are cached too
  return {
    async getState(entityId) {
      const cached = cache.get(entityId);
      if (cached && Date.now() - cached.at < cacheTtlMs) return cached.value;
      let value = null;
      try {
        const response = await fetchImpl(`${baseUrl}/states/${encodeURIComponent(entityId)}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(5000),
        });
        if (response.ok) {
          const data = await response.json();
          value = {
            entity_id: typeof data.entity_id === "string" ? data.entity_id : entityId,
            state: typeof data.state === "string" ? data.state : String(data.state ?? "unknown"),
            friendly_name: typeof data.attributes?.friendly_name === "string" ? data.attributes.friendly_name : null,
            unit: typeof data.attributes?.unit_of_measurement === "string" ? data.attributes.unit_of_measurement : null,
          };
        }
      } catch {
        value = null;
      }
      cache.set(entityId, { at: Date.now(), value });
      return value;
    },
  };
}
