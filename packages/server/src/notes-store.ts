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
 *
 * **Una nota tambien cambia sin que nadie la teclee** (§13.16): lo que llega de
 * otra PC por el respaldo (`replace`), y deshacerlo (`undo`). La version de
 * antes se guarda, con sus archivos, hasta que se edita la nota, se cierra o
 * llega otra. Y `updatedAt` siempre crece al editar: una edicion va despues de la
 * version que edita aunque el reloj diga otra cosa.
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
import { mergeNoteTexts } from './note-text-merge.js';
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
  previous: Map<string, PreviousVersion>;
}

/** Lo que una nota decia antes de lo que llego de otra PC. */
interface PreviousVersion {
  text: string;
  images: NoteImage[];
  files: NoteFile[];
  /** La PC de donde llego lo de ahora. */
  host: string;
}

/** Lo de disco: la nota de antes, con la forma de una nota para validarla igual. */
function parsePrevious(value: unknown): Map<string, PreviousVersion> {
  const out = new Map<string, PreviousVersion>();
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out;
  for (const [noteId, entry] of Object.entries(value)) {
    const note = parseNote({ ...(entry as object), noteId, createdAt: 0, updatedAt: 0 });
    const host = (entry as Record<string, unknown> | null)?.['host'];
    if (note === null || !isValidNoteId(noteId) || typeof host !== 'string' || host.length === 0) continue;
    out.set(noteId, { text: note.text, images: note.images, files: note.files ?? [], host: host.slice(0, 120) });
  }
  return out;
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
      previous: parsePrevious(record['previous']),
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
  /** Es la version que choco y queda aparte (§13.16): de que PC era. */
  clash?: { host: string };
}

/**
 * Una version que reemplaza a la de una nota (§13.16). Lo que la nota ya tiene
 * se nombra por su id; lo nuevo trae los bytes.
 */
export interface NoteReplacement {
  text: string;
  images: Array<{ imageId: string } | { mediaType: string; bytes: Buffer }>;
  files: Array<{ fileId: string } | { name: string; bytes: Buffer }>;
  updatedAt: number;
}

/** La version de una nota que alguien miro: lo que tiene que seguir siendo para cambiarla. */
export interface NoteExpectation {
  text: string;
  updatedAt: number;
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
  /** Las escrituras van en fila: dos a la vez usarian el mismo temporal. Termina en si la ultima salio bien. */
  private writing: Promise<boolean> = Promise.resolve(true);
  private readonly statePath: string;
  private readonly imagesDir: string;
  private readonly pendingFiles = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private readonly replacedListeners = new Set<() => void>();
  /** §13.16: lo que decia cada nota antes de lo que llego de otra PC, para deshacerlo. */
  private previous = new Map<string, PreviousVersion>();
  /**
   * El texto que se reemplazo sin teclearlo, por nota, con su `rev` (`before`) y
   * el `rev` del de ahora. En memoria: con el se sabe que lo tecleado iba encima
   * de un texto que ya no es.
   */
  private readonly replaced = new Map<string, { rev: number; before: number; text: string }>();
  /** Cuando se edito cada nota por ultima vez en este arranque. */
  private readonly editedAt = new Map<string, number>();

  /** Rutas inyectables para las pruebas; por defecto, el directorio de configuracion. */
  constructor(statePath?: string, imagesDir?: string) {
    this.statePath = statePath ?? notesStatePath();
    this.imagesDir = imagesDir ?? notesImagesDir();
  }

  async load(): Promise<void> {
    try {
      const raw = await readFile(this.statePath, 'utf8');
      const state = parseState(raw);
      // `rev` y `from` no se guardan en la nota: salen de lo de abajo.
      this.notes = (state?.notes ?? []).map(({ rev: _rev, from: _from, ...note }) => note);
      this.closedIds = state?.closedIds ?? [];
      const ids = new Set(this.notes.map((note) => note.noteId));
      this.previous = new Map([...(state?.previous ?? [])].filter(([noteId]) => ids.has(noteId)));
    } catch {
      // Primer arranque, o archivo ilegible. Se empieza sin notas.
      this.notes = [];
      this.closedIds = [];
      this.previous = new Map();
    }
  }

  /** Copia: nadie de afuera toca la lista viva. Lleva de donde llego cada texto y si es el de un reemplazo. */
  list(): Note[] {
    return this.notes.map((note) => {
      const rev = this.replaced.get(note.noteId)?.rev;
      const host = this.previous.get(note.noteId)?.host;
      return {
        ...note,
        images: [...note.images],
        files: [...(note.files ?? [])],
        ...(rev !== undefined ? { rev } : {}),
        ...(host !== undefined ? { from: { host } } : {}),
      };
    });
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

  /**
   * §13.16: una nota cambio sin que nadie la tecleara (lo que llego de otra PC).
   * Se le avisa a todas las ventanas: ninguna lo pidio.
   */
  onReplaced(listener: () => void): () => void {
    this.replacedListeners.add(listener);
    return () => {
      this.replacedListeners.delete(listener);
    };
  }

  /** Las notas que esta PC conoce: las que tiene y las que cerro. */
  knownIds(): Set<string> {
    return new Set([...this.notes.map((note) => note.noteId), ...this.closedIds]);
  }

  /** Las que se cerraron aca, para que otra PC que las tiene lo sepa. */
  closedList(): string[] {
    return [...this.closedIds];
  }

  /** Cabe una nota mas. */
  hasRoom(): boolean {
    return this.notes.length < MAX_NOTES;
  }

  /** Cuando se edito la nota por ultima vez en este arranque; 0 si no se edito. */
  lastEditAt(noteId: string): number {
    return this.editedAt.get(noteId) ?? 0;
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
        const saved = await this.storeImage(image.bytes);
        if (saved !== null) images.push(saved);
      }
      const files: NoteFile[] = [];
      for (const file of entry.files.slice(0, MAX_NOTE_FILES)) {
        const saved = await this.storeFile(file.name, file.bytes);
        if (saved !== null) files.push(saved);
      }
      this.notes.push({
        noteId: entry.noteId,
        text: entry.text.slice(0, MAX_NOTE_TEXT_CHARS),
        images,
        files,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
        ...(entry.clash !== undefined ? { clash: { host: entry.clash.host.slice(0, 120) } } : {}),
      });
      known.add(entry.noteId);
      imported += 1;
    }
    if (imported > 0) this.schedule();
    // Una version que queda aparte no la pidio ninguna ventana (§13.16).
    if (incoming.some((entry) => entry.clash !== undefined && this.get(entry.noteId) !== null)) this.notify(this.replacedListeners);
    return { imported, overLimit };
  }

  /**
   * §13.16: pone en la nota la version que llego de otra PC, si sigue siendo la
   * que se miro (`expected`): con una tecla de por medio no se toca nada y
   * devuelve false. Lo de antes queda guardado para deshacerlo (`undo`), con
   * sus archivos en disco. Los nuevos se escriben antes de tocar la nota.
   */
  async replace(noteId: string, expected: NoteExpectation, next: NoteReplacement, origin: { host: string }): Promise<boolean> {
    const note = this.get(noteId);
    if (note === null || !isSameVersion(note, expected) || next.text.length > MAX_NOTE_TEXT_CHARS) return false;

    const images: NoteImage[] = [];
    const files: NoteFile[] = [];
    const written: Array<() => Promise<void>> = [];
    let complete = true;
    for (const image of next.images.slice(0, MAX_NOTE_IMAGES)) {
      if ('imageId' in image) {
        const kept = note.images.find((entry) => entry.imageId === image.imageId);
        if (kept === undefined) complete = false;
        else images.push(kept);
        continue;
      }
      const saved = await this.storeImage(image.bytes);
      if (saved === null) continue;
      images.push(saved);
      written.push(() => this.unlinkImage(saved));
    }
    for (const file of next.files.slice(0, MAX_NOTE_FILES)) {
      if ('fileId' in file) {
        const kept = (note.files ?? []).find((entry) => entry.fileId === file.fileId);
        if (kept === undefined) complete = false;
        else files.push(kept);
        continue;
      }
      const saved = await this.storeFile(file.name, file.bytes);
      if (saved === null) continue;
      files.push(saved);
      written.push(() => this.unlinkFile(saved));
    }
    // Escribirlos pudo tardar: si la nota cambio mientras tanto, no se toca y lo escrito se va.
    if (!complete || this.get(noteId) !== note || !isSameVersion(note, expected)) {
      await Promise.all(written.map((undoWrite) => undoWrite()));
      return false;
    }

    // Sin esperas desde aca: entre mirar la nota y cambiarla no entra una tecla.
    const before: PreviousVersion = { text: note.text, images: note.images, files: note.files ?? [], host: origin.host };
    const older = this.previous.get(noteId);
    this.previous.set(noteId, before);
    this.markReplaced(note);
    note.text = next.text;
    note.images = images;
    note.files = files;
    note.updatedAt = next.updatedAt;
    delete note.clash;
    this.schedule();
    this.notify(this.replacedListeners);
    // Se guarda una sola version de antes: los archivos de la anterior a esa se van, salvo los que siguen en uso.
    if (older !== undefined) {
      await this.unlinkUnused(older, { images: [...images, ...before.images], files: [...files, ...before.files] });
    }
    return true;
  }

  /** §13.16: vuelve a lo que la nota decia antes de lo que llego de otra PC. Es una edicion de esta PC: viaja como tal. */
  async undo(noteId: string, now = Date.now()): Promise<boolean> {
    const note = this.get(noteId);
    const before = this.previous.get(noteId);
    if (note === null || before === undefined) return false;
    const leaving = { images: note.images, files: note.files ?? [] };
    this.previous.delete(noteId);
    this.markReplaced(note);
    note.text = before.text;
    note.images = before.images;
    note.files = before.files;
    this.touch(note, now);
    this.schedule();
    await this.unlinkUnused(leaving, before);
    return true;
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
    void this.edited(note, now);
    return true;
  }

  /**
   * Lo tecleado en una ventana, con el `rev` del texto sobre el que se escribio
   * (§13.16). Si ese texto se reemplazo mientras tanto (llego algo de otra PC
   * entre una tecla y el servidor, o una ventana sin conexion tenia teclas en
   * cola), tomarlo tal cual borraria lo que llego: se juntan los dos. Si chocan,
   * queda lo tecleado y lo que llego va a una nota aparte. `merged` dice que la
   * ventana que escribio tiene que recibir el resultado.
   */
  updateFrom(noteId: string, text: string, rev: number | undefined, now = Date.now()): 'unchanged' | 'changed' | 'merged' {
    const note = this.get(noteId);
    const last = this.replaced.get(noteId);
    if (note === null || last === undefined || rev === undefined || rev === last.rev) {
      return this.update(noteId, text, now) ? 'changed' : 'unchanged';
    }
    // El texto viejo, sin ninguna tecla encima, no pisa el que llego.
    if (text === last.text) return 'merged';
    // Contra el texto del que salio lo tecleado. De uno mas viejo no se sabe que cambio: choca.
    const merged = rev === last.before ? mergeNoteTexts(last.text, note.text, text) : null;
    if (merged !== null && merged.length <= MAX_NOTE_TEXT_CHARS) {
      this.update(noteId, merged, now);
      return 'merged';
    }
    const arrived = { text: note.text, updatedAt: note.updatedAt, host: this.previous.get(noteId)?.host };
    if (!this.update(noteId, text, now)) return 'merged';
    // Sin lugar para otra nota gana lo tecleado; la PC de donde llego conserva la suya y la puede deshacer.
    if (this.hasRoom()) {
      this.notes.push({
        noteId: randomUUID(),
        text: arrived.text,
        images: [],
        files: [],
        createdAt: now,
        updatedAt: arrived.updatedAt,
        ...(arrived.host !== undefined ? { clash: { host: arrived.host } } : {}),
      });
      this.schedule();
    }
    return 'merged';
  }

  /** Borra la nota y sus imagenes. Devuelve false si no existia. */
  async delete(noteId: string): Promise<boolean> {
    const index = this.notes.findIndex((note) => note.noteId === noteId);
    if (index === -1) return false;
    const [removed] = this.notes.splice(index, 1);
    // Hito 59: cerrada aca, no se vuelve a ofrecer desde el respaldo de otra PC.
    this.closedIds = [...this.closedIds.filter((id) => id !== noteId), noteId].slice(-MAX_CLOSED_NOTE_IDS);
    const before = this.previous.get(noteId);
    this.previous.delete(noteId);
    this.replaced.delete(noteId);
    this.editedAt.delete(noteId);
    this.schedule();
    if (removed !== undefined) {
      await Promise.all([
        ...[...removed.images, ...(before?.images ?? [])].map((image) => this.unlinkImage(image)),
        ...[...(removed.files ?? []), ...(before?.files ?? [])].map((file) => this.unlinkFile(file)),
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
    void this.edited(note, now);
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
      // La lista de ahora: mientras se escribia pudo llegar otra version de la nota (§13.16).
      (note.files ??= []).push(file);
      void this.edited(note, now);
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
    const dropped = this.edited(note, now);
    if (removed !== undefined) await this.unlinkFile(removed);
    await dropped;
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
    const dropped = this.edited(note, now);
    if (removed !== undefined) await this.unlinkImage(removed);
    await dropped;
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

  /** Escritura inmediata, para el apagado y antes de anotar algo que depende de ella. false si el disco no la tomo. */
  async flush(): Promise<boolean> {
    if (this.writeTimer !== null) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    return this.dirty ? this.writeNow() : this.writing;
  }

  /** Una edicion de esta PC: su fecha, la hora para no cambiarla mientras se escribe, y lo que habia para deshacer ya no vale. */
  private edited(note: Note, now: number): Promise<void> {
    this.editedAt.set(note.noteId, now);
    delete note.clash;
    this.touch(note, now);
    const before = this.previous.get(note.noteId);
    this.previous.delete(note.noteId);
    this.schedule();
    return before === undefined ? Promise.resolve() : this.unlinkUnused(before, { images: note.images, files: note.files ?? [] });
  }

  /** La fecha de una edicion va siempre despues de la version que edita, diga lo que diga el reloj (§13.16). */
  private touch(note: Note, now: number): void {
    note.updatedAt = Math.max(now, note.updatedAt + 1);
  }

  private markReplaced(note: Note): void {
    const before = this.replaced.get(note.noteId)?.rev ?? 0;
    this.replaced.set(note.noteId, { rev: Math.max(Date.now(), before + 1), before, text: note.text });
  }

  /** Borra de disco los archivos de una version que otra no usa. */
  private async unlinkUnused(
    leaving: { images: readonly NoteImage[]; files: readonly NoteFile[] },
    staying: { images: readonly NoteImage[]; files: readonly NoteFile[] },
  ): Promise<void> {
    const images = new Set(staying.images.map((image) => image.imageId));
    const files = new Set(staying.files.map((file) => file.fileId));
    await Promise.all([
      ...leaving.images.filter((image) => !images.has(image.imageId)).map((image) => this.unlinkImage(image)),
      ...leaving.files.filter((file) => !files.has(file.fileId)).map((file) => this.unlinkFile(file)),
    ]);
  }

  /** Escribe una imagen con un id nuevo. null si los bytes no son una imagen o pesan de mas. */
  private async storeImage(bytes: Buffer): Promise<NoteImage | null> {
    const format = detectImageFormat(bytes);
    if (format === null || bytes.length === 0 || bytes.length > MAX_SUBMIT_IMAGE_BYTES) return null;
    const saved: NoteImage = { imageId: randomUUID(), mediaType: format.mediaType, bytes: bytes.length };
    await mkdir(this.imagesDir, { recursive: true });
    await writeFile(this.imagePath(saved), bytes);
    return saved;
  }

  /** Escribe un archivo con un id nuevo. null si no se admite: sin nombre, ejecutable, vacio o pesa de mas. */
  private async storeFile(nameHint: string, bytes: Buffer): Promise<NoteFile | null> {
    const name = nameHint.slice(0, 255);
    if (name.trim().length === 0 || isBlockedExtension(safeFileName(name))) return null;
    if (bytes.length === 0 || bytes.length > MAX_SUBMIT_FILE_BYTES) return null;
    const saved: NoteFile = { fileId: randomUUID(), name, bytes: bytes.length };
    await mkdir(path.dirname(this.filePath(saved)), { recursive: true });
    await writeFile(this.filePath(saved), bytes);
    return saved;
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

  private async unlinkFile(file: NoteFile): Promise<void> {
    await rm(this.filePath(file), { force: true }).catch(() => undefined);
  }

  private notify(listeners: ReadonlySet<() => void>): void {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        console.warn('[notes] a listener threw:', error);
      }
    }
  }

  private schedule(): void {
    this.dirty = true;
    this.notify(this.listeners);
    if (this.writeTimer !== null) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      void this.writeNow();
    }, WRITE_DEBOUNCE_MS);
    this.writeTimer.unref();
  }

  private writeNow(): Promise<boolean> {
    this.writing = this.writing.then(() => this.writeState());
    return this.writing;
  }

  private async writeState(): Promise<boolean> {
    this.dirty = false;
    try {
      await mkdir(path.dirname(this.statePath), { recursive: true });
      // Atomica, como el resto del estado: un corte a mitad no deja media lista.
      const temporary = path.join(path.dirname(this.statePath), `notes.${process.pid}.tmp`);
      await writeFile(
        temporary,
        JSON.stringify(
          {
            version: STATE_VERSION,
            notes: this.notes,
            closedIds: this.closedIds,
            // Solo si hay algo que deshacer: una build anterior lo ignora (y lo pierde al reescribir).
            ...(this.previous.size > 0 ? { previous: Object.fromEntries(this.previous) } : {}),
          },
          null,
          2,
        ),
        'utf8',
      );
      await rename(temporary, this.statePath);
      return true;
    } catch (error) {
      // Queda por escribir: el cambio siguiente o el apagado lo intentan otra vez.
      this.dirty = true;
      console.warn("[notes] couldn't save the notes:", error);
      return false;
    }
  }
}

function isSameVersion(note: Note, expected: NoteExpectation): boolean {
  return note.text === expected.text && note.updatedAt === expected.updatedAt;
}
