import { basename, join } from "node:path";
import { listFiles, loadJson, loadSchemas, rel, resolveRef, root } from "./lib.mjs";

const i18nDir = join(root, "i18n");
const LOCALES = ["en", "uk", "ru", "ka"];
const PLACEHOLDER = /\{([a-z][a-zA-Z0-9_]*)\}/g;

let failed = 0;
function fail(message) {
  failed += 1;
  console.error(message);
}

const placeholders = (text) => [...text.matchAll(PLACEHOLDER)].map((m) => m[1]).sort();

const { ajv, ids, errors } = loadSchemas();
errors.forEach(fail);
const validate = ajv.getSchema(resolveRef(ids, "i18n"));

const dictionaries = new Map();
for (const file of listFiles(i18nDir, (name) => name.endsWith(".json"))) {
  const where = rel(root, file);
  const loaded = loadJson(file);
  if (!loaded.ok) {
    fail(`${where}: not JSON`);
    continue;
  }
  if (!validate(loaded.value)) {
    fail(`${where}: ${ajv.errorsText(validate.errors)}`);
  }
  dictionaries.set(basename(file, ".json"), loaded.value);
}

for (const locale of LOCALES) {
  if (!dictionaries.has(locale)) fail(`i18n/${locale}.json is missing`);
}
const en = dictionaries.get("en") ?? {};
for (const [locale, dict] of dictionaries) {
  if (!LOCALES.includes(locale)) fail(`i18n/${locale}.json: locale is not listed in check-i18n`);
  if (locale === "en") continue;
  for (const key of Object.keys(en)) {
    if (!(key in dict)) {
      fail(`i18n/${locale}.json: missing ${key}`);
    } else if (JSON.stringify(placeholders(dict[key])) !== JSON.stringify(placeholders(en[key]))) {
      fail(`i18n/${locale}.json: ${key} placeholders ${placeholders(dict[key])} differ from en ${placeholders(en[key])}`);
    }
  }
  for (const key of Object.keys(dict)) {
    if (!(key in en)) fail(`i18n/${locale}.json: ${key} is not in en.json`);
  }
}

if (failed > 0) {
  console.error(`check-i18n: ${failed} failure(s)`);
  process.exit(1);
}
const ui = Object.keys(en).filter((key) => key.startsWith("ui.")).length;
console.log(`check-i18n: ${dictionaries.size} locale(s), ${Object.keys(en).length} keys (${ui} ui.*) in parity with en`);
