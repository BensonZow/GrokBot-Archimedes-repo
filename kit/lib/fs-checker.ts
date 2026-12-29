import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const PINNED_FS_VERSION = 2960;

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..");
const FS_CHECKER_DIR = path.join(REPO_ROOT, "fs-checker");

export const DEFAULT_FSCRIPT_BIN = path.join(FS_CHECKER_DIR, "bin", "fscript");
export const DEFAULT_FRC_CHECK_SCRIPT = path.join(FS_CHECKER_DIR, "check-frc.ts");
export const DEFAULT_FS_STD_DIR = path.join(FS_CHECKER_DIR, "std");

export interface FsDiagnostic {
  severity: "error" | "warning" | "info";
  code: string;
  line: number;
  col: number;
  message: string;
  source: "fscript" | "frc-syntax" | "frc-check";
}

export interface FsCheckResult {
  ok: boolean;
  checkerAvailable: boolean;
  errors: FsDiagnostic[];
  warnings: FsDiagnostic[];
  durationMs: number;
  checkerError?: string;
}

export interface FsCheckOptions {
  fscriptBin?: string;
  frcScript?: string;
  stdDir?: string;
  filePath?: string;
}

const FIX_HINT =
  "Run ./setup.sh to build fs-checker/bin/fscript (from yepher/feature-script-parser) and the CadQuery venv, or check ARCHIMEDES_FSCRIPT_BIN / ARCHIMEDES_FRC_CHECK_SCRIPT / ARCHIMEDES_FS_STD_DIR.";

export function formatFsDiagnostic(d: FsDiagnostic): string {
  const loc = d.line > 0 ? `Line ${d.line}:${d.col}` : "Checker";
  return `${loc} [${d.code}] ${d.message}`;
}

function unavailableResult(reason: string, durationMs: number): FsCheckResult {
  const message = `Local FeatureScript checker failed: ${reason}. Fix: ${FIX_HINT}`;
  return {
    ok: false,
    checkerAvailable: false,
    checkerError: message,
    errors: [{ severity: "error", code: "checker-unavailable", line: 0, col: 0, message, source: "fscript" }],
    warnings: [],
    durationMs,
  };
}

function parseFscriptErrors(output: string): FsDiagnostic[] {
  const errors: FsDiagnostic[] = [];
  const re = /^.+?:(\d+):(\d+):\s*error:\s*(.+)$/;
  for (const rawLine of output.split(/\r?\n/)) {
    const m = rawLine.match(re);
    if (m) {
      errors.push({
        severity: "error",
        code: "syntax",
        line: Number(m[1]),
        col: Number(m[2]),
        message: m[3].trim(),
        source: "fscript",
      });
    }
  }
  return errors;
}

export function checkFeatureScriptSource(source: string, opts: FsCheckOptions = {}): FsCheckResult {
  const t0 = performance.now();
  const fscriptBin = opts.fscriptBin ?? process.env.ARCHIMEDES_FSCRIPT_BIN ?? DEFAULT_FSCRIPT_BIN;
  const frcScript = opts.frcScript ?? process.env.ARCHIMEDES_FRC_CHECK_SCRIPT ?? DEFAULT_FRC_CHECK_SCRIPT;
  const stdDir = opts.stdDir ?? process.env.ARCHIMEDES_FS_STD_DIR ?? DEFAULT_FS_STD_DIR;

  if (!existsSync(fscriptBin)) return unavailableResult(`fscript binary not found at ${fscriptBin}`, Math.round(performance.now() - t0));
  if (!existsSync(frcScript)) return unavailableResult(`FRC checker script not found at ${frcScript}`, Math.round(performance.now() - t0));
  if (!existsSync(stdDir)) return unavailableResult(`FeatureScript std directory not found at ${stdDir}`, Math.round(performance.now() - t0));

  let tmpDir: string | null = null;
  let targetFile = opts.filePath ?? "";
  try {
    if (!targetFile) {
      tmpDir = mkdtempSync(path.join(tmpdir(), "archimedes-fs-check-"));
      targetFile = path.join(tmpDir, "feature.fs");
      writeFileSync(targetFile, source, "utf8");
    }

    // 1. Strict syntax check via yepher/feature-script-parser (fscript)
    const fsRes = spawnSync(fscriptBin, ["check", targetFile], { encoding: "utf8", timeout: 15_000 });
    if (fsRes.error) {
      return unavailableResult(`fscript could not start (${fsRes.error.message})`, Math.round(performance.now() - t0));
    }
    if (fsRes.signal) {
      return unavailableResult(`fscript crashed with signal ${fsRes.signal}`, Math.round(performance.now() - t0));
    }
    if (fsRes.status !== 0 && fsRes.status !== 1) {
      return unavailableResult(`fscript exited with unexpected status ${fsRes.status}: ${(fsRes.stderr || fsRes.stdout || "").trim().slice(0, 200)}`, Math.round(performance.now() - t0));
    }

    const errors: FsDiagnostic[] = [];
    const warnings: FsDiagnostic[] = [];
    const seenErr = new Set<string>();
    const addDiag = (d: FsDiagnostic) => {
      if (d.severity === "error") {
        const key = `${d.line}:${d.col}:${d.message}`;
        if (seenErr.has(key)) return;
        seenErr.add(key);
        errors.push(d);
      } else {
        warnings.push(d);
      }
    };

    if (fsRes.status === 1) {
      const combined = `${fsRes.stderr || ""}\n${fsRes.stdout || ""}`;
      const parsed = parseFscriptErrors(combined);
      if (parsed.length > 0) {
        for (const d of parsed) addDiag(d);
      } else {
        addDiag({
          severity: "error",
          code: "syntax",
          line: 1,
          col: 1,
          message: combined.trim().slice(0, 300) || "FeatureScript syntax error reported by fscript.",
          source: "fscript",
        });
      }
    }

    // 2. Semantic + token-diagnostic check against std via FRCDesignApp checker
    const frcRes = spawnSync(
      process.execPath,
      ["--no-warnings", "--experimental-transform-types", frcScript, targetFile, stdDir],
      { encoding: "utf8", timeout: 30_000 },
    );
    if (frcRes.error) {
      return unavailableResult(`FRC checker could not start (${frcRes.error.message})`, Math.round(performance.now() - t0));
    }
    if (frcRes.signal) {
      return unavailableResult(`FRC checker crashed with signal ${frcRes.signal}`, Math.round(performance.now() - t0));
    }
    if (frcRes.status !== 0) {
      return unavailableResult(`FRC checker exited with status ${frcRes.status}: ${(frcRes.stderr || frcRes.stdout || "").trim().slice(0, 300)}`, Math.round(performance.now() - t0));
    }

    let frcParsed: { items?: unknown[] };
    try {
      frcParsed = JSON.parse(frcRes.stdout);
    } catch {
      return unavailableResult(`FRC checker returned invalid JSON: ${(frcRes.stdout || "").trim().slice(0, 200)}`, Math.round(performance.now() - t0));
    }
    if (!Array.isArray(frcParsed.items)) {
      return unavailableResult("FRC checker output is missing items array", Math.round(performance.now() - t0));
    }

    for (const raw of frcParsed.items) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as Record<string, unknown>;
      const sev = item.severity === "error" ? "error" : item.severity === "info" ? "info" : "warning";
      const src = item.source === "frc-syntax" ? "frc-syntax" : "frc-check";
      addDiag({
        severity: sev,
        code: typeof item.code === "string" ? item.code : "check",
        line: typeof item.line === "number" ? item.line : 0,
        col: typeof item.col === "number" ? item.col : 0,
        message: typeof item.message === "string" ? item.message : String(item.message ?? ""),
        source: src,
      });
    }

    return {
      ok: errors.length === 0,
      checkerAvailable: true,
      errors,
      warnings,
      durationMs: Math.round(performance.now() - t0),
    };
  } finally {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  }
}
