import { Channel, invoke } from "@tauri-apps/api/core";
import { automaticLookup, useModel, type Preview, type Run } from "@agent-runtime/pi/models";
import { runPi } from "@agent-runtime/pi/piRuntime";
import { queryFor, rankWiki, skipLookup, tripMatch } from "@agent-runtime/context/retrieval";
import {
  confirmedTrip,
  memoryRef,
  readSources,
  readWiki,
  sameRef,
  type Reference,
} from "@agent-runtime/context/references";
import { recall } from "@agent-runtime/memory/recall";
import { tripId } from "@agent-runtime/memory/memory";
import { isDesktop } from "@agent-runtime/ipc";
import { useProjection, syncMemory } from "@agent-runtime/memory/projection";
import { scopeOf, useSession } from "@desktop/chat/session";

import {
  matchMemories,
  needsEvidence,
  lookupQuestion,
} from "@agent-runtime/memory/records";

const current = (id: string) => useModel.getState().run?.id === id;
function fail(run: Run, error: unknown) {
  if (current(run.id))
    useModel.setState({
      run: undefined,
      error: {
        chatId: run.chatId,
        code: typeof error === "string" ? error : "connection",
      },
    });
}

// Undefined uses automatic retrieval. An explicit list (including an empty one)
// overrides it for this turn only.
export async function submitModel(
  override?: Reference[],
  options?: { noRecord?: boolean },
) {
  const noRecord = !!options?.noRecord;
  const { profile, run } = useModel.getState();
  const session = useSession.getState();
  const active = session.chats.find((c) => c.id === session.selected)!;
  const question = active.draft.trim();
  if (run || !question) return;
  useModel.setState({ error: undefined });
  session.expire();
  const skip = skipLookup(question);
  const enrich =
    profile.provider !== "demo" &&
    automaticLookup(profile) &&
    needsEvidence(question);
  const native = isDesktop();
  const scope_id = scopeOf(session);
  const previous = active.turns.at(-1);
  const lookup = lookupQuestion(question, previous?.question);
  const bypass = override !== undefined || skip || enrich;
  let localRows;
  if (native) {
    try {
      if (!bypass) localRows = await recall(lookup, true);
      else await syncMemory();
    } catch {
      useModel.setState({
        error: { chatId: active.id, code: "referenceError" },
      });
      return;
    }
    const live = useSession.getState();
    if (
      live.selected !== active.id ||
      live.chats.find((c) => c.id === active.id) !== active ||
      useModel.getState().run
    )
      return;
  }
  if (session.respondLocally(bypass, localRows, noRecord)) return;
  if (profile.provider === "demo") {
    session.send(noRecord);
    return;
  }
  const id = crypto.randomUUID();
  const controller = new AbortController();
  const { signal } = controller;
  let references: Reference[] = [];
  let localRelated: {
    id: string;
    scopeId: string;
    category: string;
    version?: number;
  }[] = [];
  let next: Run = {
    id,
    chatId: active.id,
    question,
    answer: "",
    model: profile.model,
    ...(noRecord ? { noRecord: true } : {}),
    references,
    controller,
  };
  useModel.setState({ run: next });
  const query = queryFor(lookup, previous);
  async function search() {
    if (
      scope_id !== "personal" ||
      useProjection.getState().current?.scope.visibility === "local_only"
    )
      return [];
    const { records, edits } = await readSources();
    return rankWiki(query, records, edits);
  }
  async function verify() {
    const pages = references.filter((r) => r.kind === "wiki");
    if (pages.length) {
      const live = override ? await readWiki() : await search();
      if (pages.some((page) => !live.some((r) => sameRef(page, r))))
        throw "referenceError";
    }
    if (native) await syncMemory();
    if (useSession.getState().selected !== active.id) throw "referenceError";
    const liveMemories = [
      ...useSession.getState().memories,
      ...(useProjection.getState().preferences ?? []),
    ];
    for (const ref of references) {
      if (
        ref.kind === "memory" &&
        !liveMemories.some((m) => sameRef(ref, memoryRef(m)))
      )
        throw "referenceError";
    }
    const trip = references.find((r) => r.kind === "trip");
    if (trip && !sameRef(trip, confirmedTrip(useSession.getState().trip)))
      throw "referenceError";
  }
  // Send covers the typed message, recent history and user-selected sources.
  // Only sources added by automatic retrieval need separate review.
  let notify!: () => void;
  const reviewing = new Promise<void>((resolve) => {
    notify = resolve;
  });
  let extractionId: string | undefined;
  const done = runPi(profile, question, signal, {
    async retrieve() {
      let lookupFailed = false;
      if (override) {
        references = [...override];
        await verify();
      } else if (!skip && automaticLookup(profile)) {
        try {
          references = await search();
        } catch {
          lookupFailed = true;
        }
        const matched = native
          ? await recall(lookup, false)
          : matchMemories(lookup, useSession.getState().memories);
        const records = native
          ? matched.filter((m) => m.outbound).slice(0, 2)
          : matched.slice(0, 2);
        localRelated = native
          ? matched
              .filter((m) => !m.outbound)
              .slice(0, 5)
              .map((m) => ({
                id: m.id,
                scopeId: m.personal ? "personal" : scope_id,
                category: m.category,
                ...(m.version ? { version: m.version } : {}),
              }))
          : [];
        references.unshift(...records.map(memoryRef));
        const trip = tripMatch(query, useSession.getState().trip);
        if (trip) references.unshift(trip);
      }
      if (current(id)) {
        next = { ...next, references, lookupFailed };
        useModel.setState({ run: next });
      }
    },
    async request(input, delta) {
      const live = useSession.getState();
      const prefs = useProjection.getState();
      const bindings = native
        ? {
            chat: active.id,
            scope_id,
            preferences: !!prefs.includePrefs,
            references: references.map((r) => {
              if (r.kind === "wiki")
                return {
                  page: r.title
                    .normalize("NFKC")
                    .toLowerCase()
                    .trim()
                    .replace(/\s+/g, " "),
                  sources: r.sources ?? [],
                };
              if (r.kind === "trip")
                return {
                  id: live.trip ? tripId(live.trip.source) : "trip:undefined:undefined",
                  scope_id,
                  version: live.trip?.version,
                };
              const m =
                live.memories.find((m) => m.id === r.id) ??
                prefs.preferences?.find((m) => m.id === r.id);
              return {
                scope_id: m?.personal ? "personal" : scope_id,
                id: r.id,
                version: m?.version,
              };
            }),
          }
        : undefined;
      const preview = await invoke<Preview>("prepare_turn", {
        id,
        profile,
        question: input,
        ...(noRecord ? { noRecord: true } : {}),
        ...(bindings ? { bindings } : {}),
        references: references.map((r) =>
          r.kind === "memory"
            ? { kind: r.kind, category: r.category, excerpt: r.excerpt }
            : r.kind === "wiki"
              ? {
                  kind: r.kind,
                  title: r.title,
                  version: r.version,
                  excerpt: r.excerpt,
                }
              : r,
        ),
        history: active.turns
          .filter(
            (t) => t.model && !t.references?.length && !t.memoryIds?.length,
          )
          .slice(-6)
          .map(({ question, answer }) => ({ question, answer })),
      });
      if (!current(id)) {
        void invoke("cancel_turn", { id });
        throw "cancelled";
      }
      if (!preview.local && !override && references.length) {
        await new Promise<void>((resolve, reject) => {
          signal.addEventListener("abort", () => reject("cancelled"), {
            once: true,
          });
          useModel.setState({
            run: {
              ...next,
              preview,
              approve: () => {
                if (current(id)) useModel.setState({ run: { ...next } });
                resolve();
                return done;
              },
            },
          });
          notify();
        });
      }
      if (!preview.local && references.length) {
        try {
          await verify();
        } catch (e) {
          void invoke("cancel_turn", { id });
          throw e;
        }
      }
      signal.throwIfAborted();
      const channel = new Channel<string>();
      channel.onmessage = delta;
      if (preview.extraction && !noRecord) extractionId = id;
      return invoke<string>("run_turn", {
        id,
        approved: !preview.local,
        channel,
      });
    },
    update(part) {
      useModel.setState((s) =>
        s.run?.id === id
          ? { run: { ...s.run, answer: s.run.answer + part } }
          : s,
      );
    },
  })
    .then((answer) => {
      if (!current(id)) return;
      const live = useSession.getState();
      const prefs = useProjection.getState();
      const sent = references.map((r) => {
        if (r.kind === "wiki") {
          return {
            kind: "wiki" as const,
            title: r.title,
            version: r.version,
            ...(r.sources ? { sources: r.sources } : {}),
          };
        }
        if (r.kind === "trip") {
          return {
            kind: "trip" as const,
            id: live.trip ? tripId(live.trip.source) : "trip:undefined:undefined",
            scopeId: scope_id,
            version: live.trip?.version ?? 1,
          };
        }
        const m =
          live.memories.find((item) => item.id === r.id) ??
          prefs.preferences?.find((item) => item.id === r.id);
        return {
          kind: "memory" as const,
          id: r.id,
          scopeId: m?.personal ? "personal" : scope_id,
          category: r.category,
          version: m?.version ?? 1,
        };
      });
      useSession.getState().complete(active.id, {
        question,
        answer,
        ...(noRecord ? { noRecord: true } : {}),
        ...(extractionId ? { extractionId } : {}),
        model: profile.model,
        lookupFailed: next.lookupFailed,
        memoryIds: references
          .filter((r) => r.kind === "memory")
          .map((r) => r.id),
        references: references
          .filter((r) => r.kind !== "memory")
          .map((r) =>
            r.kind === "trip"
              ? { kind: r.kind }
              : {
                  kind: r.kind,
                  title: r.title,
                  version: r.version,
                  sources: r.sources,
                },
          ),
        context: {
          sent,
          ...(localRelated.length ? { localRelated } : {}),
        },
      });
      useModel.setState({ run: undefined });
    })
    .catch((error) => fail(next, error));
  await Promise.race([reviewing, done]);
}

export async function generate(approved: boolean) {
  if (approved) await useModel.getState().run?.approve?.();
}
export function stop() {
  const run = useModel.getState().run;
  if (!run) return;
  useModel.setState({ run: undefined });
  run.controller.abort();
  void invoke("cancel_turn", { id: run.id });
}
