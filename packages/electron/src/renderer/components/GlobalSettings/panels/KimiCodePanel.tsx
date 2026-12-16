import React from 'react';
import { ProviderConfig } from '../../Settings/SettingsView';
import { HeadlessCliProviderPanel } from './HeadlessCliProviderPanel';

interface KimiCodePanelProps {
  config: ProviderConfig;
  onToggle: (enabled: boolean) => void;
}

export function KimiCodePanel({ config, onToggle }: KimiCodePanelProps) {
  return (
    <HeadlessCliProviderPanel
      config={config}
      onToggle={onToggle}
      toolId="kimi-code"
      title="Kimi Code"
      description="Moonshot AI's Kimi Code agent, run headlessly against your project. Uses your existing Kimi Code CLI login."
      commandName="Kimi Code"
      loginCommand="kimi login"
      docsUrl="https://www.kimi.com/code"
      docsLabel="Kimi Code documentation"
      // Kimi has no delete or move tool, so removals only appear as shell
      // commands and the filesystem watcher has to catch them.
      fileChangeFidelity="tool-args"
    />
  );
}
