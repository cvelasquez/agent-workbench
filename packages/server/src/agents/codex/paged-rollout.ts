/**
 * Las paginas de una sesion de Codex (§10.26): la conversacion entera, leida a
 * partir de la pagina mas nueva.
 *
 * Medido con la 0.172: volver atras con `Esc Esc` no toca ningun archivo. Abre
 * una pagina, `rollout-…-<sesion>_<pagina>.jsonl`, cuya linea 0 es una
 * `session_meta` con el mismo id y un `history_base`:
 *
 *   { thread_id, end_ordinal_exclusive, end_byte_offset }
 *
 * `thread_id` dice de que archivo sale lo anterior: el de la sesion (su id es
 * el de la sesion) o una pagina anterior (su id es el de esa pagina), asi que
 * las paginas se encadenan. `end_byte_offset` es el byte de ese archivo donde
 * empieza el turno deshecho, su `task_started`: de ese archivo vale lo de
 * antes. Una pagina sin `history_base` es haber vuelto al primer mensaje: la
 * conversacion empieza vacia, con el mismo id. Todo lo que sigue, compactar
 * incluido, se escribe en la pagina mas nueva.
 *
 * Lo que se entrega es una sola secuencia de lineas, como si fuera un archivo:
 *
 *   - la raiz (el archivo de la sesion, o una pagina sin `history_base`), desde
 *     el principio hasta su corte: su `session_meta` es la linea 0;
 *   - cada pagina intermedia, despues de su linea 0 y hasta su corte;
 *   - la pagina mas nueva, despues de su linea 0 y hasta el final, que es lo
 *     que Codex sigue escribiendo.
 *
 * Las `session_meta` de las paginas no se entregan: son de la misma sesion, y
 * el resto de la app espera una sola linea 0.
 *
 * Lo anterior a la pagina mas nueva no cambia nunca (Codex no vuelve a escribir
 * un archivo viejo): la cadena se arma una vez y se recuerda, y cada vuelta del
 * seguidor es un `stat` de la pagina. Si la cadena no cierra (un archivo que
 * falta, un corte que no cae en un salto de linea, una vuelta), se lee la
 * pagina sola, con su propia linea 0, y se avisa una vez en el log.
 */

import path from 'node:path';
import { asRecord } from '@agent-workbench/shared';
import { parseJsonlLine, type JsonlFileAccess, type JsonlHandle } from '../../jsonl-reader.js';
import { findSessionPages, findSessionRollout } from './find-rollout.js';
import { parseAnyRolloutFileName } from './paths.js';

/** Hasta donde se busca el fin de la linea 0: la `session_meta` pesa ~22 KB. */
const LINE_ZERO_MAX_BYTES = 1024 * 1024;
const LINE_ZERO_CHUNK_BYTES = 64 * 1024;

/** Cuantos archivos encadenados se siguen como mucho. */
export const PAGE_CHAIN_MAX_DEPTH = 64;

/** Cuanto se recuerda una cadena que no cerro antes de intentarla otra vez. */
const BROKEN_CHAIN_RETRY_MS = 30_000;

/** Cuantas cadenas se recuerdan. Una por pestana de Codex que volvio atras alcanza. */
const CHAIN_CACHE_MAX = 64;

const NEWLINE = 0x0a;

/** true si la ruta es la de una pagina (solo mira el nombre). */
export function isRolloutPage(filePath: string): boolean {
  const name = parseAnyRolloutFileName(path.basename(filePath));
  return name !== null && name.pageId !== null;
}

/** De donde sale lo anterior a una pagina. */
export interface HistoryBase {
  threadId: string;
  endByteOffset: number;
}

/**
 * El `history_base` de una `session_meta`: null si no tiene (la raiz), o
 * `'invalid'` si tiene uno que no se entiende.
 */
export function readHistoryBase(payload: Record<string, unknown>): HistoryBase | null | 'invalid' {
  const raw = payload['history_base'];
  if (raw === undefined || raw === null) return null;
  const base = asRecord(raw);
  if (base === null) return 'invalid';
  const threadId = base['thread_id'];
  const endByteOffset = base['end_byte_offset'];
  if (typeof threadId !== 'string' || threadId.length === 0) return 'invalid';
  if (typeof endByteOffset !== 'number' || !Number.isSafeInteger(endByteOffset) || endByteOffset < 0) return 'invalid';
  return { threadId: threadId.toLowerCase(), endByteOffset };
}

/** La linea 0 de un archivo todavia no termino de escribirse: no hay nada que leer aun. */
export class IncompleteLineZeroError extends Error {
  constructor(filePath: string) {
    super(`Codex page without a complete first line yet: ${path.basename(filePath)}`);
  }
}

interface LineZero {
  /** El byte siguiente al salto de linea de la linea 0. */
  end: number;
  sessionId: string;
  base: HistoryBase | null | 'invalid';
}

async function readLineZero(filePath: string, files: JsonlFileAccess): Promise<LineZero> {
  const handle = await files.open(filePath);
  try {
    const chunks: Buffer[] = [];
    let position = 0;
    const buffer = Buffer.allocUnsafe(LINE_ZERO_CHUNK_BYTES);
    while (position < LINE_ZERO_MAX_BYTES) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(LINE_ZERO_CHUNK_BYTES, LINE_ZERO_MAX_BYTES - position), position);
      if (bytesRead === 0) break;
      const newline = buffer.subarray(0, bytesRead).indexOf(NEWLINE);
      if (newline !== -1) {
        chunks.push(Buffer.from(buffer.subarray(0, newline)));
        const record = parseJsonlLine(Buffer.concat(chunks).toString('utf8').trim());
        const payload = record !== null && record['type'] === 'session_meta' ? asRecord(record['payload']) : null;
        const id = payload?.['id'];
        if (payload === null || typeof id !== 'string') throw new Error(`no session_meta on the first line of ${path.basename(filePath)}`);
        return { end: position + newline + 1, sessionId: id.toLowerCase(), base: readHistoryBase(payload) };
      }
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
      position += bytesRead;
    }
    throw new IncompleteLineZeroError(filePath);
  } finally {
    await handle.close();
  }
}

/** true si `offset` es el principio de una linea de ese archivo. */
async function startsLine(filePath: string, offset: number, files: JsonlFileAccess): Promise<boolean> {
  if (offset === 0) return true;
  const handle = await files.open(filePath);
  try {
    const byte = Buffer.alloc(1);
    const { bytesRead } = await handle.read(byte, 0, 1, offset - 1);
    return bytesRead === 1 && byte[0] === NEWLINE;
  } finally {
    await handle.close();
  }
}

/** Un trozo cerrado de un archivo anterior a la pagina mas nueva. */
interface Segment {
  filePath: string;
  start: number;
  end: number;
}

interface Chain {
  /** Lo de antes de la pagina mas nueva, en orden. Vacio si la pagina es la raiz o se lee sola. */
  prefix: readonly Segment[];
  prefixLength: number;
  /** Desde donde se lee la pagina mas nueva: despues de su linea 0, o 0 si es la raiz o se lee sola. */
  headStart: number;
  /** La cadena no cerro y la pagina se lee sola. */
  broken: boolean;
  builtAt: number;
}

const chains = new Map<string, Chain>();
const warnedBroken = new Set<string>();

/** Olvida las cadenas recordadas. Para el chequeo, que reescribe archivos con la misma ruta. */
export function forgetPagedRollouts(): void {
  chains.clear();
  warnedBroken.clear();
}

function remember(headPath: string, chain: Chain): Chain {
  chains.delete(headPath);
  chains.set(headPath, chain);
  while (chains.size > CHAIN_CACHE_MAX) {
    const oldest = chains.keys().next().value;
    if (oldest === undefined) break;
    chains.delete(oldest);
  }
  return chain;
}

/** Las paginas de la sesion por su id, el `.jsonl` antes que su comprimido. */
async function pagesById(sessionId: string): Promise<Map<string, string>> {
  const byId = new Map<string, string>();
  for (const file of await findSessionPages(sessionId)) {
    const name = parseAnyRolloutFileName(path.basename(file));
    if (name === null || name.pageId === null) continue;
    const known = byId.get(name.pageId);
    if (known === undefined || (parseAnyRolloutFileName(path.basename(known))?.compressed === true && !name.compressed)) {
      byId.set(name.pageId, file);
    }
  }
  return byId;
}

/**
 * Arma la cadena de `headPath`. Lanza `IncompleteLineZeroError` si su linea 0
 * no esta entera; cualquier otra falla deja la pagina sola.
 */
async function buildChain(headPath: string, files: JsonlFileAccess, now: number): Promise<Chain> {
  const head = parseAnyRolloutFileName(path.basename(headPath));
  if (head === null || head.pageId === null) throw new Error(`not a Codex page: ${path.basename(headPath)}`);
  const sessionId = head.sessionId;
  const alone = (reason: string): Chain => {
    if (!warnedBroken.has(headPath)) {
      warnedBroken.add(headPath);
      console.warn(`[codex] page ${path.basename(headPath)}: ${reason}; reading the page alone.`);
    }
    return { prefix: [], prefixLength: 0, headStart: 0, broken: true, builtAt: now };
  };

  const headZero = await readLineZero(headPath, files);
  if (headZero.sessionId !== sessionId) return alone('its session_meta is from another session');
  if (headZero.base === 'invalid') return alone('its history_base is not readable');
  if (headZero.base === null) return { prefix: [], prefixLength: 0, headStart: 0, broken: false, builtAt: now };

  const reversed: Segment[] = [];
  const visited = new Set<string>([head.pageId]);
  let pages: Map<string, string> | null = null;
  let base: HistoryBase = headZero.base;
  for (let depth = 0; ; depth += 1) {
    if (depth >= PAGE_CHAIN_MAX_DEPTH) return alone(`more than ${PAGE_CHAIN_MAX_DEPTH} chained files`);
    let parentPath: string | null;
    if (base.threadId === sessionId) {
      parentPath = await findSessionRollout(sessionId);
    } else {
      if (visited.has(base.threadId)) return alone('its chain goes in a circle');
      visited.add(base.threadId);
      pages ??= await pagesById(sessionId);
      parentPath = pages.get(base.threadId) ?? null;
    }
    if (parentPath === null) return alone(`the file of ${base.threadId} is missing`);

    let zero: LineZero;
    let size: number;
    try {
      zero = await readLineZero(parentPath, files);
      size = await files.size(parentPath);
    } catch {
      return alone(`${path.basename(parentPath)} can't be read`);
    }
    if (zero.sessionId !== sessionId) return alone(`${path.basename(parentPath)} is from another session`);
    if (zero.base === 'invalid') return alone(`${path.basename(parentPath)} has a history_base that is not readable`);
    const cut = base.endByteOffset;
    if (cut < zero.end || cut > size) return alone(`its cut (${cut}) is outside ${path.basename(parentPath)}`);
    if (!(await startsLine(parentPath, cut, files).catch(() => false))) {
      return alone(`its cut (${cut}) is not at the start of a line of ${path.basename(parentPath)}`);
    }

    if (zero.base === null) {
      // La raiz: desde el principio, con su `session_meta`.
      reversed.push({ filePath: parentPath, start: 0, end: cut });
      break;
    }
    reversed.push({ filePath: parentPath, start: zero.end, end: cut });
    base = zero.base;
  }

  const prefix = reversed.reverse();
  return {
    prefix,
    prefixLength: prefix.reduce((total, segment) => total + (segment.end - segment.start), 0),
    headStart: headZero.end,
    broken: false,
    builtAt: now,
  };
}

/** Un archivo hecho de trozos de otros: los de la cadena y la pagina hasta el final. */
function segmentedHandle(chain: Chain, headPath: string, files: JsonlFileAccess, onError: () => void): JsonlHandle {
  const pieces = [
    ...chain.prefix.map((segment) => ({ filePath: segment.filePath, start: segment.start, length: segment.end - segment.start })),
    { filePath: headPath, start: chain.headStart, length: Number.POSITIVE_INFINITY },
  ];
  const handles = new Map<string, JsonlHandle>();
  const handleOf = async (filePath: string): Promise<JsonlHandle> => {
    const known = handles.get(filePath);
    if (known !== undefined) return known;
    const opened = await files.open(filePath);
    handles.set(filePath, opened);
    return opened;
  };

  return {
    async read(buffer, offset, length, position) {
      try {
        let copied = 0;
        let pieceStart = 0;
        for (const piece of pieces) {
          if (copied >= length) break;
          const pieceEnd = pieceStart + piece.length;
          const at = position + copied;
          if (at < pieceEnd) {
            const within = at - pieceStart;
            const wanted = Math.min(length - copied, piece.length - within);
            const handle = await handleOf(piece.filePath);
            let got = 0;
            while (got < wanted) {
              const { bytesRead } = await handle.read(buffer, offset + copied + got, wanted - got, piece.start + within + got);
              if (bytesRead === 0) break;
              got += bytesRead;
            }
            copied += got;
            // Un trozo mas corto de lo esperado: se entrega lo que hay, como un archivo que termina ahi.
            if (got < wanted) break;
          }
          pieceStart = pieceEnd;
        }
        return { bytesRead: copied };
      } catch (error) {
        onError();
        throw error;
      }
    },
    async stat() {
      const headSize = await files.size(headPath);
      return { size: chain.prefixLength + Math.max(0, headSize - chain.headStart) };
    },
    async close() {
      const opened = [...handles.values()];
      handles.clear();
      await Promise.all(opened.map((handle) => handle.close().catch(() => undefined)));
    },
  };
}

/**
 * El acceso a una pagina como un solo archivo (ver arriba). `files` lee cada
 * archivo tal cual: el `.jsonl`, o el comprimido ya descomprimido.
 */
export function createPagedRolloutAccess(files: JsonlFileAccess, now: () => number = Date.now): JsonlFileAccess {
  const chainOf = async (headPath: string): Promise<Chain> => {
    const known = chains.get(headPath);
    if (known !== undefined && (!known.broken || now() - known.builtAt < BROKEN_CHAIN_RETRY_MS)) return known;
    return remember(headPath, await buildChain(headPath, files, now()));
  };
  const forget = (headPath: string): void => {
    chains.delete(headPath);
  };

  return {
    size: async (headPath) => {
      const chain = await chainOf(headPath);
      const headSize = await files.size(headPath);
      return chain.prefixLength + Math.max(0, headSize - chain.headStart);
    },
    open: async (headPath) => segmentedHandle(await chainOf(headPath), headPath, files, () => forget(headPath)),
  };
}
