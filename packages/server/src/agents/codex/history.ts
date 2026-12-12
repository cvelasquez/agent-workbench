/**
 * El historial de Codex: `sessions/AAAA/MM/DD/rollout-*.jsonl` y
 * `archived_sessions/rollout-*.jsonl`, dentro de `CODEX_HOME`, y desde la
 * 0.162 su forma comprimida, `rollout-*.jsonl.zst` (§10.12).
 *
 * Solo lectura, y solo esas dos carpetas: `CODEX_HOME` no se lista nunca (ahi
 * viven las credenciales y las bases de estado de Codex).
 *
 * Un archivo por sesion, con el id en el nombre: el `group` de cada item es la
 * propia sesion. La carpeta de dia no sirve para agrupar —no dice nada del
 * proyecto— y el `cwd` lo trae siempre la linea 0.
 *
 * Desde la 0.172 una sesion puede tener ademas paginas, una por cada vez que
 * se volvio atras (§10.26). La sesion se lista una vez, por el archivo que se
 * lee hoy: la pagina mas nueva, que se lee entera desde las anteriores
 * (`paged-rollout.ts`). Los demas archivos de la sesion no son items.
 */

import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { PlanLimitWindow } from '@agent-workbench/shared';
import type {
  FollowOptions,
  HistoryItem,
  HistoryRoot,
  HistorySource,
  ScannedSession,
  SessionFollower,
} from '../adapter.js';
import { compressedRolloutPathOf, isCompressedRollout, plainRolloutPathOf } from './compressed-rollout.js';
import {
  allRolloutFilesIn,
  compareRolloutFiles,
  currentRolloutOf,
  findReadableRollout,
  findSessionRollout,
  walkAllSessionFiles,
} from './find-rollout.js';
import { codexArchivedRoot, codexSessionsRoot, parseAnyRolloutFileName } from './paths.js';
import type { PlanLimitsBook } from '../plan-limits.js';
import { scanRollout } from './rollout-scan.js';
import { CodexSessionFollower } from './session-follower.js';
import { describeCodexPlans, locateCodexPlan, readCodexPlan } from './plans.js';

async function pathExists(candidate: string): Promise<boolean> {
  try {
    await stat(candidate);
    return true;
  } catch {
    return false;
  }
}

/** Lo que dice el nombre de un archivo de una sesion: el suyo o una pagina, comprimido o no. */
function rolloutNameOf(filePath: string) {
  return parseAnyRolloutFileName(path.basename(filePath));
}

const accepts = (filePath: string): boolean => rolloutNameOf(filePath) !== null;

/** Ver `followPollMs` abajo. */
export const CODEX_FOLLOW_POLL_MS = 1_000;

/** true si `filePath` cae dentro de `root`, sin salir por `..`. */
function isInside(root: string, filePath: string): boolean {
  const relative = path.relative(root, filePath);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function toItem(ref: string, info: { mtimeMs: number; size: number }): HistoryItem | null {
  const name = rolloutNameOf(ref);
  if (name === null) return null;
  return { ref, sessionId: name.sessionId, group: name.sessionId, mtimeMs: info.mtimeMs, sizeBytes: info.size };
}

/**
 * El item de un rollout, o null si ya no esta o si no es el que se lee de su
 * sesion. Un comprimido con su `.jsonl` al lado no es un item: es la misma
 * sesion, y la que se sigue escribiendo es la otra. Tampoco un archivo con una
 * pagina mas nueva de la misma sesion (§10.26): la sesion sigue ahi. Sin esto
 * la barra la mostraria dos veces.
 *
 * `pages` son las paginas conocidas de la sesion; se mira que sigan estando.
 */
async function itemOf(ref: string, pages: Iterable<string>): Promise<HistoryItem | null> {
  if (isCompressedRollout(ref) && (await pathExists(plainRolloutPathOf(ref)))) return null;
  for (const page of pages) {
    if (page !== ref && compareRolloutFiles(page, ref) > 0 && (await pathExists(page))) return null;
  }
  try {
    return toItem(ref, await stat(ref));
  } catch {
    return null;
  }
}

/** Los archivos de cada sesion, por su id. */
function bySession(files: readonly string[]): Map<string, string[]> {
  const sessions = new Map<string, string[]>();
  for (const file of files) {
    const name = rolloutNameOf(file);
    if (name === null) continue;
    const known = sessions.get(name.sessionId);
    if (known === undefined) sessions.set(name.sessionId, [file]);
    else known.push(file);
  }
  return sessions;
}

/**
 * Las paginas que se conocen de cada sesion: las del ultimo listado y las que
 * fue avisando el watcher. Con esto `itemOf` sabe si una pagina tapa al archivo
 * que se le pregunta sin recorrer las carpetas de dia en cada aviso.
 */
class KnownPages {
  private readonly bySessionId = new Map<string, Set<string>>();

  /** Lo del ultimo listado, que recorrio todo: reemplaza lo que se sabia. */
  replace(files: readonly string[]): void {
    this.bySessionId.clear();
    for (const file of files) this.note(file);
  }

  note(filePath: string): void {
    const name = rolloutNameOf(filePath);
    if (name === null || name.pageId === null) return;
    const known = this.bySessionId.get(name.sessionId);
    if (known === undefined) this.bySessionId.set(name.sessionId, new Set([filePath]));
    else known.add(filePath);
  }

  of(sessionId: string): readonly string[] {
    return [...(this.bySessionId.get(sessionId) ?? [])];
  }
}

export interface CodexHistoryOptions {
  /**
   * Donde se juntan los limites del plan que traen los `token_count` (hito 47,
   * §10.14). Todo seguidor cuenta lo que lee: entre dos sesiones gana lo visto
   * mas tarde, asi que leer un rollout viejo no pisa nada.
   */
  planLimits?: PlanLimitsBook;
}

export function createCodexHistory(options: CodexHistoryOptions = {}): HistorySource {
  const book = options.planLimits;
  const onPlanLimits = book === undefined ? undefined : (windows: PlanLimitWindow[]) => book.observe(windows);
  const knownPages = new KnownPages();
  const pagesOf = (ref: string): readonly string[] => {
    const name = rolloutNameOf(ref);
    return name === null ? [] : knownPages.of(name.sessionId);
  };
  return {
    /*
      Las dos raices siempre, existan o no. `sessions/` no existe hasta el
      primer mensaje de la primera sesion, que es justo el primer uso de
      cualquiera: dejarla fuera congelaria esa pestana hasta reiniciar. Que
      hacer con una raiz que todavia no esta es del watcher, que la espera sin
      vigilar a su padre.
    */
    roots(): readonly HistoryRoot[] {
      const sessionsRoot = codexSessionsRoot();
      const archivedRoot = codexArchivedRoot();
      if (sessionsRoot === null || archivedRoot === null) return [];
      const awaitWriteFinish = { stabilityThreshold: 300, pollInterval: 100 };
      return [
        { path: sessionsRoot, depth: 3, accepts, awaitWriteFinish },
        { path: archivedRoot, depth: 0, accepts, awaitWriteFinish },
      ];
    },

    async list(): Promise<HistoryItem[] | null> {
      const sessionsRoot = codexSessionsRoot();
      const archivedRoot = codexArchivedRoot();
      if (sessionsRoot === null || archivedRoot === null) return null;
      const hasSessions = await pathExists(sessionsRoot);
      const hasArchived = await pathExists(archivedRoot);
      if (!hasSessions && !hasArchived) return null;

      const files = [
        ...(hasSessions ? await walkAllSessionFiles(sessionsRoot) : []),
        ...(hasArchived ? await allRolloutFilesIn(archivedRoot) : []),
      ];
      knownPages.replace(files);
      const items: HistoryItem[] = [];
      // Uno por sesion: el que se lee hoy (`compareRolloutFiles`).
      for (const sessionFiles of bySession(files).values()) {
        const ref = currentRolloutOf(sessionFiles);
        if (ref === null) continue;
        // Borrado entre el listado y el stat, o ilegible: se salta.
        try {
          const item = toItem(ref, await stat(ref));
          if (item !== null) items.push(item);
        } catch {
          // Se salta.
        }
      }
      return items;
    },

    /*
      Las formas de la sesion, siempre juntas: cuando `codex resume` reemplaza
      el comprimido por el `.jsonl`, o la app de escritorio comprime uno, cual
      se lista depende de la otra (`itemOf`). Y con paginas (§10.26), todas las
      que se conocen y el archivo de la sesion: cuando aparece una pagina, el
      que se listaba deja de ser el que se lee.
    */
    async changedRefs(filePath: string): Promise<readonly string[] | null> {
      if (!accepts(filePath)) return null;
      const roots = [codexSessionsRoot(), codexArchivedRoot()];
      if (!roots.some((root) => root !== null && isInside(root, filePath))) return null;
      knownPages.note(filePath);
      const forms = (file: string): string[] => {
        const plain = isCompressedRollout(file) ? plainRolloutPathOf(file) : file;
        return [plain, compressedRolloutPathOf(plain)];
      };
      const refs = forms(filePath);
      const name = rolloutNameOf(filePath);
      const pages = pagesOf(filePath);
      if (name !== null && pages.length > 0) {
        // El archivo de la sesion, en la carpeta de su dia: el que hay que dejar de listar.
        const sessionFile = name.pageId === null ? filePath : await findSessionRollout(name.sessionId);
        if (sessionFile !== null) refs.push(...forms(sessionFile));
        for (const page of pages) refs.push(...forms(page));
      }
      return [...new Set(refs)];
    },

    item: (ref) => itemOf(ref, pagesOf(ref)),

    scan: (item): Promise<ScannedSession | null> => scanRollout(item),

    // Codex no aprende nada de la instalacion al leer un rollout.
    restored: () => undefined,

    /**
     * true si esa sesion tiene rollout. El `cwd` no importa: la carpeta de
     * Codex es por dia, no por proyecto.
     *
     * Un rollout comprimido tambien cuenta: `codex resume` lo reemplaza por el
     * `.jsonl` y sigue escribiendo ahi (§10.12). Sin eso, despertar la pestana
     * de una sesion comprimida abria una sesion nueva.
     */
    exists: async (_cwd, sessionId) => (await findReadableRollout(sessionId)) !== null,

    follow(target: { cwd: string; sessionId: string }, options?: FollowOptions): SessionFollower {
      return new CodexSessionFollower(target.cwd, target.sessionId, {
        limits: options?.limits,
        maxEvents: options?.maxEvents,
        onPlanLimits,
      });
    },

    // `follow` respeta `FollowOptions`: la copia propia puede leer de aca (hito 28).
    wholeRead: true,

    plans: { describe: describeCodexPlans, read: readCodexPlan, locate: locateCodexPlan },

    /*
      Codex escribe el rollout con el archivo abierto todo el turno, y en
      Windows el watcher no ve lo que le agrega: la conversacion se quedaba en
      el primer mensaje (verificacion de cierre del hito 25). Un segundo es la
      latencia con la que llega cada linea; releer es un `stat` y los bytes
      nuevos. En macOS y Linux los avisos si llegan, y esto no estorba.
    */
    followPollMs: CODEX_FOLLOW_POLL_MS,
  };
}
