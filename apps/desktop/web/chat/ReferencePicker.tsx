import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BookOpen } from "lucide-react";
import {
  confirmedTrip,
  memoryRef,
  readWiki,
  sameRef,
  type WikiRef,
  type Reference,
} from "@agent-runtime/context/references";
import { automaticLookup, useModel } from "@agent-runtime/pi/models";
import { scopeOf, useSession } from "./session";

export function ReferencePicker({
  value,
  onChange,
  question,
}: {
  value?: Reference[];
  onChange: (v?: Reference[]) => void;
  question: string;
}) {
  const { t } = useTranslation();
  const auto = useModel((s) => automaticLookup(s.profile));
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [wiki, setWiki] = useState<WikiRef[]>();
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Reference[]>([]);
  const scope = useSession(scopeOf);
  const memories = useSession((s) => s.memories);
  const trip = confirmedTrip(useSession((s) => s.trip));
  useEffect(() => {
    if (!open) {
      setWiki(undefined);
      setDraft([]);
      return;
    }
    dialog.current?.showModal();
    let active = true;
    if (scope !== "personal") {
      setWiki([]);
      return;
    }
    void readWiki().then(
      (rows) => {
        if (active) setWiki(rows);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [open, scope]);
  const q = query.trim().toLowerCase();
  const records = open
    ? memories
        .filter((m) => m.outbound !== false)
        .map(memoryRef)
        .filter((m) =>
          (t(m.category) + " " + m.excerpt).toLowerCase().includes(q),
        )
    : [];
  const matches = (item: WikiRef) =>
    question.toLowerCase().includes(item.title.toLowerCase());
  const results = open
    ? wiki
        ?.filter((w) => (w.title + " " + w.excerpt).toLowerCase().includes(q))
        .sort((a, b) => Number(matches(b)) - Number(matches(a)))
    : undefined;
  function option(ref: Reference) {
    const selected = draft.some((v) => sameRef(v, ref));
    return (
      <label
        key={
          ref.kind === "memory"
            ? ref.id
            : ref.kind === "trip"
              ? "trip"
              : ref.title
        }
      >
        <input
          type="checkbox"
          checked={selected}
          onChange={() => {
            const others = draft.filter((v) => v.kind !== ref.kind);
            setDraft(selected ? others : [...others, ref]);
          }}
        />
        <span>
          {ref.kind === "memory"
            ? t(ref.category)
            : ref.kind === "trip"
              ? t("tripRef")
              : ref.title}
          <small>
            {ref.kind === "trip"
              ? ref.start + " – " + ref.end + " · " + ref.zone
              : ref.kind === "memory"
                ? ref.excerpt
                : ref.version
                  ? t("manualVersion") + " v" + ref.version
                  : t("aiSummary")}
          </small>
          {ref.kind === "wiki" && (
            <span className="ref-excerpt">{ref.excerpt}</span>
          )}
        </span>
      </label>
    );
  }
  return (
    <>
      <button
        className="ref-button"
        onClick={() => {
          setDraft(value ?? []);
          setQuery("");
          setFailed(false);
          setWiki(undefined);
          setOpen(true);
        }}
      >
        <BookOpen />
        {t(
          !value
            ? auto
              ? "automaticRefs"
              : "attachRef"
            : value.length
              ? "attachRef"
              : "withoutRefs",
        )}
        {!!value?.length && " · " + value.length}
      </button>
      {open && (
        <dialog
          className="refs"
          ref={dialog}
          aria-label={t("attachRef")}
          onCancel={() => setOpen(false)}
        >
          <h2>{t("attachRef")}</h2>
          <p>{t(auto ? "refHint" : "manualRefHint")}</p>
          {trip && option(trip)}
          <input
            type="search"
            autoFocus
            aria-label={t("searchSources")}
            placeholder={t("searchSources")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="ref-list">
            {records.map(option)}
            {failed ? (
              <p role="alert">{t("wikiError")}</p>
            ) : !results ? (
              <p role="status">{t("loadingRefs")}</p>
            ) : results.length ? (
              results.map(option)
            ) : (
              !records.length && <p>{t(q ? "noMatches" : "wikiEmpty")}</p>
            )}
          </div>
          <footer>
            {auto && (
              <button
                onClick={() => {
                  onChange(undefined);
                  setOpen(false);
                }}
              >
                {t("automaticRefs")}
              </button>
            )}
            <button onClick={() => setOpen(false)}>{t("cancel")}</button>
            <button
              disabled={!wiki && !failed}
              className="primary"
              onClick={() => {
                onChange(
                  draft.filter((r) =>
                    r.kind === "trip"
                      ? sameRef(r, trip)
                      : r.kind === "memory"
                        ? memories.some((m) => sameRef(memoryRef(m), r))
                        : wiki?.some((w) => sameRef(w, r)),
                  ),
                );
                setOpen(false);
              }}
            >
              {t(draft.length ? "useRefs" : "withoutRefs")}
            </button>
          </footer>
        </dialog>
      )}
    </>
  );
}
