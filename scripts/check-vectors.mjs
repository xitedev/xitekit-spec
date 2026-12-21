// Reference oracle for the codec, search and widget query cases: recomputes every expected value and
// fails on any difference. It documents the semantics, it is not a backend.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { ISO_4217_EDITION, ISO_4217_MINOR, applyMask, cspStrictProblems, setCookiesStrictProblems, rememberDeviceProblems, twinCookieNames, documentTitle, fixturesDir, listFiles, loadJson, readText, rel, root, searchSpecProblems, csvField, exportDisposition, foldAccents, devSchema, devDocsPage, devSearch, changeLogSecret } from "./lib.mjs";
import { readdirSync, existsSync } from "node:fs";

let failed = 0;
let checked = 0;
let skipped = 0;
// XK_STRICT_DATA=1 (set in CI) turns a data-version mismatch into a failure instead of a skip.
const strictData = process.env.XK_STRICT_DATA === "1";
const runtimeData = {
  cldr: process.versions.cldr,
  icu: process.versions.icu,
  libphonenumber: JSON.parse(readFileSync(join(root, "node_modules", "libphonenumber-js", "package.json"), "utf8")).version,
};
const sortedKeys = (value) =>
  Array.isArray(value)
    ? value.map(sortedKeys)
    : value && typeof value === "object"
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedKeys(value[key])]))
      : value;
function expectEqual(where, actual, expected) {
  checked += 1;
  const a = JSON.stringify(sortedKeys(actual));
  const e = JSON.stringify(sortedKeys(expected));
  if (a !== e) {
    failed += 1;
    console.error(`${where}\n  expected ${e}\n  actual   ${a}`);
  }
}

// ---------------------------------------------------------------- money

// The ISO 4217 minor-unit table lives in lib.mjs, shared with the dashboard money rule.
const AMOUNT_INPUT = /^(-)?([0-9]+)(?:\.([0-9]+))?$/;

/** ISO 4217 minor unit: the canonical scale of an amount. */
function exponent(currency) {
  return ISO_4217_MINOR.get(currency);
}

/** CLDR currency digits: the default display scale only. */
function displayDigits(currency) {
  return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
}

/** Decimal as BigInt units at `scale`. */
function toUnits(amount, scale) {
  const [, sign, int, frac = ""] = AMOUNT_INPUT.exec(amount);
  const units = BigInt(int + frac.padEnd(scale, "0").slice(0, scale));
  return sign ? -units : units;
}

function fromUnits(units, scale) {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, "0");
  const int = digits.slice(0, digits.length - scale);
  const text = scale > 0 ? `${int}.${digits.slice(-scale)}` : int;
  return negative && units !== 0n ? `-${text}` : text;
}

/** numerator / denominator rounded half to even. */
function divideHalfEven(numerator, denominator) {
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  let q = n / d;
  const twice = (n % d) * 2n;
  if (twice > d || (twice === d && q % 2n === 1n)) {
    q += 1n;
  }
  return negative ? -q : q;
}

function fractionDigits(amount) {
  return (AMOUNT_INPUT.exec(amount)[3] ?? "").length;
}

function canonicalize({ amount, currency, precision }) {
  if (!AMOUNT_INPUT.test(amount)) {
    return { error: "invalid_amount" };
  }
  if (!/^[A-Z]{3}$/.test(currency) || !ISO_4217_MINOR.has(currency)) {
    return { error: "invalid_currency" };
  }
  const scale = precision ?? exponent(currency);
  const frac = AMOUNT_INPUT.exec(amount)[3] ?? "";
  if (/[1-9]/.test(frac.slice(scale))) {
    return { error: "scale_exceeds_precision" };
  }
  return { expected: { amount: fromUnits(toUnits(amount, scale), scale), currency } };
}

function divide({ money, by }) {
  const scale = exponent(money.currency);
  const units = toUnits(money.amount, scale);
  return { amount: fromUnits(divideHalfEven(units, BigInt(by)), scale), currency: money.currency };
}

function convert({ money, rate, to }) {
  const fromScale = fractionDigits(money.amount);
  const rateScale = fractionDigits(rate);
  const toScale = exponent(to);
  const product = toUnits(money.amount, fromScale) * toUnits(rate, rateScale);
  const exact = fromScale + rateScale;
  const units = exact >= toScale ? divideHalfEven(product, 10n ** BigInt(exact - toScale)) : product * 10n ** BigInt(toScale - exact);
  return { amount: fromUnits(units, toScale), currency: to };
}

function format({ money, locale, scale }) {
  const digits = scale ?? displayDigits(money.currency);
  const formatter = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: money.currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    roundingMode: "halfExpand",
  });
  // A decimal string keeps full precision in Intl.NumberFormat v3.
  return { formatted: formatter.format(money.amount) };
}

/**
 * Compares the outputs that depend on a data set (CLDR, libphonenumber) only when the
 * manifest records the same version the oracle runs with; otherwise warns and skips them.
 */
function dataMatches(where, manifest, keys) {
  const recorded = manifest.data ?? {};
  const differ = keys.filter((key) => recorded[key] !== runtimeData[key]);
  if (differ.length === 0) return true;
  const detail = differ.map((key) => `${key} ${recorded[key] ?? "(not recorded)"} in the manifest, ${runtimeData[key]} here`).join("; ");
  if (strictData) {
    fail(`${where}: data version mismatch: ${detail}`);
  } else {
    console.warn(`warning: ${where}: data version mismatch (${detail}); data-dependent outputs are not compared`);
  }
  return false;
}

function checkMoney(where, vector, compareFormatted) {
  switch (vector.op) {
    case "canonicalize": {
      const result = canonicalize(vector.input);
      expectEqual(where, result, vector.error ? { error: vector.error } : { expected: vector.expected });
      return;
    }
    case "divide":
      expectEqual(where, divide(vector.input), vector.expected);
      return;
    case "convert":
      expectEqual(where, convert(vector.input), vector.expected);
      return;
    case "format":
      // The only output of `format` is the display string; amounts are compared by the other ops.
      if (compareFormatted) {
        expectEqual(where, format(vector.input), vector.expected);
      } else {
        skipped += 1;
      }
      return;
    default:
      fail(`${where}: unknown money op ${vector.op}`);
  }
}

// ---------------------------------------------------------------- phone

// Calling codes without a region (ITU non-geographic numbering). Rejected unless the field opts in (D114: `country: null`).
const NON_GEOGRAPHIC = new Set(["800", "808", "870", "878", "881", "882", "883", "888", "979"]);

function parsePhone({ text, country, nonGeographic = false }) {
  const parsed = parsePhoneNumberFromString(text, country);
  if (!parsed) {
    return { error: "not_a_number" };
  }
  const regionless = NON_GEOGRAPHIC.has(parsed.countryCallingCode);
  if (regionless && !nonGeographic) {
    return { error: "non_geographic" };
  }
  if (!parsed.isValid() || (!regionless && !parsed.country)) {
    return { error: "invalid_number" };
  }
  return {
    expected: {
      value: { number: parsed.number, country: regionless ? null : parsed.country },
      international: parsed.formatInternational(),
      national: parsed.formatNational(),
      uri: parsed.getURI(),
    },
  };
}

// ---------------------------------------------------------------- sort

/**
 * D247: NULLS last (or first) in both directions with the `x IS NULL` key MySQL, MariaDB and SQLite
 * need, then the resource key ascending, read page by page with LIMIT and OFFSET as a server would.
 */
function sortPages({ rows, sort, nulls = "last", perPage }) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE t (k INTEGER PRIMARY KEY, v)");
  const insert = db.prepare("INSERT INTO t (k, v) VALUES (?, ?)");
  for (const row of rows) insert.run(row.key, row.value);
  const direction = sort.startsWith("-") ? "DESC" : "ASC";
  const order = `v IS NULL ${nulls === "first" ? "DESC" : "ASC"}, v ${direction}, k ASC`;
  const pages = [];
  for (let offset = 0; offset < rows.length; offset += perPage) {
    pages.push(db.prepare(`SELECT k FROM t ORDER BY ${order} LIMIT ? OFFSET ?`).all(perPage, offset).map((r) => r.k));
  }
  db.close();
  return pages;
}

// ---------------------------------------------------------------- search

const NORMALIZERS = {
  digits: (value) => value.replace(/[^0-9]/g, ""),
  alnum_upper: (value) => value.replace(/[^A-Za-z0-9]/g, "").toUpperCase(),
};
const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const escapeLike = (value) => value.replace(/[\\%_]/g, (c) => `\\${c}`);
// Largest key a digits-only fragment can match (signed 64-bit, as in PHP int and Rust i64).
const MAX_KEY = 2n ** 63n - 1n;

function openDatabase(seedPath) {
  const db = new DatabaseSync(":memory:");
  const text = (fn) => (value) => (value === null ? null : fn(String(value)));
  // SQLite lower() folds ASCII only; the contract folds every letter (Unicode default case
  // mapping, locale-independent), like a UDF on SQLite or an ICU collation on pgsql.
  db.function("xk_lower", { deterministic: true }, text((v) => v.toLowerCase()));
  // D247: accents of Latin letters only; Cyrillic й, ї, ё, ў keep their marks.
  db.function("xk_fold", { deterministic: true }, text(foldAccents));
  for (const [name, fn] of Object.entries(NORMALIZERS)) {
    db.function(`xk_${name}`, { deterministic: true }, text(fn));
  }
  db.exec(readText(seedPath));
  return db;
}

function parseQuery(url) {
  const query = new URL(url, "http://localhost");
  return { path: query.pathname, params: [...query.searchParams.entries()] };
}

/**
 * One SQL predicate per (field, token). `field` is `name` or `relation.name`.
 * Returns null when the field cannot match (e.g. the normalizer erased the token).
 * Every LIKE carries `ESCAPE '\'`: SQLite has no default escape character, MySQL and
 * PostgreSQL use `\`, so the clause is what makes `\_` and `\%` mean the same everywhere.
 */
function fieldPredicate(ctx, field, token, how, args) {
  const [relationName, column] = field.includes(".") ? field.split(".") : [null, field];
  const normalizer = how.normalize ? ctx.spec.normalize?.[field] : undefined;
  let term = normalizer ? NORMALIZERS[normalizer](token) : token;
  if (term === "") {
    return null;
  }
  term = term.toLowerCase();
  // D247: folding applies to the text itself, never to normalizer output.
  const fold = ctx.spec.foldAccents === true && !normalizer;
  if (fold) term = foldAccents(term);
  const target = relationName ? `r.${quote(column)}` : `t.${quote(column)}`;
  const lowered = `xk_lower(${normalizer ? `xk_${normalizer}(${target})` : target})`;
  const expr = fold ? `xk_fold(${lowered})` : lowered;
  let predicate;
  if (how.op === "eq") {
    predicate = `${expr} = ?`;
    args.push(term);
  } else if (how.op === "pattern") {
    predicate = `${expr} LIKE ? ESCAPE '\\'`;
    args.push(term);
  } else {
    // `full_text` falls back to `like` on SQLite.
    const strategy = ctx.spec.strategy?.[field] ?? "like";
    predicate = `${expr} LIKE ? ESCAPE '\\'`;
    args.push(strategy === "prefix" ? `${escapeLike(term)}%` : `%${escapeLike(term)}%`);
  }
  if (!relationName) {
    return predicate;
  }
  const relation = ctx.input.resource.relations[relationName];
  const join =
    relation.kind === "belongs_to"
      ? `r.${quote(relation.ownerKey)} = t.${quote(relation.foreignKey)}`
      : `r.${quote(relation.foreignKey)} = t.${quote(relation.ownerKey)}`;
  return `EXISTS (SELECT 1 FROM ${quote(relation.table)} r WHERE ${join} AND ${predicate})`;
}

const anyOf = (parts) => (parts.length === 0 ? "0" : `(${parts.join(" OR ")})`);
const allOf = (parts) => (parts.length === 0 ? "1" : `(${parts.join(" AND ")})`);
// Unicode White_Space, not JavaScript `\s` (which adds U+FEFF and drops U+0085).
const SPACE = /\p{White_Space}+/u;
const trimSpace = (text) => text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
const tokens = (text) => text.split(SPACE).filter(Boolean);
const codePoints = (text) => [...text].length;
const relationFields = (spec) => (spec.relations ?? []).flatMap((r) => r.fields.map((f) => `${r.path}.${f}`));

/**
 * Hybrid. `target` is null for `search=` (all fields, relations and exact fields, plus
 * keyExact and splitByComma) or one key for `search[key]=`, which runs the same pipeline on
 * that key only: LIKE when the key is a field or relation field, `=` when it is in `exact`.
 */
function hybridTerm(ctx, term, target, args) {
  const spec = ctx.spec;
  const like = target === null ? [...(spec.fields ?? []), ...relationFields(spec)] : [...(spec.fields ?? []), ...relationFields(spec)].filter((f) => f === target);
  const exact = target === null ? spec.exact ?? [] : (spec.exact ?? []).filter((f) => f === target);
  const fragments = target === null && spec.splitByComma ? term.split(",").map(trimSpace).filter(Boolean) : [term];
  return anyOf(
    fragments.map((fragment) => {
      const perToken = tokens(fragment).map((token) =>
        anyOf([
          ...like.map((field) => fieldPredicate(ctx, field, token, { op: "like", normalize: true }, args)),
          ...exact.map((field) => fieldPredicate(ctx, field, token, { op: "eq", normalize: true }, args)),
        ].filter(Boolean)),
      );
      const match = allOf(perToken);
      if (target === null && spec.keyExact && /^[0-9]+$/.test(fragment)) {
        // Numeric value of the fragment: leading zeros are ignored ("007" is key 7), and a
        // value above 2^63-1 matches no key. BigInt keeps every digit.
        const key = BigInt(fragment);
        if (key <= MAX_KEY) {
          args.push(key);
          return `(${match} OR t.${quote(ctx.input.resource.key)} = ?)`;
        }
      }
      return match;
    }),
  );
}

function exactTerm(ctx, term, target, args) {
  const all = [...(ctx.spec.fields ?? []), ...relationFields(ctx.spec)];
  const searched = target === null ? all : [target];
  return anyOf(searched.map((field) => fieldPredicate(ctx, field, term, { op: "eq", normalize: true }, args)).filter(Boolean));
}

/** Strict: the whole term is a LIKE pattern on root fields only (relation keys never get here). */
function strictTerm(ctx, term, target, args) {
  const searched = target === null ? ctx.spec.fields ?? [] : [target];
  return anyOf(searched.map((field) => fieldPredicate(ctx, field, term, { op: "pattern", normalize: false }, args)).filter(Boolean));
}

/** The SearchSpec as one actor sees it: hidden columns are gone from every list (§6a.2). */
function effectiveSpec(spec, hidden) {
  const keep = (list) => list?.filter((key) => !hidden.has(key.split(".")[0]));
  const out = { ...spec, fields: keep(spec.fields), exact: keep(spec.exact), allowlist: keep(spec.allowlist) };
  for (const key of ["fields", "exact", "allowlist"]) if (out[key] === undefined) delete out[key];
  return out;
}

function runSearchCase(where, dir, manifest) {
  const input = loadJson(resolve(dir, manifest.input)).value;
  const actors = manifest.actors ? loadJson(resolve(dir, manifest.actors)).value : {};
  const db = openDatabase(resolve(dir, manifest.seed));
  const { path, params } = parseQuery(manifest.url);
  if (path !== input.table.url) {
    fail(`${where}: url path ${path} is not the table url ${input.table.url}`);
  }
  for (const problem of searchSpecProblems(manifest.spec)) fail(`${where}: spec ${problem}`);
  const ignored = [];
  const where_ = [];
  const args = [];

  const actor = manifest.actor ? actors[manifest.actor] : undefined;
  if (manifest.actor && !actor) {
    fail(`${where}: actor ${manifest.actor} is not in ${manifest.actors}`);
  }
  const abilities = new Set(actor?.abilities ?? []);
  if (actor && !abilities.has(input.scope.bypass)) {
    for (const condition of input.scope.where) {
      where_.push(`t.${quote(condition.column)} = ?`);
      args.push(actor.attributes[condition.actor]);
    }
  }
  // A column guarded by `see` is hidden from an actor without that ability (and from no actor).
  const hidden = new Set(input.table.columns.filter((c) => c.see && !abilities.has(c.see)).map((c) => c.name));
  const columns = new Set(input.table.columns.map((c) => c.name).filter((name) => !hidden.has(name)));
  const spec = effectiveSpec(manifest.spec, hidden);
  const ctx = { spec, input };

  let strict = spec.mode === "strict";
  params.forEach(([key, value], index) => {
    if (key !== "strict") return;
    if (spec.enabled && spec.strictToggle) {
      strict = value === "1";
    } else {
      ignored.push({ param: "strict", value, reason: "disabled", at: index });
    }
  });
  const termFor = (term, target) => {
    const trimmed = trimSpace(term);
    if (trimmed === "" || codePoints(trimmed) < (spec.minLength ?? 0)) {
      return null;
    }
    if (strict) {
      return strictTerm(ctx, trimmed, target, args);
    }
    return spec.mode === "exact" ? exactTerm(ctx, trimmed, target, args) : hybridTerm(ctx, trimmed, target, args);
  };

  params.forEach(([key, value], index) => {
    const field = /^search\[([^\]]+)\]$/.exec(key);
    const filter = /^filter\[([^\]]+)\]$/.exec(key);
    if (key === "search") {
      if (!spec.enabled) {
        ignored.push({ param: key, value, reason: "disabled", at: index });
        return;
      }
      const predicate = termFor(value, null);
      if (predicate) where_.push(predicate);
    } else if (field) {
      if (!spec.enabled) {
        ignored.push({ param: key, reason: "disabled", at: index });
        return;
      }
      if (!(spec.allowlist ?? []).includes(field[1])) {
        ignored.push({ param: key, reason: columns.has(field[1]) ? "not_allowed" : "unknown", at: index });
        return;
      }
      if (strict && field[1].includes(".")) {
        // Strict searches root fields only; a relation key is switched off, not unknown.
        ignored.push({ param: key, reason: "disabled", at: index });
        return;
      }
      const predicate = termFor(value, field[1]);
      if (predicate) where_.push(predicate);
    } else if (filter) {
      const declared = (input.table.filters ?? []).find((f) => f.name === filter[1]);
      if (!declared) {
        ignored.push({ param: key, reason: "unknown", at: index });
        return;
      }
      if (declared.strategy !== "exact") {
        fail(`${where}: the oracle only implements exact filters`);
        return;
      }
      where_.push(`t.${quote(declared.column)} = ?`);
      args.push(value);
    } else if (key !== "strict") {
      fail(`${where}: the oracle does not handle ${key}`);
    }
  });

  const sql = `SELECT t.${quote(input.resource.key)} AS id FROM ${quote(input.resource.table)} t WHERE ${allOf(where_)} ORDER BY 1`;
  const ids = db.prepare(sql).all(...args).map((row) => row.id);
  db.close();
  expectEqual(`${where}: expected_ids`, ids, manifest.expected_ids);
  const reported = ignored.sort((a, b) => a.at - b.at).map(({ at, ...entry }) => entry);
  expectEqual(`${where}: expected_ignored`, reported, manifest.expected_ignored ?? []);
}

// ---------------------------------------------------------------- widget query (D72)

/** The `features` flag that owns a bare table query key, or null when no flag does. */
function widgetFeatureOf(bare) {
  if (bare === "page" || bare === "perPage") return "pagination";
  if (bare === "sort") return "sort";
  if (/^filter\[[^\[\]]+\](\[[^\[\]]*\])*$/.test(bare)) return "filters";
  if (bare === "search" || bare === "strict" || /^search\[[^\[\]]+\]$/.test(bare)) return "search";
  return null;
}

const NAMESPACED_REST = /^([A-Za-z]+)\]((?:\[[^\[\]]*\])*)$/;
const BARE_KEY = /^([A-Za-z]+)((?:\[[^\[\]]*\])*)$/;

/** Page query → query of the lazy widget `url`: flat string match on the prefix `{id}[`. */
function widgetRead({ widget, features, page }) {
  if (features.history !== true) return [];
  const prefix = `${widget}[`;
  const out = [];
  for (const [key, value] of page) {
    if (!key.startsWith(prefix)) continue;
    const match = NAMESPACED_REST.exec(key.slice(prefix.length));
    if (!match) continue;
    const bare = match[1] + match[2];
    const feature = widgetFeatureOf(bare);
    if (feature && features[feature] === true) out.push([bare, value]);
  }
  return out;
}

/** Page query + widget state (bare pairs) → new page query: own keys replaced, others kept in order. */
function widgetWrite({ widget, features, page, state }) {
  if (features.history !== true) return page;
  const prefix = `${widget}[`;
  const out = page.filter(([key]) => !key.startsWith(prefix));
  for (const [bare, value] of state) {
    const feature = widgetFeatureOf(bare);
    const match = BARE_KEY.exec(bare);
    if (!feature || features[feature] !== true || !match) continue;
    out.push([`${prefix}${match[1]}]${match[2]}`, value]);
  }
  return out;
}

/** D74: the page query as the WHATWG urlencoded serializer writes it. */
function widgetSerialize({ page }) {
  return new URLSearchParams(page).toString();
}

// ---------------------------------------------------------------- driver

const DEV_REDACTION = "fixtures/dev-mcp/defs/redaction/valid/keys.json";
let devTable;
function devRedaction() {
  devTable ??= loadJson(join(root, DEV_REDACTION)).value;
  return devTable;
}

// D248 item 5: the table names every declared property once, and no access case's expected
// payload keeps a value of its seed or one of its leak values after redaction.
function checkDevRedaction() {
  const table = devRedaction();
  const declared = new Set();
  (function collect(node) {
    if (Array.isArray(node)) return node.forEach(collect);
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if ((key === "properties" || key === "patternProperties") && value && typeof value === "object") Object.keys(value).forEach((name) => declared.add(name));
      collect(value);
    }
  })(listFiles(join(root, "schema"), (name) => name.endsWith(".schema.json") && !name.startsWith("case") && !name.startsWith("dev-mcp.") && !name.startsWith("change-log.")).map((path) => loadJson(path).value));
  const keep = new Set(table.keep);
  const data = new Set(table.data);
  for (const name of declared) {
    checked += 1;
    if (!keep.has(name) && !data.has(name)) fail(`${DEV_REDACTION}: declared property ${name} is in neither keep nor data (D248 item 5)`);
  }
  for (const name of [...keep, ...data]) if (!declared.has(name)) fail(`${DEV_REDACTION}: ${name} is not a property of a wire schema (D248 item 5)`);
  for (const name of keep) if (data.has(name)) fail(`${DEV_REDACTION}: ${name} is in both keep and data (D248 item 5)`);
  for (const name of [...table.hrefs, ...table.flags, ...table.recordRoot]) if (!keep.has(name)) fail(`${DEV_REDACTION}: ${name} in hrefs, flags or recordRoot must be in keep (D248 item 5)`);

  const accessDir = join(fixturesDir, "access");
  for (const name of readdirSync(accessDir).sort()) {
    const dir = join(accessDir, name);
    const seedPath = join(dir, "seed.sql");
    const input = readText(join(dir, "input.json"));
    const manifest = loadJson(join(dir, "case.json")).value;
    const seed = existsSync(seedPath) ? readText(seedPath) : "";
    const literals = [...seed.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replaceAll("''", "'"))
      .filter((text) => [...text].length >= 4 && !input.includes(JSON.stringify(text).slice(1, -1)));
    const scan = (label, actor, payload) => {
      const leaks = (manifest.leaks ?? []).filter((leak) => !leak.steps && (!leak.actors || leak.actors.includes(actor))).flatMap((leak) => leak.values);
      const answer = JSON.stringify(devSchema(payload, table));
      for (const value of new Set([...literals, ...leaks])) {
        checked += 1;
        if (answer.includes(JSON.stringify(value).slice(1, -1))) fail(`fixtures/access/${name}/${label}: page-schema keeps ${JSON.stringify(value)} (D248 item 5)`);
      }
    };
    for (const file of readdirSync(dir).filter((f) => /^expected\.[^.]+(?:\.[a-z][a-z0-9-]*)?\.schema\.json$/.test(f)).sort()) {
      scan(file, file.split(".")[1], loadJson(join(dir, file)).value);
    }
    // Inline bodies of GET steps that answer a payload kind page-schema accepts (D248 item 4).
    const requests = loadJson(join(dir, "request.json")).value;
    const methods = new Map((requests.steps ?? []).map((step) => [step.id, step.method]));
    for (const file of readdirSync(dir).filter((f) => /^expected\.[^.]+\.protocol\.json$/.test(f)).sort()) {
      const actor = file.split(".")[1];
      for (const step of loadJson(join(dir, file)).value.steps ?? []) {
        const body = step.body;
        if (methods.get(step.id) === "GET" && body && ["table", "form", "dashboard", "detail"].includes(body.kind)) scan(`${file} step ${step.id}`, actor, body);
      }
    }
    for (const file of readdirSync(dir).filter((f) => /^expected\..*\.json$/.test(f) && !/\.(schema|protocol|rows)\.json$/.test(f)).sort()) {
      const body = loadJson(join(dir, file)).value;
      if (body && typeof body === "object" && ["table", "form", "dashboard", "detail"].includes(body.kind)) scan(file, file.split(".")[1], body);
    }
  }
}

function fail(message) {
  failed += 1;
  console.error(message);
}

for (const file of listFiles(fixturesDir, (name) => name === "case.json")) {
  const loaded = loadJson(file);
  if (!loaded.ok) {
    fail(`${rel(root, file)}: not JSON`);
    continue;
  }
  const manifest = loaded.value;
  const where = rel(root, file);
  const expectedId = rel(fixturesDir, dirname(file));
  if (manifest.id !== expectedId) {
    fail(`${where}: id ${manifest.id} must be the case directory ${expectedId}`);
  }
  switch (manifest.kind) {
    case "scenario":
      break;
    case "search":
      runSearchCase(where, dirname(file), manifest);
      break;
    case "money": {
      const formats = manifest.vectors.some((vector) => vector.op === "format");
      if (formats && !manifest.data?.cldr) fail(`${where}: format vectors need data.cldr and data.icu in the manifest`);
      if (manifest.vectors.some((v) => v.op !== "format") && manifest.data?.iso4217 !== ISO_4217_EDITION) {
        fail(`${where}: data.iso4217 must be ${ISO_4217_EDITION}, the ISO 4217 edition of the oracle table`);
      }
      const compareFormatted = formats ? dataMatches(where, manifest, ["cldr", "icu"]) : true;
      manifest.vectors.forEach((vector, i) => checkMoney(`${where} vectors[${i}]`, vector, compareFormatted));
      break;
    }
    case "phone": {
      if (!manifest.data?.libphonenumber) fail(`${where}: phone vectors need data.libphonenumber in the manifest`);
      const compareDisplay = dataMatches(where, manifest, ["libphonenumber"]);
      manifest.vectors.forEach((vector, i) => {
        const result = parsePhone(vector.input);
        const expected = vector.error ? { error: vector.error } : { expected: vector.expected };
        if (!compareDisplay && result.expected && expected.expected) {
          // Display strings follow the metadata; the wire value is still compared.
          skipped += 1;
          expectEqual(`${where} vectors[${i}] value`, result.expected.value, expected.expected.value);
        } else {
          expectEqual(`${where} vectors[${i}]`, result, expected);
        }
      });
      break;
    }
    case "mask":
      manifest.vectors.forEach((vector, i) => {
        expectEqual(`${where} vectors[${i}]`, applyMask(vector.input.mask, vector.input.value), vector.expected);
      });
      break;
    case "documentTitle":
      manifest.vectors.forEach((vector, i) => {
        expectEqual(`${where} vectors[${i}]`, documentTitle(vector.input), vector.expected);
      });
      break;
    case "cspStrict":
      manifest.vectors.forEach((vector, i) => {
        expectEqual(`${where} vectors[${i}]`, cspStrictProblems(vector.input).length === 0, vector.expected);
      });
      break;
    case "cookieStrict":
      manifest.vectors.forEach((vector, i) => {
        expectEqual(`${where} vectors[${i}]`, setCookiesStrictProblems(vector.input.setCookie, vector.input.now, vector.input.deviceCookie).length === 0, vector.expected);
      });
      break;
    case "cookieRememberDevice":
      manifest.vectors.forEach((vector, i) => {
        expectEqual(`${where} vectors[${i}]`, rememberDeviceProblems(vector.input.setCookie, vector.input.now, vector.input.device).length === 0, vector.expected);
      });
      break;
    case "cookieTwinNames":
      manifest.vectors.forEach((vector, i) => {
        expectEqual(`${where} vectors[${i}]`, twinCookieNames(vector.input.setCookie, vector.input.now), vector.expected);
      });
      break;
    case "exportCell":
      manifest.vectors.forEach((vector, i) => {
        expectEqual(`${where} vectors[${i}]`, csvField(vector.input.value, { number: vector.input.number === true, delimiter: vector.input.delimiter ?? "," }), vector.expected);
      });
      break;
    case "exportFilename":
      manifest.vectors.forEach((vector, i) => {
        expectEqual(`${where} vectors[${i}]`, exportDisposition(vector.input.base, vector.input.date, vector.input.format), vector.expected);
      });
      break;
    case "sort":
      manifest.vectors.forEach((vector, i) => {
        expectEqual(`${where} vectors[${i}]`, sortPages(vector.input), vector.expected);
      });
      break;
    case "widgetQuery":
      manifest.vectors.forEach((vector, i) => {
        const run = { read: widgetRead, write: widgetWrite, serialize: widgetSerialize }[vector.op];
        expectEqual(`${where} vectors[${i}]`, run(vector.input), vector.expected);
      });
      break;
    case "devSchema":
      manifest.vectors.forEach((vector, i) => {
        expectEqual(`${where} vectors[${i}]`, devSchema(vector.input.payload, devRedaction()), vector.expected);
      });
      break;
    case "devDocsPage":
      manifest.vectors.forEach((vector, i) => {
        expectEqual(`${where} vectors[${i}]`, devDocsPage(vector.input.page, vector.input.markdown, vector.input.fallbackTitle), vector.expected);
      });
      break;
    case "devDocsSearch":
      manifest.vectors.forEach((vector, i) => {
        expectEqual(`${where} vectors[${i}]`, devSearch(vector.input.indexes, vector.input.query, vector.input.area), vector.expected);
      });
      break;
    case "changeLogSecret":
      manifest.vectors.forEach((vector, i) => {
        expectEqual(`${where} vectors[${i}]`, changeLogSecret(vector.input.name), vector.expected);
      });
      break;
    default:
      fail(`${where}: unknown case kind ${manifest.kind}`);
  }
}

checkDevRedaction();

if (failed > 0) {
  console.error(`check-vectors: ${failed} failure(s)`);
  process.exit(1);
}
const skippedNote = skipped > 0 ? `, ${skipped} data-dependent output(s) skipped` : "";
console.log(
  `check-vectors: ${checked} expectation(s) hold${skippedNote} (Node ${process.versions.node}, ICU ${runtimeData.icu}, CLDR ${runtimeData.cldr}, libphonenumber-js ${runtimeData.libphonenumber}, ISO 4217 ${ISO_4217_EDITION})`,
);
