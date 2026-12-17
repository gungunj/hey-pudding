import { Channel, invoke } from "@tauri-apps/api/core";
import { automaticLookup, useModel, type Preview, type Run } from "./models";
import { runPi } from "./piRuntime";
import { queryFor, rankWiki, skipLookup, tripMatch } from "./retrieval";
import {
  confirmedTrip,
  memoryRef,
  readSources,
  readWiki,
  sameRef,
  type Reference,
} from "./references";
import { useSession } from "../chat/session";

import {
  matchMemories,
  needsEvidence,
  lookupQuestion,
} from "../memory/records";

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
export async function submitModel(override?: Reference[]) {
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
  if (session.respondLocally(override !== undefined || skip || enrich)) return;
  if (profile.provider === "demo") {
    session.send();
    return;
  }
  const id = crypto.randomUUID();
  const controller = new AbortController();
  const { signal } = controller;
  let references: Reference[] = [];
  let next: Run = {
    id,
    chatId: active.id,
    question,
    answer: "",
    model: profile.model,
    references,
    controller,
  };
  useModel.setState({ run: next });
  const previous = active.turns.at(-1);
  const lookup = lookupQuestion(question, previous?.question);
  const query = queryFor(lookup, previous);
  async function search() {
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
    const liveMemories = useSession.getState().memories;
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
        const records = matchMemories(
          lookup,
          useSession.getState().memories,
        ).slice(0, 2);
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
      const preview = await invoke<Preview>("prepare_turn", {
        id,
        profile,
        question: input,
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
      useSession.getState().complete(active.id, {
        question,
        answer,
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
