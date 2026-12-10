export { CoachError, CoachService, type CoachServiceOptions } from './service.js';
export { SilentObserver, type ObserverOptions, type SilentObserverOptions } from './observer.js';
export { coachRoutes, type CoachRoutesOptions } from './routes.js';
export { detectTopic, type TopicDetection } from './topic.js';
export { extractFixLines, guardReply, type GuardReason, type GuardVerdict } from './guard.js';
export { buildCoachSystemPrompt, buildCoachUserPrompt, type CoachPromptInputs } from './prompts.js';
export {
  buildObserverNote,
  buildProcessSnapshot,
  compactEvent,
  diffWorkspaces,
  formatProcessSnapshot,
  formatRecentEvents,
  bugLocationPaths,
  type ProcessSnapshot,
  type WorkspaceDiff,
} from './context.js';
export { coachHistory } from './history.js';
export {
  createCoachProvider,
  type CoachProvider,
  type CoachProviderContext,
  type CoachTurnInput,
} from './provider.js';
