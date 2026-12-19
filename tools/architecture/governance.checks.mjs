import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { validTitle, checkPR } from "./delivery.mjs";
import { cycleEdges, snapshot } from "./graph.mjs";

const title = "feat(memory): preserve source references";
const template = readFileSync(".github/pull_request_template.md", "utf8");

test("require scoped outcomes and real section content", () => {
  assert.ok(validTitle(title));
  assert.ok(validTitle("fix(agent-core): 清理已遗忘的摘要"));
  for (const bad of [
    "wip",
    "feat: something",
    "fix(core): update",
    "feat(x): ",
  ])
    assert.ok(!validTitle(bad));
  assert.equal(checkPR({ title, body: template }).length, 4);
  const body = template.replaceAll(/^(## .+)$/gm, "$1\nActual result");
  assert.deepEqual(checkPR({ title, body }), []);
  assert.equal(
    checkPR({ title, body: body.replace("Actual result", "TBD") }).length,
    1,
  );
});

test("one extra edge can close a longer cycle", () => {
  const edges = [
    ["a", "b"],
    ["b", "c"],
    ["c", "d"],
  ];
  assert.deepEqual(cycleEdges(edges), []);
  assert.deepEqual(cycleEdges([...edges, ["c", "a"]]), [
    "a -> b",
    "b -> c",
    "c -> a",
  ]);
});

test("isolated tasks pass separately but the combined imports fail even after regeneration", (t) => {
  const temp = mkdtempSync(join(tmpdir(), "pudding-test-"));
  const git = (...args) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  const base = git("rev-parse", "HEAD");
  git("worktree", "add", "-q", "--detach", temp, base);
  t.after(() => {
    git("worktree", "remove", "--force", temp);
    rmSync(temp, { recursive: true, force: true });
  });
  const original = snapshot(temp);
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [resolve("tools/architecture/check.mjs"), ...args],
      {
        cwd: temp,
        encoding: "utf8",
        env: { ...process.env, ARCH_BASE: base, GITHUB_STEP_SUMMARY: "" },
      },
    );
  for (const lang of ["en", "zh-CN"]) {
    const path = "docs/" + lang + "/ARCHITECTURE.md";
    copyFileSync(path, join(temp, path));
  }
  const web = join(temp, "apps/desktop/web");
  function task(name, other) {
    mkdirSync(join(web, name), { recursive: true });
    writeFileSync(
      join(web, name, "index.ts"),
      other ? 'import "@desktop/' + other + '/index";' : "export {};",
    );
  }
  function refresh() {
    const result = run("--write");
    assert.equal(result.status, 0, result.stderr);
  }
  refresh();
  assert.equal(run().status, 0);
  task("alpha", "beta");
  task("beta");
  assert.match(run().stdout, /Stale docs\/architecture-facts/);
  refresh();
  assert.equal(run().status, 0);
  task("alpha");
  task("beta", "alpha");
  refresh();
  assert.equal(run().status, 0);
  task("alpha", "beta");
  refresh();
  const both = run();
  assert.equal(both.status, 1);
  assert.match(both.stdout, /New module cycle edge: web\/alpha -> web\/beta/);
  assert.match(both.stdout, /New file cycle edge/);
  assert.deepEqual(
    snapshot(temp).imports.filter((e) => !e.includes("alpha")),
    original.imports,
  );
});

test("delivery CLI checks every non-merge commit, including a bad intermediate one", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "delivery-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=test@example.invalid",
        ...args,
      ],
      { cwd: dir, encoding: "utf8" },
    ).trim();
  git("init", "-q");
  const commit = (message) => {
    git("commit", "-q", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const base = commit("base");
  const event = join(dir, "event.json");
  function verify(head) {
    writeFileSync(
      event,
      JSON.stringify({
        pull_request: {
          base: { sha: base },
          head: { sha: head },
          title,
          body: template.replaceAll(/^(## .+)$/gm, "$1\nResult"),
        },
      }),
    );
    return spawnSync(
      process.execPath,
      [resolve("tools/architecture/delivery.mjs")],
      {
        cwd: dir,
        env: { ...process.env, GITHUB_EVENT_PATH: event },
        encoding: "utf8",
      },
    );
  }
  assert.equal(verify(commit(title)).status, 0);
  const bad = commit("wip");
  const result = verify(commit(title));
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(bad.slice(0, 7)));
});

test("reject a transitive runtime dependency even when renamed", async (t) => {
  const { forbidden } = await import("./graph.mjs");
  const dir = mkdtempSync(join(tmpdir(), "cargo-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "Cargo.toml"),
    '[workspace]\nmembers=["agent-core","pudding-mcp","bridge","tokio"]\nresolver="2"\n',
  );
  for (const [name, dep] of [
    ["agent-core", "bridge"],
    ["bridge", "tokio"],
    ["tokio"],
    ["pudding-mcp"],
  ]) {
    mkdirSync(join(dir, name, "src"), { recursive: true });
    writeFileSync(join(dir, name, "src/lib.rs"), "");
    writeFileSync(
      join(dir, name, "Cargo.toml"),
      '[package]\nname="' +
        name +
        '"\nversion="0.1.0"\nedition="2021"\n' +
        (dep
          ? '[dependencies]\nalias={package="' +
            dep +
            '", path="../' +
            dep +
            '"}\n'
          : ""),
    );
  }
  execFileSync("cargo", ["generate-lockfile", "--offline"], { cwd: dir });
  assert.deepEqual(forbidden(dir), [
    "agent-core -> tokio forbidden in production tree",
  ]);
});
