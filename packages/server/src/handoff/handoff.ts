/**
 * Continuar una conversacion con otra CLI (hito 29).
 *
 * `continueSession` arma todo lo que no es escribir en una pty: busca la sesion
 * en el indice, lee sus eventos, decide el transcript, abre la pestana de la
 * CLI que continua, guarda el archivo y compone el mensaje. El socket lo deja
 * en el cuadro con `composer.prefill`, para que el usuario lo revise y envie.
 *
 * El orden importa, y es el de la especificacion (§6.3): **nada se abre ni se
 * escribe hasta saber que hay algo que continuar**. Una conversacion sin turnos,
 * sin carpeta o que no se puede leer no deja una pestana vacia abierta. Lo unico
 * que se deshace es el ultimo paso que puede fallar despues de abrir: si el
 * transcript no se guarda, la pestana recien abierta se cierra.
 *
 * Tres decisiones que no se ven en el codigo:
 *
 *  - **Fuente** (D15): primero la copia propia, si la tiene y sirve (la que solo
 *    esta en la copia no tiene otra); si no, el seguidor de la CLI de origen.
 *    Las dos dan `ConversationEvent[]` y el transcript no distingue. Cuando la
 *    copia sirve lo decide quien la lee (`VaultService.handoffEvents`).
 *  - **Hasta el principio, con tope** (M5): se pagina hacia atras hasta que no
 *    hay mas o hasta `HANDOFF_MAX_EVENTS`. Pasado el tope no hay pedido inicial
 *    y la cuenta de turnos es un minimo.
 *  - **Entrega editable**: el mensaje siempre queda en el cuadro de la pestana
 *    nueva, incluso con senal de "lista". Cambiar de CLI no lo envia.
 */

import {
  IMPORTED_AGENT_LABELS,
  ServerTextError,
  isAgentId,
  serverText,
  type AgentId,
  type ContinuedFrom,
  type ConversationEvent,
  type ConversationState,
  type ServerErrorCode,
  type ServerSessionContinuedMessage,
  type ServerText,
  type SessionAgentId,
  type SessionId,
  type SessionSummary,
  type TerminalDescriptor,
  type TerminalId,
} from '@agent-workbench/shared';
import type { AgentAdapter, CliLocation, HistorySource } from '../agents/adapter.js';
import { TerminalOpenError } from '../terminal-open-error.js';
import { drainFollower } from '../vault/read-session.js';
import {
  HANDOFF_MAX_EVENTS,
  buildContinuationMessage,
  planTranscript,
  transcriptReferenceFor,
} from './transcript.js';

/** Plazo para entregar un pedido de revision a una CLI con senal de lista. */
export const HANDOFF_DELIVERY_TIMEOUT_MS = 15_000;
/** El titulo de origen en la etiqueta de la pestana nueva, en caracteres. */
export const HANDOFF_LABEL_TITLE_CHARS = 40;
/** De a cuantos eventos se pagina hacia atras. */
const PAGE_EVENTS = 400;

/** Los eventos de una sesion de la copia propia, ya recortados para el transcript. */
export interface ArchivedEvents {
  events: ConversationEvent[];
  /** La cabecera dice "historial parcial" (lo importado sin contenido completo). */
  partial: boolean;
  /** false si la sesion tenia mas eventos que el tope: se quedaron los ultimos. */
  complete: boolean;
}

export interface ArchiveReader {
  /**
   * La sesion de la copia, o null si la copia no la tiene o no conviene leerla
   * de ahi (una nativa cuya copia quedo atras del historial).
   */
  events(agent: SessionAgentId, sessionId: string): Promise<ArchivedEvents | null>;
}

/** Lo que `continueSession` necesita de cada pieza del servidor. Inyectable para el chequeo. */
export interface ContinueDeps {
  registry: {
    open(options: {
      cwd: string;
      agent: AgentId;
      kind: 'agent';
      label: string;
      continuedFrom?: ContinuedFrom | null;
      autoTrust?: boolean;
    }): Promise<TerminalDescriptor>;
  };
  /**
   * Cierra una pestana que abrio la continuacion y no llego a servir: lo mismo
   * que hace el socket con `terminal.close` (hub, git, memoria, pegados).
   */
  closeTab(terminalId: TerminalId): void;
  agents: {
    get(id: AgentId): {
      adapter: Pick<AgentAdapter, 'label' | 'capabilities' | 'input' | 'history'>;
      location: CliLocation | null;
    } | null;
  };
  index: {
    find(agent: SessionAgentId, sessionId: string): SessionSummary | null;
    /**
     * La rama aparte de una carpeta del historial, como la ve la barra (hito
     * 48). Con la de una rama quitada se continua en la carpeta principal.
     */
    linkOf?(cwd: string): { mainCwd: string; worktree: { branch: string; exists: boolean; returnable?: boolean } } | null;
    /**
     * A donde se movio la carpeta de un proyecto en esta PC (hito 56, §13.14), o
     * null si no se movio o su ubicacion esta en pausa. La carpeta que le pasa
     * es la del historial, ya con la rama aparte resuelta a su principal.
     */
    relocationOf?(cwd: string): { cwd: string } | null;
  };
  pasteStore: { saveText(terminalId: string, baseName: 'continuacion', content: string): Promise<{ path: string }> };
  /** La copia propia, o null si no hay (el chequeo, o un servidor sin copia). */
  archive: ArchiveReader | null;
  /** Tope de eventos que se leen de la sesion de origen. Por omision, `HANDOFF_MAX_EVENTS`. */
  maxEvents?: number;
  /**
   * Lo que queda en el cuadro de una conversacion nueva en la carpeta de una
   * rama aparte de la app (§6.38): de que rama es y donde esta la principal,
   * que tiene lo que git ignora. null en cualquier otra carpeta. Ausente, el
   * mensaje de siempre.
   */
  branchText?(cwd: string): Promise<string | null>;
  /**
   * Hito 62. Retoma entera, en la carpeta principal, la conversación de una
   * rama quitada que creó la app en esta PC, con su misma CLI: abre la pestaña
   * y devuelve el aviso para su cuadro. null si esa CLI no sabe pasarla, y
   * entonces sigue el resumen. Lanza con el motivo si la CLI no pudo.
   * Ausente: siempre el resumen.
   */
  returnToMain?(agent: AgentId, sessionId: string): Promise<{ terminal: TerminalDescriptor; text: string } | null>;
}

export type ContinueOutcome =
  | {
      ok: true;
      descriptor: TerminalDescriptor;
      continued: Omit<ServerSessionContinuedMessage, 'type' | 'requestId'>;
      /** El mensaje editable que el socket deja en el cuadro de la CLI nueva. */
      message: string;
    }
  | {
      /** Hito 62: la conversación entera, retomada en la carpeta principal. Sin transcript ni aviso de continuación. */
      ok: true;
      returned: true;
      descriptor: TerminalDescriptor;
      /** El aviso para el agente, que queda en su cuadro sin mandar. */
      message: string;
    }
  | { ok: false; code: ServerErrorCode; text: ServerText; detail?: string };

/**
 * `Continuación: <titulo>`, con el titulo cortado. Es el respaldo: la web manda
 * la suya en su idioma (hito 34, D12), y esta queda para un cliente que no.
 */
export function continuationLabel(title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim();
  const chars = [...clean];
  const cut = chars.length > HANDOFF_LABEL_TITLE_CHARS ? `${chars.slice(0, HANDOFF_LABEL_TITLE_CHARS).join('').trimEnd()}…` : clean;
  return cut.length > 0 ? `Continuación: ${cut}` : 'Continuación';
}

export interface SourceEvents {
  events: ConversationEvent[];
  /** true si la lectura llego al principio de la conversacion. */
  complete: boolean;
  state: ConversationState;
}

/**
 * Los eventos de una sesion por el seguidor de su CLI, hasta el principio o
 * hasta `maxEvents` (M5). null si el origen no se encontro: el seguidor no
 * llego a `live` ni a `no-transcript`. Lanza si el seguidor lanza.
 *
 * Con `wholeRead` el seguidor guarda en memoria hasta `maxEvents`; sin el, su
 * propio tope, y se pagina igual. Los textos salen con los topes de siempre
 * (8 000 / 2 000 / 4 000): el transcript corta mas abajo.
 */
export async function readSourceEvents(
  history: Pick<HistorySource, 'follow' | 'wholeRead'>,
  target: { cwd: string; sessionId: string },
  maxEvents = HANDOFF_MAX_EVENTS,
): Promise<SourceEvents | null> {
  const cap = Math.max(1, Math.floor(maxEvents));
  const follower = history.wholeRead === true ? history.follow(target, { maxEvents: cap }) : history.follow(target);
  await drainFollower(follower);

  const state = follower.getState();
  if (state !== 'live' && state !== 'no-transcript') return null;

  let page = follower.getTail(Math.min(PAGE_EVENTS, cap));
  const events = [...page.events];
  let complete = !page.hasMore;
  while (!complete && events.length < cap) {
    const first = events[0];
    if (first === undefined) break;
    page = follower.getPageBefore(first.eventId, Math.min(PAGE_EVENTS, cap - events.length));
    complete = !page.hasMore;
    if (page.events.length === 0) break;
    events.unshift(...page.events);
  }
  return { events, complete, state };
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Hito 70. Destino de rama aparte para continuar una conversacion cuya CLI no
 * puede mudarla de carpeta (`moveToWorktree: false`, como Antigravity o Pi).
 * `prepare` crea la rama recien despues de leer y planear el transcript, asi un
 * fallo de lectura no deja ninguna rama ni carpeta creada.
 */
export interface ContinueToBranch {
  /** Carpeta prevista de la rama nueva, para la cabecera del transcript. */
  folder: string;
  branch: string;
  mainRoot: string;
  /** Crea la rama y devuelve su carpeta y el texto de mudanza (`movedPrompt`). */
  prepare(): Promise<{ cwd: string; movedText: string }>;
}

/**
 * Arma la continuacion de `request` con `request.target`. Ver el comentario del
 * modulo para el orden y las decisiones.
 */
export async function continueSession(
  deps: ContinueDeps,
  request: {
    agent: SessionAgentId;
    sessionId: string;
    target: AgentId;
    label?: string;
    toBranch?: ContinueToBranch;
    /**
     * Hito 69 (fix 30-12-2026). Al quitar una rama aparte con la casilla
     * marcada, el servicio ya borro la carpeta y sabe adonde vuelve: no depende
     * de que `index.linkOf` ya haya refrescado su cache.
     */
    fromRemovedBranch?: { cwd: string; branch: string };
  },
): Promise<ContinueOutcome> {
  const failed = (text: ServerText, detail?: string): ContinueOutcome => ({
    ok: false,
    code: 'continue-failed',
    text,
    ...(detail !== undefined ? { detail } : {}),
  });

  // 1. La CLI que continua: registrada e instalada.
  const target = deps.agents.get(request.target);
  if (target === null) {
    return { ok: false, code: 'agent-unsupported', text: serverText('agentUnknown'), detail: request.target };
  }
  if (target.location === null) {
    return { ok: false, code: 'cli-not-found', text: serverText('cliNotInstalled', { label: target.adapter.label }) };
  }

  // 2. La sesion, como la lista la barra. Su `cwd` es el de reanudar (M4).
  const summary = deps.index.find(request.agent, request.sessionId);
  // Una sesion recien empezada puede tardar en indexarse (Codex en Windows, §10.10).
  if (summary === null) return failed(serverText('continueNotInHistory'));
  if (summary.cwd.length === 0) return failed(serverText('continueNoFolder'));

  const toBranch = request.toBranch ?? null;
  const fromRemoved = toBranch === null ? (request.fromRemovedBranch ?? null) : null;
  // La de una rama aparte quitada sigue en la carpeta principal: la suya ya no
  // esta, y abrir ahi terminaba en "la carpeta no existe" (20-10-2026).
  const link = deps.index.linkOf?.(summary.cwd) ?? null;
  const branchGone = fromRemoved !== null || (link !== null && !link.worktree.exists);
  const base = fromRemoved !== null ? fromRemoved.cwd : branchGone && link !== null ? link.mainCwd : summary.cwd;
  // Hito 56: y la de un proyecto que se movio de carpeta sigue en la carpeta nueva,
  // tambien la principal de una rama quitada. La del historial queda como esta:
  // de ella sale donde leer la conversacion.
  const relocation = fromRemoved !== null ? null : (deps.index.relocationOf?.(base) ?? null);
  const folder = relocation?.cwd ?? base;
  const moved = fromRemoved ?? (branchGone && link !== null ? { cwd: folder, branch: link.worktree.branch } : null);
  const branchLabel = fromRemoved?.branch ?? link?.worktree.branch ?? null;

  // Hito 62: con la misma CLI, la de una rama quitada que creó la app en esta PC
  // se retoma entera en la principal, si esa CLI sabe pasarla de carpeta. Si no,
  // el resumen de abajo, como antes.
  if (
    toBranch === null &&
    fromRemoved === null &&
    request.agent === request.target &&
    moved !== null &&
    link?.worktree.returnable === true &&
    relocation === null &&
    summary.storage !== 'vault' &&
    deps.returnToMain !== undefined
  ) {
    let back: { terminal: TerminalDescriptor; text: string } | null;
    try {
      back = await deps.returnToMain(request.target, summary.sessionId);
    } catch (error) {
      if (error instanceof TerminalOpenError) {
        return { ok: false, code: error.code, text: error.text, ...(error.detail !== undefined ? { detail: error.detail } : {}) };
      }
      if (error instanceof ServerTextError) return { ok: false, code: 'continue-failed', text: error.text };
      return failed(serverText('continueFailed'), messageOf(error));
    }
    if (back !== null) return { ok: true, returned: true, descriptor: back.terminal, message: back.text };
  }

  // Con la misma CLI, reanudarla es abrir su fila. Salvo la de una rama quitada:
  // su fila la reabre en la rama, y seguirla en la principal no tenia otro camino (23-10-2026).
  // Y salvo la que no se puede reanudar: la de un proyecto movido (su carpeta ya no esta)
  // y la que solo queda en la copia (su CLI ya no la tiene), hito 56.
  // Hito 70: tambien al pasarla a una rama aparte nueva (`toBranch`).
  if (toBranch === null && request.agent === request.target && moved === null && relocation === null && summary.storage !== 'vault') {
    return failed(serverText('continueSameCli'));
  }

  // 3. Los eventos: la copia si sirve, si no el seguidor de la CLI de origen.
  let source: (SourceEvents & { partial: boolean }) | null;
  try {
    source = await readEvents(deps, request.agent, summary);
  } catch (error) {
    return failed(serverText('continueReadFailed'), messageOf(error));
  }
  if (source === null) return failed(serverText('continueHistoryMissing'));

  // 4. El transcript, antes de abrir nada: sin turnos no hay continuacion (H5).
  const sourceLabel = isAgentId(request.agent)
    ? (deps.agents.get(request.agent)?.adapter.label ?? request.agent)
    : IMPORTED_AGENT_LABELS[request.agent];
  const plan = planTranscript({
    header: {
      sourceLabel,
      agent: request.agent,
      cwd: summary.cwd,
      title: summary.title,
      sessionId: summary.sessionId,
      lastAt: summary.updatedAt,
      partial: summary.partial || source.partial,
      ...(moved !== null && toBranch === null ? { movedTo: moved } : {}),
      ...(relocation !== null && toBranch === null ? { relocatedTo: folder } : {}),
      ...(toBranch !== null ? { movedToBranch: { cwd: toBranch.folder, branch: toBranch.branch, mainRoot: toBranch.mainRoot } } : {}),
    },
    events: source.events,
    state: source.state,
    complete: source.complete,
  });
  if (!plan.ok) return failed(plan.text);

  // Hito 70: con el transcript ya armado, se crea la rama aparte. Un fallo aqui
  // no abre ninguna pestana.
  let targetFolder = folder;
  let movedText: string | null = null;
  if (toBranch !== null) {
    try {
      const prepared = await toBranch.prepare();
      targetFolder = prepared.cwd;
      movedText = prepared.movedText;
    } catch (error) {
      if (error instanceof ServerTextError) return failed(error.text);
      return failed(serverText('continueFailed'), messageOf(error));
    }
  }

  // 5. La pestana de la CLI que continua, en la carpeta de la sesion (o la principal / rama nueva).
  let descriptor: TerminalDescriptor;
  try {
    descriptor = await deps.registry.open({
      cwd: targetFolder,
      agent: request.target,
      kind: 'agent',
      label: request.label ?? continuationLabel(summary.title),
      continuedFrom: {
        agent: request.agent,
        sessionId: summary.sessionId,
        title: summary.title,
        ...(branchLabel !== null ? { branch: branchLabel } : {}),
      },
      ...(toBranch !== null ? { autoTrust: true } : {}),
    });
  } catch (error) {
    if (error instanceof TerminalOpenError) {
      return { ok: false, code: error.code, text: error.text, ...(error.detail !== undefined ? { detail: error.detail } : {}) };
    }
    return failed(serverText('continueTabFailed'), messageOf(error));
  }

  // 6. El archivo, en la carpeta de pegados de esa pestana (D17).
  let saved: { path: string };
  try {
    saved = await deps.pasteStore.saveText(descriptor.terminalId, 'continuacion', plan.markdown);
  } catch (error) {
    deps.closeTab(descriptor.terminalId);
    return failed(serverText('continueTranscriptFailed'), messageOf(error));
  }

  // 7. El mensaje, nombrando el archivo como lo lee esa CLI (D18). En la carpeta
  // de una rama de la app empieza con el texto de la rama, como una conversacion
  // nueva con el `+` (02-12-2026, §6.38): la sesion que continua tampoco sabe
  // donde esta lo que git ignora, y el transcript puede no decirlo.
  // Hito 70: al pasar a una rama nueva, `movedText` va despues del transcript
  // (bajo "Additional instructions") para que el agente lea primero que hizo y
  // luego sepa donde esta la principal y que cambios sin commit llevarse.
  const message = buildContinuationMessage({
    sourceLabel,
    includedTurns: plan.includedTurns,
    reference: transcriptReferenceFor(saved.path, target.adapter.input.transcriptReference),
    lastRequest: plan.lastRequest,
    sameCli: request.agent === request.target,
  });
  const branch = movedText === null ? await branchTextOf(deps, descriptor.cwd) : null;
  const fullMessage =
    movedText !== null ? `${message}${movedText}` : branch === null ? message : `${branch}${message}`;

  // 8. Como llega. La entrega en si es del socket.
  return {
    ok: true,
    descriptor,
    message: fullMessage,
    continued: {
      terminalId: descriptor.terminalId,
      source: { agent: request.agent, sessionId: summary.sessionId, title: summary.title },
      includedTurns: plan.includedTurns,
      totalTurns: plan.totalTurns,
      totalTurnsIsMinimum: plan.totalTurnsIsMinimum,
      delivery: 'prefilled',
    },
  };
}

/**
 * El texto de la rama de la carpeta donde se abrio la pestana, o null. Si no
 * se puede saber, null: no es motivo para dejar la pestana sin su mensaje.
 */
async function branchTextOf(deps: ContinueDeps, cwd: string): Promise<string | null> {
  if (deps.branchText === undefined) return null;
  try {
    return await deps.branchText(cwd);
  } catch {
    return null;
  }
}

/**
 * Hito 69. Lee un tramo de la conversacion anterior (`continuedFrom`) para
 * mostrarlo encima del hilo de una pestana continuada. Sin `beforeEventId`
 * devuelve los ultimos `limit` eventos; con el, la pagina inmediatamente anterior.
 */
export async function readPriorEvents(
  deps: Pick<ContinueDeps, 'agents' | 'index' | 'archive' | 'maxEvents'>,
  agent: SessionAgentId,
  sessionId: SessionId,
  beforeEventId: string | undefined,
  limit: number,
): Promise<{ events: ConversationEvent[]; hasMore: boolean; prepend: boolean }> {
  const capped = Math.min(Math.max(1, limit), 500);
  const summary = deps.index.find(agent, sessionId);
  if (summary === null) return { events: [], hasMore: false, prepend: beforeEventId !== undefined };
  let source: (SourceEvents & { partial: boolean }) | null;
  try {
    source = await readEvents(deps, agent, summary);
  } catch {
    return { events: [], hasMore: false, prepend: beforeEventId !== undefined };
  }
  if (source === null || source.events.length === 0) {
    return { events: [], hasMore: false, prepend: beforeEventId !== undefined };
  }
  const all = source.events;
  if (beforeEventId === undefined) {
    const start = Math.max(0, all.length - capped);
    return { events: all.slice(start), hasMore: start > 0, prepend: false };
  }
  const index = all.findIndex((event) => event.eventId === beforeEventId);
  if (index <= 0) return { events: [], hasMore: false, prepend: true };
  const start = Math.max(0, index - capped);
  return { events: all.slice(start, index), hasMore: start > 0, prepend: true };
}

/** La copia si la tiene y sirve; si no, el seguidor de la CLI de origen. null si ninguno la encuentra. */
async function readEvents(
  deps: Pick<ContinueDeps, 'agents' | 'archive' | 'maxEvents'>,
  agent: SessionAgentId,
  summary: SessionSummary,
): Promise<(SourceEvents & { partial: boolean }) | null> {
  const archived = deps.archive === null ? null : await deps.archive.events(agent, summary.sessionId);
  if (archived !== null) {
    return { events: archived.events, complete: archived.complete, state: 'live', partial: archived.partial };
  }
  // Una fuente importada no tiene CLI con que leerla: sin copia no hay nada.
  if (!isAgentId(agent)) return null;
  const registered = deps.agents.get(agent);
  if (registered === null) return null;
  const read = await readSourceEvents(
    registered.adapter.history,
    { cwd: summary.cwd, sessionId: summary.sessionId },
    deps.maxEvents ?? HANDOFF_MAX_EVENTS,
  );
  return read === null ? null : { ...read, partial: false };
}
