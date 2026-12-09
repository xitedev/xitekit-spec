// Builds the GitHub Pages site that serves every released schema at its `$id`
// (https://xitedev.github.io/xitekit-spec/<version>/schema/<file>): every release tag
// `v<major>.<minor>.<patch>` from git, plus the working tree's SPEC_VERSION when it is a release
// that has no tag yet. Pre-release versions are not published. Files are copied byte for byte.
// The build fails when a schema's `$id` is not the URL it is served at, or when the working tree
// carries a tagged version with schemas that differ from the tag (a released `$id` never changes).
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const BASE = "https://xitedev.github.io/xitekit-spec";
const RELEASE = /^[0-9]+\.[0-9]+\.[0-9]+$/;
const FILE = /^[a-z0-9-]+\.schema\.json$/;
const out = resolve(process.argv[2] ?? "_site");
const inside = relative(process.cwd(), out);
if (inside === "" || inside.startsWith("..") || resolve(inside) !== out) throw new Error(`output ${out} must be a directory inside the repository`);
const git = (...args) => execFileSync("git", args, { maxBuffer: 64 * 1024 * 1024 });
const names = (list) => list.filter((f) => f.endsWith(".schema.json")).sort();

const versions = new Map();
for (const tag of git("tag", "--list", "v*").toString("utf8").split("\n").filter(Boolean)) {
  const version = tag.slice(1);
  if (!RELEASE.test(version)) continue;
  const ref = `refs/tags/${tag}`;
  if (git("cat-file", "blob", `${ref}:SPEC_VERSION`).toString("utf8").trim() !== version) throw new Error(`tag ${tag} does not carry SPEC_VERSION ${version}`);
  const files = names(git("ls-tree", "--name-only", `${ref}:schema`).toString("utf8").split("\n"));
  versions.set(version, new Map(files.map((f) => [f, git("cat-file", "blob", `${ref}:schema/${f}`)])));
}

const current = readFileSync("SPEC_VERSION", "utf8").trim();
if (RELEASE.test(current)) {
  const files = new Map(names(readdirSync("schema")).map((f) => [f, readFileSync(join("schema", f))]));
  const tagged = versions.get(current);
  if (tagged === undefined) versions.set(current, files);
  else if (tagged.size !== files.size || [...files].some(([f, bytes]) => !tagged.get(f)?.equals(bytes))) {
    throw new Error(`schema/ differs from tag v${current}: a released version never changes; bump SPEC_VERSION`);
  }
}
if (versions.size === 0) throw new Error("no released version to publish (SPEC_VERSION is a pre-release and no release tag exists)");

const problems = [];
for (const [version, files] of versions) {
  for (const [file, bytes] of files) {
    const want = `${BASE}/${version}/schema/${file}`;
    if (!FILE.test(file)) problems.push(`${version}/schema/${file}: file name is not ${FILE}`);
    else if (JSON.parse(bytes.toString("utf8")).$id !== want) problems.push(`${version}/schema/${file}: $id is not ${want}`);
  }
}
if (problems.length > 0) throw new Error(problems.join("\n"));

rmSync(out, { recursive: true, force: true });
for (const [version, files] of versions) {
  const dir = join(out, version, "schema");
  mkdirSync(dir, { recursive: true });
  for (const [file, bytes] of files) writeFileSync(join(dir, file), bytes);
}

const sorted = [...versions.keys()].sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
const items = sorted.map((v) => `<li>${v}: ${[...versions.get(v).keys()].map((f) => `<a href="${v}/schema/${f}">${f}</a>`).join(", ")}</li>`).join("\n");
writeFileSync(join(out, "index.html"), `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>xitekit-spec schemas</title><meta name="robots" content="noindex"></head>
<body>
<h1>xitekit-spec schemas</h1>
<p>JSON Schemas of each released version, served at their <code>$id</code>. Source: <a href="https://github.com/xitedev/xitekit-spec">xitedev/xitekit-spec</a>.</p>
<ul>
${items}
</ul>
</body>
</html>
`);
console.log(`pages: ${sorted.join(", ")} into ${inside}`);
