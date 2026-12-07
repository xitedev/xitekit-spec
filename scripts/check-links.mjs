// Every relative Markdown link and every backticked repository path in the Markdown files
// at the top level and under docs/ must exist.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

process.chdir(new URL("..", import.meta.url).pathname);

const markdown = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return markdown(path);
    return entry.name.endsWith(".md") ? [path] : [];
  });
const files = [...readdirSync(".").filter((name) => name.endsWith(".md")), ...markdown("docs")];
const TOP = /^(?:SECURITY\.md|CONTRIBUTING\.md|CHANGELOG\.md|README\.md|SPEC_VERSION|LICENSE|package\.json)$/;
const ROOTS = /^(?:docs|schema|scripts|fixtures|i18n|types|tests|\.github)\/(?:[\w./-]*[\w-]\/?)?$/;
// Placeholders and the "docs/02" shorthand for docs/02-schema-contract.md are not paths.
const placeholder = (path) => /[*{}<>]|NNN/.test(path) || path === "docs/02";
const problems = [];

for (const file of files) {
  const text = readFileSync(file, "utf8");
  for (const [, raw] of text.matchAll(/\]\(\s*<?([^)\s>]+)>?[^)]*\)/g)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("#")) continue;
    const target = decodeURIComponent(raw.split(/[#?]/)[0]);
    const path = target.startsWith("/") ? target.slice(1) : join(dirname(file), target);
    if (!existsSync(path)) problems.push(`${file}: link ${raw}`);
  }
  for (const [, path] of text.matchAll(/`([^`\n]+)`/g)) {
    if (!(TOP.test(path) || ROOTS.test(path)) || placeholder(path)) continue;
    if (!existsSync(path)) problems.push(`${file}: path ${path}`);
  }
}

if (problems.length) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log(`links ok: ${files.length} files`);
