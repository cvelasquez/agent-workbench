/**
 * Registro de terminales vivas.
 *
 * REGLA DE ARQUITECTURA (CLAUDE.md 3.0): las pty viven aca, no en el
 * WebSocket. Un socket que se cae no mata nada; recargar el navegador tampoco.
 * Una terminal muere solo si la cierra el usuario, si el proceso termina, o si
 * se apaga el servidor.
 *
 * De eso salen dos cosas que este archivo implementa:
 *  - cada terminal guarda su salida reciente para repintar al reenganchar
 *  - los oyentes van y vienen; la terminal sigue igual
 */

import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { stat } from 'node:fs/promises';
import {
  insertionIndex,
  launchEffortFor,
  tabStartsReadOnly,
  launchModelFor,
  preferredLaunchModeFor,
  serverText,
  type AgentId,
  type ContinuedFrom,
  type PermissionMode,
  type SessionId,
  type TerminalActivity,
  type TerminalDescriptor,
  type TerminalId,
  type TerminalKind,
  type TerminalOfflineReason,
  type TabWorktree,
} from '@agent-workbench/shared';
import type { AgentAdapter, CliLocation, LaunchHook, LaunchInput, LaunchPlan } from './agents/adapter.js';
import {
  resolveAgentForOpen,
  type AgentRegistry,
  type RegisteredAgent,
} from './agents/registry.js';
import { debugLog } from './debug.js';
import { LaunchHookSlot } from './launch-hook-slot.js';
import { OutputBuffer } from './output-buffer.js';
import { PtySession, type LaunchSpec } from './pty-session.js';
import { createPtyScreen, type PtyScreen } from './pty-screen.js';
import type { ShellLocation } from './shell-locator.js';

import { ActivityBook, wakeActionFor, type ActivityEntry } from './terminal-activity.js';
import { TerminalOpenError, resolveLaunchPlan } from './terminal-open-error.js';
import {
  WorkspaceStore,
  mergePersistedTabs,
  orderedTabs,
  persistableTabs,
  type ForeignTab,
  type PersistedTab,
  type PlacedTab,
  type WorkspaceState,
} from './workspace-store.js';

/** Tope defensivo: cada pestana es un proceso real. */
export const MAX_TERMINALS = 24;

/** Cuanto se espera a que termine la CLI de una pestana que se relanza. */
const RESTART_EXIT_TIMEOUT_MS = 10_000;
/** Cuanto se espera a que terminen las CLIs al apagar el servidor. */
const EXIT_WAIT_MS = 1_000;

const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;

export type OutputListener = (terminalId: TerminalId, chunk: string) => void;

/**
 * De que CLI es una sesion del historial, o null si no se sabe.
 *
 * Lo contesta el indice. Es lo que decide con que CLI se reanuda una sesion
 * cuando el cliente no lo dice.
 */
export type SessionAgentLookup = (sessionId: string) => AgentId | null;

/**
 * La rama de la carpeta de una pestana y su carpeta principal, o null fuera de
 * git (hito 48). Lo contesta `WorktreeLinks.tabWorktree`, leyendo `.git`.
 */
export type TabWorktreeLookup = (cwd: string) => Promise<TabWorktree | null>;

interface TerminalEntry {
  descriptor: TerminalDescriptor;
  /**
   * La pty, o null si la pestana esta **dormida**.
   *
   * Dormida es una pestana sin proceso: existe, se lee su conversacion, sus
   * archivos y su git, y no hay ninguna CLI corriendo. Es lo que devuelve una
   * restauracion — arrancar la aplicacion no lanza seis procesos de varios
   * cientos de MB para leer lo que ya esta escrito en el JSONL.
   *
   * Tambien queda en null cuando el proceso termina, pero eso se distingue por
   * el `exitCode` del descriptor: son dos cosas distintas para el usuario.
   */
  session: PtySession | null;
  buffer: OutputBuffer;
  listeners: Set<OutputListener>;
  /**
   * Ultimo tamano que pidio el cliente, aunque no hubiera pty.
   *
   * Es lo que hace que una pestana dormida no despierte en 80x24. El cliente
   * mide el contenedor y manda `resize` igual —la terminal esta montada aunque
   * la pestana no tenga proceso—, asi que cuando aparece la pty ya sabemos de
   * que tamano tiene que nacer. Un pty desincronizado rompe el renderizado de
   * la CLI (§3.1), y "se arregla solo cuando el usuario mueva el divisor" no es
   * un arreglo.
   */
  size: { cols: number; rows: number };
  /** Corta la suscripcion al estado que la CLI publica por proceso. */
  stopWatchingActivity: (() => void) | null;
  /**
   * Lo que el adaptador dejo corriendo despues de lanzar, si dejo algo.
   *
   * Con Claude Code es la espera del dialogo de reanudar, que se abandona en
   * cuanto alguien escribe o la pestana se cierra: a partir de ahi el menu ya
   * no esta como lo dejamos y un `2` cae en cualquier lado (ver
   * `agents/claude-code/resume-dialog.ts`). Con una CLI que pone el id de sesion
   * ella misma es la busqueda de esa sesion, que en cambio vive mientras se
   * escribe. Quien recibe cada momento lo decide `launch-hook-slot.ts`.
   */
  launchHook: LaunchHookSlot;
  /**
   * Epoch ms del lanzamiento de la pty actual, o null si nunca tuvo.
   *
   * Lo pregunta el socket antes de mandar un mensaje a una CLI que no publica
   * su estado: una llamada a herramienta abierta de **este** proceso puede
   * estar esperando una aprobacion, una de un proceso anterior quedo huerfana.
   */
  launchedAt: number | null;
  /**
   * Por que la CLI de este lanzamiento no puede seguir, si el adaptador lo aviso
   * (`reportOffline`, §12.21); null si nada. Manda sobre el estado que publica
   * la CLI hasta el lanzamiento siguiente.
   */
  launchProblem: TerminalOfflineReason | null;
  /**
   * true mientras se prepara un lanzamiento (hito 29, D23).
   *
   * `launch()` de un adaptador puede ser asincrono, y entre el pedido y la pty
   * pasa tiempo: sin esto, un segundo "Abrir CLI" lanzaria otro proceso sobre
   * la misma pestana y el primero quedaria huerfano. Un despertar que encuentra
   * la entrada lanzando devuelve el descriptor sin lanzar nada.
   */
  launching: boolean;
}

export interface OpenTerminalOptions {
  cwd: string;
  /** `agent` (la CLI) por omision. `shell` abre la consola del sistema. */
  kind?: TerminalKind;
  /**
   * Que CLI. Sin el campo decide `resolveAgentForOpen`. Solo para `agent`.
   */
  agent?: AgentId;
  /** Si viene, se reanuda esa conversacion. Solo para `agent`. */
  resumeSessionId?: string;
  label?: string;
  cols?: number;
  rows?: number;
  /**
   * Hito 49. Una pestana de revision: su CLI arranca en su modo de solo lectura,
   * si lo tiene, y despierta igual. Solo para `agent`.
   */
  review?: boolean;
  /** Hito 69. Conversacion de origen cuando esta pestana nace de `↪`. */
  continuedFrom?: ContinuedFrom | null;
  /** Solo servidor: aceptar el dialogo de confianza en una carpeta de rama recien creada por la app. */
  autoTrust?: boolean;
}

// Vive en su propio modulo para que se pueda reconocer sin cargar node-pty.
export { TerminalOpenError } from './terminal-open-error.js';

export interface TerminalRegistryEvents {
  output: (terminalId: TerminalId, chunk: string) => void;
  exit: (terminalId: TerminalId, exitCode: number, signal: number | null) => void;
  changed: () => void;
  /**
   * Cambio lo que esta haciendo la CLI de esa pestana.
   *
   * Va aparte de `changed` porque late cada 700 ms y `changed` reenvia la lista
   * entera de pestanas: seria repetir todo para cambiar una palabra.
   * `offlineReason` solo con `offline` y un motivo (hito 29, M2).
   */
  activity: (terminalId: TerminalId, activity: TerminalActivity, offlineReason: TerminalOfflineReason | null) => void;
  /**
   * Cambio la sesion de una pestana de agente.
   *
   * Pasa con una CLI que pone el id ella misma: la pestana nace sin id y lo
   * gana cuando se descubre. Y al relanzar una pestana cuyo lanzamiento dice
   * otra cosa que la que tenia —un id nuevo, o `''` si la sesion ya no esta—.
   * El hub suelta el seguidor viejo y sigue el nuevo. Con Claude Code no pasa:
   * el id se fija al lanzar y no cambia.
   */
  session: (terminalId: TerminalId, sessionId: SessionId) => void;
}

export declare interface TerminalRegistry {
  on<E extends keyof TerminalRegistryEvents>(
    event: E,
    listener: TerminalRegistryEvents[E],
  ): this;
  emit<E extends keyof TerminalRegistryEvents>(
    event: E,
    ...args: Parameters<TerminalRegistryEvents[E]>
  ): boolean;
}

export class TerminalRegistry extends EventEmitter {
  private readonly terminals = new Map<TerminalId, TerminalEntry>();
  private order: TerminalId[] = [];
  /** La ultima actividad avisada de cada pestana, para quien se conecta despues. */
  private readonly activity = new ActivityBook();
  /**
   * Pestanas guardadas de una CLI conocida que no esta disponible. No estan en
   * pantalla, pero se vuelven a guardar en su lugar: desinstalar una CLI un rato
   * no puede borrar las pestanas que tenia.
   */
  private unavailableTabs: PlacedTab[] = [];
  /** Pestanas guardadas de una CLI que esta build no conoce. Idem, crudas. */
  private foreignTabs: ForeignTab[] = [];
  /** La app se esta cerrando: ya no se guarda nada (ver `persist`). */
  private disposed = false;

  constructor(
    private readonly agents: AgentRegistry,
    /** La consola que abre una nueva. Cambia con Ajustes (`setShell`, Hito 41); las abiertas siguen. */
    private shell: ShellLocation | null,
    private readonly store: WorkspaceStore,
    /**
     * De que CLI es una sesion que se reanuda. Sin indice que conteste, nadie
     * lo sabe y decide la CLI por defecto (ver `resolveAgentForOpen`).
     */
    private readonly sessionAgentOf: SessionAgentLookup = () => null,
    /** Hito 48. Sin quien conteste, ninguna pestana sabe su rama: la barra es la de siempre. */
    private readonly tabWorktreeOf: TabWorktreeLookup = () => Promise.resolve(null),
    /**
     * Hito 60 (§4.8.2). El esfuerzo al abrir que Ajustes guardo para una CLI, sin
     * validar. Sin quien conteste, toda CLI se lanza como siempre.
     */
    private readonly launchEffortOf: (agent: AgentId) => string | null = () => null,
    /**
     * Hito 61 (§4.8.3). El modelo al abrir que Ajustes guardo para una CLI, sin
     * validar. Sin quien conteste, toda CLI se lanza como siempre.
     */
    private readonly launchModelOf: (agent: AgentId) => string | null = () => null,
    /**
     * Hito 66 (§6.41, E6). true en la carpeta de ayuda y las de adentro: toda
     * pestana de agente que se lanza ahi arranca en solo lectura, como la de
     * revision, sin marca de revision. Sin quien conteste, ninguna.
     */
    private readonly readOnlyFolder: (cwd: string) => boolean = () => false,
    /**
     * Hito 68. El modo de permiso al abrir que Ajustes guardo para una CLI, sin
     * validar. Sin quien conteste, toda CLI se lanza con su modo por defecto.
     */
    private readonly launchModeOf: (agent: AgentId) => PermissionMode | null = () => null,
  ) {
    super();
  }

  /** Hito 66: el campo `help` de una pestana de agente en `cwd`; ausente fuera de la carpeta de ayuda. */
  private helpFieldFor(kind: TerminalKind, cwd: string): { help?: true } {
    return kind === 'agent' && this.readOnlyFolder(cwd) ? { help: true } : {};
  }

  /** La rama de una carpeta, sin que un fallo al leer `.git` frene una pestana. */
  private async worktreeFor(kind: TerminalKind, cwd: string): Promise<TabWorktree | null> {
    if (kind !== 'agent') return null;
    try {
      return await this.tabWorktreeOf(cwd);
    } catch {
      return null;
    }
  }

  /**
   * Vuelve a leer la rama de cada pestana de agente (o de una sola) y avisa si
   * alguna cambio. Lo llaman crear y quitar una rama aparte, y el panel de git
   * cuando ve otra rama: un `git checkout` en la terminal cambia la etiqueta.
   */
  async refreshWorktrees(terminalId?: TerminalId): Promise<void> {
    let changed = false;
    for (const [id, entry] of this.terminals) {
      if (terminalId !== undefined && id !== terminalId) continue;
      const next = await this.worktreeFor(entry.descriptor.kind, entry.descriptor.cwd);
      // Cerrada mientras se leia.
      if (this.terminals.get(id) !== entry) continue;
      if (JSON.stringify(next) === JSON.stringify(entry.descriptor.worktree)) continue;
      entry.descriptor = { ...entry.descriptor, worktree: next };
      changed = true;
    }
    if (changed) this.emit('changed');
  }

  /** Otra consola para las que se abran desde ahora (Ajustes, Hito 41). Las abiertas no cambian. */
  setShell(shell: ShellLocation | null): void {
    this.shell = shell;
  }

  list(): TerminalDescriptor[] {
    return this.order
      .map((id) => this.terminals.get(id)?.descriptor)
      .filter((descriptor): descriptor is TerminalDescriptor => descriptor !== undefined);
  }

  getOrder(): TerminalId[] {
    return [...this.order];
  }

  has(terminalId: TerminalId): boolean {
    return this.terminals.has(terminalId);
  }

  /** Descriptor de una pestana, o null si ya no existe. */
  get(terminalId: TerminalId): TerminalDescriptor | null {
    return this.terminals.get(terminalId)?.descriptor ?? null;
  }

  /**
   * Que ejecutable corresponde a cada tipo, ya comprobado.
   *
   * Devuelve una union discriminada y no dos campos opcionales: asi el sitio
   * que arma el `LaunchSpec` no puede olvidarse de comprobar el null, porque el
   * tipo no se lo permite.
   */
  private launcherFor(
    kind: TerminalKind,
    agent: AgentId | null,
  ):
    | { kind: 'agent'; agent: RegisteredAgent & { location: CliLocation } }
    | { kind: 'shell'; shell: ShellLocation } {
    if (kind === 'agent') {
      const registered = agent === null ? null : this.agents.get(agent);
      if (registered === null || registered.location === null) {
        throw new TerminalOpenError(
          'cli-not-found',
          serverText('cliNotFound'),
        );
      }
      return {
        kind: 'agent',
        agent: { adapter: registered.adapter, location: registered.location },
      };
    }
    if (this.shell === null) {
      throw new TerminalOpenError(
        'shell-not-found',
        serverText('shellNotFound'),
      );
    }
    return { kind: 'shell', shell: this.shell };
  }

  /**
   * Abre una pestana o una consola.
   *
   * Sin `resumeSessionId` generamos el UUID nosotros y se lo proponemos al
   * adaptador; con Claude Code va con `--session-id`: asi sabemos de antemano
   * que archivo JSONL va a escribir la CLI, y el Hito 3 no tiene que adivinarlo
   * mirando el directorio.
   *
   * Una consola (`kind: 'shell'`) no lleva nada de eso: no tiene CLI, no
   * escribe historial, su `sessionId` queda vacio y no se guarda entre
   * arranques.
   */
  async open(options: OpenTerminalOptions): Promise<TerminalDescriptor> {
    const kind: TerminalKind = options.kind ?? 'agent';
    /*
      Una CLI pedida que no tiene adaptador aca no cae a la de por defecto:
      abrir otra que la pedida es peor que no abrir nada. Distinto de una CLI
      registrada que no esta instalada, que sigue siendo `cli-not-found`.
    */
    if (kind === 'agent' && options.agent !== undefined && this.agents.get(options.agent) === null) {
      throw new TerminalOpenError(
        'agent-unsupported',
        serverText('agentUnknown'),
        options.agent,
      );
    }
    const agent =
      kind === 'agent'
        ? resolveAgentForOpen({
            requested: options.agent,
            cwd: options.cwd,
            resumeSessionId: options.resumeSessionId,
            sessionAgent:
              options.resumeSessionId === undefined
                ? null
                : this.sessionAgentOf(options.resumeSessionId),
            tabs: this.list(),
            defaultAgent: this.agents.defaultAgent(),
            platform: process.platform,
          })
        : null;
    // Se resuelve que se va a lanzar antes que nada: asi el error que ve el
    // usuario es "falta la CLI" o "falta la consola" y no uno de mas adelante.
    this.launcherFor(kind, agent);

    if (this.terminals.size >= MAX_TERMINALS) {
      throw new TerminalOpenError(
        'too-many-terminals',
        serverText('tooManyTabs', { max: MAX_TERMINALS }),
      );
    }

    await this.assertDirectory(options.cwd);
    const worktree = await this.worktreeFor(kind, options.cwd);

    const resumed = kind === 'agent' && options.resumeSessionId !== undefined;
    const terminalId = randomUUID();
    const descriptor: TerminalDescriptor = {
      terminalId,
      kind,
      agent,
      cwd: options.cwd,
      // Provisional: `spawn` lo confirma con lo que diga el adaptador.
      sessionId: kind === 'agent' ? (options.resumeSessionId ?? randomUUID()) : '',
      // Una consola lleva el nombre de la suya: desde el Hito 41 pueden convivir
      // PowerShell y Git Bash, y el nombre de la consola nueva ya no es el de todas.
      label: options.label ?? (kind === 'shell' ? (this.shell?.name ?? '') : ''),
      resumed,
      createdAt: Date.now(),
      // Lo pone `spawn`. Una entrada que no llega a tener proceso no queda en
      // el registro: el catch de abajo la saca.
      alive: false,
      exitCode: null,
      sleeping: true,
      launchedAt: null,
      worktree,
      review: kind === 'agent' && options.review === true,
      ...this.helpFieldFor(kind, options.cwd),
      ...(kind === 'agent' && options.continuedFrom != null ? { continuedFrom: options.continuedFrom } : {}),
    };

    const entry: TerminalEntry = {
      descriptor,
      session: null,
      buffer: new OutputBuffer(),
      listeners: new Set(),
      size: { cols: options.cols ?? DEFAULT_COLS, rows: options.rows ?? DEFAULT_ROWS },
      launchHook: new LaunchHookSlot(),
      launchedAt: null,
      launchProblem: null,
      stopWatchingActivity: null,
      launching: true,
    };
    this.terminals.set(terminalId, entry);

    try {
      /*
        `spawn` espera al adaptador. Con Claude Code `launch` devuelve un valor y
        el `await` no cambia nada que se vea: `open` ya era asincrono. Una
        entrada que se solto mientras tanto (el apagado) no lanza nada, y eso
        para quien abre es un fallo: no hay pestana.
      */
      const spawned = await this.spawn(entry, {
        resume: resumed,
        ...(options.autoTrust === true ? { autoTrust: true } : {}),
      });
      if (!spawned) {
        throw new TerminalOpenError('spawn-failed', serverText('tabClosedWhileOpening'));
      }
    } catch (error) {
      if (this.terminals.get(terminalId) === entry) this.terminals.delete(terminalId);
      throw error;
    } finally {
      entry.launching = false;
    }

    this.insertInOrder(terminalId, entry.descriptor);
    this.persist();
    this.emit('changed');

    return entry.descriptor;
  }

  /**
   * Le da proceso a una pestana dormida, o revive una que murio.
   *
   * Es la otra mitad de restaurar sin lanzar nada: la pestana ya esta en
   * pantalla con su conversacion, y esto es lo que pasa cuando el usuario
   * quiere escribirle al agente. Reusa el mismo `terminalId` y el mismo
   * `sessionId` — no es una pestana nueva, es la misma.
   */
  async wake(terminalId: TerminalId): Promise<TerminalDescriptor | null> {
    const entry = this.terminals.get(terminalId);
    if (entry === undefined) return null;
    // Hito 69: una pestana de solo lectura (rama quitada) no lanza CLI nunca.
    if (entry.descriptor.readOnly === true) return entry.descriptor;
    /*
      Ya se esta lanzando (hito 29, D23): un segundo pedido no lanza otro
      proceso. Con la CLI corriendo no hay nada que despertar, salvo que su
      servidor haya muerto sin que la app lo pidiera (M2): ahi despertar es
      relanzar.
    */
    const action = wakeActionFor({
      launching: entry.launching,
      alive: entry.session !== null && entry.descriptor.alive,
      offlineReason: this.activity.offlineReasonOf(terminalId),
    });
    if (action === 'none') return entry.descriptor;

    entry.launching = true;
    try {
      if (action === 'restart' && !(await this.endSessionForRestart(entry))) {
        throw new TerminalOpenError('spawn-failed', serverText('relaunchCloseFailed'));
      }
      // Cerrada mientras terminaba la CLI vieja: nada que relanzar.
      if (this.terminals.get(terminalId) !== entry) return null;
      await this.assertDirectory(entry.descriptor.cwd);

      /*
        Se reanuda solo si hay algo que reanudar. Una pestana que se cerro antes
        del primer turno no tiene archivo de sesion, y ahi `--resume` deja a la
        CLI mostrando un error en vez de una conversacion; con `--session-id`
        arranca limpia y sigue escribiendo el archivo que ya esperabamos.
      */
      const { kind, agent, cwd, sessionId } = entry.descriptor;
      const history = agent === null ? null : (this.agents.get(agent)?.adapter.history ?? null);
      const resume =
        kind === 'agent' &&
        history !== null &&
        sessionId.length > 0 &&
        (await history.exists(cwd, sessionId));

      // Cerrada mientras se miraba el disco o se preparaba el lanzamiento: nada que despertar.
      if (this.terminals.get(terminalId) !== entry) return null;
      if (!(await this.spawn(entry, { resume }))) return null;
    } finally {
      entry.launching = false;
    }
    this.persist();
    this.emit('changed');
    return entry.descriptor;
  }

  /**
   * Hito 68: relanza la CLI de una pestana viva con otro modo de arranque
   * (para entrar o salir de `bypassPermissions`, que es bandera solo de arranque).
   * Conserva la conversacion (`--conversation` / `--resume`) si ya existe.
   */
  async relaunchWithMode(terminalId: TerminalId, mode: PermissionMode): Promise<TerminalDescriptor | null> {
    const entry = this.terminals.get(terminalId);
    if (entry === undefined || entry.descriptor.kind !== 'agent') return null;
    if (entry.launching) return entry.descriptor;

    entry.launching = true;
    try {
      if (entry.session !== null && !(await this.endSessionForRestart(entry))) {
        throw new TerminalOpenError('spawn-failed', serverText('relaunchCloseFailed'));
      }
      if (this.terminals.get(terminalId) !== entry) return null;
      await this.assertDirectory(entry.descriptor.cwd);

      const { agent, cwd, sessionId } = entry.descriptor;
      const history = agent === null ? null : (this.agents.get(agent)?.adapter.history ?? null);
      const resume =
        history !== null &&
        sessionId.length > 0 &&
        (await history.exists(cwd, sessionId));

      if (this.terminals.get(terminalId) !== entry) return null;
      if (!(await this.spawn(entry, { resume, modeOverride: mode }))) return null;
    } finally {
      entry.launching = false;
    }
    this.persist();
    this.emit('changed');
    return entry.descriptor;
  }

  /**
   * Muda una pestana de agente a otra carpeta con la misma conversacion: la de
   * una rama aparte (Hito 54, §6.38). Es la misma pestana: mismo `terminalId` y
   * mismo `sessionId`, con otra carpeta y otra rama.
   *
   * La pestana queda tomada (`launching`) de punta a punta: nadie la despierta
   * ni le escribe en el medio. En este orden:
   *  1. si tiene CLI, se cierra y se espera su salida, como al relanzar;
   *  2. `prepare` arma la carpeta nueva (crea la rama) y la devuelve;
   *  3. la pestana pasa a esa carpeta y avisa `session`: el hub vuelve a seguir
   *     la conversacion desde ahi;
   *  4. si tenia CLI, se abre otra vez ahi, retomando (`wake`). Dormida o
   *     terminada, queda asi, y se retoma en la carpeta nueva al despertar.
   *
   * Si algo falla antes de mudarla, la pestana queda donde estaba, con su CLI
   * otra vez abierta si la tenia, y el error sigue. Si lo que falla es abrir la
   * CLI en la carpeta nueva, la pestana queda mudada y sin CLI, con "Abrir CLI":
   * la rama ya existe. null si la pestana no esta, no es de agente o ya se
   * estaba lanzando.
   *
   * Hito 62, `keepClosed`: mudada, la CLI no se abre todavia; la pestana queda
   * dormida, y quien la mudo la despierta (`wake`) cuando la carpeta esta lista
   * (al quitar la rama, con las notas ya de vuelta). Si algo falla antes de
   * mudarla, la CLI vuelve igual donde estaba.
   */
  async relocate(
    terminalId: TerminalId,
    prepare: () => Promise<string>,
    options: { keepClosed?: boolean } = {},
  ): Promise<TerminalDescriptor | null> {
    const entry = this.terminals.get(terminalId);
    if (entry === undefined || entry.descriptor.kind !== 'agent' || entry.launching) return null;
    const hadCli = entry.session !== null;
    let moved = false;
    let failure: unknown = null;
    entry.launching = true;
    try {
      if (hadCli && !(await this.endSessionForRestart(entry))) {
        throw new TerminalOpenError('spawn-failed', serverText('relaunchCloseFailed'));
      }
      const cwd = await prepare();
      if (this.terminals.get(terminalId) === entry) {
        await this.assertDirectory(cwd);
        const worktree = await this.worktreeFor('agent', cwd);
        if (this.terminals.get(terminalId) === entry) {
          // Hito 66: `help` sale de la carpeta nueva, no de la anterior.
          const { help: _help, ...before } = entry.descriptor;
          entry.descriptor = { ...before, cwd, worktree, resumed: true, ...this.helpFieldFor('agent', cwd) };
          moved = true;
        }
      }
    } catch (error) {
      failure = error;
    } finally {
      entry.launching = false;
    }
    // Cerrada en el medio: no queda nada que abrir.
    if (this.terminals.get(terminalId) !== entry) {
      if (failure !== null) throw failure;
      return null;
    }
    // Hito 62: dormida y no terminada, para que no diga que la CLI se cerro sola.
    const keepClosed = moved && options.keepClosed === true;
    if (keepClosed && hadCli && entry.session === null) {
      entry.descriptor = { ...entry.descriptor, alive: false, exitCode: null, sleeping: true };
    }
    if (moved) {
      this.persist();
      this.emit('changed');
      this.emit('session', terminalId, entry.descriptor.sessionId);
    }
    // La CLI que tenia vuelve: en la carpeta nueva, o donde estaba si algo fallo.
    if (hadCli && entry.session === null && !keepClosed) {
      await this.wake(terminalId).catch((error: unknown) => {
        console.warn(`[registry] couldn't reopen the CLI of ${terminalId.slice(0, 8)} after moving it:`, error);
      });
    }
    if (failure !== null) throw failure;
    return entry.descriptor;
  }

  /**
   * Termina la CLI de una pestana que se va a relanzar y espera su salida, que
   * es la que la deja como terminada, suelta su gancho y deja de seguir su
   * estado (`onExit` de `spawn`). Sin esperar, la salida tardia de la vieja
   * pisaria a la nueva. false si no salio a tiempo.
   */
  private endSessionForRestart(entry: TerminalEntry): Promise<boolean> {
    const session = entry.session;
    if (session === null) return Promise.resolve(true);
    const { terminalId } = entry.descriptor;
    return new Promise<boolean>((resolve) => {
      const onExit = (exited: TerminalId): void => {
        if (exited !== terminalId) return;
        clearTimeout(timer);
        this.off('exit', onExit);
        resolve(true);
      };
      const timer = setTimeout(() => {
        this.off('exit', onExit);
        resolve(entry.session !== session);
      }, RESTART_EXIT_TIMEOUT_MS);
      this.on('exit', onExit);
      debugLog('registry', `relaunching ${terminalId.slice(0, 8)}: ${this.activity.offlineReasonOf(terminalId) ?? 'its server closed'}`);
      session.dispose();
    });
  }

  /** El `cwd` tiene que existir y ser un directorio. Vale para abrir y despertar. */
  private async assertDirectory(cwd: string): Promise<void> {
    let info;
    try {
      info = await stat(cwd);
    } catch {
      throw new TerminalOpenError('invalid-cwd', serverText('cwdMissing', { cwd }));
    }
    if (!info.isDirectory()) {
      throw new TerminalOpenError('invalid-cwd', serverText('cwdNotDir', { cwd }));
    }
  }

  /**
   * Lanza la pty de una entrada que ya existe.
   *
   * Lo usan `open()` y `wake()`, y por eso esta aca afuera: eran el mismo
   * codigo, y dos copias de esto es como una de las dos termina sin el
   * gancho posterior al lanzamiento (el contestador del dialogo de reanudar).
   *
   * Asincrono desde el hito 29 (D23): `launch()` de un adaptador puede devolver
   * una promesa. Devuelve false si la entrada ya no esta en el registro cuando
   * el plan llega —se cerro, o se apago el servidor—: ahi no se lanza nada.
   * Un `launch()` que falla, sincronico o no, es `spawn-failed` con su mensaje
   * como detalle (M1a); antes llegaba al cliente como un error interno.
   */
  private async spawn(
    entry: TerminalEntry,
    options: { resume: boolean; modeOverride?: PermissionMode; autoTrust?: boolean },
  ): Promise<boolean> {
    const { terminalId, kind, cwd, sessionId, agent } = entry.descriptor;
    const launcher = this.launcherFor(kind, agent);
    const { buffer } = entry;

    /*
      Que se lanza y con que id de sesion lo decide el adaptador de la CLI; aca
      solo se ejecuta. El entorno es el mismo para todo lo que se lanza, filtrado
      por todas las CLIs (C22 del hito 25): desde una consola se puede lanzar
      cualquiera a mano, y una CLI puede lanzar a otra como herramienta, y en los
      dos casos tiene que arrancar igual que desde su propia pestana. Con una
      sola CLI registrada es exactamente el entorno de su adaptador.
    */
    let launch: LaunchSpec;
    let adapter: AgentAdapter | null = null;
    let launchedSessionId = sessionId;
    let launchEffort: string | null = null;
    let launchModel: string | null = null;
    let launchMode: PermissionMode | null = null;
    const env = this.agents.composedEnvironment(process.env);
    // Uno por proceso: con el, el adaptador casa lo que preparo al lanzar con su gancho.
    const launchToken = randomUUID();
    if (launcher.kind === 'agent') {
      adapter = launcher.agent.adapter;
      const { location } = launcher.agent;
      const launching = adapter;
      /*
        Hito 60: el esfuerzo de Ajustes, solo si la CLI lo declara **ahora**: lo
        guardado pudo quedar de otra version, o escribirlo cualquiera a mano.
      */
      launchEffort = agent === null ? null : launchEffortFor(adapter.capabilities, this.launchEffortOf(agent));
      /*
        Hito 61: el modelo de Ajustes, igual, pero **solo en una conversacion que
        empieza**: una nueva, la de revision, la de "Continuar con…" o una
        dormida que todavia no tenia archivo. Al reanudar no se pide: la
        conversacion sigue con el ultimo modelo que uso (§4.8.3, M9 y M11), y asi
        lo que el usuario eligio en el combo sobrevive a que la pestana duerma.
        El esfuerzo, en cambio, va siempre: la CLI no lo conserva al reanudar.
      */
      launchModel =
        agent === null || options.resume ? null : launchModelFor(adapter.capabilities, this.launchModelOf(agent));
      // Hito 68: el modo de permiso al abrir (nunca en solo lectura).
      launchMode = tabStartsReadOnly(entry.descriptor)
        ? null
        : options.modeOverride !== undefined
          ? preferredLaunchModeFor(adapter.capabilities, options.modeOverride)
          : agent === null
            ? null
            : preferredLaunchModeFor(adapter.capabilities, this.launchModeOf(agent));
      const launchInput: LaunchInput = {
          location,
          cwd,
          resumeSessionId: options.resume ? sessionId : null,
          proposedSessionId: sessionId,
          launchToken,
          // Hito 49: la de revision, en su modo de solo lectura; desde el 66, tambien la de la ayuda. El resto lanza igual que antes.
          ...(tabStartsReadOnly(entry.descriptor) ? { readOnly: true } : {}),
          // Hito 60: lo mismo con el esfuerzo. Sin el ajuste, la CLI se lanza como antes.
          ...(launchEffort !== null ? { effort: launchEffort } : {}),
          // Hito 61: y el modelo, solo si la conversacion empieza.
          ...(launchModel !== null ? { model: launchModel } : {}),
          // Hito 68: y el modo de permiso al abrir (o relanzar).
          ...(launchMode !== null ? { mode: launchMode } : {}),
      };
      const plan: LaunchPlan = await resolveLaunchPlan(async () => {
        await launching.beforeLaunch?.(launchInput, env);
        return launching.launch(launchInput);
      });
      // Cerrada, o el servidor se apago, mientras se preparaba: no se lanza nada.
      if (this.terminals.get(terminalId) !== entry) return false;
      launch = { file: plan.file, args: plan.args };
      // Una CLI que pone el id ella misma deja la pestana sin id hasta que el
      // gancho lo descubra y lo avise (`reportSessionId`). Con Claude Code el
      // id es siempre el que ya tenia la pestana.
      launchedSessionId = plan.session.kind === 'known' ? plan.session.sessionId : '';
    } else {
      launch = { file: launcher.shell.file, args: [...launcher.shell.args] };
    }
    const launchedAt = Date.now();
    let session: PtySession;
    try {
      session = new PtySession({
        launch,
        cwd,
        env,
        cols: entry.size.cols,
        rows: entry.size.rows,
        // Los simbolos que esa CLI pierde en Windows (§10.11). Una consola no tiene adaptador: todo como siempre.
        windowsKeys: adapter?.input.windowsKeys,
        onData: (chunk) => {
          buffer.push(chunk);
          const target = this.terminals.get(terminalId);
          const listenerCount = target?.listeners.size ?? 0;
          debugLog(
            'pty',
            `output ${chunk.length} bytes from ${terminalId.slice(0, 8)}, ${listenerCount} listeners`,
          );
          if (target !== undefined) {
            for (const listener of target.listeners) listener(terminalId, chunk);
          }
          this.emit('output', terminalId, chunk);
        },
        onExit: (exitCode, signal) => {
          const target = this.terminals.get(terminalId);
          if (target !== undefined) {
            // La pestana no se cierra sola: queda muerta y visible, para que el
            // usuario vea el codigo de salida en vez de que desaparezca. Sin
            // proceso vuelve a ser una pestana que se lee y se puede despertar.
            target.session = null;
            target.descriptor = {
              ...target.descriptor,
              alive: false,
              exitCode,
              sleeping: false,
              launchedAt: null,
              launchEffort: null,
              launchModel: null,
              launchMode: null,
            };
            target.stopWatchingActivity?.();
            target.stopWatchingActivity = null;
            this.setActivity(terminalId, 'offline');
            /*
              Con la pestana todavia en el registro: es la ultima oportunidad del
              gancho de mirar lo que la CLI dejo escrito al salir, y lo que
              encuentre tiene que tener a quien avisarle. Despues queda soltado.
            */
            target.launchHook.exit();
          }
          this.emit('exit', terminalId, exitCode, signal);
          this.emit('changed');
        },
      });
    } catch (error) {
      throw new TerminalOpenError(
        'spawn-failed',
        serverText('terminalOpenFailed'),
        error instanceof Error ? error.message : String(error),
      );
    }

    entry.session = session;
    entry.launchedAt = launchedAt;
    entry.descriptor = {
      ...entry.descriptor,
      sessionId: launchedSessionId,
      alive: true,
      exitCode: null,
      sleeping: false,
      // El mismo instante contra el que el hub mide lo que es de este proceso.
      launchedAt,
      // Hito 60: con que esfuerzo arranco este proceso, para el combo antes de la primera respuesta.
      launchEffort,
      // Hito 61: y con que modelo empezo su conversacion, si la empezo la app con uno.
      launchModel,
      // Hito 68: y con que modo de permiso arranco este proceso.
      launchMode,
    };
    entry.launchProblem = null;
    this.watchActivity(entry);

    /*
      Lo que el adaptador tenga que hacer con el proceso ya andando. Con Claude
      Code: reanudar una sesion vieja y grande abre un dialogo que el usuario
      contesta siempre igual, y se contesta solo si se cumplen las dos
      condiciones de `resume-dialog.ts`; en una sesion nueva no hay gancho.

      Un gancho de un lanzamiento anterior que todavia quedara se cancela al
      poner el nuevo, haya nuevo o no: su `write` escribe en la pty **actual**, y
      un `2` pensado para otro proceso cae en cualquier lado. Normalmente no
      queda ninguno, porque la salida del proceso ya lo solto.
    */
    if (adapter !== null) {
      let hook: LaunchHook | null = null;
      let finished = false;
      hook = adapter.onSpawned({
        terminalId,
        sessionId: launchedSessionId,
        cwd,
        resumed: options.resume,
        pid: session.pid,
        launchedAt,
        launchToken,
        readOutput: () => buffer.read(),
        watchScreen: () => this.watchScreen(terminalId),
        write: (data) => {
          const target = this.terminals.get(terminalId);
          if (target === undefined || target.session === null) return false;
          target.session.write(data);
          return true;
        },
        onDone: (outcome) => {
          finished = true;
          const target = this.terminals.get(terminalId);
          if (target !== undefined && hook !== null) target.launchHook.forget(hook);
          debugLog('registry', `resume dialog in ${terminalId.slice(0, 8)}: ${outcome}`);
        },
        reportSessionId: (discovered) => this.reportSessionId(terminalId, discovered),
        reportOffline: (reason) => this.reportLaunchProblem(terminalId, launchedAt, reason),
        ...(options.autoTrust === true ? { autoTrust: true } : {}),
      });
      entry.launchHook.set(finished ? null : hook);
    }

    /*
      Si este lanzamiento dice otra sesion que la que tenia la pestana —un
      despertar cuya sesion ya no esta, y la CLI arranca una nueva sin id— el hub
      tiene que soltar el seguidor viejo. Con Claude Code el id no cambia nunca
      y no se avisa nada.
    */
    if (launchedSessionId !== sessionId) this.emit('session', terminalId, launchedSessionId);
    return true;
  }

  /**
   * El id de sesion que descubrio el adaptador despues de lanzar.
   *
   * Es para las CLIs que ponen el id ellas mismas: la pestana nace sin id y lo
   * gana aca. Actualiza el descriptor, lo guarda —recien ahora hay algo que
   * reanudar—, avisa (el hub rehace su seguidor con `session`) y vuelve a seguir
   * el estado del proceso con el id nuevo. Con Claude Code nadie lo llama: el
   * id se fija al lanzar.
   */
  private reportSessionId(terminalId: TerminalId, sessionId: string): void {
    const entry = this.terminals.get(terminalId);
    if (entry === undefined || entry.descriptor.kind !== 'agent') return;
    if (sessionId.length === 0 || entry.descriptor.sessionId === sessionId) return;

    entry.descriptor = { ...entry.descriptor, sessionId };
    this.persist();
    this.emit('changed');
    this.emit('session', terminalId, sessionId);
    if (entry.session !== null) this.watchActivity(entry);
  }

  /**
   * La CLI de un lanzamiento avisa que no puede seguir (`reportOffline`). Un
   * aviso de un lanzamiento anterior, o sin proceso, no cuenta.
   */
  private reportLaunchProblem(terminalId: TerminalId, launchedAt: number, reason: TerminalOfflineReason): void {
    const entry = this.terminals.get(terminalId);
    if (entry === undefined || entry.session === null || entry.launchedAt !== launchedAt) return;
    entry.launchProblem = reason;
    this.watchActivity(entry);
  }

  /**
   * El texto que la app va a escribir en la pty de una pestana: el del cuadro
   * de escritura o el de una nota. Lo llama el socket **antes** de la primera
   * escritura, para que quien busca la sesion por ese texto no encuentre el
   * archivo de la CLI antes que el texto.
   */
  noteSubmitted(terminalId: TerminalId, text: string): void {
    this.terminals.get(terminalId)?.launchHook.submitted(text);
  }

  /** Epoch ms del lanzamiento de la pty viva de una pestana, o null si no tiene. */
  launchedAtOf(terminalId: TerminalId): number | null {
    const entry = this.terminals.get(terminalId);
    if (entry === undefined || entry.session === null) return null;
    return entry.launchedAt;
  }

  /**
   * La ultima actividad avisada de una pestana, o null si no hay ninguna.
   *
   * La sigue el registro siempre, haya o no alguien mirando la conversacion:
   * por eso la usa el candado de `waitingBlocksSubmit` (hito 29, D12), que no
   * puede depender de que el hub este suscrito.
   */
  activityOf(terminalId: TerminalId): TerminalActivity | null {
    return this.activity.get(terminalId);
  }

  /** La ultima actividad avisada de cada pestana. Para el cliente que se conecta. */
  activitySnapshot(): ActivityEntry[] {
    return this.activity.snapshot();
  }

  /** Anota y avisa. Todo aviso de actividad pasa por aca. */
  private setActivity(
    terminalId: TerminalId,
    activity: TerminalActivity,
    offlineReason: TerminalOfflineReason | null = null,
  ): void {
    this.activity.set(terminalId, activity, offlineReason);
    this.emit('activity', terminalId, activity, this.activity.offlineReasonOf(terminalId));
  }

  /**
   * Sigue el estado que la CLI publica por proceso, para esta pestana.
   *
   * Es lo que hace que la barra de pestanas pueda decir si el agente esta
   * trabajando, parado o esperando una respuesta. El sondeo es **uno solo** por
   * CLI y compartido con todo lo que mira ese estado, asi que seguir seis
   * pestanas no cuesta seis lecturas.
   */
  private watchActivity(entry: TerminalEntry): void {
    entry.stopWatchingActivity?.();
    entry.stopWatchingActivity = null;

    const { terminalId, kind, agent, sessionId } = entry.descriptor;
    if (kind !== 'agent' || agent === null) return;

    // La CLI no puede seguir aunque publique que esta libre: lo que diga no cuenta hasta relanzarla.
    if (entry.launchProblem !== null) {
      this.setActivity(terminalId, 'offline', entry.launchProblem);
      return;
    }

    /*
      Una CLI que no publica su estado no tiene nada que seguir: se dice una
      vez que no se sabe, en vez de dejar la pestana como si estuviera libre.
      Con proceso vivo alcanza, aunque todavia no tenga id de sesion: una CLI
      que lo pone ella misma ya esta corriendo antes de que se descubra.
    */
    const status = this.agents.get(agent)?.adapter.status ?? null;
    if (status === null) {
      if (entry.session !== null) this.setActivity(terminalId, 'unknown');
      return;
    }
    /*
      Una CLI que si publica su estado, pero cuya sesion todavia no se descubrio
      (hito 27: Antigravity CLI la crea con el primer mensaje): tampoco se sabe
      nada, y se dice igual. Con Claude Code el id existe desde el lanzamiento y
      esto no pasa nunca.
    */
    if (sessionId.length === 0) {
      if (entry.session !== null) this.setActivity(terminalId, 'unknown');
      return;
    }

    /*
      Un null con motivo (hito 29, M2) es el servidor de la CLI que murio con la
      pestana enganchada: el motivo viaja para que la vista ofrezca relanzar.
    */
    entry.stopWatchingActivity = status.subscribe(sessionId, (current, offlineReason) => {
      this.setActivity(terminalId, current === null ? 'offline' : current.activity, current === null ? (offlineReason ?? null) : null);
    });
  }

  /**
   * Reabre las pestanas guardadas del arranque anterior, **dormidas**.
   *
   * Los procesos no sobreviven al cierre, y hasta el hito 21 esto relanzaba un
   * `claude --resume` por cada pestana guardada: seis pestanas eran seis
   * procesos de varios cientos de MB arrancando a la vez para leer algo que ya
   * estaba escrito en el JSONL. La conversacion, el medidor, git y el arbol
   * salen del archivo y del `cwd`; la pty solo hace falta para *escribirle* al
   * agente.
   *
   * Asi que se restaura la lista y nada mas. La CLI la pide el usuario, pestana
   * por pestana, con `terminal.wake`.
   *
   * Se comprueba que el directorio siga existiendo: una pestana dormida
   * apuntando a una carpeta borrada no sirve para nada y se veria como una
   * conversacion vacia sin explicacion. Y que su CLI siga instalada: sin ella
   * no hay con que despertarla.
   *
   * Lo que no se restaura por la CLI no se pierde (hito 25): las pestanas de una
   * CLI que no esta disponible, y las de una que esta build no conoce, se
   * guardan aparte y vuelven al archivo en su lugar en cada `persist`. Las de
   * una carpeta borrada si se pierden, como siempre.
   */
  async restore(state: WorkspaceState): Promise<void> {
    this.unavailableTabs = [];
    this.foreignTabs = [];
    for (const [position, saved] of orderedTabs(state).entries()) {
      if (saved.kind === 'foreign') {
        this.foreignTabs.push({ position, raw: saved.raw });
        continue;
      }
      const { tab } = saved;
      if ((this.agents.get(tab.agent)?.location ?? null) === null) {
        console.warn(
          `[workspace] the tab of ${tab.cwd} wasn't restored: its CLI isn't available. It's kept for when it's back.`,
        );
        this.unavailableTabs.push({ position, tab });
        continue;
      }
      if (this.terminals.size >= MAX_TERMINALS) continue;
      try {
        await this.assertDirectory(tab.cwd);
      } catch (error) {
        // Una carpeta que ya no existe no puede frenar la restauracion del resto.
        const reason = error instanceof Error ? error.message : String(error);
        console.warn(`[workspace] the tab of ${tab.cwd} wasn't restored: ${reason}`);
        continue;
      }

      // Se lee al restaurar y no se guarda: la rama de una carpeta cambia sin la app.
      this.addAsleep(tab, await this.worktreeFor('agent', tab.cwd));
    }

    this.persist();
    this.emit('changed');
  }

  /**
   * Vuelve a poner una pestana que se cerro, **dormida** y junto a las de su
   * proyecto: la de una conversacion cuyo envio programado se mantuvo (§6.39).
   * No lanza nada: eso es de `wake`.
   *
   * Si la conversacion ya tiene pestana, es esa (`opened` en false): dos serian
   * dos procesos escribiendo el mismo historial. Se mira al final, sin ninguna
   * espera entre mirar y poner.
   */
  async reopen(tab: PersistedTab): Promise<{ terminal: TerminalDescriptor; opened: boolean }> {
    this.launcherFor('agent', tab.agent);
    await this.assertDirectory(tab.cwd);
    const worktree = await this.worktreeFor('agent', tab.cwd);
    if (this.disposed) throw new TerminalOpenError('spawn-failed', serverText('tabClosedWhileOpening'));
    const present = this.list().find((open) => open.agent === tab.agent && open.sessionId === tab.sessionId);
    if (present !== undefined) return { terminal: present, opened: false };
    if (this.terminals.size >= MAX_TERMINALS) {
      throw new TerminalOpenError('too-many-terminals', serverText('tooManyTabs', { max: MAX_TERMINALS }));
    }
    const terminal = this.addAsleep(tab, worktree);
    this.persist();
    this.emit('changed');
    return { terminal, opened: true };
  }

  /**
   * Hito 69. Abre una conversacion en una pestana de solo lectura (sin proceso
   * de CLI), por ejemplo la de una rama aparte que ya se quito. Si esa
   * conversacion ya esta abierta en una pestana, devuelve esa misma.
   */
  openReadOnly(options: {
    cwd: string;
    agent: AgentId;
    sessionId: SessionId;
    label?: string;
    worktree?: TabWorktree | null;
  }): TerminalDescriptor {
    if (this.disposed) throw new TerminalOpenError('spawn-failed', serverText('tabClosedWhileOpening'));
    const existing = this.list().find(
      (open) => open.kind === 'agent' && open.agent === options.agent && open.sessionId === options.sessionId,
    );
    if (existing !== undefined) return existing;
    if (this.terminals.size >= MAX_TERMINALS) {
      throw new TerminalOpenError('too-many-terminals', serverText('tooManyTabs', { max: MAX_TERMINALS }));
    }
    const terminalId = randomUUID();
    const descriptor: TerminalDescriptor = {
      terminalId,
      kind: 'agent',
      agent: options.agent,
      cwd: options.cwd,
      sessionId: options.sessionId,
      label: options.label ?? '',
      resumed: true,
      createdAt: Date.now(),
      alive: false,
      exitCode: null,
      sleeping: false,
      launchedAt: null,
      worktree: options.worktree ?? null,
      review: false,
      readOnly: true,
    };
    this.terminals.set(terminalId, {
      descriptor,
      session: null,
      buffer: new OutputBuffer(),
      listeners: new Set(),
      size: { cols: DEFAULT_COLS, rows: DEFAULT_ROWS },
      launchHook: new LaunchHookSlot(),
      launchedAt: null,
      launchProblem: null,
      stopWatchingActivity: null,
      launching: false,
    });
    this.insertInOrder(terminalId, descriptor);
    this.emit('changed');
    return descriptor;
  }

  /** Pone una pestana guardada en la barra, dormida. */
  private addAsleep(tab: PersistedTab, worktree: TabWorktree | null): TerminalDescriptor {
    const terminalId = randomUUID();
    const descriptor: TerminalDescriptor = {
      terminalId,
      kind: 'agent',
      agent: tab.agent,
      cwd: tab.cwd,
      sessionId: tab.sessionId,
      label: tab.label,
      // Cuando despierte va a ser un `--resume` de verdad; decirlo desde ya
      // es lo que hace que la pestana se dibuje con su flecha de reanudada.
      resumed: true,
      createdAt: Date.now(),
      alive: false,
      exitCode: null,
      sleeping: true,
      launchedAt: null,
      worktree,
      // Hito 49: la de revision vuelve como de revision, y despierta en su modo.
      review: tab.review === true,
      // Hito 66: la de la ayuda, por su carpeta.
      ...this.helpFieldFor('agent', tab.cwd),
      ...(tab.continuedFrom !== undefined ? { continuedFrom: tab.continuedFrom } : {}),
    };

    this.terminals.set(terminalId, {
      descriptor,
      session: null,
      buffer: new OutputBuffer(),
      listeners: new Set(),
      size: { cols: DEFAULT_COLS, rows: DEFAULT_ROWS },
      launchHook: new LaunchHookSlot(),
      launchedAt: null,
      launchProblem: null,
      stopWatchingActivity: null,
      launching: false,
    });
    this.insertInOrder(terminalId, descriptor);
    return descriptor;
  }

  /**
   * Deja la pestana nueva **junto a las de su mismo proyecto**, no al final.
   *
   * Con las pestanas encogidas y los nombres recortados, tenerlas desparramadas
   * obliga a leerlas una por una. Agrupar por proyecto es lo que hace que el
   * color del subrayado sirva de algo: los del mismo tono quedan pegados. La
   * regla vive en `shared/tab-order.ts`, porque la barra de pestanas del
   * navegador la necesita para dibujar la pestana provisional en su sitio.
   *
   * El orden manual sigue mandando — esto solo decide donde cae la nueva, y un
   * arrastre posterior la mueve a donde el usuario quiera.
   */
  private insertInOrder(terminalId: TerminalId, descriptor: TerminalDescriptor): void {
    const index = insertionIndex(
      this.order,
      (id) => this.terminals.get(id)?.descriptor,
      descriptor,
      process.platform,
    );
    this.order.splice(index, 0, terminalId);
  }

  /** Cierra la pestana y termina el proceso. */
  close(terminalId: TerminalId): boolean {
    const entry = this.terminals.get(terminalId);
    if (entry === undefined) return false;

    entry.listeners.clear();
    entry.launchHook.cancel();
    entry.stopWatchingActivity?.();
    // Una pestana dormida no tiene nada que terminar: se saca y listo.
    entry.session?.dispose();
    this.activity.delete(terminalId);
    this.terminals.delete(terminalId);
    this.order = this.order.filter((id) => id !== terminalId);
    this.persist();
    this.emit('changed');
    return true;
  }

  /**
   * Engancha un oyente y devuelve el buffer para repintar.
   * Es lo que corre cuando el navegador vuelve despues de una recarga.
   */
  attach(
    terminalId: TerminalId,
    listener: OutputListener,
  ): { replay: string; truncated: boolean } | null {
    const entry = this.terminals.get(terminalId);
    if (entry === undefined) return null;

    entry.listeners.add(listener);
    const replay = entry.buffer.read();
    debugLog(
      'registry',
      `attach ${terminalId.slice(0, 8)}: replay of ${replay.length} bytes, ${entry.listeners.size} listeners`,
    );
    return { replay, truncated: entry.buffer.isTruncated() };
  }

  detach(terminalId: TerminalId, listener: OutputListener): void {
    this.terminals.get(terminalId)?.listeners.delete(listener);
  }

  /** Quita un oyente de todas las terminales. Para cuando se cae un socket. */
  detachAll(listener: OutputListener): void {
    for (const entry of this.terminals.values()) entry.listeners.delete(listener);
  }

  /**
   * Escribe en la pty, si la hay.
   *
   * Devuelve false con la pestana dormida, y eso no es un error: es el estado
   * normal de una pestana restaurada. Quien llama decide que hacer —el socket
   * lo dice, el cliente ofrece abrir la CLI.
   */
  /**
   * La pantalla de la CLI de esa pestana, emulada, para leerla mientras se le
   * escribe (hito 44: el menu de rewind, §4.16). Arranca con la salida reciente
   * y sigue con la que llegue, al tamano actual de la pty. `dispose` la suelta.
   * null sin proceso.
   */
  watchScreen(terminalId: TerminalId): PtyScreen | null {
    const entry = this.terminals.get(terminalId);
    if (entry === undefined || entry.session === null) return null;
    const screen = createPtyScreen(entry.size.cols, entry.size.rows, entry.buffer.read());
    let { cols, rows } = entry.size;
    const syncSize = () => {
      if (cols === entry.size.cols && rows === entry.size.rows) return;
      ({ cols, rows } = entry.size);
      screen.resize?.(cols, rows);
    };
    const listener: OutputListener = (_terminalId, chunk) => { syncSize(); screen.feed(chunk); };
    entry.listeners.add(listener);
    return {
      feed: (chunk) => screen.feed(chunk),
      lines: () => { syncSize(); return screen.lines(); },
      linesWithoutFaint: () => { syncSize(); return screen.linesWithoutFaint(); },
      splitByFaint: () => { syncSize(); return screen.splitByFaint(); },
      snapshot: () => { syncSize(); return screen.snapshot(); },
      splitByInverse: () => {
        syncSize();
        return screen.splitByInverse?.() ?? Promise.resolve({ lines: [], inverse: [] });
      },
      title: () => screen.title(),
      dispose: () => {
        entry.listeners.delete(listener);
        screen.dispose();
      },
    };
  }

  write(terminalId: TerminalId, data: string): boolean {
    const entry = this.terminals.get(terminalId);
    if (entry === undefined || entry.session === null) return false;
    /*
      Si alguien ya esta escribiendo, el menu del dialogo de reanudar no esta
      como lo dejamos: se abandona la espera antes de que mande un `2` que
      caeria en cualquier lado. Un gancho que tiene que seguir vivo mientras se
      escribe lo declara (ver `launch-hook-slot.ts`).
    */
    entry.launchHook.input(data);
    entry.session.write(data);
    return true;
  }

  /**
   * Reenvia el tamano al pty, y lo recuerda.
   *
   * Lo recuerda **aunque no haya pty**: una pestana dormida tiene su terminal
   * montada del lado del cliente y manda su tamano igual. Sin eso, despertarla
   * arrancaba la CLI en 80x24 hasta que alguien moviera un divisor.
   */
  resize(terminalId: TerminalId, cols: number, rows: number): boolean {
    const entry = this.terminals.get(terminalId);
    if (entry === undefined) return false;
    entry.size = { cols, rows };
    if (entry.session === null) return false;
    entry.session.resize(cols, rows);
    return true;
  }

  rename(terminalId: TerminalId, label: string): boolean {
    const entry = this.terminals.get(terminalId);
    if (entry === undefined) return false;
    entry.descriptor = { ...entry.descriptor, label };
    this.persist();
    this.emit('changed');
    return true;
  }

  /** Reordena las pestanas. Ignora ids desconocidos y no pierde los omitidos. */
  reorder(terminalIds: TerminalId[]): void {
    const known = terminalIds.filter((id) => this.terminals.has(id));
    const missing = this.order.filter((id) => !known.includes(id));
    this.order = [...known, ...missing];
    this.persist();
    this.emit('changed');
  }

  /**
   * Termina todo. Solo para el apagado del servidor. Se cumple cuando las CLIs
   * terminaron, o a los `EXIT_WAIT_MS`: lo ultimo que escriben al cerrarse tambien
   * va a la copia propia (§13.5).
   */
  async disposeAll(): Promise<void> {
    this.disposed = true;
    const exits: Promise<void>[] = [];
    for (const entry of this.terminals.values()) {
      entry.listeners.clear();
      // Sin pasada final: los adaptadores ya se liberaron (B4 del hito 25).
      entry.launchHook.cancel();
      entry.stopWatchingActivity?.();
      if (entry.session === null) continue;
      exits.push(entry.session.exited);
      entry.session.dispose();
    }
    this.terminals.clear();
    this.activity.clear();
    this.order = [];
    if (exits.length === 0) return;
    let timer: NodeJS.Timeout | undefined;
    const tooLong = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, EXIT_WAIT_MS);
    });
    await Promise.race([Promise.all(exits), tooLong]);
    clearTimeout(timer);
  }

  /**
   * Guarda las pestanas de una CLI y **solo** esas (ver `persistableTabs`), mas
   * las que no se muestran pero no se pueden perder, cada una en su lugar.
   *
   * Cerrandose, nada: la lista ya esta vacia, y algo que se abria en ese momento
   * guardaria su pestana sola encima de todas las demas.
   */
  private persist(): void {
    if (this.disposed) return;
    this.store.save(
      mergePersistedTabs(persistableTabs(this.list()), this.unavailableTabs, this.foreignTabs),
    );
  }
}
