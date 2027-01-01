import { createHmac } from "node:crypto";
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
 * - Consumer fixtures (D115) live in `fixtures/<schema>/consumer/` as `{unknown, payload}`.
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
    const schemaId = kind === "table" || kind === "form" || kind === "dashboard" || kind === "detail" ? kind : null;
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
  if (rest.length === 2 && rest[0] === "consumer") {
    // D115: a payload of a later minor with the unknown keys it adds; consumers ignore them.
    return { schemaId, ref, consumer: true, conformance: false };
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

// ISO 4217 List One (published 2026-09-17): every code with a numeric minor unit. Funds,
// metals and test codes with minor unit "N.A." (XAU, XDR, XTS, XXX, ...) are not money here.
// The canonical scale is this ISO minor unit, as in brick/money; CLDR digits (Intl) differ
// for AFN, ALL, COP, HUF, IDR, IQD, IRR, KPW, LAK, LBP, MGA, MMK, PKR, SOS, SYP and YER
// and are used only to format.
export const ISO_4217_EDITION = "2026-09-17";
export const ISO_4217_MINOR = new Map([
  ..."BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF".split(" ").map((c) => [c, 0]),
  ...(
    "AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BMD BND BOB BOV BRL BSD BTN BWP BYN BZD CAD CDF CHE CHF " +
    "CHW CNY COP COU CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL " +
    "HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP MRU " +
    "MUR MVR MWK MXN MXV MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD RUB SAR SBD SCR " +
    "SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD USN UYU UZS VED " +
    "VES WST XAD XCD XCG YER ZAR ZMW ZWG"
  ).split(" ").map((c) => [c, 2]),
  ..."BHD IQD JOD KWD LYD OMR TND".split(" ").map((c) => [c, 3]),
  ..."CLF UYW".split(" ").map((c) => [c, 4]),
]);
/** Scale problems of a money amount string: it must have exactly the ISO 4217 minor unit of its currency (S4, D19). */
function moneyScaleProblems(where, amount, currency) {
  const minor = ISO_4217_MINOR.get(currency);
  if (minor === undefined) return [`${where}: ${currency} has no ISO 4217 minor unit, so it is not money`];
  const scale = typeof amount === "string" && amount.includes(".") ? amount.split(".")[1].length : 0;
  return scale === minor ? [] : [`${where}: amount ${amount} must have exactly ${minor} decimal place(s) for ${currency} (ISO 4217 minor unit)`];
}

/**
 * Cross-item rules of a dashboard that JSON Schema cannot express: widget ids are unique
 * within the page, and so are the `table.id` values of embedded table widgets (selection
 * state is keyed by table id and actor). Every `span` is measured in `grid.cols` (12 when
 * `grid` is absent) and may not exceed it. Embedded tables also follow the SearchSpec rules. A money
 * stat amount, and its delta when it has no `unit`, has exactly the ISO 4217 minor unit as scale. D100: `buttons` keys are unique.
 * Returns a list of problems; empty means consistent.
 */
export const DEFAULT_GRID_COLS = 12;
// D112 item 8: the page query names a `history` widget namespace may not take (D72).
const HISTORY_RESERVED = new Set(["filter", "search", "sort", "page", "strict"]);
export function dashboardProblems(page) {
  if (!page || typeof page !== "object" || !Array.isArray(page.widgets)) return [];
  const problems = [];
  const widgetIds = new Set();
  const tableIds = new Set();
  const cols = page.grid?.cols ?? DEFAULT_GRID_COLS;
  const buttonKeys = new Set();
  for (const button of Array.isArray(page.buttons) ? page.buttons : []) {
    if (button?.key === undefined) continue;
    if (buttonKeys.has(button.key)) problems.push(`button key ${button.key} is not unique (D100)`);
    buttonKeys.add(button.key);
  }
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
      problems.push(...tableProblems(widget.table).map((p) => `widget ${widget.id}: ${p}`));
    }
    if (widget?.type === "table" && widget.features?.history === true && HISTORY_RESERVED.has(widget.id)) problems.push(`widget ${widget.id}: a history widget id is none of the page query's own names (D72, D112)`);
    if (widget?.type === "stat") problems.push(...statMoneyProblems(`widget ${widget.id}`, widget));
    if (widget?.type === "chart") problems.push(...chartProblems(`widget ${widget.id}`, widget.data, widget.chart, widget.xType), ...chartAxisProblems(`widget ${widget.id}`, widget));
    if (widget?.type === "list") problems.push(...listProblems(`widget ${widget.id}`, widget));
    if (widget?.type === "progress") problems.push(...progressProblems(`widget ${widget.id}`, widget));
  }
  return problems;
}

/**
 * D120: `included` has an entry for every row under each applied name and no other row keys;
 * a to-many list names each related key once (keys compared as `String(key)`).
 */
export function includedProblems(data, includes) {
  if (!data?.included || typeof data.included !== "object" || !Array.isArray(data.rows)) return [];
  const problems = [];
  const rowKeys = data.rows.map((row) => String(row?.key));
  const refused = new Set((data.meta?.ignored ?? []).filter((entry) => entry?.param === "include").map((entry) => entry.value));
  const order = (a, b) => (typeof a === typeof b ? (a < b ? -1 : a > b ? 1 : 0) : typeof a === "number" ? -1 : 1);
  for (const [name, byRow] of Object.entries(data.included)) {
    if (!byRow || typeof byRow !== "object") continue;
    if (includes !== undefined && !(includes ?? []).includes(name)) problems.push(`included.${name}: not in the table's includes (D120)`);
    if (refused.has(name)) problems.push(`included.${name}: also listed in meta.ignored (D120)`);
    for (const key of rowKeys) if (!Object.hasOwn(byRow, key)) problems.push(`included.${name}: no entry for row ${key} (D120)`);
    for (const key of Object.keys(byRow)) if (!rowKeys.includes(key)) problems.push(`included.${name}: ${key} is no row of this answer (D120)`);
    const shapes = new Set(Object.values(byRow).filter((v) => v !== null).map((v) => (Array.isArray(v) ? "many" : "one")));
    if (shapes.size > 1) problems.push(`included.${name}: mixes to-one and to-many entries (D120)`);
    if (shapes.has("many") && Object.values(byRow).includes(null)) problems.push(`included.${name}: a to-many entry is a list, never null (D120)`);
    for (const [key, related] of Object.entries(byRow)) {
      if (!Array.isArray(related)) continue;
      const seen = related.map((r) => String(r?.key));
      if (new Set(seen).size !== seen.length) problems.push(`included.${name}.${key}: a related key occurs twice (D120)`);
      const keys = related.map((r) => r?.key);
      if (keys.some((k, i) => i > 0 && order(keys[i - 1], k) > 0)) problems.push(`included.${name}.${key}: related records are not ordered by key (D120)`);
    }
  }
  return problems;
}

/** D119: money values of list items are at the currency scale (as stats, D19). */
export function listProblems(where, list) {
  const items = Array.isArray(list?.items) ? list.items : [];
  return items.flatMap((item, index) => statMoneyProblems(`${where} item ${index}`, item));
}

/** D119: a progress bar has `max` > 0 and 0 <= `value` <= `max`, compared exactly. */
export function progressProblems(where, progress) {
  const { value, max } = progress ?? {};
  const isFigure = (v) => (typeof v === "number" && Number.isInteger(v)) || typeof v === "string";
  if (!isFigure(value) || !isFigure(max)) return [];
  const problems = [];
  if (compareFigures(max, 0) <= 0) problems.push(`${where}: max ${max} must be greater than 0 (D119)`);
  if (compareFigures(value, max) > 0) problems.push(`${where}: value ${value} exceeds max ${max} (D119)`);
  return problems;
}

/**
 * D19 money: the amount of a money stat (no `valueType`) and a money delta (no `unit`) are at
 * the canonical currency scale. Used for embedded stats and for lazy stat answers (D56).
 */
export function statMoneyProblems(where, stat) {
  if (!stat || stat.valueType !== undefined) return [];
  const money = stat.value && typeof stat.value === "object" ? stat.value : undefined;
  if (!money) return [];
  const problems = moneyScaleProblems(where, money.amount, money.currency);
  if (stat.delta && stat.delta.unit === undefined && typeof stat.delta.value === "string") {
    problems.push(...moneyScaleProblems(`${where} delta`, stat.delta.value, money.currency));
  }
  return problems;
}

/**
 * D54: section ids are unique, item names are unique across the page (an item name is the
 * `column` of a reveal request), an item `span` is at most its section's `columns`, and the
 * widgets follow the dashboard rules (unique ids and table ids, span <= grid.cols, money scale).
 * D77: the same for `meta` items and `blocks`: block ids unique across all blocks, `stat` and
 * `table` blocks checked as dashboard widgets, every span <= grid.cols, media ids unique per media block.
 */
export function detailProblems(page) {
  if (!page || typeof page !== "object") return [];
  const problems = [];
  const sectionIds = new Set();
  const names = new Set();
  for (const section of Array.isArray(page.sections) ? page.sections : []) {
    if (sectionIds.has(section?.id)) problems.push(`section id ${section.id} is not unique`);
    sectionIds.add(section?.id);
    for (const item of Array.isArray(section?.items) ? section.items : []) {
      if (names.has(item?.name)) problems.push(`item name ${item.name} is not unique`);
      names.add(item?.name);
      if (typeof item?.span === "number" && typeof section.columns === "number" && item.span > section.columns) {
        problems.push(`item ${item.name}: span ${item.span} exceeds section columns ${section.columns}`);
      }
    }
  }
  const keys = new Set();
  for (const button of Array.isArray(page.buttons) ? page.buttons : []) {
    if (button?.key === undefined) continue;
    if (keys.has(button.key)) problems.push(`button key ${button.key} is not unique (D39)`);
    keys.add(button.key);
  }
  if (Array.isArray(page.widgets)) problems.push(...dashboardProblems({ grid: page.grid, widgets: page.widgets }));
  for (const item of Array.isArray(page.meta) ? page.meta : []) {
    if (names.has(item?.name)) problems.push(`item name ${item.name} is not unique`);
    names.add(item?.name);
  }
  if (Array.isArray(page.blocks)) {
    const WIDGET_BLOCKS = new Set(["stat", "table", "chart"]);
    const widgets = page.blocks.filter((block) => WIDGET_BLOCKS.has(block?.type));
    problems.push(...dashboardProblems({ grid: page.grid, widgets }));
    const blockIds = new Set(widgets.map((block) => block?.id));
    const cols = page.grid?.cols ?? DEFAULT_GRID_COLS;
    for (const block of page.blocks) {
      if (WIDGET_BLOCKS.has(block?.type)) continue;
      if (blockIds.has(block?.id)) problems.push(`block id ${block.id} is not unique (D77)`);
      blockIds.add(block?.id);
      if (typeof block?.span === "number" && block.span > cols) {
        problems.push(`block ${block.id}: span ${block.span} exceeds grid.cols ${cols} (D77)`);
      }
      if (block?.type === "media") {
        const mediaIds = new Set();
        for (const media of Array.isArray(block.items) ? block.items : []) {
          if (mediaIds.has(media?.id)) problems.push(`block ${block.id}: media id ${media.id} is not unique (D77)`);
          mediaIds.add(media?.id);
        }
      }
      if (block?.type === "flow") problems.push(...flowProblems(block));
      if (block?.type === "changes") {
        const changed = new Set();
        for (const item of Array.isArray(block.items) ? block.items : []) {
          if (changed.has(item?.name)) problems.push(`block ${block.id}: changed field ${item.name} is listed twice (D249)`);
          changed.add(item?.name);
        }
      }
      if (block?.type !== "fields") continue;
      for (const item of Array.isArray(block.items) ? block.items : []) {
        if (names.has(item?.name)) problems.push(`item name ${item.name} is not unique`);
        names.add(item?.name);
        if (typeof item?.span === "number" && typeof block.columns === "number" && item.span > block.columns) {
          problems.push(`item ${item.name}: span ${item.span} exceeds block columns ${block.columns}`);
        }
      }
    }
  }
  return problems;
}

/** D228: a flow block's ids, lanes and edges are consistent. */
function flowProblems(block) {
  const problems = [];
  const where = `block ${block.id}`;
  const lanes = new Set();
  for (const lane of Array.isArray(block.lanes) ? block.lanes : []) {
    if (lanes.has(lane?.id)) problems.push(`${where}: lane id ${lane.id} is not unique (D228)`);
    lanes.add(lane?.id);
  }
  const nodes = new Set();
  for (const node of Array.isArray(block.nodes) ? block.nodes : []) {
    if (nodes.has(node?.id)) problems.push(`${where}: node id ${node.id} is not unique (D228)`);
    nodes.add(node?.id);
    if (node?.lane !== undefined && !lanes.has(node.lane)) problems.push(`${where}: node ${node.id} names no lane ${node.lane} (D228)`);
    if (node?.lane === undefined && lanes.size > 0) problems.push(`${where}: node ${node.id} has no lane while the block has lanes (D228)`);
  }
  const rows = (Array.isArray(block.nodes) ? block.nodes : []).reduce((sum, node) => sum + (Array.isArray(node?.drawer?.rows) ? node.drawer.rows.length : 0), 0);
  if (rows > 1000) problems.push(`${where}: ${rows} drawer rows, at most 1000 in a block (D228)`);
  const pairs = new Set();
  for (const edge of Array.isArray(block.edges) ? block.edges : []) {
    for (const end of [edge?.from, edge?.to]) if (!nodes.has(end)) problems.push(`${where}: an edge names no node ${end} (D228)`);
    if (edge?.from === edge?.to) problems.push(`${where}: an edge joins node ${edge.from} to itself (D228)`);
    const pair = `${edge?.from}\u0000${edge?.to}`;
    if (pairs.has(pair)) problems.push(`${where}: more than one edge from ${edge.from} to ${edge.to} (D228)`);
    pairs.add(pair);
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

// D215: `profile.social` re-authenticates with the same two-factor codes; so do `auth.consent` (D241), `profile.mcp` (D242) and `profile.sessions` (D254).
const TWO_FACTOR_PRESETS = new Set(["auth.twofactor", "profile.twofactor", "profile.social", "auth.consent", "profile.mcp", "profile.sessions"]);

/**
 * D76: the one-time inputs of a two-factor preset form: `code`, `recovery_code` and every `one-time-code` input.
 * D109: on every other `auth.*` and `profile.*` form, every `one-time-code` input, and `code` on `auth.otp` and `auth.browser` (D256).
 */
export function oneTimeFieldNames(form) {
  const preset = typeof form?.preset === "string" ? form.preset : "";
  const twoFactor = TWO_FACTOR_PRESETS.has(preset);
  if (!twoFactor && !preset.startsWith("auth.") && !preset.startsWith("profile.")) return [];
  const names = new Set(twoFactor ? ["code", "recovery_code"] : ["auth.otp", "auth.browser"].includes(preset) ? ["code"] : []);
  for (const field of Array.isArray(form.fields) ? form.fields : []) {
    if (field?.autocomplete === "one-time-code" && typeof field.name === "string") names.add(field.name);
  }
  return [...names];
}

/**
 * D20: a password value is never sent back to the client. In `values` (initial values, the
 * old input after a failed page submit, a resolve patch) every password input is absent,
 * `""` or null. D76 extends this to the one-time inputs of the two-factor presets.
 * Returns a list of problems; empty means consistent.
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
  for (const name of oneTimeFieldNames(form)) {
    const value = form.values[name];
    if (value !== undefined && value !== null && value !== "") {
      problems.push(TWO_FACTOR_PRESETS.has(form.preset)
        ? `one-time input ${name} carries a value; two-factor codes are never echoed (D76)`
        : `one-time input ${name} carries a value; one-time codes are never echoed (D109)`);
    }
  }
  return problems;
}

/**
 * D114: a form or resolve patch never carries a `country: null` phone value for a field without `nonGeographic`,
 * at the top level or inside a group or repeater (XIT-516).
 */
export function phoneValueProblems(form) {
  const fields = Array.isArray(form?.fields) ? form.fields : [];
  const values = form?.values && typeof form.values === "object" ? form.values : {};
  return strayPhoneProblems(fields, values, "");
}

function strayPhoneProblems(fields, values, path) {
  const problems = [];
  for (const field of fields) {
    if (!field || typeof field !== "object" || typeof field.name !== "string" || !Object.hasOwn(values, field.name)) continue;
    const at = path ? `${path}.${field.name}` : field.name;
    if (field.type === "phone" && field.nonGeographic !== true) {
      if ([values[field.name]].flat().some((value) => value && typeof value === "object" && value.country === null)) problems.push(`phone input ${at} carries a non-geographic value without nonGeographic (D114)`);
    } else if ((field.type === "group" || field.type === "repeater") && Array.isArray(field.fields)) {
      const rows = field.type === "repeater" ? (Array.isArray(values[field.name]) ? values[field.name] : []) : [values[field.name]];
      rows.forEach((row, index) => {
        if (row && typeof row === "object" && !Array.isArray(row)) problems.push(...strayPhoneProblems(field.fields, row, field.type === "repeater" ? `${at}.${index}` : at));
      });
    }
  }
  return problems;
}

/** The fields of `fields` and, at every depth, the children of their groups and repeaters. */
function allFields(fields) {
  return fields.flatMap((field) => (field && typeof field === "object" ? [field, ...(Array.isArray(field.fields) ? allFields(field.fields) : [])] : []));
}

/**
 * D69 items 6, 7 and 9 (XIT-516): the value a form or resolve patch sends for a `file` or `media_gallery` field is
 * `null`, one item for a single file, or a list for a `multiple` file or a gallery (at most `maxFiles` and 1000
 * items); each item exactly `{id}` naming one of the field's `existing`, or `{token}` of the token shape (kept on the
 * `303` of a failed submit, item 9); no item twice.
 */
const UPLOAD_TOKEN = /^[A-Za-z0-9._~-]{22,256}$/;
function uploadValueProblems(form) {
  const values = form?.values && typeof form.values === "object" ? form.values : {};
  const problems = [];
  for (const field of form.fields) {
    if (!field || (field.type !== "file" && field.type !== "media_gallery") || !Object.hasOwn(values, field.name)) continue;
    const value = values[field.name];
    if (value === null) continue;
    const where = `upload field ${field.name}`;
    const list = field.multiple === true || field.type === "media_gallery";
    if (Array.isArray(value) !== list) {
      problems.push(list ? `${where}: one item, but the field takes a list (D69)` : `${where}: a list value, but the field takes one file (D69)`);
      continue;
    }
    const items = [value].flat();
    const cap = Math.min(typeof field.maxFiles === "number" ? field.maxFiles : 1000, 1000);
    if (items.length > cap) problems.push(`${where}: ${items.length} items, more than the field takes (D69)`);
    const existing = new Set((Array.isArray(field.existing) ? field.existing : []).map((media) => String(media?.id)));
    const seen = new Set();
    for (const item of items) {
      const keys = item && typeof item === "object" && !Array.isArray(item) ? Object.keys(item) : [];
      let identity = null;
      if (keys.length === 1 && keys[0] === "id") {
        if (["string", "number"].includes(typeof item.id) && existing.has(String(item.id))) identity = `id:${item.id}`;
        else problems.push(`${where}: id ${JSON.stringify(item.id)} is none of existing (D69)`);
      } else if (keys.length === 1 && keys[0] === "token") {
        if (typeof item.token === "string" && UPLOAD_TOKEN.test(item.token)) identity = `token:${item.token}`;
        else problems.push(`${where}: a malformed upload token (D69)`);
      } else {
        problems.push(`${where}: every item is exactly {id} or {token} (D69)`);
      }
      if (identity !== null && seen.has(identity)) problems.push(`${where}: an item is listed twice (D69)`);
      if (identity !== null) seen.add(identity);
    }
  }
  return problems;
}

/**
 * D109: phone as the account identifier. `auth.login` and `auth.forgot` (and an `auth.register` without a
 * password input, the phone sign-up shape) never carry both `email` and `phone`; an input named `phone` on
 * an `auth.*` form is a phone field; a phone sign-up asks for no password; a number form carries no
 * one-time-code input; a code page (`auth.otp`, or an `auth.reset` with a one-time-code input) has a
 * one-time-code `code` input and no identifier. D253: `auth.confirm` posts to its endpoint and has exactly one
 * required, shown password input `password` with `autocomplete: "current-password"`, and no identifier or one-time
 * code at any depth. D114: no phone input of an `auth.*` or `profile.*` form
 * sets `nonGeographic`.
 */
export function authIdentifierProblems(form) {
  const preset = form?.preset;
  if (typeof preset !== "string") return [];
  const providerProblems = [...providerIdProblems(form), ...mcpStateProblems(form), ...sessionsStateProblems(form)];
  if (providerProblems.length > 0) return providerProblems;
  const fields = Array.isArray(form.fields) ? form.fields : [];
  // D114: a phone account needs a number with a region.
  const regionless = (preset.startsWith("auth.") || preset.startsWith("profile.")) ? allFields(fields).filter((field) => field?.type === "phone" && field.nonGeographic === true) : [];
  const regionProblems = regionless.map((field) => `${preset} phone input ${field.name} accepts non-geographic numbers; auth.* and profile.* forms never do (D114)`);
  if (!preset.startsWith("auth.")) return regionProblems;
  const named = (name) => fields.filter((field) => field?.name === name);
  const oneTime = fields.filter((field) => field?.autocomplete === "one-time-code");
  const password = fields.some((field) => field?.type === "text" && field.inputType === "password");
  const hasEmail = named("email").length > 0;
  const hasPhone = named("phone").length > 0;
  const problems = [...regionProblems];
  const identifierForm = preset === "auth.login" || preset === "auth.forgot" || (preset === "auth.register" && !password);
  if (identifierForm && hasEmail && hasPhone) problems.push(`${preset} names the account by both email and phone (D109)`);
  for (const field of named("phone")) {
    if (field?.type !== "phone") problems.push(`${preset} input phone is not a phone field (D109)`);
  }
  if (preset === "auth.register" && hasPhone && !hasEmail && password) problems.push("auth.register by phone asks for a password; the code page sets it (D109)");
  if (["auth.login", "auth.register", "auth.forgot"].includes(preset) && oneTime.length > 0) {
    problems.push(`${preset} carries a one-time-code input; codes are entered on the code page (D109)`);
  }
  // D253: the confirmation page asks only for the signed-in actor's current password.
  if (preset === "auth.confirm") {
    const every = allFields(fields);
    const passwords = every.filter((field) => field?.type === "text" && field.inputType === "password");
    const only = passwords.length === 1 ? passwords[0] : undefined;
    if (!only || only.name !== "password" || only.autocomplete !== "current-password" || only.confirmation === true || only.required !== true || only.readonly === true || only.visible === false) {
      problems.push("auth.confirm has exactly one password input, named password, required, with autocomplete current-password, no confirmation, not readonly or hidden (D253)");
    }
    const identifier = every.some((field) => field?.type === "phone" || (field?.type === "text" && field.inputType === "email") || ["username", "email", "tel"].includes(field?.autocomplete) || ["email", "phone"].includes(field?.name));
    if (identifier || every.some((field) => field?.autocomplete === "one-time-code")) problems.push("auth.confirm carries no account identifier and no one-time code; the actor is signed in (D253)");
    if (form.endpoint !== "/_xk/auth/confirm-password") problems.push("auth.confirm posts to /_xk/auth/confirm-password (D253)");
  }
  // D256: the page asks for the mailed code, maybe for trust, and for nothing else.
  if (preset === "auth.browser") {
    const code = fields.filter((field) => field?.name === "code");
    const only = code.length === 1 ? code[0] : undefined;
    if (!only || only.type !== "text" || only.autocomplete !== "one-time-code" || only.required !== true || only.readonly === true || only.visible === false || !["text", undefined].includes(only.inputType) || only.maxLength < 16) {
      problems.push("auth.browser has exactly one code input, required and shown, with inputType text, autocomplete one-time-code and a maxLength, if any, of at least 16 (D256)");
    }
    const trust = fields.filter((field) => field?.name === "remember_device");
    if (trust.length > 1 || trust.some((field) => field.type !== "boolean") || fields.length !== code.length + trust.length) problems.push("auth.browser carries only code and the checkbox remember_device (D256)");
    if (form.endpoint !== "/_xk/auth/browser") problems.push("auth.browser posts to /_xk/auth/browser (D256)");
  }
  const codePage = preset === "auth.otp" || (preset === "auth.reset" && oneTime.length > 0);
  if (codePage) {
    if (!named("code").some((field) => field?.type === "text" && field.autocomplete === "one-time-code")) {
      problems.push(`${preset} has no code input with autocomplete one-time-code (D109)`);
    }
    if (hasEmail || hasPhone) problems.push(`${preset} code page carries the account identifier (D109)`);
  }
  return problems;
}

/**
 * D25: the URL the client computes for `{endpoint}/{param}`: the endpoint, exactly one `/`, then
 * `encodeURIComponent(String(param))`. No slash is stripped, added or normalized.
 */
export function computedTarget(endpoint, param) {
  return `${endpoint}/${encodeURIComponent(String(param))}`;
}

let localHrefValidator;
/** Validates against `common.schema.json#/$defs/localHref` as declared in the schema file (pattern and length). */
export function isLocalHref(url) {
  if (!localHrefValidator) {
    const common = JSON.parse(readFileSync(join(schemaDir, "common.schema.json"), "utf8"));
    localHrefValidator = createAjv().compile(common.$defs.localHref);
  }
  return localHrefValidator(url);
}

/**
 * D25: the update target of a form with a `model`, `endpoint + "/" + encodeURIComponent(String(model.key))`,
 * MUST be a `localHref`. Returns a list of problems; empty means consistent.
 */
export function modelTargetProblems(form) {
  if (!form || typeof form !== "object" || typeof form.endpoint !== "string") return [];
  if (!form.model || typeof form.model !== "object" || form.model.key === undefined) return [];
  const target = computedTarget(form.endpoint, form.model.key);
  return isLocalHref(target)
    ? []
    : [`update target ${JSON.stringify(target)} (endpoint + "/" + encodeURIComponent(String(model.key))) is not a localHref (D25)`];
}

/**
 * D28 (machine-checked since D68): the input names of a form are unique: every field `name`, plus
 * `<name>_confirmation` for a `text` field with `confirmation: true`.
 */
export function inputNameProblems(form) {
  if (!form || typeof form !== "object" || !Array.isArray(form.fields)) return [];
  const problems = [...nestedFieldProblems(form.fields), ...nestedValueProblems(form.fields, form.values, ""), ...stepProblems(form), ...uploadValueProblems(form)];
  const seen = new Set();
  for (const field of form.fields) {
    const names = typeof field?.name === "string" ? [field.name] : [];
    if (field?.type === "text" && field.confirmation === true && names.length) names.push(`${field.name}_confirmation`);
    for (const name of names) {
      if (seen.has(name)) problems.push(`input name ${name} is not unique (D28)`);
      seen.add(name);
    }
  }
  return problems;
}

/**
 * D121, D122: fields inside a `group` or `repeater` are plain inputs: unique among siblings, at
 * most 3 levels deep, no upload, options, password, one-time-code or confirmation inputs (their
 * endpoints and rules key on top-level names), and `min` <= `max` on a repeater.
 */
const NESTED_TYPES = new Set(["text", "textarea", "boolean", "select", "radio", "checkbox", "datetime", "time", "money", "phone", "tags", "text_list", "key_value", "rich_text", "markdown", "group", "repeater"]);
const NESTED_KEYS = ["masked", "mask", "revealable", "sensitive", "dependsOn", "disableUntilDependenciesSet", "generator"];
function nestedFieldProblems(fields, path = "", depth = 0, inRepeater = false, editable = false) {
  const problems = [];
  const seen = new Set();
  for (const field of fields) {
    if (!field || typeof field !== "object") continue;
    const at = path ? `${path}.${field.name}` : field.name;
    if (path) {
      if (seen.has(field.name)) problems.push(`nested field ${at} is not unique among its siblings (D121)`);
      seen.add(field.name);
      if (!NESTED_TYPES.has(field.type)) problems.push(`nested field ${at}: ${field.type} is not allowed inside a group or repeater (D121)`);
      if (field.type === "text" && (field.inputType === "password" || field.inputType === "hidden" || field.confirmation === true)) problems.push(`nested field ${at}: no password, hidden or confirmation input inside a group or repeater (D121)`);
      if (field.autocomplete === "one-time-code") problems.push(`nested field ${at}: no one-time-code input inside a group or repeater (D121)`);
      for (const key of NESTED_KEYS) if (field[key] !== undefined && field[key] !== false && field[key] !== null && !(Array.isArray(field[key]) && field[key].length === 0)) problems.push(`nested field ${at}: ${key} is not allowed inside a group or repeater (D121)`);
      if (editable && (field.visible === false || field.readonly === true || field.disabled === true)) problems.push(`nested field ${at}: an editable repeater has no readonly, disabled or invisible child (D122)`);
    }
    if (field.type === "repeater" && typeof field.min === "number" && field.min > (field.max ?? 100)) problems.push(`repeater ${at}: min ${field.min} exceeds max ${field.max ?? 100} (D122)`);
    if (field.type === "repeater" && inRepeater) problems.push(`repeater ${at}: no repeater inside a repeater (D122)`);
    if ((field.type === "group" || field.type === "repeater") && Array.isArray(field.fields)) {
      if (depth + 1 > 3) problems.push(`field ${at}: groups and repeaters nest at most 3 levels deep (D121)`);
      const locked = field.readonly === true || field.disabled === true;
      const childEditable = field.type === "repeater" ? !locked : editable && !locked;
      problems.push(...nestedFieldProblems(field.fields, at, depth + 1, inRepeater || field.type === "repeater", childEditable));
    }
  }
  return problems;
}

/** D121, D122: values of groups are objects and of repeaters lists of at most `max` rows, keyed by template names only. */
function nestedValueProblems(fields, values, path) {
  const problems = [];
  for (const field of fields) {
    if (!field || (field.type !== "group" && field.type !== "repeater") || !Array.isArray(field.fields)) continue;
    if (!values || typeof values !== "object" || !Object.hasOwn(values, field.name) || values[field.name] === null) continue;
    const value = values[field.name];
    const at = path ? `${path}.${field.name}` : field.name;
    const names = new Set(field.fields.map((f) => f?.name));
    const checkObject = (object, where) => {
      if (!object || typeof object !== "object" || Array.isArray(object)) return [`value ${where} is an object (D121)`];
      return [...Object.keys(object).filter((key) => !names.has(key)).map((key) => `value ${where}.${key} names no field of the template (D121)`), ...nestedValueProblems(field.fields, object, where)];
    };
    if (field.type === "group") problems.push(...checkObject(value, at));
    else if (!Array.isArray(value)) problems.push(`value ${at} is a list (D122)`);
    else {
      if (value.length > (field.max ?? 100)) problems.push(`value ${at} has ${value.length} rows, more than max ${field.max ?? 100} (D122)`);
      value.forEach((row, index) => problems.push(...checkObject(row, `${at}.${index}`)));
    }
  }
  return problems;
}

/** D123: wizard steps name every top-level field exactly once, ids unique, never on presets. */
function stepProblems(form) {
  if (!Array.isArray(form.steps)) return [];
  const problems = [];
  if (typeof form.preset === "string") problems.push(`preset ${form.preset} has no steps (D123)`);
  const names = form.fields.map((f) => f?.name);
  const listed = form.steps.flatMap((step) => (Array.isArray(step?.fields) ? step.fields : []));
  const ids = form.steps.map((step) => step?.id);
  if (new Set(ids).size !== ids.length) problems.push("step ids are not unique (D123)");
  for (const name of names) {
    const count = listed.filter((n) => n === name).length;
    if (count !== 1) problems.push(`field ${name} is in ${count} steps, not exactly one (D123)`);
  }
  for (const name of new Set(listed)) if (!names.includes(name)) problems.push(`step field ${name} is no top-level field (D123)`);
  return problems;
}

/**
 * D73: `fillFrom` of a form field's `create` / `edit` ref names fields of the same form whose
 * value is key-like (an allowlist: option, boolean, number, date and time types), never masked,
 * `sensitive` or statically `visible: false`. Free text and personal data never travel as fill,
 * because fill goes into the load query and so into access logs.
 */
const CHILD_SOURCE_TYPES = new Set(["select", "async_select", "radio", "checkbox", "boolean", "datetime", "time"]);
function childSourceAllowed(field) {
  if (field.masked === true || field.sensitive === true || field.visible === false) return false;
  if (field.type === "text") return field.inputType === "number";
  return CHILD_SOURCE_TYPES.has(field.type);
}
export function childRefProblems(form) {
  if (!form || typeof form !== "object" || !Array.isArray(form.fields)) return [];
  const byName = new Map(form.fields.filter((f) => typeof f?.name === "string").map((f) => [f.name, f]));
  const problems = [];
  for (const field of form.fields) {
    for (const ref of ["create", "edit"]) {
      const fillFrom = field?.[ref]?.fillFrom;
      if (!fillFrom || typeof fillFrom !== "object") continue;
      for (const [child, source] of Object.entries(fillFrom)) {
        const parent = byName.get(source);
        const where = `field ${field.name} ${ref}.fillFrom.${child}`;
        if (!parent) problems.push(`${where}: ${source} is not a field of this form (D73)`);
        else if (!childSourceAllowed(parent)) problems.push(`${where}: ${source} may not be sent as fill (D73)`);
      }
    }
  }
  return problems;
}

/**
 * D112, the secret inputs of the breaking batch:
 * - a password, one-time, masked or `sensitive` field is never a `dependsOn` source, because dependency
 *   values travel in the options query (D58; open question 25, D74 item 2);
 * - an input named `current_password` sends `autocomplete: "current-password"` (D51);
 * - on `auth.twofactor`, `code` sends `autocomplete: "one-time-code"` and `recovery_code` sends `"off"` (D76 item 9).
 */
const TWO_FACTOR_AUTOCOMPLETE = new Map([["code", "one-time-code"], ["recovery_code", "off"]]);
/** D215: provider ids are unique in `providers` and in `social.providers`. */
export function providerIdProblems(form) {
  const problems = [];
  for (const [where, list] of [["providers", form?.providers], ["social.providers", form?.social?.providers]]) {
    if (!Array.isArray(list)) continue;
    const ids = list.map((p) => p?.id);
    const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
    if (twice.length > 0) problems.push(`${where}: provider id ${JSON.stringify(twice[0])} twice; ids are unique (D215)`);
  }
  // D215 item 8: `account` is display text, never the subject, a URL or a token.
  for (const provider of Array.isArray(form?.social?.providers) ? form.social.providers : []) {
    const account = provider?.account;
    if (typeof account === "string" && (/^\d+$/.test(account) || account.includes("://") || /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(account))) problems.push(`social.providers ${provider.id}: account is display text, never the subject id, a URL or a token (D215)`);
  }
  return problems;
}

const MCP_LEVELS = ["read", "write", "full"];
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/;
/**
 * D241: the preselected level and every level that re-authenticates are levels the actor may grant;
 * a loopback redirect is never verified, and `loopbackOnly` goes with a loopback redirect host.
 * D242: token and connection ids are unique; an item above `maxLevel` offers `level`; at `none` nothing
 * but `revoke`; `create` only under the limit; the re-authentication field matches `mcp.reauth`.
 */
export function mcpStateProblems(form) {
  const problems = [];
  const consent = form?.consent;
  if (consent && typeof consent === "object" && Array.isArray(consent.levels)) {
    const allowed = new Set(consent.levels.filter((l) => l?.allowed === true).map((l) => l.id));
    if (typeof consent.requested === "string" && !allowed.has(consent.requested)) problems.push(`consent.requested ${consent.requested} is a level the actor may not grant (D241)`);
    for (const level of Array.isArray(consent.reauth) ? consent.reauth : []) {
      if (!allowed.has(level)) problems.push(`consent.reauth names ${level}, a level the actor may not grant (D241)`);
    }
    const loopback = typeof consent.redirectHost === "string" && LOOPBACK_HOST.test(consent.redirectHost);
    if (loopback && consent.client?.verified === true) problems.push("consent.client is verified with a loopback redirect; loopback is never verified (D241, D243)");
    if (consent.loopbackOnly === true && !loopback) problems.push("consent.loopbackOnly with a public redirect host (D241)");
  }
  const mcp = form?.mcp;
  if (mcp && typeof mcp === "object") {
    for (const where of ["tokens", "connections"]) {
      const ids = (Array.isArray(mcp[where]) ? mcp[where] : []).map((x) => String(x?.id));
      const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
      if (twice.length > 0) problems.push(`mcp.${where}: id ${JSON.stringify(twice[0])} twice; ids are unique (D242)`);
    }
    const max = mcp.maxLevel === "none" ? -1 : MCP_LEVELS.indexOf(mcp.maxLevel);
    for (const where of ["tokens", "connections"]) {
      for (const item of Array.isArray(mcp[where]) ? mcp[where] : []) {
        const actions = Array.isArray(item?.actions) ? item.actions : [];
        if (mcp.maxLevel === "none") {
          if (actions.includes("level")) problems.push(`mcp.${where} ${item.id}: level offered at maxLevel none; only revoke (D242)`);
        } else if (MCP_LEVELS.indexOf(item?.level) > max && !actions.includes("level")) problems.push(`mcp.${where} ${item.id}: a level above maxLevel without the level action; the actor can always lower it (D242)`);
      }
    }
    const create = Array.isArray(mcp.actions) && mcp.actions.includes("create");
    if (create && mcp.maxLevel === "none") problems.push("mcp.actions offers create at maxLevel none (D242)");
    if (create && Array.isArray(mcp.tokens) && Number.isInteger(mcp.limits?.tokens) && mcp.tokens.length >= mcp.limits.tokens) problems.push("mcp.actions offers create at the token limit (D242)");
    const fields = Array.isArray(form.fields) ? form.fields : [];
    if (mcp.reauth === "code" && !fields.some((f) => f?.name === "code")) problems.push("profile.mcp re-authenticates with code but has no code field (D242)");
    if (mcp.reauth === "password" && !fields.some((f) => f?.type === "text" && f.inputType === "password" && f.autocomplete === "current-password")) problems.push("profile.mcp re-authenticates with the password but has no current-password input (D242)");
  }
  return problems;
}

/**
 * D254: exactly one sign-in is the current one, it comes first and offers nothing, every other offers `end`; ids are
 * unique; `more` only beside a full list; the re-authentication field matches `sessions.reauth`.
 */
export function sessionsStateProblems(form) {
  const problems = [];
  const sessions = form?.sessions;
  if (!sessions || typeof sessions !== "object") return problems;
  const items = Array.isArray(sessions.items) ? sessions.items : [];
  if (items.filter((item) => item?.current === true).length !== 1 || items[0]?.current !== true) problems.push("sessions.items has exactly one current sign-in, the first (D254)");
  const ids = items.map((item) => String(item?.id));
  const again = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (again.length > 0) problems.push(`sessions.items: id ${JSON.stringify(again[0])} twice; ids are unique (D254)`);
  for (const item of items) {
    const offersEnd = Array.isArray(item?.actions) && item.actions.includes("end");
    if (offersEnd === (item?.current === true)) problems.push(`sessions.items ${item?.id}: every sign-in but the current one offers end (D254)`);
  }
  if (sessions.more !== undefined && items.length < 50) problems.push("sessions.more beside a list that is not full (D254)");
  const fields = allFields(Array.isArray(form.fields) ? form.fields : []);
  const code = fields.some((f) => f?.name === "code");
  const password = fields.some((f) => f?.type === "text" && f.inputType === "password" && f.autocomplete === "current-password");
  if (code !== (sessions.reauth === "code") || password !== (sessions.reauth === "password")) problems.push("profile.sessions carries exactly the re-authentication field sessions.reauth names (D254)");
  return problems;
}

/** D242: a secret comes with its token and starts with the token's prefix. */
export function mcpResponseProblems(answer) {
  if (typeof answer?.secret !== "string" || typeof answer?.token?.prefix !== "string") return [];
  return answer.secret.startsWith(answer.token.prefix) ? [] : ["mcpResponse secret does not start with its token's prefix (D242)"];
}

export function secretInputProblems(form) {
  if (!form || typeof form !== "object" || !Array.isArray(form.fields)) return [];
  const secret = new Set([...passwordFieldNames(form.fields), ...oneTimeFieldNames(form)]);
  for (const f of form.fields) if (typeof f?.name === "string" && (f.masked === true || f.sensitive === true)) secret.add(f.name);
  const problems = [];
  for (const field of form.fields) {
    for (const source of Array.isArray(field?.dependsOn) ? field.dependsOn : []) {
      if (secret.has(source)) problems.push(`field ${field.name} dependsOn ${source}: a password, one-time, masked or sensitive field is never a dependsOn source (D74, D112)`);
    }
    if (field?.name === "current_password" && field.type === "text" && field.inputType === "password" && field.autocomplete !== "current-password") problems.push("input current_password sends autocomplete current-password (D51, D112)");
    if (form.preset === "auth.twofactor") {
      const want = TWO_FACTOR_AUTOCOMPLETE.get(field?.name);
      if (want && field.autocomplete !== want) problems.push(`auth.twofactor input ${field.name} sends autocomplete ${want} (D76, D112)`);
    }
  }
  return problems;
}

/**
 * D73: `fillFrom` and `parent` belong only to the `create` / `edit` refs of an `async_select`
 * entry of a form's `fields`. Anywhere else (row, toolbar, detail and widget commands, table
 * forms, columns, filters) they are invalid. Free-form data (`values`, `selected`, `props`) is
 * not walked.
 */
const FREE_FORM = new Set(["values", "selected", "props"]);
export function childRefPlacementProblems(value, path = "$", allowed = false, inFields = false) {
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => {
      const fieldRefs = inFields && item?.type === "async_select";
      if (!fieldRefs) return childRefPlacementProblems(item, `${path}[${i}]`, false);
      return Object.entries(item).flatMap(([key, child]) =>
        childRefPlacementProblems(child, `${path}[${i}].${key}`, key === "create" || key === "edit"));
    });
  }
  if (!value || typeof value !== "object") return [];
  const problems = [];
  if (!allowed && typeof value.form === "string" && ("fillFrom" in value || "parent" in value)) {
    problems.push(`${path}: fillFrom and parent are only for create / edit refs of an async_select field (D73)`);
  }
  for (const [key, child] of Object.entries(value)) {
    if (FREE_FORM.has(key)) continue;
    problems.push(...childRefPlacementProblems(child, `${path}.${key}`, false, key === "fields"));
  }
  return problems;
}

/**
 * D95: `keyless: true` belongs only to the `modal` ref of a `scope: "global"` command (a detail page's
 * `buttons`, a table or dashboard toolbar). On a row or bulk command, a column ref or a form field's
 * `create` / `edit` ref it is invalid.
 */
export function keylessPlacementProblems(value, path = "$", allowed = false) {
  if (Array.isArray(value)) return value.flatMap((item, i) => keylessPlacementProblems(item, `${path}[${i}]`));
  if (!value || typeof value !== "object") return [];
  const problems = [];
  if (typeof value.form === "string" && value.keyless === true && !allowed) {
    problems.push(`${path}: keyless is only for the modal ref of a global command (D95)`);
  }
  const globalModal = value.scope === "global" && value.kind === "modal";
  for (const [key, child] of Object.entries(value)) {
    if (FREE_FORM.has(key)) continue;
    problems.push(...keylessPlacementProblems(child, `${path}.${key}`, globalModal && key === "modal"));
  }
  return problems;
}

const DECIMAL = /^-?(0|[1-9][0-9]*)\.[0-9]*[1-9]$/;
const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const isSafeInteger = (v) => Number.isSafeInteger(v);
const isNumberValue = (v) => isSafeInteger(v) || (typeof v === "string" && v.length <= 40 && DECIMAL.test(v));
const isDateValue = (v) => typeof v === "string" && DATE.test(v);
// A text value as the query would carry it: not blank (D37), no control character, at most 255 characters (D41).
const isTextValue = (v) => typeof v === "string" && v.trim() !== "" && !CONTROL.test(v) && [...v].length <= 255;

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function scalarFits(filter, value) {
  if (filter.type === "number" || filter.type === "number_range") return isNumberValue(value);
  if (filter.type === "boolean") return typeof value === "boolean";
  if (filter.type === "date" || filter.type === "date_range") return isDateValue(value);
  return isTextValue(value);
}

/**
 * D36 (machine-checked since D68): a filter `default` is a valid value for its filter: one of the
 * `options` (exact JSON value, a non-empty list of them for `multiple`), `true`/`false` for a
 * boolean without options, a range with fitting bounds, otherwise a scalar or non-empty list of
 * the filter's type (numbers: safe integers or decimal strings, D68).
 */
export function filterDefaultProblems(filter) {
  if (!filter || typeof filter !== "object" || filter.default === undefined) return [];
  const value = filter.default;
  const where = `filter ${filter.name}: default`;
  const list = filter.multiple === true || filter.state === "list";
  const range = filter.state === "range" || filter.type === "date_range" || filter.type === "number_range";
  if (Array.isArray(filter.options) && !range) {
    const allowed = filter.options.map((option) => option?.value);
    const isOption = (v) => allowed.some((a) => sameJson(a, v));
    if (list) {
      return Array.isArray(value) && value.length > 0 && value.every(isOption) ? [] : [`${where} is not a non-empty list of option values (D36)`];
    }
    return isOption(value) ? [] : [`${where} is not one of the option values (D36)`];
  }
  if (range) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [`${where} is not a range (D36)`];
    return ["from", "to"].every((k) => value[k] === undefined || scalarFits(filter, value[k])) ? [] : [`${where} has a bound that does not fit the filter type (D36)`];
  }
  if (list) {
    return Array.isArray(value) && value.length > 0 && value.every((v) => scalarFits(filter, v)) ? [] : [`${where} is not a non-empty list of the filter type (D36)`];
  }
  return scalarFits(filter, value) ? [] : [`${where} does not fit the filter type (D36)`];
}

/**
 * D39, D41 (machine-checked since D68): filter names are unique within a table; command keys are
 * unique within each of `buttons.global`, `buttons.row` and `actions`. D112: cell names (the columns
 * and the children of stacks, a stack itself has no cell) are unique. Plus D36 filter defaults and
 * the search spec rules.
 */
export function tableProblems(table) {
  if (!table || typeof table !== "object") return [];
  const problems = [...searchSpecProblems(table.search)];
  problems.push(...viewStateProblems("views.defaultState", table.views?.defaultState));
  const unique = (items, what, key, decision) => {
    const seen = new Set();
    for (const item of Array.isArray(items) ? items : []) {
      const id = item?.[key];
      if (id === undefined) continue;
      if (seen.has(id)) problems.push(`${what} ${id} is not unique (${decision})`);
      seen.add(id);
    }
  };
  unique(table.filters, "filter name", "name", "D41");
  unique(table.buttons?.global, "buttons.global key", "key", "D39");
  unique(table.buttons?.row, "buttons.row key", "key", "D39");
  unique(table.actions, "actions key", "key", "D39");
  const cells = (Array.isArray(table.columns) ? table.columns : []).flatMap((column) => (column?.type === "stack" ? (Array.isArray(column.columns) ? column.columns : []) : [column]));
  unique(cells, "cell name", "name", "D90, D112");
  for (const command of Array.isArray(table.actions) ? table.actions : []) {
    if (Array.isArray(command?.fields)) problems.push(...secretInputProblems({ fields: command.fields }).map((p) => `command ${command.key}: ${p}`));
  }
  for (const filter of Array.isArray(table.filters) ? table.filters : []) problems.push(...filterDefaultProblems(filter));
  return problems;
}

/**
 * D29, D51 (machine-checked on Xitekit pages since D112): every field of a preset form that is shown has a
 * label, from a non-blank `label` or from a dictionary row of the table "Field labels" in
 * `docs/dashboard.md`: `ui.password.new` (a new-password input), `ui.password.current` (the password input
 * `current_password`), `auth.field.<name>` of the shared dictionaries or of the page's `xk.i18n`.
 */
let sharedAuthFields;
export function presetLabelProblems(form, i18n) {
  if (typeof form?.preset !== "string" || !Array.isArray(form.fields)) return [];
  if (!sharedAuthFields) sharedAuthFields = new Set(Object.keys(JSON.parse(readFileSync(join(root, "i18n", "en.json"), "utf8"))).filter((k) => k.startsWith("auth.field.")));
  const problems = [];
  for (const field of form.fields) {
    if (typeof field?.name !== "string" || field.visible === false) continue;
    const password = field.type === "text" && field.inputType === "password";
    if (field.type === "text" && field.inputType === "hidden") continue;
    if (typeof field.label === "string" && field.label.trim() !== "") continue;
    if (password && (field.autocomplete === "new-password" || field.name === "current_password")) continue;
    const key = `auth.field.${field.name}`;
    if (sharedAuthFields.has(key) || (typeof i18n?.[key] === "string" && i18n[key].trim() !== "")) continue;
    problems.push(`${form.preset} field ${field.name} has no label and no dictionary row labels it (D29, D51, D112)`);
  }
  return problems;
}

/**
 * D52 (machine-checked since D112): an `order` reorder request names each row once by `String(key)`,
 * so `[1, "1"]` is invalid although JSON Schema `uniqueItems` accepts it.
 */
export function reorderKeyProblems(request) {
  if (request?.op !== "order" || !Array.isArray(request.keys)) return [];
  const seen = new Set();
  const problems = [];
  for (const key of request.keys) {
    if (seen.has(String(key))) problems.push(`reorder keys name row ${String(key)} twice (D52, D112)`);
    seen.add(String(key));
  }
  return problems;
}

/**
 * D28, D39 in the case DSL (D68): form field names unique, command keys unique per `scope`, and the
 * filter names of the table. DSL filters carry no `options`/`state`, so their defaults are not checked here.
 */
export function caseInputProblems(input) {
  if (!input || typeof input !== "object") return [];
  const problems = [...searchSpecProblems(input.table?.search), ...inputNameProblems(input.form)];
  const filterNames = new Set();
  for (const filter of Array.isArray(input.table?.filters) ? input.table.filters : []) {
    if (filterNames.has(filter?.name)) problems.push(`filter name ${filter.name} is not unique (D41)`);
    filterNames.add(filter?.name);
  }
  const keys = new Map();
  for (const command of Array.isArray(input.table?.commands) ? input.table.commands : []) {
    const id = `${command?.scope}:${command?.key}`;
    if (keys.has(id)) problems.push(`command key ${command.key} is not unique in scope ${command.scope} (D39)`);
    keys.set(id, true);
  }
  return problems;
}

const OTPAUTH_PARAMS = new Map([
  ["secret", null],
  ["issuer", null],
  ["algorithm", /^(SHA1|SHA256|SHA512)$/],
  ["digits", /^(6|8)$/],
  ["period", /^30$/],
]);
const BASE32_TAILS = new Set([0, 2, 4, 5, 7]);

function decoded(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

/**
 * D76: a two-factor setup answer is consistent: `setup.secret` is whole unpadded base32, the
 * `otpauth://` URI carries only the parameters `secret`, `issuer`, `algorithm`, `digits` and
 * `period` (names and values percent-decoded, names compared case-insensitively), each at most
 * once, exactly one `secret` equal to `setup.secret`, and only the allowed `algorithm`, `digits`
 * and `period`. Recovery codes have at least 10 letters or digits, at least one of each, are not
 * one repeated character, and stay unique after normalization (case, spaces and hyphens ignored).
 * Returns a list of problems; empty means consistent.
 */
export function twoFactorResponseProblems(answer) {
  const problems = [];
  const setup = answer?.setup;
  if (setup && typeof setup.secret === "string" && !BASE32_TAILS.has(setup.secret.length % 8)) {
    problems.push(`setup.secret has ${setup.secret.length} characters, not a whole unpadded base32 key (D76)`);
  }
  if (setup && typeof setup.otpauthUri === "string") {
    const query = setup.otpauthUri.slice(setup.otpauthUri.indexOf("?") + 1);
    const seen = new Map();
    for (const pair of query.split("&")) {
      if (pair === "") continue;
      const at = pair.indexOf("=");
      const name = decoded(at < 0 ? pair : pair.slice(0, at))?.toLowerCase();
      const value = decoded(at < 0 ? "" : pair.slice(at + 1));
      if (name === undefined || value === undefined) {
        problems.push(`otpauthUri parameter ${JSON.stringify(pair)} is not valid percent-encoding (D76)`);
        continue;
      }
      if (!OTPAUTH_PARAMS.has(name)) {
        problems.push(`otpauthUri parameter ${name} is not allowed (D76)`);
        continue;
      }
      if (seen.has(name)) problems.push(`otpauthUri repeats the parameter ${name} (D76)`);
      seen.set(name, value);
      const allowed = OTPAUTH_PARAMS.get(name);
      if (allowed && !allowed.test(value)) problems.push(`otpauthUri ${name}=${value} is not allowed (D76)`);
    }
    if (seen.get("secret") !== setup.secret) problems.push("otpauthUri secret differs from setup.secret (D76)");
  }
  if (Array.isArray(answer?.recoveryCodes)) {
    const normalized = new Set();
    for (const code of answer.recoveryCodes) {
      if (typeof code !== "string") continue;
      const bare = code.replace(/[\s-]/g, "").toLowerCase();
      if (bare.length < 10) problems.push(`recovery code ${JSON.stringify(code)} has fewer than 10 letters or digits (D76)`);
      if (!/[a-z]/.test(bare) || !/[0-9]/.test(bare) || /^(.)\1*$/.test(bare)) {
        problems.push(`recovery code ${JSON.stringify(code)} needs letters and digits and is not one repeated character (D76)`);
      }
      if (normalized.has(bare)) problems.push(`recovery code ${JSON.stringify(code)} repeats another after normalization (D76)`);
      normalized.add(bare);
    }
  }
  return problems;
}

const CATEGORY_CHARTS = new Set(["line", "area", "bar", "bar_horizontal", "radar"]);
const PART_CHARTS = new Set(["pie", "donut", "funnel"]);
const DATE_LABEL = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const INSTANT_LABEL = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})Z$/;

/** A chart figure (safe integer or canonical decimal string) as an exact scaled BigInt pair. */
function figure(value) {
  const text = String(value);
  const negative = text.startsWith("-");
  const [whole, fraction = ""] = (negative ? text.slice(1) : text).split(".");
  return { digits: BigInt(whole + fraction) * (negative ? -1n : 1n), scale: fraction.length };
}

/** D228: the `totals` of a waterfall: ascending unique label indexes whose values are the running sums. */
function waterfallTotalProblems(where, data, labels, series) {
  const problems = [];
  const totals = Array.isArray(data.totals) ? data.totals : [];
  const count = labels?.length ?? 0;
  if (totals.some((index, at) => !Number.isInteger(index) || index < 0 || index >= count || (at > 0 && index <= totals[at - 1]))) {
    problems.push(`${where}: totals are ascending unique indexes of labels (D228)`);
    return problems;
  }
  const values = series[0]?.values;
  if (!Array.isArray(values)) return problems;
  let sum = { digits: 0n, scale: 0 };
  for (const [index, value] of values.entries()) {
    // A gap leaves the running sum undefined; the kind rule refuses gaps on a waterfall.
    if (value === null) return problems;
    const one = figure(value);
    if (totals.includes(index)) {
      const scale = Math.max(sum.scale, one.scale);
      if (sum.digits * 10n ** BigInt(scale - sum.scale) !== one.digits * 10n ** BigInt(scale - one.scale)) problems.push(`${where}: the total at ${JSON.stringify(labels[index])} is not the sum of the changes before it (D228)`);
      continue;
    }
    const scale = Math.max(sum.scale, one.scale);
    sum = { digits: sum.digits * 10n ** BigInt(scale - sum.scale) + one.digits * 10n ** BigInt(scale - one.scale), scale };
  }
  return problems;
}

/** Exact comparison of two chart figures: negative, zero or positive like a - b. */
export function compareFigures(a, b) {
  const x = figure(a);
  const y = figure(b);
  const scale = Math.max(x.scale, y.scale);
  const left = x.digits * 10n ** BigInt(scale - x.scale);
  const right = y.digits * 10n ** BigInt(scale - y.scale);
  return left < right ? -1 : left > right ? 1 : 0;
}

function calendarLabel(label, xType) {
  const match = (xType === "date" ? DATE_LABEL : INSTANT_LABEL).exec(label);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false;
  return xType === "date" || (Number(match[4]) < 24 && Number(match[5]) < 60 && Number(match[6]) < 60);
}

/**
 * D78: chart data fits its kind. With `kind` undefined (a lazy answer checked alone) only the
 * kind-independent rules run: unique series keys and labels, `values` as long as `labels`,
 * `labels` present once a series has values, `min` < `max` and `min` <= `value` <= `max`.
 * Figures are compared exactly (canonical decimals, no floating point).
 * Returns a list of problems; empty means consistent.
 */
export function chartProblems(where, data, kind, xType) {
  if (!data || typeof data !== "object") return [];
  const problems = [];
  const series = Array.isArray(data.series) ? data.series : [];
  const labels = Array.isArray(data.labels) ? data.labels : undefined;
  const keys = new Set();
  for (const one of series) {
    if (one?.key !== undefined && keys.has(one.key)) problems.push(`${where}: series key ${one.key} is not unique (D78)`);
    keys.add(one?.key);
    if (Array.isArray(one?.values) && Array.isArray(one?.points)) problems.push(`${where}: series ${one.key} has both values and points (D78)`);
    if (Array.isArray(one?.values) && one.values.length > 0 && !labels) problems.push(`${where}: series ${one.key} has values but the chart has no labels (D78)`);
    if (Array.isArray(one?.values) && labels && one.values.length !== labels.length) {
      problems.push(`${where}: series ${one.key} has ${one.values.length} values for ${labels.length} labels (D78)`);
    }
  }
  if (labels && new Set(labels).size !== labels.length) problems.push(`${where}: labels are not unique (D78)`);
  if (data.totals !== undefined) problems.push(...waterfallTotalProblems(where, data, labels, series));
  const gauge = data.min !== undefined && data.max !== undefined && data.value !== undefined;
  if (gauge) {
    if (compareFigures(data.min, data.max) >= 0) problems.push(`${where}: min is not below max (D78)`);
    else if (compareFigures(data.value, data.min) < 0 || compareFigures(data.value, data.max) > 0) problems.push(`${where}: value is outside min and max (D78)`);
  }
  if (kind === undefined) return problems;
  if (data.totals !== undefined && kind !== "waterfall") problems.push(`${where}: totals are only on a waterfall chart (D228)`);
  if (kind === "waterfall") {
    if (gauge) problems.push(`${where}: a waterfall chart has no value, min or max (D228)`);
    if (!Array.isArray(data.series)) problems.push(`${where}: a waterfall chart needs series (D228)`);
    if (series.length > 1) problems.push(`${where}: a waterfall chart has at most one series (D228)`);
    if (labels && labels.length > 100) problems.push(`${where}: a waterfall chart has at most 100 labels (D228)`);
    for (const one of series) if (!Array.isArray(one?.values) || one.values.includes(null)) problems.push(`${where}: series ${one?.key} of a waterfall chart needs values without gaps (D228)`);
    return problems;
  }
  if (kind === "gauge") {
    if (!gauge) problems.push(`${where}: a gauge needs value, min and max (D78)`);
    return problems;
  }
  if (!Array.isArray(data.series)) problems.push(`${where}: a ${kind} chart needs series (D78)`);
  if (kind === "scatter") {
    if (labels) problems.push(`${where}: a scatter chart has no labels (D78)`);
    for (const one of series) if (!Array.isArray(one?.points)) problems.push(`${where}: series ${one?.key} of a scatter chart needs points (D78)`);
    return problems;
  }
  for (const one of series) if (!Array.isArray(one?.values)) problems.push(`${where}: series ${one?.key} of a ${kind} chart needs values (D78)`);
  if (kind === "radar" && labels && series.length > 0 && labels.length < 3) problems.push(`${where}: a radar chart needs at least 3 labels (D78)`);
  if (PART_CHARTS.has(kind)) {
    if (series.length > 1) problems.push(`${where}: a ${kind} chart has at most one series (D78)`);
    if (labels && labels.length > 50) problems.push(`${where}: a ${kind} chart has at most 50 labels (D78)`);
    for (const one of series) {
      for (const value of Array.isArray(one?.values) ? one.values : []) {
        if (value !== null && String(value).startsWith("-")) problems.push(`${where}: ${kind} values must not be negative (D78)`);
      }
    }
  }
  if (CATEGORY_CHARTS.has(kind) && labels && (xType === "date" || xType === "datetime")) {
    let previous;
    let ascending = true;
    for (const label of labels) {
      if (!calendarLabel(label, xType)) problems.push(`${where}: label ${JSON.stringify(label)} is not a ${xType} (D78)`);
      else if (previous !== undefined && label <= previous) ascending = false;
      previous = label;
    }
    if (!ascending) problems.push(`${where}: ${xType} labels are not strictly ascending (D78)`);
  }
  return problems;
}

/** D108: `yMin` below `yMax` on a chart's value axis; a zero-based axis takes only a positive `yMax`. */
export function chartAxisProblems(where, chart) {
  const problems = [];
  if (chart?.yMin !== undefined && chart?.yMax !== undefined && compareFigures(chart.yMin, chart.yMax) >= 0) problems.push(`${where}: yMin is not below yMax (D108)`);
  if (chart?.yScale === "zero" && chart?.yMax !== undefined && compareFigures(chart.yMax, 0) <= 0) problems.push(`${where}: yMax with yScale zero is not above zero (D108)`);
  return problems;
}

/** D79: module ids unique in a palette answer, result ids unique within each module. */
export function paletteProblems(value) {
  const problems = [];
  const modules = new Set();
  for (const module of value?.modules ?? []) {
    if (modules.has(module?.id)) problems.push(`palette: module id ${JSON.stringify(module?.id)} is not unique`);
    modules.add(module?.id);
    const items = new Set();
    for (const item of module?.items ?? []) {
      if (items.has(item?.id)) problems.push(`palette module ${module?.id}: result id ${JSON.stringify(item?.id)} is not unique`);
      items.add(item?.id);
    }
  }
  return problems;
}

/** D85, D86: page tab ids unique and at most one active tab; user menu ids unique. */
export function chromeProblems(xk) {
  const problems = [];
  const tabs = xk?.page?.tabs ?? [];
  const tabIds = new Set();
  for (const tab of tabs) {
    if (tabIds.has(tab?.id)) problems.push(`page tabs: id ${JSON.stringify(tab?.id)} is not unique`);
    tabIds.add(tab?.id);
  }
  if (tabs.filter((tab) => tab?.active === true).length > 1) problems.push("page tabs: more than one tab is active");
  const kind = xk?.layout?.kind;
  if (xk?.head?.robots === "index" && kind !== "guest") problems.push(`head: robots index on a ${kind ?? "layout-less"} page; only guest pages are indexed (D125)`);
  const entryIds = new Set();
  for (const entry of xk?.userMenu ?? []) {
    if (entryIds.has(entry?.id)) problems.push(`user menu: id ${JSON.stringify(entry?.id)} is not unique`);
    entryIds.add(entry?.id);
  }
  return problems;
}

const HEAD_UNSAFE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu;

export function headText(value, limit) {
  if (typeof value !== "string") return null;
  const text = value.replace(HEAD_UNSAFE, " ").replace(/\p{White_Space}+/gu, " ").trim();
  if (text === "") return null;
  return Array.from(text).slice(0, limit).join("").trimEnd();
}

/**
 * D125: the document title a server renders and a renderer sets. `head` is the page's `shared.xk.head`
 * (present); the fallbacks are the last breadcrumb title, the payload title, the dictionary title
 * (preset or `ui.dashboard.title`), the brand title and the root template's default title.
 */
export function documentTitle({ head = {}, breadcrumb, payloadTitle, dictionaryTitle, brandTitle, defaultTitle = "" }) {
  const page = [head.title, breadcrumb, payloadTitle, dictionaryTitle].map((value) => headText(value, 200)).find((value) => value !== null) ?? null;
  const app = [head.appName, brandTitle].map((value) => headText(value, 100)).find((value) => value !== null) ?? null;
  if (page !== null && app !== null) {
    return (head.titleTemplate ?? "{title} · {app}").replace(/\{title\}|\{app\}/g, (token) => (token === "{title}" ? page : app));
  }
  return page ?? app ?? defaultTitle;
}

/** RFC 4648 base32 without padding, as authenticator apps take a TOTP secret. */
export function base32Decode(text) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const out = [];
  for (const char of text) {
    const index = alphabet.indexOf(char);
    if (index < 0) throw new Error(`not base32: ${char}`);
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 6238 TOTP (HMAC-SHA1, 6 digits) of time step `step` (`floor(unix seconds / 30)`), D76 item 6. */
export function totp(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const number = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(number).padStart(6, "0");
}

// D113: the mask kinds. The input is the value an unmasked actor would receive: a cell's `v` or a form's
// `values[name]`, and for a phone value its `number`.
const BULLETS = "\u2022\u2022\u2022\u2022";
const FULL_MASK = BULLETS + BULLETS;
const PHONE_MASK = `${BULLETS} \u2022\u2022`;
const E164 = /^\+[1-9][0-9]{6,14}$/;
const TRIM = /^\p{White_Space}+|\p{White_Space}+$/gu;
/** D113: the masked string a server sends for a raw value; null stays null. */
export function applyMask(mask, value) {
  if (value === null) return null;
  const keep = mask?.keep ?? 0;
  if (mask?.kind === "phone") {
    const number = typeof value === "object" && value !== null && !Array.isArray(value) ? value.number : value;
    if (typeof number !== "string" || !E164.test(number) || keep === 0 || number.length - 1 < keep + 7) return PHONE_MASK;
    return `${PHONE_MASK} ${number.slice(-keep)}`;
  }
  if (mask?.kind !== "partial" || typeof value !== "string") return FULL_MASK;
  const points = [...value.replace(TRIM, "")];
  const tail = points.slice(-keep);
  if (points.length < 2 * keep + 4 || !tail.every((c) => /^[0-9A-Za-z]$/.test(c))) return FULL_MASK;
  return `${BULLETS} ${tail.join("")}`;
}
/** D113: whether a masked string on the wire has the shape its mask allows (table cells and form values). */
export function maskShapeOk(mask, masked) {
  if (masked === null) return true;
  if (typeof masked !== "string") return false;
  const keep = mask?.keep ?? 0;
  if (mask?.kind === "phone") return masked === PHONE_MASK || (keep > 0 && new RegExp(`^${PHONE_MASK} [0-9]{${keep}}$`).test(masked));
  if (mask?.kind === "partial") return masked === FULL_MASK || new RegExp(`^${BULLETS} [0-9A-Za-z]{${keep}}$`).test(masked);
  return masked === FULL_MASK;
}

/**
 * D133: problems of a `Content-Security-Policy` header value under the strict rule, `[]` when it
 * passes. Several policies (comma-joined headers) pass when one of them passes, since browsers
 * enforce all of them. Directive names and keywords compare case-insensitively; the first
 * occurrence of a directive wins, as in browsers.
 */
/**
 * D135: problems of the `Set-Cookie` header lines of one answer under `setCookies: "strict"`.
 * Each line is one cookie (never joined); attribute names compare case-insensitively and every
 * occurrence counts. Every cookie, cleared ones included, has `Secure`, `SameSite` Lax or Strict,
 * `Path=/` and no `Domain`, and `HttpOnly` unless its name is exactly `XSRF-TOKEN`. At least one
 * cookie is a live session cookie: `HttpOnly`, not `XSRF-TOKEN`, a non-empty value (one pair of
 * surrounding quotes stripped), not cleared: every `Max-Age` is a positive integer and every
 * `Expires` an HTTP-date in GMT after `now` (the step's case time); anything unparseable clears.
 */
export function setCookiesStrictProblems(lines, now, deviceCookie) {
  const problems = [];
  const list = Array.isArray(lines) ? lines : [];
  if (list.length === 0) return ["no Set-Cookie"];
  let live = false;
  list.forEach((line, i) => {
    const [pair, ...rest] = String(line).split(";");
    const eq = pair.indexOf("=");
    const name = eq === -1 ? "" : pair.slice(0, eq).trim();
    const raw = eq === -1 ? "" : pair.slice(eq + 1).trim();
    const value = raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
    const where = `cookie ${i} (${name || "unnamed"})`;
    if (name === "") problems.push(`${where}: no name`);
    const attrs = rest.map((a) => {
      const at = a.indexOf("=");
      return at === -1 ? [a.trim().toLowerCase(), undefined] : [a.slice(0, at).trim().toLowerCase(), a.slice(at + 1).trim()];
    });
    const all = (key) => attrs.filter(([k]) => k === key);
    if (all("secure").length === 0) problems.push(`${where}: no Secure`);
    const httpOnly = all("httponly").length > 0;
    if (!httpOnly && name !== "XSRF-TOKEN") problems.push(`${where}: no HttpOnly`);
    const sameSite = all("samesite");
    if (sameSite.length === 0 || sameSite.some(([, v]) => !["lax", "strict"].includes(String(v).toLowerCase()))) problems.push(`${where}: SameSite is not Lax or Strict`);
    const path = all("path");
    if (path.length === 0 || path.some(([, v]) => v !== "/")) problems.push(`${where}: Path is not /`);
    if (all("domain").length > 0) problems.push(`${where}: has Domain`);
    // Conservative: an occurrence that clears, or one that does not parse, makes the cookie cleared.
    const maxAge = all("max-age").map(([, v]) => (/^-?\d+$/.test(String(v ?? "")) ? Number(v) : 0));
    const expires = all("expires").map(([, v]) => (/ GMT$/.test(String(v ?? "")) ? Date.parse(v) : NaN));
    const cleared = maxAge.some((v) => v <= 0) || expires.some((t) => !(t > Date.parse(now)));
    // D138: the remember-device cookie is not the session cookie.
    if (httpOnly && name !== "XSRF-TOKEN" && name !== deviceCookie && value !== "" && !cleared) live = true;
  });
  if (!live) problems.push("no live session cookie (HttpOnly, not XSRF-TOKEN, a value, not cleared)");
  return problems;
}

/**
 * D174: what a `sameAs` pair compares of each answer's `Set-Cookie` lines: one entry per line, the
 * name (the text before the first `=`, trimmed, case kept; "" when the line has none), followed by
 * `; cleared` when the line unambiguously clears its cookie (an empty value after one pair of quotes
 * is stripped, a `Max-Age` of 0 or less, or an `Expires` HTTP-date in GMT not after `now`), sorted
 * by UTF-16 code units. Duplicates stay, so setting a cookie twice differs from setting it once.
 */
export function twinCookieNames(lines, now) {
  const start = Date.parse(now);
  return (Array.isArray(lines) ? lines : [])
    .map((line) => {
      const [pair, ...rest] = String(line).split(";");
      const eq = pair.indexOf("=");
      const name = eq === -1 ? "" : pair.slice(0, eq).trim();
      const raw = eq === -1 ? "" : pair.slice(eq + 1).trim();
      const value = raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
      const attrs = rest.map((a) => {
        const at = a.indexOf("=");
        return at === -1 ? [a.trim().toLowerCase(), ""] : [a.slice(0, at).trim().toLowerCase(), a.slice(at + 1).trim()];
      });
      const cleared =
        value === "" ||
        attrs.some(([k, v]) => k === "max-age" && /^-?\d+$/.test(v) && Number(v) <= 0) ||
        attrs.some(([k, v]) => k === "expires" && / GMT$/.test(v) && Date.parse(v) <= start);
      return cleared ? `${name}; cleared` : name;
    })
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * D138: the remember-device cookie of one answer. `issued`: exactly one live line named `cookie`
 * (other lines of that name only clear it), persistent for at most `maxDays` (`Expires` with 60 s of
 * clock slack), a value of 22 or more cookie octets, `Secure`, `HttpOnly`, `SameSite=Lax|Strict`,
 * `Path=/`, no `Domain`. Not issued: every line of that name is an unambiguous clear.
 */
export function rememberDeviceProblems(lines, now, device) {
  const list = (Array.isArray(lines) ? lines : []).map((line) => {
    const [pair, ...rest] = String(line).split(";");
    const eq = pair.indexOf("=");
    const raw = eq === -1 ? "" : pair.slice(eq + 1).trim();
    const attrs = rest.map((a) => {
      const at = a.indexOf("=");
      return at === -1 ? [a.trim().toLowerCase(), undefined] : [a.slice(0, at).trim().toLowerCase(), a.slice(at + 1).trim()];
    });
    return { name: eq === -1 ? "" : pair.slice(0, eq).trim(), value: raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw, all: (key) => attrs.filter(([k]) => k === key) };
  });
  const start = Date.parse(now);
  const limit = device.maxDays * 86400;
  const ages = (c) => c.all("max-age").map(([, v]) => (/^-?\d+$/.test(String(v ?? "")) ? Number(v) : NaN));
  const expiries = (c) => c.all("expires").map(([, v]) => (/ GMT$/.test(String(v ?? "")) ? Date.parse(v) : NaN));
  // A clear must be unambiguous: an empty value, a Max-Age of 0 or less, or a valid Expires in the past.
  const clears = (c) => c.value === "" || ages(c).some((v) => v <= 0) || expiries(c).some((t) => t <= start);
  const live = (c) => !clears(c) && !ages(c).some(Number.isNaN) && !expiries(c).some(Number.isNaN);
  const mine = list.filter((c) => c.name === device.cookie);
  if (!device.issued) return mine.some((c) => !clears(c)) ? [`${device.cookie} is set`] : [];
  const set = mine.filter((c) => !clears(c));
  if (set.length !== 1) return [`${set.length} lines set ${device.cookie}, not one`];
  const [c] = set;
  const problems = [];
  if (!live(c)) problems.push("an unparseable Max-Age or Expires");
  if (!/^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]{22,}$/.test(c.value)) problems.push("the value is not 22 or more cookie octets");
  if (ages(c).length === 0 && expiries(c).length === 0) problems.push("no Max-Age or Expires (a session cookie)");
  if (ages(c).some((v) => v > limit)) problems.push(`Max-Age above ${limit}`);
  if (expiries(c).some((t) => !(t <= start + (limit + 60) * 1000))) problems.push(`Expires later than ${device.maxDays} days`);
  if (c.all("secure").length === 0) problems.push("no Secure");
  if (c.all("httponly").length === 0) problems.push("no HttpOnly");
  const sameSite = c.all("samesite");
  if (sameSite.length === 0 || sameSite.some(([, v]) => !["lax", "strict"].includes(String(v).toLowerCase()))) problems.push("SameSite is not Lax or Strict");
  const path = c.all("path");
  if (path.length === 0 || path.some(([, v]) => v !== "/")) problems.push("Path is not /");
  if (c.all("domain").length > 0) problems.push("has Domain");
  return problems;
}

export function cspStrictProblems(value) {
  const policies = String(value ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (policies.length === 0) return ["no policy"];
  const results = policies.map(cspPolicyProblems);
  return results.some((r) => r.length === 0) ? [] : results[0];
}

function cspPolicyProblems(policy) {
  const directives = new Map();
  for (const part of policy.split(";")) {
    const tokens = part.trim().split(/[\t\n\f\r ]+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const name = tokens[0].toLowerCase();
    if (!directives.has(name)) directives.set(name, tokens.slice(1).map((t) => t.toLowerCase()));
  }
  const problems = [];
  const only = (name, allowed) => {
    const sources = directives.get(name);
    if (!sources || sources.length !== 1 || !allowed.includes(sources[0])) problems.push(`${name} is ${allowed.join(" or ")}`);
  };
  const unsafeScript = (t) => t === "*" || /^[a-z][a-z0-9+.-]*:$/.test(t) || /^\*\./.test(t) || t.includes("*") || ["'unsafe-inline'", "'unsafe-eval'", "'unsafe-hashes'", "'wasm-unsafe-eval'"].includes(t);
  const def = directives.get("default-src");
  if (!def) problems.push("default-src is present");
  else if (!def.includes("'self'") && !(def.length === 1 && def[0] === "'none'")) problems.push("default-src holds 'self' (or is 'none')");
  else if (def.some(unsafeScript)) problems.push("default-src has no wildcard, scheme source or unsafe keyword");
  for (const name of ["script-src", "script-src-elem", "script-src-attr"]) {
    const sources = directives.get(name);
    if (sources?.some(unsafeScript)) problems.push(`${name} has no wildcard, scheme source or unsafe keyword`);
  }
  if (directives.has("object-src")) only("object-src", ["'none'"]);
  else if (!(def?.length === 1 && def[0] === "'none'")) problems.push("object-src is 'none'");
  only("base-uri", ["'self'", "'none'"]);
  const form = directives.get("form-action");
  if (!form || !form.includes("'self'") || form.some((t) => t.includes("*") || /^[a-z][a-z0-9+.-]*:$/.test(t))) problems.push("form-action holds 'self' and no wildcard or scheme source");
  only("frame-ancestors", ["'none'", "'self'"]);
  return problems;
}

/** D245 item 7: a plain decimal number, written unguarded in a number column of a CSV export. */
const EXPORT_PLAIN_NUMBER = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;
/** D245 item 7: the text of one CSV cell (a title of the first row included) after the formula guard, before quoting. */
export function csvGuard(value, { number = false } = {}) {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : String(value);
  const plainNumber = (number || typeof value === "number") && EXPORT_PLAIN_NUMBER.test(text);
  return !plainNumber && /^([\t\r\n]|\p{White_Space}*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20])/u.test(text) ? `'${text}` : text;
}
/** D245 item 7: one CSV field of an export: the formula guard, then RFC 4180 quoting. */
export function csvField(value, { number = false, delimiter = "," } = {}) {
  const text = csvGuard(value, { number });
  return text.includes(delimiter) || /["\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** D245 item 4: the `Content-Disposition` value of an export. */
export function exportDisposition(base, date, format) {
  let name = String(base)
    .replace(/\p{White_Space}/gu, " ")
    .replace(/[/\\:*?"<>|\u0000-\u001f\u007f-\u009f\p{Cf}]/gu, "")
    .replace(/ +/g, " ")
    .replace(/^[. ]+/, "")
    .replace(/ +$/, "");
  name = [...name].slice(0, 120).join("").replace(/\p{White_Space}+$/u, "");
  if (name === "") name = "export";
  const full = `${name}-${date}.${format}`;
  const ascii = [...full].map((c) => (/^[\x20-\x7e]$/.test(c) ? c : "_")).join("");
  const star = [...new TextEncoder().encode(full)].map((b) => (/^[A-Za-z0-9!#$&+.^_`|~-]$/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `%${b.toString(16).toUpperCase().padStart(2, "0")}`)).join("");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${star}`;
}

/** D247 item 3: accent folding of Latin letters only, after the case folding of Q9. */
export function foldAccents(text) {
  let out = "";
  let latinBase = false;
  for (const c of String(text).normalize("NFD")) {
    if (/\p{Mn}/u.test(c)) {
      if (!latinBase) out += c;
      continue;
    }
    latinBase = /\p{Script=Latin}/u.test(c);
    out += c;
  }
  return out.normalize("NFC");
}

/** D246: a view state holds at most 4096 bytes of UTF-8 in its keys and values together. */
export function viewStateProblems(where, state) {
  if (!Array.isArray(state)) return [];
  const bytes = state.reduce((n, pair) => n + (Array.isArray(pair) ? pair.reduce((m, part) => m + new TextEncoder().encode(String(part)).length, 0) : 0), 0);
  return bytes > 4096 ? [`${where}: the view state holds ${bytes} bytes of keys and values, more than 4096 (D246)`] : [];
}

// D248: the payload a dev MCP server answers with `page-schema`, without what records, users and
// sessions put in it. `table` is `dev-mcp.schema.json#/$defs/redaction` (fixtures/dev-mcp/defs/redaction/valid/keys.json).
export const DEV_REDACTED = (value) => {
  if (value === null) return null;
  if (Array.isArray(value)) return "[redacted:array]";
  return `[redacted:${typeof value}]`;
};

export function devSchema(value, table) {
  const keep = new Set(table.keep);
  const data = new Set(table.data);
  const hrefs = new Set(table.hrefs);
  const flags = new Set(table.flags);
  const walk = (node, key) => {
    if (Array.isArray(node)) return node.map((item) => walk(item, key));
    if (node && typeof node === "object") {
      // A null prototype keeps a member named `__proto__` as a member, as other languages do.
      const out = Object.create(null);
      for (const [name, child] of Object.entries(node)) {
        if (data.has(name) || !keep.has(name)) out[name] = DEV_REDACTED(child);
        else if (flags.has(name) && typeof child !== "boolean") out[name] = DEV_REDACTED(child);
        else out[name] = walk(child, name);
      }
      return out;
    }
    if (typeof node === "string" && hrefs.has(key)) return devHref(node);
    return node;
  };
  const out = walk(value, null);
  if (value?.kind === "form" || value?.kind === "detail") {
    // A detail page and a form that edits a record take their title from the record; any form's
    // subtitle and description may be computed from the user or the record (a verification address).
    const isRecordPage = value.kind === "detail" || value.model != null;
    for (const name of table.recordRoot) {
      if (Object.hasOwn(value, name) && (name !== "title" || isRecordPage)) out[name] = DEV_REDACTED(value[name]);
    }
  }
  return out;
}

// The path of a local href stays; its query and fragment carry values (filters, search, signatures).
// Anything that is not a local path (an absolute URL, `mailto:`, `tel:`) is replaced whole.
export function devHref(text) {
  if (!text.startsWith("/") || text.startsWith("//")) return DEV_REDACTED(text);
  const cut = text.search(/[?#]/);
  return cut === -1 ? text : `${text.slice(0, cut)}${text[cut] === "?" ? "?[redacted]" : "#[redacted]"}`;
}

// D248 item 3: one page of the docs index from one Markdown file. ATX headings of depth 1 to 3
// outside fenced code start sections; text before the first heading belongs to the page title.
export function devDocsPage(page, markdown, fallbackTitle) {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const sections = [];
  let current = null;
  let fence = null;
  let title = null;
  const body = [];
  const flush = () => {
    if (current) sections.push({ ...current, text: body.join("\n").trim() });
    body.length = 0;
  };
  for (const line of lines) {
    // A fence closes only on the same character, at least as long, with no info string (CommonMark).
    const fenceMark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    let isFenceLine = false;
    if (fenceMark) {
      if (fence === null && !(fenceMark[1][0] === "`" && fenceMark[2].includes("`"))) {
        fence = fenceMark[1];
        isFenceLine = true;
      } else if (fence !== null && fenceMark[1][0] === fence[0] && fenceMark[1].length >= fence.length && fenceMark[2].trim() === "") {
        fence = null;
        isFenceLine = true;
      }
    }
    const heading = fence === null && !isFenceLine ? /^ {0,3}(#{1,3})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line) : null;
    if (heading) {
      if (current || body.join("").trim() !== "") {
        if (!current) current = { heading: fallbackTitle, depth: 1 };
        flush();
      }
      current = { heading: heading[2].trim(), depth: heading[1].length };
      if (title === null && current.depth === 1) title = current.heading;
    } else {
      body.push(line);
    }
  }
  if (!current) current = { heading: fallbackTitle, depth: 1 };
  flush();
  return { page, title: title ?? fallbackTitle, sections };
}

const DEV_TOKEN = /[^\p{L}\p{N}]+/u;
const devFold = (text) => text.normalize("NFKC").toLowerCase();

// D248 item 3: the ranked matches of `search-docs` over the indexes in their order (spec, backend, renderer).
export function devSearch(indexes, query, area) {
  const tokens = [...new Set(devFold(query).split(DEV_TOKEN).filter(Boolean))];
  if (tokens.length === 0) return [];
  const hits = [];
  for (const index of indexes) {
    if (area && ["spec", "backend", "renderer"].includes(area) && index.source !== area) continue;
    for (const page of index.pages) {
      if (area && !["spec", "backend", "renderer"].includes(area) && !page.page.startsWith(area)) continue;
      for (const [section_index, section] of page.sections.entries()) {
        const heading = devFold(section.heading);
        const text = devFold(section.text);
        if (!tokens.every((t) => heading.includes(t) || text.includes(t))) continue;
        const score = tokens.reduce((sum, t) => sum + (heading.includes(t) ? 3 : 0) + (text.includes(t) ? 1 : 0), 0);
        hits.push({ score, order: hits.length, page, section, index: section_index });
      }
    }
  }
  hits.sort((a, b) => b.score - a.score || a.order - b.order);
  return hits.slice(0, 10).map(({ page, section, index }) => ({
    page: page.page,
    title: page.title,
    heading: section.heading,
    section: index,
    excerpt: devExcerpt(section.text, tokens),
  }));
}

// Up to 200 code points of the section's text, from 80 before the first token found in it.
function devExcerpt(original, tokens) {
  const chars = [...original.replace(/\s+/g, " ").trim()];
  const flat = chars.join("");
  const lower = devFold(flat);
  let at = -1;
  for (const t of tokens) {
    const i = lower.indexOf(t);
    if (i !== -1 && (at === -1 || i < at)) at = i;
  }
  // Positions in the folded text can drift from the original after NFKC; clamp to the original.
  const start = Math.max(0, Math.min(at === -1 ? 0 : [...lower.slice(0, at)].length - 80, chars.length));
  const end = Math.min(chars.length, start + 200);
  return `${start > 0 ? "…" : ""}${chars.slice(start, end).join("")}${end < chars.length ? "…" : ""}`;
}

// D248 item 3: `read-doc`: a whole page, or one section (by its index in the page) with the
// sections under it; above 200000 code points, the outline of what was asked instead.
export const DEV_READ_LIMIT = 200000;
export function devReadDoc(page, section) {
  let sections = page.sections;
  if (section !== undefined) {
    if (!Number.isInteger(section) || section < 0 || section >= sections.length) return null;
    let end = section + 1;
    while (end < sections.length && sections[end].depth > sections[section].depth) end += 1;
    sections = sections.slice(section, end);
  }
  const markdown = `${sections.map((s) => `${"#".repeat(s.depth)} ${s.heading}\n\n${s.text}`.trimEnd()).join("\n\n")}\n`;
  if ([...markdown].length <= DEV_READ_LIMIT) return { page: page.page, title: page.title, markdown };
  const first = section ?? 0;
  return { page: page.page, title: page.title, outline: sections.map((s, i) => ({ section: first + i, heading: s.heading, depth: s.depth })) };
}

/**
 * D249 item 3: whether an attribute name is secret by name alone. The name is normalized (acronym and
 * camelCase runs split, lower-cased, every run of other characters one `_`) and split on `_`; it is secret
 * when one of its words is `password`, `passwd`, `passcode`, `secret`, `token`, `pin`, `apikey`,
 * `credential`, `credentials`, `hash` or `salt`, when it starts with `password`, `otp`, `recovery` or
 * `two_factor`, or when it ends with `_key`.
 */
export function changeLogSecret(name) {
  const snake = String(name)
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const tokens = snake.split("_");
  if (tokens.some((t) => ["password", "passwd", "passcode", "secret", "token", "pin", "apikey", "credential", "credentials", "hash", "salt"].includes(t))) return true;
  if (["password", "otp", "recovery", "two_factor"].some((prefix) => snake.startsWith(prefix))) return true;
  return snake.endsWith("_key");
}

/** D249 item 10: the display text of a stored value. */
function changeLogText(value) {
  if (value === null || value === undefined) return null;
  let text;
  if (typeof value === "string") text = value;
  else if (typeof value === "number" || typeof value === "boolean") text = String(value);
  else text = JSON.stringify(value, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
  const points = [...text];
  return points.length > 1000 ? `${points.slice(0, 999).join("")}…` : text;
}

/**
 * D249 items 7 to 10: what the change log of a case (`input.changeLog`) answers `who` (`{id, abilities,
 * attributes}`) for a `GET` of `path` with the query `params` (`[name, value]` pairs), given the seed in
 * `db` and the dictionary `en`. Returns `{status}` for a refusal, `{status: 200, rows}` (table-data) for the
 * list data call, `{status: 200, schema}` for the list page (`page: true`) and `{status: 200, detail}` for an
 * entry page; `{status: 400, unmodelled}` for a query this oracle does not model.
 */
export function changeLogRead(db, input, who, path, params, en, page = false) {
  const log = input.changeLog;
  // `ability` and `see` left out are open; a bypass, `unregistered` or unmask ability left out is held by nobody.
  const has = (ability) => !ability || (who.abilities ?? []).includes(ability);
  const granted = (ability) => ability !== undefined && (who.abilities ?? []).includes(ability);
  if (!has(log.ability)) return { status: 403 };
  const attr = (name) => (name === "id" ? who.id : who.attributes?.[name] ?? null);
  const reaches = (scope, row) => !scope || granted(scope.bypass) || scope.where.every(({ column, actor }) => row[column] !== undefined && row[column] !== null && String(row[column]) === String(attr(actor)));
  const subjects = new Map(log.subjects.map((s) => [s.type, s]));
  const readable = log.subjects.filter((s) => has(s.ability));
  const perPage = log.perPage ?? 25;
  const label = (key) => en[key] ?? key;
  const ORIGINS = ["ui", "api", "mcp", "console", "queue", "system"];
  const EVENTS = ["created", "updated", "deleted"];

  if (page) {
    const select = (name, options) => ({ name, options, strategy: "exact", title: label(`ui.changes.filter.${name}`), type: "select" });
    const filters = [
      ...(readable.length > 0 ? [select("type", readable.map((s) => ({ label: s.title, value: s.type })))] : []),
      select("event", EVENTS.map((e) => ({ label: label(`ui.changes.event.${e}`), value: e }))),
      select("origin", ORIGINS.map((o) => ({ label: label(`ui.changes.origin.${o}`), value: o }))),
      { name: "subject", strategy: "exact", title: label("ui.changes.filter.subject"), type: "text" },
    ];
    const column = (name, type, extra = {}) => ({ name, title: label(`ui.changes.column.${name}`), type, ...extra });
    return {
      status: 200,
      schema: {
        $v: 1,
        actions: [],
        buttons: { global: [], row: [] },
        columns: [column("at", "text", { format: "datetime", sortable: true }), column("event", "badge"), column("subject", "text"), column("causer", "text"), column("origin", "badge"), column("fields", "text")],
        endpoint: "/_xk/table/change-log",
        filters,
        id: "change-log",
        kind: "table",
        pagination: { perPage },
        selectable: false,
        sort: { allowed: ["at"], default: "-at" },
        title: label("ui.changes.title"),
      },
    };
  }

  const entries = db.prepare(`SELECT * FROM "${log.table}"`).all().map((row) => ({ ...row, attribute_changes: JSON.parse(row.attribute_changes), properties: JSON.parse(row.properties) }));
  const view = (entry) => {
    const subject = subjects.get(entry.subject_type);
    const changes = entry.attribute_changes ?? {};
    const xk = entry.properties?.xitekit ?? {};
    const origin = ORIGINS.includes(xk.origin) ? xk.origin : "system";
    const secretChanged = new Set(xk.secretChanged ?? []);
    const stored = [...new Set([...Object.keys(changes.old ?? {}), ...Object.keys(changes.attributes ?? {})])];
    let registered = false;
    if (subject && has(subject.ability)) {
      const record = db.prepare(`SELECT * FROM "${subject.table}" WHERE "id" = ?`).get(entry.subject_id);
      if (record) {
        if (!reaches(subject.scope, record)) return null;
        registered = true;
      } else if (!subject.scope || granted(subject.scope.bypass)) {
        registered = true;
      } else if (subject.scopeSnapshot && xk.scope) {
        const where = new Map(subject.scope.where.map((w) => [w.column, w.actor]));
        if (subject.scopeSnapshot.length > 0 && subject.scopeSnapshot.every((column) => where.has(column) && Object.hasOwn(xk.scope, column) && String(xk.scope[column]) === String(attr(where.get(column))))) registered = true;
      }
    } else if (subject) {
      return null;
    }
    if (!registered && !granted(log.unregistered)) return null;
    const value = (side, name) => changeLogText(Object.hasOwn(changes[side] ?? {}, name) ? changes[side][name] : null);
    const item = (name, label_, masked) => {
      if (masked) return { label: label_, masked: true, name };
      const out = { label: label_, name };
      if (entry.event !== "created") out.old = value("old", name);
      if (entry.event !== "deleted") out.new = value("attributes", name);
      return out;
    };
    let items;
    if (registered) {
      items = subject.fields
        .filter((f) => has(f.see) && (stored.includes(f.name) || secretChanged.has(f.name)))
        .map((f) => item(f.name, f.label, f.secret === true || changeLogSecret(f.name) || secretChanged.has(f.name) || (f.sensitive !== undefined && !granted(f.sensitive.unmask))));
      if (entry.event === "updated" && items.length === 0) return null;
    } else {
      items = [...new Set([...stored, ...secretChanged])].sort().map((name) => item(name, name, true));
    }
    const title = registered ? subject.title : entry.subject_type;
    const subjectCell = { text: `${title} #${entry.subject_id}`, v: `${entry.subject_type}:${entry.subject_id}` };
    let causer;
    if (entry.causer_id === null || entry.causer_id === undefined) causer = { text: label("ui.changes.causer.system"), v: null };
    else {
      const user = entry.causer_type === log.causers.type ? db.prepare(`SELECT * FROM "${log.causers.table}" WHERE "id" = ?`).get(entry.causer_id) : undefined;
      causer = user && reaches(log.causers.scope, user) ? { v: user[log.causers.label] } : { text: label("ui.changes.causer.someone"), v: null };
    }
    const cells = {
      at: { format: "datetime", v: entry.created_at },
      causer,
      event: { text: label(`ui.changes.event.${entry.event}`), v: entry.event },
      fields: { v: items.map((i) => i.label) },
      origin: { text: label(`ui.changes.origin.${origin}`), v: origin },
      subject: subjectCell,
    };
    return { entry, cells, items };
  };

  const base = log.url;
  if (path !== base) {
    const id = path.startsWith(`${base}/`) ? path.slice(base.length + 1) : null;
    if (id === null || !/^[1-9][0-9]{0,15}$/.test(id)) return { status: 404 };
    const entry = entries.find((e) => String(e.id) === id);
    const seen = entry ? view(entry) : null;
    if (!seen) return { status: 404 };
    const { cells, items } = seen;
    const fieldItem = (name) => ({ label: label(`ui.changes.column.${name}`), name, value: cells[name] });
    return {
      status: 200,
      detail: {
        $v: 1,
        blocks: [
          { id: "entry", items: ["at", "event", "subject", "causer", "origin"].map(fieldItem), title: label("ui.changes.entry"), type: "fields" },
          { event: seen.entry.event, id: "changes", items, title: label("ui.changes.title"), type: "changes" },
        ],
        endpoint: `/_xk/change-log/${seen.entry.id}`,
        id: "change-log.show",
        kind: "detail",
        model: { key: seen.entry.id },
        title: cells.subject.text,
      },
    };
  }

  let shown = entries.map(view).filter(Boolean);
  const filters = {};
  let pageNo = 1;
  let sort = "-at";
  const ignored = [];
  for (const [name, raw] of params) {
    const filter = /^filter\[([a-z]+)\]$/.exec(name)?.[1];
    if (name === "page") {
      pageNo = /^[1-9][0-9]*$/.test(raw) ? Number(raw) : 1;
      continue;
    }
    if (name === "sort") {
      if (raw === "at" || raw === "-at") sort = raw;
      else return { status: 400, unmodelled: `sort ${raw}` };
      continue;
    }
    const value = raw.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
    if (filter === undefined || value === "") return { status: 400, unmodelled: name };
    const options = { type: readable.length > 0 ? readable.map((s) => s.type) : null, event: EVENTS, origin: ORIGINS }[filter];
    if (filter === "subject") {
      filters.subject = value;
      shown = shown.filter((s) => `${s.entry.subject_type}:${s.entry.subject_id}` === value && (subjects.has(s.entry.subject_type) ? has(subjects.get(s.entry.subject_type).ability) : false));
    } else if (options) {
      if (!options.includes(value)) return { status: 422, body: { errors: { [`filter.${filter}`]: [en["table.filter.invalid"].replace("{filter}", label(`ui.changes.filter.${filter}`))] } } };
      filters[filter] = value;
      shown = shown.filter((s) => (filter === "type" ? s.entry.subject_type : filter === "event" ? s.entry.event : s.cells.origin.v) === value);
    } else {
      return { status: 400, unmodelled: name };
    }
  }
  shown.sort((a, b) => (a.entry.created_at < b.entry.created_at ? -1 : a.entry.created_at > b.entry.created_at ? 1 : a.entry.id - b.entry.id) * (sort === "-at" ? -1 : 1));
  const total = shown.length;
  const lastPage = Math.max(1, Math.ceil(total / perPage));
  const rows = shown.slice((pageNo - 1) * perPage, pageNo * perPage).map((s) => ({ cells: s.cells, key: s.entry.id }));
  return { status: 200, rows: { meta: { filters, ignored, lastPage, page: pageNo, perPage, search: { fields: {}, strict: false, term: "" }, sort, total }, rows } };
}
