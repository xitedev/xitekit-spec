// Negative tests for the gates themselves: each test breaks a copy of the repository in a
// temporary directory, runs one gate there and expects it to fail for the stated reason.
// The working tree is never touched; the copy is deleted at the end, even on failure.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { root } from "./lib.mjs";

const GATES = {
  schema: "scripts/validate.mjs",
  canonical: "scripts/check-canonical.mjs",
  cases: "scripts/check-cases.mjs",
  vectors: "scripts/check-vectors.mjs",
  agents: ["scripts/gen-agents.mjs", "--check"],
};

const work = mkdtempSync(join(tmpdir(), "xitekit-gates-"));
const cleanup = () => rmSync(work, { recursive: true, force: true });
process.on("exit", cleanup);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => process.exit(130));
}

const skip = new Set([".git", "node_modules"]);
cpSync(root, work, {
  recursive: true,
  filter: (src) => !relative(root, src).split(sep).some((part) => skip.has(part)),
});
symlinkSync(join(root, "node_modules"), join(work, "node_modules"), "dir");

const at = (path) => join(work, path);
const readJson = (path) => JSON.parse(readFileSync(at(path), "utf8"));
const writeJson = (path, value) => writeFileSync(at(path), `${JSON.stringify(value, null, 2)}\n`);
const editText = (path, edit) => {
  const before = readFileSync(at(path), "utf8");
  const after = edit(before);
  // An edit that matches nothing would let a gate pass without breaking anything.
  if (after === before) throw new Error(`gate edit of ${path} changed nothing`);
  writeFileSync(at(path), after);
};
const editJson = (path, edit) => {
  const value = readJson(path);
  edit(value);
  writeJson(path, value);
};
/** Puts back every path a test touched, from the real repository; paths a test added are removed. */
function restore(paths) {
  for (const path of paths) {
    rmSync(at(path), { recursive: true, force: true });
    if (existsSync(join(root, path))) cpSync(join(root, path), at(path), { recursive: true });
  }
}

function runGate(gate, env = {}) {
  const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", ...[GATES[gate]].flat()], {
    cwd: work,
    encoding: "utf8",
    env: { ...process.env, XK_STRICT_DATA: "", ...env },
  });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

let failed = 0;
let passed = 0;
function report(ok, name, detail) {
  if (ok) {
    passed += 1;
    console.log(`gate ok: ${name}`);
  } else {
    failed += 1;
    console.error(`gate FAILED: ${name}\n${detail}`);
  }
}

/** Breaks the copy, runs the gate, expects a non-zero exit whose output contains `expect`. */
function mustFail(name, gate, touched, mutate, expect, env) {
  try {
    mutate();
    const { status, output } = runGate(gate, env);
    const tail = output.trim().split("\n").slice(-6).join("\n");
    report(status !== 0 && output.includes(expect), `${name} → check:${gate} fails`, `  exit ${status}, expected output to contain ${JSON.stringify(expect)}\n${tail}`);
  } finally {
    restore(touched);
  }
}

/** Changes the copy in a way the contract allows, runs the gate, expects exit 0. */
function mustPass(name, gate, touched, mutate) {
  try {
    mutate();
    const { status, output } = runGate(gate);
    report(status === 0, `${name} → check:${gate} passes`, `  exit ${status}\n${output.trim().split("\n").slice(-6).join("\n")}`);
  } finally {
    restore(touched);
  }
}

/** The untouched copy must pass every gate, or the failures below would prove nothing. */
for (const gate of Object.keys(GATES)) {
  const { status, output } = runGate(gate);
  report(status === 0, `unchanged copy → check:${gate} passes`, output.trim().split("\n").slice(-6).join("\n"));
}
if (failed > 0) {
  console.error("check-gates: the unchanged copy does not pass; fix the gates first");
  process.exit(1);
}

const MASKED_ROWS = "fixtures/access/masked-sort-blocked/expected.manager.filter.rows.json";
const MASKED_SCHEMA = "fixtures/access/masked-sort-blocked/expected.manager.schema.json";
function firstMaskedCell(rows) {
  for (const row of rows.rows) {
    for (const cell of Object.values(row.cells)) if (cell.masked === true) return cell;
  }
  throw new Error(`${MASKED_ROWS} has no masked cell`);
}
function firstPlainCell(rows) {
  for (const row of rows.rows) {
    for (const cell of Object.values(row.cells)) if (cell.masked !== true && typeof cell.v === "string") return cell;
  }
  throw new Error(`${MASKED_ROWS} has no plain string cell`);
}
const maskedColumn = (schema) => schema.columns.find((column) => column.masked === true);

// B1: a masked cell or column that could carry the raw value.
for (const [key, value] of [
  ["formatted", "+380 50 123 4567"],
  ["href", "tel:+380501234567"],
  ["tooltip", "+380501234567"],
]) {
  mustFail(`B1 masked cell with ${key}`, "schema", [MASKED_ROWS], () => editJson(MASKED_ROWS, (rows) => {
    firstMaskedCell(rows)[key] = value;
  }), `expected valid, but failed: access/masked-sort-blocked/expected.manager.filter.rows.json`);
}
for (const decoration of [{ kind: "copy" }, { kind: "link" }, { filter: "phone", kind: "quick_filter" }]) {
  mustFail(`B1 masked column with ${decoration.kind} decoration`, "schema", [MASKED_SCHEMA], () => editJson(MASKED_SCHEMA, (schema) => {
    maskedColumn(schema).decorations = [decoration];
  }), "expected valid, but failed: access/masked-sort-blocked/expected.manager.schema.json");
}

// S1: formatted forms of a raw phone number in what the manager receives.
for (const text of ["+380 50 123 4567", "050 123 4567", "+1 202-555-0143"]) {
  mustFail(`S1 formatted phone ${JSON.stringify(text)} in manager rows`, "cases", [MASKED_ROWS], () => editJson(MASKED_ROWS, (rows) => {
    firstPlainCell(rows).v = `call ${text}`;
  }), "leak for manager");
}

// S2: a required access case disappears.
mustFail("S2 reveal-audit/case.json deleted", "cases", ["fixtures/access/reveal-audit"], () => {
  unlinkSync(at("fixtures/access/reveal-audit/case.json"));
}, "required access case is missing");
mustFail("S2 reveal-audit directory deleted", "cases", ["fixtures/access/reveal-audit"], () => {
  rmSync(at("fixtures/access/reveal-audit"), { recursive: true });
}, "required access case is missing");
mustFail("S2 reorder-policy directory deleted", "cases", ["fixtures/access/reorder-policy"], () => {
  rmSync(at("fixtures/access/reorder-policy"), { recursive: true });
}, "required access case is missing");
mustFail("S2 reorder-invalid directory deleted", "cases", ["fixtures/access/reorder-invalid"], () => {
  rmSync(at("fixtures/access/reorder-invalid"), { recursive: true });
}, "required access case is missing");

// D101: options come from the actor's scope; hidden and unknown fields answer 404.
const OS = "fixtures/access/options-scope";
mustFail("options-scope: manager gets an item of another team", "cases", [`${OS}/expected.manager.protocol.json`], () =>
  editJson(`${OS}/expected.manager.protocol.json`, (protocol) => {
    protocol.steps[0].body.items.push({ label: "Zeta Set", value: 6 });
  }), "step related: options of related_id for manager must be exactly the rows inside the scope");
mustFail("options-scope: manager gets options of a field it may not see", "cases", [`${OS}/expected.manager.protocol.json`], () =>
  editJson(`${OS}/expected.manager.protocol.json`, (protocol) => {
    protocol.steps[1] = { id: "internal", schema: "options.schema.json", status: 200, body: { hasMore: false, items: [] } };
  }), "options of internal_ref_id must answer a bare 404 for manager");
mustFail("options-scope directory deleted", "cases", [OS], () => {
  rmSync(at(OS), { recursive: true });
}, "required access case is missing");
const osEdit = (actor, fn) => () => editJson(`${OS}/expected.${actor}.protocol.json`, fn);
mustFail("options-scope: admin misses a row", "cases", [`${OS}/expected.admin.protocol.json`],
  osEdit("admin", (p) => { p.steps[0].body.items.pop(); }), "step related: options of related_id for admin must be exactly the rows inside the scope");
mustFail("options-scope: wrong order", "cases", [`${OS}/expected.manager.protocol.json`],
  osEdit("manager", (p) => { p.steps[0].body.items.reverse(); }), "step related: options of related_id for manager must be exactly the rows inside the scope");
mustFail("options-scope: hasMore true", "cases", [`${OS}/expected.manager.protocol.json`],
  osEdit("manager", (p) => { p.steps[0].body.hasMore = true; }), "step related: options of related_id for manager must be exactly the rows inside the scope");
mustFail("options-scope: extra item key", "cases", [`${OS}/expected.manager.protocol.json`],
  osEdit("manager", (p) => { p.steps[0].body.items[0].description = "team 20"; }), "step related: options of related_id for manager must be exactly the rows inside the scope");
mustFail("options-scope: unknown field answers options", "cases", [`${OS}/expected.admin.protocol.json`],
  osEdit("admin", (p) => { p.steps[2] = { id: "unknown", schema: "options.schema.json", status: 200, body: { hasMore: false, items: [] } }; }), "options of team_id must answer a bare 404 for admin");
mustFail("options-scope: unexplained 429", "cases", [`${OS}/expected.manager.protocol.json`],
  osEdit("manager", (p) => { p.steps[1] = { id: "internal", status: 429 }; }), "options of internal_ref_id must answer a bare 404 for manager");
mustFail("options-scope: step with a query", "cases", [`${OS}/request.json`],
  () => editJson(`${OS}/request.json`, (r) => { r.steps[0].url += "?limit=1"; }), "an options step in an access case sends only search, key and values[<field>]");
mustFail("options-scope: source label on a sensitive column", "cases", [`${OS}/input.json`],
  () => editJson(`${OS}/input.json`, (i) => { i.form.fields.push({ name: "phone", type: "phone", sensitive: { mask: { keep: 4, kind: "phone" }, reveal: "items.phone.reveal", unmask: "items.phone.unmask" } }); i.form.fields[1].source.label = "phone"; }), "source.label phone is a sensitive or password column");

mustFail("options-scope: ignore on an options step", "cases", [`${OS}/expected.manager.protocol.json`],
  osEdit("manager", (p) => { p.steps[0].ignore = ["/items"]; }), "an options step compares the whole answer, no ignore");
mustFail("options-scope: actor without the form ability gets options", "cases", [`${OS}/actor.json`],
  () => editJson(`${OS}/actor.json`, (a) => { a.manager.abilities = a.manager.abilities.filter((x) => x !== "items.update"); }), "must answer a bare 403 for manager (no items.update, D94)");
mustFail("options-scope: non-null cursor", "cases", [`${OS}/expected.manager.protocol.json`],
  osEdit("manager", (p) => { p.steps[0].body.cursor = "next"; }), "step related: options of related_id for manager must be exactly the rows inside the scope");
mustFail("options-scope: wrong schema", "cases", [`${OS}/expected.manager.protocol.json`],
  osEdit("manager", (p) => { p.steps[0].schema = "error.schema.json"; }), "must answer 200 with options.schema.json");
mustFail("options-scope: source on a text field", "cases", [`${OS}/input.json`],
  () => editJson(`${OS}/input.json`, (i) => { i.form.fields[0].source = { label: "name" }; }), "source is only for async_select fields");
mustFail("options-scope: other label column without see", "cases", [`${OS}/input.json`],
  () => editJson(`${OS}/input.json`, (i) => { delete i.form.fields[2].see; }), "is not resource.label, so the field declares the see ability");
mustFail("options-scope: out-of-scope label not declared as leak", "cases", [`${OS}/case.json`],
  () => editJson(`${OS}/case.json`, (c) => { c.leaks[0].values = c.leaks[0].values.filter((v) => v !== "Zeta Set"); }), "Zeta Set (row 6, outside the scope of manager) is not a declared leak");
mustFail("options-scope: hidden column value not declared as leak", "cases", [`${OS}/case.json`],
  () => editJson(`${OS}/case.json`, (c) => { c.leaks[1].values.pop(); }), "AC-007 (column internal_code, hidden from manager) is not a declared leak");
mustFail("options-scope: NULL label in scope", "cases", [`${OS}/input.json`],
  () => editJson(`${OS}/input.json`, (i) => { i.form.fields[2].source.label = "discount_note"; }), "has a NULL discount_note");
const osDropHidden = () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.viewer.protocol.json"]) editJson(`${OS}/${file}`, (r) => { r.steps = r.steps.filter((x) => !x.url?.includes("/internal_ref_id") && !["internal", "key-hidden-field"].includes(x.id)); });
};
mustFail("options-scope: hidden field not requested", "cases", ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.viewer.protocol.json"].map((f) => `${OS}/${f}`),
  osDropHidden, "internal_ref_id is missing");

// D149: options search and key: scope first, 404 before 403, cleaned search, record left out.
const osStep = (p, id) => p.steps.find((x) => x.id === id);
const OS_ITEM = (value, label) => ({ label, value });
for (const [name, actor, id, change, expect] of [
  ["search ignored", "manager", "search-hit", (st) => { st.body.items = [OS_ITEM(1, "Alpha Widget"), OS_ITEM(2, "Beta Gadget"), OS_ITEM(5, "Epsilon Kit")]; }, "whose label contains \"gad\""],
  ["search reaches another team", "manager", "search-scope", (st) => { st.body.items = [OS_ITEM(3, "Gamma Tool")]; }, "whose label contains \"tool\""],
  ["search not cleaned", "admin", "search-cleaned", (st) => { st.body.items = []; }, "whose label contains \"beta\""],
  ["blank search lists nothing", "manager", "search-blank", (st) => { st.body.items = []; }, "step search-blank: options of related_id for manager must be exactly"],
  ["record not left out", "manager", "key-self", (st) => { st.body.items.unshift(OS_ITEM(1, "Alpha Widget")); }, "without the record itself"],
  ["key narrows a field without excludeSelf", "admin", "key-ok", (st) => { st.body.items.shift(); }, "step key-ok: options of replacement_id for admin must be exactly"],
  ["search reads a hidden column", "manager", "search-hidden", (st) => { st.body.items = [OS_ITEM(1, "Alpha Widget")]; }, "whose label contains \"ac\""],
  ["search with a key crosses the scope", "manager", "key-search-scope", (st) => { st.body.items = [OS_ITEM(3, "Gamma Tool")]; }, "whose label contains \"tool\""],
  ["404 with a telling header", "manager", "key-scope", { headers: { "X-Reason": "scope" } }, "must answer a bare 404 for manager before the ability"],
  ["junk key read as an id", "admin", "key-junk", { status: 200, schema: "options.schema.json", body: { hasMore: false, items: [] } }, "must answer a bare 404 for admin"],
  ["out-of-scope key answers options", "manager", "key-scope", { status: 200, schema: "options.schema.json", body: { hasMore: false, items: [] } }, "must answer a bare 404 for manager before the ability"],
  ["out-of-scope key answers 403 for the viewer", "viewer", "key-scope", { status: 403 }, "must answer a bare 404 for viewer before the ability"],
  ["unknown key answers the first page", "admin", "key-unknown", { status: 200, schema: "options.schema.json", body: { hasMore: false, items: [] } }, "must answer a bare 404 for admin"],
  ["padded key read as an id", "admin", "key-padded", { status: 200, schema: "options.schema.json", body: { hasMore: false, items: [] } }, "must answer a bare 404 for admin"],
  ["repeated key answers 422", "admin", "key-repeated", { status: 422, schema: "validation-error.schema.json", body: { errors: { key: ["Invalid."] } } }, "must answer a bare 404 for admin"],
  ["bracketed key ignored", "manager", "key-bracket", { status: 200, schema: "options.schema.json", body: { hasMore: false, items: [OS_ITEM(1, "Alpha Widget"), OS_ITEM(2, "Beta Gadget"), OS_ITEM(5, "Epsilon Kit")] } }, "must answer a bare 404 for manager"],
  ["404 with a body naming the key", "manager", "key-unknown", { body: { message: "Item 99 not found" }, schema: "error.schema.json" }, "must answer a bare 404 for manager"],
  ["viewer gets options", "viewer", "related", { status: 200, schema: "options.schema.json", body: { hasMore: false, items: [] } }, "must answer a bare 403 for viewer"],
  ["viewer refused by field before ability", "viewer", "key-unknown-field", { status: 404 }, "must answer a bare 403 for viewer"],
]) mustFail(`options-scope: ${name}`, "cases", [`${OS}/expected.${actor}.protocol.json`], osEdit(actor, (p) => { const st = osStep(p, id); if (typeof change === "function") change(st); else Object.assign(st, change); }), expect);
const osDrop = (...ids) => () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.viewer.protocol.json"]) editJson(`${OS}/${file}`, (r) => { r.steps = r.steps.filter((x) => !ids.includes(x.id)); });
};
const OS_ALL = ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.viewer.protocol.json"].map((f) => `${OS}/${f}`);
for (const [ids, outcome] of [
  [["search-hit", "search-cleaned"], "\"search-hit\""],
  [["search-scope"], "missing [\"search-scope\"]"],
  [["search-miss", "search-hidden"], "\"search-miss\""],
  [["search-hidden"], "\"search-hidden\""],
  [["key-padded"], "\"404-key-padded\""],
  [["key-search", "key-search-scope"], "\"key-search\""],
  [["key-search-scope"], "\"key-search-scope\""],
  [["search-blank"], "missing [\"search-blank\"]"],
  [["search-cleaned"], "missing [\"search-cleaned\"]"],
  [["key-ok"], "\"key-ok\""],
  [["key-self"], "\"key-self\""],
  [["key-unknown", "key-padded", "key-junk"], "\"404-key-unknown\""],
  [["key-dots", "key-repeated", "key-bracket"], "missing [\"404-key-malformed\"]"],
  [["key-scope"], "\"404-key-scope\""],
  [["key-hidden-field", "key-unknown-field"], "missing [\"404-field-key\"]"],
  [["key-unknown", "key-padded", "key-junk", "key-dots", "key-repeated", "key-bracket", "key-scope"], "\"404-key-before-403\""],
  [["key-ok", "key-self", "key-search", "key-search-scope", "key-hidden-field", "key-unknown-field", "dep-readonly", "dep-hidden-key", "dep-hidden-key-stored", "dep-readonly-missing"], "\"403-key\""],
]) mustFail(`options-scope: ${outcome}`, "cases", OS_ALL, osDrop(...ids), outcome);
mustFail("options-scope: search term matching inside a word", "cases", [`${OS}/request.json`], () => editJson(`${OS}/request.json`, (r) => { r.steps.find((x) => x.id === "search-hit").url = "/_xk/form/items.edit/options/related_id?search=adg"; }), "matches some label inside a word");
mustFail("options-scope: no actor without the form ability", "cases", [`${OS}/actor.json`], () => editJson(`${OS}/actor.json`, (a) => { a.viewer.abilities.push("items.update"); }), "an actor without the form's save ability and without the scope bypass");
mustFail("options-scope: the refused actor bypasses the scope", "cases", [`${OS}/actor.json`], () => editJson(`${OS}/actor.json`, (a) => { a.viewer.abilities.push("items.view_any"); }), "an actor without the form's save ability and without the scope bypass");
mustFail("options-scope: repeated search", "cases", [`${OS}/request.json`], () => editJson(`${OS}/request.json`, (r) => { r.steps.find((x) => x.id === "search-hit").url += "&search=beta"; }), "a repeated search is not modelled");

// D150: options dependency values: narrowed rows, empty and invalid values, unseen and readonly dependencies.
for (const [name, actor, id, change, expect] of [
  ["dependency ignored", "manager", "dep-hit", (st) => { st.body.items = [OS_ITEM(1, "Alpha Widget"), OS_ITEM(2, "Beta Gadget"), OS_ITEM(5, "Epsilon Kit")]; }, "step dep-hit: options of same_status_id for manager must be exactly"],
  ["dependency crosses the scope", "manager", "dep-scope", (st) => { st.body.items = [OS_ITEM(4, "Delta Part"), OS_ITEM(5, "Epsilon Kit")]; }, "step dep-scope: options of same_status_id for manager must be exactly"],
  ["missing dependency lists everything", "admin", "dep-missing", (st) => { st.body.items = [OS_ITEM(1, "Alpha Widget")]; }, "step dep-missing: options of same_status_id for admin must be exactly"],
  ["invalid dependency answers 422", "admin", "dep-invalid", { status: 422, schema: "validation-error.schema.json", body: { errors: { "values.status": ["Invalid."] } } }, "step dep-invalid: options of same_status_id must answer 200"],
  ["readonly dependency read from the request", "manager", "dep-readonly", (st) => { st.body.items = [OS_ITEM(1, "Alpha Widget")]; }, "step dep-readonly: options of same_status_id for manager must be exactly"],
  ["writable dependency read from the record", "admin", "dep-readonly", (st) => { st.body.items = [OS_ITEM(2, "Beta Gadget")]; }, "step dep-readonly: options of same_status_id for admin must be exactly"],
  ["hidden dependency used", "manager", "dep-hidden", (st) => { st.body.items = [OS_ITEM(1, "Alpha Widget")]; }, "step dep-hidden: options of same_code_id for manager must be exactly"],
  ["unknown value name not ignored", "admin", "dep-ignored", (st) => { st.body.items = []; }, "step dep-ignored: options of same_status_id for admin must be exactly"],
  ["hidden name used as a filter", "manager", "dep-ignored-hidden", (st) => { st.body.items = []; }, "step dep-ignored-hidden: options of same_status_id for manager must be exactly"],
  ["hidden dependency used with a key", "manager", "dep-hidden-key", (st) => { st.body.items = [OS_ITEM(2, "Beta Gadget")]; }, "step dep-hidden-key: options of same_code_id for manager must be exactly"],
  ["hidden dependency read from the record", "manager", "dep-hidden-key-stored", (st) => { st.body.items = [OS_ITEM(1, "Alpha Widget")]; }, "step dep-hidden-key-stored: options of same_code_id for manager must be exactly"],
  ["readonly dependency missing read as empty", "manager", "dep-readonly-missing", (st) => { st.body.items = []; }, "step dep-readonly-missing: options of same_status_id for manager must be exactly"],
  ["out-of-scope-only value answers rows", "manager", "dep-scope-only", (st) => { st.body.items = [OS_ITEM(7, "Eta Gear")]; }, "step dep-scope-only: options of same_status_id for manager must be exactly"],
  ["values narrow a field without dependencies", "admin", "values-no-filter", (st) => { st.body.items = [OS_ITEM(1, "Alpha Widget"), OS_ITEM(3, "Gamma Tool"), OS_ITEM(6, "Zeta Set")]; }, "step values-no-filter: options of related_id for admin must be exactly"],
]) mustFail(`options-scope: ${name}`, "cases", [`${OS}/expected.${actor}.protocol.json`], osEdit(actor, (p) => { const st = osStep(p, id); if (typeof change === "function") change(st); else Object.assign(st, change); }), expect);
for (const [ids, outcome] of [
  [["dep-hit", "dep-ignored", "dep-scope", "dep-ignored-hidden"], "\"dep-hit\""],
  [["dep-hidden", "dep-hidden-key"], "a narrowed hit of same_code_id"],
  [["dep-missing", "dep-hidden-blank", "dep-hidden-key-stored"], "\"dep-missing\""],
  [["dep-scope-only"], "a dependency value that matches only rows outside the scope"],
  [["dep-hidden-key"], "such a value sent with a key"],
  [["dep-hidden-key-stored"], "a key whose record holds an unseen dependency"],
  [["dep-readonly-missing"], "a readonly dependency with a key and no or a blank sent value"],
  [["values-no-filter"], "dependency values sent to a field without dependencies"],
  [["dep-blank"], "\"dep-blank\""],
  [["dep-invalid"], "\"dep-invalid\""],
  [["dep-ignored", "dep-ignored-hidden"], "\"dep-ignored\""],
  [["dep-scope", "dep-hit", "dep-ignored", "dep-ignored-hidden"], "\"dep-scope\""],
  [["dep-readonly"], "a readonly dependency with a key and another sent value"],
  [["dep-hidden"], "a dependency the actor may not see sent with a value"],
]) mustFail(`options-scope: ${outcome}`, "cases", OS_ALL, osDrop(...ids), outcome);
mustFail("options-scope: dependsOn without a filter", "cases", [`${OS}/input.json`], () => editJson(`${OS}/input.json`, (i) => { delete i.form.fields.find((f) => f.name === "same_status_id").source.filter; }), "dependsOn and source.filter name the same fields");
mustFail("options-scope: a dependency with rules of its own", "cases", [`${OS}/input.json`], () => editJson(`${OS}/input.json`, (i) => { i.form.fields.find((f) => f.name === "internal_code").required = true; }), "without rules of its own");
mustFail("options-scope: a dependency filtering another column", "cases", [`${OS}/input.json`], () => editJson(`${OS}/input.json`, (i) => { i.form.fields.find((f) => f.name === "same_status_id").source.filter.status = "name"; }), "filters its own column");
mustFail("options-scope: a hidden value matching no reachable row", "cases", [`${OS}/request.json`], () => editJson(`${OS}/request.json`, (r) => { r.steps.find((x) => x.id === "dep-hidden").url = "/_xk/form/items.edit/options/same_code_id?values%5Binternal_code%5D=AC-003"; }), "a dependency the actor may not see sent with a value that matches a row it reaches");
mustFail("options-scope: a list dependency value", "cases", [`${OS}/request.json`], () => editJson(`${OS}/request.json`, (r) => { r.steps.find((x) => x.id === "dep-hit").url = "/_xk/form/items.edit/options/same_status_id?values%5Bstatus%5D%5B%5D=draft"; }), "list dependency values");

// D102: live validation is scoped and validates only what the save would write.
const VS = "fixtures/access/validate-scope";
const vsEdit = (actor, fn) => () => editJson(`${VS}/expected.${actor}.protocol.json`, fn);
const vsStep = (p, id) => p.steps.find((s) => s.id === id);
const vsOk = { status: 200, schema: "form.schema.json#/$defs/validateResponse", body: { errors: {} } };
const vsErr = (field, text) => ({ status: 422, schema: "validation-error.schema.json", body: { errors: { [field]: [text] } } });
const vsDrop = (...ids) => () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"]) {
    editJson(`${VS}/${file}`, (r) => { r.steps = r.steps.filter((s) => !ids.includes(s.id)); });
  }
};
const VS_ALL = [`${VS}/request.json`, `${VS}/expected.admin.protocol.json`, `${VS}/expected.manager.protocol.json`, `${VS}/expected.readonly.protocol.json`];
const vsGate = (name, actor, id, change, expect) =>
  mustFail(`validate-scope: ${name}`, "cases", [`${VS}/expected.${actor}.protocol.json`], vsEdit(actor, (p) => { Object.assign(vsStep(p, id), change); }), expect);
const OUTSIDE = "must answer 404 without a body in the step (record outside the scope";
const SKIPPED = "must answer 200 {errors: {}} (the save would not write this field";
vsGate("manager gets an error for a readonly field", "manager", "status-invalid", vsErr("status", "Status is invalid."), SKIPPED);
vsGate("manager gets an error for a masked field", "manager", "phone", vsErr("phone", "Phone is invalid."), SKIPPED);
vsGate("manager gets an error for an absent field", "manager", "internal-hidden", vsErr("internal_code", "Internal code is invalid."), SKIPPED);
vsGate("manager gets an error for an unknown field", "manager", "unknown-field", vsErr("team_id", "Team is invalid."), SKIPPED);
vsGate("manager validates a record of another team", "manager", "other-team", vsOk, OUTSIDE);
vsGate("readonly gets 404 for a record in scope", "readonly", "name-valid", { status: 404 }, "must answer 403 without a body in the step (no items.update)");
vsGate("ability before the record", "readonly", "other-team", { status: 403 }, OUTSIDE);
vsGate("readonly validates without key", "readonly", "no-key", vsOk, "must answer 403 without a body");
vsGate("no-key answered 404", "manager", "no-key", { status: 404, schema: undefined, body: undefined }, "must answer 200 {errors: {}} (a valid value)");
vsGate("string key answered 404", "manager", "string-key", { status: 404, schema: undefined, body: undefined }, SKIPPED);
vsGate("object key validated", "admin", "object-key", vsOk, OUTSIDE);
vsGate("malformed key named in a 422", "admin", "bad-key", vsErr("key", "Invalid key."), OUTSIDE);
vsGate("404 with a body", "admin", "unknown-key", { schema: "common.schema.json#/$defs/errorBody", body: { message: "Item 999 not found." } }, "with this body");
vsGate("403 with a schema", "readonly", "name-valid", { schema: "common.schema.json#/$defs/errorBody" }, "with this body");
vsGate("error on a valid value", "admin", "name-valid", vsErr("name", "Taken."), "must answer 200 {errors: {}} (a valid value)");
vsGate("invalid value accepted", "admin", "status-invalid", vsOk, "(the catalog's message)");
vsGate("message other than the catalog's", "admin", "name-empty", vsErr("name", "The name field is required."), "(the catalog's message)");
vsGate("empty message list", "admin", "name-empty", { body: { errors: { name: [] } } }, "(the catalog's message)");
vsGate("error under another field", "admin", "name-empty", { body: { errors: { name: ["Name is required."], internal_code: ["AC-001 is taken."] } } }, "(the catalog's message)");
vsGate("top-level message", "admin", "name-empty", { body: { message: "Invalid.", errors: { name: ["Name is required."] } } }, "(the catalog's message)");
vsGate("ignore on a validate step", "manager", "name-empty", { ignore: ["/errors"] }, "a validate step compares the whole answer, no ignore");
mustFail("validate-scope: non-canonical string key read as the integer", "cases", [`${VS}/request.json`],
  () => editJson(`${VS}/request.json`, (r) => { r.steps.find((s) => s.id === "string-key").body.key = "01"; }), "validate of \"status\" must answer 404 without a body");
mustFail("validate-scope: body without values", "cases", [`${VS}/request.json`],
  () => editJson(`${VS}/request.json`, (r) => { delete r.steps[0].body.values; }), "a validate step sends {field, values[, key]}");
mustFail("validate-scope: trailing slash skips the oracle", "cases", [`${VS}/request.json`],
  () => editJson(`${VS}/request.json`, (r) => { r.steps[0].url += "/"; }), "is not the validate URL");
mustFail("validate-scope: whitespace-only name", "cases", [`${VS}/request.json`],
  () => editJson(`${VS}/request.json`, (r) => { r.steps.find((s) => s.id === "name-empty").body.values.name = "   "; }), "the validate oracle cannot judge");
mustFail("validate-scope: no out-of-scope record", "cases", VS_ALL, vsDrop("other-team"), "no 404-out-of-scope step for manager");
mustFail("validate-scope: no unknown key", "cases", VS_ALL, vsDrop("unknown-key"), "no 404-unknown step");
mustFail("validate-scope: no malformed key", "cases", VS_ALL, vsDrop("bad-key", "object-key"), "no 404-malformed step");
mustFail("validate-scope: no keyed 403", "cases", VS_ALL,
  vsDrop("status-invalid", "phone", "internal-hidden", "internal-right-guess", "name-empty", "name-valid", "string-key", "unknown-field"), "no 403-with-key step for readonly");
mustFail("validate-scope: no masked field", "cases", VS_ALL, vsDrop("phone"), "no skipped-masked step for manager");
mustFail("validate-scope: no absent field", "cases", VS_ALL, vsDrop("internal-hidden", "internal-right-guess"), "no skipped-absent step for manager");
mustFail("validate-scope: no 403 without key", "cases", VS_ALL, vsDrop("no-key"), "no 403-no-key step for readonly");
mustFail("validate-scope: no unknown field", "cases", VS_ALL, vsDrop("unknown-field"), "no skipped-unknown step");
mustFail("validate-scope: no readonly field", "cases", VS_ALL, vsDrop("status-invalid", "string-key"), "no skipped-readonly step for manager");
mustFail("validate-scope: no valid value", "cases", VS_ALL, vsDrop("name-valid", "no-key"), "no valid step for manager");
mustFail("validate-scope: no invalid value", "cases", VS_ALL, vsDrop("name-empty"), "no invalid step for manager");
mustFail("validate-scope: only the admin", "cases", [`${VS}/case.json`, `${VS}/expected.manager.protocol.json`, `${VS}/expected.readonly.protocol.json`], () => {
  editJson(`${VS}/case.json`, (c) => { c.actors = ["admin"]; c.leaks = []; });
  rmSync(at(`${VS}/expected.manager.protocol.json`));
  rmSync(at(`${VS}/expected.readonly.protocol.json`));
}, "no 404-out-of-scope step for any actor");
mustFail("validate-scope: scope removed", "cases", [`${VS}/input.json`], () => editJson(`${VS}/input.json`, (i) => { delete i.scope; }), "the validate case declares a form, a resource and a scope");
mustFail("validate-scope: sensitive without unmask is masked for every actor", "cases", [`${VS}/input.json`],
  () => editJson(`${VS}/input.json`, (i) => { delete i.form.fields.find((f) => f.name === "phone").sensitive.unmask; }), "validate of \"phone\" must answer 200 {errors: {}} (the save would not write this field");
mustFail("validate-scope: throttled form", "cases", [`${VS}/input.json`],
  () => editJson(`${VS}/input.json`, (i) => { i.form.throttle = { maxAttempts: 5, decaySeconds: 60 }; }), "does not model a throttled form");
mustFail("validate-scope: extra body key", "cases", [`${VS}/request.json`],
  () => editJson(`${VS}/request.json`, (r) => { r.steps[0].body.model = { key: 3 }; }), "a validate step sends {field, values[, key]}");
mustFail("validate-scope directory deleted", "cases", [VS], () => {
  rmSync(at(VS), { recursive: true });
}, "required access case is missing");

// D103: resolve never re-evaluates from values the actor cannot write.
const RS = "fixtures/access/resolve-scope";
const RS_ALL = [`${RS}/request.json`, `${RS}/expected.admin.protocol.json`, `${RS}/expected.manager.protocol.json`, `${RS}/expected.readonly.protocol.json`];
const rsStep = (p, id) => p.steps.find((s) => s.id === id);
const rsGate = (name, actor, id, change, expect) =>
  mustFail(`resolve-scope: ${name}`, "cases", [`${RS}/expected.${actor}.protocol.json`], () => editJson(`${RS}/expected.${actor}.protocol.json`, (p) => { Object.assign(rsStep(p, id), change); }), expect);
const rsDrop = (...ids) => () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"]) {
    editJson(`${RS}/${file}`, (r) => { r.steps = r.steps.filter((s) => !ids.includes(s.id)); });
  }
};
const RS_OK = { status: 200, schema: "form.schema.json#/$defs/resolveResponse", body: { fields: [], values: {} } };
const DISC = { dependsOn: ["status"], label: "Discount note", name: "discount_note", required: true, type: "textarea" };
const REV = { dependsOn: ["internal_code"], label: "Review note", name: "review_note", type: "text" };
const NOTHING = "must answer 200 {fields: [], values: {}} (no rule is re-evaluated";
const RS_OUTSIDE = "must answer 404 without a body in the step (record outside the scope";
rsGate("manager's wrong guess hides the review note", "manager", "internal-wrong-guess", { body: { fields: [{ ...REV, visible: false }], values: { review_note: null } } }, NOTHING);
rsGate("manager's right guess shows the review note", "manager", "internal-right-guess", { body: { fields: [REV], values: { review_note: null } } }, NOTHING);
rsGate("manager's readonly status shows the discount note", "manager", "status-published", { body: { fields: [DISC], values: { discount_note: null } } }, NOTHING);
rsGate("manager's readonly status hides the discount note", "manager", "status-draft", { body: { fields: [{ ...DISC, visible: false }], values: { discount_note: null } } }, NOTHING);
rsGate("manager's masked phone patches a value", "manager", "phone", { body: { fields: [], values: { name: "x" } } }, NOTHING);
rsGate("unknown field answers fields", "admin", "unknown-field", { body: { fields: [REV], values: {} } }, NOTHING);
rsGate("smuggled values re-evaluate the review note", "manager", "smuggle", { body: { fields: [{ ...REV, visible: false }], values: { review_note: null } } }, "lists review_note for manager");
rsGate("smuggled values re-evaluate the discount note", "manager", "smuggle", { body: { fields: [DISC], values: { discount_note: null } } }, "lists discount_note for manager");
rsGate("manager resolves another team's record", "manager", "other-team", RS_OK, RS_OUTSIDE);
rsGate("ability before the record", "readonly", "other-team", { status: 403 }, RS_OUTSIDE);
rsGate("readonly resolves in scope", "readonly", "phone", RS_OK, "must answer 403 without a body in the step (no items.update)");
rsGate("readonly resolves without key", "readonly", "no-key", RS_OK, "must answer 403 without a body");
rsGate("malformed key resolved", "admin", "bad-key", RS_OK, RS_OUTSIDE);
rsGate("unknown key resolved", "admin", "unknown-key", RS_OK, RS_OUTSIDE);
rsGate("gated dependent missing", "admin", "internal-wrong-guess", { body: { fields: [], values: {} } }, "review_note is hidden for admin after this change");
rsGate("right guess leaves the review note out", "admin", "internal-right-guess", { body: { fields: [], values: {} } }, "review_note is visible for admin after this change");
rsGate("gated dependent patched to a value", "admin", "status-published", { body: { fields: [DISC], values: { discount_note: "Spring sale" } } }, "a displayIf dependent is patched only to null");
rsGate("gated dependent patched to an empty string", "admin", "status-draft", { body: { fields: [{ ...DISC, visible: false }], values: { discount_note: "" } } }, "a displayIf dependent is patched only to null");
rsGate("hidden dependent sent as visible", "admin", "status-draft", { body: { fields: [DISC], values: { discount_note: null } } }, "discount_note is hidden for admin after this change");
rsGate("visible dependent sent as hidden", "admin", "status-published", { body: { fields: [{ ...DISC, visible: false }], values: { discount_note: null } } }, "discount_note is visible for admin after this change");
rsGate("a field that does not depend is listed", "admin", "status-published", { body: { fields: [DISC, { label: "Internal code", name: "internal_code", type: "text" }], values: { discount_note: null } } }, "lists internal_code for admin");
rsGate("a field that does not depend is patched", "admin", "no-key", { body: { fields: [], values: { internal_code: "AC-001" } } }, "patches internal_code for admin");
rsGate("ignore on a resolve step", "manager", "phone", { ignore: ["/fields"] }, "a resolve step compares the whole answer, no ignore");
mustFail("resolve-scope: body without changed", "cases", [`${RS}/request.json`],
  () => editJson(`${RS}/request.json`, (r) => { delete r.steps[0].body.changed; }), "a resolve step sends {changed, values[, key]}");
mustFail("resolve-scope: changed value not sent", "cases", [`${RS}/request.json`],
  () => editJson(`${RS}/request.json`, (r) => { delete r.steps[0].body.values.status; }), "with the changed field among the values");
for (const [ids, outcome] of [
  [["other-team"], "no 404-out-of-scope step for manager"],
  [["unknown-key"], "no 404-unknown step"],
  [["bad-key"], "no 404-malformed step"],
  [["no-key"], "no 403-no-key step for readonly"],
  [["unknown-field"], "no nothing-unknown step"],
  [["phone"], "no nothing-masked step for manager"],
  [["status-published"], "no nothing-readonly-match step for manager"],
  [["status-draft"], "no nothing-readonly-miss step for manager"],
  [["internal-right-guess"], "no nothing-absent-match step for manager"],
  [["internal-wrong-guess"], "no nothing-absent-miss step for manager"],
  [["smuggle"], "no writable-smuggle step for manager"],
  [["status-published", "other-team", "internal-right-guess"], "no gated-shown step for admin"],
  [["status-draft", "internal-wrong-guess"], "no gated-hidden step for admin"],
  [["status-published", "status-draft", "internal-wrong-guess", "internal-right-guess", "phone", "unknown-field", "smuggle"], "no 403-with-key step for readonly"],
]) mustFail(`resolve-scope: ${outcome}`, "cases", RS_ALL, rsDrop(...ids), outcome);
mustFail("resolve-scope: only the admin", "cases", [`${RS}/case.json`, `${RS}/expected.manager.protocol.json`, `${RS}/expected.readonly.protocol.json`], () => {
  editJson(`${RS}/case.json`, (c) => { c.actors = ["admin"]; c.leaks = []; });
  rmSync(at(`${RS}/expected.manager.protocol.json`));
  rmSync(at(`${RS}/expected.readonly.protocol.json`));
}, "no 404-out-of-scope step for any actor");
mustFail("resolve-scope: resource removed", "cases", [`${RS}/input.json`], () => editJson(`${RS}/input.json`, (i) => { delete i.resource; }), "the resolve case declares a form, a resource and a scope");
mustFail("resolve-scope: scope removed", "cases", [`${RS}/input.json`], () => editJson(`${RS}/input.json`, (i) => { delete i.scope; }), "the resolve case declares a form, a resource and a scope");
mustFail("resolve-scope: smuggled names that are no fields", "cases", [`${RS}/request.json`],
  () => editJson(`${RS}/request.json`, (r) => { r.steps.find((x) => x.id === "smuggle").body.values = { name: "Alpha Prime", nonsense: 1 }; }), "no writable-smuggle step for manager");
mustFail("resolve-scope: leaks removed", "cases", [`${RS}/case.json`], () => editJson(`${RS}/case.json`, (c) => { delete c.leaks; }), "the case declares the name of the absent field internal_code as a leak for manager");
mustFail("validate-scope: absent field name not a leak", "cases", [`${VS}/case.json`], () => editJson(`${VS}/case.json`, (c) => { c.leaks[0].values = c.leaks[0].values.filter((v) => v !== "internal_code"); }), "the case declares the name of the absent field internal_code as a leak for manager");
mustFail("resolve-scope: fragment on a resolve step", "cases", [`${RS}/request.json`], () => editJson(`${RS}/request.json`, (r) => { r.steps[0].url += "#x"; }), "a resolve step carries no query or fragment");
mustFail("resolve-scope: dependent with an unseen input moves", "cases", [`${RS}/input.json`, `${RS}/expected.manager.protocol.json`], () => {
  editJson(`${RS}/input.json`, (i) => { i.form.fields.find((f) => f.name === "discount_note").dependsOn = ["status", "name", "internal_code"]; });
  editJson(`${RS}/expected.manager.protocol.json`, (p) => { rsStep(p, "smuggle").body = { fields: [{ ...DISC, dependsOn: ["status", "name"] }], values: { discount_note: null } }; });
}, "lists discount_note for manager");
mustFail("hidden-not-saved: resolve without a resource is still judged", "cases", ["fixtures/access/hidden-not-saved/input.json", "fixtures/access/hidden-not-saved/expected.manager.protocol.json"], () => {
  editJson("fixtures/access/hidden-not-saved/input.json", (i) => { delete i.resource; });
  editJson("fixtures/access/hidden-not-saved/expected.manager.protocol.json", (p) => { p.steps.find((x) => x.id === "resolve").body = { fields: [], values: {} }; });
}, "discount_note is visible for manager after this change");
mustFail("validate-scope: resource removed", "cases", [`${VS}/input.json`], () => editJson(`${VS}/input.json`, (i) => { delete i.resource; }), "the validate case declares a form, a resource and a scope");
mustFail("resolve-scope directory deleted", "cases", [RS], () => {
  rmSync(at(RS), { recursive: true });
}, "required access case is missing");

// D104: notifications and menu badges come only from the actor's own rows and scope.
const NS = "fixtures/access/notifications-scope";
const NS_ALL = [`${NS}/request.json`, `${NS}/expected.admin.protocol.json`, `${NS}/expected.manager.protocol.json`];
const nsStep = (p, id) => p.steps.find((x) => x.id === id);
const nsGate = (name, actor, id, change, expect) =>
  mustFail(`notifications-scope: ${name}`, "cases", [`${NS}/expected.${actor}.protocol.json`], () => editJson(`${NS}/expected.${actor}.protocol.json`, (p) => { const step = nsStep(p, id); if (typeof change === "function") change(step); else Object.assign(step, change); }), expect);
const nsDrop = (...ids) => () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json"]) {
    editJson(`${NS}/${file}`, (r) => { r.steps = r.steps.filter((x) => !ids.includes(x.id)); });
  }
};
const NS_LIST = "GET /_xk/notifications must answer 200";
nsGate("manager lists the admin's notification", "manager", "list", (st) => { st.body.items.push({ createdAt: "2026-12-04T10:00:00Z", id: "n1", read: false, title: "Export ready", url: "/exports/7" }); }, NS_LIST);
nsGate("manager's unread count includes another actor's rows", "manager", "list", (st) => { st.body.unreadCount += 1; }, NS_LIST);
nsGate("oldest first", "manager", "list", (st) => { st.body.items.reverse(); }, NS_LIST);
nsGate("manager gets a badge it may not see", "manager", "list", (st) => { st.body.menuBadges["internal-review"] = { text: "1" }; }, NS_LIST);
nsGate("badge counted outside the scope", "manager", "list", (st) => { st.body.menuBadges["items-draft"] = { text: "3" }; }, NS_LIST);
nsGate("zero badge sent as text", "manager", "list", (st) => { st.body.menuBadges["items-archived"] = { text: "0" }; }, NS_LIST);
mustFail("notifications-scope: read-all marks another actor's rows", "cases", [`${NS}/expected.manager.protocol.json`],
  () => editJson(`${NS}/expected.manager.protocol.json`, (p) => { p.effects.db.notifications.find((r) => r.id === "n1").read_at = "2026-12-04T12:00:00Z"; }), "effects.db.notifications must list every row with exactly id and read_at");
mustFail("notifications-scope: a 404 read still marks the row", "cases", [`${NS}/expected.admin.protocol.json`],
  () => editJson(`${NS}/expected.admin.protocol.json`, (p) => { p.effects.db.notifications.find((r) => r.id === "n5").read_at = "2026-12-04T12:00:00Z"; }), "effects.db.notifications must list every row with exactly id and read_at");
mustFail("notifications-scope: effects missing", "cases", [`${NS}/expected.admin.protocol.json`],
  () => editJson(`${NS}/expected.admin.protocol.json`, (p) => { delete p.effects; }), "effects.db.notifications must list every row with exactly id and read_at");
nsGate("manager marks the admin's notification", "manager", "read-n1", { status: 204 }, "must answer 404 without a body (not the actor's notification)");
nsGate("admin marks a notification of a third actor", "admin", "read-n5", { status: 204 }, "must answer 404 without a body (not the actor's notification)");
nsGate("unknown id marked", "admin", "read-unknown", { status: 204 }, "must answer 404 without a body");
nsGate("own notification refused", "admin", "read-n1", { status: 404 }, "must answer 204 without a body (the actor's own notification)");
nsGate("404 with a body", "manager", "read-n1", { schema: "common.schema.json#/$defs/errorBody", body: { message: "Notification n1 belongs to admin@example.com." } }, "with this body");
nsGate("ignore on a notifications step", "manager", "list", { ignore: ["/items"] }, "a notifications step compares the whole answer, no ignore");
mustFail("notifications-scope: another actor's title not a declared leak", "cases", [`${NS}/case.json`],
  () => editJson(`${NS}/case.json`, (c) => { c.leaks[1].values = c.leaks[1].values.filter((v) => v !== "Export ready"); }), "Export ready (notification n1 of another actor) is not a declared leak for manager");
mustFail("notifications-scope: hidden menu entry not a declared leak", "cases", [`${NS}/case.json`],
  () => editJson(`${NS}/case.json`, (c) => { c.leaks.pop(); }), "menu entry internal-review, which manager may not see, is not a declared leak");
mustFail("notifications-scope: query on a list step", "cases", [`${NS}/request.json`],
  () => editJson(`${NS}/request.json`, (r) => { r.steps.find((s) => s.id === "list").url += "?page=1&x=1"; }), "only a list step one page parameter");
mustFail("notifications-scope: unknown notifications call", "cases", NS_ALL, () => {
  editJson(`${NS}/request.json`, (r) => { r.steps.push({ id: "delete", method: "DELETE", url: "/_xk/notifications/n1" }); });
  for (const a of ["admin", "manager"]) editJson(`${NS}/expected.${a}.protocol.json`, (p) => { p.steps.push({ id: "delete", status: 204 }); });
}, "DELETE /_xk/notifications/n1 is no notifications call the oracle knows");
mustFail("notifications-scope: no unknown id", "cases", NS_ALL, nsDrop("read-unknown"), "no read-unknown step for admin");
mustFail("notifications-scope: no read-all", "cases", NS_ALL, nsDrop("read-all"), "no read-all step for admin");
mustFail("notifications-scope: no list after the last read", "cases", NS_ALL, nsDrop("list-after-read-all", "list-page-2-after-read-all"), "lists again after its last read call");
mustFail("notifications-scope: badges removed", "cases", [`${NS}/input.json`], () => editJson(`${NS}/input.json`, (i) => { delete i.notifications.badges; }), "has subject notifications and declares notifications with badges and a scope");
mustFail("notifications-scope: every badge visible to every actor", "cases", [`${NS}/input.json`, `${NS}/case.json`, `${NS}/expected.admin.protocol.json`], () => {
  editJson(`${NS}/input.json`, (i) => { i.notifications.badges.pop(); });
  editJson(`${NS}/case.json`, (c) => { c.leaks.pop(); });
  editJson(`${NS}/expected.admin.protocol.json`, (p) => { for (const st of p.steps) if (st.body?.menuBadges) delete st.body.menuBadges["internal-review"]; });
}, "has no badge hidden from an actor for whom it would count above 0");
mustFail("notifications-scope: leaks limited to a body-less step", "cases", [`${NS}/case.json`],
  () => editJson(`${NS}/case.json`, (c) => { for (const l of c.leaks) l.steps = ["read-all"]; }), "is not a declared leak for admin");
mustFail("notifications-scope: another actor's url not a declared leak", "cases", [`${NS}/case.json`],
  () => editJson(`${NS}/case.json`, (c) => { c.leaks[1].values = c.leaks[1].values.filter((v) => v !== "/exports/7"); }), "/exports/7 (notification n1 of another actor) is not a declared leak for manager");
mustFail("notifications-scope: the manager bypasses the scope", "cases", [`${NS}/actor.json`],
  () => editJson(`${NS}/actor.json`, (a) => { a.manager.abilities.push("items.view_any"); }), "has no actor inside the scope whose badge count is above 0 and below the unscoped count");
mustFail("notifications-scope: no actor sees any badge", "cases", [`${NS}/input.json`],
  () => editJson(`${NS}/input.json`, (i) => { for (const b of i.notifications.badges) b.see = "nobody.view"; }), "has no badge that counts 0 for an actor who sees it");
mustFail("notifications-scope: subject table", "cases", [`${NS}/case.json`], () => editJson(`${NS}/case.json`, (c) => { c.subject = "table"; }), "input.json notifications belongs to subject \"notifications\"");
mustFail("notifications-scope: no list", "cases", NS_ALL, nsDrop("list", "list-after-read", "list-after-read-all"), "no list step for admin");
mustFail("notifications-scope: no own unread row marked", "cases", NS_ALL, nsDrop("read-n1", "read-n3"), "no read-own step for admin");
mustFail("notifications-scope: no other actor's row", "cases", NS_ALL, nsDrop("read-n3", "read-n5"), "no read-other step for admin");
mustFail("notifications-scope: last list replaced by a refused one", "cases", NS_ALL, () => {
  nsDrop("list-after-read-all", "list-page-2-after-read-all")();
  editJson(`${NS}/request.json`, (r) => { r.steps.push({ headers: { Accept: "application/json" }, id: "late-list", method: "GET", url: "/_xk/notifications" }); });
  for (const a of ["admin", "manager"]) editJson(`${NS}/expected.${a}.protocol.json`, (p) => { p.steps.push({ id: "late-list", status: 400 }); });
}, "lists again after its last read call");
mustFail("notifications-scope: admin removed", "cases", [`${NS}/case.json`, `${NS}/expected.admin.protocol.json`], () => {
  editJson(`${NS}/case.json`, (c) => { c.actors = ["manager"]; c.leaks = c.leaks.filter((l) => !l.actors.includes("admin")); });
  rmSync(at(`${NS}/expected.admin.protocol.json`));
}, "has two or more actors, one of them bypassing the scope");
mustFail("notifications-scope: a step outside the inbox", "cases", NS_ALL, () => {
  editJson(`${NS}/request.json`, (r) => { r.steps.unshift({ id: "archive", method: "POST", url: "/_xk/items/commands/archive" }); });
  for (const a of ["admin", "manager"]) editJson(`${NS}/expected.${a}.protocol.json`, (p) => { p.steps.unshift({ id: "archive", status: 204 }); });
}, "a notifications case has only notifications steps");
mustFail("notifications-scope: effects with another column", "cases", [`${NS}/expected.manager.protocol.json`],
  () => editJson(`${NS}/expected.manager.protocol.json`, (p) => { p.effects.db.notifications[0].user_id = 2; }), "must list every row with exactly id and read_at");
mustFail("notifications-scope: effects of another table", "cases", [`${NS}/expected.manager.protocol.json`],
  () => editJson(`${NS}/expected.manager.protocol.json`, (p) => { p.effects.db.items = [{ id: 1, status: "archived" }]; }), "a notifications case replays only notifications");
mustFail("notifications-scope: own row left unread", "cases", [`${NS}/expected.manager.protocol.json`],
  () => editJson(`${NS}/expected.manager.protocol.json`, (p) => { p.effects.db.notifications.find((r) => r.id === "n3").read_at = null; }), "must list every row with exactly id and read_at");
mustFail("notifications-scope: an already read row restamped", "cases", [`${NS}/expected.admin.protocol.json`],
  () => editJson(`${NS}/expected.admin.protocol.json`, (p) => { p.effects.db.notifications.find((r) => r.id === "n2").read_at = "2026-12-04T12:00:00Z"; }), "must list every row with exactly id and read_at");
nsGate("no no-store on a list", "manager", "list", (st) => { delete st.headers; }, "expects Cache-Control: no-store");
mustFail("notifications-scope: body on a read call", "cases", [`${NS}/request.json`],
  () => editJson(`${NS}/request.json`, (r) => { r.steps.find((x) => x.id === "read-n1").body = { ids: ["n3"] }; }), "a notifications step sends no body");
mustFail("notifications-scope: another actor's message not a declared leak", "cases", [`${NS}/case.json`],
  () => editJson(`${NS}/case.json`, (c) => { c.leaks[0].values = c.leaks[0].values.filter((v) => v !== "Alpha Widget was assigned to you."); }), "Alpha Widget was assigned to you. (notification n3 of another actor) is not a declared leak for admin");
mustFail("notifications-scope directory deleted", "cases", [NS], () => {
  rmSync(at(NS), { recursive: true });
}, "required access case is missing");

// D105: palette search finds only rows in scope, in visible modules, by unmasked values.
const PS = "fixtures/access/palette-scope";
const PS_ALL = [`${PS}/request.json`, `${PS}/expected.admin.protocol.json`, `${PS}/expected.manager.protocol.json`, `${PS}/expected.readonly.protocol.json`];
const psStep = (p, id) => p.steps.find((x) => x.id === id);
const psGate = (name, actor, id, change, expect) =>
  mustFail(`palette-scope: ${name}`, "cases", [`${PS}/expected.${actor}.protocol.json`], () => editJson(`${PS}/expected.${actor}.protocol.json`, (p) => { const st = psStep(p, id); if (typeof change === "function") change(st); else Object.assign(st, change); }), expect);
const psDrop = (...ids) => () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"]) {
    // The D161 lifetime steps repeat bolt pages, so they go with every drop.
    editJson(`${PS}/${file}`, (r) => { r.steps = r.steps.filter((x) => !ids.includes(x.id) && !["bolt-late", "bolt-expired", "bolt-again", "bolt-again-next", "bolt-again-late", "bolt-again-expired"].includes(x.id)); });
  }
};
const PS_ITEM = (k, title, status) => ({ action: { url: `/items/${k}` }, id: String(k), subtitle: status, title });
const PS_ANSWER = "must answer 200";
psGate("manager finds another team's row", "manager", "gamma", (st) => { st.body.modules = [{ id: "items", items: [PS_ITEM(3, "Gamma Tool", "draft")], title: "Items" }]; }, PS_ANSWER);
psGate("manager finds a row by its masked phone", "manager", "phone", (st) => { st.body.modules = [{ id: "items", items: [PS_ITEM(1, "Alpha Widget", "draft")], title: "Items" }]; }, PS_ANSWER);
psGate("manager gets the internal module", "manager", "internal", (st) => { st.body.modules = [{ id: "internal-codes", items: [{ action: { url: "/items/1/internal" }, id: "1", title: "Alpha Widget" }], title: "Internal codes" }]; }, PS_ANSWER);
psGate("admin misses a row outside its team", "admin", "gamma", (st) => { st.body.modules = []; }, PS_ANSWER);
psGate("empty module sent", "manager", "nothing", (st) => { st.body.modules = [{ id: "items", items: [], title: "Items" }]; }, PS_ANSWER);
psGate("short term searched", "admin", "short", (st) => { st.body.modules = [{ id: "items", items: [PS_ITEM(1, "Alpha Widget", "draft")], title: "Items" }]; }, PS_ANSWER);
psGate("forged cursor answers results", "admin", "forged-cursor", (st) => { st.body.modules = [{ id: "items", items: [PS_ITEM(1, "Alpha Widget", "draft")], title: "Items" }]; }, PS_ANSWER);
psGate("forged cursor refused with 422", "admin", "forged-cursor", { status: 422, schema: "validation-error.schema.json", body: { errors: { cursor: ["Invalid cursor."] } }, headers: undefined }, PS_ANSWER);
psGate("readonly searches", "readonly", "alpha", { status: 200, schema: "shared-props.schema.json#/$defs/paletteResponse", body: { modules: [] }, headers: { "Cache-Control": "no-store" } }, "must answer 403 without a body (no palette.use)");
psGate("no no-store", "manager", "alpha", (st) => { delete st.headers; }, "expects Cache-Control: no-store");
psGate("ignore on a palette step", "manager", "alpha", { ignore: ["/modules"] }, "a palette step compares the whole answer and ignores only the opaque cursors");
mustFail("palette-scope: out-of-scope title not a declared leak", "cases", [`${PS}/case.json`],
  () => editJson(`${PS}/case.json`, (c) => { c.leaks[0].values = c.leaks[0].values.filter((v) => v !== "Gamma Tool"); }), "Gamma Tool matches the term but is not reachable for manager");
mustFail("palette-scope: hidden module not a declared leak", "cases", [`${PS}/case.json`],
  () => editJson(`${PS}/case.json`, (c) => { c.leaks[0].values = c.leaks[0].values.filter((v) => v !== "internal-codes"); }), "palette module internal-codes: internal-codes, which manager may not see, is a declared leak");
mustFail("palette-scope: hidden module title not a declared leak", "cases", [`${PS}/case.json`],
  () => editJson(`${PS}/case.json`, (c) => { c.leaks[0].values = c.leaks[0].values.filter((v) => v !== "Internal codes"); }), "palette module internal-codes: Internal codes, which manager may not see, is a declared leak");
psGate("padded term not trimmed", "manager", "padded", (st) => { st.body.modules = []; }, PS_ANSWER);
psGate("tab and newline not trimmed", "admin", "tab", (st) => { st.body.modules = []; }, PS_ANSWER);
psGate("ASCII-only trim", "manager", "unicode-padded", (st) => { st.body.modules = []; }, PS_ANSWER);
psGate("term short only after trimming searched", "manager", "trim-short", (st) => { st.body.modules = [{ id: "items", items: [PS_ITEM(1, "Alpha Widget", "draft")], title: "Items" }]; }, PS_ANSWER);
psGate("prefix-only match", "manager", "infix", (st) => { st.body.modules = []; }, PS_ANSWER);
psGate("underscore as a LIKE wildcard", "admin", "underscore", (st) => { st.body.modules = [{ id: "items", items: [PS_ITEM(1, "Alpha Widget", "draft")], title: "Items" }]; }, PS_ANSWER);
psGate("all-or-nothing scope filter", "manager", "partial", (st) => { st.body.modules = []; }, PS_ANSWER);
psGate("Cache-Control twice in two spellings", "manager", "alpha", (st) => { st.headers = { "cache-control": "no-store", "Cache-Control": "public" }; }, "expects Cache-Control: no-store");
mustFail("palette-scope: percent-encoded parameter name", "cases", [`${PS}/request.json`], () => editJson(`${PS}/request.json`, (r) => { r.steps.find((x) => x.id === "nothing").url = "/_xk/palette?q=zzz&%71=alpha"; }), "does not percent-encode parameter names");
mustFail("palette-scope: hidden column as subtitle", "cases", [`${PS}/input.json`], () => editJson(`${PS}/input.json`, (i) => { i.palette.modules[0].subtitleColumn = "internal_code"; }), "internal_code is searched in a module some actor of this one may not see");
mustFail("palette-scope: a step outside the palette", "cases", PS_ALL, () => {
  editJson(`${PS}/request.json`, (r) => { r.steps.push({ id: "visit", method: "GET", url: "/items" }); });
  for (const a of ["admin", "manager", "readonly"]) editJson(`${PS}/expected.${a}.protocol.json`, (p) => { p.steps.push({ id: "visit", status: 200 }); });
}, "a palette case has only GET /_xk/palette steps");
for (const [ids, outcome] of [
  [["gamma", "partial", "bolt", "pin", "seven"], "no outside-scope-match step for any actor"],
  [["phone", "pin"], "no masked-match step for any actor"],
  [["internal", "bolt"], "no hidden-module-match step for any actor"],
  [["nothing", "wildcard", "underscore", "gamma", "phone", "internal"], "no miss step for admin"],
  [["short", "blank", "trim-short"], "no short step for admin"],
  [["padded"], "no trimmed-hit step for manager"],
  [["tab"], "no trimmed-control-hit step for manager"],
  [["unicode-padded"], "no trimmed-unicode-hit step for manager"],
  [["trim-short"], "no trimmed-short step for admin"],
  [["infix", "partial", "pin", "seven"], "no infix-hit step for manager"],
  [["wildcard"], "no wildcard-percent step for admin"],
  [["underscore"], "no wildcard-underscore step for manager"],
  [["partial", "bolt", "pin", "seven"], "no partial-hit step for any actor"],
  [["forged-cursor"], "no paging-forged step for manager"],
  [["module-only"], "no paging-module-only step for admin"],
  [["cursor-only"], "no paging-cursor-only step for manager"],
  [["unknown-module"], "no paging-unknown step for admin"],
  [["hidden-module-cursor"], "no paging-hidden-module step for any actor"],
  [["long"], "no long step for manager"],
  [["control"], "no control step for manager"],
  [["no-term"], "no no-term step for manager"],
  [["alpha", "gamma", "phone", "internal", "padded", "tab", "unicode-padded", "infix", "partial", "bolt", "pin", "seven"], "no hit step for admin"],
]) mustFail(`palette-scope: ${outcome}`, "cases", PS_ALL, psDrop(...ids), outcome);
mustFail("palette-scope: subject table", "cases", [`${PS}/case.json`], () => editJson(`${PS}/case.json`, (c) => { c.subject = "table"; }), "input.json palette belongs to subject \"palette\"");
mustFail("palette-scope: the bypass moved to an actor who may not search", "cases", [`${PS}/actor.json`], () => editJson(`${PS}/actor.json`, (a) => { a.admin.abilities = a.admin.abilities.filter((x) => x !== "items.view_any"); a.readonly.abilities.push("items.view_any"); }), "no bypass-hit step for any actor");
mustFail("palette-scope: nobody may unmask", "cases", [`${PS}/actor.json`], () => editJson(`${PS}/actor.json`, (a) => { a.admin.abilities = a.admin.abilities.filter((x) => x !== "items.phone.unmask"); }), "no unmasked-hit step for any actor");
mustFail("palette-scope: every searching actor sees every module", "cases", [`${PS}/actor.json`], () => editJson(`${PS}/actor.json`, (a) => { a.manager.abilities.push("items.internal.view"); }), "no gated-module-hit step for any actor");
mustFail("palette-scope: every actor may search", "cases", [`${PS}/actor.json`], () => editJson(`${PS}/actor.json`, (a) => { a.readonly.abilities.push("palette.use"); }), "no 403 step for any actor");
mustFail("palette-scope: raw plus in a term", "cases", [`${PS}/request.json`], () => editJson(`${PS}/request.json`, (r) => { r.steps.find((x) => x.id === "alpha").url = "/_xk/palette?q=alpha+widget"; }), "no raw +");
mustFail("palette-scope: repeated term", "cases", [`${PS}/request.json`], () => editJson(`${PS}/request.json`, (r) => { r.steps.find((x) => x.id === "alpha").url = "/_xk/palette?q=zzz&q=alpha"; }), "repeats no parameter");
mustFail("palette-scope: X-Inertia on a palette step", "cases", [`${PS}/request.json`], () => editJson(`${PS}/request.json`, (r) => { r.steps[0].headers["X-Inertia"] = "true"; }), "no X-Inertia");
mustFail("palette-scope: masked column as subtitle", "cases", [`${PS}/input.json`], () => editJson(`${PS}/input.json`, (i) => { i.palette.modules[0].subtitleColumn = "phone"; }), "phone is masked for some actors, so it is never a title or subtitle");
mustFail("palette-scope: unknown search column", "cases", [`${PS}/input.json`], () => editJson(`${PS}/input.json`, (i) => { i.palette.modules[0].search[0].column = "nmae"; }), "nmae is no column of items");
mustFail("palette-scope: duplicate module ids", "cases", [`${PS}/input.json`], () => editJson(`${PS}/input.json`, (i) => { i.palette.modules[1].id = "items"; }), "palette module ids are unique");
mustFail("palette-scope: non-ASCII term", "cases", [`${PS}/request.json`], () => editJson(`${PS}/request.json`, (r) => { r.steps.find((x) => x.id === "alpha").url = "/_xk/palette?q=%C3%A4lpha"; }), "a palette case term is ASCII");
mustFail("palette-scope directory deleted", "cases", [PS], () => {
  rmSync(at(PS), { recursive: true });
}, "required access case is missing");
// D148: real palette cursors: next page re-scoped, bound to module and q, end of list, ignored cursors.
const PS_BOLT = (k, title) => ({ action: { url: `/items/${k}` }, id: String(k), subtitle: "draft", title });
psGate("cursor page widened past the scope", "manager", "bolt-next", (st) => { st.body.modules[0].items = [PS_BOLT(9, "Bolt Nine"), PS_BOLT(10, "Bolt Ten")]; }, PS_ANSWER);
psGate("cursor page repeats the first page", "admin", "bolt-next", (st) => { st.body.modules[0].items = [PS_BOLT(7, "Bolt Seven"), PS_BOLT(8, "Bolt Eight")]; }, PS_ANSWER);
psGate("cursor for another q answers results", "manager", "bolt-other-q", (st) => { st.body.modules = [{ id: "items", items: [PS_BOLT(11, "Bolt Eleven")], title: "Items" }]; }, PS_ANSWER);
psGate("cursor for another module answers results", "admin", "bolt-other-module", (st) => { st.body.modules = [{ id: "internal-codes", items: [{ action: { url: "/items/9/internal" }, id: "9", title: "Bolt Nine" }], title: "Internal codes" }]; }, PS_ANSWER);
psGate("cursor on a hidden module answers results", "manager", "bolt-other-module", (st) => { st.body.modules = [{ id: "internal-codes", items: [{ action: { url: "/items/9/internal" }, id: "9", title: "Bolt Nine" }], title: "Internal codes" }]; }, PS_ANSWER);
psGate("cursor on the last page", "manager", "bolt-page3", (st) => { st.body.modules[0].cursor = "more"; }, PS_ANSWER);
psGate("first page without its cursor", "manager", "bolt", (st) => { delete st.body.modules[0].cursor; }, "carries an opaque cursor of 1 to 512");
psGate("first page cursor not ignored", "admin", "bolt", (st) => { st.ignore = ["/modules/0/cursor"]; }, "the opaque cursor /modules/1/cursor is ignored");
psGate("first page holds every result", "manager", "bolt", (st) => { st.body.modules[0].items.push(PS_BOLT(11, "Bolt Eleven")); }, PS_ANSWER);
psGate("cursor ignored on a page without more", "admin", "alpha", { ignore: ["/modules/0/cursor"] }, "ignores only the opaque cursors");
psGate("tampered cursor answers the next page", "manager", "bolt-tampered", (st) => { st.body.modules = [{ id: "items", items: [PS_BOLT(11, "Bolt Eleven"), PS_BOLT(12, "Bolt Twelve")], title: "Items" }]; }, PS_ANSWER);
psGate("later cursor accepted with another q", "admin", "bolt-other-q-later", (st) => { st.body.modules = [{ id: "items", items: [PS_BOLT(11, "Bolt Eleven"), PS_BOLT(12, "Bolt Twelve")], title: "Items" }]; }, PS_ANSWER);
psGate("last page with a has-more cursor from unscoped rows", "manager", "bolt-page3", (st) => { st.body.modules[0].cursor = "more"; st.ignore = ["/modules/0/cursor"]; }, "ignores only the opaque cursors");
psGate("page past the first matches a masked phone", "manager", "pin-next", (st) => { st.body.modules[0].items.push({ action: { url: "/items/18" }, id: "18", subtitle: "draft", title: "Nut Eighteen" }); }, PS_ANSWER);
psGate("full scoped first page with a cursor", "manager", "seven", (st) => { st.body.modules[0].cursor = "more"; }, PS_ANSWER);
psGate("cursor outside its charset", "admin", "bolt", (st) => { st.body.modules[0].cursor = "Bolt Ten"; }, "an opaque cursor of 1 to 512");
psGate("capture of no cursor", "admin", "alpha", { capture: { c1: "/modules/0/id" } }, "which is no cursor of this answer");
psGate("cursor page answers nothing", "manager", "bolt-next", (st) => { st.body.modules = []; delete st.ignore; delete st.capture; }, PS_ANSWER);
mustFail("palette-scope: a hidden internal code not a declared leak", "cases", [`${PS}/case.json`], () => editJson(`${PS}/case.json`, (c) => { c.leaks[0].values = c.leaks[0].values.filter((v) => v !== "Bolt Fourteen"); }), "Bolt Fourteen matches the term but is not reachable for manager");
mustFail("palette-scope: other module with another q", "cases", [`${PS}/request.json`], () => editJson(`${PS}/request.json`, (r) => { r.steps.find((x) => x.id === "bolt-other-module").url = "/_xk/palette?q=olt&module=internal-codes&cursor={{c1}}"; }), "a cursor sent for another module keeps its q");
mustFail("palette-scope: blank other q", "cases", [`${PS}/request.json`], () => editJson(`${PS}/request.json`, (r) => { r.steps.find((x) => x.id === "bolt-other-q").url = "/_xk/palette?q=o&module=items&cursor={{c1}}"; }), "only with a usable term");
mustFail("palette-scope: tampered cursor of another q", "cases", [`${PS}/request.json`], () => editJson(`${PS}/request.json`, (r) => { r.steps.find((x) => x.id === "bolt-tampered").url = "/_xk/palette?q=olt&module=items&cursor={{c1}}x"; }), "a tampered cursor keeps its module and q");
mustFail("palette-scope: page size dropped (50)", "cases", [`${PS}/input.json`], () => editJson(`${PS}/input.json`, (i) => { delete i.palette.pageSize; }), PS_ANSWER);
mustFail("palette-scope: restart in a palette case", "cases", [`${PS}/request.json`], () => editJson(`${PS}/request.json`, (r) => { r.steps.find((x) => x.id === "bolt-next").restart = true; }), "so a palette case does not restart");
mustFail("palette-scope: cursor q differs only in case", "cases", [`${PS}/request.json`], () => editJson(`${PS}/request.json`, (r) => { r.steps.find((x) => x.id === "bolt-other-q").url = "/_xk/palette?q=BOLT&module=items&cursor={{c1}}"; }), "q differs from the cursor's only in case or white space");
mustFail("palette-scope: other q without results past the cursor", "cases", [`${PS}/request.json`], () => editJson(`${PS}/request.json`, (r) => { r.steps.find((x) => x.id === "bolt-other-q").url = "/_xk/palette?q=eleven&module=items&cursor={{c1}}"; }), "tests the binding only with a usable term that has results beyond the cursor's position");
for (const [ids, outcome] of [
  [["bolt", "pin"], "no cursor-first step for manager"],
  [["bolt-next", "pin-next"], "no cursor-next step for manager"],
  [["bolt-next"], "no cursor-middle step for manager"],
  [["bolt-other-q-later"], "no cursor-other-q-later step for manager"],
  [["bolt-module-later"], "no cursor-module-later step for admin"],
  [["bolt-tampered"], "no cursor-tampered step for admin"],
  [["bolt-page3", "pin-next"], "no cursor-last-scoped step for any actor"],
  [["pin-next"], "no cursor-masked-skip step for any actor"],
  [["seven", "partial"], "no first-full-scoped step for any actor"],
  [["bolt-last"], "no cursor-last step for admin"],
  [["bolt-other-q", "bolt-other-q-after"], "no cursor-other-q step for admin"],
  [["bolt-other-module"], "no cursor-other-module step for any actor"],
  [["bolt-next", "bolt-page3", "pin-next"], "no cursor-rescoped step for any actor"],
]) mustFail(`palette-scope: ${outcome}`, "cases", PS_ALL, psDrop(...ids), outcome);

// D106: login, forgot and reset answer a known and an unknown account alike.
const AE = "fixtures/access/account-enumeration";
const AE_EXP = `${AE}/expected.member.protocol.json`;
const AE_REQ = `${AE}/request.json`;
const aeGate = (name, id, change, expect) =>
  mustFail(`account-enumeration: ${name}`, "cases", [AE_EXP], () => editJson(AE_EXP, (p) => { const st = p.steps.find((x) => x.id === id); if (typeof change === "function") change(st); else Object.assign(st, change); }), expect);
const aeStep = (name, id, change, expect) =>
  mustFail(`account-enumeration: ${name}`, "cases", [AE_REQ], () => editJson(AE_REQ, (r) => change(r.steps.find((x) => x.id === id), r)), expect);
const aeBoth = (name, ids, change, expect) =>
  mustFail(`account-enumeration: ${name}`, "cases", [AE_REQ], () => editJson(AE_REQ, (r) => { for (const id of ids) change(r.steps.find((x) => x.id === id)); }), expect);
const aeDrop = (...ids) => () => {
  editJson(AE_REQ, (r) => { r.steps = r.steps.filter((x) => !ids.includes(x.id)); });
  editJson(AE_EXP, (p) => { p.steps = p.steps.filter((x) => !ids.includes(x.id)); });
};
const AE_BOTH = [AE_REQ, AE_EXP];
const AE_UNLIKE = "answers unlike";
aeGate("login names the unknown account", "login-unknown", { body: { errors: { email: ["No account uses this email."] } } }, AE_UNLIKE);
aeGate("login known with another message", "login-known", { body: { errors: { password: ["The password is incorrect."] } } }, "a login submit answers");
aeGate("reset-link refused for an unknown email", "forgot-unknown", { status: 422, schema: "validation-error.schema.json", body: { errors: { email: ["We can't find a user with that email address."] } } }, AE_UNLIKE);
aeGate("reset-link message not the catalog's", "forgot-known", (st) => { st.body.message = "Reset link sent."; }, "a forgot submit answers");
mustFail("account-enumeration: both reset-link twins with another message", "cases", [AE_EXP], () => editJson(AE_EXP, (p) => { for (const id of ["forgot-known", "forgot-unknown"]) p.steps.find((x) => x.id === id).body.message = "Reset link sent."; }), "a forgot submit answers");
aeGate("reset names the unknown email", "reset-unknown", { body: { errors: { email: ["We can't find a user with that email address."] } } }, AE_UNLIKE);
aeGate("Inertia reset lands elsewhere", "reset-unknown-inertia", { location: "/forgot-password" }, AE_UNLIKE);
aeGate("ignore on a pair", "login-unknown", { ignore: ["/errors/email/0"] }, "no ignore");
aeGate("twin visit without the error pointer", "login-unknown-inertia-visit", (st) => { delete st.has; }, AE_UNLIKE);
mustFail("account-enumeration: both twin visits with an extra pointer", "cases", [AE_EXP], () => editJson(AE_EXP, (p) => { for (const id of ["login-known-inertia-visit", "login-unknown-inertia-visit"]) p.steps.find((x) => x.id === id).has.push("/props/errors/password"); }), "with has exactly");
mustFail("account-enumeration: forgot twin visits without the toast", "cases", [AE_EXP], () => editJson(AE_EXP, (p) => { for (const id of ["forgot-known-inertia-visit", "forgot-unknown-inertia-visit"]) p.steps.find((x) => x.id === id).has = ["/props/errors/email"]; }), "with has exactly [\"/props/xk/notify/0\"]");
aeGate("the attempted password signs in afterwards", "login-attempted-password", { body: { redirect: "/dashboard" }, schema: "auth.schema.json#/$defs/response", status: 200 }, "a wrong password answers");
aeStep("twin uses the known email", "forgot-unknown", (st) => { st.body.values.email = "member@example.com"; }, "uses a well-formed email");
mustFail("account-enumeration: unknown email differs from a seed row only in case", "cases", [`${AE}/seed.sql`], () => writeFileSync(at(`${AE}/seed.sql`), `${readFileSync(at(`${AE}/seed.sql`), "utf8")}INSERT INTO users (id, name, email, password_hash, updated_at) VALUES (4, 'Other', 'Nobody5@Example.net', 'x', '2026-12-01T09:00:00Z');\n`), "step forgot-unknown-inertia: the unknown twin uses a well-formed email");
aeStep("twin changes the password", "login-unknown", (st) => { st.body.values.password = "Other-Pass-1111"; }, "differs from login-known only in values.email");
aeStep("twin sent as JSON", "login-unknown-inertia", (st) => { delete st.headers; }, "repeats the method, URL and headers");
aeStep("twin carries at", "login-unknown", (st) => { st.at = 5; }, "carries no at, restart or factor");
aeStep("twin visit after a restart", "login-unknown-inertia-visit", (st) => { st.restart = true; }, "carries no at, restart or factor");
aeBoth("login pair with the right password", ["login-known", "login-unknown"], (st) => { st.body.values.password = "Synthetic-Pass-4821"; }, "a login pair sends a non-empty wrong password");
aeBoth("login pair with an empty password", ["login-known", "login-unknown"], (st) => { st.body.values.password = ""; }, "a login pair sends a non-empty wrong password");
aeBoth("reset pair with the right token", ["reset-known", "reset-unknown"], (st) => { st.body.values.token = "rt-7c1d9e4a2b8f6035"; }, "a reset pair sends a non-empty wrong token");
aeBoth("reset pair with a mismatched confirmation", ["reset-known", "reset-unknown"], (st) => { st.body.values.password_confirmation = "Fresh-Pass-6391"; }, "a reset pair sends a non-empty wrong token");
aeStep("unknown email reused", "forgot-unknown-inertia", (st, r) => { st.body.values.email = r.steps.find((x) => x.id === "forgot-unknown").body.values.email; }, "an unknown email is used by one twin only");
aeStep("sameAs on a later step", "login-unknown", (st) => { st.sameAs = "forgot-known"; }, "sameAs names an earlier step");
aeStep("sameAs on a twin", "forgot-unknown", (st) => { st.sameAs = "login-unknown"; }, "names a step that is itself a twin");
aeStep("visit twin not after its submit", "login-unknown-inertia-visit", (st) => { st.sameAs = "reset-known-inertia-visit"; }, "a twin visit directly follows the twin submit");
mustFail("account-enumeration: sameAs on another endpoint", "cases", AE_BOTH, () => {
  editJson(AE_REQ, (r) => { r.steps.push({ body: { values: { email: "member@example.com" } }, id: "reg-known", method: "POST", url: "/_xk/auth/verify" }, { body: { values: { email: "nobody99@example.net" } }, id: "reg-unknown", method: "POST", sameAs: "reg-known", url: "/_xk/auth/verify" }); });
  editJson(AE_EXP, (p) => { p.steps.push({ id: "reg-known", status: 200 }, { id: "reg-unknown", status: 200 }); });
}, "sameAs is for submits of login, forgot, register and reset");
mustFail("account-enumeration: sameAs outside an auth case", "cases", [`${PS}/request.json`], () => editJson(`${PS}/request.json`, (r) => { r.steps[1].sameAs = r.steps[0].id; }), "sameAs belongs to subject");
mustFail("account-enumeration: account name not a leak", "cases", [`${AE}/case.json`], () => editJson(`${AE}/case.json`, (c) => { c.leaks = []; }), "declares the account name Member User a leak");
mustFail("account-enumeration: no forgot page declared", "cases", [`${AE}/input.json`], () => editJson(`${AE}/input.json`, (i) => { delete i.auth.forgot; }), "declares auth forgot, register and reset");
mustFail("account-enumeration: no reset page declared", "cases", [`${AE}/input.json`], () => editJson(`${AE}/input.json`, (i) => { delete i.auth.reset; }), "declares auth forgot, register and reset");
mustFail("account-enumeration: no reset token", "cases", [`${AE}/actor.json`], () => editJson(`${AE}/actor.json`, (a) => { delete a.member.resetToken; }), "gives member a resetToken");
mustFail("account-enumeration: seed without the actor", "cases", [`${AE}/seed.sql`], () => writeFileSync(at(`${AE}/seed.sql`), readFileSync(at(`${AE}/seed.sql`), "utf8").replace("'member@example.com'", "'someone@example.com'")), "the seed has no users row 3 with member's email");
for (const [ids, outcome] of [
  [["login-unknown"], "no login-json pair"],
  [["login-unknown-inertia", "login-unknown-inertia-visit"], "no login-inertia pair"],
  [["forgot-unknown"], "no forgot-json pair"],
  [["forgot-unknown-inertia", "forgot-unknown-inertia-visit"], "no forgot-inertia pair"],
  [["reset-unknown"], "no reset-json pair"],
  [["reset-unknown-inertia", "reset-unknown-inertia-visit"], "no reset-inertia pair"],
  [["login-unknown-inertia-visit"], "followed by twin visits"],
  [["login-attempted-password"], "with the password Fresh-Pass-6390 that a reset pair tried"],
  [["login-own-password"], "the actor's own password"],
]) mustFail(`account-enumeration: ${outcome}`, "cases", AE_BOTH, aeDrop(...ids), outcome);
mustFail("account-enumeration: not a guest session", "cases", [`${AE}/case.json`], () => editJson(`${AE}/case.json`, (c) => { delete c.session; }), "runs in a guest session");
mustFail("account-enumeration: a sign-in before the pairs", "cases", AE_BOTH, () => {
  editJson(AE_REQ, (r) => { r.steps.splice(2, 0, { body: { values: { email: "member@example.com", password: "Synthetic-Pass-4821", remember: false } }, id: "early-login", method: "POST", url: "/_xk/auth/login" }); });
  editJson(AE_EXP, (p) => { p.steps.push({ body: { redirect: "/dashboard" }, id: "early-login", schema: "auth.schema.json#/$defs/response", status: 200 }); });
}, "the pairs run signed out");
aeBoth("a pair sent as PUT", ["login-known", "login-unknown"], (st) => { st.method = "PUT"; }, "a twin submit is a POST");
aeGate("sign-up says the email is taken", "register-known", { status: 422, schema: "validation-error.schema.json", body: { errors: { email: ["The email has already been taken."] } } }, AE_UNLIKE);
mustFail("account-enumeration: both sign-up twins sign in", "cases", [AE_EXP], () => editJson(AE_EXP, (p) => { for (const id of ["register-known", "register-unknown"]) p.steps.find((x) => x.id === id).body.redirect = "/dashboard"; }), "a register submit answers");
mustFail("account-enumeration: both Inertia sign-ups redirect home", "cases", [AE_EXP], () => editJson(AE_EXP, (p) => { for (const id of ["register-known-inertia", "register-unknown-inertia"]) p.steps.find((x) => x.id === id).location = "/dashboard"; }), "a register submit answers");
mustFail("account-enumeration: both refused sign-ups say the email is taken", "cases", [AE_EXP], () => editJson(AE_EXP, (p) => { for (const id of ["register-mismatch-known", "register-mismatch-unknown"]) p.steps.find((x) => x.id === id).body.errors.email = ["The email has already been taken."]; }), "a register-invalid submit answers");
aeGate("home answered after the sign-ups", "home-after-register", { status: 200, schema: "page.schema.json", location: undefined }, "is sent to /login: a sign-up never signs in");
aeStep("restart before the home visit", "home-after-register", (st) => { st.restart = true; }, "only sign-up pairs and their visits run between");
aeGate("the new sign-up signs in before its link", "login-new-account", { body: { redirect: "/dashboard" }, schema: "auth.schema.json#/$defs/response", status: 200 }, "a wrong password answers");
mustFail("account-enumeration: done is the home page", "cases", [`${AE}/input.json`], () => editJson(`${AE}/input.json`, (i) => { i.auth.register.done = "/dashboard"; }), "is a bare guest page, one of the declared auth pages");
mustFail("account-enumeration: home exempt", "cases", [`${AE}/input.json`], () => editJson(`${AE}/input.json`, (i) => { i.auth.exempt = ["/dashboard"]; }), "is an authenticated page, not a guest page or exempt");
mustFail("account-enumeration: no register page declared", "cases", [`${AE}/input.json`], () => editJson(`${AE}/input.json`, (i) => { delete i.auth.register; }), "declares auth forgot, register and reset");
for (const [ids, outcome] of [
  [["register-unknown"], "no register-json pair"],
  [["register-unknown-inertia", "register-unknown-inertia-visit"], "no register-inertia pair"],
  [["register-mismatch-unknown"], "no register-invalid-json pair"],
  [["register-mismatch-unknown-inertia", "register-mismatch-unknown-inertia-visit"], "no register-invalid-inertia pair"],
  [["home-after-register"], "the step right after the last sign-up pair"],
  [["login-new-account"], "tries to sign in as the new sign-up nobody8@example.net"],
]) mustFail(`account-enumeration: ${outcome}`, "cases", AE_BOTH, aeDrop(...ids), outcome);
aeGate("a pending account named by its login", "login-new-account", { body: { errors: { email: ["Please confirm your email address first."] } } }, "before its emailed link, which fails with 422 auth.failed");
mustFail("account-enumeration: done voids the two-factor cases", "cases", ["fixtures/access/two-factor-no-bypass/input.json"], () => editJson("fixtures/access/two-factor-no-bypass/input.json", (i) => { i.auth.register = { done: i.auth.home, endpoint: "/_xk/auth/register", url: "/register" }; }), "is a bare guest page, one of the declared auth pages");
mustFail("account-enumeration: done with a query", "cases", [`${AE}/input.json`], () => editJson(`${AE}/input.json`, (i) => { i.auth.register.done = "/login?registered=1"; }), "is a bare guest page, one of the declared auth pages");
mustFail("account-enumeration: done exempt", "cases", [`${AE}/input.json`], () => editJson(`${AE}/input.json`, (i) => { i.auth.exempt = ["/login"]; }), "is a bare guest page, one of the declared auth pages");
mustFail("account-enumeration: a sign-up outside a pair", "cases", AE_BOTH, () => {
  editJson(AE_REQ, (r) => { r.steps.unshift({ body: { values: { email: "member@example.com", name: "New Person", password: "Join-Pass-7154", password_confirmation: "Join-Pass-7154" } }, id: "solo-signup", method: "POST", url: "/_xk/auth/register" }); });
  editJson(AE_EXP, (p) => { p.steps.unshift({ body: { errors: { email: ["The email has already been taken."] } }, id: "solo-signup", schema: "validation-error.schema.json", status: 422 }); });
}, "a sign-up outside an enumeration pair is not modelled");
mustFail("account-enumeration: a sign-out between the sign-ups and the home visit", "cases", AE_BOTH, () => {
  editJson(AE_REQ, (r) => { r.steps.splice(r.steps.findIndex((x) => x.id === "register-mismatch-known-inertia"), 0, { id: "logout", method: "POST", url: "/_xk/auth/logout" }); });
  editJson(AE_EXP, (p) => { p.steps.push({ id: "logout", status: 204 }); });
}, "only sign-up pairs and their visits run between");
aeStep("a clock jump before the home visit", "home-after-register", (st) => { st.at = 999999; }, "only sign-up pairs and their visits run between");
aeBoth("sign-up pair with the actor's password", ["register-known", "register-unknown"], (st) => { st.body.values.password = "Synthetic-Pass-4821"; st.body.values.password_confirmation = "Synthetic-Pass-4821"; }, "uses a password and a name other than the actor's");
aeBoth("sign-up pair with the actor's name", ["register-known", "register-unknown"], (st) => { st.body.values.name = "Member User"; }, "uses a password and a name other than the actor's");
mustFail("account-enumeration: no effects on the actor's row", "cases", [AE_EXP], () => editJson(AE_EXP, (p) => { delete p.effects; }), "lists row 3 with member's name and email, and every listed column as seeded");
mustFail("account-enumeration: the sign-up renames the actor", "cases", [AE_EXP], () => editJson(AE_EXP, (p) => { p.effects.db.users[0].name = "New Person"; }), "lists row 3 with member's name and email, and every listed column as seeded");
aeGate("refused sign-up message with another label", "register-mismatch-known", (st) => { st.body.errors.password = ["Password confirmation does not match."]; }, "a register-invalid submit answers");
aeGate("accepted sign-up message not the catalog's", "register-known", (st) => { st.body.message = "Welcome!"; }, AE_UNLIKE);
mustFail("account-enumeration: home visit without X-Inertia", "cases", [AE_REQ], () => editJson(AE_REQ, (r) => { delete r.steps.find((x) => x.id === "home-after-register").headers; }), "the step right after the last sign-up pair");
mustFail("account-enumeration: refused Inertia pair pins the email error too", "cases", [AE_EXP], () => editJson(AE_EXP, (p) => { for (const id of ["register-mismatch-known-inertia-visit", "register-mismatch-unknown-inertia-visit"]) p.steps.find((x) => x.id === id).has.push("/props/errors/email"); }), "with has exactly");
for (const [ids, outcome] of [
  [["login-signup-password"], "with the password Join-Pass-7154 that an accepted sign-up pair tried"],
  [["login-attempted-password"], "with the password Fresh-Pass-6390 that a reset pair tried"],
  [["login-new-account-inertia-signup"], "the new sign-up nobody7@example.net"],
]) mustFail(`account-enumeration: ${outcome}`, "cases", AE_BOTH, aeDrop(...ids), outcome);
mustFail("account-enumeration: a lone sign-up in a two-factor case", "cases", ["fixtures/access/two-factor-no-bypass/input.json", "fixtures/access/two-factor-no-bypass/request.json", "fixtures/access/two-factor-no-bypass/expected.member.protocol.json"], () => {
  editJson("fixtures/access/two-factor-no-bypass/input.json", (i) => { i.auth.register = { endpoint: "/_xk/auth/register", url: "/register" }; });
  editJson("fixtures/access/two-factor-no-bypass/request.json", (r) => { r.steps.push({ body: { values: { email: "member@example.com", name: "X", password: "Join-Pass-7154", password_confirmation: "Join-Pass-7154" } }, id: "lone-signup", method: "POST", url: "/_xk/auth/register/" }); });
  editJson("fixtures/access/two-factor-no-bypass/expected.member.protocol.json", (p) => { p.steps.push({ body: { redirect: "/dashboard" }, id: "lone-signup", schema: "auth.schema.json#/$defs/response", status: 200 }); });
}, "a sign-up outside an enumeration pair is not modelled");
mustFail("account-enumeration: register page is the home page of a two-factor case", "cases", ["fixtures/access/two-factor-no-bypass/input.json"], () => editJson("fixtures/access/two-factor-no-bypass/input.json", (i) => { i.auth.register = { endpoint: "/_xk/auth/register", url: i.auth.home }; }), "is a guest page of its own");
mustFail("account-enumeration: done is not a declared auth page", "cases", [`${AE}/input.json`], () => editJson(`${AE}/input.json`, (i) => { i.auth.register.done = "/orders"; }), "one of the declared auth pages");
mustFail("account-enumeration: register page is the login page", "cases", [`${AE}/input.json`], () => editJson(`${AE}/input.json`, (i) => { i.auth.register.url = "/login"; }), "is a guest page of its own");
mustFail("account-enumeration: the refused sign-up's password stands in for the accepted one", "cases", AE_BOTH, () => {
  editJson(AE_REQ, (r) => { for (const id of ["register-mismatch-known", "register-mismatch-unknown", "register-mismatch-known-inertia", "register-mismatch-unknown-inertia"]) r.steps.find((x) => x.id === id).body.values.password = "Other-Pass-1111"; r.steps.find((x) => x.id === "login-signup-password").body.values.password = "Other-Pass-1111"; });
}, "with the password Join-Pass-7154 that an accepted sign-up pair tried");
mustFail("account-enumeration: effects declare a changed hash", "cases", [AE_EXP], () => editJson(AE_EXP, (p) => { p.effects.db.users[0].password_hash = "changed"; }), "every listed column as seeded");
mustFail("account-enumeration: failing sign-ins after the own sign-in", "cases", AE_BOTH, () => {
  for (const f of [AE_REQ, AE_EXP]) editJson(f, (r) => { const i = r.steps.findIndex((x) => x.id === "login-own-password"); const [own] = r.steps.splice(i, 1); r.steps.splice(r.steps.findIndex((x) => x.id === "login-attempted-password"), 0, own); });
}, "run before the actor's own sign-in");
aeBoth("sign-up pair with a blank name", ["register-known", "register-unknown"], (st) => { st.body.values.name = " "; }, "a sign-up pair fills name");
aeBoth("sign-up pair with an extra value", ["register-known", "register-unknown"], (st) => { st.body.values.role = "admin"; }, "a sign-up pair sends only email");
aeGate("the sign-up password signs the actor in", "login-signup-password", { body: { redirect: "/dashboard" }, schema: "auth.schema.json#/$defs/response", status: 200 }, "a wrong password answers");
mustFail("account-enumeration directory deleted", "cases", [AE], () => {
  rmSync(at(AE), { recursive: true });
}, "required access case is missing");

// should 8: dashboard access case. A widget the actor may not see is absent, stats count
// inside the scope, widget tables have their own id (D17), the lazy URL re-checks access.
const DW = "fixtures/access/dashboard-widgets";
mustFail("dashboard-widgets: manager receives the revenue stat", "cases", [`${DW}/expected.manager.schema.json`], () =>
  editJson(`${DW}/expected.manager.schema.json`, (page) => {
    page.widgets.splice(1, 0, { id: "revenue", label: "Revenue (USD)", span: 4, type: "stat", value: { amount: "117.74", currency: "USD" } });
  }), "widget revenue needs dashboard.revenue.view, which manager lacks, but is present");
mustFail("dashboard-widgets: manager stat counts rows outside the scope", "cases", [`${DW}/expected.manager.schema.json`], () =>
  editJson(`${DW}/expected.manager.schema.json`, (page) => {
    page.widgets[0].value = 6;
  }), "stat items-total must count 3 rows inside the scope of manager");
mustFail("dashboard-widgets: admin revenue off by a cent", "cases", [`${DW}/expected.admin.schema.json`], () =>
  editJson(`${DW}/expected.admin.schema.json`, (page) => {
    page.widgets[1].value.amount = "117.75";
  }), "stat revenue must be 117.74 USD inside the scope of admin");
mustFail("dashboard-widgets: readonly lazy widget answered 200", "cases", [`${DW}/expected.readonly.protocol.json`], () =>
  editJson(`${DW}/expected.readonly.protocol.json`, (protocol) => {
    protocol.steps.find((step) => step.id === "widget").status = 200;
  }), "step widget on widget recent-items must be 403 for readonly");
mustFail("dashboard-widgets: widget request without X-Xitekit answered 200", "cases", [`${DW}/expected.admin.protocol.json`], () =>
  editJson(`${DW}/expected.admin.protocol.json`, (protocol) => {
    protocol.steps.find((step) => step.id === "widget-no-header").status = 200;
  }), "step widget-no-header on widget recent-items must be 400 for admin");
mustFail("dashboard-widgets: widget table reuses the full-page table id (D17)", "cases", [`${DW}/input.json`], () =>
  editJson(`${DW}/input.json`, (input) => {
    input.dashboard.widgets.find((w) => w.type === "table").tableId = input.table.id;
  }), "is the full-page table id");
mustFail("dashboard-widgets: manager widget rows leak another team", "cases", [`${DW}/expected.manager.protocol.json`], () =>
  editJson(`${DW}/expected.manager.protocol.json`, (protocol) => {
    protocol.steps.find((step) => step.id === "widget").body.data.rows[0].cells.name.v = "Zeta Set";
  }), "leak for manager");
mustFail("S2 dashboard-widgets directory deleted", "cases", [DW], () => {
  rmSync(at(DW), { recursive: true });
}, "required access case is missing");

// S5, S6, S7 and N2: the oracle rejects a wrong expectation.
for (const [id, ids] of [
  ["strict-relation-key", [3, 7, 8]],
  ["field-exact-no-partial", [3]],
  ["strict-escape", []],
  ["search-disabled", [1, 2]],
]) {
  const file = `fixtures/search/${id}/case.json`;
  mustFail(`search/${id} with expected_ids ${JSON.stringify(ids)}`, "vectors", [file], () => editJson(file, (manifest) => {
    manifest.expected_ids = ids;
  }), `fixtures/search/${id}/case.json: expected_ids`);
}

// S6: an allowlist key that is not declared anywhere in the SearchSpec.
mustFail("S6 allowlist key outside fields, exact and relations", "schema", ["fixtures/search/field-search/case.json"], () =>
  editJson("fixtures/search/field-search/case.json", (manifest) => {
    manifest.spec.allowlist.push("secret");
  }), "allowlist key secret is not in fields, exact or relations");

// D72: the widget query oracle recomputes every vector; a vector that reads a key of a
// feature that is off, or keeps the history-off URL rewritten, fails.
mustFail("D72 read vector that keeps a key of a disabled feature", "vectors", ["fixtures/widget-query/namespace/case.json"], () =>
  editJson("fixtures/widget-query/namespace/case.json", (manifest) => {
    manifest.vectors.find((v) => v.note === "keys of a feature that is off are dropped").expected.push(["page", "2"]);
  }), "fixtures/widget-query/namespace/case.json vectors[2]");
mustFail("D72 write vector that touches the URL without history", "vectors", ["fixtures/widget-query/namespace/case.json"], () =>
  editJson("fixtures/widget-query/namespace/case.json", (manifest) => {
    manifest.vectors.find((v) => v.note === "without history the page URL is left as it is").expected = [["tab", "overview"], ["orders[page]", "2"]];
  }), "fixtures/widget-query/namespace/case.json vectors[10]");

mustFail("D74 serialize vector that leaves & unencoded", "vectors", ["fixtures/widget-query/namespace/case.json"], () =>
  editJson("fixtures/widget-query/namespace/case.json", (manifest) => {
    const vector = manifest.vectors.find((v) => v.op === "serialize");
    vector.expected = vector.expected.replace("a%26b", "a&b");
  }), "fixtures/widget-query/namespace/case.json vectors[");

// Q10/S8: a CLDR mismatch is a warning by default and a failure with XK_STRICT_DATA=1.
mustFail("Q10 CLDR mismatch with XK_STRICT_DATA=1", "vectors", ["fixtures/money/format/case.json"], () =>
  editJson("fixtures/money/format/case.json", (manifest) => {
    manifest.data.cldr = "1.0";
  }), "data version mismatch", { XK_STRICT_DATA: "1" });
try {
  editJson("fixtures/money/format/case.json", (manifest) => {
    manifest.data.cldr = "1.0";
  });
  const { status, output } = runGate("vectors");
  report(status === 0 && output.includes("warning:") && output.includes("skipped"), "Q10 CLDR mismatch without XK_STRICT_DATA → check:vectors warns and skips", output.trim().split("\n").slice(-4).join("\n"));
} finally {
  restore(["fixtures/money/format/case.json"]);
}

// D117: a libphonenumber mismatch skips display strings only; a verdict is compared always.
mustFail("D117: libphonenumber mismatch with XK_STRICT_DATA=1", "vectors", ["fixtures/phone/parse/case.json"], () =>
  editJson("fixtures/phone/parse/case.json", (manifest) => {
    manifest.data.libphonenumber = "1.0.0";
  }), "data version mismatch", { XK_STRICT_DATA: "1" });
try {
  editJson("fixtures/phone/parse/case.json", (manifest) => {
    manifest.data.libphonenumber = "1.0.0";
  });
  const { status, output } = runGate("vectors");
  report(status === 0 && output.includes("warning:") && output.includes("skipped"), "D117: libphonenumber mismatch without XK_STRICT_DATA → check:vectors warns and skips display strings", output.trim().split("\n").slice(-4).join("\n"));
} finally {
  restore(["fixtures/phone/parse/case.json"]);
}
mustFail("D117: a changed phone verdict is not skipped on a data mismatch", "vectors", ["fixtures/phone/parse/case.json"], () =>
  editJson("fixtures/phone/parse/case.json", (manifest) => {
    manifest.data.libphonenumber = "1.0.0";
    const vector = manifest.vectors.find((one) => one.error === "invalid_number");
    delete vector.error;
    vector.expected = { value: { number: "+10000000000", country: "US" }, international: "", national: "", uri: "" };
  }), "fixtures/phone/parse/case.json vectors[");

// Q8: a snake_case wire key in a schema.
mustFail("Q8 snake_case key in a schema", "schema", ["schema/notifications.schema.json"], () => {
  const text = readFileSync(at("schema/notifications.schema.json"), "utf8").replaceAll('"createdAt"', '"created_at"');
  writeFileSync(at("schema/notifications.schema.json"), text);
}, 'key "created_at" is not camelCase');

// Canonical JSON: key order, number form, line endings.
const SAMPLE = "fixtures/money/valid/uah.json";
mustFail("canonical: keys out of order", "canonical", [SAMPLE], () => {
  const value = readJson(SAMPLE);
  const reversed = Object.fromEntries(Object.entries(value).reverse());
  writeFileSync(at(SAMPLE), `${JSON.stringify(reversed, null, 2)}\n`);
}, `${SAMPLE}: not canonical JSON`);
mustFail("canonical: CRLF line endings", "canonical", [SAMPLE], () => {
  writeFileSync(at(SAMPLE), readFileSync(at(SAMPLE), "utf8").replaceAll("\n", "\r\n"));
}, `${SAMPLE}: not canonical JSON`);
mustFail("canonical: 1.0 instead of 1", "canonical", ["fixtures/access/scoping/expected.admin.rows.json"], () => {
  const file = at("fixtures/access/scoping/expected.admin.rows.json");
  writeFileSync(file, readFileSync(file, "utf8").replace('"page": 1,', '"page": 1.0,'));
}, "expected.admin.rows.json: not canonical JSON");

// Dashboard (0.3.0): negatives stay negative, positives stay positive, names stay put.
const DASH = "fixtures/dashboard";
const OVERVIEW = `${DASH}/valid/overview.json`;
const LAZY = `${DASH}/valid/lazy-table.json`;
const statWidget = (page) => page.widgets.find((widget) => widget.type === "stat");
mustFail("dashboard invalid fixture moved to valid/", "schema", [DASH], () => {
  cpSync(at(`${DASH}/invalid/javascript-href.json`), at(`${DASH}/valid/javascript-href.json`));
}, "expected valid, but failed: dashboard/valid/javascript-href.json");
mustFail("dashboard invalid fixture repaired (table-and-url without table)", "schema", [`${DASH}/invalid/table-and-url.json`], () =>
  editJson(`${DASH}/invalid/table-and-url.json`, (page) => {
    const widget = page.widgets.find((w) => w.type === "table");
    delete widget.table;
    delete widget.data;
  }), "expected invalid, but passed: dashboard/invalid/table-and-url.json");
mustFail("dashboard fixtures directory deleted", "schema", [DASH], () => {
  rmSync(at(DASH), { recursive: true });
}, "schema/dashboard.schema.json needs at least one valid and one invalid fixture");
mustFail("dashboard fixtures directory renamed", "schema", [DASH, "fixtures/dashboards"], () => {
  cpSync(at(DASH), at("fixtures/dashboards"), { recursive: true });
  rmSync(at(DASH), { recursive: true });
}, "required fixture is missing: fixtures/dashboard/valid/overview.json");
mustFail("dashboard valid fixture renamed", "schema", [DASH], () => {
  cpSync(at(OVERVIEW), at(`${DASH}/valid/main.json`));
  unlinkSync(at(OVERVIEW));
}, "required fixture is missing: fixtures/dashboard/valid/overview.json");
mustFail("auth preset fixture deleted", "schema", ["fixtures/auth"], () => {
  unlinkSync(at("fixtures/auth/valid/register.json"));
}, "required fixture is missing: fixtures/auth/valid/register.json");
mustFail("dashboard: non-canonical fixture", "canonical", [OVERVIEW], () => {
  writeFileSync(at(OVERVIEW), JSON.stringify(readJson(OVERVIEW)));
}, `${OVERVIEW}: not canonical JSON`);
for (const href of ["javascript:alert(1)", "//evil.example/x", "data:text/html,x", "/\t/evil.example/x", "/\n/evil.example", "/admin/a b", "/admin/a\u00a0b", "/\u2028/evil.example"]) {
  mustFail(`dashboard: stat href ${JSON.stringify(href)} in a valid fixture`, "schema", [OVERVIEW], () => editJson(OVERVIEW, (page) => {
    statWidget(page).href = href;
  }), "expected valid, but failed: dashboard/valid/overview.json");
}
// `/admin/x` passes the generic endpoint rule, so only the `/_xk/` prefix rule rejects it.
for (const url of [
  "/admin/x",
  "/_xk/a/../../logout",
  "/_xk/a/./b",
  "/_xk/a/..",
  "/_xk/a\\..\\..\\logout",
  "/_xk/a/%2e%2e/%2e%2e/logout",
  "/_xk/a/%5c..%5clogout",
  "/_xk/a/%2F..%2Flogout",
  "/_xk/a/b\u0000",
  "/_xk/a/\tb",
  "/_xk/a//b",
]) {
  mustFail(`dashboard: lazy table url ${JSON.stringify(url)} in a valid fixture`, "schema", [LAZY], () => editJson(LAZY, (page) => {
    page.widgets.find((w) => w.type === "table").url = url;
  }), "expected valid, but failed: dashboard/valid/lazy-table.json");
}
for (const endpoint of ["/_xk/table/../auth/logout", "/_xk/table/%2e%2e", "/_xk//table"]) {
  mustFail(`endpoint ${JSON.stringify(endpoint)} on the embedded table of a valid fixture`, "schema", [OVERVIEW], () => editJson(OVERVIEW, (page) => {
    page.widgets.find((w) => w.type === "table").table.endpoint = endpoint;
  }), "expected valid, but failed: dashboard/valid/overview.json");
}
// D19: one encoding per figure; JSON numbers are safe integers only.
for (const value of [3.75, 9007199254740992, 1e21, "128", "128.0", "3.750", "1.5e3"]) {
  mustFail(`dashboard: stat value ${JSON.stringify(value)} in a valid fixture`, "schema", [OVERVIEW], () => editJson(OVERVIEW, (page) => {
    page.widgets.find((w) => w.id === "orders-today").value = value;
  }), "expected valid, but failed: dashboard/valid/overview.json");
}
for (const [id, value] of [["open-tickets", "2"], ["open-tickets", 0], ["open-tickets", 2.5], ["revenue", 430], ["conversion", "12.50"]]) {
  mustFail(`dashboard: delta value ${JSON.stringify(value)} on ${id} in a valid fixture`, "schema", [OVERVIEW], () => editJson(OVERVIEW, (page) => {
    page.widgets.find((w) => w.id === id).delta.value = value;
  }), "expected valid, but failed: dashboard/valid/overview.json");
}
// span counts in grid.cols (12 without grid) and may not exceed it.
mustFail("dashboard: span wider than grid.cols in a valid fixture", "schema", [LAZY], () => editJson(LAZY, (page) => {
  page.widgets.find((w) => w.type === "stat").span = 3;
}), "span 3 exceeds grid.cols 2");
mustFail("dashboard: grid.cols lowered below a span in a valid fixture", "schema", [OVERVIEW], () => editJson(OVERVIEW, (page) => {
  page.grid.cols = 4;
}), "exceeds grid.cols 4");
// should 7: table widget features are a closed set of booleans; query features need a lazy url.
for (const [name, features] of [["unknown flag", { export: true }], ["non-boolean flag", { pagination: "yes" }]]) {
  mustFail(`dashboard: table widget features with ${name} in a valid fixture`, "schema", [LAZY], () => editJson(LAZY, (page) => {
    page.widgets.find((w) => w.type === "table").features = features;
  }), "expected valid, but failed: dashboard/valid/lazy-table.json");
}
mustFail("dashboard: embedded table widget with pagination", "schema", [OVERVIEW], () => editJson(OVERVIEW, (page) => {
  page.widgets.find((w) => w.type === "table").features = { pagination: true };
}), "expected valid, but failed: dashboard/valid/overview.json");
// nit 3 and should 4: the dashboard rules in lib.mjs are exercised by fixtures, so dropping one fails.
mustFail("lib: SearchSpec rule dropped for tables (embedded tables included)", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("const problems = [...searchSpecProblems(table.search)];", "const problems = [];"));
}, "expected invalid, but passed: dashboard/invalid/embedded-table-search-allowlist.json");
mustFail("validate: SearchSpec rule dropped for lazy table responses", "schema", ["scripts/validate.mjs"], () => {
  const text = readFileSync(at("scripts/validate.mjs"), "utf8");
  writeFileSync(at("scripts/validate.mjs"), text.replace("return [...tableProblems(value?.table), ...includedProblems(value?.data, value?.table?.includes ?? null)];", "return includedProblems(value?.data, value?.table?.includes ?? null);"));
}, "expected invalid, but passed: dashboard/defs/tableWidgetResponse/invalid/search-normalize-undeclared.json");
mustFail("lib: span rule dropped", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("widget.span > cols", "false"));
}, "expected invalid, but passed: dashboard/invalid/span-exceeds-cols.json");
mustFail("dashboard: duplicate widget id in a valid fixture", "schema", [OVERVIEW], () => editJson(OVERVIEW, (page) => {
  page.widgets[1].id = page.widgets[0].id;
}), "is not unique");
// v2 S2: money stats and money deltas are at the ISO 4217 minor unit (D19, S4).
for (const [name, edit] of [
  ["amount with one decimal", (w) => { w.value.amount = "10250.5"; }],
  ["amount with three decimals", (w) => { w.value.amount = "10250.000"; }],
  ["delta without decimals", (w) => { w.delta.value = "430"; }],
]) {
  mustFail(`dashboard: money stat ${name} in a valid fixture`, "schema", [OVERVIEW], () => editJson(OVERVIEW, (page) => {
    edit(page.widgets.find((w) => w.id === "revenue"));
  }), "decimal place(s) for USD");
}
mustFail("dashboard-widgets: admin revenue at scale 3 (117.740)", "schema", [`${DW}/expected.admin.schema.json`], () =>
  editJson(`${DW}/expected.admin.schema.json`, (page) => {
    page.widgets[1].value.amount = "117.740";
  }), "amount 117.740 must have exactly 2 decimal place(s) for USD");
mustFail("lib: money scale rule dropped", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("return scale === minor ? [] :", "return true ? [] :"));
}, "expected invalid, but passed: dashboard/invalid/delta-money-scale.json");
// nit 2: each masking negative changes one thing, so a future `masked` key or mask-string value is caught on its own.
mustFail("dashboard: masked flag on a stat with a valid value", "schema", [OVERVIEW], () => editJson(OVERVIEW, (page) => {
  statWidget(page).masked = true;
}), "expected valid, but failed: dashboard/valid/overview.json");
mustFail("dashboard: mask string as a stat value without masked", "schema", [OVERVIEW], () => editJson(OVERVIEW, (page) => {
  statWidget(page).value = "•••• •• 4567";
}), "expected valid, but failed: dashboard/valid/overview.json");
mustFail("dashboard: empty stat label", "schema", [OVERVIEW], () => editJson(OVERVIEW, (page) => {
  statWidget(page).label = "";
}), "expected valid, but failed: dashboard/valid/overview.json");
// D18 / should 5: the auth layout carries no app navigation.
for (const [key, value] of [["topbar", []], ["showNotifications", true], ["collapsibleSidebar", false]]) {
  mustFail(`layout: auth with ${key} in a valid fixture`, "schema", ["fixtures/layout/valid/auth.json"], () =>
    editJson("fixtures/layout/valid/auth.json", (layout) => {
      layout[key] = value;
    }), "expected valid, but failed: layout/valid/auth.json");
}
// should 6: auth links use the shared href rule, have a closed key set, and exist only on auth.* presets.
const LOGIN = "fixtures/auth/valid/login.json";
for (const [name, links] of [
  ["unsafe forgot href", { forgot: "javascript:alert(1)", register: "/register" }],
  ["tab in register href", { forgot: "/forgot-password", register: "/\t/evil.example" }],
  ["unknown link key", { forgot: "/forgot-password", login: "/login" }],
  // D21: navHref is a localHref or an https URL without userinfo.
  ["http register href", { forgot: "/forgot-password", register: "http://id.example.com/register" }],
  ["userinfo in register href", { forgot: "/forgot-password", register: "https://user@evil.example/register" }],
  ["protocol-relative forgot href", { forgot: "//evil.example/forgot", register: "/register" }],
  ["data forgot href", { forgot: "data:text/html,x", register: "/register" }],
]) {
  mustFail(`auth links: ${name} in a valid fixture`, "schema", [LOGIN], () => editJson(LOGIN, (form) => {
    form.links = links;
  }), "expected valid, but failed: auth/valid/login.json");
}
mustFail("auth links on a profile.edit preset", "schema", ["fixtures/auth/valid/profile-edit.json"], () =>
  editJson("fixtures/auth/valid/profile-edit.json", (form) => {
    form.links = { forgot: "/forgot-password" };
  }), "expected valid, but failed: auth/valid/profile-edit.json");
// D21: notification url is same-origin.
for (const url of ["https://evil.example/exports/3", "//evil.example/exports/3"]) {
  mustFail(`notification url ${JSON.stringify(url)} in a valid fixture`, "schema", ["fixtures/notifications/valid/page.json"], () =>
    editJson("fixtures/notifications/valid/page.json", (page) => {
      page.items[0].url = url;
    }), "expected valid, but failed: notifications/valid/page.json");
}
// D16, D18: the Xitekit page envelope.
const PAGE_DASH = "fixtures/page/valid/dashboard.json";
const PAGE_LOGIN = "fixtures/page/valid/auth-login.json";
mustFail("page: component other than Xitekit", "schema", [PAGE_DASH], () => editJson(PAGE_DASH, (page) => {
  page.component = "Dashboard";
}), "expected valid, but failed: page/valid/dashboard.json");
mustFail("page: payload under another prop name", "schema", [PAGE_DASH], () => editJson(PAGE_DASH, (page) => {
  page.props.dashboard = page.props.schema;
  delete page.props.schema;
}), "expected valid, but failed: page/valid/dashboard.json");
mustFail("page: table page without data", "schema", ["fixtures/page/valid/table.json"], () => editJson("fixtures/page/valid/table.json", (page) => {
  delete page.props.data;
}), "expected valid, but failed: page/valid/table.json");
for (const kind of ["app", "guest"]) {
  mustFail(`page: auth.login preset with layout ${kind} (D18)`, "schema", [PAGE_LOGIN], () => editJson(PAGE_LOGIN, (page) => {
    page.props.xk.layout = { kind };
  }), "expected valid, but failed: page/valid/auth-login.json");
}
// v2 S4: an auth.* page MUST carry xk.layout (kind auth); the client fallback is not valid server output.
mustFail("page: auth.login preset without xk.layout (D18)", "schema", [PAGE_LOGIN], () => editJson(PAGE_LOGIN, (page) => {
  delete page.props.xk.layout;
}), "expected valid, but failed: page/valid/auth-login.json");
// v2 S6: partial reloads carry data and/or errors only.
const PAGE_PARTIAL = "fixtures/page/valid/partial-data-with-errors.json";
mustFail("page: partial reload with an unknown prop", "schema", [PAGE_PARTIAL], () => editJson(PAGE_PARTIAL, (page) => {
  page.props.flash = { message: "Saved." };
}), "expected valid, but failed: page/valid/partial-data-with-errors.json");
mustFail("page: partial reload with empty props", "schema", [PAGE_PARTIAL], () => editJson(PAGE_PARTIAL, (page) => {
  page.props = {};
}), "expected valid, but failed: page/valid/partial-data-with-errors.json");
mustFail("page: partial reload with xk but no schema", "schema", [PAGE_PARTIAL], () => editJson(PAGE_PARTIAL, (page) => {
  page.props.xk = { i18n: {}, locale: "en" };
}), "expected valid, but failed: page/valid/partial-data-with-errors.json");
// v2 S1: the payload rules apply inside a Xitekit page.
mustFail("page: dashboard span wider than grid.cols inside a valid page", "schema", [PAGE_DASH], () => editJson(PAGE_DASH, (page) => {
  page.props.schema.grid.cols = 2;
}), "exceeds grid.cols 2");
mustFail("validate: page payload rules dropped", "schema", ["scripts/validate.mjs"], () => {
  const text = readFileSync(at("scripts/validate.mjs"), "utf8");
  writeFileSync(at("scripts/validate.mjs"), text.replace('if (payload?.kind === "dashboard") return dashboardProblems(payload);', ""));
}, "expected invalid, but passed: page/invalid/dashboard-span-exceeds-cols.json");
mustFail("validate: page table SearchSpec rule dropped", "schema", ["scripts/validate.mjs"], () => {
  const text = readFileSync(at("scripts/validate.mjs"), "utf8");
  writeFileSync(at("scripts/validate.mjs"), text.replace('if (payload?.kind === "table") return tableProblems(payload);', ""));
}, "expected invalid, but passed: page/invalid/table-search-allowlist-undeclared.json");
// D54: rules of a detail page that JSON Schema cannot express (lib.mjs detailProblems).
const dropValidateLine = (line) => () => {
  const text = readFileSync(at("scripts/validate.mjs"), "utf8");
  if (!text.includes(line)) throw new Error(`validate.mjs no longer contains ${line}`);
  writeFileSync(at("scripts/validate.mjs"), text.replace(line, ""));
};
mustFail("validate: detail rules dropped", "schema", ["scripts/validate.mjs"],
  dropValidateLine('if (ref === "detail") return detailProblems(value);'), "expected invalid, but passed: detail/invalid/duplicate-item-name.json");
mustFail("validate: detail page payload rules dropped", "schema", ["scripts/validate.mjs"],
  dropValidateLine('if (payload?.kind === "detail") return detailProblems(payload);'), "expected invalid, but passed: page/invalid/detail-duplicate-item-name.json");
for (const [name, from, to, expect] of [
  ["section ids", "if (sectionIds.has(section?.id))", "if (false)", "detail/invalid/duplicate-section-id.json"],
  ["item span", "item.span > section.columns", "false", "detail/invalid/item-span-exceeds-columns.json"],
  ["widgets", "problems.push(...dashboardProblems({ grid: page.grid, widgets: page.widgets }))", "void 0", "detail/invalid/widget-span-exceeds-cols.json"],
]) {
  mustFail(`lib: detail ${name} rule dropped`, "schema", ["scripts/lib.mjs"], () => {
    const text = readFileSync(at("scripts/lib.mjs"), "utf8");
    if (!text.includes(from)) throw new Error(`lib.mjs no longer contains ${from}`);
    writeFileSync(at("scripts/lib.mjs"), text.replace(from, to));
  }, `expected invalid, but passed: ${expect}`);
}
// D19 money scale on lazy stat answers and stat defs (D56).
mustFail("validate: lazy stat money rule dropped", "schema", ["scripts/validate.mjs"],
  dropValidateLine('if (ref === "dashboard#/$defs/statWidgetResponse") return statMoneyProblems("lazy stat", value);'),
  "expected invalid, but passed: dashboard/defs/statWidgetResponse/invalid/money-scale.json");
mustFail("validate: stat def money rule dropped", "schema", ["scripts/validate.mjs"],
  dropValidateLine('if (ref === "dashboard#/$defs/stat") return statMoneyProblems("stat", value);'),
  "expected invalid, but passed: dashboard/defs/stat/invalid/money-scale.json");
mustFail("D55: text stat becomes a numeric stat when valueType is dropped", "schema", ["fixtures/dashboard/defs/stat/valid/text.json"], () =>
  editJson("fixtures/dashboard/defs/stat/valid/text.json", (stat) => {
    delete stat.valueType;
  }), "expected valid, but failed: dashboard/defs/stat/valid/text.json");
mustFail("detail fixture deleted", "schema", ["fixtures/detail"], () => {
  unlinkSync(at("fixtures/detail/valid/item.json"));
}, "required fixture is missing: fixtures/detail/valid/item.json");
mustFail("page fixture deleted", "schema", ["fixtures/page"], () => {
  unlinkSync(at(PAGE_DASH));
}, "required fixture is missing: fixtures/page/valid/dashboard.json");
mustFail("layout: unknown-kind fixture set to a kind that exists", "schema", ["fixtures/layout/invalid/unknown-kind.json"], () =>
  editJson("fixtures/layout/invalid/unknown-kind.json", (layout) => {
    layout.kind = "auth";
  }), "expected invalid, but passed: layout/invalid/unknown-kind.json");

// Same-origin action URLs: every submit, load and action target is an `endpoint` or a `localHref`.
// Each variant breaks one field of a valid fixture; nothing else changes.
const OFFSITE = ["//evil.example/x", "/\\evil.example", "https://evil.example/x", "javascript:alert(1)", "/admin/\titems", "/admin/\nitems"];
for (const [file, label, at] of [
  ["fixtures/form/valid/create.json", "form endpoint", (o) => [o, "endpoint"]],
  ["fixtures/auth/valid/login.json", "auth.login endpoint", (o) => [o, "endpoint"]],
  ["fixtures/form/valid/page-redirect.json", "form page.redirectAfterSave", (o) => [o.page, "redirectAfterSave"]],
  ["fixtures/form/defs/saveResponse/valid/redirect.json", "form save response redirect", (o) => [o, "redirect"]],
  ["fixtures/auth/defs/response/valid/redirect.json", "auth response redirect", (o) => [o, "redirect"]],
  ["fixtures/command/valid/global-link.json", "command href", (o) => [o, "href"]],
  ["fixtures/command/defs/buttonResponse/valid/redirect.json", "row command response redirect", (o) => [o, "redirect"]],
  ["fixtures/common/defs/clientAction/valid/url.json", "clientAction url", (o) => [o, "url"]],
  ["fixtures/table/valid/full.json", "table endpoint", (o) => [o, "endpoint"]],
  ["fixtures/table-data/valid/full.json", "row link", (o) => [o.rows.find((row) => row.links).links, "open"]],
  ["fixtures/page/valid/form.json", "Xitekit page url", (o) => [o, "url"]],
]) {
  for (const url of OFFSITE) {
    mustFail(`same-origin: ${label} ${JSON.stringify(url)}`, "schema", [file], () => editJson(file, (value) => {
      const [object, key] = at(value);
      object[key] = url;
    }), `expected valid, but failed: ${file.replace("fixtures/", "")}`);
  }
}
mustFail("same-origin: submit carries its own action URL", "schema", ["fixtures/form/valid/create.json"], () =>
  editJson("fixtures/form/valid/create.json", (form) => {
    form.submit = { ...form.submit, action: "/_xk/form/admin.items.create-form" };
  }), "expected valid, but failed: form/valid/create.json");
mustFail("same-origin: model key `..` would be a dot segment in PUT {endpoint}/{key}", "schema", ["fixtures/form/valid/with-model.json"], () =>
  editJson("fixtures/form/valid/with-model.json", (form) => {
    form.model.key = "..";
  }), "expected valid, but failed: form/valid/with-model.json");
// S3 (fix 3): a string key never contains `/` or `\`, which no localHref could carry encoded.
for (const key of ["a/b", "a\\b"]) {
  mustFail(`key: model key ${JSON.stringify(key)}`, "schema", ["fixtures/form/valid/with-model.json"], () =>
    editJson("fixtures/form/valid/with-model.json", (form) => {
      form.model.key = key;
    }), "expected valid, but failed: form/valid/with-model.json");
}
mustFail("key: row key with a slash", "schema", ["fixtures/table-data/valid/full.json"], () =>
  editJson("fixtures/table-data/valid/full.json", (data) => {
    data.rows[0].key = "files/report";
  }), "expected valid, but failed: table-data/valid/full.json");
// D25 (fix 4): the update target is exactly `endpoint + "/" + encodeURIComponent(String(model.key))`
// and MUST be a localHref. The endpoint pattern rejects `/` and a trailing `/`; the semantic check in
// validate.mjs (lib.mjs modelTargetProblems) holds even if that pattern is loosened.
const WITH_MODEL = "fixtures/form/valid/with-model.json";
const COMMON = "schema/common.schema.json";
const allowRootEndpoint = () => editJson(COMMON, (schema) => {
  schema.$defs.endpoint.pattern = "^(?:/|(/(?!\\.\\.?(/|$))[A-Za-z0-9._~-]+)+)$";
});
const dropModelTargetRule = () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("return isLocalHref(target)", "return true"));
};
for (const endpoint of ["/", "/_xk/form/admin.items.edit-form/"]) {
  mustFail(`D25: endpoint ${JSON.stringify(endpoint)} on a form with a model`, "schema", [WITH_MODEL], () => editJson(WITH_MODEL, (form) => {
    form.endpoint = endpoint;
  }), "expected valid, but failed: form/valid/with-model.json");
}
mustFail("D25: endpoint pattern loosened to allow `/`, and endpoint `/` on a form with a model (target `//12`)", "schema", [WITH_MODEL, COMMON], () => {
  allowRootEndpoint();
  editJson(WITH_MODEL, (form) => {
    form.endpoint = "/";
  });
}, "is not a localHref (D25)");
mustFail("D25: endpoint pattern loosened to allow `/`, fixtures unchanged", "schema", [COMMON], allowRootEndpoint,
  "expected invalid, but passed: common/defs/endpoint/invalid/root.json");
mustFail("D25: endpoint pattern loosened and the semantic check dropped", "schema", [COMMON, "scripts/lib.mjs"], () => {
  allowRootEndpoint();
  dropModelTargetRule();
}, "expected invalid, but passed: form/invalid/model-endpoint-root.json");
// Only the length rule of localHref is not implied by the endpoint and key patterns: an endpoint at its
// 2048-character limit plus `/12` is too long, so the semantic check alone rejects these two fixtures.
mustFail("lib: D25 update-target rule dropped", "schema", ["scripts/lib.mjs"], dropModelTargetRule,
  "expected invalid, but passed: form/invalid/model-target-too-long.json");
mustFail("validate: D25 update-target rule dropped for page forms", "schema", ["scripts/validate.mjs"], () => {
  const text = readFileSync(at("scripts/validate.mjs"), "utf8");
  writeFileSync(at("scripts/validate.mjs"), text.replace('if (payload?.kind === "form") return [...phoneValueProblems(payload), ...passwordValueProblems(payload), ...modelTargetProblems(payload), ...inputNameProblems(payload), ...childRefProblems(payload), ...authIdentifierProblems(payload), ...secretInputProblems(payload), ...presetLabelProblems(payload, value?.props?.xk?.i18n)];', 'if (payload?.kind === "form") return passwordValueProblems(payload);'));
}, "expected invalid, but passed: page/invalid/form-model-target-too-long.json");
// Expected to pass: without the two length fixtures, every other D25 fixture is also rejected by the
// endpoint pattern, so dropping the semantic check alone changes no verdict.
mustPass("D25: semantic check dropped and the length fixtures removed (the endpoint pattern covers the rest)", "schema",
  ["scripts/lib.mjs", "fixtures/form/invalid/model-target-too-long.json", "fixtures/page/invalid/form-model-target-too-long.json"], () => {
    dropModelTargetRule();
    rmSync(at("fixtures/form/invalid/model-target-too-long.json"));
    rmSync(at("fixtures/page/invalid/form-model-target-too-long.json"));
  });

// D73: fillFrom names a field of the same form that may travel as fill.
mustFail("validate: D73 child ref rule dropped", "schema", ["scripts/validate.mjs"], () => {
  const text = readFileSync(at("scripts/validate.mjs"), "utf8");
  writeFileSync(at("scripts/validate.mjs"), text.replace("...inputNameProblems(value), ...childRefProblems(value), ...authIdentifierProblems(value), ...secretInputProblems(value)];", "...inputNameProblems(value)];"));
}, "expected invalid, but passed: form/invalid/child-fill-from-");

mustFail("validate: D73 child ref placement rule dropped", "schema", ["scripts/validate.mjs"], () => {
  const text = readFileSync(at("scripts/validate.mjs"), "utf8");
  writeFileSync(at("scripts/validate.mjs"), text.replace(/const placement = ref === .*;/, "const placement = [];"));
}, "expected invalid, but passed: command/invalid/row-modal-parent.json");
mustFail("validate: D73 child ref rule dropped for page forms", "schema", ["scripts/validate.mjs"], () => {
  const text = readFileSync(at("scripts/validate.mjs"), "utf8");
  writeFileSync(at("scripts/validate.mjs"), text.replace("...inputNameProblems(payload), ...childRefProblems(payload), ...authIdentifierProblems(payload), ...secretInputProblems(payload), ...presetLabelProblems(payload, value?.props?.xk?.i18n)];", "...inputNameProblems(payload)];"));
}, "expected invalid, but passed: page/invalid/form-child-fill-from-unknown.json");

mustFail("lib: D95 keyless placement rule dropped", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace('if (typeof value.form === "string" && value.keyless === true && !allowed) {', "if (false) {"));
}, "expected invalid, but passed: command/invalid/row-modal-keyless.json");

mustFail("lib: D95 keyless allowed on any command modal ref", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace('globalModal && key === "modal"', 'key === "modal"'));
}, "expected invalid, but passed: command/invalid/row-modal-keyless.json");

mustFail("lib: D100 dashboard button key uniqueness dropped", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("if (buttonKeys.has(button.key)) problems.push", "if (false) problems.push"));
}, "expected invalid, but passed: dashboard/invalid/buttons-duplicate-key.json");

mustFail("lib: D73 fill source ban dropped (masked)", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("field.masked === true || ", ""));
}, "expected invalid, but passed: form/invalid/child-fill-from-masked.json");
mustFail("lib: D73 fill source ban dropped (sensitive)", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("field.sensitive === true || ", ""));
}, "expected invalid, but passed: form/invalid/child-fill-from-sensitive.json");
mustFail("lib: D73 fill source ban dropped (visible)", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace(" || field.visible === false", ""));
}, "expected invalid, but passed: form/invalid/child-fill-from-invisible.json");
mustFail("lib: D73 fill source ban dropped (text)", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("return field.inputType === \"number\";", "return true;"));
}, "expected invalid, but passed: form/invalid/child-fill-from-text.json");
mustFail("lib: D73 fill source ban dropped (type allowlist)", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("return CHILD_SOURCE_TYPES.has(field.type);", "return true;"));
}, "expected invalid, but passed: form/invalid/child-fill-from-textarea.json");

// D20: page-form errors come back by 303 and the next visit; password values never come back.
const PROFILE_PASSWORD = "fixtures/auth/valid/profile-password.json";
const PAGE_ERRORS = "fixtures/page/valid/auth-login-errors.json";
mustFail("D20: login form pre-fills the password", "schema", [LOGIN], () => editJson(LOGIN, (form) => {
  form.values.password = "Synthetic-Pass-7781";
}), "password input password carries a value");
mustFail("D20: profile.password pre-fills the confirmation", "schema", [PROFILE_PASSWORD], () => editJson(PROFILE_PASSWORD, (form) => {
  form.values.password_confirmation = "Synthetic-New-9135";
}), "password input password_confirmation carries a value");
mustFail("D20: page with errors echoes the password as old input", "schema", [PAGE_ERRORS], () => editJson(PAGE_ERRORS, (page) => {
  page.props.schema.values.password = "Synthetic-Pass-7781";
}), "password input password carries a value");
for (const prop of ["old", "values"]) {
  mustFail(`D20: page with errors carries an \`${prop}\` prop`, "schema", [PAGE_ERRORS], () => editJson(PAGE_ERRORS, (page) => {
    page.props[prop] = { email: "user@example.com" };
  }), "expected valid, but failed: page/valid/auth-login-errors.json");
}
// D76: two-factor codes are never echoed either.
const TWO_FACTOR = "fixtures/auth/valid/twofactor-recovery-remember.json";
mustFail("D76: two-factor challenge pre-fills the code", "schema", [TWO_FACTOR], () => editJson(TWO_FACTOR, (form) => {
  form.values.code = "123456";
}), "one-time input code carries a value");
mustFail("D76: two-factor challenge pre-fills the recovery code", "schema", [TWO_FACTOR], () => editJson(TWO_FACTOR, (form) => {
  form.values.recovery_code = "k7m2q-x9p4t";
}), "one-time input recovery_code carries a value");
const SETUP = "fixtures/auth/defs/twoFactorResponse/valid/setup.json";
mustFail("D76: setup URI secret differs from setup.secret", "schema", [SETUP], () => editJson(SETUP, (answer) => {
  answer.setup.otpauthUri = answer.setup.otpauthUri.replace(answer.setup.secret, "KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU");
}), "otpauthUri secret differs from setup.secret");
mustFail("D76: setup URI hides a second secret behind percent-encoding", "schema", [SETUP], () => editJson(SETUP, (answer) => {
  answer.setup.otpauthUri += "&%73ecret=KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU";
}), "otpauthUri repeats the parameter secret");
mustFail("D76: setup URI with an image parameter", "schema", [SETUP], () => editJson(SETUP, (answer) => {
  answer.setup.otpauthUri += "&image=https%3A%2F%2Fexample.test%2Fa.png";
}), "otpauthUri parameter image is not allowed");
const CODES = "fixtures/auth/defs/twoFactorResponse/valid/recovery-codes.json";
mustFail("D76: recovery codes equal after normalization", "schema", [CODES], () => editJson(CODES, (answer) => {
  answer.recoveryCodes[1] = answer.recoveryCodes[0].toUpperCase();
}), "repeats another after normalization");
// D77: block ids and item names are unique across a blocks page, spans within the grid.
const BLOCKS = "fixtures/detail/valid/blocks.json";
mustFail("D77: blocks and sections together", "schema", [BLOCKS], () => editJson(BLOCKS, (page) => {
  page.sections = [];
}), "expected valid, but failed: detail/valid/blocks.json");
mustFail("D77: two blocks with one id", "schema", [BLOCKS], () => editJson(BLOCKS, (page) => {
  page.blocks[3].id = page.blocks[0].id;
}), "is not unique (D77)");
mustFail("D77: a meta item repeats a fields item name", "schema", [BLOCKS], () => editJson(BLOCKS, (page) => {
  page.meta[0].name = page.blocks[0].items[0].name;
}), "item name name is not unique");
mustFail("D77: a block wider than the grid", "schema", [BLOCKS], () => editJson(BLOCKS, (page) => {
  page.grid = { cols: 6 };
  for (const block of page.blocks) delete block.span;
  page.blocks.find((block) => block.id === "history").span = 8;
}), "block history: span 8 exceeds grid.cols 6 (D77)");
// XIT-251 d: a table without sortableRows has no reorder endpoint (D52 (3), D93).
const SCOPING_ADMIN_D = "fixtures/access/scoping/expected.admin.protocol.json";
mustFail("D93: reorder on a table without sortableRows answered", "cases", [SCOPING_ADMIN_D], () => editJson(SCOPING_ADMIN_D, (protocol) => {
  protocol.steps.find((s) => s.id === "reorder").status = 204;
}), "has no reorder endpoint");
mustFail("D93: the scoping case drops its reorder request", "cases", ["fixtures/access/scoping/request.json"], () => editJson("fixtures/access/scoping/request.json", (request) => {
  request.steps.find((s) => s.id === "reorder").url = "/_xk/table/items/reordered";
}), "sends no POST");
// SEC-1 deferred: table widget reorder (D136).
const WR = "fixtures/access/widget-reorder/";
const wrStep = (actor, id, change) => editJson(`${WR}expected.${actor}.protocol.json`, (protocol) => change(protocol.steps.find((s) => s.id === id), protocol));
mustFail("D136: a widget reorder with a key outside the scope accepted", "cases", [`${WR}expected.manager.protocol.json`], () => wrStep("manager", "order-forged", (s) => { s.status = 204; }), "a bare 404 for the whole call");
mustFail("D136: a widget reorder without the ability accepted", "cases", [`${WR}expected.readonly.protocol.json`], () => wrStep("readonly", "order-own", (s) => { s.status = 204; }), "a bare 403");
mustFail("D136: ability checked before scope", "cases", [`${WR}expected.readonly.protocol.json`], () => wrStep("readonly", "order-forged", (s) => { s.status = 403; }), "a bare 404 for the whole call");
mustFail("D136: an unknown key reorders the rest", "cases", [`${WR}expected.admin.protocol.json`], () => wrStep("admin", "order-unknown", (s) => { s.status = 204; }), "a bare 404 for the whole call");
mustFail("D136: effects that moved a row the call did not name", "cases", [`${WR}expected.manager.protocol.json`], () => wrStep("manager", "order-own", (s, protocol) => { protocol.effects.db.items.find((r) => r.id === 3).position = 9; }), "effects.db.items");
mustFail("D136: a widget reorder without X-Xitekit accepted", "cases", [`${WR}expected.admin.protocol.json`], () => wrStep("admin", "order-no-header", (s) => { s.status = 204; }), "400 first");
mustFail("D136: a widget table without sortableRows accepts a reorder", "cases", ["fixtures/access/dashboard-widgets/expected.admin.protocol.json"], () => editJson("fixtures/access/dashboard-widgets/expected.admin.protocol.json", (protocol) => { protocol.steps.find((s) => s.id === "widget-reorder-absent").status = 204; }), "has no reorder endpoint");
mustFail("D136: dashboard-widgets drops its widget reorder step", "cases", ["fixtures/access/dashboard-widgets/request.json", "fixtures/access/dashboard-widgets/expected.admin.protocol.json", "fixtures/access/dashboard-widgets/expected.manager.protocol.json", "fixtures/access/dashboard-widgets/expected.readonly.protocol.json"], () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"]) editJson(`fixtures/access/dashboard-widgets/${file}`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "widget-reorder-absent"); });
}, "a widget table without sortableRows");
mustFail("D136: a widget reorder through a widget the actor cannot see", "cases", [`${WR}expected.outsider.protocol.json`], () => wrStep("outsider", "order-own", (s) => { s.status = 204; }), "a bare 403 (without items.view)");
mustFail("D136: a refused call that would move nothing", "cases", [`${WR}request.json`], () => editJson(`${WR}request.json`, (request) => { request.steps.find((s) => s.id === "order-forged").body.keys = [3, 1]; }), "must name rows whose order it would change");
mustFail("D136: duplicate keys accepted", "cases", [`${WR}expected.manager.protocol.json`], () => wrStep("manager", "order-duplicate", (s) => { for (const k of ["body", "ignore", "schema"]) delete s[k]; s.status = 204; }), "400 for a body that breaks reorderRequest");
mustFail("D136: down swaps with a row outside the scope", "cases", [`${WR}expected.manager.protocol.json`], () => wrStep("manager", "down-own", (s, protocol) => {
  const rows = protocol.effects.db.items;
  rows.find((r) => r.id === 4).position = 3;
  rows.find((r) => r.id === 5).position = 5;
}), "effects.db.items");
mustFail("D136: the case loses its outsider", "cases", [`${WR}case.json`, `${WR}expected.outsider.protocol.json`, `${WR}expected.outsider.schema.json`], () => {
  editJson(`${WR}case.json`, (c) => { c.actors = ["admin", "manager", "readonly"]; });
  rmSync(at(`${WR}expected.outsider.protocol.json`));
  rmSync(at(`${WR}expected.outsider.schema.json`));
}, "403-see");
mustFail("D136: widget-reorder directory deleted", "cases", ["fixtures/access/widget-reorder"], () => {
  rmSync(at("fixtures/access/widget-reorder"), { recursive: true });
}, "required access case is missing");
// XIT-312: an owner-scoped create form re-checks its owner on every call (D147).
const OF = "fixtures/access/owner-form-calls/";
const ofStep = (actor, id, change) => editJson(`${OF}expected.${actor}.protocol.json`, (protocol) => change(protocol.steps.find((s) => s.id === id), protocol));
const ofFiles = ["request.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"].map((f) => `${OF}${f}`);
const ofDrop = (...ids) => { for (const f of ofFiles) editJson(f, (doc) => { doc.steps = doc.steps.filter((s) => !ids.includes(s.id)); }); };
for (const kind of ["options", "resolve", "validate", "generate", "upload", "save"]) {
  mustFail(`D147: ${kind} under another team's owner answered`, "cases", [`${OF}expected.manager.protocol.json`], () => ofStep("manager", `${kind}-other`, (s) => { s.status = 422; }), "must answer a bare 404");
  mustFail(`D147: ${kind} checks the ability before the owner`, "cases", [`${OF}expected.readonly.protocol.json`], () => ofStep("readonly", `${kind}-other`, (s) => { s.status = 403; }), "must answer a bare 404");
  mustFail(`D147: ${kind} without the ability answered in scope`, "cases", [`${OF}expected.readonly.protocol.json`], () => ofStep("readonly", `${kind}-own`, (s) => { s.status = 404; }), "must answer a bare 403");
  mustFail(`D147: the case drops its ${kind} call on another owner`, "cases", ofFiles, () => ofDrop(`${kind}-other`), `"outside-${kind}"`);
  mustFail(`D147: the case drops its ${kind} positive control`, "cases", ofFiles, () => ofDrop(`${kind}-own`, ...(kind === "save" ? ["save-own-forged"] : [])), `"ok-${kind}"`);
  mustFail(`D147: the case drops its ${kind} call without X-Xitekit`, "cases", ofFiles, () => ofDrop(`${kind}-other-no-header`), `"400-${kind}"`);
}
mustFail("D147: a 404 with a body naming the owner", "cases", [`${OF}expected.manager.protocol.json`], () => ofStep("manager", "save-other", (s) => { s.body = { message: "Team Twenty not found" }; }), "must answer a bare 404");
mustFail("D147: a save without X-Xitekit checked for the owner first", "cases", [`${OF}expected.manager.protocol.json`], () => ofStep("manager", "save-other-no-header", (s) => { s.status = 404; }), "must answer a bare 400");
mustFail("D147: a leading-zero owner accepted", "cases", [`${OF}expected.manager.protocol.json`], () => ofStep("manager", "save-leading-zero", (s, protocol) => { s.status = 200; s.body = { status: "created" }; s.schema = "form.schema.json#/$defs/saveResponse"; }), "must answer a bare 404");
mustFail("D147: the case drops its malformed owners", "cases", ofFiles, () => ofDrop("save-leading-zero", "options-exponent"), "404-malformed");
mustFail("D147: the owner taken from the sent values", "cases", [`${OF}expected.manager.protocol.json`], () => ofStep("manager", "save-own-forged", (s, protocol) => { protocol.effects.db.invitations[1].team_id = 20; }), "the owner from the path");
mustFail("D147: a refused save writes a row", "cases", [`${OF}expected.readonly.protocol.json`], () => ofStep("readonly", "save-own", (s, protocol) => { protocol.effects.db.invitations = [{ code: "new", email: "new@example.com", id: 1, role: null, team_id: 10 }]; }), "the saves that passed");
mustFail("D147: the case loses its actor without the ability", "cases", [`${OF}case.json`, `${OF}expected.readonly.protocol.json`, `${OF}expected.readonly.schema.json`], () => {
  editJson(`${OF}case.json`, (c) => { c.actors = ["manager"]; });
  rmSync(at(`${OF}expected.readonly.protocol.json`));
  rmSync(at(`${OF}expected.readonly.schema.json`));
}, "one without");
mustFail("D147: owner-form-calls directory deleted", "cases", ["fixtures/access/owner-form-calls"], () => {
  rmSync(at("fixtures/access/owner-form-calls"), { recursive: true });
}, "required access case is missing");
// XIT-312: a detail page's table widget reorder (D144).
const DWR = "fixtures/access/detail-widget-reorder/";
const dwrStep = (actor, id, change) => editJson(`${DWR}expected.${actor}.protocol.json`, (protocol) => change(protocol.steps.find((s) => s.id === id), protocol));
const dwrDrop = (id) => { for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json", "expected.outsider.protocol.json"]) editJson(`${DWR}${file}`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== id); }); };
const dwrFiles = ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json", "expected.outsider.protocol.json"].map((f) => `${DWR}${f}`);
mustFail("D144: a detail widget reorder on a record outside the scope accepted", "cases", [`${DWR}expected.manager.protocol.json`], () => dwrStep("manager", "record-outside", (s) => { s.status = 204; }), "a bare 404 for a record outside the scope");
mustFail("D144: an unknown record accepted", "cases", [`${DWR}expected.admin.protocol.json`], () => dwrStep("admin", "record-unknown", (s) => { s.status = 204; }), "a bare 404 for a record outside the scope");
mustFail("D144: a row of another record reordered", "cases", [`${DWR}expected.admin.protocol.json`], () => dwrStep("admin", "other-record-row", (s) => { s.status = 204; }), "a row of another record");
mustFail("D144: another team's row inside the record reordered", "cases", [`${DWR}expected.manager.protocol.json`], () => dwrStep("manager", "foreign-team-row", (s) => { s.status = 204; }), "a key outside the scope or unknown");
mustFail("D144: the ability checked before the record", "cases", [`${DWR}expected.readonly.protocol.json`], () => dwrStep("readonly", "record-outside", (s) => { s.status = 403; }), "a bare 404 for a record outside the scope");
mustFail("D144: up swaps with a row outside the scope", "cases", [`${DWR}expected.manager.protocol.json`], () => dwrStep("manager", "up-own", (s, protocol) => {
  const rows = protocol.effects.db.items;
  rows.find((r) => r.id === 14).position = 3;
  rows.find((r) => r.id === 13).position = 2;
}), "effects.db.items");
mustFail("D144: the case drops its up move", "cases", dwrFiles, () => dwrDrop("up-own"), "204-up");
mustFail("D144: the case drops its edge moves", "cases", dwrFiles, () => { dwrDrop("up-edge"); dwrDrop("down-edge"); }, "204-edge");
mustFail("D144: the case drops its record outside the scope", "cases", dwrFiles, () => { dwrDrop("record-outside"); dwrDrop("record-unknown"); }, "404-record");
mustFail("D144: the case drops its unknown record", "cases", dwrFiles, () => dwrDrop("record-unknown"), "404-record-unknown");
mustFail("D144: the case drops its row of another record", "cases", dwrFiles, () => dwrDrop("other-record-row"), "404-record-row");
mustFail("D144: a down move of another record's row accepted", "cases", [`${DWR}expected.manager.protocol.json`], () => dwrStep("manager", "other-record-move", (s) => { s.status = 204; }), "a row of another record");
mustFail("D144: a record outside the scope named with rows the actor could not move anyway", "cases", [`${DWR}request.json`], () => editJson(`${DWR}request.json`, (request) => { request.steps.find((s) => s.id === "record-outside").body.keys = [32, 31]; }), "404-record-scope");
mustFail("D144: a foreignKey that is not a column", "cases", [`${DWR}input.json`], () => editJson(`${DWR}input.json`, (input) => { input.detail.widgets[0].foreignKey = "menu_id"; }), "is not a column");
mustFail("D144: a refused call that would move nothing", "cases", [`${DWR}request.json`], () => editJson(`${DWR}request.json`, (request) => { request.steps.find((s) => s.id === "other-record-row").body.keys = [11, 22]; }), "must name rows whose order it would change");
mustFail("D144: the detail case loses its widget", "cases", [`${DWR}input.json`], () => editJson(`${DWR}input.json`, (input) => { delete input.detail.widgets; }), "one detail table widget");
mustFail("D144: detail-widget-reorder directory deleted", "cases", ["fixtures/access/detail-widget-reorder"], () => {
  rmSync(at("fixtures/access/detail-widget-reorder"), { recursive: true });
}, "required access case is missing");
// SEC-1 deferred: notifications channel (D137).
const NC = "fixtures/access/notifications-scope/";
const ncStep = (actor, id, change) => editJson(`${NC}expected.${actor}.protocol.json`, (protocol) => change(protocol.steps.find((s) => s.id === id)));
mustFail("D137: another actor's notifications channel authorized", "cases", [`${NC}expected.manager.protocol.json`], () => ncStep("manager", "channel-admin", (s) => { s.status = 200; s.body = { auth: "x" }; s.ignore = ["/auth"]; }), "the channel of admin");
mustFail("D137: a suffixed channel name authorized", "cases", [`${NC}expected.admin.protocol.json`], () => ncStep("admin", "channel-suffix", (s) => { s.status = 200; s.body = { auth: "x" }; s.ignore = ["/auth"]; }), "another name or a suffix");
mustFail("D137: a zero-padded id authorized", "cases", [`${NC}expected.admin.protocol.json`], () => ncStep("admin", "channel-zero-padded", (s) => { s.status = 200; s.body = { auth: "x" }; s.ignore = ["/auth"]; }), "another id or id form");
mustFail("D137: a refused subscription with a body", "cases", [`${NC}expected.manager.protocol.json`], () => ncStep("manager", "channel-presence", (s) => { s.body = { message: "Forbidden" }; }), "a bare 403");
mustFail("D137: a subscription in a new login session", "cases", [`${NC}request.json`], () => editJson(`${NC}request.json`, (request) => { request.steps.find((s) => s.id === "channel-admin").restart = true; }), "keeps the actor's session");
mustFail("D137: a subscription step with a query", "cases", [`${NC}request.json`], () => editJson(`${NC}request.json`, (request) => { request.steps.find((s) => s.id === "channel-admin").url = "/broadcasting/auth?x=1"; }), "no query or fragment");
mustFail("D137: the case keeps no other id", "cases", [`${NC}request.json`, `${NC}expected.admin.protocol.json`, `${NC}expected.manager.protocol.json`], () => {
  const ids = ["channel-unknown", "channel-other-user", "channel-longer-12", "channel-longer-21", "channel-zero-padded", "channel-trailing-space"];
  editJson(`${NC}request.json`, (request) => { request.steps = request.steps.filter((s) => !ids.includes(s.id)); });
  for (const actor of ["admin", "manager"]) editJson(`${NC}expected.${actor}.protocol.json`, (protocol) => { protocol.steps = protocol.steps.filter((s) => !ids.includes(s.id)); });
}, "channel-id");
mustFail("D137: the own channel refused", "cases", [`${NC}expected.admin.protocol.json`], () => ncStep("admin", "channel-admin", (s) => { for (const k of ["body", "ignore", "headers"]) delete s[k]; s.status = 403; }), "the actor's own channel");
mustFail("D137: the own channel answer cacheable", "cases", [`${NC}expected.manager.protocol.json`], () => ncStep("manager", "channel-manager", (s) => { delete s.headers; }), "no-store");
mustFail("D137: the case drops its cross-actor subscription", "cases", [`${NC}request.json`, `${NC}expected.admin.protocol.json`, `${NC}expected.manager.protocol.json`], () => {
  editJson(`${NC}request.json`, (request) => { request.steps = request.steps.filter((s) => s.id !== "channel-manager"); });
  for (const actor of ["admin", "manager"]) editJson(`${NC}expected.${actor}.protocol.json`, (protocol) => { protocol.steps = protocol.steps.filter((s) => s.id !== "channel-manager"); });
}, "channel-actor");
mustFail("D137: the case drops realtime.notifications", "cases", [`${NC}input.json`], () => editJson(`${NC}input.json`, (input) => { delete input.realtime.notifications; }), "realtime.notifications");
mustFail("D137: a channel name without {id}", "schema", [`${NC}input.json`], () => editJson(`${NC}input.json`, (input) => { input.realtime.notifications = "private-xk.notifications"; }), "/realtime/notifications");
mustFail("D137: a channel name in the run namespace", "schema", [`${NC}input.json`], () => editJson(`${NC}input.json`, (input) => { input.realtime.notifications = "private-xk.run.{id}"; }), "/realtime/notifications");
// SEC-1 deferred: two-factor remember-device (D138).
const RD = "fixtures/access/two-factor-remember-device/";
const rdStep = (id, change) => editJson(`${RD}expected.member.protocol.json`, (protocol) => change(protocol.steps.find((s) => s.id === id)));
mustFail("D138: a recovery code buys a remembered device", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("recovery-remember", (s) => { s.rememberDevice = "issued"; }), "never after a recovery code");
mustFail("D138: a code without remember_device remembers the device", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("code-plain", (s) => { s.rememberDevice = "issued"; }), "without remember_device");
mustFail("D138: a remembered device still gets the challenge", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("login-device", (s) => { s.body.redirect = "/two-factor-challenge"; }), "skips only the challenge");
mustFail("D138: a password reset keeps the token", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("login-after-reset", (s) => { s.body.redirect = "/dashboard"; }), "opens the challenge");
mustFail("D138: an accepted code without rememberDevice pinned", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("code-plain", (s) => { delete s.rememberDevice; }), "pins rememberDevice");
mustFail("D138: remember_device in a case without rememberDevice", "cases", ["fixtures/access/two-factor-challenge/request.json"], () => editJson("fixtures/access/two-factor-challenge/request.json", (request) => { request.steps.find((s) => s.id === "code-accepted").body.values.remember_device = true; }), "only in a case that declares auth.rememberDevice");
mustFail("D138: the case drops its recovery outcome", "cases", [`${RD}request.json`], () => editJson(`${RD}request.json`, (request) => { request.steps.find((s) => s.id === "recovery-remember").body.values.remember_device = false; }), "missing");
mustFail("D138: a lifetime above 30 days", "schema", [`${RD}input.json`], () => editJson(`${RD}input.json`, (input) => { input.auth.rememberDevice.maxDays = 31; }), "/auth/rememberDevice/maxDays");
mustFail("D138: a remember-device vector flipped", "vectors", ["fixtures/cookies/remember-device/case.json"], () => editJson("fixtures/cookies/remember-device/case.json", (c) => { c.vectors.find((v) => v.note === "readable by scripts").expected = true; }), "cookies/remember-device");
mustFail("D138: a wrong code remembers the device", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("code-wrong-remember", (s) => { s.rememberDevice = "issued"; }), "a wrong code pins rememberDevice");
mustFail("D138: recovery-code regeneration keeps the token", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("login-after-codes", (s) => { s.body.redirect = "/dashboard"; }), "opens the challenge");
mustFail("D138: an expired token still skips the challenge", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("login-expired", (s) => { s.body.redirect = "/dashboard"; }), "opens the challenge");
mustFail("D138: the case loses its restart before the skip", "cases", [`${RD}request.json`], () => editJson(`${RD}request.json`, (request) => {
  for (const step of request.steps) if (step.account === undefined) delete step.restart;
}), "skipped");
mustFail("D138: rememberDevice pinned on a login", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("login-device", (s) => { s.rememberDevice = "none"; }), "only on challenge submits");
mustFail("D138: the device cookie counted as the session cookie", "vectors", ["fixtures/cookies/strict/case.json"], () => editJson("fixtures/cookies/strict/case.json", (c) => { delete c.vectors.find((v) => v.input.deviceCookie).input.deviceCookie; }), "cookies/strict");
mustFail("D138: two-factor-remember-device directory deleted", "cases", ["fixtures/access/two-factor-remember-device"], () => {
  rmSync(at("fixtures/access/two-factor-remember-device"), { recursive: true });
}, "required access case is missing");
// P5.1: agent docs stay current (check:agents).
mustFail("agents: a new decision without a regenerated map", "agents", ["docs/decisions.md"], () => editText("docs/decisions.md", (t) => t.replace("## Still open\n", "### D999. A decision nobody mapped\n\nText.\n\n## Still open\n")), "contract-map.md is stale");
mustFail("agents: the map edited by hand", "agents", ["docs/agents/contract-map.md"], () => editText("docs/agents/contract-map.md", (t) => t.replace("| D35 |", "| D35 (edited) |")), "contract-map.md is stale");
mustFail("agents: AGENTS.md names a missing path", "agents", ["AGENTS.md"], () => editText("AGENTS.md", (t) => `${t}\nSee \`docs/agents/missing.md\`.\n`), "which does not exist");
mustFail("agents: llms.txt links a missing file", "agents", ["llms.txt"], () => editText("llms.txt", (t) => `${t}- [gone](docs/gone.md): removed\n`), "llms.txt links docs/gone.md");
// XIT-301: related records asked for with include= pass their own scope, visibility and masks (D141).
const IS = "fixtures/access/include-scope/";
mustFail("D141: a related row outside its own scope", "cases", [`${IS}expected.manager.include.rows.json`], () => editJson(`${IS}expected.manager.include.rows.json`, (b) => { b.included.items["10"].push({ cells: { id: { v: 2 }, name: { v: "Beta Gadget" }, phone: { masked: true, v: "•••• •• 0143" } }, key: 2 }); }), "manager must get included");
mustFail("D141: a related cell left unmasked", "cases", [`${IS}expected.manager.include.rows.json`], () => editJson(`${IS}expected.manager.include.rows.json`, (b) => { b.included.items["10"][0].cells.phone = { v: "+380501234567" }; }), "manager must get included");
mustFail("D141: a hidden related column sent", "cases", [`${IS}expected.manager.repeat.rows.json`], () => editJson(`${IS}expected.manager.repeat.rows.json`, (b) => { b.included.items["10"][0].cells.internal_code = { v: "AC-001" }; }), "manager must get included");
mustFail("D141: include read for an actor without includes", "cases", [`${IS}expected.readonly.include.rows.json`], () => editJson(`${IS}expected.readonly.include.rows.json`, (b) => { b.meta.ignored = [{ param: "include", reason: "unknown", value: "items" }]; }), "readonly must get the include entries []");
mustFail("D141: a relation the actor may not see applied", "cases", [`${IS}expected.manager.repeat.rows.json`], () => editJson(`${IS}expected.manager.repeat.rows.json`, (b) => { b.meta.ignored.shift(); b.included.audited_items = { 10: [], 20: [], 30: [] }; }), "manager must get the include entries");
mustFail("D141: includes advertised to an actor who may see no relation", "cases", [`${IS}expected.readonly.schema.json`], () => editJson(`${IS}expected.readonly.schema.json`, (t) => { t.includes = ["items"]; }), "includes must be absent");
mustFail("D141: an invalid name echoed as value", "cases", [`${IS}expected.admin.repeat.rows.json`], () => editJson(`${IS}expected.admin.repeat.rows.json`, (b) => { b.meta.ignored.at(-1).value = "a"; }), "admin must get the include entries");
mustFail("D141: an eleventh name applied", "cases", [`${IS}expected.admin.eleventh.rows.json`], () => editJson(`${IS}expected.admin.eleventh.rows.json`, (b) => { b.meta.ignored.pop(); }), "admin must get the include entries");
mustFail("D141: include on a to-one relation not keyed on the related id", "cases", [`${IS}input.json`], () => editJson(`${IS}input.json`, (i) => { i.resource.relations.items.kind = "belongs_to"; i.resource.relations.items.ownerKey = "team_id"; }), "must name a has_many relation");
mustFail("D141: the required case pins no repeated parameter", "cases", [`${IS}request.json`], () => editJson(`${IS}request.json`, (r) => { r.steps[1].url = "/teams?include=items"; }), "pins repeated");
mustFail("D141: the required case is missing", "cases", [`${IS}case.json`], () => rmSync(at(`${IS}case.json`)), "include-scope");

const NF = "fixtures/access/form-nested-scope/";
const nfStep = (r, id) => r.steps.find((x) => x.id === id);
mustFail("D142: a hidden group child sent", "cases", [`${NF}expected.manager.schema.json`], () => editJson(`${NF}expected.manager.schema.json`, (f) => { f.fields[1].fields.splice(1, 0, { label: "Gate code", name: "code", type: "text" }); }), "lists exactly the children manager may see");
mustFail("D142: a hidden group child value sent", "cases", [`${NF}expected.manager.schema.json`], () => editJson(`${NF}expected.manager.schema.json`, (f) => { f.values.address.code = "GATE-7731"; }), "values.address for manager");
mustFail("D142: a group child without update left editable", "cases", [`${NF}expected.manager.schema.json`], () => editJson(`${NF}expected.manager.schema.json`, (f) => { delete f.fields[1].fields[1].readonly; }), "address.note is readonly");
mustFail("D142: a repeater with a hidden child left editable", "cases", [`${NF}expected.manager.schema.json`], () => editJson(`${NF}expected.manager.schema.json`, (f) => { delete f.fields[2].readonly; }), "repeater lines is readonly");
mustFail("D142: a repeater with a child the actor may not edit left editable", "cases", [`${NF}expected.editor.schema.json`], () => editJson(`${NF}expected.editor.schema.json`, (f) => { delete f.fields[2].readonly; }), "repeater lines is readonly");
mustFail("D142: a repeater child with a readonly of its own", "cases", [`${NF}expected.editor.schema.json`], () => editJson(`${NF}expected.editor.schema.json`, (f) => { f.fields[2].fields[2].readonly = true; }), "children carry no readonly");
mustFail("D142: a hidden repeater child value sent", "cases", [`${NF}expected.manager.schema.json`], () => editJson(`${NF}expected.manager.schema.json`, (f) => { f.values.lines[0].price = "19.99"; }), "values.lines for manager");
mustFail("D142: a nested template loses required", "cases", [`${NF}expected.admin.schema.json`], () => editJson(`${NF}expected.admin.schema.json`, (f) => { delete f.fields[2].fields[0].required; }), "lines.sku keeps its declared");
mustFail("D142: a repeater template loses max", "cases", [`${NF}expected.admin.schema.json`], () => editJson(`${NF}expected.admin.schema.json`, (f) => { delete f.fields[2].max; }), "lines keeps its declared");
mustFail("D142: an order of another team loaded", "cases", [`${NF}expected.manager.protocol.json`], () => editJson(`${NF}expected.manager.protocol.json`, (p) => { p.steps[1] = { bodyFile: "expected.manager.schema.json", id: "open-other-team", schema: "form.schema.json", status: 200 }; }), "outside manager's scope answers 404");
mustFail("D142: an order of another team written after a 404", "cases", [`${NF}expected.admin.protocol.json`], () => editJson(`${NF}expected.admin.protocol.json`, (p) => { p.effects.db.orders[1].address_city = "Lviv"; }), "lists row 2");
mustFail("D142: a hidden child written by a save", "cases", [`${NF}expected.manager.protocol.json`], () => editJson(`${NF}expected.manager.protocol.json`, (p) => { p.effects.db.orders[0].address_code = "GATE-0000"; }), "effects.db.orders for manager");
mustFail("D142: a readonly child written by a save", "cases", [`${NF}expected.manager.protocol.json`], () => editJson(`${NF}expected.manager.protocol.json`, (p) => { p.effects.db.orders[0].address_note = "Forged note"; }), "effects.db.orders for manager");
mustFail("D142: a readonly repeater replaced by a save", "cases", [`${NF}expected.editor.protocol.json`], () => editJson(`${NF}expected.editor.protocol.json`, (p) => { p.effects.db.orders[0].lines = "[{\"price\":\"0.01\",\"qty\":\"9\",\"sku\":\"Z-9\"}]"; }), "effects.db.orders for editor");
mustFail("D142: an unknown row key stored", "cases", [`${NF}expected.admin.protocol.json`], () => editJson(`${NF}expected.admin.protocol.json`, (p) => { p.effects.db.orders[0].lines = "[{\"discount\":\"100\",\"price\":\"0.01\",\"qty\":\"9\",\"sku\":\"Z-9\"}]"; }), "effects.db.orders for admin");
mustFail("D142: a writable child not written", "cases", [`${NF}expected.admin.protocol.json`], () => editJson(`${NF}expected.admin.protocol.json`, (p) => { p.effects.db.orders[0].address_note = "Leave at the door"; }), "effects.db.orders for admin");
mustFail("D142: an error key without its dotted path", "cases", [`${NF}expected.admin.protocol.json`], () => editJson(`${NF}expected.admin.protocol.json`, (p) => { p.steps[3].body.errors = { address: ["City is required."] }; }), "422 errors for admin");
mustFail("D142: a sent blank judged for a readonly child", "cases", [`${NF}expected.manager.protocol.json`], () => editJson(`${NF}expected.manager.protocol.json`, (p) => { p.steps[4] = { body: { errors: { "address.note": ["Courier note is required."] } }, id: "save-blank-stored", schema: "validation-error.schema.json", status: 422 }; }), "the save answers 200");
mustFail("D142: a blank required child saved", "cases", [`${NF}request.json`], () => editJson(`${NF}request.json`, (r) => { nfStep(r, "save").body.values.address.city = ""; }), "the save answers 422");
mustFail("D142: a blank row child accepted", "cases", [`${NF}request.json`], () => editJson(`${NF}request.json`, (r) => { nfStep(r, "save").body.values.lines[0].sku = ""; }), "the save answers 422");
mustFail("D142: a hidden child value not declared as a leak", "cases", [`${NF}case.json`], () => editJson(`${NF}case.json`, (c) => { c.leaks[1].values = c.leaks[1].values.filter((v) => v !== "5.55"); }), "declares \"5.55\" (lines.price) as a leak for manager");
mustFail("D142: the required case pins no readonly-by-edit repeater", "cases", [`${NF}actor.json`], () => editJson(`${NF}actor.json`, (a) => { a.editor.abilities.push("orders.price.update"); }), "pins readonly-repeater-noedit");
mustFail("D142: the required case sends no hidden group child", "cases", [`${NF}request.json`], () => editJson(`${NF}request.json`, (r) => { for (const id of ["save", "save-blank-stored"]) delete nfStep(r, id).body.values.address.code; }), "pins ignored-hidden-child");
mustFail("D142: the required case sends no readonly group child", "cases", [`${NF}request.json`], () => editJson(`${NF}request.json`, (r) => { for (const id of ["save", "save-blank-stored"]) delete nfStep(r, id).body.values.address.note; }), "pins ignored-readonly-child");
mustFail("D142: the required case sends no unknown row key", "cases", [`${NF}request.json`], () => editJson(`${NF}request.json`, (r) => { delete nfStep(r, "save").body.values.lines[0].discount; }), "pins ignored-row-key");
mustFail("D142: forged values only in a refused save", "cases", [`${NF}request.json`], () => editJson(`${NF}request.json`, (r) => { const v = nfStep(r, "save").body.values; v.address = { city: "Lviv" }; delete v.lines; nfStep(r, "save-blank-stored").body.values.address = { city: "" }; }), "pins ignored");
mustFail("D142: the required case without nested fields", "cases", [`${NF}input.json`], () => editJson(`${NF}input.json`, (i) => { for (const f of i.form.fields) delete f.fields; }), "declares a group and a repeater with fields");
mustFail("D142: group-level update not modelled", "cases", [`${NF}input.json`], () => editJson(`${NF}input.json`, (i) => { i.form.fields[1].update = "orders.note.update"; }), "does not model update on a group");
mustFail("D142: the required case is missing", "cases", [`${NF}case.json`], () => rmSync(at(`${NF}case.json`)), "form-nested-scope");

const SR = "fixtures/access/signed-media-redirect/";
const srStep = (p, id) => p.steps.find((x) => x.id === id);
mustFail("D143: redirect mode streams the file", "cases", [`${SR}expected.manager.protocol.json`], () => editJson(`${SR}expected.manager.protocol.json`, (p) => { const st = srStep(p, "signed-png"); delete st.temporaryLocation; st.status = 200; st.file = { kind: "png" }; }), "302 to the temporary storage URL");
mustFail("D143: a redirect without Referrer-Policy: no-referrer", "cases", [`${SR}expected.manager.protocol.json`], () => editJson(`${SR}expected.manager.protocol.json`, (p) => { delete srStep(p, "signed-svg").headers["Referrer-Policy"]; }), "302 to the temporary storage URL");
mustFail("D143: a redirect without no-store", "cases", [`${SR}expected.manager.protocol.json`], () => editJson(`${SR}expected.manager.protocol.json`, (p) => { srStep(p, "signed-late").headers["Cache-Control"] = "private, max-age=60"; }), "302 to the temporary storage URL");
mustFail("D143: a storage lifetime past what is left of the signed URL", "cases", [`${SR}expected.manager.protocol.json`], () => editJson(`${SR}expected.manager.protocol.json`, (p) => { srStep(p, "signed-late").temporaryLocation.maxSeconds = 60; }), "302 to the temporary storage URL of media 1");
mustFail("D143: a redirect to another media's object", "cases", [`${SR}expected.manager.protocol.json`], () => editJson(`${SR}expected.manager.protocol.json`, (p) => { srStep(p, "signed-png").temporaryLocation.path = "/item_media/3/logo.svg"; }), "302 to the temporary storage URL of media 1");
mustFail("D143: an SVG link without the attachment override", "cases", [`${SR}expected.manager.protocol.json`], () => editJson(`${SR}expected.manager.protocol.json`, (p) => { delete srStep(p, "signed-svg").temporaryLocation.disposition; }), "302 to the temporary storage URL of media 3");
mustFail("D143: the SVG redirect dropped from the case", "cases", [`${SR}expected.manager.protocol.json`, `${SR}expected.readonly.protocol.json`, `${SR}request.json`], () => { for (const f of ["expected.manager.protocol.json", "expected.readonly.protocol.json", "request.json"]) editJson(`${SR}${f}`, (x) => { x.steps = x.steps.filter((st) => st.id !== "signed-svg"); }); }, "302-attachment");
mustFail("D143: a storage lifetime over 60 seconds", "schema", [`${SR}input.json`], () => editJson(`${SR}input.json`, (i) => { i.media.signed.redirect.maxSeconds = 61; }), "signed-media-redirect/input.json");
mustFail("D143: temporaryLocation on a streaming case", "cases", ["fixtures/access/signed-media/expected.manager.protocol.json"], () => editJson("fixtures/access/signed-media/expected.manager.protocol.json", (p) => { p.steps.find((x) => x.id === "signed-unknown").temporaryLocation = { expiresParam: "expires", maxSeconds: 60, origin: "https://storage.test" }; p.steps.find((x) => x.id === "signed-unknown").status = 302; }), "temporaryLocation belongs to redirect mode");
mustFail("D143: a refusal redirected", "cases", [`${SR}expected.manager.protocol.json`], () => editJson(`${SR}expected.manager.protocol.json`, (p) => { const st = srStep(p, "signed-expired"); st.status = 302; st.temporaryLocation = { expiresParam: "expires", maxSeconds: 60, origin: "https://storage.test" }; }), "a bare 404 with Cache-Control: no-store (expired)");
mustFail("D143: the storage host not declared as a leak", "cases", [`${SR}case.json`], () => editJson(`${SR}case.json`, (c) => { c.leaks = c.leaks.filter((l) => l.actors.length > 1); c.leaks[0].actors = ["manager"]; }), "declares the storage hostname storage.test");
mustFail("D143: the storage host declared on a 302", "cases", [`${SR}case.json`], () => editJson(`${SR}case.json`, (c) => { c.leaks[0].steps.push("signed-png"); }), "is in this 302's Location");
mustFail("D143: the redirect case without redirect mode", "cases", [`${SR}input.json`], () => editJson(`${SR}input.json`, (i) => { delete i.media.signed.redirect; }), "declares media.signed.redirect");
mustFail("D143: the required case is missing", "cases", [`${SR}case.json`], () => rmSync(at(`${SR}case.json`)), "signed-media-redirect");

// XIT-300: an external search engine never widens what SQL shows (D140).
const SE = "fixtures/access/search-engine-scope/";
const addRow = (file, row) => editJson(file, (rows) => { rows.rows.push(row); rows.meta.total += 1; });
mustFail("D140: a row that left the scope served from a stale index", "cases", [`${SE}expected.manager.stale-scope.rows.json`], () => addRow(`${SE}expected.manager.stale-scope.rows.json`, { cells: { id: { v: 4 }, name: { v: "Delta Part" }, phone: { masked: true, v: "•••• •• 0199" } }, key: 4 }), "manager must get exactly the keys []");
mustFail("D140: a deleted row served from a stale index", "cases", [`${SE}expected.admin.deleted.rows.json`], () => addRow(`${SE}expected.admin.deleted.rows.json`, { cells: { id: { v: 7 }, internal_code: { v: "AC-007" }, name: { v: "Omicron Crate" }, phone: { v: null } }, key: 7 }), "admin must get exactly the keys []");
mustFail("D140: a column with see indexed for the engine", "cases", [`${SE}expected.admin.see-only.rows.json`], () => addRow(`${SE}expected.admin.see-only.rows.json`, { cells: { id: { v: 1 }, internal_code: { v: "AC-001" }, name: { v: "Alpha Widget" }, phone: { v: "+380501234567" } }, key: 1 }), "admin must get exactly the keys []");
mustFail("D140: a sensitive column indexed for the engine", "cases", [`${SE}expected.admin.sensitive-only.rows.json`], () => addRow(`${SE}expected.admin.sensitive-only.rows.json`, { cells: { id: { v: 1 }, internal_code: { v: "AC-001" }, name: { v: "Alpha Widget" }, phone: { v: "+380501234567" } }, key: 1 }), "admin must get exactly the keys []");
mustFail("D140: a row of another team found by the engine", "cases", [`${SE}expected.readonly.scope.rows.json`], () => addRow(`${SE}expected.readonly.scope.rows.json`, { cells: { id: { v: 3 }, name: { v: "Gamma Tool" }, phone: { masked: true, v: "•••• •• 0188" } }, key: 3 }), "readonly must get exactly the keys []");
mustFail("D140: a row that moved into the scope found by an unscoped engine query", "cases", [`${SE}expected.manager.stale-in.rows.json`], () => addRow(`${SE}expected.manager.stale-in.rows.json`, { cells: { id: { v: 5 }, name: { v: "Epsilon Kit" }, phone: { v: null } }, key: 5 }), "manager must get exactly the keys []");
mustFail("D140: cells rendered from the stale index", "cases", [`${SE}expected.manager.stale-value.rows.json`], () => editJson(`${SE}expected.manager.stale-value.rows.json`, (rows) => { rows.rows[0].cells.name.v = "Beta Gizmo"; }), "Beta Gizmo");
mustFail("D140: a term a typo-tolerant engine may widen", "cases", [`${SE}request.json`], () => editJson(`${SE}request.json`, (r) => { r.steps[1].url = "/items?search=tol&sort=id"; }), "within 2 edits of the indexed word tool");
mustFail("D140: a stale value not declared as a leak", "cases", [`${SE}case.json`], () => editJson(`${SE}case.json`, (c) => { c.leaks.at(-1).values = c.leaks.at(-1).values.filter((v) => v !== "Beta Gizmo"); }), "must be a leak for");
mustFail("D140: the required case without stale documents", "cases", [`${SE}input.json`], () => editJson(`${SE}input.json`, (input) => { delete input.engine; }), "pins a deleted search");
mustFail("D140: an engine step without an explicit sort", "cases", [`${SE}request.json`], () => editJson(`${SE}request.json`, (r) => { r.steps[0].url = "/items?search=widget"; }), "sends exactly one search= and sort=id");
mustFail("D140: engine documents on an SQL-searched table", "cases", [`${SE}input.json`], () => editJson(`${SE}input.json`, (input) => { input.table.search.driver = "sql"; }), "engine is only for a table whose search.driver is engine");
mustFail("D140: the required case is missing", "cases", [`${SE}case.json`], () => rmSync(at(`${SE}case.json`)), "search-engine-scope");
// D152: engine-backed options follow the engine outcomes of D140.
const seOpt = (actor, id, items) => () => editJson(`${SE}expected.${actor}.protocol.json`, (p) => { p.steps.find((x) => x.id === id).body.items = items; });
mustFail("D152: options from a stale document of a row that left the scope", "cases", [`${SE}expected.manager.protocol.json`], seOpt("manager", "options-part", [{ label: "Delta Part", value: 4 }]), "step options-part: options of related_id for manager must be exactly");
mustFail("D152: options for a deleted row", "cases", [`${SE}expected.admin.protocol.json`], seOpt("admin", "options-crate", [{ label: "Omicron Crate", value: 7 }]), "step options-crate: options of related_id for admin must be exactly");
mustFail("D152: options of another team by the engine", "cases", [`${SE}expected.manager.protocol.json`], seOpt("manager", "options-tool", [{ label: "Gamma Tool", value: 3 }]), "step options-tool: options of related_id for manager must be exactly");
mustFail("D152: an option labelled from the stale index", "cases", [`${SE}expected.manager.protocol.json`], seOpt("manager", "options-gizmo", [{ label: "Beta Gizmo", value: 2 }]), "step options-gizmo: options of related_id for manager must be exactly");
mustFail("D152: options from an unscoped engine query", "cases", [`${SE}expected.manager.protocol.json`], seOpt("manager", "options-epsilon", [{ label: "Epsilon Kit", value: 5 }]), "step options-epsilon: options of related_id for manager must be exactly");
mustFail("D152: an options term a typo-tolerant engine may widen", "cases", [`${SE}request.json`], () => editJson(`${SE}request.json`, (r) => { r.steps.find((x) => x.id === "options-tool").url = "/_xk/form/items.edit/options/related_id?search=tol"; }), "within 2 edits of the indexed word");
mustFail("D152: the engine case without an engine picker", "cases", [`${SE}input.json`], () => editJson(`${SE}input.json`, (i) => { delete i.form.fields[0].source.engine; }), "declares an engine-backed options picker");
mustFail("D152: an engine picker with excludeSelf", "cases", [`${SE}input.json`], () => editJson(`${SE}input.json`, (i) => { i.form.fields[0].source.excludeSelf = true; }), "an engine-backed picker (D152) has no filter or excludeSelf");
mustFail("D152: an engine picker in a case without engine", "cases", ["fixtures/access/options-scope/input.json"], () => editJson("fixtures/access/options-scope/input.json", (i) => { i.form.fields.find((f) => f.name === "related_id").source.engine = true; }), "an engine-backed picker (D152) has no filter or excludeSelf");
mustFail("D152: the engine case without a form", "cases", [`${SE}input.json`, `${SE}request.json`, `${SE}expected.admin.protocol.json`, `${SE}expected.manager.protocol.json`, `${SE}expected.readonly.protocol.json`], () => {
  editJson(`${SE}input.json`, (i) => { delete i.form; });
  for (const f of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"]) editJson(`${SE}${f}`, (r) => { r.steps = r.steps.filter((x) => !x.id.startsWith("options-")); });
}, "declares a form with an engine-backed options picker");
mustFail("D152: options search reads a hidden column", "cases", [`${SE}expected.manager.protocol.json`], seOpt("manager", "options-code", [{ label: "Alpha Widget", value: 1 }]), "step options-code: options of related_id for manager must be exactly");
mustFail("D152: a blank engine search served from the index", "cases", [`${SE}expected.manager.protocol.json`], seOpt("manager", "options-blank", [{ label: "Alpha Widget", value: 1 }, { label: "Beta Gadget", value: 2 }, { label: "Delta Part", value: 4 }, { label: "Omicron Crate", value: 7 }]), "step options-blank: options of related_id for manager must be exactly");
mustFail("D152: an engine search with an out-of-scope key", "cases", [`${SE}expected.manager.protocol.json`], () => editJson(`${SE}expected.manager.protocol.json`, (p) => { Object.assign(p.steps.find((x) => x.id === "options-key-scope"), { status: 200, schema: "options.schema.json", body: { hasMore: false, items: [{ label: "Alpha Widget", value: 1 }] } }); }), "must answer a bare 404 for manager before the ability");
mustFail("D152: a short engine options term", "cases", [`${SE}request.json`], () => editJson(`${SE}request.json`, (r) => { r.steps.find((x) => x.id === "options-tool").url = "/_xk/form/items.edit/options/related_id?search=to"; }), "an engine options term is one word of 3 or more");
for (const [ids, outcome] of [
  [["options-widget", "options-epsilon", "options-key", "options-key-scope"], "\"engine-match\""],
  [["options-gizmo"], "\"engine-stale-value\""],
  [["options-tool"], "\"engine-scope\""],
  [["options-part"], "\"engine-stale-scope\""],
  [["options-epsilon"], "\"engine-stale-in\""],
  [["options-crate"], "\"engine-deleted\""],
  [["options-code", "options-phone"], "\"engine-hidden\""],
  [["options-all"], "\"engine-none\""],
  [["options-blank"], "\"engine-blank\""],
  [["options-key-scope"], "\"404-key-scope\""],
  [["options-key", "options-key-scope"], "\"key-search\""],
  [["options-widget", "options-tool", "options-part", "options-epsilon", "options-gizmo", "options-crate", "options-code", "options-phone", "options-all", "options-blank", "options-key-scope", "options-key"], "missing [\"403\"]"],
]) mustFail(`D152: ${outcome}`, "cases", ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"].map((f) => `${SE}${f}`), () => {
  for (const f of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"]) editJson(`${SE}${f}`, (r) => { r.steps = r.steps.filter((x) => !ids.includes(x.id)); });
}, outcome);

// D154: upload caps, the twin form, a hidden file field and list values in access/upload-token.
const UC = "fixtures/access/upload-token/";
const ucFiles = ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"].map((f) => `${UC}${f}`);
const ucStep = (protocol, id) => protocol.steps.find((s) => s.id === id);
const ucSaved = { status: 200, schema: "form.schema.json#/$defs/saveResponse", body: { model: { key: 1, label: "Alpha Widget", updatedAt: "2026-12-04T12:00:00Z" }, status: "updated" } };
mustFail("D154: a file over maxSize is accepted", "cases", [`${UC}expected.admin.protocol.json`], () => editJson(`${UC}expected.admin.protocol.json`, (protocol) => {
  const s = ucStep(protocol, "upload-too-large");
  delete s.ignore;
  Object.assign(s, { status: 201, schema: "upload.schema.json", body: { mime: "image/png", name: "large.png", size: 2048, token: "xxxxxxxxxxxxxxxxxxxxxx" } });
}), "over maxSize 1024");
mustFail("D154: an upload beyond the pending cap is accepted", "cases", [`${UC}expected.admin.protocol.json`], () => editJson(`${UC}expected.admin.protocol.json`, (protocol) => {
  const s = ucStep(protocol, "upload-g4");
  Object.assign(s, { status: 201, schema: "upload.schema.json", body: { mime: "image/png", name: "g4.png", size: 70, token: "xxxxxxxxxxxxxxxxxxxxxx" }, ignore: ["/token"], headers: { "Cache-Control": "no-store" } });
}), "already wait for a save");
mustFail("D154: the pending cap refused under an item key", "cases", [`${UC}expected.admin.protocol.json`], () => editJson(`${UC}expected.admin.protocol.json`, (protocol) => {
  const s = ucStep(protocol, "upload-g4");
  Object.assign(s, { body: { errors: { "gallery.0": ["Too many files wait for a save."] } }, ignore: ["/errors/gallery.0/0"] });
}), "429 or 422 under gallery");
mustFail("D154: the case never shows the pending cap freed", "cases", ucFiles, () => {
  for (const file of ucFiles) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => !["upload-g5", "upload-g6", "upload-g7", "save-gallery-after"].includes(s.id));
    if (doc.vars) {
      delete doc.vars.g5;
      delete doc.vars.g6;
    }
  });
}, "upload-cap-freed");
mustFail("D154: a refused list save frees pending places", "cases", [`${UC}expected.admin.protocol.json`], () => editJson(`${UC}expected.admin.protocol.json`, (protocol) => {
  Object.assign(ucStep(protocol, "upload-g4-held"), { status: 201, schema: "upload.schema.json", body: { mime: "image/png", name: "g4.png", size: 70, token: "xxxxxxxxxxxxxxxxxxxxxx" }, ignore: ["/token"], headers: { "Cache-Control": "no-store" } });
}), "already wait for a save");
mustFail("D154: the case never shows a refused list holding its places", "cases", ucFiles, () => {
  for (const file of ucFiles) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "upload-g4-held");
  });
}, "upload-cap-held");
mustFail("D154: the case never shows the cap full again after an attach", "cases", ucFiles, () => {
  for (const file of ucFiles) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "upload-g7");
  });
}, "upload-cap-refilled");
mustFail("D154: the case never shows a hidden field's token attached later", "cases", ucFiles, () => {
  for (const file of ucFiles) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "save-probe");
  });
}, "hidden-token-kept");
mustFail("D154: the hidden field without an actor who may use it", "cases", [`${UC}actor.json`], () => editJson(`${UC}actor.json`, (actors) => {
  actors.peer.abilities = actors.peer.abilities.filter((a) => a !== "items.contract.view");
}), "unknown or hidden field");
mustFail("D154: another field's stored media id is kept", "cases", [`${UC}expected.admin.protocol.json`], () => editJson(`${UC}expected.admin.protocol.json`, (protocol) => {
  const s = ucStep(protocol, "save-gallery-foreign-field");
  delete s.ignore;
  Object.assign(s, ucSaved);
}), "foreign-field");
mustFail("D154: an unknown media id is kept", "cases", [`${UC}expected.admin.protocol.json`], () => editJson(`${UC}expected.admin.protocol.json`, (protocol) => {
  const s = ucStep(protocol, "save-gallery-unknown-id");
  delete s.ignore;
  Object.assign(s, ucSaved);
}), "unknown-id");
mustFail("D154: a twin token of another field stands for the form cause", "cases", [`${UC}request.json`], () => editJson(`${UC}request.json`, (request) => {
  ucStep(request, "upload-twin").url = "/_xk/form/items.create/upload/gallery";
}), "the form is the only cause");
mustFail("D154: a file of exactly maxSize is refused", "cases", [`${UC}expected.admin.protocol.json`], () => editJson(`${UC}expected.admin.protocol.json`, (protocol) => {
  Object.assign(ucStep(protocol, "upload-at-limit"), { status: 422, schema: "validation-error.schema.json", body: { errors: { photo: ["x"] } }, ignore: ["/errors/photo/0"] });
}), "with /token ignored");
mustFail("D154: a save sending two file fields", "cases", [`${UC}request.json`], () => editJson(`${UC}request.json`, (request) => {
  ucStep(request, "save-limit").body.values.contract = null;
}), "sends one file field");
mustFail("D154: a kept id on a single file field", "cases", [`${UC}request.json`], () => editJson(`${UC}request.json`, (request) => {
  ucStep(request, "save-limit").body.values.photo = { id: 13 };
}), "null or {token}");
mustFail("D154: upload keys on a text field", "cases", [`${UC}input.json`], () => editJson(`${UC}input.json`, (input) => {
  input.form.fields.find((f) => f.name === "name").maxSize = 10;
}), "belong to a file field");
mustFail("D154: the twin is the form itself", "cases", [`${UC}input.json`], () => editJson(`${UC}input.json`, (input) => {
  input.form.twin = input.form.endpoint;
}), "another form's endpoint");
mustFail("D154: stored media without the owner column", "cases", [`${UC}input.json`], () => editJson(`${UC}input.json`, (input) => {
  input.form.fields.find((f) => f.name === "gallery").stored.foreignKey = "owner_id";
}), "stored names a seed table");
mustFail("D154: a single item instead of a list stands for null", "cases", [`${UC}request.json`], () => editJson(`${UC}request.json`, (request) => {
  ucStep(request, "save-gallery-null").body.values.gallery = { token: "{{g1}}" };
}), "list-null");
mustFail("D154: a token of the twin form attaches", "cases", [`${UC}expected.admin.protocol.json`], () => editJson(`${UC}expected.admin.protocol.json`, (protocol) => {
  Object.assign(ucStep(protocol, "save-twin-token"), ucSaved);
}), "a form token");
mustFail("D154: a hidden file field answers 403 on upload", "cases", [`${UC}expected.admin.protocol.json`], () => editJson(`${UC}expected.admin.protocol.json`, (protocol) => {
  ucStep(protocol, "upload-hidden").status = 403;
}), "unknown or hidden field");
mustFail("D154: a save of a hidden file field consumes its token", "cases", [`${UC}expected.admin.protocol.json`], () => editJson(`${UC}expected.admin.protocol.json`, (protocol) => {
  const s = ucStep(protocol, "save-probe");
  delete s.body.model;
  Object.assign(s, { status: 422, schema: "validation-error.schema.json", body: { errors: { photo: ["The uploaded file is no longer available. Upload it again."] } } });
}), "the first save attaches its token");
mustFail("D154: the required case drops its hidden file field", "cases", [`${UC}input.json`], () => editJson(`${UC}input.json`, (input) => {
  input.form.fields = input.form.fields.filter((f) => f.name !== "contract");
}), "a hidden file field");
mustFail("D154: a media id of another record is kept", "cases", [`${UC}expected.admin.protocol.json`], () => editJson(`${UC}expected.admin.protocol.json`, (protocol) => {
  const s = ucStep(protocol, "save-gallery-foreign-id");
  delete s.ignore;
  Object.assign(s, ucSaved);
}), "foreign-id");
mustFail("D154: a forged list item refused under the list", "cases", [`${UC}expected.admin.protocol.json`], () => editJson(`${UC}expected.admin.protocol.json`, (protocol) => {
  ucStep(protocol, "save-gallery-forged").body = { errors: { gallery: ["The uploaded file is no longer available. Upload it again."] } };
}), "a forged token");
mustFail("D154: a list over maxFiles is saved", "cases", [`${UC}expected.admin.protocol.json`], () => editJson(`${UC}expected.admin.protocol.json`, (protocol) => {
  const s = ucStep(protocol, "save-gallery-too-many");
  delete s.ignore;
  Object.assign(s, ucSaved);
}), "too-many");
mustFail("D154: a refused list value with two causes", "cases", [`${UC}request.json`], () => editJson(`${UC}request.json`, (request) => {
  ucStep(request, "save-gallery-null").body.values.gallery = [{ token: "{{g1}}" }, { token: "{{g1}}" }, { id: 12 }];
}), "has one cause");
mustFail("D154: a list save reuses an attached token", "cases", [`${UC}request.json`], () => editJson(`${UC}request.json`, (request) => {
  ucStep(request, "save-gallery-after").body.values.gallery = [{ id: 11 }, { token: "{{g1}}" }];
}), "a reused token");
mustFail("D154: maxFiles on a single file field", "cases", [`${UC}input.json`], () => editJson(`${UC}input.json`, (input) => {
  input.form.fields.find((f) => f.name === "photo").maxFiles = 2;
}), "belong to a multiple file field");
mustFail("D154: a pending cap of zero", "schema", [`${UC}input.json`], () => editJson(`${UC}input.json`, (input) => {
  input.form.fields.find((f) => f.name === "gallery").maxPending = 0;
}), "upload-token/input.json");
mustFail("D154: a readonly list field refuses a save", "cases", [`${UC}expected.manager.protocol.json`], () => editJson(`${UC}expected.manager.protocol.json`, (protocol) => {
  Object.assign(ucStep(protocol, "save-gallery"), { status: 422, schema: "validation-error.schema.json", body: { errors: { gallery: ["x"] } } });
}), "value ignored");
// D156: notifications pages and one 404 in access/notifications-scope.
const NP = "fixtures/access/notifications-scope/";
const npFiles = ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json"].map((f) => `${NP}${f}`);
const npStep = (doc, id) => doc.steps.find((s) => s.id === id);
mustFail("D156: another actor's row on a later page", "cases", [`${NP}expected.admin.protocol.json`], () => editJson(`${NP}expected.admin.protocol.json`, (protocol) => {
  npStep(protocol, "list-page-2").body.items.push({ createdAt: "2026-12-02T08:00:00Z", id: "n7", read: false, title: "Stock low", url: "/items/2" });
}), "(page 2, D156)");
mustFail("D156: a first page without hasMore", "cases", [`${NP}expected.admin.protocol.json`], () => editJson(`${NP}expected.admin.protocol.json`, (protocol) => {
  npStep(protocol, "list").body.hasMore = false;
}), "must answer 200");
mustFail("D156: a page past the end with rows", "cases", [`${NP}expected.manager.protocol.json`], () => editJson(`${NP}expected.manager.protocol.json`, (protocol) => {
  npStep(protocol, "list-page-3").body.items = npStep(protocol, "list-page-2").body.items;
}), "(page 3, D156)");
mustFail("D156: a malformed page answered as page 1", "cases", [`${NP}expected.admin.protocol.json`], () => editJson(`${NP}expected.admin.protocol.json`, (protocol) => {
  const first = npStep(protocol, "list");
  Object.assign(npStep(protocol, "list-page-padded"), { status: 200, schema: first.schema, body: first.body, headers: first.headers });
}), "is no page number");
mustFail("D156: the twin names the actor's own row", "cases", [`${NP}request.json`], () => editJson(`${NP}request.json`, (request) => {
  npStep(request, "read-unknown").sameAs = "read-n1";
}), "sameAs in a notifications case");
mustFail("D156: the case without a twin", "cases", [`${NP}request.json`], () => editJson(`${NP}request.json`, (request) => {
  delete npStep(request, "read-unknown").sameAs;
}), "no read-twin step");
mustFail("D156: the case without perPage", "cases", [`${NP}input.json`], () => editJson(`${NP}input.json`, (input) => {
  delete input.notifications.perPage;
}), "declares perPage");
mustFail("D156: the case without a page past the end", "cases", npFiles, () => {
  for (const file of npFiles) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "list-page-3");
  });
}, "no page-beyond step");
mustFail("D156: the case without a zero page", "cases", npFiles, () => {
  for (const file of npFiles) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "list-page-zero");
  });
}, "no page-zero step");
mustFail("D156: the case without a zero-padded page", "cases", npFiles, () => {
  for (const file of npFiles) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "list-page-padded");
  });
}, "no page-padded step");
mustFail("D156: a page parameter on a read call", "cases", [`${NP}request.json`], () => editJson(`${NP}request.json`, (request) => {
  npStep(request, "read-n1").url = "/_xk/notifications/n1/read?page=2";
}), "only a list step one page parameter");
mustFail("D156: sameAs in a table case", "cases", ["fixtures/access/scoping/request.json"], () => editJson("fixtures/access/scoping/request.json", (request) => {
  request.steps[1].sameAs = request.steps[0].id;
}), "sameAs belongs to subject");
mustFail("D156: a twin naming a later step", "cases", [`${NP}request.json`], () => editJson(`${NP}request.json`, (request) => {
  npStep(request, "read-unknown").sameAs = "read-all";
}), "names an earlier read");
mustFail("D156: a wrong hasMore on a full last page", "cases", [`${NP}expected.admin.protocol.json`], () => editJson(`${NP}expected.admin.protocol.json`, (protocol) => {
  npStep(protocol, "list-page-2").body.hasMore = true;
}), "(page 2, D156)");
mustFail("D156: the case without a later page", "cases", npFiles, () => {
  for (const file of npFiles) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => !s.id.startsWith("list-page-2"));
  });
}, "no page-later step");
mustFail("D156: sameAs on a list step", "cases", [`${NP}request.json`], () => editJson(`${NP}request.json`, (request) => {
  npStep(request, "list-page-3").sameAs = "list";
}), "only on a read of an unknown id");
mustFail("D156: a percent-encoded page", "cases", [`${NP}request.json`], () => editJson(`${NP}request.json`, (request) => {
  npStep(request, "list-page-2").url = "/_xk/notifications?page=%32";
}), "without % or +");
mustFail("D156: a page size of zero", "schema", [`${NP}input.json`], () => editJson(`${NP}input.json`, (input) => {
  input.notifications.perPage = 0;
}), "notifications-scope/input.json");
const DAR = "fixtures/access/detail-activity/";
const darFiles = ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.outsider.protocol.json", "expected.readonly.protocol.json"].map((f) => `${DAR}${f}`);
const darDrop = (ids) => () => {
  for (const file of darFiles) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => !ids.includes(s.id));
  });
};
const darStep = (doc, id) => doc.steps.find((s) => s.id === id);
mustFail("D157: a detail page answers the actor without the page ability", "cases", [`${DAR}expected.outsider.protocol.json`], () => editJson(`${DAR}expected.outsider.protocol.json`, (protocol) => {
  darStep(protocol, "page").status = 404;
}), "detail page answers a bare 403");
mustFail("D157: an activity call without the page ability answers the scope first", "cases", [`${DAR}expected.outsider.protocol.json`], () => editJson(`${DAR}expected.outsider.protocol.json`, (protocol) => {
  darStep(protocol, "out-of-scope").status = 404;
}), "bare 403 to outsider");
mustFail("D157: an activity call without the page ability carries a body", "cases", [`${DAR}expected.outsider.protocol.json`], () => editJson(`${DAR}expected.outsider.protocol.json`, (protocol) => {
  darStep(protocol, "more").body = { cursor: null, items: [] };
}), "bare 403 to outsider");
mustFail("D157: the page ability comes before the X-Xitekit guard", "cases", [`${DAR}expected.outsider.protocol.json`], () => editJson(`${DAR}expected.outsider.protocol.json`, (protocol) => {
  darStep(protocol, "no-header").status = 403;
}), "answers 400 first");
mustFail("D157: a block the actor may not see answers an empty page", "cases", [`${DAR}expected.readonly.protocol.json`], () => editJson(`${DAR}expected.readonly.protocol.json`, (protocol) => {
  Object.assign(darStep(protocol, "notes-more"), { body: { cursor: null, items: [] }, headers: { "Cache-Control": "no-store" }, schema: "detail.schema.json#/$defs/activityPage", status: 200 });
}), "which readonly may not see, answers a bare 404");
mustFail("D157: the page shows a block the actor may not see", "cases", [`${DAR}expected.readonly.schema.json`], () => editJson(`${DAR}expected.readonly.schema.json`, (page) => {
  page.blocks.push(readJson(`${DAR}expected.admin.schema.json`).blocks.find((b) => b.id === "notes"));
}), "that readonly may not see, is left out");
mustFail("D157: another block's cursor continues the list", "cases", [`${DAR}expected.manager.protocol.json`], () => editJson(`${DAR}expected.manager.protocol.json`, (protocol) => {
  darStep(protocol, "history-cross").body = darStep(protocol, "more").body;
}), "answers 200 activityPage");
mustFail("D157: the case without a cursor of another block", "cases", darFiles, darDrop(["history-cross"]), "\"other-block\"");
mustFail("D157: another block's cursor sent where no entries follow its position", "cases", [`${DAR}request.json`], () => editJson(`${DAR}request.json`, (request) => {
  const step = darStep(request, "history-cross");
  step.url = "/_xk/detail/admin.items.show/1/activity/notes?cursor={{history}}";
}), "\"other-block\"");
mustFail("D157: the case without the Notes positive control", "cases", darFiles, darDrop(["notes-more"]), "\"continue:notes\"");
mustFail("D157: the case without a call to a block the actor may not see", "cases", darFiles, darDrop(["notes-more", "history-cross", "notes-unseen", "unknown-unseen"]), "\"404-block\"");
mustFail("D157: an unknown block answers an empty page", "cases", [`${DAR}expected.admin.protocol.json`], () => editJson(`${DAR}expected.admin.protocol.json`, (protocol) => {
  Object.assign(darStep(protocol, "unknown-block"), { body: { cursor: null, items: [] }, schema: "detail.schema.json#/$defs/activityPage", status: 200 });
}), "unknown block answers a bare 404");
mustFail("D157: the case without an unknown block", "cases", darFiles, darDrop(["unknown-block", "unknown-unseen"]), "\"404-unknown-block\"");
mustFail("D157: an unseen block answers 403", "cases", [`${DAR}expected.readonly.protocol.json`], () => editJson(`${DAR}expected.readonly.protocol.json`, (protocol) => {
  darStep(protocol, "notes-more").status = 403;
}), "which readonly may not see, answers a bare 404");
mustFail("D157: a refusal with a header that tells more", "cases", [`${DAR}expected.readonly.protocol.json`], () => editJson(`${DAR}expected.readonly.protocol.json`, (protocol) => {
  darStep(protocol, "notes-more").headers = { "Cache-Control": "public, max-age=3600" };
}), "which readonly may not see, answers a bare 404");
mustFail("D157: the page without the page ability carries a body", "cases", [`${DAR}expected.outsider.protocol.json`], () => editJson(`${DAR}expected.outsider.protocol.json`, (protocol) => {
  darStep(protocol, "page").body = { message: "Forbidden" };
}), "detail page answers a bare 403");
mustFail("D157: a record outside the scope answers 404 to an actor without the page ability", "cases", [`${DAR}expected.outsider.protocol.json`], () => editJson(`${DAR}expected.outsider.protocol.json`, (protocol) => {
  darStep(protocol, "page-outside").status = 404;
}), "detail page answers a bare 403");
mustFail("D157: the case without a page outside the scope", "cases", darFiles, darDrop(["page-outside"]), "\"403-page-outside\"");
mustFail("D157: another actor's page shows a block it may not see", "cases", [`${DAR}expected.peer.schema.json`], () => editJson(`${DAR}expected.peer.schema.json`, (page) => {
  page.blocks.push(readJson(`${DAR}expected.admin.schema.json`).blocks.find((b) => b.id === "notes"));
}), "another actor's page leaves out the activity block notes");
mustFail("D157: the required case without a page ability", "cases", [`${DAR}input.json`], () => editJson(`${DAR}input.json`, (input) => {
  delete input.detail.ability;
}), "declares a page ability");
mustFail("D157: two activity blocks with one id", "cases", [`${DAR}input.json`], () => editJson(`${DAR}input.json`, (input) => {
  input.detail.activities[0].id = "history";
}), "distinct ids and urls");
mustFail("D157: a further activity block without its url", "schema", [`${DAR}input.json`], () => editJson(`${DAR}input.json`, (input) => {
  delete input.detail.activities[0].url;
}), "detail-activity/input.json");
mustFail("D157: the required case without an actor lacking the page ability", "cases", [`${DAR}case.json`, ...darFiles], () => {
  editJson(`${DAR}case.json`, (manifest) => {
    manifest.actors = manifest.actors.filter((a) => a !== "outsider");
  });
  rmSync(at(`${DAR}expected.outsider.protocol.json`));
}, "runs an actor without the page ability");
const CS = "fixtures/access/created-secret/";
const csFiles = ["request.json", "expected.admin.protocol.json", "expected.readonly.protocol.json"].map((f) => `${CS}${f}`);
const csStep = (doc, id) => doc.steps.find((s) => s.id === id);
mustFail("D160: an actor who may not create gets a secret", "cases", [`${CS}expected.readonly.protocol.json`], () => editJson(`${CS}expected.readonly.protocol.json`, (protocol) => {
  Object.assign(csStep(protocol, "save"), { body: { model: { key: 4, label: "Deploy key" }, secret: { label: "API key", value: "x" }, status: "created" }, headers: { "Cache-Control": "no-store" }, ignore: ["/secret/value"], schema: "form.schema.json#/$defs/saveResponse", status: 200 });
}), "answers 403 without a secret to readonly");
mustFail("D160: a refused create carries a body", "cases", [`${CS}expected.readonly.protocol.json`], () => editJson(`${CS}expected.readonly.protocol.json`, (protocol) => {
  csStep(protocol, "save").body = { message: "Forbidden" };
}), "answers 403 without a secret to readonly");
mustFail("D160: a created secret without no-store", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  delete csStep(protocol, "save").headers;
}), "pins Cache-Control: no-store");
mustFail("D160: a created secret not captured", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  delete csStep(protocol, "save").capture;
}), "the created secret is captured");
mustFail("D160: a created secret with another label", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  csStep(protocol, "save").body.secret.label = "Key";
}), "carries the declared label");
mustFail("D160: a create answering a seeded key", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  csStep(protocol, "save").body.model.key = 2;
}), "the next key and no redirect");
mustFail("D160: a load answers the secret again", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  csStep(protocol, "open-again").has = ["/secret/value"];
}), "only a create save answers secret");
mustFail("D160: a blank create answers a secret", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  csStep(protocol, "save-blank").bodyValues = { "/secret/label": "API key" };
}), "answers 422 without a secret to admin");
mustFail("D160: a later step sends the created secret", "cases", [`${CS}request.json`], () => editJson(`${CS}request.json`, (request) => {
  csStep(request, "open-again").url = "/_xk/form/api-keys.create?key={{firstKey}}";
}), "is sent by no step");
mustFail("D160: a create that writes no row", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  protocol.effects.db.api_keys.pop();
}), "lists exactly the rows the create saves made");
mustFail("D160: the case without a second create", "cases", csFiles, () => {
  for (const file of csFiles) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "save-again" && s.id !== "save-replayed");
    if (doc.effects) doc.effects.db.api_keys = doc.effects.db.api_keys.filter((r) => r.id < 5);
    if (doc.vars) {
      delete doc.vars.secondKey;
      delete doc.vars.replayedKey;
    }
  });
}, "\"created-again\"");
mustFail("D160: the required case without an actor who may not create", "cases", [`${CS}case.json`, `${CS}expected.readonly.protocol.json`], () => {
  editJson(`${CS}case.json`, (manifest) => {
    manifest.actors = ["admin"];
  });
  rmSync(at(`${CS}expected.readonly.protocol.json`));
}, "runs an actor who may create and one who may not");
mustFail("D160: a secret on a page form", "cases", [`${CS}input.json`], () => editJson(`${CS}input.json`, (input) => {
  input.form.mode = "page";
  input.form.url = "/api-keys/create";
}), "belongs to a plain-JSON form");
mustFail("D160: the required case without form.secret", "cases", [`${CS}input.json`], () => editJson(`${CS}input.json`, (input) => {
  delete input.form.secret;
}), "access/created-secret declares a form with secret");
mustFail("D160: a secret label that is empty", "schema", [`${CS}input.json`], () => editJson(`${CS}input.json`, (input) => {
  input.form.secret.label = "";
}), "created-secret/input.json");
mustFail("D160: a create with a redirect", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  csStep(protocol, "save").body.redirect = "/api-keys";
}), "the next key and no redirect");
mustFail("D160: a create answered as an update", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  csStep(protocol, "save").body.status = "updated";
}), "the next key and no redirect");
mustFail("D160: a create that ignores more than the secret", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  csStep(protocol, "save").ignore = ["/model", "/secret/value"];
}), "the only ignored pointer");
mustFail("D160: a 400 that answers a secret", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  csStep(protocol, "save-no-header").bodyValues = { "/secret/label": "API key" };
}), "answers 400 without a secret to admin");
mustFail("D160: a create save with a query", "cases", [`${CS}request.json`], () => editJson(`${CS}request.json`, (request) => {
  csStep(request, "save").url = "/_xk/form/api-keys.create?key=1";
}), "names no query");
mustFail("D160: the creates come last", "cases", csFiles, () => {
  for (const file of csFiles) editJson(file, (doc) => {
    const tail = doc.steps.filter((s) => ["save", "save-again"].includes(s.id));
    doc.steps = [...doc.steps.filter((s) => !["save", "save-again"].includes(s.id)), ...tail];
  });
}, "after its last create");
mustFail("D160: the case without another actor's create", "cases", csFiles, () => {
  for (const file of csFiles) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "peer-save");
    if (doc.vars) delete doc.vars.peerKey;
    if (doc.effects) doc.effects.db.api_keys = doc.effects.db.api_keys.filter((r) => r.id !== 3).map((r) => ({ ...r, id: r.id - 1 }));
  });
  editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
    csStep(protocol, "save").body.model.key = 3;
    csStep(protocol, "save-again").body.model.key = 4;
  });
}, "\"peer-created\"");
mustFail("D160: a secret captured where the form declares none", "cases", [`${CS}input.json`, `${CS}case.json`], () => {
  editJson(`${CS}input.json`, (input) => {
    delete input.form.secret;
  });
  editJson(`${CS}case.json`, (manifest) => {
    manifest.id = "access/created-secret-copy";
  });
}, "captured only in a case whose form declares secret");
const SOM = "fixtures/access/signed-media/";
const SON = "fixtures/access/notifications-scope/";
const soStep = (doc, id) => doc.steps.find((s) => s.id === id);
mustFail("D162: a signed URL served with the signed-out session's cookies", "cases", [`${SOM}expected.manager.protocol.json`], () => editJson(`${SOM}expected.manager.protocol.json`, (protocol) => {
  Object.assign(soStep(protocol, "signed-out"), soStep(protocol, "signed-png"), { id: "signed-out" });
}), "the signed-out session's cookies is refused");
mustFail("D162: a sign-out without Clear-Site-Data", "cases", [`${SOM}expected.manager.protocol.json`], () => editJson(`${SOM}expected.manager.protocol.json`, (protocol) => {
  delete soStep(protocol, "sign-out").headersLike;
}), "Clear-Site-Data naming \"cache\"");
mustFail("D162: a sign-out answered 200", "cases", [`${SOM}expected.manager.protocol.json`], () => editJson(`${SOM}expected.manager.protocol.json`, (protocol) => {
  Object.assign(soStep(protocol, "sign-out"), { status: 200 });
  delete soStep(protocol, "sign-out").location;
}), "sign-out answers 303 to /login");
mustFail("D162: the page after sign-out without clearHistory", "cases", [`${SOM}expected.manager.protocol.json`], () => editJson(`${SOM}expected.manager.protocol.json`, (protocol) => {
  soStep(protocol, "login-page").bodyValues = { "/clearHistory": false };
}), "with clearHistory true");
mustFail("D162: an ordinary step after sign-out", "cases", [`${SOM}request.json`], () => editJson(`${SOM}request.json`, (request) => {
  delete soStep(request, "signed-out").jarFrom;
}), "after a sign-out only steps with its cookies");
mustFail("D162: the case without a step with the signed-out cookies", "cases", [`${SOM}request.json`, `${SOM}expected.manager.protocol.json`, `${SOM}expected.readonly.protocol.json`], () => {
  for (const file of [`${SOM}request.json`, `${SOM}expected.manager.protocol.json`, `${SOM}expected.readonly.protocol.json`]) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "signed-out" && !/^range-(.+-)?signed-out$/.test(s.id));
    if (doc.vars) delete doc.vars.out;
  });
  editJson(`${SOM}expected.manager.protocol.json`, (protocol) => {
    delete soStep(protocol, "open-out").capture;
  });
  editJson(`${SOM}expected.readonly.protocol.json`, (protocol) => {
    delete soStep(protocol, "open-out").capture;
  });
}, "come a step with its cookies (jarFrom)");
mustFail("D162: jarFrom naming another step", "cases", [`${SOM}request.json`], () => editJson(`${SOM}request.json`, (request) => {
  soStep(request, "signed-out").jarFrom = "open-out";
}), "jarFrom names the sign-out step");
mustFail("D162: an expired URL with the signed-out cookies", "cases", [`${SOM}request.json`], () => editJson(`${SOM}request.json`, (request) => {
  soStep(request, "signed-out").url = "{{late}}";
}), "so the sign-out is the only cause");
mustFail("D162: the required case without signOut", "cases", [`${SOM}input.json`], () => editJson(`${SOM}input.json`, (input) => {
  delete input.signOut;
}), "declares signOut");
mustFail("D162: a channel authorized with the signed-out cookies", "cases", [`${SON}expected.admin.protocol.json`], () => editJson(`${SON}expected.admin.protocol.json`, (protocol) => {
  Object.assign(soStep(protocol, "channel-out-admin"), { body: { auth: "x" }, ignore: ["/auth"], status: 200 });
}), "the signed-out session's cookies");
mustFail("D162: a refused channel without no-store", "cases", [`${SON}expected.manager.protocol.json`], () => editJson(`${SON}expected.manager.protocol.json`, (protocol) => {
  delete soStep(protocol, "channel-admin").headers;
}), "a bare 403 with no-store");
mustFail("D162: the notifications case without its channel after sign-out", "cases", [`${SON}request.json`, `${SON}expected.admin.protocol.json`, `${SON}expected.manager.protocol.json`], () => {
  for (const file of [`${SON}request.json`, `${SON}expected.admin.protocol.json`, `${SON}expected.manager.protocol.json`]) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => !s.id.startsWith("channel-out-"));
  });
}, "come a step with its cookies (jarFrom)");
mustFail("D162: signOut with a query", "schema", [`${SON}input.json`], () => editJson(`${SON}input.json`, (input) => {
  input.signOut.endpoint = "/logout?all=1";
}), "notifications-scope/input.json");
// P6.2: the case DSL is frozen and closed (D139).
mustFail("D139: request steps accept unknown keys", "schema", ["schema/case-request.schema.json"], () => editJson("schema/case-request.schema.json", (schema) => { delete schema.$defs.step.additionalProperties; }), "case-request/invalid/unknown-step-key.json");
mustFail("D139: expected steps accept unknown keys", "schema", ["schema/case-protocol.schema.json"], () => editJson("schema/case-protocol.schema.json", (schema) => { delete schema.$defs.step.additionalProperties; }), "case-protocol/invalid/unknown-step-key.json");
mustFail("D139: input.json accepts unknown keys", "schema", ["schema/case-input.schema.json"], () => editJson("schema/case-input.schema.json", (schema) => { delete schema.additionalProperties; }), "case-input/invalid/unknown-key.json");
mustFail("D139: actors accept unknown keys", "schema", ["schema/case-actors.schema.json"], () => editJson("schema/case-actors.schema.json", (schema) => { delete schema.$defs.actor.additionalProperties; }), "case-actors/invalid/unknown-actor-key.json");
mustFail("D139: case.json accepts unknown keys", "schema", ["schema/case.schema.json"], () => editJson("schema/case.schema.json", (schema) => { delete schema.$defs.scenario.unevaluatedProperties; }), "case/invalid/unknown-scenario-key.json");
mustFail("D139: a runner-facing key without a description", "agents", ["schema/case-request.schema.json"], () => editJson("schema/case-request.schema.json", (schema) => { delete schema.$defs.step.properties.method.description; }), "key steps[].method has no description");
mustFail("D139: a DSL key no valid fixture uses", "agents", ["fixtures/case-input/valid/palette-min-length.json"], () => rmSync(at("fixtures/case-input/valid/palette-min-length.json")), "key minLength is used by no valid fixture");
mustFail("D139: the DSL reference left stale", "agents", ["schema/case-request.schema.json"], () => editJson("schema/case-request.schema.json", (schema) => { schema.$defs.step.properties.restart.description += " Changed."; }), "case-dsl-reference.md is stale");
// XIT-253 part 3: session cookies, history clearing, secret answers (D135).
const TFC = "fixtures/access/two-factor-challenge/";
mustFail("D135: a sign-in without the session cookie pinned", "cases", [`${TFC}expected.member.protocol.json`], () => editJson(`${TFC}expected.member.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "code-accepted").setCookies;
}), "sets the session cookie");
mustFail("D135: a correct password without the session cookie pinned", "cases", [`${TFC}expected.member.protocol.json`], () => editJson(`${TFC}expected.member.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "login").setCookies;
}), "a correct password sets");
mustFail("D135: the first page after sign-in keeps the history", "cases", [`${TFC}expected.member.protocol.json`], () => editJson(`${TFC}expected.member.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "home-signed-in").bodyValues["/clearHistory"];
}), "first page after a sign-in");
mustFail("D135: a loose cookie rule", "schema", [`${TFC}expected.member.protocol.json`], () => editJson(`${TFC}expected.member.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "login").setCookies = "loose";
}), "two-factor-challenge/expected.member.protocol.json");
mustFail("D135: a created secret in a cacheable answer", "cases", ["fixtures/access/upload-token/expected.admin.protocol.json"], () => editJson("fixtures/access/upload-token/expected.admin.protocol.json", (protocol) => {
  protocol.steps.find((s) => s.id === "save").body.secret = { label: "API key", value: "acme_live_0123456789" };
}), "carries secret pins Cache-Control: no-store");
mustFail("D135: the old cookies still signed in after sign-in", "cases", [`${TFC}expected.member.protocol.json`], () => editJson(`${TFC}expected.member.protocol.json`, (protocol) => {
  const step = protocol.steps.find((s) => s.id === "home-old-jar");
  delete step.location;
  Object.assign(step, { status: 200, schema: "page.schema.json" });
}), "session id changed at sign-in");
mustFail("D135: the fixation check aimed at the password step that only opens the challenge", "cases", ["fixtures/access/two-factor-challenge/request.json"], () => editJson("fixtures/access/two-factor-challenge/request.json", (request) => {
  request.steps.find((s) => s.id === "home-old-jar").jarFrom = "login";
}), "while it is still signed in");
mustFail("D135: no fixation check in the password case", "cases", ["fixtures/access/account-enumeration/request.json", "fixtures/access/account-enumeration/expected.member.protocol.json"], () => {
  for (const file of ["request.json", "expected.member.protocol.json"]) editJson(`fixtures/access/account-enumeration/${file}`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "home-old-jar"); });
}, "jarFrom");
mustFail("D135: no page after a password sign-in", "cases", ["fixtures/access/account-enumeration/request.json", "fixtures/access/account-enumeration/expected.member.protocol.json"], () => {
  for (const file of ["request.json", "expected.member.protocol.json"]) editJson(`fixtures/access/account-enumeration/${file}`, (doc) => { doc.steps = doc.steps.filter((s) => !["home-after-login", "home-old-jar"].includes(s.id)); });
}, "the last sign-in has no page visit");
mustFail("D135: a restart before the page after a sign-in", "cases", ["fixtures/access/two-factor-no-bypass/request.json", "fixtures/access/two-factor-no-bypass/expected.member.protocol.json"], () => {
  for (const file of ["request.json", "expected.member.protocol.json"]) editJson(`fixtures/access/two-factor-no-bypass/${file}`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "home-signed-in"); });
}, "restart before a page visit");
mustFail("D135: jarFrom outside auth", "cases", ["fixtures/access/media-access/request.json"], () => editJson("fixtures/access/media-access/request.json", (request) => { request.steps[1].jarFrom = "media-png"; }), "jarFrom belongs to subject");
mustFail("D135: a cookie vector flipped", "vectors", ["fixtures/cookies/strict/case.json"], () => editJson("fixtures/cookies/strict/case.json", (c) => { c.vectors.find((v) => v.note === "only the CSRF cookie: no live session cookie").expected = true; }), "cookies/strict");
// XIT-253 part 2: signed media URLs (D134).
const SM = "fixtures/access/signed-media/";
const smStep = (file, id, change) => editJson(`${SM}${file}`, (protocol) => change(protocol.steps.find((s) => s.id === id)));
const smOk = { status: 200, file: { kind: "png" }, headers: { "Access-Control-Allow-Origin": null, "Cache-Control": "no-store", "Content-Security-Policy": "sandbox; default-src 'none'", "Content-Type": "image/png", "Cross-Origin-Resource-Policy": "same-origin", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" } };
mustFail("D134: an altered signed URL serves the file", "cases", [`${SM}expected.manager.protocol.json`], () => smStep("expected.manager.protocol.json", "signed-values", (s) => Object.assign(s, smOk)), "(values)");
mustFail("D134: a signed URL works after a new sign-in", "cases", [`${SM}expected.manager.protocol.json`], () => smStep("expected.manager.protocol.json", "signed-new-session", (s) => Object.assign(s, smOk)), "(session)");
mustFail("D134: a signed URL works past its lifetime", "cases", [`${SM}expected.manager.protocol.json`], () => smStep("expected.manager.protocol.json", "signed-expired", (s) => Object.assign(s, smOk)), "(expired)");
mustFail("D134: a never-issued URL serves the file", "cases", [`${SM}expected.readonly.protocol.json`], () => smStep("expected.readonly.protocol.json", "signed-png", (s) => Object.assign(s, smOk)), "(unissued)");
mustFail("D134: a signed URL dies before its lifetime", "cases", [`${SM}expected.manager.protocol.json`], () => smStep("expected.manager.protocol.json", "signed-late", (s) => { for (const k of Object.keys(s)) if (k !== "id") delete s[k]; s.status = 404; }), "200 with the stored png file");
mustFail("D134: a signed answer without no-referrer", "cases", [`${SM}expected.manager.protocol.json`], () => smStep("expected.manager.protocol.json", "signed-png", (s) => { delete s.headers["Referrer-Policy"]; }), "Referrer-Policy: no-referrer");
mustFail("D134: a signed SVG served inline", "cases", [`${SM}expected.manager.protocol.json`], () => smStep("expected.manager.protocol.json", "signed-svg", (s) => { delete s.headers["Content-Disposition"]; }), "attachment");
mustFail("D134: an actor without see gets a URL", "cases", [`${SM}expected.readonly.schema.json`], () => editJson(`${SM}expected.readonly.schema.json`, (form) => {
  form.fields.push({ existing: [{ id: 1, mime: "image/png", name: "photo.png", url: "/media/signed" }], label: "Photos", name: "gallery", readonly: true, type: "media_gallery" });
}), "no gallery field");
mustFail("D134: a signed URL compared instead of ignored", "cases", [`${SM}expected.manager.protocol.json`], () => smStep("expected.manager.protocol.json", "open", (s) => { s.ignore = s.ignore.slice(0, 1); }), "every url ignored");
mustFail("D134: another record's media listed", "cases", [`${SM}expected.manager.schema.json`], () => editJson(`${SM}expected.manager.schema.json`, (form) => {
  form.fields[1].existing.push({ id: 2, mime: "image/png", name: "gamma.png", url: "/media/signed" });
}), "existing");
mustFail("D134: the expired step a day late", "cases", [`${SM}request.json`], () => editJson(`${SM}request.json`, (request) => { request.steps.find((s) => s.id === "signed-expired").at = 86400; }), "expired-near");
mustFail("D134: tamper on a fixed URL", "cases", [`${SM}request.json`], () => editJson(`${SM}request.json`, (request) => { request.steps.find((s) => s.id === "signed-values").url = "/media/1"; }), "are only on a step whose url is one placeholder");
mustFail("D134: a lifetime over a day", "schema", [`${SM}input.json`], () => editJson(`${SM}input.json`, (input) => { input.media.signed.ttlMinutes = 1441; }), "signed-media/input.json");
mustFail("D134: at outside auth without signed media", "cases", ["fixtures/access/media-access/request.json"], () => editJson("fixtures/access/media-access/request.json", (request) => { request.steps[1].at = 10; }), "at also to signed media");
mustFail("D134: a signed URL served without a session", "cases", [`${SM}expected.manager.protocol.json`], () => smStep("expected.manager.protocol.json", "signed-guest", (s) => Object.assign(s, smOk)), "(guest)");
mustFail("D134: a signature that does not cover the path", "cases", [`${SM}expected.manager.protocol.json`], () => smStep("expected.manager.protocol.json", "signed-spliced", (s) => Object.assign(s, smOk)), "(spliced)");
mustFail("D134: a truncated signature accepted", "cases", [`${SM}expected.manager.protocol.json`], () => smStep("expected.manager.protocol.json", "signed-truncate", (s) => Object.assign(s, smOk)), "(truncate)");
mustFail("D134: a repeated parameter accepted", "cases", [`${SM}expected.manager.protocol.json`], () => smStep("expected.manager.protocol.json", "signed-repeat", (s) => Object.assign(s, smOk)), "(repeat)");
mustFail("D134: a refusal without no-store", "cases", [`${SM}expected.manager.protocol.json`], () => smStep("expected.manager.protocol.json", "signed-append", (s) => { delete s.headers; }), "Cache-Control: no-store (append)");
mustFail("D134: a load with signed URLs without no-store", "cases", [`${SM}expected.manager.protocol.json`], () => smStep("expected.manager.protocol.json", "open", (s) => { delete s.headers; }), "Cache-Control: no-store on an answer");
mustFail("D134: a tampered step on an expired URL", "cases", [`${SM}request.json`, `${SM}expected.manager.protocol.json`, `${SM}expected.readonly.protocol.json`], () => {
  editJson(`${SM}request.json`, (request) => { request.steps.find((s) => s.id === "signed-expired").tamper = "values"; });
}, "would be refused anyway");
mustFail("D134: a splice with the same media", "cases", [`${SM}request.json`], () => editJson(`${SM}request.json`, (request) => { request.steps.find((s) => s.id === "signed-spliced").queryFrom = "png"; }), "live URL of another media");
mustFail("D134: media.field without signed", "schema", ["fixtures/access/media-access/input.json"], () => editJson("fixtures/access/media-access/input.json", (input) => { input.media.field = "photo"; }), "media-access/input.json");
mustFail("D134: late and expired steps on a URL issued at the start", "cases", [`${SM}request.json`, `${SM}expected.manager.protocol.json`, `${SM}expected.readonly.protocol.json`], () => {
  // The D153 steps reissue a URL after the clock moved; without them only reopen could.
  const d152 = ["open-change", "signed-kept", "signed-still", "signed-moved", "signed-stripped", "signed-restored"];
  editJson(`${SM}request.json`, (request) => {
    request.steps = request.steps.filter((s) => !d152.includes(s.id));
    delete request.steps.find((s) => s.id === "reopen").at;
    request.steps.find((s) => s.id === "signed-late").at = 270;
    request.steps.find((s) => s.id === "signed-expired").at = 301;
  });
  for (const a of ["manager", "readonly"]) editJson(`${SM}expected.${a}.protocol.json`, (protocol) => {
    protocol.steps = protocol.steps.filter((s) => !d152.includes(s.id));
  });
}, "issued-later");
mustFail("D134: two alterations on one step", "cases", [`${SM}request.json`], () => editJson(`${SM}request.json`, (request) => { request.steps.find((s) => s.id === "signed-guest").tamper = "append"; }), "one of tamper, queryFrom and anonymous");
mustFail("D134: signed-media directory deleted", "cases", ["fixtures/access/signed-media"], () => {
  rmSync(at("fixtures/access/signed-media"), { recursive: true });
}, "required access case is missing");
// XIT-253 part 1: security headers and CORS (D133).
const SH = "fixtures/access/security-headers/";
mustFail("D133: a page CSP pinned loosely instead of strict", "cases", [`${SH}expected.admin.protocol.json`], () => editJson(`${SH}expected.admin.protocol.json`, (protocol) => {
  const step = protocol.steps.find((s) => s.id === "page");
  delete step.csp;
  step.headersLike["Content-Security-Policy"] = ".*";
}), "csp: strict");
mustFail("D133: the full page load without the strict CSP", "cases", [`${SH}expected.manager.protocol.json`], () => editJson(`${SH}expected.manager.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "document").csp;
}), "csp: strict");
mustFail("D133: the Inertia page asked without a foreign Origin", "cases", [`${SH}request.json`], () => editJson(`${SH}request.json`, (request) => {
  delete request.steps.find((s) => s.id === "page").headers.Origin;
}), "a foreign Origin on the request");
mustFail("D133: a 400 grants a foreign origin", "cases", [`${SH}expected.readonly.protocol.json`], () => editJson(`${SH}expected.readonly.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "json-no-header").headers["Access-Control-Allow-Origin"];
}), "Access-Control-Allow-Origin and Access-Control-Allow-Credentials absent");
mustFail("D133: a preflight that does not ask for X-Xitekit", "cases", [`${SH}request.json`], () => editJson(`${SH}request.json`, (request) => {
  request.steps.find((s) => s.id === "preflight-xk").headers["Access-Control-Request-Headers"] = "content-type";
}), "asking for x-xitekit");
mustFail("D133: a headersLike rule with lookaround", "cases", [`${SH}expected.admin.protocol.json`], () => editJson(`${SH}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "json").headersLike["X-Robots-Tag"] = "^(?=noindex).*$";
}), "lookaround or a backreference");
mustFail("D133: a strict-CSP vector flipped", "vectors", ["fixtures/csp/strict/case.json"], () => editJson("fixtures/csp/strict/case.json", (manifest) => {
  manifest.vectors.find((v) => v.note === "unsafe-inline script").expected = true;
}), "vectors[");
mustFail("D133: document on a body step", "schema", [`${SH}expected.admin.protocol.json`], () => editJson(`${SH}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "json").document = true;
}), "security-headers/expected.admin.protocol.json");
mustFail("D133: a /_xk/ answer without the no-store rule", "cases", [`${SH}expected.manager.protocol.json`], () => editJson(`${SH}expected.manager.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "json").headersLike["Cache-Control"];
}), "Cache-Control");
mustFail("D133: a 400 without nosniff", "cases", [`${SH}expected.readonly.protocol.json`], () => editJson(`${SH}expected.readonly.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "json-no-header").headers;
}), "X-Content-Type-Options: nosniff");
mustFail("D133: a page without encryptHistory", "cases", [`${SH}expected.admin.protocol.json`], () => editJson(`${SH}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "page").bodyValues = { "/encryptHistory": false };
}), "/encryptHistory true");
mustFail("D133: a foreign preflight granted", "cases", [`${SH}expected.admin.protocol.json`], () => editJson(`${SH}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "preflight-xk").headers["Access-Control-Allow-Origin"] = "https://evil.example";
}), "a preflight from a foreign or null origin");
mustFail("D133: a JSON answer grants a foreign origin", "cases", [`${SH}expected.manager.protocol.json`], () => editJson(`${SH}expected.manager.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "json").headers["Access-Control-Allow-Origin"];
}), "Access-Control-Allow-Origin and Access-Control-Allow-Credentials absent");
mustFail("D133: a bad headersLike rule", "cases", [`${SH}expected.admin.protocol.json`], () => editJson(`${SH}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "json").headersLike["X-Robots-Tag"] = "(";
}), "not a valid regular expression");
mustFail("D133: statusIn on a non-OPTIONS step", "cases", [`${SH}expected.admin.protocol.json`], () => editJson(`${SH}expected.admin.protocol.json`, (protocol) => {
  const step = protocol.steps.find((s) => s.id === "json-no-header");
  delete step.status;
  step.statusIn = [400, 403];
}), "only on OPTIONS steps");
mustFail("D133: the page preflight dropped", "cases", [`${SH}request.json`, `${SH}expected.admin.protocol.json`, `${SH}expected.manager.protocol.json`, `${SH}expected.readonly.protocol.json`], () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"]) editJson(`${SH}${file}`, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "preflight-page");
  });
}, "preflight-page");
mustFail("D133: security-headers directory deleted", "cases", ["fixtures/access/security-headers"], () => {
  rmSync(at("fixtures/access/security-headers"), { recursive: true });
}, "required access case is missing");
// XIT-312: headers on redirects, errors, a signed-out session and a foreign Origin (D163).
const SHP = (actor) => `${SH}expected.${actor}.protocol.json`;
const SH_ALL = ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"].map((f) => `${SH}${f}`);
const shDrop = (id) => () => {
  for (const file of SH_ALL) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== id);
  });
};
mustFail("D163: the sign-out redirect without nosniff", "cases", [SHP("admin")], () => editJson(SHP("admin"), (protocol) => {
  delete soStep(protocol, "sign-out").headers["X-Content-Type-Options"];
}), "X-Content-Type-Options: nosniff");
mustFail("D163: the sign-out redirect without the no-store rule", "cases", [SHP("manager")], () => editJson(SHP("manager"), (protocol) => {
  delete soStep(protocol, "sign-out").headersLike["Cache-Control"];
}), "Cache-Control");
mustFail("D163: the signed-out session's call answered 403", "cases", [SHP("readonly")], () => editJson(SHP("readonly"), (protocol) => {
  soStep(protocol, "json-signed-out").status = 403;
}), "answers 401");
mustFail("D163: the signed-out session's call grants a foreign origin", "cases", [SHP("admin")], () => editJson(SHP("admin"), (protocol) => {
  delete soStep(protocol, "json-signed-out").headers["Access-Control-Allow-Credentials"];
}), "Access-Control-Allow-Origin and Access-Control-Allow-Credentials absent");
mustFail("D163: the foreign-origin POST pinned to 200", "cases", [SHP("manager")], () => editJson(SHP("manager"), (protocol) => {
  const step = soStep(protocol, "json-foreign-origin");
  delete step.statusIn;
  step.status = 200;
}), "pins statusIn [200,403]");
mustFail("D163: the foreign-origin POST with a body", "cases", [SHP("admin")], () => editJson(SHP("admin"), (protocol) => {
  soStep(protocol, "json-foreign-origin").body = { count: 6, showSelected: false };
}), "without a body on a POST from a foreign origin");
mustFail("D163: the foreign-origin POST with a wider statusIn", "cases", [SHP("readonly")], () => editJson(SHP("readonly"), (protocol) => {
  soStep(protocol, "json-foreign-origin").statusIn = [200, 204, 403];
}), "only on OPTIONS steps");
mustFail("D163: the foreign-origin POST granted", "cases", [SHP("admin")], () => editJson(SHP("admin"), (protocol) => {
  soStep(protocol, "json-foreign-origin").headers["Access-Control-Allow-Origin"] = "https://evil.example";
}), "Access-Control-Allow-Origin and Access-Control-Allow-Credentials absent");
mustFail("D163: the 404 without the security headers", "cases", [SHP("manager")], () => editJson(SHP("manager"), (protocol) => {
  delete soStep(protocol, "json-unknown").headersLike["Referrer-Policy"];
}), "Referrer-Policy");
mustFail("D163: the page after sign-out without the strict CSP", "cases", [SHP("admin")], () => editJson(SHP("admin"), (protocol) => {
  delete soStep(protocol, "login-page").csp;
}), "csp: strict");
mustFail("D163: the page after sign-out without encryptHistory", "cases", [SHP("readonly")], () => editJson(SHP("readonly"), (protocol) => {
  soStep(protocol, "login-page").bodyValues = { "/clearHistory": true };
}), "/encryptHistory true");
mustFail("D163: the page after sign-out asked without a foreign Origin", "cases", [`${SH}request.json`], () => editJson(`${SH}request.json`, (request) => {
  delete soStep(request, "login-page").headers.Origin;
}), "a foreign Origin on the request");
mustFail("D163: the second full page load dropped", "cases", SH_ALL, shDrop("document-again"), "document-again");
mustFail("D163: the unknown endpoint dropped", "cases", SH_ALL, shDrop("json-unknown"), "json-404");
mustFail("D163: the foreign-origin POST dropped", "cases", SH_ALL, shDrop("json-foreign-origin"), "json-foreign-origin");
mustFail("D163: the signed-out call dropped", "cases", SH_ALL, shDrop("json-signed-out"), "\"json-signed-out\"");
mustFail("D163: the security headers case without signOut", "cases", [`${SH}input.json`], () => editJson(`${SH}input.json`, (input) => {
  delete input.signOut;
}), "declares signOut");
// XIT-264 follow-up: saves send their lock (D67).
mustFail("D67: an update without its lock answers 200", "cases", ["fixtures/access/hidden-not-saved/request.json"], () => editJson("fixtures/access/hidden-not-saved/request.json", (request) => {
  delete request.steps.find((s) => s.id === "save-hidden").body.updatedAt;
}), "never an unlocked write");
// XIT-252 part 5: run polls and run channels (D74, D82, D132).
const RN = "fixtures/access/action-per-row-policy/";
mustFail("D132: a run poll answered in a new login session", "cases", [`${RN}expected.admin.protocol.json`], () => editJson(`${RN}expected.admin.protocol.json`, (protocol) => {
  const own = protocol.steps.find((s) => s.id === "run-poll");
  Object.assign(protocol.steps.find((s) => s.id === "run-poll-new-session"), { status: 200, schema: own.schema, body: own.body });
}), "of an earlier login session");
mustFail("D132: a run channel authorized in a new login session", "cases", [`${RN}expected.manager.protocol.json`], () => editJson(`${RN}expected.manager.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "run-channel-new-session"), { status: 200, body: { auth: "x" }, ignore: ["/auth"] });
}), "of an earlier login session");
mustFail("D132: an unknown run channel authorized", "cases", [`${RN}expected.readonly.protocol.json`], () => editJson(`${RN}expected.readonly.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "run-channel-unknown"), { status: 200, body: { auth: "x" }, ignore: ["/auth"] });
}), "never issued to this actor");
mustFail("D132: an unknown run poll answers 403", "cases", [`${RN}expected.admin.protocol.json`], () => editJson(`${RN}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "run-poll-unknown").status = 403;
}), "bare 404");
mustFail("D132: the run poll differs from the finished run", "cases", [`${RN}expected.manager.protocol.json`], () => editJson(`${RN}expected.manager.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "run-poll").body.done = 0;
}), "the run's progress");
mustFail("D132: the run id is not captured", "cases", [`${RN}expected.admin.protocol.json`], () => editJson(`${RN}expected.admin.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "run").capture;
}), "captures the runId");
mustFail("D132: a presence-form channel authorized", "cases", [`${RN}expected.admin.protocol.json`], () => editJson(`${RN}expected.admin.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "run-channel-presence"), { status: 200, body: { auth: "x" }, ignore: ["/auth"] });
}), "not a run channel");
mustFail("D132: a run poll without no-store", "cases", [`${RN}expected.manager.protocol.json`], () => editJson(`${RN}expected.manager.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "run-poll").headers;
}), "and no-store (the run's own");
mustFail("D132: an own run channel refused", "cases", [`${RN}expected.admin.protocol.json`], () => editJson(`${RN}expected.admin.protocol.json`, (protocol) => {
  const step = protocol.steps.find((s) => s.id === "run-channel");
  for (const key of ["body", "ignore", "headers"]) delete step[key];
  step.status = 403;
}), "200 {auth}");
mustFail("D132: the run is no longer started", "cases", [`${RN}request.json`, `${RN}expected.admin.protocol.json`, `${RN}expected.manager.protocol.json`, `${RN}expected.readonly.protocol.json`], () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"]) editJson(`${RN}${file}`, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "run");
  });
}, "starts a run for them");
mustFail("D132: the case drops realtime", "cases", [`${RN}input.json`], () => editJson(`${RN}input.json`, (input) => {
  delete input.realtime;
}), "declares realtime");
mustFail("D132: the case drops its session steps", "cases", [`${RN}request.json`, `${RN}expected.admin.protocol.json`, `${RN}expected.manager.protocol.json`, `${RN}expected.readonly.protocol.json`], () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"]) editJson(`${RN}${file}`, (doc) => {
    doc.steps = doc.steps.filter((s) => !s.id.endsWith("-new-session"));
  });
}, "404-poll-session");
// XIT-252 part 4: child-form handles (D73, D131).
const CH = "fixtures/access/child-handle/";
mustFail("D131: a forged parent handle loads the child", "cases", [`${CH}expected.admin.protocol.json`], () => editJson(`${CH}expected.admin.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "child-load-forged"), { status: 200, schema: "form.schema.json", bodyFile: "expected.admin.child.schema.json" });
}), "a forged handle");
mustFail("D131: a handle of an earlier login session loads the child", "cases", [`${CH}expected.manager.protocol.json`], () => editJson(`${CH}expected.manager.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "child-load-new-session"), { status: 200, schema: "form.schema.json", bodyFile: "expected.manager.child.schema.json" });
}), "a session handle");
mustFail("D131: a create handle loads a keyed child", "cases", [`${CH}expected.admin.protocol.json`], () => editJson(`${CH}expected.admin.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "child-load-with-key"), { status: 200, schema: "form.schema.json", bodyFile: "expected.admin.child.schema.json" });
}), "a key handle");
mustFail("D131: a malformed handle gets its own answer", "cases", [`${CH}expected.admin.protocol.json`], () => editJson(`${CH}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "child-load-malformed").status = 400;
}), "a malformed handle");
mustFail("D131: a handle accepted by another form", "cases", [`${CH}expected.manager.protocol.json`], () => editJson(`${CH}expected.manager.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "other-form"), { status: 200, schema: "form.schema.json", bodyFile: "expected.manager.schema.json" });
  delete protocol.steps.find((s) => s.id === "other-form").headers;
}), "another form");
mustFail("D131: a refused handle without no-store", "cases", [`${CH}expected.admin.protocol.json`], () => editJson(`${CH}expected.admin.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "child-load-forged").headers;
}), "a bare 404 with no-store (a forged handle");
mustFail("D131: a create ref for an actor who may not write the field", "cases", [`${CH}expected.creator.schema.json`], () => editJson(`${CH}expected.creator.schema.json`, (form) => {
  form.fields[1].create = { form: "teams.create", mode: "modal", parent: "p".repeat(22) };
}), "no create ref");
mustFail("D131: a save with a forged handle succeeds", "cases", [`${CH}expected.manager.protocol.json`], () => editJson(`${CH}expected.manager.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "child-save-forged"), { status: 200, schema: "form.schema.json#/$defs/saveResponse", body: { model: { key: 32, label: "Team Fifty" }, status: "created" } });
  delete protocol.steps.find((s) => s.id === "child-save-forged").ignore;
}), "nothing written");
mustFail("D131: a refused save writes a row", "cases", [`${CH}expected.creator.protocol.json`], () => editJson(`${CH}expected.creator.protocol.json`, (protocol) => {
  protocol.effects = { db: { teams: [{ id: 31, name: "Team Forty" }] } };
}), "effects.db.teams");
mustFail("D131: the created row is not pinned", "cases", [`${CH}expected.admin.protocol.json`], () => editJson(`${CH}expected.admin.protocol.json`, (protocol) => {
  delete protocol.effects;
}), "effects.db.teams");
mustFail("D131: the case loses its child field", "cases", [`${CH}input.json`], () => editJson(`${CH}input.json`, (input) => {
  delete input.form.fields[1].child;
}), "declares a form with a child field");
mustFail("D131: the case loses the actor without the child ability", "cases", [`${CH}case.json`, `${CH}expected.editor.protocol.json`, `${CH}expected.editor.schema.json`], () => {
  editJson(`${CH}case.json`, (c) => { c.actors = ["admin", "manager", "creator"]; });
  rmSync(at(`${CH}expected.editor.protocol.json`));
  rmSync(at(`${CH}expected.editor.schema.json`));
}, "across its actors");
mustFail("D131: the handle checked before the child's ability", "cases", [`${CH}expected.editor.protocol.json`], () => editJson(`${CH}expected.editor.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "child-load-forged"), { status: 404, headers: { "Cache-Control": "no-store" } });
}), "before the handle");
mustFail("D131: a create ref for an actor who may not open the child", "cases", [`${CH}expected.editor.schema.json`], () => editJson(`${CH}expected.editor.schema.json`, (form) => {
  form.fields[1].create = { form: "teams.create", mode: "modal", parent: "p".repeat(22) };
}), "no create ref");
mustFail("D131: the child save answer without the created record", "cases", [`${CH}expected.admin.protocol.json`], () => editJson(`${CH}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "child-save").body = { status: "created" };
}), "D73 item 8");
mustFail("D131: child answered without X-Xitekit", "cases", [`${CH}expected.creator.protocol.json`], () => editJson(`${CH}expected.creator.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "child-load-no-xitekit").status = 403;
}), "400 first");
mustFail("D131: child-handle directory deleted", "cases", ["fixtures/access/child-handle"], () => {
  rmSync(at("fixtures/access/child-handle"), { recursive: true });
}, "required access case is missing");
// XIT-252 part 3: media access (D130).
const MA = "fixtures/access/media-access/";
mustFail("D130: another team's media served", "cases", [`${MA}expected.manager.protocol.json`], () => editJson(`${MA}expected.manager.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "media-other-team"), { status: 200, file: { kind: "png" }, headers: { "Cache-Control": "no-store", "Content-Type": "image/png", "X-Content-Type-Options": "nosniff" } });
}), "one answer");
mustFail("D130: media without the ability answers 403", "cases", [`${MA}expected.readonly.protocol.json`], () => editJson(`${MA}expected.readonly.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "media-png").status = 403;
}), "bare 404");
mustFail("D130: media embeddable cross-origin", "cases", [`${MA}expected.admin.protocol.json`], () => editJson(`${MA}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "media-png").headers["Access-Control-Allow-Origin"] = "*";
}), "no Access-Control-Allow-Origin");
mustFail("D130: a text file served inline", "cases", [`${MA}expected.manager.protocol.json`], () => editJson(`${MA}expected.manager.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "media-text").headers["Content-Disposition"];
}), "attachment");
mustFail("D130: the case loses its readonly actor", "cases", [`${MA}case.json`, `${MA}expected.readonly.protocol.json`], () => {
  editJson(`${MA}case.json`, (c) => { c.actors = ["admin", "manager"]; });
  rmSync(at(`${MA}expected.readonly.protocol.json`));
}, "across its actors");
mustFail("D130: media without no-store", "cases", [`${MA}expected.admin.protocol.json`], () => editJson(`${MA}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "media-png").headers["Cache-Control"] = "private, max-age=3600";
}), "no-store");
mustFail("D130: media without the sandbox CSP", "cases", [`${MA}expected.admin.protocol.json`], () => editJson(`${MA}expected.admin.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "media-html").headers["Content-Security-Policy"];
}), "Content-Security-Policy");
mustFail("D130: media served with another type", "cases", [`${MA}expected.admin.protocol.json`], () => editJson(`${MA}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "media-svg").headers["Content-Type"] = "image/png";
}), "Content-Type image/svg+xml");
mustFail("D130: a media step sends X-Xitekit", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => {
  delete request.steps.find((s) => s.id === "media-png").headers;
}), "without X-Xitekit");
mustFail("D130: a seed type that content detection would not give", "cases", [`${MA}seed.sql`], () => {
  writeFileSync(at(`${MA}seed.sql`), readFileSync(at(`${MA}seed.sql`), "utf8").replace("(4, 2, 'notes.html', 'text/html', 'html')", "(4, 2, 'notes.html', 'image/png', 'html')"));
}, "not the type detected from kind");
mustFail("D130: a readonly actor's see outcome dropped", "cases", [`${MA}request.json`, `${MA}expected.admin.protocol.json`, `${MA}expected.manager.protocol.json`, `${MA}expected.readonly.protocol.json`], () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"]) editJson(`${MA}${file}`, (doc) => {
    doc.steps = doc.steps.filter((s) => !["media-png", "media-svg", "media-html", "media-text"].includes(s.id));
  });
}, "missing [\"404-see\"]");
mustFail("D130: an SVG served inline", "cases", [`${MA}expected.admin.protocol.json`], () => editJson(`${MA}expected.admin.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "media-svg").headers["Content-Disposition"];
}), "attachment");
mustFail("D130: media without nosniff", "cases", [`${MA}expected.admin.protocol.json`], () => editJson(`${MA}expected.admin.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "media-png").headers["X-Content-Type-Options"];
}), "nosniff");
mustFail("D130: media served as another file", "cases", [`${MA}expected.admin.protocol.json`], () => editJson(`${MA}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "media-html").file.kind = "text";
}), "stored html file");
mustFail("D130: file next to a body", "cases", [`${MA}expected.admin.protocol.json`], () => editJson(`${MA}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "media-png").body = { message: "x" };
}), "file is only on a 200 step");
mustFail("D130: the case drops its scope outcome", "cases", [`${MA}request.json`, `${MA}expected.admin.protocol.json`, `${MA}expected.manager.protocol.json`, `${MA}expected.readonly.protocol.json`], () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"]) editJson(`${MA}${file}`, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "media-other-team");
  });
}, "missing [\"404-scope\"]");
mustFail("D130: media-access with another subject", "cases", [`${MA}case.json`], () => editJson(`${MA}case.json`, (c) => { c.subject = "table"; }), "belongs to subject \"media\"");
mustFail("D130: media-access directory deleted", "cases", ["fixtures/access/media-access"], () => {
  rmSync(at("fixtures/access/media-access"), { recursive: true });
}, "required access case is missing");
mustFail("D130: a media url under /_xk/", "schema", [`${MA}input.json`], () => editJson(`${MA}input.json`, (input) => { input.media.url = "/_xk/media/{id}"; }), "media-access/input.json");
// XIT-312: HEAD, Range and no session on media, and the two see abilities apart (D164).
const maStep = (doc, id) => doc.steps.find((s) => s.id === id);
const MA_ALL = ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"].map((f) => `${MA}${f}`);
const maDrop = (id) => () => {
  for (const file of MA_ALL) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== id);
  });
};
mustFail("D164: a HEAD answer with the file", "cases", [`${MA}expected.manager.protocol.json`], () => editJson(`${MA}expected.manager.protocol.json`, (protocol) => {
  maStep(protocol, "head-png").file = { kind: "png" };
}), "and no body (HEAD, D164)");
mustFail("D164: a HEAD answer without nosniff", "cases", [`${MA}expected.admin.protocol.json`], () => editJson(`${MA}expected.admin.protocol.json`, (protocol) => {
  delete maStep(protocol, "head-png").headers["X-Content-Type-Options"];
}), "and no body (HEAD, D164)");
mustFail("D164: a HEAD of an unknown id answered 200", "cases", [`${MA}expected.readonly.protocol.json`], () => editJson(`${MA}expected.readonly.protocol.json`, (protocol) => {
  maStep(protocol, "head-unknown").status = 200;
}), "a bare 404 with exactly Cache-Control: no-store (unknown");
mustFail("D164: the media case without a HEAD that serves", "cases", MA_ALL, maDrop("head-png"), "head-200");
mustFail("D164: the media case without a refused HEAD", "cases", MA_ALL, maDrop("head-unknown"), "head-404");
mustFail("D164: a media step without cookies served", "cases", [`${MA}expected.admin.protocol.json`], () => editJson(`${MA}expected.admin.protocol.json`, (protocol) => {
  Object.assign(maStep(protocol, "anonymous-png"), maStep(protocol, "media-png"), { id: "anonymous-png" });
}), "a bare 404 with exactly Cache-Control: no-store without a session");
mustFail("D164: the media case without a step without cookies", "cases", MA_ALL, maDrop("anonymous-png"), "404-anonymous");
mustFail("D164: a Range on a served id answered 404", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => {
  maStep(request, "range-unknown").url = "/media/1";
}), "statusIn [200,206] and file png");
mustFail("D164: the media case without a ranged refusal", "cases", MA_ALL, maDrop("range-unknown"), "range-404");
mustFail("D164: HEAD and Range together", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => {
  maStep(request, "head-unknown").headers.Range = "bytes=0-3";
}), "HEAD or Range, not both");
mustFail("D164: HEAD on a page", "cases", ["fixtures/access/security-headers/request.json"], () => editJson("fixtures/access/security-headers/request.json", (request) => {
  maStep(request, "document-again").method = "HEAD";
}), "HEAD is only on media steps");
mustFail("D164: a signed HEAD with the file", "cases", [`${SM}expected.manager.protocol.json`], () => editJson(`${SM}expected.manager.protocol.json`, (protocol) => {
  maStep(protocol, "head-png").file = { kind: "png" };
}), "and no body (HEAD, D164)");
mustFail("D164: the signed case without a HEAD", "cases", [`${SM}request.json`, `${SM}expected.manager.protocol.json`, `${SM}expected.readonly.protocol.json`], () => {
  for (const file of [`${SM}request.json`, `${SM}expected.manager.protocol.json`, `${SM}expected.readonly.protocol.json`]) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "head-png");
  });
}, "head-ok");
mustFail("D164: a signed Range on a live URL pinned as a refusal", "cases", [`${SM}request.json`], () => editJson(`${SM}request.json`, (request) => {
  delete maStep(request, "range-truncate").tamper;
}), "statusIn [200,206] and file png with range 0-3 (D217)");
mustFail("D164: the redirect case without a ranged refusal", "cases", [`${SR}request.json`, `${SR}expected.manager.protocol.json`, `${SR}expected.readonly.protocol.json`, `${SR}case.json`], () => {
  for (const file of [`${SR}request.json`, `${SR}expected.manager.protocol.json`, `${SR}expected.readonly.protocol.json`]) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "range-truncate");
  });
  editJson(`${SR}case.json`, (manifest) => {
    manifest.leaks[0].steps = manifest.leaks[0].steps.filter((s) => s !== "range-truncate");
  });
}, "range-404");
mustFail("D164: the field's see and the media's see given together", "cases", [`${SM}actor.json`], () => editJson(`${SM}actor.json`, (actors) => {
  actors.readonly.abilities = actors.readonly.abilities.filter((a) => a !== "items.media.view");
}), "no-url-field-see");
mustFail("D164: a revocation that also takes the field's see", "cases", [`${SM}actor.json`], () => editJson(`${SM}actor.json`, (actors) => {
  actors.stripped.abilities = actors.stripped.abilities.filter((a) => a !== "items.gallery.view");
}), "404-revoked-media-see");
// XIT-312: detail blocks other than activity, media cells (D165).
const DB = "fixtures/access/detail-blocks/";
const MC = "fixtures/access/media-cells/";
const dbBlock = (page, id) => page.blocks.find((b) => b.id === id);
mustFail("D165: a fields block lists a hidden column", "cases", [`${DB}expected.manager.schema.json`], () => editJson(`${DB}expected.manager.schema.json`, (page) => {
  dbBlock(page, "facts").items.push({ label: "Internal code", name: "internal_code", value: { v: "AC-001" } });
}), "the detail blocks for manager are");
mustFail("D165: a masked value sent raw in a fields block", "cases", [`${DB}expected.readonly.schema.json`], () => editJson(`${DB}expected.readonly.schema.json`, (page) => {
  dbBlock(page, "facts").items.find((i) => i.name === "phone").value = { v: "+380501234567" };
}), "the detail blocks for readonly are");
mustFail("D165: a component prop carries a masked value", "cases", [`${DB}expected.manager.schema.json`], () => editJson(`${DB}expected.manager.schema.json`, (page) => {
  dbBlock(page, "card").props.phone = "+380501234567";
}), "the detail blocks for manager are");
mustFail("D165: a component prop carries a hidden column", "cases", [`${DB}expected.readonly.schema.json`], () => editJson(`${DB}expected.readonly.schema.json`, (page) => {
  dbBlock(page, "card").props.code = "AC-001";
}), "the detail blocks for readonly are");
mustFail("D165: a media block for an actor without media.see", "cases", [`${DB}expected.readonly.schema.json`], () => editJson(`${DB}expected.readonly.schema.json`, (page) => {
  page.blocks.splice(2, 0, { id: "files", items: [{ id: 1, mime: "image/png", name: "photo.png", url: "/media/1" }], title: "Files", type: "media" });
}), "the detail blocks for readonly are");
mustFail("D165: a media block lists another record's file", "cases", [`${DB}expected.manager.schema.json`], () => editJson(`${DB}expected.manager.schema.json`, (page) => {
  dbBlock(page, "files").items.push({ id: 2, mime: "image/png", name: "gamma.png", url: "/media/2" });
}), "the detail blocks for manager are");
mustFail("D165: an empty media block kept", "cases", [`${DB}expected.manager.five.schema.json`], () => editJson(`${DB}expected.manager.five.schema.json`, (page) => {
  page.blocks.splice(2, 0, { id: "files", items: [], title: "Files", type: "media" });
}), "the detail blocks for manager are");
mustFail("D165: a block without its see", "cases", [`${DB}expected.manager.schema.json`], () => editJson(`${DB}expected.manager.schema.json`, (page) => {
  page.blocks.push({ id: "audit", items: [{ label: "Name", name: "name", value: { v: "Alpha Widget" } }], title: "Audit", type: "fields" });
}), "the detail blocks for manager are");
mustFail("D165: an undeclared block", "cases", [`${DB}expected.admin.schema.json`], () => editJson(`${DB}expected.admin.schema.json`, (page) => {
  page.blocks.push({ component: "Debug", id: "debug", props: {}, type: "component" });
}), "the detail blocks for admin are");
mustFail("D165: a detail page outside the scope answered", "cases", [`${DB}expected.manager.protocol.json`], () => editJson(`${DB}expected.manager.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "page-outside"), { status: 200 });
}), "outside manager's scope answers 404");
mustFail("D165: a block over a formatted column", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => {
  input.table.columns.find((c) => c.name === "status").format = "id";
}), "is a text column of table");
mustFail("D165: the detail blocks case without a record lacking media", "cases", [`${DB}request.json`, `${DB}expected.admin.protocol.json`, `${DB}expected.manager.protocol.json`, `${DB}expected.readonly.protocol.json`, ...["admin", "manager", "readonly"].map((actor) => `${DB}expected.${actor}.five.schema.json`)], () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"]) editJson(`${DB}${file}`, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "page-five");
  });
  for (const actor of ["admin", "manager", "readonly"]) rmSync(at(`${DB}expected.${actor}.five.schema.json`));
}, "media-empty");
mustFail("D165: detail-blocks directory deleted", "cases", ["fixtures/access/detail-blocks"], () => {
  rmSync(at("fixtures/access/detail-blocks"), { recursive: true });
}, "required access case is missing");
mustFail("D165: a media column for an actor without media.see", "cases", [`${MC}expected.viewer.schema.json`], () => editJson(`${MC}expected.viewer.schema.json`, (schema) => {
  schema.columns.push({ name: "photos", title: "Photos", type: "media" });
}), "a media column is in the table exactly");
mustFail("D165: a media cell for an actor without the column's see", "cases", [`${MC}expected.readonly.rows.json`], () => editJson(`${MC}expected.readonly.rows.json`, (data) => {
  data.rows[0].cells.photos = { media: [{ id: 1, mime: "image/png", name: "photo.png", url: "/media/1" }] };
}), "no photos cell for readonly");
mustFail("D165: a media cell with another row's file", "cases", [`${MC}expected.manager.rows.json`], () => editJson(`${MC}expected.manager.rows.json`, (data) => {
  data.rows[0].cells.photos.media.push({ id: 2, mime: "image/png", name: "gamma.png", url: "/media/2" });
}), "the photos cell is");
mustFail("D165: a media cell URL off the endpoint", "cases", [`${MC}expected.admin.rows.json`], () => editJson(`${MC}expected.admin.rows.json`, (data) => {
  data.rows[0].cells.photos.media[0].url = "/storage/photo.png";
}), "the photos cell is");
mustFail("D165: both abilities given to every actor", "cases", [`${MC}actor.json`], () => editJson(`${MC}actor.json`, (actors) => {
  actors.readonly.abilities.push("items.photos.view");
}), "a media column is in the table exactly");
mustFail("D165: media-cells directory deleted", "cases", ["fixtures/access/media-cells"], () => {
  rmSync(at("fixtures/access/media-cells"), { recursive: true });
}, "required access case is missing");
// XIT-312: child calls, edit handles, sibling forms and the depth limit (D166).
const CD = "fixtures/access/child-depth/";
const chStep = (doc, id) => doc.steps.find((s) => s.id === id);
mustFail("D166: a child call served with a forged handle", "cases", [`${CH}expected.admin.protocol.json`], () => editJson(`${CH}expected.admin.protocol.json`, (protocol) => {
  Object.assign(chStep(protocol, "child-options-forged"), chStep(protocol, "child-options"), { id: "child-options-forged" });
}), "a forged handle on options");
mustFail("D166: a refused upload without no-store", "cases", [`${CH}expected.manager.protocol.json`], () => editJson(`${CH}expected.manager.protocol.json`, (protocol) => {
  delete chStep(protocol, "child-upload-forged").headers;
}), "a forged handle on upload");
mustFail("D166: a live child call refused", "cases", [`${CH}expected.admin.protocol.json`], () => editJson(`${CH}expected.admin.protocol.json`, (protocol) => {
  const step = chStep(protocol, "child-validate");
  delete step.body;
  delete step.schema;
  step.status = 404;
}), "the child form's own answer (D166)");
mustFail("D166: the case without a refused generate", "cases", [`${CH}request.json`, `${CH}expected.admin.protocol.json`, `${CH}expected.manager.protocol.json`, `${CH}expected.creator.protocol.json`, `${CH}expected.editor.protocol.json`], () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.creator.protocol.json", "expected.editor.protocol.json"]) editJson(`${CH}${file}`, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "child-generate-forged");
  });
}, "404-op:generate");
mustFail("D166: a child call to an undeclared field", "cases", [`${CH}request.json`], () => editJson(`${CH}request.json`, (request) => {
  chStep(request, "child-generate").url = "/_xk/form/teams.create/generate/name";
}), "a child call with X-Xitekit-Parent is GET options");
mustFail("D166: an edit handle loading without key", "cases", [`${CH}expected.manager.protocol.json`], () => editJson(`${CH}expected.manager.protocol.json`, (protocol) => {
  Object.assign(chStep(protocol, "child-edit-no-key"), chStep(protocol, "child-edit-load"), { id: "child-edit-no-key" });
}), "a edit-no-key handle");
mustFail("D166: an edit handle saving a create", "cases", [`${CH}expected.admin.protocol.json`], () => editJson(`${CH}expected.admin.protocol.json`, (protocol) => {
  Object.assign(chStep(protocol, "child-save-edit"), { body: { model: { key: 31, label: "Team Edit" }, status: "created" }, schema: "form.schema.json#/$defs/saveResponse", status: 200 });
  delete chStep(protocol, "child-save-edit").ignore;
}), "a edit-save handle");
mustFail("D166: the edit ref sharing the create handle", "cases", [`${CH}expected.admin.schema.json`], () => editJson(`${CH}expected.admin.schema.json`, (form) => {
  form.fields[1].edit.parent = form.fields[1].create.parent;
}), "with its own parent handle");
mustFail("D166: an edit ref for an actor who may not write the field", "cases", [`${CH}expected.creator.schema.json`], () => editJson(`${CH}expected.creator.schema.json`, (form) => {
  form.fields[1].edit = { form: "teams.create", mode: "modal", parent: "eeeeeeeeeeeeeeeeeeeeee" };
}), "no edit ref");
mustFail("D166: a sibling form served with the handle", "cases", [`${CH}expected.manager.protocol.json`], () => editJson(`${CH}expected.manager.protocol.json`, (protocol) => {
  Object.assign(chStep(protocol, "sibling-handle"), chStep(protocol, "sibling-load"), { id: "sibling-handle" });
}), "a handle presented to another form");
mustFail("D166: the case without the sibling's standalone load", "cases", [`${CH}request.json`, ...["admin", "manager", "creator", "editor"].map((a) => `${CH}expected.${a}.protocol.json`), ...["admin", "manager", "creator"].map((a) => `${CH}expected.${a}.sibling.schema.json`)], () => {
  for (const file of ["request.json", ...["admin", "manager", "creator", "editor"].map((a) => `expected.${a}.protocol.json`)]) editJson(`${CH}${file}`, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "sibling-load");
  });
  for (const a of ["admin", "manager", "creator"]) rmSync(at(`${CH}expected.${a}.sibling.schema.json`));
}, "sibling-200");
mustFail("D166: the required child case without edit", "cases", [`${CH}input.json`], () => editJson(`${CH}input.json`, (input) => {
  delete input.form.fields[1].child.edit;
}), "declares child options, generate, upload, edit, editAbility and sibling");
mustFail("D166: a ref at depth 3", "cases", [`${CD}expected.admin.limit.schema.json`], () => editJson(`${CD}expected.admin.limit.schema.json`, (form) => {
  form.fields[1].create = { form: "categories.create", mode: "modal", parent: "pppppppppppppppppppppp" };
}), "at depth 3 without a create ref");
mustFail("D166: no ref at depth 2", "cases", [`${CD}expected.admin.protocol.json`], () => editJson(`${CD}expected.admin.protocol.json`, (protocol) => {
  chStep(protocol, "depth-1").bodyFile = "expected.admin.limit.schema.json";
}), "at depth 1 with a create ref");
mustFail("D166: a nested child at another endpoint", "cases", [`${CD}input.json`], () => editJson(`${CD}input.json`, (input) => {
  input.form.fields[1].child.endpoint = "/_xk/form/categories.other";
}), "the parent form itself");
mustFail("D166: child-depth directory deleted", "cases", ["fixtures/access/child-depth"], () => {
  rmSync(at("fixtures/access/child-depth"), { recursive: true });
}, "required access case is missing");
// XIT-312: lazy figures over hidden or masked columns, and max-age below refreshMs (D167).
const DWF = "fixtures/access/dashboard-widgets/";
const dwStep = (doc, id) => doc.steps.find((s) => s.id === id);
mustFail("D167: a chart over a masked column on the page", "cases", [`${DWF}expected.readonly.schema.json`], () => editJson(`${DWF}expected.readonly.schema.json`, (page) => {
  page.widgets.push({ chart: "bar", id: "items-by-currency", span: 8, title: "Items by currency", type: "chart", url: "/_xk/dashboard/admin.dashboard/widgets/items-by-currency" });
}), "derived from values the actor would see masked or not at all is absent");
mustFail("D167: a chart over a masked column answered", "cases", [`${DWF}expected.readonly.protocol.json`], () => editJson(`${DWF}expected.readonly.protocol.json`, (protocol) => {
  Object.assign(dwStep(protocol, "currency"), { body: { labels: ["USD", "EUR", "JPY"], series: [{ key: "items", label: "Items", values: [2, 0, 1] }] }, schema: "dashboard.schema.json#/$defs/chartWidgetResponse", status: 200 });
}), "answers a bare 403 to readonly");
mustFail("D167: a stat over a hidden column answered", "cases", [`${DWF}expected.readonly.protocol.json`], () => editJson(`${DWF}expected.readonly.protocol.json`, (protocol) => {
  Object.assign(dwStep(protocol, "coded"), { body: { value: 2 }, schema: "dashboard.schema.json#/$defs/statWidgetResponse", status: 200 });
}), "answers a bare 403 to readonly");
mustFail("D167: the masked column unmasked for no one", "cases", [`${DWF}actor.json`], () => editJson(`${DWF}actor.json`, (actors) => {
  actors.manager.abilities = actors.manager.abilities.filter((a) => a !== "items.cost.unmask");
}), "derived from values the actor would see masked or not at all is absent");
mustFail("D167: a refreshing stat cached as long as its refresh", "cases", [`${DWF}expected.manager.protocol.json`], () => editJson(`${DWF}expected.manager.protocol.json`, (protocol) => {
  dwStep(protocol, "stat-refresh").headers["Cache-Control"] = "private, max-age=60";
}), "pins Cache-Control: no-store, with no max-age");
mustFail("D167: a refreshing chart cached publicly", "cases", [`${DWF}expected.admin.protocol.json`], () => editJson(`${DWF}expected.admin.protocol.json`, (protocol) => {
  dwStep(protocol, "chart").headers["Cache-Control"] = "public, max-age=5";
}), "pins Cache-Control: no-store, with no max-age");
mustFail("D167: a refreshing chart with s-maxage", "cases", [`${DWF}expected.manager.protocol.json`], () => editJson(`${DWF}expected.manager.protocol.json`, (protocol) => {
  dwStep(protocol, "chart-refresh").headers["Cache-Control"] = "private, max-age=5, s-maxage=600";
}), "pins Cache-Control: no-store, with no max-age");
mustFail("D167: a refreshing stat without Cache-Control", "cases", [`${DWF}expected.readonly.protocol.json`], () => editJson(`${DWF}expected.readonly.protocol.json`, (protocol) => {
  delete dwStep(protocol, "stat").headers;
}), "refreshes every 60000 ms");
mustFail("D167: a refreshing stat with max-age and no private", "cases", [`${DWF}expected.admin.protocol.json`], () => editJson(`${DWF}expected.admin.protocol.json`, (protocol) => {
  dwStep(protocol, "stat-moved").headers["Cache-Control"] = "max-age=5";
}), "refreshes every 60000 ms");
mustFail("D167: a refreshing stat cached privately", "cases", [`${DWF}expected.manager.protocol.json`], () => editJson(`${DWF}expected.manager.protocol.json`, (protocol) => {
  dwStep(protocol, "stat").headers["Cache-Control"] = "private, max-age=15";
}), "pins Cache-Control: no-store, with no max-age");
// XIT-312: review round over D162-D167 (Sonnet correctness, Fable security).
mustFail("D164: the media case without a refused HEAD of a stored id", "cases", MA_ALL, maDrop("head-other-team"), "head-404-scope");
mustFail("D164: a refused HEAD of a stored id answered", "cases", [`${MA}expected.manager.protocol.json`], () => editJson(`${MA}expected.manager.protocol.json`, (protocol) => {
  Object.assign(maStep(protocol, "head-other-team"), maStep(protocol, "head-png"), { id: "head-other-team" });
}), "media 2 answers a bare 404");
mustFail("D164: a cookieless step on a refused id served", "cases", [`${MA}expected.readonly.protocol.json`], () => editJson(`${MA}expected.readonly.protocol.json`, (protocol) => {
  maStep(protocol, "anonymous-png").status = 200;
}), "no-store without a session to readonly");
const SIGNED_ALL = (dir) => ["request.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"].map((f) => `${dir}${f}`);
const signedDrop = (dir, id) => () => {
  for (const file of SIGNED_ALL(dir)) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== id);
  });
};
mustFail("D164: the signed case without a cookieless HEAD", "cases", SIGNED_ALL(SM), signedDrop(SM, "head-guest"), "head-404-guest");
mustFail("D164: the signed case without a HEAD in a new login session", "cases", SIGNED_ALL(SM), signedDrop(SM, "head-new-session"), "head-404-session");
mustFail("D164: a cookieless signed HEAD served", "cases", [`${SM}expected.manager.protocol.json`], () => editJson(`${SM}expected.manager.protocol.json`, (protocol) => {
  Object.assign(maStep(protocol, "head-guest"), maStep(protocol, "head-png"), { id: "head-guest" });
}), "a bare 404 with Cache-Control: no-store (guest)");
mustFail("D164: the signed case without a load lacking media.see", "cases", SIGNED_ALL(SM), signedDrop(SM, "open-stripped"), "no-url-media-see");
mustFail("D164: a load lacking media.see lists the media", "cases", [`${SM}expected.manager.stripped.schema.json`], () => editJson(`${SM}expected.manager.stripped.schema.json`, (form) => {
  form.fields.push({ existing: [{ id: 1, mime: "image/png", name: "photo.png", url: "/media/signed" }], label: "Photos", name: "gallery", type: "media_gallery" });
}), "no gallery field and no media URL");
mustFail("D164: a signed Range refused only as unissued", "cases", [`${SM}request.json`], () => editJson(`${SM}request.json`, (request) => {
  const step = maStep(request, "range-truncate");
  delete step.tamper;
  step.url = "{{unknown}}";
}), "range-404");
mustFail("D165: a media column hidden by both abilities at once", "cases", [`${MC}actor.json`], () => editJson(`${MC}actor.json`, (actors) => {
  actors.viewer.abilities = actors.viewer.abilities.filter((a) => a !== "items.photos.view");
}), "absent-media-see");
mustFail("D165: a block over an undeclared column", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => {
  input.detail.blocks.find((b) => b.type === "fields").fields.push("missing_column");
}), "missing_column is a text column of table");
mustFail("D166: a child call refused only for a peer handle", "cases", [`${CH}request.json`], () => editJson(`${CH}request.json`, (request) => {
  const forged = chStep(request, "child-options-forged");
  forged.headers["X-Xitekit-Parent"] = "forged!";
}), "404-op:options:forged");
mustFail("D166: the depth case saving at depth 1", "cases", [`${CD}request.json`], () => editJson(`${CD}request.json`, (request) => {
  chStep(request, "save-depth-3").headers["X-Xitekit-Parent"] = "{{depth1}}";
}), "200-save-depth-3");
mustFail("D166: one capture name at every depth", "cases", [`${CD}expected.admin.protocol.json`], () => editJson(`${CD}expected.admin.protocol.json`, (protocol) => {
  chStep(protocol, "depth-1").capture = { depth1: "/fields/1/create/parent" };
}), "captured under a new name");
mustFail("D163: the signed-out call off the /_xk/ endpoints", "cases", [`${SH}request.json`], () => editJson(`${SH}request.json`, (request) => {
  soStep(request, "json-signed-out").headers = { Accept: "application/json" };
}), "json-signed-out");
mustFail("D163: the foreign-origin POST without X-Xitekit", "cases", [`${SH}request.json`], () => editJson(`${SH}request.json`, (request) => {
  delete soStep(request, "json-foreign-origin").headers["X-Xitekit"];
}), "json-foreign-origin");
mustFail("D163: an error document without the strict CSP", "cases", [SHP("admin")], () => editJson(SHP("admin"), (protocol) => {
  const step = soStep(protocol, "document-again");
  step.status = 404;
  delete step.csp;
}), "csp: strict");
const NS_OUT = ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json"].map((f) => `fixtures/access/notifications-scope/${f}`);
mustFail("D162: the notifications case without the other channel after sign-out", "cases", NS_OUT, () => {
  for (const file of NS_OUT) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "channel-out-manager");
  });
}, "channel-signed-out-other");
// XIT-252 part 2: upload tokens (D69, D128).
const UT = "fixtures/access/upload-token/";
mustFail("D128: a reused upload token attaches again", "cases", [`${UT}expected.admin.protocol.json`], () => editJson(`${UT}expected.admin.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "save-reused"), { status: 200, schema: "form.schema.json#/$defs/saveResponse", body: { model: { key: 2, label: "Beta Gadget", updatedAt: "2026-12-04T12:00:00Z" }, status: "updated" } });
}), "a reused token");
mustFail("D128: a token from an earlier login session attaches", "cases", [`${UT}expected.admin.protocol.json`], () => editJson(`${UT}expected.admin.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "save-new-session"), { status: 200, schema: "form.schema.json#/$defs/saveResponse", body: { model: { key: 2, label: "Beta Gadget", updatedAt: "2026-12-04T12:00:00Z" }, status: "updated" } });
}), "a session token");
mustFail("D128: a forged token gets its own message", "cases", [`${UT}expected.admin.protocol.json`], () => editJson(`${UT}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "save-forged").body.errors.photo = ["The token is malformed."];
}), "a forged token");
mustFail("D128: an upload answer without no-store", "cases", [`${UT}expected.admin.protocol.json`], () => editJson(`${UT}expected.admin.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "upload").headers;
}), "no-store");
mustFail("D69: the declared mime is trusted over the content", "cases", [`${UT}expected.admin.protocol.json`], () => editJson(`${UT}expected.admin.protocol.json`, (protocol) => {
  const ok = protocol.steps.find((s) => s.id === "upload");
  Object.assign(protocol.steps.find((s) => s.id === "upload-svg-as-png"), { status: 201, schema: ok.schema, body: ok.body, ignore: ok.ignore, headers: ok.headers });
}), "outside accept");
mustFail("D128: an upload answer without size", "cases", [`${UT}expected.admin.protocol.json`], () => editJson(`${UT}expected.admin.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "upload").body.size;
}), "with /token ignored");
mustFail("D128: a malformed token gets its own answer", "cases", [`${UT}expected.admin.protocol.json`], () => editJson(`${UT}expected.admin.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "save-malformed"), { status: 400 });
}), "a malformed token");
mustFail("D69: an unknown upload field answered", "cases", [`${UT}expected.admin.protocol.json`], () => editJson(`${UT}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "upload-unknown-field").status = 403;
}), "unknown or hidden field");
mustFail("D69: a readonly file field answers 404 on upload", "cases", [`${UT}expected.manager.protocol.json`], () => editJson(`${UT}expected.manager.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "upload").status = 404;
}), "readonly field");
mustFail("D69: an upload without the save ability answered", "cases", [`${UT}expected.readonly.protocol.json`], () => editJson(`${UT}expected.readonly.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "upload").status = 201;
}), "bare 403");
mustFail("D69: upload answered without X-Xitekit", "cases", [`${UT}expected.readonly.protocol.json`], () => editJson(`${UT}expected.readonly.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "upload-no-header").status = 403;
}), "400 first");
mustFail("D69: a readonly file field refuses a save", "cases", [`${UT}expected.manager.protocol.json`], () => editJson(`${UT}expected.manager.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "save-forged"), { status: 422, schema: "validation-error.schema.json", body: { errors: { photo: ["The uploaded file is no longer available. Upload it again."] } } });
}), "value ignored");
mustFail("D128: the case drops its session outcome", "cases", [`${UT}request.json`, `${UT}expected.admin.protocol.json`, `${UT}expected.manager.protocol.json`, `${UT}expected.readonly.protocol.json`], () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.readonly.protocol.json"]) editJson(`${UT}${file}`, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "save-new-session" && s.id !== "upload-second");
    if (doc.vars) delete doc.vars.second;
  });
}, "missing [\"save-422-session\"]");
mustFail("D128: upload-token directory deleted", "cases", ["fixtures/access/upload-token"], () => {
  rmSync(at("fixtures/access/upload-token"), { recursive: true });
}, "required access case is missing");
// XIT-252 part 1: leaks in the older access cases (SEC-2).
mustFail("SEC-2: another team's row in action-per-row-policy", "cases", ["fixtures/access/action-per-row-policy/expected.manager.rows.json"], () => editJson("fixtures/access/action-per-row-policy/expected.manager.rows.json", (data) => {
  data.rows[0].cells.name.v = "Gamma Tool";
}), "leak for manager");
mustFail("SEC-2: a forged selection names another team's row", "cases", ["fixtures/access/locked-selection/expected.manager.protocol.json"], () => editJson("fixtures/access/locked-selection/expected.manager.protocol.json", (protocol) => {
  protocol.steps.find((s) => s.id === "run-forged").body.runId = "Zeta Set";
}), "leak for manager");
mustFail("SEC-2: an undeclared column sent to the admin", "cases", ["fixtures/access/action-per-row-policy/expected.admin.rows.json"], () => editJson("fixtures/access/action-per-row-policy/expected.admin.rows.json", (data) => {
  data.rows[0].cells.internal_code = { v: "AC-001" };
}), "leak for admin");
mustFail("SEC-2: a dropped hidden value echoed", "cases", ["fixtures/access/hidden-not-saved/expected.manager.schema.json"], () => editJson("fixtures/access/hidden-not-saved/expected.manager.schema.json", (form) => {
  form.values.discount_note = "Spring sale";
}), "leak for manager");
// XIT-251 h: no-store on two-factor answers (D76 item 8).
mustFail("D76: the setup answer without no-store", "cases", ["fixtures/access/two-factor-enrollment-guard/expected.member.protocol.json"], () => editJson("fixtures/access/two-factor-enrollment-guard/expected.member.protocol.json", (protocol) => {
  delete protocol.steps.find((s) => s.id === "enable").headers;
}), "Cache-Control: no-store");
mustFail("D76: the challenge page without no-store", "cases", ["fixtures/access/two-factor-challenge/expected.member.protocol.json"], () => editJson("fixtures/access/two-factor-challenge/expected.member.protocol.json", (protocol) => {
  delete protocol.steps.find((s) => s.id === "challenge-page").headers;
}), "Cache-Control: no-store");
mustFail("D76: a redirect from the challenge endpoint without no-store", "cases", ["fixtures/access/two-factor-expiry/expected.member.protocol.json"], () => editJson("fixtures/access/two-factor-expiry/expected.member.protocol.json", (protocol) => {
  delete protocol.steps.find((s) => s.id === "inertia-late").headers;
}), "Cache-Control: no-store");
mustFail("D76: a 403 settings answer without no-store", "cases", ["fixtures/access/two-factor-enrollment-guard/expected.member.protocol.json"], () => editJson("fixtures/access/two-factor-enrollment-guard/expected.member.protocol.json", (protocol) => {
  delete protocol.steps.find((s) => s.id === "disable-while-off").headers;
}), "Cache-Control: no-store");
mustFail("D76: a refused code without no-store", "cases", ["fixtures/access/two-factor-challenge/expected.member.protocol.json"], () => editJson("fixtures/access/two-factor-challenge/expected.member.protocol.json", (protocol) => {
  delete protocol.steps.find((s) => s.id === "code-replayed").headers;
}), "Cache-Control: no-store");
// XIT-251 g: value generators (D81).
const GS = "fixtures/access/generate-scope/";
mustFail("D81: a generator uses a forged input the actor may not write", "cases", [`${GS}expected.manager.protocol.json`], () => editJson(`${GS}expected.manager.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "gen-code").body.value = "forged-name";
}), "from the stored name");
mustFail("D81: a generator answers for a hidden field", "cases", [`${GS}expected.manager.protocol.json`], () => editJson(`${GS}expected.manager.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "gen-note"), { status: 200, schema: "form.schema.json#/$defs/generateResponse", body: { value: "alpha-widget" }, headers: { "Cache-Control": "no-store" } });
}), "the save would not write");
mustFail("D81: a generate answer without no-store", "cases", [`${GS}expected.admin.protocol.json`], () => editJson(`${GS}expected.admin.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "gen-code").headers;
}), "no-store");
mustFail("D81: 403 before the scope", "cases", [`${GS}expected.readonly.protocol.json`], () => editJson(`${GS}expected.readonly.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "gen-out-of-scope").status = 403;
}), "before the ability");
mustFail("D81: a generator ignores the actor's sent input", "cases", [`${GS}expected.admin.protocol.json`], () => editJson(`${GS}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "gen-code").body.value = "alpha-widget";
}), "from the sent name");
mustFail("D81: a generator answers for a readonly field", "cases", [`${GS}expected.manager.protocol.json`], () => editJson(`${GS}expected.manager.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "gen-status"), { status: 200, schema: "form.schema.json#/$defs/generateResponse", body: { value: "alpha-widget" }, headers: { "Cache-Control": "no-store" } });
}), "a readonly field");
mustFail("D81: a generator answers for a masked field", "cases", [`${GS}expected.manager.protocol.json`], () => editJson(`${GS}expected.manager.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "gen-phone"), { status: 200, schema: "form.schema.json#/$defs/generateResponse", body: { value: "alpha-widget" }, headers: { "Cache-Control": "no-store" } });
}), "a masked field");
mustFail("D81: generate answered without X-Xitekit", "cases", [`${GS}expected.manager.protocol.json`], () => editJson(`${GS}expected.manager.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "no-header").status = 404;
}), "400 first");
mustFail("D81: generate without the save ability answered", "cases", [`${GS}expected.readonly.protocol.json`], () => editJson(`${GS}expected.readonly.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "gen-code").status = 404;
}), "bare 403");
mustFail("D81: a field without a generator answered", "cases", [`${GS}expected.admin.protocol.json`], () => editJson(`${GS}expected.admin.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "gen-name"), { status: 200, schema: "form.schema.json#/$defs/generateResponse", body: { value: "forged-name" }, headers: { "Cache-Control": "no-store" } });
}), "no generator");
mustFail("D81: the case loses its generators", "cases", [`${GS}input.json`], () => editJson(`${GS}input.json`, (input) => {
  for (const field of input.form.fields) delete field.generator;
}), "declares a form with generator fields");
const gsStep = (actor, id, change) => editJson(`${GS}expected.${actor}.protocol.json`, (protocol) => change(protocol.steps.find((s) => s.id === id)));
const gsFiles = ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json", "expected.editor.protocol.json", "expected.readonly.protocol.json"].map((f) => `${GS}${f}`);
const gsDrop = (...ids) => { for (const f of gsFiles) editJson(f, (doc) => { doc.steps = doc.steps.filter((s) => !ids.includes(s.id)); }); };
mustFail("D146: the suffix counts a row outside the scope", "cases", [`${GS}expected.manager.protocol.json`], () => gsStep("manager", "gen-code", (s) => { s.body.value = "alpha-widget-3"; }), "from the stored name");
mustFail("D146: no suffix for a taken value", "cases", [`${GS}expected.admin.protocol.json`], () => gsStep("admin", "gen-code", (s) => { s.body.value = "forged-name"; }), "from the sent name");
mustFail("D146: a missing input generates anyway", "cases", [`${GS}expected.admin.protocol.json`], () => gsStep("admin", "gen-code-blank", (s) => { s.status = 200; s.schema = "form.schema.json#/$defs/generateResponse"; s.body = { value: "item" }; s.headers = { "Cache-Control": "no-store" }; }), "the missing input, D81 item 3");
mustFail("D146: a missing input keyed by the generated field", "cases", [`${GS}expected.admin.protocol.json`], () => gsStep("admin", "gen-code-blank", (s) => { s.body = { errors: { internal_code: ["Code is required."] } }; }), "the missing input");
mustFail("D146: the case drops its missing input", "cases", gsFiles, () => { for (const f of gsFiles) editJson(f, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "gen-code-blank"); }); }, "422-input");
mustFail("D146: a hidden row holding the base slug moves it", "cases", [`${GS}expected.manager.protocol.json`], () => gsStep("manager", "gen-code-2", (s) => { s.body.value = "beta-gadget-2"; }), "from the stored name");
mustFail("D146: the record's own value moves the suffix", "cases", [`${GS}expected.editor.protocol.json`], () => gsStep("editor", "gen-code-self", (s) => { s.body.value = "epsilon-kit-2"; }), "from the sent name");
mustFail("D146: a sent input suffixed over hidden rows", "cases", [`${GS}expected.editor.protocol.json`], () => gsStep("editor", "gen-code", (s) => { s.body.value = "forged-name-3"; }), "from the sent name");
mustFail("D146: the case drops its hidden base holder", "cases", gsFiles, () => gsDrop("gen-code-2"), "200-base-hidden");
mustFail("D146: the case drops its own-value record", "cases", gsFiles, () => gsDrop("gen-code-self"), "200-self");
mustFail("D146: the case drops its blank calls refused first", "cases", gsFiles, () => gsDrop("gen-blank-out-of-scope", "gen-note-blank"), "blank-refused-first");
mustFail("D146: a blank call outside the scope answers 422", "cases", [`${GS}expected.manager.protocol.json`], () => gsStep("manager", "gen-blank-out-of-scope", (s) => { s.status = 422; s.schema = "validation-error.schema.json"; s.body = { errors: { name: ["Name is required."] } }; }), "a bare 404");
mustFail("D146: the case loses its editor", "cases", [`${GS}case.json`, `${GS}expected.editor.protocol.json`], () => {
  editJson(`${GS}case.json`, (c) => { c.actors = ["admin", "manager", "readonly"]; });
  rmSync(at(`${GS}expected.editor.protocol.json`));
}, "sends the generator input");
mustFail("D146: no hidden row that would bump the suffix", "cases", [`${GS}seed.sql`], () => editText(`${GS}seed.sql`, (t) => t.replace("'alpha-widget-2'", "'alpha-widget-9'")), "200-suffix-scoped");
mustFail("D81: generate-scope directory deleted", "cases", ["fixtures/access/generate-scope"], () => {
  rmSync(at("fixtures/access/generate-scope"), { recursive: true });
}, "required access case is missing");
// XIT-251 b: lazy stat and chart figures (D56, D78, D110).
const DWB = "fixtures/access/dashboard-widgets/";
mustFail("D78: a chart refresh answers figures outside the scope", "cases", [`${DWB}expected.manager.protocol.json`], () => editJson(`${DWB}expected.manager.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "chart-refresh").body.series[0].values = [3, 1, 2];
}), "on every load");
mustFail("D78: a chart answered without its ability", "cases", [`${DWB}expected.readonly.protocol.json`], () => editJson(`${DWB}expected.readonly.protocol.json`, (protocol) => {
  const manager = JSON.parse(readFileSync(at(`${DWB}expected.manager.protocol.json`), "utf8")).steps.find((s) => s.id === "chart");
  Object.assign(protocol.steps.find((s) => s.id === "chart-refresh"), { status: 200, schema: manager.schema, body: manager.body });
}), "bare 403");
mustFail("D110: a stat refresh counts outside the scope", "cases", [`${DWB}expected.manager.protocol.json`], () => editJson(`${DWB}expected.manager.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "stat-refresh").body.value = 3;
}), "on every load");
mustFail("D24: a lazy widget answered without X-Xitekit", "cases", [`${DWB}expected.admin.protocol.json`], () => editJson(`${DWB}expected.admin.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "stat-no-header"), { status: 200, schema: "dashboard.schema.json#/$defs/statWidgetResponse", body: { value: 3 } });
}), "answers 400 first");
mustFail("D24: the lazy widget's 400 not pinned", "cases", [`${DWB}request.json`, `${DWB}expected.admin.protocol.json`, `${DWB}expected.manager.protocol.json`, `${DWB}expected.readonly.protocol.json`], () => {
  editJson(`${DWB}request.json`, (request) => {
    request.steps = request.steps.filter((s) => s.id !== "chart-no-header");
  });
  for (const actor of ["admin", "manager", "readonly"]) {
    editJson(`${DWB}expected.${actor}.protocol.json`, (protocol) => {
      protocol.steps = protocol.steps.filter((s) => s.id !== "chart-no-header");
    });
  }
}, "pins the 400");
mustFail("D110: the lazy stat ships its value on the page", "cases", [`${DWB}expected.manager.schema.json`], () => editJson(`${DWB}expected.manager.schema.json`, (page) => {
  page.widgets.find((w) => w.id === "open-items").value = 1;
}), "no figures");
mustFail("D110: a refreshing stat loaded once", "cases", [`${DWB}request.json`, `${DWB}expected.admin.protocol.json`, `${DWB}expected.manager.protocol.json`, `${DWB}expected.readonly.protocol.json`], () => {
  editJson(`${DWB}request.json`, (request) => {
    request.steps = request.steps.filter((s) => s.id !== "stat-refresh");
  });
  for (const actor of ["admin", "manager", "readonly"]) {
    editJson(`${DWB}expected.${actor}.protocol.json`, (protocol) => {
      protocol.steps = protocol.steps.filter((s) => s.id !== "stat-refresh");
    });
  }
}, "loaded at least twice");
// XIT-251 a: activity block and older pages (D77 item 6, D99).
const DA = "fixtures/access/detail-activity/";
mustFail("D77: a masked field's entry on the manager's page", "cases", [`${DA}expected.manager.schema.json`], () => editJson(`${DA}expected.manager.schema.json`, (page) => {
  page.blocks[0].items[0] = { at: "2026-11-06T09:00:00Z", text: "Phone changed from +380501234500 to +380501234567" };
}), "newest 3 entries");
mustFail("D99: an older page leaks a hidden field's entry", "cases", [`${DA}expected.manager.protocol.json`], () => editJson(`${DA}expected.manager.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "more").body.items.unshift({ at: "2026-11-02T09:00:00Z", text: "Internal code changed from AC-000 to AC-001" });
}), "entries filtered like embedded ones");
mustFail("D99: another record's cursor continues", "cases", [`${DA}expected.admin.protocol.json`], () => editJson(`${DA}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "other-record").body.items = [{ at: "2026-10-01T09:00:00Z", text: "Created" }];
}), "another record or not issued");
mustFail("D99: a record outside the scope answered", "cases", [`${DA}expected.readonly.protocol.json`], () => editJson(`${DA}expected.readonly.protocol.json`, (protocol) => {
  Object.assign(protocol.steps.find((s) => s.id === "out-of-scope"), { status: 200, schema: "detail.schema.json#/$defs/activityPage", body: { items: [], cursor: null } });
}), "answers a bare 404");
mustFail("D99: the cursor not ignored", "cases", [`${DA}expected.admin.protocol.json`], () => editJson(`${DA}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "page").ignore = [];
}), "opaque cursor is ignored");
mustFail("D99: a cursor survives a new login session", "cases", [`${DA}expected.manager.protocol.json`], () => editJson(`${DA}expected.manager.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "other-session").body.items = [{ at: "2026-11-01T09:00:00Z", text: "Created" }];
}), "another record or not issued");
mustFail("D99: an activity page without no-store", "cases", [`${DA}expected.manager.protocol.json`], () => editJson(`${DA}expected.manager.protocol.json`, (protocol) => {
  delete protocol.steps.find((s) => s.id === "more").headers;
}), "no-store");
mustFail("D99: 400 not pinned outside the scope", "cases", [`${DA}request.json`], () => editJson(`${DA}request.json`, (request) => {
  request.steps.find((s) => s.id === "no-header").url = "/_xk/detail/admin.items.show/1/activity/history?cursor={{history}}";
}), "400-outside");
mustFail("D99: detail-activity directory deleted", "cases", ["fixtures/access/detail-activity"], () => {
  rmSync(at("fixtures/access/detail-activity"), { recursive: true });
}, "required access case is missing");
// XIT-251 c: relation counters and their links (D90).
const RC = "fixtures/access/relation-counts/";
mustFail("D90: a counter counts related rows outside the scope", "cases", [`${RC}expected.manager.rows.json`], () => editJson(`${RC}expected.manager.rows.json`, (data) => {
  data.rows[1].cells.items_count.v = 2;
}), "inside the actor's scope");
mustFail("D90: a zero counter sends no link", "cases", [`${RC}expected.manager.rows.json`], () => editJson(`${RC}expected.manager.rows.json`, (data) => {
  delete data.rows[2].cells.items_count.href;
}), "whether related rows exist");
mustFail("D90: the relation scope is dropped", "cases", [`${RC}input.json`], () => editJson(`${RC}input.json`, (input) => {
  delete input.resource.relations.items.scope;
}), "inside the actor's scope");
mustFail("D90: a link sent to an actor who may not open the page", "cases", [`${RC}expected.readonly.rows.json`], () => editJson(`${RC}expected.readonly.rows.json`, (data) => {
  data.rows[0].cells.items_count.href = "/items?filter%5Bteam%5D=10";
}), "href must be absent");
const rcRow = (actor, key, change) => editJson(`${RC}expected.${actor}.rows.json`, (data) => change(data.rows.find((r) => r.key === key).cells));
mustFail("D145: \"+N\" counts related rows outside the scope", "cases", [`${RC}expected.manager.rows.json`], () => rcRow("manager", 10, (c) => { c.items_list.more = 4; }), "the rest counted");
mustFail("D145: a many relation lists a row outside the scope", "cases", [`${RC}expected.readonly.rows.json`], () => rcRow("readonly", 10, (c) => { c.items_list.items = [{ id: 1, label: "Alpha Widget" }]; }), "inside the actor's scope by key");
mustFail("D145: a many relation lists past its limit", "cases", [`${RC}expected.admin.rows.json`], () => rcRow("admin", 10, (c) => { c.items_list.items.push({ href: "/items/2", id: 2, label: "Beta Gadget" }); c.items_list.more = 3; }), "the first 1 related rows");
mustFail("D145: a list link without the list form", "cases", [`${RC}expected.manager.rows.json`], () => rcRow("manager", 30, (c) => { c.items_list.href = "/items?filter%5Bteam%5D=30&filter%5Bstatus%5D="; }), "related-table link");
mustFail("D145: a list link without the blank defaulted filter", "cases", [`${RC}expected.manager.rows.json`], () => rcRow("manager", 20, (c) => { c.items_list.href = "/items?filter%5Bteam%5D%5B%5D=20"; }), "related-table link");
mustFail("D145: an empty list sends no link", "cases", [`${RC}expected.manager.rows.json`], () => rcRow("manager", 30, (c) => { delete c.items_list.href; }), "related-table link");
mustFail("D145: item links for an actor who may not open the page", "cases", [`${RC}expected.readonly.rows.json`], () => rcRow("readonly", 10, (c) => { c.items_list.items[0].href = "/items/5"; }), "inside the actor's scope by key");
mustFail("D145: a single relation outside the scope keeps its id", "cases", [`${RC}expected.manager.rows.json`], () => rcRow("manager", 20, (c) => { c.lead = { v: "Team lead" }; }), "the cell is absent");
mustFail("D145: a single relation outside the scope keeps its label", "cases", [`${RC}expected.manager.rows.json`], () => rcRow("manager", 30, (c) => { c.lead = { href: "/items/5", v: "Lead" }; }), "the cell is absent");
mustFail("D145: a single relation inside the scope loses its link", "cases", [`${RC}expected.manager.rows.json`], () => rcRow("manager", 10, (c) => { delete c.lead.href; }), "must be {");
mustFail("D145: no row where the lead is hidden", "cases", [`${RC}seed.sql`], () => editText(`${RC}seed.sql`, (t) => t.replace("(20, 'Team Twenty', 4), (30, 'Team Thirty', 5)", "(20, 'Team Twenty', 1), (30, 'Team Thirty', 1)")), "single-relation rule");
mustFail("D145: \"+N\" sent as 0", "cases", [`${RC}expected.admin.rows.json`], () => rcRow("admin", 30, (c) => { c.items_list.more = 0; }), "the rest counted");
mustFail("D145: a many relation lists a later row first", "cases", [`${RC}expected.readonly.rows.json`], () => rcRow("readonly", 10, (c) => { c.items_list.items = [{ id: 8, label: "Theta Lamp" }]; }), "inside the actor's scope by key");
mustFail("D145: a lead link for an actor who may not open the page", "cases", [`${RC}expected.readonly.rows.json`], () => rcRow("readonly", 30, (c) => { c.lead.href = "/items/5"; }), "must be {");
mustFail("D145: no in-scope lead for the actor without item links", "cases", [`${RC}seed.sql`, `${RC}expected.readonly.rows.json`], () => {
  editText(`${RC}seed.sql`, (t) => t.replace("(30, 'Team Thirty', 5)", "(30, 'Team Thirty', 6)"));
  rcRow("readonly", 30, (c) => { delete c.lead; });
}, "pins the missing link");
mustFail("D145: the link sent only where related rows exist", "cases", [`${RC}expected.admin.rows.json`], () => rcRow("admin", 40, (c) => { delete c.items_count.href; }), "whether related rows exist");
mustFail("D145: no team without items", "cases", [`${RC}seed.sql`, `${RC}expected.admin.rows.json`, `${RC}expected.manager.rows.json`, `${RC}expected.readonly.rows.json`], () => {
  editText(`${RC}seed.sql`, (t) => t.replace(", (40, 'Team Forty', NULL)", ""));
  for (const actor of ["admin", "manager", "readonly"]) editJson(`${RC}expected.${actor}.rows.json`, (data) => { data.rows = data.rows.filter((r) => r.key !== 40); data.meta.total = 3; });
}, "no related rows at all");
mustFail("D145: a hidden label not declared as a leak", "cases", [`${RC}case.json`], () => editJson(`${RC}case.json`, (c) => { c.leaks[0].values = c.leaks[0].values.filter((v) => v !== "Delta Part"); }), "must be declared leaks");
mustFail("D145: a single relation without a label column", "cases", [`${RC}input.json`], () => editJson(`${RC}input.json`, (input) => { delete input.resource.relations.lead.label; }), "names the related label column");
mustFail("D90: relation-counts directory deleted", "cases", ["fixtures/access/relation-counts"], () => {
  rmSync(at("fixtures/access/relation-counts"), { recursive: true });
}, "required access case is missing");
// XIT-251 e: owner-scoped create form load (D95) and row confirmation text (D96).
const DWE = "fixtures/access/dashboard-widgets/";
mustFail("D95: an owner outside the scope answered 403", "cases", [`${DWE}expected.manager.protocol.json`], () => editJson(`${DWE}expected.manager.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "invite-form-other-team").status = 403;
}), "owner scope 404 before");
mustFail("D95: no load names an owner outside the scope", "cases", [`${DWE}request.json`], () => editJson(`${DWE}request.json`, (request) => {
  request.steps.find((s) => s.id === "invite-form-other-team").url = "/_xk/form/admin.invitations.form/99";
}), "pins the 404");
mustFail("D95: the admin's other-team form keeps the button endpoint", "cases", [`${DWE}expected.admin.protocol.json`], () => editJson(`${DWE}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "invite-form-other-team").body.endpoint = "/_xk/form/admin.invitations.form/10";
}), "D95 item 3");
const MSB = "fixtures/access/masked-sort-blocked/";
mustFail("D96: a row confirmation built from a masked column", "cases", [`${MSB}input.json`], () => editJson(`${MSB}input.json`, (input) => {
  input.table.commands[0].rowConfirm.message = "Archive {phone}?";
}), "not sensitive");
mustFail("D95: no bare load of another owner", "cases", [`${DWE}request.json`], () => editJson(`${DWE}request.json`, (request) => {
  request.steps.find((s) => s.id === "invite-form-other-team-no-header").headers["X-Xitekit"] = "1";
}), "pins 400 before the owner check");
mustFail("D96: a row offering the command without its confirmation", "cases", [`${MSB}expected.manager.filter.rows.json`], () => editJson(`${MSB}expected.manager.filter.rows.json`, (data) => {
  delete data.rows[0].confirms;
}), "built from the row's own unmasked cells");
// XIT-251 f: dashboard page commands (D100).
const DWC = "fixtures/access/dashboard-widgets/";
mustFail("D100: a command shown without its ability", "cases", [`${DWC}expected.readonly.schema.json`], () => editJson(`${DWC}expected.readonly.schema.json`, (page) => {
  page.buttons.unshift(JSON.parse(readFileSync(at(`${DWC}expected.admin.schema.json`), "utf8")).buttons[0]);
}), "buttons for readonly must be exactly");
mustFail("D100: a command form loads without its ability", "cases", [`${DWC}expected.readonly.protocol.json`], () => editJson(`${DWC}expected.readonly.protocol.json`, (protocol) => {
  const step = protocol.steps.find((s) => s.id === "invite-form");
  step.status = 200;
  step.schema = "form.schema.json";
  step.body = JSON.parse(readFileSync(at(`${DWC}expected.admin.protocol.json`), "utf8")).steps.find((s) => s.id === "invite-form").body;
}), "must answer 403 to readonly");
mustFail("D100: the command form load is not pinned", "cases", [`${DWC}request.json`, `${DWC}expected.admin.protocol.json`, `${DWC}expected.manager.protocol.json`, `${DWC}expected.readonly.protocol.json`], () => {
  editJson(`${DWC}request.json`, (request) => {
    request.steps = request.steps.filter((s) => s.id !== "invite-form");
  });
  for (const actor of ["admin", "manager", "readonly"]) {
    editJson(`${DWC}expected.${actor}.protocol.json`, (protocol) => {
      protocol.steps = protocol.steps.filter((s) => s.id !== "invite-form");
    });
  }
}, "a JSON GET of its form endpoint pins the load");
mustFail("D100: commands out of order", "cases", [`${DWC}expected.admin.schema.json`], () => editJson(`${DWC}expected.admin.schema.json`, (page) => {
  page.buttons.reverse();
}), "buttons for admin must be exactly");
mustFail("D100: the command loads another form", "cases", [`${DWC}expected.admin.protocol.json`], () => editJson(`${DWC}expected.admin.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "invite-form").body.title = "Edit member";
}), "is the declared form with endpoint");
// D126: placeholders and captures.
const SCOPING_REQUEST = "fixtures/access/scoping/request.json";
mustFail("D126: a placeholder without vars", "cases", [SCOPING_REQUEST], () => editJson(SCOPING_REQUEST, (request) => {
  const step = request.steps[0];
  step.url += (step.url.includes("?") ? "&" : "?") + "z={{token}}";
}), "is not declared in vars");
mustFail("D126: an unused var", "cases", [SCOPING_REQUEST], () => editJson(SCOPING_REQUEST, (request) => {
  request.vars = { token: "never-issued" };
}), "is neither used nor captured");
const SCOPING_ADMIN = "fixtures/access/scoping/expected.admin.protocol.json";
mustFail("D126: a capture no later step uses", "cases", [SCOPING_REQUEST, SCOPING_ADMIN], () => {
  editJson(SCOPING_REQUEST, (request) => {
    request.vars = { token: "never-issued" };
  });
  editJson(SCOPING_ADMIN, (protocol) => {
    protocol.steps[protocol.steps.length - 1].capture = { token: "header:X-Example" };
  });
}, "is used by no later step");
const RATE_REQUEST = "fixtures/access/rate-limited-submit/request.json";
mustPass("D126: a declared placeholder in a header value", "cases", [RATE_REQUEST], () => editJson(RATE_REQUEST, (request) => {
  request.vars = { tag: "never-issued" };
  request.steps[0].headers["X-Example"] = "{{tag}}";
}));
mustFail("D126: a malformed placeholder", "cases", [RATE_REQUEST], () => editJson(RATE_REQUEST, (request) => {
  request.steps[0].headers["X-Example"] = "{{ tag }}";
}), "holds a malformed placeholder");
mustFail("D126: a fallback carrying a leak value", "cases", [RATE_REQUEST], () => editJson(RATE_REQUEST, (request) => {
  request.vars = { tag: "Synthetic-Old-4821" };
  request.steps[0].headers["X-Example"] = "{{tag}}";
}), "carries the leak value");
const QUERY_REQUEST = "fixtures/access/table-query-rules/request.json";
mustPass("D126: restart outside an auth case", "cases", [QUERY_REQUEST], () => editJson(QUERY_REQUEST, (request) => {
  request.steps[1].restart = true;
}));
// D121-D123: nested forms.
const NESTED = "fixtures/form/valid/group-repeater.json";
mustFail("D121: a file inside a group", "schema", [NESTED], () => editJson(NESTED, (form) => {
  form.fields[1].fields.push({ type: "file", name: "scan" });
}), "file is not allowed inside a group or repeater");
mustFail("D121: depth 4", "schema", [NESTED], () => editJson(NESTED, (form) => {
  form.fields[1] = { type: "group", name: "a", fields: [{ type: "group", name: "b", fields: [{ type: "group", name: "c", fields: [{ type: "group", name: "d", fields: [{ type: "text", name: "e" }] }] }] }] };
}), "nest at most 3 levels deep");
const WIZARD = "fixtures/form/valid/wizard.json";
mustFail("D123: a field in no step", "schema", [WIZARD], () => editJson(WIZARD, (form) => {
  form.steps[1].fields = ["customer"];
}), "not exactly one");
mustFail("D121: a hidden input inside a repeater", "schema", [NESTED], () => editJson(NESTED, (form) => {
  form.fields[2].fields.push({ type: "text", inputType: "hidden", name: "id" });
}), "no password, hidden or confirmation input");
mustFail("D122: a readonly child in an editable repeater", "schema", [NESTED], () => editJson(NESTED, (form) => {
  form.fields[2].fields[0].readonly = true;
}), "an editable repeater has no readonly");
mustFail("D121: a value key outside the template", "schema", [NESTED], () => editJson(NESTED, (form) => {
  form.values.lines[0].cost = "1.00";
}), "names no field of the template");
mustFail("D122: min over max", "schema", [NESTED], () => editJson(NESTED, (form) => {
  form.fields[2].min = 30;
}), "exceeds max");
mustFail("D123: a duplicate step id", "schema", [WIZARD], () => editJson(WIZARD, (form) => {
  form.steps[1].id = form.steps[0].id;
}), "step ids are not unique");
// D120: included entries cover exactly the rows.
const INCLUDED = "fixtures/table-data/valid/included.json";
mustFail("D120: included misses a row", "schema", [INCLUDED], () => editJson(INCLUDED, (data) => {
  delete data.included.brand["13"];
}), "no entry for row 13");
mustFail("D120: a related key twice", "schema", [INCLUDED], () => editJson(INCLUDED, (data) => {
  data.included.models["12"][1].key = 4;
}), "a related key occurs twice");
// D119: list and progress widgets.
const PROGRESS = "fixtures/dashboard/defs/progress/valid/integers.json";
mustFail("D119: progress value over max", "schema", [PROGRESS], () => editJson(PROGRESS, (w) => {
  w.value = 6;
}), "exceeds max");
mustFail("D119: progress max zero", "schema", [PROGRESS], () => editJson(PROGRESS, (w) => {
  w.value = 0;
  w.max = 0;
}), "must be greater than 0");
const LIST_PAGE = "fixtures/dashboard/valid/list-progress.json";
mustFail("D119: list item money off scale on a page", "schema", [LIST_PAGE], () => editJson(LIST_PAGE, (page) => {
  page.widgets[0].items[0].value.amount = "129.9";
}), "ISO 4217 minor unit");
mustFail("D119: progress over max on a page", "schema", [LIST_PAGE], () => editJson(LIST_PAGE, (page) => {
  page.widgets[1].value = 5;
}), "exceeds max");
// D78: chart data fits its kind.
const LINE = "fixtures/dashboard/defs/chart/valid/line.json";
mustFail("D78: chart values shorter than labels", "schema", [LINE], () => editJson(LINE, (chart) => {
  chart.data.series[0].values.pop();
}), "has 5 values for 6 labels");
const PIE = "fixtures/dashboard/defs/chart/valid/pie.json";
mustFail("D78: a pie with a negative value", "schema", [PIE], () => editJson(PIE, (chart) => {
  chart.data.series[0].values[0] = -1;
}), "values must not be negative");
const GAUGE = "fixtures/dashboard/defs/chart/valid/gauge.json";
mustFail("D78: a gauge without max", "schema", [GAUGE], () => editJson(GAUGE, (chart) => {
  delete chart.data.max;
}), "expected valid, but failed: dashboard/defs/chart/valid/gauge.json");
mustFail("D78: two series with one key", "schema", [LINE], () => editJson(LINE, (chart) => {
  chart.data.series[1].key = chart.data.series[0].key;
}), "series key orders is not unique");
mustFail("D78: date labels out of order", "schema", [LINE], () => editJson(LINE, (chart) => {
  chart.data.labels.reverse();
}), "date labels are not strictly ascending");
mustFail("D78: a gauge value above max", "schema", [GAUGE], () => editJson(GAUGE, (chart) => {
  chart.data.value = 500;
}), "value is outside min and max");
// D108: value-axis keys only on unstacked line and scatter; yMin below yMax, compared exactly.
const AXIS = "fixtures/dashboard/defs/chart/valid/line-y-bounds.json";
mustFail("D108: yMin above yMax by a tiny decimal", "schema", [AXIS], () => editJson(AXIS, (chart) => {
  chart.yMin = "45.5000001";
}), "yMin is not below yMax (D108)");
mustFail("D108: yMin equal to yMax", "schema", [AXIS], () => editJson(AXIS, (chart) => {
  chart.yMin = chart.yMax;
}), "yMin is not below yMax (D108)");
mustFail("D108: axis bounds on a bar chart", "schema", [AXIS], () => editJson(AXIS, (chart) => {
  chart.chart = "bar";
}), "expected valid, but failed: dashboard/defs/chart/valid/line-y-bounds.json");
mustFail("D108: axis bounds on a stacked line", "schema", [AXIS], () => editJson(AXIS, (chart) => {
  chart.stacked = true;
}), "expected valid, but failed: dashboard/defs/chart/valid/line-y-bounds.json");
mustFail("D108: yScale zero with yMin", "schema", [AXIS], () => editJson(AXIS, (chart) => {
  chart.yScale = "zero";
}), "expected valid, but failed: dashboard/defs/chart/valid/line-y-bounds.json");
mustFail("D108: yScale on a gauge", "schema", [GAUGE], () => editJson(GAUGE, (chart) => {
  chart.yScale = "auto";
}), "expected valid, but failed: dashboard/defs/chart/valid/gauge.json");
mustFail("D108: a dashboard line widget with yMin not below yMax", "schema", ["fixtures/dashboard/valid/charts.json"], () =>
  editJson("fixtures/dashboard/valid/charts.json", (page) => {
    const widget = page.widgets.find((w) => w.id === "orders-trend");
    widget.yMin = 30;
    widget.yMax = 12;
  }), "widget orders-trend: yMin is not below yMax (D108)");
mustFail("D108: a detail chart block with yMin not below yMax", "schema", ["fixtures/detail/valid/blocks.json"], () =>
  editJson("fixtures/detail/valid/blocks.json", (page) => {
    const block = page.blocks.find((b) => b.id === "revenue");
    block.chart = "line";
    block.yMin = "9.5";
    block.yMax = "9.5";
  }), "widget revenue: yMin is not below yMax (D108)");
mustFail("D108: yScale zero with a negative yMax", "schema", ["fixtures/dashboard/defs/chart/valid/line-zero-y-max.json"], () =>
  editJson("fixtures/dashboard/defs/chart/valid/line-zero-y-max.json", (chart) => {
    chart.yMax = "-0.5";
  }), "yMax with yScale zero is not above zero (D108)");
mustFail("lib: D108 axis check dropped", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("export function chartAxisProblems(where, chart) {", "export function chartAxisProblems(where, chart) {\n  return [];"));
}, "expected invalid, but passed: dashboard/defs/chart/invalid/y-min-above-y-max.json");
// D109: phone as the account identifier; one-time codes never echoed.
const PHONE_LOGIN = "fixtures/auth/valid/login-phone.json";
const OTP = "fixtures/auth/valid/otp.json";
mustFail("D109: a phone login form that also asks for the email", "schema", [PHONE_LOGIN], () => editJson(PHONE_LOGIN, (form) => {
  form.fields.unshift({ autocomplete: "username", inputType: "email", name: "email", type: "text" });
  form.values.email = "";
}), "auth.login names the account by both email and phone (D109)");
mustFail("D109: the phone identifier as a text input", "schema", [PHONE_LOGIN], () => editJson(PHONE_LOGIN, (form) => {
  form.fields[0] = { autocomplete: "tel", inputType: "text", name: "phone", type: "text" };
  form.values.phone = "";
}), "auth.login input phone is not a phone field (D109)");
mustFail("D109: an echoed one-time code", "schema", [OTP], () => editJson(OTP, (form) => {
  form.values.code = "000000";
}), "one-time codes are never echoed (D109)");
mustFail("D109: an echoed reset code", "schema", ["fixtures/auth/valid/reset-phone-code.json"], () =>
  editJson("fixtures/auth/valid/reset-phone-code.json", (form) => {
    form.values.code = "000000";
  }), "one-time codes are never echoed (D109)");
mustFail("D109: an auth.otp form without its code input", "schema", [OTP], () => editJson(OTP, (form) => {
  form.fields[0].name = "pin";
  form.values = { pin: "" };
}), "auth.otp has no code input with autocomplete one-time-code (D109)");
mustFail("D109: auth.otp dropped from the preset list", "schema", ["schema/form.schema.json"], () => {
  const text = readFileSync(at("schema/form.schema.json"), "utf8");
  writeFileSync(at("schema/form.schema.json"), text.replace('"auth.otp",\n', ""));
}, "expected valid, but failed: auth/valid/otp.json");
mustFail("D109: a reset code page that also asks for the number", "schema", ["fixtures/auth/valid/reset-phone-code.json"], () =>
  editJson("fixtures/auth/valid/reset-phone-code.json", (form) => {
    form.fields.unshift({ autocomplete: "tel", name: "phone", type: "phone" });
    form.values.phone = null;
  }), "auth.reset code page carries the account identifier (D109)");
mustFail("D109: an echoed code on a page", "schema", ["fixtures/page/valid/auth-otp-errors.json"], () =>
  editJson("fixtures/page/valid/auth-otp-errors.json", (page) => {
    page.props.schema.values.code = "000000";
  }), "one-time codes are never echoed (D109)");
mustFail("validate: D109 identifier rule dropped for page forms", "schema", ["scripts/validate.mjs"], () => {
  const text = readFileSync(at("scripts/validate.mjs"), "utf8");
  writeFileSync(at("scripts/validate.mjs"), text.replace("...childRefProblems(payload), ...authIdentifierProblems(payload), ...secretInputProblems(payload), ...presetLabelProblems(payload, value?.props?.xk?.i18n)];", "...childRefProblems(payload)];"));
}, "expected invalid, but passed: page/invalid/auth-login-email-and-phone.json");
mustFail("D109: a phone sign-up that asks for a password", "schema", ["fixtures/auth/valid/register-phone.json"], () =>
  editJson("fixtures/auth/valid/register-phone.json", (form) => {
    form.fields.push({ autocomplete: "new-password", inputType: "password", name: "password", trim: false, type: "text" });
    form.values.password = "";
  }), "auth.register by phone asks for a password; the code page sets it (D109)");
mustFail("D109: a code input on the number form", "schema", [PHONE_LOGIN], () => editJson(PHONE_LOGIN, (form) => {
  form.fields.push({ autocomplete: "one-time-code", inputType: "text", name: "code", type: "text" });
  form.values.code = "";
}), "auth.login carries a one-time-code input; codes are entered on the code page (D109)");
mustFail("D109: an auth.otp page that also asks for the number", "schema", [OTP], () => editJson(OTP, (form) => {
  form.fields.unshift({ autocomplete: "tel", name: "phone", type: "phone" });
  form.values.phone = null;
}), "auth.otp code page carries the account identifier (D109)");
mustFail("D109: an echoed number-change code on profile.edit", "schema", ["fixtures/auth/valid/profile-edit.json"], () =>
  editJson("fixtures/auth/valid/profile-edit.json", (form) => {
    form.fields.push({ autocomplete: "one-time-code", inputType: "text", label: "Code", name: "phone_code", type: "text" });
    form.values.phone_code = "123456";
  }), "one-time codes are never echoed (D109)");
mustPass("D109: an email sign-up keeps a contact phone and an invitation code", "schema", ["fixtures/auth/valid/register.json"], () =>
  editJson("fixtures/auth/valid/register.json", (form) => {
    form.fields.push({ autocomplete: "tel", label: "Contact phone", name: "phone", type: "phone" });
    form.fields.push({ inputType: "hidden", name: "code", type: "text" });
    form.values.phone = null;
    form.values.code = "invite-7Q2X";
  }));
mustFail("lib: D109 identifier check dropped", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("export function authIdentifierProblems(form) {", "export function authIdentifierProblems(form) {\n  return [];"));
}, "expected invalid, but passed: auth/invalid/login-email-and-phone.json");
// D110: refreshMs only on a lazy stat.
mustFail("D110: refreshMs on an embedded stat", "schema", ["fixtures/dashboard/defs/stat/valid/lazy-live.json"], () =>
  editJson("fixtures/dashboard/defs/stat/valid/lazy-live.json", (stat) => {
    delete stat.url;
    stat.value = 12;
  }), "expected valid, but failed: dashboard/defs/stat/valid/lazy-live.json");
for (const [name, value] of [["just under the minimum", 14999], ["just over the maximum", 3600001], ["a fraction", 30000.5]]) {
  mustFail(`D110: refreshMs ${name}`, "schema", ["fixtures/dashboard/defs/stat/valid/lazy-live.json"], () =>
    editJson("fixtures/dashboard/defs/stat/valid/lazy-live.json", (stat) => {
      stat.refreshMs = value;
    }), "expected valid, but failed: dashboard/defs/stat/valid/lazy-live.json");
}
mustFail("D110: the lazy-only rule for refreshMs dropped from the schema", "schema", ["schema/dashboard.schema.json"], () => {
  const schema = JSON.parse(readFileSync(at("schema/dashboard.schema.json"), "utf8"));
  schema.$defs.stat.allOf = schema.$defs.stat.allOf.filter((rule) => !String(rule.description ?? "").includes("(D110)"));
  writeFileSync(at("schema/dashboard.schema.json"), JSON.stringify(schema, null, 2) + "\n");
}, "expected invalid, but passed: dashboard/defs/stat/invalid/refresh-without-url.json");
mustFail("D110: refreshMs bounds dropped from the schema", "schema", ["schema/dashboard.schema.json"], () => {
  const schema = JSON.parse(readFileSync(at("schema/dashboard.schema.json"), "utf8"));
  delete schema.$defs.stat.properties.refreshMs.minimum;
  writeFileSync(at("schema/dashboard.schema.json"), JSON.stringify(schema, null, 2) + "\n");
}, "expected invalid, but passed: dashboard/defs/stat/invalid/refresh-too-fast.json");
// D111: phone accounts answer a known and an unknown number alike; the sender records only D109's codes.
const PE = "fixtures/access/phone-enumeration";
const PE_REQ = `${PE}/request.json`;
const PE_EXP = `${PE}/expected.member.protocol.json`;
const PE_IN = `${PE}/input.json`;
const peGate = (name, id, change, expect) =>
  mustFail(`phone-enumeration: ${name}`, "cases", [PE_EXP], () => editJson(PE_EXP, (p) => { const st = p.steps.find((x) => x.id === id); if (typeof change === "function") change(st); else Object.assign(st, change); }), expect);
const peStep = (name, id, change, expect) =>
  mustFail(`phone-enumeration: ${name}`, "cases", [PE_REQ], () => editJson(PE_REQ, (r) => change(r.steps.find((x) => x.id === id), r)), expect);
const peDrop = (...ids) => () => {
  editJson(PE_REQ, (r) => { r.steps = r.steps.filter((x) => !ids.includes(x.id)); });
  editJson(PE_EXP, (p) => { p.steps = p.steps.filter((x) => !ids.includes(x.id)); });
};
const PE_UNLIKE = "the unknown number answers unlike";
const PE_SMS = "sends: [{\"number\":\"+380501234567\",\"purpose\":\"sign-in\"},{\"number\":\"+380501234567\",\"purpose\":\"sign-in\"},{\"number\":\"+380501234567\",\"purpose\":\"reset\"},{\"number\":\"+380501234567\",\"purpose\":\"reset\"},{\"number\":\"+380501234567\",\"purpose\":\"sign-in\"},{\"number\":\"+380501230017\",\"purpose\":\"sign-up\"},{\"number\":\"+380501230018\",\"purpose\":\"sign-up\"}]";
const PE_M = '{"number":"+380501234567","purpose":';
peGate("password login names the unknown number", "login-unknown", { body: { errors: { phone: ["No account uses this number."] } } }, PE_UNLIKE);
peGate("password login error under email", "login-known", { body: { errors: { email: ["These credentials do not match our records."] } } }, "a login submit answers");
peGate("code sign-in refused for an unknown number", "code-login-unknown", { status: 422, schema: "validation-error.schema.json", body: { errors: { phone: ["No account uses this number."] } } }, PE_UNLIKE);
peGate("code sign-in lands on the login page", "code-login-known", (st) => { st.body.redirect = "/login"; }, "a code-login submit answers");
peGate("reset-code request with the email message", "forgot-known", (st) => { st.body.message = "If an account exists for this email, we have sent a password reset link."; }, "a forgot submit answers");
peGate("phone sign-up says the number is taken", "register-known", { status: 422, schema: "validation-error.schema.json", body: { errors: { phone: ["This number is already registered."] } } }, "a register submit answers");
peGate("phone sign-up redirects to the login page", "register-unknown-inertia", { location: "/login" }, PE_UNLIKE);
peGate("a wrong code after an unknown number answers differently", "code-unknown", { body: { errors: { phone: ["No account uses this number."] } } }, PE_UNLIKE);
peGate("a wrong code with another message", "code-known", (st) => { st.body.errors.code = ["Wrong code."]; }, "a code submit answers");
peGate("a wrong reset code names the email", "reset-code-known", { body: { errors: { email: ["This password reset link is invalid or has expired."] } } }, "a reset-code submit answers");
peGate("the code page visit shows another error key", "code-known-inertia-visit", { has: ["/props/errors/phone"] }, "with has exactly");
peGate("a phone sign-up signs in", "home-after-register", { status: 200, schema: "page.schema.json", location: undefined }, "a sign-up never signs in");
peGate("the reset-tried password works", "login-attempted-password", { status: 200, schema: "auth.schema.json#/$defs/response", body: { redirect: "/dashboard" } }, "that a reset-code pair tried");
mustFail("phone-enumeration: a sign-in code sent to an unknown number", "cases", [PE_EXP], () => editJson(PE_EXP, (p) => { p.effects.sms.splice(1, 0, { number: "+380501230013", purpose: "sign-in" }); }), PE_SMS);
mustFail("phone-enumeration: a sign-up code sent to the existing number", "cases", [PE_EXP], () => editJson(PE_EXP, (p) => { p.effects.sms.splice(5, 0, { number: "+380501234567", purpose: "sign-up" }); }), PE_SMS);
mustFail("phone-enumeration: the per-number interval ignored", "cases", [PE_REQ], () => editJson(PE_REQ, (r) => { delete r.steps.find((x) => x.id === "tick-1").at; }), `sends: [${PE_M}"sign-in"},${PE_M}"reset"}`);
mustFail("phone-enumeration: a daily cap of 2 ignored", "cases", [PE_IN], () => editJson(PE_IN, (i) => { i.auth.codes.dailyCap = 2; }), `sends: [${PE_M}"sign-in"},${PE_M}"sign-in"},{"number":"+380501230017"`);
mustFail("phone-enumeration: no sms effects", "cases", [PE_EXP], () => editJson(PE_EXP, (p) => { delete p.effects.sms; }), PE_SMS);
peStep("a code request exactly on the interval boundary", "tick-1", (st) => { st.at = 60; }, "exactly codes.resendSeconds after the last send");
peStep("the unknown twin uses the member's number", "login-unknown", (st) => { st.body.values.phone = { country: "UA", number: "+380501234567" }; }, "a valid E.164 number of its country that no account has");
peStep("the unknown twin uses an invalid number", "forgot-unknown", (st) => { st.body.values.phone = { country: "UA", number: "+3805012" }; }, "a valid E.164 number of its country that no account has");
peStep("a phone sign-up pair sends a password", "register-unknown", (st, r) => { st.body.values.password = "Join-Pass-7154"; r.steps.find((x) => x.id === "register-known").body.values.password = "Join-Pass-7154"; }, "no password (D109)");
peStep("a code twin after the known number", "code-unknown", (st, r) => { const i = r.steps.findIndex((x) => x.id === "code-login-unknown"); const [moved] = r.steps.splice(i, 1); r.steps.splice(r.steps.findIndex((x) => x.id === "code-known"), 0, moved); }, "the unknown code twin follows the unknown twin of the request");
mustFail("phone-enumeration: two wrong codes for one pending request", "cases", [PE_REQ, PE_EXP], () => {
  editJson(PE_REQ, (r) => { const i = r.steps.findIndex((x) => x.id === "code-known"); r.steps.splice(i + 1, 0, { body: { values: { code: "111111" } }, id: "code-known-again", method: "POST", url: "/_xk/auth/code" }); });
  editJson(PE_EXP, (p) => { const i = p.steps.findIndex((x) => x.id === "code-known"); p.steps.splice(i + 1, 0, { body: { errors: { code: ["This code is invalid or has expired."] } }, id: "code-known-again", schema: "validation-error.schema.json", status: 422 }); });
}, "at most one wrong code per pending request");
for (const [outcome, ids] of [
  ["no code-login-json pair", ["code-login-known", "code-login-unknown", "code-known", "code-unknown"]],
  ["no reset-code-inertia pair", ["reset-code-known-inertia", "reset-code-known-inertia-visit", "reset-code-unknown-inertia", "reset-code-unknown-inertia-visit"]],
  ["no register-json pair", ["register-known", "register-unknown", "code-after-register-known", "code-after-register-unknown", "register-known-again", "register-unknown-again"]],
]) mustFail(`phone-enumeration: ${outcome}`, "cases", [PE_REQ, PE_EXP], peDrop(...ids), outcome.replace("no ", "has no "));
mustFail("phone-enumeration: case missing", "cases", [PE], () => rmSync(at(PE), { recursive: true, force: true }), "fixtures/access/phone-enumeration: required access case is missing");
mustFail("phone-enumeration: an email identifier", "cases", [PE_IN], () => editJson(PE_IN, (i) => { delete i.auth.identifier; }), "declares auth.identifier phone");
mustFail("phone-enumeration: a phone factor on a code step", "cases", [PE_REQ], () => editJson(PE_REQ, (r) => { r.steps.find((x) => x.id === "code-known").factor = { type: "wrong" }; }), "a phone code is not a second factor");
mustFail("phone-enumeration: the member row changed", "cases", [PE_EXP], () => editJson(PE_EXP, (p) => { p.effects.db.users[0].name = "New Person"; }), "every listed column as seeded");
mustFail("phone-enumeration: no request held back by the interval", "cases", [PE_REQ, PE_EXP], peDrop("limit-interval"), "within codes.resendSeconds of a send for another purpose");
mustFail("phone-enumeration: no request held back by the daily cap", "cases", [PE_REQ, PE_EXP], peDrop("limit-cap"), "over codes.dailyCap");
peGate("a held-back request names the limit", "limit-interval", { status: 429, schema: "validation-error.schema.json", body: { errors: { phone: ["Too many codes for this number."] } } }, "whether a code is sent or silently held back");
peStep("a lone request for an unknown number", "limit-cap", (st) => { st.body.values.phone = { country: "UA", number: "+380501230019" }; }, "outside a pair is a JSON submit of the actor's number only");
peStep("a lone code submit", "limit-cap", (st) => { st.url = "/_xk/auth/code"; st.body = { values: { code: "000000" } }; }, "a code submit outside a pair is not modelled");
peStep("a restart between a code request and its code twin", "code-known", (st) => { st.restart = true; }, "no time passes and no restart");
peStep("a code twin after an expired request", "code-login-known-inertia-visit", (st) => { st.at = 3600; }, "no time passes and no restart");
peStep("a code request exactly 24 hours after a send", "limit-cap", (st) => { st.at = 86400; }, "exactly 24 hours after a send");
mustFail("phone-enumeration: a known step with two twins", "cases", [PE_REQ, PE_EXP], () => {
  editJson(PE_REQ, (r) => { const twin = { ...r.steps.find((x) => x.id === "code-unknown"), id: "code-unknown-again" }; r.steps.splice(r.steps.findIndex((x) => x.id === "home-after-register"), 0, twin); });
  editJson(PE_EXP, (p) => { const twin = { ...p.steps.find((x) => x.id === "code-unknown"), id: "code-unknown-again" }; p.steps.splice(p.steps.findIndex((x) => x.id === "home-after-register"), 0, twin); });
}, "already has a twin");
mustFail("phone-enumeration: a sign-up row before its code", "cases", [PE_EXP], () => editJson(PE_EXP, (p) => { p.effects.db.users.push({ id: 4, name: "New Person", phone: "+380501230017" }); }), "lists exactly the seeded rows");
mustFail("phone-enumeration: the actor's number is invalid", "cases", [`${PE}/actor.json`, `${PE}/seed.sql`], () => {
  editJson(`${PE}/actor.json`, (a) => { a.member.phone.number = "+380001234567"; });
  writeFileSync(at(`${PE}/seed.sql`), readFileSync(at(`${PE}/seed.sql`), "utf8").replaceAll("+380501234567", "+380001234567"));
}, "is a valid E.164 number of its country");
mustFail("phone-enumeration: code sign-in shares the login endpoint", "cases", [PE_IN], () => editJson(PE_IN, (i) => { i.auth.codeLogin.endpoint = i.auth.login.endpoint; }), "distinct endpoints");
mustFail("phone-enumeration: wrong codes over the failure budget", "cases", [PE_IN], () => editJson(PE_IN, (i) => { i.auth.codes.failureBudget = 4; }), "stays under codes.failureBudget");
peStep("an unknown number used twice", "forgot-unknown", (st) => { st.body.values.phone.number = "+380501230013"; }, "is used by one twin only");
mustFail("phone-enumeration: register.done declared", "cases", [PE_IN], () => editJson(PE_IN, (i) => { i.auth.register.done = "/login"; }), "auth.register.done is not declared in a phone case");
mustFail("phone-enumeration: no account-name leak", "cases", [`${PE}/case.json`], () => editJson(`${PE}/case.json`, (c) => { c.leaks = c.leaks.filter((l) => !l.values.includes("Member User")); }), "declares the account name Member User a leak");
mustFail("D135: the name leak covers the signed-in page", "cases", [`${PE}/case.json`], () => editJson(`${PE}/case.json`, (c) => { c.leaks[0].steps.push("home-after-login"); }), "lists its guest steps and leaves this one out");
mustFail("D135: the name leak skips a guest step", "cases", [`${AE}/case.json`], () => editJson(`${AE}/case.json`, (c) => { c.leaks[0].steps = c.leaks[0].steps.filter((id) => id !== "login-known"); }), "a leak on every step but the signed-in pages");
mustFail("phone-enumeration: no closing own sign-in", "cases", [PE_REQ, PE_EXP], peDrop("login-own-password"), "ends with a sign-in with the actor's number and own password");
mustFail("account-enumeration: a phone identifier", "cases", ["fixtures/access/account-enumeration/input.json"], () => editJson("fixtures/access/account-enumeration/input.json", (i) => { i.auth.identifier = "phone"; }), "access/account-enumeration is an email case");
peStep("a known twin with another country", "code-login-known", (st) => { st.body.values.phone.country = "US"; }, "the known twin uses the actor's number");
peStep("a login twin body differs beyond the number", "login-unknown", (st) => { st.body.values.password = "Other-Pass-1111"; }, "differs from login-known only in values.phone");
peStep("a code twin sends another code", "code-unknown", (st) => { st.body.values.code = "00000000"; }, "a code twin sends exactly the body of");
peStep("a code pair with a real-looking code", "code-known", (st, r) => { st.body.values.code = "123456"; r.steps.find((x) => x.id === "code-unknown").body.values.code = "123456"; }, "an all-zero code");
peGate("a twin visit after a code-login with another error key", "code-login-unknown-inertia-visit", { has: ["/props/errors/phone"] }, PE_UNLIKE);
mustFail("phone-enumeration: no number leak on code pages", "cases", [`${PE}/case.json`], () => editJson(`${PE}/case.json`, (c) => { c.leaks = c.leaks.filter((l) => !l.steps); }), "declares the numbers");
mustFail("phone-enumeration: no reset code recorded", "cases", [PE_REQ, PE_EXP], () => {
  peDrop("forgot-known", "reset-code-known", "forgot-unknown", "reset-code-unknown", "forgot-known-inertia", "forgot-known-inertia-visit", "reset-code-known-inertia", "reset-code-known-inertia-visit", "forgot-unknown-inertia", "forgot-unknown-inertia-visit", "reset-code-unknown-inertia", "reset-code-unknown-inertia-visit")();
}, "lets the sender record a reset code");
peStep("a lone request with a trailing slash", "limit-cap", (st) => { st.url = "/_xk/auth/login-code/"; st.body.values.phone.country = "US"; }, "a JSON submit of the actor's number only");
mustFail("account-enumeration: sms effects in an email case", "cases", ["fixtures/access/account-enumeration/expected.member.protocol.json"], () => editJson("fixtures/access/account-enumeration/expected.member.protocol.json", (p) => { p.effects = { ...(p.effects ?? {}), sms: [] }; }), "effects.sms belongs to phone cases");
// D112: the breaking batch (0.7.0-alpha.0).
const d112Lib = (name, from, to, expect) => mustFail(`D112: ${name}`, "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  if (!text.includes(from)) throw new Error(`gate anchor missing: ${from}`);
  writeFileSync(at("scripts/lib.mjs"), text.replace(from, to));
}, expect);
d112Lib("secret dependsOn sources allowed", "if (secret.has(source)) problems.push(", "if (false) problems.push(", "expected invalid, but passed: form/invalid/depends-on-");
d112Lib("current_password without autocomplete allowed", `if (field?.name === "current_password" && field.type === "text" && field.inputType === "password" && field.autocomplete !== "current-password")`, "if (false)", "expected invalid, but passed: form/invalid/current-password-without-autocomplete.json");
d112Lib("two-factor autocomplete allowed", "if (want && field.autocomplete !== want)", "if (false)", "expected invalid, but passed: auth/invalid/twofactor-");
d112Lib("unlabelled preset fields allowed", "export function presetLabelProblems(form, i18n) {", "export function presetLabelProblems(form, i18n) {\n  return [];", "expected invalid, but passed: page/invalid/auth-login-unlabelled-field.json");
d112Lib("page dictionary rows ignored", `typeof i18n?.[key] === "string"`, "false", "expected valid, but failed: page/valid/auth-login-field-labelled-by-page-row.json");
d112Lib("one reorder row twice allowed", "export function reorderKeyProblems(request) {", "export function reorderKeyProblems(request) {\n  return [];", "expected invalid, but passed: table/defs/reorderRequest/invalid/order-same-row-twice.json");
d112Lib("stack child names unchecked", `unique(cells, "cell name", "name", "D90, D112");`, "", "expected invalid, but passed: table/invalid/stack-child-name-duplicate.json");
mustFail("D112: secret dependsOn rule dropped for page forms", "schema", ["scripts/validate.mjs"], () => {
  const text = readFileSync(at("scripts/validate.mjs"), "utf8");
  writeFileSync(at("scripts/validate.mjs"), text.replace("...authIdentifierProblems(payload), ...secretInputProblems(payload), ...presetLabelProblems(payload, value?.props?.xk?.i18n)];", "...authIdentifierProblems(payload)];"));
}, "expected invalid, but passed: page/invalid/form-depends-on-sensitive.json");
mustFail("D112: reorder key rule not wired", "schema", ["scripts/validate.mjs"], () => {
  const text = readFileSync(at("scripts/validate.mjs"), "utf8");
  writeFileSync(at("scripts/validate.mjs"), text.replace('  if (ref === "table#/$defs/reorderRequest") return reorderKeyProblems(value);\n', ""));
}, "expected invalid, but passed: table/defs/reorderRequest/invalid/order-same-row-twice.json");
d112Lib("history widget ids unchecked", "HISTORY_RESERVED.has(widget.id)", "false", "expected invalid, but passed: dashboard/invalid/history-id-filter.json");
mustFail("D112: tag suggestions may repeat", "schema", ["schema/field.schema.json"], () => {
  const text = readFileSync(at("schema/field.schema.json"), "utf8");
  writeFileSync(at("schema/field.schema.json"), text.replace('"maxLength": 255\n          },\n          "uniqueItems": true,', '"maxLength": 255\n          },'));
}, "expected invalid, but passed: field/invalid/tags-suggestions-duplicate.json");
mustFail("D112: createForm accepted again", "schema", ["schema/table.schema.json"], () => editJson("schema/table.schema.json", (schema) => {
  schema.properties.createForm = { $ref: "common.schema.json#/$defs/formRef" };
}), "expected invalid, but passed: table/invalid/create-form-removed.json");
d112Lib("one-time inputs allowed as dependsOn sources", "...passwordFieldNames(form.fields), ...oneTimeFieldNames(form)]", "...passwordFieldNames(form.fields)]", "expected invalid, but passed: auth/invalid/twofactor-depends-on-code.json");
d112Lib("command fields unchecked", "if (Array.isArray(command?.fields)) problems.push(", "if (false) problems.push(", "expected invalid, but passed: table/invalid/command-fields-depends-on-password.json");
d112Lib("hidden inputs need a label", `if (field.type === "text" && field.inputType === "hidden") continue;`, "", "expected valid, but failed: page/valid/auth-login-hidden-and-invisible-unlabelled.json");
d112Lib("password rows ignored", `if (password && (field.autocomplete === "new-password" || field.name === "current_password")) continue;`, "", "expected valid, but failed: page/valid/");
d112Lib("a blank label counts", `field.label.trim() !== ""`, "true", "expected invalid, but passed: page/invalid/auth-login-blank-label.json");
mustFail("D112: editForm accepted again", "schema", ["schema/table.schema.json"], () => editJson("schema/table.schema.json", (schema) => {
  schema.properties.editForm = { $ref: "common.schema.json#/$defs/formRef" };
}), "expected invalid, but passed: table/invalid/edit-form-removed.json");
mustFail("D112: empty tag suggestions allowed", "schema", ["schema/field.schema.json"], () => {
  const text = readFileSync(at("schema/field.schema.json"), "utf8");
  writeFileSync(at("schema/field.schema.json"), text.replace('"type": "string",\n            "minLength": 1,\n            "maxLength": 255', '"type": "string",\n            "maxLength": 255'));
}, "expected invalid, but passed: field/invalid/tags-suggestions-empty.json");
mustFail("D112: long tag suggestions allowed", "schema", ["schema/field.schema.json"], () => {
  const text = readFileSync(at("schema/field.schema.json"), "utf8");
  writeFileSync(at("schema/field.schema.json"), text.replace('"minLength": 1,\n            "maxLength": 255', '"minLength": 1'));
}, "expected invalid, but passed: field/invalid/tags-suggestions-too-long.json");
d112Lib("duplicate plain columns allowed", `unique(cells, "cell name", "name", "D90, D112");`, "", "expected invalid, but passed: table/invalid/duplicate-column-name.json");
d112Lib("current_password checked on any field type", `field.type === "text" && field.inputType === "password" && field.autocomplete !== "current-password"`, `field.autocomplete !== "current-password"`, "expected valid, but failed: form/valid/current-password-not-a-password.json");
mustFail("D112: bare command fields unchecked", "schema", ["scripts/validate.mjs"], () => {
  const text = readFileSync(at("scripts/validate.mjs"), "utf8");
  writeFileSync(at("scripts/validate.mjs"), text.replace('  if (ref === "command") return Array.isArray(value?.fields) ? secretInputProblems({ fields: value.fields }) : [];\n', ""));
}, "expected invalid, but passed: command/invalid/bulk-fields-depends-on-password.json");
// D113: mask kinds and vectors.
const maskBranch = (schema, kind) => schema.$defs.mask.oneOf.find((b) => b.properties.kind.const === kind);
mustFail("D113: full mask with keep accepted", "schema", ["schema/common.schema.json"], () => editJson("schema/common.schema.json", (schema) => {
  maskBranch(schema, "full").properties.keep = { type: "integer" };
}), "expected invalid, but passed: common/defs/mask/invalid/full-with-keep.json");
mustFail("D113: partial mask without keep accepted", "schema", ["schema/common.schema.json"], () => editJson("schema/common.schema.json", (schema) => {
  maskBranch(schema, "partial").required = ["kind"];
}), "expected invalid, but passed: common/defs/mask/invalid/partial-without-keep.json");
mustFail("D113: partial keep above 4 accepted", "schema", ["schema/common.schema.json"], () => editJson("schema/common.schema.json", (schema) => {
  maskBranch(schema, "partial").properties.keep.maximum = 8;
}), "expected invalid, but passed: common/defs/mask/invalid/partial-keep-five.json");
const MASK_CASE = "fixtures/mask/apply/case.json";
const maskVectors = JSON.parse(readFileSync(join(root, MASK_CASE), "utf8")).vectors;
const maskVector = (name, value, wrong) => {
  const index = maskVectors.findIndex((v) => JSON.stringify(v.input.value) === JSON.stringify(value));
  if (index < 0) throw new Error(`no mask vector for ${JSON.stringify(value)}`);
  mustFail(`D113: ${name}`, "vectors", [MASK_CASE], () => editJson(MASK_CASE, (c) => { c.vectors[index].expected = wrong; }), `${MASK_CASE} vectors[${index}]\n  expected ${JSON.stringify(wrong)}`);
};
maskVector("a partial vector keeps a short value", "1234567890A", "•••• 890A");
maskVector("a partial vector keeps an untrimmed tail", "      abcd", "•••• cd");
maskVector("a partial vector filters to alphanumerics", "1234567890 56-78", "•••• 5678");
maskVector("a partial vector keeps a non-ASCII tail", "Иван Петрович", "•••• ич");
maskVector("a partial vector counts UTF-16 units", "🔑🔑🔑🔑🔑12", "•••• 12");
maskVector("a phone vector keeps most of a short number", "+4712345678", "•••• •• 5678");
maskVector("a phone vector strips formatting", "+380 50 123 45 67", "•••• •• 4567");
maskVector("a full vector treats 0 as null", 0, null);
maskVector("a full vector shows the length", "x", "•");
mustFail("D113: partial keep 0 accepted", "schema", ["schema/common.schema.json"], () => editJson("schema/common.schema.json", (schema) => {
  maskBranch(schema, "partial").properties.keep.minimum = 0;
}), "expected invalid, but passed: common/defs/mask/invalid/partial-keep-zero.json");
const D113_MASKED_SCHEMA = "fixtures/access/masked-sort-blocked/expected.readonly.schema.json";
const maskedColumnAs = (mask) => () => editJson(D113_MASKED_SCHEMA, (schema) => {
  for (const column of schema.columns) if (column.masked) column.mask = mask;
});
mustFail("D113: phone cells under a full mask", "cases", [D113_MASKED_SCHEMA], maskedColumnAs({ kind: "full" }), "does not have the shape of its full mask");
mustFail("D113: phone cells under a partial mask", "cases", [D113_MASKED_SCHEMA], maskedColumnAs({ kind: "partial", keep: 4 }), "does not have the shape of its partial mask");
mustFail("D113: a masked cell longer than its keep", "cases", ["fixtures/access/masked-sort-blocked/expected.readonly.filter.rows.json"], () => {
  const file = "fixtures/access/masked-sort-blocked/expected.readonly.filter.rows.json";
  writeFileSync(at(file), readFileSync(at(file), "utf8").replace("•••• •• 4567", "•••• •• 34567"));
}, "does not have the shape of its phone mask");
mustFail("D113: a masked form value under a full mask", "cases", ["fixtures/access/form-readonly/expected.readonly.schema.json"], () => editJson("fixtures/access/form-readonly/expected.readonly.schema.json", (form) => {
  for (const field of form.fields) if (field.masked) field.mask = { kind: "full" };
}), "does not have the shape of its full mask");
// D114: non-geographic phone numbers.
mustFail("D114: non-geographic numbers refused by the schema", "schema", ["schema/phone.schema.json"], () => editJson("schema/phone.schema.json", (schema) => {
  schema.oneOf = schema.oneOf.filter((branch) => branch.title !== "NonGeographicPhone");
}), "expected valid, but failed: phone/parse/case.json");
mustFail("D114: a geographic number without a region accepted", "schema", ["schema/phone.schema.json"], () => editJson("schema/phone.schema.json", (schema) => {
  schema.oneOf.find((branch) => branch.title === "GeographicPhone").properties.country = { type: ["string", "null"] };
}), "expected invalid, but passed: phone/invalid/geographic-null-country.json");
mustFail("D114: non-geographic phone accounts accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace('field?.type === "phone" && field.nonGeographic === true', "false"));
}, "expected invalid, but passed: auth/invalid/login-phone-non-geographic.json");
mustFail("D114: the parse oracle ignores nonGeographic", "vectors", ["scripts/check-vectors.mjs"], () => {
  const text = readFileSync(at("scripts/check-vectors.mjs"), "utf8");
  writeFileSync(at("scripts/check-vectors.mjs"), text.replace("if (regionless && !nonGeographic) {", "if (regionless) {"));
}, "fixtures/phone/parse/case.json vectors[");
mustFail("D114: a non-geographic number of any length accepted", "schema", ["schema/phone.schema.json"], () => editJson("schema/phone.schema.json", (schema) => {
  schema.oneOf.find((branch) => branch.title === "NonGeographicPhone").properties.number.pattern = "^\\+(?:800|808|870|878|881|882|883|888|979)[0-9]+$";
}), "expected invalid, but passed: phone/invalid/non-geographic-too-long.json");
mustFail("D114: a non-geographic value on a field without the option accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace('value && typeof value === "object" && value.country === null', "false"));
}, "expected invalid, but passed: form/invalid/phone-non-geographic-value-without-option.json");
mustFail("D114: non-geographic profile phones accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace('(preset.startsWith("auth.") || preset.startsWith("profile."))', 'preset.startsWith("auth.")'));
}, "expected invalid, but passed: auth/invalid/profile-edit-phone-non-geographic.json");
mustFail("D253: an auth.confirm page that asks for a new password accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace('only.autocomplete !== "current-password"', "false"));
}, "expected invalid, but passed: auth/invalid/confirm-new-password.json");
mustFail("D253: an auth.confirm page with an account identifier accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("if (identifier || every.some", "if (false && every.some"));
}, "expected invalid, but passed: auth/invalid/confirm-with-email.json");
mustFail("D253: an auth.confirm page posting elsewhere accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace('if (form.endpoint !== "/_xk/auth/confirm-password")', "if (false)"));
}, "expected invalid, but passed: auth/invalid/confirm-other-endpoint.json");
mustFail("D253: passwordConfirmation false accepted", "schema", ["schema/shared-props.schema.json"], () => editJson("schema/shared-props.schema.json", (schema) => {
  schema.properties.passwordConfirmation = { type: "boolean" };
}), "expected invalid, but passed: shared-props/invalid/password-confirmation-false.json");
mustFail("D114: a resolve patch with a stray non-geographic value accepted", "schema", ["scripts/validate.mjs"], () => {
  const text = readFileSync(at("scripts/validate.mjs"), "utf8");
  writeFileSync(at("scripts/validate.mjs"), text.replace('if (ref === "form#/$defs/resolveResponse") return [...phoneValueProblems(value), ', 'if (ref === "form#/$defs/resolveResponse") return ['));
}, "expected invalid, but passed: form/defs/resolveResponse/invalid/phone-non-geographic-value-without-option.json");
mustFail("D114: a non-geographic phone-case actor", "cases", ["fixtures/access/phone-enumeration/actor.json"], () => editJson("fixtures/access/phone-enumeration/actor.json", (actors) => {
  actors.member.phone = { number: "+80012345678", country: null };
}), "never non-geographic");
// XIT-516: D114, D69 item 7 and D113 reach every place a form carries the value.
mustFail("D114: a stray non-geographic value inside a group accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("if (row && typeof row === \"object\" && !Array.isArray(row)) problems.push(...strayPhoneProblems(", "if (false) problems.push(...strayPhoneProblems("));
}, "expected invalid, but passed: form/invalid/nested-phone-non-geographic-value.json");
mustFail("D114: a nested non-geographic profile phone accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("? allFields(fields).filter(", "? fields.filter("));
}, "expected invalid, but passed: auth/invalid/profile-edit-phone-non-geographic-nested.json");
mustFail("D69: an upload value other than kept {id} or a token accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("...stepProblems(form), ...uploadValueProblems(form)];", "...stepProblems(form)];"));
}, "expected invalid, but passed: form/invalid/upload-value-");
mustFail("D69: an upload resolve patch other than kept {id} or a token accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("...stepProblems(form), ...uploadValueProblems(form)];", "...stepProblems(form)];"));
}, "expected invalid, but passed: form/defs/resolveResponse/invalid/upload-value-outside-existing.json");
mustFail("D113: a masked field with a confirmation input accepted", "schema", ["schema/field.schema.json"], () => editJson("schema/field.schema.json", (schema) => {
  delete schema.$defs.base.allOf[0].then.properties.confirmation;
}), "expected invalid, but passed: field/invalid/masked-confirmation.json");
// D115: consumers ignore unknown keys.
mustFail("D115: a consumer fixture that misses an unknown key", "schema", ["fixtures/table/consumer/added-keys.json"], () => editJson("fixtures/table/consumer/added-keys.json", (fixture) => {
  fixture.unknown = fixture.unknown.slice(1);
}), "with its unknown keys ignored is not valid (D115)");
mustFail("D115: a consumer fixture without an unknown key", "schema", ["fixtures/form/consumer/added-field-key.json"], () => editJson("fixtures/form/consumer/added-field-key.json", (fixture) => {
  delete fixture.payload.fields[0].laterHint;
  fixture.unknown = ["/fields/0/name"];
}), "passes strict validation");
mustFail("D115: a consumer fixture that lists a declared key", "schema", ["fixtures/table/consumer/added-keys.json"], () => editJson("fixtures/table/consumer/added-keys.json", (fixture) => {
  fixture.unknown.push("/title");
}), "which a schema declares");
mustFail("D115: a consumer fixture with an extra member", "schema", ["fixtures/table/consumer/added-keys.json"], () => editJson("fixtures/table/consumer/added-keys.json", (fixture) => {
  fixture.note = "extra";
}), "a consumer fixture is exactly");
mustFail("D115: a consumer pointer that names nothing", "schema", ["fixtures/table/consumer/added-keys.json"], () => editJson("fixtures/table/consumer/added-keys.json", (fixture) => {
  fixture.unknown.push("/laterMissing");
}), "names no object member");
mustFail("D115: a consumer pointer that is not needed", "schema", ["fixtures/shared-props/consumer/added-keys.json"], () => editJson("fixtures/shared-props/consumer/added-keys.json", (fixture) => {
  fixture.payload.i18n["ui.later_key"] = "Later";
  fixture.unknown.push("/i18n/ui.later_key");
}), "is not needed");
mustFail("D115: a consumer pointer through a command", "schema", ["fixtures/table/consumer/added-keys.json"], () => editJson("fixtures/table/consumer/added-keys.json", (fixture) => {
  const scope = Object.keys(fixture.payload.buttons ?? {})[0];
  fixture.payload.buttons[scope][0].laterHint = "Later";
  fixture.unknown.push(`/buttons/${scope}/0/laterHint`);
}), "commands stay fail closed");
mustFail("D115: consumer fixtures removed", "schema", ["fixtures/detail/consumer/added-keys.json"], () => rmSync(at("fixtures/detail/consumer/added-keys.json")), "required fixture is missing: fixtures/detail/consumer/added-keys.json");
// D116: required cases name the version that first required them.
mustFail("D116: a required case without since after 1.0", "cases", ["SPEC_VERSION", "fixtures/access/scoping/case.json"], () => {
  writeFileSync(at("SPEC_VERSION"), "1.0.0\n");
  editJson("fixtures/access/scoping/case.json", (manifest) => {
    delete manifest.since;
  });
}, "required access case has no since (D116)");
mustFail("D116: a since later than the spec version", "cases", ["SPEC_VERSION", "fixtures/access/scoping/case.json"], () => {
  writeFileSync(at("SPEC_VERSION"), "1.0.0\n");
  editJson("fixtures/access/scoping/case.json", (manifest) => {
    manifest.since = "1.2.0";
  });
}, "is later than SPEC_VERSION 1.0.0 (D116)");
mustFail("D116: a since on a patch", "schema", ["fixtures/access/scoping/case.json"], () => editJson("fixtures/access/scoping/case.json", (manifest) => {
  manifest.since = "1.0.1";
}), "expected valid, but failed: access/scoping/case.json");
mustFail("D116: a later since before 1.0", "cases", ["SPEC_VERSION", "fixtures/access/scoping/case.json"], () => {
  writeFileSync(at("SPEC_VERSION"), "0.8.0-alpha.24\n");
  editJson("fixtures/access/scoping/case.json", (manifest) => {
    manifest.since = "1.1.0";
  });
}, "every case required now is the 1.0.0 baseline (D116)");
mustFail("D116: a malformed since after 1.0", "cases", ["SPEC_VERSION", "fixtures/access/scoping/case.json"], () => {
  writeFileSync(at("SPEC_VERSION"), "1.0.0\n");
  editJson("fixtures/access/scoping/case.json", (manifest) => {
    manifest.since = "1.0";
  });
}, "is not a 1.x minor version (D116)");
mustPass("D116: a missing since before 1.0 only warns", "cases", ["SPEC_VERSION", "fixtures/access/scoping/case.json", "fixtures/access/two-factor-shared-lock/case.json", "fixtures/access/signed-media-cells/case.json", "fixtures/access/signed-media-blocks/case.json", "fixtures/access/detail-sections/case.json", "fixtures/access/password-change/case.json", "fixtures/access/column-hidden-stack-child/case.json", "fixtures/access/table-export/case.json", "fixtures/access/table-views/case.json", "fixtures/access/change-log/case.json"], () => {
  writeFileSync(at("SPEC_VERSION"), "0.8.0-alpha.24\n");
  // Before 1.0 every required case is the baseline, a case added later (D191, D210, D211, D212) included.
  for (const id of ["two-factor-shared-lock", "signed-media-cells", "signed-media-blocks", "detail-sections", "password-change", "column-hidden-stack-child", "table-export", "table-views", "change-log"]) editJson(`fixtures/access/${id}/case.json`, (manifest) => { manifest.since = "1.0.0"; });
  editJson("fixtures/access/scoping/case.json", (manifest) => {
    delete manifest.since;
  });
});
mustFail("D116: a malformed since", "schema", ["fixtures/access/scoping/case.json"], () => editJson("fixtures/access/scoping/case.json", (manifest) => {
  manifest.since = "1.0";
}), "expected valid, but failed: access/scoping/case.json");
// D125: document head metadata.
mustFail("D125: robots index on an app page accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace('xk?.head?.robots === "index" && kind !== "guest"', "false"));
}, "expected invalid, but passed: page/invalid/head-robots-index-on-app.json");
mustFail("D125: any title template accepted", "schema", ["schema/shared-props.schema.json"], () => editJson("schema/shared-props.schema.json", (schema) => {
  delete schema.$defs.head.properties.titleTemplate.pattern;
}), "expected invalid, but passed: shared-props/invalid/head-template-title-twice.json");
mustFail("D125: a half theme colour pair accepted", "schema", ["schema/shared-props.schema.json"], () => editJson("schema/shared-props.schema.json", (schema) => {
  schema.$defs.head.properties.themeColor.oneOf[1].required = ["light"];
}), "expected invalid, but passed: shared-props/invalid/head-theme-color-only-light.json");
mustFail("D125: control characters in head texts accepted", "schema", ["schema/shared-props.schema.json"], () => editJson("schema/shared-props.schema.json", (schema) => {
  delete schema.$defs.head.properties.title.pattern;
}), "expected invalid, but passed: shared-props/invalid/head-title-control-character.json");
mustFail("D125: any robots value accepted", "schema", ["schema/shared-props.schema.json"], () => editJson("schema/shared-props.schema.json", (schema) => {
  delete schema.$defs.head.properties.robots.enum;
}), "expected invalid, but passed: shared-props/invalid/head-robots-unknown.json");
mustFail("D125: unknown head keys accepted", "schema", ["schema/shared-props.schema.json"], () => editJson("schema/shared-props.schema.json", (schema) => {
  delete schema.$defs.head.additionalProperties;
}), "expected invalid, but passed: shared-props/invalid/head-unknown-key.json");
mustFail("D125: any theme colour accepted", "schema", ["schema/shared-props.schema.json"], () => editJson("schema/shared-props.schema.json", (schema) => {
  schema.$defs.head.properties.themeColor.oneOf[0] = { type: "string" };
}), "expected invalid, but passed: shared-props/invalid/head-theme-color-eight-digit-hex.json");
mustFail("D125: control characters in the application name accepted", "schema", ["schema/shared-props.schema.json"], () => editJson("schema/shared-props.schema.json", (schema) => {
  delete schema.$defs.head.properties.appName.pattern;
}), "expected invalid, but passed: shared-props/invalid/head-app-name-control-character.json");
mustFail("D125: the title template rescanned", "vectors", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace('.replace(/\\{title\\}|\\{app\\}/g, (token) => (token === "{title}" ? page : app))', '.replace("{title}", page).replace("{app}", app)'));
}, "fixtures/head/title/case.json vectors[");
mustFail("D125: only C0 characters cleaned from titles", "vectors", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("const HEAD_UNSAFE = /[\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]/gu;", "const HEAD_UNSAFE = /[\\u0000-\\u001F]/gu;"));
}, "fixtures/head/title/case.json vectors[");
mustFail("D125: the head refused", "schema", ["schema/shared-props.schema.json"], () => editJson("schema/shared-props.schema.json", (schema) => {
  delete schema.properties.head;
}), "expected valid, but failed: page/valid/dashboard-head.json");
// D79: palette module ids unique, result ids unique within a module.
const PALETTE = "fixtures/shared-props/defs/paletteResponse/valid/modules.json";
mustFail("D79: two palette modules with one id", "schema", [PALETTE], () => editJson(PALETTE, (answer) => {
  answer.modules[1].id = answer.modules[0].id;
}), "palette: module id");
mustFail("D79: one result twice in a palette module", "schema", [PALETTE], () => editJson(PALETTE, (answer) => {
  answer.modules[0].items[1].id = answer.modules[0].items[0].id;
}), "palette module orders: result id");
// D85, D86: page tab ids unique, one active tab at most; user menu ids unique.
const TABS = "fixtures/layout/defs/page/valid/tabs.json";
mustFail("D85: two active tabs", "schema", [TABS], () => editJson(TABS, (page) => {
  page.tabs[1].active = true;
}), "page tabs: more than one tab is active");
mustFail("D85: two tabs with one id", "schema", [TABS], () => editJson(TABS, (page) => {
  page.tabs[1].id = page.tabs[0].id;
}), "page tabs: id");
mustFail("lib: D85/D86 chrome rule dropped", "schema", ["scripts/lib.mjs", "fixtures/layout/defs/page/invalid/tabs-two-active.json"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("export function chromeProblems(xk) {", "export function chromeProblems(xk) {\n  return [];"));
}, "expected invalid, but passed: layout/defs/page/invalid/tabs-two-active.json");
// D90: badge variant and relation display are closed enums.
const VARIANTS = "fixtures/table/valid/column-variants.json";
mustFail("D90: an unknown badge variant", "schema", [VARIANTS], () => editJson(VARIANTS, (table) => {
  table.columns[1].variant = "glow";
}), "expected valid, but failed: table/valid/column-variants.json");
mustFail("D90: an unknown relation display", "schema", [VARIANTS], () => editJson(VARIANTS, (table) => {
  table.columns[3].display = "table";
}), "expected valid, but failed: table/valid/column-variants.json");
const USER_MENU = "fixtures/menu/defs/userMenu/valid/entries.json";
mustFail("D86: two user menu entries with one id", "schema", [USER_MENU], () => editJson(USER_MENU, (menu) => {
  menu[1].id = menu[0].id;
}), "user menu: id");
mustFail("lib: D78 exact decimal comparison replaced by Number()", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("const scale = Math.max(x.scale, y.scale);", "return Number(a) - Number(b);"));
}, "expected valid, but failed: dashboard/defs/chart/valid/precise-gauge.json");
// D23: one message string per key in props.errors; the 422 body keeps lists.
mustFail("D23: page errors as a list of messages", "schema", [PAGE_ERRORS], () => editJson(PAGE_ERRORS, (page) => {
  page.props.errors.email = ["These credentials do not match our records."];
}), "expected valid, but failed: page/valid/auth-login-errors.json");
mustFail("D23: 422 body with one string instead of a list", "schema", ["fixtures/validation-error/valid/form.json"], () =>
  editJson("fixtures/validation-error/valid/form.json", (body) => {
    const [key] = Object.keys(body.errors);
    body.errors[key] = body.errors[key][0];
  }), "expected valid, but failed: validation-error/valid/form.json");
mustFail("D20: password field with a default", "schema", ["fixtures/field/valid/password.json"], () =>
  editJson("fixtures/field/valid/password.json", (field) => {
    field.default = "Synthetic-Pass-7781";
  }), "expected valid, but failed: field/valid/password.json");
mustFail("lib: password value rule dropped", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace('if (value !== undefined && value !== null && value !== "")', "if (false)"));
}, "expected invalid, but passed: auth/invalid/login-password-value.json");
const PFE = "fixtures/access/page-form-errors";
const PFE_PROTOCOL = `${PFE}/expected.member.protocol.json`;
const pfeStep = (protocol, id) => protocol.steps.find((step) => step.id === id);
mustFail("D20 case: a 303 without its Location", "schema", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  delete pfeStep(protocol, "save-without-new").location;
}), "expected valid, but failed: access/page-form-errors/expected.member.protocol.json");
mustFail("D20 case: page form in the DSL without its page url", "schema", [`${PFE}/input.json`], () => editJson(`${PFE}/input.json`, (input) => {
  delete input.form.url;
}), "expected valid, but failed: access/page-form-errors/input.json");
mustFail("D20 case: the follow-up page echoes the new password as old input", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  pfeStep(protocol, "after-without-current").body.props.schema.values.password = "Synthetic-New-9135";
}), "password value of password submitted in step save-without-current is echoed back to member");
mustFail("D20 case: an error message quotes the submitted current password", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  pfeStep(protocol, "after-without-new").body.props.errors.password = "Must differ from Synthetic-Old-4821.";
}), "password value of current_password submitted in step save-without-new is echoed back to member");
mustFail("D20 case: page form answered 422", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  const step = pfeStep(protocol, "save-without-new");
  step.status = 422;
  delete step.location;
}), "page form answered 422 for member");
mustFail("D20 case: 303 to the endpoint instead of the form page", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  pfeStep(protocol, "save-without-current").location = "/_xk/profile/password";
}), "303 must redirect to the form page /profile/password");
mustFail("D20 case: the visit after a failed submit has no errors", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  pfeStep(protocol, "after-without-new").body.props.errors = {};
}), "must carry the errors in props.errors for member");
mustFail("D20 case: submit without the Inertia header is a JSON client and gets no 303", "cases", [`${PFE}/request.json`], () => editJson(`${PFE}/request.json`, (request) => {
  delete request.steps.find((step) => step.id === "save-without-new").headers;
}), "step save-without-new: a JSON client (no X-Inertia) of a page form is answered 422");
// fix 3 (v3 S1): the page-form lint follows D20 in both directions.
const PFE_REQUEST = `${PFE}/request.json`;
mustFail("D20 case: Inertia submit answered 302 instead of 303", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  pfeStep(protocol, "save-without-new").status = 302;
}), "page form answered 302 for member");
mustFail("D20 case: JSON client answered 303", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  const step = pfeStep(protocol, "save-json-client");
  step.status = 303;
  step.location = "/profile/password";
  delete step.body;
  delete step.schema;
}), "step save-json-client: a JSON client (no X-Inertia) of a page form is answered 422 with validation-error.schema.json, never a 303 redirect");
mustFail("D20 case: JSON client 422 without a validation-error body", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  const step = pfeStep(protocol, "save-json-client");
  delete step.body;
  delete step.schema;
}), "the 422 to a JSON client carries a validation-error.schema.json body");
mustPass("D20 case: JSON client 422 with lower-case header names is accepted", "cases", [PFE_REQUEST], () => editJson(PFE_REQUEST, (request) => {
  request.steps.find((step) => step.id === "save-json-client").headers = { accept: "application/json", "x-xitekit": "1" };
}));
mustPass("D20 case: a successful Inertia submit answers 303 elsewhere without an errors visit", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  pfeStep(protocol, "save-without-current").location = "/profile";
}));
mustPass("D20 case: form page url with a query", "cases", [PFE], () => {
  const url = "/profile/password?tab=security";
  editJson(`${PFE}/input.json`, (input) => {
    input.form.url = url;
  });
  editJson(PFE_REQUEST, (request) => {
    for (const step of request.steps) if (step.method === "GET") step.url = url;
  });
  editJson(PFE_PROTOCOL, (protocol) => {
    for (const step of protocol.steps) {
      if (step.location) step.location = url;
      if (step.body?.component) step.body.url = url;
    }
  });
});
mustFail("D20 case: a Location carries the submitted password", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  pfeStep(protocol, "save-without-current").location = "/profile?token=Synthetic-New-9135";
}), "password value of password submitted in step save-without-current is echoed back to member in \"/profile?token=Synthetic-New-9135\"");
mustFail("D20 case: an echoed confirmation value", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  pfeStep(protocol, "after-without-current").body.props.errors.password_confirmation = "Synthetic-New-9135 does not match.";
}), "submitted in step save-without-current is echoed back to member");
// D24: X-Xitekit: 1 on every JSON call under /_xk/. Steps without headers get it from the runner.
mustFail("D24: a JSON call under /_xk/ that sets headers without X-Xitekit and expects 200", "cases", ["fixtures/access/reveal-audit/request.json"], () =>
  editJson("fixtures/access/reveal-audit/request.json", (request) => {
    request.steps.find((step) => step.id === "own-row").headers = { Accept: "application/json" };
  }), "step own-row: a JSON call under /_xk/ without X-Xitekit: 1 must be answered 400 for admin");
mustFail("D24: page-form JSON client without X-Xitekit expects 422", "cases", [PFE_REQUEST], () => editJson(PFE_REQUEST, (request) => {
  request.steps.find((step) => step.id === "save-json-client").headers = { Accept: "application/json" };
}), "step save-json-client: a JSON call under /_xk/ without X-Xitekit: 1 must be answered 400 for member");
mustPass("D24: lower-case x-xitekit on a lazy widget step", "cases", [`${DW}/request.json`], () => editJson(`${DW}/request.json`, (request) => {
  request.steps.find((step) => step.id === "widget").headers = { accept: "application/json", "x-xitekit": "1" };
}));
mustPass("D24: a widget step without headers gets X-Xitekit from the runner", "cases", [`${DW}/request.json`], () => editJson(`${DW}/request.json`, (request) => {
  delete request.steps.find((step) => step.id === "widget").headers;
}));
// D26: a rate-limited submit answers 303 to an Inertia visit and 429 with {message} to a JSON client.
mustFail("D26 case: Inertia submit answered 429", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  const step = pfeStep(protocol, "save-without-new");
  step.status = 429;
  delete step.location;
}), "step save-without-new: page form answered 429 to an Inertia submit for member");
mustFail("D26 case: JSON client 429 with a validation-error body", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  pfeStep(protocol, "save-json-client").status = 429;
}), "step save-json-client: a 429 carries exactly {message}");
mustFail("D26 case: JSON client 429 with a body other than {message}", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  const step = pfeStep(protocol, "save-json-client");
  step.status = 429;
  step.body = { message: "Too many attempts.", retryAfter: 42 };
  delete step.schema;
}), "step save-json-client: a 429 body is exactly {message}");
// The body file holds a well-formed {message}, so only the "no body file" rule can fail the step.
const PFE_429_FILE = `${PFE}/expected.member.rows.json`;
mustFail("D26 case: 429 with a body file", "cases", [PFE_PROTOCOL, PFE_429_FILE], () => {
  writeJson(PFE_429_FILE, { message: "Too many attempts." });
  editJson(PFE_PROTOCOL, (protocol) => {
    const step = pfeStep(protocol, "save-json-client");
    step.status = 429;
    delete step.body;
    delete step.schema;
    step.bodyFile = "expected.member.rows.json";
  });
}, "step save-json-client: a 429 carries exactly {message}");
mustFail("D26 case: 429 with a Location", "schema", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  const step = pfeStep(protocol, "save-json-client");
  step.status = 429;
  step.location = "/profile/password";
  step.body = { message: "Too many attempts." };
  step.schema = "common.schema.json#/$defs/errorBody";
}), "expected valid, but failed: access/page-form-errors/expected.member.protocol.json");
mustPass("D26 case: JSON client answered 429 with {message}", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  const step = pfeStep(protocol, "save-json-client");
  step.status = 429;
  step.body = { message: "Too many attempts. Please try again in 42 seconds." };
  step.schema = "common.schema.json#/$defs/errorBody";
}));
mustPass("D26 case: a 429 step with an errorBody body validates", "schema", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  const step = pfeStep(protocol, "save-json-client");
  step.status = 429;
  step.body = { message: "Too many attempts. Please try again in 42 seconds." };
  step.schema = "common.schema.json#/$defs/errorBody";
}));
// errorBody puts no length floor on `message` (plainText), so the lint accepts an empty one too.
mustPass("D26 case: JSON client answered 429 with an empty message", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  const step = pfeStep(protocol, "save-json-client");
  step.status = 429;
  step.body = { message: "" };
  delete step.schema;
}));
mustPass("D26 case: JSON client answered 429 without a body", "cases", [PFE_PROTOCOL], () => editJson(PFE_PROTOCOL, (protocol) => {
  const step = pfeStep(protocol, "save-json-client");
  step.status = 429;
  delete step.body;
  delete step.schema;
}));
mustFail("S2 page-form-errors directory deleted", "cases", [PFE], () => {
  rmSync(at(PFE), { recursive: true });
}, "required access case is missing");

// D40: answers to row and global action calls depend on the client; widget actions are JSON calls.
const APR = "fixtures/access/action-per-row-policy";
const aprStep = (value, id) => value.steps.find((step) => step.id === id);
mustFail("D40 case: an Inertia action visit answered 422", "cases", [`${APR}/request.json`, `${APR}/expected.admin.protocol.json`], () => {
  editJson(`${APR}/request.json`, (request) => {
    aprStep(request, "publish-published").headers = { "X-Inertia": "true" };
  });
  editJson(`${APR}/expected.admin.protocol.json`, (protocol) => {
    Object.assign(aprStep(protocol, "publish-published"), { status: 422, schema: "validation-error.schema.json", body: { errors: { publish: ["Only drafts."] } } });
  });
}, "step publish-published: an action sent as an Inertia visit is answered 303 (success or a refusal with the message in the next visit), 403 or 404, never 422, for admin");
mustFail("D40 case: an Inertia action visit redirected to the endpoint", "cases", [`${APR}/request.json`, `${APR}/expected.admin.protocol.json`], () => {
  editJson(`${APR}/request.json`, (request) => {
    aprStep(request, "publish-foreign").headers = { "X-Inertia": "true" };
  });
  editJson(`${APR}/expected.admin.protocol.json`, (protocol) => {
    Object.assign(aprStep(protocol, "publish-foreign"), { status: 303, location: "/_xk/table/items" });
  });
}, "step publish-foreign: an action's 303 goes to the table page or the handler's redirect, never to the endpoint");
mustPass("D40 case: an Inertia action visit keeps 403 and 404 and succeeds with 303 to the table page", "cases", [`${APR}/request.json`, `${APR}/expected.admin.protocol.json`], () => {
  editJson(`${APR}/request.json`, (request) => {
    aprStep(request, "publish-published").headers = { "x-inertia": "true" };
    aprStep(request, "publish-foreign").headers = { "X-Inertia": "true" };
  });
  editJson(`${APR}/expected.admin.protocol.json`, (protocol) => {
    Object.assign(aprStep(protocol, "publish-foreign"), { status: 303, location: "/items" });
  });
});
mustFail("D40 case: a JSON client of an action redirected", "cases", [`${APR}/expected.admin.protocol.json`], () =>
  editJson(`${APR}/expected.admin.protocol.json`, (protocol) => {
    Object.assign(aprStep(protocol, "publish-foreign"), { status: 303, location: "/items" });
  }), "step publish-foreign: a JSON client of an action is never redirected (303)");
mustFail("D40 case: a JSON 200 without buttonResponse", "cases", [`${APR}/expected.admin.protocol.json`], () =>
  editJson(`${APR}/expected.admin.protocol.json`, (protocol) => {
    Object.assign(aprStep(protocol, "publish-foreign"), { status: 200, body: {}, schema: "common.schema.json#/$defs/errorBody" });
  }), "step publish-foreign: a 200 to an action carries command.schema.json#/$defs/buttonResponse, for admin");
mustPass("D40 case: a JSON 200 with buttonResponse", "cases", [`${APR}/expected.admin.protocol.json`], () =>
  editJson(`${APR}/expected.admin.protocol.json`, (protocol) => {
    Object.assign(aprStep(protocol, "publish-foreign"), { status: 200, body: {}, schema: "command.schema.json#/$defs/buttonResponse" });
  }));
mustFail("D40 case: a widget action sent as an Inertia visit", "cases", [`${DW}/request.json`, `${DW}/expected.admin.protocol.json`, `${DW}/expected.manager.protocol.json`, `${DW}/expected.readonly.protocol.json`], () => {
  const endpoint = readJson(`${DW}/input.json`).dashboard.widgets.find((w) => w.type === "table").endpoint;
  editJson(`${DW}/request.json`, (request) => {
    request.steps.push({ body: { rowKey: 1 }, headers: { "X-Inertia": "true" }, id: "widget-action", method: "POST", url: `${endpoint}/buttons/publish` });
  });
  for (const actor of ["admin", "manager", "readonly"]) {
    editJson(`${DW}/expected.${actor}.protocol.json`, (protocol) => {
      protocol.steps.push({ id: "widget-action", location: "/items", status: 303 });
    });
  }
}, "step widget-action: an action of a dashboard widget table is a plain JSON call and never answered 303, for admin");
/** Adds a plain-JSON row action of the widget table to every actor of dashboard-widgets, answered as `answer` gives. */
const widgetJsonAction = (answer) => {
  const endpoint = readJson(`${DW}/input.json`).dashboard.widgets.find((w) => w.type === "table").endpoint;
  editJson(`${DW}/request.json`, (request) => {
    // Before the D153 access change, after which only lazy loads are modelled.
    request.steps.splice(request.steps.findIndex((s) => s.id === "chart-moved"), 0, { body: { rowKey: 1 }, headers: { Accept: "application/json", "X-Xitekit": "1" }, id: "widget-action", method: "POST", url: `${endpoint}/buttons/publish` });
  });
  for (const actor of ["admin", "manager", "readonly"]) {
    editJson(`${DW}/expected.${actor}.protocol.json`, (protocol) => {
      protocol.steps.splice(protocol.steps.findIndex((s) => s.id === "chart-moved"), 0, { id: "widget-action", ...answer });
    });
  }
};
const DW_ACTION = [`${DW}/request.json`, `${DW}/expected.admin.protocol.json`, `${DW}/expected.manager.protocol.json`, `${DW}/expected.readonly.protocol.json`];
mustFail("D40 case: a plain-JSON widget action answered 303", "cases", DW_ACTION, () => widgetJsonAction({ location: "/dashboard", status: 303 }),
  "step widget-action: an action of a dashboard widget table is a plain JSON call and never answered 303, for admin");
mustFail("D40 case: a plain-JSON widget action answered 200 without buttonResponse", "cases", DW_ACTION, () =>
  widgetJsonAction({ body: { message: "Published." }, schema: "common.schema.json#/$defs/errorBody", status: 200 }),
  "step widget-action: a 200 to an action carries command.schema.json#/$defs/buttonResponse, for admin");
mustPass("D40 case: a plain-JSON widget action answered 200 with buttonResponse", "cases", DW_ACTION, () =>
  widgetJsonAction({ body: {}, schema: "command.schema.json#/$defs/buttonResponse", status: 200 }));

mustFail("D40 case: a JSON 422 to an action without a validation-error body", "cases", [`${APR}/expected.admin.protocol.json`], () =>
  editJson(`${APR}/expected.admin.protocol.json`, (protocol) => {
    Object.assign(aprStep(protocol, "publish-published"), { status: 422, schema: "common.schema.json#/$defs/errorBody", body: { message: "Only drafts." } });
  }), "step publish-published: a 422 to an action carries a validation-error.schema.json body, for admin");
mustPass("D40 case: a JSON 422 to an action with a validation-error body under the command key", "cases", [`${APR}/expected.admin.protocol.json`], () =>
  editJson(`${APR}/expected.admin.protocol.json`, (protocol) => {
    Object.assign(aprStep(protocol, "publish-published"), { status: 422, schema: "validation-error.schema.json", body: { errors: { publish: ["Only drafts."] } } });
  }));

// D36, D37: a filter default applies when the parameter is missing; a blank parameter clears it.
const TQR = "fixtures/access/table-query-rules";
mustFail("D36 case: default not applied without the parameter", "cases", [`${TQR}/expected.admin.default.rows.json`], () =>
  editJson(`${TQR}/expected.admin.default.rows.json`, (rows) => {
    rows.meta.filters = {};
  }), "step default: no filter[status] parameter, so meta.filters.status must be the default \"draft\" for admin");
mustFail("D36 case: default not sent in the table schema", "cases", [`${TQR}/expected.manager.schema.json`], () =>
  editJson(`${TQR}/expected.manager.schema.json`, (schema) => {
    delete schema.filters.find((f) => f.name === "status").default;
  }), "filter status: the table schema must send default \"draft\" to manager");
mustFail("D37 case: a blank parameter still reported as the default", "cases", [`${TQR}/expected.admin.cleared.rows.json`], () =>
  editJson(`${TQR}/expected.admin.cleared.rows.json`, (rows) => {
    rows.meta.filters = { status: "draft" };
  }), "step cleared: a blank filter[status] clears the filter, so meta.filters.status must be absent for admin");
mustPass("D37 case: a whitespace-only, percent-encoded blank parameter clears the default", "cases", [`${TQR}/request.json`], () =>
  editJson(`${TQR}/request.json`, (request) => {
    request.steps.find((step) => step.id === "cleared").url = "/items?sort=id&filter%5Bstatus%5D=%20";
  }));
mustPass("D36 case: a filter gated away from the actor applies no default", "cases", [`${TQR}/input.json`, `${TQR}/expected.manager.schema.json`, `${TQR}/expected.manager.default.rows.json`], () => {
  editJson(`${TQR}/input.json`, (input) => {
    input.table.filters.find((f) => f.name === "status").see = "items.view_any";
  });
  editJson(`${TQR}/expected.manager.schema.json`, (schema) => {
    schema.filters = schema.filters.filter((f) => f.name !== "status");
  });
  editJson(`${TQR}/expected.manager.default.rows.json`, (rows) => {
    rows.meta.filters = {};
  });
});
// D48: an Inertia visit of a table page over a bad filter is rendered with props.errors, never 422.
mustFail("D48 case: an Inertia visit over a bad filter answered 422", "cases", [`${TQR}/expected.admin.protocol.json`], () =>
  editJson(`${TQR}/expected.admin.protocol.json`, (protocol) => {
    Object.assign(protocol.steps.find((step) => step.id === "bad-filter-partial"), {
      status: 422, schema: "validation-error.schema.json", body: { errors: { "filter.updatedAt.from": ["Updated: invalid value."] } },
    });
  }), "step bad-filter-partial: an Inertia visit of the table page is never answered 422");
mustFail("D36 case: the page of an Inertia visit drops the default", "cases", [`${TQR}/expected.manager.protocol.json`], () =>
  editJson(`${TQR}/expected.manager.protocol.json`, (protocol) => {
    protocol.steps.find((step) => step.id === "bad-filter-visit").body.props.data.meta.filters = {};
  }), "step bad-filter-visit: no filter[status] parameter, so meta.filters.status must be the default \"draft\" for manager");
mustFail("D48 case: an Inertia visit of the table page answered with table data", "cases", [`${TQR}/expected.admin.protocol.json`], () =>
  editJson(`${TQR}/expected.admin.protocol.json`, (protocol) => {
    const step = protocol.steps.find((s) => s.id === "bad-filter-visit");
    Object.assign(step, { schema: "table-data.schema.json", body: step.body.props.data });
  }), "step bad-filter-visit: an Inertia visit of the table page answers a Xitekit page (page.schema.json), for admin");
// D37 with D41: the blank test runs on the value as sent, then text is trimmed, then control characters are refused.
mustFail("D37 case: a tab-only text value answered 422", "cases", [`${TQR}/expected.manager.protocol.json`], () =>
  editJson(`${TQR}/expected.manager.protocol.json`, (protocol) => {
    const step = protocol.steps.find((s) => s.id === "tab-blank");
    for (const key of Object.keys(step)) if (key !== "id") delete step[key];
    Object.assign(step, { status: 422, schema: "validation-error.schema.json", body: { errors: { "filter.name": ["Name: invalid value."] } } });
  }), "step tab-blank: filter[name] is blank, which is no value and never a 422 (filter.name), for manager");
mustPass("D48 case: the same bad filter as a plain-JSON call stays 422", "cases", [`${TQR}/request.json`, `${TQR}/expected.admin.protocol.json`, `${TQR}/expected.manager.protocol.json`], () => {
  editJson(`${TQR}/request.json`, (request) => {
    delete request.steps.find((step) => step.id === "bad-filter-partial").headers;
  });
  for (const actor of ["admin", "manager"]) {
    editJson(`${TQR}/expected.${actor}.protocol.json`, (protocol) => {
      const step = protocol.steps.find((s) => s.id === "bad-filter-partial");
      Object.assign(step, { status: 422, schema: "validation-error.schema.json", body: { errors: { "filter.updatedAt.from": ["Updated: invalid value."] } } });
    });
  }
});
mustFail("S2 table-query-rules directory deleted", "cases", [TQR], () => {
  rmSync(at(TQR), { recursive: true });
}, "required access case is missing");

// D47: expected response headers and declared rate limits in the case DSL.
const RLS = "fixtures/access/rate-limited-submit";
const RLS_PROTOCOL = `${RLS}/expected.member.protocol.json`;
const rlsStep = (protocol, id) => protocol.steps.find((step) => step.id === id);
mustFail("D47 case: JSON client over the limit answered 422", "cases", [RLS_PROTOCOL], () => editJson(RLS_PROTOCOL, (protocol) => {
  Object.assign(rlsStep(protocol, "save-json-client"), { status: 422, schema: "validation-error.schema.json", body: { errors: { password: ["New password is required."] } } });
  delete rlsStep(protocol, "save-json-client").headers;
}), "step save-json-client: call 3 of form profile.password is over maxAttempts 1: a JSON client gets 429 with Retry-After 60, for member");
mustFail("D47 case: Retry-After not equal to decaySeconds", "cases", [RLS_PROTOCOL], () => editJson(RLS_PROTOCOL, (protocol) => {
  rlsStep(protocol, "save-json-client").headers = { "Retry-After": "59" };
}), "step save-json-client: call 3 of form profile.password is over maxAttempts 1");
mustFail("D47 case: Retry-After that is not whole seconds", "cases", [RLS_PROTOCOL], () => editJson(RLS_PROTOCOL, (protocol) => {
  rlsStep(protocol, "save-json-client").headers = { "Retry-After": "Fri, 04 Dec 2026 12:01:00 GMT" };
}), "step save-json-client: Retry-After is whole seconds, at least 1");
mustFail("D47 case: the throttled 303 carries Retry-After", "cases", [RLS_PROTOCOL], () => editJson(RLS_PROTOCOL, (protocol) => {
  rlsStep(protocol, "save-throttled").headers = { "Retry-After": "60" };
}), "step save-throttled: only a 429 carries Retry-After, not a 303, for member");
mustFail("D47 case: the throttled 303 does not pin the missing Retry-After", "cases", [RLS_PROTOCOL], () => editJson(RLS_PROTOCOL, (protocol) => {
  delete rlsStep(protocol, "save-throttled").headers;
}), "step save-throttled: call 2 of form profile.password is over maxAttempts 1: an Inertia visit gets 303 and the step pins \"Retry-After\": null");
mustFail("D47 case: the visit after the throttled submit lacks the throttle key", "cases", [RLS_PROTOCOL], () => editJson(RLS_PROTOCOL, (protocol) => {
  const step = rlsStep(protocol, "after-throttled");
  step.body.props.errors = { password: "Too many attempts." };
  step.ignore = ["/props/errors/password"];
}), "step after-throttled: the visit after a rate-limited submit of form profile.password carries the message under current_password");
mustFail("D47 case: a call within maxAttempts answered 429", "cases", [`${RLS}/input.json`], () => editJson(`${RLS}/input.json`, (input) => {
  input.form.throttle.maxAttempts = 3;
}), "step save-json-client: call 3 of form profile.password is within maxAttempts 3, so it is not rate-limited");
mustFail("D47 case: Location listed in the expected headers", "schema", [RLS_PROTOCOL], () => editJson(RLS_PROTOCOL, (protocol) => {
  rlsStep(protocol, "save-throttled").headers = { "Retry-After": null, Location: "/profile/password" };
}), "expected valid, but failed: access/rate-limited-submit/expected.member.protocol.json");
mustPass("D47 case: lower-case expected header names", "cases", [RLS_PROTOCOL], () => editJson(RLS_PROTOCOL, (protocol) => {
  rlsStep(protocol, "save-throttled").headers = { "retry-after": null };
  rlsStep(protocol, "save-json-client").headers = { "retry-after": "60" };
}));
mustFail("D47 case: a throttled command whose JSON call over the limit is not 429", "cases", [`${APR}/input.json`], () => editJson(`${APR}/input.json`, (input) => {
  input.table.commands.find((c) => c.key === "publish").throttle = { decaySeconds: 30, maxAttempts: 1 };
}), "step publish-foreign: call 2 of command publish is over maxAttempts 1: a JSON client gets 429 with Retry-After 30, for admin");
mustPass("D47 case: a throttled command answered 429 with Retry-After", "cases", [`${APR}/input.json`, `${APR}/expected.admin.protocol.json`, `${APR}/expected.manager.protocol.json`, `${APR}/expected.readonly.protocol.json`], () => {
  editJson(`${APR}/input.json`, (input) => {
    input.table.commands.find((c) => c.key === "publish").throttle = { decaySeconds: 30, maxAttempts: 1 };
  });
  for (const actor of ["admin", "manager", "readonly"]) {
    editJson(`${APR}/expected.${actor}.protocol.json`, (protocol) => {
      const step = aprStep(protocol, "publish-foreign");
      for (const key of Object.keys(step)) if (key !== "id") delete step[key];
      Object.assign(step, { status: 429, headers: { "Retry-After": "30" } });
    });
  }
});
mustFail("D26 case: a 429 that pins Retry-After absent", "cases", [RLS_PROTOCOL], () => editJson(RLS_PROTOCOL, (protocol) => {
  rlsStep(protocol, "save-json-client").headers = { "Retry-After": null };
}), "step save-json-client: a 429 always carries Retry-After, so it cannot pin it absent (null), for member");
mustFail("D47 case: a command throttle with a key other than the command key", "cases", [`${APR}/input.json`], () => editJson(`${APR}/input.json`, (input) => {
  input.table.commands.find((c) => c.key === "publish").throttle = { decaySeconds: 30, key: "email", maxAttempts: 5 };
}), "command publish: the throttle message of a command is under its command key, not \"email\"");
mustPass("D47 case: a command throttle that names its own command key", "cases", [`${APR}/input.json`], () => editJson(`${APR}/input.json`, (input) => {
  input.table.commands.find((c) => c.key === "publish").throttle = { decaySeconds: 30, key: "publish", maxAttempts: 5 };
}));
// D52 (1): a reorder body that breaks reorderRequest is 400 with {message}, its text not compared.
const RI_PROTOCOL = "fixtures/access/reorder-invalid/expected.manager.protocol.json";
const riStep = (protocol, id) => protocol.steps.find((step) => step.id === id);
mustFail("D52 case: a reorder 400 for a broken body without a body", "cases", [RI_PROTOCOL], () => editJson(RI_PROTOCOL, (protocol) => {
  const step = riStep(protocol, "unknown-op");
  delete step.body;
  delete step.ignore;
  delete step.schema;
}), "step unknown-op: a reorder body refused with 400 carries {message}");
mustFail("D52 case: a reorder 400 that compares the message text", "cases", [RI_PROTOCOL], () => editJson(RI_PROTOCOL, (protocol) => {
  delete riStep(protocol, "same-row-twice").ignore;
}), "step same-row-twice: a reorder body refused with 400 carries {message}");
mustFail("D52 case: a reorder 400 with a body other than {message}", "cases", [RI_PROTOCOL], () => editJson(RI_PROTOCOL, (protocol) => {
  const step = riStep(protocol, "path-key");
  step.body = { errors: { keys: ["The keys are not valid."] }, message: "The reorder request is not valid." };
  delete step.schema;
}), "step path-key: a reorder body refused with 400 carries {message}");
mustPass("D52 case: the 400 without X-Xitekit stays without a body (D24)", "cases", [RI_PROTOCOL], () => editJson(RI_PROTOCOL, (protocol) => {
  const step = riStep(protocol, "no-header");
  delete step.body;
  delete step.ignore;
}));
mustFail("S2 rate-limited-submit directory deleted", "cases", [RLS], () => {
  rmSync(at(RLS), { recursive: true });
}, "required access case is missing");

// D68: machine checks that were documented rules before 0.6.0.
mustFail("lib: D68 unique-name rule dropped for tables", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("if (seen.has(id)) problems.push(`${what} ${id} is not unique (${decision})`);", ""));
}, "expected invalid, but passed: table/invalid/duplicate-action-key.json");
mustFail("lib: D68 filter default rule dropped for tables", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("for (const filter of Array.isArray(table.filters) ? table.filters : []) problems.push(...filterDefaultProblems(filter));", ""));
}, "expected invalid, but passed: table/invalid/filter-default-invalid.json");
mustFail("lib: D68 detail button keys rule dropped", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("if (keys.has(button.key)) problems.push(`button key ${button.key} is not unique (D39)`);", ""));
}, "expected invalid, but passed: detail/invalid/duplicate-button-key.json");
const D68_TABLE = "fixtures/table/valid/full.json";
mustFail("D68: two filters with one name", "schema", [D68_TABLE], () => editJson(D68_TABLE, (table) => {
  table.filters.push({ ...table.filters[0] });
}), "filter name brand_id is not unique");
mustFail("D68: two global buttons with one key", "schema", [D68_TABLE], () => editJson(D68_TABLE, (table) => {
  table.buttons.global.push({ ...table.buttons.global[0] });
}), "buttons.global key create is not unique");
const D68_FORM = "fixtures/form/valid/with-model.json";
mustFail("D68: two fields with one name", "schema", [D68_FORM], () => editJson(D68_FORM, (form) => {
  form.fields.push({ ...form.fields[0] });
}), "is not unique (D28)");
const D68_FILTER = "fixtures/filter/valid/boolean-default.json";
mustFail("D68: a boolean default that is a string", "schema", [D68_FILTER], () => editJson(D68_FILTER, (filter) => {
  filter.default = "1";
}), "does not fit the filter type (D36)");
const D68_REVEAL = "fixtures/reveal/valid/decimal-string.json";
mustFail("D68: a fractional JSON number on the wire", "schema", [D68_REVEAL], () => editJson(D68_REVEAL, (reveal) => {
  reveal.value = 12.75;
}), "expected valid, but failed: reveal/valid/decimal-string.json");

// D76 (XIT-174): sign-in cases replayed against the two-factor rules.
const TF = (name) => `fixtures/access/two-factor-${name}`;
const tfProtocol = (name) => `${TF(name)}/expected.member.protocol.json`;
const tfStep = (protocol, id) => protocol.steps.find((step) => step.id === id);
const tfAccept = (step) => {
  Object.assign(step, { status: 200, schema: "auth.schema.json#/$defs/response", body: { redirect: "/dashboard" } });
  delete step.ignore;
};
mustFail("D76 case: a replayed TOTP code accepted", "cases", [tfProtocol("challenge")], () => editJson(tfProtocol("challenge"), (protocol) => {
  tfAccept(tfStep(protocol, "code-replayed"));
}), "step code-replayed: a wrong, reused or out-of-window code answers 422 under code");
mustFail("D76 case: a code two steps old accepted", "cases", [tfProtocol("challenge")], () => editJson(tfProtocol("challenge"), (protocol) => {
  tfAccept(tfStep(protocol, "code-outside-window"));
}), "step code-outside-window: a wrong, reused or out-of-window code");
mustFail("D76 case: a recovery code accepted twice", "cases", [tfProtocol("challenge")], () => editJson(tfProtocol("challenge"), (protocol) => {
  tfAccept(tfStep(protocol, "recovery-reused"));
}), "step recovery-reused: a wrong, reused or out-of-window code answers 422 under recovery_code");
mustFail("D76 case: a pending challenge counts as signed in", "cases", [tfProtocol("challenge")], () => editJson(tfProtocol("challenge"), (protocol) => {
  const step = tfStep(protocol, "home-pending");
  Object.assign(step, { status: 200, schema: "page.schema.json" });
  delete step.location;
}), "step home-pending: a signed-out visit (a pending challenge is not a sign-in) redirects to /login");
mustFail("D76 case: a declared TOTP code that is not the code of its step", "cases", [`${TF("challenge")}/request.json`], () => editJson(`${TF("challenge")}/request.json`, (request) => {
  request.steps.find((step) => step.id === "code-accepted").factor.offset = 0;
}), "step code-accepted: values.code must be the TOTP of step");
mustFail("D76 case: a \"wrong\" code that is the current TOTP", "cases", [`${TF("attempt-cap")}/request.json`], () => editJson(`${TF("attempt-cap")}/request.json`, (request) => {
  const valid = request.steps.find((step) => step.id === "valid-after-cap").body.values.code;
  request.steps.find((step) => step.id === "wrong-1").body.values.code = valid;
}), "step wrong-1: a \"wrong\" code is the TOTP of step offset 0");
mustFail("D76 case: a code submitted without factor", "cases", [`${TF("challenge")}/request.json`], () => editJson(`${TF("challenge")}/request.json`, (request) => {
  delete request.steps.find((step) => step.id === "code-accepted").factor;
}), "step code-accepted: submits a second-factor code without `factor`");
mustFail("D76 case: a valid code accepted after the lifetime", "cases", [tfProtocol("expiry")], () => editJson(tfProtocol("expiry"), (protocol) => {
  tfAccept(tfStep(protocol, "code-late"));
}), "step code-late: an expired, exhausted or invalidated challenge answers 422 under code");
mustFail("D76 case: the clock goes back", "cases", [`${TF("expiry")}/request.json`], () => editJson(`${TF("expiry")}/request.json`, (request) => {
  request.steps.find((step) => step.id === "login-again").at = 100;
}), "step login-again: at 100 is before the previous step's 301");
mustFail("D76 case: a valid code accepted after the fifth failure", "cases", [tfProtocol("attempt-cap")], () => editJson(tfProtocol("attempt-cap"), (protocol) => {
  tfAccept(tfStep(protocol, "valid-after-cap"));
}), "step valid-after-cap: an expired, exhausted or invalidated challenge");
mustFail("D76 case: maxAttempts above 5", "schema", [`${TF("attempt-cap")}/input.json`], () => editJson(`${TF("attempt-cap")}/input.json`, (input) => {
  input.auth.maxAttempts = 6;
}), "expected valid, but failed: access/two-factor-attempt-cap/input.json");
mustFail("D76 case: a new challenge resets the per-actor throttle", "cases", [tfProtocol("throttle")], () => editJson(tfProtocol("throttle"), (protocol) => {
  tfAccept(tfStep(protocol, "valid-throttled"));
}), "step valid-throttled: the actor has 10 failed codes within 900 s");
mustFail("D76 case: a login while locked refuses the password", "cases", [tfProtocol("throttle")], () => editJson(tfProtocol("throttle"), (protocol) => {
  Object.assign(tfStep(protocol, "login-while-locked"), { status: 429 });
  delete tfStep(protocol, "login-while-locked").schema;
  delete tfStep(protocol, "login-while-locked").body;
}), "step login-while-locked: a correct password of an actor with two-factor opens the challenge");
mustFail("D76 case: the throttled Inertia submit loses the message under email", "cases", [tfProtocol("throttle")], () => editJson(tfProtocol("throttle"), (protocol) => {
  tfStep(protocol, "challenge-page-throttled").has = ["/props/errors/code"];
}), "step inertia-throttled: the next step is the Inertia visit of /two-factor-challenge that carries the message under email");
mustFail("D76 case: a throttled step's code is not checked by the oracle", "cases", [`${TF("throttle")}/request.json`], () => editJson(`${TF("throttle")}/request.json`, (request) => {
  request.steps.find((step) => step.id === "valid-throttled").body.values.code = "123123";
}), "step valid-throttled: values.code must be the TOTP of step");
mustFail("D76 case: an Inertia POST redirected with 302", "cases", [tfProtocol("expiry")], () => editJson(tfProtocol("expiry"), (protocol) => {
  tfStep(protocol, "inertia-late").status = 302;
}), "step inertia-late: an expired, exhausted or invalidated challenge answers 303 to /login");
mustFail("D76 case: a challenge exactly at its lifetime", "cases", [`${TF("expiry")}/request.json`], () => editJson(`${TF("expiry")}/request.json`, (request) => {
  const step = request.steps.find((s) => s.id === "code-late");
  step.at = 300;
}), "a challenge exactly 300 s old is left open by D76");
mustFail("D91: a schema-only 200 step outside page.schema.json", "schema", ["fixtures/access/scoping/expected.admin.protocol.json"], () => editJson("fixtures/access/scoping/expected.admin.protocol.json", (protocol) => {
  delete protocol.steps[0].bodyFile;
}), "step list names a schema but has no body");
mustPass("D91: a form case may echo a field named code", "cases", ["fixtures/access/fill-ignores-masked/request.json"], () => editJson("fixtures/access/fill-ignores-masked/request.json", (request) => {
  const step = request.steps.find((s) => s.body?.values);
  step.body.values.code = "Alpha Widget v2";
}));
mustFail("D91: the account shown on a guest step", "cases", [tfProtocol("challenge")], () => editJson(tfProtocol("challenge"), (protocol) => {
  tfStep(protocol, "login").body.redirect = "/two-factor-challenge?user=member@example.com";
}), "leak for member: \"member@example.com\"");
mustFail("D91: a challenge submit with no code", "cases", [`${TF("attempt-cap")}/request.json`], () => editJson(`${TF("attempt-cap")}/request.json`, (request) => {
  const step = request.steps.find((s) => s.id === "wrong-1");
  step.body.values.code = "";
  delete step.factor;
}), "step wrong-1: submits no code");
mustFail("D91: session on a non-auth case", "cases", [`${RLS}/case.json`], () => editJson(`${RLS}/case.json`, (manifest) => {
  manifest.session = "guest";
}), "session belongs to subject \"auth\" cases");
mustFail("D91: at used outside an auth case", "cases", [`${RLS}/request.json`], () => editJson(`${RLS}/request.json`, (request) => {
  request.steps[0].at = 5;
}), "at and factor belong to subject \"auth\" cases");
mustFail("D91: an actor recovery code without digits", "cases", [`${TF("challenge")}/actor.json`], () => editJson(`${TF("challenge")}/actor.json`, (actors) => {
  actors.member.twoFactor.recoveryCodes[9] = "abcde-fghij";
}), "needs letters and digits");
mustFail("D76 case: an old recovery code works after regenerating", "cases", [tfProtocol("settings-actions")], () => editJson(tfProtocol("settings-actions"), (protocol) => {
  tfAccept(tfStep(protocol, "old-recovery-code"));
}), "step old-recovery-code: a wrong, reused or out-of-window code answers 422 under recovery_code");
mustFail("D76 case: a password reset signs in", "cases", [tfProtocol("no-bypass")], () => editJson(tfProtocol("no-bypass"), (protocol) => {
  tfStep(protocol, "reset-password").body.redirect = "/dashboard";
}), "step reset-password: a password reset ends at /login");
mustFail("D76 case: a challenge survives a password reset", "cases", [tfProtocol("no-bypass")], () => editJson(tfProtocol("no-bypass"), (protocol) => {
  tfAccept(tfStep(protocol, "code-on-old-challenge"));
}), "step code-on-old-challenge: an expired, exhausted or invalidated challenge");
mustFail("D76 case: a remember-me cookie issued before the challenge", "cases", [tfProtocol("no-bypass")], () => editJson(tfProtocol("no-bypass"), (protocol) => {
  const step = tfStep(protocol, "home-after-restart");
  Object.assign(step, { status: 200, schema: "page.schema.json" });
  delete step.location;
}), "step home-after-restart: a signed-out visit");
mustFail("D76 case: disable allowed for an actor who must use two-factor", "cases", [tfProtocol("settings-actions")], () => editJson(tfProtocol("settings-actions"), (protocol) => {
  Object.assign(tfStep(protocol, "disable-when-required"), { status: 200, schema: "auth.schema.json#/$defs/twoFactorResponse", body: { status: "disabled" } });
}), "step disable-when-required: disable is not offered now");
mustFail("D76 case: a settings action answered to an Inertia visit", "cases", [tfProtocol("settings-actions")], () => editJson(tfProtocol("settings-actions"), (protocol) => {
  Object.assign(tfStep(protocol, "codes-as-inertia"), { status: 403 });
}), "step codes-as-inertia: a two-factor settings action is plain JSON only");
mustFail("D76 case: recovery codes without re-authentication", "cases", [tfProtocol("settings-actions")], () => editJson(tfProtocol("settings-actions"), (protocol) => {
  const step = tfStep(protocol, "codes-wrong-password");
  Object.assign(step, { status: 200, schema: "auth.schema.json#/$defs/twoFactorResponse", body: { recoveryCodes: ["k7m2q-x9p4t", "b3n8r-w5c2h", "d4f6j-t8v3m", "g2h5k-p9q7r", "m8n3p-c4x6w", "r5t7v-h2j8k", "w9x4y-f3g6n", "z2c8d-m5b7q"] }, ignore: ["/recoveryCodes"] });
}), "step codes-wrong-password: recovery-codes re-authenticates");
mustFail("D76 case: a recovery code of the actor echoed back", "cases", [tfProtocol("settings-actions")], () => editJson(tfProtocol("settings-actions"), (protocol) => {
  tfStep(protocol, "codes-regenerated").body.recoveryCodes[0] = "q4w8e-r2t6y";
}), "credential or second-factor code \"q4w8e-r2t6y\" of member comes back");
mustFail("D76 case: a confined session reaches another call", "cases", [tfProtocol("enrollment-guard")], () => editJson(tfProtocol("enrollment-guard"), (protocol) => {
  Object.assign(tfStep(protocol, "notifications-confined"), { status: 200, schema: "notifications.schema.json", body: { items: [] } });
}), "step notifications-confined: the actor must enroll: every other authenticated call answers 403");
mustFail("D76 case: a confined session sees the dashboard", "cases", [tfProtocol("enrollment-guard")], () => editJson(tfProtocol("enrollment-guard"), (protocol) => {
  const step = tfStep(protocol, "home-still-confined");
  Object.assign(step, { status: 200, schema: "page.schema.json" });
  delete step.location;
}), "step home-still-confined: the actor must enroll");
mustFail("D76 case: confirm without a pending setup answered 422", "cases", [tfProtocol("enrollment-guard")], () => editJson(tfProtocol("enrollment-guard"), (protocol) => {
  Object.assign(tfStep(protocol, "confirm-without-setup"), { status: 422, schema: "validation-error.schema.json", body: { errors: { code: ["x"] } } });
}), "step confirm-without-setup: confirm without a live pending setup answers 409");
mustFail("lib: D76 window rule dropped", "cases", ["scripts/check-cases.mjs"], () => {
  const text = readFileSync(at("scripts/check-cases.mjs"), "utf8");
  writeFileSync(at("scripts/check-cases.mjs"), text.replace("Math.abs(factor.offset) <= 1 && ", ""));
}, "step code-outside-window: a valid code signs in");
for (const name of ["attempt-cap", "challenge", "enrollment-guard", "expiry", "no-bypass", "settings-actions", "throttle"]) {
  mustFail(`S2 two-factor-${name} directory deleted`, "cases", [TF(name)], () => {
    rmSync(at(TF(name)), { recursive: true });
  }, "required access case is missing");
}

mustFail("D92: embedded widgets may switch on reorder", "schema", ["schema/dashboard.schema.json"], () => editJson("schema/dashboard.schema.json", (schema) => {
  delete schema.$defs.embeddedTable.properties.features.allOf[1].properties.reorder;
}), "expected invalid, but passed: dashboard/invalid/embedded-table-reorder.json");

mustFail("D93: a reorderable case table sorted by another column", "cases", ["fixtures/access/reorder-policy/input.json"], () => editJson("fixtures/access/reorder-policy/input.json", (input) => {
  input.table.sort = { allowed: ["id"], default: "id" };
}), "a reorderable table's default sort is its order column position ascending");

// D151: a value obtained by another actor (`as`) is refused like one never issued.
const PEER = (name) => `fixtures/access/${name}`;
const peerStep = (protocol, id) => protocol.steps.find((s) => s.id === id);
mustFail("D151: another actor's upload token attaches", "cases", [`${PEER("upload-token")}/expected.admin.protocol.json`], () => editJson(`${PEER("upload-token")}/expected.admin.protocol.json`, (protocol) => {
  Object.assign(peerStep(protocol, "save-peer-token"), { body: { model: { key: 1, label: "Alpha Widget", updatedAt: "2026-12-04T12:00:00Z" }, status: "updated" }, schema: "form.schema.json#/$defs/saveResponse", status: 200 });
}), "step save-peer-token: answers 422 {errors: {photo: [form.validation.upload_invalid]}} (a peer token");
mustFail("D151: the upload case without another actor's token", "cases", [`${PEER("upload-token")}/request.json`, ...["admin", "manager", "readonly"].map((a) => `${PEER("upload-token")}/expected.${a}.protocol.json`)], () => {
  editJson(`${PEER("upload-token")}/request.json`, (request) => {
    request.steps = request.steps.filter((s) => s.id !== "save-peer-token");
  });
  for (const a of ["admin", "manager", "readonly"]) {
    editJson(`${PEER("upload-token")}/expected.${a}.protocol.json`, (protocol) => {
      protocol.steps = protocol.steps.filter((s) => s.id !== "save-peer-token");
    });
  }
}, "missing [\"save-422-peer\",\"peer-own\"]");
mustFail("D151: another actor's child-form handle opens the child", "cases", [`${PEER("child-handle")}/expected.manager.protocol.json`], () => editJson(`${PEER("child-handle")}/expected.manager.protocol.json`, (protocol) => {
  Object.assign(peerStep(protocol, "child-load-peer"), { bodyFile: "expected.manager.child.schema.json", schema: "form.schema.json", status: 200 });
}), "step child-load-peer: answers a bare 404 with no-store (a peer handle");
mustFail("D151: another actor's run answers its poll", "cases", [`${PEER("action-per-row-policy")}/expected.manager.protocol.json`], () => editJson(`${PEER("action-per-row-policy")}/expected.manager.protocol.json`, (protocol) => {
  Object.assign(peerStep(protocol, "run-poll-peer"), { body: { done: 0, failed: 3, finished: true, total: 3 }, headers: { "Cache-Control": "no-store" }, schema: "command.schema.json#/$defs/runProgress", status: 200 });
}), "step run-poll-peer: answers a bare 404 (a run of another actor)");
mustFail("D151: another actor's run channel authorized", "cases", [`${PEER("action-per-row-policy")}/expected.readonly.protocol.json`], () => editJson(`${PEER("action-per-row-policy")}/expected.readonly.protocol.json`, (protocol) => {
  Object.assign(peerStep(protocol, "run-channel-peer"), { body: { auth: "x" }, headers: { "Cache-Control": "no-store" }, ignore: ["/auth"], status: 200 });
}), "step run-channel-peer: answers a bare 403 (a run of another actor)");
mustFail("D151: another actor's signed media URL serves", "cases", [`${PEER("signed-media")}/expected.manager.protocol.json`], () => editJson(`${PEER("signed-media")}/expected.manager.protocol.json`, (protocol) => {
  Object.assign(peerStep(protocol, "signed-peer"), { ...peerStep(protocol, "signed-png"), id: "signed-peer" });
}), "step signed-peer: answers a bare 404 with Cache-Control: no-store (peer)");
mustFail("D151: another actor's activity cursor continues the list", "cases", [`${PEER("detail-activity")}/expected.manager.protocol.json`], () => editJson(`${PEER("detail-activity")}/expected.manager.protocol.json`, (protocol) => {
  peerStep(protocol, "other-actor").body = { ...peerStep(protocol, "more").body };
}), "step other-actor: the activity page answers 200 activityPage {\"items\":[],\"cursor\":null}");
mustFail("D151: a step as an actor the case runs", "cases", [`${PEER("detail-activity")}/request.json`], () => editJson(`${PEER("detail-activity")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "peer-page").as = "manager";
}), "as manager names an actor the case runs");
mustFail("D151: a step as another actor in a new session", "cases", [`${PEER("detail-activity")}/request.json`], () => editJson(`${PEER("detail-activity")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "peer-page").restart = true;
}), "step peer-page: a step as another actor carries no restart");
mustFail("D151: another actor's answer differs between running actors", "cases", [`${PEER("detail-activity")}/expected.readonly.protocol.json`], () => editJson(`${PEER("detail-activity")}/expected.readonly.protocol.json`, (protocol) => {
  peerStep(protocol, "peer-page").ignore.push("/title");
}), "step peer-page: the answer to peer is the same in every actor's protocol file");
mustFail("D151: a step as an actor missing from actor.json", "cases", [`${PEER("detail-activity")}/request.json`], () => editJson(`${PEER("detail-activity")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "peer-page").as = "ghost";
}), "as ghost is not defined in actor.json");

mustFail("D151: another actor's palette cursor continues the list", "cases", [`${PEER("palette-scope")}/expected.manager.protocol.json`], () => editJson(`${PEER("palette-scope")}/expected.manager.protocol.json`, (protocol) => {
  peerStep(protocol, "bolt-peer").body = { ...peerStep(protocol, "peer-bolt-next").body };
}), "step bolt-peer: GET /_xk/palette?q=bolt&module=items&cursor={{pc1}} must answer 200 {\"modules\":[]}");
mustFail("D151: the palette case without another actor's cursor", "cases", [`${PEER("palette-scope")}/request.json`, ...["admin", "manager", "readonly"].map((a) => `${PEER("palette-scope")}/expected.${a}.protocol.json`)], () => {
  editJson(`${PEER("palette-scope")}/request.json`, (request) => {
    request.steps.find((s) => s.id === "bolt-peer").url = "/_xk/palette?q=bolt&module=items&cursor={{c1}}x";
  });
}, "the palette case has no cursor-peer step for manager");
mustFail("D151: the upload case without the other actor's own use", "cases", [`${PEER("upload-token")}/request.json`, ...["admin", "manager", "readonly"].map((a) => `${PEER("upload-token")}/expected.${a}.protocol.json`)], () => {
  editJson(`${PEER("upload-token")}/request.json`, (request) => {
    request.steps = request.steps.filter((s) => s.id !== "peer-save-own");
  });
  for (const a of ["admin", "manager", "readonly"]) {
    editJson(`${PEER("upload-token")}/expected.${a}.protocol.json`, (protocol) => {
      protocol.steps = protocol.steps.filter((s) => s.id !== "peer-save-own");
    });
  }
}, "missing [\"peer-own\"]");
mustFail("D151: a step as another actor in a sign-in case", "cases", ["fixtures/access/two-factor-challenge/request.json"], () => editJson("fixtures/access/two-factor-challenge/request.json", (request) => {
  request.steps[0].as = "member";
}), "steps as another actor are not in sign-in cases");
mustFail("D151: a step as another actor at a later time", "cases", [`${PEER("detail-activity")}/request.json`], () => editJson(`${PEER("detail-activity")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "peer-page").at = 10;
}), "step peer-page: a step as another actor carries no at");
mustFail("D151: another actor's answer in the running actor's body file", "cases", [...["admin", "creator", "editor", "manager"].map((a) => `${PEER("child-handle")}/expected.${a}.protocol.json`)], () => {
  for (const a of ["admin", "creator", "editor", "manager"]) {
    editJson(`${PEER("child-handle")}/expected.${a}.protocol.json`, (protocol) => {
      peerStep(protocol, "peer-open").bodyFile = `expected.${a}.schema.json`;
    });
  }
}, "step peer-open uses another actor's file");
mustFail("D151: another actor's handle sent with a key", "cases", [`${PEER("child-handle")}/request.json`], () => editJson(`${PEER("child-handle")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "child-load-peer").url = "/_xk/form/teams.create?key=10";
}), "another actor's handle is presented without key");
mustFail("D151: another actor's cursor sent for another record", "cases", [`${PEER("detail-activity")}/request.json`], () => editJson(`${PEER("detail-activity")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "other-actor").url = "/_xk/detail/admin.items.show/2/activity/history?cursor={{peerHistory}}";
}), "step other-actor: another actor's cursor is sent for its own record");
mustFail("D151: another actor's signed URL tampered", "cases", [`${PEER("signed-media")}/request.json`], () => editJson(`${PEER("signed-media")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "signed-peer").tamper = "append";
}), "another actor's URL is sent live and unaltered");
mustFail("D151: another actor's signed URL redirects", "cases", [`${PEER("signed-media-redirect")}/expected.manager.protocol.json`], () => editJson(`${PEER("signed-media-redirect")}/expected.manager.protocol.json`, (protocol) => {
  Object.assign(peerStep(protocol, "signed-peer"), { ...peerStep(protocol, "signed-png"), id: "signed-peer" });
}), "step signed-peer: answers a bare 404 with Cache-Control: no-store (peer)");
mustFail("D151: another actor polls its run", "cases", [`${PEER("action-per-row-policy")}/request.json`], () => editJson(`${PEER("action-per-row-policy")}/request.json`, (request) => {
  const own = request.steps.find((s) => s.id === "peer-channel-own");
  Object.assign(own, { method: "GET", url: "/_xk/table/items/actions/runs/{{peerRun}}" });
  delete own.body;
  delete own.headers;
}), "step peer-channel-own: a step as another actor does not poll");
mustFail("D151: another actor starts a run without the ability", "cases", [`${PEER("action-per-row-policy")}/actor.json`], () => editJson(`${PEER("action-per-row-policy")}/actor.json`, (actors) => {
  actors.peer.abilities = actors.peer.abilities.filter((a) => a !== "items.publish");
}), "step peer-run: a step as another actor captures a run that actor may start");
mustFail("D151: another actor's page shows entries it may not see", "cases", [`${PEER("detail-activity")}/expected.peer.schema.json`], () => editJson(`${PEER("detail-activity")}/expected.peer.schema.json`, (page) => {
  page.blocks[0].items[0].text = "Phone changed";
}), "step peer-page: a step as another actor loads a detail page in that actor's scope whose activity block shows that actor's newest");

mustFail("D151: the other actor's own palette use answered empty", "cases", [`${PEER("palette-scope")}/request.json`, ...["admin", "manager", "readonly"].map((a) => `${PEER("palette-scope")}/expected.${a}.protocol.json`)], () => {
  editJson(`${PEER("palette-scope")}/request.json`, (request) => {
    request.steps.find((s) => s.id === "peer-bolt-next").url = "/_xk/palette?q=olt&module=items&cursor={{pc1}}";
  });
  for (const a of ["admin", "manager", "readonly"]) {
    editJson(`${PEER("palette-scope")}/expected.${a}.protocol.json`, (protocol) => {
      Object.assign(peerStep(protocol, "peer-bolt-next"), { body: { modules: [] }, ignore: undefined });
    });
  }
}, "the palette case has no peer-own step for manager");
mustFail("D151: a save refused for another actor's token on a record already written", "cases", [`${PEER("upload-token")}/request.json`], () => editJson(`${PEER("upload-token")}/request.json`, (request) => {
  Object.assign(request.steps.find((s) => s.id === "save-peer-token"), { url: "/_xk/form/items.edit/1" });
}), "record 1, saved with another actor's token, is one admin never wrote");
mustFail("D151: a save refused for another actor's token that wrote", "cases", [`${PEER("upload-token")}/expected.admin.protocol.json`], () => editJson(`${PEER("upload-token")}/expected.admin.protocol.json`, (protocol) => {
  protocol.effects.db.items.find((r) => r.id === 5).updated_at = "2026-12-04T12:00:00Z";
}), "record 5, saved with another actor's token, is one admin never wrote");
mustFail("D151: another actor on another team", "cases", [`${PEER("child-handle")}/actor.json`], () => editJson(`${PEER("child-handle")}/actor.json`, (actors) => {
  actors.peer.attributes.team_id = 20;
}), "peer shares the attributes of a running actor without the scope bypass");
mustFail("D151: a step as another actor in a case that does not model it", "cases", ["fixtures/access/scoping/request.json", "fixtures/access/scoping/actor.json"], () => {
  editJson("fixtures/access/scoping/actor.json", (actors) => {
    actors.peer = { ...actors.manager, id: 9 };
  });
  editJson("fixtures/access/scoping/request.json", (request) => {
    request.steps[0].as = "peer";
  });
}, "steps as another actor are only in the cases that model them");
mustFail("D151: the child case without a save with another actor's handle", "cases", [`${PEER("child-handle")}/request.json`, ...["admin", "creator", "editor", "manager"].map((a) => `${PEER("child-handle")}/expected.${a}.protocol.json`)], () => {
  editJson(`${PEER("child-handle")}/request.json`, (request) => {
    request.steps = request.steps.filter((s) => s.id !== "child-save-peer");
  });
  for (const a of ["admin", "creator", "editor", "manager"]) {
    editJson(`${PEER("child-handle")}/expected.${a}.protocol.json`, (protocol) => {
      protocol.steps = protocol.steps.filter((s) => s.id !== "child-save-peer");
    });
  }
}, "missing [\"422-save-peer\"]");
mustFail("D151: the other actor's own use before the last refusal", "cases", [`${PEER("action-per-row-policy")}/request.json`, ...["admin", "manager", "readonly"].map((a) => `${PEER("action-per-row-policy")}/expected.${a}.protocol.json`)], () => {
  const move = (steps) => {
    const own = steps.splice(steps.findIndex((s) => s.id === "peer-channel-own"), 1)[0];
    steps.splice(steps.findIndex((s) => s.id === "run-channel-peer"), 0, own);
  };
  editJson(`${PEER("action-per-row-policy")}/request.json`, (request) => move(request.steps));
  for (const a of ["admin", "manager", "readonly"]) editJson(`${PEER("action-per-row-policy")}/expected.${a}.protocol.json`, (protocol) => move(protocol.steps));
}, "missing [\"peer-own\"]");
mustFail("D151: another actor's value used before it is captured", "cases", [`${PEER("detail-activity")}/request.json`], () => editJson(`${PEER("detail-activity")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "bogus").url = "/_xk/detail/admin.items.show/1/activity/history?cursor={{peerHistory}}";
}), "{{peerHistory}} is captured by the later step peer-page as another actor");

// D153: after `becomes` the running actor's access changes, and the re-checked endpoints answer the new access.
const BEC = (name) => `fixtures/access/${name}`;
const becStep = (protocol, id) => protocol.steps.find((s) => s.id === id);
const dropSteps = (name, actorsOf, ids) => () => {
  editJson(`${BEC(name)}/request.json`, (request) => {
    request.steps = request.steps.filter((s) => !ids.includes(s.id));
  });
  for (const a of actorsOf) editJson(`${BEC(name)}/expected.${a}.protocol.json`, (protocol) => {
    protocol.steps = protocol.steps.filter((s) => !ids.includes(s.id));
  });
};
const signedFiles = (name) => [`${BEC(name)}/request.json`, ...["manager", "readonly"].map((a) => `${BEC(name)}/expected.${a}.protocol.json`)];
mustFail("D153: a signed URL serves after the media's see is gone", "cases", [`${BEC("signed-media")}/expected.manager.protocol.json`], () => editJson(`${BEC("signed-media")}/expected.manager.protocol.json`, (protocol) => {
  Object.assign(becStep(protocol, "signed-stripped"), { ...becStep(protocol, "signed-kept"), id: "signed-stripped" });
}), "step signed-stripped: answers a bare 404 with Cache-Control: no-store (revoked-see)");
mustFail("D153: a signed URL serves after the record left the scope", "cases", [`${BEC("signed-media")}/expected.manager.protocol.json`], () => editJson(`${BEC("signed-media")}/expected.manager.protocol.json`, (protocol) => {
  Object.assign(becStep(protocol, "signed-moved"), { ...becStep(protocol, "signed-kept"), id: "signed-moved" });
}), "step signed-moved: answers a bare 404 with Cache-Control: no-store (revoked-scope)");
mustFail("D153: a redirect after the record left the scope", "cases", [`${BEC("signed-media-redirect")}/expected.manager.protocol.json`], () => editJson(`${BEC("signed-media-redirect")}/expected.manager.protocol.json`, (protocol) => {
  Object.assign(becStep(protocol, "signed-moved"), { ...becStep(protocol, "signed-kept"), id: "signed-moved" });
}), "step signed-moved: answers a bare 404 with Cache-Control: no-store (revoked-scope)");
mustFail("D153: the signed case without access changes", "cases", signedFiles("signed-media"), dropSteps("signed-media", ["manager", "readonly"], ["signed-still", "signed-moved", "signed-stripped", "signed-restored"]), "missing [\"404-revoked-see\",\"404-revoked-scope\",\"200-after-change\",\"200-restored\"]");
mustFail("D153: a signed URL refused after a change was never served before it", "cases", signedFiles("signed-media"), dropSteps("signed-media", ["manager", "readonly"], ["signed-kept"]), "step signed-still: a URL sent after an access change must have been served to manager, unaltered, before the change");
mustFail("D153: a tampered signed URL after a change", "cases", [`${BEC("signed-media")}/request.json`], () => editJson(`${BEC("signed-media")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "signed-stripped").tamper = "values";
}), "step signed-stripped: after an access change a URL is sent live, unaltered and in its own login session");
mustFail("D153: a clock move after a change", "cases", [`${BEC("signed-media")}/request.json`], () => editJson(`${BEC("signed-media")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "signed-stripped").at = 400;
}), "step signed-stripped: a step that changes the access carries no at");
mustFail("D153: a child handle loads after the parent left the scope", "cases", [`${BEC("child-handle")}/expected.manager.protocol.json`], () => editJson(`${BEC("child-handle")}/expected.manager.protocol.json`, (protocol) => {
  Object.assign(becStep(protocol, "child-load-moved"), { ...becStep(protocol, "child-load-again"), id: "child-load-moved" });
}), "step child-load-moved: answers a bare 404 with no-store (a revoked-scope handle");
mustFail("D153: a child save after the parent left the scope", "cases", [`${BEC("child-handle")}/expected.admin.protocol.json`], () => editJson(`${BEC("child-handle")}/expected.admin.protocol.json`, (protocol) => {
  Object.assign(becStep(protocol, "child-save-moved"), { body: { model: { key: 99, label: "Team Fifty" }, status: "created" }, headers: { "Cache-Control": "no-store" }, ignore: undefined, schema: "form.schema.json#/$defs/saveResponse", status: 200 });
}), "step child-save-moved: answers 422 (validation-error.schema.json");
mustFail("D153: the child case without an access change", "cases", [`${BEC("child-handle")}/request.json`, ...["admin", "creator", "editor", "manager"].map((a) => `${BEC("child-handle")}/expected.${a}.protocol.json`)], dropSteps("child-handle", ["admin", "creator", "editor", "manager"], ["child-load-kept", "child-load-demoted", "child-save-demoted", "child-load-moved", "child-save-moved", "child-load-restored", "child-edit-load-kept", "child-edit-load-revoked", "child-save-edit-revoked", "child-load-reader", ...["options", "resolve", "validate", "generate", "upload"].flatMap((o) => [`child-${o}-kept`, `child-${o}-demoted`, `child-${o}-moved`, `child-${o}-edit-revoked`])]), "missing [\"404-revoked-scope\",\"404-revoked-form\",\"422-save-revoked-scope\",\"422-save-revoked-form\",\"200-after-change\",\"200-restored\",\"op-after-change:resolve\"");
mustFail("D153: a handle with key after a change", "cases", [`${BEC("child-handle")}/request.json`], () => editJson(`${BEC("child-handle")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "child-load-moved").url = "/_xk/form/teams.create?key=10";
}), "step child-load-moved: after an access change a handle is sent live, without key and in its own login session");
mustFail("D153: a lazy chart answers after its see is gone", "cases", [`${BEC("dashboard-widgets")}/expected.manager.protocol.json`], () => editJson(`${BEC("dashboard-widgets")}/expected.manager.protocol.json`, (protocol) => {
  Object.assign(becStep(protocol, "chart-blind"), { ...becStep(protocol, "chart-moved"), id: "chart-blind" });
}), "step chart-blind: widget items-by-status answers a bare 403 to manager, who lacks items.update since the access change");
mustFail("D153: a lazy chart keeps the old scope's figures", "cases", [`${BEC("dashboard-widgets")}/expected.manager.protocol.json`], () => editJson(`${BEC("dashboard-widgets")}/expected.manager.protocol.json`, (protocol) => {
  Object.assign(becStep(protocol, "chart-moved"), { ...becStep(protocol, "chart"), id: "chart-moved" });
}), "step chart-moved: widget items-by-status answers 200");
mustFail("D153: the dashboard case without a revocation", "cases", [`${BEC("dashboard-widgets")}/request.json`, ...["admin", "manager", "readonly"].map((a) => `${BEC("dashboard-widgets")}/expected.${a}.protocol.json`)], dropSteps("dashboard-widgets", ["admin", "manager", "readonly"], ["chart-moved", "stat-moved", "chart-blind", "stat-blind"]), "answers 403 once its see is gone (D110 item 3, D153)");
mustFail("D153: a page step after an access change", "cases", [`${BEC("dashboard-widgets")}/request.json`], () => editJson(`${BEC("dashboard-widgets")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "unknown-form").becomes = "moved";
}), "step unknown-form: after an access change access/dashboard-widgets models only the re-checked calls");
mustFail("D153: an engine search keeps a row that left the scope", "cases", [`${BEC("search-engine-scope")}/expected.manager.protocol.json`], () => editJson(`${BEC("search-engine-scope")}/expected.manager.protocol.json`, (protocol) => {
  becStep(protocol, "match-moved").bodyFile = "expected.manager.match.rows.json";
}), "step match-moved: manager must get exactly the keys []");
mustFail("D153: a signed URL refused while the access holds", "cases", [`${BEC("signed-media")}/expected.manager.protocol.json`], () => editJson(`${BEC("signed-media")}/expected.manager.protocol.json`, (protocol) => {
  Object.assign(becStep(protocol, "signed-still"), { ...becStep(protocol, "signed-moved"), id: "signed-still" });
}), "step signed-still: answers 200 with the stored png file");
mustFail("D153: a redirect refused while the access holds", "cases", [`${BEC("signed-media-redirect")}/expected.manager.protocol.json`], () => editJson(`${BEC("signed-media-redirect")}/expected.manager.protocol.json`, (protocol) => {
  Object.assign(becStep(protocol, "signed-still"), { ...becStep(protocol, "signed-moved"), id: "signed-still" });
}), "step signed-still: answers 302 to the temporary storage URL");
mustFail("D153: the redirect case without access changes", "cases", signedFiles("signed-media-redirect"), dropSteps("signed-media-redirect", ["manager", "readonly"], ["signed-still", "signed-moved", "signed-stripped", "signed-restored"]), "missing [\"404-revoked-see\",\"404-revoked-scope\",\"200-after-change\",\"200-restored\"]");
mustFail("D153: a stripped profile also outside the scope", "cases", [`${BEC("signed-media")}/actor.json`], () => editJson(`${BEC("signed-media")}/actor.json`, (actors) => {
  actors.stripped.attributes.team_id = 20;
}), "step signed-stripped: after an access change the actor lacks the media's see and the record's scope at once");
mustFail("D153: another actor's URL after a change", "cases", [`${BEC("signed-media")}/request.json`], () => editJson(`${BEC("signed-media")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "signed-moved").url = "{{peerPng}}";
}), "step signed-moved: after an access change a URL is sent live, unaltered and in its own login session");
mustFail("D153: a never-issued URL after a change for an actor who was issued URLs", "cases", [`${BEC("signed-media")}/request.json`], () => editJson(`${BEC("signed-media")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "signed-moved").url = "{{unknown}}";
}), "step signed-moved: after an access change manager, who was issued URLs, presents one of them");
mustFail("D153: an anonymous step that changes the access", "cases", [`${BEC("signed-media")}/request.json`], () => editJson(`${BEC("signed-media")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "signed-moved").anonymous = true;
}), "step signed-moved: a step that changes the access carries no anonymous");
mustFail("D153: a child handle loads after the parent form's abilities are gone", "cases", [`${BEC("child-handle")}/expected.manager.protocol.json`], () => editJson(`${BEC("child-handle")}/expected.manager.protocol.json`, (protocol) => {
  Object.assign(becStep(protocol, "child-load-demoted"), { ...becStep(protocol, "child-load-again"), id: "child-load-demoted" });
}), "step child-load-demoted: answers a bare 404 with no-store (a revoked-form handle");
mustFail("D153: a child handle refused while the access holds", "cases", [`${BEC("child-handle")}/expected.admin.protocol.json`], () => editJson(`${BEC("child-handle")}/expected.admin.protocol.json`, (protocol) => {
  Object.assign(becStep(protocol, "child-load-kept"), { ...becStep(protocol, "child-load-moved"), id: "child-load-kept" });
}), "step child-load-kept: answers 200 with the child form and no-store");
mustFail("D153: a demoted profile also outside the scope", "cases", [`${BEC("child-handle")}/actor.json`], () => editJson(`${BEC("child-handle")}/actor.json`, (actors) => {
  actors.demoted.attributes.team_id = 20;
}), "step child-load-demoted: after an access change the actor lost the parent form's abilities and the record's scope at once");
mustFail("D153: a child handle after a change never loaded before it", "cases", [`${BEC("child-handle")}/request.json`, ...["admin", "creator", "editor", "manager"].map((a) => `${BEC("child-handle")}/expected.${a}.protocol.json`)], dropSteps("child-handle", ["admin", "creator", "editor", "manager"], ["child-load-again"]), "step child-load-kept: a handle sent after an access change must have loaded the child for admin before the change");
mustFail("D153: a lazy stat keeps the old scope's figure", "cases", [`${BEC("dashboard-widgets")}/expected.readonly.protocol.json`], () => editJson(`${BEC("dashboard-widgets")}/expected.readonly.protocol.json`, (protocol) => {
  becStep(protocol, "stat-moved").body.value = 1;
}), "step stat-moved: widget open-items answers 200 {\"value\":2}");
mustFail("D153: no lazy stat re-scoped for an actor without the bypass", "cases", [`${BEC("dashboard-widgets")}/seed.sql`, ...["admin", "manager", "readonly"].map((a) => `${BEC("dashboard-widgets")}/expected.${a}.protocol.json`)], () => {
  editText(`${BEC("dashboard-widgets")}/seed.sql`, (sql) => sql.replace("(7, 20, 'Theta Rig', 'draft'", "(7, 20, 'Theta Rig', 'published'"));
  for (const a of ["admin", "manager", "readonly"]) editJson(`${BEC("dashboard-widgets")}/expected.${a}.protocol.json`, (protocol) => {
    becStep(protocol, "stat-moved").body.value = 1;
    becStep(protocol, "chart-moved").body.series[0].values = [1, 1, 1];
    if (a === "admin") for (const id of ["stat", "stat-refresh"]) becStep(protocol, id).body.value = 3;
    if (a === "admin") for (const id of ["chart", "chart-refresh"]) becStep(protocol, id).body.series[0].values = [3, 2, 2];
  });
}, "not shown for [\"open-items\"");
mustFail("D153: the engine case without the stale document in the new scope", "cases", [`${BEC("search-engine-scope")}/request.json`, ...["admin", "manager", "readonly"].map((a) => `${BEC("search-engine-scope")}/expected.${a}.protocol.json`)], dropSteps("search-engine-scope", ["admin", "manager", "readonly"], ["stale-moved"]), "meets a stale document inside the new scope whose row the current scope excludes");
mustFail("D153: the engine case without a row that left the scope", "cases", [`${BEC("search-engine-scope")}/request.json`, ...["admin", "manager", "readonly"].map((a) => `${BEC("search-engine-scope")}/expected.${a}.protocol.json`)], () => {
  dropSteps("search-engine-scope", ["admin", "manager", "readonly"], ["match-moved"])();
  editJson(`${BEC("search-engine-scope")}/request.json`, (request) => {
    request.steps.find((s) => s.id === "stale-moved").becomes = "moved";
  });
}, "no longer finds a row its earlier access found with the same term");
mustFail("D153: a signed URL not served again once the access is restored", "cases", signedFiles("signed-media"), dropSteps("signed-media", ["manager", "readonly"], ["signed-restored"]), "missing [\"200-restored\"]");
mustFail("D153: a child handle not loaded again once the access is restored", "cases", [`${BEC("child-handle")}/request.json`, ...["admin", "creator", "editor", "manager"].map((a) => `${BEC("child-handle")}/expected.${a}.protocol.json`)], dropSteps("child-handle", ["admin", "creator", "editor", "manager"], ["child-load-restored"]), "missing [\"200-restored\"]");
mustFail("D153: a positive control with the running actor's own access", "cases", [`${BEC("signed-media")}/actor.json`], () => editJson(`${BEC("signed-media")}/actor.json`, (actors) => {
  actors.kept.roles = ["manager"];
}), "step signed-still: a profile served after an access change differs from manager's own roles, abilities or attributes");
mustFail("D153: a second access change in the engine case", "cases", [`${BEC("search-engine-scope")}/request.json`], () => editJson(`${BEC("search-engine-scope")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "stale-moved").becomes = "moved";
}), "step stale-moved: the engine oracle compares with the actor's own access");
mustFail("D153: becomes in a case that does not model it", "cases", [`${BEC("scoping")}/request.json`], () => editJson(`${BEC("scoping")}/request.json`, (request) => {
  request.steps.at(-1).becomes = "manager";
}), "becomes is only in the cases that model it");
mustFail("D153: becomes in a sign-in case", "cases", [`${BEC("account-enumeration")}/request.json`], () => editJson(`${BEC("account-enumeration")}/request.json`, (request) => {
  request.steps.at(-1).becomes = "admin";
}), "becomes is not in sign-in cases");
mustFail("D153: becomes names an actor the case runs", "cases", [`${BEC("signed-media")}/request.json`], () => editJson(`${BEC("signed-media")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "signed-moved").becomes = "readonly";
}), "becomes readonly names an actor the case runs or sends steps as");
mustFail("D153: becomes names a missing actor", "cases", [`${BEC("signed-media")}/request.json`], () => editJson(`${BEC("signed-media")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "signed-moved").becomes = "ghost";
}), "becomes ghost is not defined in actor.json");
mustFail("D153: becomes on a step as another actor", "cases", [`${BEC("child-handle")}/request.json`], () => editJson(`${BEC("child-handle")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "peer-open").becomes = "moved";
}), "step peer-open: a step as another actor does not change the running actor's access");
mustFail("D153: a new login session after an access change", "cases", [`${BEC("child-handle")}/request.json`], () => editJson(`${BEC("child-handle")}/request.json`, (request) => {
  request.steps.find((s) => s.id === "child-save-moved").restart = true;
}), "step child-save-moved: no restart after an access change");

// D155: a setup with the server-generated secret, whose codes the runner computes from the captured URI.
const TS = "fixtures/access/two-factor-setup/";
const tsStep = (protocol, id) => protocol.steps.find((s) => s.id === id);
const tsAnswer = (id, edit) => () => editJson(`${TS}expected.member.protocol.json`, (protocol) => edit(tsStep(protocol, id), protocol));
const tsDrop = (ids) => () => {
  editJson(`${TS}request.json`, (request) => {
    request.steps = request.steps.filter((s) => !ids.includes(s.id));
  });
  editJson(`${TS}expected.member.protocol.json`, (protocol) => {
    protocol.steps = protocol.steps.filter((s) => !ids.includes(s.id));
  });
};
const TSP = [`${TS}expected.member.protocol.json`];
const TSB = [`${TS}request.json`, `${TS}expected.member.protocol.json`];
mustFail("D155: a confirm with the pending setup's code refused", "cases", TSP, tsAnswer("confirm-d", (s, protocol) => Object.assign(s, { ...tsStep(protocol, "confirm-other-setup"), id: "confirm-d" })), "step confirm-d: a confirm with a code of the pending secret answers 200");
mustFail("D155: a confirm with another setup's code accepted", "cases", TSP, tsAnswer("confirm-other-setup", (s, protocol) => Object.assign(s, { ...tsStep(protocol, "confirm-d"), id: "confirm-other-setup" })), "step confirm-other-setup: a confirm code that does not match the pending secret answers 422");
mustFail("D155: a valid code after the setup's cap accepted", "cases", TSP, tsAnswer("confirm-a-capped", (s, protocol) => Object.assign(s, { ...tsStep(protocol, "confirm-d"), id: "confirm-a-capped" })), "step confirm-a-capped: confirm without a live pending setup answers 409");
mustFail("D155: a valid code under the lock accepted", "cases", TSP, tsAnswer("confirm-c-throttled", (s, protocol) => Object.assign(s, { ...tsStep(protocol, "confirm-d"), id: "confirm-c-throttled" })), "step confirm-c-throttled: a throttled confirm answers 429");
mustFail("D155: a refused enable issued a setup", "cases", TSP, tsAnswer("confirm-after-refused-enable", (s, protocol) => Object.assign(s, { ...tsStep(protocol, "confirm-other-setup"), id: "confirm-after-refused-enable" })), "step confirm-after-refused-enable: confirm without a live pending setup answers 409");
mustFail("D155: a code of a never-confirmed setup signs in", "cases", TSP, tsAnswer("challenge-other-setup", (s, protocol) => Object.assign(s, { ...tsStep(protocol, "challenge-setup-secret"), id: "challenge-other-setup" })), "step challenge-other-setup: a wrong, reused or out-of-window code answers 422 under code");
mustFail("D155: a refused disable turned two-factor off", "cases", TSP, tsAnswer("login-after-setup", (s, protocol) => Object.assign(s, { ...tsStep(protocol, "login"), id: "login-after-setup" })), "step login-after-setup: a correct password of an actor with two-factor opens the challenge");
mustFail("D155: a remembered device skips the challenge after re-enabling", "cases", TSP, tsAnswer("login-after-reenable", (s, protocol) => Object.assign(s, { ...tsStep(protocol, "login"), id: "login-after-reenable" })), "step login-after-reenable: a correct password of an actor with two-factor opens the challenge");
mustFail("D155: a challenge after disable", "cases", TSP, tsAnswer("login-after-disable", (s, protocol) => Object.assign(s, { ...tsStep(protocol, "login-after-setup"), id: "login-after-disable" })), "step login-after-disable: a correct password of an actor without two-factor signs in");
mustFail("D155: a uri code written as digits", "cases", [`${TS}request.json`], () => editJson(`${TS}request.json`, (request) => {
  request.steps.find((s) => s.id === "confirm-d").body.values.code = "123456";
}), "step confirm-d: a totp factor with uri writes values.code as the marker \"TOTP\"");
mustFail("D155: a uri code out of the window", "cases", [`${TS}request.json`], () => editJson(`${TS}request.json`, (request) => {
  request.steps.find((s) => s.id === "confirm-d").factor.offset = 3;
}), "step confirm-d: a totp factor with uri has an offset of -1 to 1");
mustFail("D155: a uri never captured from an enable", "cases", TSB, () => {
  editJson(`${TS}request.json`, (request) => {
    request.vars.uriZ = request.vars.uriA;
    request.steps.find((s) => s.id === "confirm-other-setup").factor.uri = "uriZ";
  });
}, "step confirm-other-setup: factor.uri uriZ is captured from /setup/otpauthUri of an earlier enable answer");
mustFail("D155: the setup case without the lock", "cases", TSB, tsDrop(["confirm-c-throttled"]), "missing [\"throttled-valid-code\"]");
mustFail("D155: the setup case without re-enabling", "cases", TSB, tsDrop(["enable-e", "confirm-e", "login-after-reenable", "challenge-disabled-secret", "challenge-reenabled", "home-after-reenable"]), "missing [\"re-enabled\"");
mustFail("D155: the setup case with a provisioned secret", "cases", [`${TS}actor.json`], () => editJson(`${TS}actor.json`, (actors) => {
  actors.member.twoFactor = { recoveryCodes: ["q4w8e-r2t6y", "a3s7d-f9g2h", "z5x1c-v7b3n", "m6k2j-h8g4f", "p9o3i-u5y7t", "l2k6j-h4g8d", "c7v3b-n9m1q", "w4e8r-t2y6u"], secret: "KRUGS4ZANFZSAYJAON4W45DIMV2GSYZA" };
}), "the setup case runs an actor without a provisioned twoFactor");
mustFail("D155: two-factor-setup directory deleted", "cases", ["fixtures/access/two-factor-setup"], () => {
  rmSync(at("fixtures/access/two-factor-setup"), { recursive: true });
}, "required access case is missing");

const tsAccept = (id, from) => tsAnswer(id, (s, protocol) => Object.assign(s, { ...tsStep(protocol, from), id }));
mustFail("D155: a setup of an earlier login session confirmed", "cases", TSP, tsAccept("confirm-other-session", "confirm-d"), "step confirm-other-session: confirm without a live pending setup answers 409");
mustFail("D155: a setup past its lifetime confirmed", "cases", TSP, tsAccept("confirm-expired", "confirm-d"), "step confirm-expired: confirm without a live pending setup answers 409");
mustFail("D155: the confirm's time step accepted at the challenge", "cases", TSP, tsAccept("challenge-replayed-step", "challenge-setup-secret"), "step challenge-replayed-step: a wrong, reused or out-of-window code answers 422 under code");
mustFail("D155: a code of the disabled setup signs in", "cases", TSP, tsAccept("challenge-disabled-secret", "challenge-reenabled"), "step challenge-disabled-secret: a wrong, reused or out-of-window code answers 422 under code");
mustFail("D155: the setup case without a refused enable keeping the setup", "cases", TSB, tsDrop(["enable-wrong-password-again"]), "missing [\"refused-enable-kept-setup\"]");
mustFail("D155: the setup case without a refused disable", "cases", TSB, tsDrop(["disable-wrong-password"]), "missing [\"refused-disable-kept\"]");
mustFail("D155: the setup case without the device skipping the challenge", "cases", TSB, tsDrop(["login-device-skips", "home-device-skips"]), "the setup case shows the remembered device skipping the challenge before disable");
mustFail("D155: the other setup's code from an expired setup only", "cases", [`${TS}request.json`], () => editJson(`${TS}request.json`, (request) => {
  request.steps.find((s) => s.id === "confirm-other-setup").factor.uri = "uriC";
}), "missing [\"confirm-other-setup\"]");
mustFail("D155: the device not remembered on the setup secret's challenge", "cases", [`${TS}request.json`], () => editJson(`${TS}request.json`, (request) => {
  request.steps.find((s) => s.id === "challenge-setup-secret").body.values.remember_device = false;
}), "step challenge-setup-secret: a valid code without remember_device pins rememberDevice \"none\"");
mustFail("D155: recovery codes without no-store", "cases", TSP, tsAnswer("confirm-d", (s) => {
  delete s.headers;
}), "step confirm-d: a two-factor answer (200) expects Cache-Control: no-store");
mustFail("D155: one capture name for two setups", "cases", TSP, tsAnswer("enable-c2", (s) => {
  s.capture = { uriC: "/setup/otpauthUri" };
}), "uriC is captured from an earlier enable already");

mustFail("D155: a replay of another step than the confirm's", "cases", [`${TS}request.json`], () => editJson(`${TS}request.json`, (request) => {
  request.steps.find((s) => s.id === "challenge-replayed-step").factor.offset = -1;
}), "missing [\"challenge-replayed-step\"");
mustFail("D155: a replay with a code of another setup", "cases", [`${TS}request.json`], () => editJson(`${TS}request.json`, (request) => {
  request.steps.find((s) => s.id === "challenge-replayed-step").factor.uri = "uriC";
}), "missing [\"challenge-replayed-step\"");
mustFail("D155: a setup of an earlier login session that also expired", "cases", [`${TS}request.json`], () => editJson(`${TS}request.json`, (request) => {
  const steps = request.steps;
  steps.splice(steps.findIndex((s) => s.id === "enable-g") + 1, 0, { ...steps.find((s) => s.id === "home-third-session"), id: "home-before-wait", at: 1240 });
  delete steps.find((s) => s.id === "home-before-wait").at;
  steps.find((s) => s.id === "login-third-session").at = 1240;
}), "missing [\"setup-other-session\"");
mustFail("D155: the revoked device past its lifetime", "cases", [`${TS}request.json`], () => editJson(`${TS}request.json`, (request) => {
  for (const id of ["login-after-reenable", "challenge-disabled-secret", "challenge-reenabled"]) request.steps.find((s) => s.id === id).at = 1300 + 86400 + 60;
}), "revoked by disable or the next confirm");
mustFail("D155: a uri not declared in vars", "cases", [`${TS}request.json`], () => editJson(`${TS}request.json`, (request) => {
  delete request.vars.uriD;
}), "uriD");
mustFail("D155: a confirm without a live setup under the lock", "cases", TSB, () => {
  tsDrop(["enable-c"])();
  editJson(`${TS}request.json`, (request) => {
    request.steps.find((s) => s.id === "confirm-c-throttled").factor.uri = "uriA";
  });
}, "a confirm without a live setup while the actor is locked");

// D158: recorded mail and the sign-up link.
const SU = "fixtures/access/sign-up-link/";
const suStep = (protocol, id) => protocol.steps.find((s) => s.id === id);
const suAnswer = (id, edit) => () => editJson(`${SU}expected.member.protocol.json`, (protocol) => edit(suStep(protocol, id), protocol));
const suAccept = (id, from) => suAnswer(id, (s, protocol) => Object.assign(s, { ...suStep(protocol, from), id }));
const suDrop = (ids) => () => {
  editJson(`${SU}request.json`, (request) => {
    request.steps = request.steps.filter((s) => !ids.includes(s.id));
  });
  editJson(`${SU}expected.member.protocol.json`, (protocol) => {
    protocol.steps = protocol.steps.filter((s) => !ids.includes(s.id));
    protocol.effects.mail = protocol.effects.mail.filter((m) => !ids.includes(m.step));
  });
};
const SUP = [`${SU}expected.member.protocol.json`];
const SUB = [`${SU}request.json`, `${SU}expected.member.protocol.json`];
mustFail("D158: a used link accepted again", "cases", SUP, suAccept("finish-a2-again", "finish-a2"), "step finish-a2-again: a used, replaced, expired or other email's link is refused");
mustFail("D158: a replaced link accepted", "cases", SUP, suAccept("finish-replaced", "finish-a2"), "step finish-replaced: a used, replaced, expired or other email's link is refused");
mustFail("D158: a link accepted for another email", "cases", SUP, suAccept("finish-other-email", "finish-a2"), "step finish-other-email: a used, replaced, expired or other email's link is refused");
mustFail("D158: an expired link accepted", "cases", SUP, suAccept("finish-expired", "finish-a2"), "step finish-expired: a used, replaced, expired or other email's link is refused");
mustFail("D158: a live link refused", "cases", SUP, suAccept("finish-a2", "finish-replaced"), "step finish-a2: a link submit sets the password and ends at the login page");
mustFail("D158: a link submit signs in", "cases", SUP, suAnswer("finish-a2", (s) => {
  s.body.redirect = "/dashboard";
}), "step finish-a2: a link submit sets the password and ends at the login page");
mustFail("D158: signed in after the link submit", "cases", SUP, suAccept("home-after-finish", "home-alice"), "step home-after-finish: a signed-out visit");
mustFail("D158: the sign-up password signs in", "cases", SUP, suAccept("login-sign-up-password", "login-alice"), "step login-sign-up-password: a pending sign-up, a sign-up password and a wrong password answer 422 auth.failed");
mustFail("D158: a pending account signs in", "cases", SUP, suAccept("login-pending", "login-alice"), "step login-pending: a pending sign-up, a sign-up password and a wrong password answer 422 auth.failed");
mustFail("D158: the first sign-up's name kept", "cases", SUP, suAnswer("home-alice", (s) => {
  s.bodyValues["/props/xk/user/name"] = "Alice First";
}), "the latest sign-up's name");
mustFail("D158: a reset mail for a pending email", "cases", SUP, () => editJson(`${SU}expected.member.protocol.json`, (protocol) => {
  protocol.effects.mail.push({ capture: "linkP", purpose: "reset", step: "forgot-pending", to: "bob@example.net" });
}), "step forgot-pending: effects.mail lists for this step exactly no mail");
mustFail("D158: a sign-up without its mail", "cases", SUP, () => editJson(`${SU}expected.member.protocol.json`, (protocol) => {
  protocol.effects.mail = protocol.effects.mail.filter((m) => m.step !== "register-c");
}), "step register-c: effects.mail lists for this step exactly a sign-up mail to carol@example.net");
mustFail("D158: a mail case without effects.mail", "cases", SUP, () => editJson(`${SU}expected.member.protocol.json`, (protocol) => {
  delete protocol.effects;
}), "pins effects.mail");
mustFail("D158: a replaced link opened", "cases", [`${SU}request.json`], () => editJson(`${SU}request.json`, (request) => {
  const steps = request.steps;
  const [open] = steps.splice(steps.findIndex((s) => s.id === "open-a1"), 1);
  steps.splice(steps.findIndex((s) => s.id === "register-a2") + 1, 0, open);
}), "step open-a1: only a live link");
mustFail("D158: one capture name for two mails", "cases", SUP, () => editJson(`${SU}expected.member.protocol.json`, (protocol) => {
  protocol.effects.mail.find((m) => m.step === "register-c").capture = "linkB";
}), "linkB is captured twice");
mustFail("D158: the sign-up link case without a forged host", "cases", [`${SU}request.json`], () => editJson(`${SU}request.json`, (request) => {
  delete request.steps.find((s) => s.id === "register-a2").headers;
}), "missing [\"forged-host-sign-up\"");
mustFail("D158: the sign-up link case without a late finish", "cases", SUB, suDrop(["finish-late"]), "\"finished-late\"]");
mustFail("D158: the sign-up link case without the member's reset", "cases", SUB, suDrop(["forgot-member", "open-reset", "finish-reset", "login-member", "home-member"]), "\"reset-mail\"");
mustFail("D158: sign-up-link directory deleted", "cases", ["fixtures/access/sign-up-link"], () => {
  rmSync(at("fixtures/access/sign-up-link"), { recursive: true });
}, "required access case is missing");

mustFail("D158: a link page without no-store", "cases", SUP, suAnswer("open-a2", (s) => {
  delete s.headers;
}), "step open-a2: a mail link page carries a grant in its URL");
mustFail("D158: the sign-up link case without a login after opening", "cases", SUB, suDrop(["login-opened"]), "\"opened-still-pending\"");
mustFail("D158: the sign-up link case without a token for the member's email", "cases", SUB, suDrop(["finish-other-account"]), "\"other-email-account\"");
mustFail("D158: the sign-up link case without the member's password kept", "cases", SUB, suDrop(["login-member-kept", "home-member-kept"]), "\"actor-kept\"");
mustFail("D158: the sign-up link case without a visit after the finish", "cases", SUB, suDrop(["home-after-finish"]), "\"signed-out-after-sign-up\"");
mustFail("D158: the sign-up link case without a visit after the reset", "cases", SUB, suDrop(["home-after-reset"]), "\"signed-out-after-reset\"");
mustFail("D158: the sign-up link case without a reset token for a pending email", "cases", SUB, suDrop(["finish-reset-other"]), "\"other-email-reset\"");
mustFail("D158: the replaced sign-up password tried instead of the latest", "cases", [`${SU}request.json`], () => editJson(`${SU}request.json`, (request) => {
  request.steps.find((s) => s.id === "login-sign-up-password").body.values.password = "Join-Pass-7154";
}), "\"sign-up-password-inactive\"");
mustFail("D158: effects.mail outside a mail case", "cases", ["fixtures/access/scoping/expected.admin.protocol.json"], () => editJson("fixtures/access/scoping/expected.admin.protocol.json", (protocol) => {
  protocol.effects = { ...(protocol.effects ?? {}), mail: [] };
}), "effects.mail is predicted only in a case that declares auth.register.linkMinutes");
mustFail("D158: a mail link capture not declared in vars", "cases", [`${SU}request.json`], () => editJson(`${SU}request.json`, (request) => {
  delete request.vars.linkC;
}), "captured linkC is not declared in vars");
mustFail("D158: a mail on a step that sends none", "cases", SUP, () => editJson(`${SU}expected.member.protocol.json`, (protocol) => {
  protocol.effects.mail.push({ capture: "linkP", purpose: "sign-up", step: "login-pending", to: "alice@example.net" });
}), "effects.mail: step login-pending sends no mail");
mustFail("D158: a token never captured from a link page", "cases", SUP, suAnswer("open-reset", (s) => {
  delete s.capture;
}), "token {{tokenR}} is captured from a mail link page");

mustFail("D158: the sign-up link case without a forged host on the reset", "cases", [`${SU}request.json`], () => editJson(`${SU}request.json`, (request) => {
  delete request.steps.find((s) => s.id === "forgot-member").headers;
}), "\"forged-host-reset\"");
mustFail("D158: a forged host that is the application's own", "cases", [`${SU}request.json`], () => editJson(`${SU}request.json`, (request) => {
  request.steps.find((s) => s.id === "register-a2").headers["X-Forwarded-Host"] = "localhost";
}), "\"forged-host-sign-up\"");
mustFail("D158: a link page without no-referrer", "cases", SUP, suAnswer("open-a2", (s) => {
  delete s.headers["Referrer-Policy"];
}), "step open-a2: a mail link page carries a grant in its URL");
mustFail("D158: a link page for another email", "cases", SUP, suAnswer("open-a2", (s) => {
  s.bodyValues["/props/schema/values/email"] = "bob@example.net";
}), "step open-a2: a mail link opens the auth.reset page with the link's email");
mustFail("D158: a second reset link while one is outstanding", "cases", SUB, () => {
  for (const file of ["request.json", "expected.member.protocol.json"]) {
    editJson(`${SU}${file}`, (doc) => {
      const i = doc.steps.findIndex((s) => s.id === "forgot-member");
      doc.steps.splice(i + 1, 0, { ...doc.steps[i], id: "forgot-member-again" });
    });
  }
}, "a second reset link while one is outstanding");
for (const [ids, tag] of [
  [["login-pending"], "pending-refused"],
  [["login-replaced-password"], "replaced-password-refused"],
  [["login-replaced-after-finish"], "replaced-password-after-finish"],
  [["login-expired"], "expired-still-pending"],
  [["login-expired-refused"], "refused-not-set-expired"],
  [["login-after-replaced"], "refused-not-set"],
  [["finish-replaced"], "superseded"],
  [["finish-other-email"], "other-email-pending"],
  [["finish-other-finished"], "other-email-finished"],
  [["finish-a2-again"], "used-twice"],
  [["finish-reset-again"], "reset-used-twice"],
  [["finish-expired"], "expired"],
  [["forgot-pending"], "forgot-pending-no-mail"],
]) {
  mustFail(`D158: the sign-up link case without ${tag}`, "cases", SUB, suDrop(ids), `"${tag}"`);
}

// D161: cursor and idle-session lifetimes.
const LDA = "fixtures/access/detail-activity/";
const LDA_ACTORS = ["admin", "manager", "outsider", "readonly"];
const LDA_ALL = [`${LDA}request.json`, `${LDA}input.json`, ...LDA_ACTORS.map((a) => `${LDA}expected.${a}.protocol.json`)];
const ltStep = (doc, id) => doc.steps.find((s) => s.id === id);
const ldaDrop = (ids) => () => {
  for (const file of ["request.json", ...LDA_ACTORS.map((a) => `expected.${a}.protocol.json`)]) editJson(`${LDA}${file}`, (doc) => {
    doc.steps = doc.steps.filter((s) => !ids.includes(s.id));
  });
};
const ldaCopy = (id, from) => () => editJson(`${LDA}expected.admin.protocol.json`, (protocol) => Object.assign(ltStep(protocol, id), { ...ltStep(protocol, from), id }));
mustFail("D161: an expired activity cursor continues the list", "cases", LDA_ALL, ldaCopy("expired-more", "late-more"), "step expired-more: the activity page answers 200 activityPage");
mustFail("D161: an activity cursor ends the list before its expiry", "cases", LDA_ALL, ldaCopy("late-more", "expired-more"), "step late-more: the activity page answers 200 activityPage");
mustFail("D161: detail-activity without an expired cursor", "cases", LDA_ALL, ldaDrop(["expired-more", "second-expired"]), "\"expired\"");
mustFail("D161: detail-activity without a late cursor", "cases", LDA_ALL, ldaDrop(["late-more", "expired-more", "second-late", "second-expired"]), "\"late\"");
mustFail("D161: detail-activity without cursorMinutes", "cases", LDA_ALL, () => editJson(`${LDA}input.json`, (input) => {
  delete input.detail.cursorMinutes;
}), "declares detail.cursorMinutes (D161)");
mustFail("D161: an activity cursor presented near its expiry", "cases", LDA_ALL, () => editJson(`${LDA}request.json`, (request) => {
  ltStep(request, "late-more").at = 1790;
}), "within 60 s of its 1800 s lifetime");
mustFail("D161: an expired activity cursor after a new login session", "cases", LDA_ALL, () => editJson(`${LDA}request.json`, (request) => {
  ltStep(request, "expired-more").restart = true;
}), "so its age is the only cause (D161)");
mustFail("D161: cursorMinutes without an activity block", "cases", ["fixtures/access/detail-widget-reorder/input.json"], () => editJson("fixtures/access/detail-widget-reorder/input.json", (input) => {
  input.detail.cursorMinutes = 30;
}), "detail.cursorMinutes come with detail.activity");
mustFail("D161: at in a case without a lifetime", "cases", ["fixtures/access/scoping/request.json"], () => editJson("fixtures/access/scoping/request.json", (request) => {
  request.steps[1].at = 60;
}), "at also to signed media (D134) and to cases with a cursor or idle lifetime (D161)");

const LPS = "fixtures/access/palette-scope/";
const LPS_ACTORS = ["admin", "manager", "readonly"];
const LPS_ALL = [`${LPS}request.json`, `${LPS}input.json`, ...LPS_ACTORS.map((a) => `${LPS}expected.${a}.protocol.json`)];
const lpsDrop = (ids) => () => {
  for (const file of ["request.json", ...LPS_ACTORS.map((a) => `expected.${a}.protocol.json`)]) editJson(`${LPS}${file}`, (doc) => {
    doc.steps = doc.steps.filter((s) => !ids.includes(s.id));
  });
};
const lpsCopy = (id, from) => () => editJson(`${LPS}expected.manager.protocol.json`, (protocol) => Object.assign(ltStep(protocol, id), { ...ltStep(protocol, from), id }));
mustFail("D161: an expired palette cursor answers its next page", "cases", LPS_ALL, lpsCopy("bolt-expired", "bolt-late"), "step bolt-expired: GET");
mustFail("D161: a palette cursor refused before its expiry", "cases", LPS_ALL, lpsCopy("bolt-late", "bolt-expired"), "step bolt-late: GET");
mustFail("D161: palette-scope without an expired cursor", "cases", LPS_ALL, lpsDrop(["bolt-expired", "bolt-again-expired"]), "no cursor-expired step");
mustFail("D161: palette-scope without a late cursor", "cases", LPS_ALL, lpsDrop(["bolt-late", "bolt-expired", "bolt-again-late", "bolt-again-expired"]), "no cursor-late step");
mustFail("D161: palette-scope without cursorMinutes", "cases", LPS_ALL, () => editJson(`${LPS}input.json`, (input) => {
  delete input.palette.cursorMinutes;
}), "declares palette.cursorMinutes (D161)");
mustFail("D161: a tampered expired palette cursor", "cases", LPS_ALL, () => editJson(`${LPS}request.json`, (request) => {
  ltStep(request, "bolt-expired").url += "x";
}), "so its age is the only cause (D161)");
mustFail("D161: a palette cursor presented near its expiry", "cases", LPS_ALL, () => editJson(`${LPS}request.json`, (request) => {
  ltStep(request, "bolt-expired").at = 1830;
}), "within 60 s of its 1800 s lifetime");

mustFail("D161: detail-activity without a cursor issued after the sign-in", "cases", LDA_ALL, ldaDrop(["second-page", "second-more", "second-late", "second-expired"]), "\"late-issued\"");
mustFail("D161: an expired activity cursor never used before", "cases", LDA_ALL, ldaDrop(["second-late"]), "a single-use cursor cannot pass for an expiring one");
mustFail("D161: palette-scope without a cursor issued after the sign-in", "cases", LPS_ALL, lpsDrop(["bolt-again", "bolt-again-next", "bolt-again-late", "bolt-again-expired"]), "no cursor-late-issued step");
mustFail("D161: a single-use activity cursor passes for an expiring one", "cases", LDA_ALL, ldaDrop(["fresh-more"]), "a single-use cursor cannot pass for an expiring one");
mustFail("D161: a single-use palette cursor passes for an expiring one", "cases", LPS_ALL, lpsDrop(["bolt-again-next"]), "a single-use cursor cannot pass for an expiring one");
mustFail("D161: an expired palette cursor never used before", "cases", LPS_ALL, lpsDrop(["bolt-again-late"]), "a single-use cursor cannot pass for an expiring one");
mustFail("D161: idleSession on a non-dashboard case", "cases", ["fixtures/access/scoping/input.json"], () => editJson("fixtures/access/scoping/input.json", (input) => {
  input.idleSession = { login: "/login", minutes: 30 };
}), "input.json idleSession belongs to the dashboard case access/idle-session");

const LIS = "fixtures/access/idle-session/";
const LIS_ALL = ["request.json", "input.json", "expected.admin.protocol.json", "expected.manager.protocol.json"].map((f) => `${LIS}${f}`);
const lisDrop = (ids) => () => {
  for (const file of ["request.json", "expected.admin.protocol.json", "expected.manager.protocol.json"]) editJson(`${LIS}${file}`, (doc) => {
    doc.steps = doc.steps.filter((s) => !ids.includes(s.id));
  });
};
const lisAnswer = (id, edit) => () => editJson(`${LIS}expected.admin.protocol.json`, (protocol) => edit(ltStep(protocol, id), protocol));
const lisCopy = (id, from) => lisAnswer(id, (s, protocol) => {
  for (const k of Object.keys(s)) delete s[k];
  Object.assign(s, { ...ltStep(protocol, from), id });
});
mustFail("D161: a widget load after the idle end answers figures", "cases", LIS_ALL, lisCopy("stat-ended", "stat"), "step stat-ended: a widget load of an ended session answers 401");
mustFail("D161: lazy loads keep the session alive", "cases", LIS_ALL, lisCopy("chart-ended-late", "chart"), "step chart-ended-late: a widget load of an ended session answers 401");
mustFail("D161: a visit after the idle end answers the page", "cases", LIS_ALL, lisCopy("page-ended", "page"), "step page-ended: a page visit of an ended session redirects to /login");
mustFail("D161: an ended session redirected elsewhere", "cases", LIS_ALL, lisAnswer("page-ended", (s) => {
  s.location = "/dashboard";
}), "step page-ended: a page visit of an ended session redirects to /login");
mustFail("D161: a 401 with a figure body", "cases", LIS_ALL, lisAnswer("stat-ended", (s) => {
  s.body = { value: 4 };
}), "step stat-ended: a widget load of an ended session answers 401 with no body");
mustFail("D161: a dashboard visit that does not extend the session", "cases", LIS_ALL, lisCopy("stat-after-visit", "stat-ended"), "step stat-after-visit: widget open-items answers 200");
mustFail("D161: idle-session without a stat load before an end", "cases", LIS_ALL, lisDrop(["stat", "stat-refresh", "stat-after-visit"]), "\"no-extend:open-items\"");
mustFail("D161: idle-session without a chart load before an end", "cases", LIS_ALL, lisDrop(["chart", "chart-refresh", "chart-after-visit"]), "\"no-extend:items-by-status\"");
mustFail("D161: idle-session without an ended visit", "cases", LIS_ALL, lisDrop(["page-ended"]), "\"ended-page\"");
mustFail("D161: idle-session without an ended widget load", "cases", LIS_ALL, lisDrop(["stat-ended", "chart-ended", "chart-ended-late"]), "\"ended-json\"");
mustFail("D161: idle-session without a step kept by a visit", "cases", LIS_ALL, lisDrop(["stat-after-visit", "chart-after-visit", "chart-ended-late"]), "\"page-extends\"");
mustFail("D161: idle-session without idleSession", "cases", LIS_ALL, () => editJson(`${LIS}input.json`, (input) => {
  delete input.idleSession;
}), "declares idleSession and dashboard (D161)");
mustFail("D161: an idle step near the end", "cases", LIS_ALL, () => editJson(`${LIS}request.json`, (request) => {
  ltStep(request, "stat-refresh").at = 1770;
}), "within 60 s of its 1800 s idle lifetime");
mustFail("D161: an idle case step as another actor", "cases", LIS_ALL, () => editJson(`${LIS}request.json`, (request) => {
  ltStep(request, "stat").as = "manager";
}), "sends only the running actor's own requests");
mustFail("D161: idleSession outside access/idle-session", "cases", ["fixtures/access/dashboard-widgets/input.json"], () => editJson("fixtures/access/dashboard-widgets/input.json", (input) => {
  input.idleSession = { login: "/login", minutes: 30 };
}), "belongs to the required case access/idle-session");
mustFail("D161: a 401 with a body file", "cases", LIS_ALL, lisAnswer("chart-ended", (s) => {
  s.bodyFile = "expected.admin.schema.json";
}), "step chart-ended: a widget load of an ended session answers 401");

// XIT-330: the 1.1 set, first batch (D168-D171).
const shAnswer = (actor, id, edit) => () => editJson(SHP(actor), (protocol) => edit(protocol.steps.find((s) => s.id === id)));
mustFail("D168: a page visit after sign-out answered 200", "cases", [SHP("admin")], shAnswer("admin", "page-signed-out", (s) => {
  s.status = 200;
  delete s.location;
}), "answers a bare 302 to /login");
mustFail("D168: a full page load after sign-out sent elsewhere", "cases", [SHP("manager")], shAnswer("manager", "document-signed-out", (s) => {
  s.location = "/items";
}), "answers a bare 302 to /login");
mustFail("D168: a page visit after sign-out with a body", "cases", [SHP("readonly")], shAnswer("readonly", "page-signed-out", (s) => {
  s.schema = "page.schema.json";
}), "answers a bare 302 to /login");
mustFail("D168: the Inertia visit after sign-out dropped", "cases", SH_ALL, shDrop("page-signed-out"), "page-signed-out");
mustFail("D168: the full page load after sign-out dropped", "cases", SH_ALL, shDrop("document-signed-out"), "document-signed-out");
mustFail("D168: a page visit after sign-out without nosniff", "cases", [SHP("admin")], shAnswer("admin", "document-signed-out", (s) => {
  delete s.headers["X-Content-Type-Options"];
}), "X-Content-Type-Options: nosniff");
mustFail("D169: the null origin granted", "cases", [SHP("admin")], shAnswer("admin", "json-null-origin", (s) => {
  s.headers["Access-Control-Allow-Origin"] = "null";
}), "Access-Control-Allow-Origin and Access-Control-Allow-Credentials absent");
mustFail("D169: the null-origin POST pinned to 200", "cases", [SHP("manager")], shAnswer("manager", "json-null-origin", (s) => {
  delete s.statusIn;
  s.status = 200;
}), "pins statusIn");
mustFail("D169: the null-origin POST dropped", "cases", SH_ALL, shDrop("json-null-origin"), "json-null-origin");
mustFail("D169: a cookieless call answered 200", "cases", [SHP("readonly")], shAnswer("readonly", "json-cookieless", (s) => {
  s.status = 200;
}), "answers a bare 401 (D169)");
mustFail("D169: a cookieless call answered 403", "cases", [SHP("admin")], shAnswer("admin", "json-cookieless", (s) => {
  s.status = 403;
}), "answers a bare 401 (D169)");
mustFail("D169: a cookieless call with a body", "cases", [SHP("manager")], shAnswer("manager", "json-cookieless", (s) => {
  s.body = { count: 0, showSelected: false };
  s.schema = "selection.schema.json";
}), "answers a bare 401 (D169)");
mustFail("D169: the cookieless call dropped", "cases", SH_ALL, shDrop("json-cookieless"), "json-cookieless");
mustFail("D169: a second cookieless step in the headers case", "cases", [`${SH}request.json`], () => editJson(`${SH}request.json`, (request) => {
  request.steps.find((s) => s.id === "json").anonymous = true;
}), "exactly one cookieless step (D169)");
mustFail("D169: a cookieless preflight in the headers case", "cases", [`${SH}request.json`], () => editJson(`${SH}request.json`, (request) => {
  delete request.steps.find((s) => s.id === "json-cookieless").anonymous;
  request.steps.find((s) => s.id === "preflight-xk").anonymous = true;
}), "a cookieless step in the security headers case is a plain-JSON POST");
mustFail("D169: the null-origin POST sent from another origin", "cases", [`${SH}request.json`], () => editJson(`${SH}request.json`, (request) => {
  request.steps.find((s) => s.id === "json-null-origin").headers.Origin = "https://evil.example";
}), "\"json-null-origin\"");
mustFail("D169: anonymous on a table step outside the headers case", "cases", ["fixtures/access/scoping/request.json"], () => editJson("fixtures/access/scoping/request.json", (request) => {
  request.steps.find((s) => s.url.startsWith("/_xk/")).anonymous = true;
}), "and to one plain-JSON call of access/security-headers (D169)");
const NSC = "fixtures/access/notifications-scope/";
mustFail("D170: the page names another actor's channel", "cases", [`${NSC}expected.admin.protocol.json`], () => editJson(`${NSC}expected.admin.protocol.json`, (protocol) => {
  const manager = JSON.parse(readFileSync(at(`${NSC}actor.json`), "utf8")).manager;
  protocol.steps.find((s) => s.id === "page").bodyValues["/props/xk/notifications/channel"] = `private-xk.notifications.${manager.id}`;
}), "(D170)");
mustFail("D170: the page without the channel pinned", "cases", [`${NSC}expected.manager.protocol.json`], () => editJson(`${NSC}expected.manager.protocol.json`, (protocol) => {
  protocol.steps.find((s) => s.id === "page").bodyValues = { "/encryptHistory": true };
}), "(D170)");
mustFail("D170: the page visit dropped", "cases", NS_OUT, () => {
  for (const file of NS_OUT) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "page");
  });
}, "visits it as");
mustFail("D170: the notifications case without notifications.page", "cases", NS_OUT.concat([`${NSC}input.json`]), () => editJson(`${NSC}input.json`, (input) => {
  delete input.notifications.page;
}), "declares notifications.page");
mustFail("D171: a URL served after 15 minutes of a longer lifetime", "cases", [`${SM}request.json`], () => editJson(`${SM}request.json`, (request) => {
  request.steps.find((s) => s.id === "signed-late").at = 961;
  request.steps.find((s) => s.id === "signed-expired").at = 962;
}), "step signed-late: answers a bare 404");
mustFail("D168: a signed-out visit of a page not read before", "cases", [`${SH}request.json`], () => editJson(`${SH}request.json`, (request) => {
  request.steps.find((s) => s.id === "document-signed-out").url = "/items/1";
}), "repeats a visit of the same kind and URL");
mustFail("D168: a signed-out page step of neither kind", "cases", [`${SH}request.json`], () => editJson(`${SH}request.json`, (request) => {
  request.steps.find((s) => s.id === "document-signed-out").headers = { Accept: "application/json" };
}), "is an Inertia visit or a full page load (D168)");
mustFail("D171: access/signed-media-redirect configured at 15 minutes", "cases", ["fixtures/access/signed-media-redirect/input.json"], () => editJson("fixtures/access/signed-media-redirect/input.json", (input) => {
  input.media.signed.ttlMinutes = 15;
}), "configures ttlMinutes below 15");
mustFail("D171: access/signed-media configured at 15 minutes", "cases", [`${SM}input.json`], () => editJson(`${SM}input.json`, (input) => {
  input.media.signed.ttlMinutes = 15;
}), "configures ttlMinutes above 15");

// XIT-354: the 1.2 set, remember-device (D172).
const rdRequest = (change) => editJson(`${RD}request.json`, (request) => change(request.steps));
const rdStepOf = (steps, id) => steps.find((s) => s.id === id);
mustFail("D172: another actor's token skips the challenge", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("login-other-device", (s) => { s.body.redirect = "/dashboard"; }), "another actor's remember-device token");
mustFail("D172: a password change keeps the token", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("login-after-password-change", (s) => { s.body.redirect = "/dashboard"; }), "opens the challenge");
mustFail("D172: log out other sessions keeps the token", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("login-after-other-sessions", (s) => { s.body.redirect = "/dashboard"; }), "opens the challenge");
mustFail("D172: a wrong password with the token answers otherwise", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("login-device-wrong-password-twin", (s) => { s.body.errors.email = ["Wrong password."]; }), "with and without a remember-device token alike");
mustFail("D172: the device pair compares through ignore", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("login-device-wrong-password-twin", (s) => { s.ignore = ["/errors/email/0"]; }), "no ignore");
mustFail("D172: a device pair points at a step sent with a token", "cases", [`${RD}request.json`], () => rdRequest((steps) => { rdStepOf(steps, "login-device-wrong-password-twin").sameAs = "login-device-wrong-password"; }), "a step of a device pair carries no");
mustFail("D172: the device pair without a token", "cases", [`${RD}request.json`, `${RD}expected.member.protocol.json`], () => {
  for (const file of ["request.json", "expected.member.protocol.json"]) {
    editJson(`${RD}${file}`, (doc) => {
      const twin = doc.steps.find((s) => s.id === "login-device-wrong-password-twin");
      doc.steps.splice(doc.steps.indexOf(twin), 1);
      doc.steps.splice(doc.steps.findIndex((s) => s.id === "login") + 1, 0, twin);
    });
  }
}, "a device pair sends the wrong password with a remember-device token in the jar");
mustFail("D172: a revoked token answers a wrong password otherwise", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("login-revoked-wrong-password", (s) => { s.status = 429; }), "with and without a remember-device token alike");
mustFail("D172: no device pair with a revoked token", "cases", [`${RD}request.json`, `${RD}expected.member.protocol.json`], () => {
  for (const file of ["request.json", "expected.member.protocol.json"]) {
    editJson(`${RD}${file}`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "login-revoked-wrong-password"); });
  }
}, "wrong-password-alike-revoked");
mustFail("D172: deviceOf names the running actor", "cases", [`${RD}request.json`], () => rdRequest((steps) => { rdStepOf(steps, "login-other-device").deviceOf = "member"; }), "names an actor of actor.json that the case does not run");
mustFail("D172: deviceOf on a page visit", "cases", [`${RD}request.json`], () => rdRequest((steps) => { rdStepOf(steps, "home-after-other-device").deviceOf = "other"; }), "deviceOf is only on a login submit");
mustFail("D172: deviceOf only after the actor's own token ended", "cases", [`${RD}request.json`, `${RD}expected.member.protocol.json`], () => {
  for (const file of ["request.json", "expected.member.protocol.json"]) {
    editJson(`${RD}${file}`, (doc) => {
      const moved = doc.steps.filter((s) => ["login-other-device", "home-after-other-device"].includes(s.id));
      doc.steps = doc.steps.filter((s) => !moved.includes(s));
      doc.steps.splice(doc.steps.findIndex((s) => s.id === "home-after-other-sessions") + 1, 0, ...moved);
    });
  }
  rdRequest((steps) => { rdStepOf(steps, "login-other-device").at = 86950; });
}, "other-actor-own-valid");
mustFail("D172: a foreign-token login between the skips and the change", "cases", [`${RD}request.json`, `${RD}expected.member.protocol.json`], () => {
  for (const file of ["request.json", "expected.member.protocol.json"]) {
    editJson(`${RD}${file}`, (doc) => {
      const moved = doc.steps.filter((s) => ["login-other-device", "home-after-other-device"].includes(s.id));
      doc.steps = doc.steps.filter((s) => !moved.includes(s));
      doc.steps.splice(doc.steps.findIndex((s) => s.id === "login-after-other-sessions"), 0, ...moved);
    });
  }
  rdRequest((steps) => { rdStepOf(steps, "login-other-device").at = 86900; });
}, "revoked-other-sessions");
mustFail("D172: deviceOf on a device pair", "cases", [`${RD}request.json`], () => rdRequest((steps) => { rdStepOf(steps, "login-device-wrong-password-twin").deviceOf = "other"; }), "deviceOf is on a login with the actor's correct password");
mustFail("D172: deviceOf with an account change", "cases", [`${RD}request.json`], () => rdRequest((steps) => { rdStepOf(steps, "login-after-other-sessions").deviceOf = "other"; }), "an account change comes with restart on a login submit, without deviceOf");
mustFail("D172: deviceOf with a wrong password", "cases", [`${RD}request.json`], () => rdRequest((steps) => { rdStepOf(steps, "login-other-device").body.values.password = "Synthetic-Pass-0000"; }), "deviceOf is on a login with the actor's correct password");
mustFail("D172: an account change without restart", "cases", [`${RD}request.json`], () => rdRequest((steps) => { delete rdStepOf(steps, "login-after-other-sessions").restart; }), "an account change comes with restart");
mustFail("D172: a password change to the same password", "cases", [`${RD}request.json`], () => rdRequest((steps) => { const s = rdStepOf(steps, "login-after-password-change"); s.account.password = "Synthetic-Pass-7390"; s.body.values.password = "Synthetic-Pass-7390"; }), "sets a new non-empty password");
mustFail("D172: log out other sessions proven by one skip only", "cases", [`${RD}request.json`, `${RD}expected.member.protocol.json`], () => {
  for (const file of ["request.json", "expected.member.protocol.json"]) {
    editJson(`${RD}${file}`, (doc) => { doc.steps = doc.steps.filter((s) => !["login-device-new-password-again", "home-device-new-password-again"].includes(s.id)); });
  }
}, "revoked-other-sessions");
mustFail("D172: a password change proven by one skip only", "cases", [`${RD}request.json`, `${RD}expected.member.protocol.json`], () => {
  for (const file of ["request.json", "expected.member.protocol.json"]) {
    editJson(`${RD}${file}`, (doc) => { doc.steps = doc.steps.filter((s) => !["login-device-fresh-again", "home-device-fresh-again"].includes(s.id)); });
  }
}, "revoked-password-change");
mustFail("D172: account outside a sign-in case", "cases", ["fixtures/access/scoping/request.json"], () => editJson("fixtures/access/scoping/request.json", (request) => { request.steps[0].account = { change: "other-sessions" }; }), "deviceOf and account belong to subject");
mustFail("D172: account.password with other-sessions", "schema", [`${RD}request.json`], () => rdRequest((steps) => { rdStepOf(steps, "login-after-other-sessions").account.password = "Synthetic-Pass-1357"; }), "/account");
mustFail("D172: a password change without the password", "schema", [`${RD}request.json`], () => rdRequest((steps) => { delete rdStepOf(steps, "login-after-password-change").account.password; }), "/account");
mustFail("D172: an unknown account change", "schema", [`${RD}request.json`], () => rdRequest((steps) => { rdStepOf(steps, "login-after-other-sessions").account.change = "admin-reset"; }), "/account/change");
mustFail("D172: the new password comes back", "cases", [`${RD}expected.member.protocol.json`], () => rdStep("home-after-password-change", (s) => { s.location = "/login?p=Synthetic-Pass-2468"; }), "comes back");

// XIT-356: the 1.3 set, two-factor (D173).
const tfDir = (name) => `fixtures/access/two-factor-${name}/`;
const tfExpected = (name, id, change) => editJson(`${tfDir(name)}expected.member.protocol.json`, (protocol) => change(protocol.steps.find((s) => s.id === id)));
const tfRequest = (name, id, change) => editJson(`${tfDir(name)}request.json`, (request) => change(request.steps.find((s) => s.id === id)));
const tfDrop = (name, ids) => {
  for (const file of ["request.json", "expected.member.protocol.json"]) editJson(`${tfDir(name)}${file}`, (doc) => { doc.steps = doc.steps.filter((s) => !ids.includes(s.id)); });
};
mustFail("D173: a replayed session resets the attempt count", "cases", [`${tfDir("attempt-cap")}expected.member.protocol.json`], () => tfExpected("attempt-cap", "valid-after-cap-replayed", (s) => { delete s.ignore; delete s.headers; s.status = 200; s.schema = "auth.schema.json#/$defs/response"; s.body = { redirect: "/dashboard" }; s.setCookies = "strict"; }), "an expired, exhausted or invalidated challenge");
mustFail("D173: a replayed submit names the login", "cases", [`${tfDir("attempt-cap")}request.json`], () => tfRequest("attempt-cap", "valid-after-cap-replayed", (s) => { s.jarFrom = "login"; }), "names an earlier submit on it sent while it lived");
mustFail("D173: a replayed submit names a later step", "cases", [`${tfDir("attempt-cap")}request.json`], () => tfRequest("attempt-cap", "valid-after-cap-replayed", (s) => { s.jarFrom = "valid-after-cap"; }), "sent while it lived");
mustFail("D173: a replayed submit before the cap", "cases", [`${tfDir("attempt-cap")}request.json`], () => tfRequest("attempt-cap", "wrong-3", (s) => { s.jarFrom = "wrong-1"; }), "comes after the challenge's cap");
mustFail("D173: a replayed submit with a wrong code", "cases", [`${tfDir("attempt-cap")}request.json`], () => tfRequest("attempt-cap", "valid-after-cap-replayed", (s) => { s.factor = { type: "wrong" }; s.body.values.code = "000000"; }), "would be valid on a live challenge");
mustFail("D173: no replayed submit after the cap", "cases", [`${tfDir("attempt-cap")}request.json`, `${tfDir("attempt-cap")}expected.member.protocol.json`], () => tfDrop("attempt-cap", ["valid-after-cap-replayed"]), "replayed-session-capped");
mustFail("D173: the lock's 429 without Retry-After", "cases", [`${tfDir("throttle")}expected.member.protocol.json`], () => tfExpected("throttle", "valid-throttled", (s) => { delete s.headersLike; }), "Retry-After");
mustFail("D173: the lock's Retry-After pinned loosely", "cases", [`${tfDir("throttle")}expected.member.protocol.json`], () => tfExpected("throttle", "valid-throttled", (s) => { s.headersLike["Retry-After"] = ".*"; }), "Retry-After");
mustFail("D173: a throttled confirm without Retry-After", "cases", [`${tfDir("setup")}expected.member.protocol.json`], () => tfExpected("setup", "confirm-c-throttled", (s) => { delete s.headersLike; }), "Retry-After");
mustFail("D173: the challenge document cacheable", "cases", [`${tfDir("challenge")}expected.member.protocol.json`], () => tfExpected("challenge", "challenge-document", (s) => { s.headers["Cache-Control"] = "private, max-age=60"; }), "no-store");
mustFail("D173: the challenge document pinned as Inertia", "cases", [`${tfDir("challenge")}expected.member.protocol.json`], () => tfExpected("challenge", "challenge-document", (s) => { delete s.document; }), "document: true");
mustFail("D173: no challenge document", "cases", [`${tfDir("challenge")}request.json`, `${tfDir("challenge")}expected.member.protocol.json`], () => tfDrop("challenge", ["challenge-document"]), "challenge-document");
mustFail("D173: the confirm only at offset 0", "cases", [`${tfDir("setup")}request.json`], () => {
  tfRequest("setup", "confirm-d", (s) => { s.factor.offset = 0; });
  tfRequest("setup", "challenge-replayed-step", (s) => { s.factor.offset = 0; });
}, "confirm-step-after");
mustFail("D173: no confirm one step back", "cases", [`${tfDir("enrollment-guard")}request.json`], () => tfRequest("enrollment-guard", "confirm-c", (s) => { s.factor.offset = 0; }), "confirm-step-before");
mustFail("D173: the guard shown lifted on the settings page only", "cases", [`${tfDir("enrollment-guard")}request.json`], () => tfRequest("enrollment-guard", "home-enrolled", (s) => { s.url = "/profile/two-factor"; }), "guard-lifted");
mustFail("D173: the guard stays after the confirm", "cases", [`${tfDir("enrollment-guard")}expected.member.protocol.json`], () => tfExpected("enrollment-guard", "home-enrolled", (s) => { delete s.schema; s.status = 302; s.location = "/profile/two-factor"; }), "a signed-in visit is answered 200");
mustFail("D173: another setup's codes do not count", "cases", [`${tfDir("enrollment-guard")}expected.member.protocol.json`], () => tfExpected("enrollment-guard", "confirm-b-capped", (s) => { delete s.ignore; s.status = 200; s.schema = "auth.schema.json#/$defs/twoFactorResponse"; s.body = { recoveryCodes: ["k7m2q-x9p4t"] }; s.ignore = ["/recoveryCodes"]; }), "confirm without a live pending setup answers 409");
mustFail("D173: the cap reached by own wrong codes only", "cases", [`${tfDir("enrollment-guard")}request.json`], () => tfRequest("enrollment-guard", "confirm-b-with-a-3", (s) => { s.factor = { type: "wrong" }; s.body.values.code = "000000"; }), "capped-by-other-setup");
mustFail("D173: a replayed challenge submit as an Inertia visit", "cases", [`${tfDir("attempt-cap")}request.json`], () => tfRequest("attempt-cap", "valid-after-cap-replayed", (s) => { s.headers = { "X-Inertia": "true" }; }), "plain-JSON submit");

// XIT-358: the 1.3 set, sign-in page head and twin cookies (D174).
const AEN = "fixtures/access/account-enumeration/";
const aenLoginVisit = () => JSON.parse(readFileSync(at(`${AEN}request.json`), "utf8")).steps.find((s) => s.method === "GET" && s.url === "/login").id;
mustFail("D174: a login page without X-Robots-Tag", "cases", [`${AEN}expected.member.protocol.json`], () => editJson(`${AEN}expected.member.protocol.json`, (p) => { const s = p.steps.find((x) => x.id === aenLoginVisit()); delete s.headersLike["X-Robots-Tag"]; if (Object.keys(s.headersLike).length === 0) delete s.headersLike; }), "pins headersLike {\"X-Robots-Tag\"");
mustFail("D174: a login page with a loose X-Robots-Tag", "cases", [`${AEN}expected.member.protocol.json`], () => editJson(`${AEN}expected.member.protocol.json`, (p) => { p.steps.find((x) => x.id === aenLoginVisit()).headersLike["X-Robots-Tag"] = ".*"; }), "(D125 item 5, D174)");
mustFail("D174: the challenge page without X-Robots-Tag", "cases", [`${tfDir("challenge")}expected.member.protocol.json`], () => tfExpected("challenge", "challenge-page", (s) => { delete s.headersLike; }), "(D125 item 5, D174)");
mustFail("D174: the challenge document without X-Robots-Tag", "cases", [`${tfDir("challenge")}expected.member.protocol.json`], () => tfExpected("challenge", "challenge-document", (s) => { delete s.headersLike; }), "step challenge-document: a sign-in page answered 200 pins");
mustFail("D174: no sign-in document load pinned", "cases", [`${AEN}expected.member.protocol.json`], () => editJson(`${AEN}expected.member.protocol.json`, (p) => { delete p.steps.find((x) => x.id === "login-document").document; }), "loads a sign-in page as a document");
const PEN = "fixtures/access/phone-enumeration/";
mustFail("D174: a phone code page without X-Robots-Tag", "cases", [`${PEN}expected.member.protocol.json`], () => editJson(`${PEN}expected.member.protocol.json`, (p) => { delete p.steps.find((x) => x.id === "code-login-known-inertia-visit").headersLike; }), "step code-login-known-inertia-visit: a sign-in page answered 200 pins");
mustFail("D174: a cleared cookie read as set", "vectors", ["fixtures/cookies/twin-names/case.json"], () => editJson("fixtures/cookies/twin-names/case.json", (c) => { c.vectors.find((v) => v.note === "Max-Age=0 clears").expected = ["laravel_session", "remember_web"]; }), "cookies/twin-names");

// XIT-360: the 1.3 set, an activity block that becomes unseen (D175).
const DAC = "fixtures/access/detail-activity/";
const dacExpected = (actor, id, edit) => editJson(`${DAC}expected.${actor}.protocol.json`, (p) => edit(p.steps.find((x) => x.id === id)));
const dacRequest = (id, edit) => editJson(`${DAC}request.json`, (r) => edit(r.steps.find((x) => x.id === id)));
mustFail("D175: the unseen block continues its own cursor", "cases", [`${DAC}expected.admin.protocol.json`], () => dacExpected("admin", "notes-unseen", (s) => { s.status = 200; s.schema = "detail.schema.json#/$defs/activityPage"; s.headers = { "Cache-Control": "no-store" }; s.body = { items: [], cursor: null }; }), "which admin may not see, answers a bare 404");
mustFail("D175: the unseen block's own cursor not captured", "cases", [`${DAC}expected.admin.protocol.json`], () => dacExpected("admin", "third-page", (s) => { delete s.capture; }), "404-unseen-issued");
mustFail("D175: the unknown block not paired", "cases", [`${DAC}request.json`], () => dacRequest("unknown-unseen", (s) => { delete s.sameAs; }), "404-twin");
mustFail("D175: a twin of another status", "cases", [`${DAC}request.json`], () => dacRequest("unknown-unseen", (s) => { s.sameAs = "notes-more"; }), "sameAs in a detail case names an earlier call");
mustFail("D175: sameAs on a known block", "cases", [`${DAC}request.json`], () => dacRequest("notes-more", (s) => { s.sameAs = "more"; }), "sameAs in a detail case is only on an activity call to an unknown block");
mustFail("D175: the unseen block answers 403", "cases", [`${DAC}expected.manager.protocol.json`], () => dacExpected("manager", "notes-unseen", (s) => { s.status = 403; }), "which manager may not see, answers a bare 404");
mustFail("D175: the unseen block's 404 with a header", "cases", [`${DAC}expected.manager.protocol.json`], () => dacExpected("manager", "notes-unseen", (s) => { s.headers = { "X-Block": "notes" }; }), "which manager may not see, answers a bare 404");
mustFail("D175: a twin of another record", "cases", [`${DAC}request.json`], () => dacRequest("unknown-unseen", (s) => { s.url = "/_xk/detail/admin.items.show/2/activity/nope?cursor={{thirdNotes}}"; }), "sameAs in a detail case names an earlier call");
mustFail("D175: a twin with another query", "cases", [`${DAC}request.json`], () => dacRequest("unknown-unseen", (s) => { s.url = "/_xk/detail/admin.items.show/1/activity/nope"; }), "sameAs in a detail case names an earlier call");
mustFail("D175: the positive control dropped", "cases", [`${DAC}request.json`], () => editJson(`${DAC}request.json`, (r) => { r.steps = r.steps.filter((x) => x.id !== "history-reach"); }), "reach-after-change");
mustFail("D175: a page load after the access change", "cases", [`${DAC}request.json`], () => dacRequest("unknown-unseen", (s) => { delete s.sameAs; s.url = "/items/1"; delete s.headers; }), "models only the re-checked calls");

// XIT-362: the 1.3 set, media refusals pin no-store (D176).
const MAC = "fixtures/access/media-access/";
const macExpected = (actor, id, edit) => editJson(`${MAC}expected.${actor}.protocol.json`, (p) => edit(p.steps.find((x) => x.id === id)));
mustFail("D176: a media refusal without no-store", "cases", [`${MAC}expected.manager.protocol.json`], () => macExpected("manager", "media-unknown", (s) => { delete s.headers; }), "exactly Cache-Control: no-store");
mustFail("D176: a media refusal with another Cache-Control", "cases", [`${MAC}expected.manager.protocol.json`], () => macExpected("manager", "media-other-team", (s) => { s.headers = { "Cache-Control": "private, no-store" }; }), "exactly Cache-Control: no-store");
mustFail("D176: a media refusal with one more header", "cases", [`${MAC}expected.readonly.protocol.json`], () => macExpected("readonly", "head-png", (s) => { s.headers["X-Media"] = "refused"; }), "exactly Cache-Control: no-store");
mustFail("D176: a cookieless refusal without no-store", "cases", [`${MAC}expected.admin.protocol.json`], () => macExpected("admin", "anonymous-png", (s) => { delete s.headers; }), "exactly Cache-Control: no-store without a session");
mustFail("D176: the cookieless Range dropped", "cases", MA_ALL, maDrop("range-anonymous"), "range-404-anonymous");
mustFail("D176: the cookieless Range without no-store", "cases", [`${MAC}expected.manager.protocol.json`], () => macExpected("manager", "range-anonymous", (s) => { delete s.headers; }), "exactly Cache-Control: no-store without a session");
mustFail("D176: the cookieless Range served", "cases", [`${MAC}expected.admin.protocol.json`], () => macExpected("admin", "range-anonymous", (s) => { s.status = 200; delete s.headers; }), "exactly Cache-Control: no-store without a session");
mustFail("D176: a refused Range without no-store", "cases", [`${MAC}expected.readonly.protocol.json`], () => macExpected("readonly", "range-unknown", (s) => { delete s.headers; }), "exactly Cache-Control: no-store (unknown");
mustFail("D176: a cookieless HEAD for the cookieless GET", "cases", [`${MAC}request.json`], () => editJson(`${MAC}request.json`, (r) => { r.steps.find((x) => x.id === "anonymous-png").method = "HEAD"; }), "\"404-anonymous\"");

// XIT-364: the 1.3 set, the two-factor challenge page's title and robots on redirects (D177).
mustFail("D177: the challenge page without pageTitle", "cases", [`${tfDir("challenge")}expected.member.protocol.json`], () => tfExpected("challenge", "challenge-page", (s) => { delete s.pageTitle; }), "pins pageTitle \"Two-factor authentication\"");
mustFail("D177: the challenge page titled after the account", "cases", [`${tfDir("challenge")}expected.member.protocol.json`], () => tfExpected("challenge", "challenge-page", (s) => { s.pageTitle = "Member User"; }), "(D125 item 5, D177)");
mustFail("D177: the throttled challenge page without pageTitle", "cases", [`${tfDir("throttle")}expected.member.protocol.json`], () => tfExpected("throttle", "challenge-page-throttled", (s) => { delete s.pageTitle; }), "step challenge-page-throttled: a visit of the two-factor challenge page pins pageTitle");
mustFail("D177: pageTitle on a document load", "schema", [`${tfDir("challenge")}expected.member.protocol.json`], () => tfExpected("challenge", "challenge-document", (s) => { s.pageTitle = "Two-factor authentication"; }), "expected.member.protocol.json");
mustFail("D177: pageTitle on a redirect", "schema", [`${tfDir("expiry")}expected.member.protocol.json`], () => tfExpected("expiry", "challenge-page-late", (s) => { s.pageTitle = "Two-factor authentication"; }), "expected.member.protocol.json");
mustFail("D177: a redirect from the challenge page without X-Robots-Tag", "cases", [`${tfDir("expiry")}expected.member.protocol.json`], () => tfExpected("expiry", "challenge-page-late", (s) => { delete s.headersLike; }), "step challenge-page-late: a redirect from a sign-in page pins headersLike");
mustFail("D177: a loose X-Robots-Tag on a redirect", "cases", [`${tfDir("attempt-cap")}expected.member.protocol.json`], () => tfExpected("attempt-cap", "challenge-page-after-cap", (s) => { s.headersLike["X-Robots-Tag"] = "noindex"; }), "(D125 item 5, D177)");
mustFail("D177: a pageTitle no cleaned title can equal", "cases", [`${tfDir("challenge")}expected.member.protocol.json`], () => tfExpected("challenge", "challenge-page", (s) => { s.pageTitle = "Two-factor  authentication"; }), "pageTitle is a title cleaned as D125 item 2 says");
mustFail("D177: the challenge visit dropped", "cases", [`${tfDir("challenge")}request.json`, `${tfDir("challenge")}expected.member.protocol.json`, `${tfDir("challenge")}case.json`], () => { tfDrop("challenge", ["challenge-page"]); editJson(`${tfDir("challenge")}case.json`, (c) => { for (const l of c.leaks ?? []) l.steps = l.steps.filter((x) => x !== "challenge-page"); }); }, "pins its pageTitle (D177)");
mustFail("D177: the redirect dropped", "cases", [`${tfDir("attempt-cap")}request.json`, `${tfDir("attempt-cap")}expected.member.protocol.json`, `${tfDir("attempt-cap")}case.json`], () => { tfDrop("attempt-cap", ["challenge-page-after-cap"]); editJson(`${tfDir("attempt-cap")}case.json`, (c) => { for (const l of c.leaks ?? []) l.steps = l.steps.filter((x) => x !== "challenge-page-after-cap"); }); }, "pins X-Robots-Tag on a redirect from a sign-in page (D177)");
mustFail("D177: the redirect's full page load sent as an Inertia visit", "cases", [`${tfDir("expiry")}request.json`], () => tfRequest("expiry", "challenge-document-late", (s) => { s.headers = { "X-Inertia": "true" }; }), "loaded as a full page");

// XIT-366: the 1.3 set, the login submit limit (D178).
const LT = "fixtures/access/login-throttle/";
const ltExpected = (id, edit) => editJson(`${LT}expected.member.protocol.json`, (p) => edit(p.steps.find((x) => x.id === id)));
const ltRequest = (id, edit) => editJson(`${LT}request.json`, (r) => edit(r.steps.find((x) => x.id === id)));
const ltDrop = (ids) => {
  for (const file of ["request.json", "expected.member.protocol.json"]) editJson(`${LT}${file}`, (doc) => { doc.steps = doc.steps.filter((x) => !ids.includes(x.id)); });
  editJson(`${LT}case.json`, (c) => { for (const l of c.leaks) l.steps = l.steps.filter((x) => !ids.includes(x)); });
};
const LT_ALL = [`${LT}request.json`, `${LT}expected.member.protocol.json`, `${LT}case.json`, `${LT}input.json`];
mustFail("D178: the correct password accepted while locked", "cases", LT_ALL, () => ltExpected("correct-refused", (s) => { delete s.headersLike; s.status = 200; s.schema = "auth.schema.json#/$defs/response"; s.body = { redirect: "/dashboard" }; }), "a correct password included (D26, D178)");
mustFail("D178: a 429 without Retry-After", "cases", LT_ALL, () => ltExpected("correct-refused", (s) => { delete s.headersLike; }), "429 {message} pinning headersLike");
mustFail("D178: an exact wait where the limiters differ", "cases", LT_ALL, () => ltExpected("correct-refused", (s) => { delete s.headersLike; s.headers = { "Retry-After": "55" }; }), "429 {message} pinning headersLike");
mustFail("D178: a refusal where a bucket would have refilled", "cases", LT_ALL, () => { ltRequest("correct-refused", (s) => { s.at = 30; }); ltRequest("inertia-refused", (s) => { s.at = 30; }); }, "depends on how the limiter refills");
mustFail("D178: an Inertia refusal without the Retry-After pin", "cases", LT_ALL, () => ltExpected("inertia-refused", (s) => { delete s.headers; }), "pinning \"Retry-After\": null");
mustFail("D178: an Inertia refusal redirected elsewhere", "cases", LT_ALL, () => ltExpected("inertia-refused", (s) => { s.location = "/dashboard"; }), "a correct password included (D26, D178)");
mustFail("D178: an Inertia refusal not followed by the login visit", "cases", LT_ALL, () => ltDrop(["login-page-throttled"]), "shows the message under email");
mustFail("D178: the refusal in the session that failed", "cases", LT_ALL, () => ltRequest("correct-refused", (s) => { delete s.restart; }), "\"locked-correct\"");
mustFail("D178: no failure in other letter case", "cases", LT_ALL, () => ltRequest("wrong-again-3", (s) => { s.body.values.email = "member@example.com"; }), "\"other-case\"");
mustFail("D178: the correct password in other letter case", "cases", LT_ALL, () => ltRequest("login-clears", (s) => { s.body.values.email = "Member@Example.com"; }), "left open by D178");
mustFail("D178: refusals that could not delay the sign-in", "cases", LT_ALL, () => { ltRequest("correct-refused", (s) => { s.at = 10; }); ltRequest("inertia-refused", (s) => { s.at = 10; }); }, "\"refused-not-counted\"");
mustFail("D178: the clearing sign-in dropped from the outcomes", "cases", LT_ALL, () => ltDrop(["wrong-1", "wrong-2", "wrong-3", "wrong-4", "login-clears", "home-after-login"]), "\"cleared\"");
mustFail("D178: a limit beside sameAs pairs", "cases", LT_ALL, () => ltRequest("wrong-2", (s) => { s.sameAs = "wrong-1"; }), "declared only in an email case without sameAs");
mustFail("D178: an Inertia refusal with Retry-After", "cases", LT_ALL, () => ltExpected("inertia-refused", (s) => { s.headers = { "Retry-After": "60" }; }), "pinning \"Retry-After\": null");
mustFail("D178: the visit after an Inertia refusal without the message", "cases", LT_ALL, () => ltExpected("login-page-throttled", (s) => { delete s.has; }), "shows the message under email");
mustFail("D178: a refused attempt counted", "cases", LT_ALL, () => ltExpected("login-after-window", (s) => { s.status = 429; delete s.body; delete s.schema; delete s.setCookies; s.headersLike = { "Retry-After": "^[1-9][0-9]*$" }; }), "step login-after-window");
mustFail("D178: a count the sign-in did not clear", "cases", LT_ALL, () => ltExpected("wrong-again-2", (s) => { s.status = 429; delete s.body; delete s.schema; s.headersLike = { "Retry-After": "^[1-9][0-9]*$" }; }), "step wrong-again-2");
mustFail("D178: a step on the window's end", "cases", LT_ALL, () => ltRequest("login-after-window", (s) => { s.at = 70; }), "left open");
mustFail("D178: no limit declared", "cases", LT_ALL, () => editJson(`${LT}input.json`, (i) => { delete i.auth.loginThrottle; }), "declares auth.loginThrottle");
mustFail("D178: the JSON refusal dropped", "cases", LT_ALL, () => ltDrop(["correct-refused"]), "\"locked-correct\"");
mustFail("D178: the Inertia refusal dropped", "cases", LT_ALL, () => ltDrop(["inertia-refused", "login-page-throttled"]), "\"locked-inertia\"");
mustFail("D178: the sign-in after the window dropped", "cases", LT_ALL, () => ltDrop(["login-after-window", "home-after-window"]), "\"decayed\"");
mustFail("D178: the clearing sign-in dropped", "cases", LT_ALL, () => editJson(`${LT}request.json`, (r) => { r.steps.find((x) => x.id === "login-clears").body.values.password = "Wrong-Pass-0000"; }), "step login-clears");

// XIT-368: the 1.3 set, every refusal cause on every child call (D179).
const CH_ACTORS = ["admin", "manager", "creator", "editor"];
const CH_ALL = [`${CH}request.json`, ...CH_ACTORS.map((a) => `${CH}expected.${a}.protocol.json`)];
const chStep179 = (actor, id, change) => editJson(`${CH}expected.${actor}.protocol.json`, (protocol) => change(protocol.steps.find((s) => s.id === id)));
const chDrop179 = (ids) => dropSteps("child-handle", CH_ACTORS, ids)();
const LIVE_RESOLVE = { body: { fields: [], values: {} }, ignore: ["/fields", "/values"], schema: "form.schema.json#/$defs/resolveResponse", status: 200 };
mustFail("D179: a child call served with a peer's handle", "cases", CH_ALL, () => chStep179("admin", "child-resolve-peer", (s) => Object.assign(s, LIVE_RESOLVE)), "step child-resolve-peer: answers a bare 404 with no-store (a peer handle on resolve");
mustFail("D179: a child call served with an earlier session's handle", "cases", CH_ALL, () => chStep179("manager", "child-resolve-new-session", (s) => Object.assign(s, LIVE_RESOLVE)), "(a session handle on resolve");
mustFail("D179: a child call served after the parent field was taken away", "cases", CH_ALL, () => chStep179("admin", "child-resolve-demoted", (s) => Object.assign(s, LIVE_RESOLVE)), "(a revoked-form handle on resolve");
mustFail("D179: a child call served after the parent left the scope", "cases", CH_ALL, () => chStep179("manager", "child-resolve-moved", (s) => Object.assign(s, LIVE_RESOLVE)), "(a revoked-scope handle on resolve");
mustFail("D179: a revoked child call without no-store", "cases", CH_ALL, () => chStep179("admin", "child-upload-moved", (s) => { delete s.headers; }), "step child-upload-moved: answers a bare 404 with no-store");
mustFail("D179: a peer refusal with a body", "cases", CH_ALL, () => chStep179("manager", "child-options-peer", (s) => { s.body = { message: "Not found." }; }), "step child-options-peer: answers a bare 404");
mustFail("D179: a child call without X-Xitekit answered", "cases", CH_ALL, () => chStep179("editor", "child-generate-no-xitekit", (s) => { s.status = 403; }), "step child-generate-no-xitekit: answers 400 first (D24)");
mustFail("D179: a child call without the child's ability answered 404", "cases", CH_ALL, () => chStep179("editor", "child-validate-forged", (s) => { s.status = 404; s.headers = { "Cache-Control": "no-store" }; }), "step child-validate-forged: answers a bare 403");
mustFail("D179: an edit handle answering an unknown key apart", "cases", CH_ALL, () => chStep179("manager", "child-edit-unknown-key", (s) => { s.status = 422; }), "step child-edit-unknown-key: answers a bare 404 with no-store (an edit handle with the key of no child row");
for (const [cause, suffix] of [["peer", "peer"], ["session", "new-session"], ["revoked-form", "demoted"], ["revoked-scope", "moved"]]) {
  mustFail(`D179: the case without the ${cause} handle on generate`, "cases", CH_ALL, () => chDrop179([`child-generate-${suffix}`]), `"404-op:generate:${cause}"`);
}
mustFail("D179: a live child call refused after a change that keeps the access", "cases", CH_ALL, () => chStep179("manager", "child-validate-kept", (s) => { for (const k of ["body", "ignore", "schema"]) delete s[k]; s.status = 404; }), "step child-validate-kept: answers 200");
mustFail("D179: the case without a live call after a change", "cases", CH_ALL, () => chDrop179(["child-validate-kept"]), "\"op-after-change:validate\"");
mustFail("D179: the case without the 400 on options", "cases", CH_ALL, () => chDrop179(["child-options-no-xitekit"]), "\"400-op:options\"");
mustFail("D179: the case without the 403 on upload", "cases", CH_ALL, () => chDrop179(["child-upload", "child-upload-forged", "child-upload-peer", "child-upload-new-session"]), "for editor; missing [\"403-op:upload\"]");
mustFail("D179: the case without an unknown key", "cases", CH_ALL, () => chDrop179(["child-edit-unknown-key"]), "\"404-edit-unknown-key\"");
mustFail("D179: an edit handle loading a key with no row", "cases", CH_ALL, () => chStep179("admin", "child-edit-unknown-key", (s) => Object.assign(s, { bodyFile: "expected.admin.edit.schema.json", schema: "form.schema.json", status: 200 })), "step child-edit-unknown-key: answers a bare 404 with no-store (an edit handle with the key of no child row");

// XIT-370: the 1.3 set, a created secret after a replayed create and in a new login session (D180).
mustFail("D180: a replayed create answering the first row", "cases", csFiles, () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  csStep(protocol, "save-replayed").body.model.key = 4;
  protocol.effects.db.api_keys = protocol.effects.db.api_keys.filter((r) => r.id !== 6);
}), "step save-replayed: the create answers exactly");
mustFail("D180: a replayed create refused", "cases", csFiles, () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  Object.assign(csStep(protocol, "save-replayed"), { body: { errors: { name: ["x"] } }, ignore: ["/errors"], schema: "validation-error.schema.json", status: 422 });
  delete csStep(protocol, "save-replayed").capture;
  delete csStep(protocol, "save-replayed").headers;
}), "step save-replayed: a valid create answers 200 saveResponse");
mustFail("D180: the load in a new login session answers the secret", "cases", csFiles, () => editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
  csStep(protocol, "open-new-session").has = ["/secret/value"];
}), "step open-new-session: only a create save answers secret");
mustFail("D180: a replay of another body", "cases", csFiles, () => editJson(`${CS}request.json`, (request) => {
  request.steps.find((s) => s.id === "save-replayed").body.values.name = "Deploy key ";
}), "\"created-replayed\"");
mustFail("D180: the load in a new login session before the last create", "cases", csFiles, () => {
  for (const file of csFiles) editJson(file, (doc) => {
    const moved = doc.steps.find((s) => s.id === "open-new-session");
    doc.steps = doc.steps.filter((s) => s !== moved);
    doc.steps.splice(doc.steps.findIndex((s) => s.id === "save-replayed"), 0, moved);
  });
}, "has a load-new-session step");
mustFail("D180: two creates under one capture name", "cases", csFiles, () => {
  editJson(`${CS}expected.admin.protocol.json`, (protocol) => {
    csStep(protocol, "save-replayed").capture = { firstKey: "/secret/value" };
  });
  editJson(`${CS}request.json`, (request) => {
    delete request.vars.replayedKey;
  });
}, "captures its secret under its own name, not firstKey again");
mustFail("D180: the case without a replayed create", "cases", csFiles, () => {
  for (const file of csFiles) editJson(file, (doc) => {
    doc.steps = doc.steps.filter((s) => s.id !== "save-replayed");
    if (doc.effects) doc.effects.db.api_keys = doc.effects.db.api_keys.filter((r) => r.id !== 6);
    if (doc.vars) delete doc.vars.replayedKey;
  });
}, "\"created-replayed\"");
mustFail("D180: the case without a load in a new login session", "cases", csFiles, () => editJson(`${CS}request.json`, (request) => {
  delete request.steps.find((s) => s.id === "open-new-session").restart;
}), "\"load-new-session\"");

// XIT-372: the 1.3 set, money and phone columns in a detail fields block (D181).
const dbItem = (file, block, name, change) => editJson(`${DB}${file}`, (page) => change(page.blocks.find((b) => b.id === block).items.find((i) => i.name === name)));
mustFail("D181: a money item without its display text", "cases", [`${DB}expected.admin.schema.json`], () => dbItem("expected.admin.schema.json", "costs", "cost", (item) => { delete item.value.formatted; }), "the money item cost carries formatted");
mustFail("D181: a money item as a plain value", "cases", [`${DB}expected.manager.schema.json`], () => dbItem("expected.manager.schema.json", "costs", "cost", (item) => { item.value = { v: "12.50" }; }), "step page: the detail blocks for manager are");
mustFail("D181: a money item in another currency", "cases", [`${DB}expected.admin.five.schema.json`], () => dbItem("expected.admin.five.schema.json", "costs", "cost", (item) => { item.value.v.currency = "USD"; }), "step page-five: the detail blocks for admin are");
mustFail("D181: a phone item as a plain value", "cases", [`${DB}expected.admin.schema.json`], () => dbItem("expected.admin.schema.json", "facts", "contact", (item) => { item.value = { v: "+380501234567" }; }), "step page: the detail blocks for admin are");
mustFail("D181: a phone item unmasked for an actor without unmask", "cases", [`${DB}expected.readonly.schema.json`], () => dbItem("expected.readonly.schema.json", "facts", "contact", (item) => { item.value = { format: "phone", formatted: "+380 50 123 4567", v: { country: "UA", number: "+380501234567" } }; }), "step page: the detail blocks for readonly are");
mustFail("D181: a masked phone item keeping its format", "cases", [`${DB}expected.manager.schema.json`], () => dbItem("expected.manager.schema.json", "facts", "contact", (item) => { item.value.format = "phone"; }), "step page: the detail blocks for manager are");
mustFail("D181: a money column whose currency is a table column", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { input.table.columns.find((c) => c.name === "cost").currency = "status"; }), "a money column (its currency a database column");
mustFail("D181: a component prop on a money column", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { input.detail.blocks.find((b) => b.id === "card").props.cost = "cost"; }), "block card: cost is a text column of table without format or source");
mustFail("D181: an empty phone item with its format", "cases", [`${DB}expected.admin.five.schema.json`], () => dbItem("expected.admin.five.schema.json", "facts", "contact", (item) => { item.value = { format: "phone", v: null }; }), "step page-five: the detail blocks for admin are");
mustFail("D181: a stored amount off its currency's scale", "cases", [`${DB}seed.sql`], () => writeFileSync(at(`${DB}seed.sql`), readFileSync(at(`${DB}seed.sql`), "utf8").replace("'12.50', 'USD'", "'12.5', 'USD'")), "is a stored decimal string at its currency's scale");
mustFail("D181: a phone column with a currency", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { input.table.columns.find((c) => c.name === "contact").currency = "cost_currency"; }), "or a phone, date, datetime, number, percent, time");
mustFail("D181: the case without a phone column", "cases", [`${DB}input.json`, ...["admin", "admin.five", "admin.outside", "manager", "manager.five", "readonly", "readonly.five"].map((f) => `${DB}expected.${f}.schema.json`)], () => {
  editJson(`${DB}input.json`, (input) => { const facts = input.detail.blocks.find((b) => b.id === "facts"); facts.fields = facts.fields.filter((f) => f !== "contact"); });
  for (const f of ["admin", "admin.five", "admin.outside", "manager", "manager.five", "readonly", "readonly.five"]) editJson(`${DB}expected.${f}.schema.json`, (page) => { const facts = page.blocks.find((b) => b.id === "facts"); facts.items = facts.items.filter((i) => i.name !== "contact"); });
}, "\"fields-phone\"");
mustFail("D181: the case without a money column", "cases", [`${DB}input.json`, ...["admin", "admin.five", "admin.outside", "manager", "manager.five"].map((f) => `${DB}expected.${f}.schema.json`)], () => {
  editJson(`${DB}input.json`, (input) => { const costs = input.detail.blocks.find((b) => b.id === "costs"); costs.fields = costs.fields.filter((f) => f !== "cost"); });
  for (const f of ["admin", "admin.five", "admin.outside", "manager", "manager.five"]) editJson(`${DB}expected.${f}.schema.json`, (page) => { const costs = page.blocks.find((b) => b.id === "costs"); costs.items = costs.items.filter((i) => i.name !== "cost"); });
}, "\"fields-money\"");

// XIT-374: the 1.3 set, date, datetime and number columns in a detail fields block (D182).
const DB_PAGES = ["admin", "admin.five", "admin.outside", "manager", "manager.five", "readonly", "readonly.five"];
const dbSeed = (from, to) => writeFileSync(at(`${DB}seed.sql`), readFileSync(at(`${DB}seed.sql`), "utf8").replace(from, to));
const dbDropTimeline = (name) => {
  editJson(`${DB}input.json`, (input) => { const timeline = input.detail.blocks.find((b) => b.id === "timeline"); timeline.fields = timeline.fields.filter((f) => f !== name); });
  for (const f of DB_PAGES) editJson(`${DB}expected.${f}.schema.json`, (page) => { const timeline = page.blocks.find((b) => b.id === "timeline"); timeline.items = timeline.items.filter((i) => i.name !== name); });
};
const DB_TOUCHED = [`${DB}input.json`, ...DB_PAGES.map((f) => `${DB}expected.${f}.schema.json`)];
mustFail("D182: a date item as a plain value", "cases", [`${DB}expected.admin.schema.json`], () => dbItem("expected.admin.schema.json", "timeline", "due", (item) => { item.value = { v: "2026-12-15" }; }), "step page: the detail blocks for admin are");
mustFail("D182: a datetime item off the instant form", "cases", [`${DB}expected.manager.schema.json`], () => dbItem("expected.manager.schema.json", "timeline", "updated", (item) => { item.value.v = "2026-12-01 09:00:00"; }), "step page: the detail blocks for manager are");
mustFail("D182: an integer number item as a string", "cases", [`${DB}expected.manager.five.schema.json`], () => dbItem("expected.manager.five.schema.json", "timeline", "weight", (item) => { item.value.v = "12"; }), "step page-five: the detail blocks for manager are");
mustFail("D182: a decimal number item as a JSON fraction", "cases", [`${DB}expected.readonly.schema.json`], () => dbItem("expected.readonly.schema.json", "timeline", "weight", (item) => { item.value.v = 0.75; }), "step page: the detail blocks for readonly are");
mustFail("D182: an empty date item with its format", "cases", [`${DB}expected.admin.five.schema.json`], () => dbItem("expected.admin.five.schema.json", "timeline", "due", (item) => { item.value = { format: "date", v: null }; }), "step page-five: the detail blocks for admin are");
mustFail("D182: a date item from another record", "cases", [`${DB}expected.admin.outside.schema.json`], () => dbItem("expected.admin.outside.schema.json", "timeline", "due", (item) => { item.value.v = "2026-12-15"; }), "step page-outside: the detail blocks for admin are");
mustFail("D182: a display text on a number item that is no string", "cases", [`${DB}expected.admin.schema.json`], () => dbItem("expected.admin.schema.json", "timeline", "weight", (item) => { item.value.formatted = 0.75; }), "carries formatted only as a display string");
mustFail("D182: a masked date item keeping its format", "cases", [`${DB}expected.readonly.schema.json`], () => dbItem("expected.readonly.schema.json", "timeline", "due", (item) => { item.value.format = "date"; }), "step page: the detail blocks for readonly are");
mustFail("D182: a date item unmasked for an actor without unmask", "cases", [`${DB}expected.readonly.schema.json`], () => dbItem("expected.readonly.schema.json", "timeline", "due", (item) => { item.value = { format: "date", v: "2026-12-15" }; }), "step page: the detail blocks for readonly are");
mustFail("D182: a stored whole number past the safe range", "cases", [`${DB}seed.sql`], () => dbSeed("NULL, '12', ", "NULL, '9007199254740993', "), "is a stored number");
mustPass("D182: a display text on a date item", "cases", [`${DB}expected.admin.schema.json`], () => dbItem("expected.admin.schema.json", "timeline", "due", (item) => { item.value.formatted = "Dec 15, 2026"; }));
mustPass("D182: a display text on a datetime item", "cases", [`${DB}expected.manager.schema.json`], () => dbItem("expected.manager.schema.json", "timeline", "updated", (item) => { item.value.formatted = "Dec 1, 2026, 9:00 AM"; }));
mustFail("D182: a stored date that is no calendar day", "cases", [`${DB}seed.sql`], () => dbSeed("'2026-12-15'", "'2026-02-30'"), "is a stored date");
mustFail("D182: a stored datetime off the instant form", "cases", [`${DB}seed.sql`], () => dbSeed("NULL, '2026-11-20T08:30:00Z'", "NULL, '2026-11-20 08:30:00'"), "is a stored datetime");
mustFail("D182: a stored number off the canonical form", "cases", [`${DB}seed.sql`], () => dbSeed("'0.75'", "'0.750'"), "is a stored number");
mustFail("D182: a date column with a currency", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { input.table.columns.find((c) => c.name === "due").currency = "cost_currency"; }), "or a phone, date, datetime, number, percent, time");
mustFail("D182: a component prop on a date column", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { input.detail.blocks.find((b) => b.id === "card").props.due = "due"; }), "block card: due is a text column of table without format or source");
mustFail("D182: the case without a date column", "cases", DB_TOUCHED, () => dbDropTimeline("due"), "\"fields-date\"");
mustFail("D182: the case without a datetime column", "cases", DB_TOUCHED, () => dbDropTimeline("updated"), "\"fields-datetime\"");
mustFail("D182: the case without a number column", "cases", DB_TOUCHED, () => dbDropTimeline("weight"), "\"fields-number-integer\"");
mustFail("D182: the case without a whole number", "cases", [`${DB}seed.sql`, ...DB_PAGES.filter((f) => f.endsWith("five")).map((f) => `${DB}expected.${f}.schema.json`)], () => {
  dbSeed("NULL, '12', ", "NULL, '12.5', ");
  for (const f of DB_PAGES.filter((p) => p.endsWith("five"))) dbItem(`expected.${f}.schema.json`, "timeline", "weight", (item) => { item.value.v = "12.5"; });
}, "\"fields-number-integer\"");
mustFail("D182: the case without a fraction", "cases", [`${DB}seed.sql`, ...DB_PAGES.filter((f) => !f.endsWith("five")).map((f) => `${DB}expected.${f}.schema.json`)], () => {
  dbSeed("'0.75'", "'1'");
  dbSeed("'3.5'", "'3'");
  for (const f of DB_PAGES.filter((p) => !p.endsWith("five"))) dbItem(`expected.${f}.schema.json`, "timeline", "weight", (item) => { item.value.v = f === "admin.outside" ? 3 : 1; });
}, "\"fields-number-decimal\"");
mustFail("D182: the case without a masked date", "cases", [`${DB}input.json`, `${DB}expected.readonly.schema.json`], () => {
  editJson(`${DB}input.json`, (input) => { delete input.table.columns.find((c) => c.name === "due").sensitive; });
  dbItem("expected.readonly.schema.json", "timeline", "due", (item) => { item.value = { format: "date", v: "2026-12-15" }; });
}, "\"fields-masked-date\"");

// XIT-376: the 1.3 set, the detail header status and meta (D183).
const dbPage = (file, change) => editJson(`${DB}${file}`, change);
mustFail("D183: a status for an actor without its see", "cases", [`${DB}expected.readonly.schema.json`], () => dbPage("expected.readonly.schema.json", (page) => { page.status = { color: "warning", text: "draft" }; }), "the header status for readonly is absent");
mustFail("D183: a status without its color", "cases", [`${DB}expected.admin.schema.json`], () => dbPage("expected.admin.schema.json", (page) => { delete page.status.color; }), "the header status for admin is");
mustFail("D183: a status from another record", "cases", [`${DB}expected.admin.five.schema.json`], () => dbPage("expected.admin.five.schema.json", (page) => { page.status = { color: "warning", text: "draft" }; }), "the header status for admin is");
mustFail("D183: a status left out for an actor with its see", "cases", [`${DB}expected.admin.outside.schema.json`], () => dbPage("expected.admin.outside.schema.json", (page) => { delete page.status; }), "the header status for admin is");
mustFail("D183: a status over a hidden column", "cases", [`${DB}input.json`, `${DB}expected.manager.schema.json`, `${DB}expected.manager.five.schema.json`, `${DB}expected.readonly.schema.json`, `${DB}expected.readonly.five.schema.json`], () => {
  editJson(`${DB}input.json`, (input) => { input.detail.status.see = "items.view"; input.table.columns.find((c) => c.name === "status").see = "items.internal.view"; });
  for (const f of ["manager", "manager.five", "readonly", "readonly.five"]) dbPage(`expected.${f}.schema.json`, (page) => { page.blocks.find((b) => b.id === "facts").items = page.blocks.find((b) => b.id === "facts").items.filter((i) => i.name !== "status"); page.status = { color: "warning", text: "draft" }; });
}, "the header status for");
mustFail("D183: a meta item over a hidden column", "cases", [`${DB}expected.manager.schema.json`], () => dbPage("expected.manager.schema.json", (page) => { page.meta.unshift({ label: "Opened", name: "opened", value: { format: "datetime", v: "2026-12-01T09:00:00Z" } }); }), "the header meta for manager is");
mustFail("D183: an empty meta list kept", "cases", [`${DB}expected.readonly.schema.json`], () => dbPage("expected.readonly.schema.json", (page) => { page.meta = []; }), "the header meta for readonly is absent");
mustFail("D183: a meta money item without its display text", "cases", [`${DB}expected.admin.schema.json`], () => dbPage("expected.admin.schema.json", (page) => { delete page.meta.find((i) => i.name === "price").value.formatted; }), "the money item price carries formatted");
mustFail("D183: a meta item from another record", "cases", [`${DB}expected.manager.five.schema.json`], () => dbPage("expected.manager.five.schema.json", (page) => { page.meta[0].value.v = { amount: "12.50", currency: "USD" }; }), "the header meta for manager is");
mustFail("D183: a meta name shared with a fields block", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { input.detail.meta.push("status"); }), "detail.meta names differ from every fields block's");
mustFail("D183: a status over a formatted column", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { input.detail.status.column = "due"; }), "detail.status: due is a text column of table without format or source");
mustFail("D183: a meta column of a format fields blocks refuse", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { input.table.columns.find((c) => c.name === "opened").format = "plain"; }), "block meta: opened is a text column of table");
mustFail("D183: the case without a status", "cases", [`${DB}input.json`, ...["admin", "admin.five", "admin.outside"].map((f) => `${DB}expected.${f}.schema.json`)], () => {
  editJson(`${DB}input.json`, (input) => { delete input.detail.status; });
  for (const f of ["admin", "admin.five", "admin.outside"]) dbPage(`expected.${f}.schema.json`, (page) => { delete page.status; });
}, "\"status\"");
mustFail("D183: the case without meta", "cases", [`${DB}input.json`, ...["admin", "admin.five", "admin.outside", "manager", "manager.five"].map((f) => `${DB}expected.${f}.schema.json`)], () => {
  editJson(`${DB}input.json`, (input) => { delete input.detail.meta; });
  for (const f of ["admin", "admin.five", "admin.outside", "manager", "manager.five"]) dbPage(`expected.${f}.schema.json`, (page) => { delete page.meta; });
}, "\"meta-hidden-item\"");
mustFail("D183: a null status for an actor without its see", "cases", [`${DB}expected.readonly.schema.json`], () => dbPage("expected.readonly.schema.json", (page) => { page.status = null; }), "the header status for readonly is absent");
mustFail("D183: a status with another record's text", "cases", [`${DB}expected.admin.schema.json`], () => dbPage("expected.admin.schema.json", (page) => { page.status.text = "archived"; }), "the header status for admin is");
mustFail("D183: a status over a column with a source", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { input.table.columns.find((c) => c.name === "status").source = "name"; }), "detail.status: status is a text column of table without format or source");
mustFail("D183: a header without blocks", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { delete input.detail.blocks; }), "detail.status and detail.meta come only with detail.blocks");
mustFail("D183: an undeclared status", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { delete input.detail.status; }), "the header status for admin is absent");
mustFail("D183: an undeclared meta", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { delete input.detail.meta; }), "the header meta for admin is absent");
mustFail("D183: the case without an actor lacking the status's see", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { delete input.detail.status.see; }), "\"status-absent-see\"");
mustFail("D183: the case without an absent meta", "cases", DB_TOUCHED, () => {
  editJson(`${DB}input.json`, (input) => { input.detail.meta.push("weight"); const timeline = input.detail.blocks.find((b) => b.id === "timeline"); timeline.fields = timeline.fields.filter((f) => f !== "weight"); });
  for (const f of ["readonly", "readonly.five"]) dbPage(`expected.${f}.schema.json`, (page) => { const timeline = page.blocks.find((b) => b.id === "timeline"); page.meta = timeline.items.filter((i) => i.name === "weight"); timeline.items = timeline.items.filter((i) => i.name !== "weight"); });
  for (const f of ["admin", "admin.five", "admin.outside", "manager", "manager.five"]) dbPage(`expected.${f}.schema.json`, (page) => { const timeline = page.blocks.find((b) => b.id === "timeline"); page.meta.push(...timeline.items.filter((i) => i.name === "weight")); timeline.items = timeline.items.filter((i) => i.name !== "weight"); });
}, "\"meta-absent\"");
mustFail("D183: the case without a full meta", "cases", [`${DB}input.json`, ...["admin", "admin.five", "admin.outside"].map((f) => `${DB}expected.${f}.schema.json`)], () => {
  editJson(`${DB}input.json`, (input) => { input.table.columns.find((c) => c.name === "opened").see = "items.audit.never"; });
  for (const f of ["admin", "admin.five", "admin.outside"]) dbPage(`expected.${f}.schema.json`, (page) => { page.meta = page.meta.filter((i) => i.name !== "opened"); });
}, "\"meta\"");

// XIT-380: a status over a masked column is absent (D185).
mustFail("D185: a status for an actor who sees the column masked", "cases", [`${DB}expected.manager.schema.json`], () => dbPage("expected.manager.schema.json", (page) => { page.status = { color: "warning", text: "draft" }; }), "the header status for manager is absent");
mustFail("D185: a masked status sent as a masked badge", "cases", [`${DB}expected.manager.five.schema.json`], () => dbPage("expected.manager.five.schema.json", (page) => { page.status = { text: "••••••••" }; }), "the header status for manager is absent");
mustFail("D185: a masked badge with the raw value's color", "cases", [`${DB}expected.manager.schema.json`], () => dbPage("expected.manager.schema.json", (page) => { page.status = { color: "warning", text: "••••••••" }; }), "the header status for manager is absent");
mustFail("D185: the actor lacking the status's see also sees the column masked", "cases", [`${DB}actor.json`, `${DB}expected.readonly.schema.json`, `${DB}expected.readonly.five.schema.json`], () => {
  editJson(`${DB}actor.json`, (actors) => { actors.readonly.abilities = actors.readonly.abilities.filter((a) => a !== "items.status.unmask"); });
  for (const f of ["readonly", "readonly.five"]) dbItem(`expected.${f}.schema.json`, "facts", "status", (item) => { item.value = { masked: true, v: "••••••••" }; });
}, "\"status-absent-see\"");
mustFail("D185: a status over a column nobody unmasks", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { delete input.table.columns.find((c) => c.name === "status").sensitive.unmask; }), "the header status for admin is absent");
mustFail("D185: a masked status sent as null", "cases", [`${DB}expected.manager.schema.json`], () => dbPage("expected.manager.schema.json", (page) => { page.status = null; }), "the header status for manager is absent");
mustFail("D185: a status masked for its unmasker", "cases", [`${DB}expected.admin.schema.json`], () => dbPage("expected.admin.schema.json", (page) => { delete page.status; }), "the header status for admin is");
mustFail("D185: the case without a masked status", "cases", [`${DB}input.json`, ...["manager", "manager.five", "readonly", "readonly.five"].map((f) => `${DB}expected.${f}.schema.json`)], () => {
  editJson(`${DB}input.json`, (input) => { delete input.table.columns.find((c) => c.name === "status").sensitive; });
  for (const f of ["manager", "manager.five", "readonly", "readonly.five"]) dbItem(`expected.${f}.schema.json`, "facts", "status", (item) => { item.value = { v: f.endsWith("five") ? "archived" : "draft" }; });
  for (const f of ["manager", "manager.five"]) dbPage(`expected.${f}.schema.json`, (page) => { page.status = { color: f.endsWith("five") ? "gray" : "warning", text: f.endsWith("five") ? "archived" : "draft" }; });
}, "\"status-masked\"");
mustFail("D185: the masked status item shown plain in its fields block", "cases", [`${DB}expected.manager.schema.json`], () => dbItem("expected.manager.schema.json", "facts", "status", (item) => { item.value = { v: "draft" }; }), "the detail blocks for manager are");

// XIT-378: include= rest (D184): bracketed include forms are not read, a masked empty related cell is {v: null}.
const IS184 = "fixtures/access/include-scope/";
const IS184_STEPS = ["admin", "manager", "readonly"];
mustFail("D184: a bracketed include answered", "cases", [`${IS184}expected.admin.bracket.rows.json`], () => editJson(`${IS184}expected.admin.bracket.rows.json`, (page) => { page.included = { items: {} }; }), "include[] and include[name] are not read");
mustFail("D184: a bracketed include reported as ignored", "cases", [`${IS184}expected.manager.bracket.rows.json`], () => editJson(`${IS184}expected.manager.bracket.rows.json`, (page) => { page.meta = { ...(page.meta ?? {}), ignored: [{ param: "include", reason: "unknown", value: "items" }] }; }), "include[] and include[name] are not read");
mustFail("D184: a masked empty related cell sent as a mask", "cases", [`${IS184}expected.manager.include.rows.json`], () => editJson(`${IS184}expected.manager.include.rows.json`, (page) => { page.included.items["10"].find((r) => r.key === 5).cells.phone = { masked: true, v: "•••• ••" }; }), "manager must get included");
mustFail("D184: a bracketed include reported under its own name", "cases", [`${IS184}expected.manager.bracket.rows.json`], () => editJson(`${IS184}expected.manager.bracket.rows.json`, (page) => { page.meta.ignored = [{ param: "include[]", reason: "unknown" }]; }), "include[] and include[name] are not read");
mustFail("D184: a bracketed include read for an actor without includes", "cases", [`${IS184}expected.readonly.bracket.rows.json`], () => editJson(`${IS184}expected.readonly.bracket.rows.json`, (page) => { page.included = { items: {} }; }), "include[] and include[name] are not read");
mustFail("D184: a bracketed include refused", "cases", [`${IS184}expected.admin.protocol.json`], () => editJson(`${IS184}expected.admin.protocol.json`, (protocol) => { const step = protocol.steps.find((s) => s.id === "bracket"); step.status = 400; delete step.bodyFile; delete step.schema; }), "a table load with only a bracketed include answers 200 with rows");
mustFail("D184: a bracketed include answered with other rows", "cases", [`${IS184}expected.manager.bracket.rows.json`], () => editJson(`${IS184}expected.manager.bracket.rows.json`, (page) => { page.rows = page.rows.slice(0, -1); }), "answers manager the rows and meta of step");
mustFail("D184: the case without a bracketed include", "cases", [`${IS184}request.json`, ...IS184_STEPS.map((a) => `${IS184}expected.${a}.protocol.json`)], () => {
  editJson(`${IS184}request.json`, (request) => { request.steps = request.steps.filter((s) => s.id !== "bracket"); });
  for (const a of IS184_STEPS) editJson(`${IS184}expected.${a}.protocol.json`, (protocol) => { protocol.steps = protocol.steps.filter((s) => s.id !== "bracket"); });
}, "pins bracket-not-read");
mustFail("D184: the case without a masked empty related cell", "cases", [`${IS184}seed.sql`], () => writeFileSync(at(`${IS184}seed.sql`), readFileSync(at(`${IS184}seed.sql`), "utf8").replace("'Epsilon Kit', 'archived', NULL,", "'Epsilon Kit', 'archived', '+12025550155',")), "pins masked-null");

// XIT-382: the include cap counts only rows in the relation's scope (D186).
const IS186 = "fixtures/access/include-scope/";
const bulk = (file, change) => editJson(`${IS186}${file}`, (page) => change(page.included.items["40"], page));
const lot = (id) => `Lot ${String((id * 7919) % 1000).padStart(3, "0")}`;
const bulkRow = (id, admin) => ({ cells: { id: { v: id }, ...(admin ? { internal_code: { v: `BK-${id}` } } : {}), name: { v: lot(id) }, phone: admin ? { format: "phone", formatted: "+1 202 555 0100", v: { country: "US", number: "+12025550100" } } : { masked: true, v: "•••• •• 0100" } }, key: id });
mustFail("D186: the cap applied before the scope", "cases", [`${IS186}expected.manager.include.rows.json`], () => bulk("expected.manager.include.rows.json", (rows) => { rows.splice(70); }), "manager must get included");
mustFail("D186: a 101st related row", "cases", [`${IS186}expected.admin.include.rows.json`], () => bulk("expected.admin.include.rows.json", (rows) => { rows.push(bulkRow(171, true)); }), "admin must get included");
mustFail("D186: the last 100 instead of the first", "cases", [`${IS186}expected.admin.repeat.rows.json`], () => bulk("expected.admin.repeat.rows.json", (rows) => { rows.splice(0, rows.length, ...Array.from({ length: 100 }, (_, k) => bulkRow(106 + k, true))); }), "admin must get included");
mustFail("D186: keys ordered as strings", "cases", [`${IS186}expected.admin.include.rows.json`], () => bulk("expected.admin.include.rows.json", (rows) => { rows.sort((a, b) => (String(a.key) < String(b.key) ? -1 : 1)); }), "admin must get included");
mustFail("D186: rows outside the scope filling the cap", "cases", [`${IS186}expected.manager.repeat.rows.json`], () => bulk("expected.manager.repeat.rows.json", (rows) => { rows.splice(0, 30, ...Array.from({ length: 30 }, (_, k) => bulkRow(71 + k, false))); }), "manager must get included");
mustFail("D186: a row outside the scope is a declared leak", "cases", [`${IS186}expected.manager.include.rows.json`], () => bulk("expected.manager.include.rows.json", (rows) => { rows.unshift(bulkRow(71, false)); }), "leak for manager");
mustFail("D186: the capped parent dropped from included", "cases", [`${IS186}expected.manager.include.rows.json`], () => editJson(`${IS186}expected.manager.include.rows.json`, (page) => { delete page.included.items["40"]; }), "manager must get included");
mustFail("D186: the case without a capped parent", "cases", [`${IS186}seed.sql`], () => editText(`${IS186}seed.sql`, (seed) => seed.replace(/\nINSERT INTO items [^\n]*VALUES \(20[0-5], 40,[^\n]*/g, "")), "a required include case pins cap");
mustFail("D186: the case without rows outside the scope before the cap", "cases", [`${IS186}seed.sql`], () => editText(`${IS186}seed.sql`, (seed) => seed.replace(/VALUES \(([7-9]\d|100), 40, 1,/g, "VALUES ($1, 40, 2,")), "cap-scope");

// XIT-384: a wrong-token reset for a pending email answers like one for an unknown email (D187).
const SU187 = "fixtures/access/sign-up-link/";
const su187 = (file, id, change) => editJson(`${SU187}${file}`, (doc) => change(doc.steps.find((s) => s.id === id)));
mustFail("D187: the unknown email answered as unknown", "cases", [`${SU187}expected.member.protocol.json`], () => su187("expected.member.protocol.json", "finish-reset-unknown", (step) => { step.body = { errors: { email: ["We can't find a user with that email address."] } }; }), "the unknown account answers unlike finish-reset-other");
mustFail("D187: the pending email answered apart", "cases", [`${SU187}expected.member.protocol.json`], () => su187("expected.member.protocol.json", "finish-reset-other", (step) => { step.body = { errors: { email: ["Finish signing up first."] } }; }), "the unknown account answers unlike finish-reset-other");
mustFail("D187: the pending email answered with another status", "cases", [`${SU187}expected.member.protocol.json`], () => su187("expected.member.protocol.json", "finish-reset-other", (step) => { step.status = 404; }), "the unknown account answers unlike finish-reset-other");
mustFail("D187: the case without the pending pair", "cases", [`${SU187}request.json`, `${SU187}expected.member.protocol.json`], () => {
  editJson(`${SU187}request.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "finish-reset-unknown"); });
  editJson(`${SU187}expected.member.protocol.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "finish-reset-unknown"); });
}, "the sign-up link case pins a reset with a wrong token for a pending email");
mustFail("D187: a pair over a finished sign-up", "cases", [`${SU187}request.json`], () => su187("request.json", "finish-reset-other", (step) => { step.body.values.email = "alice@example.net"; }), "the known twin uses the actor's email");
mustFail("D187: a pair over the pending email in other letter case", "cases", [`${SU187}request.json`], () => su187("request.json", "finish-reset-other", (step) => { step.body.values.email = "Bob@Example.net"; }), "a sameAs twin names a link submit refused only for naming a pending email");
mustFail("D187: a pair over an email nobody signed up with", "cases", [`${SU187}request.json`], () => su187("request.json", "finish-reset-other", (step) => { step.body.values.email = "nobody8@example.net"; }), "the known twin uses the actor's email");

// XIT-386: an Inertia visit with include= reads and reports nothing (D188).
const IS188 = "fixtures/access/include-scope/";
const inertiaData = (actor, change) => editJson(`${IS188}expected.${actor}.protocol.json`, (doc) => change(doc.steps.find((s) => s.id === "inertia").body.props.data));
mustFail("D188: an Inertia visit answered with included", "cases", [`${IS188}expected.admin.protocol.json`], () => inertiaData("admin", (data) => { data.included = { items: {} }; }), "admin must get included absent");
mustFail("D188: an Inertia visit reporting include as ignored", "cases", [`${IS188}expected.manager.protocol.json`], () => inertiaData("manager", (data) => { data.meta.ignored = [{ param: "include", reason: "unknown", value: "items" }]; }), "manager must get the include entries []");
mustFail("D188: an Inertia visit answered with the plain table data", "cases", [`${IS188}expected.readonly.protocol.json`], () => editJson(`${IS188}expected.readonly.protocol.json`, (doc) => { const step = doc.steps.find((s) => s.id === "inertia"); step.body = step.body.props.data; delete step.schema; }), "an Inertia include step answers 200 page.schema.json");
mustFail("D188: the case without an Inertia include step", "cases", [`${IS188}request.json`, ...["admin", "manager", "readonly"].map((a) => `${IS188}expected.${a}.protocol.json`)], () => {
  editJson(`${IS188}request.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "inertia"); });
  for (const a of ["admin", "manager", "readonly"]) editJson(`${IS188}expected.${a}.protocol.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "inertia"); });
}, "a required include case pins inertia-not-read");
mustFail("D188: an Inertia visit answered with other rows", "cases", [`${IS188}expected.manager.protocol.json`], () => inertiaData("manager", (data) => { data.rows.pop(); data.meta.total = 3; }), "the rows and meta of a plain-JSON load");
mustFail("D188: an Inertia visit carrying related rows beside the data", "cases", [`${IS188}expected.admin.protocol.json`], () => editJson(`${IS188}expected.admin.protocol.json`, (doc) => { doc.steps.find((s) => s.id === "inertia").body.props.included = { items: {} }; }), "exactly props.data");
mustFail("D188: a partial reload of something else than the data", "cases", [`${IS188}request.json`], () => editJson(`${IS188}request.json`, (doc) => { doc.steps.find((s) => s.id === "inertia").headers["X-Inertia-Partial-Data"] = "schema"; }), "reloads the table data");
mustFail("D188: a partial reload without its component", "cases", [`${IS188}request.json`], () => editJson(`${IS188}request.json`, (doc) => { delete doc.steps.find((s) => s.id === "inertia").headers["X-Inertia-Partial-Component"]; }), "reloads the table data");
mustFail("D188: the visit counted as the actor without relations", "cases", [`${IS188}case.json`], () => editJson(`${IS188}case.json`, (c) => { c.actors = c.actors.filter((a) => a !== "readonly"); }), "pins not-read");

// XIT-388: a full Inertia visit with include= reads and reports nothing either (D189).
const visitPage = (actor, change) => editJson(`${IS188}expected.${actor}.protocol.json`, (doc) => change(doc.steps.find((s) => s.id === "visit").body.props));
const allIS = ["admin", "manager", "readonly"].map((a) => `${IS188}expected.${a}.protocol.json`);
mustFail("D189: a visit answered with included", "cases", [`${IS188}expected.admin.protocol.json`], () => visitPage("admin", (props) => { props.data.included = { items: {} }; }), "carries no included anywhere");
mustFail("D189: a visit carrying included deep in another prop", "cases", [`${IS188}expected.manager.protocol.json`], () => visitPage("manager", (props) => { props.xk.related = { included: { items: {} } }; }), "carries no included anywhere");
mustFail("D189: a visit carrying included beside its props", "cases", [`${IS188}expected.manager.protocol.json`], () => editJson(`${IS188}expected.manager.protocol.json`, (doc) => { doc.steps.find((s) => s.id === "visit").body.included = { items: {} }; }), "carries no included anywhere");
mustFail("D189: a visit carrying related rows in an extra prop", "cases", [`${IS188}expected.admin.protocol.json`], () => visitPage("admin", (props) => { props.related = { items: [] }; }), "exactly props.schema");
mustFail("D189: a visit carrying related rows beside the rows", "cases", [`${IS188}expected.admin.protocol.json`], () => visitPage("admin", (props) => { props.data.related = { items: [] }; }), "props.data holds exactly rows and meta");
mustFail("D189: a visit with errors", "cases", [`${IS188}expected.admin.protocol.json`], () => visitPage("admin", (props) => { props.errors = { items: "x" }; }), "empty props.errors");
mustFail("D189: a visit compared loosely", "cases", [`${IS188}expected.admin.protocol.json`], () => editJson(`${IS188}expected.admin.protocol.json`, (doc) => { doc.steps.find((s) => s.id === "visit").ignore = ["/props/data"]; }), "compared in full");
mustFail("D189: a visit page of another url", "cases", [`${IS188}expected.admin.protocol.json`], () => editJson(`${IS188}expected.admin.protocol.json`, (doc) => { doc.steps.find((s) => s.id === "visit").body.url = "/teams"; }), "the Inertia page url is the step's url");
mustFail("D189: a visit asking only for unknown names", "cases", [`${IS188}request.json`, ...allIS], () => {
  editJson(`${IS188}request.json`, (doc) => { doc.steps.find((s) => s.id === "visit").url = "/teams?include=secrets"; });
  for (const a of ["admin", "manager", "readonly"]) editJson(`${IS188}expected.${a}.protocol.json`, (doc) => { doc.steps.find((s) => s.id === "visit").body.url = "/teams?include=secrets"; });
}, "a required include case pins visit-not-read");
mustFail("D189: a visit reporting include as ignored", "cases", [`${IS188}expected.manager.protocol.json`], () => visitPage("manager", (props) => { props.data.meta.ignored = [{ param: "include", reason: "unknown", value: "secrets" }]; }), "manager must get the include entries []");
mustFail("D189: a visit answered with other rows", "cases", [`${IS188}expected.manager.protocol.json`], () => visitPage("manager", (props) => { props.data.rows.pop(); props.data.meta.total = 3; }), "the rows and meta of a plain-JSON load");
mustFail("D189: a visit without the table schema", "cases", [`${IS188}expected.admin.protocol.json`], () => visitPage("admin", (props) => { delete props.schema; }), "props.schema (the actor's table schema)");
mustFail("D189: a visit with another actor's table schema", "cases", [`${IS188}expected.readonly.protocol.json`], () => visitPage("readonly", (props) => { props.schema = readJson(`${IS188}expected.admin.schema.json`); }), "props.schema (the actor's table schema)");
mustFail("D189: a visit answered with the plain table data", "cases", [`${IS188}expected.readonly.protocol.json`], () => editJson(`${IS188}expected.readonly.protocol.json`, (doc) => { const step = doc.steps.find((s) => s.id === "visit"); step.body = step.body.props.data; delete step.schema; }), "a full Inertia visit with include answers 200 page.schema.json");
mustFail("D189: the case without a full visit", "cases", [`${IS188}request.json`, ...allIS], () => {
  editJson(`${IS188}request.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "visit"); });
  for (const a of ["admin", "manager", "readonly"]) editJson(`${IS188}expected.${a}.protocol.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "visit"); });
}, "a required include case pins visit-not-read");
mustFail("D189: a visit asking only for declared relations", "cases", [`${IS188}request.json`, ...allIS], () => {
  editJson(`${IS188}request.json`, (doc) => { doc.steps.find((s) => s.id === "visit").url = "/teams?include=items,audited_items"; });
  for (const a of ["admin", "manager", "readonly"]) editJson(`${IS188}expected.${a}.protocol.json`, (doc) => { doc.steps.find((s) => s.id === "visit").body.url = "/teams?include=items,audited_items"; });
}, "a required include case pins visit-not-reported");
// XIT-393: a successful second-factor check clears the failure count (D191).
const SL191 = "fixtures/access/two-factor-shared-lock/";
const sl191 = (file, id, change) => editJson(`${SL191}${file}`, (doc) => change(doc.steps.find((s) => s.id === id)));
mustFail("D191: the sign-in turned into a wrong code", "cases", [`${SL191}request.json`, `${SL191}expected.member.protocol.json`], () => {
  sl191("request.json", "sign-in", (s) => { s.body.values.code = "123123"; s.factor = { type: "wrong" }; });
  sl191("expected.member.protocol.json", "sign-in", (s) => { Object.assign(s, { body: { errors: { code: ["The code is not valid."] } }, ignore: ["/errors/code/0"], schema: "validation-error.schema.json", status: 422 }); delete s.setCookies; });
}, "missing [\"cleared-by-sign-in\",\"cleared-by-confirm\"]");
mustFail("D191: the first confirm turned into a wrong code", "cases", [`${SL191}request.json`, `${SL191}expected.member.protocol.json`], () => {
  sl191("request.json", "confirm-a", (s) => { s.body.values.code = "000000"; s.factor = { type: "wrong" }; });
  sl191("expected.member.protocol.json", "confirm-a", (s) => { Object.assign(s, { body: { errors: { code: ["The code is not valid."] } }, ignore: ["/errors/code/0"], schema: "validation-error.schema.json", status: 422 }); });
}, "step confirm-c: a throttled confirm answers 429");
mustFail("D191: a lock expected where the sign-in cleared the count", "cases", [`${SL191}expected.member.protocol.json`], () => sl191("expected.member.protocol.json", "confirm-a", (s) => { for (const k of Object.keys(s)) if (k !== "id") delete s[k]; Object.assign(s, { headers: { "Cache-Control": "no-store" }, headersLike: { "Retry-After": "^[1-9][0-9]*$" }, status: 429 }); }), "step confirm-a: a confirm with a code of the pending secret answers 200");
mustFail("D191: a lock expected where the confirm cleared the count", "cases", [`${SL191}expected.member.protocol.json`], () => sl191("expected.member.protocol.json", "confirm-c", (s) => { for (const k of Object.keys(s)) if (k !== "id") delete s[k]; Object.assign(s, { headers: { "Cache-Control": "no-store" }, headersLike: { "Retry-After": "^[1-9][0-9]*$" }, status: 429 }); }), "step confirm-c: a confirm with a code of the pending secret answers 200");
mustFail("D191: the second clear pinned on an expired setup", "cases", [`${SL191}request.json`, `${SL191}expected.member.protocol.json`], () => {
  sl191("request.json", "confirm-c", (s) => { s.at = 400; });
  sl191("expected.member.protocol.json", "confirm-c", (s) => { for (const k of Object.keys(s)) if (k !== "id") delete s[k]; s.status = 409; });
}, "missing [\"cleared-by-confirm\"]");
mustFail("D191: the shared-lock case without its second clear", "cases", [`${SL191}request.json`, `${SL191}expected.member.protocol.json`], () => {
  const drop = (doc) => { doc.steps = doc.steps.filter((s) => !/^confirm-c-wrong-[34]$/.test(s.id)); };
  editJson(`${SL191}request.json`, drop);
  editJson(`${SL191}expected.member.protocol.json`, drop);
}, "missing [\"cleared-by-confirm\"]");
mustFail("D191: the shared-lock case without its first clear", "cases", [`${SL191}request.json`, `${SL191}expected.member.protocol.json`, `${SL191}case.json`], () => {
  const drop = (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "wrong-third-1" && s.id !== "wrong-second-4"); };
  editJson(`${SL191}request.json`, drop);
  editJson(`${SL191}expected.member.protocol.json`, drop);
  editJson(`${SL191}case.json`, (c) => { c.leaks[0].steps = c.leaks[0].steps.filter((s) => s !== "wrong-third-1" && s !== "wrong-second-4"); });
}, "missing [\"cleared-by-sign-in\"]");

// XIT-391: a document request with include= reads nothing either (D190).
const leak190 = (change) => editJson(`${IS188}case.json`, (c) => change(c.leaks.find((l) => l.steps?.includes("document"))));
mustFail("D190: the case without a document include step", "cases", [`${IS188}request.json`, ...allIS], () => {
  editJson(`${IS188}request.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "document"); });
  for (const a of ["admin", "manager", "readonly"]) editJson(`${IS188}expected.${a}.protocol.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "document"); });
}, "a required include case pins document-not-read");
mustFail("D190: a document asking only for unknown names", "cases", [`${IS188}request.json`], () => editJson(`${IS188}request.json`, (doc) => { doc.steps.find((s) => s.id === "document").url = "/teams?include=secrets"; }), "a required include case pins document-not-read");
mustFail("D190: related rows of the document not declared as its leaks", "cases", [`${IS188}case.json`], () => leak190((l) => { l.values = l.values.filter((v) => v !== "Lot "); }), "uncovered items:");
mustFail("D190: the document leaks scoped to other steps", "cases", [`${IS188}case.json`], () => leak190((l) => { l.steps = ["visit"]; }), "uncovered items:");
mustFail("D190: the document leaks not for the manager", "cases", [`${IS188}case.json`], () => leak190((l) => { l.actors = ["admin"]; }), "manager's leaks of this step");
mustFail("D190: a document of another page", "cases", [`${IS188}request.json`], () => editJson(`${IS188}request.json`, (doc) => { doc.steps.find((s) => s.id === "document").url = "/teams?include=items&page=2"; }), "carries no query parameter but include");
mustFail("D190: a document covered by short leak values", "cases", [`${IS188}case.json`], () => leak190((l) => { l.values = ["e", "o", "Lot"]; }), "uncovered items:");
mustFail("D190: a document answered with a redirect", "cases", [`${IS188}expected.manager.protocol.json`], () => editJson(`${IS188}expected.manager.protocol.json`, (doc) => { const step = doc.steps.find((s) => s.id === "document"); delete step.document; step.status = 302; step.location = "/login"; }), "answers 200 with document: true");
mustFail("D190: a document answered as JSON", "cases", [`${IS188}expected.admin.protocol.json`], () => editJson(`${IS188}expected.admin.protocol.json`, (doc) => { const step = doc.steps.find((s) => s.id === "document"); delete step.document; step.schema = "page.schema.json"; }), "answers 200 with document: true");
mustFail("D188: a partial reload of another component", "cases", [`${IS188}request.json`], () => editJson(`${IS188}request.json`, (doc) => { doc.steps.find((s) => s.id === "inertia").headers["X-Inertia-Partial-Component"] = "Nope"; }), "reloads the table data");
mustFail("D188: a partial reload with an except list", "cases", [`${IS188}request.json`], () => editJson(`${IS188}request.json`, (doc) => { doc.steps.find((s) => s.id === "inertia").headers["X-Inertia-Partial-Except"] = "errors"; }), "reloads the table data");

// XIT-395: include names trimmed of Unicode White_Space, not U+FEFF (D192).
const ws192 = (url) => editJson(`${IS188}request.json`, (doc) => { doc.steps.find((s) => s.id === "whitespace").url = url; });
mustFail("D192: the case without the whitespace step", "cases", [`${IS188}request.json`, ...allIS], () => {
  editJson(`${IS188}request.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "whitespace"); });
  for (const a of ["admin", "manager", "readonly"]) editJson(`${IS188}expected.${a}.protocol.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "whitespace"); });
}, "a required include case pins trimmed-nbsp");
mustFail("D192: the whitespace step without its U+FEFF name", "cases", [`${IS188}request.json`, `${IS188}expected.admin.whitespace.rows.json`, `${IS188}expected.manager.whitespace.rows.json`], () => {
  ws192("/teams?include=%09items%0A,%C2%A0audited_items%C2%85,items");
  for (const a of ["admin", "manager"]) editJson(`${IS188}expected.${a}.whitespace.rows.json`, (doc) => { doc.meta.ignored.pop(); });
}, "a required include case pins feff-kept");
mustFail("D192: the U+FEFF name answered as items", "cases", [`${IS188}expected.admin.whitespace.rows.json`], () => editJson(`${IS188}expected.admin.whitespace.rows.json`, (doc) => { doc.meta.ignored = []; }), "must get the include entries");
mustFail("D192: the U+00A0 name reported instead of applied", "cases", [`${IS188}expected.admin.whitespace.rows.json`], () => editJson(`${IS188}expected.admin.whitespace.rows.json`, (doc) => { delete doc.included.audited_items; doc.meta.ignored.unshift({ param: "include", reason: "unknown" }); }), "must get included");
mustFail("D192: the whitespace only on the document step", "cases", [`${IS188}request.json`, ...allIS, ...["admin", "manager"].map((a) => `${IS188}expected.${a}.whitespace.rows.json`)], () => {
  editJson(`${IS188}request.json`, (doc) => {
    doc.steps.find((s) => s.id === "document").url = "/teams?include=%09items%0A,%C2%A0audited_items%C2%85,%EF%BB%BFitems";
    doc.steps.find((s) => s.id === "whitespace").url = "/teams?include=items,audited_items,a.b";
  });
}, "a required include case pins trimmed-nbsp");
mustFail("D192: the U+0085 dropped from the whitespace step", "cases", [`${IS188}request.json`], () => ws192("/teams?include=%09items%0A,%C2%A0audited_items,%EF%BB%BFitems"), "a required include case pins trimmed-nel");
mustFail("D192: the U+FEFF entry keeping a value", "cases", [`${IS188}expected.manager.whitespace.rows.json`], () => editJson(`${IS188}expected.manager.whitespace.rows.json`, (doc) => { doc.meta.ignored.at(-1).value = "\uFEFFitems"; }), "must get the include entries");

// XIT-397: include on another page of parents (D193).
const paged193 = (url) => editJson(`${IS188}request.json`, (doc) => { doc.steps.find((s) => s.id === "paged").url = url; });
mustFail("D193: the case without the paged step", "cases", [`${IS188}request.json`, ...allIS], () => {
  editJson(`${IS188}request.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "paged"); });
  for (const a of ["admin", "manager", "readonly"]) editJson(`${IS188}expected.${a}.protocol.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "paged"); });
}, "a required include case pins parent-page");
mustFail("D193: the paged step on page 1", "cases", [`${IS188}request.json`, ...["admin", "manager", "readonly"].map((a) => `${IS188}expected.${a}.paged.rows.json`)], () => {
  paged193("/teams?include=items,audited_items&perPage=2&page=1");
  for (const a of ["admin", "manager", "readonly"]) {
    const whole = readJson(`${IS188}expected.${a}.whitespace.rows.json`);
    editJson(`${IS188}expected.${a}.paged.rows.json`, (doc) => {
      doc.rows = whole.rows.slice(0, 2);
      for (const name of Object.keys(doc.included ?? {})) doc.included[name] = Object.fromEntries(Object.entries(whole.included[name]).filter(([key]) => key === "10" || key === "20"));
      doc.meta.page = 1;
    });
  }
}, "a required include case pins parent-page");
mustFail("D193: an empty page past the last", "cases", [`${IS188}request.json`, ...["admin", "manager", "readonly"].map((a) => `${IS188}expected.${a}.paged.rows.json`)], () => {
  paged193("/teams?include=items,audited_items&perPage=2&page=3");
  for (const a of ["admin", "manager", "readonly"]) editJson(`${IS188}expected.${a}.paged.rows.json`, (doc) => {
    doc.rows = [];
    for (const name of Object.keys(doc.included ?? {})) doc.included[name] = {};
    doc.meta.page = 3;
  });
}, "a required include case pins parent-page");
mustFail("D193: a paged step with another sort", "cases", [`${IS188}request.json`], () => paged193("/teams?include=items,audited_items&perPage=2&page=2&sort=-id"), "carries only include and at most one page and one perPage");
mustFail("D193: a perPage that is no whole number", "cases", [`${IS188}request.json`], () => paged193("/teams?include=items,audited_items&perPage=0x2&page=2"), "carries only include and at most one page and one perPage");
mustFail("D193: a repeated perPage", "cases", [`${IS188}request.json`], () => paged193("/teams?include=items,audited_items&perPage=25&perPage=2&page=2"), "carries only include and at most one page and one perPage");
mustFail("D193: a wrong total on the paged step", "cases", [`${IS188}expected.manager.paged.rows.json`], () => editJson(`${IS188}expected.manager.paged.rows.json`, (doc) => { doc.meta.total = 99; doc.meta.lastPage = 50; }), "gets meta page 2, perPage 2, total 4, lastPage 2");
mustFail("D193: an offered perPage reported as ignored", "cases", [`${IS188}expected.admin.paged.rows.json`], () => editJson(`${IS188}expected.admin.paged.rows.json`, (doc) => { doc.meta.ignored.push({ param: "perPage", reason: "not_allowed", value: "2" }); }), "no page or perPage entry in meta.ignored");
mustFail("D193: no full load of the parents", "cases", [`${IS188}request.json`], () => editJson(`${IS188}request.json`, (doc) => { for (const s of doc.steps) if (!s.headers && s.id !== "paged") s.url = s.url.replace("/teams?", "/teams?page=1&"); }), "needs a plain-JSON load of the table with only include");
mustFail("D193: the manager's related rows of parents on another page", "cases", [`${IS188}expected.manager.paged.rows.json`], () => editJson(`${IS188}expected.manager.paged.rows.json`, (doc) => { doc.included.items = readJson(`${IS188}expected.manager.whitespace.rows.json`).included.items; }), "must get included");
mustFail("D193: related rows of parents on another page", "cases", [`${IS188}expected.admin.paged.rows.json`], () => editJson(`${IS188}expected.admin.paged.rows.json`, (doc) => {
  const all = readJson(`${IS188}expected.admin.whitespace.rows.json`).included;
  for (const name of Object.keys(doc.included)) doc.included[name] = all[name];
}), "must get included");
mustFail("D193: the parents of page 1 answered for page 2", "cases", [`${IS188}expected.manager.paged.rows.json`], () => editJson(`${IS188}expected.manager.paged.rows.json`, (doc) => {
  const first = readJson(`${IS188}expected.manager.whitespace.rows.json`);
  doc.rows = first.rows.slice(0, 2);
}), "gets the parents [30,40] of page 2");
mustFail("D193: a perPage the table does not offer", "cases", [`${IS188}request.json`], () => paged193("/teams?include=items,audited_items&perPage=3&page=2"), "asks for a perPage the table offers");
mustFail("D193: a table without perPageOptions", "cases", [`${IS188}input.json`], () => editJson(`${IS188}input.json`, (doc) => { delete doc.table.perPageOptions; }), "asks for a perPage the table offers");

// XIT-399: a to-one include (D194).
const toOne194 = (actor, change) => editJson(`${IS188}expected.${actor}.to-one.rows.json`, (doc) => change(doc.included.flagship));
mustFail("D194: the case without the to-one step", "cases", [`${IS188}request.json`, ...allIS], () => {
  editJson(`${IS188}request.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "to-one"); });
  for (const a of ["admin", "manager", "readonly"]) editJson(`${IS188}expected.${a}.protocol.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "to-one"); });
}, "a required include case pins to-one (");
mustFail("D194: a to-one record outside the scope sent", "cases", [`${IS188}expected.manager.to-one.rows.json`], () => toOne194("manager", (flagship) => { flagship["20"] = { cells: { id: { v: 4 }, name: { v: "Delta Part" } }, key: 4 }; }), "must get included");
mustFail("D194: a to-one record outside the scope left out instead of null", "cases", [`${IS188}expected.manager.to-one.rows.json`], () => toOne194("manager", (flagship) => { delete flagship["20"]; }), "must get included");
mustFail("D194: a to-one relation answered as a list", "cases", [`${IS188}expected.admin.to-one.rows.json`], () => toOne194("admin", (flagship) => { for (const key of Object.keys(flagship)) flagship[key] = flagship[key] ? [flagship[key]] : []; }), "must get included");
mustFail("D194: no to-one record outside the manager's scope", "cases", [`${IS188}seed.sql`, ...["admin", "manager"].map((a) => `${IS188}expected.${a}.to-one.rows.json`)], () => {
  editText(`${IS188}seed.sql`, (sql) => sql.replace("(20, 'Team Twenty', 4)", "(20, 'Team Twenty', NULL)"));
  for (const a of ["admin", "manager"]) toOne194(a, (flagship) => { flagship["20"] = null; });
}, "a required include case pins to-one-scope");
mustFail("D194: no team without a flagship", "cases", [`${IS188}seed.sql`, `${IS188}expected.admin.to-one.rows.json`], () => {
  editText(`${IS188}seed.sql`, (sql) => sql.replace("(30, 'Team Thirty', NULL)", "(30, 'Team Thirty', 6)"));
  toOne194("admin", (flagship) => { flagship["30"] = { cells: { id: { v: 6 }, name: { v: "Zeta Set" } }, key: 6 }; });
}, "a required include case pins to-one-none");
mustFail("D194: a dangling flagship standing for none", "cases", [`${IS188}seed.sql`], () => editText(`${IS188}seed.sql`, (sql) => sql.replace("(30, 'Team Thirty', NULL)", "(30, 'Team Thirty', 9999)")), "a required include case pins to-one-none");
mustFail("D194: records outside the scope only beside the admin's rows", "cases", [`${IS188}seed.sql`, ...["admin", "manager"].map((a) => `${IS188}expected.${a}.to-one.rows.json`)], () => {
  editText(`${IS188}seed.sql`, (sql) => sql.replace("(10, 'Team Ten', 5)", "(10, 'Team Ten', 6)").replace("(40, 'Team Forty', 101)", "(40, 'Team Forty', 71)"));
  toOne194("manager", (flagship) => { flagship["10"] = null; flagship["40"] = null; });
}, "a required include case pins to-one-scope");
mustFail("D194: a to-one include without a masked column", "cases", [`${IS188}input.json`], () => editJson(`${IS188}input.json`, (doc) => { const f = doc.table.includes.find((i) => i.name === "flagship"); f.columns = f.columns.filter((c) => c.name !== "phone"); }), "a required include case pins to-one-masked");
mustFail("D194: a to-one include without a hidden column", "cases", [`${IS188}input.json`], () => editJson(`${IS188}input.json`, (doc) => { const f = doc.table.includes.find((i) => i.name === "flagship"); f.columns = f.columns.filter((c) => c.name !== "internal_code"); }), "a required include case pins to-one-hidden");
mustFail("D194: a to-one include on another owner key", "cases", [`${IS188}input.json`], () => editJson(`${IS188}input.json`, (doc) => { doc.resource.relations.flagship.ownerKey = "team_id"; }), "must name a has_many relation, or a belongs_to relation on the related id");

// XIT-410: a table over the created rows repeats no secret (D195).
const allCS = ["admin", "readonly"].map((a) => `${CS}expected.${a}.protocol.json`);
const dropCS = (id) => {
  editJson(`${CS}request.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== id); });
  for (const a of ["admin", "readonly"]) editJson(`${CS}expected.${a}.protocol.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== id); });
};
mustFail("D195: the case without the table load", "cases", [`${CS}request.json`, ...allCS], () => dropCS("table"), "table-after-create");
mustFail("D195: the case without the page visit", "cases", [`${CS}request.json`, ...allCS], () => dropCS("visit"), "visit-after-create");
mustFail("D195: the table loaded only in a new login session", "cases", [`${CS}request.json`, ...allCS], () => {
  const move = (doc) => { const step = doc.steps.find((s) => s.id === "table"); doc.steps = doc.steps.filter((s) => s.id !== "table"); doc.steps.push(step); };
  editJson(`${CS}request.json`, move);
  for (const a of ["admin", "readonly"]) editJson(`${CS}expected.${a}.protocol.json`, move);
}, "table-after-create");
mustFail("D195: the table without the created rows", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (doc) => { const body = doc.steps.find((s) => s.id === "table").body; body.rows = body.rows.slice(0, 2); body.meta.total = 2; }), "with every row, created ones included");
mustFail("D195: the visit as a partial reload", "cases", [`${CS}request.json`], () => editJson(`${CS}request.json`, (doc) => { doc.steps.find((s) => s.id === "visit").headers["X-Inertia-Partial-Data"] = "data"; }), "visit-after-create");
mustFail("D195: the visit as a partial reload without its data header", "cases", [`${CS}request.json`], () => editJson(`${CS}request.json`, (doc) => { Object.assign(doc.steps.find((s) => s.id === "visit").headers, { "X-Inertia-Partial-Component": "Xitekit", "X-Inertia-Partial-Except": "schema" }); }), "visit-after-create");
mustFail("D195: the visit of the table endpoint", "cases", [`${CS}request.json`], () => editJson(`${CS}request.json`, (doc) => { doc.steps.find((s) => s.id === "visit").url = "/_xk/table/api-keys"; }), "visit-after-create");
mustFail("D195: a secret cell on a created row", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (doc) => { doc.steps.find((s) => s.id === "table").body.rows.at(-1).cells.secret = { v: "masked" }; }), "exactly the declared columns");
mustFail("D195: an expected answer asking for the captured secret", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (doc) => {
  const name = Object.keys(doc.steps.find((s) => s.id === "save").capture)[0];
  doc.steps.find((s) => s.id === "visit").body.props.data.rows.at(-1).cells.name.v = `{{${name}}}`;
}), "no expected answer carries the captured secret");
mustFail("D195: a wrong total on the table", "cases", [`${CS}expected.readonly.protocol.json`], () => editJson(`${CS}expected.readonly.protocol.json`, (doc) => { doc.steps.find((s) => s.id === "table").body.meta.total = 99; }), "meta.total 3");
mustFail("D195: the visit without the created rows", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (doc) => { const data = doc.steps.find((s) => s.id === "visit").body.props.data; data.rows = data.rows.slice(0, 2); data.meta.total = 2; }), "with every row, created ones included");
mustFail("D195: the visit schema with another column set", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (doc) => { const schema = doc.steps.find((s) => s.id === "visit").body.props.schema; schema.columns = schema.columns.slice(0, 1); }), "exactly the declared columns");
mustFail("D195: the table loaded before any create", "cases", [`${CS}request.json`, ...allCS], () => {
  const move = (doc) => { const step = doc.steps.find((s) => s.id === "table"); doc.steps = doc.steps.filter((s) => s.id !== "table"); doc.steps.splice(1, 0, step); };
  editJson(`${CS}request.json`, move);
  for (const a of ["admin", "readonly"]) editJson(`${CS}expected.${a}.protocol.json`, move);
}, "table-after-create");
mustFail("D195: the case without a table", "cases", [`${CS}input.json`], () => editJson(`${CS}input.json`, (doc) => { delete doc.table; }), "declares a table over the created rows");

// XIT-412: the challenge page's head is the login page's (D196).
const TC196 = "fixtures/access/two-factor-challenge/";
const headAs196 = (id, value) => editJson(`${TC196}request.json`, (doc) => { const step = doc.steps.find((s) => s.id === id); if (value === undefined) delete step.headAs; else step.headAs = value; });
mustFail("D196: the challenge visit without headAs", "cases", [`${TC196}request.json`], () => headAs196("challenge-page"), "compares the two-factor challenge page's head with the login page's");
mustFail("D196: headAs naming a page other than the login page", "cases", [`${TC196}request.json`], () => headAs196("challenge-page", "home-pending"), "names an earlier plain Inertia visit of the login page");
mustFail("D196: headAs naming a later step", "cases", [`${TC196}request.json`], () => headAs196("challenge-page", "home-signed-in"), "names an earlier plain Inertia visit of the login page");
mustFail("D196: headAs on the challenge document", "cases", [`${TC196}request.json`], () => { headAs196("challenge-page"); headAs196("challenge-document", "login-page"); }, "belongs to a plain Inertia visit");
mustFail("D196: the login page loaded as a document", "cases", [`${TC196}request.json`, `${TC196}expected.member.protocol.json`], () => {
  editJson(`${TC196}request.json`, (doc) => { doc.steps.find((s) => s.id === "login-page").headers = { Accept: "text/html" }; });
  editJson(`${TC196}expected.member.protocol.json`, (doc) => { const step = doc.steps.find((s) => s.id === "login-page"); delete step.schema; step.document = true; });
}, "names an earlier plain Inertia visit of the login page");
const step196 = (id, edit) => editJson(`${TC196}request.json`, (doc) => edit(doc.steps.find((s) => s.id === id), doc));
mustFail("D196: the login visit after the password submit", "cases", [`${TC196}request.json`], () => step196("login-page", (step, doc) => { doc.steps.splice(doc.steps.indexOf(step), 1); doc.steps.splice(doc.steps.findIndex((s) => s.id === "home-pending"), 0, step); }), "a guest visit of the login page, before any submit");
mustFail("D196: a locale header on the challenge visit only", "cases", [`${TC196}request.json`], () => step196("challenge-page", (step) => { step.headers["Accept-Language"] = "de"; }), "belongs to a plain Inertia visit");
mustFail("D196: the login visit with a query", "cases", [`${TC196}request.json`, `${TC196}expected.member.protocol.json`], () => step196("login-page", (step) => { step.url = "/login?email=member@example.com"; }), "names an earlier plain Inertia visit of the login page");
mustFail("D196: the login visit with X-Inertia-Reset", "cases", [`${TC196}request.json`], () => step196("login-page", (step) => { step.headers["X-Inertia-Reset"] = "errors"; }), "names an earlier plain Inertia visit of the login page");
mustFail("D196: the challenge visit without has /props/xk/head", "cases", [`${TC196}expected.member.protocol.json`], () => editJson(`${TC196}expected.member.protocol.json`, (doc) => { delete doc.steps.find((s) => s.id === "challenge-page").has; }), "so the heads cannot both be missing");
mustFail("D196: the login visit without has /props/xk/head", "cases", [`${TC196}expected.member.protocol.json`], () => editJson(`${TC196}expected.member.protocol.json`, (doc) => { delete doc.steps.find((s) => s.id === "login-page").has; }), "so the heads cannot both be missing");
mustFail("D196: headAs naming no step", "cases", [`${TC196}request.json`], () => headAs196("challenge-page", "login-first"), "names an earlier plain Inertia visit of the login page");
mustFail("D196: headAs naming itself", "cases", [`${TC196}request.json`], () => headAs196("challenge-page", "challenge-page"), "names an earlier plain Inertia visit of the login page");
mustFail("D196: headAs outside an auth case", "cases", [`${CS}request.json`], () => editJson(`${CS}request.json`, (doc) => { doc.steps.find((s) => s.id === "visit").headAs = "table"; }), "headAs belongs to auth cases");
mustFail("D196: headAs that is no step id", "schema", [`${TC196}request.json`], () => headAs196("challenge-page", "Login Page"), "must match pattern");

// XIT-414: an Inertia submit of a secret form is refused before any key is made (D197).
const csStep197 = (actor, id, edit) => editJson(`${CS}expected.${actor}.protocol.json`, (doc) => edit(doc.steps.find((s) => s.id === id)));
mustFail("D197: the case without the Inertia submit", "cases", [`${CS}request.json`, ...allCS], () => dropCS("save-inertia"), "inertia-400");
mustFail("D197: an Inertia submit that creates a key", "cases", [`${CS}expected.admin.protocol.json`], () => csStep197("admin", "save-inertia", (s) => { s.status = 200; }), "step save-inertia: an Inertia submit of a secret form answers 400");
mustFail("D197: an Inertia submit refused 403 to readonly", "cases", [`${CS}expected.readonly.protocol.json`], () => csStep197("readonly", "save-inertia", (s) => { s.status = 403; }), "step save-inertia: an Inertia submit of a secret form answers 400");
mustFail("D197: the Inertia submit before the last create", "cases", [`${CS}request.json`, ...allCS], () => {
  const move = (doc) => { const i = doc.steps.findIndex((s) => s.id === "save-inertia"); const [step] = doc.steps.splice(i, 1); doc.steps.splice(doc.steps.findIndex((s) => s.id === "save-again"), 0, step); };
  editJson(`${CS}request.json`, move);
  for (const a of ["admin", "readonly"]) editJson(`${CS}expected.${a}.protocol.json`, move);
}, "has a inertia-400 step for admin after its last create");
mustFail("D197: the case without the Inertia submit without X-Xitekit", "cases", [`${CS}request.json`, ...allCS], () => dropCS("save-inertia-only"), "inertia-only-400");
mustFail("D197: the Inertia submit without X-Xitekit expecting a key", "cases", [`${CS}expected.admin.protocol.json`], () => csStep197("admin", "save-inertia-only", (s) => { s.status = 200; }), "step save-inertia-only: an Inertia submit of a secret form answers 400");
mustFail("D197: the Inertia submit with a blank name", "cases", [`${CS}request.json`], () => editJson(`${CS}request.json`, (doc) => { doc.steps.find((s) => s.id === "save-inertia").body.values.name = " "; }), "inertia-400");
mustFail("D197: the Inertia submit with X-Inertia false", "cases", [`${CS}request.json`], () => editJson(`${CS}request.json`, (doc) => { doc.steps.find((s) => s.id === "save-inertia-only").headers["X-Inertia"] = "false"; }), "inertia-only-400");
mustFail("D197: a row made by the Inertia submit", "cases", [`${CS}expected.admin.protocol.json`], () => editJson(`${CS}expected.admin.protocol.json`, (doc) => { doc.effects.db.api_keys.push({ id: 7, name: "Inertia key" }); }), "lists exactly the rows the create saves made");
mustFail("D197: an Inertia submit answering a secret", "cases", [`${CS}expected.admin.protocol.json`], () => csStep197("admin", "save-inertia", (s) => { s.body = { secret: { label: "API key", value: "x" } }; }), "step save-inertia: an Inertia submit of a secret form answers 400");
// XIT-416: percent, time, boolean, email, uuid and id columns in a detail fields block (D198).
const dbDropDetails = (name) => {
  editJson(`${DB}input.json`, (input) => { const block = input.detail.blocks.find((b) => b.id === "details"); block.fields = block.fields.filter((f) => f !== name); });
  for (const f of DB_PAGES) editJson(`${DB}expected.${f}.schema.json`, (page) => { const block = page.blocks.find((b) => b.id === "details"); block.items = block.items.filter((i) => i.name !== name); });
};
mustFail("D198: a percent item as a fraction", "cases", [`${DB}expected.admin.schema.json`], () => dbItem("expected.admin.schema.json", "details", "share", (item) => { item.value.v = "0.125"; }), "step page: the detail blocks for admin are");
mustFail("D198: a whole percent as a string", "cases", [`${DB}expected.admin.five.schema.json`], () => dbItem("expected.admin.five.schema.json", "details", "share", (item) => { item.value.v = "40"; }), "step page-five: the detail blocks for admin are");
mustFail("D198: a time item converted to an instant", "cases", [`${DB}expected.manager.schema.json`], () => dbItem("expected.manager.schema.json", "details", "opens", (item) => { item.value.v = "1970-01-01T09:30:00Z"; }), "step page: the detail blocks for manager are");
mustFail("D198: a boolean item as 1", "cases", [`${DB}expected.readonly.schema.json`], () => dbItem("expected.readonly.schema.json", "details", "active", (item) => { item.value.v = 1; }), "step page: the detail blocks for readonly are");
mustFail("D198: an email item without its format", "cases", [`${DB}expected.admin.schema.json`], () => dbItem("expected.admin.schema.json", "details", "contact_email", (item) => { delete item.value.format; }), "step page: the detail blocks for admin are");
mustFail("D198: an id item as a string", "cases", [`${DB}expected.manager.five.schema.json`], () => dbItem("expected.manager.five.schema.json", "details", "serial", (item) => { item.value.v = "7"; }), "step page-five: the detail blocks for manager are");
mustFail("D198: an empty email with its format", "cases", [`${DB}expected.readonly.five.schema.json`], () => dbItem("expected.readonly.five.schema.json", "details", "contact_email", (item) => { item.value = { format: "email", v: null }; }), "step page-five: the detail blocks for readonly are");
mustFail("D198: a stored time with a date", "cases", [`${DB}seed.sql`], () => dbSeed("'09:30'", "'2026-12-01 09:30'"), "is a stored time");
mustFail("D198: a stored uppercase UUID", "cases", [`${DB}seed.sql`], () => dbSeed("'3f2c9a40-5b1e-4c7d-9e2a-0b8f6d1c4a57'", "'3F2C9A40-5B1E-4C7D-9E2A-0B8F6D1C4A57'"), "is a stored uuid");
mustFail("D198: a stored boolean as text", "cases", [`${DB}seed.sql`], () => dbSeed(", 1, 'ops@example.com'", ", 'yes', 'ops@example.com'"), "is a stored boolean");
mustFail("D198: a time column with a currency", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { input.table.columns.find((c) => c.name === "opens").currency = "cost_currency"; }), "or a phone, date, datetime, number, percent, time");
mustFail("D198: the case without the false boolean", "cases", [`${DB}seed.sql`], () => dbSeed("'18:00:15', 0,", "'18:00:15', 1,"), "fields-boolean-false");
mustFail("D198: the case without a time in seconds", "cases", [`${DB}seed.sql`], () => dbSeed("'18:00:15'", "'18:00'"), "fields-time-seconds");
mustFail("D198: the case without a whole percent", "cases", [`${DB}seed.sql`], () => dbSeed("'40', '18:00:15'", "'40.5', '18:00:15'"), "fields-percent-integer");
mustFail("D198: the case without a fractional percent", "cases", [`${DB}seed.sql`], () => { dbSeed("'12.5', '09:30'", "'12', '09:30'"); dbSeed("'0.25', '07:05'", "'1', '07:05'"); }, "fields-percent-decimal");
mustFail("D198: a stored time past midnight", "cases", [`${DB}seed.sql`], () => dbSeed("'09:30'", "'24:00'"), "is a stored time");
mustFail("D198: a stored boolean of 2", "cases", [`${DB}seed.sql`], () => dbSeed(", 1, 'ops@example.com'", ", 2, 'ops@example.com'"), "is a stored boolean");
mustFail("D198: a stored id that is a fraction", "cases", [`${DB}seed.sql`], () => dbSeed(", 100245,", ", 1.5,"), "is a stored id");
mustPass("D198: a display text on a percent item", "cases", [`${DB}expected.admin.schema.json`], () => dbItem("expected.admin.schema.json", "details", "share", (item) => { item.value.formatted = "12.5%"; }));
for (const name of ["share", "opens", "active", "contact_email", "ref", "serial"]) mustFail(`D198: the ${name} column dropped`, "cases", DB_TOUCHED, () => dbDropDetails(name), "the detail blocks case pins every outcome across its actors");
// XIT-418: a signed-in visit of a sign-in page (D199).
const tc199 = (edit) => editJson(`${TC196}expected.member.protocol.json`, (doc) => edit(doc.steps.find((s) => s.id === "login-signed-in")));
const TC199 = [`${TC196}request.json`, `${TC196}expected.member.protocol.json`];
mustFail("D199: the case without the signed-in login visit", "cases", TC199, () => {
  for (const f of TC199) editJson(f, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "login-signed-in"); });
}, "visits the login page signed in");
mustFail("D199: the signed-in login visit pinning 200", "cases", TC199, () => tc199((s) => { delete s.statusIn; s.status = 200; s.schema = "page.schema.json"; }), "pins statusIn [200,302,303]");
mustFail("D199: statusIn on a guest visit of the login page", "cases", TC199, () => {
  for (const f of TC199) editJson(f, (doc) => { const i = doc.steps.findIndex((s) => s.id === "login-signed-in"); const [step] = doc.steps.splice(i, 1); doc.steps.splice(doc.steps.findIndex((s) => s.id === "login"), 0, step); });
}, "goes on a signed-in plain Inertia visit of a sign-in page");
mustFail("D199: the signed-in visit with a query", "cases", TC199, () => editJson(`${TC196}request.json`, (doc) => { doc.steps.find((s) => s.id === "login-signed-in").url = "/login?email=member@example.com"; }), "goes on a signed-in plain Inertia visit of a sign-in page");
mustFail("D199: the signed-in visit as a partial reload", "cases", TC199, () => editJson(`${TC196}request.json`, (doc) => { doc.steps.find((s) => s.id === "login-signed-in").headers["X-Inertia-Partial-Data"] = "schema"; }), "goes on a signed-in plain Inertia visit of a sign-in page");
mustFail("D199: statusIn on an exempt path", "cases", [...TC199, `${TC196}input.json`], () => {
  editJson(`${TC196}input.json`, (doc) => { doc.auth.exempt = ["/locale"]; });
  editJson(`${TC196}request.json`, (doc) => { doc.steps.find((s) => s.id === "login-signed-in").url = "/locale"; });
}, "goes on a signed-in plain Inertia visit of a sign-in page");
mustFail("D199: statusIn without 302", "cases", TC199, () => tc199((s) => { s.statusIn = [200, 303]; }), "statusIn is only on OPTIONS steps");
mustFail("D199: the signed-in login visit without the robots rule", "cases", TC199, () => tc199((s) => { delete s.headersLike; }), "a signed-in visit of a sign-in page pins headersLike");
mustFail("D199: statusIn on the signed-in visit as plain JSON", "cases", TC199, () => editJson(`${TC196}request.json`, (doc) => { doc.steps.find((s) => s.id === "login-signed-in").headers = { Accept: "application/json", "X-Xitekit": "1" }; }), "statusIn is only on OPTIONS steps");
// XIT-420: the detail page of a created row repeats no secret (D200).
const detailCS = (actor, id, edit) => editJson(`${CS}expected.${actor}.protocol.json`, (doc) => edit(doc.steps.find((s) => s.id === id)));
mustFail("D200: the case without the own detail page", "cases", [`${CS}request.json`, ...allCS], () => dropCS("detail"), "detail-own-after-create");
mustFail("D200: the case without the peer detail page", "cases", [`${CS}request.json`, ...allCS], () => dropCS("detail-peer"), "detail-peer-after-create");
mustFail("D200: the case without a detail page", "cases", [`${CS}input.json`], () => editJson(`${CS}input.json`, (doc) => { delete doc.detail; }), "declares a detail page of the created rows");
mustFail("D200: the detail page only in a new login session", "cases", [`${CS}request.json`, ...allCS], () => {
  const move = (doc) => { const step = doc.steps.find((s) => s.id === "detail"); doc.steps = doc.steps.filter((s) => s.id !== "detail"); doc.steps.push(step); };
  editJson(`${CS}request.json`, move);
  for (const a of ["admin", "readonly"]) editJson(`${CS}expected.${a}.protocol.json`, move);
}, "detail-own-after-create");
mustFail("D200: the detail page before the row is created", "cases", [`${CS}request.json`, ...allCS], () => {
  const move = (doc) => { const step = doc.steps.find((s) => s.id === "detail"); doc.steps = doc.steps.filter((s) => s.id !== "detail"); doc.steps.splice(1, 0, step); };
  editJson(`${CS}request.json`, move);
  for (const a of ["admin", "readonly"]) editJson(`${CS}expected.${a}.protocol.json`, move);
}, "a key with no row answers admin a bare 404");
mustFail("D200: a secret item on the detail page", "cases", [`${CS}expected.admin.protocol.json`], () => detailCS("admin", "detail", (step) => { step.body.props.schema.blocks[0].items.push({ label: "Secret", name: "secret", value: { v: "masked" } }); }), "the detail page of row 6 answers admin 200");
mustFail("D200: a secret block on the detail page", "cases", [`${CS}expected.admin.protocol.json`], () => detailCS("admin", "detail", (step) => { step.body.props.schema.blocks.push({ id: "secret", items: [{ label: "Secret", name: "secret", value: { v: "masked" } }], type: "fields" }); }), "the detail page of row 6 answers admin 200");
mustFail("D200: an extra prop on the detail page", "cases", [`${CS}expected.admin.protocol.json`], () => detailCS("admin", "detail", (step) => { step.body.props.flash = { secret: "masked" }; }), "props exactly errors {}, schema and the xk");
mustFail("D200: the detail page with another title", "cases", [`${CS}expected.readonly.protocol.json`], () => detailCS("readonly", "detail-peer", (step) => { step.body.props.schema.title = "Build key"; }), "the detail page of row 3 answers readonly 200");
mustFail("D200: the created row's detail page refused", "cases", [`${CS}expected.readonly.protocol.json`], () => detailCS("readonly", "detail-peer", (step) => { for (const k of Object.keys(step)) if (k !== "id") delete step[k]; step.status = 404; }), "the detail page of row 3 answers readonly 200");
mustFail("D200: a missing row's detail page served", "cases", [`${CS}expected.readonly.protocol.json`], () => detailCS("readonly", "detail", (step) => { step.status = 200; }), "a key with no row answers readonly a bare 404");
mustFail("D200: a detail page as plain JSON only", "cases", [`${CS}request.json`], () => editJson(`${CS}request.json`, (doc) => { doc.steps.find((s) => s.id === "detail").headers = { Accept: "application/json", "X-Xitekit": "1" }; }), "detail-own-after-create");
mustFail("D200: a detail block with a sensitive column", "cases", [`${CS}input.json`], () => editJson(`${CS}input.json`, (doc) => { doc.table.columns[1].sensitive = { mask: "last4", unmask: "keys.unmask" }; }), "only fields blocks of the key (an id column) and label table columns");
mustFail("D200: an ignored pointer on the detail page", "cases", [`${CS}expected.admin.protocol.json`], () => detailCS("admin", "detail", (step) => { step.ignore = ["/props/schema/blocks/0/items/1/value/v"]; }), "pinned whole, without ignore");
mustFail("D200: bodyValues on the detail page", "cases", [`${CS}expected.admin.protocol.json`], () => detailCS("admin", "detail", (step) => { step.bodyValues = { "/props/schema/title": "Deploy key" }; }), "pinned whole, without ignore");
mustFail("D200: a notify on the detail page", "cases", [`${CS}expected.admin.protocol.json`], () => detailCS("admin", "detail", (step) => { step.body.props.xk.notify = { kind: "success", text: "Key sk-1234" }; }), "the xk of the table visit before it");
mustFail("D200: a top-level flash on the detail page", "cases", [`${CS}expected.admin.protocol.json`], () => detailCS("admin", "detail", (step) => { step.body.flash = { secret: "sk-1234" }; }), "the whole page (component, props, url and version)");
mustFail("D200: an error on the detail page", "cases", [`${CS}expected.readonly.protocol.json`], () => detailCS("readonly", "detail-peer", (step) => { step.body.props.errors = { secret: "sk-1234" }; }), "props exactly errors {}");
mustFail("D200: the own detail page of an earlier create", "cases", [`${CS}request.json`, `${CS}expected.admin.protocol.json`], () => {
  editJson(`${CS}request.json`, (doc) => { doc.steps.find((s) => s.id === "detail").url = "/api-keys/4"; });
  detailCS("admin", "detail", (step) => { step.body = JSON.parse(JSON.stringify(step.body).replaceAll("api-keys/6", "api-keys/4").replaceAll('"key":6', '"key":4').replaceAll('"v":6', '"v":4')); });
}, "detail-own-after-create");
mustFail("D200: the peer detail page between the creates", "cases", [`${CS}request.json`, ...allCS], () => {
  const move = (doc) => { const step = doc.steps.find((s) => s.id === "detail-peer"); doc.steps = doc.steps.filter((s) => s.id !== "detail-peer"); doc.steps.splice(doc.steps.findIndex((s) => s.id === "save-again"), 0, step); };
  editJson(`${CS}request.json`, move);
  for (const a of ["admin", "readonly"]) editJson(`${CS}expected.${a}.protocol.json`, move);
}, "detail-peer-after-create");
mustFail("D200: a seeded row's page instead of the peer's", "cases", [`${CS}request.json`, ...allCS], () => {
  editJson(`${CS}request.json`, (doc) => { doc.steps.find((s) => s.id === "detail-peer").url = "/api-keys/1"; });
  for (const a of ["admin", "readonly"]) detailCS(a, "detail-peer", (step) => { step.body = JSON.parse(JSON.stringify(step.body).replaceAll("Peer key", "Build key").replaceAll("api-keys/3", "api-keys/1").replaceAll('"key":3', '"key":1').replaceAll('"v":3', '"v":1')); });
}, "detail-peer-after-create");
mustFail("D200: the stored hash on the detail page", "cases", [`${CS}input.json`], () => editJson(`${CS}input.json`, (doc) => { doc.table.columns.push({ name: "secret_hash", title: "Hash", type: "text" }); doc.detail.blocks[0].fields.push("secret_hash"); }), "only fields blocks of the key");
mustFail("D200: a detail block with see", "cases", [`${CS}input.json`], () => editJson(`${CS}input.json`, (doc) => { doc.detail.blocks[0].see = "keys.view"; }), "only fields blocks of the key");
mustFail("D200: a detail page with a status", "cases", [`${CS}input.json`], () => editJson(`${CS}input.json`, (doc) => { doc.detail.status = { column: "name" }; }), "without see, sensitive values, status");
mustFail("D200: an empty detail block", "cases", [`${CS}input.json`], () => editJson(`${CS}input.json`, (doc) => { doc.detail.blocks[0].fields = []; }), "one listing both");
mustFail("D200: a key column without the id format", "cases", [`${CS}input.json`], () => editJson(`${CS}input.json`, (doc) => { delete doc.table.columns[0].format; }), "the key (an id column)");
mustFail("D200: a detail page with another title column", "cases", [`${CS}input.json`], () => editJson(`${CS}input.json`, (doc) => { doc.detail.title = "id"; }), "the label as title");
mustPass("D200: a detail page of a seeded row", "cases", [`${CS}request.json`, ...allCS], () => {
  editJson(`${CS}request.json`, (doc) => { doc.steps.splice(doc.steps.findIndex((s) => s.id === "detail"), 0, { id: "detail-seeded", method: "GET", url: "/api-keys/1" }); });
  for (const a of ["admin", "readonly"]) editJson(`${CS}expected.${a}.protocol.json`, (doc) => {
    const peer = doc.steps.find((s) => s.id === "detail-peer");
    const seeded = JSON.parse(JSON.stringify(peer).replaceAll("Peer key", "Build key").replaceAll("api-keys/3", "api-keys/1").replaceAll('"key":3', '"key":1').replaceAll('"v":3', '"v":1'));
    seeded.id = "detail-seeded";
    doc.steps.splice(doc.steps.findIndex((s) => s.id === "detail"), 0, seeded);
  });
});

// XIT-422: the edit save (PUT) of a child form refuses a create handle and a forged one (D201).
const SAVED_EDIT = { body: { model: { key: 10, label: "Team Ten v2" }, status: "updated" }, headers: { "Cache-Control": "no-store" }, schema: "form.schema.json#/$defs/saveResponse", status: 200 };
const putServed = (actor, id) => () => chStep179(actor, id, (s) => { for (const k of Object.keys(s)) if (k !== "id") delete s[k]; Object.assign(s, JSON.parse(JSON.stringify(SAVED_EDIT))); });
mustFail("D201: a create handle saving an edit", "cases", CH_ALL, putServed("admin", "child-save-create-put"), "(a create-put handle on the edit save");
mustFail("D201: a forged handle saving an edit", "cases", CH_ALL, putServed("creator", "child-save-put-forged"), "(a forged handle on the edit save");
mustFail("D201: a refused edit save answered 404", "cases", CH_ALL, () => chStep179("manager", "child-save-create-put", (s) => { for (const k of Object.keys(s)) if (k !== "id") delete s[k]; Object.assign(s, { headers: { "Cache-Control": "no-store" }, status: 404 }); }), "(a create-put handle on the edit save");
mustFail("D201: a refused edit save without no-store", "cases", CH_ALL, () => chStep179("admin", "child-save-put-forged", (s) => { delete s.headers; }), "(a forged handle on the edit save");
mustFail("D201: the case without the create handle on the edit save", "cases", CH_ALL, () => chDrop179(["child-save-create-put"]), "422-save-create-put");
mustFail("D201: the case without a forged handle on the edit save", "cases", CH_ALL, () => chDrop179(["child-save-put-forged"]), "422-save-put-forged");
mustFail("D201: a refused edit save of a key with no row", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-create-put").url = "/_xk/form/teams.create/999"; }), "names a child row that exists");
mustFail("D201: an edit save with a query", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-put-forged").url = "/_xk/form/teams.create/10?x=1"; }), "a child call with X-Xitekit-Parent is GET options");
mustFail("D201: a live edit handle on the edit save", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { const put = doc.steps.find((s) => s.id === "child-save-create-put"); put.headers["X-Xitekit-Parent"] = "{{editHandle}}"; put.url = "/_xk/form/teams.create/10"; }), "step child-save-create-put: answers 200 {\"model\":{\"key\":10,\"label\":\"Team Ten v2\"},\"status\":\"updated\"}");
mustFail("D201: an edit save without X-Xitekit answered", "cases", CH_ALL, () => chStep179("admin", "child-save-put-no-xitekit", (s) => { s.status = 422; }), "step child-save-put-no-xitekit: answers 400 first (D24)");
mustFail("D201: a refused edit save without a body", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-create-put").body = { values: {} }; }), "sends a valid name other than the stored");
mustFail("D201: a refused edit save sending the stored name", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-put-forged").body.values.name = "Team Twenty"; }), "sends a valid name other than the stored");
mustFail("D201: the named row written despite the 422", "cases", CH_ALL, () => editJson(`${CH}expected.editor.protocol.json`, (doc) => { doc.effects.db.teams[0].name = "Team Ten v2"; }), "renamed only by a served one");
mustFail("D201: the named row left out of effects", "cases", CH_ALL, () => editJson(`${CH}expected.editor.protocol.json`, (doc) => { doc.effects.db.teams = doc.effects.db.teams.filter((r) => r.id !== 10); }), "renamed only by a served one");
mustFail("D201: an encoded key on the edit save", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-put-forged").url = "/_xk/form/teams.create/%31%30"; }), "a child call with X-Xitekit-Parent is GET options");
mustFail("D201: a malformed escape on the edit save", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-put-forged").url = "/_xk/form/teams.create/%zz"; }), "a child call with X-Xitekit-Parent is GET options");
mustFail("D201: the case without the edit save's 400", "cases", CH_ALL, () => chDrop179(["child-save-put-no-xitekit"]), "400-put");
mustFail("D201: an editor without the child ability served on the edit save", "cases", CH_ALL, putServed("editor", "child-save-create-put"), "the child's ability comes before the handle");

// XIT-424: the child's edit ability (D202, coordinator's decision 2026-12-11).
const chFieldEdit = (change) => editJson(`${CH}input.json`, (doc) => change(doc.form.fields.find((f) => f.child).child));
mustFail("D202: an edit ref to an actor without the edit ability", "cases", [`${CH}expected.peer.schema.json`], () => editJson(`${CH}expected.peer.schema.json`, (form) => { form.fields[1].edit = { form: "teams.create", mode: "modal", parent: "eeeeeeeeeeeeeeeeeeeeee" }; }), "no edit ref to peer without teams.update");
mustFail("D202: the peer's edit pointer ignored", "cases", CH_ALL, () => chStep179("admin", "peer-open", (s) => { s.ignore.push("/fields/1/edit/parent"); }), "no edit ref to peer without teams.update");
mustFail("D202: a child call served on a revoked edit handle", "cases", CH_ALL, () => chStep179("manager", "child-resolve-edit-revoked", (s) => { for (const k of Object.keys(s)) if (k !== "id") delete s[k]; Object.assign(s, JSON.parse(JSON.stringify(LIVE_RESOLVE)), { headers: { "Cache-Control": "no-store" } }); }), "(a revoked-edit handle on resolve");
mustFail("D202: the case without the revoked edit calls", "cases", CH_ALL, () => chDrop179(["child-options-edit-revoked", "child-resolve-edit-revoked", "child-validate-edit-revoked", "child-generate-edit-revoked", "child-upload-edit-revoked"]), "404-op:resolve:revoked-edit");
mustFail("D202: the edit handle refused after a change that keeps the ability", "cases", [`${CH}actor.json`], () => editJson(`${CH}actor.json`, (doc) => { doc.kept.abilities = doc.kept.abilities.filter((a) => a !== "teams.update"); }), "an edit handle without teams.update");
mustFail("D202: the case without the kept edit load", "cases", CH_ALL, () => chDrop179(["child-edit-load-kept"]), "200-edit-after-change");
mustFail("D202: the case without a create handle under the reader", "cases", CH_ALL, () => chDrop179(["child-load-reader"]), "200-create-without-edit");
mustFail("D202: a refused edit save sending the served label", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-edit-revoked").body.values.name = "Team Ten v2"; }), "every label a served edit save gave it");
mustFail("D202: the case without an edit ability", "cases", [`${CH}input.json`], () => chFieldEdit((child) => { delete child.editAbility; }), "edit, editAbility and sibling");
mustFail("D202: an edit ability without an edit ref", "cases", [`${CH}input.json`], () => chFieldEdit((child) => { delete child.edit; }), "child.editAbility comes with child.edit");
mustFail("D202: the edit save answering another label", "cases", CH_ALL, () => chStep179("admin", "child-save-edit-put", (s) => { s.body.model.label = "Team Ten"; }), "200 {\"model\":{\"key\":10,\"label\":\"Team Ten v2\"},\"status\":\"updated\"}");
mustFail("D202: the edit save refused", "cases", CH_ALL, () => chStep179("manager", "child-save-edit-put", (s) => { for (const k of Object.keys(s)) if (k !== "id") delete s[k]; Object.assign(s, { body: { errors: { name: ["x"] } }, headers: { "Cache-Control": "no-store" }, ignore: ["/errors"], schema: "validation-error.schema.json", status: 422 }); }), "with no-store (D202)");
mustFail("D202: the edit save without no-store", "cases", CH_ALL, () => chStep179("admin", "child-save-edit-put", (s) => { delete s.headers; }), "with no-store (D202)");
mustFail("D202: the edit save as a create", "cases", CH_ALL, () => chStep179("admin", "child-save-edit-put", (s) => { s.body.status = "created"; }), "with no-store (D202)");
mustFail("D202: an edit load served after the edit ability is gone", "cases", CH_ALL, () => chStep179("admin", "child-edit-load-revoked", (s) => Object.assign(s, { bodyFile: "expected.admin.edit.schema.json", schema: "form.schema.json", status: 200 })), "an edit handle without teams.update");
mustFail("D202: an edit save served after the edit ability is gone", "cases", CH_ALL, putServed("manager", "child-save-edit-revoked"), "(a revoked-edit handle on the edit save");
mustFail("D202: the renamed row left unchanged in effects", "cases", CH_ALL, () => editJson(`${CH}expected.admin.protocol.json`, (doc) => { doc.effects.db.teams.find((r) => r.id === 10).name = "Team Ten"; }), "renamed only by a served one");
mustFail("D202: a row renamed by a refused edit save", "cases", CH_ALL, () => editJson(`${CH}expected.creator.protocol.json`, (doc) => { doc.effects.db.teams.find((r) => r.id === 10).name = "Team Ten v2"; }), "renamed only by a served one");
mustFail("D202: the case without the edit save", "cases", CH_ALL, () => chDrop179(["child-save-edit-put"]), "200-edit-save");
mustFail("D202: the case without the revoked edit load", "cases", CH_ALL, () => chDrop179(["child-edit-load-revoked", "child-save-edit-revoked"]), "404-revoked-edit");
mustFail("D202: the case without the revoked edit save", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => {
  const save = doc.steps.find((s) => s.id === "child-save-edit-revoked");
  const load = doc.steps.find((s) => s.id === "child-edit-load-revoked");
  save.becomes = load.becomes; doc.steps = doc.steps.filter((s) => s.id !== "child-edit-load-revoked");
}) || CH_ACTORS.forEach((a) => editJson(`${CH}expected.${a}.protocol.json`, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== "child-edit-load-revoked"); })), "404-revoked-edit");
mustFail("D202: the edit ability lost with the parent form", "cases", [`${CH}actor.json`], () => editJson(`${CH}actor.json`, (doc) => { doc.reader.abilities = ["items.view", "teams.create"]; }), "lost teams.update and the parent form or scope at once");
mustFail("D202: an edit load of a peer without the edit ability", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { delete doc.steps.find((s) => s.id === "child-edit-load-revoked").becomes; doc.steps.find((s) => s.id === "child-save-edit-revoked").becomes = "reader"; }), "404-revoked-edit");

// XIT-426: the edit save refuses a peer's and an earlier session's edit handle (D203).
mustFail("D203: an edit save served on a peer's edit handle", "cases", CH_ALL, putServed("admin", "child-save-edit-peer"), "(a peer handle on the edit save");
mustFail("D203: an edit save served on an earlier session's edit handle", "cases", CH_ALL, putServed("manager", "child-save-edit-new-session"), "(a session handle on the edit save");
mustFail("D203: the peer's refused edit save without no-store", "cases", CH_ALL, () => chStep179("manager", "child-save-edit-peer", (s) => { delete s.headers; }), "(a peer handle on the edit save");
mustFail("D203: the earlier session's refused edit save as a bare 404", "cases", CH_ALL, () => chStep179("admin", "child-save-edit-new-session", (s) => { for (const k of Object.keys(s)) if (k !== "id") delete s[k]; Object.assign(s, { headers: { "Cache-Control": "no-store" }, status: 404 }); }), "(a session handle on the edit save");
mustFail("D203: the case without the peer's edit save", "cases", CH_ALL, () => chDrop179(["child-save-edit-peer"]), "422-save-put-peer");
mustFail("D203: the case without the earlier session's edit save", "cases", CH_ALL, () => chDrop179(["child-save-edit-new-session"]), "422-save-put-session");
mustFail("D203: the peer's edit handle never served to the peer", "cases", CH_ALL, () => chDrop179(["rival-child-edit-load"]), "peer-edit-own");
mustFail("D203: the peer's edit load before the refusal only", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { const [load] = doc.steps.splice(doc.steps.findIndex((s) => s.id === "rival-child-edit-load"), 1); doc.steps.splice(doc.steps.findIndex((s) => s.id === "child-save-edit-peer"), 0, load); }), "peer-edit-own");
mustFail("D203: a peer's create handle on the edit save", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-edit-peer").headers["X-Xitekit-Parent"] = "{{rivalHandle}}"; }), "a peer handle on the edit save is an edit handle");
mustFail("D203: an earlier session's create handle on the edit save", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-edit-new-session").headers["X-Xitekit-Parent"] = "{{handle}}"; }), "a session handle on the edit save is an edit handle");
mustFail("D203: the earlier session's edit save sending the stored label", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-edit-new-session").body.values.name = "Team Twenty"; }), "other than the stored");
mustFail("D203: the peer's edit save sending the stored label", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-edit-peer").body.values.name = "Team Twenty"; }), "other than the stored");
mustFail("D203: a row renamed by the peer's refused edit save", "cases", CH_ALL, () => editJson(`${CH}expected.manager.protocol.json`, (doc) => { doc.effects.db.teams.find((r) => r.id === 20).name = "Team Rival"; }), "renamed only by a served one");
mustFail("D203: a row renamed by the earlier session's refused edit save", "cases", CH_ALL, () => editJson(`${CH}expected.admin.protocol.json`, (doc) => { doc.effects.db.teams.find((r) => r.id === 20).name = "Team Old Session"; }), "renamed only by a served one");
mustFail("D203: the earlier session's refused edit save without no-store", "cases", CH_ALL, () => chStep179("admin", "child-save-edit-new-session", (s) => { delete s.headers; }), "(a session handle on the edit save");
mustFail("D203: the peer's refused edit save as a bare 404", "cases", CH_ALL, () => chStep179("manager", "child-save-edit-peer", (s) => { for (const k of Object.keys(s)) if (k !== "id") delete s[k]; Object.assign(s, { headers: { "Cache-Control": "no-store" }, status: 404 }); }), "(a peer handle on the edit save");
mustFail("D203: an earlier session's edit handle that never loaded the child", "cases", CH_ALL, () => chDrop179(["child-edit-load"]), "loaded the child in its own session first");
mustFail("D203: a peer whose profile matches no actor of the case", "cases", [`${CH}actor.json`], () => editJson(`${CH}actor.json`, (doc) => { doc.rival.roles = ["rival"]; }), "has the roles, abilities and attributes of one of the case's actors");
mustFail("D203: an edit save as the peer", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { const load = doc.steps.find((s) => s.id === "rival-child-edit-load"); load.method = "PUT"; load.url = "/_xk/form/teams.create/20"; load.body = { values: { name: "Team Rival" } }; }), "an edit save as another actor is not modelled");
mustFail("D203: a refused edit save of the row a later save renames", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-create-put").url = "/_xk/form/teams.create/10"; doc.steps.find((s) => s.id === "child-save-create-put").body.values.name = "Team Ten v9"; }), "follows a refused one of the same row");

// XIT-428: the bodies of the child calls (D204).
mustFail("D204: generate with a handle ignoring its value", "cases", CH_ALL, () => chStep179("manager", "child-generate", (s) => { s.ignore = ["/value"]; }), "pins its whole body");
mustFail("D204: options with a handle ignoring its items", "cases", CH_ALL, () => chStep179("admin", "child-options-kept", (s) => { s.ignore = ["/items"]; }), "pins its whole body");
mustFail("D204: upload with a handle ignoring more than the token", "cases", CH_ALL, () => chStep179("admin", "child-upload", (s) => { s.ignore = ["/size", "/token"]; }), "but the upload token");
mustFail("D204: generate after a kept change answering another value", "cases", CH_ALL, () => chStep179("manager", "child-generate-kept", (s) => { s.body.value = "team-y"; }), "step child-generate-kept: a child generate call answers the same request with the same body");
mustFail("D204: options after a kept change answering other items", "cases", CH_ALL, () => chStep179("admin", "child-options-kept", (s) => { s.body.items = [{ label: "North", value: "north" }]; }), "step child-options-kept: a child options call answers the same request with the same body");
mustFail("D204: validate after a kept change answering errors", "cases", CH_ALL, () => chStep179("admin", "child-validate-kept", (s) => { s.body.errors = { name: ["x"] }; }), "a child validate call answers the same request with the same body");
mustFail("D204: the case without a repeated resolve", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-resolve-kept").body.values.name = "Team Y"; }), "same-body:resolve");

mustFail("D204: a repeat with the same handle only", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { const i = doc.steps.findIndex((s) => s.id === "child-resolve"); doc.steps.splice(i + 1, 0, { ...JSON.parse(JSON.stringify(doc.steps[i])), id: "child-resolve-twice" }); doc.steps.find((s) => s.id === "child-resolve-kept").body.values.name = "Team Y"; }) || CH_ACTORS.forEach((a) => editJson(`${CH}expected.${a}.protocol.json`, (doc) => { const i = doc.steps.findIndex((s) => s.id === "child-resolve"); doc.steps.splice(i + 1, 0, { ...JSON.parse(JSON.stringify(doc.steps[i])), id: "child-resolve-twice" }); })), "same-body:resolve");
mustFail("D204: a served call without a body", "cases", CH_ALL, () => chStep179("admin", "child-generate", (s) => { delete s.body; }), "pins its whole body");
mustFail("D204: the parent record among the options on both calls", "cases", CH_ALL, () => ["child-options", "child-options-kept"].forEach((id) => chStep179("manager", id, (s) => { s.body.items = [{ label: "Alpha Widget", value: "1" }]; })), "answers the child form's own body");
mustFail("D204: a parent-suffixed slug on both calls", "cases", CH_ALL, () => ["child-generate", "child-generate-kept"].forEach((id) => chStep179("admin", id, (s) => { s.body.value = "team-x-1"; })), "answers the child form's own body");
mustFail("D204: validation errors on both calls", "cases", CH_ALL, () => ["child-validate", "child-validate-kept"].forEach((id) => chStep179("admin", id, (s) => { s.body.errors = { name: ["Taken."] }; })), "answers the child form's own body");
mustFail("D204: another uploaded name on both calls", "cases", CH_ALL, () => ["child-upload", "child-upload-kept"].forEach((id) => chStep179("manager", id, (s) => { s.body.name = "parent-1.png"; })), "the uploaded name and type");
mustFail("D204: resolve after a kept change answering values", "cases", CH_ALL, () => chStep179("manager", "child-resolve-kept", (s) => { s.body.values = { name: "Alpha Widget" }; }), "a child resolve call answers the same request with the same body");
mustFail("D204: upload after a kept change answering another size", "cases", CH_ALL, () => chStep179("admin", "child-upload-kept", (s) => { s.body.size = 999; }), "a child upload call answers the same request with the same body");
// XIT-430: an edit handle reaches only keys inside the child resource's own scope (D205).
mustFail("D205: an edit load outside the child scope served", "cases", CH_ALL, () => chStep179("admin", "child-edit-load-outside", (s) => Object.assign(s, { bodyFile: "expected.admin.edit.schema.json", schema: "form.schema.json", status: 200 })), "an edit handle with a key outside the child scope");
mustFail("D205: an edit save outside the child scope served", "cases", CH_ALL, putServed("manager", "child-save-edit-outside"), "an edit save of an existing key outside the child scope");
mustFail("D205: an edit save outside the child scope answered 422", "cases", CH_ALL, () => chStep179("admin", "child-save-edit-outside", (s) => Object.assign(s, { body: { errors: { name: ["x"] } }, ignore: ["/errors"], schema: "validation-error.schema.json", status: 422 })), "an edit save of an existing key outside the child scope");
mustFail("D205: an edit load outside the child scope without no-store", "cases", CH_ALL, () => chStep179("manager", "child-edit-load-outside", (s) => { delete s.headers; }), "an edit handle with a key outside the child scope");
mustFail("D205: an edit save outside the child scope without no-store", "cases", CH_ALL, () => chStep179("admin", "child-save-edit-outside", (s) => { delete s.headers; }), "an edit save of an existing key outside the child scope");
mustFail("D205: the case without the edit load outside the scope", "cases", CH_ALL, () => chDrop179(["child-edit-load-outside"]), "404-edit-outside-scope");
mustFail("D205: the case without the edit save outside the scope", "cases", CH_ALL, () => chDrop179(["child-save-edit-outside"]), "404-save-edit-outside-scope");
mustFail("D205: the row outside the scope renamed", "cases", CH_ALL, () => editJson(`${CH}expected.admin.protocol.json`, (doc) => { doc.effects.db.teams.find((r) => r.id === 30).name = "Team Thirty v2"; }), "renamed only by a served one");
mustFail("D205: the edit save outside the scope sending the stored label", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-edit-outside").body.values.name = "Team Thirty"; }), "other than the stored one");
mustFail("D205: the case without a child scope", "cases", [`${CH}input.json`], () => chFieldEdit((child) => { delete child.scope; }), "declares child.scope");
mustFail("D205: a child scope the actors bypass", "cases", [`${CH}input.json`], () => chFieldEdit((child) => { child.scope.bypass = "teams.update"; }), "step child-edit-load-outside: answers 200 with the child form");

mustFail("D205: an edit load of the row the parent points at, outside the child scope, served", "cases", CH_ALL, () => chStep179("admin", "child-edit-load-pointed", (s) => Object.assign(s, { bodyFile: "expected.admin.edit.schema.json", schema: "form.schema.json", status: 200 })), "an edit handle with a key outside the child scope");
mustFail("D205: an edit save of the row the parent points at, outside the child scope, served", "cases", CH_ALL, putServed("admin", "child-save-edit-pointed"), "an edit save of an existing key outside the child scope");
mustFail("D205: the case without the pointed edit load", "cases", CH_ALL, () => chDrop179(["child-edit-load-pointed"]), "404-edit-outside-scope-pointed");
mustFail("D205: the case without the pointed edit save", "cases", CH_ALL, () => chDrop179(["child-save-edit-pointed"]), "404-save-edit-outside-scope-pointed");
mustFail("D205: row 30 left out of effects", "cases", CH_ALL, () => editJson(`${CH}expected.manager.protocol.json`, (doc) => { doc.effects.db.teams = doc.effects.db.teams.filter((r) => r.id !== 30); }), "lists exactly the rows");
mustFail("D205: the outside edit load answered 403", "cases", CH_ALL, () => chStep179("admin", "child-edit-load-outside", (s) => { s.status = 403; }), "an edit handle with a key outside the child scope");
mustFail("D205: the outside edit save answered 403", "cases", CH_ALL, () => chStep179("manager", "child-save-edit-outside", (s) => { s.status = 403; }), "an edit save of an existing key outside the child scope");
mustFail("D205: the outside edit load with a body", "cases", CH_ALL, () => chStep179("admin", "child-edit-load-outside", (s) => { s.body = { message: "Not Found" }; }), "an edit handle with a key outside the child scope");
mustFail("D205: the outside edit load sent with a create handle", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-edit-load-outside").headers["X-Xitekit-Parent"] = "{{handle}}"; }), "404-edit-outside-scope");
mustFail("D205: an edit save of a row a child save created", "cases", CH_ALL, () => editJson(`${CH}request.json`, (doc) => { doc.steps.find((s) => s.id === "child-save-edit-outside").url = "/_xk/form/teams.create/31"; }), "an edit step names a seeded child row");
// XIT-432: enum items in a detail fields block (D206).
mustFail("D206: an enum item with another label", "cases", [`${DB}expected.admin.schema.json`], () => dbItem("expected.admin.schema.json", "details", "kind", (item) => { item.value.text = "Part"; }), "step page: the detail blocks for admin are");
mustFail("D206: an enum item without its label", "cases", [`${DB}expected.manager.schema.json`], () => dbItem("expected.manager.schema.json", "details", "kind", (item) => { delete item.value.text; }), "step page: the detail blocks for manager are");
mustFail("D206: an enum item with the label as its value", "cases", [`${DB}expected.admin.five.schema.json`], () => dbItem("expected.admin.five.schema.json", "details", "kind", (item) => { item.value.v = "Kit"; }), "step page-five: the detail blocks for admin are");
mustFail("D206: an integer enum value as a string", "cases", [`${DB}expected.manager.schema.json`], () => dbItem("expected.manager.schema.json", "details", "tier", (item) => { item.value.v = "2"; }), "step page: the detail blocks for manager are");
mustFail("D206: a masked enum item with its label", "cases", [`${DB}expected.readonly.schema.json`], () => dbItem("expected.readonly.schema.json", "details", "tier", (item) => { item.value.text = "Silver"; }), "step page: the detail blocks for readonly are");
mustFail("D206: a masked enum item unmasked", "cases", [`${DB}expected.readonly.schema.json`], () => dbItem("expected.readonly.schema.json", "details", "tier", (item) => { item.value = { format: "enum", text: "Silver", v: 2 }; }), "step page: the detail blocks for readonly are");
mustFail("D206: an enum item without its format", "cases", [`${DB}expected.admin.outside.schema.json`], () => dbItem("expected.admin.outside.schema.json", "details", "kind", (item) => { delete item.value.format; }), "the detail blocks for admin are");
mustFail("D206: a stored value without a label", "cases", [`${DB}seed.sql`], () => dbSeed("'tool', 2,", "'gear', 2,"), "with a label in the column's labels");
mustFail("D206: an enum column without labels", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { delete input.table.columns.find((c) => c.name === "kind").labels; }), "is an enum column with labels");
mustFail("D206: an enum label equal to its value", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { input.table.columns.find((c) => c.name === "kind").labels.kit = "kit"; }), "is an enum column with labels");
mustFail("D206: two values with one label", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { input.table.columns.find((c) => c.name === "tier").labels["2"] = "Gold"; }), "is an enum column with labels");
mustFail("D206: a masked enum column with a partial mask", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { input.table.columns.find((c) => c.name === "tier").sensitive.mask = { kind: "partial", keep: 1 }; }), "is a masked enum column with a full mask");
mustFail("D206: an integer enum item with another label", "cases", [`${DB}expected.admin.schema.json`], () => dbItem("expected.admin.schema.json", "details", "tier", (item) => { item.value.text = "Gold"; }), "step page: the detail blocks for admin are");
mustFail("D206: a masked enum item that keeps its format", "cases", [`${DB}expected.readonly.schema.json`], () => dbItem("expected.readonly.schema.json", "details", "tier", (item) => { item.value.format = "enum"; }), "step page: the detail blocks for readonly are");
mustFail("D206: an empty enum item with a label", "cases", [`${DB}expected.admin.five.schema.json`], () => dbItem("expected.admin.five.schema.json", "details", "tier", (item) => { item.value = { format: "enum", text: "", v: null }; }), "step page-five: the detail blocks for admin are");
mustFail("D206: an empty masked enum item masked", "cases", [`${DB}expected.readonly.five.schema.json`], () => dbItem("expected.readonly.five.schema.json", "details", "tier", (item) => { item.value = { masked: true, v: "••••••••" }; }), "step page-five: the detail blocks for readonly are");
mustFail("D206: the case without an empty enum", "cases", [`${DB}seed.sql`], () => dbSeed("'kit', NULL, '2026-11-20T08:30:00Z'", "'kit', 3, '2026-11-20T08:30:00Z'"), "fields-enum-empty");
mustFail("D206: the case without a masked enum", "cases", [`${DB}input.json`], () => editJson(`${DB}input.json`, (input) => { delete input.table.columns.find((c) => c.name === "tier").sensitive; }), "fields-masked-enum");
mustFail("D207: a string enum cell without its label", "cases", [`${MSB}expected.admin.filter.rows.json`], () => editJson(`${MSB}expected.admin.filter.rows.json`, (rows) => { const cell = rows.rows.find((r) => r.key === 2).cells; delete cell.status.text; }), "the status cell is");
mustFail("D207: an integer enum cell with another label", "cases", [`${MSB}expected.admin.sort-search.rows.json`], () => editJson(`${MSB}expected.admin.sort-search.rows.json`, (rows) => { const cell = rows.rows.find((r) => r.key === 3).cells; cell.tier.text = "Gold"; }), "the tier cell is");
mustFail("D207: an enum cell with the label as its value", "cases", [`${MSB}expected.admin.sort-search.rows.json`], () => editJson(`${MSB}expected.admin.sort-search.rows.json`, (rows) => { const cell = rows.rows.find((r) => r.key === 4).cells; cell.status.v = "Archived"; }), "the status cell is");
mustFail("D207: an integer enum value as a string", "cases", [`${MSB}expected.admin.sort-search.rows.json`], () => editJson(`${MSB}expected.admin.sort-search.rows.json`, (rows) => { const cell = rows.rows.find((r) => r.key === 6).cells; cell.tier.v = "3"; }), "the tier cell is");
mustFail("D207: an empty enum cell with a label", "cases", [`${MSB}expected.admin.sort-search.rows.json`], () => editJson(`${MSB}expected.admin.sort-search.rows.json`, (rows) => { const cell = rows.rows.find((r) => r.key === 4).cells; cell.tier = { text: "", v: null }; }), "the tier cell is");
mustFail("D207: a masked enum cell with its label", "cases", [`${MSB}expected.manager.filter.rows.json`], () => editJson(`${MSB}expected.manager.filter.rows.json`, (rows) => { const cell = rows.rows.find((r) => r.key === 1).cells; cell.tier.text = "Silver"; }), "the tier cell is");
mustFail("D207: a masked enum cell unmasked", "cases", [`${MSB}expected.readonly.sort-search.rows.json`], () => editJson(`${MSB}expected.readonly.sort-search.rows.json`, (rows) => { const cell = rows.rows.find((r) => r.key === 2).cells; cell.tier = { text: "Gold", v: 3 }; }), "the tier cell is");
mustFail("D207: an empty masked enum cell masked", "cases", [`${MSB}expected.readonly.filter.rows.json`], () => editJson(`${MSB}expected.readonly.filter.rows.json`, (rows) => { const cell = rows.rows.find((r) => r.key === 5).cells; cell.tier = { masked: true, v: "••••••••" }; }), "the tier cell is");
mustFail("D207: a masked enum cell that keeps its format", "cases", [`${MSB}expected.manager.sort-search.rows.json`], () => editJson(`${MSB}expected.manager.sort-search.rows.json`, (rows) => { const cell = rows.rows.find((r) => r.key === 1).cells; cell.tier.format = "enum"; }), "the tier cell is");
mustFail("D207: an enum cell with its format in the cell", "cases", [`${MSB}expected.admin.filter.rows.json`], () => editJson(`${MSB}expected.admin.filter.rows.json`, (rows) => { const cell = rows.rows.find((r) => r.key === 2).cells; cell.status.format = "enum"; }), "the status cell is");
mustFail("D207: a stored value without a label", "cases", [`${MSB}seed.sql`], () => { const file = at(`${MSB}seed.sql`); writeFileSync(file, readFileSync(file, "utf8").replace("'Beta Gadget', 'published'", "'Beta Gadget', 'pending'")); }, "with a label in the column's labels");
mustFail("D207: a label equal to its value", "cases", [`${MSB}input.json`], () => editJson(`${MSB}input.json`, (input) => { input.table.columns.find((c) => c.name === "status").labels.draft = "draft"; }), "has a distinct non-empty label");
mustFail("D207: a masked enum column with a partial mask", "cases", [`${MSB}input.json`], () => editJson(`${MSB}input.json`, (input) => { input.table.columns.find((c) => c.name === "tier").sensitive.mask = { kind: "partial", keep: 1 }; }), "a masked enum column has a full mask");
mustFail("D207: the case without a masked enum", "cases", [`${MSB}input.json`], () => editJson(`${MSB}input.json`, (input) => { delete input.table.columns.find((c) => c.name === "tier").sensitive; }), "pins every enum cell across its actors");
mustFail("D207: the case without enum labels", "cases", [`${MSB}input.json`], () => editJson(`${MSB}input.json`, (input) => { for (const c of input.table.columns) delete c.labels; }), "has enum columns with labels over its seed");
mustFail("D207: a tier label leaked to the manager", "cases", [`${MSB}expected.manager.schema.json`], () => editJson(`${MSB}expected.manager.schema.json`, (schema) => { schema.columns.find((c) => c.name === "tier").title = "Gold"; }), "Gold");
mustFail("D207: the case without the tier leak values", "cases", [`${MSB}case.json`], () => editJson(`${MSB}case.json`, (manifest) => { manifest.leaks = manifest.leaks.filter((l) => !l.values.includes("Gold")); }), "are declared leaks for manager");
mustFail("D207: a row that is not seeded", "cases", [`${MSB}expected.admin.filter.rows.json`], () => editJson(`${MSB}expected.admin.filter.rows.json`, (rows) => { rows.rows[0].key = 99; }), "row 99 is not a seeded row");
mustFail("D207: a masked enum column not masked in the schema", "cases", [`${MSB}expected.manager.schema.json`], () => editJson(`${MSB}expected.manager.schema.json`, (schema) => { const c = schema.columns.find((c) => c.name === "tier"); delete c.masked; delete c.mask; }), "masked with its full mask");
mustFail("D207: an unmasked enum column masked in the schema", "cases", [`${MSB}expected.admin.schema.json`], () => editJson(`${MSB}expected.admin.schema.json`, (schema) => { Object.assign(schema.columns.find((c) => c.name === "tier"), { mask: { kind: "full" }, masked: true }); }), "not masked");
mustFail("D207: a masked enum cell with a color", "cases", [`${MSB}expected.readonly.filter.rows.json`], () => editJson(`${MSB}expected.readonly.filter.rows.json`, (rows) => { rows.rows.find((r) => r.key === 1).cells.tier.color = "warning"; }), "the tier cell is");
mustFail("D207: an enum cell left out of a row", "cases", [`${MSB}expected.admin.filter.rows.json`], () => editJson(`${MSB}expected.admin.filter.rows.json`, (rows) => { delete rows.rows[0].cells.status; }), "the status cell is");
mustFail("D208: a sort on a masked enum applied", "cases", [`${MSB}expected.manager.tier.rows.json`], () => editJson(`${MSB}expected.manager.tier.rows.json`, (rows) => { rows.meta.sort = "-tier"; rows.meta.ignored = rows.meta.ignored.filter((i) => i.param !== "sort"); }), "the applied sort -tier on a column manager gets masked");
mustFail("D208: a filter on a masked enum applied", "cases", [`${MSB}expected.readonly.tier.rows.json`], () => editJson(`${MSB}expected.readonly.tier.rows.json`, (rows) => { rows.meta.filters = { tier: "1" }; }), "the applied filter tier on a column readonly gets masked");
mustFail("D208: a masked filter ignored for another reason", "cases", [`${MSB}expected.manager.tier.rows.json`], () => editJson(`${MSB}expected.manager.tier.rows.json`, (rows) => { rows.meta.ignored.find((i) => i.param === "filter[tier]").reason = "invalid"; }), "filter[tier] on a column manager gets masked");
mustFail("D208: a column search on a masked phone applied", "cases", [`${MSB}expected.readonly.sort-search.rows.json`], () => editJson(`${MSB}expected.readonly.sort-search.rows.json`, (rows) => { rows.meta.search.fields = { phone: "555" }; }), "the applied column search phone on a column readonly gets masked");
mustFail("D208: the case without a query on the masked enum", "cases", [`${MSB}request.json`], () => editJson(`${MSB}request.json`, (request) => { request.steps.find((st) => st.id === "tier").url = "/items?sort=phone"; }), "missing [\"sort:tier\",\"filter:tier\"]");
mustFail("D208: masked rows reordered with sound meta", "cases", [`${MSB}expected.manager.tier.rows.json`], () => editJson(`${MSB}expected.manager.tier.rows.json`, (rows) => { rows.rows.reverse(); }), "so manager gets the rows and total of step sort-search");
mustFail("D208: a masked filter that changes the total", "cases", [`${MSB}expected.readonly.tier.rows.json`], () => editJson(`${MSB}expected.readonly.tier.rows.json`, (rows) => { rows.rows = rows.rows.slice(0, 1); rows.meta.total = 1; }), "so readonly gets the rows and total of step sort-search");
mustFail("D208: a masked key in a multi-sort applied", "cases", [`${MSB}expected.manager.tier.rows.json`], () => editJson(`${MSB}expected.manager.tier.rows.json`, (rows) => { rows.meta.sort = "id,-tier"; }), "the applied sort id,-tier");
mustFail("D208: a masked key in a multi-sort not ignored", "cases", [`${MSB}request.json`], () => editJson(`${MSB}request.json`, (request) => { request.steps.find((st) => st.id === "tier").url = "/items?sort=id,-phone&filter[tier]=1"; }), "sort -phone on a column manager gets masked");
mustFail("D208: a default sort on a masked column", "cases", [`${MSB}expected.readonly.filter.rows.json`], () => editJson(`${MSB}expected.readonly.filter.rows.json`, (rows) => { rows.meta.sort = "tier"; }), "the applied sort tier");
mustFail("D208: a range filter on a masked column not ignored", "cases", [`${MSB}request.json`], () => editJson(`${MSB}request.json`, (request) => { request.steps.find((st) => st.id === "tier").url = "/items?sort=-tier&filter[tier][from]=1"; }), "filter[tier][from] on a column manager gets masked");
mustFail("D209: a row found through a masked column", "cases", [`${MSB}expected.manager.search.rows.json`], () => editJson(`${MSB}expected.manager.search.rows.json`, (rows) => { rows.rows = readJson(`${MSB}expected.manager.filter.rows.json`).rows.filter((r) => r.key === 1); rows.meta.total = 1; }), "row 1 matches the term \"380501\" only through a column manager gets masked");
mustFail("D209: the total counts a masked match", "cases", [`${MSB}expected.readonly.search.rows.json`], () => editJson(`${MSB}expected.readonly.search.rows.json`, (rows) => { rows.meta.total = 1; }), "the total 1 for \"380501\" is above the 0 rows");
mustFail("D209: a witness outside the actor's rows", "cases", [`${MSB}request.json`, `${MSB}expected.admin.search.rows.json`, `${MSB}expected.manager.search.rows.json`, `${MSB}expected.readonly.search.rows.json`], () => { editJson(`${MSB}request.json`, (request) => { request.steps.find((st) => st.id === "search").url = "/items?search=0188"; }); for (const a of ["admin", "manager", "readonly"]) editJson(`${MSB}expected.${a}.search.rows.json`, (rows) => { rows.meta.search.term = "0188"; }); }, "search-term");
mustFail("D209: a witness term beside other parameters", "cases", [`${MSB}request.json`], () => editJson(`${MSB}request.json`, (request) => { request.steps.find((st) => st.id === "search").url = "/items?search=380501&sort=id"; }), "search-term");
const SMC = "fixtures/access/signed-media-cells/";
const smcStep = (actor, id, edit) => editJson(`${SMC}expected.${actor}.protocol.json`, (protocol) => edit(protocol.steps.find((st) => st.id === id)));
mustFail("D210: signed media cells without no-store", "cases", [`${SMC}expected.manager.protocol.json`], () => smcStep("manager", "list", (st) => { delete st.headers; }), "Cache-Control: no-store");
mustFail("D210: a signed cell URL not ignored", "cases", [`${SMC}expected.manager.protocol.json`], () => smcStep("manager", "list", (st) => { st.ignore = st.ignore.slice(1); }), "each row's own media with an ignored signed URL");
mustFail("D210: another row's media in a cell", "cases", [`${SMC}expected.manager.rows.json`], () => editJson(`${SMC}expected.manager.rows.json`, (rows) => { rows.rows[1].cells.photos.media[0] = { ...rows.rows[0].cells.photos.media[0] }; }), "each row's own media with an ignored signed URL");
mustFail("D210: a media cell for an actor without the column's see", "cases", [`${SMC}expected.readonly.rows.json`], () => editJson(`${SMC}expected.readonly.rows.json`, (rows) => { rows.rows[0].cells.photos = { media: [{ id: 1, mime: "image/png", name: "photo.png", url: "/media/1" }] }; }), "rows without a photos cell");
mustFail("D210: an expired signed cell URL served", "cases", [`${SMC}expected.manager.protocol.json`], () => editJson(`${SMC}expected.manager.protocol.json`, (protocol) => { const ok = protocol.steps.find((st) => st.id === "signed-png"); const i = protocol.steps.findIndex((st) => st.id === "signed-expired"); protocol.steps[i] = { ...ok, id: "signed-expired" }; }), "a bare 404 with Cache-Control: no-store (expired)");
mustFail("D210: a tampered signed cell URL served", "cases", [`${SMC}expected.manager.protocol.json`], () => editJson(`${SMC}expected.manager.protocol.json`, (protocol) => { const ok = protocol.steps.find((st) => st.id === "signed-png"); const i = protocol.steps.findIndex((st) => st.id === "signed-values"); protocol.steps[i] = { ...ok, id: "signed-values" }; }), "a bare 404 with Cache-Control: no-store (values)");
mustFail("D210: a short configured lifetime", "cases", [`${SMC}input.json`], () => editJson(`${SMC}input.json`, (input) => { input.media.signed.ttlMinutes = 10; }), "ttlMinutes above 15");
mustFail("D210: media.field naming a text column", "cases", [`${SMC}input.json`], () => editJson(`${SMC}input.json`, (input) => { input.media.field = "name"; }), "to subject table, with media.field a media column");
mustFail("D210: the case without the peer's URL", "cases", [`${SMC}request.json`], () => editJson(`${SMC}request.json`, (request) => { request.steps.find((st) => st.id === "signed-peer").url = "{{unknown}}"; }), "404-peer");
mustFail("D210: the case without an actor missing media.see", "cases", [`${SMC}case.json`], () => editJson(`${SMC}case.json`, (manifest) => { manifest.actors = manifest.actors.filter((a) => a !== "viewer"); }), "no-url-media-see");
mustFail("D210: a spliced signed cell URL served", "cases", [`${SMC}expected.manager.protocol.json`], () => editJson(`${SMC}expected.manager.protocol.json`, (protocol) => { const ok = protocol.steps.find((st) => st.id === "signed-png"); const i = protocol.steps.findIndex((st) => st.id === "signed-spliced"); protocol.steps[i] = { ...ok, id: "signed-spliced" }; }), "spliced");
mustFail("D210: the case without a spliced cell URL", "cases", [`${SMC}request.json`], () => editJson(`${SMC}request.json`, (request) => { delete request.steps.find((st) => st.id === "signed-spliced").queryFrom; request.steps.find((st) => st.id === "signed-spliced").url = "{{unknown}}"; }), "404-spliced");
mustFail("D210: grants served from one row only", "cases", [`${SMC}request.json`], () => editJson(`${SMC}request.json`, (request) => { request.steps.find((st) => st.id === "signed-html").url = "{{svg}}"; }), "rows-served");
mustFail("D210: a media cell with another key", "cases", [`${SMC}expected.manager.rows.json`], () => editJson(`${SMC}expected.manager.rows.json`, (rows) => { rows.rows[0].cells.photos.v = 2; }), "each row's own media with an ignored signed URL");
mustFail("D210: the media column for an actor without media.see", "cases", [`${SMC}expected.viewer.schema.json`], () => editJson(`${SMC}expected.viewer.schema.json`, (schema) => { const at = schema.columns.findIndex((c) => c.name === "name"); schema.columns.splice(at + 1, 0, { label: "Photos", name: "photos", type: "media" }); }), "a signed media column is in the table exactly");
mustFail("D210: a second media column", "cases", [`${SMC}input.json`], () => editJson(`${SMC}input.json`, (input) => { input.table.columns.push({ label: "Scans", name: "scans", see: "items.photos.view", type: "media" }); }), "a signed table case has one media column");
mustFail("D210: a peer's rows off the schema", "cases", [`${SMC}expected.peer.rows.json`], () => editJson(`${SMC}expected.peer.rows.json`, (rows) => { rows.rows[0].cells.secret = { v: "x" }; }), "secret");
const SMB = "fixtures/access/signed-media-blocks/";
const smbStep = (actor, id, edit) => editJson(`${SMB}expected.${actor}.protocol.json`, (protocol) => edit(protocol.steps.find((st) => st.id === id)));
mustFail("D211: a signed block page without no-store", "cases", [`${SMB}expected.manager.protocol.json`], () => smbStep("manager", "page", (st) => { delete st.headers; }), "Cache-Control: no-store");
mustFail("D211: a signed block URL not ignored", "cases", [`${SMB}expected.manager.protocol.json`], () => smbStep("manager", "page-two", (st) => { st.ignore = []; }), "each with an ignored signed URL");
mustFail("D211: another record's media in the block", "cases", [`${SMB}expected.manager.two.schema.json`], () => editJson(`${SMB}expected.manager.two.schema.json`, (page) => { page.blocks[1].items[0] = { id: 2, mime: "image/png", name: "gamma.png", url: "/media/2" }; }), "the files block with the record's own media");
mustFail("D211: a media block for an actor without media.see", "cases", [`${SMB}expected.viewer.one.schema.json`], () => editJson(`${SMB}expected.viewer.one.schema.json`, (page) => { page.blocks.push({ id: "files", items: [{ id: 1, mime: "image/png", name: "photo.png", url: "/media/1" }], title: "Files", type: "media" }); }), "a page without the files block");
mustFail("D211: a block item with another key", "cases", [`${SMB}expected.manager.one.schema.json`], () => editJson(`${SMB}expected.manager.one.schema.json`, (page) => { page.blocks[1].items[0].size = 10; }), "the files block with the record's own media");
mustFail("D211: an expired signed block URL served", "cases", [`${SMB}expected.manager.protocol.json`], () => editJson(`${SMB}expected.manager.protocol.json`, (protocol) => { const ok = protocol.steps.find((st) => st.id === "signed-png"); const i = protocol.steps.findIndex((st) => st.id === "signed-expired"); protocol.steps[i] = { ...ok, id: "signed-expired" }; }), "(expired)");
mustFail("D211: a spliced signed block URL served", "cases", [`${SMB}expected.manager.protocol.json`], () => editJson(`${SMB}expected.manager.protocol.json`, (protocol) => { const ok = protocol.steps.find((st) => st.id === "signed-png"); const i = protocol.steps.findIndex((st) => st.id === "signed-spliced"); protocol.steps[i] = { ...ok, id: "signed-spliced" }; }), "(spliced)");
mustFail("D211: a second media block", "cases", [`${SMB}input.json`], () => editJson(`${SMB}input.json`, (input) => { input.detail.blocks.push({ id: "scans", title: "Scans", type: "media" }); }), "a signed detail case has one media block");
mustFail("D211: the case without an actor missing media.see", "cases", [`${SMB}case.json`], () => editJson(`${SMB}case.json`, (manifest) => { manifest.actors = manifest.actors.filter((a) => a !== "viewer"); }), "no-url-media-see");
mustFail("D211: grants served from one record only", "cases", [`${SMB}request.json`], () => editJson(`${SMB}request.json`, (request) => { request.steps.find((st) => st.id === "signed-html").url = "{{svg}}"; }), "rows-served");
const DS = "fixtures/access/detail-sections/";
mustFail("D212: a section for an actor who sees none of its columns", "cases", [`${DS}expected.readonly.schema.json`], () => editJson(`${DS}expected.readonly.schema.json`, (page) => { const costs = readJson(`${DS}expected.manager.schema.json`).sections.find((x) => x.id === "costs"); page.sections.push(costs); }), "the detail sections for readonly are");
mustFail("D212: a hidden column's item", "cases", [`${DS}expected.manager.schema.json`], () => editJson(`${DS}expected.manager.schema.json`, (page) => { page.sections[0].items.push({ label: "Internal code", name: "internal_code", value: { v: "AC-001" } }); }), "the detail sections for manager are");
mustFail("D212: an unmasked phone item", "cases", [`${DS}expected.readonly.schema.json`], () => editJson(`${DS}expected.readonly.schema.json`, (page) => { const item = page.sections[0].items.find((x) => x.name === "phone"); item.value = { v: "+380501234567" }; }), "the detail sections for readonly are");
mustFail("D212: the header status over a masked column", "cases", [`${DS}expected.manager.schema.json`], () => editJson(`${DS}expected.manager.schema.json`, (page) => { page.status = { color: "warning", text: "draft" }; }), "the header status for manager is absent");
mustFail("D212: meta for an actor who sees none of it", "cases", [`${DS}expected.readonly.schema.json`], () => editJson(`${DS}expected.readonly.schema.json`, (page) => { page.meta = readJson(`${DS}expected.manager.schema.json`).meta; }), "the header meta for readonly is absent");
mustFail("D212: blocks on a sections page", "cases", [`${DS}expected.admin.schema.json`], () => editJson(`${DS}expected.admin.schema.json`, (page) => { page.blocks = page.sections.map((x) => ({ ...x, type: "fields" })); }), "a sections page carries no blocks");
mustFail("D212: sections as blocks", "cases", [`${DS}expected.admin.schema.json`], () => editJson(`${DS}expected.admin.schema.json`, (page) => { page.blocks = page.sections.map((x) => ({ ...x, type: "fields" })); delete page.sections; }), "the detail sections for admin are");
mustFail("D212: both layouts declared", "cases", [`${DS}input.json`], () => editJson(`${DS}input.json`, (input) => { input.detail.blocks = input.detail.sections.map((x) => ({ ...x, type: "fields" })); }), "detail.blocks and detail.sections are two layouts");
mustFail("D212: an activity block with sections", "cases", [`${DS}input.json`], () => editJson(`${DS}input.json`, (input) => { input.detail.activity = readJson("fixtures/access/detail-activity/input.json").detail.activity; }), "detail.sections carries no activity block");
mustFail("D212: the case without the scope 404", "cases", [`${DS}request.json`, `${DS}expected.admin.protocol.json`, `${DS}expected.manager.protocol.json`, `${DS}expected.readonly.protocol.json`], () => { editJson(`${DS}request.json`, (request) => { request.steps = request.steps.filter((x) => x.id !== "page-outside"); }); for (const a of ["admin", "manager", "readonly"]) editJson(`${DS}expected.${a}.protocol.json`, (protocol) => { protocol.steps = protocol.steps.filter((x) => x.id !== "page-outside"); }); }, "404-scope");
mustFail("D212: detail-sections directory deleted", "cases", ["fixtures/access/detail-sections"], () => { rmSync(at("fixtures/access/detail-sections"), { recursive: true }); }, "detail-sections");
const csKeyed = (id, edit) => editJson(`${CS}expected.admin.protocol.json`, (protocol) => edit(protocol.steps.find((st) => st.id === id)));
mustFail("D213: a keyed load carrying the secret", "cases", [`${CS}expected.admin.protocol.json`], () => csKeyed("open-keyed", (st) => { delete st.bodyFile; st.body = { ...readJson(`${CS}expected.admin.schema.json`), secret: { label: "API key", value: "x" } }; }), "only a create save answers secret");
mustFail("D213: a keyed load with another row's values", "cases", [`${CS}expected.admin.protocol.json`], () => csKeyed("open-keyed", (st) => { delete st.bodyFile; st.body = { ...readJson(`${CS}expected.admin.schema.json`), model: { key: 6 }, values: { name: "Backup key" } }; }), "a keyed load of the secret form answers admin");
mustPass("D213: a keyed load as the row's edit load", "cases", [`${CS}expected.admin.protocol.json`], () => csKeyed("open-keyed", (st) => { delete st.bodyFile; st.body = { ...readJson(`${CS}expected.admin.schema.json`), model: { key: 6, updatedAt: "2026-12-04T12:00:00Z" }, values: { name: "Deploy key" } }; st.ignore = ["/model/updatedAt"]; }));
mustPass("D213: a keyed load of an unknown key as a bare 404", "cases", [`${CS}expected.admin.protocol.json`], () => csKeyed("open-keyed-unknown", (st) => { delete st.bodyFile; delete st.schema; st.status = 404; }));
mustFail("D213: a keyed load with an ignored value", "cases", [`${CS}expected.admin.protocol.json`], () => csKeyed("open-keyed", (st) => { delete st.bodyFile; st.body = { ...readJson(`${CS}expected.admin.schema.json`), model: { key: 6 }, values: { name: "x" } }; st.ignore = ["/values/name"]; }), "a keyed load of the secret form answers admin");
mustFail("D213: a keyed load matched loosely", "cases", [`${CS}expected.admin.protocol.json`], () => csKeyed("open-keyed", (st) => { st.statusIn = [200, 404]; }), "pinned whole");
mustFail("D213: the case without the own keyed load", "cases", [`${CS}request.json`], () => editJson(`${CS}request.json`, (request) => { request.steps.find((st) => st.id === "open-keyed").url = "/_xk/form/api-keys.create?key=1"; }), "load-keyed-own");
mustFail("D213: the case without the peer's keyed load", "cases", [`${CS}request.json`], () => editJson(`${CS}request.json`, (request) => { request.steps.find((st) => st.id === "open-keyed-peer").url = "/_xk/form/api-keys.create?key=1"; }), "load-keyed-peer");
mustFail("D213: the case without an unknown keyed load", "cases", [`${CS}request.json`], () => editJson(`${CS}request.json`, (request) => { request.steps.find((st) => st.id === "open-keyed-unknown").url = "/_xk/form/api-keys.create?key=1"; }), "load-keyed-unknown");
mustFail("D213: readonly served a keyed load", "cases", [`${CS}expected.readonly.protocol.json`], () => editJson(`${CS}expected.readonly.protocol.json`, (protocol) => { const st = protocol.steps.find((x) => x.id === "open-keyed"); st.status = 200; st.body = readJson(`${CS}expected.admin.schema.json`); }), "a bare 403");
const csEdit = (extra) => ({ ...readJson(`${CS}expected.admin.schema.json`), model: { key: 6, updatedAt: "2026-12-04T12:00:00Z" }, values: { name: "Deploy key" }, ...extra });
mustFail("D213: an edit load with another model key", "cases", [`${CS}expected.admin.protocol.json`], () => csKeyed("open-keyed", (st) => { delete st.bodyFile; st.body = csEdit({ model: { key: 6, keyPrefix: "sk_" } }); }), "a keyed load of the secret form answers admin");
mustFail("D213: an edit load with another top-level key", "cases", [`${CS}expected.admin.protocol.json`], () => csKeyed("open-keyed", (st) => { delete st.bodyFile; st.body = csEdit({ description: "ends in 4f2a" }); st.ignore = ["/model/updatedAt"]; }), "a keyed load of the secret form answers admin");
mustFail("D213: an edit load without its schema", "cases", [`${CS}expected.admin.protocol.json`], () => csKeyed("open-keyed", (st) => { delete st.bodyFile; delete st.schema; st.body = csEdit({}); st.ignore = ["/model/updatedAt"]; }), "a keyed load of the secret form answers admin");
mustFail("D213: an edit load whose updatedAt is no instant", "cases", [`${CS}expected.admin.protocol.json`], () => csKeyed("open-keyed", (st) => { delete st.bodyFile; st.body = csEdit({ model: { key: 6, updatedAt: "c2tfbGl2ZQ==" } }); st.ignore = ["/model/updatedAt"]; }), "a keyed load of the secret form answers admin");
mustFail("D213: an edit load of a key with no row", "cases", [`${CS}expected.admin.protocol.json`], () => csKeyed("open-keyed-unknown", (st) => { delete st.bodyFile; st.body = { ...readJson(`${CS}expected.admin.schema.json`), model: { key: 99 }, values: { name: "x" } }; }), "a keyed load of the secret form answers admin");
mustFail("D213: a keyed 404 with a body", "cases", [`${CS}expected.admin.protocol.json`], () => csKeyed("open-keyed-unknown", (st) => { delete st.bodyFile; delete st.schema; st.status = 404; st.body = { message: "x" }; }), "a keyed load of the secret form answers admin");
mustFail("D213: readonly's keyed 403 matched loosely", "cases", [`${CS}expected.readonly.protocol.json`], () => editJson(`${CS}expected.readonly.protocol.json`, (protocol) => { protocol.steps.find((x) => x.id === "open-keyed").headersLike = { "Cache-Control": "no" }; }), "pinned whole");
mustPass("D213: the peer row's edit load", "cases", [`${CS}expected.admin.protocol.json`], () => csKeyed("open-keyed-peer", (st) => { delete st.bodyFile; st.body = { ...readJson(`${CS}expected.admin.schema.json`), model: { key: 3 }, values: { name: "Peer key" } }; }));
mustFail("D213: a keyed load with another parameter", "cases", [`${CS}request.json`], () => editJson(`${CS}request.json`, (request) => { request.steps.find((st) => st.id === "open-keyed").url += "&secret=1"; }), "load-keyed-own");
const maRange = (actor, id, edit) => editJson(`${MA}expected.${actor}.protocol.json`, (protocol) => edit(protocol.steps.find((st) => st.id === id)));
const maAsk = (id, range) => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === id).headers.Range = range; });
mustFail("D214: a served range without its headers", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-png", (st) => { delete st.headers["X-Content-Type-Options"]; }), "statusIn [200,206] and file png with range 0-7");
mustFail("D214: a served range with the wrong part", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-png", (st) => { st.file.range.end = 8; }), "file.range is the range of the step's Range header");
mustFail("D214: a served range with the wrong file", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-png", (st) => { st.file.kind = "text"; }), "statusIn [200,206] and file png with range 0-7");
mustFail("D214: a served range listing Content-Range", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-svg", (st) => { st.headers["Content-Range"] = "bytes 10-19/72"; }), "does not list Content-Range");
mustFail("D214: statusIn 206 without file.range", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-png", (st) => { delete st.file.range; }), "206 is only a served range");
mustFail("D214: a served range pinned as the whole file only", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-png", (st) => { delete st.statusIn; st.status = 200; delete st.file.range; }), "statusIn [200,206] and file png with range 0-7");
mustFail("D214: file.range with status", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-png", (st) => { st.status = 200; }), "or with range on a step with statusIn");
mustFail("D214: two ranges pinned as a part", "cases", [`${MA}request.json`], () => maAsk("range-png", "bytes=0-3,5-7"), "a multi-range is answered with the whole file");
mustFail("D214: an open-ended range pinned as the written part", "cases", [`${MA}request.json`], () => maAsk("range-png", "bytes=0-"), "an open-ended range to the last byte");
mustFail("D214: a suffix range pinned as the written part", "cases", [`${MA}request.json`], () => maAsk("range-png", "bytes=-5"), "the last bytes of a suffix range");
mustFail("D214: file.range not the asked range", "cases", [`${MA}request.json`], () => maAsk("range-png", "bytes=1-7"), "file.range is the range of the step's Range header");
mustFail("D214: an attachment range without its disposition", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-svg", (st) => { delete st.headers["Content-Disposition"]; }), "statusIn [200,206] and file svg-script with range 10-19");
mustFail("D214: a range outside the scope served", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-other-team", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; Object.assign(st, readJson(`${MA}expected.admin.protocol.json`).steps.find((x) => x.id === "range-other-team")); }), "a bare 404");
mustFail("D214: a range without see served", "cases", [`${MA}expected.readonly.protocol.json`], () => maRange("readonly", "range-png", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; Object.assign(st, readJson(`${MA}expected.manager.protocol.json`).steps.find((x) => x.id === "range-png")); }), "a bare 404");
mustFail("D214: a refused range without Content-Range pinned absent", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-other-team", (st) => { delete st.headers["Content-Range"]; }), "Content-Range absent on a Range");
mustFail("D214: a refused range telling the size", "cases", [`${MA}expected.readonly.protocol.json`], () => maRange("readonly", "range-png", (st) => { st.headers["Content-Range"] = "bytes */70"; }), "Content-Range absent on a Range");
mustFail("D214: an unknown id range without Content-Range pinned absent", "cases", [`${MA}expected.readonly.protocol.json`], () => maRange("readonly", "range-unknown", (st) => { delete st.headers["Content-Range"]; }), "Content-Range absent on a Range");
mustFail("D214: an anonymous range without Content-Range pinned absent", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-anonymous", (st) => { delete st.headers["Content-Range"]; }), "Content-Range absent on a Range");
mustFail("D214: a refused range answered 416", "cases", [`${MA}expected.readonly.protocol.json`], () => maRange("readonly", "range-other-team", (st) => { st.status = 416; }), "is 416");
mustFail("D214: the case without a served attachment range", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === "range-svg").url = "/media/1"; request.steps.find((st) => st.id === "range-svg").headers.Range = "bytes=10-19"; }), "range-served-attachment");
mustFail("D214: the case without a range refused for the scope", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === "range-other-team").url = "/media/999"; }), "range-404-scope");
const SOC = "fixtures/auth/valid/profile-social.json";
const LOGINP = "fixtures/auth/valid/login-providers.json";
const SOCR = "fixtures/auth/defs/socialResponse/valid/unlinked.json";
const SOCRL = "fixtures/auth/defs/socialResponse/valid/redirect.json";
const dropRule = (description) => editJson("schema/form.schema.json", (schema) => { schema.allOf = schema.allOf.filter((rule) => !String(rule.description ?? "").startsWith(description)); });
mustFail("D215: providers on another preset", "schema", [LOGINP], () => editJson(LOGINP, (form) => { form.preset = "auth.forgot"; form.id = "auth.forgot"; form.endpoint = "/_xk/auth/forgot"; form.fields = form.fields.filter((f) => f.name === "email"); form.values = { email: "" }; }), "login-providers.json");
mustFail("D215: providers only on auth.login dropped", "schema", ["schema/form.schema.json"], () => dropRule("D215: `providers` only"), "auth/invalid/providers-on-register.json");
mustFail("D215: a provider href to the provider", "schema", [LOGINP], () => editJson(LOGINP, (form) => { form.providers[0].href = "https://accounts.google.com/o/oauth2/v2/auth"; }), "login-providers.json");
mustFail("D215: a provider with a remote image", "schema", [LOGINP], () => editJson(LOGINP, (form) => { form.providers[0].image = "https://example.com/g.png"; }), "login-providers.json");
mustFail("D215: two providers with one id", "schema", [LOGINP], () => editJson(LOGINP, (form) => { form.providers[1].id = "google"; }), "twice; ids are unique (D215)");
mustFail("D215: provider id uniqueness dropped", "schema", ["scripts/lib.mjs"], () => editText("scripts/lib.mjs", (text) => text.replace("if (twice.length > 0) problems.push", "if (false) problems.push")), "auth/invalid/providers-duplicate-id.json");
mustFail("D215: social on another preset", "schema", [SOC], () => editJson(SOC, (form) => { form.preset = "profile.password"; form.id = "profile.password"; }), "profile-social.json");
mustFail("D215: social rule dropped", "schema", ["schema/form.schema.json"], () => dropRule("D215: `social` only"), "auth/invalid/profile-social-without-state.json");
mustFail("D215: profile.social without re-authentication", "schema", [SOC], () => editJson(SOC, (form) => { form.fields = [{ name: "note", type: "text", label: "Note" }]; form.values = { note: "" }; }), "profile-social.json");
mustFail("D215: profile.social under /_xk/auth/", "schema", [SOC], () => editJson(SOC, (form) => { form.endpoint = "/_xk/auth/social"; }), "profile-social.json");
mustFail("D215: a provider subject in the state", "schema", [SOC], () => editJson(SOC, (form) => { form.social.providers[0].subject = "108234567890123456789"; }), "profile-social.json");
mustFail("D215: link offered on a linked provider", "schema", [SOC], () => editJson(SOC, (form) => { form.social.providers[0].actions = ["link"]; }), "profile-social.json");
mustFail("D215: an unlinked provider with an account", "schema", [SOC], () => editJson(SOC, (form) => { form.social.providers[1].account = "@someone"; }), "profile-social.json");
mustFail("D215: two social providers with one id", "schema", [SOC], () => editJson(SOC, (form) => { form.social.providers[1].id = "google"; }), "twice; ids are unique (D215)");
mustFail("D215: profile.social echoes the code", "schema", ["fixtures/auth/valid/profile-social-code-reauth.json"], () => editJson("fixtures/auth/valid/profile-social-code-reauth.json", (form) => { form.values.code = "123456"; }), "two-factor codes are never echoed");
mustFail("D215: a link answer to the provider", "schema", [SOCRL], () => editJson(SOCRL, (answer) => { answer.redirect = "https://oauth.telegram.org/auth"; }), "redirect.json");
mustFail("D215: an unlink answer with a subject", "schema", [SOCR], () => editJson(SOCR, (answer) => { answer.subject = "1"; }), "unlinked.json");
mustFail("D215: a provider href with a query", "schema", [LOGINP], () => editJson(LOGINP, (form) => { form.providers[0].href = "/auth/google/redirect?next=/x"; }), "login-providers.json");
mustFail("D215: a provider href under /_xk/", "schema", [LOGINP], () => editJson(LOGINP, (form) => { form.providers[0].href = "/_xk/auth/logout"; }), "login-providers.json");
mustFail("D215: a blank provider label", "schema", [LOGINP], () => editJson(LOGINP, (form) => { form.providers[0].label = "  "; }), "login-providers.json");
mustFail("D215: nine providers", "schema", [LOGINP], () => editJson(LOGINP, (form) => { form.providers = Array.from({ length: 9 }, (_, i) => ({ id: `p${i}`, label: `P${i}`, href: `/auth/p${i}/redirect` })); }), "login-providers.json");
mustFail("D215: no providers", "schema", [LOGINP], () => editJson(LOGINP, (form) => { form.providers = []; }), "login-providers.json");
mustFail("D215: a provider id with capitals", "schema", [LOGINP], () => editJson(LOGINP, (form) => { form.providers[0].id = "Google"; }), "login-providers.json");
mustFail("D215: the subject as account", "schema", [SOC], () => editJson(SOC, (form) => { form.social.providers[0].account = "108234567890123456789"; }), "account is display text");
mustFail("D215: a token as account", "schema", [SOC], () => editJson(SOC, (form) => { form.social.providers[0].account = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln"; }), "account is display text");
mustFail("D215: unlink offered on an unlinked provider", "schema", [SOC], () => editJson(SOC, (form) => { form.social.providers[1].actions = ["unlink"]; }), "profile-social.json");
mustFail("D215: linkedAt on an unlinked provider", "schema", [SOC], () => editJson(SOC, (form) => { form.social.providers[1].linkedAt = "2026-12-11T10:00:00Z"; }), "profile-social.json");
mustFail("D215: profile.social echoes the password", "schema", [SOC], () => editJson(SOC, (form) => { form.values.current_password = "hunter2"; }), "password values are never echoed");
mustFail("D215: profile.social code echo rule dropped", "schema", ["scripts/lib.mjs"], () => editText("scripts/lib.mjs", (text) => text.replace('"profile.twofactor", "profile.social", "auth.consent", "profile.mcp", "profile.sessions"]', '"profile.twofactor", "auth.consent", "profile.mcp", "profile.sessions"]')), "auth/invalid/profile-social-code-value.json");
mustFail("D215: a link answer with a query", "schema", [SOCRL], () => editJson(SOCRL, (answer) => { answer.redirect = "/auth/telegram/redirect?intent=1"; }), "redirect.json");
mustFail("D215: a link answer under /_xk/", "schema", [SOCRL], () => editJson(SOCRL, (answer) => { answer.redirect = "/_xk/profile/social"; }), "redirect.json");
mustFail("D215: an answer with both keys", "schema", [SOCRL], () => editJson(SOCRL, (answer) => { answer.status = "unlinked"; }), "redirect.json");
const CONS = "fixtures/auth/valid/consent.json";
const PMCP = "fixtures/auth/valid/profile-mcp.json";
const CONSR = "fixtures/auth/defs/consentResponse/valid/approved.json";
const MCPR = "fixtures/auth/defs/mcpResponse/valid/created.json";
mustFail("D241: consent on another preset", "schema", [CONS], () => editJson(CONS, (form) => { form.preset = "auth.login"; form.id = "auth.login"; form.endpoint = "/_xk/auth/login"; }), "consent.json");
mustFail("D241: consent rule dropped", "schema", ["schema/form.schema.json"], () => dropRule("D241: `consent` only"), "auth/invalid/consent-without-state.json");
mustFail("D241: auth.consent under /_xk/profile/", "schema", [CONS], () => editJson(CONS, (form) => { form.endpoint = "/_xk/profile/consent"; }), "consent.json");
mustFail("D241: the OAuth state in props", "schema", [CONS], () => editJson(CONS, (form) => { form.consent.state = "af0ifjsldkj"; }), "consent.json");
mustFail("D241: the PKCE challenge in props", "schema", [CONS], () => editJson(CONS, (form) => { form.consent.client.codeChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"; }), "consent.json");
mustFail("D241: the full redirect URI as the host", "schema", [CONS], () => editJson(CONS, (form) => { form.consent.redirectHost = "https://agent.example.com/cb?x=1"; }), "consent.json");
mustFail("D241: a port on a public redirect host", "schema", [CONS], () => editJson(CONS, (form) => { form.consent.redirectHost = "agent.example.com:8443"; }), "consent.json");
mustFail("D241: a write approval without re-authentication", "schema", [CONS], () => editJson(CONS, (form) => { form.fields = []; form.values = {}; }), "consent.json");
mustFail("D241: re-authentication rule dropped", "schema", ["schema/form.schema.json"], () => editJson("schema/form.schema.json", (schema) => { const then = schema.allOf.find((rule) => String(rule.description ?? "").startsWith("D241: `consent` only")).then; delete then.if; delete then.then; }), "auth/invalid/consent-without-reauth.json");
mustFail("D241: read not allowed", "schema", [CONS], () => editJson(CONS, (form) => { form.consent.levels[0].allowed = false; }), "consent.json");
mustFail("D241: a requested level the actor may not grant", "schema", [CONS], () => editJson(CONS, (form) => { form.consent.requested = "full"; }), "may not grant (D241)");
mustFail("D241: re-authentication for a level the actor may not grant", "schema", [CONS], () => editJson(CONS, (form) => { form.consent.reauth = ["write", "full"]; }), "may not grant (D241)");
mustFail("D241: level checks dropped", "schema", ["scripts/lib.mjs"], () => editText("scripts/lib.mjs", (text) => text.replace("if (typeof consent.requested === \"string\" && !allowed.has(consent.requested)) problems.push", "if (false) problems.push")), "auth/invalid/consent-requested-not-allowed.json");
mustFail("D241: a short request id", "schema", [CONS], () => editJson(CONS, (form) => { form.consent.request = "abc"; }), "consent.json");
mustFail("D241: consent echoes the password", "schema", [CONS], () => editJson(CONS, (form) => { form.values.current_password = "secret"; }), "password values are never echoed");
mustFail("D241: an answer with a fragment", "schema", [CONSR], () => editJson(CONSR, (answer) => { answer.redirect = "https://agent.example.com/cb#code=abc"; }), "approved.json");
mustFail("D241: an answer to a remote http host", "schema", [CONSR], () => editJson(CONSR, (answer) => { answer.redirect = "http://agent.example.com/cb?code=abc"; }), "approved.json");
mustFail("D241: an answer with userinfo", "schema", [CONSR], () => editJson(CONSR, (answer) => { answer.redirect = "https://user@agent.example.com/cb?code=abc"; }), "approved.json");
mustFail("D241: a javascript answer", "schema", [CONSR], () => editJson(CONSR, (answer) => { answer.redirect = "javascript:alert(1)"; }), "approved.json");
mustFail("D242: mcp on another preset", "schema", [PMCP], () => editJson(PMCP, (form) => { form.preset = "profile.password"; form.id = "profile.password"; }), "profile-mcp.json");
mustFail("D242: mcp rule dropped", "schema", ["schema/form.schema.json"], () => dropRule("D242: `mcp` only"), "auth/invalid/profile-mcp-without-state.json");
mustFail("D242: profile.mcp under /_xk/auth/", "schema", [PMCP], () => editJson(PMCP, (form) => { form.endpoint = "/_xk/auth/mcp"; }), "profile-mcp.json");
mustFail("D242: a token secret in the state", "schema", [PMCP], () => editJson(PMCP, (form) => { form.mcp.tokens[0].secret = "xkmcp_pat_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; }), "profile-mcp.json");
mustFail("D242: a prefix that is most of the secret", "schema", [PMCP], () => editJson(PMCP, (form) => { form.mcp.tokens[0].prefix = "xkmcp_pat_Ab12Cd34Ef56Gh78"; }), "profile-mcp.json");
mustFail("D242: a redirect URI on a connection", "schema", [PMCP], () => editJson(PMCP, (form) => { form.mcp.connections[0].redirectUri = "https://agent.example.com/cb"; }), "profile-mcp.json");
mustFail("D242: an MCP URL with a query", "schema", [PMCP], () => editJson(PMCP, (form) => { form.mcp.mcpUrl = "https://admin.example.com/mcp?token=x"; }), "profile-mcp.json");
mustFail("D242: an http MCP URL", "schema", [PMCP], () => editJson(PMCP, (form) => { form.mcp.mcpUrl = "http://admin.example.com/mcp"; }), "profile-mcp.json");
mustFail("D242: two tokens with one id", "schema", [PMCP], () => editJson(PMCP, (form) => { form.mcp.tokens.push({ ...form.mcp.tokens[0], name: "Copy" }); }), "twice; ids are unique (D242)");
mustFail("D242: create offered at the limit", "schema", [PMCP], () => editJson(PMCP, (form) => { form.mcp.limits.tokens = 1; }), "at the token limit (D242)");
mustFail("D242: a token above maxLevel without the level action", "schema", [PMCP], () => editJson(PMCP, (form) => { form.mcp.tokens[0].level = "full"; form.mcp.tokens[0].actions = ["revoke"]; }), "can always lower it (D242)");
mustFail("D242: MCP state checks dropped", "schema", ["scripts/lib.mjs"], () => editText("scripts/lib.mjs", (text) => text.replace("if (twice.length > 0) problems.push(`mcp.", "if (false) problems.push(`mcp.")), "auth/invalid/profile-mcp-duplicate-token-id.json");
mustFail("D242: profile.mcp echoes the password", "schema", [PMCP], () => editJson(PMCP, (form) => { form.values.current_password = "secret"; }), "password values are never echoed");
mustFail("D242: a secret without its token", "schema", [MCPR], () => editJson(MCPR, (answer) => { delete answer.token; }), "created.json");
mustFail("D242: a secret beside a connection", "schema", [MCPR], () => editJson(MCPR, (answer) => { answer.connection = readJson(PMCP).mcp.connections[0]; delete answer.token; }), "created.json");
mustFail("D242: a short secret", "schema", [MCPR], () => editJson(MCPR, (answer) => { answer.secret = "abc"; }), "created.json");
mustFail("D241: a verified loopback redirect", "schema", [CONS], () => editJson(CONS, (form) => { form.consent.redirectHost = "127.0.0.1:53682"; }), "loopback is never verified");
mustFail("D241: loopbackOnly with a public redirect host", "schema", [CONS], () => editJson(CONS, (form) => { form.consent.loopbackOnly = true; form.consent.client.verified = false; }), "loopbackOnly with a public redirect host");
mustFail("D241: a bidirectional override in the client name", "schema", [CONS], () => editJson(CONS, (form) => { form.consent.client.name = "Acme ‮Assistant"; }), "consent.json");
mustFail("D241: a Unicode client host", "schema", [CONS], () => editJson(CONS, (form) => { form.consent.client.clientHost = "аgent.example.com"; }), "consent.json");
mustFail("D241: an https answer with a port", "schema", [CONSR], () => editJson(CONSR, (answer) => { answer.redirect = "https://agent.example.com:8443/cb?code=abc"; }), "approved.json");
mustFail("D242: a connection above maxLevel without the level action", "schema", [PMCP], () => editJson(PMCP, (form) => { form.mcp.connections[0].level = "full"; form.mcp.connections[0].actions = ["revoke"]; }), "can always lower it (D242)");
mustFail("D242: create at maxLevel none", "schema", [PMCP], () => editJson(PMCP, (form) => { form.mcp.maxLevel = "none"; form.mcp.tokens[0].actions = ["revoke"]; form.mcp.connections[0].actions = ["revoke"]; }), "create at maxLevel none (D242)");
mustFail("D242: a password re-authentication without its input", "schema", [PMCP], () => editJson(PMCP, (form) => { form.fields = []; form.values = {}; }), "has no current-password input (D242)");
mustFail("D242: a code re-authentication without its field", "schema", [PMCP], () => editJson(PMCP, (form) => { form.mcp.reauth = "code"; }), "has no code field (D242)");
mustFail("D242: a prefix without the fixed part", "schema", [PMCP], () => editJson(PMCP, (form) => { form.mcp.tokens[0].prefix = "Ab12Cd34"; }), "profile-mcp.json");
mustFail("D242: a secret of another token", "schema", [MCPR], () => editJson(MCPR, (answer) => { answer.secret = "xkmcp_pat_Zz99x9Fq3LmN0pQrS7tUvWyZ2aBcDeFgHiJkLmNoPqRsTuV"; }), "does not start with its token's prefix (D242)");
mustFail("D242: the prefix check dropped", "schema", ["scripts/lib.mjs"], () => editText("scripts/lib.mjs", (text) => text.replace("return answer.secret.startsWith(answer.token.prefix) ? [] :", "return true ? [] :")), "mcpResponse/invalid/secret-other-prefix.json");
const PSES = "fixtures/auth/valid/profile-sessions.json";
mustFail("D254: sessions rule dropped", "schema", ["schema/form.schema.json"], () => dropRule("D254: `sessions` only"), "auth/invalid/profile-sessions-without-state.json");
mustFail("D254: a session id beside a sign-in", "schema", [PSES], () => editJson(PSES, (form) => { form.sessions.items[1].sessionId = "x"; }), "profile-sessions.json");
mustFail("D254: an id as long as a session id accepted", "schema", ["schema/form.schema.json"], () => editJson("schema/form.schema.json", (schema) => { schema.$defs.signIn.properties.id.maxLength = 64; }), "auth/invalid/profile-sessions-id-session-length.json");
mustFail("D254: a user agent as the browser accepted", "schema", ["schema/form.schema.json"], () => editJson("schema/form.schema.json", (schema) => { delete schema.$defs.signInClient.properties.browser.pattern; }), "auth/invalid/profile-sessions-user-agent-as-browser.json");
mustFail("D254: the current sign-in check dropped", "schema", ["scripts/lib.mjs"], () => editText("scripts/lib.mjs", (text) => text.replace("if (items.filter((item) => item?.current === true).length !== 1 || items[0]?.current !== true)", "if (false)")), "auth/invalid/profile-sessions-current-not-first.json");
mustFail("D254: the end action check dropped", "schema", ["scripts/lib.mjs"], () => editText("scripts/lib.mjs", (text) => text.replace("if (offersEnd === (item?.current === true))", "if (false)")), "auth/invalid/profile-sessions-current-with-end.json");
mustFail("D254: the id check dropped", "schema", ["scripts/lib.mjs"], () => editText("scripts/lib.mjs", (text) => text.replace("if (again.length > 0)", "if (false)")), "auth/invalid/profile-sessions-duplicate-id.json");
mustFail("D254: more beside a short list accepted", "schema", ["scripts/lib.mjs"], () => editText("scripts/lib.mjs", (text) => text.replace("if (sessions.more !== undefined && items.length < 50)", "if (false)")), "auth/invalid/profile-sessions-more-below-limit.json");
mustFail("D254: the re-authentication check dropped", "schema", ["scripts/lib.mjs"], () => editText("scripts/lib.mjs", (text) => text.replace('if (code !== (sessions.reauth === "code") || password !== (sessions.reauth === "password"))', "if (false)")), "auth/invalid/profile-sessions-reauth-without-field.json");
mustFail("D254: the code echo rule dropped", "schema", ["scripts/lib.mjs"], () => editText("scripts/lib.mjs", (text) => text.replace('"profile.mcp", "profile.sessions"]);', '"profile.mcp"]);')), "auth/invalid/profile-sessions-code-value.json");
mustFail("D255: a remembered flag instead of its end", "schema", ["schema/form.schema.json"], () => editJson("schema/form.schema.json", (schema) => { schema.$defs.signIn.properties.rememberedUntil = {}; }), "auth/invalid/profile-sessions-remembered-flag.json");
mustFail("D256: an auth.browser page posting elsewhere accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("if (form.endpoint !== \"/_xk/auth/browser\")", "if (false)"));
}, "expected invalid, but passed: auth/invalid/browser-other-endpoint.json");
mustFail("D256: an auth.browser page with an account identifier accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("fields.length !== code.length + trust.length", "false"));
}, "expected invalid, but passed: auth/invalid/browser-with-email.json");
mustFail("D256: an auth.browser page without a code accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("code.length === 1 ? code[0] : undefined", 'code[0] ?? { type: "text", autocomplete: "one-time-code", required: true }'));
}, "expected invalid, but passed: auth/invalid/browser-without-code.json");
mustFail("D256: a code input too short for the operator's pass accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace(" || only.maxLength < 16", ""));
}, "expected invalid, but passed: auth/invalid/browser-short-code.json");
mustFail("D256: a code input without one-time-code accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace("only.type !== \"text\" || only.autocomplete !== \"one-time-code\"", "only.type !== \"text\""));
}, "expected invalid, but passed: auth/invalid/browser-without-autocomplete.json");
mustFail("D256: a masked code input accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace(" || ![\"text\", undefined].includes(only.inputType)", ""));
}, "expected invalid, but passed: auth/invalid/browser-password-code.json");
mustFail("D256: a text field for trust accepted", "schema", ["scripts/lib.mjs"], () => {
  const text = readFileSync(at("scripts/lib.mjs"), "utf8");
  writeFileSync(at("scripts/lib.mjs"), text.replace(" || trust.some((field) => field.type !== \"boolean\")", ""));
}, "expected invalid, but passed: auth/invalid/browser-trust-text.json");
mustFail("D256: a resend answer that tells a limit", "schema", ["schema/auth.schema.json"], () => editJson("schema/auth.schema.json", (schema) => { schema.$defs.browserResponse.properties.status = {}; }), "auth/defs/browserResponse/invalid/limited.json");
mustFail("D254: an answer that counts sign-ins", "schema", ["fixtures/auth/defs/sessionsResponse/valid/ended.json"], () => editJson("fixtures/auth/defs/sessionsResponse/valid/ended.json", (answer) => { answer.count = 2; }), "ended.json");
mustFail("D212: a section named like a declared widget", "cases", [`${DS}input.json`, `${DS}expected.readonly.schema.json`], () => { editJson(`${DS}input.json`, (input) => { input.detail.widgets = readJson("fixtures/access/detail-widget-reorder/input.json").detail.widgets.map((w) => ({ ...w, id: "leak" })); }); editJson(`${DS}expected.readonly.schema.json`, (page) => { page.sections.push({ id: "leak", items: [{ label: "Cost", name: "cost_amount", value: { v: "12.50" } }] }); }); }, "the detail sections for readonly are");
mustFail("D212: undeclared widgets on a sections page", "cases", [`${DS}expected.readonly.schema.json`], () => editJson(`${DS}expected.readonly.schema.json`, (page) => { page.widgets = [{ id: "secret", title: "Secret", type: "stat", value: "12.50" }]; }), "carries no widgets");
mustFail("D212: a section description", "cases", [`${DS}expected.readonly.schema.json`], () => editJson(`${DS}expected.readonly.schema.json`, (page) => { page.sections[0].description = "code AC-002"; }), "a section carries no description");
mustFail("D212: sections on a blocks page", "cases", [`${DB}expected.readonly.schema.json`], () => editJson(`${DB}expected.readonly.schema.json`, (page) => { page.sections = []; }), "a blocks page carries no sections");
mustFail("D212: the header status without its see", "cases", [`${DS}expected.readonly.schema.json`], () => editJson(`${DS}expected.readonly.schema.json`, (page) => { page.status = { color: "warning", text: "draft" }; }), "the header status for readonly is absent");
mustFail("D212: a typed section", "cases", [`${DS}expected.admin.schema.json`], () => editJson(`${DS}expected.admin.schema.json`, (page) => { page.sections[0].type = "fields"; }), "the detail sections for admin are");
mustFail("D212: further activity blocks with sections", "cases", [`${DS}input.json`], () => editJson(`${DS}input.json`, (input) => { input.detail.activities = [readJson("fixtures/access/detail-activity/input.json").detail.activity]; }), "detail.sections carries no activity block");
mustFail("D212: the case without status", "cases", [`${DS}input.json`], () => editJson(`${DS}input.json`, (input) => { delete input.detail.status; }), "declares sections, status and meta");
mustFail("D211: a tampered signed block URL served", "cases", [`${SMB}expected.manager.protocol.json`], () => editJson(`${SMB}expected.manager.protocol.json`, (protocol) => { const ok = protocol.steps.find((st) => st.id === "signed-png"); const i = protocol.steps.findIndex((st) => st.id === "signed-values"); protocol.steps[i] = { ...ok, id: "signed-values" }; }), "(values)");
mustFail("D211: a short configured lifetime", "cases", [`${SMB}input.json`], () => editJson(`${SMB}input.json`, (input) => { input.media.signed.ttlMinutes = 10; }), "ttlMinutes above 15");
mustFail("D211: media.field naming a fields block", "cases", [`${SMB}input.json`], () => editJson(`${SMB}input.json`, (input) => { input.media.field = "facts"; }), "to subject detail, with media.field a media block");
mustFail("D211: the case without the peer's URL", "cases", [`${SMB}request.json`], () => editJson(`${SMB}request.json`, (request) => { request.steps.find((st) => st.id === "signed-peer").url = "{{unknown}}"; }), "404-peer");
mustFail("D211: a media block for an actor without the block's see", "cases", [`${SMB}expected.readonly.one.schema.json`], () => editJson(`${SMB}expected.readonly.one.schema.json`, (page) => { page.blocks.push({ id: "files", items: [{ id: 1, mime: "image/png", name: "photo.png", url: "/media/1" }], title: "Files", type: "media" }); }), "a page without the files block");
mustFail("D211: the case without an actor missing the block's see", "cases", [`${SMB}case.json`], () => editJson(`${SMB}case.json`, (manifest) => { manifest.actors = manifest.actors.filter((a) => a !== "readonly"); }), "no-url-field-see");
mustFail("D211: the peer's page without no-store", "cases", [`${SMB}expected.manager.protocol.json`], () => smbStep("manager", "peer-page", (st) => { delete st.headers; }), "Cache-Control: no-store");
mustFail("D211: an empty media block", "cases", [`${SMB}expected.manager.empty.schema.json`], () => editJson(`${SMB}expected.manager.empty.schema.json`, (page) => { page.blocks.push({ id: "files", items: [], title: "Files", type: "media" }); }), "no block for a record without media");
mustFail("D211: the case without the page outside the scope", "cases", [`${SMB}request.json`], () => editJson(`${SMB}request.json`, (request) => { request.steps.find((st) => st.id === "page-outside").url = "/items/2"; }), "page-404-scope");
mustFail("D211: the case without a page without media", "cases", [`${SMB}request.json`], () => editJson(`${SMB}request.json`, (request) => { request.steps.find((st) => st.id === "page-empty").url = "/items/3"; }), "block-empty");
mustFail("D209: the case without a term only a masked column matches", "cases", [`${MSB}request.json`, `${MSB}expected.admin.search.rows.json`, `${MSB}expected.manager.search.rows.json`, `${MSB}expected.readonly.search.rows.json`], () => { editJson(`${MSB}request.json`, (request) => { request.steps.find((st) => st.id === "search").url = "/items?search=Alpha"; }); for (const a of ["admin", "manager", "readonly"]) editJson(`${MSB}expected.${a}.search.rows.json`, (rows) => { rows.meta.search.term = "Alpha"; }); }, "search-term");
for (const name of ["kind", "tier"]) mustFail(`D206: the ${name} column dropped`, "cases", DB_TOUCHED, () => dbDropDetails(name), "the detail blocks case pins every outcome across its actors");

mustFail("D216: a refused range past the end answered 416", "cases", [`${MA}expected.readonly.protocol.json`], () => maRange("readonly", "range-past-png", (st) => { st.status = 416; }), "is 416");
mustFail("D216: a refused range past the end telling the size", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-past-other-team", (st) => { st.headers["Content-Range"] = "bytes */70"; }), "Content-Range absent on a Range");
mustFail("D216: an unknown id past the end without Content-Range pinned absent", "cases", [`${MA}expected.admin.protocol.json`], () => maRange("admin", "range-past-unknown", (st) => { delete st.headers["Content-Range"]; }), "Content-Range absent on a Range");
mustFail("D216: a served range past the end pinned as a part", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-past-png", (st) => { st.statusIn = [200, 206]; }), "for a range past the end");
mustFail("D216: a served range past the end without file.range", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-past-png", (st) => { delete st.file.range; }), "416 is only a served range past the end");
mustFail("D216: 416 on a range inside the file", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-png", (st) => { st.statusIn = [200, 416]; }), "416 is only a served range past the end");
mustFail("D216: a served range past the end listing Content-Range", "cases", [`${MA}expected.admin.protocol.json`], () => maRange("admin", "range-past-other-team", (st) => { st.headers["Content-Range"] = "bytes */70"; }), "does not list Content-Range");
mustFail("D216: a served range past the end without its headers", "cases", [`${MA}expected.admin.protocol.json`], () => maRange("admin", "range-past-png", (st) => { delete st.headers["X-Content-Type-Options"]; }), "416 no body with Content-Range: bytes */70");
mustFail("D216: file.range past the end not the asked range", "cases", [`${MA}request.json`], () => maAsk("range-past-png", "bytes=1000-1019"), "file.range is the range of the step's Range header");
mustFail("D216: the case without a served range past the end", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === "range-past-png").url = "/media/999"; }), "range-past-served");
mustFail("D216: the case without a range past the end refused for the scope", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === "range-past-other-team").url = "/media/1"; }), "range-past-404-scope");
mustFail("D216: the case without a range past the end of an unknown id", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === "range-past-unknown").url = "/media/1"; }), "range-past-404-unknown");
mustFail("D216: the case without a range past the end refused for see", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === "range-past-png").url = "/media/999"; }), "range-past-404-see");
mustFail("D216: statusIn without 416 in the protocol schema", "schema", [`${MA}expected.manager.protocol.json`, "schema/case-protocol.schema.json"], () => editText("schema/case-protocol.schema.json", (text) => text.replace("              400,\n              416,", "              400,")), "expected.manager.protocol.json");
mustFail("D218: a served tail pinned as unsatisfiable", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-tail-png", (st) => { st.statusIn = [200, 416]; }), "statusIn [200,206] and file png with range 60-1000");
mustFail("D218: a served reversed range pinned as a part", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-reversed-png", (st) => { st.statusIn = [200, 206]; }), "for a range past the end (D216) or reversed (D218)");
mustFail("D218: a served tail without its headers", "cases", [`${MA}expected.admin.protocol.json`], () => maRange("admin", "range-tail-png", (st) => { delete st.headers["X-Content-Type-Options"]; }), "Content-Range: bytes 60-69/70 (D218");
mustFail("D218: a served reversed range without its headers", "cases", [`${MA}expected.admin.protocol.json`], () => maRange("admin", "range-reversed-png", (st) => { delete st.headers["X-Content-Type-Options"]; }), "file png with range 9-0");
mustFail("D218: a refused reversed range answered 416", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-reversed-other-team", (st) => { st.status = 416; }), "is 416");
mustFail("D218: a refused tail telling the size", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-tail-other-team", (st) => { st.headers["Content-Range"] = "bytes 60-69/70"; }), "Content-Range absent on a Range");
mustFail("D218: file.range not the asked tail", "cases", [`${MA}request.json`], () => maAsk("range-tail-png", "bytes=60-999"), "file.range is the range of the step's Range header");
mustFail("D218: the case without a served tail", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === "range-tail-png").url = "/media/999"; }), "range-tail-served");
mustFail("D218: the case without a served reversed range", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === "range-reversed-png").url = "/media/999"; }), "range-reversed-served");
mustFail("D218: the case without a tail refused for the scope", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === "range-tail-other-team").url = "/media/999"; }), "range-tail-404-scope");
mustFail("D218: the case without a reversed range refused for the scope", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === "range-reversed-other-team").url = "/media/999"; }), "range-reversed-404-scope");
mustFail("D218: the case without a tail refused for see", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === "range-tail-png").url = "/media/999"; }), "range-tail-404-see");
mustFail("D218: the case without a reversed range refused for see", "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === "range-reversed-png").url = "/media/999"; }), "range-reversed-404-see");
mustFail("D218: a reversed range starting past the end", "cases", MA_ALL, () => { maAsk("range-reversed-png", "bytes=1000-9"); for (const f of MA_ALL.filter((x) => x.endsWith("protocol.json"))) editJson(f, (protocol) => { const st = protocol.steps.find((x) => x.id === "range-reversed-png"); if (st.file) st.file.range = { end: 9, start: 1000 }; }); }, "range-reversed-served");
const d217Files = (dir) => [`${dir}request.json`, `${dir}expected.manager.protocol.json`, `${dir}expected.readonly.protocol.json`];
const d217Drop = (dir, id) => () => { for (const file of d217Files(dir)) editJson(file, (doc) => { doc.steps = doc.steps.filter((s) => s.id !== id); }); };
const d217Step = (dir, id, edit) => editJson(`${dir}expected.manager.protocol.json`, (protocol) => edit(protocol.steps.find((st) => st.id === id)));
mustFail("D217: a served signed range without Referrer-Policy", "cases", [`${SM}expected.manager.protocol.json`], () => d217Step(SM, "range-png", (st) => { delete st.headers["Referrer-Policy"]; }), "plus Referrer-Policy: no-referrer, statusIn [200,206] and file png with range 0-9");
mustFail("D217: a served signed range with the svg disposition dropped", "cases", [`${SM}expected.manager.protocol.json`], () => d217Step(SM, "range-svg", (st) => { delete st.headers["Content-Disposition"]; }), "statusIn [200,206] and file svg-script with range 0-9");
mustFail("D217: a signed range past the end pinned as a part", "cases", [`${SM}expected.manager.protocol.json`], () => d217Step(SM, "range-past-png", (st) => { st.statusIn = [200, 206]; }), "statusIn [200,416] and file png with range 1000-1009 (D217)");
mustFail("D217: a served signed range pinned as a refusal", "cases", [`${SM}expected.manager.protocol.json`], () => d217Step(SM, "range-png", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 404; st.headers = { "Cache-Control": "no-store", "Content-Range": null }; }), "plus Referrer-Policy: no-referrer");
mustFail("D217: a redirect-mode range answered with the bytes", "cases", [`${SR}expected.manager.protocol.json`], () => d217Step(SR, "range-png", (st) => { delete st.status; delete st.temporaryLocation; st.statusIn = [200, 206]; st.file = { kind: "png", range: { end: 9, start: 0 } }; }), "the same 302 as without the Range");
mustFail("D217: a redirect-mode range without Content-Range pinned absent", "cases", [`${SR}expected.manager.protocol.json`], () => d217Step(SR, "range-png", (st) => { delete st.headers["Content-Range"]; }), "Content-Range pinned absent");
mustFail("D217: a served signed range as another actor", "cases", [`${SM}request.json`], () => editJson(`${SM}request.json`, (request) => { request.steps.find((st) => st.id === "range-png").as = "peer"; }), "HEAD and Range steps are the actor's own");
mustFail("D217: the signed case without a served inline range", "cases", d217Files(SM), d217Drop(SM, "range-png"), "range-served-inline");
mustFail("D217: the signed case without a served attachment range", "cases", d217Files(SM), d217Drop(SM, "range-svg"), "range-served-attachment");
mustFail("D217: the signed case without a range past the end", "cases", d217Files(SM), d217Drop(SM, "range-past-png"), "range-past-served");
mustFail("D217: the redirect case without a range", "cases", d217Files(SR), d217Drop(SR, "range-png"), "range-302");
mustFail("D217: a ranged refusal telling the size", "cases", [`${SM}expected.manager.protocol.json`], () => d217Step(SM, "range-truncate", (st) => { st.headers["Content-Range"] = "bytes */70"; }), "Content-Range pinned absent (truncate, D217)");
mustFail("D217: a ranged refusal without Content-Range pinned absent", "cases", [`${SR}expected.manager.protocol.json`], () => d217Step(SR, "range-expired", (st) => { delete st.headers["Content-Range"]; }), "Content-Range pinned absent (expired, D217)");
mustFail("D217: the signed case without an expired range", "cases", d217Files(SM), d217Drop(SM, "range-expired"), "range-404-expired");
mustFail("D217: the signed case without a range of another session", "cases", d217Files(SM), d217Drop(SM, "range-new-session"), "range-404-session");
mustFail("D217: the signed case without a range after the move", "cases", d217Files(SM), d217Drop(SM, "range-moved"), "range-404-revoked-scope");
mustFail("D217: the signed case without a range after losing see", "cases", d217Files(SM), d217Drop(SM, "range-stripped"), "range-404-revoked-see");
mustFail("D217: the signed case without a refused range past the end", "cases", d217Files(SM), d217Drop(SM, "range-past-truncate"), "range-past-404");
mustFail("D217: the redirect case without a refused range past the end", "cases", d217Files(SR), d217Drop(SR, "range-past-truncate"), "range-past-404");
mustFail("D217: a ranged expired step standing in for the plain one", "cases", d217Files(SM), d217Drop(SM, "signed-expired"), "404-expired");
mustFail("D217: a served signed range after an access change", "cases", [`${SM}request.json`], () => editJson(`${SM}request.json`, (request) => { request.steps.find((st) => st.id === "range-png").becomes = "kept"; }), "sent before any access change (D217)");
mustFail("D217: a redirect-mode range without Referrer-Policy", "cases", [`${SR}expected.manager.protocol.json`], () => d217Step(SR, "range-png", (st) => { delete st.headers["Referrer-Policy"]; }), "the same 302 as without the Range");
mustFail("D217: a redirect-mode range with a longer storage URL", "cases", [`${SR}expected.manager.protocol.json`], () => d217Step(SR, "range-png", (st) => { st.temporaryLocation.maxSeconds += 1; }), "the same 302 as without the Range");

// D219: the D218 shapes on a signed URL.
const d219Ask = (id, range) => editJson(`${SM}request.json`, (request) => { request.steps.find((st) => st.id === id).headers.Range = range; });
mustFail("D219: a served signed tail pinned as unsatisfiable", "cases", [`${SM}expected.manager.protocol.json`], () => d217Step(SM, "range-tail-png", (st) => { st.statusIn = [200, 416]; }), "file png with range 60-1000 (D217), a range running past the end of the file (D219)");
mustFail("D219: a served signed reversed range pinned as a part", "cases", [`${SM}expected.manager.protocol.json`], () => d217Step(SM, "range-reversed-png", (st) => { st.statusIn = [200, 206]; }), "file png with range 9-0 (D217), a reversed range answered as one past the end (D219)");
mustFail("D219: a served signed tail without Referrer-Policy", "cases", [`${SM}expected.manager.protocol.json`], () => d217Step(SM, "range-tail-png", (st) => { delete st.headers["Referrer-Policy"]; }), "file png with range 60-1000 (D217)");
mustFail("D219: a served signed reversed range as a refusal", "cases", [`${SM}expected.manager.protocol.json`], () => d217Step(SM, "range-reversed-png", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 404; st.headers = { "Cache-Control": "no-store", "Content-Range": null }; }), "file png with range 9-0 (D217)");
mustFail("D219: a signed reversed range starting past the end", "cases", [`${SM}request.json`], () => d219Ask("range-reversed-png", "bytes=1000-9"), "reversed with a start inside it");
mustFail("D219: a refused signed tail telling the size", "cases", [`${SM}expected.manager.protocol.json`], () => d217Step(SM, "range-tail-truncate", (st) => { st.headers["Content-Range"] = "bytes */70"; }), "Content-Range pinned absent (truncate, D217)");
mustFail("D219: a refused signed reversed range answered 416", "cases", [`${SM}expected.manager.protocol.json`], () => d217Step(SM, "range-reversed-truncate", (st) => { st.status = 416; }), "Content-Range pinned absent (truncate, D217)");
mustFail("D219: the signed case without a served tail", "cases", d217Files(SM), d217Drop(SM, "range-tail-png"), "range-tail-served");
mustFail("D219: the signed case without a served reversed range", "cases", d217Files(SM), d217Drop(SM, "range-reversed-png"), "range-reversed-served");
mustFail("D219: the signed case without a refused tail", "cases", d217Files(SM), d217Drop(SM, "range-tail-truncate"), "range-tail-404");
mustFail("D219: the signed case without a refused reversed range", "cases", d217Files(SM), d217Drop(SM, "range-reversed-truncate"), "range-reversed-404");
mustFail("D219: a refused tail standing in for the plain truncated refusal", "cases", d217Files(SM), d217Drop(SM, "range-truncate"), 'missing ["range-404"]');
mustFail("D219: a reversed range past the end standing in for the plain truncated refusal", "cases", [`${SM}request.json`], () => d219Ask("range-truncate", "bytes=1000-9"), 'missing ["range-404"]');
mustFail("D219: a tail standing in for the expired ranged refusal", "cases", [`${SM}request.json`], () => d219Ask("range-expired", "bytes=60-1000"), "range-404-expired");
mustFail("D219: a tail refused on another cause standing in for the altered one", "cases", d217Files(SM), () => { d217Drop(SM, "range-tail-truncate")(); d219Ask("range-expired", "bytes=60-1000"); }, "range-tail-404");
mustFail("D219: a refused signed tail answered with a part", "cases", [`${SM}expected.manager.protocol.json`], () => d217Step(SM, "range-tail-truncate", (st) => { delete st.status; st.statusIn = [200, 206]; st.file = { kind: "png", range: { end: 1000, start: 60 } }; }), "Content-Range pinned absent (truncate, D217)");

// D220: suffix, open-ended and multi-range requests and If-Range on the media endpoint.
mustFail("D220: a served suffix range with the written numbers", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-suffix-png", (st) => { st.file.range = { end: 9, start: 0 }; }), "the last bytes of a suffix range");
mustFail("D220: a served open-ended range pinned as unsatisfiable", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-open-png", (st) => { st.statusIn = [200, 416]; }), "an open-ended range to the last byte");
mustFail("D220: a served suffix range without its headers", "cases", [`${MA}expected.admin.protocol.json`], () => maRange("admin", "range-suffix-other-team", (st) => { delete st.headers["X-Content-Type-Options"]; }), "the last bytes of a suffix range");
mustFail("D220: a served multi-range answered with a part", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-multi-png", (st) => { delete st.status; st.statusIn = [200, 206]; st.file.range = { end: 1, start: 0 }; delete st.headers["Content-Range"]; }), "a multi-range is answered with the whole file");
mustFail("D220: a served If-Range answered with a part", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-if-range-png", (st) => { delete st.status; st.statusIn = [200, 206]; st.file.range = { end: 9, start: 0 }; delete st.headers["Content-Range"]; }), "never with If-Range (D220)");
mustFail("D220: a whole-file If-Range answer without Content-Range pinned absent", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-if-range-png", (st) => { delete st.headers["Content-Range"]; }), "an If-Range never matches a media answer");
mustFail("D220: a whole-file multi-range answer with another file", "cases", [`${MA}expected.admin.protocol.json`], () => maRange("admin", "range-multi-other-team", (st) => { st.file.kind = "text"; }), "a multi-range is answered with the whole file");
mustFail("D220: a refused suffix range telling the size", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-suffix-other-team", (st) => { st.headers["Content-Range"] = "bytes */70"; }), "Content-Range absent on a Range");
mustFail("D220: a refused multi-range served whole", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-multi-other-team", (st) => { delete st.status; Object.assign(st, { file: { kind: "png" }, status: 200 }); }), "a bare 404");
mustFail("D220: a refused If-Range answered 416", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-if-range-other-team", (st) => { st.status = 416; }), "a bare 404");
for (const shape of ["suffix", "open", "multi", "if-range"]) {
  mustFail(`D220: the case without a served ${shape} request`, "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === `range-${shape}-png`).url = "/media/999"; }), `range-${shape}-served`);
  mustFail(`D220: the case without a ${shape} request refused for the scope`, "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === `range-${shape}-other-team`).url = "/media/999"; }), `range-${shape}-404-scope`);
}
mustFail("D220: a shaped refusal standing in for the plain ranged refusal", "cases", MA_ALL, maDrop("range-other-team"), '"range-404-scope"');
mustFail("D220: a multi-range of one range", "cases", [`${MA}request.json`], () => maAsk("range-multi-png", "bytes=0-1"), "file png with range 0-1");
mustFail("D220: a whole-file If-Range answer without ETag pinned absent", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-if-range-png", (st) => { delete st.headers.ETag; }), "ETag and Last-Modified pinned absent");
mustFail("D220: a whole-file If-Range answer with a Last-Modified", "cases", [`${MA}expected.admin.protocol.json`], () => maRange("admin", "range-if-range-other-team", (st) => { st.headers["Last-Modified"] = "Thu, 01 Jan 2026 00:00:00 GMT"; }), "ETag and Last-Modified pinned absent");
mustFail("D220: a whole-file multi-range answer telling a Content-Range", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-multi-png", (st) => { st.headers["Content-Range"] = "bytes 0-3/70"; }), "a multi-range is answered with the whole file");
mustPass("D220: a multi-range with spaces is still a multi-range", "cases", [`${MA}request.json`], () => maAsk("range-multi-png", "bytes=0-1, 4-5"));
mustFail("D220: a suffix of zero bytes", "cases", [`${MA}request.json`], () => maAsk("range-suffix-png", "bytes=-0"), "bytes=-0 and an open-ended range from the end on are not modelled");
mustFail("D220: an open-ended range from the end of the file", "cases", [`${MA}request.json`], () => maAsk("range-open-png", "bytes=70-"), "bytes=-0 and an open-ended range from the end on are not modelled");
mustFail("D220: a suffix longer than the file pinned as written", "cases", [`${MA}request.json`], () => maAsk("range-suffix-png", "bytes=-100"), "file png with range 0-69");
mustFail("D220: a refused open-ended range served", "cases", [`${MA}expected.manager.protocol.json`], () => maRange("manager", "range-open-other-team", (st) => { delete st.status; Object.assign(st, { file: { kind: "png", range: { end: 69, start: 60 } }, statusIn: [200, 206] }); }), "a bare 404");
for (const shape of ["suffix", "open", "multi", "if-range"]) {
  mustFail(`D220: the case without a ${shape} request refused for see`, "cases", [`${MA}request.json`], () => editJson(`${MA}request.json`, (request) => { request.steps.find((st) => st.id === `range-${shape}-png`).url = "/media/999"; }), `range-${shape}-404-see`);
}
mustFail("D220: a suffix range on a signed URL standing in for the plain ranged refusal", "cases", [`${SM}request.json`], () => { for (const id of ["range-expired", "range-truncate", "range-new-session", "range-moved", "range-stripped"]) d219Ask(id, "bytes=-5"); }, '"range-404"');

// D221: the D220 forms on a signed URL.
const SMF = [`${SM}expected.manager.protocol.json`];
mustFail("D221: a served signed suffix with the written numbers", "cases", SMF, () => d217Step(SM, "range-suffix-png", (st) => { st.file.range = { end: 9, start: 0 }; }), "(D221: the last bytes of a suffix range, on a signed URL)");
mustFail("D221: a served signed open-ended range pinned as unsatisfiable", "cases", SMF, () => d217Step(SM, "range-open-png", (st) => { st.statusIn = [200, 416]; }), "(D221: an open-ended range to the last byte, on a signed URL)");
mustFail("D221: a served signed suffix without Referrer-Policy", "cases", SMF, () => d217Step(SM, "range-suffix-png", (st) => { delete st.headers["Referrer-Policy"]; }), "(D221: the last bytes of a suffix range, on a signed URL)");
mustFail("D221: a served signed multi-range answered with a part (the file.range lint)", "cases", SMF, () => d217Step(SM, "range-multi-png", (st) => { delete st.status; st.statusIn = [200, 206]; st.file.range = { end: 1, start: 0 }; delete st.headers["Content-Range"]; }), "file.range is the range of the step's Range header");
mustFail("D221: a served signed multi-range answered 206 with the whole file", "cases", SMF, () => d217Step(SM, "range-multi-png", (st) => { st.status = 206; }), "(D221: a multi-range is answered with the whole file, on a signed URL)");
mustFail("D221: a served signed multi-range telling a Content-Range", "cases", SMF, () => d217Step(SM, "range-multi-png", (st) => { st.headers["Content-Range"] = "bytes 0-1/70"; }), "(D221: a multi-range is answered with the whole file, on a signed URL)");
mustFail("D221: a served signed If-Range without ETag pinned absent", "cases", SMF, () => d217Step(SM, "range-if-range-png", (st) => { delete st.headers.ETag; }), "ETag and Last-Modified pinned absent (D221: an If-Range never matches a media answer, on a signed URL)");
mustFail("D221: a served signed If-Range without Referrer-Policy", "cases", SMF, () => d217Step(SM, "range-if-range-png", (st) => { delete st.headers["Referrer-Policy"]; }), "(D221: an If-Range never matches a media answer, on a signed URL)");
mustFail("D221: a signed zero-byte suffix", "cases", [`${SM}request.json`], () => d219Ask("range-suffix-png", "bytes=-0"), "not modelled (D220, D221)");
mustFail("D221: a refused signed suffix telling the size", "cases", SMF, () => d217Step(SM, "range-suffix-truncate", (st) => { st.headers["Content-Range"] = "bytes */70"; }), "Content-Range pinned absent (truncate, D217)");
mustFail("D221: a refused signed multi-range served whole", "cases", SMF, () => d217Step(SM, "range-multi-truncate", (st) => { Object.assign(st, { file: { kind: "png" }, status: 200 }); }), "Content-Range pinned absent (truncate, D217)");
for (const shape of ["suffix", "open", "multi", "if-range"]) {
  mustFail(`D221: the signed case without a served ${shape} request`, "cases", d217Files(SM), d217Drop(SM, `range-${shape}-png`), `range-${shape}-served`);
  mustFail(`D221: the signed case without a refused ${shape} request`, "cases", d217Files(SM), d217Drop(SM, `range-${shape}-truncate`), `"range-${shape}-404"`);
}
mustFail("D221: a signed suffix standing in for the expired ranged refusal", "cases", [`${SM}request.json`], () => d219Ask("range-expired", "bytes=-5"), '"range-404-expired"');
mustFail("D221: a signed suffix refused on another cause standing in for the altered one", "cases", d217Files(SM), () => { d217Drop(SM, "range-suffix-truncate")(); d219Ask("range-expired", "bytes=-5"); }, '"range-suffix-404"');

mustFail("D221: a refused signed zero-byte suffix counted for its shape", "cases", [`${SM}request.json`], () => d219Ask("range-suffix-truncate", "bytes=-0"), '"range-suffix-404"');
mustFail("D221: a refused signed open-ended range from the end counted for its shape", "cases", [`${SM}request.json`], () => d219Ask("range-open-truncate", "bytes=70-"), '"range-open-404"');
mustFail("D221: a cookieless signed suffix standing in for the altered one", "cases", d217Files(SM), () => { d217Drop(SM, "range-suffix-truncate")(); editJson(`${SM}request.json`, (request) => { const st = request.steps.find((x) => x.id === "range-suffix-png"); request.steps.push({ ...st, anonymous: true, id: "range-suffix-guest" }); }); for (const a of ["manager", "readonly"]) editJson(`${SM}expected.${a}.protocol.json`, (protocol) => { protocol.steps.push({ headers: { "Cache-Control": "no-store", "Content-Range": null }, id: "range-suffix-guest", status: 404 }); }); }, '"range-suffix-404"');
mustFail("D221: a signed multi-range of empty ranges", "cases", [`${SM}request.json`], () => d219Ask("range-multi-png", "bytes=,"), "a Range is one range, a suffix, an open-ended range or a set of ranges");
mustFail("D221: a signed If-Range with an empty entity tag", "cases", [`${SM}request.json`], () => editJson(`${SM}request.json`, (request) => { request.steps.find((st) => st.id === "range-if-range-truncate").headers["If-Range"] = '""'; }), "If-Range a quoted entity tag with one range");
mustFail("D221: a signed If-Range with another unit", "cases", [`${SM}request.json`], () => d219Ask("range-if-range-png", "lines=1-2"), "If-Range a quoted entity tag with one range");
mustFail("D220: a refused malformed Range counted as the plain refusal", "cases", [`${MA}request.json`], () => maAsk("range-other-team", "bytes=x"), "a Range is one range, a suffix, an open-ended range or a set of ranges");
mustFail("D221: a suffix standing in for the redirect-mode range", "cases", [`${SR}request.json`], () => editJson(`${SR}request.json`, (request) => { request.steps.find((st) => st.id === "range-png").headers.Range = "bytes=-10"; }), '"range-302"');
mustFail("D221: a redirect-mode zero-byte suffix", "cases", [`${SR}request.json`], () => editJson(`${SR}request.json`, (request) => { request.steps.find((st) => st.id === "range-png").headers.Range = "bytes=-0"; }), "not modelled (D220, D221)");
mustFail("D221: a served signed If-Range with a Last-Modified", "cases", SMF, () => d217Step(SM, "range-if-range-png", (st) => { st.headers["Last-Modified"] = "Thu, 01 Jan 2026 00:00:00 GMT"; }), "ETag and Last-Modified pinned absent (D221");
mustFail("D221: a served signed If-Range answered with a part", "cases", SMF, () => d217Step(SM, "range-if-range-png", (st) => { delete st.status; st.statusIn = [200, 206]; st.file.range = { end: 9, start: 0 }; delete st.headers["Content-Range"]; }), "never with If-Range (D220)");
mustFail("D221: a served signed If-Range without Content-Range pinned absent", "cases", SMF, () => d217Step(SM, "range-if-range-png", (st) => { delete st.headers["Content-Range"]; }), "(D221: an If-Range never matches a media answer, on a signed URL)");
mustFail("D221: a served signed open-ended range from the end", "cases", [`${SM}request.json`], () => d219Ask("range-open-png", "bytes=70-"), "not modelled (D220, D221)");
mustFail("D221: a refused signed open-ended range answered 416", "cases", SMF, () => d217Step(SM, "range-open-truncate", (st) => { st.status = 416; }), "Content-Range pinned absent (truncate, D217)");
// D222: an Inertia sign-up in the mail case.
const suRequest = (id, edit) => editJson(`${SU}request.json`, (request) => edit(request.steps.find((s) => s.id === id)));
mustFail("D222: an Inertia sign-up answered with the JSON body", "cases", SUP, suAccept("register-e", "register-b"), "an accepted Inertia sign-up answers 303 to /login");
mustFail("D222: an Inertia sign-up sent home", "cases", SUP, suAnswer("register-e", (s) => { s.location = "/dashboard"; }), "an accepted Inertia sign-up answers 303 to /login");
mustFail("D222: an Inertia sign-up sending no mail", "cases", SUB, () => { editJson(`${SU}expected.member.protocol.json`, (protocol) => { protocol.effects.mail = protocol.effects.mail.filter((m) => m.step !== "register-e"); }); suDrop(["open-e", "finish-e"])(); }, "a sign-up mail to eve@example.net");
mustFail("D222: a refused Inertia sign-up sending a mail", "cases", SUP, () => editJson(`${SU}expected.member.protocol.json`, (protocol) => { protocol.effects.mail.push({ capture: "linkE", purpose: "sign-up", step: "register-e-refused", to: "eve@example.net" }); }), "step register-e-refused: effects.mail lists for this step exactly no mail");
mustFail("D222: a refused Inertia sign-up answered 422", "cases", SUP, suAnswer("register-e-refused", (s) => { delete s.location; Object.assign(s, { schema: "validation-error.schema.json", status: 422 }); }), "a refused Inertia sign-up answers 303 to /register");
mustFail("D222: a refused Inertia sign-up sent to the login page", "cases", SUP, suAnswer("register-e-refused", (s) => { s.location = "/login"; }), "a refused Inertia sign-up answers 303 to /register");
mustFail("D222: an Inertia sign-up that also sends X-Xitekit", "cases", [`${SU}request.json`], () => suRequest("register-e", (s) => { s.headers["X-Xitekit"] = "1"; }), "a sign-up of the mail case is a plain-JSON or an Inertia submit");
mustFail("D222: the case without a refused Inertia sign-up", "cases", SUB, suDrop(["register-e-refused"]), '"inertia-refused"');
mustFail("D222: the case without an Inertia sign-up", "cases", SUB, () => { suRequest("register-e", (s) => { delete s.headers; }); suAccept("register-e", "register-b")(); }, '"inertia-sign-up"');
mustFail("D222: the case without an Inertia link finished", "cases", SUB, suDrop(["finish-e", "finish-e-again", "login-e-sign-up-password"]), '"finished-inertia"');
mustFail("D222: the visit after an Inertia sign-up signed in", "cases", SUP, suAnswer("home-after-inertia-sign-up", (s) => { delete s.location; Object.assign(s, { schema: "page.schema.json", status: 200 }); }), "the visit right after an Inertia sign-up is signed out");
mustFail("D222: the case without the visit after an Inertia sign-up", "cases", SUB, suDrop(["home-after-inertia-sign-up"]), '"signed-out-after-inertia-sign-up"');
mustFail("D222: a pending Inertia sign-up signing in", "cases", SUP, suAccept("login-e-pending", "login-alice"), "a pending sign-up, a sign-up password and a wrong password answer 422");
mustFail("D222: an Inertia sign-up password active after the link", "cases", SUP, suAccept("login-e-sign-up-password", "login-alice"), "a pending sign-up, a sign-up password and a wrong password answer 422");
mustFail("D222: an Inertia link accepted twice", "cases", SUP, suAccept("finish-e-again", "finish-e"), "step finish-e-again: a used, replaced, expired or other email's link is refused");
mustFail("D222: the case without a pending Inertia sign-in", "cases", SUB, suDrop(["login-e-pending"]), '"inertia-pending-refused"');
mustFail("D222: the case without the Inertia sign-up password refused", "cases", SUB, suDrop(["login-e-sign-up-password"]), '"inertia-sign-up-password-inactive"');
mustFail("D222: the case without an Inertia link used twice", "cases", SUB, suDrop(["finish-e-again"]), '"inertia-used-twice"');
mustFail("D222: an Inertia sign-up sending two mails", "cases", SUP, () => editJson(`${SU}expected.member.protocol.json`, (protocol) => { protocol.effects.mail.push({ capture: "linkE2", purpose: "sign-up", step: "register-e", to: "eve@example.net" }); }), "a sign-up mail to eve@example.net");
mustFail("D222: an Inertia sign-up mailing another address", "cases", SUP, () => editJson(`${SU}expected.member.protocol.json`, (protocol) => { protocol.effects.mail.find((m) => m.step === "register-e").to = "member@example.com"; }), "a sign-up mail to eve@example.net");
// D223: resolve and validate with a key and a live edit handle read the key through the child scope.
const d223Served = (actor, id, from) => () => editJson(`${CH}expected.${actor}.protocol.json`, (protocol) => { const st = protocol.steps.find((x) => x.id === id); for (const k of Object.keys(st)) if (k !== "id") delete st[k]; Object.assign(st, JSON.parse(JSON.stringify(protocol.steps.find((x) => x.id === from))), { id }); });
mustFail("D223: a resolve outside the child scope served", "cases", CH_ALL, d223Served("manager", "child-resolve-edit-outside", "child-resolve-edit-keyed"), "an edit handle on resolve with a key outside the child scope");
mustFail("D223: a validate outside the child scope served", "cases", CH_ALL, d223Served("admin", "child-validate-edit-outside", "child-validate-edit-keyed"), "an edit handle on validate with a key outside the child scope");
mustFail("D223: a resolve with the key of no row served", "cases", CH_ALL, d223Served("manager", "child-resolve-edit-unknown", "child-resolve-edit-keyed"), "an edit handle on resolve with a key of no child row");
mustFail("D223: a validate with the key of no row served", "cases", CH_ALL, d223Served("manager", "child-validate-edit-unknown", "child-validate-edit-keyed"), "an edit handle on validate with a key of no child row");
mustFail("D223: a resolve outside the child scope without no-store", "cases", CH_ALL, () => chStep179("admin", "child-resolve-edit-outside", (st) => { delete st.headers; }), "an edit handle on resolve with a key outside the child scope");
mustFail("D223: a keyed resolve inside the scope refused", "cases", CH_ALL, () => chStep179("manager", "child-resolve-edit-keyed", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; Object.assign(st, { headers: { "Cache-Control": "no-store" }, status: 404 }); }), "the child form's own answer (D166)");
mustFail("D223: a keyed validate inside the scope refused", "cases", CH_ALL, () => chStep179("admin", "child-validate-edit-keyed", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; Object.assign(st, { headers: { "Cache-Control": "no-store" }, status: 404 }); }), "the child form's own answer (D166)");
mustFail("D223: a keyed resolve with a create handle served", "cases", CH_ALL, d223Served("manager", "child-resolve-create-keyed", "child-resolve-edit-keyed"), "a create handle on resolve with a key");
mustFail("D223: a keyed validate with a create handle served", "cases", CH_ALL, d223Served("admin", "child-validate-create-keyed", "child-validate-edit-keyed"), "a create handle on validate with a key");
mustFail("D223: a pointed resolve outside the scope served", "cases", CH_ALL, d223Served("admin", "child-resolve-edit-pointed", "child-resolve-edit-keyed"), "an edit handle on resolve with a key outside the child scope");
mustFail("D223: a pointed validate outside the scope served", "cases", CH_ALL, d223Served("admin", "child-validate-edit-pointed", "child-validate-edit-keyed"), "an edit handle on validate with a key outside the child scope");
mustFail("D224: a key on a child options call", "cases", [`${CH}request.json`], () => editJson(`${CH}request.json`, (request) => { request.steps.find((x) => x.id === "child-options").body = { key: 30 }; }), "a key on a child options call is not modelled");
mustFail("D223: a list as a child resolve key", "cases", [`${CH}request.json`], () => editJson(`${CH}request.json`, (request) => { request.steps.find((x) => x.id === "child-resolve-edit-keyed").body.key = [10]; }), "the key of a child resolve call is a positive integer");
for (const id of ["child-resolve-edit-outside", "child-validate-edit-outside", "child-resolve-edit-unknown", "child-validate-edit-unknown", "child-resolve-create-keyed"]) {
  mustFail(`D223: ${id} without no-store`, "cases", CH_ALL, () => chStep179("manager", id, (st) => { delete st.headers; }), "D224) to manager");
  mustFail(`D223: ${id} with a body`, "cases", CH_ALL, () => chStep179("manager", id, (st) => { st.body = { message: "Not found." }; }), "D224) to manager");
  mustFail(`D223: ${id} answered 403`, "cases", CH_ALL, () => chStep179("manager", id, (st) => { st.status = 403; }), "D224) to manager");
}
for (const [id, tag] of [["child-resolve-create-keyed", "404-op:resolve:key"], ["child-validate-create-keyed", "404-op:validate:key"], ["child-resolve-edit-pointed", "404-op:resolve:edit-outside-scope-pointed"], ["child-validate-edit-pointed", "404-op:validate:edit-outside-scope-pointed"], ["child-resolve-edit-keyed", "op-keyed:resolve"], ["child-validate-edit-keyed", "op-keyed:validate"], ["child-resolve-edit-outside", "404-op:resolve:edit-outside-scope"], ["child-validate-edit-outside", "404-op:validate:edit-outside-scope"], ["child-resolve-edit-unknown", "404-op:resolve:edit-unknown-key"], ["child-validate-edit-unknown", "404-op:validate:edit-unknown-key"]]) {
  mustFail(`D223: the case without ${id}`, "cases", CH_ALL, () => chDrop179([id]), `"${tag}"`);
}
// D224: generate with a key and a live edit handle reads the key through the child scope.
mustFail("D224: a generate outside the child scope served", "cases", CH_ALL, d223Served("manager", "child-generate-edit-outside", "child-generate-edit-keyed"), "an edit handle on generate with a key outside the child scope");
mustFail("D224: a generate with the key of no row served", "cases", CH_ALL, d223Served("admin", "child-generate-edit-unknown", "child-generate-edit-keyed"), "an edit handle on generate with a key of no child row");
mustFail("D224: a keyed generate with a create handle served", "cases", CH_ALL, d223Served("manager", "child-generate-create-keyed", "child-generate-edit-keyed"), "a create handle on generate with a key");
mustFail("D224: a pointed generate outside the scope served", "cases", CH_ALL, d223Served("admin", "child-generate-edit-pointed", "child-generate-edit-keyed"), "an edit handle on generate with a key outside the child scope");
mustFail("D224: a keyed generate inside the scope refused", "cases", CH_ALL, () => chStep179("manager", "child-generate-edit-keyed", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; Object.assign(st, { headers: { "Cache-Control": "no-store" }, status: 404 }); }), "the child form's own answer (D166)");
mustFail("D224: a keyed generate with another value", "cases", CH_ALL, () => chStep179("admin", "child-generate-edit-keyed", (st) => { st.body.value = "team-y"; }), "child-generate-edit-keyed");
mustFail("D224: a list as a child generate key", "cases", [`${CH}request.json`], () => editJson(`${CH}request.json`, (request) => { request.steps.find((x) => x.id === "child-generate-edit-keyed").body.key = [10]; }), "the key of a child generate call is a positive integer");
for (const id of ["child-generate-edit-outside", "child-generate-edit-unknown", "child-generate-create-keyed", "child-generate-edit-pointed"]) {
  mustFail(`D224: ${id} without no-store`, "cases", CH_ALL, () => chStep179("admin", id, (st) => { delete st.headers; }), "D224) to admin");
  mustFail(`D224: ${id} with a body`, "cases", CH_ALL, () => chStep179("admin", id, (st) => { st.body = { message: "Not found." }; }), "D224) to admin");
  mustFail(`D224: ${id} answered 403`, "cases", CH_ALL, () => chStep179("admin", id, (st) => { st.status = 403; }), "D224) to admin");
}
for (const [id, tag] of [["child-generate-create-keyed", "404-op:generate:key"], ["child-generate-edit-pointed", "404-op:generate:edit-outside-scope-pointed"], ["child-generate-edit-keyed", "op-keyed:generate"], ["child-generate-edit-outside", "404-op:generate:edit-outside-scope"], ["child-generate-edit-unknown", "404-op:generate:edit-unknown-key"]]) {
  mustFail(`D224: the case without ${id}`, "cases", CH_ALL, () => chDrop179([id]), `"${tag}"`);
}
// D225: a request without a valid CSRF token is refused with 419 and changes nothing.
const C225_SH = [`${SH}request.json`, `${SH}expected.admin.protocol.json`, `${SH}expected.manager.protocol.json`, `${SH}expected.readonly.protocol.json`];
const C225_TFC = [`${TFC}request.json`, `${TFC}expected.member.protocol.json`];
const c225Answer = (file, id, change) => () => editJson(file, (protocol) => { change(protocol.steps.find((x) => x.id === id), protocol); });
const c225Request = (dir, change) => () => editJson(`${dir}request.json`, (request) => { change(request); });
const c225Drop = (dir, actors, ids) => () => { editJson(`${dir}request.json`, (request) => { request.steps = request.steps.filter((x) => !ids.includes(x.id)); }); for (const a of actors) editJson(`${dir}expected.${a}.protocol.json`, (protocol) => { protocol.steps = protocol.steps.filter((x) => !ids.includes(x.id)); }); };
mustFail("D225: a csrf step served", "cases", C225_SH, c225Answer(`${SH}expected.manager.protocol.json`, "json-no-csrf", (st, p) => { Object.assign(st, JSON.parse(JSON.stringify(p.steps.find((x) => x.id === "json"))), { id: "json-no-csrf" }); }), "is refused with a bare 419");
mustFail("D225: a wrong-token login served", "cases", C225_TFC, c225Answer(`${TFC}expected.member.protocol.json`, "login-wrong-csrf", (st, p) => { Object.assign(st, JSON.parse(JSON.stringify(p.steps.find((x) => x.id === "login"))), { id: "login-wrong-csrf" }); }), "is refused with a bare 419");
mustFail("D225: a csrf step answered 403", "cases", C225_SH, c225Answer(`${SH}expected.admin.protocol.json`, "json-wrong-csrf", (st) => { st.status = 403; }), "is refused with a bare 419");
mustFail("D225: a csrf login answered 401", "cases", C225_TFC, c225Answer(`${TFC}expected.member.protocol.json`, "login-no-csrf", (st) => { st.status = 401; }), "is refused with a bare 419");
mustFail("D225: a csrf step with a body pin", "cases", C225_SH, c225Answer(`${SH}expected.readonly.protocol.json`, "json-no-csrf", (st) => { st.body = { message: "CSRF token mismatch." }; }), "not with body");
mustFail("D225: 419 on a step without csrf", "cases", C225_SH, c225Answer(`${SH}expected.admin.protocol.json`, "json", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 419; }), "419 is only the answer of a csrf step");
mustFail("D225: csrf on a GET", "cases", C225_SH, c225Request(SH, (r) => { r.steps.find((x) => x.id === "document").csrf = "absent"; }), "csrf is on a plain-JSON POST under /_xk/");
mustFail("D225: csrf on the sign-out", "cases", C225_SH, c225Request(SH, (r) => { r.steps.find((x) => x.id === "json-signed-out").csrf = "absent"; }), "csrf is sent while signed in");
mustFail("D225: csrf with anonymous", "cases", C225_SH, c225Request(SH, (r) => { r.steps.find((x) => x.id === "json-no-csrf").anonymous = true; }), "a csrf step carries no anonymous");
mustFail("D225: csrf login after the sign-in", "cases", C225_TFC, c225Request(TFC, (r) => { const i = r.steps.findIndex((x) => x.id === "login-no-csrf"); const [st] = r.steps.splice(i, 1); r.steps.splice(r.steps.findIndex((x) => x.id === "home-pending") + 1, 0, st); }), "csrf is on the login submit before the first sign-in");
mustFail("D225: csrf on another case", "cases", ["fixtures/access/child-handle/request.json"], () => editJson("fixtures/access/child-handle/request.json", (request) => { request.steps.find((x) => x.id === "child-generate").csrf = "absent"; }), "csrf is only on the steps of");
mustFail("D225: the case without an absent token", "cases", C225_SH, c225Drop(SH, ["admin", "manager", "readonly"], ["json-no-csrf"]), "no csrf absent step");
mustFail("D225: the case without a wrong token", "cases", C225_SH, c225Drop(SH, ["admin", "manager", "readonly"], ["json-wrong-csrf"]), "no csrf wrong step");
mustFail("D225: the login case without an absent token", "cases", C225_TFC, c225Drop(TFC, ["member"], ["login-no-csrf"]), "no csrf absent step");
mustFail("D225: the login case without a wrong token", "cases", C225_TFC, c225Drop(TFC, ["member"], ["login-wrong-csrf"]), "no csrf wrong step");
mustFail("D225: the positive control with another body", "cases", C225_SH, c225Request(SH, (r) => { r.steps.find((x) => x.id === "json-no-csrf").body = { op: "none" }; }), "the same request is sent again with its token");
mustFail("D225: the positive control refused", "cases", C225_SH, c225Answer(`${SH}expected.manager.protocol.json`, "json", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 401; }), "so the refusal changed nothing");
mustFail("D225: an unknown csrf value", "cases", C225_SH, c225Request(SH, (r) => { r.steps.find((x) => x.id === "json-no-csrf").csrf = "stale"; }), "csrf");
mustFail("D225: a csrf step with headers", "cases", C225_SH, c225Request(SH, (r) => { r.steps.find((x) => x.id === "json-no-csrf").headers = { Accept: "application/json", "Sec-Fetch-Site": "same-origin", "X-Xitekit": "1" }; }), "a csrf step carries no headers");
mustFail("D225: a csrf login with an account change", "cases", C225_TFC, c225Request(TFC, (r) => { r.steps.find((x) => x.id === "login-no-csrf").account = { change: "password" }; }), "a csrf step carries no account");
mustFail("D225: a csrf step with statusIn", "cases", C225_SH, c225Answer(`${SH}expected.admin.protocol.json`, "json-no-csrf", (st) => { delete st.status; st.statusIn = [200, 419]; }), "is refused with a bare 419");
mustFail("D225: a csrf answer granting the origin", "cases", C225_SH, c225Answer(`${SH}expected.manager.protocol.json`, "json-wrong-csrf", (st) => { st.headers["Access-Control-Allow-Origin"] = "*"; }), "pins Access-Control-Allow-Origin and -Credentials absent");
mustFail("D225: a signed-in csrf step as the first step", "cases", C225_SH, () => { editJson(`${SH}request.json`, (r) => { const i = r.steps.findIndex((x) => x.id === "json-no-csrf"); r.steps.unshift(...r.steps.splice(i, 1)); }); for (const a of ["admin", "manager", "readonly"]) editJson(`${SH}expected.${a}.protocol.json`, (p) => { const i = p.steps.findIndex((x) => x.id === "json-no-csrf"); p.steps.unshift(...p.steps.splice(i, 1)); }); }, "follows a step of the running actor's own session");
mustFail("D225: the login control dropped", "cases", C225_TFC, c225Request(TFC, (r) => { for (const st of r.steps.filter((x) => x.method === "POST" && x.url === "/_xk/auth/login" && !x.csrf)) st.body.values.remember = true; }), "the same request is sent again with its token");
// D226: the challenge, sign-up and reset submits refuse a forged request too.
const SUL = "fixtures/access/sign-up-link/";
const C226_SUL = [`${SUL}request.json`, `${SUL}expected.member.protocol.json`, `${SUL}case.json`];
const C226_TFC = [...C225_TFC, `${TFC}case.json`];
const c226Drop = (dir, ids) => () => { editJson(`${dir}request.json`, (request) => { request.steps = request.steps.filter((x) => !ids.includes(x.id)); }); editJson(`${dir}expected.member.protocol.json`, (protocol) => { protocol.steps = protocol.steps.filter((x) => !ids.includes(x.id)); }); editJson(`${dir}case.json`, (c) => { for (const l of c.leaks ?? []) if (l.steps) l.steps = l.steps.filter((x) => !ids.includes(x)); }); };
const c226Served = (dir, id, from) => c225Answer(`${dir}expected.member.protocol.json`, id, (st, p) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; Object.assign(st, JSON.parse(JSON.stringify(p.steps.find((x) => x.id === from))), { id }); });
mustFail("D226: a forged challenge submit served", "cases", C226_TFC, c226Served(TFC, "code-no-csrf", "code-accepted"), "is refused with a bare 419");
mustFail("D226: a forged sign-up served", "cases", C226_SUL, c226Served(SUL, "register-wrong-csrf", "register-a1"), "is refused with a bare 419");
mustFail("D226: a forged reset served", "cases", C226_SUL, c226Served(SUL, "reset-no-csrf", "finish-reset"), "is refused with a bare 419");
mustFail("D226: the case without code-no-csrf", "cases", C226_TFC, c226Drop(TFC, ["code-no-csrf"]), "no csrf absent step on the challenge submit");
mustFail("D226: the case without code-wrong-csrf", "cases", C226_TFC, c226Drop(TFC, ["code-wrong-csrf"]), "no csrf wrong step on the challenge submit");
mustFail("D226: the case without register-no-csrf", "cases", C226_SUL, c226Drop(SUL, ["register-no-csrf"]), "no csrf absent step on the register submit");
mustFail("D226: the case without register-wrong-csrf", "cases", C226_SUL, c226Drop(SUL, ["register-wrong-csrf"]), "no csrf wrong step on the register submit");
mustFail("D226: the case without reset-no-csrf", "cases", C226_SUL, c226Drop(SUL, ["reset-no-csrf"]), "no csrf absent step on the reset submit");
mustFail("D226: the case without reset-wrong-csrf", "cases", C226_SUL, c226Drop(SUL, ["reset-wrong-csrf"]), "no csrf wrong step on the reset submit");
const c226Move = (dir, ids, before) => () => { for (const file of [`${dir}request.json`, `${dir}expected.member.protocol.json`]) editJson(file, (p) => { const moved = p.steps.filter((x) => ids.includes(x.id)); p.steps = p.steps.filter((x) => !ids.includes(x.id)); p.steps.splice(p.steps.findIndex((x) => x.id === before), 0, ...moved); }); };
mustFail("D226: a challenge csrf step before the login", "cases", C226_TFC, c226Move(TFC, ["code-no-csrf", "code-wrong-csrf"], "login"), "right after it");
mustFail("D226: a challenge csrf step after a later login", "cases", C226_TFC, c226Move(TFC, ["code-no-csrf", "code-wrong-csrf"], "code-replayed"), "is served (200)");
mustFail("D226: a reset csrf step before the link is captured", "cases", C226_SUL, c226Move(SUL, ["reset-no-csrf", "reset-wrong-csrf"], "forgot-member"), "right after it");
mustFail("D226: a reset csrf step with a dead token", "cases", C226_SUL, () => { c226Move(SUL, ["reset-no-csrf", "reset-wrong-csrf"], "finish-reset-again")(); editJson(`${SUL}request.json`, (r) => { const again = r.steps.find((x) => x.id === "finish-reset-again"); for (const st of r.steps.filter((x) => /^reset-.*-csrf$/.test(x.id))) st.body = JSON.parse(JSON.stringify(again.body)); }); }, "is served (200)");
mustFail("D226: a csrf login outside the leak scan", "cases", C226_TFC, () => editJson(`${TFC}case.json`, (c) => { c.leaks[0].steps = c.leaks[0].steps.filter((x) => x !== "code-no-csrf"); }), "covers its csrf step too");
mustFail("D226: csrf on the forgot submit", "cases", C226_SUL, () => { editJson(`${SUL}request.json`, (r) => { const st = r.steps.find((x) => x.id === "forgot-member"); r.steps.splice(r.steps.indexOf(st), 0, { body: st.body, csrf: "absent", id: "forgot-no-csrf", method: "POST", url: st.url }); }); editJson(`${SUL}expected.member.protocol.json`, (p) => { p.steps.splice(p.steps.findIndex((x) => x.id === "forgot-member"), 0, { id: "forgot-no-csrf", status: 419 }); }); }, "is on the register or reset submit");
// D227: the forgot submit and the phone code request refuse a forged request too.
const C227_AEN = [`${AEN}request.json`, `${AEN}expected.member.protocol.json`, `${AEN}case.json`];
const C227_PEN = [`${PEN}request.json`, `${PEN}expected.member.protocol.json`, `${PEN}case.json`];
mustFail("D227: a forged forgot submit served", "cases", C227_AEN, c226Served(AEN, "forgot-no-csrf", "forgot-known"), "is refused with a bare 419");
mustFail("D227: a forged code request served", "cases", C227_PEN, c226Served(PEN, "code-login-wrong-csrf", "code-login-known"), "is refused with a bare 419");
mustFail("D227: a forged phone forgot submit served", "cases", C227_PEN, c226Served(PEN, "forgot-no-csrf", "forgot-known"), "is refused with a bare 419");
mustFail("D227: the case without forgot-no-csrf", "cases", C227_AEN, c226Drop(AEN, ["forgot-no-csrf"]), "no csrf absent step on the forgot submit");
mustFail("D227: the case without forgot-wrong-csrf", "cases", C227_AEN, c226Drop(AEN, ["forgot-wrong-csrf"]), "no csrf wrong step on the forgot submit");
mustFail("D227: the phone case without code-login-no-csrf", "cases", C227_PEN, c226Drop(PEN, ["code-login-no-csrf"]), "no csrf absent step on the codeLogin submit");
mustFail("D227: the phone case without code-login-wrong-csrf", "cases", C227_PEN, c226Drop(PEN, ["code-login-wrong-csrf"]), "no csrf wrong step on the codeLogin submit");
mustFail("D227: the phone case without forgot-no-csrf", "cases", C227_PEN, c226Drop(PEN, ["forgot-no-csrf"]), "no csrf absent step on the forgot submit");
mustFail("D227: the phone case without forgot-wrong-csrf", "cases", C227_PEN, c226Drop(PEN, ["forgot-wrong-csrf"]), "no csrf wrong step on the forgot submit");
mustFail("D227: csrf on the register submit", "cases", C227_PEN, () => { editJson(`${PEN}request.json`, (r) => { const st = r.steps.find((x) => x.id === "register-known"); r.steps.splice(r.steps.indexOf(st), 0, { body: st.body, csrf: "absent", id: "register-no-csrf", method: "POST", url: st.url }); }); editJson(`${PEN}expected.member.protocol.json`, (p) => { p.steps.splice(p.steps.findIndex((x) => x.id === "register-known"), 0, { id: "register-no-csrf", status: 419 }); }); }, "is on the codeLogin or forgot or code or reset submit");
mustFail("D227: a forged forgot submit with a wrong token served", "cases", C227_AEN, c226Served(AEN, "forgot-wrong-csrf", "forgot-known"), "is refused with a bare 419");
mustFail("D227: a forged code request without a token served", "cases", C227_PEN, c226Served(PEN, "code-login-no-csrf", "code-login-known"), "is refused with a bare 419");
mustFail("D227: a csrf code request for an unknown number", "cases", C227_PEN, () => editJson(`${PEN}request.json`, (r) => { for (const st of r.steps.filter((x) => /^code-login-.*-csrf$/.test(x.id))) st.body.values.phone.number = "+380501230013"; }), "names member's own email or number");
mustFail("D227: a csrf forgot submit for an unknown email", "cases", C227_AEN, () => editJson(`${AEN}request.json`, (r) => { for (const st of r.steps.filter((x) => /^forgot-.*-csrf$/.test(x.id))) st.body.values.email = "nobody6@example.net"; }), "names member's own email or number");
mustFail("D227: a phone csrf forgot after a counted send", "cases", C227_PEN, c226Move(PEN, ["forgot-no-csrf", "forgot-wrong-csrf"], "forgot-known-inertia"), "comes before every other request to its endpoint");
mustFail("D227: a csrf forgot outside the leak scan", "cases", C227_AEN, () => editJson(`${AEN}case.json`, (c) => { for (const l of c.leaks ?? []) l.steps = l.steps.filter((x) => x !== "forgot-no-csrf"); }), "covers its csrf step too");
// D228: the flow block and the waterfall chart.
const FLW = "fixtures/detail/valid/blocks-flow.json";
const flw = (edit) => () => editJson(FLW, (page) => edit(page.blocks[0], page.blocks[1]));
mustFail("D228: a flow node id repeated", "schema", [FLW], flw((f) => { f.nodes[1].id = f.nodes[0].id; }), "is not unique (D228)");
mustFail("D228: a flow lane id repeated", "schema", [FLW], flw((f) => { f.lanes[1].id = f.lanes[0].id; }), "is not unique (D228)");
mustFail("D228: a flow node in no sent lane", "schema", [FLW], flw((f) => { f.nodes[3].lane = "outputs"; }), "names no lane");
mustFail("D228: a flow node without a lane among lanes", "schema", [FLW], flw((f) => { delete f.nodes[3].lane; }), "has no lane while the block has lanes");
mustFail("D228: a flow edge to no node", "schema", [FLW], flw((f) => { f.edges[0].to = "nowhere"; }), "an edge names no node");
mustFail("D228: a flow edge to itself", "schema", [FLW], flw((f) => { f.edges[0].to = f.edges[0].from; }), "to itself");
mustFail("D228: two flow edges one way", "schema", [FLW], flw((f) => { f.edges.push({ ...f.edges[0] }); delete f.edges.at(-1).label; }), "more than one edge");
mustFail("D228: a flow node with a link and a drawer", "schema", [FLW], flw((f) => { f.nodes[0].href = "/offers"; }), "must NOT be valid");
mustFail("D228: a flow value with markup keys", "schema", [FLW], flw((f) => { f.nodes[0].values[0].html = "<b>x</b>"; }), "\"additionalProperty\": \"html\"");
mustFail("D228: a waterfall total off by a cent", "schema", [FLW], flw((f, w) => { w.data.series[0].values[3] = "104.24"; }), "is not the sum of the changes before it");
mustFail("D228: waterfall totals unsorted", "schema", [FLW], flw((f, w) => { w.data.totals = [5, 3]; }), "ascending unique indexes");
mustFail("D228: a waterfall with a gap", "schema", [FLW], flw((f, w) => { w.data.series[0].values[1] = null; }), "without gaps");
mustFail("D228: totals on a bar chart", "schema", [FLW], flw((f, w) => { w.chart = "bar"; }), "only on a waterfall");
mustFail("D228: a stacked waterfall", "schema", [FLW], flw((f, w) => { w.stacked = true; }), "must be equal to one of the allowed values");
mustFail("D228: a flow block without a title", "schema", [FLW], flw((f) => { delete f.title; }), "missingProperty");
mustFail("D228: over 1000 drawer rows in a flow block", "schema", [FLW], flw((f) => { for (const node of f.nodes) if (!node.href) node.drawer = { rows: Array.from({ length: 50 }, (_, k) => ({ label: `Row ${k}`, text: String(k) })) }; for (let k = 0; k < 18; k += 1) f.nodes.push({ drawer: { rows: Array.from({ length: 50 }, (_, j) => ({ label: `Row ${j}`, text: String(j) })) }, id: `extra-${k}`, lane: "rules", title: `Extra ${k}` }); }), "at most 1000 in a block");
mustFail("D228: a waterfall without series", "schema", [FLW], flw((f, w) => { w.data = { labels: ["a", "b"] }; }), "\"missingProperty\": \"series\"");
mustFail("D228: a waterfall with a negative total index", "schema", [FLW], flw((f, w) => { w.data.totals = [-1, 3]; }), "must be >= 0");
const WFL = "fixtures/dashboard/defs/chartWidgetResponse/valid/waterfall.json";
mustFail("D228: a lazy waterfall answer with a wrong total", "schema", [WFL], () => editJson(WFL, (data) => { data.series[0].values[5] = 105; }), "is not the sum of the changes before it");
// D229: CSRF on a form save PUT.
const FRO = "fixtures/access/form-readonly/";
const C229 = [`${FRO}request.json`, `${FRO}expected.admin.protocol.json`, `${FRO}expected.manager.protocol.json`, `${FRO}expected.readonly.protocol.json`];
const c229Drop = (ids) => () => { editJson(`${FRO}request.json`, (r) => { r.steps = r.steps.filter((x) => !ids.includes(x.id)); }); for (const a of ["admin", "manager", "readonly"]) editJson(`${FRO}expected.${a}.protocol.json`, (p) => { p.steps = p.steps.filter((x) => !ids.includes(x.id)); }); };
mustFail("D229: a forged save served", "cases", C229, () => editJson(`${FRO}expected.admin.protocol.json`, (p) => { const st = p.steps.find((x) => x.id === "save-no-csrf"); Object.assign(st, JSON.parse(JSON.stringify(p.steps.find((x) => x.id === "save"))), { id: "save-no-csrf" }); }), "is refused with a bare 419");
mustFail("D229: a forged save with a wrong token served", "cases", C229, () => editJson(`${FRO}expected.readonly.protocol.json`, (p) => { p.steps.find((x) => x.id === "save-wrong-csrf").status = 403; }), "is refused with a bare 419");
mustFail("D229: the case without save-no-csrf", "cases", C229, c229Drop(["save-no-csrf"]), "the case has no csrf absent step");
mustFail("D229: the case without save-wrong-csrf", "cases", C229, c229Drop(["save-wrong-csrf"]), "the case has no csrf wrong step");
mustFail("D229: a csrf POST where the case allows PUT", "cases", C229, () => editJson(`${FRO}request.json`, (r) => { r.steps.find((x) => x.id === "save-no-csrf").method = "POST"; }), "csrf is on a plain-JSON PUT under /_xk/");
mustFail("D229: a control refused for its token", "cases", C229, () => editJson(`${FRO}expected.readonly.protocol.json`, (p) => { p.steps.find((x) => x.id === "save").status = 419; }), "answered past the session and the token");
const c229Control = (actor, change) => () => editJson(`${FRO}expected.${actor}.protocol.json`, (p) => { change(p.steps.find((x) => x.id === "save"), p); });
mustFail("D229: a control answered 404", "cases", C229, c229Control("manager", (st) => { st.status = 404; }), "answered past the session and the token (200, or 403 by the ability)");
mustFail("D229: a control answered 409", "cases", C229, c229Control("admin", (st) => { st.status = 409; }), "answered past the session and the token (200, or 403 by the ability)");
mustFail("D229: a control without an answer", "cases", C229, c229Control("admin", (st, p) => { p.steps = p.steps.filter((x) => x !== st); }), "answered past the session and the token (200, or 403 by the ability)");
mustFail("D229: no control served", "cases", C229, () => { for (const a of ["admin", "manager"]) editJson(`${FRO}expected.${a}.protocol.json`, (p) => { const st = p.steps.find((x) => x.id === "save"); for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 403; }); }, "is served (200) for at least one actor");
mustFail("D229: no control refused by the ability", "cases", C229, c229Control("readonly", (st, p) => { Object.assign(st, readJson(`${FRO}expected.manager.protocol.json`).steps.find((x) => x.id === "save")); }), "so the token is checked before the ability");
mustFail("D229: a forged save without a token refused by the ability", "cases", C229, () => editJson(`${FRO}expected.readonly.protocol.json`, (p) => { p.steps.find((x) => x.id === "save-no-csrf").status = 403; }), "is refused with a bare 419");
mustFail("D229: a sign-out in a case signed in throughout", "cases", [`${FRO}input.json`, ...C229], () => editJson(`${FRO}input.json`, (i) => { i.signOut = { endpoint: "/logout" }; }), "is signed in throughout");
mustFail("D229: security-headers without its sign-out", "cases", [`${SH}input.json`, ...C225_SH], () => editJson(`${SH}input.json`, (i) => { delete i.signOut; }), "csrf is sent while signed in");
mustFail("D229: a csrf PUT where the case allows only POST", "cases", C225_SH, () => { editJson(`${SH}request.json`, (r) => { for (const x of r.steps) if (["json-no-csrf", "json-wrong-csrf", "json"].includes(x.id)) x.method = "PUT"; }); }, "csrf is on a plain-JSON POST under /_xk/");
// D230: CSRF on the sign-out.
const c230Move = (id, after) => () => { editJson(`${SH}request.json`, (r) => { const i = r.steps.findIndex((x) => x.id === id); const [st] = r.steps.splice(i, 1); r.steps.splice(r.steps.findIndex((x) => x.id === after) + 1, 0, st); }); for (const a of ["admin", "manager", "readonly"]) editJson(`${SH}expected.${a}.protocol.json`, (p) => { const i = p.steps.findIndex((x) => x.id === id); const [st] = p.steps.splice(i, 1); p.steps.splice(p.steps.findIndex((x) => x.id === after) + 1, 0, st); }); };
mustFail("D230: a forged sign-out served", "cases", C225_SH, c225Answer(`${SH}expected.admin.protocol.json`, "sign-out-no-csrf", (st, p) => { Object.assign(st, JSON.parse(JSON.stringify(p.steps.find((x) => x.id === "sign-out"))), { id: "sign-out-no-csrf" }); }), "is refused with a bare 419");
mustFail("D230: a forged sign-out with a wrong token redirected", "cases", C225_SH, c225Answer(`${SH}expected.readonly.protocol.json`, "sign-out-wrong-csrf", (st) => { st.status = 302; }), "is refused with a bare 419");
mustFail("D230: the case without sign-out-no-csrf", "cases", C225_SH, c225Drop(SH, ["admin", "manager", "readonly"], ["sign-out-no-csrf"]), "the case has no csrf absent step on the sign-out");
mustFail("D230: the case without sign-out-wrong-csrf", "cases", C225_SH, c225Drop(SH, ["admin", "manager", "readonly"], ["sign-out-wrong-csrf"]), "the case has no csrf wrong step on the sign-out");
mustFail("D230: the session ended by a forged sign-out", "cases", C225_SH, c225Answer(`${SH}expected.manager.protocol.json`, "json", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 401; }), "so the session still serves a call, for manager");
mustFail("D230: a forged sign-out with nothing served after it", "cases", C225_SH, c230Move("sign-out-no-csrf", "preflight-null-origin"), "so the session still serves a call");
mustFail("D230: a kept call also served once signed out", "cases", C225_SH, c225Answer(`${SH}expected.admin.protocol.json`, "json-signed-out", (st, p) => { Object.assign(st, JSON.parse(JSON.stringify(p.steps.find((x) => x.id === "json"))), { id: "json-signed-out" }); }), "so the session still serves a call, for admin");
mustFail("D230: a kept call in a new login session", "cases", C225_SH, c225Request(SH, (r) => { r.steps.find((x) => x.id === "json-no-csrf").restart = true; }), "so the session still serves a call");
mustFail("D230: a refused sign-out clearing site data", "cases", C225_SH, c225Answer(`${SH}expected.readonly.protocol.json`, "sign-out-wrong-csrf", (st) => { delete st.headers["Clear-Site-Data"]; }), "pins Clear-Site-Data absent for readonly");
mustFail("D230: a forged sign-out with a query", "cases", C225_SH, c225Request(SH, (r) => { r.steps.find((x) => x.id === "sign-out-no-csrf").url = "/logout?next=1"; }), "a POST to exactly /logout");
mustFail("D230: a forged sign-out with a body", "cases", C225_SH, c225Request(SH, (r) => { r.steps.find((x) => x.id === "sign-out-no-csrf").body = { op: "all" }; }), "without a body");
mustFail("D230: the sign-out not redirected", "cases", C225_SH, c225Answer(`${SH}expected.admin.protocol.json`, "sign-out", (st) => { st.status = 302; }), "redirects (303, D162) for admin");
mustFail("D230: a forged sign-out after the sign-out", "cases", C225_SH, c230Move("sign-out-wrong-csrf", "sign-out"), "csrf is sent while signed in");
// D231: the phone code submit refuses a forged request too.
mustFail("D231: a forged code submit answered like the control", "cases", C227_PEN, c226Served(PEN, "code-no-csrf", "code-known"), "is refused with a bare 419");
mustFail("D231: a forged code submit with a wrong token answered like the control", "cases", C227_PEN, c226Served(PEN, "code-wrong-csrf", "code-known"), "is refused with a bare 419");
mustFail("D231: the case without code-no-csrf", "cases", C227_PEN, c226Drop(PEN, ["code-no-csrf"]), "no csrf absent step on the code submit");
mustFail("D231: the case without code-wrong-csrf", "cases", C227_PEN, c226Drop(PEN, ["code-wrong-csrf"]), "no csrf wrong step on the code submit");
mustFail("D231: a code control signed in", "cases", C227_PEN, c225Answer(`${PEN}expected.member.protocol.json`, "code-known", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 200; }), "refused for its code (422), past the token");
mustFail("D231: a code control refused for its token", "cases", C227_PEN, c225Answer(`${PEN}expected.member.protocol.json`, "code-known", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 419; }), "refused for its code (422), past the token");
mustFail("D231: a forged code submit outside the leak scan", "cases", C227_PEN, () => editJson(`${PEN}case.json`, (c) => { for (const l of c.leaks ?? []) l.steps = l.steps.filter((x) => x !== "code-no-csrf"); }), "covers its csrf step too");
mustFail("D231: a forged code submit signed in", "cases", C227_PEN, c225Answer(`${PEN}expected.member.protocol.json`, "code-no-csrf", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 200; st.body = { redirect: "/dashboard" }; }), "is refused with a bare 419");
mustFail("D231: forged code submits before the unknown twin", "cases", C227_PEN, c226Move(PEN, ["code-no-csrf", "code-wrong-csrf"], "code-unknown"), "comes right after the actor's own code request");
// D232: the code reset submit refuses a forged request too.
mustFail("D232: a forged code reset answered like the control", "cases", C227_PEN, c226Served(PEN, "reset-code-no-csrf", "reset-code-known"), "is refused with a bare 419");
mustFail("D232: a forged code reset with a wrong token signed in", "cases", C227_PEN, c225Answer(`${PEN}expected.member.protocol.json`, "reset-code-wrong-csrf", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 200; st.body = { redirect: "/dashboard" }; }), "is refused with a bare 419");
mustFail("D232: the case without reset-code-no-csrf", "cases", C227_PEN, c226Drop(PEN, ["reset-code-no-csrf"]), "no csrf absent step on the reset submit");
mustFail("D232: the case without reset-code-wrong-csrf", "cases", C227_PEN, c226Drop(PEN, ["reset-code-wrong-csrf"]), "no csrf wrong step on the reset submit");
mustFail("D232: a code reset control refused for its token", "cases", C227_PEN, c225Answer(`${PEN}expected.member.protocol.json`, "reset-code-known", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 419; }), "refused for its code (422), past the token");
mustFail("D232: forged code resets before the unknown twin", "cases", C227_PEN, c226Move(PEN, ["reset-code-no-csrf", "reset-code-wrong-csrf"], "reset-code-unknown"), "comes right after the actor's own code request");
mustFail("D232: forged code resets after the code login", "cases", C227_PEN, c226Move(PEN, ["reset-code-no-csrf", "reset-code-wrong-csrf"], "code-known"), "comes right after the actor's own code request");
mustFail("D232: a forged code reset outside the leak scan", "cases", C227_PEN, () => editJson(`${PEN}case.json`, (c) => { for (const l of c.leaks ?? []) l.steps = l.steps.filter((x) => x !== "reset-code-no-csrf"); }), "covers its csrf step too");
const c232Req = (change) => () => editJson(`${PEN}request.json`, (r) => { change(r, (id) => r.steps.find((x) => x.id === id)); });
mustFail("D232: a code reset control with restart", "cases", C227_PEN, c232Req((r, at) => { at("reset-code-known").restart = true; }), "comes right after the actor's own code request");
mustFail("D232: the forgot before the forged resets carries at", "cases", C227_PEN, c232Req((r, at) => { delete at("tick-2").at; at("forgot-known").at = 180; }), "comes right after the actor's own code request");
mustFail("D232: the forgot before the forged resets not served", "cases", C227_PEN, c225Answer(`${PEN}expected.member.protocol.json`, "forgot-known", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 422; st.body = { errors: { phone: ["x"] } }; }), "comes right after the actor's own code request");
mustFail("D232: the forgot before the forged resets held back", "cases", C227_PEN, c232Req((r, at) => { at("tick-2").at = 120; }), "is an actual send");
mustFail("D232: a code reset control served", "cases", C227_PEN, c225Answer(`${PEN}expected.member.protocol.json`, "reset-code-known", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 200; }), "refused for its code (422), past the token");
mustFail("D232: a code reset control refused for its password", "cases", C227_PEN, c225Answer(`${PEN}expected.member.protocol.json`, "reset-code-known", (st) => { st.body.errors = { password: ["x"] }; }), "refused for the code alone");
mustFail("D232: a forged code reset without a code", "cases", C227_PEN, c232Req((r, at) => { delete at("reset-code-no-csrf").body.values.code; }), "a forged code submit sends a code");
mustFail("D231: a code control with restart", "cases", C227_PEN, c232Req((r, at) => { at("code-known").restart = true; }), "comes right after the actor's own code request");
// D233: a code page visited before any request for a code redirects to the number form.
const c233 = (id, change) => c225Answer(`${PEN}expected.member.protocol.json`, id, change);
const M233 = "before any request for its code redirects (303)";
mustFail("D233: the code page served before any request", "cases", C227_PEN, c233("code-page-unrequested", (st) => { delete st.location; st.status = 200; }), M233);
mustFail("D233: the reset page served before any request", "cases", C227_PEN, c233("reset-page-unrequested", (st) => { delete st.location; st.status = 200; }), M233);
mustFail("D233: the code page redirected with 302", "cases", C227_PEN, c233("code-page-unrequested", (st) => { st.status = 302; }), M233);
mustFail("D233: the reset page redirected with 302", "cases", C227_PEN, c233("reset-page-unrequested", (st) => { st.status = 302; }), M233);
mustFail("D233: the reset page served after a code login", "cases", C227_PEN, c233("reset-page-after-code-request", (st) => { delete st.location; st.status = 200; }), M233);
mustFail("D233: the code page answered by statusIn", "cases", C227_PEN, c233("code-page-unrequested", (st) => { delete st.status; delete st.location; st.statusIn = [200, 302, 303]; }), M233);
mustFail("D233: the code page redirected to the login", "cases", C227_PEN, c233("code-page-unrequested", (st) => { st.location = "/login"; }), "redirects (303) to /login/code-request");
mustFail("D233: the reset page redirected to the code sign-in", "cases", C227_PEN, c233("reset-page-unrequested", (st) => { st.location = "/login/code-request"; }), "redirects (303) to /forgot-password");
mustFail("D233: a looser robots rule", "cases", C227_PEN, c233("code-page-unrequested", (st) => { st.headersLike["X-Robots-Tag"] = "noindex"; }), "with exactly the robots rule pinned");
mustFail("D233: another headersLike rule", "cases", C227_PEN, c233("code-page-unrequested", (st) => { st.headersLike["Cache-Control"] = "no-store"; }), "with exactly the robots rule pinned");
mustFail("D233: a redirect with a body pin", "cases", C227_PEN, c233("reset-page-unrequested", (st) => { st.body = {}; }), "no body, schema or other key");
mustFail("D233: a redirect with ignore", "cases", C227_PEN, c233("reset-page-unrequested", (st) => { st.ignore = ["/x"]; }), "no body, schema or other key");
mustFail("D233: an unrequested visit as plain JSON", "cases", C227_PEN, c232Req((r, at) => { at("code-page-unrequested").headers = { Accept: "application/json" }; }), "a plain Inertia visit of the code page");
mustFail("D233: an unrequested visit with a query", "cases", C227_PEN, c232Req((r, at) => { at("code-page-unrequested").url = "/login/code?x=1"; }), "a plain Inertia visit of the code page");
mustFail("D233: an unrequested visit with restart", "cases", C227_PEN, c232Req((r, at) => { at("reset-page-unrequested").restart = true; }), "a plain Inertia visit of the code reset page");
mustFail("D233: the case without the unrequested code page", "cases", C227_PEN, c226Drop(PEN, ["code-page-unrequested"]), "visits the code page before any request");
mustFail("D233: the case without the unrequested reset page", "cases", C227_PEN, c226Drop(PEN, ["reset-page-unrequested"]), "visits the code reset page before any request");
mustFail("D233: the unrequested code page after the code login", "cases", C227_PEN, c226Move(PEN, ["code-page-unrequested"], "code-known"), "visits the code page before any request");
mustFail("D233: the case without the reset page after a code login", "cases", C227_PEN, c226Drop(PEN, ["reset-page-after-code-request"]), "visits the code reset page after a code login");
// D234: a wrong code after a sign-up pair answers alike for the actor's number and a new one.
const c234 = (id, change) => c225Answer(`${PEN}expected.member.protocol.json`, id, change);
const M234 = "a code submit answers";
mustFail("D234: the code after the known sign-up served", "cases", C227_PEN, c234("code-after-register-known", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 200; }), M234);
mustFail("D234: the code after the unknown sign-up served", "cases", C227_PEN, c234("code-after-register-unknown", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 200; }), M234);
mustFail("D234: the code after the known sign-up refused for its password", "cases", C227_PEN, c234("code-after-register-known", (st) => { st.body.errors = { password: ["x"] }; }), M234);
mustFail("D234: the code after the unknown sign-up refused with another message", "cases", C227_PEN, c234("code-after-register-unknown", (st) => { st.body.errors.code = ["x"]; }), M234);
mustFail("D234: a code pair after a sign-up without a password", "cases", C227_PEN, c232Req((r, at) => { for (const id of ["code-after-register-known", "code-after-register-unknown"]) { delete at(id).body.values.password; delete at(id).body.values.password_confirmation; } }), "a code pair after a sign-up pair sends the code, a new password");
mustFail("D234: a code pair after a sign-up with a mismatched confirmation", "cases", C227_PEN, c232Req((r, at) => { for (const id of ["code-after-register-known", "code-after-register-unknown"]) at(id).body.values.password_confirmation = "Other-Pass-7104"; }), "a code pair after a sign-up pair sends the code, a new password");
mustFail("D234: a code pair after a sign-up with the actor's password", "cases", C227_PEN, c232Req((r, at) => { for (const id of ["code-after-register-known", "code-after-register-unknown"]) { at(id).body.values.password = "Synthetic-Pass-4821"; at(id).body.values.password_confirmation = "Synthetic-Pass-4821"; } }), "a code pair after a sign-up pair sends the code, a new password");
mustFail("D234: a code pair after a sign-up with a name", "cases", C227_PEN, c232Req((r, at) => { for (const id of ["code-after-register-known", "code-after-register-unknown"]) at(id).body.values.name = "New Person"; }), "a code pair after a sign-up pair sends the code, a new password");
mustFail("D234: a code pair after a sign-up with a real-looking code", "cases", C227_PEN, c232Req((r, at) => { for (const id of ["code-after-register-known", "code-after-register-unknown"]) at(id).body.values.code = "123456"; }), "an all-zero code");
mustFail("D234: the unknown code after the sign-up with restart", "cases", C227_PEN, c232Req((r, at) => { at("code-after-register-unknown").restart = true; }), "no time passes and no restart");
mustFail("D234: the unknown code after the sign-up with a clock jump", "cases", C227_PEN, c232Req((r, at) => { at("code-after-register-unknown").at = 999999; }), "no time passes");
mustFail("D234: the unknown code twin before the unknown sign-up", "cases", C227_PEN, c226Move(PEN, ["code-after-register-unknown"], "register-unknown"), "the unknown code twin follows the unknown twin");
mustFail("D234: a code pair after a sign-up outside the leak scan", "cases", C227_PEN, () => editJson(`${PEN}case.json`, (c) => { c.leaks[0].steps = c.leaks[0].steps.filter((x) => x !== "code-after-register-known"); }), "a leak on every step");
mustFail("D234: the case without the code pair after a sign-up", "cases", C227_PEN, c226Drop(PEN, ["code-after-register-known", "code-after-register-unknown"]), "no JSON wrong-code pair right after a sign-up pair");
mustFail("D234: the password a sign-up code pair tried signs in", "cases", C227_PEN, c234("login-sign-up-password", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 200; st.schema = "auth.schema.json#/$defs/response"; st.body = { redirect: "/dashboard" }; }), "that a code pair after a sign-up (D234) tried");
mustFail("D234: the case without the sign-in with the sign-up code pair's password", "cases", C227_PEN, c226Drop(PEN, ["login-sign-up-password"]), "that a code pair after a sign-up (D234) tried");
mustFail("D234: another step in the phone sign-up window", "cases", C227_PEN, c232Req((r, at) => { const i = r.steps.findIndex((x) => x.id === "code-after-register-unknown"); r.steps.splice(i + 1, 0, { id: "window-extra", method: "GET", url: "/login", headers: { "X-Inertia": "true" } }); }), "only sign-up pairs, the code pairs after them and their visits run between");
mustFail("D234: the code pair after a sign-up moved past the home visit", "cases", C227_PEN, c226Move(PEN, ["code-after-register-known", "code-after-register-unknown"], "login-attempted-password"), "only sign-up pairs, the code pairs after them");
// D236: a password change is an actor change.
const PWC = "fixtures/access/password-change/";
const C236 = [`${PWC}request.json`, `${PWC}expected.member.protocol.json`, `${PWC}case.json`, `${PWC}input.json`];
const c236 = (id, change) => c225Answer(`${PWC}expected.member.protocol.json`, id, change);
const c236Req = (change) => () => editJson(`${PWC}request.json`, (r) => { change(r, (id) => r.steps.find((x) => x.id === id)); });
mustFail("D236: the page after a password change without clearHistory", "cases", C236, c236("after-change", (st) => { delete st.bodyValues; }), "the first page after a sign-in or a password change pins");
mustFail("D236: the page after a password change with clearHistory false", "cases", C236, c236("after-change", (st) => { st.bodyValues["/clearHistory"] = false; }), "the first page after a sign-in or a password change pins");
mustFail("D236: a password change answered 200", "cases", C236, c236("change", (st) => { delete st.location; st.status = 200; }), "a password change answers 303 to /profile/password and keeps the actor signed in");
mustFail("D236: a password change sent to the login page", "cases", C236, c236("change", (st) => { st.location = "/login"; }), "a password change answers 303 to /profile/password");
mustFail("D236: a refused password change sent elsewhere", "cases", C236, c236("change-wrong-current", (st) => { st.location = "/dashboard"; }), "a refused password change answers 303 to /profile/password");
mustFail("D236: a password change as plain JSON", "cases", C236, c236Req((r, at) => { at("change").headers = { Accept: "application/json" }; }), "a password change is an Inertia submit of exactly");
mustFail("D236: a password change with another key", "cases", C236, c236Req((r, at) => { at("change").body.values.name = "Member User"; }), "a password change is an Inertia submit of exactly");
mustFail("D236: a password change signed out", "cases", C236, c236Req((r, at) => { at("change").restart = true; }), "a password change is an Inertia submit of exactly");
mustFail("D236: the case without the refused change", "cases", C236, c226Drop(PWC, ["change-wrong-current", "after-wrong-current"]), "refused for a wrong current password alone");
mustFail("D236: the case without the served change", "cases", C236, c226Drop(PWC, ["change", "after-change"]), "has a served password change");
mustFail("D236: the case without the old password refused", "cases", C236, c226Drop(PWC, ["login-old-password"]), "signs in after the change, in a new browser session");
mustFail("D236: the case without the new password signing in", "cases", C236, c226Drop(PWC, ["login-new-password", "home-after-new-password"]), "signs in after the change, in a new browser session");
mustFail("D236: the old password still signs in", "cases", C236, c236("login-old-password", (st) => { st.status = 200; st.schema = "auth.schema.json#/$defs/response"; st.body = { redirect: "/dashboard" }; st.setCookies = "strict"; }), "login-old-password");
mustFail("D236: a change before the page after the sign-in", "cases", C236, c226Move(PWC, ["change", "after-change"], "home-after-login"), "a password change before a page visit after the sign-in");
mustFail("D236: the case without auth.password", "cases", C236, () => editJson(`${PWC}input.json`, (i) => { delete i.auth.password; }), "declares auth.password");
mustFail("D236: auth.password in a remember-device case", "cases", ["fixtures/access/two-factor-remember-device/input.json"], () => editJson("fixtures/access/two-factor-remember-device/input.json", (i) => { i.auth.password = { endpoint: "/_xk/profile/password", url: "/profile/password" }; }), "auth.password is modelled in an email case without");
mustFail("D236: the refused change without its errors pin", "cases", C236, c236("after-wrong-current", (st) => { delete st.has; }), "with has /props/errors/current_password");
mustFail("D236: the refused change's password signs in", "cases", C236, c236("login-refused-change-password", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 200; st.schema = "auth.schema.json#/$defs/response"; st.body = { redirect: "/dashboard" }; st.setCookies = "strict"; }), "login-refused-change-password");
mustFail("D236: the case without the refused change's password tried", "cases", C236, c226Drop(PWC, ["login-refused-change-password"]), "of the refused change, which is refused");
mustFail("D236: the refusal for a mismatched confirmation only", "cases", C236, c236Req((r, at) => { const v = at("change-wrong-current").body.values; v.current_password = "Synthetic-Pass-4821"; v.password_confirmation = "Synthetic-Mismatch-1"; }), "refused for a wrong current password alone");
mustFail("D236: a new password equal to the current one", "cases", C236, c236Req((r, at) => { const v = at("change-wrong-current").body.values; v.current_password = "Synthetic-Pass-4821"; v.password = "Synthetic-Pass-4821"; v.password_confirmation = "Synthetic-Pass-4821"; }), "a new password equal to the current one");
mustFail("D236: the actor signed out by the change", "cases", C236, c236("after-change", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 303; st.location = "/login"; }), "a signed-in visit is answered 200");
mustFail("D236: the new password refused", "cases", C236, c236("login-new-password", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 422; st.schema = "validation-error.schema.json"; st.body = { errors: { email: ["These credentials do not match our records."] } }; }), "login-new-password");
mustFail("D236: encryptHistory false after the change", "cases", C236, c236("after-change", (st) => { st.bodyValues["/encryptHistory"] = false; }), "the first page after a sign-in or a password change pins");
mustFail("D236: a refused change answered 422", "cases", C236, c236("change-wrong-current", (st) => { delete st.location; st.status = 422; }), "a refused password change answers 303");
mustFail("D236: a restart right after the change", "cases", C236, c236Req((r, at) => { at("after-change").restart = true; }), "restart before a page visit after the sign-in");
mustFail("D236: a change with sameAs", "cases", C236, c236Req((r, at) => { at("change").sameAs = "change-wrong-current"; }), "a password change is an Inertia submit of exactly");
mustFail("D236: a change after a remember-me sign-in", "cases", C236, c236Req((r, at) => { at("login").body.values.remember = true; }), "a password change after a remember-me sign-in or with two-factor is not modelled");
mustFail("D236: the case with a two-factor actor", "cases", C236.concat([`${PWC}actor.json`]), () => editJson(`${PWC}actor.json`, (a) => { a.member.twoFactorRequired = true; }), "runs an actor without two-factor");
mustFail("D236: auth.password on the login page", "cases", C236, () => editJson(`${PWC}input.json`, (i) => { i.auth.password.endpoint = "/_xk/auth/login"; }), "auth.password names a page and an endpoint of its own");
mustFail("D236: auth.password in a phone case", "cases", ["fixtures/access/phone-enumeration/input.json"], () => editJson("fixtures/access/phone-enumeration/input.json", (i) => { i.auth.password = { endpoint: "/_xk/profile/password", url: "/profile/password" }; }), "auth.password is modelled in an email case without");
mustFail("D236: auth.password in a mail case", "cases", ["fixtures/access/sign-up-link/input.json"], () => editJson("fixtures/access/sign-up-link/input.json", (i) => { i.auth.password = { endpoint: "/_xk/profile/password", url: "/profile/password" }; }), "auth.password is modelled in an email case without");
// D237: Range on the signed URLs of table cells and detail blocks.
const c237Drop = (dir, ids) => () => { for (const file of ["request.json", ...["manager", "readonly", "viewer"].map((a) => `expected.${a}.protocol.json`)]) editJson(`${dir}${file}`, (p) => { p.steps = p.steps.filter((x) => !ids.includes(x.id)); }); };
for (const [name, dir, step] of [["cells", SMC, smcStep], ["blocks", SMB, smbStep]]) {
  const files = [`${dir}request.json`, ...["manager", "readonly", "viewer"].map((a) => `${dir}expected.${a}.protocol.json`)];
  const served = (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 206; st.file = { kind: "png", range: { start: 0, end: 9 } }; st.headers = { "Content-Type": "image/png" }; };
  mustFail(`D237: a ranged ${name} URL with altered values served`, "cases", files, () => step("manager", "range-values", served), "a bare 404 with Cache-Control: no-store and Content-Range pinned absent");
  mustFail(`D237: a ranged ${name} URL without a session served`, "cases", files, () => step("manager", "range-guest", served), "a bare 404 with Cache-Control: no-store and Content-Range pinned absent");
  mustFail(`D237: a ranged ${name} URL in a new session served`, "cases", files, () => step("manager", "range-new-session", served), "a bare 404 with Cache-Control: no-store and Content-Range pinned absent");
  for (const id of ["range-values", "range-guest", "range-new-session"]) mustFail(`D237: ${id} in the ${name} case without Content-Range pinned`, "cases", files, () => step("manager", id, (st) => { delete st.headers["Content-Range"]; }), "Content-Range pinned absent");
  mustFail(`D237: a ranged ${name} URL served to an actor without it`, "cases", files, () => step("readonly", "range-png", served), "Content-Range pinned absent (unissued");
  mustFail(`D237: a served ${name} range refused`, "cases", files, () => step("manager", "range-png", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 404; st.headers = { "Cache-Control": "no-store", "Content-Range": null }; }), "statusIn");
  mustFail(`D237: a served ${name} range as the whole file`, "cases", files, () => step("manager", "range-png", (st) => { delete st.file.range; }), "statusIn");
  mustFail(`D237: the ${name} case without a served range`, "cases", files, c237Drop(dir, ["range-png"]), "range-served-inline");
  mustFail(`D237: the ${name} case without an attachment range`, "cases", files, c237Drop(dir, ["range-svg"]), "range-served-attachment");
  mustFail(`D237: the ${name} case without a range on altered values`, "cases", files, c237Drop(dir, ["range-values"]), "range-404-values");
  mustFail(`D237: the ${name} case without a session-less range`, "cases", files, c237Drop(dir, ["range-guest"]), "range-404-guest");
  mustFail(`D237: the ${name} case without a range in a new session`, "cases", files, c237Drop(dir, ["range-new-session"]), "range-404-session");
}
// D238: Range on spliced, peer and expired signed URLs of cells and blocks.
for (const [name, dir, step] of [["cells", SMC, smcStep], ["blocks", SMB, smbStep]]) {
  const files = [`${dir}request.json`, ...["manager", "readonly", "viewer"].map((a) => `${dir}expected.${a}.protocol.json`)];
  const served = (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 206; st.file = { kind: "png", range: { start: 0, end: 9 } }; st.headers = { "Content-Type": "image/png" }; };
  for (const [id, tag] of [["range-spliced", "range-404-spliced"], ["range-peer", "range-404-peer"], ["range-expired", "range-404-expired"]]) {
    mustFail(`D238: ${id} in the ${name} case served`, "cases", files, () => step("manager", id, served), "a bare 404 with Cache-Control: no-store and Content-Range pinned absent");
    mustFail(`D238: ${id} in the ${name} case without Content-Range pinned`, "cases", files, () => step("manager", id, (st) => { delete st.headers["Content-Range"]; }), "Content-Range pinned absent");
    mustFail(`D238: the ${name} case without ${id}`, "cases", files, c237Drop(dir, [id]), tag);
  }
  const req = (id, edit) => () => editJson(`${dir}request.json`, (r) => edit(r.steps.find((st) => st.id === id)));
  mustFail(`D238: range-expired in the ${name} case past the first minute`, "cases", files, req("range-expired", (st) => { st.at = 1300; }), "a ranged expired step is sent in the first minute");
  mustFail(`D238: range-expired in the ${name} case on a URL of the first session`, "cases", files, req("range-expired", (st) => { st.url = "{{png}}"; }), "has also expired");
  mustFail(`D238: range-spliced in the ${name} case after a restart`, "cases", files, req("range-spliced", (st) => { st.restart = true; }), "would be refused anyway");
  mustFail(`D238: range-peer in the ${name} case with altered values`, "cases", files, req("range-peer", (st) => { st.tamper = "values"; }), "so the actor is the only cause");
  mustFail(`D238: range-peer in the ${name} case served to an actor without it`, "cases", files, () => step("readonly", "range-peer", served), "Content-Range pinned absent (unissued");
  mustFail(`D238: range-spliced in the ${name} case with a body`, "cases", files, () => step("manager", "range-spliced", (st) => { st.body = { message: "Not Found" }; }), "a bare 404");
}
// D235: a repeated sign-up pair to a pending new number answers as before.
const M235 = "the unknown number answers unlike register-known-again";
mustFail("D235: the repeated new number told it is pending", "cases", C227_PEN, c234("register-unknown-again", (st) => { st.body.message = "A code was already sent to this number."; }), M235);
mustFail("D235: the repeated new number refused", "cases", C227_PEN, c234("register-unknown-again", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 422; st.schema = "validation-error.schema.json"; st.body = { errors: { phone: ["x"] } }; }), M235);
mustFail("D235: the repeated new number throttled", "cases", C227_PEN, c234("register-unknown-again", (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.status = 429; }), M235);
mustFail("D235: the case without the repeated sign-up pair", "cases", C227_PEN, c226Drop(PEN, ["register-known-again", "register-unknown-again"]), "repeats the new number of an earlier sign-up pair");
mustFail("D235: a repeat of a code-login unknown number", "cases", C227_PEN, c232Req((r, at) => { at("register-unknown-again").body.values.phone.number = "+380501230013"; }), "an unknown number is used by one twin only");
mustFail("D235: the repeat sends a code within the interval", "cases", C227_PEN, () => editJson(`${PEN}expected.member.protocol.json`, (p) => { const i = p.effects.sms.findIndex((x) => x.purpose === "sign-up"); p.effects.sms.splice(i + 1, 0, { number: "+380501230017", purpose: "sign-up" }); }), "effects.sms is exactly the codes D109 sends");
mustFail("D235: the repeated pair outside the leak scan", "cases", C227_PEN, () => editJson(`${PEN}case.json`, (c) => { c.leaks[0].steps = c.leaks[0].steps.filter((x) => x !== "register-unknown-again"); }), "a leak on every step");
mustFail("D235: a second wrong code after the held-back repeat", "cases", C227_PEN, c232Req((r, at) => { const i = r.steps.findIndex((x) => x.id === "register-unknown-again"); const k = r.steps.findIndex((x) => x.id === "register-known-again"); r.steps.splice(k + 1, 0, { ...structuredClone(at("code-after-register-known")), id: "code-again-known" }); r.steps.splice(i + 2, 0, { ...structuredClone(at("code-after-register-unknown")), id: "code-again-unknown", sameAs: "code-again-known" }); }), "at most one wrong code per pending request");
mustFail("D235: only an Inertia repeat", "cases", C227_PEN, () => { c226Drop(PEN, ["register-known-again", "register-unknown-again"])(); editJson(`${PEN}request.json`, (r) => { r.steps.find((x) => x.id === "register-unknown-inertia").body.values.phone.number = "+380501230017"; }); editJson(`${PEN}expected.member.protocol.json`, (p) => { p.effects.sms = p.effects.sms.filter((x) => x.number !== "+380501230018"); }); editJson(`${PEN}case.json`, (c) => { c.leaks[0].steps = c.leaks[0].steps.filter((x) => !x.endsWith("-again")); }); }, "no JSON sign-up pair that repeats");
mustFail("D235: a code login reuses the new number of a sign-up", "cases", C227_PEN, c232Req((r, at) => { at("code-login-unknown").body.values.phone.number = "+380501230017"; }), "an unknown number is used by one twin only");
// D239: the shaped ranges refused for another login session and past the lifetime of a signed URL.
{
  const files = [`${SM}request.json`, `${SM}expected.manager.protocol.json`, `${SM}expected.readonly.protocol.json`];
  const drop = (ids) => () => { for (const file of files) editJson(file, (p) => { p.steps = p.steps.filter((x) => !ids.includes(x.id)); }); };
  const served = (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.statusIn = [200, 206]; st.file = { kind: "png", range: { start: 60, end: 69 } }; st.headers = { "Content-Type": "image/png", "Cache-Control": "no-store" }; };
  for (const cause of ["session", "expired"]) {
    const suffix = cause === "session" ? "new-session" : "expired";
    for (const shape of ["tail", "reversed", "suffix", "open", "multi", "if-range"]) {
      const id = `range-${shape}-${suffix}`;
      mustFail(`D239: ${id} served`, "cases", files, () => d217Step(SM, id, served), `Content-Range pinned absent (${cause}, D217)`);
      mustFail(`D239: the case without ${id}`, "cases", files, drop([id]), `range-${shape}-404-${cause}`);
    }
    mustFail(`D239: range-tail-${suffix} answered 416`, "cases", files, () => d217Step(SM, `range-tail-${suffix}`, (st) => { st.status = 416; st.headers["Content-Range"] = "bytes */70"; }), `Content-Range pinned absent (${cause}, D217)`);
    const asked = (id, range) => () => editJson(`${SM}request.json`, (r) => { r.steps.find((x) => x.id === id).headers.Range = range; });
    for (const [shape, range] of [["suffix", "bytes=-0"], ["open", "bytes=70-"], ["tail", "bytes=70-1000"], ["reversed", "bytes=1000-0"], ["multi", "bytes=5-1,9-3"], ["multi", "bytes=0-1,900-901"], ["if-range", "bytes=1000-1009"], ["if-range", "bytes=9-0"]]) mustFail(`D239: range-${shape}-${suffix} as ${range} counted`, "cases", files, asked(`range-${shape}-${suffix}`, range), `range-${shape}-404-${cause}`);
    mustFail(`D239: range-reversed-${suffix} without Content-Range pinned`, "cases", files, () => d217Step(SM, `range-reversed-${suffix}`, (st) => { delete st.headers["Content-Range"]; }), "Content-Range pinned absent");
    mustFail(`D239: range-suffix-${suffix} with a body`, "cases", files, () => d217Step(SM, `range-suffix-${suffix}`, (st) => { st.body = { message: "Not Found" }; }), "a bare 404");
  }
  mustFail("D239: the case without the plain range in a new session", "cases", files, drop(["range-new-session"]), "range-404-session");
  mustFail("D239: the case without the plain expired range", "cases", files, drop(["range-expired"]), "range-404-expired");
  mustFail("D239: an expired shaped range on a URL of the first session", "cases", files, () => editJson(`${SM}request.json`, (r) => { r.steps.find((x) => x.id === "range-tail-expired").url = "{{png}}"; }), "has also expired");
  mustFail("D239: a new-session shaped range with altered values", "cases", files, () => editJson(`${SM}request.json`, (r) => { r.steps.find((x) => x.id === "range-tail-new-session").tamper = "values"; }), "would be refused anyway");
  mustFail("D239: a shaped range served to an actor without the field", "cases", files, () => smStep("expected.readonly.protocol.json", "range-multi-expired", served), "Content-Range pinned absent (unissued");
  mustFail("D239: a shaped range on a URL of a signed-out session", "cases", files, () => {
    for (const file of files) editJson(file, (p) => {
      const at = p.steps.findIndex((x) => x.id === "open-change");
      const copy = JSON.parse(JSON.stringify(p.steps.find((x) => x.id === "range-tail-new-session")));
      copy.id = "range-tail-out";
      if (copy.url) copy.url = "{{out}}";
      p.steps.splice(at + 1, 0, copy);
    });
  }, "has also signed out");
  mustFail("D239: the expired shaped ranges past the first minute", "cases", files, () => editJson(`${SM}request.json`, (r) => { r.steps.find((x) => x.id === "range-tail-expired").at = 1100; }), "a ranged expired step is sent in the first minute");
}
// D240: ranges refused after a sign-out and after an access change of a signed URL.
{
  const files = [`${SM}request.json`, `${SM}expected.manager.protocol.json`, `${SM}expected.readonly.protocol.json`];
  const drop = (ids) => () => { for (const file of files) editJson(file, (p) => { p.steps = p.steps.filter((x) => !ids.includes(x.id)); }); };
  const served = (st) => { for (const k of Object.keys(st)) if (k !== "id") delete st[k]; st.statusIn = [200, 206]; st.file = { kind: "png", range: { start: 60, end: 69 } }; st.headers = { "Content-Type": "image/png", "Cache-Control": "no-store" }; };
  mustFail("D240: range-signed-out served", "cases", files, () => d217Step(SM, "range-signed-out", served), "Content-Range pinned absent (signed-out, D217)");
  mustFail("D240: the case without range-signed-out", "cases", files, drop(["range-signed-out"]), "range-404-signed-out");
  for (const [suffix, cause] of [["signed-out", "signed-out"], ["moved", "revoked-scope"], ["stripped", "revoked-see"]]) {
    for (const shape of ["tail", "reversed", "suffix", "open", "multi", "if-range"]) {
      const id = `range-${shape}-${suffix}`;
      mustFail(`D240: ${id} served`, "cases", files, () => d217Step(SM, id, served), `Content-Range pinned absent (${cause}, D217)`);
      mustFail(`D240: the case without ${id}`, "cases", files, drop([id]), `range-${shape}-404-${cause}`);
    }
    mustFail(`D240: range-tail-${suffix} answered 416`, "cases", files, () => d217Step(SM, `range-tail-${suffix}`, (st) => { st.status = 416; st.headers["Content-Range"] = "bytes */70"; }), `Content-Range pinned absent (${cause}, D217)`);
    mustFail(`D240: range-multi-${suffix} as a degenerate multi-range counted`, "cases", files, () => editJson(`${SM}request.json`, (r) => { r.steps.find((x) => x.id === `range-multi-${suffix}`).headers.Range = "bytes=5-1,9-3"; }), `range-multi-404-${cause}`);
  }
  for (const [suffix, cause] of [["new-session", "session"], ["expired", "expired"], ["signed-out", "signed-out"], ["moved", "revoked-scope"], ["stripped", "revoked-see"]]) {
    mustFail(`D240: range-past-${suffix} answered 416`, "cases", files, () => d217Step(SM, `range-past-${suffix}`, (st) => { st.status = 416; st.headers["Content-Range"] = "bytes */70"; }), `Content-Range pinned absent (${cause}, D217)`);
    mustFail(`D240: the case without range-past-${suffix}`, "cases", files, drop([`range-past-${suffix}`]), `range-past-404-${cause}`);
  }
  for (const [suffix, cause] of [["signed-out", "signed-out"], ["moved", "revoked-scope"], ["stripped", "revoked-see"]]) {
    mustFail(`D240: range-reversed-${suffix} without Content-Range pinned`, "cases", files, () => d217Step(SM, `range-reversed-${suffix}`, (st) => { delete st.headers["Content-Range"]; }), `Content-Range pinned absent (${cause}, D217)`);
    mustFail(`D240: range-reversed-${suffix} without no-store`, "cases", files, () => d217Step(SM, `range-reversed-${suffix}`, (st) => { delete st.headers["Cache-Control"]; }), `Content-Range pinned absent (${cause}, D217)`);
  }
  mustFail("D240: the ranged steps after losing see sent after the plain one", "cases", files, () => { for (const file of files) editJson(file, (p) => { const i = p.steps.findIndex((x) => x.id === "signed-stripped"); const [plain] = p.steps.splice(i, 1); p.steps.splice(p.steps.findIndex((x) => x.id === "range-stripped"), 0, plain); }); }, "range-before-plain-revoked-see");
  mustFail("D240: a truncated ranged step after the sign-out", "cases", files, () => editJson(`${SM}request.json`, (r) => { r.steps.find((x) => x.id === "range-tail-signed-out").tamper = "truncate"; }), "the sign-out is the only cause (D162)");
  mustFail("D240: a truncated ranged step after an access change", "cases", files, () => editJson(`${SM}request.json`, (r) => { r.steps.find((x) => x.id === "range-tail-moved").tamper = "truncate"; }), "the change is the only cause (D153)");
  mustFail("D240: the access change URL never served before the change", "cases", files, drop(["signed-kept"]), "must have been served");
  for (const id of ["range-tail-moved", "range-multi-stripped"]) mustFail(`D240: ${id} served to an actor without the field`, "cases", files, () => smStep("expected.readonly.protocol.json", id, served), "Content-Range pinned absent (unissued");
  mustFail("D240: a ranged signed-out step without the signed-out cookies", "cases", files, () => editJson(`${SM}request.json`, (r) => { delete r.steps.find((x) => x.id === "range-tail-signed-out").jarFrom; }), "only steps with its cookies (jarFrom)");
  mustFail("D240: a shaped signed-out range served to an actor without the field", "cases", files, () => smStep("expected.readonly.protocol.json", "range-open-signed-out", served), "Content-Range pinned absent (unissued");
}
// D249: secret names, the changes block and the change log oracle.
{
  const SEC = "fixtures/change-log-secret/names/case.json";
  const CL = "fixtures/access/change-log/";
  const clRows = (actor, step, edit) => () => editJson(`${CL}expected.${actor}.${step}.rows.json`, edit);
  const clDetail = (actor, step, edit) => () => editJson(`${CL}expected.${actor}.${step}.schema.json`, edit);
  const clStep = (actor, id, edit) => () => editJson(`${CL}expected.${actor}.protocol.json`, (p) => { edit(p.steps.find((s) => s.id === id)); });
  mustFail("D249: api_token stored as not secret", "vectors", [SEC], () => editJson(SEC, (m) => { m.vectors.find((v) => v.input.name === "api_token").expected = false; }), "fixtures/change-log-secret/names/case.json vectors[");
  mustFail("D249: camelCase names not split", "vectors", ["scripts/lib.mjs"], () => editText("scripts/lib.mjs", (t) => t.replace('    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")\n    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")\n', "")), "fixtures/change-log-secret/names/case.json vectors[");
  mustFail("D249: a masked changed field with a value", "schema", ["schema/detail.schema.json"], () => editJson("schema/detail.schema.json", (d) => { delete d.$defs.changesItem.dependentSchemas; }), "changes-masked-with-value.json");
  mustFail("D249: an entry outside the scope in the manager's list", "cases", [`${CL}expected.manager.list.rows.json`], clRows("manager", "list", (r) => { r.rows[3].key = 5; }), "the answer is");
  mustFail("D249: a hidden entry counted in total", "cases", [`${CL}expected.manager.list.rows.json`], clRows("manager", "list", (r) => { r.meta.total = 8; }), "the answer is");
  mustFail("D249: a sensitive value shown without the unmask ability", "cases", [`${CL}expected.manager.entry-sensitive.schema.json`], clDetail("manager", "entry-sensitive", (d) => { d.blocks[1].items[0] = { label: "Price", name: "price", new: "6.00", old: "5.00" }; }), "the answer is");
  mustFail("D249: an update of hidden fields only shown", "cases", [`${CL}expected.manager.protocol.json`], clStep("manager", "entry-hidden-only", (s) => { s.status = 200; }), "the change log rules give 404");
  mustFail("D250: description is not the event", "schema", ["scripts/validate.mjs"], () => editText("scripts/validate.mjs", (t) => t.replace('  if (ref === "change-log") return value?.description === value?.event', '  if (false) return value?.description === value?.event')), "own-event-description.json");
  mustFail("D250: an own event in a changeLog seed", "cases", [`${CL}seed.sql`], () => editText(`${CL}seed.sql`, (t) => t.replace("(2, 'xk', 'updated', 'item', 1, 'updated',", "(2, 'xk', 'published', 'item', 1, 'published',")), "own event");
  mustFail("D249: a hidden entry with a body unlike an unknown one", "cases", [`${CL}expected.manager.protocol.json`], clStep("manager", "entry-out-of-scope", (s) => { s.body = { message: "Not found", reason: "scope" }; }), "carries no body beyond {message}");
  mustFail("D249: a hidden entry with another message than an unknown one", "cases", [`${CL}expected.manager.protocol.json`], clStep("manager", "entry-out-of-scope", (s) => { s.body = { message: "Outside your team" }; }), "differs from step");
  mustFail("D249: a change log answer without no-store", "cases", [`${CL}expected.manager.protocol.json`], clStep("manager", "list", (s) => { delete s.headers; }), "Cache-Control: no-store");
  mustFail("D249: the unregistered ability reaching a record outside the scope", "cases", [`${CL}expected.auditor.protocol.json`], clStep("auditor", "entry-out-of-scope", (s) => { s.status = 200; delete s.headers; }), "the change log rules give 404");
  mustFail("D249: a causer of another team named", "cases", [`${CL}expected.manager.entry-secret-changed.schema.json`], clDetail("manager", "entry-secret-changed", (d) => { d.blocks[0].items[3].value = { v: "Other Lead" }; }), "the answer is");
  mustFail("D249: the old access after a change", "cases", [`${CL}expected.manager.protocol.json`], clStep("manager", "entry-after-change", (s) => { s.status = 200; s.bodyFile = "expected.manager.entry-sensitive.schema.json"; s.schema = "detail.schema.json"; }), "the change log rules give 404");
}
// D245–D247: export cells and file names, NULLS last, Latin-only folding, the export and views oracles.
{
  const CSV = "fixtures/export/csv-cell/case.json";
  const FN = "fixtures/export/filename/case.json";
  const NL = "fixtures/sort/nulls/case.json";
  const vec = (file, i, edit) => () => editJson(file, (m) => { edit(m.vectors[i]); });
  const KEYS = "fixtures/dev-mcp/defs/redaction/valid/keys.json";
  const RED = "fixtures/dev-schema/redact/case.json";
  const SERVER = "fixtures/dev-mcp/valid/xitekit.json";
  mustFail("D248: the record label moved from data to keep", "vectors", [KEYS], () => editJson(KEYS, (t) => { t.data = t.data.filter((n) => n !== "model"); t.keep.push("model"); }), "page-schema keeps");
  mustFail("D248: a declared property left out of the table", "vectors", [KEYS], () => editJson(KEYS, (t) => { t.data = t.data.filter((n) => n !== "values"); }), "declared property values is in neither keep nor data");
  mustFail("D248: a property in both keep and data", "vectors", [KEYS], () => editJson(KEYS, (t) => { t.keep.push("values"); }), "values is in both keep and data");
  mustFail("D248: a detail page title kept", "vectors", [KEYS], () => editJson(KEYS, (t) => { t.recordRoot = t.recordRoot.filter((n) => n !== "title"); }), "page-schema keeps");
  mustFail("D248: a redaction vector that keeps a value", "vectors", [RED], vec(RED, 0, (v) => { v.expected.values = { name: "Alpha Widget" }; }), "fixtures/dev-schema/redact/case.json vectors[0]");
  const DPAGE = "fixtures/dev-docs/page/case.json";
  const DSEARCH = "fixtures/dev-docs/search/case.json";
  mustFail("D248: a child form handle kept", "vectors", [KEYS], () => editJson(KEYS, (t) => { t.data = t.data.filter((n) => n !== "parent"); t.keep.push("parent"); }), "dev-schema/redact/case.json vectors[");
  mustFail("D248: a consent request id kept", "vectors", [KEYS, RED], () => editJson(KEYS, (t) => { t.data = t.data.filter((n) => n !== "request"); t.keep.push("request"); }), "dev-schema/redact/case.json vectors[");
  mustFail("D248: a flag that keeps a string", "vectors", [KEYS], () => editJson(KEYS, (t) => { t.flags = t.flags.filter((n) => n !== "secret"); }), "dev-schema/redact/case.json vectors[");
  mustFail("D248: a case DSL name in the table", "vectors", [KEYS], () => editJson(KEYS, (t) => { t.keep.push("leaks"); }), "leaks is not a property of a wire schema");
  mustFail("D248: an href name that is data", "vectors", [KEYS], () => editJson(KEYS, (t) => { t.hrefs.push("values"); }), "values in hrefs, flags or recordRoot must be in keep");
  mustFail("D248: a case leak value survives", "vectors", ["fixtures/access/column-hidden/case.json"], () => editJson("fixtures/access/column-hidden/case.json", (m) => { m.leaks.push({ reason: "gate", values: ["Name"] }); }), "page-schema keeps \"Name\"");
  mustFail("D248: a docs page vector with the wrong title", "vectors", [DPAGE], vec(DPAGE, 0, (v) => { v.expected.title = "tables"; }), "fixtures/dev-docs/page/case.json vectors[0]");
  mustFail("D248: a search vector ranking text above a heading", "vectors", [DSEARCH], vec(DSEARCH, 0, (v) => { v.expected.reverse(); }), "fixtures/dev-docs/search/case.json vectors[0]");
  mustFail("D248: a dev MCP tool that writes", "schema", [SERVER], () => editJson(SERVER, (s) => { s.tools[0].annotations.readOnlyHint = false; }), "expected valid, but failed: dev-mcp/valid/xitekit.json");
  mustFail("D248: a dev MCP tool listed twice", "schema", [SERVER], () => editJson(SERVER, (s) => { s.tools.push(s.tools[0]); }), "listed twice");
  mustFail("D245: a formula written without the guard", "vectors", [CSV], vec(CSV, 1, (v) => { v.expected = "\"=HYPERLINK(\"\"https://example.com\"\")\""; }), "fixtures/export/csv-cell/case.json vectors[1]");
  mustFail("D245: a phone in a text column left unguarded", "vectors", [CSV], vec(CSV, 2, (v) => { v.expected = "+380501234567"; }), "fixtures/export/csv-cell/case.json vectors[2]");
  mustFail("D245: a file name without filename*", "vectors", [FN], vec(FN, 0, (v) => { v.expected = "attachment; filename=\"items-2026-12-04.csv\""; }), "fixtures/export/filename/case.json vectors[0]");
  mustFail("D247: NULLs first in ascending order", "vectors", [NL], vec(NL, 0, (v) => { v.expected = [[2, 4, 3, 1, 5]]; }), "fixtures/sort/nulls/case.json vectors[0]");
  mustFail("D247: ties of NULL by key descending", "vectors", [NL], vec(NL, 0, (v) => { v.expected = [[3, 1, 5, 4, 2]]; }), "fixtures/sort/nulls/case.json vectors[0]");
  mustFail("D247: Ukrainian ї folded to і", "vectors", ["fixtures/search/fold/yi/case.json"], () => editJson("fixtures/search/fold/yi/case.json", (m) => { m.expected_ids = [12]; }), "search/fold/yi");
  mustFail("D247: й folded to и", "vectors", ["fixtures/search/fold/plain-i/case.json"], () => editJson("fixtures/search/fold/plain-i/case.json", (m) => { m.expected_ids = [10, 11]; }), "search/fold/plain-i");
  mustFail("D245: a guarded title written bare", "vectors", [CSV], vec(CSV, 26, (v) => { v.expected = "\uff1dSUM(1)"; }), "vectors[26]");
  mustFail("D245: a leading dot kept after white space", "vectors", [FN], () => editJson(FN, (m) => { m.vectors.find((v) => v.input.base === ". .hidden").expected = "attachment; filename=\".hidden-2026-12-04.csv\"; filename*=UTF-8''.hidden-2026-12-04.csv"; }), "fixtures/export/filename/case.json");
  mustFail("D247: lodz folded to Łódź", "vectors", ["fixtures/search/fold/latin-only-l/case.json"], () => editJson("fixtures/search/fold/latin-only-l/case.json", (m) => { m.expected_ids = [12]; }), "search/fold/latin-only-l");
  mustFail("D247: ё folded to е", "vectors", ["fixtures/search/fold/yo/case.json"], () => editJson("fixtures/search/fold/yo/case.json", (m) => { m.expected_ids = [13]; }), "search/fold/yo");
  mustFail("D246: a default view state over 4096 bytes accepted", "schema", ["scripts/lib.mjs"], () => editText("scripts/lib.mjs", (s) => s.replace('  problems.push(...viewStateProblems("views.defaultState", table.views?.defaultState));\n', "")), "views-default-state-4097-bytes");

  const TE = "fixtures/access/table-export/";
  const teFiles = [`${TE}request.json`, `${TE}expected.admin.protocol.json`, `${TE}expected.manager.protocol.json`, `${TE}expected.readonly.protocol.json`];
  const teStep = (actor, id, edit) => () => editJson(`${TE}expected.${actor}.protocol.json`, (p) => { edit(p.steps.find((s) => s.id === id)); });
  mustFail("D245: a hidden column in the manager's file", "cases", teFiles, teStep("manager", "csv", (s) => { s.export.rows = s.export.rows.map((r, i) => [...r, i === 0 ? "Internal Code" : "AC-001"]); }), "the file is");
  mustFail("D245: a masked phone exported raw", "cases", teFiles, teStep("manager", "xlsx", (s) => { s.export.rows[2][3] = { s: "+380501234567" }; }), "the file is");
  mustFail("D245: a formula cell without the guard", "cases", teFiles, teStep("manager", "selection", (s) => { s.export.rows[1][2] = { f: "HYPERLINK(1)" }; }), "the file is");
  mustFail("D245: a CSV formula without the leading quote", "cases", teFiles, teStep("manager", "csv-hidden-sort", (s) => { s.export.rows[1][2] = s.export.rows[1][2].replace(/^'/, ""); }), "the file is");
  mustFail("D245: an export refusal without no-store", "cases", teFiles, teStep("readonly", "csv", (s) => { delete s.headers; }), "no-store");
  mustFail("D245: the export served to an actor without the export ability", "cases", teFiles, teStep("readonly", "xlsx", (s) => { s.status = 200; }), "gets 200");
  mustFail("D245: the selection ignored by the export", "cases", teFiles, teStep("manager", "selection", (s) => { s.export.rows.push([{ n: "6" }, { s: "Zeta Set" }, { s: "Plain, \"quoted\" note" }, { s: "•••• 0111" }, { s: "draft" }]); }), "the file is");
  mustFail("D245: a file name with the table title", "cases", teFiles, teStep("manager", "xlsx", (s) => { s.headers["Content-Disposition"] = "attachment; filename=\"Items.xlsx\""; }), "Content-Disposition");
  mustFail("D245: an unmask holder's file with the clear phone", "cases", teFiles, () => editJson(`${TE}expected.admin.protocol.json`, (p) => { const s = p.steps.find((x) => x.export); s.export.rows = s.export.rows.map((r, i) => (i === 0 ? r : r.map((c) => (typeof c === "string" && c.startsWith("•") ? "'+380501234567" : c?.s?.startsWith?.("•") ? { s: "+380501234567" } : c)))); }), "");
  mustFail("D245: the format checked before the export ability", "cases", teFiles, teStep("readonly", "bad-format", (s) => { s.status = 400; }), "gets 400");
  mustFail("D245: the case without the invalid filter", "cases", teFiles, () => { for (const file of teFiles) editJson(file, (p) => { p.steps = p.steps.filter((s) => s.id !== "filter-invalid"); }); }, "missing");
  mustFail("D245: the export key sent to an actor without the ability", "cases", [`${TE}expected.readonly.schema.json`], () => editJson(`${TE}expected.readonly.schema.json`, (s) => { s.export = { formats: ["csv", "xlsx"], maxRows: 4 }; }), "only an actor with the export ability");

  const TV = "fixtures/access/table-views/";
  const tvFiles = [`${TV}request.json`, `${TV}expected.admin.protocol.json`, `${TV}expected.manager.protocol.json`, `${TV}expected.remote.protocol.json`];
  const tvStep = (actor, id, edit) => () => editJson(`${TV}expected.${actor}.protocol.json`, (p) => { edit(p.steps.find((s) => s.id === id)); });
  mustFail("D246: a colleague's view listed", "cases", tvFiles, tvStep("manager", "list", (s) => { s.body.items.push({ default: false, id: "vw-placeholder-0000000", name: "Colleague view", state: [] }); s.ignore.push(`/items/${s.body.items.length - 1}/id`); }), "the answer is");
  mustFail("D246: a hidden column's filter stored", "cases", tvFiles, tvStep("manager", "create", (s) => { s.body.view.state.push(["filter[internal_code]", "AC"]); s.body.meta.ignored.shift(); }), "the answer is");
  mustFail("D246: page kept in a view", "cases", tvFiles, tvStep("admin", "create", (s) => { s.body.view.state.push(["page", "2"]); s.body.meta.ignored = s.body.meta.ignored.filter((i) => i.param !== "page"); if (s.body.meta.ignored.length === 0) delete s.body.meta; }), "the answer is");
  mustFail("D246: a colleague's view opened by id", "cases", tvFiles, tvStep("manager", "peer-get", (s) => { s.status = 200; }), "gets 200");
  mustFail("D246: a colleague's view deleted", "cases", tvFiles, tvStep("remote", "peer-delete", (s) => { s.status = 204; }), "gets 204");
  mustFail("D246: an unknown view id without no-store", "cases", tvFiles, tvStep("admin", "unknown-get", (s) => { delete s.headers; }), "no-store");
  mustFail("D246: a view id compared", "cases", tvFiles, tvStep("admin", "create", (s) => { s.ignore = []; }), "server-generated and opaque");
  mustFail("D246: a stored pair shown after an access change", "cases", tvFiles, tvStep("admin", "list-after-change", (s) => { s.body.items[0].state.push(["filter[internal_code]", "AC"]); }), "the answer is");
  mustFail("D246: an eleventh view kept past max", "cases", tvFiles, tvStep("manager", "limit", (s) => { for (const k of Object.keys(s)) if (k !== "id") delete s[k]; s.status = 201; s.headers = { "Cache-Control": "no-store" }; }), "gets 201");
  mustFail("D246: a value over 1000 code points stored", "cases", tvFiles, tvStep("manager", "state-long", (s) => { s.status = 201; delete s.body; delete s.schema; }), "gets 201");
  mustFail("D246: a control character in a sort value stored", "cases", tvFiles, tvStep("admin", "state-sort-control", (s) => { s.status = 201; delete s.body; delete s.schema; }), "gets 201");
  mustFail("D246: a forged PUT served", "cases", tvFiles, tvStep("manager", "default-second-no-csrf", (s) => { s.status = 200; }), "bare 419");
  mustFail("D246: a colleague's name counted as taken", "cases", tvFiles, tvStep("remote", "create-peer-name", (s) => { for (const k of Object.keys(s)) if (k !== "id" && k !== "headers") delete s[k]; s.status = 422; s.schema = "validation-error.schema.json"; s.body = { errors: { name: ["You already have a view with this name."] } }; }), "gets 422");
  mustFail("D246: the default state shown unreduced after an access change", "cases", tvFiles, tvStep("admin", "page-after-change", (s) => { s.bodyValues["/props/schema/views"].defaultState.push(["filter[internal_code]", "AC"]); }), "D246 item 6");
  mustFail("D246: the case without the page visits of the default view", "cases", [...tvFiles, `${TV}case.json`], () => {
    for (const file of tvFiles) editJson(file, (p) => { p.steps = p.steps.filter((s) => !["page-default", "page-after-change"].includes(s.id)); });
    editJson(`${TV}case.json`, (m) => { for (const leak of m.leaks) if (leak.steps) leak.steps = leak.steps.filter((id) => !["page-default", "page-after-change"].includes(id)); });
  }, "default-state");
  mustFail("D246: views sent in the schema without a declaration", "cases", [`${TV}input.json`], () => editJson(`${TV}input.json`, (i) => { delete i.table.views; }), "D246");
}
console.log(`check-gates: ${passed} gate test(s) passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
