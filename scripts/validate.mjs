import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  classifyFixture,
  fixturesDir,
  listFiles,
  loadJson,
  loadSchemas,
  rel,
  resolveRef,
  root,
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

const coverage = new Map([...ids.keys()].map((schemaId) => [schemaId, { valid: 0, invalid: 0 }]));
const validatorCache = new Map();
function validatorFor(ref) {
  if (!validatorCache.has(ref)) {
    const uri = resolveRef(ids, ref);
    validatorCache.set(ref, uri ? ajv.getSchema(uri) ?? null : null);
  }
  return validatorCache.get(ref);
}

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

  const ok = validate(loaded.value);
  if (target.expectValid && !ok) {
    fail(`expected valid, but failed: ${relPath} (${target.ref})`, validate.errors);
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
    }
  }
}

for (const [schemaId, counts] of coverage) {
  if (counts.valid === 0 || counts.invalid === 0) {
    fail(
      `schema/${schemaId}.schema.json needs at least one valid and one invalid fixture (has ${counts.valid} valid, ${counts.invalid} invalid)`,
    );
  }
}

console.log(`checked ${files.length} fixture files against ${ids.size} schemas in ${rel(root, fixturesDir)}/`);
process.exit(failed === 0 ? 0 : 1);
