/**
 * Lo que la ventana de Ajustes cambia del servidor (Hito 41, §6.32): con que
 * consola abre una nueva, y que CLIs no se usan.
 *
 *  - **La consola vale enseguida** para las que se abran desde ahora; las
 *    abiertas siguen con la suya. Una elegida que no esta instalada no se
 *    acepta: se elige de las que el servidor encontro, por id.
 *  - **Las CLIs apagadas valen al reiniciar.** Apagar una en caliente obligaria
 *    a soltar su historial, sus vigilantes y su lugar en la barra con la app
 *    andando; se guarda, y Ajustes dice que falta reiniciar mientras lo
 *    guardado y lo que corre no coincidan (`disabledAtStart`).
 *  - **"Mensajes programados" vale enseguida** (hito 51, §6.39), tambien si lo
 *    cambia la otra instancia que comparte la carpeta: el reloj lo relee en
 *    cada vuelta (`refreshScheduledMessages`).
 *  - **El esfuerzo al abrir vale en las pestanas que se abran o despierten
 *    desde ahora** (hito 60, §4.8.2), como la consola: las vivas siguen con el
 *    suyo. Se acepta solo un nivel que esa CLI declara en `launchEfforts`.
 *  - **El modelo al abrir vale en las conversaciones que empiecen desde
 *    ahora** (hito 61, §4.8.3): una que se reanuda sigue con el suyo. Se acepta
 *    solo un alias que esa CLI declara en `launchModels`.
 */

import { EventEmitter } from 'node:events';
import {
  launchEffortFor,
  launchModelFor,
  preferredLaunchModeFor,
  type AgentId,
  type AppSettingsChange,
  type AppSettingsStatus,
  type ConsoleShellId,
} from '@agent-workbench/shared';
import type { AgentRegistry } from './agents/registry.js';
import type { SettingsStore } from './settings-store.js';
import { pickShell, type ShellCandidate, type ShellLocation } from './shell-locator.js';

export interface AppSettingsServiceOptions {
  settings: SettingsStore;
  /** `get`, desde el hito 60: el esfuerzo al abrir (y desde el 61 el modelo) se acepta solo si esa CLI lo declara. */
  agents: Pick<AgentRegistry, 'disabledIds' | 'get'>;
  /** Las consolas instaladas, del arranque. */
  shells: readonly ShellCandidate[];
  /** A quien avisar que cambio la consola de las nuevas: el registro de terminales. */
  onShellChange: (shell: ShellLocation | null) => void;
  /** A quien avisar que cambio la CLI por defecto en Ajustes: el registro de CLIs. */
  onDefaultAgentChange?: (agent: AgentId | null) => void;
}

/** Por que no se acepto un cambio. Lo traduce el socket. */
export class AppSettingsChangeError extends Error {
  constructor(
    readonly reason:
      | 'shell-not-installed'
      | 'effort-not-offered'
      | 'model-not-offered'
      | 'mode-not-offered'
      | 'agent-not-available',
  ) {
    super(reason);
  }
}

export class AppSettingsService extends EventEmitter {
  private readonly disabledAtStart: AgentId[];

  constructor(private readonly options: AppSettingsServiceOptions) {
    super();
    this.disabledAtStart = options.agents.disabledIds();
  }

  /** La consola que abre una nueva con lo que dice `settings.json`. */
  currentShell(): ShellLocation | null {
    return pickShell(this.options.shells, this.options.settings.get().console.shell);
  }

  status(): AppSettingsStatus {
    const settings = this.options.settings.get();
    return {
      consoleShell: settings.console.shell,
      consoleShells: this.options.shells.map(({ id, label }) => ({ id, label })),
      shellName: this.currentShell()?.name ?? null,
      disabledAgents: [...settings.agents.disabled],
      disabledAtStart: [...this.disabledAtStart],
      scheduledMessages: settings.scheduledMessages.enabled,
      launchEffort: { ...settings.agents.launchEffort },
      launchModel: { ...settings.agents.launchModel },
      launchMode: { ...settings.agents.launchMode },
      helpOfferDismissed: settings.help.offerDismissed,
      defaultAgent: settings.agents.default,
    };
  }

  /**
   * Hito 66 (§6.41): la oferta del proyecto de ayuda no vuelve a salir, en
   * ninguna ventana (E10). Va aparte de `update` porque la pide tambien un
   * equipo remoto, que no cambia Ajustes. Ya descartada, no escribe nada.
   */
  async dismissHelpOffer(): Promise<void> {
    if (this.options.settings.get().help.offerDismissed) return;
    await this.options.settings.update({ help: { offerDismissed: true } });
    this.emit('status', this.status());
  }

  /** "Mensajes programados" encendido, segun lo ultimo leido (hito 51). */
  scheduledMessagesEnabled(): boolean {
    return this.options.settings.get().scheduledMessages.enabled;
  }

  /** Lo relee del disco; si la otra instancia lo cambio, avisa como cualquier cambio. */
  async refreshScheduledMessages(): Promise<void> {
    if (await this.options.settings.reloadScheduledMessages()) this.emit('status', this.status());
  }

  /** Guarda el cambio, avisa al registro si cambio la consola, y emite `status`. */
  async update(change: AppSettingsChange): Promise<void> {
    if (change.consoleShell !== undefined && !this.offered(change.consoleShell)) {
      throw new AppSettingsChangeError('shell-not-installed');
    }
    // Hito 60: solo un nivel que esa CLI acepta al arrancar. Quitarlo (null) vale siempre.
    const effort = change.launchEffort;
    if (effort !== undefined && effort.effort !== null) {
      const capabilities = this.options.agents.get(effort.agent)?.adapter.capabilities ?? null;
      if (capabilities === null || launchEffortFor(capabilities, effort.effort) === null) {
        throw new AppSettingsChangeError('effort-not-offered');
      }
    }
    // Hito 61: lo mismo con el modelo, solo un alias que esa CLI acepta al arrancar.
    const model = change.launchModel;
    if (model !== undefined && model.model !== null) {
      const capabilities = this.options.agents.get(model.agent)?.adapter.capabilities ?? null;
      if (capabilities === null || launchModelFor(capabilities, model.model) === null) {
        throw new AppSettingsChangeError('model-not-offered');
      }
    }
    // Hito 68: modo al abrir, solo uno que esa CLI declara en launchModes.
    const mode = change.launchMode;
    if (mode !== undefined && mode.mode !== null) {
      const capabilities = this.options.agents.get(mode.agent)?.adapter.capabilities ?? null;
      if (capabilities === null || preferredLaunchModeFor(capabilities, mode.mode) === null) {
        throw new AppSettingsChangeError('mode-not-offered');
      }
    }
    // CLI por defecto: solo una disponible ahora. Volver a automatica (null) vale siempre.
    if (change.defaultAgent !== undefined && change.defaultAgent !== null) {
      const entry = this.options.agents.get(change.defaultAgent);
      if (entry === null || entry.location === null) {
        throw new AppSettingsChangeError('agent-not-available');
      }
    }
    const before = this.currentShell();
    const agents = {
      ...(change.disabledAgents !== undefined ? { disabled: change.disabledAgents } : {}),
      ...(change.defaultAgent !== undefined ? { default: change.defaultAgent } : {}),
      ...(effort !== undefined ? { launchEffort: effort } : {}),
      ...(model !== undefined ? { launchModel: model } : {}),
      ...(mode !== undefined ? { launchMode: mode } : {}),
    };
    await this.options.settings.update({
      ...(change.consoleShell !== undefined ? { console: { shell: change.consoleShell } } : {}),
      ...(Object.keys(agents).length > 0 ? { agents } : {}),
      ...(change.scheduledMessages !== undefined ? { scheduledMessages: { enabled: change.scheduledMessages } } : {}),
    });
    const after = this.currentShell();
    if (after !== before) this.options.onShellChange(after);
    if (change.defaultAgent !== undefined) this.options.onDefaultAgentChange?.(change.defaultAgent);
    this.emit('status', this.status());
  }

  private offered(choice: ConsoleShellId): boolean {
    return choice === 'auto' || this.options.shells.some((shell) => shell.id === choice);
  }
}
