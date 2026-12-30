/**
 * Las ramas aparte de punta a punta (hito 48, §6.38): mirar antes de crear,
 * crear, el estado de cada una, el plan de quitar, quitar y volver a abrir. Y
 * desde el hito 49, trabajar como un equipo: el estado de cada rama contra su
 * base (cuánto avanzó, si choca, qué otra rama toca lo mismo), lo que trae, la
 * revisión de otro agente, ponerse al día e integrar. Y desde el hito 54, pasar
 * a una rama nueva la conversación de una pestaña (`move`).
 *
 * Todo lo que cambia el disco va después de una confirmación del usuario, y el
 * servidor rehace lo que vio antes de hacer nada (como la memoria compartida,
 * §6.15): el cliente manda opciones, nunca rutas ni cambios (§2.4).
 *
 * Quitar es lo delicado, y va en este orden, deteniéndose en el primer "no":
 *
 *  1. trabajo sin commit: no se quita; git se negaría sin `--force`, y
 *     `--force` no se usa. Si todo son archivos nuevos que git no sigue, el
 *     usuario puede elegir perderlos (23-10-2026, `untracked.ts`): se borran
 *     después del paso 5, sólo si siguen siendo los que vio, y nunca si git se
 *     va a negar igual;
 *  2. notas que cambiaron en los dos lados y no se pueden juntar: no se
 *     quita, salvo que el usuario elija perder lo de la rama;
 *  3. otro programa con la carpeta abierta: no se quita (Windows dejaría a git
 *     a medias, medido), y desde el 23-10-2026 el plan dice cuál (`holders.ts`);
 *  4. se cierran las pestañas y consolas de ahí, y se espera a que Windows
 *     suelte la carpeta (unos 50 ms, medido en el paso 0);
 *  5. las notas que cambiaron en la rama vuelven a la principal, juntas con lo
 *     que cambió allá si hace falta (21-10-2026);
 *  6. `git worktree remove`; lo que quede (los enlaces de pnpm, que git no
 *     borra, o lo que no pudo borrar después de soltar la rama, 23-10-2026)
 *     se borra sin seguir enlaces y sólo dentro de esa carpeta;
 *  7. la rama, sólo si la creó la app y su base ya la tiene entera, que se
 *     vuelve a mirar justo antes (`deleteBranch`, 26-12-2026). El registro
 *     anota en qué commit quedó: volver a abrir una conversación de ahí la crea
 *     otra vez en ese commit (20-10-2026).
 *
 * Desde el hito 62, las conversaciones de la rama pueden seguir en la carpeta
 * de su base en vez de cerrarse en el paso 4: pasan antes del paso 4, con todo
 * lo de los pasos 1 a 3 ya mirado, y su CLI se abre otra vez después del 7.
 *
 * Integrar (hito 49) es un solo comando, `git merge --ff-only`, en la carpeta
 * donde está sacada la base, y sólo cuando no hace falta crear un commit. Desde
 * el 21-10-2026, si esa carpeta es la principal, las notas de la rama viajan
 * con los commits, como al quitarla. El rebase de ponerse al día lo hace el
 * agente de la rama en su terminal, nunca la app: reescribe commits (§6.1).
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { lstat, mkdir, rename, rm, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  ServerTextError,
  WORKTREE_CHANGES_COMMITS_MAX,
  WORKTREE_CHANGES_FILES_MAX,
  WORKTREE_PLAN_PATHS_MAX,
  WORKTREE_ROW_FILES_MAX,
  branchNameProblem,
  isAgentId,
  serverText,
  type AgentId,
  type GitDiff,
  type ServerText,
  type SessionSummary,
  type TerminalActivity,
  type TerminalDescriptor,
  type TerminalId,
  type WorktreeChangedFile,
  type WorktreeChanges,
  type WorktreeCreateMode,
  type WorktreeDeleteBranchPlan,
  type WorktreeFolder,
  type WorktreeHolder,
  type WorktreeInspection,
  type WorktreeIntegrateOutcome,
  type WorktreeIntegratePlan,
  type WorktreeKeptBranch,
  type WorktreeMerge,
  type WorktreeMoveBlock,
  type WorktreeNotesPreview,
  type WorktreeOpenTab,
  type WorktreeRemoteCopy,
  type WorktreeRemoveOutcome,
  type WorktreeRemovePlan,
  type WorktreeRepoFolders,
  type WorktreeReviewPlan,
  type WorktreeReviewSummary,
  type WorktreeRow,
  type WorktreeSource,
} from '@agent-workbench/shared';
import type { HistorySource } from '../agents/adapter.js';
import type { EventLimits } from '../agents/transport-limits.js';
import type { OpenTerminalOptions } from '../terminal-registry.js';
import { drainFollower } from '../vault/read-session.js';
import { readCheckout, samePathShape } from './checkout.js';
import {
  addWorktree,
  aheadBehind,
  branchBroughtCommits,
  branchChangedFiles,
  branchCommit,
  branchCommits,
  branchFileDiff,
  branchTips,
  commitContains,
  commitExists,
  commitIntegrated,
  currentBranch,
  deleteBranch,
  deleteBranchArgs,
  fastForward,
  fastForwardArgs,
  gitFailureText,
  hasLoadedSubmodule,
  ignoredAmong,
  isIntegrated,
  listWorktrees,
  localBranches,
  mergeTarget,
  mergeTreeCheck,
  readWorktreeList,
  refFormatAccepts,
  refTips,
  remoteCopyOf,
  removeWorktree,
  removeWorktreeArgs,
  repoLayout,
  uncommittedChanges,
  uncommittedPaths,
  type UncommittedChanges,
  type RefTips,
  type UpstreamTip,
  type WorktreeEntry,
} from './git.js';
import { folderHolders } from './holders.js';
import { askedNotesNow, copyToWorktree, hashOf, notesIn, planCopy, returnNotes, reviewNotes, summarize, type CopyPlan } from './include.js';
import { worktreeFolderFor, worktreesParentFor } from './names.js';
import { NoteBases } from './note-bases.js';
import { overlapsFor, pathsTouching, type BranchFiles } from './overlap.js';
import type { WorktreePeers } from './peers.js';
import {
  branchFolderPrompt,
  catchUpPrompt,
  commitPrompt,
  deleteRemoteCopyPrompt,
  lastReplyText,
  movedPrompt,
  readVerdict,
  returnedPrompt,
  reviewPrompt,
  sendBackPrompt,
} from './review.js';
import {
  withNoteRequests,
  withReturnedSession,
  withReviewSession,
  type MovedSession,
  type ReturnedSession,
  type WorktreeRecord,
  type WorktreeStore,
} from './store.js';
import { deleteUntracked, scanUntracked, type UntrackedScan } from './untracked.js';

/** Un pedido de ramas aparte que no se pudo cumplir. El texto dice por qué (§6.23). */
export class WorktreeError extends ServerTextError {}

/**
 * Quitar se frenó porque otro programa tiene la carpeta (23-10-2026). Lleva el
 * plan de ese momento, con quién la tiene: el socket lo manda como plan y el
 * diálogo lo nombra, en vez de un error a secas. No se cambió nada.
 */
export class WorktreeInUseError extends WorktreeError {
  constructor(readonly plan: WorktreeRemovePlan) {
    super(serverText('worktreeInUse'));
  }
}

/**
 * Cuánto se reusa el estado de las filas de Cambios: son procesos de git por
 * rama. Lo que cambia sin mover ninguna punta (lo que no está commiteado) se ve
 * con este retraso; un commit en cualquier rama, enseguida.
 */
const ROWS_TTL_MS = 5_000;
/** Cuánto se espera a que Windows suelte una carpeta después de cerrar sus pestañas. */
const RELEASE_TIMEOUT_MS = 5_000;
const RELEASE_POLL_MS = 100;
/** Cuántos pares de commits (punta de la base, punta de la rama) se recuerdan. */
const PAIR_CACHE_MAX = 200;
/** La respuesta del revisor se lee entera: una revisión larga no se corta a los 8 000 del hilo. */
const REPLY_LIMITS: EventLimits = { textMaxChars: 200_000, toolInputMaxChars: 200, toolResultMaxChars: 200 };
/** Cuántos eventos del final de su conversación se miran. */
const REPLY_EVENTS = 300;
/** Cuántas respuestas de revisores se recuerdan: una por conversación, y la que se olvida se vuelve a leer. */
const REPLY_CACHE_MAX = 50;
/** Cuánto se espera antes de avisar que cambió el estado de una revisión: su pestaña late seguido. */
const REVIEW_ACTIVITY_DELAY_MS = 1_000;

export interface WorktreeServiceDeps {
  store: WorktreeStore;
  registry: {
    open(options: OpenTerminalOptions): Promise<TerminalDescriptor>;
    list(): TerminalDescriptor[];
    get(terminalId: TerminalId): TerminalDescriptor | null;
    /** Hito 49. Qué hace la CLI de una pestaña: la del revisor, la de la rama. */
    activityOf?(terminalId: TerminalId): TerminalActivity | null;
    /** Hito 54. Muda una pestaña a la carpeta que arma `prepare`, con su conversación. Ver `TerminalRegistry.relocate`. */
    relocate?(
      terminalId: TerminalId,
      prepare: () => Promise<string>,
      options?: { keepClosed?: boolean },
    ): Promise<TerminalDescriptor | null>;
    /** Hito 62. Abre otra vez la CLI de una pestaña mudada con `keepClosed`. */
    wake?(terminalId: TerminalId): Promise<TerminalDescriptor | null>;
  };
  /**
   * Hito 62. true si la CLI sabe pasar una conversación de carpeta: la misma
   * capacidad que "Rama" (`moveToWorktree`). Sus pestañas pueden seguir en la
   * principal al quitar la rama. Ausente: ninguna, y todas se cierran.
   */
  movesConversations?: (agent: AgentId) => boolean;
  /**
   * Hito 69. true si las pestañas cuya CLI no tiene `moveToWorktree`
   * (Antigravity, Pi) pueden continuar automáticamente en la principal por `↪`
   * al quitar la rama.
   */
  continuesConversations?: boolean;
  /**
   * Hito 54. Por qué no se puede pasar ahora la conversación de una pestaña a
   * una rama: el agente trabaja, la CLI espera, o algo espera al agente. null si
   * se puede. Ausente: siempre se puede. Desde el hito 55 puede tardar: con la
   * CLI que no publica su estado (Codex) se lee su historial.
   */
  moveBlocker?: (terminalId: TerminalId) => WorktreeMoveBlock | null | Promise<WorktreeMoveBlock | null>;
  /**
   * Hito 55. Lo que hace la CLI de una conversación para pasarla a otra carpeta
   * (`AgentAdapter.sessionMove`), o null si alcanza con retomarla desde ahí.
   * Ausente: siempre alcanza.
   */
  sessionMover?: (agent: AgentId) => WorktreeSessionMover | null;
  /** La carpeta de un proyecto de la barra, por su `key`; null si la barra no lo tiene. */
  projectCwd(projectKey: string): string | null;
  /** Una sesión de la barra, para volver a abrir su rama y para nombrar su pestaña. */
  findSession(agent: AgentId, sessionId: string): SessionSummary | null;
  /** Hito 49. Las sesiones de la barra que trabajaron dentro de `folder`, de todas las CLIs. */
  sessionsUnder?(folder: string): SessionSummary[];
  /** Hito 49. El historial de una CLI, para leer la respuesta del revisor. */
  history?(agent: AgentId): Pick<HistorySource, 'follow' | 'wholeRead'> | null;
  /** Las copias de origen de las notas (21-10-2026). Ausente: las de la carpeta de la app. */
  noteBases?: NoteBases;
  /** Quién tiene abierta una carpeta (23-10-2026). Ausente: `folderHolders`. */
  folderHolders?: (folder: string) => Promise<WorktreeHolder[]>;
  /**
   * Las ramas que creó la app en otras PCs (30-11-2026, §13.17): sólo para el
   * menú de los `+` y para el estado de las filas. Ausente: ninguna.
   */
  peers?: Pick<WorktreePeers, 'live' | 'byPath'>;
  now?: () => number;
}

export interface WorktreeCreateRequest {
  source: WorktreeSource;
  branch: string;
  base: string;
  mode: WorktreeCreateMode;
  agent?: AgentId;
  copyNotes: boolean;
}

/** Hito 54. Pasar la conversación de una pestaña a una rama aparte. */
export interface WorktreeMoveRequest {
  terminalId: TerminalId;
  branch: string;
  base: string;
  mode: WorktreeCreateMode;
  copyNotes: boolean;
  /** Dejarle al agente el pedido de llevarse sus cambios sin commit. */
  askChanges: boolean;
}

/** Hito 55. Pasar una conversación a otra carpeta por la CLI, con su ubicación ya puesta (`AgentAdapter.sessionMove`). */
export interface WorktreeSessionMover {
  /** El nombre de la CLI, para los mensajes. */
  label: string;
  /** true si esta versión de la CLI sabe hacerlo. No cambia nada; lanza si no se pudo preguntar. */
  available(target: { cwd: string; sessionId: string }): Promise<boolean>;
  /** Con la CLI cerrada y la carpeta creada. Lanza con el motivo. */
  move(target: { cwd: string; sessionId: string }, to: string): Promise<void>;
}

/** Una rama aparte ya mirada, lista para crear (`checkNewBranch`). */
interface NewBranchPlan {
  mainRoot: string;
  folder: string;
  branch: string;
  base: string;
  mode: WorktreeCreateMode;
}

/** El error de cada motivo para no pasar una conversación ahora (Hito 54). */
function moveBlockError(block: WorktreeMoveBlock): WorktreeError {
  switch (block) {
    case 'busy':
      return new WorktreeError(serverText('worktreeMoveBusy'));
    case 'waiting':
      return new WorktreeError(serverText('worktreeMoveWaiting'));
    case 'pending':
      return new WorktreeError(serverText('worktreeMovePending'));
  }
}

/** Hito 62. El error de cada motivo para no llevar ahora una conversación a la principal: nombra la pestaña. */
function returnBlockError(block: WorktreeMoveBlock, label: string): WorktreeError {
  switch (block) {
    case 'busy':
      return new WorktreeError(serverText('worktreeReturnBusy', { label }));
    case 'waiting':
      return new WorktreeError(serverText('worktreeReturnWaiting', { label }));
    case 'pending':
      return new WorktreeError(serverText('worktreeReturnPending', { label }));
  }
}

/** Por qué no se borró una rama (`BranchDeletion`): lo que dijo git, o que su base no la tiene entera. */
function branchKeptText(branch: string, detail: string | null): ServerText {
  return detail === null ? serverText('worktreeBranchNotIntegrated', { branch }) : serverText('worktreeGitFailed', { detail });
}

/**
 * Hito 62. Lo que pidió quitar la rama para las pestañas marcadas con "Seguir
 * en la carpeta principal".
 */
export interface WorktreeReturnRequest {
  terminalIds: readonly TerminalId[];
  /**
   * Cada una ya en su carpeta nueva, con su CLI otra vez abierta si la tenía:
   * el aviso para su cuadro, sin mandar. Se llama también si quitar la rama
   * falla después de mudarlas: ya quedaron allá.
   */
  onReturned(terminal: TerminalDescriptor, text: string): void;
  /**
   * Hito 69. Para las pestañas marcadas con `returnByContinue` (Antigravity, Pi):
   * se llama después de quitar la rama para abrir la continuación en la principal.
   * Devuelve true si se abrió.
   */
  onContinue?(source: {
    agent: AgentId;
    sessionId: string;
    label: string;
    fromRemovedBranch: { cwd: string; branch: string };
  }): Promise<boolean>;
}

/** Hito 62. Una pestaña marcada, ya mirada: lo que hace falta para llevarla. */
interface ReturnTab {
  terminalId: TerminalId;
  label: string;
  agent: AgentId;
  sessionId: string;
  /** Su carpeta de ahora, en la rama. */
  cwd: string;
  /** La carpeta a la que va: la misma subcarpeta en la de la base, si existe. */
  folder: string;
  mover: WorktreeSessionMover | null;
  /** Hito 69. true si sigue en la principal por continuación (`↪`), no por mudanza. */
  byContinue: boolean;
}

/** Hito 55. Que la CLI sepa pasar la conversación, antes de crear la rama: si no, no se toca nada. */
async function assertMoverAvailable(mover: WorktreeSessionMover, target: { cwd: string; sessionId: string }): Promise<void> {
  let available: boolean;
  try {
    available = await mover.available(target);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new WorktreeError(serverText('worktreeMoveCliCheckFailed', { cli: mover.label, detail }));
  }
  if (!available) throw new WorktreeError(serverText('worktreeMoveCliUnsupported', { cli: mover.label }));
}

/** Dónde queda un pedido para el agente de la rama: su pestaña, o una que se abrió para eso. */
export interface AuthorRequest {
  terminal: TerminalDescriptor;
  opened: boolean;
  text: string;
  /** Lo que va como ficha de texto pegado: la respuesta del revisor. */
  pasted: string[];
}

/**
 * `changed`: se creó, se quitó, se volvió a abrir o se integró una rama, o llegó
 * lo que dice otra PC de las suyas (§13.17): cambia a qué proyecto cae cada
 * carpeta y lo que dice cada fila. `rows`: cambió sólo lo que dice alguna fila
 * (un revisor empezó o terminó), y la barra no tiene nada que releer.
 */
export declare interface WorktreeService {
  on(event: 'changed' | 'rows', listener: () => void): this;
  off(event: 'changed' | 'rows', listener: () => void): this;
  emit(event: 'changed' | 'rows'): boolean;
}

/** La carpeta está, sin nada que se llame `.git` adentro (ni un enlace roto). */
async function leftWithoutGit(folder: string): Promise<boolean> {
  return (await exists(folder)) && (await lstat(path.join(folder, '.git')).catch(() => null)) === null;
}

async function exists(candidate: string): Promise<boolean> {
  try {
    await stat(candidate);
    return true;
  } catch {
    return false;
  }
}

/** La llave de una carpeta, con la regla de `samePathShape`: en Windows, sin distinguir mayúsculas. */
function pathKey(folder: string): string {
  const resolved = path.resolve(folder);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** true si `inner` está dentro de `outer` (o es `outer`). */
function isInside(outer: string, inner: string): boolean {
  const relative = path.relative(path.resolve(outer), path.resolve(inner));
  return relative.length === 0 || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** Un comando para mostrar, con comillas donde hacen falta. */
export function displayCommand(args: readonly string[]): string {
  return ['git', ...args].map((arg) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg)).join(' ');
}

/**
 * true si otro proceso tiene la carpeta abierta. En Windows, una carpeta que es
 * el directorio de trabajo de un proceso no se puede renombrar (`EBUSY`, medido
 * en el paso 0): se renombra y se le devuelve el nombre. No cambia nada.
 */
export async function folderInUse(folder: string): Promise<boolean> {
  const probe = `${folder}.aw-probe-${randomBytes(4).toString('hex')}`;
  try {
    await rename(folder, probe);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return code !== 'ENOENT';
  }
  // Devolverle el nombre tiene que salir: con otro nombre, git ya no la encuentra.
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(probe, folder);
      return false;
    } catch (error) {
      if (attempt >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}

/**
 * El pedido en inglés para el agente de la rama, con las notas que chocaron (§6.23).
 *
 * Dice también qué hacer si la principal ya tiene todo lo suyo (07-12-2026):
 * sin eso, el agente no tenía nada que traer, no cambiaba nada, y quitar
 * volvía a preguntar por las mismas notas. Copiando la versión de la principal
 * sobre la de la rama, las dos quedan iguales y no hay nada que traer.
 */
export function notesConflictPrompt(mainRoot: string, files: readonly string[]): string {
  return (
    `Some ignored notes changed both in this branch folder and in the main folder (${mainRoot}): ` +
    `${files.join(', ')}. Bring your changes from this folder into those files in the main folder, ` +
    `keeping what is already there. If the main folder already has everything of yours in a file, ` +
    `don't change it there: copy the main folder's version over this folder's copy instead. ` +
    `Tell me when it's done. Don't change anything else.`
  );
}

/**
 * Lo que se sabe de una rama contra su base en un par de commits dado. No
 * cambia mientras ninguna de las dos puntas se mueva, y por eso se recuerda por
 * ese par (`pairState`).
 */
interface PairState {
  ahead: number;
  behind: number;
  /** Lo que la rama cambió desde que salió; null si git no pudo. */
  files: WorktreeChangedFile[] | null;
  /** Sólo con la base adelante y la rama con commits: si no, no hay nada que chocar. */
  merge: { clean: boolean; files: string[] } | null;
}

function toMerge(merge: { clean: boolean; files: string[] }): WorktreeMerge {
  return {
    state: merge.clean ? 'clean' : 'conflicts',
    files: merge.files.slice(0, WORKTREE_ROW_FILES_MAX),
    fileCount: merge.files.length,
  };
}

/**
 * Lo que git contestó de unos commits, que no cambia mientras la clave sea la
 * misma. Con tope, y sin recordar un fallo: el pedido siguiente lo vuelve a
 * intentar.
 */
function remembered(cache: Map<string, Promise<boolean | null>>, key: string, ask: () => Promise<boolean | null>): Promise<boolean | null> {
  const known = cache.get(key);
  if (known !== undefined) return known;
  const pending = ask().catch(() => null);
  cache.set(key, pending);
  while (cache.size > PAIR_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  void pending.then((value) => {
    if (value === null && cache.get(key) === pending) cache.delete(key);
  });
  return pending;
}

export class WorktreeService extends EventEmitter {
  private readonly rowsCache = new Map<string, { at: number; tips: string; rows: Omit<WorktreeRow, 'isCurrent'>[] }>();
  /** Sube cada vez que se borra lo guardado (`forgetRows`). */
  private rowsGeneration = 0;
  private readonly pairs = new Map<string, Promise<PairState | null>>();
  /** Si la rama remota de una base ya tiene la punta de una rama, por ese par de commits (`publishedIn`). */
  private readonly upstreamChecks = new Map<string, Promise<boolean | null>>();
  /** Si una rama trajo commits desde que salió, por dónde salió y dónde está (`broughtNothing`). */
  private readonly broughtChecks = new Map<string, Promise<boolean | null>>();
  private readonly replies = new Map<string, { stamp: string; text: Promise<string | null> }>();
  private activityTimer: NodeJS.Timeout | null = null;
  private readonly now: () => number;
  private readonly noteBases: NoteBases;
  private readonly loadNoteBase = (hash: string): Promise<Buffer | null> => this.noteBases.load(hash);

  constructor(private readonly deps: WorktreeServiceDeps) {
    super();
    this.now = deps.now ?? Date.now;
    this.noteBases = deps.noteBases ?? new NoteBases();
  }

  /** La carpeta principal del repo de un proyecto o de una pestaña. */
  private async mainRootOf(source: WorktreeSource): Promise<string> {
    const cwd =
      source.kind === 'terminal'
        ? (this.deps.registry.get(source.terminalId)?.cwd ?? null)
        : this.deps.projectCwd(source.projectKey);
    if (cwd === null || !(await exists(cwd))) throw new WorktreeError(serverText('worktreeProjectUnknown'));
    const layout = await repoLayout(cwd);
    if (layout === null || layout.mainRoot === null) throw new WorktreeError(serverText('worktreeNotRepo'));
    return layout.mainRoot;
  }

  /** La raíz del checkout de la carpeta de una pestaña: la principal u otra rama aparte. null fuera de git. */
  private async tabCheckoutRoot(terminalId: TerminalId): Promise<string | null> {
    const cwd = this.deps.registry.get(terminalId)?.cwd ?? null;
    if (cwd === null) return null;
    return (await repoLayout(cwd))?.toplevel ?? null;
  }

  /** Lo que el diálogo de crear muestra. No escribe nada. */
  async inspect(source: WorktreeSource): Promise<WorktreeInspection> {
    const mainRoot = await this.mainRootOf(source);
    // Hito 54: desde una pestaña, lo sin commit de su carpeta, que es lo que no viaja al pasar su conversación.
    const tabRoot = source.kind === 'terminal' ? await this.tabCheckoutRoot(source.terminalId) : null;
    const ownFolder = tabRoot !== null && !samePathShape(tabRoot, mainRoot);
    const [current, branches, entries, changes, copy, tabChanges] = await Promise.all([
      currentBranch(mainRoot),
      localBranches(mainRoot),
      listWorktrees(mainRoot),
      uncommittedPaths(mainRoot),
      planCopy(mainRoot),
      ownFolder ? uncommittedPaths(tabRoot) : Promise.resolve(null),
    ]);
    const checkedOut = new Set(entries.map((entry) => entry.branch).filter((branch) => branch !== null));
    return {
      mainRoot,
      parentDir: worktreesParentFor(mainRoot),
      separator: path.sep,
      currentBranch: current,
      branches: branches.map((name) => ({ name, checkedOut: checkedOut.has(name) })),
      mainChanges: changes?.length ?? 0,
      sourceChanges: tabRoot === null ? null : ((ownFolder ? tabChanges : changes)?.length ?? 0),
      include: copy?.include ? summarize(copy.include) : null,
      notes: copy === null ? { files: 0, bytes: 0, overCap: false, sample: [] } : summarize(copy.notes),
    };
  }

  /** Crea la rama aparte, copia lo ignorado, la anota y abre la pestaña ahí. */
  async create(request: WorktreeCreateRequest): Promise<TerminalDescriptor> {
    if (branchNameProblem(request.branch) !== null) throw new WorktreeError(serverText('worktreeBranchInvalid', { branch: request.branch }));
    const mainRoot = await this.mainRootOf(request.source);
    const plan = await this.checkNewBranch(mainRoot, request);
    const folder = await this.addBranchFolder(plan, request.copyNotes, []);
    return this.deps.registry.open({ cwd: folder, autoTrust: true, ...(request.agent !== undefined ? { agent: request.agent } : {}) });
  }

  /**
   * Lo que se mira antes de crear una rama aparte, sin cambiar nada: el
   * nombre, que la rama exista o no según el modo, la base, y que su carpeta
   * esté libre. Lo comparten crear y pasar una conversación (Hito 54).
   */
  private async checkNewBranch(mainRoot: string, request: Pick<WorktreeCreateRequest, 'branch' | 'base' | 'mode'>): Promise<NewBranchPlan> {
    const { branch, base, mode } = request;
    if (branchNameProblem(branch) !== null) throw new WorktreeError(serverText('worktreeBranchInvalid', { branch }));
    if (!(await refFormatAccepts(mainRoot, branch))) throw new WorktreeError(serverText('worktreeBranchInvalid', { branch }));

    const existing = await branchCommit(mainRoot, branch);
    if (mode === 'new' && existing !== null) throw new WorktreeError(serverText('worktreeBranchExists', { branch }));
    if (mode === 'existing' && existing === null) throw new WorktreeError(serverText('worktreeBranchMissing', { branch }));
    if ((await branchCommit(mainRoot, base)) === null) throw new WorktreeError(serverText('worktreeBaseMissing', { base }));
    if (mode === 'existing' && (await listWorktrees(mainRoot)).some((entry) => entry.branch === branch)) {
      throw new WorktreeError(serverText('worktreeBranchInUse', { branch }));
    }

    const folder = worktreeFolderFor(mainRoot, branch);
    if (await exists(folder)) throw new WorktreeError(serverText('worktreeFolderExists', { folder }));
    return { mainRoot, folder, branch, base, mode };
  }

  /** Crea la rama y su carpeta, copia lo ignorado y la anota. Devuelve la carpeta. */
  private async addBranchFolder(plan: NewBranchPlan, copyNotes: boolean, movedSessions: MovedSession[]): Promise<string> {
    const { mainRoot, folder, branch, base, mode } = plan;
    const copy = await planCopy(mainRoot);
    await mkdir(path.dirname(folder), { recursive: true });
    const added = await addWorktree(mainRoot, folder, branch, mode === 'new' ? base : null);
    if (added.code !== 0) throw new WorktreeError(serverText('worktreeGitFailed', { detail: gitFailureText(added) }));

    const { copied, copiedDirs } = await this.copyInto(mainRoot, folder, copy, copyNotes);
    await this.deps.store.add({
      id: randomUUID(),
      mainRoot,
      path: folder,
      branch,
      base,
      createdBranch: mode === 'new',
      startCommit: mode === 'new' ? await branchCommit(mainRoot, branch) : null,
      copyNotes,
      copied,
      copiedDirs,
      createdAt: this.now(),
      removedAt: null,
      endCommit: null,
      review: null,
      reviewSessions: [],
      notesAsked: [],
      movedSessions,
      returnedSessions: [],
    });
    this.changed();
    return folder;
  }

  /**
   * Hito 54. "Pasar a una rama aparte": la rama se crea igual que en `create`,
   * y la misma pestaña pasa a su carpeta con su conversación (`relocate`): se
   * cierra su CLI, se crea la rama y se vuelve a abrir ahí, retomando.
   *
   * Sólo con el agente libre y sin nada esperándolo: cerrar la CLI cortaría lo
   * que hace. Se mira después de todo lo que tarda (git) y justo antes de
   * cerrarla, que es desde cuando ya no puede empezar nada. La conversación
   * queda anotada en el registro de la rama: la barra la muestra ahí (§6.38).
   *
   * Devuelve también lo que queda en su cuadro: de dónde viene y dónde está lo
   * que git ignora (01-12-2026) y, con `askChanges`, lo sin commit de la carpeta
   * de donde salió, mirado con la CLI ya cerrada.
   *
   * Hito 55: con la CLI que guarda la conversación con su carpeta (OpenCode),
   * la CLI la pasa a la carpeta nueva (`sessionMover`) entre crear la rama y
   * mudar la pestaña. Antes de crear nada se pregunta si esta versión sabe:
   * si no, no se toca nada. Si sabe y aun así falla, la rama queda creada y
   * vacía, y la pestaña, donde estaba; la conversación se anota en la rama
   * sólo si se pasó.
   */
  async move(request: WorktreeMoveRequest): Promise<{ terminal: TerminalDescriptor; text: string }> {
    if (branchNameProblem(request.branch) !== null) throw new WorktreeError(serverText('worktreeBranchInvalid', { branch: request.branch }));
    const tab = this.deps.registry.get(request.terminalId);
    const relocate = this.deps.registry.relocate;
    if (tab === null || tab.kind !== 'agent' || tab.agent === null || tab.sessionId.length === 0 || tab.readOnly === true || relocate === undefined) {
      throw new WorktreeError(serverText('worktreeMoveUnavailable'));
    }
    const { agent, sessionId } = tab;
    const mainRoot = await this.mainRootOf({ kind: 'terminal', terminalId: request.terminalId });
    const plan = await this.checkNewBranch(mainRoot, request);
    const from = (await this.tabCheckoutRoot(request.terminalId)) ?? tab.cwd;
    const target = { cwd: tab.cwd, sessionId };
    const mover = this.deps.sessionMover?.(agent) ?? null;
    if (mover !== null) await assertMoverAvailable(mover, target);

    const block = (await this.deps.moveBlocker?.(request.terminalId)) ?? null;
    if (block !== null) throw moveBlockError(block);

    const left: { paths: string[] | null } = { paths: null };
    const terminal = await relocate.call(this.deps.registry, request.terminalId, async () => {
      if (request.askChanges) left.paths = await uncommittedPaths(from);
      const moved: MovedSession = { agent, sessionId, movedAt: this.now() };
      if (mover === null) return this.addBranchFolder(plan, request.copyNotes, [moved]);
      const folder = await this.addBranchFolder(plan, request.copyNotes, []);
      try {
        await mover.move(target, folder);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new WorktreeError(serverText('worktreeMoveCliFailed', { branch: plan.branch, cli: mover.label, detail }));
      }
      const record = this.deps.store.byPath(folder);
      if (record !== null) {
        await this.deps.store.update(record.id, { movedSessions: [moved] });
        this.changed();
      }
      return folder;
    });
    if (terminal === null) throw new WorktreeError(serverText('worktreeMoveUnavailable'));
    const paths = left.paths ?? [];
    const changes = paths.length === 0 ? null : { files: paths.slice(0, WORKTREE_PLAN_PATHS_MAX), count: paths.length };
    return { terminal, text: movedPrompt(from, mainRoot, changes) };
  }

  /**
   * Hito 70. "Pasar a una rama aparte" para una CLI sin `moveToWorktree`
   * (Antigravity, Pi): valida la rama y que el agente esté libre, y delega en
   * `continueInto` para leer y planear el transcript **antes** de crear el
   * worktree. El callback `toBranch.prepare()` vuelve a comprobar que el agente
   * siga libre, lee los cambios sin commit de la carpeta de origen si se pidió,
   * crea la rama sin meter el `sessionId` viejo en `movedSessions` (esa sesión
   * sigue siendo de la carpeta de origen; la nueva caerá sola en la rama) y
   * devuelve `movedPrompt` (carpeta principal y cambios sin commit opcionales).
   */
  async moveByContinue<T>(
    request: WorktreeMoveRequest,
    continueInto: (input: {
      agent: AgentId;
      sessionId: string;
      label: string;
      toBranch: {
        folder: string;
        branch: string;
        mainRoot: string;
        prepare(): Promise<{ cwd: string; movedText: string }>;
      };
    }) => Promise<T>,
  ): Promise<T> {
    if (branchNameProblem(request.branch) !== null) throw new WorktreeError(serverText('worktreeBranchInvalid', { branch: request.branch }));
    const tab = this.deps.registry.get(request.terminalId);
    if (tab === null || tab.kind !== 'agent' || tab.agent === null || tab.sessionId.length === 0 || tab.readOnly === true) {
      throw new WorktreeError(serverText('worktreeMoveUnavailable'));
    }
    const { agent, sessionId, label } = tab;
    const mainRoot = await this.mainRootOf({ kind: 'terminal', terminalId: request.terminalId });
    const plan = await this.checkNewBranch(mainRoot, request);
    const from = (await this.tabCheckoutRoot(request.terminalId)) ?? tab.cwd;

    const block = (await this.deps.moveBlocker?.(request.terminalId)) ?? null;
    if (block !== null) throw moveBlockError(block);

    return continueInto({
      agent,
      sessionId,
      label,
      toBranch: {
        folder: plan.folder,
        branch: plan.branch,
        mainRoot,
        prepare: async () => {
          const nowBlocked = (await this.deps.moveBlocker?.(request.terminalId)) ?? null;
          if (nowBlocked !== null) throw moveBlockError(nowBlocked);
          const paths = request.askChanges ? ((await uncommittedPaths(from)) ?? []) : [];
          const folder = await this.addBranchFolder(plan, request.copyNotes, []);
          const changes = paths.length === 0 ? null : { files: paths.slice(0, WORKTREE_PLAN_PATHS_MAX), count: paths.length };
          return { cwd: folder, movedText: movedPrompt(from, mainRoot, changes) };
        },
      },
    });
  }

  /**
   * Lo que queda en el cuadro de una conversación nueva en la carpeta de una
   * rama aparte (01-12-2026): de qué rama es y dónde está la principal, que
   * tiene lo que git ignora y no llegó. null en cualquier otra carpeta. Cuentan
   * las mismas ramas que en los `+` (`folders`). Sólo lee los `.git`.
   */
  async newSessionText(cwd: string): Promise<string | null> {
    const checkout = await readCheckout(cwd);
    if (checkout === null || !checkout.linked) return null;
    const known = this.liveBranches().some(
      (record) => samePathShape(record.path, checkout.root) && samePathShape(record.mainRoot, checkout.mainRoot),
    );
    return known ? branchFolderPrompt(checkout.branch, checkout.mainRoot) : null;
  }

  /** Las ramas aparte de la app que no se quitaron: las de esta PC y las de otra con el mismo respaldo (§13.17). */
  private liveBranches(): ReadonlyArray<{ path: string; mainRoot: string }> {
    return [...this.deps.store.list().filter((record) => record.removedAt === null), ...(this.deps.peers?.live() ?? [])];
  }

  private async copyInto(
    mainRoot: string,
    folder: string,
    copy: CopyPlan | null,
    copyNotes: boolean,
  ): Promise<{ copied: WorktreeRecord['copied']; copiedDirs: string[] }> {
    const parts = [copy?.include ?? null, copyNotes ? (copy?.notes ?? null) : null].filter(
      (part) => part !== null && !part.overCap,
    );
    const copied = await copyToWorktree(mainRoot, folder, parts.flatMap((part) => part?.files ?? []), this.noteBases);
    return { copied, copiedDirs: [...new Set(parts.flatMap((part) => part?.dirs ?? []))] };
  }

  /**
   * Borra las copias de origen que ya no nombra ninguna rama viva. Un fallo no
   * frena nada: lo que quede se borra la próxima vez.
   */
  private async pruneNoteBases(): Promise<void> {
    const keep = new Set(
      this.deps.store
        .list()
        .filter((record) => record.removedAt === null)
        .flatMap((record) => record.copied.map((file) => file.hash)),
    );
    await this.noteBases.prune(keep).catch(() => undefined);
  }

  /** Las filas de "Ramas aparte" para la pestaña que pregunta. Vacío fuera de git. */
  async rows(terminalId: TerminalId): Promise<WorktreeRow[]> {
    const descriptor = this.deps.registry.get(terminalId);
    if (descriptor === null || !(await exists(descriptor.cwd))) return [];
    const layout = await repoLayout(descriptor.cwd);
    if (layout === null || layout.mainRoot === null) return [];
    const mainRoot = layout.mainRoot;

    // Las puntas son un solo `for-each-ref`: con una que se movió, lo guardado ya no vale.
    const { heads: tips, upstreams } = await refTips(mainRoot);
    const tipsStamp = [
      ...[...tips].map(([branch, commit]) => `${branch}\0${commit}`),
      // También la remota de cada una: subir o traer no mueve ninguna rama local (09-12-2026).
      ...[...upstreams].map(([branch, upstream]) => `${branch}\0${upstream.name}\0${upstream.commit}`),
    ].join('\n');
    const cacheKey = path.resolve(mainRoot).toLowerCase();
    const cached = this.rowsCache.get(cacheKey);
    const fresh = cached !== undefined && cached.tips === tipsStamp && this.now() - cached.at < ROWS_TTL_MS;
    // Una lectura que empezó antes de que se borrara lo guardado (una revisión cambió) no lo vuelve a llenar con lo viejo.
    const generation = this.rowsGeneration;
    const rows = fresh ? cached.rows : await this.readRows(mainRoot, tips, upstreams);
    if (!fresh && generation === this.rowsGeneration) this.rowsCache.set(cacheKey, { at: this.now(), tips: tipsStamp, rows });
    return rows.map((row) => ({ ...row, isCurrent: samePathShape(row.path, layout.toplevel) }));
  }

  /**
   * Las ramas aparte de la app que siguen con su carpeta, por repo, con la rama
   * sacada en cada una y en la principal (29-11-2026). Con alguna, el `+` de la
   * barra de pestañas pregunta en cuál abrir (§6.38). Sólo lee los `.git`, sin
   * lanzar git: va a cada ventana al conectar y con cada cambio.
   *
   * Una carpeta cuenta si su `.git` la sigue haciendo una rama aparte de ese
   * repo: una que git soltó a medias o que se borró a mano, no. Un repo sin
   * ninguna, o cuya carpeta principal ya no está, no va.
   *
   * Desde el 30-11-2026, también las que creó la app en otra PC con el mismo
   * respaldo (§13.17), con la misma condición: su carpeta tiene que estar acá.
   */
  async folders(): Promise<WorktreeRepoFolders[]> {
    const read = await Promise.all(this.liveBranches().map(async (record) => ({ record, checkout: await readCheckout(record.path) })));
    const repos = new Map<string, { mainRoot: string; worktrees: WorktreeFolder[]; seen: Set<string> }>();
    for (const { record, checkout } of read) {
      if (checkout === null || !checkout.linked) continue;
      if (!samePathShape(checkout.root, record.path) || !samePathShape(checkout.mainRoot, record.mainRoot)) continue;
      const key = pathKey(record.mainRoot);
      const repo = repos.get(key) ?? { mainRoot: record.mainRoot, worktrees: [], seen: new Set<string>() };
      repos.set(key, repo);
      if (repo.seen.has(pathKey(record.path))) continue;
      repo.seen.add(pathKey(record.path));
      repo.worktrees.push({ path: record.path, branch: checkout.branch });
    }
    const listed = await Promise.all(
      [...repos.values()].map(async ({ mainRoot, worktrees }): Promise<WorktreeRepoFolders | null> => {
        const main = await readCheckout(mainRoot);
        if (main === null || main.linked || !samePathShape(main.root, mainRoot)) return null;
        const sorted = [...worktrees].sort((a, b) => (a.branch ?? a.path).localeCompare(b.branch ?? b.path));
        return { mainRoot, mainBranch: main.branch, worktrees: sorted };
      }),
    );
    return listed.filter((repo): repo is WorktreeRepoFolders => repo !== null);
  }

  private async readRows(
    mainRoot: string,
    tips: ReadonlyMap<string, string>,
    upstreams: ReadonlyMap<string, UpstreamTip>,
  ): Promise<Omit<WorktreeRow, 'isCurrent'>[]> {
    const listed = await readWorktreeList(mainRoot);
    const entries = [
      ...(listed ?? []).filter((entry) => !entry.bare),
      // Las que git soltó a medias: sin su fila, no había cómo terminar de quitarlas.
      ...(listed === null ? [] : await this.releasedEntries(mainRoot, listed)),
    ];
    const mainBranch = entries.find((entry) => entry.isMain)?.branch ?? null;
    const read = await Promise.all(
      entries.map(async (entry) => {
        const record = this.liveRecord(entry.path);
        // La que creó la app en otra PC (§13.17): sin id, porque acá no se quita ni se integra, pero contra su base.
        const peer = record === null && !entry.isMain ? (this.deps.peers?.byPath(entry.path) ?? null) : null;
        const peerBase = peer !== null && tips.has(peer.base) ? peer.base : null;
        const base = record?.base ?? peerBase ?? mainBranch;
        const branch = entry.branch;
        const comparable = branch !== null && base !== null && branch !== base && !entry.isMain;
        const [changes, pair] = await Promise.all([
          entry.prunable ? Promise.resolve(null) : uncommittedPaths(entry.path),
          comparable ? this.pairState(mainRoot, base, branch, tips) : Promise.resolve(null),
        ]);
        return { entry, record, peer, base, changes, pair };
      }),
    );
    // Lo que toca cada rama aparte, para avisar cuando dos tocan lo mismo (decisión 3).
    const touched: BranchFiles[] = read.flatMap(({ entry, pair }) =>
      entry.branch !== null && !entry.isMain && pair?.files ? [{ branch: entry.branch, files: pair.files }] : [],
    );
    return Promise.all(
      read.map(async ({ entry, record, peer, base, changes, pair }) => ({
        id: record?.id ?? null,
        path: entry.path,
        branch: entry.branch,
        base,
        isMain: entry.isMain,
        changes: changes === null ? null : changes.length,
        ahead: pair?.ahead ?? null,
        integrated:
          pair === null || base === null || entry.branch === null
            ? null
            : pair.ahead === 0 && !(await this.broughtNothing(mainRoot, record ?? peer, base, entry.branch, { heads: tips, upstreams })),
        behind: pair?.behind ?? null,
        merge: pair?.merge ? toMerge(pair.merge) : null,
        overlaps: entry.branch !== null && !entry.isMain ? overlapsFor(entry.branch, touched, WORKTREE_ROW_FILES_MAX) : [],
        review: record?.review ? await this.reviewSummary(record, tips) : null,
        published: base !== null && entry.branch !== null ? await this.publishedIn(mainRoot, base, entry.branch, pair, tips, upstreams) : null,
      })),
    );
  }

  /**
   * true si una rama sin nada adelante no le trajo nada a su base: sigue en el
   * commit del que salió, o sólo se puso al día (17-12-2026). Para git es igual
   * que una integrada (se borra al quitarla), pero llamarla así se lee como que
   * lo hecho en ella ya entró, y puede estar todo sin commit. También de una que
   * no creó la app: dónde nació lo dice el registro de git. Si git no lo puede
   * decir, no se sabe, y cuenta como integrada. Se recuerda por los dos commits
   * de la rama.
   */
  private async broughtNothing(
    mainRoot: string,
    origin: Pick<WorktreeRecord, 'startCommit'> | null,
    base: string,
    branch: string,
    tips: RefTips,
  ): Promise<boolean> {
    const start = origin?.startCommit ?? null;
    const tip = tips.heads.get(branch);
    if (tip === undefined) return false;
    if (tip === start) return true;
    const key = [path.resolve(mainRoot).toLowerCase(), base, branch, start ?? '', tip].join('\0');
    return (await remembered(this.broughtChecks, key, () => branchBroughtCommits(mainRoot, base, branch, start, tips))) === false;
  }

  /**
   * La rama remota que sigue la base (`origin/main`) si ya tiene todos los
   * commits de la rama aunque la base no: alguien los subió desde la rama y la
   * base de esta PC quedó atrás (09-12-2026). Según lo último que esta PC subió
   * o trajo, sin conectarse. null si la rama no tiene nada adelante, si la base
   * no sigue ninguna remota o si git no pudo decirlo. Se recuerda por el par de
   * commits (punta de la rama, punta de la remota), como `pairState`.
   */
  private async publishedIn(
    mainRoot: string,
    base: string,
    branch: string,
    pair: PairState | null,
    tips: ReadonlyMap<string, string>,
    upstreams: ReadonlyMap<string, UpstreamTip>,
  ): Promise<string | null> {
    const upstream = upstreams.get(base);
    const branchTip = tips.get(branch);
    if (pair === null || pair.ahead === 0 || upstream === undefined || branchTip === undefined) return null;
    const key = [path.resolve(mainRoot).toLowerCase(), branchTip, upstream.commit].join('\0');
    const pending = remembered(this.upstreamChecks, key, () => commitContains(mainRoot, upstream.commit, branchTip));
    return (await pending) === true ? upstream.name : null;
  }

  /**
   * Lo que se sabe de `branch` contra `base` en sus puntas de ahora: cuánto
   * avanzó cada una, qué archivos tocó la rama y, si la base avanzó, si choca.
   * Se recuerda por el par de commits: sólo se recalcula cuando una de las dos
   * se movió. Un fallo no se recuerda, tampoco a medias (los archivos o el
   * choque sin saber): el pedido siguiente lo vuelve a intentar. null si alguna
   * rama no existe.
   */
  private pairState(mainRoot: string, base: string, branch: string, tips: ReadonlyMap<string, string>): Promise<PairState | null> {
    const baseTip = tips.get(base);
    const branchTip = tips.get(branch);
    if (baseTip === undefined || branchTip === undefined) return Promise.resolve(null);
    const key = [path.resolve(mainRoot).toLowerCase(), base, branch, baseTip, branchTip].join('\0');
    const cached = this.pairs.get(key);
    if (cached !== undefined) {
      // El más usado queda al final: el que se olvida es el más viejo.
      this.pairs.delete(key);
      this.pairs.set(key, cached);
      return cached;
    }
    const pending = (async (): Promise<PairState | null> => {
      const counts = await aheadBehind(mainRoot, base, branch);
      if (counts === null) return null;
      const [files, merge] = await Promise.all([
        branchChangedFiles(mainRoot, base, branch),
        counts.behind > 0 && counts.ahead > 0 ? mergeTreeCheck(mainRoot, base, branch) : Promise.resolve(null),
      ]);
      return { ...counts, files, merge };
    })();
    this.pairs.set(key, pending);
    while (this.pairs.size > PAIR_CACHE_MAX) {
      const oldest = this.pairs.keys().next().value;
      if (oldest === undefined) break;
      this.pairs.delete(oldest);
    }
    pending.then(
      (value) => {
        const partial = value === null || value.files === null || (value.behind > 0 && value.ahead > 0 && value.merge === null);
        if (partial && this.pairs.get(key) === pending) this.pairs.delete(key);
      },
      () => {
        if (this.pairs.get(key) === pending) this.pairs.delete(key);
      },
    );
    return pending;
  }

  private liveRecord(folder: string): WorktreeRecord | null {
    const record = this.deps.store.byPath(folder);
    return record !== null && record.removedAt === null ? record : null;
  }

  private recordOrThrow(id: string): WorktreeRecord {
    const record = this.deps.store.get(id);
    if (record === null || record.removedAt !== null) throw new WorktreeError(serverText('worktreeUnknown'));
    return record;
  }

  /** Una rama aparte que existe en disco, para lo que la lee o le deja un pedido. */
  private async presentRecordOrThrow(id: string): Promise<WorktreeRecord> {
    const record = this.recordOrThrow(id);
    if (!(await exists(record.path))) throw new WorktreeError(serverText('worktreeUnknown'));
    return record;
  }

  /** Las pestañas y consolas abiertas dentro de la carpeta de la rama. */
  private tabsIn(folder: string): WorktreeRemovePlan['tabs'] {
    return this.deps.registry
      .list()
      .filter((tab) => isInside(folder, tab.cwd))
      .map((tab) => {
        const canMove = this.canReturn(tab);
        const byContinue = !canMove && this.canContinueOnReturn(tab);
        return {
          terminalId: tab.terminalId,
          kind: tab.kind,
          label: this.tabName(tab),
          canReturn: canMove || byContinue,
          review: tab.review,
          ...(byContinue ? { returnByContinue: true } : {}),
        };
      });
  }

  /**
   * El nombre de una pestaña en los diálogos, como en la barra: el que le puso
   * el usuario o el título de su conversación. Sin ninguno, y en una consola, su
   * carpeta: hasta el 17-12-2026 iba siempre ésa, y dos conversaciones de la
   * misma rama no se distinguían.
   */
  private tabName(tab: TerminalDescriptor): string {
    if (tab.label.length > 0) return tab.label;
    const session = tab.agent === null || tab.sessionId.length === 0 ? null : this.deps.findSession(tab.agent, tab.sessionId);
    return session === null || session.titleSource === 'none' ? path.basename(tab.cwd) : session.title;
  }

  /**
   * Hito 62. Si la conversación de una pestaña puede seguir en otra carpeta: de
   * agente, con conversación y de una CLI que sabe pasarla (la misma regla que
   * "Rama").
   */
  private canReturn(tab: TerminalDescriptor): boolean {
    return (
      tab.kind === 'agent' &&
      tab.agent !== null &&
      tab.sessionId.length > 0 &&
      this.deps.registry.relocate !== undefined &&
      (this.deps.movesConversations?.(tab.agent) ?? false)
    );
  }

  /**
   * Hito 69. Si la conversación de una pestaña sin `moveToWorktree` (Antigravity,
   * Pi) puede continuar automáticamente en la principal por `↪` al quitar la rama.
   */
  private canContinueOnReturn(tab: TerminalDescriptor): boolean {
    return (
      this.deps.continuesConversations === true &&
      tab.kind === 'agent' &&
      tab.agent !== null &&
      tab.sessionId.length > 0 &&
      tab.readOnly !== true
    );
  }

  /**
   * Hito 62. Adónde vuelven las conversaciones de una rama: la carpeta donde
   * está sacada su base (casi siempre la principal), o la principal si la base
   * no está sacada en ninguna. null si esa carpeta no está en disco.
   */
  private async returnFolderOf(record: WorktreeRecord): Promise<{ folder: string; main: boolean } | null> {
    const entries = await listWorktrees(record.mainRoot);
    const baseEntry =
      entries.find((entry) => !entry.bare && !entry.prunable && entry.branch === record.base && !samePathShape(entry.path, record.path)) ??
      null;
    const folder = baseEntry?.path ?? record.mainRoot;
    if (samePathShape(folder, record.path) || !(await exists(folder))) return null;
    return { folder, main: samePathShape(folder, record.mainRoot) };
  }

  /** Hito 62. La carpeta de una pestaña en la de la base: la misma subcarpeta, si existe; si no, la de la base. */
  private async returnTarget(record: WorktreeRecord, cwd: string, to: string): Promise<string> {
    const inner = path.relative(path.resolve(record.path), path.resolve(cwd));
    if (inner.length === 0 || inner.startsWith('..') || path.isAbsolute(inner)) return to;
    const candidate = path.join(to, inner);
    return (await exists(candidate)) ? candidate : to;
  }

  /**
   * Hito 62. Si la base tiene los commits de la rama, para el aviso al agente:
   * por la rama, o por el commit donde quedó si se borró. null si no se sabe, y
   * en una que se borró sin haber traído ninguno (`removeFolder`): no hay
   * commits suyos de los que hablar.
   */
  private async branchIntegrated(record: WorktreeRecord): Promise<boolean | null> {
    if ((await branchCommit(record.mainRoot, record.branch)) !== null) return isIntegrated(record.mainRoot, record.branch, record.base);
    if (record.endCommit === null || record.endCommit === record.startCommit) return null;
    return commitIntegrated(record.mainRoot, record.endCommit, record.base);
  }

  /** Hito 62. Anota en la rama que una conversación suya volvió. Reemplaza una vuelta anterior de la misma. */
  private async noteReturn(id: string, returned: ReturnedSession): Promise<void> {
    const current = this.deps.store.get(id);
    if (current === null) return;
    await this.deps.store.update(id, { returnedSessions: withReturnedSession(current.returnedSessions, returned) });
  }

  /**
   * Las pestañas de una carpeta de trabajo, sin las de otra que viva adentro
   * (las ramas aparte de Claude Code van en `.claude/worktrees` de la principal).
   */
  private tabsInWorktree(folder: string, entries: readonly WorktreeEntry[]): WorktreeOpenTab[] {
    const nested = entries
      .filter((entry) => !samePathShape(entry.path, folder) && isInside(folder, entry.path))
      .map((entry) => entry.path);
    return this.tabsIn(folder).filter((tab) => {
      const cwd = this.deps.registry.get(tab.terminalId)?.cwd ?? '';
      return !nested.some((inner) => isInside(inner, cwd));
    });
  }

  /**
   * Los archivos nuevos que se pueden perder al quitar la rama (23-10-2026):
   * sólo si todo lo que no está commiteado es nuevo y git lo listó entero. null
   * si no; si git se va a negar a quitarla igual, bloqueada o con un submódulo
   * cargado (no se borra nada antes de saberlo); o si una entrada no se puede
   * borrar sin salir de la carpeta. Con algo adentro que la app copió de la
   * principal y la rama no ignora, no se ofrece (`copied`): no vuelve como una
   * nota, y se perdería lo que la rama le cambió.
   */
  private async untrackedIn(record: WorktreeRecord, changes: UncommittedChanges): Promise<UntrackedScan | null> {
    const onlyNew = changes.complete && changes.paths.length > 0 && changes.untracked.length === changes.paths.length;
    if (!onlyNew) return null;
    const [entries, submodule] = await Promise.all([listWorktrees(record.mainRoot), hasLoadedSubmodule(record.path)]);
    if (submodule !== false || entries.some((entry) => entry.locked && samePathShape(entry.path, record.path))) return null;
    const entryOf = (file: string): boolean =>
      changes.untracked.some((entry) => {
        const clean = entry.replace(/\/+$/, '').toLowerCase();
        return file.toLowerCase() === clean || file.toLowerCase().startsWith(`${clean}/`);
      });
    const copied: string[] = [];
    for (const file of record.copied) {
      if (entryOf(file.path) && (await exists(path.join(record.path, file.path)))) copied.push(file.path);
    }
    if (copied.length > 0) {
      const ignored = await ignoredAmong(record.path, copied);
      if (ignored === null || copied.some((file) => !ignored.has(file))) return { files: 0, bytes: 0, stamp: null, blocked: 'copied', targets: [] };
    }
    return scanUntracked(record.path, changes.untracked);
  }

  /**
   * Borra los archivos nuevos que el usuario eligió perder, si siguen siendo
   * los que vio: se mira justo antes, con las pestañas de la rama cerradas y
   * las notas ya de vuelta. Si desaparecieron solos, no hay nada que borrar.
   * Devuelve cuántos archivos se perdieron.
   */
  private async discardNew(record: WorktreeRecord, stamp: string | null): Promise<number> {
    const changes = await uncommittedChanges(record.path);
    if (changes === null) throw new WorktreeError(serverText('worktreeGitFailed', { detail: 'git status' }));
    if (changes.paths.length === 0) return 0;
    const scan = await this.untrackedIn(record, changes);
    if (scan === null || scan.stamp === null || scan.stamp !== stamp) throw new WorktreeError(serverText('worktreeUntrackedChanged'));
    try {
      await deleteUntracked(scan.targets);
    } catch (error) {
      throw new WorktreeError(serverText('worktreeDiscardFailed', { detail: error instanceof Error ? error.message : String(error) }));
    }
    return scan.files;
  }

  private async planFor(record: WorktreeRecord): Promise<WorktreeRemovePlan> {
    const onDisk = await exists(record.path);
    // Lo que quedó de una que git ya soltó no se le pregunta a git: la app lo termina de borrar.
    const present = onDisk && !(await this.releasedByGit(record));
    const [changes, notes, integrated, returnTo] = await Promise.all([
      present ? uncommittedChanges(record.path) : Promise.resolve({ paths: [], untracked: [], complete: true }),
      present
        ? reviewNotes(record.mainRoot, record.path, record, this.loadNoteBase)
        : Promise.resolve({ returning: [], merging: [], resolved: [], conflicts: [] }),
      // Hito 62: de toda rama, también de una que ya existía: es lo que marca las casillas.
      isIntegrated(record.mainRoot, record.branch, record.base),
      this.returnFolderOf(record),
    ]);
    if (changes === null) throw new WorktreeError(serverText('worktreeGitFailed', { detail: 'git status' }));
    const uncommitted = changes.paths;
    const untracked = await this.untrackedIn(record, changes);
    const tabs = this.tabsIn(record.path);
    // Sólo la que creó la app: una que ya existía no se borra nunca.
    const deletesBranch = record.createdBranch && integrated === true;
    const [branchUnused, deleteArgs, remoteCopy] = deletesBranch
      ? await Promise.all([
          // Se borra igual (no tiene nada que perder), pero el diálogo no la llama integrada.
          refTips(record.mainRoot).then((tips) => this.broughtNothing(record.mainRoot, record, record.base, record.branch, tips)),
          deleteBranchArgs(record.mainRoot, record.branch),
          this.remoteCopyFor(record),
        ])
      : [false, null, null];
    // Con pestañas de la app adentro, la prueba daría "en uso" por ellas mismas: se mira al confirmar.
    let inUse = !onDisk ? false : tabs.length > 0 ? null : await folderInUse(record.path);
    const holders = inUse === true ? await this.holdersOf(record.path) : [];
    // Nadie a la vista: algo de paso, que para ahora ya pudo soltarla (visto el 23-10-2026). Se mira otra vez.
    if (inUse === true && holders.length === 0) inUse = await folderInUse(record.path);
    return {
      id: record.id,
      branch: record.branch,
      path: record.path,
      commands: [
        ...(present ? [displayCommand(removeWorktreeArgs(record.path))] : []),
        ...(deleteArgs !== null ? [displayCommand(deleteArgs)] : []),
      ],
      uncommitted: uncommitted.slice(0, WORKTREE_PLAN_PATHS_MAX),
      uncommittedCount: uncommitted.length,
      // Sin las rutas absolutas de `targets`: al cliente le basta con lo que muestra y la huella.
      untracked:
        untracked === null
          ? null
          : { files: untracked.files, bytes: untracked.bytes, stamp: untracked.stamp, blocked: untracked.blocked },
      tabs,
      returning: notes.returning,
      merging: notes.merging,
      resolved: notes.resolved,
      conflicts: notes.conflicts,
      inUse,
      holders,
      deletesBranch,
      branchUnused,
      remoteCopy,
      createdBranch: record.createdBranch,
      returnTo: returnTo?.folder ?? null,
      integrated: integrated === true,
    };
  }

  /**
   * La copia de la rama en un servidor (26-12-2026), para los dos planes que
   * borran una: la app no la toca, y ofrece dejarle al agente el pedido de
   * borrarla (`remoteCopyRequest`). `basePushed`: si la base de ese servidor ya
   * tiene los commits de la rama, según lo último que esta PC subió o trajo; sin
   * eso, la copia es lo único que hay allá. null si no hay copia.
   */
  private async remoteCopyFor(record: WorktreeRecord): Promise<WorktreeRemoteCopy | null> {
    const [copy, tip] = await Promise.all([
      remoteCopyOf(record.mainRoot, record.branch, record.base),
      branchCommit(record.mainRoot, record.branch),
    ]);
    if (copy === null) return null;
    const basePushed = copy.baseCommit === null ? false : tip === null ? null : await commitContains(record.mainRoot, copy.baseCommit, tip);
    return { name: copy.name, host: copy.host, base: record.base, basePushed };
  }

  /** La carpeta de una rama aparte que no se quitó, o null. */
  folderOf(id: string): string | null {
    const record = this.deps.store.get(id);
    return record === null || record.removedAt !== null ? null : record.path;
  }

  /** El plan de quitar una rama aparte. No cambia nada. */
  planRemove(id: string): Promise<WorktreeRemovePlan> {
    return this.planFor(this.recordOrThrow(id));
  }

  /**
   * Quita la rama aparte. Rehace el plan y se detiene en el primer "no" (ver
   * el principio del archivo). `closeTab` cierra una pestaña como lo hace el
   * socket, soltando todo lo que la seguía. `discardUntracked` es la huella de
   * los archivos nuevos que el usuario eligió perder (23-10-2026).
   *
   * Hito 62, `returning`: las pestañas marcadas con "Seguir en la carpeta
   * principal" no se cierran. Con todo lo de arriba ya mirado y ningún agente
   * marcado trabajando o esperando, pasan a la carpeta de la base con la CLI
   * cerrada (`relocate`, como en "Rama"; OpenCode, antes por su servidor) y
   * se anotan en la rama; después se quita como siempre; y al final se abre
   * otra vez su CLI y va el aviso a su cuadro, para que arranquen con la rama
   * ya quitada y las notas de vuelta. Si quitar falla después de mudarlas,
   * quedan allá igual, y la rama, para volver a intentar.
   */
  async remove(
    id: string,
    discardConflicts: boolean,
    closeTab: (terminalId: TerminalId) => void,
    discardUntracked: string | null = null,
    returning: WorktreeReturnRequest | null = null,
  ): Promise<WorktreeRemoveOutcome> {
    const record = this.recordOrThrow(id);
    const plan = await this.planFor(record);
    if (plan.uncommittedCount > 0) {
      if (plan.untracked === null || plan.untracked.stamp === null || discardUntracked === null) {
        throw new WorktreeError(serverText('worktreeUncommitted', { count: plan.uncommittedCount }));
      }
      // Antes de cerrar nada: con otra huella, las pestañas de la rama siguen abiertas.
      if (plan.untracked.stamp !== discardUntracked) throw new WorktreeError(serverText('worktreeUntrackedChanged'));
    }
    if (plan.conflicts.length > 0 && !discardConflicts) {
      throw new WorktreeError(serverText('worktreeNotesConflict', { count: plan.conflicts.length }));
    }
    if (plan.inUse === true) throw new WorktreeInUseError(plan);

    const back = await this.checkReturns(record, plan, returning);
    if (back === null) return this.removeFolder(record, plan, discardConflicts, closeTab, discardUntracked, new Set());
    const moveTabs = back.tabs.filter((tab) => !tab.byContinue);
    const continueTabs = back.tabs.filter((tab) => tab.byContinue);
    // Con la rama todavía ahí, que no trajo commits lo sabe el plan.
    const integrated = plan.branchUnused ? null : await this.branchIntegrated(record);
    const moved: { terminalId: TerminalId; hadCli: boolean }[] = [];
    let outcome: WorktreeRemoveOutcome;
    try {
      await this.moveBack(record, moveTabs, moved);
      const kept = new Set(moved.map((tab) => tab.terminalId));
      outcome = await this.removeFolder(record, plan, discardConflicts, closeTab, discardUntracked, kept);
    } finally {
      await this.reopenReturned(record, back.to, moved, back.request, integrated);
    }
    let continued = 0;
    if (continueTabs.length > 0 && back.request.onContinue !== undefined) {
      for (const tab of continueTabs) {
        const ok = await back.request
          .onContinue({
            agent: tab.agent,
            sessionId: tab.sessionId,
            label: tab.label,
            fromRemovedBranch: { cwd: back.to.folder, branch: record.branch },
          })
          .catch((error: unknown) => {
            console.warn(`[worktrees] couldn't continue ${tab.agent}:${tab.sessionId.slice(0, 8)} in ${back.to.folder}:`, error);
            return false;
          });
        if (ok) continued += 1;
      }
    }
    return { ...outcome, conversations: moved.length + continued };
  }

  /**
   * Hito 62. Las pestañas marcadas para seguir en la carpeta de la base, todo
   * mirado antes de tocar nada: que estén en el plan y puedan volver, que
   * ningún agente esté trabajando o esperando, y que su CLI sepa pasarlas si
   * hace falta (OpenCode). Una que no está en el plan o no puede volver se
   * cierra como siempre. null sin ninguna, o sin carpeta a la que volver.
   */
  private async checkReturns(
    record: WorktreeRecord,
    plan: WorktreeRemovePlan,
    returning: WorktreeReturnRequest | null,
  ): Promise<{ to: { folder: string; main: boolean }; tabs: ReturnTab[]; request: WorktreeReturnRequest } | null> {
    if (returning === null) return null;
    const wanted = new Set(returning.terminalIds);
    const marked = plan.tabs.filter((tab) => tab.canReturn && wanted.has(tab.terminalId));
    if (marked.length === 0) return null;
    const to = await this.returnFolderOf(record);
    if (to === null) return null;
    const tabs: ReturnTab[] = [];
    for (const tab of marked) {
      const descriptor = this.deps.registry.get(tab.terminalId);
      if (descriptor === null || descriptor.agent === null || descriptor.sessionId.length === 0) continue;
      const block = (await this.deps.moveBlocker?.(tab.terminalId)) ?? null;
      if (block !== null) throw returnBlockError(block, tab.label);
      const byContinue = tab.returnByContinue === true;
      const mover = byContinue ? null : (this.deps.sessionMover?.(descriptor.agent) ?? null);
      if (mover !== null) await assertMoverAvailable(mover, { cwd: descriptor.cwd, sessionId: descriptor.sessionId });
      tabs.push({
        terminalId: tab.terminalId,
        label: tab.label,
        agent: descriptor.agent,
        sessionId: descriptor.sessionId,
        cwd: descriptor.cwd,
        folder: await this.returnTarget(record, descriptor.cwd, to.folder),
        mover,
        byContinue,
      });
    }
    return tabs.length === 0 ? null : { to, tabs, request: returning };
  }

  /**
   * Hito 62. Cada conversación marcada pasa a su carpeta con la CLI cerrada, y
   * queda anotada en la rama. El agente se vuelve a mirar justo antes de cerrar
   * su CLI, que es desde cuando ya no puede empezar nada. `moved` va juntando
   * las que pasaron: si una falla, las de antes quedan allá.
   */
  private async moveBack(
    record: WorktreeRecord,
    tabs: readonly ReturnTab[],
    moved: { terminalId: TerminalId; hadCli: boolean }[],
  ): Promise<void> {
    for (const tab of tabs) {
      const block = (await this.deps.moveBlocker?.(tab.terminalId)) ?? null;
      if (block !== null) throw returnBlockError(block, tab.label);
      const hadCli = this.deps.registry.get(tab.terminalId)?.alive === true;
      const prepare = async (): Promise<string> => {
        if (tab.mover !== null) {
          try {
            await tab.mover.move({ cwd: tab.cwd, sessionId: tab.sessionId }, tab.folder);
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new WorktreeError(serverText('worktreeReturnCliFailed', { cli: tab.mover.label, detail }));
          }
        }
        await this.noteReturn(record.id, { agent: tab.agent, sessionId: tab.sessionId, to: tab.folder, returnedAt: this.now() });
        return tab.folder;
      };
      const terminal = (await this.deps.registry.relocate?.(tab.terminalId, prepare, { keepClosed: true })) ?? null;
      if (terminal !== null) {
        moved.push({ terminalId: tab.terminalId, hadCli });
        continue;
      }
      // Su CLI se estaba abriendo justo ahora: no se mudó, y no se cierra sin que lo vea.
      if (this.deps.registry.get(tab.terminalId) !== null) throw new WorktreeError(serverText('worktreeFailed'));
    }
  }

  /**
   * Hito 62. Con la rama quitada y las notas de vuelta (o no, si algo falló
   * después de mudarlas), la CLI de cada conversación que volvió se abre otra
   * vez en su carpeta nueva, y su aviso va al cuadro. Una que no abre queda
   * dormida, con "Abrir CLI": ya está en su carpeta.
   */
  private async reopenReturned(
    record: WorktreeRecord,
    to: { folder: string; main: boolean },
    moved: readonly { terminalId: TerminalId; hadCli: boolean }[],
    request: WorktreeReturnRequest,
    integrated: boolean | null,
  ): Promise<void> {
    if (moved.length === 0) return;
    this.changed();
    const text = returnedPrompt({ folder: to.folder, main: to.main, base: record.base }, { folder: record.path, branch: record.branch }, integrated);
    for (const { terminalId, hadCli } of moved) {
      if (hadCli && this.deps.registry.wake !== undefined) {
        await this.deps.registry.wake(terminalId).catch((error: unknown) => {
          console.warn(`[worktrees] couldn't reopen the CLI of ${terminalId.slice(0, 8)} in ${to.folder}:`, error);
          return null;
        });
      }
      const terminal = this.deps.registry.get(terminalId);
      if (terminal !== null) request.onReturned(terminal, text);
    }
  }

  /** Quitar desde que no frena nada: cierra lo de la rama (salvo `kept`, lo que volvió), devuelve las notas y la quita. */
  private async removeFolder(
    record: WorktreeRecord,
    plan: WorktreeRemovePlan,
    discardConflicts: boolean,
    closeTab: (terminalId: TerminalId) => void,
    discardUntracked: string | null,
    kept: ReadonlySet<TerminalId>,
  ): Promise<WorktreeRemoveOutcome> {
    const { id } = record;
    let returned = 0;
    let discardedFiles = 0;
    if (await exists(record.path)) {
      for (const tab of plan.tabs) if (!kept.has(tab.terminalId)) closeTab(tab.terminalId);
      if (!(await this.waitUntilFree(record.path))) {
        // Las pestañas ya se cerraron: lo que queda es de otro programa.
        throw new WorktreeInUseError({ ...plan, tabs: [], inUse: true, holders: await this.holdersOf(record.path) });
      }

      // Una que git ya soltó no tiene notas que leer ni nada que preguntarle: queda borrar lo que dejó.
      if (!(await this.releasedByGit(record))) {
        const bases = new Map(record.copied.map((file) => [file.path, file.hash]));
        try {
          returned = (
            await returnNotes(record.mainRoot, record.path, plan.returning, bases, {
              loadBase: this.loadNoteBase,
              onWritten: (file, branch) => this.noteReturned(record.id, file, branch),
              notesAsked: record.notesAsked,
            })
          ).returned.length;
        } catch (error) {
          throw new WorktreeError(serverText('worktreeNotesFailed', { detail: error instanceof Error ? error.message : String(error) }));
        }

        // Después de las notas: una carpeta nueva puede tener adentro una nota que vuelve.
        if (plan.uncommittedCount > 0) discardedFiles = await this.discardNew(record, discardUntracked);

        const removed = await removeWorktree(record.mainRoot, record.path);
        // Si git la soltó sin terminar de borrarla, lo que quedó ya pasó sus controles: se borra abajo.
        if (removed.code !== 0 && !(await this.releasedByGit(record))) {
          throw new WorktreeError(serverText('worktreeGitFailed', { detail: gitFailureText(removed) }));
        }
      }
      await this.removeLeftovers(record);
    }

    // Dónde quedó, antes de borrarla: volver a abrir sus conversaciones la crea ahí (20-10-2026).
    const endCommit = await branchCommit(record.mainRoot, record.branch);
    const deletion = plan.deletesBranch ? await deleteBranch(record.mainRoot, record.branch, record.base) : null;
    const branchDeleted = deletion?.deleted === true;
    await this.deps.store.update(id, {
      removedAt: this.now(),
      endCommit: endCommit ?? record.endCommit,
      // El registro de git se borró con la rama: que no trajo nada se anota acá, como si hubiera salido de donde quedó.
      ...(plan.branchUnused && branchDeleted && endCommit !== null ? { startCommit: endCommit } : {}),
    });
    // Sus copias de origen ya no hacen falta: volver a abrirla copia las notas otra vez.
    await this.pruneNoteBases();
    this.changed();
    return {
      branchDeleted,
      // Por qué se queda una que creó la app (26-12-2026). Que el plan a la vista dijera otra cosa lo sabe el diálogo.
      branchKept: branchDeleted || !record.createdBranch ? null : branchKeptText(record.branch, deletion?.deleted === false ? deletion.detail : null),
      returned,
      discarded: discardConflicts ? plan.conflicts.length : 0,
      discardedFiles,
      conversations: 0,
    };
  }

  /** Los programas que tienen la carpeta, para el diálogo. Sin saberlo, ninguno: el diálogo dice lo de antes. */
  private async holdersOf(folder: string): Promise<WorktreeHolder[]> {
    try {
      return await (this.deps.folderHolders ?? folderHolders)(folder);
    } catch {
      return [];
    }
  }

  /** Espera, con tope, a que ningún proceso tenga la carpeta. */
  private async waitUntilFree(folder: string): Promise<boolean> {
    const deadline = this.now() + RELEASE_TIMEOUT_MS;
    for (;;) {
      if (!(await folderInUse(folder))) return true;
      if (this.now() > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, RELEASE_POLL_MS));
    }
  }

  /**
   * Lo que `git worktree remove` dejó: los enlaces de `node_modules` de pnpm
   * (medido: git no los borra). `fs.rm` no sigue enlaces (medido con Node
   * 22.14: el destino quedó intacto). Nunca la principal, ni algo que la
   * contenga, ni una carpeta que git todavía tenga registrada.
   */
  private async removeLeftovers(record: WorktreeRecord): Promise<void> {
    const folder = path.resolve(record.path);
    if (!(await exists(folder))) return this.removeEmptyParent(folder);
    if (isInside(folder, record.mainRoot) || path.dirname(folder) === folder) return;
    if ((await listWorktrees(record.mainRoot)).some((entry) => samePathShape(entry.path, folder))) return;
    await rm(folder, { recursive: true, maxRetries: 3 });
    await this.removeEmptyParent(folder);
  }

  /**
   * true si git ya soltó la rama sin terminar de borrar su carpeta
   * (23-10-2026). `worktree remove` borra después de sus controles y, si algo
   * no se deja borrar a mitad de camino, quita su registro igual (medido con git
   * 2.56: una ruta de más de 260 caracteres sin `core.longpaths`, o un nombre
   * terminado en punto). Lo que quedó ya pasó esos controles, y lo termina de
   * borrar la app. Sólo sin `.git` adentro, y si git contesta que no la tiene:
   * una carpeta con su `.git` puede tener trabajo aunque git ya no la conozca.
   */
  private async releasedByGit(record: WorktreeRecord): Promise<boolean> {
    if (!(await leftWithoutGit(record.path))) return false;
    const entries = await readWorktreeList(record.mainRoot);
    return entries !== null && !entries.some((entry) => samePathShape(entry.path, record.path));
  }

  /** Las ramas de la app que git soltó a medias (`releasedByGit`), como si git las listara. */
  private async releasedEntries(mainRoot: string, listed: readonly WorktreeEntry[]): Promise<WorktreeEntry[]> {
    const released: WorktreeEntry[] = [];
    for (const record of this.deps.store.list()) {
      if (record.removedAt !== null || !samePathShape(record.mainRoot, mainRoot)) continue;
      if (listed.some((entry) => samePathShape(entry.path, record.path)) || !(await leftWithoutGit(record.path))) continue;
      // `prunable`: no se le pregunta a git qué tiene sin commit.
      released.push({ path: path.resolve(record.path), branch: record.branch, isMain: false, bare: false, locked: false, prunable: true });
    }
    return released;
  }

  /** La carpeta `<proyecto>.worktrees`, sólo si quedó vacía. */
  private async removeEmptyParent(folder: string): Promise<void> {
    await rmdir(path.dirname(folder)).catch(() => undefined);
  }

  /**
   * Vuelve a abrir la rama de una sesión cuya carpeta se quitó: la saca otra
   * vez en la misma carpeta, copia de nuevo lo ignorado y reanuda la sesión. Si
   * la rama se borró, la crea otra vez en el commit donde quedó (20-10-2026):
   * quitar una rama integrada ya no deja sus conversaciones sin salida.
   */
  async reopen(agent: AgentId, sessionId: string): Promise<TerminalDescriptor> {
    const session = this.deps.findSession(agent, sessionId);
    if (session === null || session.cwd.length === 0) throw new WorktreeError(serverText('worktreeUnknown'));
    const record = this.removedRecordAbove(session.cwd);
    if (record === null || (await exists(record.path)) || !(await exists(record.mainRoot))) {
      throw new WorktreeError(serverText('worktreeUnknown'));
    }
    const branchExists = (await branchCommit(record.mainRoot, record.branch)) !== null;
    const recreateAt = branchExists ? null : record.endCommit;
    if (!branchExists && (recreateAt === null || !(await commitExists(record.mainRoot, recreateAt)))) {
      throw new WorktreeError(serverText('worktreeBranchMissing', { branch: record.branch }));
    }
    if ((await listWorktrees(record.mainRoot)).some((entry) => entry.branch === record.branch)) {
      throw new WorktreeError(serverText('worktreeBranchInUse', { branch: record.branch }));
    }

    const copy = await planCopy(record.mainRoot);
    await mkdir(path.dirname(record.path), { recursive: true });
    const added = await addWorktree(record.mainRoot, record.path, record.branch, recreateAt);
    if (added.code !== 0) throw new WorktreeError(serverText('worktreeGitFailed', { detail: gitFailureText(added) }));
    const { copied, copiedDirs } = await this.copyInto(record.mainRoot, record.path, copy, record.copyNotes);
    // Las notas se copiaron de nuevo: un pedido al agente de antes ya no vale.
    await this.deps.store.update(record.id, { copied, copiedDirs, removedAt: null, notesAsked: [] });
    this.changed();
    return this.deps.registry.open({ cwd: session.cwd, agent, resumeSessionId: sessionId, autoTrust: true });
  }

  /**
   * Hito 62. "Continuar en la carpeta principal" con la misma CLI, en la fila
   * de una conversación de una rama quitada: la retoma entera en la carpeta de
   * la base, en vez de un resumen. Sólo si la rama la creó la app en esta PC
   * (su registro es el que anota la vuelta) y la CLI sabe pasar una
   * conversación de carpeta; la que lo hace por su servidor (OpenCode), sólo
   * si esta versión sabe. Si no, null: sigue el resumen de siempre. La
   * conversación queda anotada como vuelta, y la barra la muestra allá.
   */
  async returnSession(agent: AgentId, sessionId: string): Promise<{ terminal: TerminalDescriptor; text: string } | null> {
    if (!(this.deps.movesConversations?.(agent) ?? false)) return null;
    const session = this.deps.findSession(agent, sessionId);
    if (session === null || session.cwd.length === 0) return null;
    const record = this.removedRecordAbove(session.cwd);
    if (record === null || (await exists(record.path))) return null;
    const to = await this.returnFolderOf(record);
    if (to === null) return null;
    const folder = await this.returnTarget(record, session.cwd, to.folder);
    const mover = this.deps.sessionMover?.(agent) ?? null;
    if (mover !== null) {
      const target = { cwd: session.cwd, sessionId };
      if (!(await mover.available(target).catch(() => false))) return null;
      try {
        await mover.move(target, folder);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new WorktreeError(serverText('continueReturnFailed', { cli: mover.label, detail }));
      }
    }
    await this.noteReturn(record.id, { agent, sessionId, to: folder, returnedAt: this.now() });
    this.changed();
    const integrated = await this.branchIntegrated(record);
    const terminal = await this.deps.registry.open({ cwd: folder, agent, resumeSessionId: sessionId });
    const text = returnedPrompt({ folder: to.folder, main: to.main, base: record.base }, { folder: record.path, branch: record.branch }, integrated);
    return { terminal, text };
  }

  /**
   * Las ramas que creó la app, cuya carpeta se quitó y que siguen en el repo
   * (20-10-2026): las que se quitaron sin integrar, aunque se integraran
   * después. Una por rama, la del registro quitado más nuevo, y ninguna que
   * esté sacada en alguna carpeta (se volvió a abrir, o la abrió otro).
   */
  async keptBranches(terminalId: TerminalId): Promise<WorktreeKeptBranch[]> {
    const descriptor = this.deps.registry.get(terminalId);
    if (descriptor === null || !(await exists(descriptor.cwd))) return [];
    const layout = await repoLayout(descriptor.cwd);
    if (layout === null || layout.mainRoot === null) return [];
    const mainRoot = layout.mainRoot;
    const candidates = this.keptRecords(mainRoot);
    if (candidates.length === 0) return [];
    const [tips, entries] = await Promise.all([branchTips(mainRoot), listWorktrees(mainRoot)]);
    const checkedOut = new Set(entries.map((entry) => entry.branch));
    const kept = candidates.filter((record) => tips.has(record.branch) && !checkedOut.has(record.branch));
    return Promise.all(
      kept.map(async (record) => ({
        id: record.id,
        branch: record.branch,
        base: record.base,
        ahead: tips.has(record.base) ? ((await aheadBehind(mainRoot, record.base, record.branch))?.ahead ?? null) : null,
      })),
    );
  }

  /** Los registros quitados de ramas que creó la app en ese repo: el más nuevo de cada rama. */
  private keptRecords(mainRoot: string): WorktreeRecord[] {
    const newest = new Map<string, WorktreeRecord>();
    for (const record of this.deps.store.list()) {
      if (record.removedAt === null || !record.createdBranch || !samePathShape(record.mainRoot, mainRoot)) continue;
      const seen = newest.get(record.branch);
      if (seen === undefined || (seen.removedAt ?? 0) < record.removedAt) newest.set(record.branch, record);
    }
    return [...newest.values()].sort((a, b) => a.branch.localeCompare(b.branch));
  }

  private keptRecordOrThrow(id: string): WorktreeRecord {
    const record = this.deps.store.get(id);
    if (record === null || record.removedAt === null || !record.createdBranch) throw new WorktreeError(serverText('worktreeUnknown'));
    return record;
  }

  /**
   * El plan de borrar una rama guardada. No cambia nada. Con commits que la base
   * no tiene, o sin base contra la cual mirarlo, no se borra desde la app (se
   * perderían), y tampoco una que está sacada.
   */
  async planDeleteBranch(id: string): Promise<WorktreeDeleteBranchPlan> {
    const record = this.keptRecordOrThrow(id);
    const [tips, entries] = await Promise.all([branchTips(record.mainRoot), listWorktrees(record.mainRoot)]);
    if (!tips.has(record.branch)) throw new WorktreeError(serverText('worktreeBranchMissing', { branch: record.branch }));
    const ahead = tips.has(record.base) ? ((await aheadBehind(record.mainRoot, record.base, record.branch))?.ahead ?? null) : null;
    const checkedOut = entries.some((entry) => entry.branch === record.branch);
    const blocker = checkedOut ? 'checked-out' : ahead !== 0 ? 'not-integrated' : null;
    // Con algo que lo impide no se borra nada: el comando es el de siempre, y de su copia no hay nada que decir.
    const [args, remoteCopy] =
      blocker === null
        ? await Promise.all([deleteBranchArgs(record.mainRoot, record.branch), this.remoteCopyFor(record)])
        : [['branch', '-d', record.branch], null];
    return {
      id: record.id,
      branch: record.branch,
      base: record.base,
      folder: record.mainRoot,
      command: displayCommand(args),
      ahead,
      blocker,
      remoteCopy,
    };
  }

  /**
   * Borra una rama guardada: rehace el plan y corre ese comando, nada más.
   * Anota dónde quedaba, como al quitar: sus conversaciones se siguen pudiendo
   * volver a abrir.
   */
  async deleteKeptBranch(id: string): Promise<{ branch: string }> {
    const plan = await this.planDeleteBranch(id);
    if (plan.blocker === 'checked-out') throw new WorktreeError(serverText('worktreeBranchInUse', { branch: plan.branch }));
    if (plan.blocker === 'not-integrated') throw new WorktreeError(serverText('worktreeBranchNotIntegrated', { branch: plan.branch }));
    const endCommit = await branchCommit(plan.folder, plan.branch);
    const deletion = await deleteBranch(plan.folder, plan.branch, plan.base);
    if (!deletion.deleted) throw new WorktreeError(branchKeptText(plan.branch, deletion.detail));
    if (endCommit !== null) await this.deps.store.update(id, { endCommit });
    this.changed();
    return { branch: plan.branch };
  }

  /**
   * El pedido de borrar la copia de una rama que ya se borró en esta PC
   * (26-12-2026). La app no se conecta a ningún servidor (§2.4): lo hace el
   * agente, después de comprobar que allá no se pierde nada. El texto queda en
   * el cuadro, sin mandar. `viewed` es la pestaña que mira el usuario.
   */
  async remoteCopyRequest(
    id: string,
    viewed: TerminalId | null,
  ): Promise<{ terminal: TerminalDescriptor; opened: boolean; text: string }> {
    const record = this.keptRecordOrThrow(id);
    const { mainRoot, branch, base } = record;
    const [copy, tip] = await Promise.all([remoteCopyOf(mainRoot, branch, base), branchCommit(mainRoot, branch)]);
    if (tip !== null) throw new WorktreeError(serverText('worktreeBranchExists', { branch }));
    if (copy === null || record.endCommit === null) throw new WorktreeError(serverText('worktreeBranchMissing', { branch }));
    const text = deleteRemoteCopyPrompt(branch, base, copy, record.endCommit);
    return { ...(await this.projectTarget(mainRoot, viewed)), text };
  }

  /**
   * La pestaña que recibe un pedido que no es de ninguna rama abierta: la que
   * mira el usuario, si es de un agente de este repo; si no, la más nueva de la
   * carpeta principal; y si no hay, una que se abre ahí. Nunca la de un revisor.
   */
  private async projectTarget(mainRoot: string, viewed: TerminalId | null): Promise<{ terminal: TerminalDescriptor; opened: boolean }> {
    const entries = await listWorktrees(mainRoot);
    const isAgent = (tab: TerminalDescriptor): boolean => tab.kind === 'agent' && tab.agent !== null && !tab.review;
    const shown = viewed === null ? null : this.deps.registry.get(viewed);
    if (shown !== null && isAgent(shown) && entries.some((entry) => isInside(entry.path, shown.cwd))) return { terminal: shown, opened: false };
    const inMain = new Set(this.tabsInWorktree(mainRoot, entries).map((tab) => tab.terminalId));
    const newest = this.deps.registry
      .list()
      .filter((tab) => inMain.has(tab.terminalId) && isAgent(tab))
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (newest !== undefined) return { terminal: newest, opened: false };
    return { terminal: await this.deps.registry.open({ cwd: mainRoot }), opened: true };
  }

  private removedRecordAbove(cwd: string): WorktreeRecord | null {
    let current = path.resolve(cwd);
    for (let depth = 0; depth < 24; depth += 1) {
      const record = this.deps.store.byPath(current);
      if (record !== null) return record.removedAt === null ? null : record;
      const parent = path.dirname(current);
      if (parent === current) return null;
      current = parent;
    }
    return null;
  }

  /**
   * El pedido para que el agente de la rama pase las notas que chocaron, y en
   * qué pestaña va: la de su autor (nunca la de un revisor, que no puede
   * editar), o la que se abre para eso (`authorTarget`). El texto queda en su
   * cuadro, sin mandar.
   *
   * Se anota cómo estaban esas notas en los dos lados (21-10-2026): cuando la
   * principal cambie y la rama no, el agente las juntó, y quitar la rama ya no
   * pregunta por ellas.
   */
  async notesRequest(id: string): Promise<{ terminal: TerminalDescriptor; opened: boolean; text: string }> {
    const record = this.recordOrThrow(id);
    const { conflicts } = await reviewNotes(record.mainRoot, record.path, record, this.loadNoteBase);
    if (conflicts.length === 0) throw new WorktreeError(serverText('worktreeNoConflicts'));
    const asked = await askedNotesNow(record.mainRoot, record.path, conflicts);
    const current = this.deps.store.get(record.id) ?? record;
    await this.deps.store.update(record.id, { notesAsked: withNoteRequests(current.notesAsked, asked) });
    const text = notesConflictPrompt(record.mainRoot, conflicts);
    return { ...(await this.authorTarget(record)), text };
  }

  /**
   * El pedido de commitear lo que la rama tiene sin commit, que no deja
   * quitarla (21-10-2026). Va al cuadro de su autor, sin mandar: puede haber
   * algo que el usuario prefiera descartar.
   */
  async commitRequest(id: string): Promise<AuthorRequest> {
    const record = await this.presentRecordOrThrow(id);
    const uncommitted = await uncommittedPaths(record.path);
    if (uncommitted === null) throw new WorktreeError(serverText('worktreeGitFailed', { detail: 'git status' }));
    if (uncommitted.length === 0) throw new WorktreeError(serverText('worktreeNothingToCommit'));
    const text = commitPrompt(uncommitted.slice(0, WORKTREE_PLAN_PATHS_MAX), uncommitted.length);
    const { terminal, opened } = await this.authorTarget(record);
    return { terminal, opened, text, pasted: [] };
  }

  // -------------------------------------------------------------------------
  // Hito 49: ver cambios
  // -------------------------------------------------------------------------

  /** "Ver cambios": los commits y los archivos de la rama contra su base. De sólo lectura. */
  async changes(id: string): Promise<WorktreeChanges> {
    const record = await this.presentRecordOrThrow(id);
    const tips = await branchTips(record.mainRoot);
    const [pair, commits, uncommitted] = await Promise.all([
      this.pairState(record.mainRoot, record.base, record.branch, tips),
      branchCommits(record.mainRoot, record.base, record.branch, WORKTREE_CHANGES_COMMITS_MAX),
      uncommittedPaths(record.path),
    ]);
    if (pair === null || pair.files === null || commits === null) {
      throw new WorktreeError(serverText('worktreeGitFailed', { detail: 'git diff' }));
    }
    return {
      id: record.id,
      branch: record.branch,
      base: record.base,
      commits,
      commitCount: pair.ahead,
      files: pair.files.slice(0, WORKTREE_CHANGES_FILES_MAX),
      fileCount: pair.files.length,
      uncommitted: uncommitted?.length ?? 0,
    };
  }

  /**
   * El diff de un archivo de la rama contra su base. El archivo tiene que ser
   * uno de los que cambió la rama: el cliente no nombra cualquier ruta (§2.4).
   */
  async changesDiff(id: string, file: string): Promise<GitDiff> {
    const record = await this.presentRecordOrThrow(id);
    const tips = await branchTips(record.mainRoot);
    const pair = await this.pairState(record.mainRoot, record.base, record.branch, tips);
    const entry = pair?.files?.find((candidate) => candidate.path === file) ?? null;
    if (entry === null) throw new WorktreeError(serverText('worktreeFileNotInBranch'));
    return branchFileDiff(record.mainRoot, record.base, record.branch, entry.path, entry.oldPath);
  }

  // -------------------------------------------------------------------------
  // Hito 49: la revisión de otro agente
  // -------------------------------------------------------------------------

  /** La pestaña de agente de la rama que no es de revisión: la más nueva. */
  private authorTab(record: WorktreeRecord): TerminalDescriptor | null {
    return (
      this.deps.registry
        .list()
        .filter((tab) => tab.kind === 'agent' && !tab.review && tab.agent !== null && isInside(record.path, tab.cwd))
        .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
    );
  }

  /**
   * La sesión más reciente de la rama que no es de revisión, de cualquier CLI.
   * Con `resumable`, sólo una que su CLI tiene: la que queda nada más en el
   * respaldo cae también en la rama (§13.17), y retomarla abriría un error.
   */
  private authorSession(record: WorktreeRecord, resumable = false): SessionSummary | null {
    const reviews = new Set(record.reviewSessions);
    if (record.review !== null && record.review.sessionId.length > 0) reviews.add(record.review.sessionId);
    for (const tab of this.deps.registry.list()) if (tab.review && tab.sessionId.length > 0) reviews.add(tab.sessionId);
    return (
      (this.deps.sessionsUnder?.(record.path) ?? [])
        .filter((session) => isAgentId(session.agent) && !reviews.has(session.sessionId) && (!resumable || session.storage !== 'vault'))
        .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null
    );
  }

  /** La CLI que trabajó en la rama: la de su pestaña o la de su última sesión. */
  private authorOf(record: WorktreeRecord): AgentId | null {
    const tab = this.authorTab(record);
    if (tab?.agent) return tab.agent;
    const session = this.authorSession(record);
    return session !== null && isAgentId(session.agent) ? session.agent : null;
  }

  private busy(terminalId: TerminalId): boolean {
    const activity = this.deps.registry.activityOf?.(terminalId) ?? null;
    return activity === 'busy' || activity === 'waiting';
  }

  /**
   * La pestaña que recibe un pedido para el autor de la rama: la que está
   * abierta ahí; si no hay, su sesión más reciente (que no sea de revisión),
   * reanudada; y si tampoco hay, una nueva en la carpeta de la rama.
   */
  private async authorTarget(record: WorktreeRecord): Promise<{ terminal: TerminalDescriptor; opened: boolean }> {
    const open = this.authorTab(record);
    if (open !== null) return { terminal: open, opened: false };
    const session = this.authorSession(record, true);
    if (session !== null && isAgentId(session.agent) && session.cwd.length > 0 && (await exists(session.cwd))) {
      const terminal = await this.deps.registry.open({ cwd: session.cwd, agent: session.agent, resumeSessionId: session.sessionId });
      return { terminal, opened: true };
    }
    return { terminal: await this.deps.registry.open({ cwd: record.path }), opened: true };
  }

  /** Lo que muestra el diálogo de pedir revisión. No abre nada. */
  async planReview(id: string): Promise<WorktreeReviewPlan> {
    const record = await this.presentRecordOrThrow(id);
    const [counts, uncommitted] = await Promise.all([
      aheadBehind(record.mainRoot, record.base, record.branch),
      uncommittedPaths(record.path),
    ]);
    const tab = this.authorTab(record);
    return {
      id: record.id,
      branch: record.branch,
      base: record.base,
      author: this.authorOf(record),
      prompt: reviewPrompt(record.branch, record.base),
      ahead: counts?.ahead ?? 0,
      uncommitted: uncommitted?.length ?? 0,
      branchBusy: tab !== null && this.busy(tab.terminalId),
    };
  }

  /**
   * Abre la pestaña del revisor en la carpeta de la rama, con esa CLI y en su
   * modo de sólo lectura si lo tiene, y anota la revisión: qué CLI, en qué
   * commits estaban la base y la rama, y su pestaña, que dice su conversación
   * cuando la CLI la descubre. Mandarle el pedido es del socket, como una
   * continuación (§6.18).
   */
  async requestReview(id: string, agent: AgentId): Promise<{ terminal: TerminalDescriptor; prompt: string }> {
    const record = await this.presentRecordOrThrow(id);
    const tips = await branchTips(record.mainRoot);
    const baseCommit = tips.get(record.base);
    const branchCommitNow = tips.get(record.branch);
    if (baseCommit === undefined) throw new WorktreeError(serverText('worktreeBaseMissing', { base: record.base }));
    if (branchCommitNow === undefined) throw new WorktreeError(serverText('worktreeBranchMissing', { branch: record.branch }));
    const [counts, uncommitted] = await Promise.all([
      aheadBehind(record.mainRoot, record.base, record.branch),
      uncommittedPaths(record.path),
    ]);
    if ((counts?.ahead ?? 0) === 0 && (uncommitted?.length ?? 0) === 0) {
      throw new WorktreeError(serverText('worktreeNothingToReview'));
    }

    // Sin etiqueta propia: la marca de revisión y la de la rama ya dicen qué es (§6.38).
    const terminal = await this.deps.registry.open({ cwd: record.path, agent, review: true });
    // Las conversaciones de revisión del registro de ahora: mientras se abría la pestaña pudo anotarse otra.
    const current = this.deps.store.get(record.id) ?? record;
    await this.deps.store.update(record.id, {
      review: {
        agent,
        sessionId: terminal.sessionId,
        terminalId: terminal.terminalId,
        baseCommit,
        branchCommit: branchCommitNow,
        requestedAt: this.now(),
      },
      reviewSessions: withReviewSession(current.reviewSessions, terminal.sessionId),
    });
    this.changed();
    return { terminal, prompt: reviewPrompt(record.branch, record.base) };
  }

  /**
   * La conversación del revisor. Una CLI que pone el id ella misma lo tiene
   * recién con el primer mensaje: se busca en su pestaña y se anota. Lo normal
   * es que ya esté anotada desde que la CLI la descubrió (`noteReviewSession`).
   */
  private async reviewSessionOf(record: WorktreeRecord): Promise<string> {
    const review = record.review;
    if (review === null) return '';
    if (review.sessionId.length > 0) return review.sessionId;
    const tab = this.deps.registry.get(review.terminalId);
    if (tab === null || tab.sessionId.length === 0 || tab.agent !== review.agent) return '';
    await this.noteSession(record.id, tab.terminalId, tab.agent, tab.sessionId);
    return tab.sessionId;
  }

  /**
   * Una pestaña descubrió su conversación (el `session` del registro). Si es
   * de revisión, se anota ya, y no cuando alguien mire Cambios: una pestaña que
   * se cierra antes dejaría la revisión sin respuesta para siempre, y su
   * conversación podría reanudarse como si fuera la del autor.
   */
  async noteReviewSession(terminalId: TerminalId): Promise<void> {
    const tab = this.deps.registry.get(terminalId);
    if (tab === null || !tab.review || tab.sessionId.length === 0) return;
    const record = this.deps.store.list().find((candidate) => candidate.removedAt === null && isInside(candidate.path, tab.cwd)) ?? null;
    if (record === null) return;
    await this.noteSession(record.id, terminalId, tab.agent, tab.sessionId);
    this.reviewActivity();
  }

  /**
   * Anota la conversación de una pestaña de revisión entre las de revisión
   * (nunca se reanudan como la del autor) y, si es la de la revisión de ahora,
   * en la revisión. Con el registro de este momento, no con uno leído antes de
   * un `await`: entre tanto pudo llegar otra revisión, que no se pisa.
   */
  private async noteSession(id: string, terminalId: TerminalId, agent: AgentId | null, sessionId: string): Promise<void> {
    const current = this.deps.store.get(id);
    if (current === null || sessionId.length === 0) return;
    const review = current.review;
    const pending = review !== null && review.terminalId === terminalId && review.agent === agent && review.sessionId.length === 0;
    if (!pending && current.reviewSessions.includes(sessionId)) return;
    await this.deps.store.update(id, {
      ...(pending && review !== null ? { review: { ...review, sessionId } } : {}),
      reviewSessions: withReviewSession(current.reviewSessions, sessionId),
    });
  }

  /** La pestaña del revisor, si sigue abierta: la que lo pidió, o una que reanudó su conversación. */
  private reviewTab(record: WorktreeRecord, sessionId: string): TerminalDescriptor | null {
    const review = record.review;
    if (review === null) return null;
    const tabs = this.deps.registry.list();
    return (
      tabs.find((tab) => tab.terminalId === review.terminalId) ??
      (sessionId.length > 0 ? tabs.find((tab) => tab.agent === review.agent && tab.sessionId === sessionId) : undefined) ??
      null
    );
  }

  /**
   * La última respuesta del revisor, entera, por el seguidor de su CLI. Se
   * recuerda mientras el índice diga que la conversación no cambió; con su
   * pestaña viva se vuelve a leer cada `ROWS_TTL_MS`, porque una CLI que
   * escribe con el archivo abierto no avisa en Windows (§10).
   */
  private readReply(record: WorktreeRecord, sessionId: string, force = false): Promise<string | null> {
    const review = record.review;
    const history = review === null ? null : (this.deps.history?.(review.agent) ?? null);
    if (review === null || history === null || history.wholeRead !== true || sessionId.length === 0) {
      return Promise.resolve(null);
    }
    const summary = this.deps.findSession(review.agent, sessionId);
    const tab = this.reviewTab(record, sessionId);
    const stamp = [
      summary === null ? '?' : `${summary.updatedAt}:${summary.sizeBytes}`,
      summary === null || (tab !== null && tab.alive) ? Math.floor(this.now() / ROWS_TTL_MS) : '',
    ].join('|');
    const key = `${review.agent}\0${sessionId}`;
    const cached = this.replies.get(key);
    if (!force && cached !== undefined && cached.stamp === stamp) return cached.text;
    const target = { cwd: summary !== null && summary.cwd.length > 0 ? summary.cwd : record.path, sessionId };
    const text = (async (): Promise<string | null> => {
      const follower = history.follow(target, { limits: REPLY_LIMITS, maxEvents: REPLY_EVENTS });
      await drainFollower(follower);
      if (follower.getState() !== 'live') return null;
      return lastReplyText(follower.getTail(REPLY_EVENTS).events);
    })().catch(() => null);
    // La más nueva al final: con el tope, se olvida la que hace más que no se lee.
    this.replies.delete(key);
    this.replies.set(key, { stamp, text });
    while (this.replies.size > REPLY_CACHE_MAX) {
      const oldest = this.replies.keys().next().value;
      if (oldest === undefined) break;
      this.replies.delete(oldest);
    }
    return text;
  }

  /**
   * Cómo está la última revisión: trabajando, sin respuesta todavía o
   * contestada, con su veredicto, y si la rama o la base se movieron después.
   */
  private async reviewSummary(record: WorktreeRecord, tips: ReadonlyMap<string, string>): Promise<WorktreeReviewSummary | null> {
    const review = record.review;
    if (review === null) return null;
    const sessionId = await this.reviewSessionOf(record);
    const tab = this.reviewTab(record, sessionId);
    const activity = tab === null ? null : (this.deps.registry.activityOf?.(tab.terminalId) ?? null);
    const reply = await this.readReply(record, sessionId);
    const verdict = reply === null ? null : readVerdict(reply);
    const state =
      activity === 'busy' || activity === 'waiting'
        ? 'working'
        : reply === null ||
            // Una CLI que no dice si trabaja (Codex): sin veredicto y con la pestaña viva, no se sabe si terminó.
            (verdict === 'none' && tab !== null && tab.alive && activity === 'unknown')
          ? 'pending'
          : 'done';
    return {
      agent: review.agent,
      state,
      verdict: state === 'done' ? (verdict ?? 'none') : null,
      stale: tips.get(record.base) !== review.baseCommit || tips.get(record.branch) !== review.branchCommit,
      requestedAt: review.requestedAt,
      terminalId: tab?.terminalId ?? null,
    };
  }

  /**
   * "Mandar a la rama": la respuesta del revisor, como ficha de texto pegado,
   * con el pedido de arreglar lo que comparta, en el cuadro de la pestaña de la
   * rama. Nunca se manda sola (decisión 5): ahí se edita código.
   */
  async sendReview(id: string): Promise<AuthorRequest> {
    const record = await this.presentRecordOrThrow(id);
    if (record.review === null) throw new WorktreeError(serverText('worktreeNoReview'));
    const sessionId = await this.reviewSessionOf(record);
    const reply = sessionId.length === 0 ? null : await this.readReply(this.recordOrThrow(id), sessionId, true);
    if (reply === null || reply.trim().length === 0) throw new WorktreeError(serverText('worktreeReviewUnread'));
    const { terminal, opened } = await this.authorTarget(record);
    return { terminal, opened, text: sendBackPrompt(), pasted: [reply] };
  }

  /**
   * "Ponerse al día": el pedido de traer la base, para el cuadro de la pestaña
   * de la rama. El rebase lo hace su agente (decisión 2).
   */
  async catchUp(id: string): Promise<AuthorRequest> {
    const record = await this.presentRecordOrThrow(id);
    const tips = await branchTips(record.mainRoot);
    const [pair, uncommitted] = await Promise.all([
      this.pairState(record.mainRoot, record.base, record.branch, tips),
      uncommittedPaths(record.path),
    ]);
    if (pair === null || pair.behind === 0) throw new WorktreeError(serverText('worktreeUpToDate', { base: record.base }));
    const conflicts = pair.merge !== null && !pair.merge.clean ? pair.merge.files.slice(0, WORKTREE_ROW_FILES_MAX) : [];
    const text = catchUpPrompt(record.base, conflicts, uncommitted?.length ?? 0);
    const { terminal, opened } = await this.authorTarget(record);
    return { terminal, opened, text, pasted: [] };
  }

  // -------------------------------------------------------------------------
  // Hito 49: integrar
  // -------------------------------------------------------------------------

  private async integratePlanFor(record: WorktreeRecord): Promise<{ plan: WorktreeIntegratePlan; target: string }> {
    const mainRoot = record.mainRoot;
    const [entries, { heads: tips, upstreams }] = await Promise.all([listWorktrees(mainRoot), refTips(mainRoot)]);
    const pair = await this.pairState(mainRoot, record.base, record.branch, tips);
    if (pair === null || pair.files === null) throw new WorktreeError(serverText('worktreeGitFailed', { detail: 'git rev-list' }));
    const files = pair.files;
    const published = await this.publishedIn(mainRoot, record.base, record.branch, pair, tips, upstreams);
    const baseEntry = entries.find((entry) => !entry.bare && !entry.prunable && entry.branch === record.base) ?? null;
    // El nombre de la rama, como lo resuelve git donde va a correr: con una etiqueta o un stash del mismo nombre, la ref entera.
    const [baseChanges, branchChanges, target] = await Promise.all([
      baseEntry === null ? Promise.resolve([]) : uncommittedPaths(baseEntry.path),
      (await exists(record.path)) ? uncommittedPaths(record.path) : Promise.resolve([]),
      baseEntry === null ? Promise.resolve(`refs/heads/${record.branch}`) : mergeTarget(baseEntry.path, record.branch),
    ]);
    const localConflicts = pathsTouching(baseChanges ?? [], files);
    // Las notas viajan con los commits sólo a la carpeta principal: es adonde vuelven siempre (21-10-2026).
    const notes: WorktreeNotesPreview | null =
      baseEntry?.isMain === true && (await exists(record.path))
        ? await reviewNotes(mainRoot, record.path, record, this.loadNoteBase)
        : null;
    const blocker =
      pair.ahead === 0
        ? 'nothing'
        : pair.behind > 0
          ? 'behind'
          : baseEntry === null
            ? 'no-base-folder'
            : localConflicts.length > 0
              ? 'local-changes'
              : null;
    const plan: WorktreeIntegratePlan = {
      id: record.id,
      branch: record.branch,
      base: record.base,
      baseFolder: baseEntry?.path ?? null,
      command: blocker === null ? displayCommand(fastForwardArgs(target)) : null,
      branchCommit: tips.get(record.branch) ?? null,
      ahead: pair.ahead,
      behind: pair.behind,
      published,
      files: files.map((file) => file.path).slice(0, WORKTREE_PLAN_PATHS_MAX),
      fileCount: files.length,
      review: record.review === null ? null : await this.reviewSummary(record, tips),
      tabs: baseEntry === null ? [] : this.tabsInWorktree(baseEntry.path, entries),
      localConflicts: localConflicts.slice(0, WORKTREE_PLAN_PATHS_MAX),
      branchUncommitted: branchChanges?.length ?? 0,
      blocker,
      notes: notes !== null && (notes.returning.length > 0 || notes.conflicts.length > 0 || notes.resolved.length > 0) ? notes : null,
    };
    return { plan, target };
  }

  /** El plan de integrar la rama en su base. No cambia nada. */
  async planIntegrate(id: string): Promise<WorktreeIntegratePlan> {
    return (await this.integratePlanFor(this.recordOrThrow(id))).plan;
  }

  /**
   * Integra: rehace el plan y, si nada lo impide, corre `git merge --ff-only`
   * en la carpeta de la base, y si esa carpeta es la principal, le pasa las
   * notas de la rama (21-10-2026). Nada más: quitar la rama aparte es otro
   * paso, con su propio diálogo. `branchCommit` es la punta que mostró el
   * plan: si la rama avanzó desde entonces, entraría algo que el usuario no
   * vio, y no se integra nada.
   */
  async integrate(id: string, branchCommit?: string): Promise<WorktreeIntegrateOutcome> {
    const record = this.recordOrThrow(id);
    const { plan, target } = await this.integratePlanFor(record);
    if (branchCommit !== undefined && plan.branchCommit !== branchCommit) {
      throw new WorktreeError(serverText('worktreeBranchMoved', { branch: record.branch }));
    }
    switch (plan.blocker) {
      case 'nothing':
        throw new WorktreeError(serverText('worktreeNothingToIntegrate'));
      case 'behind':
        throw new WorktreeError(serverText('worktreeBaseAdvanced', { base: record.base }));
      case 'no-base-folder':
        throw new WorktreeError(serverText('worktreeBaseNotOpen', { base: record.base }));
      case 'local-changes':
        throw new WorktreeError(serverText('worktreeLocalChanges', { count: plan.localConflicts.length }));
      case null:
        break;
    }
    if (plan.baseFolder === null) throw new WorktreeError(serverText('worktreeBaseNotOpen', { base: record.base }));
    const merged = await fastForward(plan.baseFolder, target);
    if (merged.code !== 0) throw new WorktreeError(serverText('worktreeGitFailed', { detail: gitFailureText(merged) }));
    const notes = plan.notes === null ? null : await this.syncNotes(record, plan.notes);
    this.changed();
    return { commits: plan.ahead, base: record.base, ...(notes !== null ? { notes } : {}) };
  }

  /**
   * Pasa a la carpeta principal las notas de la rama, después de integrar. Las
   * que no se pueden juntar se quedan en la rama: los commits ya entraron, y al
   * quitarla se pregunta qué hacer con ellas. Las que juntó el agente de la
   * rama no se tocan, pero su versión de la rama pasa a ser el origen: lo que
   * cambie después se junta sobre lo que el agente ya pasó.
   */
  private async syncNotes(record: WorktreeRecord, preview: WorktreeNotesPreview): Promise<{ returned: number; stayed: string[] }> {
    const bases = new Map(record.copied.map((file) => [file.path, file.hash]));
    const result = await returnNotes(record.mainRoot, record.path, preview.returning, bases, {
      loadBase: this.loadNoteBase,
      onConflict: 'skip',
      onWritten: (file, branch) => this.noteReturned(record.id, file, branch),
      notesAsked: record.notesAsked,
    });
    for (const [file, branch] of await notesIn(record.path, preview.resolved)) await this.noteReturned(record.id, file, branch);
    if (result.returned.length > 0 || preview.resolved.length > 0) await this.pruneNoteBases();
    return { returned: result.returned.length, stayed: [...preview.conflicts, ...result.conflicts].sort() };
  }

  /**
   * Una nota que acaba de volver a la principal: la versión de la rama pasa a
   * ser su origen (la huella en el registro y su copia), y la próxima vez se
   * compara contra eso. Así no vuelve dos veces, y lo que la rama cambie
   * después se junta sobre lo que ya viajó.
   */
  private async noteReturned(id: string, file: string, branch: Buffer): Promise<void> {
    await this.noteBases.save(file, branch).catch(() => undefined);
    const current = this.deps.store.get(id);
    if (current === null) return;
    const hash = hashOf(branch);
    const copied = current.copied.some((entry) => entry.path === file)
      ? current.copied.map((entry) => (entry.path === file ? { path: file, hash } : entry))
      : [...current.copied, { path: file, hash }];
    await this.deps.store.update(id, { copied });
  }

  /**
   * Una pestaña de revisión cambió de estado o escribió algo: las filas de
   * Cambios vuelven a preguntar, como mucho una vez por segundo. Sólo las
   * filas (`rows`): la barra y las pestañas no cambian por eso.
   */
  reviewActivity(): void {
    if (this.activityTimer !== null) return;
    this.activityTimer = setTimeout(() => {
      this.activityTimer = null;
      this.forgetRows();
      this.emit('rows');
    }, REVIEW_ACTIVITY_DELAY_MS);
    this.activityTimer.unref?.();
  }

  /**
   * Cambió lo que dicen las otras PCs de sus ramas (30-11-2026, §13.17): la
   * barra, los `+` y las filas de Cambios vuelven a mirar, como con una de acá.
   */
  peersChanged(): void {
    this.changed();
  }

  private changed(): void {
    this.forgetRows();
    this.emit('changed');
  }

  private forgetRows(): void {
    this.rowsGeneration += 1;
    this.rowsCache.clear();
  }
}
