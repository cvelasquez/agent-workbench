/**
 * Las ramas aparte que creó la app en las otras PCs del usuario (30-11-2026,
 * §13.17).
 *
 * El registro de ramas (`worktrees.json`) es de cada PC y no viaja. Con el
 * respaldo encendido, cada PC deja en él un resumen del suyo
 * (`vault/worktrees-copy.ts`), y acá vive, en memoria, lo que dijeron las demás.
 * Sirve para tres cosas, y ninguna escribe:
 *
 *  - ubicar en su rama una conversación que otra PC pasó a una (Hito 54) y que
 *    acá sólo está en el respaldo: su archivo dice la carpeta donde nació. Y
 *    desde el hito 62, en la carpeta principal la que volvió de una rama;
 *  - ofrecer en los `+` las ramas creadas allá, si su carpeta está también acá
 *    (llegó por un sincronizador);
 *  - mirar el estado de esas ramas en Cambios contra la base de la que salieron.
 *
 * **Nunca para cambiar nada.** Quitar, integrar, revisar y devolver notas salen
 * sólo del registro de esta PC (§2.1): es el que sabe qué se copió a cada rama.
 *
 * Lo que llega es un archivo de la carpeta del respaldo, así que se valida
 * entero, y ni aun así se le cree la carpeta: el `+` exige que el `.git` de ahí
 * la haga una rama aparte de ese repo, y la barra, que sea una rama aparte por
 * su `.git` o por la forma de su ruta.
 */

import {
  asArrayFiltered,
  asCommitId,
  asNonEmptyString,
  asRecord,
  branchNameProblem,
  type AgentId,
} from '@agent-workbench/shared';
import { isAbsoluteDir } from '../settings-store.js';
import { samePathShape } from './checkout.js';
import {
  parseMovedSession,
  parseReturnedSession,
  type MovedSession,
  type ReturnedSession,
  type WorktreeRecord,
} from './store.js';

/** Una ruta más larga no es de una carpeta que la app haya creado. */
const PATH_MAX_CHARS = 1_024;
/** La base puede ser cualquier rama del repo, no sólo una que la app deja crear. */
const BASE_MAX_CHARS = 250;

/** Lo que una PC publica de una rama aparte suya. Nada de sus notas ni de sus revisiones. */
export interface PeerWorktree {
  mainRoot: string;
  path: string;
  branch: string;
  /** La rama de la que salió. */
  base: string;
  /** El commit del que salió una rama nueva: mientras siga ahí no trajo nada (`WorktreeRecord.startCommit`). */
  startCommit: string | null;
  /** true si esa PC ya quitó su carpeta: no se ofrece, pero sus conversaciones siguen siendo de ahí. */
  removed: boolean;
  movedSessions: MovedSession[];
  /** Hito 62. Las que volvieron de esta rama a la carpeta de su base. Ausente en una PC anterior: ninguna. */
  returnedSessions: ReturnedSession[];
}

/** El registro de esta PC, como se publica. */
export function publishedWorktrees(records: readonly WorktreeRecord[]): PeerWorktree[] {
  return records.map((record) => ({
    mainRoot: record.mainRoot,
    path: record.path,
    branch: record.branch,
    base: record.base,
    startCommit: record.startCommit,
    removed: record.removedAt !== null,
    movedSessions: record.movedSessions.map(({ agent, sessionId, movedAt }) => ({ agent, sessionId, movedAt })),
    returnedSessions: record.returnedSessions.map(({ agent, sessionId, to, returnedAt }) => ({ agent, sessionId, to, returnedAt })),
  }));
}

/** Un texto de un renglón: sin saltos ni otros caracteres de control. */
function asLine(value: unknown, max: number): string | null {
  const text = asNonEmptyString(value);
  // eslint-disable-next-line no-control-regex
  return text === null || text.length > max || /[\u0000-\u001f\u007f]/.test(text) ? null : text;
}

function asFolder(value: unknown, platform: string): string | null {
  const folder = asLine(value, PATH_MAX_CHARS);
  return folder !== null && isAbsoluteDir(folder, platform) ? folder : null;
}

/**
 * Una rama que publicó otra PC, o null si no se sostiene. Una ruta de otro
 * sistema (la de una Mac leída en Windows) tampoco entra: acá no existe.
 */
export function parsePeerWorktree(value: unknown, platform: string): PeerWorktree | null {
  const record = asRecord(value);
  if (record === null) return null;
  const mainRoot = asFolder(record['mainRoot'], platform);
  const folder = asFolder(record['path'], platform);
  const branch = asNonEmptyString(record['branch']);
  const base = asLine(record['base'], BASE_MAX_CHARS);
  const movedSessions = asArrayFiltered(record['movedSessions'], parseMovedSession);
  if (mainRoot === null || folder === null || branch === null || base === null || movedSessions === null) return null;
  if (branchNameProblem(branch) !== null) return null;
  return {
    mainRoot,
    path: folder,
    branch,
    base,
    startCommit: asCommitId(record['startCommit']),
    // Sólo se da por viva la que lo dice: la duda no ofrece una carpeta.
    removed: record['removed'] !== false,
    movedSessions,
    // Ausente en una PC anterior: ninguna. Una ruta de otro sistema no entra, como las de arriba.
    returnedSessions: (asArrayFiltered(record['returnedSessions'], parseReturnedSession) ?? []).filter(
      (returned) => asFolder(returned.to, platform) !== null,
    ),
  };
}

const sessionKey = (agent: string, sessionId: string): string => `${agent}/${sessionId}`;

export class WorktreePeers {
  private known = '[]';
  private worktrees: readonly PeerWorktree[] = [];
  private moved: ReadonlyMap<string, { path: string; movedAt: number }> = new Map();

  /** Lo que dicen ahora las otras PCs, una lista por cada una. true si cambió algo. */
  set(lists: readonly (readonly PeerWorktree[])[]): boolean {
    const worktrees = lists.flat();
    const text = JSON.stringify(worktrees);
    if (text === this.known) return false;
    this.known = text;
    this.worktrees = worktrees;

    const moved = new Map<string, { path: string; movedAt: number }>();
    // Con varias mudanzas de la misma, la última: es donde sigue. Desde el hito 62, también una vuelta.
    const note = (agent: string, sessionId: string, folder: string, at: number): void => {
      const key = sessionKey(agent, sessionId);
      const latest = moved.get(key);
      if (latest === undefined || at > latest.movedAt) moved.set(key, { path: folder, movedAt: at });
    };
    for (const worktree of worktrees) {
      for (const session of worktree.movedSessions) note(session.agent, session.sessionId, worktree.path, session.movedAt);
      for (const session of worktree.returnedSessions) note(session.agent, session.sessionId, session.to, session.returnedAt);
    }
    this.moved = moved;
    return true;
  }

  /** La carpeta de la rama a la que otra PC pasó una conversación, o null. Desde el hito 62, la de la base si volvió. */
  movedTo(agent: AgentId, sessionId: string): string | null {
    return this.moved.get(sessionKey(agent, sessionId))?.path ?? null;
  }

  /** Las que su PC no quitó. */
  live(): PeerWorktree[] {
    return this.worktrees.filter((worktree) => !worktree.removed);
  }

  /** La rama viva de una carpeta, o null si ninguna PC la tiene. */
  byPath(folder: string): PeerWorktree | null {
    return this.worktrees.find((worktree) => !worktree.removed && samePathShape(worktree.path, folder)) ?? null;
  }
}
