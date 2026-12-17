import { useTranslation } from "react-i18next";
import { diffLines } from "diff";

export function Changes({ before, after }: { before: string; after: string }) {
  const { t } = useTranslation();
  const parts = diffLines(before, after, { timeout: 80, maxEditLength: 2000 });
  if (!parts)
    return (
      <>
        <small>{t("largeDiff")}</small>
        <pre>{before}</pre>
      </>
    );
  return (
    <pre className="changes" tabIndex={0}>
      {parts.map((part, i) => {
        const Tag = part.added ? "ins" : part.removed ? "del" : "span";
        const marker = part.added ? "+ " : part.removed ? "− " : "  ";
        return (
          <Tag key={i}>
            {part.value.replace(
              /[^\n]*\n|[^\n]+$/g,
              (line) => marker + line + (line.endsWith("\n") ? "" : "\n"),
            )}
          </Tag>
        );
      })}
    </pre>
  );
}
