import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fixturesDir = join(root, "fixtures");

const DATETIME =
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})$/;

function listJsonFiles(dir) {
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

function sortKeys(value) {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortKeys(value[key]);
    }
    return out;
  }
  return value;
}

function canonicalString(value) {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

function collectTimeErrors(value, path, errors) {
  if (typeof value === "string") {
    if (DATETIME.test(value) && !value.endsWith("Z")) {
      errors.push(`${path}: datetime must be UTC RFC 3339 with Z, got ${value}`);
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

let failed = 0;
const files = listJsonFiles(fixturesDir);

if (files.length === 0) {
  console.error("no fixture JSON files found");
  process.exit(1);
}

for (const file of files) {
  const rel = relative(root, file);
  const raw = readFileSync(file, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    failed += 1;
    console.error(`${rel}: not JSON (${error.message})`);
    continue;
  }

  const canonical = canonicalString(parsed);
  const timeErrors = [];
  collectTimeErrors(parsed, "$", timeErrors);

  if (raw !== canonical) {
    failed += 1;
    console.error(`${rel}: not canonical JSON`);
  }
  for (const message of timeErrors) {
    failed += 1;
    console.error(`${rel}: ${message}`);
  }
  if (raw === canonical && timeErrors.length === 0) {
    console.log(`canonical ok: ${rel}`);
  }
}

process.exit(failed === 0 ? 0 : 1);
