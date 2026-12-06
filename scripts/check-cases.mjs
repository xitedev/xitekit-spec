// Structural checks for conformance cases that JSON Schema cannot express:
// file completeness, step alignment, leak scan, table/form lint and seed execution.
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fixturesDir, listFiles, loadJson, oneTimeFieldNames, passwordFieldNames, readText, rel, root } from "./lib.mjs";

// §7 and §8.3 name these cases (plus filter-invalid-422 and reorder-policy for §8.3 items 2 and 4, table-query-rules for D36, D37, D41, D42 and D48, rate-limited-submit for D26 and D47, reorder-invalid for D52); every backend must pass all of them, so losing one is a failure.
const REQUIRED_ACCESS_CASES = [
  "action-per-row-policy",
  "column-hidden",
  "dashboard-widgets",
  "fill-ignores-masked",
  "filter-invalid-422",
  "form-readonly",
  "hidden-not-saved",
  "locked-selection",
  "masked-sort-blocked",
  "page-form-errors",
  "reorder-invalid",
  "reorder-policy",
  "reveal-audit",
  "rate-limited-submit",
  "scoping",
  "table-query-rules",
];
// A leaked digit run must be longer than any mask `keep`, so the mask itself never matches.
const MIN_LEAK_DIGITS = 7;

let failed = 0;
let cases = 0;
function fail(where, message) {
  failed += 1;
  console.error(`${where}: ${message}`);
}

function load(path) {
  const loaded = loadJson(path);
  return loaded.ok ? loaded.value : undefined;
}

/** Every string (and number, as text) anywhere in `value`, skipping `meta.ignored` (an echo of client input). */
function strings(value, out = [], path = []) {
  if (typeof value === "string") {
    out.push(value);
  } else if (typeof value === "number") {
    out.push(String(value));
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => strings(item, out, [...path, i]));
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "ignored" && path[path.length - 1] === "meta") {
        continue;
      }
      out.push(key);
      strings(item, out, [...path, key]);
    }
  }
  return out;
}

/** ASCII digits of `text` after NFKC, so `+380 50 123-45-67` and full-width digits compare as digits. */
const digitsOf = (text) => text.normalize("NFKC").replace(/[^0-9]/g, "");

/** Largest mask `keep` declared anywhere in the case input. */
function maxKeep(value) {
  if (Array.isArray(value)) return Math.max(0, ...value.map(maxKeep));
  if (value && typeof value === "object") {
    const own = value.mask && typeof value.mask.keep === "number" ? value.mask.keep : 0;
    return Math.max(own, ...Object.values(value).map(maxKeep));
  }
  return 0;
}

/**
 * Finds `leak` in `haystack`. Every leak is matched as a substring. A leak with at least
 * `minDigits` digits is also matched on digits only: any run of `minDigits` consecutive digits
 * of the leak inside the digits of a visible string counts, which catches international,
 * national and otherwise formatted forms (`+380 50 123 4567`, `050 123 4567`, `(050) 123-45-67`).
 */
function findLeak(leak, haystack, minDigits) {
  const direct = haystack.find((s) => s.includes(leak));
  if (direct !== undefined) return direct;
  const digits = digitsOf(leak);
  if (digits.length < minDigits) return undefined;
  const windows = new Set();
  for (let i = 0; i + minDigits <= digits.length; i += 1) windows.add(digits.slice(i, i + minDigits));
  return haystack.find((s) => {
    const own = digitsOf(s);
    return own.length >= minDigits && [...windows].some((w) => own.includes(w));
  });
}

function lintTable(where, schema, rowsFiles) {
  const columns = new Map(schema.columns.map((c) => [c.name, c]));
  const masked = new Set(schema.columns.filter((c) => c.masked).map((c) => c.name));
  for (const key of schema.sort?.allowed ?? []) {
    const column = columns.get(key.replace(/^-/, ""));
    if (!column || column.sortable === false) {
      fail(where, `sort.allowed has ${key}, which is not a sortable column`);
    }
  }
  for (const filter of schema.filters) {
    if (masked.has(filter.name)) fail(where, `filter on masked column ${filter.name}`);
  }
  for (const field of [...(schema.search?.fields ?? []), ...(schema.search?.allowlist ?? []), ...(schema.search?.exact ?? [])]) {
    if (masked.has(field)) fail(where, `search on masked column ${field}`);
    if (!field.includes(".") && !columns.has(field)) fail(where, `search on ${field}, which is not a column`);
  }
  const rowCommands = new Set(schema.buttons.row.map((b) => b.key));
  for (const [file, data] of rowsFiles) {
    const at = `${where} + ${file}`;
    if (Boolean(data.meta.selection) !== schema.selectable) {
      fail(at, "meta.selection must be present exactly when the table is selectable");
    }
    for (const row of data.rows) {
      for (const name of Object.keys(row.cells)) {
        if (!columns.has(name)) fail(at, `row ${row.key} has a cell for unknown column ${name}`);
        if (masked.has(name) && row.cells[name].v !== null && row.cells[name].masked !== true) {
          fail(at, `row ${row.key} sends an unmasked value for masked column ${name}`);
        }
      }
      if (("buttons" in row) !== rowCommands.size > 0) {
        fail(at, `row ${row.key}: buttons must be present exactly when the table declares row commands`);
      }
      for (const key of row.buttons ?? []) {
        if (!rowCommands.has(key)) fail(at, `row ${row.key} offers undeclared command ${key}`);
      }
      if (("selectable" in row) !== schema.selectable) {
        fail(at, `row ${row.key}: selectable must be present exactly when the table is selectable`);
      }
    }
  }
}

function lintForm(where, form) {
  const fields = new Map(form.fields.map((f) => [f.name, f]));
  for (const [name, value] of Object.entries(form.values)) {
    const field = fields.get(name);
    if (!field) {
      fail(where, `values has ${name}, which is not a field`);
    } else if (field.masked && value !== null && typeof value !== "string") {
      fail(where, `masked field ${name} must carry the mask string or null`);
    }
  }
}

/** Exact decimal string → [BigInt units, scale]. */
function decimalParts(text) {
  const [int, frac = ""] = String(text).split(".");
  return [BigInt(int + frac), frac.length];
}
function sameDecimal(a, b) {
  const [ua, sa] = decimalParts(a);
  const [ub, sb] = decimalParts(b);
  const scale = Math.max(sa, sb);
  return ua * 10n ** BigInt(scale - sa) === ub * 10n ** BigInt(scale - sb);
}
function sumDecimals(values) {
  const scale = Math.max(0, ...values.map((v) => decimalParts(v)[1]));
  let total = 0n;
  for (const v of values) {
    const [units, s] = decimalParts(v);
    total += units * 10n ** BigInt(scale - s);
  }
  const negative = total < 0n;
  const digits = (negative ? -total : total).toString().padStart(scale + 1, "0");
  const text = scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  return negative ? `-${text}` : text;
}

/** Rows of the resource table inside the actor scope that match every condition. */
function scopedRows(db, input, actor, conditions = []) {
  const clauses = [];
  const params = [];
  const scope = input.scope;
  if (scope && !(scope.bypass && actor.abilities?.includes(scope.bypass))) {
    for (const { column, actor: attribute } of scope.where) {
      clauses.push(`"${column}" = ?`);
      params.push(attribute === "id" ? actor.id : actor.attributes?.[attribute] ?? null);
    }
  }
  for (const { column, in: values } of conditions) {
    clauses.push(`"${column}" IN (${values.map(() => "?").join(", ")})`);
    params.push(...values);
  }
  const sql = `SELECT * FROM "${input.resource.table}"${clauses.length ? ` WHERE ${clauses.join(" AND ")}` : ""}`;
  return db.prepare(sql).all(...params);
}

/**
 * Dashboard cases: the widgets an actor receives are exactly the DSL widgets whose `see`
 * ability the actor holds, in order; stats count only rows inside the actor scope; a widget
 * table never reuses the full-page table id (D17); lazy widget steps answer 400 when the runner
 * sends no `X-Xitekit: 1` (D24), 403 without `see`, and otherwise 200 with a table that passes the table lint.
 */
function lintDashboard(where, dir, input, request, actorName, actor, schema, protocol) {
  const dashboard = input.dashboard;
  if (!dashboard) {
    fail(where, "a dashboard case needs dashboard in input.json");
    return;
  }
  if (schema?.kind !== "dashboard") {
    fail(where, `expected.${actorName}.schema.json must be a dashboard`);
    return;
  }
  const visible = (widget) => !widget.see || (actor.abilities ?? []).includes(widget.see);
  const declared = new Map(dashboard.widgets.map((w) => [w.id, w]));
  const received = new Map(schema.widgets.map((w) => [w.id, w]));
  for (const widget of dashboard.widgets) {
    if (!visible(widget) && received.has(widget.id)) {
      fail(where, `widget ${widget.id} needs ${widget.see}, which ${actorName} lacks, but is present`);
    } else if (visible(widget) && !received.has(widget.id)) {
      fail(where, `widget ${widget.id} is visible to ${actorName} but missing`);
    }
  }
  for (const id of received.keys()) {
    if (!declared.has(id)) fail(where, `widget ${id} is not declared in input.json`);
  }
  const order = schema.widgets.map((w) => w.id).filter((id) => declared.has(id));
  const expectedOrder = dashboard.widgets.filter((w) => received.has(w.id)).map((w) => w.id);
  if (JSON.stringify(order) !== JSON.stringify(expectedOrder)) fail(where, `widgets must keep the declared order ${JSON.stringify(expectedOrder)}`);

  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readText(join(dir, "seed.sql")));
    for (const widget of dashboard.widgets.filter((w) => w.type === "stat" && received.has(w.id))) {
      const value = received.get(widget.id).value;
      const rows = scopedRows(db, input, actor, widget.value.where);
      if (widget.value.fn === "count") {
        if (value !== rows.length) fail(where, `stat ${widget.id} must count ${rows.length} rows inside the scope of ${actorName}, has ${JSON.stringify(value)}`);
      } else if (widget.value.fn === "sum") {
        const total = sumDecimals(rows.map((row) => String(row[widget.value.column])));
        if (value?.currency !== widget.value.currency || typeof value?.amount !== "string" || !sameDecimal(value.amount, total)) {
          fail(where, `stat ${widget.id} must be ${total} ${widget.value.currency} inside the scope of ${actorName}, has ${JSON.stringify(value)}`);
        }
      }
    }
  } catch (error) {
    fail(where, `cannot evaluate stats: ${error.message}`);
  } finally {
    db.close();
  }

  const statuses = new Map(protocol.steps.map((s) => [s.id, s]));
  for (const widget of dashboard.widgets.filter((w) => w.type === "table")) {
    if (input.table && widget.tableId === input.table.id) {
      fail(where, `widget ${widget.id}: tableId ${widget.tableId} is the full-page table id; widget tables need their own id (D17)`);
    }
    for (const step of request.steps) {
      if (step.url.split("?")[0] !== widget.url) continue;
      const answer = statuses.get(step.id);
      if (!answer) continue;
      const status = !sendsXitekit(step) ? 400 : visible(widget) ? 200 : 403;
      if (answer.status !== status) fail(where, `step ${step.id} on widget ${widget.id} must be ${status} for ${actorName}, is ${answer.status}`);
      if (answer.status !== 200) continue;
      const body = answer.body;
      if (!body?.table || !body?.data) {
        fail(where, `step ${step.id} must carry {table, data} inline`);
        continue;
      }
      if (body.table.id !== widget.tableId) fail(where, `step ${step.id}: table.id must be ${widget.tableId}`);
      if (body.table.endpoint !== widget.endpoint) fail(where, `step ${step.id}: table.endpoint must be ${widget.endpoint}`);
      lintTable(`${where} step ${step.id}`, body.table, [[step.id, body.data]]);
    }
  }
}

/** Header value of a request step, by case-insensitive name. */
const headerOf = (step, name) => {
  const entry = Object.entries(step.headers ?? {}).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return entry?.[1];
};
const pathOf = (url) => url.split(/[?#]/)[0];

/**
 * D20, D22, page-mode forms. How a submit (`POST {endpoint}`, `PUT {endpoint}/{key}`) is
 * answered depends on how it was sent:
 * - an Inertia visit (`X-Inertia: true`) is never answered 302 or 422. A failed submit is 303
 *   See Other to the form page (`form.url`), and the next step is the Inertia visit of exactly
 *   that `Location`, whose `props.errors` is not empty. A 303 elsewhere is a successful save
 *   and gets no errors check; a 303 to the endpoint itself is never right.
 * - a JSON client (no `X-Inertia`) gets 422 with a `validation-error.schema.json` body for a
 *   failed submit, never a 302 or 303 redirect.
 * - D26: a rate-limited submit answers like a failed one. An Inertia submit is never answered
 *   429 (it gets the 303 above, with the message in the next visit); a JSON client may get 429.
 */
function lintPageForm(where, form, request, actorName, protocol) {
  if (form?.mode !== "page") return;
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const onEndpoint = (path) => path === form.endpoint || path.startsWith(`${form.endpoint}/`);
  request.steps.forEach((step, i) => {
    const path = pathOf(step.url);
    const submit = (step.method === "POST" && path === form.endpoint) || (step.method === "PUT" && path.startsWith(`${form.endpoint}/`));
    if (!submit) return;
    const answer = answers.get(step.id);
    if (!answer) return;
    if (headerOf(step, "X-Inertia") !== "true") {
      if (answer.status === 302 || answer.status === 303) {
        fail(where, `step ${step.id}: a JSON client (no X-Inertia) of a page form is answered 422 with validation-error.schema.json, never a ${answer.status} redirect, for ${actorName} (D20, D22)`);
      } else if (answer.status === 422 && answer.schema !== "validation-error.schema.json") {
        fail(where, `step ${step.id}: the 422 to a JSON client carries a validation-error.schema.json body (D20)`);
      }
      return;
    }
    if (answer.status === 422) {
      fail(where, `step ${step.id}: page form answered 422 for ${actorName}; D20: an Inertia submit that fails is 303 to ${form.url} with the errors in the next visit`);
      return;
    }
    if (answer.status === 429) {
      fail(where, `step ${step.id}: page form answered 429 to an Inertia submit for ${actorName}; D26: a rate-limited Inertia submit is 303 to ${form.url} with the message in the next visit`);
      return;
    }
    if (answer.status === 302) {
      fail(where, `step ${step.id}: page form answered 302 for ${actorName}; D20: an Inertia submit is answered 303 See Other, never 302`);
      return;
    }
    if (answer.status !== 303) return;
    if (onEndpoint(pathOf(answer.location))) {
      fail(where, `step ${step.id}: 303 must redirect to the form page ${form.url}, never to the endpoint ${answer.location} (D20)`);
      return;
    }
    // A 303 anywhere but the form page is a successful save (redirectAfterSave and the like).
    if (answer.location !== form.url) return;
    const next = request.steps[i + 1];
    const visit = next && answers.get(next.id);
    if (!next || next.method !== "GET" || next.url !== answer.location || headerOf(next, "X-Inertia") !== "true") {
      fail(where, `step ${step.id}: the next step must be the Inertia visit GET ${answer.location} that shows the errors (D20)`);
    } else if (visit?.status !== 200 || Object.keys(visit.body?.props?.errors ?? {}).length === 0) {
      fail(where, `step ${next.id}: the visit after a failed submit must carry the errors in props.errors for ${actorName} (D20)`);
    }
  });
}

/**
 * D24: every plain-JSON call under `/_xk/` carries `X-Xitekit: 1`. Runners add it to a step
 * under `/_xk/` that has no `headers`; a step that sets `headers` sends exactly those. So a
 * step under `/_xk/` that sets headers without `X-Xitekit: 1` (names compared
 * case-insensitively) and without `X-Inertia` tests the rejection and must expect 400.
 */
function lintXitekitHeader(where, request, actorName, protocol) {
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  for (const step of request.steps) {
    if (!pathOf(step.url).startsWith("/_xk/") || step.headers === undefined) continue;
    if (headerOf(step, "X-Inertia") !== undefined || headerOf(step, "X-Xitekit") === "1") continue;
    const answer = answers.get(step.id);
    if (answer && answer.status !== 400) {
      fail(where, `step ${step.id}: a JSON call under /_xk/ without X-Xitekit: 1 must be answered 400 for ${actorName}, is ${answer.status} (D24)`);
    }
  }
}
/**
 * D52 (1): a reorder call that carries `X-Xitekit: 1` and is refused with 400 has a body that
 * breaks `reorderRequest`, and that 400 carries `{message}` (`common.schema.json#/$defs/errorBody`).
 * Its text is not part of the contract, so the step ignores `/message`. A 400 without the header
 * (D24) may be empty and is not linted here.
 */
function lintReorderBadBody(where, request, actorName, protocol) {
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  for (const step of request.steps) {
    const path = pathOf(step.url);
    if (step.method !== "POST" || !path.startsWith("/_xk/") || !path.endsWith("/reorder")) continue;
    if (step.headers !== undefined && headerOf(step, "X-Xitekit") !== "1") continue;
    const answer = answers.get(step.id);
    if (!answer || answer.status !== 400) continue;
    const body = answer.body;
    const isErrorBody = body !== null && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 1 && typeof body.message === "string";
    if (answer.bodyFile !== undefined || !isErrorBody || !(answer.ignore ?? []).includes("/message")) {
      fail(where, `step ${step.id}: a reorder body refused with 400 carries {message} (${ERROR_BODY}) with "/message" in ignore, for ${actorName} (D52)`);
    }
  }
}
/**
 * D26: a 429 always carries exactly `{message}` (`common.schema.json#/$defs/errorBody`). A step
 * without a body expects that shape; a step with a body names no other schema and no body file.
 */
const ERROR_BODY = "common.schema.json#/$defs/errorBody";
function lintRateLimited(where, actorName, protocol) {
  for (const step of protocol.steps) {
    if (step.status !== 429) continue;
    if (step.bodyFile !== undefined || (step.schema !== undefined && step.schema !== ERROR_BODY)) {
      fail(where, `step ${step.id}: a 429 carries exactly {message} (${ERROR_BODY}) for ${actorName}, not ${step.schema ?? step.bodyFile} (D26)`);
      continue;
    }
    const body = step.body;
    const isErrorBody = body !== null && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 1 && typeof body.message === "string";
    if (body !== undefined && !isErrorBody) {
      fail(where, `step ${step.id}: a 429 body is exactly {message} (${ERROR_BODY}) for ${actorName} (D26)`);
    }
  }
}

/** Query parameters of a step URL as [decoded key, decoded value] pairs, in order. */
function queryPairs(url) {
  const query = url.split("#")[0].split("?")[1] ?? "";
  const decode = (text) => {
    try {
      return decodeURIComponent(text.replace(/\+/g, " "));
    } catch {
      return text;
    }
  };
  return query.split("&").filter((part) => part !== "").map((part) => {
    const at = part.indexOf("=");
    return at < 0 ? [decode(part), ""] : [decode(part.slice(0, at)), decode(part.slice(at + 1))];
  });
}
const isBlank = (value) => /^[\p{White_Space}]*$/u.test(value);

/**
 * D36, D37: a filter `default` declared in input.json is sent in the table schema (to an actor
 * the filter is visible to) and applied when a table step's URL carries no `filter[name]`
 * parameter of any shape; `meta.filters` then reports exactly the default. A parameter whose
 * every value is blank clears it: the filter is absent from `meta.filters`.
 */
function lintFilterDefaults(where, input, request, actorName, actor, schema, protocol, files) {
  const table = input?.table;
  const defaults = (table?.filters ?? []).filter((f) => f.default !== undefined && (!f.see || (actor.abilities ?? []).includes(f.see)));
  if (defaults.length === 0 || schema?.kind !== "table") return;
  for (const filter of defaults) {
    const sent = schema.filters.find((f) => f.name === filter.name);
    if (!sent || JSON.stringify(sent.default) !== JSON.stringify(filter.default)) {
      fail(where, `filter ${filter.name}: the table schema must send default ${JSON.stringify(filter.default)} to ${actorName} (D36)`);
    }
  }
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  for (const step of request.steps) {
    const answer = answers.get(step.id);
    if (step.method !== "GET" || answer?.status !== 200) continue;
    // Rows in a body file (a table data step), or inside an inline Xitekit page (an Inertia visit, D48).
    const meta = answer.bodyFile?.endsWith(".rows.json") ? files.get(answer.bodyFile)?.meta : answer.body?.props?.data?.meta;
    if (!meta) continue;
    const pairs = queryPairs(step.url);
    for (const filter of defaults) {
      const own = pairs.filter(([key]) => key === `filter[${filter.name}]` || key.startsWith(`filter[${filter.name}][`));
      const applied = meta.filters?.[filter.name];
      if (own.length === 0) {
        if (JSON.stringify(applied) !== JSON.stringify(filter.default)) {
          fail(where, `step ${step.id}: no filter[${filter.name}] parameter, so meta.filters.${filter.name} must be the default ${JSON.stringify(filter.default)} for ${actorName}, is ${JSON.stringify(applied)} (D36)`);
        }
      } else if (own.every(([, value]) => isBlank(value)) && applied !== undefined) {
        fail(where, `step ${step.id}: a blank filter[${filter.name}] clears the filter, so meta.filters.${filter.name} must be absent for ${actorName}, is ${JSON.stringify(applied)} (D37)`);
      }
    }
  }
}

/**
 * D39, D40: answers to row and global action calls, `POST {endpoint}/buttons/{key}`.
 * - An Inertia visit (`X-Inertia: true`) of a page table is answered 303 (success, or a refusal
 *   the user must read, with the message in the next visit; never to the endpoint), or keeps
 *   403/404 as plain JSON; never 200, 204, 302, 409, 422 or 429.
 * - A JSON client is never redirected: success is 200 with `buttonResponse` (or 204 without a
 *   body), a 422 carries `validation-error.schema.json`.
 * - Actions of a dashboard widget table (`buttons/` and `actions/` under the widget endpoint) are
 *   always JSON calls and never answered 303; their `buttons/` answers are then checked like a JSON
 *   client's.
 */
const BUTTON_RESPONSE = "command.schema.json#/$defs/buttonResponse";
function lintCommandCalls(where, input, request, actorName, protocol) {
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const table = input?.table;
  const widgetEndpoints = (input?.dashboard?.widgets ?? []).filter((w) => w.type === "table").map((w) => w.endpoint);
  for (const step of request.steps) {
    const answer = answers.get(step.id);
    if (!answer || step.method !== "POST") continue;
    const path = pathOf(step.url);
    const inertia = headerOf(step, "X-Inertia") === "true";
    const widget = widgetEndpoints.find((endpoint) => path.startsWith(`${endpoint}/buttons/`) || path.startsWith(`${endpoint}/actions/`));
    if (widget !== undefined) {
      if (inertia || answer.status === 303) {
        fail(where, `step ${step.id}: an action of a dashboard widget table is a plain JSON call and never answered 303, for ${actorName} (D40)`);
        continue;
      }
      // A row or global action of a widget table is then checked like any JSON client below.
      if (!path.startsWith(`${widget}/buttons/`)) continue;
    } else if (!table || !path.startsWith(`${table.endpoint}/buttons/`)) {
      continue;
    } else if (inertia) {
      if (![303, 403, 404].includes(answer.status)) {
        fail(where, `step ${step.id}: an action sent as an Inertia visit is answered 303 (success or a refusal with the message in the next visit), 403 or 404, never ${answer.status}, for ${actorName} (D40)`);
      } else if (answer.status === 303 && (pathOf(answer.location) === table.endpoint || pathOf(answer.location).startsWith(`${table.endpoint}/`))) {
        fail(where, `step ${step.id}: an action's 303 goes to the table page or the handler's redirect, never to the endpoint ${answer.location} (D40)`);
      }
      continue;
    }
    if (answer.status === 302 || answer.status === 303) {
      fail(where, `step ${step.id}: a JSON client of an action is never redirected (${answer.status}); success is 200 with ${BUTTON_RESPONSE}, for ${actorName} (D40)`);
    } else if (answer.status === 200 && answer.schema !== BUTTON_RESPONSE) {
      fail(where, `step ${step.id}: a 200 to an action carries ${BUTTON_RESPONSE}, for ${actorName} (D40)`);
    } else if (answer.status === 422 && answer.schema !== "validation-error.schema.json") {
      fail(where, `step ${step.id}: a 422 to an action carries a validation-error.schema.json body, for ${actorName} (D40)`);
    }
  }
}

/**
 * D48: an Inertia visit of a table page (full or partial) is never answered 422 for an invalid
 * filter or query parameter; the page is rendered (200) with the errors in `props.errors`.
 */
function lintTableVisits(where, input, request, actorName, protocol) {
  const url = input?.table?.url;
  if (!url) return;
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  for (const step of request.steps) {
    const answer = answers.get(step.id);
    if (!answer || step.method !== "GET" || pathOf(step.url) !== url || headerOf(step, "X-Inertia") !== "true") continue;
    if (answer.status === 422) {
      fail(where, `step ${step.id}: an Inertia visit of the table page is never answered 422; the page is rendered with the errors in props.errors, for ${actorName} (D48)`);
    } else if (answer.status === 200 && answer.schema !== "page.schema.json") {
      fail(where, `step ${step.id}: an Inertia visit of the table page answers a Xitekit page (page.schema.json), for ${actorName} (D48)`);
    }
  }
}

/**
 * D37: a filter parameter whose every value is blank is no value, so a 422 of a table step never
 * names it: an error key `filter.<name>` (or `.from`, `.to`) needs a `filter[name]` parameter that
 * is not blank. The blank test runs on the value as sent, before any trim, so a tab-only value is
 * blank too (D37, D41).
 */
function lintBlankFilters(where, input, request, actorName, protocol) {
  const url = input?.table?.url;
  if (!url) return;
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  for (const step of request.steps) {
    const answer = answers.get(step.id);
    if (!answer || step.method !== "GET" || pathOf(step.url) !== url || answer.status !== 422) continue;
    const pairs = queryPairs(step.url);
    for (const key of Object.keys(answer.body?.errors ?? {})) {
      const name = /^filter\.([^.]+)/.exec(key)?.[1];
      if (name === undefined) continue;
      const own = pairs.filter(([k]) => k === `filter[${name}]` || k.startsWith(`filter[${name}][`));
      if (own.length > 0 && own.every(([, value]) => isBlank(value))) {
        fail(where, `step ${step.id}: filter[${name}] is blank, which is no value and never a 422 (${key}), for ${actorName} (D37)`);
      }
    }
  }
}

/** Expected response header of a protocol step, by case-insensitive name: a string, `null` (must be absent) or undefined (not compared). */
const expectedHeader = (step, name) => {
  const entry = Object.entries(step.headers ?? {}).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return entry?.[1];
};

/**
 * D26, D47: `Retry-After` in expected response headers is whole seconds, at least 1, and only on
 * a 429; a 303 never carries one (it may pin its absence with `null`), and a 429 never pins it absent.
 */
function lintRetryAfter(where, actorName, protocol) {
  for (const step of protocol.steps) {
    const value = expectedHeader(step, "Retry-After");
    if (value === null && step.status === 429) {
      fail(where, `step ${step.id}: a 429 always carries Retry-After, so it cannot pin it absent (null), for ${actorName} (D26)`);
      continue;
    }
    if (typeof value !== "string") continue;
    if (step.status !== 429) {
      fail(where, `step ${step.id}: only a 429 carries Retry-After, not a ${step.status}, for ${actorName} (D26)`);
    } else if (!/^[1-9][0-9]*$/.test(value)) {
      fail(where, `step ${step.id}: Retry-After is whole seconds, at least 1, not ${JSON.stringify(value)}, for ${actorName} (D26)`);
    }
  }
}

/**
 * D26, D47: a declared `throttle` ({maxAttempts, decaySeconds, key?}) on the form or a command.
 * Calls to its endpoint are counted per actor in step order, every answer included; the calls
 * after `maxAttempts` are refused: an Inertia visit gets 303 that pins `Retry-After: null`, and a
 * form's next step is the visit whose `props.errors` has `key` (default `email`; on a command
 * always the command key, D40); a JSON client gets 429 with `Retry-After` equal to `decaySeconds`
 * (the clock is frozen). Earlier calls are never answered 429.
 */
function lintThrottle(where, input, request, actorName, protocol) {
  const limits = [];
  const form = input?.form;
  if (form?.throttle) {
    limits.push({
      what: `form ${form.id}`,
      throttle: form.throttle,
      page: form.mode === "page" ? form.url : undefined,
      key: form.throttle.key ?? "email",
      matches: (step) => (step.method === "POST" && pathOf(step.url) === form.endpoint) || (step.method === "PUT" && pathOf(step.url).startsWith(`${form.endpoint}/`)),
    });
  }
  const table = input?.table;
  for (const command of table?.commands ?? []) {
    if (!command.throttle) continue;
    if (command.throttle.key !== undefined && command.throttle.key !== command.key) {
      fail(where, `command ${command.key}: the throttle message of a command is under its command key, not ${JSON.stringify(command.throttle.key)} (D40, D47)`);
    }
    const suffix = command.scope === "bulk" ? "actions" : "buttons";
    const target = `${table.endpoint}/${suffix}/${encodeURIComponent(command.key)}`;
    limits.push({ what: `command ${command.key}`, throttle: command.throttle, key: command.key, matches: (step) => step.method === "POST" && pathOf(step.url) === target });
  }
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  for (const { what, throttle, page, key, matches } of limits) {
    let calls = 0;
    request.steps.forEach((step, i) => {
      if (!matches(step)) return;
      calls += 1;
      const answer = answers.get(step.id);
      if (!answer) return;
      const inertia = headerOf(step, "X-Inertia") === "true";
      if (calls <= throttle.maxAttempts) {
        if (answer.status === 429) fail(where, `step ${step.id}: call ${calls} of ${what} is within maxAttempts ${throttle.maxAttempts}, so it is not rate-limited, for ${actorName} (D47)`);
        return;
      }
      if (!inertia) {
        if (answer.status !== 429 || expectedHeader(answer, "Retry-After") !== String(throttle.decaySeconds)) {
          fail(where, `step ${step.id}: call ${calls} of ${what} is over maxAttempts ${throttle.maxAttempts}: a JSON client gets 429 with Retry-After ${throttle.decaySeconds}, for ${actorName} (D26, D47)`);
        }
        return;
      }
      if (answer.status !== 303 || expectedHeader(answer, "Retry-After") !== null) {
        fail(where, `step ${step.id}: call ${calls} of ${what} is over maxAttempts ${throttle.maxAttempts}: an Inertia visit gets 303 and the step pins "Retry-After": null, for ${actorName} (D26, D47)`);
        return;
      }
      if (page === undefined || answer.location !== page) return;
      const next = request.steps[i + 1];
      const visit = next && answers.get(next.id);
      if (!visit?.body?.props?.errors || !(key in visit.body.props.errors)) {
        fail(where, `step ${next?.id ?? step.id}: the visit after a rate-limited submit of ${what} carries the message under ${key} in props.errors, for ${actorName} (D26, D27)`);
      }
    });
  }
}

/** Whether the runner sends `X-Xitekit: 1` on a step (D24): explicitly, or by default on a step without headers. */
const sendsXitekit = (step) => step.headers === undefined || headerOf(step, "X-Xitekit") === "1";

/** Non-empty password values a form case submits, as [step id, field name, value]. */
function submittedPasswords(form, request) {
  const names = new Set([...passwordFieldNames(form?.fields), ...oneTimeFieldNames(form)]);
  const out = [];
  for (const step of request.steps) {
    for (const [name, value] of Object.entries(step.body?.values ?? {})) {
      if (names.has(name) && typeof value === "string" && value !== "") out.push([step.id, name, value]);
    }
  }
  return out;
}

function checkSeed(where, path) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readText(path));
  } catch (error) {
    fail(where, `seed.sql does not run on SQLite: ${error.message}`);
  } finally {
    db.close();
  }
}

for (const seed of listFiles(fixturesDir, (name) => name === "seed.sql")) {
  checkSeed(rel(root, seed), seed);
}

const accessDir = join(fixturesDir, "access");
const accessDirs = existsSync(accessDir)
  ? readdirSync(accessDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)
  : [];
for (const name of accessDirs) {
  if (!existsSync(join(accessDir, name, "case.json"))) fail(`fixtures/access/${name}`, "directory has no case.json");
}
for (const name of REQUIRED_ACCESS_CASES) {
  const manifest = load(join(accessDir, name, "case.json"));
  if (!manifest) {
    fail(`fixtures/access/${name}`, "required access case is missing (§7, §8.3)");
  } else if (manifest.kind !== "scenario" || manifest.id !== `access/${name}`) {
    fail(`fixtures/access/${name}`, `required access case must be a scenario with id access/${name}`);
  }
}

for (const file of listFiles(fixturesDir, (name) => name === "case.json")) {
  const manifest = load(file);
  if (manifest?.kind !== "scenario") {
    continue;
  }
  cases += 1;
  const dir = dirname(file);
  const where = rel(root, dir);
  for (const name of ["input.json", "seed.sql", "actor.json", "request.json"]) {
    if (!existsSync(join(dir, name))) fail(where, `missing ${name}`);
  }
  const actors = load(join(dir, "actor.json")) ?? {};
  const minDigits = Math.max(MIN_LEAK_DIGITS, maxKeep(load(join(dir, "input.json")) ?? {}) + 1);
  const request = load(join(dir, "request.json")) ?? { steps: [] };
  const requestIds = request.steps.map((s) => s.id);
  if (new Set(requestIds).size !== requestIds.length) fail(where, "request step ids must be unique");

  const present = readdirSync(dir).filter((name) => name.startsWith("expected."));
  const referenced = new Set();
  const perActor = new Map();
  for (const actor of manifest.actors) {
    if (!actors[actor]) fail(where, `actor ${actor} is not defined in actor.json`);
    const protocolFile = `expected.${actor}.protocol.json`;
    const protocol = load(join(dir, protocolFile));
    if (!protocol) {
      fail(where, `missing ${protocolFile}`);
      continue;
    }
    referenced.add(protocolFile);
    const ids = protocol.steps.map((s) => s.id);
    if (JSON.stringify(ids) !== JSON.stringify(requestIds)) {
      fail(`${where}/${protocolFile}`, `steps ${JSON.stringify(ids)} must match request.json ${JSON.stringify(requestIds)}`);
    }
    const files = new Map();
    for (const step of protocol.steps) {
      if (step.bodyFile) {
        if (!step.bodyFile.startsWith(`expected.${actor}.`)) {
          fail(`${where}/${protocolFile}`, `step ${step.id} uses another actor's file ${step.bodyFile}`);
        }
        referenced.add(step.bodyFile);
        if (!existsSync(join(dir, step.bodyFile))) fail(where, `step ${step.id} references missing ${step.bodyFile}`);
      }
    }
    for (const name of present.filter((n) => n.startsWith(`expected.${actor}.`))) {
      files.set(name, load(join(dir, name)));
      if (name.endsWith(".schema.json")) referenced.add(name);
    }
    for (const [name] of files) {
      const body = protocol.steps.find((s) => s.bodyFile === name);
      if (!body && !name.endsWith(".schema.json") && name !== protocolFile) {
        fail(where, `${name} is not referenced by any step`);
      }
    }
    perActor.set(actor, { protocol, files });
  }
  for (const name of present) {
    if (!referenced.has(name)) fail(where, `${name} belongs to no listed actor or step`);
  }

  for (const [actor, { protocol, files }] of perActor) {
    const schemaFile = `expected.${actor}.schema.json`;
    const schema = files.get(schemaFile);
    const rowsFiles = [...files].filter(([name]) => name.endsWith(".rows.json"));
    if (schema?.kind === "table") {
      lintTable(`${where}/${schemaFile}`, schema, rowsFiles);
    } else if (rowsFiles.length > 0) {
      fail(where, `${actor} has rows files but no table schema`);
    }
    if (schema?.kind === "form") {
      lintForm(`${where}/${schemaFile}`, schema);
    }
    if (manifest.subject === "table" && schema && schema.kind !== "table") {
      fail(where, `${schemaFile} must be a table schema`);
    }
    if (manifest.subject === "form") {
      lintPageForm(`${where}/expected.${actor}.protocol.json`, (load(join(dir, "input.json")) ?? {}).form, request, actor, protocol);
    }
    lintXitekitHeader(`${where}/expected.${actor}.protocol.json`, request, actor, protocol);
    lintRateLimited(`${where}/expected.${actor}.protocol.json`, actor, protocol);
    lintReorderBadBody(`${where}/expected.${actor}.protocol.json`, request, actor, protocol);
    lintCommandCalls(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, protocol);
    lintTableVisits(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, protocol);
    lintBlankFilters(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, protocol);
    lintRetryAfter(`${where}/expected.${actor}.protocol.json`, actor, protocol);
    lintThrottle(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, protocol);
    lintFilterDefaults(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, schema, protocol, files);
    if (manifest.subject === "dashboard") {
      lintDashboard(`${where}/${schemaFile}`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, schema, protocol);
    }

    // effects describe server state, so only response bodies and body files are client-visible.
    const visible = [...files].filter(([name]) => !name.endsWith(".protocol.json")).map(([, value]) => value);
    // A Location header is client-visible too (a 302/303 to `?token=…` would leak).
    const haystack = [...visible, ...protocol.steps.map((s) => s.body ?? null), ...protocol.steps.map((s) => s.location ?? null)].flatMap((v) => strings(v));
    // D20: a submitted password never comes back, in values, errors or anywhere else.
    for (const [stepId, name, value] of submittedPasswords((load(join(dir, "input.json")) ?? {}).form, request)) {
      const hit = haystack.find((s) => s.includes(value));
      if (hit !== undefined) fail(where, `password value of ${name} submitted in step ${stepId} is echoed back to ${actor} in ${JSON.stringify(hit)} (D20)`);
    }
    for (const leak of manifest.leaks ?? []) {
      if (!leak.actors.includes(actor)) continue;
      for (const value of leak.values) {
        const hit = findLeak(value, haystack, minDigits);
        if (hit !== undefined) fail(where, `leak for ${actor}: ${JSON.stringify(value)} occurs in ${JSON.stringify(hit)} (${leak.reason})`);
      }
    }
  }
  for (const leak of manifest.leaks ?? []) {
    for (const actor of leak.actors) {
      if (!manifest.actors.includes(actor)) fail(where, `leak lists unknown actor ${actor}`);
    }
  }
  if (basename(dirname(dir)) !== "access" && manifest.id.startsWith("access/")) {
    fail(where, "access cases live in fixtures/access/");
  }
}

if (cases === 0) {
  fail("fixtures", "no scenario cases found");
}
if (failed > 0) {
  console.error(`check-cases: ${failed} failure(s)`);
  process.exit(1);
}
console.log(`check-cases: ${cases} scenario case(s) consistent`);
