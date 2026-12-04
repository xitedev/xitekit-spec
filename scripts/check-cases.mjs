// Structural checks for conformance cases that JSON Schema cannot express:
// file completeness, step alignment, leak scan, table/form lint and seed execution.
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fixturesDir, listFiles, loadJson, readText, rel, root } from "./lib.mjs";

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

/** Every string anywhere in `value`, skipping `meta.ignored` (an echo of client input). */
function strings(value, out = [], path = []) {
  if (typeof value === "string") {
    out.push(value);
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

    // effects describe server state, so only response bodies and body files are client-visible.
    const visible = [...files].filter(([name]) => !name.endsWith(".protocol.json")).map(([, value]) => value);
    const haystack = [...visible, ...protocol.steps.map((s) => s.body ?? null)].flatMap((v) => strings(v));
    for (const leak of manifest.leaks ?? []) {
      if (!leak.actors.includes(actor)) continue;
      for (const value of leak.values) {
        const hit = haystack.find((s) => s.includes(value));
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
