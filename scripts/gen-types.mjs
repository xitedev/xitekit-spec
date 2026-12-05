// Generates types/index.d.ts from schema/*.schema.json. CI regenerates and fails on a diff.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { compile } from "json-schema-to-typescript";
import { listFiles, readText, root, schemaDir } from "./lib.mjs";

const files = listFiles(schemaDir, (name) => name.endsWith(".schema.json"));
const version = readText(join(root, "SPEC_VERSION")).trim();

// One bundle root so every schema is dereferenced once and each titled type is declared once.
const bundle = {
  title: "XitekitSpec",
  description: "Index of every root schema; not a wire type.",
  type: "object",
  properties: Object.fromEntries(files.map((file) => [basename(file, ".schema.json"), { $ref: `./${basename(file)}` }])),
  additionalProperties: false,
};

const generated = await compile(bundle, "XitekitSpec", {
  cwd: schemaDir,
  bannerComment: `/* Generated from schema/*.schema.json by scripts/gen-types.mjs for spec ${version}. Do not edit. */`,
  additionalProperties: false,
  unreachableDefinitions: true,
  strictIndexSignatures: true,
  enableConstEnums: false,
  style: { printWidth: 100, singleQuote: false, semi: true, trailingComma: "all" },
});
// A closed object without properties (`additionalProperties: false`, e.g. `GlobalCommandRequest`,
// D39) comes out as `interface X {}`, which TypeScript reads as "any non-null value". Emit
// `Record<string, never>` instead, so a key in the body is a type error, as it is for the schema.
const ts = generated.replace(/^export interface (\w+) \{\}$/gm, "export type $1 = Record<string, never>;");

const out = join(root, "types", "index.d.ts");
if (process.argv.includes("--check")) {
  if (!existsSync(out) || readText(out) !== ts) {
    console.error("gen-types: types/index.d.ts is stale; run npm run gen:types");
    process.exit(1);
  }
  console.log("gen-types: types/index.d.ts is up to date");
} else {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, ts);
  console.log(`gen-types: wrote types/index.d.ts (${ts.split("\n").length} lines)`);
}
