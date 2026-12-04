// Reference oracle for the codec and search cases: recomputes every expected value and
// fails on any difference. It documents the semantics, it is not a backend.
import { DatabaseSync } from "node:sqlite";
import { dirname, resolve } from "node:path";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { fixturesDir, listFiles, loadJson, readText, rel, root } from "./lib.mjs";

let failed = 0;
let checked = 0;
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

const ISO_4217 = new Set(Intl.supportedValuesOf("currency"));
const AMOUNT_INPUT = /^(-)?([0-9]+)(?:\.([0-9]+))?$/;

function exponent(currency) {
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
  if (!/^[A-Z]{3}$/.test(currency) || !ISO_4217.has(currency)) {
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
  const digits = scale ?? exponent(money.currency);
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

function checkMoney(where, vector) {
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
      expectEqual(where, format(vector.input), vector.expected);
      return;
    default:
      fail(`${where}: unknown money op ${vector.op}`);
  }
}

// ---------------------------------------------------------------- phone

// Calling codes without a region (ITU non-geographic numbering). The contract rejects them.
const NON_GEOGRAPHIC = new Set(["800", "808", "870", "878", "881", "882", "883", "888", "979"]);

function parsePhone({ text, country }) {
  const parsed = parsePhoneNumberFromString(text, country);
  if (!parsed) {
    return { error: "not_a_number" };
  }
  if (NON_GEOGRAPHIC.has(parsed.countryCallingCode)) {
    return { error: "non_geographic" };
  }
  if (!parsed.isValid() || !parsed.country) {
    return { error: "invalid_number" };
  }
  return {
    expected: {
      value: { number: parsed.number, country: parsed.country },
      international: parsed.formatInternational(),
      national: parsed.formatNational(),
      uri: parsed.getURI(),
    },
  };
}

// ---------------------------------------------------------------- search

const NORMALIZERS = {
  digits: (value) => value.replace(/[^0-9]/g, ""),
  alnum_upper: (value) => value.replace(/[^A-Za-z0-9]/g, "").toUpperCase(),
};
const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const escapeLike = (value) => value.replace(/[\\%_]/g, (c) => `\\${c}`);

function openDatabase(seedPath) {
  const db = new DatabaseSync(":memory:");
  const text = (fn) => (value) => (value === null ? null : fn(String(value)));
  // SQLite lower() folds ASCII only; the contract folds every letter, like LOWER() on mysql/pgsql.
  db.function("xk_lower", { deterministic: true }, text((v) => v.toLowerCase()));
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
 */
function fieldPredicate(ctx, field, token, how, args) {
  const [relationName, column] = field.includes(".") ? field.split(".") : [null, field];
  const normalizer = how.normalize ? ctx.spec.normalize?.[field] : undefined;
  let term = normalizer ? NORMALIZERS[normalizer](token) : token;
  if (term === "") {
    return null;
  }
  term = term.toLowerCase();
  const target = relationName ? `r.${quote(column)}` : `t.${quote(column)}`;
  const expr = `xk_lower(${normalizer ? `xk_${normalizer}(${target})` : target})`;
  let predicate;
  if (how.op === "eq") {
    predicate = `${expr} = ?`;
    args.push(term);
  } else if (how.op === "pattern") {
    predicate = `${expr} LIKE ?`;
    args.push(term);
  } else {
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
const tokens = (text) => text.split(/\s+/).filter(Boolean);

function hybridTerm(ctx, term, fields, args) {
  const exact = fields === null ? ctx.spec.exact ?? [] : [];
  const searched = fields ?? [...(ctx.spec.fields ?? []), ...(ctx.spec.relations ?? []).flatMap((r) => r.fields.map((f) => `${r.path}.${f}`))];
  const fragments = fields === null && ctx.spec.splitByComma ? term.split(",").map((f) => f.trim()).filter(Boolean) : [term];
  return anyOf(
    fragments.map((fragment) => {
      const perToken = tokens(fragment).map((token) =>
        anyOf([
          ...searched.map((field) => fieldPredicate(ctx, field, token, { op: "like", normalize: true }, args)),
          ...exact.map((field) => fieldPredicate(ctx, field, token, { op: "eq", normalize: true }, args)),
        ].filter(Boolean)),
      );
      const match = allOf(perToken);
      if (fields === null && ctx.spec.keyExact && /^[0-9]+$/.test(fragment)) {
        args.push(Number(fragment));
        return `(${match} OR t.${quote(ctx.input.resource.key)} = ?)`;
      }
      return match;
    }),
  );
}

function exactTerm(ctx, term, fields, args) {
  const searched = fields ?? [...(ctx.spec.fields ?? []), ...(ctx.spec.relations ?? []).flatMap((r) => r.fields.map((f) => `${r.path}.${f}`))];
  return anyOf(searched.map((field) => fieldPredicate(ctx, field, term, { op: "eq", normalize: true }, args)).filter(Boolean));
}

function strictTerm(ctx, term, fields, args) {
  const searched = fields ?? ctx.spec.fields ?? [];
  return anyOf(searched.map((field) => fieldPredicate(ctx, field, term, { op: "pattern", normalize: false }, args)).filter(Boolean));
}

function runSearchCase(where, dir, manifest) {
  const input = loadJson(resolve(dir, manifest.input)).value;
  const actors = manifest.actors ? loadJson(resolve(dir, manifest.actors)).value : {};
  const db = openDatabase(resolve(dir, manifest.seed));
  const spec = manifest.spec;
  const ctx = { spec, input };
  const { path, params } = parseQuery(manifest.url);
  if (path !== input.table.url) {
    fail(`${where}: url path ${path} is not the table url ${input.table.url}`);
  }
  const columns = new Set(input.table.columns.map((c) => c.name));
  const ignored = [];
  const where_ = [];
  const args = [];

  if (manifest.actor) {
    const actor = actors[manifest.actor];
    if (!actor) {
      fail(`${where}: actor ${manifest.actor} is not in ${manifest.actors}`);
    } else if (!actor.abilities.includes(input.scope.bypass)) {
      for (const condition of input.scope.where) {
        where_.push(`t.${quote(condition.column)} = ?`);
        args.push(actor.attributes[condition.actor]);
      }
    }
  }

  let strict = spec.mode === "strict";
  if (params.some(([key]) => key === "strict")) {
    const value = params.find(([key]) => key === "strict")[1];
    if (spec.strictToggle) {
      strict = value === "1";
    } else {
      ignored.push({ param: "strict", value, reason: "disabled", at: params.findIndex(([key]) => key === "strict") });
    }
  }
  const termFor = (term, fields) => {
    const trimmed = term.trim();
    if (trimmed === "" || trimmed.length < (spec.minLength ?? 0)) {
      return null;
    }
    if (strict) {
      return strictTerm(ctx, trimmed, fields, args);
    }
    return spec.mode === "exact" ? exactTerm(ctx, trimmed, fields, args) : hybridTerm(ctx, trimmed, fields, args);
  };

  params.forEach(([key, value], index) => {
    const field = /^search\[([^\]]+)\]$/.exec(key);
    const filter = /^filter\[([^\]]+)\]$/.exec(key);
    if (key === "search") {
      const predicate = spec.enabled ? termFor(value, null) : null;
      if (predicate) where_.push(predicate);
    } else if (field) {
      if (!(spec.allowlist ?? []).includes(field[1])) {
        ignored.push({ param: key, reason: columns.has(field[1]) ? "not_allowed" : "unknown", at: index });
        return;
      }
      const predicate = termFor(value, [field[1]]);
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

// ---------------------------------------------------------------- driver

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
    case "money":
      manifest.vectors.forEach((vector, i) => checkMoney(`${where} vectors[${i}]`, vector));
      break;
    case "phone":
      manifest.vectors.forEach((vector, i) => {
        const result = parsePhone(vector.input);
        expectEqual(`${where} vectors[${i}]`, result, vector.error ? { error: vector.error } : { expected: vector.expected });
      });
      break;
    default:
      fail(`${where}: unknown case kind ${manifest.kind}`);
  }
}

if (failed > 0) {
  console.error(`check-vectors: ${failed} failure(s)`);
  process.exit(1);
}
console.log(`check-vectors: ${checked} expectation(s) hold (Node ${process.versions.node}, ICU ${process.versions.icu}, CLDR ${process.versions.cldr})`);
