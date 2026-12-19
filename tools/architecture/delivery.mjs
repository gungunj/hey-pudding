import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function validTitle(title) {
  return (
    /^[a-z][a-z0-9-]*\([a-z0-9][a-z0-9._/-]*\)!?: \S.*$/u.test(title) &&
    !/^(wip|update|changes?|fix|todo|test|修改|更新|修复)[.!。]?$/i.test(
      title.split(": ").slice(1).join(": ").trim(),
    )
  );
}

export function checkPR({ title, body }) {
  const errors = validTitle(title)
    ? []
    : ["Use type(scope): specific outcome for the PR title"];
  const text = (body ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replaceAll("\r", "");
  const sections = text
    .split(/^##\s+/m)
    .slice(1)
    .map((s) => s.trim().split("\n"));
  for (const heading of [
    "Purpose / 目的",
    "Architecture and docs / 架构与文档",
    "Verification / 验证",
    "Risks and rollback / 风险与回退",
  ]) {
    const names = heading.toLowerCase().split(" / ");
    const section = sections.find(([name]) =>
      [...names, heading.toLowerCase()].includes(name.trim().toLowerCase()),
    );
    const content = section
      ?.slice(1)
      .join("\n")
      .trim()
      .replace(/^[-* ]+/, "");
    if (!content || /^(todo|tbd|n\/a|待补充|待定|\.+)$/i.test(content))
      errors.push("Fill in " + heading);
  }
  return errors;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pr = JSON.parse(
    readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"),
  ).pull_request;
  const errors = checkPR(pr);
  const log = execFileSync(
    "git",
    ["log", "--no-merges", "--format=%h %s", pr.base.sha + ".." + pr.head.sha],
    { encoding: "utf8" },
  );
  for (const line of log.trimEnd().split("\n").filter(Boolean)) {
    if (!validTitle(line.slice(line.indexOf(" ") + 1)))
      errors.push(
        line.split(" ")[0] + ": expected type(scope): specific outcome",
      );
  }
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}
