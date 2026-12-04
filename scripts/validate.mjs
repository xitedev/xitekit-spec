import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const schemaDir = join(root, "schema");
const fixturesDir = join(root, "fixtures");

function listFiles(dir, predicate) {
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

function loadJson(path) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(path, "utf8")) };
  } catch (error) {
    return { ok: false, error };
  }
}

function schemaIdFromFile(path) {
  return relative(schemaDir, path).replace(/\.schema\.json$/, "");
}

function expectInvalid(path) {
  const rel = relative(fixturesDir, path).replaceAll("\\", "/");
  const base = rel.split("/").pop() ?? rel;
  return rel.includes("/invalid/") || base.startsWith("invalid");
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);

let failed = 0;

const schemaFiles = listFiles(schemaDir, (name) => name.endsWith(".schema.json"));
if (schemaFiles.length === 0) {
  console.error("no schemas found");
  process.exit(1);
}

const validators = new Map();

for (const file of schemaFiles) {
  const rel = relative(root, file);
  const loaded = loadJson(file);
  if (!loaded.ok) {
    failed += 1;
    console.error(`${rel}: not JSON (${loaded.error.message})`);
    continue;
  }
  const schema = loaded.value;
  if (schema.$schema !== "https://json-schema.org/draft/2020-12/schema") {
    failed += 1;
    console.error(`${rel}: $schema must be JSON Schema 2020-12`);
    continue;
  }
  try {
    validators.set(schemaIdFromFile(file), ajv.compile(schema));
    console.log(`schema ok: ${rel}`);
  } catch (error) {
    failed += 1;
    console.error(`${rel}: schema failed meta-validation`);
    console.error(error);
  }
}

const fixtureFiles = listFiles(fixturesDir, (name) => name.endsWith(".json"));
if (fixtureFiles.length === 0) {
  failed += 1;
  console.error("no fixture JSON files found");
}

for (const file of fixtureFiles) {
  const rel = relative(fixturesDir, file).replaceAll("\\", "/");
  const schemaId = rel.split("/")[0];
  const validate = validators.get(schemaId);
  if (!validate) {
    failed += 1;
    console.error(`no schema for fixture ${rel} (expected schema/${schemaId}.schema.json)`);
    continue;
  }

  const loaded = loadJson(file);
  if (!loaded.ok) {
    failed += 1;
    console.error(`${rel}: not JSON (${loaded.error.message})`);
    continue;
  }

  const ok = validate(loaded.value);
  const wantInvalid = expectInvalid(file);

  if (wantInvalid && ok) {
    failed += 1;
    console.error(`expected invalid, but passed: ${rel}`);
  } else if (!wantInvalid && !ok) {
    failed += 1;
    console.error(`expected valid, but failed: ${rel}`);
    console.error(validate.errors);
  } else {
    console.log(`fixture ok: ${rel} (${wantInvalid ? "invalid" : "valid"})`);
  }
}

process.exit(failed === 0 ? 0 : 1);
