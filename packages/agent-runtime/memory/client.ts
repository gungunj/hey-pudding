import { invoke } from "@tauri-apps/api/core";
import { errorCode } from "@agent-runtime/ipc";
import type { Category, Memory } from "@agent-runtime/memory/records";
import type { Trip } from "@agent-runtime/memory/memory";

export type Visibility = "private" | "local_only" | "shared";
export type EvidenceKind =
  | "turn"
  | "material"
  | "wiki"
  | "user_action"
  | "agent";
export type ConfirmationState = "pending" | "confirmed" | "rejected";
export type MemoryStatus = "active" | "superseded" | "withdrawn" | "expired" | "forgotten";

export type MemoryQueryAction =
  | "fetch"
  | "evidence_lookup"
  | "inspect"
  | "turn_context"
  | "changes_since"
  | "list_scopes"
  | "projection"
  | "mcp_status"
  | "mcp_grant"
  | "mcp_install"
  | "mcp_revoke"
  | "mcp_share";

export type MemoryMutationAction =
  | "create_scope"
  | "update_scope"
  | "store"
  | "confirm"
  | "reject"
  | "resolve_review"
  | "correct"
  | "reschedule"
  | "undo"
  | "forget";

export type MemoryAction = MemoryQueryAction | MemoryMutationAction;

export type Scope = {
  id: string;
  kind: "personal" | "global" | "project";
  label: string;
  visibility: Visibility;
  revision: number;
};
export type Projection = {
  memories: Memory[];
  trip?: Trip;
  scope: Scope;
  snapshot_seq: number;
  pending_count?: number;
};
export type EventInfo = {
  start_date?: string | null;
  end_date?: string | null;
  due_date?: string | null;
  zone?: string | null;
  route_open?: boolean | null;
  note?: string | null;
};
export type Hit = {
  outbound: boolean;
  memory_id: string;
  version: number;
  title: string;
  excerpt: string;
  kind: Category;
  confirmation: ConfirmationState | string;
  evidence_count?: number;
  updated_at?: number;
  semantic_key?: string | null;
  event?: EventInfo | null;
  citations: Evidence[];
};
export type Evidence = {
  source_id: string;
  session_id?: string;
  kind: EvidenceKind | string;
  native_key: string;
  revision: string;
  locator: { role?: string; start?: number; end?: number; page?: number };
};
export type Passage = {
  excerpt: string;
  title: string;
  ordinal: number;
  citation: Evidence;
  format: "text" | "pdf" | "jpeg" | "png" | "wiki";
};
export type Page = {
  pending_count?: number;
  passages: Passage[];
  hits: Hit[];
  next_cursor?: string;
  snapshot_seq: number;
  truncated: boolean;
};
export type ChangeSnapshot = {
  body?: string;
  event?: EventInfo | null;
};
export type Change = {
  seq: number;
  caller_id?: string;
  versions: Record<string, number>;
  action: string;
  before?: ChangeSnapshot | null;
  after?: ChangeSnapshot | null;
  choice?: string | null;
  turn_key?: string | null;
  undoable: boolean;
  created_at: number;
};
export type Detail = {
  related?: {
    reason: "duplicate" | "conflict";
    memory: Detail["memory"];
    evidence: Evidence[];
  };
  memory: {
    id: string;
    scope_id: string;
    title: string;
    body: string;
    semantic_key?: string;
    kind: Category;
    confirmation: ConfirmationState | string;
    status: MemoryStatus | string;
    version: number;
    reason?: string;
    visibility: Visibility | string;
    supersedes_id?: string;
    event?: EventInfo;
  };
  evidence: Evidence[];
  history: Change[];
  next_before_seq?: number;
};
export type TurnContextMemory = {
  id: string;
  scope_id: string;
  status: "current" | "historical" | "unavailable" | "forgotten" | "expired";
  kind?: Category;
  title?: string;
  body?: string;
  version?: number | null;
  current_version?: number;
  confirmation?: ConfirmationState | string;
  event?: EventInfo | null;
  source?: { chat: number; step: number } | null;
};

export type TurnContextChange = {
  id: string;
  scope_id: string;
  change_kind: "created" | "updated" | "pending";
  kind: Category;
  title: string;
  body: string;
  version: number;
  confirmation: ConfirmationState | string;
  status: MemoryStatus | string;
  event?: TurnContextMemory["event"];
  source?: { chat: number; step: number } | null;
  undo_seq?: number | null;
  undo_versions?: Record<string, number> | null;
};

export type TurnContextResponse = {
  sent_memories: TurnContextMemory[];
  local_memories: TurnContextMemory[];
  changes: TurnContextChange[];
};

export type UnifiedEvidenceKind = "memory" | "wiki" | "material" | "turn";
export type UnifiedEvidenceOrigin =
  | "user_stated"
  | "observed"
  | "suggested"
  | "inferred";
export type UnifiedEvidenceRole = "primary" | "context";

export type EvidenceLocator = {
  role?: string;
  page?: number;
  start?: number;
  end?: number;
};

export type EvidenceSourceRef = {
  kind: UnifiedEvidenceKind;
  scope_id: string;
  native_key: string;
  revision: string;
  content_digest: string;
};

export type EvidenceSpan = {
  source_ref: EvidenceSourceRef;
  locator: EvidenceLocator;
  role: UnifiedEvidenceRole;
  excerpt: string;
};

export type EvidenceHit = {
  kind: UnifiedEvidenceKind;
  origin: UnifiedEvidenceOrigin;
  title: string;
  span: EvidenceSpan;
  memory_kind?: string;
  rationale?: string;
  outbound_allowed: boolean;
  supporting_turn?: EvidenceSpan;
};

export type EvidenceLookupQuery = {
  scope_id: string;
  query: string;
  sources?: UnifiedEvidenceKind[];
  limit?: number;
  max_bytes?: number;
  include_personal_preferences?: boolean;
};

export type EvidenceLookupResponse = {
  scope_id: string;
  snapshot_seq: number;
  source_seq: number;
  hits: EvidenceHit[];
  truncated: boolean;
};

export type Receipt = Change & {
  scope?: Scope;
  memory_id?: string;
  previous_id?: string;
  outcome?: string;
};
export async function request<T>(
  action: MemoryAction,
  fields: object = {},
): Promise<T> {
  const request = { action, ...fields };
  for (let attempt = 0; ; attempt++) {
    try {
      return await invoke<T>("memory_request", { request });
    } catch (e) {
      if (errorCode(e) !== "busy" || attempt >= 2) throw e;
      await new Promise((resolve) => setTimeout(resolve, 60 * (attempt + 1)));
    }
  }
}
export function mutate(action: MemoryMutationAction, fields: object) {
  return request<Receipt>(action, { op_id: crypto.randomUUID(), ...fields });
}
export function lookupEvidence(query: EvidenceLookupQuery) {
  return request<EvidenceLookupResponse>("evidence_lookup", query);
}
