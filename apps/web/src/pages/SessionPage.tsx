import {
  OVERTIME_MINUTES,
  type RunCommandName,
  type SearchMatch,
  type SessionEndReason,
  type SessionInfo,
  type SessionWsMessage,
} from '@codespar/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Group, Panel } from 'react-resizable-panels';
import { AgentPanel } from '../components/AgentPanel';
import { SettingsDialog } from '../components/SettingsDialog';
import { BottomPanel, type RunState } from '../components/BottomPanel';
import { BriefView } from '../components/BriefView';
import { CoachView } from '../components/CoachView';
import { DEFAULT_BOTTOM_TAB, type BottomTab } from '../components/bottomTabs';
import { dialogButton } from '../components/buttonStyles';
import { Dialog } from '../components/Dialog';
import { EditorPane, type EditorLocation, type EditorReveal } from '../components/EditorPane';
import { FileTree } from '../components/FileTree';
import { OutputView, type OutputHandle } from '../components/OutputView';
import { ResizeHandle } from '../components/ResizeHandle';
import { SearchView, type SearchParams } from '../components/SearchView';
import { SessionActivityBar, type SideView } from '../components/SessionActivityBar';
import { SessionTimer } from '../components/SessionTimer';
import { TerminalView } from '../components/TerminalView';
import { TopBar } from '../components/TopBar';
import { api } from '../lib/api';
import { initialTabs, isDirty, tabsReducer } from '../lib/editorTabs';
import { navigate } from '../lib/router';
import { useCloseTabShortcut } from '../lib/shortcuts';
import type { TimerPhase } from '../lib/timer';
import { useSessionSocket } from '../lib/useSessionSocket';
import { useWorkspaceModels } from '../lib/useWorkspaceModels';
import { StableLabel } from '../components/StableLabel';

const KEEP_GOING_LABEL = `Keep going (${OVERTIME_MINUTES} more minutes)`;

const END_REASON_TEXT: Record<SessionEndReason, string> = {
  user: 'You ended the session.',
  idle: 'The session was stopped after being idle too long.',
  timer: 'Time is up.',
  server_restart: 'The server restarted and stopped the session container.',
  error: 'The session container stopped because of an error.',
};

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function SessionPage({ sessionId }: { sessionId: string }) {
  const sessionQuery = useQuery({
    queryKey: ['session', sessionId],
    queryFn: () => api.session(sessionId),
    staleTime: Infinity,
  });

  if (sessionQuery.error) {
    return (
      <CenteredMessage title="Session not found">{errorText(sessionQuery.error)}</CenteredMessage>
    );
  }
  if (!sessionQuery.data) return <CenteredMessage title="Loading session…" />;
  return <SessionWorkspace key={sessionId} session={sessionQuery.data.session} />;
}

function CenteredMessage({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col">
      <TopBar title="" />
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm">
        <h2 className="text-lg text-white">{title}</h2>
        {children && <p className="text-ide-muted">{children}</p>}
        <button type="button" className={dialogButton.primary} onClick={() => navigate('/')}>
          Back to problems
        </button>
      </div>
    </div>
  );
}

function SessionWorkspace({ session: initial }: { session: SessionInfo }) {
  const sessionId = initial.id;
  const problem = initial.problem;
  const queryClient = useQueryClient();

  const [ended, setEnded] = useState<{ reason: SessionEndReason; at: string } | null>(
    initial.status === 'ended'
      ? { reason: initial.endReason ?? 'user', at: initial.endedAt ?? new Date().toISOString() }
      : null,
  );
  const live = !ended;

  // ---------------------------------------------------------------- data
  const filesQuery = useQuery({
    queryKey: ['files', sessionId],
    queryFn: () => api.files(sessionId),
    enabled: live,
  });
  const briefQuery = useQuery({
    queryKey: ['problem', initial.problemId],
    queryFn: () => api.problem(initial.problemId),
    staleTime: Infinity,
  });

  // ---------------------------------------------------------------- notices
  const [notice, setNotice] = useState<{ text: string; tone: 'info' | 'warn' | 'error' } | null>(
    null,
  );
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), notice.tone === 'error' ? 8000 : 6000);
    return () => clearTimeout(id);
  }, [notice]);

  // ---------------------------------------------------------------- editor tabs
  const [tabsState, dispatch] = useReducer(tabsReducer, initialTabs);
  const tabsRef = useRef(tabsState);
  useEffect(() => {
    tabsRef.current = tabsState;
  });
  /** Content of in-flight saves per path, to recognise the watcher echo of our own writes. */
  const pendingSaves = useRef(new Map<string, string>());

  const loadTab = useCallback(
    async (path: string) => {
      try {
        const file = await api.readFile(sessionId, path);
        dispatch({ type: 'loaded', path, content: file.content });
      } catch (err) {
        dispatch({ type: 'loadFailed', path, error: errorText(err) });
      }
    },
    [sessionId],
  );

  const openFile = useCallback(
    (path: string) => {
      const exists = tabsRef.current.tabs.some((t) => t.path === path);
      dispatch({ type: 'open', path });
      if (!exists) void loadTab(path);
      api.logEvent(sessionId, { type: 'file_opened', path });
    },
    [sessionId, loadTab],
  );

  const saveFile = useCallback(
    async (path: string): Promise<boolean> => {
      const tab = tabsRef.current.tabs.find((t) => t.path === path);
      if (!tab || tab.loading || tab.error) return true;
      if (!isDirty(tab) && !tab.conflict) return true;
      const content = tab.content;
      pendingSaves.current.set(path, content);
      try {
        await api.writeFile(sessionId, path, content);
        dispatch({ type: 'saved', path, content });
        return true;
      } catch (err) {
        setNotice({ text: `Could not save ${path}: ${errorText(err)}`, tone: 'error' });
        return false;
      } finally {
        // Keep the marker a moment: the watcher reports the write ~150 ms later.
        setTimeout(() => {
          if (pendingSaves.current.get(path) === content) pendingSaves.current.delete(path);
        }, 2000);
      }
    },
    [sessionId],
  );

  const saveAll = useCallback(async () => {
    const dirty = tabsRef.current.tabs.filter((t) => isDirty(t));
    const results = await Promise.all(dirty.map((t) => saveFile(t.path)));
    return results.every(Boolean);
  }, [saveFile]);

  const closeTab = useCallback((path: string) => {
    const tab = tabsRef.current.tabs.find((t) => t.path === path);
    if (tab && isDirty(tab) && !window.confirm(`${path} has unsaved changes. Close anyway?`)) {
      return;
    }
    dispatch({ type: 'close', path });
  }, []);

  // Ctrl/Cmd+S outside Monaco (tree, terminal…) must not open the browser's "Save page" dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        const active = tabsRef.current.active;
        if (active) void saveFile(active);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saveFile]);

  // Ctrl/Cmd+W (installed app / fullscreen only, see lib/shortcuts) and Ctrl/Cmd+Alt+W close
  // the active tab like its ×.
  useCloseTabShortcut(() => {
    const active = tabsRef.current.active;
    if (active) closeTab(active);
  });

  // ---------------------------------------------------------------- side bar (Explorer / Search)
  const [sideView, setSideView] = useState<SideView>('explorer');
  const [searchFocus, setSearchFocus] = useState(0);
  const [reveal, setReveal] = useState<EditorReveal | null>(null);
  const openMatch = useCallback(
    (path: string, m: SearchMatch) => {
      openFile(path);
      setReveal((prev) => ({
        path,
        line: m.line,
        column: m.column,
        endColumn: m.column + m.length,
        seq: (prev?.seq ?? 0) + 1,
      }));
    },
    [openFile],
  );
  /** Go to definition in another file: open (or focus) its tab at the target range. */
  const openLocation = useCallback(
    (location: EditorLocation) => {
      openFile(location.path);
      setReveal((prev) => ({ ...location, seq: (prev?.seq ?? 0) + 1 }));
    },
    [openFile],
  );
  // Ctrl/Cmd+Shift+F opens the Search view from anywhere (editor, tree, terminal).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        e.stopPropagation();
        setSideView('search');
        setSearchFocus((n) => n + 1);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  const runSearch = useCallback(
    (params: SearchParams, signal: AbortSignal) => api.search(sessionId, params, signal),
    [sessionId],
  );

  // ---------------------------------------------------------------- go to definition index
  const readFileContent = useCallback(
    async (path: string) => (await api.readFile(sessionId, path)).content,
    [sessionId],
  );
  // ---------------------------------------------------------------- change markers
  // The baseline (problem workspace at session start) never changes: fetch each file once.
  const baselines = useRef(new Map<string, Promise<string | null>>());
  const loadBaseline = useCallback(
    (path: string) => {
      let cached = baselines.current.get(path);
      if (!cached) {
        cached = api.baseline(sessionId, path).then((r) => r.content);
        // A failed fetch (sealed, network) is retried on the next update.
        cached.catch(() => baselines.current.delete(path));
        baselines.current.set(path, cached);
      }
      return cached;
    },
    [sessionId],
  );

  const workspaceIndex = useWorkspaceModels({
    entries: filesQuery.data?.entries,
    live,
    tabs: tabsState.tabs,
    readFile: readFileContent,
  });
  const refreshIndexed = workspaceIndex.refresh;

  // While the session runs, ask before leaving the page: in a normal browser tab, Ctrl/Cmd+W
  // cannot be intercepted and would otherwise close the whole session without warning (unsaved
  // edits are covered too: they only exist while live). No guard once the session has ended.
  useEffect(() => {
    if (!live) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [live]);

  // ---------------------------------------------------------------- live updates
  const treeRefresh = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(treeRefresh.current), []);

  const onSocketMessage = useCallback(
    (msg: SessionWsMessage) => {
      if (msg.type === 'session_ended') {
        setEnded({ reason: msg.reason, at: new Date().toISOString() });
        // The server runs the debrief before emitting `session_ended`, but this page's session
        // query was fetched earlier: refetch so the ended dialog links to the report instead of
        // claiming none was produced (timer/idle ends never go through the End button).
        void queryClient
          .fetchQuery({ queryKey: ['session', sessionId], queryFn: () => api.session(sessionId) })
          .then((res) => queryClient.setQueryData(['session', sessionId], res))
          .catch(() => undefined);
        return;
      }
      if (msg.type !== 'file_changed') return;
      // Tree: coalesce bursts (npm install, test caches…) into one refetch.
      if (msg.kind !== 'changed' || msg.isDir) {
        clearTimeout(treeRefresh.current);
        treeRefresh.current = setTimeout(
          () => void queryClient.invalidateQueries({ queryKey: ['files', sessionId] }),
          250,
        );
      }
      // Closed files indexed for go-to-definition follow the disk.
      if (msg.kind === 'changed' && !msg.isDir) void refreshIndexed(msg.path);
      // Open tabs: reload clean buffers, flag conflicts on dirty ones.
      const affected = tabsRef.current.tabs.filter(
        (t) => t.path === msg.path || t.path.startsWith(`${msg.path}/`),
      );
      for (const tab of affected) {
        if (msg.kind === 'deleted') {
          dispatch({ type: 'diskDeleted', path: tab.path });
          continue;
        }
        void api
          .readFile(sessionId, tab.path)
          .then((file) => {
            if (pendingSaves.current.get(tab.path) === file.content) return; // our own save
            dispatch({ type: 'diskChanged', path: tab.path, content: file.content });
          })
          .catch(() => undefined);
      }
    },
    [queryClient, refreshIndexed, sessionId],
  );
  useSessionSocket(sessionId, live, onSocketMessage);

  // ---------------------------------------------------------------- bottom panel
  const [bottomTab, setBottomTab] = useState<BottomTab>(DEFAULT_BOTTOM_TAB);
  // The dialog loads the settings itself: every opener only toggles it.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const showBottomTab = useCallback(
    (tab: BottomTab) => {
      setBottomTab(tab);
      if (tab === 'Brief' && live) api.logEvent(sessionId, { type: 'brief_opened' });
    },
    [live, sessionId],
  );
  // The page opens on the brief: log it once, like an explicit click on the tab.
  const initialBriefLogged = useRef(false);
  useEffect(() => {
    if (DEFAULT_BOTTOM_TAB !== 'Brief' || !live || initialBriefLogged.current) return;
    initialBriefLogged.current = true;
    api.logEvent(sessionId, { type: 'brief_opened' });
  }, [live, sessionId]);

  const output = useRef<OutputHandle>(null);
  const runAbort = useRef<AbortController | null>(null);
  const [runState, setRunState] = useState<RunState>({ running: null });
  useEffect(() => () => runAbort.current?.abort(), []);

  const startRun = useCallback(
    async (command: RunCommandName) => {
      runAbort.current?.abort();
      const abort = new AbortController();
      runAbort.current = abort;
      setBottomTab('Output');
      setRunState({ running: command });
      const out = output.current;
      out?.clear();
      // Tests must see what's in the editor: save dirty buffers first.
      if (!(await saveAll())) out?.write('\x1b[33m(some files could not be saved)\x1b[0m\n');
      let finished = false;
      try {
        await api.run(
          sessionId,
          command,
          (msg) => {
            if (msg.type === 'start') out?.write(`\x1b[90m$ ${msg.commandLine}\x1b[0m\n`);
            else if (msg.type === 'output') out?.write(msg.data);
            else if (msg.type === 'error') {
              out?.write(`\n\x1b[31m${msg.message}\x1b[0m\n`);
              setRunState({ running: null, lastResult: { text: `${command}: error`, ok: false } });
              finished = true;
            } else {
              finished = true;
              const secs = (msg.durationMs / 1000).toFixed(1);
              const status = msg.cancelled
                ? 'cancelled'
                : msg.timedOut
                  ? 'timed out'
                  : `exit ${msg.exitCode ?? '?'}`;
              out?.write(`\n\x1b[90m[${command} ${status} · ${secs} s]\x1b[0m\n`);
              setRunState({
                running: null,
                lastResult: { text: `${command}: ${status} · ${secs} s`, ok: msg.exitCode === 0 },
              });
            }
          },
          abort.signal,
        );
      } catch (err) {
        if (abort.signal.aborted) {
          out?.write('\n\x1b[90m[stopped]\x1b[0m\n');
          if (runAbort.current === abort) {
            setRunState({ running: null, lastResult: { text: `${command}: stopped`, ok: false } });
          }
          return;
        }
        out?.write(`\n\x1b[31m${errorText(err)}\x1b[0m\n`);
        setRunState({ running: null, lastResult: { text: `${command}: error`, ok: false } });
        return;
      }
      if (!finished && runAbort.current === abort) setRunState({ running: null });
    },
    [saveAll, sessionId],
  );
  const stopRun = useCallback(() => runAbort.current?.abort(), []);

  // ---------------------------------------------------------------- end / timer
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [timeUpPrompt, setTimeUpPrompt] = useState(false);
  const [ending, setEnding] = useState(false);
  const [extending, setExtending] = useState(false);
  const timeUpKey = `codespar:timeup-dismissed:${sessionId}`;

  const endSession = useCallback(async () => {
    setEnding(true);
    try {
      await saveAll();
      runAbort.current?.abort();
      const res = await api.endSession(sessionId);
      setEnded({
        reason: res.session.endReason ?? 'user',
        at: res.session.endedAt ?? new Date().toISOString(),
      });
      queryClient.setQueryData(['session', sessionId], res);
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
    } catch (err) {
      setNotice({ text: `Could not end the session: ${errorText(err)}`, tone: 'error' });
    } finally {
      setEnding(false);
      setConfirmEnd(false);
      setTimeUpPrompt(false);
    }
  }, [queryClient, saveAll, sessionId]);

  const onTimerPhase = useCallback(
    (phase: TimerPhase) => {
      if (!live) return;
      if (phase === 'warning') setNotice({ text: '10 minutes left.', tone: 'warn' });
      if (phase === 'over' && !sessionStorage.getItem(timeUpKey)) setTimeUpPrompt(true);
    },
    [live, timeUpKey],
  );

  /**
   * "Keep going" must actually keep the session alive: ask the server to reschedule its
   * duration timer (the client countdown alone would still be cut off by the server timer).
   * The response carries the new deadline, so the top-bar timer follows the server.
   */
  const keepGoing = useCallback(async () => {
    setExtending(true);
    try {
      const res = await api.overtime(sessionId);
      queryClient.setQueryData(['session', sessionId], res);
      // Drop the dismissal marker so the next window prompts instead of ending silently.
      sessionStorage.removeItem(timeUpKey);
      setTimeUpPrompt(false);
      setNotice({ text: `Overtime: ${OVERTIME_MINUTES} more minutes.`, tone: 'info' });
    } catch (err) {
      setNotice({ text: `Could not extend the session: ${errorText(err)}`, tone: 'error' });
    } finally {
      setExtending(false);
    }
  }, [queryClient, sessionId, timeUpKey]);

  // ---------------------------------------------------------------- render
  const dirtyPaths = useMemo(
    () => new Set(tabsState.tabs.filter(isDirty).map((t) => t.path)),
    [tabsState.tabs],
  );
  const dirtyCount = dirtyPaths.size;

  return (
    <div className="flex h-full flex-col">
      <TopBar
        title={problem?.title ?? initial.problemId}
        timer={
          problem && (
            <SessionTimer
              deadline={
                initial.overtimeUntil ??
                new Date(
                  Date.parse(initial.createdAt) + problem.durationMinutes * 60_000,
                ).toISOString()
              }
              durationMinutes={initial.overtimeUntil ? OVERTIME_MINUTES : problem.durationMinutes}
              endedAt={ended?.at}
              onPhase={onTimerPhase}
            />
          )
        }
        onBrief={() => showBottomTab('Brief')}
        onCoach={() => showBottomTab('Coach')}
        onSettings={openSettings}
        onEnd={() => setConfirmEnd(true)}
        ending={ending}
        ended={!live}
      />
      {notice && (
        <div
          role="status"
          className={`flex shrink-0 items-center gap-3 px-4 py-1.5 text-xs ${
            notice.tone === 'error'
              ? 'bg-red-900 text-red-100'
              : notice.tone === 'warn'
                ? 'bg-amber-900 text-amber-100'
                : 'bg-ide-accent text-white'
          }`}
        >
          <span className="flex-1">{notice.text}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}>
            ×
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <SessionActivityBar
          view={sideView}
          onSelect={(view) => {
            setSideView(view);
            if (view === 'search') setSearchFocus((n) => n + 1);
          }}
        />
        <Group orientation="horizontal" id="ide-columns" className="min-h-0 flex-1">
          <Panel id="files" defaultSize="18%" minSize="10%">
            {/* Both stay mounted so the Search view keeps its query and results. */}
            <div className={sideView === 'explorer' ? 'h-full' : 'hidden'}>
              <FileTree
                entries={filesQuery.data?.entries}
                truncated={filesQuery.data?.truncated}
                error={
                  live
                    ? filesQuery.error
                      ? errorText(filesQuery.error)
                      : undefined
                    : 'Session ended.'
                }
                activePath={tabsState.active}
                dirtyPaths={dirtyPaths}
                onOpen={openFile}
              />
            </div>
            <div className={sideView === 'search' ? 'h-full' : 'hidden'}>
              <SearchView
                search={runSearch}
                disabled={!live}
                focusToken={searchFocus}
                onOpenMatch={openMatch}
              />
            </div>
          </Panel>
          <ResizeHandle orientation="horizontal" />
          <Panel id="center" defaultSize="56%" minSize="30%">
            <Group orientation="vertical" id="ide-center">
              <Panel id="editor" defaultSize="64%" minSize="20%">
                <EditorPane
                  tabs={tabsState.tabs}
                  active={tabsState.active}
                  onActivate={(path) => dispatch({ type: 'activate', path })}
                  onClose={closeTab}
                  onChange={(path, content) => dispatch({ type: 'edit', path, content })}
                  onSave={(path) => void saveFile(path)}
                  onResolveConflict={(path, choice) =>
                    dispatch({ type: 'resolveConflict', path, choice })
                  }
                  reveal={reveal}
                  onOpenLocation={openLocation}
                  loadBaseline={live ? loadBaseline : undefined}
                />
              </Panel>
              <ResizeHandle orientation="vertical" />
              <Panel id="bottom" defaultSize="36%" minSize="10%">
                <BottomPanel
                  tab={bottomTab}
                  onTabChange={showBottomTab}
                  run={runState}
                  canRun={Boolean(problem?.commands.run)}
                  onRun={(cmd) => void startRun(cmd)}
                  onStop={stopRun}
                  disabled={!live}
                  panels={{
                    Terminal: live ? (
                      <TerminalView sessionId={sessionId} visible={bottomTab === 'Terminal'} />
                    ) : (
                      <p className="p-3 text-xs text-ide-muted">Session ended: terminal closed.</p>
                    ),
                    Output: <OutputView ref={output} visible={bottomTab === 'Output'} />,
                    Brief: (
                      <BriefView
                        brief={briefQuery.data?.brief}
                        error={briefQuery.error ? errorText(briefQuery.error) : undefined}
                      />
                    ),
                    Coach: <CoachView sessionId={sessionId} live={live} />,
                  }}
                />
              </Panel>
            </Group>
          </Panel>
          <ResizeHandle orientation="horizontal" />
          <Panel id="agent" defaultSize="26%" minSize="18%">
            <AgentPanel
              sessionId={sessionId}
              live={live}
              activeFile={(() => {
                const tab = tabsState.tabs.find((t) => t.path === tabsState.active);
                return tab && !tab.loading && !tab.error
                  ? { path: tab.path, content: tab.content }
                  : null;
              })()}
              onOpenSettings={openSettings}
            />
          </Panel>
        </Group>
      </div>

      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}

      {confirmEnd && live && (
        <Dialog
          title="End this session?"
          onCancel={() => setConfirmEnd(false)}
          actions={
            <>
              <button
                type="button"
                className={dialogButton.neutral}
                onClick={() => setConfirmEnd(false)}
              >
                Keep working
              </button>
              <button
                type="button"
                className={dialogButton.danger}
                disabled={ending}
                onClick={() => void endSession()}
              >
                <StableLabel
                  label={ending ? 'Ending…' : 'End session'}
                  labels={['End session', 'Ending…']}
                />
              </button>
            </>
          }
        >
          <p>The container is stopped and the workspace is frozen for the debrief.</p>
          {dirtyCount > 0 && (
            <p className="mt-2 text-amber-300">
              {dirtyCount} unsaved file{dirtyCount > 1 ? 's' : ''} will be saved first.
            </p>
          )}
        </Dialog>
      )}

      {timeUpPrompt && live && !confirmEnd && (
        <Dialog
          title="Time is up"
          onCancel={() => {
            sessionStorage.setItem(timeUpKey, '1');
            setTimeUpPrompt(false);
          }}
          actions={
            <>
              <button
                type="button"
                className={dialogButton.neutral}
                disabled={extending}
                onClick={() => void keepGoing()}
              >
                <StableLabel
                  label={extending ? 'Extending…' : KEEP_GOING_LABEL}
                  labels={[KEEP_GOING_LABEL, 'Extending…']}
                />
              </button>
              <button
                type="button"
                className={dialogButton.danger}
                disabled={ending}
                onClick={() => void endSession()}
              >
                <StableLabel
                  label={ending ? 'Ending…' : 'End session'}
                  labels={['End session', 'Ending…']}
                />
              </button>
            </>
          }
        >
          <p>
            The {problem?.durationMinutes ?? ''} minutes are over. End the session now, or keep
            going in overtime ({OVERTIME_MINUTES} more minutes).
          </p>
        </Dialog>
      )}

      {ended && (
        <Dialog
          title="Session ended"
          actions={
            <>
              {initial.debrief?.available && (
                <button
                  type="button"
                  className={dialogButton.primary}
                  onClick={() => navigate(`/report/${sessionId}`)}
                >
                  View debrief
                </button>
              )}
              <button type="button" className={dialogButton.neutral} onClick={() => navigate('/')}>
                Back to problems
              </button>
            </>
          }
        >
          <p>{END_REASON_TEXT[ended.reason]}</p>
          {initial.debrief?.available ? (
            <p className="mt-2 text-ide-text">
              The coach produced a debrief with the rubric scores — open it for the full report, or
              reveal the reference solution behind the “Show solution” toggle.
            </p>
          ) : (
            <p className="mt-2 text-ide-muted">
              No debrief was produced for this session (the coach may be unavailable).
            </p>
          )}
        </Dialog>
      )}
    </div>
  );
}
