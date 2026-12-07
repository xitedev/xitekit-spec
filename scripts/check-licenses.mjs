// Dependency licence allowlist over package-lock.json.
import { readFileSync } from "node:fs";

const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
const allowed = new Set(["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "0BSD", "Python-2.0", "PSF-2.0", "BlueOak-1.0.0"]);
const bad = Object.entries(lock.packages).filter(([path, pkg]) => path && !allowed.has(pkg.license));
for (const [path, pkg] of bad) console.error(`${path}: ${pkg.license ?? "no license field"}`);
if (bad.length) process.exit(1);
console.log(`licenses ok: ${Object.keys(lock.packages).length - 1} packages`);
