/**
 * Las notas que dos PCs tienen, al dia en las dos (§13.16).
 *
 * Importar (Hito 59) trae una nota una vez. Desde ahi es la misma en las dos
 * PCs, y lo que se edita en una llega a la otra: se compara la lista que publico
 * esta PC con la que publico cada otra, y la nota que cambio alla se cambia aca.
 * Nunca hacen falta las dos abiertas: lo que viaja son las dos listas.
 *
 * Lo que no es evidente:
 *
 *  - **Cada nota publicada dice que ediciones incluye** (`version`): cuantas hizo
 *    cada PC. Si la de la otra incluye todas las de esta, se toma la suya; si la
 *    de esta incluye todas las de la otra, la toma la otra; si a cada una le falta
 *    alguna, cambiaron las dos. "La ultima version que tuvieron igual" no alcanza:
 *    quien edita en la escritorio, sigue en la laptop y vuelve a la escritorio no
 *    paso nunca por un momento en que las dos listas dijeran lo mismo.
 *  - **Si cambiaron las dos, se juntan por lineas** (`note-text-merge.ts`) contra la
 *    version de la que salieron las dos, que esta PC guarda (`notes-sync.json`).
 *    Si chocan, o si esa version ya no se tiene, queda la mas nueva y la otra va a
 *    una nota aparte. Nada se pierde.
 *  - **Las dos PCs tienen que llegar a lo mismo** aunque cada una lo resuelva por
 *    su lado: la junta ordena por fecha, no por "la mia y la tuya", y la nota
 *    aparte tiene un id que sale de su contenido.
 *  - **Sin ediciones en comun** (la primera vez, o la otra PC con una version
 *    anterior de la app, que no publica `version`) vale la ultima version que se
 *    vio igual en esa PC; sin ninguna, gana la mas nueva. Lo de antes siempre se
 *    puede deshacer (`NotesStore.undo`).
 *  - **Una nota mas vieja que la que se anoto no es una edicion**: es un
 *    `notes.json` repuesto a mano. `updatedAt` siempre crece al editar
 *    (`notes-store.ts`), asi que una edicion de verdad es siempre posterior.
 *  - **Lo que se sabe se anota despues de que la nota esta en disco, y antes de
 *    publicar la lista que lo dice.** Al reves, un corte en el medio dejaria una
 *    version con dos contenidos.
 *  - **No se toca una nota que se esta escribiendo** (`EDIT_HOLD_MS`), ni una que
 *    cambio despues de publicarse: se mira en la vuelta siguiente.
 *  - **Cerrar no viaja**: cerrar borra, y nada se borra solo. La nota lo dice
 *    (`closedElsewhere`) y quien decide es el usuario.
 *
 * Nada de esto lee una carpeta de una CLI ni escribe en un proyecto.
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  MAX_NOTE_FILES,
  MAX_NOTE_IMAGES,
  MAX_NOTE_TEXT_CHARS,
  isNotesSourceId,
  isValidNoteId,
  type Note,
  type VaultNoteClosed,
} from '@agent-workbench/shared';
import { isBlockedExtension, safeFileName } from '../attachments.js';
import { detectImageFormat } from '../image-signature.js';
import { mergeNoteTexts } from '../note-text-merge.js';
import type { IncomingNote, NoteExpectation, NoteReplacement, NotesImportResult } from '../notes-store.js';
import { NOTES_ASSET_NAME_PATTERN } from './paths.js';
import {
  parseNoteVector,
  readAsset,
  type NoteVector,
  type NotesCopy,
  type NotesCopyFile,
  type NotesCopyImage,
  type NotesCopyNote,
} from './notes-copy.js';
import { DEFAULT_WRITE_DEPS, writeFileAtomic, type VaultWriteDeps } from './write.js';

/** Cuanto tiene que llevar una nota sin teclearse aca para cambiarla con lo que llego. */
export const EDIT_HOLD_MS = 30_000;
/** Cuantas versiones de cada nota se guardan para juntar, y cuanto texto: lo mas viejo se olvida. */
export const MAX_VERSIONS = 30;
export const MAX_VERSIONS_CHARS = 600_000;

const STATE_VERSION = 1;
const STATE_MAX_BYTES = 256 * 1024 * 1024;
const MAX_KEPT = 1_000;

/** Lo que dice una nota, sin sus ids: cada PC tiene los suyos. Lo mismo en dos PCs es la misma version. */
export interface NoteContent {
  text: string;
  images: Array<Pick<NotesCopyImage, 'mediaType' | 'bytes' | 'asset'>>;
  files: Array<Pick<NotesCopyFile, 'name' | 'bytes' | 'asset'>>;
}

export interface NoteVersion extends NoteContent {
  updatedAt: number;
}

/** Una version con las ediciones que incluye. */
export interface StampedVersion extends NoteVersion {
  vector: NoteVector;
}

// ---- Que ediciones incluye cada version -----------------------------------------

/** `before`: a `b` no le falta ninguna de `a`, y a `a` si le falta alguna de `b`. */
export function compareVectors(a: NoteVector, b: NoteVector): 'equal' | 'before' | 'after' | 'concurrent' {
  let behind = false;
  let ahead = false;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const mine = a[key] ?? 0;
    const theirs = b[key] ?? 0;
    if (mine < theirs) behind = true;
    else if (mine > theirs) ahead = true;
  }
  if (behind) return ahead ? 'concurrent' : 'before';
  return ahead ? 'after' : 'equal';
}

export function joinVectors(a: NoteVector, b: NoteVector): NoteVector {
  const joined: NoteVector = { ...a };
  for (const [key, count] of Object.entries(b)) joined[key] = Math.max(joined[key] ?? 0, count);
  return joined;
}

/** Las ediciones que incluyen las dos. */
export function commonVector(a: NoteVector, b: NoteVector): NoteVector {
  const common: NoteVector = {};
  for (const [key, count] of Object.entries(a)) if (key in b) common[key] = Math.min(count, b[key] ?? 0);
  return common;
}

/** Una edicion mas de una PC. `atLeast`: la ultima que se sabe que publico, para no repetir un numero. */
export function bumpVector(vector: NoteVector, sourceId: string, atLeast = 0): NoteVector {
  return { ...vector, [sourceId]: Math.max(vector[sourceId] ?? 0, atLeast) + 1 };
}

/** Alguna PC cuenta en las dos: una sale de la otra, o las dos de una misma. */
const related = (a: NoteVector, b: NoteVector): boolean => Object.keys(a).some((key) => key in b);

// ---- Comparar y juntar ----------------------------------------------------------

/** Dos notas dicen lo mismo si coincide esto: el texto, y sus imagenes y archivos por contenido y en orden. */
export function contentKey(note: NoteContent): string {
  return JSON.stringify([
    note.text,
    note.images.map((image) => image.asset),
    note.files.map((file) => [file.name, file.asset]),
  ]);
}

const sameContent = (a: NoteContent, b: NoteContent): boolean => contentKey(a) === contentKey(b);

/** La mas nueva de dos versiones. Con la misma fecha decide el contenido: las dos PCs tienen que elegir la misma. */
function isNewer(a: NoteVersion, b: NoteVersion): boolean {
  return a.updatedAt !== b.updatedAt ? a.updatedAt > b.updatedAt : contentKey(a) > contentKey(b);
}

function contentOf(note: NoteContent): NoteContent {
  return {
    text: note.text,
    images: note.images.map(({ mediaType, bytes, asset }) => ({ mediaType, bytes, asset })),
    files: note.files.map(({ name, bytes, asset }) => ({ name, bytes, asset })),
  };
}

function versionOf(note: NoteVersion): NoteVersion {
  return { ...contentOf(note), updatedAt: note.updatedAt };
}

/** Lo que las dos dejaron y lo que cada una agrego; lo que una quito, se va. Primero el orden de `older`. */
function mergeItems<T>(base: readonly T[], older: readonly T[], newer: readonly T[], keyOf: (item: T) => string): T[] {
  // La misma imagen dos veces en una nota son dos: la segunda se llama distinto.
  const keyed = (items: readonly T[]): Array<[string, T]> => {
    const seen = new Map<string, number>();
    return items.map((item) => {
      const key = keyOf(item);
      const count = seen.get(key) ?? 0;
      seen.set(key, count + 1);
      return [`${count}:${key}`, item];
    });
  };
  const inBase = new Set(keyed(base).map(([key]) => key));
  const olderItems = keyed(older);
  const newerItems = keyed(newer);
  const inOlder = new Set(olderItems.map(([key]) => key));
  const inNewer = new Set(newerItems.map(([key]) => key));
  return [
    ...olderItems.filter(([key]) => inNewer.has(key) || !inBase.has(key)),
    ...newerItems.filter(([key]) => !inOlder.has(key) && !inBase.has(key)),
  ].map(([, item]) => item);
}

/** Las dos versiones juntas, desde la que tenian en comun; null si chocan o no caben en una nota. */
export function mergeVersions(base: NoteContent, a: NoteVersion, b: NoteVersion): NoteContent | null {
  const [older, newer] = isNewer(a, b) ? [b, a] : [a, b];
  const text = mergeNoteTexts(base.text, older.text, newer.text);
  if (text === null || text.length > MAX_NOTE_TEXT_CHARS) return null;
  const images = mergeItems(base.images, older.images, newer.images, (image) => image.asset);
  const files = mergeItems(base.files, older.files, newer.files, (file) => `${file.asset} ${file.name}`);
  if (images.length > MAX_NOTE_IMAGES || files.length > MAX_NOTE_FILES) return null;
  return contentOf({ text, images, files });
}

export type NoteDecision =
  /** Nada que hacer aca: la otra no cambio, o es ella la que tiene que tomar la de esta. */
  | { kind: 'none' }
  /** Las dos dicen lo mismo. */
  | { kind: 'same' }
  /** Cambio solo la otra. */
  | { kind: 'adopt' }
  /** Cambiaron las dos y se pueden juntar. */
  | { kind: 'merge'; content: NoteContent }
  /** Cambiaron las dos en lo mismo: cual queda en la nota, y la otra va aparte. */
  | { kind: 'clash'; winner: 'local' | 'remote' };

function bothChanged(local: NoteVersion, remote: NoteVersion, base: NoteContent | null): NoteDecision {
  const content = base === null ? null : mergeVersions(base, local, remote);
  if (content === null) return { kind: 'clash', winner: isNewer(remote, local) ? 'remote' : 'local' };
  // Juntas dan la de la otra: aca no habia nada que ella no tuviera.
  return sameContent(content, remote) ? { kind: 'adopt' } : { kind: 'merge', content };
}

/**
 * Que hacer con una nota que tienen las dos PCs, por las ediciones que incluye
 * cada una. `history`: las versiones que conoce esta PC, la ultima al final. Pura.
 */
export function decideByVersion(local: StampedVersion, remote: StampedVersion, history: readonly StampedVersion[]): NoteDecision {
  if (sameContent(local, remote)) return { kind: 'same' };
  const order = compareVectors(local.vector, remote.vector);
  if (order === 'after') return { kind: 'none' };
  if (order === 'before') return { kind: 'adopt' };
  // La version que las dos incluyen, exacta. Desde una mas vieja, lo que se borro despues de ella volveria.
  const common = commonVector(local.vector, remote.vector);
  const base = [...history].reverse().find((version) => compareVectors(version.vector, common) === 'equal');
  return bothChanged(local, remote, base ?? null);
}

/**
 * Lo mismo sin ediciones en comun: la primera vez, o con una PC que no las
 * publica. `base`: la ultima version que se vio igual en esa PC, o null. Pura.
 */
export function decideByBase(local: NoteVersion, remote: NoteVersion, base: NoteVersion | null): NoteDecision {
  if (sameContent(local, remote)) return { kind: 'same' };
  if (base === null) return { kind: remote.updatedAt > local.updatedAt ? 'adopt' : 'none' };
  if (remote.updatedAt <= base.updatedAt || sameContent(remote, base)) return { kind: 'none' };
  if (local.updatedAt <= base.updatedAt || sameContent(local, base)) return { kind: 'adopt' };
  return bothChanged(local, remote, base);
}

/** El id de la nota aparte de un choque. Sale de lo que dice: las dos PCs arman la misma. */
export function clashNoteId(noteId: string, loser: NoteContent): string {
  const hash = createHash('sha256').update(`${noteId}\n${contentKey(loser)}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}

/** Las notas de esta PC que otra cerro, una vez cada una, menos las que el usuario dijo conservar. */
export function closedElsewhere(own: readonly string[], peers: readonly NotesCopy[], kept: ReadonlySet<string>): VaultNoteClosed[] {
  const out: VaultNoteClosed[] = [];
  for (const noteId of own) {
    if (kept.has(noteId)) continue;
    const peer = peers.find((copy) => copy.closed.includes(noteId));
    if (peer !== undefined) out.push({ noteId, host: peer.host });
  }
  return out;
}

// ---- Lo que esta PC sabe ------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

function parseVersion(value: unknown): NoteVersion | null {
  if (!isRecord(value)) return null;
  const { text, images, files, updatedAt } = value;
  if (typeof text !== 'string' || text.length > MAX_NOTE_TEXT_CHARS) return null;
  if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || !Array.isArray(images) || !Array.isArray(files)) return null;
  const version: NoteVersion = { text, images: [], files: [], updatedAt };
  for (const image of images) {
    if (!isRecord(image)) return null;
    const { mediaType, bytes, asset } = image;
    if (typeof mediaType !== 'string' || !isCount(bytes) || typeof asset !== 'string' || !NOTES_ASSET_NAME_PATTERN.test(asset)) return null;
    version.images.push({ mediaType, bytes, asset });
  }
  for (const file of files) {
    if (!isRecord(file)) return null;
    const { name, bytes, asset } = file;
    if (typeof name !== 'string' || !isCount(bytes) || typeof asset !== 'string' || !NOTES_ASSET_NAME_PATTERN.test(asset)) return null;
    version.files.push({ name, bytes, asset });
  }
  return version;
}

function parseStamped(value: unknown): StampedVersion | null {
  const version = parseVersion(value);
  const vector = isRecord(value) ? parseNoteVector(value['vector']) : null;
  return version === null || vector === null ? null : { ...version, vector };
}

/**
 * Lo que esta PC sabe de las notas que comparte: las ultimas versiones de cada
 * una con las ediciones que incluyen, la ultima que se vio igual en cada otra PC,
 * y las que se cerraron en otra y aca se conservan. Un archivo de una version que
 * no se conoce no se lee ni se pisa: se sigue en memoria.
 */
export class NotesSyncState {
  private readonly versions = new Map<string, StampedVersion[]>();
  /** Por PC y por nota. Con las ediciones que incluye, si esa PC las dice; vacias si no. */
  private readonly bases = new Map<string, Map<string, StampedVersion>>();
  private keptIds: string[] = [];
  private dirty = false;
  private locked = false;
  /** Las escrituras van en fila. */
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly writeDeps: VaultWriteDeps = DEFAULT_WRITE_DEPS,
  ) {}

  async load(): Promise<void> {
    let parsed: unknown;
    try {
      const info = await stat(this.file);
      if (!info.isFile() || info.size > STATE_MAX_BYTES) return;
      parsed = JSON.parse(await readFile(this.file, 'utf8'));
    } catch {
      // Primer arranque, o ilegible: lo publicado en el respaldo dice que ediciones incluye cada nota.
      return;
    }
    if (!isRecord(parsed)) return;
    if (parsed['version'] !== STATE_VERSION) {
      this.locked = true;
      return;
    }
    const { notes, peers, kept } = parsed;
    for (const [noteId, value] of Object.entries(isRecord(notes) ? notes : {})) {
      if (!isValidNoteId(noteId) || !Array.isArray(value)) continue;
      const known = value.map(parseStamped).filter((version): version is StampedVersion => version !== null);
      if (known.length > 0) this.versions.set(noteId, known.slice(-MAX_VERSIONS));
    }
    for (const [sourceId, value] of Object.entries(isRecord(peers) ? peers : {})) {
      if (!isNotesSourceId(sourceId) || !isRecord(value)) continue;
      const known = new Map<string, StampedVersion>();
      for (const [noteId, entry] of Object.entries(value)) {
        const base = isValidNoteId(noteId) ? parseVersion(entry) : null;
        const vector = isRecord(entry) ? parseNoteVector(entry['vector']) : null;
        if (base !== null) known.set(noteId, { ...base, vector: vector ?? {} });
      }
      this.bases.set(sourceId, known);
    }
    this.keptIds = (Array.isArray(kept) ? kept : []).filter((id): id is string => typeof id === 'string' && isValidNoteId(id)).slice(-MAX_KEPT);
  }

  /** Las versiones de una nota, la de ahora al final. */
  history(noteId: string): readonly StampedVersion[] {
    return this.versions.get(noteId) ?? [];
  }

  /** La version que esta PC publico o tomo por ultima vez. */
  current(noteId: string): StampedVersion | null {
    return this.history(noteId).at(-1) ?? null;
  }

  /** Esta version es la de ahora. Con el mismo contenido que la de antes, solo suma ediciones. */
  record(noteId: string, version: StampedVersion): void {
    const known = [...this.history(noteId)];
    const last = known.at(-1);
    if (last !== undefined && sameContent(last, version) && compareVectors(last.vector, version.vector) === 'equal' && last.updatedAt === version.updatedAt) return;
    if (last !== undefined && sameContent(last, version)) known.pop();
    known.push({ ...versionOf(version), vector: { ...version.vector } });
    this.versions.set(noteId, trimmed(known));
    this.dirty = true;
  }

  /** Esta version existe en otra PC: si la otra sigue desde ahi, es de donde salen las dos. No es la de ahora. */
  learn(noteId: string, version: StampedVersion): void {
    const known = [...this.history(noteId)];
    if (known.some((entry) => sameContent(entry, version) && compareVectors(entry.vector, version.vector) === 'equal')) return;
    known.splice(Math.max(0, known.length - 1), 0, { ...versionOf(version), vector: { ...version.vector } });
    this.versions.set(noteId, trimmed(known));
    this.dirty = true;
  }

  /**
   * Las ediciones que incluye una nota que se esta por publicar: las de la version
   * anotada, y una mas de esta PC si su contenido cambio. `published`: como esta en
   * la lista de esta PC en el respaldo, que las repone si este archivo se perdio.
   */
  stamp(sourceId: string, note: NotesCopyNote, published: NotesCopyNote | null): NoteVector {
    const { noteId } = note;
    if (this.current(noteId) === null && published?.version !== undefined) {
      this.record(noteId, { ...versionOf(published), vector: published.version });
    }
    const current = this.current(noteId);
    if (current !== null && sameContent(current, note) && Object.keys(current.vector).length > 0) return current.vector;
    if (current !== null && !sameContent(current, note) && note.updatedAt <= current.updatedAt) {
      // Mas vieja que la anotada: no es una edicion. Es una version de antes, si se la conoce.
      return [...this.history(noteId)].reverse().find((version) => sameContent(version, note))?.vector ?? {};
    }
    const vector = bumpVector(current?.vector ?? {}, sourceId, published?.version?.[sourceId] ?? 0);
    this.record(noteId, { ...versionOf(note), vector });
    return vector;
  }

  /** La ultima version que se vio en otra PC y que esta incluye. */
  base(sourceId: string, noteId: string): StampedVersion | null {
    return this.bases.get(sourceId)?.get(noteId) ?? null;
  }

  setBase(sourceId: string, noteId: string, version: StampedVersion): void {
    const known = this.bases.get(sourceId) ?? new Map<string, StampedVersion>();
    this.bases.set(sourceId, known);
    const before = known.get(noteId);
    if (
      before !== undefined &&
      before.updatedAt === version.updatedAt &&
      sameContent(before, version) &&
      compareVectors(before.vector, version.vector) === 'equal'
    ) {
      return;
    }
    known.set(noteId, { ...versionOf(version), vector: { ...version.vector } });
    this.dirty = true;
  }

  /**
   * De donde pueden haber salido esta version y la de otra PC: las ultimas de
   * aca, y la ultima que se vio en cada una, que no se olvida por mas que aca se
   * edite mucho.
   */
  ancestors(noteId: string): StampedVersion[] {
    const seen = [...this.bases.values()].flatMap((known) => {
      const base = known.get(noteId);
      return base === undefined ? [] : [base];
    });
    return [...seen, ...this.history(noteId)];
  }

  /** Olvida las notas que esta PC ya no tiene. */
  prune(own: ReadonlySet<string>): void {
    for (const known of [this.versions, ...this.bases.values()]) {
      for (const noteId of [...known.keys()]) {
        if (own.has(noteId)) continue;
        known.delete(noteId);
        this.dirty = true;
      }
    }
    const kept = this.keptIds.filter((id) => own.has(id));
    if (kept.length === this.keptIds.length) return;
    this.keptIds = kept;
    this.dirty = true;
  }

  kept(): ReadonlySet<string> {
    return new Set(this.keptIds);
  }

  keep(noteId: string): void {
    if (this.keptIds.includes(noteId)) return;
    this.keptIds = [...this.keptIds, noteId].slice(-MAX_KEPT);
    this.dirty = true;
  }

  /** Escribe lo que cambio. Lanza si el disco no lo toma: se vuelve a intentar en la siguiente. */
  save(): Promise<void> {
    const run = this.saving.then(() => this.saveNow());
    this.saving = run.catch(() => undefined);
    return run;
  }

  private async saveNow(): Promise<void> {
    if (!this.dirty || this.locked) return;
    this.dirty = false;
    try {
      await mkdir(path.dirname(this.file), { recursive: true });
      const peers = Object.fromEntries([...this.bases].map(([sourceId, known]) => [sourceId, Object.fromEntries(known)]));
      await writeFileAtomic(
        this.file,
        `${JSON.stringify({ version: STATE_VERSION, notes: Object.fromEntries(this.versions), peers, kept: this.keptIds })}\n`,
        this.writeDeps,
      );
    } catch (error) {
      this.dirty = true;
      throw error;
    }
  }
}

/** Las mas nuevas que entran en los dos topes; la de ahora siempre. */
function trimmed(versions: StampedVersion[]): StampedVersion[] {
  const out: StampedVersion[] = [];
  let chars = 0;
  for (const version of [...versions].reverse()) {
    chars += version.text.length;
    if (out.length > 0 && (out.length >= MAX_VERSIONS || chars > MAX_VERSIONS_CHARS)) break;
    out.unshift(version);
  }
  return out;
}

// ---- Ponerlas al dia ----------------------------------------------------------

/** Lo que se usa del almacen de notas. */
export interface NotesSyncStore {
  get(noteId: string): Note | null;
  list(): Note[];
  knownIds(): Set<string>;
  hasRoom(): boolean;
  lastEditAt(noteId: string): number;
  readAttachment(entry: { kind: 'image'; image: Note['images'][number] } | { kind: 'file'; file: NonNullable<Note['files']>[number] }): Promise<Buffer | null>;
  importNotes(incoming: readonly IncomingNote[]): Promise<NotesImportResult>;
  replace(noteId: string, expected: NoteExpectation, next: NoteReplacement, origin: { host: string }): Promise<boolean>;
  flush(): Promise<boolean>;
}

export interface NotesSyncInput {
  /** La carpeta del respaldo, de donde salen las imagenes y archivos que faltan. */
  dir: string;
  /** Esta PC: con que id cuenta sus ediciones, y su nombre para decir de quien era la version que queda aparte. */
  self: { sourceId: string; host: string };
  /** La lista que publico esta PC, al dia: la que compara la otra. */
  own: readonly NotesCopyNote[];
  peers: readonly NotesCopy[];
  store: NotesSyncStore;
  state: NotesSyncState;
  now: number;
}

export interface NotesSyncResult {
  /** Las notas que cambiaron con lo de otra PC. */
  updated: string[];
  /** Las versiones que quedaron en una nota aparte. */
  apart: string[];
  /** Las que se estan escribiendo aca: se miran en la vuelta siguiente. */
  waiting: number;
  /** Las que esperan una imagen o un archivo que todavia no llego. */
  incomplete: number;
}

/**
 * El reemplazo de una nota: lo que ya tiene, por su id; lo demas, leido del
 * respaldo. Con lo que va a quedar de verdad: una imagen que no es imagen o un
 * ejecutable no entran. null si falta algo por llegar.
 */
async function replacementFor(
  dir: string,
  local: NotesCopyNote,
  next: NoteContent,
  updatedAt: number,
): Promise<{ replacement: NoteReplacement; applied: NoteContent } | null> {
  const replacement: NoteReplacement = { text: next.text, images: [], files: [], updatedAt };
  const applied: NoteContent = { text: next.text, images: [], files: [] };
  // Cada imagen de aca se usa una vez: la misma dos veces en la nota son dos archivos.
  const freeImages = [...local.images];
  for (const image of next.images) {
    const at = freeImages.findIndex((entry) => entry.asset === image.asset);
    const [kept] = at === -1 ? [] : freeImages.splice(at, 1);
    if (kept !== undefined) {
      replacement.images.push({ imageId: kept.imageId });
    } else {
      const bytes = await readAsset(dir, image.asset, image.bytes);
      if (bytes === null) return null;
      const format = detectImageFormat(bytes);
      if (format === null) continue;
      replacement.images.push({ mediaType: format.mediaType, bytes });
    }
    applied.images.push({ mediaType: image.mediaType, bytes: image.bytes, asset: image.asset });
  }
  const freeFiles = [...local.files];
  for (const file of next.files) {
    const at = freeFiles.findIndex((entry) => entry.asset === file.asset && entry.name === file.name);
    const [kept] = at === -1 ? [] : freeFiles.splice(at, 1);
    if (kept !== undefined) {
      replacement.files.push({ fileId: kept.fileId });
    } else {
      if (isBlockedExtension(safeFileName(file.name))) continue;
      const bytes = await readAsset(dir, file.asset, file.bytes);
      if (bytes === null) return null;
      replacement.files.push({ name: file.name, bytes });
    }
    applied.files.push({ name: file.name, bytes: file.bytes, asset: file.asset });
  }
  return { replacement, applied };
}

/** La version de esta PC que choco, con sus bytes, para la nota aparte. */
async function ownVersion(store: NotesSyncStore, note: Note): Promise<Pick<IncomingNote, 'images' | 'files'>> {
  const images: IncomingNote['images'] = [];
  for (const image of note.images) {
    const bytes = await store.readAttachment({ kind: 'image', image });
    if (bytes !== null) images.push({ mediaType: image.mediaType, bytes });
  }
  const files: IncomingNote['files'] = [];
  for (const file of note.files ?? []) {
    const bytes = await store.readAttachment({ kind: 'file', file });
    if (bytes !== null) files.push({ name: file.name, bytes });
  }
  return { images, files };
}

/** La version de la otra PC que choco, con sus bytes. null si falta algo por llegar. */
async function remoteVersion(dir: string, remote: NotesCopyNote): Promise<Pick<IncomingNote, 'images' | 'files'> | null> {
  const images: IncomingNote['images'] = [];
  for (const image of remote.images) {
    const bytes = await readAsset(dir, image.asset, image.bytes);
    if (bytes === null) return null;
    images.push({ mediaType: image.mediaType, bytes });
  }
  const files: IncomingNote['files'] = [];
  for (const file of remote.files) {
    const bytes = await readAsset(dir, file.asset, file.bytes);
    if (bytes === null) return null;
    files.push({ name: file.name, bytes });
  }
  return { images, files };
}

/**
 * Pone al dia las notas que esta PC y las otras tienen. Cambia solo el almacen de
 * notas y lo que se sabe de ellas; lo que cambia aca sale despues en la lista de
 * esta PC, como cualquier edicion.
 */
export async function syncNotes(input: NotesSyncInput): Promise<NotesSyncResult> {
  const { dir, self, own, peers, store, state, now } = input;
  const result: NotesSyncResult = { updated: [], apart: [], waiting: 0, incomplete: 0 };
  // Con algo sin escribir no se anota nada: ver arriba.
  if (!(await store.flush())) return result;

  const byId = new Map(own.map((note) => [note.noteId, note]));
  const touched = new Set<string>();

  for (const peer of peers) {
    for (const remote of peer.notes) {
      const { noteId } = remote;
      const local = byId.get(noteId);
      const note = store.get(noteId);
      // La que esta PC no tiene se ofrece con Importar; la que cambio despues de publicarse, en la vuelta siguiente.
      if (local === undefined || note === null || touched.has(noteId)) continue;
      if (note.text !== local.text || note.updatedAt !== local.updatedAt) continue;

      const current = state.current(noteId);
      const mine: StampedVersion = {
        ...versionOf(local),
        // Lo que se supo despues de publicar ya esta en la anotada, si es la misma.
        vector: current !== null && sameContent(current, local) ? current.vector : local.version ?? {},
      };
      const theirs: StampedVersion = { ...versionOf(remote), vector: remote.version ?? {} };
      const byVersion = related(mine.vector, theirs.vector);
      const decision = byVersion
        ? decideByVersion(mine, theirs, state.ancestors(noteId))
        : decideByBase(mine, theirs, state.base(peer.sourceId, noteId));
      if (decision.kind === 'none') {
        // Una de antes de esta: si la otra sigue desde ahi, de ahi salen las dos.
        if (byVersion) state.setBase(peer.sourceId, noteId, theirs);
        continue;
      }

      const joined = joinVectors(mine.vector, theirs.vector);
      /** Lo que queda en esta PC, y que de la otra ya se vio. */
      const settle = (content: NoteContent, updatedAt: number, vector: NoteVector): void => {
        if (Object.keys(theirs.vector).length > 0) state.learn(noteId, theirs);
        state.record(noteId, { ...contentOf(content), updatedAt, vector });
        state.setBase(peer.sourceId, noteId, { ...theirs, updatedAt: Math.min(updatedAt, theirs.updatedAt) });
      };

      // Las dos dicen lo mismo, o esta ya tiene todo lo de la otra y ella tomara la de esta.
      if (decision.kind === 'same' || (decision.kind === 'merge' && sameContent(decision.content, mine))) {
        settle(mine, mine.updatedAt, joined);
        continue;
      }

      if (now - store.lastEditAt(noteId) < EDIT_HOLD_MS) {
        result.waiting += 1;
        continue;
      }

      if (decision.kind === 'clash') {
        const outcome = await setApart(input, peer, local, remote, note, decision.winner);
        if (outcome === 'incomplete') result.incomplete += 1;
        if (typeof outcome !== 'object') continue;
        result.apart.push(outcome.noteId);
        if (decision.winner === 'local') {
          if (await store.flush()) settle(mine, mine.updatedAt, joined);
          continue;
        }
      }

      const merged = decision.kind === 'merge';
      const next = await replacementFor(dir, local, merged ? decision.content : theirs, Math.max(mine.updatedAt, theirs.updatedAt) + (merged ? 1 : 0));
      if (next === null) {
        result.incomplete += 1;
        continue;
      }
      const expected: NoteExpectation = { text: local.text, updatedAt: local.updatedAt };
      if (!(await store.replace(noteId, expected, next.replacement, { host: peer.host }))) continue;
      touched.add(noteId);
      result.updated.push(noteId);
      if (!(await store.flush())) continue;
      // Un contenido que la otra no tiene tal cual es una edicion de esta: con sus mismas ediciones serian dos contenidos para una version.
      const exact = remote.version !== undefined && sameContent(next.applied, theirs);
      settle(next.applied, next.replacement.updatedAt, exact ? joined : bumpVector(joined, self.sourceId));
    }
  }

  state.prune(new Set(store.list().map((note) => note.noteId)));
  await state.save();
  return result;
}

/**
 * Deja en una nota aparte la version que no queda. Con el mismo id que le pondria
 * la otra PC: si ya esta (o se cerro aca), no se repite. `full`: no cabe otra nota
 * y entonces no se toca nada; `incomplete`: falta algo por llegar.
 */
async function setApart(
  input: NotesSyncInput,
  peer: NotesCopy,
  local: NotesCopyNote,
  remote: NotesCopyNote,
  note: Note,
  winner: 'local' | 'remote',
): Promise<{ noteId: string } | 'full' | 'incomplete'> {
  const { dir, store, self } = input;
  const loser = winner === 'remote' ? local : remote;
  const noteId = clashNoteId(local.noteId, loser);
  if (store.knownIds().has(noteId)) return { noteId };
  if (!store.hasRoom()) return 'full';
  const attachments = winner === 'remote' ? await ownVersion(store, note) : await remoteVersion(dir, remote);
  if (attachments === null) return 'incomplete';
  const { imported } = await store.importNotes([
    {
      noteId,
      text: loser.text,
      createdAt: loser.createdAt,
      updatedAt: loser.updatedAt,
      ...attachments,
      clash: { host: winner === 'remote' ? self.host : peer.host },
    },
  ]);
  return imported === 1 ? { noteId } : 'full';
}
