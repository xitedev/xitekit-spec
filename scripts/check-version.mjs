import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

function listSchemaFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listSchemaFiles(path));
    } else if (entry.name.endsWith(".schema.json")) {
      out.push(path);
    }
  }
  return out.sort();
}

let failed = 0;
const version = readFileSync(join(root, "SPEC_VERSION"), "utf8").trim();

if (!SEMVER.test(version)) {
  failed += 1;
  console.error(`SPEC_VERSION is not semver: ${JSON.stringify(version)}`);
} else {
  console.log(`SPEC_VERSION ok: ${version}`);
}

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (pkg.version !== version) {
  failed += 1;
  console.error(`package.json version ${pkg.version} != SPEC_VERSION ${version}`);
} else {
  console.log("package.json version matches SPEC_VERSION");
}

const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
const heading = `## [${version}]`;
if (!changelog.includes(heading)) {
  failed += 1;
  console.error(`CHANGELOG.md missing heading ${heading}`);
} else {
  console.log("CHANGELOG.md has matching version heading");
}

const marker = `/${version}/`;
for (const file of listSchemaFiles(join(root, "schema"))) {
  const rel = relative(root, file);
  let schema;
  try {
    schema = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    failed += 1;
    console.error(`${rel}: not JSON (${error.message})`);
    continue;
  }
  if (typeof schema.$id !== "string" || !schema.$id.includes(marker)) {
    failed += 1;
    console.error(`${rel}: $id must include ${marker}`);
  } else {
    console.log(`$id ok: ${rel}`);
  }
}

process.exit(failed === 0 ? 0 : 1);
