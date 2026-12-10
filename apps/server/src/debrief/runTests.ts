import { cp, mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { DebriefTests, TestRun } from '@mock-coding/shared';
import type { CapturedRun, SessionManager } from '../sessions/manager.js';

export interface GradingResult {
  tests: DebriefTests;
}

function toTestRun(run: CapturedRun, command: string): TestRun {
  return {
    command,
    exitCode: run.exitCode,
    durationMs: run.durationMs,
    passed: run.exitCode === 0 && !run.timedOut && !run.error,
    outputTail: run.output,
    truncated: run.truncated,
    ...(run.timedOut ? { timedOut: true } : {}),
  };
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs the end-of-session grading inside the still-running container:
 * 1. the visible test command (public tests only),
 * 2. `grading.command` (default: the same command) with `hidden/tests` copied into
 *    `grading.hidden_tests_dest`, then removes them again (restoring anything that was there).
 *
 * Hidden files never touch the session before this moment and never reach the browser: the
 * returned output tails are server-side (the public projection drops the graded tail).
 */
export async function runGrading(
  manager: SessionManager,
  sessionId: string,
  opts: { timeoutMs?: number } = {},
): Promise<GradingResult> {
  const problem = manager.problemOf(sessionId);
  const { workspaceDir } = manager.runtime(sessionId);
  const timeout = opts.timeoutMs ?? 5 * 60_000;
  const tests: DebriefTests = {
    ran: false,
    visible: null,
    graded: null,
    hiddenTestsCopied: false,
  };

  const logRun = async (phase: 'visible' | 'graded', command: string, run: CapturedRun) => {
    await manager.logEvent(sessionId, {
      type: 'debrief_tests_run',
      phase,
      command,
      exitCode: run.exitCode,
      durationMs: run.durationMs,
      passed: run.exitCode === 0 && !run.timedOut && !run.error,
      ...(run.timedOut ? { timedOut: true } : {}),
    });
  };

  try {
    const visible = await manager.execCaptured(sessionId, problem.manifest.commands.test, {
      timeoutMs: timeout,
    });
    tests.visible = toTestRun(visible, problem.manifest.commands.test);
    await logRun('visible', problem.manifest.commands.test, visible);

    const hiddenSrc = path.join(problem.dir, 'hidden', 'tests');
    if (!(await pathExists(hiddenSrc))) {
      tests.ran = true;
      return { tests };
    }

    const dest = path.resolve(workspaceDir, problem.manifest.grading.hidden_tests_dest);
    if (dest !== workspaceDir && !dest.startsWith(`${workspaceDir}${path.sep}`)) {
      throw new Error(
        `grading destination escapes the workspace: ${problem.manifest.grading.hidden_tests_dest}`,
      );
    }
    await mkdir(path.dirname(dest), { recursive: true });

    // The candidate may already have a file/dir at the grading destination: move it aside and
    // restore it, so grading never destroys candidate work.
    const backup = `${dest}.__mc_backup_${randomBytes(4).toString('hex')}`;
    let hadBackup = false;
    try {
      await rename(dest, backup);
      hadBackup = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    try {
      await cp(hiddenSrc, dest, { recursive: true });
      tests.hiddenTestsCopied = true;
      const gradedCommand = problem.manifest.grading.command ?? problem.manifest.commands.test;
      const graded = await manager.execCaptured(sessionId, gradedCommand, { timeoutMs: timeout });
      tests.graded = toTestRun(graded, gradedCommand);
      await logRun('graded', gradedCommand, graded);
    } finally {
      await rm(dest, { recursive: true, force: true });
      if (hadBackup) await rename(backup, dest);
    }
    tests.ran = true;
    return { tests };
  } catch (err) {
    tests.error = err instanceof Error ? err.message : String(err);
    tests.ran = tests.visible !== null;
    return { tests };
  }
}
