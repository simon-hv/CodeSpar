import type { Duplex } from 'node:stream';
import { buildProblemImage } from '../problems/docker.js';
import type { LoadedProblem } from '../problems/loader.js';
import {
  execStream,
  execTty,
  isContainerRunning,
  killRun,
  listSessionContainers,
  removeContainer,
  startSessionContainer,
  type StartContainerOptions,
} from './container.js';

/**
 * Everything the session manager needs from Docker. The real implementation talks to the Docker
 * daemon; unit tests inject a fake so the file API and event log can be tested without Docker.
 */
export interface ContainerBackend {
  buildImage(problem: LoadedProblem): Promise<string>;
  start(opts: StartContainerOptions): Promise<string>;
  remove(containerId: string): Promise<void>;
  isRunning(containerId: string): Promise<boolean>;
  listSessionContainers(instance: string): Promise<{ id: string; sessionId: string }[]>;
  execStream(
    containerId: string,
    cmd: string[],
    env: string[],
    onOutput: (chunk: string) => void,
  ): Promise<{ done: Promise<number | null> }>;
  execTty(
    containerId: string,
    cmd: string[],
    env: string[],
    size: { cols: number; rows: number },
  ): Promise<{
    stream: Duplex;
    resize(cols: number, rows: number): Promise<void>;
    exitCode(): Promise<number | null>;
  }>;
  killRun(containerId: string, runId: string): Promise<void>;
}

export const dockerBackend: ContainerBackend = {
  buildImage: async (problem) => (await buildProblemImage(problem)).tag,
  start: startSessionContainer,
  remove: removeContainer,
  isRunning: isContainerRunning,
  listSessionContainers: (instance) => listSessionContainers(instance),
  execStream,
  execTty,
  killRun,
};
