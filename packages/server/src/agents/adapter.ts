/**
 * La interfaz de un adaptador de CLI.
 *
 * Todo lo que el servidor sabe de una CLI concreta —como se lanza, que entorno
 * necesita, donde guarda su historial, como se lee, como avisa su estado— vive
 * detras de esto. El codigo generico (registro de terminales, hub de
 * conversaciones, indice, socket) habla con un `AgentAdapter` y no nombra
 * ninguna CLI.
 *
 * Tres reglas que cada adaptador cumple, y que la interfaz no puede imponer
 * sola:
 *
 *  - **El entorno nunca gana variables.** `environment()` solo puede quitar, y
 *    cada quita que el usuario tenga que conocer se declara como `notice`. Nada
 *    de autenticacion, jamas (regla 2.1).
 *  - **El historial nativo se lee y no se escribe.** Cada fuente declara lo que
 *    lee de la carpeta de su CLI; ninguna escribe ahi.
 *  - **Una capacidad es una medida, no una promesa.** Lo que el adaptador no
 *    declara, la interfaz lo esconde.
 */

import type {
  AnswerSelection,
  AgentCapabilities,
  AgentDefaults,
  AgentId,
  CodexPermissionState,
  ContextUsage,
  ConversationEvent,
  ConversationImageSource,
  ConversationPart,
  ConversationQuestionItem,
  ConversationState,
  ConversationSubagent,
  EnvironmentNoticeId,
  ImageReferenceStyle,
  PermissionMode,
  PlanContent,
  PlanLimitWindow,
  QueuedPrompt,
  ServerText,
  SessionPlan,
  SessionSummary,
  StatusLineSetupInfo,
  TerminalActivity,
  TerminalOfflineReason,
} from '@agent-workbench/shared';
import type { CliLocation } from './locate.js';
import type { EventLimits } from './transport-limits.js';

// ---- Localizacion -----------------------------------------------------------

export type { CliLocation } from './locate.js';

// ---- Lanzamiento ------------------------------------------------------------

export interface LaunchInput {
  location: CliLocation;
  cwd: string;
  /** Sesion que YA existe en el historial nativo y se reanuda. */
  resumeSessionId: string | null;
  /**
   * Id que la app propone para una sesion nueva. Lo usa quien declara
   * `sessionIdAtLaunch`; el resto lo ignora. Al despertar una pestana sin
   * archivo es el id que la pestana ya tenia.
   */
  proposedSessionId: string;
  /**
   * Un uuid por lanzamiento, que pone el registro de terminales. El adaptador lo
   * usa para nombrar lo suyo de ese proceso y reconocerlo en `onSpawned`:
   * Antigravity CLI escribe su log en un archivo por lanzamiento (hito 27).
   */
  launchToken: string;
  /**
   * Hito 49. true en una pestana de revision: la CLI arranca en su modo de solo
   * lectura (`capabilities.readOnlyLaunch`). Solo lo usa la que lo declara; la
   * que no, lanza como siempre. Ausente, como siempre.
   */
  readOnly?: boolean;
  /**
   * Hito 60 (§4.8.2). El esfuerzo con que arranca la CLI, uno de los que declara
   * en `capabilities.launchEfforts`: el registro lo elige de Ajustes y lo valida
   * antes. Solo lo usa la que lo declara. Ausente, como siempre.
   */
  effort?: string;
  /**
   * Hito 61 (§4.8.3). El modelo con que empieza la conversacion, uno de los que
   * la CLI declara en `capabilities.launchModels`. Solo llega a una conversacion
   * que empieza: el registro no lo pide al reanudar, porque una conversacion
   * reanudada sigue con el ultimo modelo que uso. Ausente, como siempre.
   */
  model?: string;
  /**
   * Hito 68. El modo de permiso con que arranca la CLI (incluyendo
   * `bypassPermissions` para `--dangerously-skip-permissions`), uno de los que
   * declara en `capabilities.launchModes`. Nunca se usa si `readOnly` es true.
   */
  mode?: PermissionMode;
}

export type LaunchSession =
  | { kind: 'known'; sessionId: string }
  /**
   * La CLI pone el id y se descubre despues: la pestana nace con `sessionId ''`
   * y el gancho de `onSpawned` lo avisa con `reportSessionId`. Es lo que
   * devuelve Codex en una sesion nueva.
   */
  | { kind: 'discover' };

export interface LaunchPlan {
  /** Lo ejecutable, igual que `LaunchSpec` de pty-session. `prefixArgs` ya incluidos. */
  file: string;
  args: readonly string[];
  session: LaunchSession;
}

export interface AgentEnvironment {
  /** Copia del entorno base, con lo que el adaptador quita. Nunca agrega. */
  env: Record<string, string>;
  /** Aviso si quito algo que el usuario tiene que saber. */
  notice: EnvironmentNoticeId | null;
}

/** Lo que recibe el gancho posterior al lanzamiento. */
export interface SpawnedContext {
  terminalId: string;
  /** `''` si la sesion se descubre despues (`LaunchSession` de tipo `discover`). */
  sessionId: string;
  /** El `cwd` de la pty. Con el se casa una sesion descubierta con su pestana. */
  cwd: string;
  /** true si ESTE lanzamiento es una reanudacion, no si la pestana dice `resumed`. */
  resumed: boolean;
  /** Pid del proceso de la pty. Con un shim `.cmd` es el del interprete. */
  pid: number;
  /** Epoch ms del lanzamiento. Punto de partida para descubrir una sesion. */
  launchedAt: number;
  /** El mismo `launchToken` que recibio `launch` para este proceso. */
  launchToken: string;
  readOutput(): string;
  /** Pantalla emulada de esta terminal, si el proceso sigue vivo. */
  watchScreen?(): import('../pty-screen.js').PtyScreen | null;
  /** false si la terminal ya no esta. */
  write(data: string): boolean;
  onDone(outcome: string): void;
  /**
   * Avisa el id de sesion descubierto despues de lanzar. Lo implementa el
   * registro de terminales; ninguna CLI con `sessionIdAtLaunch` lo llama.
   */
  reportSessionId(sessionId: string): void;
  /**
   * La CLI de este lanzamiento no puede seguir aunque el proceso viva: la
   * pestana queda sin conexion con ese motivo hasta el proximo, y la vista
   * ofrece relanzar. Lo usa Antigravity cuando no pudo validar la cuenta al
   * abrir (§12.21). Opcional: un registro anterior no lo tiene.
   */
  reportOffline?(reason: TerminalOfflineReason): void;
  /**
   * Solo servidor: true cuando la app acaba de crear o recrear la carpeta de
   * una rama aparte de un proyecto del usuario y abre o relanza la CLI ahi.
   * Nunca llega desde el cliente.
   */
  autoTrust?: boolean;
}

/**
 * Lo que devuelve el gancho posterior al lanzamiento.
 *
 * Cuatro momentos distintos, y por eso cuatro miembros: soltarlo sin mas,
 * avisarle que el proceso termino, que alguien escribio en la pty, y que texto
 * le mando la app. Los tres ultimos son opcionales: el contestador del dialogo
 * de reanudar de Claude Code solo necesita el primero. Como el registro
 * reparte cada momento lo explica `launch-hook-slot.ts`.
 */
export interface LaunchHook {
  /**
   * Suelta el gancho ya: cierre de la pestana, apagado del servidor, o un
   * lanzamiento nuevo sobre la misma pestana. Sin pasadas finales: en el
   * apagado los adaptadores se liberan antes que las pestanas, y una pasada
   * que corre despues no encuentra a nadie a quien avisar.
   */
  cancel(): void;
  /**
   * El proceso de la CLI termino y la pestana todavia existe. Es la ultima
   * oportunidad de mirar lo que dejo escrito al salir; despues el gancho se
   * suelta solo. Sin este miembro, el registro llama `cancel`.
   */
  onExit?(): void;
  /**
   * Alguien escribio en la pty: teclas del usuario, o un envio de la app. El
   * gancho sigue vivo. Sin este miembro, el registro llama `cancel`: es la
   * regla del contestador de Claude Code, que en cuanto otro escribe ya no sabe
   * como quedo el menu. Un gancho que tiene que durar mientras se escribe —el
   * que descubre la sesion de una CLI que pone el id ella misma, y que se entera
   * justamente por lo que se escribe— lo declara, aunque no haga nada.
   *
   * `data` es lo que se escribe, tal cual. Nacio con el descubrimiento de la
   * sesion de OpenCode (hito 26), que decidia por un Enter tecleado cual de dos
   * pestanas envio primero; ese descubrimiento se borro en el hito 29, cuando
   * la sesion paso a crearse por API. El miembro se queda porque es generico:
   * a Antigravity CLI (27) le alcanza con que exista.
   */
  onInput?(data: string): void;
  /**
   * Texto que la app va a escribir en la pty (cuadro de escritura o nota). Llega
   * **antes** de la primera escritura: quien lo busca en el historial de la CLI
   * no puede encontrar el archivo antes que el texto.
   */
  onSubmitted?(text: string): void;
}

// ---- Historial ----------------------------------------------------------------

export interface HistoryRoot {
  /** Absoluta. */
  path: string;
  /** `depth` de chokidar. */
  depth: number;
  /** Filtro de eventos del watcher. */
  accepts(filePath: string): boolean;
  /**
   * Filtro del **recorrido**: true si el watcher no tiene que entrar ni mirar
   * esa ruta. Ausente: se recorre todo hasta `depth`, como siempre.
   *
   * `accepts` decide que avisos llegan, pero no por donde camina chokidar para
   * encontrarlos: con profundidad 3 entra en cada subcarpeta, les hace `stat` y
   * deja un `fs.watch` en cada una. Existe por la CLI que guarda, al lado del
   * historial que se lee, carpetas que la app no abre nunca (hito 27, M2).
   *
   * Recibe la ruta tal como la arma chokidar —con `/` tambien en Windows— y a
   * veces sin saber todavia si es carpeta: tiene que decidir por la forma de la
   * ruta sola.
   */
  ignore?: (filePath: string) => boolean;
  awaitWriteFinish: { stabilityThreshold: number; pollInterval: number } | false;
  /**
   * Como enterarse de los cambios de esta raiz sin chokidar. Si esta, el
   * watcher no crea ningun chokidar ni sondea la raiz: se suscribe aca, recibe
   * la ruta que la fuente decida avisar (que igual pasa por `accepts`) y guarda
   * lo que devuelve para desuscribirse al cerrar.
   *
   * Existe por las fuentes que no son un archivo por sesion (hito 26): una base
   * compartida que otro proceso mantiene abierta y escribe, donde un watcher de
   * archivos avisa tarde o nunca y lo que sirve es un sondeo propio.
   */
  watch?: (onChange: (filePath: string) => void) => () => void;
}

/** Una sesion enumerada, sin leer su contenido. */
export interface HistoryItem {
  /** Opaca para el indice. Claude Code: ruta absoluta del `.jsonl`. */
  ref: string;
  sessionId: string;
  /** Agrupador nativo. Claude Code: la carpeta-slug. Respaldo del `cwd`. */
  group: string;
  mtimeMs: number;
  sizeBytes: number;
}

/** JSON serializable. Va a la cache del indice tal cual. */
export type HistoryExtra = Record<string, unknown>;

/** Lo que el indice guarda de cada sesion y completa al emitir. */
export type ScannedSummary = Omit<SessionSummary, 'agent' | 'cwd' | 'archived' | 'storage' | 'partial' | 'worktree'>;

export interface ScannedSession {
  /**
   * El `cwd` del archivo, o null si no trae. Es la clave del proyecto, y el
   * `cwd` del resumen salvo que `resumeCwd` diga otro.
   */
  cwd: string | null;
  /**
   * Con que `cwd` se reanuda, cuando no es `cwd`. Ausente o null: el mismo.
   *
   * Existe porque no toda CLI reanuda donde empezo. Codex compara la carpeta
   * de la pty con la del **ultimo** turno y, si difieren, abre un dialogo para
   * elegir; el proyecto, en cambio, es donde nacio la sesion. Son dos datos y
   * viajan separados.
   */
  resumeCwd?: string | null;
  /** Sin `agent`, `cwd`, `archived`, `storage` ni `partial`: los pone el indice. */
  summary: ScannedSummary;
  extra: HistoryExtra;
}

/**
 * Los documentos markdown que una conversacion escribio.
 *
 * Lo que va y viene son **refs opacas** que arma el propio adaptador, nunca
 * rutas: la raiz de cada una la pone el, y la vuelve a resolver antes de abrir
 * nada (CLAUDE.md 2.4). Desde el hito 31 recibe ademas la pestana, porque dos
 * de las tres raices salen de ella: el `cwd` del proyecto y la carpeta temporal
 * de esa sesion.
 */
/**
 * La pestana cuyos documentos se leen. `scratchRoots`: las carpetas temporales
 * que anuncio la conversacion, de la mas nueva a la mas vieja; solo las da una
 * CLI que las anuncia (Claude Code, §4.18).
 */
export interface PlanTarget {
  cwd: string;
  sessionId: string;
  scratchRoots?: readonly string[];
}

export interface PlanSource {
  describe(target: PlanTarget, refs: readonly string[]): Promise<SessionPlan[]>;
  read(target: PlanTarget, ref: string): Promise<PlanContent | null>;
  /**
   * Donde esta en el disco un plan que es un archivo, ya validado, para
   * preguntar si cambio (Hito 65, §6.31). null si no es un archivo (un plan de
   * Codex dentro de la conversacion). Opcional: sin esto, no se pregunta.
   */
  locate?(target: PlanTarget, ref: string): Promise<string | null>;
}

export interface EventPage {
  events: ConversationEvent[];
  hasMore: boolean;
}

/** Cuanto tardo un turno que ya se habia entregado. */
export interface TurnUpdate {
  eventId: string;
  durationMs: number;
}

/**
 * Las partes de un evento que ya se habia entregado, rehechas.
 *
 * Mismo caso que `TurnUpdate` y por el mismo motivo: la linea `attachment` con
 * la imagen llega **despues** del mensaje que la lleva. Casi siempre en la
 * linea inmediatamente siguiente —medido: 17 de 17— y por lo tanto en la misma
 * lectura, pero un poll puede caer justo en el medio.
 */
export interface PartsUpdate {
  eventId: string;
  parts: ConversationPart[];
}

export interface PollResult {
  /** true si el archivo se reemplazo: el cliente tiene que rehacer su vista. */
  reset: boolean;
  added: ConversationEvent[];
  /**
   * Duraciones de turnos ya entregados.
   *
   * Van aparte de `added` porque llegan **despues** del mensaje al que
   * pertenecen: la CLI escribe la duracion en la linea siguiente, que casi
   * siempre cae en la misma lectura, pero no siempre. Reenviar el evento entero
   * obligaria al cliente a deduplicar; una actualizacion suelta se aplica y
   * ya.
   */
  turns: TurnUpdate[];
  /**
   * Planes que esta conversacion nombro y no estaban antes.
   *
   * Van aparte de los eventos porque no son una tarjeta del hilo: el plan se ve
   * en su propia solapa, y lo que lo anuncia en el JSONL —una linea `plan_mode`
   * o un `Write` a la carpeta de planes— ya se dibuja como lo que es.
   */
  plans: string[];
  /** Eventos ya entregados a los que se les agrego una imagen adjunta. */
  parts: PartsUpdate[];
  /**
   * true si el uso cambio sin que llegara ningun evento nuevo.
   *
   * Existe por la CLI que escribe los tokens de un paso al **cerrarlo**, cuando
   * su texto y sus herramientas ya se entregaron (hito 26): esa lectura no trae
   * eventos, y como el uso viaja pegado a un `append`, la barra se quedaba un
   * paso atras hasta el mensaje siguiente. El hub manda entonces un `append`
   * vacio con el uso nuevo. Ausente es false: Claude Code y Codex no la ponen.
   */
  usageChanged?: boolean;
}

export interface LoadedImage {
  mediaType: string;
  /** base64, tal como estaba en el archivo. */
  data: string;
}

/**
 * Seguimiento de UNA sesion.
 *
 * Es exactamente lo que el hub usa del seguidor, mas lo que el hub hacia por
 * fuera con la configuracion (ahora adentro de `start` y `poll`).
 */
export interface SessionFollower {
  /** Para logs. Claude Code: la ruta del archivo. */
  readonly label: string;
  /**
   * Antes de la primera lectura. Claude Code: lee la configuracion y fija el
   * alias, para que el medidor no muestre 200k y despues 1M. No lanza.
   */
  start(): Promise<void>;
  /**
   * Lee lo nuevo. Claude Code: si paso un `/model`, relee la configuracion y
   * rehace modelo y ventana ANTES de devolver. Lanza si el origen es ilegible.
   */
  poll(): Promise<PollResult>;
  getState(): ConversationState;
  getUsage(): ContextUsage;
  /** Effective Codex permission settings from the rollout, when available. */
  getCodexPermissionState?(): CodexPermissionState | null;
  getPermissionMode(): PermissionMode | null;
  getTail(limit: number): EventPage;
  getPageBefore(beforeEventId: string, limit: number): EventPage;
  /** Planes nombrados por la conversacion, en orden. [] si no hay capacidad. */
  getPlanFiles(): readonly string[];
  /**
   * Las carpetas temporales que anuncio la conversacion (Claude Code, §4.18),
   * para `PlanTarget.scratchRoots`. Opcional: las demas CLIs no tienen.
   */
  getScratchRoots?(): readonly string[];
  readImage(
    eventId: string,
    index: number,
    source: ConversationImageSource,
  ): Promise<LoadedImage | null>;
  /**
   * Aviso del watcher de SU adaptador. true si hay que releer.
   * Claude Code: la ruta es la suya, o es el re-apuntado de respaldo.
   */
  noticeChange(filePath: string): boolean;
  /**
   * La ruta del archivo que lee, o null si todavia no tiene. Opcional: lo
   * declara la CLI cuyo watcher no ve lo que se agrega (`followPollMs`), para
   * que la barra se entere por el hub de lo que el watcher no avisa (§10.10).
   * Hoy, Codex.
   */
  readonly sourcePath?: string | null;
  /**
   * La CLI pudo haber pasado la sesion a otro archivo: buscarlo otra vez en la
   * proxima lectura, sin esperar al watcher. Lo llama quien acaba de volver
   * atras con el menu de la CLI (hito 64): Codex escribe lo que sigue en una
   * pagina nueva (§10.26). Ausente: la sesion vive siempre en el mismo archivo.
   */
  lookAgain?(): void;
  /**
   * Esconde desde ese mensaje del usuario en adelante, porque la CLI lo
   * deshizo y todavia no escribio nada que lo diga (hito 44, §4.16): lo
   * devolvio a su caja al detenerlo antes de que el agente hiciera algo, o se
   * volvio a antes de el con su menu de rewind. true si cambio lo que se ve.
   * Lo que la CLI escriba despues manda. Ausente: la CLI no deshace mensajes.
   */
  withdrawFrom?(eventId: string): boolean;
  /** El mensaje desde el que se escondio, mientras la CLI no escriba otra cosa; null si no hay. */
  withdrawnFrom?(): string | null;
  /**
   * true si la conversacion tiene una llamada a herramienta sin resultado,
   * hecha por el proceso lanzado en `launchedAt` (epoch ms) o despues.
   *
   * Existe por las CLIs que no publican su estado: con una llamada abierta
   * pueden estar mostrando un menu de aprobacion, y un mensaje del cuadro de
   * escritura llegaria como teclas a ese menu —el Enter final aprueba—. Una
   * llamada de un proceso anterior quedo huerfana al relanzar y no bloquea.
   * Una CLI que si publica su estado devuelve false: ahi manda el estado. La
   * que lo publica solo con algo configurado devuelve false solo si esta
   * pestana ya publico algo (hito 27, R27-1).
   */
  hasOpenToolCall(launchedAt: number): boolean;
  /**
   * true si la conversacion tiene un turno abierto (empezado y sin terminar),
   * del proceso lanzado en `launchedAt` (epoch ms) o despues. Hito 52: lo
   * declara la CLI que no publica si trabaja (Codex, §10.13), y lo pregunta el
   * reloj de los mensajes programados antes de escribir. Un turno de un proceso
   * anterior quedo huerfano y no cuenta. Ausente: la CLI publica su estado.
   */
  hasOpenTurn?(launchedAt: number): boolean;
  /**
   * Los subagentes lanzados por el proceso de `launchedAt` (epoch ms) o despues
   * que todavia no terminaron, en orden de lanzamiento (§4.15).
   *
   * Uno de un proceso anterior murio con el y no va a avisar nunca que termino:
   * sin el corte quedaria "trabajando" para siempre. Ausente: la CLI no dice
   * cuando termina un subagente, y el hilo no muestra ninguno. Hoy solo lo
   * declara Claude Code, que es la que se midio.
   */
  runningSubagents?(launchedAt: number): readonly ConversationSubagent[];
  /**
   * Hito 45 (§6.35). Los mensajes del usuario que esperan en la cola de la CLI,
   * del proceso lanzado en `launchedAt` (epoch ms) o despues, en orden. Lo
   * declara el seguidor de la CLI cuyo historial dice la cola
   * (`PromptQueueSupport.source` `session`): Claude Code por su JSONL
   * (§4.4.3), OpenCode por su base (§11.13). La cola vive en el proceso, y uno
   * de un proceso anterior murio con ella. Ausente: la cola no sale de aca.
   */
  queuedPrompts?(launchedAt: number): readonly QueuedPrompt[];
  /**
   * Las rutas de las imagenes de un mensaje de `queuedPrompts`, por su id y en
   * orden, para la burbuja (§6.35, 10-12-2026). Las lee el hub con el guardia
   * de lo pegado (`pasted-image.ts`). null si ya no espera. Ausente: la cola
   * de esta CLI no nombra imagenes por ruta (OpenCode las tiene en el evento,
   * `QueuedPrompt.eventId`).
   */
  queuedImagePaths?(promptId: string): readonly string[] | null;
  /**
   * Suelta lo que el seguidor dejo abierto con `FollowOptions.keepOpen`. Lo
   * llama el hub al dejar de seguir la sesion. No lanza. Ausente: no deja nada
   * abierto.
   */
  close?(): Promise<void>;
  /**
   * Hito 54 (§6.38). La pestana se mudo a otra carpeta con la misma sesion.
   * true si el seguidor sigue el mismo archivo desde `cwd` sin reabrirlo; false
   * si no puede, y el hub arma uno nuevo. Ausente: siempre uno nuevo. Lo declara
   * la CLI que se puede mudar (`moveToWorktree`).
   */
  retarget?(cwd: string): Promise<boolean>;
}

/**
 * Hito 28. Como se lee una sesion fuera del hilo (la copia propia).
 *
 * Sin opciones todo sale como siempre: los topes de transporte y el tope de
 * eventos del seguidor. El hub pide solo `keepOpen`.
 */
export interface FollowOptions {
  /** Ausente: `TRANSPORT_LIMITS`. */
  limits?: EventLimits;
  /** Tope de eventos en memoria. Ausente: el del seguidor (4 000). `Infinity`: sin tope. */
  maxEvents?: number;
  /**
   * Dejar el archivo de la sesion abierto entre lecturas (§4.11.1), y quien lo
   * pide lo suelta con `SessionFollower.close`. Lo pide solo el hub, que sigue
   * la sesion mientras alguien la mira; un seguidor de una sola lectura lo
   * dejaria abierto sin que nadie lo cierre. Hoy lo cumple Claude Code; las
   * demas lo ignoran y abren el archivo en cada lectura.
   */
  keepOpen?: boolean;
}

export interface HistorySource {
  roots(): readonly HistoryRoot[];
  /** Todo lo que hay, en orden estable. null si la raiz no existe. */
  list(): Promise<HistoryItem[] | null>;
  /**
   * Hito 28. false si la raiz del historial no existe en disco. Ausente: vale lo
   * que dice `list()`, que devuelve null solo cuando la raiz falta.
   *
   * Existe por la fuente cuyo `list()` tambien da null cuando no pudo leer (una
   * base ocupada, una carpeta ilegible): sin esto, todas sus sesiones
   * aparecerian como "copia" mientras dura el problema.
   */
  rootExists?(): Promise<boolean>;
  /**
   * Hito 28. true si `follow` respeta `FollowOptions`: con `limits` y
   * `maxEvents` entrega la sesion con esos topes y sin paginar.
   *
   * Es una declaracion y no se deduce: un seguidor que ignora las opciones
   * entrega textos recortados a los topes de transporte sin que nada lo delate,
   * y la copia guardaria eso como si fuera la sesion entera. La copia solo lee
   * las fuentes que lo declaran.
   */
  readonly wholeRead?: true;
  /**
   * Que sesiones pudo cambiar un aviso del watcher. null si la ruta no es de
   * esta fuente.
   *
   * Es una lista, y asincrona, porque no toda CLI escribe un archivo por sesion:
   * con una base compartida, un cambio no dice cual cambio y hay que
   * preguntarle. Claude Code devuelve la propia ruta.
   */
  changedRefs(filePath: string): Promise<readonly string[] | null>;
  /** Estado actual de una ref. null si ya no existe. */
  item(ref: string): Promise<HistoryItem | null>;
  /**
   * Resumen de una sesion. null si el archivo existe pero no es una sesion que
   * se liste (con Codex: una lanzada por otra app, o un formato que no se lee).
   * El indice no la agrega ni la guarda en la cache: se vuelve a mirar en cada
   * escaneo, que para un punado de archivos cuesta menos que marcarla.
   * Lanza si el archivo es ilegible.
   */
  scan(item: HistoryItem): Promise<ScannedSession | null>;
  /** Una entrada salio valida de la cache: el adaptador recupera lo que aprendia al escanearla. */
  restored(item: HistoryItem, extra: HistoryExtra): void;
  /** ¿Hay algo que reanudar? Decide entre reanudar y sesion nueva al despertar. */
  exists(cwd: string, sessionId: string): Promise<boolean>;
  /** `options` ausente: como la sigue el hub. Ver `FollowOptions` y `wholeRead`. */
  follow(target: { cwd: string; sessionId: string }, options?: FollowOptions): SessionFollower;
  readonly plans: PlanSource | null;
  /**
   * Cada cuantos ms el hub relee una sesion que alguien sigue, ademas de los
   * avisos del watcher. null: solo los avisos.
   *
   * Existe por las CLIs que escriben su historial con el archivo abierto todo
   * el turno. En Windows eso no genera avisos: NTFS no actualiza la fecha de
   * modificacion hasta cerrar el handle, y el watcher ve nacer el archivo pero
   * no lo que se le agrega (medido con Codex en la verificacion de cierre del
   * hito 25: el hilo se quedaba en el primer mensaje). Releer es un `stat` y
   * los bytes nuevos, si hay.
   */
  readonly followPollMs: number | null;
}

// ---- Estado del proceso -------------------------------------------------------

export interface AgentStatus {
  /**
   * Ya traducido. Un valor nativo desconocido es 'busy'.
   *
   * 'unknown': la fuente existe pero no dice nada de esta sesion (todavia). Pasa
   * con la CLI que publica su estado solo si el usuario configuro algo (hito
   * 27): sin eso no esta parada ni trabajando, simplemente no se sabe.
   */
  activity: 'busy' | 'idle' | 'waiting' | 'unknown';
  /** Etiqueta cruda cuando `activity` es 'waiting'; null si no la trae. */
  waitingFor: string | null;
}

export interface StatusSource {
  /**
   * `listener(null)` = no hay proceso registrado. El registro lo pinta 'offline'.
   *
   * Con `offlineReason` (hito 29, M2), el null tiene un motivo que la vista
   * dice: `server-closed` es el servidor de la CLI que termino sin que la app lo
   * pidiera, con la pestana todavia enganchada a el. Solo lo manda la CLI que
   * atiende sus pestanas por un servidor propio (OpenCode).
   */
  subscribe(
    sessionId: string,
    listener: (status: AgentStatus | null, offlineReason?: TerminalOfflineReason) => void,
  ): () => void;
  /** true si llego a "lista para recibir" dentro del plazo. */
  waitUntilReady(sessionId: string, timeoutMs: number): Promise<boolean>;
  /**
   * Relee ya lo que la CLI publica de esa sesion y avisa a sus suscriptores lo
   * que cambio. Ausente: solo el sondeo (Claude Code). Existe por la guarda de
   * un envio a una CLI cuya confirmacion abierta aprueba un Enter (hito 27,
   * R27-2): tiene que preguntar al archivo, no a la ultima vuelta del sondeo.
   */
  refresh?(sessionId: string): Promise<void>;
  /**
   * Informa una actividad de turno leida del historial cuando la pantalla no
   * distingue bien entre una respuesta en curso y el compositor idle. Una
   * espera visible sigue teniendo prioridad.
   */
  setTurnOpen?(sessionId: string, open: boolean): void;
  /**
   * true si algun proceso vivo de la CLI tiene esa conversacion abierta ahora
   * (hito 51, §6.39). Lo pregunta el reloj de los mensajes programados antes de
   * abrir una pestana dormida: si otro proceso la tiene (otra instancia de la
   * app, una terminal suelta), abrirla serian dos procesos escribiendo el mismo
   * historial. Ausente: la CLI no lo dice, y esa CLI no declara `scheduledSend`.
   */
  isOpen?(sessionId: string): Promise<boolean>;
  dispose(): void;
}

// ---- Preguntas por API ----------------------------------------------------------

/**
 * Como termino un intento de contestar por API (hito 29, D10):
 *
 *  - `answered`: la CLI acepto la respuesta.
 *  - `not-pending`: esa pregunta no esta abierta (ya se contesto, se rechazo, o
 *    la sesion no es de este arranque). No se mando nada.
 *  - `invalid`: lo elegido no describe una respuesta a esa pregunta. No se mando
 *    nada.
 *  - `no-free-text`: se escribio una respuesta a una pregunta que no la acepta
 *    (B4). La tarjeta ofrece escribir siempre; la CLI dice si se puede. No se
 *    mando nada.
 *
 * Un fallo de la CLI al contestar (una ruta que no existe, un error) lanza.
 */
export type QuestionAnswerOutcome = 'answered' | 'not-pending' | 'invalid' | 'no-free-text';

/**
 * Contestar la pregunta abierta por la API de la CLI, sin teclas (capacidad
 * `questionCards` en una CLI que las contesta asi).
 *
 * Recibe la carpeta ademas de la sesion (A1): la CLI que separa sus proyectos
 * por carpeta no encuentra la pregunta sin ella.
 */
export interface QuestionChannel {
  answer(
    target: { cwd: string; sessionId: string },
    toolUseId: string,
    selections: readonly AnswerSelection[],
  ): Promise<QuestionAnswerOutcome>;
}

// ---- Mensajes en cola que la CLI devuelve a su editor ---------------------------

/** Un mensaje que la app escribio en la pty de una pestana. */
export interface QueuedSubmission {
  /** El texto tal como se pego, con las lineas de sus adjuntos. */
  text: string;
  /**
   * El texto del cuadro, sin las referencias a sus adjuntos (hito 44). Es lo
   * que vuelve al cuadro cuando la CLI devuelve el mensaje entero. Ausente: el
   * de `text`.
   */
  original?: string;
  /** Epoch ms de cuando termino de escribirse. */
  at: number;
}

/**
 * Hito 43. Presente en la CLI que, al interrumpir un turno, **devuelve a su
 * propio editor** los mensajes que tenia en cola en vez de entregarlos (medido
 * con Pi, CLAUDE.md 16.5). Sin hacer nada, el mensaje siguiente del cuadro se
 * pegaria a continuacion y saldrian los dos juntos.
 *
 * Con esto, cuando el usuario interrumpe **desde la app** y habia mensajes
 * suyos sin entregar, el socket vacia el editor de la CLI con una tecla
 * (`buildClearEditorKeys`, `pty-input.ts`) y le devuelve ese texto al cuadro
 * (`composer.prefill`). La decision —y sus tiempos— vive en `queued-submits.ts`;
 * el adaptador solo dice que llego a la sesion y que no.
 */
export interface QueuedSubmitSource {
  /**
   * Separacion minima entre dos teclas de vaciar, tambien las que teclee el
   * usuario: con Pi, dos Ctrl+C seguidos la cierran.
   */
  readonly clearGapMs: number;
  /**
   * Que devuelve la CLI, y con que aviso vuelve al cuadro: Pi, los mensajes que
   * tenia en cola (`returned-by-cli`); Claude Code, el mensaje que se detuvo
   * antes de que el agente hiciera nada (`stopped-early`, hito 44).
   */
  readonly returnReason: 'returned-by-cli' | 'stopped-early';
  /**
   * Lee el historial de esa sesion en el acto. `settled`: el turno ya quedo
   * cerrado despues de `interruptedAt` (epoch ms), o sea que la CLI ya devolvio
   * lo que iba a devolver. `undelivered`: los textos de `submissions` que la
   * CLI devolvio a su editor. `withdrawn`: los mensajes que eso deshizo y el
   * hilo tiene que esconder (Claude Code los escribe al mandarlos). `pending`:
   * todavia no se puede decir que no hay nada, aunque hoy no haya nada que
   * devolver (Claude Code escribe su historial en tandas, y la linea del
   * mensaje puede no estar en disco todavia). Nunca lanza.
   */
  check(
    target: { cwd: string; sessionId: string },
    submissions: readonly QueuedSubmission[],
    interruptedAt: number,
  ): Promise<{ settled: boolean; undelivered: readonly string[]; withdrawn?: readonly string[]; pending?: boolean }>;
}

// ---- La cola de mensajes que esperan en la CLI (hito 45) -----------------------

/**
 * Como se fuerza que el agente lea ya lo que espera en la cola (§6.35). Las
 * teclas las arma `pty-input.ts` (`buildForceSendKeys`): el adaptador solo dice
 * cual.
 *
 *  - `ctrl-x-ctrl-s`: la tecla de "enviar ya" de Claude Code (medida, §4.4.3).
 *  - `alt-m`: la de Antigravity (§12.13).
 *  - `interrupt-and-resend`: la CLI no tiene esa tecla (Pi, §16.18). Se detiene
 *    como con el boton Detener, y lo que la CLI devuelve a su editor se vacia y
 *    se manda de nuevo.
 */
export type ForceSendMethod = 'ctrl-x-ctrl-s' | 'alt-m' | 'interrupt-and-resend';

/**
 * Hito 45. Presente en la CLI que deja en cola lo que se le escribe con el
 * agente trabajando, y donde la app sabe ver esa cola.
 */
export interface PromptQueueSupport {
  /**
   * De donde sale la cola:
   *
   *  - `session`: la dice el historial, y el seguidor declara `queuedPrompts`
   *    (Claude Code, OpenCode). Tambien se ve lo escrito en la solapa CLI.
   *  - `app`: la CLI no la escribe en ningun lado (Pi, Antigravity). Es lo que la
   *    app le mando con el agente trabajando, hasta que aparece en el hilo.
   */
  readonly source: 'session' | 'app';
  /** Como se fuerza el envio, o null si no hay forma medida. Va igual que `capabilities.forceSend`. */
  readonly forceSend: ForceSendMethod | null;
}

// ---- Sacar la cola para editarla (§6.35.1) --------------------------------------

/** Lo que el socket le da al driver que saca la cola de la CLI. */
export interface QueueEditContext {
  /** La sesion de la pestana: Claude Code lee ahi lo que la CLI saco. null si no tiene. */
  target: { cwd: string; sessionId: string } | null;
  /**
   * Lo que la app lleva en cola (`PromptQueueSupport.source` `app`), en orden y
   * entero: es lo que vuelve al cuadro. Vacio si la cola la dice el historial.
   */
  queued: readonly string[];
  /** Epoch ms de la ultima tecla de vaciar que paso por esa pty (`queued-submits.ts`), o null. */
  lastClearKeyAt: number | null;
}

/**
 * Por que no se pudo. Salvo `not-cleared`, el mensaje no quedo en la caja de
 * la CLI: sigue en la cola, o la CLI ya lo habia entregado.
 *
 *  - `editor-busy`: la caja de la CLI tiene texto. No se escribio nada.
 *  - `no-queue-on-screen`: la CLI no muestra nada en cola. No se escribio nada.
 *  - `not-restored`: la tecla no saco nada a la caja.
 *  - `delivered`: la CLI ya lo habia entregado; lo que la tecla trajo (el
 *    mensaje anterior del historial) se vacio.
 *  - `not-cleared`: salio de la cola, pero la caja no quedo vacia: esta ahi.
 *  - `gone`: la terminal ya no estaba.
 */
export type QueueEditFailure = 'editor-busy' | 'no-queue-on-screen' | 'not-restored' | 'delivered' | 'not-cleared' | 'gone';

export type QueueEditOutcome =
  | {
      kind: 'done';
      /** Lo que salio de la cola, en orden. Vacio: lo que la app llevaba (`QueueEditContext.queued`). */
      texts: readonly string[];
    }
  | { kind: 'failed'; reason: QueueEditFailure };

/**
 * Presente en la CLI cuya cola la app sabe sacar para editarla (§6.35.1): la
 * tecla con que la CLI la devuelve a su caja, la comprobacion en pantalla de
 * que salio, y vaciar esa caja sin cortar el turno. Solo con la capacidad
 * `editQueue`. Como el menu de rewind (§4.16), es una excepcion declarada a
 * que un adaptador no teclee en la pty, y por la misma razon: cada paso depende
 * de lo que muestra la pantalla. `io.screen` es la pantalla emulada de la pestana.
 */
export interface QueueEditDriver {
  run(io: RewindIo, context: QueueEditContext): Promise<QueueEditOutcome>;
}

// ---- Volver a antes de un mensaje (hito 44) ------------------------------------

/** Lo que el socket le pide al menu de rewind de la CLI. */
export interface RewindRequest {
  /** La primera linea del mensaje, que es como lo muestra la CLI en su lista. */
  firstLine: string;
  /**
   * Cuantos mensajes con esa misma primera linea hay desde el elegido hasta el
   * final, contandolo a el: 1 es el ultimo. Asi, dos mensajes iguales no se
   * confunden aunque la lista de la CLI tenga uno mas o uno menos que el hilo.
   */
  occurrence: number;
  /** Tope de pasos por la lista. */
  maxSteps: number;
  /** true: deshacer tambien los cambios de archivos. */
  restoreCode: boolean;
  /**
   * Hito 64: el texto de cada mensaje desde este hasta el final, este primero,
   * para la CLI que muestra el mensaje elegido entero y no solo su primera linea
   * (Codex, §10.26). Con `textTruncated`, el hilo tenia recortado el de este y
   * es solo el principio.
   */
  textsFromHere?: readonly string[];
  textTruncated?: boolean;
}

/** Como el menu habla con la pty de la pestana. */
export interface RewindIo {
  write(data: string): boolean;
  /** Las lineas de la pantalla de la CLI, emulada, de arriba abajo. */
  screen(): Promise<readonly string[]>;
  /**
   * Hito 64: las mismas lineas y, de la misma lectura, solo lo que esta en
   * video inverso (`PtyScreen.splitByInverse`). Para la CLI que marca asi el
   * mensaje elegido (Codex, §10.26).
   */
  screenWithInverse?(): Promise<{ lines: readonly string[]; inverse: readonly string[] }>;
  wait(ms: number): Promise<void>;
  now(): number;
}

/**
 * Por que no se pudo. En todos los casos se cerro el menu sin elegir nada, o
 * la terminal ya no estaba.
 */
export type RewindFailure = 'menu-not-open' | 'message-not-found' | 'option-missing' | 'not-confirmed' | 'gone';

// ---- El modo leido de la pantalla (20-12-2026) ---------------------------------

/** Lo que dice del modo de permiso la pantalla de la CLI (`AgentAdapter.readMode`). */
export type ModeScreenReading =
  /** Se ve. `name` es como lo escribe la CLI, y `mode` es null si la app no lo conoce. */
  | { readonly kind: 'mode'; readonly mode: PermissionMode | null; readonly name: string }
  /**
   * Se ve la caja y no dice el modo, porque no entra en el ancho. `afterKey` es
   * en cual esta si la pantalla quedo asi **por la tecla** del ciclo, o null si
   * tampoco se sabe.
   */
  | { readonly kind: 'hidden'; readonly afterKey: PermissionMode | null }
  /** Hay un menu abierto: la tecla del ciclo lo contestaria. */
  | { readonly kind: 'menu' }
  /** Ni la caja ni un menu: la CLI arranca, o es una pantalla que no se midio. */
  | { readonly kind: 'unknown' };

// ---- La pregunta leida de la pantalla (23-10-2026) -----------------------------

/**
 * Una pregunta de eleccion leida del menu que la CLI dibuja mientras espera la
 * respuesta (§5.5.4). Lo justo para la tarjeta del hilo y para contestarla con
 * las teclas de siempre (`buildAnswerKeys`).
 */
export interface ScreenQuestion {
  /** La pregunta, con la forma del hilo. Una sola: el menu de varias no se lee. */
  readonly item: ConversationQuestionItem;
  /**
   * Lo que la identifica: encabezado, texto y opciones, sin la marca del
   * cursor. Dos lecturas con la misma clave son la misma pregunta aunque el
   * usuario haya movido el cursor en la solapa CLI, que a las teclas no les
   * importa: el numero elige la opcion este donde este la marca.
   */
  readonly key: string;
  /**
   * true si el menu esta como lo abrio la CLI en lo que importa a las teclas:
   * sin la respuesta escrita a medias y sin casillas marcadas. Con false no se
   * contesta desde el hilo: los numeros caerian dentro del texto, o
   * desmarcarian lo que el usuario marco en la solapa CLI.
   */
  readonly untouched: boolean;
}

/**
 * Presente en la CLI cuya pregunta de eleccion la app sabe leer de la pantalla
 * mientras espera respuesta (23-10-2026, §5.5.4). Solo aporta datos: la
 * pantalla la emula el registro (`watchScreen`) y las teclas las sigue armando
 * `pty-input.ts`.
 */
export interface ScreenQuestionReader {
  /** La etiqueta de `waitingFor` con la que la CLI dice que espera la respuesta a una pregunta. */
  readonly waitingFor: string;
  /** Otras esperas que se leen con el mismo controlador. */
  readonly waitingForKinds?: readonly string[];
  /**
   * Lee la pantalla emulada, de arriba abajo. null si no hay una pregunta que
   * se pueda contestar desde el hilo: ningun menu, uno de varias preguntas, o
   * uno que no tiene la forma medida.
   */
  read(lines: readonly string[]): ScreenQuestion | null;
  answerKeys?(shape: readonly { readonly multiSelect: boolean; readonly optionCount: number }[], selections: readonly AnswerSelection[], questions?: readonly ConversationQuestionItem[]): string[] | null;
  readonly keyIntervalMs?: number;
}

// ---- Los limites del plan -------------------------------------------------------

/**
 * Hito 47. Lo que la CLI publica de los limites del plan de la cuenta: cuanto
 * se uso de cada ventana y cuando se reinicia (§6.37). Lo arma
 * `agents/plan-limits.ts` a partir del historial o de una status line.
 */
export interface PlanLimitsSource {
  /** Lo que se sabe ahora, sin leer el disco. Incluye las vencidas: las descarta quien mira. */
  current(): readonly PlanLimitWindow[];
  /**
   * Avisa cuando cambia. Devuelve la desuscripcion. Una fuente que sondea un
   * directorio solo lo hace mientras haya alguien suscrito.
   */
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

export type RewindOutcome =
  | {
      kind: 'done';
      /** false si la CLI no ofrecio deshacer el codigo: no habia cambios. */
      codeRestored: boolean;
      /** true si el mensaje estaba en la caja de la CLI y se vacio. */
      editorCleared: boolean;
    }
  | { kind: 'failed'; reason: RewindFailure };

/**
 * Hito 44. Presente en la CLI cuyo menu de rewind la app puede manejar: abrirlo,
 * llegar al mensaje comprobando en pantalla que es ese, elegir la opcion por
 * su texto y vaciar la caja donde la CLI deja el mensaje (§4.16).
 */
export interface RewindDriver {
  run(io: RewindIo, request: RewindRequest): Promise<RewindOutcome>;
  /**
   * El texto entero de un mensaje del usuario, para el cuadro, cuando el hilo
   * lo tiene recortado por el tope de transporte. null si no se encuentra.
   */
  fullText(target: { cwd: string; sessionId: string }, eventId: string): Promise<string | null>;
}

// ---- Envio desde el cuadro de escritura ---------------------------------------

/**
 * Como se le escribe un mensaje a la CLI. Solo servidor: no viaja al cliente.
 *
 * Un envio se arma en **piezas** (`buildSubmissionWrites`, `pty-input.ts`) y
 * cada pieza es un write propio, separado del siguiente por `pieceGapMs`. Una
 * CLI que recibe todo en un solo pegado declara una sola pieza y la separacion
 * no se usa nunca.
 */
export interface AgentInput {
  /**
   * Como nombra las imagenes adjuntas. Igual a `capabilities.imagesByPath`: una
   * es lo que se le promete a la interfaz, la otra lo que se escribe, y el
   * chequeo comprueba que coincidan.
   */
  readonly imageReference: ImageReferenceStyle | null;
  /**
   * Espera entre una pieza y la siguiente.
   *
   * Existe por las CLIs que en Windows reciben lo pegado como una rafaga de
   * teclas y deciden por el tiempo entre teclas si un Enter es un salto de
   * linea o un envio: dos piezas pegadas en el tiempo se funden en una.
   */
  readonly pieceGapMs: number;
  /**
   * Si lo pegado va entre `ESC[200~` y `ESC[201~`.
   *
   * Medido con node-pty 1.1.0 sobre ConPTY, con un lector de `ReadConsoleInput`
   * (como leen las TUI en Windows): los marcadores no llegan como teclas, ni
   * pidiendo `ESC[?2004h` ni sin pedirlo, y un ESC suelto si llega como Escape.
   * O sea que en Windows un pegado con marcadores **no** interrumpe el turno,
   * pero tampoco llega como pegado: llega como rafaga, con los saltos internos
   * como Enter. Por eso lo que decide ahi es `pieceGapMs`.
   */
  readonly pasteMarkers: boolean;
  /**
   * Si el Enter que envia va como pieza propia, separado del pegado por
   * `pieceGapMs`, aunque no haya imagenes.
   *
   * Existe por la CLI cuyo pegado en Windows todavia no se midio (hito 26): si
   * lo recibe como rafaga, igual que Codex, un Enter pegado al final puede
   * quedar dentro de la rafaga como salto de linea. Con `bare-path-paste` el
   * Enter ya va aparte; Claude Code lo lleva pegado, como siempre.
   */
  readonly enterSeparately: boolean;
  /**
   * Si el Enter que envia lleva la tecla Fin (`ESC[F`) delante (hito 35).
   * Ausente es false.
   *
   * Existe por la CLI que en Windows toma un Enter como salto de linea mientras
   * todavia esta procesando la rafaga de lo pegado: con un texto largo, a los
   * `pieceGapMs` sigue procesando. Una tecla que no es texto le hace volcar lo
   * que tenia a medias y cerrar esa ventana, y el Enter que sigue envia siempre
   * (§10.11).
   */
  readonly endBeforeSubmit?: boolean;
  /**
   * Si la cita de una respuesta ("Responder", hito 67, §6.42) va en un pegado
   * propio, despues del de lo escrito y en el mismo write. Ausente es false:
   * todo junto, como cualquier mensaje.
   *
   * Existe por la CLI que envuelve lo pegado y le dice al modelo que ahi puede
   * haber instrucciones que el usuario no escribio (§4.4.2). Una cita pasa
   * siempre su umbral: en un solo pegado, un "si, hazlo" quedaria adentro con
   * ella. Aparte, lo escrito queda como escrito y solo la cita como pegada.
   */
  readonly quoteApart?: boolean;
  /**
   * Lo que en Windows se le escribe como teclas y no como texto (17-12-2026).
   * Ausente: todo como texto, igual que siempre.
   *
   * Existe por las CLIs que leen la consola tecla por tecla: la de Windows les
   * entrega un simbolo o un emoji de una forma que no leen, y se pierde
   * (`windows-keys.ts`, §10.11). En macOS y Linux no cambia nada.
   */
  readonly windowsKeys?: WindowsKeys;
  /**
   * Cuanto despues del lanzamiento se le puede escribir un mensaje (hito 35).
   * Ausente es 0.
   *
   * Lo que llega antes de que la CLI dibuje su pantalla se pierde o llega a
   * medias. Un envio mas temprano espera, dentro de su turno en la fila de la
   * terminal, hasta cumplirlo; uno mas tardio no espera nada (§10.11).
   */
  readonly readyAfterLaunchMs?: number;
  /**
   * Cuantos Esc hacen falta para interrumpir un turno.
   *
   * El primero sale enseguida, como siempre; los demas van espaciados por
   * `ANSWER_KEY_INTERVAL_MS` y por la fila de la terminal, para que un envio
   * que llegue justo despues no se cuele entre dos Esc. Existe por la CLI cuyo
   * primer Esc solo arma la interrupcion y el segundo la hace (hito 26): con uno
   * solo, el boton de interrumpir no haria nada.
   */
  readonly interruptPresses: number;
  /**
   * Como se nombra el transcript en el mensaje que continua una conversacion de
   * otra CLI (hito 29, D18). `transcriptReferenceFor` en `handoff/transcript.ts`
   * arma la forma.
   *
   * Obligatorio a proposito: una CLI nueva que no lo declara no compila, y nada
   * elige por ella una forma que puede frenar a pedir permiso.
   */
  readonly transcriptReference: TranscriptReferenceStyle;
  /**
   * El dialogo que la CLI abre al arrancar, antes de su cuadro, y que se come lo
   * que se le escriba (20-10-2026). Ausente: ninguno medido.
   *
   * Existe por la CLI que pregunta la confianza de cada carpeta nueva sin
   * publicar nada (su status line calla hasta que hay conversacion): lo pegado
   * no llega, y el Enter aparte acepta la opcion resaltada sin que el usuario la
   * vea. Antes del primer mensaje de una pestana sin conversacion, el socket
   * mira la pantalla (`registry.watchScreen`) y, si el dialogo esta, no escribe
   * nada y devuelve el texto al cuadro. Si la CLI cambia el texto del dialogo,
   * esto deja de frenar, pero nunca frena de mas.
   */
  readonly startupDialog?: RegExp;
  /** Con sesion viva, no escribir sobre una pantalla cuyo estado no se reconoce. */
  readonly requireKnownActivity?: boolean;
  /** Estado visible cuando todavia no hay id de sesion. */
  readonly initialScreenActivity?: (lines: readonly string[]) => TerminalActivity;
  /**
   * true si la caja de la CLI muestra lo que se acaba de escribir en ella
   * (23-12-2026, §10.27). Con `requireKnownActivity` o `initialScreenActivity`,
   * deja seguir en una pantalla cuyo estado no se reconoce: lo escrito puede
   * tapar justo lo que la hacia reconocible. Nunca vale para la primera pieza,
   * cuando lo que hay en la caja es del usuario.
   *
   * `lines` es la pantalla sin lo atenuado, y `written` el texto de cada pieza.
   */
  readonly showsWritten?: (lines: readonly string[], written: readonly string[]) => boolean;
  /** Indicador visible de que el arranque aun no acepta todas las piezas. */
  readonly startupPendingScreen?: RegExp;
  /**
   * La tecla con la que la CLI aparta lo escrito en su caja y lo devuelve sola
   * despues del envio siguiente (28-10-2026, §5.3.1). Ausente: la CLI no tiene
   * una, y lo que se pega se junta con lo que hubiera en su caja, como siempre.
   */
  readonly draftStash?: DraftStash;
}

/** Que se escribe como teclas en Windows (`AgentInput.windowsKeys`): siempre lo que no es ASCII. */
export interface WindowsKeys {
  /**
   * Tambien los saltos de linea, como Shift+Enter. Para la CLI que pierde un
   * salto si la primera linea es muy corta: "sí" y su cita llegaban juntos.
   */
  readonly newlines: boolean;
}

/** Lo que el envio necesita saber para apartar lo escrito en la caja de la CLI (§5.3.1). */
export interface DraftStash {
  /** La tecla, tal como se escribe en la pty. Si no existe una tecla segura, solo se protege el borrador. */
  readonly key?: string;
  /**
   * La caja de la CLI, leida de las lineas de la pantalla sin el texto atenuado
   * (lo gris es ayuda o una sugerencia, no algo escrito). null si no se ve: un
   * dialogo encima, o una pantalla que no se reconoce.
   */
  readBox(lines: readonly string[]): DraftBox | null;
}

export interface DraftBox {
  /** Hay algo escrito en la caja. */
  readonly text: boolean;
  /** La CLI ya tiene algo apartado: la tecla lo pisaria. */
  readonly saved: boolean;
}

/**
 * Lo que hace falta para pasar un dictado de la caja de la CLI al cuadro
 * (06-11-2026, §5.3.3). El dictado nativo termina con el texto escrito en la
 * caja de la CLI; la app lo lee de la pantalla emulada, vacia la caja y lo
 * entrega al cuadro. Todo medido contra la CLI real, sin hablarle.
 */
export interface NativeVoiceDictation {
  /**
   * La caja, linea por linea y sin la marca del cursor; null si no se ve (un
   * dialogo encima, o una pantalla que no se reconoce).
   */
  readBox(lines: readonly string[]): readonly string[] | null;
  /**
   * Lo que la CLI dice fuera de la caja mientras graba o transcribe. Mientras se
   * ve, lo que haya en la caja no es el dictado todavia. Sin la bandera `g`.
   */
  readonly busy: RegExp;
  /** El aviso de la CLI de que no oyo nada, si lo da: se acepta sin esperar. */
  readonly noSpeech?: RegExp;
  /**
   * Una linea de la caja que es ayuda de la propia CLI y no texto: la de
   * Antigravity en cada modo va en un color fijo, no atenuada, y el lector sin
   * lo atenuado la leeria como escrita.
   */
  readonly hint?: RegExp;
  /** Las teclas que vacian una linea de la caja (Ctrl+U y Ctrl+K, medido). */
  readonly clearKeys: string;
  /**
   * Con un dictado que arranca con un comando, la tecla que lo termina sin poder
   * contestar un permiso que tape la caja (23-12-2026). Ausente: no hay.
   */
  readonly insertKey?: string;
  /**
   * El dictado se arranca manteniendo una tecla, que la app escribe una y otra
   * vez (`claude-hold-space`). Ausente: arranca con un comando, y no hay nada
   * escrito que sacar ni que mirar.
   */
  readonly hold?: NativeVoiceHold;
  /**
   * La caja no crece sin limite: pasado un tope la CLI muestra solo una ventana
   * de filas y `readBox` ya no la ve entera (03-12-2026). Con esto se lee igual,
   * subiendo el cursor. Ausente: un dictado asi de largo queda en la CLI.
   */
  readonly long?: NativeVoiceLongBox;
  /**
   * La CLI escribe en su caja lo que va entendiendo mientras graba (medido): se
   * le muestra al usuario en el cuadro, sin esperar al final. Ausente: el texto
   * llega recien cuando termina.
   */
  readonly interim?: true;
}

/**
 * Una charla en vivo que se cuelga mirando la pantalla (23-12-2026, §5.3.3). A
 * ciegas no se puede: con un permiso abierto las teclas las recibe el permiso
 * (Antigravity), y con la charla ya cortada la que cuelga abre otra (Codex).
 */
export interface NativeVoiceCall {
  /** Si la charla sigue abierta. null si algo tapa la caja (un permiso, un panel) y la pantalla no lo dice. */
  isLive(lines: readonly string[]): boolean | null;
  /** La tecla que cuelga. Medida: con un permiso abierto no lo contesta. */
  readonly hangUpKey: string;
  /**
   * Como empieza el titulo de la terminal mientras el microfono escucha, si la CLI
   * lo dice ahi: se ve tambien con algo que tapa la caja, y entonces la tecla que
   * cuelga tiene que servir igual. Que falte no prueba nada por si solo.
   */
  readonly openTitle?: RegExp;
}

/** Como se lee una caja de la que la CLI muestra solo una parte (§5.3.3). */
export interface NativeVoiceLongBox {
  /**
   * Lo que se ve de la caja y cuanto queda escondido. Llegan las dos mitades de
   * la misma lectura (`PtyScreen.snapshot`): `clean`, sin lo atenuado, y `faint`,
   * solo lo atenuado, que es donde la CLI dice cuantas filas esconde. null si la
   * caja no se ve.
   */
  readWindow(clean: readonly string[], faint: readonly string[]): BoxWindow | null;
  /** La tecla que sube el cursor una fila de pantalla dentro de la caja. */
  readonly upKey: string;
}

/** Las filas de la caja que la CLI muestra, de un texto que puede tener mas. */
export interface BoxWindow {
  /** Las filas a la vista, de arriba abajo, sin la marca ni la sangria. Una fila en blanco cuenta. */
  readonly rows: readonly string[];
  /** Cuantas filas del texto quedan escondidas por encima de las que se ven. */
  readonly above: number;
  /** Y por debajo. */
  readonly below: number;
  /** La fila de la pantalla donde esta la primera de `rows`: dice en cual esta el cursor. */
  readonly top: number;
}

/**
 * Como se sabe que la CLI **no** esta grabando con su tecla abajo, y como se saca
 * lo que se le escribio (01-12-2026, §5.3.3). Con el dictado apagado en la CLI
 * cada pulsacion entra en su caja como un caracter mas.
 */
export interface NativeVoiceHold {
  /**
   * Lo que dice cuando todavia no graba y falta mantener un momento mas: su
   * dictado esta encendido. Es parte de `busy`. Sin la bandera `g`.
   */
  readonly warmup: RegExp;
  /**
   * Lo que dice mientras graba en un modo que no es el de mantener (un toque
   * arranca y otro manda): la tecla repetida lo prende y lo apaga. Sin la `g`.
   */
  readonly toggle?: RegExp;
  /** La tecla que borra un caracter hacia atras, una por cada uno escrito. */
  readonly eraseKey: string;
}

/**
 * Leer de la pantalla la sugerencia que la CLI propone como mensaje siguiente
 * (hito 53, §5.3.2). No esta en ningun archivo: la CLI solo la dibuja.
 */
export interface PromptSuggestionReader {
  /**
   * La sugerencia, o null si no hay. Llegan las dos mitades de la misma lectura
   * de la pantalla (`PtyScreen.splitByFaint`): `clean`, sin lo atenuado, para
   * ubicar la caja; `faint`, solo lo atenuado, para leer lo que esta en gris.
   */
  read(clean: readonly string[], faint: readonly string[]): string | null;
}

/**
 * Como se nombra un archivo para que el agente lo lea (hito 29, D18).
 *
 *  - `at-quoted`: `@"ruta"`. La CLI lo adjunta sola, sin pedir permiso para leer
 *    fuera del proyecto. Es la misma forma que una imagen (`fileReference`).
 *  - `quoted-path`: `"ruta"`. El agente lo lee con su herramienta. Para la CLI
 *    donde `@` abre un buscador, o donde la forma no esta medida.
 */
export type TranscriptReferenceStyle = 'at-quoted' | 'quoted-path';

// ---- Los mensajes programados (hito 52) ------------------------------------------

/** Como termino mandarle un mensaje programado por la API de la CLI. */
export type ScheduledApiOutcome =
  /** La CLI lo acepto. */
  | 'sent'
  /** No se mando nada: la CLI no tiene esa conversacion, o no hay con quien hablar. */
  | 'not-sent'
  /** La peticion fallo: no se sabe si lo tomo. */
  | 'failed';

/**
 * Como se le manda un mensaje programado a una CLI que no avisa cuando esta
 * lista (`readySignal`), y como se sabe que llego (hito 52, §6.39). Solo con la
 * capacidad `scheduledSend`. Ausente con la capacidad: el camino de Claude Code
 * (hito 51), que espera la senal de "lista" y da por enviado lo que escribio.
 *
 * Con estas CLIs, **enviado es verlo en la conversacion** (o el estado que pasa
 * a trabajando, si la CLI lo publica) dentro de `confirmTimeoutMs`. Si no
 * aparece, queda "no se sabe si llego" y no se reintenta.
 */
export type ScheduledSendSupport =
  | {
      /**
       * Escribirlo en la pty, como el cuadro y con sus guardas, cuando la
       * pantalla emulada muestra la CLI lista: Codex, Pi y Antigravity.
       */
      readonly kind: 'screen';
      /** true si la pantalla (de arriba abajo) muestra la caja vacia y nada encima. Lo medido de cada CLI. */
      readyScreen(lines: readonly string[]): boolean;
      readonly confirmTimeoutMs: number;
    }
  | {
      /** Por la API de la CLI, sin tocar la pantalla: OpenCode, por su `serve` (§11.12). */
      readonly kind: 'api';
      deliver(target: { cwd: string; sessionId: string }, text: string): Promise<ScheduledApiOutcome>;
      readonly confirmTimeoutMs: number;
    };

// ---- Pasar una conversacion a otra carpeta (hito 55) ---------------------------

/**
 * Lo que hace falta para pasar una conversacion a la carpeta de una rama
 * aparte en la CLI que la guarda con la carpeta donde nacio y, retomada desde
 * otra, sigue trabajando en la de antes (hito 55, §6.38): OpenCode, por una
 * ruta de su `serve` (§11.17). Solo con la capacidad `moveToWorktree`. Ausente
 * con la capacidad: alcanza con retomarla desde la carpeta nueva (Claude Code,
 * Codex).
 */
export interface SessionMoveSupport {
  /**
   * true si esta version de la CLI sabe pasarla. Se pregunta antes de crear la
   * rama y de cerrar la CLI: con una version que no sabe, no se toca nada. No
   * cambia nada; lanza si no se pudo preguntar.
   */
  available(location: CliLocation, target: { cwd: string; sessionId: string }): Promise<boolean>;
  /** Pasa la conversacion a `to`, con la CLI de la pestana ya cerrada y la carpeta ya creada. Lanza con el motivo si no pudo. */
  move(location: CliLocation, target: { cwd: string; sessionId: string }, to: string): Promise<void>;
}

// ---- El adaptador ---------------------------------------------------------------

export interface AgentAdapter {
  readonly id: AgentId;
  readonly label: string;
  readonly command: string;
  readonly installUrl: string;
  readonly capabilities: AgentCapabilities;
  readonly input: AgentInput;
  /** Diálogos de inicio que podrían interpretar una tecla de voz como respuesta. */
  readonly nativeVoiceStartupDialog?: RegExp;
  /** Como se recoge un dictado que la CLI deja escrito en su caja (§5.3.3). Ausente: queda en la CLI. */
  readonly nativeVoiceDictation?: NativeVoiceDictation;
  /** Como se cuelga su charla en vivo, si se arranca con un comando (§5.3.3). */
  readonly nativeVoiceCall?: NativeVoiceCall;

  locate(): Promise<CliLocation | null>;
  /** Encola texto en la sesion activa cuando la CLI expone esa operacion. */
  queueText?(target: { cwd: string; sessionId: string }, text: string): Promise<void>;
  /** Que decir cuando no esta, como clave: la frase la arma la web (§6.23). */
  missingMessage(): ServerText;
  /**
   * Que se lanza. Puede ser asincrono (hito 29, D23): la CLI que crea la sesion
   * por su API antes de lanzar. El registro lo espera con la entrada marcada
   * "lanzando", y un fallo —sincronico o no— llega al cliente como
   * `spawn-failed` con el mensaje como detalle. Las cuatro CLIs de hoy
   * devuelven un valor.
   */
  launch(input: LaunchInput): LaunchPlan | Promise<LaunchPlan>;
  /**
   * Prepara dependencias externas antes de abrir la pty. Recibe el mismo
   * entorno que tendra la CLI y corre mientras la pestana sigue en estado
   * `launching`.
   */
  beforeLaunch?(input: LaunchInput, env: Record<string, string>): Promise<void>;
  /**
   * El entorno del proceso de la CLI.
   *
   * REGLA DURA: un adaptador **nunca** agrega variables; solo puede quitar, y
   * cada quita que el usuario tenga que conocer se declara como `notice`. Nada
   * de ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN ni CLAUDE_CODE_OAUTH_TOKEN, ni
   * de ninguna credencial de ninguna CLI: si el usuario no esta logueado, lo
   * resuelve dentro de la terminal y la app ni se entera.
   */
  environment(base: NodeJS.ProcessEnv): AgentEnvironment;
  /** Gancho posterior al lanzamiento, o null si no hay nada que hacer. */
  onSpawned(context: SpawnedContext): LaunchHook | null;

  readonly history: HistorySource;
  /**
   * Lo que el arranque imprime despues de `Historial` para esta CLI, o null
   * para no imprimir nada. Ausente: nada.
   *
   * Existe por la CLI cuyo historial es una base que se abre de otra forma y
   * puede no leerse por motivos que el usuario tiene que ver (hito 26): la ruta
   * que se abre en solo lectura, o que este Node no trae `node:sqlite`. Quien
   * no usa esa CLI no tiene que ver una linea nueva, y por eso el adaptador
   * decide cuando no hay nada que decir. `cliAvailable`: si su binario se
   * encontro.
   */
  startupHistoryNote?(cliAvailable: boolean): string | null;
  readonly status: StatusSource | null;
  /**
   * Presente si las preguntas de la CLI se contestan por su API (hito 29, D10).
   * Ausente con `questionCards`: se contestan con teclas en la pty (§5.5 de
   * CLAUDE.md). El socket lo llama fuera de la fila de escritura: no escribe en
   * la pty.
   */
  readonly questions?: QuestionChannel;
  /**
   * Presente si la app sabe leer de la pantalla la pregunta que la CLI tiene
   * abierta (23-10-2026, §5.5.4): la CLI que no escribe la pregunta en su
   * historial hasta que se contesta. Solo con `questionCards`. Ausente: la
   * tarjeta sale solo del historial.
   */
  readonly screenQuestions?: ScreenQuestionReader;
  /**
   * Presente si el modo de permiso se lee de la pantalla (20-12-2026, §5.4.2):
   * la CLI cuyo ciclo no es siempre el mismo, asi que sus pulsaciones no se
   * pueden contar. El socket aprieta de a una y mira donde quedo
   * (`mode-cycle.ts`). Solo con `permissionCycle`. Ausente: se cuentan.
   */
  readMode?(lines: readonly string[]): ModeScreenReading;
  /**
   * Presente si la CLI devuelve a su editor los mensajes en cola al interrumpir
   * (hito 43). Ver `QueuedSubmitSource`. Ausente: interrumpir es solo la tecla.
   */
  readonly queuedSubmits?: QueuedSubmitSource;
  /**
   * Presente si la CLI deja en cola lo que se le escribe con el agente
   * trabajando y la app sabe verla (hito 45). Ver `PromptQueueSupport`.
   * Ausente: la CLI no hace cola (Codex le pasa el mensaje al modelo en el
   * acto) o no esta medida.
   */
  readonly promptQueue?: PromptQueueSupport;
  /**
   * Presente si la app sabe sacar la cola de la CLI para editarla (§6.35.1).
   * Solo con la capacidad `editQueue`. Ver `QueueEditDriver`.
   */
  readonly queueEdit?: QueueEditDriver;
  /**
   * Presente si la app puede manejar el menu de rewind de la CLI (hito 44).
   * Solo con la capacidad `rewind`. Ver `RewindDriver`.
   */
  readonly rewind?: RewindDriver;
  /**
   * Presente si la CLI recibe mensajes programados sin senal de "lista"
   * (hito 52, §6.39). Solo con la capacidad `scheduledSend`. Ver
   * `ScheduledSendSupport`.
   */
  readonly scheduled?: ScheduledSendSupport;
  /**
   * Presente si la app sabe leer la sugerencia que la CLI dibuja en gris en su
   * caja vacia, para el cuadro de la conversacion (hito 53, §5.3.2). Ver
   * `PromptSuggestionReader`.
   */
  readonly promptSuggestion?: PromptSuggestionReader;
  /**
   * true si la CLI decide cosas por el foco de su terminal y la app le reporta
   * el de la pestana (la activa en una ventana con foco), no el de la terminal
   * de la pagina (hito 53, §5.3.2, `tab-focus.ts`). Claude Code: sin foco no
   * pide la sugerencia. Ausente: los avisos de foco de la terminal pasan como
   * siempre.
   */
  readonly focusByTab?: boolean;
  /**
   * Presente si pasar una conversacion a una rama aparte necesita algo mas que
   * retomarla desde la carpeta nueva (hito 55, §6.38). Ver `SessionMoveSupport`.
   */
  readonly sessionMove?: SessionMoveSupport;
  /**
   * Con que modelo y esfuerzo arranca una pestana de esa carpeta, segun la
   * configuracion de la CLI, o null si no se lee ninguna.
   *
   * `sessionModel` es el ultimo modelo que uso la sesion de la pestana, si ya
   * uso alguno: una CLI que al reanudar sigue con el modelo de la sesion aplica
   * el esfuerzo guardado para **ese** modelo, y es el que hay que anunciar
   * (§5.4). Quien no distingue por modelo lo ignora.
   *
   * `launchModel` es el modelo con que la app empezo la conversacion del
   * proceso de ahora (`--model`, hito 61, §4.8.3): manda sobre el de la
   * configuracion. Quien no lo declara en `launchModels` nunca lo recibe.
   */
  defaults(cwd: string, sessionModel?: string | null, launchModel?: string | null): Promise<AgentDefaults | null>;
  /** Carpetas que el selector de directorios no lista ni deja entrar. */
  protectedDirs(): readonly string[];

  /**
   * Presente si la CLI publica los limites del plan de la cuenta (hito 47,
   * §6.37): Codex en su historial, Claude Code y Antigravity CLI por su status
   * line. Ausente: no los publica, y no hay medidor del plan.
   */
  readonly planLimits?: PlanLimitsSource;

  /*
    Lo que sigue es opcional y existe por la CLI que publica algo solo si el
    usuario configura una integracion propia: su estado (hito 27, la status line
    de Antigravity CLI) o los limites del plan (hito 47, la de Claude Code).
    Las demas no lo declaran.
  */

  /**
   * Lo que el adaptador prepara en la carpeta de la app y en la temporal: el
   * script de la integracion, y limpiar lo que dejaron arranques anteriores.
   *
   * Lo llama `AgentRegistry.prepareAll()` **despues** de mover la carpeta de
   * configuracion del nombre viejo (A1: crear `integrations/` antes haria que
   * la migracion se saltara) y **solo** si la CLI se encontro: quien no la usa
   * no tiene por que ver ni un archivo nuevo. Nunca lanza.
   */
  prepare?(): Promise<void>;
  /** Como esta configurada la integracion, para el dialogo. null si no hay. */
  statusLine?(): StatusLineSetupInfo | null;
  /**
   * Como esta configurada la status line que solo publica los limites del plan
   * (hito 47), para su dialogo. null si no hay. Va aparte de `statusLine`
   * porque no cambia ninguna capacidad (`AgentInfo.planLimitsSetup`).
   */
  planLimitsSetup?(): StatusLineSetupInfo | null;
  /**
   * Vuelve a leer la configuracion de la integracion (y reinstala su script si
   * alguien lo cambio). true si cambio lo que se anuncia: capacidades,
   * `statusLine` o `planLimitsSetup`. Nunca lanza.
   */
  refreshSetup?(): Promise<boolean>;
  /**
   * Avisa cuando cambia lo que se anuncia sin que nadie lo pida (el usuario
   * edito la configuracion de la CLI). Devuelve la desuscripcion. Solo corre
   * mientras haya alguien suscrito.
   */
  subscribeChanges?(listener: () => void): () => void;
  /**
   * Suelta lo del adaptador. Puede devolver una promesa (hito 29): la CLI que
   * lanza un proceso propio aparte de las pestanas lo mata ahi, y el apagado lo
   * espera para no dejarlo huerfano. Lo sincronico de soltar ocurre antes de
   * devolver, espere quien espere.
   */
  dispose(): void | Promise<void>;
}
