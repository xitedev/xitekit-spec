import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const canonicalDirs = [join(root, "fixtures"), join(root, "i18n")];
const rejectDir = join(root, "tests", "canonical", "reject");
// `--write` rewrites files into canonical form; it never touches the reject set.
const write = process.argv.includes("--write");

// Loose detector for instant-shaped strings, including the forms the strict
// rule rejects (lowercase T/Z, missing colon in the offset, space separator,
// fractional seconds).
const LOOKS_LIKE_DATETIME =
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt ][0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:[Zz]|[+-][0-9]{2}:?[0-9]{2})$/;

const STRICT_DATETIME =
  /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})Z$/;

function listJsonFiles(dir) {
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
      out.push(...listJsonFiles(path));
    } else if (entry.name.endsWith(".json")) {
      out.push(path);
    }
  }
  return out.sort();
}

function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function isValidUtcInstant(value) {
  const match = STRICT_DATETIME.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12) {
    return false;
  }
  if (hour > 23 || minute > 59 || second > 60) {
    return false;
  }
  const daysInMonth = [
    31,
    isLeapYear(year) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return day >= 1 && day <= daysInMonth[month - 1];
}

function canonicalValue(value, indent) {
  if (value === null) {
    return "null";
  }
  const valueType = typeof value;
  if (valueType === "boolean" || valueType === "number" || valueType === "string") {
    return JSON.stringify(value);
  }
  if (valueType !== "object") {
    throw new Error(`non-JSON value: ${valueType}`);
  }
  const pad = " ".repeat(indent);
  const inner = " ".repeat(indent + 2);
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "[]";
    }
    const parts = value.map((item) => `${inner}${canonicalValue(item, indent + 2)}`);
    return `[\n${parts.join(",\n")}\n${pad}]`;
  }
  const keys = Object.keys(value).sort();
  if (keys.length === 0) {
    return "{}";
  }
  const parts = keys.map(
    (key) => `${inner}${JSON.stringify(key)}: ${canonicalValue(value[key], indent + 2)}`,
  );
  return `{\n${parts.join(",\n")}\n${pad}}`;
}

function canonicalString(value) {
  return `${canonicalValue(value, 0)}\n`;
}

function collectTimeErrors(value, path, errors) {
  if (typeof value === "string") {
    if (LOOKS_LIKE_DATETIME.test(value) && !isValidUtcInstant(value)) {
      errors.push(
        `${path}: datetime must be a valid UTC RFC 3339 instant with uppercase T/Z and no fraction, got ${value}`,
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      collectTimeErrors(item, `${path}[${index}]`, errors);
    });
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      collectTimeErrors(child, `${path}.${key}`, errors);
    }
  }
}

function inspect(file) {
  const rel = relative(root, file);
  const raw = readFileSync(file, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return { rel, ok: false, messages: [`${rel}: not JSON (${error.message})`] };
  }
  const canonical = canonicalString(parsed);
  const timeErrors = [];
  // Unit fixtures that must fail schema validation may carry non-canonical instants on purpose.
  if (!/(^|\/)invalid(\/|[^/]*\.json$)/.test(relative(join(root, "fixtures"), file).replaceAll("\\", "/"))) {
    collectTimeErrors(parsed, "$", timeErrors);
  }
  const messages = [];
  if (raw !== canonical) {
    messages.push(`${rel}: not canonical JSON`);
  }
  return { rel, ok: messages.length === 0 && timeErrors.length === 0, messages, timeErrors, canonical, raw };
}

function report(file) {
  const result = inspect(file);
  if (result.canonical === undefined) {
    return result;
  }
  const { rel, timeErrors, canonical, raw } = result;
  const messages = [];
  if (raw !== canonical) {
    if (write) {
      writeFileSync(file, canonical);
      console.log(`rewritten: ${rel}`);
    } else {
      messages.push(`${rel}: not canonical JSON`);
    }
  }
  messages.push(...timeErrors.map((message) => `${rel}: ${message}`));
  return { rel, ok: messages.length === 0, messages };
}

let failed = 0;
const fixtureFiles = canonicalDirs.flatMap(listJsonFiles);

if (fixtureFiles.length === 0) {
  console.error("no fixture JSON files found");
  process.exit(1);
}

for (const file of fixtureFiles) {
  const result = report(file);
  if (result.ok) {
    console.log(`canonical ok: ${result.rel}`);
  } else {
    failed += 1;
    for (const message of result.messages) {
      console.error(message);
    }
  }
}

const rejectFiles = listJsonFiles(rejectDir);
if (rejectFiles.length === 0) {
  failed += 1;
  console.error("no canonical reject fixtures found");
}

for (const file of rejectFiles) {
  const result = inspect(file);
  if (result.ok) {
    failed += 1;
    console.error(`${result.rel}: expected to fail canonical or datetime check`);
  } else {
    console.log(`reject ok: ${result.rel}`);
  }
}

process.exit(failed === 0 ? 0 : 1);
