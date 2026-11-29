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
 *  - **La lista es la foto de hoy**: una nota cerrada sale de la copia de su PC.
 *    Los assets no se borran nunca (D5).
 *  - **Lo que se lee de otra PC se valida entero**: el formato, los ids, el
 *    texto, cada imagen por su firma y cada archivo por su nombre y su tamano.
 *    Un asset que no esta todavia (el sincronizador lo esta bajando) deja la
 *    nota para despues: se importa cuando llegue todo.
 *  - **Nada de esto lee una carpeta de una CLI**: las notas son de la app.
 */

import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, stat } from 'node:fs/promises';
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
import { NOTES_ASSET_NAME_PATTERN, notesAssetFile, notesAssetsDir, notesCopyFile, notesRoot } from './paths.js';
import { DEFAULT_WRITE_DEPS, ensureVaultMarker, writeFileAtomic, type VaultWriteDeps } from './write.js';

export const NOTES_COPY_FORMAT = 1;
/** Mas que esto no es una lista nuestra: 100 notas de 100 000 caracteres son menos de la mitad. */
export const NOTES_COPY_MAX_BYTES = 32 * 1024 * 1024;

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

export interface NotesCopyNote {
  noteId: string;
  text: string;
  createdAt: number;
  updatedAt: number;
  images: NotesCopyImage[];
  files: NotesCopyFile[];
}

/** La lista de una PC, ya validada. */
export interface NotesCopy {
  sourceId: string;
  host: string;
  copiedAt: number;
  notes: NotesCopyNote[];
}

/** Lo que la copia necesita del almacen de notas (`notes-store.ts`). */
export interface NotesCopySource {
  list(): Note[];
  readAttachment(entry: { kind: 'image'; image: NoteImage } | { kind: 'file'; file: NoteFile }): Promise<Buffer | null>;
}

export interface NotesCopyResult {
  /** Se reescribio la lista. */
  written: boolean;
  assetsWritten: number;
  assetBytes: number;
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

function parseCopyNote(value: unknown): NotesCopyNote | null {
  if (!isRecord(value)) return null;
  const { noteId, text, createdAt, updatedAt, images, files } = value;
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
  const { host, copiedAt, notes } = parsed;
  if (typeof host !== 'string' || typeof copiedAt !== 'number' || !Number.isFinite(copiedAt) || !Array.isArray(notes)) return null;
  const seen = new Set<string>();
  const valid: NotesCopyNote[] = [];
  for (const entry of notes.slice(0, MAX_NOTES)) {
    const note = parseCopyNote(entry);
    if (note === null || seen.has(note.noteId)) continue;
    seen.add(note.noteId);
    valid.push(note);
  }
  return { sourceId, host: host.slice(0, 120), copiedAt, notes: valid };
}

async function readCopy(file: string, sourceId: string): Promise<NotesCopy | null> {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > NOTES_COPY_MAX_BYTES) return null;
    return parseNotesCopy(await readFile(file, 'utf8'), sourceId);
  } catch {
    return null;
  }
}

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
 * falten a `notes/assets/`. Sin notas y sin una lista anterior no crea nada.
 *
 * Un asset que ya figura en la lista anterior con el mismo id y tamano no se
 * vuelve a leer: el id de una imagen o un archivo de una nota no cambia de
 * contenido. Lo que no se puede leer se deja fuera de la copia, sin cortarla.
 */
export async function copyNotes(
  dir: string,
  input: { sourceId: string; host: string; source: NotesCopySource },
  deps: VaultWriteDeps = DEFAULT_WRITE_DEPS,
): Promise<NotesCopyResult> {
  const target = notesCopyFile(dir, input.sourceId);
  const previous = await readCopy(target, input.sourceId);
  const notes = input.source.list();
  const result: NotesCopyResult = { written: false, assetsWritten: 0, assetBytes: 0 };
  if (notes.length === 0 && previous === null) return result;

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
    copied.push({
      noteId: note.noteId,
      text: note.text,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      images,
      files,
    });
  }

  // La lista se compara sin la fecha de la copia: sin cambios no se reescribe.
  if (previous !== null && previous.host === input.host && JSON.stringify(previous.notes) === JSON.stringify(copied)) {
    return result;
  }
  await prepare();
  await writeFileAtomic(
    target,
    `${JSON.stringify({ format: NOTES_COPY_FORMAT, host: input.host, copiedAt: deps.now(), notes: copied })}\n`,
    deps,
  );
  result.written = true;
  return result;
}

/** Lo que se recuerda de cada lista leida, para no releerla si no cambio. */
export type NotesCopyCache = Map<string, { mtimeMs: number; size: number; copy: NotesCopy | null }>;

/**
 * Las listas de las otras PCs: cada carpeta de `notes/` con forma de fuente,
 * menos la de esta PC y `assets`. Una que no es nuestra (otro formato, JSON
 * roto, demasiado grande) no se lista (D15).
 */
export async function listNotesCopies(dir: string, selfId: string, cache: NotesCopyCache = new Map()): Promise<NotesCopy[]> {
  let entries;
  try {
    entries = await readdir(notesRoot(dir), { withFileTypes: true });
  } catch {
    cache.clear();
    return [];
  }
  const copies: NotesCopy[] = [];
  const present = new Set<string>();
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === selfId || !isNotesSourceId(entry.name)) continue;
    const file = notesCopyFile(dir, entry.name);
    present.add(entry.name);
    let info;
    try {
      info = await stat(file);
    } catch {
      cache.delete(entry.name);
      continue;
    }
    const cached = cache.get(entry.name);
    let copy: NotesCopy | null;
    if (cached !== undefined && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      copy = cached.copy;
    } else {
      copy = info.isFile() && info.size <= NOTES_COPY_MAX_BYTES ? await readCopy(file, entry.name) : null;
      cache.set(entry.name, { mtimeMs: info.mtimeMs, size: info.size, copy });
    }
    if (copy !== null) copies.push(copy);
  }
  for (const name of [...cache.keys()]) if (!present.has(name)) cache.delete(name);
  return copies.sort((a, b) => b.copiedAt - a.copiedAt);
}

/** Cuantas notas de una lista no conoce esta PC. */
export function unknownNotes(copy: NotesCopy, known: ReadonlySet<string>): NotesCopyNote[] {
  return copy.notes.filter((note) => !known.has(note.noteId));
}

/** Lee un asset, sin seguir enlaces y solo con el tamano que dice la lista. null si no esta (todavia). */
async function readAsset(dir: string, asset: string, size: number): Promise<Buffer | null> {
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
