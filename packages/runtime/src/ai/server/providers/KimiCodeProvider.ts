/**
 * Kimi Code agent provider (Moonshot AI).
 *
 * Runs `kimi acp` as a long-lived ACP v1 connection, on the same
 * `HeadlessCliAgentProvider` body as Grok Build. Uses the user's own
 * `kimi login`; no API key passes through Nimbalyst.
 *
 * File tracking is `'tool-args'`: Kimi's `Write` and `Edit` name their file,
 * but deletes and moves are shell commands, so the filesystem watcher stays
 * on. `providerFileTracking.ts` is the declaration.
 */

import { KimiACPProtocol, KIMI_DEFAULT_MODEL_ID, kimiDiscoveryWorkspace } from '../protocols/KimiACPProtocol';
import { DEFAULT_MODELS } from '../../modelConstants';
import type { AIModel, AIProviderType } from '../types';
import type { MCPServerConfig } from '../../../types/MCPServerConfig';
import {
  HeadlessCliAgentProvider,
  buildHeadlessChildEnvironment,
  type HeadlessCliAgentDescriptor,
  type HeadlessCliEnvironmentLoaders,
} from './HeadlessCliAgentProvider';

const DESCRIPTOR: HeadlessCliAgentDescriptor = {
  providerName: 'kimi-code' as AIProviderType,
  displayName: 'Kimi Code',
  description: 'Moonshot AI Kimi Code CLI agent over the Agent Client Protocol',
  executableName: 'kimi',
  // Kimi's self-updating install lives in `~/.kimi-code/bin`; npm installs
  // land on PATH.
  homeRelativeInstallPaths: ['.kimi-code/bin/kimi', '.local/bin/kimi'],
  notInstalledMessage:
    'The Kimi Code CLI is not installed. Install it with:\n\n'
    + '  npm install -g @moonshot-ai/kimi-code\n\n'
    + 'Then run `kimi login` to authenticate.',
  notLoggedInMessage:
    'Kimi Code is not signed in. Run `kimi login` in your terminal, then try again.',
  permissionModeMessage: 'Kimi Code permission request could not be delivered.',
  supportsToolPermissions: true,
};

const DISCOVERY_TIMEOUT_MS = 15_000;

export class KimiCodeProvider extends HeadlessCliAgentProvider {
  static readonly DEFAULT_MODEL = DEFAULT_MODELS['kimi-code'];

  protected readonly descriptor = DESCRIPTOR;
  protected readonly protocol: KimiACPProtocol;

  private static mcpConfigLoader: ((workspacePath?: string) => Promise<Record<string, MCPServerConfig>>) | null = null;
  private static shellEnvironmentLoader: (() => Record<string, string> | null) | null = null;
  private static enhancedPathLoader: (() => string) | null = null;
  private static kimiPathLoader: (() => string | null) | null = null;

  constructor(deps?: { protocol?: KimiACPProtocol }) {
    super(KimiCodeProvider.loaders());
    this.protocol = deps?.protocol ?? new KimiACPProtocol({
      onPermissionRequest: (request) => this.resolveACPPermissionRequest(request),
    });
  }

  private static loaders(): HeadlessCliEnvironmentLoaders {
    return {
      mcpConfigLoader: KimiCodeProvider.mcpConfigLoader,
      shellEnvironmentLoader: KimiCodeProvider.shellEnvironmentLoader,
      enhancedPathLoader: KimiCodeProvider.enhancedPathLoader,
      executablePathLoader: KimiCodeProvider.kimiPathLoader,
    };
  }

  protected getLoaders(): HeadlessCliEnvironmentLoaders {
    return KimiCodeProvider.loaders();
  }

  protected configureProtocol(executablePath: string, env: Record<string, string> | null): void {
    this.protocol.setExecutablePath(executablePath);
    this.protocol.setProcessEnv(env);
  }

  protected getDefaultModelId(): string {
    return KimiCodeProvider.DEFAULT_MODEL;
  }

  // --- Static injection setters (Electron main process, at startup) ---

  static setMCPConfigLoader(loader: ((workspacePath?: string) => Promise<Record<string, MCPServerConfig>>) | null): void {
    KimiCodeProvider.mcpConfigLoader = loader;
  }

  static setShellEnvironmentLoader(loader: (() => Record<string, string> | null) | null): void {
    KimiCodeProvider.shellEnvironmentLoader = loader;
  }

  static setEnhancedPathLoader(loader: (() => string) | null): void {
    KimiCodeProvider.enhancedPathLoader = loader;
  }

  static setKimiPathLoader(loader: (() => string | null) | null): void {
    KimiCodeProvider.kimiPathLoader = loader;
  }

  /**
   * Kimi has no `models` command. Its catalog is the `model` config option on
   * an ACP `session/new`, which is what this reads. A session that is never
   * prompted is not added to Kimi's session list. If the CLI cannot be
   * reached, only the default entry is returned so the picker is never empty.
   */
  static async getModels(): Promise<AIModel[]> {
    const models: AIModel[] = [{
      id: DEFAULT_MODELS['kimi-code'],
      name: 'Default (Kimi setting)',
      provider: 'kimi-code' as AIProviderType,
    }];
    for (const option of await KimiCodeProvider.discoverModelOptions()) {
      models.push({
        id: `kimi-code:${option.value}`,
        name: option.name,
        provider: 'kimi-code' as AIProviderType,
      });
    }
    return models;
  }

  static getDefaultModel(): string {
    return DEFAULT_MODELS['kimi-code'];
  }

  private static async discoverModelOptions(): Promise<Array<{ value: string; name: string }>> {
    const protocol = new KimiACPProtocol();
    const command = KimiCodeProvider.kimiPathLoader?.() ?? KimiCodeProvider.findInstalledKimi();
    if (command) protocol.setExecutablePath(command);
    protocol.setProcessEnv(buildHeadlessChildEnvironment(KimiCodeProvider.loaders()));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const session = await Promise.race([
        protocol.createSession({ workspacePath: kimiDiscoveryWorkspace(), model: KIMI_DEFAULT_MODEL_ID }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Kimi model discovery timed out')), DISCOVERY_TIMEOUT_MS);
        }),
      ]);
      return protocol.getModelOptions(session.id);
    } catch {
      return [];
    } finally {
      if (timer) clearTimeout(timer);
      protocol.destroy();
    }
  }

  /** Static twin of `resolveExecutable()`, for discovery before any instance exists. */
  private static findInstalledKimi(): string | undefined {
    const instance = new KimiCodeProvider();
    try {
      return instance.resolveExecutable();
    } finally {
      instance.destroy();
    }
  }
}
