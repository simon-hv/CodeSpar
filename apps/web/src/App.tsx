import { Group, Panel } from 'react-resizable-panels';
import { AgentPanel } from './components/AgentPanel';
import { BottomPanel } from './components/BottomPanel';
import { EditorPane } from './components/EditorPane';
import { FileTree } from './components/FileTree';
import { ResizeHandle } from './components/ResizeHandle';
import { TopBar } from './components/TopBar';

/** Static IDE shell (SPEC §1). Data wiring comes with the session runner. */
export function App() {
  return (
    <div className="flex h-full flex-col">
      <TopBar />
      <Group orientation="horizontal" id="ide-columns" className="min-h-0 flex-1">
        <Panel id="files" defaultSize="18%" minSize="10%">
          <FileTree />
        </Panel>
        <ResizeHandle orientation="horizontal" />
        <Panel id="center" defaultSize="56%" minSize="30%">
          <Group orientation="vertical" id="ide-center">
            <Panel id="editor" defaultSize="68%" minSize="20%">
              <EditorPane />
            </Panel>
            <ResizeHandle orientation="vertical" />
            <Panel id="bottom" defaultSize="32%" minSize="10%">
              <BottomPanel />
            </Panel>
          </Group>
        </Panel>
        <ResizeHandle orientation="horizontal" />
        <Panel id="agent" defaultSize="26%" minSize="18%">
          <AgentPanel />
        </Panel>
      </Group>
    </div>
  );
}
