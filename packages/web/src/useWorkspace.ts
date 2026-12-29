/**
 * Estado global de la app: conexion, pestanas e indice de sesiones.
 *
 * La lista de pestanas es siempre la que manda el servidor. El cliente no
 * mantiene su propia copia editable: si dos ventanas miran la misma app, las
 * dos ven lo mismo.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  NO_CAPABILITIES,
  PROTOCOL_VERSION,
  shouldOfferAgentChoice,
  type AgentCapabilities,
  type AgentId,
  type AgentInfo,
  type ComposerPrefillReason,
  type EnvironmentNoticeId,
  type HandoffDelivery,
  type HelpProjectInfo,
  type SessionAgentId,
  type IndexStatus,
  type ProjectSummary,
  type ServerMessage,
  type TerminalActivity,
  type TerminalDescriptor,
  type TerminalId,
  type TerminalOfflineReason,
  type VoiceHangUpWait,
} from '@agent-workbench/shared';
import { summarizeAgents } from './agent-summary.js';
import {
  PENDING_OPEN_TIMEOUT_MS,
  advanceRelaunches,
  type PendingOpen,
  type RelaunchPhase,
} from './agent-ui.js';
import { AgentConnection, type ConnectionStatus } from './connection.js';
import { ComposerDrafts } from './composer-drafts.js';
import { t } from './i18n/index.js';
import { serverTextMessage } from './i18n/server-text.js';
import { useLocale } from './i18n/useLocale.js';
import { isMemoryPanelRequest } from './useMemory.js';
import { isWorktreeDialogRequest } from './useWorktrees.js';
import { takeEditStop } from './sent-edit.js';
import { withSuggestion } from './composer-suggestion.js';
import { nextHangUps } from './composer-voice.js';
import { rememberHelpProject } from './help-ui.js';
import { requestedTab } from './session-token.js';
import {
  previousTab,
  serializeSeen,
  startConsoleTrail,
  startTabTrail,
  withConsoleSelected,
  withConsoles,
  withPassEnded,
  withTabPassed,
  withTabSelected,
  withTabs,
  type ConsoleTrail,
  type TabTrail,
} from './tab-trail.js';

const ACTIVE_TAB_KEY = 'agent-workbench.activeTab';
const TAB_TRAIL_KEY = 'agent-workbench.tabTrail';
const CONSOLE_TRAIL_KEY = 'agent-workbench.consoleTrail';

function readSession(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/** `null` lo borra. Sin sessionStorage, un F5 vuelve a la primera y sin recorrido. */
function writeSession(key: string, value: string | null): void {
  try {
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
  } catch {
    // Solo se pierde en un F5.
  }
}

export interface WorkspaceError {
  message: string;
  at: number;
  detail?: string;
  startup?: { agent: AgentId | null; retry: () => void };
}

export interface OpenTerminalRequest {
  cwd: string;
  resumeSessionId?: string;
  label?: string;
  /** Que CLI lanzar. Sin el campo decide el servidor. */
  agent?: AgentId;
  /**
   * Un pedido para el agente de la pestana nueva: el servidor lo manda cuando
   * la CLI esta lista, o lo deja en su cuadro (`terminal.open`, `prompt`).
   */
  prompt?: string;
  /** Se llama cuando el servidor confirma la pestana, con su descriptor. */
  onOpened?: (terminal: TerminalDescriptor) => void;
  /**
   * Hito 66 (§6.41): una conversacion en el proyecto de ayuda. Se pide con
   * `help.open`, sin ruta: `cwd` es la del `hello`, solo para la provisional.
   */
  help?: true;
}

/**
 * Una pestana que continua una conversacion de otra CLI (hito 29): lo que dice
 * el aviso encima de su cuadro, hasta que el usuario mande algo o lo cierre.
 */
export interface HandoffNotice {
  /** La CLI —o la fuente importada— de la conversacion de origen. */
  sourceAgent: SessionAgentId;
  includedTurns: number;
  totalTurns: number;
  totalTurnsIsMinimum: boolean;
  /** `sending`: el servidor la esta mandando sola. `prefilled`: quedo en el cuadro. */
  delivery: HandoffDelivery;
  /** Por que quedo en el cuadro, si quedo; null mientras se manda sola. */
  prefillReason: Exclude<ComposerPrefillReason, ReturnedReason | 'rewound' | 'requested' | 'queue-edit' | 'unscheduled'> | null;
}

/**
 * Por que volvio al cuadro un mensaje que ya se habia mandado: Pi devolvio lo
 * que tenia en cola (hito 43), o Claude Code deshizo uno que se detuvo antes de
 * que el agente hiciera nada (hito 44). Cada uno con su aviso.
 */
export type ReturnedReason = 'returned-by-cli' | 'stopped-early';

/** Un texto que llego para el cuadro de una pestana y todavia no se aplico. */
export interface ComposerPrefill {
  /** Unico por llegada: el cuadro no aplica dos veces el mismo. */
  id: number;
  terminalId: TerminalId;
  text: string;
  /** Hito 49. Los que van como fichas de texto pegado, con su marca al final del texto. */
  pasted: readonly string[];
  /** El cuadro toma el foco: el usuario lo trajo para editarlo (§6.35.1). */
  focus: boolean;
}

export interface Workspace {
  connection: AgentConnection;
  status: ConnectionStatus;
  /** Las CLIs que anuncio el servidor, instaladas o no. `[]` hasta el `hello`. */
  agents: AgentInfo[];
  /** La que usa una pestana nueva si nadie elige otra. */
  defaultAgent: AgentId | null;
  /** Lo que puede hacer la CLI de una pestana. Sin CLI conocida, nada. */
  capabilitiesFor: (agent: AgentId | null) => AgentCapabilities;
  /** true con mas de una CLI disponible: ahi tiene sentido elegir. */
  offerAgentChoice: boolean;
  /*
    Los tres que siguen salen de `agents` (ver `agent-summary.ts`). Se
    conservan con estos nombres porque con una sola CLI dicen lo mismo que
    decian cuando el servidor los mandaba sueltos.
  */
  cliAvailable: boolean;
  cliVersion: string | null;
  cliMissingMessage: string | null;
  /** `process.platform` del servidor. Decide el separador de las rutas. */
  platform: string;
  defaultCwd: string;
  /**
   * Aviso de entorno de alguna CLI. `child-session-marker`: el servidor tuvo
   * que quitar CLAUDE_CODE_CHILD_SESSION del entorno de las pestanas.
   */
  environmentNotice: EnvironmentNoticeId | null;
  /** "PowerShell", "bash"... o null si el servidor no encontro ninguna consola. */
  shellName: string | null;
  /**
   * Esta ventana entro como equipo remoto (hito 37): se esconde lo que el
   * servidor igual le negaria —administrar el acceso remoto, y lo que abre una
   * ventana en el escritorio del anfitrion—.
   */
  remoteClient: boolean;
  /** El servidor dice cuales rutas son archivos del proyecto (§6.33): sin esto, el hilo no enlaza ninguna. */
  fileCheck: boolean;
  /** El servidor guarda un archivo editado en el visor (Hito 46, §6.36): sin esto, no se ofrece Editar. */
  fileWrite: boolean;
  /** El servidor dice que imagenes y que rutas de afuera nombra el agente (§6.33.1): sin esto, el hilo no las muestra. */
  namedPaths: boolean;
  /** Hito 66 (§6.41): la carpeta de ayuda del servidor; null en uno anterior, que no la tiene. */
  helpProject: HelpProjectInfo | null;
  /** Pestanas de la CLI. Son las unicas que aparecen en la barra de pestanas. */
  terminals: TerminalDescriptor[];
  /** Consolas del sistema. Viven en la columna derecha, no en la barra. */
  shells: TerminalDescriptor[];
  /**
   * Las pestanas pedidas desde **esta** ventana que el servidor todavia no
   * confirmo (hito 31). La barra dibuja una provisional por cada una.
   */
  pendingOpens: readonly PendingOpen[];
  activeTerminalId: TerminalId | null;
  /** A donde vuelve `Shift+Tab`: la ultima en la que se estuvo (`tab-trail.ts`). null si no hay. */
  previousTerminalId: TerminalId | null;
  /** Se esta pasando por las pestanas con `Alt` apretado: hay que avisar cuando se suelte. */
  passingTabs: boolean;
  projects: ProjectSummary[];
  indexStatus: IndexStatus;
  error: WorkspaceError | null;
  dismissError: () => void;
  setActiveTerminal: (terminalId: TerminalId) => void;
  /** La muestra sin contarla como visitada: `Alt+→` con `Alt` todavia apretado. */
  passTerminal: (terminalId: TerminalId) => void;
  /** Se solto `Alt`: en la que quedo, si se esta. */
  endPass: () => void;
  /** Que consola se ve en cada carpeta, con `activeConsole` (§6.0.1). */
  consoleTrail: ConsoleTrail;
  setActiveConsole: (terminalId: TerminalId) => void;
  openTerminal: (options: OpenTerminalRequest) => void;
  /** Abre una consola del sistema en ese directorio. */
  openShell: (cwd: string) => void;
  /** Con `keepScheduled`, lo programado en su conversacion no se cancela (§6.39). */
  closeTerminal: (terminalId: TerminalId, keepScheduled?: boolean) => void;
  /**
   * Le da CLI a una pestana dormida, o revive una que murio.
   *
   * Arrancar la aplicacion ya no lanza un proceso por pestana: se restauran
   * dormidas —legibles y sin gastar nada— y la CLI aparece cuando hace falta
   * escribirle al agente.
   */
  wakeTerminal: (terminalId: TerminalId) => void;
  /** Pestanas para las que se pidio la CLI y todavia no arranco. */
  waking: ReadonlySet<TerminalId>;
  /** Que esta haciendo la CLI de cada pestana. Ausente = sin proceso. */
  activity: ReadonlyMap<TerminalId, TerminalActivity>;
  /**
   * Por que una pestana con proceso quedo `offline` (hito 29, M2): su servidor
   * se cerro, o la CLI no pudo validar la cuenta al abrir (§12.21). Ausente =
   * sin motivo.
   */
  offlineReasons: ReadonlyMap<TerminalId, TerminalOfflineReason>;
  /**
   * Pestanas que se estan relanzando, con el motivo que tenian al pedirlo: el
   * motivo se borra en cuanto sale la CLI vieja, y la barra lo sigue diciendo.
   */
  relaunching: ReadonlyMap<TerminalId, TerminalOfflineReason>;
  renameTerminal: (terminalId: TerminalId, label: string) => void;
  reorderTabs: (terminalIds: TerminalId[]) => void;
  refreshIndex: () => void;
  /**
   * Pide que el servidor relea lo que cada CLI anuncia de su configuracion (la
   * status line) y mande la lista de nuevo. El boton "Comprobar".
   */
  refreshAgents: () => void;
  /** Esconde de la barra lateral, o restaura. No borra ningun archivo. */
  archiveSessions: (sessionIds: string[], archived: boolean) => void;
  /**
   * Continua una conversacion con otra CLI (hito 29). La pestana nueva pasa a
   * ser la activa, como una que se abre desde aca.
   */
  continueSession: (source: { agent: SessionAgentId; sessionId: string }, target: AgentId, label: string) => void;
  /** Hito 69. Abre una conversacion en solo lectura (p. ej. rama aparte ya quitada). */
  openReadOnlySession: (source: { agent: SessionAgentId; sessionId: string }, label: string) => void;
  /**
   * Una pestana que va a abrir el servidor por un pedido de esta ventana que no
   * es `terminal.open` (hito 48: crear una rama aparte, volver a abrirla): pasa
   * a ser la activa al llegar y, con `pending`, se dibuja la provisional.
   */
  expectTab: (requestId: string, pending: { cwd: string; label: string; agent: AgentId | null } | null) => void;
  /** El aviso de continuacion de cada pestana que lo tiene. */
  handoffs: ReadonlyMap<TerminalId, HandoffNotice>;
  /** Cierra el aviso de una pestana: con la ×, o al mandar el primer mensaje. */
  dismissHandoff: (terminalId: TerminalId) => void;
  /**
   * Las pestanas a las que les volvio al cuadro un mensaje ya mandado, y por
   * que (hito 43, `returned-by-cli`; hito 44, `stopped-early`).
   */
  returnedMessages: ReadonlyMap<TerminalId, ReturnedReason>;
  /** Cierra ese aviso: con la ×, o al mandar un mensaje. */
  dismissReturned: (terminalId: TerminalId) => void;
  /**
   * La sugerencia que la CLI de cada pestana muestra en gris en su caja (hito
   * 53, §5.3.2): el cuadro la pinta mientras esta vacio.
   */
  suggestions: ReadonlyMap<TerminalId, string>;
  /** Las charlas en vivo que se pidio colgar y siguen abiertas, por pestana (§5.3.3): su microfono sigue prendido. */
  voiceHangUps: ReadonlyMap<TerminalId, VoiceHangUpWait>;
  /** Se mando algo desde el cuadro de esa pestana: la sugerencia que habia ya no vale. */
  dismissSuggestion: (terminalId: TerminalId) => void;
  /** Textos para el cuadro de escritura que llegaron del servidor, en orden. */
  prefills: readonly ComposerPrefill[];
  /** El cuadro ya aplico ese texto. */
  prefillApplied: (id: number) => void;
  /**
   * Lo escrito y sin mandar en el cuadro de cada pestana, en la pagina y en el
   * servidor (§6.29). Vive aca y no en el cuadro: el cuadro no esta montado sin
   * pestanas, y los guardados llegan al conectar.
   */
  drafts: ComposerDrafts;
}

const EMPTY_INDEX_STATUS: IndexStatus = { state: 'idle', scannedFiles: 0, totalFiles: 0 };

function mergeProjects(
  previous: ProjectSummary[],
  incoming: ProjectSummary[],
  replace: boolean,
): ProjectSummary[] {
  // Por `key`, que calcula el servidor: el cliente no sabe si en su plataforma
  // las mayusculas de una ruta importan.
  const byKey = new Map(replace ? [] : previous.map((project) => [project.key, project]));
  for (const project of incoming) byKey.set(project.key, project);
  return [...byKey.values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
}

export function useWorkspace(): Workspace {
  const connection = useMemo(() => new AgentConnection(), []);
  const drafts = useMemo(
    () =>
      new ComposerDrafts({
        send: (terminalId, draft) => connection.send({ type: 'composer.draft', terminalId, draft }),
        connected: () => connection.getStatus() === 'open',
        setTimer: (callback, ms) => window.setTimeout(callback, ms),
        clearTimer: (handle) => window.clearTimeout(handle as number),
        newId: () => crypto.randomUUID(),
      }),
    [connection],
  );

  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [defaultAgent, setDefaultAgent] = useState<AgentId | null>(null);
  const [helloReceived, setHelloReceived] = useState(false);
  /** Del `hello`: uno anterior al de esta pagina es un servidor sin reiniciar. */
  const [serverProtocolVersion, setServerProtocolVersion] = useState(PROTOCOL_VERSION);
  const [platform, setPlatform] = useState('');
  const [defaultCwd, setDefaultCwd] = useState('');
  const [shellName, setShellName] = useState<string | null>(null);
  const [remoteClient, setRemoteClient] = useState(false);
  const [fileCheck, setFileCheck] = useState(false);
  const [fileWrite, setFileWrite] = useState(false);
  const [namedPaths, setNamedPaths] = useState(false);
  const [helpProject, setHelpProject] = useState<HelpProjectInfo | null>(null);
  const [allTerminals, setAllTerminals] = useState<TerminalDescriptor[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [indexStatus, setIndexStatus] = useState<IndexStatus>(EMPTY_INDEX_STATUS);
  /*
    La activa y el recorrido de esta ventana (30-11-2026, §6.8.1): al cerrar una se
    vuelve a la ultima en la que se estuvo, y hasta ese dia a la primera. Las
    reglas estan en `tab-trail.ts`.

    Los dos sobreviven a F5 (la activa, desde la 0.5.0: recargar llevaba a la
    primera). Van a `sessionStorage`: son de esta ventana, y el id de una pestana
    vale mientras no se reinicie el servidor; despues de reiniciarlo no esta en la
    lista y se elige la primera, como siempre.
  */
  const [tabTrail, setTabTrail] = useState<TabTrail>(() =>
    startTabTrail(readSession(ACTIVE_TAB_KEY), readSession(TAB_TRAIL_KEY)),
  );
  const activeTerminalId = tabTrail.active;
  useEffect(() => writeSession(ACTIVE_TAB_KEY, activeTerminalId), [activeTerminalId]);
  useEffect(() => writeSession(TAB_TRAIL_KEY, serializeSeen(tabTrail.seen)), [tabTrail.seen]);
  const setActiveTerminal = useCallback(
    (terminalId: TerminalId) => setTabTrail((current) => withTabSelected(current, terminalId)),
    [],
  );
  const passTerminal = useCallback(
    (terminalId: TerminalId) => setTabTrail((current) => withTabPassed(current, terminalId)),
    [],
  );
  const endPass = useCallback(() => setTabTrail(withPassEnded), []);
  /*
    `/?tab=<id>` (hito 38): la pestana que pide la direccion se activa con la
    primera lista, y solo si esta en ella. Es lo que abre el aviso del telefono.
  */
  const pendingTab = useRef<TerminalId | null>(requestedTab);
  /** Las consolas del pie, con la misma regla y cada carpeta la suya (§6.0.1). */
  const [consoleTrail, setConsoleTrail] = useState<ConsoleTrail>(() =>
    startConsoleTrail(readSession(CONSOLE_TRAIL_KEY)),
  );
  useEffect(() => writeSession(CONSOLE_TRAIL_KEY, serializeSeen(consoleTrail.seen)), [consoleTrail.seen]);
  const setActiveConsole = useCallback(
    (terminalId: TerminalId) => setConsoleTrail((current) => withConsoleSelected(current, terminalId)),
    [],
  );
  const [waking, setWaking] = useState<Set<TerminalId>>(new Set());
  /*
    Que esta haciendo la CLI de cada pestana.

    Llega por `terminal.activity`, que late cada 700 ms y no arrastra la lista
    de pestanas. Una pestana sin entrada es una sin proceso: dormida, muerta, o
    recien lanzada y todavia sin registrar.
  */
  const [activity, setActivity] = useState<Map<TerminalId, TerminalActivity>>(new Map());
  /*
    Hito 29 (M2): el motivo de un `offline` con proceso, y los relanzamientos en
    curso. Los relanzamientos se siguen por la lista de pestanas
    (`advanceRelaunches`): el TUI viejo sale y el nuevo nace, y "Abriendo…" no
    se puede soltar con la primera lista que diga "viva", que es la del viejo.
  */
  const [offlineReasons, setOfflineReasons] = useState<Map<TerminalId, TerminalOfflineReason>>(new Map());
  const offlineReasonsRef = useRef<ReadonlyMap<TerminalId, TerminalOfflineReason>>(new Map());
  const relaunchPhases = useRef<Map<TerminalId, RelaunchPhase>>(new Map());
  const relaunchReasons = useRef<Map<TerminalId, TerminalOfflineReason>>(new Map());
  const [relaunching, setRelaunching] = useState<ReadonlyMap<TerminalId, TerminalOfflineReason>>(new Map());
  /** Las pestanas que se relanzan, con su motivo; olvida el de las que ya no. */
  const relaunchingNow = (phases: ReadonlyMap<TerminalId, RelaunchPhase>): Map<TerminalId, TerminalOfflineReason> => {
    const reasons = new Map<TerminalId, TerminalOfflineReason>();
    for (const terminalId of phases.keys()) reasons.set(terminalId, relaunchReasons.current.get(terminalId) ?? 'server-closed');
    relaunchReasons.current = new Map(reasons);
    return reasons;
  };
  const [error, setError] = useState<WorkspaceError | null>(null);
  /*
    Hito 31: las pestanas pedidas que el servidor todavia no confirmo. La barra
    dibuja una provisional por cada una, en el sitio donde va a caer, y el `+`
    de ese proyecto queda apagado hasta que llegue. Ver `PendingOpen`.
  */
  const [pendingOpens, setPendingOpens] = useState<readonly PendingOpen[]>([]);
  /*
    Hito 29. Los avisos de continuacion y los textos prellenados viven aca y no
    en el cuadro: el cuadro no esta montado si no habia ninguna pestana, y el
    texto de la primera continuacion llega antes de que exista.
  */
  const [handoffs, setHandoffs] = useState<Map<TerminalId, HandoffNotice>>(new Map());
  const [prefills, setPrefills] = useState<ComposerPrefill[]>([]);
  const nextPrefillId = useRef(1);
  /** Hitos 43 y 44. Las pestanas con un mensaje devuelto al cuadro y su aviso todavia a la vista. */
  const [returnedMessages, setReturnedMessages] = useState<Map<TerminalId, ReturnedReason>>(new Map());
  /** Hito 53. La sugerencia de la CLI de cada pestana, tal como la manda el servidor. */
  const [suggestions, setSuggestions] = useState<ReadonlyMap<TerminalId, string>>(new Map());
  const [voiceHangUps, setVoiceHangUps] = useState<ReadonlyMap<TerminalId, VoiceHangUpWait>>(new Map());

  // Las pestanas que abrimos nosotros pasan a estar activas; las que abrio otra
  // ventana, no. Por eso se registran los requestId propios.
  const ownRequests = useRef(new Set<string>());
  /**
   * Que hacer con una pestana en cuanto el servidor la abre.
   *
   * El id lo asigna el servidor, asi que quien pide una pestana para
   * *despues* hacerle algo —mandarle una nota, por ejemplo— no lo tiene hasta
   * que llega el `terminal.opened`. Se guarda por `requestId`, que es el unico
   * hilo que une el pedido con la respuesta.
   */
  const pendingOpen = useRef(new Map<string, (terminal: TerminalDescriptor) => void>());
  /*
    Los plazos de las provisionales, uno por pedido. Lo normal es que la suelte
    la respuesta; esto es la red por si no llega ninguna (`PENDING_OPEN_TIMEOUT_MS`).
  */
  const pendingTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const startupRequests = useRef(new Map<string, { agent: AgentId | null; retry: () => void }>());

  /**
   * Suelta la provisional de un pedido, y su plazo.
   *
   * La llaman los tres caminos que ya sueltan "Abriendo…" y "Relanzando…": la
   * confirmacion, el error de **ese** pedido y la reconexion.
   */
  const dropPending = useCallback((requestId: string) => {
    const timer = pendingTimers.current.get(requestId);
    if (timer !== undefined) {
      clearTimeout(timer);
      pendingTimers.current.delete(requestId);
    }
    setPendingOpens((current) =>
      current.some((pending) => pending.requestId === requestId)
        ? current.filter((pending) => pending.requestId !== requestId)
        : current,
    );
  }, []);

  const dropAllPending = useCallback(() => {
    for (const timer of pendingTimers.current.values()) clearTimeout(timer);
    pendingTimers.current.clear();
    startupRequests.current.clear();
    setPendingOpens((current) => (current.length === 0 ? current : []));
  }, []);

  useEffect(() => {
    // Sin token en la URL se intenta igual: tras una recarga autentica la
    // cookie de sesion. Solo si la conexion falla de verdad se avisa.
    const offStatus = connection.onStatus((next) => {
      setStatus(next);
      if (next === 'failed') {
        setError({ message: t('workspace.connectFailed'), at: Date.now() });
      }
    });
    const offMessage = connection.onMessage((message: ServerMessage) => {
      switch (message.type) {
        case 'agent.submitted':
          drafts.submittedAck(message.terminalId, message.requestId, message.delivered);
          break;
        case 'agent.codexQueueResult':
          drafts.submittedAck(message.terminalId, message.requestId, message.result === 'queued');
          break;
        /*
          La lista de CLIs otra vez: cambio lo que anuncia alguna —el usuario
          configuro su status line (hito 27)—, o es la respuesta a "Comprobar".
          Reemplaza a la del `hello`; el resto de lo que trae el `hello` no cambia.
        */
        case 'agents':
          setAgents(message.agents);
          setDefaultAgent(message.defaultAgent);
          break;

        case 'hello':
          // Una conexion nueva trae las sugerencias que valen ahora: las de antes ya no.
          setSuggestions(new Map());
          setVoiceHangUps(new Map());
          setAgents(message.agents);
          setDefaultAgent(message.defaultAgent);
          setHelloReceived(true);
          setServerProtocolVersion(message.protocolVersion);
          setPlatform(message.platform);
          setDefaultCwd(message.defaultCwd);
          setShellName(message.shellName);
          setRemoteClient(message.remoteClient);
          setFileCheck(message.fileCheck);
          setFileWrite(message.fileWrite);
          setNamedPaths(message.namedPaths);
          // Antes de que llegue la lista: las pestanas y la barra ya la nombran en su idioma.
          rememberHelpProject(message.helpProject, message.platform);
          setHelpProject(message.helpProject);
          break;

        case 'terminal.list': {
          setAllTerminals(message.terminals);
          // Lo escrito en una pestana que ya no esta no se guarda ni se muestra.
          drafts.retain(message.terminals.map((terminal) => terminal.terminalId));
          const relaunches = advanceRelaunches(relaunchPhases.current, message.terminals);
          const relaunchChanged =
            relaunches.finished.length > 0 ||
            [...relaunches.phases].some(([id, phase]) => relaunchPhases.current.get(id) !== phase);
          relaunchPhases.current = relaunches.phases;
          if (relaunchChanged) setRelaunching(relaunchingNow(relaunches.phases));
          // La CLI ya arranco —o la pestana se fue—: en los dos casos deja de
          // haber algo que esperar. Salvo un relanzamiento en curso.
          setWaking((current) => {
            if (current.size === 0) return current;
            const next = new Set(current);
            for (const id of current) {
              if (relaunches.phases.has(id)) continue;
              const found = message.terminals.find((t) => t.terminalId === id);
              if (found === undefined || found.alive) next.delete(id);
            }
            return next.size === current.size ? current : next;
          });
          setOfflineReasons((current) => {
            if (current.size === 0) return current;
            const next = new Map([...current].filter(([id]) => message.terminals.some((t) => t.terminalId === id)));
            if (next.size === current.size) return current;
            offlineReasonsRef.current = next;
            return next;
          });
          // La pestana activa se elige solo entre las de la CLI: una consola
          // vive en el panel derecho y no tiene por que robar el foco de la
          // barra de pestanas.
          const agentIds = message.terminals.filter((t) => t.kind === 'agent').map((t) => t.terminalId);
          const consoles = message.terminals.filter((t) => t.kind === 'shell');
          const requested = pendingTab.current;
          pendingTab.current = null;
          setTabTrail((current) => withTabs(current, agentIds, requested));
          setConsoleTrail((current) => withConsoles(current, consoles));
          // El aviso de una continuacion se va con su pestana.
          setHandoffs((current) => {
            if (current.size === 0) return current;
            const next = new Map(current);
            for (const id of current.keys()) {
              if (!message.terminals.some((t) => t.terminalId === id)) next.delete(id);
            }
            return next.size === current.size ? current : next;
          });
          // Y el de un mensaje devuelto, igual.
          setReturnedMessages((current) => {
            if (current.size === 0) return current;
            const next = new Map(
              [...current].filter(([id]) => message.terminals.some((t) => t.terminalId === id)),
            );
            return next.size === current.size ? current : next;
          });
          break;
        }

        /*
          Una continuacion quedo armada (hito 29). Llega despues del
          `terminal.opened` que activo la pestana, y anota el aviso que va
          encima de su cuadro.
        */
        case 'session.continued':
          setHandoffs((current) =>
            new Map(current).set(message.terminalId, {
              sourceAgent: message.source.agent,
              includedTurns: message.includedTurns,
              totalTurns: message.totalTurns,
              totalTurnsIsMinimum: message.totalTurnsIsMinimum,
              delivery: message.delivery,
              prefillReason: null,
            }),
          );
          break;

        /*
          Un texto para el cuadro de una pestana: la continuacion que no se
          manda sola, o que no se pudo mandar. Nunca se manda desde aca.
        */
        case 'composer.prefill': {
          if (drafts.consumeSubmitPrefill(message.terminalId, message.requestId)) break;
          const id = nextPrefillId.current;
          nextPrefillId.current += 1;
          // Lo que volvio porque el usuario apreto "Editar" en la burbuja "enviado" (§6.35.2).
          const fromEdit = message.reason === 'stopped-early' && takeEditStop(message.terminalId);
          setPrefills((current) => [
            ...current,
            {
              id,
              terminalId: message.terminalId,
              text: message.text,
              pasted: message.pasted ?? [],
              // La continuacion y lo que el usuario saco para corregirlo: cola, programado o enviado (§6.35).
              focus: message.reason === 'no-delivery' || message.reason === 'queue-edit' || message.reason === 'unscheduled' || fromEdit,
            },
          ]);
          const { reason } = message;
          /*
            Un mensaje que la CLI no llego a entregar y volvio al cuadro (hito
            43): no es de ninguna continuacion, y tiene su propio aviso. Salvo
            el que el usuario saco con "Editar": lo pidio, sin aviso.
          */
          if (fromEdit) break;
          if (reason === 'returned-by-cli' || reason === 'stopped-early') {
            setReturnedMessages((current) =>
              current.get(message.terminalId) === reason ? current : new Map(current).set(message.terminalId, reason),
            );
            break;
          }
          // El mensaje antes del que se volvio (hito 44), el pedido de las notas de
          // una rama aparte (hito 48), la cola que se saco para editarla (§6.35.1)
          // o un mensaje programado que se cancelo (hito 51): los pidio el usuario, sin aviso.
          if (reason === 'rewound' || reason === 'requested' || reason === 'queue-edit' || reason === 'unscheduled') break;
          setHandoffs((current) => {
            const notice = current.get(message.terminalId);
            if (notice === undefined) return current;
            return new Map(current).set(message.terminalId, {
              ...notice,
              delivery: 'prefilled',
              prefillReason: reason,
            });
          });
          break;
        }

        /*
          Los borradores que guarda el servidor (§6.29): la foto al conectar, y
          despues cada cambio, venga de esta ventana o de otra. Van al cuadro de
          las pestanas donde aca no hay nada sin guardar.
        */
        case 'composer.drafts':
          drafts.restore(message.drafts);
          break;

        // Una charla que se pidio colgar y sigue abierta, o que ya se colgo (§5.3.3). Lo demas de la voz es del cuadro.
        case 'agent.voice.status':
          setVoiceHangUps((current) => nextHangUps(current, message));
          break;

        // Hito 53: la sugerencia de la CLI de una pestana, o que ya no hay (§5.3.2).
        case 'composer.suggestion':
          setSuggestions((current) => withSuggestion(current, message.terminalId, message.text));
          break;

        case 'terminal.opened': {
          startupRequests.current.delete(message.requestId);
          // La de verdad ya esta en la lista: la provisional sobra, y sale
          // antes de activar nada para que no se dibujen las dos.
          dropPending(message.requestId);
          if (ownRequests.current.delete(message.requestId)) {
            // Abrir una consola no cambia de pestana: se abre al costado.
            if (message.terminal.kind === 'agent') {
              setActiveTerminal(message.terminal.terminalId);
            }
          }
          const waiting = pendingOpen.current.get(message.requestId);
          if (waiting !== undefined) {
            pendingOpen.current.delete(message.requestId);
            waiting(message.terminal);
          }
          break;
        }

        case 'terminal.activity':
          setActivity((current) => {
            if (current.get(message.terminalId) === message.activity) return current;
            return new Map(current).set(message.terminalId, message.activity);
          });
          setOfflineReasons((current) => {
            const reason = message.offlineReason ?? null;
            if ((current.get(message.terminalId) ?? null) === reason) return current;
            const next = new Map(current);
            if (reason === null) next.delete(message.terminalId);
            else next.set(message.terminalId, reason);
            offlineReasonsRef.current = next;
            return next;
          });
          break;

        case 'index.status':
          setIndexStatus(message.status);
          break;

        case 'index.projects':
          setProjects((previous) =>
            mergeProjects(previous, message.projects, message.replace),
          );
          break;

        case 'error':
          // Lo de un dialogo de ramas aparte lo dice el dialogo (hito 48), pero la
          // provisional de su pestana se suelta igual.
          if (isWorktreeDialogRequest(message.requestId)) {
            if (message.detail !== undefined) console.error('[servidor]', message.detail);
            if (message.requestId !== undefined) {
              ownRequests.current.delete(message.requestId);
              pendingOpen.current.delete(message.requestId);
              dropPending(message.requestId);
            }
            break;
          }
          // Un pedido del panel de memoria lo explica el panel, junto al
          // formulario que lo provoco: repetirlo arriba eran dos avisos con dos ×.
          if (isMemoryPanelRequest(message.requestId)) {
            if (message.detail !== undefined) console.error('[servidor]', message.detail);
            break;
          }
          // Lo mismo con la copia propia (hito 28): lo dice su dialogo, o su
          // propio aviso si el dialogo esta cerrado. Ver `useVault`.
          if (message.code === 'vault-failed') break;
          // Y ubicar un proyecto (hito 56): lo dice su dialogo, o el aviso de quitar. Ver `useProjectLocations`.
          if (message.code === 'location-failed') break;
          // Y la busqueda global (hito 29): lo dice su linea de estado, en la barra.
          if (message.code === 'search-failed') break;
          // Y el acceso remoto (hito 37): lo dice su dialogo. Ver `useRemoteAccess`.
          if (message.code === 'remote-failed') break;
          // Y Ajustes (Hito 41): lo dice su ventana. Ver `useAppSettings`.
          if (message.code === 'settings-failed') break;
          // Y volver a antes de un mensaje (hito 44): lo dice su dialogo. Ver `useRewind`.
          if (message.code === 'rewind-failed') break;
          setError({
            message: serverTextMessage(message.text), at: Date.now(),
            ...(message.detail === undefined ? {} : { detail: message.detail }),
            ...((message.code === 'spawn-failed' || message.code === 'internal') && message.requestId !== undefined
              && startupRequests.current.has(message.requestId)
              ? { startup: startupRequests.current.get(message.requestId)! } : {}),
          });
          if (message.requestId !== undefined) startupRequests.current.delete(message.requestId);
          // Un fallo al abrir la CLI no puede dejar el boton diciendo
          // "Abriendo…" para siempre. Ni "Relanzando…".
          setWaking((current) => (current.size === 0 ? current : new Set()));
          if (relaunchPhases.current.size > 0) {
            relaunchPhases.current = new Map();
            setRelaunching(relaunchingNow(relaunchPhases.current));
          }
          if (message.detail !== undefined) console.error('[servidor]', message.detail);
          if (message.requestId !== undefined) {
            ownRequests.current.delete(message.requestId);
            // La pestana no se abrio: lo que iba a pasar despues, tampoco.
            pendingOpen.current.delete(message.requestId);
            dropPending(message.requestId);
          }
          break;

        // La salida de las terminales la consume cada TerminalView; la
        // conversacion, useConversation; git y archivos, useGit y useFiles;
        // las notas, useNotes.
        case 'terminal.output':
        case 'terminal.replay':
        case 'terminal.exit':
        case 'terminal.closed':
        case 'conversation.reset':
        case 'conversation.append':
        case 'conversation.page':
        case 'conversation.state':
        case 'conversation.toolCall':
        case 'git.status':
        case 'git.diff':
        case 'files.listing':
        case 'files.preview':
        case 'files.results':
        case 'notes.list':
        case 'notes.imageData':
        case 'search.progress':
        case 'search.results':
          break;
      }
    });

    /*
      Al reconectar se sueltan "Abriendo…" y "Relanzando…" (hito 29, M2). Los
      dos esperan algo que pudo perderse con el socket viejo: el `error` de un
      fallo se mando a quien ya no estaba, y un relanzamiento pudo terminar sin
      que esta pagina viera la lista del medio —el TUI viejo muerto—, que es la
      unica que lo hace avanzar. La lista que manda el servidor al conectar dice
      como quedo cada pestana, y con eso decide la barra: Relanzar si el motivo
      sigue, la de siempre si no. Corre despues de vaciar la cola de salida, asi
      que un clic con el socket caido tampoco queda esperando.
    */
    const offReopen = connection.onReopen(() => {
      // La respuesta a un pedido viaja por el socket que lo recibio: con el
      // socket caido no va a llegar nunca, y la lista que manda el servidor al
      // conectar ya dice que pestanas hay.
      dropAllPending();
      setWaking((current) => (current.size === 0 ? current : new Set()));
      if (relaunchPhases.current.size > 0) {
        relaunchPhases.current = new Map();
        setRelaunching(relaunchingNow(relaunchPhases.current));
      }
    });

    connection.connect();

    return () => {
      offStatus();
      offMessage();
      offReopen();
      connection.close();
    };
  }, [connection, drafts, dropPending, dropAllPending, setActiveTerminal]);

  /*
    Los borradores del cuadro (§6.29), aparte de la conexion. Al reconectar
    puede ser otro servidor, y no se le manda ninguno hasta que diga que los
    guarda. Y si la pagina se cierra, se recarga o queda escondida —el telefono
    la manda al fondo—, lo que esperaba la pausa del teclado sale ya: cerrar la
    ventana un segundo despues de escribir no puede perder ese segundo.
  */
  useEffect(() => {
    const offReopen = connection.onReopen(() => drafts.reconnected());
    const flushDrafts = (): void => drafts.flushAll();
    const flushWhenHidden = (): void => {
      if (document.visibilityState === 'hidden') drafts.flushAll();
    };
    window.addEventListener('pagehide', flushDrafts);
    document.addEventListener('visibilitychange', flushWhenHidden);
    return () => {
      offReopen();
      window.removeEventListener('pagehide', flushDrafts);
      document.removeEventListener('visibilitychange', flushWhenHidden);
    };
  }, [connection, drafts]);

  // Los plazos de las provisionales no sobreviven al desmontaje.
  useEffect(() => dropAllPending, [dropAllPending]);

  const openTerminal = useCallback(
    function open(options: OpenTerminalRequest) {
      const requestId = crypto.randomUUID();
      startupRequests.current.set(requestId, { agent: options.agent ?? defaultAgent, retry: () => open(options) });
      if (startupRequests.current.size > 64) startupRequests.current.delete(startupRequests.current.keys().next().value!);
      ownRequests.current.add(requestId);
      if (options.onOpened !== undefined) {
        pendingOpen.current.set(requestId, options.onOpened);
      }
      /*
        La provisional se anota **antes** de mandar: es lo que hace que el clic
        conteste en el acto, que es todo el pedido. Sale con `terminal.opened`,
        con el `error` de este mismo pedido, al reconectar, o por plazo.
      */
      setPendingOpens((current) => [
        ...current,
        {
          requestId,
          cwd: options.cwd,
          agent: options.agent ?? null,
          label: options.label ?? '',
          at: Date.now(),
        },
      ]);
      const timer = setTimeout(() => dropPending(requestId), PENDING_OPEN_TIMEOUT_MS);
      pendingTimers.current.set(requestId, timer);
      // Hito 66: la ayuda la abre el servidor en su carpeta; contesta igual que `terminal.open`.
      if (options.help === true) {
        connection.send({ type: 'help.open', requestId, ...(options.agent !== undefined ? { agent: options.agent } : {}) });
        return;
      }
      connection.send({
        type: 'terminal.open',
        requestId,
        cwd: options.cwd,
        ...(options.resumeSessionId !== undefined
          ? { resumeSessionId: options.resumeSessionId }
          : {}),
        ...(options.label !== undefined ? { label: options.label } : {}),
        ...(options.agent !== undefined ? { agent: options.agent } : {}),
        ...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
      });
    },
    [connection, dropPending, defaultAgent],
  );

  const openShell = useCallback(
    (cwd: string) => {
      // Sin requestId propio: una consola no pasa a ser la pestana activa, asi
      // que no hay nada que casar con la respuesta. Igual se manda uno porque
      // el protocolo lo exige y porque un error vuelve con el puesto.
      connection.send({ type: 'terminal.open', requestId: crypto.randomUUID(), cwd, kind: 'shell' });
    },
    [connection],
  );

  const closeTerminal = useCallback(
    (terminalId: TerminalId, keepScheduled = false) =>
      connection.send({ type: 'terminal.close', terminalId, ...(keepScheduled ? { keepScheduled: true } : {}) }),
    [connection],
  );

  const wakeTerminal = useCallback(
    function wake(terminalId: TerminalId) {
      const requestId = crypto.randomUUID();
      startupRequests.current.set(requestId, {
        agent: allTerminals.find((terminal) => terminal.terminalId === terminalId)?.agent ?? null,
        retry: () => wake(terminalId),
      });
      if (startupRequests.current.size > 64) startupRequests.current.delete(startupRequests.current.keys().next().value!);
      setWaking((current) => new Set(current).add(terminalId));
      // Con el servidor cerrado o la cuenta sin validar, despertar es relanzar: el TUI viejo sale antes (M2).
      const reason = offlineReasonsRef.current.get(terminalId);
      if (reason !== undefined) {
        relaunchPhases.current = new Map(relaunchPhases.current).set(terminalId, 'waiting-exit');
        relaunchReasons.current.set(terminalId, reason);
        setRelaunching(relaunchingNow(relaunchPhases.current));
      }
      connection.send({ type: 'terminal.wake', terminalId, requestId });
    },
    [connection, allTerminals],
  );

  const renameTerminal = useCallback(
    (terminalId: TerminalId, label: string) =>
      connection.send({ type: 'terminal.rename', terminalId, label }),
    [connection],
  );

  const reorderTabs = useCallback(
    (terminalIds: TerminalId[]) => connection.send({ type: 'tabs.reorder', terminalIds }),
    [connection],
  );

  const archiveSessions = useCallback(
    (sessionIds: string[], archived: boolean) =>
      connection.send({ type: 'session.archive', sessionIds, archived }),
    [connection],
  );

  const continueSession = useCallback(
    (source: { agent: SessionAgentId; sessionId: string }, target: AgentId, label: string) => {
      const requestId = crypto.randomUUID();
      // Como una pestana que se abre desde aca: sin esto, el `terminal.opened`
      // de la continuacion no la activaria (B5).
      ownRequests.current.add(requestId);
      connection.send({
        type: 'session.continue',
        requestId,
        agent: source.agent,
        sessionId: source.sessionId,
        target,
        label,
      });
    },
    [connection],
  );

  const openReadOnlySession = useCallback(
    (source: { agent: SessionAgentId; sessionId: string }, label: string) => {
      const requestId = crypto.randomUUID();
      ownRequests.current.add(requestId);
      connection.send({
        type: 'session.openReadOnly',
        requestId,
        agent: source.agent,
        sessionId: source.sessionId,
        label,
      });
    },
    [connection],
  );

  const expectTab = useCallback(
    (requestId: string, pending: { cwd: string; label: string; agent: AgentId | null } | null) => {
      ownRequests.current.add(requestId);
      if (pending === null) return;
      setPendingOpens((current) => [...current, { requestId, ...pending, at: Date.now() }]);
      const timer = setTimeout(() => dropPending(requestId), PENDING_OPEN_TIMEOUT_MS);
      pendingTimers.current.set(requestId, timer);
    },
    [dropPending],
  );

  const dismissHandoff = useCallback((terminalId: TerminalId) => {
    setHandoffs((current) => {
      if (!current.has(terminalId)) return current;
      const next = new Map(current);
      next.delete(terminalId);
      return next;
    });
  }, []);

  const dismissReturned = useCallback((terminalId: TerminalId) => {
    setReturnedMessages((current) => {
      if (!current.has(terminalId)) return current;
      const next = new Map(current);
      next.delete(terminalId);
      return next;
    });
  }, []);

  /*
    Hito 53. Al mandar, la sugerencia se va en el acto: el servidor tambien lo
    dice, pero recien cuando la CLI recibio el mensaje, y mientras tanto el
    cuadro vacio la volveria a pintar.
  */
  const dismissSuggestion = useCallback((terminalId: TerminalId) => {
    setSuggestions((current) => withSuggestion(current, terminalId, null));
  }, []);

  const prefillApplied = useCallback((id: number) => {
    setPrefills((current) => (current.some((item) => item.id === id) ? current.filter((item) => item.id !== id) : current));
  }, []);

  const refreshIndex = useCallback(
    () => connection.send({ type: 'index.refresh' }),
    [connection],
  );

  const refreshAgents = useCallback(
    () => connection.send({ type: 'agents.refresh' }),
    [connection],
  );

  const dismissError = useCallback(() => setError(null), []);

  // Una sola lista del servidor, dos vistas. Repartirla aca y no en cada
  // componente es lo que evita que alguien se olvide del filtro y le muestre
  // una consola a la barra de pestanas.
  const terminals = useMemo(
    () => allTerminals.filter((terminal) => terminal.kind === 'agent'),
    [allTerminals],
  );
  const shells = useMemo(
    () => allTerminals.filter((terminal) => terminal.kind === 'shell'),
    [allTerminals],
  );

  // `summarizeAgents` arma textos: el idioma entra en las dependencias.
  const locale = useLocale();
  const summary = useMemo(
    () => summarizeAgents(agents, helloReceived, serverProtocolVersion),
    [agents, helloReceived, serverProtocolVersion, locale],
  );
  const capabilitiesFor = useCallback(
    (agent: AgentId | null): AgentCapabilities =>
      (agent === null ? undefined : agents.find((info) => info.id === agent)?.capabilities) ??
      NO_CAPABILITIES,
    [agents],
  );
  const offerAgentChoice = useMemo(() => shouldOfferAgentChoice(agents), [agents]);

  return {
    connection,
    status,
    agents,
    defaultAgent,
    capabilitiesFor,
    offerAgentChoice,
    cliAvailable: summary.cliAvailable,
    cliVersion: summary.cliVersion,
    cliMissingMessage: summary.cliMissingMessage,
    platform,
    defaultCwd,
    environmentNotice: summary.environmentNotice,
    shellName,
    remoteClient,
    fileCheck,
    fileWrite,
    namedPaths,
    helpProject,
    terminals,
    shells,
    /** Hito 31: las pedidas que el servidor todavia no confirmo. */
    pendingOpens,
    activeTerminalId,
    previousTerminalId: previousTab(tabTrail),
    passingTabs: tabTrail.passing,
    projects,
    indexStatus,
    error,
    dismissError,
    setActiveTerminal,
    passTerminal,
    endPass,
    consoleTrail,
    setActiveConsole,
    openTerminal,
    openShell,
    closeTerminal,
    wakeTerminal,
    waking,
    activity,
    offlineReasons,
    relaunching,
    renameTerminal,
    reorderTabs,
    refreshIndex,
    refreshAgents,
    archiveSessions,
    continueSession,
    openReadOnlySession,
    expectTab,
    handoffs,
    dismissHandoff,
    returnedMessages,
    dismissReturned,
    suggestions,
    voiceHangUps,
    dismissSuggestion,
    prefills,
    prefillApplied,
    drafts,
  };
}
