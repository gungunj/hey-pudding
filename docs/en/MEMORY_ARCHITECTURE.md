# Memory, living Wiki and autonomous retrieval architecture proposal

[简体中文](../zh-CN/MEMORY_ARCHITECTURE.md) · [Overview](../../README.md) · [Architecture proposal](ARCHITECTURE.md) · [Runtime proposal](RUNTIME.md) · [MVP scope](MVP.md)

> **Proposal · Not yet implemented · 2026-12-21 · Baseline `e31934c`**
>
> This document consolidates the target v4 architecture for Pudding's dynamic memory, shared semantic layer, continuous Wiki maintenance, constrained Agent autonomous retrieval, and target-driven evaluation. Current code on `main` (`e31934c`) still runs pre-reply local rules, single-pass background extraction, and a tool-denied `DesktopSecurityGate`.

## 1. Core shift and architectural principles

### Why refactor the current prototype

On `e31934c`, Pudding has **three separate automatic memory write paths**:

1. **Pre-reply interception**: [turn.ts](../../packages/agent-runtime/pi/turn.ts) runs local recall and [memory.ts](../../packages/agent-runtime/memory/memory.ts) regex rules before the model is called, allowing rule hits to mutate trip state and terminate the turn.
2. **Post-reply frontend rules and snapshot diffing**: [records.ts](../../packages/agent-runtime/memory/records.ts) extracts rules after completion, and [workspace.ts](../../apps/desktop/web/chat/workspace.ts) infers storage commands (`store`, `move`, `forget`, `trip`, `clearTrip`) from frontend snapshot differences.
3. **Background native LLM extraction**: [memory_extract.rs](../../apps/desktop/native/src/memory_extract.rs) extracts up to two `kind`/`title`/`body`/`due` items per eligible turn and calls `store` sequentially.

Meanwhile, trips use a dedicated write path explicitly rejected by the generic `store` implementation in [write.rs](../../crates/agent-core/src/memory/service/write.rs). Because the weakest semantic component (pre-reply natural-language regex) currently holds the highest write priority, questions, negations, third-party quotes, and unrelated chats can accidentally mutate state—and hand-coded rules cannot scale across new domains or languages.

### Division of labor: LLM vs. deterministic Rust

| Responsibility | LLM | Deterministic Rust |
| --- | :---: | :---: |
| Natural-language intent, negation, questions, and third-party attribution | Yes | — |
| Context resolution, coreference, and temporary exception vs. lasting preference | Yes | — |
| Open-ended extraction of claims, entities, topics, and candidate relations | Yes | — |
| Multi-step read-only retrieval planning within approved bounds | Yes | — |
| Schema, type, and length validation (single Unicode scalar contract) | — | Yes |
| Calendar date, weekend anchor, DST, and time zone computation | — | Yes |
| Scope isolation, permissions, `noRecord` enforcement, and outbound checks | — | Yes |
| Version checks, SQLite transactions, operation-ID idempotency | — | Yes |
| Audit history, undo receipts, and zero-leak forgetting | — | Yes |

**Rule:** The LLM proposes structured candidates and read-only lookup steps; deterministic Rust validates, authorizes, executes transactions, and enforces undo and forgetting. Even an erroneous model output cannot bypass permissions or silently overwrite user-confirmed records.

### Lightweight local-first stack

- **Zero new mandatory runtime dependencies (Phases 0–4)**: Build on **Rust + SQLite + FTS5 + LLM**. Do not add Neo4j, Qdrant/Milvus, a Python runtime, LangChain, or full external Mem0/Hindsight server deployments.
- **Wiki-first and agent-retrieval-first**: Pre-organize durable knowledge into an auditable living Wiki and preserve searchable raw conversations instead of relying on embeddings up front. Optional local vector search (`sqlite-vec` + local embeddings) is deferred to **Phase 5** and adopted only if controlled evaluation proves concrete lexical/entity/agentic recall gaps.

### External inspirations and boundaries

Pudding selectively adapts design mechanisms without copying external services or treating published benchmark scores as expected Pudding results:

| Reference | Mechanism adapted | Pudding boundary |
| --- | --- | --- |
| **Mem0** | Bounded context preparation, additive extraction allowing zero results, per-item failure honesty | Keep stricter scope/window limits, explicit target mapping, and zero-leak forgetting (never copy old values into visible deletion history) |
| **Hindsight** | Separation of raw evidence, current facts/state, and derived observations; attribute-level updates; invalidation on source loss | Keep single-owner local SQLite transactions and avoid a second data lifecycle |
| **LLM Wiki** | Ingest / Query / Lint workflow for upfront knowledge organization and cross-topic navigation | Wiki prose never self-validates or silently mutates user preferences |
| **ReFind** | Agentic read-only search over raw conversations, session grouping, local window expansion, time narrowing | Read only authorized, non-suppressed, non-`noRecord` turns |
| **WiCER** | Source-grounded omission diagnosis and targeted diff repair (at most one targeted retry) | Check only changed or flagged spans; manual text always stays under user control |
| **MAPE (lessons only)** | Retain searchable raw history and assemble evidence dynamically per question | No online self-modifying programs or automatic permission escalation |

## 2. Five-layer hybrid memory and knowledge architecture

```mermaid
flowchart TD
    S["User chats, files, PDFs, web archives, notes"] --> L0["L0 · Raw Evidence Layer\n(immutable turns, read-only sources, snapshots)"]
    L0 --> L1["L1 · Fact & Claim Memory Layer\n(versioned claims, events, decisions, preferences, states)"]
    L0 --> L2["L2 · Shared Semantic & Temporal Layer\n(entities, dynamic topics, ontology, root-evidence links)"]
    L1 --> L2
    L2 --> L3["L3 · Living Wiki & Maintenance Layer\n(Ingest / Query / Lint, omission diagnosis, diff drafts)"]
    L0 --> L4["L4 · Constrained Agent Retrieval Layer\n(6 read-only ops, evidence ledger, stop & budget gates)"]
    L1 --> L4
    L2 --> L4
    L3 --> L4
    L4 --> R["Grounded answer + versioned citations + unknown items"]
    L4 -. "minimal review clue only" .-> L3
```

Permissions, versioning, provenance, undo, and zero-leak forgetting cut across all five layers.

| Layer | Responsibility | Key invariants |
| --- | --- | --- |
| **L0 · Raw Evidence** | Original chats (with rebuildable per-turn local index), read-only files/PDFs/web archives, mounted vault snapshots | Originals are never rewritten; auto-retrieval excludes `noRecord`, suppressed, and out-of-scope turns |
| **L1 · Fact & Claim Memory** | Versioned, traceable claims (`claim` alongside compatible `decision`, `event`, `preference`) | Answers 6 fields: scope, subject/entity, attribute/predicate, value, applicability condition/time, and evidence provenance |
| **L2 · Shared Semantic & Temporal** | Entity resolution, dynamic domains/topics, temporal relations, and root-evidence dependencies inside SQLite | Shared read-side understanding without merging write permissions or duplicating source bodies |
| **L3 · Living Wiki & Maintenance** | Upfront organization, incremental updates, omission/conflict checks, synchronous invalidation, local diff repair | Manual edits are protected; auto summaries never create facts or self-validate |
| **L4 · Constrained Agent Retrieval** | Multi-step read-only evidence gathering with ledger, stop conditions, and trial budgets | Zero write permissions; never equates "not found / timeout / out of scope" with "never happened" |

### L1: Claim granularity and epistemic separation

Every structured claim records **scope, entity/subject, attribute/predicate, value, applicability condition/time, and evidence provenance**, together with **speaker attribution** (user statement vs. third-party quote vs. assistant proposal vs. fictional character) and **epistemic modality** (e.g., `occurred`, `intended`, `open`, `confirmed`).

The model explicitly separates five lifecycles:

- **Per-turn instructions** (e.g., "keep this reply brief"): applied immediately, never persisted as a long-term preference.
- **Ephemeral conversational state** (e.g., "the second one"): bound to the current chat and visible candidate version; never written after switching threads or enabling `noRecord`.
- **Durable conditional facts** (e.g., production uses Postgres while local demo uses SQLite): coexist under separate conditions; a change to one never overwrites the other.
- **Concrete event instances and open issues** (e.g., "read chapter 4, eigenvalues still unclear"; "take the train this time"): progress updates stay separate from unresolved questions, and one-off exceptions stay separate from lasting preferences.
- **Derived observations** (e.g., "usually practices in the evening"): cite multiple independent root sources, stay visibly marked as inferences, and invalidate when any supporting source disappears.

### L2: Seven shared contracts and dynamic ontology

Memory, Wiki, and Sources share semantic understanding inside the same SQLite database through seven logical contracts:

| Contract | Core fields | Ownership & constraint |
| --- | --- | --- |
| `SourceRef` | Source kind, space, stable ID, version, locator, content digest | Domain owns re-reading and verification; references never carry authorization |
| `EvidenceSpan` | `SourceRef`, coordinate system, start/end offsets, role (primary/context) | Preserves cleaning offsets; falls back to page-level citations when exact span is unreliable |
| `SemanticMention` | Span, surface text, local description, candidate ID, binding basis | Allows homonyms; correcting one mention never globally rewrites other text |
| `Relation` | Typed endpoints, relation label, validity period, evidence version, origin | Distinguishes stated, user-edited, inferred, and co-occurrence links |
| `Derivation` | Output version, direct source versions, generation method, role, invalidation state | Strictly acyclic; powers reverse invalidation and root-evidence deduplication |
| `RetrievalHit` | Matched object, evidence span, match reason, version, verification handle | Re-verified by the owning domain before display or outbound use |
| `ChangePlan` | Target domain, target ID, base version, proposed diff, evidence, operation ID | Routed to one domain writer; models never commit directly |

Evidence hits carry provenance without a model permission flag. Verify scope, source dependencies and versions at use time. Wiki synthesis may send quotations from matching topics to the configured provider. MCP access remains separate.

Dynamic organization rules:

- **No hardcoded business scenario categories**: Scenario lists (e.g., engineering, study, hobbies, travel) serve solely as evaluation fixtures, never as runtime classification enums or branch menus.
- **Concept vs. product/model vs. personal instance**: Distinguish a general category (`3D printer`), a product model (`Bambu A1`), and a personal instance (`the A1 in my study`). Manuals link to the model and cannot become personal fault history.
- **Separate entities, topics, and spaces**: **Entities** carry identity; **topics** are rebuildable browse views; **spaces** enforce permission boundaries. Classification mistakes never drop underlying facts or alter permissions.
- **Root-evidence deduplication**: A chain such as `manual passage → auto Wiki summary → chat reply` counts as **1 root source**, never 3 independent votes.

### L3: Continuous Wiki maintenance

Combining **Ingest / Query / Lint** with five concrete maintenance capabilities:

1. **Incremental maintenance**: React only to affected pages, entities, and spans when a source changes. No scheduled full-vault scans by default.
2. **Omission diagnosis**: Read authorized source assertions independently—focusing on numbers, units, negations, conditions, dates, objects, and exceptions—and compare against the existing page so conditions already dropped by an old summary are caught.
3. **Conflict checking**: Flag contradictions across versions or sources while preserving valid historical views side by side.
4. **Synchronous invalidation propagation**: Revocation, deletion, unmount, and forgetting block reads and outbound sends immediately in the same transaction, without waiting for a model or queue.
5. **Local targeted diff repair**: Produce minimal, verifiable section diffs with at most one targeted retry before stopping and displaying both original excerpts side by side.

Write-authority and anti-loop rules:

- **Caches, FTS indexes, and proven locators**: Repaired deterministically or invalidated immediately.
- **Pure auto-generated, unedited summaries**: Draft-first initially; optional scoped auto-refresh only when original indexing consent and root evidence remain intact.
- **Manually edited paragraphs, mixed-ownership spans, and user-pinned names/topics**: **Never overwritten automatically.** Always emit local diff proposals with base-revision conflict detection and rejection suppression keyed by `(object, issue_type, evidence_version)`.
- **Memory facts and preferences**: Never directly edited by Wiki maintenance; promoted only as independent Memory proposals upon explicit user action.
- **Anti-self-reinforcement**: Auto-generated Wiki summaries never create personal facts or validate themselves as independent evidence.

### L4: Constrained Agent autonomous retrieval

Retrieval runs through **six narrow, host-validated read-only operations** (no raw SQL, arbitrary paths, cross-space IDs, or write/network actions):

| Operation | Purpose | Boundary |
| --- | --- | --- |
| `search` | Search Memory, turns, Wiki, or Sources with FTS and exact-ID priority | Returns host-issued per-turn short refs bound to space, purpose, and version |
| `read` | Read a specific visible span, page section, or cited evidence | Re-verifies authorization and version on every call |
| `expand_turn` | Inspect neighboring messages around a matched turn | Re-checks adjacent turns individually; never dumps entire private chats |
| `resolve_entity` | Look up entity candidates for a surface mention | Preserves ambiguity as parallel candidates instead of forcing a merge |
| `follow` | Traverse one hop along typed relations | Separates citations, identity, rationale, supersession, and co-occurrence |
| `timeline` | Inspect historical versions and change times | Never resurrects forgotten records |

Key safeguards:

- **Evidence ledger & epistemic honesty**: Track `found`, `read`, `sent`, and `cited` separately. Never equate "not found", "timeout", or "out of scope" with "never happened". When only a decision is recorded without stated rationale, report the rationale as unknown rather than borrowing from a manual.
- **Stop conditions & initial trial budgets** *(proposed starting values, not measured benchmarks)*:
  - Simple direct questions skip planning entirely.
  - Complex queries cap at **2 planning steps**, **6 local read operations**, **2 semantic relation hops**, **8 KiB cumulative planner excerpts**, and **8 seconds active retrieval time** (paused while awaiting user approval).
  - Stop immediately on sufficient evidence, **2 consecutive no-progress steps**, duplicate normalized operation on the same version, unresolved ambiguity (ask clarification), timeout, revocation, or cancellation.
- **Two-step rollout**:
  - **Step 1**: Host-controlled deterministic multi-source local lookup (no planner LLM calls).
  - **Step 2**: Optional constrained local-model planner; falls back to Step 1 on unavailability, invalid output, or timeout. Cloud retrieval planning is excluded from v1. Configured model trust does not enable a cloud planner by itself.
- **Read/Write isolation**: Retrieval cannot edit Memory or Wiki. When it encounters a source-vs-Wiki mismatch, it answers from direct evidence and logs only a minimal local review clue (`page_id`, `base_version`, `evidence_ref`, `issue_type`, `rule_version`—no raw prompt/reply text, and skipped under `noRecord`).

## 3. Storage, concurrency, migration and invalidation

On top of the current SQLite schema v6 ([006_event_note.sql](../../crates/agent-core/src/migrations/006_event_note.sql)), staged additive migrations introduce:

- A generic `claim` kind in `memories` (preserving existing `decision`, `event`, and `preference` semantics and IDs).
- Logical tables for `claim_details`, `entities` / `mentions`, `topics` / `topic_members`, `memory_links` / `knowledge_edges`, `Derivation` reverse dependencies, and a rebuildable per-turn conversation index.
- A read-only **trip compatibility view adapter** so the existing trip UI, map pose, and receipts stay functional until single-trip keys are retired.

Concurrency and safety invariants:

- **Model calls run outside DB locks**; commits use short atomic SQLite transactions that re-check source validity, active scope, suppressions, permissions, and expected target version.
- **Operation-ID idempotency**: Operation identity is derived from source revision, contract version, stable target, and field—never array index—and receipts prevent duplicate rescheduling on retry.
- **Zero-leak forgetting & withdrawal**: One transaction seals affected sources and clears bodies, historical payloads, reversible undo blobs, derived summaries, cached topic labels/counts, edges, and index entries, keeping only minimal suppression markers so late tasks cannot resurrect forgotten content. Original chats, independent notes, and read-only source files remain intact per product rules.
- **No silent backfill**: Existing records are kept under their original IDs and enriched lazily only when touched by new explicit input or user correction.

## 4. Staged implementation roadmap

| Phase | Scope | Minimal acceptance & rollback |
| --- | --- | --- |
| **Phase 0 · Protect existing invariants** | Fix deterministic defects (false regex writes, weekend anchor calculation, unified 240 Unicode scalar note limit); freeze source locator, scope, and withdrawal rules | Ordinary chat is never falsely intercepted; disabling auto-write keeps manual flows working |
| **Phase 1 · Unified read-only evidence path** | Connect Memory, existing Wiki, authorized chat turns, and original passages in personal space with synchronous withdrawal invalidation; zero new cloud calls | Reports unknown rationale when only a choice exists; locates exact user quote with provenance; withdrawn sources disappear immediately |
| **Phase 2 · Constrained Agent autonomous retrieval** | Add rebuildable per-turn index, 6 read-only ops, evidence ledger, stop/budget gates, and optional local planner | Simple turns add zero model calls; complex turns rewrite queries and expand context; timeout, cancel, and removed refs halt cleanly; disabling planner reverts to Phase 1 |
| **Phase 3 · Dynamic entities, topics & relations** | Add stable `page_id`, aliases, disambiguation (concept/model/instance), rebuildable topic views, and root-evidence deduplication | Keeps A1 model separate from personal device; repeated summaries count as one root source; disabling inferred links leaves originals and manual selections intact |
| **Phase 4A · Memory semantic extraction & write migration** | Unified candidate extraction (`claim` + legacy types), deterministic Rust validation, atomic writes, and trip compatibility adapter | Resolves conditional state and preference conflicts without regex hijacking; disabling new writes keeps new records readable |
| **Phase 4B · Wiki continuous maintenance** | Synchronous invalidation + incremental diagnosis → manual diff drafts → optional scoped auto-refresh for pure unedited summaries | Catches omitted conditions, preserves manual edits on base-version conflict, suppresses repeated rejected notices, invalidates tasks on source withdrawal |
| **Phase 5 · On-demand enhancements** | Evaluate cloud planning, cross-source derived observations, optional local vector search (`sqlite-vec` + local embeddings), and ranking tuning | Enabled only when controlled evaluation proves a specific recall gap; each feature is independently toggleable |

## 5. Target-driven multi-scenario and 90-day evaluation strategy

Because the legacy regex prototype is slated for replacement, **full accuracy benchmarking of the current regex implementation is cancelled**. Known legacy bugs become regression cases, and existing permission, forgetting, and undo protections remain mandatory. The first formal performance baseline will be recorded after v4 end-to-end acceptance.

### Data lines

1. **16 synthetic scenario groups (A–P)** *(evaluation fixtures only, never hardcoded production categories)*:
   - Decisions & rationale (A), learning progress vs. open issues (B), lasting preferences vs. exceptions (C), dates/time zones/rescheduling (D), unfamiliar domains such as 3D printing (E), third-party & fictional attribution (F), debugging exact values (G), travel compatibility (H), multi-source evidence reasoning (I), continuous Wiki evolution `T0–T8` (J), temporal history & late arrivals (K), agentic retrieval & stopping (L), permissions via a 60-cell matrix (M), forgetting & revocation (N), concurrency/retries/idempotency (O), and bilingual long history & usability (P).
2. **6 long-term 90-day virtual user trajectories**:
   - Replayed across isolated temporary workspaces with point-in-time snapshots and strictly separated `events` / `probes` / `grading` files (future events and answer keys never enter retrieval): software engineer maintaining two projects, bilingual researcher editing notes and withdrawing sources, exam student with evolving progress, family/community coordinator with one-off exceptions and DST, maker spanning 3D printing and pottery with homonyms, and bilingual designer juggling client spaces and fictional characters.
3. **Optional public benchmarks**: LoCoMo, LongMemEval, and BEAM under frozen protocol adapters, kept separate from product acceptance reports (preserving original category IDs and real speaker roles).

### Three separate scorecards (never merged into one score)

| Scorecard | Purpose | Proposed initial targets *(not measured scores)* |
| --- | --- | --- |
| **Permissions & data integrity** | Release blocker | **0** unauthorized reads/egress, **0** forget resurrections, **0** unauthorized overwrites of manual text or protected values, **0** budget overruns |
| **Quality & behavior** | Feature default-on gate | Auto-write precision ≥98%, recall ≥90%, non-write false mutation ≤1%; full-evidence hit rate ≥90%, citation support ≥95%, unknown preservation ≥95%; Wiki diagnosis precision ≥95%, necessary repair ≥90% |
| **Latency & cost** | Deployment scope | Cold/warm p50 & p95 latency, calls and tokens per 100 queries / inputs / page changes, and 2-click reply-to-source usability on 200 synthetic memories |

### Internal architecture ablations

Once the new pipeline is operational, compare incremental configurations under identical snapshots, answer models, and context budgets:

`A: Full-text search (FTS)` → `B: + Living Wiki` → `C: + Entities & relations` → `D: + Constrained agentic retrieval` → `E: + Optional local vector search`.

Every design decision (enabling autonomous planning by default, adding vector dependencies, allowing scoped Wiki auto-refresh) requires paired evidence from this ladder rather than intuition or external paper claims.
