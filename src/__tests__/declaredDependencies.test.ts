import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { builtinModules } from "node:module";

/**
 * Every package that runtime code under src/ imports must be declared in
 * package.json. A package that only arrives transitively can vanish or change
 * major version when the dependency that pulls it in is upgraded — zod did
 * exactly that: ~20 routes use the v4-only `z.looseObject`, and zod was only
 * in the tree as a devOptional transitive of @serwist/*.
 *
 * Tests (src/__tests__) are skipped; type-only imports are skipped (erased at
 * build time).
 */

const ROOT = path.resolve(__dirname, "../..");
const SRC = path.join(ROOT, "src");

// Pre-existing gaps: imported by src/lib/garmin/auth-mfa.ts and present only
// as production transitives of garmin-connect. This list may only shrink.
const KNOWN_TRANSITIVE = new Set(["axios", "qs"]);

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const runtimeDeps = new Set(Object.keys(pkg.dependencies ?? {}));
const declared = new Set([...runtimeDeps, ...Object.keys(pkg.devDependencies ?? {})]);
const builtins = new Set(builtinModules);

const IMPORT_RE =
  /(?:^|\n)\s*(?:import|export)\s+(type\s+)?[^'"]*?from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g;

function packageName(spec: string): string | null {
  if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("@/")) return null;
  if (spec.startsWith("node:")) return null;
  const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
  return builtins.has(name) ? null : name;
}

function collectImports(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "__tests__") continue;
        walk(full);
      } else if (/\.(ts|tsx|mts|js|mjs)$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name)) {
        const text = fs.readFileSync(full, "utf8");
        for (const m of text.matchAll(IMPORT_RE)) {
          if (m[1]) continue; // `import type … from`
          const spec = m[2] ?? m[3] ?? m[4] ?? m[5];
          const name = spec ? packageName(spec) : null;
          if (!name) continue;
          const files = found.get(name) ?? [];
          files.push(path.relative(ROOT, full));
          found.set(name, files);
        }
      }
    }
  };
  walk(SRC);
  return found;
}

const imports = collectImports();

describe("package.json declares what src imports", () => {
  it("declares zod as a runtime dependency", () => {
    expect(imports.has("zod")).toBe(true);
    expect(runtimeDeps.has("zod")).toBe(true);
    expect(pkg.dependencies?.zod).toMatch(/^\^?4\./);
  });

  it("declares every directly imported package", () => {
    const missing = [...imports.keys()]
      .filter((name) => !declared.has(name) && !KNOWN_TRANSITIVE.has(name))
      .map((name) => `${name} (${imports.get(name)![0]})`);
    expect(missing).toEqual([]);
  });

  it("KNOWN_TRANSITIVE has no stale entries", () => {
    const stale = [...KNOWN_TRANSITIVE].filter((name) => declared.has(name) || !imports.has(name));
    expect(stale).toEqual([]);
  });
});
