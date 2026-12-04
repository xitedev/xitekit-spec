import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const schemaDir = join(root, "schema");
export const fixturesDir = join(root, "fixtures");

export function listFiles(dir, predicate = () => true) {
  if (!existsSync(dir)) {
    return [];
  }
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFiles(path, predicate));
    } else if (predicate(entry.name, path)) {
      out.push(path);
    }
  }
  return out.sort();
}

export function loadJson(path) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, "utf8")) };
  } catch (error) {
    return { ok: false, error };
  }
}

export function rel(from, path) {
  return relative(from, path).replaceAll("\\", "/");
}

export function schemaIdFromFile(path) {
  return rel(schemaDir, path).replace(/\.schema\.json$/, "");
}

export function createAjv() {
  // strictRequired rejects the standard `if/then: {required}` pattern, so it stays off.
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
  addFormats(ajv);
  return ajv;
}

/**
 * Loads every schema into one Ajv instance so cross-file `$ref`s resolve by `$id`.
 * Returns the instance, a map of schema id (file stem) to `$id`, and load errors.
 */
export function loadSchemas() {
  const ajv = createAjv();
  const ids = new Map();
  const errors = [];
  for (const file of listFiles(schemaDir, (name) => name.endsWith(".schema.json"))) {
    const loaded = loadJson(file);
    if (!loaded.ok) {
      errors.push(`${rel(root, file)}: not JSON (${loaded.error.message})`);
      continue;
    }
    const schema = loaded.value;
    if (schema.$schema !== "https://json-schema.org/draft/2020-12/schema") {
      errors.push(`${rel(root, file)}: $schema must be JSON Schema 2020-12`);
      continue;
    }
    if (typeof schema.$id !== "string" || !schema.$id.endsWith(`/${basename(file)}`)) {
      errors.push(`${rel(root, file)}: $id must end with /${basename(file)}`);
      continue;
    }
    try {
      ajv.addSchema(schema);
      ids.set(schemaIdFromFile(file), schema.$id);
    } catch (error) {
      errors.push(`${rel(root, file)}: ${error.message}`);
    }
  }
  return { ajv, ids, errors };
}

const CASE_FILES = new Map([
  ["case.json", "case"],
  ["input.json", "case-input"],
  ["actor.json", "case-actors"],
  ["request.json", "case-request"],
]);

const EXPECTED = /^expected\.([A-Za-z_][A-Za-z0-9_]*)(?:\.[a-z][a-z0-9-]*)?\.(protocol|schema|rows)\.json$/;

/**
 * Decides which schema validates a fixture file and whether it must pass.
 *
 * - Conformance files are recognised by name (`case.json`, `input.json`, `actor.json`,
 *   `request.json`, `expected.<actor>.{protocol,schema,rows}.json`) and must be valid.
 * - Unit fixtures live in `fixtures/<schema>/` (root) or `fixtures/<schema>/defs/<def>/`,
 *   as `valid*.json` / `invalid*.json` or inside `valid/` / `invalid/` directories.
 */
export function classifyFixture(path, value) {
  const name = basename(path);
  const parent = basename(dirname(path));
  const inUnitDir = parent === "valid" || parent === "invalid";
  const known = inUnitDir ? undefined : CASE_FILES.get(name);
  if (known) {
    return { schemaId: known, ref: known, expectValid: true, conformance: true };
  }
  const expected = inUnitDir ? null : EXPECTED.exec(name);
  if (expected) {
    const part = expected[2];
    if (part === "protocol") {
      return { schemaId: "case-protocol", ref: "case-protocol", expectValid: true, conformance: true };
    }
    if (part === "rows") {
      return { schemaId: "table-data", ref: "table-data", expectValid: true, conformance: true };
    }
    const kind = value && typeof value === "object" ? value.kind : undefined;
    // Auth and profile pages are `kind: "form"` with a `preset`; there is no auth kind on the wire.
    const schemaId = kind === "table" || kind === "form" || kind === "dashboard" ? kind : null;
    if (!schemaId) {
      return { error: `cannot pick a schema for ${name}: unknown kind ${JSON.stringify(kind)}` };
    }
    return { schemaId, ref: schemaId, expectValid: true, conformance: true };
  }

  const segments = rel(fixturesDir, path).split("/");
  const schemaId = segments[0];
  let ref = schemaId;
  let rest = segments.slice(1);
  if (rest[0] === "defs") {
    if (rest.length < 3) {
      return { error: "defs fixtures must live in fixtures/<schema>/defs/<def>/" };
    }
    ref = `${schemaId}#/$defs/${rest[1]}`;
    rest = rest.slice(2);
  }
  const leaf = rest[rest.length - 1];
  let expectValid;
  if (rest.length === 1) {
    if (leaf.startsWith("invalid")) {
      expectValid = false;
    } else if (leaf.startsWith("valid")) {
      expectValid = true;
    }
  } else if (rest.length === 2 && (rest[0] === "valid" || rest[0] === "invalid")) {
    expectValid = rest[0] === "valid";
  }
  if (expectValid === undefined) {
    return {
      error: "unit fixtures must be valid*.json / invalid*.json or live in valid/ or invalid/",
    };
  }
  return { schemaId, ref, expectValid, conformance: false };
}

export function resolveRef(ids, ref) {
  const [schemaId, pointer] = ref.split("#");
  const id = ids.get(schemaId);
  if (!id) {
    return null;
  }
  return pointer ? `${id}#${pointer}` : id;
}

export function readText(path) {
  return readFileSync(path, "utf8");
}

/**
 * Cross-key rules of a SearchSpec that JSON Schema cannot express. Every `allowlist`,
 * `normalize` and `strategy` key must be declared in `fields`, `exact` or a relation's
 * `fields` (as `path.field`). Returns a list of problems; empty means consistent.
 */
export function searchSpecProblems(spec) {
  if (!spec || typeof spec !== "object") return [];
  const declared = new Set([
    ...(spec.fields ?? []),
    ...(spec.exact ?? []),
    ...(spec.relations ?? []).flatMap((r) => (r.fields ?? []).map((f) => `${r.path}.${f}`)),
  ]);
  const problems = [];
  for (const key of spec.allowlist ?? []) {
    if (!declared.has(key)) problems.push(`allowlist key ${key} is not in fields, exact or relations`);
  }
  for (const map of ["normalize", "strategy"]) {
    for (const key of Object.keys(spec[map] ?? {})) {
      if (!declared.has(key)) problems.push(`${map} key ${key} is not in fields, exact or relations`);
    }
  }
  return problems;
}

/**
 * Cross-item rules of a dashboard that JSON Schema cannot express: widget ids are unique
 * within the page, and so are the `table.id` values of embedded table widgets (selection
 * state is keyed by table id and actor). Every `span` is measured in `grid.cols` (12 when
 * `grid` is absent) and may not exceed it. Embedded tables also follow the SearchSpec rules.
 * Returns a list of problems; empty means consistent.
 */
export const DEFAULT_GRID_COLS = 12;
export function dashboardProblems(page) {
  if (!page || typeof page !== "object" || !Array.isArray(page.widgets)) return [];
  const problems = [];
  const widgetIds = new Set();
  const tableIds = new Set();
  const cols = page.grid?.cols ?? DEFAULT_GRID_COLS;
  for (const widget of page.widgets) {
    if (widgetIds.has(widget?.id)) problems.push(`widget id ${widget.id} is not unique`);
    widgetIds.add(widget?.id);
    if (typeof widget?.span === "number" && widget.span > cols) {
      problems.push(`widget ${widget.id}: span ${widget.span} exceeds grid.cols ${cols}`);
    }
    const tableId = widget?.table?.id;
    if (tableId !== undefined) {
      if (tableIds.has(tableId)) problems.push(`embedded table id ${tableId} is not unique`);
      tableIds.add(tableId);
      problems.push(...searchSpecProblems(widget.table.search).map((p) => `widget ${widget.id}: ${p}`));
    }
  }
  return problems;
}

/**
 * Names of the password inputs of a form or field list: every `text` field with
 * `inputType: "password"`, plus `<name>_confirmation` for a field with `confirmation: true`.
 */
export function passwordFieldNames(fields) {
  const names = [];
  for (const field of Array.isArray(fields) ? fields : []) {
    if (field?.type !== "text" || field.inputType !== "password" || typeof field.name !== "string") continue;
    names.push(field.name);
    if (field.confirmation === true) names.push(`${field.name}_confirmation`);
  }
  return names;
}

/**
 * D20: a password value is never sent back to the client. In `values` (initial values, the
 * old input after a failed page submit, a resolve patch) every password input is absent,
 * `""` or null. Returns a list of problems; empty means consistent.
 */
export function passwordValueProblems(form) {
  if (!form || typeof form !== "object" || !form.values || typeof form.values !== "object") return [];
  const problems = [];
  for (const name of passwordFieldNames(form.fields)) {
    const value = form.values[name];
    if (value !== undefined && value !== null && value !== "") {
      problems.push(`password input ${name} carries a value; password values are never echoed (D20)`);
    }
  }
  return problems;
}
