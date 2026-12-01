/**
 * Las listas que cada PC deja en el respaldo para las demas: las notas sueltas
 * (§13.16) y las ramas aparte (§13.17).
 *
 * Una carpeta por PC, con la forma de `NOTES_SOURCE_ID_PATTERN`, y adentro un
 * archivo con un nombre fijo: una lista por PC, porque una sola para todas se
 * pisaria por el sincronizador, y con el nombre fijo una copia de conflicto
 * suya (`notes-PC.json`) no se lee.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { isNotesSourceId } from '@agent-workbench/shared';

/** Lo que se recuerda de cada lista leida, para no releerla si no cambio. */
export type PeerListCache<T> = Map<string, { mtimeMs: number; size: number; copy: T | null }>;

/** Una lista, o null si no esta, no es un archivo, pesa mas que el tope o no es nuestra. */
export async function readPeerList<T>(
  file: string,
  sourceId: string,
  maxBytes: number,
  parse: (raw: string, sourceId: string) => T | null,
): Promise<T | null> {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > maxBytes) return null;
    return parse(await readFile(file, 'utf8'), sourceId);
  } catch {
    return null;
  }
}

export interface PeerListsOptions<T> {
  /** La carpeta con una subcarpeta por PC. */
  root: string;
  /** El archivo de una PC, dentro de su subcarpeta. */
  fileOf(sourceId: string): string;
  /** La de esta PC, que no se lee. */
  selfId: string;
  maxBytes: number;
  /** null si no es una lista nuestra (otro formato, JSON roto): no se lista (D15). */
  parse(raw: string, sourceId: string): T | null;
}

/**
 * Las listas de las otras PCs: cada carpeta de `root` con forma de fuente, menos
 * la de esta PC. Cuesta un `stat` por PC si no cambio nada.
 */
export async function listPeerLists<T>(options: PeerListsOptions<T>, cache: PeerListCache<T>): Promise<T[]> {
  let entries;
  try {
    entries = await readdir(options.root, { withFileTypes: true });
  } catch {
    cache.clear();
    return [];
  }
  const copies: T[] = [];
  const present = new Set<string>();
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === options.selfId || !isNotesSourceId(entry.name)) continue;
    const file = options.fileOf(entry.name);
    present.add(entry.name);
    let info;
    try {
      info = await stat(file);
    } catch {
      cache.delete(entry.name);
      continue;
    }
    const cached = cache.get(entry.name);
    let copy: T | null;
    if (cached !== undefined && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      copy = cached.copy;
    } else {
      copy = await readPeerList(file, entry.name, options.maxBytes, options.parse);
      cache.set(entry.name, { mtimeMs: info.mtimeMs, size: info.size, copy });
    }
    if (copy !== null) copies.push(copy);
  }
  for (const name of [...cache.keys()]) if (!present.has(name)) cache.delete(name);
  return copies;
}
