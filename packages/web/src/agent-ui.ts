/**
 * Lo que la interfaz dibuja segun la CLI de la pestana.
 *
 * Dos cosas distintas en el mismo archivo, y las dos por la misma razon:
 *
 *  - **Los datos de pantalla que son de cada CLI** (`AGENT_UI`): sus atajos
 *    dentro de la terminal y el archivo de instrucciones que carga sola. No
 *    viajan en `hello` porque no son capacidades medidas contra la CLI, son
 *    textos de esta interfaz.
 *  - **Las derivaciones de las capacidades**: que combo aparece, que solapa se
 *    ofrece, que dice un titulo. Viven aca y no repartidas en cada componente
 *    porque la web no tiene tests, y una capacidad mal traducida esconde un
 *    control sin que falle nada. Sin JSX, asi que `check-agent-registry.mjs`
 *    las importa y compara cada texto con el de antes, byte por byte.
 *
 * La regla de todo el archivo: con la CLI de hoy tiene que salir **exactamente**
 * lo que se veia antes de que existieran las capacidades.
 *
 * Los textos salen de `t()` (§6.23) y se arman al pedirlos, nunca al cargar el
 * modulo: una constante quedaria en el idioma del arranque. Por eso los atajos
 * de `AGENT_UI` son getters y los textos sueltos, funciones.
 */

import {
  DEFAULT_EFFORT_COMMAND,
  IMPORTED_AGENT_LABELS,
  blindToApprovals,
  insertionIndex,
  isAgentId,
  launchModeFor,
  modelOptionFor,
  normalizeCwdKey,
  shouldOfferAgentChoice,
  type AgentCapabilities,
  type AgentId,
  type AgentInfo,
  type ImportedAgentId,
  type SessionAgentId,
  type ContextUsage,
  type ContextWindowSource,
  type EffortOption,
  type ModelOption,
  type PermissionCycleCapability,
  type PermissionMode,
  type ProjectSummary,
  type SessionSummary,
  type StatusLineSetupInfo,
  type StatusLineState,
  type TerminalActivity,
  type TerminalDescriptor,
  type TerminalId,
  type TerminalKind,
  type TerminalOfflineReason,
} from '@agent-workbench/shared';
import { t, type MessageKey } from './i18n/index.js';

export interface Shortcut {
  keys: string;
  description: string;
}

/** Los comandos de barra del dictado que la CLI ya trae. */
export interface VoiceSetupCommands {
  /** El que lo enciende, en el modo que maneja la app. */
  turnOn: string;
  /** Donde se elige el idioma en que escucha. */
  language: string;
}

/** Lo que la pantalla sabe de una CLI y no le pregunta al servidor. */
export interface AgentUi {
  /**
   * Dos letras para la insignia de la pestana y de la fila de sesion, cuando
   * hay mas de una CLI. Cortas a proposito: una pestana encogida mide 44 px.
   */
  shortLabel: string;
  /** Las teclas de la CLI dentro de su terminal, para el dialogo de atajos. */
  shortcuts: readonly Shortcut[];
  /**
   * Una aclaracion debajo de los atajos, o null. Para las teclas que la CLI
   * tiene y que dentro de esta app no le llegan.
   */
  shortcutsNote: string | null;
  /** El archivo de instrucciones del proyecto que la CLI carga al arrancar. */
  instructionsFile: string;
  /**
   * true si `/model` deja lo elegido como predeterminado de la CLI, tambien
   * para las pestanas siguientes. Lo dice el titulo del combo: cambiar el
   * modelo de una pestana no deberia sorprender en la proxima. Hasta el hito 61
   * valia tambien para el esfuerzo; ahora ese es `savesEffortChoice`, porque
   * Claude Code guarda uno y no el otro.
   */
  savesModelChoice: boolean;
  /** Lo mismo con el comando de esfuerzo (`/effort`, o el que use la CLI). */
  savesEffortChoice: boolean;
  /**
   * Como llama esta CLI al comando que cambia el esfuerzo. Ausente: `/effort`.
   * Es lo que manda el combo, y lo que nombra su titulo.
   */
  effortCommand?: string;
  /**
   * El comando que compacta la conversacion, o null si la CLI no tiene uno. Es
   * lo que manda el boton "Compactar" con el contexto al 70 % (hito 47, §6.37).
   * Obligatorio a proposito: una CLI nueva no compila sin decirlo.
   */
  compactCommand: string | null;
  /**
   * Como se enciende el dictado de la CLI, si puede estar apagado (01-12-2026,
   * §5.3.3). Ausente: no tiene, o esta siempre encendido.
   */
  voiceSetup?: VoiceSetupCommands;
}

/**
 * Las teclas de Codex dentro de su terminal.
 *
 * Salen del mapa de teclas de su fuente, no de una prueba: la prueba en vivo
 * del hito las confirma y lo que no funcione se saca de aca.
 */
function codexShortcuts(): readonly Shortcut[] {
  return [
    { keys: 'Esc', description: t('agent.shortcuts.codex.interruptTurn') },
    { keys: 'Esc Esc', description: t('agent.shortcuts.codex.editPrevious') },
    { keys: 'Ctrl + C', description: t('agent.shortcuts.codex.interruptOrExit') },
    { keys: 'Alt + , / Alt + .', description: t('agent.shortcuts.codex.effort') },
    { keys: 'Shift + Tab', description: t('agent.shortcuts.codex.cycleMode') },
    { keys: 'Tab', description: t('agent.shortcuts.codex.queue') },
    { keys: 'Ctrl + T', description: t('agent.shortcuts.codex.transcript') },
    { keys: 'Ctrl + R', description: t('agent.shortcuts.codex.searchHistory') },
    { keys: '@', description: t('agent.shortcuts.codex.mention') },
    { keys: '/', description: t('agent.shortcuts.commands') },
    { keys: 'Ctrl + G', description: t('agent.shortcuts.codex.externalEditor') },
  ];
}

/**
 * Las teclas de OpenCode dentro de su terminal.
 *
 * Salen de las cadenas del binario de la 1.18.30, salvo el lider `Ctrl + X`, que
 * es el valor documentado y no se leyo ahi: la prueba en vivo del hito lo
 * confirma o se corrige este texto.
 *
 * El salto de linea es `Ctrl + J` y no `Shift + Enter`, aunque el binario
 * declare los dos: xterm manda el mismo `\r` con Shift o sin el, y OpenCode lo
 * toma como un Enter y envia el mensaje a medias. `Ctrl + J` llega como `\n`.
 */
function opencodeShortcuts(): readonly Shortcut[] {
  return [
    { keys: 'Esc Esc', description: t('agent.shortcuts.opencode.interrupt') },
    { keys: 'Tab / Shift + Tab', description: t('agent.shortcuts.opencode.cycleAgent') },
    { keys: 'Ctrl + P', description: t('agent.shortcuts.opencode.commandList') },
    { keys: t('agent.shortcuts.leaderThen', { key: 'M' }), description: t('agent.shortcuts.opencode.model') },
    { keys: t('agent.shortcuts.leaderThen', { key: 'N' }), description: t('agent.shortcuts.opencode.newSession') },
    { keys: 'Ctrl + J', description: t('agent.shortcuts.opencode.newline') },
    { keys: 'Ctrl + C', description: t('agent.shortcuts.opencode.clearInput') },
    { keys: 'Ctrl + V', description: t('agent.shortcuts.opencode.paste') },
  ];
}

/**
 * Las teclas de Antigravity CLI dentro de su terminal.
 *
 * Solo las medidas en vivo con la 1.2.2 (hito 27, paso 0): un Esc interrumpe,
 * `Shift + Tab` cicla los tres modos, y el menu de permiso es numerado —no
 * `y`/`n` como decia la documentacion—. Lo que no se probo no se lista.
 */
function antigravityShortcuts(): readonly Shortcut[] {
  return [
    { keys: 'Esc', description: t('agent.shortcuts.antigravity.interrupt') },
    { keys: 'Shift + Tab', description: t('agent.shortcuts.antigravity.cycleMode') },
    { keys: '1 … 4', description: t('agent.shortcuts.antigravity.answerPermission') },
    { keys: '/', description: t('agent.shortcuts.commands') },
    { keys: '?', description: t('agent.shortcuts.antigravity.help') },
  ];
}

/**
 * Las teclas de Pi dentro de su terminal.
 *
 * Medidas con la 1.1.0 (CLAUDE.md 16.5): un Esc interrumpe, dos con el editor
 * vacio abren el arbol de la sesion, un Ctrl + C vacia el editor y dos seguidos
 * la cierran, y `!` corre un comando. Las de modelo, razonamiento y salida de
 * herramientas salen de su tabla de teclas, sin medir.
 *
 * El salto de linea es `Ctrl + J` por lo mismo que con OpenCode: xterm manda el
 * mismo `\r` con Shift o sin el.
 */
function piShortcuts(): readonly Shortcut[] {
  return [
    { keys: 'Esc', description: t('agent.shortcuts.interruptCli') },
    { keys: 'Esc Esc', description: t('agent.shortcuts.pi.tree') },
    { keys: 'Ctrl + C', description: t('agent.shortcuts.pi.clearOrExit') },
    { keys: 'Shift + Tab', description: t('agent.shortcuts.pi.cycleThinking') },
    { keys: 'Ctrl + L', description: t('agent.shortcuts.pi.model') },
    { keys: 'Ctrl + P', description: t('agent.shortcuts.pi.nextModel') },
    { keys: 'Ctrl + O', description: t('agent.shortcuts.pi.toolOutput') },
    { keys: 'Ctrl + J', description: t('agent.shortcuts.pi.newline') },
    { keys: '!', description: t('agent.shortcuts.pi.bash') },
    { keys: '/', description: t('agent.shortcuts.commands') },
  ];
}

function claudeCodeShortcuts(): readonly Shortcut[] {
  return [
    { keys: 'Esc', description: t('agent.shortcuts.interruptCli') },
    { keys: 'Esc Esc', description: t('agent.shortcuts.claudeCode.rewind') },
    { keys: 'Ctrl + C', description: t('agent.shortcuts.claudeCode.cancel') },
    { keys: 'Ctrl + R', description: t('agent.shortcuts.claudeCode.searchHistory') },
    { keys: 'Ctrl + O', description: t('agent.shortcuts.claudeCode.fullOutput') },
    { keys: 'Shift + Tab', description: t('agent.shortcuts.claudeCode.cycleMode') },
    { keys: 'Alt + V', description: t('agent.shortcuts.claudeCode.pasteImage') },
    { keys: 'Ctrl + V', description: t('agent.shortcuts.claudeCode.pasteText') },
  ];
}

/**
 * Una entrada por CLI con adaptador.
 *
 * Es un `Record` exhaustivo a proposito: agregar un id a `AGENT_IDS` sin su
 * entrada aca no compila, y asi el dialogo de atajos no queda mudo para la CLI
 * nueva sin que nadie lo note.
 *
 * Los atajos y la aclaracion son getters: se traducen cada vez que se leen.
 */
export const AGENT_UI: Record<AgentId, AgentUi> = {
  'claude-code': {
    shortLabel: 'CC',
    get shortcuts() {
      return claudeCodeShortcuts();
    },
    shortcutsNote: null,
    instructionsFile: 'CLAUDE.md',
    /*
      Medido con la 2.1.335 (§4.8.3, M2): `/model <nombre>` contesta "saved as
      your default for new sessions", en todos los proyectos. El esfuerzo no se
      midio que se guarde, y sigue como estaba.
    */
    savesModelChoice: true,
    savesEffortChoice: false,
    compactCommand: '/compact',
    // Apagado hasta que se enciende una vez en cada PC. `hold` y no `tap`: la app mantiene una tecla.
    voiceSetup: { turnOn: '/voice hold', language: '/config' },
  },
  codex: {
    shortLabel: 'CX',
    get shortcuts() {
      return codexShortcuts();
    },
    get shortcutsNote() {
      return t('agent.shortcuts.codex.note');
    },
    instructionsFile: 'AGENTS.md',
    savesModelChoice: false,
    savesEffortChoice: false,
    // En su lista de comandos: "summarize conversation to prevent hitting the context limit" (0.162).
    compactCommand: '/compact',
  },
  opencode: {
    shortLabel: 'OC',
    get shortcuts() {
      return opencodeShortcuts();
    },
    get shortcutsNote() {
      return t('agent.shortcuts.opencode.note');
    },
    instructionsFile: 'AGENTS.md',
    savesModelChoice: false,
    savesEffortChoice: false,
    // Su TUI lo sugiere: "Run /compact to summarize long sessions near context limits" (1.19).
    compactCommand: '/compact',
  },
  antigravity: {
    shortLabel: 'AG',
    get shortcuts() {
      return antigravityShortcuts();
    },
    shortcutsNote: null,
    instructionsFile: 'AGENTS.md',
    // Medido con la 1.2.2: los dos quedan escritos en su settings.json.
    savesModelChoice: true,
    savesEffortChoice: true,
    // Llego en la 1.3: "`/compact` on its own summarizes the conversation and ends the turn".
    compactCommand: '/compact',
  },
  pi: {
    shortLabel: 'PI',
    get shortcuts() {
      return piShortcuts();
    },
    shortcutsNote: null,
    // Con `AGENTS.md` y `CLAUDE.md` en la carpeta, Pi carga solo el primero (medido).
    instructionsFile: 'AGENTS.md',
    // Medido con la 1.1.0: `/model` y `/thinking` valen para la sesion y no tocan su settings.json.
    savesModelChoice: false,
    savesEffortChoice: false,
    effortCommand: '/thinking',
    // "Manually compact the session context", en su lista de comandos (1.3.0).
    compactCommand: '/compact',
  },
};

/** Como llama la CLI de la pestana al comando de esfuerzo: es lo que manda su combo. */
export function effortCommandFor(agent: AgentId | null): string {
  return (agent === null ? undefined : AGENT_UI[agent].effortCommand) ?? DEFAULT_EFFORT_COMMAND;
}

/** Los comandos del dictado de esa CLI, o null si no tiene uno que pueda estar apagado. */
export function voiceSetupFor(agent: AgentId | null): VoiceSetupCommands | null {
  return (agent === null ? undefined : AGENT_UI[agent].voiceSetup) ?? null;
}

/** El comando que manda "Compactar" en la pestana de esa CLI, o null si no tiene (hito 47). */
export function compactCommandFor(agent: AgentId | null): string | null {
  return agent === null ? null : AGENT_UI[agent].compactCommand;
}

/**
 * Las dos letras de las fuentes importadas a la copia propia (hito 28).
 *
 * Aparte de `AGENT_UI` porque no son CLIs de la app: no tienen atajos, ni
 * archivo de instrucciones, ni pestanas. Solo filas en la barra.
 */
export const IMPORTED_AGENT_SHORT_LABELS: Record<ImportedAgentId, string> = {
  'gemini-cli': 'GC',
  'antigravity-ide': 'AI',
};

/** Las dos letras de la insignia, de una CLI o de una fuente importada. */
export function agentShortLabel(agent: SessionAgentId): string {
  return isAgentId(agent) ? AGENT_UI[agent].shortLabel : IMPORTED_AGENT_SHORT_LABELS[agent];
}

/**
 * El nombre para mostrar de quien escribio una sesion.
 *
 * De una CLI, el que anuncia el servidor (y el id si todavia no lo anuncio);
 * de una fuente importada, el de `IMPORTED_AGENT_LABELS`, que no viaja en
 * `hello` porque no hay adaptador que la anuncie.
 */
export function sessionAgentLabel(agent: SessionAgentId, agents: readonly AgentInfo[]): string {
  if (!isAgentId(agent)) return IMPORTED_AGENT_LABELS[agent];
  return agents.find((info) => info.id === agent)?.label ?? agent;
}

/**
 * El titulo que el servidor pone a una sesion sin ningun texto. Es un dato: el
 * indice y la copia propia lo guardan asi, y por eso se reconoce ademas de
 * `titleSource`.
 */
const UNTITLED_SESSION_TITLE = 'Sesion sin titulo';

/** El titulo de una sesion para mostrar: el suyo, o "sin titulo" en el idioma de la app (§6.23). */
export function sessionTitleText(title: string, titleSource?: SessionSummary['titleSource']): string {
  return titleSource === 'none' || title === UNTITLED_SESSION_TITLE ? t('session.untitled') : title;
}

/**
 * El titulo de cada pestana de agente segun el indice, para su tooltip. Una
 * sesion sin titulo no entra: "Sesion sin titulo" al lado del `cwd` no dice
 * nada que la pestana no diga ya.
 */
export function tabSessionTitles(
  terminals: readonly Pick<TerminalDescriptor, 'terminalId' | 'agent' | 'sessionId'>[],
  sessions: Iterable<Pick<SessionSummary, 'agent' | 'sessionId' | 'title' | 'titleSource'>>,
): Map<TerminalId, string> {
  const byKey = new Map<string, string>();
  for (const session of sessions) {
    if (session.titleSource === 'none' || session.title === UNTITLED_SESSION_TITLE) continue;
    byKey.set(`${session.agent}\u0000${session.sessionId}`, session.title);
  }
  const titles = new Map<TerminalId, string>();
  for (const terminal of terminals) {
    if (terminal.agent === null || terminal.sessionId.length === 0) continue;
    const title = byKey.get(`${terminal.agent}\u0000${terminal.sessionId}`);
    if (title !== undefined) titles.set(terminal.terminalId, title);
  }
  return titles;
}

/**
 * true si una fila de la barra se retoma como pestana: es del historial nativo
 * y de una CLI con adaptador.
 *
 * Una importada no tiene CLI con que reanudarse, y una que solo esta en la
 * copia propia (`storage 'vault'`) ya no existe para su CLI: reanudarla abriria
 * una pestana con un error. Estrecha el tipo para quien lanza.
 */
export function resumableSession<T extends Pick<SessionSummary, 'agent' | 'storage'>>(
  session: T,
): session is T & { agent: AgentId } {
  return session.storage === 'native' && isAgentId(session.agent);
}

/**
 * true si la CLI guarda lo elegido en el combo de modelo como su
 * predeterminado: su titulo lo dice, con una frase entera (§6.23).
 */
export function savesModelChoiceFor(agent: AgentId | null): boolean {
  return agent !== null && AGENT_UI[agent].savesModelChoice;
}

/** Lo mismo con el combo de esfuerzo (hito 61: hasta entonces era uno solo para los dos). */
export function savesEffortChoiceFor(agent: AgentId | null): boolean {
  return agent !== null && AGENT_UI[agent].savesEffortChoice;
}

/**
 * El esfuerzo que el historial dice que esta en uso **ahora**, o null si no
 * dice nada que valga para el proceso de ahora (§5.4).
 *
 * El combo muestra lo observado en el archivo, y esa regla sigue. Lo que cambia
 * es que lo observado tiene dueño: una CLI que se vuelve a abrir —al otro dia,
 * despues de reiniciar la app— arranca con el esfuerzo de su configuracion, no
 * con el ultimo que escribio la corrida anterior. Medido el 11-10-2026 sobre el
 * historial de esta instalacion: en cada reanudacion el esfuerzo vuelve de
 * `max` al nivel guardado (`high`, `xhigh`), sin ningun `/effort` de por medio,
 * porque `max` vale solo para la sesion en curso. El combo seguia diciendo
 * "Maximo" y por eso no dejaba elegirlo: ya estaba elegido.
 *
 *  - Lo que la CLI publica en el acto (`liveEffort`) manda: es de ahora.
 *  - Si no, el ultimo evento que trae esfuerzo, **si es de este proceso**
 *    (`at` desde `launchedAt`). Uno anterior no dice nada del de ahora, y no se
 *    sigue buscando mas atras: lo de antes es todavia mas viejo.
 *  - Sin proceso (`launchedAt` null: dormida, terminada, o un servidor que no
 *    lo manda) no hay CLI a la que contradecir, y vale el ultimo del archivo.
 *
 * Con null, quien llama cae a lo que dice la configuracion, marcado como
 * provisional hasta la primera respuesta.
 */
export function effortInUse(
  events: readonly { at: number; effort: string | null }[],
  liveEffort: string | null | undefined,
  launchedAt: number | null,
): string | null {
  if (liveEffort !== null && liveEffort !== undefined) return liveEffort;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event === undefined || event.effort === null) continue;
    return launchedAt === null || event.at >= launchedAt ? event.effort : null;
  }
  return null;
}

/**
 * Hito 60 (§4.8.2). El esfuerzo que muestra el combo.
 *
 *  - Lo observado de este proceso (`effortInUse`) manda, como siempre.
 *  - Si todavia no hay, el del arranque: la app lanzo la CLI con `--effort`
 *    (`launchEffort` del descriptor). Sin esto, antes de la primera respuesta
 *    el combo decia "Muy alto" (la configuracion) con la CLI en Maximo.
 *  - Si tampoco, el que anuncia la configuracion de la CLI.
 *
 * Los dos ultimos son provisionales: quien llama lo marca asi mientras no haya
 * nada observado.
 */
export function effortShown(
  observed: string | null,
  launchEffort: string | null | undefined,
  configured: string | null,
): string | null {
  return observed ?? launchEffort ?? configured;
}

/**
 * Hito 61 (§4.8.3). El modelo que muestra el combo, con el mismo orden.
 *
 *  - Lo observado en el archivo de sesion manda, como siempre. Es de la
 *    conversacion y no del proceso: al reanudar, la CLI sigue con el ultimo
 *    modelo que uso, y es el que el archivo dice.
 *  - Si todavia no hay, el del arranque: la app empezo la conversacion con
 *    `--model` (`launchModel` del descriptor, que solo existe en una que
 *    empieza). Sin esto, antes de la primera respuesta el combo diria el de la
 *    configuracion de la CLI con la CLI en otro.
 *  - Si tampoco, el que anuncia la configuracion de la CLI.
 *
 * Los dos ultimos son provisionales, como con el esfuerzo.
 */
export function modelShown(
  observed: string | null,
  launchModel: string | null | undefined,
  configured: string | null,
): string | null {
  return observed ?? launchModel ?? configured;
}

/** El archivo de instrucciones de una CLI, o null si la pestana no tiene. */
export function instructionsFileFor(agent: AgentId | null): string | null {
  return agent === null ? null : AGENT_UI[agent].instructionsFile;
}

/**
 * Los controles de la pestana activa, ya traducidos de las capacidades.
 *
 * `App.tsx` no lee `AgentCapabilities` campo por campo: lee esto. Asi la
 * traduccion es una sola y el chequeo la prueba entera.
 */
export interface AgentControlsView {
  /** El combo de modo, con su ciclo. null: no se dibuja. */
  modeCycle: PermissionCycleCapability | null;
  codexPermissions: boolean;
  /** Opciones del combo de modelo. null: no se dibuja. */
  models: readonly ModelOption[] | null;
  /** Opciones del combo de esfuerzo. null: no se dibuja. */
  efforts: readonly EffortOption[] | null;
  /** El cuadro de escritura acepta imagenes pegadas o soltadas. */
  imagesAllowed: boolean;
  /** "Volver aqui" en los mensajes propios. */
  rewind: boolean;
  /** Volver atras deja los archivos como estan: el dialogo ofrece solo la conversacion (hito 64). */
  rewindKeepsFiles: boolean;
  /** "Editar" en la burbuja "enviado" vuelve atras con el menu de la CLI (hito 64). */
  editSentByRewind: boolean;
  /** Las tarjetas de pregunta aceptan clics. */
  questionsAnswerable: boolean;
  /** "Insertar como @ruta" en el arbol de archivos. */
  fileMentions: boolean;
  /** La solapa Planes. */
  plansAvailable: boolean;
  /** De donde saca el medidor la ventana. null: no publica tokens. */
  contextWindowSource: ContextWindowSource | null;
  /** El boton de mandar una nota al agente. */
  noteSendable: boolean;
  /**
   * Hito 63 (§6.6.1): la nota sale cuando la pantalla de la CLI se ve lista, y
   * lo que pregunte al arrancar lo contesta el usuario en la solapa CLI. El
   * titulo del boton lo dice.
   */
  noteSendsWhenScreenReady: boolean;
  /** "Forzar envio ahora" en los mensajes en cola (hito 45). */
  forceSend: boolean;
  /** "Editar" en los mensajes en cola, y la flecha arriba en el cuadro vacio (§6.35.1). */
  editQueue: boolean;
  /** El reloj del cuadro: programar un mensaje (hito 51). Ademas hace falta encenderlo en Ajustes. */
  scheduledSend: boolean;
  /** Encolar texto en Codex sin redirigir el turno en curso. */
  codexNativeQueue: boolean;
  /** "Pasar a una rama aparte", en la barra del hilo y en Cambios (hito 54). Ademas hace falta un repo de git. */
  moveToWorktree: boolean;
}

export function controlsFor(capabilities: AgentCapabilities, review = false): AgentControlsView {
  /*
    Una pestana de revision (hito 49) arranco en el modo de solo lectura de su
    CLI: es el punto de partida del combo mientras el archivo no diga otro.
  */
  const cycle = capabilities.permissionCycle;
  const launchMode = launchModeFor(capabilities, review);
  return {
    modeCycle: cycle === null || launchMode === null || launchMode === cycle.launchMode ? cycle : { ...cycle, launchMode },
    codexPermissions: capabilities.codexPermissions,
    models: capabilities.models,
    efforts: capabilities.efforts,
    imagesAllowed: capabilities.imagesByPath !== null,
    rewind: capabilities.rewind,
    rewindKeepsFiles: capabilities.rewind && capabilities.rewindKeepsFiles === true,
    editSentByRewind: capabilities.rewind && capabilities.editSentByRewind === true,
    questionsAnswerable: capabilities.questionCards,
    fileMentions: capabilities.fileMentions !== null,
    plansAvailable: capabilities.plans,
    contextWindowSource: capabilities.contextWindowSource,
    // Mandar una nota abre una pestana y espera a que la CLI este lista antes
    // de pegar: sin esa senal, la pestana se abriria para nada. Desde el hito
    // 63, tambien con una pantalla que se sabe leer (`firstMessageSend`).
    noteSendable: capabilities.readySignal || capabilities.firstMessageSend === true,
    noteSendsWhenScreenReady: !capabilities.readySignal && capabilities.firstMessageSend === true,
    forceSend: capabilities.forceSend,
    editQueue: capabilities.editQueue,
    scheduledSend: capabilities.scheduledSend,
    codexNativeQueue: capabilities.codexNativeQueue,
    moveToWorktree: capabilities.moveToWorktree,
  };
}

/**
 * La opcion del combo de modelo que corresponde a lo observado.
 *
 * Se casa igual que siempre (`modelOptionFor`), pero contra la lista que
 * declara la CLI y solo si la opcion esta en ella: un valor que el combo no
 * ofrece dejaria el `select` apuntando a nada. Con la lista de Claude Code es
 * el resultado de siempre; con la de otra CLI (hito 27) casa por sus familias.
 */
export function modelOptionIn(
  models: readonly ModelOption[],
  observed: string | null,
): ModelOption | null {
  const option = modelOptionFor(observed, models);
  if (option === null) return null;
  return models.find((entry) => entry.value === option.value) ?? null;
}

/** Lo que muestra el combo de modo: lo observado, o con que se lanzo la pestana. */
export function shownMode(mode: PermissionMode | null, cycle: PermissionCycleCapability): PermissionMode {
  return mode ?? cycle.launchMode;
}

const MODE_LABEL_KEYS: Readonly<Record<PermissionMode, MessageKey>> = {
  auto: 'mode.auto.label',
  default: 'mode.default.label',
  acceptEdits: 'mode.acceptEdits.label',
  plan: 'mode.plan.label',
  bypassPermissions: 'mode.bypassPermissions.label',
};

const MODE_HINT_KEYS: Readonly<Record<PermissionMode, MessageKey>> = {
  auto: 'mode.auto.hint',
  default: 'mode.default.hint',
  acceptEdits: 'mode.acceptEdits.hint',
  plan: 'mode.plan.hint',
  bypassPermissions: 'mode.bypassPermissions.hint',
};

/** Como se lee cada modo en el combo. La CLI los nombra en ingles. */
export function modeLabel(mode: PermissionMode): string {
  return t(MODE_LABEL_KEYS[mode]);
}

/** Una linea para el titulo del combo: que hace cada modo. */
export function modeHint(mode: PermissionMode): string {
  return t(MODE_HINT_KEYS[mode]);
}

/** Titulo del combo de modo. La tecla la nombra la capacidad. */
export function modeTitle(mode: PermissionMode, cycle: PermissionCycleCapability): string {
  return t('agent.mode.title', { mode: modeLabel(mode), hint: modeHint(mode), key: cycle.keyLabel });
}

/**
 * true si el combo de modo no deja cambiar: la tecla de la CLI aprueba lo
 * pendiente al ciclar (`approvesPendingOnCycle`) y la CLI dice que espera algo.
 * El servidor lo rechaza igual (`planModeChange`); esto lo dice antes.
 */
export function modeChangeBlocked(cycle: PermissionCycleCapability, waitingFor: string | null): boolean {
  return cycle.approvesPendingOnCycle && waitingFor !== null;
}

/**
 * Titulo completo del combo de modo: el motivo si esta apagado (hito 27), o que
 * hace el modo. Sin el estado de la pestana no avisa nada: el servidor mira la
 * pantalla de la CLI antes de cada tecla, y con un menu abierto no escribe
 * (§5.4.2).
 */
export function modeControlTitle(
  mode: PermissionMode,
  cycle: PermissionCycleCapability,
  waitingFor: string | null,
): string {
  return modeChangeBlocked(cycle, waitingFor) ? t('agent.mode.blocked') : modeTitle(mode, cycle);
}

const STATUS_LINE_STATE_KEYS: Readonly<Record<StatusLineState, MessageKey>> = {
  active: 'agent.statusLine.state.active',
  missing: 'agent.statusLine.state.missing',
  'other-command': 'agent.statusLine.state.otherCommand',
  disabled: 'agent.statusLine.state.disabled',
  unreadable: 'agent.statusLine.state.unreadable',
};

/** Lo que dice el dialogo de la status line sobre su estado, en una linea. */
export function statusLineStateText(state: StatusLineState): string {
  return t(STATUS_LINE_STATE_KEYS[state]);
}

/** Por que el dialogo no ofrece fragmento (`StatusLineSetupInfo.fragment` null). */
export function statusLineNoFragmentText(): string {
  return t('agent.statusLine.noFragment');
}

/**
 * El pedido para que un agente de IA pegue la status line por el usuario, o
 * null si no hay fragmento (pedido del usuario el 27-10-2026). La app sigue sin
 * tocar el `settings.json` de la CLI (§2.1): el pedido lo copia y lo pasa el
 * usuario. Lleva el fragmento tal cual y tres cuidados contra lo que un agente
 * romperia por ayudar: el comando sin cambiarle comillas ni barras (de eso
 * depende que corra en Windows, §4.17 y §12.9), no pisar otra status line, y
 * no mostrar ni abrir nada mas de esa carpeta, que guarda la sesion de la CLI.
 */
export function statusLineAgentPrompt(
  info: Pick<StatusLineSetupInfo, 'settingsPath' | 'fragment'>,
  agentLabel: string,
): string | null {
  if (info.fragment === null) return null;
  return t('statusLine.agentPrompt', { agent: agentLabel, path: info.settingsPath, fragment: info.fragment });
}

/**
 * Que ofrece el dialogo para no tener que pegar la linea a mano:
 *
 *  - `ask`: "Pedirle al agente", en una pestana nueva de esa CLI.
 *  - `blocked`: nada que apretar; se explica que su agente no puede tocar el
 *    archivo, y queda copiar el pedido para otro (§12.21).
 *  - null: ya esta configurada, no hay linea posible o no hay donde abrir la
 *    pestana.
 */
export function statusLineAskOffer(
  info: Pick<StatusLineSetupInfo, 'state' | 'fragment' | 'ownAgentBlocked'>,
  canOpenTab: boolean,
): 'ask' | 'blocked' | null {
  if (info.state === 'active' || info.fragment === null) return null;
  if (info.ownAgentBlocked === true) return 'blocked';
  return canOpenTab ? 'ask' : null;
}

/**
 * Las CLIs a las que les falta su status line para programar un mensaje
 * (§6.39): prendidas, con la status line opcional que cambia capacidades
 * (`AgentInfo.statusLine`) sin activar, y que hoy no programan. Ajustes nombra
 * cada una debajo de la casilla encendida, con "Configurar". Antes era una
 * frase fija que nombraba a una CLI tambien a quien no la usa o ya la tiene
 * configurada (pedido del usuario el 27-10-2026).
 */
export function scheduledNeedsStatusLine<
  T extends Pick<AgentInfo, 'id' | 'available' | 'statusLine' | 'capabilities'>,
>(agents: readonly T[], disabled: readonly AgentId[]): T[] {
  return agents.filter(
    (agent) =>
      agent.available &&
      !disabled.includes(agent.id) &&
      agent.statusLine !== null &&
      agent.statusLine.state !== 'active' &&
      !agent.capabilities.scheduledSend,
  );
}

/**
 * Las solapas que se ofrecen.
 *
 * Solo Planes depende de la CLI. Memoria no se filtra: la memoria compartida
 * es de la aplicacion y nombra CLIs que ni siquiera tienen adaptador.
 */
export function visiblePanelTabs<T extends { id: string }>(
  tabs: readonly T[],
  plansAvailable: boolean,
  /** Las que el usuario escondio en Ajustes (Hito 41). La CLI no se esconde nunca. */
  hidden: ReadonlySet<string> = new Set(),
): T[] {
  return tabs.filter((tab) => (plansAvailable || tab.id !== 'plans') && (tab.id === 'cli' || !hidden.has(tab.id)));
}

/**
 * La solapa que se muestra.
 *
 * La guardada no se pisa: si la pestana de ahora no tiene planes se muestra la
 * CLI, y al volver a una que si tiene, se vuelve a Planes. Lo mismo con una
 * escondida en Ajustes: se ve la CLI, y al mostrarla de nuevo, vuelve.
 */
export function effectivePanelTab<T extends string>(
  tab: T,
  plansAvailable: boolean,
  hidden: ReadonlySet<string> = new Set(),
): T | 'cli' {
  if (tab === 'plans' && !plansAvailable) return 'cli';
  return tab !== 'cli' && hidden.has(tab) ? 'cli' : tab;
}

/**
 * De que CLI habla el dialogo de atajos.
 *
 * La de la pestana activa; sin pestana, la que se usaria para abrir una; y si
 * no hay ninguna instalada, la primera registrada. Sin ese ultimo respaldo,
 * abrir el dialogo con la CLI ausente perderia la seccion de la terminal, que
 * antes se dibujaba siempre.
 */
export function shortcutsAgent(
  active: AgentId | null,
  agents: readonly AgentInfo[],
  defaultAgent: AgentId | null,
): AgentInfo | null {
  const byId = (id: AgentId | null): AgentInfo | undefined =>
    id === null ? undefined : agents.find((agent) => agent.id === id);
  return byId(active) ?? byId(defaultAgent) ?? agents[0] ?? null;
}

/**
 * Las teclas del cuadro de escritura.
 *
 * `Ctrl+V` nombra la imagen solo si la CLI la recibe: el cuadro de una que no
 * la recibe la rechaza al pegar, y el dialogo no puede prometerla.
 */
export function composerShortcuts(imagesAllowed: boolean): readonly Shortcut[] {
  return [
    { keys: 'Enter', description: t('agent.shortcuts.composer.send') },
    { keys: 'Shift + Enter', description: t('agent.shortcuts.composer.newline') },
    {
      keys: 'Ctrl + V',
      description: imagesAllowed
        ? t('agent.shortcuts.composer.pasteWithImages')
        : t('agent.shortcuts.composer.pasteText'),
    },
    { keys: 'Esc', description: t('agent.shortcuts.interruptCli') },
  ];
}

/** Lo que dice el cuadro cuando se le pega una imagen que la CLI no recibe. */
export function imagesRefusedMessage(): string {
  return t('agent.composer.imagesRefused');
}

/**
 * El limite que el medidor muestra antes de la primera respuesta, o null.
 *
 * Primero lo que declara la configuracion. Si no declara nada, una CLI que
 * escribe la ventana exacta al empezar el turno ya la dijo antes de responder,
 * y ese numero no hay que adivinarlo. Lo mismo la que la publica por su status
 * line (hito 27, B6): la ventana llega exacta antes que los tokens. Con
 * cualquier otra fuente, lo que traiga el uso antes de medir no es un dato
 * publicado y no se muestra.
 *
 * Despues de compactar, la ventana que ya midio la sesion: es la que corrio,
 * y gana a la configuracion igual que con el numero a la vista. Una cota
 * deducida no, porque aca se dibuja sin la marca `+`.
 */
export function meterIdleWindow(
  source: ContextWindowSource | null,
  usage: Pick<ContextUsage, 'contextWindow' | 'compacted'> &
    Partial<Pick<ContextUsage, 'contextWindowEstimated'>>,
  fallbackWindow: number | null,
): number | null {
  if (usage.compacted === true && usage.contextWindow !== null && usage.contextWindowEstimated !== true) {
    return usage.contextWindow;
  }
  return (
    fallbackWindow ??
    (source === 'token-count' || source === 'status-line' ? usage.contextWindow : null)
  );
}

/**
 * true si el medidor ya tiene un numero que mostrar.
 *
 * Con las fuentes que leen el historial, desde la primera respuesta (regla 3
 * del medidor). Con la status line no depende de las respuestas: el numero es
 * lo que la CLI publico, y hasta que lo publica —una conversacion reanudada
 * antes de que corra, o una recien limpiada— no hay nada que medir aunque el
 * hilo tenga mensajes. Dibujar ahi un 0 afirmaria que la ventana esta libre.
 *
 * Y con cualquier fuente, no despues de compactar (§6.37): la ultima peticion
 * medida es de antes, y la cifra que publica la CLI al compactar no cuenta el
 * prompt de sistema ni las herramientas (14,5k contra 73,7k en la respuesta
 * siguiente, medido el 20-10-2026). Hasta la proxima respuesta, sin medir.
 */
export function meterMeasured(
  source: ContextWindowSource | null,
  usage: Pick<ContextUsage, 'assistantMessages' | 'lastRequestTokens' | 'compacted'>,
): boolean {
  if (usage.compacted === true) return false;
  if (source === 'status-line') return usage.lastRequestTokens > 0;
  return usage.assistantMessages > 0;
}

/**
 * true si el medidor de una CLI sin tokens ofrece configurar su status line:
 * la CLI la tiene (`AgentInfo.statusLine`) y no esta activa. Con la status
 * line activa la fuente ya no es null y el medidor mide.
 */
export function meterOffersSetup(
  source: ContextWindowSource | null,
  statusLine: Pick<StatusLineSetupInfo, 'state'> | null,
): boolean {
  return source === null && statusLine !== null && statusLine.state !== 'active';
}

/** Titulo del medidor que ofrece configurar la status line. */
export function meterSetupTitle(state: StatusLineState): string {
  return state === 'other-command'
    ? t('agent.meter.setup.otherCommand')
    : state === 'disabled'
      ? t('agent.meter.setup.disabled')
      : state === 'unreadable'
        ? t('agent.meter.setup.unreadable')
        : t('agent.meter.setup.missing');
}

/**
 * De donde sale el limite que dibuja el medidor, para su titulo, o null si no
 * hace falta decirlo.
 *
 * Una cota deducida de los tokens se dice siempre (regla 4 del medidor). Un
 * limite del catalogo de modelos de la CLI tambien: no es la ventana que la CLI
 * uso, es la que su catalogo dice que tiene ese modelo en ese proveedor.
 */
export function meterWindowOrigin(
  source: ContextWindowSource | null,
  usage: Pick<ContextUsage, 'contextWindow' | 'contextWindowEstimated'>,
): string | null {
  if (usage.contextWindowEstimated) return t('agent.meter.origin.estimated');
  if (source === 'usage-with-catalog' && usage.contextWindow !== null) {
    return t('agent.meter.origin.catalog');
  }
  return null;
}

/**
 * Titulo del medidor antes de la primera respuesta.
 *
 * Con la status line (hito 27) el numero no espera una respuesta sino que la
 * CLI la corra con esta conversacion, y se dice eso. Despues de compactar, que
 * el tamano nuevo llega con la respuesta siguiente.
 */
export function meterIdleDetail(
  instructionsFile: string | null,
  source: ContextWindowSource | null = null,
  compacted = false,
): string {
  if (compacted) return t('agent.meter.idle.compacted');
  if (source === 'status-line') return t('agent.meter.idle.statusLine');
  return instructionsFile === null
    ? t('agent.meter.idle.noFile')
    : t('agent.meter.idle.withFile', { file: instructionsFile });
}

/**
 * Titulo del punto de una pestana con proceso que no esta ni trabajando ni esperando.
 *
 * `statusLine`: la de la CLI de la pestana, si tiene una opcional (hito 27).
 * Ahi `unknown` no es que la CLI no publique nada: publica solo con la status
 * line, o todavia no publico nada de esta conversacion.
 */
export function restingDotTitle(
  activity: TerminalActivity | undefined,
  statusLine: Pick<StatusLineSetupInfo, 'state'> | null = null,
): string {
  if (activity === 'idle') return t('agent.dot.idle');
  if (activity === 'unknown') {
    if (statusLine === null) return t('agent.dot.noStatus');
    return statusLine.state === 'active' ? t('agent.dot.statusLinePending') : t('agent.dot.statusLineOnly');
  }
  return t('agent.dot.open');
}

/**
 * true si una sesion del historial se puede retomar desde la barra.
 *
 * Antes del `hello` no se sabe nada y vale lo de siempre: arrancar con la
 * barra apagada hasta conectar seria un parpadeo.
 */
export function sessionResumable(agents: readonly AgentInfo[], agent: AgentId): boolean {
  if (agents.length === 0) return true;
  return agents.some(
    (info) => info.id === agent && info.available && info.capabilities.resume,
  );
}

/** Titulo del boton de mandar una nota al agente. */
export function noteSendTitle(
  sendable: boolean,
  targetCwd: string | null,
  empty: boolean,
  whenScreenReady = false,
): string {
  if (!sendable) return targetCwd === null ? t('agent.note.needsTab') : t('agent.note.noReadySignal');
  if (empty) return t('agent.note.empty');
  // Hito 63: lo que la CLI pregunte al arrancar lo contesta el usuario, y la nota sale despues.
  return whenScreenReady ? t('agent.note.sendWhenReady', { cwd: targetCwd ?? '' }) : t('agent.note.send', { cwd: targetCwd ?? '' });
}

/**
 * Titulo del boton "Al cuadro" de una nota (hito 50, §6.6.2): a que pestana va, o
 * por que no se puede todavia. `ready`: el navegador ya tiene sus imagenes.
 */
export function noteToComposerTitle(
  targetTab: string | null,
  empty: boolean,
  ready: boolean,
): string {
  if (targetTab === null) return t('notes.toComposer.needsTab');
  if (empty) return t('agent.note.empty');
  if (!ready) return t('notes.toComposer.loading');
  return t('notes.toComposer.title', { tab: targetTab });
}

// ---------------------------------------------------------------------------
// Elegir CLI: el boton partido, el menu y las insignias (hito 25)
// ---------------------------------------------------------------------------
//
// Todo esto se dibuja solo con mas de una CLI disponible (`offerAgentChoice`).
// Con una sola, los botones son los de siempre y abren sin nombrar ninguna: la
// decide el servidor, igual que antes.

/**
 * La CLI de la **ultima** pestana de agente de ese proyecto, o null.
 *
 * La misma regla que `resolveAgentForOpen` del servidor, que es la que usa
 * `Alt+T`: el proyecto se compara por clave normalizada, con la plataforma del
 * servidor, y las consolas no cuentan. Que el boton diga la misma CLI que va a
 * abrir el atajo es lo que hace que los dos no se contradigan.
 */
export function lastAgentFor(
  terminals: readonly Pick<TerminalDescriptor, 'kind' | 'agent' | 'cwd'>[],
  cwd: string,
  platform: string,
): AgentId | null {
  const key = normalizeCwdKey(cwd, platform);
  let found: AgentId | null = null;
  for (const terminal of terminals) {
    if (terminal.kind !== 'agent' || terminal.agent === null) continue;
    if (normalizeCwdKey(terminal.cwd, platform) === key) found = terminal.agent;
  }
  return found;
}

/**
 * La primera candidata que esta instalada, o la primera instalada si ninguna.
 *
 * Una pestana puede ser de una CLI que ya no esta —se desinstalo con la app
 * abierta—, y ofrecer abrir con esa es ofrecer un error.
 */
export function firstAvailableAgent(
  candidates: readonly (AgentId | null)[],
  agents: readonly AgentInfo[],
): AgentId | null {
  const available = agents.filter((agent) => agent.available);
  for (const candidate of candidates) {
    if (candidate !== null && available.some((agent) => agent.id === candidate)) return candidate;
  }
  return available[0]?.id ?? null;
}

/**
 * La CLI de la sesion mas reciente, o null sin sesiones.
 *
 * Las de una fuente importada no cuentan: no hay CLI con que abrir el `+` por
 * ellas, y un proyecto donde lo ultimo es un rescate sigue abriendo con la CLI
 * de la sesion nativa anterior.
 */
export function latestSessionAgent(
  sessions: readonly Pick<SessionSummary, 'agent' | 'updatedAt'>[],
): AgentId | null {
  let latest: { agent: AgentId; updatedAt: number } | null = null;
  for (const session of sessions) {
    const agent = session.agent;
    if (!isAgentId(agent)) continue;
    if (latest === null || session.updatedAt > latest.updatedAt) latest = { agent, updatedAt: session.updatedAt };
  }
  return latest?.agent ?? null;
}

/**
 * Con que CLI abre el `+` de la barra de pestanas, y cual resalta su menu.
 *
 * La del ultimo trabajo en ese proyecto, o la de por defecto: la regla de
 * `Alt+T`. El boton partido existe para que quien trabaja siempre con la misma
 * no pague un clic mas por tener otra instalada (M6).
 */
export function tabBarAgent(
  terminals: readonly Pick<TerminalDescriptor, 'kind' | 'agent' | 'cwd'>[],
  cwd: string,
  platform: string,
  agents: readonly AgentInfo[],
  defaultAgent: AgentId | null,
): AgentId | null {
  return firstAvailableAgent([lastAgentFor(terminals, cwd, platform), defaultAgent], agents);
}

/**
 * Con que CLI abre el `+` de un proyecto de la barra lateral.
 *
 * Como el de la barra de pestanas, pero antes de la de por defecto mira el
 * historial del proyecto: sin pestanas abiertas ahi, la sesion mas reciente
 * dice con que CLI se trabajo por ultima vez.
 */
export function projectAgent(
  terminals: readonly Pick<TerminalDescriptor, 'kind' | 'agent' | 'cwd'>[],
  project: { cwd: string; sessions: readonly Pick<SessionSummary, 'agent' | 'updatedAt'>[] },
  platform: string,
  agents: readonly AgentInfo[],
  defaultAgent: AgentId | null,
): AgentId | null {
  return firstAvailableAgent(
    [lastAgentFor(terminals, project.cwd, platform), latestSessionAgent(project.sessions), defaultAgent],
    agents,
  );
}

/** Lo que ofrece el menu: las instaladas, en el orden en que se registraron. */
export function menuAgents(agents: readonly AgentInfo[]): AgentInfo[] {
  return agents.filter((agent) => agent.available);
}

/** Donde arranca el resaltado del menu: la preelegida, o la primera. */
export function menuStartIndex(items: readonly AgentInfo[], preselected: AgentId | null): number {
  const index = items.findIndex((agent) => agent.id === preselected);
  return index === -1 ? 0 : index;
}

/** Mover el resaltado con las flechas. Da la vuelta en los dos extremos. */
export function menuStep(index: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return (((index + delta) % count) + count) % count;
}

/**
 * Donde se dibuja el menu: debajo del boton, alineado a su borde izquierdo.
 *
 * Si abajo no entra, arriba; si por la derecha se sale, se corre hacia adentro.
 * Nunca por fuera de la ventana: un menu cortado esconde justo la opcion que
 * uno viene a elegir.
 */
export function menuPlacement(
  anchor: { left: number; top: number; bottom: number },
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 4,
): { left: number; top: number } {
  const below = anchor.bottom + 2;
  const above = anchor.top - 2 - menu.height;
  const top =
    below + menu.height + margin <= viewport.height || above < margin
      ? Math.max(margin, Math.min(below, viewport.height - menu.height - margin))
      : above;
  const left = Math.max(margin, Math.min(anchor.left, viewport.width - menu.width - margin));
  return { left, top };
}

/** Lo unico que el menu usa de un nodo del DOM para decidir si un scroll lo cierra. */
export interface MenuScrollNode {
  contains(other: unknown): boolean;
}

/**
 * Si un scroll cierra el menu: solo el de algo que puede mover el boton que lo
 * abrio —el documento o un ancestro suyo—, y nunca el del propio menu.
 *
 * Hito 29, medido en la prueba en vivo: con texto largo en el filtro de la
 * barra, el clic en `↪` de una fila le saca el foco al campo, Chrome devuelve su
 * scroll horizontal a cero y ese scroll cerraba el menu recien abierto. El
 * primer clic no hacia nada. El scroll interno de un campo de texto no mueve
 * nada de lo que hay alrededor. Un destino desconocido cierra, como antes.
 */
export function scrollClosesMenu(
  scrolled: unknown,
  anchor: unknown,
  menu: MenuScrollNode | null,
): boolean {
  const node = scrolled as Partial<MenuScrollNode> | null;
  if (node === null || typeof node !== 'object' || typeof node.contains !== 'function') return true;
  if (menu !== null && menu.contains(scrolled)) return false;
  return node.contains(anchor);
}

// ---------------------------------------------------------------------------
// Continuar en otra CLI (hito 29)
// ---------------------------------------------------------------------------

/**
 * Con que CLIs se puede continuar una conversacion: las instaladas salvo la de
 * origen, en orden de registro.
 *
 * `[]` —y entonces no se dibuja ningun `↪`— si no hay mas de una instalada
 * (D21): quien usa una sola CLI no ve nada nuevo. Tambien con una sesion
 * `partial`: el rescate del IDE (hito 28) no trae ningun mensaje, y el servidor
 * la rechazaria igual con "no tiene mensajes que continuar" (B9).
 *
 * La fila que no se puede reanudar con un clic (`sameCliToo`, ver
 * `rowContinuation`) ofrece todas las instaladas, tambien la de origen y aunque
 * sea la unica: la de una rama aparte quitada, porque reanudarla desde su fila
 * la abre en la rama y seguirla en la carpeta principal no tenia otro camino
 * (23-10-2026); y desde el hito 56 la de un proyecto que se movio de carpeta y
 * la que solo queda en la copia, que su CLI ya no tiene.
 */
export function continueTargets(
  agents: readonly AgentInfo[],
  source: SessionAgentId | null,
  partial = false,
  sameCliToo = false,
): AgentInfo[] {
  if (source === null || partial) return [];
  if (sameCliToo) return menuAgents(agents);
  if (!shouldOfferAgentChoice(agents)) return [];
  return menuAgents(agents).filter((agent) => agent.id !== source);
}

/**
 * Titulo del `↪`, en la fila y en el medidor. El de una rama quitada o de un
 * proyecto movido dice adonde va (el movido gana: es la carpeta nueva), y el de
 * una fila que solo esta en la copia, que abre una sesion nueva.
 */
export function continueButtonTitle(branchGone = false, moved = false, copy = false): string {
  if (moved) return t('agent.continue.titleMoved');
  if (branchGone) return t('agent.continue.titleMain');
  if (copy) return t('agent.continue.titleCopy');
  return t('agent.continue.title');
}

/** Como se continua una fila de la barra (`rowContinuation`). */
export interface RowContinuation {
  /** Se ofrece tambien la CLI de la conversacion (`continueTargets`). */
  sameCliToo: boolean;
  /** El titulo del `↪` de esa fila. */
  title: string;
}

/**
 * Hito 56. Una fila que no se retoma con un clic se continua en una sesion
 * nueva, y entonces la CLI de origen tambien es un destino: la de una rama
 * quitada, la de un proyecto que se movio de carpeta (`relocated`) y la que solo
 * queda en la copia propia. Una nativa en su carpeta se reanuda desde su fila.
 */
export function rowContinuation(session: Pick<SessionSummary, 'storage' | 'relocated' | 'worktree'>): RowContinuation {
  const branchGone = session.worktree !== null && !session.worktree.exists;
  const moved = session.relocated === true;
  const copy = session.storage === 'vault';
  return { sameCliToo: branchGone || moved || copy, title: continueButtonTitle(branchGone, moved, copy) };
}

/**
 * Hito 62. Lo que hace cada CLI del menu `↪` en la fila de una rama quitada:
 * la de la conversacion la retoma entera en la carpeta principal, si la rama
 * la creo la app en esta PC (`returnable`) y esa CLI sabe pasarla de carpeta
 * (`moveToWorktree`); las demas siguen con un resumen. null en cualquier otra
 * fila, y el menu no dice nada: el mismo criterio que `continueSession`.
 */
export function continueNoteOf(
  session: Pick<SessionSummary, 'agent' | 'storage' | 'relocated' | 'worktree'>,
  agents: readonly AgentInfo[],
): ((agent: AgentId) => string) | null {
  const worktree = session.worktree;
  if (worktree === null || worktree.exists || !worktree.returnable) return null;
  if (session.relocated === true || session.storage === 'vault') return null;
  const own = agents.find((agent) => agent.id === session.agent);
  if (own === undefined || !own.capabilities.moveToWorktree) return null;
  return (agent) => (agent === session.agent ? t('agent.continue.whole') : t('agent.continue.summary'));
}

/**
 * Hito 56. Por que el `↪` de una fila esta apagado, o null: el proyecto no
 * tiene su carpeta en disco, y ahi no se abre ninguna sesion. Se dice que hay
 * que ubicarla, en vez de dejar que termine en "el directorio no existe". Sin
 * `cwd` no hay carpeta que ubicar: lo dice el servidor.
 */
export function rowContinueBlockedReason(project: Pick<ProjectSummary, 'cwd' | 'cwdExists'>): string | null {
  return project.cwdExists || project.cwd.length === 0 ? null : t('continue.locateFirst');
}

/**
 * Por que el boton de continuar del hilo esta apagado, o null si no lo esta.
 *
 * `hasMessages` es si el hilo de la pestana tiene algun evento (R29-5): una
 * pestana nueva de Claude Code tiene id desde el lanzamiento, pero su archivo no
 * existe hasta el primer mensaje, y el servidor contestaba que la conversacion
 * no esta en el historial.
 */
export function continueBlockedReason(sessionId: string, discovering: boolean, hasMessages: boolean): string | null {
  if (discovering) return t('agent.continue.discovering');
  if (sessionId.length === 0) return t('agent.continue.noConversation');
  if (!hasMessages) return t('agent.continue.noMessages');
  return null;
}

/**
 * El aviso encima del cuadro de una pestana que continua otra conversacion.
 * Dice lo que se pierde: el agente no tiene el contexto de la otra CLI, tiene un
 * recorte (D16).
 */
export function handoffNoticeText(
  label: string,
  includedTurns: number,
  totalTurns: number,
  totalTurnsIsMinimum: boolean,
): string {
  const turns =
    includedTurns >= totalTurns && !totalTurnsIsMinimum
      ? totalTurns === 1
        ? t('agent.handoff.turns.single')
        : t('agent.handoff.turns.all', { count: totalTurns })
      : includedTurns === 1
        ? totalTurnsIsMinimum
          ? t('agent.handoff.turns.lastOneOfMore', { total: totalTurns })
          : t('agent.handoff.turns.lastOne', { total: totalTurns })
        : totalTurnsIsMinimum
          ? t('agent.handoff.turns.lastManyOfMore', { count: totalTurns, included: includedTurns })
          : t('agent.handoff.turns.lastMany', { count: totalTurns, included: includedTurns });
  return t('agent.handoff.notice', { label, turns });
}

/** Cuanto del titulo entra en la etiqueta de la pestana de una continuacion. */
const CONTINUATION_TITLE_CHARS = 40;

/**
 * La etiqueta de la pestana que continua una conversacion (D12), en el idioma de
 * la app: `Continuación: <titulo>`, con el titulo cortado como lo cortaba el
 * servidor, o solo `Continuación` si no hay titulo.
 */
export function continuationTabLabel(title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim();
  const chars = [...clean];
  const cut =
    chars.length > CONTINUATION_TITLE_CHARS
      ? `${chars.slice(0, CONTINUATION_TITLE_CHARS).join('').trimEnd()}…`
      : clean;
  return cut.length > 0 ? t('agent.handoff.tabLabel', { title: cut }) : t('agent.handoff.tabLabelNoTitle');
}

/** Lo que agrega el aviso mientras el servidor manda la continuacion sola. */
export function handoffSendingText(): string {
  return t('agent.handoff.sending');
}

/**
 * El aviso encima del cuadro cuando vuelve un mensaje que la CLI no llego a
 * entregar (hito 43): se mando con el agente trabajando, quedo en cola, y la
 * interrupcion llego antes. La CLI lo habia devuelto a su propio editor; la app
 * lo saco de ahi y lo trae de vuelta, sin mandar.
 */
export function queueReturnedText(label: string | null): string {
  return label === null ? t('agent.queueReturned.noLabel') : t('agent.queueReturned.withLabel', { label });
}

/**
 * El aviso de un mensaje que se detuvo antes de que el agente hiciera nada: la
 * CLI lo deshizo y volvio al cuadro (hito 44, §4.16).
 */
export function stoppedEarlyText(): string {
  return t('agent.stoppedEarly');
}

/** Lo que agrega el aviso cuando la continuacion no se mando sola y quedo en el cuadro. */
export function handoffPrefillText(reason: 'no-delivery' | 'not-ready' | 'send-failed'): string {
  switch (reason) {
    case 'no-delivery':
      return t('agent.handoff.prefill.noDelivery');
    case 'not-ready':
      return t('agent.handoff.prefill.notReady');
    case 'send-failed':
      return t('agent.handoff.prefill.sendFailed');
  }
}

/**
 * Como queda el borrador de una pestana cuando llega un texto prellenado: el
 * texto solo si estaba vacio; si no, antes de lo escrito y separado por una
 * linea en blanco. Nunca se pisa lo que el usuario escribio. Un texto que
 * termina en una linea en blanco la conserva: es para seguir escribiendo debajo,
 * y lo que llega despues va ahi (26-12-2026): el aviso de que la conversacion
 * volvio a la carpeta principal y despues un pedido, y no al reves.
 */
export function mergePrefill(draft: string, prefill: string): string {
  if (draft.trim().length === 0) return prefill;
  if (/\n[ \t]*\n[ \t]*$/.test(draft)) return `${draft.trimEnd()}\n\n${prefill}`;
  return `${prefill.trimEnd()}\n\n${draft}`;
}

/**
 * Si las pestanas llevan la insignia de su CLI: con mas de una para elegir y
 * pestanas abiertas de mas de una (15-12-2026, pedido del usuario). Con todas
 * de la misma CLI, la insignia dice lo mismo en cada una y le quita al titulo
 * el poco ancho de una pestana encogida. Las consolas no cuentan.
 */
export function tabBadgesShown(
  offerAgentChoice: boolean,
  terminals: readonly Pick<TerminalDescriptor, 'agent'>[],
): boolean {
  if (!offerAgentChoice) return false;
  const first = terminals.find((terminal) => terminal.agent !== null)?.agent ?? null;
  return first !== null && terminals.some((terminal) => terminal.agent !== null && terminal.agent !== first);
}

/** La insignia de una pestana: solo si las pestanas la llevan (`tabBadgesShown`), y si la pestana tiene CLI. */
export function tabBadgeVisible(badgesShown: boolean, agent: AgentId | null): boolean {
  return badgesShown && agent !== null;
}

/** Lo que muestra una fila de sesion de la barra lateral sobre su CLI. */
export interface SessionAgentView {
  /** Dibujar la insignia con la CLI. */
  badge: boolean;
  /** Titulo de la fila cuando su CLI no esta instalada, o null. */
  unavailableTitle: string | null;
}

/**
 * La insignia y el aviso de una fila de sesion.
 *
 * Con mas de una CLI disponible, todas llevan insignia. Con una sola, solo las
 * de una CLI que no esta: son las que no se abren, y sin la insignia no se
 * sabe por que. Sin **ninguna** instalada no se marca nada fila por fila: la
 * barra entera esta apagada y el cartel de arriba ya lo explica, que es lo que
 * se veia antes de que hubiera dos.
 *
 * Una fila de una fuente importada (hito 28) lleva insignia siempre, tambien
 * con una sola CLI: sin ella se confundiria con una sesion de esa CLI. Y
 * nunca el aviso de "no esta instalada": no hay nada que instalar.
 */
export function sessionAgentView(
  agent: SessionAgentId,
  agents: readonly AgentInfo[],
  offerAgentChoice: boolean,
): SessionAgentView {
  if (!isAgentId(agent)) return { badge: true, unavailableTitle: null };
  const info = agents.find((entry) => entry.id === agent);
  const anyAvailable = agents.some((entry) => entry.available);
  const missing = info !== undefined && !info.available && anyAvailable;
  return {
    badge: offerAgentChoice || missing,
    unavailableTitle: missing ? t('agent.session.cliMissing', { label: info.label }) : null,
  };
}

/**
 * true si la pestana todavia no sabe su sesion y la va a ganar con el primer
 * mensaje: una CLI que pone el id ella misma. Con una que lo fija al lanzar,
 * una pestana sin sesion no espera nada.
 */
export function discoveringSession(
  agent: AgentId | null,
  sessionId: string,
  capabilities: AgentCapabilities,
): boolean {
  return agent !== null && sessionId === '' && !capabilities.sessionIdAtLaunch;
}

/**
 * Lo que dice el hilo de una conversacion que existe pero no dejo nada legible
 * que seguir (`ConversationState 'no-transcript'`, hito 27): una version vieja
 * de la CLI que guardaba el historial vacio. Se lista y se puede reanudar.
 */
export function noTranscriptText(): string {
  return t('agent.thread.noTranscript');
}

/** La linea que la vista vacia agrega mientras la sesion no aparece. */
export function discoveringHint(): string {
  return t('agent.thread.discovering');
}

/**
 * Por que el cuadro de escritura no deja mandar, o null si deja.
 *
 * Una pestana cuyo estado no se ve puede tener un menu de aprobacion abierto
 * sin que la app lo sepa, y lo unico que se ve es una llamada a herramienta
 * sin resultado. Un mensaje mandado ahi llega como teclas al menu: el Enter
 * final aprueba. El servidor lo rechaza igual; esto lo dice antes (A1).
 *
 * "No se ve" es por pestana (`blindToApprovals`, R27-1): `activity` es la de
 * la pestana; sin ella cuenta solo la capacidad, como antes.
 *
 * Solo con la CLI viva: sin proceso el cuadro ya esta apagado por otra razon.
 */
export function openToolCallNotice(
  capabilities: AgentCapabilities,
  openToolCall: boolean,
  label: string | null,
  alive: boolean,
  activity: TerminalActivity | null = null,
): string | null {
  if (!alive || !blindToApprovals(capabilities, activity) || !openToolCall) return null;
  return label === null ? t('agent.openTool.noLabel') : t('agent.openTool.withLabel', { label });
}

/**
 * Lo que dice la barra de "esperando una respuesta": el permiso se nombra, el
 * resto se agrupa. Una sola copia para la barra y para el cuadro que se apaga
 * por ella (`pendingApprovalNotice`).
 */
export function waitingBarText(waitingFor: string, questionsAnswerable = false): string {
  if (waitingFor === 'permission prompt') return t('agent.waiting.permission');
  /*
    Hito 29 (B6): una CLI que publica que espera la respuesta a una pregunta
    —`'question'`— y cuyas tarjetas se contestan desde el hilo. Ahi la barra no
    manda a la solapa CLI: la tarjeta con los botones esta arriba. Ninguna CLI
    de hoy publica esa etiqueta, y con cualquier otra el texto es el de siempre.
  */
  if (waitingFor === 'question' && questionsAnswerable) return t('agent.waiting.question');
  return t('agent.waiting.answer');
}

/**
 * La barra de "el servidor de la CLI se cerro" (hito 29, M2), y la de la CLI
 * que no pudo validar la cuenta al abrir (§12.21): las dos se curan relanzando.
 *
 * Medido con OpenCode: si su `serve` muere, el TUI enganchado no termina y la
 * pestana queda viva, `offline` y muda. La barra lo dice y ofrece relanzar,
 * que es el mismo `terminal.wake`: con la CLI viva y ese motivo, el servidor
 * termina el TUI, relanza el `serve` y vuelve a enganchar la sesion.
 *
 *  - `offer`: hay un motivo y la CLI sigue viva. Con la CLI terminada la
 *    barra de siempre ya ofrece abrirla.
 *  - `relaunching`: se pidio relanzar y todavia no termino. Gana a todo: en el
 *    medio el TUI viejo sale, y sin esto la barra de "La CLI se cerro (codigo
 *    1)" apareceria justo despues del clic.
 */
export type ServerClosedBarState = 'offer' | 'relaunching';

export function serverClosedBarState(input: {
  offlineReason: TerminalOfflineReason | null;
  alive: boolean;
  relaunching: boolean;
}): ServerClosedBarState | null {
  if (input.relaunching) return 'relaunching';
  return input.offlineReason !== null && input.alive ? 'offer' : null;
}

/** Lo que dice la barra, segun el motivo, y el cuadro que se apaga por ella. */
export function serverClosedBarText(label: string | null, reason: TerminalOfflineReason | null = null): string {
  if (reason === 'account-check-failed') {
    return label === null ? t('agent.accountCheckFailed.noLabel') : t('agent.accountCheckFailed.withLabel', { label });
  }
  return label === null ? t('agent.serverClosed.noLabel') : t('agent.serverClosed.withLabel', { label });
}

export function serverClosedRelaunchText(): string {
  return t('agent.serverClosed.relaunch');
}

export function serverClosedRelaunchingText(): string {
  return t('agent.serverClosed.relaunching');
}

/**
 * Por donde va cada relanzamiento: `waiting-exit` hasta que la lista de
 * pestanas diga que el TUI viejo termino, `exited` hasta que diga que el nuevo
 * esta vivo.
 */
export type RelaunchPhase = 'waiting-exit' | 'exited';

/**
 * Avanza los relanzamientos con una lista de pestanas nueva. `finished` son los
 * que ya no esperan nada: el TUI nuevo vive, o la pestana ya no esta. Uno que
 * todavia no vio salir al viejo no termina aunque la pestana diga "viva": esa es
 * la del TUI viejo.
 */
export function advanceRelaunches(
  phases: ReadonlyMap<TerminalId, RelaunchPhase>,
  terminals: readonly Pick<TerminalDescriptor, 'terminalId' | 'alive'>[],
): { phases: Map<TerminalId, RelaunchPhase>; finished: TerminalId[] } {
  const next = new Map<TerminalId, RelaunchPhase>();
  const finished: TerminalId[] = [];
  for (const [terminalId, phase] of phases) {
    const found = terminals.find((terminal) => terminal.terminalId === terminalId);
    if (found === undefined || (found.alive && phase === 'exited')) {
      finished.push(terminalId);
    } else {
      next.set(terminalId, found.alive ? phase : 'exited');
    }
  }
  return { phases: next, finished };
}

/**
 * Por que el cuadro no deja mandar mientras la CLI espera, o null si deja.
 *
 * Con dos clases de CLI, y con ninguna otra:
 *
 *  - La que tiene una confirmacion abierta que aprueba lo que llegue
 *    (`approvesPendingOnCycle`, R27-2): el Enter aparte del mensaje caeria
 *    sobre la opcion resaltada.
 *  - La que declara que su espera bloquea el cuadro (`waitingBlocksSubmit`,
 *    hito 29, D12): un permiso o una pregunta abiertos recibirian el pegado.
 *
 * Es el mismo texto de la barra, que ya esta a la vista; con una pregunta que
 * se contesta en el hilo, la barra lo dice (B6). Con Claude Code las dos
 * capacidades son false y el cuadro sigue como siempre.
 */
export function pendingApprovalNotice(
  capabilities: AgentCapabilities,
  waitingFor: string | null,
  alive: boolean,
): string | null {
  if (!alive || waitingFor === null) return null;
  if (capabilities.permissionCycle?.approvesPendingOnCycle !== true && !capabilities.waitingBlocksSubmit) return null;
  return waitingBarText(waitingFor, capabilities.questionCards);
}

/**
 * Una pestana que se pidio y el servidor todavia no confirmo (hito 31).
 *
 * `terminal.opened` no sale hasta que la pty esta viva: `registry.open` espera
 * a `spawn`, y con OpenCode eso incluye levantar su `serve` —2,6 s medidos en
 * el hito 29 (CLAUDE.md 11.12)—. Hasta entonces la barra no decia nada y el
 * `+` quedaba igual, asi que el segundo clic parecia el primero.
 *
 * Se sigue por `requestId`, que ya es el unico hilo entre el pedido y la
 * respuesta (`pendingOpen`), y por lo tanto es **de la ventana que la pidio**:
 * una pestana que abrio otra ventana aparece cuando aparece, como siempre.
 */
export interface PendingOpen {
  requestId: string;
  cwd: string;
  /** Con que CLI, si se eligio. null: la decide el servidor. */
  agent: AgentId | null;
  /** La etiqueta pedida, si la habia (una continuacion trae la suya). */
  label: string;
  at: number;
}

/**
 * Cuanto se espera antes de soltar una provisional sola.
 *
 * Lo normal es que la suelte el `terminal.opened`, el `error` o la reconexion,
 * que son los tres caminos que ya sueltan "Abriendo…" y "Relanzando…". Esto es
 * la red por si no llega ninguno: 20 s es mas del doble de lo que tarda el peor
 * lanzamiento medido, y deja de ser un estado que se queda para siempre.
 */
export const PENDING_OPEN_TIMEOUT_MS = 20_000;

/** Donde va una provisional en la barra, y que dice. */
export interface PendingTabPlacement {
  pending: PendingOpen;
  /** Indice de la barra **ya construida** donde se inserta. */
  index: number;
  label: string;
}

/**
 * El nombre de la carpeta, que es lo que la barra muestra cuando la pestana no
 * tiene etiqueta propia (`defaultLabel` de `TabBar`). Se repite la regla en vez
 * de importarla porque alla trabaja sobre un `TerminalDescriptor` que aca
 * todavia no existe: eso es justo lo provisional.
 */
export function pendingTabLabel(pending: PendingOpen): string {
  if (pending.label.length > 0) return pending.label;
  const parts = pending.cwd.split(/[\\/]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? pending.cwd;
}

/**
 * Donde cae cada provisional entre las pestanas de verdad.
 *
 * Usa `insertionIndex`, la misma regla con la que el servidor la va a insertar
 * (CLAUDE.md 6.8), asi que la de verdad aparece donde estaba la provisional.
 * Al final de la barra saltaria de lugar al llegar, que es el parpadeo que
 * esto viene a sacar.
 *
 * Los indices se calculan **en orden**, cada uno sobre la lista que dejan las
 * anteriores: dos pestanas pedidas del mismo proyecto caen una detras de otra,
 * no las dos en el mismo sitio.
 */
export function pendingTabPlacements(
  terminals: readonly (Pick<TerminalDescriptor, 'terminalId' | 'kind' | 'cwd'> & Partial<Pick<TerminalDescriptor, 'worktree'>>)[],
  pendings: readonly PendingOpen[],
  platform: string,
): PendingTabPlacement[] {
  // Con su rama aparte (hito 48): una pestana de una rama cuenta en el proyecto de su carpeta principal.
  const order: { terminalId: TerminalId; kind: TerminalKind; cwd: string; worktree?: TerminalDescriptor['worktree'] }[] =
    terminals.map((terminal) => ({
      terminalId: terminal.terminalId,
      kind: terminal.kind,
      cwd: terminal.cwd,
      worktree: terminal.worktree ?? null,
    }));
  const placements: PendingTabPlacement[] = [];

  for (const pending of pendings) {
    const index = insertionIndex(
      order.map((entry) => entry.terminalId),
      (id) => order.find((entry) => entry.terminalId === id),
      { kind: 'agent', cwd: pending.cwd },
      platform,
    );
    placements.push({ pending, index, label: pendingTabLabel(pending) });
    // Una provisional ocupa sitio para la siguiente: sin esto, dos pedidos del
    // mismo proyecto se dibujarian los dos en el mismo indice.
    order.splice(index, 0, {
      terminalId: `pending:${pending.requestId}` as TerminalId,
      kind: 'agent',
      cwd: pending.cwd,
    });
  }

  return placements;
}

/**
 * true si ya hay una pestana pedida para esa carpeta.
 *
 * Es la otra mitad del pedido: que el segundo clic no pueda abrir una segunda
 * pestana "por si el primero no entro". Se mira **por proyecto** y no en toda
 * la barra —abrir en otra carpeta mientras una tarda no tiene por que
 * esperar— con la misma clave normalizada con la que agrupa todo lo demas.
 */
export function openBlockedFor(
  pendings: readonly PendingOpen[],
  cwd: string,
  platform: string,
): boolean {
  const key = normalizeCwdKey(cwd, platform);
  return pendings.some((pending) => normalizeCwdKey(pending.cwd, platform) === key);
}

/** El titulo del `+` mientras esa carpeta tiene una pestana en camino. */
export function openBlockedTitle(): string {
  return t('agent.openBlocked');
}
