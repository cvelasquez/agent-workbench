/**
 * Las notas sueltas en el respaldo (hito 59, §13.16).
 *
 * Cada PC copia sus notas (§6.6) a `notes/<equipo>-<hash8>/notes.json`, y sus
 * imagenes y archivos a `notes/assets/<sha256>.<ext>`. Otra PC con el mismo
 * respaldo las lista y, si el usuario lo pide, las importa.
 *
 * Lo que no es evidente:
 *
 *  - **Una lista por PC, los archivos una vez por contenido.** Un solo
 *    `notes.json` para las dos PCs se pisaria por el sincronizador. Los assets
 *    se nombran por el hash de sus bytes: una nota importada que vuelve a la
 *    copia de la otra PC no los guarda dos veces, y dos PCs que escriben el
 *    mismo nombre escriben los mismos bytes.
 *  - **La lista es la foto de hoy**: una nota cerrada sale de la copia de su PC,
 *    y su id queda en `closed`: asi la otra PC, que la tiene, distingue "se cerro
 *    alla" de "alla no estuvo nunca". Los assets no se borran nunca (D5).
 *  - **Cada nota dice que ediciones incluye** (`version`): cuantas hizo cada PC.
 *    Con eso `notes-sync.ts` mantiene al dia las notas que dos PCs tienen.
 *  - **Lo que se lee de otra PC se valida entero**: el formato, los ids, el
 *    texto, cada imagen por su firma y cada archivo por su nombre y su tamano.
 *    Un asset que no esta todavia (el sincronizador lo esta bajando) deja la
 *    nota para despues: se importa cuando llegue todo.
 *  - **Nada de esto lee una carpeta de una CLI**: las notas son de la app.
 */

import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  MAX_NOTES,
  MAX_NOTE_FILES,
  MAX_NOTE_IMAGES,
  MAX_NOTE_TEXT_CHARS,
  MAX_SUBMIT_FILE_BYTES,
  MAX_SUBMIT_IMAGE_BYTES,
  isNotesSourceId,
  isValidNoteId,
  type Note,
  type NoteFile,
  type NoteImage,
} from '@agent-workbench/shared';
import { detectImageFormat } from '../image-signature.js';
import type { IncomingNote } from '../notes-store.js';
import { listPeerLists, readPeerList, type PeerListCache } from './peer-lists.js';
import { NOTES_ASSET_NAME_PATTERN, notesAssetFile, notesAssetsDir, notesCopyFile, notesRoot } from './paths.js';
import { DEFAULT_WRITE_DEPS, ensureVaultMarker, writeFileAtomic, type VaultWriteDeps } from './write.js';

export const NOTES_COPY_FORMAT = 1;
/** Mas que esto no es una lista nuestra: 100 notas de 100 000 caracteres son menos de la mitad. */
export const NOTES_COPY_MAX_BYTES = 32 * 1024 * 1024;
/** Cuantas PCs pueden contar ediciones en una nota: mas que eso no es una lista nuestra. */
export const NOTES_COPY_MAX_VECTOR = 64;
/** Cuantos ids de notas cerradas se leen de una lista: los que recuerda cada PC (`MAX_CLOSED_NOTE_IDS`). */
export const NOTES_COPY_MAX_CLOSED = 1_000;

export interface NotesCopyImage {
  imageId: string;
  mediaType: string;
  bytes: number;
  asset: string;
}

export interface NotesCopyFile {
  fileId: string;
  name: string;
  bytes: number;
  asset: string;
}

/** Cuantas ediciones de cada PC incluye una version, por la carpeta de esa PC en el respaldo. */
export type NoteVector = Record<string, number>;

export interface NotesCopyNote {
  noteId: string;
  text: string;
  createdAt: number;
  updatedAt: number;
  images: NotesCopyImage[];
  files: NotesCopyFile[];
  /** Las ediciones que incluye. Ausente en una lista de una version anterior. */
  version?: NoteVector;
}

/** La lista de una PC, ya validada. */
export interface NotesCopy {
  sourceId: string;
  host: string;
  copiedAt: number;
  notes: NotesCopyNote[];
  /** Los ids de las notas que esa PC cerro. Vacio en una lista de una version anterior. */
  closed: string[];
}

/** Lo que la copia necesita del almacen de notas (`notes-store.ts`). */
export interface NotesCopySource {
  list(): Note[];
  /** Los ids de las que se cerraron aca. */
  closedList(): string[];
  readAttachment(entry: { kind: 'image'; image: NoteImage } | { kind: 'file'; file: NoteFile }): Promise<Buffer | null>;
}

/** Quien sabe que ediciones incluye cada nota (`notes-sync.ts`). */
export interface NotesStamper {
  stamp(sourceId: string, note: NotesCopyNote, published: NotesCopyNote | null): NoteVector;
  save(): Promise<void>;
}

export interface NotesCopyResult {
  /** Se reescribio la lista. */
  written: boolean;
  assetsWritten: number;
  assetBytes: number;
  /** Las notas como quedaron en la lista, con el asset de cada imagen y archivo. */
  notes: NotesCopyNote[];
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseCopyImage(value: unknown): NotesCopyImage | null {
  if (!isRecord(value)) return null;
  const { imageId, mediaType, bytes, asset } = value;
  if (typeof imageId !== 'string' || imageId.length === 0 || imageId.length > 64) return null;
  if (typeof mediaType !== 'string' || IMAGE_EXTENSIONS[mediaType] === undefined) return null;
  if (!isInt(bytes, 1, MAX_SUBMIT_IMAGE_BYTES)) return null;
  if (typeof asset !== 'string' || !NOTES_ASSET_NAME_PATTERN.test(asset) || !asset.endsWith(`.${IMAGE_EXTENSIONS[mediaType]}`)) return null;
  return { imageId, mediaType, bytes, asset };
}

function parseCopyFile(value: unknown): NotesCopyFile | null {
  if (!isRecord(value)) return null;
  const { fileId, name, bytes, asset } = value;
  if (typeof fileId !== 'string' || fileId.length === 0 || fileId.length > 64) return null;
  if (typeof name !== 'string' || name.trim().length === 0 || name.length > 255) return null;
  if (!isInt(bytes, 1, MAX_SUBMIT_FILE_BYTES)) return null;
  if (typeof asset !== 'string' || !NOTES_ASSET_NAME_PATTERN.test(asset) || !asset.endsWith('.bin')) return null;
  return { fileId, name, bytes, asset };
}

/** Las ediciones que incluye una version, o null si no es una cuenta nuestra. */
export function parseNoteVector(value: unknown): NoteVector | null {
  if (!isRecord(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > NOTES_COPY_MAX_VECTOR) return null;
  const vector: NoteVector = {};
  for (const [sourceId, count] of entries) {
    if (!isNotesSourceId(sourceId) || !isInt(count, 1, Number.MAX_SAFE_INTEGER - 1)) return null;
    vector[sourceId] = count;
  }
  return vector;
}

function parseCopyNote(value: unknown): NotesCopyNote | null {
  if (!isRecord(value)) return null;
  const { noteId, text, createdAt, updatedAt, images, files } = value;
  const version = value['version'] === undefined ? null : parseNoteVector(value['version']);
  if (typeof noteId !== 'string' || !isValidNoteId(noteId)) return null;
  if (typeof text !== 'string' || text.length > MAX_NOTE_TEXT_CHARS) return null;
  if (!Array.isArray(images) || !Array.isArray(files)) return null;
  return {
    noteId,
    text,
    createdAt: typeof createdAt === 'number' && Number.isFinite(createdAt) ? createdAt : 0,
    updatedAt: typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : 0,
    images: images.slice(0, MAX_NOTE_IMAGES).map(parseCopyImage).filter((image): image is NotesCopyImage => image !== null),
    files: files.slice(0, MAX_NOTE_FILES).map(parseCopyFile).filter((file): file is NotesCopyFile => file !== null),
    ...(version !== null && Object.keys(version).length > 0 ? { version } : {}),
  };
}

/** La lista de una PC, o null si no es una lista nuestra (otro formato, JSON roto, sin notas). */
export function parseNotesCopy(raw: string, sourceId: string): NotesCopy | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed['format'] !== NOTES_COPY_FORMAT) return null;
  const { host, copiedAt, notes, closed } = parsed;
  if (typeof host !== 'string' || typeof copiedAt !== 'number' || !Number.isFinite(copiedAt) || !Array.isArray(notes)) return null;
  const closedIds = (Array.isArray(closed) ? closed : [])
    .filter((id): id is string => typeof id === 'string' && isValidNoteId(id))
    .slice(-NOTES_COPY_MAX_CLOSED);
  const seen = new Set<string>();
  const valid: NotesCopyNote[] = [];
  for (const entry of notes.slice(0, MAX_NOTES)) {
    const note = parseCopyNote(entry);
    if (note === null || seen.has(note.noteId)) continue;
    seen.add(note.noteId);
    valid.push(note);
  }
  return { sourceId, host: host.slice(0, 120), copiedAt, notes: valid, closed: closedIds };
}

const readCopy = (file: string, sourceId: string): Promise<NotesCopy | null> =>
  readPeerList(file, sourceId, NOTES_COPY_MAX_BYTES, parseNotesCopy);

async function assetPresent(file: string, size: number): Promise<boolean> {
  try {
    const info = await stat(file);
    return info.isFile() && info.size === size;
  } catch {
    return false;
  }
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/**
 * Copia las notas de esta PC a `notes/<sourceId>/notes.json` y los assets que
 * falten a `notes/assets/`. Sin notas, sin ninguna cerrada y sin una lista
 * anterior no crea nada.
 *
 * Un asset que ya figura en la lista anterior con el mismo id y tamano no se
 * vuelve a leer: el id de una imagen o un archivo de una nota no cambia de
 * contenido. Lo que no se puede leer se deja fuera de la copia, sin cortarla.
 *
 * `stamper` dice que ediciones incluye cada nota y lo guarda **antes** de escribir
 * la lista (`notes-sync.ts`): un corte en el medio no deja un numero de edicion
 * publicado que esta PC no recuerde.
 */
export async function copyNotes(
  dir: string,
  input: { sourceId: string; host: string; source: NotesCopySource; stamper?: NotesStamper },
  deps: VaultWriteDeps = DEFAULT_WRITE_DEPS,
): Promise<NotesCopyResult> {
  const target = notesCopyFile(dir, input.sourceId);
  const previous = await readCopy(target, input.sourceId);
  const notes = input.source.list();
  const closed = input.source.closedList().slice(-NOTES_COPY_MAX_CLOSED);
  const result: NotesCopyResult = { written: false, assetsWritten: 0, assetBytes: 0, notes: [] };
  if (notes.length === 0 && closed.length === 0 && previous === null) return result;

  const known = new Map<string, string>();
  for (const note of previous?.notes ?? []) {
    for (const image of note.images) known.set(`i:${image.imageId}:${image.bytes}`, image.asset);
    for (const file of note.files) known.set(`f:${file.fileId}:${file.bytes}`, file.asset);
  }

  let prepared = false;
  const prepare = async (): Promise<void> => {
    if (prepared) return;
    prepared = true;
    await ensureVaultMarker(dir, deps);
    await mkdir(notesAssetsDir(dir), { recursive: true });
    await mkdir(path.dirname(target), { recursive: true });
  };

  /** El asset de unos bytes: lo escribe si falta. */
  const store = async (bytes: Buffer, extension: string): Promise<string> => {
    const asset = `${sha256(bytes)}.${extension}`;
    const file = notesAssetFile(dir, asset);
    if (!(await assetPresent(file, bytes.length))) {
      await prepare();
      await writeFileAtomic(file, bytes, deps);
      result.assetsWritten += 1;
      result.assetBytes += bytes.length;
    }
    return asset;
  };

  const before = new Map((previous?.notes ?? []).map((note) => [note.noteId, note]));
  const copied: NotesCopyNote[] = [];
  for (const note of notes) {
    const images: NotesCopyImage[] = [];
    for (const image of note.images) {
      let asset = known.get(`i:${image.imageId}:${image.bytes}`) ?? null;
      if (asset !== null && !(await assetPresent(notesAssetFile(dir, asset), image.bytes))) asset = null;
      if (asset === null) {
        const bytes = await input.source.readAttachment({ kind: 'image', image });
        const format = bytes === null ? null : detectImageFormat(bytes);
        if (bytes === null || format === null) continue;
        asset = await store(bytes, format.ext);
      }
      images.push({ imageId: image.imageId, mediaType: image.mediaType, bytes: image.bytes, asset });
    }
    const files: NotesCopyFile[] = [];
    for (const file of note.files ?? []) {
      let asset = known.get(`f:${file.fileId}:${file.bytes}`) ?? null;
      if (asset !== null && !(await assetPresent(notesAssetFile(dir, asset), file.bytes))) asset = null;
      if (asset === null) {
        const bytes = await input.source.readAttachment({ kind: 'file', file });
        if (bytes === null || bytes.length === 0) continue;
        asset = await store(bytes, 'bin');
      }
      files.push({ fileId: file.fileId, name: file.name, bytes: file.bytes, asset });
    }
    const entry: NotesCopyNote = {
      noteId: note.noteId,
      text: note.text,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      images,
      files,
    };
    const version = input.stamper?.stamp(input.sourceId, entry, before.get(note.noteId) ?? null) ?? {};
    copied.push(Object.keys(version).length > 0 ? { ...entry, version: { ...version } } : entry);
  }
  await input.stamper?.save();

  result.notes = copied;
  // La lista se compara sin la fecha de la copia: sin cambios no se reescribe.
  if (
    previous !== null &&
    previous.host === input.host &&
    JSON.stringify(previous.notes) === JSON.stringify(copied) &&
    JSON.stringify(previous.closed) === JSON.stringify(closed)
  ) {
    return result;
  }
  await prepare();
  await writeFileAtomic(
    target,
    `${JSON.stringify({
      format: NOTES_COPY_FORMAT,
      host: input.host,
      copiedAt: deps.now(),
      notes: copied,
      ...(closed.length > 0 ? { closed } : {}),
    })}\n`,
    deps,
  );
  result.written = true;
  return result;
}

export type NotesCopyCache = PeerListCache<NotesCopy>;

/** Las listas de las otras PCs (`peer-lists.ts`), la mas nueva primero. `assets` no tiene forma de fuente. */
export async function listNotesCopies(dir: string, selfId: string, cache: NotesCopyCache = new Map()): Promise<NotesCopy[]> {
  const copies = await listPeerLists(
    {
      root: notesRoot(dir),
      fileOf: (sourceId) => notesCopyFile(dir, sourceId),
      selfId,
      maxBytes: NOTES_COPY_MAX_BYTES,
      parse: parseNotesCopy,
    },
    cache,
  );
  return copies.sort((a, b) => b.copiedAt - a.copiedAt);
}

/** Cuantas notas de una lista no conoce esta PC. */
export function unknownNotes(copy: NotesCopy, known: ReadonlySet<string>): NotesCopyNote[] {
  return copy.notes.filter((note) => !known.has(note.noteId));
}

/** Lee un asset, sin seguir enlaces y solo con el tamano que dice la lista. null si no esta (todavia). */
export async function readAsset(dir: string, asset: string, size: number): Promise<Buffer | null> {
  const file = notesAssetFile(dir, asset);
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size !== size) return null;
    const bytes = await readFile(file);
    return bytes.length === size ? bytes : null;
  } catch {
    return null;
  }
}

/**
 * Las notas de una lista que esta PC no conoce, con sus bytes, listas para el
 * almacen. Una nota a la que le falta un asset queda en `incomplete`: se
 * importa cuando el sincronizador termine de traerlo. Una imagen cuyo contenido
 * no es una imagen se descarta, sin llevarse la nota.
 */
export async function readIncomingNotes(
  dir: string,
  copy: NotesCopy,
  known: ReadonlySet<string>,
): Promise<{ incoming: IncomingNote[]; incomplete: number }> {
  const incoming: IncomingNote[] = [];
  let incomplete = 0;
  for (const note of unknownNotes(copy, known)) {
    let missing = false;
    const images: IncomingNote['images'] = [];
    for (const image of note.images) {
      const bytes = await readAsset(dir, image.asset, image.bytes);
      if (bytes === null) {
        missing = true;
        break;
      }
      const format = detectImageFormat(bytes);
      if (format !== null) images.push({ mediaType: format.mediaType, bytes });
    }
    const files: IncomingNote['files'] = [];
    for (const file of missing ? [] : note.files) {
      const bytes = await readAsset(dir, file.asset, file.bytes);
      if (bytes === null) {
        missing = true;
        break;
      }
      files.push({ name: file.name, bytes });
    }
    if (missing) {
      incomplete += 1;
      continue;
    }
    incoming.push({ noteId: note.noteId, text: note.text, createdAt: note.createdAt, updatedAt: note.updatedAt, images, files });
  }
  return { incoming, incomplete };
}
