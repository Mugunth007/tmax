/**
 * @file module-registry.ts
 * @description T-Lisp module registry for Guile/Racket-style module system
 */

import type { TLispEnvironment, TLispValue } from "./types.ts";

/**
 * Metadata for a single module import within a scope
 */
export interface ModuleImport {
  moduleName: string;
  alias: string;
  importedSymbols?: Set<string>;
}

/**
 * Record for a registered module
 */
export interface ModuleRecord {
  name: string;
  env: TLispEnvironment;
  exports: Set<string>;
  sourcePath: string;
  state: "loading" | "loaded" | "failed";
  /** The exact text that was loaded (RFC-043, Phase 1). It is kept as long as the module is loaded. */
  revision?: import("./source-identity.ts").SourceRevision;
}

export interface ModuleExportRecord {
  publicName: string;
  exportName: string;
  moduleName: string;
  value: any;
  env: TLispEnvironment;
}

/**
 * Module registry — maps module names to environments, export sets, and loading state.
 */
export class ModuleRegistry {
  private modules: Map<string, ModuleRecord> = new Map();
  private providedFeatures: Set<string> = new Set();
  /**
   * Monotonic generation counter, bumped whenever a module is registered or
   * marked loaded. Used as a cheap cache-invalidation token (BUG-78: the M-x
   * candidate-build caches across a session and recomputes only when the
   * command set could have changed — i.e. a module loaded).
   */
  private generation = 0;

  register(name: string, env: TLispEnvironment, exports: Set<string>, sourcePath: string): void {
    this.modules.set(name, {
      name,
      env,
      exports,
      sourcePath,
      state: "loaded",
    });
    this.generation += 1;
    this.exportCache = null;
  }

  /** Current generation — bumps on every module register/load. */
  getGeneration(): number {
    return this.generation;
  }

  /**
   * BUG-79 (#186): cached export index. listExports() rebuilds the whole table
   * (every module × every export, one env-chain lookup each), and it runs on
   * EVERY unqualified cross-module function call (the unique-export fallback in
   * stdlib) — ~10× per keystroke, which was the bulk of the ~19ms/key baseline.
   * The cache is keyed on the generation counter (bumped on every register/
   * load), the same pattern as the M-x candidate cache (ADR-0212). Values are
   * the function objects bound at module load; mid-session re-definition of an
   * exported symbol inside a module env without a re-load would read stale —
   * no shipped path does that (loads and require-module both bump).
   */
  private exportCache: ModuleExportRecord[] | null = null;

  listExports(): ModuleExportRecord[] {
    if (this.exportCache !== null) return this.exportCache;
    this.exportCache = this.buildExports();
    return this.exportCache;
  }

  private buildExports(): ModuleExportRecord[] {
    const loadedRecords = Array.from(this.modules.values()).filter((record) => record.state === "loaded");

    // BUG-75 (#190): count duplicates only among exports that actually RESOLVE.
    // The markdown aggregator (commands/markdown.tlisp) RE-LISTS every public
    // markdown-* name in its (export ...) form but defines none of them — its
    // env.lookup returns undefined and its entries are (by design) skipped
    // below. Counting the mere LISTING made every markdown command
    // "duplicated", qualifying its publicName to
    // "editor/commands/markdown/<feature>/<name>" — invisible to M-x, which
    // matches on the plain name. Resolution-aware counting keeps the
    // conflict-qualification design (two modules genuinely providing DIFFERENT
    // values for one name) while ignoring list-only re-exporters.
    const resolved = new Map<string, { record: ModuleRecord; value: TLispValue }[]>();
    for (const record of loadedRecords) {
      for (const exportName of record.exports) {
        const value = record.env.lookup(exportName);
        if (value === undefined) continue;
        const bucket = resolved.get(exportName) ?? [];
        bucket.push({ record, value });
        resolved.set(exportName, bucket);
      }
    }

    const result: ModuleExportRecord[] = [];
    for (const [exportName, entries] of resolved) {
      // Same VALUE object in several modules = an intentional re-export of one
      // defun, not a conflict — keep the plain public name.
      const distinctValues = new Set(entries.map((entry) => entry.value));
      for (const { record, value } of entries) {
        const duplicated = distinctValues.size > 1;
        result.push({
          publicName: duplicated ? `${record.name}/${exportName}` : exportName,
          exportName,
          moduleName: record.name,
          value,
          env: record.env,
        });
      }
    }
    return result;
  }

  resolve(name: string): ModuleRecord | undefined {
    return this.modules.get(name);
  }

  /** Register a provided feature (truthful provide/featurep/require — SPEC-003/007). */
  provideFeature(feature: string): void {
    this.providedFeatures.add(feature);
  }

  /** Check whether a feature has been provided. */
  hasFeature(feature: string): boolean {
    return this.providedFeatures.has(feature);
  }

  isLoaded(name: string): boolean {
    const record = this.modules.get(name);
    return record !== undefined && record.state === "loaded";
  }

  setLoading(name: string, env: TLispEnvironment, sourcePath: string): void {
    this.modules.set(name, {
      name,
      env,
      exports: new Set(),
      sourcePath,
      state: "loading",
    });
    this.exportCache = null;
  }

  setLoaded(name: string, exports: Set<string>): void {
    const record = this.modules.get(name);
    if (record) {
      record.exports = exports;
      record.state = "loaded";
      this.generation += 1;
      this.exportCache = null;
    }
  }

  setFailed(name: string): void {
    const record = this.modules.get(name);
    if (record) {
      record.state = "failed";
      this.exportCache = null;
    }
  }

  setSourcePath(name: string, sourcePath: string): void {
    const record = this.modules.get(name);
    if (record) {
      record.sourcePath = sourcePath;
    }
  }

  /**
   * Keep the revision of a module that was loaded.
   * @param name - The module name
   * @param revision - The exact text that was loaded, with the identity of its source
   */
  setRevision(name: string, revision: import("./source-identity.ts").SourceRevision): void {
    const record = this.modules.get(name);
    if (record) {
      record.revision = revision;
    }
  }

  listModules(): ModuleRecord[] {
    return Array.from(this.modules.values());
  }

  allExports(): Map<string, { value: any; moduleName: string; exportName: string; env: TLispEnvironment }> {
    const result = new Map<string, { value: any; moduleName: string; exportName: string; env: TLispEnvironment }>();
    for (const entry of this.listExports()) {
      result.set(entry.publicName, {
        value: entry.value,
        moduleName: entry.moduleName,
        exportName: entry.exportName,
        env: entry.env,
      });
    }
    return result;
  }

  resolveUniqueExport(exportName: string): ModuleExportRecord | "ambiguous" | undefined {
    const matches = this.listExports().filter((entry) => entry.exportName === exportName);
    if (matches.length === 0) return undefined;
    if (matches.length > 1) return "ambiguous";
    return matches[0];
  }

  resolvePublicName(publicName: string): ModuleExportRecord | undefined {
    const direct = this.listExports().find((entry) => entry.publicName === publicName);
    if (direct) return direct;

    const loadedRecords = Array.from(this.modules.values())
      .filter((record) => record.state === "loaded")
      .sort((left, right) => right.name.length - left.name.length);

    for (const record of loadedRecords) {
      const prefix = `${record.name}/`;
      if (!publicName.startsWith(prefix)) continue;
      const exportName = publicName.slice(prefix.length);
      if (!record.exports.has(exportName)) return undefined;
      const value = record.env.lookup(exportName);
      if (value === undefined) return undefined;
      return {
        publicName,
        exportName,
        moduleName: record.name,
        value,
        env: record.env,
      };
    }

    return undefined;
  }
}
