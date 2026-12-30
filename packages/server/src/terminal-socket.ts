/**
 * Transporte WebSocket.
 *
 * Ojo con el reparto de responsabilidades: este archivo NO es duenio de las
 * terminales. Solo traduce mensajes y engancha oyentes al registro. Si se cae
 * un socket, lo unico que pasa es que se quitan sus oyentes (CLAUDE.md 3.0).
 */

import type { IncomingMessage, Server as HttpServer } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  PROTOCOL_VERSION,
  CODEX_QUEUE_MAX_TEXT_LENGTH,
  REMOTE_REVOKED_CLOSE_CODE,
  ServerTextError,
  WS_PATH,
  encodeServerMessage,
  codexPermissionCommand,
  isAgentId,
  isEmptyComposerDraft,
  isHtmlPath,
  launchModeFor,
  tabStartsReadOnly,
  parseClientMessage,
  relativeUnder,
  sameComposerDraft,
  serverText,
  type AgentDefaults,
  type AppSettingsStatus,
  type ContextUsage,
  type CodexPermissionState,
  type CodexPermissionBlockReason,
  type PermissionMode,
  type ConversationEvent,
  type NamedPathsOfEvent,
  type ConversationQuestionPart,
  type ConversationState,
  type ConversationSubagent,
  type GitStatus,
  type ImageReferenceStyle,
  type IndexStatus,
  type MemoryStatus,
  type ProjectRoot,
  type ProjectSummary,
  type QueuedPrompt,
  type ServerErrorCode,
  type ServerErrorMessage,
  type ServerMessage,
  type ServerText,
  type SessionPlan,
  type TerminalActivity,
  type TerminalDescriptor,
  type TerminalOfflineReason,
  type TerminalId,
  type VoiceHangUpWait,
} from '@agent-workbench/shared';
import type {
  AgentAdapter,
  AgentInput,
  PartsUpdate,
  QueueEditFailure,
  QueueEditOutcome,
  RewindDriver,
  RewindOutcome,
} from './agents/adapter.js';
import type { AgentRegistry } from './agents/registry.js';
import type { ArchivedSessions } from './archived-sessions.js';
import { DirectoryPickerError, DirectoryPickers } from './directory-picker.js';
import type { RewindTarget } from './rewind-target.js';
import { MemoryBridgeError } from './memory-bridge.js';
import { UnknownTerminalError, type MemoryHub } from './memory-hub.js';
import { NotesError, type NotesStore } from './notes-store.js';
import { PlanLimitsBoard } from './plan-limits-board.js';
import { DraftTabs, draftEntriesOf, draftOwnerOf, submitClearsDraft, type DraftStore } from './draft-store.js';
import type { ConversationHub } from './conversation-hub.js';
import { debugLog } from './debug.js';
import { cliFolders } from './cli-folders.js';
import { docVersions, UNKNOWN_VERSION } from './doc-version.js';
import { existingPaths, fileVersion, listDirectory, locateMedia, readPreview, resolveForFiles, searchFiles } from './file-browser.js';
import { pageFits, pageUrl, type PageGrant } from './html-view.js';
import { HOST_OWNER, deviceOwner, mediaUrl, type MediaPasses } from './media-passes.js';
import { FileWriteError, saveProjectFile } from './file-write.js';
import { readDiff } from './git-repo.js';
import { GlobalSearchSlot } from './global-search.js';
import { deliverWhenReady, prefillReasonFor, type DeliverDeps } from './deliver-when-ready.js';
import { deliverFirstMessage, FIRST_MESSAGE_READY_TIMEOUT_MS, submitFirstMessage } from './first-message-delivery.js';
import { prepareSubmit, runSubmit, type SubmitMessageDeps } from './submit-message.js';
import { codexPermissionComposerScreen } from './agents/codex/ready-screen.js';
import { CliSuggestions } from './cli-suggestions.js';
import { TabFocus } from './tab-focus.js';
import { NarratorState } from './narrator-state.js';
import { HANDOFF_DELIVERY_TIMEOUT_MS, continueSession, readPriorEvents, type ContinueDeps } from './handoff/handoff.js';
import { InvalidPathError, resolveInside } from './path-guard.js';
import { inspectNamedPaths, locateNamed, locateNamedAt } from './named-paths.js';
import { attachmentLine, attachmentReference, textWithAttachments } from './attachments.js';
import {
  PasteFileError,
  PasteImageError,
  PasteStore,
  MAX_FILES_PER_SUBMIT,
  MAX_IMAGES_PER_SUBMIT,
} from './paste-store.js';
import { LIVE_QUESTION_ID_PREFIX } from './live-question.js';
import { MODE_JOIN_WINDOW_MS, cycleToMode, type ModeCycleFailure, type ModeCycleOutcome } from './mode-cycle.js';
import {
  ANSWER_KEY_INTERVAL_MS,
  ANSWER_MENU_CHANGED_TEXT,
  ANSWER_NOT_PENDING_TEXT,
  CLEAR_EDITOR,
  SHIFT_TAB,
  answerFailureText,
  answerKeysRefusal,
  buildAnswerKeys,
  buildForceSendKeys,
  buildInterruptKeys,
  buildSubmissionWrites,
  planModeChange,
  screenShowsDialog,
} from './pty-input.js';
import type { PtyScreen } from './pty-screen.js';
import { QueuedSubmitBook, reclaimQueuedSubmits } from './queued-submits.js';
import type { RepoHub } from './repo-hub.js';
import { revealPath, showInFolder } from './reveal.js';
import type { SessionIndex } from './session-index.js';
import { AppSettingsChangeError, type AppSettingsService } from './app-settings-service.js';
import { MAX_TERMINALS, TerminalOpenError, type OutputListener, type TerminalRegistry } from './terminal-registry.js';
import { chooseHelpAgent, type HelpProject } from './help-project.js';
import { TerminalWriteQueue, type PieceWriter } from './terminal-write-queue.js';
import { NativeVoiceController, type CommandVoice } from './native-voice.js';
import { callIsLive, collectCommandDictation, endCommandDictation, followCall, voiceCommandBlocker } from './voice-command.js';
import {
  HOLD_TIMING,
  cancelHeld,
  followDictation,
  holdsKey,
  takeHeldDictation,
  undoHold,
  watchHold,
  type HeldKey,
  type HeldOutcome,
  type HeldVoiceDictation,
  type HoldIo,
  type HoldVerdict,
} from './voice-dictation.js';
import { VaultError, type VaultService } from './vault/service.js';
import { GitMissingError } from './git-repo.js';
import { WorktreeError, WorktreeInUseError, type WorktreeService } from './worktrees/service.js';
import { remoteRefusal } from './remote-access.js';
import type { RemoteAccessService } from './remote-access-service.js';
import { PendingLocationPreview, ProjectLocationService } from './project-location-service.js';
import { ProjectLocationError, type ProjectLocationStore } from './project-locations.js';
import {
  MessageScheduler,
  SCHEDULED_DELIVERY_TIMEOUT_MS,
  scheduleCreateRefusal,
} from './scheduled-messages/scheduler.js';
import type { ScheduledMessageStore } from './scheduled-messages/store.js';
import type { RunningInstances } from './scheduled-messages/instances.js';
import { deliverScheduled, freenessOf, type ScheduledDeliveryDeps } from './scheduled-messages/delivery.js';
import type { SessionFollower } from './agents/adapter.js';
import { authorizeRequest, type Credential } from './security.js';

/**
 * Cuanto se espera a que arranque la CLI de una pestana recien abierta antes de
 * mandarle una nota.
 *
 * Medido con una pty propia: la CLI se declara `idle` a los 2 o 3 segundos de
 * lanzarse. Quince deja margen para una maquina cargada sin que el usuario se
 * quede mirando un boton que no dice nada.
 */
const NOTE_SEND_TIMEOUT_MS = 15_000;

/**
 * Lo que hace falta para mandarle una nota a la conversacion nueva de una CLI
 * que no avisa cuando esta lista (hito 63, §6.6.1): su pantalla lista y el plazo
 * para ver llegar la conversacion, los de sus mensajes programados.
 */
interface FirstMessageSupport {
  label: string;
  readyScreen(lines: readonly string[]): boolean;
  confirmTimeoutMs: number;
}

/**
 * Pasos de mas por la lista del menu de rewind, sobre los mensajes que ve el
 * hilo: la CLI puede listar alguno que el hilo no muestra (hito 44).
 */
const REWIND_EXTRA_STEPS = 30;

/**
 * Cuanto se espera a que Codex quede libre despues de detenerlo para "Editar"
 * (hito 64). Esc lo detiene en el acto (§10.26); el tope es por si no.
 */
const EDIT_SENT_IDLE_TIMEOUT_MS = 15_000;

/** Cada cuanto se mira si la CLI ya quedo libre. */
const IDLE_POLL_MS = 100;

/** Lo que se le dice al usuario cuando no se pudo sacar la cola (§6.35.1): por que, y donde quedo. */
function queueEditFailureText(reason: QueueEditFailure): ServerText {
  switch (reason) {
    case 'editor-busy':
      return serverText('queueEditBusyEditor');
    case 'no-queue-on-screen':
      return serverText('queueEditNotOnScreen');
    case 'not-restored':
      return serverText('queueEditFailed');
    case 'delivered':
      return serverText('queueEditDelivered');
    case 'not-cleared':
      return serverText('queueEditNotCleared');
    case 'gone':
      return serverText('queueEditNoCli');
  }
}

/** Lo que se le dice al usuario cuando la pestana no llego al modo que pidio (§5.4.2). */
function modeCycleFailureText(reason: ModeCycleFailure, key: string): ServerText {
  switch (reason) {
    case 'menu':
      return serverText('modeMenuOpen');
    case 'unreadable':
      return serverText('modeUnreadable', { key });
    case 'not-offered':
      return serverText('modeNotOffered');
    case 'gone':
      return serverText('terminalGone');
  }
}

/** Lo que se anuncia cuando no hay configuracion que leer. */
const NO_DEFAULTS: AgentDefaults = { model: null, effort: null, contextWindow: null };

/**
 * Como se escribe un envio en una pestana sin CLI conocida: el texto en un solo
 * pegado con el Enter al final, sin imagenes. Es lo que se hacia con cualquier
 * pestana antes de que cada CLI declarara su forma.
 */
const PLAIN_INPUT: AgentInput = {
  imageReference: null,
  pieceGapMs: 0,
  pasteMarkers: true,
  enterSeparately: false,
  interruptPresses: 1,
  transcriptReference: 'quoted-path',
};

export interface TerminalSocketOptions {
  httpServer: HttpServer;
  port: number;
  token: string;
  /** La consola de las nuevas y las CLIs apagadas (`settings.*`, Hito 41, §6.32). */
  appSettings: AppSettingsService;
  registry: TerminalRegistry;
  index: SessionIndex;
  archived: ArchivedSessions;
  notes: NotesStore;
  /** Los borradores del cuadro de escritura, entre arranques (§6.29). */
  drafts: DraftStore;
  conversations: ConversationHub;
  repos: RepoHub;
  /** Memoria compartida del proyecto de cada pestana (`memory.*`). */
  memory: MemoryHub;
  /**
   * Las CLIs registradas. Se anuncian en `hello`, y de la de cada pestana sale
   * lo que esa pestana puede hacer: cada accion que la CLI no declara se
   * rechaza con `agent-unsupported` antes de escribir nada en la pty.
   */
  agents: AgentRegistry;
  defaultCwd: string;
  /** Donde aterrizan las imagenes pegadas. Inyectable para las pruebas. */
  pasteStore?: PasteStore;
  /** La copia propia (`vault.*`, hito 28). */
  vault: VaultService;
  /** El acceso remoto (`remote.*`, hito 37): quien entra, y que se le niega al que entro como equipo. */
  remote: RemoteAccessService;
  /** Las ramas aparte (`worktree.*`, hito 48, §6.38). */
  worktrees: WorktreeService;
  /** A donde se movio la carpeta de cada proyecto en esta PC (`location.*`, hito 56, §13.14), ya cargado. */
  locations: ProjectLocationStore;
  /** Los mensajes programados (`schedule.*`, hito 51, §6.39), ya cargados. */
  scheduled: ScheduledMessageStore;
  /** Cuando terminan de restaurarse las pestanas: recien ahi arranca el reloj de los mensajes programados. */
  restored: Promise<unknown>;
  /** Hito 52: las otras instancias de la app que corren sobre la misma carpeta. Ausente: ninguna. */
  instances?: Pick<RunningInstances, 'othersRunning'>;
  /** Hito 65: los pases de las imagenes y los PDF del visor, que sirve la ruta HTTP. */
  mediaPasses: MediaPasses;
  pagePasses: MediaPasses<PageGrant>;
  /** Hito 66 (§6.41): la carpeta de ayuda, que se anuncia en `hello` y se abre con `help.open`. */
  helpProject: HelpProject;
}

export function attachTerminalSocket(options: TerminalSocketOptions): () => void {
  const {
    httpServer,
    port,
    token,
    appSettings,
    registry,
    index,
    archived,
    notes,
    drafts,
    conversations,
    repos,
    memory,
    agents,
    defaultCwd,
    vault,
    remote,
    worktrees,
    locations,
    scheduled,
    mediaPasses,
    pagePasses,
    helpProject,
  } = options;

  const pasteStore = options.pasteStore ?? new PasteStore();

  /*
    Una fila de escrituras por terminal, compartida por todos los sockets: lo
    que dos ventanas le mandan a la misma pestana tambien se turna. Ver
    `terminal-write-queue.ts`.
  */
  const writeQueue = new TerminalWriteQueue();
  const codexPermissionRequests = new Set<TerminalId>();

  /*
    Lo que el cuadro le mando a cada pestana de una CLI que devuelve a su editor
    los mensajes en cola al interrumpir (hito 43, `queued-submits.ts`). Con las
    demas CLIs no se anota nada.
  */
  const queuedSubmits = new QueuedSubmitBook();
  const codexQueuePending = new Set<TerminalId>();

  // noServer: manejamos el upgrade a mano para no pisarnos con el WebSocket de
  // HMR de Vite, que vive en el mismo servidor HTTP.
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set<WebSocket>();

  const send = (socket: WebSocket, message: ServerMessage): void => {
    if (socket.readyState === socket.OPEN) socket.send(encodeServerMessage(message));
  };

  const broadcast = (message: ServerMessage): void => {
    const payload = encodeServerMessage(message);
    for (const socket of clients) {
      if (socket.readyState === socket.OPEN) socket.send(payload);
    }
  };

  const clearComposerDraft = (terminalId: TerminalId): void => {
    const owner = draftOwnerOf(registry.get(terminalId));
    if (owner === null) return;
    drafts.delete(owner);
    broadcast({ type: 'composer.drafts', drafts: draftEntriesOf(registry.list(), drafts, owner) });
  };

  /**
    Las ventanas que entraron como **equipo remoto** (hito 37), con el id de su
    equipo. Las demas entraron con el token del arranque: son del anfitrion.
  */
  const remoteSockets = new Map<WebSocket, string>();

  /** La ventana que pidio emparejar un telefono: si se cierra, la llave se olvida. */
  let phonePairingOwner: WebSocket | null = null;

  /** Solo a las ventanas del anfitrion: el estado del acceso remoto no se le cuenta a un equipo remoto. */
  const broadcastToHost = (message: ServerMessage): void => {
    const payload = encodeServerMessage(message);
    for (const socket of clients) {
      if (!remoteSockets.has(socket) && socket.readyState === socket.OPEN) socket.send(payload);
    }
  };

  /** A todos menos uno: el que tecleo una nota no necesita el eco. */
  const broadcastExcept = (except: WebSocket, message: ServerMessage): void => {
    const payload = encodeServerMessage(message);
    for (const socket of clients) {
      if (socket !== except && socket.readyState === socket.OPEN) socket.send(payload);
    }
  };

  const sendError = (
    socket: WebSocket,
    code: ServerErrorCode,
    text: ServerText,
    detail?: string,
    requestId?: string,
  ): void => {
    // El texto va como clave y la web arma la frase en su idioma (§6.23).
    const payload: ServerErrorMessage = { type: 'error', code, text };
    if (detail !== undefined) payload.detail = detail;
    if (requestId !== undefined) payload.requestId = requestId;
    send(socket, payload);
  };

  /** Le pone a una respuesta el `requestId` del pedido, si lo trajo. */
  const withRequestId = <T extends ServerMessage & { requestId?: string }>(
    message: T,
    requestId: string | undefined,
  ): T => {
    if (requestId !== undefined) message.requestId = requestId;
    return message;
  };

  /** El adaptador de la CLI de una pestana de agente, o null. */
  const adapterOf = (terminalId: TerminalId): AgentAdapter | null => {
    const descriptor = registry.get(terminalId);
    if (descriptor === null || descriptor.kind !== 'agent' || descriptor.agent === null) return null;
    return agents.get(descriptor.agent)?.adapter ?? null;
  };

  const nativeVoice = new NativeVoiceController({
    capabilityOf: (terminalId) => adapterOf(terminalId)?.capabilities.nativeVoice ?? null,
    isAlive: (terminalId) => {
      const descriptor = registry.get(terminalId);
      return descriptor !== null && descriptor.kind === 'agent' && descriptor.alive && !descriptor.sleeping;
    },
    write: (terminalId, data) => registry.write(terminalId, data),
    onHoldCancelled: (terminalId, owner, held) => void cancelHeldKey(terminalId, owner, held),
    followCommand: (terminalId, voice) => followCommandVoice(terminalId, voice),
  });

  /*
    Hito 53 (§5.3.2): la sugerencia que la CLI dibuja en gris en su caja, para el
    cuadro. Se mira la pantalla de la pestana mientras esta libre.
  */
  const suggestions = new CliSuggestions({
    readerOf: (terminalId) => adapterOf(terminalId)?.promptSuggestion ?? null,
    openScreen: (terminalId) => registry.watchScreen(terminalId),
    publish: (terminalId, text) => broadcast({ type: 'composer.suggestion', terminalId, text }),
  });
  /*
    Y el foco que se le reporta a esa CLI: el de la pestana, que cada ventana
    dice con `terminal.attention`. Sin foco, Claude Code no pide la sugerencia.
  */
  const tabFocus = new TabFocus({
    appliesTo: (terminalId) => adapterOf(terminalId)?.focusByTab === true,
    write: (terminalId, data) => registry.write(terminalId, data),
  });

  // Hito 57 (§6.40): la pestana narrada, una sola en toda la app.
  const narrator = new NarratorState();

  /**
   * Como nombra imagenes la CLI de una pestana, o null despues de avisar por
   * que no se pueden mandar.
   *
   * Se pregunta **antes** de guardar nada en disco: una imagen que la CLI no va
   * a recibir no tiene por que dejar un temporal.
   */
  const imageStyleFor = (
    socket: WebSocket,
    terminalId: TerminalId,
    unsupported: ServerText,
  ): ImageReferenceStyle | null => {
    if (registry.get(terminalId) === null) {
      sendError(socket, 'unknown-terminal', serverText('terminalGone'));
      return null;
    }
    const style = adapterOf(terminalId)?.input.imageReference ?? null;
    if (style === null) sendError(socket, 'agent-unsupported', unsupported);
    return style;
  };

  /** Como se le escribe un envio a la CLI de una pestana. */
  const inputOf = (terminalId: TerminalId): AgentInput => adapterOf(terminalId)?.input ?? PLAIN_INPUT;

  const terminalListMessage = (): ServerMessage => ({
    type: 'terminal.list',
    terminals: registry.list(),
    order: registry.getOrder(),
  });

  /** La lista de CLIs fuera del `hello`: lo que anuncia una puede cambiar con el servidor andando. */
  const agentsMessage = (): ServerMessage => ({
    type: 'agents',
    agents: agents.list(),
    defaultAgent: agents.defaultAgent(),
  });

  /**
   * Escribe en una pty y explica bien cuando no se puede.
   *
   * Desde el hito 21 hay pestanas **sin proceso** —las que devuelve una
   * restauracion, y las que murieron con Ctrl+C— y para esas "la terminal ya no
   * existe" es falso: la pestana esta ahi, se lee, y lo que falta es la CLI.
   * El cliente distingue los dos casos por el codigo y ofrece abrirla.
   *
   * Lo que se teclea en la terminal no pasa por aca: a una pestana sin proceso
   * se descarta callado (ver `input`).
   *
   * `refusedAs` cambia el codigo del aviso, no el texto: las teclas de una
   * respuesta lo avisan como `answer-failed` (ver `answerWriter`).
   */
  const writeToTerminal = (
    socket: WebSocket,
    terminalId: TerminalId,
    data: string,
    refusedAs?: 'answer-failed',
  ): boolean => {
    if (registry.write(terminalId, data)) return true;
    if (registry.get(terminalId) === null) {
      sendError(socket, refusedAs ?? 'unknown-terminal', serverText('terminalGone'));
    } else {
      sendError(socket, refusedAs ?? 'terminal-asleep', serverText('terminalAsleep'));
    }
    return false;
  };

  /*
    Las pestanas de un cambio al siguiente, por su borrador: el de una que
    aparece va a todas las ventanas —la restauracion del arranque llega despues
    de que la pagina se conecto—, y el de una que cambia de conversacion se muda
    con ella, que es con lo que se va a guardar.
  */
  const draftTabs = new DraftTabs();
  draftTabs.update(registry.list());

  // ---- eventos del registro y del indice, hacia todos los clientes ----

  const onRegistryChanged = (): void => {
    const terminals = registry.list();
    broadcast({ type: 'terminal.list', terminals, order: registry.getOrder() });
    const { appeared, moved } = draftTabs.update(terminals);
    for (const { from, to } of moved) drafts.move(from, to);
    // De una pestana nueva, solo los que hay: ninguna ventana tiene nada viejo que vaciar.
    const entries = draftEntriesOf(appeared, drafts).filter((entry) => !isEmptyComposerDraft(entry.draft));
    if (entries.length > 0) broadcast({ type: 'composer.drafts', drafts: entries });
    // Lo programado se muda con su pestana, como el borrador (hito 51), y la lista lleva la pestana de hoy.
    for (const { from, to } of moved) {
      void scheduler.moveOwner(from, to).catch((error: unknown) => {
        console.warn('[scheduled] couldn\'t move the messages of a tab:', error);
      });
    }
    scheduler.publish();
    scheduler.nudge();
  };

  const onRegistryExit = (
    terminalId: TerminalId,
    exitCode: number,
    signal: number | null,
  ): void => {
    nativeVoice.releaseTerminal(terminalId);
    broadcast({ type: 'terminal.exit', terminalId, exitCode, signal });
  };

  /*
    Que esta haciendo la CLI de cada pestana. Va a todos los clientes y no solo
    al que mira esa pestana: lo dibuja la barra de pestanas, que las muestra
    todas a la vez.
  */
  const onRegistryActivity = (
    terminalId: TerminalId,
    activity: TerminalActivity,
    offlineReason: TerminalOfflineReason | null,
  ): void => {
    // Libre o sin proceso: el turno termino solo y lo que habia en cola ya se entrego.
    if (activity === 'idle' || activity === 'offline') queuedSubmits.forget(terminalId);
    // Hito 53: libre se mira si la CLI sugiere el mensaje siguiente; trabajando, ya no vale.
    suggestions.activity(terminalId, activity);
    broadcast(
      offlineReason === null
        ? { type: 'terminal.activity', terminalId, activity }
        : { type: 'terminal.activity', terminalId, activity, offlineReason },
    );
    // Hito 49: el revisor empezo o termino. La fila de su rama vuelve a preguntar.
    if (registry.get(terminalId)?.review === true) worktrees.reviewActivity();
    // Hito 51: un mensaje que esperaba a que el agente terminara se manda en el acto.
    scheduler.nudge();
  };

  // Hito 53: la sugerencia se relee cuando la salida de su pestana se calma, y
  // se mira si la CLI pide o deja de pedir los avisos de foco.
  const onRegistryOutput = (terminalId: TerminalId, chunk: string): void => {
    suggestions.output(terminalId);
    tabFocus.output(terminalId, chunk);
  };

  const onIndexStatus = (status: IndexStatus): void =>
    broadcast({ type: 'index.status', status });
  const onIndexProjects = (projects: ProjectSummary[], replace: boolean): void =>
    broadcast({ type: 'index.projects', projects, replace });

  // Los eventos de conversacion se difunden con el terminalId puesto y cada
  // cliente descarta los que no esta mirando. Es el mismo criterio que la
  // salida de las terminales: el filtro vive en el cliente.
  const onConversationAppend = (
    terminalId: TerminalId,
    events: ConversationEvent[],
    usage: ContextUsage,
    permissionMode: PermissionMode | null,
    queue?: QueuedPrompt[],
  ): void => {
    // La cola va solo si cambio con estos mensajes (hito 45): ausente es "igual que antes".
    broadcast(
      queue === undefined
        ? { type: 'conversation.append', terminalId, events, usage, permissionMode }
        : { type: 'conversation.append', terminalId, events, usage, permissionMode, queue },
    );
    // Si el agente escribio en el JSONL, es probable que acabe de tocar
    // archivos. Es el refresco del panel de cambios "al terminar un turno".
    repos.onConversationActivity(terminalId);
    // Hito 49: el revisor escribio algo, quizas su veredicto (sin estado publicado, Codex, es lo unico que avisa).
    if (registry.get(terminalId)?.review === true) worktrees.reviewActivity();
  };

  /*
    29-11-2026: las ramas aparte de la app con su carpeta, por repo, para el `+`
    de la barra de pestanas y el de cada proyecto (§6.38). Van al conectar, con
    cada cambio de ramas aparte y cuando una pestana ve otra rama: el menu nombra
    la de la principal.
    Solo lee los `.git`, sin lanzar git. Una lectura que empezo antes que otra
    no pisa a la mas nueva, y lo mismo que ya se mando no se repite.
  */
  let foldersGeneration = 0;
  let foldersSent: string | null = null;
  const sendWorktreeFolders = (target: WebSocket | null): void => {
    const generation = target === null ? ++foldersGeneration : foldersGeneration;
    worktrees.folders().then(
      (repos) => {
        if (generation !== foldersGeneration) return;
        if (target !== null) {
          send(target, { type: 'worktree.folders', repos });
          return;
        }
        const text = JSON.stringify(repos);
        if (text === foldersSent) return;
        foldersSent = text;
        broadcast({ type: 'worktree.folders', repos });
      },
      (error: unknown) => console.warn('[worktrees] folders failed:', error instanceof Error ? error.message : String(error)),
    );
  };

  const onGitStatus = (terminalId: TerminalId, status: GitStatus): void => {
    broadcast({ type: 'git.status', terminalId, status });
    // Hito 48: un `git checkout` en la terminal cambia la etiqueta de rama de la pestana.
    const worktree = registry.get(terminalId)?.worktree ?? null;
    if (worktree !== null && status.state === 'ready' && status.branch !== worktree.branch) {
      void registry.refreshWorktrees(terminalId);
      sendWorktreeFolders(null);
    }
  };

  /** Se creo, se quito, se volvio a abrir o se integro una rama aparte, o cambio una revision: el panel de Cambios de cada ventana vuelve a preguntar. */
  const onWorktreesChanged = (): void => broadcast({ type: 'worktree.changed' });
  /** Solo con `changed`: una revision que empieza o termina no cambia ninguna carpeta. */
  const onWorktreeFoldersChanged = (): void => sendWorktreeFolders(null);

  /** Un pedido `worktree.*` que fallo: lo dice el dialogo que lo pidio (§6.38). */
  const sendWorktreeError = (socket: WebSocket, error: unknown, requestId?: string): void => {
    if (error instanceof TerminalOpenError) {
      sendError(socket, error.code, error.text, error.detail, requestId);
    } else if (error instanceof WorktreeError) {
      sendError(socket, 'worktree-failed', error.text, undefined, requestId);
    } else if (error instanceof GitMissingError) {
      sendError(socket, 'worktree-failed', serverText('gitMissing'), undefined, requestId);
    } else {
      const detail = error instanceof Error ? error.message : String(error);
      console.warn('[worktrees] a request failed:', detail);
      sendError(socket, 'worktree-failed', serverText('worktreeFailed'), detail, requestId);
    }
  };

  const onMemoryStatus = (terminalId: TerminalId, status: MemoryStatus): void =>
    broadcast({ type: 'memory.status', terminalId, status });

  const onConversationState = (terminalId: TerminalId, state: ConversationState): void =>
    broadcast({ type: 'conversation.state', terminalId, state });

  const onConversationMode = (terminalId: TerminalId, mode: PermissionMode): void =>
    broadcast({ type: 'conversation.mode', terminalId, mode });

  const onConversationCodexPermissions = (terminalId: TerminalId, state: CodexPermissionState | null): void =>
    broadcast({ type: 'conversation.codexPermissions', terminalId, state });

  /*
    La CLI empezo —o dejo— de esperar algo del usuario. No sale del JSONL: ahi
    un permiso pendiente no deja ninguna linea mientras espera.
  */
  const onConversationWaiting = (terminalId: TerminalId, waitingFor: string | null): void =>
    broadcast({ type: 'conversation.waiting', terminalId, waitingFor });

  /*
    Una CLI que no publica su estado abrio —o cerro— una llamada a herramienta.
    El cuadro de escritura lo usa para no dejar apretar Enviar mientras puede
    haber un menu de aprobacion esperando (A1 del hito 25).
  */
  const onConversationToolCall = (terminalId: TerminalId, open: boolean): void =>
    broadcast({ type: 'conversation.toolCall', terminalId, open });

  /*
    Los subagentes que siguen trabajando cambiaron (§4.15). El hilo lo muestra
    cuando el agente principal ya termino su turno y queda esperandolos.
  */
  const onConversationSubagents = (terminalId: TerminalId, subagents: ConversationSubagent[]): void =>
    broadcast({ type: 'conversation.subagents', terminalId, subagents });

  /*
    La pregunta que la CLI tiene abierta, leida de su pantalla (§5.5.4):
    aparecio, cambio o se fue. El hilo la dibuja como una tarjeta mas.
  */
  const onConversationLiveQuestion = (terminalId: TerminalId, question: ConversationQuestionPart | null): void =>
    broadcast({ type: 'conversation.liveQuestion', terminalId, question });

  /*
    La cola de la CLI cambio sin mensajes nuevos (hito 45, §6.35): se mando uno
    con el agente trabajando, se forzo el envio, o la CLI quedo libre o sin
    proceso. Cuando la cambia un mensaje que llega, va dentro de su `append`.
  */
  const onConversationQueue = (terminalId: TerminalId, queue: QueuedPrompt[]): void =>
    broadcast({ type: 'conversation.queue', terminalId, queue });

  const onConversationPlans = (terminalId: TerminalId, plans: SessionPlan[]): void =>
    broadcast({ type: 'conversation.plans', terminalId, plans });

  const onConversationTurns = (
    terminalId: TerminalId,
    turns: { eventId: string; durationMs: number }[],
  ): void => broadcast({ type: 'conversation.turns', terminalId, turns });

  /*
    Un mensaje al que se le agrego la imagen que la CLI adjunto en la linea
    siguiente. Igual que las duraciones: llega despues del mensaje, y casi
    siempre pegado a el.
  */
  const onConversationParts = (terminalId: TerminalId, updates: PartsUpdate[]): void =>
    broadcast({ type: 'conversation.parts', terminalId, updates });

  /**
   * Modelo y esfuerzo que la configuracion anuncia para una pestana.
   *
   * Se lee en cada reset y no se cachea: son tres archivos chicos y un reset es
   * raro (suscribirse, o que el archivo de sesion se reemplace). Cachearlo
   * dejaria el combo mintiendo hasta reiniciar si el usuario edita su
   * configuracion.
   *
   * La lee el adaptador de la CLI de la pestana. Una consola no tiene CLI y no
   * anuncia nada: el cuadro de escritura solo se dibuja para pestanas de agente.
   */
  const defaultsFor = async (terminalId: TerminalId, sessionModel: string | null): Promise<AgentDefaults> => {
    const descriptor = registry.get(terminalId);
    const adapter = adapterOf(terminalId);
    if (descriptor === null || adapter === null) return NO_DEFAULTS;
    // Con el modelo de la sesion: el esfuerzo que se anuncia es el suyo (§5.4).
    // Hito 61: y con el que la app le dio al empezar la conversacion, que manda sobre la configuracion.
    return (await adapter.defaults(descriptor.cwd, sessionModel, descriptor.launchModel ?? null)) ?? NO_DEFAULTS;
  };

  /**
   * Lo que escribe cada pieza de un trabajo de la fila.
   *
   * Si la pestana desaparece a mitad, la fila corta ahi y se avisa una sola
   * vez: seguir escribiendo en una terminal que ya no esta no arregla nada.
   */
  const pieceWriter =
    (socket: WebSocket, terminalId: TerminalId): PieceWriter =>
    (piece) =>
      writeToTerminal(socket, terminalId, piece);

  /**
   * Lo que escribe cada tecla de una respuesta a una pregunta (§5.5). Si la
   * pestana no tiene proceso, el aviso es `answer-failed`: es el unico que
   * reabre la tarjeta. Con `terminal-asleep` decia "Respondida" con la
   * respuesta rechazada, y a los 20 s "la CLI no confirmo" (24-10-2026, §5.5.3).
   */
  const answerWriter =
    (socket: WebSocket, terminalId: TerminalId): PieceWriter =>
    (piece) =>
      writeToTerminal(socket, terminalId, piece, 'answer-failed');

  /**
   * Interrumpe lo que la CLI de una pestana este haciendo: el boton Detener, y
   * "Forzar envio ahora" en la CLI que no tiene tecla para eso (hito 45, Pi,
   * §16.18). Esc no hace fila: tiene que llegar ya. Lo que faltaba escribir en
   * esa terminal se descarta antes, para que no caiga detras del Esc un Enter
   * que mande lo que el usuario acaba de interrumpir.
   *
   * Una CLI que al interrumpir devuelve a su editor lo que tenia en cola (hito
   * 43): cuando su historial cierre el turno, se vacia ese editor y el texto
   * vuelve al cuadro. Con `resend`, en vez de volver al cuadro se le manda de
   * nuevo a la CLI, que ya quedo libre: el agente lo lee como pedido nuevo.
   *
   * true si la primera tecla se escribio.
   */
  const interruptAgent = (socket: WebSocket, terminalId: TerminalId, options: { resend: boolean }): boolean => {
    writeQueue.interrupt(terminalId);
    const [first, ...rest] = buildInterruptKeys(inputOf(terminalId).interruptPresses);
    if (first === undefined || !writeToTerminal(socket, terminalId, first)) return false;
    const adapter = adapterOf(terminalId);
    /*
      La cola que llevaba la app ya no esta en la CLI (hito 45): Pi la devolvio a
      su editor, y de ahi vuelve al cuadro; o ya habia llegado al hilo. Al forzar
      el envio, en cambio, la burbuja sigue (marcada) hasta que el mensaje que se
      manda de nuevo aparece en el hilo: sin eso, quedaba un segundo sin ninguno
      de los dos (medido en vivo).
    */
    if (!options.resend && adapter?.queuedSubmits !== undefined && adapter.promptQueue?.source === 'app') {
      conversations.clearQueued(terminalId);
    }
    /*
      La lista se toma ya, antes de que el aviso de "libre" la olvide, y el
      trabajo va por la fila sin dejarse cortar: un envio que llegue justo
      despues cae detras de la tecla.
    */
    const reclaimFrom = adapter?.queuedSubmits;
    if (reclaimFrom !== undefined) {
      const taken = queuedSubmits.take(terminalId);
      const interruptedAt = Date.now();
      if (taken.length > 0) {
        void writeQueue.enqueue(
          terminalId,
          async (lane) => {
            const outcome = await reclaimQueuedSubmits({
              source: reclaimFrom,
              target: () => {
                const tab = registry.get(terminalId);
                return tab === null || !tab.alive || tab.sessionId.length === 0
                  ? null
                  : { cwd: tab.cwd, sessionId: tab.sessionId };
              },
              submissions: taken,
              interruptedAt,
              lastClearKeyAt: () => queuedSubmits.lastClearKeyAt(terminalId),
              writeClearKey: () => {
                if (!registry.write(terminalId, CLEAR_EDITOR)) return false;
                queuedSubmits.noteClearKey(terminalId, Date.now());
                return true;
              },
              prefill: options.resend
                ? async (returned) => {
                    // El mismo envio de un mensaje del cuadro, con lo que la CLI devolvio.
                    const input = inputOf(terminalId);
                    const pieces = buildSubmissionWrites(returned, [], input, { send: true });
                    if (pieces === null) return;
                    registry.noteSubmitted(terminalId, returned);
                    const written = await lane.writePieces(pieces, input.pieceGapMs, pieceWriter(socket, terminalId));
                    if (written === 'written') queuedSubmits.note(terminalId, returned, Date.now());
                    debugLog('write', `force send to ${terminalId.slice(0, 8)}: resent, ${written}`);
                  }
                : (returned) =>
                    send(socket, {
                      type: 'composer.prefill',
                      terminalId,
                      text: returned,
                      reason: reclaimFrom.returnReason,
                    }),
              // La CLI deshizo el mensaje sin escribirlo (hito 44): el hilo lo esconde desde el primero.
              withdraw: (eventIds) => {
                const first = eventIds[0];
                if (first !== undefined) conversations.withdraw(terminalId, first);
              },
              wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
              now: Date.now,
            });
            debugLog('write', `queued messages of ${terminalId.slice(0, 8)} after an interrupt: ${outcome}`);
          },
          { interruptible: false },
        );
      }
    }
    /*
      Una CLI que pide mas de un Esc: el resto va por la fila, espaciado, y sin
      dejarse cortar. Por la fila para que un envio que llegue justo despues
      caiga detras del ultimo Esc y no entre dos; sin cortarse porque otro clic
      en interrumpir no deshace el primero. Con un solo Esc no se encola nada.
    */
    if (rest.length > 0) {
      void writeQueue.enqueue(
        terminalId,
        async (lane) => {
          await new Promise((resolve) => setTimeout(resolve, ANSWER_KEY_INTERVAL_MS));
          await lane.writePieces(rest, ANSWER_KEY_INTERVAL_MS, pieceWriter(socket, terminalId));
        },
        { interruptible: false },
      );
    }
    return true;
  };

  /**
   * Vuelve a antes de un mensaje con el menu de la CLI (hito 44, §4.16) y trae
   * el mensaje al cuadro. Lo comparten ↩ (`agent.rewind`) y "Editar" en la
   * burbuja con Codex (`agent.editSent`, hito 64). Corre en la fila de la
   * pestana, sin dejarse cortar: una tecla de otro pedido en medio elegiria
   * otra cosa en el menu.
   */
  const rewindAndPrefill = async (
    socket: WebSocket,
    terminalId: TerminalId,
    request: {
      driver: RewindDriver;
      eventId: string;
      target: RewindTarget;
      session: { cwd: string; sessionId: string };
      restoreCode: boolean;
      requestId: string;
      prefillReason: 'rewound' | 'stopped-early';
      errorCode: 'rewind-failed' | 'edit-failed';
      failedText: ServerText;
    },
  ): Promise<void> => {
    const { driver, eventId, target, session, restoreCode, requestId, prefillReason, errorCode, failedText } = request;
    const screen = registry.watchScreen(terminalId);
    if (screen === null) {
      sendError(socket, errorCode, serverText('rewindNoCli'), undefined, requestId);
      return;
    }
    // Las ultimas pantallas distintas que se leyeron: con la traza, es lo que explica un fallo.
    const seen: string[] = [];
    let outcome: RewindOutcome;
    try {
      outcome = await driver.run(
        {
          write: (data) => registry.write(terminalId, data),
          screen: async () => {
            const lines = await screen.lines();
            const text = lines.join('\n');
            if (seen.at(-1) !== text) seen.push(text);
            if (seen.length > 4) seen.shift();
            return lines;
          },
          // Hito 64: Codex marca el mensaje elegido solo con video inverso.
          screenWithInverse: async () => {
            const read = (await screen.splitByInverse?.()) ?? { lines: await screen.lines(), inverse: [] };
            const text = read.lines.join('\n');
            if (seen.at(-1) !== text) seen.push(text);
            if (seen.length > 4) seen.shift();
            return read;
          },
          wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          now: Date.now,
        },
        {
          firstLine: target.firstLine,
          occurrence: Math.max(1, target.occurrence),
          maxSteps: target.textsFromHere.length + REWIND_EXTRA_STEPS,
          restoreCode,
          textsFromHere: target.textsFromHere,
          textTruncated: target.truncated,
        },
      );
    } catch (error) {
      console.warn(`[rewind] ${terminalId.slice(0, 8)}:`, error);
      outcome = { kind: 'failed', reason: 'gone' };
    } finally {
      screen.dispose();
    }
    debugLog('write', `rewind of ${terminalId.slice(0, 8)}: ${JSON.stringify(outcome)}`);
    if (outcome.kind === 'failed') debugLog('rewind', `last screens:\n${seen.join('\n-----\n')}`);
    if (outcome.kind === 'failed') {
      sendError(
        socket,
        errorCode,
        outcome.reason === 'gone' ? serverText('rewindNoCli') : failedText,
        outcome.reason,
        requestId,
      );
      return;
    }
    // El hilo lo tiene recortado si era largo: el cuadro lo recibe entero.
    const text = target.truncated ? ((await driver.fullText(session, eventId)) ?? target.text) : target.text;
    if (text.trim().length > 0) {
      send(socket, { type: 'composer.prefill', terminalId, text, reason: prefillReason });
    }
    conversations.withdraw(terminalId, eventId);
    // Hito 64: Codex sigue en una pagina nueva (§10.26); el hilo pasa a ella ya, sin esperar al watcher.
    await conversations.lookAgain(terminalId);
    send(socket, { type: 'agent.rewound', terminalId, requestId, codeRestored: outcome.codeRestored });
  };

  /**
   * Espera a que la CLI de la pestana quede libre (hito 64): "Editar" con Codex
   * la detiene y despues vuelve atras, y el menu solo se abre con ella libre.
   * false si no quedo libre a tiempo o se cerro.
   */
  const waitForIdle = async (terminalId: TerminalId, timeoutMs: number): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const tab = registry.get(terminalId);
      if (tab === null || !tab.alive) return false;
      if (registry.activityOf(terminalId) === 'idle') return true;
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, IDLE_POLL_MS));
    }
  };

  /**
   * Cierra una pestana y suelta todo lo que la seguia, para todos: el hub, git,
   * la memoria y lo que se pego en ella. Lo usan `terminal.close` y una
   * continuacion que abrio su pestana y no llego a servir. false si ya no estaba.
   *
   * Con `keepScheduled`, lo programado en su conversacion queda: quien lo pide
   * ya guardo con que volver a abrirla (`keepOwner`).
   */
  const dropTab = (terminalId: TerminalId, keepScheduled = false): boolean => {
    const draftOwner = draftOwnerOf(registry.get(terminalId));
    nativeVoice.releaseTerminal(terminalId);
    if (!registry.close(terminalId)) return false;
    // Cerrar la pestana es tirar lo que quedo escrito en su cuadro (§6.29).
    if (draftOwner !== null) drafts.delete(draftOwner);
    turnProbes.delete(terminalId);
    // Y lo que tenia programado (hito 51): la web lo pregunto antes de cerrar.
    if (draftOwner !== null && !keepScheduled) {
      void scheduler.dropOwner(draftOwner).catch((error: unknown) => {
        console.warn('[scheduled] couldn\'t cancel the messages of a closed tab:', error);
      });
    }
    // Sin pestana no hay nada que seguir, la mire quien la mire.
    conversations.drop(terminalId);
    suggestions.forget(terminalId);
    tabFocus.forget(terminalId);
    repos.drop(terminalId);
    memory.drop(terminalId);
    queuedSubmits.drop(terminalId);
    // Las imagenes que se pegaron en esta pestana ya no le sirven a nadie: la
    // conversacion que las nombraba se fue con ella. Y el transcript de una
    // continuacion, tampoco (hito 29, D17).
    void pasteStore.clearTerminal(terminalId);
    broadcast({ type: 'terminal.closed', terminalId });
    // Hito 57: si era la narrada, el narrador se apaga en todas las ventanas.
    if (narrator.dropTerminal(terminalId)) broadcast({ type: 'narrator.state', narrator: null });
    return true;
  };

  /**
   * Mandarle un texto a la CLI de una pestana cuando esta lista: una nota, o la
   * continuacion de una conversacion (hito 29, M3). Ver `deliver-when-ready.ts`.
   */
  const deliverDeps: DeliverDeps = {
    describe: (terminalId) => registry.get(terminalId),
    onChanged: (listener) => {
      registry.on('changed', listener);
      return () => {
        registry.off('changed', listener);
      };
    },
    adapterOf,
    saveImage: async (terminalId, mediaType, data) => (await pasteStore.save(terminalId, mediaType, data)).path,
    noteSubmitted: (terminalId, text) => registry.noteSubmitted(terminalId, text),
    enqueue: (terminalId, job, enqueueOptions) => writeQueue.enqueue(terminalId, job, enqueueOptions),
    // Para apartar lo escrito en la caja de la CLI antes de pegar (§5.3.1).
    watchScreen: (terminalId) => registry.watchScreen(terminalId),
  };

  /** El envio del cuadro, con sus guardas (hito 52, `submit-message.ts`). Lo usa tambien el reloj. */
  const submitDeps: SubmitMessageDeps = {
    adapterOf,
    inputOf,
    launchedAtOf: (terminalId) => registry.launchedAtOf(terminalId),
    activityOf: (terminalId) => registry.activityOf(terminalId),
    sessionIdOf: (terminalId) => registry.get(terminalId)?.sessionId ?? null,
    watchScreen: (terminalId) => registry.watchScreen(terminalId),
    noteSubmitted: (terminalId, text) => registry.noteSubmitted(terminalId, text),
    conversations,
    queuedSubmits,
    enqueue: (terminalId, job, enqueueOptions) => writeQueue.enqueue(terminalId, job, enqueueOptions),
    now: Date.now,
  };

  /**
   * La CLI ya tiene una charla abierta: el usuario la arranco en su terminal
   * (23-12-2026). Con la tecla que tambien cuelga (F8), pedirla la cerraria.
   */
  const liveCallOpen = async (terminalId: TerminalId): Promise<boolean> => {
    const call = adapterOf(terminalId)?.nativeVoiceCall;
    const screen = call === undefined ? null : registry.watchScreen(terminalId);
    if (call === undefined || screen === null) return false;
    try {
      return callIsLive(call, await screen.lines(), screen.title()) === true;
    } finally {
      screen.dispose();
    }
  };

  const nativeVoiceStartRefusal = async (terminalId: TerminalId, mode: 'dictation' | 'live'): Promise<ServerText | null> => {
    const adapter = adapterOf(terminalId);
    if (adapter === null) return null;
    const control = adapter?.capabilities.nativeVoice?.modes.find((item) => item.mode === mode)?.control;
    if (mode === 'dictation') {
      const snapshot = conversations.getSnapshot(terminalId);
      if (snapshot !== null && snapshot.waitingFor !== null) return serverText('waitingSubmit', { label: adapter.label });
    }
    const commandControl = control === 'antigravity-dictation' || control === 'antigravity-live';
    if (!commandControl && adapter.nativeVoiceStartupDialog === undefined) return null;

    if (commandControl) {
      const plan = prepareSubmit(submitDeps, terminalId);
      if ('refusal' in plan) return plan.refusal;
    }

    const patterns = [
      adapter.nativeVoiceStartupDialog,
      ...(commandControl ? [adapter.input.startupDialog, adapter.input.startupPendingScreen] : []),
    ]
      .filter((pattern): pattern is RegExp => pattern !== undefined);
    // El comando de voz se escribe en la caja de la CLI: se mira tambien que no haya texto de por medio.
    const boxSpec = commandControl ? adapter.nativeVoiceDictation : undefined;
    if (patterns.length === 0 && boxSpec === undefined) return null;
    const screen = registry.watchScreen(terminalId);
    if (screen === null) return serverText('waitingSubmit', { label: adapter.label });
    try {
      const lines = await screen.lines();
      if (patterns.some((pattern) => screenShowsDialog(lines, pattern))) return serverText('waitingSubmit', { label: adapter.label });
      if (boxSpec !== undefined) {
        // Un permiso a la vista: la pantalla lo dice antes que la linea de estado, y tambien sin ella (23-12-2026).
        const blocker = voiceCommandBlocker(boxSpec, await screen.linesWithoutFaint());
        if (blocker === 'covered') return serverText('waitingSubmit', { label: adapter.label });
        if (blocker === 'draft') return serverText('submitCliDraftCommand', { label: adapter.label });
      }
      return null;
    } catch {
      return serverText('waitingSubmit', { label: adapter.label });
    } finally {
      screen.dispose();
    }
  };

  /** Las pestanas cuyo ultimo dictado se esta recogiendo de la caja de la CLI (§5.3.3). */
  const dictationPending = new Set<TerminalId>();
  /**
   * Las charlas que se pidio colgar y la CLI todavia tiene abiertas, y por que
   * (23-12-2026, §5.3.3). Lo dicen todas las ventanas, tambien la que se recarga:
   * el microfono es uno, y esta abierto.
   */
  const hangingUp = new Map<TerminalId, VoiceHangUpWait>();
  const hangUpStatus = (terminalId: TerminalId, wait: VoiceHangUpWait): ServerMessage => ({
    type: 'agent.voice.status',
    terminalId,
    mode: 'live',
    active: true,
    hangingUp: wait,
  });

  const startNativeVoice = (socket: WebSocket, terminalId: TerminalId, mode: 'dictation' | 'live'): void => {
    // La CLI todavia esta con el dictado anterior: lo nuevo se mezclaria con el texto que falta recoger.
    if (dictationPending.has(terminalId)) {
      send(socket, { type: 'agent.voice.status', terminalId, mode, active: false, transcribing: true });
      return;
    }
    // Ni otra voz con la charla anterior todavia abierta.
    const wait = hangingUp.get(terminalId);
    if (wait !== undefined) {
      send(socket, { type: 'agent.voice.status', terminalId, mode, active: false });
      send(socket, hangUpStatus(terminalId, wait));
      return;
    }
    let refusal: ServerText | null = null;
    void nativeVoice.start(terminalId, socket, mode, async () => {
      if (mode === 'live' && (await liveCallOpen(terminalId))) return 'running';
      refusal = await nativeVoiceStartRefusal(terminalId, mode);
      return refusal === null;
    }).then((started) => {
      send(socket, { type: 'agent.voice.status', terminalId, mode, active: started });
      if (!started && refusal !== null) sendError(socket, 'submit-failed', refusal);
      if (started) void watchHeldKey(socket, terminalId, mode);
    });
  };

  /** Teclas de la voz, por la fila de la pestana y sin que una interrupcion las corte a mitad. */
  const writeVoiceKeys = async (terminalId: TerminalId, keys: string): Promise<boolean> => {
    let written = false;
    await writeQueue.enqueue(
      terminalId,
      async () => {
        written = registry.write(terminalId, keys);
      },
      { interruptible: false },
    );
    return written;
  };

  const voiceWait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

  const holdIo = (terminalId: TerminalId, screen: PtyScreen): HoldIo => ({
    snapshot: () => screen.snapshot(),
    wait: voiceWait,
    now: Date.now,
    write: (keys) => writeVoiceKeys(terminalId, keys),
  });

  /** Como se vacia la caja: solo si la ventana que pidio el dictado sigue, o el texto se perderia. */
  const clearBoxFor = (socket: WebSocket, terminalId: TerminalId) => async (keys: string): Promise<boolean> =>
    socket.readyState === socket.OPEN && (await writeVoiceKeys(terminalId, keys));

  /*
    Con la tecla abajo se mira si la CLI graba (01-12-2026, §5.3.3). Con su dictado
    apagado cada espacio entra en su caja y nadie escucha: se suelta la tecla, se
    sacan los espacios y la ventana lo dice, en vez de dejar hablar para nada.
  */
  const watchHeldKey = async (socket: WebSocket, terminalId: TerminalId, mode: 'dictation' | 'live'): Promise<void> => {
    const spec = adapterOf(terminalId)?.nativeVoiceDictation;
    if (!holdsKey(spec) || nativeVoice.held(terminalId, socket, mode) === null) return;
    const screen = registry.watchScreen(terminalId);
    if (screen === null) return;
    let verdict: HoldVerdict;
    try {
      verdict = await watchHold(spec, {
        ...holdIo(terminalId, screen),
        held: () => nativeVoice.held(terminalId, socket, mode) !== null,
        typed: () => nativeVoice.held(terminalId, socket, mode)?.typed ?? 0,
        onState: (state) => nativeVoice.noteHold(terminalId, socket, state),
        onBox: (text) => nativeVoice.noteHeldBox(terminalId, socket, text),
      });
      /*
        La CLI graba y escribe en su caja lo que va entendiendo (03-12-2026): con la
        tecla abajo, eso va al cuadro de la ventana que dicta. Al soltar se deja de
        mirar: lo que sigue es recoger el dictado, y ver vaciar la caja no es para
        mostrar.
      */
      if (verdict === 'recording' && spec.interim === true) {
        await followDictation(spec, {
          snapshot: () => screen.snapshot(),
          wait: voiceWait,
          held: () => nativeVoice.held(terminalId, socket, mode) !== null,
          onPartial: (text) => send(socket, { type: 'agent.voice.partial', terminalId, mode, text }),
        });
      }
    } catch (error) {
      console.warn(`[voice-dictation] ${terminalId.slice(0, 8)}:`, error);
      return;
    } finally {
      screen.dispose();
    }
    if (verdict !== 'off' && verdict !== 'toggle') return;
    const held = nativeVoice.held(terminalId, socket, mode);
    if (held === null || nativeVoice.stopRecording(terminalId, socket, mode) !== 'recorded') return;
    await settleDictation(socket, terminalId, mode, (now) =>
      verdict === 'off'
        ? giveUpHeldKey(socket, terminalId, spec, now, held)
        : cancelHeld(spec, holdIo(terminalId, now), held).then(() => ({ kind: 'off' })),
    );
  };

  /** Suelta por apagada: se saca lo escrito. Si la CLI venia atrasada y si grababa, se recoge como siempre. */
  const giveUpHeldKey = async (
    socket: WebSocket,
    terminalId: TerminalId,
    spec: HeldVoiceDictation,
    screen: PtyScreen,
    held: HeldKey,
  ): Promise<HeldOutcome> => {
    const io = holdIo(terminalId, screen);
    if ((await undoHold(spec, io, held, HOLD_TIMING.settleMs)) !== 'recording') return { kind: 'off' };
    return takeHeldDictation(spec, { ...io, clear: clearBoxFor(socket, terminalId) }, { ...held, state: 'recording' });
  };

  /** Cancelada sin haber visto grabar: se mira la pantalla antes de mandarle un Esc a la CLI. */
  const cancelHeldKey = async (terminalId: TerminalId, owner: object, held: HeldKey): Promise<void> => {
    const spec = adapterOf(terminalId)?.nativeVoiceDictation;
    const screen = holdsKey(spec) ? registry.watchScreen(terminalId) : null;
    if (!holdsKey(spec) || screen === null) return;
    dictationPending.add(terminalId);
    try {
      await cancelHeld(spec, holdIo(terminalId, screen), held);
    } catch (error) {
      console.warn(`[voice-dictation] ${terminalId.slice(0, 8)}:`, error);
    } finally {
      screen.dispose();
      dictationPending.delete(terminalId);
    }
    // Un dictado que se pidio mientras tanto quedo esperando: se libera su boton.
    send(owner as WebSocket, { type: 'agent.voice.status', terminalId, mode: 'dictation', active: false });
  };

  /*
    El dictado que la CLI dejo escrito en su caja, al cuadro de la ventana que lo
    pidio (§5.3.3). Se espera a que la CLI termine de transcribir (fuera de la fila
    de la pestana: es una espera por la CLI, no por la pestana), y lo unico que va
    por la fila son las teclas que vacian la caja.

    Si la ventana que lo pidio ya no esta, el texto no tiene adonde ir y se queda
    en la CLI: vaciar la caja primero lo perderia.
  */
  const deliverDictation = (
    socket: WebSocket,
    terminalId: TerminalId,
    mode: 'dictation' | 'live',
    spec: HeldVoiceDictation,
    held: HeldKey,
  ): Promise<void> =>
    settleDictation(socket, terminalId, mode, (screen) =>
      takeHeldDictation(spec, { ...holdIo(terminalId, screen), clear: clearBoxFor(socket, terminalId) }, held),
    );

  /** Espera como termina un dictado y se lo cuenta a la ventana que lo pidio. Mientras tanto no arranca otro. */
  const settleDictation = async (
    socket: WebSocket,
    terminalId: TerminalId,
    mode: 'dictation' | 'live',
    settle: (screen: PtyScreen) => Promise<HeldOutcome>,
  ): Promise<void> => {
    dictationPending.add(terminalId);
    send(socket, { type: 'agent.voice.status', terminalId, mode, active: false, transcribing: true });
    let outcome: HeldOutcome = { kind: 'empty' };
    const screen = registry.watchScreen(terminalId);
    try {
      if (screen !== null) outcome = await settle(screen);
    } catch (error) {
      console.warn(`[voice-dictation] ${terminalId.slice(0, 8)}:`, error);
      outcome = { kind: 'kept' };
    } finally {
      screen?.dispose();
      dictationPending.delete(terminalId);
    }
    debugLog('write', `dictation of ${terminalId.slice(0, 8)}: ${outcome.kind}`);
    send(socket, {
      type: 'agent.voice.text',
      terminalId,
      mode,
      outcome: outcome.kind,
      text: outcome.kind === 'text' ? outcome.text : '',
    });
    send(socket, { type: 'agent.voice.status', terminalId, mode, active: false });
  };

  /*
    Una voz que arranco de una vez (Antigravity, Codex), hasta que termina
    (23-12-2026, §5.3.3). Se la mira mientras dura: la tecla que la termina sale de
    lo que hay en la pantalla, porque con un permiso abierto la recibiria el
    permiso, y con la charla ya cortada abriria otra. Sigue aunque la ventana que la
    pidio se haya ido.
  */
  const followCommandVoice = async (terminalId: TerminalId, voice: CommandVoice): Promise<void> => {
    const socket = voice.owner as WebSocket;
    const adapter = adapterOf(terminalId);
    const call = adapter?.nativeVoiceCall;
    const dictation = adapter?.nativeVoiceDictation;
    const screen = registry.watchScreen(terminalId);
    if (screen === null) return;
    const io = {
      wait: voiceWait,
      now: Date.now,
      write: (keys: string) => writeVoiceKeys(terminalId, keys),
      alive: () => nativeVoice.follows(terminalId, voice) && registry.get(terminalId)?.alive === true,
    };
    let ended: Awaited<ReturnType<typeof endCommandDictation>> = 'gone';
    try {
      if (voice.mode === 'live' && call !== undefined) {
        await followCall(call, {
          ...io,
          lines: () => screen.lines(),
          title: () => screen.title(),
          asked: () => voice.order !== null,
          onWaiting: (wait) => {
            hangingUp.set(terminalId, wait);
            debugLog('write', `voice call of ${terminalId.slice(0, 8)} still on: ${wait}`);
            broadcast(hangUpStatus(terminalId, wait));
          },
        });
      } else if (voice.mode === 'dictation' && dictation !== undefined) {
        ended = await endCommandDictation(dictation, { ...io, screen: () => screen.linesWithoutFaint(), order: () => voice.order });
      }
    } catch (error) {
      console.warn(`[native-voice] ${terminalId.slice(0, 8)}:`, error);
    } finally {
      screen.dispose();
      hangingUp.delete(terminalId);
    }
    if (voice.mode === 'live') {
      broadcast({ type: 'agent.voice.status', terminalId, mode: 'live', active: false });
    } else if (ended === 'stopped' && dictation !== undefined) {
      await settleDictation(socket, terminalId, 'dictation', (now) =>
        collectCommandDictation(dictation, { ...io, screen: () => now.linesWithoutFaint(), write: clearBoxFor(socket, terminalId) }),
      );
    } else {
      send(socket, { type: 'agent.voice.status', terminalId, mode: 'dictation', active: false });
    }
  };

  /*
    Hito 52: el "libre" de una CLI que no publica su estado (Codex) sale del turno
    abierto de su historial. Un seguidor por pestana, que lee de a poco lo que se
    agrega; se suelta al cambiar de conversacion o al cerrar la pestana.
  */
  const turnProbes = new Map<TerminalId, { sessionId: string; follower: SessionFollower; started: Promise<void> }>();
  const probeFor = (terminalId: TerminalId, follow: () => SessionFollower, sessionId: string): { follower: SessionFollower; started: Promise<void> } => {
    const known = turnProbes.get(terminalId);
    if (known !== undefined && known.sessionId === sessionId) return known;
    const follower = follow();
    const probe = { sessionId, follower, started: follower.start() };
    turnProbes.set(terminalId, probe);
    return probe;
  };

  /** Lo que usa el envio de un mensaje programado a una CLI sin senal de "lista" (hito 52, `delivery.ts`). */
  const scheduledDeliveryDeps = (follow: ScheduledDeliveryDeps['follow']): ScheduledDeliveryDeps => ({
    tab: (terminalId) => {
      const tab = registry.get(terminalId);
      if (tab === null) return null;
      return { alive: tab.alive, sessionId: tab.sessionId, cwd: tab.cwd, launchedAt: registry.launchedAtOf(terminalId) };
    },
    activityOf: (terminalId) => registry.activityOf(terminalId),
    screen: (terminalId) => registry.watchScreen(terminalId),
    // El camino del cuadro, con sus guardas, solo texto.
    submit: async (terminalId, text) => {
      const plan = prepareSubmit(submitDeps, terminalId);
      if ('refusal' in plan) return { kind: 'refusal' };
      return runSubmit(submitDeps, plan, {
        text,
        imageCount: 0,
        send: true,
        prepare: () => Promise.resolve({ fullText: text, imagePaths: [] }),
        write: (piece) => registry.write(terminalId, piece),
      });
    },
    follow,
    now: Date.now,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });

  /**
   * Si la nota de esta pestana va por el camino del hito 63: una CLI sin
   * `readySignal` que declara `firstMessageSend` y cuya pantalla se sabe leer.
   * null para las demas, que siguen por el camino de siempre.
   */
  const firstMessageSupport = (terminalId: TerminalId): FirstMessageSupport | null => {
    const adapter = adapterOf(terminalId);
    if (adapter === null || adapter.capabilities.readySignal || adapter.capabilities.firstMessageSend !== true) return null;
    const scheduled = adapter.scheduled;
    if (scheduled?.kind !== 'screen') return null;
    return {
      label: adapter.label,
      readyScreen: (lines) => scheduled.readyScreen(lines),
      confirmTimeoutMs: scheduled.confirmTimeoutMs,
    };
  };

  /*
    Hito 63 (§6.6.1): la nota a la conversacion nueva de una CLI que no avisa
    cuando esta lista (Codex, Antigravity). `deliverFirstMessage` espera su
    pantalla lista, la escribe por el camino del cuadro (sus guardas,
    `noteSubmitted` antes de la primera pieza y la burbuja "enviado") y la da
    por llegada cuando la pestana recibe su conversacion. Si no se escribio
    nada, `notes.notSent`: la web la pone en el cuadro de esa pestana. Lo que
    se escribio sin confirmarse no se vuelve a mandar.
  */
  const sendNoteToNewConversation = async (
    socket: WebSocket,
    noteId: string,
    terminalId: TerminalId,
    support: FirstMessageSupport,
  ): Promise<void> => {
    const note = await notes.readForSubmit(noteId);
    if (note === null) {
      sendError(socket, 'submit-failed', serverText('noteGone'));
      return;
    }
    if (note.text.trim().length === 0 && note.images.length === 0 && note.files.length === 0) {
      sendError(socket, 'submit-failed', serverText('noteEmpty'));
      return;
    }
    if (note.images.length > 0 && (adapterOf(terminalId)?.input.imageReference ?? null) === null) {
      sendError(socket, 'agent-unsupported', serverText('noteImagesUnsupported'));
      return;
    }
    let prepared: { fullText: string; imagePaths: string[] } | null = null;
    const outcome = await deliverFirstMessage(
      {
        tab: (id) => {
          const tab = registry.get(id);
          return tab === null ? null : { alive: tab.alive, sessionId: tab.sessionId };
        },
        screen: (id) => registry.watchScreen(id),
        /*
          El camino del cuadro, con sus guardas, sus imagenes y sus adjuntos.
          Puede correr mas de una vez: una guarda que lo frena antes de la
          primera pieza deja volver a esperar (`wrote` en false). Lo guardado
          en el primer intento sirve para los siguientes.
        */
        submit: (id) =>
          submitFirstMessage(submitDeps, id, {
            text: note.text,
            imageCount: note.images.length,
            write: pieceWriter(socket, id),
            prepare: async (input) => {
              if (prepared !== null) return prepared;
              const imagePaths: string[] = [];
              try {
                for (const image of note.images) imagePaths.push((await pasteStore.save(id, image.mediaType, image.data)).path);
              } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                sendError(socket, 'submit-failed', error instanceof PasteImageError ? error.text : serverText('noteImageFailed'), detail);
                return null;
              }
              const attachmentLines: string[] = [];
              try {
                for (const file of note.files) {
                  const stored = await pasteStore.saveAttachment(id, file.name, file.data);
                  attachmentLines.push(
                    attachmentLine(file.name, stored.bytes, attachmentReference(stored.path, input.transcriptReference)),
                  );
                }
              } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                sendError(socket, 'submit-failed', error instanceof PasteFileError ? error.text : serverText('attachmentSaveFailed'), detail);
                return null;
              }
              prepared = { fullText: textWithAttachments(note.text, attachmentLines), imagePaths };
              return prepared;
            },
          }),
        now: Date.now,
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      },
      {
        terminalId,
        readyScreen: support.readyScreen,
        readyTimeoutMs: FIRST_MESSAGE_READY_TIMEOUT_MS,
        confirmTimeoutMs: support.confirmTimeoutMs,
      },
    );
    switch (outcome.kind) {
      case 'sent':
      case 'nothing':
      // Ya lo dijo quien no pudo: la terminal al rechazar una pieza, o `prepare` al no poder guardar.
      case 'refused':
      case 'prepare-failed':
        return;
      case 'gone':
        sendError(socket, 'unknown-terminal', serverText('terminalGone'));
        return;
      // No se escribio nada: la nota va al cuadro de esa pestana.
      case 'not-ready':
      case 'has-conversation':
        send(socket, { type: 'notes.notSent', noteId, terminalId });
        return;
      case 'cli-draft':
        sendError(socket, 'submit-failed', serverText('noteCliDraft', { label: support.label }));
        return;
      case 'interrupted':
        sendError(socket, 'submit-failed', serverText('noteInterrupted'));
        return;
      case 'unconfirmed':
        sendError(socket, 'submit-failed', serverText('noteUnconfirmed', { label: support.label }));
        return;
    }
  };

  /*
    El pedido de una pestana recien abierta: la revision de una rama (§6.38) y
    "Pedirle al agente que lo configure" (`terminal.open` con `prompt`). Se
    manda solo si la CLI avisa cuando esta lista; si no, o si no llega a
    tiempo, queda en su cuadro y lo manda el usuario. Nunca las dos cosas.
    No lanza: la pestana ya se abrio, y un error aca no es "no se pudo abrir".
  */
  const deliverOpenPrompt = async (
    socket: WebSocket,
    terminalId: TerminalId,
    prompt: string,
    requestId?: string,
  ): Promise<void> => {
    if (adapterOf(terminalId)?.capabilities.readySignal !== true) {
      send(socket, {
        type: 'composer.prefill',
        terminalId,
        text: prompt,
        reason: 'requested',
        ...(requestId !== undefined ? { requestId } : {}),
      });
      return;
    }
    let delivered;
    try {
      delivered = await deliverWhenReady(deliverDeps, {
        terminalId,
        text: prompt,
        images: [],
        timeoutMs: HANDOFF_DELIVERY_TIMEOUT_MS,
        write: (piece) => registry.write(terminalId, piece),
      });
    } catch (error) {
      debugLog('open-prompt', `delivery to ${terminalId.slice(0, 8)} failed: ${error instanceof Error ? error.message : String(error)}`);
      send(socket, { type: 'composer.prefill', terminalId, text: prompt, reason: 'send-failed' });
      return;
    }
    const reason = prefillReasonFor(delivered);
    if (reason !== null) {
      debugLog('open-prompt', `not sent on its own to ${terminalId.slice(0, 8)}: ${delivered.kind}`);
      send(socket, { type: 'composer.prefill', terminalId, text: prompt, reason });
    }
  };

  /*
    Una conversacion nueva en una rama aparte (01-12-2026, §6.38): donde esta la
    carpeta principal, que tiene lo que git ignora y no llego. Queda en su
    cuadro, y el usuario sigue debajo. Como el de arriba, no lanza: la pestana
    ya se abrio. Con el pedido al que contesta, para que no lo tome otro.
  */
  const leaveBranchText = async (socket: WebSocket, terminal: TerminalDescriptor, requestId: string): Promise<void> => {
    let text: string | null = null;
    try {
      text = await worktrees.newSessionText(terminal.cwd);
    } catch (error) {
      debugLog('open-prompt', `no branch text for ${terminal.terminalId.slice(0, 8)}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (text !== null) send(socket, { type: 'composer.prefill', terminalId: terminal.terminalId, text, reason: 'requested', requestId });
  };

  /*
    Los mensajes programados (hito 51, §6.39). El reloj manda por el camino de
    las notas (`deliverWhenReady`): espera a que la CLI diga que esta libre y
    escribe por la fila de la terminal. Arranca cuando terminan de restaurarse
    las pestanas: antes no sabria cual es la de cada mensaje.
  */
  const scheduler = new MessageScheduler({
    store: scheduled,
    now: Date.now,
    enabled: () => appSettings.scheduledMessagesEnabled(),
    refreshEnabled: () => appSettings.refreshScheduledMessages(),
    tabs: () =>
      registry.list().flatMap((tab) =>
        tab.kind === 'agent' && tab.agent !== null && tab.sessionId.length > 0
          ? [{ terminalId: tab.terminalId, agent: tab.agent, sessionId: tab.sessionId, alive: tab.alive }]
          : [],
      ),
    activityOf: (terminalId) => registry.activityOf(terminalId),
    freeNow: async (tab) => {
      const adapter = agents.get(tab.agent)?.adapter ?? null;
      if (adapter === null) return 'unknown';
      if (adapter.status !== null) {
        const activity = registry.activityOf(tab.terminalId);
        return activity === 'idle' || activity === 'busy' || activity === 'waiting' ? activity : 'unknown';
      }
      const tabNow = registry.get(tab.terminalId);
      if (tabNow === null) return 'unknown';
      const probe = probeFor(tab.terminalId, () => adapter.history.follow({ cwd: tabNow.cwd, sessionId: tab.sessionId }), tab.sessionId);
      await probe.started;
      return freenessOf(false, null, probe.follower, registry.launchedAtOf(tab.terminalId));
    },
    othersRunning: () => options.instances?.othersRunning() ?? Promise.resolve(false),
    tellsOpenElsewhere: (agent) => agents.get(agent)?.adapter.status?.isOpen !== undefined,
    agentOf: (agent) => {
      const registered = agents.get(agent);
      if (registered === null) return null;
      // Una CLI que no esta instalada no se puede abrir: no se le programa nada.
      return {
        label: registered.adapter.label,
        scheduledSend: registered.adapter.capabilities.scheduledSend && registered.location !== null,
      };
    },
    isOpenElsewhere: async (agent, sessionId) => (await agents.get(agent)?.adapter.status?.isOpen?.(sessionId)) === true,
    // La que se cerro manteniendo el envio (27-12-2026): vuelve dormida, y el reloj la despierta como a cualquiera.
    reopen: async ({ agent, sessionId, tab }) => {
      try {
        const { terminal, opened } = await registry.reopen({ agent, sessionId, ...tab });
        return opened ? { kind: 'opened', terminalId: terminal.terminalId } : { kind: 'present' };
      } catch (error) {
        const code = error instanceof TerminalOpenError ? error.code : null;
        if (code === 'invalid-cwd') return { kind: 'failed', note: serverText('scheduledFolderGone') };
        if (code === 'too-many-terminals') return { kind: 'failed', note: serverText('scheduledTooManyTabs', { max: MAX_TERMINALS }) };
        throw error;
      }
    },
    wake: async (terminalId) => (await registry.wake(terminalId)) !== null,
    deliver: (terminalId, text) => {
      /*
        Hito 52: la CLI que no avisa cuando esta lista declara como se le manda
        (`scheduled`): por su pantalla o por su API, y se confirma que llego.
        Claude Code sigue por el camino de las notas (51).
      */
      const adapter = adapterOf(terminalId);
      if (adapter?.scheduled !== undefined) {
        const follow: ScheduledDeliveryDeps['follow'] = (target) => adapter.history.follow(target);
        return deliverScheduled(scheduledDeliveryDeps(follow), {
          terminalId,
          text,
          support: adapter.scheduled,
          hasStatus: adapter.status !== null,
          readyTimeoutMs: SCHEDULED_DELIVERY_TIMEOUT_MS,
        });
      }
      return deliverWhenReady(deliverDeps, {
        terminalId,
        text,
        images: [],
        timeoutMs: SCHEDULED_DELIVERY_TIMEOUT_MS,
        write: (piece) => registry.write(terminalId, piece),
      });
    },
    onChange: (messages) => broadcast({ type: 'schedule.list', messages }),
    log: (line) => console.warn(line),
  });
  const startScheduler = (): void => scheduler.start();
  void options.restored.then(startScheduler, startScheduler);

  /**
   * Ubicar un proyecto que se movio de carpeta (`location.*`, hito 56). Una
   * pestana tiene algo pendiente si la CLI o la app llevan mensajes en cola, o si
   * tiene mensajes programados.
   */
  const locationService = new ProjectLocationService({
    index,
    store: locations,
    tabs: () => registry.list(),
    hasPending: (terminalId) =>
      conversations.hasPending(terminalId) || scheduler.snapshot().some((message) => message.terminalId === terminalId),
    protectedDirs: () => agents.protectedDirs(),
    platform: process.platform,
  });

  /** Lo que la continuacion en otra CLI usa del servidor (hito 29). */
  const continueDeps: ContinueDeps = {
    registry,
    closeTab: (terminalId) => {
      dropTab(terminalId);
    },
    agents,
    index,
    pasteStore,
    // La copia propia, si tiene la sesion y sirve (D15). Con la copia apagada y
    // vacia no encuentra nada y lee el seguidor de la CLI.
    archive: { events: (agent, sessionId) => vault.handoffEvents(agent, sessionId) },
    // En la carpeta de una rama de la app, el mensaje empieza con lo mismo que
    // una conversacion nueva con el `+`: donde esta la principal (§6.38).
    branchText: (cwd) => worktrees.newSessionText(cwd),
    // Hito 62: con la misma CLI, la de una rama quitada se retoma entera en la principal.
    returnToMain: (agent, sessionId) => worktrees.returnSession(agent, sessionId),
  };

  /** El archivo se reemplazo: hay que rehacer la vista, no agregarle nada. */
  const onConversationReset = (terminalId: TerminalId): void => {
    const snapshot = conversations.getSnapshot(terminalId);
    if (snapshot === null) return;
    void defaultsFor(terminalId, snapshot.usage.lastModel).then((defaults) => {
      broadcast({
        type: 'conversation.reset',
        terminalId,
        sessionId: snapshot.sessionId,
        state: snapshot.state,
        events: snapshot.events,
        hasMore: snapshot.hasMore,
        usage: snapshot.usage,
        permissionMode: snapshot.permissionMode,
        codexPermissions: snapshot.codexPermissions,
        defaults,
        waitingFor: snapshot.waitingFor,
        // El de ahora y no el del snapshot: leer la configuracion es asincrono,
        // y un aviso que salio mientras tanto no puede quedar pisado por uno viejo.
        openToolCall: conversations.isToolCallOpen(terminalId),
        subagents: conversations.getSubagents(terminalId),
        queue: conversations.getQueue(terminalId),
        liveQuestion: conversations.getLiveQuestion(terminalId),
      });
    });
  };

  registry.on('changed', onRegistryChanged);
  registry.on('exit', onRegistryExit);
  registry.on('activity', onRegistryActivity);
  registry.on('output', onRegistryOutput);
  index.on('status', onIndexStatus);
  index.on('projects', onIndexProjects);
  conversations.on('append', onConversationAppend);
  conversations.on('state', onConversationState);
  conversations.on('reset', onConversationReset);
  conversations.on('mode', onConversationMode);
  conversations.on('codexPermissions', onConversationCodexPermissions);
  conversations.on('waiting', onConversationWaiting);
  conversations.on('toolCall', onConversationToolCall);
  conversations.on('subagents', onConversationSubagents);
  conversations.on('liveQuestion', onConversationLiveQuestion);
  conversations.on('queue', onConversationQueue);
  conversations.on('turns', onConversationTurns);
  conversations.on('plans', onConversationPlans);
  conversations.on('parts', onConversationParts);
  repos.on('status', onGitStatus);
  memory.on('status', onMemoryStatus);
  worktrees.on('changed', onWorktreesChanged);
  worktrees.on('changed', onWorktreeFoldersChanged);
  // Hito 49: un revisor empezo o termino. Las filas vuelven a preguntar, igual que con un cambio.
  worktrees.on('rows', onWorktreesChanged);

  /*
    El usuario configuro —o quito— la status line de una CLI con la app abierta:
    cambian sus capacidades, o el medidor del plan (hito 47), y todas las
    ventanas tienen que dibujar lo nuevo sin recargar. Solo sondea la
    configuracion de las CLIs encontradas. Con Claude Code sola, desde el hito
    47, es un `stat` de su `settings.json` cada 2 s (§3.2.6).
  */
  const stopAgentChanges = agents.subscribeChanges(() => {
    broadcast(agentsMessage());
    for (const tab of registry.list()) {
      if (tab.agent !== 'codex') continue;
      const snapshot = conversations.getSnapshot(tab.terminalId);
      if (snapshot === null || snapshot.sessionId.length > 0) continue;
      void defaultsFor(tab.terminalId, null).then((defaults) => {
        const current = conversations.getSnapshot(tab.terminalId);
        if (current === null || current.sessionId.length > 0) return;
        broadcast({ type: 'conversation.defaults', terminalId: tab.terminalId, defaults });
      });
    }
  });

  /*
    Los limites del plan de cada CLI encontrada que los publica (hito 47,
    §6.37). Son de la cuenta, no de una pestana: van a todas las ventanas. Las
    fuentes que sondean una carpeta solo lo hacen con alguna ventana conectada.
  */
  const planLimits = new PlanLimitsBoard(() =>
    agents
      .all()
      .flatMap(({ adapter, location }) =>
        location !== null && adapter.planLimits !== undefined ? [{ agent: adapter.id, source: adapter.planLimits }] : [],
      ),
  );
  const stopPlanLimits = planLimits.onChange(() => broadcast({ type: 'plan.limits', limits: planLimits.snapshot() }));

  // La copia propia avisa a todas las ventanas, y el servicio ya espacia los avisos.
  const stopVaultStatus = vault.onStatus((status) => broadcast({ type: 'vault.status', status }));
  // Una nota que se puso al dia con la de otra PC (§13.16): ninguna ventana la pidio, la reciben todas.
  const stopNotesReplaced = notes.onReplaced(() => broadcast({ type: 'notes.list', notes: notes.list() }));

  const stopRemoteStatus = remote.onChange(() =>
    broadcastToHost({ type: 'remote.status', status: remote.status() }),
  );

  // Ajustes (Hito 41) avisa a todas las ventanas: el nombre de la consola nueva lo usan todas.
  const onAppSettingsStatus = (settings: AppSettingsStatus): void => {
    broadcast({ type: 'settings.status', settings });
    // Hito 51: encender o apagar los mensajes programados cambia lo que hace el reloj, y lo que dice la lista.
    scheduler.publish();
    scheduler.nudge();
  };
  appSettings.on('status', onAppSettingsStatus);
  /*
    Un equipo revocado, o el acceso apagado (null): sus ventanas se cierran ya.
    Con su codigo, para que la pagina deje de reconectar y lo diga. La
    credencial ya no entra, asi que reintentar no llevaria a nada.
  */
  const stopRemoteRevoked = remote.onRevoked((deviceId) => {
    for (const [socket, id] of remoteSockets) {
      if (deviceId === null || id === deviceId) socket.close(REMOTE_REVOKED_CLOSE_CODE, 'revoked');
    }
  });

  /** Un pedido `remote.*` que fallo: un `ServerTextError` trae el texto para el usuario. */
  const sendRemoteError = (socket: WebSocket, error: unknown): void => {
    if (error instanceof ServerTextError) {
      sendError(socket, 'remote-failed', error.text);
      return;
    }
    const detail = error instanceof Error ? error.message : String(error);
    console.warn('[remote] a request failed:', detail);
    sendError(socket, 'remote-failed', serverText('remoteFailed'), detail);
  };

  /**
   * Un pedido `vault.*` que fallo. Un `VaultError` trae el texto para el
   * usuario; cualquier otra cosa es un error de disco o de lectura, que va en
   * el detalle.
   */
  const sendVaultError = (socket: WebSocket, error: unknown): void => {
    if (error instanceof VaultError) {
      sendError(socket, 'vault-failed', error.text);
      return;
    }
    const detail = error instanceof Error ? error.message : String(error);
    console.warn('[vault] a request failed:', detail);
    sendError(socket, 'vault-failed', serverText('vaultFailed'), detail);
  };

  /**
   * Un pedido `location.*` que fallo. Un `ProjectLocationError` trae el texto
   * para el usuario; cualquier otra cosa es un error de disco o de lectura, que
   * va en el detalle. Siempre con el `requestId` de quien lo pidio.
   */
  const sendLocationError = (socket: WebSocket, error: unknown, requestId: string): void => {
    if (error instanceof ProjectLocationError) {
      sendError(socket, 'location-failed', error.text, undefined, requestId);
      return;
    }
    const detail = error instanceof Error ? error.message : String(error);
    console.warn('[locations] a request failed:', detail);
    sendError(socket, 'location-failed', serverText('operationFailed', { detail }), detail, requestId);
  };

  // ---- upgrade ----

  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    let pathname: string;
    try {
      pathname = new URL(request.url ?? '/', `http://${request.headers.host ?? '127.0.0.1'}`)
        .pathname;
    } catch {
      return;
    }

    // Cualquier otra ruta es de Vite. Si destruimos el socket aca, rompemos el HMR.
    if (pathname !== WS_PATH) return;

    const authorization = authorizeRequest(request, port, token, remote.verifier());
    if (!authorization.ok) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      console.warn(`[security] upgrade rejected on ${WS_PATH}: ${authorization.reason}`);
      return;
    }

    wss.handleUpgrade(request, socket, head, (client) => {
      wss.emit('connection', client, request, authorization.credential);
    });
  };

  httpServer.on('upgrade', onUpgrade);

  // ---- conexiones ----

  wss.on('connection', (socket: WebSocket, _request: IncomingMessage, credential: Credential) => {
    clients.add(socket);
    // Con que entro esta ventana decide que se le atiende (`remoteRefusal`).
    const deviceId = credential.kind === 'device' ? credential.deviceId : null;
    if (deviceId !== null) {
      remoteSockets.set(socket, deviceId);
      remote.noteConnected(deviceId);
    }

    // Un oyente por socket. Se engancha y desengancha de terminales concretas
    // sin que ninguna se entere de que hubo una reconexion.
    const listener: OutputListener = (terminalId, chunk) => {
      send(socket, { type: 'terminal.output', terminalId, data: chunk });
    };

    // Conversaciones y repos que sigue **este** socket. Se sueltan al cerrarse,
    // para que el seguimiento se apague cuando no queda nadie mirando.
    const subscriptions = new Set<TerminalId>();
    const gitSubscriptions = new Set<TerminalId>();
    const memorySubscriptions = new Set<TerminalId>();
    /*
      Los selectores de carpeta son **de este socket** y mueren con el. No hay
      nada que sobreviva a la conexion que los pidio: sin `pickerId` vivo, el
      servidor no lista nada.
    */
    const pickers = new DirectoryPickers(agents.protectedDirs());
    /*
      La carpeta nueva que esta ventana eligio para ubicar un proyecto (hito 56),
      guardada aca hasta que confirma: el selector se cierra al elegir, y el
      cliente no puede nombrar una ruta. Una vista previa nueva reemplaza a la
      anterior; confirmar la usa una sola vez.
    */
    const pendingLocation = new PendingLocationPreview();
    /*
      Las mismas carpetas, para Archivos (Hito 46): el arbol no las lista y nada
      de adentro se lee ni se escribe, aunque caigan dentro del proyecto.
    */
    const folders = cliFolders(agents.protectedDirs());
    /** La busqueda global en curso de este socket: una nueva o el cierre la cancelan. */
    const globalSearch = new GlobalSearchSlot();

    /**
     * `cwd` de una pestana viva.
     *
     * Toda ruta que llega del cliente se resuelve contra esto. Si la pestana ya
     * no existe, no hay `cwd` contra el cual validar y la peticion se rechaza:
     * nunca se cae a un directorio por defecto.
     */
    const cwdOf = (terminalId: TerminalId): string | null => {
      const descriptor = registry.get(terminalId);
      if (descriptor === null || descriptor.cwd.length === 0) return null;
      return descriptor.cwd;
    };

    /**
     * Como lee la pagina las rutas que nombra el agente en una pestana
     * (§6.33.1): su carpeta, el sistema de este servidor y su CLI. null si la
     * pestana ya no esta.
     */
    const namedRootOf = (terminalId: TerminalId): ProjectRoot | null => {
      const descriptor = registry.get(terminalId);
      if (descriptor === null || descriptor.cwd.length === 0) return null;
      return descriptor.agent === null
        ? { cwd: descriptor.cwd, platform: process.platform }
        : { cwd: descriptor.cwd, platform: process.platform, agent: descriptor.agent };
    };

    const sendPathError = (error: unknown, fallback: ServerText): void => {
      if (error instanceof InvalidPathError) {
        sendError(socket, 'invalid-path', error.text);
        return;
      }
      sendError(
        socket,
        'read-failed',
        fallback,
        error instanceof Error ? error.message : String(error),
      );
    };

    const sendNotesError = (error: unknown): void => {
      if (error instanceof NotesError) {
        sendError(socket, 'notes-failed', error.text);
        return;
      }
      sendError(
        socket,
        'internal',
        serverText('noteSaveFailed'),
        error instanceof Error ? error.message : String(error),
      );
    };

    /**
     * Errores de `memory.*`. Lo que rechaza el guardia de rutas es
     * `invalid-path`; lo demas, `memory-failed` con su mensaje, que el puente
     * escribe para mostrarse tal cual.
     */
    const sendMemoryError = (error: unknown, requestId: string | undefined): void => {
      if (error instanceof UnknownTerminalError) {
        sendError(socket, 'unknown-terminal', serverText('terminalGone'), undefined, requestId);
        return;
      }
      if (error instanceof InvalidPathError) {
        sendError(socket, 'invalid-path', error.text, undefined, requestId);
        return;
      }
      const detail = error instanceof Error ? error.message : String(error);
      sendError(
        socket,
        'memory-failed',
        error instanceof MemoryBridgeError ? error.text : serverText('operationFailed', { detail }),
        detail,
        requestId,
      );
    };

    send(socket, {
      type: 'hello',
      protocolVersion: PROTOCOL_VERSION,
      agents: agents.list(),
      defaultAgent: agents.defaultAgent(),
      platform: process.platform,
      defaultCwd,
      shellName: appSettings.currentShell()?.name ?? null,
      remoteClient: deviceId !== null,
      fileCheck: true,
      fileWrite: true,
      namedPaths: true,
      helpProject: helpProject.info(),
    });
    send(socket, terminalListMessage());
    /*
      Lo que ya se sabe de cada pestana. La actividad viaja por evento, y sin
      esto una recarga dejaba sin punto a toda pestana que no cambiara de estado
      despues —con una CLI que no publica su estado, para siempre—.
    */
    for (const entry of registry.activitySnapshot()) {
      send(socket, { type: 'terminal.activity', ...entry });
    }
    send(socket, { type: 'index.status', status: index.getStatus() });
    send(socket, { type: 'index.projects', projects: index.getProjects(), replace: true });
    // Las ramas aparte de la app con su carpeta (29-11-2026): el `+` de la barra pregunta en cual abrir.
    sendWorktreeFolders(socket);
    send(socket, { type: 'notes.list', notes: notes.list() });
    /*
      Los borradores del cuadro de cada pestana (§6.29), vacios incluidos: es la
      foto con la que la pagina sabe si se perdio algo mientras estuvo sin
      conexion. Va aunque no haya pestanas: tambien le dice que este servidor
      los guarda, y solo desde ahi manda los suyos.
    */
    send(socket, { type: 'composer.drafts', drafts: draftEntriesOf(registry.list(), drafts) });
    // La sugerencia de la CLI de cada pestana que tiene una (hito 53, §5.3.2): un F5 no la pierde.
    for (const entry of suggestions.snapshot()) send(socket, { type: 'composer.suggestion', ...entry });
    // Y la charla en vivo que se pidio colgar y sigue abierta (§5.3.3): recargar la pagina no apaga el microfono.
    for (const [terminalId, wait] of hangingUp) send(socket, hangUpStatus(terminalId, wait));
    // El narrador (hito 57), aunque este apagado: tambien le dice que este servidor lo tiene.
    send(socket, { type: 'narrator.state', narrator: narrator.current() });
    // Los mensajes programados (hito 51), aunque no haya: tambien le dice que este servidor los tiene.
    send(socket, { type: 'schedule.list', messages: scheduler.snapshot() });
    send(socket, { type: 'vault.status', status: vault.status() });
    if (deviceId === null) send(socket, { type: 'remote.status', status: remote.status() });
    send(socket, { type: 'settings.status', settings: appSettings.status() });
    // Lo que ya se sabe del plan de cada CLI; lo que llegue despues va por `onChange`.
    planLimits.retain();
    const knownLimits = planLimits.snapshot();
    if (knownLimits.length > 0) send(socket, { type: 'plan.limits', limits: knownLimits });

    socket.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
      const text = Array.isArray(raw)
        ? Buffer.concat(raw).toString('utf8')
        : Buffer.from(raw as Buffer).toString('utf8');

      const message = parseClientMessage(text);
      if (message === null) {
        debugLog('socket', `message rejected: ${text.slice(0, 160)}`);
        sendError(socket, 'bad-message', serverText('badMessage'));
        return;
      }
      if (message.type !== 'input') debugLog('socket', `received ${message.type}`);

      // Antes de atender nada: lo que a un equipo remoto no se le atiende (hito 37).
      const refusal = remoteRefusal(message.type, deviceId !== null);
      if (refusal !== null) {
        sendError(socket, 'remote-refused', refusal);
        return;
      }

      switch (message.type) {
        case 'input':
          // Sin filtrar: Ctrl+V, Alt+V, Esc Esc y compania tienen que llegar
          // intactos o la CLI pierde funcionalidad.
          //
          // A una pestana sin proceso no se le escribe, y **no se avisa**: la
          // terminal manda todo lo que produce xterm —una tecla de mas justo al
          // cerrarse la CLI, o algo que la terminal contesta sola— y el cartel
          // de error quedaba arriba sin tener que ver con nada que el usuario
          // hubiera pedido. Que no hay CLI ya lo dicen el nombre tachado, el
          // punto y "Abrir CLI". El aviso sigue para lo que manda el cuadro.
          // Salvo el foco que reporta la terminal de la pagina, con una CLI que recibe el de la pestana (hito 53).
          if (tabFocus.isFocusReport(message.terminalId, message.data)) break;
          if (!registry.write(message.terminalId, message.data) && registry.get(message.terminalId) === null) {
            sendError(socket, 'unknown-terminal', serverText('terminalGone'));
          }
          // Un Ctrl+C tecleado cuenta para la separacion de la tecla de vaciar (hito 43).
          if (message.data.includes(CLEAR_EDITOR)) queuedSubmits.noteClearKey(message.terminalId, Date.now());
          break;

        case 'agent.voice': {
          const descriptor = registry.get(message.terminalId);
          if (descriptor === null) {
            sendError(socket, 'unknown-terminal', serverText('terminalGone'));
            break;
          }
          if (descriptor.kind !== 'agent' || !descriptor.alive || descriptor.sleeping) break;
          if (message.action === 'start') {
            startNativeVoice(socket, message.terminalId, message.mode);
          } else {
            const held = nativeVoice.held(message.terminalId, socket, message.mode);
            const stopped = nativeVoice.stopRecording(message.terminalId, socket, message.mode, message.action === 'cancel');
            // La termina quien mira la pantalla, que avisa cuando de verdad termino (`followCommandVoice`).
            if (stopped === 'following') break;
            const dictation = adapterOf(message.terminalId)?.nativeVoiceDictation;
            if (stopped === 'recorded' && held !== null && holdsKey(dictation)) {
              // Lo dictado sale de la caja de la CLI hacia el cuadro (§5.3.3).
              void deliverDictation(socket, message.terminalId, message.mode, dictation, held);
            } else {
              send(socket, { type: 'agent.voice.status', terminalId: message.terminalId, mode: message.mode, active: false });
            }
          }
          break;
        }

        /*
          Un mensaje del cuadro de escritura.

          Va aparte de `input` porque no son teclas: hay que guardar las
          imagenes en disco antes de poder nombrarlas, y eso es asincrono. El
          orden importa —las rutas se arman en el orden en que se pegaron— asi
          que las escrituras van en serie y no en paralelo.

          Y va por la fila de la terminal, guardado de imagenes incluido: un
          mensaje con una captura que tarda en guardarse no puede quedar detras
          del que se mando despues.
        */
        case 'agent.submit': {
          const { terminalId, text, images } = message;
          /*
            Con `requestId`, el envio se contesta una sola vez (§6.30): entregado
            si se escribio hasta el Enter, no entregado por cualquier otra
            salida. El motivo de un rechazo sigue llegando en su `error`.
          */
          let settled = false;
          const settle = (delivered: boolean): void => {
            if (settled || message.requestId === undefined) return;
            settled = true;
            send(socket, { type: 'agent.submitted', terminalId, requestId: message.requestId, delivered });
          };
          /*
            Lo que el cuadro mando ya no es un borrador (§6.29), llegue o no a
            la CLI: el cuadro se vacio al mandarlo, y lo guardado tiene que decir
            lo mismo. Si no, volveria al dia siguiente un mensaje ya enviado.

            Salvo lo que no salio del cuadro (`keepDraft`): el comando de un
            combo no puede llevarse lo que el usuario venia escribiendo.
          */
          const clearsDraft = submitClearsDraft(message);
          const submittedTab = registry.get(terminalId);
          const submittedOwner = draftOwnerOf(submittedTab);
          if (clearsDraft && submittedOwner !== null) drafts.delete(submittedOwner);
          /*
            Y lo dice a todas las ventanas (09-10-2026): las demas vacian su
            cuadro, y la que lo mando sabe que lo que llegue despues ya no es de
            antes del envio.
          */
          if (clearsDraft && submittedTab !== null) {
            broadcast({
              type: 'composer.drafts',
              drafts:
                submittedOwner === null
                  ? [{ terminalId, draft: { text: '', pasted: [] } }]
                  : draftEntriesOf(registry.list(), drafts, submittedOwner),
            });
          }
          const files = message.files ?? [];
          if (files.length > MAX_FILES_PER_SUBMIT) {
            sendError(
              socket,
              'submit-failed',
              serverText('filesPerMessage', { max: MAX_FILES_PER_SUBMIT }),
            );
            settle(false);
            break;
          }
          if (images.length > MAX_IMAGES_PER_SUBMIT) {
            sendError(
              socket,
              'submit-failed',
              serverText('imagesPerMessage', { max: MAX_IMAGES_PER_SUBMIT }),
            );
            settle(false);
            break;
          }
          // Sin imagenes no hay nada que comprobar: el texto va igual.
          if (
            images.length > 0 &&
            imageStyleFor(socket, terminalId, serverText('imagesUnsupported')) === null
          ) {
            settle(false);
            break;
          }

          /*
            Las guardas que no dejan escribir sobre un menu (§10.8, R27-2, D12 y
            el dialogo del arranque, §12.14) y el trabajo en la fila viven en
            `submit-message.ts` desde el hito 52: el reloj de los mensajes
            programados pasa por las mismas. Un rechazo se contesta en el acto,
            antes de encolar, como siempre.
          */
          const submitting = adapterOf(terminalId);
          const plan = prepareSubmit(submitDeps, terminalId);
          if ('refusal' in plan) {
            sendError(socket, 'submit-failed', plan.refusal);
            settle(false);
            break;
          }
          void runSubmit(submitDeps, plan, {
            text,
            imageCount: images.length,
            send: message.send !== false,
            write: pieceWriter(socket, terminalId),
            onWritten: (outcome) => {
              settle(outcome === 'written');
              // La sugerencia que habia ya se uso o se descarto (hito 53).
              if (outcome === 'written') suggestions.submitted(terminalId);
            },
            prepare: async (input) => {
              const imagePaths: string[] = [];
              try {
                for (const image of images) {
                  const stored = await pasteStore.save(terminalId, image.mediaType, image.data);
                  imagePaths.push(stored.path);
                }
              } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                sendError(
                  socket,
                  'submit-failed',
                  error instanceof PasteImageError ? error.text : serverText('pasteImageFailed'),
                  detail,
                );
                return null;
              }

              /*
                Los archivos adjuntos (hito 33, §6.21), despues de las imagenes
                y en el mismo turno de la fila. Se nombran por ruta dentro del
                texto, con la forma que esa CLI ya usa para el transcript de una
                continuacion (D18): no hace falta una capacidad, las cuatro la
                declaran.
              */
              const attachmentLines: string[] = [];
              try {
                for (const file of files) {
                  const stored = await pasteStore.saveAttachment(terminalId, file.name, file.data);
                  attachmentLines.push(
                    attachmentLine(file.name, stored.bytes, attachmentReference(stored.path, input.transcriptReference)),
                  );
                }
              } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                sendError(
                  socket,
                  'submit-failed',
                  error instanceof PasteFileError ? error.text : serverText('attachmentSaveFailed'),
                  detail,
                );
                return null;
              }
              return { fullText: textWithAttachments(text, attachmentLines), imagePaths };
            },
          })
            .then((result) => {
              // Descartado por una interrupcion antes de empezar, o cortado a mitad.
              if (result.kind === 'dropped' || result.kind === 'interrupted') {
                sendError(socket, 'submit-failed', serverText('submitInterrupted'));
              }
              // Lo escrito en la caja de la CLI no se pudo apartar (§5.3.1): no se pego nada.
              if (result.kind === 'cli-draft') {
                // El comando de un combo no salio del cuadro: no vuelve a el, y el aviso no lo dice.
                const label = submitting?.label ?? '';
                sendError(socket, 'submit-failed', clearsDraft ? serverText('submitCliDraft', { label }) : serverText('submitCliDraftCommand', { label }));
                if (clearsDraft) send(socket, { type: 'composer.prefill', terminalId, text, reason: 'send-failed', ...(message.requestId ? { requestId: message.requestId } : {}) });
              }
              if (result.kind === 'blocked' && result.byDialog) {
                sendError(socket, 'submit-failed', serverText('submitStartupDialog', { label: submitting?.label ?? '' }));
                // Lo que salio del cuadro vuelve a el; un comando de un combo no salio de ahi.
                if (clearsDraft) send(socket, { type: 'composer.prefill', terminalId, text, reason: 'not-ready', ...(message.requestId ? { requestId: message.requestId } : {}) });
              } else if (result.kind === 'blocked') {
                sendError(
                  socket,
                  'submit-failed',
                  result.starting
                    ? serverText('submitStartupPending', { label: submitting?.label ?? '' })
                    : result.unknownActivity
                    ? serverText('submitUnknownActivity', { label: submitting?.label ?? '' })
                    : result.waitingNow
                    ? submitting === null
                      ? serverText('submitStoppedWaitingNoLabel')
                      : serverText('submitStoppedWaiting', { label: submitting.label })
                    : submitting === null
                      ? serverText('submitStoppedToolNoLabel')
                      : serverText('submitStoppedTool', { label: submitting.label }),
                );
              }
            })
            // Lo que no llego al Enter se contesta como no entregado.
            .finally(() => settle(false));
          break;
        }

        case 'agent.codexQueue': {
          const { terminalId, requestId, text } = message;
          void (async () => {
            const descriptor = registry.get(terminalId);
            const sessionId = descriptor?.sessionId ?? '';
            const submittedOwner = draftOwnerOf(descriptor);
            const submittedDraft = submittedOwner === null ? null : drafts.get(submittedOwner);
            let result: 'queued' | 'failed' | 'unavailable' | 'not-busy' = 'unavailable';
            const adapter = adapterOf(terminalId);
            if (
              descriptor !== null &&
              descriptor.kind === 'agent' &&
              descriptor.alive &&
              descriptor.agent === 'codex' &&
              adapter?.capabilities.codexNativeQueue === true &&
              adapter.queueText !== undefined &&
              /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId) &&
              text.trim().length > 0 &&
              text.length <= CODEX_QUEUE_MAX_TEXT_LENGTH
            ) {
              if (codexQueuePending.has(terminalId)) {
                result = 'not-busy';
              } else {
                codexQueuePending.add(terminalId);
                try {
                  const launchedAt = registry.launchedAtOf(terminalId);
                  const openTurn = launchedAt !== null && await conversations.checkOpenTurn(terminalId, launchedAt);
                  const current = registry.get(terminalId);
                  if (current === null || !current.alive || current.sessionId !== sessionId) {
                    result = 'unavailable';
                  } else if (
                    (registry.activityOf(terminalId) !== 'busy' && !openTurn) ||
                    conversations.getWaitingFor(terminalId) !== null
                  ) {
                    result = 'not-busy';
                  } else {
                    await adapter.queueText({ cwd: current.cwd, sessionId }, text);
                    result = 'queued';
                    conversations.noteCodexQueued(terminalId, sessionId, { text, at: Date.now() });
                    const currentOwner = draftOwnerOf(current);
                    const currentDraft = submittedOwner === null ? null : drafts.get(submittedOwner);
                    if (
                      currentOwner?.agent === submittedOwner?.agent &&
                      currentOwner?.sessionId === submittedOwner?.sessionId &&
                      currentDraft !== null &&
                      submittedDraft !== null &&
                      sameComposerDraft(currentDraft, submittedDraft)
                    ) clearComposerDraft(terminalId);
                  }
                } catch {
                  // La salida del CLI puede contener texto privado del mensaje: no se registra ni se reenvia.
                  result = 'failed';
                } finally {
                  codexQueuePending.delete(terminalId);
                }
              }
            }
            send(socket, { type: 'agent.codexQueueResult', terminalId, sessionId, requestId, result });
          })();
          break;
        }

        /*
          Una respuesta a la pregunta de eleccion que la CLI tiene abierta.

          Lo que llega son indices contra la pregunta que este mismo servidor
          mando; las teclas las arma `buildAnswerKeys`. Se comprueban las dos
          cosas antes de escribir nada, porque escribir de mas en una pty no se
          deshace: que la pregunta abierta sea **esta** —si no, el usuario ya
          contesto desde la solapa CLI y los numeros entrarian en el prompt— y
          que lo elegido case con su forma.
        */
        case 'agent.answer': {
          // Una CLI cuyas preguntas no se contestan con esta secuencia no
          // recibe ninguna tecla: se contesta en su solapa CLI.
          const answering = adapterOf(message.terminalId);
          if (answering !== null && !answering.capabilities.questionCards) {
            sendError(
              socket,
              'agent-unsupported',
              serverText('answersUnsupported'),
            );
            break;
          }
          /*
            Una CLI que contesta por su API (hito 29, D10: OpenCode por
            `serve`). No escribe en la pty, y por eso va fuera de la fila de
            escritura: una respuesta no tiene que esperar a que termine de
            pegarse un mensaje. La pregunta abierta la confirma la propia CLI en
            el momento, con la carpeta de la pestana (A1); un fallo al mandar
            (una version sin esa ruta, el `serve` caido) tambien es
            `answer-failed`, y la tarjeta se reabre.
          */
          const channel = answering?.questions;
          if (channel !== undefined) {
            const descriptor = registry.get(message.terminalId);
            if (descriptor === null) {
              sendError(socket, 'unknown-terminal', serverText('terminalGone'));
              break;
            }
            const { terminalId, toolUseId, selections } = message;
            void (async () => {
              try {
                const failure = answerFailureText(
                  await channel.answer({ cwd: descriptor.cwd, sessionId: descriptor.sessionId }, toolUseId, selections),
                );
                if (failure !== null) sendError(socket, 'answer-failed', failure);
              } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                debugLog('socket', `API answer in ${terminalId.slice(0, 8)}: ${error instanceof Error ? error.name : 'error'}`);
                sendError(
                  socket,
                  'answer-failed',
                  serverText('answerSendFailed'),
                  detail,
                );
              }
            })();
            break;
          }

          const interruptedAnswer = (): void =>
            sendError(socket, 'answer-failed', serverText('answerInterrupted'));

          /*
            La pregunta leida de la pantalla (§5.5.4). La CLI todavia no la
            escribio en el historial, asi que su id es de la app. Se contesta
            con las teclas de siempre, pero antes, dentro del turno de la fila,
            se relee la pantalla: si la pregunta ya no es esa, o el menu esta
            tocado en la solapa CLI, no se escribe nada. Leer bien no alcanza:
            lo que la hace segura es releer.
          */
          if (message.toolUseId.startsWith(LIVE_QUESTION_ID_PREFIX)) {
            void writeQueue.enqueue(
              message.terminalId,
              async (lane) => {
                const live = conversations.getLiveQuestion(message.terminalId);
                if (live === null || live.toolUseId !== message.toolUseId) {
                  sendError(socket, 'answer-failed', ANSWER_NOT_PENDING_TEXT);
                  return;
                }
                const shape = live.questions.map((question) => ({
                  multiSelect: question.multiSelect,
                  optionCount: question.options.length,
                }));
                const keys = answering?.screenQuestions?.answerKeys
                  ? answering.screenQuestions.answerKeys(shape, message.selections, live.questions)
                  : buildAnswerKeys(shape, message.selections);
                if (keys === null) {
                  sendError(socket, 'answer-failed', answerKeysRefusal(shape, message.selections));
                  return;
                }
                const check = await conversations.verifyLiveQuestion(message.terminalId, message.toolUseId);
                if (check !== 'ok') {
                  sendError(socket, 'answer-failed', check === 'gone' ? ANSWER_NOT_PENDING_TEXT : ANSWER_MENU_CHANGED_TEXT);
                  return;
                }
                const outcome = await lane.writePieces(keys, answering?.screenQuestions?.keyIntervalMs ?? ANSWER_KEY_INTERVAL_MS, answerWriter(socket, message.terminalId));
                if (outcome === 'interrupted') interruptedAnswer();
              },
              { onDropped: interruptedAnswer },
            );
            break;
          }

          /*
            La comprobacion va dentro del turno de la fila, justo antes de
            escribir: si habia algo mandandose delante, la pregunta pudo
            cerrarse mientras tanto.
          */
          void writeQueue.enqueue(
            message.terminalId,
            async (lane) => {
              const pending = conversations.getPendingQuestion(message.terminalId);
              if (pending === null || pending.toolUseId !== message.toolUseId) {
                sendError(socket, 'answer-failed', ANSWER_NOT_PENDING_TEXT);
                return;
              }

              const shape = pending.questions.map((question) => ({
                multiSelect: question.multiSelect,
                optionCount: question.options.length,
              }));
              const keys = buildAnswerKeys(shape, message.selections);
              if (keys === null) {
                sendError(socket, 'answer-failed', answerKeysRefusal(shape, message.selections));
                return;
              }
              /*
                Si la pantalla se puede leer, tambien se relee (§5.5.4): la CLI
                a veces escribe la pregunta antes de que se conteste, y el menu
                pudo tocarse en la solapa CLI. Lo que no se puede leer (varias
                preguntas) se contesta como siempre.
              */
              const screen = await conversations.checkHistoryQuestion(message.terminalId, pending);
              if (screen === 'changed' || screen === 'touched' || screen === 'gone') {
                sendError(socket, 'answer-failed', ANSWER_MENU_CHANGED_TEXT);
                return;
              }
              /*
                Las teclas van espaciadas, y no es cortesia: mandadas en un solo
                write el menu de la CLI se queda a mitad y no responde nada
                (medido; ver `ANSWER_KEY_INTERVAL_MS`). Una interrupcion corta
                las que faltan: despues de un Esc el menu ya no esta, y los
                numeros entrarian sueltos en el prompt.
              */
              const outcome = await lane.writePieces(
                keys,
                ANSWER_KEY_INTERVAL_MS,
                answerWriter(socket, message.terminalId),
              );
              if (outcome === 'interrupted') interruptedAnswer();
            },
            { onDropped: interruptedAnswer },
          );
          break;
        }

        case 'agent.codexPermissions': {
          const { terminalId, requestId, preset } = message;
          const reply = (status: 'written' | 'blocked' | 'failed', reason?: CodexPermissionBlockReason): void => {
            send(socket, {
              type: 'agent.codexPermissions.result',
              terminalId,
              requestId,
              preset,
              status,
              ...(reason === undefined ? {} : { reason }),
            });
          };
          const tab = registry.get(terminalId);
          const adapter = adapterOf(terminalId);
          const command = codexPermissionCommand(preset);
          if (tab === null || !tab.alive) {
            reply('blocked', 'gone');
            break;
          }
          if (tab.kind !== 'agent' || tab.agent !== 'codex' || adapter?.capabilities.codexPermissions !== true || command === null) {
            reply('blocked', 'unsupported');
            break;
          }
          if (tab.review) {
            reply('blocked', 'review');
            break;
          }
          if (codexPermissionRequests.has(terminalId)) {
            reply('blocked', 'busy');
            break;
          }
          codexPermissionRequests.add(terminalId);
          void (async () => {
            const plan = prepareSubmit(submitDeps, terminalId);
            if ('refusal' in plan) {
              reply('blocked', conversations.getWaitingFor(terminalId) !== null ? 'waiting' : 'tool-pending');
              return;
            }

            let reason: CodexPermissionBlockReason = 'failed';
            const normalGuard = plan.pieceGuard;
            const emptyBox = async (): Promise<boolean> => {
              const screen = registry.watchScreen(terminalId);
              try {
                return screen !== null && codexPermissionComposerScreen(await screen.lines());
              } finally {
                screen?.dispose();
              }
            };
            plan.pieceGuard = async (written): Promise<boolean> => {
              const current = registry.get(terminalId);
              const currentAdapter = adapterOf(terminalId);
              if (current === null || !current.alive) { reason = 'gone'; return false; }
              if (current.kind !== 'agent' || current.agent !== 'codex' || currentAdapter?.capabilities.codexPermissions !== true) {
                reason = 'unsupported';
                return false;
              }
              if (current.review) { reason = 'review'; return false; }
              const activity = registry.activityOf(terminalId);
              if (activity === 'waiting') { reason = 'waiting'; return false; }
              const launchedAt = registry.launchedAtOf(terminalId);
              if (launchedAt === null) { reason = 'gone'; return false; }
              if (conversations.getWaitingFor(terminalId) !== null || await conversations.checkWaitingFor(terminalId) !== null) {
                reason = 'waiting';
                return false;
              }
              // Con el comando ya escrito decide la guarda de siempre, que espera mientras Codex lo dibuja (§10.27).
              if (written.length === 0 && !(await emptyBox())) { reason = 'not-ready'; return false; }
              if (normalGuard !== undefined && !(await normalGuard(written))) {
                const notReady = plan.stoppedByDialog() || plan.stoppedByStartup() || plan.stoppedByUnknownActivity();
                reason = plan.stoppedByWaiting() ? 'waiting' : notReady ? 'not-ready' : 'tool-pending';
                return false;
              }
              return true;
            };

            const result = await runSubmit(submitDeps, plan, {
              text: command,
              imageCount: 0,
              send: true,
              prepare: async () => ({ fullText: command, imagePaths: [] }),
              write: pieceWriter(socket, terminalId),
            });
            if (result.kind === 'written') reply('written');
            else if (result.kind === 'blocked') reply('blocked', reason);
            else if (result.kind === 'cli-draft') reply('blocked', 'not-ready');
            else if (result.kind === 'refused') reply('blocked', 'tool-pending');
            else reply('failed', 'failed');
          })()
            .catch((error: unknown) => {
              console.warn(`[codex-permissions] ${terminalId.slice(0, 8)}:`, error);
              reply('failed', 'failed');
            })
            .finally(() => codexPermissionRequests.delete(terminalId));
          break;
        }

        /*
          Cambiar el modo de permiso de la pestana.

          No hay comando de barra que lo haga (medido contra la CLI 2.1.260):
          la unica via en una sesion viva es `shift+tab`, que cicla. Por eso el
          servidor calcula cuantas pulsaciones hacen falta desde el modo en el
          que cree que esta la pestana, y por eso van espaciadas igual que las
          respuestas: son teclas que mueven un estado, no texto.

          Si el destino no esta en el ciclo no se escribe nada. Mandar
          `shift+tab` sin saber a donde lleva deja al usuario en un modo que no
          pidio, que es peor que no hacer nada.
        */
        case 'agent.mode': {
          const descriptor = registry.get(message.terminalId);
          if (descriptor === null) {
            sendError(socket, 'unknown-terminal', serverText('terminalGone'));
            break;
          }
          /*
            El ciclo es de la CLI de la pestana. Una que no lo declara —o una
            consola, que no tiene CLI— no recibe ninguna tecla: contar
            pulsaciones sobre un ciclo que no existe deja a la pestana donde
            nadie pidio.
          */
          const cycle = adapterOf(message.terminalId)?.capabilities.permissionCycle ?? null;
          if (cycle === null) {
            sendError(socket, 'agent-unsupported', serverText('modesUnsupported'));
            break;
          }
          // Hito 68: entrar o salir de `bypassPermissions` relanza la CLI en la misma conversacion.
          const wantsBypass = message.mode === 'bypassPermissions';
          const isBypass = descriptor.launchMode === 'bypassPermissions';
          if (wantsBypass || isBypass) {
            if (wantsBypass && cycle.bypassOption !== true) {
              sendError(socket, 'agent-unsupported', serverText('modesUnsupported'));
              break;
            }
            if (wantsBypass && isBypass) break;
            if (tabStartsReadOnly(descriptor)) {
              sendError(socket, 'agent-unsupported', serverText('modesUnsupported'));
              break;
            }
            if (
              conversations.getWaitingFor(message.terminalId) !== null ||
              registry.activityOf(message.terminalId) === 'busy'
            ) {
              sendError(socket, 'mode-failed', serverText('modeBusy'));
              break;
            }
            const targetId = message.terminalId;
            const targetMode = message.mode;
            void registry.relaunchWithMode(targetId, targetMode).catch((error: unknown) => {
              const detail = error instanceof TerminalOpenError ? error.text : serverText('relaunchCloseFailed');
              sendError(socket, 'mode-failed', detail);
            });
            break;
          }
          /*
            Sin suscripcion el hub no sabe nada de la pestana, y ahi esta donde
            la lanzo la aplicacion: el modo de arranque de su CLI, o el de solo
            lectura en una pestana de revision (hito 49).
          */
          const capabilities = adapterOf(message.terminalId)?.capabilities ?? null;
          const current =
            conversations.getPermissionMode(message.terminalId) ??
            (capabilities === null
              ? cycle.launchMode
              : (launchModeFor(capabilities, tabStartsReadOnly(registry.get(message.terminalId))) ?? cycle.launchMode));
          /*
            Las pulsaciones se cuentan sobre el ciclo de la CLI de la pestana,
            y con una CLI cuya tecla aprueba lo pendiente no se escribe nada
            mientras haya una confirmacion abierta (ver `planModeChange`).
          */
          const plan = planModeChange({
            cycle,
            current,
            target: message.mode,
            waitingFor: conversations.getWaitingFor(message.terminalId),
          });
          if (plan.kind === 'none') break;
          if (plan.kind === 'refused') {
            sendError(socket, 'mode-failed', plan.text);
            break;
          }
          /*
            Con una CLI cuyo ciclo no es siempre el mismo, contar lleva a un
            modo que nadie pidio: se aprieta de a una mirando la pantalla
            (20-12-2026, §5.4.2). Por la fila y sin cortarse, como lo de abajo.
            El combo muestra el pedido enseguida, y al terminar, el real.
          */
          const readMode = adapterOf(message.terminalId)?.readMode;
          if (readMode !== undefined) {
            const { terminalId, mode: target } = message;
            if (registry.get(terminalId)?.alive !== true) {
              sendError(socket, 'terminal-asleep', serverText('terminalAsleep'));
              break;
            }
            const turn = conversations.holdPermissionMode(terminalId, target);
            void writeQueue.enqueue(
              terminalId,
              async () => {
                let outcome: ModeCycleOutcome = { kind: 'failed', reason: 'gone', mode: null };
                const screen = registry.watchScreen(terminalId);
                try {
                  if (screen !== null) {
                    outcome = await cycleToMode({
                      io: {
                        write: (data) => registry.write(terminalId, data),
                        screen: () => screen.lines(),
                        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
                        now: Date.now,
                      },
                      read: readMode,
                      key: SHIFT_TAB,
                      target,
                      joinUntil: (registry.launchedAtOf(terminalId) ?? 0) + MODE_JOIN_WINDOW_MS,
                    });
                  }
                } catch (error) {
                  console.warn(`[mode] ${terminalId.slice(0, 8)}:`, error);
                } finally {
                  screen?.dispose();
                  conversations.settlePermissionMode(terminalId, outcome.mode ?? current, turn);
                }
                debugLog('write', `mode of ${terminalId.slice(0, 8)} to ${target}: ${JSON.stringify(outcome)}`);
                if (outcome.kind === 'failed') {
                  sendError(socket, 'mode-failed', modeCycleFailureText(outcome.reason, cycle.keyLabel));
                }
              },
              { interruptible: false },
            );
            break;
          }
          const { keys } = plan;
          /*
            Se anota a donde vamos **antes** de escribir, no despues: el
            archivo no lo va a decir hasta que la CLI procese un turno, y sin
            esto dos cambios seguidos partirian los dos del mismo lugar.
          */
          conversations.setPermissionMode(message.terminalId, message.mode);
          /*
            Por la fila, para no intercalarse con un envio, pero sin dejarse
            cortar por una interrupcion: un Esc no mueve el modo, y cortar las
            pulsaciones a mitad dejaria la pestana en un modo intermedio que
            nadie pidio y que no es el que se acaba de anotar.
          */
          void writeQueue.enqueue(
            message.terminalId,
            async (lane) => {
              await lane.writePieces(keys, ANSWER_KEY_INTERVAL_MS, pieceWriter(socket, message.terminalId));
            },
            { interruptible: false },
          );
          break;
        }

        /*
          Esconder de la barra lateral, o volver a mostrar. No borra nada: el
          `.jsonl` es de la CLI y de `~/.claude/` solo leemos (CLAUDE.md 2.1).

          Una sesion con pestana abierta no se archiva. Esconder de la lista lo
          que se esta usando deja al usuario sin la fila que explica la pestana
          que tiene delante, y no resuelve nada: lo que estorba es el historial
          viejo. Restaurar si se permite siempre — devolver algo a la vista
          nunca esconde nada.

          Tampoco una con algo programado y la pestana cerrada (27-12-2026): a su
          hora la app la abre.
        */
        case 'session.archive': {
          const open = new Set(
            [...registry.list(), ...scheduled.list()].map(({ sessionId }) => sessionId).filter((id) => id.length > 0),
          );
          const targets = message.archived
            ? message.sessionIds.filter((id) => !open.has(id))
            : message.sessionIds;

          if (archived.set(targets, message.archived)) index.refresh();
          if (message.archived && targets.length < message.sessionIds.length) {
            sendError(
              socket,
              'archive-failed',
              serverText('archiveOpenTab'),
            );
          }
          break;
        }

        /*
          Esc no hace fila: tiene que llegar ya. Lo que faltaba escribir en esa
          terminal se descarta antes, para que no caiga detras del Esc un
          Enter que mande lo que el usuario acaba de interrumpir.
        */
        case 'agent.interrupt':
          interruptAgent(socket, message.terminalId, { resend: false });
          break;

        /*
          "Forzar envio ahora" (hito 45, §6.35): que el agente lea ya lo que
          espera en la cola de la CLI. Es para cuando va por mal camino. Se
          comprueba todo antes de escribir nada: escribir de mas en una pty no
          se deshace. Con su tecla de "enviar ya" (Claude Code, Antigravity), por
          la fila de la pestana: no puede caer en medio de un pegado. Sin tecla
          (Pi), se detiene y se vuelve a mandar lo que la CLI devuelve.
        */
        case 'agent.forceSend': {
          const { terminalId, requestId } = message;
          let replied = false;
          const reply = (sent: boolean): void => {
            if (replied) return;
            replied = true;
            send(socket, { type: 'agent.forceSent', terminalId, requestId, sent });
          };
          const refuse = (code: ServerErrorCode, text: ServerText): void => {
            sendError(socket, code, text, undefined, requestId);
            reply(false);
          };
          const adapter = adapterOf(terminalId);
          const method = adapter !== null && adapter.capabilities.forceSend ? (adapter.promptQueue?.forceSend ?? null) : null;
          if (method === null) {
            refuse('agent-unsupported', serverText('forceSendUnsupported'));
            break;
          }
          const tab = registry.get(terminalId);
          if (tab === null || !tab.alive) {
            refuse('force-send-failed', serverText('forceSendNoCli'));
            break;
          }
          // Con un permiso o una pregunta abiertos, las teclas caerian en ese menu.
          if (registry.activityOf(terminalId) === 'waiting') {
            refuse('force-send-failed', serverText('forceSendWaiting'));
            break;
          }
          // Sin nada en cola no hay que forzar nada: y en Pi, un Esc cortaria el turno por nada.
          if (!conversations.hasQueue(terminalId)) {
            refuse('force-send-failed', serverText('forceSendNothing'));
            break;
          }
          conversations.markQueueForced(terminalId);
          if (method === 'interrupt-and-resend') {
            if (interruptAgent(socket, terminalId, { resend: true })) reply(true);
            else refuse('force-send-failed', serverText('forceSendFailed'));
            break;
          }
          const keys = buildForceSendKeys(method);
          void writeQueue
            .enqueue(
              terminalId,
              async (lane) => {
                const outcome = await lane.writePieces([keys], 0, pieceWriter(socket, terminalId));
                debugLog('write', `force send to ${terminalId.slice(0, 8)}: ${method}, ${outcome}`);
                if (outcome === 'written') reply(true);
                else refuse('force-send-failed', serverText('forceSendFailed'));
              },
              { interruptible: false },
            )
            .then(() => reply(false));
          break;
        }

        /*
          Sacar la cola de la CLI para editarla en el cuadro (§6.35.1), como la
          flecha arriba de la CLI. Se comprueba todo lo que se puede antes de
          escribir nada; despues, cada paso lo comprueba el driver en la
          pantalla. Por la fila de la pestana y sin dejarse cortar: un envio que
          llegara en el medio caeria en la caja de la CLI con lo que salio.
        */
        case 'agent.editQueue': {
          const { terminalId, requestId } = message;
          let replied = false;
          const reply = (edited: boolean): void => {
            if (replied) return;
            replied = true;
            send(socket, { type: 'agent.queueEdited', terminalId, requestId, edited });
          };
          const refuse = (code: ServerErrorCode, text: ServerText, detail?: string): void => {
            sendError(socket, code, text, detail, requestId);
            reply(false);
          };
          const adapter = adapterOf(terminalId);
          const driver = adapter !== null && adapter.capabilities.editQueue ? (adapter.queueEdit ?? null) : null;
          if (adapter === null || driver === null) {
            refuse('agent-unsupported', serverText('queueEditUnsupported'));
            break;
          }
          const tab = registry.get(terminalId);
          if (tab === null || !tab.alive) {
            refuse('queue-edit-failed', serverText('queueEditNoCli'));
            break;
          }
          // Con un permiso o una pregunta abiertos, la flecha moveria ese menu.
          if (registry.activityOf(terminalId) === 'waiting') {
            refuse('queue-edit-failed', serverText('queueEditWaiting'));
            break;
          }
          const queue = conversations.queueSnapshot(terminalId);
          if (queue.length === 0) {
            refuse('queue-edit-failed', serverText('queueEditNothing'));
            break;
          }
          // Forzado, ya se le esta pasando al agente: no queda nada que sacar.
          if (queue.some((prompt) => prompt.forced === true)) {
            refuse('queue-edit-failed', serverText('queueEditForced'));
            break;
          }
          const fromApp = adapter.promptQueue?.source === 'app';
          const queued = fromApp ? conversations.appQueueTexts(terminalId) : [];
          void writeQueue
            .enqueue(
              terminalId,
              async () => {
                const screen = registry.watchScreen(terminalId);
                if (screen === null) {
                  refuse('queue-edit-failed', serverText('queueEditNoCli'));
                  return;
                }
                let outcome: QueueEditOutcome;
                try {
                  outcome = await driver.run(
                    {
                      // La tecla de vaciar se anota como las demas: dos seguidas cierran Pi.
                      write: (data) => {
                        const written = registry.write(terminalId, data);
                        if (written && data.includes(CLEAR_EDITOR)) queuedSubmits.noteClearKey(terminalId, Date.now());
                        return written;
                      },
                      screen: () => screen.lines(),
                      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
                      now: Date.now,
                    },
                    {
                      target: tab.sessionId.length === 0 ? null : { cwd: tab.cwd, sessionId: tab.sessionId },
                      queued,
                      lastClearKeyAt: queuedSubmits.lastClearKeyAt(terminalId),
                    },
                  );
                } catch (error) {
                  console.warn(`[queue-edit] ${terminalId.slice(0, 8)}:`, error);
                  outcome = { kind: 'failed', reason: 'gone' };
                } finally {
                  screen.dispose();
                }
                debugLog('write', `queue edit of ${terminalId.slice(0, 8)}: ${JSON.stringify(outcome)}`);
                // Lo que la app llevaba en cola ya no esta en la CLI: salio, o quedo en su caja.
                if (fromApp && (outcome.kind === 'done' || outcome.reason === 'not-cleared')) {
                  conversations.clearQueued(terminalId);
                  // Y Detener ya no tiene nada que recuperar de su editor (Pi, hito 43).
                  if (adapter.queuedSubmits !== undefined) queuedSubmits.forget(terminalId);
                }
                if (outcome.kind === 'failed') {
                  refuse('queue-edit-failed', queueEditFailureText(outcome.reason), outcome.reason);
                  return;
                }
                const texts = outcome.texts.length > 0 ? outcome.texts : queued;
                const text = texts.filter((each) => each.trim().length > 0).join('\n\n');
                if (text.length > 0) send(socket, { type: 'composer.prefill', terminalId, text, reason: 'queue-edit' });
                reply(true);
              },
              { interruptible: false },
            )
            .then(() => reply(false));
          break;
        }

        /*
          Volver a antes de un mensaje (hito 44, §4.16): la app maneja el menu de
          rewind de la CLI mirando su pantalla en cada paso, y el mensaje vuelve
          al cuadro. Por la fila de la pestana y sin dejarse cortar: un envio que
          llegara en el medio caeria como teclas sobre el menu.
        */
        case 'agent.rewind': {
          const { terminalId, eventId, requestId } = message;
          const adapter = adapterOf(terminalId);
          const driver = adapter !== null && adapter.capabilities.rewind ? (adapter.rewind ?? null) : null;
          if (driver === null) {
            sendError(socket, 'agent-unsupported', serverText('rewindUnsupported'), undefined, requestId);
            break;
          }
          const tab = registry.get(terminalId);
          if (tab === null || !tab.alive) {
            sendError(socket, 'rewind-failed', serverText('rewindNoCli'), undefined, requestId);
            break;
          }
          // Con la CLI trabajando o esperando, `Esc Esc` interrumpe en vez de abrir el menu.
          if (registry.activityOf(terminalId) !== 'idle') {
            sendError(socket, 'rewind-failed', serverText('rewindBusy'), undefined, requestId);
            break;
          }
          const target = conversations.rewindTarget(terminalId, eventId);
          if (target === null) {
            sendError(socket, 'rewind-failed', serverText('rewindUnknownMessage'), undefined, requestId);
            break;
          }
          const restoreCode = message.restore === 'conversation-and-code';
          const session = { cwd: tab.cwd, sessionId: tab.sessionId };
          void writeQueue.enqueue(
            terminalId,
            () =>
              rewindAndPrefill(socket, terminalId, {
                driver,
                eventId,
                target,
                session,
                restoreCode,
                requestId,
                prefillReason: 'rewound',
                errorCode: 'rewind-failed',
                failedText: serverText('rewindFailed'),
              }),
            { interruptible: false },
          );
          break;
        }

        /*
          "Editar" en la burbuja "enviado" con Codex (hito 64, §10.26): Codex no
          devuelve el mensaje al detenerla, pero si se vuelve a antes de el con
          su menu. Se detiene al agente si esta trabajando (la tecla de Detener,
          ya, como el boton), se espera a que quede libre y se vuelve atras como
          con ↩. Solo con el ultimo mensaje del hilo, que es la burbuja.
        */
        case 'agent.editSent': {
          const { terminalId, eventId, requestId } = message;
          const adapter = adapterOf(terminalId);
          const capabilities = adapter?.capabilities;
          const driver =
            adapter !== null && capabilities?.rewind === true && capabilities.editSentByRewind === true
              ? (adapter.rewind ?? null)
              : null;
          if (driver === null) {
            sendError(socket, 'agent-unsupported', serverText('rewindUnsupported'), undefined, requestId);
            break;
          }
          const tab = registry.get(terminalId);
          if (tab === null || !tab.alive) {
            sendError(socket, 'edit-failed', serverText('rewindNoCli'), undefined, requestId);
            break;
          }
          // La burbuja es el ultimo mensaje: con algo suyo despues, el agente ya empezo.
          const target = conversations.rewindTarget(terminalId, eventId);
          // Una pregunta o un permiso esperando no se contestan con Esc.
          if (target === null || target.textsFromHere.length !== 1 || registry.activityOf(terminalId) === 'waiting') {
            sendError(socket, 'edit-failed', serverText('editSentFailed'), undefined, requestId);
            break;
          }
          if (registry.activityOf(terminalId) !== 'idle' && !interruptAgent(socket, terminalId, { resend: false })) {
            sendError(socket, 'edit-failed', serverText('rewindNoCli'), undefined, requestId);
            break;
          }
          const session = { cwd: tab.cwd, sessionId: tab.sessionId };
          void writeQueue.enqueue(
            terminalId,
            async () => {
              if (!(await waitForIdle(terminalId, EDIT_SENT_IDLE_TIMEOUT_MS))) {
                sendError(socket, 'edit-failed', serverText('editSentBusy'), undefined, requestId);
                return;
              }
              await rewindAndPrefill(socket, terminalId, {
                driver,
                eventId,
                target,
                session,
                restoreCode: false,
                requestId,
                // El motivo de Detener: el cliente lo trae al cuadro con el foco y sin aviso (§6.35.2).
                prefillReason: 'stopped-early',
                errorCode: 'edit-failed',
                failedText: serverText('editSentFailed'),
              });
            },
            { interruptible: false },
          );
          break;
        }

        case 'resize':
          registry.resize(message.terminalId, message.cols, message.rows);
          break;

        case 'terminal.open':
          /*
            Una CLI que este lado no conoce no se reemplaza por la de por
            defecto: abrir otra que la pedida es peor que no abrir nada.
          */
          if (message.unsupportedAgent !== undefined && message.kind !== 'shell') {
            sendError(
              socket,
              'agent-unsupported',
              serverText('agentUnknown'),
              message.unsupportedAgent,
              message.requestId,
            );
            break;
          }
          void (async () => {
            try {
              const descriptor = await registry.open({
                cwd: message.cwd,
                ...(message.kind !== undefined ? { kind: message.kind } : {}),
                ...(message.agent !== undefined ? { agent: message.agent } : {}),
                ...(message.resumeSessionId !== undefined
                  ? { resumeSessionId: message.resumeSessionId }
                  : {}),
                ...(message.label !== undefined ? { label: message.label } : {}),
              });
              send(socket, {
                type: 'terminal.opened',
                requestId: message.requestId,
                terminal: descriptor,
              });
              if (message.prompt !== undefined && descriptor.kind === 'agent') {
                await deliverOpenPrompt(socket, descriptor.terminalId, message.prompt);
              } else if (descriptor.kind === 'agent' && message.resumeSessionId === undefined) {
                await leaveBranchText(socket, descriptor, message.requestId);
              }
            } catch (error) {
              if (error instanceof TerminalOpenError) {
                sendError(socket, error.code, error.text, error.detail, message.requestId);
              } else {
                sendError(
                  socket,
                  'internal',
                  serverText('tabOpenFailed'),
                  error instanceof Error ? error.message : String(error),
                  message.requestId,
                );
              }
            }
          })();
          break;

        /*
          Una pestana dormida no tiene proceso: existe, se lee y no gasta nada.
          Esto es lo que pasa cuando el usuario quiere escribirle al agente.
        */
        case 'terminal.wake': {
          /*
            Se mira antes de esperar. Con un lanzamiento que tarda —el `serve` de
            OpenCode, hito 29— el usuario puede cerrar la pestana mientras se
            despierta, y `wake` da null: la cerro el, y un cartel "La terminal ya
            no existe" sobre algo que acaba de cerrar a proposito es ruido.
            Medido en la prueba en vivo del hito.
          */
          const existed = registry.has(message.terminalId);
          void (async () => {
            try {
              const descriptor = await registry.wake(message.terminalId);
              if (descriptor === null && !existed) {
                sendError(socket, 'unknown-terminal', serverText('terminalGone'), undefined, message.requestId);
              }
            } catch (error) {
              if (error instanceof TerminalOpenError) {
                sendError(socket, error.code, error.text, error.detail, message.requestId);
              } else {
                sendError(
                  socket,
                  'internal',
                  serverText('cliOpenFailed'),
                  error instanceof Error ? error.message : String(error),
                  message.requestId,
                );
              }
            }
          })();
          break;
        }

        case 'terminal.close': {
          const { terminalId } = message;
          const close = (keepScheduled: boolean): void => {
            if (!dropTab(terminalId, keepScheduled)) {
              sendError(socket, 'unknown-terminal', serverText('terminalGone'));
            } else {
              subscriptions.delete(terminalId);
              gitSubscriptions.delete(terminalId);
              memorySubscriptions.delete(terminalId);
            }
          };
          const tab = registry.get(terminalId);
          const owner = draftOwnerOf(tab);
          if (message.keepScheduled !== true || tab === null || owner === null) {
            close(false);
            break;
          }
          /*
            Manteniendo lo programado (27-12-2026, §6.39): primero se guarda con
            que volver a abrirla, y despues se cierra. Si no se pudo guardar, no se
            cierra: se perderia el mensaje sin que nadie lo viera.
          */
          void scheduler.keepOwner(owner, { cwd: tab.cwd, label: tab.label, ...(tab.review ? { review: true } : {}) }).then(
            () => close(true),
            (error: unknown) => {
              const detail = error instanceof Error ? error.message : String(error);
              console.warn('[scheduled] couldn\'t keep the messages of a tab, it stays open:', detail);
              sendError(socket, 'schedule-failed', serverText('scheduleSaveFailed'), detail);
            },
          );
          break;
        }

        case 'terminal.attach': {
          const attached = registry.attach(message.terminalId, listener);
          if (attached === null) {
            sendError(socket, 'unknown-terminal', serverText('terminalGone'));
            break;
          }
          send(socket, {
            type: 'terminal.replay',
            terminalId: message.terminalId,
            data: attached.replay,
            truncated: attached.truncated,
          });
          // El tamano del cliente manda: el pty puede venir de otra ventana.
          registry.resize(message.terminalId, message.cols, message.rows);
          break;
        }

        case 'terminal.detach':
          registry.detach(message.terminalId, listener);
          break;

        // Hito 53: la pestana que mira esta ventana, o ninguna. Es el foco que se le reporta a su CLI.
        case 'terminal.attention':
          tabFocus.attend(socket, message.terminalId);
          break;

        /*
          Hito 57 (§6.40): una sola pestana narrada en toda la app. Lo puede
          cambiar cualquier ventana, tambien la de un equipo remoto: es solo
          quien habla. Una pestana que ya no existe no cambia nada, y esta
          ventana recibe el estado de verdad para no quedarse con el suyo.
        */
        case 'narrator.set':
          if (narrator.set(message.narrator, (terminalId) => registry.get(terminalId) !== undefined)) {
            broadcast({ type: 'narrator.state', narrator: narrator.current() });
          } else {
            send(socket, { type: 'narrator.state', narrator: narrator.current() });
          }
          break;

        case 'terminal.rename':
          if (!registry.rename(message.terminalId, message.label)) {
            sendError(socket, 'unknown-terminal', serverText('terminalGone'));
          }
          break;

        case 'tabs.reorder':
          registry.reorder(message.terminalIds);
          break;

        case 'index.refresh':
          void index.scan();
          // ⟳ tambien relee la copia: lo que escribio un importador aparece sin reiniciar.
          void vault.reload().catch((error: unknown) => sendVaultError(socket, error));
          break;

        /*
          "Comprobar" del dialogo de la status line: relee la configuracion de
          cada CLI y contesta con la lista. Si algo cambio va a todos, no solo
          a quien pregunto: el aviso automatico ya no lo va a repetir, porque
          esta lectura dejo el estado al dia.
        */
        case 'agents.refresh':
          void agents.refreshSetups().then((changed) => {
            if (changed) broadcast(agentsMessage());
            else send(socket, agentsMessage());
          });
          break;

        case 'conversation.subscribe':
          void (async () => {
            // Una segunda suscripcion del mismo socket contaria dos veces en el
            // refcount y el seguimiento no se apagaria nunca.
            if (subscriptions.has(message.terminalId)) {
              conversations.unsubscribe(message.terminalId);
              subscriptions.delete(message.terminalId);
            }

            const snapshot = await conversations.subscribe(message.terminalId);
            if (snapshot === null) {
              sendError(socket, 'unknown-terminal', serverText('terminalGone'));
              return;
            }
            subscriptions.add(message.terminalId);
            send(socket, {
              type: 'conversation.reset',
              terminalId: message.terminalId,
              sessionId: snapshot.sessionId,
              state: snapshot.state,
              events: snapshot.events,
              hasMore: snapshot.hasMore,
              usage: snapshot.usage,
              permissionMode: snapshot.permissionMode,
              codexPermissions: snapshot.codexPermissions,
              defaults: await defaultsFor(message.terminalId, snapshot.usage.lastModel),
              waitingFor: snapshot.waitingFor,
              openToolCall: conversations.isToolCallOpen(message.terminalId),
              subagents: conversations.getSubagents(message.terminalId),
              queue: conversations.getQueue(message.terminalId),
              liveQuestion: conversations.getLiveQuestion(message.terminalId),
            });
            // Los planes van en su propio mensaje y no dentro del reset: la
            // conversacion se rehace muchas veces —cada `conversation.reset`—
            // y los planes casi nunca cambian.
            if (snapshot.plans.length > 0) {
              send(socket, {
                type: 'conversation.plans',
                terminalId: message.terminalId,
                plans: snapshot.plans,
              });
            }
          })();
          break;

        /*
          El contenido de un plan, al abrirlo en su solapa. El servidor
          comprueba que sea un plan **de esta conversacion** antes de leerlo.
        */
        case 'plans.read':
          void (async () => {
            const plan = await conversations
              .readPlan(message.terminalId, message.fileName)
              .catch(() => null);
            if (plan === null) {
              sendError(socket, 'read-failed', serverText('planReadFailed'));
              return;
            }
            send(socket, { type: 'plans.content', terminalId: message.terminalId, plan });
          })();
          break;

        /*
          Una imagen del historial, pedida al entrar en pantalla. Es una lectura
          completa del archivo de sesion, asi que va por demanda y de a una.
        */
        case 'conversation.image':
          void (async () => {
            const { terminalId, eventId, index, source } = message;
            // `queued`: la de un mensaje en cola o enviado, por su id (§6.35); la ruta la busca el hub.
            const image = await (source === 'queued'
              ? conversations.readQueuedImage(terminalId, eventId, index)
              : conversations.readImage(terminalId, eventId, index, source)
            ).catch(() => null);
            send(socket, {
              type: 'conversation.imageData',
              terminalId,
              eventId,
              index,
              source,
              mediaType: image?.mediaType ?? 'image/png',
              data: image?.data ?? null,
            });
          })();
          break;

        case 'conversation.unsubscribe':
          if (subscriptions.delete(message.terminalId)) {
            conversations.unsubscribe(message.terminalId);
          }
          break;

        case 'conversation.loadMore': {
          const page = conversations.getPage(
            message.terminalId,
            message.beforeEventId,
            message.limit,
          );
          if (page === null) {
            sendError(socket, 'unknown-terminal', serverText('conversationNotFollowed'));
            break;
          }
          send(socket, {
            type: 'conversation.page',
            terminalId: message.terminalId,
            events: page.events,
            hasMore: page.hasMore,
          });
          break;
        }

        case 'conversation.prior': {
          const { terminalId, beforeEventId, limit } = message;
          const descriptor = registry.get(terminalId);
          const origin = descriptor?.continuedFrom ?? null;
          if (origin === null) {
            send(socket, {
              type: 'conversation.prior',
              terminalId,
              events: [],
              hasMore: false,
              prepend: beforeEventId !== undefined,
            });
            break;
          }
          void readPriorEvents(continueDeps, origin.agent, origin.sessionId, beforeEventId, limit)
            .then((result) => {
              send(socket, { type: 'conversation.prior', terminalId, ...result });
            })
            .catch(() => {
              send(socket, {
                type: 'conversation.prior',
                terminalId,
                events: [],
                hasMore: false,
                prepend: beforeEventId !== undefined,
              });
            });
          break;
        }

        case 'session.openReadOnly': {
          const { requestId, agent, sessionId, label } = message;
          if (!isAgentId(agent)) {
            sendError(socket, 'agent-unsupported', serverText('agentUnknown'), undefined, requestId);
            break;
          }
          const summary = index.find(agent, sessionId);
          if (summary === null) {
            sendError(socket, 'continue-failed', serverText('continueNotInHistory'), undefined, requestId);
            break;
          }
          const link = continueDeps.index.linkOf?.(summary.cwd) ?? null;
          const worktree =
            link !== null
              ? { mainCwd: link.mainCwd, branch: link.worktree.branch, linked: true }
              : null;
          try {
            const descriptor = registry.openReadOnly({
              cwd: summary.cwd,
              agent,
              sessionId,
              ...(label !== undefined ? { label } : {}),
              worktree,
            });
            send(socket, { type: 'terminal.opened', requestId, terminal: descriptor });
          } catch (error) {
            if (error instanceof TerminalOpenError) {
              sendError(socket, error.code, error.text, error.detail, requestId);
            } else {
              sendError(
                socket,
                'spawn-failed',
                serverText('tabOpenFailed'),
                error instanceof Error ? error.message : String(error),
                requestId,
              );
            }
          }
          break;
        }

        case 'git.subscribe':
          void (async () => {
            // Una segunda suscripcion del mismo socket contaria dos veces en el
            // refcount y el watcher no se apagaria nunca.
            if (gitSubscriptions.has(message.terminalId)) {
              repos.unsubscribe(message.terminalId);
              gitSubscriptions.delete(message.terminalId);
            }
            const status = await repos.subscribe(message.terminalId);
            if (status === null) {
              sendError(socket, 'unknown-terminal', serverText('terminalGone'));
              return;
            }
            gitSubscriptions.add(message.terminalId);
            send(socket, { type: 'git.status', terminalId: message.terminalId, status });
          })();
          break;

        case 'git.unsubscribe':
          if (gitSubscriptions.delete(message.terminalId)) {
            repos.unsubscribe(message.terminalId);
          }
          break;

        case 'git.refresh':
          repos.refresh(message.terminalId);
          break;

        /*
          Memoria compartida. El `cwd` sale del registro y todo lo que toca
          disco pasa por la cola de ese directorio en el hub. La suscripcion
          queda anotada aunque la primera lectura falle: el watcher sigue
          mirando y avisa cuando el problema se arregla.

          Cada respuesta y cada error llevan el `requestId` del pedido: es lo
          unico que le dice al panel si un fallo es suyo.
        */
        case 'memory.subscribe':
          void (async () => {
            // Una segunda suscripcion del mismo socket contaria dos veces en el
            // refcount y el watcher no se apagaria nunca.
            if (memorySubscriptions.has(message.terminalId)) {
              memory.unsubscribe(message.terminalId);
              memorySubscriptions.delete(message.terminalId);
            }
            if (cwdOf(message.terminalId) === null) {
              sendMemoryError(new UnknownTerminalError(), message.requestId);
              return;
            }
            memorySubscriptions.add(message.terminalId);
            try {
              const status = await memory.subscribe(message.terminalId);
              if (status === null) {
                memorySubscriptions.delete(message.terminalId);
                sendMemoryError(new UnknownTerminalError(), message.requestId);
                return;
              }
              send(socket, { type: 'memory.status', terminalId: message.terminalId, status });
            } catch (error) {
              sendMemoryError(error, message.requestId);
            }
          })();
          break;

        case 'memory.unsubscribe':
          if (memorySubscriptions.delete(message.terminalId)) {
            memory.unsubscribe(message.terminalId);
          }
          break;

        case 'memory.plan':
          void memory
            .plan(message.terminalId, message.options)
            .then((changes) => {
              send(
                socket,
                withRequestId(
                  { type: 'memory.planned', terminalId: message.terminalId, changes },
                  message.requestId,
                ),
              );
            })
            .catch((error: unknown) => sendMemoryError(error, message.requestId));
          break;

        /*
          La unica escritura de la app dentro de un proyecto. El servidor rehace
          el plan con las opciones: lo que el cliente previsualizo es
          informativo, no una orden de escritura.
        */
        case 'memory.install':
          void memory
            .install(message.terminalId, message.options)
            .then(({ applied, status }) => {
              send(
                socket,
                withRequestId(
                  { type: 'memory.installed', terminalId: message.terminalId, applied },
                  message.requestId,
                ),
              );
              if (status !== null) memory.publish(message.terminalId, status);
            })
            .catch((error: unknown) => sendMemoryError(error, message.requestId));
          break;

        case 'memory.import':
          void memory
            .importNative(message.terminalId)
            .then(({ copied, skipped, status }) => {
              send(
                socket,
                withRequestId(
                  { type: 'memory.imported', terminalId: message.terminalId, copied, skipped },
                  message.requestId,
                ),
              );
              if (status !== null) memory.publish(message.terminalId, status);
            })
            .catch((error: unknown) => sendMemoryError(error, message.requestId));
          break;

        case 'memory.read':
          void memory
            .read(message.terminalId, message.name)
            .then((note) => {
              if (note === null) {
                sendError(socket, 'memory-failed', serverText('memoryNoteGone'), undefined, message.requestId);
                return;
              }
              send(
                socket,
                withRequestId(
                  { type: 'memory.content', terminalId: message.terminalId, note },
                  message.requestId,
                ),
              );
            })
            .catch((error: unknown) => sendMemoryError(error, message.requestId));
          break;

        case 'git.diff':
          void (async () => {
            const status = repos.getStatus(message.terminalId);
            if (status === null || status.state !== 'ready') {
              sendError(socket, 'read-failed', serverText('gitStatusUnknown'));
              return;
            }
            try {
              // Las rutas del panel son relativas a la raiz del repo, que puede
              // estar por encima del cwd de la pestana. El guardia se aplica
              // contra esa raiz, que es la que git nos dio: sigue siendo un
              // limite del servidor y no del cliente.
              await resolveInside(status.repoRoot, message.path, { mustExist: false });
              const change = status.changes.find((item) => item.path === message.path);
              const diff = await readDiff({
                repoRoot: status.repoRoot,
                relativePath: message.path,
                staged: message.staged,
                untracked: change?.stage === 'untracked',
              });
              send(socket, { type: 'git.diff', terminalId: message.terminalId, diff });
            } catch (error) {
              sendPathError(error, serverText('diffReadFailed'));
            }
          })();
          break;

        case 'files.list':
          void (async () => {
            const cwd = cwdOf(message.terminalId);
            if (cwd === null) {
              sendError(socket, 'unknown-terminal', serverText('terminalGone'));
              return;
            }
            try {
              const listing = await listDirectory(cwd, message.path, await folders, {
                includeHidden: message.includeHidden === true,
              });
              send(socket, { type: 'files.listing', terminalId: message.terminalId, listing });
            } catch (error) {
              sendPathError(error, serverText('dirReadFailed'));
            }
          })();
          break;

        /*
          La busqueda por nombre es lo unico del panel que mira mas de un nivel
          de una, y por eso es lo unico que lleva topes propios. El `cwd` lo
          sigue poniendo el servidor: lo que llega del cliente es el texto que
          se escribio, nunca una ruta.
        */
        case 'files.search':
          void (async () => {
            const cwd = cwdOf(message.terminalId);
            if (cwd === null) {
              sendError(socket, 'unknown-terminal', serverText('terminalGone'));
              return;
            }
            try {
              const result = await searchFiles(cwd, message.query, await folders, {
                includeHidden: message.includeHidden === true,
              });
              send(socket, { type: 'files.results', terminalId: message.terminalId, result });
            } catch (error) {
              sendPathError(error, serverText('dirSearchFailed'));
            }
          })();
          break;

        case 'files.read':
          void (async () => {
            const cwd = cwdOf(message.terminalId);
            if (cwd === null) {
              sendError(socket, 'unknown-terminal', serverText('terminalGone'));
              return;
            }
            try {
              const preview = await readPreview(cwd, message.path, await folders);
              send(socket, { type: 'files.preview', terminalId: message.terminalId, preview });
            } catch (error) {
              sendPathError(error, serverText('fileReadFailed'));
            }
          })();
          break;

        /*
          Si cambiaron en el disco los documentos que se ven (Hito 65, §6.31).
          El visor pregunta cada 5 s por el que se ve; sin cartel de error para
          ningun caso: lo que no se pudo mirar contesta `unknown`, y el visor
          no cambia nada.
        */
        case 'docs.check':
          void (async () => {
            const { terminalId, requestId, docs } = message;
            const cwd = cwdOf(terminalId);
            const results = await Promise.all(
              docs.map((doc) =>
                (doc.kind === 'plan'
                  ? conversations.planVersion(terminalId, doc.ref, docVersions)
                  : cwd === null
                    ? Promise.resolve(UNKNOWN_VERSION)
                    : folders.then((closed) => fileVersion(cwd, doc.path, closed, docVersions))
                ).catch(() => UNKNOWN_VERSION),
              ),
            );
            send(socket, { type: 'docs.checked', terminalId, requestId, results });
          })();
          break;

        /*
          La direccion de una imagen o un PDF de Archivos (Hito 65, §6.4), o de
          una pagina web para verla formateada (§6.4.2): con las guardas de
          `files.read`, un pase que vale solo para este equipo. La ruta HTTP
          vuelve a mirar todo al servir (`media-passes.ts`, `html-view.ts`).
        */
        case 'files.media':
          void (async () => {
            const { terminalId, requestId, path: relativePath } = message;
            const cwd = cwdOf(terminalId);
            const closed = await folders;
            const owner = deviceId === null ? HOST_OWNER : deviceOwner(deviceId);
            if (isHtmlPath(relativePath)) {
              const source = cwd === null ? null : { cwd, relativePath, folders: closed };
              const page = source !== null && (await pageFits(source)) ? pageUrl(pagePasses.issue({ owner, source })) : null;
              send(socket, { type: 'files.mediaReady', terminalId, requestId, path: relativePath, url: page });
              return;
            }
            const found = cwd === null ? null : await locateMedia(cwd, relativePath, closed).catch(() => null);
            const url =
              cwd === null || found === null
                ? null
                : mediaUrl(
                    mediaPasses.issue({
                      owner,
                      mediaType: found.media.mediaType,
                      fileName: path.basename(found.absolute),
                      locate: () => resolveForFiles(cwd, relativePath, closed),
                    }),
                  );
            send(socket, { type: 'files.mediaReady', terminalId, requestId, path: relativePath, url });
          })();
          break;

        /*
          Guardar un archivo editado en el visor (Hito 46, §6.36): la segunda
          escritura de la app dentro de un proyecto. Lo que llega es la ruta
          relativa, el texto y la huella de lo que se abrio; que se puede
          escribir lo decide `saveProjectFile`. Un remoto tambien guarda: ya
          puede pedirle al agente que lo haga (§14.4).
        */
        case 'files.write':
          void (async () => {
            const { requestId } = message;
            const cwd = cwdOf(message.terminalId);
            if (cwd === null) {
              sendError(socket, 'unknown-terminal', serverText('terminalGone'), undefined, requestId);
              return;
            }
            try {
              const result = await saveProjectFile(cwd, message.path, message.text, message.baseHash, await folders);
              send(socket, {
                type: 'files.saved',
                terminalId: message.terminalId,
                requestId,
                path: message.path,
                outcome: result.outcome,
                preview: result.preview,
              });
            } catch (error) {
              if (error instanceof InvalidPathError) {
                sendError(socket, 'invalid-path', error.text, undefined, requestId);
                return;
              }
              const detail = error instanceof Error ? error.message : String(error);
              sendError(
                socket,
                'write-failed',
                error instanceof FileWriteError ? error.text : serverText('fileSaveFailed'),
                detail,
                requestId,
              );
            }
          })();
          break;

        /*
          Cuales de esas rutas son archivos o carpetas del proyecto (§6.33): lo
          que el hilo vuelve enlace. Sin error para ningun caso (una pestana que
          ya no esta, una ruta que cae fuera): nada existe, y el hilo queda como
          texto. Un cartel por una ruta que escribio el agente no le dice nada
          al usuario.
        */
        case 'files.check':
          void (async () => {
            const cwd = cwdOf(message.terminalId);
            const none = { files: [], directories: [] };
            const { files, directories } =
              cwd === null ? none : await existingPaths(cwd, message.paths, await folders).catch(() => none);
            send(socket, {
              type: 'files.checked',
              terminalId: message.terminalId,
              requestId: message.requestId,
              existing: files,
              directories,
            });
          })();
          break;

        case 'files.reveal':
          void (async () => {
            const cwd = cwdOf(message.terminalId);
            if (cwd === null) {
              sendError(socket, 'unknown-terminal', serverText('terminalGone'));
              return;
            }
            try {
              const absolute = await resolveInside(cwd, message.path, { mustExist: true });
              // Abrir algo de la carpeta de una CLI con la app del sistema es leerlo por otro lado.
              if (await (await folders).contains(absolute)) throw new InvalidPathError(serverText('cliFolderClosed'));
              revealPath(absolute);
            } catch (error) {
              sendPathError(error, serverText('pathOpenFailed'));
            }
          })();
          break;

        /*
          Lo que nombran mensajes del agente y el hilo puede mostrar o abrir
          (§6.33.1): las imagenes y los videos, del proyecto o de afuera, y las
          carpetas y los archivos de afuera. La pagina nombra mensajes, nunca
          rutas (§2.4): las rutas salen del texto de cada uno (`named-paths.ts`).
          Sin error para ningun caso, como `files.check`: lo que no esta queda
          como texto.
        */
        case 'files.named':
          void (async () => {
            const { terminalId, requestId, eventIds } = message;
            const root = namedRootOf(terminalId);
            const events = root === null ? [] : (conversations.agentEvents(terminalId, eventIds) ?? []);
            const closed = await folders;
            const checked: NamedPathsOfEvent[] =
              root === null
                ? []
                : await Promise.all(
                    events.map(async (event) => ({
                      eventId: event.eventId,
                      paths: await inspectNamedPaths(event, root, closed).catch(() => []),
                    })),
                  );
            send(socket, { type: 'files.namedChecked', terminalId, requestId, events: checked });
          })();
          break;

        /*
          Una imagen o un video que nombro el agente (§6.33.1): un pase como el de
          Archivos (§6.4.1), y al servir se vuelve a ubicar la misma ruta con las
          mismas guardas. null si ya no es algo que se pueda mostrar.
        */
        case 'files.namedMedia':
          void (async () => {
            const { terminalId, requestId, eventId, index } = message;
            const root = namedRootOf(terminalId);
            const event = root === null ? undefined : conversations.agentEvents(terminalId, [eventId])?.[0];
            const closed = await folders;
            const found =
              root === null || event === undefined ? null : await locateNamedAt(event, index, root, closed).catch(() => null);
            const url =
              root === null || found === null || found.mediaType === null
                ? null
                : mediaUrl(
                    mediaPasses.issue({
                      owner: deviceId === null ? HOST_OWNER : deviceOwner(deviceId),
                      mediaType: found.mediaType,
                      fileName: path.basename(found.absolute),
                      locate: async () => {
                        const again = await locateNamed(found.mention, root.cwd, closed, root.platform);
                        if (again === null || again.mediaType !== found.mediaType) throw new Error('the named image or video is gone');
                        return again.absolute;
                      },
                    }),
                  );
            send(socket, { type: 'files.namedMediaReady', terminalId, requestId, eventId, index, url });
          })();
          break;

        /*
          Mostrar en el explorador lo que nombro el agente (§6.33.1): una carpeta,
          abierta, o un archivo, elegido en la suya. Nunca se abre el archivo. A
          un equipo remoto lo frena `remoteRefusal`: se abriria en el escritorio
          del anfitrion.
        */
        case 'files.namedReveal':
          void (async () => {
            const { terminalId, eventId, index } = message;
            const root = namedRootOf(terminalId);
            if (root === null) {
              sendError(socket, 'unknown-terminal', serverText('terminalGone'));
              return;
            }
            const event = conversations.agentEvents(terminalId, [eventId])?.[0];
            const found = event === undefined ? null : await locateNamedAt(event, index, root, await folders).catch(() => null);
            if (found === null) {
              sendError(socket, 'invalid-path', serverText('pathMissing'));
              return;
            }
            showInFolder(found.absolute, found.kind === 'directory');
          })();
          break;

        /*
          El borrador del cuadro de una pestana, despues de una pausa del
          teclado (§6.29). No se contesta. Una consola, o una pestana cuya CLI
          todavia no dijo su conversacion, no tiene donde guardarlo: lo escrito
          sigue en el cuadro, y se guarda con la pausa siguiente a que aparezca.
        */
        case 'composer.draft': {
          const owner = draftOwnerOf(registry.get(message.terminalId));
          if (owner === null) break;
          const outcome = drafts.save(owner, message.draft);
          debugLog('drafts', `${message.terminalId.slice(0, 8)}: ${outcome}`);
          /*
            A todas las ventanas, tambien a la que lo escribio (09-10-2026): las
            demas lo ponen en su cuadro si ahi no estan escribiendo, y esta sabe
            que llego. Sin cambios, solo a ella: las demas ya lo tienen.
          */
          const update: ServerMessage = { type: 'composer.drafts', drafts: draftEntriesOf(registry.list(), drafts, owner) };
          if (outcome === 'unchanged') send(socket, update);
          else broadcast(update);
          break;
        }

        /*
          Notas sueltas. No van dirigidas a ninguna pestana.

          Los errores del almacen son de usuario —tope de notas, imagen que no
          es imagen— y viajan como `notes-failed`; lo demas es un fallo interno.
        */
        case 'notes.create':
          try {
            notes.create(message.noteId);
            broadcast({ type: 'notes.list', notes: notes.list() });
          } catch (error) {
            sendNotesError(error);
          }
          break;

        case 'notes.update':
          try {
            // Sin eco al que escribe: pisaria lo tecleado entre envio y respuesta. Salvo que se haya juntado con lo que llego de otra PC (§13.16).
            const outcome = notes.updateFrom(message.noteId, message.text, message.rev);
            if (outcome === 'merged') broadcast({ type: 'notes.list', notes: notes.list() });
            else if (outcome === 'changed') broadcastExcept(socket, { type: 'notes.list', notes: notes.list() });
          } catch (error) {
            sendNotesError(error);
          }
          break;

        case 'notes.delete':
          void notes
            .delete(message.noteId)
            .then((changed) => {
              if (changed) broadcast({ type: 'notes.list', notes: notes.list() });
            })
            .catch(sendNotesError);
          break;

        // §13.16: volver a lo de antes de lo que llego de otra PC, y conservar una nota que se cerro en otra.
        case 'notes.undo':
          void notes
            .undo(message.noteId)
            .then((changed) => {
              if (changed) broadcast({ type: 'notes.list', notes: notes.list() });
            })
            .catch(sendNotesError);
          break;

        case 'notes.keep':
          void vault.keepNote(message.noteId).catch((error: unknown) => sendVaultError(socket, error));
          break;

        case 'notes.addImage':
          void notes
            .addImage(message.noteId, message.image.mediaType, message.image.data)
            .then((image) => {
              // El que la pego ya tiene los bytes: se le devuelven con el id
              // para que la miniatura no vuelva a pedirlos.
              send(socket, {
                type: 'notes.imageData',
                imageId: image.imageId,
                mediaType: image.mediaType,
                data: message.image.data,
              });
              broadcast({ type: 'notes.list', notes: notes.list() });
            })
            .catch(sendNotesError);
          break;

        case 'notes.addFile':
          void notes.addFile(message.noteId, message.file.name, message.file.data)
            .then((file) => {
              send(socket, { type: 'notes.fileData', fileId: file.fileId, name: file.name, data: null });
              broadcast({ type: 'notes.list', notes: notes.list() });
            }).catch(sendNotesError);
          break;

        case 'notes.removeFile':
          void notes.removeFile(message.noteId, message.fileId)
            .then((changed) => {
              if (changed) broadcast({ type: 'notes.list', notes: notes.list() });
            }).catch(sendNotesError);
          break;

        case 'notes.file':
          void notes.readFile(message.fileId).then((file) => {
            send(socket, { type: 'notes.fileData', fileId: message.fileId, name: file?.name ?? '', data: file?.data ?? null });
          }).catch(sendNotesError);
          break;

        case 'notes.removeImage':
          void notes
            .removeImage(message.noteId, message.imageId)
            .then((changed) => {
              if (changed) broadcast({ type: 'notes.list', notes: notes.list() });
            })
            .catch(sendNotesError);
          break;

        case 'notes.image':
          void notes
            .readImage(message.imageId)
            .catch(() => null)
            .then((image) => {
              send(socket, {
                type: 'notes.imageData',
                imageId: message.imageId,
                mediaType: image?.mediaType ?? 'image/png',
                data: image?.data ?? null,
              });
            });
          break;

        /*
          Una nota entera al agente de una pestana recien abierta.

          El cliente abre la pestana y manda los dos ids; el contenido ya esta
          de este lado. Se arma el mismo pegado que un mensaje del cuadro de
          escritura y se escribe por el mismo camino: `buildSubmissionWrites`
          es el unico sitio que compone lo que entra en la pty, y la fila de la
          terminal el unico que lo escribe.

          **La nota no se borra.** Mandarla no es cerrarla.
        */
        /*
          Selector de carpetas: el unico sitio de la app que lista fuera del
          `cwd` de una pestana. Cuatro operaciones y ninguna acepta una ruta —
          ver `directory-picker.ts`.
        */
        case 'picker.open':
        case 'picker.enter':
        case 'picker.root':
        case 'picker.create':
          void (async () => {
            try {
              const listing =
                message.type === 'picker.open'
                  ? await pickers.open()
                  : message.type === 'picker.enter'
                    ? await pickers.enter(message.pickerId, message.name)
                    : message.type === 'picker.root'
                      ? await pickers.root(message.pickerId, message.rootIndex)
                      : await pickers.create(message.pickerId, message.name);
              send(socket, { type: 'picker.listing', listing });
            } catch (error) {
              sendError(
                socket,
                'picker-failed',
                error instanceof DirectoryPickerError ? error.text : serverText('pickerListFailed'),
                error instanceof Error ? error.message : String(error),
              );
            }
          })();
          break;

        case 'picker.close':
          pickers.close(message.pickerId);
          break;

        /*
          La copia propia (hito 28). Ningun pedido nombra una ruta: medir y
          encender no llevan nada, mudar lleva el selector de **este** socket,
          una sesion va por `(agent, sessionId)` —el parser ya valido la forma
          del id— y un proyecto por su clave. El estado nuevo sale a todos por
          `vault.onStatus`; aca solo se contesta lo que falla.
        */
        case 'vault.measure':
          void vault.measure().catch((error: unknown) => sendVaultError(socket, error));
          break;

        case 'vault.enable':
          void vault.setEnabled(message.enabled).catch((error: unknown) => sendVaultError(socket, error));
          break;

        case 'vault.setDir':
          // El selector se cierra despues, desde el cliente, como con un proyecto nuevo.
          void vault.setDirFromPicker(pickers, message.pickerId).catch((error: unknown) => sendVaultError(socket, error));
          break;

        case 'vault.exportProject':
          void vault
            .exportProject(message.projectKey)
            .then((result) => {
              send(socket, { type: 'vault.exported', projectKey: message.projectKey, sessions: result.sessions });
            })
            .catch((error: unknown) => sendVaultError(socket, error));
          break;

        case 'vault.openSession':
          void vault.openSession(message.agent, message.sessionId).catch((error: unknown) => sendVaultError(socket, error));
          break;

        case 'vault.reveal':
          void vault.reveal().catch((error: unknown) => sendVaultError(socket, error));
          break;

        // Hito 59 (§13.16): la casilla de las notas, e importar las de otra PC por su carpeta listada.
        case 'vault.setNotes':
          void vault.setNotes(message.enabled).catch((error: unknown) => sendVaultError(socket, error));
          break;

        case 'notes.import':
          void vault
            .importNotes(message.sourceId)
            .then((result) => {
              send(socket, { type: 'notes.imported', sourceId: message.sourceId, ...result });
              if (result.imported > 0) broadcast({ type: 'notes.list', notes: notes.list() });
            })
            .catch((error: unknown) => sendVaultError(socket, error));
          break;

        /*
          Ubicar un proyecto que se movio de carpeta (hito 56, §13.14). Ningun
          pedido nombra una ruta: el proyecto va por su clave y la carpeta es
          donde esta parado el selector de este socket. La vista previa la guarda
          aca bajo un `previewId`, y confirmar manda ese id: el servicio rehace
          todo con el disco de ese momento antes de guardar. Un equipo remoto no
          llega aca (`remoteRefusal`): cambia la configuracion del anfitrion.
        */
        case 'location.preview': {
          const { requestId, projectKey } = message;
          const to = pickers.currentPath(message.pickerId);
          if (to === null) {
            sendError(socket, 'location-failed', serverText('pickerClosed'), undefined, requestId);
            break;
          }
          void locationService.preview(projectKey, to).then(
            (plan) => {
              const previewId = pendingLocation.hold(projectKey, to);
              send(socket, { type: 'location.previewed', requestId, preview: { ...plan, previewId } });
            },
            (error: unknown) => sendLocationError(socket, error, requestId),
          );
          break;
        }

        case 'location.apply': {
          const { requestId } = message;
          // Se gasta: si algo falla al guardar, se vuelve a elegir la carpeta y a ver.
          const pending = pendingLocation.take(message.previewId);
          if (pending === null) {
            sendError(socket, 'location-failed', serverText('locationPreviewGone'), undefined, requestId);
            break;
          }
          void locationService.apply(pending.projectKey, pending.to).then(
            () => send(socket, { type: 'location.applied', requestId }),
            (error: unknown) => sendLocationError(socket, error, requestId),
          );
          break;
        }

        case 'location.remove': {
          const { requestId } = message;
          void locationService.remove(message.projectKey).then(
            () => send(socket, { type: 'location.removed', requestId }),
            (error: unknown) => sendLocationError(socket, error, requestId),
          );
          break;
        }

        case 'notes.send':
          void (async () => {
            const descriptor = registry.get(message.terminalId);
            if (descriptor === null) {
              sendError(socket, 'unknown-terminal', serverText('terminalGone'));
              return;
            }
            /*
              Hito 63 (§6.6.1): Codex y Antigravity no avisan cuando estan
              listas, pero su pantalla se sabe leer (hito 52), y la nota va a la
              conversacion nueva por ese camino. Con `readySignal`, por el de
              siempre, sin cambiar un byte.
            */
            const firstMessage = descriptor.kind === 'agent' ? firstMessageSupport(message.terminalId) : null;
            if (firstMessage !== null) {
              await sendNoteToNewConversation(socket, message.noteId, message.terminalId, firstMessage);
              return;
            }
            if (descriptor.kind !== 'agent' || descriptor.sessionId.length === 0) {
              sendError(socket, 'submit-failed', serverText('noteNoAgent'));
              return;
            }

            const note = await notes.readForSubmit(message.noteId);
            if (note === null) {
              sendError(socket, 'submit-failed', serverText('noteGone'));
              return;
            }
            if (note.text.trim().length === 0 && note.images.length === 0 && note.files.length === 0) {
              sendError(socket, 'submit-failed', serverText('noteEmpty'));
              return;
            }

            /*
              Una pty recien abierta puede estar todavia arrancando, y ahi el
              pegado se perderia o —peor— contestaria un menu. Se espera a que
              la CLI se declare lista; si no llega, no se escribe nada. Una CLI
              que no avisa cuando esta lista, ni deja leer su pantalla (arriba),
              no recibe notas: pegar a ciegas es justo lo que esta espera evita.

              Desde el hito 29 la espera y la escritura estan en
              `deliverWhenReady`, que tambien usa la continuacion en otra CLI
              (M3): mismas comprobaciones en el mismo orden, misma fila, mismas
              piezas. Los textos de cada fallo siguen aca.
            */
            const attachmentLines: string[] = [];
            const input = adapterOf(message.terminalId)?.input;
            if (input === undefined) {
              sendError(socket, 'submit-failed', serverText('noteNoAgent'));
              return;
            }
            for (const file of note.files) {
              const stored = await pasteStore.saveAttachment(message.terminalId, file.name, file.data);
              attachmentLines.push(attachmentLine(file.name, stored.bytes, attachmentReference(stored.path, input.transcriptReference)));
            }
            const outcome = await deliverWhenReady(deliverDeps, {
              terminalId: message.terminalId,
              text: textWithAttachments(note.text, attachmentLines),
              images: note.images,
              timeoutMs: NOTE_SEND_TIMEOUT_MS,
              write: pieceWriter(socket, message.terminalId),
            });
            switch (outcome.kind) {
              case 'sent':
              case 'nothing':
              // La fila ya lo dijo al no poder escribir (`writeToTerminal`).
              case 'refused':
                return;
              case 'gone':
                sendError(socket, 'unknown-terminal', serverText('terminalGone'));
                return;
              case 'no-agent':
              case 'no-session':
                sendError(socket, 'submit-failed', serverText('noteNoAgent'));
                return;
              case 'no-ready-signal':
                sendError(socket, 'agent-unsupported', serverText('noteNoReadySignal'));
                return;
              case 'no-images':
                sendError(socket, 'agent-unsupported', serverText('noteImagesUnsupported'));
                return;
              case 'not-ready':
                sendError(socket, 'submit-failed', serverText('noteCliNotStarted'));
                return;
              case 'image-failed':
                sendError(socket, 'submit-failed', serverText('noteImageFailed'), outcome.detail);
                return;
              case 'interrupted':
                sendError(socket, 'submit-failed', serverText('noteInterrupted'));
                return;
              case 'cli-draft':
                sendError(socket, 'submit-failed', serverText('noteCliDraft', { label: adapterOf(message.terminalId)?.label ?? '' }));
                return;
            }
          })().catch(sendNotesError);
          break;

        /*
          Continuar una conversacion con otra CLI (hito 29).

          No viaja ninguna ruta ni ningun texto: la sesion se busca en el indice
          por `(agent, sessionId)`. `continueSession` abre la pestana y guarda el
          transcript; aca se contesta y se entrega. La pestana llega con
          `terminal.opened` y el mismo `requestId`, que es lo que la activa en
          la ventana que la pidio; despues `session.continued`, con lo que dice
          el aviso encima del cuadro.

          El mensaje siempre queda en el cuadro de esa pestana para que el
          usuario lo edite y lo envie, con cualquier CLI de destino.
        */
        case 'session.continue': {
          if (message.target === null) {
            sendError(
              socket,
              'agent-unsupported',
              serverText('agentUnknown'),
              message.unsupportedAgent,
              message.requestId,
            );
            break;
          }
          const { requestId, target } = message;
          void (async () => {
            let outcome;
            try {
              outcome = await continueSession(continueDeps, {
                agent: message.agent,
                sessionId: message.sessionId,
                target,
                ...(message.label !== undefined ? { label: message.label } : {}),
              });
            } catch (error) {
              sendError(
                socket,
                'continue-failed',
                serverText('continueFailed'),
                error instanceof Error ? error.message : String(error),
                requestId,
              );
              return;
            }
            if (!outcome.ok) {
              sendError(socket, outcome.code, outcome.text, outcome.detail, requestId);
              return;
            }

            const { terminalId } = outcome.descriptor;
            send(socket, { type: 'terminal.opened', requestId, terminal: outcome.descriptor });
            // Hito 62: la conversacion entera, retomada en la principal: sin aviso de continuacion, y el del agente sin mandar.
            if ('returned' in outcome) {
              send(socket, { type: 'composer.prefill', terminalId, text: outcome.message, reason: 'requested', requestId });
              return;
            }
            send(socket, { type: 'session.continued', requestId, ...outcome.continued });
            send(socket, { type: 'composer.prefill', terminalId, text: outcome.message, reason: 'no-delivery' });
          })();
          break;
        }

        /*
          Buscar en las conversaciones de la copia propia (hito 29). Solo viaja
          el texto: donde se busca lo decide el catalogo. La respuesta es solo
          para este socket, y una busqueda que otra reemplazo no contesta.
          Recorre todas las sesiones y va mandando lo que encuentra
          (`search.progress`) hasta el resultado final.
        */
        case 'search.global': {
          const { searchId, query, includeArchived } = message;
          void globalSearch
            .run(
              (signal) =>
                vault.search(query, {
                  includeArchived,
                  signal,
                  onProgress: (progress) => {
                    if (!signal.aborted) send(socket, { type: 'search.progress', searchId, progress });
                  },
                }),
              searchId,
            )
            .then((result) => {
              if (result !== null) send(socket, { type: 'search.results', searchId, result });
            })
            .catch((error: unknown) => {
              const detail = error instanceof Error ? error.message : String(error);
              sendError(
                socket,
                'search-failed',
                error instanceof VaultError ? error.text : serverText('searchFailed'),
                detail,
                searchId,
              );
            });
          break;
        }

        // Se cerro el buscador: solo esa busqueda, si todavia es la que corre.
        case 'search.cancel':
          globalSearch.cancel(message.searchId);
          break;

        /*
          Las ramas aparte (hito 48, §6.38). Ningun pedido trae una ruta: el
          servicio arma las carpetas, y crear y quitar rehacen lo que se mostro
          antes de escribir. Desde un equipo remoto, lo mismo que en la PC
          (decision 5 del plan): ya puede abrir pestanas y guardar archivos.
        */
        case 'worktree.inspect': {
          const { requestId, source } = message;
          void worktrees.inspect(source).then(
            (inspection) => send(socket, { type: 'worktree.inspected', requestId, inspection }),
            (error: unknown) => sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        case 'worktree.create': {
          const { requestId } = message;
          if (message.unsupportedAgent !== undefined) {
            sendError(socket, 'agent-unsupported', serverText('agentUnknown'), message.unsupportedAgent, requestId);
            break;
          }
          void worktrees
            .create({
              source: message.source,
              branch: message.branch,
              base: message.base,
              mode: message.mode,
              copyNotes: message.copyNotes,
              ...(message.agent !== undefined ? { agent: message.agent } : {}),
            })
            .then(
              (terminal) => {
                send(socket, { type: 'terminal.opened', requestId, terminal });
                void leaveBranchText(socket, terminal, requestId);
              },
              (error: unknown) => sendWorktreeError(socket, error, requestId),
            );
          break;
        }

        /*
          Hito 54: pasar la conversacion de una pestana a una rama aparte. Con
          una CLI que declara `moveToWorktree` (Claude Code, Codex, OpenCode) se
          muda la misma conversacion (`relocate`). Con una que no la declara
          (Hito 70: Antigravity, Pi) se crea la rama y continua en una sesion
          nueva con el historial embebido y el transcript en el cuadro, sin
          mandarse; al abrirse se cierra la pestana anterior.
        */
        case 'worktree.move': {
          const { requestId, terminalId } = message;
          const adapter = adapterOf(terminalId);
          if (adapter === null) {
            sendError(socket, 'agent-unsupported', serverText('worktreeMoveUnavailable'), undefined, requestId);
            break;
          }
          const moveRequest = {
            terminalId,
            branch: message.branch,
            base: message.base,
            mode: message.mode,
            copyNotes: message.copyNotes,
            askChanges: message.askChanges,
          };
          if (adapter.capabilities.moveToWorktree === true) {
            void worktrees.move(moveRequest).then(
              ({ terminal, text }) => {
                send(socket, { type: 'composer.prefill', terminalId: terminal.terminalId, text, reason: 'requested', requestId });
                send(socket, { type: 'worktree.moved', requestId, terminal });
              },
              (error: unknown) => sendWorktreeError(socket, error, requestId),
            );
            break;
          }
          void worktrees
            .moveByContinue(moveRequest, (input) =>
              continueSession(continueDeps, {
                agent: input.agent,
                sessionId: input.sessionId,
                target: input.agent,
                ...(input.label.length > 0 ? { label: input.label } : {}),
                toBranch: input.toBranch,
              }),
            )
            .then(
              (outcome) => {
                if (!outcome.ok) {
                  sendError(socket, outcome.code, outcome.text, outcome.detail, requestId);
                  return;
                }
                const nextId = outcome.descriptor.terminalId;
                send(socket, { type: 'terminal.opened', requestId, terminal: outcome.descriptor });
                if ('continued' in outcome) send(socket, { type: 'session.continued', requestId, ...outcome.continued });
                send(socket, { type: 'composer.prefill', terminalId: nextId, text: outcome.message, reason: 'requested', requestId });
                void dropTab(terminalId);
              },
              (error: unknown) => sendWorktreeError(socket, error, requestId),
            );
          break;
        }

        case 'worktree.status': {
          const { terminalId } = message;
          // Con las ramas guardadas (20-10-2026): las que creo la app, sin carpeta y todavia en el repo.
          void Promise.all([worktrees.rows(terminalId), worktrees.keptBranches(terminalId)]).then(
            ([rows, kept]) => send(socket, { type: 'worktree.rows', terminalId, rows, ...(kept.length > 0 ? { kept } : {}) }),
            (error: unknown) => sendWorktreeError(socket, error),
          );
          break;
        }

        case 'worktree.planRemove': {
          const { requestId, worktreeId } = message;
          void worktrees.planRemove(worktreeId).then(
            (plan) => send(socket, { type: 'worktree.removePlan', requestId, plan }),
            (error: unknown) => sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        case 'worktree.remove': {
          const { requestId, worktreeId, discardConflicts } = message;
          // Las pestanas de la rama se cierran como desde la barra, soltando todo lo que las seguia.
          const closeTab = (terminalId: TerminalId): void => void dropTab(terminalId);
          const folder = worktrees.folderOf(worktreeId);
          /*
            Hito 62: las marcadas siguen en la carpeta de la base, y su aviso
            queda en el cuadro sin mandar, aunque quitar falle despues: ya estan
            alla. Con una CLI que no sabe pasarlas, el servicio las cierra.
          */
          const returning =
            message.returnTabs === undefined
              ? null
              : {
                  terminalIds: message.returnTabs,
                  onReturned: (terminal: TerminalDescriptor, text: string): void =>
                    send(socket, { type: 'composer.prefill', terminalId: terminal.terminalId, text, reason: 'requested', requestId }),
                  onContinue: async (source: {
                    agent: import('@agent-workbench/shared').AgentId;
                    sessionId: string;
                    label: string;
                    fromRemovedBranch: { cwd: string; branch: string };
                  }): Promise<boolean> => {
                    await index.refreshWorktrees();
                    const outcome = await continueSession(continueDeps, {
                      agent: source.agent,
                      sessionId: source.sessionId,
                      target: source.agent,
                      ...(source.label.length > 0 ? { label: source.label } : {}),
                      fromRemovedBranch: source.fromRemovedBranch,
                    });
                    if (!outcome.ok) {
                      console.warn(
                        `[worktrees] couldn't continue ${source.agent}:${source.sessionId.slice(0, 8)} in ${source.fromRemovedBranch.cwd}: ${outcome.text.key}${outcome.detail !== undefined ? ` (${outcome.detail})` : ''}`,
                      );
                      return false;
                    }
                    const { terminalId } = outcome.descriptor;
                    send(socket, { type: 'terminal.opened', requestId, terminal: outcome.descriptor });
                    if ('returned' in outcome) {
                      send(socket, { type: 'composer.prefill', terminalId, text: outcome.message, reason: 'requested', requestId });
                      return true;
                    }
                    send(socket, { type: 'session.continued', requestId, ...outcome.continued });
                    send(socket, { type: 'composer.prefill', terminalId, text: outcome.message, reason: 'requested', requestId });
                    return true;
                  },
                };
          void worktrees.remove(worktreeId, discardConflicts, closeTab, message.discardUntracked ?? null, returning).then(
            (outcome) => {
              send(socket, { type: 'worktree.removed', requestId, worktreeId, outcome });
              // Y lo programado de una que ya estaba cerrada: no hay carpeta donde abrirla. El dialogo lo dijo.
              if (folder === null) return;
              void scheduler.dropKept((cwd) => relativeUnder(cwd, folder, process.platform) !== null).catch((error: unknown) => {
                console.warn('[scheduled] couldn\'t cancel the messages of a removed branch:', error);
              });
            },
            // Otro programa tiene la carpeta: el plan otra vez, que dice cuál (23-10-2026).
            (error: unknown) =>
              error instanceof WorktreeInUseError
                ? send(socket, { type: 'worktree.removePlan', requestId, plan: error.plan })
                : sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        case 'worktree.reopen': {
          const { requestId } = message;
          void worktrees.reopen(message.agent, message.sessionId).then(
            (terminal) => send(socket, { type: 'terminal.opened', requestId, terminal }),
            (error: unknown) => sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        case 'worktree.askNotes': {
          const { requestId, worktreeId } = message;
          void worktrees.notesRequest(worktreeId).then(
            ({ terminal, opened, text }) => {
              if (opened) send(socket, { type: 'terminal.opened', requestId, terminal });
              send(socket, { type: 'composer.prefill', terminalId: terminal.terminalId, text, reason: 'requested', requestId });
            },
            (error: unknown) => sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        /*
          Hito 49: trabajar como un equipo. Ver lo que trae una rama, pedirle la
          revision a otra CLI, pasarle la respuesta al autor, ponerse al dia e
          integrar. Ninguno trae una ruta salvo `changesDiff`, que nombra un
          archivo de los que listo el servidor y el servicio lo comprueba.
        */
        case 'worktree.changes': {
          const { requestId, worktreeId } = message;
          void worktrees.changes(worktreeId).then(
            (changes) => send(socket, { type: 'worktree.branchChanges', requestId, changes }),
            (error: unknown) => sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        case 'worktree.changesDiff': {
          const { requestId, worktreeId } = message;
          void worktrees.changesDiff(worktreeId, message.path).then(
            (diff) => send(socket, { type: 'worktree.branchDiff', requestId, worktreeId, diff }),
            (error: unknown) => sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        case 'worktree.planReview': {
          const { requestId, worktreeId } = message;
          void worktrees.planReview(worktreeId).then(
            (plan) => send(socket, { type: 'worktree.reviewPlan', requestId, plan }),
            (error: unknown) => sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        /*
          La pestana del revisor llega con `terminal.opened` y este `requestId`,
          y despues el pedido, como una continuacion (§6.18): se manda solo si
          la CLI avisa cuando esta lista (decision 5: solo lee); si no, queda en
          su cuadro y lo manda el usuario. Nunca las dos cosas.
        */
        case 'worktree.requestReview': {
          const { requestId, worktreeId } = message;
          if (message.unsupportedAgent !== undefined) {
            sendError(socket, 'agent-unsupported', serverText('agentUnknown'), message.unsupportedAgent, requestId);
            break;
          }
          void (async () => {
            let opened;
            try {
              opened = await worktrees.requestReview(worktreeId, message.agent);
            } catch (error) {
              sendWorktreeError(socket, error, requestId);
              return;
            }
            const { terminal, prompt } = opened;
            send(socket, { type: 'terminal.opened', requestId, terminal });
            await deliverOpenPrompt(socket, terminal.terminalId, prompt, requestId);
          })();
          break;
        }

        // Lo que se le deja al autor de la rama: queda en su cuadro, sin mandar, y lo manda el usuario.
        case 'worktree.sendReview':
        case 'worktree.catchUp':
        case 'worktree.askCommit': {
          const { requestId, worktreeId } = message;
          const asked =
            message.type === 'worktree.sendReview'
              ? worktrees.sendReview(worktreeId)
              : message.type === 'worktree.catchUp'
                ? worktrees.catchUp(worktreeId)
                : worktrees.commitRequest(worktreeId);
          void asked.then(
            ({ terminal, opened, text, pasted }) => {
              if (opened) send(socket, { type: 'terminal.opened', requestId, terminal });
              send(socket, {
                type: 'composer.prefill',
                terminalId: terminal.terminalId,
                text,
                reason: 'requested',
                requestId,
                ...(pasted.length > 0 ? { pasted } : {}),
              });
            },
            (error: unknown) => sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        case 'worktree.planIntegrate': {
          const { requestId, worktreeId } = message;
          void worktrees.planIntegrate(worktreeId).then(
            (plan) => send(socket, { type: 'worktree.integratePlan', requestId, plan }),
            (error: unknown) => sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        case 'worktree.integrate': {
          const { requestId, worktreeId } = message;
          void worktrees.integrate(worktreeId, message.branchCommit).then(
            (outcome) => send(socket, { type: 'worktree.integrated', requestId, worktreeId, outcome }),
            (error: unknown) => sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        // Borrar una rama guardada (20-10-2026): primero el plan, y al confirmar el servidor lo rehace.
        case 'worktree.planDeleteBranch': {
          const { requestId, worktreeId } = message;
          void worktrees.planDeleteBranch(worktreeId).then(
            (plan) => send(socket, { type: 'worktree.deleteBranchPlan', requestId, plan }),
            (error: unknown) => sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        case 'worktree.deleteBranch': {
          const { requestId, worktreeId } = message;
          void worktrees.deleteKeptBranch(worktreeId).then(
            ({ branch }) => send(socket, { type: 'worktree.branchDeleted', requestId, worktreeId, branch }),
            (error: unknown) => sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        // La copia de una rama en el servidor (26-12-2026): la borra el agente, y el pedido lo manda el usuario.
        case 'worktree.askRemoteCopy': {
          const { requestId, worktreeId } = message;
          void worktrees.remoteCopyRequest(worktreeId, message.terminalId ?? null).then(
            ({ terminal, opened, text }) => {
              if (opened) send(socket, { type: 'terminal.opened', requestId, terminal });
              send(socket, { type: 'composer.prefill', terminalId: terminal.terminalId, text, reason: 'requested', requestId });
            },
            (error: unknown) => sendWorktreeError(socket, error, requestId),
          );
          break;
        }

        /*
          Programar lo escrito en el cuadro (hito 51, §6.39). La pestana dice de
          que conversacion es; el servidor revisa todo antes de guardar. Si no lo
          acepta, el texto vuelve al cuadro, que ya se habia vaciado al mandarlo.
          Guardado, el borrador se vacia como con Enviar (§6.29).
        */
        case 'schedule.create': {
          const { requestId, terminalId, text, sendAt } = message;
          const giveBack = (): void => {
            if (text.trim().length > 0) send(socket, { type: 'composer.prefill', terminalId, text, reason: 'unscheduled' });
          };
          const descriptor = registry.get(terminalId);
          if (descriptor === null) {
            sendError(socket, 'unknown-terminal', serverText('terminalGone'), undefined, requestId);
            break;
          }
          const owner = draftOwnerOf(descriptor);
          const scheduling = adapterOf(terminalId);
          const refusal = scheduleCreateRefusal({
            enabled: appSettings.scheduledMessagesEnabled(),
            owner,
            agentLabel: scheduling?.label ?? null,
            capable: scheduling?.capabilities.scheduledSend === true,
            text,
            sendAt,
            now: Date.now(),
            count: scheduled.size,
          });
          if (refusal !== null || owner === null || descriptor.agent === null) {
            sendError(socket, 'schedule-failed', refusal ?? serverText('scheduleNoConversation'), undefined, requestId);
            giveBack();
            break;
          }
          const agent = descriptor.agent;
          void (async () => {
            try {
              const created = await scheduler.create(owner, agent, text, sendAt);
              drafts.delete(owner);
              broadcast({ type: 'composer.drafts', drafts: draftEntriesOf(registry.list(), drafts, owner) });
              send(socket, { type: 'schedule.created', requestId, id: created.id });
            } catch (error) {
              const detail = error instanceof Error ? error.message : String(error);
              console.warn('[scheduled] couldn\'t save a scheduled message:', detail);
              sendError(socket, 'schedule-failed', serverText('scheduleSaveFailed'), detail, requestId);
              giveBack();
            }
          })();
          break;
        }

        /* Sacarlo: su texto vuelve al cuadro de su pestana, en esta ventana. Con la pestana cerrada, queda para cuando se abra. */
        case 'schedule.cancel': {
          void (async () => {
            const outcome = await scheduler.cancel(message.id);
            if (outcome.kind === 'gone') {
              sendError(socket, 'schedule-failed', serverText('scheduleGone'));
              return;
            }
            if (outcome.kind === 'sending') {
              sendError(socket, 'schedule-failed', serverText('scheduleSending'));
              return;
            }
            const { agent, sessionId, text, keep } = outcome.message;
            const tab = registry
              .list()
              .find((entry) => entry.kind === 'agent' && entry.agent === agent && entry.sessionId === sessionId);
            if (tab !== undefined) {
              send(socket, { type: 'composer.prefill', terminalId: tab.terminalId, text, reason: 'unscheduled' });
              return;
            }
            /*
              Una que se cerro sin haber empezado no tiene fila en la barra desde
              donde abrirla, y ahi el texto no lo encontraria nadie: vuelve su
              pestana, dormida, con el texto en el cuadro.
            */
            const history = agents.get(agent)?.adapter.history;
            if (keep !== undefined && history !== undefined && !(await history.exists(keep.cwd, sessionId))) {
              const back = await registry.reopen({ agent, sessionId, ...keep }).catch(() => null);
              if (back !== null) {
                send(socket, { type: 'composer.prefill', terminalId: back.terminal.terminalId, text, reason: 'unscheduled' });
                return;
              }
            }
            drafts.leave({ agent, sessionId }, text);
          })().catch((error: unknown) => {
            const detail = error instanceof Error ? error.message : String(error);
            sendError(socket, 'schedule-failed', serverText('scheduleSaveFailed'), detail);
          });
          break;
        }

        /* Mandarlo ya, con las reglas de siempre: si el agente trabaja, espera. */
        case 'schedule.sendNow': {
          void scheduler
            .sendNow(message.id)
            .then((outcome) => {
              if (outcome === 'off') sendError(socket, 'schedule-failed', serverText('scheduleOff'));
              else if (outcome === 'gone') sendError(socket, 'schedule-failed', serverText('scheduleGone'));
              else if (outcome === 'sending') sendError(socket, 'schedule-failed', serverText('scheduleSending'));
            })
            .catch((error: unknown) => {
              const detail = error instanceof Error ? error.message : String(error);
              sendError(socket, 'schedule-failed', serverText('scheduleSaveFailed'), detail);
            });
          break;
        }

        /*
          Ajustes (Hito 41, §6.32). Una consola que ya no esta, o un disco que no
          deja escribir, se dicen; lo demas lo valido el parser. A una ventana
          remota no llega: lo frena `remoteRefusal`.
        */
        case 'settings.update': {
          const { type: _type, ...change } = message;
          void appSettings.update(change).catch((error: unknown) => {
            if (error instanceof AppSettingsChangeError) {
              // Hito 60: un esfuerzo que esa CLI no acepta solo lo manda una ventana vieja o ajena; basta el aviso general.
              sendError(
                socket,
                'settings-failed',
                error.reason === 'shell-not-installed' ? serverText('settingsShellMissing') : serverText('settingsFailed'),
              );
              return;
            }
            const detail = error instanceof Error ? error.message : String(error);
            console.warn('[settings] a change failed:', detail);
            sendError(socket, 'settings-failed', serverText('settingsFailed'), detail);
          });
          break;
        }

        /*
          Hito 66 (§6.41): una conversacion en el proyecto de ayuda. La carpeta
          la elige el servidor y la deja al dia antes de abrir; la pestana
          arranca en solo lectura por su carpeta (E6), y la oferta de la barra
          no vuelve a salir (E10). Contesta como `terminal.open`.
        */
        case 'help.open':
          void (async () => {
            try {
              await helpProject.prepare();
            } catch (error) {
              const detail = error instanceof Error ? error.message : String(error);
              console.warn('[help] the help folder could not be prepared:', detail);
              sendError(socket, 'help-failed', serverText('helpFailed', { detail }), detail, message.requestId);
              return;
            }
            try {
              const agent = chooseHelpAgent(agents.list(), message.agent ?? null, agents.defaultAgent());
              const descriptor = await registry.open({ cwd: helpProject.dir, ...(agent !== null ? { agent } : {}) });
              send(socket, { type: 'terminal.opened', requestId: message.requestId, terminal: descriptor });
            } catch (error) {
              if (error instanceof TerminalOpenError) {
                sendError(socket, error.code, error.text, error.detail, message.requestId);
              } else {
                const detail = error instanceof Error ? error.message : String(error);
                sendError(socket, 'internal', serverText('tabOpenFailed'), detail, message.requestId);
              }
              return;
            }
            await appSettings.dismissHelpOffer().catch((error: unknown) => {
              console.warn('[help] could not save that the offer was used:', error instanceof Error ? error.message : String(error));
            });
          })();
          break;

        // Hito 66: no volver a ofrecer la ayuda. Tambien desde un equipo remoto (E10).
        case 'help.dismiss':
          void appSettings.dismissHelpOffer().catch((error: unknown) => {
            const detail = error instanceof Error ? error.message : String(error);
            console.warn('[help] could not save the dismissed offer:', detail);
            sendError(socket, 'settings-failed', serverText('settingsFailed'), detail);
          });
          break;

        /*
          El acceso remoto (hito 37). Hasta aca solo llega una ventana del
          anfitrion: a un equipo remoto lo freno `remoteRefusal`. El estado
          nuevo sale a las ventanas del anfitrion por `remote.onChange`; aca
          solo se contesta lo que falla, y el codigo, que va **solo** a quien lo
          pidio.
        */
        case 'remote.configure': {
          const patch: { enabled?: boolean; port?: number } = {};
          if (message.enabled !== undefined) patch.enabled = message.enabled;
          if (message.port !== undefined) patch.port = message.port;
          void remote.configure(patch).catch((error: unknown) => sendRemoteError(socket, error));
          break;
        }

        case 'remote.pairing.start':
          try {
            send(socket, { type: 'remote.pairing.code', pairing: remote.startPairing() });
          } catch (error) {
            sendRemoteError(socket, error);
          }
          break;

        case 'remote.pairing.cancel':
          remote.cancelPairing();
          break;

        /*
          El telefono (hito 38): la respuesta lleva su llave privada dentro del
          texto del QR, asi que va solo a esta ventana, y si esta ventana se
          cierra sin cancelar, la llave se olvida igual (`teardown`).
        */
        case 'remote.phone.start':
          phonePairingOwner = socket;
          void remote
            .startPhonePairing()
            .then((pairing) => send(socket, { type: 'remote.phone.pairing', pairing }))
            .catch((error: unknown) => sendRemoteError(socket, error));
          break;

        case 'remote.phone.cancel':
          if (phonePairingOwner === socket) phonePairingOwner = null;
          remote.cancelPhonePairing();
          break;

        case 'remote.device.rename':
          void remote
            .renameDevice(message.deviceId, message.label)
            .then((renamed) => {
              if (!renamed) sendError(socket, 'remote-failed', serverText('remoteDeviceGone'));
            })
            .catch((error: unknown) => sendRemoteError(socket, error));
          break;

        case 'remote.device.revoke':
          void remote
            .revokeDevice(message.deviceId)
            .then((revoked) => {
              if (!revoked) sendError(socket, 'remote-failed', serverText('remoteDeviceGone'));
            })
            .catch((error: unknown) => sendRemoteError(socket, error));
          break;

        /*
          "Olvidar este equipo" del teléfono: se revoca el equipo con el que
          entró esta ventana, y ningún otro. Revocar cierra sus ventanas con
          4001, esta incluida: ése es el acuse. Una ventana del anfitrión no es
          un equipo, y no tiene nada que olvidar.
        */
        case 'remote.device.forgetSelf':
          if (deviceId === null) break;
          void remote.revokeDevice(deviceId).catch((error: unknown) => sendRemoteError(socket, error));
          break;
      }
    });

    let tornDown = false;
    const teardown = (): void => {
      // Se quitan los oyentes de este socket. Las terminales siguen vivas.
      // `close` y `error` pueden llegar los dos: la ventana se suelta del plan una sola vez.
      if (!tornDown) {
        tornDown = true;
        planLimits.release();
      }
      nativeVoice.releaseSocket(socket);
      if (phonePairingOwner === socket) {
        phonePairingOwner = null;
        remote.cancelPhonePairing();
      }
      globalSearch.cancel();
      pickers.closeAll();
      // La ventana ya no mira ninguna pestana (hito 53).
      tabFocus.leave(socket);
      registry.detachAll(listener);
      for (const terminalId of subscriptions) conversations.unsubscribe(terminalId);
      subscriptions.clear();
      for (const terminalId of gitSubscriptions) repos.unsubscribe(terminalId);
      gitSubscriptions.clear();
      for (const terminalId of memorySubscriptions) memory.unsubscribe(terminalId);
      memorySubscriptions.clear();
      clients.delete(socket);
      // `close` y `error` pueden llegar los dos: la baja se anota una sola vez.
      if (deviceId !== null && remoteSockets.delete(socket)) remote.noteDisconnected(deviceId);
    };

    socket.on('close', teardown);
    socket.on('error', teardown);
  });

  return () => {
    httpServer.off('upgrade', onUpgrade);
    registry.off('changed', onRegistryChanged);
    registry.off('activity', onRegistryActivity);
    registry.off('output', onRegistryOutput);
    suggestions.dispose();
    nativeVoice.dispose();
    registry.off('exit', onRegistryExit);
    index.off('status', onIndexStatus);
    index.off('projects', onIndexProjects);
    conversations.off('append', onConversationAppend);
    conversations.off('state', onConversationState);
    conversations.off('reset', onConversationReset);
    conversations.off('turns', onConversationTurns);
    conversations.off('plans', onConversationPlans);
    conversations.off('parts', onConversationParts);
    conversations.off('mode', onConversationMode);
    conversations.off('codexPermissions', onConversationCodexPermissions);
    conversations.off('waiting', onConversationWaiting);
    conversations.off('toolCall', onConversationToolCall);
    conversations.off('subagents', onConversationSubagents);
    conversations.off('liveQuestion', onConversationLiveQuestion);
    conversations.off('queue', onConversationQueue);
    repos.off('status', onGitStatus);
    memory.off('status', onMemoryStatus);
    worktrees.off('changed', onWorktreesChanged);
    worktrees.off('changed', onWorktreeFoldersChanged);
    worktrees.off('rows', onWorktreesChanged);
    stopAgentChanges();
    stopPlanLimits();
    planLimits.dispose();
    stopVaultStatus();
    stopNotesReplaced();
    appSettings.off('status', onAppSettingsStatus);
    stopRemoteStatus();
    stopRemoteRevoked();
    // El reloj para, y lo reservado se suelta en el apagado (`index.ts` espera a que termine).
    void scheduler.stop();
    for (const client of wss.clients) client.terminate();
    wss.close();
  };
}
