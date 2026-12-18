import {
  useMemo,
  useState,
  useRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
} from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { WikiEditor } from "./WikiEditor";
import type { Revision } from "./wiki";
import { Pencil, History } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  BookOpen,
  FileText,
  ChevronRight,
  ChevronDown,
  Lightbulb,
  Search,
  List,
  ListTree,
  PanelLeft,
  ArrowRight,
  PanelLeftClose,
  X,
  Network,
} from "lucide-react";
import { Markdown } from "../shared/Markdown";
import { useWiki, wikiPages, type Page } from "./wiki";
import type { Material } from "./Materials";

type Branch = { children: Map<string, Branch>; leaves: Page[]; count: number };
function branch(): Branch {
  return { children: new Map(), leaves: [], count: 0 };
}
function pathFor(p: Page, files: Map<string, Material>) {
  const category = p.claims.find((c) => c.category)?.category;
  return (
    category?.split("/").filter(Boolean) ?? [
      files.get(p.claims[0].source)!.name,
    ]
  );
}
export function directory(pages: Page[], files: Map<string, Material>) {
  const root = branch();
  for (const p of pages) {
    let parent = root;
    for (const part of pathFor(p, files)) {
      if (!parent.children.has(part)) parent.children.set(part, branch());
      parent = parent.children.get(part)!;
      parent.count++;
    }
    parent.leaves.push(p);
  }
  return root;
}
type Visit = { id: string; offset: number; graph: boolean; query: string };
export type WikiControls = {
  view(graph: boolean): void;
  summary(id: string): void;
  focusSearch(): void;
  escape(): boolean;
};
export function Wiki({
  ref,
  importer,
  showGraph,
  materials,
  query,
  search,
  open,
  graph,
  documents,
  read,
}: {
  ref?: React.Ref<WikiControls>;
  importer?: React.ReactNode;
  showGraph?: () => void;
  materials: Material[];
  query: string;
  search: (q: string) => void;
  open: (m: Material) => void;
  graph: boolean;
  documents: () => void;
  read: () => void;
}) {
  const { t } = useTranslation();
  const { records, pending } = useWiki();
  const [revisions, setRevisions] = useState(new Map<string, Revision>());
  const [editor, setEditor] = useState<{ page: Page; history: boolean }>();
  const [original, setOriginal] = useState(false);
  const [revisionError, setRevisionError] = useState(false);
  useEffect(() => {
    if (isTauri())
      void invoke<Revision[]>("wiki_revisions", { page: null })
        .then((rows) => setRevisions(new Map(rows.map((r) => [r.page, r]))))
        .catch(() => setRevisionError(true));
  }, []);
  const [selected, select] = useState<string>();
  const [previous, setPrevious] = useState<Visit[]>([]);
  const [next, setNext] = useState<Visit[]>([]);
  const [wide, setWide] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const directoryView = useRef<HTMLDivElement>(null);
  const restore = useRef(0);
  const readingOffset = useRef(0);
  const [flat, setFlat] = useState(false);
  const [closed, collapse] = useState<string[]>([]);
  const [summary, setSummary] = useState(false);
  const [detail, showDetail] = useState(false);
  const viewer = useRef<HTMLDivElement>(null);
  const files = useMemo(
    () => new Map(materials.map((m) => [m.id, m])),
    [materials],
  );
  const pages = useMemo(
    () =>
      wikiPages(
        records.filter((r) => files.has(r.source)),
        revisions,
      ),
    [records, files, revisions],
  );
  const all = [...pages.values()];
  const q = query.trim().toLowerCase();
  const visible = all.filter(
    (p) =>
      !q ||
      [
        p.title,
        revisions.get(p.key)?.body,
        p.overview?.text,
        ...p.claims.flatMap((c) => [
          c.category,
          c.quote,
          c.summary,
          c.article,
          files.get(c.source)?.name,
        ]),
      ].some((v) => v?.toLowerCase().includes(q)),
  );
  if (q) {
    const rank = (p: Page) => {
      const title = p.title.toLowerCase();
      return title === q
        ? 0
        : title.startsWith(q)
          ? 1
          : title.includes(q)
            ? 2
            : 3;
    };
    visible.sort((a, b) => rank(a) - rank(b));
  }
  const docs = records.filter((r) => files.has(r.source));
  const matching = docs.filter(
    (r) =>
      !q ||
      files.get(r.source)!.name.toLowerCase().includes(q) ||
      r.entries.some((c) =>
        (c.title + " " + c.summary).toLowerCase().includes(q),
      ),
  );
  const summaries = summary && !graph;
  // Filtering changes the directory only. Keep the open article and its scroll position.
  const key = summaries
    ? (docs.find((r) => r.source === selected) ?? docs[0])?.source
    : selected === "" && !graph
      ? ""
      : (pages.get(selected ?? "") ?? all[0])?.key;
  useEffect(() => {
    if (key !== undefined && selected !== key) select(key);
  }, [key, selected]);
  const page = !summaries && key ? pages.get(key) : undefined;
  const revision = page && revisions.get(page.key);
  const doc = summaries ? docs.find((r) => r.source === key) : undefined;
  const name = (k: string) =>
    k === "" ? t("indexPage") : (pages.get(k)?.title ?? files.get(k)?.name);
  const valid = (v: Visit) =>
    v.id === "" || pages.has(v.id) || docs.some((d) => d.source === v.id);
  const past = previous.filter(valid);
  const future = next.filter(valid);
  const last = past.at(-1);
  const forward = future.at(-1);
  useLayoutEffect(() => {
    setOriginal(false);
    readingOffset.current = restore.current;
    viewer.current?.scrollTo(0, restore.current);
    restore.current = 0;
  }, [key, graph]);
  useEffect(() => {
    directoryView.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [key, flat, wide]);
  function focusSearch() {
    setWide(false);
    showDetail(false);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  }
  useImperativeHandle(ref, () => ({
    focusSearch,
    view: (toGraph) => {
      if (toGraph === graph || key === undefined) {
        if (toGraph) showGraph?.();
        else read();
        return;
      }
      const target =
        page ?? all.find((p) => doc && p.sources.has(doc.source)) ?? all[0];
      if (target) go(target.key, undefined, toGraph);
    },
    summary: (id) => go(id),
    escape() {
      if (query) {
        search("");
        return true;
      }
      if (wide || (detail && directoryView.current?.offsetWidth === 0)) {
        focusSearch();
        return true;
      }
      if (last) {
        go(last.id, "back");
        return true;
      }
      return false;
    },
  }));
  function go(k: string, direction?: "back" | "forward", mode?: boolean) {
    const dest =
      direction === "back"
        ? last
        : direction === "forward"
          ? forward
          : undefined;
    const toGraph = dest?.graph ?? mode ?? (graph && !files.has(k) && k !== "");
    if (key !== undefined && (key !== k || graph !== toGraph)) {
      const here = {
        id: key,
        query,
        offset: viewer.current?.clientHeight
          ? viewer.current.scrollTop
          : readingOffset.current,
        graph,
      };
      setPrevious(
        direction === "back" ? past.slice(0, -1) : [...past, here].slice(-40),
      );
      setNext(
        direction === "back"
          ? [...future, here]
          : direction === "forward"
            ? future.slice(0, -1)
            : [],
      );
      restore.current = dest?.offset ?? 0;
    }
    if (toGraph) showGraph?.();
    else read();
    select(k);
    setSummary(files.has(k));
    showDetail(true);
    if (dest) search(dest.query);
    else if (
      q &&
      !visible.some((p) => p.key === k) &&
      !matching.some((r) => r.source === k)
    )
      search("");
    const target = pages.get(k);
    if (target) {
      const parts = pathFor(target, files);
      collapse((old) =>
        old.filter(
          (s) => !parts.some((_, i) => parts.slice(0, i + 1).join("/") === s),
        ),
      );
    }
    requestAnimationFrame(() => viewer.current?.focus({ preventScroll: true }));
  }
  const leaf = (p: Page) => (
    <button
      className="lib-leaf"
      key={p.key}
      aria-current={page === p ? "page" : undefined}
      onClick={() => go(p.key)}
      title={p.title}
    >
      <Lightbulb />
      <span className="truncate">{p.title}</span>
    </button>
  );
  function tree(node: Branch, path = ""): React.ReactNode {
    return (
      <>
        {[...node.children].map(([label, child]) => {
          const id = path ? path + "/" + label : label;
          const expanded = !closed.includes(id);
          return (
            <div key={id}>
              <button
                className="lib-folder"
                aria-expanded={expanded}
                onClick={() =>
                  collapse((old) =>
                    old.includes(id)
                      ? old.filter((v) => v !== id)
                      : [...old, id],
                  )
                }
              >
                {expanded ? <ChevronDown /> : <ChevronRight />}
                <span className="truncate">{label}</span>
                <small>{child.count}</small>
              </button>
              {expanded && <div className="lib-branch">{tree(child, id)}</div>}
            </div>
          );
        })}
        {node.leaves.map(leaf)}
      </>
    );
  }
  const links = (ids: Set<string>) =>
    [...ids].map((k) => (
      <button key={k} className="lib-link" onClick={() => go(k)}>
        {name(k)}
      </button>
    ));
  const mentions = page ? [...page.mentions].map((k) => pages.get(k)!) : [];
  const prose = (text: string) => (
    <Markdown text={text} topics={mentions} follow={go} />
  );
  const index = (
    <div className="lib-index">
      <h1>{t("wikiIndex")}</h1>
      {!all.length ? (
        <>
          <p>{t(pending.length ? "wikiWorking" : "wikiEmpty")}</p>
          <button className="lib-action" onClick={documents}>
            <FileText />
            {t("documents")}
          </button>
        </>
      ) : (
        all.map((p) => (
          <button
            className="lib-index-row"
            key={p.key}
            onClick={() => go(p.key)}
          >
            <strong>{p.title}</strong>
            <small>{t("wikiSources", { count: p.sources.size })}</small>
            <span>{p.overview?.text ?? p.claims[0].summary}</span>
          </button>
        ))
      )}
    </div>
  );
  return (
    <div
      className={
        "wiki-workspace" + (detail ? " reading" : "") + (wide ? " focused" : "")
      }
    >
      {editor && (
        <WikiEditor
          page={editor.page}
          history={editor.history}
          revision={revisions.get(editor.page.key)}
          close={() => setEditor(undefined)}
          saved={(value) => {
            setRevisions((old) => new Map(old).set(value.page, value));
            setOriginal(false);
            setEditor(undefined);
          }}
        />
      )}
      <div className="lib-directory">
        <label className="lib-search">
          <Search size={16} />
          <input
            ref={input}
            autoFocus
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              const results =
                directoryView.current?.querySelectorAll<HTMLButtonElement>(
                  "button:not(.lib-folder)",
                );
              if (!results?.length) return;
              if (
                e.key === "Enter" ||
                e.key === "ArrowDown" ||
                e.key === "ArrowUp"
              ) {
                e.preventDefault();
                if (e.key === "Enter") results[0].click();
                else
                  results[
                    e.key === "ArrowDown" ? 0 : results.length - 1
                  ].focus();
              }
            }}
            id="wiki-search"
            type="search"
            placeholder={t("findPage")}
            aria-label={t("findPage")}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {query && (
            <button
              aria-label={t("clearFilter")}
              onClick={() => {
                search("");
                input.current?.focus();
              }}
            >
              <X size={14} />
            </button>
          )}
        </label>
        <button
          className="lib-root"
          onClick={() => {
            go("");
            read();
          }}
        >
          <BookOpen />
          {t("indexPage")}
        </button>
        <div className="lib-switch">
          <button
            aria-pressed={!summaries}
            onClick={() => {
              if (summaries && all.length)
                go(
                  (
                    visible.find((p) => doc && p.sources.has(doc.source)) ??
                    visible[0] ??
                    all[0]
                  ).key,
                );
              else setSummary(false);
            }}
          >
            {t("topics")} {q ? visible.length : all.length}
          </button>
          <button
            aria-pressed={summaries}
            disabled={!docs.length}
            onClick={() => {
              if (!summaries && docs.length)
                go(
                  (
                    matching.find((d) => page?.sources.has(d.source)) ??
                    matching[0] ??
                    docs[0]
                  ).source,
                );
            }}
          >
            {t("abstracts")} {q ? matching.length : docs.length}
          </button>
          {!summaries && !q && (
            <button
              className="lib-toggle"
              aria-label={t(flat ? "treeMode" : "listMode")}
              title={t(flat ? "treeMode" : "listMode")}
              onClick={() => setFlat(!flat)}
            >
              {flat ? <ListTree /> : <List />}
            </button>
          )}
        </div>
        <div
          className="lib-tree"
          ref={directoryView}
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            const items = Array.from(
              e.currentTarget.querySelectorAll("button"),
            );
            const at =
              items.indexOf(e.target as HTMLButtonElement) +
              (e.key === "ArrowDown" ? 1 : -1);
            if (at < 0) input.current?.focus();
            else items[at]?.focus();
          }}
        >
          {summaries
            ? matching.map((r) => (
                <button
                  key={r.source}
                  aria-current={key === r.source ? "page" : undefined}
                  onClick={() => go(r.source)}
                >
                  <FileText />
                  <span className="truncate">{name(r.source)}</span>
                </button>
              ))
            : flat || q
              ? visible.map(leaf)
              : tree(directory(visible, files))}
          {!(summaries ? matching : visible).length && (
            <small>
              {t(
                q ? "noMatches" : pending.length ? "wikiWorking" : "wikiEmpty",
              )}
            </small>
          )}
        </div>
        {importer}
      </div>
      <div
        className="lib-reader"
        tabIndex={-1}
        ref={viewer}
        onScroll={(e) => {
          if (e.currentTarget.clientHeight)
            readingOffset.current = e.currentTarget.scrollTop;
        }}
      >
        <div className="lib-navigation">
          <button className="lib-show-tree" onClick={focusSearch}>
            <PanelLeft />
            {t("directory")}
          </button>
          <button
            className="lib-focus"
            title={t(wide ? "directory" : "hideDirectory")}
            aria-label={t(wide ? "directory" : "hideDirectory")}
            onClick={() => setWide(!wide)}
          >
            {wide ? <PanelLeft /> : <PanelLeftClose />}
          </button>
          <button
            aria-label={t("back")}
            title={last ? name(last.id) : t("back")}
            disabled={!last}
            onClick={() => last && go(last.id, "back")}
          >
            <ArrowLeft />
          </button>
          <button
            aria-label={t("forwardPage")}
            title={forward ? name(forward.id) : t("forwardPage")}
            disabled={!forward}
            onClick={() => forward && go(forward.id, "forward")}
          >
            <ArrowRight />
          </button>
          <small className="truncate">
            {page
              ? [...pathFor(page, files), page.title].join(" / ")
              : doc
                ? name(doc.source)
                : t("indexPage")}
          </small>
        </div>
        <div className="lib-reader-inner" key={key}>
          {doc ? (
            <>
              <h1>{name(doc.source)}</h1>
              <button
                className="lib-link"
                onClick={() => open(files.get(doc.source)!)}
              >
                {t("wikiSource")}
              </button>
              {doc.entries.map((c, i) => (
                <section key={i} className="lib-section">
                  <button
                    className="lib-link"
                    onClick={() =>
                      go(
                        c.title
                          .normalize("NFKC")
                          .toLowerCase()
                          .trim()
                          .replace(/\s+/g, " "),
                      )
                    }
                  >
                    {c.title}
                  </button>
                  <Markdown text={c.summary} />
                </section>
              ))}
            </>
          ) : !page ? (
            index
          ) : graph ? (
            <section className="lib-graph">
              <h1>{page.title}</h1>
              <button
                className="lib-link"
                onClick={() => go(page.key, undefined, false)}
              >
                {t("readPage")}
              </button>
              <div className="lib-map">
                <div>
                  <h3>{t("backlinks")}</h3>
                  {links(page.backlinks)}
                </div>
                <strong>
                  <Network />
                  {page.title}
                </strong>
                <div>
                  <h3>{t("outgoing")}</h3>
                  {links(page.mentions)}
                </div>
              </div>
              <h3>{t("wikiLinks")}</h3>
              {links(page.links)}
              <h3>{t("materials")}</h3>
              {[...page.sources].map((id) => (
                <button key={id} className="lib-link" onClick={() => go(id)}>
                  {name(id)}
                </button>
              ))}
            </section>
          ) : (
            <>
              <div className="lib-title">
                <h1>{page.title}</h1>
                <button
                  disabled={revisionError}
                  aria-label={t("editPage")}
                  title={t("editPage")}
                  onClick={() => setEditor({ page, history: false })}
                >
                  <Pencil />
                </button>
                {revision && (
                  <button
                    aria-label={t("revisionHistory")}
                    title={t("revisionHistory")}
                    onClick={() => setEditor({ page, history: true })}
                  >
                    <History />
                  </button>
                )}
              </div>
              {revisionError && <small role="alert">{t("wikiError")}</small>}
              <div className="lib-meta">
                <span>
                  <Lightbulb size={14} />
                  {t("topicType")}
                </span>
                <span>{t("wikiSources", { count: page.sources.size })}</span>
                {revision && (
                  <button
                    className="lib-link"
                    onClick={() => setOriginal(!original)}
                  >
                    {t(original ? "manualVersion" : "autoVersion")}
                  </button>
                )}
                <small>
                  {revision && !original
                    ? "v" +
                      revision.version +
                      " · " +
                      new Date(revision.created * 1000).toLocaleString()
                    : t("aiSummary")}
                </small>
              </div>
              {revision && !original
                ? prose(revision.body)
                : page.overview && (
                    <div className="lib-lead">{prose(page.overview.text)}</div>
                  )}
              {page.claims.map((c, i) => (
                <div key={i} className="lib-section">
                  {(!revision || original) && (
                    <>
                      {page.claims.length > 1 && (
                        <h2>{files.get(c.source)?.name}</h2>
                      )}
                      {c.article && (
                        <div className="lib-lead">{prose(c.summary)}</div>
                      )}
                      {prose(c.article || c.summary)}
                    </>
                  )}
                  <details>
                    <summary>
                      {page.overview &&
                        "[" +
                          (page.overview.sources.indexOf(c.source) + 1) +
                          "] "}
                      {t("wikiEvidence")} · {files.get(c.source)?.name}
                    </summary>
                    {files.get(c.source)?.kind !== "text" && (
                      <small>{t("wikiOCR")}</small>
                    )}
                    <blockquote>{c.quote}</blockquote>
                    <small>{c.model}</small>
                    <button
                      className="lib-link"
                      onClick={() => open(files.get(c.source)!)}
                    >
                      {t("wikiSource")}
                    </button>
                  </details>
                </div>
              ))}
              <dl className="lib-references">
                <dt>{t("backlinks")}</dt>
                <dd>
                  {links(page.backlinks)}
                  {[...page.sources].map((id) => (
                    <button
                      key={id}
                      className="lib-link"
                      onClick={() => go(id)}
                    >
                      {name(id)} · {t("abstracts")}
                    </button>
                  ))}
                </dd>
                {page.links.size > 0 && (
                  <>
                    <dt>{t("relatedPages")}</dt>
                    <dd>{links(page.links)}</dd>
                  </>
                )}
                <dt>{t("sourceDocs")}</dt>
                <dd>
                  {[...page.sources].map((id) => (
                    <button
                      key={id}
                      className="lib-link"
                      onClick={() => open(files.get(id)!)}
                    >
                      {name(id)}
                    </button>
                  ))}
                </dd>
              </dl>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
