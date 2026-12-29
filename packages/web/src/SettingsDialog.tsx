/**
 * La ventana de Ajustes (Hito 41, §6.32), que se abre con la tuerca de la
 * cabecera.
 *
 * Pedido del usuario: un solo lugar para quitar lo que no usa —paneles, CLIs— y
 * elegir la consola. Junta tambien lo que estaba suelto en la cabecera: el
 * idioma sale de ahi y vive solo aca; el tema de la app se queda arriba, a un
 * clic, como pidio. El sonido y la campana tambien se quedan arriba, y solo ahi:
 * en este dialogo el control de volumen no entraba y se veia cortado (lo vio el
 * usuario al probar el Hito 41).
 *
 * Dos clases de ajuste, y la ventana no las mezcla:
 *
 *  - **De esta ventana** (el idioma, el tema de la terminal, los paneles): se
 *    guardan con las preferencias de la ventana (§6.26) y valen enseguida.
 *  - **Del servidor** (la consola, las CLIs, desde el hito 51 los mensajes
 *    programados, desde el 60 el esfuerzo al abrir y desde el 61 el modelo):
 *    van a `settings.json`. Una ventana remota los ve pero no los
 *    cambia, y con un servidor anterior no aparecen. Las CLIs valen al
 *    reiniciar, y la ventana lo dice mientras falte.
 *
 * `Escape` cierra sin llegar a la terminal, como los demas dialogos.
 *
 * Desde el 10-12-2026 va en grupos plegables, uno abierto a la vez, con lo
 * elegido en cada encabezado (`settings-groups.ts`): con varias CLIs no cabia
 * en la pantalla de una laptop. Lo que pide atencion va arriba, fuera de los
 * grupos.
 */

import { useEffect, useState, type ReactNode } from 'react';
import {
  isPermissionMode,
  type AgentId,
  type AgentInfo,
  type ConsoleShellId,
  type PermissionMode,
} from '@agent-workbench/shared';
import { modeLabel } from './agent-ui.js';
import { scheduledNeedsStatusLine } from './agent-ui.js';
import { effortLevelLabel, modelAliasLabel } from './AgentControls.js';
import { t, type MessageKey } from './i18n/index.js';
import { LocaleMenu } from './LocaleMenu.js';
import { NarratorSettings, narratorVoiceLabel } from './NarratorControls.js';
import type { NarratorState } from './useNarrator.js';
import { HIDEABLE_PANELS, type HideablePanel, type PanelVisibility } from './panel-visibility.js';
import {
  SETTINGS_GROUP_PREF,
  appearanceSummary,
  clisSummary,
  initialSettingsGroup,
  narratorSummary,
  panelsSummary,
  parseSettingsGroup,
  scheduledSummary,
  toggleSettingsGroup,
  type SettingsGroup,
} from './settings-groups.js';
import type { AppSettingsApi } from './useAppSettings.js';
import type { TerminalThemePreference, TerminalThemeState } from './useTerminalTheme.js';
import { vaultName } from './vault-ui.js';
import { readStored, writeStored } from './window-prefs.js';

/** Como se llama cada panel en la lista: el mismo nombre que tiene en la pantalla. */
const PANEL_NAMES: Readonly<Record<HideablePanel, MessageKey>> = {
  git: 'panel.tab.git',
  files: 'panel.tab.files',
  plans: 'panel.tab.plans',
  memory: 'panel.tab.memory',
  console: 'console.name',
  notes: 'notes.name',
};

const TERMINAL_THEME_NAMES: Readonly<Record<TerminalThemePreference, MessageKey>> = {
  dark: 'settings.terminalTheme.dark',
  follow: 'settings.terminalTheme.follow',
};

/** El conjunto de CLIs apagadas sin una, o con una. */
function toggled(list: readonly AgentId[], agent: AgentId, off: boolean): AgentId[] {
  const rest = list.filter((id) => id !== agent);
  return off ? [...rest, agent] : rest;
}

function sameSet(a: readonly AgentId[], b: readonly AgentId[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/**
 * Un grupo de Ajustes: el encabezado es un boton (Enter y Espacio, y el lector
 * de pantalla oye si esta abierto) con el titulo y lo elegido, y el cuerpo sale
 * solo abierto.
 */
function SettingsGroupSection({
  group,
  title,
  summary,
  open,
  onToggle,
  children,
}: {
  group: SettingsGroup;
  title: string;
  summary: string;
  open: boolean;
  onToggle: (group: SettingsGroup) => void;
  children: ReactNode;
}): JSX.Element {
  const bodyId = `settings-group-${group}`;
  return (
    <section className={`settings-group${open ? ' settings-group-open' : ''}`}>
      <button type="button" className="settings-group-header" aria-expanded={open} aria-controls={bodyId} onClick={() => onToggle(group)}>
        <span className="settings-group-chevron" aria-hidden="true">
          {open ? '▾' : '▸'}
        </span>
        <span className="settings-group-title">{title}</span>
        {summary.length > 0 && <span className="settings-group-summary">{summary}</span>}
      </button>
      {open && <div id={bodyId} className="settings-group-body">{children}</div>}
    </section>
  );
}

interface SettingsDialogProps {
  onClose: () => void;
  terminalTheme: TerminalThemeState;
  panels: PanelVisibility;
  /** Cuantas consolas hay abiertas: esconder la consola las cierra, y antes se pregunta. */
  consoleCount: number;
  /** Cierra las consolas y esconde la seccion. */
  onHideConsole: () => void;
  appSettings: AppSettingsApi;
  agents: readonly AgentInfo[];
  /** Una ventana que entro como equipo remoto: lo del servidor se ve, no se cambia. */
  remoteClient: boolean;
  /** null si la copia propia no se ofrece aca. */
  onOpenVault: (() => void) | null;
  /** null en una ventana remota, o con un servidor anterior al Hito 37. */
  onOpenRemote: (() => void) | null;
  /** Hito 66 (§6.41): una conversacion en el proyecto de ayuda; null con un servidor sin ayuda o sin CLI. */
  onOpenHelp: (() => void) | null;
  /** Abre el dialogo de la status line de esa CLI (27-10-2026). */
  onConfigureStatusLine: (agent: AgentId) => void;
  /** El narrador (hito 57, §6.40): su voz y su velocidad, de este navegador. */
  narrator?: NarratorState;
}

export function SettingsDialog({
  onClose,
  terminalTheme,
  panels,
  consoleCount,
  onHideConsole,
  appSettings,
  agents,
  remoteClient,
  onOpenVault,
  onOpenRemote,
  onOpenHelp,
  onConfigureStatusLine,
  narrator,
}: SettingsDialogProps): JSX.Element {
  const [confirmingConsole, setConfirmingConsole] = useState(false);
  const status = appSettings.status;
  const serverEditable = status !== null && !remoteClient;
  /*
    Lo elegido mientras el servidor contesta. Sin esto la casilla volvia atras
    un instante: dice lo que dice el servidor, y el servidor todavia no se
    entero. Llega el estado nuevo —o un error— y manda otra vez el servidor.
  */
  const [pendingShell, setPendingShell] = useState<ConsoleShellId | null>(null);
  const [pendingDisabled, setPendingDisabled] = useState<AgentId[] | null>(null);
  const [pendingScheduled, setPendingScheduled] = useState<boolean | null>(null);
  const [pendingEffort, setPendingEffort] = useState<{ agent: AgentId; effort: string | null } | null>(null);
  const [pendingModel, setPendingModel] = useState<{ agent: AgentId; model: string | null } | null>(null);
  const [pendingMode, setPendingMode] = useState<{ agent: AgentId; mode: PermissionMode | null } | null>(null);
  const [pendingDefaultAgent, setPendingDefaultAgent] = useState<{ agent: AgentId | null } | null>(null);
  useEffect(() => {
    setPendingShell(null);
    setPendingDisabled(null);
    setPendingScheduled(null);
    setPendingEffort(null);
    setPendingModel(null);
    setPendingMode(null);
    setPendingDefaultAgent(null);
  }, [status, appSettings.problem]);
  const shownShell = pendingShell ?? status?.consoleShell ?? 'auto';
  const shownDisabled = pendingDisabled ?? status?.disabledAgents ?? [];
  const shownScheduled = pendingScheduled ?? status?.scheduledMessages ?? false;
  const availableEnabledAgents = agents.filter((agent) => agent.available && !shownDisabled.includes(agent.id));
  const rawDefaultAgent = pendingDefaultAgent !== null ? pendingDefaultAgent.agent : (status?.defaultAgent ?? null);
  const shownDefaultAgent =
    rawDefaultAgent !== null && availableEnabledAgents.some((agent) => agent.id === rawDefaultAgent) ? rawDefaultAgent : '';
  const defaultAgentSummary =
    shownDefaultAgent.length > 0 ? (availableEnabledAgents.find((agent) => agent.id === shownDefaultAgent)?.label ?? null) : null;
  // Hito 60 (§4.8.2): las CLIs instaladas y prendidas que aceptan el esfuerzo al arrancar.
  const launchEffortAgents = agents.filter(
    (agent) => agent.available && !shownDisabled.includes(agent.id) && (agent.capabilities.launchEfforts?.length ?? 0) > 0,
  );
  const shownEffort = (agent: AgentId): string =>
    (pendingEffort?.agent === agent ? pendingEffort.effort : status?.launchEffort[agent]) ?? '';
  // Hito 61 (§4.8.3): las que aceptan el modelo al arrancar, con el mismo criterio.
  const launchModelAgents = agents.filter(
    (agent) => agent.available && !shownDisabled.includes(agent.id) && (agent.capabilities.launchModels?.length ?? 0) > 0,
  );
  const shownModel = (agent: AgentId): string =>
    (pendingModel?.agent === agent ? pendingModel.model : status?.launchModel[agent]) ?? '';
  // Hito 68: las que aceptan modo de permiso al arrancar.
  const launchModeAgents = agents.filter(
    (agent) => agent.available && !shownDisabled.includes(agent.id) && (agent.capabilities.launchModes?.length ?? 0) > 0,
  );
  const shownLaunchMode = (agent: AgentId): string =>
    (pendingMode?.agent === agent ? pendingMode.mode : status?.launchMode[agent]) ?? '';

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const togglePanel = (panel: HideablePanel, visible: boolean): void => {
    if (panel === 'console' && !visible && consoleCount > 0) {
      setConfirmingConsole(true);
      return;
    }
    panels.setVisible(panel, visible);
  };

  const autoShell = status?.consoleShells.find((shell) => shell.id !== 'git-bash' && shell.id !== 'zsh') ?? null;
  const restartPending = status !== null && !sameSet(status.disabledAgents, status.disabledAtStart);

  const shellChoices: { id: ConsoleShellId; label: string }[] =
    status === null
      ? []
      : [
          {
            id: 'auto',
            label: autoShell === null ? t('settings.console.auto') : t('settings.console.autoWith', { shell: autoShell.label }),
          },
          ...status.consoleShells,
        ];

  // El grupo abierto: el de lo que pide atencion, si no el ultimo que se uso (`settings-groups.ts`).
  const [openGroup, setOpenGroup] = useState<SettingsGroup | null>(() =>
    initialSettingsGroup(readStored(SETTINGS_GROUP_PREF, 'none', parseSettingsGroup), restartPending ? 'clis' : null),
  );
  const toggleGroup = (group: SettingsGroup): void => {
    const next = toggleSettingsGroup(openGroup, group);
    setOpenGroup(next);
    writeStored(SETTINGS_GROUP_PREF, next ?? 'none');
  };

  // Lo que dice cada encabezado, con lo que se ve elegido ahora (tambien lo que espera al servidor).
  const hiddenPanels = HIDEABLE_PANELS.filter((panel) => !panels.isVisible(panel)).map((panel) => t(PANEL_NAMES[panel]));
  const shellSummary =
    status !== null && status.consoleShells.length > 0 ? (shellChoices.find((choice) => choice.id === shownShell)?.label ?? null) : null;
  const installedAgents = status === null ? [] : agents.filter((agent) => agent.available || status.disabledAtStart.includes(agent.id));
  const launchChoices = [
    ...launchModelAgents.flatMap((agent) => {
      const alias = shownModel(agent.id);
      return alias.length === 0 ? [] : [modelAliasLabel(alias, agent.capabilities.models)];
    }),
    ...launchEffortAgents.flatMap((agent) => {
      const level = shownEffort(agent.id);
      return level.length === 0 ? [] : [effortLevelLabel(level)];
    }),
  ];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal settings-dialog"
        role="dialog"
        aria-label={t('settings.title')}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="modal-header">
          <span className="modal-title">{t('settings.title')}</span>
          <button className="icon-button" onClick={onClose} title={t('common.closeEsc')}>
            ×
          </button>
        </header>

        <div className="modal-body settings-body">
          {/* Lo que pide atencion, arriba y fuera de los grupos: se ve con todos plegados. */}
          {status === null && <p className="modal-hint">{t('settings.oldServer')}</p>}
          {status !== null && remoteClient && <p className="modal-hint">{t('settings.hostOnly')}</p>}
          {restartPending && <p className="settings-restart">{t('settings.cli.restart')}</p>}
          {appSettings.problem !== null && (
            <p className="settings-problem" role="alert">
              {appSettings.problem}
              <button className="link-button" onClick={appSettings.dismissProblem}>
                {t('common.close')}
              </button>
            </p>
          )}

          <SettingsGroupSection
            group="appearance"
            title={t('settings.section.appearance')}
            summary={appearanceSummary(terminalTheme.preference)}
            open={openGroup === 'appearance'}
            onToggle={toggleGroup}
          >
            <div className="settings-row">
              <span className="settings-label">{t('settings.language')}</span>
              <LocaleMenu />
            </div>
            <div className="settings-row settings-row-top">
              <span className="settings-label">{t('settings.terminalTheme')}</span>
              <div className="settings-choices" role="radiogroup" aria-label={t('settings.terminalTheme')}>
                {(['dark', 'follow'] as const).map((preference) => (
                  <label key={preference} className="settings-choice">
                    <input
                      type="radio"
                      name="terminal-theme"
                      checked={terminalTheme.preference === preference}
                      onChange={() => terminalTheme.setPreference(preference)}
                    />
                    {t(TERMINAL_THEME_NAMES[preference])}
                  </label>
                ))}
                <p className="modal-hint">{t('settings.terminalTheme.hint')}</p>
              </div>
            </div>
          </SettingsGroupSection>

          <SettingsGroupSection
            group="panels"
            title={t('settings.section.panelsConsole')}
            summary={panelsSummary(hiddenPanels, shellSummary)}
            open={openGroup === 'panels'}
            onToggle={toggleGroup}
          >
            <h4 className="settings-subsection">{t('settings.section.panels')}</h4>
            <div className="settings-panels">
              {HIDEABLE_PANELS.map((panel) => (
                <label key={panel} className="settings-choice">
                  <input
                    type="checkbox"
                    checked={panels.isVisible(panel)}
                    onChange={(event) => togglePanel(panel, event.target.checked)}
                  />
                  {t(PANEL_NAMES[panel])}
                </label>
              ))}
            </div>
            {confirmingConsole && (
              <div className="settings-confirm" role="alert">
                <span>{t('settings.panels.consoleConfirm', { count: consoleCount })}</span>
                <button
                  className="link-button"
                  onClick={() => {
                    setConfirmingConsole(false);
                    onHideConsole();
                  }}
                >
                  {t('settings.panels.consoleConfirmYes')}
                </button>
                <button className="link-button" onClick={() => setConfirmingConsole(false)}>
                  {t('common.cancel')}
                </button>
              </div>
            )}
            <p className="modal-hint">{t('settings.panels.cliAlways')}</p>

            {/* La consola es del servidor: con uno anterior no se elige (el aviso va arriba). */}
            {status !== null && (
              <>
                <h4 className="settings-subsection">{t('settings.section.console')}</h4>
                {status.consoleShells.length === 0 ? (
                  <p className="modal-hint">{t('console.noShell')}</p>
                ) : (
                  <div className="settings-choices" role="radiogroup" aria-label={t('settings.section.console')}>
                    {shellChoices.map((choice) => (
                      <label key={choice.id} className="settings-choice">
                        <input
                          type="radio"
                          name="console-shell"
                          checked={shownShell === choice.id}
                          disabled={!serverEditable}
                          onChange={() => {
                            setPendingShell(choice.id);
                            appSettings.setConsoleShell(choice.id);
                          }}
                        />
                        {choice.label}
                      </label>
                    ))}
                    <p className="modal-hint">{t('settings.console.hint')}</p>
                  </div>
                )}
              </>
            )}
          </SettingsGroupSection>

          {status !== null && (
            <SettingsGroupSection
              group="clis"
              title={t('settings.section.clis')}
              summary={clisSummary(
                installedAgents.filter((agent) => !shownDisabled.includes(agent.id)).length,
                installedAgents.length,
                launchChoices,
                defaultAgentSummary,
              )}
              open={openGroup === 'clis'}
              onToggle={toggleGroup}
            >
              <ul className="settings-clis">
                {agents.map((agent) => {
                  const off = shownDisabled.includes(agent.id);
                  const offAtStart = status.disabledAtStart.includes(agent.id);
                  const installed = agent.available || offAtStart;
                  return (
                    <li key={agent.id} className="settings-cli">
                      {installed ? (
                        <label className="settings-choice">
                          <input
                            type="checkbox"
                            checked={!off}
                            disabled={!serverEditable}
                            onChange={(event) => {
                              const next = toggled(shownDisabled, agent.id, !event.target.checked);
                              setPendingDisabled(next);
                              appSettings.setDisabledAgents(next);
                            }}
                          />
                          <span className="settings-cli-name">{agent.label}</span>
                        </label>
                      ) : (
                        <span className="settings-cli-name settings-cli-missing">{agent.label}</span>
                      )}
                      <span className="settings-cli-detail">
                        {agent.available
                          ? (agent.version ?? '')
                          : offAtStart
                            ? t('settings.cli.disabled')
                            : t('settings.cli.notInstalled')}
                      </span>
                      {!installed && (
                        <a className="link-button" href={agent.installUrl} target="_blank" rel="noreferrer noopener">
                          {t('settings.cli.install')}
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
              <p className="modal-hint">{t('settings.cli.hint')}</p>

              {availableEnabledAgents.length >= 2 && (
                <>
                  <div className="settings-row">
                    <label className="settings-label" htmlFor="default-agent">
                      {t('settings.defaultAgent.label')}
                    </label>
                    <select
                      id="default-agent"
                      className="agent-select settings-select"
                      value={shownDefaultAgent}
                      disabled={!serverEditable}
                      onChange={(event) => {
                        const agent = event.target.value.length > 0 ? (event.target.value as AgentId) : null;
                        setPendingDefaultAgent({ agent });
                        appSettings.setDefaultAgent(agent);
                      }}
                    >
                      <option value="">
                        {t('settings.defaultAgent.auto', { agent: availableEnabledAgents[0]?.label ?? '' })}
                      </option>
                      {availableEnabledAgents.map((agent) => (
                        <option key={agent.id} value={agent.id}>
                          {agent.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="modal-hint">{t('settings.defaultAgent.hint')}</p>
                </>
              )}

              {/*
                Hito 61 (§4.8.3): con que modelo empieza la app las conversaciones
                nuevas de cada CLI que lo acepta al arrancar. Viene en "El de su
                configuracion", que la lanza como siempre. Una conversacion que se
                reanuda sigue con el suyo.
              */}
              {launchModelAgents.map((agent) => (
                <div key={agent.id} className="settings-row">
                  <label className="settings-label" htmlFor={`launch-model-${agent.id}`}>
                    {t('settings.launchModel.label', { agent: agent.label })}
                  </label>
                  <select
                    id={`launch-model-${agent.id}`}
                    className="agent-select settings-select"
                    value={shownModel(agent.id)}
                    disabled={!serverEditable}
                    onChange={(event) => {
                      const model = event.target.value.length > 0 ? event.target.value : null;
                      setPendingModel({ agent: agent.id, model });
                      appSettings.setLaunchModel(agent.id, model);
                    }}
                  >
                    <option value="">{t('settings.launchModel.cli')}</option>
                    {(agent.capabilities.launchModels ?? []).map((alias) => (
                      <option key={alias} value={alias}>
                        {modelAliasLabel(alias, agent.capabilities.models)}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
              {launchModelAgents.length > 0 && <p className="modal-hint">{t('settings.launchModel.hint')}</p>}

              {/* Hito 68: modo de permiso al abrir cada CLI que lo acepta al arrancar. */}
              {launchModeAgents.map((agent) => {
                const value = shownLaunchMode(agent.id);
                const isBypass = value === 'bypassPermissions';
                return (
                  <div key={agent.id} className="settings-row">
                    <label className="settings-label" htmlFor={`launch-mode-${agent.id}`}>
                      {t('settings.launchMode.label', { agent: agent.label })}
                    </label>
                    <select
                      id={`launch-mode-${agent.id}`}
                      className={`agent-select settings-select${isBypass ? ' agent-select-mode-danger' : ''}`}
                      value={value}
                      disabled={!serverEditable}
                      onChange={(event) => {
                        const raw = event.target.value;
                        const mode = raw.length > 0 && isPermissionMode(raw) ? raw : null;
                        setPendingMode({ agent: agent.id, mode });
                        appSettings.setLaunchMode(agent.id, mode);
                      }}
                    >
                      <option value="">{t('settings.launchMode.default')}</option>
                      {(agent.capabilities.launchModes ?? []).map((entry) => (
                        <option
                          key={entry}
                          value={entry}
                          className={entry === 'bypassPermissions' ? 'agent-select-danger' : undefined}
                        >
                          {modeLabel(entry)}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
              {launchModeAgents.length > 0 && <p className="modal-hint">{t('settings.launchMode.hint')}</p>}

              {/*
                Hito 60 (§4.8.2): con que esfuerzo abre la app cada CLI que lo acepta
                al arrancar. Viene en "El de su configuracion", que la lanza como
                siempre. Vale en las pestanas que se abran o despierten desde ahora.
              */}
              {launchEffortAgents.map((agent) => (
                <div key={agent.id} className="settings-row">
                  <label className="settings-label" htmlFor={`launch-effort-${agent.id}`}>
                    {t('settings.launchEffort.label', { agent: agent.label })}
                  </label>
                  <select
                    id={`launch-effort-${agent.id}`}
                    className="agent-select settings-select"
                    value={shownEffort(agent.id)}
                    disabled={!serverEditable}
                    onChange={(event) => {
                      const effort = event.target.value.length > 0 ? event.target.value : null;
                      setPendingEffort({ agent: agent.id, effort });
                      appSettings.setLaunchEffort(agent.id, effort);
                    }}
                  >
                    <option value="">{t('settings.launchEffort.cli')}</option>
                    {(agent.capabilities.launchEfforts ?? []).map((level) => (
                      <option key={level} value={level}>
                        {effortLevelLabel(level)}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
              {launchEffortAgents.length > 0 && <p className="modal-hint">{t('settings.launchEffort.hint')}</p>}
            </SettingsGroupSection>
          )}

          {/*
            Hito 51 (§6.39): viene apagado, porque no es un uso comun. Apagarlo
            no borra lo programado: queda en pausa, y vuelve a correr al encenderlo.
            Con la casilla encendida se nombra cada CLI instalada a la que le
            falta su status line para tener el reloj (27-10-2026).
          */}
          {status !== null && (
            <SettingsGroupSection
              group="scheduled"
              title={t('settings.section.scheduled')}
              summary={scheduledSummary(shownScheduled)}
              open={openGroup === 'scheduled'}
              onToggle={toggleGroup}
            >
              <label className="settings-choice">
                <input
                  type="checkbox"
                  checked={shownScheduled}
                  disabled={!serverEditable}
                  onChange={(event) => {
                    setPendingScheduled(event.target.checked);
                    appSettings.setScheduledMessages(event.target.checked);
                  }}
                />
                {t('settings.scheduled.enable')}
              </label>
              <p className="modal-hint">{t('settings.scheduled.hint')}</p>
              {shownScheduled &&
                scheduledNeedsStatusLine(agents, shownDisabled).map((agent) => (
                  <p key={agent.id} className="modal-hint">
                    {t('settings.scheduled.needsStatusLine', { agent: agent.label })}{' '}
                    <button className="link-button" onClick={() => onConfigureStatusLine(agent.id)}>
                      {t('meter.configure')}
                    </button>
                  </p>
                ))}
            </SettingsGroupSection>
          )}

          {/* Hito 57: la voz del narrador va con este navegador, como el tema; tambien en una ventana remota. */}
          {narrator !== undefined && narrator.available && (
            <SettingsGroupSection
              group="narrator"
              title={t('settings.section.narrator')}
              summary={narratorSummary(narratorVoiceLabel(narrator), narrator.rate)}
              open={openGroup === 'narrator'}
              onToggle={toggleGroup}
            >
              <NarratorSettings narrator={narrator} />
            </SettingsGroupSection>
          )}

          {(onOpenVault !== null || onOpenRemote !== null || onOpenHelp !== null) && (
            <>
              {/* "Mas" no se pliega: son tres botones, y plegados no ahorran nada. */}
              <h3 className="modal-section settings-more-title">{t('settings.section.more')}</h3>
              {/*
                Con el formato de botones del resto de la app —el de "Abrir con la
                app del sistema"—, no como enlaces (pedido del usuario el
                05-10-2026).
              */}
              <div className="settings-row settings-more">
                {onOpenVault !== null && (
                  <button className="primary-button primary-button-small" onClick={onOpenVault}>
                    {t('settings.more.open', { name: vaultName() })}
                  </button>
                )}
                {onOpenRemote !== null && (
                  <button className="primary-button primary-button-small" onClick={onOpenRemote}>
                    {t('settings.more.open', { name: t('app.header.remoteAccess') })}
                  </button>
                )}
                {onOpenHelp !== null && (
                  <button className="primary-button primary-button-small" onClick={onOpenHelp} title={t('help.offer.cost')}>
                    {t('settings.more.help')}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
