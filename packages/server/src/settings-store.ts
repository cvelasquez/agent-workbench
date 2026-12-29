/**
 * Ajustes de la app, en `<carpeta de configuracion>/settings.json`.
 *
 * Los de la copia propia (hito 28), los del acceso remoto (hito 37), desde el
 * Hito 41 la consola que abre una nueva y las CLIs apagadas (§6.32), desde el
 * 51 si se programan mensajes (§6.39), desde el 60 con que esfuerzo se abre
 * cada CLI (§4.8.2) y desde el 61 con que modelo (§4.8.3). Archivo aparte de
 * `workspace.json` por lo de siempre: ese se reescribe entero en cada cambio de
 * pestanas y dos instancias se lo pisan (CLAUDE.md 6.5).
 *
 * Tres reglas:
 *
 *  - **Leer nunca escribe.** Sin archivo, ilegible o de otra version, la app
 *    arranca con los valores por defecto y el archivo queda como estaba hasta
 *    el primer cambio del usuario. Una build anterior que comparte la carpeta no
 *    tiene por que borrarle los ajustes a una mas nueva por el solo hecho de
 *    arrancar.
 *  - **Un valor que no sirve cae a su defecto, campo por campo.** Una carpeta
 *    que no es absoluta no se resuelve contra el directorio desde el que se
 *    lanzo el servidor: vale null (la de por defecto) y se avisa por consola.
 *  - **Cambiar escribe enseguida y de forma atomica.** Encender la copia es algo
 *    que el usuario espera encontrar igual si el servidor se cae un segundo
 *    despues. Los cambios van en fila: dos seguidos no se pisan.
 *
 * No hay `everEnabled` (C18): si la copia ya estuvo encendida lo dice el disco
 * (`vault.json` en su carpeta), y un ajuste que repite el disco es uno mas que
 * se desincroniza.
 */

import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  CONSOLE_SHELL_IDS,
  REMOTE_DEFAULT_PORT,
  asAgentIdList,
  asBoolean,
  asLiteral,
  asRecord,
  isAgentId,
  isEffortLevel,
  isModelAlias,
  isPermissionMode,
  isRemotePort,
  parseLaunchEffortSettings,
  parseLaunchModeSettings,
  parseLaunchModelSettings,
  type AgentId,
  type ConsoleShellId,
  type LaunchEffortSettings,
  type LaunchModeSettings,
  type LaunchModelSettings,
  type PermissionMode,
} from '@agent-workbench/shared';
import { appSettingsPath } from './paths.js';
import { writeFileAtomic } from './vault/write.js';

export const SETTINGS_VERSION = 1;

/** Tope por defecto de un resultado de herramienta en la copia (D4). */
export const VAULT_TOOL_RESULT_DEFAULT_CHARS = 64_000;
export const VAULT_TOOL_RESULT_MIN_CHARS = 4_000;
export const VAULT_TOOL_RESULT_MAX_CHARS = 1_000_000;

export interface VaultSettings {
  /** false por defecto: la copia arranca apagada (D6). */
  enabled: boolean;
  /** Absoluta, o null = `defaultVaultDir()`. */
  dir: string | null;
  /** Se acota a `VAULT_TOOL_RESULT_MIN_CHARS..VAULT_TOOL_RESULT_MAX_CHARS` al leer y al cambiar. Sin interfaz. */
  toolResultMaxChars: number;
  /**
   * Hito 59: el respaldo copia tambien las notas sueltas de esta PC. true si
   * falta: quien enciende el respaldo no quiere perderlas (§13.16).
   */
  notes: boolean;
}

/**
 * El acceso remoto (hito 37, CLAUDE.md 14). Los equipos emparejados no van aca:
 * van en su archivo (`remote-devices-store.ts`), porque una build anterior que
 * comparta la carpeta reescribe este sin lo que no conoce.
 */
export interface RemoteSettings {
  /** false por defecto. Apagado, ningun equipo emparejado entra. */
  enabled: boolean;
  /** El puerto fijo, entre `REMOTE_MIN_PORT` y `REMOTE_MAX_PORT`. Se usa al arrancar. */
  port: number;
}

/**
 * La consola del pie (Hito 41). Una que despues no esta instalada no se borra:
 * la consola nueva cae a la automatica, y si vuelve a estar, se usa otra vez.
 */
export interface ConsoleSettings {
  shell: ConsoleShellId;
}

/**
 * Las CLIs que el usuario apago (Hito 41). Valen al arrancar: una apagada no se
 * busca, no se lanza y su historial no se lee (`agents/registry.ts`).
 */
export interface AgentsSettings {
  disabled: AgentId[];
  /**
   * CLI por defecto elegida por el usuario, o null = automatica (la primera
   * disponible en orden de registro). Vale enseguida en las pestanas nuevas.
   */
  default: AgentId | null;
  /**
   * Hito 60 (§4.8.2): con que esfuerzo abre la app cada CLI, por ejemplo
   * `{ "claude-code": "max" }`. Sin entrada, la CLI arranca con el de su
   * configuracion. Vale en las pestanas que se abran o despierten desde ahora, y
   * el registro lo vuelve a validar contra la CLI al lanzar.
   */
  launchEffort: LaunchEffortSettings;
  /**
   * Hito 61 (§4.8.3): con que modelo empieza la app las conversaciones nuevas
   * de cada CLI, por su alias, por ejemplo `{ "claude-code": "opus[1m]" }`. Sin
   * entrada, la CLI arranca con el de su configuracion. Una conversacion que se
   * reanuda sigue con el suyo, y el registro lo vuelve a validar contra la CLI
   * al lanzar.
   */
  launchModel: LaunchModelSettings;
  /** Hito 68: modo de permiso al abrir cada CLI que lo soporta. */
  launchMode: LaunchModeSettings;
}

/** Hito 60: el esfuerzo al abrir de una CLI; `effort` null lo quita. */
export interface LaunchEffortPatch {
  agent: AgentId;
  effort: string | null;
}

/** Hito 61: el modelo al abrir de una CLI; `model` null lo quita. */
export interface LaunchModelPatch {
  agent: AgentId;
  model: string | null;
}

/** Hito 68: el modo de permiso al abrir de una CLI; `mode` null lo quita. */
export interface LaunchModePatch {
  agent: AgentId;
  mode: PermissionMode | null;
}

/**
 * Los mensajes programados (hito 51, §6.39). Apagado por defecto: no es un uso
 * comun, y apagado no se ve nada nuevo. Lo programado no se borra al apagarlo:
 * queda en pausa.
 */
export interface ScheduledMessagesSettings {
  enabled: boolean;
}

/**
 * El proyecto de ayuda (hito 66, §6.41). `offerDismissed`: la oferta de la barra
 * no se muestra mas, en ninguna ventana (E10); false por defecto.
 */
export interface HelpSettings {
  offerDismissed: boolean;
}

export interface AppSettings {
  version: typeof SETTINGS_VERSION;
  vault: VaultSettings;
  remote: RemoteSettings;
  console: ConsoleSettings;
  agents: AgentsSettings;
  scheduledMessages: ScheduledMessagesSettings;
  help: HelpSettings;
}

export interface SettingsPatch {
  vault?: Partial<VaultSettings>;
  remote?: Partial<RemoteSettings>;
  console?: Partial<ConsoleSettings>;
  agents?: Partial<Omit<AgentsSettings, 'launchEffort' | 'launchModel' | 'launchMode'>> & {
    launchEffort?: LaunchEffortPatch;
    launchModel?: LaunchModelPatch;
    launchMode?: LaunchModePatch;
  };
  scheduledMessages?: Partial<ScheduledMessagesSettings>;
  help?: Partial<HelpSettings>;
}

export function defaultAppSettings(): AppSettings {
  return {
    version: SETTINGS_VERSION,
    vault: { enabled: false, dir: null, toolResultMaxChars: VAULT_TOOL_RESULT_DEFAULT_CHARS, notes: true },
    remote: { enabled: false, port: REMOTE_DEFAULT_PORT },
    console: { shell: 'auto' },
    agents: { disabled: [], default: null, launchEffort: {}, launchModel: {}, launchMode: {} },
    scheduledMessages: { enabled: false },
    help: { offerDismissed: false },
  };
}

/**
 * true si `dir` es una ruta absoluta de verdad en `platform`.
 *
 * En Windows `path.isAbsolute('\\carpeta')` dice true, y esa ruta depende de la
 * unidad actual del proceso: se exige unidad y separador, o una ruta UNC.
 */
export function isAbsoluteDir(dir: string, platform: string): boolean {
  if (dir.length === 0 || dir.includes('\0')) return false;
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(dir) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(dir);
  return path.posix.isAbsolute(dir);
}

/** El tope acotado, o el de por defecto si no es un numero. */
export function clampToolResultMaxChars(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return VAULT_TOOL_RESULT_DEFAULT_CHARS;
  return Math.min(VAULT_TOOL_RESULT_MAX_CHARS, Math.max(VAULT_TOOL_RESULT_MIN_CHARS, Math.floor(value)));
}

/**
 * Los ajustes leidos de disco. Pura: la prueba el chequeo.
 *
 * null si no es un objeto o si la version no es la 1: una version que no se
 * conoce se ignora entera antes que leerla mal. Dentro de la 1, cada campo que
 * no sirve cae a su defecto; `warn` recibe lo que merece un aviso.
 */
export function parseAppSettings(
  value: unknown,
  platform: string,
  warn: (message: string) => void = () => undefined,
): AppSettings | null {
  const record = asRecord(value);
  if (record === null || record['version'] !== SETTINGS_VERSION) return null;

  const settings = defaultAppSettings();
  // Los del Hito 41, antes de la copia: el `return` temprano de abajo los saltaria.
  const consoleRecord = asRecord(record['console']);
  const shell = consoleRecord === null ? null : asLiteral(consoleRecord['shell'], CONSOLE_SHELL_IDS);
  if (shell !== null) settings.console.shell = shell;
  const agentsRecord = asRecord(record['agents']);
  const disabled = agentsRecord === null ? null : asAgentIdList(agentsRecord['disabled']);
  if (disabled !== null) settings.agents.disabled = disabled;
  const rawDefault = agentsRecord === null ? undefined : agentsRecord['default'];
  if (typeof rawDefault === 'string' && isAgentId(rawDefault)) {
    settings.agents.default = rawDefault;
  } else if (rawDefault !== undefined && rawDefault !== null) {
    warn(`[settings] ignoring the default CLI ${JSON.stringify(String(rawDefault).slice(0, 40))}: unknown CLI`);
  }
  // Hito 60. Un nivel sin forma de nivel se descarta y se avisa: nunca llega a la linea de comandos.
  const rawEfforts = agentsRecord === null ? undefined : agentsRecord['launchEffort'];
  const launchEffort = parseLaunchEffortSettings(rawEfforts);
  if (launchEffort !== null) {
    settings.agents.launchEffort = launchEffort;
    const dropped = Object.keys(asRecord(rawEfforts) ?? {}).filter((agent) => !(agent in launchEffort));
    if (dropped.length > 0) {
      const named = dropped.map((agent) => JSON.stringify(agent.slice(0, 40))).join(', ');
      warn(`[settings] ignoring the launch effort of ${named}: unknown CLI or level`);
    }
  }
  // Hito 61. Lo mismo con el modelo: un alias sin forma de alias se descarta y se avisa.
  const rawModels = agentsRecord === null ? undefined : agentsRecord['launchModel'];
  const launchModel = parseLaunchModelSettings(rawModels);
  if (launchModel !== null) {
    settings.agents.launchModel = launchModel;
    const dropped = Object.keys(asRecord(rawModels) ?? {}).filter((agent) => !(agent in launchModel));
    if (dropped.length > 0) {
      const named = dropped.map((agent) => JSON.stringify(agent.slice(0, 40))).join(', ');
      warn(`[settings] ignoring the launch model of ${named}: unknown CLI or model`);
    }
  }
  // Hito 68. Lo mismo con el modo al abrir.
  const rawModes = agentsRecord === null ? undefined : agentsRecord['launchMode'];
  const launchMode = parseLaunchModeSettings(rawModes);
  if (launchMode !== null) {
    settings.agents.launchMode = launchMode;
    const dropped = Object.keys(asRecord(rawModes) ?? {}).filter((agent) => !(agent in launchMode));
    if (dropped.length > 0) {
      const named = dropped.map((agent) => JSON.stringify(agent.slice(0, 40))).join(', ');
      warn(`[settings] ignoring the launch mode of ${named}: unknown CLI or mode`);
    }
  }
  // Hito 51, tambien antes de la copia.
  const scheduledRecord = asRecord(record['scheduledMessages']);
  settings.scheduledMessages.enabled = (scheduledRecord === null ? null : asBoolean(scheduledRecord['enabled'])) ?? false;
  // Hito 66, tambien antes de la copia.
  const helpRecord = asRecord(record['help']);
  settings.help.offerDismissed = (helpRecord === null ? null : asBoolean(helpRecord['offerDismissed'])) ?? false;

  const remote = asRecord(record['remote']);
  if (remote !== null) {
    settings.remote.enabled = asBoolean(remote['enabled']) ?? false;
    if (isRemotePort(remote['port'])) settings.remote.port = remote['port'];
  }

  const vault = asRecord(record['vault']);
  if (vault === null) return settings;

  settings.vault.enabled = asBoolean(vault['enabled']) ?? false;
  const dir = vault['dir'];
  if (typeof dir === 'string' && isAbsoluteDir(dir, platform)) {
    settings.vault.dir = dir;
  } else if (dir !== null && dir !== undefined) {
    warn(`[settings] the backup folder ${JSON.stringify(dir)} isn't an absolute path: using the default one`);
  }
  settings.vault.toolResultMaxChars = clampToolResultMaxChars(vault['toolResultMaxChars']);
  settings.vault.notes = asBoolean(vault['notes']) ?? true;
  return settings;
}

/** Congelados: lo que devuelve `get()` no se puede cambiar sin pasar por `update`. */
function frozen(settings: AppSettings): AppSettings {
  return Object.freeze({
    ...settings,
    vault: Object.freeze({ ...settings.vault }),
    remote: Object.freeze({ ...settings.remote }),
    console: Object.freeze({ ...settings.console }),
    agents: Object.freeze({
      disabled: Object.freeze([...settings.agents.disabled]) as AgentId[],
      default: settings.agents.default,
      launchEffort: Object.freeze({ ...settings.agents.launchEffort }),
      launchModel: Object.freeze({ ...settings.agents.launchModel }),
      launchMode: Object.freeze({ ...settings.agents.launchMode }),
    }),
    scheduledMessages: Object.freeze({ ...settings.scheduledMessages }),
    help: Object.freeze({ ...settings.help }),
  });
}

export interface SettingsStoreOptions {
  platform?: string;
  log?: Pick<Console, 'warn'>;
}

export class SettingsStore {
  private current: AppSettings = frozen(defaultAppSettings());
  /** Los cambios, en fila: cada uno parte de lo que dejo escrito el anterior. */
  private queue: Promise<void> = Promise.resolve();
  private readonly platform: string;
  private readonly log: Pick<Console, 'warn'>;

  /** La ruta es inyectable para las pruebas; por defecto, la de la carpeta de configuracion. */
  constructor(
    private readonly filePath: string = appSettingsPath(),
    options: SettingsStoreOptions = {},
  ) {
    this.platform = options.platform ?? process.platform;
    this.log = options.log ?? console;
  }

  /** Sin archivo, ilegible o de otra version: los valores por defecto. No escribe. */
  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch {
      this.current = frozen(defaultAppSettings());
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.log.warn("[settings] settings.json isn't valid JSON: using the defaults");
      this.current = frozen(defaultAppSettings());
      return;
    }
    const settings = parseAppSettings(parsed, this.platform, (message) => this.log.warn(message));
    if (settings === null) {
      this.log.warn('[settings] settings.json is from another version: using the defaults');
    }
    this.current = frozen(settings ?? defaultAppSettings());
  }

  /**
   * Relee **solo** lo del acceso remoto (hito 37). Otra instancia de la app
   * comparte este archivo, y "apagar" desde una tiene que valer en la que tiene
   * el puerto; lo de la copia propia no se toca, que cada instancia lo lleva en
   * memoria como siempre. Sin archivo o ilegible, queda lo que habia.
   */
  async reloadRemote(): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.filePath, 'utf8'));
    } catch {
      return;
    }
    const settings = parseAppSettings(parsed, this.platform);
    if (settings === null) return;
    this.current = frozen({ ...this.current, remote: settings.remote });
  }

  /**
   * Relee **solo** "Mensajes programados" (hito 51), por lo mismo que el acceso
   * remoto: apagarlo desde la otra instancia tiene que valer en esta, que es la
   * que podria estar por mandar algo. true si cambio.
   */
  async reloadScheduledMessages(): Promise<boolean> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.filePath, 'utf8'));
    } catch {
      return false;
    }
    const settings = parseAppSettings(parsed, this.platform);
    if (settings === null || settings.scheduledMessages.enabled === this.current.scheduledMessages.enabled) return false;
    this.current = frozen({ ...this.current, scheduledMessages: settings.scheduledMessages });
    return true;
  }

  /** Una marca que cambia cuando el archivo cambia (fecha y tamano), o '' si no esta. */
  async stamp(): Promise<string> {
    try {
      const info = await stat(this.filePath);
      return `${info.mtimeMs}:${info.size}`;
    } catch {
      return '';
    }
  }

  /** Lo ultimo que quedo escrito. Congelado: nadie de afuera lo cambia sin pasar por `update`. */
  get(): Readonly<AppSettings> {
    return this.current;
  }

  /**
   * Aplica un cambio y lo escribe. Lanza si la carpeta no es absoluta, si el
   * puerto no sirve o si no se pudo escribir; en todos los casos `get()` sigue
   * dando lo anterior.
   */
  update(patch: SettingsPatch): Promise<void> {
    const run = async (): Promise<void> => {
      // Un cambio que no es del acceso remoto no puede reescribirlo con lo que
      // esta instancia recordaba: otra pudo apagarlo, y volveria encendido.
      if (patch.remote === undefined) await this.reloadRemote();
      // Lo mismo con los mensajes programados (hito 51).
      if (patch.scheduledMessages === undefined) await this.reloadScheduledMessages();
      const next: AppSettings = {
        version: SETTINGS_VERSION,
        vault: { ...this.current.vault },
        remote: { ...this.current.remote },
        console: { ...this.current.console },
        agents: {
          disabled: [...this.current.agents.disabled],
          default: this.current.agents.default,
          launchEffort: { ...this.current.agents.launchEffort },
          launchModel: { ...this.current.agents.launchModel },
          launchMode: { ...this.current.agents.launchMode },
        },
        scheduledMessages: { ...this.current.scheduledMessages },
        help: { ...this.current.help },
      };
      const vault = patch.vault ?? {};
      if (vault.enabled !== undefined) next.vault.enabled = vault.enabled;
      if (vault.dir !== undefined) {
        if (vault.dir !== null && !isAbsoluteDir(vault.dir, this.platform)) {
          throw new Error(`The backup folder has to be an absolute path: ${JSON.stringify(vault.dir)}`);
        }
        next.vault.dir = vault.dir;
      }
      if (vault.toolResultMaxChars !== undefined) {
        next.vault.toolResultMaxChars = clampToolResultMaxChars(vault.toolResultMaxChars);
      }
      if (vault.notes !== undefined) next.vault.notes = vault.notes;
      if (patch.console?.shell !== undefined) next.console.shell = patch.console.shell;
      if (patch.agents?.disabled !== undefined) next.agents.disabled = [...new Set(patch.agents.disabled)];
      if (patch.agents?.default !== undefined) {
        if (patch.agents.default !== null && !isAgentId(patch.agents.default)) {
          throw new Error(`The default CLI isn't valid: ${JSON.stringify(patch.agents.default)}`);
        }
        next.agents.default = patch.agents.default;
      }
      const effort = patch.agents?.launchEffort;
      if (effort !== undefined) {
        if (!isAgentId(effort.agent) || (effort.effort !== null && !isEffortLevel(effort.effort))) {
          throw new Error(`The launch effort isn't valid: ${JSON.stringify(effort)}`);
        }
        if (effort.effort === null) delete next.agents.launchEffort[effort.agent];
        else next.agents.launchEffort[effort.agent] = effort.effort;
      }
      const model = patch.agents?.launchModel;
      if (model !== undefined) {
        if (!isAgentId(model.agent) || (model.model !== null && !isModelAlias(model.model))) {
          throw new Error(`The launch model isn't valid: ${JSON.stringify(model)}`);
        }
        if (model.model === null) delete next.agents.launchModel[model.agent];
        else next.agents.launchModel[model.agent] = model.model;
      }
      const mode = patch.agents?.launchMode;
      if (mode !== undefined) {
        if (!isAgentId(mode.agent) || (mode.mode !== null && !isPermissionMode(mode.mode))) {
          throw new Error(`The launch mode isn't valid: ${JSON.stringify(mode)}`);
        }
        if (mode.mode === null) delete next.agents.launchMode[mode.agent];
        else next.agents.launchMode[mode.agent] = mode.mode;
      }
      if (patch.scheduledMessages?.enabled !== undefined) next.scheduledMessages.enabled = patch.scheduledMessages.enabled;
      if (patch.help?.offerDismissed !== undefined) next.help.offerDismissed = patch.help.offerDismissed;
      const remote = patch.remote ?? {};
      if (remote.enabled !== undefined) next.remote.enabled = remote.enabled;
      if (remote.port !== undefined) {
        if (!isRemotePort(remote.port)) throw new Error(`The remote access port isn't valid: ${JSON.stringify(remote.port)}`);
        next.remote.port = remote.port;
      }

      await mkdir(path.dirname(this.filePath), { recursive: true });
      await writeFileAtomic(this.filePath, `${JSON.stringify(next, null, 2)}\n`);
      this.current = frozen(next);
    };
    const result = this.queue.then(run);
    // Un cambio que fallo no frena a los que vienen detras.
    this.queue = result.catch(() => undefined);
    return result;
  }
}
