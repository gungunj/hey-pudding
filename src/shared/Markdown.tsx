import { memo, Children, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

// Keep untrusted content inert inside the desktop webview.
export const Markdown = memo(function Markdown({
  text,
  topics = [],
  follow,
}: {
  text: string;
  topics?: { title: string; key: string }[];
  follow?: (key: string) => void;
}) {
  const titles = new Map(topics.map((p) => [p.title, p.key]));
  const match = titles.size
    ? new RegExp(
        "(" +
          [...titles.keys()]
            .sort((a, b) => b.length - a.length)
            .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join("|") +
          ")",
        "g",
      )
    : null;
  function linked(children: ReactNode) {
    if (!match || !follow) return children;
    return Children.map(children, (child) =>
      typeof child === "string"
        ? child.split(match).map((part, i) =>
            i % 2 ? (
              <button
                type="button"
                className="lib-link"
                key={i}
                onClick={() => follow(titles.get(part)!)}
              >
                {part}
              </button>
            ) : (
              part
            ),
          )
        : child,
    );
  }
  return (
    <div className="markdown">
      <ReactMarkdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        components={{
          ...(match
            ? {
                p: ({ children }: { children?: ReactNode }) => (
                  <p>{linked(children)}</p>
                ),
                li: ({ children }: { children?: ReactNode }) => (
                  <li>{linked(children)}</li>
                ),
                strong: ({ children }: { children?: ReactNode }) => (
                  <strong>{linked(children)}</strong>
                ),
                h2: ({ children }: { children?: ReactNode }) => (
                  <h2>{linked(children)}</h2>
                ),
                td: ({ children }: { children?: ReactNode }) => (
                  <td>{linked(children)}</td>
                ),
              }
            : {}),
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ children, href }) => (
            <span className="link-text">
              {children}
              {href && String(children) !== href && " (" + href + ")"}
            </span>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
