// Structural checks for conformance cases that JSON Schema cannot express:
// file completeness, step alignment, leak scan, table/form lint and seed execution.
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { fixturesDir, headText, listFiles, loadJson, oneTimeFieldNames, passwordFieldNames, readText, rel, root, totp, twoFactorResponseProblems, maskShapeOk, applyMask, csvGuard, exportDisposition, viewStateProblems, changeLogRead } from "./lib.mjs";

// §7 and §8.3 name these cases (plus filter-invalid-422 and reorder-policy for §8.3 items 2 and 4, table-query-rules for D36, D37, D41, D42 and D48, rate-limited-submit for D26 and D47, reorder-invalid for D52); every backend must pass all of them, so losing one is a failure.
const REQUIRED_ACCESS_CASES = [
  "change-log",
  "table-export",
  "table-views",
  "account-enumeration",
  "action-per-row-policy",
  "child-depth",
  "child-handle",
  "column-hidden",
  "column-hidden-stack-child",
  "created-secret",
  "dashboard-widgets",
  "detail-activity",
  "detail-blocks",
  "detail-sections",
  "detail-widget-reorder",
  "fill-ignores-masked",
  "filter-invalid-422",
  "generate-scope",
  "form-nested-scope",
  "form-readonly",
  "hidden-not-saved",
  "idle-session",
  "include-scope",
  "locked-selection",
  "masked-sort-blocked",
  "media-access",
  "media-cells",
  "notifications-scope",
  "options-scope",
  "owner-form-calls",
  "page-form-errors",
  "password-change",
  "palette-scope",
  "phone-enumeration",
  "relation-counts",
  "reorder-invalid",
  "reorder-policy",
  "resolve-scope",
  "reveal-audit",
  "rate-limited-submit",
  "scoping",
  "search-engine-scope",
  "security-headers",
  "sign-up-link",
  "signed-media",
  "signed-media-blocks",
  "signed-media-cells",
  "signed-media-redirect",
  "table-query-rules",
  "validate-scope",
  "widget-reorder",
  "two-factor-attempt-cap",
  "two-factor-challenge",
  "two-factor-enrollment-guard",
  "two-factor-expiry",
  "two-factor-no-bypass",
  "two-factor-settings-actions",
  "two-factor-remember-device",
  "two-factor-setup",
  "two-factor-shared-lock",
  "two-factor-throttle",
  "upload-token",
];
// A leaked digit run must be longer than any mask `keep`, so the mask itself never matches.
const MIN_LEAK_DIGITS = 7;

let failed = 0;
let cases = 0;
// D151: the actors of the case being checked, so a step `as` another actor is modelled with that actor.
let caseActors = {};
// D153: the running actor's access from a step `becomes` on, by step id (empty before the first one).
let runAccess = new Map();
const stepActor = (step, actor) => (step.as ? caseActors[step.as] ?? {} : runAccess.get(step.id) ?? actor);
const accessChanged = (step) => !step.as && runAccess.has(step.id);
const accessByStep = (request, actor) => {
  const out = new Map();
  let current;
  for (const step of request.steps) {
    if (step.becomes && !step.as) {
      const target = caseActors[step.becomes] ?? {};
      current = { ...actor, roles: target.roles ?? [], abilities: target.abilities ?? [], attributes: target.attributes ?? {} };
    }
    if (current && !step.as) out.set(step.id, current);
  }
  return out;
};
// A value issued to another actor (`as`) carries that actor's name instead of a login-session number.
const sessionOf = (step, session) => (step.as ? `as:${step.as}` : session);
const otherActor = (issuedSession) => typeof issuedSession === "string";
// D151: another actor's value refused to the running actor, then used by its owner after the last refusal.
const peerOwnTracker = () => {
  const refused = new Set();
  const after = new Set();
  return {
    refuse: (name) => {
      refused.add(name);
      after.delete(name);
    },
    own: (name) => {
      if (refused.has(name)) after.add(name);
    },
    ok: () => after.size > 0,
  };
};
// D151: why a value issued in `issuedSession` does not bind to this step: undefined when it does, "peer" across actors, "session" across login sessions.
const bindingCause = (issuedSession, step, session) => {
  const current = sessionOf(step, session);
  if (issuedSession === current) return undefined;
  return otherActor(issuedSession) || otherActor(current) ? "peer" : "session";
};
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
  // Every column and every descendant of a stack: a stack's cells, sort, filter and search
  // keys are its children's (D90).
  const all = [];
  const walk = (list) => {
    for (const column of list ?? []) {
      all.push(column);
      walk(column.columns);
    }
  };
  walk(schema.columns);
  const columns = new Map(all.map((c) => [c.name, c]));
  const masked = new Set(all.filter((c) => c.masked).map((c) => c.name));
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
        const mask = columns.get(name)?.mask;
        if (masked.has(name) && !maskShapeOk(mask, row.cells[name].v)) fail(at, `row ${row.key}: masked cell ${name} does not have the shape of its ${mask?.kind} mask (D113)`);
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

/**
 * D96 (XIT-251 e): a row command with `rowConfirm` carries `confirms[key]` on every row that offers it,
 * built from the template and the row's own cells; never on rows that do not offer it. A placeholder
 * names a non-sensitive declared column only, so neither a masked nor a reveal-only value reaches the text.
 */
function lintRowConfirms(where, input, rowsFiles) {
  const columns = new Map((input.table?.columns ?? []).map((c) => [c.name, c]));
  const templates = new Map((input.table?.commands ?? []).filter((c) => c.rowConfirm).map((c) => [c.key, c]));
  for (const [key, command] of templates) {
    if (command.scope !== "row") fail(where, `command ${key}: rowConfirm belongs to row commands only (D96 item 2)`);
    for (const [, name] of command.rowConfirm.message.matchAll(/\{([^{}]*)\}/g)) {
      if (!columns.has(name) || columns.get(name).sensitive || columns.get(name).see) fail(where, `command ${key}: rowConfirm placeholder {${name}} must name a declared column that is not sensitive and has no see (D96 item 4)`);
    }
  }
  for (const [file, data] of rowsFiles) {
    for (const row of data.rows ?? []) {
      const confirms = row.confirms ?? {};
      for (const key of Object.keys(confirms)) {
        if (!templates.has(key) || !(row.buttons ?? []).includes(key)) fail(`${where} + ${file}`, `row ${row.key}: confirms.${key} names no confirmed command this row offers (D96 item 2)`);
      }
      for (const key of row.buttons ?? []) {
        const command = templates.get(key);
        if (!command) continue;
        const missing = [...command.rowConfirm.message.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).filter((name) => row.cells?.[name]?.v === undefined || row.cells[name].v === null || row.cells[name].masked);
        if (missing.length > 0) fail(`${where} + ${file}`, `row ${row.key}: confirms.${key} needs the unmasked cells ${JSON.stringify(missing)}, which this row does not send (D96 item 4)`);
        const want = command.rowConfirm.message.replace(/\{([^{}]*)\}/g, (_, name) => String(row.cells?.[name]?.v ?? ""));
        if (canonical(confirms[key]) !== canonical(want)) fail(`${where} + ${file}`, `row ${row.key}: confirms.${key} must be ${JSON.stringify(want)}, built from the row's own unmasked cells (D96)`);
      }
    }
  }
}

/**
 * D90 (XIT-251 c): a relation counter counts only the related rows inside the relation's scope,
 * and its related-table link is sent on every row the actor may follow it from, zero counts
 * included, so neither the number nor the link reveals rows outside the scope.
 */
function lintRelationCounters(where, dir, input, actorName, actor, rowsFiles, manifest) {
  const columns = (input.table?.columns ?? []).filter((c) => c.type === "relation" && c.relation);
  if (columns.length === 0) return;
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const enc = (s) => encodeURIComponent(s);
  /** D90 item 4: `<page>?filter[<filter>]=<key>` (or `[]=` for a list filter), then the blank form of every defaulted filter. */
  const relatedLink = (link, key) => {
    const target = `filter%5B${link.filter}%5D${link.list ? "%5B%5D" : ""}=${enc(String(key))}`;
    return `${link.page}?${[target, ...(link.blank ?? []).map((name) => `filter%5B${name}%5D=`)].join("&")}`;
  };
  const itemHref = (column, key) => (column.item && has(column.item.see) ? column.item.page.replace("{key}", enc(String(key))) : undefined);
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readText(join(dir, "seed.sql")));
    for (const column of columns) {
      const relation = input.resource?.relations?.[column.relation];
      const many = column.count || column.many;
      if (many && relation?.kind !== "has_many") {
        fail(where, `column ${column.name}: a counter or many relation reads a has_many relation of the resource (D90)`);
        continue;
      }
      if (!many && relation?.kind !== "belongs_to") {
        fail(where, `column ${column.name}: a single relation reads a belongs_to relation of the resource (D90)`);
        continue;
      }
      if (!relation.scope) fail(where, `column ${column.name}: a relation column declares the related resource's scope (D90)`);
      if (!column.count && !relation.label) fail(where, `column ${column.name}: a listed relation names the related label column (D90)`);
      const byKey = (x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
      const related = scopedRows(db, { resource: { table: relation.table }, scope: relation.scope }, actor).sort(byKey);
      const unscoped = scopedRows(db, { resource: { table: relation.table } }, actor).sort(byKey);
      const bypass = Boolean(relation.scope?.bypass && has(relation.scope.bypass));
      let partial = false;
      let hidden = false;
      let unlinked = false;
      let emptyLinked = false;
      let more = false;
      const mayFollow = column.link && has(column.link.see);
      let zeroLinked = false;
      for (const [file, data] of rowsFiles) {
        for (const row of data.rows ?? []) {
          const cell = row.cells?.[column.name];
          const at = `${where} + ${file}`;
          if (!many) {
            // D90 security: a related record outside the scope carries no id, href or filter, and never its label.
            const ownerKey = relation.ownerKey ?? "id";
            const base = db.prepare(`SELECT * FROM "${input.resource.table}" WHERE "${input.resource.key}" = ?`).get(row.key);
            const target = base?.[relation.foreignKey];
            const record = related.find((r) => String(r[ownerKey]) === String(target));
            const any = unscoped.find((r) => String(r[ownerKey]) === String(target));
            if (record) {
              const want = { id: record[ownerKey], v: record[relation.label], ...(itemHref(column, record[ownerKey]) ? { href: itemHref(column, record[ownerKey]) } : {}) };
              if (canonical(cell ?? null) !== canonical(want)) fail(at, `row ${row.key}: ${column.name} must be ${JSON.stringify(want)} (D90 item 3)`);
            } else if (cell !== undefined) {
              // The case DSL fixes D90's "absent or neutral" to absent, so a hidden record and no record answer alike.
              fail(at, `row ${row.key}: ${column.name} points outside ${actorName}'s scope or nowhere, so the cell is absent: no label, id, href or filter (D90 security, D145)`);
            }
            if (any && !record) hidden = true;
            if (record && column.item && !has(column.item.see)) unlinked = true;
            continue;
          }
          const mine = related.filter((r) => String(r[relation.foreignKey]) === String(row.key));
          const all = unscoped.filter((r) => String(r[relation.foreignKey]) === String(row.key)).length;
          if (mine.length > 0 && mine.length < all) partial = true;
          const href = mayFollow ? relatedLink(column.link, row.key) : undefined;
          if (column.count) {
            if (cell?.v !== mine.length) fail(at, `row ${row.key}: ${column.name} must count the ${mine.length} related row(s) inside the actor's scope, is ${JSON.stringify(cell?.v)} (D90)`);
            if (cell?.href !== href) fail(at, `row ${row.key}: ${column.name} href must be ${href === undefined ? "absent" : JSON.stringify(href)}, whether related rows exist or not (D90 item 4)`);
          } else {
            const limit = column.limit ?? 5;
            const items = mine.slice(0, limit).map((r) => ({ id: r.id, label: r[relation.label], ...(itemHref(column, r.id) ? { href: itemHref(column, r.id) } : {}) }));
            const want = { items, ...(mine.length > limit ? { more: mine.length - limit } : {}), ...(href ? { href } : {}) };
            if (mine.length > limit) more = true;
            if (canonical(cell ?? null) !== canonical(want)) fail(at, `row ${row.key}: ${column.name} must be ${JSON.stringify(want)}: the first ${limit} related rows inside the actor's scope by key, the rest counted in "+N", and the related-table link whether rows exist or not (D90 items 3, 4)`);
          }
          if (mayFollow && mine.length === 0 && all > 0) zeroLinked = true;
          if (mayFollow && all === 0) emptyLinked = true;
        }
      }
      if (many && !bypass && !partial) fail(where, `column ${column.name}: a row where ${actorName} gets some but not all related rows pins the related scope, not a per-parent guess (D90)`);
      if (many && mayFollow && !zeroLinked && !bypass) fail(where, `column ${column.name}: a row with no related rows for the actor pins the link that never depends on rows existing (D90 item 4)`);
      if (column.many && !bypass && !more) fail(where, `column ${column.name}: a row where ${actorName} has more related rows than the limit pins a scoped "+N" (D90 item 3)`);
      if (many && mayFollow && !emptyLinked) fail(where, `column ${column.name}: a row with no related rows at all pins the link for ${actorName} too (D90 item 4)`);
      if (!many && column.item && !has(column.item.see) && !unlinked) fail(where, `column ${column.name}: a related record inside ${actorName}'s scope pins the missing link without ${column.item.see} (D90 item 3)`);
      if (manifest?.id === "access/relation-counts" && relation.label && !bypass) {
        // D145: every related label and record link the actor may not see is a declared leak, so the body scan bites.
        const declared = new Set((manifest.leaks ?? []).filter((l) => l.actors.includes(actorName) && !l.steps).flatMap((l) => l.values));
        const ownerKey = many ? "id" : relation.ownerKey ?? "id";
        const inScope = new Set(related.map((r) => String(r[ownerKey])));
        const missing = unscoped.filter((r) => !inScope.has(String(r[ownerKey]))).flatMap((r) => [r[relation.label], ...(column.item ? [column.item.page.replace("{key}", enc(String(r[ownerKey])))] : [])]).filter((v) => !declared.has(v));
        if (missing.length > 0) fail(where, `column ${column.name}: related values outside ${actorName}'s scope must be declared leaks for every step: ${JSON.stringify([...new Set(missing)])} (D145)`);
      }
      if (!many && !bypass && !hidden) fail(where, `column ${column.name}: a row whose related record is outside ${actorName}'s scope pins the single-relation rule (D90 security)`);
    }
  } finally {
    db.close();
  }
}

/**
 * D77 item 6, D99 (XIT-251 a): the activity block of a detail page and its older pages carry only
 * the entries the actor may see, the cursor is bound to the record, and the record is re-checked.
 */
function lintDetail(where, dir, input, request, actorName, actor, protocol, files, manifest, actors) {
  const detail = input.detail;
  if (!detail) return fail(where, "a detail case declares input.json detail");
  if (!detail.activity && !detail.widgets && !detail.blocks && !detail.sections) return fail(where, "a detail case declares detail.activity, detail.widgets, detail.blocks or detail.sections (D144, D165, D212)");
  // D212: activity blocks are blocks (D77), so the sections layout carries none.
  if (detail.sections && (detail.activity || detail.activities)) fail(where, "detail.sections carries no activity block: activity blocks belong to the blocks layout (D77, D212)");
  const act = detail.activity;
  if (!act) {
    if (detail.activities || detail.ability || detail.cursorMinutes) fail(where, "detail.activities, detail.ability and detail.cursorMinutes come with detail.activity (D157, D161)");
    return;
  }
  // D157: further activity blocks of the same page, each with its own url, entries table and optional see.
  const blocks = [act, ...(detail.activities ?? [])];
  if (new Set(blocks.map((b) => b.id)).size !== blocks.length || new Set(blocks.map((b) => b.url)).size !== blocks.length) fail(where, "activity blocks of a detail case have distinct ids and urls (D157)");
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const columns = new Map((input.table?.columns ?? []).map((c) => [c.name, c]));
  const visibleFor = (who) => (field) => {
    if (field === null || field === undefined) return true;
    const column = columns.get(field);
    const may = (ability) => !ability || (who.abilities ?? []).includes(ability);
    return Boolean(column) && may(column.see) && !(column.sensitive && !may(column.sensitive.unmask));
  };
  const visibleField = visibleFor(actor);
  const db = new DatabaseSync(":memory:");
  db.exec(readText(join(dir, "seed.sql")));
  const raw = (key, blk = act) => db.prepare(`SELECT * FROM "${blk.table}" WHERE "${blk.foreignKey}" = ? ORDER BY "at" DESC, "id" DESC`).all(key);
  const entries = (key, who = actor, blk = act) => raw(key, blk).filter((e) => visibleFor(who)(e.field)).map((e) => ({ at: e.at, text: e.text }));
  const refusedPeer = peerOwnTracker();
  const pattern = (template) => new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace("\\{key\\}", "([1-9][0-9]*)").replace("{key}", "([1-9][0-9]*)")}$`);
  const pageRe = pattern(detail.url);
  const activityRes = blocks.map((blk) => [blk, pattern(blk.url)]);
  const activityRe = pattern(act.url);
  // D157: any other last segment under the blocks' common prefix names an unknown block.
  const unknownRe = pattern(act.url.replace(/\/[^/]+$/, "/{block}")).source.replace("{block}", "[^/]+");
  const unknownBlockRe = new RegExp(unknownRe);
  for (const step of request.steps) {
    const path = pathOf(step.url);
    if (step.sameAs !== undefined && (step.method !== "GET" || !unknownBlockRe.test(path) || activityRes.some(([, re]) => re.test(path)))) fail(where, `step ${step.id}: sameAs in a detail case is only on an activity call to an unknown block (D175)`);
  }
  const pageAbility = has(detail.ability);
  const bare = (answer) => answer.body === undefined && answer.bodyFile === undefined && Object.entries(answer.headers ?? {}).every(([name, value]) => name.toLowerCase() === "cache-control" && value === "no-store");
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const captured = new Map();
  const bypass = Boolean(input.scope?.bypass && has(input.scope.bypass));
  const seen = new Set();
  let session = 0;
  const noStore = (step, answer) => {
    const cache = Object.entries(answer.headers ?? {}).find(([name]) => name.toLowerCase() === "cache-control")?.[1];
    if (cache !== "no-store") fail(where, `step ${step.id}: an activity page expects Cache-Control: no-store (D99 security note)`);
  };
  const times = stepTimes(where, manifest?.clock ?? "1970-01-01T00:00:00Z", request);
  const timeOf = new Map(request.steps.map((s, i) => [s.id, times[i]]));
  // D161: a cursor's age at a step, and whether it is expired there; a step near the expiry pins nothing.
  const lifetime = (detail.cursorMinutes ?? 0) * 60;
  const ageOf = (step, issued) => timeOf.get(step.id) - issued.at;
  const expiredAt = (step, issued) => {
    if (!lifetime || !issued) return false;
    const age = ageOf(step, issued);
    if (Math.abs(age - lifetime) < 60) fail(where, `step ${step.id}: a cursor ${age} s old is within 60 s of its ${lifetime} s lifetime (D161)`);
    return age >= lifetime;
  };
  let sessionStart = times[0] ?? 0;
  const lateNames = new Set();
  // D175: calls refused because the block became unseen after it issued their cursor.
  const unseenIssued = new Set();
  // D161: live pages each captured cursor answered; an expiring cursor must have answered two.
  const uses = new Map();
  for (const step of request.steps) {
    if (step.restart) {
      session += 1;
      sessionStart = timeOf.get(step.id);
    }
    const answer = answers.get(step.id);
    if (!answer || step.method !== "GET") continue;
    const path = pathOf(step.url);
    const pageMatch = path.match(pageRe);
    if (step.as) {
      // D151: another actor loads the page to obtain its cursor, or continues its own list with it; entries follow that actor's fields.
      const me = stepActor(step, actor);
      if (pageMatch) {
        const key = Number(pageMatch[1]);
        const record = recordOf(db, input, me, key);
        const body = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
        const index = (body?.blocks ?? []).findIndex((b) => b.id === act.id);
        const pointer = `/blocks/${index}/cursor`;
        const block = body?.blocks?.[index];
        const want = entries(key, me).slice(0, act.pageSize);
        if (!record.inScope || answer.status !== 200 || index === -1 || entries(key, me).length <= act.pageSize || typeof block.cursor !== "string" || canonical(block.items) !== canonical(want) || !(answer.ignore ?? []).includes(pointer)) {
          fail(where, `step ${step.id}: a step as another actor loads a detail page in that actor's scope whose activity block shows that actor's newest ${act.pageSize} entries ${JSON.stringify(want)} and a cursor, ignored (D99, D151)`);
          continue;
        }
        for (const [name, source] of Object.entries(answer.capture ?? {})) if (source === pointer) captured.set(name, { key, offset: act.pageSize, session: sessionOf(step, session), entries: entries(key, me), at: timeOf.get(step.id) });
        const mayAs = (ability) => !ability || (me.abilities ?? []).includes(ability);
        for (const blk of blocks) if (blk !== act && (!mayAs(blk.see) || entries(key, me, blk).length === 0) && (body?.blocks ?? []).some((b) => b.id === blk.id)) fail(where, `step ${step.id}: another actor's page leaves out the activity block ${blk.id} that actor may not see or that has no entries for it (D77 item 6, D157)`);
        continue;
      }
      const activityMatch = path.match(activityRe);
      const placeholder = /^\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}$/.exec(new URLSearchParams(step.url.includes("?") ? step.url.slice(step.url.indexOf("?") + 1) : "").get("cursor") ?? "");
      const issued = placeholder ? captured.get(placeholder[1]) : undefined;
      if (!activityMatch || !sendsXitekit(step) || !issued || bindingCause(issued.session, step, session) || issued.key !== Number(activityMatch[1]) || expiredAt(step, issued)) {
        fail(where, `step ${step.id}: a step as another actor continues only that actor's own list with its own cursor (D151)`);
        continue;
      }
      const next = issued.offset + act.pageSize;
      const want = { items: issued.entries.slice(issued.offset, next), cursor: next < issued.entries.length ? answer.body?.cursor : null };
      if (next < issued.entries.length) fail(where, `step ${step.id}: the other actor's own continuation reads to the end of its list (D151)`);
      if (answer.status !== 200 || answer.schema !== "detail.schema.json#/$defs/activityPage" || canonical(answer.body) !== canonical(want) || (answer.ignore ?? []).length > 0) fail(where, `step ${step.id}: the other actor's own cursor answers 200 activityPage ${JSON.stringify(want)} (D99, D151)`);
      else refusedPeer.own(placeholder[1]);
      continue;
    }
    if (pageMatch) {
      const key = Number(pageMatch[1]);
      const record = recordOf(db, input, actor, key);
      if (!pageAbility) {
        // D157: the page ability comes before the record (D99 item 4).
        if (answer.status !== 403 || !bare(answer)) fail(where, `step ${step.id}: the detail page answers a bare 403 to ${actorName}, who lacks ${detail.ability}, is ${answer.status} (D99 item 4, D157)`);
        seen.add(record.row && !record.inScope ? "403-page-outside" : "403-page");
        continue;
      }
      if (!record.inScope) {
        if (answer.status !== 404) fail(where, `step ${step.id}: a detail page outside ${actorName}'s scope answers 404, is ${answer.status}`);
        continue;
      }
      const body = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
      if (answer.status !== 200 || !body) {
        fail(where, `step ${step.id}: the detail page of record ${key} answers 200 with the page to ${actorName}`);
        continue;
      }
      if (body.title !== record.row[detail.title] || canonical(body.model) !== canonical({ key }) || body.endpoint !== detail.endpoint.replace("{key}", String(key)) || body.id !== detail.id) fail(where, `step ${step.id}: the detail page names record ${key} with the declared id, title column and endpoint`);
      for (const blk of blocks) {
      const all = has(blk.see) ? entries(key, actor, blk) : [];
      const block = (body.blocks ?? []).find((b) => b.id === blk.id);
      if (all.length === 0) {
        if (block) fail(where, `step ${step.id}: an activity block ${blk.id} with no entries ${actorName} may see, or that ${actorName} may not see, is left out (D77 item 6, D157)`);
        continue;
      }
      const index = (body.blocks ?? []).indexOf(block);
      const more = all.length > blk.pageSize;
      const want = { id: blk.id, items: all.slice(0, blk.pageSize), title: blk.title, type: "activity", ...(more ? { cursor: block?.cursor, url: blk.url.replace("{key}", String(key)) } : {}) };
      if (!block || canonical({ ...block, span: undefined }) !== canonical({ ...want, span: undefined })) fail(where, `step ${step.id}: the activity block for ${actorName} is ${JSON.stringify(want)}, newest ${blk.pageSize} entries without fields ${actorName} does not get unmasked (D77 item 6, D99 item 1)`);
      if (!bypass && blk === blocks[0]) {
        // D77 item 6 must bite inside the embedded entries and inside the next page.
        const rows = raw(key);
        let shown = 0;
        const hiddenIn = [0, 0];
        for (const e of rows) {
          const part = shown < blk.pageSize ? 0 : shown < 2 * blk.pageSize ? 1 : 2;
          if (visibleField(e.field)) shown += 1;
          else if (part < 2) hiddenIn[part] += 1;
        }
        if (hiddenIn[0] === 0 || (all.length > blk.pageSize && hiddenIn[1] === 0)) fail(where, `step ${step.id}: an entry ${actorName} may not see falls among the embedded entries and among the next page's, so both are seen filtering (D77 item 6)`);
      }
      if (more) {
        const pointer = `/blocks/${index}/cursor`;
        if (!(answer.ignore ?? []).includes(pointer)) fail(where, `step ${step.id}: the opaque cursor is ignored (${pointer}) (D99)`);
        for (const [name, source] of Object.entries(answer.capture ?? {})) if (source === pointer) captured.set(name, { key, offset: blk.pageSize, session, block: blk.id, at: timeOf.get(step.id) });
      }
      }
      continue;
    }
    // D175: after a `becomes` the activity calls are checked against the access the step runs with.
    const me = stepActor(step, actor);
    const hasNow = (ability) => !ability || (me.abilities ?? []).includes(ability);
    const pageNow = hasNow(detail.ability);
    const hit = activityRes.find(([, re]) => re.test(path));
    if (!hit) {
      const unknown = path.match(unknownBlockRe);
      if (!unknown) continue;
      const record = recordOf(db, input, me, Number(unknown[1]));
      const status = !sendsXitekit(step) ? 400 : !pageNow ? 403 : 404;
      if (answer.status !== status || (status !== 400 && !bare(answer))) fail(where, `step ${step.id}: an activity call to an unknown block answers a bare ${status} to ${actorName}, like a block ${actorName} may not see, is ${answer.status} (D99 item 4, D157)`);
      if (status === 404 && record.inScope) seen.add("404-unknown-block");
      if (step.sameAs !== undefined) {
        // D175: the unknown block's 404 is byte for byte the 404 of a block that became unseen.
        const twin = request.steps.find((s) => s.id === step.sameAs);
        const twinHit = twin ? activityRes.find(([, re]) => re.test(pathOf(twin.url))) : undefined;
        const twinMatch = twinHit ? pathOf(twin.url).match(twinHit[1]) : null;
        const taken = request.steps.some((s) => s !== step && s.sameAs === step.sameAs);
        const queryOf = (url) => (url.includes("?") ? url.slice(url.indexOf("?")) : "");
        if (!twinMatch || taken || status !== 404 || request.steps.indexOf(twin) >= request.steps.indexOf(step) || Number(twinMatch[1]) !== Number(unknown[1]) || answers.get(twin.id)?.status !== status || headerOf(twin, "X-Xitekit") !== headerOf(step, "X-Xitekit") || queryOf(twin.url) !== queryOf(step.url) || twin.as || step.as) fail(where, `step ${step.id}: sameAs in a detail case names an earlier call of a known activity block of the same record with the same query, both answered 404, and this step calls an unknown block (D175)`);
        else if (status === 404 && unseenIssued.has(twin.id)) seen.add("404-twin");
      }
      continue;
    }
    const [block] = hit;
    const activityMatch = path.match(hit[1]);
    const key = Number(activityMatch[1]);
    const query = new URLSearchParams(step.url.includes("?") ? step.url.slice(step.url.indexOf("?") + 1) : "");
    const record = recordOf(db, input, me, key);
    if (!sendsXitekit(step)) {
      if (answer.status !== 400) fail(where, `step ${step.id}: an activity page without X-Xitekit answers 400 first, is ${answer.status} (D99 item 4)`);
      seen.add(record.row && !record.inScope ? "400-outside" : "400");
      continue;
    }
    if (!pageNow) {
      if (answer.status !== 403 || !bare(answer)) fail(where, `step ${step.id}: an activity page answers a bare 403 to ${actorName}, who lacks ${detail.ability}, before the record, is ${answer.status} (D99 item 4, D157)`);
      seen.add(record.row && !record.inScope ? "403-activity-outside" : "403-activity");
      continue;
    }
    if (!record.inScope) {
      if (answer.status !== 404 || !bare(answer)) fail(where, `step ${step.id}: an activity page of a record outside ${actorName}'s scope answers a bare 404, is ${answer.status} (D99 item 4)`);
      if (record.row) seen.add("404-scope");
      continue;
    }
    const placeholder = /^\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}$/.exec(query.get("cursor") ?? "");
    const issued = placeholder ? captured.get(placeholder[1]) : undefined;
    if (!hasNow(block.see)) {
      // D157: a block the actor may not see answers like an unknown one, after the record.
      if (answer.status !== 404 || !bare(answer)) fail(where, `step ${step.id}: the activity block ${block.id}, which ${actorName} may not see, answers a bare 404 after the record check, is ${answer.status} (D99 item 4, D157)`);
      seen.add("404-block");
      // D175: a cursor the block issued in this login session, with entries beyond it, before the actor lost the block's see.
      if (accessChanged(step) && issued && (issued.block ?? blocks[0].id) === block.id && issued.key === key && issued.session === session && !expiredAt(step, issued) && has(block.see) && entries(key, actor, block).length > issued.offset) {
        seen.add("404-unseen-issued");
        unseenIssued.add(step.id);
      }
      continue;
    }
    let want = { items: [], cursor: null };
    let allowIgnore = [];
    const expired = expiredAt(step, issued);
    if (expired) {
      // D161: only the age refuses it, so the same cursor would have continued the list before its expiry.
      if (bindingCause(issued.session, step, session) || issued.key !== key || issued.session !== session || (issued.block ?? blocks[0].id) !== block.id || entries(key, actor, block).length <= issued.offset) fail(where, `step ${step.id}: an expired cursor is sent for its own record, block and login session, with entries beyond its position, so its age is the only cause (D161)`);
      if (!lateNames.has(placeholder[1]) || (uses.get(placeholder[1]) ?? 0) < 2) fail(where, `step ${step.id}: an expired cursor first continued the list twice, once at least half its lifetime after issue, so a single-use cursor cannot pass for an expiring one (D161)`);
      seen.add("expired");
    } else if (issued && bindingCause(issued.session, step, session) === "peer") {
      if (issued.key !== key || entries(key).length <= issued.offset) fail(where, `step ${step.id}: another actor's cursor is sent for its own record, which has entries for ${actorName} beyond the cursor's position, so the actor is the only cause (D151)`);
      refusedPeer.refuse(placeholder[1]);
      seen.add("other-actor");
    } else if (issued && (issued.block ?? blocks[0].id) !== block.id) {
      // D157: a cursor of another block of the same record ends the list.
      // Only a target block with visible entries beyond the cursor's position tests the binding.
      if (issued.key === key && issued.session === session && entries(key, actor, block).length > issued.offset) seen.add("other-block");
    } else if (issued && issued.key === key && issued.session === session) {
      // D175: after an access change a cursor issued under the old access may continue only where both see the same entries.
      if (accessChanged(step) && canonical(entries(key, me, block)) !== canonical(entries(key, actor, block))) fail(where, `step ${step.id}: after an access change a cursor continues a block only where the new access sees the same entries, so the answer is one (D175)`);
      const all = entries(key, me, block);
      const next = issued.offset + block.pageSize;
      want = { items: all.slice(issued.offset, next), cursor: next < all.length ? answer.body?.cursor : null };
      if (next < all.length) {
        allowIgnore = ["/cursor"];
        if (!(answer.ignore ?? []).includes("/cursor")) fail(where, `step ${step.id}: the next opaque cursor is ignored (/cursor) (D99)`);
        for (const [name, source] of Object.entries(answer.capture ?? {})) if (source === "/cursor") captured.set(name, { key, offset: next, session, block: block.id, at: timeOf.get(step.id) });
      } else if (want.items.length > 0) {
        seen.add("end");
      }
      if (want.items.length > 0) uses.set(placeholder[1], (uses.get(placeholder[1]) ?? 0) + 1);
      if (lifetime && ageOf(step, issued) >= lifetime / 2 && want.items.length > 0) {
        seen.add("late");
        lateNames.add(placeholder[1]);
        // D161: issued a lifetime after the login session began and still live, so the age runs from the issue.
        if (issued.at - sessionStart >= lifetime) seen.add("late-issued");
      }
      seen.add("continue");
      seen.add(`continue:${block.id}`);
    } else if (issued && issued.key !== key) {
      // Only another record with visible entries beyond the cursor's position tests the binding.
      if (entries(key).length > issued.offset) seen.add("other-record");
    } else {
      seen.add(issued ? "other-session" : "not-issued");
      // D175: the positive control: after the change the actor still reaches the record and a block it sees.
      if (!issued && accessChanged(step) && answer.status === 200) seen.add("reach-after-change");
    }
    if ((answer.ignore ?? []).some((p) => !allowIgnore.includes(p))) fail(where, `step ${step.id}: an activity page ignores only the next opaque cursor (D99)`);
    if (answer.status === 200) noStore(step, answer);
    if (answer.status !== 200 || answer.schema !== "detail.schema.json#/$defs/activityPage" || canonical(answer.body) !== canonical(want)) fail(where, `step ${step.id}: the activity page answers 200 activityPage ${JSON.stringify(want)} to ${actorName} (D99 items 3, 4: entries filtered like embedded ones; a cursor of another record or not issued ends the list)`);
  }
  db.close();
  if (refusedPeer.ok()) seen.add("peer-own");
  const need = !pageAbility ? ["403-page", "403-page-outside", "403-activity", "403-activity-outside", "400-outside"] : [...(lifetime ? ["expired", "late", "late-issued"] : []), "continue", "end", "other-record", "not-issued", "other-session", "other-actor", "peer-own", ...(bypass ? ["400"] : ["404-scope", "400-outside"]), ...(blocks.some((b) => !has(b.see)) ? ["404-block"] : []), ...(blocks.filter((b) => has(b.see)).length > 1 ? ["other-block"] : []), "404-unknown-block", ...blocks.filter((b) => has(b.see)).map((b) => `continue:${b.id}`), ...(manifest?.id === "access/detail-activity" && blocks.some((b) => b.see && has(b.see)) ? ["404-unseen-issued", "404-twin", "reach-after-change"] : [])];
  if (manifest?.id === "access/detail-activity" && actorName === manifest.actors?.[0]) {
    const holds = (name, ability) => (actors?.[name]?.abilities ?? []).includes(ability);
    const runs = manifest.actors ?? [];
    if (!detail.cursorMinutes) fail(where, "the required case access/detail-activity declares detail.cursorMinutes (D161)");
    if (!detail.ability || blocks.length < 2 || !blocks.some((b) => b.see)) fail(where, "the required case access/detail-activity declares a page ability and a second activity block with its own see (D157)");
    else if (!runs.some((name) => !holds(name, detail.ability)) || !runs.some((name) => holds(name, detail.ability) && blocks.some((b) => b.see && !holds(name, b.see)))) fail(where, "the required case access/detail-activity runs an actor without the page ability and one with it but without a block's see (D157)");
  }
  const missing = need.filter((k) => !seen.has(k));
  if (missing.length > 0) fail(where, `the detail case pins every activity page outcome for ${actorName}; missing ${JSON.stringify(missing)} (D99, D151; "other-actor" needs a cursor captured by another actor on a record in this actor's scope, "other-record" needs another record with visible entries beyond the cursor's position, "400-outside" a call without X-Xitekit on a record outside the scope)`);
}

/**
 * D76 item 8 (XIT-251 h): every answer of the two-factor challenge endpoint, the challenge page and
 * the settings endpoints carries Cache-Control: no-store (the D24 400 guard and 401/419 session handling aside).
 */
/**
 * D174: every sign-in page a visitor sees (login, reset request, reset, sign-up, phone code pages
 * and the two-factor challenge) answered `200` pins `X-Robots-Tag` as `docs/security.md` §6 and
 * D125 item 5 say; the required cases with such visits must pin at least one.
 */
const AUTH_ROBOTS_CASES = ["access/account-enumeration", "access/phone-enumeration", "access/two-factor-challenge"];
// D177: the cases that must pin a challenge page title, a sign-in page redirect, and one sent as a full page load.
const CHALLENGE_TITLE_CASES = ["access/two-factor-challenge", "access/two-factor-throttle"];
const SIGN_IN_REDIRECT_CASES = ["access/two-factor-attempt-cap", "access/two-factor-expiry"];
// D196: the cases that must compare the challenge page's head with the login page's.
const CHALLENGE_HEAD_CASES = ["access/two-factor-challenge"];
const SIGN_IN_REDIRECT_DOCUMENT_CASES = ["access/two-factor-expiry"];
const REDIRECTS = [301, 302, 303, 307, 308];
const CATALOGS = new Map();
const catalogOf = (locale) => {
  if (!CATALOGS.has(locale)) {
    const path = join(root, `i18n/${locale}.json`);
    CATALOGS.set(locale, existsSync(path) ? JSON.parse(readText(path)) : {});
  }
  return CATALOGS.get(locale);
};
function lintAuthRobots(where, manifest, input, request, protocol, actorData) {
  for (const answer of protocol.steps) {
    if (typeof answer.pageTitle === "string" && headText(answer.pageTitle, 200) !== answer.pageTitle) fail(where, `step ${answer.id}: pageTitle is a title cleaned as D125 item 2 says, or no page title could equal it (D177)`);
  }
  if (manifest.subject !== "auth" || !input.auth) {
    for (const step of request.steps) if (step.headAs !== undefined) fail(where, `step ${step.id}: headAs belongs to auth cases (D196)`);
    return;
  }
  const auth = input.auth;
  const pages = ["login", "forgot", "reset", "register", "challenge", "codeLogin", "code"].map((k) => auth[k]?.url).filter((u) => typeof u === "string");
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  let documents = 0;
  let titles = 0;
  let redirects = 0;
  let redirectDocuments = 0;
  let heads = 0;
  const inertiaVisit = (step) => step?.method === "GET" && headerOf(step, "X-Inertia") === "true" && ["X-Inertia-Partial-Data", "X-Inertia-Partial-Component", "X-Inertia-Partial-Except"].every((h) => headerOf(step, h) === undefined) && answers.get(step.id)?.status === 200 && answers.get(step.id)?.document !== true;
  request.steps.forEach((step, index) => {
    if (step.headAs === undefined) return;
    const other = request.steps.findIndex((o) => o.id === step.headAs);
    const named = request.steps[other];
    // Exactly the plain visit both times: other headers (a locale, a reset) could make the heads differ on a
    // conforming server, and a query or a submit before the login visit could let it know the account.
    const plain = (s) => s?.method === "GET" && JSON.stringify(s.headers ?? null) === JSON.stringify({ "X-Inertia": "true" }) && inertiaVisit(s);
    const headPinned = (s) => (answers.get(s.id)?.has ?? []).includes("/props/xk/head");
    if (!auth.challenge || !auth.login || step.url !== auth.challenge.url || !plain(step)) fail(where, `step ${step.id}: headAs belongs to a plain Inertia visit (headers exactly {"X-Inertia": "true"}) of the two-factor challenge page answered 200 (D196)`);
    else if (other < 0 || other >= index || named.url !== auth.login.url || !plain(named)) fail(where, `step ${step.id}: headAs names an earlier plain Inertia visit of the login page answered 200 (D196)`);
    else if (manifest.session !== "guest" || request.steps.slice(0, other).some((s) => s.method !== "GET" || s.body !== undefined)) fail(where, `step ${step.id}: headAs names a guest visit of the login page, before any submit of the case (D196)`);
    else if (!headPinned(step) || !headPinned(named)) fail(where, `step ${step.id}: both visits of a headAs pair pin has ["/props/xk/head"], so the heads cannot both be missing (D196)`);
    else heads += 1;
  });
  for (const step of request.steps) {
    const answer = answers.get(step.id);
    if (step.method !== "GET" || !pages.includes(pathOf(step.url))) continue;
    const rule = Object.entries(answer?.headersLike ?? {}).find(([h]) => h.toLowerCase() === "x-robots-tag")?.[1];
    if (answer?.statusIn !== undefined) {
      // D199: stays or redirects, the robots rule holds either way (D125 item 5).
      if (rule !== SECURITY_RULES["X-Robots-Tag"]) fail(where, `step ${step.id}: a signed-in visit of a sign-in page pins headersLike {"X-Robots-Tag": ${JSON.stringify(SECURITY_RULES["X-Robots-Tag"])}} (D125 item 5, D199)`);
      continue;
    }
    if (REDIRECTS.includes(answer?.status)) {
      // A redirect is an answer of the sign-in page too (§6 headers on every answer, D162).
      if (rule !== SECURITY_RULES["X-Robots-Tag"]) fail(where, `step ${step.id}: a redirect from a sign-in page pins headersLike {"X-Robots-Tag": ${JSON.stringify(SECURITY_RULES["X-Robots-Tag"])}} (D125 item 5, D177)`);
      else {
        redirects += 1;
        if (headerOf(step, "X-Inertia") === undefined && /text\/html/i.test(headerOf(step, "Accept") ?? "")) redirectDocuments += 1;
      }
      continue;
    }
    if (answer?.status !== 200) continue;
    if (rule !== SECURITY_RULES["X-Robots-Tag"]) fail(where, `step ${step.id}: a sign-in page answered 200 pins headersLike {"X-Robots-Tag": ${JSON.stringify(SECURITY_RULES["X-Robots-Tag"])}} (D125 item 5, D174)`);
    else if (answer.document === true) documents += 1;
    // The challenge page names no account in its title: the page's own title, if any, is the preset's.
    if (auth.challenge && pathOf(step.url) === auth.challenge.url && answer.document !== true) {
      const want = catalogOf(actorData.locale ?? "en")["auth.twofactor.title"];
      if (typeof want !== "string") fail(where, `step ${step.id}: no auth.twofactor.title in the catalog of locale ${JSON.stringify(actorData.locale ?? "en")} (D177)`);
      else if (answer.pageTitle !== want) fail(where, `step ${step.id}: a visit of the two-factor challenge page pins pageTitle ${JSON.stringify(want)}, the preset title of the actor's locale (D125 item 5, D177)`);
      else titles += 1;
    }
  }
  // A crawler fetches the HTML document, not the Inertia JSON visit.
  if (AUTH_ROBOTS_CASES.includes(manifest.id) && documents === 0) fail(where, "the case loads a sign-in page as a document (`document: true`) answered 200 and pins its X-Robots-Tag (D174)");
  if (CHALLENGE_TITLE_CASES.includes(manifest.id) && titles === 0) fail(where, "the case visits the two-factor challenge page and pins its pageTitle (D177)");
  if (CHALLENGE_HEAD_CASES.includes(manifest.id) && heads === 0) fail(where, "the case compares the two-factor challenge page's head with the login page's (headAs, D196)");
  if (SIGN_IN_REDIRECT_CASES.includes(manifest.id) && redirects === 0) fail(where, "the case pins X-Robots-Tag on a redirect from a sign-in page (D177)");
  if (SIGN_IN_REDIRECT_DOCUMENT_CASES.includes(manifest.id) && redirectDocuments === 0) fail(where, "the case pins X-Robots-Tag on a redirect from a sign-in page loaded as a full page (Accept: text/html, no X-Inertia; D177)");
}

function lintTwoFactorNoStore(where, input, request, protocol) {
  const auth = input.auth;
  if (!auth?.challenge && !auth?.settings) return;
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  for (const step of request.steps) {
    const path = pathOf(step.url);
    const hit = (auth.challenge && path === auth.challenge.endpoint) || (auth.challenge && step.method === "GET" && path === auth.challenge.url) || (auth.settings && path.startsWith(`${auth.settings.endpoint}/`));
    const answer = answers.get(step.id);
    if (!hit || !answer || [401, 419].includes(answer.status)) continue;
    const guard = answer.status === 400 && (!sendsXitekit(step) || headerOf(step, "X-Inertia") === "true");
    if (guard) continue;
    const cache = Object.entries(answer.headers ?? {}).find(([h]) => h.toLowerCase() === "cache-control")?.[1];
    if (cache !== "no-store") fail(where, `step ${step.id}: a two-factor answer (${answer.status}) expects Cache-Control: no-store (D76 item 8)`);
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
    } else if (field.masked && !maskShapeOk(field.mask, value)) {
      fail(where, `masked field ${name} does not have the shape of its ${field.mask?.kind} mask (D113)`);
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
/** D78 item 8, D167: the columns a lazy figure is derived from. */
const widgetColumns = (widget) => [widget.groupBy?.column, ...(widget.value?.where ?? []).map((c) => c.column), widget.value?.column].filter(Boolean);
/** D78 item 8, D167: a widget is shown only with its `see` and every column it reads visible and unmasked. */
function widgetVisible(widget, who, input) {
  const may = (ability) => !ability || (who.abilities ?? []).includes(ability);
  const columns = new Map((input.table?.columns ?? []).map((c) => [c.name, c]));
  return may(widget.see) && widgetColumns(widget).every((name) => {
    const column = columns.get(name);
    return !column || (may(column.see) && !(column.sensitive && !may(column.sensitive.unmask)));
  });
}

const ownerCallAbility = new Map();
function lintDashboard(where, dir, input, request, actorName, actor, schema, protocol, manifest) {
  const dashboard = input.dashboard;
  if (!dashboard) {
    fail(where, "a dashboard case needs dashboard in input.json");
    return;
  }
  if (schema?.kind !== "dashboard") {
    fail(where, `expected.${actorName}.schema.json must be a dashboard`);
    return;
  }
  const visible = (widget) => widgetVisible(widget, actor, input);
  const declared = new Map(dashboard.widgets.map((w) => [w.id, w]));
  const received = new Map(schema.widgets.map((w) => [w.id, w]));
  for (const widget of dashboard.widgets) {
    if (!visible(widget) && received.has(widget.id)) {
      fail(where, `widget ${widget.id} needs ${widget.see ?? "its columns unmasked"}, which ${actorName} lacks, but is present: a widget derived from values the actor would see masked or not at all is absent (D78 item 8, D167)`);
    } else if (visible(widget) && !received.has(widget.id)) {
      fail(where, `widget ${widget.id} is visible to ${actorName} but missing`);
    }
  }
  for (const id of received.keys()) {
    if (!declared.has(id)) fail(where, `widget ${id} is not declared in input.json`);
  }
  // D100 (XIT-251 f): page commands per actor, and the load of a modal command's form.
  const buttonVisible = (b) => !b.see || (actor.abilities ?? []).includes(b.see);
  const wantButtons = (dashboard.buttons ?? []).filter(buttonVisible).map((b) => b.button);
  if (canonical(schema.buttons ?? []) !== canonical(wantButtons)) fail(where, `buttons for ${actorName} must be exactly ${JSON.stringify(wantButtons.map((b) => b.key))} in declared order, are ${JSON.stringify((schema.buttons ?? []).map((b) => b?.key))} (D100)`);
  const buttonAnswers = new Map(protocol.steps.map((s) => [s.id, s]));
  const modals = (dashboard.buttons ?? []).filter((b) => b.button.kind === "modal");
  const endpointOf = (b) => b.button.modal?.endpoint ?? `/_xk/form/${encodeURIComponent(b.button.modal?.form ?? "")}`;
  for (const declaredButton of modals) {
    const form = declaredButton.form;
    if (form && (form.model !== undefined || form.id !== declaredButton.button.modal?.form || form.endpoint !== endpointOf(declaredButton))) fail(where, `button ${declaredButton.button.key}: its form is a create form with the button's form id and endpoint (D100)`);
    const steps = request.steps.filter((s) => s.method === "GET" && pathOf(s.url) === endpointOf(declaredButton));
    if (declaredButton.see && !steps.some((s) => sendsXitekit(s) && buttonAnswers.has(s.id))) fail(where, `button ${declaredButton.button.key}: a JSON GET of its form endpoint pins the load for ${actorName} (D100)`);
    for (const step of steps) {
      if (step.url.includes("?")) fail(where, `step ${step.id}: the load of a dashboard command's form carries no query (D95)`);
      if (declaredButton.owner) continue;
      const answer = buttonAnswers.get(step.id);
      const want = !sendsXitekit(step) ? 400 : buttonVisible(declaredButton) ? 200 : 403;
      if (answer && answer.status !== want) fail(where, `step ${step.id}: the form of button ${declaredButton.button.key} must answer ${want} to ${actorName}, is ${answer.status} (D100)`);
      if (answer?.status === 200 && canonical(answer.body) !== canonical(form)) fail(where, `step ${step.id}: the form of button ${declaredButton.button.key} is exactly the declared form (D100)`);
    }
  }
  // D95 (XIT-251 e): an owner-scoped create form re-checks the owner in its endpoint on load.
  const ownerPaths = new Set();
  for (const b of (dashboard.buttons ?? []).filter((b) => b.owner && (b.button.kind !== "modal" || b.button.modal?.keyless !== true))) {
    fail(where, `button ${b.button.key}: owner belongs to a keyless modal button only (D95 item 2)`);
  }
  for (const declaredButton of modals.filter((b) => b.owner)) {
    const { owner, form } = declaredButton;
    const base = `/_xk/form/${encodeURIComponent(declaredButton.button.modal?.form ?? "")}/`;
    if (!endpointOf(declaredButton).startsWith(base) || !owner.ids.includes(Number(endpointOf(declaredButton).slice(base.length)))) fail(where, `button ${declaredButton.button.key}: an owner-scoped form's endpoint is ${base}{owner} with a declared owner id (D95)`);
    const bypass = input.scope?.bypass !== undefined && (actor.abilities ?? []).includes(input.scope.bypass);
    const inScope = (id) => owner.ids.includes(id) && (bypass || actor.attributes?.[owner.actor] === id);
    let outside = false;
    for (const step of request.steps) {
      const path = pathOf(step.url);
      if (step.method !== "GET" || !path.startsWith(base) || !/^[1-9][0-9]*$/.test(path.slice(base.length))) continue;
      ownerPaths.add(path);
      const id = Number(path.slice(base.length));
      const answer = buttonAnswers.get(step.id);
      const want = !sendsXitekit(step) ? 400 : !inScope(id) ? 404 : buttonVisible(declaredButton) ? 200 : 403;
      if (want === 404 && !bypass && owner.ids.includes(id)) outside = true;
      if (answer && answer.status !== want) fail(where, `step ${step.id}: the load of button ${declaredButton.button.key}'s form for owner ${id} must answer ${want} to ${actorName}, is ${answer.status} (D95 item 5: owner scope 404 before the create ability 403)`);
      if (answer?.status === 200 && canonical(answer.body) !== canonical({ ...form, endpoint: path })) fail(where, `step ${step.id}: the form for owner ${id} is the declared form with endpoint ${path} (D95 item 3)`);
    }
    // D147: every other call of the loaded form (options, resolve, validate, generate, upload, save) re-checks the owner the same way.
    const kinds = new Set();
    const store = owner.store;
    const stored = [];
    for (const step of request.steps) {
      const path = pathOf(step.url);
      const match = path.slice(base.length).match(/^([^/]+)(?:\/(options|generate|upload)\/[^/]+|\/(resolve|validate))?$/);
      if (!path.startsWith(base) || !match) continue;
      const kind = match[2] ?? match[3] ?? (step.method === "POST" ? "save" : null);
      if (!kind) continue;
      ownerPaths.add(path);
      if ((kind === "options") !== (step.method === "GET")) fail(where, `step ${step.id}: ${kind} of an owner-scoped form is a ${kind === "options" ? "GET" : "POST"} (D95 item 3)`);
      const canonicalId = /^[1-9][0-9]*$/.test(match[1]);
      const id = canonicalId ? Number(match[1]) : null;
      const answer = buttonAnswers.get(step.id);
      if (!answer) continue;
      const want = !sendsXitekit(step) ? 400 : id === null || !inScope(id) ? 404 : buttonVisible(declaredButton) ? null : 403;
      const bare = answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined;
      if (want !== null && (answer.status !== want || (want !== 400 && !bare))) fail(where, `step ${step.id}: the ${kind} call of button ${declaredButton.button.key}'s form for owner ${match[1]} must answer a bare ${want} to ${actorName}, is ${answer.status} (D95 item 5, D147: owner scope 404 before the create ability 403 on every call)`);
      if (want === null) {
        // The positive control: the endpoint exists for an actor who may use it.
        const ok = { options: 200, resolve: 200, validate: 200, generate: 200, upload: 201, save: 200 }[kind];
        if (answer.status !== ok) fail(where, `step ${step.id}: the ${kind} call of an owner inside ${actorName}'s scope answers ${ok} (D147 positive control), is ${answer.status}`);
        if (kind === "save" && store) {
          if (canonical(answer.body) !== canonical({ status: "created" }) || answer.schema !== "form.schema.json#/$defs/saveResponse") fail(where, `step ${step.id}: an owner-scoped save answers exactly {status: "created"} (D147)`);
          // The owner comes from the path only, never from values or the query.
          const values = step.body?.values ?? {};
          const columns = (declaredButton.form?.fields ?? []).filter((f) => f.type !== "file").map((f) => f.name);
          // The seed holds no rows of the store table, so ids count up from 1 in save order.
          stored.push({ id: stored.length + 1, [store.column]: id, ...Object.fromEntries(columns.map((c) => [c, values[c] ?? null])) });
        }
      }
      kinds.add(`${want ?? "ok"}-${kind}`);
      if (want === 404 && !canonicalId) kinds.add("404-malformed");
      if (want === 404 && !bypass && owner.ids.includes(id)) kinds.add(`outside-${kind}`);
    }
    if (store) {
      const want = [...stored].sort((x, y) => (canonical(x) < canonical(y) ? -1 : 1));
      const got = [...(protocol.effects?.db?.[store.table] ?? [])].sort((x, y) => (canonical(x) < canonical(y) ? -1 : 1));
      if (canonical(got) !== canonical(want)) fail(where, `effects.db.${store.table} for ${actorName} holds exactly the rows of the saves that passed, each with the owner from the path: ${JSON.stringify(want)} (D147)`);
    }
    if (manifest?.id === "access/owner-form-calls") {
      const all = ["options", "resolve", "validate", "generate", "upload", "save"];
      const need = [...all.map((k) => `400-${k}`), ...all.map((k) => `outside-${k}`), "404-malformed", ...all.map((k) => (buttonVisible(declaredButton) ? `ok-${k}` : `403-${k}`))];
      const missing = need.filter((k) => !kinds.has(k));
      if (bypass) fail(where, "the owner form calls case has no actor with the scope bypass (D147)");
      if (!store) fail(where, "the owner form calls case declares owner.store so saves are pinned in effects.db (D147)");
      if (missing.length > 0) fail(where, `the owner form calls case pins, for ${actorName}, every endpoint without X-Xitekit, on an existing owner outside the scope, on a malformed owner, and inside the scope (answered, or 403 without the ability); missing ${JSON.stringify(missing)} (D147)`);
      ownerCallAbility.set(dir, (ownerCallAbility.get(dir) ?? new Set()).add(buttonVisible(declaredButton)));
      if (actorName === manifest.actors.at(-1) && ownerCallAbility.get(dir).size < 2) fail(where, "the owner form calls case runs an actor with the button's ability and one without (D147)");
    }
    if (!request.steps.some((s) => s.method === "GET" && !sendsXitekit(s) && pathOf(s.url).startsWith(base) && pathOf(s.url) !== endpointOf(declaredButton))) fail(where, `button ${declaredButton.button.key}: a load of another owner without X-Xitekit pins 400 before the owner check (D95, D24)`);
    if (!bypass && !outside) fail(where, `button ${declaredButton.button.key}: a JSON load naming an existing owner outside ${actorName}'s scope pins the 404 (D95)`);
  }
  const known = new Set(modals.map(endpointOf));
  for (const step of request.steps) {
    const path = pathOf(step.url);
    if (step.method !== "GET" || !path.startsWith("/_xk/form/") || known.has(path) || ownerPaths.has(path) || !sendsXitekit(step)) continue;
    const answer = buttonAnswers.get(step.id);
    if (answer && answer.status !== 404) fail(where, `step ${step.id}: a form no command declares answers 404 to ${actorName}, is ${answer.status} (D100)`);
  }
  const order = schema.widgets.map((w) => w.id).filter((id) => declared.has(id));
  const expectedOrder = dashboard.widgets.filter((w) => received.has(w.id)).map((w) => w.id);
  if (JSON.stringify(order) !== JSON.stringify(expectedOrder)) fail(where, `widgets must keep the declared order ${JSON.stringify(expectedOrder)}`);

  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readText(join(dir, "seed.sql")));
    for (const widget of dashboard.widgets.filter((w) => w.type === "stat" && received.has(w.id) && !w.url)) {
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
    const ended = lintIdle(where, manifest, input, request, actorName, protocol);
    const changes = lintLazyFigures(where, input, dashboard, request, actorName, actor, schema, protocol, (conditions, who) => scopedRows(db, input, who, conditions), ended);
    if (manifest?.id === "access/dashboard-widgets") {
      // D153: every actor loses a lazy widget it got figures of; every lazy widget answers other figures from a new scope to an actor without the bypass.
      if (!changes.has("403-revoked")) fail(where, `after an access change a lazy widget ${actorName} got figures of answers 403 once its see is gone (D110 item 3, D153)`);
      const caseSeen = lazySeen.get(dir) ?? new Set();
      lazySeen.set(dir, caseSeen);
      const bypass = input.scope?.bypass && (actor.abilities ?? []).includes(input.scope.bypass);
      for (const tag of changes) if (!bypass || !tag.startsWith("rescoped:")) caseSeen.add(tag);
      const lazy = dashboard.widgets.filter((w) => (w.type === "stat" && w.url) || w.type === "chart").map((w) => w.id);
      const flat = lazy.filter((id) => !caseSeen.has(`rescoped:${id}`));
      if (actorName === manifest.actors.at(-1) && flat.length > 0) fail(where, `after an access change each lazy widget answers other figures from the new scope to an actor without the scope bypass; not shown for ${JSON.stringify(flat)} (D110 item 3, D153)`);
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

/**
 * D56, D78, D110 (XIT-251 b): lazy stats and charts. The page carries the widget without figures;
 * every JSON GET of its URL (a repeated load stands for a refresh) answers figures inside the
 * actor's scope, 403 to an actor without `see` and 400 without X-Xitekit. After a `becomes` step
 * every load answers the access the actor has then (D153).
 */
function lintLazyFigures(where, input, dashboard, request, actorName, actor, schema, protocol, rowsIn, ended = new Set()) {
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const received = new Map(schema.widgets.map((w) => [w.id, w]));
  const changes = new Set();
  for (const widget of dashboard.widgets.filter((w) => (w.type === "stat" && w.url) || w.type === "chart")) {
    if (widget.value && widget.value.fn !== "count") fail(where, `widget ${widget.id}: the lazy oracle models count stats only`);
    const visibleTo = (who) => widgetVisible(widget, who, input);
    // D110 item 3, D167 item 2: a refresh reaches the server, and per-actor figures at a shared URL are never cached.
    const cacheOk = (answer) => {
      const value = Object.entries(answer.headers ?? {}).find(([h]) => h.toLowerCase() === "cache-control")?.[1];
      if (typeof value !== "string") return false;
      const directives = value.toLowerCase().split(",").map((d) => d.trim());
      return directives.includes("no-store") && !directives.includes("public") && !directives.some((d) => d.startsWith("s-maxage") || d.startsWith("max-age"));
    };
    const sent = received.get(widget.id);
    if (sent) {
      const want = widget.type === "stat"
        ? { id: widget.id, label: widget.label, type: "stat", url: widget.url, ...(widget.span ? { span: widget.span } : {}), ...(widget.refreshMs ? { refreshMs: widget.refreshMs } : {}) }
        : { chart: widget.chart, id: widget.id, title: widget.title, type: "chart", url: widget.url, ...(widget.span ? { span: widget.span } : {}), ...(widget.refreshMs ? { refreshMs: widget.refreshMs } : {}) };
      if (canonical(sent) !== canonical(want)) fail(where, `widget ${widget.id}: the page sends ${JSON.stringify(want)}, no figures (D56, D78)`);
    }
    const figures = (who) => {
      if (widget.type === "stat") return { value: rowsIn(widget.value.where, who).length };
      const values = widget.groupBy.values.map((v) => rowsIn([{ column: widget.groupBy.column, in: [v] }], who).length);
      return { labels: widget.groupBy.values, series: [{ key: widget.series.key, label: widget.series.label, values }] };
    };
    const schemaRef = widget.type === "stat" ? "dashboard.schema.json#/$defs/statWidgetResponse" : "dashboard.schema.json#/$defs/chartWidgetResponse";
    let loads = 0;
    let bare = false;
    // D153: what this actor last got before each access change, so a later load shows the re-check.
    let before;
    let changedFrom;
    for (const step of request.steps) {
      if (step.becomes) changedFrom = before;
      if (step.method !== "GET" || pathOf(step.url) !== widget.url || ended.has(step.id)) continue;
      const answer = answers.get(step.id);
      if (!answer) continue;
      const me = stepActor(step, actor);
      const visible = visibleTo(me);
      if (step.url.includes("?")) fail(where, `step ${step.id}: a lazy widget load carries no query (D56)`);
      if (!sendsXitekit(step)) {
        bare = true;
        if (answer.status !== 400) fail(where, `step ${step.id}: widget ${widget.id} without X-Xitekit answers 400 first, is ${answer.status} (D24)`);
        continue;
      }
      // A refresh is pinned under one access; loads after a change are the D153 re-check.
      if (!accessChanged(step)) loads += 1;
      const now = visible ? canonical(figures(me)) : "403";
      if (accessChanged(step) && changedFrom !== undefined && now !== changedFrom) changes.add(now === "403" ? "403-revoked" : changedFrom === "403" ? "granted" : `rescoped:${widget.id}`);
      before = now;
      if (!visible) {
        if (answer.status !== 403 || answer.body !== undefined) fail(where, `step ${step.id}: widget ${widget.id} answers a bare 403 to ${actorName}, who lacks ${widget.see}${accessChanged(step) ? " since the access change" : ""}, on every request (D78 item 8, D153)`);
        continue;
      }
      const want = figures(me);
      if (answer.status !== 200 || answer.schema !== schemaRef || answer.ignore !== undefined || canonical(answer.body) !== canonical(want)) fail(where, `step ${step.id}: widget ${widget.id} answers 200 ${JSON.stringify(want)} inside ${actorName}'s ${accessChanged(step) ? "current " : ""}scope on every load (D78 item 8, D110 item 3, D153)`);
      if (widget.refreshMs && !cacheOk(answer)) fail(where, `step ${step.id}: widget ${widget.id} refreshes every ${widget.refreshMs} ms, so its per-actor answer at a shared URL pins Cache-Control: no-store, with no max-age, public or s-maxage (D110 item 3, D167 item 2)`);
    }
    if (widget.refreshMs && loads < 2) fail(where, `widget ${widget.id}: a refreshing widget is loaded at least twice (first load and a refresh) by ${actorName} (D78 item 7, D110)`);
    if (loads === 0) fail(where, `widget ${widget.id}: a JSON GET of its URL pins the figures or the 403 for ${actorName}`);
    if (!bare) fail(where, `widget ${widget.id}: a GET without X-Xitekit pins the 400 (D24)`);
  }
  return changes;
}

/**
 * D161: the idle lifetime of a login session (`input.json` `idleSession`). A session ends once
 * `minutes` have passed since its sign-in (the adapter's at the clock, or a `restart`) or its last
 * page visit; a GET of a refreshing lazy widget never extends it (D78, D110). An ended session's page
 * visit redirects to `login` and its widget load answers 401, until a `restart`. Returns the ids of
 * the steps an ended session sends, which the figure checks skip.
 */
function lintIdle(where, manifest, input, request, actorName, protocol) {
  const idle = input.idleSession;
  const required = manifest?.id === "access/idle-session";
  if (required && (!idle || manifest.subject !== "dashboard" || !input.dashboard)) fail(where, "the required case access/idle-session has subject dashboard and declares idleSession and dashboard (D161)");
  const ended = new Set();
  if (!idle || !input.dashboard) return ended;
  if (!required) fail(where, "input.json idleSession belongs to the required case access/idle-session (D161)");
  const dashboard = input.dashboard;
  const lazy = new Map(dashboard.widgets.filter((w) => w.url && w.refreshMs && (w.type === "stat" || w.type === "chart")).map((w) => [w.url, w]));
  const limit = idle.minutes * 60;
  const times = stepTimes(where, manifest.clock, request);
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const seen = new Set();
  let signIn = Date.parse(manifest.clock) / 1000;
  let active = signIn;
  let gone = false;
  // Lazy loads since the last extending request, by widget id: their times.
  let loads = new Map();
  request.steps.forEach((step, i) => {
    const t = times[i];
    if (step.as || step.becomes || step.tamper || step.jarFrom || step.anonymous) fail(where, `step ${step.id}: an idle-session case sends only the running actor's own requests, at most with restart and at (D161)`);
    if (step.restart) {
      gone = false;
      signIn = t;
      active = t;
      loads = new Map();
    }
    const path = pathOf(step.url);
    const widget = step.method === "GET" && !step.url.includes("?") ? lazy.get(path) : undefined;
    const page = step.method === "GET" && step.url === dashboard.url && headerOf(step, "X-Xitekit") === undefined;
    const answer = answers.get(step.id);
    if ((!widget && !page) || !answer) {
      fail(where, `step ${step.id}: an idle-session case only visits the dashboard and loads its refreshing lazy widgets (D161)`);
      return;
    }
    if (widget && !sendsXitekit(step)) {
      if (answer.status !== 400) fail(where, `step ${step.id}: a widget load without X-Xitekit answers 400 first, is ${answer.status} (D24)`);
      return;
    }
    if (!gone) {
      if (Math.abs(t - active - limit) < 60) fail(where, `step ${step.id}: the step runs ${t - active} s after the last request that extends the session, within 60 s of its ${limit} s idle lifetime (D161)`);
      if (t - active >= limit) {
        gone = true;
        // A load that had extended the session would keep it alive now.
        for (const [id, at] of loads) if (t - at < limit - 60) seen.add(`no-extend:${id}`);
      }
    }
    if (gone) {
      ended.add(step.id);
      if (page) {
        if (!((answer.status === 302 || answer.status === 303) && answer.location === idle.login && answer.body === undefined && answer.bodyFile === undefined)) fail(where, `step ${step.id}: a page visit of an ended session redirects to ${idle.login} for ${actorName}, is ${answer.status} (D161)`);
        seen.add("ended-page");
      } else {
        if (answer.status !== 401 || answer.body !== undefined || answer.bodyFile !== undefined || (answer.schema !== undefined && answer.schema !== "common.schema.json#/$defs/errorBody")) fail(where, `step ${step.id}: a widget load of an ended session answers 401 with no body or exactly {message} for ${actorName}, is ${answer.status} (D161)`);
        seen.add("ended-json");
      }
      return;
    }
    if (t - signIn >= limit + 60) seen.add("page-extends");
    if (page) {
      if (answer.status !== 200) fail(where, `step ${step.id}: a page visit of a live session answers 200 for ${actorName}, is ${answer.status} (D161)`);
      active = t;
      loads = new Map();
    } else {
      if (t - active >= limit / 2) seen.add("lazy-live");
      loads.set(widget.id, t);
    }
  });
  const need = ["ended-page", "ended-json", "page-extends", "lazy-live", ...[...lazy.values()].map((w) => `no-extend:${w.id}`)];
  const missing = need.filter((k) => !seen.has(k));
  if (missing.length > 0) fail(where, `the idle-session case pins every idle outcome for ${actorName}; missing ${JSON.stringify(missing)} (D161; "no-extend:<widget>" needs a load of that widget within the idle lifetime before a step the session has ended for, "page-extends" a live step more than the lifetime after the sign-in)`);
  return ended;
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

const canonical = (value) => JSON.stringify(value, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));

const VALIDATE_RESPONSE = "form.schema.json#/$defs/validateResponse";
const EN = JSON.parse(readText(join(root, "i18n/en.json")));

/** The key as `PUT {endpoint}/{key}` would read it, or undefined when it is no valid key (D70 item 2). */
function validKey(key) {
  if (Number.isSafeInteger(key)) return key;
  if (typeof key !== "string" || key.length === 0 || key.length > 191 || key === "." || key === ".." || /[/\\]/.test(key)) return undefined;
  // Only the canonical decimal form reads as an integer key; "01", "1.0", " 1" stay strings that match no integer key.
  return /^(0|[1-9][0-9]*)$/.test(key) && Number.isSafeInteger(Number(key)) ? Number(key) : key;
}

const blank = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

/**
 * The catalog message (D102) for a writable field's value: null when the DSL rules accept it,
 * a string when they refuse it, undefined when the oracle cannot judge it.
 */
function validationMessage(field, value) {
  if (field.inputType || field.confirmation || field.dependsOn || field.source || field.visibleWhen) return undefined;
  if (typeof field.label !== "string") return undefined;
  const say = (key) => EN[key].replace("{attribute}", () => field.label);
  if (typeof value === "string" && value !== "" && value.trim() === "") return undefined;
  if (blank(value)) return field.required ? say("form.validation.required") : null;
  if (typeof value === "object") {
    if (field.type !== "phone") return undefined;
  } else if (field.options) {
    return field.options.some((o) => o.value === value) ? null : say("form.validation.invalid");
  }
  if (field.type === "text") return typeof value === "string" ? null : undefined;
  if (field.type === "phone") {
    const shaped = value && typeof value === "object" && !Array.isArray(value) && canonical(Object.keys(value).sort()) === canonical(["country", "number"]) && /^[A-Z]{2}$/.test(value.country);
    if (!shaped) return undefined;
    if (/^\+[1-9]?[0-9]{0,3}$/.test(String(value.number))) return say("form.validation.invalid");
    return undefined;
  }
  return undefined;
}

/**
 * D102, SEC-1: `POST {form.endpoint}/validate` (D70). With `key`, the record through the scope
 * first (404 for an outside, unknown or malformed key), then the form's `save` ability (403);
 * without `key`, the ability. A field the actor's save would not write (absent, masked, readonly,
 * unknown) answers `{errors: {}}` whatever was sent; a writable field answers by the DSL rules
 * with the catalog's message.
 */
const validateSeen = new Map();

/**
 * D81 (XIT-251 g): `POST {endpoint}/generate/{name}` is authorized like the save and generates only
 * for a field the save would write; inputs the actor may not write come from the stored record.
 */
const sentScoped = new Set();
function lintGenerate(where, dir, input, request, actorName, actor, protocol, manifest) {
  const form = input.form;
  const generated = (form?.fields ?? []).filter((f) => f.generator);
  if (manifest?.id === "access/generate-scope" && (generated.length === 0 || !input.resource || !input.scope?.where)) fail(where, "the required case access/generate-scope declares a form with generator fields, a resource and a scope (D81)");
  if (generated.length === 0) return;
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const fieldOf = (name) => (form.fields ?? []).find((f) => f.name === name);
  const why = (field) => !has(field.see) ? "hidden" : field.sensitive && !has(field.sensitive.unmask) ? "masked" : !has(field.update) ? "readonly" : undefined;
  for (const field of generated) {
    const from = fieldOf(field.generator.from);
    if (!from || from === field) fail(where, `field ${field.name}: generator.from names another field of the form (D81)`);
    if (field.visibleWhen || from?.visibleWhen) fail(where, `field ${field.name}: the generate oracle does not model visibleWhen`);
    if (from && !why(field) && why(from) && why(from) !== "readonly") fail(where, `field ${field.name}: the stored ${from.name} is ${why(from)} for ${actorName}; a generator over a hidden or masked input is not modelled (D81 item 4: only values the actor may see)`);
  }
  const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const prefix = `${form.endpoint}/generate/`;
  const db = new DatabaseSync(":memory:");
  db.exec(readText(join(dir, "seed.sql")));
  const seen = new Set();
  for (const step of request.steps) {
    const path = pathOf(step.url);
    if (step.method !== "POST" || !path.startsWith(prefix)) continue;
    const blankCall = step.body?.values && Object.keys(step.body.values).length === 0;
    const answer = answers.get(step.id);
    if (!answer) continue;
    if (!step.body || !("key" in step.body)) {
      fail(where, `step ${step.id}: a generate step sends the record key; case forms are edit forms (D81 item 2, D70 item 4)`);
      continue;
    }
    const name = decodeURIComponent(path.slice(prefix.length));
    const field = fieldOf(name);
    const expect = (ok, what, tag) => {
      if (!ok) fail(where, `step ${step.id}: generate of ${JSON.stringify(name)} answers ${what} to ${actorName}, is ${answer.status} (D81)`);
      seen.add(tag);
    };
    const bare = answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined;
    const record = recordOf(db, input, actor, step.body.key);
    if (!sendsXitekit(step)) {
      expect(answer.status === 400, "400 first (D24)", record.row && !record.inScope ? "400-outside" : "400");
      continue;
    }
    if (!record.inScope) {
      expect(answer.status === 404 && bare, "a bare 404 (record outside the scope or unknown, before the ability)", record.row ? "404-scope" : "404-unknown");
      if (blankCall && answer.status === 404) seen.add("blank-refused-first");
      continue;
    }
    if (!has(form.save)) {
      expect(answer.status === 403 && bare, `a bare 403 (no ${form.save})`, "403");
      continue;
    }
    if (blankCall && (!field?.generator || why(field))) seen.add("blank-refused-first");
    if (!field?.generator || why(field)) {
      expect(answer.status === 404 && bare, `a bare 404 (${!field ? "unknown field" : !field.generator ? "no generator" : `a ${why(field)} field the save would not write`}, D81 item 4)`, !field ? "404-unknown-field" : !field.generator ? "404-no-generator" : `404-${why(field)}`);
      continue;
    }
    const from = fieldOf(field.generator.from);
    const sent = !why(from);
    const source = sent ? step.body.values?.[from.name] : record.row[from.name];
    if (sent && (source === undefined || source === null || (typeof source === "string" && source.trim() === ""))) {
      // D81 item 3, D146: an input the generator needs but did not get is a 422 under that input, as a save would key it.
      const want = { errors: { [from.name]: [EN["form.validation.required"].replace("{attribute}", () => from.label)] } };
      expect(answer.status === 422 && answer.schema === VALIDATION_ERROR && answer.ignore === undefined && canonical(answer.body) === canonical(want), `422 ${JSON.stringify(want)} (the missing input, D81 item 3)`, "422-input");
      continue;
    }
    if (typeof source !== "string" || slug(source) === "") {
      fail(where, `step ${step.id}: the generate oracle needs a ${sent ? "sent" : "stored"} ${from.name} string with letters or digits`);
      continue;
    }
    // D146: a uniqueness suffix counts only rows inside the actor's scope, the record itself left out (D81 item 4).
    const suffixed = (rows) => {
      const taken = new Set(rows.filter((r) => String(r[input.resource.key]) !== String(record.row[input.resource.key])).map((r) => r[field.name]));
      let value = slug(source);
      for (let n = 2; taken.has(value); n += 1) value = `${slug(source)}-${n}`;
      return value;
    };
    const want = { value: field.generator.unique ? suffixed(scopedRows(db, input, actor)) : slug(source) };
    if (field.generator.unique) {
      const unscoped = suffixed(scopedRows(db, { ...input, scope: undefined }, actor));
      if (want.value !== slug(source)) seen.add("200-suffix");
      if (unscoped !== want.value) seen.add(want.value === slug(source) ? "200-base-hidden" : "200-suffix-scoped");
      if (unscoped !== want.value && sent) sentScoped.add(dir);
      if (record.row[field.name] === slug(source)) seen.add("200-self");
    }
    const cache = Object.entries(answer.headers ?? {}).find(([h]) => h.toLowerCase() === "cache-control")?.[1];
    expect(answer.status === 200 && answer.schema === "form.schema.json#/$defs/generateResponse" && answer.ignore === undefined && canonical(answer.body) === canonical(want) && cache === "no-store", `200 ${JSON.stringify(want)} with Cache-Control: no-store (from the ${sent ? "sent" : "stored"} ${from.name}, D81 items 3, 4)`, sent ? "200-sent" : "200-stored");
  }
  db.close();
  const bypass = Boolean(input.scope?.bypass && has(input.scope.bypass));
  const need = ["404-unknown", ...(bypass ? ["400"] : ["404-scope", "400-outside"])];
  if (!has(form.save)) need.push("403");
  else {
    need.push("404-unknown-field", "404-no-generator");
    for (const field of generated) {
      if (why(field)) need.push(`404-${why(field)}`);
      else need.push(why(fieldOf(field.generator.from)) ? "200-stored" : "200-sent", ...(why(fieldOf(field.generator.from)) ? [] : ["422-input"]), ...(field.generator.unique ? ["200-suffix", "200-self", ...(bypass ? [] : ["200-suffix-scoped", "200-base-hidden"])] : []));
    }
  }
  if (manifest?.id === "access/generate-scope" && !bypass && has(form.save)) need.push("blank-refused-first");
  const missing = [...new Set(need)].filter((k) => !seen.has(k));
  if (missing.length > 0) fail(where, `the generate case pins every outcome for ${actorName}; missing ${JSON.stringify(missing)} (D81, D146)`);
  if (manifest?.id === "access/generate-scope" && actorName === manifest.actors.at(-1) && !sentScoped.has(dir)) fail(where, "an actor without the bypass sends the generator input and meets a suffix a hidden row would have moved (D146)");
}

const UPLOAD_KINDS = { png: "image/png", text: "text/plain", "svg-script": "image/svg+xml", html: "text/html" };
/**
 * D69, D128: `POST {endpoint}/upload/{name}` answers 400 first, 404 for an unknown or hidden field,
 * 403 without `save` or for a readonly field, 422 under the name for a detected type outside
 * `accept`, else 201 `{token, name, mime, size}` with no-store. A save attaches a token only once,
 * in the login session that uploaded it; every other token gets the same catalogued 422.
 */
function lintUpload(where, dir, input, request, actorName, actor, protocol, manifest) {
  const form = input.form;
  const files = (form?.fields ?? []).filter((f) => f.type === "file");
  if (manifest?.id === "access/upload-token" && (files.length === 0 || !input.resource)) fail(where, "the required case access/upload-token declares a form with a file field and a resource (D128)");
  if (files.length === 0) return;
  // D154: the required case declares every cap and value shape it pins.
  if (manifest?.id === "access/upload-token") {
    const list = files.find((f) => f.multiple);
    if (!form.twin || !files.some((f) => f.maxSize) || !files.some((f) => f.see) || !list?.maxFiles || !list?.maxPending || !list?.stored) fail(where, "the required case access/upload-token declares a twin form, a maxSize, a hidden file field and a multiple file field with maxFiles, maxPending and stored media (D154)");
  }
  for (const f of files) {
    if ((f.maxFiles || f.stored) && !f.multiple) fail(where, `field ${f.name}: maxFiles and stored belong to a multiple file field (D154)`);
  }
  for (const f of form.fields ?? []) {
    const keys = ["maxSize", "maxFiles", "maxPending", "stored", ...(f.type === "select" ? [] : ["multiple"])].filter((k) => f[k] !== undefined);
    if (f.type !== "file" && keys.length > 0) fail(where, `field ${f.name}: ${keys.join(", ")} belong to a file field (D154)`);
  }
  if (form.twin === form.endpoint) fail(where, "form twin is another form's endpoint, not this form's (D154)");
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const fieldOf = (name) => (form.fields ?? []).find((f) => f.name === name);
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const uploadPrefixes = [[`${form.endpoint}/upload/`, "own"], ...(form.twin ? [[`${form.twin}/upload/`, "twin"]] : [])];
  const savePrefix = `${form.endpoint}/`;
  const cache = (answer) => Object.entries(answer.headers ?? {}).find(([h]) => h.toLowerCase() === "cache-control")?.[1];
  const bare = (answer) => answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined;
  const errorKeys = (answer) => (answer.status === 422 && answer.schema === VALIDATION_ERROR ? Object.keys(answer.body?.errors ?? {}) : []);
  const onlyKey = (answer, key) => {
    const keys = errorKeys(answer);
    return keys.length === 1 && keys[0] === key && (answer.ignore ?? []).every((p) => p === `/errors/${key}/0`);
  };
  const db = new DatabaseSync(":memory:");
  db.exec(readText(join(dir, "seed.sql")));
  // D154: a stored media row by id, from the field's `stored` table (a `field` column names the field).
  const storedRow = (f, id) => {
    try {
      return db.prepare(`SELECT "${f.stored.foreignKey}" AS owner, field FROM "${f.stored.table}" WHERE id = ?`).get(/^\d+$/.test(String(id)) ? Number(id) : id);
    } catch {
      fail(where, `field ${f.name}: stored names a seed table with id, ${f.stored.foreignKey} and field columns (D154)`);
      return undefined;
    }
  };
  const issued = new Map();
  const consumed = new Set();
  const seen = new Set();
  // D154: tokens sent to a hidden field or in a refused list, later attached (so neither consumed them).
  const keptVars = new Map();
  const holding = new Set();
  const freed = new Set();
  // D154: pending (issued, not yet attached) uploads per actor and login session, form and field.
  const pending = new Map();
  const slot = (sessionKey, formName, field) => `${sessionKey}|${formName}|${field}`;
  const capped = new Set();
  // D151: tokens refused to the running actor as another actor's, and that actor's own use of them afterwards.
  const refusedPeer = peerOwnTracker();
  const peerRefusedKeys = new Set();
  let session = 0;
  for (const step of request.steps) {
    if (step.restart) session += 1;
    const answer = answers.get(step.id);
    if (!answer) continue;
    const path = pathOf(step.url);
    const me = stepActor(step, actor);
    const has = (ability) => !ability || (me.abilities ?? []).includes(ability);
    const who = step.as ?? actorName;
    const expect = (ok, what, tag) => {
      if (!ok) fail(where, `step ${step.id}: answers ${what} to ${who}, is ${answer.status} (D69, D128, D154)`);
      if (!step.as) seen.add(tag);
    };
    const upload = step.method === "POST" ? uploadPrefixes.find(([prefix]) => path.startsWith(prefix)) : undefined;
    if (upload) {
      const [uploadPrefix, formName] = upload;
      const name = decodeURIComponent(path.slice(uploadPrefix.length));
      const field = fieldOf(name);
      if (!sendsXitekit(step)) {
        expect(answer.status === 400, "400 first (D24)", "upload-400");
        continue;
      }
      if (!field || field.type !== "file" || !has(field.see)) {
        expect(answer.status === 404 && bare(answer), "a bare 404 (unknown or hidden field, D69 item 2)", "upload-404");
        if (field?.type === "file" && !step.as) seen.add("upload-404-hidden");
        continue;
      }
      if (!has(form.save) || !has(field.update)) {
        expect(answer.status === 403 && bare(answer), `a bare 403 (${has(form.save) ? "readonly field" : `no ${form.save}`}, D69 item 2)`, "upload-403");
        continue;
      }
      const parts = step.multipart?.parts ?? [];
      if (parts.length !== 1 || parts[0].name !== "file") {
        fail(where, `step ${step.id}: the upload oracle models one part named file (D69 item 1)`);
        continue;
      }
      const [part] = parts;
      const detected = UPLOAD_KINDS[part.kind];
      const accepted = (field.accept ?? ["*/*"]).some((a) => a === detected || a === "*/*" || (a.endsWith("/*") && detected.startsWith(a.slice(0, -1))));
      const size = part.size ?? { png: 70, text: 23, "svg-script": 72, html: 41 }[part.kind];
      const tooLarge = field.maxSize !== undefined && size > field.maxSize;
      const place = slot(sessionOf(step, session), formName, name);
      const full = field.maxPending !== undefined && (pending.get(place) ?? 0) >= field.maxPending;
      if ([!accepted, tooLarge, full].filter(Boolean).length > 1) {
        fail(where, `step ${step.id}: a refused upload has one cause: the type, the size or the pending cap (D154)`);
        continue;
      }
      if (!accepted) {
        expect(onlyKey(answer, name), `422 under ${name} (detected ${detected} is outside accept, D69 item 3)`, "upload-422-type");
        continue;
      }
      if (tooLarge) {
        expect(onlyKey(answer, name), `422 under ${name} (${size} bytes is over maxSize ${field.maxSize}, D69 item 3, D154)`, "upload-422-size");
        continue;
      }
      if (full) {
        expect((answer.status === 429 && answer.capture === undefined) || onlyKey(answer, name), `429 or 422 under ${name} (${field.maxPending} uploads already wait for a save, D69 item 3, D154)`, "upload-cap");
        if (!step.as) {
          capped.add(place);
          if (holding.has(place)) seen.add("upload-cap-held");
          if (freed.has(place)) seen.add("upload-cap-refilled");
        }
        continue;
      }
      const want = { token: answer.body?.token, name: part.filename, mime: detected, size };
      const captures = Object.entries(answer.capture ?? {}).filter(([, from]) => from === "/token");
      expect(answer.status === 201 && answer.schema === "upload.schema.json" && canonical(answer.body) === canonical(want) && canonical(answer.ignore ?? []) === canonical(["/token"]) && cache(answer) === "no-store" && captures.length === 1, `201 ${JSON.stringify({ ...want, token: "…" })} with /token ignored and captured, and Cache-Control: no-store (D128)`, "upload-201");
      if (capped.has(place) && !step.as) {
        seen.add("upload-cap-freed");
        freed.add(place);
      }
      if (field.maxSize !== undefined && size === field.maxSize && !step.as) seen.add("upload-at-limit");
      for (const [var_] of captures) {
        issued.set(var_, { session: sessionOf(step, session), field: name, form: formName, place });
        consumed.delete(var_);
        pending.set(place, (pending.get(place) ?? 0) + 1);
      }
      continue;
    }
    const saving = (step.method === "PUT" && path.startsWith(savePrefix) && !path.slice(savePrefix.length).includes("/")) || (step.method === "POST" && path === form.endpoint);
    if (!saving) continue;
    const sent = files.filter((f) => step.body?.values && Object.hasOwn(step.body.values, f.name));
    if (sent.length === 0) continue;
    if (sent.length > 1) {
      fail(where, `step ${step.id}: a save sends one file field, so each outcome has one cause (D154)`);
      continue;
    }
    const [field] = sent;
    const sentValue = step.body.values[field.name];
    if (!field.multiple && sentValue === null) continue;
    if (!field.multiple && !(sentValue && typeof sentValue === "object" && !Array.isArray(sentValue) && Object.keys(sentValue).length === 1 && typeof sentValue.token === "string")) {
      fail(where, `step ${step.id}: a single file value in a case is null or {token} (a kept {id} is not judged yet, D154)`);
      continue;
    }
    if (step.as && field.multiple) {
      fail(where, `step ${step.id}: the list oracle runs as the case's own actor (D154)`);
      continue;
    }
    if (!sendsXitekit(step)) {
      expect(answer.status === 400, "400 first (D24)", "save-400");
      continue;
    }
    const key = step.method === "PUT" ? decodeURIComponent(path.slice(savePrefix.length)) : undefined;
    const record = key === undefined ? { inScope: true } : recordOf(db, input, me, /^\d+$/.test(key) ? Number(key) : key);
    if (!record.inScope) continue;
    if (!has(form.save)) {
      expect(answer.status === 403 && bare(answer), `a bare 403 (no ${form.save})`, "save-403");
      continue;
    }
    const saved = answer.status === 200 && answer.schema === "form.schema.json#/$defs/saveResponse";
    const varOf = (token) => /^\{\{([a-z][a-zA-Z0-9]*)\}\}$/.exec(token)?.[1];
    if (!has(field.see) || !has(field.update)) {
      const hidden = !has(field.see);
      const live = !field.multiple && varOf(sentValue.token) && issued.has(varOf(sentValue.token)) && !consumed.has(varOf(sentValue.token)) && !bindingCause(issued.get(varOf(sentValue.token)).session, step, session);
      expect(saved, `200 with the file value ignored (${hidden ? "hidden" : "readonly"} field, D69 item 10)`, hidden ? (live ? "save-hidden" : "save-hidden-dead") : "save-ignored");
      if (hidden && live && !step.as) keptVars.set(varOf(sentValue.token), "hidden-token-kept");
      if (hidden && !step.as) seen.add("save-hidden-any");
      continue;
    }
    const causeOf = (token) => {
      const var_ = varOf(token);
      if (!var_ || !issued.has(var_)) return /^[A-Za-z0-9._~-]{22,256}$/.test(token) ? "forged" : "malformed";
      if (consumed.has(var_)) return "reused";
      const binding = bindingCause(issued.get(var_).session, step, session);
      if (binding) return binding;
      if (issued.get(var_).form !== "own") return "form";
      return issued.get(var_).field !== field.name ? "field" : undefined;
    };
    const attach = (vars) => {
      for (const v of vars) {
        if (keptVars.has(v) && !step.as) seen.add(keptVars.get(v));
        consumed.add(v);
        const place = issued.get(v).place;
        pending.set(place, Math.max(0, (pending.get(place) ?? 0) - 1));
        holding.delete(place);
      }
    };
    const message = EN["form.validation.upload_invalid"];
    if (field.multiple) {
      // D154: a list value is refused per list under <name> and per item under <name>.<index>; one cause per refused step.
      const value = sentValue;
      const problems = [];
      if (!Array.isArray(value)) problems.push([field.name, value === null ? "null" : "not-list"]);
      else {
        if (field.maxFiles !== undefined && value.length > field.maxFiles) problems.push([field.name, "too-many"]);
        const ids = value.map((item) => (item && typeof item === "object" && !Array.isArray(item) ? (typeof item.token === "string" ? `t:${item.token}` : `i:${String(item.id)}`) : canonical(item)));
        if (new Set(ids).size !== ids.length) problems.push([field.name, "repeated"]);
        value.forEach((item, i) => {
          const at = `${field.name}.${i}`;
          if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).length !== 1) problems.push([at, "item"]);
          else if (Object.hasOwn(item, "id")) {
            if (!field.stored) fail(where, `step ${step.id}: a kept {id} item needs the field's stored media declared (D154)`);
            const row = field.stored ? storedRow(field, item.id) : undefined;
            if (!row) problems.push([at, "unknown-id"]);
            else if (row.field !== field.name) problems.push([at, "foreign-field"]);
            else if (String(row.owner) !== String(key)) problems.push([at, "foreign-id"]);
          } else if (typeof item.token !== "string") problems.push([at, "item"]);
          else {
            const cause = causeOf(item.token);
            if (cause) problems.push([at, cause]);
          }
        });
      }
      if (problems.length === 0) {
        const vars = value.filter((item) => typeof item.token === "string").map((item) => varOf(item.token));
        attach(vars);
        expect(saved, "200 (every item kept or attached, D69 item 6)", vars.length > 0 ? "list-attached" : "list-kept-only");
        if (value.some((item) => Object.hasOwn(item, "id"))) seen.add("list-kept");
        continue;
      }
      // D154: a refused list keeps its live tokens unconsumed and its places held.
      for (const item of (Array.isArray(value) ? value : []).filter((item) => item && typeof item.token === "string")) {
        const v = varOf(item.token);
        if (v && issued.has(v) && !consumed.has(v) && !bindingCause(issued.get(v).session, step, session) && issued.get(v).form === "own" && issued.get(v).field === field.name) {
          keptVars.set(v, "list-refused-kept");
          if ((pending.get(issued.get(v).place) ?? 0) >= (field.maxPending ?? Infinity)) holding.add(issued.get(v).place);
        }
      }
      if (problems.length > 1) {
        fail(where, `step ${step.id}: a refused list value has one cause, has ${JSON.stringify(problems)} (D154)`);
        continue;
      }
      const [[at, cause]] = problems;
      const tokenCause = !["null", "not-list", "too-many", "repeated", "item", "unknown-id", "foreign-id", "foreign-field"].includes(cause);
      if (tokenCause) expect(answer.status === 422 && answer.schema === VALIDATION_ERROR && answer.ignore === undefined && canonical(answer.body) === canonical({ errors: { [at]: [message] } }), `422 {errors: {${at}: [form.validation.upload_invalid]}} (a ${cause} token, D69 item 8, D128, D154)`, `list-422-${cause}`);
      else expect(onlyKey(answer, at), `422 under ${at} only (${cause}, D69 items 6 and 8, D154)`, `list-${cause}`);
      continue;
    }
    const token = sentValue.token;
    const var_ = varOf(token);
    const cause = causeOf(token);
    if (cause === "form" && issued.get(var_).field !== field.name) fail(where, `step ${step.id}: the twin form's token is presented unused, in its login session and for its own field, so the form is the only cause (D154)`);
    if (!cause && step.as && field.see && !(actor.abilities ?? []).includes(field.see)) seen.add("hidden-peer-own");
    if (cause === "peer" && (consumed.has(var_) || issued.get(var_).field !== field.name || issued.get(var_).form !== "own")) fail(where, `step ${step.id}: another actor's token is presented unused and for its own field, so the actor is the only cause (D151)`);
    if (step.as && cause && cause !== "peer") fail(where, `step ${step.id}: a step as another actor uses only that actor's own live token (D151)`);
    if (!cause) {
      attach([var_]);
      if (step.as) refusedPeer.own(var_);
      expect(saved, "200 (the first save attaches its token, D69 item 5)", "save-attached");
      continue;
    }
    if (cause === "peer" && !step.as) {
      refusedPeer.refuse(var_);
      if (key !== undefined) peerRefusedKeys.add(key);
    }
    expect(answer.status === 422 && answer.schema === VALIDATION_ERROR && answer.ignore === undefined && canonical(answer.body) === canonical({ errors: { [field.name]: [message] } }), `422 {errors: {${field.name}: [form.validation.upload_invalid]}} (a ${cause} token, D69 item 8, D128)`, `save-422-${cause}`);
  }
  if (refusedPeer.ok()) seen.add("peer-own");
  // D151: a save refused for another actor's token writes nothing: its record keeps the seed's lock in effects.db.
  const lock = input.resource?.updatedAt;
  for (const key of peerRefusedKeys) {
    const seedRow = lock ? db.prepare(`SELECT * FROM "${input.resource.table}" WHERE "${input.resource.key}" = ?`).get(/^\d+$/.test(key) ? Number(key) : key) : undefined;
    const row = (protocol.effects?.db?.[input.resource?.table] ?? []).find((r) => String(r[input.resource.key]) === key);
    const wrote = request.steps.some((s) => !s.as && answers.get(s.id)?.status === 200 && pathOf(s.url) === `${savePrefix}${key}`);
    if (!lock || !seedRow || wrote || row?.[lock] !== seedRow[lock]) fail(where, `record ${key}, saved with another actor's token, is one ${actorName} never wrote and effects.db pins its ${lock ?? "lock"} column at the seed's value, so the refused save is seen writing nothing (D151)`);
  }
  db.close();
  const need = ["upload-400", "upload-404"];
  const writable = (f) => has(form.save) && has(f.see) && has(f.update);
  const writer = files.some(writable);
  const hiddenFiles = files.filter((f) => !has(f.see));
  if (hiddenFiles.length > 0) need.push("upload-404-hidden");
  if (manifest?.id === "access/upload-token" && writer && hiddenFiles.length === 0) fail(where, `the required case access/upload-token has a file field hidden from ${actorName} (D154)`);
  if (!has(form.save)) need.push("upload-403", "save-403");
  else if (!writer) need.push(...(files.some((f) => has(f.see)) ? ["upload-403", "save-ignored"] : []), ...(hiddenFiles.length > 0 ? ["save-hidden-any"] : []));
  else {
    need.push("upload-201", "upload-422-type", "save-attached", "save-422-reused", "save-422-forged", "save-422-malformed", "save-422-session", ...(manifest?.id === "access/upload-token" ? ["save-422-peer", "peer-own"] : []));
    // D154: the caps, the twin form, a hidden file field and list values, as far as the case declares them.
    if (files.some((f) => writable(f) && f.maxSize)) need.push("upload-422-size");
    if (form.twin) need.push("save-422-form");
    if (files.some((f) => writable(f) && f.maxSize)) need.push("upload-at-limit");
    if (hiddenFiles.length > 0) need.push("save-hidden", "hidden-token-kept", ...(manifest?.id === "access/upload-token" ? ["hidden-peer-own"] : []));
    for (const f of files.filter((f) => writable(f) && f.multiple)) {
      need.push("list-attached", "list-null", "list-repeated", "list-422-forged", "list-422-field", "list-422-reused", "list-item", "list-refused-kept");
      if (f.maxFiles) need.push("list-too-many");
      if (f.stored) need.push("list-kept", "list-foreign-id", "list-foreign-field", "list-unknown-id");
      if (f.maxPending) need.push("upload-cap", "upload-cap-held", "upload-cap-freed", "upload-cap-refilled");
    }
  }
  const missing = [...new Set(need)].filter((k) => !seen.has(k));
  if (missing.length > 0) fail(where, `the upload case pins every outcome for ${actorName}; missing ${JSON.stringify(missing)} (D128, D154)`);
}

/** D67: an update of a record whose resource has an optimistic-lock column sends the lock it loaded; a save without it is never an unlocked write. */
function lintSaveLock(where, input, request, actorName, protocol) {
  const endpoint = input.form?.endpoint;
  if (!endpoint || !input.resource?.updatedAt) return;
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  for (const step of request.steps) {
    const path = pathOf(step.url);
    if (step.method !== "PUT" || !path.startsWith(`${endpoint}/`) || path.slice(endpoint.length + 1).includes("/")) continue;
    if (typeof step.body?.updatedAt !== "string" && typeof step.body?.version !== "string" && answers.get(step.id)?.status === 200) fail(where, `step ${step.id}: an update without updatedAt or version answers 200 to ${actorName}; a save without its lock is never an unlocked write (D67 item 2)`);
  }
}

const mediaSeen = new Map();
/** D220: the Range shapes answered apart from one written range. */
const D220_SHAPES = ["suffix", "open", "multi", "if-range"];
/** D220: a range set of two or more well-formed ranges, spaces allowed around the commas. */
const MULTI_RANGE = /^bytes=\s*([0-9]{1,6}-[0-9]{0,6}|-[0-9]{1,6})(\s*,\s*([0-9]{1,6}-[0-9]{0,6}|-[0-9]{1,6}))+$/;
/**
 * D220, D221: a media step's Range is one of the modelled forms (one range, a suffix, an
 * open-ended range or a set of ranges), and an If-Range pairs a quoted entity tag with one range
 * `bytes=<start>-<end>`, so a malformed header ignored by the server never counts for an outcome.
 */
function rangeWellFormed(step) {
  const header = headerOf(step, "Range") ?? "";
  const ifRange = headerOf(step, "If-Range");
  if (ifRange !== undefined) return /^"[^"]+"$/.test(ifRange) && /^bytes=[0-9]{1,6}-[0-9]{1,6}$/.test(header);
  return /^bytes=([0-9]{1,6}-[0-9]{0,6}|-[0-9]{1,6})$/.test(header) || MULTI_RANGE.test(header);
}
/**
 * D220: the one byte range a `Range` header asks of a `size`-byte file: `bytes=<start>-<end>`
 * as written (D214, D216, D218), a suffix `bytes=-<n>` as the last n bytes (the whole file when n
 * is larger), an open-ended `bytes=<start>-` with a start inside the file as start to the last byte.
 */
function askedRange(header, size) {
  let m = /^bytes=([0-9]{1,6})-([0-9]{1,6})$/.exec(header ?? "");
  if (m) return { start: Number(m[1]), end: Number(m[2]), shape: "plain" };
  m = /^bytes=-([0-9]{1,6})$/.exec(header ?? "");
  if (m && Number(m[1]) > 0) return { start: Math.max(size - Number(m[1]), 0), end: size - 1, shape: "suffix" };
  m = /^bytes=([0-9]{1,6})-$/.exec(header ?? "");
  if (m && Number(m[1]) < size) return { start: Number(m[1]), end: size - 1, shape: "open" };
  return null;
}
/** D220: the tag of a ranged step whose shape answers apart: If-Range, a multi-range, a suffix or an open-ended range. */
function rangeShape(step) {
  const header = headerOf(step, "Range") ?? "";
  if (headerOf(step, "If-Range") !== undefined) return "if-range";
  if (MULTI_RANGE.test(header)) return "multi";
  if (/^bytes=-[0-9]{1,6}$/.test(header)) return "suffix";
  if (/^bytes=[0-9]{1,6}-$/.test(header)) return "open";
  return null;
}
const INLINE_MEDIA = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
const MEDIA_CSP = "sandbox; default-src 'none'";
/**
 * D130: `GET <media.url>` serves a stored file only when its record is inside the actor's scope
 * and the actor holds `see`; every other id is the same bare 404. A served file is the stored
 * bytes with its stored type, `no-store` and `nosniff`, and anything but a raster image is an
 * attachment.
 */
function lintMedia(where, dir, input, request, actorName, actor, protocol, manifest) {
  const media = input.media;
  if (manifest?.id === "access/media-access" && (manifest.subject !== "media" || !media || !input.scope?.where?.length)) fail(where, "the media case has subject media and declares media and a scope (D130)");
  const mediaPayload = (manifest?.subject === "table" && (input.table?.columns ?? []).some((c) => c.type === "media")) || (manifest?.subject === "detail" && (input.detail?.blocks ?? []).some((b) => b.type === "media"));
  if (media && !media.signed && manifest?.subject !== "media" && !mediaPayload) fail(where, "input.json media belongs to subject \"media\", or to a table case with a media column or a detail case with a media block (D130, D165)");
  for (const answer of protocol.steps) {
    const rangedFile = answer.file?.range !== undefined;
    // D216: a range starting at or past the file's size is unsatisfiable: [200, 416] instead of [200, 206].
    // D218: a reversed range (start after end) is invalid: [200, 416] as well.
    const pastEnd = rangedFile && (answer.file.range.start >= SYNTHETIC_SIZES[answer.file.kind] || answer.file.range.start > answer.file.range.end);
    const rangeStatuses = pastEnd ? PAST_END_STATUSES : RANGE_STATUSES;
    if (answer.file && ((rangedFile ? canonical(answer.statusIn ?? []) !== canonical(rangeStatuses) || answer.status !== undefined : answer.status !== 200) || answer.body !== undefined || answer.bodyFile !== undefined || answer.schema !== undefined)) fail(where, `step ${answer.id}: file is only on a 200 step, or with range on a step with statusIn ${JSON.stringify(RANGE_STATUSES)} (D214), ${JSON.stringify(PAST_END_STATUSES)} for a range past the end (D216) or reversed (D218), without body, bodyFile or schema (D130)`);
    if ((answer.statusIn ?? []).includes(206) && !rangedFile) fail(where, `step ${answer.id}: 206 is only a served range of a media file, with file.range (D214)`);
    if ((answer.statusIn ?? []).includes(416) && !pastEnd) fail(where, `step ${answer.id}: 416 is only a served range past the end of a media file or reversed, with file.range (D216, D218)`);
    if (!rangedFile) continue;
    // D214: the range is the one the step asks for, inside the synthetic file; Content-Range follows from it, so headers never pin it.
    const step = request.steps.find((st) => st.id === answer.id);
    const { start, end } = answer.file.range;
    const want = step ? askedRange(headerOf(step, "Range"), SYNTHETIC_SIZES[answer.file.kind]) : null;
    if (step?.method !== "GET" || !want || want.start !== start || want.end !== end || headerOf(step, "If-Range") !== undefined) fail(where, `step ${answer.id}: file.range is the range of the step's Range header bytes=<start>-<end> on a GET (D214; past the end, D216; reversed or ending past the end, D218), the last bytes of a suffix or start to the last byte of an open-ended range, and never with If-Range (D220)`);
    if (Object.keys(answer.headers ?? {}).some((h) => h.toLowerCase() === "content-range") || Object.keys(answer.headersLike ?? {}).some((h) => h.toLowerCase() === "content-range")) fail(where, `step ${answer.id}: a served range does not list Content-Range: the runner derives it from file.range and the answered status (D214)`);
  }
  if (!media || media.signed || mediaPayload) return;
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const [head, tail] = media.url.split("{id}");
  const db = new DatabaseSync(":memory:");
  db.exec(readText(join(dir, "seed.sql")));
  const rows = db.prepare(`SELECT * FROM "${media.table}"`).all();
  for (const row of rows) {
    if (row.mime !== UPLOAD_KINDS[row.kind]) fail(where, `media ${row.id}: mime ${row.mime} is not the type detected from kind ${row.kind} (D69 item 3, D130)`);
    if (!/^[\x20-\x21\x23-\x5B\x5D-\x7E]+$/.test(String(row.name))) fail(where, `media ${row.id}: name is printable ASCII without " or \\ (D130)`);
  }
  const seen = new Set();
  for (const step of request.steps) {
    const path = pathOf(step.url);
    const answer = answers.get(step.id);
    if (!answer || !["GET", "HEAD"].includes(step.method) || !path.startsWith(head)) continue;
    let id = "";
    try {
      if (path.endsWith(tail)) id = decodeURIComponent(path.slice(head.length, path.length - tail.length));
    } catch {
      id = "";
    }
    if (id === "" || id.includes("/") || step.url !== path) {
      fail(where, `step ${step.id}: a media step is ${media.url} with one id segment and no query (D130)`);
      continue;
    }
    if (sendsXitekit(step)) fail(where, `step ${step.id}: a media step sets headers without X-Xitekit, as an <img> or a download link does (D130)`);
    const row = rows.find((r) => String(r.id) === id);
    const record = row ? recordOf(db, input, actor, row[media.foreignKey]) : undefined;
    const expect = (ok, what, tag) => {
      if (!ok) fail(where, `step ${step.id}: media ${id} answers ${what} to ${actorName}, is ${answer.status} (D130, D176)`);
      seen.add(tag);
    };
    // D176: a refusal of the media endpoint is bare and pins exactly Cache-Control: no-store, as a signed URL's (D134).
    // D214: a refused Range also pins Content-Range absent, so the refusal never tells the file's size.
    const refusalHeaders = Object.fromEntries(Object.entries(answer.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const refusalWanted = headerOf(step, "Range") !== undefined ? { "cache-control": "no-store", "content-range": null } : { "cache-control": "no-store" };
    const bare = answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined && answer.file === undefined && answer.statusIn === undefined && answer.headersLike === undefined && canonical(refusalHeaders) === canonical(refusalWanted);
    const bareServed = answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined && answer.file === undefined;
    // D164: HEAD runs the same checks and sends the same headers without the file; a Range never skips a check.
    const headOnly = step.method === "HEAD";
    const ranged = headerOf(step, "Range") !== undefined;
    if (headOnly && ranged) fail(where, `step ${step.id}: HEAD or Range, not both, so each method is seen on its own (D164)`);
    if (ranged && !rangeWellFormed(step)) fail(where, `step ${step.id}: a Range is one range, a suffix, an open-ended range or a set of ranges, and If-Range a quoted entity tag with one range bytes=<start>-<end> (D220)`);
    if (step.anonymous && row && record.inScope && has(media.see)) {
      expect(answer.status === 404 && bare, "a bare 404 with exactly Cache-Control: no-store without a session, as for an unknown id (D164, D176), and Content-Range absent on a Range (D214)", headOnly ? "head-404-anonymous" : ranged ? "range-404-anonymous" : "404-anonymous");
      continue;
    }
    if (!row || !record.inScope || !has(media.see)) {
      if (step.anonymous) {
        // D164: without a session the refusal has two causes, so it pins none of the signed-in outcomes.
        if (answer.status !== 404 || !bare) fail(where, `step ${step.id}: media ${id} answers a bare 404 with exactly Cache-Control: no-store without a session to ${actorName}, and Content-Range absent on a Range (D214), is ${answer.status} (D164, D176)`);
        continue;
      }
      // A HEAD or Range refusal pins its own method, never stands in for the GET outcome.
      const cause = !row ? "unknown" : !record.inScope ? "scope" : "see";
      // D216: a range past the end of the file refused like any other, never 416 with the size; it counts only for itself.
      const pastAsked = ranged && /^bytes=([0-9]{1,6})-([0-9]{1,6})$/.exec(headerOf(step, "Range") ?? "");
      const refusedSize = row ? SYNTHETIC_SIZES[row.kind] : Math.max(...Object.values(SYNTHETIC_SIZES));
      const [askStart, askEnd] = pastAsked ? [Number(pastAsked[1]), Number(pastAsked[2])] : [NaN, NaN];
      // D218: a reversed range and one running past the end are refused the same way and count only for themselves.
      const shape = ranged ? rangeShape(step) : null;
      const pastRefused = shape ? `range-${shape}-404-${cause}` : !pastAsked ? null : askStart >= refusedSize ? (askStart <= askEnd ? `range-past-404-${cause}` : "range-reversed-past-404") : askStart > askEnd ? `range-reversed-404-${cause}` : askEnd >= refusedSize ? `range-tail-404-${cause}` : null;
      expect(answer.status === 404 && bare, "a bare 404 with exactly Cache-Control: no-store (unknown, outside the scope or without see: one answer, D176), and Content-Range absent on a Range (D214)", headOnly ? (row ? `head-404-${cause}` : "head-404") : pastRefused ?? (ranged ? "range-404" : `404-${cause}`));
      // D214: a signed-in Range refused for its own cause, so the range path is seen to check scope and see.
      // D220: an If-Range, multi-range, suffix or open-ended refusal counts only for its own shape.
      if (ranged && row && !pastRefused) seen.add(`range-404-${cause}`);
      continue;
    }
    const headers = Object.fromEntries(Object.entries(answer.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    if (ranged) {
      const size = SYNTHETIC_SIZES[row.kind];
      const shape = rangeShape(step);
      const servedHeaders = headers["content-type"] === row.mime && headers["x-content-type-options"] === "nosniff" && headers["cache-control"] === "no-store" && headers["content-security-policy"] === MEDIA_CSP && headers["cross-origin-resource-policy"] === "same-origin" && headers["access-control-allow-origin"] === null && (INLINE_MEDIA.has(row.mime) || headers["content-disposition"] === `attachment; filename="${row.name}"`);
      if (shape === "if-range" || shape === "multi") {
        // D220: no validator of a media answer can match an If-Range (no ETag or Last-Modified), and a media answer is single-part: the whole file, 200, no Content-Range.
        expect(servedHeaders && answer.status === 200 && answer.statusIn === undefined && answer.file?.kind === row.kind && answer.file.range === undefined && headers["content-range"] === null && (shape !== "if-range" || (headers.etag === null && headers["last-modified"] === null)) && answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined, `the D130 headers, 200 and the whole ${row.kind} file with Content-Range pinned absent${shape === "if-range" ? ", and ETag and Last-Modified pinned absent" : ""} (D220: ${shape === "if-range" ? "an If-Range never matches a media answer" : "a multi-range is answered with the whole file"})`, `range-${shape}-served`);
        continue;
      }
      if (shape === "suffix" || shape === "open") {
        // D220: a suffix or an open-ended range is one byte range: the whole file or the part up to the last byte.
        const want = askedRange(headerOf(step, "Range"), size);
        if (!want) {
          fail(where, `step ${step.id}: a served suffix range asks at least one byte and a served open-ended range starts inside the file; bytes=-0 and an open-ended range from the end on are not modelled (D220)`);
          continue;
        }
        const part = want && canonical(answer.statusIn ?? []) === canonical(RANGE_STATUSES) && answer.file?.kind === row.kind && answer.file.range?.start === want.start && answer.file.range?.end === want.end && headers["content-range"] === undefined;
        expect(servedHeaders && part && answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined, `the D130 headers, statusIn ${JSON.stringify(RANGE_STATUSES)} and file ${row.kind} with range ${want?.start}-${want?.end} (D220: ${shape === "suffix" ? "the last bytes of a suffix range" : "an open-ended range to the last byte"})`, `range-${shape}-served`);
        continue;
      }
      // D214: a served Range is the whole file (200, the Range ignored) or one byte range of it (206 with Content-Range), with the D130 headers either way.
      const asked = /^bytes=([0-9]{1,6})-([0-9]{1,6})$/.exec(headerOf(step, "Range"));
      const start = asked ? Number(asked[1]) : NaN;
      const end = asked ? Number(asked[2]) : NaN;
      // D218: reversed counts as such only with a start inside the file; one past it is the D216 shape.
      const reversed = asked && start > end && start < size;
      const past = asked && (start > end || start >= size);
      if (!asked) {
        fail(where, `step ${step.id}: a served Range is one range bytes=<start>-<end> (D214)`);
        continue;
      }
      const inlineRange = INLINE_MEDIA.has(row.mime);
      if (past) {
        // D216: unsatisfiable on a served id: the whole file (200) or 416 with Content-Range: bytes */<size>, never a part.
        const commonPast = headers["content-type"] === row.mime && headers["x-content-type-options"] === "nosniff" && headers["cache-control"] === "no-store" && headers["content-security-policy"] === MEDIA_CSP && headers["cross-origin-resource-policy"] === "same-origin" && headers["access-control-allow-origin"] === null && (inlineRange || headers["content-disposition"] === `attachment; filename="${row.name}"`);
        const whole = canonical(answer.statusIn ?? []) === canonical(PAST_END_STATUSES) && answer.file?.kind === row.kind && answer.file.range?.start === start && answer.file.range?.end === end && headers["content-range"] === undefined;
        expect(commonPast && whole && answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined, `the D130 headers, statusIn ${JSON.stringify(PAST_END_STATUSES)} and file ${row.kind} with range ${start}-${end}: 200 is the whole file, 416 no body with Content-Range: bytes */${size} (D216, D218)`, reversed ? "range-reversed-served" : "range-past-served");
        continue;
      }
      const common = headers["content-type"] === row.mime && headers["x-content-type-options"] === "nosniff" && headers["cache-control"] === "no-store" && headers["content-security-policy"] === MEDIA_CSP && headers["cross-origin-resource-policy"] === "same-origin" && headers["access-control-allow-origin"] === null && (inlineRange || headers["content-disposition"] === `attachment; filename="${row.name}"`);
      const part = canonical(answer.statusIn ?? []) === canonical(RANGE_STATUSES) && answer.file?.kind === row.kind && answer.file.range?.start === start && answer.file.range?.end === end && headers["content-range"] === undefined;
      expect(common && part && answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined, `the D130 headers, statusIn ${JSON.stringify(RANGE_STATUSES)} and file ${row.kind} with range ${start}-${end}: 200 is the whole file, 206 the part with Content-Range: bytes ${start}-${Math.min(end, size - 1)}/${size} (D218: an end past the file is its last byte)`, end >= size ? "range-tail-served" : inlineRange ? "range-served-inline" : "range-served-attachment");
      continue;
    }
    const inline = INLINE_MEDIA.has(row.mime);
    const disposition = inline ? true : headers["content-disposition"] === `attachment; filename="${row.name}"`;
    if (headOnly) seen.add("head-200");
    expect(answer.status === 200 && (headOnly ? bareServed : answer.file?.kind === row.kind) && headers["content-type"] === row.mime && headers["x-content-type-options"] === "nosniff" && headers["cache-control"] === "no-store" && headers["content-security-policy"] === MEDIA_CSP && headers["cross-origin-resource-policy"] === "same-origin" && headers["access-control-allow-origin"] === null && disposition, `200 with the stored ${row.kind} file, Content-Type ${row.mime}, nosniff, no-store, Content-Security-Policy: ${MEDIA_CSP}, Cross-Origin-Resource-Policy: same-origin, no Access-Control-Allow-Origin${inline ? "" : ` and Content-Disposition: attachment; filename="${row.name}"`}${headOnly ? ", and no body (HEAD, D164)" : ""}`, headOnly ? "head-200" : inline ? "200-inline" : "200-attachment");
  }
  db.close();
  const bypass = Boolean(input.scope?.bypass && has(input.scope.bypass));
  const need = ["404-unknown", ...(manifest?.id === "access/media-access" ? ["head-404", "range-404"] : [])];
  if (!has(media.see)) need.push("404-see");
  else need.push("200-inline", "200-attachment", ...(bypass ? [] : ["404-scope", ...(manifest?.id === "access/media-access" ? ["range-404-scope", "range-past-404-scope", "range-tail-404-scope", "range-reversed-404-scope", ...D220_SHAPES.map((x) => `range-${x}-404-scope`)] : [])]), ...(manifest?.id === "access/media-access" ? ["head-200", "404-anonymous", "range-404-anonymous", "range-served-inline", "range-served-attachment", "range-past-served", "range-tail-served", "range-reversed-served", ...D220_SHAPES.map((x) => `range-${x}-served`)] : []));
  if (manifest?.id === "access/media-access") need.push("range-past-404-unknown");
  const missing = need.filter((k) => !seen.has(k));
  if (missing.length > 0) fail(where, `the media case pins every outcome for ${actorName}; missing ${JSON.stringify(missing)} (D130)`);
  const caseSeen = mediaSeen.get(dir) ?? new Set();
  mediaSeen.set(dir, caseSeen);
  for (const tag of seen) caseSeen.add(tag);
  if (manifest?.id === "access/media-access" && actorName === manifest.actors.at(-1)) {
    const absent = ["404-unknown", "404-scope", "404-see", "200-inline", "200-attachment", "head-404-scope", "range-404-scope", "range-404-see", "range-past-404-scope", "range-past-404-see", "range-tail-404-see", "range-reversed-404-see", ...D220_SHAPES.map((x) => `range-${x}-404-see`)].filter((k) => !caseSeen.has(k));
    if (absent.length > 0) fail(where, `the media case pins every outcome across its actors; missing ${JSON.stringify(absent)} (D130, D164)`);
  }
}

/** D165: the media rows of one record as a media cell or block lists them. */
function mediaItems(db, media, key) {
  return db.prepare(`SELECT * FROM "${media.table}" WHERE "${media.foreignKey}" = ? ORDER BY id`).all(key).map((r) => ({ id: r.id, mime: r.mime, name: r.name, url: media.url.replace("{id}", String(r.id)) }));
}

const mediaCellsSeen = new Map();
/**
 * D165: a media column lists exactly the row's own media, each pointing at the checked endpoint,
 * and only to an actor holding both the column's `see` and `media.see`; otherwise the column is
 * absent from the table and its cells.
 */
function lintMediaCells(where, dir, input, actorName, actor, schema, rowsFiles, manifest) {
  const columns = (input.table?.columns ?? []).filter((c) => c.type === "media");
  if (manifest?.id === "access/media-cells" && (manifest.subject !== "table" || columns.length === 0 || !input.media || input.media.signed || !input.scope?.where?.length)) fail(where, "the media cells case has subject table, a media column, unsigned media and a scope (D165)");
  if (columns.length === 0) return;
  const media = input.media;
  // D210: signed media cells are checked with the other signed URLs (lintSignedMedia).
  if (media?.signed && media.field && columns.some((c) => c.name === media.field)) {
    if (manifest?.subject !== "table" || columns.some((c) => c.name !== media.field)) fail(where, "a signed table case has one media column, the one media.field names (D210)");
    return;
  }
  if (!media || media.signed) return fail(where, "a media column reads unsigned input.json media, or signed media naming it in media.field (D165, D210)");
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const seen = new Set();
  const db = new DatabaseSync(":memory:");
  db.exec(readText(join(dir, "seed.sql")));
  for (const column of columns) {
    const visible = has(column.see) && has(media.see);
    const listed = (schema?.columns ?? []).some((c) => c.name === column.name);
    if (listed !== visible) fail(where, `column ${column.name}: a media column is in the table exactly for actors holding its see and media.see; ${actorName} ${visible ? "holds both" : "lacks one"} (D165)`);
    // D165: either ability alone is not enough, so each absence is pinned with the other ability held.
    if (!visible && has(media.see)) seen.add("absent-column-see");
    if (!visible && has(column.see)) seen.add("absent-media-see");
    for (const [file, data] of rowsFiles) {
      for (const row of data.rows ?? []) {
        const cell = row.cells?.[column.name];
        if (!visible) {
          if (cell !== undefined) fail(`${where} + ${file}`, `row ${row.key}: no ${column.name} cell for ${actorName}, who lacks its see or media.see (D165)`);
          continue;
        }
        const want = mediaItems(db, media, row.key);
        if (!(want.length === 0 && cell === undefined) && canonical(cell) !== canonical({ media: want })) fail(`${where} + ${file}`, `row ${row.key}: the ${column.name} cell is ${JSON.stringify({ media: want })}: the row's own media in id order, each with the endpoint URL (D165)`);
        seen.add(want.length > 0 ? "cells" : "cells-empty");
      }
    }
  }
  db.close();
  const caseSeen = mediaCellsSeen.get(dir) ?? new Set();
  mediaCellsSeen.set(dir, caseSeen);
  for (const tag of seen) caseSeen.add(tag);
  if (manifest?.id === "access/media-cells" && actorName === manifest.actors.at(-1)) {
    const absent = ["cells", "cells-empty", "absent-column-see", "absent-media-see"].filter((k) => !caseSeen.has(k));
    if (absent.length > 0) fail(where, `the media cells case pins every outcome across its actors; missing ${JSON.stringify(absent)} (D165)`);
  }
}

const maskedQuerySeen = new Map();
/**
 * D208 (§6a.3, Q13, D41 item 3): a sort, a filter or a column search on a column the actor gets masked is
 * ignored: `meta.ignored` names it (reason `masked`; `unknown` also for a filter named apart from the column,
 * which the actor is not sent), and `meta.sort`, `meta.filters` and `meta.search.fields` never name a masked
 * column, defaults included. Steps whose every query parameter is so ignored list the same rows and total,
 * so neither order nor count moves. Plain-JSON table steps of the case's own actor only (no `as`, no visit).
 */
function lintMaskedQuery(where, dir, input, request, actorName, actor, protocol, files, manifest) {
  if (manifest?.subject !== "table") return;
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const masked = new Set((input.table?.columns ?? []).filter((c) => c.sensitive && has(c.see) && !(typeof c.sensitive.unmask === "string" && has(c.sensitive.unmask))).map((c) => c.name));
  if (masked.size === 0) return;
  const filterColumn = new Map((input.table?.filters ?? []).map((f) => [f.name, f.column ?? f.name]));
  const maskedFilter = (name) => masked.has(filterColumn.get(name) ?? name);
  const answers = new Map(protocol.steps.map((st) => [st.id, st]));
  const seen = maskedQuerySeen.get(where) ?? new Set();
  const baselines = [];
  let wrote = false;
  let db = null;
  let seeded = false;
  const witnesses = [];
  for (const step of request.steps) {
    const answer = answers.get(step.id);
    const body = answer?.bodyFile ? files.get(answer.bodyFile) : answer?.body;
    if (step.method !== "GET") wrote = true;
    if (step.method !== "GET" || step.as || step.becomes || !body?.meta || !Array.isArray(body.rows)) continue;
    const meta = body.meta;
    const ignored = meta.ignored ?? [];
    const bad = (what) => fail(where, `step ${step.id}: ${what} on a column ${actorName} gets masked is ignored and not applied (§6a.3, Q13, D208)`);
    // Defaults count too: a sort or filter applied without a parameter orders or counts by the value as well.
    for (const key of String(meta.sort ?? "").split(",").map((k) => k.replace(/^-/, ""))) if (masked.has(key)) bad(`the applied sort ${meta.sort}`);
    for (const name of Object.keys(meta.filters ?? {})) if (maskedFilter(name)) bad(`the applied filter ${name}`);
    for (const name of Object.keys(meta.search?.fields ?? {})) if (masked.has(name)) bad(`the applied column search ${name}`);
    const query = [...new URLSearchParams(step.url.split("?")[1] ?? "")];
    let allIgnored = query.length > 0;
    for (const [param, value] of query) {
      let hit = false;
      if (param === "sort") {
        for (const key of value.split(",")) {
          const column = key.replace(/^-/, "");
          if (!masked.has(column)) continue;
          hit = true;
          if (!ignored.some((i) => i.param === "sort" && i.reason === "masked" && (i.value === undefined || i.value === key || i.value === value))) bad(`sort ${key}`);
          seen.add(`sort:${column}`);
        }
        if (hit && value.split(",").some((key) => !masked.has(key.replace(/^-/, "")))) allIgnored = false;
      }
      const filtered = /^filter\[([^\]]+)\](\[[^\]]*\])?$/.exec(param)?.[1];
      if (filtered !== undefined && maskedFilter(filtered)) {
        hit = true;
        const own = filtered === (filterColumn.get(filtered) ?? filtered);
        if (!ignored.some((i) => i.param === param && (i.reason === "masked" || (!own && i.reason === "unknown")))) bad(param);
        seen.add(`filter:${filterColumn.get(filtered) ?? filtered}`);
      }
      const searched = /^search\[([^\]]+)\]$/.exec(param)?.[1];
      if (searched !== undefined && masked.has(searched)) {
        hit = true;
        if (!ignored.some((i) => i.param === param && i.reason === "masked")) bad(param);
        seen.add(`search:${searched}`);
      }
      if (!hit) allIgnored = false;
    }
    // D209: the global term matches only columns the actor sees unmasked, so a row found, or counted, through a
    // masked or hidden one is a leak. Modelled for the hybrid database search over root fields only (§8.14):
    // anything else (exact fields, relations, keyExact, comma split, strict, minLength, an engine, a write
    // before the step, a relation-path source) is the server's and left unchecked.
    const spec = input.table?.search ?? {};
    const term = typeof meta.search?.term === "string" ? meta.search.term.trim() : "";
    const searchParams = query.filter(([param]) => param === "search");
    const column = (field) => (input.table?.columns ?? []).find((c) => c.name === field);
    const fields = spec.fields ?? [];
    const modelled = term !== "" && searchParams.length === 1 && !ignored.some((i) => i.param === "search") && !wrote && spec.driver !== "engine" && spec.enabled !== false
      && (spec.mode ?? "hybrid") === "hybrid" && !meta.search?.strict && !(spec.exact ?? []).length && !spec.relations && !spec.keyExact && !spec.splitByComma
      && !(typeof spec.minLength === "number" && [...term].length < spec.minLength) && fields.every((f) => !f.includes(".") && !(column(f)?.source ?? "").includes("."))
      && input.resource?.table && existsSync(join(dir, "seed.sql"));
    if (modelled) {
      db ??= new DatabaseSync(":memory:");
      if (!seeded) { db.exec(readText(join(dir, "seed.sql"))); seeded = true; }
      const normalize = spec.normalize ?? {};
      const norm = (field, v) => normalize[field] === "digits" ? String(v).replace(/[^0-9]/g, "") : normalize[field] === "alnum_upper" ? String(v).replace(/[^0-9A-Za-z]/g, "").toUpperCase() : String(v).toLowerCase();
      const hit = (field, token, row) => { const v = row[column(field)?.source ?? field]; const t = norm(field, token); return v !== null && v !== undefined && t !== "" && norm(field, v).includes(t); };
      const tokens = term.split(/\s+/u).filter(Boolean);
      const plainFields = fields.filter((f) => !masked.has(f) && has(column(f)?.see));
      const plainHit = (row) => tokens.every((t) => plainFields.some((f) => hit(f, t, row)));
      const anyHit = (row) => tokens.every((t) => fields.some((f) => hit(f, t, row)));
      const all = db.prepare(`SELECT * FROM "${input.resource.table}"`).all();
      const byKey = new Map(all.map((r) => [String(r[input.resource.key ?? "id"]), r]));
      for (const row of body.rows) {
        const stored = byKey.get(String(row.key));
        if (!stored) fail(where, `step ${step.id}: row ${row.key} is not a seeded row (D209)`);
        else if (!plainHit(stored)) fail(where, `step ${step.id}: row ${row.key} matches the term ${JSON.stringify(term)} only through a column ${actorName} gets masked or does not see, so it is not listed (§6a.3, D209)`);
      }
      const bound = all.filter(plainHit).length;
      if (typeof meta.total === "number" && meta.total > bound) fail(where, `step ${step.id}: the total ${meta.total} for ${JSON.stringify(term)} is above the ${bound} rows that match through columns ${actorName} sees unmasked, so it counts a masked match (§6a.3, D209)`);
      if (searchParams.length === query.length) witnesses.push({ id: step.id, keys: all.filter((r) => anyHit(r) && !plainHit(r)).map((r) => String(r[input.resource.key ?? "id"])) });
    }
    if (allIgnored) baselines.push({ id: step.id, rows: body.rows.map((r) => r.key), total: meta.total, lastPage: meta.lastPage });
  }
  for (const other of baselines.slice(1)) {
    const first = baselines[0];
    if (canonical({ rows: other.rows, total: other.total, lastPage: other.lastPage }) !== canonical({ rows: first.rows, total: first.total, lastPage: first.lastPage })) {
      fail(where, `step ${other.id}: every parameter is ignored as masked, so ${actorName} gets the rows and total of step ${first.id} (${JSON.stringify(first.rows)}, ${first.total}): order and count over a masked column reveal it (D208)`);
    }
  }
  if (baselines.length > 1) seen.add("baseline");
  // The witness row must be one the actor lists without the term, so a leaking server would show it.
  const listed = new Set((baselines[0]?.rows ?? []).map(String));
  if (witnesses.some((w) => w.keys.some((k) => listed.has(k)))) seen.add("search-term");
  db?.close();
  maskedQuerySeen.set(where, seen);
  if (manifest.id === "access/masked-sort-blocked" && actorName !== "admin") {
    const want = (input.table?.columns ?? []).filter((c) => masked.has(c.name)).flatMap((c) => [c.sortable && `sort:${c.name}`, c.filterable && `filter:${c.name}`, c.searchable && `search:${c.name}`]).filter(Boolean);
    const absent = [...want, "baseline", ...((input.table?.search?.fields ?? []).some((f) => masked.has(f)) ? ["search-term"] : [])].filter((k) => !seen.has(k));
    if (absent.length > 0) fail(where, `the masked-sort-blocked case tries each declared sort, filter and search on every column ${actorName} gets masked, in steps that compare, and a lone global term that only a masked field of a listed row matches; missing ${JSON.stringify(absent)} (D208, D209)`);
  }
}

const EXPORT_TYPES = { csv: "text/csv; charset=utf-8", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
const EXPORT_SKIPPED = new Set(["actions", "checkbox", "drag_handle", "component", "media"]);
const EXPORT_PARAMS = new Set(["format", "sort", "page", "perPage", "selection"]);
const exportSeen = new Map();
const answerHeader = (answer, name) => Object.entries(answer?.headers ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
/** D247: NULLs last (or first with `sortNulls`) in both directions, then the key ascending. */
function tableOrder(rows, sort, input, usable) {
  const key = input.resource?.key ?? "id";
  const keys = String(sort ?? "").split(",").filter(Boolean).filter((k) => usable(k.replace(/^-/, "")));
  const compare = (a, b) => (typeof a === "number" && typeof b === "number" ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
  return [...rows].sort((x, y) => {
    for (const k of keys) {
      const name = k.replace(/^-/, "");
      const column = (input.table?.columns ?? []).find((c) => c.name === name);
      const source = column?.source ?? name;
      const [a, b] = [x[source], y[source]];
      const first = column?.sortNulls === "first";
      if (a === null && b !== null) return first ? -1 : 1;
      if (b === null && a !== null) return first ? 1 : -1;
      if (a === null && b === null) continue;
      const c = compare(a, b);
      if (c !== 0) return k.startsWith("-") ? -c : c;
    }
    return compare(x[key], y[key]);
  });
}
/**
 * D245: every `GET {endpoint}/export` step of a table case is recomputed from the seed: `400` without
 * `X-Xitekit` or for a format the table does not offer, `404` for another table or a table without
 * `export`, `403` without the export ability, the filter `422` of D41, the `422` under `export` past
 * `maxRows`, otherwise the file of the actor's table: its visible columns (hidden ones absent, masked
 * ones as their mask), the scope, the text filters, the sort with NULLs last and the key last (D247),
 * `page` and `perPage` ignored, `selection=1` limited to selected keys inside the scope, CSV cells
 * guarded and XLSX text as string cells. Every export answer is `no-store`. The table schema carries
 * `export` exactly for actors with the export ability.
 */
function lintExport(where, dir, input, request, actorName, actor, protocol, files, manifest) {
  const table = input.table;
  if (!table || manifest?.subject !== "table") return;
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const ex = table.export;
  const schema = files.get(`expected.${actorName}.schema.json`);
  if (schema?.kind === "table") {
    const want = ex && has(ex.ability) ? Object.fromEntries(Object.entries({ formats: ex.formats, maxRows: ex.maxRows, delimiter: ex.delimiter, filename: ex.filename }).filter(([, v]) => v !== undefined)) : undefined;
    if (canonical(schema.export) !== canonical(want)) fail(where, `the table schema of ${actorName} carries ${JSON.stringify(schema.export)} as export, expected ${JSON.stringify(want)}: only an actor with the export ability gets it, never through see (D245 item 1)`);
  }
  const isExport = (step) => step.method === "GET" && /^\/_xk\/table\/[^/]+\/export$/.test(pathOf(step.url));
  if (!request.steps.some(isExport)) {
    if (manifest.id === "access/table-export") fail(where, "access/table-export has no export step (D245)");
    return;
  }
  for (const step of request.steps.filter((s) => isExport(s) || pathOf(s.url) === `${table.endpoint}/selection`)) {
    const modifiers = ["restart", "as", "becomes", "at", "jarFrom", "tamper", "queryFrom", "anonymous"].filter((k) => step[k] !== undefined);
    if (modifiers.length > 0) fail(where, `step ${step.id}: the export oracle models one login session of the running actor, so an export or selection step carries no ${modifiers.join(", ")} (D245)`);
  }
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const seen = exportSeen.get(manifest.id) ?? new Set();
  const db = new DatabaseSync(":memory:");
  db.exec(readText(join(dir, "seed.sql")));
  const keyName = input.resource?.key ?? "id";
  const scoped = scopedRows(db, input, actor);
  const inScope = new Set(scoped.map((r) => String(r[keyName])));
  const masked = (c) => Boolean(c.sensitive) && !(typeof c.sensitive.unmask === "string" && has(c.sensitive.unmask));
  const columns = (table.columns ?? []).filter((c) => has(c.see) && !EXPORT_SKIPPED.has(c.type)).flatMap((c) => (c.type === "stack" ? (c.columns ?? []).filter((k) => has(k.see)).map((k) => ({ ...k, title: `${c.title} · ${k.title}` })) : [c]));
  const allColumns = (table.columns ?? []).flatMap((c) => (c.type === "stack" ? c.columns ?? [] : [c]));
  const usable = (name) => (table.sort?.allowed ?? []).includes(name) && columns.some((c) => c.name === name && !masked(c));
  const clockDate = String(manifest.clock ?? "").slice(0, 10);
  const selection = new Set();
  for (const step of request.steps) {
    const answer = answers.get(step.id);
    if (!answer) continue;
    const path = pathOf(step.url);
    if (step.method === "POST" && path === `${table.endpoint}/selection`) {
      const op = step.body?.op;
      const keys = (step.body?.keys ?? []).map(String);
      if (op === "add") keys.filter((k) => inScope.has(k)).forEach((k) => selection.add(k));
      else if (op === "remove") keys.forEach((k) => selection.delete(k));
      else if (op === "clear") selection.clear();
      else fail(where, `step ${step.id}: the export oracle models selection add, remove and clear, not ${JSON.stringify(op)} (D245)`);
      if (op === "add" && keys.some((k) => !inScope.has(k))) seen.add(`selection-outside:${actorName}`);
      continue;
    }
    if (!isExport(step)) continue;
    if (answerHeader(answer, "Cache-Control") !== "no-store") fail(where, `step ${step.id}: every export answer, a refusal included, carries Cache-Control: no-store for ${actorName} (D245 item 4)`);
    const params = [...new URLSearchParams(step.url.split("?")[1] ?? "")];
    const format = params.find(([k]) => k === "format")?.[1];
    let want;
    if (!sendsXitekit(step)) want = { status: 400 };
    else if (path !== `${table.endpoint}/export` || !ex) want = { status: 404 };
    else if (!has(ex.ability)) want = { status: 403 };
    // D245 item 3: the format is checked after the export ability, so a refused actor learns nothing of `formats`.
    else if (!ex.formats.includes(format)) want = { status: 400 };
    if (want === undefined) {
      let rows = scoped;
      let refused;
      for (const [param, raw] of params) {
        const name = /^filter\[([^\]]+)\]$/.exec(param)?.[1];
        if (name === undefined) {
          if (!EXPORT_PARAMS.has(param)) fail(where, `step ${step.id}: the export oracle models format, filter[...], sort, page, perPage and selection, not ${param} (D245)`);
          continue;
        }
        const filter = (table.filters ?? []).find((f) => f.name === name);
        const column = allColumns.find((c) => c.name === (filter?.column ?? name));
        if (!filter || !has(filter.see) || !column || !columns.some((c) => c.name === column.name) || masked(column)) continue;
        if (filter.type !== "text") fail(where, `step ${step.id}: the export oracle models text filters, not ${filter.type} (D245)`);
        if (/^\p{White_Space}*$/u.test(raw)) continue;
        const value = raw.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
        if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) {
          refused ??= { status: 422, body: { errors: { [`filter.${name}`]: [EN["table.filter.invalid"].replace("{filter}", column.title ?? name)] } } };
          continue;
        }
        const source = column.source ?? column.name;
        rows = rows.filter((r) => r[source] !== null && (filter.strategy === "prefix" ? String(r[source]).toLowerCase().startsWith(value.toLowerCase()) : String(r[source]) === value));
      }
      if (params.some(([k, v]) => k === "selection" && v === "1")) {
        rows = rows.filter((r) => selection.has(String(r[keyName])));
        seen.add(`selection:${actorName}`);
      }
      const sortParam = params.find(([k]) => k === "sort")?.[1];
      const sort = sortParam !== undefined && sortParam.split(",").some((k) => usable(k.replace(/^-/, ""))) ? sortParam : table.sort?.default;
      rows = tableOrder(rows, sort, input, usable);
      const max = ex.maxRows ?? 10000;
      if (refused) want = refused;
      else if (rows.length > max) want = { status: 422, body: { errors: { export: [EN["ui.table.export.too_many"].replace("{max}", String(max))] } } };
      else {
        // D245 item 5: a `sensitive` column is its mask in every file, whoever exports it.
        const numeric = (c, raw) => !c.sensitive && (["id", "number"].includes(c.format) || typeof raw === "number");
        const exact = (text) => /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(text) && text.replace(/^-?0*\.?0*/, "").replace(".", "").length <= 15;
        const cell = (c, row) => {
          const raw = row[c.source ?? c.name] ?? null;
          const value = raw === null ? null : c.sensitive ? applyMask(c.sensitive.mask, raw) : raw;
          if (format === "csv") return csvGuard(value, { number: numeric(c, raw) });
          if (value === null) return null;
          return numeric(c, raw) && exact(String(value)) ? { n: String(value) } : { s: typeof value === "string" ? value : String(value) };
        };
        const body = [columns.map((c) => (format === "csv" ? csvGuard(c.title) : { s: c.title })), ...rows.map((row) => columns.map((c) => cell(c, row)))];
        if (format === "xlsx") for (const line of body) while (line.length > 0 && line[line.length - 1] === null) line.pop();
        want = {
          status: 200,
          export: { format, rows: body },
          headers: { "Cache-Control": "no-store", "Content-Disposition": exportDisposition(ex.filename ?? table.id, clockDate, format), "Content-Type": EXPORT_TYPES[format], "X-Content-Type-Options": "nosniff" },
        };
        seen.add(`${format}:${actorName}`);
        if (columns.some((c) => c.sensitive && rows.some((r) => (r[c.source ?? c.name] ?? null) !== null))) seen.add("masked");
        if ((table.columns ?? []).some((c) => c.see && !has(c.see))) seen.add("hidden");
        if (format === "csv" && body.slice(1).some((line) => line.some((v) => typeof v === "string" && v.startsWith("'")))) seen.add("guarded");
        if (format === "xlsx" && body.slice(1).some((line) => line.some((v) => typeof v?.s === "string" && /^ *[=+\-@]/.test(v.s)))) seen.add("formula-text");
        if (params.some(([k]) => k === "page" || k === "perPage")) seen.add("page-ignored");
        const sortColumns = String(sort ?? "").split(",").map((k) => k.replace(/^-/, "")).filter(usable);
        if (sortColumns.some((name) => rows.some((r) => r[(allColumns.find((c) => c.name === name)?.source) ?? name] === null))) seen.add("nulls");
      }
    }
    if (want.status === 403) seen.add("forbidden");
    if (want.status === 404) seen.add("not-found");
    if (want.status === 400) seen.add(sendsXitekit(step) ? "bad-format" : "no-header");
    if (want.status === 422) seen.add(want.body?.errors?.export ? "too-many" : "filter-422");
    const label = `step ${step.id}: ${actorName}`;
    if (answer.status !== want.status) {
      fail(where, `${label} gets ${answer.status}, the export rules give ${want.status} (D245)`);
      continue;
    }
    if (want.status === 200) {
      if (canonical(answer.export) !== canonical(want.export)) fail(where, `${label}: the file is ${JSON.stringify(answer.export)}, expected ${JSON.stringify(want.export)} (D245 items 5 and 7, D247)`);
      for (const [name, value] of Object.entries(want.headers)) if (answerHeader(answer, name) !== value) fail(where, `${label}: header ${name} is ${JSON.stringify(answerHeader(answer, name))}, expected ${JSON.stringify(value)} (D245 item 4)`);
    } else if (want.body) {
      if (canonical(answer.body) !== canonical(want.body) || answer.schema !== "validation-error.schema.json") fail(where, `${label}: the 422 is ${JSON.stringify(answer.body)} with ${answer.schema}, expected ${JSON.stringify(want.body)} with validation-error.schema.json (D41, D245 item 6)`);
    } else if (answer.export !== undefined || answer.bodyFile !== undefined || (answer.body !== undefined && canonical(Object.keys(answer.body ?? {})) !== canonical(["message"]))) {
      fail(where, `${label}: a ${want.status} export refusal has no file and no body beyond {message} (D245 item 3)`);
    }
  }
  db.close();
  exportSeen.set(manifest.id, seen);
  if (manifest.id === "access/table-export" && actorName === manifest.actors[manifest.actors.length - 1]) {
    const exporters = manifest.actors.filter((a) => (caseActors[a]?.abilities ?? []).includes(ex?.ability));
    const want = ["no-header", "bad-format", "not-found", "forbidden", "too-many", "filter-422", "masked", "hidden", "guarded", "formula-text", "page-ignored", "nulls", ...exporters.flatMap((a) => [`csv:${a}`, `xlsx:${a}`, `selection:${a}`]), ...exporters.filter((a) => !(caseActors[a]?.abilities ?? []).includes(input.scope?.bypass)).map((a) => `selection-outside:${a}`)];
    const absent = want.filter((k) => !seen.has(k));
    if (absent.length > 0) fail(where, `access/table-export pins every export rule across its actors; missing ${JSON.stringify(absent)} (D245)`);
  }
}

/**
 * D249: every step of a `changeLog` case is a `GET` of the list URL (the plain-JSON data call, or the
 * Inertia page with `X-Inertia`) or of an entry page `{url}/{id}`, recomputed from the seed with the
 * access of that step (`becomes`): a bare `403` without the change log ability, a bare `404` for an entry
 * the actor may not see and for an unknown id alike, the `422` of a select filter value outside the
 * actor's options, otherwise the list rows and `meta`, the page's table schema or the entry's detail
 * payload of `changeLogRead`. `access/change-log` must pin every rule across its actors.
 */
const changeLogSeen = new Map();
function lintChangeLog(where, dir, input, request, actorName, actor, protocol, files, manifest) {
  if (manifest.subject !== "changeLog") return;
  if (!input.changeLog) {
    fail(where, "a changeLog case declares changeLog in input.json (D249)");
    return;
  }
  const seen = changeLogSeen.get(manifest.id) ?? new Set();
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const db = new DatabaseSync(":memory:");
  db.exec(readText(join(dir, "seed.sql")));
  // D250: the oracle models the three model events only; own events and notes wait for the DSL.
  const ownEvents = db.prepare(`SELECT id, event FROM ${input.changeLog.table} WHERE event IS NULL OR event NOT IN ('created', 'updated', 'deleted')`).all();
  if (ownEvents.length > 0) fail(where, `the changeLog seed holds entries with an own event (${ownEvents.map((r) => r.id).join(", ")}), which the oracle does not model yet (D250)`);
  const base = input.changeLog.url;
  const unknown404 = [];
  for (const step of request.steps) {
    const answer = answers.get(step.id);
    if (!answer) continue;
    const label = `step ${step.id}: ${actorName}`;
    const path = pathOf(step.url);
    if (step.method !== "GET" || (path !== base && !path.startsWith(`${base}/`))) {
      fail(where, `${label}: a changeLog case models GET of ${base} and ${base}/{id} only (D249)`);
      continue;
    }
    const modifiers = ["as", "restart", "at", "jarFrom", "tamper", "queryFrom", "anonymous", "csrf"].filter((k) => step[k] !== undefined);
    if (modifiers.length > 0) fail(where, `${label}: the change log oracle models one login session of the running actor, so a step carries no ${modifiers.join(", ")} (D249)`);
    const page = headerOf(step, "X-Inertia") === "true";
    if (path === base && !page && step.headers !== undefined && headerOf(step, "X-Xitekit") !== "1") fail(where, `${label}: the list data call is the plain-JSON GET with X-Xitekit (D24, D249)`);
    if (step.becomes) seen.add("becomes");
    const who = runAccess.get(step.id) ?? actor;
    const want = changeLogRead(db, input, who, path, [...new URLSearchParams(step.url.split("?")[1] ?? "")], EN, page && path === base);
    if (want.unmodelled) {
      fail(where, `${label}: the change log oracle models page, sort at, and the type, event, origin and subject filters, not ${want.unmodelled} (D249)`);
      continue;
    }
    if (answer.status !== want.status) {
      fail(where, `${label} gets ${answer.status}, the change log rules give ${want.status} (D249 item 7)`);
      continue;
    }
    if (answerHeader(answer, "Cache-Control") !== "no-store") fail(where, `${label}: every change log answer, a refusal included, carries Cache-Control: no-store (D249 item 7)`);
    if (want.status === 200) {
      const body = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
      const expected = want.rows ?? want.schema ?? want.detail;
      const schema = want.rows ? "table-data.schema.json" : want.schema ? "table.schema.json" : "detail.schema.json";
      if (answer.schema !== schema) fail(where, `${label}: the answer is ${schema} (D249 items 8, 9)`);
      if (canonical(body) !== canonical(expected)) fail(where, `${label}: the answer is ${JSON.stringify(body)}, expected ${JSON.stringify(expected)} (D249 items 7 to 10)`);
      if (want.rows) {
        seen.add(want.rows.meta.page > 1 ? "page-2" : "list");
        if (Object.keys(want.rows.meta.filters).length > 0) seen.add(want.rows.rows.length === 0 ? "filter-empty" : "filter");
      }
      if (want.detail) {
        const items = want.detail.blocks[1].items;
        if (items.some((i) => i.masked)) seen.add("masked");
        if (items.some((i) => i.masked) && items.every((i) => i.label === i.name)) seen.add("unregistered");
        if (want.detail.blocks[0].items.some((i) => i.name === "causer" && i.value.v === null && i.value.text === EN["ui.changes.causer.someone"])) seen.add("someone");
        if (want.detail.blocks[1].event === "deleted") seen.add(items.length > 0 && items.every((i) => i.masked && i.label === i.name) ? "deleted-unregistered" : "deleted");
        if (items.some((i) => i.masked && i.label !== i.name)) seen.add("masked-declared");
      }
    } else if (want.status === 422) {
      seen.add("filter-422");
      if (canonical(answer.body) !== canonical(want.body) || answer.schema !== "validation-error.schema.json") fail(where, `${label}: the 422 is ${JSON.stringify(answer.body)}, expected ${JSON.stringify(want.body)} with validation-error.schema.json (D41, D249 item 8)`);
    } else {
      seen.add(String(want.status));
      if (answer.bodyFile !== undefined || (answer.body !== undefined && canonical(Object.keys(answer.body ?? {})) !== canonical(["message"]))) fail(where, `${label}: a ${want.status} carries no body beyond {message}, the same for a hidden and an unknown entry (D249 item 7.7)`);
      if (want.status === 404 && /\/[1-9][0-9]*$/.test(path)) {
        const id = path.slice(base.length + 1);
        const exists = db.prepare(`SELECT 1 AS one FROM "${input.changeLog.table}" WHERE "id" = ?`).get(id);
        seen.add(exists ? "404-hidden" : "404-unknown");
        unknown404.push([step.id, answer]);
      }
    }
  }
  db.close();
  // D249 item 7.7: a hidden entry and an unknown id are twins, byte for byte.
  const twin = (a) => canonical({ status: a.status, body: a.body ?? null, bodyFile: a.bodyFile ?? null, headers: a.headers ?? null });
  for (const [id, a] of unknown404.slice(1)) if (twin(a) !== twin(unknown404[0][1])) fail(where, `step ${id}: ${actorName}'s 404 differs from step ${unknown404[0][0]}'s; every hidden or unknown entry answers the same (D249 item 7.7)`);
  changeLogSeen.set(manifest.id, seen);
  if (manifest.id === "access/change-log" && actorName === manifest.actors[manifest.actors.length - 1]) {
    const want = ["list", "page-2", "filter", "filter-empty", "filter-422", "masked", "masked-declared", "unregistered", "someone", "deleted", "deleted-unregistered", "403", "404-hidden", "404-unknown", "becomes"];
    const absent = want.filter((k) => !seen.has(k));
    if (absent.length > 0) fail(where, `access/change-log pins every change log rule across its actors; missing ${JSON.stringify(absent)} (D249)`);
  }
}

const VIEW_SAVE = "table.schema.json#/$defs/viewSaveResponse";
const viewsSeen = new Map();
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const WHITE_TRIM = /^\p{White_Space}+|\p{White_Space}+$/gu;
/** D246 item 5: the pairs of a view the actor may use now, and the dropped ones as `meta.ignored` entries. */
function viewReduce(table, who, state) {
  const has = (ability) => !ability || (who.abilities ?? []).includes(ability);
  const column = (name) => (table.columns ?? []).find((c) => c.name === name && has(c.see));
  const masked = (c) => Boolean(c?.sensitive) && !(typeof c.sensitive.unmask === "string" && has(c.sensitive.unmask));
  const kept = [];
  const ignored = [];
  const why = (c) => (!c ? "unknown" : masked(c) ? "masked" : "not_allowed");
  for (const [key, value] of state) {
    const filtered = /^filter\[([^[\]]+)\](\[[^[\]]*\])?$/.exec(key);
    const searched = /^search\[([^[\]]+)\]$/.exec(key);
    if (filtered) {
      const filter = (table.filters ?? []).find((f) => f.name === filtered[1]);
      const c = column(filter?.column ?? filtered[1]);
      if (filter && has(filter.see) && c && !masked(c)) kept.push([key, value]);
      else ignored.push({ param: key, reason: why(c) });
    } else if (searched) {
      const c = column(searched[1]);
      if ((table.search?.allowlist ?? []).includes(searched[1]) && c && !masked(c)) kept.push([key, value]);
      else ignored.push({ param: key, reason: why(c) });
    } else if (key === "search" || key === "strict") {
      const on = table.search?.enabled !== false && table.search !== undefined && (key === "search" || table.search.strictToggle === true);
      if (on) kept.push([key, value]);
      else ignored.push({ param: key, reason: "disabled", value });
    } else if (key === "sort") {
      const good = [];
      for (const part of value.split(",")) {
        const c = column(part.replace(/^-/, ""));
        if (c && !masked(c) && (table.sort?.allowed ?? []).includes(c.name)) good.push(part);
        else ignored.push({ param: "sort", reason: why(c), value: part });
      }
      if (good.length > 0) kept.push(["sort", good.join(",")]);
    } else if (key === "perPage") {
      const options = table.perPageOptions;
      if (!options) ignored.push({ param: key, reason: "disabled", value });
      else if (options.includes(Number(value)) || Number(value) === table.perPage) kept.push([key, value]);
      else ignored.push({ param: key, reason: "not_allowed", value });
    } else if (key === "page") ignored.push({ param: key, reason: "not_allowed", value });
    else ignored.push({ param: key, reason: "unknown" });
  }
  return { kept, ignored };
}
/**
 * D246: the view endpoints of a table case are replayed against a store per owner (the running
 * actor, and each actor of an `as` step): `400` without `X-Xitekit`, a bare `404` for another table,
 * a table without `views` and any id that is not a live view of the caller (another actor's, an
 * unknown or a deleted one), the `422`s of item 4 under `name` and `state` (nothing stored), and
 * otherwise the list, the view or the save answer with every state reduced to the pairs the caller
 * may use at that step (item 5 and 6), `meta.ignored` exactly the pairs a save dropped, and one
 * default. Every answer is `no-store`; the table schema carries `views` with `max`; a page visit of
 * the table pins the default view's reduced state under `props.schema.views`.
 */
function lintViews(where, dir, input, request, actorName, actor, protocol, files, manifest) {
  // D246: `reissue` exempts only a view id the running actor captures from its own save.
  const sentAs = new Map(request.steps.map((s) => [s.id, s.as]));
  for (const answer of protocol.steps) {
    for (const name of answer.reissue ?? []) {
      if (answer.capture?.[name] !== "/view/id" || sentAs.get(answer.id) !== undefined) fail(where, `step ${answer.id}: reissue names ${name}, which is no view id the running actor's own step captures from /view/id (D246)`);
    }
  }
  const table = input.table;
  if (!table || manifest?.subject !== "table") return;
  const isViews = (step) => /^\/_xk\/table\/[^/]+\/views(\/[^/]+)?$/.test(pathOf(step.url));
  const schema = files.get(`expected.${actorName}.schema.json`);
  if (schema?.kind === "table") {
    const want = table.views ? { max: table.views.max ?? 20 } : undefined;
    if (canonical(schema.views) !== canonical(want)) fail(where, `the table schema of ${actorName} carries ${JSON.stringify(schema.views)} as views, expected ${JSON.stringify(want)}, with no default view at the start (D246 item 1)`);
  }
  if (!request.steps.some(isViews)) {
    if (manifest.id === "access/table-views") fail(where, "access/table-views has no views step (D246)");
    return;
  }
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const seen = viewsSeen.get(manifest.id) ?? new Set();
  const max = table.views?.max ?? 20;
  const stores = new Map();
  const byVar = new Map();
  const storeOf = (owner) => stores.get(owner) ?? stores.set(owner, []).get(owner);
  const out = (who, view) => ({ default: view.default, id: view.id, name: view.name, state: viewReduce(table, who, view.state).kept });
  const viewBody = (who, view, ignored) => (ignored.length > 0 ? { view: out(who, view), meta: { ignored } } : { view: out(who, view) });
  const withoutIds = (value) => JSON.parse(JSON.stringify(value ?? null, (k, v) => (k === "id" && typeof v === "string" ? undefined : v)));
  for (const step of request.steps) {
    const answer = answers.get(step.id);
    if (!answer) continue;
    const who = stepActor(step, actor);
    const owner = step.as ? `as:${step.as}` : "self";
    const path = pathOf(step.url);
    if (step.method === "GET" && path === table.url && headerOf(step, "X-Inertia") !== undefined && table.views) {
      const defaultView = storeOf(owner).find((v) => v.default);
      const state = defaultView ? viewReduce(table, who, defaultView.state).kept : [];
      const want = { max, ...(state.length > 0 ? { defaultState: state } : {}) };
      const got = answer.bodyValues?.["/props/schema/views"];
      if (canonical(got) !== canonical(want)) fail(where, `step ${step.id}: a page visit of the table pins /props/schema/views ${JSON.stringify(want)} for ${actorName}, the default view's state reduced to the pairs the actor may use now (D246 item 6)`);
      if (state.length > 0) seen.add("default-state");
      if (defaultView && accessChanged(step) && state.length < viewReduce(table, actor, defaultView.state).kept.length) seen.add("default-state-reduced");
      continue;
    }
    if (!isViews(step)) continue;
    const label = `step ${step.id}: ${actorName}`;
    if (answerHeader(answer, "Cache-Control") !== "no-store") fail(where, `${label}: every views answer, a refusal included, carries Cache-Control: no-store (D246 item 4)`);
    const idVar = /\/views\/\{\{([a-z][a-zA-Z0-9]*)\}\}$/.exec(step.url)?.[1];
    const single = /\/views\/[^/]+$/.test(path);
    const bad = (key, text) => ({ status: 422, schema: "validation-error.schema.json", body: { errors: { [key]: [text] } } });
    let want;
    let created;
    if (!sendsXitekit(step)) want = { status: 400 };
    else if (!path.startsWith(`${table.endpoint}/views`) || !table.views) want = { status: 404 };
    else if (single && !["GET", "PUT", "DELETE"].includes(step.method)) want = { status: 405 };
    else if (!single && !["GET", "POST"].includes(step.method)) want = { status: 405 };
    else {
      const store = storeOf(owner);
      const target = single ? byVar.get(idVar) : undefined;
      const live = target && target.owner === owner && store.includes(target.view) ? target.view : undefined;
      const checkName = (raw, self) => {
        if (typeof raw !== "string") return bad("name", EN["ui.table.views.name_invalid"]);
        const name = raw.replace(WHITE_TRIM, "");
        if (name === "" || [...name].length > 60 || CONTROL.test(name)) return bad("name", EN["ui.table.views.name_invalid"]);
        if (store.some((v) => v !== self && v.name === name)) return bad("name", EN["ui.table.views.name_taken"]);
        return name;
      };
      // D246 item 4: the first rule a state breaks, so a case can pin each cause.
      const stateCause = (state) => {
        if (!state.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every((part) => typeof part === "string"))) return "shape";
        if (state.length > 100) return "pairs";
        if (state.some(([k, v]) => [...k].length > 200 || [...v].length > 1000)) return "long";
        if (state.reduce((n, [k, v]) => n + new TextEncoder().encode(k).length + new TextEncoder().encode(v).length, 0) > 4096) return "bytes";
        if (state.some(([k, v]) => CONTROL.test(k) || CONTROL.test(v.replace(WHITE_TRIM, "")))) return "control";
        return undefined;
      };
      const checkState = (state) => {
        const cause = stateCause(state);
        if (cause) seen.add(`refused-state-${cause}`);
        return cause ? bad("state", EN["ui.table.views.state_invalid"]) : undefined;
      };
      if (single && !live) {
        want = { status: 404 };
        seen.add(target && target.owner !== owner ? "foreign" : target ? "deleted" : "unknown");
      } else if (step.method === "GET" && !single) {
        want = { status: 200, schema: "table.schema.json#/$defs/viewList", body: { items: store.map((v) => out(who, v)) } };
        if (stores.size > 1 || [...byVar.values()].some((t) => t.owner !== owner)) seen.add("list-own-only");
        if (accessChanged(step) && store.some((v) => viewReduce(table, who, v.state).kept.length < viewReduce(table, actor, v.state).kept.length)) seen.add("reduced-after-change");
      } else if (step.method === "GET") want = { status: 200, schema: "table.schema.json#/$defs/view", body: out(who, live) };
      else if (step.method === "DELETE") {
        store.splice(store.indexOf(live), 1);
        want = { status: 204 };
        seen.add("deleted-ok");
      } else {
        const body = step.body ?? {};
        const name = body.name !== undefined || step.method === "POST" ? checkName(body.name, live) : live.name;
        const state = body.state !== undefined ? body.state : live?.state ?? [];
        const stateRefused = typeof name === "string" && !(step.method === "POST" && store.length >= max) ? (Array.isArray(state) ? checkState(state) : bad("state", EN["ui.table.views.state_invalid"])) : undefined;
        if (typeof name !== "string") want = name;
        else if (step.method === "POST" && store.length >= max) want = bad("name", EN["ui.table.views.limit"].replace("{max}", String(max)));
        else if (stateRefused) want = stateRefused;
        if (want) seen.add(`refused-${Object.keys(want.body.errors)[0]}${want.body.errors.name?.[0] === EN["ui.table.views.limit"].replace("{max}", String(max)) ? "-limit" : ""}`);
        else {
          const { kept, ignored } = body.state !== undefined ? viewReduce(table, who, state) : { kept: live.state, ignored: [] };
          const view = live ?? { id: undefined, default: false };
          view.name = name;
          view.state = kept;
          if (body.default !== undefined) view.default = body.default === true;
          if (view.default) for (const other of store) if (other !== view) other.default = false;
          if (!live) {
            store.push(view);
            created = view;
          }
          want = { status: step.method === "POST" ? 201 : 200, schema: VIEW_SAVE, body: viewBody(who, view, ignored) };
          const named = (i) => (i.param === "sort" ? i.value?.replace(/^-/, "") : (table.filters ?? []).find((f) => `filter[${f.name}]` === i.param.replace(/\[[^[\]]*\]$/, "") || `filter[${f.name}]` === i.param)?.column ?? /^(?:filter|search)\[([^[\]]+)\]/.exec(i.param)?.[1]);
          if (ignored.some((i) => i.reason === "unknown" && (table.columns ?? []).some((c) => c.name === named(i) && c.see && !(who.abilities ?? []).includes(c.see)))) seen.add("hidden-dropped");
          if (ignored.some((i) => i.reason === "masked")) seen.add("masked-dropped");
          if (ignored.some((i) => i.param === "page")) seen.add("page-dropped");
          if (typeof body.name === "string" && body.name !== name) seen.add("trimmed");
          if ([...stores].some(([other, views]) => other !== owner && views.some((v) => v.name === name))) seen.add("name-own-scope");
          if (body.default !== undefined && store.filter((v) => v.default).length === 1 && store.length > 1) seen.add("default-moved");
        }
      }
    }
    if (want.status === 400) seen.add("no-header");
    if (want.status === 404 && !path.startsWith(`${table.endpoint}/`)) seen.add("other-table");
    if (answer.status !== want.status) {
      fail(where, `${label} gets ${answer.status}, the views rules give ${want.status} (D246)`);
      continue;
    }
    if (want.body !== undefined) {
      if (answer.schema !== want.schema || canonical(withoutIds(answer.body)) !== canonical(withoutIds(want.body))) fail(where, `${label}: the answer is ${JSON.stringify(answer.body)} with ${answer.schema}, expected ${JSON.stringify(want.body)} with ${want.schema}, ids aside (D246)`);
      const ids = (function collect(value, path = "") {
        if (Array.isArray(value)) return value.flatMap((v, i) => collect(v, `${path}/${i}`));
        if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => (k === "id" && typeof v === "string" ? [`${path}/id`] : collect(v, `${path}/${k}`)));
        return [];
      })(answer.body);
      for (const pointer of ids) if (!(answer.ignore ?? []).includes(pointer)) fail(where, `${label}: the view id at ${pointer} is server-generated and opaque, so it is in ignore (D246 item 2)`);
    } else if (answer.body !== undefined || answer.bodyFile !== undefined) fail(where, `${label}: a ${want.status} views answer has no body (D246 item 3)`);
    if (created) {
      const name = Object.entries(answer.capture ?? {}).find(([, from]) => from === "/view/id")?.[0];
      if (name === undefined) fail(where, `${label}: a created view's id is captured from /view/id, so later steps can name it (D246)`);
      else {
        byVar.set(name, { owner, view: created });
        // The list and the view answers carry it again, so it is no leak value of the actor.
        if (!step.as && !(answer.reissue ?? []).includes(name)) fail(where, `${label}: the actor's own view id ${name} is listed in reissue: later answers carry it again (D126, D246)`);
      }
    }
  }
  viewsSeen.set(manifest.id, seen);
  if (manifest.id === "access/table-views" && actorName === manifest.actors[manifest.actors.length - 1]) {
    const want = ["no-header", "other-table", "foreign", "unknown", "deleted", "deleted-ok", "list-own-only", "hidden-dropped", "masked-dropped", "page-dropped", "trimmed", "default-moved", "default-state", "refused-name", "refused-name-limit", "refused-state-pairs", "refused-state-long", "refused-state-bytes", "refused-state-control", "reduced-after-change", "default-state-reduced", "name-own-scope"];
    const absent = want.filter((k) => !seen.has(k));
    if (absent.length > 0) fail(where, `access/table-views pins every views rule across its actors; missing ${JSON.stringify(absent)} (D246)`);
  }
}

const enumCellsSeen = new Map();
/**
 * D207: in table rows a `text` column with `format: enum` and declared `labels` sends each row's cell as
 * the stored value in `v` with its label in `text` (the column carries the format); a masked cell is the mask
 * alone and an empty one `{v: null}`. Columns without `labels` are not checked, so 1.x case-inputs stay valid.
 */
function lintEnumCells(where, dir, input, actorName, actor, schema, rowsFiles, manifest) {
  const required = manifest?.id === "access/masked-sort-blocked";
  // A relation path (`brand.name`) is not a column of the resource table, so it is not checked here.
  const columns = (input.table?.columns ?? []).filter((c) => c.type === "text" && c.format === "enum" && c.labels !== undefined && !(c.source ?? "").includes("."));
  if (manifest?.subject !== "table" || !schema || columns.length === 0 || !existsSync(join(dir, "seed.sql")) || !input.resource?.table) {
    if (required) fail(where, "the masked-sort-blocked case has enum columns with labels over its seed (D207)");
    return;
  }
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const key = input.resource.key ?? "id";
  const seen = new Set();
  const db = new DatabaseSync(":memory:");
  db.exec(readText(join(dir, "seed.sql")));
  for (const column of columns) {
    const labels = column.labels !== null && typeof column.labels === "object" ? Object.entries(column.labels) : [];
    if (!labels.length || labels.some(([value, label]) => typeof label !== "string" || label === "" || label === value) || new Set(labels.map(([, label]) => label)).size !== labels.length) {
      fail(where, `column ${column.name}: an enum column with labels has a distinct non-empty label other than the value for each stored value (D206, D207)`);
      continue;
    }
    if (column.sensitive && column.sensitive.mask?.kind !== "full") {
      fail(where, `column ${column.name}: a masked enum column has a full mask (D206, D207)`);
      continue;
    }
    if (!has(column.see)) continue;
    const unmask = column.sensitive?.unmask;
    const masked = Boolean(column.sensitive) && !(typeof unmask === "string" && has(unmask));
    const served = (schema?.columns ?? []).find((c) => c.name === column.name);
    if (!served || served.format !== "enum" || (masked ? served.masked !== true || served.mask?.kind !== "full" || served.sortable || served.filterable || served.searchable : served.masked !== undefined)) {
      fail(where, `column ${column.name}: an enum column the actor sees is in the table schema with format enum, ${masked ? "masked with its full mask and neither sortable, filterable nor searchable" : "not masked"} (D207)`);
    }
    // The labels of a column the actor gets masked are declared leaks, so the scan proves none reaches the actor.
    if (required && masked) {
      const declared = new Set((manifest.leaks ?? []).filter((l) => (l.actors ?? []).includes(actorName)).flatMap((l) => l.values ?? []));
      const missing = labels.map(([, label]) => label).filter((label) => !declared.has(label));
      if (missing.length > 0) fail(where, `column ${column.name}: the labels ${JSON.stringify(missing)} of a column ${actorName} gets masked are declared leaks for ${actorName} (D207)`);
    }
    for (const [file, data] of rowsFiles) {
      for (const row of data.rows ?? []) {
        const stored = db.prepare(`SELECT "${column.source ?? column.name}" AS v FROM "${input.resource.table}" WHERE "${key}" = ?`).get(row.key);
        if (!stored) {
          fail(`${where} + ${file}`, `row ${row.key} is not a seeded row of ${input.resource.table} (D207)`);
          continue;
        }
        const raw = stored.v ?? null;
        let want;
        if (raw === null) {
          want = { v: null };
          seen.add(masked ? "masked-empty" : "empty");
        } else if (masked) {
          want = { masked: true, v: applyMask(column.sensitive.mask, raw) };
          seen.add("masked");
        } else {
          const text = Object.hasOwn(column.labels, String(raw)) ? column.labels[String(raw)] : undefined;
          if (text === undefined || !(typeof raw === "string" || Number.isSafeInteger(raw))) {
            fail(`${where} + ${file}`, `row ${row.key}: ${column.name} ${JSON.stringify(raw)} is a stored string or safe integer with a label in the column's labels (D207)`);
            continue;
          }
          want = { text, v: raw };
          seen.add(typeof raw === "number" ? "integer" : "string");
        }
        const cell = row.cells?.[column.name];
        if (canonical(cell) !== canonical(want)) fail(`${where} + ${file}`, `row ${row.key}: the ${column.name} cell is ${JSON.stringify(want)}: the stored value with its label, the mask alone, or {v: null} when empty (D207)`);
      }
    }
  }
  db.close();
  const caseSeen = enumCellsSeen.get(dir) ?? new Set();
  enumCellsSeen.set(dir, caseSeen);
  for (const tag of seen) caseSeen.add(tag);
  if (required && actorName === manifest.actors.at(-1)) {
    const absent = ["string", "integer", "empty", "masked", "masked-empty"].filter((k) => !caseSeen.has(k));
    if (absent.length > 0) fail(where, `the masked-sort-blocked case pins every enum cell across its actors; missing ${JSON.stringify(absent)} (D207)`);
  }
}

const detailBlocksSeen = new Map();
const FIELDS_VALUE_FORMATS = ["date", "datetime", "number", "percent", "time", "boolean", "email", "uuid", "id"];
const CELL_TIME = /^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$/;
const CELL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/**
 * D182: the `v` of a date, datetime or number item for its stored value; D198: a percent (a number in
 * percent units), a wall-clock time, a boolean, an email, a lowercase UUID and an id. `undefined` when the
 * stored value is not one.
 */
function fieldsPlainValue(format, raw) {
  if (format === "time") return typeof raw === "string" && CELL_TIME.test(raw) ? raw : undefined;
  if (format === "boolean") return raw === 1 || raw === 0 ? raw === 1 : undefined;
  if (format === "email") return typeof raw === "string" && raw.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(raw) ? raw : undefined;
  if (format === "uuid") return typeof raw === "string" && CELL_UUID.test(raw) ? raw : undefined;
  if (format === "id") {
    const v = fieldsPlainValue("number", raw);
    return typeof v === "number" && v >= 0 ? v : undefined;
  }
  if (format === "date") {
    const day = typeof raw === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(raw) ? new Date(`${raw}T00:00:00Z`) : null;
    return day && !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === raw ? raw : undefined;
  }
  if (format === "datetime") {
    const at = typeof raw === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/.test(raw) ? new Date(raw) : null;
    return at && !Number.isNaN(at.getTime()) && at.toISOString().replace(".000Z", "Z") === raw ? raw : undefined;
  }
  if (typeof raw === "number") return Number.isSafeInteger(raw) ? raw + 0 : undefined;
  if (typeof raw !== "string") return undefined;
  if (/^-?(0|[1-9][0-9]*)$/.test(raw) && raw !== "-0") return Number.isSafeInteger(Number(raw)) ? Number(raw) : undefined;
  return /^-?(0|[1-9][0-9]*)\.[0-9]*[1-9]$/.test(raw) && raw.length <= 40 ? raw : undefined;
}

/**
 * D77 items 2 and 6, D165: fields, media and component blocks carry only what the actor may see;
 * a block without its `see`, or left empty, is absent, and the page holds no undeclared block.
 */
function lintDetailBlocks(where, dir, input, request, actorName, actor, protocol, files, manifest) {
  const detail = input.detail;
  // D212: the sections layout lists columns as fields blocks do, under `sections` and without a type.
  const sectioned = !detail?.blocks && Array.isArray(detail?.sections);
  if (detail?.blocks && detail?.sections) fail(where, "detail.blocks and detail.sections are two layouts; a page has one (D54, D77, D212)");
  if (manifest?.id === "access/detail-sections" && (manifest.subject !== "detail" || !sectioned || !detail.status || !detail.meta || !input.scope?.where?.length)) fail(where, "the detail sections case has subject detail, a scope, and declares sections, status and meta (D212)");
  const declared = detail?.blocks ?? detail?.sections?.map((section) => ({ ...section, type: "fields" }));
  if (manifest?.id === "access/detail-blocks" && (manifest.subject !== "detail" || !declared || !input.scope?.where?.length || !declared.some((b) => b.type === "media") || !declared.some((b) => b.type === "component"))) fail(where, "the detail blocks case has subject detail, a scope, and declares fields, media and component blocks (D165)");
  if (!declared) {
    if (detail && (detail.status || detail.meta)) fail(where, "detail.status and detail.meta come only with detail.blocks or detail.sections (D183, D212)");
    return;
  }
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const columns = new Map((input.table?.columns ?? []).map((c) => [c.name, c]));
  const reserved = new Set([detail.activity?.id, ...(detail.activities ?? []).map((b) => b.id), ...(detail.widgets ?? []).map((w) => w.id)].filter(Boolean));
  if (new Set(declared.map((b) => b.id)).size !== declared.length || declared.some((b) => reserved.has(b.id))) fail(where, "detail.blocks and detail.sections ids are unique and differ from activity blocks and widgets (D165, D212)");
  let usable = true;
  // D183: the header meta lists columns as a fields block does; the status reads one plain text column, sensitive or not (D185).
  const metaBlock = detail.meta ? { id: "meta", type: "fields", fields: detail.meta, header: true } : null;
  const blockNames = declared.filter((b) => b.type === "fields").flatMap((b) => b.fields ?? []);
  if (detail.meta?.some((name) => blockNames.includes(name))) {
    fail(where, "detail.meta names differ from every fields block's: item names are unique across the page (D77 item 5, D183)");
    usable = false;
  }
  const statusColumn = detail.status ? columns.get(detail.status.column) : undefined;
  if (detail.status && (!statusColumn || statusColumn.type !== "text" || statusColumn.format !== undefined || statusColumn.source !== undefined)) {
    fail(where, `detail.status: ${detail.status.column} is a text column of table without format or source (D183, D185)`);
    usable = false;
  }
  for (const block of metaBlock ? [...declared, metaBlock] : declared) {
    const names = block.type === "fields" ? block.fields ?? [] : block.type === "component" ? Object.values(block.props ?? {}) : [];
    for (const name of names) {
      const column = columns.get(name);
      // D181: a fields block also lists money and phone columns, as cells of their format; D182: date, datetime and number columns.
      const formatted = block.type === "fields" && column?.type === "text" && ((column.format === "money" && column.currency !== undefined && columns.get(column.currency) === undefined) || ((column.format === "phone" || column.format === "enum" || FIELDS_VALUE_FORMATS.includes(column.format)) && column.currency === undefined));
      if (!column || column.type !== "text" || (!formatted && (column.format !== undefined || column.source !== undefined))) {
        fail(where, `block ${block.id}: ${name} is a text column of table without format or source, or in a fields block a money column (its currency a database column, not a table column) or a phone, date, datetime, number, percent, time, boolean, email, uuid, id or enum column (D165, D181, D182, D198, D206)`);
        usable = false;
      }
      // D206: an enum item reads its label from the column; a partial mask would show part of the value.
      if (block.type === "fields" && column?.format === "enum") {
        const labels = column.labels !== null && typeof column.labels === "object" ? Object.entries(column.labels) : [];
        if (!labels.length || labels.some(([value, label]) => typeof label !== "string" || label === "" || label === value) || new Set(labels.map(([, label]) => label)).size !== labels.length) {
          fail(where, `block ${block.id}: ${name} is an enum column with labels, a distinct non-empty label other than the value for each stored value (D206)`);
          usable = false;
        }
        if (column.sensitive && column.sensitive.mask?.kind !== "full") {
          fail(where, `block ${block.id}: ${name} is a masked enum column with a full mask (D206)`);
          usable = false;
        }
      }
    }
    if (block.type === "media" && (!input.media || (input.media.signed && input.media.field !== block.id))) {
      fail(where, `block ${block.id}: a media block reads unsigned input.json media, or signed media naming it in media.field (D165, D211)`);
      usable = false;
    }
  }
  if (!usable) return;
  const sees = (name) => has(columns.get(name)?.see);
  // Without `unmask` nobody unmasks the column (the plain `has` would read a missing ability as held).
  const masked = (name) => { const unmask = columns.get(name)?.sensitive?.unmask; return Boolean(columns.get(name)?.sensitive) && !(typeof unmask === "string" && has(unmask)); };
  const pageRe = new RegExp(`^${detail.url.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace("\\{key\\}", "([1-9][0-9]*)").replace("{key}", "([1-9][0-9]*)")}$`);
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const bypass = Boolean(input.scope?.bypass && has(input.scope.bypass));
  const seen = new Set();
  const db = new DatabaseSync(":memory:");
  db.exec(readText(join(dir, "seed.sql")));
  for (const step of request.steps) {
    const answer = answers.get(step.id);
    const match = pathOf(step.url).match(pageRe);
    if (!answer || !match || step.method !== "GET" || step.as || step.becomes) continue;
    const key = Number(match[1]);
    const record = recordOf(db, input, actor, key);
    if (!record.inScope) {
      if (answer.status !== 404) fail(where, `step ${step.id}: a detail page outside ${actorName}'s scope answers 404, is ${answer.status} (D165)`);
      if (record.row) seen.add("404-scope");
      continue;
    }
    const body = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
    if (answer.status !== 200 || !body) {
      fail(where, `step ${step.id}: the detail page of record ${key} answers 200 with the page to ${actorName} (D165)`);
      continue;
    }
    const want = [];
    let wantMeta = [];
    for (const block of metaBlock ? [...declared, metaBlock] : declared) {
      const base = { id: block.id, ...(sectioned ? {} : { type: block.type }), ...(block.title ? { title: block.title } : {}) };
      if (!has(block.see)) {
        seen.add("absent-see");
        continue;
      }
      if (block.type === "fields") {
        // A meta item counts apart from the fields blocks it reads like (D183).
        const tag = (t) => seen.add(block.header ? `meta:${t}` : t);
        const items = block.fields.filter(sees).map((name) => {
          const column = columns.get(name);
          const raw = record.row[column.source ?? name] ?? null;
          // An empty value is {v: null}, masked or not (D113).
          const hide = masked(name) && raw !== null;
          if (hide) tag(column.format === undefined ? "fields-masked" : `fields-masked-${column.format}`);
          if (hide) return { label: column.title ?? name, name, value: { masked: true, v: applyMask(column.sensitive.mask, raw) } };
          if (raw === null && column.format === "enum") tag(masked(name) ? "fields-masked-enum-empty" : "fields-enum-empty");
          if (raw === null || column.format === undefined) return { label: column.title ?? name, name, value: { v: raw } };
          // D181: the cell of the column's format; `formatted` is the server's display text, checked apart.
          if (column.format === "money") {
            const currency = record.row[column.currency];
            const scale = /^[A-Z]{3}$/.test(currency ?? "") ? new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits : undefined;
            const amount = typeof raw === "string" ? raw : "";
            if (column.precision !== undefined || scale === undefined || !/^(?!-0(\.0+)?$)-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(amount) || (amount.split(".")[1] ?? "").length !== scale) fail(where, `block ${block.id}: ${name} of record ${key} is a stored decimal string at its currency's scale, with an ISO 4217 code and no precision (money.schema.json, D181)`);
            tag("fields-money");
            return { label: column.title ?? name, name, value: { format: "money", v: { amount, currency } } };
          }
          // D206: an enum item is the stored value with its declared label.
          if (column.format === "enum") {
            const text = column.labels && Object.hasOwn(column.labels, String(raw)) ? column.labels[String(raw)] : undefined;
            if (text === undefined || !(typeof raw === "string" || Number.isSafeInteger(raw))) fail(where, `block ${block.id}: ${name} ${JSON.stringify(raw)} of record ${key} is a stored string or safe integer with a label in the column's labels (D206)`);
            else tag(`fields-enum-${typeof raw === "number" ? "integer" : "string"}`);
            return { label: column.title ?? name, name, value: { format: "enum", text: text ?? String(raw), v: raw } };
          }
          // D182: a date is YYYY-MM-DD, a datetime a UTC instant, a number a safe integer or a canonical decimal string (D68).
          if (FIELDS_VALUE_FORMATS.includes(column.format)) {
            const v = fieldsPlainValue(column.format, raw);
            if (v === undefined) fail(where, `block ${block.id}: ${name} ${JSON.stringify(raw)} of record ${key} is a stored ${column.format} (a date YYYY-MM-DD, a UTC instant, a safe integer or a decimal, HH:MM[:SS], 0 or 1, an email, a lowercase UUID, an id; D68, D182, D198)`);
            else if (column.format === "number" || column.format === "percent") tag(`fields-${column.format}-${typeof v === "number" ? "integer" : "decimal"}`);
            else tag(column.format === "boolean" ? `fields-boolean-${v}` : column.format === "time" ? `fields-time-${v.length === 5 ? "minutes" : "seconds"}` : `fields-${column.format}`);
            return { label: column.title ?? name, name, value: { format: column.format, v: v ?? raw } };
          }
          const parsed = parsePhoneNumberFromString(String(raw));
          if (!parsed) fail(where, `block ${block.id}: ${name} ${raw} of record ${key} is not a phone number (D181)`);
          else tag("fields-phone");
          return { label: column.title ?? name, name, value: parsed ? { format: "phone", formatted: parsed.formatInternational(), v: { country: parsed.country ?? null, number: parsed.number } } : { v: raw } };
        });
        if (block.header) {
          wantMeta = items;
          seen.add(items.length === 0 ? "meta-absent" : items.length < block.fields.length ? "meta-hidden-item" : "meta");
          continue;
        }
        if (items.length < block.fields.length) seen.add(items.length === 0 ? "fields-empty" : "fields-hidden-item");
        if (items.length > 0) want.push({ ...base, items });
        continue;
      }
      if (block.type === "media") {
        if (!has(input.media.see)) {
          seen.add("media-absent-see");
          continue;
        }
        // D211: a signed block's URLs are runtime values, checked with the other signed URLs (lintSignedMedia).
        const items = mediaItems(db, input.media, key).map(({ url, ...rest }) => (input.media.signed ? rest : { ...rest, url }));
        seen.add(items.length > 0 ? "media" : "media-empty");
        if (items.length > 0) want.push({ ...base, items });
        continue;
      }
      const props = Object.fromEntries(Object.entries(block.props).filter(([, name]) => sees(name) && !masked(name)).map(([prop, name]) => [prop, record.row[name] ?? null]));
      if (Object.keys(props).length < Object.keys(block.props).length) seen.add("component-filtered");
      seen.add("component");
      want.push({ ...base, component: block.component, props });
    }
    const displayText = (item) => {
      // D182, D198: a cell of these formats may carry the server's display text; the client formats `v` otherwise.
      if (FIELDS_VALUE_FORMATS.includes(item?.value?.format) && "formatted" in item.value) {
        const { formatted, ...value } = item.value;
        if (typeof formatted !== "string") fail(where, `step ${step.id}: the ${item.value.format} item ${item.name} carries formatted only as a display string (D182)`);
        return { ...item, value };
      }
      // D181: a money cell carries the server's display text, in the actor's locale; only its presence is pinned.
      if (item?.value?.format !== "money") return item;
      const { formatted, ...value } = item.value;
      if (typeof formatted !== "string" || formatted.trim() === "") fail(where, `step ${step.id}: the money item ${item.name} carries formatted, the server's display text (D181)`);
      return { ...item, value };
    };
    const unsigned = (block) => (block.type === "media" && input.media?.signed && Array.isArray(block.items) ? { ...block, items: block.items.map((item) => (item && typeof item === "object" && typeof item.url === "string" ? Object.fromEntries(Object.entries(item).filter(([k]) => k !== "url")) : item)) } : block);
    if (body[sectioned ? "blocks" : "sections"] !== undefined) fail(where, `step ${step.id}: a ${sectioned ? "sections" : "blocks"} page carries no ${sectioned ? "blocks" : "sections"} (D54, D77, D212)`);
    // D212: widgets of the sections layout live beside the sections, so a section is never skipped as one; undeclared widgets are refused.
    if (sectioned && !detail.widgets && body.widgets !== undefined) fail(where, `step ${step.id}: a sections page without declared widgets carries no widgets (D212)`);
    if (sectioned && (body.sections ?? []).some((x) => x?.description !== undefined)) fail(where, `step ${step.id}: a section carries no description, which the case does not declare (D212)`);
    const got = (body[sectioned ? "sections" : "blocks"] ?? []).filter((b) => sectioned || !reserved.has(b.id)).map(({ span, description, ...rest }) => (rest.type === "fields" || sectioned ? { ...rest, columns: undefined, items: rest.items?.map(({ span: s, ...item }) => displayText(item)) } : unsigned(rest)));
    if (canonical(got) !== canonical(want)) fail(where, `step ${step.id}: the detail ${sectioned ? "sections" : "blocks"} for ${actorName} are ${JSON.stringify(want)} (span, description and a fields block's columns aside): a block without its see, or empty, is absent, items and props only for columns ${actorName} may see, masked ones masked, and no undeclared block (D77 item 6, D165)`);
    // D183: the header, recomputed like a fields block (meta) and from one column (status); absent when nothing is left.
    const gotMeta = body.meta === undefined ? [] : Array.isArray(body.meta) && body.meta.length > 0 ? body.meta.map((item) => displayText(item)) : null;
    if (canonical(gotMeta) !== canonical(wantMeta)) fail(where, `step ${step.id}: the header meta for ${actorName} is ${wantMeta.length ? JSON.stringify(wantMeta) : "absent"}: an item per declared column ${actorName} may see, masked ones masked, and absent when none is left (D77 item 4, D183)`);
    let wantStatus;
    if (detail.status) {
      const raw = record.row[detail.status.column];
      // The see is pinned on an actor who sees the column plain, so the mask alone cannot explain the absence (D185).
      if (!has(detail.status.see)) seen.add(sees(detail.status.column) && !masked(detail.status.column) ? "status-absent-see" : "status-absent-see-masked");
      else if (!sees(detail.status.column)) seen.add("status-hidden");
      // D185: a badge has no masked form, so a status the actor sees masked is absent, empty or not.
      else if (masked(detail.status.column)) seen.add("status-masked");
      else if (raw === null || raw === undefined || raw === "") seen.add("status-empty");
      else {
        if ([...String(raw)].length > 32) fail(where, `detail.status: the value ${JSON.stringify(raw)} of record ${key} is a badge text of at most 32 characters (D183)`);
        const color = detail.status.colors && Object.hasOwn(detail.status.colors, raw) ? detail.status.colors[raw] : undefined;
        wantStatus = { text: String(raw), ...(color ? { color } : {}) };
        seen.add(color ? "status" : "status-no-color");
      }
    }
    if (canonical("status" in body ? { status: body.status } : {}) !== canonical(wantStatus ? { status: wantStatus } : {})) fail(where, `step ${step.id}: the header status for ${actorName} is ${wantStatus ? JSON.stringify(wantStatus) : "absent"}: the column's value with its color, absent without the status's see or the column's, when ${actorName} sees the column masked, or when empty (D77 item 4, D183, D185)`);
  }
  db.close();
  const need = ["component"];
  if (!bypass) need.push("404-scope");
  const missing = need.filter((k) => !seen.has(k));
  if (manifest?.id === "access/detail-blocks" && missing.length > 0) fail(where, `the detail blocks case pins every outcome for ${actorName}; missing ${JSON.stringify(missing)} (D165)`);
  const caseSeen = detailBlocksSeen.get(dir) ?? new Set();
  detailBlocksSeen.set(dir, caseSeen);
  for (const tag of seen) caseSeen.add(tag);
  if (manifest?.id === "access/detail-sections" && actorName === manifest.actors.at(-1)) {
    const absent = ["fields-hidden-item", "fields-masked", "fields-empty", "fields-money", "fields-date", "fields-masked-date", "fields-enum-integer", "fields-masked-enum", "meta", "meta-hidden-item", "meta-absent", "status", "status-absent-see", "status-masked", "404-scope"].filter((k) => !caseSeen.has(k));
    if (absent.length > 0) fail(where, `the detail sections case pins every outcome across its actors; missing ${JSON.stringify(absent)} (D212)`);
  }
  if (manifest?.id === "access/detail-blocks" && actorName === manifest.actors.at(-1)) {
    const absent = ["absent-see", "fields-hidden-item", "fields-masked", "fields-empty", "fields-money", "fields-phone", "fields-date", "fields-datetime", "fields-number-integer", "fields-number-decimal", "fields-masked-date", "fields-percent-integer", "fields-percent-decimal", "fields-time-minutes", "fields-time-seconds", "fields-boolean-true", "fields-boolean-false", "fields-email", "fields-uuid", "fields-id", "fields-enum-string", "fields-enum-integer", "fields-masked-enum", "fields-enum-empty", "fields-masked-enum-empty", "meta", "meta-hidden-item", "meta-absent", "status", "status-absent-see", "status-masked", "media", "media-empty", "media-absent-see", "component-filtered"].filter((k) => !caseSeen.has(k));
    if (absent.length > 0) fail(where, `the detail blocks case pins every outcome across its actors; missing ${JSON.stringify(absent)} (D165, D181, D182, D183, D185, D198, D206)`);
  }
}

const signedSeen = new Map();
const lazySeen = new Map();
// D214: the natural sizes of the synthetic files of docs/fixtures.md (no size given).
const SYNTHETIC_SIZES = { text: 23, png: 70, "svg-script": 72, html: 41 };
/** D214: a served Range answers the whole file or the part. */
const RANGE_STATUSES = [200, 206];
/** D216: a served Range past the end answers the whole file or 416. */
const PAST_END_STATUSES = [200, 416];
const SIGNED_ALTERED = ["values", "truncate", "append", "repeat"];
/**
 * D134: with `media.signed` the form load lists the record's media in `media.field` `existing`,
 * each with a signed URL (ignored, captured, `no-store` on the load); the URL serves the file with
 * the D130 headers and `Referrer-Policy: no-referrer` only to the login session it was issued in,
 * within `min(ttlMinutes, 15)` minutes (D171), unaltered and unspliced; every other use is the same bare `404` with
 * `no-store`, and an actor without `see` gets no URL. An altered, spliced or cookieless step counts
 * only when the URL would otherwise still serve, so each refusal has one cause.
 */
function lintSignedMedia(where, dir, input, request, actorName, actor, protocol, files, manifest) {
  const vars = request.vars ?? {};
  for (const step of request.steps) {
    const unsignedMedia = manifest?.subject === "media" && input.media && !input.media.signed;
    // D169: the headers case sends one cookieless plain-JSON call.
    const cookielessCall = step.anonymous && manifest?.id === "access/security-headers" && step.method === "POST" && step.url.startsWith("/_xk/");
    if (cookielessCall) continue;
    if ((step.tamper || step.queryFrom || (step.anonymous && !unsignedMedia)) && !/^\{\{[a-z][a-zA-Z0-9]*\}\}$/.test(step.url)) fail(where, `step ${step.id}: tamper, queryFrom and anonymous are only on a step whose url is one placeholder (D134), anonymous also on a media step of subject media (D164)`);
    if (step.method === "HEAD" && !(unsignedMedia && pathOf(step.url).startsWith(input.media.url.split("{id}")[0])) && !(input.media?.signed && /^\{\{[a-z][a-zA-Z0-9]*\}\}$/.test(step.url))) fail(where, `step ${step.id}: HEAD is only on media steps: the media endpoint of a subject media case or a signed URL placeholder (D164)`);
    if (!["GET", "HEAD"].includes(step.method) && (step.anonymous || step.tamper || step.queryFrom)) fail(where, `step ${step.id}: tamper, queryFrom and anonymous are on GET or HEAD media steps (D134, D164)`);
    if (step.queryFrom && !Object.hasOwn(vars, step.queryFrom)) fail(where, `step ${step.id}: queryFrom ${step.queryFrom} is not declared in vars (D134)`);
  }
  const media = input.media;
  if (manifest?.id === "access/signed-media-redirect" && !media?.signed?.redirect) fail(where, "the redirect case declares media.signed.redirect (D143)");
  if (manifest?.id === "access/signed-media" && media?.signed?.redirect) fail(where, "the stream case declares no media.signed.redirect (D143)");
  if (manifest?.id === "access/signed-media-blocks" && (manifest.subject !== "detail" || !media?.signed || media.signed.redirect || media.signed.ttlMinutes <= 15 || !input.scope?.where?.length)) fail(where, "the signed media blocks case has subject detail, media.signed without redirect and ttlMinutes above 15, and a scope (D211)");
  if (manifest?.id === "access/signed-media-cells" && (manifest.subject !== "table" || !media?.signed || media.signed.redirect || media.signed.ttlMinutes <= 15 || !input.scope?.where?.length)) fail(where, "the signed media cells case has subject table, media.signed without redirect and ttlMinutes above 15, and a scope (D210)");
  if (["access/signed-media", "access/signed-media-redirect"].includes(manifest?.id) && (manifest.subject !== "form" || !media?.signed || !input.form || !input.scope?.where?.length)) fail(where, "the signed media case has subject form and declares a form, media with signed and a scope (D134)");
  for (const answer of protocol.steps) {
    if (answer.temporaryLocation && !media?.signed?.redirect) fail(where, `step ${answer.id}: temporaryLocation belongs to redirect mode (media.signed.redirect, D143)`);
  }
  if (!media?.signed) {
    if (request.steps.some((s) => s.tamper || s.queryFrom || (s.anonymous && !(manifest?.subject === "media" && media) && !(manifest?.id === "access/security-headers" && s.method === "POST" && s.url.startsWith("/_xk/"))))) fail(where, "tamper, queryFrom and anonymous belong to cases with media.signed (D134); anonymous also to subject media (D164) and to one plain-JSON call of access/security-headers (D169)");
    return;
  }
  const form = input.form;
  // D210: in a table case media.field names the media column, whose rows issue the URLs; D211: in a detail case the media block, whose page issues them.
  const blocks = manifest?.subject === "detail";
  const cells = manifest?.subject === "table" || blocks;
  const field = blocks ? (input.detail?.blocks ?? []).find((b) => b.id === media.field && b.type === "media") : cells ? (input.table?.columns ?? []).find((c) => c.name === media.field && c.type === "media") : (form?.fields ?? []).find((f) => f.name === media.field);
  if (cells ? !field : manifest?.subject !== "form" || !field || !["file", "media_gallery"].includes(field.type)) {
    fail(where, "media.signed belongs to subject form, with media.field a file or media_gallery field of the form, to subject table, with media.field a media column, or to subject detail, with media.field a media block (D134, D210, D211)");
    return;
  }
  if (blocks && (input.detail.blocks ?? []).some((b) => b.type === "media" && b.id !== media.field)) fail(where, "a signed detail case has one media block, the one media.field names (D211)");
  const listPath = cells && !blocks ? pathOf(input.table.url) : undefined;
  const pageRe = blocks ? new RegExp(`^${input.detail.url.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace("\\{key\\}", "([1-9][0-9]*)").replace("{key}", "([1-9][0-9]*)")}$`) : undefined;
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const sees = has(field.see) && has(media.see);
  // D171: a lifetime configured above 15 minutes is served for 15 at most.
  const ttl = Math.min(media.signed.ttlMinutes, 15) * 60;
  if (manifest?.id === "access/signed-media" && media.signed.ttlMinutes <= 15) fail(where, "access/signed-media configures ttlMinutes above 15, so its expired step tests the 15-minute cap (D171)");
  if (manifest?.id === "access/signed-media-redirect" && media.signed.ttlMinutes >= 15) fail(where, "access/signed-media-redirect configures ttlMinutes below 15, so a signer that ignores a shorter configured lifetime fails (D171)");
  const redirect = media.signed.redirect;
  if (redirect) {
    const host = new URL(redirect.origin).hostname;
    const covers = (id) => (manifest.leaks ?? []).some((l) => l.actors.includes(actorName) && (!l.steps || l.steps.includes(id)) && l.values.includes(host));
    for (const answer of protocol.steps) {
      // D151: an answer to another actor never reaches this one.
      if (request.steps.find((s) => s.id === answer.id)?.as) continue;
      const target = answer.status === 302 && answer.temporaryLocation;
      if (target && covers(answer.id)) fail(where, `step ${answer.id}: the storage host ${host} is in this 302's Location, so no leak entry covers it for ${actorName} (D143)`);
      if (!target && !covers(answer.id)) fail(where, `step ${answer.id}: redirect mode declares the storage hostname ${host} (the bare hostname as a leak value) for ${actorName} on every step but its 302s: the storage URL never travels in a payload (D143)`);
    }
  }
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const times = stepTimes(where, manifest.clock, request);
  const noStore = (answer) => Object.entries(answer.headers ?? {}).find(([h]) => h.toLowerCase() === "cache-control")?.[1] === "no-store";
  const db = new DatabaseSync(":memory:");
  db.exec(readText(join(dir, "seed.sql")));
  const rows = db.prepare(`SELECT * FROM "${media.table}" ORDER BY id`).all();
  const refusedPeer = peerOwnTracker();
  const issued = new Map();
  const served = new Set();
  const revokedUrls = new Set();
  const seen = new Set();
  const ended = new Set();
  let session = 0;
  request.steps.forEach((step, index) => {
    if (step.restart) session += 1;
    if (input.signOut && step.method === "POST" && step.url === input.signOut.endpoint) ended.add(session);
    const answer = answers.get(step.id);
    if (!answer) return;
    const me = stepActor(step, actor);
    const has = (ability) => !ability || (me.abilities ?? []).includes(ability);
    const sees = has(field.see) && has(media.see);
    const expect = (ok, what, tag) => {
      if (!ok) fail(where, `step ${step.id}: answers ${what} to ${step.as ?? actorName}, is ${answer.status} (D134)`);
      if (!step.as) seen.add(tag);
    };
    const path = pathOf(step.url);
    const page = blocks && step.method === "GET" ? path.match(pageRe) : null;
    if (page) {
      // D211: the page of a record in scope lists its media in the block, each with a signed URL.
      const record = recordOf(db, input, me, Number(page[1]));
      if (step.as && !(answer.status === 200 && sees && record.inScope)) fail(where, `step ${step.id}: a step as another actor is answered 200 for a page in its scope, the actor seeing ${field.id} (D151, D211)`);
      if (!record.inScope) {
        // D165: a record outside the scope has no page, so no block and no URL.
        if (!step.as) expect(answer.status === 404 && answer.body === undefined && answer.bodyFile === undefined, "the 404 for a page outside the scope (D165, D211)", "page-404-scope");
        return;
      }
      const body = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
      if (answer.status !== 200 || !Array.isArray(body?.blocks)) return;
      const at = body.blocks.findIndex((b) => b?.id === field.id);
      const block = at === -1 ? undefined : body.blocks[at];
      const mine = rows.filter((r) => String(r[media.foreignKey]) === String(record.row[input.resource.key]));
      if (!sees) {
        expect(at === -1, `a page without the ${field.id} block and no media URL (without see)`, "no-url");
        if (!step.as && has(media.see) !== has(field.see)) seen.add(has(media.see) ? "no-url-field-see" : "no-url-media-see");
        return;
      }
      const items = Array.isArray(block?.items) ? block.items : [];
      const urls = items.map((m, j) => ({ at: `/blocks/${at}/items/${j}/url`, row: mine[j], ok: typeof m?.url === "string" && Object.keys(m).length === 4 }));
      const got = items.map((m) => (m && typeof m === "object" ? Object.fromEntries(Object.entries(m).filter(([k]) => k !== "url")) : m));
      const want = mine.map((r) => ({ id: r.id, mime: r.mime, name: r.name }));
      expect((mine.length === 0 ? at === -1 : at !== -1) && canonical(got) === canonical(want) && urls.every((u) => u.ok && (answer.ignore ?? []).includes(u.at)) && (urls.length === 0 || noStore(answer)), `the ${field.id} block with the record's own media, each with an ignored signed URL, and Cache-Control: no-store; no block for a record without media (D211)`, mine.length === 0 ? "block-empty" : "url");
      for (const [name, from] of Object.entries(answer.capture ?? {})) {
        const u = urls.find((x) => x.at === from);
        if (u?.row) issued.set(name, { row: u.row, session: sessionOf(step, session), time: times[index] });
      }
      return;
    }
    if (cells && !blocks && step.method === "GET" && path === listPath) {
      if (step.as && !(answer.status === 200 && sees)) fail(where, `step ${step.id}: a step as another actor lists the rows of an actor who sees ${field.name} (D151, D210)`);
      const body = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
      if (answer.status !== 200 || !Array.isArray(body?.rows)) return;
      // D165: the column is in the table exactly for an actor holding both abilities (the running actor's own schema).
      const schema = !step.as ? files.get(`expected.${actorName}.schema.json`) : undefined;
      if (schema && (schema.columns ?? []).some((c) => c.name === field.name) !== sees) fail(where, `column ${field.name}: a signed media column is in the table exactly for actors holding its see and media.see (D165, D210)`);
      const urls = [];
      const want = [];
      const got = [];
      body.rows.forEach((row, i) => {
        const cell = row.cells?.[field.name];
        const reach = recordOf(db, input, me, row.key).inScope;
        const mine = rows.filter((r) => reach && String(r[media.foreignKey]) === String(row.key));
        if (!sees) {
          if (cell !== undefined) got.push(row.key);
          return;
        }
        // D165: a row without media has no cell; a cell is `{media}` alone.
        want.push(mine.length === 0 ? null : { media: mine.map((r) => ({ id: r.id, mime: r.mime, name: r.name })) });
        got.push(cell === undefined ? null : Object.keys(cell).length === 1 && Array.isArray(cell.media) ? { media: cell.media.map(({ url, ...rest }) => rest) } : cell);
        (cell?.media ?? []).forEach((m, j) => urls.push({ at: `/rows/${i}/cells/${field.name}/media/${j}/url`, row: mine[j], ok: typeof m.url === "string" }));
      });
      if (!sees) {
        expect(got.length === 0, `rows without a ${field.name} cell and no media URL (without see)`, "no-url");
        if (!step.as && has(media.see) !== has(field.see)) seen.add(has(media.see) ? "no-url-field-see" : "no-url-media-see");
        return;
      }
      const issuesAny = urls.length > 0;
      expect(canonical(got) === canonical(want) && urls.every((u) => u.ok && (answer.ignore ?? []).includes(u.at)) && (!issuesAny || noStore(answer)), `each row's own media with an ignored signed URL, Cache-Control: no-store`, "url");
      for (const [name, from] of Object.entries(answer.capture ?? {})) {
        const u = urls.find((x) => x.at === from);
        if (u?.row) issued.set(name, { row: u.row, session: sessionOf(step, session), time: times[index] });
      }
      return;
    }
    if (step.as && path === form?.endpoint && !(step.method === "GET" && answer.status === 200 && sees)) fail(where, `step ${step.id}: a step as another actor loads the form of an actor who sees ${field.name} (D151)`);
    if (!cells && step.method === "GET" && path === form.endpoint && answer.status === 200) {
      const key = step.url.includes("?") ? new URLSearchParams(step.url.slice(step.url.indexOf("?") + 1)).get("key") : null;
      const record = key === null ? { inScope: false } : recordOf(db, input, me, key);
      const body = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
      const at = (body?.fields ?? []).findIndex((f) => f.name === field.name);
      if (!sees) {
        expect(at === -1, `no ${field.name} field and no media URL (without see)`, "no-url");
        // D164: the field's see and the media's see are two abilities; either one alone gives no URL.
        if (!step.as && has(media.see) !== has(field.see)) seen.add(has(media.see) ? "no-url-field-see" : "no-url-media-see");
        return;
      }
      const mine = rows.filter((r) => record.inScope && String(r[media.foreignKey]) === String(record.row?.[input.resource.key]));
      const want = mine.map((r) => ({ id: r.id, mime: r.mime, name: r.name }));
      const existing = at === -1 ? undefined : body.fields[at].existing;
      const got = (existing ?? []).map(({ url, ...rest }) => rest);
      const urls = (existing ?? []).map((m, j) => `/fields/${at}/existing/${j}/url`);
      expect(at !== -1 && canonical(got) === canonical(want) && (existing ?? []).every((m) => typeof m.url === "string") && urls.every((p) => (answer.ignore ?? []).includes(p)) && (want.length === 0 || noStore(answer)), `${field.name} existing ${JSON.stringify(want)} with every url ignored, and Cache-Control: no-store on an answer that carries signed URLs`, "url");
      for (const [name, from] of Object.entries(answer.capture ?? {})) {
        const j = urls.indexOf(from);
        if (j !== -1) issued.set(name, { row: mine[j], session: sessionOf(step, session), time: times[index] });
      }
      return;
    }
    const whole = /^\{\{([a-z][a-zA-Z0-9]*)\}\}$/.exec(step.url);
    if (!whole || !["GET", "HEAD"].includes(step.method)) return;
    if (sendsXitekit(step)) fail(where, `step ${step.id}: a media step sets headers without X-Xitekit, as an <img> or a download link does (D130)`);
    const grant = issued.get(whole[1]);
    const bare = answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined && answer.file === undefined;
    // D164: HEAD and Range run every check of the signed URL; HEAD answers the same headers without the file.
    const headOnly = step.method === "HEAD";
    const ranged = headerOf(step, "Range") !== undefined;
    if (headOnly && ranged) fail(where, `step ${step.id}: HEAD or Range, not both, so each method is seen on its own (D164)`);
    if (ranged && !rangeWellFormed(step)) fail(where, `step ${step.id}: a Range is one range, a suffix, an open-ended range or a set of ranges, and If-Range a quoted entity tag with one range bytes=<start>-<end> (D220, D221)`);
    if (step.as && (headOnly || ranged)) fail(where, `step ${step.id}: HEAD and Range steps are the actor's own (D164)`);
    const refused = (cause) => {
      if (headOnly && !step.as) seen.add("head-404").add(`head-404-${cause}`);
      // D164: a Range is pinned on a URL that was altered, so the range path is seen to verify the signature.
      if (ranged) {
        // D217: a ranged refusal never tells the size and counts only for itself, so every check is seen on the range path.
        const asked = /^bytes=([0-9]{1,6})-([0-9]{1,6})$/.exec(headerOf(step, "Range") ?? "");
        const [askStart, askEnd, refusedSize] = asked && grant?.row ? [Number(asked[1]), Number(asked[2]), SYNTHETIC_SIZES[grant.row.kind]] : [NaN, NaN, NaN];
        const altered = [...SIGNED_ALTERED, "spliced", "guest"].includes(cause);
        // D219: a tail or a reversed range refused on an altered URL counts only for its own shape, as a range past the end (D217); any other shaped refusal counts for nothing.
        const shapeOf = askStart >= refusedSize ? (askStart <= askEnd ? "range-past-404" : "range-reversed-past-404") : askStart > askEnd ? "range-reversed-404" : askEnd >= refusedSize ? "range-tail-404" : null;
        // D221: a suffix, open-ended or multi-range request or an If-Range refused on an altered URL counts only for its own shape (D220 forms); for any other cause it counts for nothing.
        const d220 = rangeShape(step);
        // D221: only a modelled form on a URL whose signature or values were altered counts for its shape (a guest or spliced refusal proves another check).
        // D239: a multi-range counts only when every member lies inside the file, and an If-Range only with a range inside it, so the server's own path for the form is taken.
        const fileSize = grant?.row ? SYNTHETIC_SIZES[grant.row.kind] : NaN;
        const members = (headerOf(step, "Range") ?? "").replace(/^bytes=/, "").split(",").map((m) => /^\s*([0-9]+)-([0-9]+)\s*$/.exec(m));
        const inside = (m, whole) => m && Number(m[1]) <= Number(m[2]) && Number(m[1]) < fileSize && (!whole || Number(m[2]) < fileSize);
        const modelled = d220 === "multi" ? members.every((m) => inside(m, false)) : d220 === "if-range" ? members.length === 1 && inside(members[0], true) : !["suffix", "open"].includes(d220) || (grant?.row && askedRange(headerOf(step, "Range"), fileSize));
        // D239, D240: refused for another login session, past its lifetime, after a sign-out or after an access change, a modelled form or a tail or reversed range counts for its own shape and that cause.
        const later = ["session", "expired", "signed-out", "revoked-see", "revoked-scope"].includes(cause);
        const shape = d220 ? (SIGNED_ALTERED.includes(cause) && modelled ? `range-${d220}-404` : later && modelled ? `range-${d220}-404-${cause}` : "range-shaped-404") : later && ["range-tail-404", "range-reversed-404", "range-past-404"].includes(shapeOf) ? `${shapeOf}-${cause}` : shapeOf && (altered || shapeOf === "range-past-404") ? shapeOf : shapeOf ? "range-shaped-404" : null;
        // D240: a ranged refusal after losing the media's see, sent before any plain one, so the range path re-checks access itself.
        if (cause === "revoked-see" && !seen.has("404-revoked-see")) seen.add("range-before-plain-revoked-see");
        if (!step.as && !shapeOf && !d220 && altered) seen.add("range-404");
        const contentRange = Object.entries(answer.headers ?? {}).find(([h]) => h.toLowerCase() === "content-range");
        return expect(answer.status === 404 && bare && noStore(answer) && contentRange !== undefined && contentRange[1] === null, `a bare 404 with Cache-Control: no-store and Content-Range pinned absent (${cause}, D217)`, shape ?? `range-404-${cause}`);
      }
      return expect(answer.status === 404 && bare && noStore(answer), `a bare 404 with Cache-Control: no-store (${cause})`, `404-${cause}`);
    };
    if (!grant) {
      if (accessChanged(step) && [...issued.values()].some((g) => !otherActor(g.session))) fail(where, `step ${step.id}: after an access change ${actorName}, who was issued URLs, presents one of them, so the change is the only cause (D153)`);
      return refused("unissued");
    }
    if (step.jarFrom !== undefined) {
      // D162: the cookies of the login session that signed out; the URL is that session's own, live and unaltered.
      if (grant.session !== session || otherActor(grant.session) || times[index] >= grant.time + ttl || step.tamper || step.queryFrom || step.anonymous || step.as) fail(where, `step ${step.id}: a URL sent with the signed-out session's cookies was issued in that login session, is live and unaltered, so the sign-out is the only cause (D162)`);
      return refused("signed-out");
    }
    const binding = bindingCause(grant.session, step, session);
    if (accessChanged(step) && (binding || times[index] >= grant.time + ttl || step.tamper || step.queryFrom || step.anonymous)) fail(where, `step ${step.id}: after an access change a URL is sent live, unaltered and in its own login session, so the change is the only cause (D153)`);
    if (step.as && (binding || step.tamper || step.queryFrom || step.anonymous || times[index] >= grant.time + ttl)) fail(where, `step ${step.id}: a step as another actor uses only that actor's own live URL, unaltered (D151)`);
    if (binding === "peer") {
      const owner = grant.row ? db.prepare(`SELECT * FROM "${input.resource.table}" WHERE "${input.resource.key}" = ?`).get(grant.row[media.foreignKey]) : undefined;
      if (times[index] >= grant.time + ttl || step.tamper || step.queryFrom || step.anonymous || !owner || !recordOf(db, input, actor, owner[input.resource.key]).inScope) fail(where, `step ${step.id}: another actor's URL is sent live and unaltered, for media of a record ${actorName} may see, so the actor is the only cause (D151)`);
      if (!sees) return refused("unissued");
      refusedPeer.refuse(whole[1]);
      return refused("peer");
    }
    if (step.as) refusedPeer.own(whole[1]);
    const live = !binding && times[index] < grant.time + ttl;
    const changes = [step.tamper, step.queryFrom, step.anonymous].filter((v) => v !== undefined).length;
    if (changes > 1) fail(where, `step ${step.id}: one of tamper, queryFrom and anonymous per step, so the refusal has one cause (D134)`);
    const altered = step.tamper ? step.tamper : step.queryFrom ? "spliced" : step.anonymous ? "guest" : undefined;
    if (altered) {
      if (!live) fail(where, `step ${step.id}: a ${altered} step uses a URL that would be refused anyway (another login session or expired); the refusal must have one cause (D134)`);
      if (step.queryFrom) {
        const other = issued.get(step.queryFrom);
        if (!other || other.row.id === grant.row.id || other.session !== session || otherActor(other.session) || times[index] >= other.time + ttl) fail(where, `step ${step.id}: queryFrom names a live URL of another media captured by ${actorName} in this login session (D134)`);
      }
      return refused(altered);
    }
    if (binding) {
      if (times[index] >= grant.time + ttl) fail(where, `step ${step.id}: a URL of another login session that has also expired; the refusal must have one cause (D134)`);
      if (ended.has(grant.session)) fail(where, `step ${step.id}: a URL of another login session that has also signed out; the refusal must have one cause (D134, D239)`);
      return refused("session");
    }
    if (times[index] >= grant.time + ttl) {
      if (times[index] < grant.time + ttl + 60 && !step.as && !ranged) seen.add("expired-near");
      // D238: a ranged expired step sits in the first minute past the lifetime, so a range layer that skips the D171 cap cannot pass.
      if (ranged && times[index] >= grant.time + ttl + 60) fail(where, `step ${step.id}: a ranged expired step is sent in the first minute after min(ttlMinutes, 15) (D238)`);
      return refused("expired");
    }
    if (accessChanged(step)) {
      // D153: the media endpoint re-checks see and the record's scope for the access the actor has now.
      if (!served.has(whole[1])) fail(where, `step ${step.id}: a URL sent after an access change must have been served to ${actorName}, unaltered, before the change (D153)`);
      const reach = recordOf(db, input, me, grant.row[media.foreignKey]).inScope;
      if (!sees && !reach) fail(where, `step ${step.id}: after an access change the actor lacks the media's see and the record's scope at once; each cause alone (D153)`);
      if (!sees || !reach) revokedUrls.add(whole[1]);
      if (!sees && has(field.see)) seen.add("404-revoked-media-see");
      if (!sees) return refused("revoked-see");
      if (!reach) return refused("revoked-scope");
      // D153: the profile differs from the running actor's own access, so the adapter really wrote a change.
      if (canonical([me.roles, me.abilities, me.attributes]) === canonical([actor.roles, actor.abilities, actor.attributes])) fail(where, `step ${step.id}: a profile served after an access change differs from ${actorName}'s own roles, abilities or attributes (D153)`);
      seen.add(revokedUrls.has(whole[1]) ? "200-restored" : "200-after-change");
    }
    const row = grant.row;
    const headers = Object.fromEntries(Object.entries(answer.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const inline = INLINE_MEDIA.has(row.mime);
    const disposition = inline ? true : headers["content-disposition"] === `attachment; filename="${row.name}"`;
    if (ranged) {
      // D217: a Range on a live, unaltered URL is served after every check of the signed URL, as on the media endpoint (D214, D216).
      if (accessChanged(step) || step.as) fail(where, `step ${step.id}: a served Range step is the actor's own, sent before any access change (D217)`);
      const d220 = rangeShape(step);
      if (["suffix", "open"].includes(d220) && !askedRange(headerOf(step, "Range"), SYNTHETIC_SIZES[row.kind])) return fail(where, `step ${step.id}: a served suffix range asks at least one byte and a served open-ended range starts inside the file; bytes=-0 and an open-ended range from the end on are not modelled (D220, D221)`);
      if (d220 && !redirect) {
        // D221: the D220 forms on a live signed URL answer as on the media endpoint, with the signed answer's Referrer-Policy.
        const size = SYNTHETIC_SIZES[row.kind];
        const common = headers["content-type"] === row.mime && headers["x-content-type-options"] === "nosniff" && headers["cache-control"] === "no-store" && headers["content-security-policy"] === MEDIA_CSP && headers["cross-origin-resource-policy"] === "same-origin" && headers["access-control-allow-origin"] === null && headers["referrer-policy"] === "no-referrer" && disposition && answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined;
        if (d220 === "if-range" || d220 === "multi") {
          return expect(common && answer.status === 200 && answer.statusIn === undefined && answer.file?.kind === row.kind && answer.file.range === undefined && headers["content-range"] === null && (d220 !== "if-range" || (headers.etag === null && headers["last-modified"] === null)), `the D130 headers plus Referrer-Policy: no-referrer, 200 and the whole ${row.kind} file with Content-Range pinned absent${d220 === "if-range" ? ", and ETag and Last-Modified pinned absent" : ""} (D221: ${d220 === "if-range" ? "an If-Range never matches a media answer" : "a multi-range is answered with the whole file"}, on a signed URL)`, `range-${d220}-served`);
        }
        const want = askedRange(headerOf(step, "Range"), size);
        const part = canonical(answer.statusIn ?? []) === canonical(RANGE_STATUSES) && answer.file?.kind === row.kind && answer.file.range?.start === want.start && answer.file.range?.end === want.end && headers["content-range"] === undefined;
        return expect(common && part, `the D130 headers plus Referrer-Policy: no-referrer, statusIn ${JSON.stringify(RANGE_STATUSES)} and file ${row.kind} with range ${want.start}-${want.end} (D221: ${d220 === "suffix" ? "the last bytes of a suffix range" : "an open-ended range to the last byte"}, on a signed URL)`, `range-${d220}-served`);
      }
      const asked = /^bytes=([0-9]{1,6})-([0-9]{1,6})$/.exec(headerOf(step, "Range"));
      const size = SYNTHETIC_SIZES[row.kind];
      const start = asked ? Number(asked[1]) : NaN;
      const end = asked ? Number(asked[2]) : NaN;
      const past = asked && start <= end && start >= size;
      // D219: the D218 shapes on a signed URL: a reversed range starting inside the file, a range from inside the file to past its end.
      const reversed = asked && start > end && start < size;
      const tail = asked && start <= end && start < size && end >= size;
      if (!d220 && (!asked || !(past || reversed || tail || (start <= end && end < size)))) return fail(where, `step ${step.id}: a served Range is one range bytes=<start>-<end> inside the ${size}-byte ${row.kind} file, starting past its end (D217), reversed with a start inside it or running from inside it past its end (D219)`);
      if (redirect) {
        // D217: in redirect mode the Range goes to the storage: the same 302, never the bytes.
        const want = { dispositionParam: redirect.dispositionParam, ...(inline ? {} : { disposition: `attachment; filename="${row.name}"` }), expiresParam: redirect.expiresParam, maxSeconds: Math.min(redirect.maxSeconds, grant.time + ttl - times[index]), origin: redirect.origin, path: `/${media.table}/${row.id}/${row.name}` };
        return expect(answer.status === 302 && bare && canonical(answer.temporaryLocation) === canonical(want) && headers["cache-control"] === "no-store" && headers["referrer-policy"] === "no-referrer" && headers["access-control-allow-origin"] === null && headers["content-range"] === null, `the same 302 as without the Range (temporaryLocation ${JSON.stringify(want)}), no body, Cache-Control: no-store, Referrer-Policy: no-referrer, no Access-Control-Allow-Origin and Content-Range pinned absent (D217)`, d220 ? `range-${d220}-302` : "range-302");
      }
      const common = headers["content-type"] === row.mime && headers["x-content-type-options"] === "nosniff" && headers["cache-control"] === "no-store" && headers["content-security-policy"] === MEDIA_CSP && headers["cross-origin-resource-policy"] === "same-origin" && headers["access-control-allow-origin"] === null && headers["referrer-policy"] === "no-referrer" && disposition && headers["content-range"] === undefined;
      const statuses = past || reversed ? PAST_END_STATUSES : RANGE_STATUSES;
      const pinned = canonical(answer.statusIn ?? []) === canonical(statuses) && answer.file?.kind === row.kind && answer.file.range?.start === start && answer.file.range?.end === end;
      return expect(common && pinned && answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined, `the D130 headers plus Referrer-Policy: no-referrer, statusIn ${JSON.stringify(statuses)} and file ${row.kind} with range ${start}-${end} (D217)${reversed ? ", a reversed range answered as one past the end (D219)" : tail ? ", a range running past the end of the file (D219)" : ""}`, past ? "range-past-served" : reversed ? "range-reversed-served" : tail ? "range-tail-served" : inline ? "range-served-inline" : "range-served-attachment");
    }
    if (headOnly) {
      if (accessChanged(step)) fail(where, `step ${step.id}: a HEAD step is sent before any access change (D164)`);
    } else {
      if (times[index] >= grant.time + ttl - 60 && !step.as) seen.add("late");
      if (grant.time > times[0] && !step.as) seen.add("issued-later");
    }
    if (!headOnly) served.add(whole[1]);
    if (redirect) {
      const want = {
        dispositionParam: redirect.dispositionParam,
        ...(inline ? {} : { disposition: `attachment; filename="${row.name}"` }),
        expiresParam: redirect.expiresParam,
        maxSeconds: Math.min(redirect.maxSeconds, grant.time + ttl - times[index]),
        origin: redirect.origin,
        path: `/${media.table}/${row.id}/${row.name}`,
      };
      if (headOnly) seen.add("head-ok");
      expect(answer.status === 302 && bare && canonical(answer.temporaryLocation) === canonical(want) && headers["cache-control"] === "no-store" && headers["referrer-policy"] === "no-referrer" && headers["access-control-allow-origin"] === null, `302 to the temporary storage URL of media ${row.id} (temporaryLocation ${JSON.stringify(want)}: the lifetime is the smaller of maxSeconds and what is left of the signed URL) with no body, Cache-Control: no-store, Referrer-Policy: no-referrer and no Access-Control-Allow-Origin (D143)`, headOnly ? "head-ok" : inline ? "302-inline" : "302-attachment");
      return;
    }
    if (headOnly) seen.add("head-ok");
    expect(answer.status === 200 && (headOnly ? bare : answer.file?.kind === row.kind) && headers["content-type"] === row.mime && headers["x-content-type-options"] === "nosniff" && headers["cache-control"] === "no-store" && headers["content-security-policy"] === MEDIA_CSP && headers["cross-origin-resource-policy"] === "same-origin" && headers["access-control-allow-origin"] === null && headers["referrer-policy"] === "no-referrer" && disposition, `200 with the stored ${row.kind} file and the D130 headers plus Referrer-Policy: no-referrer${inline ? "" : ` and Content-Disposition: attachment; filename="${row.name}"`}${headOnly ? ", and no body (HEAD, D164)" : ""}`, headOnly ? "head-ok" : inline ? "200-inline" : "200-attachment");
  });
  db.close();
  if (refusedPeer.ok()) seen.add("peer-own");
  // D210: a media cells case pins the issuing rows and one refusal of each kind; the form cases pin every one.
  if (cells && new Set([...served].map((name) => String(issued.get(name)?.row?.[media.foreignKey]))).size > 1) seen.add("rows-served");
  const need = cells ? (sees ? ["url", "200-inline", "200-attachment", "404-values", "404-spliced", "404-guest", "404-session", "404-expired", "404-unissued", "late", "expired-near", "issued-later", ...(["access/signed-media-cells", "access/signed-media-blocks"].includes(manifest?.id) ? ["404-peer", "peer-own", "rows-served", "range-served-inline", "range-served-attachment", "range-404-values", "range-404-guest", "range-404-session", "range-404-spliced", "range-404-peer", "range-404-expired"] : [])] : ["no-url", "404-unissued"]) : [...(sees ? ["url", ...(media.signed.redirect ? ["302-inline", "302-attachment"] : ["200-inline", "200-attachment"]), ...SIGNED_ALTERED.map((m) => `404-${m}`), "404-spliced", "404-guest", "404-session", "404-expired", "404-unissued", "late", "expired-near", "issued-later", ...(["access/signed-media", "access/signed-media-redirect"].includes(manifest?.id) ? ["404-peer", "peer-own", "404-revoked-see", "404-revoked-scope", "200-after-change", "200-restored", "404-signed-out", ...(media.signed.redirect ? ["range-302"] : ["range-served-inline", "range-served-attachment", "range-past-served", "range-tail-served", "range-reversed-served", "range-tail-404", "range-reversed-404", ...D220_SHAPES.flatMap((x) => [`range-${x}-served`, `range-${x}-404`]), ...["tail", "reversed", "past", ...D220_SHAPES].flatMap((x) => ["session", "expired", "signed-out", "revoked-see", "revoked-scope"].map((c) => `range-${x}-404-${c}`)), "range-404-signed-out", "range-before-plain-revoked-see"]), "range-404-expired", "range-404-session", "range-404-revoked-see", "range-404-revoked-scope", "range-past-404"] : [])] : ["no-url", "404-unissued"])];
  const missing = need.filter((k) => !seen.has(k));
  if (missing.length > 0) fail(where, `the signed media case pins every outcome for ${actorName}; missing ${JSON.stringify(missing)} (a 200 in the last minute of a URL issued after the clock moved, and a 404 in the first minute after min(ttlMinutes, 15), count as late, issued-later and expired-near, D134)`);
  const caseSeen = signedSeen.get(dir) ?? new Set();
  signedSeen.set(dir, caseSeen);
  for (const tag of seen) caseSeen.add(tag);
  if (["access/signed-media", "access/signed-media-redirect"].includes(manifest?.id) && actorName === manifest.actors.at(-1)) {
    const absent = [media.signed.redirect ? "302-inline" : "200-inline", "404-values", "404-spliced", "404-guest", "404-session", "404-expired", "no-url", "404-unissued", "head-ok", "head-404", "head-404-guest", "head-404-session", "range-404", "no-url-field-see", "no-url-media-see", "404-revoked-media-see"].filter((k) => !caseSeen.has(k));
    if (absent.length > 0) fail(where, `the signed media case pins every outcome across its actors; missing ${JSON.stringify(absent)} (D134)`);
  }
  if (manifest?.id === "access/signed-media-blocks" && actorName === manifest.actors.at(-1)) {
    const absent = ["url", "200-inline", "200-attachment", "404-values", "404-spliced", "404-guest", "404-session", "404-expired", "404-peer", "peer-own", "rows-served", "no-url", "no-url-field-see", "no-url-media-see", "page-404-scope", "block-empty", "range-served-inline", "range-served-attachment", "range-404-values", "range-404-guest", "range-404-session", "range-404-spliced", "range-404-peer", "range-404-expired"].filter((k) => !caseSeen.has(k));
    if (absent.length > 0) fail(where, `the signed media blocks case pins every outcome across its actors; missing ${JSON.stringify(absent)} (D211, D237, D238)`);
  }
  if (manifest?.id === "access/signed-media-cells" && actorName === manifest.actors.at(-1)) {
    const absent = ["url", "200-inline", "200-attachment", "404-values", "404-spliced", "404-guest", "404-session", "404-expired", "404-peer", "peer-own", "rows-served", "no-url", "no-url-field-see", "no-url-media-see", "range-served-inline", "range-served-attachment", "range-404-values", "range-404-guest", "range-404-session", "range-404-spliced", "range-404-peer", "range-404-expired"].filter((k) => !caseSeen.has(k));
    if (absent.length > 0) fail(where, `the signed media cells case pins every outcome across its actors; missing ${JSON.stringify(absent)} (D210, D237, D238)`);
  }
}

/** docs/security.md §5, D74, D135: an answer that hands over a created secret is never stored by a cache. */
function lintSecretNoStore(where, actorName, protocol, files) {
  for (const answer of protocol.steps) {
    const body = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
    const carries = body?.secret !== undefined || (answer.has ?? []).some((p) => p === "/secret" || p.startsWith("/secret/")) || Object.keys(answer.bodyValues ?? {}).some((p) => p === "/secret" || p.startsWith("/secret/"));
    if (!carries || typeof answer.schema !== "string" || !answer.schema.endsWith("saveResponse")) continue;
    const cache = Object.entries(answer.headers ?? {}).find(([h]) => h.toLowerCase() === "cache-control")?.[1];
    if (cache !== "no-store") fail(where, `step ${answer.id}: a save answer that carries secret pins Cache-Control: no-store, for ${actorName} (docs/security.md §5, D135)`);
  }
}

/**
 * D160: a form that declares `secret` creates one with every create save. A valid create answers
 * exactly 200 `saveResponse` `{status: "created", model, secret}` with the next key and the
 * declared label, its value the only ignored pointer and captured (the runner then scans every
 * later answer, headers included, for it); every other answer carries no secret: `400` without
 * `X-Xitekit`, a bare `403` without the save ability, a `422` for a blank required field, loads.
 * A writer's case loads the form, gets a `422` and a `400` after its last create, and another
 * actor's create (D151) is scanned for in the running actor's later answers.
 */
const secretCarried = (answer, files) => {
  const body = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
  return (body && typeof body === "object" && body.secret !== undefined) || (answer.has ?? []).some((p) => p === "/secret" || p.startsWith("/secret/")) || Object.keys(answer.bodyValues ?? {}).some((p) => p === "/secret" || p.startsWith("/secret/"));
};
function lintCreatedSecret(where, dir, input, request, actorName, actor, protocol, files, manifest, actors) {
  const form = input.form;
  const secret = form?.secret;
  const required = manifest?.id === "access/created-secret";
  if (required && (!secret || !input.resource)) fail(where, "the required case access/created-secret declares a form with secret and a resource (D160)");
  if (!secret) {
    for (const answer of protocol.steps) if (Object.values(answer.capture ?? {}).includes("/secret/value")) fail(where, `step ${answer.id}: /secret/value is captured only in a case whose form declares secret (D160)`);
    return;
  }
  if (form.mode === "page") fail(where, "form.secret belongs to a plain-JSON form, never a page form: a created secret is only in a JSON save answer (D74, D160)");
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const db = new DatabaseSync(":memory:");
  db.exec(readText(join(dir, "seed.sql")));
  const table = input.resource.table;
  const nextKey = (db.prepare(`SELECT MAX("${input.resource.key}") AS id FROM "${table}"`).get().id ?? 0) + 1;
  const labelColumn = input.resource.label;
  const seeded = db.prepare(`SELECT "${input.resource.key}" AS id, "${labelColumn}" AS label FROM "${table}" ORDER BY "${input.resource.key}"`).all().map((r) => [r.id, r.label]);
  db.close();
  // D195: a table over the created rows, loaded after the creates in the same login session.
  const listing = input.table;
  if (required && !listing) fail(where, "the required case access/created-secret declares a table over the created rows (D195)");
  // D200: the detail page of a created row, visited after the creates in the same login session.
  const detailPage = input.detail;
  if (required && !detailPage?.blocks) fail(where, "the required case access/created-secret declares a detail page of the created rows (D200)");
  const detailRe = detailPage?.blocks ? new RegExp(`^${detailPage.url.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace("{key}", "([1-9][0-9]*)")}$`) : null;
  const detailColumns = new Map((listing?.columns ?? []).map((c) => [c.name, c]));
  const keyColumn = detailColumns.get(input.resource.key);
  if (detailPage?.blocks && (!detailPage.url.includes("{key}") || detailPage.title !== labelColumn || keyColumn?.format !== "id" || !detailPage.blocks.some((b) => b.fields?.includes(input.resource.key) && b.fields.includes(labelColumn)) || detailPage.meta || detailPage.status || detailPage.activity || detailPage.widgets || detailPage.blocks.some((b) => b.type !== "fields" || b.see || (b.fields ?? []).some((f) => ![input.resource.key, labelColumn].includes(f) || !detailColumns.has(f) || detailColumns.get(f).see || detailColumns.get(f).sensitive || ![undefined, "id"].includes(detailColumns.get(f).format))))) {
    fail(where, "the detail page of a created-secret case has a {key} URL, the label as title and only fields blocks of the key (an id column) and label table columns, one listing both, without see, sensitive values, status, meta, activity or widgets (D200)");
  }
  let createSession;
  let lastOwnKey;
  let visitXk;
  const secretNames = [];
  const created = [];
  const seen = new Set();
  let lastOwn = -1;
  const at = new Map();
  // D180: the login session of the last own create, and the bodies of the own creates.
  let session = 0;
  let createdIn;
  let firstBody;
  let plainLoad;
  const captureNames = new Set();
  request.steps.forEach((step, index) => {
    if (step.restart) session += 1;
    const answer = answers.get(step.id);
    if (!answer) return;
    const me = stepActor(step, actor);
    const may = (ability) => !ability || (me.abilities ?? []).includes(ability);
    const path = pathOf(step.url);
    const mark = (tag) => {
      seen.add(tag);
      at.set(tag, Math.max(at.get(tag) ?? -1, index));
    };
    if (step.method !== "POST" || path !== form.endpoint) {
      if (secretCarried(answer, files)) fail(where, `step ${step.id}: only a create save answers secret, never a load or another call, to ${actorName} (D74, D160)`);
      if (listing && step.method === "GET" && path === listing.url && !step.url.includes("?") && !step.as) {
        const header = (name) => Object.entries(step.headers ?? {}).find(([h]) => h.toLowerCase() === name)?.[1];
        const partial = ["x-inertia-partial-data", "x-inertia-partial-component", "x-inertia-partial-except"].some((h) => header(h) !== undefined);
        const visit = header("x-inertia") === "true" && !partial && header("x-xitekit") === undefined;
        const plain = header("x-inertia") === undefined && sendsXitekit(step);
        if (visit || plain) {
          const raw = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
          const data = visit ? raw?.props?.data : raw;
          if (visit) visitXk = raw?.props?.xk;
          const want = [...seeded, ...created.map((r) => [r.id, r[labelColumn]])];
          const got = (data?.rows ?? []).map((r) => [r.key, r.cells?.[labelColumn]?.v]);
          const names = listing.columns.map((c) => c.name).sort();
          const exact = (data?.rows ?? []).every((r) => canonical(Object.keys(r.cells ?? {}).sort()) === canonical(names));
          const schemaOk = !visit || canonical(raw?.props?.schema?.columns) === canonical(listing.columns);
          if (answer.status !== 200 || canonical(got) !== canonical(want) || !exact || data?.meta?.total !== want.length || !schemaOk) {
            fail(where, `step ${step.id}: a load of the table over the created rows answers ${actorName} 200 with every row, created ones included, ${JSON.stringify(want)}, exactly the declared columns and meta.total ${want.length} (D195)`);
          } else if (created.length > 0 && session === createSession) {
            mark(visit ? "visit-after-create" : "table-after-create");
          }
        }
      }
      const detailMatch = detailRe && step.method === "GET" && !step.as && !step.url.includes("?") ? path.match(detailRe) : null;
      const visitHeaders = step.headers === undefined || canonical(step.headers) === canonical({ "X-Inertia": "true" });
      if (detailMatch && visitHeaders) {
        const key = Number(detailMatch[1]);
        const row = created.find((r) => r.id === key) ?? (seeded.some(([id]) => id === key) ? { id: key, [labelColumn]: seeded.find(([id]) => id === key)[1] } : undefined);
        const body = answer.body;
        // The whole answer is pinned: nothing ignored or matched loosely, so a value derived from the secret cannot slip by.
        if (["ignore", "has", "bodyValues", "bodyFile", "statusIn", "headers", "headersLike"].some((k) => answer[k] !== undefined)) fail(where, `step ${step.id}: the detail page of a created-secret case is pinned whole, without ignore, has, bodyValues, bodyFile, statusIn or headers (D200)`);
        if (!row) {
          if (answer.status !== 404 || body !== undefined) fail(where, `step ${step.id}: the detail page of a key with no row answers ${actorName} a bare 404, is ${answer.status} (D200)`);
          return;
        }
        const cell = (name) => (detailColumns.get(name).format === "id" ? { format: "id", v: row[name === input.resource.key ? "id" : name] } : { v: name === input.resource.key ? row.id : row[name] });
        const blocks = detailPage.blocks.map((b) => ({ id: b.id, items: b.fields.map((name) => ({ label: detailColumns.get(name).title ?? name, name, value: cell(name) })), ...(b.title ? { title: b.title } : {}), type: "fields" }));
        const want = { $v: 1, blocks, endpoint: detailPage.endpoint.replace("{key}", String(key)), id: detailPage.id, kind: "detail", model: { key }, title: row[labelColumn] };
        if (answer.status !== 200 || answer.schema !== "page.schema.json" || body?.component !== "Xitekit" || body?.url !== path || canonical(body?.props?.schema) !== canonical(want) || canonical(Object.keys(body?.props ?? {}).sort()) !== canonical(["errors", "schema", "xk"]) || canonical(Object.keys(body ?? {}).sort()) !== canonical(["component", "props", "url", "version"]) || canonical(body?.props?.errors) !== canonical({}) || visitXk === undefined || canonical(body?.props?.xk) !== canonical(visitXk)) {
          fail(where, `step ${step.id}: the detail page of row ${key} answers ${actorName} 200 with the whole page (component, props, url and version), props exactly errors {}, schema and the xk of the table visit before it, and the schema ${JSON.stringify(want)} (D200)`);
        } else if (session === createSession) {
          const made = created.find((r) => r.id === key);
          // The own page is the latest own create's, where a create-then-open flow would show the key.
          if (made?.peer) mark("detail-peer-after-create");
          else if (made && key === lastOwnKey) mark("detail-own-after-create");
        }
        return;
      }
      // D213: a plain-JSON keyed load (exactly one `key`, a positive integer) of the secret form, after the creates,
      // answers the unkeyed form, the row's edit load or a bare 404, never the secret; other queries stay unmodelled.
      const query = step.url.includes("?") ? new URLSearchParams(step.url.slice(step.url.indexOf("?") + 1)) : null;
      const keyText = query && [...query.keys()].length === 1 ? query.get("key") : null;
      if (step.method === "GET" && path === form.endpoint && keyText !== null && /^[1-9][0-9]{0,14}$/.test(keyText) && !step.as && sendsXitekit(step) && headerOf(step, "X-Inertia") === undefined) {
        const key = Number(keyText);
        const loose = ["has", "bodyValues", "statusIn", "headersLike", "capture"].filter((k) => answer[k] !== undefined);
        if (loose.length > 0) fail(where, `step ${step.id}: a keyed load of the secret form is pinned whole, without ${loose.join(", ")} (D213)`);
        const bodyless = answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined && answer.ignore === undefined;
        if (!may(form.save)) {
          if (answer.status !== 403 || !bodyless) fail(where, `step ${step.id}: a keyed load of the secret form answers ${actorName}, without ${form.save}, a bare 403, is ${answer.status} (D160, D213)`);
          return;
        }
        const row = created.find((r) => r.id === key) ?? (seeded.some(([id]) => id === key) ? { id: key, [labelColumn]: seeded.find(([id]) => id === key)[1] } : undefined);
        const body = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
        const formSchema = answer.status === 200 && answer.schema === "form.schema.json";
        const sameAsPlain = formSchema && plainLoad !== undefined && canonical(body) === canonical(plainLoad) && answer.ignore === undefined;
        const bare404 = answer.status === 404 && bodyless;
        // The edit load is the unkeyed form with the row's model and label value, nothing else; updatedAt is an instant.
        const updatedAt = body?.model?.updatedAt;
        const editWant = plainLoad === undefined || row === undefined ? undefined : { ...plainLoad, model: { key, ...(updatedAt === undefined ? {} : { updatedAt }) }, values: { [labelColumn]: row[labelColumn] } };
        const editLoad = formSchema && editWant !== undefined && canonical(body) === canonical(editWant) && (updatedAt === undefined || (typeof updatedAt === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z$/.test(updatedAt))) && canonical(answer.ignore ?? []) === canonical(updatedAt === undefined ? [] : ["/model/updatedAt"]);
        if (!(sameAsPlain || bare404 || editLoad)) {
          fail(where, `step ${step.id}: a keyed load of the secret form answers ${actorName} the unkeyed load's form, the row's edit load (that form with model {key: ${key}} and an optional updatedAt instant, the only ignored pointer, and values exactly its ${labelColumn}) or a bare 404, under form.schema.json and pinned whole (D213)`);
        } else if (session === createSession && created.length > 0) {
          const made = created.find((r) => r.id === key);
          mark(!row ? "load-keyed-unknown" : made?.peer ? "load-keyed-peer" : made && key === lastOwnKey ? "load-keyed-own" : "load-keyed-seeded");
        }
        return;
      }
      if (step.method === "GET" && path === form.endpoint && !step.url.includes("?") && !step.as && answer.status === 200) {
        plainLoad = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
        mark("load");
        if (createdIn !== undefined && session > createdIn) mark("load-new-session");
      }
      return;
    }
    if (step.url.includes("?")) fail(where, `step ${step.id}: a create save of a secret form names no query (D160)`);
    const no = (status, tag, extra = true) => {
      if (answer.status !== status || secretCarried(answer, files) || !extra) fail(where, `step ${step.id}: the create save answers ${status} without a secret to ${actorName}, is ${answer.status} (D160)`);
      if (!step.as) mark(tag);
    };
    const values = step.body?.values ?? {};
    const blank = form.fields.some((f) => f.required && (values[f.name] === undefined || values[f.name] === null || String(values[f.name]).trim() === ""));
    // D197: an Inertia submit (D48: X-Inertia: true) could only carry the secret into a page, a flash or
    // xk.notify, so it is refused before any key is made, with or without X-Xitekit. Only a valid body counts.
    if (headerOf(step, "X-Inertia") === "true") {
      if (answer.status !== 400 || secretCarried(answer, files)) fail(where, `step ${step.id}: an Inertia submit of a secret form answers 400 without a secret to ${actorName}, is ${answer.status} (D197)`);
      if (!step.as && !blank) mark(sendsXitekit(step) ? "inertia-400" : "inertia-only-400");
      return;
    }
    if (!sendsXitekit(step)) return no(400, "400");
    if (!may(form.save)) return no(403, "403", answer.body === undefined && answer.bodyFile === undefined);
    if (blank) return no(422, "422", answer.schema === "validation-error.schema.json");
    const body = answer.body;
    const key = nextKey + created.length;
    const want = { model: { key, label: values[labelColumn] }, secret: { label: secret.label, value: body?.secret?.value }, status: "created" };
    if (answer.status !== 200 || answer.schema !== "form.schema.json#/$defs/saveResponse") fail(where, `step ${step.id}: a valid create answers 200 saveResponse to ${actorName} (D160)`);
    else if (body?.secret?.label !== secret.label || typeof body.secret.value !== "string") fail(where, `step ${step.id}: the created secret carries the declared label ${JSON.stringify(secret.label)} and a value (D160)`);
    else if (canonical(body) !== canonical(want)) fail(where, `step ${step.id}: the create answers exactly ${JSON.stringify({ ...want, secret: { label: secret.label, value: "…" } })}, the next key and no redirect or message (D74, D160)`);
    if (canonical(answer.ignore ?? []) !== canonical(["/secret/value"])) fail(where, `step ${step.id}: /secret/value is the only ignored pointer of a create (D160)`);
    if (Object.values(answer.capture ?? {}).filter((x) => x === "/secret/value").length !== 1) fail(where, `step ${step.id}: the created secret is captured, so the runner scans later answers for it (D126, D160)`);
    // D180: each create keeps its own capture name, so the runner compares every secret with every earlier one.
    for (const [name, from] of Object.entries(answer.capture ?? {})) {
      if (from !== "/secret/value") continue;
      if (captureNames.has(name)) fail(where, `step ${step.id}: each create captures its secret under its own name, not ${name} again (D160, D180)`);
      captureNames.add(name);
    }
    created.push({ id: key, [labelColumn]: values[labelColumn], ...(step.as ? { peer: true } : {}) });
    secretNames.push(...Object.entries(answer.capture ?? {}).filter(([, from]) => from === "/secret/value").map(([name]) => name));
    createSession = session;
    if (step.as) seen.add("peer-created");
    else {
      // D180: the same body sent again creates another row with another secret.
      if (firstBody !== undefined && canonical(step.body) === firstBody) mark("created-replayed");
      firstBody ??= canonical(step.body);
      mark(seen.has("created") ? "created-again" : "created");
      lastOwn = index;
      lastOwnKey = key;
      createdIn = session;
    }
  });
  // D195: no expected answer asks for a captured secret back.
  for (const answer of protocol.steps) {
    const text = JSON.stringify([answer.body, answer.bodyFile && files.get(answer.bodyFile), answer.headers, answer.bodyValues, answer.has]);
    for (const name of secretNames) if (text?.includes(`{{${name}}}`)) fail(where, `step ${answer.id}: no expected answer carries the captured secret {{${name}}} (D74, D160, D195)`);
  }
  const rows = protocol.effects?.db?.[table] ?? [];
  if (canonical(rows) !== canonical(created.map(({ peer, ...row }) => row))) fail(where, `effects.db.${table} for ${actorName} lists exactly the rows the create saves made, ${JSON.stringify(created.map(({ peer, ...row }) => row))} (D160)`);
  const writer = (actor.abilities ?? []).includes(form.save);
  const need = writer ? ["400", "422", "load", "created", "created-again"] : ["400", "403"];
  if (required) need.push("peer-created", "table-after-create", "visit-after-create", "detail-peer-after-create", "inertia-400", "inertia-only-400", ...(writer ? ["created-replayed", "load-new-session", "detail-own-after-create", "load-keyed-own", "load-keyed-peer", "load-keyed-unknown"] : []));
  const missing = need.filter((k) => !seen.has(k));
  if (missing.length > 0) fail(where, `the created-secret case pins every create outcome for ${actorName}; missing ${JSON.stringify(missing)} (D160, D180, D195, D197, D200, D213)`);
  if (writer && lastOwn >= 0) for (const tag of ["400", "inertia-400", "inertia-only-400", "422", "load", "load-new-session", "table-after-create", "visit-after-create", "detail-own-after-create", "detail-peer-after-create", "load-keyed-own", "load-keyed-peer", "load-keyed-unknown"]) if (seen.has(tag) && !(at.get(tag) > lastOwn)) fail(where, `the created-secret case has a ${tag} step for ${actorName} after its last create, so a later answer is scanned for every secret (D160, D195, D197, D200, D213)`);
  if (required && actorName === manifest.actors?.[0]) {
    const may = (name) => (actors?.[name]?.abilities ?? []).includes(form.save);
    if (!manifest.actors.some(may) || manifest.actors.every(may)) fail(where, "the required case access/created-secret runs an actor who may create and one who may not (D160)");
  }
}

/**
 * D162: `signOut` declares the host's sign-out route. A sign-out step is an Inertia POST of it in the
 * actor's session, answered 303 to `redirect` with `Clear-Site-Data` naming "cache". Until the next
 * `restart`, only steps with the signed-out session's cookies (`jarFrom` naming the sign-out) and
 * Inertia visits of `redirect` as a guest follow: the former are refused (never 2xx), the latter
 * carry clearHistory.
 */
const CLEAR_SITE_CACHE = '^("[a-z*]+"\\s*,\\s*)*"cache"(\\s*,\\s*"[a-z*]+")*$';
const SIGN_OUT_CASES = ["access/signed-media", "access/signed-media-redirect", "access/notifications-scope", "access/security-headers"];
function lintSignOut(where, input, request, actorName, protocol, manifest) {
  const so = input.signOut;
  const required = SIGN_OUT_CASES.includes(manifest?.id);
  if (required && !so) fail(where, `the required case ${manifest.id} declares signOut (D162)`);
  if (!so) return;
  if (manifest.subject === "auth") fail(where, "signOut belongs to cases outside subject auth, whose sign-in the test adapter does (D162)");
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const headerValue = (map, name) => Object.entries(map ?? {}).find(([h]) => h.toLowerCase() === name.toLowerCase())?.[1];
  const seen = new Set();
  let out = null;
  let after = null;
  const close = () => {
    if (out && !(after.jar && after.page)) fail(where, `after the sign-out step ${out} come a step with its cookies (jarFrom) and an Inertia visit of ${so.redirect}, before the next restart (D162)`);
  };
  for (const step of request.steps) {
    const answer = answers.get(step.id);
    const path = pathOf(step.url);
    if (step.restart) {
      close();
      out = null;
    }
    if (step.method === "POST" && path === so.endpoint) {
      if (out) fail(where, `step ${step.id}: one sign-out per login session (D162)`);
      if (step.url !== so.endpoint || headerOf(step, "X-Inertia") !== "true" || step.as || step.jarFrom !== undefined || step.anonymous || step.becomes) fail(where, `step ${step.id}: a sign-out step is an Inertia POST of ${so.endpoint} itself in the actor's own session (D162)`);
      if (answer && !(answer.status === 303 && answer.location === so.redirect && headerValue(answer.headersLike, "Clear-Site-Data") === CLEAR_SITE_CACHE)) fail(where, `step ${step.id}: sign-out answers 303 to ${so.redirect} with Clear-Site-Data naming "cache" (headersLike ${CLEAR_SITE_CACHE}) for ${actorName} (docs/security.md §6, D162)`);
      seen.add("sign-out");
      out = step.id;
      after = { jar: false, page: false };
      continue;
    }
    if (step.jarFrom !== undefined) {
      if (!out || step.jarFrom !== out || step.as || step.anonymous || step.becomes) {
        fail(where, `step ${step.id}: outside auth cases jarFrom names the sign-out step of the current login session, in the actor's own steps (D162)`);
        continue;
      }
      if (answer && answer.status >= 200 && answer.status < 300) fail(where, `step ${step.id}: a call with the signed-out session's cookies is refused, never ${answer.status}, for ${actorName} (D162)`);
      after.jar = true;
      seen.add("jar");
      continue;
    }
    if (!out) continue;
    if (step.method === "GET" && step.url === so.redirect && headerOf(step, "X-Inertia") === "true" && !step.as && !step.becomes) {
      if (answer && !(answer.status === 200 && answer.schema === "page.schema.json" && answer.bodyValues?.["/clearHistory"] === true)) fail(where, `step ${step.id}: the page after sign-out answers 200 with clearHistory true to the signed-out visitor (D135, D162)`);
      after.page = true;
      seen.add("page");
      continue;
    }
    fail(where, `step ${step.id}: after a sign-out only steps with its cookies (jarFrom) and Inertia visits of ${so.redirect} come before the next restart (D162)`);
  }
  close();
  if (required) for (const k of ["sign-out", "jar", "page"]) if (!seen.has(k)) fail(where, `the required case ${manifest.id} signs ${actorName} out and pins what follows; missing ${k} (D162)`);
}

let secretVarNames = new Set();
const childSeen = new Map();
/**
 * D73, D131: a parent handle is captured from the parent form's load exactly for actors who may
 * write the field and open the child; with `X-Xitekit-Parent` the child answers 400 first, 403
 * without its ability, the load and save for a handle of this login session, and the same bare
 * 404 (no-store) for every other handle, a create handle on a keyed load, and another form.
 */
function lintChild(where, dir, input, request, actorName, actor, protocol, files, manifest) {
  const form = input.form;
  const field = (form?.fields ?? []).find((f) => f.child);
  if (manifest?.id === "access/child-handle" && (!field || !input.resource || !input.scope?.where?.length)) fail(where, "the required case access/child-handle declares a form with a child field, a resource and a scope (D131)");
  if (manifest?.id === "access/child-handle" && field && !field.child.scope) fail(where, "the required case access/child-handle declares child.scope, the child resource's own scope (D205)");
  if (!field) return;
  const child = field.child;
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const offered = has(form.save) && has(field.see) && has(field.update) && has(child.ability);
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const index = form.fields.indexOf(field);
  const pointer = `/fields/${index}/create/parent`;
  const editPointer = `/fields/${index}/edit/parent`;
  if (child.nested && (child.endpoint !== form.endpoint || child.form !== form.id)) fail(where, "a nested child form is the parent form itself: same form id and endpoint (D166)");
  if (!child.nested && child.endpoint === form.endpoint) fail(where, "a child form at the parent's endpoint declares nested (D166)");
  const CHILD_OPS = { resolve: ["POST", undefined, "form.schema.json#/$defs/resolveResponse", 200], validate: ["POST", undefined, "form.schema.json#/$defs/validateResponse", 200], ...(child.options ? { options: ["GET", child.options, "options.schema.json", 200] } : {}), ...(child.generate ? { generate: ["POST", child.generate, "form.schema.json#/$defs/generateResponse", 200] } : {}), ...(child.upload ? { upload: ["POST", child.upload, "upload.schema.json", 201] } : {}) };
  const db = new DatabaseSync(":memory:");
  db.exec(readText(join(dir, "seed.sql")));
  const nextKey = (db.prepare(`SELECT MAX(id) AS id FROM "${child.table}"`).get().id ?? 0) + 1;
  const issued = new Map();
  const served = new Set();
  const revokedHandles = new Set();
  const seen = new Set();
  const refusedPeer = peerOwnTracker();
  // D203: a peer's edit handle refused on the edit save, then served to that peer.
  const refusedPeerEdit = peerOwnTracker();
  // D203: rows a refused edit save named, which no later served edit save may rename (else effects.db hides a write).
  const refusedPuts = new Set();
  // D204: the calls served with a live handle, compared per request.
  const callKey = (step) => `${pathOf(step.url)} ${canonical(step.body ?? null)} ${canonical(step.multipart ?? null)}`;
  const servedCalls = [];
  // D179: the edit handle never binds the key (D73 items 1 and 4); a key with no child row is the 404 of D73 item 5.
  const childKeys = new Set(db.prepare(`SELECT id FROM "${child.table}"`).all().map((r) => String(r.id)));
  // D205: the child resource's own scope; an edit handle reaches only keys inside it.
  const seededKeys = new Set(childKeys);
  // D205: the parent record's own value of the field, when it names the key (the parent points at the row).
  const pointed = (parentKey, key, who) => Boolean(parentKey) && String(recordOf(db, input, who, parentKey).row?.[field.name]) === String(key);
  const inChildScope = (key, who) => !child.scope || scopedRows(db, { resource: { table: child.table }, scope: child.scope }, who).some((r) => String(r.id) === String(key));
  // D202: rows a served edit save renamed, with their last label.
  const updated = new Map();
  const servedLabels = new Map();
  let session = 0;
  for (const step of request.steps) {
    if (step.restart) session += 1;
    const answer = answers.get(step.id);
    if (!answer) continue;
    const path = pathOf(step.url);
    const query = new URLSearchParams(step.url.includes("?") ? step.url.slice(step.url.indexOf("?") + 1) : "");
    const handle = headerOf(step, "X-Xitekit-Parent");
    const me = stepActor(step, actor);
    const has = (ability) => !ability || (me.abilities ?? []).includes(ability);
    const offered = has(form.save) && has(field.see) && has(field.update) && has(child.ability);
    const expect = (ok, what, tag) => {
      if (!ok) fail(where, `step ${step.id}: answers ${what} to ${step.as ?? actorName}, is ${answer.status} (D73, D131)`);
      if (!step.as) seen.add(tag);
    };
    const bare = answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined;
    const noStore = Object.entries(answer.headers ?? {}).find(([h]) => h.toLowerCase() === "cache-control")?.[1] === "no-store";
    if (handle === undefined) {
      if (child.sibling && path === child.sibling && step.method === "GET") {
        // D166: the sibling child form works standalone, so its refusal of a handle below is the handle's.
        expect(has(child.ability) ? answer.status === 200 && answer.schema === "form.schema.json" : answer.status === 403 && bare, has(child.ability) ? "200 with the sibling form, standalone (D166)" : `a bare 403 (no ${child.ability}, D166)`, "sibling-200");
        continue;
      }
      if (step.method !== "GET" || path !== form.endpoint || answer.status !== 200) continue;
      const body = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
      const refs = body?.fields?.find((f) => f.name === field.name);
      const ref = refs?.create;
      const captures = Object.entries(answer.capture ?? {}).filter(([, from]) => from === pointer);
      const key = query.get("key");
      if (offered) {
        expect(ref?.form === child.form && typeof ref.parent === "string" && (answer.ignore ?? []).includes(pointer) && captures.length === 1, `a create ref to ${child.form} with its parent handle ignored and captured from ${pointer}`, "ref");
        for (const [name] of captures) issued.set(name, { session: sessionOf(step, session), key, ref: "create", depth: 1 });
      } else {
        expect(ref === undefined || ref === null, `no create ref (the actor may not write ${field.name} or open ${child.form})`, "no-ref");
      }
      if (child.edit && key !== null) {
        // D166: an edit ref beside the create ref, with a handle of its own.
        const edit = refs?.edit;
        const editCaptures = Object.entries(answer.capture ?? {}).filter(([, from]) => from === editPointer);
        // D202: the edit ref also needs the child's edit ability.
        const mayEdit = has(child.editAbility);
        if (offered && !mayEdit) {
          if (!(edit === undefined || edit === null) || editCaptures.length > 0 || (answer.ignore ?? []).includes(editPointer)) fail(where, `step ${step.id}: no edit ref to ${step.as ?? actorName} without ${child.editAbility}, and no edit pointer ignored or captured (D202)`);
          else if (step.as) seen.add("no-edit-ref-as");
        } else if (offered) {
          expect(edit?.form === child.form && typeof edit.parent === "string" && edit.parent !== ref?.parent && (answer.ignore ?? []).includes(editPointer) && editCaptures.length <= 1, `an edit ref to ${child.form} with its own parent handle ignored (and captured at most once) from ${editPointer} (D166)`, "edit-ref");
          for (const [name] of editCaptures) issued.set(name, { session: sessionOf(step, session), key, ref: "edit", depth: 1 });
        } else {
          expect(edit === undefined || edit === null, `no edit ref (D166)`, "no-edit-ref");
        }
      }
      continue;
    }
    // D201: `PUT {endpoint}/{key}` is the child's edit save, never a call.
    const putKey = step.method === "PUT" && path.startsWith(`${child.endpoint}/`) && /^[1-9][0-9]*$/.test(path.slice(child.endpoint.length + 1)) && !/[?#]/.test(step.url) ? path.slice(child.endpoint.length + 1) : undefined;
    const rest = path.startsWith(`${child.endpoint}/`) && putKey === undefined ? path.slice(child.endpoint.length + 1) : undefined;
    const op = rest === undefined ? undefined : rest.split("/")[0];
    const spec = rest !== undefined && Object.hasOwn(CHILD_OPS, op) ? CHILD_OPS[op] : undefined;
    const name = rest?.split("/")[1];
    const callShape = Boolean(spec) && step.method === spec[0] && (spec[1] === undefined ? name === undefined : name === spec[1] && rest.split("/").length === 2) && query.size === 0;
    if (!sendsXitekit(step)) {
      expect(answer.status === 400, "400 first (D24)", "400");
      // D179: the 400 comes first on every child call too.
      if (!step.as && answer.status === 400 && callShape) seen.add(`400-op:${op}`);
      if (!step.as && answer.status === 400 && putKey !== undefined) seen.add("400-put");
      continue;
    }
    if (rest !== undefined) {
      if (!callShape) {
        fail(where, `step ${step.id}: a child call with X-Xitekit-Parent is GET options/{child.options}, POST resolve, validate, generate/{child.generate} or upload/{child.upload} under ${child.endpoint}, without a query (D131, D166)`);
        continue;
      }
    } else if (!["GET", "POST"].includes(step.method) && putKey === undefined) {
      fail(where, `step ${step.id}: only the child load, save and calls are modelled with X-Xitekit-Parent (D131, D166)`);
      continue;
    }
    if (rest === undefined && path !== child.endpoint && putKey === undefined) {
      if (child.sibling && path === child.sibling && !has(child.ability)) {
        expect(answer.status === 403 && bare, `a bare 403 (no ${child.ability}, D166)`, "403");
        continue;
      }
      expect(answer.status === 404 && bare && noStore, "a bare 404 with no-store (a handle presented to another form, D73 item 4)", child.sibling && path === child.sibling ? "404-sibling" : "404-other-form");
      continue;
    }
    if (!has(child.ability)) {
      expect(answer.status === 403 && bare, `a bare 403 (no ${child.ability}; the child's ability comes before the handle, D73 item 5)`, "403");
      if (!step.as && answer.status === 403 && bare && rest !== undefined) seen.add(`403-op:${op}`);
      continue;
    }
    const whole = /^\{\{([a-z][a-zA-Z0-9]*)\}\}$/.exec(handle);
    const keyed = rest === undefined && query.has("key");
    const sent = whole && !issued.has(whole[1]) ? request.vars?.[whole[1]] ?? "" : handle;
    const binding = whole && issued.has(whole[1]) ? bindingCause(issued.get(whole[1]).session, step, session) : undefined;
    const kind = whole && issued.get(whole[1])?.ref;
    // D166: an edit handle loads with key and never saves a create; a create handle never loads with key.
    // D201: a create handle on the edit save is refused like a create handle on a keyed load (D73 item 7).
    const editKey = kind === "edit" ? putKey ?? (keyed ? query.get("key") : undefined) : undefined;
    if (editKey !== undefined && childKeys.has(editKey) && !seededKeys.has(editKey)) fail(where, `step ${step.id}: an edit step names a seeded child row; the oracle scopes only seeded rows (D205)`);
    // D223: resolve and validate take the record's key in their body; with a live edit handle it is read through the child scope like the keyed load.
    // D224: generate takes the record's key too (D81 item 2).
    const bodyKey = rest !== undefined && ["resolve", "validate", "generate"].includes(op) && step.body?.key !== undefined ? String(step.body.key) : undefined;
    if (rest !== undefined && step.body?.key !== undefined && !["resolve", "validate", "generate"].includes(op)) fail(where, `step ${step.id}: a key on a child ${op} call is not modelled (D223, D224)`);
    if (bodyKey !== undefined && !(Number.isSafeInteger(step.body.key) && step.body.key > 0)) fail(where, `step ${step.id}: the key of a child ${op} call is a positive integer (D223, D224)`);
    if (bodyKey !== undefined && kind === "edit" && childKeys.has(bodyKey) && !seededKeys.has(bodyKey)) fail(where, `step ${step.id}: an edit step names a seeded child row; the oracle scopes only seeded rows (D205, D223)`);
    // D223, D224: a create handle with a key is refused on resolve, validate and generate as on the keyed load (D73 item 7).
    const misuse = rest !== undefined ? (bodyKey === undefined ? undefined : kind !== "edit" ? "key" : !childKeys.has(bodyKey) ? "edit-unknown-key" : inChildScope(bodyKey, me) ? undefined : "edit-outside-scope") : putKey !== undefined ? (kind === "edit" ? undefined : "create-put") : kind === "edit" ? (step.method === "POST" ? "edit-save" : keyed ? (!childKeys.has(query.get("key")) ? "edit-unknown-key" : inChildScope(query.get("key"), me) ? undefined : "edit-outside-scope") : "edit-no-key") : keyed ? "key" : undefined;
    const early = !whole || !issued.has(whole[1]) ? (/^[A-Za-z0-9._~-]{22,256}$/.test(sent) ? "forged" : "malformed") : binding ?? misuse;
    // D73 item 7, D153: the parent record is reached again with the access the actor has now.
    const parentKey = whole && issued.get(whole[1])?.key;
    const ownIssued = () => [...issued.values()].some((h) => !otherActor(h.session));
    if (accessChanged(step) && !early && (parentKey === null || parentKey === undefined)) fail(where, `step ${step.id}: after an access change only a handle of a keyed parent load is modelled (D153)`);
    // D73 item 5: the parent form's own abilities are asked again too.
    const formLost = !(has(form.save) && has(field.see) && has(field.update));
    const scopeLost = Boolean(parentKey) && !recordOf(db, input, me, parentKey).inScope;
    if (accessChanged(step) && early && early !== "forged" && early !== "malformed") fail(where, `step ${step.id}: after an access change a handle is sent live, without key and in its own login session, so the change is the only cause (D153)`);
    if (accessChanged(step) && ownIssued() && (early === "forged" || early === "malformed")) fail(where, `step ${step.id}: after an access change ${actorName}, who was issued handles, presents one of them, so the change is the only cause (D153)`);
    if (!early && accessChanged(step) && formLost && scopeLost) fail(where, `step ${step.id}: after an access change the actor lost the parent form's abilities and the record's scope at once; each cause alone (D153)`);
    // D202: an edit handle once the actor no longer holds the child's edit ability.
    const editLost = kind === "edit" && !has(child.editAbility);
    if (!early && accessChanged(step) && editLost && (formLost || scopeLost)) fail(where, `step ${step.id}: after an access change the actor lost ${child.editAbility} and the parent form or scope at once; each cause alone (D153, D202)`);
    const revoked = !early && accessChanged(step) ? (scopeLost ? "revoked-scope" : formLost ? "revoked-form" : editLost ? "revoked-edit" : undefined) : undefined;
    if (!early && !accessChanged(step) && editLost) fail(where, `step ${step.id}: an edit handle without ${child.editAbility} is modelled only after an access change (D202)`);
    if (accessChanged(step) && !early && !served.has(whole[1])) fail(where, `step ${step.id}: a handle sent after an access change must have loaded the child for ${actorName} before the change (D153)`);
    const cause = early ?? revoked;
    if (revoked) revokedHandles.add(whole[1]);
    if (binding === "peer" && keyed) fail(where, `step ${step.id}: another actor's handle is presented without key, so the actor is the only cause (D151)`);
    if (step.as && cause && cause !== "peer") fail(where, `step ${step.id}: a step as another actor uses only that actor's own live handle (D151)`);
    if (step.as && !cause) refusedPeer.own(whole[1]);
    if (cause === "peer" && !step.as) refusedPeer.refuse(whole[1]);
    // D203: a peer's or an earlier session's handle on the edit save is an edit handle, so its binding is the only cause.
    if (putKey !== undefined && (cause === "peer" || cause === "session") && kind !== "edit") fail(where, `step ${step.id}: a ${cause} handle on the edit save is an edit handle, so the binding is the only cause, not a create handle on the edit save (D201, D203)`);
    if (putKey !== undefined && cause === "session" && kind === "edit" && !served.has(whole[1])) fail(where, `step ${step.id}: an earlier session's edit handle on the edit save loaded the child in its own session first, so the new session is the only cause (D203)`);
    if (putKey !== undefined && cause === "peer" && kind === "edit") {
      // D203: the peer holds the same roles, abilities and attributes as one of the case's actors, so identity is the only cause.
      const owner = caseActors[issued.get(whole[1]).session.slice(3)] ?? {};
      const profile = (a) => canonical([a.roles ?? [], a.abilities ?? [], a.attributes ?? {}]);
      if (!(manifest?.actors ?? []).some((name) => profile(caseActors[name] ?? {}) === profile(owner))) fail(where, `step ${step.id}: the peer whose edit handle is refused on the edit save has the roles, abilities and attributes of one of the case's actors, so its identity is the only cause (D151, D203)`);
    }
    if (step.as && putKey !== undefined) fail(where, `step ${step.id}: an edit save as another actor is not modelled; the peer proves its handle live with a load (D203)`);
    if (step.as && !cause && kind === "edit") refusedPeerEdit.own(whole[1]);
    if (putKey !== undefined && cause === "peer" && kind === "edit" && !step.as) refusedPeerEdit.refuse(whole[1]);
    if (rest !== undefined) {
      const [, , schema, status] = CHILD_OPS[op];
      if (cause) {
        if (cause === "edit-outside-scope" && !step.as && answer.status === 404 && pointed(parentKey, bodyKey, me)) seen.add(`404-op:${op}:edit-outside-scope-pointed`);
        expect(answer.status === 404 && bare && noStore, cause === "key" ? `a bare 404 with no-store (a create handle on ${op} with a key, D73 item 7, D223, D224)` : cause === "edit-outside-scope" || cause === "edit-unknown-key" ? `a bare 404 with no-store (an edit handle on ${op} with a key ${cause === "edit-outside-scope" ? "outside the child scope" : "of no child row"}, D73 item 5, D223, D224)` : `a bare 404 with no-store (a ${cause} handle on ${op}: one answer for every cause, D73 item 7, D166)`, `404-op:${op}`);
        if (!step.as) seen.add(`404-op:${op}:${cause}`);
      }
      else {
        expect(answer.status === status && answer.schema === schema && noStore, `${status} (${schema}) with no-store, the child form's own answer (D166)`, `op:${op}`);
        // D179: the positive control, a live handle served on the call after a change that keeps the access.
        if (accessChanged(step) && answer.status === status) seen.add(`op-after-change:${op}`);
        if (!step.as) servedCalls.push({ step, op, answer, handle: whole[1], session: issued.get(whole[1]).session, changed: accessChanged(step) });
        if (!step.as && bodyKey !== undefined && answer.status === status) seen.add(`op-keyed:${op}`);
      }
      continue;
    }
    if (step.method === "POST" || putKey !== undefined) {
      if (cause) {
        const tag = putKey !== undefined ? (cause === "create-put" ? "422-save-create-put" : cause === "revoked-edit" ? "422-save-revoked-edit" : `422-save-put-${cause}`) : cause === "peer" || cause === "edit-save" || cause?.startsWith("revoked") ? `422-save-${cause}` : "422-save";
        expect(answer.status === 422 && answer.schema === VALIDATION_ERROR && canonical(answer.ignore ?? []) === canonical(["/errors"]) && noStore, `422 (validation-error.schema.json, the key and message the server's, /errors ignored) with no-store and nothing written (a ${cause} handle${putKey !== undefined ? " on the edit save" : ""}, D73 item 7, D201)`, tag);
        if (putKey !== undefined && !step.as) refusedPuts.add(putKey);
        if (putKey !== undefined) {
          // The handle is the only cause: an existing row and a valid new label, so a write would show in effects.db.
          const stored = db.prepare(`SELECT "${child.label}" AS label FROM "${child.table}" WHERE id = ?`).get(Number(putKey))?.label;
          const sentLabel = step.body?.values?.[child.label];
          if (!childKeys.has(putKey) || stored === undefined) fail(where, `step ${step.id}: a refused edit save names a child row that exists, so the handle is the only cause (D201)`);
          else if (typeof sentLabel !== "string" || sentLabel.trim() === "" || sentLabel === stored || [...(servedLabels.get(Number(putKey)) ?? [])].includes(sentLabel)) fail(where, `step ${step.id}: a refused edit save sends a valid ${child.label} other than the stored ${JSON.stringify(stored)} and every label a served edit save gave it, so the handle is the only cause and a write would show (D201)`);
        }
        continue;
      }
      if (putKey !== undefined && !inChildScope(putKey, me)) {
        // D205: a live edit handle on a key outside the child scope: the bare 404, nothing written.
        expect(answer.status === 404 && bare && noStore && childKeys.has(putKey), `a bare 404 with no-store (an edit save of an existing key outside the child scope, D73 item 5, D205)`, "404-save-edit-outside-scope");
        if (!step.as && answer.status === 404 && pointed(parentKey, putKey, me)) seen.add("404-save-edit-outside-scope-pointed");
        if (!step.as) refusedPuts.add(putKey);
        const stored = db.prepare(`SELECT "${child.label}" AS label FROM "${child.table}" WHERE id = ?`).get(Number(putKey))?.label;
        const sentLabel = step.body?.values?.[child.label];
        if (stored === undefined || typeof sentLabel !== "string" || sentLabel.trim() === "" || sentLabel === stored || [...(servedLabels.get(Number(putKey)) ?? [])].includes(sentLabel)) fail(where, `step ${step.id}: an edit save outside the child scope names an existing row and sends a valid ${child.label} other than the stored one and every served label, so the scope is the only cause and a write would show (D205)`);
        continue;
      }
      if (putKey !== undefined) {
        // D202: a live edit handle saves the row and answers it with the new label.
        const label = step.body?.values?.[child.label];
        const want = { model: { key: Number(putKey), label }, status: "updated" };
        if (!child.editAbility) fail(where, `step ${step.id}: an edit save with a live edit handle needs child.editAbility (D202)`);
        expect(answer.status === 200 && answer.schema === "form.schema.json#/$defs/saveResponse" && canonical(answer.body) === canonical(want) && noStore, `200 ${JSON.stringify(want)} with no-store (D202)`, "200-edit-save");
        if (refusedPuts.has(putKey)) fail(where, `step ${step.id}: a served edit save of row ${putKey} follows a refused one of the same row, so effects.db would hide the refused write; a refused edit save names a row no later served one renames (D203)`);
        if (answer.status === 200 && !step.as) {
          updated.set(Number(putKey), label);
          servedLabels.set(Number(putKey), new Set([...(servedLabels.get(Number(putKey)) ?? []), label]));
        }
        continue;
      }
      const want = { model: { key: nextKey + [...seen].filter((t) => t === "200-save").length, label: step.body?.values?.[child.label] }, status: "created" };
      if (answer.status === 200) childKeys.add(String(want.model.key));
      expect(answer.status === 200 && answer.schema === "form.schema.json#/$defs/saveResponse" && canonical(answer.body) === canonical(want) && noStore, `200 ${JSON.stringify(want)} with no-store (D73 item 8)`, "200-save");
      if (!step.as && issued.get(whole[1]).depth === 3) seen.add("200-save-depth-3");
      continue;
    }
    if (cause === "revoked-edit") {
      expect(answer.status === 404 && bare && noStore, `a bare 404 with no-store (an edit handle without ${child.editAbility}, D202)`, "404-revoked-edit");
      continue;
    }
    if (cause === "edit-outside-scope" && !step.as && pointed(parentKey, query.get("key"), me) && answer.status === 404) seen.add("404-edit-outside-scope-pointed");
    if (cause) {
      expect(answer.status === 404 && bare && noStore, cause === "edit-unknown-key" ? "a bare 404 with no-store (an edit handle with the key of no child row, D73 item 5)" : cause === "edit-outside-scope" ? "a bare 404 with no-store (an edit handle with a key outside the child scope, D73 item 5, D205)" : `a bare 404 with no-store (a ${cause} handle: one answer for every cause, D73 item 7)`, `404-${cause}`);
      continue;
    }
    served.add(whole[1]);
    if (accessChanged(step) && !step.as) {
      if (canonical([me.roles, me.abilities, me.attributes]) === canonical([actor.roles, actor.abilities, actor.attributes])) fail(where, `step ${step.id}: a profile served after an access change differs from ${actorName}'s own roles, abilities or attributes (D153)`);
      seen.add(revokedHandles.has(whole[1]) ? "200-restored" : "200-after-change");
      // D202: an edit handle served after a change that keeps the edit ability; a create handle served without it.
      if (kind === "edit") seen.add("200-edit-after-change");
      if (kind === "create" && child.editAbility && !has(child.editAbility)) seen.add("200-create-without-edit");
    }
    expect(answer.status === 200 && answer.schema === "form.schema.json" && noStore, "200 with the child form and no-store (D73 item 5)", kind === "edit" ? "200-edit-load" : "200-load");
    if (child.nested && !step.as) {
      // D73 item 2, D166: a nested child carries the field's create ref one level deeper, and none at depth 3.
      const depth = issued.get(whole[1]).depth;
      const body = answer.bodyFile ? files.get(answer.bodyFile) : answer.body;
      const ref = body?.fields?.find((f) => f.name === field.name)?.create;
      const captures = Object.entries(answer.capture ?? {}).filter(([, from]) => from === pointer);
      if (depth < 3) {
        expect(ref?.form === child.form && typeof ref.parent === "string" && (answer.ignore ?? []).includes(pointer) && captures.length === 1, `the child form at depth ${depth} with a create ref and a fresh handle one level deeper, ignored and captured from ${pointer} (D73 item 2, D166)`, `depth-${depth + 1}`);
        for (const [name] of captures) {
          if (issued.has(name)) fail(where, `step ${step.id}: the handle one level deeper is captured under a new name, not ${name} again, so each level presents its own (D166)`);
          issued.set(name, { session: sessionOf(step, session), key: null, ref: "create", depth: depth + 1 });
        }
      } else {
        expect((ref === undefined || ref === null) && captures.length === 0 && !(answer.ignore ?? []).includes(pointer), "the child form at depth 3 without a create ref (D73 item 2, D166)", "depth-limit");
      }
    }
  }
  if (refusedPeer.ok()) seen.add("peer-own");
  if (refusedPeerEdit.ok()) seen.add("peer-edit-own");
  // D204: the case's child declares no parent scoping (D73 item 6), so a call served with a live handle answers the child form's own body,
  // pinned whole, and the same request answers it again with a handle of another login session after an access change that keeps the access.
  const slugOf = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const ownBody = (step, op) => {
    if (op === "options") return { hasMore: false, items: [] };
    if (op === "resolve") return { fields: [], values: {} };
    if (op === "validate") return { errors: {} };
    if (op === "generate") return { value: slugOf(step.body?.values?.[child.label]) };
    return undefined;
  };
  const firstAnswer = new Map();
  for (const { step, op, answer, handle, session, changed } of servedCalls) {
    const allowed = op === "upload" ? ["/token"] : [];
    if (answer.body === undefined || canonical(answer.ignore ?? []) !== canonical(allowed)) fail(where, `step ${step.id}: a child ${op} call served with a handle pins its whole body${op === "upload" ? " but the upload token" : ""}, ignoring ${JSON.stringify(allowed)} only (D166, D204)`);
    const own = ownBody(step, op);
    const part = step.multipart?.parts?.[0];
    if (own !== undefined ? canonical(answer.body) !== canonical(own) : answer.body?.name !== part?.filename || answer.body?.mime !== part?.mime) fail(where, `step ${step.id}: a child ${op} call served with a handle answers the child form's own body ${own !== undefined ? JSON.stringify(own) : "(the uploaded name and type)"}; the case's child declares no parent scoping (D73 item 6, D204)`);
    const same = (a) => canonical([a.status, a.schema ?? null, a.body ?? null, a.bodyFile ?? null, a.ignore ?? []]);
    const first = firstAnswer.get(callKey(step));
    if (!first) firstAnswer.set(callKey(step), { id: step.id, answer, handle, session });
    else if (same(first.answer) !== same(answer)) fail(where, `step ${step.id}: a child ${op} call answers the same request with the same body for another live handle of the same parent, as ${first.id} does (D166, D204)`);
    else if (handle !== first.handle && session !== first.session && changed) seen.add(`same-body:${op}`);
  }


  const ops = ["resolve", "validate", ...["options", "generate", "upload"].filter((o) => child[o])];
  const required = manifest?.id === "access/child-handle";
  const need = child.nested ? [...(offered ? ["ref", "depth-2", "depth-3", "depth-limit", "200-save-depth-3"] : ["no-ref"]), ...(has(child.ability) ? [] : ["403"])] : ["400", "404-other-form", ...(offered ? ["ref"] : ["no-ref"])];
  if (child.nested) {
    // D166: the depth case pins only the chain of handles.
  } else if (!has(child.ability)) need.push("403", ...(required ? ops.flatMap((o) => [`400-op:${o}`, `403-op:${o}`]) : []));
  else if (offered) need.push("200-load", "200-save", "422-save", "404-forged", "404-malformed", "404-key", "404-session", ...(required ? ["404-peer", "422-save-peer", "peer-own", "404-revoked-scope", "404-revoked-form", "422-save-revoked-scope", "422-save-revoked-form", "200-after-change", "200-restored", ...ops.flatMap((o) => [`op:${o}`, `op-after-change:${o}`, `400-op:${o}`, ...["forged", "peer", "session", "revoked-form", "revoked-scope"].map((c) => `404-op:${o}:${c}`)]), ...(child.edit ? ["edit-ref", "200-edit-load", "404-edit-no-key", "422-save-edit-save", "404-edit-unknown-key", "422-save-create-put", "422-save-put-forged", "400-put", "200-edit-save", "404-revoked-edit", "422-save-revoked-edit", "no-edit-ref-as", "200-edit-after-change", "200-create-without-edit", "422-save-put-peer", "422-save-put-session", "peer-edit-own", "404-edit-outside-scope", "404-save-edit-outside-scope", ...["resolve", "validate", ...(child.generate ? ["generate"] : [])].flatMap((o) => [`op-keyed:${o}`, `404-op:${o}:edit-outside-scope`, `404-op:${o}:edit-unknown-key`, `404-op:${o}:key`]), ...(input.scope?.bypass && has(input.scope.bypass) ? ["404-edit-outside-scope-pointed", "404-save-edit-outside-scope-pointed", "404-op:resolve:edit-outside-scope-pointed", "404-op:validate:edit-outside-scope-pointed", ...(child.generate ? ["404-op:generate:edit-outside-scope-pointed"] : [])] : []), ...ops.map((o) => `404-op:${o}:revoked-edit`)] : []), ...ops.map((o) => `same-body:${o}`), ...(child.sibling ? ["sibling-200", "404-sibling"] : [])] : []));
  else need.push("404-forged", "422-save", ...(required ? ops.flatMap((o) => [`400-op:${o}`, `404-op:${o}:forged`]) : []));
  const rows = protocol.effects?.db?.[child.table];
  const saves = request.steps.filter((s) => s.method === "POST" && pathOf(s.url) === child.endpoint && answers.get(s.id)?.status === 200);
  // D201, D202: every seeded row an edit save names is listed, renamed only by a served edit save.
  const putIds = [...new Set(request.steps.filter((s) => s.method === "PUT" && pathOf(s.url).startsWith(`${child.endpoint}/`)).map((s) => Number(pathOf(s.url).slice(child.endpoint.length + 1))).filter((id) => Number.isSafeInteger(id) && id < nextKey))].sort((a, b) => a - b);
  const touched = putIds.map((id) => ({ id, [child.label]: updated.has(id) ? updated.get(id) : db.prepare(`SELECT "${child.label}" AS label FROM "${child.table}" WHERE id = ?`).get(id)?.label })).filter((r) => r[child.label] !== undefined);
  const wantRows = [...touched, ...saves.map((s, i) => ({ id: nextKey + i, [child.label]: s.body?.values?.[child.label] }))];
  if (canonical(rows ?? []) !== canonical(wantRows)) fail(where, `effects.db.${child.table} for ${actorName} lists exactly the rows the child saves created and the rows an edit save named, renamed only by a served one, ${JSON.stringify(wantRows)} (D131, D201, D202)`);
  db.close();
  const missing = need.filter((k) => !seen.has(k));
  if (missing.length > 0) fail(where, `the child case pins every outcome for ${actorName}; missing ${JSON.stringify(missing)} (D131, D153)`);
  const caseSeen = childSeen.get(dir) ?? new Set();
  childSeen.set(dir, caseSeen);
  for (const tag of seen) caseSeen.add(tag);
  if (manifest?.id === "access/child-handle" && (!child.edit || !child.sibling || !child.options || !child.generate || !child.upload || !child.editAbility)) fail(where, "the required case access/child-handle declares child options, generate, upload, edit, editAbility and sibling (D166, D202)");
  if (child.editAbility && !child.edit) fail(where, "child.editAbility comes with child.edit (D202)");
  if (manifest?.id === "access/child-depth" && !child.nested) fail(where, "the required case access/child-depth declares a nested child (D166)");
  if (manifest?.id === "access/child-handle" && actorName === manifest.actors.at(-1)) {
    const absent = ["ref", "no-ref", "403", "200-save", "404-forged", ...["resolve", "validate", "options", "generate", "upload"].map((o) => `403-op:${o}`)].filter((k) => !caseSeen.has(k));
    if (absent.length > 0) fail(where, `the child case pins every outcome across its actors; missing ${JSON.stringify(absent)} (D131)`);
  }
}

/**
 * D74, D82, D132: a run id answers its progress poll and its private channel only for the actor
 * and login session that started the run; an unknown run and a run of an earlier login session
 * are the same 404 (poll) or 403 (channel).
 */
function lintRuns(where, input, request, actorName, actor, protocol, manifest) {
  const required = manifest?.id === "access/action-per-row-policy";
  if (required && !input.realtime) fail(where, "the required case access/action-per-row-policy declares realtime (D132)");
  const endpoint = input.table?.endpoint;
  if (!endpoint) return;
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const issued = new Map();
  const seen = new Set();
  let session = 0;
  let started = false;
  const progress = new Map();
  let current;
  const refusedPeer = peerOwnTracker();
  const runOf = (raw, step) => {
    const whole = /^\{\{([a-z][a-zA-Z0-9]*)\}\}$/.exec(raw);
    current = whole?.[1];
    if (!whole || !issued.has(whole[1])) return "unknown";
    const kind = bindingCause(issued.get(whole[1]), step, session) ?? "own";
    if (kind === "peer" && !step.as) refusedPeer.refuse(whole[1]);
    if (kind === "own" && step.as) refusedPeer.own(whole[1]);
    return kind;
  };
  const cache = (answer) => Object.entries(answer.headers ?? {}).find(([h]) => h.toLowerCase() === "cache-control")?.[1];
  for (const step of request.steps) {
    if (step.restart) session += 1;
    const answer = answers.get(step.id);
    if (!answer) continue;
    const path = pathOf(step.url);
    const expect = (ok, what, tag) => {
      if (!ok) fail(where, `step ${step.id}: answers ${what} to ${step.as ?? actorName}, is ${answer.status} (D74, D82, D132)`);
      if (!step.as) seen.add(tag);
    };
    const bare = answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined;
    const runsPrefix = `${endpoint}/actions/runs/`;
    if (step.as) {
      const runner = (input.table.commands ?? []).some((c) => c.scope === "bulk" && (stepActor(step, actor).abilities ?? []).includes(c.ability));
      if (path.startsWith(runsPrefix)) fail(where, `step ${step.id}: a step as another actor does not poll: the progress depends on the running actor's earlier steps (D151)`);
      if (Object.values(answer.capture ?? {}).includes("/runId") && (!runner || step.method !== "POST" || !path.startsWith(`${endpoint}/actions/`) || answer.schema !== "command.schema.json#/$defs/runStarted" || answer.status !== 200)) fail(where, `step ${step.id}: a step as another actor captures a run that actor may start, answered runStarted (D151)`);
    }
    if (answer.schema === "command.schema.json#/$defs/runStarted" && answer.status === 200) {
      if (!step.as) started = true;
      for (const [name, from] of Object.entries(answer.capture ?? {})) {
        if (from !== "/runId") continue;
        issued.set(name, sessionOf(step, session));
        progress.set(name, answer.body?.progress);
      }
      if (input.realtime && !Object.values(answer.capture ?? {}).includes("/runId")) fail(where, `step ${step.id}: a case with realtime captures the runId of every run it starts (D132)`);
      continue;
    }
    if (step.as && !(input.realtime && path === input.realtime.auth)) continue;
    if (step.method === "GET" && path.startsWith(runsPrefix)) {
      const kind = runOf(decodeURIComponent(path.slice(runsPrefix.length)).replace(/%7B/gi, "{").replace(/%7D/gi, "}"), step);
      const finished = progress.get(current);
      if (kind === "own") expect(answer.status === 200 && answer.schema === "command.schema.json#/$defs/runProgress" && (!finished?.finished || canonical(answer.body) === canonical(finished)) && cache(answer) === "no-store", "200 with the run's progress and no-store (the run's own actor and login session)", "200-poll");
      else expect(answer.status === 404 && bare, `a bare 404 (a run ${kind === "unknown" ? "never issued to this actor" : kind === "peer" ? "of another actor" : "of an earlier login session"})`, `404-poll-${kind}`);
      continue;
    }
    if (input.realtime && step.method === "POST" && path === input.realtime.auth) {
      if (step.url !== input.realtime.auth) fail(where, `step ${step.id}: a subscription step posts to ${input.realtime.auth} itself, no query or fragment (D132)`);
      const channel = String(step.body?.channel_name ?? "");
      if (!channel.startsWith("private-xk.run.")) {
        expect(answer.status === 403 && bare, "a bare 403 (not a run channel of this actor: another name, prefix or kind)", "403-channel-other");
        continue;
      }
      const kind = runOf(channel.slice("private-xk.run.".length), step);
      if (kind === "own") expect(answer.status === 200 && canonical(answer.ignore ?? []) === canonical(["/auth"]) && typeof answer.body?.auth === "string" && cache(answer) === "no-store", "200 {auth} with /auth ignored and no-store (the run's own actor and login session)", "200-channel");
      else expect(answer.status === 403 && bare, `a bare 403 (a run ${kind === "unknown" ? "never issued to this actor" : kind === "peer" ? "of another actor" : "of an earlier login session"})`, `403-channel-${kind}`);
    }
  }
  if (refusedPeer.ok()) seen.add("peer-own");
  if (!required) return;
  const runner = (input.table.commands ?? []).some((c) => c.scope === "bulk" && (actor.abilities ?? []).includes(c.ability));
  if (runner && !started) fail(where, `${actorName} holds a bulk command's ability, so the case starts a run for them (D132)`);
  if (!seen.has("403-channel-other")) fail(where, `the run case pins a bare 403 for a channel name that is not a run channel for ${actorName}; missing ["403-channel-other"] (D132)`);
  const need = [...(started ? ["200-poll", "404-poll-unknown", "404-poll-session", "200-channel", "403-channel-unknown", "403-channel-session"] : ["404-poll-unknown", "403-channel-unknown"]), "404-poll-peer", "403-channel-peer", ...(required ? ["peer-own"] : [])];
  const missing = need.filter((k) => !seen.has(k));
  if (missing.length > 0) fail(where, `the run case pins every outcome for ${actorName}; missing ${JSON.stringify(missing)} (D132)`);
}

const SECURITY_RULES = {
  "Cache-Control": String.raw`^(.*,\s*)?no-store(\s*,.*)?$`,
  "Referrer-Policy": String.raw`^((no-referrer|same-origin|strict-origin|strict-origin-when-cross-origin|origin|origin-when-cross-origin|no-referrer-when-downgrade|unsafe-url)\s*,\s*)*(no-referrer|same-origin|strict-origin|strict-origin-when-cross-origin)$`,
  "X-Robots-Tag": String.raw`^noindex,\s*nofollow(,\s*(noarchive|nosnippet|noimageindex))*$`,
};
const NO_GRANT = ["Access-Control-Allow-Origin", "Access-Control-Allow-Credentials"];
const NO_PREFLIGHT = [...NO_GRANT, "Access-Control-Allow-Headers", "Access-Control-Allow-Methods"];
const PREFLIGHT_STATUSES = [200, 204, 400, 403, 404, 405];
const FOREIGN_ORIGINS = ["https://evil.example", "null"];
const FOREIGN_POST_STATUSES = [200, 403];
const SIGNED_IN_SIGN_IN_STATUSES = [200, 302, 303];
/**
 * D133: `headersLike` rules compile, avoid lookaround and backreferences, and never repeat a pinned
 * header; `statusIn` belongs to `OPTIONS` steps, `document` to page `GET`s. In the required case
 * access/security-headers every answer pins the §6 rules exactly as written here, pages (Inertia and
 * the full load) the strict CSP, the Inertia page `encryptHistory: true` (§7), no answer grants a
 * foreign origin, and preflights from a foreign or `null` origin allow nothing.
 */
function lintSecurityHeaders(where, input, request, actorName, protocol, manifest) {
  const steps = new Map(request.steps.map((s) => [s.id, s]));
  const lower = (o) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  for (const answer of protocol.steps) {
    for (const [name, rule] of Object.entries(answer.headersLike ?? {})) {
      try {
        new RegExp(rule, "iu");
      } catch {
        fail(where, `step ${answer.id}: headersLike ${name} is not a valid regular expression (D133)`);
      }
      if (/\(\?[=!<]|\\[1-9]/.test(rule)) fail(where, `step ${answer.id}: headersLike ${name} uses lookaround or a backreference (D133)`);
      if (Object.hasOwn(lower(answer.headers), name.toLowerCase())) fail(where, `step ${answer.id}: ${name} is in headers and headersLike (D133)`);
    }
    if (answer.csp && Object.hasOwn(lower({ ...answer.headers, ...answer.headersLike }), "content-security-policy")) fail(where, `step ${answer.id}: csp and a pinned Content-Security-Policy together (D133)`);
    const origin = headerOf(steps.get(answer.id) ?? {}, "Origin");
    const foreignPost = manifest?.id === "access/security-headers" && steps.get(answer.id)?.method === "POST" && FOREIGN_ORIGINS.includes(origin);
    // D199: a signed-in visit of a sign-in page may stay or redirect; the auth model places it.
    const signInVisit = manifest?.subject === "auth" && steps.get(answer.id)?.method === "GET" && headerOf(steps.get(answer.id), "X-Inertia") === "true" && canonical(answer.statusIn) === canonical(SIGNED_IN_SIGN_IN_STATUSES);
    const bodiless = answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined;
    if (answer.statusIn && answer.file?.range === undefined && steps.get(answer.id)?.method !== "OPTIONS" && !(((foreignPost && canonical(answer.statusIn) === canonical(FOREIGN_POST_STATUSES)) || signInVisit) && bodiless)) fail(where, `step ${answer.id}: statusIn is only on OPTIONS steps (D133), as ${JSON.stringify(FOREIGN_POST_STATUSES)} without a body on a POST from a foreign origin in access/security-headers (D163), and as ${JSON.stringify(SIGNED_IN_SIGN_IN_STATUSES)} without a body on a signed-in Inertia visit of a sign-in page (D199)`);
    if (answer.document && steps.get(answer.id)?.method !== "GET") fail(where, `step ${answer.id}: document is only on GET steps (D133)`);
  }
  if (manifest?.id !== "access/security-headers") return;
  const seen = new Set();
  if (request.steps.filter((s) => s.anonymous).length !== 1) fail(where, "the security headers case sends exactly one cookieless step (D169)");
  // D168: a signed-out visit counts only for a page this actor read live before, so the sign-out is the only cause.
  const liveVisits = new Set();
  for (const answer of protocol.steps) {
    const step = steps.get(answer.id);
    if (!step) continue;
    const pinned = lower(answer.headers);
    const like = lower(answer.headersLike);
    if (step.anonymous && step.method === "OPTIONS") {
      fail(where, `step ${answer.id}: a cookieless step in the security headers case is a plain-JSON POST under /_xk/ with X-Xitekit and answers a bare 401 (D169)`);
      continue;
    }
    if (step.method === "OPTIONS") {
      const origin = headerOf(step, "Origin");
      const asked = (headerOf(step, "Access-Control-Request-Headers") ?? "").toLowerCase();
      const xk = pathOf(step.url).startsWith("/_xk/");
      const ok = NO_PREFLIGHT.every((h) => pinned[h.toLowerCase()] === null) && FOREIGN_ORIGINS.includes(origin) && asked.includes(xk ? "x-xitekit" : "x-inertia") && canonical(answer.statusIn ?? []) === canonical(PREFLIGHT_STATUSES);
      if (!ok) fail(where, `step ${answer.id}: a preflight from a foreign or null origin asking for ${xk ? "x-xitekit" : "x-inertia"} pins ${NO_PREFLIGHT.join(", ")} absent with statusIn ${JSON.stringify(PREFLIGHT_STATUSES)} (D133)`);
      seen.add(origin === "null" ? "preflight-null" : xk ? "preflight-xk" : "preflight-page");
      continue;
    }
    const inertia = headerOf(step, "X-Inertia") === "true";
    // D163: an HTML document of any status renders the shell, so it carries the strict CSP; redirects and JSON do not.
    const page = answer.document === true || (inertia && answer.status === 200);
    const bad = Object.entries(SECURITY_RULES).filter(([h, r]) => like[h.toLowerCase()] !== r).map(([h]) => h);
    if (pinned["x-content-type-options"] !== "nosniff") bad.push("X-Content-Type-Options: nosniff");
    if (!NO_GRANT.every((h) => pinned[h.toLowerCase()] === null)) bad.push(`${NO_GRANT.join(" and ")} absent`);
    if (page && answer.csp !== "strict") bad.push("csp: strict");
    if (page && inertia && answer.bodyValues?.["/encryptHistory"] !== true) bad.push("bodyValues /encryptHistory true");
    if (inertia && step.method === "GET" && !FOREIGN_ORIGINS.includes(headerOf(step, "Origin"))) bad.push("a foreign Origin on the request, so the absent grant means something");
    if (bad.length > 0) fail(where, `step ${answer.id}: the security headers case pins ${bad.join(", ")} for ${actorName} exactly as docs/security.md §6 and §7 say (D133)`);
    // D163: every status and kind carries the headers: redirects, errors, the signed-out session and a foreign Origin.
    const xk = pathOf(step.url).startsWith("/_xk/") && sendsXitekit(step) && !step.anonymous;
    const visit = step.method === "GET" && !pathOf(step.url).startsWith("/_xk/") && (inertia || /text\/html/.test(headerOf(step, "Accept") ?? ""));
    if (step.anonymous) {
      // D169: a plain-JSON call without any cookie has no session: 401, with the same headers.
      const ok = pathOf(step.url).startsWith("/_xk/") && sendsXitekit(step) && step.method === "POST" && answer.status === 401 && answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined && answer.bodyValues === undefined && answer.has === undefined;
      if (!ok) fail(where, `step ${answer.id}: a cookieless step in the security headers case is a plain-JSON POST under /_xk/ with X-Xitekit and answers a bare 401 (D169)`);
      seen.add("json-cookieless");
      continue;
    }
    if (step.jarFrom !== undefined && step.method === "GET" && !pathOf(step.url).startsWith("/_xk/") && !visit) {
      fail(where, `step ${answer.id}: a page step with the signed-out session's cookies is an Inertia visit or a full page load (D168)`);
      continue;
    }
    if (step.jarFrom === undefined && visit && answer.status === 200) liveVisits.add(`${inertia ? "inertia" : "document"} ${step.url}`);
    if (step.jarFrom !== undefined && visit) {
      // D168: a page visit with the signed-out session's cookies is sent to the sign-in page.
      const login = input.signOut?.redirect;
      if (!liveVisits.has(`${inertia ? "inertia" : "document"} ${step.url}`)) fail(where, `step ${answer.id}: a page visit with the signed-out session's cookies repeats a visit of the same kind and URL that answered 200 earlier in the session (D168)`);
      if (!(answer.status === 302 && answer.location === login && answer.body === undefined && answer.schema === undefined && answer.bodyFile === undefined && !answer.document)) fail(where, `step ${answer.id}: ${inertia ? "an Inertia" : "a full"} page visit with the signed-out session's cookies answers a bare 302 to ${login} for ${actorName} (D168)`);
      seen.add(inertia ? "page-signed-out" : "document-signed-out");
      continue;
    }
    const tag = answer.document ? (seen.has("document") ? "document-again" : "document") : step.jarFrom !== undefined ? (xk ? "json-signed-out" : "other") : answer.status >= 300 && answer.status < 400 ? "redirect" : inertia ? "page" : FOREIGN_ORIGINS.includes(headerOf(step, "Origin")) && step.method === "POST" ? (xk ? (headerOf(step, "Origin") === "null" ? "json-null-origin" : "json-foreign-origin") : "other") : answer.status === 400 ? "json-400" : answer.status === 404 ? (xk ? "json-404" : "other") : "json";
    if ((tag === "json-foreign-origin" || tag === "json-null-origin") && canonical(answer.statusIn ?? []) !== canonical(FOREIGN_POST_STATUSES)) fail(where, `step ${answer.id}: a credentialed POST from a foreign origin pins statusIn ${JSON.stringify(FOREIGN_POST_STATUSES)} and no body: the server may refuse it (D163)`);
    if (tag === "json-signed-out" && answer.status !== 401) fail(where, `step ${answer.id}: a plain-JSON call with the signed-out session's cookies answers 401 (D163)`);
    seen.add(tag);
  }
  const missing = ["page", "document", "document-again", "json", "json-400", "json-404", "json-foreign-origin", "json-null-origin", "json-cookieless", "redirect", "json-signed-out", "page-signed-out", "document-signed-out", "preflight-xk", "preflight-page", "preflight-null"].filter((k) => !seen.has(k));
  if (missing.length > 0) fail(where, `the security headers case pins every answer kind for ${actorName}; missing ${JSON.stringify(missing)} (D133, D163, D168, D169)`);
}

function lintValidate(where, dir, input, request, actorName, actor, protocol, manifest) {
  if (manifest?.id === "access/validate-scope" && (!input.form || !input.resource || !input.scope?.where?.length)) fail(where, "the validate case declares a form, a resource and a scope (D102)");
  const form = input.form;
  if (!form) return;
  const caseSeen = validateSeen.get(dir) ?? new Set();
  validateSeen.set(dir, caseSeen);
  const url = `${form.endpoint}/validate`;
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const holds = (ability) => typeof ability === "string" && (actor.abilities ?? []).includes(ability);
  const bypasses = !input.scope || holds(input.scope.bypass);
  const seen = new Set();
  let db;
  const rowsDb = () => {
    if (!db) {
      db = new DatabaseSync(":memory:");
      db.exec(readText(join(dir, "seed.sql")));
    }
    return db;
  };
  const bare = (answer) => answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined;
  for (const step of request.steps) {
    const path = pathOf(step.url);
    if (path !== url && path.startsWith(url)) fail(where, `step ${step.id}: ${path} is not the validate URL ${url} (D25)`);
    if (step.method !== "POST" || path !== url) continue;
    const answer = answers.get(step.id);
    if (!answer) continue;
    if (answer.status === 400 && step.headers && headerOf(step, "X-Xitekit") !== "1") continue;
    if (form.throttle) fail(where, `step ${step.id}: the validate oracle does not model a throttled form (429)`);
    if (form.mode === "page") fail(where, `step ${step.id}: the validate oracle models modal forms that edit a record; a page or preset form ignores key (D70 item 4)`);
    if (answer.ignore !== undefined) fail(where, `step ${step.id}: a validate step compares the whole answer, no ignore (D102)`);
    if (step.url.includes("?")) fail(where, `step ${step.id}: a validate step carries no query`);
    const body = step.body;
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.field !== "string" || body.field === "" || Object.keys(body).some((k) => !["field", "values", "key"].includes(k)) || !body.values || typeof body.values !== "object" || Array.isArray(body.values)) {
      fail(where, `step ${step.id}: a validate step sends {field, values[, key]} (form#/$defs/validateRequest)`);
      continue;
    }
    const expect = (ok, what) => {
      if (!ok) fail(where, `step ${step.id}: validate of ${JSON.stringify(body.field)} must answer ${what} for ${actorName}, not ${answer.status}${answer.body !== undefined || answer.schema !== undefined || answer.bodyFile !== undefined ? " with this body" : ""} (D102)`);
    };
    const field = (form.fields ?? []).find((f) => f.name === body.field);
    if ("key" in body) {
      if (!input.resource) {
        fail(where, `step ${step.id}: the validate oracle cannot judge a key without a case resource`);
        continue;
      }
      const record = recordOf(rowsDb(), input, actor, body.key);
      if (!record.inScope) {
        expect(answer.status === 404 && bare(answer), "404 without a body in the step (record outside the scope, unknown or malformed key, before the ability, D70 item 2)");
        seen.add(record.malformed ? "404-malformed" : record.row ? "404-out-of-scope" : "404-unknown");
        continue;
      }
    }
    if (!has(form.save)) {
      expect(answer.status === 403 && bare(answer), `403 without a body in the step (no ${form.save})`);
      seen.add("key" in body ? "403-with-key" : "403-no-key");
      continue;
    }
    if (field?.visibleWhen) fail(where, `step ${step.id}: the validate oracle does not model visibleWhen; pick another field`);
    const skipped = !field ? "skipped-unknown" : !has(field.see) ? "skipped-absent" : field.sensitive && !holds(field.sensitive.unmask) ? "skipped-masked" : !has(field.update) ? "skipped-readonly" : undefined;
    if (skipped) {
      expect(answer.status === 200 && answer.schema === VALIDATE_RESPONSE && canonical(answer.body) === canonical({ errors: {} }), "200 {errors: {}} (the save would not write this field, D70 item 3)");
      seen.add(skipped);
      continue;
    }
    const message = validationMessage(field, body.values[field.name]);
    if (message === undefined) {
      fail(where, `step ${step.id}: the validate oracle cannot judge this ${field.type} value; send a blank value, an option, a text, or a phone number that is clearly too short`);
    } else if (message === null) {
      expect(answer.status === 200 && answer.schema === VALIDATE_RESPONSE && canonical(answer.body) === canonical({ errors: {} }), "200 {errors: {}} (a valid value)");
      seen.add("valid");
    } else {
      const want = { errors: { [field.name]: [message] } };
      expect(answer.status === 422 && answer.schema === VALIDATION_ERROR && canonical(answer.body) === canonical(want), `422 ${JSON.stringify(want)} (the catalog's message)`);
      seen.add("invalid");
    }
  }
  db?.close();
  for (const k of seen) caseSeen.add(k);
  if (manifest?.id === "access/validate-scope") {
    const need = ["404-unknown", "404-malformed"];
    if (!bypasses) need.push("404-out-of-scope");
    if (!has(form.save)) need.push("403-with-key", "403-no-key");
    else {
      need.push("valid", "invalid", "skipped-unknown");
      if (!bypasses) need.push("skipped-readonly", "skipped-masked", "skipped-absent");
    }
    for (const k of need) if (!seen.has(k)) fail(where, `the validate case has no ${k} step for ${actorName} (D102)`);
    lintLeakedNames(where, manifest, actorName, form.fields ?? [], has, bypasses);
    // The case is for every class of actor: one inside the scope that may save, one that may not.
    if (actorName === manifest.actors.at(-1)) {
      for (const k of ["404-out-of-scope", "403-with-key", "403-no-key", "skipped-readonly", "skipped-masked", "skipped-absent", "valid", "invalid"]) {
        if (!caseSeen.has(k)) fail(where, `the validate case has no ${k} step for any actor (D102)`);
      }
    }
  }
}

/** A sent form `key` as D70 item 2 reads it: `malformed`, or the row (if any) and whether it is inside the actor's scope. */
function recordOf(db, input, actor, raw) {
  const key = validKey(raw);
  if (key === undefined) return { malformed: true };
  const column = input.resource.key;
  // Integer key columns match the canonical number; text columns the exact string.
  const same = (k) => (typeof k === "number" ? k === key : typeof raw === "string" && k === raw);
  const row = db.prepare(`SELECT * FROM "${input.resource.table}"`).all().find((r) => same(r[column]));
  return { row, inScope: Boolean(row) && scopedRows(db, input, actor).some((r) => same(r[column])) };
}

const RESOLVE_RESPONSE = "form.schema.json#/$defs/resolveResponse";
const resolveSeen = new Map();

/**
 * D103, SEC-1: `POST {form.endpoint}/resolve` (D94). Key and ability as live validation (D102).
 * A changed field the actor cannot write (absent, masked, readonly, unknown) answers exactly
 * `{fields: [], values: {}}`. For a writable one, `fields` lists only dependents the actor sees
 * whose other inputs it sees unmasked, `values` patches only those it sees unmasked (blank = null),
 * and every `displayIf` (`visibleWhen`) dependent of the change is listed with the visibility the
 * sent value gives it. Stateless: nothing is compared with the stored record.
 */
function lintResolve(where, dir, input, request, actorName, actor, protocol, manifest) {
  const required = manifest?.id === "access/resolve-scope";
  if (required && (!input.form || !input.resource || !input.scope?.where?.length)) fail(where, "the resolve case declares a form, a resource and a scope (D103)");
  const form = input.form;
  if (!form) return;
  const caseSeen = resolveSeen.get(dir) ?? new Set();
  resolveSeen.set(dir, caseSeen);
  const url = `${form.endpoint}/resolve`;
  const fields = form.fields ?? [];
  const byName = (name) => fields.find((f) => f.name === name);
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const holds = (ability) => typeof ability === "string" && (actor.abilities ?? []).includes(ability);
  const bypasses = !input.scope || holds(input.scope.bypass);
  const sees = (f) => Boolean(f) && has(f.see);
  const seesUnmasked = (f) => sees(f) && !(f.sensitive && !holds(f.sensitive.unmask));
  const writes = (f) => seesUnmasked(f) && has(f.update);
  const inputsOf = (f) => [...(f.dependsOn ?? []), ...(f.visibleWhen ? [f.visibleWhen.field] : [])];
  const bare = (answer) => answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined;
  const nothing = canonical({ fields: [], values: {} });
  const seen = new Set();
  let db;
  const rowsDb = () => {
    if (!db) {
      db = new DatabaseSync(":memory:");
      db.exec(readText(join(dir, "seed.sql")));
    }
    return db;
  };
  for (const step of request.steps) {
    const path = pathOf(step.url);
    if (path !== url && path.startsWith(url)) fail(where, `step ${step.id}: ${path} is not the resolve URL ${url} (D25)`);
    if (step.method !== "POST" || path !== url) continue;
    const answer = answers.get(step.id);
    if (!answer) continue;
    if (answer.status === 400 && step.headers && headerOf(step, "X-Xitekit") !== "1") continue;
    if (form.throttle || form.mode === "page") fail(where, `step ${step.id}: the resolve oracle models unthrottled modal forms that edit a record`);
    if (answer.ignore !== undefined) fail(where, `step ${step.id}: a resolve step compares the whole answer, no ignore (D103)`);
    if (/[?#]/.test(step.url)) fail(where, `step ${step.id}: a resolve step carries no query or fragment`);
    const body = step.body;
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.changed !== "string" || body.changed === "" || Object.keys(body).some((k) => !["changed", "values", "key"].includes(k)) || !body.values || typeof body.values !== "object" || Array.isArray(body.values) || !(body.changed in body.values)) {
      fail(where, `step ${step.id}: a resolve step sends {changed, values[, key]} with the changed field among the values (form#/$defs/resolveRequest)`);
      continue;
    }
    const expect = (ok, what) => {
      if (!ok) fail(where, `step ${step.id}: resolve of ${JSON.stringify(body.changed)} must answer ${what} for ${actorName}, not ${answer.status}${answer.body !== undefined || answer.schema !== undefined || answer.bodyFile !== undefined ? " with this body" : ""} (D103)`);
    };
    if ("key" in body) {
      if (!input.resource) {
        fail(where, `step ${step.id}: the resolve oracle cannot judge a key without a case resource`);
        continue;
      }
      const record = recordOf(rowsDb(), input, actor, body.key);
      if (!record.inScope) {
        expect(answer.status === 404 && bare(answer), "404 without a body in the step (record outside the scope, unknown or malformed key, before the ability, D94 item 2)");
        seen.add(record.malformed ? "404-malformed" : record.row ? "404-out-of-scope" : "404-unknown");
        continue;
      }
    }
    if (!has(form.save)) {
      expect(answer.status === 403 && bare(answer), `403 without a body in the step (no ${form.save})`);
      seen.add("key" in body ? "403-with-key" : "403-no-key");
      continue;
    }
    const changed = byName(body.changed);
    const sent = body.values[body.changed];
    const gated = fields.filter((f) => f.visibleWhen?.field === body.changed && sees(f));
    const unwritable = !changed ? "nothing-unknown" : !sees(changed) ? "nothing-absent" : !seesUnmasked(changed) ? "nothing-masked" : !has(changed.update) ? "nothing-readonly" : undefined;
    if (unwritable) {
      expect(answer.status === 200 && answer.schema === RESOLVE_RESPONSE && canonical(answer.body) === nothing, "200 {fields: [], values: {}} (no rule is re-evaluated from a value the actor cannot write, D94 item 3, D103)");
      seen.add(unwritable);
      if (gated.length > 0) seen.add(`${unwritable}-${gated.some((f) => f.visibleWhen.in.includes(sent)) ? "match" : "miss"}`);
      continue;
    }
    // A field hidden by its own displayIf feeds no other rule (D94 item 3); the oracle does not model that state.
    if (changed.visibleWhen) {
      fail(where, `step ${step.id}: the resolve oracle does not judge a change of a field with its own visibleWhen`);
      continue;
    }
    if (answer.status !== 200 || answer.schema !== RESOLVE_RESPONSE || answer.bodyFile !== undefined || !answer.body) {
      expect(false, "200 with resolveResponse and an inline body");
      continue;
    }
    const listed = answer.body.fields ?? [];
    const patched = answer.body.values ?? {};
    const names = listed.map((f) => f?.name);
    if (new Set(names).size !== names.length) fail(where, `step ${step.id}: resolve lists a field twice`);
    // A dependent may move only when every other input of it is a value the actor sees unmasked.
    const movable = (f) => f && f.name !== body.changed && sees(f) && inputsOf(f).includes(body.changed) && inputsOf(f).every((n) => n === body.changed || seesUnmasked(byName(n)));
    for (const spec of listed) {
      const f = byName(spec?.name);
      if (!movable(f) || (f.visibleWhen?.field !== body.changed && "visible" in spec)) {
        fail(where, `step ${step.id}: resolve of ${body.changed} lists ${spec?.name} for ${actorName}, which does not depend on it, which the actor does not see, or which has an input the actor does not see unmasked (D94 item 3, D103)`);
      }
    }
    for (const [name, value] of Object.entries(patched)) {
      const f = byName(name);
      if (!movable(f) || !seesUnmasked(f)) fail(where, `step ${step.id}: resolve of ${body.changed} patches ${name} for ${actorName}, which does not depend on it or which the actor does not see unmasked (D94 item 3, D103)`);
      else if (f.visibleWhen?.field === body.changed && value !== null) fail(where, `step ${step.id}: a displayIf dependent is patched only to null (D103)`);
    }
    let shown = false;
    let hidden = false;
    for (const f of gated.filter(movable)) {
      const visible = f.visibleWhen.in.includes(sent);
      const spec = listed.find((x) => x?.name === f.name);
      if (!spec || !(visible ? spec.visible === undefined || spec.visible === true : spec.visible === false)) {
        fail(where, `step ${step.id}: ${f.name} is ${visible ? "visible" : "hidden"} for ${actorName} after this change; resolve lists it with visible ${visible ? "true (or absent)" : "false"} (D103)`);
      }
      if (visible) shown = true;
      else hidden = true;
    }
    const smuggled = Object.keys(body.values).filter((n) => n !== body.changed).map(byName).filter(Boolean);
    const smuggles = smuggled.some((f) => !seesUnmasked(f)) && smuggled.some((f) => seesUnmasked(f) && !has(f.update));
    if (shown) seen.add("gated-shown");
    if (hidden) seen.add("gated-hidden");
    seen.add(smuggles ? "writable-smuggle" : "writable");
  }
  db?.close();
  for (const k of seen) caseSeen.add(k);
  if (required) {
    const need = ["404-unknown", "404-malformed"];
    if (!bypasses) need.push("404-out-of-scope");
    if (!has(form.save)) need.push("403-with-key", "403-no-key");
    else {
      need.push("nothing-unknown");
      if (bypasses) need.push("gated-shown", "gated-hidden");
      else need.push("writable-smuggle", "nothing-readonly-match", "nothing-readonly-miss", "nothing-masked", "nothing-absent-match", "nothing-absent-miss");
    }
    for (const k of need) if (!seen.has(k)) fail(where, `the resolve case has no ${k} step for ${actorName} (D103)`);
    lintLeakedNames(where, manifest, actorName, fields, has, bypasses);
    if (actorName === manifest.actors.at(-1)) {
      for (const k of ["404-out-of-scope", "403-with-key", "403-no-key", "nothing-readonly-match", "nothing-readonly-miss", "nothing-masked", "nothing-absent-match", "nothing-absent-miss", "gated-shown", "gated-hidden", "writable-smuggle"]) {
        if (!caseSeen.has(k)) fail(where, `the resolve case has no ${k} step for any actor (D103)`);
      }
    }
  }
}

/** Required form cases (D102, D103): an actor inside the scope declares the names of the fields absent for it as leaks. */
function lintLeakedNames(where, manifest, actorName, fields, has, bypasses) {
  if (bypasses) return;
  const declared = new Set((manifest.leaks ?? []).filter((l) => !l.actors || l.actors.includes(actorName)).flatMap((l) => l.values ?? []));
  for (const f of fields) {
    if (!has(f.see) && !declared.has(f.name)) fail(where, `the case declares the name of the absent field ${f.name} as a leak for ${actorName}`);
  }
}

/**
 * D104, SEC-1: `GET /_xk/notifications` and the read calls (§8.9) from `input.notifications`.
 * Every answer is recomputed from `seed.sql` as the steps run: only the actor's own rows, newest
 * first; read calls change only the actor's own rows (`404` for any other id), and the expected
 * `effects` hold every row's read state at the end; `menuBadges` names only entries the actor may
 * see, counted inside its scope.
 */
function lintNotifications(where, dir, input, request, actorName, actor, protocol, manifest, actors) {
  const required = manifest?.id === "access/notifications-scope";
  const n = input.notifications;
  if (required && (manifest.subject !== "notifications" || !n || !n.badges || !input.scope?.where?.length)) fail(where, "the notifications case has subject notifications and declares notifications with badges and a scope (D104)");
  if (manifest?.subject === "notifications" && !n) fail(where, "a notifications case declares input.json notifications (D104)");
  if (n && manifest?.subject !== "notifications") fail(where, "input.json notifications belongs to subject \"notifications\" (D104)");
  if (input.realtime?.notifications && !n) fail(where, "input.json realtime.notifications belongs to a case with notifications (D137)");
  if (!n) return;
  const holds = (who, ability) => typeof ability === "string" && (who.abilities ?? []).includes(ability);
  const mine = (row) => String(row[n.owner]) === String(actor.id);
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const bare = (answer) => answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined;
  const clock = manifest?.clock;
  if (typeof clock !== "string") {
    fail(where, "a notifications case has a clock (read calls stamp it)");
    return;
  }
  const seen = new Set();
  let lastList = -1;
  let lastWrite = -1;
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readText(join(dir, "seed.sql")));
    const q = (name) => `"${name}"`;
    const rowsNow = () => db.prepare(`SELECT * FROM ${q(n.table)}`).all();
    const all = rowsNow();
    // A leak limited to some steps scans only those; the inbox leaks must hold for every answer.
    const declared = new Set((manifest?.leaks ?? []).filter((l) => (!l.actors || l.actors.includes(actorName)) && !l.steps).flatMap((l) => l.values ?? []));
    for (const row of all) {
      if (mine(row)) continue;
      for (const column of [n.title, n.message, n.url].filter(Boolean)) {
        if (row[column] !== null && !declared.has(String(row[column]))) fail(where, `${String(row[column])} (notification ${row[n.key]} of another actor) is not a declared leak for ${actorName} (D104)`);
      }
    }
    for (const badge of n.badges ?? []) {
      if (!holds(actor, badge.see) && !declared.has(badge.id)) fail(where, `menu entry ${badge.id}, which ${actorName} may not see, is not a declared leak for ${actorName} (D104)`);
    }
    const byKeyDesc = (a, b) => (a[n.key] === b[n.key] ? 0 : a[n.key] < b[n.key] ? 1 : -1);
    // D156: pages of `perPage` rows (without it, page 1 holds every row and a case keeps 20 or fewer per actor).
    const perPage = n.perPage ?? 20;
    const page = (number = 1) => {
      const rows = rowsNow().filter(mine).sort((a, b) => (a[n.createdAt] !== b[n.createdAt] ? (a[n.createdAt] < b[n.createdAt] ? 1 : -1) : byKeyDesc(a, b)));
      if (rows.length > (n.perPage === undefined ? 20 : 100)) fail(where, `a notifications case keeps 20 or fewer rows per actor (100 with perPage, D156)`);
      const items = rows.slice((number - 1) * perPage, number * perPage).map((row) => {
        const item = { createdAt: row[n.createdAt], id: String(row[n.key]), read: row[n.readAt] !== null, title: row[n.title], url: row[n.url] };
        if (n.message && row[n.message] !== null) item.message = row[n.message];
        return item;
      });
      const body = { hasMore: rows.length > number * perPage, items, unreadCount: rows.filter((row) => row[n.readAt] === null).length };
      if (n.badges) {
        body.menuBadges = {};
        for (const badge of n.badges.filter((b) => holds(actor, b.see))) {
          let count;
          try {
            count = scopedRows(db, input, actor, badge.where ?? []).length;
          } catch (error) {
            fail(where, `badge ${badge.id} cannot be counted: ${error.message}`);
            continue;
          }
          body.menuBadges[badge.id] = count === 0 ? null : { text: String(count) };
        }
      }
      return body;
    };
    request.steps.forEach((step, index) => {
      const path = pathOf(step.url);
      if (input.realtime && step.method === "POST" && path === input.realtime.auth) {
        lintNotificationChannel(where, step, answers.get(step.id), input, actorName, actor, actors, manifest, seen);
        return;
      }
      // D162: the sign-out and the page after it are checked by lintSignOut and change no notification.
      if (input.signOut && (path === input.signOut.endpoint || path === input.signOut.redirect)) return;
      if (n.page !== undefined && step.method === "GET" && path === n.page) {
        // D170: the page names exactly the channel the server authorizes for this actor.
        const answer = answers.get(step.id);
        const template = input.realtime?.notifications;
        const name = template ? template.replace("{id}", String(actor.id)) : undefined;
        const values = answer?.bodyValues ?? {};
        const ok = answer && step.url === n.page && headerOf(step, "X-Inertia") === "true" && !step.jarFrom && !step.as && !step.restart && answer.status === 200 && answer.schema === "page.schema.json" && answer.body === undefined && name !== undefined && values["/props/xk/notifications/channel"] === name;
        if (!ok) fail(where, `step ${step.id}: an Inertia visit of ${n.page} answers 200 with bodyValues {"/props/xk/notifications/channel": ${JSON.stringify(name ?? "realtime.notifications")}} for ${actorName} (D170)`);
        seen.add("page-channel");
        return;
      }
      if (path !== "/_xk/notifications" && !path.startsWith("/_xk/notifications/")) {
        // The oracle replays only notifications calls; any other step could change what badges count.
        fail(where, `step ${step.id}: a notifications case has only notifications steps, not ${step.method} ${path} (D104)`);
        return;
      }
      const answer = answers.get(step.id);
      if (!answer) return;
      const known = (step.method === "GET" && path === "/_xk/notifications") || (step.method === "POST" && (path === "/_xk/notifications/read-all" || /^\/_xk\/notifications\/[^/]+\/read$/.test(path)));
      if (!known) {
        fail(where, `step ${step.id}: ${step.method} ${path} is no notifications call the oracle knows`);
        return;
      }
      if (step.body !== undefined) fail(where, `step ${step.id}: a notifications step sends no body`);
      const query = step.url.includes("?") ? step.url.slice(step.url.indexOf("?") + 1) : undefined;
      const listing = step.method === "GET" && path === "/_xk/notifications";
      // D156: one raw page parameter of at most 4 characters; a repeated page, percent-escapes and longer values are not modelled.
      if (step.url.includes("#") || (query !== undefined && (!listing || !/^page=[^&=%+]{0,4}$/.test(query)))) fail(where, `step ${step.id}: a notifications step carries no fragment, and only a list step one page parameter of at most 4 characters without % or + (D104, D156)`);
      if (query !== undefined && n.perPage === undefined) fail(where, `step ${step.id}: a page parameter needs notifications.perPage (D156)`);
      const readStep = step.method === "POST" && /^\/_xk\/notifications\/[^/]+\/read$/.test(path);
      if (step.sameAs !== undefined && !readStep) fail(where, `step ${step.id}: sameAs in a notifications case is only on a read of an unknown id (D156)`);
      if (answer.status === 400 && step.headers && headerOf(step, "X-Xitekit") !== "1" && headerOf(step, "X-Inertia") === undefined) return;
      if (answer.ignore !== undefined) fail(where, `step ${step.id}: a notifications step compares the whole answer, no ignore (D104)`);
      const expect = (ok, what) => {
        if (!ok) fail(where, `step ${step.id}: ${step.method} ${path} must answer ${what} for ${actorName}, not ${answer.status}${answer.body !== undefined || answer.schema !== undefined || answer.bodyFile !== undefined ? " with this body" : ""} (D104)`);
      };
      if (listing && query !== undefined) {
        // D156: page is a canonical decimal from 1; anything else is a bare 400.
        const value = query.slice("page=".length);
        if (!/^[1-9][0-9]{0,3}$/.test(value)) {
          expect(answer.status === 400 && bare(answer), `400 without a body (page ${JSON.stringify(value)} is no page number, D156)`);
          seen.add(value === "0" ? "page-zero" : /^0[0-9]+$/.test(value) ? "page-padded" : /^[0-9]*$/.test(value) ? "page-empty" : "page-text");
          return;
        }
        const number = Number(value);
        const want = page(number);
        expect(answer.status === 200 && answer.schema === "notifications.schema.json" && answer.bodyFile === undefined && canonical(answer.body) === canonical(want), `200 ${JSON.stringify(want)} (page ${number}, D156)`);
        const cache = Object.entries(answer.headers ?? {}).find(([name]) => name.toLowerCase() === "cache-control")?.[1];
        if (cache !== "no-store") fail(where, `step ${step.id}: the notifications answer expects Cache-Control: no-store (D75 item 4, D104)`);
        if (number > 1) seen.add(want.items.length > 0 ? "page-later" : "page-beyond");
        if (number > 1 && want.items.length === perPage && !want.hasMore) seen.add("page-full-last");
        lastList = index;
        return;
      }
      if (listing) {
        const want = page();
        expect(answer.status === 200 && answer.schema === "notifications.schema.json" && answer.bodyFile === undefined && canonical(answer.body) === canonical(want), `200 ${JSON.stringify(want)}`);
        const cache = Object.entries(answer.headers ?? {}).find(([name]) => name.toLowerCase() === "cache-control")?.[1];
        if (cache !== "no-store") fail(where, `step ${step.id}: the notifications answer expects Cache-Control: no-store (D75 item 4, D104)`);
        seen.add("list");
        lastList = index;
        return;
      }
      lastWrite = index;
      if (step.method === "POST" && path === "/_xk/notifications/read-all") {
        expect(answer.status === 204 && bare(answer), "204 without a body");
        const changed = db.prepare(`UPDATE ${q(n.table)} SET ${q(n.readAt)} = ? WHERE ${q(n.owner)} = ? AND ${q(n.readAt)} IS NULL`).run(clock, actor.id).changes;
        const othersUnread = rowsNow().some((row) => !mine(row) && row[n.readAt] === null);
        if (changed > 0 && othersUnread) seen.add("read-all");
        return;
      }
      const match = /^\/_xk\/notifications\/([^/]+)\/read$/.exec(path);
      let id;
      try {
        id = decodeURIComponent(match[1]);
      } catch {
        id = undefined;
      }
      const row = rowsNow().find((r) => String(r[n.key]) === id);
      if (row && mine(row)) {
        expect(answer.status === 204 && bare(answer), "204 without a body (the actor's own notification)");
        if (row[n.readAt] === null) seen.add("read-own");
        db.prepare(`UPDATE ${q(n.table)} SET ${q(n.readAt)} = COALESCE(${q(n.readAt)}, ?) WHERE ${q(n.key)} = ?`).run(clock, row[n.key]);
      } else {
        expect(answer.status === 404 && bare(answer), "404 without a body (not the actor's notification)");
        if (row && row[n.readAt] === null) seen.add("read-other");
        else if (!row) seen.add("read-unknown");
        // D156: the unknown id is the twin of another actor's id; the runner compares the two answers.
        if (step.sameAs !== undefined) {
          const twin = request.steps.find((s) => s.id === step.sameAs);
          const twinMatch = twin && twin.method === "POST" ? /^\/_xk\/notifications\/([^/]+)\/read$/.exec(pathOf(twin.url)) : null;
          let twinId;
          try {
            twinId = twinMatch ? decodeURIComponent(twinMatch[1]) : undefined;
          } catch {
            twinId = undefined;
          }
          const twinRow = twinId === undefined ? undefined : all.find((r) => String(r[n.key]) === twinId);
          const taken = request.steps.some((s) => s !== step && s.sameAs === step.sameAs);
          if (row || taken || !twinRow || mine(twinRow) || request.steps.indexOf(twin) >= index || answers.get(twin.id)?.status !== 404) fail(where, `step ${step.id}: sameAs in a notifications case names an earlier read of another actor's notification, and this step reads an unknown id (D156)`);
          else seen.add("read-twin");
        }
      }
    });
    // Read calls are checked where a runner sees them: the row state after the last step.
    const effects = protocol.effects?.db?.[n.table];
    const finalRows = rowsNow();
    const want = canonical(finalRows.map((row) => ({ id: row[n.key], [n.readAt]: row[n.readAt] })).sort((a, b) => (a.id < b.id ? -1 : 1)));
    const got = canonical((effects ?? []).map((row) => ({ id: row.id, [n.readAt]: row[n.readAt] })).sort((a, b) => (a.id < b.id ? -1 : 1)));
    if (n.key !== "id") fail(where, "a notifications case keys its table by id (effects match rows by id)");
    if (want !== got || (effects ?? []).some((row) => Object.keys(row).some((k) => k !== "id" && k !== n.readAt))) {
      fail(where, `effects.db.${n.table} must list every row with exactly id and ${n.readAt} after the last step for ${actorName}: ${want} (D104)`);
    }
    for (const table of Object.keys(protocol.effects?.db ?? {})) if (table !== n.table) fail(where, `effects.db.${table}: a notifications case replays only ${n.table}`);
  } finally {
    db.close();
  }
  if (required) {
    for (const k of ["list", "read-own", "read-other", "read-unknown", "read-all", "read-twin", "page-later", "page-beyond", "page-full-last", "page-zero", "page-padded", "page-text"]) if (!seen.has(k)) fail(where, `the notifications case has no ${k} step for ${actorName} (D104, D156)`);
    if (!n.perPage) fail(where, "the notifications case declares perPage (D156)");
    if (!n.page || !seen.has("page-channel")) fail(where, `the notifications case declares notifications.page and visits it as ${actorName} (D170)`);
    if (!input.realtime?.notifications) fail(where, "the notifications case declares realtime.notifications (D137)");
    else for (const k of ["channel-own", "channel-actor", "channel-id", "channel-kind", "channel-other", "channel-signed-out", "channel-signed-out-other"]) if (!seen.has(k)) fail(where, `the notifications case has no ${k} subscription step for ${actorName} (D137)`);
    if (lastList < lastWrite) fail(where, "the notifications case lists again after its last read call (D104)");
    if (actorName === manifest.actors.at(-1)) lintBadgeCoverage(where, dir, input, manifest, actors);
  }
}

/**
 * D82, D137: the notifications channel is authorized only for its own actor: the declared name with
 * the actor's id answers 200 {auth}; another actor's name, another id or id form, another channel
 * kind and a suffix each a bare 403.
 */
function lintNotificationChannel(where, step, answer, input, actorName, actor, actors, manifest, seen) {
  const template = input.realtime.notifications;
  if (!template) {
    fail(where, `step ${step.id}: a notifications case subscribes only with realtime.notifications declared (D137)`);
    return;
  }
  if (step.url !== input.realtime.auth) fail(where, `step ${step.id}: a subscription step posts to ${input.realtime.auth} itself, no query or fragment (D137)`);
  const body = step.body ?? {};
  if (Object.keys(body).sort().join(",") !== "channel_name,socket_id" || typeof body.channel_name !== "string" || typeof body.socket_id !== "string") {
    fail(where, `step ${step.id}: a subscription step sends exactly {socket_id, channel_name} (D137)`);
    return;
  }
  if (step.restart) fail(where, `step ${step.id}: a subscription step keeps the actor's session (D137)`);
  if (!answer) return;
  const [head, tail] = template.split("{id}");
  const nameOf = (who) => `${head}${String(who.id)}${tail}`;
  const channel = body.channel_name;
  const bare = answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined;
  const cache = Object.entries(answer.headers ?? {}).find(([h]) => h.toLowerCase() === "cache-control")?.[1];
  const expect = (ok, what, tag) => {
    if (!ok) fail(where, `step ${step.id}: ${channel} answers ${what} to ${actorName}, is ${answer.status} (D82, D137)`);
    seen.add(tag);
  };
  if (step.anonymous || answer.statusIn) fail(where, `step ${step.id}: a subscription step is sent in the actor's session and pins one status (D137)`);
  if (step.jarFrom !== undefined) {
    // D162: the signed-out session's cookies on the actor's own channel.
    expect(answer.status === 403 && bare && cache === "no-store", "a bare 403 with no-store (the signed-out session's cookies)", channel === nameOf(actor) ? "channel-signed-out" : "channel-signed-out-other");
    return;
  }
  if (channel === nameOf(actor)) {
    expect(answer.status === 200 && canonical(answer.ignore ?? []) === canonical(["/auth"]) && typeof answer.body?.auth === "string" && Object.keys(answer.body).length === 1 && cache === "no-store", "200 {auth} with /auth ignored and no-store (the actor's own channel)", "channel-own");
    return;
  }
  const owner = manifest.actors.find((name) => name !== actorName && nameOf(actors[name] ?? {}) === channel);
  const id = channel.startsWith(head) && channel.endsWith(tail) && channel.length > head.length + tail.length ? channel.slice(head.length, channel.length - tail.length) : undefined;
  const kind = owner ? "channel-actor" : !channel.startsWith("private-") ? "channel-kind" : id !== undefined && !id.includes(".") ? "channel-id" : "channel-other";
  const what = { "channel-actor": `the channel of ${owner}`, "channel-kind": "a presence or public form", "channel-id": "another id or id form", "channel-other": "another name or a suffix" }[kind];
  expect(answer.status === 403 && bare && cache === "no-store", `a bare 403 with no-store (${what})`, kind);
}

/** The required notifications case must make the badge rules observable (D104). */
function lintBadgeCoverage(where, dir, input, manifest, actors) {
  const badges = input.notifications.badges ?? [];
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readText(join(dir, "seed.sql")));
    const unscoped = (badge) => scopedRows(db, { ...input, scope: undefined }, {}, badge.where ?? []).length;
    const people = manifest.actors.map((name) => actors[name] ?? {});
    if (people.length < 2 || !people.some((who) => (who.abilities ?? []).includes(input.scope.bypass))) fail(where, "the notifications case has two or more actors, one of them bypassing the scope (D104)");
    for (const b of badges) if (!people.some((who) => (who.abilities ?? []).includes(b.see))) fail(where, `badge ${b.id} is seen by no actor of the case (D104)`);
    const bypasses = (who) => (who.abilities ?? []).includes(input.scope.bypass);
    const sees = (who, badge) => (who.abilities ?? []).includes(badge.see);
    const scoped = (who, badge) => scopedRows(db, input, who, badge.where ?? []).length;
    if (!people.some((who) => !bypasses(who) && badges.some((b) => sees(who, b) && scoped(who, b) > 0 && scoped(who, b) < unscoped(b)))) {
      fail(where, "the notifications case has no actor inside the scope whose badge count is above 0 and below the unscoped count (D104)");
    }
    if (!people.some((who) => badges.some((b) => sees(who, b) && scoped(who, b) === 0))) fail(where, "the notifications case has no badge that counts 0 for an actor who sees it (D104)");
    if (!people.some((who) => badges.some((b) => !sees(who, b) && scoped(who, b) > 0))) fail(where, "the notifications case has no badge hidden from an actor for whom it would count above 0 (D104)");
  } finally {
    db.close();
  }
}

/**
 * D105, SEC-1: `GET /_xk/palette` (D79) from `input.palette`. Every answer is recomputed from
 * `seed.sql`: `403` without the palette ability; `{modules: []}` for a missing, short, long or
 * control-character term and for any `module`/`cursor` request; otherwise only modules the actor
 * may see, with rows inside its scope whose searchable columns (masked ones only for actors who
 * may unmask them) hold the term.
 */
function lintPalette(where, dir, input, request, actorName, actor, protocol, manifest, actors) {
  const required = manifest?.id === "access/palette-scope";
  const pal = input.palette;
  if (required && (manifest.subject !== "palette" || !pal || !input.scope?.where?.length)) fail(where, "the palette case has subject palette and declares palette and a scope (D105)");
  if (manifest?.subject === "palette" && !pal) fail(where, "a palette case declares input.json palette (D105)");
  if (pal && manifest?.subject !== "palette") fail(where, "input.json palette belongs to subject \"palette\" (D105)");
  if (!pal) return;
  // D151: a step as another actor is modelled with that actor's abilities and scope.
  let who = actor;
  const holds = (ability) => typeof ability === "string" && (who.abilities ?? []).includes(ability);
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const bare = (answer) => answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined;
  const minLength = pal.minLength ?? 2;
  const pageSize = pal.pageSize ?? 50;
  const key = input.resource.key;
  const seen = new Set();
  // D148: cursors this actor captured, by name: the module, the raw q and the offset of the next page.
  const captured = new Map();
  const times = stepTimes(where, manifest?.clock ?? "1970-01-01T00:00:00Z", request);
  const timeOf = new Map(request.steps.map((s, i) => [s.id, times[i]]));
  // D161: a cursor's age at a step; a step within 60 s of the expiry pins nothing.
  const lifetime = (pal.cursorMinutes ?? 0) * 60;
  const ageOf = (step, issued) => timeOf.get(step.id) - issued.at;
  const expiredAt = (step, issued) => {
    if (!lifetime || !issued) return false;
    const age = ageOf(step, issued);
    if (Math.abs(age - lifetime) < 60) fail(where, `step ${step.id}: a cursor ${age} s old is within 60 s of its ${lifetime} s lifetime (D161)`);
    return age >= lifetime;
  };
  const clockStart = Date.parse(manifest?.clock ?? "1970-01-01T00:00:00Z") / 1000;
  const lateNames = new Set();
  // D161: live pages each captured cursor answered; an expiring cursor must have answered two.
  const uses = new Map();
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readText(join(dir, "seed.sql")));
    const columns = new Set(db.prepare(`SELECT name FROM pragma_table_info('${input.resource.table}')`).all().map((r) => r.name));
    const ids = pal.modules.map((m) => m.id);
    if (new Set(ids).size !== ids.length) fail(where, "palette module ids are unique (D79)");
    const masked = new Set(pal.modules.flatMap((m) => m.search.filter((c) => c.unmask).map((c) => c.column)));
    for (const module of pal.modules) {
      for (const column of [...module.search.map((c) => c.column), module.titleColumn, module.subtitleColumn].filter(Boolean)) {
        if (!columns.has(column)) fail(where, `palette module ${module.id}: ${column} is no column of ${input.resource.table}`);
      }
      for (const column of [module.titleColumn, module.subtitleColumn].filter(Boolean)) {
        if (masked.has(column)) fail(where, `palette module ${module.id}: ${column} is masked for some actors, so it is never a title or subtitle (D79 item 5)`);
      }
      for (const column of [module.titleColumn, module.subtitleColumn].filter(Boolean)) {
        const gated = (other) => Object.values(actors ?? {}).some((who) => [pal.ability, module.see].every((a) => (who.abilities ?? []).includes(a)) && !(who.abilities ?? []).includes(other.see));
        if (pal.modules.some((other) => other.search.some((c) => c.column === column) && gated(other))) {
          fail(where, `palette module ${module.id}: ${column} is searched in a module some actor of this one may not see, so it is never its title or subtitle (D105)`);
        }
      }
      for (const c of module.search) {
        if (!c.unmask && masked.has(c.column)) fail(where, `palette module ${module.id}: ${c.column} is searched with unmask in another module, so it needs unmask here too`);
      }
    }
    const all = db.prepare(`SELECT * FROM "${input.resource.table}"`).all().sort((a, b) => (a[key] < b[key] ? -1 : 1));
    const scopeOf = (someone) => new Set(scopedRows(db, input, someone).map((r) => r[key]));
    let inScope = scopeOf(actor);
    const lower = (v) => String(v).replace(/[A-Z]/g, (c) => c.toLowerCase());
    const matching = (row, module, term, may) => module.search.filter(({ column, unmask }) => (!unmask || may(unmask)) && row[column] !== null && row[column] !== undefined && lower(row[column]).includes(lower(term)));
    const results = (module, term) => all.filter((row) => inScope.has(row[key]) && matching(row, module, term, holds).length > 0);
    const itemOf = (step, module, row) => {
      if (row[module.titleColumn] === null) fail(where, `step ${step.id}: row ${row[key]} has a NULL ${module.titleColumn}`);
      const item = { action: { url: module.url.replaceAll("{key}", encodeURIComponent(String(row[key]))) }, id: String(row[key]), title: String(row[module.titleColumn]) };
      if (module.subtitleColumn && row[module.subtitleColumn] !== null) item.subtitle = String(row[module.subtitleColumn]);
      return item;
    };
    // D148: a page with more results carries its opaque cursor, ignored; a capture keeps it for a later page.
    const issue = (step, answer, pointer, cursor, allowIgnore) => {
      allowIgnore.push(pointer);
      const value = pointer.split("/").slice(1).reduce((v, k) => v?.[k], answer.body);
      if (typeof value !== "string" || !/^[A-Za-z0-9._~-]{1,512}$/.test(value)) fail(where, `step ${step.id}: the page has more results, so it carries an opaque cursor of 1 to 512 [A-Za-z0-9._~-] at ${pointer} (D79 item 3, D148)`);
      if (!(answer.ignore ?? []).includes(pointer)) fail(where, `step ${step.id}: the opaque cursor ${pointer} is ignored (D148)`);
      for (const [name, source] of Object.entries(answer.capture ?? {})) if (source === pointer) captured.set(name, { ...cursor, owner: step.as ?? null, at: timeOf.get(step.id) });
    };
    for (const module of pal.modules) {
      if (holds(module.see)) continue;
      for (const value of [module.id, module.title]) {
        if (!(manifest?.leaks ?? []).some((l) => (!l.actors || l.actors.includes(actorName)) && !l.steps && (l.values ?? []).includes(value))) {
          fail(where, `palette module ${module.id}: ${value}, which ${actorName} may not see, is a declared leak for ${actorName} on every step (D105)`);
        }
      }
    }
    const refusedPeer = peerOwnTracker();
    for (const step of request.steps) {
      who = stepActor(step, actor);
      inScope = scopeOf(who);
      const mark = step.as ? new Set() : seen;
      const path = pathOf(step.url);
      if (path !== "/_xk/palette") {
        fail(where, `step ${step.id}: a palette case has only GET /_xk/palette steps, not ${step.method} ${path} (D105)`);
        continue;
      }
      const answer = answers.get(step.id);
      if (!answer) continue;
      if (step.method !== "GET" || step.body !== undefined) fail(where, `step ${step.id}: a palette step is a GET without a body`);
      if (headerOf(step, "X-Inertia") !== undefined) fail(where, `step ${step.id}: a palette step is plain JSON, no X-Inertia (D79 item 2)`);
      if (step.restart) fail(where, `step ${step.id}: a palette cursor is bound to the actor, not the login session (D79 item 5), so a palette case does not restart (D148)`);
      if (answer.status === 400 && step.headers && headerOf(step, "X-Xitekit") !== "1") continue;
      const allowIgnore = [];
      const query = step.url.includes("?") ? step.url.slice(step.url.indexOf("?") + 1) : "";
      if (step.url.includes("#") || query.includes("+")) fail(where, `step ${step.id}: a palette step carries no fragment and no raw + (values are encodeURIComponent-encoded, D79 item 2)`);
      const names = query === "" ? [] : query.split("&").map((pair) => pair.split("=")[0]);
      if (names.some((name) => name.includes("%"))) fail(where, `step ${step.id}: a palette step does not percent-encode parameter names`);
      if (new Set(names).size !== names.length) fail(where, `step ${step.id}: a palette step repeats no parameter`);
      const params = new URLSearchParams(query);
      const expect = (ok, what) => {
        if (!ok) fail(where, `step ${step.id}: GET ${step.url} must answer ${what} for ${actorName}, not ${answer.status}${answer.body !== undefined || answer.schema !== undefined || answer.bodyFile !== undefined ? " with this body" : ""} (D105)`);
      };
      if (!holds(pal.ability)) {
        expect(answer.status === 403 && bare(answer), `403 without a body (no ${pal.ability})`);
        mark.add("403");
        continue;
      }
      const raw = params.get("q");
      const q = (raw ?? "").replace(UNICODE_TRIM, "");
      if (/[^\x00-\x7f]/.test(q)) fail(where, `step ${step.id}: a palette case term is ASCII once trimmed (case folding beyond ASCII is not modelled)`);
      let want = { modules: [] };
      let kind;
      const trimmed = raw !== null && raw !== q;
      if (/[%_]/.test(q)) mark.add(q.includes("%") ? "wildcard-percent" : "wildcard-underscore");
      const placeholder = /^\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}(.*)$/s.exec(params.get("cursor") ?? "");
      const issued = placeholder && params.has("module") ? captured.get(placeholder[1]) : undefined;
      const usable = raw !== null && !/[\x00-\x1f\x7f]/.test(q) && [...q].length >= minLength && [...q].length <= 200;
      const unseen = (module, term) => all.filter((row) => matching(row, module, term, () => true).length > 0);
      if (issued && expiredAt(step, issued)) {
        // D161: an expired cursor of this actor, for its own module and q, with results beyond its position: only its age refuses it.
        const module = pal.modules.find((m) => m.id === params.get("module"));
        if (placeholder[2] !== "" || issued.owner !== (step.as ?? null) || module?.id !== issued.module || raw !== issued.raw || !holds(module.see) || results(module, q).length <= issued.offset) fail(where, `step ${step.id}: an expired cursor is sent untampered by the actor that captured it, for its own module and q, with results beyond its position, so its age is the only cause (D161)`);
        if (!lateNames.has(placeholder[1]) || (uses.get(placeholder[1]) ?? 0) < 2) fail(where, `step ${step.id}: an expired cursor first answered two pages, one at least half its lifetime after issue, so a single-use cursor cannot pass for an expiring one (D161)`);
        kind = "cursor-expired";
      } else if (issued && placeholder[2] !== "") {
        // A captured cursor with a character appended: an unsigned offset or keyset parser accepts it.
        kind = "cursor-tampered";
        if (params.get("module") !== issued.module || raw !== issued.raw) fail(where, `step ${step.id}: a tampered cursor keeps its module and q, so only the tampering refuses it (D148)`);
      } else if (placeholder && placeholder[2] !== "") {
        fail(where, `step ${step.id}: a tampered cursor appends to a cursor ${actorName} captured earlier (D148)`);
      } else if (placeholder && params.has("module") && !issued) {
        // A placeholder this actor never captured is sent as its never-issued fallback.
        kind = "cursor-uncaptured";
      } else if (issued && issued.owner !== (step.as ?? null)) {
        // D151: a cursor another actor captured, sent for its own module and q: only the actor binding refuses it.
        const module = pal.modules.find((m) => m.id === params.get("module"));
        if (step.as) fail(where, `step ${step.id}: a step as another actor uses only that actor's own cursor (D151)`);
        if (module?.id !== issued.module || raw !== issued.raw || !holds(module.see) || results(module, q).length <= issued.offset) fail(where, `step ${step.id}: another actor's cursor is sent for its own module and q, with results for ${actorName} beyond its position, so the actor is the only cause (D151)`);
        refusedPeer.refuse(placeholder[1]);
        kind = "cursor-peer";
      } else if (issued) {
        const module = pal.modules.find((m) => m.id === params.get("module"));
        if (raw !== issued.raw && raw !== null && lower(q) === lower(issued.term)) fail(where, `step ${step.id}: q differs from the cursor's only in case or white space, which a case does not pin (D148)`);
        if (module?.id === issued.module && raw === issued.raw) {
          const rows = results(module, q);
          const next = issued.offset + pageSize;
          const page = { id: module.id, items: rows.slice(issued.offset, next).map((row) => itemOf(step, module, row)), title: module.title };
          if (next < rows.length) {
            page.cursor = answer.body?.modules?.[0]?.cursor;
            issue(step, answer, "/modules/0/cursor", { module: module.id, raw, term: q, offset: next }, allowIgnore);
          } else {
            mark.add("cursor-last");
            const lastKey = rows.at(-1)?.[key];
            // A has-more flag computed before the scope would set a cursor here.
            if (unseen(module, q).some((row) => !inScope.has(row[key]) && row[key] > lastKey)) mark.add("cursor-last-scoped");
          }
          if (issued.offset > 0 && next < rows.length) mark.add("cursor-middle");
          if (page.items.length > 0) uses.set(placeholder[1], (uses.get(placeholder[1]) ?? 0) + 1);
          if (lifetime && ageOf(step, issued) >= lifetime / 2 && page.items.length > 0) {
            mark.add("cursor-late");
            lateNames.add(placeholder[1]);
            // D161: issued a lifetime after the sign-in and still live, so the age runs from the issue.
            if (issued.at - clockStart >= lifetime) mark.add("cursor-late-issued");
          }
          if (page.items.length > 0) want.modules.push(page);
          if (step.as && page.items.length > 0) refusedPeer.own(placeholder[1]);
          // "Unscoped" here is every matching row, as a server that skips the scope would page them.
          const everyone = all.filter((row) => matching(row, module, q, holds).length > 0);
          if (canonical(everyone.slice(issued.offset, next).map((r) => r[key])) !== canonical(rows.slice(issued.offset, next).map((r) => r[key]))) mark.add("cursor-rescoped");
          if (unseen(module, q).some((row) => inScope.has(row[key]) && row[key] > (rows[issued.offset - 1]?.[key] ?? -Infinity) && !rows.includes(row))) mark.add("cursor-masked-skip");
          kind = "cursor-next";
        } else if (module?.id === issued.module) {
          kind = issued.offset > pageSize ? "cursor-other-q-later" : "cursor-other-q";
          if (!usable || results(module, q).length <= issued.offset) fail(where, `step ${step.id}: a cursor sent with another q tests the binding only with a usable term that has results beyond the cursor's position (D148)`);
        } else if (raw !== issued.raw) {
          fail(where, `step ${step.id}: a cursor sent for another module keeps its q, so only the module binding refuses it (D148)`);
        } else if (module && holds(module.see)) {
          kind = issued.offset > pageSize ? "cursor-module-later" : "cursor-other-module";
          if (results(module, q).length <= issued.offset) fail(where, `step ${step.id}: a cursor sent for another module tests the binding only when that module has results beyond the cursor's position (D148)`);
        } else {
          kind = !module ? "cursor-unknown-module" : issued.offset > pageSize ? "cursor-module-later" : "cursor-hidden-module";
          if (module && unseen(module, q).length <= issued.offset) fail(where, `step ${step.id}: a cursor sent for a hidden module tests the binding only when that module has rows beyond the cursor's position (D148)`);
        }
      } else if (params.has("module") || params.has("cursor")) {
        const module = pal.modules.find((m) => m.id === params.get("module"));
        kind = !params.has("cursor") ? "paging-module-only" : !params.has("module") ? "paging-cursor-only" : !module ? "paging-unknown" : holds(module.see) ? "paging-forged" : "paging-hidden-module";
      } else if (raw === null) {
        kind = "no-term";
      } else if (/[\x00-\x1f\x7f]/.test(q)) {
        kind = "control";
      } else if ([...q].length < minLength) {
        kind = "short";
        if (trimmed && q !== "" && [...raw].length >= minLength) mark.add("trimmed-short");
      } else if ([...q].length > 200) {
        kind = "long";
      } else {
        const shown = new Set();
        const unscoped = new Set(scopedRows(db, { ...input, scope: { where: input.scope?.where ?? [] } }, actor).map((r) => r[key]));
        let outside = false;
        for (const module of pal.modules.filter((m) => holds(m.see))) {
          const rows = results(module, q);
          if (rows.length === 0) continue;
          // A title the actor reaches on a later page is no leak on this one.
          for (const row of rows) shown.add(String(row[module.titleColumn]));
          const page = { id: module.id, items: rows.slice(0, pageSize).map((row) => itemOf(step, module, row)), title: module.title };
          if (rows.length > pageSize) {
            const pointer = `/modules/${want.modules.length}/cursor`;
            page.cursor = answer.body?.modules?.[want.modules.length]?.cursor;
            issue(step, answer, pointer, { module: module.id, raw, term: q, offset: pageSize }, allowIgnore);
            mark.add("cursor-first");
          } else if (rows.length === pageSize && unseen(module, q).some((row) => !inScope.has(row[key]))) {
            mark.add("first-full-scoped");
          }
          want.modules.push(page);
          if (rows.some((row) => !unscoped.has(row[key]))) mark.add("bypass-hit");
          if (rows.some((row) => matching(row, module, q, holds).every((c) => !lower(row[c.column]).startsWith(lower(q))))) mark.add("infix-hit");
          if (rows.some((row) => matching(row, module, q, holds).every((c) => c.unmask))) mark.add("unmasked-hit");
          if (manifest.actors.map((name) => actors?.[name] ?? {}).some((who) => !(who.abilities ?? []).includes(module.see) && (who.abilities ?? []).includes(pal.ability))) mark.add("gated-module-hit");
        }
        kind = want.modules.length > 0 ? "hit" : "miss";
        if (kind === "hit" && trimmed) mark.add(/[^\x00-\x7f]/.test(raw) ? "trimmed-unicode-hit" : /[\x00-\x1f\x7f]/.test(raw) ? "trimmed-control-hit" : "trimmed-hit");
        // Rows that match the term but are not reachable for this actor must never reach it.
        const everyone = () => true;
        for (const module of pal.modules) {
          for (const row of all) {
            if (matching(row, module, q, everyone).length === 0) continue;
            if (holds(module.see) && inScope.has(row[key]) && matching(row, module, q, holds).length > 0) continue;
            outside = true;
            if (!holds(module.see)) mark.add("hidden-module-match");
            else if (matching(row, module, q, holds).length === 0) mark.add("masked-match");
            else mark.add("outside-scope-match");
            const title = String(row[module.titleColumn]);
            if (shown.has(title) || step.as) continue;
            const declared = (manifest?.leaks ?? []).some((l) => (!l.actors || l.actors.includes(actorName)) && (!l.steps || l.steps.includes(step.id)) && (l.values ?? []).includes(title));
            if (!declared) fail(where, `step ${step.id}: ${title} matches the term but is not reachable for ${actorName}, so it is a declared leak (D105)`);
          }
        }
        if (kind === "hit" && outside) mark.add("partial-hit");
      }
      if ((answer.ignore ?? []).some((p) => !allowIgnore.includes(p))) fail(where, `step ${step.id}: a palette step compares the whole answer and ignores only the opaque cursors (D105, D148)`);
      for (const [name, source] of Object.entries(answer.capture ?? {})) if (!allowIgnore.includes(source)) fail(where, `step ${step.id}: capture ${name} names ${source}, which is no cursor of this answer (D148)`);
      expect(answer.status === 200 && answer.schema === "shared-props.schema.json#/$defs/paletteResponse" && answer.bodyFile === undefined && canonical(answer.body) === canonical(want), `200 ${JSON.stringify(want)}`);
      const caches = Object.entries(answer.headers ?? {}).filter(([name]) => name.toLowerCase() === "cache-control");
      const cache = caches.length === 1 ? caches[0][1] : undefined;
      if (cache !== "no-store") fail(where, `step ${step.id}: the palette answer expects Cache-Control: no-store (D79 item 3, D105)`);
      mark.add(kind);
    }
    if (refusedPeer.ok()) seen.add("peer-own");
  } finally {
    db.close();
  }
  who = actor;
  if (required) {
    const need = holds(pal.ability)
      ? ["hit", "miss", "short", "long", "control", "no-term", "paging-forged", "paging-unknown", "paging-module-only", "paging-cursor-only", "trimmed-hit", "trimmed-short", "trimmed-control-hit", "trimmed-unicode-hit", "infix-hit", "wildcard-percent", "wildcard-underscore", "cursor-first", "cursor-next", "cursor-middle", "cursor-last", "cursor-other-q", "cursor-other-q-later", "cursor-module-later", "cursor-tampered", "cursor-peer", "peer-own", "cursor-late", "cursor-late-issued", "cursor-expired"]
      : ["403"];
    if (!pal.cursorMinutes) fail(where, "the required case access/palette-scope declares palette.cursorMinutes (D161)");
    for (const k of need) if (!seen.has(k)) fail(where, `the palette case has no ${k} step for ${actorName} (D105)`);
    const caseSeen = paletteSeen.get(dir) ?? new Set();
    paletteSeen.set(dir, caseSeen);
    for (const k of seen) caseSeen.add(k);
    if (actorName === manifest.actors.at(-1)) {
      for (const k of ["outside-scope-match", "masked-match", "hidden-module-match", "403", "bypass-hit", "unmasked-hit", "gated-module-hit", "paging-hidden-module", "partial-hit", "cursor-other-module", "cursor-hidden-module", "cursor-rescoped", "cursor-last-scoped", "cursor-masked-skip", "first-full-scoped"]) {
        if (!caseSeen.has(k)) fail(where, `the palette case has no ${k} step for any actor (D105)`);
      }
    }
  }
}

const paletteSeen = new Map();
// Unicode White_Space as N3 and D37 list it (not U+FEFF).
const UNICODE_TRIM = /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g;

/**
 * D101, SEC-1: options of an `async_select` field with a `source` come from the case resource
 * inside the actor's scope, ordered by key, `{value, label}`, `hasMore: false`; a field the actor
 * may not see, or a name that is no such field, answers 404, never options.
 */
/**
 * Search engine cases (D124, D140): a table with `search.driver: "engine"` answers every
 * `GET <table url>?search=<term>&sort=<key>` step from SQL after the engine. The oracle builds the
 * engine's index from the seed plus `input.json` `engine.stale` (stale documents replace or add
 * by key), indexes only the declared fields that are columns without `see` or `sensitive`,
 * matches a term as a prefix of a word of an indexed value, filters candidates by the scope
 * values of the indexed document, and keeps only keys whose current row is inside the actor's
 * scope; cells come from the database. Terms are single words far from every other indexed
 * word, so a typo-tolerant or prefix-matching engine finds the same rows.
 */
const words = (value) => (value === null || value === undefined ? [] : String(value).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
function lintSearchEngine(where, dir, input, request, actorName, actor, protocol, files, manifest, actors) {
  const table = input.table;
  if (input.engine && table?.search?.driver !== "engine") fail(where, "engine is only for a table whose search.driver is engine (D140)");
  if (table?.search?.driver !== "engine") return;
  if ((table.search.relations ?? []).length > 0) fail(where, "the engine oracle covers fields only; declare no relations (D140)");
  const key = input.resource.key;
  const columns = new Map((table.columns ?? []).map((c) => [c.name, c]));
  for (const name of table.search.fields ?? []) if (!columns.has(name)) fail(where, `search field ${name} is not a column of the case table (D140)`);
  const indexed = (table.search.fields ?? []).filter((name) => columns.has(name) && !columns.get(name).see && !columns.get(name).sensitive);
  const db = new DatabaseSync(":memory:");
  let seed;
  let columnNames;
  try {
    db.exec(readText(join(dir, "seed.sql")));
    columnNames = db.prepare(`SELECT name FROM pragma_table_info('${input.resource.table}')`).all().map((r) => r.name).sort();
    seed = new Map(db.prepare(`SELECT * FROM "${input.resource.table}"`).all().map((r) => [r[key], r]));
  } finally {
    db.close();
  }
  const keyType = typeof seed.keys().next().value;
  const docs = new Map(seed);
  for (const stale of input.engine?.stale ?? []) {
    if (typeof stale[key] !== keyType) fail(where, `engine.stale row: ${key} must be a ${keyType} like the seed's keys (D140)`);
    if (JSON.stringify(Object.keys(stale).sort()) !== JSON.stringify(columnNames)) fail(where, `engine.stale row ${JSON.stringify(stale[key])} must name exactly the columns of ${input.resource.table}: ${columnNames.join(", ")} (D140)`);
    docs.set(stale[key], stale);
  }
  const fits = (who, row) => {
    const scope = input.scope;
    if (!scope || (scope.bypass && who.abilities?.includes(scope.bypass))) return true;
    return scope.where.every(({ column, actor: attribute }) => row[column] === (attribute === "id" ? who.id : who.attributes?.[attribute] ?? null));
  };
  const bypasses = (who) => Boolean(input.scope?.bypass && who.abilities?.includes(input.scope.bypass));
  const has = (row, term, names) => names.some((name) => words(row[name]).some((w) => w.startsWith(term.toLowerCase())));
  const listed = manifest.actors.map((name) => actors[name] ?? {});
  const evaluate = (who, term) => {
    const candidates = [...docs.values()].filter((doc) => has(doc, term, indexed) && fits(who, doc));
    const keys = candidates.map((doc) => doc[key]).filter((k) => seed.has(k) && fits(who, seed.get(k))).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const kinds = new Set();
    const staleKeys = new Set((input.engine?.stale ?? []).map((s) => s[key]));
    if (keys.some((k) => !staleKeys.has(k))) kinds.add("match");
    if (!bypasses(who)) {
      if ([...seed.values()].some((row) => !staleKeys.has(row[key]) && has(row, term, indexed) && !fits(who, row))) kinds.add("scope");
      if (candidates.some((doc) => seed.has(doc[key]) && !fits(who, seed.get(doc[key])))) kinds.add("stale-scope");
      if ([...docs.values()].some((doc) => staleKeys.has(doc[key]) && has(doc, term, indexed) && !fits(who, doc) && seed.has(doc[key]) && fits(who, seed.get(doc[key])))) kinds.add("stale-in");
      if (candidates.some((doc) => !seed.has(doc[key]))) kinds.add("deleted");
    }
    if (keys.some((k) => staleKeys.has(k) && !has(seed.get(k), term, indexed))) kinds.add("stale-value");
    const hiddenNames = (table.search.fields ?? []).filter((name) => !indexed.includes(name));
    const only = (names, holder) => listed.some((w) => holder(w) && [...seed.values()].some((row) => fits(w, row) && has(row, term, names))) && ![...docs.values()].some((doc) => has(doc, term, indexed));
    if (only(hiddenNames.filter((n) => columns.get(n)?.see), (w) => hiddenNames.some((n) => columns.get(n)?.see && w.abilities?.includes(columns.get(n).see)))) kinds.add("see-only");
    if (only(hiddenNames.filter((n) => columns.get(n)?.sensitive), (w) => hiddenNames.some((n) => columns.get(n)?.sensitive?.unmask && w.abilities?.includes(columns.get(n).sensitive.unmask)))) kinds.add("sensitive-only");
    return { keys, kinds };
  };
  const urls = [table.url, table.endpoint].filter(Boolean);
  const engineSteps = (request.steps ?? []).filter((step) => step.method === "GET" && urls.includes(step.url.split("?")[0]) && new URLSearchParams(step.url.split("?")[1] ?? "").has("search"));
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const indexWords = [...new Set([...docs.values()].flatMap((doc) => indexed.flatMap((name) => words(doc[name]))))];
  let leftScope = false;
  let staleCurrent = false;
  const termsBefore = new Set();
  for (const step of engineSteps) {
    const params = new URLSearchParams(step.url.split("?")[1]);
    const names = [...params.keys()];
    if (names.length !== 2 || !names.includes("search") || params.get("sort") !== key) fail(where, `step ${step.id}: an engine step sends exactly one search= and sort=${key} (rank order is the engine's, D124 item 2; D140)`);
    const term = (params.get("search") ?? "").trim().toLowerCase();
    if (!/^[\p{L}\p{N}]{3,}$/u.test(term)) {
      fail(where, `step ${step.id}: an engine term is one word of 3 or more letters or digits (D140)`);
      continue;
    }
    const near = indexWords.find((w) => !w.startsWith(term) && editDistance(term, w) <= 2);
    if (near) fail(where, `step ${step.id}: term ${term} is within 2 edits of the indexed word ${near}, so a typo-tolerant engine may find more rows (D140)`);
    const answer = answers.get(step.id);
    const body = answer?.bodyFile ? files.get(answer.bodyFile) : answer?.body;
    const { keys } = evaluate(stepActor(step, actor), term);
    // D153: a row the actor's earlier access found is not found once the actor has left its scope.
    if (!accessChanged(step)) termsBefore.add(term);
    else if (termsBefore.has(term) && evaluate(actor, term).keys.some((k) => !keys.includes(k))) leftScope = true;
    // D124 item 3: a stale document that matches the new scope's engine filter but whose row the current scope excludes.
    if (accessChanged(step) && evaluate(stepActor(step, actor), term).kinds.has("stale-scope")) staleCurrent = true;
    if (answer?.status !== 200 || !body?.rows) {
      fail(where, `step ${step.id}: an engine search answers 200 with rows for ${actorName} (D140)`);
      continue;
    }
    const got = body.rows.map((r) => r.key);
    if (JSON.stringify(got) !== JSON.stringify(keys) || body.meta?.total !== keys.length) {
      fail(where, `step ${step.id}: ${actorName} must get exactly the keys ${JSON.stringify(keys)} (engine candidates re-checked by SQL with the full scope, D124 items 2-4), got ${JSON.stringify(got)}`);
    }
    if (body.meta?.search?.term !== params.get("search").trim()) fail(where, `step ${step.id}: meta.search.term must be the trimmed term`);
  }
  if (manifest?.id === "access/search-engine-scope" && !leftScope) fail(where, `after an access change an engine search of ${actorName} no longer finds a row its earlier access found with the same term (re-checked by SQL with the current scope, D124 item 3, D153)`);
  if (manifest?.id === "access/search-engine-scope" && !staleCurrent) fail(where, `after an access change an engine search of ${actorName} meets a stale document inside the new scope whose row the current scope excludes, so only the SQL re-check with the current scope drops it (D124 item 3, D153)`);
  // Values only a stale index holds must never reach anyone (D124 item 3).
  const declared = new Set((manifest.leaks ?? []).filter((l) => !l.actors || l.actors.includes(actorName)).filter((l) => !l.steps).flatMap((l) => l.values ?? []));
  for (const stale of input.engine?.stale ?? []) {
    const current = seed.get(stale[key]);
    for (const name of indexed) {
      if (stale[name] !== null && stale[name] !== undefined && (!current || String(current[name]) !== String(stale[name])) && !declared.has(String(stale[name]))) {
        fail(where, `${name} ${JSON.stringify(stale[name])} of a stale or deleted document must be a leak for ${actorName} on every step (D140)`);
      }
    }
  }
  if (actorName === manifest.actors[0] && REQUIRED_ACCESS_CASES.includes(manifest.id?.replace(/^access\//, ""))) {
    const seen = new Set();
    for (const step of engineSteps) {
      const term = (new URLSearchParams(step.url.split("?")[1]).get("search") ?? "").trim().toLowerCase();
      for (const who of listed) for (const kind of evaluate(who, term).kinds) seen.add(kind);
    }
    for (const kind of ["match", "scope", "stale-scope", "stale-in", "stale-value", "deleted", "see-only", "sensitive-only"]) {
      if (!seen.has(kind)) fail(where, `a required engine case pins a ${kind} search (D140)`);
    }
  }
}

/**
 * include= cases (D120, D141): for every plain-JSON `GET` of the table with `include`, the oracle
 * reads the last `include` parameter, trims names, drops blanks and duplicates, tries the first
 * ten distinct names against the actor's `includes` (`unknown` otherwise) and reports every further
 * name `not_allowed`; `included` holds, for every applied name and every row, the related rows
 * inside the relation's own scope ordered by key (at most 100), or for a to-one relation the one
 * related row or `null` (D194), with hidden columns absent and masked cells masked.
 */
function lintIncludes(where, dir, input, request, actorName, actor, protocol, files, manifest, actors) {
  const table = input.table;
  if (!table?.includes) return;
  const relations = input.resource?.relations ?? {};
  // D194: a to-one include is a belongs_to relation keyed on the related resource's id.
  const broken = table.includes.filter((inc) => relations[inc.name]?.kind !== "has_many" && !(relations[inc.name]?.kind === "belongs_to" && (relations[inc.name].ownerKey ?? "id") === "id"));
  for (const inc of broken) fail(where, `include ${inc.name} must name a has_many relation, or a belongs_to relation on the related id, of resource.relations (D141, D194)`);
  if (broken.length > 0) return;
  const holds = (who, ability) => !ability || (who.abilities ?? []).includes(ability);
  const offered = (who) => table.includes.filter((inc) => holds(who, inc.see)).map((inc) => inc.name);
  const schema = files.get(`expected.${actorName}.schema.json`);
  if (schema && JSON.stringify(schema.includes ?? []) !== JSON.stringify(offered(actor))) {
    fail(where, `expected.${actorName}.schema.json: includes must be ${offered(actor).length ? JSON.stringify(offered(actor)) : "absent"} (the relations the actor may see, in declared order; D120 item 2)`);
  }
  const byKey = (a, b) => {
    const [x, y] = [a.id, b.id];
    if (typeof x !== typeof y) return typeof x === "number" ? -1 : 1;
    return typeof x === "number" ? x - y : x < y ? -1 : x > y ? 1 : 0;
  };
  const db = new DatabaseSync(":memory:");
  const related = new Map();
  try {
    db.exec(readText(join(dir, "seed.sql")));
    for (const inc of table.includes) {
      const relation = relations[inc.name];
      related.set(inc.name, (who) => scopedRows(db, { resource: { table: relation.table }, scope: relation.scope }, who));
    }
    const cache = new Map();
    for (const inc of table.includes) if (related.has(inc.name)) cache.set(inc.name, related.get(inc.name)(actor));
    const parentOf = (key) => db.prepare(`SELECT * FROM "${input.resource.table}" WHERE "${input.resource.key ?? "id"}" = ?`).get(key);
    // The related rows of a parent inside the relation's scope: by key for a to-many relation,
    // the one row (or none) for a to-one relation (D194).
    const relatedOf = (name, parentKey, rows = cache.get(name) ?? []) => {
      const relation = relations[name];
      if (relation.kind === "belongs_to") {
        const target = parentOf(parentKey)?.[relation.foreignKey];
        return target === null || target === undefined ? [] : rows.filter((r) => String(r.id) === String(target));
      }
      return rows.filter((r) => String(r[relation.foreignKey]) === String(parentKey)).sort(byKey);
    };
    const cellsOf = (inc, row) => {
      const cells = {};
      for (const column of inc.columns) {
        if (!holds(actor, column.see)) continue;
        const value = row[column.source ?? column.name] ?? null;
        const unmasked = !column.sensitive || holds(actor, column.sensitive.unmask);
        if (value === null) cells[column.name] = { v: null };
        else if (!unmasked) cells[column.name] = { masked: true, v: applyMask(column.sensitive.mask, value) };
        else if (column.format === "phone") {
          const parsed = parsePhoneNumberFromString(String(value));
          if (!parsed) {
            fail(where, `related ${column.name} ${value} is not a phone number`);
            continue;
          }
          cells[column.name] = { format: "phone", formatted: parsed.formatInternational(), v: { country: parsed.country ?? null, number: parsed.number } };
        } else cells[column.name] = { v: value };
      }
      return cells;
    };
    const urls = [table.url, table.endpoint].filter(Boolean);
    const answers = new Map(protocol.steps.map((s) => [s.id, s]));
    const kinds = new Set();
    for (const step of request.steps ?? []) {
      const [path, query = ""] = step.url.split("?");
      if (step.method !== "GET" || !urls.includes(path)) continue;
      const params = [...new URLSearchParams(query)];
      const values = params.filter(([k]) => k === "include").map(([, v]) => v);
      if (values.length === 0) {
        // D184: only the plain `include` parameter is read; `include[]` and `include[name]` are not.
        const plain = !step.headers || (Object.entries(step.headers).every(([h]) => h.toLowerCase() !== "x-inertia") && Object.entries(step.headers).some(([h, v]) => h.toLowerCase() === "x-xitekit" && v === "1"));
        if (!plain || !params.some(([k]) => k.startsWith("include["))) continue;
        const answer = answers.get(step.id);
        const body = answer?.bodyFile ? files.get(answer.bodyFile) : answer?.body;
        const includeEntry = (e) => e.param === "include" || String(e.param).startsWith("include[");
        // The same table answered for this actor by another plain-JSON step, its include part aside.
        const baseOf = (b) => ({ rows: b.rows, meta: { ...b.meta, ignored: (b.meta?.ignored ?? []).filter((e) => !includeEntry(e)) } });
        const other = request.steps.find((o) => o.id !== step.id && o.method === "GET" && o.url.split("?")[0] === path && !o.headers && !/[?&](page|perPage)=/.test(o.url) && answers.get(o.id)?.status === 200);
        const otherBody = other && (answers.get(other.id).bodyFile ? files.get(answers.get(other.id).bodyFile) : answers.get(other.id).body);
        if (answer?.status !== 200 || !body?.rows) fail(where, `step ${step.id}: a table load with only a bracketed include answers 200 with rows for ${actorName} (D184)`);
        else if (body.included !== undefined || (body.meta?.ignored ?? []).some(includeEntry)) fail(where, `step ${step.id}: include[] and include[name] are not read: no included and no include entry in meta.ignored for ${actorName} (D120 item 2, D184)`);
        else if (otherBody?.rows && canonical(baseOf(body)) !== canonical(baseOf(otherBody))) fail(where, `step ${step.id}: a table load with only a bracketed include answers ${actorName} the rows and meta of step ${other.id} (D120 item 2, D184)`);
        else kinds.add("bracket-not-read");
        continue;
      }
      const header = (name) => Object.entries(step.headers ?? {}).find(([h]) => h.toLowerCase() === name)?.[1];
      const plainJson = !step.headers || (header("x-inertia") === undefined && header("x-xitekit") === "1");
      const mine = plainJson ? offered(actor) : [];
      if (plainJson && mine.length === 0) kinds.add("not-read");
      if (values.length > 1) kinds.add("repeated");
      const names = [];
      const trimmedOf = new Map();
      for (const raw of values.at(-1).split(",")) {
        // D192: trimmed of Unicode White_Space (N3), not JavaScript's trim: U+0085 goes, U+FEFF stays.
        const name = raw.replace(UNICODE_TRIM, "");
        if (raw !== name || name === "") kinds.add("cleaned");
        if (name) trimmedOf.set(name, (trimmedOf.get(name) ?? "") + raw.slice(0, raw.indexOf(name)) + raw.slice(raw.indexOf(name) + name.length));
        if (name && names.includes(name)) kinds.add("cleaned");
        if (name && !names.includes(name)) names.push(name);
      }
      const asked = [...names];
      if (mine.length === 0) names.length = 0;
      // D190: a document request reads nothing either. Its HTML is not compared (D133), so the
      // case declares, as leaks of this step, a value of every related row a read would embed.
      const accept = header("accept") ?? "";
      if (!plainJson && header("x-inertia") === undefined && /text\/html/i.test(accept)) {
        const answer = answers.get(step.id);
        if (answer?.status !== 200 || answer?.document !== true) {
          fail(where, `step ${step.id}: a document include step answers 200 with document: true for ${actorName} (D190)`);
          continue;
        }
        if (params.some(([k]) => k !== "include")) {
          fail(where, `step ${step.id}: a document include step carries no query parameter but include, so its parents are those of a plain load (D190)`);
          continue;
        }
        const plainStep = request.steps.find((o) => o.id !== step.id && o.method === "GET" && o.url.split("?")[0] === path && !o.headers && !/[?&](page|perPage)=/.test(o.url) && answers.get(o.id)?.status === 200);
        const plainRows = plainStep && (answers.get(plainStep.id).bodyFile ? files.get(answers.get(plainStep.id).bodyFile) : answers.get(plainStep.id).body)?.rows;
        if (!plainRows) {
          fail(where, `step ${step.id}: a document include step needs a plain-JSON load of the table for ${actorName} (D190)`);
          continue;
        }
        // A covering value is at least four characters of letters, digits and spaces, so neither
        // HTML nor JSON escaping changes it and it cannot match by chance.
        const leakValues = (manifest.leaks ?? []).filter((l) => l.actors.includes(actorName) && (!l.steps || l.steps.includes(step.id))).flatMap((l) => l.values).filter((v) => v.length >= 4 && /^[A-Za-z0-9 ]+$/.test(v));
        let wanted = 0;
        const uncovered = [];
        for (const name of asked.slice(0, 10).filter((n) => offered(actor).includes(n))) {
          const inc = table.includes.find((i) => i.name === name);
          for (const parent of plainRows) {
            const rowsOf = relatedOf(name, parent.key).slice(0, 100);
            for (const r of rowsOf) {
              wanted++;
              const texts = Object.values(cellsOf(inc, r)).filter((c) => !c.masked && typeof c.v === "string").map((c) => c.v);
              if (!texts.some((t) => leakValues.some((v) => t.includes(v)))) uncovered.push(`${name}:${r.id}`);
            }
          }
        }
        if (uncovered.length > 0) fail(where, `step ${step.id}: every related row a read of include would embed in the document has a value among ${actorName}'s leaks of this step; uncovered ${uncovered.slice(0, 5).join(", ")}${uncovered.length > 5 ? ", …" : ""} (D190)`);
        else if (wanted > 0) kinds.add("document-not-read");
        continue;
      }
      const applied = [];
      const ignored = [];
      names.forEach((name, i) => {
        const valued = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && name.length <= 128 ? { value: name } : {};
        if (!valued.value) kinds.add("unnamed");
        if (i >= 10) {
          ignored.push({ param: "include", reason: "not_allowed", ...valued });
          if (mine.includes(name)) kinds.add("eleventh");
        } else if (mine.includes(name)) {
          applied.push(name);
          // D192: names applied only after a trim JavaScript or ASCII would get wrong.
          if (trimmedOf.get(name)?.includes("\u00a0")) kinds.add("trimmed-nbsp");
          if (trimmedOf.get(name)?.includes("\u0085")) kinds.add("trimmed-nel");
        } else {
          ignored.push({ param: "include", reason: "unknown", ...valued });
          if (name.startsWith("\uFEFF") && !valued.value) kinds.add("feff-kept");
          if (table.includes.some((inc) => inc.name === name) && names.some((other) => !table.includes.some((inc) => inc.name === other))) kinds.add("not-offered");
        }
      });
      const answer = answers.get(step.id);
      // The include pins hold only on a body compared in full.
      const loose = ["ignore", "has", "bodyValues"].filter((k) => answer?.[k] !== undefined);
      if (loose.length > 0) fail(where, `step ${step.id}: an include step is compared in full, without ${loose.join(", ")} (D141, D188, D189)`);
      const inertia = header("x-inertia") === "true";
      // D188: an Inertia visit (here a partial reload of the table data) reads and reports nothing.
      const raw = answer?.bodyFile ? files.get(answer.bodyFile) : answer?.body;
      const body = inertia ? raw?.props?.data : raw;
      if (inertia) {
        const partialData = header("x-inertia-partial-data");
        const partial = partialData !== undefined || header("x-inertia-partial-component") !== undefined || header("x-inertia-partial-except") !== undefined;
        if (partial && !(partialData === "data" && header("x-inertia-partial-component") !== undefined && (raw?.component === undefined || header("x-inertia-partial-component") === raw.component) && header("x-inertia-partial-except") === undefined)) {
          fail(where, `step ${step.id}: an Inertia partial include step reloads the table data (X-Inertia-Partial-Data: data with the page's component, no X-Inertia-Partial-Except) (D188)`);
          continue;
        }
        if (raw?.url !== step.url) fail(where, `step ${step.id}: the Inertia page url is the step's url ${step.url} (D188, D189)`);
        if (body && typeof body === "object" && canonical(Object.keys(body).sort()) !== canonical(["meta", "rows"])) fail(where, `step ${step.id}: an Inertia include step's props.data holds exactly rows and meta for ${actorName} (D120 item 2, D188, D189)`);
        if (partial && (answer?.status !== 200 || answer?.schema !== "page.schema.json" || !body?.rows || canonical(Object.keys(raw?.props ?? {}).sort()) !== canonical(["data", "errors"]))) {
          fail(where, `step ${step.id}: an Inertia include step answers 200 page.schema.json with exactly props.data (the table data) and props.errors for ${actorName} (D188)`);
          continue;
        }
        // D189: a full visit is the whole table page: the actor's table schema beside the data, and
        // no related rows anywhere in its props, which seed the browser's history state.
        const tableSchema = files.get(`expected.${actorName}.schema.json`);
        if (!partial && (answer?.status !== 200 || answer?.schema !== "page.schema.json" || !body?.rows || canonical(raw?.props?.errors) !== "{}" || !tableSchema || canonical(raw.props.schema) !== canonical(tableSchema) || canonical(Object.keys(raw.props).sort()) !== canonical(["data", "errors", "schema", "xk"]))) {
          fail(where, `step ${step.id}: a full Inertia visit with include answers 200 page.schema.json with exactly props.schema (the actor's table schema), props.data (the table data), empty props.errors and props.xk for ${actorName} (D189)`);
          continue;
        }
        const holdsIncluded = (v) => Array.isArray(v) ? v.some(holdsIncluded) : v && typeof v === "object" ? Object.entries(v).some(([k, x]) => k === "included" || holdsIncluded(x)) : false;
        if (holdsIncluded(raw)) fail(where, `step ${step.id}: an Inertia page carries no included anywhere for ${actorName} (D120 item 2, D188, D189)`);
        // The same table as a plain-JSON load of the path, its include part aside.
        const includeEntry = (e) => e.param === "include" || String(e.param).startsWith("include[");
        const baseOf = (b) => ({ rows: b.rows, meta: { ...b.meta, ignored: (b.meta?.ignored ?? []).filter((e) => !includeEntry(e)) } });
        const other = request.steps.find((o) => o.id !== step.id && o.method === "GET" && o.url.split("?")[0] === path && !o.headers && !/[?&](page|perPage)=/.test(o.url) && answers.get(o.id)?.status === 200);
        const otherBody = other && (answers.get(other.id).bodyFile ? files.get(answers.get(other.id).bodyFile) : answers.get(other.id).body);
        if (!otherBody?.rows || canonical(baseOf(body)) !== canonical(baseOf(otherBody))) fail(where, `step ${step.id}: an Inertia include step answers ${actorName} the rows and meta of a plain-JSON load of the table (D120 item 2, D188, D189)`);
        // A visit pins something only when the actor would get an included relation or an ignored name.
        if (partial) kinds.add("inertia-not-read");
        else if (asked.some((name) => offered(actor).includes(name))) {
          kinds.add("visit-not-read");
          const declared = (name) => table.includes.some((inc) => inc.name === name);
          if (asked.some((name) => !declared(name)) && asked.some((name) => declared(name) && !offered(actor).includes(name))) kinds.add("visit-not-reported");
        }
      }
      if (answer?.status !== 200 || !body?.rows) {
        fail(where, `step ${step.id}: an include step answers 200 with rows for ${actorName} (D141)`);
        continue;
      }
      // D193: parents of another page. The case table is unscoped, so the parents of a page are
      // the rows of a full plain load sliced by page and perPage, and only they get related rows.
      const paging = params.filter(([k]) => k === "page" || k === "perPage");
      if (plainJson && paging.length > 0) {
        const raw = (name) => paging.filter(([k]) => k === name).map(([, v]) => v);
        if (params.some(([k]) => !["include", "page", "perPage"].includes(k)) || raw("page").length > 1 || raw("perPage").length > 1 || paging.some(([, v]) => !/^[1-9][0-9]*$/.test(v))) {
          fail(where, `step ${step.id}: a paged include step carries only include and at most one page and one perPage, each a positive whole number (D42, D193)`);
          continue;
        }
        const number = Number(raw("page")[0] ?? 1);
        const per = Number(raw("perPage")[0] ?? table.perPage);
        if (!(table.perPageOptions ?? []).includes(per)) {
          fail(where, `step ${step.id}: a paged include step asks for a perPage the table offers in perPageOptions (D193)`);
          continue;
        }
        const onlyInclude = (o) => [...new URLSearchParams(o.url.split("?")[1] ?? "")].every(([k]) => k === "include");
        const full = request.steps.find((o) => o.id !== step.id && o.method === "GET" && o.url.split("?")[0] === path && !o.headers && onlyInclude(o) && answers.get(o.id)?.status === 200);
        const fullBody = full && (answers.get(full.id).bodyFile ? files.get(answers.get(full.id).bodyFile) : answers.get(full.id).body);
        if (!fullBody?.rows || fullBody.meta?.lastPage !== 1 || fullBody.rows.length !== fullBody.meta?.total) {
          fail(where, `step ${step.id}: a paged include step needs a plain-JSON load of the table with only include whose answer holds every parent for ${actorName} (D193)`);
          continue;
        }
        const want = fullBody.rows.slice((number - 1) * per, number * per).map((r) => r.key);
        const total = fullBody.meta.total;
        const pagingEntries = (body.meta?.ignored ?? []).filter((e) => e.param === "page" || e.param === "perPage");
        if (canonical(body.rows.map((r) => r.key)) !== canonical(want)) {
          fail(where, `step ${step.id}: ${actorName} gets the parents ${JSON.stringify(want)} of page ${number} with perPage ${per} (D193)`);
        } else if (body.meta?.page !== number || body.meta?.perPage !== per || body.meta?.total !== total || body.meta?.lastPage !== Math.max(1, Math.ceil(total / per)) || pagingEntries.length > 0) {
          fail(where, `step ${step.id}: ${actorName} gets meta page ${number}, perPage ${per}, total ${total}, lastPage ${Math.max(1, Math.ceil(total / per))} and no page or perPage entry in meta.ignored (D42, D193)`);
        } else if (number > 1 && want.length > 0 && applied.some((name) => {
          const under = (key) => relatedOf(name, key).length > 0;
          return want.some(under) && fullBody.rows.some((r) => !want.includes(r.key) && under(r.key));
        })) {
          kinds.add("parent-page");
        }
      }
      const gotIgnored = (body.meta?.ignored ?? []).filter((e) => e.param === "include");
      if (JSON.stringify(gotIgnored) !== JSON.stringify(ignored)) fail(where, `step ${step.id}: ${actorName} must get the include entries ${JSON.stringify(ignored)} in meta.ignored (D120 item 5)`);
      const expected = {};
      for (const name of applied) {
        const inc = table.includes.find((i) => i.name === name);
        const relation = relations[name];
        const all = scopedRows(db, { resource: { table: relation.table } }, actor);
        expected[name] = {};
        for (const row of body.rows) {
          const mineRows = relatedOf(name, row.key);
          const allRows = relatedOf(name, row.key, all);
          if (relation.kind === "belongs_to") {
            // D120 item 4: a to-one record outside the scope is null, exactly as when there is none.
            expected[name][String(row.key)] = mineRows.length ? { key: mineRows[0].id, cells: cellsOf(inc, mineRows[0]) } : null;
            const target = parentOf(row.key)?.[relation.foreignKey];
            // The scope pin counts only beside a real row for the same actor and step.
            const rowsFor = body.rows.filter((r) => relatedOf(name, r.key).length > 0);
            if (mineRows.length) {
              kinds.add("to-one");
              for (const column of inc.columns) {
                if (!holds(actor, column.see)) kinds.add("to-one-hidden");
                else if (column.sensitive && !holds(actor, column.sensitive.unmask) && mineRows[0][column.source ?? column.name] !== null) kinds.add("to-one-masked");
              }
            } else if (allRows.length && rowsFor.length > 0) kinds.add("to-one-scope");
            else if (target === null || target === undefined) kinds.add("to-one-none");
            continue;
          }
          if (allRows.length > mineRows.length) kinds.add("scope");
          // D186: the cap of 100 counts only rows in the relation's scope, so capping before scoping shows.
          if (mineRows.length > 100) kinds.add("cap");
          const mineKeys = new Set(mineRows.map((r) => r.id));
          if (mineRows.length > 100 && allRows.slice(0, 100).filter((r) => mineKeys.has(r.id)).length < 100) kinds.add("cap-scope");
          expected[name][String(row.key)] = mineRows.slice(0, 100).map((r) => ({ key: r.id, cells: cellsOf(inc, r) }));
          for (const column of inc.columns) {
            if (!holds(actor, column.see)) kinds.add("hidden");
            else if (column.sensitive && !holds(actor, column.sensitive.unmask) && mineRows.some((r) => r[column.source ?? column.name] !== null)) kinds.add("masked");
            if (column.sensitive && holds(actor, column.see) && !holds(actor, column.sensitive.unmask) && mineRows.some((r) => (r[column.source ?? column.name] ?? null) === null)) kinds.add("masked-null");
          }
        }
      }
      const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
      if (applied.length === 0 ? body.included !== undefined : canon(body.included) !== canon(expected)) {
        fail(where, `step ${step.id}: ${actorName} must get included ${applied.length === 0 ? "absent" : canon(expected)} (related rows in their own scope, by key, at most 100 counted inside that scope, hidden columns absent, masked cells masked; D120 items 3-4, D186)`);
      }
    }
    if (REQUIRED_ACCESS_CASES.includes(manifest.id?.replace(/^access\//, ""))) {
      const key = `${where.split("/expected.")[0]}`;
      const seen = includeKinds.get(key) ?? new Set();
      for (const kind of kinds) seen.add(kind);
      includeKinds.set(key, seen);
      if (actorName === manifest.actors.at(-1)) {
        for (const kind of ["scope", "hidden", "masked", "masked-null", "not-offered", "not-read", "bracket-not-read", "unnamed", "cleaned", "repeated", "eleventh", "cap", "cap-scope", "inertia-not-read", "visit-not-read", "visit-not-reported", "document-not-read", "trimmed-nbsp", "trimmed-nel", "feff-kept", "parent-page", "to-one", "to-one-scope", "to-one-none", "to-one-hidden", "to-one-masked"]) {
          if (!seen.has(kind)) fail(where, `a required include case pins ${kind} (D141, D184, D186, D188, D189, D190, D192, D193, D194)`);
        }
      }
    }
  } finally {
    db.close();
  }
}
const includeKinds = new Map();

/**
 * D142 (D121, D122): a form with `group` and `repeater` fields. A key outside the actor's scope is
 * 404 to load and to save. The load answer lists only the children the actor may see (a group child
 * without `update` readonly; a repeater readonly unless the actor sees and edits every child) with the
 * declared attributes and their stored values; a save keeps stored values for absent and readonly
 * children (and a readonly repeater), runs the rules on the result, answers 422 with dotted paths and
 * catalog messages, and otherwise writes only writable children (`<group>_<child>` columns, the
 * repeater as JSON text of its declared children).
 */
const nestedKinds = new Map();
const NESTED_KINDS = ["out-of-scope", "hidden-group-child", "hidden-repeater-child", "readonly-child", "readonly-repeater-hidden", "readonly-repeater-noedit", "ignored-hidden-child", "ignored-readonly-child", "ignored-repeater", "ignored-row-key", "stored-before-rules", "written", "repeater-written", "dotted-422", "row-422"];
function lintNestedForm(where, dir, input, request, actorName, actor, protocol, files, manifest) {
  const form = input.form;
  const nested = (form?.fields ?? []).filter((f) => (f.type === "group" || f.type === "repeater") && f.fields);
  const required = REQUIRED_ACCESS_CASES.includes(manifest.id?.replace(/^access\//, ""));
  if (nested.length === 0) {
    if (required && manifest.id === "access/form-nested-scope") fail(where, "access/form-nested-scope declares a group and a repeater with fields (D142)");
    return;
  }
  for (const n of nested) {
    for (const key of ["see", "update", "readonly", "disabled", "min", "visibleWhen", "dependsOn"]) if (n[key] !== undefined) fail(where, `${n.name}: the case oracle does not model ${key} on a group or repeater (D142)`);
    for (const c of n.fields) {
      if (c.fields) fail(where, `${n.name}.${c.name}: the case oracle reads one nesting level (D142)`);
      for (const key of ["readonly", "disabled", "sensitive", "visibleWhen", "dependsOn", "source", "options"]) if (c[key] !== undefined) fail(where, `${n.name}.${c.name}: the case oracle does not model ${key} on a nested child (D142)`);
    }
  }
  const holds = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const sees = (f) => holds(f.see);
  const writes = (f) => sees(f) && holds(f.update);
  const editable = (r) => r.fields.every(writes);
  const table = input.resource?.table;
  const keyColumn = input.resource?.key ?? "id";
  const kinds = new Set();
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readText(join(dir, "seed.sql")));
    const parseRows = (text) => {
      try {
        const rows = JSON.parse(text ?? "[]");
        return Array.isArray(rows) ? rows : null;
      } catch {
        return null;
      }
    };
    const answers = new Map(protocol.steps.map((s) => [s.id, s]));
    const bodyOf = (answer) => (answer?.bodyFile ? files.get(answer.bodyFile) : answer?.body);
    const states = new Map();
    const opened = [];
    const stateOf = (key) => {
      if (!states.has(key)) {
        const row = db.prepare(`SELECT * FROM "${table}" WHERE "${keyColumn}" = ?`).get(key);
        states.set(key, row ? { ...row } : null);
      }
      return states.get(key);
    };
    const inScope = (key) => scopedRows(db, input, actor, [{ column: keyColumn, in: [key] }]).length === 1;
    const pick = (f) => Object.fromEntries(["label", "max", "required", "type"].filter((k) => f[k] !== undefined && f[k] !== false).map((k) => [k, f[k]]));
    const groupValue = (g, row) => Object.fromEntries(g.fields.filter(sees).map((c) => [c.name, row[`${g.name}_${c.name}`] ?? null]));
    const repeaterValue = (r, row) => (parseRows(row[r.name]) ?? []).map((line) => Object.fromEntries(r.fields.filter(sees).map((c) => [c.name, line[c.name] ?? null])));
    for (const step of request.steps ?? []) {
      const path = pathOf(step.url);
      const answer = answers.get(step.id);
      const load = step.method === "GET" && path === form.endpoint;
      const save = step.method === "PUT" && path.startsWith(`${form.endpoint}/`) && !path.slice(form.endpoint.length + 1).includes("/");
      if (!load && !save) continue;
      const key = validKey(load ? new URLSearchParams(step.url.split("?")[1] ?? "").get("key") : decodeURIComponent(path.slice(form.endpoint.length + 1)));
      const row = key === undefined ? undefined : stateOf(key);
      if (!row || !inScope(key)) {
        if (answer?.status !== 404) fail(where, `step ${step.id}: a key outside ${actorName}'s scope answers 404 (D121 item 4, §6a)`);
        else if (row) kinds.add("out-of-scope");
        continue;
      }
      if (load) {
        const body = bodyOf(answer);
        if (answer?.status !== 200 || !body?.fields) {
          fail(where, `step ${step.id}: loading a record in scope answers 200 with the form for ${actorName} (D142)`);
          continue;
        }
        opened.push(key);
        for (const n of nested) {
          const got = body.fields.find((f) => f.name === n.name);
          const want = n.fields.filter(sees).map((c) => c.name);
          if (!got || canonical(pick(got)) !== canonical(pick(n)) || canonical((got.fields ?? []).map((c) => c.name)) !== canonical(want)) {
            fail(where, `step ${step.id}: ${n.name} keeps its declared ${JSON.stringify(pick(n))} and lists exactly the children ${actorName} may see, ${JSON.stringify(want)} (D121 item 4)`);
            continue;
          }
          for (const c of n.fields.filter(sees)) {
            const shown = got.fields.find((x) => x.name === c.name);
            if (canonical(pick(shown)) !== canonical(pick(c))) fail(where, `step ${step.id}: ${n.name}.${c.name} keeps its declared ${JSON.stringify(pick(c))} for ${actorName} (D142)`);
          }
          if (n.fields.some((c) => !sees(c))) kinds.add(n.type === "group" ? "hidden-group-child" : "hidden-repeater-child");
          if (n.type === "group") {
            for (const c of n.fields.filter(sees)) {
              const readonly = (got.fields.find((x) => x.name === c.name).readonly ?? false) === true;
              if (readonly !== !writes(c)) fail(where, `step ${step.id}: ${n.name}.${c.name} is ${writes(c) ? "editable" : "readonly"} for ${actorName} (D121 item 4)`);
              if (!writes(c)) kinds.add("readonly-child");
            }
          } else {
            if ((got.readonly ?? false) !== !editable(n)) fail(where, `step ${step.id}: repeater ${n.name} is ${editable(n) ? "editable" : "readonly"} for ${actorName}: readonly unless the actor sees and edits every child (D122 item 3)`);
            if (got.fields.some((c) => c.readonly !== undefined)) fail(where, `step ${step.id}: repeater ${n.name} children carry no readonly of their own (D122 item 3)`);
            if (n.fields.some((c) => !sees(c))) kinds.add("readonly-repeater-hidden");
            else if (!editable(n)) kinds.add("readonly-repeater-noedit");
          }
          const value = n.type === "group" ? groupValue(n, row) : repeaterValue(n, row);
          if (canonical(body.values?.[n.name]) !== canonical(value)) fail(where, `step ${step.id}: values.${n.name} for ${actorName} is ${JSON.stringify(value)} (stored values of the children the actor sees; D121 item 4)`);
        }
        continue;
      }
      const sent = step.body?.values ?? {};
      const errors = {};
      const stepKinds = new Set();
      let judged = true;
      const judge = (field, value, at) => {
        const message = validationMessage(field.type === "textarea" ? { ...field, type: "text" } : field, value);
        if (message === undefined) judged = false;
        else if (message !== null) errors[at] = [message];
        return message;
      };
      const next = { ...row };
      for (const f of form.fields) {
        if (nested.includes(f)) continue;
        if (writes(f) && f.name in sent) next[f.name] = sent[f.name];
        if (f.name in next) judge(f, next[f.name], f.name);
      }
      for (const n of nested.filter((x) => x.type === "group")) {
        const got = sent[n.name] && typeof sent[n.name] === "object" ? sent[n.name] : {};
        for (const c of n.fields) {
          const column = `${n.name}_${c.name}`;
          if (writes(c) && c.name in got) {
            if (got[c.name] !== row[column]) stepKinds.add("written");
            next[column] = got[c.name];
          } else if (c.name in got && got[c.name] !== row[column]) {
            stepKinds.add(sees(c) ? "ignored-readonly-child" : "ignored-hidden-child");
            if (c.required && blank(got[c.name]) && !blank(row[column])) stepKinds.add("stored-before-rules");
          }
          judge(c, next[column], `${n.name}.${c.name}`);
        }
      }
      for (const r of nested.filter((x) => x.type === "repeater")) {
        const lines = sent[r.name];
        if (Array.isArray(lines) && editable(r)) {
          if (lines.some((line) => !line || typeof line !== "object" || Array.isArray(line))) {
            fail(where, `step ${step.id}: the oracle models repeater rows as objects only (D142)`);
            judged = false;
            continue;
          }
          const names = r.fields.map((c) => c.name);
          if (lines.some((line) => Object.keys(line).some((k) => !names.includes(k)))) stepKinds.add("ignored-row-key");
          const kept = lines.map((line) => Object.fromEntries(names.map((name) => [name, line[name] ?? null])));
          if (canonical(kept) !== canonical(parseRows(row[r.name]))) stepKinds.add("repeater-written");
          next[r.name] = JSON.stringify(kept);
        } else if (Array.isArray(lines) && canonical(lines) !== canonical(parseRows(row[r.name]))) {
          stepKinds.add("ignored-repeater");
          if (lines.some((line) => r.fields.some((c) => c.required && blank(line?.[c.name])))) stepKinds.add("stored-before-rules");
        }
        (parseRows(next[r.name]) ?? []).forEach((line, i) => r.fields.forEach((c) => judge(c, line[c.name], `${r.name}.${i}.${c.name}`)));
      }
      if (!judged) {
        fail(where, `step ${step.id}: the oracle cannot judge a value of this save; use text values the D102 rules decide (D142)`);
        continue;
      }
      const failing = Object.keys(errors).length > 0;
      if (answer?.status !== (failing ? 422 : 200)) {
        fail(where, `step ${step.id}: the save answers ${failing ? `422 with ${JSON.stringify(errors)}` : "200"} for ${actorName}: absent and readonly children keep stored values before rules run (D121 item 5)`);
        continue;
      }
      if (failing) {
        if (canonical(answer.body?.errors) !== canonical(errors)) fail(where, `step ${step.id}: 422 errors for ${actorName} are exactly ${JSON.stringify(errors)} (dotted paths, catalog messages; D121 item 1, D122 item 1)`);
        if (Object.keys(errors).some((k) => k.includes("."))) kinds.add("dotted-422");
        if (Object.keys(errors).some((k) => /\.[0-9]+\./.test(k))) kinds.add("row-422");
        continue;
      }
      for (const kind of stepKinds) kinds.add(kind);
      states.set(key, next);
    }
    const listed = protocol.effects?.db?.[table] ?? [];
    const columns = [
      ...form.fields.filter((f) => !nested.includes(f)).map((f) => f.name),
      ...nested.flatMap((n) => (n.type === "group" ? n.fields.map((c) => `${n.name}_${c.name}`) : [n.name])),
    ];
    const repeaters = new Set(nested.filter((n) => n.type === "repeater").map((n) => n.name));
    for (const [key, state] of states) {
      if (!state) continue;
      const got = listed.find((r) => r[keyColumn] === key);
      const same = got && columns.every((c) => (repeaters.has(c) ? parseRows(got[c]) !== null && canonical(parseRows(got[c])) === canonical(parseRows(state[c])) : got[c] === state[c]));
      if (!same) {
        const want = Object.fromEntries([[keyColumn, key], ...columns.map((c) => [c, state[c]])]);
        fail(where, `effects.db.${table} for ${actorName} lists row ${key} with every form column after the last step, ${JSON.stringify(want)} (every row the case loads or saves; repeater columns compared as JSON; D142)`);
      }
    }
    if (required) {
      const declared = (manifest.leaks ?? []).filter((l) => l.actors.includes(actorName) && !l.steps).flatMap((l) => l.values);
      for (const n of nested) {
        for (const c of n.fields.filter((x) => !sees(x))) {
          const values = [c.label];
          for (const key of opened) {
            const row = db.prepare(`SELECT * FROM "${table}" WHERE "${keyColumn}" = ?`).get(key);
            if (n.type === "group") values.push(row[`${n.name}_${c.name}`]);
            else for (const line of parseRows(row[n.name]) ?? []) values.push(line[c.name]);
          }
          for (const value of values.filter((v) => v !== null && v !== undefined && v !== "")) {
            if (!declared.includes(String(value))) fail(where, `a required nested-form case declares ${JSON.stringify(String(value))} (${n.name}.${c.name}) as a leak for ${actorName} (D142)`);
          }
        }
      }
      const caseKey = where.split("/expected.")[0];
      const seen = nestedKinds.get(caseKey) ?? new Set();
      for (const kind of kinds) seen.add(kind);
      nestedKinds.set(caseKey, seen);
      if (actorName === manifest.actors.at(-1)) {
        for (const kind of NESTED_KINDS) if (!seen.has(kind)) fail(where, `a required nested-form case pins ${kind} (D142)`);
      }
    }
  } finally {
    db.close();
  }
}

function lintOptions(where, dir, input, request, actorName, actor, protocol, manifest) {
  const form = input.form;
  if (!form && manifest?.id === "access/search-engine-scope") fail(where, "the search engine case declares a form with an engine-backed options picker (D152)");
  if (!form) return;
  const fields = form.fields ?? [];
  const secretNames = new Set(fields.filter((f) => f.sensitive || f.inputType === "password").map((f) => f.name));
  for (const f of fields) {
    if (!f.source) continue;
    if (f.type !== "async_select") fail(where, `field ${f.name}: source is only for async_select fields (D101)`);
    if (secretNames.has(f.source.label)) fail(where, `field ${f.name}: source.label ${f.source.label} is a sensitive or password column (D101)`);
    if (f.source.label !== input.resource?.label && !f.see) {
      fail(where, `field ${f.name}: source.label ${f.source.label} is not resource.label, so the field declares the see ability that guards that column (D101)`);
    }
    // D150: dependsOn and source.filter name the same fields; each is a plain field stored in its own column.
    if (f.source.engine && (f.source.filter || f.source.excludeSelf || !input.engine)) fail(where, `field ${f.name}: an engine-backed picker (D152) has no filter or excludeSelf, in a case that declares engine`);
    const filterNames = Object.keys(f.source.filter ?? {});
    if (canonical([...(f.dependsOn ?? [])].sort()) !== canonical([...filterNames].sort())) fail(where, `field ${f.name}: dependsOn and source.filter name the same fields (D150)`);
    for (const dep of filterNames) {
      const d = fields.find((x) => x.name === dep);
      if (!d || d.source || d.sensitive || d.inputType === "password" || !["text", "select"].includes(d.type) || d.required || d.visibleWhen || d.dependsOn) fail(where, `field ${f.name}: dependency ${dep} is a text or select field of the form, not sensitive and without rules of its own (D150)`);
    }
  }
  const prefix = `${form.endpoint}/options/`;
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const declared = new Set((manifest?.leaks ?? []).filter((l) => !l.actors || l.actors.includes(actorName)).flatMap((l) => l.values ?? []));
  let checked = 0;
  for (const step of request.steps) {
    if (step.method !== "GET" || !pathOf(step.url).startsWith(prefix)) continue;
    const answer = answers.get(step.id);
    if (!answer) continue;
    // 400 without X-Xitekit is lintXitekitHeader's.
    if (answer.status === 400 && step.headers && !Object.entries(step.headers).some(([n, v]) => n.toLowerCase() === "x-xitekit" && v === "1")) continue;
    if (answer.ignore !== undefined) fail(where, `step ${step.id}: an options step compares the whole answer, no ignore (D101)`);
    let name;
    try {
      name = decodeURIComponent(pathOf(step.url).slice(prefix.length));
    } catch {
      fail(where, `step ${step.id}: the options URL has a malformed escape`);
      continue;
    }
    // D149, D150: the oracle reads search (D41 cleaning, matched on the label), key (D94) and single dependency values (D58); no paging.
    const query = step.url.includes("?") ? step.url.slice(step.url.indexOf("?") + 1) : "";
    const pairs = query === "" ? [] : query.split("&").map((pair) => {
      const at = pair.indexOf("=");
      const decode = (v) => { try { return decodeURIComponent(v); } catch { return null; } };
      return at < 0 ? [decode(pair), ""] : [decode(pair.slice(0, at)), decode(pair.slice(at + 1))];
    });
    if (pairs.some(([n, v]) => n === null || v === null)) fail(where, `step ${step.id}: the options query has a malformed escape`);
    if (pairs.some(([n]) => /^values\[\]/.test(n ?? ""))) fail(where, `step ${step.id}: values[] names no dependency (D150)`);
    if (pairs.some(([n]) => /^values\[[^\]]*\]\[/.test(n ?? ""))) fail(where, `step ${step.id}: list dependency values (values[name][]) are not modelled (D150)`);
    const sentValues = new Map(pairs.filter(([n]) => /^values\[[^\]]+\]$/.test(n ?? "")).map(([n, v]) => [n.slice(7, -1), v]));
    if (sentValues.size !== pairs.filter(([n]) => /^values\[/.test(n ?? "")).length) fail(where, `step ${step.id}: an options step sends each dependency value once (D150)`);
    const other = pairs.filter(([n]) => n !== "search" && n !== "key" && !/^key\[/.test(n) && !/^values\[[^\]]+\]$/.test(n));
    if (other.length > 0) fail(where, `step ${step.id}: an options step in an access case sends only search, key and values[<field>] (D101, D149, D150), not ${other.map(([n]) => n).join(", ")}`);
    const keyPairs = pairs.filter(([n]) => n === "key" || /^key\[/.test(n));
    const searchRaw = pairs.find(([n]) => n === "search")?.[1];
    if (pairs.filter(([n]) => n === "search").length > 1) fail(where, `step ${step.id}: a repeated search is not modelled (D149)`);
    // D41: control characters (C0, DEL, C1) become spaces, then trim, then cut at 255 code points.
    const term = searchRaw === undefined ? "" : [...searchRaw.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim()].slice(0, 255).join("");
    // Bare: no body and no header that could tell one refusal from another.
    const bare = answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined && answer.headers === undefined;
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(readText(join(dir, "seed.sql")));
      const key = input.resource.key;
      let record;
      if (keyPairs.length > 0) {
        // D94 item 2: the record through the scope first; a malformed, repeated or bracketed key is the same 404.
        const loaded = keyPairs.length === 1 && keyPairs[0][0] === "key" ? recordOf(db, input, actor, keyPairs[0][1]) : { malformed: true };
        const tag = loaded.malformed ? "404-key-malformed" : !loaded.row ? "404-key-unknown" : !loaded.inScope ? "404-key-scope" : undefined;
        if (tag) {
          if (answer.status !== 404 || !bare) fail(where, `step ${step.id}: options with key ${JSON.stringify(keyPairs.map(([, v]) => v).join("&"))} must answer a bare 404 for ${actorName} before the ability and the field (D94 item 2, D149), not ${answer.status}`);
          optionsSeen(dir, actorName).add(tag);
          const padded = keyPairs.length === 1 && /^0+[1-9][0-9]*$/.exec(keyPairs[0][1]);
          if (padded && recordOf(db, input, actor, String(Number(keyPairs[0][1]))).inScope) optionsSeen(dir, actorName).add("404-key-padded");
          if (form.save && !actor.abilities?.includes(form.save)) optionsSeen(dir, actorName).add("404-key-before-403");
          continue;
        }
        record = loaded.row;
      }
      // D94 order: the form ability comes before the field lookup.
      if (form.save && !actor.abilities?.includes(form.save)) {
        if (answer.status !== 403 || !bare) fail(where, `step ${step.id}: options of ${name} must answer a bare 403 for ${actorName} (no ${form.save}, D94), not ${answer.status}`);
        optionsSeen(dir, actorName).add(record ? "403-key" : "403");
        continue;
      }
      const field = fields.find((f) => f.name === name && f.type === "async_select" && f.source);
      const visible = field && (!field.see || actor.abilities?.includes(field.see));
      const inScope = scopedRows(db, input, actor).sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0));
      const inKeys = new Set(inScope.map((r) => r[key]));
      const all = db.prepare(`SELECT * FROM "${input.resource.table}"`).all();
      const columnNames = new Set(db.prepare(`SELECT name FROM pragma_table_info('${input.resource.table}')`).all().map((r) => r.name));
      for (const [dep, column] of Object.entries(field?.source?.filter ?? {})) {
        if (dep !== column || !columnNames.has(column)) fail(where, `field ${field.name}: dependency ${dep} filters its own column, which exists (D150)`);
      }
      if (!visible) {
        if (record) optionsSeen(dir, actorName).add("404-field-key");
        if (answer.status !== 404 || !bare) fail(where, `step ${step.id}: options of ${name} must answer a bare 404 for ${actorName} (no such field for the actor, D101), not ${answer.status}`);
        if (field) {
          for (const row of all) {
            const label = row[field.source.label];
            if (label !== null && !declared.has(String(label))) fail(where, `step ${step.id}: ${String(label)} (column ${field.source.label}, hidden from ${actorName}) is not a declared leak (D101)`);
          }
        }
        continue;
      }
      if (answer.status !== 200 || answer.schema !== "options.schema.json" || answer.bodyFile !== undefined) {
        fail(where, `step ${step.id}: options of ${name} must answer 200 with options.schema.json and an inline body for ${actorName}`);
        continue;
      }
      if (inScope.length > 20) fail(where, `step ${step.id}: an options case keeps 20 rows or fewer in scope`);
      for (const row of inScope) {
        if (row[field.source.label] === null) fail(where, `step ${step.id}: row ${row[key]} has a NULL ${field.source.label}; an options case seeds a label for every row`);
      }
      for (const row of all) {
        const label = row[field.source.label];
        if (!inKeys.has(row[key]) && label !== null && !declared.has(String(label))) {
          fail(where, `step ${step.id}: ${String(label)} (row ${row[key]}, outside the scope of ${actorName}) is not a declared leak (D101)`);
        }
      }
      const lower = (v) => String(v).replace(/[A-Z]/g, (c) => c.toLowerCase());
      const contains = (row) => lower(row[field.source.label]).includes(lower(term));
      const prefixed = (row) => lower(row[field.source.label]).split(/[^a-z0-9]+/).some((w) => w.startsWith(lower(term)));
      if (term !== "") {
        // A backend's SearchSpec may match substrings or word prefixes; a case term gives the same rows under both.
        if (all.some((row) => row[field.source.label] !== null && contains(row) !== prefixed(row))) fail(where, `step ${step.id}: search ${JSON.stringify(term)} matches some label inside a word, so a word-prefix search would differ (D149)`);
        if (/[^a-z0-9 ]/i.test(term) || term.includes(" ")) fail(where, `step ${step.id}: a case search term is one ASCII word (D149)`);
      }
      const selfOut = record && field.source.excludeSelf;
      // D58, D94 item 4, D150: each dependency narrows to rows whose column equals its value; an empty,
      // invalid or unseen dependency gives no options; a readonly one reads the stored value with a key.
      const filter = Object.entries(field.source.filter ?? {});
      const filterValues = new Map();
      const tag = (k) => { optionsSeen(dir, actorName).add(k); optionsSeen(dir, "").add(k); };
      let blocked = false;
      let anyForced = false;
      for (const [dep, column] of filter) {
        const d = fields.find((x) => x.name === dep);
        const sees = !d.see || actor.abilities?.includes(d.see);
        const writes = !d.update || actor.abilities?.includes(d.update);
        let v = sentValues.get(dep);
        let forced = true;
        const matchesScope = (value) => inScope.some((row) => row[column] !== null && String(row[column]) === value);
        if (!sees) {
          // Positive control: the sent value would narrow to a row the actor reaches, so using it shows.
          if (v !== undefined && matchesScope(v)) tag(record ? "dep-hidden-key" : "dep-hidden");
          if (record && v === undefined && record[column] !== null) tag("dep-hidden-key-stored");
          v = undefined;
        } else if (!writes && record) {
          if (v !== undefined && v !== "" && String(record[column]) !== v && matchesScope(v)) tag("dep-readonly-stored");
          if (v === undefined || v === "") tag("dep-readonly-missing");
          v = record[column] === null ? undefined : String(record[column]);
        } else {
          forced = false;
        }
        anyForced ||= forced;
        if (v === undefined || v === "") {
          if (!forced) optionsSeen(dir, actorName).add(sentValues.has(dep) ? "dep-blank" : "dep-missing");
          blocked = true;
        } else if (d.type === "select" && !(d.options ?? []).some((o) => String(o.value) === v)) {
          if (!forced) optionsSeen(dir, actorName).add("dep-invalid");
          blocked = true;
        }
        filterValues.set(column, v);
      }
      const depOk = (row) => !blocked && filter.every(([, column]) => row[column] !== null && String(row[column]) === filterValues.get(column));
      if (filter.length > 0) {
        // An ignored name counts only when applying it as one more filter would change the list.
        const extra = [...sentValues.entries()].filter(([n]) => !filter.some(([dep]) => dep === n) && columnNames.has(n));
        if (extra.some(([n, v]) => inScope.some((row) => depOk(row) && String(row[n]) !== v))) optionsSeen(dir, actorName).add("dep-ignored");
      } else if (sentValues.size > 0) {
        tag("values-no-filter");
      }
      const narrowed = inScope.filter((row) => (term === "" || contains(row)) && depOk(row));
      if (filter.length > 0 && !blocked && !anyForced && narrowed.length > 0 && narrowed.length < inScope.length) {
        optionsSeen(dir, actorName).add("dep-hit");
        tag(`dep-hit:${field.name}`);
        if (all.some((row) => !inKeys.has(row[key]) && depOk(row))) optionsSeen(dir, actorName).add("dep-scope");
      }
      if (filter.length > 0 && !blocked && !anyForced && narrowed.length === 0 && all.some((row) => !inKeys.has(row[key]) && depOk(row))) tag("dep-scope-only");
      let found = inScope.filter((row) => (term === "" || contains(row)) && (filter.length === 0 || depOk(row)));
      if (field.source.engine && term !== "") {
        // D124 item 6, D152: the engine finds candidates by word prefix in its (possibly stale) documents,
        // pre-filtered by the document's scope values; only keys whose current row is in scope are listed.
        const docs = new Map(all.map((row) => [row[key], row]));
        for (const stale of input.engine?.stale ?? []) docs.set(stale[key], stale);
        const fitsDoc = (doc) => !input.scope || (input.scope.bypass && actor.abilities?.includes(input.scope.bypass)) || input.scope.where.every(({ column, actor: attribute }) => doc[column] === (attribute === "id" ? actor.id : actor.attributes?.[attribute] ?? null));
        const hit = (doc) => words(doc[field.source.label]).some((w) => w.startsWith(term.toLowerCase()));
        if (!/^[A-Za-z0-9]{3,}$/.test(term)) fail(where, `step ${step.id}: an engine options term is one word of 3 or more ASCII letters or digits (D140, D152)`);
        const near = [...docs.values()].flatMap((doc) => words(doc[field.source.label])).find((w) => !w.startsWith(term.toLowerCase()) && editDistance(term.toLowerCase(), w) <= 2);
        if (near) fail(where, `step ${step.id}: term ${term} is within 2 edits of the indexed word ${near}, so a typo-tolerant engine may find more rows (D152)`);
        const staleKeys = new Set((input.engine?.stale ?? []).map((d) => d[key]));
        const candidates = [...docs.values()].filter((doc) => hit(doc) && fitsDoc(doc));
        found = inScope.filter((row) => candidates.some((doc) => doc[key] === row[key]));
        const bypassing = input.scope?.bypass && actor.abilities?.includes(input.scope.bypass);
        const engineSeen = optionsSeen(dir, actorName);
        if (found.some((row) => !staleKeys.has(row[key]))) engineSeen.add("engine-match");
        if (found.some((row) => staleKeys.has(row[key]) && !hit(row))) engineSeen.add("engine-stale-value");
        if (candidates.some((doc) => !all.some((row) => row[key] === doc[key]))) engineSeen.add("engine-deleted");
        // A term found only in other indexed columns of reachable rows: the picker searches its label only.
        const otherColumns = (input.table?.search?.fields ?? []).filter((c) => c !== field.source.label);
        if (found.length === 0 && inScope.some((row) => otherColumns.some((c) => words(row[c]).some((w) => w.startsWith(term.toLowerCase()))))) engineSeen.add("engine-hidden");
        if (!bypassing) {
          if (candidates.some((doc) => staleKeys.has(doc[key]) && docs.has(doc[key]) && all.some((row) => row[key] === doc[key] && !inKeys.has(row[key])))) engineSeen.add("engine-stale-scope");
          if ([...docs.values()].some((doc) => staleKeys.has(doc[key]) && hit(doc) && !fitsDoc(doc) && inKeys.has(doc[key]))) engineSeen.add("engine-stale-in");
          if (all.some((row) => !inKeys.has(row[key]) && !staleKeys.has(row[key]) && hit(row))) engineSeen.add("engine-scope");
        }
      }
      const listed = found.filter((row) => !(selfOut && row[key] === record[key]));
      if (field.source.engine && term === "" && !record) optionsSeen(dir, actorName).add(searchRaw === undefined ? "engine-none" : "engine-blank");
      const seen = optionsSeen(dir, actorName);
      const outside = term !== "" && all.some((row) => !inKeys.has(row[key]) && contains(row));
      if (searchRaw !== undefined && !record) {
        seen.add(term === "" ? "search-blank" : found.length === 0 ? (outside ? "search-scope-only" : "search-miss") : "search-hit");
        if (outside) seen.add("search-scope");
        // A term found only in another column of rows the actor reaches: the search must not read it.
        if (term !== "" && found.length === 0 && !outside && inScope.some((row) => Object.entries(row).some(([c, v]) => c !== field.source.label && v !== null && lower(v).includes(lower(term))))) seen.add("search-hidden");
        // Only a control character that a plain trim keeps shows the D41 cleaning.
        if (term !== "" && /[\x00-\x08\x0e-\x1f\x7f-\x9f]/.test(searchRaw)) seen.add("search-cleaned");
      }
      if (record && term !== "") seen.add(outside ? "key-search-scope" : "key-search");
      if (record && term === "" && !field.see && filter.length === 0) seen.add(selfOut ? "key-self" : "key-ok");
      const expected = { hasMore: false, items: listed.map((row) => ({ label: String(row[field.source.label]), value: row[key] })) };
      // The whole body is compared: no extra item keys (description, icon), no cursor but null.
      const body = answer.body ?? {};
      const { cursor, ...rest } = body;
      const got = cursor === null ? rest : body;
      if (canonical(got) !== canonical(expected)) {
        fail(where, `step ${step.id}: options of ${name} for ${actorName} must be exactly the rows inside the scope${term ? ` whose label contains ${JSON.stringify(term)}` : ""}${selfOut ? " without the record itself" : ""}, ordered by key: ${JSON.stringify(expected.items.map((i) => i.value))} (D101, D149)`);
      }
      checked += 1;
    } finally {
      db.close();
    }
  }
  if (fields.some((f) => f.source?.engine) || manifest?.id === "access/search-engine-scope") {
    // D152: engine-backed options pin the engine outcomes of D140 for every actor with save.
    const seen = optionsSeen(dir, actorName);
    const saves = !form.save || actor.abilities?.includes(form.save);
    const bypass = input.scope?.bypass && actor.abilities?.includes(input.scope.bypass);
    if (!fields.some((f) => f.source?.engine)) fail(where, "the search engine case declares an engine-backed options picker (D152)");
    const need = saves ? ["engine-match", "engine-stale-value", "engine-deleted", "engine-hidden", "engine-none", "engine-blank", "key-search", ...(bypass ? [] : ["engine-scope", "engine-stale-scope", "engine-stale-in", "404-key-scope"])] : ["403"];
    const missing = need.filter((k) => !seen.has(k));
    if (missing.length > 0) fail(where, `the engine options steps pin every outcome for ${actorName}; missing ${JSON.stringify(missing)} (D152)`);
  }
  if (manifest?.id === "access/options-scope") {
    const seen = optionsSeen(dir, actorName);
    const saves = !form.save || actor.abilities?.includes(form.save);
    const bypass = input.scope?.bypass && actor.abilities?.includes(input.scope.bypass);
    const need = saves
      ? ["search-hit", "search-miss", "search-blank", "search-cleaned", "search-hidden", "key-ok", "key-self", "key-search", "404-key-unknown", "404-key-malformed", "404-field-key", ...(bypass ? [] : ["404-key-scope", "404-key-padded", "search-scope", "key-search-scope"])]
      : ["403", "403-key", "404-key-before-403", ...(bypass ? [] : ["404-key-unknown", "404-key-scope", "404-key-malformed"])];
    if (saves && fields.some((f) => f.source?.filter)) need.push("dep-hit", "dep-missing", "dep-blank", "dep-invalid", "dep-ignored");
    if (saves && !bypass && fields.some((f) => f.source?.filter)) need.push("dep-scope");
    const caseWide = [["dep-hidden", "a dependency the actor may not see sent with a value that matches a row it reaches"], ["dep-hidden-key", "such a value sent with a key"], ["dep-hidden-key-stored", "a key whose record holds an unseen dependency, none sent"], ["dep-readonly-stored", "a readonly dependency with a key and another sent value that matches a row"], ["dep-readonly-missing", "a readonly dependency with a key and no or a blank sent value"], ["dep-scope-only", "a dependency value that matches only rows outside the scope"], ["values-no-filter", "dependency values sent to a field without dependencies"], ...fields.filter((f) => f.source?.filter).map((f) => [`dep-hit:${f.name}`, `a narrowed hit of ${f.name}`])];
    for (const [k, why] of caseWide) {
      if (actorName === manifest.actors.at(-1) && fields.some((f) => f.source?.filter) && !optionsSeen(dir, "").has(k)) fail(where, `the options case has no step with ${why} for any actor (D150)`);
    }
    if (!saves && !bypass) optionsSeen(dir, "").add("refused-scoped");
    if (actorName === manifest.actors.at(-1) && !optionsSeen(dir, "").has("refused-scoped")) fail(where, "the options case has an actor without the form's save ability and without the scope bypass (D149)");
    const missing = need.filter((k) => !seen.has(k));
    if (missing.length > 0) fail(where, `the options case pins every options outcome for ${actorName}; missing ${JSON.stringify(missing)} (D149)`);
    if (saves && checked === 0) fail(where, `${actorName} has no oracle-checked options step (D101)`);
    const names = request.steps.filter((s) => s.method === "GET" && pathOf(s.url).startsWith(prefix)).map((s) => pathOf(s.url).slice(prefix.length));
    for (const f of fields.filter((f) => f.source)) {
      if (!names.includes(f.name)) fail(where, `the options case requests every source field: ${f.name} is missing (D101)`);
    }
    if (!names.some((n) => !fields.some((f) => f.name === n && f.source))) fail(where, "the options case requests a name that is no source field (D101)");
  }
}

const optionsSeenBy = new Map();
function optionsSeen(dir, actorName) {
  const k = `${dir}\u0000${actorName}`;
  if (!optionsSeenBy.has(k)) optionsSeenBy.set(k, new Set());
  return optionsSeenBy.get(k);
}

/**
 * D126: placeholders `{{name}}` in a step's URL, header values, body strings and multipart fields
 * are declared in `vars`; every captured name is declared too and used by a later step; a capture
 * reads a pointer the step pins as server-generated (`ignore`) when it pins a body.
 */
const PLACEHOLDER = /\{\{([a-z][a-zA-Z0-9]*)\}\}/g;
const textsOf = (step) => [step.url, ...Object.values(step.headers ?? {}), ...strings(step.body ?? null), ...Object.values(step.multipart?.fields ?? {})].filter((t) => typeof t === "string");
function lintVars(where, request, actorName, protocol, files, manifest) {
  const vars = request.vars ?? {};
  const index = new Map(request.steps.map((s, i) => [s.id, i]));
  const used = new Map();
  request.steps.forEach((step, i) => {
    for (const text of textsOf(step)) {
      if (text.replace(PLACEHOLDER, "").includes("{{")) fail(where, `step ${step.id}: ${JSON.stringify(text)} holds a malformed placeholder (D126)`);
      for (const [, name] of text.matchAll(PLACEHOLDER)) {
        if (!Object.hasOwn(vars, name)) fail(where, `step ${step.id}: placeholder {{${name}}} is not declared in vars (D126)`);
        used.set(name, Math.max(used.get(name) ?? i, i));
      }
    }
    if (step.factor?.uri !== undefined) {
      if (!Object.hasOwn(vars, step.factor.uri)) fail(where, `step ${step.id}: factor.uri ${step.factor.uri} is not declared in vars (D155)`);
      used.set(step.factor.uri, Math.max(used.get(step.factor.uri) ?? i, i));
    }
    const whole = /^\{\{([a-z][a-zA-Z0-9]*)\}\}$/.exec(step.url);
    if (whole && Object.hasOwn(vars, whole[1]) && (!vars[whole[1]].startsWith("/") || vars[whole[1]].startsWith("//") || pathOf(vars[whole[1]]).startsWith("/_xk/"))) fail(where, `step ${step.id}: a whole-URL placeholder stands for a local link outside /_xk/ (D126)`);
  });
  for (const [name, value] of Object.entries(vars)) {
    for (const leak of manifest.leaks ?? []) for (const v of leak.values) if (value.includes(v)) fail(where, `vars.${name} carries the leak value ${JSON.stringify(v)} (D126)`);
  }
  const captured = new Set();
  for (const answer of protocol.steps) {
    for (const [name, from] of Object.entries(answer.capture ?? {})) {
      captured.add(name);
      if (!Object.hasOwn(vars, name)) fail(where, `step ${answer.id}: captured ${name} for ${actorName} is not declared in vars (D126)`);
      // D160: a created secret is captured to be scanned for in later answers, not sent again.
      const shownOnce = from === "/secret/value" && secretVarNames.has(name);
      if (!shownOnce && !(used.get(name) > index.get(answer.id))) fail(where, `step ${answer.id}: captured ${name} for ${actorName} is used by no later step (D126)`);
      if (shownOnce && used.has(name)) fail(where, `step ${answer.id}: a created secret ${name} is sent by no step; the runner only scans for it (D160)`);
      if (!from.startsWith("/")) continue;
      const pinned = answer.body !== undefined ? answer.body : answer.bodyFile ? files.get(answer.bodyFile) : undefined;
      if (pinned === undefined) {
        if (answer.schema === undefined) fail(where, `step ${answer.id}: a body pointer capture needs a body, bodyFile or schema (D126)`);
        continue;
      }
      const value = from.split("/").slice(1).map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~")).reduce((v, k) => (v && typeof v === "object" ? v[k] : undefined), pinned);
      if (typeof value !== "string" && !Number.isSafeInteger(value)) fail(where, `step ${answer.id}: captured pointer ${from} is no string or safe integer in the pinned body (D126)`);
      if (!(answer.ignore ?? []).includes(from)) fail(where, `step ${answer.id}: captured pointer ${from} is server-generated, so it is in ignore (D126)`);
    }
  }
  // D158: a link captured from a recorded mail is available from the step after the one that sent it.
  for (const mail of protocol.effects?.mail ?? []) {
    if (mail.capture === undefined) continue;
    if (captured.has(mail.capture)) fail(where, `effects.mail: ${mail.capture} is captured twice; each mail link gets a name of its own (D158)`);
    captured.add(mail.capture);
    if (!Object.hasOwn(vars, mail.capture)) fail(where, `effects.mail: captured ${mail.capture} is not declared in vars (D158)`);
    if (!index.has(mail.step)) fail(where, `effects.mail: step ${mail.step} is not a request step (D158)`);
    else if (!(used.get(mail.capture) > index.get(mail.step))) fail(where, `effects.mail: captured ${mail.capture} is used by no step after ${mail.step} (D158)`);
  }
  for (const name of Object.keys(vars)) {
    if (!used.has(name) && !captured.has(name) && !secretVarNames.has(name)) fail(where, `vars.${name} is neither used nor captured (D126)`);
  }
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
    if (!pathOf(step.url).startsWith("/_xk/") || step.headers === undefined || step.method === "OPTIONS") continue;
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
 * D52 (3), D93 (XIT-251 d): a table declared without `reorder` (no `sortableRows`) has no reorder
 * endpoint: a JSON `POST {endpoint}/reorder` answers 404 to every actor, before any ability check.
 * A 400 for a malformed body (D52 (2)) is left to lintReorderBadBody. The required case
 * `access/scoping` must send such a request.
 */
function lintReorderAbsent(where, input, request, actorName, protocol) {
  const table = input.table;
  if (!table?.endpoint || table.reorder) return;
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  // D92: a table widget's own endpoint serves the same table, so it has no reorder endpoint either.
  const endpoints = [table.endpoint, ...(input.dashboard?.widgets ?? []).filter((w) => w.type === "table").map((w) => w.endpoint)];
  let sent = false;
  let widgetSent = false;
  for (const step of request.steps) {
    if (step.method !== "POST" || !endpoints.some((e) => pathOf(step.url) === `${e}/reorder`) || !sendsXitekit(step)) continue;
    const answer = answers.get(step.id);
    if (!answer || answer.status === 400) continue;
    sent = true;
    if (pathOf(step.url) !== `${table.endpoint}/reorder`) widgetSent = true;
    if (answer.status !== 404) fail(where, `step ${step.id}: a table without sortableRows has no reorder endpoint, so it answers 404 to ${actorName}, not ${answer.status} (D52 (3), D93)`);
  }
  if (!sent && where.includes("access/scoping/")) fail(where, `the required case sends no POST ${table.endpoint}/reorder for ${actorName}: a table without sortableRows must answer it 404 (D52 (3), D93)`);
  if (!widgetSent && where.includes("access/dashboard-widgets/")) fail(where, `the required case sends no POST to a table widget's reorder endpoint for ${actorName}: a widget table without sortableRows must answer it 404 (D92, D136)`);
}

/**
 * D92, D136: `POST {widget.endpoint}/reorder` of a lazy table widget with `features.reorder` and a
 * reorderable table is checked like a page table's (D34, D52): 400 without `X-Xitekit`, every key
 * through the actor's scope first (a bare 404 for the whole call), then 403 without the widget's
 * `see` or the reorder ability, else 204 with the order values reassigned; effects.db holds the
 * final order column of every row.
 */
const widgetReorderSeen = new Map();
function lintWidgetReorder(where, dir, input, request, actorName, actor, protocol, manifest) {
  const table = input.table;
  const dashboardWidgets = (input.dashboard?.widgets ?? []).filter((w) => w.type === "table" && w.features?.reorder);
  // D144: a detail page's table widget lists the rows whose `foreignKey` is the page's record; its endpoint holds `{key}`.
  const detailWidgets = (input.detail?.widgets ?? []).filter((w) => w.features?.reorder);
  const widgets = [...dashboardWidgets, ...detailWidgets];
  const required = manifest?.id === "access/widget-reorder";
  const requiredDetail = manifest?.id === "access/detail-widget-reorder";
  if (required && (manifest.subject !== "dashboard" || dashboardWidgets.length !== 1 || !table?.reorder || !input.scope?.where?.length)) fail(where, "the widget reorder case has subject dashboard, one table widget with features.reorder, a reorderable table and a scope (D136)");
  if (requiredDetail && (manifest.subject !== "detail" || detailWidgets.length !== 1 || dashboardWidgets.length !== 0 || !table?.reorder || !input.scope?.where?.length)) fail(where, "the detail widget reorder case has subject detail, one detail table widget with features.reorder, a reorderable table and a scope (D144)");
  if (widgets.length === 0 || !table?.reorder) return;
  const has = (ability) => !ability || (actor.abilities ?? []).includes(ability);
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const column = table.reorder.column;
  const key = input.resource.key;
  const db = new DatabaseSync(":memory:");
  db.exec(readText(join(dir, "seed.sql")));
  const rows = db.prepare(`SELECT * FROM "${input.resource.table}"`).all();
  const ids = new Map(rows.map((r) => [String(r[key]), r[key]]));
  const positions = new Map(rows.map((r) => [String(r[key]), r[column]]));
  const parents = new Map(rows.map((r) => [String(r[key]), r]));
  const visible = new Set(scopedRows(db, input, actor).map((r) => String(r[key])));
  const endpointOf = (template) => new RegExp(`^${template.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&").replaceAll("\\{key\\}", "([^/]+)")}/reorder$`);
  for (const w of detailWidgets) if (!rows.every((r) => w.foreignKey in r)) fail(where, `detail widget ${w.id}: foreignKey ${w.foreignKey} is not a column of ${input.resource.table} (D144)`);
  /** D34: the order values the rows hold, sorted, reassigned in the order sent; up/down swap with the neighbour among `rowsOf`. */
  const apply = (body, state, names, rowsOf) => {
    const next = new Map(state);
    if (body.op === "order") {
      const values = names.map((k) => next.get(k)).sort((a, b) => a - b);
      names.forEach((k, i) => next.set(k, values[i]));
    } else {
      const sorted = [...rowsOf].sort((a, b) => next.get(a) - next.get(b) || (ids.get(a) < ids.get(b) ? -1 : 1));
      const at = sorted.indexOf(names[0]);
      const other = sorted[body.op === "up" ? at - 1 : at + 1];
      if (other !== undefined) {
        const v = next.get(names[0]);
        next.set(names[0], next.get(other));
        next.set(other, v);
      }
    }
    return next;
  };
  const same = (a, b) => [...a].every(([k, v]) => b.get(k) === v);
  const seen = new Set();
  for (const step of request.steps) {
    if (step.method !== "POST") continue;
    let widget;
    let record = null;
    for (const w of dashboardWidgets) if (pathOf(step.url) === `${w.endpoint}/reorder`) widget = w;
    for (const w of detailWidgets) {
      const match = pathOf(step.url).match(endpointOf(w.endpoint));
      if (match) {
        widget = w;
        try {
          record = decodeURIComponent(match[1]);
        } catch {
          fail(where, `step ${step.id}: the record key in ${step.url} is not valid percent-encoding`);
        }
      }
    }
    const answer = answers.get(step.id);
    if (!widget || !answer) continue;
    const expect = (ok, what, tag) => {
      if (!ok) fail(where, `step ${step.id}: answers ${what} to ${actorName}, is ${answer.status} (D92, D136, D144)`);
      seen.add(tag);
    };
    if (!sendsXitekit(step)) {
      expect(answer.status === 400, "400 first (D24)", "400");
      continue;
    }
    const body = step.body ?? {};
    const keys = body.op === "order" && Array.isArray(body.keys) ? body.keys : ["up", "down"].includes(body.op) && body.key !== undefined ? [body.key] : null;
    const names = (keys ?? []).map(String);
    if (!keys || (body.op === "order" && (keys.length < 2 || new Set(names).size !== names.length))) {
      expect(answer.status === 400, "400 for a body that breaks reorderRequest or repeats a key, before the scope (D52)", "400-body");
      continue;
    }
    const bare = answer.body === undefined && answer.bodyFile === undefined && answer.schema === undefined;
    // A refused call in a required case names rows it would move, so a server that applies it anyway fails effects.db.
    const observable = () => {
      const known = names.filter((k) => positions.has(k));
      if ((required || requiredDetail) && body.op === "order" && known.length >= 2 && same(apply({ op: "order" }, positions, known, visible), positions)) fail(where, `step ${step.id}: a refused call must name rows whose order it would change, so applying it anyway shows in effects.db (D136, D144)`);
    };
    let rowsOf = visible;
    if (record !== null) {
      // D144: the page's record through the actor's scope first; then only rows of that record.
      if (!visible.has(record)) {
        observable();
        // Only a call whose rows the actor could move under that record proves the record check itself.
        const forced = parents.has(record) && names.every((k) => visible.has(k) && String(parents.get(k)[widget.foreignKey]) === record);
        expect(answer.status === 404 && bare, "a bare 404 for a record outside the scope or unknown, before the rows (D144)", !parents.has(record) ? "404-record-unknown" : forced ? "404-record-scope" : "404-record");
        continue;
      }
      rowsOf = new Set([...visible].filter((k) => String(parents.get(k)[widget.foreignKey]) === record));
      if (names.some((k) => visible.has(k) && !rowsOf.has(k))) {
        observable();
        expect(answer.status === 404 && bare, "a bare 404 for the whole call (a row of another record, D144)", body.op === "order" ? "404-record-row" : "404-record-row-move");
        continue;
      }
    }
    if (names.some((k) => !rowsOf.has(k))) {
      observable();
      expect(answer.status === 404 && bare, "a bare 404 for the whole call (a key outside the scope or unknown, D34)", names.some((k) => !positions.has(k)) ? "404-unknown" : "404-scope");
      continue;
    }
    if (!has(widget.see) || !has(table.reorder.ability)) {
      observable();
      expect(answer.status === 403 && bare, `a bare 403 (without ${!has(widget.see) ? widget.see : table.reorder.ability})`, !has(widget.see) ? "403-see" : "403-ability");
      continue;
    }
    const next = apply(body, positions, names, rowsOf);
    const tag = body.op === "order" ? (same(next, positions) ? "204-unchanged" : "204") : same(next, positions) ? "204-edge" : body.op === "up" ? "204-up" : "204-swap"; // D136's dashboard case pins only down swaps as 204-swap.
    expect(answer.status === 204 && bare, "204 with the order values reassigned", tag);
    for (const [k, v] of next) positions.set(k, v);
  }
  db.close();
  const want = [...positions].map(([k, v]) => ({ [key]: ids.get(k), [column]: v })).sort((a, b) => (a[key] < b[key] ? -1 : 1));
  if ((required || requiredDetail) && canonical(protocol.effects?.db?.[input.resource.table] ?? null) !== canonical(want)) fail(where, `effects.db.${input.resource.table} for ${actorName} holds every row's ${column} after the last step: ${JSON.stringify(want)} (D34, D136, D144)`);
  if (!required && !requiredDetail) return;
  const bypass = Boolean(input.scope?.bypass && has(input.scope.bypass));
  const allowed = has(table.reorder.ability) && widgets.every((w) => has(w.see));
  const own = required ? ["204", "204-swap"] : ["204", "204-swap", "204-up", "204-edge"];
  const refusals = required ? [] : ["404-record-unknown", "404-record-row", "404-record-row-move"];
  const need = ["400", "400-body", "404-unknown", ...refusals, ...(bypass ? [] : ["404-scope", ...(required ? [] : ["404-record-scope"])]), ...(allowed ? own : [widgets.every((w) => has(w.see)) ? "403-ability" : "403-see"])];
  const missing = need.filter((k) => !seen.has(k));
  if (missing.length > 0) fail(where, `the ${required ? "widget" : "detail widget"} reorder case pins every outcome for ${actorName}; missing ${JSON.stringify(missing)} (D136, D144)`);
  const caseSeen = widgetReorderSeen.get(dir) ?? new Set();
  widgetReorderSeen.set(dir, caseSeen);
  for (const tag of seen) caseSeen.add(tag);
  if (actorName === manifest.actors.at(-1)) {
    const absent = [...own, "404-scope", ...(required ? [] : ["404-record-scope"]), "403-ability", "403-see"].filter((k) => !caseSeen.has(k));
    if (absent.length > 0) fail(where, `the ${required ? "widget" : "detail widget"} reorder case pins every outcome across its actors; missing ${JSON.stringify(absent)} (D136, D144)`);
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
// D173: a two-factor lock's 429 pins Retry-After as whole seconds; how long is the server's (it SHOULD lengthen on repeated lockouts).
const RETRY_AFTER_LIKE = "^[1-9][0-9]*$";
const pinsRetryAfter = (answer) => Object.entries(answer.headersLike ?? {}).find(([h]) => h.toLowerCase() === "retry-after")?.[1] === RETRY_AFTER_LIKE;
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

const AUTH_RESPONSE = "auth.schema.json#/$defs/response";
const TWO_FACTOR_RESPONSE = "auth.schema.json#/$defs/twoFactorResponse";
const VALIDATION_ERROR = "validation-error.schema.json";
const SETTINGS_ACTIONS = ["enable", "confirm", "recovery-codes", "disable"];

/** Step times in unix seconds: the case clock plus `at`, which never goes back. */
function stepTimes(where, clock, request) {
  const start = Date.parse(clock) / 1000;
  let at = 0;
  return request.steps.map((step) => {
    if (step.at !== undefined) {
      if (step.at < at) fail(where, `step ${step.id}: at ${step.at} is before the previous step's ${at}; the clock never goes back`);
      at = Math.max(at, step.at);
    }
    return start + at;
  });
}

/**
 * Checks the `factor` declaration of a step against the code it submits: a `totp` value must be
 * the code of its step, a `recovery` value the actor's code at `index`, a `wrong` value none of the
 * codes a server could accept (any step within ±10 of the step time, any recovery code).
 */
function factorProblem(step, value, actor, time) {
  const factor = step.factor;
  const twoFactor = actor.twoFactor;
  if (!factor) return "submits a second-factor code without `factor`";
  // D155: the secret is the server's, so the runner computes the code in place of the marker.
  if (factor.uri !== undefined) {
    if (value !== "TOTP") return `a totp factor with uri writes values.code as the marker "TOTP", is ${JSON.stringify(value)} (D155)`;
    return Math.abs(factor.offset) > 1 ? "a totp factor with uri has an offset of -1 to 1, so no out-of-window code can collide with an in-window one (D155)" : undefined;
  }
  if (!twoFactor) return factor.type === "wrong" ? undefined : "declares a totp or recovery `factor`, but the actor has no twoFactor secret";
  const now = Math.floor(time / 30);
  if (factor.type === "totp") {
    const expected = totp(twoFactor.secret, now + factor.offset);
    if (value !== expected) return `values.code must be the TOTP of step ${now + factor.offset} (${expected}), is ${JSON.stringify(value)}`;
    if (Math.abs(factor.offset) > 1 && [-1, 0, 1].some((near) => totp(twoFactor.secret, now + near) === value)) {
      return `the out-of-window code of offset ${factor.offset} equals an in-window code; pick another time`;
    }
    return undefined;
  }
  if (factor.type === "recovery") {
    const expected = twoFactor.recoveryCodes[factor.index];
    return value === expected ? undefined : `values.recovery_code must be recovery code ${factor.index} (${expected})`;
  }
  for (let offset = -10; offset <= 10; offset += 1) {
    if (value === totp(twoFactor.secret, now + offset)) return `a "wrong" code is the TOTP of step offset ${offset}`;
  }
  if (twoFactor.recoveryCodes.includes(value)) return `a "wrong" code is one of the actor's recovery codes`;
  return undefined;
}

/**
 * D106, D107, SEC-1: the login, forgot, register and reset presets answer a known and an unknown account alike.
 * A step with `sameAs` is the unknown-account twin of an earlier step; both expected answers are
 * the same and pinned to the catalog's messages, and the runner compares the two actual answers too.
 */
/** D135: a leak entry covers every step except the signed-in pages after a sign-in, which may show the actor's own name (D91 item 7). */
function guestWide(leak, request, protocol) {
  if (!leak.steps) return true;
  const signedInPage = new Set(protocol.steps.filter((s) => s.bodyValues?.["/clearHistory"] === true).map((s) => s.id));
  return request.steps.every((s) => leak.steps.includes(s.id) !== signedInPage.has(s.id));
}

/**
 * D172: a device pair is a `sameAs` pair of one wrong-password login of the actor's own email,
 * sent before any remember-device token was issued and again with a valid one; both answer alike.
 */
function isDevicePair(step, steps, input) {
  const twin = steps.find((s) => s.id === step.sameAs);
  return Boolean(input.auth?.rememberDevice) && twin !== undefined && step.method === "POST" && pathOf(step.url) === input.auth.login?.endpoint && canonical(step.body ?? {}) === canonical(twin.body ?? {});
}

function lintDevicePairs(where, input, request, actor, protocol, pairs) {
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const strip = ({ id, ...rest }) => rest;
  for (const step of pairs) {
    const twin = request.find((s) => s.id === step.sameAs);
    if (request.indexOf(twin) >= request.indexOf(step)) fail(where, `step ${step.id}: sameAs names an earlier step (D106)`);
    for (const s of [step, twin]) {
      const modifiers = ["at", "restart", "factor", "deviceOf", "account", "jarFrom"].filter((k) => s[k] !== undefined);
      if (modifiers.length > 0) fail(where, `step ${s.id}: a step of a device pair carries no ${modifiers.join(", ")}, so the token is the only difference (D172)`);
    }
    if (twin.sameAs !== undefined) fail(where, `step ${step.id}: sameAs names a step that is itself a twin`);
    if (step.url !== twin.url || canonical(step.headers ?? {}) !== canonical(twin.headers ?? {})) fail(where, `step ${step.id}: a device pair repeats the method, URL, headers and body of ${twin.id} (D172)`);
    const values = step.body?.values ?? {};
    if (values.email !== actor.email || typeof values.password !== "string" || values.password === "") fail(where, `step ${step.id}: a device pair sends the actor's email with a non-empty password, wrong as its own login checks (D172)`);
    const inertia = headerOf(step, "X-Inertia") === "true";
    const want = inertia ? { status: 303, location: input.auth.login.url } : { status: 422, schema: VALIDATION_ERROR, body: { errors: { email: [EN["auth.failed"]] } } };
    for (const answer of [answers.get(twin.id), answers.get(step.id)]) {
      if (!answer) continue;
      if (answer.ignore !== undefined) fail(where, `step ${answer.id}: a device pair compares whole answers, no ignore (D172)`);
      const got = { status: answer.status, location: answer.location, schema: answer.schema, body: answer.body };
      if (canonical(got) !== canonical(want)) fail(where, `step ${answer.id}: a wrong password answers ${JSON.stringify(want)} with and without a remember-device token alike (D76 item 5, D172)`);
    }
    const [a, b] = [answers.get(twin.id), answers.get(step.id)];
    if (a && b && canonical(strip(a)) !== canonical(strip(b))) fail(where, `step ${step.id}: the device pair answers unlike ${twin.id} (D172)`);
  }
}

function lintEnumeration(where, dir, manifest, input, request, actorName, actor, protocol) {
  const required = manifest?.id === "access/account-enumeration";
  const pairs = request.steps.filter((step) => step.sameAs !== undefined && manifest.subject === "auth" && isDevicePair(step, request.steps, input));
  if (pairs.length > 0) lintDevicePairs(where, input, request.steps, actor, protocol, pairs);
  const twins = request.steps.filter((step) => step.sameAs !== undefined && !pairs.includes(step));
  if (twins.length > 0 && !["auth", "notifications", "detail"].includes(manifest.subject)) fail(where, "sameAs belongs to subject \"auth\", \"notifications\" and \"detail\" cases (D106, D156, D175)");
  if (protocol.effects?.sms !== undefined && input.auth?.identifier !== "phone") fail(where, "effects.sms belongs to phone cases (auth.identifier phone, D111)");
  if (manifest.subject !== "auth") return;
  const auth = input.auth ?? {};
  const named = new Set(twins.map((s) => s.sameAs));
  const trimSlash = (path) => path.replace(/\/+$/, "");
  for (const s of request.steps) {
    if (auth.register && auth.register.linkMinutes === undefined && s.method === "POST" && trimSlash(pathOf(s.url)) === trimSlash(auth.register.endpoint) && s.sameAs === undefined && !named.has(s.id)) {
      fail(where, `step ${s.id}: a sign-up outside an enumeration pair is not modelled; send it as a pair (D107)`);
    }
  }
  if (required && auth.identifier === "phone") fail(where, "access/account-enumeration is an email case; phone pairs belong in access/phone-enumeration (D111)");
  if (manifest.id === "access/phone-enumeration" || auth.identifier === "phone") {
    lintPhoneEnumeration(where, dir, manifest, input, request, actorName, actor, protocol);
    return;
  }
  if (twins.length === 0 && !required && manifest.id !== "access/sign-up-link") return;
  if (required && (!auth.forgot || !auth.reset || !auth.register)) fail(where, "the enumeration case declares auth forgot, register and reset (D106, D107)");
  const done = auth.register?.done ?? auth.login?.url;
  const guestPages = [auth.login?.url, auth.reset?.url, auth.forgot?.url, auth.register?.url, done];
  if (required && manifest.session !== "guest") fail(where, "the enumeration case runs in a guest session (D106)");
  if (required && !actor.resetToken) fail(where, `the enumeration case gives ${actorName} a resetToken (a reset pair is refused only by its wrong token)`);
  if (required && !(manifest.leaks ?? []).some((l) => guestWide(l, request, protocol) && (!l.actors || l.actors.includes(actorName)) && (l.values ?? []).includes(actor.name))) {
    fail(where, `the enumeration case declares the account name ${actor.name} a leak on every step but the signed-in pages after a sign-in (D106, D135)`);
  }
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const index = new Map(request.steps.map((s, i) => [s.id, i]));
  const lowerEmail = (v) => String(v).toLowerCase();
  const emails = new Set();
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readText(join(dir, "seed.sql")));
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    for (const table of tables) {
      if (!db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().some((r) => r.name === "email")) continue;
      for (const row of db.prepare(`SELECT email FROM "${table}"`).all()) emails.add(lowerEmail(row.email));
    }
  } finally {
    db.close();
  }
  const own = (() => {
    const table = input.resource?.table;
    const db2 = new DatabaseSync(":memory:");
    try {
      db2.exec(readText(join(dir, "seed.sql")));
      return table ? db2.prepare(`SELECT * FROM "${table}" WHERE "${input.resource.key}" = ?`).get(actor.id) : undefined;
    } catch {
      return undefined;
    } finally {
      db2.close();
    }
  })();
  if (own?.email !== actor.email) fail(where, `the seed has no ${input.resource?.table} row ${actor.id} with ${actorName}'s email ${actor.email}, so the known twin would name no account (D106)`);
  const seen = new Set();
  const strip = ({ id, ...rest }) => rest;
  const kindOf = new Map();
  for (const step of twins) {
    const twin = request.steps.find((s) => s.id === step.sameAs);
    if (!twin || index.get(twin.id) >= index.get(step.id)) {
      fail(where, `step ${step.id}: sameAs names an earlier step (D106)`);
      continue;
    }
    if (twin.sameAs !== undefined) fail(where, `step ${step.id}: sameAs names a step that is itself a twin`);
    for (const s of [step, twin]) {
      if (s.at !== undefined || s.restart !== undefined || s.factor !== undefined) fail(where, `step ${s.id}: a step of an enumeration pair carries no at, restart or factor (D106)`);
    }
    if (step.method !== twin.method || step.url !== twin.url || canonical(step.headers ?? {}) !== canonical(twin.headers ?? {})) {
      fail(where, `step ${step.id}: a twin repeats the method, URL and headers of ${twin.id} (D106)`);
    }
    const mine = answers.get(step.id);
    const theirs = answers.get(twin.id);
    if (!mine || !theirs) continue;
    if (mine.ignore !== undefined || theirs.ignore !== undefined) fail(where, `step ${step.id}: an enumeration pair compares whole answers, no ignore (D106)`);
    if (canonical(strip(mine)) !== canonical(strip(theirs))) fail(where, `step ${step.id}: the unknown account answers unlike ${twin.id}, which names the account (D106)`);
    const inertia = headerOf(step, "X-Inertia") === "true";
    const path = pathOf(step.url);
    if (step.method === "GET") continue;
    if (step.method !== "POST") fail(where, `step ${step.id}: a twin submit is a POST (D106)`);
    const withoutEmail = (body) => canonical({ ...body, values: { ...(body?.values ?? {}), email: undefined } });
    if (withoutEmail(twin.body) !== withoutEmail(step.body)) fail(where, `step ${step.id}: a twin body differs from ${twin.id} only in values.email (D106)`);
    const known = twin.body?.values ?? {};
    const unknown = step.body?.values ?? {};
    // D187: a reset pair may name a pending sign-up instead of the actor: an email registered earlier
    // in the case and not yet finished, so a wrong token answers it like an unknown email.
    const finished = (email, before) => request.steps.slice(0, before).some((s) => s.method === "POST" && pathOf(s.url) === auth.reset?.endpoint && lowerEmail(s.body?.values?.email ?? "") === lowerEmail(email) && [200, 303].includes(answers.get(s.id)?.status));
    // The mail case's own model (lintAuth) decides whether the named refusal is a pending email's; here only exact, unfinished sign-ups qualify.
    const pending = path === auth.reset?.endpoint && known.email !== actor.email && typeof known.email === "string" && !emails.has(lowerEmail(known.email)) && request.steps.slice(0, index.get(twin.id)).some((s) => s.method === "POST" && pathOf(s.url) === auth.register?.endpoint && s.body?.values?.email === known.email && answers.get(s.id)?.status === 200) && !finished(known.email, index.get(twin.id));
    if (known.email !== actor.email && !pending) fail(where, `step ${twin.id}: the known twin uses the actor's email ${actor.email}, or in a reset pair an email with an unfinished sign-up earlier in the case (D106, D187)`);
    if (typeof unknown.email !== "string" || !/^[a-z0-9]+([.-][a-z0-9]+)*@[a-z0-9]+([.-][a-z0-9]+)*\.[a-z]+$/.test(unknown.email) || emails.has(lowerEmail(unknown.email))) {
      fail(where, `step ${step.id}: the unknown twin uses a well-formed email (lower-case letters, digits, dots and hyphens) that no account has (D106)`);
    }
    if (request.steps.some((s) => s !== step && (s.sameAs !== undefined || index.get(s.id) < index.get(step.id)) && lowerEmail(s.body?.values?.email ?? "") === lowerEmail(unknown.email))) fail(where, `step ${step.id}: an unknown email is used by one twin only (a later sign-in may reuse it)`);
    const filled = (v) => typeof v === "string" && v !== "";
    let kind;
    let want;
    let visit;
    if (path === auth.login?.endpoint) {
      if (!filled(known.password) || known.password === actor.password) fail(where, `step ${twin.id}: a login pair sends a non-empty wrong password (an empty one is refused earlier, a correct one signs in)`);
      kind = "login";
      want = inertia ? { status: 303, location: auth.login.url } : { status: 422, schema: VALIDATION_ERROR, body: { errors: { email: [EN["auth.failed"]] } } };
      visit = ["/props/errors/email"];
    } else if (path === auth.forgot?.endpoint) {
      if (Object.keys(known).some((k) => k !== "email")) fail(where, `step ${twin.id}: a forgot pair sends only values.email`);
      kind = "forgot";
      want = inertia ? { status: 303, location: auth.forgot.url } : { status: 200, schema: AUTH_RESPONSE, body: { message: EN["auth.forgot.sent"], redirect: auth.forgot.url } };
      visit = ["/props/xk/notify/0"];
    } else if (path === auth.register?.endpoint) {
      if (!filled(known.name?.trim?.()) || !filled(known.password) || !filled(known.password_confirmation)) fail(where, `step ${twin.id}: a sign-up pair fills name, password and password_confirmation (other refusals are not modelled)`);
      if (Object.keys(known).some((k) => !["email", "name", "password", "password_confirmation"].includes(k))) fail(where, `step ${twin.id}: a sign-up pair sends only email, name, password and password_confirmation`);
      if ([known.password, known.password_confirmation].includes(actor.password) || known.name === actor.name) fail(where, `step ${twin.id}: a sign-up pair uses a password and a name other than the actor's, so a change to the account shows`);
      if (known.password === known.password_confirmation) {
        kind = "register";
        want = inertia ? { status: 303, location: done } : { status: 200, schema: AUTH_RESPONSE, body: { message: EN["auth.register.sent"], redirect: done } };
        visit = ["/props/xk/notify/0"];
      } else {
        kind = "register-invalid";
        want = inertia ? { status: 303, location: auth.register.url } : { status: 422, schema: VALIDATION_ERROR, body: { errors: { password: [EN["form.validation.confirmed"].replace("{attribute}", EN["ui.password.new"])] } } };
        visit = ["/props/errors/password"];
      }
    } else if (path === auth.reset?.endpoint) {
      if (!filled(known.token) || (!pending && known.token === actor.resetToken) || !filled(known.password) || known.password !== known.password_confirmation) {
        fail(where, `step ${twin.id}: a reset pair sends a non-empty wrong token and a matching password and confirmation (other refusals come earlier)`);
      }
      kind = "reset";
      want = inertia ? { status: 303, location: auth.reset.url } : { status: 422, schema: VALIDATION_ERROR, body: { errors: { email: [EN["auth.reset.invalid"]] } } };
      visit = ["/props/errors/email"];
    } else {
      fail(where, `step ${step.id}: sameAs is for submits of login, forgot, register and reset and their follow-up visits (D106, D107)`);
      continue;
    }
    for (const answer of [theirs, mine]) {
      const got = { status: answer.status, location: answer.location, schema: answer.schema, body: answer.body };
      if (canonical(got) !== canonical(want)) fail(where, `step ${answer.id}: a ${kind} submit answers ${JSON.stringify(want)} for a known and an unknown account alike (D106)`);
    }
    if (inertia) {
      const twinVisit = request.steps[index.get(twin.id) + 1];
      const myVisit = request.steps[index.get(step.id) + 1];
      const opens = (v) => v?.method === "GET" && headerOf(v, "X-Inertia") === "true" && v.url === want.location;
      if (!opens(twinVisit) || !opens(myVisit) || myVisit.sameAs !== twinVisit.id) {
        fail(where, `step ${step.id}: an Inertia pair is followed by twin visits of ${want.location} (D106)`);
      } else {
        for (const v of [twinVisit, myVisit]) {
          kindOf.set(v.id, kind);
          const a = answers.get(v.id);
          if (a && (a.status !== 200 || a.schema !== "page.schema.json" || canonical([...(a.has ?? [])].sort()) !== canonical(visit))) {
            fail(where, `step ${v.id}: the twin visit after a ${kind} submit answers 200 page.schema.json with has exactly ${JSON.stringify(visit)} (D106)`);
          }
        }
      }
    }
    seen.add(`${kind}-${inertia ? "inertia" : "json"}`);
  }
  for (const step of twins.filter((s) => s.method === "GET")) {
    if (!kindOf.has(step.id)) fail(where, `step ${step.id}: a twin visit directly follows the twin submit whose redirect it opens (D106)`);
  }
  if (required) {
    for (const kind of ["login", "forgot", "register", "register-invalid", "reset"]) {
      for (const via of ["json", "inertia"]) if (!seen.has(`${kind}-${via}`)) fail(where, `the enumeration case has no ${kind}-${via} pair for ${actorName} (D106)`);
    }
    // The refused submits changed nothing: the attempted password fails, the actor's own still signs in.
    const lastPair = Math.max(...twins.map((s) => index.get(s.id)));
    const signsIn = (s) =>
      s.method === "POST" &&
      s.body?.values?.email === actor.email &&
      ((pathOf(s.url) === auth.login?.endpoint && s.body.values.password === actor.password) || (pathOf(s.url) === auth.reset?.endpoint && s.body.values.token === actor.resetToken));
    const early = request.steps.slice(0, lastPair).find(signsIn);
    if (early) fail(where, `step ${early.id}: the pairs run signed out, so no sign-in or valid reset comes before the last pair (D106)`);
    const after = request.steps.slice(lastPair + 1).filter((s) => s.method === "POST" && pathOf(s.url) === auth.login?.endpoint && s.sameAs === undefined);
    // A sign-up never signs in (D107): the visit right after the last sign-up pair is the home page, sent away to the login page.
    const signUps = twins.filter((s) => pathOf(s.url) === auth.register?.endpoint || kindOf.get(s.id)?.startsWith("register"));
    if (signUps.length > 0) {
      const first = Math.min(...request.steps.map((s, i) => (s.method === "POST" && pathOf(s.url) === auth.register.endpoint ? i : Infinity)));
      const last = Math.max(...signUps.map((s) => index.get(s.id)));
      const home = request.steps[last + 1];
      const answer = home && answers.get(home.id);
      if (guestPages.includes(auth.home) || (auth.exempt ?? []).includes(auth.home)) fail(where, `auth.home ${auth.home} is an authenticated page, not a guest page or exempt (D107)`);
      const signUpIds = new Set(signUps.flatMap((s) => [s.id, s.sameAs]));
      const between = request.steps.slice(first, last + 1).filter((s) => !signUpIds.has(s.id));
      if (between.length > 0 || request.steps.slice(first, last + 2).some((s) => s.restart) || home?.at !== undefined) {
        fail(where, "only sign-up pairs and their visits run between the first sign-up and the home visit, with no restart and no at (D107)");
      }
      const ok = home?.method === "GET" && pathOf(home.url) === auth.home && headerOf(home, "X-Inertia") === "true" && answer && (answer.status === 302 || answer.status === 303) && answer.location === auth.login.url;
      if (!ok) fail(where, `the step right after the last sign-up pair visits ${auth.home} and is sent to ${auth.login.url}: a sign-up never signs in (D107)`);
    }
    const failsWith = (s) => {
      const a = answers.get(s.id);
      return a && a.status === 422 && a.ignore === undefined && canonical(a.body) === canonical({ errors: { email: [EN["auth.failed"]] } });
    };
    for (const [flow, endpoint] of [["reset", auth.reset?.endpoint], ["sign-up", auth.register?.endpoint]]) {
      const tried = new Set(twins.filter((s) => pathOf(s.url) === endpoint && (flow === "reset" || s.body?.values?.password === s.body?.values?.password_confirmation)).map((s) => s.body?.values?.password).filter((p) => typeof p === "string" && p !== actor.password));
      for (const password of tried) {
        if (!after.some((s) => s.body?.values?.password === password && s.body?.values?.email === actor.email && failsWith(s))) {
          fail(where, `the enumeration case signs in after the pairs as ${actor.email} with the password ${password} that ${flow === "reset" ? "a reset" : "an accepted sign-up"} pair tried, which fails with 422 auth.failed (D106, D107)`);
        }
      }
    }
    const newAccounts = twins.filter((s) => pathOf(s.url) === auth.register?.endpoint && s.body?.values?.password === s.body?.values?.password_confirmation).map((s) => s.body.values);
    for (const v of newAccounts) {
      if (!after.some((s) => v.email === s.body?.values?.email && v.password === s.body?.values?.password && failsWith(s))) {
        fail(where, `the enumeration case tries to sign in as the new sign-up ${v.email} before its emailed link, which fails with 422 auth.failed (D107)`);
      }
    }
    const row = protocol.effects?.db?.[input.resource?.table]?.find((r) => r[input.resource?.key] === actor.id);
    if (auth.register && (!row || row.email !== actor.email || row.name !== actor.name || Object.keys(row).some((k) => !own || canonical(row[k]) !== canonical(own[k])))) {
      fail(where, `effects.db.${input.resource?.table} lists row ${actor.id} with ${actorName}'s name and email, and every listed column as seeded, after the sign-ups (D107)`);
    }
    const ownLogin = after.findIndex((s) => s.body?.values?.password === actor.password && s.body?.values?.email === actor.email);
    if (ownLogin >= 0 && after.slice(ownLogin + 1).some((s) => failsWith(s))) fail(where, "the closing sign-ins that must fail run before the actor's own sign-in, while signed out (D106, D107)");
    if (!after.some((s) => s.body?.values?.password === actor.password && s.body?.values?.email === actor.email)) fail(where, "the enumeration case ends with a sign-in with the actor's own password, which still works (D106)");
  }
}

/**
 * D111: the phone twin of D106/D107. Each submit is sent for the actor's number and for a number no
 * account has (sameAs): password login, sign-in by code, reset-code request, phone sign-up, and a wrong
 * code on the code page and on the reset page after a request for each number. Both answers are the
 * D109 answer; afterwards the reset-tried password fails and the actor's own signs in. `effects.sms` is
 * exactly the codes D109 sends: sign-in and reset codes only to the active number, sign-up codes only
 * to new numbers, at most one per number per `codes.resendSeconds` and `codes.dailyCap` a day.
 * D234: a wrong code with a new password after a sign-up pair; D235: a sign-up pair that repeats an
 * earlier pair's new number (the only reuse of an unknown number), one wrong code per accepted request.
 */
function lintPhoneEnumeration(where, dir, manifest, input, request, actorName, actor, protocol) {
  const auth = input.auth ?? {};
  const required = manifest?.id === "access/phone-enumeration";
  if (auth.identifier !== "phone") {
    fail(where, "the phone enumeration case declares auth.identifier phone (D111)");
    return;
  }
  const paired = request.steps.some((s) => s.sameAs !== undefined);
  if (!auth.codeLogin || !auth.code || !auth.codes || ((required || paired) && (!auth.login || !auth.forgot || !auth.reset || !auth.register))) {
    fail(where, "a phone case declares codeLogin, code and codes, and with pairs also login, forgot, register and reset (D111)");
    return;
  }
  const endpoints = [auth.login, auth.codeLogin, auth.forgot, auth.register, auth.code, auth.reset].filter(Boolean).map((e) => e.endpoint);
  if (new Set(endpoints).size !== endpoints.length) fail(where, "the phone flows have distinct endpoints (D109, D111)");
  const mine = actor.phone?.number;
  if (typeof mine !== "string") return;
  const mineParsed = parsePhoneNumberFromString(mine);
  if (typeof actor.phone?.country !== "string" || !mineParsed?.isValid() || mineParsed.number !== mine || mineParsed.country !== actor.phone.country) fail(where, `${actorName}'s phone ${mine} is a valid E.164 number of its country; never non-geographic (D111, D114)`);
  if ((required || paired) && manifest.session !== "guest") fail(where, "the phone enumeration case runs in a guest session (D111)");
  if (required && !(manifest.leaks ?? []).some((l) => guestWide(l, request, protocol) && (!l.actors || l.actors.includes(actorName)) && (l.values ?? []).includes(actor.name))) {
    fail(where, `the phone enumeration case declares the account name ${actor.name} a leak on every step but the signed-in pages after a sign-in (D111, D135)`);
  }
  const numbers = new Set();
  let own;
  let seededKeys = [];
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(readText(join(dir, "seed.sql")));
    for (const { name: table } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
      if (!db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().some((r) => r.name === "phone")) continue;
      for (const row of db.prepare(`SELECT phone FROM "${table}"`).all()) numbers.add(String(row.phone));
    }
    if (input.resource?.table) {
      own = db.prepare(`SELECT * FROM "${input.resource.table}" WHERE "${input.resource.key}" = ?`).get(actor.id);
      seededKeys = db.prepare(`SELECT "${input.resource.key}" AS k FROM "${input.resource.table}"`).all().map((r) => r.k);
    }
  } catch {
    own = undefined;
  } finally {
    db.close();
  }
  if (own?.phone !== mine) fail(where, `the seed has no ${input.resource?.table} row ${actor.id} with ${actorName}'s phone ${mine} (D111)`);
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const index = new Map(request.steps.map((s, i) => [s.id, i]));
  const times = stepTimes(where, manifest.clock, request);
  const twins = request.steps.filter((s) => s.sameAs !== undefined);
  const strip = ({ id, ...rest }) => rest;
  const numberOf = (s) => s?.body?.values?.phone?.number;
  const kindAt = (s) => {
    if (s?.method !== "POST") return undefined;
    const path = trimSlash(pathOf(s.url));
    return { [auth.login?.endpoint]: "login", [auth.codeLogin.endpoint]: "code-login", [auth.forgot?.endpoint]: "forgot", [auth.register?.endpoint]: "register", [auth.code.endpoint]: "code", [auth.reset?.endpoint]: "reset-code" }[path];
  };
  const trimSlash = (path) => (typeof path === "string" ? path.replace(/(.)\/+$/, "$1") : path);
  const requestKinds = { code: ["code-login", "register"], "reset-code": ["forgot"] };
  const samePhone = (s) => canonical(s?.body?.values?.phone ?? null) === canonical(actor.phone);
  const lastRequest = (i, kinds) => {
    for (let j = i - 1; j >= 0; j -= 1) if (kinds.includes(kindAt(request.steps[j]))) return j;
    return -1;
  };
  const filled = (v) => typeof v === "string" && v !== "";
  const otp = EN["auth.otp.sent"];
  const bad = EN["auth.otp.invalid"];
  const seen = new Set();
  const visitKind = new Map();
  const usedUnknown = new Set();
  const afterRegister = new Set();
  const registeredUnknown = new Set();
  const named = new Set();
  for (const step of twins) {
    if (named.has(step.sameAs)) fail(where, `step ${step.id}: ${step.sameAs} already has a twin; each known step has one (D111)`);
    named.add(step.sameAs);
  }
  const otpAnswer = (to, inertia) => (inertia ? { status: 303, location: to } : { status: 200, schema: AUTH_RESPONSE, body: { message: otp, redirect: to } });
  const stillAt = (from, to) => !request.steps.slice(from + 1, to + 1).some((s) => s.at !== undefined || s.restart);
  for (const step of twins) {
    const twin = request.steps.find((s) => s.id === step.sameAs);
    if (!twin || index.get(twin.id) >= index.get(step.id)) {
      fail(where, `step ${step.id}: sameAs names an earlier step (D106)`);
      continue;
    }
    if (twin.sameAs !== undefined) fail(where, `step ${step.id}: sameAs names a step that is itself a twin`);
    for (const s of [step, twin]) if (s.at !== undefined || s.restart !== undefined || s.factor !== undefined) fail(where, `step ${s.id}: a step of an enumeration pair carries no at, restart or factor (D106)`);
    if (step.method !== twin.method || step.url !== twin.url || canonical(step.headers ?? {}) !== canonical(twin.headers ?? {})) fail(where, `step ${step.id}: a twin repeats the method, URL and headers of ${twin.id} (D106)`);
    const a = answers.get(step.id);
    const b = answers.get(twin.id);
    if (!a || !b) continue;
    if (a.ignore !== undefined || b.ignore !== undefined) fail(where, `step ${step.id}: an enumeration pair compares whole answers, no ignore (D106)`);
    if (canonical(strip(a)) !== canonical(strip(b))) fail(where, `step ${step.id}: the unknown number answers unlike ${twin.id}, which names the account (D111)`);
    if (step.method === "GET") continue;
    const kind = kindAt(step);
    const inertia = headerOf(step, "X-Inertia") === "true";
    if (!kind) {
      fail(where, `step ${step.id}: sameAs in a phone case is for submits of login, codeLogin, forgot, register, code and reset and their follow-up visits (D111)`);
      continue;
    }
    const known = twin.body?.values ?? {};
    const unknown = step.body?.values ?? {};
    let want;
    let visit;
    if (requestKinds.code.includes(kind) || kind === "forgot" || kind === "login") {
      const without = (body) => canonical({ ...body, values: { ...(body?.values ?? {}), phone: undefined } });
      if (without(twin.body) !== without(step.body)) fail(where, `step ${step.id}: a twin body differs from ${twin.id} only in values.phone (D111)`);
      if (!samePhone(twin)) fail(where, `step ${twin.id}: the known twin uses the actor's number ${mine} and country ${actor.phone.country} (D111)`);
      const parsed = typeof unknown.phone?.number === "string" ? parsePhoneNumberFromString(unknown.phone.number) : undefined;
      if (!parsed?.isValid() || parsed.number !== unknown.phone.number || parsed.country !== unknown.phone.country || numbers.has(unknown.phone.number) || unknown.phone.number === mine) {
        fail(where, `step ${step.id}: the unknown twin uses a valid E.164 number of its country that no account has (D111)`);
      }
      // D235: a repeated sign-up pair sends again the unknown number of an earlier sign-up pair, which a pending sign-up does not make taken.
      const repeat = kind === "register" && registeredUnknown.has(numberOf(step));
      if (repeat) {
        seen.add(`register-repeat-${inertia ? "inertia" : "json"}`);
      } else if (usedUnknown.has(numberOf(step))) fail(where, `step ${step.id}: an unknown number is used by one twin only, except by the unknown twin of a repeated sign-up pair (D235)`);
      usedUnknown.add(numberOf(step));
      if (kind === "register") registeredUnknown.add(numberOf(step));
      if (kind === "login") {
        if (!filled(known.password) || known.password === actor.password || Object.keys(known).some((k) => !["phone", "password", "remember"].includes(k))) fail(where, `step ${twin.id}: a login pair sends phone, a non-empty wrong password and remember only`);
        want = inertia ? { status: 303, location: auth.login.url } : { status: 422, schema: VALIDATION_ERROR, body: { errors: { phone: [EN["auth.failed"]] } } };
        visit = ["/props/errors/phone"];
      } else if (kind === "register") {
        if (!filled(known.name?.trim?.()) || known.name === actor.name || Object.keys(known).some((k) => !["phone", "name"].includes(k))) fail(where, `step ${twin.id}: a phone sign-up pair sends phone and a name other than the actor's, no password (D109)`);
        want = otpAnswer(auth.code.url, inertia);
        visit = ["/props/xk/notify/0"];
      } else {
        if (Object.keys(known).some((k) => k !== "phone")) fail(where, `step ${twin.id}: a ${kind} pair sends only values.phone`);
        const to = kind === "forgot" ? auth.reset.url : auth.code.url;
        want = otpAnswer(to, inertia);
        visit = ["/props/xk/notify/0"];
      }
    } else {
      if (canonical(twin.body) !== canonical(step.body)) fail(where, `step ${step.id}: a code twin sends exactly the body of ${twin.id}; only the number asked for before differs (D111)`);
      if (typeof known.code !== "string" || !/^0{6,8}$/.test(known.code)) fail(where, `step ${twin.id}: a code pair sends an all-zero code of 6 to 8 digits, which the adapter never issues (D111)`);
      if (kind === "reset-code" && (!filled(known.password) || known.password === actor.password || known.password !== known.password_confirmation)) fail(where, `step ${twin.id}: a reset-code pair sends a new password with a matching confirmation, so only the code is refused (D109)`);
      const before = (s) => lastRequest(index.get(s.id), requestKinds[kind]);
      const knownAsk = before(twin);
      const unknownAsk = before(step);
      // D234: a wrong code after a sign-up pair: the code page of a sign-up asks for the new password too (D109 item 2), valid and matching, so only the code is refused; an existing number got no code, and its session's code page refuses every code alike.
      if (kindAt(request.steps[knownAsk]) === "register") {
        afterRegister.add(twin.id).add(step.id);
        seen.add(`code-after-register-${inertia ? "inertia" : "json"}`);
        if (Object.keys(known).sort().join() !== "code,password,password_confirmation" || !filled(known.password) || known.password === actor.password || known.password !== known.password_confirmation) fail(where, `step ${twin.id}: a code pair after a sign-up pair sends the code, a new password other than the actor's and its matching confirmation, nothing else (D109, D234)`);
      }
      if (knownAsk < 0 || numberOf(request.steps[knownAsk]) !== mine) fail(where, `step ${twin.id}: the known code twin follows a request for the actor's number (D111)`);
      if (unknownAsk <= index.get(twin.id) || numberOf(request.steps[unknownAsk]) === mine || knownAsk < 0 || request.steps[unknownAsk]?.sameAs !== request.steps[knownAsk].id) fail(where, `step ${step.id}: the unknown code twin follows the unknown twin of the request ${twin.id} follows (D111)`);
      if ((knownAsk >= 0 && !stillAt(knownAsk, index.get(twin.id))) || (unknownAsk >= 0 && !stillAt(unknownAsk, index.get(step.id)))) fail(where, `step ${step.id}: no time passes and no restart comes between a code request and its code twin, so only the code is wrong (D111)`);
      const to = kind === "reset-code" ? auth.reset.url : auth.code.url;
      want = inertia ? { status: 303, location: to } : { status: 422, schema: VALIDATION_ERROR, body: { errors: { code: [bad] } } };
      visit = ["/props/errors/code"];
    }
    for (const answer of [b, a]) {
      const got = { status: answer.status, location: answer.location, schema: answer.schema, body: answer.body };
      if (canonical(got) !== canonical(want)) fail(where, `step ${answer.id}: a ${kind} submit answers ${JSON.stringify(want)} for the actor's number and an unknown one alike (D109, D111)`);
    }
    if (inertia) {
      const tv = request.steps[index.get(twin.id) + 1];
      const mv = request.steps[index.get(step.id) + 1];
      const opens = (v) => v?.method === "GET" && headerOf(v, "X-Inertia") === "true" && v.url === want.location;
      if (!opens(tv) || !opens(mv) || mv.sameAs !== tv.id) {
        fail(where, `step ${step.id}: an Inertia pair is followed by twin visits of ${want.location} (D106)`);
      } else {
        for (const v of [tv, mv]) {
          visitKind.set(v.id, kind);
          const ans = answers.get(v.id);
          if (ans && (ans.status !== 200 || ans.schema !== "page.schema.json" || canonical([...(ans.has ?? [])].sort()) !== canonical(visit))) fail(where, `step ${v.id}: the twin visit after a ${kind} submit answers 200 page.schema.json with has exactly ${JSON.stringify(visit)} (D111)`);
        }
      }
    }
    seen.add(`${kind}-${inertia ? "inertia" : "json"}`);
  }
  for (const step of twins.filter((s) => s.method === "GET")) {
    if (!visitKind.has(step.id)) fail(where, `step ${step.id}: a twin visit directly follows the twin submit whose redirect it opens (D106)`);
  }
  const twinIds = new Set([...twins.map((s) => s.id), ...named]);
  for (const s of request.steps) {
    const kind = kindAt(s);
    if (!kind || kind === "login" || kind === "register" || twinIds.has(s.id)) continue;
    if (kind === "code" || kind === "reset-code") {
      fail(where, `step ${s.id}: a code submit outside a pair is not modelled; send it as a pair (D111)`);
      continue;
    }
    if (!samePhone(s) || headerOf(s, "X-Inertia") === "true" || Object.keys(s.body?.values ?? {}).some((k) => k !== "phone")) {
      fail(where, `step ${s.id}: a ${kind} request outside a pair is a JSON submit of the actor's number only (D111)`);
      continue;
    }
    const a = answers.get(s.id);
    const want = otpAnswer(kind === "forgot" ? auth.reset.url : auth.code.url, false);
    if (a && canonical({ status: a.status, location: a.location, schema: a.schema, body: a.body }) !== canonical(want)) fail(where, `step ${s.id}: a ${kind} request answers ${JSON.stringify(want)} whether a code is sent or silently held back (D109 item 4, D111)`);
  }
  // Codes the sender fake records (D109 items 2 to 4).
  const sends = [];
  const wrong = new Map();
  const triedRequests = new Set();
  const accepted = [];
  const acceptedAt = new Map();
  const held = { interval: false, cap: false };
  request.steps.forEach((s, i) => {
    const kind = kindAt(s);
    if (kind === "code" || kind === "reset-code") {
      const ask = lastRequest(i, requestKinds[kind]);
      if (ask < 0) {
        fail(where, `step ${s.id}: a code submit follows a code request (D111)`);
        return;
      }
      const n = numberOf(request.steps[ask]);
      // D235: a request held back by the per-number schedule keeps the pending request it found, so tries are counted per accepted request.
      const pendingKey = `${kind}|${acceptedAt.get(ask) ?? ask}`;
      if (triedRequests.has(pendingKey)) fail(where, `step ${s.id}: a case sends at most one wrong code per pending request (D111, D235)`);
      triedRequests.add(pendingKey);
      wrong.set(n, (wrong.get(n) ?? 0) + 1);
      return;
    }
    if (!["code-login", "forgot", "register"].includes(kind)) return;
    const n = numberOf(s);
    const family = kind;
    const mineAccepted = accepted.filter((x) => x.number === n);
    const lastAccepted = mineAccepted[mineAccepted.length - 1];
    const sameFamily = [...mineAccepted].reverse().find((x) => x.family === family);
    if (lastAccepted && times[i] - lastAccepted.time < auth.codes.resendSeconds && sameFamily) acceptedAt.set(i, sameFamily.index);
    else if (mineAccepted.filter((x) => x.time > times[i] - 86400).length >= auth.codes.dailyCap && sameFamily) acceptedAt.set(i, sameFamily.index);
    else {
      accepted.push({ number: n, family, time: times[i], index: i });
      acceptedAt.set(i, i);
    }
    const purpose = { "code-login": "sign-in", forgot: "reset", register: "sign-up" }[kind];
    if (purpose === "sign-up" ? numbers.has(n) : !numbers.has(n)) return;
    const t = times[i];
    const previous = sends.filter((x) => x.number === n);
    const lastSend = previous[previous.length - 1];
    const last = lastSend ? lastSend.time : -Infinity;
    if (t - last === auth.codes.resendSeconds) fail(where, `step ${s.id}: a code request exactly codes.resendSeconds after the last send is left open; move it off the boundary`);
    if (previous.some((x) => t - x.time === 86400)) fail(where, `step ${s.id}: a code request exactly 24 hours after a send is left open; move it off the boundary`);
    if (t - last < auth.codes.resendSeconds) {
      if (n === mine && lastSend.purpose !== purpose) held.interval = true;
      return;
    }
    if (previous.filter((x) => x.time > t - 86400).length >= auth.codes.dailyCap) {
      if (n === mine) held.cap = true;
      return;
    }
    sends.push({ number: n, purpose, time: t });
  });
  for (const [n, count] of wrong) if (count >= auth.codes.failureBudget) fail(where, `number ${n} gets ${count} wrong codes; a case stays under codes.failureBudget (${auth.codes.failureBudget})`);
  const expected = sends.map(({ number, purpose }) => ({ number, purpose }));
  if (canonical(protocol.effects?.sms ?? (expected.length === 0 ? [] : null)) !== canonical(expected)) fail(where, `effects.sms is exactly the codes D109 sends: ${JSON.stringify(expected)} (D111)`);
  if (!required) return;
  for (const kind of ["login", "code-login", "forgot", "register", "code", "reset-code"]) {
    for (const via of ["json", "inertia"]) if (!seen.has(`${kind}-${via}`)) fail(where, `the phone enumeration case has no ${kind}-${via} pair for ${actorName} (D111)`);
  }
  if (!seen.has("register-repeat-json")) fail(where, `the phone enumeration case has no JSON sign-up pair that repeats the new number of an earlier sign-up pair for ${actorName} (D235)`);
  if (!seen.has("code-after-register-json")) fail(where, `the phone enumeration case has no JSON wrong-code pair right after a sign-up pair for ${actorName} (D234)`);
  for (const purpose of ["sign-in", "reset", "sign-up"]) {
    if (!expected.some((x) => x.purpose === purpose)) fail(where, `the phone enumeration case lets the sender record a ${purpose} code (D111)`);
  }
  for (const [id, kind] of visitKind) {
    if (kind === "login") continue;
    const covered = new Set((manifest.leaks ?? []).filter((l) => l.steps?.includes(id) && (!l.actors || l.actors.includes(actorName))).flatMap((l) => l.values ?? []));
    const missing = [mine, ...usedUnknown].filter((n) => !covered.has(n));
    if (missing.length > 0) fail(where, `step ${id}: the ${kind} page visit declares the numbers ${JSON.stringify(missing)} as leaks; a code or reset page never shows the number (D109 item 3, D111)`);
  }
  if (!held.interval) fail(where, `the phone enumeration case holds back a request for ${mine} within codes.resendSeconds of a send for another purpose (D111)`);
  if (!held.cap) fail(where, `the phone enumeration case holds back a request for ${mine} over codes.dailyCap (D111)`);
  const lastPair = Math.max(...twins.map((s) => index.get(s.id)));
  const loginOf = (s) => s.method === "POST" && pathOf(s.url) === auth.login.endpoint && s.sameAs === undefined;
  if (request.steps.slice(0, lastPair).some((s) => loginOf(s) && numberOf(s) === mine && s.body.values.password === actor.password)) fail(where, "the pairs run signed out, so no sign-in comes before the last pair (D106)");
  const registers = twins.filter((s) => kindAt(s) === "register" || ["register"].includes(visitKind.get(s.id)) || afterRegister.has(s.id) || (visitKind.get(s.id) === "code" && afterRegister.has(request.steps[index.get(s.id) - 1]?.id)));
  if (registers.length > 0) {
    const first = Math.min(...request.steps.map((s, i) => (kindAt(s) === "register" ? i : Infinity)));
    const last = Math.max(...registers.map((s) => index.get(s.id)));
    const ids = new Set(registers.flatMap((s) => [s.id, s.sameAs]));
    const home = request.steps[last + 1];
    const answer = home && answers.get(home.id);
    if (request.steps.slice(first, last + 1).some((s) => !ids.has(s.id)) || request.steps.slice(first, last + 2).some((s) => s.restart) || home?.at !== undefined) fail(where, "only sign-up pairs, the code pairs after them and their visits run between the first sign-up and the home visit, with no restart and no at (D107, D234)");
    const ok = home?.method === "GET" && pathOf(home.url) === auth.home && headerOf(home, "X-Inertia") === "true" && answer && (answer.status === 302 || answer.status === 303) && answer.location === auth.login.url;
    if (!ok) fail(where, `the step right after the last sign-up pair visits ${auth.home} and is sent to ${auth.login.url}: a sign-up never signs in (D107, D109)`);
  }
  const after = request.steps.slice(lastPair + 1).filter(loginOf);
  const failsWith = (s) => {
    const a = answers.get(s.id);
    return a && a.status === 422 && a.ignore === undefined && canonical(a.body) === canonical({ errors: { phone: [EN["auth.failed"]] } });
  };
  const tried = new Map(twins.filter((s) => kindAt(s) === "reset-code").map((s) => [s.body?.values?.password, "a reset-code pair"]));
  for (const s of twins) if (afterRegister.has(s.id) && !tried.has(s.body?.values?.password)) tried.set(s.body?.values?.password, "a code pair after a sign-up (D234)");
  for (const [password, by] of tried) {
    if (!after.some((s) => numberOf(s) === mine && s.body?.values?.password === password && failsWith(s))) fail(where, `the phone enumeration case signs in after the pairs with ${mine} and the password ${password} that ${by} tried, which fails with 422 auth.failed under phone (D111)`);
  }
  const ownAt = after.findIndex((s) => numberOf(s) === mine && s.body?.values?.password === actor.password);
  if (ownAt < 0) fail(where, "the phone enumeration case ends with a sign-in with the actor's number and own password, which still works (D111)");
  else if (after.slice(ownAt + 1).some(failsWith)) fail(where, "the closing sign-ins that must fail run before the actor's own sign-in (D111)");
  const row = protocol.effects?.db?.[input.resource?.table]?.find((r) => r[input.resource?.key] === actor.id);
  if (!row || row.phone !== mine || row.name !== actor.name || Object.keys(row).some((k) => !own || canonical(row[k]) !== canonical(own[k]))) {
    fail(where, `effects.db.${input.resource?.table} lists row ${actor.id} with ${actorName}'s name and phone, and every listed column as seeded (D111)`);
  }
  const listed = (protocol.effects?.db?.[input.resource?.table] ?? []).map((r) => r[input.resource?.key]);
  if (canonical([...listed].sort()) !== canonical([...seededKeys].sort())) fail(where, `effects.db.${input.resource?.table} lists exactly the seeded rows ${JSON.stringify(seededKeys)}: a phone sign-up adds no row before its code is entered (D109, D111)`);
  // D233 (D109 item 2): a code page visited before any request in this login session that could make one pending for its purpose redirects (303) to the form that asks for the number.
  const unrequested = [[auth.code.url, ["code-login", "register"], auth.codeLogin.url, "code page"], [auth.reset?.url, ["forgot"], auth.forgot?.url, "code reset page"]];
  const ownSession = (t) => !t.as && !t.anonymous && t.jarFrom === undefined;
  const sessionStart = (i) => {
    for (let j = i; j >= 0; j -= 1) if (request.steps[j].restart) return j;
    return 0;
  };
  for (const [url, kinds, to, name] of unrequested) {
    if (!url || !to) continue;
    const visits = request.steps.filter((s, i) => (s.method === "GET" || s.method === "HEAD") && trimSlash(pathOf(s.url)) === trimSlash(url) && ownSession(s) && !request.steps.slice(sessionStart(i), i).some((t) => ownSession(t) && kinds.includes(kindAt(t))));
    for (const step of visits) {
      const i = index.get(step.id);
      const answer = answers.get(step.id);
      const plain = step.method === "GET" && step.url === url && Object.keys(step).every((k) => ["id", "method", "url", "headers"].includes(k)) && canonical(step.headers ?? null) === canonical({ "X-Inertia": "true" });
      const live = request.steps.slice(0, i).some((t, j) => ownSession(t) && t.method !== "OPTIONS" && !request.steps.slice(j + 1, i + 1).some((u) => u.restart));
      const rules = Object.entries(answer?.headersLike ?? {});
      const robots = rules.length === 1 && rules[0][0].toLowerCase() === "x-robots-tag" && rules[0][1] === SECURITY_RULES["X-Robots-Tag"];
      const extra = Object.keys(answer ?? {}).filter((k) => !["id", "status", "location", "headersLike"].includes(k));
      if (!plain || !live || answer?.status !== 303 || answer.location !== to || !robots || extra.length > 0) fail(where, `step ${step.id}: a plain Inertia visit of the ${name} in a live login session before any request for its code redirects (303) to ${to} with exactly the robots rule pinned and no body, schema or other key (D109 item 2, D233) for ${actorName}`);
    }
    if (visits.filter((s) => !request.steps.slice(0, index.get(s.id)).some((t) => ownSession(t) && kindAt(t) !== undefined)).length === 0) fail(where, `the phone enumeration case visits the ${name} before any request (D233)`);
  }
  // D233: the reset page stays a redirect after a code login: a pending request is per purpose.
  if (!request.steps.some((s, i) => trimSlash(pathOf(s.url)) === trimSlash(auth.reset?.url) && s.method === "GET" && request.steps.slice(sessionStart(i), i).some((t) => ownSession(t) && ["code-login", "register"].includes(kindAt(t))) && !request.steps.slice(sessionStart(i), i).some((t) => ownSession(t) && kindAt(t) === "forgot"))) fail(where, "the phone enumeration case visits the code reset page after a code login and before any forgot submit (D233)");
}

/**
 * D76: replays a sign-in case (`input.auth`) as a small state machine and checks every expected
 * answer against it. See `case-input.schema.json#/$defs/auth` for the rules it models.
 */
const SIGNED_IN_CASES = ["access/two-factor-challenge"];
function lintAuth(where, manifest, input, request, actorName, actor, protocol) {
  const auth = input?.auth;
  if (input?.idleSession && manifest.subject !== "dashboard") fail(where, "input.json idleSession belongs to the dashboard case access/idle-session (D161)");
  if (!auth) {
    if (manifest.subject === "auth") fail(where, "an auth case declares auth in input.json");
    if (protocol.effects?.mail !== undefined) fail(where, "effects.mail is predicted only in a case that declares auth.register.linkMinutes (D158)");
    if (manifest.session !== undefined) fail(where, `session belongs to subject "auth" cases (D91)`);
    for (const step of request.steps) {
      if (step.deviceOf !== undefined || step.account !== undefined) fail(where, `step ${step.id}: deviceOf and account belong to subject "auth" cases with auth.rememberDevice (D172)`);
      if (step.jarFrom !== undefined && !input?.signOut) fail(where, `step ${step.id}: jarFrom belongs to subject "auth" cases (D135) and to cases with signOut (D162)`);
      if ((step.at !== undefined && !input?.media?.signed && !input?.detail?.cursorMinutes && !input?.palette?.cursorMinutes && !input?.idleSession) || step.factor !== undefined) {
        fail(where, `step ${step.id}: at and factor belong to subject "auth" cases (D91), at also to signed media (D134) and to cases with a cursor or idle lifetime (D161)`);
      }
    }
    return;
  }
  if (manifest.subject !== "auth") fail(where, "input.json auth belongs to subject \"auth\"");
  if (manifest.actors.length !== 1) fail(where, "an auth case runs exactly one actor (the request bodies carry its credentials)");
  if (!actor.password) fail(where, `actor ${actorName} has no password`);
  for (const problem of twoFactorResponseProblems({ recoveryCodes: actor.twoFactor?.recoveryCodes })) fail(where, `actor ${actorName}: ${problem}`);
  const answers = new Map(protocol.steps.map((s) => [s.id, s]));
  const times = stepTimes(where, manifest.clock, request);
  // A GET may be redirected with 302 or 303; a POST answered by an Inertia redirect is always 303 (D20).
  const redirectsTo = (step, answer, url) =>
    (answer.status === 303 || (answer.status === 302 && step.method === "GET")) && answer.location === url;
  const expect = (step, ok, rule) => {
    if (!ok) fail(where, `step ${step.id}: ${rule}, for ${actorName}`);
  };
  const ambiguous = (step, what) => fail(where, `step ${step.id}: ${what} is left open by D76; move the step off the boundary (D91)`);
  const exempt = new Set(auth.exempt ?? []);
  const signedInPages = [auth.home, auth.settings?.url, auth.challenge?.url];
  for (const [name, url] of [["forgot.url", auth.forgot?.url], ["reset.url", auth.reset?.url], ["register.url", auth.register?.url]]) {
    if (url !== undefined && (signedInPages.includes(url) || exempt.has(url) || url === auth.login.url)) fail(where, `auth.${name} ${url} is a guest page of its own, never the login page, home, the challenge, the settings or exempt (D106, D107)`);
  }
  if (auth.register) {
    const done = auth.register.done ?? auth.login.url;
    const declared = [auth.login.url, auth.forgot?.url, auth.reset?.url, auth.register.url];
    if (!declared.includes(done) || exempt.has(done)) {
      fail(where, `auth.register.done ${done} is a bare guest page, one of the declared auth pages, never home, the challenge, the settings or exempt (a sign-up never signs in, D107)`);
    }
  }
  const endsAt = auth.reset?.endsAt ?? "login";
  const phone = auth.identifier === "phone";
  const sameAccount = (values) => (phone ? typeof values.phone?.number === "string" && values.phone.number === actor.phone?.number : values.email === actor.email);
  if (phone) {
    if (!actor.phone?.number) fail(where, `actor ${actorName} has no phone, the account identifier of a phone case (D111)`);
    if (auth.register?.done !== undefined) fail(where, "a phone sign-up lands on the code page, so auth.register.done is not declared in a phone case (D109, D111)");
    for (const [name, url] of [["codeLogin.url", auth.codeLogin?.url], ["code.url", auth.code?.url]]) {
      const others = [auth.login.url, auth.forgot?.url, auth.reset?.url, auth.register?.url, name === "code.url" ? auth.codeLogin?.url : auth.code?.url];
      if (url !== undefined && (signedInPages.includes(url) || exempt.has(url) || others.includes(url))) fail(where, `auth.${name} ${url} is a guest page of its own (D111)`);
    }
  }

  let password = actor.password;
  let resetToken = actor.resetToken;
  // D158: recorded mail, in a case that declares auth.register.linkMinutes.
  const linkMinutes = auth.register?.linkMinutes;
  const mailing = linkMinutes !== undefined;
  const mails = protocol.effects?.mail;
  if (mails !== undefined && !mailing) fail(where, "effects.mail is predicted only in a case that declares auth.register.linkMinutes (D158)");
  if (mailing && mails === undefined) fail(where, "a case that declares auth.register.linkMinutes pins effects.mail, an empty list included (D158)");
  if (mailing && (phone || !auth.forgot || !auth.reset || (auth.reset.endsAt ?? "login") !== "login")) fail(where, "a mail case is an email case with auth.forgot and auth.reset ending at the login page (D158)");
  const mailsAt = new Map();
  for (const mail of mails ?? []) mailsAt.set(mail.step, [...(mailsAt.get(mail.step) ?? []), mail]);
  const predicted = new Set();
  // Captured links by name: {email, purpose, issued, name, password}; the latest sign-up link per email; consumed links.
  const links = new Map();
  const latestLink = new Map();
  const usedLinks = new Set();
  const openedLinks = new Set();
  const tokens = new Map();
  const pendingSignUps = new Map();
  const accounts = new Map();
  let account = null;
  const mailSeen = new Set();
  // D187: link submits refused only because they name a pending email (a live, unfinished sign-up).
  const pendingRefusals = new Set();
  // Passwords sent with refused link submits, per email; the purpose of a submit that just finished, for the next visit.
  const refusedPasswords = new Set();
  let justFinished = null;
  let justSignedUpInertia = false;
  let actorNamedByOtherLink = false;
  const PLACEHOLDER_ONLY = /^\{\{([a-z][a-zA-Z0-9]*)\}\}$/;
  // Only X-Forwarded-Host with a foreign host counts; a forged Host is a review item (D158).
  const forgedHost = (step) => /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(example|invalid|test)$/.test(headerOf(step, "X-Forwarded-Host") ?? "");
  const expectMails = (step, want) => {
    predicted.add(step.id);
    const got = mailsAt.get(step.id) ?? [];
    const same = got.length === want.length && got.every((m, k) => m.to === want[k].to && m.purpose === want[k].purpose && m.capture !== undefined);
    if (!same) fail(where, `step ${step.id}: effects.mail lists for this step exactly ${want.length === 0 ? "no mail" : want.map((m) => `a ${m.purpose} mail to ${m.to}, captured`).join(", ")} (D158)`);
    return got.map((m) => m.capture);
  };
  const linkLive = (step, link, time) => {
    // A reset link's lifetime is the application's; the case uses it at once (D158 "Not yet checked").
    if (link.purpose === "reset") return true;
    const age = time - link.issued;
    if (age === linkMinutes * 60) ambiguous(step, `a link exactly ${linkMinutes} minutes old`);
    return age < linkMinutes * 60;
  };
  let enrolled = Boolean(actor.twoFactor);
  let lastStep = actor.twoFactor?.lastStep ?? -1;
  // D155: the capture name of the confirmed server-generated setup; null while the factor is actor.json's.
  let enrolledUri = null;
  // D155: every captured setup: when and in which login session it was issued, and whether its cap ended it.
  const setupUris = new Map();
  let loginSession = 0;
  // The time step a successful confirm used, until a challenge accepts a code.
  let confirmStep = null;
  const setupLive = (step, uri, time) => {
    const setup = setupUris.get(uri);
    if (setup === undefined) return false;
    if (time - setup.issued === auth.lifetimeSeconds) ambiguous(step, `a setup exactly ${auth.lifetimeSeconds} s old`);
    return time - setup.issued < auth.lifetimeSeconds;
  };
  const everEnrolled = new Set();
  const setupSeen = new Set();
  const twoFactorSeen = new Set();
  const passwordSeen = new Set();
  const passwordChanges = [];
  const changeRefused = new Set();
  // D178: the declared login submit limit per email, failures only, cleared by a correct password.
  const loginFailures = new Map();
  const loginCleared = new Map();
  const loginSeen = new Set();
  const loginRefusals = new Map();
  let restartSinceFailure = false;
  const loginAmbiguous = (step, what) => fail(where, `step ${step.id}: ${what} is left open by D178; move the step off the boundary`);
  if (auth.loginThrottle && (auth.identifier === "phone" || request.steps.some((s) => s.sameAs !== undefined) || auth.register?.linkMinutes !== undefined)) fail(where, "auth.loginThrottle is declared only in an email case without sameAs pairs or recorded mail, which lift the limits (D106, D158, D178)");
  const loginLocked = (step, key, time) => {
    const limit = auth.loginThrottle;
    const all = loginFailures.get(key) ?? [];
    // Three limiters are common: a window that opens at the first failure (Laravel's), a sliding window over the last decaySeconds, and a bucket that gets one attempt back every decaySeconds / maxAttempts (GCRA). Cases stay where all three agree.
    let start = null;
    let count = 0;
    for (const at of all) {
      if (start === null || at >= start + limit.decaySeconds) {
        start = at;
        count = 0;
      }
      count += 1;
    }
    if (all.some((at) => at === time - limit.decaySeconds) || (start !== null && time === start + limit.decaySeconds)) loginAmbiguous(step, `a login ${limit.decaySeconds} s after a failure`);
    const fixed = start !== null && time < start + limit.decaySeconds && count >= limit.maxAttempts;
    const recent = all.filter((at) => at > time - limit.decaySeconds);
    const sliding = recent.length >= limit.maxAttempts;
    // GCRA in units of 1/maxAttempts s: each failure moves the full time by decaySeconds units; an attempt fits while the bucket would be full again within decaySeconds.
    const units = (seconds) => seconds * limit.maxAttempts;
    let full = 0;
    for (const at of all) full = Math.max(full, units(at)) + limit.decaySeconds;
    const bucketWait = Math.max(full, units(time)) + limit.decaySeconds - units(time) - units(limit.decaySeconds);
    const bucket = bucketWait > 0;
    if (fixed !== sliding || fixed !== bucket) loginAmbiguous(step, "a login limit that depends on how the limiter refills");
    if (!fixed) return false;
    // The remaining wait, when all three give the same one (D26: whole seconds, rounded up).
    const waits = [start + limit.decaySeconds - time, recent[recent.length - limit.maxAttempts] + limit.decaySeconds - time, Math.ceil(bucketWait / limit.maxAttempts)];
    return { wait: waits.every((w) => w === waits[0]) ? waits[0] : null };
  };
  let cappedUri = null;
  // D155: the setup the last pending one ended as, other than by its cap: its login session or its lifetime.
  let setupEnded = null;
  let refusedEnable = false;
  let refusedDisable = false;
  let enrolledAgain = false;
  const usedRecovery = new Set();
  let recoveryReplaced = false;
  let credentials = 0;
  let signedIn = (manifest.session ?? "actor") === "actor";
  let signedInSignIn = false;
  let rememberCookie = false;
  // D138: a remember-device token, bound to the credentials it was issued under.
  let device = null;
  const deviceSeen = new Set();
  // D172: whether a valid token was in the jar at each wrong-password login, for the device pair of sameAs.
  const wrongWithDevice = new Map();
  const remembers = auth.rememberDevice;
  const deviceValid = (step, time) => {
    if (device === null || device.revoked || device.credentials !== credentials) return false;
    const age = time - device.issued;
    if (age === remembers.maxDays * 86400) ambiguous(step, `a remember-device token exactly ${remembers.maxDays} days old`);
    return age < remembers.maxDays * 86400;
  };
  if (remembers && phone) fail(where, "a phone case does not declare rememberDevice; the code sign-in path is not modelled for it (D138)");
  if (auth.password && (remembers || phone || mailing)) fail(where, "auth.password is modelled in an email case without auth.rememberDevice and recorded mail (D236)");
  if (auth.password && ([auth.login.url, auth.home, auth.challenge?.url, auth.settings?.url, auth.forgot?.url, auth.reset?.url, auth.register?.url, ...exempt].includes(auth.password.url) || [auth.login.endpoint, auth.challenge?.endpoint, auth.settings?.endpoint, auth.forgot?.endpoint, auth.reset?.endpoint, auth.register?.endpoint].includes(auth.password.endpoint))) fail(where, "auth.password names a page and an endpoint of its own (D236)");
  let challenge = null;
  let pendingSetup = null;
  const failures = [];
  // D173: the submits on the latest challenge, by id: whether the challenge lived when each was sent and its failure count before it.
  let challengeSteps = new Map();
  // D173: the login session of the confirm that turned two-factor on.
  let confirmSession = null;
  let stepNow = null;
  const settingsPath = auth.settings ? (action) => `${auth.settings.endpoint}/${action}` : () => undefined;
  const openChallenge = (time, remember) => {
    challengeSteps = new Map();
    lastSignIn = null;
    challenge = { issued: time, failures: 0, credentials, remember };
    signedIn = false;
    pendingSetup = null;
  };
  // D191: the kind of the last successful second-factor check, which clears the failure count.
  let lastSuccessKind = null;
  // The failures before it no longer count (by order: steps may share a time).
  let clearedAt = 0;
  let clearedBefore = 0;
  let actorChanged = false;
  const jarChecks = new Set();
  let lastSignIn = null;
  const rotates = (step, answer, what) => {
    if (actorChanged) fail(where, `step ${step.id}: the previous sign-in has no page visit after it; the case visits a page after every sign-in so clearHistory is pinned (D135)`);
    if (answer.setCookies !== "strict") fail(where, `step ${step.id}: ${what} sets the session cookie, so the step pins setCookies: "strict" (D76 item 2, D135)`);
  };
  const live = (step, time) => {
    if (challenge === null || challenge.credentials !== credentials || challenge.failures >= auth.maxAttempts) return false;
    if (time - challenge.issued === auth.lifetimeSeconds) ambiguous(step, `a challenge exactly ${auth.lifetimeSeconds} s old`);
    return time - challenge.issued < auth.lifetimeSeconds;
  };
  // `pin`: the step's answer depends on the lock (a live challenge or a live setup).
  const throttled = (step, time, pin = false) => {
    if (failures.some((at) => at === time - auth.throttle.windowSeconds)) ambiguous(step, `a failure exactly ${auth.throttle.windowSeconds} s ago`);
    // D191 (the owner's answer to D76's open question): a successful check clears the count.
    const lockedFrom = (from) => failures.slice(from).filter((at) => at > time - auth.throttle.windowSeconds).length >= auth.throttle.maxFailures;
    const locked = lockedFrom(clearedAt);
    // Pinned when only the latest success keeps the actor unlocked.
    if (pin && !locked && lockedFrom(clearedBefore)) twoFactorSeen.add(`cleared-by-${lastSuccessKind}`);
    return locked;
  };
  const confined = () => signedIn && actor.twoFactorRequired === true && !enrolled;
  const checkFactor = (step, value, time) => {
    const problem = factorProblem(step, value, actor, time);
    if (problem) fail(where, `step ${step.id}: ${problem}`);
  };
  /** Verifies a submitted code; a TOTP code is accepted for t-1..t+1 after the last accepted step, a recovery code once. */
  const verify = (step, field, time) => {
    const factor = step.factor ?? { type: "wrong" };
    if (!enrolled || factor.type === "wrong") return false;
    if (factor.type === "recovery") {
      const ok = field === "recovery_code" && !recoveryReplaced && !usedRecovery.has(factor.index);
      if (ok) usedRecovery.add(factor.index);
      return ok;
    }
    const accepted = Math.floor(time / 30) + factor.offset;
    if ((factor.uri ?? null) !== enrolledUri) return false;
    const ok = field === "code" && Math.abs(factor.offset) <= 1 && accepted > lastStep;
    if (ok) lastStep = accepted;
    return ok;
  };

  // D158: sign-up, reset request, link page, link submit and the sign-in of a finished account; true when handled.
  const mailStep = (step, answer, path, inertia, values, time) => {
    if (justFinished !== null) {
      const page = step.method === "GET" && inertia && path === auth.home && !step.restart;
      if (page && !signedIn) {
        expect(step, redirectsTo(step, answer, auth.login.url), `the visit right after a link submit is signed out: redirect to ${auth.login.url} (D158)`);
        mailSeen.add(`signed-out-after-${justFinished}`);
      }
      justFinished = null;
    }
    if (justSignedUpInertia) {
      // D222: the visit right after an accepted Inertia sign-up is signed out.
      if (step.method === "GET" && inertia && path === auth.home && !step.restart && !signedIn) {
        expect(step, redirectsTo(step, answer, auth.login.url), `the visit right after an Inertia sign-up is signed out: redirect to ${auth.login.url} (D107, D222)`);
        mailSeen.add("signed-out-after-inertia-sign-up");
      }
      justSignedUpInertia = false;
    }
    const post = step.method === "POST";
    const json = !inertia && sendsXitekit(step);
    const linkName = PLACEHOLDER_ONLY.exec(step.url)?.[1];
    if (post && path === auth.register.endpoint) {
      if (signedIn || !(json || (inertia && !sendsXitekit(step)))) fail(where, `step ${step.id}: a sign-up of the mail case is a plain-JSON or an Inertia submit while signed out (D158, D222)`);
      const email = values.email;
      if (email === actor.email || accounts.has(email)) fail(where, `step ${step.id}: a sign-up for an email that has an account is account-enumeration's (D107); the mail case signs up new emails only (D158)`);
      if (typeof email !== "string" || !/^[^@\s]+@[^@\s]+\.[a-z]+$/.test(email)) fail(where, `step ${step.id}: a sign-up of the mail case sends a well-formed new email (D158)`);
      const accepted = typeof values.password === "string" && values.password !== "" && values.password === values.password_confirmation && typeof values.name === "string" && values.name.trim() !== "";
      if (!accepted) {
        if (inertia) {
          // D222: a refused Inertia sign-up goes back to the sign-up page and sends nothing.
          expect(step, redirectsTo(step, answer, auth.register.url), `a refused Inertia sign-up answers 303 to ${auth.register.url} (D107, D222)`);
          mailSeen.add("inertia-refused");
        } else expect(step, answer.status === 422 && answer.schema === VALIDATION_ERROR, "a refused sign-up answers 422 with validation errors (D107)");
        expectMails(step, []);
        return true;
      }
      if (inertia) {
        // D222: an Inertia sign-up sends the same link as a JSON one.
        expect(step, redirectsTo(step, answer, auth.register.done ?? auth.login.url), `an accepted Inertia sign-up answers 303 to ${auth.register.done ?? auth.login.url} (D107, D222)`);
        mailSeen.add("inertia-sign-up");
        justSignedUpInertia = true;
      } else expect(step, answer.status === 200 && answer.schema === AUTH_RESPONSE && answer.body?.message === EN["auth.register.sent"] && answer.body?.redirect === (auth.register.done ?? auth.login.url), "an accepted sign-up answers 200 with auth.register.sent and never signs in (D107)");
      const [name] = expectMails(step, [{ to: email, purpose: "sign-up" }]);
      if (name !== undefined) {
        links.set(name, { email, purpose: "sign-up", issued: time, name: values.name, password: values.password, host: forgedHost(step), inertia });
        latestLink.set(email, name);
      }
      pendingSignUps.set(email, [...(pendingSignUps.get(email) ?? []), values.password]);
      return true;
    }
    if (post && path === auth.forgot.endpoint) {
      if (signedIn || !json) fail(where, `step ${step.id}: a reset request of the mail case is a plain-JSON submit while signed out (D158)`);
      expect(step, answer.status === 200 && answer.schema === AUTH_RESPONSE && answer.body?.message === EN["auth.forgot.sent"] && answer.body?.redirect === auth.forgot.url, "every reset request answers 200 with auth.forgot.sent (D106)");
      if (values.email === actor.email) {
        if ([...links].some(([n, l]) => l.purpose === "reset" && !usedLinks.has(n))) fail(where, `step ${step.id}: a second reset link while one is outstanding is not modelled (D158)`);
        const [name] = expectMails(step, [{ to: actor.email, purpose: "reset" }]);
        if (name !== undefined) links.set(name, { email: actor.email, purpose: "reset", issued: time, host: forgedHost(step) });
      } else {
        expectMails(step, []);
        if (pendingSignUps.has(values.email) && !accounts.has(values.email)) mailSeen.add("forgot-pending-no-mail");
        if (accounts.has(values.email)) fail(where, `step ${step.id}: a reset of a finished sign-up is not modelled (D158)`);
      }
      return true;
    }
    if (linkName !== undefined && links.has(linkName)) {
      const link = links.get(linkName);
      if (step.method !== "GET" || !inertia || signedIn) fail(where, `step ${step.id}: a mail link is opened as an Inertia visit while signed out (D158)`);
      const live = !usedLinks.has(linkName) && linkLive(step, link, time) && (link.purpose === "reset" || latestLink.get(link.email) === linkName);
      if (!live) fail(where, `step ${step.id}: only a live link (unused, the latest of its email, inside auth.register.linkMinutes) is opened; a stale one is refused on submit (D158)`);
      const token = Object.entries(answer.capture ?? {}).find(([, from]) => from === "/props/schema/values/token")?.[0];
      expect(step, answer.status === 200 && answer.bodyValues?.["/props/schema/preset"] === "auth.reset" && answer.bodyValues?.["/props/schema/values/email"] === link.email && token !== undefined, `a mail link opens the auth.reset page with the link's email, its token captured from /props/schema/values/token (D158)`);
      expect(step, expectedHeader(answer, "Cache-Control") === "no-store" && expectedHeader(answer, "Referrer-Policy") === "no-referrer", "a mail link page carries a grant in its URL and a token in its values: Cache-Control: no-store and Referrer-Policy: no-referrer (D134, D158)");
      if (token !== undefined) tokens.set(token, linkName);
      openedLinks.add(linkName);
      return true;
    }
    const tokenName = PLACEHOLDER_ONLY.exec(values.token ?? "")?.[1];
    if (post && path === auth.reset.endpoint && tokenName === undefined && values.email !== actor.email) fail(where, `step ${step.id}: a literal reset token for another email is not modelled in the mail case (D158)`);
    if (post && path === auth.reset.endpoint && tokenName !== undefined) {
      if (!tokens.has(tokenName)) fail(where, `step ${step.id}: token {{${tokenName}}} is captured from a mail link page (D158)`);
      const linkName = tokens.get(tokenName);
      if (linkName === undefined) return true;
      const link = links.get(linkName);
      if (!json || signedIn) fail(where, `step ${step.id}: a link submit of the mail case is a plain-JSON submit while signed out (D158)`);
      const causes = [];
      if (usedLinks.has(linkName)) causes.push(link.purpose === "reset" ? "reset-used-twice" : link.inertia ? "inertia-used-twice" : "used-twice");
      if (link.purpose === "sign-up" && latestLink.get(link.email) !== linkName) causes.push("superseded");
      if (!linkLive(step, link, time)) causes.push("expired");
      if (values.email !== link.email) causes.push(values.email === actor.email ? "other-email-account" : accounts.has(values.email) ? "other-email-finished" : pendingSignUps.has(values.email) ? `other-email-${link.purpose === "reset" ? "reset" : "pending"}` : "other-email-unknown");
      const shaped = typeof values.password === "string" && values.password !== "" && values.password === values.password_confirmation;
      if (!shaped) fail(where, `step ${step.id}: a link submit sends a password and its confirmation, so only the link decides (D158)`);
      if (causes.length > 0) {
        expect(step, answer.status === 422 && answer.schema === VALIDATION_ERROR && answer.body?.errors?.email?.[0] === EN["auth.reset.invalid"], "a used, replaced, expired or other email's link is refused like a wrong reset token: 422 auth.reset.invalid under email (D106, D107)");
        if (causes.length === 1) mailSeen.add(causes[0]);
        if (causes.length === 1 && ["other-email-reset", "other-email-pending"].includes(causes[0])) pendingRefusals.add(step.id);
        if (causes.length === 1 && causes[0] === "other-email-account") actorNamedByOtherLink = true;
        refusedPasswords.add(`${values.email}\n${values.password}`);
        return true;
      }
      usedLinks.add(linkName);
      justFinished = link.purpose;
      if (link.host) mailSeen.add(`forged-host-${link.purpose}`);
      expect(step, answer.status === 200 && answer.schema === AUTH_RESPONSE && answer.body?.redirect === auth.login.url, "a link submit sets the password and ends at the login page, never signed in (D107, D158)");
      if (link.purpose === "sign-up") {
        accounts.set(link.email, { name: link.name, password: values.password, signUpPassword: link.password, inertia: link.inertia });
        mailSeen.add("finished");
        if (link.inertia) mailSeen.add("finished-inertia");
        if (time - link.issued >= linkMinutes * 60 - 120) mailSeen.add("finished-late");
      } else {
        password = values.password;
        resetToken = undefined;
        credentials += 1;
        if (device) device.revoked = "revoked-reset";
        actorNamedByOtherLink = false;
        mailSeen.add("reset-mail");
      }
      return true;
    }
    if (post && path === auth.login.endpoint && values.email !== actor.email) {
      if (signedIn || inertia) fail(where, `step ${step.id}: a sign-in of another email is a JSON submit while signed out (D158)`);
      const finished = accounts.get(values.email);
      if (finished && values.password === finished.password) {
        rotates(step, answer, "a correct password");
        expect(step, answer.status === 200 && answer.schema === AUTH_RESPONSE && answer.body?.redirect === auth.home, `a finished sign-up signs in with the password set on the link page: 200 with redirect ${auth.home} (D107, D158)`);
        signedIn = true;
        actorChanged = true;
        account = finished;
        lastSignIn = { id: step.id, kind: "password" };
        mailSeen.add("signed-in");
        return true;
      }
      expect(step, answer.status === 422 && answer.body?.errors?.email?.[0] === EN["auth.failed"], "a pending sign-up, a sign-up password and a wrong password answer 422 auth.failed under email (D107)");
      const pendingPasswords = pendingSignUps.get(values.email) ?? [];
      const latest = links.get(latestLink.get(values.email));
      if (!finished && latest !== undefined && pendingPasswords.includes(values.password)) {
        // One cause each: the latest link live and unopened, live and opened, or expired; a replaced sign-up's password.
        const name = latestLink.get(values.email);
        if (latest.password !== values.password) mailSeen.add("replaced-password-refused");
        else if (!linkLive(step, latest, time)) mailSeen.add("expired-still-pending");
        else mailSeen.add(openedLinks.has(name) ? "opened-still-pending" : latest.inertia ? "inertia-pending-refused" : "pending-refused");
      }
      if (finished && values.password !== finished.password && values.password !== finished.signUpPassword && pendingPasswords.includes(values.password)) mailSeen.add("replaced-password-after-finish");
      if (finished && values.password === finished.signUpPassword) mailSeen.add(finished.inertia ? "inertia-sign-up-password-inactive" : "sign-up-password-inactive");
      if (refusedPasswords.has(`${values.email}\n${values.password}`) && values.password !== finished?.password) mailSeen.add(finished ? "refused-not-set-finished" : !latest || linkLive(step, latest, time) ? "refused-not-set" : "refused-not-set-expired");
      return true;
    }
    if (post && [auth.register.endpoint, auth.forgot.endpoint, auth.reset.endpoint].includes(path)) return false;
    expectMails(step, []);
    return false;
  };

  request.steps.forEach((step, i) => {
    const answer = answers.get(step.id);
    const time = times[i];
    stepNow = step.id;
    if (step.restart) {
      restartSinceFailure = true;
      if (device) device.restarted = true;
      if (actorChanged) fail(where, `step ${step.id}: restart before a page visit after the sign-in; the case visits a page after every sign-in (D135)`);
      lastSignIn = null;
      signedIn = rememberCookie;
      actorChanged = signedIn;
      if (!signedIn) account = null;
      challenge = null;
      if (pendingSetup?.uri !== undefined) setupEnded = { uri: pendingSetup.uri, why: time - pendingSetup.issued < auth.lifetimeSeconds ? "session" : "lifetime" };
      pendingSetup = null;
      loginSession += 1;
      refusedEnable = false;
      cappedUri = null;
    }
    if (!answer) return;
    const path = pathOf(step.url);
    const inertia = headerOf(step, "X-Inertia") === "true";
    const values = step.body?.values ?? {};
    if (step.deviceOf !== undefined && (step.method !== "POST" || path !== auth.login.endpoint)) fail(where, `step ${step.id}: deviceOf is only on a login submit (D172)`);
    if (step.account !== undefined) {
      // D172: a change of the account between two browser sessions, made through the application's own path.
      if (!remembers || phone || mailing) fail(where, `step ${step.id}: account belongs to an email case that declares auth.rememberDevice and no mail (D172)`);
      if (!step.restart || step.method !== "POST" || path !== auth.login.endpoint || step.deviceOf !== undefined || step.sameAs !== undefined) fail(where, `step ${step.id}: an account change comes with restart on a login submit, without deviceOf or sameAs, so the change is made between browser sessions and the login alone shows its effect (D172)`);
      if (rememberCookie) fail(where, `step ${step.id}: an account change after a remember-me sign-in is not modelled; sign in without remember before it (D172)`);
      if (!enrolled) fail(where, `step ${step.id}: an account change is modelled for an actor with two-factor only, where the token decides the challenge (D172)`);
      // The token skipped the challenge twice, each time from a new browser session, so it is neither single-use nor a session cookie.
      const before = device !== null && deviceValid(step, time) && (device.skips ?? 0) >= 2;
      if (step.account.change === "password") {
        const next = step.account.password;
        if (typeof next !== "string" || next === "" || next === password || next === actor.password) fail(where, `step ${step.id}: a password change sets a new non-empty password (D172)`);
        password = next;
        credentials += 1;
        if (device) Object.assign(device, { revoked: "revoked-password-change", proven: before });
      } else if (step.account.change === "other-sessions") {
        if (device) Object.assign(device, { revoked: "revoked-other-sessions", proven: before });
      } else {
        fail(where, `step ${step.id}: account.change is "password" or "other-sessions" (D172)`);
      }
    }
    if (values.remember_device !== undefined && (!remembers || step.method !== "POST" || path !== auth.challenge.endpoint || typeof values.remember_device !== "boolean")) fail(where, `step ${step.id}: remember_device is a boolean on the challenge, only in a case that declares auth.rememberDevice (D76 item 5, D138)`);
    const challengeSubmit = step.method === "POST" && path === auth.challenge?.endpoint;
    if (answer.rememberDevice !== undefined && (!remembers || !challengeSubmit)) fail(where, `step ${step.id}: rememberDevice is pinned only on challenge submits of a case that declares auth.rememberDevice (D138)`);
    // D138: a refused submit never remembers the device, whatever the box says.
    const deviceNone = (why) => {
      if (!remembers) return;
      expect(step, answer.rememberDevice === "none", `${why} pins rememberDevice "none" (D76 item 5, D138)`);
      if (values.remember_device === true) deviceSeen.add("refused");
    };
    // D173: a challenge submit with the cookies from before an earlier step of the same challenge is answered from the server's own count.
    const replayedChallenge = step.jarFrom !== undefined && step.method === "POST" && path === auth.challenge.endpoint;
    if (replayedChallenge) {
      // D76 does not say whether a failed code rotates the guest session, so a replay is modelled only after the cap, where both answers are a refusal.
      const named = challengeSteps.get(step.jarFrom);
      const capped = challenge !== null && challenge.failures >= auth.maxAttempts;
      if (!named || !named.alive || named.failures >= auth.maxAttempts || !capped) fail(where, `step ${step.id}: a challenge submit with jarFrom comes after the challenge's cap and names an earlier submit on it sent while it lived, below the cap (D173)`);
      if (inertia) fail(where, `step ${step.id}: a challenge submit with jarFrom is a plain-JSON submit (D173)`);
      const f = step.factor;
      const accepted = f?.type === "totp" ? Math.floor(time / 30) + f.offset : null;
      if (f?.type !== "totp" || Math.abs(f.offset) > 1 || (f.uri ?? null) !== enrolledUri || accepted <= lastStep || values.code === undefined || values.code === "") fail(where, `step ${step.id}: a replayed challenge submit sends a code that would be valid on a live challenge, so only the server's count refuses it (D173)`);
      else if (named && named.alive && named.failures < auth.maxAttempts && capped) twoFactorSeen.add("replayed-session-capped");
    }
    if (step.jarFrom !== undefined && !replayedChallenge) {
      if (!signedIn || lastSignIn?.id !== step.jarFrom) fail(where, `step ${step.id}: jarFrom names the sign-in step that signed the actor in, while it is still signed in on that session (D135)`);
      if (step.method !== "GET" || !inertia || path !== auth.home) fail(where, `step ${step.id}: a jarFrom step is an Inertia visit of ${auth.home} (D135)`);
      expect(step, redirectsTo(step, answer, auth.login.url), `the cookies from before the sign-in are signed out: the session id changed at sign-in, so the visit redirects to ${auth.login.url} (D76 item 2, D135)`);
      if (lastSignIn) jarChecks.add(lastSignIn.kind);
      return;
    }
    if (actorChanged && answer.document === true) fail(where, `step ${step.id}: the first page after a sign-in is pinned as an Inertia visit, not a full page load (D135)`);
    if (mailing && mailStep(step, answer, path, inertia, values, time)) return;
    // D111: a phone code (code page, reset by code) is a first factor the server issued, never a TOTP.
    const phoneCode = phone && step.method === "POST" && [auth.code?.endpoint, auth.reset?.endpoint].includes(path.replace(/(.)\/+$/, "$1"));
    if (phoneCode && step.factor !== undefined) fail(where, `step ${step.id}: a phone code is not a second factor; it carries no \`factor\` (D111)`);
    const filled = phoneCode ? [] : ["code", "recovery_code"].filter((name) => typeof values[name] === "string" && values[name] !== "");
    if (filled.length > 0 && step.factor === undefined) fail(where, `step ${step.id}: submits a second-factor code without \`factor\``);
    if (filled.length === 0 && step.factor !== undefined) fail(where, `step ${step.id}: declares \`factor\` but submits no code`);
    if (filled.length === 2) fail(where, `step ${step.id}: submits both code and recovery_code; D76 leaves how such a submit counts open, so cases do not send it (D91)`);
    const codeSubmit = step.method === "POST" && (path === auth.challenge.endpoint || path === settingsPath("confirm"));
    if (codeSubmit && filled.length === 0) fail(where, `step ${step.id}: submits no code; D76 leaves how such a submit counts open, so cases do not send it (D91)`);
    const field = filled[0] ?? "code";
    if (filled.length === 1) checkFactor(step, values[field], time);
    if (step.factor?.uri !== undefined && !setupUris.has(step.factor.uri)) fail(where, `step ${step.id}: factor.uri ${step.factor.uri} is captured from /setup/otpauthUri of an earlier enable answer (D155)`);

    if (step.method === "POST" && path === auth.login.endpoint) {
      const correct = sameAccount(values) && values.password === password;
      if (auth.loginThrottle) {
        const limit = auth.loginThrottle;
        const key = String(values.email ?? "").toLowerCase();
        if (values.password === password && values.email !== actor.email && key === String(actor.email).toLowerCase()) loginAmbiguous(step, "the correct password with the email in other letter case (whether it signs in)");
        const lock = loginLocked(step, key, time);
        if (lock) {
          loginRefusals.set(key, [...(loginRefusals.get(key) ?? []), time]);
          deviceNone("a login refused by the limit");
          // A refused attempt is not a failure: it neither counts nor clears (D26, D178).
          const retry = lock.wait === null ? pinsRetryAfter(answer) : expectedHeader(answer, "Retry-After") === String(lock.wait);
          const ok = inertia ? redirectsTo(step, answer, auth.login.url) && expectedHeader(answer, "Retry-After") === null : answer.status === 429 && retry && answer.body === undefined && answer.schema === undefined;
          expect(step, ok, `${limit.maxAttempts} failed logins for ${key} within ${limit.decaySeconds} s: every login of that email is refused, ${inertia ? `303 to ${auth.login.url} pinning "Retry-After": null` : `429 {message} pinning ${lock.wait === null ? `headersLike {"Retry-After": ${JSON.stringify(RETRY_AFTER_LIKE)}}` : `"Retry-After": "${lock.wait}"`}`}, a correct password included (D26, D178)`);
          if (inertia) {
            const next = request.steps[i + 1];
            const visit = next && answers.get(next.id);
            const shows = next?.method === "GET" && pathOf(next.url) === auth.login.url && headerOf(next, "X-Inertia") === "true" && visit?.status === 200 && (visit.has ?? []).includes("/props/errors/email");
            expect(step, shows, `a refused Inertia login is followed by the visit of ${auth.login.url} that shows the message under email (has /props/errors/email; D26, D27, D178)`);
            loginSeen.add("locked-inertia");
          } else if (correct && restartSinceFailure) loginSeen.add("locked-correct");
          return;
        }
        if (correct) {
          if ((loginFailures.get(key) ?? []).length >= limit.maxAttempts) loginSeen.add("decayed");
          // A refusal inside the last window would have locked the email again had refusals counted or restarted the lock.
          if ((loginRefusals.get(key) ?? []).some((at) => at > (loginFailures.get(key) ?? []).at(-1) && time < at + limit.decaySeconds)) loginSeen.add("refused-not-counted");
          loginCleared.set(key, [...(loginCleared.get(key) ?? []), ...(loginFailures.get(key) ?? [])]);
          loginFailures.set(key, []);
        } else {
          loginFailures.set(key, [...(loginFailures.get(key) ?? []), time]);
          restartSinceFailure = false;
          if (values.email !== actor.email && key === String(actor.email).toLowerCase()) loginSeen.add("other-case");
          const before = (loginCleared.get(key) ?? []).filter((at) => at > time - limit.decaySeconds).length;
          if (before + loginFailures.get(key).length > limit.maxAttempts) loginSeen.add("cleared");
        }
      }
      if (step.deviceOf !== undefined) {
        const owner = caseActors[step.deviceOf];
        if (!remembers || !correct || !enrolled || step.sameAs !== undefined) fail(where, `step ${step.id}: deviceOf is on a login with the actor's correct password, in a case that declares auth.rememberDevice, while the actor has two-factor, so only the token decides the challenge (D172)`);
        if (!owner || manifest.actors.includes(step.deviceOf)) fail(where, `step ${step.id}: deviceOf ${step.deviceOf} names an actor of actor.json that the case does not run (D172)`);
        else if (!owner.password || !owner.twoFactor?.secret || owner.email === actor.email || owner.id === actor.id) fail(where, `step ${step.id}: deviceOf ${step.deviceOf} is another account with a password and a two-factor secret, so the runner can earn its token (D172)`);
      }
      if (!correct) {
        const presented = remembers && deviceValid(step, time);
        wrongWithDevice.set(step.id, { presented, never: device === null });
        if (step.sameAs !== undefined && isDevicePair(step, request.steps, input)) {
          const twin = wrongWithDevice.get(step.sameAs);
          if (device === null || !twin || !twin.never) fail(where, `step ${step.id}: a device pair sends the wrong password with a remember-device token in the jar, and its twin ${step.sameAs} the same before any token was issued (D172)`);
          else deviceSeen.add(presented ? "wrong-password-alike" : device.revoked !== undefined && time - device.issued < remembers.maxDays * 86400 ? "wrong-password-alike-revoked" : "wrong-password-alike-ended");
        }
        if (presented) deviceSeen.add("wrong-password");
        expect(step, inertia ? redirectsTo(step, answer, auth.login.url) : answer.status === 422, `a wrong password answers ${inertia ? `303 to ${auth.login.url}` : "422"}, never the challenge (D20, D76)`);
        return;
      }
      rotates(step, answer, "a correct password");
      // D158: a link refused for the actor's email left the actor's own password working.
      if (mailing && actorNamedByOtherLink) mailSeen.add("actor-kept");
      if (step.deviceOf !== undefined) {
        // D172: a token issued to another actor never skips this actor's challenge.
        // The actor's own token is not presented on this step; one still valid on the server shows the token is checked against the actor, not against "this actor has a remembered device".
        deviceSeen.add(deviceValid(step, time) ? "other-actor-own-valid" : "other-actor");
        // A revocation counts only for skips right before the change: a login in between could be what ended the token.
        if (device !== null) device.skips = 0;
        openChallenge(time, values.remember === true);
        const ok = inertia ? redirectsTo(step, answer, auth.challenge.url) : answer.status === 200 && answer.schema === AUTH_RESPONSE && answer.body?.redirect === auth.challenge.url;
        expect(step, ok, `another actor's remember-device token with this actor's correct password opens the challenge: ${inertia ? `303 to ${auth.challenge.url}` : `200 with redirect ${auth.challenge.url}`} (D76 item 5, D172)`);
      } else if (enrolled && deviceValid(step, time)) {
        if (throttled(step, time)) ambiguous(step, "a remembered device while the actor is locked");
        // D76 item 5: a valid token, checked only after the password, skips only the challenge.
        challenge = null;
        pendingSetup = null;
        signedIn = true;
        actorChanged = true;
        lastSignIn = { id: step.id, kind: "device" };
        rememberCookie = values.remember === true;
        if (device.restarted) deviceSeen.add("skipped");
        device.skipped = true;
        if (step.restart) device.skips = (device.skips ?? 0) + 1;
        const ok = inertia ? redirectsTo(step, answer, auth.home) : answer.status === 200 && answer.schema === AUTH_RESPONSE && answer.body?.redirect === auth.home;
        expect(step, ok, `a correct password with a valid remember-device token skips only the challenge: ${inertia ? `303 to ${auth.home}` : `200 with redirect ${auth.home}`} (D76 item 5, D138)`);
      } else if (enrolled) {
        if (remembers && device !== null) {
          // D155: a disable revocation counts only for a device that skipped the challenge and is still inside its lifetime.
          const proven =
            device.revoked === "revoked-password-change" || device.revoked === "revoked-other-sessions"
              ? device.proven === true && time - device.issued < remembers.maxDays * 86400
              : device.revoked !== "revoked-disable" || (device.skipped === true && time - device.issued < remembers.maxDays * 86400);
          deviceSeen.add(proven ? device.revoked ?? "expired" : "revoked-unproven");
          device.skips = 0;
        }
        if (refusedDisable) setupSeen.add("refused-disable-kept");
        openChallenge(time, values.remember === true);
        const ok = inertia ? redirectsTo(step, answer, auth.challenge.url) : answer.status === 200 && answer.schema === AUTH_RESPONSE && answer.body?.redirect === auth.challenge.url;
        expect(step, ok, `a correct password of an actor with two-factor opens the challenge: ${inertia ? `303 to ${auth.challenge.url}` : `200 ${AUTH_RESPONSE} with redirect ${auth.challenge.url}`}, whether or not the actor is throttled (D76 item 2)`);
      } else {
        if (enrolledAgain) setupSeen.add("no-challenge-after-disable");
        signedIn = true;
        actorChanged = true;
        lastSignIn = { id: step.id, kind: "password" };
        rememberCookie = values.remember === true;
        const target = inertia ? answer.location : answer.body?.redirect;
        expect(step, (inertia ? answer.status === 303 : answer.status === 200) && target !== auth.challenge.url && target !== auth.login.url, "a correct password of an actor without two-factor signs in");
      }
      return;
    }

    if (step.method === "GET" && path === auth.challenge.url) {
      if (live(step, time)) {
        expect(step, answer.status === 200, "the challenge page shows while the challenge lives (D76 item 2)");
        // D173: the first load of the challenge page is a full HTML document, as cacheable as any other answer of the challenge.
        if (!inertia) {
          expect(step, answer.document === true, "a challenge page visit without X-Inertia is a full page load, pinned document: true (D173)");
          twoFactorSeen.add("challenge-document");
        }
      } else {
        challenge = null;
        expect(step, redirectsTo(step, answer, auth.login.url), `without a live challenge the challenge page redirects to ${auth.login.url} (D76 item 2)`);
      }
      return;
    }

    if (step.method === "POST" && path === auth.challenge.endpoint) {
      const alive = live(step, time);
      const locked = throttled(step, time, alive);
      if (challenge !== null) challengeSteps.set(step.id, { alive, failures: challenge.failures });
      if (!alive) {
        deviceNone("a submit on a dead challenge");
        if (locked) ambiguous(step, "a dead challenge while the actor is locked (422 or 429)");
        challenge = null;
        expect(step, inertia ? redirectsTo(step, answer, auth.login.url) : answer.status === 422 && answer.schema === VALIDATION_ERROR && answer.body?.errors?.code !== undefined, `an expired, exhausted or invalidated challenge answers ${inertia ? `303 to ${auth.login.url}` : "422 under code"}, whatever the code (D76 item 2)`);
        return;
      }
      if (locked) {
        deviceNone("a submit refused by the lock");
        // A check refused by the lock is not a failure: it neither counts nor extends the window (D91).
        const ok = inertia ? redirectsTo(step, answer, auth.challenge.url) && expectedHeader(answer, "Retry-After") === null : answer.status === 429 && pinsRetryAfter(answer);
        expect(step, ok, `the actor has ${auth.throttle.maxFailures} failed codes within ${auth.throttle.windowSeconds} s: every second-factor check is refused, ${inertia ? `303 to ${auth.challenge.url} pinning "Retry-After": null` : `429 pinning headersLike {"Retry-After": ${JSON.stringify(RETRY_AFTER_LIKE)}}`}, a valid code included (D76 item 2, D26, D173)`);
        if (!inertia) twoFactorSeen.add("locked-retry-after");
        if (inertia) {
          const next = request.steps[i + 1];
          const visit = next && answers.get(next.id);
          const isVisit = next?.method === "GET" && next.url === auth.challenge.url && headerOf(next, "X-Inertia") === "true";
          const hasEmail = visit?.body?.props?.errors?.email !== undefined || (visit?.has ?? []).includes("/props/errors/email");
          expect(step, isVisit && visit?.status === 200 && hasEmail, `the next step is the Inertia visit of ${auth.challenge.url} that carries the message under email (D76 item 2, D27)`);
        }
        return;
      }
      const valid = verify(step, field, time);
      if (step.factor?.uri !== undefined) {
        const uri = step.factor.uri;
        const replay = !valid && uri === enrolledUri && field === "code" && Math.floor(time / 30) + step.factor.offset === confirmStep;
        if (valid) setupSeen.add("challenge-setup-secret");
        else if (replay) setupSeen.add("challenge-replayed-step");
        else if (uri !== enrolledUri) setupSeen.add(everEnrolled.has(uri) ? "challenge-disabled-secret" : "challenge-other-setup");
      }
      if (valid) {
        rotates(step, answer, "a valid code");
        confirmStep = null;
        lastSuccessKind = "sign-in";
        clearedBefore = clearedAt;
        clearedAt = failures.length;
        signedIn = true;
        actorChanged = true;
        lastSignIn = { id: step.id, kind: "code" };
        rememberCookie = challenge.remember;
        challenge = null;
        if (remembers) {
          const issue = values.remember_device === true && step.factor?.type === "totp";
          if (issue) device = { credentials, issued: time, restarted: false };
          deviceSeen.add(issue ? "issued" : values.remember_device === true ? "recovery" : "plain");
          expect(step, answer.rememberDevice === (issue ? "issued" : "none"), `a valid ${step.factor?.type === "recovery" ? "recovery code" : "code"} ${values.remember_device === true ? "with" : "without"} remember_device pins rememberDevice "${issue ? "issued" : "none"}"${values.remember_device === true && !issue ? " (never after a recovery code)" : ""} (D76 item 5, D138)`);
        }
        expect(step, inertia ? redirectsTo(step, answer, auth.home) : answer.status === 200 && answer.schema === AUTH_RESPONSE && answer.body?.redirect === auth.home, `a valid code signs in: ${inertia ? `303 to ${auth.home}` : `200 with redirect ${auth.home}`} (D76 item 2)`);
      } else {
        deviceNone("a wrong code");
        challenge.failures += 1;
        failures.push(time);
        expect(step, inertia ? redirectsTo(step, answer, auth.challenge.url) : answer.status === 422 && answer.schema === VALIDATION_ERROR && answer.body?.errors?.[field] !== undefined, `a wrong, reused or out-of-window code answers ${inertia ? `303 to ${auth.challenge.url}` : `422 under ${field}`} (D76 items 2, 6)`);
      }
      return;
    }

    // D236: a password change is an actor change (docs/security.md §1): the actor stays signed in and the first page after it pins clearHistory.
    if (auth.password && step.method === "POST" && path === auth.password.endpoint) {
      const keys = Object.keys(values).sort().join();
      if (!signedIn || confined() || !inertia || keys !== "current_password,password,password_confirmation" || step.sameAs !== undefined || step.deviceOf !== undefined || step.account !== undefined) {
        fail(where, `step ${step.id}: a password change is an Inertia submit of exactly current_password, password and password_confirmation by a signed-in actor (D236)`);
        return;
      }
      const fresh = typeof values.password === "string" && values.password !== "" && values.password === values.password_confirmation;
      if (fresh && values.password === password) ambiguous(step, "a new password equal to the current one");
      const ok = values.current_password === password && fresh && values.password !== password;
      if (!ok) {
        expect(step, answer.status === 303 && answer.location === auth.password.url, `a refused password change answers 303 to ${auth.password.url} (D20)`);
        if (fresh && values.password !== password && values.current_password !== password) {
          // A refusal for the current password alone: its next visit shows the error under current_password, and its password never signs in.
          const next = request.steps[i + 1];
          const visit = next && answers.get(next.id);
          const shows = next?.method === "GET" && pathOf(next.url) === auth.password.url && headerOf(next, "X-Inertia") === "true" && visit?.status === 200 && (visit.has ?? []).includes("/props/errors/current_password");
          if (!shows) fail(where, `step ${step.id}: a password change with a wrong current password is followed by the Inertia visit of ${auth.password.url} with has /props/errors/current_password (D236)`);
          changeRefused.add(values.password);
          passwordSeen.add("refused-wrong-current");
        }
        return;
      }
      if (actorChanged) fail(where, `step ${step.id}: a password change before a page visit after the sign-in; the case visits a page after every sign-in (D135)`);
      if (rememberCookie || enrolled || pendingSetup !== null || actor.twoFactorRequired === true) fail(where, `step ${step.id}: a password change after a remember-me sign-in or with two-factor is not modelled (D236)`);
      expect(step, answer.status === 303 && answer.location === auth.password.url, `a password change answers 303 to ${auth.password.url} and keeps the actor signed in (D236)`);
      passwordSeen.add("changed");
      passwordChanges.push({ index: i, from: password, to: values.password });
      password = values.password;
      credentials += 1;
      lastSignIn = null;
      actorChanged = true;
      return;
    }
    if (auth.reset && step.method === "POST" && path === auth.reset.endpoint) {
      const ok = resetToken !== undefined && values.token === resetToken && values.email === actor.email && typeof values.password === "string" && values.password !== "" && values.password === values.password_confirmation;
      if (!ok) {
        expect(step, inertia ? redirectsTo(step, answer, auth.reset.url) : answer.status === 422, "a refused password reset answers like a failed form (D20)");
        return;
      }
      if (actorChanged) fail(where, `step ${step.id}: a password reset before a page visit after the sign-in; the case visits a page after every sign-in (D135)`);
      lastSignIn = null;
      password = values.password;
      resetToken = undefined;
      credentials += 1;
      pendingSetup = null;
      rememberCookie = false;
      if (device) device.revoked = "revoked-reset";
      signedIn = false;
      const to = endsAt === "challenge" && enrolled ? auth.challenge.url : auth.login.url;
      if (to === auth.challenge.url) openChallenge(time, false);
      const target = inertia ? answer.location : answer.body?.redirect;
      expect(step, (inertia ? answer.status === 303 : answer.status === 200) && target === to, `a password reset ends at ${to} (auth.reset.endsAt), never signed in (D76 item 2)`);
      return;
    }

    const action = SETTINGS_ACTIONS.find((name) => step.method === "POST" && path === settingsPath(name));
    if (action) {
      if (!signedIn) {
        fail(where, `step ${step.id}: a settings action while signed out (or with only a pending challenge) is outside what D91 models; sign in first`);
        return;
      }
      if (inertia || !sendsXitekit(step)) {
        expect(step, answer.status === 400, "a two-factor settings action is plain JSON only: 400 with X-Inertia or without X-Xitekit (D76 item 3, D24)");
        return;
      }
      if (action === "confirm" && enrolled) {
        expect(step, answer.status === 403 || answer.status === 409, "confirm while two-factor is on answers 403 (not offered) or 409 (no pending setup) (D76 item 3)");
        return;
      }
      const offered = enrolled ? { "recovery-codes": true, disable: actor.twoFactorRequired !== true } : { enable: true, confirm: true };
      if (!offered[action]) {
        expect(step, answer.status === 403, `${action} is not offered now (status ${enrolled ? "enabled" : "disabled"}${actor.twoFactorRequired ? ", two-factor required" : ""}), so it is refused with 403 (D76 item 3)`);
        return;
      }
      if (action === "confirm") {
        if (pendingSetup !== null && time - pendingSetup.issued === auth.lifetimeSeconds) ambiguous(step, `a pending setup exactly ${auth.lifetimeSeconds} s old`);
        if (pendingSetup !== null && time - pendingSetup.issued > auth.lifetimeSeconds) {
          if (pendingSetup.uri !== undefined) setupEnded = { uri: pendingSetup.uri, why: "lifetime" };
          pendingSetup = null;
        }
        if (pendingSetup === null) {
          if (throttled(step, time)) ambiguous(step, "a confirm without a live setup while the actor is locked (409 or 429)");
          expect(step, answer.status === 409, "confirm without a live pending setup answers 409 (D76 item 3)");
          const uri = step.factor?.uri;
          if (uri !== undefined && uri === cappedUri && setupLive(step, uri, time)) {
            setupSeen.add("capped-valid-code");
            // D173: the cap counts another live setup's codes as failures of the pending one.
            if (setupUris.get(uri).cappedByOther) twoFactorSeen.add("capped-by-other-setup");
          }
          if (uri !== undefined && uri === setupEnded?.uri && (setupEnded.why === "lifetime" || setupLive(step, uri, time))) setupSeen.add(setupEnded.why === "session" ? "setup-other-session" : "setup-expired");
          if (refusedEnable) setupSeen.add("refused-enable-no-setup");
        } else if (throttled(step, time, true)) {
          expect(step, answer.status === 429 && pinsRetryAfter(answer), `a throttled confirm answers 429 pinning headersLike {"Retry-After": ${JSON.stringify(RETRY_AFTER_LIKE)}} (D76 item 2, D173)`);
          if (step.factor?.uri !== undefined && step.factor.uri === pendingSetup.uri) setupSeen.add("throttled-valid-code");
        } else if (step.factor?.uri !== undefined && step.factor.uri === pendingSetup.uri && field === "code") {
          // D155: the runner computed the code from the pending setup's own secret.
          expect(step, answer.status === 200 && answer.schema === TWO_FACTOR_RESPONSE && answer.body?.recoveryCodes !== undefined && (answer.ignore ?? []).includes("/recoveryCodes") && expectedHeader(answer, "Cache-Control") === "no-store", `a confirm with a code of the pending secret answers 200 ${TWO_FACTOR_RESPONSE} with recoveryCodes (ignored) and Cache-Control: no-store, and turns two-factor on (D76 item 3, D155)`);
          enrolled = true;
          enrolledUri = pendingSetup.uri;
          everEnrolled.add(enrolledUri);
          // D76 item 3: a new confirm revokes remembered devices too; the first cause stays recorded.
          if (device && !device.revoked) device.revoked = "revoked-confirm";
          lastStep = Math.floor(time / 30) + step.factor.offset;
          confirmStep = lastStep;
          if (step.factor.offset !== 0) twoFactorSeen.add(step.factor.offset < 0 ? "confirm-step-before" : "confirm-step-after");
          // D191: a successful confirm clears the failure count, as a sign-in does.
          lastSuccessKind = "confirm";
          clearedBefore = clearedAt;
          clearedAt = failures.length;
          confirmSession = loginSession;
          recoveryReplaced = true;
          if (pendingSetup.survived) setupSeen.add("refused-enable-kept-setup");
          setupSeen.add(enrolledAgain ? "re-enabled" : "confirmed");
          pendingSetup = null;
        } else {
          // A setup replaced in this login session, uncapped and inside its lifetime, so replacement is the only cause.
          const other = setupUris.get(step.factor?.uri);
          if (other !== undefined && step.factor.uri !== pendingSetup.uri && field === "code" && other.session === loginSession && !other.capped && setupLive(step, step.factor.uri, time)) setupSeen.add("confirm-other-setup");
          if (step.factor?.uri === undefined && step.factor?.type !== "wrong") fail(where, `step ${step.id}: a confirm code is \`factor: {type: "wrong"}\` or a totp with uri of a captured setup (D155)`);
          failures.push(time);
          pendingSetup.failures += 1;
          if (other !== undefined && step.factor.uri !== pendingSetup.uri && field === "code" && other.session === loginSession && !other.capped && setupLive(step, step.factor.uri, time)) pendingSetup.otherCodes = (pendingSetup.otherCodes ?? 0) + 1;
          if (pendingSetup.failures >= auth.maxAttempts) {
            cappedUri = pendingSetup.uri ?? null;
            if (cappedUri !== null) setupUris.get(cappedUri).capped = true;
            if (cappedUri !== null && pendingSetup.otherCodes === pendingSetup.failures) setupUris.get(cappedUri).cappedByOther = true;
            pendingSetup = null;
          }
          expect(step, answer.status === 422 && answer.body?.errors?.code !== undefined, "a confirm code that does not match the pending secret answers 422 under code and counts toward the per-actor throttle (D76 item 3)");
        }
        return;
      }
      if (values.current_password !== password) {
        expect(step, answer.status === 422 && answer.body?.errors?.current_password !== undefined, `${action} re-authenticates: a wrong current_password answers 422 under current_password (D76 item 3)`);
        // D155: a refused action changes nothing: no setup issued or replaced, two-factor stays on.
        if (action === "enable") {
          refusedEnable = pendingSetup === null;
          if (pendingSetup !== null) pendingSetup.survived = true;
        }
        if (action === "disable") refusedDisable = true;
        return;
      }
      refusedEnable = false;
      const shape = { enable: "setup", "recovery-codes": "recoveryCodes", disable: "status" }[action];
      expect(step, answer.status === 200 && answer.schema === TWO_FACTOR_RESPONSE && answer.body?.[shape] !== undefined, `${action} answers 200 ${TWO_FACTOR_RESPONSE} with ${shape} (D76 item 3)`);
      if (action === "enable") {
        const uri = Object.entries(answer.capture ?? {}).find(([, from]) => from === "/setup/otpauthUri")?.[0];
        if (uri !== undefined && setupUris.has(uri)) fail(where, `step ${step.id}: ${uri} is captured from an earlier enable already; each setup gets a name of its own (D155)`);
        if (uri !== undefined) setupUris.set(uri, { issued: time, session: loginSession, capped: false });
        pendingSetup = { issued: time, failures: 0, uri };
        cappedUri = null;
      }
      if (action !== "enable" && device && !device.revoked) device.revoked = `revoked-${action}`;
      if (action === "recovery-codes") recoveryReplaced = true;
      if (action === "disable") {
        enrolled = false;
        enrolledUri = null;
        enrolledAgain = true;
        refusedDisable = false;
        setupSeen.add("disabled");
      }
      return;
    }

    const page = step.method === "GET" && inertia && !path.startsWith("/_xk/");
    const signInPage = [auth.login.url, auth.reset?.url, auth.forgot?.url, auth.register?.url, auth.codeLogin?.url, auth.code?.url].includes(path);
    // D199: whether a signed-in visit of a sign-in page stays or goes home is the app's; the case pins either.
    // Only a plain visit (the page URL, headers exactly X-Inertia: true), so nothing else shapes the answer.
    if (answer.statusIn !== undefined) {
      const plain = step.url === path && JSON.stringify(step.headers ?? null) === JSON.stringify({ "X-Inertia": "true" });
      if (!(page && plain && signInPage && !exempt.has(path) && signedIn && !confined())) fail(where, `step ${step.id}: statusIn ${JSON.stringify(SIGNED_IN_SIGN_IN_STATUSES)} goes on a signed-in plain Inertia visit of a sign-in page (D199)`);
      else if (path === auth.login.url) signedInSignIn = true;
      return;
    }
    if (exempt.has(path)) return;
    if (page && signInPage && signedIn && !confined() && SIGNED_IN_CASES.includes(manifest.id)) fail(where, `step ${step.id}: a signed-in visit of a sign-in page pins statusIn ${JSON.stringify(SIGNED_IN_SIGN_IN_STATUSES)}: staying or going home is the app's choice (D199)`);
    if (page && ![auth.login.url, auth.reset?.url, auth.forgot?.url, auth.register?.url, auth.codeLogin?.url, auth.code?.url].includes(path)) {
      if (!signedIn) {
        expect(step, redirectsTo(step, answer, auth.login.url), `a signed-out visit (a pending challenge is not a sign-in) redirects to ${auth.login.url} (D76 item 2)`);
      } else if (confined() && path !== auth.settings?.url) {
        expect(step, redirectsTo(step, answer, auth.settings?.url), `the actor must enroll: every page but the two-factor settings redirects to ${auth.settings?.url} (D76 item 7)`);
      } else {
        expect(step, answer.status === 200, "a signed-in visit is answered 200");
        if (actor.twoFactorRequired === true && enrolled && confirmSession === loginSession && path !== auth.settings?.url) twoFactorSeen.add("guard-lifted");
        if (actorChanged) {
          actorChanged = false;
          for (const leak of manifest.leaks ?? []) {
            const mine = !leak.actors || leak.actors.includes(actorName);
            const covers = !leak.steps || leak.steps.includes(step.id);
            if (mine && covers && (leak.values ?? []).some((v) => v === actor.name || v === actor.email)) fail(where, `step ${step.id}: a signed-in page may show the actor's own name and email (D91 item 7), so a leak entry naming them lists its guest steps and leaves this one out (D135)`);
          }
          const values = answer.bodyValues ?? {};
          if (account) {
            expect(step, values["/props/xk/user/name"] === account.name, `the first page of a finished sign-up shows the latest sign-up's name ${JSON.stringify(account.name)} at /props/xk/user/name (D107, D158)`);
            mailSeen.add("latest-name");
          }
          expect(step, values["/clearHistory"] === true && values["/encryptHistory"] === true, 'the first page after a sign-in or a password change pins bodyValues {"/clearHistory": true, "/encryptHistory": true} (docs/security.md §7, D135, D236)');
        }
      }
      return;
    }
    if (path.startsWith("/_xk/") && confined()) {
      expect(step, answer.status === 403, "the actor must enroll: every other authenticated call answers 403 (D76 item 7; sign-out and the locale switch are listed in auth.exempt)");
    }
  });
  if (actorChanged) fail(where, `the last sign-in has no page visit after it; the case visits a page after every sign-in so clearHistory is pinned (D135)`);
  if (SIGNED_IN_CASES.includes(manifest.id) && !signedInSignIn) fail(where, `the case visits the login page signed in, statusIn ${JSON.stringify(SIGNED_IN_SIGN_IN_STATUSES)} (D199)`);
  for (const mail of mails ?? []) if (!predicted.has(mail.step)) fail(where, `effects.mail: step ${mail.step} sends no mail (D158)`);
  if (manifest.id === "access/sign-up-link") {
    const need = ["pending-refused", "opened-still-pending", "expired-still-pending", "replaced-password-refused", "replaced-password-after-finish", "superseded", "other-email-pending", "other-email-finished", "other-email-account", "other-email-reset", "expired", "used-twice", "reset-used-twice", "refused-not-set", "refused-not-set-expired", "finished", "finished-late", "signed-out-after-sign-up", "signed-out-after-reset", "sign-up-password-inactive", "signed-in", "latest-name", "actor-kept", "forgot-pending-no-mail", "reset-mail", "forged-host-sign-up", "forged-host-reset", "inertia-sign-up", "inertia-refused", "finished-inertia", "signed-out-after-inertia-sign-up", "inertia-pending-refused", "inertia-sign-up-password-inactive", "inertia-used-twice"];
    const missing = need.filter((k) => !mailSeen.has(k));
    if (missing.length > 0) fail(where, `the sign-up link case pins every outcome; missing ${JSON.stringify(missing)} (D158)`);
    if (!request.steps.some((s) => s.sameAs !== undefined && pendingRefusals.has(s.sameAs))) fail(where, `the sign-up link case pins a reset with a wrong token for a pending email answered like one for an unknown email: a sameAs twin names a link submit refused only for naming a pending email (D158, D187)`);
  }
  if (manifest.id === "access/password-change") {
    if (!auth.password || actor.twoFactor || actor.twoFactorRequired === true) fail(where, "the password change case declares auth.password and runs an actor without two-factor (D236)");
    if (!passwordSeen.has("refused-wrong-current")) fail(where, "the password change case has a change refused for a wrong current password alone (D236)");
    const change = passwordChanges[0];
    if (!change) fail(where, "the password change case has a served password change (D236)");
    else {
      const later = request.steps.slice(change.index + 1);
      const restartAt = later.findIndex((s) => s.restart === true);
      const logins = (pw) => later.slice(Math.max(restartAt, 0)).filter((s) => s.method === "POST" && pathOf(s.url) === auth.login.endpoint && s.body?.values?.email === actor.email && s.body?.values?.password === pw);
      if (restartAt < 0 || logins(change.from).length === 0 || logins(change.to).length === 0) fail(where, "the password change case signs in after the change, in a new browser session, with the old password (refused) and the new one (D236)");
      for (const pw of changeRefused) if (logins(pw).length === 0) fail(where, `the password change case signs in after the change with the password ${pw} of the refused change, which is refused (D236)`);
    }
  }
  if (manifest.id === "access/two-factor-setup") {
    if (actor.twoFactor) fail(where, "the setup case runs an actor without a provisioned twoFactor, so every factor is the server's (D155)");
    const need = ["refused-enable-no-setup", "capped-valid-code", "throttled-valid-code", "setup-other-session", "setup-expired", "refused-enable-kept-setup", "confirmed", "confirm-other-setup", "refused-disable-kept", "challenge-replayed-step", "challenge-other-setup", "challenge-setup-secret", "disabled", "no-challenge-after-disable", "re-enabled", "challenge-disabled-secret"];
    const missing = need.filter((k) => !setupSeen.has(k));
    if (missing.length > 0) fail(where, `the setup case pins every outcome; missing ${JSON.stringify(missing)} (D155)`);
    if (!deviceSeen.has("skipped")) fail(where, "the setup case shows the remembered device skipping the challenge before disable, as the positive control (D138, D155)");
    if (!deviceSeen.has("revoked-disable")) fail(where, "the setup case shows a remember-device token that skipped the challenge, then revoked by disable or the next confirm and still refused after two-factor is enabled again, inside its lifetime (D138, D155)");
  }
  if (manifest.id === "access/two-factor-remember-device") {
    if (!remembers) fail(where, "the remember-device case declares auth.rememberDevice (D138)");
    const missing = ["issued", "refused", "skipped", "wrong-password", "wrong-password-alike", "wrong-password-alike-revoked", "other-actor-own-valid", "revoked-reset", "revoked-recovery-codes", "revoked-password-change", "revoked-other-sessions", "expired", "recovery", "plain"].filter((k) => !deviceSeen.has(k));
    if (missing.length > 0) fail(where, `the remember-device case pins every outcome; missing ${JSON.stringify(missing)} (D138, D172)`);
  }
  // D173: the 1.3 two-factor rows of docs/security.md §9.
  const twoFactorNeed = {
    "access/two-factor-attempt-cap": ["replayed-session-capped"],
    "access/two-factor-throttle": ["locked-retry-after"],
    "access/two-factor-challenge": ["challenge-document"],
    "access/two-factor-setup": ["confirm-step-after"],
    "access/two-factor-enrollment-guard": ["capped-by-other-setup", "guard-lifted", "confirm-step-before"],
    "access/two-factor-shared-lock": ["cleared-by-sign-in", "cleared-by-confirm"],
  }[manifest.id];
  const twoFactorMissing = (twoFactorNeed ?? []).filter((k) => !twoFactorSeen.has(k));
  if (manifest.id === "access/login-throttle") {
    if (!auth.loginThrottle) fail(where, "the login throttle case declares auth.loginThrottle (D178)");
    const loginMissing = ["locked-correct", "locked-inertia", "cleared", "decayed", "refused-not-counted", "other-case"].filter((k) => !loginSeen.has(k));
    if (loginMissing.length > 0) fail(where, `the login throttle case pins every outcome of D178; missing ${JSON.stringify(loginMissing)}`);
  }
  if (twoFactorMissing.length > 0) fail(where, `the case pins every two-factor outcome of D173 and D191; missing ${JSON.stringify(twoFactorMissing)}`);
  const jarNeed = { "access/two-factor-challenge": ["code", "a valid code"], "access/account-enumeration": ["password", "a correct password"] }[manifest.id];
  if (jarNeed && !jarChecks.has(jarNeed[0])) fail(where, `the case sends the cookies from before ${jarNeed[1]} sign-in (jarFrom) and expects the sign-in redirect, so a session id that never changes fails (D135)`);
}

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

/**
 * D151: a step `as` another actor is sent by that actor in its own browser session; the running
 * actor only reuses what it captures. The other actor is in actor.json but not among the case's
 * actors, the case is not a sign-in case, the step carries none of the session or URL modifiers,
 * and its answer is the same in every actor's protocol file.
 */
const PEER_CASES = ["access/table-views", "access/upload-token", "access/created-secret", "access/child-handle", "access/action-per-row-policy", "access/signed-media", "access/signed-media-redirect", "access/signed-media-cells", "access/signed-media-blocks", "access/detail-activity", "access/palette-scope"];
/**
 * D225, D226, D229: CSRF enforced. A `csrf` step carries the session's cookies (if any) without a
 * valid token and is refused with `419`, changing nothing: the oracles that follow never see it. On
 * the signed-in calls and the guest submits named in CSRF_CASES, each followed right away by the
 * same request with its token: served, or (D229, a write other than `POST`) refused by the ability.
 * D230: a forged sign-out is followed by a call of the same session, served, and the real sign-out.
 * D231, D232: a forged code submit's (or code reset's) control sends a wrong code and is refused
 * for it (422), which shows only that the token was accepted, not that the pending code was kept;
 * its code request is the code login's or, for a reset, the forgot submit's.
 */
// D226, D227: guest submits of the sign-in presets too, each endpoint required with both values.
const CSRF_CASES = { "access/security-headers": { kind: "signed-in", signOutCsrf: true }, "access/two-factor-challenge": { kind: "guest", endpoints: ["login", "challenge"] }, "access/sign-up-link": { kind: "guest", endpoints: ["register", "reset"] }, "access/account-enumeration": { kind: "guest", endpoints: ["forgot"] }, "access/phone-enumeration": { kind: "guest", endpoints: ["codeLogin", "forgot", "code", "reset"], wrongCode: ["code", "reset"] }, "access/form-readonly": { kind: "signed-in", methods: ["PUT"], signOut: false, refused: true }, "access/table-views": { kind: "signed-in", methods: ["POST", "PUT", "DELETE"], signOut: false, created: true } };
function lintCsrf(where, manifest, input, request, perActor, actors = {}) {
  const { kind, endpoints = [], methods = ["POST"], signOut = true, refused = false, signOutCsrf = false, wrongCode = [], created = false } = CSRF_CASES[manifest.id] ?? {};
  const steps = request.steps.filter((s) => s.csrf !== undefined);
  for (const [actorName, { protocol }] of perActor) {
    for (const answer of protocol.steps) {
      const step = request.steps.find((s) => s.id === answer.id);
      if (answer.status === 419 && step?.csrf === undefined) fail(where, `step ${answer.id}: 419 is only the answer of a csrf step (D225) for ${actorName}`);
      if (step?.csrf === undefined) continue;
      const extra = Object.keys(answer).filter((k) => !["id", "status", "headers", "headersLike"].includes(k));
      if (answer.status !== 419 || extra.length > 0) fail(where, `step ${answer.id}: a request without a valid CSRF token is refused with a bare 419 (D225) for ${actorName}${extra.length ? `, not with ${extra.join(", ")}` : ""}`);
      // D225: the answer to a cross-site request grants no origin, as every answer of the security headers case.
      const pinned = answer.headers ?? {};
      if (manifest.id === "access/security-headers" && !(pinned["Access-Control-Allow-Origin"] === null && pinned["Access-Control-Allow-Credentials"] === null && pinned["X-Content-Type-Options"] === "nosniff")) fail(where, `step ${answer.id}: a refused cross-site request pins Access-Control-Allow-Origin and -Credentials absent and X-Content-Type-Options: nosniff (D133, D225) for ${actorName}`);
    }
  }
  if (steps.length === 0 && !kind) return;
  if (!kind) {
    fail(where, `steps ${steps.map((s) => s.id).join(", ")}: csrf is only on the steps of ${Object.keys(CSRF_CASES).join(" and ")} (D225)`);
    return;
  }
  // D229: a case named without a sign-out is signed in throughout: no sign-out and no sign-in submit.
  if (!signOut && (input.signOut || input.auth || manifest.subject === "auth")) fail(where, `${manifest.id} is signed in throughout: its input has no signOut and no auth (D229)`);
  const isSignOut = (s) => Boolean(input.signOut) && s.method === "POST" && pathOf(s.url) === input.signOut.endpoint;
  const signOutAt = request.steps.findIndex((s) => s.csrf === undefined && isSignOut(s));
  const firstLogin = request.steps.findIndex((s) => s.csrf === undefined && s.method === "POST" && pathOf(s.url) === input.auth?.login?.endpoint);
  for (const step of steps) {
    const at = request.steps.indexOf(step);
    const preset = endpoints.find((name) => pathOf(step.url) === input.auth?.[name]?.endpoint);
    const modifiers = Object.keys(step).filter((k) => !["id", "method", "url", "body", "csrf"].includes(k));
    if (modifiers.length > 0) fail(where, `step ${step.id}: a csrf step carries no ${modifiers.join(", ")}, so the token is the only cause (D225)`);
    if ((kind === "signed-in" || preset === "login") && !request.steps.slice(0, at).some((s) => !s.anonymous && !s.as && s.method !== "OPTIONS")) fail(where, `step ${step.id}: a csrf step follows a step of the running actor's own session, so it carries that session's cookies (D225)`);
    // D230: a forged sign-out is the sign-out request itself, a POST to its endpoint without a body.
    const forgedSignOut = kind === "signed-in" && isSignOut(step);
    if (forgedSignOut) {
      if (!signOutCsrf || step.body !== undefined || step.url !== input.signOut.endpoint) fail(where, `step ${step.id}: csrf on the sign-out is a POST to exactly ${input.signOut.endpoint} without a body, in ${Object.keys(CSRF_CASES).filter((id) => CSRF_CASES[id].signOutCsrf).join(", ")} (D230)`);
    } else if (!methods.includes(step.method) || !pathOf(step.url).startsWith("/_xk/") || !sendsXitekit(step) || step.body === undefined) fail(where, `step ${step.id}: csrf is on a plain-JSON ${methods.join(" or ")} under /_xk/ with a body (D225, D229)`);
    if (kind === "signed-in" && signOut && (signOutAt === -1 || at > signOutAt)) fail(where, `step ${step.id}: csrf is sent while signed in, before the sign-out (D225)`);
    if (kind === "guest" && !preset) fail(where, `step ${step.id}: csrf in ${manifest.id} is on the ${endpoints.join(" or ")} submit (D225, D226)`);
    if (preset === "login" && (firstLogin === -1 || at > firstLogin)) fail(where, `step ${step.id}: csrf is on the login submit before the first sign-in (D225)`);
    // D227: a refused send request names the running actor's own email or number, so a server that sent anyway would send a counted message; on a phone case it is the first request to its endpoint, so no resend window or cap hides one.
    if (preset === "forgot" || preset === "codeLogin") {
      const named = step.body?.values?.phone?.number ?? step.body?.values?.email;
      for (const actorName of perActor.keys()) {
        const actor = actors[actorName] ?? {};
        if (named === undefined || (named !== actor.email && named !== actor.phone?.number)) fail(where, `step ${step.id}: a csrf ${preset} submit names ${actorName}'s own email or number (D227)`);
      }
      const phone = step.body?.values?.phone !== undefined;
      if (phone && request.steps.slice(0, at).some((s) => s.csrf === undefined && pathOf(s.url) === pathOf(step.url))) fail(where, `step ${step.id}: a csrf ${preset} submit by phone comes before every other request to its endpoint (D227)`);
    }
    if (forgedSignOut) {
      // D230: the login session still serves a call after a forged sign-out: a step of the same session, before any new session, that its jarFrom twin after the real sign-out shows is refused once signed out.
      const fresh = request.steps.slice(at + 1).findIndex((s) => s.restart || s.becomes);
      const end = Math.min(signOutAt === -1 ? request.steps.length : signOutAt, fresh === -1 ? request.steps.length : at + 1 + fresh);
      const kept = request.steps.slice(at + 1, end).filter((s) => s.csrf === undefined && !s.anonymous && !s.as && s.jarFrom === undefined && s.method !== "OPTIONS");
      const signOutId = signOutAt === -1 ? undefined : request.steps[signOutAt].id;
      const twins = (s) => request.steps.filter((t) => signOutId !== undefined && t.jarFrom === signOutId && t.method === s.method && t.url === s.url && canonical(t.body) === canonical(s.body));
      for (const [actorName, { protocol }] of perActor) {
        const status = (id) => protocol.steps.find((a) => a.id === id)?.status;
        if (!kept.some((s) => status(s.id) === 200 && twins(s).some((t) => [302, 401].includes(status(t.id))))) fail(where, `step ${step.id}: a later step of the same login session, refused once signed out (its jarFrom twin after the sign-out), is served (200) before the sign-out, so the session still serves a call, for ${actorName} (D230)`);
        if (status(signOutId) !== 303) fail(where, `step ${step.id}: the sign-out with its token follows and redirects (303, D162) for ${actorName}, as the positive control (D230)`);
        // D230: a refused sign-out clears nothing in a browser.
        const pinned = protocol.steps.find((a) => a.id === step.id)?.headers ?? {};
        if (pinned["Clear-Site-Data"] !== null) fail(where, `step ${step.id}: a refused sign-out pins Clear-Site-Data absent for ${actorName} (D230)`);
      }
      for (const leak of manifest.leaks ?? []) if (signOutId && leak.steps?.includes(signOutId) && !leak.steps.includes(step.id)) fail(where, `step ${step.id}: the leak scan that covers ${signOutId} covers its csrf step too (D225, D230)`);
      continue;
    }
    const control = request.steps.slice(at + 1).find((s) => s.csrf === undefined && !s.anonymous && !s.as && s.jarFrom === undefined && s.method === step.method && s.url === step.url && canonical(s.body) === canonical(step.body) && canonical(s.headers ?? null) === canonical(step.headers ?? null));
    const between = control ? request.steps.slice(at + 1, request.steps.indexOf(control)) : [];
    // D231, D232: a forged code submit carries the actor's own pending code session: the last request before its csrf run is the actor's own code request (the code login's, or the forgot submit's for a code reset), served and an actual send (outside the resend interval of every earlier send to that number, under the daily cap), and the control is no twin.
    if (wrongCode.includes(preset)) {
      const requestedBy = preset === "reset" ? "forgot" : "codeLogin";
      const times = stepTimes(where, manifest.clock ?? "1970-01-01T00:00:00Z", request);
      const before = request.steps.slice(0, at).filter((s) => s.csrf === undefined).at(-1);
      const ownNumber = (actorName) => before?.body?.values?.phone?.number === actors[actorName]?.phone?.number;
      const served = (actorName) => perActor.get(actorName)?.protocol.steps.find((a) => a.id === before?.id)?.status === 200;
      const owns = before && pathOf(before.url) === input.auth?.[requestedBy]?.endpoint && !before.sameAs && [...perActor.keys()].every((a) => ownNumber(a) && served(a));
      const beforeAt = request.steps.indexOf(before);
      const sendPaths = ["codeLogin", "forgot", "register"].map((name) => input.auth?.[name]?.endpoint).filter(Boolean);
      const sends = request.steps.slice(0, beforeAt).filter((s) => s.csrf === undefined && sendPaths.includes(pathOf(s.url)) && s.body?.values?.phone?.number === before?.body?.values?.phone?.number);
      const { resendSeconds = 0, dailyCap = Infinity } = input.auth?.codes ?? {};
      const sent = before && sends.every((s) => times[request.steps.indexOf(s)] <= times[beforeAt] - resendSeconds) && sends.length + 1 <= dailyCap;
      if (before && !sent) fail(where, `step ${step.id}: the code request before a forged code submit is an actual send: no earlier send to that number within ${resendSeconds} s, under the daily cap of ${dailyCap} (D231, D232)`);
      // D231, D232: the control is refused for its code only, and the forged submit carries a code.
      for (const [actorName, { protocol }] of perActor) {
        const errors = Object.keys(protocol.steps.find((a) => a.id === control?.id)?.body?.errors ?? {});
        if (control && (errors.length !== 1 || errors[0] !== "code")) fail(where, `step ${step.id}: its positive control ${control.id} is refused for the code alone (errors exactly code) for ${actorName} (D231, D232)`);
      }
      if (typeof step.body?.values?.code !== "string" || step.body?.values?.token !== undefined || step.body?.values?.phone !== undefined) fail(where, `step ${step.id}: a forged code submit sends a code, without a token or a number (D231, D232)`);
      if (!owns || control?.sameAs || control?.at !== undefined || control?.restart || before?.at !== undefined) fail(where, `step ${step.id}: a forged code submit comes right after the actor's own code request (served, no sameAs) and before its own control (no sameAs, at or restart) (D231${preset === "reset" ? ", D232" : ""})`);
    }
    // D226: the control is the next request with a token, so the refusal is all that came between.
    if (!control || between.some((s) => s.csrf === undefined)) fail(where, `step ${step.id}: the same request is sent again with its token right after it (only csrf steps between), as the positive control (D225, D226)`);
    else {
      const statuses = [];
      for (const [actorName, { protocol }] of perActor) {
        const status = protocol.steps.find((s) => s.id === control.id)?.status;
        statuses.push(status);
        // D231: a code submit whose control sends a wrong code on purpose is refused for the code (422): the token was accepted.
        if (wrongCode.includes(preset)) {
          if (status !== 422) fail(where, `step ${step.id}: its positive control ${control.id} is refused for its code (422), past the token, for ${actorName} (D231${preset === "reset" ? ", D232" : ""})`);
        }
        // D229: in a case that names refused actors, an actor who may not make the write is refused by its ability (403) once the token checks out.
        // D246: a view save that creates answers 201.
        else if (!(status === 200 || (created && [201, 204].includes(status)) || (refused && status === 403))) fail(where, `step ${step.id}: its positive control ${control.id} is ${refused ? "answered past the session and the token (200, or 403 by the ability)" : created ? "served (200 or 201)" : "served (200)"} for ${actorName}, so the refusal changed nothing (D225, D226${refused ? ", D229" : ""}${created ? ", D246" : ""})`);
      }
      if (refused && !statuses.includes(200)) fail(where, `step ${step.id}: its positive control ${control.id} is served (200) for at least one actor (D229)`);
      if (refused && !statuses.includes(403)) fail(where, `step ${step.id}: its positive control ${control.id} is refused by the ability (403) for at least one actor, so the token is checked before the ability (D229)`);
    }
    // D226: a refused guest submit is scanned like the request it forges.
    for (const leak of manifest.leaks ?? []) if (control && leak.steps?.includes(control.id) && !leak.steps.includes(step.id)) fail(where, `step ${step.id}: the leak scan that covers ${control.id} covers its csrf step too (D225, D226)`);
  }
  for (const value of ["absent", "wrong"]) {
    if (kind === "signed-in" && !steps.some((s) => s.csrf === value && !isSignOut(s))) fail(where, `the case has no csrf ${value} step (D225)`);
    if (signOutCsrf && !steps.some((s) => s.csrf === value && isSignOut(s))) fail(where, `the case has no csrf ${value} step on the sign-out (D230)`);
    for (const name of endpoints) if (!steps.some((s) => s.csrf === value && pathOf(s.url) === input.auth?.[name]?.endpoint)) fail(where, `the case has no csrf ${value} step on the ${name} submit (D225, D226)`);
  }
}

function lintPeers(where, manifest, request, actors, perActor, input) {
  const peers = request.steps.filter((s) => s.as);
  if (peers.length === 0) return;
  if (manifest.subject === "auth") fail(where, "steps as another actor are not in sign-in cases (D151)");
  // Only these cases model what another actor obtains; elsewhere `as` would only hide an answer from the leak scan.
  else if (!PEER_CASES.includes(manifest.id)) fail(where, `steps as another actor are only in the cases that model them: ${PEER_CASES.join(", ")} (D151)`);
  for (const name of new Set(peers.map((s) => s.as))) {
    const peer = actors[name];
    if (!peer) continue;
    const bypass = input.scope?.bypass;
    const sameScope = manifest.actors.some((a) => !(actors[a]?.abilities ?? []).includes(bypass) && canonical(actors[a]?.attributes ?? {}) === canonical(peer.attributes ?? {}));
    if ((bypass && (peer.abilities ?? []).includes(bypass)) || !sameScope) fail(where, `${name} shares the attributes of a running actor without the scope bypass, and lacks the bypass itself, so a refusal is never the scope's (D151)`);
  }
  for (const step of peers) {
    if (!actors[step.as]) fail(where, `step ${step.id}: as ${step.as} is not defined in actor.json (D151)`);
    if (manifest.actors.includes(step.as)) fail(where, `step ${step.id}: as ${step.as} names an actor the case runs; another actor is one the case does not run (D151)`);
    const modifiers = ["restart", "at", "jarFrom", "tamper", "queryFrom", "anonymous", "factor", "sameAs"].filter((k) => step[k] !== undefined);
    if (modifiers.length > 0) fail(where, `step ${step.id}: a step as another actor carries no ${modifiers.join(", ")} (D151)`);
    const at = request.steps.indexOf(step);
    const names = Object.keys([...perActor.values()][0]?.protocol.steps.find((s) => s.id === step.id)?.capture ?? {});
    for (const earlier of request.steps.slice(0, at)) {
      for (const text of textsOf(earlier)) for (const [, name] of text.matchAll(PLACEHOLDER)) if (names.includes(name)) fail(where, `step ${earlier.id}: {{${name}}} is captured by the later step ${step.id} as another actor, so no step uses it before (D151)`);
    }
    let first;
    for (const [actor, { protocol }] of perActor) {
      const answer = protocol.steps.find((s) => s.id === step.id);
      if (!answer) continue;
      first ??= canonical(answer);
      if (canonical(answer) !== first) fail(`${where}/expected.${actor}.protocol.json`, `step ${step.id}: the answer to ${step.as} is the same in every actor's protocol file (D151)`);
    }
  }
}

// D153: the cases whose oracle models a change of the running actor's access, and the steps it models after one.
const BECOMES_CASES = {
  "access/dashboard-widgets": (step, input) => step.method === "GET" && (input.dashboard?.widgets ?? []).some((w) => ((w.type === "stat" && w.url) || w.type === "chart") && pathOf(step.url) === w.url),
  "access/signed-media": (step, input) => step.method === "GET" && (/^\{\{[a-z][a-zA-Z0-9]*\}\}$/.test(step.url) || pathOf(step.url) === input.form?.endpoint),
  "access/signed-media-redirect": (step, input) => step.method === "GET" && (/^\{\{[a-z][a-zA-Z0-9]*\}\}$/.test(step.url) || pathOf(step.url) === input.form?.endpoint),
  "access/search-engine-scope": (step, input) => step.method === "GET" && [input.table?.url, input.table?.endpoint].filter(Boolean).includes(pathOf(step.url)) && new URLSearchParams(step.url.split("?")[1] ?? "").has("search"),
  // D179: the child's load, save and calls (options, resolve, validate, generate, upload).
  "access/child-handle": (step, input) => {
    const endpoint = (input.form?.fields ?? []).find((f) => f.child)?.child.endpoint;
    const path = pathOf(step.url);
    return headerOf(step, "X-Xitekit-Parent") !== undefined && endpoint !== undefined && (path === endpoint || path.startsWith(`${endpoint}/`));
  },
  // D246: the views list and calls, and the table's data, read with the access of the moment.
  "access/table-views": (step, input) => {
    const path = pathOf(step.url);
    return path.startsWith(`${input.table?.endpoint}/views`) || (step.method === "GET" && [input.table?.url, input.table?.endpoint].includes(path));
  },
  // D249: the list data call and entry pages, read with the access of the moment.
  "access/change-log": (step, input) => step.method === "GET" && input.changeLog !== undefined && (pathOf(step.url) === input.changeLog.url || pathOf(step.url).startsWith(`${input.changeLog.url}/`)),
  // D175: the activity calls of the page, known and unknown blocks, re-checked after the change.
  "access/detail-activity": (step, input) => {
    const act = input.detail?.activity;
    if (step.method !== "GET" || !act || !sendsXitekit(step)) return false;
    const under = act.url.replace(/\/[^/]+$/, "/").replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace("{key}", "[1-9][0-9]*");
    return new RegExp(`^${under}[^/]+$`).test(pathOf(step.url));
  },
};
function lintBecomes(where, manifest, request, actors, input) {
  const first = request.steps.findIndex((s) => s.becomes);
  if (first === -1) return;
  if (manifest.subject === "auth") fail(where, "becomes is not in sign-in cases (D153)");
  const modelled = Object.hasOwn(BECOMES_CASES, manifest.id) ? BECOMES_CASES[manifest.id] : undefined;
  // Elsewhere the oracle reads the running actor's access once, so a step after a change would be checked against the old access.
  if (!modelled) {
    fail(where, `becomes is only in the cases that model it: ${Object.keys(BECOMES_CASES).join(", ")} (D153)`);
    return;
  }
  const peers = new Set(request.steps.filter((s) => s.as).map((s) => s.as));
  for (const step of request.steps.filter((s) => s.becomes)) {
    if (step.as) fail(where, `step ${step.id}: a step as another actor does not change the running actor's access (D153)`);
    if (!actors[step.becomes]) fail(where, `step ${step.id}: becomes ${step.becomes} is not defined in actor.json (D153)`);
    if (manifest.actors.includes(step.becomes) || peers.has(step.becomes)) fail(where, `step ${step.id}: becomes ${step.becomes} names an actor the case runs or sends steps as; the access it lends is a profile of its own (D153)`);
    if (manifest.id === "access/search-engine-scope" && step !== request.steps[first]) fail(where, `step ${step.id}: the engine oracle compares with the actor's own access, so ${manifest.id} changes the access once (D153)`);
    const modifiers = ["restart", "at", "jarFrom", "tamper", "queryFrom", "anonymous", "factor", "sameAs"].filter((k) => step[k] !== undefined);
    if (modifiers.length > 0) fail(where, `step ${step.id}: a step that changes the access carries no ${modifiers.join(", ")}, so the change is the only cause (D153)`);
  }
  for (const step of request.steps.slice(first)) {
    if (step.as) fail(where, `step ${step.id}: no step as another actor after an access change (D153)`);
    else if (!modelled(step, input)) fail(where, `step ${step.id}: after an access change ${manifest.id} models only the re-checked calls, not this one (D153)`);
    const modifiers = ["restart", "at", "jarFrom"].filter((k) => step[k] !== undefined);
    if (modifiers.length > 0) fail(where, `step ${step.id}: no ${modifiers.join(", ")} after an access change, so a refusal has one cause (D153)`);
  }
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
// D116: from 1.0.0 on every required case names the version that first required it.
const SPEC_VERSION = readText(join(root, "SPEC_VERSION")).trim();
const semver = (text) => /^(\d+)\.(\d+)\.(\d+)/.exec(text)?.slice(1, 4).map(Number) ?? null;
const released = (semver(SPEC_VERSION)?.[0] ?? 0) >= 1;
const later = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
let withoutSince = 0;
for (const name of REQUIRED_ACCESS_CASES) {
  const manifest = load(join(accessDir, name, "case.json"));
  if (!manifest) {
    fail(`fixtures/access/${name}`, "required access case is missing (§7, §8.3)");
  } else if (manifest.kind !== "scenario" || manifest.id !== `access/${name}`) {
    fail(`fixtures/access/${name}`, `required access case must be a scenario with id access/${name}`);
  } else if (manifest.since === undefined) {
    if (released) fail(`fixtures/access/${name}`, "required access case has no since (D116)");
    else withoutSince += 1;
  } else {
    const since = typeof manifest.since === "string" && /^[1-9]\d*\.\d+\.0$/.test(manifest.since) ? semver(manifest.since) : null;
    if (!since) fail(`fixtures/access/${name}`, `since ${JSON.stringify(manifest.since)} is not a 1.x minor version (D116)`);
    else if (!released && manifest.since !== "1.0.0") fail(`fixtures/access/${name}`, `since ${manifest.since} before 1.0: every case required now is the 1.0.0 baseline (D116)`);
    else if (released && later(since, semver(SPEC_VERSION)) > 0) fail(`fixtures/access/${name}`, `since ${manifest.since} is later than SPEC_VERSION ${SPEC_VERSION} (D116)`);
  }
}
if (withoutSince > 0) console.warn(`check-cases: warning: ${withoutSince} required access case(s) have no since; required from 1.0.0 (D116)`);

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
  caseActors = actors;
  runAccess = new Map();
  const minDigits = Math.max(MIN_LEAK_DIGITS, maxKeep(load(join(dir, "input.json")) ?? {}) + 1);
  let request = load(join(dir, "request.json")) ?? { steps: [] };
  const requestIds = request.steps.map((s) => s.id);
  if (new Set(requestIds).size !== requestIds.length) fail(where, "request step ids must be unique");

  // D93: a reorderable table lists by its order column ascending when no sort is asked for.
  const caseTable = (load(join(dir, "input.json")) ?? {}).table;
  const firstSortKey = caseTable?.sort?.default?.split(",")[0];
  if (caseTable?.reorder && firstSortKey !== undefined && firstSortKey !== caseTable.reorder.column) {
    fail(`${where}/input.json`, `a reorderable table's default sort is its order column ${caseTable.reorder.column} ascending, not ${JSON.stringify(caseTable.sort.default)} (D93)`);
  }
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
    const peerFiles = new Map();
    for (const step of protocol.steps) {
      if (step.bodyFile) {
        // D151: a step sent as another actor answers that actor, so its body file is that actor's.
        const owner = request.steps.find((s) => s.id === step.id)?.as ?? actor;
        if (!step.bodyFile.startsWith(`expected.${owner}.`)) {
          fail(`${where}/${protocolFile}`, `step ${step.id} uses another actor's file ${step.bodyFile}`);
        }
        if (owner !== actor) peerFiles.set(step.bodyFile, load(join(dir, step.bodyFile)));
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
    for (const [name, value] of peerFiles) files.set(name, value);
    perActor.set(actor, { protocol, files });
  }
  for (const name of present) {
    if (!referenced.has(name)) fail(where, `${name} belongs to no listed actor or step`);
  }
  lintCsrf(where, manifest, load(join(dir, "input.json")) ?? {}, request, perActor, actors);
  // D225: a refused csrf step changes nothing, so no other oracle sees it.
  if (request.steps.some((s) => s.csrf !== undefined)) {
    const kept = (steps) => steps.filter((s) => request.steps.find((r) => r.id === s.id)?.csrf === undefined);
    for (const entry of perActor.values()) entry.protocol = { ...entry.protocol, steps: kept(entry.protocol.steps) };
    request = { ...request, steps: request.steps.filter((s) => s.csrf === undefined) };
  }
  lintPeers(where, manifest, request, actors, perActor, load(join(dir, "input.json")) ?? {});

  lintBecomes(where, manifest, request, actors, load(join(dir, "input.json")) ?? {});
  // D160: a created secret captured by one actor is only scanned for, so other actors leave its var unused.
  secretVarNames = new Set(!(load(join(dir, "input.json")) ?? {}).form?.secret ? [] : [...perActor.values()].flatMap(({ protocol }) => protocol.steps.flatMap((st) => Object.entries(st.capture ?? {}).filter(([, from]) => from === "/secret/value").map(([name]) => name))));

  for (const [actor, { protocol, files }] of perActor) {
    runAccess = accessByStep(request, actors[actor] ?? {});
    const schemaFile = `expected.${actor}.schema.json`;
    const schema = files.get(schemaFile);
    // D151: a peer's rows answer the peer's own schema, so only the actor's own rows files are checked here.
    const rowsFiles = [...files].filter(([name]) => name.endsWith(".rows.json") && name.startsWith(`expected.${actor}.`));
    if (schema?.kind === "table") {
      lintTable(`${where}/${schemaFile}`, schema, rowsFiles);
      lintRowConfirms(`${where}/${schemaFile}`, load(join(dir, "input.json")) ?? {}, rowsFiles);
      lintRelationCounters(`${where}/${schemaFile}`, dir, load(join(dir, "input.json")) ?? {}, actor, actors[actor] ?? {}, rowsFiles, manifest);
      // D151, D210: a peer's rows (an `as` step) are linted against the schema of a listed actor with the peer's very access.
      for (const [name, data] of [...files].filter(([n]) => n.endsWith(".rows.json") && !n.startsWith(`expected.${actor}.`))) {
        const owner = name.split(".")[1];
        if (manifest.actors.includes(owner)) continue;
        const twin = manifest.actors.find((a) => canonical([actors[a]?.roles, actors[a]?.abilities, actors[a]?.attributes]) === canonical([actors[owner]?.roles, actors[owner]?.abilities, actors[owner]?.attributes]));
        const twinSchema = twin ? load(join(dir, `expected.${twin}.schema.json`)) : undefined;
        if (twinSchema?.kind !== "table") fail(where, `${name}: rows of ${owner}, who is not a listed actor, need a listed actor with the same roles, abilities and attributes, whose table schema they answer (D151, D210)`);
        else lintTable(`${where}/expected.${twin}.schema.json`, twinSchema, [[name, data]]);
      }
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
    lintVars(`${where}/expected.${actor}.protocol.json`, request, actor, protocol, files, manifest);
    lintOptions(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, manifest);
    lintValidate(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, manifest);
    lintGenerate(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, manifest);
    lintUpload(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, manifest);
    lintMedia(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, manifest);
    lintMediaCells(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, actor, actors[actor] ?? {}, schema, rowsFiles, manifest);
    lintMaskedQuery(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, files, manifest);
    lintEnumCells(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, actor, actors[actor] ?? {}, schema, rowsFiles, manifest);
    lintExport(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, files, manifest);
    lintViews(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, files, manifest);
    lintChangeLog(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, files, manifest);
    if (manifest.subject === "detail") lintDetailBlocks(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, files, manifest);
    lintSignedMedia(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, files, manifest);
    lintSecretNoStore(`${where}/expected.${actor}.protocol.json`, actor, protocol, files);
    lintSignOut(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, protocol, manifest);
    lintCreatedSecret(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, files, manifest, actors);
    lintSecurityHeaders(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, protocol, manifest);
    lintSaveLock(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, protocol);
    lintRuns(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, manifest);
    lintChild(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, files, manifest);
    lintResolve(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, manifest);
    lintNotifications(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, manifest, actors);
    lintPalette(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, manifest, actors);
    lintSearchEngine(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, files, manifest, actors);
    lintIncludes(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, files, manifest, actors);
    lintNestedForm(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, files, manifest);
    lintRateLimited(`${where}/expected.${actor}.protocol.json`, actor, protocol);
    lintReorderBadBody(`${where}/expected.${actor}.protocol.json`, request, actor, protocol);
    lintReorderAbsent(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, protocol);
    lintWidgetReorder(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, manifest);
    lintCommandCalls(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, protocol);
    lintTableVisits(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, protocol);
    lintBlankFilters(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, protocol);
    lintRetryAfter(`${where}/expected.${actor}.protocol.json`, actor, protocol);
    lintThrottle(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, protocol);
    lintFilterDefaults(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, schema, protocol, files);
    lintAuth(`${where}/expected.${actor}.protocol.json`, manifest, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol);
    lintTwoFactorNoStore(`${where}/expected.${actor}.protocol.json`, load(join(dir, "input.json")) ?? {}, request, protocol);
    lintAuthRobots(`${where}/expected.${actor}.protocol.json`, manifest, load(join(dir, "input.json")) ?? {}, request, protocol, actors[actor] ?? {});
    lintEnumeration(`${where}/expected.${actor}.protocol.json`, dir, manifest, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol);
    if (manifest.subject === "detail") {
      lintDetail(`${where}/expected.${actor}.protocol.json`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, protocol, files, manifest, actors);
    }
    if (manifest.subject === "dashboard") {
      lintDashboard(`${where}/${schemaFile}`, dir, load(join(dir, "input.json")) ?? {}, request, actor, actors[actor] ?? {}, schema, protocol, manifest);
    }

    // effects describe server state, so only response bodies and body files are client-visible.
    // D151: answers to a step sent as another actor reach that actor, not this one.
    const peerIds = new Set(request.steps.filter((s) => s.as).map((s) => s.id));
    const own = protocol.steps.filter((s) => !peerIds.has(s.id));
    const visible = [...files].filter(([name]) => name.startsWith(`expected.${actor}.`) && !name.endsWith(".protocol.json")).map(([, value]) => value);
    // A Location header is client-visible too (a 302/303 to `?token=…` would leak).
    // D245: an export file is what the actor downloads, so its cells are scanned too.
    const haystack = [...visible, ...own.map((s) => s.body ?? null), ...own.map((s) => s.location ?? null), ...own.map((s) => s.export ?? null)].flatMap((v) => strings(v));
    // D20: a submitted password never comes back, in values, errors or anywhere else.
    for (const [stepId, name, value] of submittedPasswords((load(join(dir, "input.json")) ?? {}).form, request)) {
      const hit = haystack.find((s) => s.includes(value));
      if (hit !== undefined) fail(where, `password value of ${name} submitted in step ${stepId} is echoed back to ${actor} in ${JSON.stringify(hit)} (D20)`);
    }
    // D76, D91: credentials and accepted-kind codes of a sign-in case never come back.
    const credentials = manifest.subject === "auth" ? actors[actor] ?? {} : {};
    const secrets = [credentials.password, credentials.resetToken, credentials.twoFactor?.secret, ...(credentials.twoFactor?.recoveryCodes ?? [])];
    if (manifest.subject === "auth") {
      for (const step of request.steps) {
        if (step.factor && step.factor.type !== "wrong") secrets.push(step.body?.values?.code, step.body?.values?.recovery_code);
        // D172: a password set by an account change is the actor's password from then on.
        if (step.account?.password) secrets.push(step.account.password);
      }
    }
    for (const value of secrets) {
      if (typeof value !== "string" || value.length < 6) continue;
      const hit = haystack.find((s) => s.includes(value));
      if (hit !== undefined) fail(where, `credential or second-factor code ${JSON.stringify(value)} of ${actor} comes back in ${JSON.stringify(hit)} (D76 item 8)`);
    }
    for (const leak of manifest.leaks ?? []) {
      if (!leak.actors.includes(actor)) continue;
      // A leak with `steps` covers only those steps' answers (D91: a guest step must not show the account).
      const scoped = leak.steps
        ? own.filter((s) => leak.steps.includes(s.id)).flatMap((s) => [s.body ?? null, s.location ?? null, s.export ?? null, s.bodyFile ? files.get(s.bodyFile) ?? null : null]).flatMap((v) => strings(v))
        : haystack;
      for (const value of leak.values) {
        const hit = findLeak(value, scoped, minDigits);
        if (hit !== undefined) fail(where, `leak for ${actor}: ${JSON.stringify(value)} occurs in ${JSON.stringify(hit)} (${leak.reason})`);
      }
    }
  }
  for (const leak of manifest.leaks ?? []) {
    for (const actor of leak.actors) {
      if (!manifest.actors.includes(actor)) fail(where, `leak lists unknown actor ${actor}`);
    }
    for (const id of leak.steps ?? []) {
      if (!requestIds.includes(id)) fail(where, `leak lists unknown step ${id}`);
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
