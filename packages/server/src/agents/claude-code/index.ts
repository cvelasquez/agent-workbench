/**
 * El adaptador de la CLI de Claude Code.
 *
 * Junta en un solo objeto todo lo que el servidor sabe de esta CLI: como se
 * lanza, que se le quita al entorno, donde guarda el historial y como publica
 * su estado. Es dueno de **un** vigilante de `~/.claude/sessions/` y de **un**
 * registro de variantes de modelo; nadie fuera de aca los construye, asi que
 * no hay dos sondeos del mismo directorio ni dos registros que se contradigan.
 *
 * Desde el hito 47 escribe una cosa suya, y solo con la CLI encontrada: el
 * script de la status line que publica los limites del plan (`prepare`). La
 * linea en `settings.json` la pega el usuario (§4.17).
 */

import { homedir } from 'node:os';
import path from 'node:path';
import {
  EFFORT_OPTIONS,
  LAUNCH_PERMISSION_MODE,
  MODEL_OPTIONS,
  PERMISSION_MODE_CYCLE,
  launchEffortFor,
  launchModelFor,
  type AgentCapabilities,
  type NativeVoiceCapability,
  type StatusLineSetupInfo,
  type StatusLineState,
} from '@agent-workbench/shared';
import { agentStatusDir, integrationsDir } from '../../paths.js';
import type {
  AgentAdapter,
  AgentInput,
  AgentStatus,
  LaunchHook,
  LaunchInput,
  LaunchPlan,
  NativeVoiceDictation,
  SpawnedContext,
  StatusSource,
} from '../adapter.js';
import { commandNotFoundMessage, locateCommand, type CliLocation } from '../locate.js';
import { PlanLimitsRecordDir, removeStalePlanRecords } from '../plan-limits.js';
import { readAgentDefaults } from './agent-defaults.js';
import { CliStatusWatcher, isIdleStatus } from './cli-status.js';
import { CLAUDE_CODE_COMMAND, CLAUDE_CODE_INSTALL_URL } from './constants.js';
import { claudeCodeEnvironment } from './environment.js';
import { createClaudeCodeHistory } from './history.js';
import { ModelVariantRegistry } from './model-variants.js';
import { autoAnswerResumeDialog } from './resume-dialog.js';
import { createClaudeCodeHandback } from './handback.js';
import { CLAUDE_CODE_DRAFT_STASH } from './draft-stash.js';
import { sessionFileOf } from './paths.js';
import { CLEAR_LINE, createClaudeCodeQueueEdit } from './queue-edit.js';
import { createClaudeCodeRewind } from './rewind-menu.js';
import { readClaudeCodeBoxWindow, readClaudeCodeVoiceBox } from './voice-box.js';
import { createClaudeCodeScreenQuestions } from './question-screen.js';
import { CLAUDE_CODE_PROMPT_SUGGESTION } from './suggestion-screen.js';
import {
  claudeStatusLineFragment,
  claudeStatusLineScriptPath,
  installClaudeStatusLineScript,
} from './statusline-script.js';
import { claudeSettingsStamp, claudeUserSettingsPath, readClaudeStatusLineState } from './statusline-settings.js';

/** Cada cuanto se mira `settings.json` mientras alguien quiere enterarse de cambios. */
export const CLAUDE_SETTINGS_POLL_MS = 2_000;

/** Donde deja el script de la status line un registro por sesion. */
export function claudePlanRecordsDir(): string {
  return agentStatusDir('claude-code');
}

/**
 * Lo que la interfaz dibuja para esta CLI. Todo medido contra la CLI de verdad
 * (docs/plan-multi-cli.md §5); `check-agent-registry.mjs` lo compara contra un
 * literal, para que una capacidad no se apague sin que nadie lo note.
 */
export const CLAUDE_CODE_CAPABILITIES: AgentCapabilities = {
  sessionIdAtLaunch: true,
  resume: true,
  statusSource: true,
  readySignal: true,
  permissionCycle: {
    modes: PERMISSION_MODE_CYCLE,
    launchMode: LAUNCH_PERMISSION_MODE,
    keyLabel: 'shift+tab',
    // El combo de modo se comporta como siempre: nada lo bloquea por un permiso pendiente.
    approvesPendingOnCycle: false,
  },
  codexPermissions: false,
  models: MODEL_OPTIONS,
  efforts: EFFORT_OPTIONS,
  questionCards: true,
  imagesByPath: 'at-quoted',
  fileMentions: 'at',
  rewind: true,
  contextWindowSource: 'usage-with-variants',
  plans: true,
  // Hito 29: sin candado nuevo. Con la CLI esperando, el cuadro manda como siempre.
  waitingBlocksSubmit: false,
  // Su tecla de "enviar ya", Ctrl+X Ctrl+S, medida con la 2.1.301 (hito 45, §4.4.3).
  forceSend: true,
  // La flecha arriba saca la cola a su caja, y Ctrl+U Ctrl+K la vacian sin cortar el turno (2.1.309, §6.35.1).
  editQueue: true,
  /*
    Hito 51: su archivo de `sessions/` dice si esta libre, si otro proceso tiene
    la conversacion (con el pid vivo: el de una CLI matada queda, medido con la
    2.1.310) y cuando quedo lista despues de abrirla (§6.39).
  */
  scheduledSend: true,
  codexNativeQueue: false,
  /*
    Hito 54: `--resume` desde una rama aparte del mismo repo retoma la
    conversacion entera, sigue escribiendo el archivo de donde empezo y sin
    perder la cache (c19 y c20, con la 2.1.312, §4.11.2).
  */
  moveToWorktree: true,
  /*
    Hito 49: `--permission-mode plan`. Medido con la 2.1.304 y el pedido de
    revision: corrio git log, diff y status sin pedir permiso, no ofrecio salir
    del modo plan y termino con la linea del veredicto, sin tocar nada (§4.8.1).
  */
  readOnlyLaunch: { mode: 'plan', guard: 'cli' },
};

export const CLAUDE_CODE_NATIVE_VOICE: NativeVoiceCapability = {
  defaultMode: 'dictation',
  modes: [{ mode: 'dictation', control: 'claude-hold-space' }],
};

export const CLAUDE_CODE_VOICE_STARTUP_DIALOG = /allow external CLAUDE\.md file imports|trust this folder|do you trust this project/i;

/**
 * Como se recoge su dictado de la caja (§5.3.3). Medido con la 2.1.318: `keep
 * holding…` al arrancar, `listening…` mientras graba (con un medidor de nivel
 * en la caja), `Voice: processing…` al soltar, y despues el texto en la caja o
 * `No speech detected.`. La ayuda de la caja vacia va atenuada, asi que el
 * lector sin lo atenuado ya no la ve.
 *
 * `hold`, con la 2.1.333 (01-12-2026): con el dictado apagado cada espacio entra
 * en la caja y la CLI no dice nada; un DEL por espacio, juntos en una escritura,
 * la deja como estaba. `toggle` sale de su documentacion (`/voice tap`), sin medir.
 *
 * Con la 2.1.335 y el microfono abierto (03-12-2026): al soltar ya no dice
 * `Voice: processing…` sino `Transcribing…`, y puede decirlo con la caja todavia
 * vacia y entregar el texto despues. Mientras graba escribe en su caja lo que va
 * entendiendo (`interim`), en gris y sin atenuar, con el medidor detras. Y una
 * caja de mas filas de las que muestra se lee subiendo el cursor (`long`,
 * `voice-box.ts`).
 */
export const CLAUDE_CODE_VOICE_DICTATION: NativeVoiceDictation = {
  readBox: readClaudeCodeVoiceBox,
  busy: /listening|Voice: processing|Transcribing|keep holding/i,
  noSpeech: /No speech detected/i,
  clearKeys: CLEAR_LINE,
  hold: { warmup: /keep holding/i, toggle: /REC · tap to send/i, eraseKey: '\x7f' },
  long: { readWindow: readClaudeCodeBoxWindow, upKey: '\x1b[A' },
  interim: true,
};

/** true si la version tiene la tripleta minima pedida. Una version que no se lee no la tiene. */
function versionAtLeast(version: string | null, minimum: readonly [number, number, number]): boolean {
  const match = /(?:^|[^\d])v?(\d+)\.(\d+)\.(\d+)/i.exec(version?.trim() ?? '');
  if (match === null) return false;
  const found = [Number(match[1]), Number(match[2]), Number(match[3])];
  for (let index = 0; index < 3; index += 1) {
    const part = found[index] ?? 0;
    const floor = minimum[index] ?? 0;
    if (part !== floor) return part > floor;
  }
  return true;
}

export function supportsClaudeNativeVoiceVersion(version: string | null): boolean {
  return versionAtLeast(version, [2, 1, 318]);
}

/**
 * Hito 60 (§4.8.2). `--effort <nivel>` medido con la 2.1.332: vale en una sesion
 * nueva y al reanudar, con Opus, Sonnet y Haiku, no escribe en `settings.json`
 * y deja cambiarlo despues con `/effort`. Con una CLI anterior no se ofrece: si
 * no conociera el argumento, la pestana no arrancaria.
 */
export const CLAUDE_CODE_LAUNCH_EFFORTS: readonly string[] = EFFORT_OPTIONS.map((option) => option.value);

export function supportsClaudeLaunchEffortVersion(version: string | null): boolean {
  return versionAtLeast(version, [2, 1, 332]);
}

/**
 * Hito 61 (§4.8.3). `--model <alias>` medido con la 2.1.335 (M1 a M11): los
 * alias del combo sin "Por defecto", que la CLI resuelve al ultimo modelo de
 * cada familia; no escribe en `settings.json`; y al reanudar sin el, la
 * conversacion sigue con el ultimo modelo que uso. `haiku[1m]` no existe (la
 * CLI lo muestra crudo) y no esta en el combo, asi que tampoco aca. Un alias que
 * la CLI no conoce la deja arrancar igual, con un aviso (M7): por eso solo se
 * ofrece lo medido, y una familia nueva entra con un parche.
 */
export const CLAUDE_CODE_LAUNCH_MODELS: readonly string[] = MODEL_OPTIONS.filter(
  (option) => option.value !== 'default',
).map((option) => option.value);

export function supportsClaudeLaunchModelVersion(version: string | null): boolean {
  return versionAtLeast(version, [2, 1, 335]);
}

export function claudeCapabilitiesForVersion(version: string | null): AgentCapabilities {
  return {
    ...CLAUDE_CODE_CAPABILITIES,
    ...(supportsClaudeNativeVoiceVersion(version) ? { nativeVoice: CLAUDE_CODE_NATIVE_VOICE } : {}),
    ...(supportsClaudeLaunchEffortVersion(version) ? { launchEfforts: CLAUDE_CODE_LAUNCH_EFFORTS } : {}),
    ...(supportsClaudeLaunchModelVersion(version) ? { launchModels: CLAUDE_CODE_LAUNCH_MODELS } : {}),
  };
}

/**
 * Como se le escribe un mensaje: todo en un solo pegado, con las imagenes como
 * `@"ruta"` y el Enter pegado al final (CLAUDE.md 5.3). Una sola pieza, asi que
 * la separacion no se usa: es byte por byte lo que se escribia antes de que
 * existieran las piezas. Una respuesta que cita un mensaje del agente lleva dos
 * pegados en esa misma pieza, lo escrito y la cita (hito 67, §4.4.2).
 */
export const CLAUDE_CODE_INPUT: AgentInput = {
  imageReference: 'at-quoted',
  pieceGapMs: 0,
  pasteMarkers: true,
  enterSeparately: false,
  interruptPresses: 1,
  // La CLI adjunta el transcript sola y no pide permiso para leerlo fuera del proyecto.
  transcriptReference: 'at-quoted',
  // Ctrl+S aparta lo escrito en su caja y lo devuelve despues del envio (§5.3.1).
  draftStash: CLAUDE_CODE_DRAFT_STASH,
  // Envuelve lo pegado: la cita va aparte, y lo escrito queda como escrito (hito 67, §4.4.2).
  quoteApart: true,
};

/**
 * El estado que publica la CLI, traducido a lo que dibuja la barra de pestanas.
 *
 * Los libres (`idle`, y `shell` con un comando en segundo plano) son libre;
 * `busy` y `waiting` salen tal cual, y cualquier otro se trata como trabajando.
 * Es la eleccion conservadora: un estado que no conocemos significa que la CLI
 * esta en algo, y mostrarlo como parado invitaria a escribirle justo cuando no
 * corresponde. Sin archivo no hay proceso: eso lo pinta el registro.
 */
function toActivity(status: string): AgentStatus['activity'] {
  if (isIdleStatus(status)) return 'idle';
  if (status === 'busy' || status === 'waiting') return status;
  return 'busy';
}

function createStatusSource(watcher: CliStatusWatcher): StatusSource {
  return {
    subscribe: (sessionId, listener) =>
      watcher.subscribe(sessionId, (status) =>
        listener(
          status === null
            ? null
            : {
                activity: toActivity(status.status),
                waitingFor: status.status === 'waiting' ? status.waitingFor : null,
              },
        ),
      ),
    waitUntilReady: (sessionId, timeoutMs) => watcher.waitUntilIdle(sessionId, timeoutMs),
    // Hito 51: antes de abrir una pestana dormida para un mensaje programado.
    isOpen: (sessionId) => watcher.isOpen(sessionId),
    dispose: () => watcher.dispose(),
  };
}

export interface ClaudeCodeAdapterOptions {
  /** Para el chequeo. Por defecto, la del proceso. */
  platform?: string;
  /** Sustituye la búsqueda del binario en el chequeo. */
  locate?: () => Promise<CliLocation | null>;
  /** Cada cuanto se mira `settings.json` (`subscribeChanges`). */
  settingsPollMs?: number;
}

export function createClaudeCodeAdapter(options: ClaudeCodeAdapterOptions = {}): AgentAdapter {
  const platform = options.platform ?? process.platform;
  let locatedVersion: string | null = null;
  const watcher = new CliStatusWatcher();
  /*
    Que variante de modelo usa esta instalacion. Lo llena el escaneo del
    historial mientras lee la cola de los archivos —donde vive `cost-state`, la
    unica linea que trae el sufijo `[1m]`— y lo consultan los seguidores que
    salen de `history.follow`, que es lo que dibuja el medidor de contexto.
    Indice y seguidores comparten este mismo registro: si fueran dos, el
    medidor mostraria 200k en sesiones de 1M hasta el primer `cost-state`.
  */
  const variants = new ModelVariantRegistry();
  const status = createStatusSource(watcher);

  /*
    Los limites del plan de la cuenta (hito 47, §4.17): la CLI los publica solo
    por su status line. Con la de la app puesta, su script deja un registro por
    sesion y de ahi sale el medidor del plan; sin ella no hay nada que leer.
  */
  const planLimits = new PlanLimitsRecordDir(claudePlanRecordsDir);
  let statusLineState: StatusLineState = 'missing';
  /** true despues de `prepare`: recien ahi la app puede escribir en su carpeta por esta CLI. */
  let prepared = false;
  const pollers = new Set<ReturnType<typeof setInterval>>();

  const refreshSetup = async (): Promise<boolean> => {
    const next = await readClaudeStatusLineState();
    if (prepared) {
      // Si alguien edito o borro el script, se reescribe: el estado no cambia por eso.
      try {
        await installClaudeStatusLineScript(integrationsDir());
      } catch (error) {
        console.warn(`[claude-code] couldn't reinstall the status line script: ${String(error)}`);
      }
    }
    const changed = next !== statusLineState;
    statusLineState = next;
    return changed;
  };

  return {
    id: 'claude-code',
    label: 'Claude Code',
    command: CLAUDE_CODE_COMMAND,
    installUrl: CLAUDE_CODE_INSTALL_URL,
    get capabilities(): AgentCapabilities { return claudeCapabilitiesForVersion(locatedVersion); },
    input: CLAUDE_CODE_INPUT,
    nativeVoiceStartupDialog: CLAUDE_CODE_VOICE_STARTUP_DIALOG,
    nativeVoiceDictation: CLAUDE_CODE_VOICE_DICTATION,

    locate: async () => {
      const location = await (options.locate?.() ?? locateCommand(CLAUDE_CODE_COMMAND));
      locatedVersion = location?.version ?? null;
      return location;
    },

    missingMessage: () => commandNotFoundMessage(CLAUDE_CODE_COMMAND, CLAUDE_CODE_INSTALL_URL),

    /**
     * Sin `--fork-session`: al reanudar se sigue escribiendo el mismo archivo,
     * para que el seguimiento incremental no se corte.
     *
     * El modo de arranque sale de la misma constante que usa el ciclo como punto
     * de partida (CLAUDE.md 4.8.1): si fueran dos literales, un dia dirian cosas
     * distintas y el combo contaria las pulsaciones desde un modo equivocado.
     */
    launch(input: LaunchInput): LaunchPlan {
      const sessionId = input.resumeSessionId ?? input.proposedSessionId;
      // Una pestana de revision (hito 49) arranca en el modo que declara la capacidad, y despierta igual.
      const readOnlyMode = input.readOnly === true ? CLAUDE_CODE_CAPABILITIES.readOnlyLaunch?.mode : null;
      /*
        Hito 60: el esfuerzo de Ajustes, solo si esta CLI lo declara. El registro
        ya lo valido; se valida otra vez porque esta linea puede pasar por
        `cmd /c` (shim de npm, §3.1). Sin el, los argumentos son los de siempre.
      */
      const effort = launchEffortFor(claudeCapabilitiesForVersion(locatedVersion), input.effort);
      // Hito 61: el modelo de Ajustes, igual. Solo llega a una conversacion que empieza (lo decide el registro).
      const model = launchModelFor(claudeCapabilitiesForVersion(locatedVersion), input.model);
      return {
        file: input.location.file,
        args: [
          ...input.location.prefixArgs,
          '--permission-mode',
          readOnlyMode ?? LAUNCH_PERMISSION_MODE,
          ...(model !== null ? ['--model', model] : []),
          ...(effort !== null ? ['--effort', effort] : []),
          ...(input.resumeSessionId !== null
            ? ['--resume', input.resumeSessionId]
            : ['--session-id', input.proposedSessionId]),
        ],
        session: { kind: 'known', sessionId },
      };
    },

    environment: (base) => claudeCodeEnvironment(base),

    /*
      Reanudar una sesion vieja y grande abre un dialogo que el usuario contesta
      siempre igual. Se contesta solo, con dos condiciones que se comprueban en
      `resume-dialog.ts`; si el dialogo no aparece —que es lo normal— no se
      escribe nada. Una sesion nueva no lo abre nunca.
    */
    onSpawned(context: SpawnedContext): LaunchHook | null {
      if (!context.resumed) return null;
      const cancel = autoAnswerResumeDialog({
        watcher,
        sessionId: context.sessionId,
        readOutput: context.readOutput,
        write: context.write,
        onDone: context.onDone,
      });
      return { cancel };
    },

    history: createClaudeCodeHistory(variants),
    status,

    /*
      Un mensaje detenido antes de que el agente hiciera nada: la CLI lo deshace
      y lo devuelve a su caja, y la app lo trae al cuadro (hito 44, §4.16).
    */
    queuedSubmits: createClaudeCodeHandback({
      sessionFile: sessionFileOf,
      status: (sessionId) => watcher.read(sessionId),
    }),

    // Volver a antes de un mensaje con el menu de rewind de la CLI (hito 44, §4.16).
    rewind: createClaudeCodeRewind(),

    // La pregunta abierta, leida de la pantalla: la CLI no la escribe hasta que se contesta (§5.5.4).
    screenQuestions: createClaudeCodeScreenQuestions(),

    // La cola la dice el JSONL (hito 45, §4.4.3), y "enviar ya" es su tecla.
    promptQueue: { source: 'session', forceSend: 'ctrl-x-ctrl-s' },

    // Sacar la cola para editarla en el cuadro (§6.35.1): lo que salio lo dice el JSONL.
    queueEdit: createClaudeCodeQueueEdit(),

    // La sugerencia del mensaje siguiente, leida de la pantalla: no esta en ningun archivo (hito 53, §5.3.2).
    promptSuggestion: CLAUDE_CODE_PROMPT_SUGGESTION,
    // Sin foco no la pide (§4.4.5): el foco que se le reporta es el de la pestana.
    focusByTab: true,

    defaults: (cwd, sessionModel, launchModel) => readAgentDefaults(cwd, sessionModel ?? null, launchModel ?? null),

    /** La carpeta de la CLI. No se lista ni se entra: regla 2.1. */
    protectedDirs: () => [path.join(homedir(), '.claude')],

    planLimits,

    /** El script de la status line y la limpieza de sus registros. Solo con la CLI encontrada. */
    async prepare(): Promise<void> {
      prepared = true;
      try {
        await installClaudeStatusLineScript(integrationsDir());
      } catch (error) {
        console.warn(`[claude-code] couldn't install the status line script: ${String(error)}`);
      }
      await removeStalePlanRecords(claudePlanRecordsDir());
      await refreshSetup();
    },

    planLimitsSetup(): StatusLineSetupInfo {
      const script = claudeStatusLineScriptPath(integrationsDir());
      return {
        state: statusLineState,
        settingsPath: claudeUserSettingsPath(),
        scriptPath: script,
        fragment: claudeStatusLineFragment(script, platform),
      };
    },

    refreshSetup,

    /** Avisa cuando el usuario pega o quita la linea: un `stat` de `settings.json` cada 2 s. */
    subscribeChanges(listener: () => void): () => void {
      let last: string | null = null;
      let busy = false;
      const timer = setInterval(() => {
        if (busy) return;
        busy = true;
        void (async () => {
          const stamp = await claudeSettingsStamp();
          if (last !== null && stamp !== last && (await refreshSetup())) listener();
          last = stamp;
        })()
          .catch(() => undefined)
          .finally(() => {
            busy = false;
          });
      }, options.settingsPollMs ?? CLAUDE_SETTINGS_POLL_MS);
      timer.unref();
      pollers.add(timer);
      return () => {
        clearInterval(timer);
        pollers.delete(timer);
      };
    },

    dispose: () => {
      for (const timer of pollers) clearInterval(timer);
      pollers.clear();
      planLimits.dispose();
      status.dispose();
    },
  };
}
