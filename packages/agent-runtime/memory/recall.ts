import { request, type Hit, type Page } from "@agent-runtime/memory/client";
import { matchMemories, memoryQuery, type Memory } from "@agent-runtime/memory/records";
import { scopeOf, useSession } from "@desktop/chat/session";
import { syncMemory, useProjection } from "@agent-runtime/memory/projection";

function fromHit(hit: Hit): Memory {
  const turn = hit.citations.find(
    (c) => c.kind === "turn" && c.locator.role === "user",
  );
  const point = turn?.native_key.split(":").map(Number);
  return {
    id: hit.memory_id,
    category: hit.kind,
    text: hit.excerpt,
    version: hit.version,
    outbound: hit.outbound,
    personal: true,
    source: point ? { chat: point[0], step: point[1] } : undefined,
  };
}

// Keep bilingual intent/date parsing in one place. Rust intersects those candidates
// with the current authorized records and returns budgeted citations.
export async function recall(q: string, local: boolean) {
  await syncMemory();
  const state = useSession.getState();
  const scope_id = scopeOf(state);
  const prefs = useProjection.getState().includePrefs;
  const category = memoryQuery(q);
  const matches = matchMemories(q, state.memories, local);
  const topic = q
    .match(
      /(?:为什么|为何).{0,8}?(?:选择|选用|选|采用|用)\s*([\w.-]+)|\b(?:choose|chose|use|pick)\s+([\w.-]+)/i,
    )
    ?.slice(1)
    .find(Boolean);
  const fields = topic
    ? { query: topic, kinds: ["decision"] }
    : { ids: matches.map((m) => m.id).slice(0, 200) };
  const page = await request<Page>("fetch", { scope_id, ...fields });
  const rows: Memory[] = [];
  for (const hit of page.hits) {
    const m = state.memories.find(
      (v) => v.id === hit.memory_id && v.version === hit.version,
    );
    if (m && m.text === hit.excerpt)
      rows.push({ ...m, outbound: hit.outbound });
  }
  if (
    prefs &&
    scope_id !== "personal" &&
    (!category || category === "preference" || category === "all")
  ) {
    const personal = await request<Page>("fetch", {
      scope_id: "personal",
      personal_preferences: true,
      kinds: ["preference"],
    });
    const extra = personal.hits.map(fromHit);
    if (
      state.selected !== useSession.getState().selected ||
      !useProjection.getState().includePrefs
    )
      throw "referenceError";
    useProjection.setState({ preferences: extra });
    rows.push(...matchMemories(q, extra, local));
  }
  if (
    state.selected !== useSession.getState().selected ||
    state.memories !== useSession.getState().memories
  )
    throw "referenceError";
  return rows.slice(0, 5);
}
