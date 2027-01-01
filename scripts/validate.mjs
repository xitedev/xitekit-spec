import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  classifyFixture,
  fixturesDir,
  listFiles,
  loadJson,
  loadSchemas,
  dashboardProblems,
  detailProblems,
  statMoneyProblems,
  modelTargetProblems,
  passwordValueProblems,
  phoneValueProblems,
  authIdentifierProblems,
  rel,
  resolveRef,
  root,
  searchSpecProblems,
  inputNameProblems,
  childRefProblems,
  secretInputProblems,
  reorderKeyProblems,
  presetLabelProblems,
  childRefPlacementProblems,
  keylessPlacementProblems,
  tableProblems,
  viewStateProblems,
  filterDefaultProblems,
  caseInputProblems,
  twoFactorResponseProblems,
  mcpResponseProblems,
  chartAxisProblems,
  chartProblems,
  listProblems,
  includedProblems,
  progressProblems,
  paletteProblems,
  chromeProblems,
} from "./lib.mjs";

let failed = 0;
function fail(message, details) {
  failed += 1;
  console.error(message);
  if (details) {
    console.error(JSON.stringify(details, null, 2));
  }
}

const { ajv, ids, errors } = loadSchemas();
for (const message of errors) {
  fail(message);
}
if (ids.size === 0) {
  fail("no schemas found");
  process.exit(1);
}

for (const [schemaId, id] of ids) {
  try {
    ajv.getSchema(id);
    console.log(`schema ok: schema/${schemaId}.schema.json`);
  } catch (error) {
    fail(`schema/${schemaId}.schema.json: schema failed meta-validation or compilation`);
    console.error(error);
  }
}

// Wire keys defined by the contract are camelCase (docs/decisions.md, Q8). `$v` is the
// version marker; the listed keys belong to the conformance harness, not to the wire.
const WIRE_KEY = /^[a-z][A-Za-z0-9]*$/;
const KEY_EXCEPTIONS = new Set(["$v", "case.schema.json:expected_ids", "case.schema.json:expected_ignored", ...["log_name", "subject_type", "subject_id", "causer_type", "causer_id", "attribute_changes", "batch_uuid", "created_at", "updated_at"].map((column) => `change-log.schema.json:${column}`)]);
const SUBSCHEMA_MAPS = ["properties", "patternProperties", "$defs", "dependentSchemas"];
const SUBSCHEMA_LISTS = ["allOf", "anyOf", "oneOf", "prefixItems"];
const SUBSCHEMA_ONE = ["items", "not", "if", "then", "else", "additionalProperties", "unevaluatedProperties", "propertyNames", "contains", "unevaluatedItems"];
function lintKeys(file, schema, at) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return;
  const names = [...Object.keys(schema.properties ?? {}), ...(Array.isArray(schema.required) ? schema.required : [])];
  for (const name of names) {
    if (!WIRE_KEY.test(name) && !KEY_EXCEPTIONS.has(name) && !KEY_EXCEPTIONS.has(`${file}:${name}`)) {
      fail(`schema/${file}${at}: key ${JSON.stringify(name)} is not camelCase`);
    }
  }
  for (const keyword of SUBSCHEMA_MAPS) {
    for (const [name, sub] of Object.entries(schema[keyword] ?? {})) lintKeys(file, sub, `${at}/${keyword}/${name}`);
  }
  for (const keyword of SUBSCHEMA_LISTS) {
    (schema[keyword] ?? []).forEach((sub, i) => lintKeys(file, sub, `${at}/${keyword}/${i}`));
  }
  for (const keyword of SUBSCHEMA_ONE) lintKeys(file, schema[keyword], `${at}/${keyword}`);
}
for (const file of listFiles(join(root, "schema"), (name) => name.endsWith(".schema.json"))) {
  const loaded = loadJson(file);
  if (loaded.ok) lintKeys(basename(file), loaded.value, "");
}

// Rules JSON Schema cannot express. A fixture that breaks one counts as invalid.
function semanticProblems(ref, value) {
  // D73: a bare formRef fixture is checked by its schema alone; placement is checked in payloads.
  const placement = ref === "common#/$defs/formRef" ? [] : [...childRefPlacementProblems(value), ...keylessPlacementProblems(value)];
  return [...placement, ...payloadProblems(ref, value)];
}

function payloadProblems(ref, value) {
  // D249 item 2, D250 item 1: spatie writes the event name into both columns.
  if (ref === "change-log") return value?.description === value?.event ? [] : [`description ${JSON.stringify(value?.description)} is not the event ${JSON.stringify(value?.event)}`];
  if (ref === "dashboard") return dashboardProblems(value);
  if (ref === "detail") return detailProblems(value);
  if (ref === "dashboard#/$defs/stat") return statMoneyProblems("stat", value);
  if (ref === "dashboard#/$defs/statWidgetResponse") return statMoneyProblems("lazy stat", value);
  if (ref === "dashboard#/$defs/list" || ref === "dashboard#/$defs/listWidgetResponse") return listProblems("list", value);
  if (ref === "dashboard#/$defs/progress" || ref === "dashboard#/$defs/progressWidgetResponse") return progressProblems("progress", value);
  // D20: password inputs are never pre-filled, on any form a client can receive.
  // D25: the computed update target `endpoint + "/" + encodeURIComponent(String(model.key))` is a localHref.
  if (ref === "form" || ref === "auth") return [...phoneValueProblems(value), ...passwordValueProblems(value), ...modelTargetProblems(value), ...inputNameProblems(value), ...childRefProblems(value), ...authIdentifierProblems(value), ...secretInputProblems(value)];
  if (ref === "dashboard#/$defs/chartWidgetResponse") return chartProblems("lazy chart", value);
  if (ref === "dashboard#/$defs/chart") return [...chartProblems(`chart ${value?.id}`, value?.data, value?.chart, value?.xType), ...chartAxisProblems(`chart ${value?.id}`, value)];
  if (ref === "auth#/$defs/twoFactorResponse") return twoFactorResponseProblems(value);
  if (ref === "auth#/$defs/mcpResponse") return mcpResponseProblems(value);
  if (ref === "shared-props#/$defs/paletteResponse") return paletteProblems(value);
  if (ref === "shared-props") return chromeProblems(value);
  if (ref === "layout#/$defs/page") return chromeProblems({ page: value });
  if (ref === "menu#/$defs/userMenu") return chromeProblems({ userMenu: value });
  if (ref === "form#/$defs/resolveResponse") return [...phoneValueProblems(value), ...passwordValueProblems(value), ...inputNameProblems(value)];
  // The Xitekit page carries the payload in props.schema; the payload's own rules apply there too.
  if (ref === "page") {
    const chrome = chromeProblems(value?.props?.xk);
    if (chrome.length > 0) return chrome;
    const payload = value?.props?.schema;
    if (payload?.kind === "form") return [...phoneValueProblems(payload), ...passwordValueProblems(payload), ...modelTargetProblems(payload), ...inputNameProblems(payload), ...childRefProblems(payload), ...authIdentifierProblems(payload), ...secretInputProblems(payload), ...presetLabelProblems(payload, value?.props?.xk?.i18n)];
    if (payload?.kind === "dashboard") return dashboardProblems(payload);
    if (payload?.kind === "detail") return detailProblems(payload);
    if (payload?.kind === "table") return tableProblems(payload);
    return [];
  }
  if (ref === "dashboard#/$defs/tableWidgetResponse") return [...tableProblems(value?.table), ...includedProblems(value?.data, value?.table?.includes ?? null)];
  if (ref === "table") return tableProblems(value);
  if (ref === "table-data") return includedProblems(value);
  if (ref === "table#/$defs/reorderRequest") return reorderKeyProblems(value);
  if (ref === "table#/$defs/view" || ref === "table#/$defs/viewState") return viewStateProblems("view", ref === "table#/$defs/view" ? value?.state : value);
  if (ref === "table#/$defs/viewSaveResponse") return viewStateProblems("view", value?.view?.state);
  if (ref === "table#/$defs/viewList") return (Array.isArray(value?.items) ? value.items : []).flatMap((v, i) => viewStateProblems(`items/${i}`, v?.state));
  if (ref === "command") return Array.isArray(value?.fields) ? secretInputProblems({ fields: value.fields }) : [];
  if (ref === "case-input") return caseInputProblems(value);
  // D248: tool names are unique within a dev MCP server.
  if (ref === "dev-mcp") {
    const names = (value?.tools ?? []).map((tool) => tool?.name);
    return names.filter((name, i) => names.indexOf(name) !== i).map((name) => `dev MCP tool ${name} is listed twice (D248)`);
  }
  if (ref === "filter") return filterDefaultProblems(value);
  const spec =
    ref === "search" ? value
    : ref === "case" && value?.kind === "search" ? value.spec
    : undefined;
  return spec ? searchSpecProblems(spec) : [];
}

const coverage = new Map([...ids.keys()].map((schemaId) => [schemaId, { valid: 0, invalid: 0 }]));
const validatorCache = new Map();
function validatorFor(ref) {
  if (!validatorCache.has(ref)) {
    const uri = resolveRef(ids, ref);
    validatorCache.set(ref, uri ? ajv.getSchema(uri) ?? null : null);
  }
  return validatorCache.get(ref);
}

const DECLARED_NAMES = new Set();
(function collect(node) {
  if (Array.isArray(node)) { node.forEach(collect); return; }
  if (!node || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node)) {
    if ((key === "properties" || key === "patternProperties") && value && typeof value === "object") Object.keys(value).forEach((name) => DECLARED_NAMES.add(name));
    collect(value);
  }
})(listFiles(join(root, "schema"), (name) => name.endsWith(".schema.json")).map((path) => loadJson(path).value));

const files = listFiles(fixturesDir);
if (files.length === 0) {
  fail("no fixture files found");
}

for (const file of files) {
  const relPath = rel(fixturesDir, file);
  const name = basename(file);
  if (!name.endsWith(".json")) {
    if (name === "seed.sql") {
      continue;
    }
    fail(`${relPath}: unexpected non-JSON fixture (only seed.sql is allowed)`);
    continue;
  }

  const loaded = loadJson(file);
  if (!loaded.ok) {
    fail(`${relPath}: not JSON (${loaded.error.message})`);
    continue;
  }

  const target = classifyFixture(file, loaded.value);
  if (target.error) {
    fail(`${relPath}: ${target.error}`);
    continue;
  }
  const validate = validatorFor(target.ref);
  if (!validate) {
    fail(`${relPath}: no schema for ${target.ref}`);
    continue;
  }

  if (target.consumer) {
    checkConsumerFixture(relPath, target, validate, loaded.value);
    continue;
  }

  const schemaOk = validate(loaded.value);
  const problems = schemaOk ? semanticProblems(target.ref, loaded.value) : [];
  const ok = schemaOk && problems.length === 0;
  if (target.expectValid && !ok) {
    fail(`expected valid, but failed: ${relPath} (${target.ref})`, schemaOk ? problems : validate.errors);
    continue;
  }
  if (!target.expectValid && ok) {
    fail(`expected invalid, but passed: ${relPath} (${target.ref})`);
    continue;
  }
  coverage.get(target.schemaId)[target.expectValid ? "valid" : "invalid"] += 1;
  console.log(`fixture ok: ${relPath} (${target.ref}, ${target.expectValid ? "valid" : "invalid"})`);

  if (target.schemaId === "case-protocol" && target.expectValid) {
    checkProtocolBodies(file, loaded.value);
  }
}

/**
 * D115: exactly `{ unknown: [JSON pointers], payload }`. The payload is what a producer of a later minor
 * sends: strict validation refuses it, every pointer names an object member whose name no schema declares,
 * each pointer alone is needed, and the payload is valid once the members at `unknown` are ignored.
 */
function checkConsumerFixture(relPath, target, validate, fixture) {
  const pointers = fixture?.unknown;
  const shapeOk = fixture && typeof fixture === "object" && !Array.isArray(fixture)
    && Object.keys(fixture).sort().join(",") === "payload,unknown"
    && fixture.payload && typeof fixture.payload === "object"
    && Array.isArray(pointers) && pointers.length > 0 && pointers.every((pointer) => typeof pointer === "string" && pointer.startsWith("/"));
  if (!shapeOk) {
    fail(`${relPath}: a consumer fixture is exactly { unknown: [JSON pointers], payload }`);
    return;
  }
  const passes = (value) => validate(value) && semanticProblems(target.ref, value).length === 0;
  const strip = (keep) => {
    const copy = structuredClone(fixture.payload);
    for (const pointer of pointers) {
      if (pointer === keep) continue;
      const parts = pointer.split("/").slice(1).map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
      if (parts.some((part) => part === "buttons" || part === "actions" || part === "confirms")) return { error: `unknown pointer ${pointer} passes through a command; commands stay fail closed (D43, D115), so this is not a consumer fixture` };
      const key = parts.pop();
      let owner = copy;
      for (const part of parts) owner = owner?.[part];
      if (!owner || typeof owner !== "object" || Array.isArray(owner) || !Object.hasOwn(owner, key)) return { error: `unknown pointer ${pointer} names no object member` };
      if (DECLARED_NAMES.has(key)) return { error: `unknown pointer ${pointer} names ${key}, which a schema declares; a consumer fixture adds only undeclared keys` };
      delete owner[key];
    }
    return { value: copy };
  };
  if (passes(fixture.payload)) {
    fail(`${relPath}: the payload passes strict validation; a consumer fixture carries a key producers may not send yet`);
    return;
  }
  const all = strip(null);
  if (all.error) {
    fail(`${relPath}: ${all.error}`);
    return;
  }
  if (!passes(all.value)) {
    fail(`${relPath}: the payload with its unknown keys ignored is not valid (D115)`, validate(all.value) ? semanticProblems(target.ref, all.value) : validate.errors);
    return;
  }
  for (const pointer of pointers) {
    const others = strip(pointer);
    if (!others.error && passes(others.value)) {
      fail(`${relPath}: unknown pointer ${pointer} is not needed; the payload passes without it (D115)`);
      return;
    }
  }
  console.log(`fixture ok: ${relPath} (${target.ref}, consumer)`);
}

function checkProtocolBodies(file, protocol) {
  const relPath = rel(fixturesDir, file);
  for (const step of protocol.steps) {
    let body = step.body;
    if (step.bodyFile) {
      const sibling = join(dirname(file), step.bodyFile);
      if (!existsSync(sibling)) {
        fail(`${relPath}: step ${step.id} bodyFile ${step.bodyFile} does not exist`);
        continue;
      }
      body = loadJson(sibling).value;
    }
    if (!step.schema) {
      continue;
    }
    // A 200 page step may name only its schema: the page content is the backend's own (D91).
    if (body === undefined && step.status === 200 && step.schema === "page.schema.json") continue;
    if (body === undefined) {
      fail(`${relPath}: step ${step.id} names a schema but has no body`);
      continue;
    }
    const validate = validatorFor(step.schema.replace(".schema.json", ""));
    if (!validate) {
      fail(`${relPath}: step ${step.id} schema ${step.schema} not found`);
      continue;
    }
    if (!validate(body)) {
      fail(`${relPath}: step ${step.id} body does not match ${step.schema}`, validate.errors);
      continue;
    }
    for (const problem of semanticProblems(step.schema.replace(".schema.json", ""), body)) {
      fail(`${relPath}: step ${step.id}: ${problem}`);
    }
  }
}

// Fixtures the renderer and backends pin by name; a rename or deletion must fail here rather
// than silently shrink what consumers test against.
const REQUIRED_FIXTURES = [
  "dev-mcp/valid/xitekit.json",
  "dev-mcp/defs/redaction/valid/keys.json",
  "change-log/valid/updated.json",
  "detail/valid/blocks-changes.json",
  "table/consumer/added-keys.json",
  "table-data/consumer/added-keys.json",
  "form/consumer/added-field-key.json",
  "dashboard/consumer/added-widget-key.json",
  "detail/consumer/added-keys.json",
  "shared-props/consumer/added-keys.json",
  "page/consumer/added-keys.json",
  "shared-props/valid/app-tabs-user-menu-datetime.json",
  "command/valid/row-action-no-confirm.json",
  "auth/valid/forgot.json",
  "detail/valid/blocks.json",
  "page/valid/detail-blocks.json",
  "auth/valid/login.json",
  "auth/valid/login-without-links.json",
  "auth/valid/login-without-remember.json",
  "auth/valid/profile-edit.json",
  "auth/valid/profile-password.json",
  "auth/valid/register.json",
  "auth/valid/reset.json",
  "auth/valid/twofactor.json",
  "auth/valid/verify.json",
  "dashboard/defs/tableWidgetResponse/valid/recent-orders.json",
  "dashboard/valid/empty.json",
  "dashboard/valid/lazy-table.json",
  "dashboard/valid/overview.json",
  "dashboard/valid/stat-values.json",
  "dashboard/valid/lazy-stat.json",
  "dashboard/defs/statWidgetResponse/valid/money.json",
  "detail/valid/item.json",
  "page/valid/detail.json",
  "layout/valid/auth.json",
  "page/valid/auth-login.json",
  "page/valid/dashboard.json",
  "page/valid/form.json",
  "page/valid/table.json",
];
for (const path of REQUIRED_FIXTURES) {
  if (!existsSync(join(fixturesDir, path))) fail(`required fixture is missing: fixtures/${path}`);
}

for (const [schemaId, counts] of coverage) {
  if (counts.valid === 0 || counts.invalid === 0) {
    fail(
      `schema/${schemaId}.schema.json needs at least one valid and one invalid fixture (has ${counts.valid} valid, ${counts.invalid} invalid)`,
    );
  }
}

console.log(`checked ${files.length} fixture files against ${ids.size} schemas in ${rel(root, fixturesDir)}/`);
// Not `process.exit`: on a busy machine it cuts off the output that is still in the pipe.
process.exitCode = failed === 0 ? 0 : 1;
