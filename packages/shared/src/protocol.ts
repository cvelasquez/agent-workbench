/**
 * Protocolo WebSocket entre el navegador y el servidor local.
 *
 * Version 7 - la copia propia.
 *
 * Cambio de la v1 a la v2: el WebSocket dejo de ser duenio de la pty. Las
 * terminales viven en el servidor y el socket solo se engancha a ellas. Por eso
 * existen `terminal.attach` y `terminal.replay`: un cliente que reconecta
 * recupera la pantalla sin que el proceso se haya enterado de nada.
 *
 * Lo que agrega la v3: la familia `conversation.*`. El servidor sigue el JSONL
 * de la sesion de una pestana y manda eventos ya recortados. El navegador nunca
 * ve una linea cruda del JSONL — pueden pesar 290 KB.
 *
 * Lo que agrega la v4: `git.*` y `files.*`. Las dos familias se dirigen a una
 * pestana por `terminalId` y **nunca** llevan una ruta absoluta: el servidor
 * resuelve todo dentro del `cwd` de esa pestana. Un servidor que lanza procesos
 * no puede aceptar rutas arbitrarias de un cliente, aunque el cliente sea el
 * navegador del propio usuario.
 *
 * Lo que agrega la v5: `terminal.open` lleva `kind`. Con `shell` se abre la
 * consola del sistema en vez de la CLI. Es el mismo transporte —`input`,
 * `resize`, `terminal.attach` no cambian— porque del lado del servidor las dos
 * cosas son una pty y nada mas; lo unico que cambia es que se lanza.
 *
 * Lo que cambia en la v6: `hello` deja de describir **una** CLI con campos
 * sueltos y trae la lista `agents`, cada una con sus capacidades, mas
 * `defaultAgent`. `terminal.open` puede pedir una CLI con `agent`, y una accion
 * que la CLI de la pestana no declara se rechaza con `agent-unsupported` en vez
 * de fallar a ciegas. `terminal.activity` suma `unknown`, para la CLI que no
 * publica su estado.
 *
 * Lo que cambia en la v7: la familia `vault.*` (la copia propia, hito 28), y
 * `SessionSummary` suma `storage` y `partial` y puede traer un `agent`
 * importado. Ningun `vault.*` nombra una ruta: la carpeta nueva es donde esta
 * parado un selector del servidor, una sesion se pide por `(agent, sessionId)`
 * y un proyecto por su `key`.
 *
 * Lo que agrega el hito 29 sin subir la version, porque es aditivo (D24):
 * `session.continue`, `session.continued`, `composer.prefill`,
 * `search.global`, `search.progress`, `search.results`, `search.cancel` y los
 * errores `continue-failed` y `search-failed`; y `offlineReason` en
 * `terminal.activity`, opcional. Un cliente anterior ignora los mensajes y el
 * campo nuevos, y uno anterior no manda ninguno de los pedidos.
 *
 * Lo que agrega el hito 37 sin subir la version, por lo mismo: la familia
 * `remote.*` (el acceso remoto, CLAUDE.md 14), `remoteClient` en `hello` y los
 * errores `remote-failed` y `remote-refused`. Ningun `remote.*` lleva una
 * credencial: el codigo para emparejar va solo al socket que lo pidio, y la
 * credencial de un equipo no viaja nunca por el WebSocket.
 *
 * Lo que agrega el hito 38 sin subir la version: `remote.phone.start`,
 * `remote.phone.cancel` y `remote.phone.pairing`, para emparejar la app de
 * Android (CLAUDE.md 14.9). `remote.phone.pairing` si lleva un secreto -la
 * semilla de la llave SSH del telefono, dentro del texto del QR-, y por eso va
 * solo al socket que lo pidio, como el codigo.
 *
 * Y las mejoras de la 0.4.0, sin subir la version: `composer.draft` y
 * `composer.drafts`, el borrador del cuadro guardado entre arranques (§6.29).
 * Un servidor anterior rechaza `composer.draft` con `bad-message`; la web solo
 * lo manda despues de recibir un `composer.drafts`, que ese servidor no manda.
 *
 * Y las mejoras del hilo, sin subir la version (§6.30): `requestId` en
 * `agent.submit` y su respuesta `agent.submitted`, que dice si el mensaje llego
 * a la CLI; y `conversation.subagents`, con `subagents` en `conversation.reset`,
 * los subagentes que siguen trabajando (§4.15). Un servidor anterior no contesta
 * ni manda nada de eso, y la web lo lleva como "sin acuse" y "sin subagentes".
 *
 * Y el hito 45, sin subir la version (§6.35): la cola de mensajes que esperan
 * en la CLI, en `conversation.queue`, en `queue` dentro de `conversation.reset`
 * y, opcional, dentro del `conversation.append` que la cambio; y el pedido
 * `agent.forceSend` con su respuesta `agent.forceSent` y el error
 * `force-send-failed`. Un servidor anterior no manda cola ni contesta el pedido,
 * y la web no ofrece el boton sin la capacidad `forceSend`. Despues, tambien sin
 * subirla (§6.35.1): `agent.editQueue` con su respuesta `agent.queueEdited`, el
 * error `queue-edit-failed` y el motivo `queue-edit` de `composer.prefill`. Un
 * servidor anterior no contesta el pedido, y la web no ofrece editar la cola
 * sin la capacidad `editQueue`.
 *
 * Y el hito 47, sin subir la version (§6.37): `plan.limits`, los limites del
 * plan de cada CLI, y `planLimitsSetup` en `AgentInfo`. Un servidor anterior no
 * los manda, y la web no dibuja el medidor del plan.
 *
 * Y el hito 48, sin subir la version (§6.38): la familia `worktree.*` (las ramas
 * aparte), el error `worktree-failed`, el motivo `requested` de
 * `composer.prefill`, y `worktree` en el descriptor de una pestana y en una
 * sesion, e `isGitRepo` en un proyecto, opcionales. Un servidor anterior no
 * contesta ningun `worktree.*` y no manda los campos, y la web no ofrece ramas
 * aparte sin `isGitRepo`.
 *
 * Y el hito 49, sin subir la version: `worktree.changes`, `changesDiff`,
 * `planReview`, `requestReview`, `sendReview`, `catchUp`, `planIntegrate` e
 * `integrate`, con sus respuestas; el estado contra la base y la revision en
 * cada fila, `readOnlyLaunch` en las capacidades, `review` en el descriptor,
 * `pasted` y `requestId` en `composer.prefill`, y la punta de la rama en el plan
 * de integrar y en `integrate`, todos opcionales. Un servidor anterior no manda
 * nada de eso, y la web no ofrece las acciones nuevas sin `behind` en la fila.
 *
 * Y la pregunta leida de la pantalla de la CLI (23-10-2026, §5.5.4), sin subir
 * la version: `conversation.liveQuestion` y `liveQuestion` en
 * `conversation.reset`, opcional. Se contesta con el `agent.answer` de siempre,
 * con el id que trae. Un servidor anterior no la manda, y la web sigue con la
 * barra de "esperando".
 *
 * Y el hito 51, sin subir la version (§6.39): los mensajes programados.
 * `schedule.create`, `schedule.cancel` y `schedule.sendNow`, con sus respuestas
 * `schedule.created` y `schedule.list`; el error `schedule-failed`; el motivo
 * `unscheduled` de `composer.prefill`; `scheduledSend` en las capacidades y
 * `scheduledMessages` en Ajustes. Un servidor anterior no manda la lista ni la
 * capacidad, y la web no ofrece programar.
 *
 * Y el hito 53, sin subir la version (§5.3.2): `composer.suggestion`, la
 * sugerencia que la CLI muestra en gris en su caja, y `terminal.attention`, la
 * pestana que mira cada ventana, que decide el foco que se le reporta a la CLI.
 * Un servidor anterior no manda la sugerencia e ignora la atencion.
 *
 * Y la voz nativa, sin subir la version (§5.3.3): `agent.voice` inicia, detiene
 * o cancela el dictado o la voz en vivo que la CLI ya trae (el servidor valida
 * la capacidad de esa terminal antes de escribir, y no se encola para despues
 * de una reconexion); `agent.voice.status` dice en que estado quedo, y
 * `agent.voice.text` trae el dictado terminado, para el cuadro. Un servidor
 * anterior no manda la capacidad `nativeVoice` y la web no ofrece voz. Desde el
 * 03-12-2026, `agent.voice.partial` trae lo que la CLI lleva escrito mientras
 * graba: una pagina anterior lo ignora, y con un servidor anterior el texto
 * llega recien al final, como antes. Desde el 23-12-2026, `hangingUp` en
 * `agent.voice.status` dice que una charla que se pidio colgar sigue abierta:
 * una pagina anterior no lo mira, y con un servidor anterior no llega.
 *
 * Y el hito 62, sin subir la version (§6.38): `returnTabs` en
 * `worktree.remove`, y en el plan de quitar `returnTo`, `integrated` y, por
 * pestana, `canReturn` y `review`. Un servidor anterior no manda nada de eso y
 * la web no ofrece las casillas; uno nuevo sin `returnTabs` cierra todo, como
 * antes.
 *
 * Y cerrar una pestana manteniendo lo programado (27-12-2026, §6.39), sin subir
 * la version: `keepScheduled` en `terminal.close` y `closedTab` en cada mensaje
 * de `schedule.list`. Un servidor anterior ignora el primero y cancela, como
 * hacia; la pagina que lo ofrece la sirve siempre uno nuevo.
 *
 * Reglas:
 *  - Sin `any`. Lo que entra de la red es `unknown` hasta que un parser lo
 *    estrecha.
 *  - Uniones discriminadas por `type`.
 *  - Un mensaje desconocido no rompe: se ignora y se avisa.
 */

import type { AgentDefaults } from './agent-controls.js';
import {
  CODEX_PERMISSION_BLOCK_REASONS,
  CODEX_PERMISSION_RESULT_STATUSES,
  isCodexPermissionPreset,
  parseCodexPermissionState,
  type CodexPermissionBlockReason,
  type CodexPermissionPreset,
  type CodexPermissionResultStatus,
  type CodexPermissionState,
} from './codex-permissions.js';
import { parseComposerDraft, type ComposerDraft } from './composer-draft.js';
import { parseHelpProjectInfo, type HelpProjectInfo } from './help.js';
import {
  AGENT_IDS,
  SESSION_AGENT_IDS,
  parseAgentInfo,
  type AgentId,
  type AgentInfo,
  type NativeVoiceMode,
  type SessionAgentId,
} from './agents.js';
import { isPermissionMode, type PermissionMode } from './permission-modes.js';
import {
  parseContextUsage,
  parseConversationEvent,
  parseConversationPart,
  parseConversationSubagent,
  parsePlanContent,
  parseQueuedPrompt,
  parseSessionPlan,
  CONVERSATION_IMAGE_REQUEST_SOURCES,
  CONVERSATION_STATES,
  MAX_QUEUED_PROMPTS,
  MAX_REPORTED_SUBAGENTS,
  type ContextUsage,
  type ConversationEvent,
  type ConversationImageRequestSource,
  type ConversationPart,
  type ConversationQuestionPart,
  type ConversationState,
  type ConversationSubagent,
  type PlanContent,
  type QueuedPrompt,
  type SessionPlan,
} from './conversation.js';
import {
  FILE_MEDIA_URL_PATTERN,
  isFileMediaUrl,
  isContentHash,
  parseDocCheckRef,
  parseDocCheckResult,
  parseDirectoryListing,
  parseDirectoryPickerListing,
  parseFilePreview,
  parseFileSearchResult,
  type DirectoryListing,
  type DirectoryPickerListing,
  type DocCheckRef,
  type DocCheckResult,
  type FilePreview,
  type FileSearchResult,
} from './files.js';
import { parseGitDiff, parseGitStatus, type GitDiff, type GitStatus } from './git.js';
import { parseScheduledMessage, type ScheduledMessage } from './scheduled-messages.js';
import {
  WORKTREE_CREATE_MODES,
  asCommitId,
  asUntrackedStamp,
  parseWorktreeChanges,
  parseWorktreeDeleteBranchPlan,
  parseWorktreeInspection,
  parseWorktreeIntegrateOutcome,
  parseWorktreeIntegratePlan,
  parseWorktreeKeptBranch,
  parseWorktreeRemoveOutcome,
  parseWorktreeRemovePlan,
  parseWorktreeRepoFolders,
  parseWorktreeReviewPlan,
  parseWorktreeRow,
  parseWorktreeSource,
  type WorktreeChanges,
  type WorktreeCreateMode,
  type WorktreeDeleteBranchPlan,
  type WorktreeInspection,
  type WorktreeIntegrateOutcome,
  type WorktreeIntegratePlan,
  type WorktreeKeptBranch,
  type WorktreeRemoveOutcome,
  type WorktreeRemovePlan,
  type WorktreeRepoFolders,
  type WorktreeReviewPlan,
  type WorktreeRow,
  type WorktreeSource,
} from './worktrees.js';
import {
  parseMemoryChange,
  parseMemoryInstallOptions,
  parseMemoryNoteContent,
  parseMemoryStatus,
  type MemoryChange,
  type MemoryInstallOptions,
  type MemoryNoteContent,
  type MemoryStatus,
} from './memory.js';
import { parseNote, type Note } from './notes.js';
import { parsePlanLimits, type PlanLimits } from './plan-limits.js';
import {
  parseIndexStatus,
  parseProjectLocationPreview,
  parseProjectSummary,
  parseTerminalDescriptor,
  TERMINAL_ACTIVITIES,
  TERMINAL_KINDS,
  TERMINAL_OFFLINE_REASONS,
  type IndexStatus,
  type ProjectLocationPreview,
  type ProjectSummary,
  type SessionId,
  type TerminalActivity,
  type TerminalDescriptor,
  type TerminalId,
  type TerminalKind,
  type TerminalOfflineReason,
} from './models.js';
import {
  asArrayFiltered,
  asArrayOf,
  asBoolean,
  asFiniteNumber,
  asLiteral,
  asNonEmptyString,
  asPositiveInt,
  asRecord,
  asString,
  asStringArray,
  parseJson,
} from './validation.js';
import {
  GLOBAL_SEARCH_MAX_QUERY_CHARS,
  parseGlobalSearchProgress,
  parseGlobalSearchResult,
  type GlobalSearchProgress,
  type GlobalSearchResult,
} from './search.js';
import { isNotesSourceId, isVaultSessionId, parseVaultStatus, type VaultStatus } from './vault.js';
import {
  cleanDeviceLabel,
  parseRemoteAccessStatus,
  parseRemotePairingCode,
  parseRemotePhonePairing,
  type RemoteAccessStatus,
  type RemotePairingCode,
  type RemotePhonePairing,
} from './remote.js';
import { parseServerText, type ServerText } from './server-text.js';
import {
  FILES_CHECK_MAX_PATH_CHARS,
  NAMED_PATHS_MAX,
  NAMED_PATH_KINDS,
  NAMED_PLACES,
  isShownKind,
  type NamedPathInfo,
} from './thread-paths.js';
import {
  parseAppSettingsChange,
  parseAppSettingsStatus,
  type AppSettingsChange,
  type AppSettingsStatus,
} from './settings.js';

/** Se incrementa cuando el contrato cambia de forma incompatible. */
export const PROTOCOL_VERSION = 8;

/** Ruta del WebSocket. El resto del servidor sirve la UI. */
export const WS_PATH = '/ws';

/** Nombre del parametro de query que lleva el token de arranque. */
export const TOKEN_QUERY_PARAM = 'token';

// ---------------------------------------------------------------------------
// Cliente -> servidor
// ---------------------------------------------------------------------------

/** Teclas del usuario, tal cual las entrega xterm. Van sin filtrar al pty. */
export interface ClientInputMessage {
  type: 'input';
  terminalId: TerminalId;
  data: string;
}

/** Control nativo de voz. El servidor verifica la capacidad de esa terminal antes de escribir. */
export interface ClientAgentVoiceMessage {
  type: 'agent.voice';
  terminalId: TerminalId;
  mode: NativeVoiceMode;
  action: 'start' | 'stop' | 'cancel';
}

/**
 * Topes del cuadro de escritura.
 *
 * Viven en `shared` porque los dos lados los necesitan y por motivos distintos:
 * el cliente para avisar antes de mandar 12 MB por el socket, el servidor para
 * hacerlos cumplir. Un limite que solo conoce el cliente no es un limite.
 */
export const MAX_SUBMIT_IMAGE_BYTES = 12 * 1024 * 1024;
export const MAX_SUBMIT_IMAGES = 8;

/**
 * Los archivos adjuntos, aparte de las imagenes (hito 33, §6.21). Un PDF o un
 * log: cualquier documento que el agente pueda abrir por ruta.
 */
export const MAX_SUBMIT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_SUBMIT_FILES = 4;

/** Una imagen pegada en el cuadro de escritura. */
export interface SubmitImage {
  /** Tipo declarado por el navegador. El servidor comprueba la firma real. */
  mediaType: string;
  /** Contenido en base64, sin el prefijo `data:`. */
  data: string;
}

/**
 * Un archivo adjunto en el cuadro de escritura (hito 33, §6.21).
 *
 * Viajan los bytes y un nombre, nunca una ruta. El nombre es una **pista**: el
 * servidor lo reduce a letras, numeros, punto, guion y guion bajo antes de
 * usarlo dentro del nombre que arma el, y la carpeta la pone el (CLAUDE.md 2.4).
 */
export interface SubmitFile {
  /** El nombre del archivo tal como lo eligio el usuario, sin carpeta. */
  name: string;
  /** Contenido en base64, sin el prefijo `data:`. */
  data: string;
}

/**
 * Un mensaje escrito en el cuadro de escritura de la conversacion.
 *
 * No es un `input` con mas cosas: es una operacion distinta. `input` son teclas
 * y va crudo al pty; esto es *un mensaje*, que el servidor convierte en un
 * pegado con su Enter, guarda las imagenes en disco y las nombra por ruta.
 * Separarlos es lo que permite que las teclas sigan sin pasar por ningun filtro
 * (CLAUDE.md 5) mientras el cuadro de escritura tiene reglas propias.
 */
export interface ClientSubmitMessage {
  type: 'agent.submit';
  terminalId: TerminalId;
  /** Texto tal como lo escribio el usuario, con sus saltos de linea. */
  text: string;
  /** Imagenes pegadas, en el orden en que se pegaron. */
  images: SubmitImage[];
  /**
   * Archivos adjuntos, en el orden en que se agregaron (hito 33). Ausente es
   * ninguno: un cliente anterior no lo manda y un servidor anterior lo ignora,
   * asi que el protocolo no cambia de version.
   */
  files?: SubmitFile[];
  /** false para dejarlo escrito en el prompt sin enviarlo. */
  send?: boolean;
  /**
   * Con el, el servidor contesta una sola vez con `agent.submitted`: si el
   * mensaje llego a la CLI o no (§6.30). Ausente, no contesta nada, como antes.
   */
  requestId?: string;
  /**
   * true si esto **no salio del cuadro**: un comando que manda un control, como
   * el combo de esfuerzo o el de modelo (§5.4). El borrador de la pestana no se
   * toca (§6.29): lo que el usuario venia escribiendo sigue siendo suyo. Ausente
   * —el cuadro, o un cliente anterior— el borrador se vacia, como siempre.
   */
  keepDraft?: boolean;
}

/** Encola texto en Codex sin cambiar el envio normal de Enter. */
export interface ClientCodexQueueMessage {
  type: 'agent.codexQueue';
  terminalId: TerminalId;
  requestId: string;
  text: string;
}

/**
 * Respuesta a una pregunta de eleccion, elegida desde la conversacion.
 *
 * **Viaja lo elegido, no las teclas.** El cliente manda indices de opciones
 * contra la pregunta que el propio servidor le mando; traducirlos a la
 * secuencia que entiende el menu de la CLI es cosa de `pty-input.ts`, que es el
 * unico lugar del proyecto que sabe de secuencias de escape (§5.3). Si esto
 * viajara como teclas, cualquier bug de la UI —o una pagina que consiga
 * hablarle al servidor— escribiria lo que quisiera en la terminal.
 *
 * `toolUseId` no es decorativo: identifica **que** pregunta se esta
 * respondiendo, y el servidor rechaza el mensaje si no es la que esta abierta.
 * Sin eso, una respuesta que sale tarde —porque el usuario ya contesto en la
 * solapa CLI— entra como teclas sueltas en el prompt.
 */
/**
 * Una respuesta escrita en vez de elegida.
 *
 * La CLI ofrece `Type something` al final de cada pregunta, y hasta el hito 16
 * eso obligaba a irse a la solapa CLI — que es justo lo que la tarjeta viene a
 * evitar. Verificado contra la 2.1.260 en las tres posiciones posibles: unica
 * pregunta, primera de dos y ultima de dos.
 */
export interface FreeTextSelection {
  kind: 'free';
  /** Lo que escribio el usuario. El servidor lo sanea antes de escribirlo. */
  text: string;
}

/** Lo elegido en una pregunta: indices de opciones, o texto propio. */
export type AnswerSelection = number[] | FreeTextSelection;

export interface ClientAnswerMessage {
  type: 'agent.answer';
  terminalId: TerminalId;
  /** El `id` del `tool_use` que hizo la pregunta. */
  toolUseId: string;
  /** Lo elegido, una entrada por pregunta y en el mismo orden. */
  selections: AnswerSelection[];
}

/**
 * Cambia el modo de permiso de una pestana.
 *
 * Viaja **el modo destino**, no las teclas: la CLI no tiene comando de barra
 * para esto y la unica forma de cambiarlo en una sesion viva es `shift+tab`,
 * que cicla. Cuantas veces hay que mandarlo lo decide el servidor, que es el
 * que sabe en que modo esta la pestana (§5.4.2). Si el cliente mandara las
 * pulsaciones, cualquier desincronizacion dejaria al usuario en un modo que no
 * eligio.
 */
export interface ClientPermissionModeMessage {
  type: 'agent.mode';
  terminalId: TerminalId;
  /** Uno de `PERMISSION_MODE_CYCLE`. */
  mode: PermissionMode;
}

/** Requests one fixed Codex permission preset; the browser never sends a CLI command. */
export interface ClientCodexPermissionsMessage {
  type: 'agent.codexPermissions';
  terminalId: TerminalId;
  requestId: string;
  preset: CodexPermissionPreset;
}

/**
 * Esconde de la barra lateral, o vuelve a mostrar, un grupo de sesiones.
 *
 * **No borra nada.** El `.jsonl` es de la CLI —es lo que usa `--resume`— y de
 * `~/.claude/` solo leemos (CLAUDE.md 2.1). Lo que se guarda es una lista de
 * ids en el directorio de configuracion propio.
 *
 * Un solo mensaje para las dos direcciones: archivar y restaurar son el mismo
 * cambio con el booleano al reves, y separarlos duplicaria el camino entero
 * para no ganar nada.
 */
export interface ClientArchiveSessionsMessage {
  type: 'session.archive';
  sessionIds: SessionId[];
  archived: boolean;
}

/** Interrumpe lo que la CLI este haciendo. Es un `Esc`, ni mas ni menos. */
export interface ClientInterruptMessage {
  type: 'agent.interrupt';
  terminalId: TerminalId;
}

/**
 * Que el agente lea ya lo que espera en la cola de la CLI (hito 45, §6.35).
 *
 * Es para cuando el agente va por mal camino: en lo demas conviene que la CLI
 * elija cuando entregarlo. Viaja el pedido y no las teclas: cual es la forma
 * de cada CLI —su tecla de "enviar ya", o detener y volver a mandar— lo decide
 * el servidor. Solo con la capacidad `forceSend`, algo en cola y la CLI sin
 * esperar al usuario. Responde `agent.forceSent` una sola vez, con un `error`
 * antes si no se hizo.
 */
export interface ClientForceSendMessage {
  type: 'agent.forceSend';
  terminalId: TerminalId;
  requestId: string;
}

/**
 * Sacar de la cola de la CLI lo que espera, para editarlo en el cuadro
 * (§6.35.1), como la flecha arriba de la CLI. Salen **todos** los mensajes en
 * cola, juntos: la CLI no saca uno solo. Viaja el pedido y no las teclas: las
 * de cada CLI, y como se comprueba en su pantalla que salieron, las decide el
 * servidor. Solo con la capacidad `editQueue`, algo en cola y la CLI sin
 * esperar al usuario. El texto llega en un `composer.prefill` con `queue-edit`,
 * y despues `agent.queueEdited`, una sola vez, con un `error` antes si no se
 * hizo.
 */
export interface ClientEditQueueMessage {
  type: 'agent.editQueue';
  terminalId: TerminalId;
  requestId: string;
}

/** Que se deshace al volver a antes de un mensaje (hito 44). */
export type RewindRestore = 'conversation' | 'conversation-and-code';
export const REWIND_RESTORES: readonly RewindRestore[] = ['conversation', 'conversation-and-code'];

/**
 * Volver a antes de un mensaje propio (hito 44, §4.16): la app maneja el menu de
 * rewind de la CLI, comprobando en su pantalla cada paso, y el mensaje vuelve
 * al cuadro (`composer.prefill` con `rewound`). Solo con la capacidad
 * `rewind` y la CLI libre. Responde `agent.rewound`, o un `error`
 * `rewind-failed` con el mismo `requestId`.
 */
export interface ClientRewindMessage {
  type: 'agent.rewind';
  terminalId: TerminalId;
  /** El mensaje del hilo: el del usuario antes del que se vuelve. */
  eventId: string;
  restore: RewindRestore;
  requestId: string;
}

/**
 * "Editar" en la burbuja "enviado" con la CLI que no devuelve el mensaje al
 * detenerla (hito 64, Codex, §10.26): detiene al agente si esta trabajando,
 * espera a que quede libre y vuelve a antes de ese mensaje con el menu de la
 * CLI, como `agent.rewind`. El mensaje vuelve al cuadro con `stopped-early`.
 * Solo con la capacidad `editSentByRewind`, y solo con el ultimo mensaje del
 * hilo. Responde `agent.rewound`, o un `error` `edit-failed` con el mismo
 * `requestId`.
 */
export interface ClientEditSentMessage {
  type: 'agent.editSent';
  terminalId: TerminalId;
  /** El mensaje del hilo que es la burbuja (`QueuedPrompt.eventId`). */
  eventId: string;
  requestId: string;
}

/**
 * Nuevo tamano del terminal. Reenviarlo al pty no es opcional: un pty con
 * tamano desincronizado rompe el renderizado de la CLI.
 */
export interface ClientResizeMessage {
  type: 'resize';
  terminalId: TerminalId;
  cols: number;
  rows: number;
}

/**
 * La pestana que mira esta ventana: la activa, si la ventana tiene el foco y se
 * ve; null si ninguna (hito 53, §5.3.2). Con una CLI que lo declara, la pestana
 * tiene el foco si alguna ventana la mira, y eso es lo que se le reporta: Claude
 * Code sin foco no pide la sugerencia. La web lo manda al cambiar y al conectar.
 * Un servidor anterior lo ignora.
 */
export interface ClientTerminalAttentionMessage {
  type: 'terminal.attention';
  terminalId: TerminalId | null;
}

/**
 * El narrador (hito 57, §6.40): la unica pestana de toda la app cuyos mensajes
 * se leen en voz alta, y la ventana que los lee. Una sola, para que no se
 * crucen dos voces entre ventanas o equipos.
 */
export interface NarratorHolder {
  terminalId: TerminalId;
  /**
   * La ventana que lo encendio: un id al azar que la web guarda en
   * `sessionStorage` (sobrevive a un F5, es otro en cada ventana). Solo ella
   * habla; las demas muestran que se narra en otra.
   */
  windowId: string;
}

/** Forma de `NarratorHolder.windowId`: lo genera la web, y nada mas viaja. */
export const NARRATOR_WINDOW_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Encender el narrador en una pestana, para esta ventana, o apagarlo (null).
 * Encenderlo en otra pestana, o desde otra ventana, reemplaza al anterior. El
 * servidor contesta a todas con `narrator.state`. Un servidor anterior lo
 * ignora, y la web no ofrece el narrador sin un `narrator.state` del arranque.
 */
export interface ClientNarratorSetMessage {
  type: 'narrator.set';
  narrator: NarratorHolder | null;
}

/**
 * Abrir una pestana.
 *
 * Si `resumeSessionId` viene, se lanza con `--resume` sobre esa conversacion.
 * Si no, el servidor genera un UUID nuevo y lo pasa con `--session-id`, para
 * saber de antemano que archivo JSONL va a escribir (ver CLAUDE.md 4.8).
 */
export interface ClientOpenTerminalMessage {
  type: 'terminal.open';
  /** Eco para casar la respuesta con la peticion. */
  requestId: string;
  cwd: string;
  resumeSessionId?: SessionId;
  label?: string;
  /**
   * Que lanzar. Ausente significa `agent`, que es lo que pedian los clientes
   * de la v4. Con `shell` se abre la consola del sistema: sin `--session-id`,
   * sin conversacion y sin persistirse entre arranques.
   */
  kind?: TerminalKind;
  /**
   * Que CLI lanzar. Ausente, decide el servidor: reanudando, la de esa sesion;
   * si no, la de la ultima pestana del mismo proyecto, o la CLI por defecto.
   * Solo cuenta para `kind: 'agent'`.
   */
  agent?: AgentId;
  /**
   * Lo pone el **parser**, nunca un cliente: el mensaje pidio una CLI que este
   * lado no conoce, con el valor tal cual llego.
   *
   * Va aparte de `agent` para que ese campo sea siempre un id valido. Ignorarlo
   * abriria la CLI por defecto en lugar de la pedida, que es peor que no abrir
   * nada: el servidor responde `agent-unsupported` y no abre la pestana.
   */
  unsupportedAgent?: string;
  /**
   * Un pedido para el agente de la pestana nueva (21-11-2026: "Pedirle al
   * agente que lo configure", en el dialogo de la status line). Se manda cuando
   * la CLI avisa que esta lista, como la revision de una rama (§6.38); si no
   * avisa o no llega a tiempo, queda en su cuadro y lo manda el usuario. Es lo
   * que el usuario escribiria: la app no hace nada con el. Solo con `agent`.
   * Recortado a `OPEN_PROMPT_MAX_CHARS` por el parser. Un servidor anterior lo
   * ignora y abre la pestana sin pedido.
   */
  prompt?: string;
}

/** Tope del pedido de `terminal.open`: el de la status line mide menos de 2 000. */
export const OPEN_PROMPT_MAX_CHARS = 8_000;

/** Cierra la pestana y termina el proceso. */
/**
 * Le da proceso a una pestana dormida, o revive una que murio.
 *
 * Es lo unico nuevo que hace falta para que arrancar la aplicacion no lance una
 * CLI por pestana: la conversacion, el medidor y los paneles salen del archivo
 * y del `cwd`, asi que una pestana sin proceso se lee igual. La pty aparece
 * cuando hay algo que escribirle al agente, y eso lo decide el usuario.
 *
 * Reusa el mismo `terminalId` y el mismo `sessionId`: no es una pestana nueva,
 * es la misma que ya estaba en pantalla.
 */
export interface ClientWakeTerminalMessage {
  type: 'terminal.wake';
  terminalId: TerminalId;
  requestId?: string;
}

export interface ClientCloseTerminalMessage {
  type: 'terminal.close';
  terminalId: TerminalId;
  /**
   * Lo programado en su conversacion se mantiene (27-12-2026, §6.39): a la hora
   * la app vuelve a abrirla y lo manda. Ausente: se cancela, como siempre.
   */
  keepScheduled?: true;
}

/**
 * Engancha este socket a una terminal existente y pide el buffer de replay.
 * Es lo que corre despues de recargar el navegador.
 */
export interface ClientAttachTerminalMessage {
  type: 'terminal.attach';
  terminalId: TerminalId;
  /** Tamano actual del contenedor, para sincronizar el pty al reenganchar. */
  cols: number;
  rows: number;
}

/** Deja de recibir salida de esa terminal, sin matarla. */
export interface ClientDetachTerminalMessage {
  type: 'terminal.detach';
  terminalId: TerminalId;
}

export interface ClientRenameTerminalMessage {
  type: 'terminal.rename';
  terminalId: TerminalId;
  label: string;
}

/** Nuevo orden de las pestanas. Se persiste del lado del servidor. */
export interface ClientReorderTabsMessage {
  type: 'tabs.reorder';
  terminalIds: TerminalId[];
}

/** Fuerza un reindexado completo. */
export interface ClientRefreshIndexMessage {
  type: 'index.refresh';
}

/**
 * Empieza a seguir el JSONL de la sesion de esta pestana.
 *
 * La respuesta es un `conversation.reset` con el tramo final de la
 * conversacion; despues llegan `conversation.append` a medida que la CLI
 * escribe.
 */
export interface ClientSubscribeConversationMessage {
  type: 'conversation.subscribe';
  terminalId: TerminalId;
}

/** Deja de seguirla. El seguimiento se apaga cuando no queda nadie mirando. */
export interface ClientUnsubscribeConversationMessage {
  type: 'conversation.unsubscribe';
  terminalId: TerminalId;
}

/**
 * Pide el tramo anterior a un evento ya recibido.
 *
 * Va por id y no por indice a proposito: el cliente puede tener una vista
 * parcial y los indices se corren cuando el servidor descarta eventos viejos.
 */
export interface ClientLoadMoreConversationMessage {
  type: 'conversation.loadMore';
  terminalId: TerminalId;
  beforeEventId: string;
  limit: number;
}

/**
 * Hito 69. Pide los eventos de la conversacion anterior (`continuedFrom`) de
 * una pestana continuada con `↪`. Sin `beforeEventId`, el tramo final; con el,
 * la pagina anterior.
 */
export interface ClientPriorConversationMessage {
  type: 'conversation.prior';
  terminalId: TerminalId;
  beforeEventId?: string;
  limit: number;
}

/**
 * Hito 69. Abre una conversacion existente en una pestana de solo lectura (sin
 * proceso de CLI), por ejemplo la de una rama aparte ya quitada. Nombra la
 * sesion por `(agent, sessionId)`, nunca por ruta (§2.4).
 */
export interface ClientOpenReadOnlySessionMessage {
  type: 'session.openReadOnly';
  requestId: string;
  agent: SessionAgentId;
  sessionId: SessionId;
  label?: string;
}

/**
 * Pide el contenido de una imagen del historial.
 *
 * Los eventos llevan la referencia y no los bytes: el JSONL las guarda en
 * base64 y una conversacion con capturas pesaria megas en cada carga. Esto es
 * lo que se manda cuando una miniatura entra en pantalla.
 */
export interface ClientConversationImageMessage {
  type: 'conversation.image';
  terminalId: TerminalId;
  eventId: string;
  /** Posicion dentro de su fuente. */
  index: number;
  /**
   * En cual de las formas buscarla. Ver `ConversationImageSource`; con
   * `queued`, `eventId` es el id de un mensaje en cola o enviado (§6.35).
   */
  source: ConversationImageRequestSource;
}

/**
 * Empieza a mirar el estado de git del `cwd` de esta pestana.
 *
 * Igual que la conversacion: refcount en el servidor, y el watcher del repo se
 * apaga cuando no queda nadie mirando. Un `git status` por pestana abierta,
 * corriendo para nadie, es exactamente lo que no queremos.
 */
export interface ClientSubscribeGitMessage {
  type: 'git.subscribe';
  terminalId: TerminalId;
}

export interface ClientUnsubscribeGitMessage {
  type: 'git.unsubscribe';
  terminalId: TerminalId;
}

/** Relee el estado ahora, sin esperar al watcher. */
export interface ClientRefreshGitMessage {
  type: 'git.refresh';
  terminalId: TerminalId;
}

/** Diff de un archivo. `path` es relativo a la raiz del repo. */
export interface ClientGitDiffMessage {
  type: 'git.diff';
  terminalId: TerminalId;
  path: string;
  /** true para el diff del area de staging. */
  staged: boolean;
}

/**
 * Contenido de un directorio. `path` es relativo al `cwd` de la pestana;
 * cadena vacia = raiz. Nunca absoluto.
 */
export interface ClientListFilesMessage {
  type: 'files.list';
  terminalId: TerminalId;
  path: string;
  /**
   * true para que vengan tambien las entradas que se ocultan solas.
   *
   * Es el ojo del panel. Sin esto no hay forma de mirar un archivo que
   * `.gitignore` esconde —un `.env` de ejemplo, un `dist/` recien construido—
   * mas que desde afuera de la aplicacion.
   */
  includeHidden?: boolean;
}

/**
 * Busca archivos por nombre dentro del `cwd` de la pestana.
 *
 * Un nivel por peticion sirve para recorrer y no para buscar, asi que esto es
 * lo unico del panel que mira mas de un nivel de una. Va acotado por tres topes
 * a la vez —resultados, directorios visitados y tiempo— porque en un repo
 * grande cualquiera de los tres solo se queda corto.
 */
export interface ClientSearchFilesMessage {
  type: 'files.search';
  terminalId: TerminalId;
  query: string;
  /** El mismo ojo que `files.list`: con true, tambien busca en lo ignorado. */
  includeHidden?: boolean;
}

/** Previsualizacion de solo lectura de un archivo del `cwd`. */
export interface ClientReadFileMessage {
  type: 'files.read';
  terminalId: TerminalId;
  path: string;
}

/**
 * Pregunta si cambiaron en el disco los documentos que se estan viendo (Hito
 * 65, §6.31): un archivo por su ruta relativa, como en `files.read`, y un plan
 * por su ref, como en `plans.read`. Las mismas guardas que leerlos.
 *
 * Solo lo manda una pagina que recibio una `version` con el documento: un
 * servidor anterior no la manda, y nunca recibe este pedido.
 */
export interface ClientCheckDocsMessage {
  type: 'docs.check';
  terminalId: TerminalId;
  /** Eco: la respuesta lo trae. */
  requestId: string;
  docs: DocCheckRef[];
}

/** Cuantos documentos lleva como mucho un `docs.check`: el visor pregunta por el que se ve. */
export const DOCS_CHECK_MAX = 8;

/**
 * Pide la direccion de una imagen o un PDF del `cwd` para mostrarlo (Hito 65,
 * §6.4): el servidor hace las guardas de `files.read`, mira sus bytes y su
 * tamano, y contesta con un pase. Solo lo manda una pagina que recibio
 * `FilePreview.media`, o por un HTML que se va a ver formateado (§6.4.2).
 */
export interface ClientFileMediaMessage {
  type: 'files.media';
  terminalId: TerminalId;
  requestId: string;
  path: string;
}

/** Cuantas rutas lleva como mucho un `files.check`. */
export const FILES_CHECK_MAX_PATHS = 100;

/**
 * Pregunta cuales de esas rutas son archivos del `cwd` de la pestana (§6.33).
 *
 * Es lo que deja abrir desde el hilo un archivo que el agente nombro: el hilo
 * solo vuelve enlace lo que el servidor dijo que existe. Las rutas son
 * **relativas**, como en `files.read`, y pasan por el mismo guardia (§6.3): una
 * que sale del proyecto, o un enlace hacia afuera, cuenta como que no esta. El
 * parser descarta las que no tienen forma en vez de invalidar el pedido.
 *
 * Solo lo manda una pagina cuyo servidor dijo `fileCheck` en `hello`: un
 * servidor anterior contestaria cada pedido con un cartel de mensaje invalido.
 */
export interface ClientCheckFilesMessage {
  type: 'files.check';
  terminalId: TerminalId;
  /** Eco: la respuesta lo trae, y con el la pagina sabe que rutas pregunto. */
  requestId: string;
  paths: string[];
}

/**
 * Guarda un archivo del `cwd` editado en el visor (Hito 46, §6.36).
 *
 * La ruta es **relativa**, como en `files.read`, y el servidor solo reemplaza
 * el contenido de un archivo que ya existe: no crea, no renombra, no borra, y
 * nunca escribe en la carpeta de una CLI. `baseHash` es la huella de lo que se
 * abrio (`FilePreview.hash`): si el disco ya no la tiene, porque el agente u
 * otro programa lo cambio, no se escribe nada y se contesta `changed`.
 *
 * Solo lo manda una pagina cuyo servidor dijo `fileWrite` en `hello`.
 */
export interface ClientWriteFileMessage {
  type: 'files.write';
  terminalId: TerminalId;
  /** Eco: la respuesta, o el error, lo trae. */
  requestId: string;
  path: string;
  /** El texto entero, con `\n`: el servidor le devuelve los saltos de linea del archivo. */
  text: string;
  baseHash: string;
}

/**
 * Pide el contenido de un plan de esta pestana.
 *
 * Viaja el **nombre del archivo** que el servidor mando en la lista de planes,
 * nunca una ruta: la carpeta la pone el servidor, y antes de leer comprueba que
 * ese plan sea uno de los que esta conversacion nombro. Es la regla de §2.4
 * aplicada a la tercera carpeta de `~/.claude/` que la app lee.
 */
export interface ClientReadPlanMessage {
  type: 'plans.read';
  terminalId: TerminalId;
  fileName: string;
}

/**
 * Abre la ruta con la aplicacion que el sistema tenga asociada.
 *
 * No se elige editor ni se configura ninguno: se delega en el sistema
 * operativo, que ya sabe cual es el del usuario.
 */
export interface ClientRevealFileMessage {
  type: 'files.reveal';
  terminalId: TerminalId;
  path: string;
}

/** Cuantos mensajes lleva como mucho un `files.named`. */
export const FILES_NAMED_MAX_EVENTS = 50;
/** El largo de un id de mensaje que se acepta: los de las CLIs son uuid o poco mas. */
export const FILES_NAMED_MAX_EVENT_ID_CHARS = 200;

/**
 * Pregunta que nombran esos mensajes del agente que se pueda mostrar o abrir
 * (§6.33.1, 21-12-2026): las imagenes y los videos, del proyecto o de afuera, y
 * las carpetas y los archivos de afuera.
 *
 * Viajan **ids de mensajes, nunca rutas** (§2.4): el servidor lee el texto de
 * cada uno con `namedPathsOf`, el mismo parser que la pagina, y contesta lo que
 * existe y pasa sus guardas. Un id que el servidor no tiene, o un mensaje que no
 * es del agente, no nombra nada. Solo lo manda una pagina cuyo servidor dijo
 * `namedPaths` en `hello`.
 */
export interface ClientNamedPathsMessage {
  type: 'files.named';
  terminalId: TerminalId;
  /** Eco: la respuesta lo trae. */
  requestId: string;
  eventIds: string[];
}

/**
 * La direccion de una imagen o un video que nombro un mensaje del agente
 * (§6.33.1): el mensaje y la posicion de la ruta en `namedPathsOf` de su texto.
 * Se contesta con un pase, como `files.media` (§6.4.1).
 */
export interface ClientNamedMediaMessage {
  type: 'files.namedMedia';
  terminalId: TerminalId;
  requestId: string;
  eventId: string;
  index: number;
}

/**
 * Muestra en el explorador del sistema lo que nombro un mensaje del agente
 * (§6.33.1): una carpeta, abierta, o un archivo, elegido dentro de la suya.
 * **Nunca abre ni ejecuta el archivo.** Un equipo remoto no lo puede pedir: se
 * abriria en el escritorio del anfitrion (§14).
 */
export interface ClientNamedRevealMessage {
  type: 'files.namedReveal';
  terminalId: TerminalId;
  eventId: string;
  index: number;
}

/**
 * Notas sueltas (`notes.*`).
 *
 * No van dirigidas a ninguna pestana: son del usuario, no de un proyecto. El
 * `noteId` lo genera el cliente —asi puede activar la solapa nueva sin esperar
 * la respuesta— y el servidor solo lo acepta si tiene forma de id y no existe.
 * Los `imageId`, en cambio, los pone el servidor: son los que nombran archivos
 * en disco, y una ruta nunca la elige el cliente (CLAUDE.md 2.4).
 */
export interface ClientCreateNoteMessage {
  type: 'notes.create';
  noteId: string;
}

export interface ClientUpdateNoteMessage {
  type: 'notes.update';
  noteId: string;
  text: string;
  /**
   * El `Note.rev` del texto sobre el que se escribio; 0 si la nota no traia.
   * Ausente con una pagina anterior: lo tecleado se toma tal cual.
   */
  rev?: number;
}

/** §13.16: volver al texto de antes de lo que llego de otra PC (`Note.from`). */
export interface ClientUndoNoteMessage {
  type: 'notes.undo';
  noteId: string;
}

/** §13.16: la nota se cerro en otra PC y aca se conserva: no se vuelve a avisar. */
export interface ClientKeepNoteMessage {
  type: 'notes.keep';
  noteId: string;
}

/** Cerrar una nota es borrarla, con sus imagenes. El cliente confirma antes. */
export interface ClientDeleteNoteMessage {
  type: 'notes.delete';
  noteId: string;
}

export interface ClientAddNoteImageMessage {
  type: 'notes.addImage';
  noteId: string;
  image: SubmitImage;
}

export interface ClientAddNoteFileMessage {
  type: 'notes.addFile';
  noteId: string;
  file: SubmitFile;
}

export interface ClientRemoveNoteFileMessage {
  type: 'notes.removeFile';
  noteId: string;
  fileId: string;
}

export interface ClientNoteFileMessage {
  type: 'notes.file';
  fileId: string;
}

export interface ClientRemoveNoteImageMessage {
  type: 'notes.removeImage';
  noteId: string;
  imageId: string;
}

/** Pide el contenido de una imagen de una nota, cuando la miniatura se dibuja. */
export interface ClientNoteImageMessage {
  type: 'notes.image';
  imageId: string;
}

/**
 * Manda una nota entera al agente de una pestana.
 *
 * **Solo viajan los dos ids.** El texto y las imagenes ya estan en el servidor
 * —`notes.json` y `notes-images/`—, asi que hacerlos subir al navegador y
 * volver a bajar en base64 solo para reenviarlos seria mover megas por el
 * socket para nada. El servidor arma el mismo pegado que `agent.submit` y usa
 * el mismo `pty-input.ts`: no hay un segundo camino que escriba en la pty.
 *
 * **La nota no se borra.** Mandarla no es cerrarla; cerrar es lo unico que
 * borra, y por eso pide confirmacion.
 */
export interface ClientSendNoteMessage {
  type: 'notes.send';
  noteId: string;
  /** La pestana a la que va. La abre el cliente antes de mandar esto. */
  terminalId: TerminalId;
}

/**
 * Selector de carpetas, para abrir un proyecto en una que la app no conoce.
 *
 * **El cliente nunca compone una ruta.** El servidor guarda donde esta parado
 * el selector; el cliente solo puede nombrar *un segmento de lo que el servidor
 * le acaba de listar* (`picker.enter`), subir con `..`, o saltar a una raiz por
 * su posicion. Es el criterio de la seccion 2.4 aplicado a un caso nuevo, y es
 * lo que permite que este sea el unico sitio de la app que lista fuera del
 * `cwd` de una pestana sin abrir la puerta a leer cualquier ruta.
 */
export interface ClientPickerOpenMessage {
  type: 'picker.open';
}

export interface ClientPickerEnterMessage {
  type: 'picker.enter';
  pickerId: string;
  /** Un nombre del listado actual, o `..` para subir. Nunca una ruta. */
  name: string;
}

export interface ClientPickerRootMessage {
  type: 'picker.root';
  pickerId: string;
  /** Posicion en la lista de raices que mando el servidor. */
  rootIndex: number;
}

export interface ClientPickerCreateMessage {
  type: 'picker.create';
  pickerId: string;
  /** Nombre de la carpeta nueva. Un segmento; el servidor lo valida. */
  name: string;
}

export interface ClientPickerCloseMessage {
  type: 'picker.close';
  pickerId: string;
}

/**
 * Pide que el servidor vuelva a leer lo que cada CLI anuncia de su
 * configuracion (la status line) y conteste con `agents`. Es el boton
 * "Comprobar" del dialogo: el servidor tambien avisa solo cuando cambia.
 */
export interface ClientAgentsRefreshMessage {
  type: 'agents.refresh';
}

/**
 * Memoria compartida del proyecto de una pestana (`memory.*`).
 *
 * Igual que `git.*` y `files.*`: todo se dirige por `terminalId` y el servidor
 * resuelve dentro del `cwd` de esa pestana. El cliente no nombra ninguna ruta;
 * lo mas parecido es el nombre de una nota, que el servidor valida como un
 * archivo suelto de `.agents/memory/` (CLAUDE.md 2.4).
 *
 * Es la unica familia que **escribe** dentro de un proyecto, y por eso tiene
 * dos pasos: `memory.plan` devuelve lo que cambiaria sin tocar nada, y
 * `memory.install` lo aplica. El servidor rehace el plan al instalar; lo que
 * mando el cliente son las opciones, nunca los cambios.
 *
 * `requestId` es opcional y el servidor lo devuelve en la respuesta y en el
 * `error`. Sin el, un fallo no dice a que pedido responde: el de la pestana que
 * se dejo atras apareceria en el panel de la que se esta mirando, y el de otro
 * panel apagaria el "Escribiendo…" de una instalacion en curso.
 */
export interface ClientMemorySubscribeMessage {
  type: 'memory.subscribe';
  terminalId: TerminalId;
  requestId?: string;
}

export interface ClientMemoryUnsubscribeMessage {
  type: 'memory.unsubscribe';
  terminalId: TerminalId;
}

export interface ClientMemoryPlanMessage {
  type: 'memory.plan';
  terminalId: TerminalId;
  options: MemoryInstallOptions;
  requestId?: string;
}

export interface ClientMemoryInstallMessage {
  type: 'memory.install';
  terminalId: TerminalId;
  options: MemoryInstallOptions;
  requestId?: string;
}

/** Copia la memoria nativa de la CLI a la carpeta compartida. */
export interface ClientMemoryImportMessage {
  type: 'memory.import';
  terminalId: TerminalId;
  requestId?: string;
}

export interface ClientMemoryReadMessage {
  type: 'memory.read';
  terminalId: TerminalId;
  /** Un archivo de `.agents/memory/`, incluido `MEMORY.md`. Nunca una ruta. */
  name: string;
  requestId?: string;
}

/**
 * La copia propia (`vault.*`, hito 28).
 *
 * El servidor contesta con `vault.status` a todos los sockets en cada cambio;
 * los pedidos no llevan `requestId` porque el estado es uno solo y el dialogo
 * dibuja el ultimo que llego. Un fallo es un `error` con `vault-failed`.
 */

/** Pasada en seco: cuanto ocuparia, sin escribir nada. */
export interface ClientVaultMeasureMessage {
  type: 'vault.measure';
}

/** Enciende o apaga la copia. Apagarla no borra nada. */
export interface ClientVaultEnableMessage {
  type: 'vault.enable';
  enabled: boolean;
}

/**
 * Mueve la copia a otra carpeta.
 *
 * **No lleva la carpeta**: la carpeta es donde esta parado ese selector del
 * servidor (`picker.*`). Es el mismo criterio que abrir un proyecto nuevo.
 */
export interface ClientVaultSetDirMessage {
  type: 'vault.setDir';
  pickerId: string;
}

/** Exporta a Markdown las sesiones de un proyecto de la barra, por su `key`. */
export interface ClientVaultExportProjectMessage {
  type: 'vault.exportProject';
  projectKey: string;
}

/** Abre una fila "copia" en Markdown. Por id, nunca por ruta. */
export interface ClientVaultOpenSessionMessage {
  type: 'vault.openSession';
  agent: SessionAgentId;
  /** Con la forma de `VAULT_SESSION_ID_PATTERN`: el parser rechaza otra. */
  sessionId: SessionId;
}

/** Abre la carpeta de la copia con el explorador del sistema. */
export interface ClientVaultRevealMessage {
  type: 'vault.reveal';
}

/** Hito 59: la casilla "Incluir las notas". Desmarcarla no borra lo copiado. */
export interface ClientVaultSetNotesMessage {
  type: 'vault.setNotes';
  enabled: boolean;
}

/**
 * Hito 59: importa las notas de otra PC que esta no conoce. Nombra la fuente
 * por la carpeta que listo el servidor (`VaultNotesSource.sourceId`), nunca
 * por una ruta: el servidor exige que sea una de las suyas.
 */
export interface ClientNotesImportMessage {
  type: 'notes.import';
  sourceId: string;
}

/**
 * Ubicar un proyecto que se movio de carpeta (`location.*`, hito 56, §13.14).
 *
 * **Ningun pedido nombra una ruta** (CLAUDE.md 2.4). El proyecto va por su
 * `key`, y la carpeta nueva es donde esta parado un selector del servidor
 * (`picker.*`): la vista previa la guarda en el servidor bajo un `previewId`, y
 * confirmar manda ese id. Cada pedido lleva `requestId` y su respuesta o su
 * `error` (`location-failed`) lo devuelve. Solo los atiende el anfitrion: un
 * equipo remoto no cambia la configuracion del servidor.
 */
export interface ClientLocationPreviewMessage {
  type: 'location.preview';
  requestId: string;
  projectKey: string;
  /** El selector de este socket que esta parado en la carpeta nueva. */
  pickerId: string;
}

/** Confirma una vista previa: el servidor rehace todo antes de guardar. */
export interface ClientLocationApplyMessage {
  type: 'location.apply';
  requestId: string;
  previewId: string;
}

/** Quita las ubicaciones de un proyecto. El historial queda como estaba. */
export interface ClientLocationRemoveMessage {
  type: 'location.remove';
  requestId: string;
  projectKey: string;
}

/**
 * Enciende o apaga el acceso remoto, o cambia su puerto (hito 37). Lleva al
 * menos uno de los dos. Solo lo atiende el servidor si quien lo pide entro con el
 * token del arranque: un equipo remoto no administra el acceso remoto.
 */
export interface ClientRemoteConfigureMessage {
  type: 'remote.configure';
  enabled?: boolean;
  port?: number;
}

/** Pide un codigo de un solo uso para emparejar un equipo. Llega en `remote.pairing.code`. */
export interface ClientRemotePairingStartMessage {
  type: 'remote.pairing.start';
}

/** Da de baja el codigo vigente: se cerro el dialogo sin usarlo. */
export interface ClientRemotePairingCancelMessage {
  type: 'remote.pairing.cancel';
}

export interface ClientRemoteDeviceRenameMessage {
  type: 'remote.device.rename';
  deviceId: string;
  label: string;
}

/** Revoca un equipo: sus ventanas se cierran y su credencial deja de entrar. */
export interface ClientRemoteDeviceRevokeMessage {
  type: 'remote.device.revoke';
  deviceId: string;
}

/**
 * Empareja un teléfono (hito 38): un código de un solo uso y, la primera vez,
 * una llave SSH nueva, armada en memoria. Mientras la ventana no lo cancele, la
 * llave se conserva: pedir otro código no obliga a autorizar otra. Llega en
 * `remote.phone.pairing`, sólo a quien lo pidió.
 */
export interface ClientRemotePhoneStartMessage {
  type: 'remote.phone.start';
}

/** Olvida la llave y el código: se cerró el diálogo. */
export interface ClientRemotePhoneCancelMessage {
  type: 'remote.phone.cancel';
}

/**
 * Un equipo emparejado se da de baja a sí mismo: "Olvidar este equipo" del
 * teléfono (24-09-2026). No nombra ningún equipo: el servidor revoca el de la
 * credencial con la que entró esta ventana, y a una ventana del anfitrión se lo
 * rechaza. Sólo quita acceso, así que una credencial robada no gana nada.
 */
export interface ClientRemoteDeviceForgetSelfMessage {
  type: 'remote.device.forgetSelf';
}

/**
 * Continuar una sesion con otra CLI, en la carpeta de esa sesion (hito 29).
 *
 * El servidor arma un transcript de los ultimos turnos, abre una pestana de
 * `target` y le entrega el mensaje que lo nombra. **No viaja ninguna ruta ni
 * ningun texto**: la sesion se busca en el indice por `(agent, sessionId)`,
 * igual que `vault.openSession`.
 */
interface ClientContinueSessionBase {
  type: 'session.continue';
  /** Eco: la pestana nueva llega en un `terminal.opened` con este `requestId`. */
  requestId: string;
  /**
   * CLI y sesion de origen: las de la fila o de la pestana. Es `SessionAgentId`
   * y no `AgentId` porque una fila de la barra puede ser de la copia propia con
   * un id importado (hito 28); si se puede continuar lo decide el servidor.
   */
  agent: SessionAgentId;
  sessionId: SessionId;
  /**
   * La etiqueta de la pestana nueva, ya en el idioma de la ventana (hito 34,
   * D12): el servidor no sabe cual es. Es lo mismo que un `terminal.rename`: un
   * texto que solo se muestra. Sin ella, la del servidor.
   */
  label?: string;
}

/** Tope de la etiqueta de una continuacion: una linea, lo que entra en una pestana. */
export const CONTINUE_LABEL_MAX_CHARS = 120;

export type ClientContinueSessionMessage =
  | (ClientContinueSessionBase & {
      /** La CLI que continua. */
      target: AgentId;
      unsupportedAgent?: undefined;
    })
  | (ClientContinueSessionBase & {
      /**
       * Lo pone el **parser**, nunca un cliente: `target` pidio una CLI que este
       * lado no conoce, con el valor tal cual llego (como `terminal.open`). El
       * servidor responde `agent-unsupported` y no abre nada.
       */
      target: null;
      unsupportedAgent: string;
    });

/**
 * Buscar en las conversaciones de la copia propia (hito 29, D22).
 *
 * Solo el texto escrito: ninguna ruta ni carpeta, y el servidor decide en que
 * sesiones busca. Una busqueda nueva del mismo socket cancela la anterior, y
 * la cancelada no contesta.
 */
export interface ClientGlobalSearchMessage {
  type: 'search.global';
  /** Eco en `search.results`, y en el `error` si falla (`requestId`). */
  searchId: string;
  /** Recortada a `GLOBAL_SEARCH_MAX_QUERY_CHARS` por el parser. */
  query: string;
  /** true con "ver archivadas" encendido: la barra tampoco las muestra sin eso. */
  includeArchived: boolean;
}

/**
 * Cortar la busqueda en curso: se cerro el buscador, o se volvio a los titulos.
 * Solo si la que corre es esa: una nueva ya reemplazo a la vieja, y el pedido
 * tardio de cancelar la vieja no puede cortar la nueva. La cortada no contesta.
 */
export interface ClientCancelGlobalSearchMessage {
  type: 'search.cancel';
  searchId: string;
}

/**
 * Lo escrito en el cuadro de una pestana y todavia no mandado (§6.29), para
 * que sobreviva a cerrar la app. Llega despues de una pausa del teclado. El
 * servidor lo guarda por la conversacion de la pestana y no contesta; un
 * borrador vacio borra el guardado. Solo texto: ninguna ruta, y las imagenes
 * no viajan.
 */
/**
 * Cambia lo que Ajustes guarda del lado del servidor (Hito 41, §6.32): con que
 * consola abre una nueva, y que CLIs no se usan. Lleva al menos uno. La consola
 * se nombra por su id, nunca por su ruta. Solo lo atiende una ventana del
 * anfitrion.
 */
export type ClientSettingsUpdateMessage = { type: 'settings.update' } & AppSettingsChange;

/**
 * Hito 66 (§6.41): abrir una conversacion en el proyecto de ayuda. El servidor
 * deja lista la carpeta (la arma o la pone al dia) y abre ahi una pestana de
 * agente, en solo lectura; contesta con `terminal.opened` y este `requestId`.
 * El navegador no nombra ninguna ruta (§2.4): la carpeta la elige el servidor.
 * Lo atiende tambien un equipo remoto: es abrir una pestana, como el `+`.
 */
export interface ClientHelpOpenMessage {
  type: 'help.open';
  requestId: string;
  /**
   * La CLI que se prefiere. Ausente, o una que no arranca en solo lectura (o
   * que este lado no conoce), elige el servidor (`chooseHelpAgent`).
   */
  agent?: AgentId;
}

/**
 * Hito 66: no volver a ofrecer el proyecto de ayuda, en ninguna ventana (E10).
 * Va aparte de `settings.update` porque a un equipo remoto ese se le niega, y
 * la oferta tambien sale en el telefono.
 */
export interface ClientHelpDismissMessage {
  type: 'help.dismiss';
}

export interface ClientComposerDraftMessage {
  type: 'composer.draft';
  terminalId: TerminalId;
  draft: ComposerDraft;
}

/**
 * Programar lo escrito en el cuadro de una pestana (hito 51, §6.39). Solo
 * texto: ni imagenes ni archivos. La pestana dice de que conversacion es; lo
 * guarda el servidor, que contesta `schedule.created` o un `error`
 * `schedule-failed`, los dos con `requestId`. Vacia el borrador, como Enviar.
 */
export interface ClientScheduleCreateMessage {
  type: 'schedule.create';
  requestId: string;
  terminalId: TerminalId;
  text: string;
  /** Cuando se manda, en milisegundos desde 1970. */
  sendAt: number;
}

/** Saca un mensaje programado, y su texto vuelve al cuadro de su pestana (`composer.prefill`, `unscheduled`). */
export interface ClientScheduleCancelMessage {
  type: 'schedule.cancel';
  id: string;
}

/** Lo manda ya, con las mismas reglas que a su hora: espera si el agente trabaja. */
export interface ClientScheduleSendNowMessage {
  type: 'schedule.sendNow';
  id: string;
}

/**
 * Las ramas aparte (`worktree.*`, hito 48, §6.38).
 *
 * **Ningun pedido lleva una ruta** (§2.4): una rama nueva sale de un proyecto
 * de la barra (su `key`) o de una pestana, y una que ya existe se nombra por el
 * id del registro de la app. El servidor arma las carpetas y rehace cada plan
 * antes de escribir. `requestId` vuelve en la respuesta y en el `error`
 * (`worktree-failed`).
 */
export interface ClientWorktreeInspectMessage {
  type: 'worktree.inspect';
  requestId: string;
  source: WorktreeSource;
}

/**
 * Crea la rama aparte y abre ahi una pestana, que llega en un `terminal.opened`
 * con este `requestId`.
 */
export interface ClientWorktreeCreateMessage {
  type: 'worktree.create';
  requestId: string;
  source: WorktreeSource;
  branch: string;
  /** De que rama sale una nueva; con `existing`, contra cual se mira si ya esta integrada. */
  base: string;
  mode: WorktreeCreateMode;
  /** Que CLI se abre. Ausente: la que decide el servidor, como `terminal.open`. */
  agent?: AgentId;
  /** Copiar las instrucciones y la memoria que el repo ignora. */
  copyNotes: boolean;
  /** Lo pone el parser: se pidio una CLI que este lado no conoce. */
  unsupportedAgent?: string;
}

/**
 * Hito 54. "Pasar a una rama aparte": crea la rama como `worktree.create` y la
 * misma pestana pasa a su carpeta con la misma conversacion. Contesta
 * `worktree.moved`, y antes, con `askChanges` y cambios sin commit en la
 * carpeta de donde sale, un `composer.prefill` con el pedido para el agente.
 */
export interface ClientWorktreeMoveMessage {
  type: 'worktree.move';
  requestId: string;
  terminalId: TerminalId;
  branch: string;
  /** De que rama sale una nueva; con `existing`, contra cual se mira si ya esta integrada. */
  base: string;
  mode: WorktreeCreateMode;
  copyNotes: boolean;
  /** Dejarle al agente, sin mandar, el pedido de llevarse a la rama sus cambios sin commit. */
  askChanges: boolean;
}

/** El estado de las ramas del repo de una pestana, para Cambios. Contesta `worktree.rows`. */
export interface ClientWorktreeStatusMessage {
  type: 'worktree.status';
  terminalId: TerminalId;
}

export interface ClientWorktreePlanRemoveMessage {
  type: 'worktree.planRemove';
  requestId: string;
  worktreeId: string;
}

export interface ClientWorktreeRemoveMessage {
  type: 'worktree.remove';
  requestId: string;
  worktreeId: string;
  /** "Quitar y perder esos cambios": se pierde lo que la rama cambio en las notas que no se pueden juntar. */
  discardConflicts: boolean;
  /**
   * "Quitar y perder estos archivos" (23-10-2026): la huella de los archivos
   * nuevos que mostro el plan (`WorktreeRemovePlan.untracked`). Si ya no es la
   * misma, el servidor no borra nada; una mal formada cuenta como ausente.
   */
  discardUntracked?: string;
  /**
   * Hito 62: las pestanas marcadas con "Seguir en la carpeta principal". Su
   * conversacion pasa a `WorktreeRemovePlan.returnTo` en vez de cerrarse. Un
   * cliente anterior no lo manda, y una lista mal formada cuenta como ausente:
   * todas se cierran, como siempre.
   */
  returnTabs?: TerminalId[];
}

/** Vuelve a abrir la rama quitada de una sesion de la barra, y la reanuda. */
export interface ClientWorktreeReopenMessage {
  type: 'worktree.reopen';
  requestId: string;
  agent: AgentId;
  sessionId: SessionId;
}

/**
 * Deja en el cuadro del agente de la rama, sin mandarlo, el pedido de pasar a la
 * carpeta principal las notas que chocaron. Si la rama no tiene pestana, abre
 * una (con este `requestId`).
 */
export interface ClientWorktreeAskNotesMessage {
  type: 'worktree.askNotes';
  requestId: string;
  worktreeId: string;
}

/**
 * Deja en el cuadro del agente de la rama, sin mandarlo, el pedido de
 * commitear lo que tiene sin commit, que no deja quitarla (21-10-2026). Como
 * `worktree.catchUp`: si la rama no tiene pestana, abre una.
 */
export interface ClientWorktreeAskCommitMessage {
  type: 'worktree.askCommit';
  requestId: string;
  worktreeId: string;
}

/**
 * Hito 49. "Ver cambios": lo que trae la rama contra su base (commits y
 * archivos). Contesta `worktree.branchChanges`.
 */
export interface ClientWorktreeChangesMessage {
  type: 'worktree.changes';
  requestId: string;
  worktreeId: string;
}

/**
 * El diff de un archivo de la rama contra su base (`git diff <base>...<rama>`).
 * `path` tiene que ser uno de los que listo `worktree.changes`: el servidor lo
 * comprueba. Contesta `worktree.branchDiff`.
 */
export interface ClientWorktreeChangesDiffMessage {
  type: 'worktree.changesDiff';
  requestId: string;
  worktreeId: string;
  path: string;
}

/** Lo que muestra el dialogo de "Pedir revision". Contesta `worktree.reviewPlan`. No abre nada. */
export interface ClientWorktreePlanReviewMessage {
  type: 'worktree.planReview';
  requestId: string;
  worktreeId: string;
}

/**
 * Abre una pestana de revision en la carpeta de la rama, con esa CLI y en su
 * modo de solo lectura si lo tiene, y le manda el pedido (que arma el servidor)
 * cuando esta lista; si la CLI no avisa cuando esta lista, queda en su cuadro.
 * La pestana llega en un `terminal.opened` con este `requestId`.
 */
export interface ClientWorktreeRequestReviewMessage {
  type: 'worktree.requestReview';
  requestId: string;
  worktreeId: string;
  agent: AgentId;
  /** Lo pone el parser: se pidio una CLI que este lado no conoce. */
  unsupportedAgent?: string;
}

/**
 * Deja en el cuadro de la pestana de la rama, sin mandarlo, la ultima respuesta
 * del revisor con el pedido de arreglar lo que comparta. Si la rama no tiene
 * pestana, abre su sesion mas reciente que no sea de revision.
 */
export interface ClientWorktreeSendReviewMessage {
  type: 'worktree.sendReview';
  requestId: string;
  worktreeId: string;
}

/** Deja en el cuadro de la pestana de la rama, sin mandarlo, el pedido de ponerse al dia con la base. */
export interface ClientWorktreeCatchUpMessage {
  type: 'worktree.catchUp';
  requestId: string;
  worktreeId: string;
}

/** El plan de integrar la rama en su base. Contesta `worktree.integratePlan`. No cambia nada. */
export interface ClientWorktreePlanIntegrateMessage {
  type: 'worktree.planIntegrate';
  requestId: string;
  worktreeId: string;
}

/** Integra: rehace el plan y corre `git merge --ff-only`, nada mas. Contesta `worktree.integrated`. */
export interface ClientWorktreeIntegrateMessage {
  type: 'worktree.integrate';
  requestId: string;
  worktreeId: string;
  /**
   * La punta de la rama que mostro el plan (`WorktreeIntegratePlan.branchCommit`).
   * Si la rama avanzo desde entonces, el servidor no integra nada.
   */
  branchCommit?: string;
}

/**
 * El plan de borrar una rama guardada: una que creo la app, cuya carpeta se
 * quito y que sigue en el repo (20-10-2026). Contesta `worktree.deleteBranchPlan`.
 * No cambia nada.
 */
export interface ClientWorktreePlanDeleteBranchMessage {
  type: 'worktree.planDeleteBranch';
  requestId: string;
  worktreeId: string;
}

/** Borra esa rama: rehace el plan y corre su comando, nada mas. Contesta `worktree.branchDeleted`. */
export interface ClientWorktreeDeleteBranchMessage {
  type: 'worktree.deleteBranch';
  requestId: string;
  worktreeId: string;
}

/**
 * Deja en un cuadro, sin mandarlo, el pedido de que el agente borre la copia de
 * una rama en el servidor (26-12-2026): la rama ya se borro en esta PC, y la app
 * no se conecta a nadie. Contesta como `worktree.askCommit`.
 */
export interface ClientWorktreeAskRemoteCopyMessage {
  type: 'worktree.askRemoteCopy';
  requestId: string;
  worktreeId: string;
  /** La pestana que mira el usuario: si es de un agente de ese repo, va ahi. Si no, a una de la carpeta principal. */
  terminalId?: TerminalId;
}

export type ClientMessage =
  | ClientInputMessage
  | ClientAgentVoiceMessage
  | ClientTerminalAttentionMessage
  | ClientNarratorSetMessage
  | ClientSubmitMessage
  | ClientCodexQueueMessage
  | ClientAnswerMessage
  | ClientPermissionModeMessage
  | ClientCodexPermissionsMessage
  | ClientArchiveSessionsMessage
  | ClientInterruptMessage
  | ClientForceSendMessage
  | ClientEditQueueMessage
  | ClientRewindMessage
  | ClientEditSentMessage
  | ClientResizeMessage
  | ClientOpenTerminalMessage
  | ClientWakeTerminalMessage
  | ClientCloseTerminalMessage
  | ClientAttachTerminalMessage
  | ClientDetachTerminalMessage
  | ClientRenameTerminalMessage
  | ClientReorderTabsMessage
  | ClientRefreshIndexMessage
  | ClientSubscribeConversationMessage
  | ClientUnsubscribeConversationMessage
  | ClientLoadMoreConversationMessage
  | ClientPriorConversationMessage
  | ClientOpenReadOnlySessionMessage
  | ClientConversationImageMessage
  | ClientSubscribeGitMessage
  | ClientUnsubscribeGitMessage
  | ClientRefreshGitMessage
  | ClientGitDiffMessage
  | ClientListFilesMessage
  | ClientSearchFilesMessage
  | ClientReadFileMessage
  | ClientCheckFilesMessage
  | ClientCheckDocsMessage
  | ClientFileMediaMessage
  | ClientWriteFileMessage
  | ClientRevealFileMessage
  | ClientNamedPathsMessage
  | ClientNamedMediaMessage
  | ClientNamedRevealMessage
  | ClientReadPlanMessage
  | ClientCreateNoteMessage
  | ClientUpdateNoteMessage
  | ClientDeleteNoteMessage
  | ClientAddNoteFileMessage
  | ClientRemoveNoteFileMessage
  | ClientNoteFileMessage
  | ClientAddNoteImageMessage
  | ClientRemoveNoteImageMessage
  | ClientNoteImageMessage
  | ClientSendNoteMessage
  | ClientPickerOpenMessage
  | ClientPickerEnterMessage
  | ClientPickerRootMessage
  | ClientPickerCreateMessage
  | ClientPickerCloseMessage
  | ClientAgentsRefreshMessage
  | ClientMemorySubscribeMessage
  | ClientMemoryUnsubscribeMessage
  | ClientMemoryPlanMessage
  | ClientMemoryInstallMessage
  | ClientMemoryImportMessage
  | ClientMemoryReadMessage
  | ClientVaultMeasureMessage
  | ClientVaultEnableMessage
  | ClientVaultSetDirMessage
  | ClientVaultExportProjectMessage
  | ClientVaultOpenSessionMessage
  | ClientVaultRevealMessage
  | ClientVaultSetNotesMessage
  | ClientNotesImportMessage
  | ClientUndoNoteMessage
  | ClientKeepNoteMessage
  | ClientLocationPreviewMessage
  | ClientLocationApplyMessage
  | ClientLocationRemoveMessage
  | ClientContinueSessionMessage
  | ClientGlobalSearchMessage
  | ClientCancelGlobalSearchMessage
  | ClientRemoteConfigureMessage
  | ClientRemotePairingStartMessage
  | ClientRemotePairingCancelMessage
  | ClientRemoteDeviceRenameMessage
  | ClientRemoteDeviceRevokeMessage
  | ClientRemotePhoneStartMessage
  | ClientRemotePhoneCancelMessage
  | ClientRemoteDeviceForgetSelfMessage
  | ClientComposerDraftMessage
  | ClientScheduleCreateMessage
  | ClientScheduleCancelMessage
  | ClientScheduleSendNowMessage
  | ClientSettingsUpdateMessage
  | ClientHelpOpenMessage
  | ClientHelpDismissMessage
  | ClientWorktreeInspectMessage
  | ClientWorktreeCreateMessage
  | ClientWorktreeMoveMessage
  | ClientWorktreeStatusMessage
  | ClientWorktreePlanRemoveMessage
  | ClientWorktreeRemoveMessage
  | ClientWorktreeReopenMessage
  | ClientWorktreeAskNotesMessage
  | ClientWorktreeAskCommitMessage
  | ClientWorktreeChangesMessage
  | ClientWorktreeChangesDiffMessage
  | ClientWorktreePlanReviewMessage
  | ClientWorktreeRequestReviewMessage
  | ClientWorktreeSendReviewMessage
  | ClientWorktreeCatchUpMessage
  | ClientWorktreePlanIntegrateMessage
  | ClientWorktreeIntegrateMessage
  | ClientWorktreePlanDeleteBranchMessage
  | ClientWorktreeDeleteBranchMessage
  | ClientWorktreeAskRemoteCopyMessage;

export type ClientMessageType = ClientMessage['type'];

// ---------------------------------------------------------------------------
// Servidor -> cliente
// ---------------------------------------------------------------------------

/** Primer mensaje tras conectar. Describe el entorno, no una terminal. */
export interface ServerHelloMessage {
  type: 'hello';
  protocolVersion: number;
  /**
   * Las CLIs que este servidor sabe lanzar, instaladas o no, en orden de
   * preferencia.
   *
   * Cada una trae si esta disponible, su version, el texto para cuando falta,
   * sus capacidades —lo que la interfaz dibuja o esconde para sus pestanas— y
   * el aviso de entorno que haya levantado. El caso que motivo ese aviso: si el
   * servidor arranco con `CLAUDE_CODE_CHILD_SESSION` heredado, el adaptador lo
   * quita del entorno de las pestanas —esa variable apaga el guardado del
   * JSONL— y lo anuncia con `child-session-marker`, para que la app no toque el
   * entorno de la CLI sin que se note.
   *
   * Una CLI que este cliente no conoce se descarta sola: no se lleva el resto
   * del mensaje.
   */
  agents: AgentInfo[];
  /** La primera disponible, o null si no hay ninguna: la UI no abre pestanas. */
  defaultAgent: AgentId | null;
  platform: string;
  /** Sugerencia de cwd para la primera pestana. */
  defaultCwd: string;
  /**
   * Nombre de la consola del sistema que se puede abrir en el panel derecho
   * ("PowerShell", "bash"), o null si no se encontro ninguna.
   *
   * Es el nombre y no un booleano porque la UI lo escribe en el boton: decir
   * "PowerShell" cuando eso es lo que se va a abrir vale mas que un rotulo
   * generico, y en macOS o Linux ese rotulo seria directamente falso.
   */
  shellName: string | null;
  /**
   * Esta ventana entro como **equipo remoto** (hito 37): con la credencial de
   * un equipo emparejado y no con el token del arranque. La interfaz esconde lo
   * que el servidor igual le negaria: administrar el acceso remoto y lo que abre
   * una ventana en el escritorio del anfitrion. Ausente —un servidor anterior—
   * es false.
   */
  remoteClient: boolean;
  /**
   * Este servidor contesta `files.check` (§6.33). Ausente —un servidor
   * anterior— es false, y la pagina no lo pregunta: el hilo queda sin enlaces a
   * archivos, como antes.
   */
  fileCheck: boolean;
  /**
   * Este servidor contesta `files.named`, `files.namedMedia` y
   * `files.namedReveal` (§6.33.1): el hilo muestra las imagenes y los videos que
   * nombra el agente y abre lo que nombra fuera del proyecto. Ausente, un
   * servidor anterior, es false: el hilo queda como antes.
   */
  namedPaths: boolean;
  /**
   * Este servidor guarda un archivo editado en el visor (`files.write`, Hito
   * 46, §6.36). Ausente, un servidor anterior, es false: el visor no ofrece
   * Editar.
   */
  fileWrite: boolean;
  /**
   * Hito 66 (§6.41): la carpeta del proyecto de ayuda, que la ventana nombra en
   * su idioma y pide por `help.open`. Esta aunque todavia no exista en el disco:
   * es donde va a estar. null en un servidor anterior: no se ofrece la ayuda.
   */
  helpProject: HelpProjectInfo | null;
}

/**
 * La lista de CLIs otra vez, fuera del `hello`.
 *
 * Existe porque lo que anuncia una CLI puede cambiar con el servidor andando:
 * si el usuario configura su status line, sus capacidades cambian. Misma forma
 * y mismo parser que en `hello`: una CLI que este cliente no conoce se descarta
 * sola. No sube `PROTOCOL_VERSION`: un cliente anterior ignora el mensaje.
 */
export interface ServerAgentsMessage {
  type: 'agents';
  agents: AgentInfo[];
  defaultAgent: AgentId | null;
}

/** Estado completo de las pestanas. Se manda al conectar y tras cada cambio. */
export interface ServerTerminalListMessage {
  type: 'terminal.list';
  terminals: TerminalDescriptor[];
  /** Orden de las pestanas, por id. */
  order: TerminalId[];
}

export interface ServerTerminalOpenedMessage {
  type: 'terminal.opened';
  /** Eco del requestId de `terminal.open`. */
  requestId: string;
  terminal: TerminalDescriptor;
}

/** Salida en vivo del pty. */
export interface ServerTerminalOutputMessage {
  type: 'terminal.output';
  terminalId: TerminalId;
  data: string;
}

/**
 * Contenido del buffer circular, en respuesta a `terminal.attach`.
 *
 * El cliente tiene que limpiar la pantalla antes de escribirlo: es el estado
 * completo que conocemos, no un incremento.
 */
export interface ServerTerminalReplayMessage {
  type: 'terminal.replay';
  terminalId: TerminalId;
  data: string;
  /** true si el buffer se lleno y se perdio salida anterior. */
  truncated: boolean;
}

/** El proceso termino. La pestana sigue abierta hasta que el usuario la cierre. */
export interface ServerTerminalExitMessage {
  type: 'terminal.exit';
  terminalId: TerminalId;
  exitCode: number;
  signal: number | null;
}

/** La pestana se cerro y ya no existe. */
export interface ServerTerminalClosedMessage {
  type: 'terminal.closed';
  terminalId: TerminalId;
}

/** Avance del indexado. La UI muestra progreso en vez de congelarse. */
/**
 * Que esta haciendo la CLI de una pestana.
 *
 * Va aparte de `terminal.list` a proposito: esto cambia cada 700 ms —es un
 * sondeo del estado que la CLI publica por proceso— y la lista de pestanas no.
 * Mandar la lista entera en cada latido seria repetir todo para cambiar una
 * palabra.
 */
export interface ServerTerminalActivityMessage {
  type: 'terminal.activity';
  terminalId: TerminalId;
  activity: TerminalActivity;
  /**
   * Hito 29 (M2), opcional y solo con `offline`: por que una pestana con
   * proceso quedo sin estado. Ausente es el `offline` de siempre.
   */
  offlineReason?: TerminalOfflineReason;
}

export interface ServerIndexStatusMessage {
  type: 'index.status';
  status: IndexStatus;
}

/**
 * Proyectos indexados. Puede llegar varias veces: el indexador va emitiendo a
 * medida que termina cada proyecto, y `replace` distingue un lote parcial de un
 * reemplazo completo del arbol.
 */
export interface ServerIndexProjectsMessage {
  type: 'index.projects';
  projects: ProjectSummary[];
  replace: boolean;
}

/**
 * Estado completo conocido de una conversacion, en respuesta a
 * `conversation.subscribe`.
 *
 * Reemplaza lo que el cliente tuviera: no es un incremento. Trae el tramo
 * final, que es lo que se quiere ver al abrir el panel; `hasMore` dice si hay
 * mas atras y se pide con `conversation.loadMore`.
 */
export interface ServerConversationResetMessage {
  type: 'conversation.reset';
  terminalId: TerminalId;
  /**
   * Vacio mientras la CLI no dijo que sesion es: una CLI que pone el id ella
   * misma lo escribe recien con el primer mensaje, y hasta entonces la pestana
   * existe y se sigue sin tener sesion.
   */
  sessionId: SessionId;
  state: ConversationState;
  events: ConversationEvent[];
  hasMore: boolean;
  usage: ContextUsage;
  /** Modo de permiso observado en el archivo, o null si todavia no lo dijo. */
  permissionMode: PermissionMode | null;
  /** Effective Codex permission state observed in the rollout; absent in older servers. */
  codexPermissions: CodexPermissionState | null;
  /**
   * Modelo y esfuerzo que dice la configuracion, para el rato en que el archivo
   * todavia no tiene ninguna respuesta. Provisional: lo pisa lo observado.
   */
  defaults: AgentDefaults;
  /** Que esta esperando la CLI, o null si no espera nada. Ver `waitingFor`. */
  waitingFor: string | null;
  /**
   * true si la CLI no publica su estado y tiene una llamada a herramienta de
   * este proceso sin resultado. Ver `conversation.toolCall`. Un servidor que no
   * lo manda equivale a false.
   */
  openToolCall: boolean;
  /**
   * Los subagentes de este proceso que siguen trabajando. Ver
   * `conversation.subagents`. Un servidor que no lo manda equivale a ninguno.
   */
  subagents: ConversationSubagent[];
  /**
   * Los mensajes que esperan en la cola de la CLI (hito 45). Ver
   * `conversation.queue`. Un servidor que no lo manda equivale a ninguno.
   */
  queue: QueuedPrompt[];
  /**
   * La pregunta abierta leida de la pantalla de la CLI, o null. Ver
   * `conversation.liveQuestion`. Un servidor que no la manda equivale a null.
   */
  liveQuestion: ConversationQuestionPart | null;
}

/**
 * La pregunta que la CLI tiene abierta, leida de su pantalla (23-10-2026,
 * §5.5.4), o null cuando ya no hay ninguna que se pueda contestar desde el
 * hilo.
 *
 * Existe porque Claude Code no escribe en el historial la linea de la pregunta
 * hasta que se contesta (medido con la 2.1.309: tres de tres), y la tarjeta del
 * hilo sale de esa linea. Mientras tanto la app lee el menu de la pantalla y
 * manda esto. `toolUseId` no es el de la CLI, que no se ve: es un id de la app
 * para esta pregunta, y es el que lleva el `agent.answer` que la contesta. Al
 * contestarla, la CLI escribe la linea de verdad y el hilo la muestra como
 * siempre.
 */
export interface ServerConversationLiveQuestionMessage {
  type: 'conversation.liveQuestion';
  terminalId: TerminalId;
  question: ConversationQuestionPart | null;
}

/**
 * La cola de mensajes que esperan en la CLI cambio, sin mensajes nuevos en el
 * hilo (hito 45, §6.35): se mando uno con el agente trabajando, se forzo el
 * envio, o la CLI quedo libre o sin proceso. Va la cola entera. Cuando cambia
 * junto con mensajes nuevos —la CLI entrego uno— va dentro de ese
 * `conversation.append`, para que la burbuja no se vaya antes de que aparezca
 * el mensaje.
 */
export interface ServerConversationQueueMessage {
  type: 'conversation.queue';
  terminalId: TerminalId;
  queue: QueuedPrompt[];
}

/**
 * Como termino un `agent.forceSend` (hito 45). Solo al socket que lo pidio, y
 * una sola vez. `sent`: se escribio lo que fuerza el envio; false, el motivo
 * ya llego en su `error`.
 */
export interface ServerAgentForceSentMessage {
  type: 'agent.forceSent';
  terminalId: TerminalId;
  requestId: string;
  sent: boolean;
}

/**
 * Como termino un `agent.editQueue` (§6.35.1). Solo al socket que lo pidio, y
 * una sola vez. `edited`: la cola salio de la CLI y su texto ya llego en un
 * `composer.prefill`; false, el motivo ya llego en su `error`.
 */
export interface ServerAgentQueueEditedMessage {
  type: 'agent.queueEdited';
  terminalId: TerminalId;
  requestId: string;
  edited: boolean;
}

/**
 * Los subagentes que siguen trabajando cambiaron (§4.15, §6.30).
 *
 * Va la lista entera: son pocos y de cuatro campos, y asi el cliente no tiene
 * nada que fusionar. La calcula el servidor porque depende de lineas que no son
 * eventos —el aviso de que uno termino— y de cuando se lanzo el proceso de
 * ahora: uno de un proceso anterior murio con el y no avisa nunca.
 */
export interface ServerConversationSubagentsMessage {
  type: 'conversation.subagents';
  terminalId: TerminalId;
  subagents: ConversationSubagent[];
}

/**
 * Como termino un `agent.submit` que traia `requestId` (§6.30). Solo al socket
 * que lo mando, y una sola vez.
 *
 * `delivered` es que se escribio en la CLI hasta el Enter. false es que no se
 * escribio entero: el motivo ya llego en su `error`, si lo hubo.
 */
export interface ServerAgentSubmittedMessage {
  type: 'agent.submitted';
  terminalId: TerminalId;
  requestId: string;
  delivered: boolean;
}

/** Acuse de cada acción de voz, para que el Composer refleje el estado real de la CLI. */
export interface ServerAgentVoiceStatusMessage {
  type: 'agent.voice.status';
  terminalId: TerminalId;
  mode: NativeVoiceMode;
  active: boolean;
  /**
   * Con un dictado ya detenido (`active: false`): la CLI esta transcribiendo y
   * el texto llega en un `agent.voice.text` (§5.3.3). Ausente: no.
   */
  transcribing?: boolean;
  /**
   * Con una charla que se pidio colgar y **sigue abierta** (`active: true`,
   * 23-12-2026): por que. Va a todas las ventanas. Ausente: no se esta colgando.
   */
  hangingUp?: VoiceHangUpWait;
}

/**
 * Por que una charla en vivo sigue abierta despues de pedir colgarla (§5.3.3).
 *
 *  - `prompt`: la CLI tiene un permiso o un menu abierto y no cuelga hasta que se
 *    conteste. Cuelga sola apenas se cierra.
 *  - `stuck`: se le apreto la tecla y no cuelga: hay que colgarla en la CLI.
 */
export type VoiceHangUpWait = 'prompt' | 'stuck';

const VOICE_HANG_UP_WAITS: readonly VoiceHangUpWait[] = ['prompt', 'stuck'];

/**
 * Como termino un dictado (§5.3.3).
 *
 *  - `text`: lo dictado, ya sacado de la caja de la CLI.
 *  - `empty`: la CLI no oyo nada.
 *  - `kept`: habia texto y no se pudo sacar de la caja de la CLI: queda ahi.
 *  - `off`: la CLI no empezo a grabar: su dictado esta apagado, o en un modo que
 *    no es el de mantener una tecla (01-12-2026).
 *  - `short`: se solto antes de que la CLI llegara a grabar.
 */
export type VoiceDictationOutcome = 'text' | 'empty' | 'kept' | 'off' | 'short';

const VOICE_DICTATION_OUTCOMES: readonly VoiceDictationOutcome[] = ['text', 'empty', 'kept', 'off', 'short'];

/** El dictado terminado, para el cuadro de la ventana que lo pidio. Nunca se manda solo. */
export interface ServerAgentVoiceTextMessage {
  type: 'agent.voice.text';
  terminalId: TerminalId;
  mode: NativeVoiceMode;
  outcome: VoiceDictationOutcome;
  /** Con `text`, lo dictado; con las demas, vacio. */
  text: string;
}

/**
 * Lo que la CLI lleva escrito de un dictado que sigue grabando (03-12-2026,
 * §5.3.3), para mostrarlo en el cuadro de la ventana que dicta. Es una vista
 * previa: cada uno reemplaza al anterior, y el dictado de verdad llega despues,
 * en un `agent.voice.text`.
 */
export interface ServerAgentVoicePartialMessage {
  type: 'agent.voice.partial';
  terminalId: TerminalId;
  mode: NativeVoiceMode;
  text: string;
}

/** Resultado de `codex queue`; no implica que el mensaje ya aparezca en el hilo. */
export interface ServerCodexQueueResultMessage {
  type: 'agent.codexQueueResult';
  terminalId: TerminalId;
  sessionId: SessionId;
  requestId: string;
  result: 'queued' | 'failed' | 'unavailable' | 'not-busy';
}

/**
 * Un `agent.rewind` que salio bien (hito 44). Solo al socket que lo pidio. El
 * mensaje ya va en un `composer.prefill` y el hilo, en un `conversation.reset`.
 * `codeRestored`: false si se pidio deshacer el codigo y la CLI no tenia
 * cambios que deshacer.
 */
export interface ServerAgentRewoundMessage {
  type: 'agent.rewound';
  terminalId: TerminalId;
  requestId: string;
  codeRestored: boolean;
}

/**
 * Cambio si hay una llamada a herramienta abierta, sin mensajes nuevos.
 *
 * Solo para una CLI que no publica su estado. Con una llamada sin resultado
 * puede estar mostrando un menu de aprobacion que la app no ve, y un mensaje
 * del cuadro de escritura llegaria como teclas a ese menu: el Enter final
 * aprueba. El servidor ya rechaza ese envio; esto es para que el cuadro lo
 * diga antes y no deje apretar Enviar.
 *
 * Lo calcula el servidor y no el cliente porque depende de dos cosas que los
 * eventos no traen: si el turno se cerro (la CLI lo escribe en lineas que no
 * son mensajes) y cuando se lanzo el proceso de ahora (una llamada de un
 * proceso anterior quedo huerfana y no bloquea).
 */
export interface ServerConversationToolCallMessage {
  type: 'conversation.toolCall';
  terminalId: TerminalId;
  open: boolean;
}

/**
 * Cuanto duro un turno cuyo mensaje ya se entrego.
 *
 * La CLI escribe la duracion en la linea siguiente al ultimo mensaje del turno,
 * asi que casi siempre viaja dentro del propio evento. Cuando cae del otro lado
 * del corte de una lectura, llega por aca: el cliente le pone la duracion al
 * evento que ya tiene, en vez de recibirlo dos veces.
 */
export interface ServerConversationTurnsMessage {
  type: 'conversation.turns';
  terminalId: TerminalId;
  turns: { eventId: string; durationMs: number }[];
}

/**
 * Las partes de un mensaje que ya se entrego, rehechas.
 *
 * Mismo caso que `conversation.turns`: la imagen que el cuadro de escritura
 * manda por ruta no viaja en la linea del mensaje sino en una `attachment`
 * aparte, que llega despues. Casi siempre en la misma lectura —y entonces el
 * evento ya sale corregido—, pero un poll puede caer entre las dos lineas.
 *
 * El cliente le reemplaza las partes al evento que ya tiene, en vez de
 * recibirlo dos veces y tener que deduplicar.
 */
export interface ServerConversationPartsMessage {
  type: 'conversation.parts';
  terminalId: TerminalId;
  updates: { eventId: string; parts: ConversationPart[] }[];
}

/** Contenido de una imagen del historial, pedido con `conversation.image`. */
export interface ServerConversationImageMessage {
  type: 'conversation.imageData';
  terminalId: TerminalId;
  eventId: string;
  index: number;
  /** La forma en la que se pidio. Es parte de la clave con la que se guarda. */
  source: ConversationImageRequestSource;
  mediaType: string;
  /** base64 sin prefijo, o null si no se pudo encontrar. */
  data: string | null;
}

/** Eventos nuevos del JSONL. Se agregan al final de lo que ya hay. */
export interface ServerConversationAppendMessage {
  type: 'conversation.append';
  terminalId: TerminalId;
  events: ConversationEvent[];
  usage: ContextUsage;
  /**
   * Modo de permiso segun la ultima linea `permission-mode` del archivo.
   *
   * Viaja aca y no en `defaults` porque no es configuracion sino observacion:
   * es el modo con el que la CLI acaba de trabajar, y cambia solo si alguien
   * lo cambia — desde el combo o con `shift+tab` en la solapa CLI.
   */
  permissionMode: PermissionMode | null;
  /**
   * La cola de la CLI, si cambio con estos mensajes (hito 45): la CLI entrego
   * uno que esperaba, y la burbuja se va en el mismo dibujo en que aparece el
   * mensaje. Ausente: la cola no cambio.
   */
  queue?: QueuedPrompt[];
}

/** Tramo anterior, en respuesta a `conversation.loadMore`. Va al principio. */
export interface ServerConversationPageMessage {
  type: 'conversation.page';
  terminalId: TerminalId;
  events: ConversationEvent[];
  hasMore: boolean;
}

/** Hito 69. Eventos de la conversacion anterior (`continuedFrom`), en respuesta a `conversation.prior`. */
export interface ServerConversationPriorMessage {
  type: 'conversation.prior';
  terminalId: TerminalId;
  events: ConversationEvent[];
  hasMore: boolean;
  /** true si es una pagina anterior pedida con `beforeEventId`; false si es la carga inicial. */
  prepend: boolean;
}

/**
 * El modo de permiso cambio, sin que haya llegado ningun mensaje nuevo.
 *
 * Hace falta como mensaje propio porque el modo viaja pegado a los eventos, y
 * el caso que importa no tiene ninguno: uno cambia el modo y quiere ver que
 * cambio, sin escribirle nada al agente. La CLI escribe su linea
 * `permission-mode` en ese momento; sin esto, el combo se quedaba mostrando el
 * modo viejo hasta el turno siguiente. Encontrado probando.
 */
export interface ServerConversationModeMessage {
  type: 'conversation.mode';
  terminalId: TerminalId;
  mode: PermissionMode;
}

/**
 * La CLI esta esperando una respuesta del usuario.
 *
 * Sale de `~/.claude/sessions/<pid>.json`, que la CLI reescribe cuando cambia
 * de estado (ver `cli-status.ts` en el servidor). Es el unico dato del sistema
 * de archivos que dice que hay algo esperando: **el JSONL no lo dice**, porque
 * mientras un permiso esta pendiente el archivo de sesion tiene el `tool_use` y
 * nada mas.
 *
 * Por lo mismo, esto **no** trae el contenido del pedido. Dice que espera y de
 * que clase, nunca que herramienta pidio permiso ni con que opciones: eso no
 * esta en ningun archivo, y por eso la conversacion avisa y lleva a la solapa
 * CLI en vez de dibujar botones que no puede llenar.
 */
export interface ServerConversationWaitingMessage {
  type: 'conversation.waiting';
  terminalId: TerminalId;
  /**
   * Etiqueta cruda de la CLI, o null si dejo de esperar.
   *
   * Valores vistos en el binario de la 2.1.261: `permission prompt`,
   * `input needed`, `worker request`, `sandbox request`, `dialog open`. Viaja
   * cruda a proposito: si una version futura agrega una etiqueta, el cliente
   * la trata como "algo espera" en vez de perderla.
   */
  waitingFor: string | null;
}

/** Un paso del selector de carpetas: donde estamos y que hay adentro. */
export interface ServerPickerListingMessage {
  type: 'picker.listing';
  listing: DirectoryPickerListing;
}

/** Cambio de estado sin eventos: por ejemplo, el archivo aparecio. */
export interface ServerConversationStateMessage {
  type: 'conversation.state';
  terminalId: TerminalId;
  state: ConversationState;
}

/** Estado de git de una pestana. Llega al suscribirse y en cada cambio. */
export interface ServerGitStatusMessage {
  type: 'git.status';
  terminalId: TerminalId;
  status: GitStatus;
}

export interface ServerGitDiffMessage {
  type: 'git.diff';
  terminalId: TerminalId;
  diff: GitDiff;
}

export interface ServerFilesListingMessage {
  type: 'files.listing';
  terminalId: TerminalId;
  listing: DirectoryListing;
}

export interface ServerFilePreviewMessage {
  type: 'files.preview';
  terminalId: TerminalId;
  preview: FilePreview;
}

/**
 * Respuesta a `files.check`: de las rutas pedidas, las que son un archivo del
 * proyecto y las que son una carpeta. Las demas no estan o caen fuera. Solo al
 * socket que pregunto.
 */
export interface ServerFilesCheckedMessage {
  type: 'files.checked';
  terminalId: TerminalId;
  requestId: string;
  existing: string[];
  /**
   * Las carpetas, que el hilo abre en el explorador del sistema (23-10-2026).
   * Aditivo: un servidor anterior no las manda, y se leen como ninguna.
   */
  directories: string[];
}

/** Respuesta a `docs.check`, solo al socket que pregunto: una por documento, en el mismo orden. */
export interface ServerDocsCheckedMessage {
  type: 'docs.checked';
  terminalId: TerminalId;
  requestId: string;
  results: DocCheckResult[];
}

/**
 * Respuesta a `files.media`, solo al socket que pregunto: la direccion con el
 * pase (`/api/files/media/<pase>`, o la de una pagina web, §6.4.2), o null si
 * ya no se puede mostrar (cambio, crecio de mas, ya no esta). Sin cartel de
 * error: el visor muestra lo de antes.
 */
export interface ServerFileMediaMessage {
  type: 'files.mediaReady';
  terminalId: TerminalId;
  requestId: string;
  path: string;
  url: string | null;
}

/** Lo que nombra un mensaje del agente que se puede mostrar o abrir. */
export interface NamedPathsOfEvent {
  eventId: string;
  paths: NamedPathInfo[];
}

/**
 * Respuesta a `files.named`, solo al socket que pregunto: un elemento por
 * mensaje pedido que el servidor tiene, con lo que existe y pasa las guardas.
 * Lo demas no esta, cae en la carpeta de una CLI o es de red, y no se dice cual.
 */
export interface ServerNamedPathsMessage {
  type: 'files.namedChecked';
  terminalId: TerminalId;
  requestId: string;
  events: NamedPathsOfEvent[];
}

/**
 * Respuesta a `files.namedMedia`, solo al socket que pregunto: la direccion con
 * el pase, o null si ya no se puede mostrar. Sin cartel de error: la ruta sigue
 * en el texto, como antes.
 */
export interface ServerNamedMediaMessage {
  type: 'files.namedMediaReady';
  terminalId: TerminalId;
  requestId: string;
  eventId: string;
  index: number;
  url: string | null;
}

/** Lo que paso con un `files.write`. */
export type FileSaveOutcome = 'saved' | 'changed';

export const FILE_SAVE_OUTCOMES: readonly FileSaveOutcome[] = ['saved', 'changed'];

/**
 * Respuesta a `files.write`, solo al socket que guardo. Un fallo llega como
 * `error`, con el mismo `requestId`.
 *
 *  - `saved`: se escribio, y `preview` es el archivo como quedo.
 *  - `changed`: el disco ya no tenia la huella de lo que se abrio y no se
 *    escribio nada. `preview` es lo que hay ahora, o null si el archivo ya no
 *    esta.
 */
export interface ServerFileSavedMessage {
  type: 'files.saved';
  terminalId: TerminalId;
  requestId: string;
  path: string;
  outcome: FileSaveOutcome;
  preview: FilePreview | null;
}

/**
 * Los planes que escribio esta conversacion.
 *
 * Se manda entera al suscribirse y cada vez que aparece uno nuevo. La lista es
 * de tres o cuatro entradas de un par de campos, asi que reenviarla completa
 * sale mas barato que ensenarle al cliente a fusionar.
 */
export interface ServerConversationPlansMessage {
  type: 'conversation.plans';
  terminalId: TerminalId;
  plans: SessionPlan[];
}

/** Default model and effort refreshed from a CLI's public model catalog. */
export interface ServerConversationDefaultsMessage {
  type: 'conversation.defaults';
  terminalId: TerminalId;
  defaults: AgentDefaults;
}

/** Effective Codex permission state changed in the rollout. */
export interface ServerConversationCodexPermissionsMessage {
  type: 'conversation.codexPermissions';
  terminalId: TerminalId;
  state: CodexPermissionState | null;
}

/** Result of writing a Codex permission command; written does not mean confirmed. */
export interface ServerAgentCodexPermissionsResultMessage {
  type: 'agent.codexPermissions.result';
  terminalId: TerminalId;
  requestId: string;
  preset: CodexPermissionPreset;
  status: CodexPermissionResultStatus;
  reason?: CodexPermissionBlockReason;
}

/** El contenido de un plan, recortado y listo para renderizar. */
export interface ServerPlanContentMessage {
  type: 'plans.content';
  terminalId: TerminalId;
  plan: PlanContent;
}

export interface ServerFileSearchMessage {
  type: 'files.results';
  terminalId: TerminalId;
  result: FileSearchResult;
}

/**
 * La lista completa de notas. Se manda al conectar y tras cada cambio.
 *
 * Con una excepcion: quien escribe el texto **no** la recibe de vuelta. Un eco
 * de cada tecla pisaria lo que el usuario tecleo entre el envio y la respuesta.
 */
export interface ServerNotesListMessage {
  type: 'notes.list';
  notes: Note[];
}

export interface ServerNoteFileMessage {
  type: 'notes.fileData';
  fileId: string;
  name: string;
  /** Base64 al leer; null como acuse de subida o si ya no existe. */
  data: string | null;
}

export interface ServerNoteImageMessage {
  type: 'notes.imageData';
  imageId: string;
  mediaType: string;
  /** base64 sin prefijo, o null si la imagen ya no existe. */
  data: string | null;
}

/** Estado de la memoria compartida. Llega al suscribirse y en cada cambio. */
export interface ServerMemoryStatusMessage {
  type: 'memory.status';
  terminalId: TerminalId;
  status: MemoryStatus;
}

/** Lo que cambiaria una instalacion, sin haber escrito nada. */
export interface ServerMemoryPlannedMessage {
  type: 'memory.planned';
  terminalId: TerminalId;
  changes: MemoryChange[];
  /** Eco del `requestId` del pedido, si lo trajo. */
  requestId?: string;
}

/** Lo que se escribio. Le sigue un `memory.status` con el estado nuevo. */
export interface ServerMemoryInstalledMessage {
  type: 'memory.installed';
  terminalId: TerminalId;
  applied: MemoryChange[];
  requestId?: string;
}

/**
 * Resultado de importar la memoria nativa. `skipped` son los nombres que ya
 * existian en la carpeta compartida con otro contenido: no se pisan.
 */
export interface ServerMemoryImportedMessage {
  type: 'memory.imported';
  terminalId: TerminalId;
  copied: string[];
  skipped: string[];
  requestId?: string;
}

export interface ServerMemoryContentMessage {
  type: 'memory.content';
  terminalId: TerminalId;
  note: MemoryNoteContent;
  requestId?: string;
}

/**
 * Estado de la copia propia. Al conectar, junto con `notes.list`, y a todos en
 * cada cambio (durante una pasada, no mas de uno cada 500 ms).
 */
export interface ServerVaultStatusMessage {
  type: 'vault.status';
  status: VaultStatus;
}

/** Un proyecto quedo exportado a Markdown. Acusa recibo del boton. */
export interface ServerVaultExportedMessage {
  type: 'vault.exported';
  projectKey: string;
  sessions: number;
}

/**
 * Hito 59: lo que paso al importar las notas de otra PC. Solo a quien lo pidio;
 * las notas nuevas llegan a todos por `notes.list`.
 */
export interface ServerNotesImportedMessage {
  type: 'notes.imported';
  sourceId: string;
  imported: number;
  /** Las que no cupieron: esta PC llego al maximo de notas. */
  overLimit: number;
  /** Las que todavia no terminan de llegar: falta alguna imagen o archivo en el respaldo. */
  incomplete: number;
}

/**
 * Hito 63 (§6.6.1). La nota que se iba a mandar a una conversacion nueva no se
 * escribio: la CLI no se vio lista a tiempo, o la pestana ya tenia conversacion
 * cuando le tocaba. La web la pone en el cuadro de esa pestana, como "Al
 * cuadro" (§6.6.2), para que la mande el usuario. Va solo a la ventana que la
 * mando. Aditivo: un cliente anterior no tiene el boton que lo pide.
 */
export interface ServerNotesNotSentMessage {
  type: 'notes.notSent';
  noteId: string;
  terminalId: TerminalId;
}

/**
 * Lo que Ajustes muestra del servidor (Hito 41, §6.32). Al conectar, y a todos
 * en cada cambio.
 */
export interface ServerSettingsStatusMessage {
  type: 'settings.status';
  settings: AppSettingsStatus;
}

/**
 * Los mensajes programados (hito 51, §6.39), todos y siempre la lista entera:
 * son pocos. Al conectar y a todas las ventanas en cada cambio, tambien cuando
 * cambia el estado de uno (empezo a esperar, se esta mandando, fallo).
 */
export interface ServerScheduleListMessage {
  type: 'schedule.list';
  messages: ScheduledMessage[];
}

/** Se guardo un `schedule.create`. Solo al socket que lo pidio. */
export interface ServerScheduleCreatedMessage {
  type: 'schedule.created';
  requestId: string;
  id: string;
}

/**
 * Los limites del plan de cada CLI que los publica (hito 47, §6.37). Al
 * conectar, si hay algo, y a todas las ventanas en cada cambio. Siempre la
 * lista entera: son unas pocas ventanas por CLI.
 */
export interface ServerPlanLimitsMessage {
  type: 'plan.limits';
  limits: PlanLimits[];
}

/**
 * Estado del acceso remoto (hito 37). Al conectar y a todos en cada cambio, pero
 * **solo a las ventanas del anfitrion**: a un equipo remoto no se le cuenta que
 * otros equipos hay ni con que usuario se entra.
 */
export interface ServerRemoteStatusMessage {
  type: 'remote.status';
  status: RemoteAccessStatus;
}

/** El codigo que pidio `remote.pairing.start`, solo al socket que lo pidio. */
export interface ServerRemotePairingCodeMessage {
  type: 'remote.pairing.code';
  pairing: RemotePairingCode;
}

/**
 * Lo que pidio `remote.phone.start` (hito 38), solo al socket que lo pidio:
 * lleva la llave privada del telefono dentro del texto del QR.
 */
export interface ServerRemotePhonePairingMessage {
  type: 'remote.phone.pairing';
  pairing: RemotePhonePairing;
}

/** Como llega el mensaje de continuacion. `sending` se admite de servidores anteriores. */
export type HandoffDelivery = 'sending' | 'prefilled';
export const HANDOFF_DELIVERIES: readonly HandoffDelivery[] = ['sending', 'prefilled'];

/**
 * Una continuacion quedo armada (hito 29). Llega **despues** del
 * `terminal.opened` con el mismo `requestId`, que es el que abre la pestana.
 */
export interface ServerSessionContinuedMessage {
  type: 'session.continued';
  requestId: string;
  /** La pestana nueva. */
  terminalId: TerminalId;
  /** De donde viene, para el aviso encima del cuadro. */
  source: { agent: SessionAgentId; sessionId: SessionId; title: string };
  /** Turnos que entraron en el transcript. */
  includedTurns: number;
  totalTurns: number;
  /**
   * true si la lectura de la sesion se corto antes del principio (tope de
   * eventos): `totalTurns` es un minimo y el aviso no puede decir "de M".
   */
  totalTurnsIsMinimum: boolean;
  /** La continuacion llega editable con `prefilled`; `sending` es de servidores anteriores. */
  delivery: HandoffDelivery;
}

/** Por que llega un texto al cuadro de escritura. */
export type ComposerPrefillReason =
  | 'no-delivery'
  | 'not-ready'
  | 'send-failed'
  | 'returned-by-cli'
  | 'stopped-early'
  | 'rewound'
  /** Hito 48: lo pidio el usuario en un dialogo de la app (las notas de una rama aparte). Sin aviso. */
  | 'requested'
  /** §6.35.1: lo que esperaba en la cola de la CLI, que el usuario saco para editarlo. */
  | 'queue-edit'
  /** Hito 51: un mensaje programado que se cancelo, o que el servidor no acepto. Sin aviso, con el foco. */
  | 'unscheduled';
export const COMPOSER_PREFILL_REASONS: readonly ComposerPrefillReason[] = [
  'no-delivery',
  'not-ready',
  'send-failed',
  'returned-by-cli',
  'stopped-early',
  'rewound',
  'requested',
  'queue-edit',
  'unscheduled',
];

/**
 * Texto para el cuadro de escritura de una pestana. **Nunca se manda solo**: lo
 * manda el usuario con Enter, despues de leerlo (hito 29, D19).
 *
 *  - `no-delivery`: continuacion editable, lista para que el usuario la envie.
 *  - `not-ready`: se iba a mandar y la CLI no llego a estar lista a tiempo.
 *  - `send-failed`: se intento mandar y fallo.
 *  - `returned-by-cli`: un mensaje que se mando con el agente trabajando y que
 *    la CLI no llego a entregar: al interrumpir lo devolvio a su editor, la app
 *    lo saco de ahi y lo trae de vuelta (hito 43, §16.5). Un cliente anterior
 *    no conoce el motivo y descarta el mensaje.
 *  - `stopped-early`: un mensaje que se detuvo antes de que el agente hiciera
 *    nada; la CLI lo deshizo y lo devolvio a su caja, y la app lo trae al
 *    cuadro para corregirlo (hito 44, §4.16).
 *  - `rewound`: el mensaje antes del que se volvio con `agent.rewind`.
 *  - `requested`: lo pidio el usuario en un dialogo de la app (hito 48), sin
 *    aviso.
 */
export interface ServerComposerPrefillMessage {
  type: 'composer.prefill';
  terminalId: TerminalId;
  text: string;
  reason: ComposerPrefillReason;
  /**
   * Hito 49. Textos que van como fichas de texto pegado, cada uno con su marca
   * al final de `text`: la respuesta del revisor que se le pasa a la rama. Un
   * cliente anterior no lo conoce, pero tampoco tiene el boton que lo pide.
   */
  pasted?: string[];
  /**
   * Hito 49. El pedido al que contesta un prellenado `requested`: el cliente
   * pasa a la vista la pestana del pedido que hizo, y no la de otro que llego
   * al mismo tiempo. Un servidor anterior no lo manda.
   */
  requestId?: string;
}

/** El borrador guardado de una pestana. */
export interface ComposerDraftEntry {
  terminalId: TerminalId;
  draft: ComposerDraft;
}

/**
 * Los borradores guardados de las pestanas (§6.29). Al conectar, los de todas,
 * con uno vacio para la que no tiene —la lista puede venir vacia: tambien dice
 * que este servidor los guarda—; cuando aparecen pestanas, los de esas: la
 * restauracion del arranque llega despues de que la pagina se conecto. Y desde
 * el 09-10-2026, cada cambio a todas las ventanas, tambien a la que lo
 * escribio, y uno vacio cuando se manda el cuadro. La web los pone en el cuadro
 * de una pestana donde no hay nada sin guardar; lo que se esta escribiendo no
 * se pisa.
 */
export interface ServerComposerDraftsMessage {
  type: 'composer.drafts';
  drafts: ComposerDraftEntry[];
}

/**
 * La sugerencia que la CLI de una pestana muestra en gris en su caja, como
 * mensaje siguiente (hito 53, §5.3.2); `null` cuando deja de valer: la pestana
 * trabaja, se le mando algo, se cerro. A todas las ventanas, y al conectar, una
 * por pestana que tenga. La web la pinta en el cuadro vacio sin que cuente como
 * texto, y Tab (o la flechita, en el telefono) la escribe en el cuadro. Un
 * cliente anterior la ignora.
 */
export interface ServerComposerSuggestionMessage {
  type: 'composer.suggestion';
  terminalId: TerminalId;
  text: string | null;
}

/**
 * Que pestana narra, y que ventana (hito 57, §6.40), o null si ninguna. Al
 * conectar, y a todas las ventanas cada vez que cambia: alguien lo encendio,
 * lo apago, se lo llevo a otra ventana, o se cerro la pestana narrada. Que
 * llegue al conectar es tambien lo que le dice a la web que este servidor
 * tiene narrador.
 */
export interface ServerNarratorStateMessage {
  type: 'narrator.state';
  narrator: NarratorHolder | null;
}

/**
 * Lo que va encontrando un `search.global` mientras recorre, solo al socket que
 * lo pidio: los aciertos nuevos y cuantas sesiones lleva. Como mucho uno cada
 * `GLOBAL_SEARCH_PROGRESS_MS`. Termina con `search.results`.
 */
export interface ServerGlobalSearchProgressMessage {
  type: 'search.progress';
  searchId: string;
  progress: GlobalSearchProgress;
}

/** Lo que encontro un `search.global` al terminar, solo al socket que lo pidio. Trae todos los aciertos. */
export interface ServerGlobalSearchMessage {
  type: 'search.results';
  searchId: string;
  result: GlobalSearchResult;
}

export type ServerErrorCode =
  | 'cli-not-found'
  | 'shell-not-found'
  | 'spawn-failed'
  | 'bad-message'
  | 'unknown-terminal'
  /** La pestana existe pero no tiene CLI corriendo: dormida o terminada. */
  | 'terminal-asleep'
  | 'invalid-cwd'
  | 'too-many-terminals'
  | 'invalid-path'
  | 'read-failed'
  | 'submit-failed'
  | 'answer-failed'
  | 'mode-failed'
  | 'archive-failed'
  | 'notes-failed'
  | 'picker-failed'
  | 'memory-failed'
  /** Un pedido `vault.*` que no se pudo cumplir. El texto dice por que. */
  | 'vault-failed'
  /** Un pedido `location.*` que no se hizo (hito 56). El texto dice por que; no se guardo ninguna ubicacion. */
  | 'location-failed'
  /** Una continuacion en otra CLI que no se pudo armar. El texto dice por que. */
  | 'continue-failed'
  /** Un `search.global` que no se pudo hacer (no la sesion que no se leyo: esa se salta). */
  | 'search-failed'
  /** Un pedido `remote.*` que no se pudo cumplir. El texto dice por que. */
  | 'remote-failed'
  /** Un cambio de Ajustes (Hito 41) que no se pudo guardar. El texto dice por que. */
  | 'settings-failed'
  /** Un `help.open` que no abrio nada (hito 66): la carpeta de ayuda no se pudo preparar. */
  | 'help-failed'
  /** Un `agent.rewind` que no se pudo hacer (hito 44). El menu de la CLI quedo cerrado. */
  | 'rewind-failed'
  /**
   * Un `agent.editSent` que no se pudo hacer (hito 64). El texto dice por que;
   * el mensaje sigue en el hilo, y el agente pudo quedar detenido.
   */
  | 'edit-failed'
  /** Un `agent.forceSend` que no se hizo (hito 45). No se escribio nada en la pty. */
  | 'force-send-failed'
  /**
   * Un `agent.editQueue` que no se hizo (§6.35.1). El texto dice por que y
   * donde quedo el mensaje: en la cola, en la caja de la CLI o ya entregado.
   */
  | 'queue-edit-failed'
  /** Un `files.write` que no se pudo hacer (Hito 46). El archivo quedo como estaba. */
  | 'write-failed'
  /** Un pedido `worktree.*` que no se pudo cumplir (hito 48). El texto dice por que. */
  | 'worktree-failed'
  /** Un pedido `schedule.*` que no se hizo (hito 51). El texto dice por que; nada quedo programado ni se mando. */
  | 'schedule-failed'
  /** Un pedido que a un equipo remoto no se le atiende (hito 37). No se hizo nada. */
  | 'remote-refused'
  /**
   * La CLI de la pestana no tiene esa accion —o se pidio una CLI que el
   * servidor no conoce—. Va aparte de `mode-failed` y compania porque no es un
   * fallo: es algo que no existe, y no se escribio nada en la pty.
   */
  | 'agent-unsupported'
  | 'internal';

export const SERVER_ERROR_CODES: readonly ServerErrorCode[] = [
  'cli-not-found',
  'shell-not-found',
  'spawn-failed',
  'bad-message',
  'unknown-terminal',
  'terminal-asleep',
  'invalid-cwd',
  'too-many-terminals',
  'invalid-path',
  'read-failed',
  'submit-failed',
  'answer-failed',
  'mode-failed',
  'archive-failed',
  'notes-failed',
  'picker-failed',
  'memory-failed',
  'vault-failed',
  'location-failed',
  'continue-failed',
  'search-failed',
  'remote-failed',
  'settings-failed',
  'help-failed',
  'rewind-failed',
  'edit-failed',
  'force-send-failed',
  'queue-edit-failed',
  'write-failed',
  'worktree-failed',
  'schedule-failed',
  'remote-refused',
  'agent-unsupported',
  'internal',
];

/**
 * Hito 56. Lo que se va a asociar, antes de guardar nada: solo al socket que lo
 * pidio. Confirmarlo es un `location.apply` con el `previewId`.
 */
export interface ServerLocationPreviewedMessage {
  type: 'location.previewed';
  requestId: string;
  preview: ProjectLocationPreview;
}

/** Hito 56. La ubicacion quedo guardada. La barra nueva sale en `index.projects`, a todos. */
export interface ServerLocationAppliedMessage {
  type: 'location.applied';
  requestId: string;
}

/** Hito 56. Las ubicaciones del proyecto se quitaron. */
export interface ServerLocationRemovedMessage {
  type: 'location.removed';
  requestId: string;
}

/** Lo que el dialogo de crear una rama aparte muestra antes de crear nada (hito 48). */
export interface ServerWorktreeInspectedMessage {
  type: 'worktree.inspected';
  requestId: string;
  inspection: WorktreeInspection;
}

/**
 * Hito 54. La conversacion de la pestana ya esta en la rama aparte: la pestana
 * es la misma, con su carpeta y su rama nuevas. Tambien llega en `terminal.list`.
 */
export interface ServerWorktreeMovedMessage {
  type: 'worktree.moved';
  requestId: string;
  terminal: TerminalDescriptor;
}

/** Las ramas del repo de una pestana, con su estado, para Cambios. */
export interface ServerWorktreeRowsMessage {
  type: 'worktree.rows';
  terminalId: TerminalId;
  rows: WorktreeRow[];
  /**
   * 20-10-2026. Las ramas que creo la app, sin carpeta y todavia en el repo:
   * Cambios ofrece borrarlas. Un servidor anterior no lo manda.
   */
  kept?: WorktreeKeptBranch[];
}

/**
 * La respuesta a `worktree.planRemove`, y desde el 23-10-2026 también a un
 * `worktree.remove` que otro programa frenó: el plan de ese momento, con quién
 * tiene la carpeta, y nada cambiado.
 */
export interface ServerWorktreeRemovePlanMessage {
  type: 'worktree.removePlan';
  requestId: string;
  plan: WorktreeRemovePlan;
}

export interface ServerWorktreeRemovedMessage {
  type: 'worktree.removed';
  requestId: string;
  worktreeId: string;
  outcome: WorktreeRemoveOutcome;
}

/**
 * Se creo, se quito o se volvio a abrir una rama aparte, y desde el hito 49 se
 * integro una o cambio una revision: Cambios vuelve a preguntar. A todos.
 */
export interface ServerWorktreeChangedMessage {
  type: 'worktree.changed';
}

/**
 * 29-11-2026. Las ramas aparte de la app que tienen su carpeta, por repo: con
 * alguna, el `+` de la barra de pestañas y el de su proyecto preguntan en cuál
 * abrir (§6.38). Va al conectar, con cada cambio de rama aparte y cuando una
 * pestaña ve otra rama.
 * Un servidor anterior no lo manda, y el `+` abre directo, como siempre.
 */
export interface ServerWorktreeFoldersMessage {
  type: 'worktree.folders';
  repos: WorktreeRepoFolders[];
}

/** Hito 49. Lo que trae una rama contra su base, para "Ver cambios". */
export interface ServerWorktreeBranchChangesMessage {
  type: 'worktree.branchChanges';
  requestId: string;
  changes: WorktreeChanges;
}

/** El diff de un archivo de la rama contra su base, con los topes del de Cambios. */
export interface ServerWorktreeBranchDiffMessage {
  type: 'worktree.branchDiff';
  requestId: string;
  worktreeId: string;
  diff: GitDiff;
}

export interface ServerWorktreeReviewPlanMessage {
  type: 'worktree.reviewPlan';
  requestId: string;
  plan: WorktreeReviewPlan;
}

export interface ServerWorktreeIntegratePlanMessage {
  type: 'worktree.integratePlan';
  requestId: string;
  plan: WorktreeIntegratePlan;
}

export interface ServerWorktreeIntegratedMessage {
  type: 'worktree.integrated';
  requestId: string;
  worktreeId: string;
  outcome: WorktreeIntegrateOutcome;
}

export interface ServerWorktreeDeleteBranchPlanMessage {
  type: 'worktree.deleteBranchPlan';
  requestId: string;
  plan: WorktreeDeleteBranchPlan;
}

export interface ServerWorktreeBranchDeletedMessage {
  type: 'worktree.branchDeleted';
  requestId: string;
  worktreeId: string;
  branch: string;
}

export interface ServerErrorMessage {
  type: 'error';
  code: ServerErrorCode;
  /** Lo que se le muestra al usuario, como clave: la web arma la frase en su idioma (§6.23). */
  text: ServerText;
  /** Para la consola del navegador. */
  detail?: string;
  /** Presente si el error responde a una peticion concreta. */
  requestId?: string;
}

export type ServerMessage =
  | ServerHelloMessage
  | ServerAgentsMessage
  | ServerTerminalListMessage
  | ServerTerminalOpenedMessage
  | ServerTerminalOutputMessage
  | ServerTerminalReplayMessage
  | ServerTerminalExitMessage
  | ServerTerminalClosedMessage
  | ServerTerminalActivityMessage
  | ServerIndexStatusMessage
  | ServerIndexProjectsMessage
  | ServerConversationResetMessage
  | ServerConversationAppendMessage
  | ServerConversationModeMessage
  | ServerConversationWaitingMessage
  | ServerConversationToolCallMessage
  | ServerConversationSubagentsMessage
  | ServerConversationQueueMessage
  | ServerConversationLiveQuestionMessage
  | ServerAgentSubmittedMessage
  | ServerAgentVoiceStatusMessage
  | ServerAgentVoiceTextMessage
  | ServerAgentVoicePartialMessage
  | ServerCodexQueueResultMessage
  | ServerAgentForceSentMessage
  | ServerAgentQueueEditedMessage
  | ServerAgentRewoundMessage
  | ServerConversationPageMessage
  | ServerConversationPriorMessage
  | ServerConversationStateMessage
  | ServerConversationTurnsMessage
  | ServerConversationPartsMessage
  | ServerConversationImageMessage
  | ServerGitStatusMessage
  | ServerGitDiffMessage
  | ServerPickerListingMessage
  | ServerFilesListingMessage
  | ServerFilePreviewMessage
  | ServerFilesCheckedMessage
  | ServerDocsCheckedMessage
  | ServerFileMediaMessage
  | ServerNamedPathsMessage
  | ServerNamedMediaMessage
  | ServerFileSavedMessage
  | ServerFileSearchMessage
  | ServerConversationPlansMessage
  | ServerConversationDefaultsMessage
  | ServerConversationCodexPermissionsMessage
  | ServerAgentCodexPermissionsResultMessage
  | ServerPlanContentMessage
  | ServerNotesListMessage
  | ServerNoteFileMessage
  | ServerNoteImageMessage
  | ServerMemoryStatusMessage
  | ServerMemoryPlannedMessage
  | ServerMemoryInstalledMessage
  | ServerMemoryImportedMessage
  | ServerMemoryContentMessage
  | ServerVaultStatusMessage
  | ServerVaultExportedMessage
  | ServerNotesImportedMessage
  | ServerNotesNotSentMessage
  | ServerLocationPreviewedMessage
  | ServerLocationAppliedMessage
  | ServerLocationRemovedMessage
  | ServerSessionContinuedMessage
  | ServerComposerPrefillMessage
  | ServerComposerDraftsMessage
  | ServerComposerSuggestionMessage
  | ServerNarratorStateMessage
  | ServerGlobalSearchProgressMessage
  | ServerGlobalSearchMessage
  | ServerRemoteStatusMessage
  | ServerSettingsStatusMessage
  | ServerScheduleListMessage
  | ServerScheduleCreatedMessage
  | ServerPlanLimitsMessage
  | ServerRemotePairingCodeMessage
  | ServerRemotePhonePairingMessage
  | ServerWorktreeInspectedMessage
  | ServerWorktreeMovedMessage
  | ServerWorktreeRowsMessage
  | ServerWorktreeRemovePlanMessage
  | ServerWorktreeRemovedMessage
  | ServerWorktreeChangedMessage
  | ServerWorktreeFoldersMessage
  | ServerWorktreeBranchChangesMessage
  | ServerWorktreeBranchDiffMessage
  | ServerWorktreeReviewPlanMessage
  | ServerWorktreeIntegratePlanMessage
  | ServerWorktreeIntegratedMessage
  | ServerWorktreeDeleteBranchPlanMessage
  | ServerWorktreeBranchDeletedMessage
  | ServerErrorMessage;

export type ServerMessageType = ServerMessage['type'];

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

/**
 * Una imagen del cuadro de escritura.
 *
 * Solo se comprueba la forma. Que el contenido **sea** una imagen lo decide el
 * servidor mirando la firma de los bytes, no este parser ni el navegador.
 */
/**
 * Modelo y esfuerzo anunciados por la configuracion.
 *
 * A diferencia del resto, un valor ausente o mal formado no invalida el
 * mensaje: es un dato de conveniencia. Sin el, el combo vuelve a "sin datos",
 * que es exactamente lo que mostraba antes de que existiera.
 */
function parseAgentDefaults(value: unknown): AgentDefaults {
  const empty: AgentDefaults = { model: null, effort: null, contextWindow: null };
  if (typeof value !== 'object' || value === null) return empty;
  const record = value as Record<string, unknown>;
  return {
    model: asNonEmptyString(record['model']),
    effort: asNonEmptyString(record['effort']),
    contextWindow: asFiniteNumber(record['contextWindow']),
  };
}

function parseSubmitImage(value: unknown): SubmitImage | null {
  const record = asRecord(value);
  if (record === null) return null;
  const mediaType = asNonEmptyString(record['mediaType']);
  const data = asNonEmptyString(record['data']);
  return mediaType === null || data === null ? null : { mediaType, data };
}

/** Un archivo adjunto. Solo la forma: el tope y el nombre los decide el servidor. */
function parseSubmitFile(value: unknown): SubmitFile | null {
  const record = asRecord(value);
  if (record === null) return null;
  const name = asNonEmptyString(record['name']);
  const data = asNonEmptyString(record['data']);
  return name === null || data === null ? null : { name, data };
}

/**
 * Lo elegido en una pregunta: indices de opciones, o texto propio.
 *
 * El texto propio es la opcion `Type something` que la CLI agrega al final de
 * cada pregunta. Viaja como una forma distinta y no como un indice magico
 * —`-1`, o `optionCount`— para que nada pueda confundirlo con una opcion real:
 * lo que se elige aca termina en teclas escritas en un TUI.
 */
function parseSelection(value: unknown): AnswerSelection | null {
  if (Array.isArray(value)) {
    const chosen: number[] = [];
    for (const entry of value) {
      const index = asFiniteNumber(entry);
      if (index === null || !Number.isInteger(index) || index < 0) return null;
      chosen.push(index);
    }
    return chosen;
  }

  const record = asRecord(value);
  if (record === null || record['kind'] !== 'free') return null;
  const text = asString(record['text']);
  return text === null ? null : { kind: 'free', text };
}

/** Un id de mensaje que se puede pedir en `files.named`: no vacio y de un largo razonable. */
function isNamedEventId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= FILES_NAMED_MAX_EVENT_ID_CHARS;
}

/** La posicion de una ruta en `namedPathsOf`: un entero dentro del tope. */
function asNamedIndex(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < NAMED_PATHS_MAX ? value : null;
}

/** Una ruta nombrada que confirmo el servidor (`NamedPathInfo`), o null. */
export function parseNamedPathInfo(value: unknown): NamedPathInfo | null {
  const record = asRecord(value);
  if (record === null) return null;
  const index = asNamedIndex(record['index']);
  const place = asLiteral(record['place'], NAMED_PLACES);
  const namedPath = asNonEmptyString(record['path']);
  const kind = asLiteral(record['kind'], NAMED_PATH_KINDS);
  if (index === null || place === null || namedPath === null || namedPath.length > FILES_CHECK_MAX_PATH_CHARS || kind === null) return null;
  return { index, place, path: namedPath, kind, replaced: isShownKind(kind) && record['replaced'] === true };
}

function parseNamedPathsOfEvent(value: unknown): NamedPathsOfEvent | null {
  const record = asRecord(value);
  if (record === null || !isNamedEventId(record['eventId'])) return null;
  const paths = asArrayFiltered(record['paths'], parseNamedPathInfo);
  return paths === null ? null : { eventId: record['eventId'], paths };
}

export function parseClientMessage(raw: string): ClientMessage | null {
  const record = asRecord(parseJson(raw));
  if (record === null) return null;

  switch (record['type']) {
    case 'input': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const data = asString(record['data']);
      return terminalId === null || data === null
        ? null
        : { type: 'input', terminalId, data };
    }
    case 'agent.voice': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const mode = record['mode'];
      const action = record['action'];
      if (terminalId === null || (mode !== 'dictation' && mode !== 'live') ||
          (action !== 'start' && action !== 'stop' && action !== 'cancel')) return null;
      return { type: 'agent.voice', terminalId, mode, action };
    }
    case 'agent.submit': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const text = asString(record['text']);
      const images = asArrayOf(record['images'], parseSubmitImage);
      if (terminalId === null || text === null || images === null) return null;
      const message: ClientSubmitMessage = { type: 'agent.submit', terminalId, text, images };
      // Ausente es ninguno; presente y mal formado invalida el mensaje entero,
      // como una imagen: mandar el texto sin su adjunto es peor que no mandarlo.
      if (record['files'] !== undefined) {
        const files = asArrayOf(record['files'], parseSubmitFile);
        if (files === null) return null;
        if (files.length > 0) message.files = files;
      }
      // Ausente significa enviar: dejarlo escrito es el caso raro.
      if (record['send'] === false) message.send = false;
      const requestId = asNonEmptyString(record['requestId']);
      if (requestId !== null) message.requestId = requestId;
      if (record['keepDraft'] === true) message.keepDraft = true;
      return message;
    }
    case 'agent.codexQueue': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const text = asString(record['text']);
      return terminalId === null || requestId === null || text === null
        ? null
        : { type: 'agent.codexQueue', terminalId, requestId, text };
    }
    case 'agent.mode': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const mode = record['mode'];
      return terminalId === null || !isPermissionMode(mode)
        ? null
        : { type: 'agent.mode', terminalId, mode };
    }
    case 'agent.codexPermissions': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      return terminalId === null || requestId === null || !isCodexPermissionPreset(record['preset'])
        ? null
        : { type: 'agent.codexPermissions', terminalId, requestId, preset: record['preset'] };
    }
    case 'agent.answer': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const toolUseId = asNonEmptyString(record['toolUseId']);
      const selections = asArrayOf(record['selections'], parseSelection);
      return terminalId === null || toolUseId === null || selections === null
        ? null
        : { type: 'agent.answer', terminalId, toolUseId, selections };
    }
    case 'session.archive': {
      const sessionIds = asStringArray(record['sessionIds']);
      const archived = record['archived'];
      return sessionIds === null || typeof archived !== 'boolean'
        ? null
        : { type: 'session.archive', sessionIds, archived };
    }
    case 'agent.interrupt': {
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null ? null : { type: 'agent.interrupt', terminalId };
    }
    case 'agent.forceSend': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      return terminalId === null || requestId === null ? null : { type: 'agent.forceSend', terminalId, requestId };
    }
    case 'agent.editQueue': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      return terminalId === null || requestId === null ? null : { type: 'agent.editQueue', terminalId, requestId };
    }
    case 'agent.rewind': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const eventId = asNonEmptyString(record['eventId']);
      const restore = asLiteral(record['restore'], REWIND_RESTORES);
      const requestId = asNonEmptyString(record['requestId']);
      return terminalId === null || eventId === null || restore === null || requestId === null
        ? null
        : { type: 'agent.rewind', terminalId, eventId, restore, requestId };
    }
    case 'agent.editSent': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const eventId = asNonEmptyString(record['eventId']);
      const requestId = asNonEmptyString(record['requestId']);
      return terminalId === null || eventId === null || requestId === null
        ? null
        : { type: 'agent.editSent', terminalId, eventId, requestId };
    }
    case 'resize': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const cols = asPositiveInt(record['cols']);
      const rows = asPositiveInt(record['rows']);
      return terminalId === null || cols === null || rows === null
        ? null
        : { type: 'resize', terminalId, cols, rows };
    }
    case 'terminal.open': {
      const requestId = asNonEmptyString(record['requestId']);
      const cwd = asNonEmptyString(record['cwd']);
      if (requestId === null || cwd === null) return null;

      const message: ClientOpenTerminalMessage = { type: 'terminal.open', requestId, cwd };
      const resumeSessionId = asNonEmptyString(record['resumeSessionId']);
      if (resumeSessionId !== null) message.resumeSessionId = resumeSessionId;
      const label = asString(record['label']);
      if (label !== null) message.label = label;
      const kind = asLiteral(record['kind'], TERMINAL_KINDS);
      if (kind !== null) message.kind = kind;
      const prompt = asString(record['prompt']);
      if (prompt !== null && prompt.trim().length > 0 && kind !== 'shell') {
        message.prompt = prompt.slice(0, OPEN_PROMPT_MAX_CHARS);
      }
      // Ausente o null es "que decida el servidor"; cualquier otra cosa que no
      // sea un id conocido se conserva para rechazarla, no para ignorarla.
      const rawAgent = record['agent'];
      if (rawAgent !== undefined && rawAgent !== null) {
        const agent = asLiteral(rawAgent, AGENT_IDS);
        if (agent !== null) {
          message.agent = agent;
        } else {
          message.unsupportedAgent = (typeof rawAgent === 'string' ? rawAgent : JSON.stringify(rawAgent)).slice(0, 80);
        }
      }
      return message;
    }
    case 'terminal.close': {
      const terminalId = asNonEmptyString(record['terminalId']);
      if (terminalId === null) return null;
      return { type: 'terminal.close', terminalId, ...(record['keepScheduled'] === true ? { keepScheduled: true } : {}) };
    }
    case 'terminal.wake': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      return terminalId === null ? null : {
        type: 'terminal.wake', terminalId,
        ...(requestId === null ? {} : { requestId }),
      };
    }
    case 'terminal.attach': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const cols = asPositiveInt(record['cols']);
      const rows = asPositiveInt(record['rows']);
      return terminalId === null || cols === null || rows === null
        ? null
        : { type: 'terminal.attach', terminalId, cols, rows };
    }
    case 'terminal.detach': {
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null ? null : { type: 'terminal.detach', terminalId };
    }
    case 'terminal.attention': {
      // Hito 53: null es "ninguna"; cualquier otra cosa que no sea un id, mal formado.
      if (record['terminalId'] === null) return { type: 'terminal.attention', terminalId: null };
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null ? null : { type: 'terminal.attention', terminalId };
    }
    case 'narrator.set': {
      // Hito 57: null es apagarlo; un dueno mal formado descarta el mensaje entero.
      if (record['narrator'] === null) return { type: 'narrator.set', narrator: null };
      const narrator = parseNarratorHolder(record['narrator']);
      return narrator === null ? null : { type: 'narrator.set', narrator };
    }
    case 'terminal.rename': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const label = asString(record['label']);
      return terminalId === null || label === null
        ? null
        : { type: 'terminal.rename', terminalId, label };
    }
    case 'tabs.reorder': {
      const terminalIds = asStringArray(record['terminalIds']);
      return terminalIds === null ? null : { type: 'tabs.reorder', terminalIds };
    }
    case 'index.refresh':
      return { type: 'index.refresh' };
    case 'conversation.subscribe': {
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null ? null : { type: 'conversation.subscribe', terminalId };
    }
    case 'conversation.unsubscribe': {
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null ? null : { type: 'conversation.unsubscribe', terminalId };
    }
    case 'conversation.loadMore': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const beforeEventId = asNonEmptyString(record['beforeEventId']);
      const limit = asPositiveInt(record['limit']);
      return terminalId === null || beforeEventId === null || limit === null
        ? null
        : { type: 'conversation.loadMore', terminalId, beforeEventId, limit };
    }
    case 'conversation.prior': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const limit = asPositiveInt(record['limit']);
      if (terminalId === null || limit === null) return null;
      const beforeEventId = asNonEmptyString(record['beforeEventId']);
      return beforeEventId === null
        ? { type: 'conversation.prior', terminalId, limit }
        : { type: 'conversation.prior', terminalId, beforeEventId, limit };
    }
    case 'session.openReadOnly': {
      const requestId = asNonEmptyString(record['requestId']);
      const agent = asLiteral(record['agent'], SESSION_AGENT_IDS);
      const sessionId = asNonEmptyString(record['sessionId']);
      if (requestId === null || agent === null || sessionId === null) return null;
      const label = asString(record['label']);
      return label === null
        ? { type: 'session.openReadOnly', requestId, agent, sessionId }
        : { type: 'session.openReadOnly', requestId, agent, sessionId, label };
    }
    case 'conversation.image': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const eventId = asNonEmptyString(record['eventId']);
      const index = asFiniteNumber(record['index']);
      // Sin `source` es una imagen del propio mensaje, que es lo unico que
      // habia antes de que existieran las dos formas.
      const source = asLiteral(record['source'], CONVERSATION_IMAGE_REQUEST_SOURCES) ?? 'content';
      return terminalId === null || eventId === null || index === null || index < 0
        ? null
        : { type: 'conversation.image', terminalId, eventId, index, source };
    }
    case 'git.subscribe': {
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null ? null : { type: 'git.subscribe', terminalId };
    }
    case 'git.unsubscribe': {
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null ? null : { type: 'git.unsubscribe', terminalId };
    }
    case 'git.refresh': {
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null ? null : { type: 'git.refresh', terminalId };
    }
    case 'git.diff': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const diffPath = asNonEmptyString(record['path']);
      return terminalId === null || diffPath === null
        ? null
        : { type: 'git.diff', terminalId, path: diffPath, staged: record['staged'] === true };
    }
    case 'files.list': {
      const terminalId = asNonEmptyString(record['terminalId']);
      // La raiz es la cadena vacia, asi que aca no vale asNonEmptyString.
      const listPath = asString(record['path']);
      return terminalId === null || listPath === null
        ? null
        : {
            type: 'files.list',
            terminalId,
            path: listPath,
            includeHidden: record['includeHidden'] === true,
          };
    }
    case 'files.search': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const query = asString(record['query']);
      return terminalId === null || query === null
        ? null
        : {
            type: 'files.search',
            terminalId,
            query,
            includeHidden: record['includeHidden'] === true,
          };
    }
    case 'files.read': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const readPath = asNonEmptyString(record['path']);
      return terminalId === null || readPath === null
        ? null
        : { type: 'files.read', terminalId, path: readPath };
    }
    case 'files.check': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const rawPaths = record['paths'];
      if (terminalId === null || requestId === null || !Array.isArray(rawPaths)) return null;
      // Una ruta sin forma no invalida el pedido: se descarta sola, y pasado el tope, el resto.
      const paths: string[] = [];
      for (const candidate of rawPaths) {
        if (paths.length >= FILES_CHECK_MAX_PATHS) break;
        if (typeof candidate === 'string' && candidate.length > 0 && candidate.length <= FILES_CHECK_MAX_PATH_CHARS) {
          paths.push(candidate);
        }
      }
      return { type: 'files.check', terminalId, requestId, paths };
    }
    case 'docs.check': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const rawDocs = record['docs'];
      if (terminalId === null || requestId === null || !Array.isArray(rawDocs) || rawDocs.length > DOCS_CHECK_MAX) return null;
      // Uno sin forma invalida el pedido: la respuesta va por posicion, y correria las demas.
      const docs: DocCheckRef[] = [];
      for (const candidate of rawDocs) {
        const doc = parseDocCheckRef(candidate);
        if (doc === null) return null;
        docs.push(doc);
      }
      return { type: 'docs.check', terminalId, requestId, docs };
    }
    case 'files.media': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const mediaPath = asNonEmptyString(record['path']);
      return terminalId === null || requestId === null || mediaPath === null
        ? null
        : { type: 'files.media', terminalId, requestId, path: mediaPath };
    }
    case 'files.write': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const writePath = asNonEmptyString(record['path']);
      const text = asString(record['text']);
      const baseHash = record['baseHash'];
      return terminalId === null || requestId === null || writePath === null || text === null || !isContentHash(baseHash)
        ? null
        : { type: 'files.write', terminalId, requestId, path: writePath, text, baseHash };
    }
    case 'plans.read': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const fileName = asNonEmptyString(record['fileName']);
      return terminalId === null || fileName === null
        ? null
        : { type: 'plans.read', terminalId, fileName };
    }
    case 'files.reveal': {
      const terminalId = asNonEmptyString(record['terminalId']);
      // Cadena vacia = el propio cwd, y abrirlo es legitimo.
      const revealPath = asString(record['path']);
      return terminalId === null || revealPath === null
        ? null
        : { type: 'files.reveal', terminalId, path: revealPath };
    }
    case 'files.named': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const rawIds = record['eventIds'];
      if (terminalId === null || requestId === null || !Array.isArray(rawIds)) return null;
      // Como `files.check`: un id sin forma se descarta solo, y pasado el tope, el resto.
      const eventIds: string[] = [];
      for (const candidate of rawIds) {
        if (eventIds.length >= FILES_NAMED_MAX_EVENTS) break;
        if (isNamedEventId(candidate) && !eventIds.includes(candidate)) eventIds.push(candidate);
      }
      return { type: 'files.named', terminalId, requestId, eventIds };
    }
    case 'files.namedMedia': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const eventId = record['eventId'];
      const index = asNamedIndex(record['index']);
      return terminalId === null || requestId === null || !isNamedEventId(eventId) || index === null
        ? null
        : { type: 'files.namedMedia', terminalId, requestId, eventId, index };
    }
    case 'files.namedReveal': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const eventId = record['eventId'];
      const index = asNamedIndex(record['index']);
      return terminalId === null || !isNamedEventId(eventId) || index === null
        ? null
        : { type: 'files.namedReveal', terminalId, eventId, index };
    }
    case 'notes.create': {
      const noteId = asNonEmptyString(record['noteId']);
      return noteId === null ? null : { type: 'notes.create', noteId };
    }
    case 'notes.update': {
      const noteId = asNonEmptyString(record['noteId']);
      const text = asString(record['text']);
      const rev = asFiniteNumber(record['rev']);
      return noteId === null || text === null ? null : { type: 'notes.update', noteId, text, ...(rev !== null ? { rev } : {}) };
    }
    case 'notes.undo': {
      const noteId = asNonEmptyString(record['noteId']);
      return noteId === null ? null : { type: 'notes.undo', noteId };
    }
    case 'notes.keep': {
      const noteId = asNonEmptyString(record['noteId']);
      return noteId === null ? null : { type: 'notes.keep', noteId };
    }
    case 'notes.delete': {
      const noteId = asNonEmptyString(record['noteId']);
      return noteId === null ? null : { type: 'notes.delete', noteId };
    }
    case 'notes.addFile': {
      const noteId = asNonEmptyString(record['noteId']);
      const file = parseSubmitFile(record['file']);
      return noteId === null || file === null ? null : { type: 'notes.addFile', noteId, file };
    }
    case 'notes.removeFile': {
      const noteId = asNonEmptyString(record['noteId']);
      const fileId = asNonEmptyString(record['fileId']);
      return noteId === null || fileId === null ? null : { type: 'notes.removeFile', noteId, fileId };
    }
    case 'notes.file': {
      const fileId = asNonEmptyString(record['fileId']);
      return fileId === null ? null : { type: 'notes.file', fileId };
    }
    case 'notes.addImage': {
      const noteId = asNonEmptyString(record['noteId']);
      const image = parseSubmitImage(record['image']);
      return noteId === null || image === null ? null : { type: 'notes.addImage', noteId, image };
    }
    case 'notes.removeImage': {
      const noteId = asNonEmptyString(record['noteId']);
      const imageId = asNonEmptyString(record['imageId']);
      return noteId === null || imageId === null
        ? null
        : { type: 'notes.removeImage', noteId, imageId };
    }
    case 'notes.image': {
      const imageId = asNonEmptyString(record['imageId']);
      return imageId === null ? null : { type: 'notes.image', imageId };
    }
    case 'notes.send': {
      const noteId = asNonEmptyString(record['noteId']);
      const terminalId = asNonEmptyString(record['terminalId']);
      return noteId === null || terminalId === null
        ? null
        : { type: 'notes.send', noteId, terminalId };
    }
    case 'picker.open':
      return { type: 'picker.open' };
    case 'picker.enter': {
      const pickerId = asNonEmptyString(record['pickerId']);
      const name = asNonEmptyString(record['name']);
      return pickerId === null || name === null
        ? null
        : { type: 'picker.enter', pickerId, name };
    }
    case 'picker.root': {
      const pickerId = asNonEmptyString(record['pickerId']);
      const rootIndex = asFiniteNumber(record['rootIndex']);
      return pickerId === null || rootIndex === null || rootIndex < 0
        ? null
        : { type: 'picker.root', pickerId, rootIndex };
    }
    case 'picker.create': {
      const pickerId = asNonEmptyString(record['pickerId']);
      const name = asNonEmptyString(record['name']);
      return pickerId === null || name === null
        ? null
        : { type: 'picker.create', pickerId, name };
    }
    case 'picker.close': {
      const pickerId = asNonEmptyString(record['pickerId']);
      return pickerId === null ? null : { type: 'picker.close', pickerId };
    }
    case 'agents.refresh':
      return { type: 'agents.refresh' };
    case 'memory.subscribe': {
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null
        ? null
        : withMemoryRequestId<ClientMemorySubscribeMessage>({ type: 'memory.subscribe', terminalId }, record);
    }
    case 'memory.unsubscribe': {
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null ? null : { type: 'memory.unsubscribe', terminalId };
    }
    case 'memory.import': {
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null
        ? null
        : withMemoryRequestId<ClientMemoryImportMessage>({ type: 'memory.import', terminalId }, record);
    }
    case 'memory.plan': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const options = parseMemoryInstallOptions(record['options']);
      return terminalId === null || options === null
        ? null
        : withMemoryRequestId<ClientMemoryPlanMessage>({ type: 'memory.plan', terminalId, options }, record);
    }
    case 'memory.install': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const options = parseMemoryInstallOptions(record['options']);
      return terminalId === null || options === null
        ? null
        : withMemoryRequestId<ClientMemoryInstallMessage>({ type: 'memory.install', terminalId, options }, record);
    }
    case 'memory.read': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const name = asNonEmptyString(record['name']);
      return terminalId === null || name === null
        ? null
        : withMemoryRequestId<ClientMemoryReadMessage>({ type: 'memory.read', terminalId, name }, record);
    }
    case 'vault.measure':
      return { type: 'vault.measure' };
    case 'vault.enable': {
      const enabled = asBoolean(record['enabled']);
      return enabled === null ? null : { type: 'vault.enable', enabled };
    }
    case 'vault.setDir': {
      const pickerId = asNonEmptyString(record['pickerId']);
      return pickerId === null ? null : { type: 'vault.setDir', pickerId };
    }
    case 'vault.exportProject': {
      const projectKey = asNonEmptyString(record['projectKey']);
      return projectKey === null ? null : { type: 'vault.exportProject', projectKey };
    }
    case 'vault.openSession': {
      // El id se valida aca con la forma de la copia: el servidor lo junta con
      // una carpeta, y un `../x` no puede llegar hasta ahi.
      const agent = asLiteral(record['agent'], SESSION_AGENT_IDS);
      const sessionId = asNonEmptyString(record['sessionId']);
      return agent === null || sessionId === null || !isVaultSessionId(sessionId)
        ? null
        : { type: 'vault.openSession', agent, sessionId };
    }
    case 'vault.reveal':
      return { type: 'vault.reveal' };
    case 'vault.setNotes': {
      const enabled = asBoolean(record['enabled']);
      return enabled === null ? null : { type: 'vault.setNotes', enabled };
    }
    case 'notes.import': {
      // La forma se valida aca: el servidor la junta con una carpeta.
      const sourceId = asNonEmptyString(record['sourceId']);
      return sourceId === null || !isNotesSourceId(sourceId) ? null : { type: 'notes.import', sourceId };
    }
    case 'location.preview': {
      const requestId = asNonEmptyString(record['requestId']);
      const projectKey = asNonEmptyString(record['projectKey']);
      const pickerId = asNonEmptyString(record['pickerId']);
      return requestId === null || projectKey === null || pickerId === null
        ? null
        : { type: 'location.preview', requestId, projectKey, pickerId };
    }
    case 'location.apply': {
      const requestId = asNonEmptyString(record['requestId']);
      const previewId = asNonEmptyString(record['previewId']);
      return requestId === null || previewId === null ? null : { type: 'location.apply', requestId, previewId };
    }
    case 'location.remove': {
      const requestId = asNonEmptyString(record['requestId']);
      const projectKey = asNonEmptyString(record['projectKey']);
      return requestId === null || projectKey === null ? null : { type: 'location.remove', requestId, projectKey };
    }
    case 'session.continue': {
      const requestId = asNonEmptyString(record['requestId']);
      // El origen es una fila que mando este servidor: un id que no se conoce no
      // es "otra CLI", es un mensaje mal formado.
      const agent = asLiteral(record['agent'], SESSION_AGENT_IDS);
      const sessionId = asNonEmptyString(record['sessionId']);
      if (requestId === null || agent === null || sessionId === null) return null;
      const rawLabel = asString(record['label']);
      const label = rawLabel === null ? '' : rawLabel.replace(/\s+/g, ' ').trim().slice(0, CONTINUE_LABEL_MAX_CHARS);
      const base = {
        type: 'session.continue' as const,
        requestId,
        agent,
        sessionId,
        ...(label.length > 0 ? { label } : {}),
      };

      // Como `terminal.open`: un destino desconocido se conserva para
      // rechazarlo con `agent-unsupported`, no para abrir otra CLI en su lugar.
      // Ausente o null no es un destino: sin el no hay nada que continuar.
      const rawTarget = record['target'];
      if (rawTarget === undefined || rawTarget === null) return null;
      const target = asLiteral(rawTarget, AGENT_IDS);
      return target !== null
        ? { ...base, target }
        : {
            ...base,
            target: null,
            unsupportedAgent: (typeof rawTarget === 'string' ? rawTarget : JSON.stringify(rawTarget)).slice(0, 80),
          };
    }
    case 'search.global': {
      const searchId = asNonEmptyString(record['searchId']);
      const query = asString(record['query']);
      // Vacia o corta es valida: el servidor contesta sin leer nada.
      return searchId === null || query === null
        ? null
        : {
            type: 'search.global',
            searchId,
            query: query.slice(0, GLOBAL_SEARCH_MAX_QUERY_CHARS),
            includeArchived: record['includeArchived'] === true,
          };
    }
    case 'search.cancel': {
      const searchId = asNonEmptyString(record['searchId']);
      return searchId === null ? null : { type: 'search.cancel', searchId };
    }
    case 'remote.configure': {
      // Que el puerto este en rango lo decide el servidor, que contesta con su
      // texto; aca solo se exige la forma, y que el pedido diga algo.
      const rawEnabled = record['enabled'];
      const rawPort = record['port'];
      const enabled = rawEnabled === undefined ? undefined : asBoolean(rawEnabled);
      const port = rawPort === undefined ? undefined : asFiniteNumber(rawPort);
      if (enabled === null || port === null || (enabled === undefined && port === undefined)) return null;
      return {
        type: 'remote.configure',
        ...(enabled !== undefined ? { enabled } : {}),
        ...(port !== undefined ? { port } : {}),
      };
    }
    case 'remote.pairing.start':
      return { type: 'remote.pairing.start' };
    case 'remote.pairing.cancel':
      return { type: 'remote.pairing.cancel' };
    case 'remote.device.rename': {
      const deviceId = asNonEmptyString(record['deviceId']);
      const rawLabel = asString(record['label']);
      const label = rawLabel === null ? '' : cleanDeviceLabel(rawLabel);
      return deviceId === null || label.length === 0 ? null : { type: 'remote.device.rename', deviceId, label };
    }
    case 'remote.device.revoke': {
      const deviceId = asNonEmptyString(record['deviceId']);
      return deviceId === null ? null : { type: 'remote.device.revoke', deviceId };
    }
    case 'remote.phone.start':
      return { type: 'remote.phone.start' };
    case 'remote.phone.cancel':
      return { type: 'remote.phone.cancel' };
    case 'remote.device.forgetSelf':
      return { type: 'remote.device.forgetSelf' };
    case 'composer.draft': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const draft = parseComposerDraft(record['draft']);
      return terminalId === null || draft === null ? null : { type: 'composer.draft', terminalId, draft };
    }
    case 'schedule.create': {
      const requestId = asNonEmptyString(record['requestId']);
      const terminalId = asNonEmptyString(record['terminalId']);
      const text = asString(record['text']);
      const sendAt = asFiniteNumber(record['sendAt']);
      return requestId === null || terminalId === null || text === null || sendAt === null
        ? null
        : { type: 'schedule.create', requestId, terminalId, text, sendAt };
    }
    case 'schedule.cancel': {
      const id = asNonEmptyString(record['id']);
      return id === null ? null : { type: 'schedule.cancel', id };
    }
    case 'schedule.sendNow': {
      const id = asNonEmptyString(record['id']);
      return id === null ? null : { type: 'schedule.sendNow', id };
    }
    case 'settings.update': {
      const change = parseAppSettingsChange(record);
      return change === null ? null : { type: 'settings.update', ...change };
    }
    case 'help.open': {
      const requestId = asNonEmptyString(record['requestId']);
      if (requestId === null) return null;
      // Una CLI que este lado no conoce no invalida el pedido: la ayuda elige otra igual (E6).
      const agent = asLiteral(record['agent'], AGENT_IDS);
      return { type: 'help.open', requestId, ...(agent !== null ? { agent } : {}) };
    }
    case 'help.dismiss':
      return { type: 'help.dismiss' };
    case 'worktree.inspect': {
      const requestId = asNonEmptyString(record['requestId']);
      const source = parseWorktreeSource(record['source']);
      return requestId === null || source === null ? null : { type: 'worktree.inspect', requestId, source };
    }
    case 'worktree.create': {
      const requestId = asNonEmptyString(record['requestId']);
      const source = parseWorktreeSource(record['source']);
      const branch = asNonEmptyString(record['branch']);
      const base = asNonEmptyString(record['base']);
      const mode = asLiteral(record['mode'], WORKTREE_CREATE_MODES);
      const copyNotes = asBoolean(record['copyNotes']);
      if (requestId === null || source === null || branch === null || base === null || mode === null || copyNotes === null) {
        return null;
      }
      const message: ClientWorktreeCreateMessage = { type: 'worktree.create', requestId, source, branch, base, mode, copyNotes };
      // Como `terminal.open`: una CLI que este lado no conoce se conserva para rechazarla.
      const rawAgent = record['agent'];
      if (rawAgent !== undefined && rawAgent !== null) {
        const agent = asLiteral(rawAgent, AGENT_IDS);
        if (agent !== null) message.agent = agent;
        else message.unsupportedAgent = String(rawAgent);
      }
      return message;
    }
    case 'worktree.move': {
      const requestId = asNonEmptyString(record['requestId']);
      const terminalId = asNonEmptyString(record['terminalId']);
      const branch = asNonEmptyString(record['branch']);
      const base = asNonEmptyString(record['base']);
      const mode = asLiteral(record['mode'], WORKTREE_CREATE_MODES);
      const copyNotes = asBoolean(record['copyNotes']);
      const askChanges = asBoolean(record['askChanges']);
      if (
        requestId === null ||
        terminalId === null ||
        branch === null ||
        base === null ||
        mode === null ||
        copyNotes === null ||
        askChanges === null
      ) {
        return null;
      }
      return { type: 'worktree.move', requestId, terminalId, branch, base, mode, copyNotes, askChanges };
    }
    case 'worktree.status': {
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null ? null : { type: 'worktree.status', terminalId };
    }
    case 'worktree.planRemove': {
      const requestId = asNonEmptyString(record['requestId']);
      const worktreeId = asNonEmptyString(record['worktreeId']);
      return requestId === null || worktreeId === null ? null : { type: 'worktree.planRemove', requestId, worktreeId };
    }
    case 'worktree.remove': {
      const requestId = asNonEmptyString(record['requestId']);
      const worktreeId = asNonEmptyString(record['worktreeId']);
      const discardConflicts = asBoolean(record['discardConflicts']);
      if (requestId === null || worktreeId === null || discardConflicts === null) return null;
      const message: ClientWorktreeRemoveMessage = { type: 'worktree.remove', requestId, worktreeId, discardConflicts };
      /*
        Una huella que no es una huella cuenta como ausente: sin ella el servidor
        no borra nada y se niega con este `requestId`. Invalidar el pedido entero
        dejaria al dialogo en "Quitando..." (el `bad-message` no lo lleva).
      */
      const discardUntracked = asUntrackedStamp(record['discardUntracked']);
      // Hito 62: una lista que no se entiende tampoco invalida el pedido: todas se cierran.
      const returnTabs = asStringArray(record['returnTabs'])?.filter((terminalId) => terminalId.length > 0) ?? [];
      return {
        ...message,
        ...(discardUntracked !== null ? { discardUntracked } : {}),
        ...(returnTabs.length > 0 ? { returnTabs } : {}),
      };
    }
    case 'worktree.reopen': {
      const requestId = asNonEmptyString(record['requestId']);
      const agent = asLiteral(record['agent'], AGENT_IDS);
      const sessionId = asNonEmptyString(record['sessionId']);
      return requestId === null || agent === null || sessionId === null
        ? null
        : { type: 'worktree.reopen', requestId, agent, sessionId };
    }
    case 'worktree.askNotes': {
      const requestId = asNonEmptyString(record['requestId']);
      const worktreeId = asNonEmptyString(record['worktreeId']);
      return requestId === null || worktreeId === null ? null : { type: 'worktree.askNotes', requestId, worktreeId };
    }
    case 'worktree.changes':
      return worktreeIdMessage(record, 'worktree.changes');
    case 'worktree.planReview':
      return worktreeIdMessage(record, 'worktree.planReview');
    case 'worktree.sendReview':
      return worktreeIdMessage(record, 'worktree.sendReview');
    case 'worktree.catchUp':
      return worktreeIdMessage(record, 'worktree.catchUp');
    case 'worktree.askCommit':
      return worktreeIdMessage(record, 'worktree.askCommit');
    case 'worktree.planIntegrate':
      return worktreeIdMessage(record, 'worktree.planIntegrate');
    case 'worktree.planDeleteBranch':
      return worktreeIdMessage(record, 'worktree.planDeleteBranch');
    case 'worktree.deleteBranch':
      return worktreeIdMessage(record, 'worktree.deleteBranch');
    case 'worktree.askRemoteCopy': {
      const message = worktreeIdMessage(record, 'worktree.askRemoteCopy');
      const terminalId = asNonEmptyString(record['terminalId']);
      return message === null || terminalId === null ? message : { ...message, terminalId };
    }
    case 'worktree.integrate': {
      const message = worktreeIdMessage(record, 'worktree.integrate');
      if (message === null || record['branchCommit'] === undefined) return message;
      // Una punta que no es un commit invalida el pedido: integrar sin poder comparar seria integrar a ciegas.
      const branchCommit = asCommitId(record['branchCommit']);
      return branchCommit === null ? null : { ...message, branchCommit };
    }
    case 'worktree.changesDiff': {
      const requestId = asNonEmptyString(record['requestId']);
      const worktreeId = asNonEmptyString(record['worktreeId']);
      // Relativa y con `/`: la valida el servidor contra los archivos de la rama.
      const path = asNonEmptyString(record['path']);
      return requestId === null || worktreeId === null || path === null
        ? null
        : { type: 'worktree.changesDiff', requestId, worktreeId, path };
    }
    case 'worktree.requestReview': {
      const requestId = asNonEmptyString(record['requestId']);
      const worktreeId = asNonEmptyString(record['worktreeId']);
      const rawAgent = asNonEmptyString(record['agent']);
      if (requestId === null || worktreeId === null || rawAgent === null) return null;
      // Como `terminal.open`: una CLI que este lado no conoce se conserva para rechazarla.
      const agent = asLiteral(rawAgent, AGENT_IDS);
      const message: ClientWorktreeRequestReviewMessage = { type: 'worktree.requestReview', requestId, worktreeId, agent: agent ?? 'claude-code' };
      if (agent === null) message.unsupportedAgent = rawAgent;
      return message;
    }
    default:
      return null;
  }
}

/** Los pedidos del hito 49 que nombran una rama aparte y nada mas. */
type WorktreeIdMessageType =
  | 'worktree.changes'
  | 'worktree.planReview'
  | 'worktree.sendReview'
  | 'worktree.catchUp'
  | 'worktree.askCommit'
  | 'worktree.planIntegrate'
  | 'worktree.integrate'
  | 'worktree.planDeleteBranch'
  | 'worktree.deleteBranch'
  | 'worktree.askRemoteCopy';

function worktreeIdMessage<T extends WorktreeIdMessageType>(
  record: Record<string, unknown>,
  type: T,
): { type: T; requestId: string; worktreeId: string } | null {
  const requestId = asNonEmptyString(record['requestId']);
  const worktreeId = asNonEmptyString(record['worktreeId']);
  return requestId === null || worktreeId === null ? null : { type, requestId, worktreeId };
}

/** El dueno del narrador (hito 57), o null si no tiene la forma. */
function parseNarratorHolder(value: unknown): NarratorHolder | null {
  const record = asRecord(value);
  if (record === null) return null;
  const terminalId = asNonEmptyString(record['terminalId']);
  const windowId = asNonEmptyString(record['windowId']);
  if (terminalId === null || windowId === null || !NARRATOR_WINDOW_ID_PATTERN.test(windowId)) return null;
  return { terminalId, windowId };
}

/** Un borrador de `composer.drafts`, o null si no tiene la forma. */
function parseComposerDraftEntry(value: unknown): ComposerDraftEntry | null {
  const record = asRecord(value);
  if (record === null) return null;
  const terminalId = asNonEmptyString(record['terminalId']);
  const draft = parseComposerDraft(record['draft']);
  return terminalId === null || draft === null ? null : { terminalId, draft };
}

/** Entero mayor o igual a cero: una cuenta de turnos. */
function asCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Copia el `requestId` opcional de un mensaje `memory.*`. Si viene, tiene que
 * ser un texto no vacio; si no, el mensaje sale igual, sin el.
 */
function withMemoryRequestId<T extends { requestId?: string }>(
  message: T,
  record: Record<string, unknown>,
): T {
  const requestId = asNonEmptyString(record['requestId']);
  if (requestId !== null) message.requestId = requestId;
  return message;
}

/**
 * La lista de subagentes que siguen trabajando, filtrada y con tope. null si no
 * es una lista. Uno que este lado no entiende se descarta solo.
 */
function parseSubagentList(value: unknown): ConversationSubagent[] | null {
  return asArrayFiltered(value, parseConversationSubagent)?.slice(0, MAX_REPORTED_SUBAGENTS) ?? null;
}

/** La cola de una pestana, o null si no es una lista. Un mensaje que no se entiende se descarta solo. */
function parseQueue(value: unknown): QueuedPrompt[] | null {
  return asArrayFiltered(value, parseQueuedPrompt)?.slice(0, MAX_QUEUED_PROMPTS) ?? null;
}

/** La pregunta leida de la pantalla (§5.5.4), o null si no es una pregunta. */
function parseLiveQuestion(value: unknown): ConversationQuestionPart | null {
  const part = parseConversationPart(value);
  return part !== null && part.kind === 'question' ? part : null;
}

export function parseServerMessage(raw: string): ServerMessage | null {
  const record = asRecord(parseJson(raw));
  if (record === null) return null;

  switch (record['type']) {
    case 'hello': {
      const protocolVersion = asFiniteNumber(record['protocolVersion']);
      const platform = asString(record['platform']);
      const defaultCwd = asString(record['defaultCwd']);
      if (protocolVersion === null || platform === null || defaultCwd === null) return null;
      return {
        type: 'hello',
        protocolVersion,
        // Filtrada y no estricta: una CLI que este lado no conoce no puede
        // llevarse el `hello` entero, y con el la plataforma y el cwd.
        agents: asArrayFiltered(record['agents'], parseAgentInfo) ?? [],
        defaultAgent: asLiteral(record['defaultAgent'], AGENT_IDS),
        platform,
        defaultCwd,
        shellName: asNonEmptyString(record['shellName']),
        remoteClient: record['remoteClient'] === true,
        fileCheck: record['fileCheck'] === true,
        fileWrite: record['fileWrite'] === true,
        namedPaths: record['namedPaths'] === true,
        // Ausente en un servidor anterior al hito 66: no hay ayuda que ofrecer.
        helpProject: parseHelpProjectInfo(record['helpProject']),
      };
    }
    case 'agents': {
      // Como en `hello`: filtrada, y un mensaje sin lista no dice nada.
      const agents = asArrayFiltered(record['agents'], parseAgentInfo);
      return agents === null
        ? null
        : { type: 'agents', agents, defaultAgent: asLiteral(record['defaultAgent'], AGENT_IDS) };
    }
    case 'terminal.list': {
      // Un descriptor que este lado no entiende —una CLI que no conoce— se
      // descarta solo: no puede dejar la barra de pestanas vacia.
      const terminals = asArrayFiltered(record['terminals'], parseTerminalDescriptor);
      const order = asStringArray(record['order']);
      return terminals === null || order === null
        ? null
        : { type: 'terminal.list', terminals, order };
    }
    case 'terminal.opened': {
      const requestId = asNonEmptyString(record['requestId']);
      const terminal = parseTerminalDescriptor(record['terminal']);
      return requestId === null || terminal === null
        ? null
        : { type: 'terminal.opened', requestId, terminal };
    }
    case 'terminal.output': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const data = asString(record['data']);
      return terminalId === null || data === null
        ? null
        : { type: 'terminal.output', terminalId, data };
    }
    case 'terminal.replay': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const data = asString(record['data']);
      return terminalId === null || data === null
        ? null
        : { type: 'terminal.replay', terminalId, data, truncated: record['truncated'] === true };
    }
    case 'terminal.exit': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const exitCode = asFiniteNumber(record['exitCode']);
      if (terminalId === null || exitCode === null) return null;
      const rawSignal = record['signal'];
      return {
        type: 'terminal.exit',
        terminalId,
        exitCode,
        signal: typeof rawSignal === 'number' ? rawSignal : null,
      };
    }
    case 'terminal.closed': {
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null ? null : { type: 'terminal.closed', terminalId };
    }
    case 'terminal.activity': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const activity = asLiteral(record['activity'], TERMINAL_ACTIVITIES);
      if (terminalId === null || activity === null) return null;
      // Un motivo desconocido, o con otra actividad, se descarta sin llevarse el mensaje.
      const offlineReason = activity === 'offline' ? asLiteral(record['offlineReason'], TERMINAL_OFFLINE_REASONS) : null;
      return offlineReason === null
        ? { type: 'terminal.activity', terminalId, activity }
        : { type: 'terminal.activity', terminalId, activity, offlineReason };
    }
    case 'index.status': {
      const status = parseIndexStatus(record['status']);
      return status === null ? null : { type: 'index.status', status };
    }
    case 'index.projects': {
      // Un proyecto que este lado no entiende no vacia la barra lateral entera.
      const projects = asArrayFiltered(record['projects'], parseProjectSummary);
      return projects === null
        ? null
        : { type: 'index.projects', projects, replace: record['replace'] === true };
    }
    case 'conversation.reset': {
      const terminalId = asNonEmptyString(record['terminalId']);
      // Vacio es valido: la pestana todavia no sabe su sesion. Ausente no.
      const sessionId = asString(record['sessionId']);
      const state = asLiteral(record['state'], CONVERSATION_STATES);
      /*
        Un evento que este lado no entiende —una parte nueva de un servidor mas
        nuevo— se descarta solo, no se lleva la conversacion entera con el.
        Igual en `append` y en `page`.
      */
      const events = asArrayFiltered(record['events'], parseConversationEvent);
      const usage = parseContextUsage(record['usage']);
      return terminalId === null ||
        sessionId === null ||
        state === null ||
        events === null ||
        usage === null
        ? null
        : {
            type: 'conversation.reset',
            terminalId,
            sessionId,
            state,
            events,
            hasMore: record['hasMore'] === true,
            usage,
            permissionMode: isPermissionMode(record['permissionMode'])
              ? record['permissionMode']
              : null,
            // Ausente es estado desconocido: las versiones anteriores no lo observan.
            codexPermissions: record['codexPermissions'] === null || record['codexPermissions'] === undefined
              ? null
              : parseCodexPermissionState(record['codexPermissions']),
            defaults: parseAgentDefaults(record['defaults']),
            waitingFor: asNonEmptyString(record['waitingFor']),
            // Ausente es false: un servidor anterior no bloquea nada.
            openToolCall: record['openToolCall'] === true,
            // Ausente es ninguno: un servidor anterior no los sigue.
            subagents: parseSubagentList(record['subagents']) ?? [],
            // Ausente es vacia: un servidor anterior no muestra la cola (hito 45).
            queue: parseQueue(record['queue']) ?? [],
            // Ausente es ninguna: un servidor anterior no lee la pantalla (§5.5.4).
            liveQuestion: parseLiveQuestion(record['liveQuestion']),
          };
    }
    case 'conversation.liveQuestion': {
      const terminalId = asNonEmptyString(record['terminalId']);
      // null es "ya no hay"; algo que no es una pregunta no se toma por null.
      const question = record['question'] === null ? null : parseLiveQuestion(record['question']);
      return terminalId === null || (record['question'] !== null && question === null)
        ? null
        : { type: 'conversation.liveQuestion', terminalId, question };
    }
    case 'conversation.subagents': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const subagents = parseSubagentList(record['subagents']);
      return terminalId === null || subagents === null
        ? null
        : { type: 'conversation.subagents', terminalId, subagents };
    }
    case 'conversation.queue': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const queue = parseQueue(record['queue']);
      return terminalId === null || queue === null ? null : { type: 'conversation.queue', terminalId, queue };
    }
    case 'agent.forceSent': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const sent = asBoolean(record['sent']);
      return terminalId === null || requestId === null || sent === null
        ? null
        : { type: 'agent.forceSent', terminalId, requestId, sent };
    }
    case 'agent.queueEdited': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const edited = asBoolean(record['edited']);
      return terminalId === null || requestId === null || edited === null
        ? null
        : { type: 'agent.queueEdited', terminalId, requestId, edited };
    }
    case 'agent.submitted': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const delivered = asBoolean(record['delivered']);
      return terminalId === null || requestId === null || delivered === null
        ? null
        : { type: 'agent.submitted', terminalId, requestId, delivered };
    }
    case 'agent.voice.status': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const mode = record['mode'];
      const active = asBoolean(record['active']);
      if (terminalId === null || (mode !== 'dictation' && mode !== 'live') || active === null) return null;
      const status: ServerAgentVoiceStatusMessage = { type: 'agent.voice.status', terminalId, mode, active };
      if (record['transcribing'] === true) status.transcribing = true;
      const hangingUp = asLiteral(record['hangingUp'], VOICE_HANG_UP_WAITS);
      if (hangingUp !== null) status.hangingUp = hangingUp;
      return status;
    }
    case 'agent.voice.text': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const mode = record['mode'];
      const outcome = asLiteral(record['outcome'], VOICE_DICTATION_OUTCOMES);
      const text = asString(record['text']);
      return terminalId === null ||
        (mode !== 'dictation' && mode !== 'live') ||
        outcome === null ||
        text === null
        ? null
        : { type: 'agent.voice.text', terminalId, mode, outcome, text };
    }
    case 'agent.voice.partial': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const mode = record['mode'];
      const text = asString(record['text']);
      return terminalId === null || (mode !== 'dictation' && mode !== 'live') || text === null
        ? null
        : { type: 'agent.voice.partial', terminalId, mode, text };
    }
    case 'agent.codexQueueResult': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const sessionId = asString(record['sessionId']);
      const requestId = asNonEmptyString(record['requestId']);
      const result = asLiteral(record['result'], ['queued', 'failed', 'unavailable', 'not-busy'] as const);
      return terminalId === null || sessionId === null || requestId === null || result === null
        ? null
        : { type: 'agent.codexQueueResult', terminalId, sessionId, requestId, result };
    }
    case 'agent.codexPermissions.result': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const preset = isCodexPermissionPreset(record['preset']) ? record['preset'] : null;
      const status = asLiteral(record['status'], CODEX_PERMISSION_RESULT_STATUSES);
      const reason = record['reason'] === undefined
        ? null
        : asLiteral(record['reason'], CODEX_PERMISSION_BLOCK_REASONS);
      return terminalId === null || requestId === null || preset === null || status === null ||
        (record['reason'] !== undefined && reason === null)
        ? null
        : { type: 'agent.codexPermissions.result', terminalId, requestId, preset, status, ...(reason === null ? {} : { reason }) };
    }
    case 'agent.rewound': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const codeRestored = asBoolean(record['codeRestored']);
      return terminalId === null || requestId === null || codeRestored === null
        ? null
        : { type: 'agent.rewound', terminalId, requestId, codeRestored };
    }
    case 'conversation.append': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const events = asArrayFiltered(record['events'], parseConversationEvent);
      const usage = parseContextUsage(record['usage']);
      if (terminalId === null || events === null || usage === null) return null;
      const append: ServerConversationAppendMessage = {
        type: 'conversation.append',
        terminalId,
        events,
        usage,
        permissionMode: isPermissionMode(record['permissionMode']) ? record['permissionMode'] : null,
      };
      // Solo si vino y se entiende: ausente es "la cola no cambio", no "vacia".
      const queue = parseQueue(record['queue']);
      if (queue !== null) append.queue = queue;
      return append;
    }
    case 'conversation.mode': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const mode = record['mode'];
      return terminalId === null || !isPermissionMode(mode)
        ? null
        : { type: 'conversation.mode', terminalId, mode };
    }
    case 'conversation.codexPermissions': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const state = record['state'] === null ? null : parseCodexPermissionState(record['state']);
      return terminalId === null || (record['state'] !== null && state === null)
        ? null
        : { type: 'conversation.codexPermissions', terminalId, state };
    }
    case 'conversation.waiting': {
      const terminalId = asNonEmptyString(record['terminalId']);
      return terminalId === null
        ? null
        : {
            type: 'conversation.waiting',
            terminalId,
            // Cruda: una etiqueta nueva de una version futura tiene que llegar
            // igual, y el cliente ya sabe que no la conoce.
            waitingFor: asNonEmptyString(record['waitingFor']),
          };
    }
    case 'conversation.toolCall': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const open = asBoolean(record['open']);
      return terminalId === null || open === null
        ? null
        : { type: 'conversation.toolCall', terminalId, open };
    }
    case 'conversation.page': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const events = asArrayFiltered(record['events'], parseConversationEvent);
      return terminalId === null || events === null
        ? null
        : {
            type: 'conversation.page',
            terminalId,
            events,
            hasMore: record['hasMore'] === true,
          };
    }
    case 'conversation.prior': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const events = asArrayFiltered(record['events'], parseConversationEvent);
      return terminalId === null || events === null
        ? null
        : {
            type: 'conversation.prior',
            terminalId,
            events,
            hasMore: record['hasMore'] === true,
            prepend: record['prepend'] === true,
          };
    }
    case 'conversation.turns': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const turns = asArrayOf(record['turns'], (value) => {
        const entry = asRecord(value);
        if (entry === null) return null;
        const eventId = asNonEmptyString(entry['eventId']);
        const durationMs = asFiniteNumber(entry['durationMs']);
        return eventId === null || durationMs === null ? null : { eventId, durationMs };
      });
      return terminalId === null || turns === null
        ? null
        : { type: 'conversation.turns', terminalId, turns };
    }
    case 'conversation.parts': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const updates = asArrayOf(record['updates'], (value) => {
        const entry = asRecord(value);
        if (entry === null) return null;
        const eventId = asNonEmptyString(entry['eventId']);
        const parts = asArrayOf(entry['parts'], parseConversationPart);
        return eventId === null || parts === null ? null : { eventId, parts };
      });
      return terminalId === null || updates === null
        ? null
        : { type: 'conversation.parts', terminalId, updates };
    }
    case 'conversation.imageData': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const eventId = asNonEmptyString(record['eventId']);
      const index = asFiniteNumber(record['index']);
      const mediaType = asString(record['mediaType']);
      if (terminalId === null || eventId === null || index === null || mediaType === null) {
        return null;
      }
      const data = record['data'];
      return {
        type: 'conversation.imageData',
        terminalId,
        eventId,
        index,
        source: asLiteral(record['source'], CONVERSATION_IMAGE_REQUEST_SOURCES) ?? 'content',
        mediaType,
        data: typeof data === 'string' ? data : null,
      };
    }
    case 'conversation.state': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const state = asLiteral(record['state'], CONVERSATION_STATES);
      return terminalId === null || state === null
        ? null
        : { type: 'conversation.state', terminalId, state };
    }
    case 'git.status': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const status = parseGitStatus(record['status']);
      return terminalId === null || status === null
        ? null
        : { type: 'git.status', terminalId, status };
    }
    case 'git.diff': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const diff = parseGitDiff(record['diff']);
      return terminalId === null || diff === null
        ? null
        : { type: 'git.diff', terminalId, diff };
    }
    case 'files.listing': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const listing = parseDirectoryListing(record['listing']);
      return terminalId === null || listing === null
        ? null
        : { type: 'files.listing', terminalId, listing };
    }
    case 'picker.listing': {
      const listing = parseDirectoryPickerListing(record['listing']);
      return listing === null ? null : { type: 'picker.listing', listing };
    }
    case 'files.preview': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const preview = parseFilePreview(record['preview']);
      return terminalId === null || preview === null
        ? null
        : { type: 'files.preview', terminalId, preview };
    }
    case 'files.checked': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const existing = asStringArray(record['existing']);
      const directories = asStringArray(record['directories']) ?? [];
      return terminalId === null || requestId === null || existing === null
        ? null
        : { type: 'files.checked', terminalId, requestId, existing, directories };
    }
    case 'docs.checked': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const rawResults = record['results'];
      if (terminalId === null || requestId === null || !Array.isArray(rawResults)) return null;
      const results: DocCheckResult[] = [];
      for (const candidate of rawResults) {
        const result = parseDocCheckResult(candidate);
        if (result === null) return null;
        results.push(result);
      }
      return { type: 'docs.checked', terminalId, requestId, results };
    }
    case 'files.mediaReady': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const mediaPath = asNonEmptyString(record['path']);
      const rawUrl = record['url'];
      if (terminalId === null || requestId === null || mediaPath === null) return null;
      // Solo una direccion de pase de este servidor, y la de su tipo: nunca algo que haga a la pagina pedir otra cosa.
      return { type: 'files.mediaReady', terminalId, requestId, path: mediaPath, url: isFileMediaUrl(mediaPath, rawUrl) ? rawUrl : null };
    }
    case 'files.namedChecked': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      // Filtrada: un mensaje o una ruta que este lado no entiende no se lleva a los demas.
      const events = asArrayFiltered(record['events'], parseNamedPathsOfEvent);
      return terminalId === null || requestId === null || events === null
        ? null
        : { type: 'files.namedChecked', terminalId, requestId, events };
    }
    case 'files.namedMediaReady': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const eventId = record['eventId'];
      const index = asNamedIndex(record['index']);
      const rawUrl = record['url'];
      // Solo una direccion de pase de este servidor, como `files.mediaReady`.
      const url = typeof rawUrl === 'string' && FILE_MEDIA_URL_PATTERN.test(rawUrl) ? rawUrl : null;
      return terminalId === null || requestId === null || !isNamedEventId(eventId) || index === null
        ? null
        : { type: 'files.namedMediaReady', terminalId, requestId, eventId, index, url };
    }
    case 'files.saved': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const requestId = asNonEmptyString(record['requestId']);
      const savedPath = asNonEmptyString(record['path']);
      const outcome = asLiteral(record['outcome'], FILE_SAVE_OUTCOMES);
      const preview = record['preview'] === null ? null : parseFilePreview(record['preview']);
      if (terminalId === null || requestId === null || savedPath === null || outcome === null) return null;
      // Guardado sin el archivo como quedo no dice nada: el visor no tendria que mostrar.
      if (preview === null && (outcome === 'saved' || record['preview'] !== null)) return null;
      return { type: 'files.saved', terminalId, requestId, path: savedPath, outcome, preview };
    }
    case 'conversation.plans': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const plans = asArrayOf(record['plans'], parseSessionPlan);
      return terminalId === null || plans === null
        ? null
        : { type: 'conversation.plans', terminalId, plans };
    }
    case 'conversation.defaults': {
      const terminalId = asNonEmptyString(record['terminalId']);
      if (terminalId === null) return null;
      return { type: 'conversation.defaults', terminalId, defaults: parseAgentDefaults(record['defaults']) };
    }
    case 'plans.content': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const plan = parsePlanContent(record['plan']);
      return terminalId === null || plan === null
        ? null
        : { type: 'plans.content', terminalId, plan };
    }
    case 'files.results': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const result = parseFileSearchResult(record['result']);
      return terminalId === null || result === null
        ? null
        : { type: 'files.results', terminalId, result };
    }
    case 'notes.list': {
      const notes = asArrayOf(record['notes'], parseNote);
      return notes === null ? null : { type: 'notes.list', notes };
    }
    case 'notes.fileData': {
      const fileId = asNonEmptyString(record['fileId']);
      const name = asString(record['name']);
      const data = record['data'];
      return fileId === null || name === null || (data !== null && typeof data !== 'string')
        ? null : { type: 'notes.fileData', fileId, name, data };
    }
    case 'notes.imageData': {
      const imageId = asNonEmptyString(record['imageId']);
      const mediaType = asString(record['mediaType']);
      if (imageId === null || mediaType === null) return null;
      const data = record['data'];
      return {
        type: 'notes.imageData',
        imageId,
        mediaType,
        data: typeof data === 'string' ? data : null,
      };
    }
    case 'memory.status': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const status = parseMemoryStatus(record['status']);
      return terminalId === null || status === null
        ? null
        : { type: 'memory.status', terminalId, status };
    }
    case 'memory.planned': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const changes = asArrayOf(record['changes'], parseMemoryChange);
      return terminalId === null || changes === null
        ? null
        : withMemoryRequestId<ServerMemoryPlannedMessage>({ type: 'memory.planned', terminalId, changes }, record);
    }
    case 'memory.installed': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const applied = asArrayOf(record['applied'], parseMemoryChange);
      return terminalId === null || applied === null
        ? null
        : withMemoryRequestId<ServerMemoryInstalledMessage>({ type: 'memory.installed', terminalId, applied }, record);
    }
    case 'memory.imported': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const copied = asStringArray(record['copied']);
      const skipped = asStringArray(record['skipped']);
      return terminalId === null || copied === null || skipped === null
        ? null
        : withMemoryRequestId<ServerMemoryImportedMessage>({ type: 'memory.imported', terminalId, copied, skipped }, record);
    }
    case 'memory.content': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const note = parseMemoryNoteContent(record['note']);
      return terminalId === null || note === null
        ? null
        : withMemoryRequestId<ServerMemoryContentMessage>({ type: 'memory.content', terminalId, note }, record);
    }
    case 'vault.status': {
      const status = parseVaultStatus(record['status']);
      return status === null ? null : { type: 'vault.status', status };
    }
    case 'vault.exported': {
      const projectKey = asNonEmptyString(record['projectKey']);
      const sessions = asFiniteNumber(record['sessions']);
      return projectKey === null || sessions === null
        ? null
        : { type: 'vault.exported', projectKey, sessions };
    }
    case 'notes.imported': {
      const sourceId = asNonEmptyString(record['sourceId']);
      const imported = asFiniteNumber(record['imported']);
      const overLimit = asFiniteNumber(record['overLimit']);
      const incomplete = asFiniteNumber(record['incomplete']);
      return sourceId === null || imported === null || overLimit === null || incomplete === null
        ? null
        : { type: 'notes.imported', sourceId, imported, overLimit, incomplete };
    }
    case 'notes.notSent': {
      const noteId = asNonEmptyString(record['noteId']);
      const terminalId = asNonEmptyString(record['terminalId']);
      return noteId === null || terminalId === null ? null : { type: 'notes.notSent', noteId, terminalId };
    }
    case 'location.previewed': {
      const requestId = asNonEmptyString(record['requestId']);
      const preview = parseProjectLocationPreview(record['preview']);
      return requestId === null || preview === null ? null : { type: 'location.previewed', requestId, preview };
    }
    case 'location.applied': {
      const requestId = asNonEmptyString(record['requestId']);
      return requestId === null ? null : { type: 'location.applied', requestId };
    }
    case 'location.removed': {
      const requestId = asNonEmptyString(record['requestId']);
      return requestId === null ? null : { type: 'location.removed', requestId };
    }
    case 'session.continued': {
      const requestId = asNonEmptyString(record['requestId']);
      const terminalId = asNonEmptyString(record['terminalId']);
      const sourceRecord = asRecord(record['source']);
      const sourceAgent = asLiteral(sourceRecord?.['agent'], SESSION_AGENT_IDS);
      const sourceSessionId = asNonEmptyString(sourceRecord?.['sessionId']);
      const sourceTitle = asString(sourceRecord?.['title']);
      const includedTurns = asCount(record['includedTurns']);
      const totalTurns = asCount(record['totalTurns']);
      const delivery = asLiteral(record['delivery'], HANDOFF_DELIVERIES);
      if (
        requestId === null ||
        terminalId === null ||
        sourceAgent === null ||
        sourceSessionId === null ||
        sourceTitle === null ||
        includedTurns === null ||
        totalTurns === null ||
        includedTurns > totalTurns ||
        delivery === null
      ) {
        return null;
      }
      return {
        type: 'session.continued',
        requestId,
        terminalId,
        source: { agent: sourceAgent, sessionId: sourceSessionId, title: sourceTitle },
        includedTurns,
        totalTurns,
        totalTurnsIsMinimum: record['totalTurnsIsMinimum'] === true,
        delivery,
      };
    }
    case 'composer.prefill': {
      const terminalId = asNonEmptyString(record['terminalId']);
      const text = asNonEmptyString(record['text']);
      // Un motivo desconocido invalida el mensaje: el cuadro dice por que llego
      // el texto, y un texto sin motivo no se escribe en el borrador de nadie.
      const reason = asLiteral(record['reason'], COMPOSER_PREFILL_REASONS);
      if (terminalId === null || text === null || reason === null) return null;
      const message: ServerComposerPrefillMessage = { type: 'composer.prefill', terminalId, text, reason };
      // Hito 49: las fichas de texto pegado. Una que no es texto invalida el mensaje: faltaria lo que nombra su marca.
      if (record['pasted'] !== undefined) {
        const pasted = asStringArray(record['pasted']);
        if (pasted === null) return null;
        if (pasted.length > 0) message.pasted = pasted;
      }
      const requestId = asNonEmptyString(record['requestId']);
      if (requestId !== null) message.requestId = requestId;
      return message;
    }
    case 'composer.drafts': {
      // Uno mal formado se descarta solo: no se lleva los de las demas pestanas.
      const drafts = asArrayFiltered(record['drafts'], parseComposerDraftEntry);
      return drafts === null ? null : { type: 'composer.drafts', drafts };
    }
    case 'composer.suggestion': {
      // Hito 53: un texto vacio no es una sugerencia; null dice que ya no hay.
      const terminalId = asNonEmptyString(record['terminalId']);
      if (terminalId === null) return null;
      if (record['text'] === null) return { type: 'composer.suggestion', terminalId, text: null };
      const text = asNonEmptyString(record['text']);
      return text === null ? null : { type: 'composer.suggestion', terminalId, text };
    }
    case 'narrator.state': {
      if (record['narrator'] === null) return { type: 'narrator.state', narrator: null };
      const narrator = parseNarratorHolder(record['narrator']);
      return narrator === null ? null : { type: 'narrator.state', narrator };
    }
    case 'search.progress': {
      const searchId = asNonEmptyString(record['searchId']);
      const progress = parseGlobalSearchProgress(record['progress']);
      return searchId === null || progress === null ? null : { type: 'search.progress', searchId, progress };
    }
    case 'remote.status': {
      const status = parseRemoteAccessStatus(record['status']);
      return status === null ? null : { type: 'remote.status', status };
    }
    case 'settings.status': {
      const settings = parseAppSettingsStatus(record['settings']);
      return settings === null ? null : { type: 'settings.status', settings };
    }
    case 'schedule.list': {
      // Uno mal formado se descarta solo: no se lleva los de las demas conversaciones.
      const messages = asArrayFiltered(record['messages'], parseScheduledMessage);
      return messages === null ? null : { type: 'schedule.list', messages };
    }
    case 'schedule.created': {
      const requestId = asNonEmptyString(record['requestId']);
      const id = asNonEmptyString(record['id']);
      return requestId === null || id === null ? null : { type: 'schedule.created', requestId, id };
    }
    case 'plan.limits': {
      // Filtrada: una CLI que este lado no conoce no se lleva la de las demas.
      const limits = asArrayFiltered(record['limits'], parsePlanLimits);
      return limits === null ? null : { type: 'plan.limits', limits };
    }
    case 'remote.pairing.code': {
      const pairing = parseRemotePairingCode(record['pairing']);
      return pairing === null ? null : { type: 'remote.pairing.code', pairing };
    }
    case 'remote.phone.pairing': {
      const pairing = parseRemotePhonePairing(record['pairing']);
      return pairing === null ? null : { type: 'remote.phone.pairing', pairing };
    }
    case 'search.results': {
      const searchId = asNonEmptyString(record['searchId']);
      const result = parseGlobalSearchResult(record['result']);
      return searchId === null || result === null ? null : { type: 'search.results', searchId, result };
    }
    case 'worktree.inspected': {
      const requestId = asNonEmptyString(record['requestId']);
      const inspection = parseWorktreeInspection(record['inspection']);
      return requestId === null || inspection === null ? null : { type: 'worktree.inspected', requestId, inspection };
    }
    case 'worktree.moved': {
      const requestId = asNonEmptyString(record['requestId']);
      const terminal = parseTerminalDescriptor(record['terminal']);
      return requestId === null || terminal === null ? null : { type: 'worktree.moved', requestId, terminal };
    }
    case 'worktree.rows': {
      const terminalId = asNonEmptyString(record['terminalId']);
      // Filtrada: una fila que este lado no entiende no se lleva a las demas.
      const rows = asArrayFiltered(record['rows'], parseWorktreeRow);
      if (terminalId === null || rows === null) return null;
      const kept = asArrayFiltered(record['kept'], parseWorktreeKeptBranch);
      return kept === null ? { type: 'worktree.rows', terminalId, rows } : { type: 'worktree.rows', terminalId, rows, kept };
    }
    case 'worktree.removePlan': {
      const requestId = asNonEmptyString(record['requestId']);
      const plan = parseWorktreeRemovePlan(record['plan']);
      return requestId === null || plan === null ? null : { type: 'worktree.removePlan', requestId, plan };
    }
    case 'worktree.removed': {
      const requestId = asNonEmptyString(record['requestId']);
      const worktreeId = asNonEmptyString(record['worktreeId']);
      const outcome = parseWorktreeRemoveOutcome(record['outcome']);
      return requestId === null || worktreeId === null || outcome === null
        ? null
        : { type: 'worktree.removed', requestId, worktreeId, outcome };
    }
    case 'worktree.changed':
      return { type: 'worktree.changed' };
    case 'worktree.folders': {
      // Filtrada: un repo que este lado no entiende no se lleva a los demás.
      const repos = asArrayFiltered(record['repos'], parseWorktreeRepoFolders);
      return repos === null ? null : { type: 'worktree.folders', repos };
    }
    case 'worktree.branchChanges': {
      const requestId = asNonEmptyString(record['requestId']);
      const changes = parseWorktreeChanges(record['changes']);
      return requestId === null || changes === null ? null : { type: 'worktree.branchChanges', requestId, changes };
    }
    case 'worktree.branchDiff': {
      const requestId = asNonEmptyString(record['requestId']);
      const worktreeId = asNonEmptyString(record['worktreeId']);
      const diff = parseGitDiff(record['diff']);
      return requestId === null || worktreeId === null || diff === null
        ? null
        : { type: 'worktree.branchDiff', requestId, worktreeId, diff };
    }
    case 'worktree.reviewPlan': {
      const requestId = asNonEmptyString(record['requestId']);
      const plan = parseWorktreeReviewPlan(record['plan']);
      return requestId === null || plan === null ? null : { type: 'worktree.reviewPlan', requestId, plan };
    }
    case 'worktree.integratePlan': {
      const requestId = asNonEmptyString(record['requestId']);
      const plan = parseWorktreeIntegratePlan(record['plan']);
      return requestId === null || plan === null ? null : { type: 'worktree.integratePlan', requestId, plan };
    }
    case 'worktree.integrated': {
      const requestId = asNonEmptyString(record['requestId']);
      const worktreeId = asNonEmptyString(record['worktreeId']);
      const outcome = parseWorktreeIntegrateOutcome(record['outcome']);
      return requestId === null || worktreeId === null || outcome === null
        ? null
        : { type: 'worktree.integrated', requestId, worktreeId, outcome };
    }
    case 'worktree.deleteBranchPlan': {
      const requestId = asNonEmptyString(record['requestId']);
      const plan = parseWorktreeDeleteBranchPlan(record['plan']);
      return requestId === null || plan === null ? null : { type: 'worktree.deleteBranchPlan', requestId, plan };
    }
    case 'worktree.branchDeleted': {
      const requestId = asNonEmptyString(record['requestId']);
      const worktreeId = asNonEmptyString(record['worktreeId']);
      const branch = asNonEmptyString(record['branch']);
      return requestId === null || worktreeId === null || branch === null
        ? null
        : { type: 'worktree.branchDeleted', requestId, worktreeId, branch };
    }
    case 'error': {
      const text = parseServerText(record['text']);
      if (text === null) return null;
      const code = asLiteral(record['code'], SERVER_ERROR_CODES) ?? 'internal';
      const parsed: ServerErrorMessage = { type: 'error', code, text };
      const detail = asString(record['detail']);
      if (detail !== null) parsed.detail = detail;
      const requestId = asNonEmptyString(record['requestId']);
      if (requestId !== null) parsed.requestId = requestId;
      return parsed;
    }
    default:
      return null;
  }
}

/** Serializa con el tipo puesto, para que nadie mande un objeto suelto. */
export function encodeClientMessage(message: ClientMessage): string {
  return JSON.stringify(message);
}

export function encodeServerMessage(message: ServerMessage): string {
  return JSON.stringify(message);
}
