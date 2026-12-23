/**
 * Modelo del arbol de archivos y la previsualizacion.
 *
 * Tres decisiones que se ven en los tipos:
 *
 *  1. **Las rutas son relativas al `cwd` de la pestana y siempre con `/`.**
 *     El cliente nunca manda una ruta absoluta, asi que el servidor no tiene
 *     que decidir si una ruta arbitraria es aceptable: la resuelve dentro del
 *     `cwd` o la rechaza. En un servidor que lanza procesos eso no es
 *     cosmetica.
 *  2. **Un nivel por peticion.** `DirectoryListing` no tiene hijos anidados.
 *     Un arbol completo de un repo real son cientos de miles de entradas y no
 *     hay ninguna razon para leerlas antes de que alguien las mire.
 *  3. **La previsualizacion viene recortada y marcada.** Un archivo de 40 MB
 *     no se transporta; se manda el principio y `truncated`.
 */

import {
  asArrayOf,
  asBoolean,
  asFiniteNumber,
  asLiteral,
  asNonEmptyString,
  asRecord,
  asString,
} from './validation.js';

export type DirectoryEntryKind = 'dir' | 'file';

export const DIRECTORY_ENTRY_KINDS: readonly DirectoryEntryKind[] = ['dir', 'file'];

/**
 * Por que una entrada no se ve por omision.
 *
 * `ignored` lo dice `.gitignore` —con toda su cadena de reglas, que la resuelve
 * el propio git— y `always` es la lista fija de carpetas de artefactos. Son dos
 * cosas distintas y se distinguen porque el usuario las lee distinto: lo
 * primero lo decidio el, lo segundo lo decidimos nosotros.
 */
export type HiddenReason = 'ignored' | 'always';

export const HIDDEN_REASONS: readonly HiddenReason[] = ['ignored', 'always'];

export interface DirectoryEntry {
  name: string;
  /** Ruta relativa al `cwd` de la pestana, con `/`. */
  path: string;
  kind: DirectoryEntryKind;
  /** 0 en los directorios. */
  sizeBytes: number;
  modifiedAt: number;
  /**
   * Por que estaria escondida, o null si se ve siempre.
   *
   * Solo llega con entradas escondidas: el arbol las pide aparte, con el ojo
   * abierto, y las dibuja atenuadas. Sin el ojo no viajan.
   */
  hidden?: HiddenReason;
}

export interface DirectoryListing {
  /** Cadena vacia = raiz del `cwd`. */
  path: string;
  entries: DirectoryEntry[];
  /** true si el directorio tenia mas entradas de las que se transportan. */
  truncated: boolean;
  /** Cuantas entradas se ocultaron por `.gitignore` o por la lista fija. */
  hiddenCount: number;
}

/**
 * Resultado de buscar archivos por nombre.
 *
 * Va aparte de `DirectoryListing` porque no es un nivel del arbol: es una lista
 * plana de rutas de cualquier profundidad, y lo que decide el orden es cuanto
 * se parece el nombre a lo que se escribio.
 *
 * `truncated` no distingue por que se corto —resultados, directorios visitados
 * o tiempo— a proposito: para quien busca los tres significan lo mismo, que hay
 * mas y conviene escribir algo mas preciso.
 */
export interface FileSearchResult {
  /** La consulta que produjo esto. El cliente descarta las respuestas viejas. */
  query: string;
  entries: DirectoryEntry[];
  truncated: boolean;
}

export interface FilePreview {
  path: string;
  /** Pista para el resaltado, deducida de la extension. null si no se sabe. */
  language: string | null;
  text: string;
  sizeBytes: number;
  truncated: boolean;
  /** true si el archivo no es texto: no se manda contenido. */
  binary: boolean;
  /**
   * Se puede editar desde el visor (Hito 46, §6.36): el texto vino entero y
   * guardarlo no cambia nada que no se toque. Solo llega en true, y con `hash`.
   */
  editable?: boolean;
  /** SHA-256 del contenido, en hex: la huella con la que se guarda (`files.write`). */
  hash?: string;
  /**
   * La version de lo que se mando (Hito 65, §6.31): con ella el visor pregunta
   * si el archivo cambio en el disco (`docs.check`). Es opaca: solo se compara.
   * Un servidor anterior no la manda, y el visor no pregunta. La de una pagina
   * web lleva despues de un punto la de sus archivos (`ownVersion`, §6.4.2).
   */
  version?: string;
  /**
   * Una imagen o un PDF que el visor puede mostrar (Hito 65, §6.4): lo dicen
   * sus bytes, no su nombre. Llega con `binary` en true, asi una pagina anterior
   * muestra lo de siempre. Los bytes no viajan aca: se piden con `files.media`.
   */
  media?: FileMedia;
}

/** Una huella de `FilePreview.hash`: SHA-256 en hex. */
export function isContentHash(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

// ---------------------------------------------------------------------------
// Imagenes y PDF en el visor, y si un documento cambio (Hito 65)
// ---------------------------------------------------------------------------

export type FileMediaKind = 'image' | 'pdf';

/** Los tipos que el servidor sirve: los de las firmas que reconoce, y ninguno mas. */
export const FILE_MEDIA_TYPES: Readonly<Record<string, FileMediaKind>> = {
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/gif': 'image',
  'image/webp': 'image',
  'application/pdf': 'pdf',
};

export interface FileMedia {
  kind: FileMediaKind;
  mediaType: string;
}

/** La direccion de un pase (`files.media`): la ruta nunca recibe un nombre de archivo (§2.4). */
export const FILE_MEDIA_URL_PATTERN = /^\/api\/files\/media\/[A-Za-z0-9_-]{22}$/;

/** Una pagina web, por su extension: se ve formateada en el visor (§6.4.2). */
export function isHtmlPath(path: string): boolean {
  return /\.html?$/i.test(path);
}

/**
 * La direccion de una pagina armada (§6.4.2): siempre la misma ruta, con el
 * pase en la consulta. Asi la interfaz puede decirle al navegador que el marco
 * no va a ningun otro lado.
 *
 * Los tramos `~` son de mentira: dejan leer cuantas carpetas subio una
 * direccion que armo la pagina. `../otra.html`, vista desde ahi, tiene un `~`
 * menos; sin ellos no se distinguiria de `otra.html`.
 */
export const FILE_PAGE_LEVELS = 6;
export const FILE_PAGE_FOLDER = `/api/files/page/${'~/'.repeat(FILE_PAGE_LEVELS)}`;
export const FILE_PAGE_PATH = `${FILE_PAGE_FOLDER}view`;
export const FILE_PAGE_PASS_PARAM = 'pass';
export const FILE_PAGE_URL_PATTERN = new RegExp(`^${FILE_PAGE_PATH}\\?${FILE_PAGE_PASS_PARAM}=[A-Za-z0-9_-]{22}$`);

/** La direccion que contesta `files.media`: la de una pagina para un HTML, y la de un pase de imagen o PDF para lo demas. */
export function isFileMediaUrl(path: string, url: unknown): url is string {
  return typeof url === 'string' && (isHtmlPath(path) ? FILE_PAGE_URL_PATTERN : FILE_MEDIA_URL_PATTERN).test(url);
}

/** Una version de un documento (`FilePreview.version`, `PlanContent.version`): corta y sin espacios. */
export function isDocVersion(value: unknown): value is string {
  return typeof value === 'string' && /^[\w:.-]{1,128}$/.test(value);
}

/**
 * De la version de una pagina web, la parte del propio archivo (§6.4.2): lo de
 * despues del punto es de sus CSS, sus imagenes y lo demas que usa. En Codigo
 * se ve solo el archivo, y un CSS que cambia no lo cambia.
 */
export function ownVersion(version: string): string {
  const dot = version.indexOf('.');
  return dot === -1 ? version : version.slice(0, dot);
}

export function parseFileMedia(value: unknown): FileMedia | null {
  const record = asRecord(value);
  if (record === null) return null;
  const mediaType = asString(record['mediaType']);
  const kind = mediaType === null ? undefined : FILE_MEDIA_TYPES[mediaType];
  // El tipo manda: un `kind` que no es el de su tipo no se muestra.
  return mediaType === null || kind === undefined || record['kind'] !== kind ? null : { kind, mediaType };
}

/** Un documento por el que se pregunta: un archivo por su ruta relativa, o un plan por su ref. */
export type DocCheckRef = { kind: 'file'; path: string } | { kind: 'plan'; ref: string };

/**
 * Lo que el servidor sabe de ese documento ahora: su version, `gone` si ya no
 * esta en el disco, o `unknown` si no se pudo mirar (un archivo tomado por otro
 * programa): ahi el visor no cambia lo que muestra.
 */
export type DocCheckResult = { state: 'version'; version: string } | { state: 'gone' } | { state: 'unknown' };

const DOC_CHECK_MAX_REF_CHARS = 1_024;

export function parseDocCheckRef(value: unknown): DocCheckRef | null {
  const record = asRecord(value);
  if (record === null) return null;
  const kind = asLiteral(record['kind'], ['file', 'plan'] as const);
  if (kind === 'file') {
    const docPath = asNonEmptyString(record['path']);
    return docPath === null || docPath.length > DOC_CHECK_MAX_REF_CHARS ? null : { kind, path: docPath };
  }
  if (kind === 'plan') {
    const ref = asNonEmptyString(record['ref']);
    return ref === null || ref.length > DOC_CHECK_MAX_REF_CHARS ? null : { kind, ref };
  }
  return null;
}

export function parseDocCheckResult(value: unknown): DocCheckResult | null {
  const record = asRecord(value);
  if (record === null) return null;
  const state = asLiteral(record['state'], ['version', 'gone', 'unknown'] as const);
  if (state === 'version') {
    const version = record['version'];
    return isDocVersion(version) ? { state, version } : null;
  }
  return state === null ? null : { state };
}

// ---------------------------------------------------------------------------
// Parsers
// ---------------------------------------------------------------------------

export function parseDirectoryEntry(value: unknown): DirectoryEntry | null {
  const record = asRecord(value);
  if (record === null) return null;

  const name = asNonEmptyString(record['name']);
  const entryPath = asNonEmptyString(record['path']);
  const kind = asLiteral(record['kind'], DIRECTORY_ENTRY_KINDS);
  const sizeBytes = asFiniteNumber(record['sizeBytes']);
  const modifiedAt = asFiniteNumber(record['modifiedAt']);

  if (
    name === null ||
    entryPath === null ||
    kind === null ||
    sizeBytes === null ||
    modifiedAt === null
  ) {
    return null;
  }

  const hidden = asLiteral(record['hidden'], HIDDEN_REASONS);
  const entry: DirectoryEntry = { name, path: entryPath, kind, sizeBytes, modifiedAt };
  return hidden === null ? entry : { ...entry, hidden };
}

export function parseFileSearchResult(value: unknown): FileSearchResult | null {
  const record = asRecord(value);
  if (record === null) return null;

  const query = asString(record['query']);
  const entries = asArrayOf(record['entries'], parseDirectoryEntry);
  if (query === null || entries === null) return null;

  return { query, entries, truncated: record['truncated'] === true };
}

export function parseDirectoryListing(value: unknown): DirectoryListing | null {
  const record = asRecord(value);
  if (record === null) return null;

  const listingPath = asString(record['path']);
  const entries = asArrayOf(record['entries'], parseDirectoryEntry);
  const hiddenCount = asFiniteNumber(record['hiddenCount']);
  if (listingPath === null || entries === null || hiddenCount === null) return null;

  return {
    path: listingPath,
    entries,
    truncated: record['truncated'] === true,
    hiddenCount,
  };
}

export function parseFilePreview(value: unknown): FilePreview | null {
  const record = asRecord(value);
  if (record === null) return null;

  const previewPath = asNonEmptyString(record['path']);
  const text = asString(record['text']);
  const sizeBytes = asFiniteNumber(record['sizeBytes']);
  const binary = asBoolean(record['binary']);
  if (previewPath === null || text === null || sizeBytes === null || binary === null) {
    return null;
  }

  const preview: FilePreview = {
    path: previewPath,
    language: asString(record['language']),
    text,
    sizeBytes,
    truncated: record['truncated'] === true,
    binary,
  };
  // Lo del Hito 65 es aditivo: sin forma, se ve como antes.
  const version = record['version'];
  if (isDocVersion(version)) preview.version = version;
  const media = parseFileMedia(record['media']);
  if (media !== null && binary) preview.media = media;
  // Sin una huella con forma no hay con que guardar: se ve, pero no se edita.
  const hash = record['hash'];
  return record['editable'] === true && isContentHash(hash) ? { ...preview, editable: true, hash } : preview;
}

// ---------------------------------------------------------------------------
// Selector de carpetas
// ---------------------------------------------------------------------------

/**
 * Un paso del selector de carpetas: donde estamos y que hay adentro.
 *
 * Sirve para abrir un proyecto en una carpeta que la app todavia no conoce: la
 * barra lista lo que esta en el historial de la CLI mas el directorio desde el
 * que se lanzo el servidor, y una carpeta nueva no aparece en ninguno de los
 * dos.
 *
 * **El cliente nunca compone una ruta.** El servidor se queda con la ruta
 * actual del selector y el cliente solo puede nombrar *un segmento de lo que el
 * servidor le acaba de listar*, subir un nivel, o saltar a una de las raices.
 * Es el criterio de CLAUDE.md 2.4 aplicado a un caso nuevo: la ruta la elige el
 * servidor a partir de algo que el mismo mostro.
 *
 * Y se lista **solo el nombre de cada directorio**. Ni archivos, ni tamanios,
 * ni contenido: para elegir una carpeta no hace falta nada mas, y cada campo de
 * mas es superficie de lectura que la app no necesitaba.
 */
export interface DirectoryPickerListing {
  pickerId: string;
  /** Ruta absoluta actual. Se muestra; no se acepta de vuelta. */
  path: string;
  /** Nombres de los subdirectorios, ordenados. */
  entries: string[];
  /** Raices donde se puede saltar: unidades en Windows, `/` y `~` fuera. */
  roots: string[];
  /** false en una raiz: no hay a donde subir. */
  canGoUp: boolean;
  /** true si habia mas subdirectorios de los que se transportan. */
  truncated: boolean;
}

export function parseDirectoryPickerListing(value: unknown): DirectoryPickerListing | null {
  const record = asRecord(value);
  if (record === null) return null;

  const pickerId = asNonEmptyString(record['pickerId']);
  const listingPath = asNonEmptyString(record['path']);
  const entries = asArrayOf(record['entries'], (entry) => asNonEmptyString(entry));
  const roots = asArrayOf(record['roots'], (entry) => asNonEmptyString(entry));
  if (pickerId === null || listingPath === null || entries === null || roots === null) {
    return null;
  }

  return {
    pickerId,
    path: listingPath,
    entries,
    roots,
    canGoUp: record['canGoUp'] === true,
    truncated: record['truncated'] === true,
  };
}
