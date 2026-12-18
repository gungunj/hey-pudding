import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Passage } from "@agent-runtime/memory/client";
import { readEvidenceSource } from "@agent-runtime/memory/evidence";

export function PassageDetail({ passage: p }: { passage: Passage }) {
  const { t } = useTranslation();
  const { locator, native_key, revision } = p.citation;
  const [context, setContext] = useState<{
    before: string;
    match: string;
    after: string;
    url?: string;
  }>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [image, setImage] = useState("");

  async function open() {
    setBusy(true);
    setFailed(false);
    try {
      const text = await readEvidenceSource(
        p.format === "wiki" ? "wiki" : "material",
        native_key,
        revision,
      );
      // PDF read_material opens macOS QuickLook as a side effect.
      if (p.format === "pdf") return;
      if (!text) throw Error();
      if (p.format === "png" || p.format === "jpeg") {
        setImage(text);
        return;
      }
      const chars = Array.from(text);
      const { start = 0, end = 0 } = locator;
      const match = chars.slice(start, end).join("");
      if (!match.startsWith(p.excerpt)) throw Error();
      setContext({
        before: chars.slice(Math.max(0, start - 300), start).join(""),
        match,
        after: chars.slice(end, end + 300).join(""),
        url: text.match(/^# .*\n\nSource URL: (https?:\/\/[^\s]+)/)?.[1],
      });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="memory-detail passage-detail">
      <small>
        {t("sourcePassages")} · {t("onlyLocal")}
      </small>
      <h3>{p.title}</h3>
      <small>
        {locator.page && t("passagePage", { page: locator.page })}
        {p.format === "wiki" && "v" + revision + " · "}
        {t("passageRange", {
          start: (locator.start ?? 0) + 1,
          end: locator.end,
        })}
      </small>
      <p>
        {context ? (
          <>
            {context.before}
            <mark>{context.match}</mark>
            {context.after}
          </>
        ) : (
          p.excerpt
        )}
      </p>
      {context?.url && <small>{context.url}</small>}
      {image && <img src={image} alt={p.title} />}
      {!context && !image && (
        <button
          className="btn-secondary"
          disabled={busy}
          onClick={() => void open()}
        >
          {t(p.format === "pdf" ? "quickLook" : "openPassage")}
        </button>
      )}
      {failed && <p role="alert">{t("materialError")}</p>}
    </article>
  );
}
