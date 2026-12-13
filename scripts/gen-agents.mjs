// Generates docs/agents/contract-map.md from docs/decisions.md, schema/, fixtures/ and the gates,
// and docs/case-dsl-reference.md from the case schemas.
// `--check` fails when the file is stale, a decision from D35 on has no row, or a mapped path is gone.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

process.chdir(new URL("..", import.meta.url).pathname);

const OUT = "docs/agents/contract-map.md";
const FIRST = 35;
const decisions = readFileSync("docs/decisions.md", "utf8");
const schemas = readdirSync("schema").filter((name) => name.endsWith(".schema.json")).sort();
const schemaText = new Map(schemas.map((name) => [name, readFileSync(join("schema", name), "utf8")]));
const gates = readFileSync("scripts/check-gates.mjs", "utf8");
const accessCases = new Set(readdirSync("fixtures/access"));

const sections = [];
const heading = /^### D(\d+)(?:\s*(?:\+|and|,)\s*D\d+)*\. (.+)$/gm;
const marks = [...decisions.matchAll(heading)];
marks.forEach((match, i) => {
  const end = i + 1 < marks.length ? marks[i + 1].index : decisions.indexOf("\n## ", match.index + 1);
  sections.push({ n: Number(match[1]), title: match[2].trim(), body: decisions.slice(match.index, end === -1 ? undefined : end) });
});

const cell = (items) => (items.length === 0 ? "–" : items.join(", "));
const rows = [...sections].sort((a, b) => a.n - b.n)
  .filter((s) => s.n >= FIRST)
  .map((s) => {
    const word = new RegExp(`\\bD${s.n}\\b`);
    const inSchemas = schemas.filter((name) => word.test(schemaText.get(name))).map((name) => `\`schema/${name}\``);
    const fixtures = new Set();
    for (const [, path] of s.body.matchAll(/`(fixtures\/[\w./-]+?)\/?`/g)) if (existsSync(path)) fixtures.add(`\`${path}\``);
    for (const [, name] of s.body.matchAll(/`access\/([\w-]+)`/g)) if (accessCases.has(name)) fixtures.add(`\`fixtures/access/${name}\``);
    const gateCount = [...gates.matchAll(new RegExp(`mustFail\\("D${s.n}[:\\s]`, "g"))].length;
    const title = s.title.replace(/\|/g, "\\|");
    return `| D${s.n} | ${title} | ${cell(inSchemas)} | ${cell([...fixtures].sort())} | ${gateCount || "–"} |`;
  });

// The case DSL reference: every key of the case schemas, with its type, constraints and description.
const DSL = "docs/case-dsl-reference.md";
const DSL_FILES = [
  ["case.schema.json", "`case.json`"],
  ["case-input.schema.json", "`input.json`"],
  ["case-actors.schema.json", "`actor.json`"],
  ["case-request.schema.json", "`request.json`"],
  ["case-protocol.schema.json", "`expected.<actor>.protocol.json`"],
];
const oneLine = (value) => String(value).replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
function dslRows(file) {
  const schema = JSON.parse(schemaText.get(file));
  const local = (ref) => (ref?.startsWith("#/") ? ref.slice(2).split("/").reduce((o, k) => o?.[k], schema) : undefined);
  const rows = new Map();
  const typeOf = (node) => {
    if (node.const !== undefined) return `const ${JSON.stringify(node.const)}`;
    if (node.enum) return node.enum.map((v) => JSON.stringify(v)).join(" \\| ");
    if (node.$ref) return node.$ref.startsWith("#/") ? (local(node.$ref)?.title ?? node.$ref.split("/").at(-1)) : `\`${node.$ref}\``;
    if (node.type) return [node.type].flat().join(" \\| ");
    if (node.oneOf || node.anyOf) return "one of several shapes";
    return "any";
  };
  const limits = (node) => {
    const out = [];
    for (const key of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "pattern", "format"]) if (node[key] !== undefined) out.push(`${key} ${key === "pattern" ? `\`${node[key]}\`` : node[key]}`);
    if (node.uniqueItems) out.push("unique items");
    return out.join(", ");
  };
  const walk = (node, path, seen) => {
    if (!node || typeof node !== "object") return;
    if (node.$ref?.startsWith("#/")) {
      if (seen.has(node.$ref)) return;
      walk(local(node.$ref), path, new Set([...seen, node.$ref]));
    }
    for (const key of ["allOf", "anyOf", "oneOf"]) for (const part of node[key] ?? []) walk(part, path, seen);
    for (const key of ["if", "then", "else"]) walk(node[key], path, seen);
    for (const [name, child] of Object.entries(node.properties ?? {})) {
      if (child === false || typeof child !== "object") continue;
      const at = `${path}${path ? "." : ""}${name}`;
      const target = child.$ref?.startsWith("#/") ? local(child.$ref) : undefined;
      const description = child.description ?? target?.description ?? "";
      const row = rows.get(at) ?? { types: new Set(), limits: new Set(), descriptions: new Set() };
      row.types.add(typeOf(child));
      if (limits(child)) row.limits.add(limits(child));
      if (description) row.descriptions.add(oneLine(description));
      rows.set(at, row);
      walk(child, at, seen);
    }
    if (node.items && typeof node.items === "object") walk(node.items, `${path}[]`, seen);
    if (node.additionalProperties && typeof node.additionalProperties === "object") walk(node.additionalProperties, `${path}{}`, seen);
  };
  walk(schema, "", new Set());
  return [...rows.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([at, row]) => `| \`${at}\` | ${oneLine([...row.types].join("; or "))} | ${oneLine([...row.limits].join("; or ")) || "–"} | ${[...row.descriptions].join(" Or, in another shape: ") || "–"} |`);
}
const dslText = `# Case DSL reference (generated)

Generated by \`npm run gen:agents\` from the case schemas; \`npm run check:agents\` fails when it is stale. Do not edit by hand. The rules, the runner profile and the versioning of the DSL are in \`docs/case-dsl.md\`; the oracle behind each key is in \`docs/fixtures.md\` and \`scripts/check-cases.mjs\`.

Paths use \`.\` for object keys, \`[]\` for array items and \`{}\` for the values of a map. A key listed under several shapes (\`oneOf\`, \`if\`/\`then\`) appears once. Every object is closed: a key not listed here is invalid.
${DSL_FILES.map(([file, name]) => `
## ${name} (\`schema/${file}\`)

| Key | Type | Limits | Description |
| --- | --- | --- | --- |
${dslRows(file).join("\n")}
`).join("")}`;

const text = `# Contract map (generated)

Generated by \`npm run gen:agents\` from \`docs/decisions.md\`, \`schema/\`, \`fixtures/\` and \`scripts/check-gates.mjs\`; \`npm run check:agents\` fails when it is stale. Do not edit by hand.

One row per decision from D${FIRST}: the schemas whose text cites it, the fixtures and required access cases its text names, and the number of gates in \`scripts/check-gates.mjs\` whose name starts with it. A dash means none is cited, not that none applies: read the decision. Rust types and Vue components are mapped in the \`docs/agents/\` of xitekit-rs and xitekit-vue.

| Decision | Title | Schemas | Fixtures and cases | Gates |
| --- | --- | --- | --- | --- |
${rows.join("\n")}
`;

if (process.argv.includes("--check")) {
  const problems = [];
  const current = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
  if (current !== text) problems.push(`${OUT} is stale: run npm run gen:agents`);
  if ((existsSync(DSL) ? readFileSync(DSL, "utf8") : "") !== dslText) problems.push(`${DSL} is stale: run npm run gen:agents`);
  // D139: every DSL key is used by at least one valid fixture of its file kind.
  const fileOf = { "case.schema.json": "case.json", "case-input.schema.json": "input.json", "case-actors.schema.json": "actor.json", "case-request.schema.json": "request.json", "case-protocol.schema.json": ".protocol.json" };
  const jsonFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? jsonFiles(join(dir, e.name)) : e.name.endsWith(".json") ? [join(dir, e.name)] : []));
  const all = jsonFiles("fixtures").filter((path) => !path.includes("/invalid/"));
  for (const [file] of DSL_FILES) {
    const base = file.replace(".schema.json", "");
    const text = all.filter((path) => path.startsWith(`fixtures/${base}/`) || path.endsWith(fileOf[file].startsWith(".") ? fileOf[file] : `/${fileOf[file]}`)).map((path) => readFileSync(path, "utf8")).join("\n");
    for (const line of dslRows(file)) {
      const key = /^\| `([^`]+)`/.exec(line)[1].split(".").at(-1).replace(/(\[\]|\{\})+$/, "");
      if (!text.includes(`"${key}"`)) problems.push(`schema/${file}: key ${key} is used by no valid fixture (D139)`);
      // D139: the runner-facing keys carry their rule in the schema.
      if (["case-request.schema.json", "case-protocol.schema.json"].includes(file) && line.endsWith("| – |")) problems.push(`schema/${file}: key ${/^\| `([^`]+)`/.exec(line)[1]} has no description (D139)`);
    }
  }
  const mapped = new Set(sections.map((s) => s.n));
  const last = Math.max(...mapped);
  for (let n = FIRST; n <= last; n += 1) if (!mapped.has(n) && !new RegExp(`### D\\d+[^\\n]*\\bD${n}\\b`).test(decisions)) problems.push(`decision D${n} has no heading in docs/decisions.md`);
  const agents = readFileSync("AGENTS.md", "utf8");
  if (agents.split("\n").length > 200) problems.push("AGENTS.md is longer than 200 lines");
  const readmeLines = readFileSync("README.md", "utf8").trimEnd().split("\n").length;
  if (readmeLines > 60) problems.push(`README.md has ${readmeLines} lines (at most 60): prose goes into docs/, indexed in docs/README.md`);
  for (const [, path] of agents.matchAll(/`((?:docs|schema|scripts|fixtures|i18n|types|tests)\/[\w./-]*[\w/])`/g)) if (!/[*{}<>]/.test(path) && !existsSync(path)) problems.push(`AGENTS.md names ${path}, which does not exist`);
  for (const [, path] of readFileSync("llms.txt", "utf8").matchAll(/\]\(([^)]+)\)/g)) {
    const local = path.replace(/^https:\/\/raw\.githubusercontent\.com\/xitedev\/xitekit-spec\/main\//, "");
    if (!/^https?:/.test(local) && !existsSync(local)) problems.push(`llms.txt links ${path}, which does not exist`);
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  console.log(`agents ok: ${rows.length} decisions mapped`);
} else {
  writeFileSync(OUT, text);
  writeFileSync(DSL, dslText);
  console.log(`gen-agents: wrote ${OUT} (${rows.length} decisions) and ${DSL}`);
}
