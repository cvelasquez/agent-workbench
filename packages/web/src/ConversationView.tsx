/**
 * La conversacion. Desde el hito 7 es la vista principal, en el centro.
 *
 * Sigue en vivo el JSONL de la pestana activa. Es de solo lectura: lo que se
 * escribe sale por el cuadro de abajo, que le habla a la pty. El archivo es la
 * unica fuente de lo que se ve — si el usuario tecleo directamente en la
 * pestana CLI, aparece igual y por el mismo camino.
 *
 * Decisiones de forma, casi todas del hito 9:
 *
 *  - **Lo del usuario se resalta; lo del asistente no lleva tarjeta.** El
 *    asistente escribe diez veces mas; enmarcar cada respuesta convierte la
 *    lectura en un catalogo de cajas. Lo que hay que encontrar de un vistazo es
 *    *que pedi yo*, y eso son cuatro lineas cada tanto.
 *  - **Un mensaje propio de mas de cuatro lineas se pliega.** Igual que en el
 *    cuadro de escritura y por lo mismo: el pedido importa entero, pero
 *    releerlo completo casi nunca.
 *  - **El razonamiento no aparece.** El archivo guarda la firma y no el texto:
 *    medidos 635 bloques en las 15 sesiones mas recientes, 0 con contenido.
 *    Hasta el hito 11 se marcaba con un "razono antes de responder", que es
 *    justamente lo que el usuario no necesita: quien quiere leer el
 *    razonamiento —para cortar a tiempo un analisis que va por mal camino— lo
 *    tiene en vivo en la pestana CLI, y una etiqueta que solo dice que existio
 *    ocupa lugar sin decir nada. Se descarta al armar las tarjetas.
 *  - **Los resultados de herramienta van dentro de su llamada.** En el archivo
 *    viven en un mensaje de usuario aparte; renderizados tal cual, cada Bash
 *    generaria una tarjeta "de usuario" con un volcado de stdout.
 *  - **Las imagenes se piden al aparecer.** El evento trae la referencia; los
 *    bytes se buscan en el archivo solo cuando hay que dibujarlos.
 */

import { createContext, Fragment, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  splitReplies,
  type AgentId,
  type AgentInfo,
  type AnswerSelection,
  type ContinuedFrom,
  type ConversationEvent,
  type ConversationImageRequestSource,
  type ConversationPart,
  type ConversationQuestionPart,
  type ConversationSubagent,
  type ConversationToolResultPart,
  type ContextWindowSource,
  type PlanLimitWindow,
  type QueuedPrompt,
  type ScheduledMessage,
  type StatusLineState,
  type TerminalActivity,
  type TerminalId,
} from '@agent-workbench/shared';
import { scheduledActionable, scheduledStateText } from './scheduled-ui.js';
import {
  continueButtonTitle,
  discoveringHint,
  noTranscriptText,
  serverClosedRelaunchingText,
  serverClosedRelaunchText,
  waitingBarText,
  type ServerClosedBarState,
} from './agent-ui.js';
import { ContextMeter, type CompactAction } from './ContextMeter.js';
import { PlanMeter } from './PlanMeter.js';
import { threadFontTitle } from './thread-font.js';
import { PULSE_ANIMATION_MS } from './attention-pulse.js';
import {
  arrivedSince,
  isPrepend,
  nearestOwnAbove,
  offerJumpToOwn,
  ownMessageIds,
  ownSeekStep,
  scrollTopAfterPrepend,
  scrollTopForAnchor,
  scrollTopForOwn,
  shouldLoadEarlier,
  staysAtEnd,
  STICK_TO_BOTTOM_PX,
  threadAnchorOf,
  turnActionsShift,
  wheelAsksEarlier,
  type CardSpan,
  type ThreadAnchor,
} from './thread-scroll.js';
import { questionCardLock, type QuestionCardLock, type QuestionCardTab } from './live-question-ui.js';
import {
  mainStatusText,
  mainThreadStatus,
  subagentsText,
  type BusyClock,
  type MainStatus,
  type SubmitReceipt,
} from './thread-status.js';
import type { ThreadFontState } from './useThreadFont.js';
import type { ThreadToolsState } from './useThreadTools.js';
import { nextCompactSearch, threadBarLayout } from './thread-tools.js';
import { useThreadBarFit } from './useThreadBarFit.js';
import { effortShownIds } from './turn-effort.js';
import { matchesThreadSearch } from './thread-search.js';
import { ContinueButton, ContinueIcon } from './ContinueButton.js';
import { MoveBranchIcon } from './BranchIcon.js';
import { pastedLineCount, splitPastedBlocks } from './composer-paste.js';
import { noticeText } from './conversation-notice.js';
import { formatDuration, formatTime } from './i18n/format.js';
import { t } from './i18n/index.js';
import { useLocale } from './i18n/useLocale.js';
import { ImageViewer } from './ImageViewer.js';
import { nextUrl } from './inline-markup.js';
import { Markdown } from './Markdown.js';
import { toolCategory, toolRunSummary } from './tool-categories.js';
import { imageKey } from './queued-images.js';
import { findQuotedEvent, quotableText, quoteToUse } from './reply-quote.js';
import { ThreadQuote } from './ReplyQuote.js';
import type { ConversationFeed } from './useConversation.js';
import type { FileLinks, NamedImage } from './useFileLinks.js';
import { NamedImages } from './NamedImages.js';
import { assignToFirst } from './project-paths.js';
import { isPromptEvent } from './rewind-ui.js';

/**
 * La lupa de la busqueda del hilo: el boton que abre el cuadro, y adentro del
 * cuadro (16-11-2026). Dibujada a mano, como el icono de rama (`BranchIcon.tsx`).
 */
function SearchIcon(): JSX.Element {
  return (
    <svg
      className="archive-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l5 5" />
    </svg>
  );
}

/** true si el final del hilo no esta a la vista. */
function awayFromEndOf(container: HTMLElement): boolean {
  return container.scrollHeight - container.scrollTop - container.clientHeight > STICK_TO_BOTTOM_PX;
}

/** A partir de cuantas lineas se pliega un mensaje propio. */
const FOLD_FROM_LINES = 5;

interface Card {
  event: ConversationEvent;
  /** Partes ya sin los resultados que se dibujan dentro de su llamada. */
  parts: ConversationPart[];
}

/** true si lo elegido en una pregunta es texto escrito y no opciones. */
function isFree(
  selection: AnswerSelection,
): selection is Extract<AnswerSelection, { kind: 'free' }> {
  return !Array.isArray(selection);
}

/** Los nombres de las herramientas de una tarjeta, si es **solo** eso. */
function toolNamesOf(card: Card): string[] | null {
  const names: string[] = [];
  for (const part of card.parts) {
    if (part.kind !== 'tool-call') return null;
    names.push(part.name);
  }
  return names.length > 0 ? names : null;
}

/**
 * Una fila de la conversacion: una tarjeta suelta, o una tanda de acciones.
 *
 * La tanda existe solo si hay **dos o mas** llamadas seguidas de la misma
 * clase. Con una sola, resumir esconderia el nombre de la herramienta sin
 * ahorrar nada.
 */
type Block =
  | { kind: 'card'; card: Card }
  | { kind: 'tools'; id: string; summary: string; at: number; cards: Card[] };

function groupCards(cards: readonly Card[]): Block[] {
  const blocks: Block[] = [];
  let index = 0;

  while (index < cards.length) {
    const card = cards[index];
    if (card === undefined) break;

    const names = toolNamesOf(card);
    const category = names === null ? null : toolCategory(names[0] ?? '');

    // Una tarjeta con herramientas de dos clases distintas no se agrupa: el
    // resumen tendria que mentir sobre una de las dos.
    const uniform =
      names !== null &&
      category !== null &&
      names.every((name) => toolCategory(name).key === category.key);

    if (!uniform || names === null || category === null) {
      blocks.push({ kind: 'card', card });
      index += 1;
      continue;
    }

    const run: Card[] = [card];
    let count = names.length;
    let at = index + 1;
    while (at < cards.length) {
      const next = cards[at];
      if (next === undefined) break;
      const nextNames = toolNamesOf(next);
      if (nextNames === null) break;
      if (!nextNames.every((name) => toolCategory(name).key === category.key)) break;
      run.push(next);
      count += nextNames.length;
      at += 1;
    }

    if (count < 2) {
      blocks.push({ kind: 'card', card });
      index += 1;
      continue;
    }

    blocks.push({
      kind: 'tools',
      id: `tools-${card.event.eventId}`,
      summary: toolRunSummary(category.key, count, names[0] ?? ''),
      at: card.event.at,
      cards: run,
    });
    index = at;
  }

  return blocks;
}

function partText(part: ConversationPart): string {
  switch (part.kind) {
    case 'text':
      return part.text;
    case 'tool-call':
      return `${part.name} ${part.input}`;
    case 'tool-result':
      return part.text;
    case 'question':
      return part.questions
        .map((item) => `${item.question} ${item.options.map((o) => o.label).join(' ')}`)
        .join('\n');
    case 'notice':
      return noticeText(part);
    case 'thinking':
    case 'image':
      return '';
  }
}

function cardText(card: Card, results: Map<string, ConversationToolResultPart>): string {
  const pieces: string[] = [];
  for (const part of card.parts) {
    pieces.push(partText(part));
    if (part.kind === 'tool-call') {
      const result = results.get(part.toolUseId);
      if (result !== undefined) pieces.push(result.text);
    }
  }
  return pieces.join('\n');
}

/** Resalta las coincidencias en texto plano (lo que no pasa por Markdown). */
function highlight(text: string, needle: string): JSX.Element {
  if (needle.length === 0) return <>{text}</>;

  const lower = text.toLowerCase();
  const target = needle.toLowerCase();
  const nodes: JSX.Element[] = [];
  let from = 0;
  let found = lower.indexOf(target);
  let key = 0;

  while (found !== -1) {
    if (found > from) nodes.push(<span key={key++}>{text.slice(from, found)}</span>);
    nodes.push(<mark key={key++}>{text.slice(found, found + needle.length)}</mark>);
    from = found + needle.length;
    found = lower.indexOf(target, from);
  }
  if (from < text.length) nodes.push(<span key={key++}>{text.slice(from)}</span>);

  return <>{nodes}</>;
}

/**
 * Texto plano con sus URLs convertidas en enlaces.
 *
 * Lo que escribe el usuario **no** pasa por el markdown —es texto, no un
 * documento— pero eso dejaba sin abrir justo los enlaces que uno mas pega: el
 * ticket, el PR, la documentacion. En la solapa CLI el clic funcionaba, porque
 * la terminal carga `WebLinksAddon`; en el hilo no pasaba nada.
 *
 * Convierte las URLs y nada mas. Un `**texto**` escrito por el usuario se
 * sigue viendo con sus asteriscos, que es lo correcto: eso lo escribio asi.
 */
function linkify(text: string, needle: string): JSX.Element {
  const nodes: JSX.Element[] = [];
  let rest = text;
  let key = 0;

  while (rest.length > 0) {
    const found = nextUrl(rest);
    if (found === null) {
      nodes.push(<span key={key++}>{highlight(rest, needle)}</span>);
      break;
    }

    if (found.index > 0) {
      nodes.push(<span key={key++}>{highlight(rest.slice(0, found.index), needle)}</span>);
    }
    nodes.push(
      <a key={key++} href={found.href} target="_blank" rel="noreferrer noopener">
        {highlight(found.href, needle)}
      </a>,
    );
    rest = rest.slice(found.index + found.length);
  }

  return <>{nodes}</>;
}

/** En que anda la CLI de la pestana que se esta mirando. */
export type CliPresence = 'live' | 'sleeping' | 'exited';

interface ConversationViewProps {
  view: ConversationFeed;
  /**
   * La pestana cuya conversacion se muestra. El hilo es uno solo para todas, y
   * al cambiar de pestana vuelve a pegarse al final.
   */
  terminalId: TerminalId | null;
  /**
   * Abre el dialogo de volver a antes de ese mensaje (hito 44). Sin el, los
   * mensajes propios no ofrecen "volver aqui": la CLI de la pestana no tiene
   * ese menu, o no esta abierta.
   */
  onRewind?: (eventId: string) => void;
  /** true con el agente trabajando o esperando: "volver aqui" se ve apagado. */
  rewindBlocked?: boolean;
  /**
   * false si la CLI de la pestana no deja contestar sus preguntas desde la
   * tarjeta. La pregunta se sigue leyendo; las opciones quedan apagadas y la
   * tarjeta dice donde responder.
   */
  questionsAnswerable: boolean;
  /** Para el medidor: de donde saca la CLI los tokens, o null si no los publica. */
  contextWindowSource: ContextWindowSource | null;
  /** Para el medidor: el archivo de instrucciones de la CLI. */
  instructionsFile: string | null;
  /** Abre la solapa CLI: es donde se contesta lo que la CLI este esperando. */
  onGoToCli: () => void;
  /**
   * Si la pestana tiene CLI, y si no, por que.
   *
   * `sleeping` es una pestana restaurada: la conversacion se lee entera y no
   * hay ningun proceso. `exited` es la que murio —dos `Ctrl+C` en la solapa
   * CLI, por ejemplo—. Las dos se arreglan igual, abriendo la CLI, pero no
   * dicen lo mismo y por eso no se mezclan.
   */
  cliPresence: CliPresence;
  /**
   * Cuando arranco la CLI de la pestana (epoch ms), o null. Una pregunta de
   * antes la hizo un proceso que ya no esta, y no se contesta (§5.5.3).
   */
  cliLaunchedAt: number | null;
  /** Codigo de salida, para la que murio. */
  exitCode: number | null;
  /** Lanza la CLI de esta pestana, reusando su conversacion. */
  onWakeCli: () => void;
  /** true mientras se espera que el servidor confirme el arranque. */
  waking: boolean;
  /**
   * true si la pestana todavia no sabe su sesion y la gana con el primer
   * mensaje (`discoveringSession`). La vista vacia lo dice.
   */
  discovering?: boolean;
  /**
   * Por que no se puede mandar nada desde el cuadro, o null
   * (`openToolCallNotice`). Se dibuja al pie, donde va la barra de "esperando".
   */
  toolCallNotice?: string | null;
  /**
   * El servidor de la CLI se cerro con la pestana enganchada (hito 29, M2), o
   * null (`serverClosedBarState`). Relanzar es `onWakeCli`.
   */
  serverClosed?: { state: ServerClosedBarState; text: string } | null;
  /**
   * Para el medidor: como esta la status line opcional de la CLI de la pestana,
   * o null si no tiene (hito 27).
   */
  statusLineState?: StatusLineState | null;
  /** Abre el dialogo de la status line desde el medidor. */
  onConfigureStatusLine?: () => void;
  /** El tamano de letra del hilo y como pasar al siguiente (hito 33, §6.22). */
  threadFont?: ThreadFontState;
  /** El boton del narrador (hito 57, §6.40), ya armado; null sin narrador. */
  narratorControl?: JSX.Element | null;
  /**
   * La barra plegable (29-10-2026, `thread-tools.ts`): si se ven sus botones.
   * Ausente: siempre a la vista, sin el boton de plegar.
   */
  threadTools?: ThreadToolsState;
  /** La vista angosta (§6.25): la barra del hilo se arma en lineas (`threadBarLayout`). */
  narrow?: boolean;
  /**
   * Con que CLIs se puede continuar esta conversacion (hito 29,
   * `continueTargets`). Vacia: no hay `↪` al lado del medidor.
   */
  continueTargets?: readonly AgentInfo[];
  /** Por que el `↪` esta apagado, o null (`continueBlockedReason`). */
  continueBlockedReason?: string | null;
  /** Hito 69. Conversacion anterior de la que nacio esta pestana por `↪`. */
  continuedFrom?: ContinuedFrom | null;
  /** Hito 69. Etiqueta legible de la CLI de `continuedFrom`. */
  continuedFromLabel?: string | null;
  /** Hito 69. true en una pestana de solo lectura (rama aparte ya quitada). */
  readOnlyTab?: boolean;
  onContinue?: (target: AgentId) => void;
  /**
   * Hito 54. "Pasar a una rama aparte": abre el diálogo para esta conversación.
   * Ausente: la CLI no lo permite o la carpeta no es de git, y no se dibuja.
   */
  onMoveToBranch?: () => void;
  /**
   * Un texto para el buscador del hilo, pedido desde afuera: el clic en un
   * acierto del buscador global (hito 29). `seq` distingue dos pedidos iguales.
   */
  searchRequest?: { query: string; seq: number } | null;
  /** El pedido ya se aplico: quien lo guarda lo suelta. */
  onSearchRequestApplied?: (seq: number) => void;
  /** Que hace la CLI de la pestana, para la fila de estado (§6.30). */
  activity?: TerminalActivity | null;
  /** El ultimo envio del cuadro de esta pestana, con su acuse (§6.30). */
  receipt?: SubmitReceipt | null;
  /** Cuando trabajo la CLI de esta pestana, o null si no se sabe nada (§6.30). */
  clock?: BusyClock | null;
  /**
   * true si el agente de esa pestana aviso que termino o que espera (§6.20)
   * mientras se miraba otra, y lo olvida. Ausente: ninguna avisa.
   */
  takeNotice?: (terminalId: TerminalId) => boolean;
  /**
   * Los archivos del proyecto que el agente nombro y se pueden abrir desde el
   * hilo (§6.33). null o ausente: las menciones quedan como texto.
   */
  fileLinks?: FileLinks | null;
  /**
   * true si la CLI de la pestana sabe forzar el envio de lo que espera en su
   * cola y esta abierta (hito 45, §6.35). Sin eso la cola se ve, sin boton.
   */
  forceSendAvailable?: boolean;
  /**
   * true si la CLI de la pestana sabe sacar su cola para editarla y esta
   * abierta (§6.35.1). Sin eso, las burbujas en cola no ofrecen Editar.
   */
  queueEditAvailable?: boolean;
  /**
   * true si "Editar" en la burbuja "enviado" vuelve atras con el menu de la CLI
   * (hito 64, Codex, §10.26), y no solo la detiene.
   */
  editSentByRewind?: boolean;
  /** Los limites del plan de la cuenta de la CLI de la pestana (hito 47, §6.37); [] si nada. */
  planWindows?: readonly PlanLimitWindow[];
  /** De esos limites, los de la cuota del modelo que corre (`ModelOption.quotaGroup`); null si hay una sola. */
  planGroup?: string | null;
  /** Como esta la status line que publica esos limites, o null si la CLI no tiene una aparte. */
  planSetupState?: StatusLineState | null;
  /** Abre el dialogo de esa status line desde el medidor del plan. */
  onConfigurePlanLimits?: () => void;
  /** "Compactar" en el medidor de contexto, o null si la CLI no tiene el comando. */
  compactAction?: CompactAction | null;
  /**
   * Los mensajes programados de esta conversacion (hito 51, §6.39), al final del
   * hilo, con o sin CLI abierta: los guarda la app, no la CLI.
   */
  scheduled?: readonly ScheduledMessage[];
  /** Lo saca, y su texto vuelve al cuadro. */
  onCancelScheduled?: (id: string) => void;
  /** Lo manda ya, con las reglas de siempre. */
  onSendScheduledNow?: (id: string) => void;
  /** El nombre de la CLI de la pestana: de quien es un mensaje citado (hito 67, §6.42). */
  agentLabel?: string;
  /** "Responder" en un mensaje del agente: su texto va al cuadro como cita. Sin el, no hay boton. */
  onReply?: (quote: string) => void;
}

/**
 * Los enlaces a archivos del proyecto, para el texto del agente. Va por
 * contexto y no por propiedades: quien lo usa esta tres niveles mas abajo, y
 * pasarlo de mano en mano es tocar cada tarjeta para llegar a un parrafo.
 */
const FileLinksContext = createContext<FileLinks | null>(null);

/**
 * Lo que el recuadro de una cita ("Responder", hito 67, §6.42) necesita del
 * hilo: de quien es el mensaje citado y como ir a el. Por contexto, igual que
 * los enlaces: se dibuja en el hilo, en la cola y en los programados.
 */
interface QuoteHost {
  /** El nombre de la CLI de la pestana. */
  who: string;
  /**
   * Va al mensaje del agente que dice eso, el mas cercano por encima de
   * `beforeId` (o del final, con null). false si no esta cargado.
   */
  goTo: (quote: string, beforeId: string | null) => boolean;
}
const QuoteContext = createContext<QuoteHost | null>(null);

/**
 * Lo seleccionado con el mouse dentro de lo que dijo un mensaje, o null.
 *
 * De una seleccion que abarca mas (otro mensaje, la hora del pie) cuenta solo
 * lo que cae adentro. Se lee de la seleccion y no del rango: solo ella separa
 * los parrafos y deja afuera lo que no se puede seleccionar, como el boton de
 * copiar de un bloque de codigo.
 */
function selectedTextIn(card: HTMLElement | null): string | null {
  const selection = window.getSelection();
  if (card === null || selection === null || selection.isCollapsed || selection.rangeCount === 0) return null;
  const selected = selection.getRangeAt(0).cloneRange();
  const pieces: string[] = [];
  for (const part of card.querySelectorAll<HTMLElement>(':scope > .part-text')) {
    if (!selected.intersectsNode(part)) continue;
    const inside = document.createRange();
    inside.selectNodeContents(part);
    if (selected.compareBoundaryPoints(Range.START_TO_START, inside) > 0) {
      inside.setStart(selected.startContainer, selected.startOffset);
    }
    if (selected.compareBoundaryPoints(Range.END_TO_END, inside) < 0) {
      inside.setEnd(selected.endContainer, selected.endOffset);
    }
    selection.removeAllRanges();
    selection.addRange(inside);
    pieces.push(selection.toString().trim());
  }
  const text = pieces.filter((piece) => piece.length > 0).join('\n\n');
  return text.length === 0 ? null : text;
}

export function ConversationView({
  view,
  terminalId,
  onRewind,
  rewindBlocked = false,
  questionsAnswerable,
  contextWindowSource,
  instructionsFile,
  onGoToCli,
  cliPresence,
  cliLaunchedAt,
  exitCode,
  onWakeCli,
  waking,
  discovering = false,
  toolCallNotice = null,
  serverClosed = null,
  statusLineState = null,
  onConfigureStatusLine,
  threadFont,
  threadTools,
  narrow = false,
  narratorControl = null,
  continueTargets = [],
  continueBlockedReason = null,
  continuedFrom = null,
  continuedFromLabel = null,
  readOnlyTab = false,
  onContinue,
  onMoveToBranch,
  searchRequest = null,
  onSearchRequestApplied,
  activity = null,
  receipt = null,
  clock = null,
  takeNotice,
  fileLinks = null,
  forceSendAvailable = false,
  queueEditAvailable = false,
  editSentByRewind = false,
  planWindows = [],
  planGroup = null,
  planSetupState = null,
  onConfigurePlanLimits,
  compactAction = null,
  scheduled = NO_SCHEDULED,
  onCancelScheduled,
  onSendScheduledNow,
  agentLabel = '',
  onReply,
}: ConversationViewProps): JSX.Element {
  const {
    events,
    usage,
    defaults,
    state,
    waitingFor,
    subagents,
    queue,
    forceSend,
    forcing,
    editQueue,
    editingQueue,
    editSent,
    editingSent,
    hasMore,
    loadingMore,
    loadMore,
    priorEvents,
    priorHasMore,
    loadingPrior,
    loadMorePrior,
    images,
    requestImage,
    answer,
    answered,
    answerFailed,
    liveQuestion,
  } = view;

  const locale = useLocale();
  const [query, setQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const toolsOpen = threadTools?.open ?? true;
  const setToolsOpen = threadTools?.setOpen;
  // La lupa tocada (16-11-2026): el cuadro de busqueda abierto aunque la barra este plegada.
  const [searchOpen, setSearchOpen] = useState(false);
  // En la PC, sin lugar para el cuadro con los botones a la vista: la lupa sola (`nextCompactSearch`).
  const [compact, setCompact] = useState(false);
  const barRef = useRef<HTMLDivElement | null>(null);
  const bar = threadBarLayout({ narrow, compact, toolsOpen, searchOpen });
  // Lo que la fila suelta para caber en su columna (30-11-2026, §6.37).
  useThreadBarFit(barRef, { narrow, searching: bar.searchField && bar.searchClosable });
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const focusSearch = useRef(false);
  /*
    Si el cuadro se va, lo buscado se borra, como al cerrar la busqueda del
    navegador: los aciertos marcados sin el cuadro que los nombra no se entienden.
  */
  const toggleTools = (): void => {
    if (setToolsOpen === undefined) return;
    const next = !toolsOpen;
    if (!threadBarLayout({ narrow, compact, toolsOpen: next, searchOpen }).searchField) setQuery('');
    setToolsOpen(next);
  };
  const openSearch = (): void => {
    focusSearch.current = true;
    setSearchOpen(true);
  };
  const closeSearch = (): void => {
    setSearchOpen(false);
    setQuery('');
  };
  /*
    El cuadro que se abre con la lupa recibe el foco a mano: Android ignora
    `autoFocus` (§6.25). Solo al abrirlo, no cada vez que se dibuja.
  */
  const searchFieldShown = bar.searchField;
  useEffect(() => {
    if (!searchFieldShown || !focusSearch.current) return;
    focusSearch.current = false;
    searchInputRef.current?.focus();
  }, [searchFieldShown]);

  /*
    Sin lugar para el cuadro (16-11-2026): en una columna angosta de la PC, con
    los botones a la vista, se achicaba hasta quedar en la lupa. Se mide despues
    de dibujar y al cambiar el ancho de la fila: el cuadro, o lo que sobra al
    lado de la lupa. Buscando no se mide: el cuadro toma el lugar de los
    medidores, y medir ahi lo haria ir y volver.
  */
  const measuring = !narrow && toolsOpen && !searchOpen;
  const measureCompact = useCallback(() => {
    const element = barRef.current;
    if (element === null) return;
    /*
      Con la fila entera, sin lo que haya soltado para caber (`useThreadBarFit`):
      si el lugar que deja lo soltado contara, el cuadro volveria, la fila dejaria
      de caber y los dos irian y vendrian. El cuadro es lo primero que cede.
    */
    const fitted = element.dataset.fit;
    if (fitted !== undefined) element.dataset.fit = '';
    const widthOf = (selector: string): number =>
      element.querySelector<HTMLElement>(selector)?.getBoundingClientRect().width ?? 0;
    const field = element.querySelector<HTMLElement>('.conversation-search-field');
    /*
      Se mide aca y a `setCompact` le llega el valor, no una funcion que mida
      (29-11-2026). React vuelve a correr esa funcion en dibujados posteriores,
      al rehacer su cola detras de la del ResizeObserver, y ahi el cuadro medido
      ya no estaba en la pagina: 0 px, la lupa. El dibujado siguiente volvia
      al cuadro, y asi hasta que React cortaba el bucle desmontando la app: la
      ventana quedaba en negro al arrastrar el divisor de la columna derecha.
      Se decide con la fila que se midio, no con el estado: sin cuadro, la lupa.
    */
    setCompact(
      nextCompactSearch(field === null, {
        fieldWidth: field === null ? null : field.getBoundingClientRect().width,
        freeWidth: widthOf('.conversation-spacer') + widthOf('.thread-search-button'),
      }),
    );
    if (fitted !== undefined) element.dataset.fit = fitted;
  }, []);
  useLayoutEffect(() => {
    if (measuring) measureCompact();
  });
  useEffect(() => {
    const element = barRef.current;
    if (!measuring || element === null || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measureCompact());
    observer.observe(element);
    return () => observer.disconnect();
  }, [measuring, measureCompact]);
  // Si se queda sin lugar con algo buscado, el cuadro sigue abierto: si no, se iria con su texto.
  useEffect(() => {
    if (compact && query.trim().length > 0) setSearchOpen(true);
  }, [compact, query]);

  /*
    Tambien al montar: si no habia ninguna pestana, la vista nace con la que
    abrio el acierto, y el pedido la estaba esperando. Abre el cuadro: el texto
    buscado tiene que verse.
  */
  useEffect(() => {
    if (searchRequest === null) return;
    setQuery(searchRequest.query);
    setSearchOpen(true);
    onSearchRequestApplied?.(searchRequest.seq);
  }, [searchRequest, onSearchRequestApplied]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const stickToBottom = useRef(true);
  /*
    "Ir al final" (§6.30), como en la CLI: aparece cuando el final no esta a la
    vista —se subio a leer, o se salto a un acierto del buscador— y cuenta lo
    que llego mientras tanto. Es un boton y no un atajo: toda tecla nueva se le
    quita a la CLI o al cuadro (§5.0).
  */
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  const [unseen, setUnseen] = useState(0);

  /*
    Volver a una pestana donde se habia subido a leer (11-10-2026,
    `thread-scroll.ts`). `savedViews` guarda, por pestana, la primera tarjeta
    que se veia al salir; `pendingRestore` es la de la pestana que se acaba de
    elegir, hasta que llega su conversacion. Vive lo que vive la vista: recargar
    la pagina vuelve a abrir todo al final.

    `jumpHint` enciende "Ir al final" al volver, en dos pulsos y con su texto a
    la vista (`attention-pulse.ts`, pedido del usuario el 12-10-2026): avisa que
    el final no esta a la vista sin mover nada. El `title` del boton no se
    puede mostrar a pedido, asi que el texto va en una etiqueta propia.
  */
  const shownTerminal = useRef<TerminalId | null>(terminalId);
  const savedViews = useRef(new Map<TerminalId, ThreadAnchor>());
  const pendingRestore = useRef<ThreadAnchor | null>(null);
  // Por ref: el efecto del cambio de pestana corre solo cuando cambia la pestana.
  const takeNoticeRef = useRef(takeNotice);
  takeNoticeRef.current = takeNotice;
  const [jumpHint, setJumpHint] = useState(false);
  const jumpHintTimer = useRef<number | null>(null);

  /*
    "Ir a tu mensaje anterior" (06-10-2026): la misma flecha hacia arriba,
    encima de "Ir al final", que lleva al mensaje propio mas cercano por encima
    de la vista, con las reglas de `thread-scroll.ts`. `ownSeek` es un clic que
    todavia busca uno en las paginas anteriores.
  */
  const [offerOwn, setOfferOwn] = useState(false);
  const [seekingOwn, setSeekingOwn] = useState(false);
  const ownSeek = useRef<{ pages: number } | null>(null);
  /*
    Un mensaje en cola que la CLI ya escribio en su historial (OpenCode) se
    esconde de su lugar mientras espera: se ve abajo, en la cola (hito 45).
  */
  const queuedEventIds = useMemo(
    () => new Set(queue.flatMap((prompt) => (prompt.eventId === undefined ? [] : [prompt.eventId]))),
    [queue],
  );
  const shownEvents = useMemo(
    () => (queuedEventIds.size === 0 ? events : events.filter((event) => !queuedEventIds.has(event.eventId))),
    [events, queuedEventIds],
  );
  const ownIds = useMemo(() => ownMessageIds(shownEvents), [shownEvents]);

  const buildCards = useCallback((sourceEvents: readonly ConversationEvent[]) => {
    const resultsByTool = new Map<string, ConversationToolResultPart>();
    const callIds = new Set<string>();

    for (const event of sourceEvents) {
      for (const part of event.parts) {
        if (part.kind === 'tool-result') resultsByTool.set(part.toolUseId, part);
        // Una pregunta cuenta como llamada: su resultado se absorbe igual, y
        // ademas es el que dice que ya no espera respuesta.
        else if (part.kind === 'tool-call' || part.kind === 'question') {
          callIds.add(part.toolUseId);
        }
      }
    }

    const built: Card[] = [];
    for (const event of sourceEvents) {
      // Un resultado cuya llamada no esta cargada si se muestra: es preferible
      // una tarjeta suelta a que el dato desaparezca sin decir nada.
      //
      // El razonamiento se descarta aca y no al dibujar, para que un turno que
      // era solo razonamiento no deje una tarjeta vacia con su reloj al pie.
      const parts = event.parts.filter(
        (part) =>
          part.kind !== 'thinking' &&
          !(part.kind === 'tool-result' && callIds.has(part.toolUseId)),
      );
      if (parts.length === 0) continue;
      built.push({ event, parts });
    }

    return { cards: built, results: resultsByTool };
  }, []);

  const { cards, results } = useMemo(() => buildCards(shownEvents), [buildCards, shownEvents]);
  const { cards: priorCards, results: priorResults } = useMemo(
    () => buildCards(priorEvents),
    [buildCards, priorEvents],
  );
  const priorBlocks = useMemo(() => groupCards(priorCards), [priorCards, locale]);

  /*
    Los ids de las tarjetas, en orden, para anclar la vista (`thread-scroll.ts`).
    En un ref: los lee el efecto del cambio de pestana, que corre con el hilo de
    la pestana que se deja todavia dibujado y no tiene por que volver a correr
    cuando llega una tarjeta.
  */
  const cardIdsRef = useRef<string[]>([]);
  cardIdsRef.current = useMemo(() => cards.map((card) => card.event.eventId), [cards]);

  /** Los bordes de una tarjeta menos el de arriba de la vista, o null si no esta dibujada. */
  const spanIn = useCallback((container: HTMLElement) => {
    const viewTop = container.getBoundingClientRect().top;
    return (eventId: string): CardSpan | null => {
      const element = cardRefs.current.get(eventId);
      if (element === undefined) return null;
      const rect = element.getBoundingClientRect();
      // Sin alto no se ve: esta adentro de una tanda plegada.
      if (rect.height <= 0) return null;
      return { top: rect.top - viewTop, bottom: rect.bottom - viewTop };
    };
  }, []);

  /*
    Las tandas de acciones se agrupan aca y no al dibujar: una tanda es una
    fila de la lista, no un adorno de las tarjetas que la componen.
  */
  const blocks = useMemo(() => groupCards(cards), [cards, locale]);
  // El esfuerzo al pie, solo en el primero que lo dice y en el que lo cambia (16-11-2026).
  const effortShown = useMemo(() => effortShownIds(cards.map((card) => card.event)), [cards]);

  // Sin el cuadro a la vista no se marca nada, aunque quede algo escrito.
  const needle = bar.searchField ? query.trim() : '';
  // Lo que se dijo, no las herramientas (`thread-search.ts`): lo mismo que "Buscar en todo".
  const matches = useMemo(() => {
    if (needle.length === 0) return [];
    return cards
      .filter((card) => matchesThreadSearch(card.parts, needle, card.event.role === 'user'))
      .map((card) => card.event.eventId);
  }, [cards, needle, locale]);

  useEffect(() => {
    setMatchIndex(0);
  }, [needle]);

  const activeMatchId = matches[matchIndex] ?? null;
  useEffect(() => {
    if (activeMatchId === null) return;
    cardRefs.current.get(activeMatchId)?.scrollIntoView({ block: 'center' });
  }, [activeMatchId]);

  /*
    Sin la CLI abierta, ninguna tarjeta de pregunta se contesta (24-10-2026,
    §5.5.3): no hay quien reciba las teclas. Es la regla de "Volver aqui" y de
    la tarjeta leida de la pantalla, que solo se dibuja con la CLI viva. Con la
    CLI abierta, tampoco la que hizo un proceso anterior: cada tarjeta lo mira
    con la hora de su pregunta (`questionCardLock`).
  */
  const questionTab = useMemo<QuestionCardTab>(
    () => ({ questionCards: questionsAnswerable, cliOpen: cliPresence === 'live', launchedAt: cliLaunchedAt }),
    [questionsAnswerable, cliPresence, cliLaunchedAt],
  );

  /*
    Otra pestana abre al final, donde quedo su agente.

    El hilo es uno solo para todas las pestanas, y "estaba mirando el final" se
    arrastraba de la anterior: bastaba subir el scroll una vez en cualquiera
    para que desde ahi todas abrieran arriba. Al cambiar, el hilo se vacia —el
    scroll cae a 0— y la conversacion nueva no bajaba, porque la vista creia
    que el usuario estaba leyendo algo de arriba. Va antes del efecto que baja:
    los dos corren en orden.
  */
  useLayoutEffect(() => {
    /*
      Antes de soltar la pestana anterior, donde quedo su vista. En este dibujo
      el hilo todavia es el suyo: la conversacion se vacia recien despues, en
      el efecto de `useConversation`. Si estaba al final no se guarda nada, y
      lo guardado de antes se olvida.

      Salvo que su conversacion no hubiera llegado todavia (`pendingRestore`
      sin usar): ahi el hilo esta vacio y no dice nada de donde estaba. Pasa
      yendo y viniendo rapido entre dos pestanas, y lo guardado se conserva.
    */
    const previous = shownTerminal.current;
    shownTerminal.current = terminalId;
    const container = scrollRef.current;
    if (previous !== null && previous !== terminalId) {
      if (pendingRestore.current === null) {
        const anchor =
          container === null || stickToBottom.current
            ? null
            : threadAnchorOf(cardIdsRef.current, spanIn(container));
        if (anchor === null) savedViews.current.delete(previous);
        else savedViews.current.set(previous, anchor);
      }
      // Lo que aviso mientras se la miraba ya se vio.
      takeNoticeRef.current?.(previous);
    }
    /*
      La pestana cuyo agente termino o pregunto mientras se miraba otra (§6.20)
      abre al final aunque se hubiera subido a leer: lo nuevo esta ahi (pedido
      del usuario, 23-10-2026).
    */
    if (terminalId !== null && previous !== terminalId && takeNoticeRef.current?.(terminalId) === true) {
      savedViews.current.delete(terminalId);
    }
    pendingRestore.current = terminalId === null ? null : (savedViews.current.get(terminalId) ?? null);

    stickToBottom.current = true;
    setAwayFromEnd(false);
    setUnseen(0);
    ownSeek.current = null;
    setSeekingOwn(false);
    setOfferOwn(false);
    setJumpHint(false);
  }, [terminalId, spanIn]);

  /*
    Ir al mensaje que cita una respuesta (hito 67, §6.42). Se busca al hacer
    clic y no antes: es por texto, y casi nunca hace falta. El original queda
    marcado un momento, que en un hilo largo es lo que dice cual es.
  */
  const [quotedId, setQuotedId] = useState<string | null>(null);
  const quotedTimer = useRef<number | null>(null);
  const shownEventsRef = useRef(shownEvents);
  shownEventsRef.current = shownEvents;
  const goToQuoted = useCallback((quote: string, beforeId: string | null): boolean => {
    const container = scrollRef.current;
    const id = findQuotedEvent(shownEventsRef.current, quote, beforeId);
    const card = id === null ? undefined : cardRefs.current.get(id);
    if (container === null || card === undefined) return false;
    stickToBottom.current = false;
    // Uno mas alto que la vista se lee desde arriba; centrado, quedaria por la mitad.
    card.scrollIntoView({ block: card.offsetHeight > container.clientHeight ? 'start' : 'center' });
    setQuotedId(id);
    if (quotedTimer.current !== null) window.clearTimeout(quotedTimer.current);
    quotedTimer.current = window.setTimeout(() => {
      quotedTimer.current = null;
      setQuotedId(null);
    }, QUOTED_MARK_MS);
    return true;
  }, []);
  const quoteHost = useMemo<QuoteHost>(() => ({ who: agentLabel, goTo: goToQuoted }), [agentLabel, goToQuoted]);

  // Los temporizadores son de esta vista: al desmontar no quedan corriendo.
  useEffect(
    () => () => {
      if (jumpHintTimer.current !== null) window.clearTimeout(jumpHintTimer.current);
      if (quotedTimer.current !== null) window.clearTimeout(quotedTimer.current);
    },
    [],
  );

  /** Mide si el final esta a la vista. No toca `stickToBottom`, que es del usuario. */
  const measureEnd = useCallback(() => {
    const container = scrollRef.current;
    if (container === null) return;
    const away = awayFromEndOf(container);
    setAwayFromEnd(away);
    if (!away) setUnseen(0);
  }, []);

  /**
   * El borde de arriba del mensaje propio mas cercano por encima de la vista,
   * menos el de la vista, o null si no hay ninguno cargado ahi.
   */
  const ownTopOf = useCallback(
    (container: HTMLElement): number | null => {
      const viewTop = container.getBoundingClientRect().top;
      const topAt = (index: number): number | null => {
        const id = ownIds[index];
        const element = id === undefined ? undefined : cardRefs.current.get(id);
        return element === undefined ? null : element.getBoundingClientRect().top - viewTop;
      };
      const index = nearestOwnAbove(ownIds.length, topAt);
      return index === null ? null : topAt(index);
    },
    [ownIds],
  );

  /** Mide si se ofrece "Ir a tu mensaje anterior". */
  const measureOwn = useCallback(() => {
    const container = scrollRef.current;
    if (container === null) return;
    setOfferOwn(offerJumpToOwn({ awayFromEnd: awayFromEndOf(container), ownAbove: ownTopOf(container) !== null, hasMore }));
  }, [ownTopOf, hasMore]);

  /*
    Cargar anteriores suma arriba, y la vista se queda donde estaba: a la misma
    distancia del final que antes de llegar la pagina (`thread-scroll.ts`).
    `distanceFromEnd` lo anota el ultimo aviso de scroll o el ultimo dibujo, lo
    que haya pasado despues. Va antes del efecto que baja al final: si el
    usuario estaba ahi, ese gana igual.
  */
  const firstEventId = useRef<string | null>(null);
  const distanceFromEnd = useRef(0);
  const lastScrollTop = useRef(0);
  useLayoutEffect(() => {
    const previousFirst = firstEventId.current;
    const ids = events.map((event) => event.eventId);
    firstEventId.current = ids[0] ?? null;
    const container = scrollRef.current;
    if (container === null || !isPrepend(previousFirst, ids)) return;
    container.scrollTop = scrollTopAfterPrepend(distanceFromEnd.current, container.scrollHeight);
  }, [events]);

  /**
   * Pegado al final solo si el usuario ya estaba ahi.
   *
   * Arrastrarlo hacia abajo mientras lee algo de hace diez mensajes es la forma
   * mas rapida de volver inutil una vista que se actualiza sola.
   */
  useLayoutEffect(() => {
    const container = scrollRef.current;
    /*
      La pestana a la que se vuelve tenia la vista subida: se repone, una sola
      vez, cuando llega su conversacion. Con una busqueda escrita no: ahi manda
      el acierto. Si la tarjeta guardada ya no esta, sigue de largo y baja al
      final, como cualquier pestana.
    */
    const pending = pendingRestore.current;
    if (container !== null && pending !== null && cards.length > 0) {
      pendingRestore.current = null;
      const ids = cardIdsRef.current;
      const top = needle.length > 0 ? null : scrollTopForAnchor(pending, ids, spanIn(container), container.scrollTop);
      if (top !== null) {
        container.scrollTop = top;
        stickToBottom.current = !awayFromEndOf(container);
        if (!stickToBottom.current) {
          setUnseen(arrivedSince(ids, pending.lastId));
          setJumpHint(true);
          if (jumpHintTimer.current !== null) window.clearTimeout(jumpHintTimer.current);
          jumpHintTimer.current = window.setTimeout(() => {
            jumpHintTimer.current = null;
            setJumpHint(false);
          }, PULSE_ANIMATION_MS);
        }
      }
    }
    if (container !== null && stickToBottom.current && needle.length === 0) {
      container.scrollTop = container.scrollHeight;
    }
    // Lo nuevo puede haber empujado el final fuera de la vista sin que nadie desplazara.
    measureEnd();
    // Cualquier cambio de las tarjetas, no solo una mas: la duracion de un turno, una
    // imagen que se le suma a un mensaje o el resultado de una herramienta tambien crecen.
    // La cola va al final: una burbuja nueva baja la vista como un mensaje (hito 45).
    // La pregunta leida de la pantalla tambien (§5.5.4), y un mensaje programado (hito 51).
  }, [cards, queue.length, liveQuestion?.toolUseId, scheduled.length, needle, measureEnd, spanIn]);

  /*
    Lo que crece despues de dibujar, con la vista siguiendo el final
    (23-10-2026, `thread-scroll.ts`): una miniatura que termina de cargar (de
    36 a 180 px) y el hilo que se achica porque crecio el cuadro de escritura o
    la fila de estado. No espera a la proxima tarjeta. Lo que el usuario abre a
    mano, una tanda o un mensaje plegado, no cambia el alto del marco ni carga
    nada: queda donde lo abrio.
  */
  const followEnd = useCallback(() => {
    const container = scrollRef.current;
    if (container === null || !stickToBottom.current || needle.length > 0) return;
    container.scrollTop = container.scrollHeight;
    measureEnd();
  }, [needle, measureEnd]);
  useEffect(() => {
    const container = scrollRef.current;
    if (container === null) return;
    // `load` no burbujea: se escucha en la captura, una vez para todas las imagenes.
    container.addEventListener('load', followEnd, true);
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(followEnd);
    resize?.observe(container);
    return () => {
      container.removeEventListener('load', followEnd, true);
      resize?.disconnect();
    };
  }, [followEnd]);

  /*
    Un clic en "Ir a tu mensaje anterior" sin ningun mensaje propio cargado por
    encima pide paginas anteriores hasta dar con uno (`ownSeekStep`). Corre
    despues de que la pagina sumo arriba y la vista volvio a su sitio, y salta
    desde ahi: lo recien llegado queda todo por encima.
  */
  useLayoutEffect(() => {
    const seek = ownSeek.current;
    const container = scrollRef.current;
    if (seek === null || container === null) return;
    const ownTop = ownTopOf(container);
    const step = ownSeekStep({ found: ownTop !== null, hasMore, loading: loadingMore, pagesRequested: seek.pages });
    if (step === 'wait') return;
    if (step === 'load') {
      seek.pages += 1;
      loadMore();
      return;
    }
    ownSeek.current = null;
    setSeekingOwn(false);
    if (ownTop !== null) {
      stickToBottom.current = false;
      container.scrollTop = scrollTopForOwn(container.scrollTop, ownTop);
    }
  }, [cards, hasMore, loadingMore, seekingOwn, ownTopOf, loadMore]);

  // Lo que llega, o una pagina de arriba, mueve el mensaje propio sin que nadie desplace.
  useLayoutEffect(() => {
    measureOwn();
  }, [cards, measureOwn]);

  /*
    Los botones del mensaje que quedo debajo de una flecha flotante se corren a
    la izquierda lo justo para salir de ahi (13-10-2026, `turnActionsShift`).
    Se busca que mensaje hay debajo de cada flecha, a tres alturas por si cae
    entre dos, y a cada uno se le deja la distancia en una variable de CSS. Va
    por fuera de React —la tarjeta no tiene `style` propio— para no redibujar
    el hilo en cada aviso de scroll.
  */
  const jumpOwnRef = useRef<HTMLButtonElement | null>(null);
  const jumpEndRef = useRef<HTMLButtonElement | null>(null);
  const shiftedTurns = useRef(new Map<HTMLElement, number>());
  const measureActionShift = useCallback(() => {
    const next = new Map<HTMLElement, number>();
    for (const jump of [jumpOwnRef.current, jumpEndRef.current]) {
      if (jump === null) continue;
      const jumpBox = jump.getBoundingClientRect();
      for (const y of [jumpBox.top + 1, (jumpBox.top + jumpBox.bottom) / 2, jumpBox.bottom - 1]) {
        const turn = document
          .elementsFromPoint(jumpBox.left + 1, y)
          .map((hit) => hit.closest<HTMLElement>('.turn'))
          .find((found) => found !== null);
        const actions = turn?.querySelector<HTMLElement>(':scope > .turn-actions') ?? null;
        if (turn === undefined || turn === null || actions === null) continue;
        const shift = turnActionsShift(turn.getBoundingClientRect(), actions.getBoundingClientRect(), jumpBox);
        if (shift > 0) next.set(turn, Math.max(next.get(turn) ?? 0, shift));
      }
    }
    for (const turn of shiftedTurns.current.keys()) {
      if (!next.has(turn)) turn.style.removeProperty('--turn-actions-shift');
    }
    for (const [turn, shift] of next) {
      if (shiftedTurns.current.get(turn) !== shift) turn.style.setProperty('--turn-actions-shift', `${shift}px`);
    }
    shiftedTurns.current = next;
  }, []);

  // Despues de cada dibujo, donde quedo la vista: lo que lea la proxima carga de anteriores.
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (container === null) return;
    distanceFromEnd.current = container.scrollHeight - container.scrollTop;
    lastScrollTop.current = container.scrollTop;
    // Y que mensaje quedo debajo de una flecha: aparecen, se van, y el hilo se mueve solo.
    measureActionShift();
  });

  /*
    Pedir la pagina anterior al subir (0.5.0). Una sola vez por cada "primero"
    cargado: si la pagina no sumo nada, el siguiente aviso de scroll no vuelve a
    pedir lo mismo. El boton sigue pidiendo sin esta guarda, como siempre.
  */
  const requestedBefore = useRef<string | null>(null);
  const requestEarlier = useCallback(() => {
    const first = events[0]?.eventId ?? null;
    if (first === null || requestedBefore.current === first) return;
    requestedBefore.current = first;
    loadMore();
  }, [events, loadMore]);

  /*
    Lo que llega mientras la vista no sigue al final: se subio a leer, o hay una
    busqueda. Solo lo que se agrega al final: "cargar anteriores" suma arriba y
    no es nuevo.
  */
  const lastCardId = useRef<string | null>(null);
  useEffect(() => {
    const lastId = cards[cards.length - 1]?.event.eventId ?? null;
    const previousId = lastCardId.current;
    lastCardId.current = lastId;
    if (previousId === null || lastId === previousId) return;
    if (stickToBottom.current && needle.length === 0) return;
    const index = cards.findIndex((card) => card.event.eventId === previousId);
    if (index !== -1) setUnseen((count) => count + (cards.length - 1 - index));
    // Cambiar la busqueda no agrega nada: el ultimo es el mismo y sale arriba.
  }, [cards, needle]);

  const onScroll = useCallback(() => {
    const container = scrollRef.current;
    if (container === null) return;
    // Solo subir suelta el final: el navegador corre la vista solo cuando algo crece arriba.
    stickToBottom.current = staysAtEnd({
      wasAtEnd: stickToBottom.current,
      distanceFromEnd: container.scrollHeight - container.scrollTop - container.clientHeight,
      scrollTop: container.scrollTop,
      previousScrollTop: lastScrollTop.current,
    });
    measureEnd();
    measureOwn();
    measureActionShift();
    const earlier = shouldLoadEarlier({
      scrollTop: container.scrollTop,
      previousScrollTop: lastScrollTop.current,
      clientHeight: container.clientHeight,
      hasMore,
      loading: loadingMore,
      searching: needle.length > 0,
    });
    lastScrollTop.current = container.scrollTop;
    distanceFromEnd.current = container.scrollHeight - container.scrollTop;
    if (earlier) requestEarlier();
  }, [measureEnd, measureOwn, measureActionShift, hasMore, loadingMore, requestEarlier, needle]);

  // La rueda hacia arriba ya pegada al borde no produce `scroll` (`wheelAsksEarlier`).
  const onWheel = useCallback(
    (event: { deltaY: number }) => {
      const container = scrollRef.current;
      if (container === null || !hasMore || loadingMore || needle.length > 0) return;
      if (wheelAsksEarlier(event.deltaY, container.scrollTop, container.clientHeight)) requestEarlier();
    },
    [hasMore, loadingMore, requestEarlier, needle],
  );

  const jumpToEnd = useCallback(() => {
    const container = scrollRef.current;
    if (container === null) return;
    container.scrollTop = container.scrollHeight;
    stickToBottom.current = true;
    setAwayFromEnd(false);
    setUnseen(0);
    // Bajar al final deja sin efecto una busqueda del mensaje propio en camino.
    ownSeek.current = null;
    setSeekingOwn(false);
    setOfferOwn(false);
  }, []);

  const jumpToOwn = useCallback(() => {
    const container = scrollRef.current;
    if (container === null) return;
    const ownTop = ownTopOf(container);
    if (ownTop !== null) {
      stickToBottom.current = false;
      container.scrollTop = scrollTopForOwn(container.scrollTop, ownTop);
      return;
    }
    // Ninguno cargado por encima: lo busca el efecto, pagina por pagina.
    if (ownSeek.current !== null) return;
    ownSeek.current = { pages: 0 };
    setSeekingOwn(true);
  }, [ownTopOf]);

  const registerCard = useCallback((eventId: string, element: HTMLElement | null) => {
    if (element === null) cardRefs.current.delete(eventId);
    else cardRefs.current.set(eventId, element);
  }, []);

  const copyCard = useCallback(
    (card: Card) => {
      const text = cardText(card, results);
      void navigator.clipboard
        .writeText(text)
        .then(() => {
          setCopiedId(card.event.eventId);
          window.setTimeout(() => setCopiedId(null), 1_200);
        })
        .catch(() => setCopiedId(null));
    },
    [results, locale],
  );

  const stepMatch = (offset: number): void => {
    if (matches.length === 0) return;
    setMatchIndex((current) => (current + offset + matches.length) % matches.length);
  };

  /*
    "CLI", "Rama", la letra y el narrador: lo que se pliega. En el escritorio el
    envoltorio no es una caja y quedan en la fila como siempre; en la vista
    angosta son la segunda linea, alineados a la izquierda (16-11-2026).
  */
  const toolButtons = !bar.toolButtons ? null : (
    <div className="thread-tool-buttons">
      {/*
        Continuar con otra CLI (hito 29), con la CLI y la sesion de esta
        pestana. Solo con otra instalada; apagado mientras la sesion todavia
        no esta en el historial. El icono de intercambio y "CLI"; lo que hace
        lo dice el titulo, y el lector de pantalla lo lee entero.
      */}
      {onContinue !== undefined && (
        <ContinueButton
          targets={continueTargets}
          className="icon-button conversation-continue"
          text={
            <>
              <ContinueIcon />
              <span>{t('thread.continueCli')}</span>
            </>
          }
          label={continueButtonTitle()}
          blockedReason={continueBlockedReason}
          onPick={onContinue}
        />
      )}
      {/*
        Pasar esta conversacion a una rama aparte (hito 54), al lado de
        "CLI": las dos llevan la conversacion a otro lado. El icono de rama
        con flecha y "Rama"; lo que hace lo dice el titulo.
      */}
      {onMoveToBranch !== undefined && (
        <button
          className="icon-button conversation-continue"
          onClick={onMoveToBranch}
          title={t('worktree.move.title')}
          aria-label={t('worktree.move.title')}
        >
          <MoveBranchIcon />
          <span>{t('thread.moveBranch')}</span>
        </button>
      )}
      {/*
        Tres tamanos de letra, y un boton que los rota (hito 33). Va aca y no
        en la cabecera de la app porque solo cambia el hilo.
      */}
      {threadFont !== undefined && (
        <button
          className="icon-button thread-font-button"
          onClick={threadFont.cycle}
          title={threadFontTitle(threadFont.size)}
          aria-label={threadFontTitle(threadFont.size)}
        >
          <span aria-hidden="true">
            a<span className="thread-font-big">A</span>
          </span>
        </button>
      )}
      {/*
        El narrador (hito 57, §6.40): lee en voz alta los mensajes del agente
        de esta pestana. Con los demas botones de la barra; callarlo desde
        otra pestana es el parlante de la barra de pestanas.
      */}
      {narratorControl}
    </div>
  );

  return (
    <FileLinksContext.Provider value={fileLinks}>
    <QuoteContext.Provider value={quoteHost}>
    <div className="conversation-pane">
      <div ref={barRef} className={`conversation-search${toolsOpen ? '' : ' thread-tools-closed'}`}>
        {/*
          Plegar la barra (29-10-2026), como la cinta de opciones de un
          procesador de texto. Desde el 16-11-2026 la flecha y la lupa son dos
          botones: la flecha muestra los botones de la barra, y la lupa abre el
          cuadro de busqueda (`threadBarLayout`, `thread-tools.ts`).
        */}
        {threadTools !== undefined && (
          <button
            className="icon-button thread-tools-toggle"
            onClick={toggleTools}
            aria-expanded={toolsOpen}
            title={toolsOpen ? t('thread.tools.hide') : t('thread.tools.show')}
            aria-label={toolsOpen ? t('thread.tools.hide') : t('thread.tools.show')}
          >
            <span className="thread-tools-chevron" aria-hidden="true">
              ▾
            </span>
          </button>
        )}
        {bar.searchField ? (
          <>
            <div className={`conversation-search-field${bar.searchClosable ? ' conversation-search-field-closable' : ''}`}>
              {/* La lupa va adentro del cuadro: dice para que es sin ocupar un boton. */}
              <span className="conversation-search-icon" aria-hidden="true">
                <SearchIcon />
              </span>
              <input
                ref={searchInputRef}
                className="conversation-search-input"
                type="search"
                placeholder={t('thread.search.placeholder')}
                aria-label={t('thread.search.placeholder')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') stepMatch(event.shiftKey ? -1 : 1);
                  // Esc cierra el cuadro que abrio la lupa, como el buscador del navegador.
                  if (event.key === 'Escape' && bar.searchClosable) closeSearch();
                  event.stopPropagation();
                }}
                spellCheck={false}
              />
            </div>
            {needle.length > 0 && (
              <>
                <span className="conversation-matches">
                  {matches.length === 0 ? t('thread.search.none') : `${matchIndex + 1}/${matches.length}`}
                </span>
                <button
                  className="icon-button"
                  onClick={() => stepMatch(-1)}
                  disabled={matches.length === 0}
                  title={t('thread.search.previous')}
                >
                  ↑
                </button>
                <button
                  className="icon-button"
                  onClick={() => stepMatch(1)}
                  disabled={matches.length === 0}
                  title={t('thread.search.next')}
                >
                  ↓
                </button>
              </>
            )}
            {bar.searchClosable && (
              <button
                className="icon-button thread-search-close"
                onClick={closeSearch}
                title={t('thread.search.close')}
                aria-label={t('thread.search.close')}
              >
                ×
              </button>
            )}
          </>
        ) : (
          <button
            className="icon-button thread-search-button"
            onClick={openSearch}
            title={t('thread.search.placeholder')}
            aria-label={t('thread.search.placeholder')}
          >
            <SearchIcon />
          </button>
        )}
        <span className="conversation-spacer" />
        {!narrow && toolButtons}
        {/*
          Los limites del plan de la cuenta (hito 47), antes del de contexto:
          el de contexto queda en su lugar de siempre, al borde, con "Compactar"
          en el lugar de su palabra. En el escritorio el envoltorio no existe
          para el layout. En la vista angosta (16-11-2026) lleva solo el de
          contexto, en la primera linea; el del plan baja a su linea con la barra
          desplegada. Lo que suelta la fila si no cabe, `useThreadBarFit` (§6.37).
        */}
        {(bar.context || bar.plan === 'beside-context') && (
          <div className="thread-meters">
            {bar.plan === 'beside-context' && <PlanMeter windows={planWindows} group={planGroup} setupState={planSetupState} onConfigure={onConfigurePlanLimits} />}
            {bar.context && (
              <ContextMeter
                usage={usage}
                source={contextWindowSource}
                instructionsFile={instructionsFile}
                fallbackWindow={defaults.contextWindow}
                compact
                statusLineState={statusLineState}
                onConfigure={onConfigureStatusLine}
                compactAction={compactAction}
              />
            )}
          </div>
        )}
        {narrow && toolButtons}
        {bar.plan === 'own-line' && (
          <div className="thread-plan-line">
            <PlanMeter windows={planWindows} group={planGroup} setupState={planSetupState} onConfigure={onConfigurePlanLimits} />
          </div>
        )}
      </div>

      <div className="conversation-scroll-frame">
        <div className="conversation-scroll" ref={scrollRef} onScroll={onScroll} onWheel={onWheel}>
          {/* Hito 69: historial de la conversacion anterior al continuar con `↪`. */}
          {continuedFrom !== null && (priorBlocks.length > 0 || loadingPrior) && (
            <div className="conversation-prior">
              {priorHasMore && (
                <button
                  className={`conversation-more${loadingPrior ? ' conversation-more-loading' : ''}`}
                  onClick={loadMorePrior}
                  disabled={loadingPrior}
                  aria-busy={loadingPrior}
                >
                  {loadingPrior && <span className="conversation-more-spinner" aria-hidden="true" />}
                  {loadingPrior ? t('thread.loadingMore') : t('thread.loadEarlier')}
                </button>
              )}
              {priorBlocks.map((block) => {
                if (block.kind === 'card') {
                  return (
                    <MessageBlock
                      key={`prior-${block.card.event.eventId}`}
                      card={block.card}
                      results={priorResults}
                      needle={needle}
                      isMatch={false}
                      isQuoted={false}
                      copied={copiedId === block.card.event.eventId}
                      showEffort={false}
                      images={images}
                      onRequestImage={requestImage}
                      onCopy={() => copyCard(block.card)}
                      onReply={onReply}
                      register={() => undefined}
                      answered={{}}
                      answerFailed={{}}
                      questionTab={{ questionCards: false, cliOpen: false, launchedAt: null }}
                      onAnswer={() => undefined}
                    />
                  );
                }
                return (
                  <ToolGroup key={`prior-${block.id}`} summary={block.summary} at={block.at}>
                    {block.cards.map((card) => (
                      <MessageBlock
                        key={`prior-${card.event.eventId}`}
                        card={card}
                        results={priorResults}
                        needle={needle}
                        isMatch={false}
                        isQuoted={false}
                        copied={copiedId === card.event.eventId}
                        showEffort={false}
                        images={images}
                        onRequestImage={requestImage}
                        onCopy={() => copyCard(card)}
                        register={() => undefined}
                        answered={{}}
                        answerFailed={{}}
                        questionTab={{ questionCards: false, cliOpen: false, launchedAt: null }}
                        onAnswer={() => undefined}
                      />
                    ))}
                  </ToolGroup>
                );
              })}
              <div className="conversation-prior-divider" role="separator">
                <span>
                  {continuedFrom.branch != null && continuedFrom.branch.length > 0
                    ? t('thread.prior.dividerBranch', {
                        agent: continuedFromLabel ?? continuedFrom.agent,
                        branch: continuedFrom.branch,
                      })
                    : t('thread.prior.divider', {
                        agent: continuedFromLabel ?? continuedFrom.agent,
                      })}
                </span>
              </div>
            </div>
          )}

          {/*
            Desde la 0.5.0 la pagina anterior se pide sola al subir, y esto es
            sobre todo el aviso de que esta llegando. El boton queda para el
            teclado y para una conversacion corta, que no tiene por donde subir.
          */}
          {hasMore && (
            <button
              className={`conversation-more${loadingMore ? ' conversation-more-loading' : ''}`}
              onClick={loadMore}
              disabled={loadingMore}
              aria-busy={loadingMore}
            >
              {loadingMore && <span className="conversation-more-spinner" aria-hidden="true" />}
              {loadingMore ? t('thread.loadingMore') : t('thread.loadEarlier')}
            </button>
          )}

          {cards.length === 0 && priorBlocks.length === 0 && (
            <p className="conversation-empty">
              {state === 'unavailable'
                ? t('thread.empty.unavailable')
                : state === 'no-transcript'
                  ? noTranscriptText()
                  : state === 'waiting'
                    ? t('thread.empty.waiting')
                    : t('thread.empty.noMessages')}
              {/*
                Una CLI que pone el id ella misma: la pestana todavia no tiene
                sesion y por eso tampoco esta en la barra lateral. Se dice debajo
                del texto de siempre, sin estado nuevo: para el usuario es la misma
                espera.
              */}
              {state === 'waiting' && discovering && (
                <>
                  <br />
                  {discoveringHint()}
                </>
              )}
            </p>
          )}

          {blocks.map((block) => {
            if (block.kind === 'card') {
              return (
                <MessageBlock
                  key={block.card.event.eventId}
                  card={block.card}
                  results={results}
                  needle={needle}
                  isMatch={block.card.event.eventId === activeMatchId}
                  isQuoted={block.card.event.eventId === quotedId}
                  copied={copiedId === block.card.event.eventId}
                  showEffort={effortShown.has(block.card.event.eventId)}
                  images={images}
                  onRequestImage={requestImage}
                  onCopy={() => copyCard(block.card)}
                  onReply={onReply}
                  onRewind={onRewind}
                  rewindBlocked={rewindBlocked}
                  register={registerCard}
                  answered={answered}
                  answerFailed={answerFailed}
                  questionTab={questionTab}
                  onAnswer={answer}
                />
              );
            }

            // Una tanda es de herramientas solas: la busqueda no mira adentro
            // (`thread-search.ts`), asi que nunca se abre por ella.
            return (
              <ToolGroup key={block.id} summary={block.summary} at={block.at}>
                {block.cards.map((card) => (
                  <MessageBlock
                    key={card.event.eventId}
                    card={card}
                    results={results}
                    needle={needle}
                    isMatch={card.event.eventId === activeMatchId}
                    copied={copiedId === card.event.eventId}
                    showEffort={effortShown.has(card.event.eventId)}
                    images={images}
                    onRequestImage={requestImage}
                    onCopy={() => copyCard(card)}
                    onRewind={onRewind}
                    rewindBlocked={rewindBlocked}
                    register={registerCard}
                    answered={answered}
                    answerFailed={answerFailed}
                    questionTab={questionTab}
                    onAnswer={answer}
                  />
                ))}
              </ToolGroup>
            );
          })}

          {/*
            La pregunta que la CLI tiene abierta, leida de su pantalla (§5.5.4):
            la CLI no la escribe en su historial hasta que se contesta. Es la
            misma tarjeta de siempre, al final; al contestarla la CLI la escribe
            y aparece en su lugar, como respondida.
          */}
          {cliPresence === 'live' && liveQuestion !== null && (
            <article className="turn turn-assistant turn-live-question">
              <QuestionCard
                part={liveQuestion}
                answeredAt={answered[liveQuestion.toolUseId] ?? null}
                failure={answerFailed[liveQuestion.toolUseId] ?? null}
                lock={questionCardLock(questionTab, null)}
                onAnswer={answer}
                needle={needle}
              />
            </article>
          )}

          {/*
            Los mensajes que esperan en la cola de la CLI (hito 45, §6.35), al
            final, hasta que la CLI los entrega; y antes, lo mandado con la CLI
            libre hasta que el agente empieza (§6.35.2). Sin CLI no queda
            ninguno: vivian en su proceso.
          */}
          {cliPresence === 'live' && queue.length > 0 && (
            <QueuedPrompts
              queue={queue}
              canForce={forceSendAvailable && queue.some((prompt) => prompt.sent !== true && prompt.forced !== true)}
              forceBlocked={waitingFor !== null}
              forcing={forcing}
              onForce={forceSend}
              // Lo forzado ya se le esta pasando al agente: no queda nada que sacar.
              canEdit={queueEditAvailable && queue.every((prompt) => prompt.sent === true || prompt.forced !== true)}
              editing={editingQueue}
              onEdit={editQueue}
              editingSent={editingSent}
              onEditSent={(prompt) => editSent(editSentByRewind ? (prompt.eventId ?? null) : null)}
              images={images}
              onRequestImage={requestImage}
            />
          )}

          {/*
            Los mensajes programados de esta conversacion (hito 51, §6.39), despues
            de todo: todavia no se mandaron. Con o sin CLI: los guarda la app.
          */}
          {scheduled.length > 0 && (
            <ScheduledPrompts messages={scheduled} onCancel={onCancelScheduled} onSendNow={onSendScheduledNow} />
          )}
        </div>
        {awayFromEnd && (offerOwn || seekingOwn) && (
          <button
            ref={jumpOwnRef}
            className={`conversation-jump conversation-jump-own${seekingOwn ? ' is-seeking' : ''}`}
            onClick={jumpToOwn}
            disabled={seekingOwn}
            aria-busy={seekingOwn}
            title={t('thread.jumpToOwn')}
            aria-label={t('thread.jumpToOwn')}
          >
            <span aria-hidden="true">↑</span>
          </button>
        )}
        {awayFromEnd && (
          <button
            ref={jumpEndRef}
            className={`conversation-jump${unseen > 0 ? ' has-unseen' : ''}${jumpHint ? ' is-hinting' : ''}`}
            onClick={jumpToEnd}
            title={unseen > 0 ? t('thread.jumpToEndNew', { count: unseen }) : t('thread.jumpToEnd')}
            aria-label={unseen > 0 ? t('thread.jumpToEndNew', { count: unseen }) : t('thread.jumpToEnd')}
          >
            <span aria-hidden="true">↓</span>
            {unseen > 0 && <span className="conversation-jump-count">{unseen > 99 ? '99+' : unseen}</span>}
            {jumpHint && (
              <span className="conversation-jump-tip" aria-hidden="true">
                {unseen > 0 ? t('thread.jumpToEndNew', { count: unseen }) : t('thread.jumpToEnd')}
              </span>
            )}
          </button>
        )}
      </div>

      <ThreadStatusBar
        live={cliPresence === 'live' && serverClosed === null}
        activity={activity}
        waitingFor={waitingFor}
        receipt={receipt}
        events={events}
        clock={clock}
        subagents={subagents}
      />

      {readOnlyTab ? (
        <div className="conversation-wake conversation-readonly" role="status">
          <span className="conversation-wake-dot" aria-hidden="true" />
          <span>{t('thread.readOnly.removedBranch')}</span>
          {onContinue !== undefined && continueTargets.length > 0 && (
            <ContinueButton
              targets={continueTargets}
              className="primary-button primary-button-small"
              text={t('thread.readOnly.continue')}
              title={t('thread.readOnly.continueTitle')}
              onPick={onContinue}
            />
          )}
        </div>
      ) : serverClosed !== null && (serverClosed.state === 'relaunching' || cliPresence === 'live') ? (
        <ServerClosedBar text={serverClosed.text} relaunching={serverClosed.state === 'relaunching'} onRelaunch={onWakeCli} />
      ) : cliPresence === 'live' ? (
        waitingFor === null && toolCallNotice !== null ? (
          <ToolCallBar notice={toolCallNotice} onGoToCli={onGoToCli} />
        ) : (
          <WaitingBar
            waitingFor={waitingFor}
            questionsAnswerable={questionsAnswerable}
            liveQuestion={liveQuestion !== null}
            onGoToCli={onGoToCli}
          />
        )
      ) : (
        <WakeBar presence={cliPresence} exitCode={exitCode} waking={waking} onWake={onWakeCli} />
      )}
    </div>
    </QuoteContext.Provider>
    </FileLinksContext.Provider>
  );
}

/** Cuanto queda marcado el mensaje original de una cita: lo que dura `turn-quoted` en `styles.css`. */
const QUOTED_MARK_MS = 1_800;

/** Cada cuanto se redibuja la fila de estado mientras cuenta tiempo. */
const STATUS_TICK_MS = 1_000;

/**
 * La fila de estado, entre el hilo y las barras de abajo (§6.30): si lo que se
 * mando llego a la CLI, si esta trabajando, y que subagentes siguen andando.
 *
 * Va fuera del desplazamiento, como la barra de "esperando": se ve aunque uno
 * haya subido a leer. Cuenta el tiempo con su propio reloj, para que el hilo
 * entero no se redibuje cada segundo.
 */
function ThreadStatusBar({
  live,
  activity,
  waitingFor,
  receipt,
  events,
  clock,
  subagents,
}: {
  live: boolean;
  activity: TerminalActivity | null;
  waitingFor: string | null;
  receipt: SubmitReceipt | null;
  events: readonly ConversationEvent[];
  clock: BusyClock | null;
  subagents: readonly ConversationSubagent[];
}): JSX.Element | null {
  const [, setTick] = useState(0);
  // La hora se lee en cada dibujo: el reloj de abajo solo obliga a dibujar.
  const now = Date.now();
  const main = mainThreadStatus({ live, activity, waitingFor, receipt, events, clock, now });
  // Sin CLI no queda ninguno: murieron con ella.
  const running = live ? subagents : [];
  const visible = main !== null || running.length > 0;

  useEffect(() => {
    if (!visible) return;
    const timer = window.setInterval(() => setTick((tick) => tick + 1), STATUS_TICK_MS);
    return () => window.clearInterval(timer);
  }, [visible]);

  if (!visible) return null;
  return (
    <div className="thread-status">
      {main !== null && (
        <div className={`thread-status-row thread-status-${main.kind}`}>
          <StatusMark kind={main.kind} />
          <span className="thread-status-text">{mainStatusText(main, now)}</span>
        </div>
      )}
      {running.length > 0 && (
        <div className="thread-status-row thread-status-subagents">
          <span className="tab-working thread-status-subagent-mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="thread-status-text">{subagentsText(running, now)}</span>
        </div>
      )}
    </div>
  );
}

/** La marca de la fila: puntos que laten si algo avanza, un tilde si llego. */
function StatusMark({ kind }: { kind: MainStatus['kind'] }): JSX.Element {
  if (kind === 'working') {
    return (
      <span className="tab-working" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
    );
  }
  if (kind === 'sending') return <span className="thread-status-sending-dot" aria-hidden="true" />;
  return (
    <span className="thread-status-check" aria-hidden="true">
      ✓
    </span>
  );
}

/**
 * La pestana no tiene CLI, y aca esta el boton para abrirla.
 *
 * Va en el mismo sitio que la barra de "esperando una respuesta" —entre el hilo
 * y el cuadro de escritura— porque contesta la misma pregunta: por que no puedo
 * escribir, y que hago al respecto.
 *
 * Son dos situaciones distintas con la misma salida. Una pestana **dormida** es
 * lo que devuelve arrancar la aplicacion: la conversacion esta entera y se lee,
 * pero no hay ningun proceso, porque restaurar seis pestanas no tiene por que
 * lanzar seis CLI. Una **terminada** ya corrio y murio, casi siempre con dos
 * `Ctrl+C` en la solapa CLI. Decirle "dormida" a la segunda seria mentir sobre
 * lo que acaba de pasar.
 */
function WakeBar({
  presence,
  exitCode,
  waking,
  onWake,
}: {
  presence: CliPresence;
  exitCode: number | null;
  waking: boolean;
  onWake: () => void;
}): JSX.Element {
  const text =
    presence === 'sleeping'
      ? t('thread.wake.sleeping')
      : exitCode === null
        ? t('thread.wake.exited')
        : t('thread.wake.exitedWithCode', { code: exitCode });

  return (
    <div className="conversation-waiting conversation-wake" role="status">
      <span className="conversation-wake-dot" aria-hidden="true" />
      <span>{text}</span>
      <button className="primary-button primary-button-small" onClick={onWake} disabled={waking}>
        {waking ? t('thread.wake.opening') : t('thread.wake.open')}
      </button>
    </div>
  );
}

/**
 * El servidor de la CLI se cerro y la pestana quedo enganchada a nada (hito 29,
 * M2).
 *
 * Mismo sitio que la barra de abrir la CLI, porque contesta lo mismo: por que
 * no puedo escribir y que hago. Medido con OpenCode: el TUI no termina cuando
 * muere su `serve`, asi que sin esto la pestana se veia viva y no decia nada.
 * Relanzar termina ese TUI, relanza el servidor y vuelve a enganchar la sesion;
 * mientras tanto la barra se queda, aunque en el medio la CLI vieja salga.
 */
function ServerClosedBar({
  text,
  relaunching,
  onRelaunch,
}: {
  text: string;
  relaunching: boolean;
  onRelaunch: () => void;
}): JSX.Element {
  return (
    <div className="conversation-waiting conversation-wake" role="status">
      <span className="conversation-wake-dot" aria-hidden="true" />
      <span>{text}</span>
      <button className="primary-button primary-button-small" onClick={onRelaunch} disabled={relaunching}>
        {relaunching ? serverClosedRelaunchingText() : serverClosedRelaunchText()}
      </button>
    </div>
  );
}

/**
 * La CLI esta esperando una respuesta.
 *
 * Va al pie, entre el hilo y el cuadro de escritura, porque es ahi donde uno
 * mira cuando esta esperando que pase algo.
 *
 * **No dibuja los botones de un permiso, y no es por falta de ganas.** Lo que
 * llega es que la CLI espera y de que clase; el contenido —que herramienta
 * pidio permiso, con que opciones— no esta en ningun archivo mientras el
 * dialogo esta abierto. Un boton "Permitir" que en realidad manda una tecla a
 * ciegas a un menu que no vimos es peor que un cartel que dice donde esta el
 * menu de verdad. La pregunta de eleccion si se dibuja desde el 23-10-2026: se
 * lee de la pantalla y se relee antes de contestar (§5.5.4).
 */
function WaitingBar({
  waitingFor,
  questionsAnswerable,
  liveQuestion,
  onGoToCli,
}: {
  waitingFor: string | null;
  questionsAnswerable: boolean;
  /** true si el hilo muestra la pregunta abierta, leida de la pantalla. */
  liveQuestion: boolean;
  onGoToCli: () => void;
}): JSX.Element | null {
  if (waitingFor === null) return null;

  // Las etiquetas que se traducen son las que dicen algo accionable. El resto
  // se agrupa: que espera se sabe, de que se trata no. Una pregunta que se
  // contesta desde el hilo lo dice (hito 29, B6), y la leida de la pantalla tambien.
  const text = liveQuestion && questionsAnswerable ? t('agent.waiting.question') : waitingBarText(waitingFor, questionsAnswerable);

  return (
    <div className="conversation-waiting" role="status">
      <span className="conversation-waiting-dot" aria-hidden="true" />
      <span>{text}</span>
      <button className="link-button" onClick={onGoToCli}>
        {t('thread.goToCli')}
      </button>
    </div>
  );
}

/**
 * La CLI puede estar esperando una aprobacion, pero no lo publica.
 *
 * Mismo sitio y misma forma que la barra de "esperando": contesta la misma
 * pregunta —por que no puedo escribir— y la salida es la misma, la solapa CLI.
 * La diferencia es que aca no se sabe que espera algo; se sabe que hay una
 * herramienta sin resultado, y por eso el texto dice "puede". Enviar queda
 * apagado mientras tanto: un mensaje llegaria como teclas a ese menu.
 */
function ToolCallBar({
  notice,
  onGoToCli,
}: {
  notice: string;
  onGoToCli: () => void;
}): JSX.Element {
  return (
    <div className="conversation-waiting" role="status">
      <span className="conversation-waiting-dot" aria-hidden="true" />
      <span>{notice}</span>
      <button className="link-button" onClick={onGoToCli}>
        {t('thread.goToCli')}
      </button>
    </div>
  );
}

interface MessageBlockProps {
  card: Card;
  /** Si el pie dice el esfuerzo: solo cuando cambia (`effortShownIds`). */
  showEffort: boolean;
  results: Map<string, ConversationToolResultPart>;
  needle: string;
  isMatch: boolean;
  /** true un momento, despues de llegar desde una cita (§6.42). */
  isQuoted?: boolean;
  copied: boolean;
  images: Record<string, string | null>;
  onRequestImage: (eventId: string, index: number, source: ConversationImageRequestSource) => void;
  onCopy: () => void;
  /** "Responder" (§6.42). Solo lo lleva un mensaje del agente que dijo algo. */
  onReply?: (quote: string) => void;
  /** Sin el no hay "volver aqui". */
  onRewind?: (eventId: string) => void;
  rewindBlocked?: boolean;
  register: (eventId: string, element: HTMLElement | null) => void;
  /** Respuestas mandadas desde aca y todavia sin confirmar por el archivo. */
  answered: Record<string, AnswerSelection[]>;
  /** Respuestas que se dieron por perdidas, con el motivo. */
  answerFailed: Record<string, string>;
  /** Lo que decide si sus preguntas se contestan desde aca (`questionCardLock`). */
  questionTab: QuestionCardTab;
  onAnswer: (toolUseId: string, selections: AnswerSelection[]) => void;
}

function MessageBlock({
  card,
  showEffort,
  results,
  needle,
  isMatch,
  isQuoted = false,
  copied,
  images,
  onRequestImage,
  onCopy,
  onReply,
  onRewind,
  rewindBlocked = false,
  register,
  answered,
  answerFailed,
  questionTab,
  onAnswer,
}: MessageBlockProps): JSX.Element {
  const { event } = card;
  const mine = event.role === 'user';
  const cardRef = useRef<HTMLElement | null>(null);
  const fileLinks = useContext(FileLinksContext);
  // Las imagenes y los videos que nombra (§6.33.1), con la primera parte de texto que los nombra.
  const shownImages = mine ? NO_NAMED_IMAGES : (fileLinks?.imagesOf(event.eventId) ?? NO_NAMED_IMAGES);
  const namedImages = namedImagesByPart(card.parts, shownImages, fileLinks);
  // Lo que se cita al responder: lo que dijo, no las herramientas de su tarjeta (Antigravity y Pi las traen).
  const quotable = mine || onReply === undefined ? null : quotableText(card.parts);
  // Con la hora de este mensaje: la pregunta de un proceso anterior de la CLI ya no espera (§5.5.3).
  const questionLock = questionCardLock(questionTab, event.at);

  /*
    Una pregunta esta contestada si su `tool_result` ya llego al archivo —lo
    que cubre haber contestado en la solapa CLI— o si se contesto desde aca
    hace un momento. Las dos fuentes hacen falta: la primera es la verdad pero
    tarda, la segunda es inmediata pero solo sabe de los clics propios.
  */
  const answeredFor = (part: ConversationQuestionPart): AnswerSelection[] | null => {
    const own = answered[part.toolUseId];
    if (own !== undefined) return own;
    // Contestada desde la terminal: se sabe que ya no espera, pero no que se
    // eligio. Una lista vacia cierra la tarjeta sin marcar ninguna opcion,
    // que es exactamente lo que se sabe.
    return results.has(part.toolUseId) ? [] : null;
  };

  return (
    <article
      ref={(element) => {
        cardRef.current = element;
        register(event.eventId, element);
      }}
      className={`turn turn-${event.role}${isMatch ? ' turn-match' : ''}${isQuoted ? ' turn-quoted' : ''}`}
    >
      {/*
        Las acciones aparecen al pasar el mouse, y solo los mensajes propios
        llevan "volver aqui": el rewind se pide sobre *un punto de la
        conversacion*, y ese punto siempre es algo que pedi yo.
      */}
      <div className="turn-actions">
        <button className="icon-button" onClick={onCopy} title={t('thread.copyMessage')}>
          {copied ? '✓' : '⧉'}
        </button>
        {mine && onRewind !== undefined && isPromptEvent(event) && (
          <button
            className="icon-button"
            onClick={() => onRewind(event.eventId)}
            disabled={rewindBlocked}
            title={rewindBlocked ? t('thread.rewindBusy') : t('thread.rewind')}
          >
            ↩
          </button>
        )}
      </div>

      {card.parts.map((part, index) => (
        <PartView
          key={index}
          part={part}
          eventId={event.eventId}
          mine={mine}
          result={part.kind === 'tool-call' ? (results.get(part.toolUseId) ?? null) : null}
          needle={needle}
          images={images}
          onRequestImage={onRequestImage}
          answeredAt={part.kind === 'question' ? answeredFor(part) : null}
          failure={part.kind === 'question' ? (answerFailed[part.toolUseId] ?? null) : null}
          questionLock={questionLock}
          onAnswer={onAnswer}
          namedImages={namedImages?.[index] ?? NO_NAMED_IMAGES}
        />
      ))}

      <TurnFooter
        event={event}
        mine={mine}
        showEffort={showEffort}
        onReply={
          quotable === null || onReply === undefined
            ? undefined
            : () => onReply(quoteToUse(quotable, selectedTextIn(cardRef.current)))
        }
      />
    </article>
  );
}

/**
 * Los mensajes que esperan en la cola de la CLI (hito 45, §6.35), al final del
 * hilo.
 *
 * Cada uno se ve como un mensaje propio atenuado, con "En cola", hasta que la
 * CLI lo entrega y aparece donde el agente lo leyo. No son tarjetas del hilo:
 * no se buscan, no se copian ni se vuelve a ellos. Debajo va un solo boton,
 * para todos: las CLIs entregan juntos los que esperan. Es para cuando el
 * agente va por mal camino; en lo demas, conviene dejar que la CLI elija el
 * momento, y por eso el boton es discreto.
 *
 * Antes, con "enviado", lo mandado con la CLI libre (§6.35.2): no espera en
 * ninguna cola, asi que ni se fuerza ni sale con la cola. Se va cuando el
 * agente empieza, y hasta entonces su "Editar" lo devuelve al cuadro.
 */
function QueuedPrompts({
  queue,
  canForce,
  forceBlocked,
  forcing,
  onForce,
  canEdit,
  editing,
  onEdit,
  editingSent,
  onEditSent,
  images,
  onRequestImage,
}: {
  queue: readonly QueuedPrompt[];
  canForce: boolean;
  /** true si la CLI espera una respuesta: las teclas caerian en ese dialogo. */
  forceBlocked: boolean;
  forcing: boolean;
  onForce: () => void;
  /** Editar en cada burbuja (§6.35.1): saca toda la cola, porque la CLI no saca una sola. */
  canEdit: boolean;
  editing: boolean;
  onEdit: () => void;
  /** Editar en una burbuja "enviado" (§6.35.2): Detener, que la devuelve al cuadro. */
  editingSent: boolean;
  onEditSent: (prompt: QueuedPrompt) => void;
  /** La cache de imagenes del hilo: las de la burbuja se piden por el id del mensaje (`queued`). */
  images: Record<string, string | null>;
  onRequestImage: (eventId: string, index: number, source: ConversationImageRequestSource) => void;
}): JSX.Element {
  const stateOf = (prompt: QueuedPrompt): { label: string; title: string } =>
    prompt.sent === true
      ? { label: t('thread.queue.sent'), title: t('thread.queue.sentTitle') }
      : prompt.forced === true
        ? { label: t('thread.queue.forced'), title: t('thread.queue.forcedTitle') }
        : { label: t('thread.queue.label'), title: t('thread.queue.labelTitle') };
  return (
    <div className="queued-prompts">
      {queue.map((prompt) => (
        <article key={prompt.id} className={`turn turn-user turn-pending${prompt.forced === true ? ' turn-pending-forced' : ''}`}>
          {prompt.text.length > 0 && <OwnText text={prompt.text} truncated={prompt.truncated} needle="" eventId={null} />}
          {/* Las miniaturas, como en el hilo; los bytes se piden por el id del mensaje (§6.35). */}
          {prompt.images > 0 && (
            <div className="turn-pending-images">
              {Array.from({ length: prompt.images }, (_, index) => (
                <ConversationImage
                  key={index}
                  eventId={prompt.id}
                  index={index}
                  source="queued"
                  src={images[imageKey(prompt.id, index, 'queued')]}
                  onRequest={onRequestImage}
                />
              ))}
            </div>
          )}
          <div className="turn-meta">
            <span className="turn-who">{t('thread.turn.you')}</span>
            {prompt.at > 0 && <span>{formatTime(prompt.at)}</span>}
            <span className="turn-pending-state" title={stateOf(prompt).title}>
              {stateOf(prompt).label}
            </span>
            {prompt.sent === true && prompt.editable === true && (
              <button
                className="queued-edit"
                onClick={() => onEditSent(prompt)}
                disabled={editingSent || forceBlocked}
                aria-busy={editingSent}
                title={forceBlocked ? t('thread.queue.forceBlocked') : t('thread.queue.editSentTitle')}
              >
                {editingSent ? t('thread.queue.editing') : t('thread.queue.edit')}
              </button>
            )}
            {prompt.sent !== true && canEdit && (
              <button
                className="queued-edit"
                onClick={onEdit}
                disabled={editing || forcing || forceBlocked}
                aria-busy={editing}
                title={
                  forceBlocked
                    ? t('thread.queue.forceBlocked')
                    : t('thread.queue.editTitle', { count: queue.filter((each) => each.sent !== true).length })
                }
              >
                {editing ? t('thread.queue.editing') : t('thread.queue.edit')}
              </button>
            )}
          </div>
        </article>
      ))}
      {canForce && (
        <div className="queued-prompts-actions">
          <button
            className="queued-force"
            onClick={onForce}
            disabled={forcing || forceBlocked || editing}
            aria-busy={forcing}
            title={forceBlocked ? t('thread.queue.forceBlocked') : t('thread.queue.forceSendTitle')}
          >
            {forcing ? t('thread.queue.forcing') : t('thread.queue.forceSend')}
          </button>
        </div>
      )}
    </div>
  );
}

/** Sin mensajes programados: una sola lista vacia, para que el efecto del final no corra por nada. */
const NO_SCHEDULED: readonly ScheduledMessage[] = [];

/** Cada cuanto se rehace "en 3d 2h": lo que falta no puede quedar quieto. */
const SCHEDULED_CLOCK_MS = 30_000;

/**
 * Los mensajes programados de la conversacion (hito 51, §6.39), al final del
 * hilo, como los que estan en cola: un mensaje propio atenuado, con su hora y
 * en que esta. Dos botones: mandarlo ya (con las reglas de siempre: si el
 * agente trabaja, espera) y cancelarlo, que devuelve el texto al cuadro.
 */
function ScheduledPrompts({
  messages,
  onCancel,
  onSendNow,
}: {
  messages: readonly ScheduledMessage[];
  onCancel?: (id: string) => void;
  onSendNow?: (id: string) => void;
}): JSX.Element {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), SCHEDULED_CLOCK_MS);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="scheduled-prompts">
      {messages.map((message) => {
        const failed = message.state === 'failed';
        const actionable = scheduledActionable(message);
        return (
          <article
            key={message.id}
            className={`turn turn-user turn-pending turn-scheduled${failed ? ' turn-scheduled-failed' : ''}`}
          >
            <OwnText text={message.text} truncated={false} needle="" eventId={null} />
            <div className="turn-meta">
              <span className="turn-who">{t('thread.turn.you')}</span>
              <span className={`turn-scheduled-state${failed ? ' is-failed' : ''}`} role={failed ? 'alert' : undefined}>
                {scheduledStateText(message, now)}
              </span>
              <span className="turn-scheduled-actions">
                {onSendNow !== undefined && message.state !== 'paused' && (
                  <button
                    className="queued-edit"
                    onClick={() => onSendNow(message.id)}
                    disabled={!actionable}
                    title={t('scheduled.thread.sendNowTitle')}
                  >
                    {t('scheduled.thread.sendNow')}
                  </button>
                )}
                {onCancel !== undefined && (
                  <button
                    className="queued-edit"
                    onClick={() => onCancel(message.id)}
                    disabled={!actionable}
                    title={t('scheduled.thread.cancelTitle')}
                  >
                    {t('scheduled.thread.cancel')}
                  </button>
                )}
              </span>
            </div>
          </article>
        );
      })}
    </div>
  );
}

/**
 * Una tanda de acciones, plegada en una linea.
 *
 * Lo que resume no se pierde: adentro estan las mismas tarjetas de siempre,
 * con su entrada y su resultado. Lo que cambia es que quince llamadas seguidas
 * dejan de ocupar quince filas con quince relojes para ocupar una que dice
 * cuantas fueron y de que clase.
 *
 * Se abre sola cuando la busqueda encontro algo adentro, y solo entonces:
 * abrirlas todas al escribir en el buscador devolveria la pantalla que esto
 * viene a evitar.
 */
function ToolGroup({
  summary,
  at,
  children,
}: {
  summary: string;
  at: number;
  children: React.ReactNode;
}): JSX.Element {
  const time = at > 0 ? formatTime(at) : '';
  return (
    <details className="tool-group">
      <summary className="tool-group-summary">
        <span className="tool-group-chevron" aria-hidden="true">
          ▸
        </span>
        <span className="tool-group-count">{summary}</span>
        {time.length > 0 && <span className="tool-group-time">{time}</span>}
      </summary>
      <div className="tool-group-body">{children}</div>
    </details>
  );
}

/**
 * Hora, duracion y esfuerzo. Todo sale del archivo; nada se deduce.
 *
 * En un mensaje del agente, tambien "Responder" (hito 67, §6.42). Va aca y no
 * con copiar, arriba a la derecha: se decide al terminar de leer, y en uno largo
 * la esquina de arriba ya no esta a la vista.
 */
function TurnFooter({
  event,
  mine,
  showEffort,
  onReply,
}: {
  event: ConversationEvent;
  mine: boolean;
  showEffort: boolean;
  onReply?: () => void;
}): JSX.Element {
  const time = event.at > 0 ? formatTime(event.at) : '';
  const bits: string[] = [];
  // La duracion sale de la propia CLI (`system/turn_duration`), no de restar
  // marcas de tiempo: esa resta incluye lo que el usuario tardo en escribir lo
  // siguiente.
  if (event.durationMs !== null) bits.push(formatDuration(event.durationMs));
  if (showEffort && event.effort !== null) bits.push(t('thread.turn.effort', { effort: event.effort }));

  return (
    <div className="turn-meta">
      {mine && <span className="turn-who">{t('thread.turn.you')}</span>}
      {time.length > 0 && <span>{time}</span>}
      {/*
        Un mensaje encolado no arranco un turno: se lo encontro uno que ya
        estaba corriendo. Sin decirlo, el hilo parece afirmar que el agente lo
        leyo y contesto, y no es lo que paso.
      */}
      {event.queued && (
        <span className="turn-queued" title={t('thread.turn.queuedTitle')}>
          {t('thread.turn.queued')}
        </span>
      )}
      {bits.map((bit) => (
        <span key={bit} className="turn-meta-bit">
          {bit}
        </span>
      ))}
      {onReply !== undefined && (
        <button
          className="turn-reply"
          // Apretar un boton suelta lo seleccionado, y es lo que se va a citar.
          onMouseDown={(press) => press.preventDefault()}
          onClick={onReply}
          title={t('thread.replyTitle')}
        >
          <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
            <path
              d="M9.5 5 4 10.5 9.5 16M4 10.5h9.5A6.5 6.5 0 0 1 20 17v2"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {t('thread.reply')}
        </button>
      )}
    </div>
  );
}

interface PartViewProps {
  part: ConversationPart;
  eventId: string;
  mine: boolean;
  result: ConversationToolResultPart | null;
  needle: string;
  images: Record<string, string | null>;
  onRequestImage: (eventId: string, index: number, source: ConversationImageRequestSource) => void;
  /** Lo elegido para esta pregunta, o null si sigue esperando respuesta. */
  answeredAt: AnswerSelection[] | null;
  /** Motivo por el que la respuesta no llego, si no llego. */
  failure: string | null;
  questionLock: QuestionCardLock;
  onAnswer: (toolUseId: string, selections: AnswerSelection[]) => void;
  /** Las imagenes y los videos que nombra el agente y van con esta parte (§6.33.1). */
  namedImages: readonly NamedImage[];
}

/** Ninguna imagen: la misma lista siempre, para no cambiar nada entre dibujos. */
const NO_NAMED_IMAGES: readonly NamedImage[] = [];

/**
 * Que imagenes nombradas van con cada parte de un mensaje (§6.33.1): la primera
 * parte de texto que nombra cada una. Una que ningun texto nombra (no deberia
 * pasar) va al final del ultimo. null si no hay ninguna.
 */
function namedImagesByPart(
  parts: readonly ConversationPart[],
  images: readonly NamedImage[],
  links: FileLinks | null,
): (readonly NamedImage[])[] | null {
  if (images.length === 0 || links === null) return null;
  const groups = parts.map((part) => (part.kind === 'text' ? links.keysIn(part.text) : []));
  const { placed, rest } = assignToFirst(groups, images);
  const lastText = parts.map((part) => part.kind).lastIndexOf('text');
  if (rest.length > 0 && lastText !== -1) placed[lastText] = [...(placed[lastText] ?? []), ...rest];
  return placed;
}

function PartView({
  part,
  eventId,
  mine,
  result,
  needle,
  images,
  onRequestImage,
  answeredAt,
  failure,
  questionLock,
  onAnswer,
  namedImages,
}: PartViewProps): JSX.Element | null {
  const fileLinks = useContext(FileLinksContext);
  switch (part.kind) {
    case 'text':
      // Lo propio va tal cual se escribio —es texto, no un documento— y
      // plegado si es largo, con cada texto pegado en su ficha (hito 35). Lo
      // del asistente se renderiza como markdown.
      return mine ? (
        <OwnText text={part.text} truncated={part.truncated} needle={needle} eventId={eventId} />
      ) : (
        <div className="part-text">
          <Markdown
            text={part.text}
            needle={needle}
            codeLink={fileLinks?.code}
            localLink={fileLinks?.link}
            afterBlocks={
              namedImages.length === 0 || fileLinks === null
                ? undefined
                : (sources) => {
                    // Debajo del primer bloque que nombra cada una; las demas, al final.
                    const { placed, rest } = assignToFirst(
                      sources.map((source) => fileLinks.keysIn(source)),
                      namedImages,
                    );
                    return [...placed, rest].map((group, at) => <NamedImages key={at} images={group} links={fileLinks} />);
                  }
            }
          />
          {part.truncated && <span className="part-truncated"> {t('thread.truncated')}</span>}
        </div>
      );

    case 'image':
      return (
        <ConversationImage
          eventId={eventId}
          index={part.index}
          source={part.source}
          src={images[imageKey(eventId, part.index, part.source)]}
          onRequest={onRequestImage}
        />
      );

    case 'thinking':
      return null;

    /*
      Un aviso no lo escribio nadie: va como una linea aparte, no como texto
      del asistente, para que el hilo no afirme que alguien lo dijo.
    */
    case 'notice':
      return (
        <div className={`turn-notice turn-notice-${part.notice}`}>
          {highlight(noticeText(part), needle)}
        </div>
      );

    case 'question':
      return (
        <QuestionCard
          part={part}
          answeredAt={answeredAt}
          failure={failure}
          lock={questionLock}
          onAnswer={onAnswer}
          needle={needle}
        />
      );

    case 'tool-call': {
      // La lupa no mira las herramientas (`thread-search.ts`): ni se abren ni se resaltan.
      return (
        <details className="tool">
          <summary className="tool-summary">
            <span className="tool-name">{part.name}</span>
            {result !== null && result.isError && <span className="tool-error">{t('thread.tool.error')}</span>}
            {result !== null && result.imageCount > 0 && (
              <span className="tool-images">{t('thread.tool.images', { count: result.imageCount })}</span>
            )}
          </summary>

          <div className="tool-block">
            <span className="tool-label">{t('thread.tool.input')}</span>
            <pre className="tool-pre">
              {part.input}
              {part.truncated && <span className="part-truncated"> {t('thread.truncated')}</span>}
            </pre>
          </div>

          {result !== null && (
            <div className="tool-block">
              <span className="tool-label">{t('thread.tool.result')}</span>
              <pre className={`tool-pre${result.isError ? ' tool-pre-error' : ''}`}>
                {result.text.length > 0
                  ? result.text
                  : result.imageCount > 0
                    ? t('thread.tool.imagesNotSent', { count: result.imageCount })
                    : t('thread.tool.noOutput')}
                {result.truncated && <span className="part-truncated"> {t('thread.truncated')}</span>}
              </pre>
            </div>
          )}
        </details>
      );
    }

    case 'tool-result':
      // Solo llega aca si su llamada no esta cargada (quedo antes del tramo).
      return (
        <div className="tool-block">
          <span className="tool-label">{t('thread.tool.orphanResult')}</span>
          <pre className={`tool-pre${part.isError ? ' tool-pre-error' : ''}`}>
            {highlight(part.text, needle)}
          </pre>
        </div>
      );
  }
}

/**
 * Una pregunta de eleccion, contestable desde el hilo.
 *
 * Es la unica tarjeta de la conversacion que no cuenta algo que ya paso, sino
 * que espera una accion. Antes caia en el render generico de herramienta —el
 * nombre colapsado y el JSON crudo adentro— asi que la pregunta llegaba
 * ilegible y la unica forma de contestar era irse a la solapa CLI.
 *
 * Dos modos, y la diferencia es el numero de clics del caso comun:
 *
 *  - **Una pregunta de opcion unica** —la enorme mayoria— se manda con el
 *    clic. Pedir un "enviar" despues de elegir seria un paso de mas para nada.
 *  - **Varias preguntas, o una de opcion multiple**, acumulan aca y se mandan
 *    juntas. No es capricho: el menu de la CLI solo se puede responder desde el
 *    principio y de corrido (ver `buildAnswerKeys`), asi que la seleccion tiene
 *    que estar completa antes de escribir la primera tecla.
 *
 * Y desde el hito 16, **se puede escribir en vez de elegir**. La CLI ofrece
 * `Type something` al final de cada pregunta, y hasta ahora eso obligaba a irse
 * a la solapa CLI — justo lo que la tarjeta viene a evitar, y para un caso
 * comun: agregar una alternativa que no esta, o explicar por que ninguna
 * sirve. Va como una opcion mas al final de la lista, porque eso es
 * exactamente lo que es para la CLI (§5.5).
 *
 * Una vez respondida deja de aceptar clics. La CLI ya cerro el menu, y un
 * segundo envio escribiria numeros sueltos en el prompt. La excepcion es una
 * respuesta que **no se confirmo**: ahi la tarjeta lo dice y se vuelve a
 * abrir, porque dejarla cerrada seria afirmar que se contesto algo que nadie
 * recibio. Y sin la CLI abierta no acepta clics nunca (24-10-2026, §5.5.3):
 * nadie los recibiria. Tampoco si la hizo una CLI que ya se cerro: la de ahora
 * no tiene ese menu.
 */
function QuestionCard({
  part,
  answeredAt,
  failure,
  lock,
  onAnswer,
  needle,
}: {
  part: ConversationQuestionPart;
  answeredAt: AnswerSelection[] | null;
  failure: string | null;
  /**
   * Por que no se contesta desde aca, o null. La pregunta se sigue leyendo
   * entera; lo que se apaga es mandar teclas: a un menu cuya forma no esta
   * medida (`unsupported`), a una pestana sin CLI (`no-cli`) o a una CLI que
   * no hizo la pregunta (`closed`).
   */
  lock: QuestionCardLock;
  onAnswer: (toolUseId: string, selections: AnswerSelection[]) => void;
  needle: string;
}): JSX.Element {
  const [draft, setDraft] = useState<AnswerSelection[]>(() => part.questions.map(() => []));
  /** Que pregunta tiene el cuadro de texto abierto, si alguna. */
  const [writing, setWriting] = useState<number | null>(null);
  const [text, setText] = useState('');

  const done = answeredAt !== null;
  /** Ni respondida ni contestable: se lee y nada mas. */
  const locked = done || lock !== null;
  const chosen = answeredAt ?? draft;
  const oneShot = part.questions.length === 1 && part.questions[0]?.multiSelect === false;
  const complete = chosen.every((selection) =>
    isFree(selection) ? selection.text.trim().length > 0 : selection.length > 0,
  );

  /** Los indices elegidos, o ninguno si esa pregunta se contesto escribiendo. */
  const indices = (selection: AnswerSelection | undefined): number[] =>
    selection === undefined || isFree(selection) ? [] : selection;

  const toggle = (questionIndex: number, optionIndex: number): void => {
    if (locked) return;
    const question = part.questions[questionIndex];
    if (question === undefined) return;

    if (oneShot) {
      onAnswer(part.toolUseId, [[optionIndex]]);
      return;
    }

    setWriting((current) => (current === questionIndex ? null : current));
    setDraft((current) =>
      current.map((selection, index) => {
        if (index !== questionIndex) return selection;
        const previous = indices(selection);
        if (!question.multiSelect) return [optionIndex];
        return previous.includes(optionIndex)
          ? previous.filter((entry) => entry !== optionIndex)
          : [...previous, optionIndex];
      }),
    );
  };

  /**
   * Guarda lo escrito como respuesta de esa pregunta.
   *
   * Con una sola pregunta de opcion unica se manda en el acto, igual que el
   * clic en una opcion: para la CLI son la misma accion.
   */
  const commitText = (questionIndex: number): void => {
    const clean = text.trim();
    if (clean.length === 0 || locked) return;
    const free: AnswerSelection = { kind: 'free', text: clean };

    if (oneShot) {
      onAnswer(part.toolUseId, [free]);
      return;
    }
    setDraft((current) =>
      current.map((selection, index) => (index === questionIndex ? free : selection)),
    );
    setWriting(null);
    setText('');
  };

  const openWriting = (questionIndex: number): void => {
    if (locked || part.questions[questionIndex]?.allowWriteIn === false) return;
    const current = chosen[questionIndex];
    setText(current !== undefined && isFree(current) ? current.text : '');
    setWriting(questionIndex);
  };

  return (
    <div className={`question${done ? ' question-done' : ''}`}>
      {part.questions.map((question, questionIndex) => {
        const selection = chosen[questionIndex];
        const written = selection !== undefined && isFree(selection) ? selection.text : null;

        return (
          <div key={questionIndex} className="question-item">
            <div className="question-head">
              {question.header.length > 0 && (
                <span className="question-header">{question.header}</span>
              )}
              <span className="question-text">{highlight(question.question, needle)}</span>
              {question.multiSelect && <span className="question-hint">{t('thread.question.multi')}</span>}
            </div>

            <div className="question-options">
              {question.options.map((option, optionIndex) => {
                const picked = indices(selection).includes(optionIndex);
                return (
                  <button
                    key={optionIndex}
                    type="button"
                    className={`question-option${picked ? ' question-option-picked' : ''}`}
                    disabled={locked}
                    onClick={() => toggle(questionIndex, optionIndex)}
                  >
                    <span className="question-option-label">{option.label}</span>
                    {option.description.length > 0 && (
                      <span className="question-option-desc">{option.description}</span>
                    )}
                  </button>
                );
              })}

              {/*
                La respuesta propia, al final y con la misma forma que las
                demas: para la CLI es una opcion mas del menu, la que sigue a
                las reales.
              */}
              {question.allowWriteIn === false ? null : writing === questionIndex && !locked ? (
                <div className="question-write">
                  <textarea
                    className="question-write-input"
                    autoFocus
                    rows={2}
                    value={text}
                    placeholder={t('thread.question.placeholder')}
                    onChange={(event) => setText(event.target.value)}
                    onKeyDown={(event) => {
                      // Enter confirma, Shift+Enter salta de linea: lo mismo
                      // que en el cuadro de escritura, y por lo mismo.
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault();
                        commitText(questionIndex);
                      }
                      if (event.key === 'Escape') setWriting(null);
                      event.stopPropagation();
                    }}
                  />
                  <div className="question-write-actions">
                    <button
                      type="button"
                      className="question-send"
                      disabled={text.trim().length === 0}
                      onClick={() => commitText(questionIndex)}
                    >
                      {oneShot ? t('thread.question.send') : t('thread.question.useText')}
                    </button>
                    <button
                      type="button"
                      className="question-write-cancel"
                      onClick={() => setWriting(null)}
                    >
                      {t('common.cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className={`question-option question-option-write${
                    written !== null ? ' question-option-picked' : ''
                  }`}
                  disabled={locked}
                  onClick={() => openWriting(questionIndex)}
                >
                  <span className="question-option-label">
                    {written !== null ? written : t('thread.question.writeOther')}
                  </span>
                  {written === null && (
                    <span className="question-option-desc">{t('thread.question.writeOtherHint')}</span>
                  )}
                </button>
              )}
            </div>
          </div>
        );
      })}

      <div className="question-foot">
        {/* Con candado, el motivo de un rechazo anterior ya no cuenta: lo que importa es por que no se contesta. */}
        {failure !== null && lock === null && <span className="question-failed">{failure}</span>}
        {done ? (
          <span className="question-sent">{t('thread.question.answered')}</span>
        ) : lock === 'unsupported' ? (
          <span className="question-note">{t('thread.question.answerInCli')}</span>
        ) : lock === 'no-cli' ? (
          <span className="question-note">{t('thread.question.noCli')}</span>
        ) : lock === 'closed' ? (
          <span className="question-note">{t('thread.question.closed')}</span>
        ) : (
          <>
            {!oneShot && (
              <button
                type="button"
                className="question-send"
                disabled={!complete}
                onClick={() => onAnswer(part.toolUseId, draft)}
              >
                {t('thread.question.sendAnswers')}
              </button>
            )}
            <span className="question-note">
              {oneShot ? t('thread.question.pickOne') : t('thread.question.pickEach')}
            </span>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Un mensaje propio: el mensaje del agente que cita en su recuadro (hito 67,
 * §6.42) y lo escrito debajo. Viaja al reves, con la cita al final
 * (`reply-quote.ts`); se dibuja como se lee. Sin cita, como siempre.
 *
 * `eventId` es el del mensaje, para buscar el original por encima de el; null
 * en los que todavia no estan en el hilo (en cola, programados).
 */
function OwnText({
  text,
  truncated,
  needle,
  eventId,
}: {
  text: string;
  truncated: boolean;
  needle: string;
  eventId: string | null;
}): JSX.Element {
  const host = useContext(QuoteContext);
  const replies = splitReplies(text, truncated);
  if (replies.every((reply) => reply.quote === null)) {
    return <WrittenText text={text} truncated={truncated} needle={needle} />;
  }
  return (
    <div className="part-own">
      {replies.map(({ text: written, quote, complete }, index) => (
        <Fragment key={index}>
          {quote !== null && (
            <ThreadQuote
              who={host?.who ?? ''}
              quote={quote}
              complete={complete}
              onOpen={() => host?.goTo(quote, eventId) ?? false}
            />
          )}
          {written.length > 0 && (
            // El recorte del transporte cae en lo ultimo: en la cita, que lo dice ella, o en este texto.
            <WrittenText text={written} truncated={truncated && complete && index === replies.length - 1} needle={needle} />
          )}
        </Fragment>
      ))}
    </div>
  );
}

/**
 * Lo escrito de un mensaje propio, con cada texto pegado desde el cuadro en su
 * ficha (hito 35, §6.24).
 *
 * El cuadro manda cada texto pegado entre su linea de inicio y la de fin, y
 * arriba de lo escrito. Plegado como un texto mas, lo que se veia eran las
 * primeras lineas de lo pegado, y la pregunta quedaba escondida debajo. Aca
 * cada uno es una ficha cerrada con su numero y sus lineas, y lo escrito se ve
 * entero. Un mensaje sin textos pegados se dibuja como siempre.
 */
function WrittenText({ text, truncated, needle }: { text: string; truncated: boolean; needle: string }): JSX.Element {
  const segments = splitPastedBlocks(text, truncated);
  const only = segments.length === 1 ? segments[0] : undefined;
  if (only !== undefined && only.kind === 'text') {
    return <FoldableText text={text} truncated={truncated} needle={needle} />;
  }
  const last = segments.length - 1;
  return (
    <div className="part-own">
      {segments.map((segment, index) =>
        segment.kind === 'text' ? (
          <FoldableText key={index} text={segment.text} truncated={truncated && index === last} needle={needle} />
        ) : (
          <PastedBlock key={index} number={segment.number} text={segment.text} complete={segment.complete} needle={needle} />
        ),
      )}
    </div>
  );
}

/**
 * Un texto pegado dentro de un mensaje propio: cerrado, con su numero y sus
 * lineas. Se abre solo si el buscador encontro algo adentro, como una tanda de
 * acciones (`ToolGroup`).
 */
function PastedBlock({
  number,
  text,
  complete,
  needle,
}: {
  number: number;
  text: string;
  complete: boolean;
  needle: string;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const matched = needle.length > 0 && text.toLowerCase().includes(needle.toLowerCase());
  const shown = open || matched;
  return (
    <div className={`thread-pasted${shown ? ' thread-pasted-open' : ''}`}>
      <button className="thread-pasted-toggle" onClick={() => setOpen((value) => !value)} aria-expanded={shown}>
        <span className="chip-icon">¶</span>
        {t('thread.pasted', { number, count: pastedLineCount(text) })}
        {!complete && <span className="part-truncated"> {t('thread.truncated')}</span>}
        <span className="chip-chevron">{shown ? '▾' : '▸'}</span>
      </button>
      {shown && <div className="thread-pasted-text part-mine">{linkify(text, needle)}</div>}
    </div>
  );
}

/**
 * Texto propio, plegado si pasa de cuatro lineas.
 *
 * Se pliega **la vista**, no el dato: lo que se mando esta entero y se
 * despliega de un clic. Una coincidencia de la busqueda lo abre sola, porque
 * encontrar algo escondido no sirve de nada.
 */
function FoldableText({
  text,
  truncated,
  needle,
}: {
  text: string;
  truncated: boolean;
  needle: string;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const lines = text.split('\n');
  const matched = needle.length > 0 && text.toLowerCase().includes(needle.toLowerCase());
  const foldable = lines.length >= FOLD_FROM_LINES && !matched;
  const visible = foldable && !open ? lines.slice(0, FOLD_FROM_LINES - 1).join('\n') : text;

  return (
    <div className="part-text part-mine">
      {linkify(visible, needle)}
      {truncated && <span className="part-truncated"> {t('thread.truncated')}</span>}
      {foldable && (
        <button className="fold-toggle" onClick={() => setOpen((value) => !value)}>
          {open ? t('thread.fold.less') : t('thread.fold.more', { count: lines.length })}
        </button>
      )}
    </div>
  );
}

/**
 * Miniatura de una imagen del mensaje. Los bytes se piden al aparecer.
 *
 * Sirve para las tres formas en que llega una imagen: pegada en la solapa CLI
 * (`content`), adjuntada por ruta desde el cuadro de escritura (`attachment`),
 * o del cuadro en un mensaje mandado con el agente trabajando (`pasted`). Lo
 * unico que cambia es donde buscarla, y de eso se encarga el servidor; aca
 * `source` solo viaja para pedirla.
 *
 * El clic abre el visor, no agranda en el sitio. Agrandar en el sitio movia la
 * conversacion bajo el cursor en el mismo clic — ver `ImageViewer`.
 */
function ConversationImage({
  eventId,
  index,
  source,
  src,
  onRequest,
}: {
  eventId: string;
  index: number;
  source: ConversationImageRequestSource;
  src: string | null | undefined;
  onRequest: (eventId: string, index: number, source: ConversationImageRequestSource) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (src === undefined) onRequest(eventId, index, source);
  }, [src, eventId, index, source, onRequest]);

  if (src === undefined) {
    return <div className="conversation-image-placeholder">{t('thread.image.loading')}</div>;
  }
  if (src === null) {
    return <div className="conversation-image-placeholder">{t('thread.image.gone')}</div>;
  }

  return (
    <>
      <img
        className="conversation-image"
        src={src}
        alt={t('thread.image.alt')}
        onClick={() => setOpen(true)}
        title={t('thread.image.openTitle')}
      />
      {open && (
        <ImageViewer src={src} caption={t('thread.image.alt')} onClose={() => setOpen(false)} />
      )}
    </>
  );
}
