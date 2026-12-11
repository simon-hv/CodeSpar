import path from 'node:path';
import type { Calibration, SizeTarget } from '@codespar/shared';
import { designIssues, type ProblemDesign } from './design.js';
import type { FileMap } from './fileBlocks.js';

/**
 * Codebase size targets, scaled by seniority × duration (docs/RESEARCH-real-interviews.md §5).
 * Real AI-assisted rounds give "a few hundred lines" the candidate can get oriented in within
 * ~5 minutes; a bigger repo eats the working time in exploration (DoorDash dropped a 3-service
 * pilot for that).
 *
 * `files` counts what the candidate has to read: source + test files. Fixed config and
 * boilerplate (package.json, tsconfig, pyproject, conftest.py, lockfiles, README…) and data
 * fixtures are not counted there; `maxTotalFiles` caps everything in the workspace.
 * `loc` = non-blank source + test lines (config excluded).
 */
export type SeniorityLevel = 'junior' | 'mid' | 'senior' | 'staff';
export type DurationBand = 45 | 60 | 75;

type Range = readonly [number, number];
const TABLE: Record<'junior' | 'mid' | 'senior', Record<DurationBand, [Range, Range]>> = {
  //            files     LOC
  junior: {
    45: [
      [5, 8],
      [250, 450],
    ],
    60: [
      [6, 10],
      [300, 550],
    ],
    75: [
      [8, 12],
      [400, 700],
    ],
  },
  mid: {
    45: [
      [6, 10],
      [350, 600],
    ],
    60: [
      [8, 12],
      [450, 800],
    ],
    75: [
      [10, 15],
      [600, 1000],
    ],
  },
  senior: {
    45: [
      [8, 12],
      [450, 750],
    ],
    60: [
      [10, 15],
      [600, 1000],
    ],
    75: [
      [12, 18],
      [800, 1300],
    ],
  },
};

/** Config/boilerplate + data files allowed on top of the readable files. */
export const EXTRA_FILES_ALLOWANCE = 8;

/** Seniority from the offer analysis (free text: "junior | mid | senior | staff/lead (+ years)"). */
export function seniorityLevel(s: string): SeniorityLevel {
  if (/\b(staff|lead|principal|architect)\b/i.test(s)) return 'staff';
  if (/\b(senior|sr\.?)\b/i.test(s)) return 'senior';
  if (/\b(junior|jr\.?|entry|graduate|grad|intern(ship)?|apprentice)\b/i.test(s)) return 'junior';
  return 'mid';
}

/** Duration column of the table: ≤ 52 min → 45, ≤ 67 → 60, longer → 75–90. */
export function durationBand(minutes: number): DurationBand {
  if (minutes <= 52) return 45;
  if (minutes <= 67) return 60;
  return 75;
}

/**
 * Bugs to plant (research doc §5/§7 #2): real AI rounds plant 1 bug, never more than 2. One
 * (caught by a visible test) for the 45-minute band, two from 60 minutes (one visible, one
 * hidden-only reported as a support ticket). Difficulty and seniority never add bugs.
 */
export function bugTarget(durationMinutes: number): 1 | 2 {
  return durationBand(durationMinutes) === 45 ? 1 : 2;
}

/** Size target for a seniority × duration (staff/lead = senior codebase size). */
export function sizeTarget(seniority: SeniorityLevel, durationMinutes: number): SizeTarget {
  const row = TABLE[seniority === 'staff' ? 'senior' : seniority];
  const [files, loc] = row[durationBand(durationMinutes)];
  return {
    files: [files[0], files[1]],
    loc: [loc[0], loc[1]],
    maxTotalFiles: files[1] + EXTRA_FILES_ALLOWANCE,
  };
}

/** Human one-liner used in prompts and advice. */
export function describeTarget(t: SizeTarget): string {
  return `${t.files[0]}–${t.files[1]} source + test files, ${t.loc[0]}–${t.loc[1]} non-blank lines of code (tests included, config excluded), at most ${t.maxTotalFiles} files in total`;
}

/** Fixed config / boilerplate the candidate does not have to read (basename match). */
const CONFIG = [
  /^package(-lock)?\.json$/,
  /^(pnpm-lock\.yaml|yarn\.lock|poetry\.lock|uv\.lock|Pipfile(\.lock)?)$/,
  /^tsconfig(\..+)?\.json$/,
  /^(vitest|vite|jest|eslint|prettier)\.config\.[cm]?[jt]s$/,
  /^(pyproject\.toml|setup\.cfg|setup\.py|requirements(-dev)?\.txt|pytest\.ini|tox\.ini)$/,
  /^conftest\.py$/,
  /^__init__\.py$/,
  /^\.(gitignore|editorconfig|nvmrc|python-version|prettierrc)$/,
  /^README(\..*)?$/i,
  /^Dockerfile$/,
];

export type FileKind = 'source' | 'test' | 'config' | 'data';

export function fileKind(rel: string, codeExtensions: string[]): FileKind {
  const base = path.posix.basename(rel);
  if (CONFIG.some((re) => re.test(base))) return 'config';
  if (!codeExtensions.includes(path.posix.extname(rel))) return 'data';
  const parts = rel.split('/');
  if (
    parts.includes('tests') ||
    parts.includes('test') ||
    parts.includes('__tests__') ||
    /^test_.*\.py$|_test\.py$|\.(test|spec)\.[cm]?[jt]sx?$/.test(base)
  )
    return 'test';
  return 'source';
}

const nonBlank = (content: string) => content.split('\n').filter((l) => l.trim() !== '').length;

/** A module whose code is only re-exports (`export … from`, `from x import y` in __init__). */
function isBarrel(rel: string, content: string): boolean {
  const lines = content
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^(\/\/|#|\/\*|\*)/.test(l));
  if (lines.length === 0) return false;
  if (/\.[cm]?[jt]s$/.test(rel))
    return lines.every((l) => /^export\s+(\*|\{|type\s)[^;]*from\s/.test(l));
  return false;
}

/** Layout problems that make a small codebase hard to navigate (soft, advice only). */
export function layoutIssues(paths: Iterable<string>, codeExtensions: string[]): string[] {
  const issues: string[] = [];
  const deep: string[] = [];
  for (const rel of paths) {
    const kind = fileKind(rel, codeExtensions);
    if (kind !== 'source' && kind !== 'test') continue;
    // src/a/b/file.ts = 2 folder levels under the source root; deeper is a maze.
    const dirs = rel.split('/').length - 1;
    if (dirs > 3) deep.push(rel);
  }
  if (deep.length)
    issues.push(
      `folders nested too deep (max 2 levels under src/ or the package): ${deep.slice(0, 4).join(', ')}`,
    );
  return issues;
}

/** Counts readable files, config, data and non-blank source/test lines against `target`. */
export function calibrate(
  workspace: FileMap,
  codeExtensions: string[],
  design: ProblemDesign,
  target: SizeTarget,
): Calibration {
  let sourceFiles = 0;
  let testFiles = 0;
  let totalFiles = 0;
  let loc = 0;
  for (const [rel, content] of workspace) {
    totalFiles++;
    const kind = fileKind(rel, codeExtensions);
    if (kind === 'source') sourceFiles++;
    if (kind === 'test') testFiles++;
    if (kind === 'source' || kind === 'test') loc += nonBlank(content);
  }
  const files = sourceFiles + testFiles;
  const issues = designIssues(design);
  return {
    files,
    sourceFiles,
    testFiles,
    totalFiles,
    loc,
    target,
    filesInRange: files >= target.files[0] && files <= target.files[1],
    locInRange: loc >= target.loc[0] && loc <= target.loc[1],
    totalFilesOk: totalFiles <= target.maxTotalFiles,
    bugsOk: !issues.some((i) => i.includes('bug')),
    featureOk: !issues.some((i) => i.includes('feature')),
  };
}

/**
 * Text fed back to the model when the size is off target (repair round 1, soft): counts plus
 * the navigability problems (deep folders, barrel files) found in the workspace.
 */
export function calibrationAdvice(
  c: Calibration,
  workspace?: FileMap,
  codeExtensions: string[] = [],
): string[] {
  const out: string[] = [];
  const t = c.target;
  if (!c.filesInRange)
    out.push(
      `workspace has ${c.files} source + test files (${c.sourceFiles} source, ${c.testFiles} test); target ${t.files.join('–')}: ${c.files > t.files[1] ? 'merge small modules into a few cohesive ones and group tests per module' : 'the codebase is too thin'}`,
    );
  if (!c.locInRange)
    out.push(`workspace has ${c.loc} lines of code (source + tests); target ${t.loc.join('–')}`);
  if (!c.totalFilesOk)
    out.push(`workspace has ${c.totalFiles} files in total; at most ${t.maxTotalFiles}`);
  if (workspace) {
    out.push(...layoutIssues(workspace.keys(), codeExtensions));
    const barrels = [...workspace]
      .filter(([rel, content]) => isBarrel(rel, content))
      .map(([rel]) => rel);
    if (barrels.length)
      out.push(
        `re-export-only (barrel) files add nothing to read: ${barrels.slice(0, 4).join(', ')}`,
      );
  }
  return out;
}

/**
 * Size/layout problems of the design's file plan (soft): the design step retries once with
 * this feedback, then goes on. Too many planned files is the failure mode we guard against.
 */
export function designSizeIssues(
  d: ProblemDesign,
  codeExtensions: string[],
  target: SizeTarget,
): string[] {
  // Hidden tests never reach the candidate's workspace; some plans list them anyway.
  const paths = d.files
    .map((f) => f.path.replace(/^\.\//, ''))
    .filter((p) => !/^(hidden\/|tests\/hidden\/)/.test(p));
  const readable = paths.filter((p) => {
    const k = fileKind(p, codeExtensions);
    return k === 'source' || k === 'test';
  });
  const issues: string[] = [];
  if (readable.length > target.files[1])
    issues.push(
      `the plan has ${readable.length} source + test files; plan ${target.files.join('–')} (fewer, fuller modules: merge single-function files, one test file per main module)`,
    );
  if (paths.length > target.maxTotalFiles)
    issues.push(`the plan has ${paths.length} files in total; at most ${target.maxTotalFiles}`);
  const barrels = paths.filter((p) => /(^|\/)index\.[cm]?[jt]s$/.test(p) && p !== 'src/index.ts');
  if (barrels.length)
    issues.push(`no index/barrel files just for re-exports: ${barrels.join(', ')}`);
  issues.push(...layoutIssues(paths, codeExtensions));
  return issues;
}
