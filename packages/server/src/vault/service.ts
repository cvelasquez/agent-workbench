/**
 * La copia propia vista desde el socket (hito 28, §10): el dueño de su estado.
 *
 * Junta lo que ya existe —el catalogo, el escritor, los ajustes y el indice— y
 * decide **cuando** pasa cada cosa. Ni lee formatos ni escribe sesiones: eso es
 * de `writer.ts`, `catalog.ts` y `write.ts`. Aca vive lo que el usuario pide
 * desde el dialogo (medir, encender, mudar, exportar, abrir) y el estado que se
 * le muestra.
 *
 * **Con la copia apagada no corre nada solo.** Ni pasadas, ni la huella de las
 * sesiones en cada emision del indice, ni la vigilancia de la carpeta: lo unico
 * que cuesta es cargar las cabeceras de una carpeta que casi siempre esta vacia
 * (regla de oro del hito). Exportar a Markdown y abrir una fila "copia"
 * funcionan igual, porque los pide el usuario.
 *
 * **Encendida, se vigila la carpeta que tiene cargada el catalogo** (§13.15,
 * `folder-watch.ts`): lo que escribe ahi la app de otra PC, por un
 * sincronizador, aparece en la barra sin ⟳. Y cada `PEERS_SCAN_MS` se miran las
 * listas que dejan las otras PCs: sus notas (§13.16) y sus ramas aparte (§13.17).
 * Con la lista de notas de esta PC publicada, las que las dos tienen se ponen al
 * dia (`notes-sync.ts`).
 *
 * **Al cerrar la app, `close` saca lo que esperaba su calma** (§13.5): quien
 * trabaja en dos PCs y nunca tiene las dos abiertas ve en la otra lo ultimo que
 * hizo en esta, no lo de un minuto antes.
 *
 * Tres reglas:
 *
 *  - **El cliente no nombra rutas.** La carpeta nueva es donde esta parado un
 *    selector de este socket; una sesion se pide por `(agent, sessionId)` y un
 *    proyecto por su `key` (CLAUDE.md 2.4).
 *  - **Una pasada se pide solo si cambio algo nativo.** El indice reemite la
 *    barra tambien cuando la copia escribe (el catalogo avisa), y pedir una
 *    pasada por eso seria una vuelta de mas por cada pasada que escribe. Se
 *    compara una huella de las sesiones nativas y de lo archivado.
 *  - **El estado sale a lo sumo cada 500 ms.** Una pasada avisa al empezar, cada
 *    diez sesiones y al terminar; el ultimo estado siempre llega.
 */

import { mkdir, stat } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import path from 'node:path';
import {
  IMPORTED_AGENT_LABELS,
  ServerTextError,
  isImportedAgentId,
  normalizeCwdKey,
  serverText,
  type ServerText,
  type ConversationEvent,
  type GlobalSearchResult,
  type IndexStatus,
  type ProjectSummary,
  type SessionAgentId,
  type SessionSummary,
  type VaultBodyLine,
  type VaultHeader,
  type VaultMeasurement,
  type VaultNoteClosed,
  type VaultNotesSource,
  type VaultState,
  type VaultStatus,
} from '@agent-workbench/shared';
import type { NotesImportResult } from '../notes-store.js';
import { appConfigDir, notesSyncPath } from '../paths.js';
import type { AgentRegistry } from '../agents/registry.js';
import { TRANSPORT_LIMITS, limitEvent } from '../agents/transport-limits.js';
import { runGlobalSearch, type GlobalSearchOptions, type SearchableSession } from '../global-search.js';
import type { ArchivedEvents } from '../handoff/handoff.js';
import { HANDOFF_MAX_EVENTS } from '../handoff/transcript.js';
import { revealPath } from '../reveal.js';
import type { SessionIndex } from '../session-index.js';
import type { SettingsStore } from '../settings-store.js';
import type { PeerWorktree } from '../worktrees/peers.js';
import type { VaultCatalog } from './catalog.js';
import { watchVaultFolder, type VaultFolderWatchOptions } from './folder-watch.js';
import { renderProjectIndex, renderSessionMarkdown, formatFileDay, type ProjectIndexEntry } from './markdown.js';
import { canWriteInto, checkVaultTarget, moveVault } from './move.js';
import {
  listNotesCopies,
  readIncomingNotes,
  unknownNotes,
  type NotesCopy,
  type NotesCopyCache,
  type NotesCopySource,
} from './notes-copy.js';
import { NotesSyncState, closedElsewhere, syncNotes, type NotesSyncStore } from './notes-sync.js';
import {
  defaultVaultDir,
  notesSourceIdFor,
  projectExportDirFor,
  sanitizeFileName,
  sessionExportFile,
  vaultMarkerFile,
} from './paths.js';
import { readWholeSession } from './read-session.js';
import { buildHeader } from './serialize.js';
import { listWorktreesCopies, type WorktreesCopyCache } from './worktrees-copy.js';
import { DEFAULT_WRITE_DEPS, writeFileAtomic, type VaultWriteDeps } from './write.js';
import {
  VaultBusyError,
  VaultWriter,
  copyMatchesOrigin,
  vaultEventLimits,
  type VaultWriterTimers,
} from './writer.js';

/** Minimo entre dos `vault.status`. */
export const STATUS_INTERVAL_MS = 500;
/**
 * Cada cuanto se miran las listas de las otras PCs: sus notas (Hito 59) y sus
 * ramas aparte (§13.17). Es un `stat` por lista: son pocas carpetas, y un watcher
 * mas no vale lo que cuesta (§13.16).
 */
export const PEERS_SCAN_MS = 30_000;

/** Lo que el respaldo usa del almacen de notas (`notes-store.ts`). */
export interface VaultNotesStore extends NotesCopySource, NotesSyncStore {
  usage(): { count: number; bytes: number };
  onChange(listener: () => void): () => void;
}

/** Lo que el servidor le dice al respaldo cuando se cierra la app. */
export interface VaultCloseOptions {
  /** Las conversaciones de las pestanas abiertas: se copian primero. */
  live: ReadonlyArray<{ agent: string; sessionId: string }>;
  /** Cuando las CLIs terminaron de cerrarse: lo ultimo que escriben tambien se copia. */
  exited: Promise<unknown>;
  /** Hasta cuando hay tiempo, en epoch ms. Lo que no alcance se copia en el proximo arranque. */
  until: number;
}

/** Lo que el respaldo usa de las ramas aparte (`worktrees/`, §13.17). */
export interface VaultWorktrees {
  /** Las de esta PC, como se publican. */
  list(): readonly PeerWorktree[];
  /** Lo que dicen ahora las otras PCs, una lista por cada una. Se llama solo si cambio. */
  onPeers(lists: readonly (readonly PeerWorktree[])[]): void;
}

/** Lo que paso al importar las notas de otra PC. */
export interface VaultNotesImport extends NotesImportResult {
  incomplete: number;
}

/** Un pedido que no se pudo cumplir. El texto va como clave: la frase la arma la web (§6.23). */
export class VaultError extends ServerTextError {}

const REAL_TIMERS: VaultWriterTimers = {
  set: (run, ms) => {
    const handle = setTimeout(run, ms);
    handle.unref();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** Lo que el servicio usa del indice: el de la app es `SessionIndex`. */
export type VaultServiceIndex = Pick<SessionIndex, 'nativeSessions' | 'getProjects' | 'getStatus' | 'on' | 'off'>;

/** Un selector de carpetas del socket que pide la mudanza (`directory-picker.ts`). */
export interface VaultDirPicker {
  currentPath(pickerId: string): string | null;
}

export interface VaultServiceOptions {
  agents: Pick<AgentRegistry, 'adapter' | 'get' | 'protectedDirs'>;
  index: VaultServiceIndex;
  archived: { has(sessionId: string): boolean };
  settings: Pick<SettingsStore, 'get' | 'update'>;
  /** Ya cargado con la carpeta de los ajustes (C4). */
  catalog: VaultCatalog;
  platform: string;
  /** Donde busca `~/.gemini`, que tampoco se elige como carpeta de la copia. */
  homeDir?: string;
  /** Abre una ruta con la app del sistema. Inyectable para las pruebas. */
  reveal?: (absolutePath: string) => void;
  now?: () => number;
  timers?: VaultWriterTimers;
  writeDeps?: VaultWriteDeps;
  writerRevision?: number;
  log?: Pick<Console, 'warn'>;
  /**
   * Como se vigila la carpeta (§13.15): el watcher, el `stat` y los
   * temporizadores. Para el chequeo; sin esto, chokidar y relojes de verdad.
   */
  folderWatch?: Omit<VaultFolderWatchOptions, 'catalog' | 'paused' | 'log'>;
}

export interface VaultExportResult {
  sessions: number;
  skipped: number;
  folder: string;
}

const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function busyText(error: VaultBusyError): ServerText {
  switch (error.activity) {
    case 'measuring':
      return serverText('vaultBusyMeasuring');
    case 'moving':
      return serverText('vaultBusyMoving');
    default:
      return serverText('vaultBusyWriting');
  }
}

async function collect(lines: AsyncIterable<VaultBodyLine>): Promise<VaultBodyLine[]> {
  const out: VaultBodyLine[] = [];
  for await (const line of lines) out.push(line);
  return out;
}

export class VaultService {
  readonly writer: VaultWriter;

  private readonly options: VaultServiceOptions;
  private readonly now: () => number;
  private readonly timers: VaultWriterTimers;
  private readonly writeDeps: VaultWriteDeps;
  private readonly openWithSystem: (absolutePath: string) => void;
  private readonly log: Pick<Console, 'warn'>;

  private previousDir: string | null = null;
  /** La ultima carpeta elegida ya tenia un respaldo y la copia se encendio sola (`VaultStatus.adopted`). */
  private adopted = false;
  /** Huella de las sesiones nativas y lo archivado en la ultima emision mirada. null: sin mirar (apagada). */
  private nativeSignature: string | null = null;
  /** true hasta la primera vez que el indice llega a `ready` con la copia encendida. */
  private passOnReady = true;
  /** La carpeta que se vigila (§13.15) y como soltarla; null con la copia apagada. */
  private folderWatch: { dir: string; stop: () => void } | null = null;

  /** Hito 59: el almacen de notas, la carpeta de esta PC en `notes/`, su nombre y lo que sabe de cada otra (§13.16). */
  private notes: { store: VaultNotesStore; sourceId: string; host: string; state: NotesSyncState; ready: Promise<void> } | null = null;
  /** Las listas de las otras PCs que se leyeron la ultima vez. */
  private notesCopies: NotesCopy[] = [];
  private notesElsewhere: VaultNotesSource[] = [];
  private notesClosed: VaultNoteClosed[] = [];
  private readonly notesCache: NotesCopyCache = new Map();
  /** Poner al dia las notas, de a una vuelta. */
  private notesSync: Promise<void> | null = null;
  private closing = false;

  /** §13.17: las ramas aparte, la carpeta de esta PC en `worktrees/` y lo ultimo que se supo de cada lado. */
  private worktrees: { target: VaultWorktrees; sourceId: string } | null = null;
  private worktreesSignature = '[]';
  private peerWorktrees = '[]';
  private readonly worktreesCache: WorktreesCopyCache = new Map();

  /** La vuelta por las listas de las otras PCs, y la lectura en curso de cada una. */
  private peersScanTimer: unknown = null;
  private notesScan: Promise<void> | null = null;
  private worktreesScan: Promise<void> | null = null;

  private readonly statusListeners = new Set<(status: VaultStatus) => void>();
  private statusTimer: unknown = null;
  private lastStatusAt = Number.NEGATIVE_INFINITY;
  private readonly stops: Array<() => void> = [];
  private started = false;
  private disposed = false;

  constructor(options: VaultServiceOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? REAL_TIMERS;
    this.writeDeps = options.writeDeps ?? DEFAULT_WRITE_DEPS;
    this.openWithSystem = options.reveal ?? revealPath;
    this.log = options.log ?? console;
    this.writer = new VaultWriter({
      index: options.index,
      agents: options.agents,
      archived: options.archived,
      settings: options.settings,
      catalog: options.catalog,
      platform: options.platform,
      ...(options.now !== undefined ? { now: options.now } : {}),
      ...(options.timers !== undefined ? { timers: options.timers } : {}),
      ...(options.writeDeps !== undefined ? { writeDeps: options.writeDeps } : {}),
      ...(options.writerRevision !== undefined ? { writerRevision: options.writerRevision } : {}),
      ...(options.log !== undefined ? { log: options.log } : {}),
    });
  }

  /**
   * Engancha los oyentes. No escribe nada ni carga el catalogo (ya viene
   * cargado): la primera pasada espera a que el indice este listo.
   */
  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    const { index, catalog } = this.options;

    const onStatus = (status: IndexStatus): void => this.onIndexStatus(status);
    const onProjects = (_projects: ProjectSummary[], replace: boolean): void => this.onIndexProjects(replace);
    index.on('status', onStatus);
    index.on('projects', onProjects);
    this.stops.push(() => {
      index.off('status', onStatus);
      index.off('projects', onProjects);
    });
    this.stops.push(this.writer.onChange(() => this.scheduleStatus()));
    this.stops.push(catalog.onChange(() => this.scheduleStatus()));
    this.syncFolderWatch();
    this.syncPeersScan();

    // Si el indice ya estaba listo (un servicio que arranca tarde), cuenta como la primera vez.
    if (index.getStatus().state === 'ready') this.onIndexStatus(index.getStatus());
  }

  /**
   * Hito 59 (§13.16): engancha las notas sueltas. Desde aca la pasada las copia
   * (con la casilla marcada) y el estado dice cuantas hay de otras PCs. El
   * nombre del equipo y la carpeta de configuracion arman la carpeta de esta PC.
   */
  attachNotes(store: VaultNotesStore, identity: { host?: string; configDir?: string } = {}): void {
    if (this.notes !== null || this.disposed) return;
    const host = identity.host ?? hostname();
    const sourceId = notesSourceIdFor(host, identity.configDir ?? appConfigDir(), this.options.platform);
    const state = new NotesSyncState(
      identity.configDir === undefined ? notesSyncPath() : path.join(identity.configDir, path.basename(notesSyncPath())),
      this.writeDeps,
    );
    const notes = { store, sourceId, host, state, ready: state.load() };
    this.notes = notes;
    this.stops.push(store.onChange(() => this.onNotesChanged()));
    this.stops.push(this.writer.onNotesPublished(() => void this.syncNotes()));
    this.syncPeersScan(true);
    this.scheduleStatus();
    // Con lo que se sabe de cada nota ya leido, y sin esperar a la primera pasada: lo de la otra PC se ve apenas se abre la app.
    void notes.ready.then(() => {
      if (this.disposed) return;
      this.recountNotes();
      this.writer.attachNotes({ source: store, sourceId, host, stamper: state });
      return this.writer.publishNotesSoon();
    });
  }

  /**
   * §13.17: engancha las ramas aparte. Desde aca la pasada publica las de esta
   * PC y se leen las de las otras. La carpeta de esta PC es la misma que en
   * `notes/`: el nombre del equipo con la carpeta de configuracion.
   */
  attachWorktrees(target: VaultWorktrees, identity: { host?: string; configDir?: string } = {}): void {
    if (this.worktrees !== null || this.disposed) return;
    const host = identity.host ?? hostname();
    const sourceId = notesSourceIdFor(host, identity.configDir ?? appConfigDir(), this.options.platform);
    this.worktrees = { target, sourceId };
    this.worktreesSignature = JSON.stringify(target.list());
    this.writer.attachWorktrees({ list: () => target.list(), sourceId, host });
    this.syncPeersScan(true);
  }

  /**
   * Cambio algo de las ramas de esta PC. Si cambia lo que se publica, se pide
   * una pasada; si no (una revision, un commit, la lista de otra PC), nada.
   */
  worktreesChanged(): void {
    if (this.worktrees === null || this.disposed) return;
    const signature = JSON.stringify(this.worktrees.target.list());
    if (signature === this.worktreesSignature) return;
    this.worktreesSignature = signature;
    this.writer.markWorktreesDirty();
    this.writer.requestPass();
  }

  /** La casilla "Incluir las notas". Desmarcarla no borra lo copiado (§13.12). */
  async setNotes(enabled: boolean): Promise<void> {
    await this.options.settings.update({ vault: { notes: enabled } });
    this.scheduleStatus();
    if (!enabled) return;
    this.writer.markNotesDirty();
    this.writer.requestPass();
  }

  /**
   * Importa las notas de otra PC que esta no conoce (hito 59). La fuente es una
   * de las que se listaron, nunca una ruta del cliente: lo que no esta en la
   * lista recien leida se rechaza. Solo agrega (`NotesStore.importNotes`).
   */
  async importNotes(sourceId: string): Promise<VaultNotesImport> {
    this.refuseWhileMoving();
    const notes = this.notes;
    if (notes === null || !this.options.settings.get().vault.enabled) {
      throw new VaultError(serverText('vaultNotesSourceGone'));
    }
    await this.scanPeersNow();
    const copy = this.notesCopies.find((candidate) => candidate.sourceId === sourceId);
    if (copy === undefined) throw new VaultError(serverText('vaultNotesSourceGone'));
    const known = notes.store.knownIds();
    const { incoming, incomplete } = await readIncomingNotes(this.activeDir(), copy, known);
    await notes.ready;
    const result = await notes.store.importNotes(incoming);
    await this.rememberImported(copy, known);
    this.recountNotes();
    this.scheduleStatus();
    return { ...result, incomplete };
  }

  /**
   * Lo recien importado es, por ahora, lo mismo que tiene la otra PC (§13.16):
   * editarlo enseguida ya es un cambio de esta. Solo lo que entro entero: sin una
   * imagen que no era imagen seria otra version. La nota primero en disco.
   */
  private async rememberImported(copy: NotesCopy, known: ReadonlySet<string>): Promise<void> {
    const notes = this.notes;
    if (notes === null || !(await notes.store.flush())) return;
    for (const entry of copy.notes) {
      const note = notes.store.get(entry.noteId);
      if (known.has(entry.noteId) || note === null) continue;
      if (note.images.length !== entry.images.length || (note.files ?? []).length !== entry.files.length) continue;
      const version = { ...entry, vector: entry.version ?? {} };
      notes.state.record(entry.noteId, version);
      notes.state.setBase(copy.sourceId, entry.noteId, version);
    }
    await this.saveNotesState();
  }

  private async saveNotesState(): Promise<void> {
    await this.notes?.state.save().catch((error: unknown) => this.log.warn(`[vault] couldn't save the shared notes: ${messageOf(error)}`));
  }

  /** §13.16: una nota que se cerro en otra PC se conserva en esta. No se vuelve a avisar. */
  async keepNote(noteId: string): Promise<void> {
    const notes = this.notes;
    if (notes === null || notes.store.get(noteId) === null) return;
    await notes.ready;
    notes.state.keep(noteId);
    this.recountNotes();
    this.scheduleStatus();
    await this.saveNotesState();
  }

  /**
   * Al cerrar la app, lo primero: las listas de esta PC, que son pocos KB, sin
   * esperar ninguna calma. Desde aca no empieza nada nuevo.
   */
  async flushLists(): Promise<void> {
    if (this.disposed) return;
    this.closing = true;
    this.syncPeersScan();
    // Una vuelta a medias termina de escribir lo que empezo.
    await this.notesSync;
    await this.writer.flushLists();
  }

  /**
   * Y despues, con las CLIs ya cerradas, lo ultimo de cada conversacion, hasta
   * `until` (§13.5). Termina soltando todo.
   */
  async close(options: VaultCloseOptions): Promise<void> {
    if (this.disposed) return;
    try {
      await this.flushLists();
      await options.exited;
      const live = new Set(options.live.map((session) => `${session.agent}/${session.sessionId}`));
      await this.writer.flushSessions(live, options.until);
    } catch (error) {
      this.log.warn(`[vault] couldn't copy everything while closing: ${messageOf(error)}`);
    } finally {
      this.dispose();
    }
  }

  /** Cancela temporizadores y suelta oyentes. No espera la pasada en curso. */
  dispose(): void {
    this.disposed = true;
    this.syncFolderWatch();
    this.syncPeersScan();
    for (const stop of this.stops.splice(0)) stop();
    if (this.statusTimer !== null) this.timers.clear(this.statusTimer);
    this.statusTimer = null;
    this.statusListeners.clear();
    this.writer.dispose();
  }

  /** La carpeta de la copia: la de los ajustes o la de por defecto. */
  dir(): string {
    return this.options.settings.get().vault.dir ?? defaultVaultDir();
  }

  status(): VaultStatus {
    const settings = this.options.settings.get().vault;
    const snapshot = this.writer.snapshot();
    const stats = this.options.catalog.stats();
    const state: VaultState = snapshot.activity !== 'idle' ? snapshot.activity : settings.enabled ? 'idle' : 'off';
    return {
      enabled: settings.enabled,
      dir: this.dir(),
      isDefaultDir: settings.dir === null,
      state,
      progress: snapshot.progress,
      sessions: stats.sessions,
      passSessions: stats.passSessions,
      bytes: stats.bytes,
      lastPassAt: snapshot.lastPassAt,
      pending: snapshot.pending,
      measurement: snapshot.measurement,
      previousDir: this.previousDir,
      lastError: snapshot.lastError,
      ...(this.adopted ? { adopted: true } : {}),
      ...(this.notes !== null
        ? {
            notes: { enabled: settings.notes, ...this.notes.store.usage() },
            notesElsewhere: this.notesElsewhere,
            notesClosedElsewhere: this.notesClosed,
          }
        : {}),
    };
  }

  /** Avisa cada cambio de estado, con `STATUS_INTERVAL_MS` de minimo entre dos. */
  onStatus(listener: (status: VaultStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  // ---- Pedidos del dialogo ---------------------------------------------------

  /** La pasada en seco (§7.4). Lanza `VaultError` si hay algo en curso o el indice no termino. */
  async measure(): Promise<VaultMeasurement> {
    if (this.options.index.getStatus().state !== 'ready') {
      throw new VaultError(serverText('vaultIndexNotReady'));
    }
    try {
      return await this.writer.measure();
    } catch (error) {
      if (error instanceof VaultBusyError) throw new VaultError(busyText(error));
      throw error;
    }
  }

  /**
   * Enciende o apaga la copia. Ninguna de las dos se rechaza, y apagar no
   * borra nada. Hasta el 21-11-2026 encender pedia medir antes (D6, C18); lo
   * saco el usuario: "Medir" sobraba y "Activar" tiene que ser un clic.
   */
  async setEnabled(enabled: boolean): Promise<void> {
    this.adopted = false;
    await this.options.settings.update({ vault: { enabled } });
    this.nativeSignature = null;
    this.scheduleStatus();
    this.syncFolderWatch();
    this.syncPeersScan();
    if (!enabled) return;

    if (this.options.index.getStatus().state === 'ready') {
      this.passOnReady = false;
      this.nativeSignature = this.signature();
      void this.writer.pass();
    } else {
      // La primera pasada, cuando el indice termine: antes veria media barra.
      this.passOnReady = true;
    }
  }

  /** Muda la copia a donde esta parado un selector de carpetas de quien la pide. */
  async setDirFromPicker(pickers: VaultDirPicker, pickerId: string): Promise<void> {
    const target = pickers.currentPath(pickerId);
    if (target === null) throw new VaultError(serverText('pickerClosed'));
    await this.setDir(target);
  }

  /**
   * Muda la copia a `target` (D12): copia sin pisar, cambia el ajuste y carga
   * el catalogo de la carpeta nueva. La vieja queda intacta y `previousDir` lo
   * dice. Si ya es la carpeta actual, no hace nada.
   */
  async setDir(target: string): Promise<void> {
    const { platform, agents, settings, catalog } = this.options;
    const current = this.dir();
    const protectedDirs = [...agents.protectedDirs(), path.join(this.options.homeDir ?? homedir(), '.gemini')];
    const check = checkVaultTarget(current, target, { protectedDirs, platform });
    if (check.kind === 'refused') throw new VaultError(check.text);
    if (check.kind === 'same') return;

    // La carpeta elegida ya tenia un respaldo antes de mudar nada (el de otra PC, por ejemplo).
    let targetHadCopy = false;
    try {
      await this.writer.exclusive('moving', async () => {
        if (!(await canWriteInto(target))) throw new VaultError(serverText('vaultCannotWrite'));
        const hadCopy = await stat(vaultMarkerFile(current)).then(
          () => true,
          () => false,
        );
        targetHadCopy = await stat(vaultMarkerFile(target)).then(
          () => true,
          () => false,
        );
        if (hadCopy) await moveVault(current, target);
        const isDefault = normalizeCwdKey(target, platform) === normalizeCwdKey(defaultVaultDir(), platform);
        await settings.update({ vault: { dir: isDefault ? null : target } });
        this.previousDir = hadCopy ? current : null;
        await catalog.load(this.dir());
      });
    } catch (error) {
      if (error instanceof VaultBusyError) throw new VaultError(busyText(error));
      if (error instanceof VaultError) throw error;
      throw new VaultError(serverText('vaultMoveFailed', { detail: messageOf(error) }));
    } finally {
      this.scheduleStatus();
      // La carpeta nueva, si la mudanza salio; si fallo, se sigue vigilando la de antes.
      this.syncFolderWatch();
      // Las listas de otras PCs, las de la carpeta que quedo; y las de esta, se comparan con las que haya ahi.
      this.notesCache.clear();
      this.worktreesCache.clear();
      this.writer.markNotesDirty();
      this.writer.markWorktreesDirty();
      this.syncPeersScan(true);
    }
    /*
      Una carpeta que ya tiene un respaldo, escrito por una pasada (la de otra
      PC, por una carpeta sincronizada, §13.15), se enciende sola al elegirla
      (21-11-2026): elegirla ya es pedirlo, y "Activar" con un texto aparte
      confundia. Lo importado no cuenta: un importador escribe sin encender.
      Tiene que haberlo tenido **antes** de mudar: llevar a otra carpeta la
      copia propia que el usuario apago no la vuelve a encender.
    */
    if (!settings.get().vault.enabled && targetHadCopy && catalog.stats().passSessions > 0) {
      await this.setEnabled(true);
      this.adopted = true;
      this.scheduleStatus();
      return;
    }
    this.adopted = false;
    // Lo que la carpeta nueva no tenga lo completa la pasada siguiente.
    this.writer.requestPass();
  }

  /** Relee el catalogo de la carpeta configurada (⟳ Reindexar). */
  async reload(): Promise<void> {
    if (this.writer.snapshot().activity === 'moving') return;
    await this.options.catalog.load(this.dir());
    await this.scanPeersNow();
  }

  /**
   * La carpeta con la que se trabaja: la que tiene cargada el catalogo. Es la
   * de los ajustes salvo durante una mudanza, que no deja abrir ni exportar.
   */
  private activeDir(): string {
    return this.options.catalog.getDir() ?? this.dir();
  }

  /** Abre la carpeta de la copia con el explorador del sistema. */
  async reveal(): Promise<void> {
    const dir = this.activeDir();
    const isFolder = await stat(dir).then(
      (info) => info.isDirectory(),
      () => false,
    );
    if (!isFolder) throw new VaultError(serverText('vaultNoCopyYet'));
    this.openWithSystem(dir);
  }

  /**
   * Una fila "copia" en Markdown (§8.2): se busca en el catalogo por id —nunca
   * por ruta—, se escribe en `export/sesiones/` y se abre.
   */
  async openSession(agent: SessionAgentId, sessionId: string): Promise<string> {
    this.refuseWhileMoving();
    const { catalog } = this.options;
    const header = catalog.header(agent, sessionId);
    if (header === null) throw new VaultError(serverText('vaultSessionMissing'));
    const dir = this.activeDir();

    const lines = await collect(catalog.readBody(agent, sessionId));
    const text = renderSessionMarkdown(header, lines, {
      agentLabel: this.labelOf(agent),
      assetLink: (asset) => `../../sessions/${agent}/${sessionId}.assets/${asset}`,
      fromCopy: true,
    });
    const file = sessionExportFile(dir, agent, sessionId);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFileAtomic(file, text, this.writeDeps);
    this.openWithSystem(file);
    return file;
  }

  /**
   * Los eventos de una sesion para continuarla en otra CLI (hito 29, D15), o
   * null si la copia no la tiene o no conviene leerla de ahi.
   *
   * La copia sirve cuando es lo que hay —una fila que solo esta en la copia, o
   * una importada— y cuando esta al dia con su historial nativo (la huella de
   * §13.5, como al exportar). Una nativa cuya copia quedo atras da null: la
   * copia llega despues de 60 s de calma y solo encendida, y lo que se pierde
   * con una copia vieja son justo los ultimos turnos, que es lo que la otra CLI
   * necesita. Ahi lee el seguidor nativo.
   *
   * Se quedan los ultimos `maxEvents`, recortados a los topes de transporte: una
   * sesion de la copia trae los textos enteros y puede pesar decenas de MB, y el
   * transcript corta mas abajo que eso.
   */
  async handoffEvents(agent: SessionAgentId, sessionId: string, maxEvents = HANDOFF_MAX_EVENTS): Promise<ArchivedEvents | null> {
    const { catalog, index, agents } = this.options;
    if (this.writer.snapshot().activity === 'moving') return null;
    const header = catalog.header(agent, sessionId);
    if (header === null) return null;

    const native = index.nativeSessions().find((session) => session.agent === agent && session.summary.sessionId === sessionId);
    if (native !== undefined) {
      const item = await agents
        .adapter(native.agent)
        .history.item(native.ref)
        .catch(() => null);
      // Sin origen en disco, la copia es lo que queda; con origen, solo si esta al dia.
      if (item !== null && !copyMatchesOrigin(header, item, this.writer.getRevision())) return null;
    }

    const cap = Math.max(1, Math.floor(maxEvents));
    let kept: ConversationEvent[] = [];
    let total = 0;
    for await (const line of catalog.readBody(agent, sessionId)) {
      if (line.kind !== 'event') continue;
      total += 1;
      kept.push(limitEvent(line.event, TRANSPORT_LIMITS));
      // De a tandas y no un `shift` por evento: una sesion de cien mil eventos no cuesta cuadratico.
      if (kept.length >= cap * 2) kept = kept.slice(-cap);
    }
    return { events: kept.slice(-cap), partial: header.partial, complete: total <= cap };
  }

  /**
   * Busca en el texto de las conversaciones de la copia (hito 29, D22).
   *
   * **Solo la copia**, con lo que tenga: encendida, lo nuevo llega despues de
   * su minuto de calma; apagada, se busca en lo que guardo mientras estuvo
   * encendida o en lo importado. No escribe nada y no lee ningun historial
   * nativo. Todas las sesiones del catalogo, tambien las que tienen su nativa:
   * la barra las muestra una sola vez y el acierto lleva el par para encontrar
   * la fila. Se rechaza durante una mudanza, como abrir o exportar.
   */
  async search(query: string, options: GlobalSearchOptions): Promise<GlobalSearchResult> {
    this.refuseWhileMoving();
    const { catalog } = this.options;
    return runGlobalSearch(
      {
        sessions: () => this.searchableSessions(),
        readLines: (session) => catalog.bodyLines(session.agent, session.sessionId),
        ...(this.options.now !== undefined ? { now: this.options.now } : {}),
      },
      query,
      options,
    );
  }

  /** Las sesiones de la copia con lo que el buscador necesita, archivadas marcadas como en la barra. */
  private searchableSessions(): SearchableSession[] {
    const { catalog, archived } = this.options;
    return catalog.summaries().map((summary) => ({
      agent: summary.agent,
      sessionId: summary.sessionId,
      cwd: summary.cwd,
      title: summary.title,
      updatedAt: summary.updatedAt,
      archived: archived.has(summary.sessionId),
    }));
  }

  /**
   * Exporta un proyecto de la barra a Markdown (§8.3): nativas y "copia",
   * archivadas incluidas —exportar es explicito—. Cada sesion sale de la copia
   * si la tiene al dia; si no, se lee del historial con los topes de la copia,
   * sin imagenes y **sin escribir la copia**. Funciona con la copia apagada.
   */
  async exportProject(projectKey: string): Promise<VaultExportResult> {
    this.refuseWhileMoving();
    const project = this.options.index.getProjects().find((candidate) => candidate.key === projectKey);
    if (project === undefined) throw new VaultError(serverText('vaultProjectGone'));

    const folder = projectExportDirFor(this.activeDir(), project, this.options.platform);
    await mkdir(folder, { recursive: true });

    const entries: ProjectIndexEntry[] = [];
    const names = new Set<string>();
    let skipped = 0;
    for (const summary of project.sessions) {
      let text: string | null;
      try {
        text = await this.renderForExport(summary);
      } catch (error) {
        this.log.warn(`[vault] couldn't export ${summary.agent}/${summary.sessionId}: ${messageOf(error)}`);
        text = null;
      }
      if (text === null) {
        skipped += 1;
        continue;
      }
      const fileName = this.exportFileName(summary, names);
      await writeFileAtomic(path.join(folder, fileName), text, this.writeDeps);
      entries.push({
        updatedAt: summary.updatedAt,
        agentLabel: this.labelOf(summary.agent),
        title: summary.title,
        fileName,
        onlyInCopy: summary.storage === 'vault',
        partial: summary.partial,
      });
      await nextTurn();
    }

    const name = project.cwd.length > 0 ? path.basename(project.cwd) || project.cwd : project.fallbackName;
    const index = renderProjectIndex({
      name,
      cwd: project.cwd,
      exportedAt: this.now(),
      entries,
      skipped,
      // Hito 56: si el proyecto se movio de carpeta, el indice dice de donde vienen sus conversaciones.
      ...(project.relocations !== undefined
        ? { relocations: project.relocations.map(({ from, paused }) => ({ from, paused })) }
        : {}),
    });
    await writeFileAtomic(path.join(folder, 'index.md'), index, this.writeDeps);
    this.openWithSystem(folder);
    return { sessions: entries.length, skipped, folder };
  }

  // ---- Internos ---------------------------------------------------------------

  /**
   * Vigila la carpeta que tiene cargada el catalogo mientras la copia esta
   * encendida (§13.15), y la suelta al apagarla, al mudarla o al cerrar. Se
   * llama despues de cada cosa que puede cambiar eso; si no cambio, no hace nada.
   */
  private syncFolderWatch(): void {
    const on = this.started && !this.disposed && this.options.settings.get().vault.enabled;
    const dir = on ? this.activeDir() : null;
    if (dir !== null && this.folderWatch?.dir === dir) return;
    this.folderWatch?.stop();
    this.folderWatch = null;
    if (dir === null) return;
    this.folderWatch = {
      dir,
      stop: watchVaultFolder(dir, {
        ...this.options.folderWatch,
        catalog: this.options.catalog,
        paused: () => this.writer.snapshot().activity === 'moving',
        log: this.log,
      }),
    };
  }

  /** Hito 59: las notas cambiaron aca. Se publican tras su calma; los conteos de otras PCs cambian ya. */
  private onNotesChanged(): void {
    if (this.disposed) return;
    this.writer.notesChanged(this.now());
    this.recountNotes();
    this.scheduleStatus();
  }

  /** Cuantas notas de cada otra PC no conoce esta (lo que la solapa ofrece importar), y cuales de esta se cerraron en otra. */
  private recountNotes(): void {
    const notes = this.notes;
    const known = notes?.store.knownIds() ?? new Set<string>();
    this.notesElsewhere = this.notesCopies
      .map((copy) => ({ sourceId: copy.sourceId, host: copy.host, count: unknownNotes(copy, known).length, copiedAt: copy.copiedAt }))
      .filter((source) => source.count > 0);
    this.notesClosed =
      notes === null
        ? []
        : closedElsewhere(
            notes.store.list().map((note) => note.noteId),
            this.notesCopies,
            notes.state.kept(),
          );
  }

  /**
   * §13.16: pone al dia las notas que esta PC y las otras tienen, con la lista de
   * esta ya publicada: sin eso no se sabe que version tiene cada lado. Con la
   * casilla desmarcada no entra ni sale nada, salvo Importar.
   */
  private async syncNotes(): Promise<void> {
    this.notesSync ??= this.syncNotesOnce().finally(() => {
      this.notesSync = null;
    });
    await this.notesSync;
  }

  private async syncNotesOnce(): Promise<void> {
    const notes = this.notes;
    if (notes === null) return;
    await notes.ready;
    const { vault } = this.options.settings.get();
    const own = this.writer.publishedNotes();
    if (this.disposed || this.closing || !vault.enabled || !vault.notes || own === null || this.notesCopies.length === 0) return;
    if (this.writer.snapshot().activity === 'moving') return;
    try {
      await syncNotes({
        dir: this.activeDir(),
        self: { sourceId: notes.sourceId, host: notes.host },
        own,
        peers: this.notesCopies,
        store: notes.store,
        state: notes.state,
        now: this.now(),
      });
    } catch (error) {
      this.log.warn(`[vault] couldn't bring the notes up to date: ${messageOf(error)}`);
    }
    if (this.disposed) return;
    this.recountNotes();
    this.scheduleStatus();
  }

  /**
   * Mira las listas de las otras PCs ahora y cada `PEERS_SCAN_MS` mientras la
   * copia esta encendida y hay notas o ramas enganchadas; con la copia apagada,
   * nada (regla de oro del servicio). `now` fuerza una vuelta enseguida.
   */
  private syncPeersScan(now = false): void {
    const attached = this.notes !== null || this.worktrees !== null;
    const on = this.started && !this.disposed && !this.closing && attached && this.options.settings.get().vault.enabled;
    if (!on) {
      if (this.peersScanTimer !== null) this.timers.clear(this.peersScanTimer);
      this.peersScanTimer = null;
      if (this.closing && !this.disposed) return;
      if (this.notesCopies.length > 0 || this.notesElsewhere.length > 0 || this.notesClosed.length > 0) {
        this.notesCopies = [];
        this.notesElsewhere = [];
        this.notesClosed = [];
        this.scheduleStatus();
      }
      // Al cerrar no hay a quien avisarle.
      if (!this.disposed) this.setPeerWorktrees([]);
      return;
    }
    if (this.peersScanTimer !== null && !now) return;
    if (this.peersScanTimer !== null) this.timers.clear(this.peersScanTimer);
    this.peersScanTimer = null;
    void this.scanPeersNow().finally(() => {
      if (this.disposed || this.closing || this.peersScanTimer !== null) return;
      if (!this.options.settings.get().vault.enabled) return;
      this.peersScanTimer = this.timers.set(() => {
        this.peersScanTimer = null;
        this.syncPeersScan(true);
      }, PEERS_SCAN_MS);
    });
  }

  /**
   * Una vuelta por las listas de las otras PCs. Dos pedidos a la vez comparten la
   * lectura en curso, cada lista por su lado: la que se engancha con la otra
   * leyendose no espera a la vuelta siguiente.
   */
  private async scanPeersNow(): Promise<void> {
    if (this.closing || !this.options.settings.get().vault.enabled || this.writer.snapshot().activity === 'moving') return;
    const { notes, worktrees } = this;
    const scans: Promise<void>[] = [];
    if (notes !== null) {
      this.notesScan ??= this.scanNotes(notes.sourceId).finally(() => {
        this.notesScan = null;
      });
      scans.push(this.notesScan);
    }
    if (worktrees !== null) {
      this.worktreesScan ??= this.scanWorktrees(worktrees.sourceId).finally(() => {
        this.worktreesScan = null;
      });
      scans.push(this.worktreesScan);
    }
    await Promise.all(scans);
  }

  private async scanNotes(sourceId: string): Promise<void> {
    try {
      this.notesCopies = await listNotesCopies(this.activeDir(), sourceId, this.notesCache);
    } catch (error) {
      this.log.warn("[vault] couldn't read the notes of other PCs:", error);
    }
    const before = JSON.stringify([this.notesElsewhere, this.notesClosed]);
    this.recountNotes();
    if (JSON.stringify([this.notesElsewhere, this.notesClosed]) !== before) this.scheduleStatus();
    await this.syncNotes();
  }

  private async scanWorktrees(sourceId: string): Promise<void> {
    try {
      const copies = await listWorktreesCopies(this.activeDir(), sourceId, this.options.platform, this.worktreesCache);
      // Apagada mientras se leia: ya se olvido lo de las otras PCs, y no vuelve.
      if (this.disposed || !this.options.settings.get().vault.enabled) return;
      this.setPeerWorktrees(copies.map((copy) => copy.worktrees));
    } catch (error) {
      this.log.warn("[vault] couldn't read the separate branches of other PCs:", error);
    }
  }

  /** Lo que dicen las otras PCs de sus ramas: se avisa solo si cambio. */
  private setPeerWorktrees(lists: PeerWorktree[][]): void {
    const text = JSON.stringify(lists);
    if (this.worktrees === null || text === this.peerWorktrees) return;
    this.peerWorktrees = text;
    this.worktrees.target.onPeers(lists);
  }

  private refuseWhileMoving(): void {
    if (this.writer.snapshot().activity === 'moving') {
      throw new VaultError(serverText('vaultMoving'));
    }
  }

  private labelOf(agent: SessionAgentId): string {
    if (isImportedAgentId(agent)) return IMPORTED_AGENT_LABELS[agent];
    return this.options.agents.get(agent)?.adapter.label ?? agent;
  }

  /** `<aaaa-mm-dd> <titulo saneado> [<agent>] <id8>.md`, sin repetir dentro de la misma exportacion. */
  private exportFileName(summary: SessionSummary, taken: Set<string>): string {
    const base = `${formatFileDay(summary.updatedAt)} ${sanitizeFileName(summary.title, 60)} [${summary.agent}] ${sanitizeFileName(summary.sessionId.slice(0, 8), 8)}`;
    let name = `${base}.md`;
    for (let copy = 2; taken.has(name.toLowerCase()); copy += 1) name = `${base} ${copy}.md`;
    taken.add(name.toLowerCase());
    return name;
  }

  /** El Markdown de una sesion para exportar, o null si no hay de donde leerla. */
  private async renderForExport(summary: SessionSummary): Promise<string | null> {
    const { agents, catalog } = this.options;
    const { agent, sessionId } = summary;
    const assetLink = (asset: string): string => `../../sessions/${agent}/${sessionId}.assets/${asset}`;
    const fromCopy = async (header: VaultHeader): Promise<string> =>
      renderSessionMarkdown(header, await collect(catalog.readBody(agent, sessionId)), {
        agentLabel: this.labelOf(agent),
        assetLink,
        fromCopy: true,
      });

    if (summary.storage === 'vault' || isImportedAgentId(agent)) {
      const header = catalog.header(agent, sessionId);
      return header === null ? null : fromCopy(header);
    }

    const native = this.options.index
      .nativeSessions()
      .find((session) => session.agent === agent && session.summary.sessionId === sessionId);
    if (native === undefined) return null;
    const history = agents.adapter(native.agent).history;

    const item = await history.item(native.ref);
    const header = catalog.header(agent, sessionId);
    if (item !== null && copyMatchesOrigin(header, item, this.writer.getRevision()) && header !== null) {
      return fromCopy(header);
    }
    if (history.wholeRead !== true) return null;

    const limits = vaultEventLimits(this.options.settings.get().vault.toolResultMaxChars);
    const whole = await readWholeSession(history, { cwd: summary.cwd, sessionId }, limits);
    if (whole === null || whole.events.length === 0) return null;

    const live = buildHeader({
      agent,
      sessionId,
      cwd: native.cwd ?? '',
      group: native.cwd === null ? native.group : null,
      title: summary.title,
      titleSource: summary.titleSource,
      createdAt: null,
      updatedAt: summary.updatedAt,
      cliVersionAtCopy: agents.get(native.agent)?.location?.version ?? null,
      partial: false,
      stepCount: null,
      usage: whole.usage,
      source: {
        kind: 'native',
        mtimeMs: item?.mtimeMs ?? summary.updatedAt,
        sizeBytes: item?.sizeBytes ?? summary.sizeBytes,
        writerRevision: this.writer.getRevision(),
      },
      writtenAt: this.now(),
      eventCount: whole.events.length,
      documentCount: 0,
      imageCount: 0,
    });
    // Sin imagenes: leerlas es lo caro, y exportar no escribe la copia.
    const lines: VaultBodyLine[] = whole.events.map((event) => ({
      kind: 'event',
      event,
      images: event.parts.flatMap((part) =>
        part.kind === 'image' ? [{ index: part.index, source: part.source, mediaType: part.mediaType, asset: null, bytes: 0 }] : [],
      ),
    }));
    return renderSessionMarkdown(live, lines, { agentLabel: this.labelOf(agent), assetLink, fromCopy: false });
  }

  private onIndexStatus(status: IndexStatus): void {
    if (this.disposed || status.state !== 'ready' || !this.passOnReady) return;
    if (!this.options.settings.get().vault.enabled) return;
    this.passOnReady = false;
    this.nativeSignature = this.signature();
    void this.writer.pass();
  }

  private onIndexProjects(replace: boolean): void {
    if (this.disposed || !replace || this.passOnReady) return;
    if (this.options.index.getStatus().state !== 'ready') return;
    if (!this.options.settings.get().vault.enabled) {
      this.nativeSignature = null;
      return;
    }
    const signature = this.signature();
    if (signature === this.nativeSignature) return;
    this.nativeSignature = signature;
    this.writer.requestPass();
  }

  /** Lo que decide si hay algo nativo nuevo que copiar: cada sesion, su fecha, su tamano y si esta archivada. */
  private signature(): string {
    const parts: string[] = [];
    for (const session of this.options.index.nativeSessions()) {
      const { sessionId, updatedAt, sizeBytes } = session.summary;
      parts.push(`${session.agent}/${sessionId}/${updatedAt}/${sizeBytes}/${this.options.archived.has(sessionId) ? 1 : 0}`);
    }
    return parts.join('\n');
  }

  private scheduleStatus(): void {
    if (this.disposed || this.statusTimer !== null) return;
    const wait = this.lastStatusAt + STATUS_INTERVAL_MS - this.now();
    if (wait <= 0) {
      this.emitStatus();
      return;
    }
    this.statusTimer = this.timers.set(() => {
      this.statusTimer = null;
      this.emitStatus();
    }, wait);
  }

  private emitStatus(): void {
    if (this.disposed) return;
    this.lastStatusAt = this.now();
    const status = this.status();
    for (const listener of [...this.statusListeners]) {
      try {
        listener(status);
      } catch (error) {
        this.log.warn('[vault] a status listener threw:', error);
      }
    }
  }
}
