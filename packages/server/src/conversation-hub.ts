/**
 * Sigue las conversaciones de las pestanas que alguien esta mirando.
 *
 * Que sesion seguir no se adivina: cada pestana de agente sabe su `sessionId`
 * desde que se lanza, y el adaptador de su CLI sabe donde la escribe (con
 * Claude Code, el UUID de `--session-id` da la ruta del archivo; CLAUDE.md
 * 4.8). El brief proponia observar el directorio y quedarse con el `.jsonl`
 * que apareciera despues del arranque: eso tiene una carrera en cuanto hay dos
 * pestanas del mismo proyecto.
 *
 * Como se lee, que configuracion se aplica antes y el re-apuntado de respaldo
 * son de cada CLI y viven en su seguidor (`history.follow` del adaptador). Aca
 * queda lo comun: la cuenta de suscriptores, el modo de permiso que llevamos
 * nosotros y a quien avisar.
 *
 * El seguimiento se prende por demanda. Si la actividad depende del historial
 * (Codex), sigue vivo mientras exista la pty, aunque nadie mire la pestana.
 */

import { EventEmitter } from 'node:events';
import path from 'node:path';
import {
  EMPTY_CONTEXT_USAGE,
  MAX_QUEUED_PROMPTS,
  askedBeforeLaunch,
  blindToApprovals,
  launchModeFor,
  tabStartsReadOnly,
  sameQuestionItem,
  type AgentId,
  type CodexPermissionState,
  type ContextUsage,
  type ConversationEvent,
  type ConversationQuestionPart,
  type ConversationImageSource,
  type ConversationState,
  type ConversationSubagent,
  type PermissionMode,
  type DocCheckResult,
  type PlanContent,
  type SessionId,
  type QueuedPrompt,
  type SessionPlan,
  type TerminalActivity,
  type TerminalId,
} from '@agent-workbench/shared';
import type {
  AgentAdapter,
  AgentStatus,
  LoadedImage,
  PartsUpdate,
  PlanTarget,
  SessionFollower,
  TurnUpdate,
} from './agents/adapter.js';
import type { AgentRegistry } from './agents/registry.js';
import { AppPromptQueue } from './app-prompt-queue.js';
import { debugLog } from './debug.js';
import { UNKNOWN_VERSION, type DocVersions } from './doc-version.js';
import { readPastedImageFile } from './pasted-image.js';
import { SentPrompts } from './sent-prompts.js';
import { LiveQuestionWatch, type LiveQuestionCheck } from './live-question.js';
import { rewindTargetFrom, type RewindTarget } from './rewind-target.js';
import type { TerminalRegistry } from './terminal-registry.js';

/** Cuantos eventos manda el primer envio. El resto se pide con loadMore. */
export const INITIAL_EVENT_LIMIT = 300;
/** Tope por pagina, para que un cliente no pida la sesion entera de una. */
const MAX_PAGE_LIMIT = 500;
/**
 * Cuantos eventos se miran hacia atras buscando la pregunta abierta.
 *
 * Una pregunta sin responder es de hace un momento: si hay que retroceder
 * cincuenta eventos para encontrarla, ya no es la que esta en pantalla.
 */
const PENDING_QUESTION_LOOKBACK = 50;

/**
 * Espera antes de leer tras un cambio.
 *
 * Bastante mas corto que el del indice (750 ms): esto es latencia que el
 * usuario ve mientras la respuesta se escribe.
 */
const POLL_DEBOUNCE_MS = 150;

/**
 * Cada cuanto, como mucho, la sesion de una CLI que se relee sola le avisa a la
 * barra que crecio (`historyGrew`). En Windows el watcher no ve lo que Codex
 * agrega (§10.10), y sin esto la barra se quedaba con lo que leyo al nacer el
 * archivo: una sesion "sin titulo" si el mensaje llego despues, y la fecha vieja.
 */
const GROWTH_REFRESH_MS = 3_000;

/**
 * Cuanto se espera a que el seguidor lea el mensaje que hay que esconder
 * (hito 44). La app se entera de que la CLI lo deshizo leyendo el archivo por
 * su cuenta, y el seguidor lo lee con el aviso siguiente del watcher: puede
 * llegar un poco despues (medido en la prueba en vivo).
 */
const WITHDRAWAL_PENDING_MS = 15_000;

/**
 * Cuanto tiene que llevar libre una pestana para que no quede nada en su cola
 * (hito 45, §6.35). Ninguna de las CLIs medidas queda libre con algo en cola:
 * al cerrar el turno entregan lo que esperaba. Es la red por si una version
 * cambia lo que escribe, y no se aplica en el acto porque entre un turno y el
 * que abre el mensaje en cola la CLI puede decir "libre" un instante.
 */
export const IDLE_CLEARS_QUEUE_MS = 3_000;

/** Cuantos eventos del final se miran para saber si un mensaje de la cola de la app ya llego al hilo. */
const QUEUE_SETTLE_LOOKBACK = 50;

/**
 * Despues de cambiar el modo mirando la pantalla, cuanto puede tardar en llegar
 * un registro de un modo de paso: la CLI corre un script, el script escribe un
 * archivo, y se lo mira cada 700 ms.
 */
const MODE_HOLD_AFTER_MS = 1_500;

/**
 * Cuanto puede seguir libre la CLI despues de un envio con la burbuja
 * "enviado" (§6.35.2) antes de darla por perdida: la CLI no lo tomo (un menu
 * se lo comio, o la tecla cayo en otro lado). Medido con Claude Code 2.1.312:
 * dice "trabajando" y escribe el mensaje antes de 2,5 s, el primero de la
 * sesion incluido.
 */
export const SENT_UNTAKEN_MS = 10_000;

export interface ConversationSnapshot {
  sessionId: SessionId;
  state: ConversationState;
  events: ConversationEvent[];
  hasMore: boolean;
  usage: ContextUsage;
  /** Modo de permiso observado en el archivo, o null si todavia no lo dijo. */
  permissionMode: PermissionMode | null;
  /** Effective Codex permission settings from its rollout, or null until observed. */
  codexPermissions: CodexPermissionState | null;
  /** Que espera la CLI, o null si no espera nada. No sale del JSONL. */
  waitingFor: string | null;
  /** Ver `Entry.openToolCall`. */
  openToolCall: boolean;
  /** Ver `Entry.subagents`. */
  subagents: ConversationSubagent[];
  /** Planes que esta conversacion escribio, los mas nuevos primero. */
  plans: SessionPlan[];
  /** Ver `Entry.liveShown`. */
  liveQuestion: ConversationQuestionPart | null;
}

/** true si las dos listas dicen lo mismo: los mismos, en el mismo orden y modo. */
function sameSubagents(a: readonly ConversationSubagent[], b: readonly ConversationSubagent[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, index) => item.toolUseId === b[index]?.toolUseId && item.background === b[index]?.background)
  );
}

/**
 * La pestana de sus documentos: su carpeta, su sesion y las temporales que
 * anuncio la conversacion (§4.18).
 */
function planTargetOf(entry: Entry): PlanTarget {
  const scratchRoots = entry.follower.getScratchRoots?.() ?? [];
  return { cwd: entry.cwd, sessionId: entry.sessionId, scratchRoots };
}

interface Entry {
  sessionId: SessionId;
  /**
   * La carpeta de la pestana. Desde el hito 31 la necesitan los documentos: dos
   * de sus tres raices salen de ella (`PlanSource`).
   */
  cwd: string;
  /** De que CLI es la pestana. Filtra los avisos del watcher. */
  agent: AgentId;
  adapter: AgentAdapter;
  follower: SessionFollower;
  /** Ultimo modo avisado, para no repetir el aviso en cada pasada. */
  announcedMode: PermissionMode | null;
  /**
   * El modo al que nosotros llevamos la pestana, o el de arranque.
   *
   * La aplicacion lanza cada pty con el modo que declara la capacidad
   * `permissionCycle` de su CLI (con Claude Code, `--permission-mode auto`;
   * §4.8.1), asi que el punto de partida no es una suposicion. A partir de ahi,
   * lo unico que lo mueve es la tecla que cicla: la del combo, que se anota
   * aca, o la que el usuario teclee en la solapa CLI, que llega por el archivo.
   *
   * null si la CLI no declara ciclo: no hay modo que llevar.
   */
  assumedMode: PermissionMode | null;
  /**
   * El modo que dijo el archivo **mientras mirabamos**.
   *
   * Y ese "mientras" es la parte que importa. Las lineas `permission-mode` de
   * una sesion que se retoma con `--resume` describen la corrida anterior, no
   * esta: la pty nueva arranco en `auto` de todos modos. Tomarlas como punto
   * de partida rompio el combo de verdad — con el archivo diciendo `plan` y la
   * pty en `auto`, pedir `acceptEdits` mandaba tres `shift+tab` y dejaba la
   * sesion en `plan`, que es donde ya no estaba.
   *
   * Por eso solo cuentan las lineas leidas en una pasada **no silenciosa**: la
   * silenciosa es la que carga el historial al suscribirse.
   */
  observedMode: PermissionMode | null;
  /**
   * El lanzamiento de la pty (`launchedAt`) del que hablan los dos modos de
   * arriba, o null si no habia pty.
   *
   * Lo usa `rebind`: una CLI que pone el id ella misma cambia de sesion **en la
   * misma pty** —al descubrirla, con `/clear`—, y ahi el modo sigue siendo el
   * del proceso. Empezar la entrada nueva en `launchMode` dejaba el combo
   * diciendo "Aceptar ediciones" con Antigravity en manual, y el cambio
   * siguiente contaba las pulsaciones desde el modo equivocado (§5.4.2).
   * Medido en la verificacion de cierre del hito 27. Con otra pty, en cambio,
   * el modo vuelve a ser el de lanzamiento.
   */
  modeLaunchedAt: number | null;
  /**
   * El cambio de modo que el socket hace mirando la pantalla
   * (`holdPermissionMode`), o null. Con `until` en null todavia lo esta
   * haciendo; despues, hasta cuando lo que publica la CLI puede venir atrasado.
   */
  modeHold: { readonly token: number; readonly until: number | null } | null;
  /** Cuantos clientes la estan mirando. Cero = se apaga. */
  refs: number;
  timer: NodeJS.Timeout | null;
  /** Cadena de lecturas, para que dos cambios seguidos no se pisen. */
  polling: Promise<void>;
  /**
   * Que espera la CLI ahora mismo, o null si no espera nada.
   *
   * No sale del historial —ahi no esta— sino del estado que la CLI publica por
   * proceso (`adapter.status`; con Claude Code, `~/.claude/sessions/<pid>.json`).
   */
  waitingFor: string | null;
  /**
   * La ultima actividad que publico la CLI para esta sesion, o null si no dijo
   * nada (o no hay fuente). `unknown` es la pestana que la app no ve: la de una
   * CLI que publica su estado solo con algo configurado, y todavia no publico
   * nada (R27-1). Con Claude Code no vale `unknown` nunca.
   */
  statusActivity: AgentStatus['activity'] | null;
  /**
   * true si la app no ve el estado de la pestana (`blindToApprovals`) y la
   * conversacion tiene una llamada a herramienta del proceso vivo sin
   * resultado (`hasOpenToolCall`).
   *
   * Es la misma pregunta que hace el socket antes de mandar un mensaje, llevada
   * al cliente para que el cuadro de escritura no deje apretar Enviar (A1 del
   * hito 25). Se recalcula despues de cada lectura y cuando la pty cambia —se
   * lanza o termina—, que es lo que mueve el `launchedAt` contra el que se mide.
   */
  openToolCall: boolean;
  /**
   * Los subagentes del proceso vivo que siguen trabajando, lo ultimo avisado
   * (§4.15). Se recalcula igual que `openToolCall`: despues de cada lectura y
   * cuando la pty se lanza o termina. Sin pty, ninguno: murieron con ella.
   */
  subagents: ConversationSubagent[];
  /**
   * true desde que la lectura inicial —la silenciosa— esta en la cadena. Antes
   * de eso una lectura con aviso mandaria por evento lo mismo que despues va en
   * el snapshot, y el cliente lo veria dos veces.
   */
  primed: boolean;
  /**
   * El arranque del seguidor (`start`): lo espera todo el que lea la entrada.
   * Desde el Hito 54 el de Claude Code busca ahi donde esta el archivo, y una
   * segunda suscripcion que llegaba mientras arrancaba la primera leia antes:
   * la conversacion de una pestana mudada salia "esperando", sin eventos.
   */
  started: Promise<void>;
  /** Corta la suscripcion al vigilante de estado al soltar la pestana. */
  stopWatchingStatus: (() => void) | null;
  /**
   * Quien lee de la pantalla la pregunta abierta (§5.5.4), mientras la CLI dice
   * que espera la respuesta a una. null el resto del tiempo, o con una CLI sin
   * lector.
   */
  live: LiveQuestionWatch | null;
  /**
   * La pregunta leida de la pantalla que se aviso, o null. Es la que se lee
   * menos la que el historial ya tiene abierta: si la linea llego antes de
   * contestar, gana la tarjeta de siempre.
   */
  liveShown: ConversationQuestionPart | null;
  /** La relectura periodica de una CLI que la pide (`history.followPollMs`), o null. */
  followTicker: NodeJS.Timeout | null;
  /** El aviso pendiente de que la sesion crecio (`historyGrew`), o null. */
  growthTimer: NodeJS.Timeout | null;
}

export interface ConversationHubEvents {
  reset: (terminalId: TerminalId) => void;
  /**
   * El modo de permiso cambio. Va aparte del `append` a proposito: el caso que
   * lo necesita es justamente el que no trae mensajes nuevos.
   */
  mode: (terminalId: TerminalId, mode: PermissionMode) => void;
  /** Effective Codex permission state changed in the rollout. */
  codexPermissions: (terminalId: TerminalId, state: CodexPermissionState | null) => void;
  /**
   * La CLI empezo —o dejo— de esperar una respuesta del usuario.
   *
   * Va aparte de todo lo demas porque no sale del archivo de sesion: sale del
   * estado que la CLI publica por proceso. Un permiso pendiente no deja ni una
   * linea en el JSONL mientras espera.
   */
  waiting: (terminalId: TerminalId, waitingFor: string | null) => void;
  /** Cambio `openToolCall` de la pestana. Solo pestanas cuyo estado no se ve. */
  toolCall: (terminalId: TerminalId, open: boolean) => void;
  /** Cambiaron los subagentes que siguen trabajando. Va la lista entera. */
  subagents: (terminalId: TerminalId, subagents: ConversationSubagent[]) => void;
  /** La pregunta leida de la pantalla aparecio, cambio o se fue (§5.5.4). */
  liveQuestion: (terminalId: TerminalId, question: ConversationQuestionPart | null) => void;
  /**
   * Mensajes nuevos. `queue`, la cola de la CLI si cambio con ellos (hito 45):
   * la CLI entrego uno que esperaba, y la burbuja se va con el mismo aviso.
   */
  append: (
    terminalId: TerminalId,
    events: ConversationEvent[],
    usage: ContextUsage,
    permissionMode: PermissionMode | null,
    queue?: QueuedPrompt[],
  ) => void;
  /** La cola de la CLI cambio sin mensajes nuevos (hito 45). Va entera. */
  queue: (terminalId: TerminalId, queue: QueuedPrompt[]) => void;
  state: (terminalId: TerminalId, state: ConversationState) => void;
  /** Duraciones de turnos cuyo mensaje ya se habia entregado. */
  turns: (terminalId: TerminalId, turns: TurnUpdate[]) => void;
  /** Mensajes ya entregados a los que se les agrego una imagen adjunta. */
  parts: (terminalId: TerminalId, updates: PartsUpdate[]) => void;
  /**
   * La lista de planes de la pestana cambio.
   *
   * Va entera y no solo el plan nuevo: son tres o cuatro entradas de un par de
   * campos, y mandar la lista completa deja al cliente sin nada que fusionar.
   */
  plans: (terminalId: TerminalId, plans: SessionPlan[]) => void;
  /**
   * La sesion de una CLI que se relee sola crecio, y su watcher puede no
   * haberlo visto (§10.10): la barra tiene que releer ese archivo.
   */
  historyGrew: (agent: AgentId, filePath: string) => void;
}

export declare interface ConversationHub {
  on<E extends keyof ConversationHubEvents>(event: E, listener: ConversationHubEvents[E]): this;
  emit<E extends keyof ConversationHubEvents>(
    event: E,
    ...args: Parameters<ConversationHubEvents[E]>
  ): boolean;
}

export class ConversationHub extends EventEmitter {
  private readonly entries = new Map<TerminalId, Entry>();
  /** Cuantos cambios de modo se hicieron mirando la pantalla (`holdPermissionMode`). */
  private modeTurn = 0;

  /**
   * La cola de las CLIs que no la escriben en ningun lado (hito 45): lo que la
   * app les mando con el agente trabajando. Vive aca y no en el seguidor porque
   * no sale del historial, y tiene que sobrevivir a que nadie mire la pestana.
   */
  private readonly appQueue = new AppPromptQueue();
  /** Mensajes confirmados con `codex queue`; se rastrean aparte de los envios normales de Codex. */
  private readonly codexQueue = new AppPromptQueue();
  /** Sesion a la que pertenece cada cola nativa confirmada localmente. */
  private readonly codexQueueSessions = new Map<TerminalId, SessionId>();
  /**
   * Lo que la app mando con la CLI libre, hasta que el agente empieza (§6.35.2):
   * la burbuja "enviado". Para todas las CLIs, y por la misma razon que la cola
   * de arriba vive aca: no sale del historial.
   */
  private readonly sentPrompts = new SentPrompts();
  /** El temporizador de cada pestana con algo enviado y la CLI libre (`SENT_UNTAKEN_MS`). */
  private readonly sentTimers = new Map<TerminalId, NodeJS.Timeout>();
  /** La ultima cola avisada de cada pestana, por su clave: un aviso igual no se repite. */
  private readonly announcedQueues = new Map<TerminalId, string>();
  /** La ultima actividad vista de cada pestana: solo cuentan los cambios. */
  private readonly lastActivity = new Map<TerminalId, TerminalActivity>();
  /** El temporizador de cada pestana que quedo libre (`IDLE_CLEARS_QUEUE_MS`). */
  private readonly idleTimers = new Map<TerminalId, NodeJS.Timeout>();
  /** Las pestanas libres hace mas de `IDLE_CLEARS_QUEUE_MS`: no tienen nada en cola. */
  private readonly idleSettled = new Set<TerminalId>();

  /**
   * El mensaje que la CLI deshizo sin escribirlo todavia, por pestana (hito 44,
   * §4.16): desde ahi el hilo se esconde. Vive aca y no en el seguidor porque
   * tiene que sobrevivir a que nadie mire la conversacion: un seguidor nuevo
   * relee el archivo, donde lo deshecho sigue igual, y se lo vuelve a esconder.
   * Se olvida cuando la CLI escribe otra cosa (el seguidor lo suelta), al
   * cambiar de sesion o al cerrar la pestana.
   */
  private readonly withdrawals = new Map<
    TerminalId,
    {
      sessionId: SessionId;
      eventId: string;
      /** true cuando un seguidor ya lo escondio: si despues no puede, es que la CLI escribio otra cosa. */
      applied: boolean;
      /** Hasta cuando se espera a que el seguidor lea el mensaje, sin haberlo escondido nunca. */
      until: number;
    }
  >();

  constructor(
    private readonly registry: TerminalRegistry,
    /**
     * Las CLIs registradas. De cada adaptador salen el seguidor de la sesion y
     * el estado del proceso, que es el mismo que usa el registro de terminales
     * —uno solo por CLI— porque el costo del sondeo no crece con la cantidad
     * de suscriptores.
     */
    private readonly agents: AgentRegistry,
    /** Solo los chequeos: el plazo de la burbuja "enviado" (`SENT_UNTAKEN_MS`), para no esperarlo entero. */
    private readonly options: { sentUntakenMs?: number } = {},
  ) {
    super();
    /*
      Una pestana que cambio de sesion —la descubrio el adaptador despues de
      lanzar, o se relanzo con otra— tiene que seguir la nueva. Con Claude Code
      no pasa nunca: el id se fija al lanzar.
    */
    registry.on('session', (terminalId, sessionId) => {
      if (this.codexQueueSessions.has(terminalId) && this.codexQueueSessions.get(terminalId) !== sessionId) {
        this.clearCodexQueue(terminalId);
        this.refreshQueue(terminalId);
      }
      void this.rebind(terminalId);
    });
    /*
      Lanzar o terminar una pty cambia contra que proceso se mide una llamada
      abierta: la de un proceso anterior quedo huerfana. Y los subagentes, que
      mueren con el proceso sin avisar (§4.15). `changed` llega en los dos
      casos, y recalcular es recorrer un mapa chico por pestana seguida.
    */
    registry.on('changed', () => {
      for (const [terminalId, entry] of this.entries) {
        this.refreshOpenToolCall(terminalId, entry);
        this.refreshTurnActivity(terminalId, entry);
        this.refreshSubagents(terminalId, entry);
        if (entry.primed && entry.refs === 0 && !this.needsBackgroundFollow(terminalId, entry)) {
          this.release(terminalId, entry);
        }
      }
      // La cola vive en el proceso: sin pty no queda nada, y una pty nueva empieza vacia (hito 45).
      for (const terminalId of new Set([
        ...this.entries.keys(),
        ...this.announcedQueues.keys(),
        ...this.codexQueueSessions.keys(),
      ])) {
        if (this.registry.launchedAtOf(terminalId) === null) {
          this.appQueue.clear(terminalId);
          this.clearCodexQueue(terminalId);
          this.sentPrompts.clear(terminalId);
        }
        this.refreshQueue(terminalId);
      }
    });
    registry.on('activity', (terminalId, activity) => this.noteActivity(terminalId, activity));
  }

  /**
   * Engancha un cliente mas a la conversacion de una pestana y devuelve lo que
   * se sabe hasta ahora.
   */
  async subscribe(terminalId: TerminalId): Promise<ConversationSnapshot | null> {
    const descriptor = this.registry.get(terminalId);
    if (descriptor === null) return null;

    /*
      Sin cwd no hay nada que seguir, y una consola directamente no escribe
      historial. Tampoco una pestana sin sesion de una CLI que fija el id al
      lanzar: ahi no hay sesion que esperar. Se dice, y no se crea un seguidor
      apuntando a una ruta inventada que despues diria "esperando" para siempre.

      Una pestana sin sesion de una CLI que pone el id ella misma, en cambio, si
      se sigue: esta esperando su primer mensaje, que es cuando la sesion
      aparece (`rebind`).
    */
    const adapter =
      descriptor.agent === null ? null : (this.agents.get(descriptor.agent)?.adapter ?? null);
    if (
      descriptor.cwd.length === 0 ||
      descriptor.agent === null ||
      adapter === null ||
      (descriptor.sessionId.length === 0 && adapter.capabilities.sessionIdAtLaunch)
    ) {
      return {
        sessionId: descriptor.sessionId,
        state: 'unavailable',
        events: [],
        hasMore: false,
        permissionMode: null,
        codexPermissions: null,
        usage: { ...EMPTY_CONTEXT_USAGE },
        waitingFor: null,
        openToolCall: false,
        subagents: [],
        plans: [],
        liveQuestion: null,
      };
    }

    let entry = this.entries.get(terminalId);
    if (entry === undefined) {
      entry = this.createEntry(
        terminalId,
        descriptor.agent,
        descriptor.cwd,
        descriptor.sessionId,
        adapter,
      );
      this.entries.set(terminalId, entry);
      this.watchStatus(terminalId, entry, descriptor.sessionId);
      this.startFollowTicker(terminalId, entry);
      // Lo que el seguidor necesita antes de leer. Con Claude Code, la variante
      // que el archivo nunca dice: sin esto el medidor mostraria 200k un
      // instante y 1M despues. Y desde el Hito 54, donde esta el archivo.
      entry.started = entry.follower.start();
      await entry.started;
      debugLog(
        'conversation',
        `following ${path.basename(path.dirname(entry.follower.label))}/${path.basename(entry.follower.label)} for ${terminalId.slice(0, 8)}`,
      );
    }
    // La que arranco otro pedido que llego antes, tambien: no se lee antes de que arranque.
    await entry.started;
    // Si mientras arrancaba la pestana cambio de sesion, la cuenta va a la entrada nueva, ya arrancada.
    entry = this.entries.get(terminalId) ?? entry;
    await entry.started;

    entry.refs += 1;

    // Primera lectura completa del archivo, si ya existe.
    entry.primed = true;
    await this.runPoll(terminalId, entry, { silent: true });
    this.applyWithdrawal(terminalId, entry);

    const tail = entry.follower.getTail(INITIAL_EVENT_LIMIT);
    const plans = entry.adapter.history.plans;
    return {
      sessionId: entry.sessionId,
      state: entry.follower.getState(),
      events: tail.events,
      hasMore: tail.hasMore,
      usage: entry.follower.getUsage(),
      permissionMode: entry.observedMode ?? entry.assumedMode,
      codexPermissions: entry.follower.getCodexPermissionState?.() ?? null,
      waitingFor: entry.waitingFor,
      openToolCall: entry.openToolCall,
      subagents: entry.subagents,
      plans:
        plans === null
          ? []
          : await plans.describe(planTargetOf(entry), entry.follower.getPlanFiles()),
      liveQuestion: entry.liveShown,
    };
  }

  /**
   * Mira el estado que la CLI publica por proceso, para esta sesion.
   *
   * `waiting` solo se avisa cuando de verdad esta esperando: `busy` e `idle`
   * son estados normales y la conversacion ya los cuenta con lo que dibuja.
   * Una CLI que no publica su estado no avisa nunca.
   */
  private watchStatus(terminalId: TerminalId, entry: Entry, sessionId: SessionId): void {
    const status = entry.adapter.status;
    // Sin sesion no hay proceso que buscar por su id.
    if (status === null || sessionId.length === 0) return;
    entry.stopWatchingStatus = status.subscribe(sessionId, (current) => {
      /*
        Que la pestana pase a verse —o deje de verse— cambia si una llamada
        abierta bloquea el cuadro (R27-1). Con Claude Code nunca vale `unknown`,
        y el recalculo sale sin avisar nada.
      */
      const activity = current?.activity ?? null;
      if (activity !== entry.statusActivity) {
        entry.statusActivity = activity;
        this.refreshOpenToolCall(terminalId, entry);
      }
      // Sin etiqueta no se puede decir de que clase es, pero que espera si:
      // se avisa igual, con la copia generica.
      const next =
        current !== null && current.activity === 'waiting'
          ? (current.waitingFor ?? 'unknown')
          : null;
      if (next === entry.waitingFor) return;
      entry.waitingFor = next;
      this.emit('waiting', terminalId, next);
      this.syncLiveQuestion(terminalId, entry);
    });
  }

  /**
   * Prende o apaga la lectura de preguntas y aprobaciones reconocidas (§5.5.4)
   * segun lo que la CLI dice que espera. Solo con una CLI que tiene lector y
   * tarjetas, y solo mientras espera una clase que su lector declara.
   */
  private syncLiveQuestion(terminalId: TerminalId, entry: Entry): void {
    const reader = entry.adapter.screenQuestions;
    if (reader === undefined || !entry.adapter.capabilities.questionCards) return;
    if (entry.waitingFor === reader.waitingFor || (entry.waitingFor !== null && reader.waitingForKinds?.includes(entry.waitingFor))) {
      if (entry.live !== null) return;
      const watch = new LiveQuestionWatch({
        openScreen: () => this.registry.watchScreen(terminalId),
        reader,
        onChange: () => this.refreshLiveQuestion(terminalId, entry),
      });
      entry.live = watch;
      watch.start();
      return;
    }
    this.stopLiveQuestion(entry);
    this.refreshLiveQuestion(terminalId, entry);
  }

  private stopLiveQuestion(entry: Entry): void {
    entry.live?.stop();
    entry.live = null;
  }

  /**
   * Avisa la pregunta leida de la pantalla si cambio. No se avisa la que el
   * historial ya tiene abierta: esa tarjeta ya esta en el hilo, con el id de la
   * CLI, y verla dos veces seria peor que no verla. Una igual que hizo un
   * proceso anterior no cuenta: esa ya no espera (§5.5.3).
   */
  private refreshLiveQuestion(terminalId: TerminalId, entry: Entry): void {
    if (this.entries.get(terminalId) !== entry) return;
    const read = entry.live?.current()?.part ?? null;
    const pending = read === null ? null : this.pendingQuestionOf(terminalId, entry);
    const item = read?.questions[0];
    const shown =
      read !== null && item !== undefined && !(pending?.questions.some((each) => sameQuestionItem(each, item)) ?? false)
        ? read
        : null;
    if (shown?.toolUseId === entry.liveShown?.toolUseId) return;
    entry.liveShown = shown;
    this.emit('liveQuestion', terminalId, shown);
  }

  /**
   * Una entrada nueva para seguir una sesion. La usan `subscribe` y `rebind`:
   * dos construcciones a mano son como una de las dos se queda sin algo.
   */
  private createEntry(
    terminalId: TerminalId,
    agent: AgentId,
    cwd: string,
    sessionId: SessionId,
    adapter: AgentAdapter,
  ): Entry {
    return {
      sessionId,
      cwd,
      agent,
      adapter,
      // Abierto mientras alguien la mire: abrirlo en cada lectura le costaba a una sesion larga la revision del antivirus (§4.11.1).
      follower: adapter.history.follow({ cwd, sessionId }, { keepOpen: true }),
      announcedMode: null,
      // Una pestana de revision (hito 49), o de la ayuda (hito 66), arranca en el modo de solo lectura de su CLI.
      assumedMode: launchModeFor(adapter.capabilities, tabStartsReadOnly(this.registry.get(terminalId))),
      observedMode: null,
      modeLaunchedAt: this.registry.launchedAtOf(terminalId),
      modeHold: null,
      refs: 0,
      timer: null,
      polling: Promise.resolve(),
      started: Promise.resolve(),
      waitingFor: null,
      statusActivity: null,
      openToolCall: false,
      subagents: [],
      primed: false,
      stopWatchingStatus: null,
      live: null,
      liveShown: null,
      followTicker: null,
      growthTimer: null,
    };
  }

  /**
   * Relee cada `followPollMs` la sesion de una CLI que lo pide, mientras la
   * entrada sea la vigente. Una lectura por tick como mucho: si ya hay una
   * programada por el watcher, esa alcanza.
   *
   * Con Claude Code no corre: su `followPollMs` es null.
   */
  private startFollowTicker(terminalId: TerminalId, entry: Entry): void {
    const everyMs = entry.adapter.history.followPollMs ?? null;
    if (everyMs === null || entry.followTicker !== null) return;
    entry.followTicker = setInterval(() => {
      if (this.entries.get(terminalId) !== entry) return;
      if (!entry.primed || entry.timer !== null) return;
      this.schedulePoll(terminalId, entry);
    }, everyMs);
    entry.followTicker.unref();
  }

  private stopFollowTicker(entry: Entry): void {
    if (entry.followTicker !== null) clearInterval(entry.followTicker);
    entry.followTicker = null;
    // El aviso a la barra va con la relectura: sin ella, nadie lo espera.
    if (entry.growthTimer !== null) clearTimeout(entry.growthTimer);
    entry.growthTimer = null;
  }

  /**
   * La sesion crecio: la barra se entera aunque el watcher no avise, una vez
   * cada `GROWTH_REFRESH_MS` como mucho y con la ruta de ese momento. Solo con
   * una CLI que se relee sola y un seguidor que dice su archivo: con Claude Code
   * el watcher ya avisa.
   */
  private noteGrowth(terminalId: TerminalId, entry: Entry): void {
    if ((entry.adapter.history.followPollMs ?? null) === null || entry.growthTimer !== null) return;
    if (typeof entry.follower.sourcePath !== 'string') return;
    entry.growthTimer = setTimeout(() => {
      entry.growthTimer = null;
      if (this.entries.get(terminalId) !== entry) return;
      const filePath = entry.follower.sourcePath;
      if (typeof filePath === 'string' && filePath.length > 0) this.emit('historyGrew', entry.agent, filePath);
    }, GROWTH_REFRESH_MS);
    entry.growthTimer.unref();
  }

  /**
   * Recalcula `openToolCall` y avisa si cambio.
   *
   * Una pestana cuyo estado se ve queda siempre en false: ahi manda el estado.
   * Es toda pestana de Claude Code, y la de una CLI que publica su estado solo
   * con algo configurado **cuando ya publico algo** (R27-1); antes de eso vale
   * lo mismo que sin fuente. Sin pty viva tampoco hay a quien mandarle nada,
   * asi que no hay nada que bloquear.
   */
  private refreshOpenToolCall(terminalId: TerminalId, entry: Entry): void {
    const launchedAt = this.isBlind(entry) ? this.registry.launchedAtOf(terminalId) : null;
    const open = launchedAt !== null && entry.follower.hasOpenToolCall(launchedAt);
    if (open === entry.openToolCall) return;
    entry.openToolCall = open;
    this.emit('toolCall', terminalId, open);
  }

  /**
   * Codex puede dejar visible el compositor mientras transmite una respuesta.
   * Su rollout sí marca el inicio y cierre del turno, y esa señal complementa
   * la lectura de pantalla para el estado de actividad.
   */
  private refreshTurnActivity(terminalId: TerminalId, entry: Entry): void {
    const setTurnOpen = entry.adapter.status?.setTurnOpen;
    if (setTurnOpen === undefined) return;
    const launchedAt = this.registry.launchedAtOf(terminalId);
    const open = launchedAt !== null && entry.follower.hasOpenTurn?.(launchedAt) === true;
    setTurnOpen.call(entry.adapter.status, entry.sessionId, open);
  }

  /**
   * Recalcula los subagentes que siguen trabajando y avisa si cambiaron
   * (§4.15). Solo los del proceso vivo: sin pty no queda ninguno, y los de un
   * proceso anterior murieron con el sin escribir el aviso de fin. Una CLI cuyo
   * seguidor no los declara no tiene nunca.
   */
  private refreshSubagents(terminalId: TerminalId, entry: Entry): void {
    const launchedAt = this.registry.launchedAtOf(terminalId);
    const next =
      launchedAt === null || entry.follower.runningSubagents === undefined
        ? []
        : [...entry.follower.runningSubagents(launchedAt)];
    if (sameSubagents(next, entry.subagents)) return;
    entry.subagents = next;
    this.emit('subagents', terminalId, next);
  }

  /** Los subagentes que siguen trabajando, lo ultimo avisado. [] si nadie sigue la pestana. */
  getSubagents(terminalId: TerminalId): ConversationSubagent[] {
    return this.entries.get(terminalId)?.subagents ?? [];
  }

  /**
   * La cola de la CLI de una pestana, ahora (hito 45, §6.35): la del historial
   * si su seguidor la dice, o la que lleva la app. Vacia sin proceso, si la CLI
   * no hace cola, o si lleva libre `IDLE_CLEARS_QUEUE_MS`. La de una CLI cuyo
   * historial la dice se ve solo con alguien siguiendo la pestana: quien mira
   * la cola mira el hilo.
   */
  private computeQueue(terminalId: TerminalId): QueuedPrompt[] {
    const descriptor = this.registry.get(terminalId);
    if (descriptor === null || descriptor.agent === null) return [];
    const adapter = this.agents.get(descriptor.agent)?.adapter;
    const support = adapter?.promptQueue;
    const codexNativeQueue = descriptor.agent === 'codex' && adapter?.capabilities.codexNativeQueue === true;
    const launchedAt = this.registry.launchedAtOf(terminalId);
    if ((support === undefined && !codexNativeQueue) || launchedAt === null || this.idleSettled.has(terminalId)) return [];
    if (support?.source === 'app') return this.appQueue.list(terminalId);
    if (codexNativeQueue) {
      return this.codexQueueSessions.get(terminalId) === descriptor.sessionId ? this.codexQueue.list(terminalId) : [];
    }
    if (support === undefined) return [];
    const follower = this.entries.get(terminalId)?.follower;
    return follower?.queuedPrompts === undefined ? [] : [...follower.queuedPrompts(launchedAt)];
  }

  private clearCodexQueue(terminalId: TerminalId): boolean {
    const changed = this.codexQueue.clear(terminalId);
    this.codexQueueSessions.delete(terminalId);
    return changed;
  }

  /**
   * Lo que se dibuja al final del hilo: lo enviado con la CLI libre que el
   * agente todavia no empezo (§6.35.2), y despues la cola. Uno enviado cuyo
   * texto ya esta en la cola de la CLI no se dibuja dos veces: la app la creyo
   * libre y la CLI lo encolo. Lo que se fuerza o se saca para editar es solo la
   * cola (`computeQueue`).
   */
  private computeShownQueue(terminalId: TerminalId): QueuedPrompt[] {
    const queue = this.computeQueue(terminalId);
    const descriptor = this.registry.get(terminalId);
    if (descriptor === null || descriptor.agent === null || this.registry.launchedAtOf(terminalId) === null) return queue;
    // Detener lo devuelve al cuadro solo con la CLI que devuelve el mensaje si el agente no empezo (§4.16).
    const adapter = this.agents.get(descriptor.agent)?.adapter;
    const editable = adapter?.queuedSubmits?.returnReason === 'stopped-early';
    /*
      Hito 64: la CLI que no lo devuelve, si se vuelve atras con su menu (Codex,
      §10.26). Solo el mensaje que ya esta en el hilo: antes no esta en la
      conversacion de la CLI, y no hay a que volver.
    */
    const capabilities = adapter?.capabilities;
    const byRewind = capabilities?.rewind === true && capabilities.editSentByRewind === true;
    const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();
    const queued = new Set(queue.map((prompt) => flat(prompt.text)));
    const sent = this.sentPrompts
      .list(terminalId, editable)
      .filter((prompt) => !queued.has(flat(prompt.text)))
      .map((prompt) => (byRewind && prompt.eventId !== undefined ? { ...prompt, editable: true } : prompt));
    return sent.length === 0 ? queue : [...sent, ...queue].slice(0, MAX_QUEUED_PROMPTS);
  }

  /** La cola si cambio desde el ultimo aviso, que pasa a ser esta; null si es la misma. */
  private takeQueueChange(terminalId: TerminalId): QueuedPrompt[] | null {
    const queue = this.computeShownQueue(terminalId);
    const key = JSON.stringify(queue);
    if ((this.announcedQueues.get(terminalId) ?? '[]') === key) return null;
    if (queue.length === 0) this.announcedQueues.delete(terminalId);
    else this.announcedQueues.set(terminalId, key);
    return queue;
  }

  /** Recalcula la cola y avisa si cambio. */
  private refreshQueue(terminalId: TerminalId): void {
    const queue = this.takeQueueChange(terminalId);
    if (queue !== null) this.emit('queue', terminalId, queue);
  }

  /**
   * La cola de una pestana, para un `conversation.reset`: va dentro, y desde
   * ahi es lo avisado.
   */
  getQueue(terminalId: TerminalId): QueuedPrompt[] {
    this.takeQueueChange(terminalId);
    return this.computeShownQueue(terminalId);
  }

  /** true si la CLI de la pestana tiene algo en cola. Lo pregunta el socket antes de forzar el envio. */
  hasQueue(terminalId: TerminalId): boolean {
    return this.computeQueue(terminalId).length > 0;
  }

  /**
   * true si algo espera al agente de la pestana: lo enviado que todavia no
   * empezo (§6.35.2) o la cola. Lo pregunta el servicio de las ramas aparte
   * antes de mudarla (Hito 54): cerrar la CLI para retomarla en otra carpeta se
   * llevaria eso por delante.
   */
  hasPending(terminalId: TerminalId): boolean {
    return this.computeShownQueue(terminalId).length > 0;
  }

  /** La cola de ahora, sin tocar lo avisado. La mira el socket antes de sacarla para editarla (§6.35.1). */
  queueSnapshot(terminalId: TerminalId): QueuedPrompt[] {
    return this.computeQueue(terminalId);
  }

  /**
   * Los textos enteros de lo que la app lleva en cola (`source: 'app'`), en
   * orden: lo que vuelve al cuadro al sacarla para editarla. Vacio si la cola la
   * dice el historial.
   */
  appQueueTexts(terminalId: TerminalId): string[] {
    return this.appQueue.texts(terminalId);
  }

  /**
   * La app termino de escribirle un mensaje a una CLI cuya cola no queda
   * escrita (`source: 'app'`), con el agente trabajando: queda en cola hasta
   * que aparezca en el hilo.
   */
  noteQueued(terminalId: TerminalId, input: { text: string; images: number; imagePaths?: readonly string[]; at: number }): void {
    this.appQueue.note(terminalId, input);
    this.refreshQueue(terminalId);
  }

  /** Registra en el hilo un mensaje que `codex queue` confirmó para esta sesión viva. */
  noteCodexQueued(terminalId: TerminalId, sessionId: SessionId, input: { text: string; at: number }): void {
    const descriptor = this.registry.get(terminalId);
    const adapter = descriptor?.agent === 'codex' ? this.agents.get('codex')?.adapter : undefined;
    if (
      descriptor === null ||
      descriptor === undefined ||
      descriptor.agent !== 'codex' ||
      descriptor.sessionId !== sessionId ||
      !descriptor.alive ||
      this.registry.launchedAtOf(terminalId) === null ||
      adapter?.capabilities.codexNativeQueue !== true ||
      input.text.trim().length === 0
    ) return;
    const previousSession = this.codexQueueSessions.get(terminalId);
    if (previousSession !== undefined && previousSession !== sessionId) this.codexQueue.clear(terminalId);
    this.codexQueueSessions.set(terminalId, sessionId);
    this.codexQueue.note(terminalId, { ...input, images: 0 });
    this.refreshQueue(terminalId);
  }

  /**
   * La app termino de escribirle un mensaje a la CLI sin que vaya a una cola
   * (§6.35.2): la burbuja "enviado" sale ya y queda hasta que el agente
   * empiece. Si a los `SENT_UNTAKEN_MS` la CLI sigue libre, no lo tomo, y se va.
   */
  noteSent(terminalId: TerminalId, input: { text: string; images: number; imagePaths?: readonly string[]; at: number }): void {
    this.sentPrompts.note(terminalId, input);
    this.refreshQueue(terminalId);
    const previous = this.sentTimers.get(terminalId);
    if (previous !== undefined) clearTimeout(previous);
    const untakenMs = this.options.sentUntakenMs ?? SENT_UNTAKEN_MS;
    const timer = setTimeout(() => {
      this.sentTimers.delete(terminalId);
      if (this.lastActivity.get(terminalId) !== 'idle') return;
      if (this.sentPrompts.dropBefore(terminalId, Date.now() - untakenMs + 1)) this.refreshQueue(terminalId);
    }, untakenMs);
    timer.unref();
    this.sentTimers.set(terminalId, timer);
  }

  /** Lo que la app llevaba en cola ya no esta ahi: Detener se lo devolvio al cuadro, o se saco para editarlo. */
  clearQueued(terminalId: TerminalId): void {
    if (this.appQueue.clear(terminalId)) this.refreshQueue(terminalId);
  }

  /** Se forzo el envio: lo que la app llevaba en cola ya se le esta pasando al agente. */
  markQueueForced(terminalId: TerminalId): void {
    if (this.appQueue.markForced(terminalId)) this.refreshQueue(terminalId);
  }

  /**
   * Cambio la actividad de una pestana. Libre un rato, no queda nada en cola;
   * sin proceso, tampoco. Otra cosa (trabajando, esperando) cancela la cuenta.
   */
  private noteActivity(terminalId: TerminalId, activity: TerminalActivity): void {
    if (this.lastActivity.get(terminalId) === activity) return;
    this.lastActivity.set(terminalId, activity);
    const timer = this.idleTimers.get(terminalId);
    if (timer !== undefined) clearTimeout(timer);
    this.idleTimers.delete(terminalId);
    const wasSettled = this.idleSettled.delete(terminalId);

    if (activity === 'offline') {
      this.appQueue.clear(terminalId);
      this.clearCodexQueue(terminalId);
      this.sentPrompts.clear(terminalId);
      this.refreshQueue(terminalId);
      return;
    }
    if (activity === 'idle') {
      const idleSince = Date.now();
      const idleTimer = setTimeout(() => {
        this.idleTimers.delete(terminalId);
        this.idleSettled.add(terminalId);
        this.appQueue.clear(terminalId);
        this.clearCodexQueue(terminalId);
        // Lo enviado antes de que quedara libre ya no va a empezar; lo de despues lo espera `noteSent`.
        this.sentPrompts.dropBefore(terminalId, idleSince);
        this.refreshQueue(terminalId);
      }, IDLE_CLEARS_QUEUE_MS);
      idleTimer.unref();
      this.idleTimers.set(terminalId, idleTimer);
    }
    if (wasSettled) this.refreshQueue(terminalId);
  }

  /**
   * La pestana cambio de sesion: se suelta el seguidor viejo y se sigue la
   * nueva, sin perder a quien estaba mirando.
   *
   * Pasa con una CLI que pone el id ella misma: la pestana nace esperando con
   * `sessionId ''` y lo gana con el primer mensaje. Y al relanzar una pestana
   * cuya sesion ya no esta, en sentido contrario. Quien miraba recibe un
   * `reset` con la conversacion de la sesion nueva.
   *
   * Solo si alguien la sigue: sin entrada, el proximo `subscribe` ya lee el
   * descriptor nuevo.
   *
   * Desde el hito 54, tambien la misma sesion en otra carpeta: la pestana se
   * paso a una rama aparte (§6.38). Si el seguidor sigue el mismo archivo desde
   * la carpeta nueva (`retarget`), no se reabre: con el antivirus, abrir uno que
   * la CLI acaba de escribir espera su revision entera (§4.11.1), y el hilo de
   * una sesion larga se quedaba esperando. Si no puede, uno nuevo, como siempre.
   */
  private async rebind(terminalId: TerminalId): Promise<void> {
    const entry = this.entries.get(terminalId);
    const descriptor = this.registry.get(terminalId);
    if (entry === undefined || descriptor === null || descriptor.agent === null) return;
    if (descriptor.sessionId === entry.sessionId) {
      if (descriptor.cwd === entry.cwd) return;
      const kept = (await entry.follower.retarget?.(descriptor.cwd)) === true;
      // Otro cambio mientras se miraba ya hizo lo suyo.
      if (this.entries.get(terminalId) !== entry || this.registry.get(terminalId)?.cwd !== descriptor.cwd) return;
      if (kept) {
        entry.cwd = descriptor.cwd;
        debugLog('conversation', `${terminalId.slice(0, 8)} moved to ${descriptor.cwd}: same file, kept open`);
        return;
      }
    }
    const adapter = this.agents.get(descriptor.agent)?.adapter ?? null;
    if (adapter === null) return;

    if (entry.timer !== null) clearTimeout(entry.timer);
    entry.timer = null;
    entry.stopWatchingStatus?.();
    entry.stopWatchingStatus = null;
    this.stopFollowTicker(entry);
    this.stopLiveQuestion(entry);

    // La misma pty sigue en el modo en que estaba (ver `modeLaunchedAt`).
    const launchedAt = this.registry.launchedAtOf(terminalId);
    const sameProcess = launchedAt !== null && entry.modeLaunchedAt === launchedAt;
    const next: Entry = {
      ...this.createEntry(terminalId, descriptor.agent, descriptor.cwd, descriptor.sessionId, adapter),
      // Los que miraban siguen mirando.
      refs: entry.refs,
      ...(sameProcess
        ? {
            assumedMode: entry.observedMode ?? entry.assumedMode,
            announcedMode: entry.announcedMode,
            modeHold: entry.modeHold,
          }
        : {}),
    };
    // Desde aca, una lectura de la entrada vieja que estaba en la cadena sale por su guardia.
    this.entries.set(terminalId, next);
    this.closeFollower(entry);
    this.watchStatus(terminalId, next, descriptor.sessionId);
    this.startFollowTicker(terminalId, next);
    debugLog(
      'conversation',
      `${terminalId.slice(0, 8)} changed session: following ${path.basename(next.follower.label)}`,
    );
    next.started = next.follower.start();
    await next.started;
    next.primed = true;
    await this.runPoll(terminalId, next, { silent: true });
    // Otro cambio mientras tanto ya aviso por su cuenta.
    if (this.entries.get(terminalId) !== next) return;
    if (next.refs === 0 && !this.needsBackgroundFollow(terminalId, next)) {
      this.release(terminalId, next);
      return;
    }
    this.emit('reset', terminalId);
  }

  /**
   * true si la conversacion de una pestana tiene una llamada a herramienta sin
   * resultado, hecha por el proceso lanzado en `launchedAt` o despues.
   *
   * Lo pregunta el socket antes de mandar un mensaje a una pestana cuyo estado
   * no se ve (A1 del hito 25, R27-1 del 27). false si nadie sigue la pestana: sin seguidor no
   * hay nada leido, y quien escribe desde el cuadro de escritura la esta mirando.
   */
  hasOpenToolCall(terminalId: TerminalId, launchedAt: number): boolean {
    return this.entries.get(terminalId)?.follower.hasOpenToolCall(launchedAt) ?? false;
  }

  /** true si el rollout de esta sesion tiene un turno abierto del proceso vivo. */
  hasOpenTurn(terminalId: TerminalId, launchedAt: number): boolean {
    return this.entries.get(terminalId)?.follower.hasOpenTurn?.(launchedAt) ?? false;
  }

  /** Relee el rollout antes de decidir si Codex todavia acepta texto en su cola. */
  async checkOpenTurn(terminalId: TerminalId, launchedAt: number): Promise<boolean> {
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return false;
    if (entry.primed) {
      if (entry.timer !== null) clearTimeout(entry.timer);
      entry.timer = null;
      await this.runPoll(terminalId, entry, { silent: false });
    }
    return this.hasOpenTurn(terminalId, launchedAt);
  }

  /**
   * Lo mismo que `hasOpenToolCall`, pero leyendo antes lo que la CLI haya
   * escrito y el watcher todavia no aviso.
   *
   * Lo usa el socket antes de cada pieza de un envio (A1 del hito 25): entre
   * pieza y pieza pasan 400 ms, y el aviso del watcher tarda mas que eso
   * (`awaitWriteFinish` de 300 ms, su sondeo de 100 y el `POLL_DEBOUNCE_MS`).
   * Esperarlo dejaria salir el Enter sobre una llamada que ya esta en el
   * archivo. Lo que queda es lo que la CLI tarda en escribir la llamada, y eso
   * no se ve desde aca.
   *
   * La lectura es la de siempre, encadenada y con sus avisos: lo que traiga le
   * llega al cliente igual que si lo hubiera disparado el watcher.
   */
  async checkOpenToolCall(terminalId: TerminalId, launchedAt: number): Promise<boolean> {
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return false;
    if (entry.primed) {
      // Esta lectura cubre la que el watcher dejo programada.
      if (entry.timer !== null) clearTimeout(entry.timer);
      entry.timer = null;
      await this.runPoll(terminalId, entry, { silent: false });
    }
    return this.hasOpenToolCall(terminalId, launchedAt);
  }

  /**
   * El ultimo `openToolCall` calculado para la pestana: lo que ya se aviso.
   * false si nadie la sigue.
   */
  isToolCallOpen(terminalId: TerminalId): boolean {
    return this.entries.get(terminalId)?.openToolCall ?? false;
  }

  /**
   * true si la app no ve el estado de esta pestana (`blindToApprovals`): su
   * CLI no lo publica, o lo publica solo con algo configurado y para esta
   * sesion no publico nada (R27-1). Sin suscripcion cuenta solo la capacidad
   * de `adapter`, que es lo que el socket miraba antes.
   */
  isBlindToApprovals(terminalId: TerminalId, adapter: AgentAdapter): boolean {
    const entry = this.entries.get(terminalId);
    return entry === undefined ? blindToApprovals(adapter.capabilities) : this.isBlind(entry);
  }

  private isBlind(entry: Entry): boolean {
    return blindToApprovals(entry.adapter.capabilities, entry.statusActivity);
  }

  /**
   * Lo mismo que `getWaitingFor`, pero releyendo antes lo que la CLI publica,
   * si su fuente de estado lo permite (`StatusSource.refresh`).
   *
   * Lo usa la guarda de un envio a una CLI cuya confirmacion abierta aprueba un
   * Enter (R27-2), antes de cada pieza: el sondeo del estado va cada 700 ms y
   * entre pieza y pieza pasan 400. null si nadie sigue la pestana.
   */
  async checkWaitingFor(terminalId: TerminalId): Promise<string | null> {
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return null;
    if (entry.sessionId.length > 0) await entry.adapter.status?.refresh?.(entry.sessionId);
    // El aviso de la relectura ya paso por el oyente de `watchStatus`.
    return this.getWaitingFor(terminalId);
  }

  private release(terminalId: TerminalId, entry: Entry): void {
    if (entry.timer !== null) clearTimeout(entry.timer);
    this.stopFollowTicker(entry);
    entry.stopWatchingStatus?.();
    entry.stopWatchingStatus = null;
    this.stopLiveQuestion(entry);
    this.entries.delete(terminalId);
    this.closeFollower(entry);
  }

  /**
   * Suelta el archivo que el seguidor dejo abierto (§4.11.1), detras de la
   * lectura que este en curso: cerrarlo a mitad de una la haria fallar. Las que
   * esperan su turno salen solas, porque la entrada ya no es la vigente.
   */
  private closeFollower(entry: Entry): void {
    void entry.polling.catch(() => undefined).then(() => entry.follower.close?.());
  }

  /** La actividad de Codex necesita leer tambien el cierre del turno sin espectadores. */
  private needsBackgroundFollow(terminalId: TerminalId, entry: Entry): boolean {
    return entry.adapter.status?.setTurnOpen !== undefined && this.registry.launchedAtOf(terminalId) !== null;
  }

  /** Un cliente deja de mirar. El historial que alimenta la actividad sigue hasta que salga la pty. */
  unsubscribe(terminalId: TerminalId): void {
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return;

    entry.refs = Math.max(0, entry.refs - 1);
    if (entry.refs > 0 || this.needsBackgroundFollow(terminalId, entry)) return;

    this.release(terminalId, entry);
    debugLog('conversation', `stopped following ${terminalId.slice(0, 8)}`);
  }

  /** La pestana se cerro: se suelta sin importar cuantos la miraban. */
  drop(terminalId: TerminalId): void {
    this.withdrawals.delete(terminalId);
    this.appQueue.clear(terminalId);
    this.clearCodexQueue(terminalId);
    this.sentPrompts.clear(terminalId);
    const sentTimer = this.sentTimers.get(terminalId);
    if (sentTimer !== undefined) clearTimeout(sentTimer);
    this.sentTimers.delete(terminalId);
    this.announcedQueues.delete(terminalId);
    this.lastActivity.delete(terminalId);
    this.idleSettled.delete(terminalId);
    const idleTimer = this.idleTimers.get(terminalId);
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    this.idleTimers.delete(terminalId);
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return;
    this.release(terminalId, entry);
  }

  /**
   * Esconde del hilo desde ese mensaje: la CLI lo deshizo y todavia no escribio
   * nada que lo diga (hito 44, §4.16). Quien mira recibe un `reset`. Se anota
   * aunque nadie mire: se aplica al suscribirse. false si la pestana no esta.
   */
  withdraw(terminalId: TerminalId, eventId: string): boolean {
    const descriptor = this.registry.get(terminalId);
    if (descriptor === null) return false;
    // Lo deshecho volvio al cuadro: la burbuja "enviado" ya no tiene que esperar a nadie (§6.35.2).
    if (this.sentPrompts.clear(terminalId)) this.refreshQueue(terminalId);
    this.withdrawals.set(terminalId, {
      sessionId: descriptor.sessionId,
      eventId,
      applied: false,
      until: Date.now() + WITHDRAWAL_PENDING_MS,
    });
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return true;
    // Si el seguidor todavia no leyo el mensaje, se lee ya: queda pendiente y se aplica despues de leer.
    if (!this.applyWithdrawal(terminalId, entry, true)) this.schedulePoll(terminalId, entry);
    return true;
  }

  /**
   * La CLI acaba de volver atras con su menu (hito 64): si guarda lo que sigue
   * en otro archivo (Codex, §10.26), el seguidor lo busca y lo lee ya, sin
   * esperar al watcher, y quien mira recibe el hilo de ahi. Resuelve cuando
   * termino esa lectura. Si nadie mira la conversacion no hay nada que leer: el
   * proximo seguidor empieza por el archivo nuevo.
   */
  async lookAgain(terminalId: TerminalId): Promise<void> {
    const entry = this.entries.get(terminalId);
    if (entry === undefined || entry.follower.lookAgain === undefined) return;
    entry.follower.lookAgain();
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    await this.runPoll(terminalId, entry, { silent: false });
  }

  /**
   * Esconde lo anotado en un seguidor (recien creado, o el de siempre). true si
   * quedo escondido. Si nunca se pudo, se sigue esperando a que el seguidor lea
   * el mensaje, con un tope; si ya se habia podido y ahora no, la CLI escribio
   * otra cosa (otra rama, u otra sesion) y se olvida.
   */
  private applyWithdrawal(terminalId: TerminalId, entry: Entry, announce = false): boolean {
    const withdrawal = this.withdrawals.get(terminalId);
    if (withdrawal === undefined) return false;
    if (withdrawal.sessionId !== entry.sessionId || entry.follower.withdrawFrom === undefined) {
      this.withdrawals.delete(terminalId);
      return false;
    }
    const changed = entry.follower.withdrawFrom(withdrawal.eventId);
    if (entry.follower.withdrawnFrom?.() === withdrawal.eventId) {
      withdrawal.applied = true;
      if (changed && announce) this.emit('reset', terminalId);
      return true;
    }
    if (withdrawal.applied || Date.now() > withdrawal.until) this.withdrawals.delete(terminalId);
    return false;
  }

  /**
   * Lo que el menu de rewind necesita del mensaje `eventId` (hito 44): su
   * texto, su primera linea y cuantos iguales hay despues. Sale de lo que se
   * ve, que es lo que la CLI lista. null si nadie mira la conversacion o el
   * mensaje no es uno que escribio el usuario.
   */
  rewindTarget(terminalId: TerminalId, eventId: string): RewindTarget | null {
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return null;
    return rewindTargetFrom(entry.follower.getTail(Number.MAX_SAFE_INTEGER).events, eventId);
  }

  /**
   * Los mensajes del agente con esos ids, de lo que se ve (§6.33.1): de su
   * texto salen las rutas que el hilo muestra o abre, y la pagina nombra solo
   * el mensaje (§2.4). Un id que no esta, o de un mensaje que no es del agente,
   * no vuelve. null si nadie mira la conversacion.
   */
  agentEvents(terminalId: TerminalId, eventIds: readonly string[]): ConversationEvent[] | null {
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return null;
    const wanted = new Set(eventIds);
    return entry.follower
      .getTail(Number.MAX_SAFE_INTEGER)
      .events.filter((event) => event.role === 'assistant' && wanted.has(event.eventId));
  }

  getPage(
    terminalId: TerminalId,
    beforeEventId: string,
    limit: number,
  ): { events: ConversationEvent[]; hasMore: boolean } | null {
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return null;
    return entry.follower.getPageBefore(beforeEventId, Math.min(limit, MAX_PAGE_LIMIT));
  }

  /**
   * Contenido de una imagen del historial.
   *
   * Se lee del archivo cada vez, sin cache: mirar una miniatura vieja es raro,
   * y guardar megas de base64 por si acaso es exactamente lo que evita que las
   * imagenes viajen con los eventos.
   */
  async readImage(
    terminalId: TerminalId,
    eventId: string,
    index: number,
    source: ConversationImageSource,
  ): Promise<LoadedImage | null> {
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return null;
    return entry.follower.readImage(eventId, index, source);
  }

  /**
   * Una imagen de un mensaje que espera en la burbuja "en cola" o "enviado"
   * (§6.35, §6.35.2; 10-12-2026). La pagina la pide por el id del mensaje y su
   * posicion, y la ruta no viaja nunca: sale de lo que el servidor anoto al
   * mandarlo o de la cola que escribe la CLI, y se lee con el guardia de lo
   * pegado (`pasted-image.ts`). Uno que ya es un evento del hilo sin rutas
   * anotadas (la cola de OpenCode) da la de ese evento. null si el mensaje ya
   * no esta en la burbuja, si la posicion no es de una de sus imagenes, o si
   * la imagen no se puede leer.
   */
  async readQueuedImage(terminalId: TerminalId, promptId: string, index: number): Promise<LoadedImage | null> {
    const prompt = this.computeShownQueue(terminalId).find((each) => each.id === promptId);
    if (prompt === undefined || !Number.isInteger(index) || index < 0 || index >= prompt.images) return null;
    const entry = this.entries.get(terminalId);
    const paths =
      this.sentPrompts.imagePathsOf(terminalId, promptId) ??
      this.appQueue.imagePathsOf(terminalId, promptId) ??
      entry?.follower.queuedImagePaths?.(promptId) ??
      null;
    const target = paths?.[index];
    if (target !== undefined) return readPastedImageFile(target);
    if (prompt.eventId === undefined || entry === undefined) return null;
    const event = entry.follower.getTail(QUEUE_SETTLE_LOOKBACK).events.find((each) => each.eventId === prompt.eventId);
    const image = event?.parts.filter((part) => part.kind === 'image')[index];
    return image === undefined || image.kind !== 'image'
      ? null
      : entry.follower.readImage(prompt.eventId, image.index, image.source);
  }

  /**
   * El modo que viaja en un `conversation.reset`.
   *
   * Con Claude Code, lo de siempre: el que dice el seguidor. Con una CLI que
   * pone el id ella misma, si el seguidor no dice nada —Antigravity sin status
   * line, o antes de su primer registro— va el que lleva el hub. Sin eso, el
   * reset del cambio de sesion (`rebind`) mandaba null y el combo volvia al modo
   * de lanzamiento con la CLI en otro (verificacion de cierre del hito 27).
   */
  private resetMode(entry: Entry): PermissionMode | null {
    const observed = this.publishedMode(entry);
    if (observed !== null || entry.adapter.capabilities.sessionIdAtLaunch) return observed;
    return entry.observedMode ?? entry.assumedMode;
  }

  getSnapshot(terminalId: TerminalId): ConversationSnapshot | null {
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return null;
    const tail = entry.follower.getTail(INITIAL_EVENT_LIMIT);
    return {
      sessionId: entry.sessionId,
      state: entry.follower.getState(),
      events: tail.events,
      hasMore: tail.hasMore,
      usage: entry.follower.getUsage(),
      permissionMode: this.resetMode(entry),
      codexPermissions: entry.follower.getCodexPermissionState?.() ?? null,
      waitingFor: entry.waitingFor,
      openToolCall: entry.openToolCall,
      subagents: entry.subagents,
      // Este snapshot es sincronico y describir un plan pide el disco. Quien
      // necesita los planes usa `subscribe`, que si puede esperar.
      plans: [],
      liveQuestion: entry.liveShown,
    };
  }

  /**
   * Contenido de un documento de esta pestana.
   *
   * Se comprueba que sea **de esta conversacion** antes de leerlo: la ref llega
   * del cliente, y aunque salio de una lista que mando este mismo servidor, una
   * que nadie nombro no se abre. Es el mismo criterio que el guardia de rutas
   * del panel de archivos (§6.3), y desde el hito 31 el adaptador aplica ademas
   * ese guardia de verdad, porque dos de las tres raices son carpetas donde el
   * usuario escribe.
   */
  async readPlan(terminalId: TerminalId, fileName: string): Promise<PlanContent | null> {
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return null;
    const plans = entry.adapter.history.plans;
    if (plans === null) return null;
    if (!entry.follower.getPlanFiles().includes(fileName)) return null;
    return plans.read(planTargetOf(entry), fileName);
  }

  /**
   * Lo que hay ahora en el disco de un plan abierto (`docs.check`, Hito 65,
   * §6.31), con el mismo criterio que leerlo: un plan **de esta conversacion**,
   * ubicado por su adaptador. Uno que no es un archivo, o una CLI que no sabe
   * ubicarlo, contesta `unknown`, y el visor no cambia nada.
   */
  async planVersion(terminalId: TerminalId, fileName: string, versions: DocVersions): Promise<DocCheckResult> {
    const entry = this.entries.get(terminalId);
    const plans = entry?.adapter.history.plans ?? null;
    if (entry === undefined || plans === null || plans.locate === undefined) return UNKNOWN_VERSION;
    if (!entry.follower.getPlanFiles().includes(fileName)) return UNKNOWN_VERSION;
    const absolute = await plans.locate(planTargetOf(entry), fileName);
    return absolute === null ? UNKNOWN_VERSION : versions.check(absolute);
  }

  /**
   * El modo de permiso en el que esta la pestana, para poder cambiarlo.
   *
   * Es la cuenta desde la que se calculan las pulsaciones. Mientras el archivo
   * no diga otra cosa vale con que se lanzo la pestana, que lo pone la propia
   * aplicacion en la linea de comandos (con Claude Code,
   * `--permission-mode auto`).
   *
   * null si nadie sigue la pestana todavia, o si su CLI no declara ciclo.
   * Quien cambia el modo completa con `permissionCycle.launchMode` de la CLI:
   * sin suscripcion, la pestana esta donde se lanzo.
   *
   * Lo que esto no puede saber: si el usuario ciclo con `shift+tab` en la
   * solapa CLI y la CLI todavia no escribio la linea que lo dice. Ahi el
   * calculo apunta a otro modo — se ve en la CLI, y el combo se corrige solo
   * en cuanto el archivo hable.
   */
  getPermissionMode(terminalId: TerminalId): PermissionMode | null {
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return null;
    return entry.observedMode ?? entry.assumedMode;
  }

  /**
   * Que esta esperando la CLI de una pestana, segun el estado que publica, o
   * null si no espera nada, si nadie la sigue o si su CLI no publica estado.
   *
   * Lo pregunta el socket antes de cambiar el modo de una CLI cuya tecla de
   * ciclo aprueba lo pendiente (hito 27, `approvesPendingOnCycle`). Es el mismo
   * dato que la barra de "esperando" del cliente.
   */
  getWaitingFor(terminalId: TerminalId): string | null {
    return this.entries.get(terminalId)?.waitingFor ?? null;
  }

  /**
   * Anota a donde acabamos de llevar la pestana con `shift+tab`.
   *
   * Lo llama el socket despues de escribir las pulsaciones. Sin esto, dos
   * cambios seguidos sin un turno de por medio partirian los dos del mismo
   * lugar: el archivo no dice nada hasta que la CLI procesa un turno.
   */
  setPermissionMode(terminalId: TerminalId, mode: PermissionMode): void {
    const entry = this.entries.get(terminalId);
    if (entry === undefined) return;
    entry.assumedMode = mode;
    entry.observedMode = null;
    entry.modeLaunchedAt = this.registry.launchedAtOf(terminalId);
    if (entry.announcedMode !== mode) {
      entry.announcedMode = mode;
      this.emit('mode', terminalId, mode);
    }
  }

  /**
   * Empieza un cambio de modo que se hace mirando la pantalla (`mode-cycle.ts`):
   * el combo muestra ya el pedido, y lo que publique la CLI no cuenta hasta
   * `settlePermissionMode`. La CLI publica los modos de paso, y el combo los
   * mostraba uno por uno. Devuelve el turno: si se pide otro cambio en el medio,
   * el que vale es el ultimo.
   */
  holdPermissionMode(terminalId: TerminalId, mode: PermissionMode): number {
    this.modeTurn += 1;
    const entry = this.entries.get(terminalId);
    if (entry !== undefined) {
      this.setPermissionMode(terminalId, mode);
      entry.modeHold = { token: this.modeTurn, until: null };
    }
    return this.modeTurn;
  }

  /** Termina el cambio de ese turno, con el modo en el que quedo la pestana. */
  settlePermissionMode(terminalId: TerminalId, mode: PermissionMode, token: number): void {
    const entry = this.entries.get(terminalId);
    if (entry === undefined || entry.modeHold?.token !== token) return;
    this.setPermissionMode(terminalId, mode);
    entry.modeHold = { token, until: Date.now() + MODE_HOLD_AFTER_MS };
  }

  /**
   * El modo que publica la CLI, o null si ahora no cuenta: mientras se lo
   * cambia, y un momento despues si todavia dice otro, que es uno de paso que
   * llega atrasado.
   */
  private publishedMode(entry: Entry): PermissionMode | null {
    const published = entry.follower.getPermissionMode();
    const hold = entry.modeHold;
    if (hold === null || published === null) return published;
    if (hold.until === null) return null;
    if (published !== entry.assumedMode && Date.now() < hold.until) return null;
    entry.modeHold = null;
    return published;
  }

  /**
   * La pregunta de eleccion que esta esperando respuesta, si hay alguna.
   *
   * **Se calcula al vuelo desde la cola, no se lleva apuntada.** Un estado
   * incremental habria que mantenerlo vivo a traves de los `reset` del
   * seguidor, y desincronizarlo significa mandarle teclas a un menu que ya no
   * esta abierto. Aca se pregunta una vez, cuando alguien responde.
   *
   * Se recorre desde el final: la ultima pregunta sin su `tool_result` es la
   * abierta. Si ya tiene resultado —porque se contesto desde la solapa CLI—
   * devuelve null, y esa es la unica defensa contra responder dos veces.
   *
   * Tambien devuelve null si la hizo un proceso anterior de la CLI (24-10-2026,
   * §5.5.3): sin resultado en el archivo, pero la CLI de ahora no tiene ese
   * menu, y las teclas caerian en su prompt. Sin proceso la pregunta sigue
   * aca, y la escritura falla con el aviso de la pestana sin CLI.
   */
  getPendingQuestion(terminalId: TerminalId): ConversationQuestionPart | null {
    const entry = this.entries.get(terminalId);
    return entry === undefined ? null : this.pendingQuestionOf(terminalId, entry);
  }

  /**
   * La pregunta leida de la pantalla que el hilo esta mostrando (§5.5.4), o
   * null. Es la que contesta un `agent.answer` con su id.
   */
  getLiveQuestion(terminalId: TerminalId): ConversationQuestionPart | null {
    return this.entries.get(terminalId)?.liveShown ?? null;
  }

  /**
   * Relee la pantalla antes de contestar la pregunta `id` (§5.5.4). `gone` si
   * nadie sigue la pestana o la pregunta ya no es la que se muestra.
   */
  async verifyLiveQuestion(terminalId: TerminalId, id: string): Promise<LiveQuestionCheck> {
    const entry = this.entries.get(terminalId);
    if (entry === undefined || entry.live === null || entry.liveShown?.toolUseId !== id) return 'gone';
    return entry.live.verify(id);
  }

  /**
   * Relee la pantalla antes de contestar una pregunta del historial (§5.5.4):
   * la que la CLI escribio antes de que se contestara. `unknown` si nadie la
   * lee (otra CLI, la pestana sin seguir, una pregunta que no se puede leer):
   * ahi se contesta como siempre. Solo con una pregunta por llamada.
   */
  async checkHistoryQuestion(
    terminalId: TerminalId,
    question: ConversationQuestionPart,
  ): Promise<LiveQuestionCheck | 'unknown'> {
    const entry = this.entries.get(terminalId);
    const item = question.questions.length === 1 ? question.questions[0] : undefined;
    if (entry === undefined || entry.live === null || item === undefined) return 'unknown';
    return entry.live.check(item);
  }

  private pendingQuestionOf(terminalId: TerminalId, entry: Entry): ConversationQuestionPart | null {
    const { events } = entry.follower.getTail(PENDING_QUESTION_LOOKBACK);
    const answered = new Set<string>();
    for (const event of events) {
      for (const part of event.parts) {
        if (part.kind === 'tool-result') answered.add(part.toolUseId);
      }
    }

    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index];
      const parts = event?.parts ?? [];
      for (let at = parts.length - 1; at >= 0; at -= 1) {
        const part = parts[at];
        if (part?.kind !== 'question') continue;
        if (answered.has(part.toolUseId)) return null;
        // La de un proceso anterior ya no espera: la CLI de ahora no tiene su menu.
        return askedBeforeLaunch(event?.at ?? 0, this.registry.launchedAtOf(terminalId)) ? null : part;
      }
    }
    return null;
  }

  /**
   * Aviso del watcher del historial de una CLI. Solo mira las sesiones de esa
   * CLI que alguien esta siguiendo.
   *
   * Que ruta es de que sesion lo decide el seguidor, y ahi vive tambien el
   * respaldo de re-apuntado: si todavia espera un archivo que no aparece y nace
   * uno con el nombre de su sesion en otra carpeta, ese es.
   */
  onHistoryChanged(agent: AgentId, filePath: string): void {
    for (const [terminalId, entry] of this.entries) {
      if (entry.agent === agent && entry.follower.noticeChange(filePath)) {
        this.schedulePoll(terminalId, entry);
      }
    }
  }

  /** Corta todo. Solo para el apagado del servidor. */
  disposeAll(): void {
    for (const entry of this.entries.values()) {
      if (entry.timer !== null) clearTimeout(entry.timer);
      this.stopFollowTicker(entry);
      entry.stopWatchingStatus?.();
      this.stopLiveQuestion(entry);
      this.closeFollower(entry);
    }
    this.entries.clear();
    for (const timer of this.idleTimers.values()) clearTimeout(timer);
    this.idleTimers.clear();
    for (const timer of this.sentTimers.values()) clearTimeout(timer);
    this.sentTimers.clear();
  }

  private schedulePoll(terminalId: TerminalId, entry: Entry): void {
    if (entry.timer !== null) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.runPoll(terminalId, entry, { silent: false });
    }, POLL_DEBOUNCE_MS);
    entry.timer.unref();
  }

  /**
   * Una lectura, encadenada a la anterior.
   *
   * `silent` es para la lectura inicial: ahi el resultado se devuelve en el
   * snapshot y avisar por evento seria mandar todo dos veces.
   */
  private runPoll(
    terminalId: TerminalId,
    entry: Entry,
    options: { silent: boolean },
  ): Promise<void> {
    const previousState = entry.follower.getState();
    const previousCodexPermissions = JSON.stringify(entry.follower.getCodexPermissionState?.() ?? null);

    entry.polling = entry.polling.then(async () => {
      // Puede haberse ido mientras esperaba su turno en la cadena.
      if (this.entries.get(terminalId) !== entry) return;

      let result;
      const withdrawnBefore = entry.follower.withdrawnFrom?.() ?? null;
      try {
        // Lo que la CLI tenga que rehacer antes de que se emita —con Claude
        // Code, releer la configuracion tras un `/model`— pasa adentro del
        // poll, para que el cliente no reciba primero el numero viejo.
        result = await entry.follower.poll();
      } catch (error) {
        // Un archivo ilegible no puede tumbar el seguimiento del resto.
        console.warn(`[conversation] couldn't read ${entry.follower.label}:`, error);
        return;
      }

      // Al terminar una lectura, la pestana pudo haberse cerrado o cambiado de sesion.
      if (this.entries.get(terminalId) !== entry) return;

      // La CLI escribio despues de deshacer: lo que escondio la app ya lo dice el archivo.
      if (withdrawnBefore !== null && entry.follower.withdrawnFrom?.() !== withdrawnBefore) {
        if (this.withdrawals.get(terminalId)?.eventId === withdrawnBefore) this.withdrawals.delete(terminalId);
      }

      /*
        Tambien en la lectura silenciosa: el snapshot que sale de ella lo lleva
        adentro, y el aviso suelto que puede salir aca antes es inofensivo —dice
        lo mismo que el snapshot que llega detras—. Los subagentes, igual.
      */
      this.refreshOpenToolCall(terminalId, entry);
      this.refreshTurnActivity(terminalId, entry);
      this.refreshSubagents(terminalId, entry);
      /*
        Lo que la app llevaba en cola y ya aparecio en el hilo sale (hito 45).
        Tambien en la lectura silenciosa: al volver a mirar una pestana, lo
        entregado mientras tanto no puede seguir en cola.
      */
      if (entry.adapter.promptQueue?.source === 'app') {
        this.appQueue.settle(terminalId, entry.follower.getTail(QUEUE_SETTLE_LOOKBACK).events);
      }
      if (this.codexQueueSessions.get(terminalId) === entry.sessionId) {
        this.codexQueue.settle(terminalId, entry.follower.getTail(QUEUE_SETTLE_LOOKBACK).events);
      }
      // Lo enviado con la CLI libre (§6.35.2), con todas las CLIs: su mensaje llego, o el agente empezo.
      this.sentPrompts.settle(terminalId, entry.follower.getTail(QUEUE_SETTLE_LOOKBACK).events);

      if (options.silent) return;

      /*
        La cola, antes de cualquier aviso: un `reset` la lleva adentro, y un
        `append` tambien si cambio con el, para que la burbuja de un mensaje
        entregado no se vaya un dibujo antes de que aparezca el mensaje.
      */
      const queue = this.takeQueueChange(terminalId);

      if (result.reset || result.added.length > 0) this.noteGrowth(terminalId, entry);

      /*
        Un mensaje que habia que esconder y el seguidor recien leyo (hito 44):
        lo que llego en esta lectura ya no se manda suelto, va el hilo entero.
      */
      const pending = this.withdrawals.get(terminalId);
      if (pending !== undefined && !pending.applied && this.applyWithdrawal(terminalId, entry)) {
        this.emit('reset', terminalId);
        return;
      }

      /*
        El modo primero, porque el `append` lo lleva adentro y tiene que ir el
        de ahora: mandarlo despues dejaria al cliente con el viejo hasta el
        mensaje siguiente. Solo cuentan las lineas de una pasada no silenciosa
        (ver `observedMode`), y por eso esto vive debajo del `return` de arriba.
      */
      const observed = this.publishedMode(entry);
      if (observed !== null) {
        entry.observedMode = observed;
        entry.modeLaunchedAt = this.registry.launchedAtOf(terminalId);
      }
      const mode = entry.observedMode ?? entry.assumedMode;

      if (result.reset) {
        this.emit('reset', terminalId);
        return;
      }
      // Un `append` vacio si solo cambio el uso: los tokens de un paso llegan
      // al cerrarlo, despues de sus eventos (`PollResult.usageChanged`).
      if (result.added.length > 0 || result.usageChanged === true) {
        this.emit('append', terminalId, result.added, entry.follower.getUsage(), mode, queue ?? undefined);
      } else if (queue !== null) {
        this.emit('queue', terminalId, queue);
      }
      // La pregunta que llego al historial antes de contestarse deja de ir sola (§5.5.4).
      if (result.added.length > 0 && entry.liveShown !== null) this.refreshLiveQuestion(terminalId, entry);
      if (result.turns.length > 0) this.emit('turns', terminalId, result.turns);
      // Un plan nuevo: la solapa lo muestra sin que nadie tenga que recargar.
      const plans = entry.adapter.history.plans;
      if (result.plans.length > 0 && plans !== null) {
        this.emit(
          'plans',
          terminalId,
          await plans.describe(planTargetOf(entry), entry.follower.getPlanFiles()),
        );
      }
      if (result.parts.length > 0) this.emit('parts', terminalId, result.parts);

      const codexPermissions = entry.follower.getCodexPermissionState?.() ?? null;
      if (previousCodexPermissions !== JSON.stringify(codexPermissions)) {
        this.emit('codexPermissions', terminalId, codexPermissions);
      }

      // Y el aviso suelto, para el caso que no trae mensajes: uno cambia el
      // modo y quiere ver que cambio, sin escribirle nada al agente. Una CLI
      // sin ciclo no tiene modo que avisar.
      if (mode !== null && mode !== entry.announcedMode) {
        entry.announcedMode = mode;
        this.emit('mode', terminalId, mode);
      }

      const nextState = entry.follower.getState();
      if (nextState !== previousState) this.emit('state', terminalId, nextState);
    });

    return entry.polling;
  }
}
