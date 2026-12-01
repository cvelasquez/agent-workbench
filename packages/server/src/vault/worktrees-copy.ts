/**
 * Las ramas aparte de cada PC en el respaldo (30-11-2026, §13.17).
 *
 * Cada PC publica un resumen de su registro de ramas (`worktrees.json`, §6.38)
 * en `worktrees/<equipo>-<hash8>/worktrees.json`: la carpeta, la rama, de que
 * rama salio, si ya se quito y que conversaciones se le pasaron. Otra PC con el
 * mismo respaldo lo lee para ubicar en su rama una conversacion que aca solo
 * esta en el respaldo, y para ofrecer esas ramas en los `+` (`worktrees/peers.ts`).
 *
 * Lo que no es evidente:
 *
 *  - **No es el registro.** Ni las huellas de las notas, ni las revisiones, ni el
 *    id con que se actua sobre una rama: con esto no se quita ni se integra nada.
 *  - **Es la foto de hoy**, como la lista de notas: se reescribe si cambio, y
 *    vacia si ya no hay ramas, para que la otra PC deje de ofrecerlas.
 *  - **Lo que se lee se valida entero** (`parsePeerWorktree`), y una que no se
 *    entiende se descarta sola.
 *  - **Nada de esto toca un repositorio ni la carpeta de una CLI.**
 */

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { asArrayFiltered, asFiniteNumber, asRecord, asString } from '@agent-workbench/shared';
import { parsePeerWorktree, type PeerWorktree } from '../worktrees/peers.js';
import { listPeerLists, type PeerListCache } from './peer-lists.js';
import { worktreesCopyFile, worktreesRoot } from './paths.js';
import { DEFAULT_WRITE_DEPS, ensureVaultMarker, writeFileAtomic, type VaultWriteDeps } from './write.js';

export const WORKTREES_COPY_FORMAT = 1;
/** Mas que esto no es una lista nuestra: el registro guarda a lo sumo 300 ramas quitadas. */
export const WORKTREES_COPY_MAX_BYTES = 4 * 1024 * 1024;
/** Tope de ramas que se leen de una PC. */
const MAX_WORKTREES = 1_000;
const HOST_MAX_CHARS = 120;

/** La lista de una PC, ya validada. */
export interface WorktreesCopy {
  sourceId: string;
  host: string;
  copiedAt: number;
  worktrees: PeerWorktree[];
}

export type WorktreesCopyCache = PeerListCache<WorktreesCopy>;

/** La lista de una PC, o null si no es una lista nuestra (otro formato, JSON roto). */
export function parseWorktreesCopy(raw: string, sourceId: string, platform: string): WorktreesCopy | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const record = asRecord(parsed);
  if (record === null || record['format'] !== WORKTREES_COPY_FORMAT) return null;
  const host = asString(record['host']);
  const copiedAt = asFiniteNumber(record['copiedAt']);
  const list = Array.isArray(record['worktrees']) ? record['worktrees'].slice(0, MAX_WORKTREES) : null;
  const worktrees = asArrayFiltered(list, (value) => parsePeerWorktree(value, platform));
  if (host === null || copiedAt === null || worktrees === null) return null;
  return { sourceId, host: host.slice(0, HOST_MAX_CHARS), copiedAt, worktrees };
}

/** Lo que dice la lista de esta PC que ya esta escrita, sin validar: solo para comparar. null si no hay o no se lee. */
async function previousList(file: string): Promise<{ host: unknown; worktrees: unknown } | null> {
  try {
    const record = asRecord(JSON.parse(await readFile(file, 'utf8')));
    return record === null || record['format'] !== WORKTREES_COPY_FORMAT ? null : { host: record['host'], worktrees: record['worktrees'] };
  } catch {
    return null;
  }
}

/**
 * Publica las ramas de esta PC si cambiaron. Sin ramas y sin una lista anterior
 * no crea nada. Devuelve si escribio.
 */
export async function copyWorktrees(
  dir: string,
  input: { sourceId: string; host: string; worktrees: readonly PeerWorktree[] },
  deps: VaultWriteDeps = DEFAULT_WRITE_DEPS,
): Promise<boolean> {
  const target = worktreesCopyFile(dir, input.sourceId);
  const previous = await previousList(target);
  if (previous === null && input.worktrees.length === 0) return false;
  // Se compara sin la fecha: sin cambios no se reescribe, y el sincronizador no tiene nada que subir.
  if (previous !== null && previous.host === input.host && JSON.stringify(previous.worktrees) === JSON.stringify(input.worktrees)) {
    return false;
  }
  await ensureVaultMarker(dir, deps);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFileAtomic(
    target,
    `${JSON.stringify({ format: WORKTREES_COPY_FORMAT, host: input.host, copiedAt: deps.now(), worktrees: input.worktrees })}\n`,
    deps,
  );
  return true;
}

/** Las listas de las otras PCs, la mas nueva primero. */
export async function listWorktreesCopies(
  dir: string,
  selfId: string,
  platform: string,
  cache: WorktreesCopyCache = new Map(),
): Promise<WorktreesCopy[]> {
  const copies = await listPeerLists(
    {
      root: worktreesRoot(dir),
      fileOf: (sourceId) => worktreesCopyFile(dir, sourceId),
      selfId,
      maxBytes: WORKTREES_COPY_MAX_BYTES,
      parse: (raw, sourceId) => parseWorktreesCopy(raw, sourceId, platform),
    },
    cache,
  );
  return copies.sort((a, b) => b.copiedAt - a.copiedAt);
}
