/**
 * Notas sueltas del usuario.
 *
 * Ideas que se anotan mientras se trabaja, sin proyecto ni pestana. Viven en el
 * directorio de configuracion propio —nunca en `~/.claude/`, que es de la CLI—
 * y duran hasta que el usuario las cierra. **Cerrar borra**, imagenes incluidas;
 * es la unica escritura destructiva de la app y por eso el cliente confirma
 * antes cuando la nota tiene algo.
 *
 * Dos archivos distintos para dos cosas distintas:
 *
 *  - `notes.json`: el texto y la lista de imagenes de cada nota. Se reescribe
 *    entero, con debounce y de forma atomica, como el resto del estado.
 *  - `notes-images/<imageId>.<ext>`: una captura por archivo. Meterlas en el
 *    JSON en base64 haria que cada tecla reescribiera megas.
 *
 * **Las imagenes se aceptan por la firma de los bytes, no por el tipo que
 * declara el navegador**, y **el nombre lo pone el servidor** (un UUID). Es el
 * mismo criterio que el pegado del cuadro de escritura: este es el otro sitio
 * del servidor que escribe archivos con datos del cliente.
 */

import {
  MAX_NOTES,
  MAX_NOTE_IMAGES,
  MAX_NOTE_FILES,
  MAX_SUBMIT_FILE_BYTES,
  MAX_NOTE_TEXT_CHARS,
  MAX_SUBMIT_IMAGE_BYTES,
  ServerTextError,
  isValidNoteId,
  parseNote,
  serverText,
  type Note,
  type NoteImage,
  type NoteFile,
  type SubmitFile,
} from '@agent-workbench/shared';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isBlockedExtension, safeFileName } from './attachments.js';
import { IMAGE_MEDIA_TYPES, detectImageFormat } from './image-signature.js';
import { notesImagesDir, notesStatePath } from './paths.js';

const STATE_VERSION = 1;
/** El texto llega tecla a tecla; a disco va cuando se hace una pausa. */
const WRITE_DEBOUNCE_MS = 500;
/**
 * Hito 59: cuantos ids de notas cerradas se recuerdan, los mas nuevos. Es lo que
 * hace que una nota cerrada no se vuelva a ofrecer desde el respaldo de otra PC.
 */
export const MAX_CLOSED_NOTE_IDS = 1_000;

/** Un pedido de notas que no se cumple. El texto va como clave (§6.23). */
export class NotesError extends ServerTextError {}

interface NotesState {
  notes: Note[];
  closedIds: string[];
}

function parseState(raw: string): NotesState | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    // Una version desconocida se ignora entera antes que leerla mal. Que no se
    // reescriba encima lo garantiza `dirty`: sin cambios no hay escritura.
    if (record['version'] !== STATE_VERSION) return null;
    const notes = record['notes'];
    if (!Array.isArray(notes)) return null;
    // Ausente antes del hito 59; una build anterior lo ignora (y lo pierde al reescribir).
    const closed = Array.isArray(record['closedIds']) ? record['closedIds'] : [];
    return {
      notes: notes.map(parseNote).filter((note): note is Note => note !== null),
      closedIds: closed
        .filter((id): id is string => typeof id === 'string' && isValidNoteId(id))
        .slice(-MAX_CLOSED_NOTE_IDS),
    };
  } catch {
    return null;
  }
}

/** Una nota que llega del respaldo de otra PC, ya validada (`vault/notes-copy.ts`). */
export interface IncomingNote {
  noteId: string;
  text: string;
  createdAt: number;
  updatedAt: number;
  images: Array<{ mediaType: string; bytes: Buffer }>;
  files: Array<{ name: string; bytes: Buffer }>;
}

export interface NotesImportResult {
  imported: number;
  /** Las que no cupieron: se llego a `MAX_NOTES`. */
  overLimit: number;
}

/** Extension del archivo en disco, a partir del tipo guardado en la nota. */
function extensionFor(mediaType: string): string {
  switch (mediaType) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/gif':
      return 'gif';
    case 'image/webp':
      return 'webp';
    default:
      return 'png';
  }
}

export class NotesStore {
  private notes: Note[] = [];
  /** Hito 59: las notas que se cerraron aca, para no volver a ofrecerlas desde otra PC. */
  private closedIds: string[] = [];
  private writeTimer: NodeJS.Timeout | null = null;
  private dirty = false;
  private readonly statePath: string;
  private readonly imagesDir: string;
  private readonly pendingFiles = new Map<string, number>();
  private readonly listeners = new Set<() => void>();

  /** Rutas inyectables para las pruebas; por defecto, el directorio de configuracion. */
  constructor(statePath?: string, imagesDir?: string) {
    this.statePath = statePath ?? notesStatePath();
    this.imagesDir = imagesDir ?? notesImagesDir();
  }

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.statePath, 'utf8');
      const state = parseState(raw);
      this.notes = state?.notes ?? [];
      this.closedIds = state?.closedIds ?? [];
    } catch {
      // Primer arranque, o archivo ilegible. Se empieza sin notas.
      this.notes = [];
      this.closedIds = [];
    }
  }

  /** Copia: nadie de afuera toca la lista viva. */
  list(): Note[] {
    return this.notes.map((note) => ({ ...note, images: [...note.images], files: [...(note.files ?? [])] }));
  }

  /**
   * Hito 59: cada cambio de las notas, para el respaldo. Se llama en cada tecla
   * (como `schedule`); quien escucha junta los avisos.
   */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Las notas que esta PC conoce: las que tiene y las que cerro. */
  knownIds(): Set<string> {
    return new Set([...this.notes.map((note) => note.noteId), ...this.closedIds]);
  }

  /** Cuantas notas hay y lo que ocupan: el texto y el tamano que guarda cada imagen y archivo, sin leer disco. */
  usage(): { count: number; bytes: number } {
    let bytes = 0;
    for (const note of this.notes) {
      bytes += Buffer.byteLength(note.text, 'utf8');
      for (const image of note.images) bytes += image.bytes;
      for (const file of note.files ?? []) bytes += file.bytes;
    }
    return { count: this.notes.length, bytes };
  }

  /** Los bytes de una imagen o un archivo de una nota, para copiarlos al respaldo. null si no se pudo leer. */
  async readAttachment(entry: { kind: 'image'; image: NoteImage } | { kind: 'file'; file: NoteFile }): Promise<Buffer | null> {
    try {
      return await readFile(entry.kind === 'image' ? this.imagePath(entry.image) : this.filePath(entry.file));
    } catch {
      return null;
    }
  }

  /**
   * Hito 59: agrega notas que llegan del respaldo de otra PC. Solo agrega: una
   * nota que esta PC ya conoce (la tiene o la cerro) se salta, y nada de lo que
   * hay se pisa ni se borra. Las imagenes y archivos se guardan con ids nuevos;
   * la nota conserva el suyo, que es lo que dice que ya se importo.
   */
  async importNotes(incoming: readonly IncomingNote[]): Promise<NotesImportResult> {
    const known = this.knownIds();
    let imported = 0;
    let overLimit = 0;
    for (const entry of incoming) {
      if (!isValidNoteId(entry.noteId) || known.has(entry.noteId)) continue;
      if (this.notes.length >= MAX_NOTES) {
        overLimit += 1;
        continue;
      }
      const images: NoteImage[] = [];
      for (const image of entry.images.slice(0, MAX_NOTE_IMAGES)) {
        const format = detectImageFormat(image.bytes);
        if (format === null || image.bytes.length === 0 || image.bytes.length > MAX_SUBMIT_IMAGE_BYTES) continue;
        const saved: NoteImage = { imageId: randomUUID(), mediaType: format.mediaType, bytes: image.bytes.length };
        await mkdir(this.imagesDir, { recursive: true });
        await writeFile(this.imagePath(saved), image.bytes);
        images.push(saved);
      }
      const files: NoteFile[] = [];
      for (const file of entry.files.slice(0, MAX_NOTE_FILES)) {
        const name = file.name.slice(0, 255);
        if (name.trim().length === 0 || isBlockedExtension(safeFileName(name))) continue;
        if (file.bytes.length === 0 || file.bytes.length > MAX_SUBMIT_FILE_BYTES) continue;
        const saved: NoteFile = { fileId: randomUUID(), name, bytes: file.bytes.length };
        await mkdir(path.dirname(this.filePath(saved)), { recursive: true });
        await writeFile(this.filePath(saved), file.bytes);
        files.push(saved);
      }
      this.notes.push({
        noteId: entry.noteId,
        text: entry.text.slice(0, MAX_NOTE_TEXT_CHARS),
        images,
        files,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      });
      known.add(entry.noteId);
      imported += 1;
    }
    if (imported > 0) this.schedule();
    return { imported, overLimit };
  }

  get(noteId: string): Note | null {
    return this.notes.find((note) => note.noteId === noteId) ?? null;
  }

  /**
   * Crea una nota con el id que eligio el cliente.
   *
   * Es un id, no una ruta: solo se usa como clave, y aun asi se valida la forma.
   * Un id repetido no crea nada; el cliente ya tiene esa nota.
   */
  create(noteId: string, now = Date.now()): Note {
    if (!isValidNoteId(noteId)) throw new NotesError(serverText('noteIdInvalid'));
    if (this.get(noteId) !== null) throw new NotesError(serverText('noteExists'));
    if (this.notes.length >= MAX_NOTES) {
      throw new NotesError(serverText('notesMax', { max: MAX_NOTES }));
    }
    const note: Note = { noteId, text: '', images: [], files: [], createdAt: now, updatedAt: now };
    this.notes.push(note);
    this.schedule();
    return note;
  }

  /** Devuelve true si el texto cambio de verdad. */
  update(noteId: string, text: string, now = Date.now()): boolean {
    const note = this.get(noteId);
    if (note === null) throw new NotesError(serverText('noteGone'));
    if (text.length > MAX_NOTE_TEXT_CHARS) {
      throw new NotesError(serverText('noteTooLong', { max: MAX_NOTE_TEXT_CHARS }));
    }
    if (note.text === text) return false;
    note.text = text;
    note.updatedAt = now;
    this.schedule();
    return true;
  }

  /** Borra la nota y sus imagenes. Devuelve false si no existia. */
  async delete(noteId: string): Promise<boolean> {
    const index = this.notes.findIndex((note) => note.noteId === noteId);
    if (index === -1) return false;
    const [removed] = this.notes.splice(index, 1);
    // Hito 59: cerrada aca, no se vuelve a ofrecer desde el respaldo de otra PC.
    this.closedIds = [...this.closedIds.filter((id) => id !== noteId), noteId].slice(-MAX_CLOSED_NOTE_IDS);
    this.schedule();
    if (removed !== undefined) {
      await Promise.all([
        ...removed.images.map((image) => this.unlinkImage(image)),
        ...(removed.files ?? []).map((file) => rm(this.filePath(file), { force: true }).catch(() => undefined)),
      ]);
    }
    return true;
  }

  /**
   * Guarda una imagen en disco y la cuelga de la nota.
   *
   * Gana la firma, no el tipo declarado: la extension y el `mediaType` que se
   * guardan describen lo que hay adentro del archivo.
   */
  async addImage(
    noteId: string,
    declaredType: string,
    base64: string,
    now = Date.now(),
  ): Promise<NoteImage> {
    const note = this.get(noteId);
    if (note === null) throw new NotesError(serverText('noteGone'));
    if (note.images.length >= MAX_NOTE_IMAGES) {
      throw new NotesError(serverText('noteImagesMax', { max: MAX_NOTE_IMAGES }));
    }
    if (!IMAGE_MEDIA_TYPES.has(declaredType)) {
      throw new NotesError(serverText('imageTypeUnsupported', { type: declaredType }));
    }

    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length === 0) throw new NotesError(serverText('imageEmpty'));
    if (bytes.length > MAX_SUBMIT_IMAGE_BYTES) {
      throw new NotesError(
        serverText('imageTooLarge', {
          size: Math.round(bytes.length / 1024 / 1024),
          max: MAX_SUBMIT_IMAGE_BYTES / 1024 / 1024,
        }),
      );
    }
    const format = detectImageFormat(bytes);
    if (format === null) {
      throw new NotesError(serverText('imageUnknownFormat'));
    }

    const image: NoteImage = {
      imageId: randomUUID(),
      mediaType: format.mediaType,
      bytes: bytes.length,
    };
    await mkdir(this.imagesDir, { recursive: true });
    await writeFile(this.imagePath(image), bytes);

    note.images.push(image);
    note.updatedAt = now;
    this.schedule();
    return image;
  }

  /** Los archivos generales se leen solo al descargarlos o enviarlos. */
  async addFile(noteId: string, nameHint: string, base64: string, now = Date.now()): Promise<NoteFile> {
    const note = this.get(noteId);
    if (note === null) throw new NotesError(serverText('noteGone'));
    const files = note.files ??= [];
    const pending = this.pendingFiles.get(noteId) ?? 0;
    if (files.length + pending >= MAX_NOTE_FILES) throw new NotesError(serverText('noteFilesMax', { max: MAX_NOTE_FILES }));
    const name = nameHint.slice(0, 255);
    const safe = safeFileName(name);
    if (isBlockedExtension(safe) || isBlockedExtension(safeFileName(nameHint))) {
      throw new NotesError(serverText('attachmentExecutable', { name: safe }));
    }
    const tooLarge = () => new NotesError(serverText('attachmentTooLarge', {
      name, size: Math.ceil(base64.length * 3 / 4 / 1024 / 1024), max: MAX_SUBMIT_FILE_BYTES / 1024 / 1024,
    }));
    if (base64.length > Math.ceil(MAX_SUBMIT_FILE_BYTES / 3) * 4) throw tooLarge();
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length === 0 || name.trim().length === 0) throw new NotesError(serverText('attachmentEmpty', { name }));
    if (bytes.length > MAX_SUBMIT_FILE_BYTES) throw tooLarge();
    const file: NoteFile = { fileId: randomUUID(), name, bytes: bytes.length };
    this.pendingFiles.set(noteId, pending + 1);
    try {
      await mkdir(path.dirname(this.filePath(file)), { recursive: true });
      await writeFile(this.filePath(file), bytes);
      // Cerrar la nota mientras se sube no debe dejar un archivo huerfano.
      if (this.get(noteId) !== note) {
        await rm(this.filePath(file), { force: true });
        throw new NotesError(serverText('noteGone'));
      }
      files.push(file);
      note.updatedAt = now;
      this.schedule();
      return file;
    } finally {
      const remaining = (this.pendingFiles.get(noteId) ?? 1) - 1;
      if (remaining === 0) this.pendingFiles.delete(noteId);
      else this.pendingFiles.set(noteId, remaining);
    }
  }

  async removeFile(noteId: string, fileId: string, now = Date.now()): Promise<boolean> {
    const note = this.get(noteId);
    const files = note?.files;
    if (note === null || files === undefined) return false;
    const index = files.findIndex((file) => file.fileId === fileId);
    if (index === -1) return false;
    const [removed] = files.splice(index, 1);
    note.updatedAt = now;
    this.schedule();
    if (removed !== undefined) await rm(this.filePath(removed), { force: true }).catch(() => undefined);
    return true;
  }

  async readFile(fileId: string): Promise<SubmitFile | null> {
    const file = this.notes.flatMap((note) => note.files ?? []).find((entry) => entry.fileId === fileId);
    if (file === undefined) return null;
    try {
      return { name: file.name, data: (await readFile(this.filePath(file))).toString('base64') };
    } catch {
      return null;
    }
  }

  private filePath(file: NoteFile): string {
    const id = file.fileId.replace(/[^a-zA-Z0-9-]/g, '');
    return path.join(this.imagesDir, 'files', id + '-' + safeFileName(file.name));
  }

  async removeImage(noteId: string, imageId: string, now = Date.now()): Promise<boolean> {
    const note = this.get(noteId);
    if (note === null) return false;
    const index = note.images.findIndex((image) => image.imageId === imageId);
    if (index === -1) return false;
    const [removed] = note.images.splice(index, 1);
    note.updatedAt = now;
    this.schedule();
    if (removed !== undefined) await this.unlinkImage(removed);
    return true;
  }

  /**
   * Lee una imagen por id.
   *
   * El id tiene que estar colgado de alguna nota: es lo que convierte un string
   * del cliente en una ruta que eligio el servidor. Un id que no figura no se
   * busca en disco, aunque el archivo exista.
   */
  async readImage(imageId: string): Promise<{ mediaType: string; data: string } | null> {
    const image = this.findImage(imageId);
    if (image === null) return null;
    try {
      const bytes = await readFile(this.imagePath(image));
      return { mediaType: image.mediaType, data: bytes.toString('base64') };
    } catch {
      return null;
    }
  }

  /**
   * Una nota lista para mandarsela al agente: su texto y sus imagenes en base64.
   *
   * Se arma aca y no en el navegador porque el contenido ya esta de este lado:
   * subirlo y volver a bajarlo solo para reenviarlo serian megas por el socket
   * a cambio de nada. Una imagen que no se puede leer se omite en vez de tirar
   * el envio entero: perder una captura es mejor que perder la nota.
   */
  async readForSubmit(
    noteId: string,
  ): Promise<{ text: string; images: { mediaType: string; data: string }[]; files: SubmitFile[] } | null> {
    const note = this.get(noteId);
    if (note === null) return null;

    const images: { mediaType: string; data: string }[] = [];
    for (const image of note.images) {
      try {
        const bytes = await readFile(this.imagePath(image));
        images.push({ mediaType: image.mediaType, data: bytes.toString('base64') });
      } catch {
        // Ver arriba: se sigue sin ella.
      }
    }
    const files: SubmitFile[] = [];
    for (const file of note.files ?? []) {
      const content = await this.readFile(file.fileId);
      if (content === null) throw new NotesError(serverText('attachmentSaveFailed'));
      files.push(content);
    }
    return { text: note.text, images, files };
  }

  /** Escritura inmediata, para el apagado. */
  async flush(): Promise<void> {
    if (this.writeTimer !== null) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    if (this.dirty) await this.writeNow();
  }

  private findImage(imageId: string): NoteImage | null {
    for (const note of this.notes) {
      const found = note.images.find((image) => image.imageId === imageId);
      if (found !== undefined) return found;
    }
    return null;
  }

  private imagePath(image: NoteImage): string {
    // El id lo genero `randomUUID`; igual se sanea, porque termina en una ruta.
    const safe = image.imageId.replace(/[^a-zA-Z0-9-]/g, '');
    return path.join(this.imagesDir, `${safe}.${extensionFor(image.mediaType)}`);
  }

  private async unlinkImage(image: NoteImage): Promise<void> {
    await rm(this.imagePath(image), { force: true }).catch(() => {
      // Que no se pueda borrar un archivo no es motivo para dejar la nota.
    });
  }

  private schedule(): void {
    this.dirty = true;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        console.warn('[notes] a listener threw:', error);
      }
    }
    if (this.writeTimer !== null) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      void this.writeNow();
    }, WRITE_DEBOUNCE_MS);
    this.writeTimer.unref();
  }

  private async writeNow(): Promise<void> {
    this.dirty = false;
    try {
      await mkdir(path.dirname(this.statePath), { recursive: true });
      // Atomica, como el resto del estado: un corte a mitad no deja media lista.
      const temporary = path.join(path.dirname(this.statePath), `notes.${process.pid}.tmp`);
      await writeFile(
        temporary,
        JSON.stringify({ version: STATE_VERSION, notes: this.notes, closedIds: this.closedIds }, null, 2),
        'utf8',
      );
      await rename(temporary, this.statePath);
    } catch (error) {
      console.warn("[notes] couldn't save the notes:", error);
    }
  }
}
