/**
 * Donde esta el rollout de una sesion de Codex, conociendo solo su id.
 *
 * El nombre del archivo lleva el id, pero la carpeta es el dia **local** en que
 * se creo el hilo, y eso no se deduce del id salvo que sea un uuid v7: sus
 * primeros 48 bits son la hora de creacion. Con eso se miran tres carpetas en
 * vez de recorrer el historial entero.
 *
 * Solo `readdir` y `stat` de `sessions/` y `archived_sessions/`: ningun archivo
 * se abre aca.
 *
 * Desde la 0.162 hay ademas rollouts comprimidos (`.jsonl.zst`, §10.12), que
 * se buscan aparte: un `.jsonl` de la misma sesion gana siempre, porque es el
 * que `codex resume` escribe al descomprimirla.
 *
 * Y desde la 0.172, paginas (§10.26): volver atras abre otro archivo de la
 * misma sesion, en la carpeta del dia en que se vuelve, y la sesion sigue en
 * la pagina mas nueva. `findReadableRollout` devuelve esa.
 */

import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  codexArchivedRoot,
  codexSessionsRoot,
  isUuid,
  localDayFolders,
  parseAnyRolloutFileName,
  parseCompressedRolloutFileName,
  parseCompressedRolloutPageFileName,
  parseRolloutFileName,
  parseRolloutPageFileName,
  uuidV7Millis,
  type RolloutFileName,
} from './paths.js';

const DAY_MS = 86_400_000;

/** Tope del recorrido completo, para un id que no es v7. */
export const FULL_WALK_MAX_FILES = 5_000;

const YEAR = /^\d{4}$/;
const TWO_DIGITS = /^\d{2}$/;

async function entriesOf(folder: string): Promise<Dirent[]> {
  try {
    return await readdir(folder, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Subcarpetas con nombre de ese formato, en orden de nombre. */
async function numberedFolders(folder: string, pattern: RegExp): Promise<string[]> {
  return (await entriesOf(folder))
    .filter((entry) => entry.isDirectory() && pattern.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/** Que nombres cuentan: los que se leen, o los comprimidos. */
type NameParser = (name: string) => RolloutFileName | null;

async function filesIn(folder: string, parse: NameParser): Promise<string[]> {
  return (await entriesOf(folder))
    .filter((entry) => entry.isFile() && parse(entry.name) !== null)
    .map((entry) => entry.name)
    .sort()
    .map((name) => path.join(folder, name));
}

/**
 * Los rollouts de una carpeta, en orden de nombre. Solo los nombres que se
 * leen (`ROLLOUT_FILE_PATTERN`); lo demas se salta.
 */
export function rolloutFilesIn(folder: string): Promise<string[]> {
  return filesIn(folder, parseRolloutFileName);
}

async function walk(root: string, limit: number, parse: NameParser): Promise<string[]> {
  return walkSince(root, null, limit, parse);
}

/** `AAAAMMDD` del dia local de `epochMs`, para comparar con las carpetas de dia. */
function localDayKey(epochMs: number): string {
  const date = new Date(epochMs);
  return `${String(date.getFullYear()).padStart(4, '0')}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * Como `walk`, pero solo las carpetas de dia desde `since` (`AAAAMMDD`): las
 * anteriores se saltan sin listarlas. Solo se listan las carpetas que existen,
 * asi que el costo es el de los dias en que se uso Codex, no el de los del
 * calendario.
 */
async function walkSince(root: string, since: string | null, limit: number, parse: NameParser): Promise<string[]> {
  const files: string[] = [];
  for (const year of await numberedFolders(root, YEAR)) {
    if (since !== null && year < since.slice(0, 4)) continue;
    for (const month of await numberedFolders(path.join(root, year), TWO_DIGITS)) {
      if (since !== null && `${year}${month}` < since.slice(0, 6)) continue;
      for (const day of await numberedFolders(path.join(root, year, month), TWO_DIGITS)) {
        if (since !== null && `${year}${month}${day}` < since) continue;
        for (const file of await filesIn(path.join(root, year, month, day), parse)) {
          files.push(file);
          if (files.length >= limit) return files;
        }
      }
    }
  }
  return files;
}

/**
 * Todos los rollouts de `sessions/<AAAA>/<MM>/<DD>/`, en orden de carpeta y de
 * nombre. Una carpeta que no tiene esa forma se salta sin entrar.
 */
export function walkSessionFiles(root: string, limit = Number.POSITIVE_INFINITY): Promise<string[]> {
  return walk(root, limit, parseRolloutFileName);
}

/** Los rollouts comprimidos de una carpeta, como `rolloutFilesIn`. */
export function compressedRolloutFilesIn(folder: string): Promise<string[]> {
  return filesIn(folder, parseCompressedRolloutFileName);
}

/** Los rollouts comprimidos de `sessions/`, como `walkSessionFiles`. */
export function walkCompressedSessionFiles(root: string, limit = Number.POSITIVE_INFINITY): Promise<string[]> {
  return walk(root, limit, parseCompressedRolloutFileName);
}

/** Todos los archivos de sesiones de una carpeta: los suyos y las paginas, comprimidos o no (§10.26). */
export function allRolloutFilesIn(folder: string): Promise<string[]> {
  return filesIn(folder, parseAnyRolloutFileName);
}

/** Todos los archivos de sesiones de `sessions/`, como `walkSessionFiles` pero con las paginas. */
export function walkAllSessionFiles(root: string, limit = Number.POSITIVE_INFINITY): Promise<string[]> {
  return walk(root, limit, parseAnyRolloutFileName);
}

/** Solo las paginas de esa sesion, comprimidas o no. */
function pagesOfSession(sessionId: string): NameParser {
  return (name) => {
    const page = parseRolloutPageFileName(name) ?? parseCompressedRolloutPageFileName(name);
    return page !== null && page.sessionId === sessionId ? page : null;
  };
}

/**
 * Las paginas de `sessionId` (§10.26), comprimidas o no, en orden de carpeta.
 *
 * Una pagina va a la carpeta del dia en que se volvio atras, que puede ser
 * cualquiera desde el de la sesion. De un v7 se miran las carpetas de dia que
 * existen desde la vispera del suyo; de un id que no es v7 (una sesion de antes
 * de los v7, reanudada con la 0.172), todas. Y `archived_sessions/`.
 */
export async function findSessionPages(sessionId: string, roots: FindRolloutRoots = {}): Promise<string[]> {
  const id = sessionId.toLowerCase();
  if (!isUuid(id)) return [];
  const sessionsRoot = roots.sessionsRoot !== undefined ? roots.sessionsRoot : codexSessionsRoot();
  const archivedRoot = roots.archivedRoot !== undefined ? roots.archivedRoot : codexArchivedRoot();
  const parse = pagesOfSession(id);
  const ms = uuidV7Millis(id);
  const pages: string[] = [];
  if (sessionsRoot !== null) {
    pages.push(...(await walkSince(sessionsRoot, ms === null ? null : localDayKey(ms - DAY_MS), FULL_WALK_MAX_FILES, parse)));
  }
  if (archivedRoot !== null) pages.push(...(await filesIn(archivedRoot, parse)));
  return pages;
}

/** Las paginas de esa sesion en una sola carpeta: la del dia de hoy, para el seguidor (§10.26). */
export function sessionPagesIn(folder: string, sessionId: string): Promise<string[]> {
  return filesIn(folder, pagesOfSession(sessionId.toLowerCase()));
}

/**
 * Cual de dos archivos de una sesion es el que se lee hoy: positivo si `a`
 * gana. Una pagina gana a la sesion, la pagina mas nueva (por la hora de su
 * id v7, y entre iguales por el id) a las otras, y el `.jsonl` a su comprimido.
 */
export function compareRolloutFiles(a: string, b: string): number {
  const nameA = parseAnyRolloutFileName(path.basename(a));
  const nameB = parseAnyRolloutFileName(path.basename(b));
  if (nameA === null || nameB === null) return nameA === null ? (nameB === null ? 0 : -1) : 1;
  if ((nameA.pageId === null) !== (nameB.pageId === null)) return nameA.pageId === null ? -1 : 1;
  if (nameA.pageId !== null && nameB.pageId !== null && nameA.pageId !== nameB.pageId) {
    const msA = uuidV7Millis(nameA.pageId) ?? -1;
    const msB = uuidV7Millis(nameB.pageId) ?? -1;
    if (msA !== msB) return msA - msB;
    return nameA.pageId < nameB.pageId ? -1 : 1;
  }
  if (nameA.compressed !== nameB.compressed) return nameA.compressed ? -1 : 1;
  return 0;
}

/** El que se lee de una lista de archivos de la misma sesion (`compareRolloutFiles`), o null. */
export function currentRolloutOf(files: readonly string[]): string | null {
  let best: string | null = null;
  for (const file of files) {
    if (parseAnyRolloutFileName(path.basename(file)) === null) continue;
    if (best === null || compareRolloutFiles(file, best) > 0) best = file;
  }
  return best;
}

/** El primer rollout de la lista que es de esa sesion. */
function matching(files: readonly string[], sessionId: string, parse: NameParser): string | null {
  for (const file of files) {
    if (parse(path.basename(file))?.sessionId === sessionId) return file;
  }
  return null;
}

export interface FindRolloutRoots {
  sessionsRoot?: string | null;
  archivedRoot?: string | null;
}

/**
 * La ruta del rollout de `sessionId`, o null.
 *
 * 1. Un v7: la carpeta de su dia local y las de al lado (la hora del uuid queda
 *    hasta un segundo antes de la del hilo, y un reloj o una zona horaria
 *    distintos pueden correr el dia).
 * 2. `archived_sessions/`, que es una sola carpeta.
 * 3. Un id que no es v7: el recorrido completo, con tope.
 */
export function findRollout(sessionId: string, roots: FindRolloutRoots = {}): Promise<string | null> {
  return find(sessionId, roots, parseRolloutFileName);
}

/**
 * La ruta del rollout **comprimido** de `sessionId`, o null. Se busca igual que
 * `findRollout`.
 *
 * Una sesion que la app de escritorio de Codex comprimio se puede reanudar
 * (`codex resume` la descomprime): sin contarla, despertar su pestana abria
 * una sesion **nueva** y la pestana perdia la suya (§10.12).
 */
export function findCompressedRollout(sessionId: string, roots: FindRolloutRoots = {}): Promise<string | null> {
  return find(sessionId, roots, parseCompressedRolloutFileName);
}

/**
 * El archivo propio de `sessionId`, sin las paginas: el `.jsonl` si esta, si no
 * el comprimido, o null. Es la raiz de la conversacion cuando hay paginas.
 */
export async function findSessionRollout(sessionId: string, roots: FindRolloutRoots = {}): Promise<string | null> {
  return (await findRollout(sessionId, roots)) ?? (await findCompressedRollout(sessionId, roots));
}

/**
 * El rollout que se lee de `sessionId`, o null: la pagina mas nueva si volvio
 * atras alguna vez (§10.26), si no el suyo, el `.jsonl` antes que el
 * comprimido. Las paginas se leen enteras desde esa (`paged-rollout.ts`).
 */
export async function findReadableRollout(sessionId: string, roots: FindRolloutRoots = {}): Promise<string | null> {
  return currentRolloutOf(await findSessionPages(sessionId, roots)) ?? (await findSessionRollout(sessionId, roots));
}

async function find(sessionId: string, roots: FindRolloutRoots, parse: NameParser): Promise<string | null> {
  const id = sessionId.toLowerCase();
  if (!isUuid(id)) return null;
  const sessionsRoot = roots.sessionsRoot !== undefined ? roots.sessionsRoot : codexSessionsRoot();
  const archivedRoot = roots.archivedRoot !== undefined ? roots.archivedRoot : codexArchivedRoot();

  const ms = uuidV7Millis(id);
  if (ms !== null && sessionsRoot !== null) {
    for (const folder of localDayFolders(sessionsRoot, ms - DAY_MS, ms + DAY_MS)) {
      const found = matching(await filesIn(folder, parse), id, parse);
      if (found !== null) return found;
    }
  }

  if (archivedRoot !== null) {
    const found = matching(await filesIn(archivedRoot, parse), id, parse);
    if (found !== null) return found;
  }

  if (ms === null && sessionsRoot !== null) {
    return matching(await walk(sessionsRoot, FULL_WALK_MAX_FILES, parse), id, parse);
  }
  return null;
}
