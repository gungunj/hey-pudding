import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BookOpen } from "lucide-react";
import {
  confirmedTrip,
  readWiki,
  sameRef,
  type WikiRef,
  type Reference,
} from "../agent/references";
import { useSession } from "./session";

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
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [wiki, setWiki] = useState<WikiRef[]>();
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Reference[]>([]);
  const trip = confirmedTrip(useSession((s) => s.trip));
  useEffect(() => {
    if (!open) {
      setWiki(undefined);
      setDraft([]);
      return;
    }
    dialog.current?.showModal();
    let active = true;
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
  }, [open]);
  const q = query.trim().toLowerCase();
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
      <label key={ref.kind === "trip" ? "trip" : ref.title}>
        <input
          type="checkbox"
          checked={selected}
          onChange={() => {
            const others = draft.filter((v) => v.kind !== ref.kind);
            setDraft(selected ? others : [...others, ref]);
          }}
        />
        <span>
          {ref.kind === "trip" ? t("tripRef") : ref.title}
          <small>
            {ref.kind === "trip"
              ? ref.start + " – " + ref.end + " · " + ref.zone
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
          !value ? "automaticRefs" : value.length ? "attachRef" : "withoutRefs",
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
          <p>{t("refHint")}</p>
          {trip && option(trip)}
          <input
            type="search"
            autoFocus
            aria-label={t("findPage")}
            placeholder={t("findPage")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="ref-list">
            {failed ? (
              <p role="alert">{t("wikiError")}</p>
            ) : !results ? (
              <p role="status">{t("loadingRefs")}</p>
            ) : results.length ? (
              results.map(option)
            ) : (
              <p>{t(q ? "noMatches" : "wikiEmpty")}</p>
            )}
          </div>
          <footer>
            <button
              onClick={() => {
                onChange(undefined);
                setOpen(false);
              }}
            >
              {t("automaticRefs")}
            </button>
            <button onClick={() => setOpen(false)}>{t("cancel")}</button>
            <button
              disabled={!wiki && !failed}
              className="primary"
              onClick={() => {
                onChange(
                  draft.filter((r) =>
                    r.kind === "trip"
                      ? sameRef(r, trip)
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
