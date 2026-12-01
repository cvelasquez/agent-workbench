/**
 * El escritor de la copia propia: pasadas, calma y pasada en seco (hito 28, §7).
 *
 * Una **pasada** recorre las sesiones que la barra lista y no estan archivadas,
 * de todas las CLIs registradas (D5), y deja en la copia las que cambiaron y ya
 * llevan un minuto en calma. Despues copia la memoria de cada proyecto. Una
 * **pasada en seco** hace el mismo camino hasta armar el archivo, sin calma, sin
 * huella, sin reusar imagenes y sin escribir nada: es lo que el usuario mira
 * antes de encender la copia (D6).
 *
 * Lo que decide cada paso, en el orden en que se decide:
 *
 *  0. **Archivada**: no se copia. Se mira al armar la pasada, otra vez al
 *     empezar cada sesion y justo antes de escribirla: una pasada larga dura
 *     minutos y archivar mientras corre no puede dejarla escribirse igual (D5).
 *  1. **Sin cambios en el indice desde la pasada anterior de este proceso**
 *     (mismo `updatedAt` y tamano del resumen, y la cabecera que tiene el
 *     catalogo es la que dejo esa pasada): no se toca el disco. No alcanza con
 *     que haya una cabecera: mudar a una carpeta con una copia vieja de la
 *     sesion la deja ahi con otra huella.
 *  2. La fuente no declara `wholeRead`: no se lee (C7). Cuenta como
 *     `unsupported`.
 *  3. La copia en disco es de un formato que no se conoce: no se pisa (D15).
 *  4. La huella de la cabecera (`mtimeMs`, `sizeBytes` y `writerRevision`) es la
 *     del origen: al dia.
 *  5. El origen cambio hace menos de `CALM_MS`: pendiente, y un temporizador a
 *     la hora en que se calma. Regenerar una sesion de 20 MB en cada turno es
 *     justo lo que no hay que hacer.
 *  6. Se lee entera por el seguidor de su adaptador (`readWholeSession`). Un
 *     origen que no aparece es un fallo con motivo, no una sesion vacia (C6).
 *  7. Las imagenes que ya estaban en la copia anterior, con la misma clave
 *     `eventId|source|index`, el mismo `mediaType` y el asset en disco, **se
 *     reusan sin leerlas** (C5): en Claude Code cada `readImage` recorre el
 *     archivo entero.
 *  8. Se escribe por temporal y se relee la cabecera en el catalogo.
 *
 * Una sesion que falla cuenta, se loguea y **no corta la pasada**. Un disco
 * lleno si la corta: seguir solo dejaria mas temporales.
 *
 * **Las notas sueltas salen aparte de la pasada** (`publishNotes`, §13.16): una
 * pasada espera a que la barra este quieta, y con un agente trabajando eso puede
 * ser mucho rato.
 *
 * **Al cerrar la app sale lo que esperaba su calma** (`flushLists` y
 * `flushSessions`): sin eso, lo ultimo de cada conversacion y la ultima nota se
 * quedaban en esta PC hasta volver a abrirla.
 *
 * El escritor no conoce el socket ni el dialogo: expone su estado
 * (`snapshot`) y avisa cuando cambia (`onChange`). Quien lo usa decide cuando
 * pedir una pasada y como mostrarla.
 */

import { readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  SESSION_AGENT_IDS,
  isVaultSessionId,
  serverText,
  type ServerText,
  type AgentId,
  type ProjectSummary,
  type VaultAgentMeasure,
  type VaultHeader,
  type VaultImageRef,
  type VaultMeasurement,
} from '@agent-workbench/shared';
import type { HistoryItem, HistorySource } from '../agents/adapter.js';
import type { AgentRegistry } from '../agents/registry.js';
import type { EventLimits } from '../agents/transport-limits.js';
import type { IndexedSession } from '../session-index.js';
import type { AppSettings } from '../settings-store.js';
import type { PeerWorktree } from '../worktrees/peers.js';
import type { VaultCatalog } from './catalog.js';
import { copyProjectMemory, measureProjectMemory } from './memory-copy.js';
import { copyNotes, type NotesCopyNote, type NotesCopyResult, type NotesCopySource, type NotesStamper } from './notes-copy.js';
import { assetFile, notesRoot, sessionsRoot, worktreesRoot } from './paths.js';
import { readWholeSession } from './read-session.js';
import { imageKey, serializeSession, type SerializedSession, type VaultImageInput } from './serialize.js';
import { copyWorktrees } from './worktrees-copy.js';
import { DEFAULT_WRITE_DEPS, writeSessionFile, type VaultWriteDeps } from './write.js';

/**
 * Sube a mano cuando cambia lo que un adaptador entrega (un mapeo nuevo): la
 * pasada siguiente recopia todo lo nativo, e invalida las imagenes reusables.
 *
 * 2 (06-10-2026): las notas para el usuario que Claude Code guarda en el bloque
 * de razonamiento (§4.9). Sin recopiar, las copias de las sesiones ya
 * terminadas se quedaban sin ellas, y cuando la CLI borra el original se
 * perdian para siempre.
 *
 * No sube por un mapeo que solo **quita** ruido —el aviso de tarea, o las
 * etiquetas `<pasted_content>` de lo pegado (13-10-2026)—: la copia vieja tiene
 * todo lo que se dijo, con algo de mas, y recopiar el historial entero de cada
 * usuario por dos lineas no lo vale.
 */
export const VAULT_WRITER_REVISION = 2;
/** Cuanto tiene que llevar quieta una sesion para copiarla. */
export const CALM_MS = 60_000;
/**
 * Cuanto tienen que llevar quietas las notas para publicarse. Es poco a
 * proposito: son pocos KB, y quien apaga la laptop despues de anotar algo no
 * espera un minuto (§13.16).
 */
export const NOTES_CALM_MS = 5_000;
/** Si publicar las notas falla (un disco lleno, el sincronizador con el archivo tomado), cuando se reintenta. */
export const NOTES_RETRY_MS = 30_000;
/** Al cerrar: hasta cuando atras se mira una sesion que no esta en una pestana, y cuantas. */
export const FLUSH_RECENT_MS = 10 * 60_000;
export const FLUSH_MAX_SESSIONS = 40;
/** Los pedidos de pasada se juntan: corre a los 5 s del ultimo. */
export const PASS_DEBOUNCE_MS = 5_000;
/** Un temporal propio mas viejo que esto quedo de un proceso que murio: se borra. */
export const TEMP_MAX_AGE_MS = 60 * 60 * 1000;
/** Motivo de un fallo cuando el origen no se encontro (C6). Los motivos van como clave (§6.23). */
export const ORIGIN_NOT_FOUND: ServerText = serverText('vaultReasonOriginMissing');
/** Motivo cuando en la copia ya hay una version de la sesion de un formato mas nuevo (D15). */
export const FOREIGN_FORMAT: ServerText = serverText('vaultReasonNewerFormat');
/** Motivo de un id que no puede ser un nombre de archivo. */
export const UNSAFE_SESSION_ID: ServerText = serverText('vaultReasonUnsafeId');

const PROGRESS_EVERY = 10;
const MAX_FAILURE_REASONS = 5;
/** `<nombre>.<pid>.<aleatorio de 12 hex>.tmp`: la forma de `temporaryPathFor`. Nada mas se borra. */
const OWN_TEMP_FILE = /\.\d+\.[0-9a-f]{12}\.tmp$/;

/** Algo en curso no deja empezar otra cosa. El servicio lo pasa al usuario como `VaultError`. */
export class VaultBusyError extends Error {
  constructor(readonly activity: VaultActivity) {
    super(`The local copy is busy (${activity}).`);
    this.name = 'VaultBusyError';
  }
}

export type VaultActivity = 'idle' | 'measuring' | 'writing' | 'moving';

/** Lo que el escritor necesita del indice (`session-index.ts`). */
export interface VaultWriterIndex {
  nativeSessions(): readonly IndexedSession[];
  getProjects(): readonly ProjectSummary[];
}

/** Temporizadores inyectables: el chequeo prueba la calma con un reloj de mentira. */
export interface VaultWriterTimers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const REAL_TIMERS: VaultWriterTimers = {
  set: (run, ms) => {
    const handle = setTimeout(run, ms);
    // Un temporizador de la copia no mantiene vivo al proceso: al apagar, lo pendiente se copia en el proximo arranque.
    handle.unref();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export interface VaultWriterOptions {
  index: VaultWriterIndex;
  agents: Pick<AgentRegistry, 'adapter' | 'get'>;
  /** Las archivadas no se copian (D5). */
  archived: { has(sessionId: string): boolean };
  settings: { get(): Readonly<AppSettings> };
  /** Donde se escribe es la carpeta que tiene cargada: lo que se compara y lo que se escribe no pueden ser dos carpetas. */
  catalog: VaultCatalog;
  platform: string;
  now?: () => number;
  timers?: VaultWriterTimers;
  writeDeps?: VaultWriteDeps;
  /** Solo para el chequeo: por defecto, `VAULT_WRITER_REVISION`. */
  writerRevision?: number;
  log?: Pick<Console, 'warn'>;
}

/** Lo que paso en una pasada. Para logs y para el chequeo. */
export interface VaultPassReport {
  startedAt: number;
  durationMs: number;
  written: number;
  upToDate: number;
  /** Sin cambios en el indice desde la pasada anterior: no se miro el disco. */
  unchanged: number;
  pending: number;
  skippedArchived: number;
  skippedEmpty: number;
  unsupported: number;
  failed: number;
  failureReasons: ServerText[];
  memoryFiles: number;
  memoryBytes: number;
  /** Hito 59: se reescribio la lista de notas de esta PC. */
  notesWritten: boolean;
  /** Hito 59: imagenes y archivos de notas que hubo que escribir. */
  notesAssets: number;
  /** Hito 59: las notas cambiaron recien y esperan su calma. */
  notesPending: boolean;
  /** §13.17: se reescribio la lista de ramas de esta PC. */
  worktreesWritten: boolean;
  /** El motivo si la pasada se corto (disco lleno). */
  aborted: string | null;
}

/** §13.17: las ramas aparte de esta PC y la carpeta donde va su lista en el respaldo. */
export interface VaultWorktreesTarget {
  list(): readonly PeerWorktree[];
  sourceId: string;
  host: string;
}

/** Hito 59: las notas de esta PC y la carpeta donde van en el respaldo. */
export interface VaultNotesTarget {
  source: NotesCopySource;
  sourceId: string;
  host: string;
  /** Que ediciones incluye cada nota (§13.16). */
  stamper?: NotesStamper;
}

/** Lo que salio al cerrar la app. */
export interface VaultFlushReport {
  written: number;
  /** Las que no llegaron: se acabo el tiempo. Se copian en el proximo arranque. */
  skipped: number;
  failed: number;
}

export interface VaultWriterSnapshot {
  activity: VaultActivity;
  progress: { done: number; total: number } | null;
  lastPassAt: number | null;
  /** Sesiones cambiadas que esperan su minuto de calma. */
  pending: number;
  /** Vive en memoria hasta que el servidor se apaga. */
  measurement: VaultMeasurement | null;
  lastError: ServerText | null;
  lastPass: VaultPassReport | null;
}

interface Candidate {
  session: IndexedSession;
  history: HistorySource;
}

type ReadOutcome =
  | { kind: 'not-found' }
  | { kind: 'empty' }
  | { kind: 'ok'; serialized: SerializedSession };

type PassOutcome =
  | { kind: 'unchanged' }
  | { kind: 'archived' }
  | { kind: 'unsupported' }
  | { kind: 'not-found' }
  | { kind: 'foreign' }
  | { kind: 'unsafe' }
  | { kind: 'up-to-date' }
  | { kind: 'pending'; due: number }
  | { kind: 'empty' }
  | { kind: 'written' };

interface SeenSession {
  updatedAt: number;
  sizeBytes: number;
  /**
   * La huella del origen con la que quedo la copia despues de esa vuelta, o
   * null si no habia nada que copiar. Se compara con la cabecera que tiene el
   * catalogo, no alcanza con que haya una: despues de mudar a una carpeta que ya
   * tenia una copia vieja de la sesion, o de un ⟳ que relee una version vieja,
   * la cabecera existe y no es la que se escribio.
   */
  copiedFrom: Pick<HistoryItem, 'mtimeMs' | 'sizeBytes'> | null;
}

const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNoSpace(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOSPC';
}

function addReason(reasons: ServerText[], reason: ServerText): void {
  const same = JSON.stringify(reason);
  if (reasons.length < MAX_FAILURE_REASONS && !reasons.some((known) => JSON.stringify(known) === same)) reasons.push(reason);
}

function emptyMeasure(agent: AgentId): VaultAgentMeasure {
  return {
    agent,
    sessions: 0,
    eventBytes: 0,
    images: 0,
    imageBytes: 0,
    skippedArchived: 0,
    skippedEmpty: 0,
    unsupported: 0,
    failed: 0,
    failureReasons: [],
  };
}


/** Los topes de la copia (D4): texto y entrada enteros, resultados hasta el ajuste. */
export function vaultEventLimits(toolResultMaxChars: number): EventLimits {
  return {
    textMaxChars: Number.POSITIVE_INFINITY,
    toolInputMaxChars: Number.POSITIVE_INFINITY,
    toolResultMaxChars,
  };
}

/**
 * true si la copia de una sesion esta al dia con su origen: cabecera nativa con
 * la fecha y el tamano del item y la revision del escritor (§7.2, paso 3). Lo
 * usan la pasada y la exportacion, que lee de la copia solo si esto da true.
 */
export function copyMatchesOrigin(
  header: VaultHeader | null,
  item: Pick<HistoryItem, 'mtimeMs' | 'sizeBytes'>,
  revision: number,
): boolean {
  return (
    header !== null &&
    header.source.kind === 'native' &&
    header.source.mtimeMs === item.mtimeMs &&
    header.source.sizeBytes === item.sizeBytes &&
    header.source.writerRevision === revision
  );
}

export class VaultWriter {
  private activity: VaultActivity = 'idle';
  private progress: { done: number; total: number } | null = null;
  private lastPassAt: number | null = null;
  private pending = 0;
  private measurement: VaultMeasurement | null = null;
  private lastError: ServerText | null = null;
  private lastPass: VaultPassReport | null = null;

  private passQueued = false;
  private debounceTimer: unknown = null;
  private calmTimer: unknown = null;
  private lastSweepAt: number | null = null;
  private disposed = false;

  private readonly seen = new Map<string, SeenSession>();
  private readonly warnedForeign = new Set<string>();
  private readonly listeners = new Set<() => void>();

  /** Hito 59: las notas que se copian, si el servidor las engancho. */
  private notesTarget: VaultNotesTarget | null = null;
  /** Cuando cambiaron por ultima vez; 0 si no cambiaron en este proceso. */
  private notesChangedAt = 0;
  /** Hay algo de las notas sin publicar. Al arrancar y al mudar la carpeta si: se compara con la copia en disco. */
  private notesDirty = true;
  private notesTimer: unknown = null;
  /** Las publicaciones van en fila: dos a la vez leerian y escribirian la misma lista. */
  private notesRun: Promise<void> = Promise.resolve();
  /** Las notas como quedaron publicadas, o null si hay algo sin publicar. */
  private published: readonly NotesCopyNote[] | null = null;
  private readonly publishedListeners = new Set<() => void>();
  /** El aviso de que las notas no se pudieron publicar, mientras sea el ultimo. */
  private notesError: ServerText | null = null;

  /** La pasada en curso, para esperarla al cerrar, y si ya se esta cerrando: no empieza otra sesion. */
  private passRun: Promise<unknown> = Promise.resolve();
  private closing = false;

  /** §13.17: las ramas que se publican, si el servidor las engancho. */
  private worktreesTarget: VaultWorktreesTarget | null = null;
  /** La pasada tiene que mirar la lista. Al arrancar y al mudar la carpeta si: se compara con la que este escrita. */
  private worktreesDirty = true;

  private readonly now: () => number;
  private readonly timers: VaultWriterTimers;
  private readonly writeDeps: VaultWriteDeps;
  private readonly revision: number;
  private readonly log: Pick<Console, 'warn'>;

  constructor(private readonly options: VaultWriterOptions) {
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? REAL_TIMERS;
    this.writeDeps = options.writeDeps ?? DEFAULT_WRITE_DEPS;
    this.revision = options.writerRevision ?? VAULT_WRITER_REVISION;
    this.log = options.log ?? console;
  }

  snapshot(): VaultWriterSnapshot {
    return {
      activity: this.activity,
      progress: this.progress === null ? null : { ...this.progress },
      lastPassAt: this.lastPassAt,
      pending: this.pending,
      measurement: this.measurement,
      lastError: this.lastError,
      lastPass: this.lastPass,
    };
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Pide una pasada. Se juntan: corre a los `PASS_DEBOUNCE_MS` del ultimo
   * pedido. Con algo en curso queda anotada y corre una sola vez al terminar.
   * Con la copia apagada no hace nada.
   */
  requestPass(): void {
    if (this.disposed || this.closing || !this.options.settings.get().vault.enabled) return;
    if (this.activity !== 'idle') {
      this.passQueued = true;
      return;
    }
    if (this.debounceTimer !== null) this.timers.clear(this.debounceTimer);
    this.debounceTimer = this.timers.set(() => {
      this.debounceTimer = null;
      void this.pass();
    }, PASS_DEBOUNCE_MS);
  }

  /**
   * Una pasada ya. null si no corrio: la copia esta apagada, no hay carpeta
   * cargada, o hay algo en curso (entonces queda anotada).
   */
  async pass(): Promise<VaultPassReport | null> {
    if (this.disposed || this.closing || !this.options.settings.get().vault.enabled) return null;
    if (this.activity !== 'idle') {
      this.passQueued = true;
      return null;
    }
    const dir = this.options.catalog.getDir();
    if (dir === null) {
      this.lastError = serverText('vaultNotLoaded');
      this.emit();
      return null;
    }

    // Esta pasada cubre lo que esperaban los dos temporizadores.
    this.clearTimers();
    this.activity = 'writing';
    this.emit();
    try {
      const run = this.runPass(dir);
      this.passRun = run.catch(() => undefined);
      const report = await run;
      this.lastPass = report;
      return report;
    } finally {
      this.finishExclusive();
    }
  }

  /**
   * La pasada en seco: cuanto ocuparia la copia, por CLI, sin escribir nada
   * —tampoco `vault.json` ni la carpeta—. Lanza `VaultBusyError` con algo en
   * curso. Funciona con la copia apagada: es lo que se mira antes de encenderla.
   */
  async measure(): Promise<VaultMeasurement> {
    if (this.activity !== 'idle') throw new VaultBusyError(this.activity);
    this.activity = 'measuring';
    this.emit();
    try {
      this.measurement = await this.runMeasure();
      return this.measurement;
    } finally {
      this.finishExclusive();
    }
  }

  /**
   * Algo que no puede correr a la vez que una pasada ni que una medicion (la
   * mudanza de carpeta). Lanza `VaultBusyError` si ya hay algo en curso.
   */
  async exclusive<T>(activity: 'moving', run: () => Promise<T>): Promise<T> {
    if (this.activity !== 'idle') throw new VaultBusyError(this.activity);
    this.activity = activity;
    this.emit();
    try {
      // Una publicacion de las notas que ya empezo termina en la carpeta que tenia.
      await this.notesRun;
      return await run();
    } finally {
      this.finishExclusive();
    }
  }

  /** Hito 59: engancha las notas de esta PC. Sin esto no se publican. */
  attachNotes(target: VaultNotesTarget): void {
    this.notesTarget = target;
    this.notesDirty = true;
    this.published = null;
  }

  /** Las notas cambiaron: salen cuando lleven `NOTES_CALM_MS` quietas. */
  notesChanged(at: number = this.now()): void {
    this.notesChangedAt = at;
    this.notesDirty = true;
    this.published = null;
    this.scheduleNotes(NOTES_CALM_MS);
  }

  /** Que la publicacion siguiente mire las notas sin esperar la calma: se volvio a marcar la casilla, o se mudo la carpeta. */
  markNotesDirty(): void {
    this.notesChangedAt = 0;
    this.notesDirty = true;
    this.published = null;
  }

  /** Las notas como quedaron en la lista de esta PC, o null si hay algo sin publicar. Es lo que se compara con las otras PCs. */
  publishedNotes(): readonly NotesCopyNote[] | null {
    return this.published;
  }

  /** Avisa cada vez que las notas quedan publicadas, cambiaran o no. */
  onNotesPublished(listener: () => void): () => void {
    this.publishedListeners.add(listener);
    return () => {
      this.publishedListeners.delete(listener);
    };
  }

  /**
   * Publica las notas de esta PC si hay algo sin publicar y llevan su calma
   * (§13.16), sin esperar a una pasada. null si no habia nada que hacer. Lanza si
   * no se pudo escribir: queda por publicar.
   */
  publishNotes(options: { ignoreCalm?: boolean } = {}): Promise<NotesCopyResult | null> {
    const run = this.notesRun.then(() => this.publishNotesOnce(options.ignoreCalm === true));
    this.notesRun = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Lo mismo, dejando un fallo en `lastError` y volviendo a intentarlo. */
  async publishNotesSoon(): Promise<void> {
    try {
      await this.publishNotes();
    } catch (error) {
      this.notesFailed(error);
      this.emit();
      this.scheduleNotes(NOTES_RETRY_MS);
    }
  }

  private async publishNotesOnce(ignoreCalm: boolean): Promise<NotesCopyResult | null> {
    const target = this.notesTarget;
    const dir = this.options.catalog.getDir();
    if (target === null || dir === null || !this.notesDirty || this.disposed || this.activity === 'moving' || !this.copiesNotes()) return null;
    const wait = this.notesChangedAt === 0 ? 0 : this.notesChangedAt + NOTES_CALM_MS - this.now();
    if (!ignoreCalm && wait > 0) {
      this.scheduleNotes(wait);
      return null;
    }
    // Antes de leerlas: lo que cambie mientras se escriben las vuelve a marcar.
    this.notesDirty = false;
    let copied: NotesCopyResult;
    try {
      copied = await copyNotes(dir, target, this.writeDeps);
    } catch (error) {
      this.notesDirty = true;
      throw error;
    }
    if (this.notesError !== null && this.lastError === this.notesError) {
      this.lastError = null;
      this.emit();
    }
    this.notesError = null;
    if (!this.notesDirty) {
      this.published = copied.notes;
      for (const listener of [...this.publishedListeners]) listener();
    }
    return copied;
  }

  /** true si el respaldo copia las notas: encendido y con la casilla marcada. */
  private copiesNotes(): boolean {
    const { vault } = this.options.settings.get();
    return vault.enabled && vault.notes;
  }

  private scheduleNotes(ms: number): void {
    if (this.disposed || this.closing || this.notesTarget === null || !this.copiesNotes()) return;
    if (this.notesTimer !== null) this.timers.clear(this.notesTimer);
    this.notesTimer = this.timers.set(() => {
      this.notesTimer = null;
      void this.publishNotesSoon();
    }, ms);
  }

  private notesFailed(error: unknown): ServerText {
    const message = messageOf(error);
    const text = serverText('vaultNotesFailed', { detail: message });
    this.notesError = text;
    this.lastError = text;
    this.log.warn(`[vault] couldn't copy the notes: ${message}`);
    return text;
  }

  /** §13.17: engancha las ramas aparte de esta PC. Sin esto la pasada no las publica. */
  attachWorktrees(target: VaultWorktreesTarget): void {
    this.worktreesTarget = target;
    this.worktreesDirty = true;
  }

  /** Que la pasada siguiente mire la lista de ramas. No pide la pasada: eso lo hace el servicio. */
  markWorktreesDirty(): void {
    this.worktreesDirty = true;
  }

  // ---- Al cerrar la app -----------------------------------------------------

  /**
   * Publica ya las listas de esta PC, sin esperar ninguna calma: las notas y las
   * ramas. No empieza otra pasada, y la que este en curso para al terminar la
   * sesion que esta copiando.
   */
  async flushLists(): Promise<void> {
    const dir = this.options.catalog.getDir();
    if (this.disposed || dir === null || !this.options.settings.get().vault.enabled) return;
    this.closing = true;
    this.clearTimers();
    if (this.activity === 'moving') return;
    try {
      await this.publishNotes({ ignoreCalm: true });
    } catch (error) {
      this.notesFailed(error);
    }
    const worktrees = this.worktreesTarget;
    if (worktrees === null || !this.worktreesDirty) return;
    try {
      this.worktreesDirty = false;
      await copyWorktrees(dir, { sourceId: worktrees.sourceId, host: worktrees.host, worktrees: worktrees.list() }, this.writeDeps);
    } catch (error) {
      this.worktreesDirty = true;
      this.log.warn(`[vault] couldn't copy the list of separate branches: ${messageOf(error)}`);
    }
  }

  /**
   * Copia ya las sesiones que esperaban su calma: las de las pestanas abiertas
   * (`live`, como `agent/sessionId`) y las que cambiaron hace poco, las mas nuevas
   * primero, hasta `until`. Se mira el archivo y no lo que dice el indice: lo
   * ultimo que escribio la CLI puede no haber llegado a el. Lo que no alcance se
   * copia en el proximo arranque.
   */
  async flushSessions(live: ReadonlySet<string>, until: number): Promise<VaultFlushReport> {
    const report: VaultFlushReport = { written: 0, skipped: 0, failed: 0 };
    const dir = this.options.catalog.getDir();
    if (this.disposed || dir === null || !this.options.settings.get().vault.enabled || this.activity === 'moving') return report;
    this.closing = true;
    this.clearTimers();
    await this.passRun;
    const keyOf = (candidate: Candidate): string => `${candidate.session.agent}/${candidate.session.summary.sessionId}`;
    const since = this.now() - FLUSH_RECENT_MS;
    const wanted = this.candidates()
      .candidates.filter((candidate) => live.has(keyOf(candidate)) || candidate.session.summary.updatedAt >= since)
      .sort((a, b) => Number(live.has(keyOf(b))) - Number(live.has(keyOf(a))) || b.session.summary.updatedAt - a.session.summary.updatedAt)
      .slice(0, FLUSH_MAX_SESSIONS);
    for (const candidate of wanted) {
      if (this.now() >= until) {
        report.skipped += 1;
        continue;
      }
      try {
        if ((await this.passOne(dir, candidate, true)).kind === 'written') report.written += 1;
      } catch (error) {
        report.failed += 1;
        this.log.warn(`[vault] couldn't copy ${keyOf(candidate)} while closing: ${messageOf(error)}`);
        if (isNoSpace(error)) break;
      }
    }
    return report;
  }

  /** Cancela los temporizadores. No espera la pasada en curso: lo que quede se copia en el proximo arranque. */
  dispose(): void {
    this.disposed = true;
    this.clearTimers();
    this.listeners.clear();
    this.publishedListeners.clear();
  }

  // ---- Internos -----------------------------------------------------------

  private emit(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        this.log.warn('[vault] a writer listener threw:', error);
      }
    }
  }

  private clearTimers(): void {
    if (this.debounceTimer !== null) this.timers.clear(this.debounceTimer);
    if (this.calmTimer !== null) this.timers.clear(this.calmTimer);
    this.debounceTimer = null;
    this.calmTimer = null;
    if ((this.disposed || this.closing) && this.notesTimer !== null) {
      this.timers.clear(this.notesTimer);
      this.notesTimer = null;
    }
  }

  private finishExclusive(): void {
    this.activity = 'idle';
    this.progress = null;
    this.emit();
    if (this.passQueued && !this.disposed) {
      this.passQueued = false;
      setImmediate(() => {
        void this.pass();
      });
    }
  }

  private setProgress(done: number, total: number, force = false): void {
    this.progress = { done, total };
    if (force || done % PROGRESS_EVERY === 0) this.emit();
  }

  /**
   * Las sesiones que se copiarian, una por par `(agent, sessionId)` —la
   * primera que da el indice—, y cuantas archivadas se dejan afuera por CLI.
   */
  private candidates(): { candidates: Candidate[]; archived: Map<AgentId, number>; agents: Set<AgentId> } {
    const pairs = new Set<string>();
    const candidates: Candidate[] = [];
    const archived = new Map<AgentId, number>();
    const agents = new Set<AgentId>();
    for (const session of this.options.index.nativeSessions()) {
      const key = `${session.agent}/${session.summary.sessionId}`;
      if (pairs.has(key)) continue;
      pairs.add(key);
      agents.add(session.agent);
      if (this.options.archived.has(session.summary.sessionId)) {
        archived.set(session.agent, (archived.get(session.agent) ?? 0) + 1);
        continue;
      }
      candidates.push({ session, history: this.options.agents.adapter(session.agent).history });
    }
    return { candidates, archived, agents };
  }

  private limits(): EventLimits {
    return vaultEventLimits(this.options.settings.get().vault.toolResultMaxChars);
  }

  /** La revision con la que escribe este escritor: la que la exportacion compara (`copyMatchesOrigin`). */
  getRevision(): number {
    return this.revision;
  }

  private async runPass(dir: string): Promise<VaultPassReport> {
    const startedAt = this.now();
    const report: VaultPassReport = {
      startedAt,
      durationMs: 0,
      written: 0,
      upToDate: 0,
      unchanged: 0,
      pending: 0,
      skippedArchived: 0,
      skippedEmpty: 0,
      unsupported: 0,
      failed: 0,
      failureReasons: [],
      memoryFiles: 0,
      memoryBytes: 0,
      notesWritten: false,
      notesAssets: 0,
      notesPending: false,
      worktreesWritten: false,
      aborted: null,
    };
    let thrown: ServerText | null = null;
    let calmDue: number | null = null;

    const { candidates, archived } = this.candidates();
    for (const count of archived.values()) report.skippedArchived += count;
    this.setProgress(0, candidates.length, true);

    for (const [position, candidate] of candidates.entries()) {
      if (this.disposed || this.closing) break;
      const { agent } = candidate.session;
      const { sessionId } = candidate.session.summary;
      try {
        const outcome = await this.passOne(dir, candidate);
        switch (outcome.kind) {
          case 'written':
            report.written += 1;
            break;
          case 'up-to-date':
            report.upToDate += 1;
            break;
          case 'unchanged':
            report.unchanged += 1;
            break;
          case 'archived':
            report.skippedArchived += 1;
            break;
          case 'pending':
            report.pending += 1;
            calmDue = calmDue === null ? outcome.due : Math.min(calmDue, outcome.due);
            break;
          case 'empty':
            report.skippedEmpty += 1;
            break;
          case 'unsupported':
            report.unsupported += 1;
            break;
          case 'not-found':
            report.failed += 1;
            addReason(report.failureReasons, ORIGIN_NOT_FOUND);
            break;
          case 'foreign':
            report.failed += 1;
            addReason(report.failureReasons, FOREIGN_FORMAT);
            break;
          case 'unsafe':
            report.failed += 1;
            addReason(report.failureReasons, UNSAFE_SESSION_ID);
            break;
        }
      } catch (error) {
        const message = messageOf(error);
        if (isNoSpace(error)) {
          report.aborted = message;
          thrown = serverText('vaultDiskFull', { detail: message });
          this.log.warn(`[vault] disk full: the pass stopped (${message})`);
          break;
        }
        report.failed += 1;
        addReason(report.failureReasons, serverText('raw', { text: message }));
        thrown = serverText('vaultSessionFailed', { agent, session: sessionId, detail: message });
        this.log.warn(`[vault] couldn't copy ${agent}/${sessionId}: ${message}`);
      }
      this.setProgress(position + 1, candidates.length);
      await nextTurn();
    }

    if (report.aborted === null && !this.disposed && !this.closing) {
      // §13.17: las ramas de esta PC, para las otras. Sin calma: son pocos KB y cambian al crear, quitar o pasar algo a una rama.
      const worktrees = this.worktreesTarget;
      if (worktrees !== null && this.worktreesDirty) {
        // Antes de leerla: un cambio mientras se escribe la vuelve a marcar.
        this.worktreesDirty = false;
        try {
          report.worktreesWritten = await copyWorktrees(
            dir,
            { sourceId: worktrees.sourceId, host: worktrees.host, worktrees: worktrees.list() },
            this.writeDeps,
          );
        } catch (error) {
          this.worktreesDirty = true;
          const message = messageOf(error);
          thrown = serverText('vaultWorktreesFailed', { detail: message });
          this.log.warn(`[vault] couldn't copy the list of separate branches: ${message}`);
          if (isNoSpace(error)) report.aborted = message;
        }
      }
    }

    if (report.aborted === null && !this.disposed && !this.closing) {
      for (const project of this.options.index.getProjects()) {
        if (this.closing) break;
        if (!project.cwdExists || project.cwd.length === 0) continue;
        try {
          const copied = await copyProjectMemory(dir, project.cwd, this.options.platform, this.writeDeps);
          report.memoryFiles += copied.files;
          report.memoryBytes += copied.bytes;
        } catch (error) {
          const message = messageOf(error);
          thrown = serverText('vaultMemoryFailed', { cwd: project.cwd, detail: message });
          this.log.warn(`[vault] couldn't copy the memory of ${project.cwd}: ${message}`);
          if (isNoSpace(error)) {
            report.aborted = message;
            break;
          }
        }
      }
      // Hito 59 (§13.16): las notas, si quedo algo sin publicar. Con su calma pendiente las publica su temporizador.
      if (report.aborted === null && this.notesTarget !== null && this.notesDirty && this.copiesNotes()) {
        try {
          const copied = await this.publishNotes();
          report.notesPending = copied === null && this.notesDirty;
          report.notesWritten = copied?.written ?? false;
          report.notesAssets = copied?.assetsWritten ?? 0;
        } catch (error) {
          thrown = this.notesFailed(error);
          if (isNoSpace(error)) report.aborted = messageOf(error);
        }
      }
      await this.sweepTemporaries(dir);
    }

    this.lastPassAt = this.now();
    this.pending = report.pending;
    // El ultimo error se queda hasta una pasada limpia: el dialogo lo tiene que poder mostrar.
    if (thrown !== null) this.lastError = thrown;
    else if (report.aborted === null) this.lastError = null;
    report.durationMs = this.lastPassAt - startedAt;

    if (calmDue !== null && !this.disposed && !this.closing) {
      this.calmTimer = this.timers.set(() => {
        this.calmTimer = null;
        void this.pass();
      }, Math.max(0, calmDue - this.now()));
    }
    return report;
  }

  private remember(key: string, session: IndexedSession, copiedFrom: HistoryItem | null): void {
    this.seen.set(key, {
      updatedAt: session.summary.updatedAt,
      sizeBytes: session.summary.sizeBytes,
      copiedFrom: copiedFrom === null ? null : { mtimeMs: copiedFrom.mtimeMs, sizeBytes: copiedFrom.sizeBytes },
    });
  }

  /** `closing`: al cerrar la app no se espera la calma ni se confia en lo que el indice ya sabia. */
  private async passOne(dir: string, candidate: Candidate, closing = false): Promise<PassOutcome> {
    const { session, history } = candidate;
    const { agent } = session;
    const { sessionId } = session.summary;
    const { catalog, archived } = this.options;
    const key = `${agent}/${sessionId}`;

    /*
      Lo archivado se filtro al armar los candidatos, pero una pasada larga dura
      minutos y el usuario puede archivar mientras corre: se vuelve a mirar aca
      y justo antes de escribir (D5). `archived` es el mismo objeto que cambia
      el socket.
    */
    if (archived.has(sessionId)) return { kind: 'archived' };
    if (history.wholeRead !== true) return { kind: 'unsupported' };
    if (!isVaultSessionId(sessionId)) return { kind: 'unsafe' };

    const seen = this.seen.get(key);
    if (
      !closing &&
      seen !== undefined &&
      seen.updatedAt === session.summary.updatedAt &&
      seen.sizeBytes === session.summary.sizeBytes &&
      (seen.copiedFrom === null || copyMatchesOrigin(catalog.header(agent, sessionId), seen.copiedFrom, this.revision))
    ) {
      return { kind: 'unchanged' };
    }

    const item = await history.item(session.ref);
    if (item === null) return { kind: 'not-found' };

    if (catalog.hasForeignFormat(agent, sessionId)) {
      if (!this.warnedForeign.has(key)) {
        this.warnedForeign.add(key);
        this.log.warn(`[vault] ${key}: the copy on disk is in a newer format; it isn't overwritten`);
      }
      return { kind: 'foreign' };
    }

    const header = catalog.header(agent, sessionId);
    if (copyMatchesOrigin(header, item, this.revision)) {
      this.remember(key, session, item);
      return { kind: 'up-to-date' };
    }

    if (!closing && this.now() - item.mtimeMs < CALM_MS) return { kind: 'pending', due: item.mtimeMs + CALM_MS };

    const read = await this.readSession(candidate, item, { dir, header });
    if (read.kind !== 'ok') {
      // Sin copia que escribir: no se vuelve a leer hasta que el indice diga que cambio.
      this.remember(key, session, null);
      return read;
    }

    // Leerla entera puede tardar: archivada mientras tanto, no se escribe. Tampoco se recuerda, para que restaurarla la copie.
    if (archived.has(sessionId)) return { kind: 'archived' };
    await writeSessionFile(dir, read.serialized, this.writeDeps);
    await catalog.refresh(agent, sessionId);
    this.remember(key, session, item);
    return { kind: 'written' };
  }

  /**
   * Lee una sesion entera y la arma. `reuse` presente: las imagenes de la copia
   * anterior en esa carpeta se reusan sin leer (la pasada); ausente, se leen
   * todas (la pasada en seco).
   */
  private async readSession(
    candidate: Candidate,
    item: HistoryItem,
    reuse: { dir: string; header: VaultHeader | null } | null,
  ): Promise<ReadOutcome> {
    const { session, history } = candidate;
    const { agent, summary } = session;
    const whole = await readWholeSession(history, { cwd: summary.cwd, sessionId: summary.sessionId }, this.limits());
    if (whole === null) return { kind: 'not-found' };
    if (whole.state !== 'live' || whole.events.length === 0) return { kind: 'empty' };

    const previous = reuse === null ? new Map<string, VaultImageRef>() : await this.previousImages(reuse, agent, summary.sessionId, whole.events);
    const images = new Map<string, VaultImageInput>();
    for (const event of whole.events) {
      for (const part of event.parts) {
        if (part.kind !== 'image') continue;
        const keyOfImage = imageKey(event.eventId, part.source, part.index);
        if (images.has(keyOfImage)) continue;

        const old = previous.get(keyOfImage);
        if (
          reuse !== null &&
          old !== undefined &&
          old.asset !== null &&
          old.mediaType === part.mediaType &&
          (await this.assetOnDisk(reuse.dir, agent, summary.sessionId, old.asset, old.bytes))
        ) {
          images.set(keyOfImage, { kind: 'reused', asset: old.asset, bytes: old.bytes });
          continue;
        }

        try {
          const loaded = await whole.readImage(event.eventId, part.index, part.source);
          if (loaded !== null) images.set(keyOfImage, { kind: 'loaded', data: Buffer.from(loaded.data, 'base64') });
        } catch (error) {
          // Una imagen ilegible queda sin asset; no se lleva la sesion.
          this.log.warn(`[vault] ${whole.label}: couldn't read an image: ${messageOf(error)}`);
        }
      }
    }

    const serialized = serializeSession({
      header: {
        agent,
        sessionId: summary.sessionId,
        cwd: session.cwd ?? '',
        // Sin `cwd`, el agrupador nativo: la fila de la copia cae en el mismo proyecto que la nativa.
        group: session.cwd === null ? session.group : null,
        title: summary.title,
        titleSource: summary.titleSource,
        createdAt: null,
        // Al cerrar, el archivo puede ser mas nuevo que lo que el indice sabia.
        updatedAt: Math.max(summary.updatedAt, item.mtimeMs),
        cliVersionAtCopy: this.options.agents.get(agent)?.location?.version ?? null,
        partial: false,
        stepCount: null,
        usage: whole.usage,
        source: { kind: 'native', mtimeMs: item.mtimeMs, sizeBytes: item.sizeBytes, writerRevision: this.revision },
        writtenAt: this.now(),
      },
      events: whole.events,
      images,
    });
    return { kind: 'ok', serialized };
  }

  /**
   * Las referencias de imagen de la copia anterior, por clave. Solo si hay algo
   * que reusar: una copia nativa de esta misma revision con imagenes, y una
   * sesion nueva que tiene alguna. Leer el cuerpo anterior cuesta lo que pesa.
   */
  private async previousImages(
    reuse: { dir: string; header: VaultHeader | null },
    agent: AgentId,
    sessionId: string,
    events: readonly { parts: readonly { kind: string }[] }[],
  ): Promise<Map<string, VaultImageRef>> {
    const refs = new Map<string, VaultImageRef>();
    const { header } = reuse;
    if (
      header === null ||
      header.source.kind !== 'native' ||
      header.source.writerRevision !== this.revision ||
      header.imageCount === 0 ||
      !events.some((event) => event.parts.some((part) => part.kind === 'image'))
    ) {
      return refs;
    }
    for await (const line of this.options.catalog.readBody(agent, sessionId)) {
      if (line.kind !== 'event') continue;
      for (const ref of line.images) refs.set(imageKey(line.event.eventId, ref.source, ref.index), ref);
    }
    return refs;
  }

  private async assetOnDisk(dir: string, agent: AgentId, sessionId: string, asset: string, bytes: number): Promise<boolean> {
    try {
      const info = await stat(assetFile(dir, agent, sessionId, asset));
      return info.isFile() && info.size === bytes;
    } catch {
      return false;
    }
  }

  private async runMeasure(): Promise<VaultMeasurement> {
    const startedAt = this.now();
    const rows = new Map<AgentId, VaultAgentMeasure>();
    const row = (agent: AgentId): VaultAgentMeasure => {
      let found = rows.get(agent);
      if (found === undefined) {
        found = emptyMeasure(agent);
        rows.set(agent, found);
      }
      return found;
    };

    const { candidates, archived, agents } = this.candidates();
    for (const agent of agents) row(agent);
    for (const [agent, count] of archived) row(agent).skippedArchived += count;
    this.setProgress(0, candidates.length, true);

    for (const [position, candidate] of candidates.entries()) {
      if (this.disposed) break;
      await this.measureOne(candidate, row(candidate.session.agent));
      this.setProgress(position + 1, candidates.length);
      await nextTurn();
    }

    let memoryProjects = 0;
    let memoryBytes = 0;
    for (const project of this.options.index.getProjects()) {
      if (!project.cwdExists || project.cwd.length === 0) continue;
      try {
        const memory = await measureProjectMemory(project.cwd);
        if (memory.files > 0) memoryProjects += 1;
        memoryBytes += memory.bytes;
      } catch {
        // Ilegible: no suma.
      }
    }

    const order = (agent: string): number => (SESSION_AGENT_IDS as readonly string[]).indexOf(agent);
    return {
      measuredAt: this.now(),
      durationMs: this.now() - startedAt,
      byAgent: [...rows.values()].sort((a, b) => order(a.agent) - order(b.agent)),
      memoryProjects,
      memoryBytes,
    };
  }

  private async measureOne(candidate: Candidate, row: VaultAgentMeasure): Promise<void> {
    const { session, history } = candidate;
    const failed = (reason: ServerText): void => {
      row.failed += 1;
      addReason(row.failureReasons, reason);
    };
    if (history.wholeRead !== true) {
      row.unsupported += 1;
      return;
    }
    if (!isVaultSessionId(session.summary.sessionId)) {
      failed(UNSAFE_SESSION_ID);
      return;
    }
    try {
      const item = await history.item(session.ref);
      if (item === null) {
        failed(ORIGIN_NOT_FOUND);
        return;
      }
      if (this.options.catalog.hasForeignFormat(session.agent, session.summary.sessionId)) {
        failed(FOREIGN_FORMAT);
        return;
      }
      const read = await this.readSession(candidate, item, null);
      if (read.kind === 'not-found') {
        failed(ORIGIN_NOT_FOUND);
        return;
      }
      if (read.kind === 'empty') {
        row.skippedEmpty += 1;
        return;
      }
      row.sessions += 1;
      row.eventBytes += Buffer.byteLength(read.serialized.text, 'utf8');
      row.images += read.serialized.assets.size;
      for (const bytes of read.serialized.assets.values()) row.imageBytes += bytes.length;
    } catch (error) {
      failed(serverText('raw', { text: messageOf(error) }));
    }
  }

  /**
   * Borra los temporales propios de mas de una hora: los de un proceso que
   * murio entre escribir y renombrar. Solo con la forma de `temporaryPathFor`,
   * solo en las carpetas que escribe la copia, y a lo sumo una vez por hora.
   */
  private async sweepTemporaries(dir: string): Promise<void> {
    const now = this.now();
    if (this.lastSweepAt !== null && now - this.lastSweepAt < TEMP_MAX_AGE_MS) return;
    this.lastSweepAt = now;

    const folders = [dir];
    const subfolders = async (parent: string): Promise<string[]> => {
      try {
        return (await readdir(parent, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .map((entry) => path.join(parent, entry.name));
      } catch {
        return [];
      }
    };
    for (const agentDir of await subfolders(sessionsRoot(dir))) {
      if (!(SESSION_AGENT_IDS as readonly string[]).includes(path.basename(agentDir))) continue;
      folders.push(agentDir);
      folders.push(...(await subfolders(agentDir)).filter((folder) => folder.endsWith('.assets')));
    }
    folders.push(...(await subfolders(path.join(dir, 'memory'))));
    // Hito 59: la lista de notas de cada PC y sus assets. Y §13.17: la de sus ramas.
    folders.push(...(await subfolders(notesRoot(dir))), ...(await subfolders(worktreesRoot(dir))));

    for (const folder of folders) {
      let names: string[];
      try {
        names = await readdir(folder);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!OWN_TEMP_FILE.test(name)) continue;
        const file = path.join(folder, name);
        try {
          const info = await stat(file);
          if (info.isFile() && now - info.mtimeMs > TEMP_MAX_AGE_MS) await rm(file, { force: true });
        } catch {
          // Ya no esta: lo borro quien lo creo.
        }
      }
    }
  }
}
