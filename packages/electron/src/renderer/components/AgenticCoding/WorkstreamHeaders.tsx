import React from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { PanelContainer } from '../../extensions/panels/PanelContainer';
import { usePanels } from '../../extensions/panels/usePanels';
import { activeExtensionPanelAtom } from '../../store/atoms/extensionPanels';
import { workstreamListScopeButtonAtom } from '../../store/atoms/workstreamGutter';

/** What extensions show above the sessions while the list is narrowed to one workstream. */
export function WorkstreamHeaders({ workspacePath }: { workspacePath: string }) {
  const workstreamId = useAtomValue(workstreamListScopeButtonAtom(workspacePath))?.sessionId;
  const openPanel = useSetAtom(activeExtensionPanelAtom);
  const panels = usePanels();
  if (!workstreamId) return null;
  return (
    <>
      {panels.filter((panel) => panel.workstreamHeader).map((panel) => (
        <PanelContainer
          key={panel.id}
          panel={panel}
          workspacePath={workspacePath}
          workstreamId={workstreamId}
          onOpenFile={(filePath) => void window.electronAPI.invoke('workspace:open-file', { workspacePath, filePath })}
          onOpenPanel={openPanel}
          onClose={() => {}}
        />
      ))}
    </>
  );
}
