/**
 * El adaptador de Antigravity CLI (`agy`).
 *
 * Todo lo que el servidor sabe de esta CLI en un solo objeto, como los de
 * Claude Code, Codex y OpenCode. Cuatro diferencias que ordenan el resto:
 *
 *  - **El id de la conversacion lo pone la CLI, y nace con el primer mensaje.**
 *    Una pestana nueva queda "descubriendo" hasta entonces, y el id sale del
 *    log de la CLI de ESE lanzamiento (`discovery.ts`), que se sigue toda la
 *    vida de la pestana: `/clear` y `/resume` cambian de conversacion ahi mismo.
 *  - **El estado, el modo observado y el medidor dependen de que el usuario
 *    configure la status line** (`status.ts`). Sin ella la pestana dice que no
 *    se sabe. Por eso las capacidades cambian con la configuracion: son un
 *    getter, no una constante.
 *  - **El historial se lee por su transcript y un indice SQLite por copia**
 *    (`history.ts`, `catalog.ts`). Nada se escribe en las carpetas de la CLI.
 *  - **La app escribe dos cosas suyas**: el script de la status line en su
 *    carpeta de configuracion, y el log de cada pestana en la temporal. Las dos
 *    solo si la CLI esta instalada (`prepare`, que corre despues de la
 *    migracion de la carpeta de configuracion).
 *
 * Se lanza con `--mode accept-edits`, por lo mismo que Claude Code arranca en
 * `auto` (CLAUDE.md 4.8.1): que las pestanas no se frenen a preguntar por cada
 * edicion. Los comandos siguen pidiendo permiso.
 */

import { mkdirSync } from 'node:fs';
import { readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import {
  isEffortLevel,
  isModelAlias,
  launchEffortFor,
  launchModelFor,
  preferredLaunchModeFor,
  modelValueFor,
  type AgentCapabilities,
  type NativeVoiceCapability,
  type StatusLineSetupInfo,
  type StatusLineState,
} from '@agent-workbench/shared';
import { agentStatusDir, cliLogsTempDir, integrationsDir } from '../../paths.js';
import type {
  AgentAdapter,
  AgentInput,
  CliLocation,
  LaunchHook,
  LaunchInput,
  LaunchPlan,
  NativeVoiceCall,
  NativeVoiceDictation,
  SpawnedContext,
} from '../adapter.js';
import { commandNotFoundMessage, locateCommand } from '../locate.js';
import { PlanLimitsRecordDir } from '../plan-limits.js';
import { removeStaleCatalogCopies } from './catalog.js';
import { FileStampSignal } from './catalog-signal.js';
import {
  ANTIGRAVITY_AUTO_MODE_CYCLE,
  ANTIGRAVITY_COMMAND,
  ANTIGRAVITY_INSTALL_URL,
  ANTIGRAVITY_LABEL,
  ANTIGRAVITY_LAUNCH_MODE,
  ANTIGRAVITY_MODE_CYCLE,
  ANTIGRAVITY_TRUST_DIALOG,
  CONVERSATION_ID_PATTERN,
} from './constants.js';
import { LogWatcher } from './discovery.js';
import { createAntigravityHistory } from './history.js';
import { toCliMode } from './mode-names.js';
import { readAntigravityMode } from './mode-screen.js';
import { splitModelLabel } from './model-label.js';
import { AntigravityModelList } from './model-list.js';
import { ANTIGRAVITY_EFFORT_OPTIONS, ANTIGRAVITY_MODEL_OPTIONS, quotaGroupOfWindow } from './models.js';
import { geminiHome, reachesCli, settingsPath } from './paths.js';
import { createAntigravityQuestionScreen } from './question-screen.js';
import { CLEAR_LINE, createAntigravityQueueEdit, readAntigravityQueueScreen } from './queue-edit.js';
import { antigravityReadyScreen } from './ready-screen.js';
import { createAntigravityRewind } from './rewind.js';
import { readAntigravitySettings } from './settings.js';
import { AntigravityStatusSource, AntigravityStatusStore, createFollowerStatusLine } from './status.js';
import { installStatusLineScript, statusLineFragment, statusLineScriptPath } from './statusline-script.js';
import { autoAnswerTrustDialog } from './trust-dialog.js';

/**
 * Si se pasa `--add-dir <cwd>` al lanzar. Medido: sin el, el indice de la CLI
 * ya guarda la carpeta de la pestana (`workspace_uris`), asi que no hace falta.
 */
export const ADD_DIR = false;

/**
 * Si "lista para recibir" se promete con la status line. No: una pestana nueva
 * no tiene conversacion hasta el primer mensaje, asi que no hay registro que
 * diga que esta libre, y "mandar una nota" esperaria a algo que no llega. Desde
 * el hito 63 la nota sale igual, por otro camino: mirando la pantalla
 * (`firstMessageSend`, §12.20). Lanzar con `-i <texto>` quedo descartado: el
 * texto quedaria a la vista en la lista de procesos.
 */
export const READY_SIGNAL_SAFE = false;

/** A las 24 h se borra el log de una pestana: trae los prompts y el email de la cuenta. */
export const CLI_LOG_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Cada cuanto se mira `settings.json` mientras alguien quiere enterarse de cambios. */
export const SETTINGS_POLL_INTERVAL_MS = 2_000;

/** El token que pone el registro: un uuid. Otro valor no nombra ningun archivo. */
const LAUNCH_TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Lo que la interfaz dibuja para esta CLI sin la status line. El chequeo lo
 * compara contra un literal: una capacidad que se prende sin medirla promete
 * algo que la CLI no hace.
 */
export const ANTIGRAVITY_BASE_CAPABILITIES: AgentCapabilities = {
  // No hay `--session-id`: el id sale del log.
  sessionIdAtLaunch: false,
  // `--conversation <id>`. Medido: sin carpeta nueva y sin dialogo.
  resume: true,
  // Solo con la status line.
  statusSource: false,
  readySignal: false,
  permissionCycle: {
    // Desde la 1.4.4 va tambien el automatico (`antigravityCapabilitiesForVersion`).
    modes: ANTIGRAVITY_MODE_CYCLE,
    launchMode: ANTIGRAVITY_LAUNCH_MODE,
    keyLabel: 'shift+tab',
    // Medido con la 1.6.1: con una edicion pendiente, "shift+tab to auto-approve file edits".
    approvesPendingOnCycle: true,
  },
  codexPermissions: false,
  // Hasta que la CLI diga los de la cuenta (`AntigravityModelList`).
  models: ANTIGRAVITY_MODEL_OPTIONS,
  efforts: ANTIGRAVITY_EFFORT_OPTIONS,
  questionCards: true,
  imagesByPath: 'quoted-path-line',
  // `@ruta` no esta medido (M10).
  fileMentions: null,
  // `/rewind` existe; `Esc Esc` no esta medido.
  rewind: false,
  // Solo con la status line: el transcript no trae tokens.
  contextWindowSource: null,
  plans: true,
  // Con la status line, su confirmacion abierta ya la frena `submitRefusal` (12.7).
  waitingBlocksSubmit: false,
  // Su tecla de "send immediately", Alt+M (hito 45, §12.13). Sin status line no hay cola que forzar.
  forceSend: true,
  // La flecha arriba saca la cola al editor, y Ctrl+U Ctrl+K lo vacian sin cortar el turno (1.4.4, §6.35.1).
  editQueue: true,
  // Hito 52: sin status line no se sabe si trabaja, y no se le programa nada.
  scheduledSend: false,
  /*
    Hito 63 (§12.20): la nota con ✈ a una conversacion nueva, con status line o
    sin ella: en una conversacion nueva el agente todavia no trabaja, la caja
    vacia se ve en la pantalla y lo que dice que llego es su log (§12.5).
  */
  firstMessageSend: true,
  codexNativeQueue: false,
  // Hito 54: retomar desde otra carpeta no esta medido (pide la confianza en cada carpeta nueva).
  moveToWorktree: false,
  /*
    Hito 49: `--mode plan`. Medido con la 1.4.0 al lanzar: arranca en "Plan
    mode: research & plan only" y el ciclo sigue desde ahi. Que hace con
    `git diff` no se midio: la cuenta no tenia creditos (§12.14).
  */
  readOnlyLaunch: { mode: 'plan', guard: 'cli' },
};

/** Las mismas con la status line configurada: estado, "esperando" y medidor. */
export const ANTIGRAVITY_STATUS_LINE_CAPABILITIES: AgentCapabilities = {
  ...ANTIGRAVITY_BASE_CAPABILITIES,
  statusSource: true,
  readySignal: READY_SIGNAL_SAFE,
  contextWindowSource: 'status-line',
  /*
    Hito 52 (§12.17): con la status line si. Al retomar una conversacion, el
    primer "libre" escrito despues de lanzarla llego cuando su pantalla ya
    aceptaba un pegado (3 de 3), y la caja vacia lo confirma.
  */
  scheduledSend: true,
};

export const ANTIGRAVITY_NATIVE_VOICE: NativeVoiceCapability = {
  defaultMode: 'dictation',
  modes: [
    { mode: 'dictation', control: 'antigravity-dictation' },
    { mode: 'live', control: 'antigravity-live' },
  ],
};

const withAutoMode = (capabilities: AgentCapabilities): AgentCapabilities => ({
  ...capabilities,
  permissionCycle:
    capabilities.permissionCycle === null
      ? null
      : { ...capabilities.permissionCycle, modes: ANTIGRAVITY_AUTO_MODE_CYCLE },
});
const withNativeVoice = (capabilities: AgentCapabilities): AgentCapabilities => ({
  ...capabilities,
  nativeVoice: ANTIGRAVITY_NATIVE_VOICE,
});

/** Lo que sumo cada version, sin y con la status line. Un objeto por caso, siempre el mismo. */
const BASE_WITH_AUTO = withAutoMode(ANTIGRAVITY_BASE_CAPABILITIES);
const STATUS_LINE_WITH_AUTO = withAutoMode(ANTIGRAVITY_STATUS_LINE_CAPABILITIES);
const BASE_WITH_AUTO_AND_VOICE = withNativeVoice(BASE_WITH_AUTO);
const STATUS_LINE_WITH_AUTO_AND_VOICE = withNativeVoice(STATUS_LINE_WITH_AUTO);

function withLaunchControls(capabilities: AgentCapabilities): AgentCapabilities {
  const launchModels = (capabilities.models ?? []).map((model) => model.value).filter((value) => isModelAlias(value));
  const launchEfforts = (capabilities.efforts ?? []).map((effort) => effort.value).filter((value) => isEffortLevel(value));
  const launchModes = ['acceptEdits', 'auto', 'default', 'plan', 'bypassPermissions'] as const;
  return {
    ...capabilities,
    ...(capabilities.permissionCycle !== null
      ? { permissionCycle: { ...capabilities.permissionCycle, bypassOption: true } }
      : {}),
    ...(launchModels.length > 0 ? { launchModels } : {}),
    ...(launchEfforts.length > 0 ? { launchEfforts } : {}),
    launchModes,
  };
}

const BASE_WITH_LAUNCH = withLaunchControls(BASE_WITH_AUTO_AND_VOICE);
/** Con status line activa desde 1.6.4: tambien volver atras (`rewind`, solo conversacion, §12.25). */
const STATUS_LINE_WITH_LAUNCH: AgentCapabilities = {
  ...withLaunchControls(STATUS_LINE_WITH_AUTO_AND_VOICE),
  rewind: true,
  rewindKeepsFiles: true,
};

/**
 * Como se recoge su dictado de la caja (§5.3.3). Medido con la 1.5.x:
 * `Connecting...`, `Recording 00:01` y `Finishing up...` debajo de la caja, y
 * despues el texto en la caja (sin voz, no dice nada). La ayuda de la caja vacia
 * de cada modo (`Plan mode: ... (shift+tab to cycle)`) va en un gris fijo y no
 * atenuado: se declara para no leerla como texto.
 */
export const ANTIGRAVITY_VOICE_DICTATION: NativeVoiceDictation = {
  readBox: (lines) => readAntigravityQueueScreen(lines)?.editor ?? null,
  busy: /Connecting\.\.\.|Recording \d+:\d+|Finishing up/i,
  // La que se ve cortada en una pantalla angosta la aparta `readAntigravityQueueScreen` (§12.21).
  hint: /\(shift\+tab to cycle\)\s*$/i,
  clearKeys: CLEAR_LINE,
  // F5: "enter or f5 to insert". Con un permiso encima la recibe la grabacion, y al permiso no lo contesta (1.6.3).
  insertKey: '\u001b[15~',
};

/**
 * Como se cuelga su charla en vivo (23-12-2026, medido con la 1.6.3, §5.3.3).
 * Debajo de la caja dice `● Live 00:01 · listening · f6 mute · f7 hang up`, igual
 * quieta, hablando, silenciada o con el agente trabajando. Con un permiso abierto
 * no la nombra en ningun lado, y sigue. `/voice stop` no se usa mas: su Enter
 * aprobaba ese permiso, y con algo escrito en la caja salia como un mensaje.
 */
export const ANTIGRAVITY_VOICE_CALL: NativeVoiceCall = {
  isLive: (lines) => readAntigravityQueueScreen(lines)?.below.some((line) => /^\s*●?\s*Live \d+:\d+/.test(line)) ?? null,
  hangUpKey: '\u001b[18~',
};

/** true si la version es esa o mas nueva. Una que no se entiende no llega a ninguna. */
function isAtLeast(version: string | null, wanted: readonly [number, number, number]): boolean {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version?.trim() ?? '');
  if (match === null) return false;
  const found = [Number(match[1]), Number(match[2]), Number(match[3])];
  for (const [index, part] of wanted.entries()) {
    const own = found[index] ?? 0;
    if (own !== part) return own > part;
  }
  return true;
}

export function supportsNativeVoiceVersion(version: string | null): boolean {
  return isAtLeast(version, [1, 5, 0]);
}

/** El modo automatico: la 1.4.4 lo trajo a Windows (§12.21). */
export function supportsAutoModeVersion(version: string | null): boolean {
  return isAtLeast(version, [1, 4, 4]);
}

/**
 * Su agente no puede leer ni escribir en `~/.gemini`: "Matches hardcoded system
 * protection boundary rule" (medido con la 1.6.1, §12.21). Segun su changelog,
 * hasta la 1.5.23 los modos que no son estrictos se saltaban esa proteccion.
 */
export function protectsOwnFolderVersion(version: string | null): boolean {
  return isAtLeast(version, [1, 5, 24]);
}

export function supportsAntigravityLaunchControlsVersion(version: string | null): boolean {
  return isAtLeast(version, [1, 6, 4]);
}

export function antigravityCapabilitiesForVersion(version: string | null, statusLineActive: boolean): AgentCapabilities {
  if (supportsAntigravityLaunchControlsVersion(version)) {
    return statusLineActive ? STATUS_LINE_WITH_LAUNCH : BASE_WITH_LAUNCH;
  }
  if (supportsNativeVoiceVersion(version)) {
    return statusLineActive ? STATUS_LINE_WITH_AUTO_AND_VOICE : BASE_WITH_AUTO_AND_VOICE;
  }
  if (supportsAutoModeVersion(version)) return statusLineActive ? STATUS_LINE_WITH_AUTO : BASE_WITH_AUTO;
  return statusLineActive ? ANTIGRAVITY_STATUS_LINE_CAPABILITIES : ANTIGRAVITY_BASE_CAPABILITIES;
}

/**
 * Como se le escribe un mensaje: el texto pegado con marcadores y el Enter
 * aparte, a 400 ms; un solo Esc interrumpe. Medido con la 1.2.2: un pegado de
 * dos lineas queda en el cuadro sin enviar, y el Enter en otro write manda un
 * solo mensaje con el salto adentro. Las imagenes por ruta no se ofrecen.
 */
export const ANTIGRAVITY_INPUT: AgentInput = {
  imageReference: 'quoted-path-line',
  pieceGapMs: 400,
  pasteMarkers: true,
  enterSeparately: true,
  interruptPresses: 1,
  // `@ruta` no esta medido (M10): el transcript va entre comillas.
  transcriptReference: 'quoted-path',
  // Sin esto pierde los simbolos y los emojis; los saltos de linea los recibe bien (§10.11).
  windowsKeys: { newlines: false },
  // La confianza de una carpeta nueva, medida con la 1.4.3 (§12.14): con ella abierta, lo pegado se pierde.
  startupDialog: ANTIGRAVITY_TRUST_DIALOG,
};

/** La ruta del log de un lanzamiento, o null si el token no es un uuid. */
export function cliLogPathFor(launchToken: string): string | null {
  if (!LAUNCH_TOKEN_PATTERN.test(launchToken)) return null;
  return path.join(cliLogsTempDir(), `${launchToken.toLowerCase()}.log`);
}

/** Borra los logs de pestanas de mas de `maxAgeMs`. Solo `<uuid>.log`. Nunca lanza. */
export async function removeStaleCliLogs(dir: string = cliLogsTempDir(), maxAgeMs = CLI_LOG_MAX_AGE_MS, now = Date.now()): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const match = /^(.+)\.log$/i.exec(name);
    if (match === null || !LAUNCH_TOKEN_PATTERN.test(match[1] ?? '')) continue;
    const file = path.join(dir, name);
    try {
      const info = await stat(file);
      if (info.isFile() && now - info.mtimeMs > maxAgeMs) await unlink(file);
    } catch {
      // Tomado por una CLI que sigue corriendo, o ya borrado.
    }
  }
}

export interface AntigravityAdapterOptions {
  /** Para el chequeo. Por defecto, la del proceso. */
  platform?: string;
  /** Sustituye la búsqueda del binario en el chequeo. */
  locate?: () => Promise<CliLocation | null>;
  store?: AntigravityStatusStore;
  statusIntervalMs?: number;
  /** El aviso de cambios de `settings.json`. Por defecto, un sondeo de `stat` cada 2 s. */
  settingsSignal?: { subscribe(listener: (file: string) => void): () => void; dispose(): void };
  /** Los modelos de la cuenta. Por defecto, los que diga la CLI. */
  modelList?: AntigravityModelList;
}

export function createAntigravityAdapter(options: AntigravityAdapterOptions = {}): AgentAdapter {
  const platform = options.platform ?? process.platform;
  const store = options.store ?? new AntigravityStatusStore();
  const modelList = options.modelList ?? new AntigravityModelList();
  let state: StatusLineState = 'missing';
  let located: CliLocation | null = null;
  /** true despues de `prepare`: recien ahi la app puede escribir en su carpeta por esta CLI. */
  let prepared = false;
  const isActive = (): boolean => state === 'active';
  const status = new AntigravityStatusSource(store, isActive, { intervalMs: options.statusIntervalMs });
  const watchers = new Set<LogWatcher>();
  const settingsSignal =
    options.settingsSignal ?? new FileStampSignal(() => [settingsPath()], { intervalMs: SETTINGS_POLL_INTERVAL_MS });
  /*
    Los limites del plan (hito 47, §6.37): desde la version 2 el script de la
    status line guarda la cuota en el mismo registro de cada conversacion. Sin
    la status line no hay registros, y no hay medidor del plan.
  */
  const planLimits = new PlanLimitsRecordDir(() => agentStatusDir('antigravity'), { groupOf: quotaGroupOfWindow });

  const scriptPath = (): string => statusLineScriptPath(integrationsDir());

  const refreshSetup = async (): Promise<boolean> => {
    const settings = await readAntigravitySettings();
    if (prepared) {
      // Si alguien edito o borro el script, se reescribe: el estado no cambia por eso.
      try {
        await installStatusLineScript(integrationsDir());
      } catch (error) {
        console.warn(`[antigravity] couldn't reinstall the status line script: ${String(error)}`);
      }
    }
    const changed = settings.statusLine.state !== state;
    state = settings.statusLine.state;
    return changed;
  };

  return {
    id: 'antigravity',
    label: ANTIGRAVITY_LABEL,
    command: ANTIGRAVITY_COMMAND,
    installUrl: ANTIGRAVITY_INSTALL_URL,
    get capabilities(): AgentCapabilities {
      const base = antigravityCapabilitiesForVersion(located?.version ?? null, isActive());
      const choices = modelList.current();
      if (choices.models === base.models) return base;
      const updated: AgentCapabilities = { ...base, ...choices };
      return supportsAntigravityLaunchControlsVersion(located?.version ?? null) ? withLaunchControls(updated) : updated;
    },
    input: ANTIGRAVITY_INPUT,
    nativeVoiceDictation: ANTIGRAVITY_VOICE_DICTATION,
    nativeVoiceCall: ANTIGRAVITY_VOICE_CALL,

    // `--version` no crea nada en el home (medido).
    locate: async () => {
      located = await (options.locate?.() ?? locateCommand(ANTIGRAVITY_COMMAND));
      return located;
    },

    missingMessage: () => commandNotFoundMessage(ANTIGRAVITY_COMMAND, ANTIGRAVITY_INSTALL_URL),

    /**
     * `--log-file` con el archivo de este lanzamiento, el modo, y
     * `--conversation <id>` para reanudar. `proposedSessionId` no se usa.
     *
     * El id se valida antes de tocar la linea de comando, y el log se omite si
     * no hay donde escribirlo o si la ruta no pasaria entera por un shim `.cmd`
     * (`cmd.exe /c` rompe un argumento con espacios). Sin log propio queda el
     * respaldo por pid, que **no** cubre el shim (R27-7): el pid de la pty es el
     * del `cmd`, y el log de la CLI trae el de `agy.exe`. Con shim y una
     * temporal con espacios la pestana no descubre su conversacion; se avisa en
     * la consola. Hoy `agy` es un `.exe` real (CLAUDE.md 3.1).
     */
    launch(input: LaunchInput): LaunchPlan {
      const { resumeSessionId } = input;
      if (resumeSessionId !== null && !CONVERSATION_ID_PATTERN.test(resumeSessionId)) {
        throw new Error('Invalid Antigravity CLI conversation id.');
      }
      let logPath = cliLogPathFor(input.launchToken);
      if (logPath !== null && !reachesCli(input.location, logPath)) {
        console.warn(
          "[antigravity] the CLI runs through a shim and the temp folder has characters that cmd /c cuts: without its own log, a new tab doesn't discover its conversation or see a /clear.",
        );
        logPath = null;
      }
      if (logPath !== null) {
        try {
          // Solo del usuario: el log trae los prompts (M8).
          mkdirSync(path.dirname(logPath), { recursive: true, mode: 0o700 });
        } catch {
          logPath = null;
        }
      }
      // Una pestana de revision o ayuda arranca en solo lectura y nunca usa launchMode ni bypass.
      const readOnlyMode = input.readOnly === true ? ANTIGRAVITY_BASE_CAPABILITIES.readOnlyLaunch?.mode : null;
      const base = antigravityCapabilitiesForVersion(located?.version ?? null, isActive());
      const choices = modelList.current();
      const caps =
        choices.models === base.models
          ? base
          : supportsAntigravityLaunchControlsVersion(located?.version ?? null)
            ? withLaunchControls({ ...base, ...choices })
            : { ...base, ...choices };
      const requestedMode = readOnlyMode ?? preferredLaunchModeFor(caps, input.mode) ?? ANTIGRAVITY_LAUNCH_MODE;
      const bypassPermissions = readOnlyMode === null && requestedMode === 'bypassPermissions';
      const mode = bypassPermissions ? null : toCliMode(requestedMode);
      /*
        Modelo y esfuerzo al abrir (medido con la 1.6.4):
        - `--model <slug-con-nivel>` y `--effort <nivel>` juntos hacen que `agy`
          caiga al modelo por defecto, igual que `--effort` con un Orchestrator.
        - Por eso, cuando viene `model`, el nivel se resuelve en el slug con
          `modelValueFor` (y un Orchestrator sale sin nivel) y solo se pasa
          `--model`; `--effort` solo va cuando no se paso `--model` (o al reanudar).
      */
      const launchModel = launchModelFor(caps, input.model);
      const launchEffort = launchEffortFor(caps, input.effort);
      const modelAndEffortArgs: string[] = [];
      if (launchModel !== null) {
        const option = caps.models?.find((each) => each.value === launchModel) ?? null;
        const resolved =
          launchEffort !== null && option !== null && option.valueByEffort !== undefined
            ? modelValueFor(option, launchEffort)
            : launchModel;
        modelAndEffortArgs.push('--model', resolved);
      } else if (launchEffort !== null) {
        modelAndEffortArgs.push('--effort', launchEffort);
      }
      return {
        file: input.location.file,
        args: [
          ...input.location.prefixArgs,
          ...(logPath !== null ? ['--log-file', logPath] : []),
          ...(bypassPermissions ? ['--dangerously-skip-permissions'] : []),
          ...(mode !== null ? ['--mode', mode] : []),
          ...modelAndEffortArgs,
          ...(ADD_DIR ? ['--add-dir', input.cwd] : []),
          ...(resumeSessionId !== null ? ['--conversation', resumeSessionId] : []),
        ],
        session: resumeSessionId !== null ? { kind: 'known', sessionId: resumeSessionId } : { kind: 'discover' },
      };
    },

    /**
     * Copia del entorno, sin quitar nada. La CLI pone `ANTIGRAVITY_AGENT` y
     * `ANTIGRAVITY_CONVERSATION_ID` en sus procesos hijos (segun el binario):
     * no se filtran hasta medir que cambien algo (R11).
     */
    environment(base) {
      const env: Record<string, string> = {};
      for (const [key, value] of Object.entries(base)) {
        if (value !== undefined) env[key] = value;
      }
      return { env, notice: null };
    },

    /*
      El gancho sigue el log toda la vida de la pestana, asi que no puede
      soltarse con la primera tecla (declara `onInput`, y de paso mira antes: el
      id sale a los 60 ms del Enter). Al cambiar de conversacion en la misma pty
      (`/clear`, `/resume`) el registro de la que se deja se borra: si se vuelve
      a ella ahi mismo, su registro viejo pasaria por uno de este proceso.

      Al salir la CLI, al cerrar la pestana o al apagar el servidor solo se
      suelta de la pty, y el registro queda (R27-4): el gancho no distingue un
      cierre de un apagado, y en el apagado la pestana vuelve dormida con el
      medidor en "sin medir" si el archivo ya no esta. Sin pty su estado no
      cuenta (`store.current`), los tokens si; lo borra el proximo reanudar
      (R9) o la limpieza de 7 dias.
    */
    onSpawned(context: SpawnedContext): LaunchHook {
      // Los modelos de la cuenta (§12.23). Al abrir una pestana, y otra vez con su conversacion por si no salio.
      const askForModels = (): void => {
        if (located !== null) modelList.request(located);
      };
      askForModels();
      let current: string | null = null;
      const bind = (conversationId: string): void => {
        if (current !== null && current !== conversationId) {
          store.detach(current, context.launchedAt);
          store.forget(current);
        }
        current = conversationId;
        store.attach(conversationId, context.launchedAt);
      };
      if (context.resumed && CONVERSATION_ID_PATTERN.test(context.sessionId)) {
        // Lo que dijo la corrida anterior ya no es de este proceso (R9).
        store.forget(context.sessionId);
        bind(context.sessionId.toLowerCase());
      }

      const watcher = new LogWatcher({
        logPath: cliLogPathFor(context.launchToken),
        pid: context.pid,
        launchedAt: context.launchedAt,
        initialId: current,
        label: context.terminalId.slice(0, 8),
        onConversation: (conversationId) => {
          askForModels();
          bind(conversationId);
          context.reportSessionId(conversationId);
        },
        // Abierta sin red no contesta mas: la vista ofrece relanzarla (§12.21).
        onAccountCheckFailed: () => context.reportOffline?.('account-check-failed'),
      });
      watchers.add(watcher);
      watcher.start();

      const trust =
        context.autoTrust === true && context.watchScreen !== undefined
          ? autoAnswerTrustDialog({
              watchScreen: context.watchScreen,
              write: context.write,
            })
          : null;

      let closed = false;
      const close = (): void => {
        if (closed) return;
        closed = true;
        trust?.cancel();
        watcher.dispose();
        watchers.delete(watcher);
        // Solo si sigue siendo de este lanzamiento: al relanzar, la nueva ya la tomo (§12.21).
        if (current !== null) store.detach(current, context.launchedAt);
      };
      return {
        cancel: close,
        // Una ultima mirada: un mensaje mandado justo antes de salir ya creo su conversacion.
        onExit: () => {
          trust?.cancel();
          void watcher.finalPass().finally(close);
        },
        onInput: () => {
          trust?.cancel();
          watcher.nudge();
        },
        onSubmitted: () => watcher.nudge(),
      };
    },

    history: createAntigravityHistory({ statusLine: createFollowerStatusLine(store, isActive) }),
    status,
    screenQuestions: createAntigravityQuestionScreen(),
    // Sus pulsaciones no se cuentan: un modo entra al ciclo despues de abrirla (§12.21).
    readMode: readAntigravityMode,
    planLimits,

    /*
      La cola no queda escrita en ningun lado que la app lea (hito 45, §12.13):
      es lo que la app le mando con el agente trabajando. "Enviar ya" es Alt+M.
    */
    promptQueue: { source: 'app', forceSend: 'alt-m' },
    // Hito 52 (§12.17): con la status line, que dice si trabaja; lo escrito se confirma cuando pasa a trabajando.
    scheduled: { kind: 'screen', readyScreen: antigravityReadyScreen, confirmTimeoutMs: 60_000 },

    // Sacar la cola para editarla en el cuadro (§6.35.1): vuelve lo que la app le mando.
    queueEdit: createAntigravityQueueEdit(),

    // Volver atras antes de un mensaje (§12.25): solo conversacion, los archivos quedan intactos.
    rewind: createAntigravityRewind(),

    /**
     * El modelo de `settings.json`, provisional hasta la primera respuesta. La
     * etiqueta va entera (`Gemini 3.7 Flash (Low)`): es la familia con la que
     * casa el combo. La ventana la da la status line, no el nombre.
     */
    async defaults(_cwd, _sessionModel, launchModel) {
      if (launchModel !== undefined && launchModel !== null) {
        const option = modelList.current().models.find((each) => each.value === launchModel);
        if (option !== undefined) return { model: option.label, effort: null, contextWindow: null };
      }
      const settings = await readAntigravitySettings();
      if (settings.model === null) return { model: null, effort: null, contextWindow: null };
      return { model: settings.model, effort: splitModelLabel(settings.model).effort, contextWindow: null };
    },

    /** Toda `~/.gemini`: la CLI, el IDE, la configuracion compartida y las credenciales. */
    protectedDirs: () => [geminiHome()],

    async prepare(): Promise<void> {
      prepared = true;
      try {
        await installStatusLineScript(integrationsDir());
      } catch (error) {
        console.warn(`[antigravity] couldn't install the status line script: ${String(error)}`);
      }
      await removeStaleCliLogs();
      await store.removeStale();
      await removeStaleCatalogCopies();
      await refreshSetup();
    },

    statusLine(): StatusLineSetupInfo {
      const script = scriptPath();
      return {
        state,
        settingsPath: settingsPath(),
        scriptPath: script,
        fragment: statusLineFragment(script, platform),
        ...(protectsOwnFolderVersion(located?.version ?? null) ? { ownAgentBlocked: true as const } : {}),
      };
    },

    refreshSetup,

    subscribeChanges(listener: () => void): () => void {
      const stopModels = modelList.subscribe(listener);
      const stopSettings = settingsSignal.subscribe(() => {
        void refreshSetup().then((changed) => {
          if (changed) listener();
        });
      });
      return () => {
        stopModels();
        stopSettings();
      };
    },

    dispose: () => {
      for (const watcher of watchers) watcher.dispose();
      watchers.clear();
      settingsSignal.dispose();
      modelList.dispose();
      status.dispose();
      planLimits.dispose();
    },
  };
}
