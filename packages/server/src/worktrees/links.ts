/**
 * A qué proyecto y a qué rama pertenece una carpeta (hito 48, §6.38).
 *
 * Hasta el hito 48, una rama aparte salía en la barra como **otro proyecto**:
 * los proyectos se agrupan por carpeta exacta, y la carpeta de la rama es otra.
 * Con esto, una sesión de una rama aparte cae dentro de su proyecto, y una
 * pestaña toma su color y su lugar.
 *
 * De dónde sale el proyecto de una carpeta, en este orden:
 *
 *  1. del archivo `.git` de la carpeta, validado (`checkout.ts`), si existe;
 *  2. si ya no existe, del registro de la app (`worktrees.json`);
 *  3. y si la app no la creó, de la forma de su ruta (`names.ts`).
 *
 * Todo esto sólo agrupa y rotula. Lo que escribe en una carpeta principal lo
 * decide el registro, nunca esto.
 *
 * Desde el 30-11-2026, a dónde se pasó una conversación que sólo está en el
 * respaldo lo puede decir también otra PC (`copyMovedTo`, §13.17).
 */

import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { AgentId, SessionWorktree, TabWorktree } from '@agent-workbench/shared';
import { mainCwdFor, readCheckout } from './checkout.js';
import { branchCommit, commitExists } from './git.js';
import { mainRootFromShape } from './names.js';
import type { WorktreeRecord } from './store.js';

/** Una carpeta del historial que es una rama aparte: dónde va su sesión, y con qué rama. */
export interface WorktreeLink {
  /** La carpeta del proyecto, con la misma subcarpeta que la sesión. */
  mainCwd: string;
  worktree: SessionWorktree;
}

export interface WorktreeRegistryView {
  byPath(folder: string): WorktreeRecord | null;
  /** Hito 54. La carpeta a la que la app pasó una conversación (desde el hito 62, también la de la base al volver). Ausente: ninguna. */
  movedTo?(agent: AgentId, sessionId: string): string | null;
}

/** Lo que dijeron las otras PCs por el respaldo (`WorktreePeers`, §13.17). */
export interface WorktreePeersView {
  movedTo(agent: AgentId, sessionId: string): string | null;
}

async function exists(candidate: string): Promise<boolean> {
  try {
    await stat(candidate);
    return true;
  } catch {
    return false;
  }
}

/** El registro de una carpeta o de una de sus carpetas de arriba, con lo que queda por debajo. */
function recordAbove(
  registry: WorktreeRegistryView,
  cwd: string,
): { record: WorktreeRecord; inner: string } | null {
  let current = path.resolve(cwd);
  for (let depth = 0; depth < 24; depth += 1) {
    const record = registry.byPath(current);
    if (record !== null) return { record, inner: path.relative(current, path.resolve(cwd)) };
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return null;
}

export class WorktreeLinks {
  constructor(
    private readonly registry: WorktreeRegistryView,
    private readonly peers?: WorktreePeersView,
  ) {}

  /**
   * Hito 54. La carpeta de la rama aparte a la que la app pasó una
   * conversación, o null: ahí va en la barra, y ahí se retoma. Sale sólo del
   * registro de la app, sin tocar el disco. Nunca de otra PC: una conversación
   * que esta tiene se retoma donde dice su propio registro. Desde el hito 62,
   * la de la base (casi siempre la principal) si después volvió de la rama.
   */
  movedTo(agent: AgentId, sessionId: string): string | null {
    return this.registry.movedTo?.(agent, sessionId) ?? null;
  }

  /**
   * Lo mismo para una conversación que sólo está en el respaldo (30-11-2026,
   * §13.17): la que pasó esta PC, aunque su CLI ya la haya borrado, y si no, la
   * que haya pasado otra. No se retoma; se ubica, y se continúa ahí.
   */
  copyMovedTo(agent: AgentId, sessionId: string): string | null {
    return this.movedTo(agent, sessionId) ?? this.peers?.movedTo(agent, sessionId) ?? null;
  }

  /** La rama aparte de una carpeta del historial, o null si es la de un proyecto (o no es de git). */
  async sessionLink(cwd: string): Promise<WorktreeLink | null> {
    if (cwd.length === 0) return null;
    if (await exists(cwd)) {
      const checkout = await readCheckout(cwd);
      if (checkout === null || !checkout.linked) return null;
      const record = this.registry.byPath(checkout.root);
      return {
        mainCwd: mainCwdFor(cwd, checkout),
        worktree: {
          branch: checkout.branch ?? record?.branch ?? path.basename(checkout.root),
          exists: true,
          reopenable: false,
          returnable: false,
        },
      };
    }

    const found = recordAbove(this.registry, cwd);
    if (found !== null) {
      const { record, inner } = found;
      return {
        mainCwd: inner.length === 0 ? record.mainRoot : path.join(record.mainRoot, inner),
        // Hito 62: la creó la app en esta PC, y su registro es el que anota la vuelta.
        worktree: { branch: record.branch, exists: false, reopenable: await this.reopenable(record), returnable: true },
      };
    }

    const mainRoot = mainRootFromShape(path.resolve(cwd));
    if (mainRoot === null) return null;
    return { mainCwd: mainRoot, worktree: { branch: path.basename(cwd), exists: false, reopenable: false, returnable: false } };
  }

  /**
   * Se puede volver a abrir una rama quitada si la creó la app, su carpeta no
   * está, la principal sí, y la rama sigue en el repo o, si se borró, el repo
   * tiene todavía el commit donde quedó (20-10-2026: se vuelve a crear ahí).
   */
  async reopenable(record: WorktreeRecord): Promise<boolean> {
    if (record.removedAt === null) return false;
    if ((await exists(record.path)) || !(await exists(record.mainRoot))) return false;
    try {
      if ((await branchCommit(record.mainRoot, record.branch)) !== null) return true;
      return record.endCommit !== null && (await commitExists(record.mainRoot, record.endCommit));
    } catch {
      return false;
    }
  }

  /** true si la carpeta está en un repositorio de git. */
  async isGitRepo(cwd: string): Promise<boolean> {
    return cwd.length > 0 && (await readCheckout(cwd)) !== null;
  }

  /** La rama de la carpeta de una pestaña y su carpeta principal, o null fuera de git. */
  async tabWorktree(cwd: string): Promise<TabWorktree | null> {
    const checkout = await readCheckout(cwd);
    if (checkout === null) return null;
    return { mainCwd: mainCwdFor(cwd, checkout), branch: checkout.branch, linked: checkout.linked };
  }
}
