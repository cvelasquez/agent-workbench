/**
 * Lo que la ventana de Ajustes (Hito 41, §6.32) lee y cambia del servidor.
 *
 * Son ajustes de `settings.json` que deciden cosas del servidor: que consola
 * abre una nueva, que CLIs no se usan y, desde el hito 51, si se programan
 * mensajes (§6.39). El resto de Ajustes (el idioma, el tema de la terminal, que
 * paneles se ven) es de la ventana y no viaja (§6.26).
 *
 * El cliente nunca manda una ruta: elige una consola por su id, de las que el
 * servidor encontro instaladas.
 */

import { isAgentId, isEffortLevel, isModelAlias, type AgentId } from './agents.js';
import { isPermissionMode, type PermissionMode } from './permission-modes.js';
import { asArrayFiltered, asLiteral, asNonEmptyString, asRecord } from './validation.js';

/**
 * Con que consola abre una nueva. `auto` es la de siempre (en Windows, `pwsh`,
 * `powershell` o `cmd`, en ese orden; en macOS y Linux, `$SHELL`). `login` es la
 * de `$SHELL`, para elegirla aunque no sea la automatica.
 */
export type ConsoleShellId = 'auto' | 'pwsh' | 'powershell' | 'cmd' | 'git-bash' | 'login' | 'bash' | 'sh' | 'zsh';

export const CONSOLE_SHELL_IDS: readonly ConsoleShellId[] = [
  'auto',
  'pwsh',
  'powershell',
  'cmd',
  'git-bash',
  'login',
  'bash',
  'sh',
  'zsh',
];

/** Una consola instalada que se puede elegir. */
export interface ConsoleShellOption {
  id: Exclude<ConsoleShellId, 'auto'>;
  /** Como se la nombra: "PowerShell 7", "Windows PowerShell", "Git Bash". */
  label: string;
}

export interface AppSettingsStatus {
  /** La elegida en `settings.json`. */
  consoleShell: ConsoleShellId;
  /** Las instaladas, en el orden de la automatica. */
  consoleShells: ConsoleShellOption[];
  /** El nombre de la consola que abre una nueva ahora, o null si no hay ninguna. */
  shellName: string | null;
  /** Las CLIs que el usuario apago, segun `settings.json`. */
  disabledAgents: AgentId[];
  /**
   * Las que este arranque dejo apagadas. Apagar o prender una CLI vale al
   * reiniciar la app: si difiere de `disabledAgents`, Ajustes lo dice.
   */
  disabledAtStart: AgentId[];
  /**
   * Hito 51: "Mensajes programados" encendido. Viene apagado, y un servidor
   * anterior no lo manda: la web lo lee como apagado.
   */
  scheduledMessages: boolean;
  /**
   * Hito 60 (§4.8.2): con que esfuerzo abre la app cada CLI que lo acepta al
   * arrancar. Una CLI que no esta, "el de su configuracion". Un servidor
   * anterior no lo manda: vacio.
   */
  launchEffort: LaunchEffortSettings;
  /**
   * Hito 61 (§4.8.3): con que modelo empieza la app las conversaciones nuevas
   * de cada CLI que lo acepta al arrancar. Una CLI que no esta, "el de su
   * configuracion". Un servidor anterior no lo manda: vacio.
   */
  launchModel: LaunchModelSettings;
  /**
   * Hito 68: con que modo de permiso empieza la app las pestanas nuevas de cada
   * CLI que lo acepta al arrancar (`launchModes`). Una CLI que no esta usa el
   * modo por defecto del adaptador.
   */
  launchMode: LaunchModeSettings;
  /**
   * Hito 66 (§6.41): la oferta del proyecto de ayuda ya no se muestra, en
   * ninguna ventana (E10): la descarto el usuario o ya abrio la ayuda. Un
   * servidor anterior no lo manda, y tampoco ofrece la ayuda.
   */
  helpOfferDismissed: boolean;
  /**
   * CLI por defecto elegida en `settings.json`, o null = automatica (la
   * primera disponible en orden de registro). Ausente en un servidor anterior:
   * null.
   */
  defaultAgent: AgentId | null;
}

/** El esfuerzo al abrir de cada CLI que lo tiene elegido (hito 60). */
export type LaunchEffortSettings = Partial<Record<AgentId, string>>;

/** El modelo al abrir de cada CLI que lo tiene elegido, por su alias (hito 61). */
export type LaunchModelSettings = Partial<Record<AgentId, string>>;

/** El modo de permiso al abrir de cada CLI que lo tiene elegido (hito 68). */
export type LaunchModeSettings = Partial<Record<AgentId, PermissionMode>>;

export function parseLaunchModeSettings(value: unknown): LaunchModeSettings | null {
  const record = asRecord(value);
  if (record === null) return null;
  const parsed: LaunchModeSettings = {};
  for (const [agent, mode] of Object.entries(record)) {
    if (isAgentId(agent) && isPermissionMode(mode)) parsed[agent] = mode;
  }
  return parsed;
}

/**
 * Los alias guardados de cada CLI, sin los que no sirven. Como el esfuerzo:
 * una CLI que esta build no conoce, o un alias sin forma de alias
 * (`opus&calc`, `OPUS`), se descarta solo, sin llevarse el resto. null si no
 * es un objeto.
 */
export function parseLaunchModelSettings(value: unknown): LaunchModelSettings | null {
  const record = asRecord(value);
  if (record === null) return null;
  const parsed: LaunchModelSettings = {};
  for (const [agent, model] of Object.entries(record)) {
    if (isAgentId(agent) && isModelAlias(model)) parsed[agent] = model;
  }
  return parsed;
}

/**
 * Los niveles guardados de cada CLI, sin los que no sirven. Una CLI que esta
 * build no conoce, o un nivel sin forma de nivel (`max&calc`, `MAX`), se
 * descarta solo, sin llevarse el resto. null si no es un objeto.
 */
export function parseLaunchEffortSettings(value: unknown): LaunchEffortSettings | null {
  const record = asRecord(value);
  if (record === null) return null;
  const parsed: LaunchEffortSettings = {};
  for (const [agent, effort] of Object.entries(record)) {
    if (isAgentId(agent) && isEffortLevel(effort)) parsed[agent] = effort;
  }
  return parsed;
}

function asConsoleShellId(value: unknown): ConsoleShellId | null {
  return asLiteral(value, CONSOLE_SHELL_IDS);
}

function parseConsoleShellOption(value: unknown): ConsoleShellOption | null {
  const record = asRecord(value);
  if (record === null) return null;
  const id = asConsoleShellId(record['id']);
  const label = asNonEmptyString(record['label']);
  return id === null || id === 'auto' || label === null ? null : { id, label };
}

/**
 * Las CLIs de una lista que esta build conoce, sin repetir. Lo que no es una
 * —una desconocida, algo que ni es texto— se descarta solo, sin llevarse el
 * resto. null si no es una lista.
 */
export function asAgentIdList(value: unknown): AgentId[] | null {
  if (!Array.isArray(value)) return null;
  return [...new Set(value.filter((item): item is AgentId => typeof item === 'string' && isAgentId(item)))];
}

export function parseAppSettingsStatus(value: unknown): AppSettingsStatus | null {
  const record = asRecord(value);
  if (record === null) return null;
  const consoleShell = asConsoleShellId(record['consoleShell']);
  const consoleShells = asArrayFiltered(record['consoleShells'], parseConsoleShellOption);
  const rawShellName = record['shellName'];
  const shellName = rawShellName === null ? null : asNonEmptyString(rawShellName);
  const disabledAgents = asAgentIdList(record['disabledAgents']);
  const disabledAtStart = asAgentIdList(record['disabledAtStart']);
  if (consoleShell === null || consoleShells === null || disabledAgents === null || disabledAtStart === null) return null;
  if (rawShellName !== null && shellName === null) return null;
  // Ausente en un servidor anterior al hito 51: apagado, y no se ofrece nada.
  const scheduledMessages = record['scheduledMessages'] === true;
  // Ausente en un servidor anterior al hito 60: ninguna CLI tiene esfuerzo al abrir.
  const launchEffort = parseLaunchEffortSettings(record['launchEffort']) ?? {};
  // Ausente en un servidor anterior al hito 61: ninguna CLI tiene modelo al abrir.
  const launchModel = parseLaunchModelSettings(record['launchModel']) ?? {};
  // Ausente en un servidor anterior al hito 68: ninguna CLI tiene modo al abrir.
  const launchMode = parseLaunchModeSettings(record['launchMode']) ?? {};
  // Ausente en un servidor anterior al hito 66, que tampoco anuncia la ayuda.
  const helpOfferDismissed = record['helpOfferDismissed'] === true;
  // Ausente en un servidor anterior: automatica (null).
  const rawDefaultAgent = record['defaultAgent'];
  const defaultAgent = typeof rawDefaultAgent === 'string' && isAgentId(rawDefaultAgent) ? rawDefaultAgent : null;
  return {
    consoleShell,
    consoleShells,
    shellName,
    disabledAgents,
    disabledAtStart,
    scheduledMessages,
    launchEffort,
    launchModel,
    launchMode,
    helpOfferDismissed,
    defaultAgent,
  };
}

/**
 * Hito 60: el esfuerzo al abrir de una CLI. `effort` null vuelve a "el de su
 * configuracion": la app la lanza sin `--effort`.
 */
export interface LaunchEffortChange {
  agent: AgentId;
  effort: string | null;
}

function parseLaunchEffortChange(value: unknown): LaunchEffortChange | null {
  const record = asRecord(value);
  if (record === null) return null;
  const agent = record['agent'];
  const effort = record['effort'];
  if (typeof agent !== 'string' || !isAgentId(agent)) return null;
  if (effort !== null && !isEffortLevel(effort)) return null;
  return { agent, effort };
}

/**
 * Hito 61: el modelo al abrir de una CLI. `model` null vuelve a "el de su
 * configuracion": la app la lanza sin `--model`.
 */
export interface LaunchModelChange {
  agent: AgentId;
  model: string | null;
}

function parseLaunchModelChange(value: unknown): LaunchModelChange | null {
  const record = asRecord(value);
  if (record === null) return null;
  const agent = record['agent'];
  const model = record['model'];
  if (typeof agent !== 'string' || !isAgentId(agent)) return null;
  if (model !== null && !isModelAlias(model)) return null;
  return { agent, model };
}

/**
 * Hito 68: el modo de permiso al abrir de una CLI. `mode` null vuelve al modo
 * por defecto del adaptador.
 */
export interface LaunchModeChange {
  agent: AgentId;
  mode: PermissionMode | null;
}

function parseLaunchModeChange(value: unknown): LaunchModeChange | null {
  const record = asRecord(value);
  if (record === null) return null;
  const agent = record['agent'];
  const mode = record['mode'];
  if (typeof agent !== 'string' || !isAgentId(agent)) return null;
  if (mode !== null && !isPermissionMode(mode)) return null;
  return { agent, mode };
}

/** El cambio que pide Ajustes: al menos uno. */
export interface AppSettingsChange {
  consoleShell?: ConsoleShellId;
  disabledAgents?: AgentId[];
  /** Hito 51: encender o apagar "Mensajes programados". */
  scheduledMessages?: boolean;
  /** Hito 60: el esfuerzo al abrir de una CLI. */
  launchEffort?: LaunchEffortChange;
  /** Hito 61: el modelo al abrir de una CLI. */
  launchModel?: LaunchModelChange;
  /** Hito 68: el modo de permiso al abrir de una CLI. */
  launchMode?: LaunchModeChange;
  /** CLI por defecto elegida; null vuelve a la automatica. */
  defaultAgent?: AgentId | null;
}

export function parseAppSettingsChange(record: Record<string, unknown>): AppSettingsChange | null {
  const rawShell = record['consoleShell'];
  const rawAgents = record['disabledAgents'];
  const rawScheduled = record['scheduledMessages'];
  const rawEffort = record['launchEffort'];
  const rawModel = record['launchModel'];
  const rawMode = record['launchMode'];
  const rawDefault = record['defaultAgent'];
  const consoleShell = rawShell === undefined ? undefined : asConsoleShellId(rawShell);
  const disabledAgents = rawAgents === undefined ? undefined : asAgentIdList(rawAgents);
  const scheduledMessages = rawScheduled === undefined ? undefined : typeof rawScheduled === 'boolean' ? rawScheduled : null;
  const launchEffort = rawEffort === undefined ? undefined : parseLaunchEffortChange(rawEffort);
  const launchModel = rawModel === undefined ? undefined : parseLaunchModelChange(rawModel);
  const launchMode = rawMode === undefined ? undefined : parseLaunchModeChange(rawMode);
  const defaultAgentInvalid =
    rawDefault !== undefined && rawDefault !== null && (typeof rawDefault !== 'string' || !isAgentId(rawDefault));
  const defaultAgent: AgentId | null | undefined =
    rawDefault === undefined || defaultAgentInvalid ? undefined : rawDefault === null ? null : (rawDefault as AgentId);
  if (
    consoleShell === null ||
    disabledAgents === null ||
    scheduledMessages === null ||
    launchEffort === null ||
    launchModel === null ||
    launchMode === null ||
    defaultAgentInvalid
  ) {
    return null;
  }
  if (
    consoleShell === undefined &&
    disabledAgents === undefined &&
    scheduledMessages === undefined &&
    launchEffort === undefined &&
    launchModel === undefined &&
    launchMode === undefined &&
    defaultAgent === undefined
  ) {
    return null;
  }
  return {
    ...(consoleShell !== undefined ? { consoleShell } : {}),
    ...(disabledAgents !== undefined ? { disabledAgents } : {}),
    ...(scheduledMessages !== undefined ? { scheduledMessages } : {}),
    ...(launchEffort !== undefined ? { launchEffort } : {}),
    ...(launchModel !== undefined ? { launchModel } : {}),
    ...(launchMode !== undefined ? { launchMode } : {}),
    ...(defaultAgent !== undefined ? { defaultAgent } : {}),
  };
}
