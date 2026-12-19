import { execFileSync } from "node:child_process";
import { realpathSync, readFileSync, readdirSync } from "node:fs";
import { relative, dirname, resolve } from "node:path";
import ts from "typescript";

const read = (path) => readFileSync(path, "utf8");
const edge = (from, to) => from + " -> " + to;

export function cycleEdges(edges) {
  const graph = new Map();
  for (const [a, b] of edges) {
    if (!graph.has(a)) graph.set(a, new Set());
    graph.get(a).add(b);
  }
  return edges
    .filter(([a, b]) => {
      const seen = new Set();
      function reaches(node) {
        if (node === a) return true;
        if (seen.has(node)) return false;
        seen.add(node);
        return [...(graph.get(node) ?? [])].some(reaches);
      }
      return reaches(b);
    })
    .map(([a, b]) => edge(a, b));
}

function frontend(root) {
  const config = ts.readConfigFile(resolve(root, "tsconfig.json"), read);
  if (config.error) throw Error("Cannot parse tsconfig.json");
  const { options } = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    root,
  );
  const modules = new Set(),
    imports = new Set(),
    files = [];
  const owner = (path) =>
    path.startsWith("packages/")
      ? path.split("/").slice(0, 2).join("/")
      : path.split("/")[3] === "main.tsx"
        ? "web/main"
        : "web/" + path.split("/")[3];
  const roots = ["apps/desktop/web", "packages"];
  for (const dir of roots) {
    for (const name of readdirSync(resolve(root, dir), { recursive: true })) {
      if (!/\.tsx?$/.test(name) || /(^|\/)(node_modules|dist)\//.test(name))
        continue;
      const path = dir + "/" + name;
      const file = resolve(root, path);
      modules.add(owner(path));
      const source = ts.createSourceFile(
        file,
        read(file),
        ts.ScriptTarget.Latest,
      );
      function visit(node) {
        const spec =
          ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
            ? node.moduleSpecifier
            : ts.isCallExpression(node) &&
                node.expression.kind === ts.SyntaxKind.ImportKeyword
              ? node.arguments[0]
              : null;
        if (spec && ts.isStringLiteralLike(spec)) {
          const target = ts.resolveModuleName(
            spec.text,
            file,
            options,
            ts.sys,
          ).resolvedModule;
          if (target && !target.isExternalLibraryImport) {
            const to = relative(root, target.resolvedFileName);
            if (roots.some((d) => to.startsWith(d + "/"))) {
              if (owner(path) !== owner(to))
                imports.add(edge(owner(path), owner(to)));
              const typeOnly = node.isTypeOnly || node.importClause?.isTypeOnly;
              if (!typeOnly) files.push([path, to]);
            }
          }
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
  return {
    modules: [...modules],
    imports: [...imports],
    cycles: cycleEdges(files),
  };
}

export function snapshot(root) {
  root = realpathSync(root);
  const cargo = (...args) =>
    execFileSync("cargo", args, { cwd: root, encoding: "utf8" });
  const { packages } = JSON.parse(
    cargo("metadata", "--locked", "--format-version", "1", "--no-deps"),
  );
  const crates = [],
    dependencies = [];
  for (const pkg of packages) {
    crates.push(pkg.name + " @ " + relative(root, dirname(pkg.manifest_path)));
    for (const dep of pkg.dependencies)
      if (!dep.kind) dependencies.push(edge(pkg.name, dep.name));
  }
  const lib = read(resolve(root, "apps/desktop/native/src/lib.rs"));
  const handlers = [
    ...lib.matchAll(/tauri::generate_handler!\s*\[([^\]]*)\]/g),
  ];
  if (handlers.length !== 1) throw Error("Expected one Tauri command registry");
  const commands = handlers[0][1]
    .replace(/\/\/[^\n]*/g, "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!commands.length || commands.some((s) => !/^\w+(::\w+)*$/.test(s)))
    throw Error("Unsupported Tauri registry syntax");
  const graph = { crates, dependencies, ...frontend(root), commands };
  for (const key in graph) graph[key] = [...new Set(graph[key])].sort();
  return graph;
}

export function forbidden(root) {
  const errors = [];
  for (const pkg of ["agent-core", "pudding-mcp"]) {
    const tree = execFileSync(
      "cargo",
      [
        "tree",
        "--locked",
        "--target",
        "aarch64-apple-darwin",
        "-p",
        pkg,
        "-e",
        "normal",
        "--prefix",
        "none",
        "--format",
        "{p}",
      ],
      { cwd: root, encoding: "utf8" },
    );
    const names = new Set(tree.split("\n").map((line) => line.split(" ")[0]));
    for (const dep of [
      "tokio",
      "reqwest",
      "tauri",
      "rig-core",
      "agent-runtime",
      "pudding",
      "pudding-mcp",
    ]) {
      if (dep !== pkg && names.has(dep))
        errors.push(edge(pkg, dep) + " forbidden in production tree");
    }
  }
  return errors;
}
