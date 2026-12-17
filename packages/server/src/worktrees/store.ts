/**
 * El registro de las ramas aparte que creó la app: `worktrees.json`, en su
 * carpeta de configuración (hito 48, §6.38).
 *
 * Es lo único que la app le cree a la hora de devolver notas a una carpeta
 * principal o de quitar una rama: la principal sale de acá y no del archivo
 * `.git` de la rama, que es un archivo del proyecto (§2.1). Una rama que la app
 * no creó no está acá, y no se ofrece quitarla: limpiar lo que no es de uno es
 * la lección de Cursor (§6.38).
 *
 * Las quitadas se conservan, para "Volver a abrir la rama". Cambia poco (crear y
 * quitar), así que cada cambio se escribe enseguida, de forma atómica.
 *
 * Desde el hito 49 guarda además la última revisión de cada rama: qué CLI, qué
 * conversación y en qué commits estaban la base y la rama. Nunca su texto. Una
 * build del hito 48 la descarta al guardar: sólo se pierde ese estado.
 */

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AGENT_IDS,
  asArrayFiltered,
  asBoolean,
  asCommitId,
  asFiniteNumber,
  asLiteral,
  asNonEmptyString,
  asRecord,
  asString,
  asStringArray,
  type AgentId,
} from '@agent-workbench/shared';
import { writeAtomically } from '../atomic-write.js';
import { worktreesStatePath } from '../paths.js';
import { samePathShape } from './checkout.js';
import type { CopiedFile } from './include.js';

const STATE_VERSION = 1;
/** Tope de quitadas que se conservan: las más viejas se olvidan. */
const MAX_REMOVED = 300;
/** Cuántas conversaciones de revisión se recuerdan por rama. */
const MAX_REVIEW_SESSIONS = 20;

/**
 * La última revisión pedida para una rama (hito 49). El texto no se guarda:
 * vive en el historial de la CLI que revisó.
 */
export interface WorktreeReviewRecord {
  agent: AgentId;
  /** La conversación del revisor; `''` mientras la CLI no la descubre (Codex, Antigravity). */
  sessionId: string;
  /** La pestaña que la pidió: con ella se encuentra la conversación todavía sin id. */
  terminalId: string;
  /** En qué commit estaban la base y la rama al pedirla: si se movieron, es "de un commit anterior". */
  baseCommit: string;
  branchCommit: string;
  requestedAt: number;
}

/**
 * Una conversación que la app pasó a esta rama (Hito 54): la barra la muestra
 * en la rama, y retomarla la abre ahí. Hace falta anotarla porque su archivo
 * no lo dice: sigue en la carpeta de la principal, y el `cwd` de sus líneas
 * cambia también cuando el agente entra a una subcarpeta (c20).
 */
export interface MovedSession {
  agent: AgentId;
  sessionId: string;
  movedAt: number;
}

export function parseMovedSession(value: unknown): MovedSession | null {
  const record = asRecord(value);
  const agent = asLiteral(record?.['agent'], AGENT_IDS);
  const sessionId = asNonEmptyString(record?.['sessionId']);
  const movedAt = asFiniteNumber(record?.['movedAt']);
  if (agent === null || sessionId === null || movedAt === null) return null;
  return { agent, sessionId, movedAt };
}

/**
 * Hito 62. Una conversación de esta rama que siguió en la carpeta de su base
 * al quitarla (casi siempre la principal), o al continuarla con la misma CLI
 * después. Se anota en la rama que dejó: con varias mudanzas de la misma
 * conversación, la barra usa la última (`movedTo`).
 */
export interface ReturnedSession {
  agent: AgentId;
  sessionId: string;
  /** La carpeta a la que volvió. */
  to: string;
  returnedAt: number;
}

export function parseReturnedSession(value: unknown): ReturnedSession | null {
  const record = asRecord(value);
  const agent = asLiteral(record?.['agent'], AGENT_IDS);
  const sessionId = asNonEmptyString(record?.['sessionId']);
  const to = asNonEmptyString(record?.['to']);
  const returnedAt = asFiniteNumber(record?.['returnedAt']);
  if (agent === null || sessionId === null || to === null || returnedAt === null) return null;
  return { agent, sessionId, to, returnedAt };
}

/** Una vuelta más en la lista de una rama: la anterior de la misma conversación se reemplaza. */
export function withReturnedSession(current: readonly ReturnedSession[], returned: ReturnedSession): ReturnedSession[] {
  return [
    ...current.filter((session) => session.agent !== returned.agent || session.sessionId !== returned.sessionId),
    returned,
  ];
}

/**
 * Una nota que el usuario le pidió al agente de la rama que juntara (21-10-2026):
 * cómo estaban los dos lados en ese momento. Si después la principal cambió y
 * la rama no, el agente la juntó, y al quitar la rama ya no se pregunta.
 */
export interface NoteRequest {
  path: string;
  /** La huella de la nota en la rama al pedirlo. */
  branch: string;
  /** La huella en la principal al pedirlo; null si no estaba. */
  main: string | null;
}

export interface WorktreeRecord {
  id: string;
  /** La carpeta principal del repo. */
  mainRoot: string;
  /** La carpeta de la rama. */
  path: string;
  branch: string;
  /** La rama de la que salió: contra ella se mira si está integrada. */
  base: string;
  /** true si la creó la app (`worktree add -b`): sólo esa se borra, y sólo integrada. */
  createdBranch: boolean;
  /**
   * El commit del que salió una rama nueva. Con él se sabe si trajo algo a su
   * base, y Cambios no llama "integrada" a una que no (arreglos del 20-10-2026,
   * la recién creada, y del 17-12-2026, la que sólo se puso al día). Al borrar
   * una así, pasa a ser el commit donde quedó (`removeFolder`). null en una
   * rama que ya existía y en un registro de antes del primer arreglo: ahí lo
   * dice el registro de git, si todavía llega hasta donde nació.
   */
  startCommit: string | null;
  /** Si se copiaron las instrucciones y la memoria ignoradas. */
  copyNotes: boolean;
  copied: CopiedFile[];
  /** Las carpetas que se copiaron enteras: lo nuevo adentro también vuelve. */
  copiedDirs: string[];
  createdAt: number;
  /** null mientras la carpeta existe. */
  removedAt: number | null;
  /**
   * El commit en que estaba la rama al quitar su carpeta, o al borrarla desde
   * Cambios. Con él, la rama que se borró se vuelve a crear ahí para volver a
   * abrir sus conversaciones (20-10-2026). null en un registro de antes.
   */
  endCommit: string | null;
  /** Hito 49. La última revisión pedida, o null. Ausente en un registro del hito 48. */
  review: WorktreeReviewRecord | null;
  /**
   * Hito 49. Las conversaciones de revisión de esta rama, para no tomarlas por
   * las de su autor al buscar dónde dejarle un pedido. Las más nuevas al final.
   */
  reviewSessions: string[];
  /** Las notas que se le pidió al agente de la rama que juntara. Ausente en un registro anterior: ninguna. */
  notesAsked: NoteRequest[];
  /** Hito 54. Las conversaciones que se pasaron a esta rama. Ausente en un registro anterior: ninguna. */
  movedSessions: MovedSession[];
  /**
   * Hito 62. Las conversaciones de esta rama que siguieron en la carpeta de su
   * base. Ausente en un registro anterior: ninguna. Una build anterior la
   * descarta al guardar, y esas conversaciones vuelven a verse en la rama.
   */
  returnedSessions: ReturnedSession[];
}

function parseNoteRequest(value: unknown): NoteRequest | null {
  const record = asRecord(value);
  const file = asNonEmptyString(record?.['path']);
  const branch = asNonEmptyString(record?.['branch']);
  if (record === null || file === null || branch === null) return null;
  return { path: file, branch, main: asNonEmptyString(record['main']) };
}

/** Las notas pedidas de ahora, en lugar de las anteriores de las mismas rutas. */
export function withNoteRequests(current: readonly NoteRequest[], asked: readonly NoteRequest[]): NoteRequest[] {
  const paths = new Set(asked.map((request) => request.path));
  return [...current.filter((request) => !paths.has(request.path)), ...asked];
}

function parseCopied(value: unknown): CopiedFile | null {
  const record = asRecord(value);
  const file = asNonEmptyString(record?.['path']);
  const hash = asNonEmptyString(record?.['hash']);
  return file === null || hash === null ? null : { path: file, hash };
}

function parseReview(value: unknown): WorktreeReviewRecord | null {
  const record = asRecord(value);
  if (record === null) return null;
  const agent = asLiteral(record['agent'], AGENT_IDS);
  const sessionId = asString(record['sessionId']);
  const terminalId = asString(record['terminalId']);
  const baseCommit = asNonEmptyString(record['baseCommit']);
  const branchCommit = asNonEmptyString(record['branchCommit']);
  const requestedAt = asFiniteNumber(record['requestedAt']);
  if (agent === null || sessionId === null || terminalId === null || baseCommit === null || branchCommit === null || requestedAt === null) {
    return null;
  }
  return { agent, sessionId, terminalId, baseCommit, branchCommit, requestedAt };
}

/** Una conversación más en la lista de las de revisión, sin repetir y con tope. */
export function withReviewSession(sessions: readonly string[], sessionId: string): string[] {
  if (sessionId.length === 0) return [...sessions];
  return [...sessions.filter((existing) => existing !== sessionId), sessionId].slice(-MAX_REVIEW_SESSIONS);
}

export function parseWorktreeRecord(value: unknown): WorktreeRecord | null {
  const record = asRecord(value);
  if (record === null) return null;
  const id = asNonEmptyString(record['id']);
  const mainRoot = asNonEmptyString(record['mainRoot']);
  const folder = asNonEmptyString(record['path']);
  const branch = asNonEmptyString(record['branch']);
  const base = asNonEmptyString(record['base']);
  const createdBranch = asBoolean(record['createdBranch']);
  const copyNotes = asBoolean(record['copyNotes']);
  const copied = asArrayFiltered(record['copied'], parseCopied);
  const copiedDirs = asStringArray(record['copiedDirs']);
  const createdAt = asFiniteNumber(record['createdAt']);
  const removedAt = record['removedAt'] === null ? null : asFiniteNumber(record['removedAt']);
  if (
    id === null ||
    mainRoot === null ||
    folder === null ||
    branch === null ||
    base === null ||
    createdBranch === null ||
    copyNotes === null ||
    copied === null ||
    copiedDirs === null ||
    createdAt === null ||
    (record['removedAt'] !== null && removedAt === null)
  ) {
    return null;
  }
  return {
    id,
    mainRoot,
    path: folder,
    branch,
    base,
    createdBranch,
    // Ausente en un registro de antes del 20-10-2026: no se sabe de dónde salió.
    startCommit: asCommitId(record['startCommit']),
    copyNotes,
    copied,
    copiedDirs,
    createdAt,
    removedAt,
    // Ausente en un registro anterior: la rama borrada no se puede volver a crear.
    endCommit: asCommitId(record['endCommit']),
    // Ausentes en un registro del hito 48: sin revisión.
    review: parseReview(record['review']),
    reviewSessions: asStringArray(record['reviewSessions'])?.filter((id) => id.length > 0) ?? [],
    notesAsked: asArrayFiltered(record['notesAsked'], parseNoteRequest) ?? [],
    movedSessions: asArrayFiltered(record['movedSessions'], parseMovedSession) ?? [],
    returnedSessions: asArrayFiltered(record['returnedSessions'], parseReturnedSession) ?? [],
  };
}

/** Una versión que no se conoce se ignora entera, como en las demás tiendas de la app. */
export function parseWorktreesState(raw: string): WorktreeRecord[] {
  try {
    const parsed = asRecord(JSON.parse(raw));
    if (parsed === null || parsed['version'] !== STATE_VERSION) return [];
    return asArrayFiltered(parsed['worktrees'], parseWorktreeRecord) ?? [];
  } catch {
    return [];
  }
}

export class WorktreeStore {
  private records: WorktreeRecord[] = [];
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string = worktreesStatePath()) {}

  async load(): Promise<void> {
    try {
      this.records = parseWorktreesState(await readFile(this.file, 'utf8'));
    } catch {
      // Primer arranque: ninguna.
      this.records = [];
    }
  }

  list(): readonly WorktreeRecord[] {
    return this.records;
  }

  get(id: string): WorktreeRecord | null {
    return this.records.find((record) => record.id === id) ?? null;
  }

  /** El registro de una carpeta, viva o quitada; la viva primero. */
  byPath(folder: string): WorktreeRecord | null {
    const matches = this.records.filter((record) => samePathShape(record.path, folder));
    return matches.find((record) => record.removedAt === null) ?? matches[matches.length - 1] ?? null;
  }

  /**
   * La carpeta a la que la app pasó una conversación (Hito 54), o null. Con
   * varias mudanzas de la misma, la última: es donde sigue. Desde el hito 62,
   * también la vuelta a la carpeta de la base (`returnedSessions`), que puede
   * ser la principal.
   */
  movedTo(agent: AgentId, sessionId: string): string | null {
    const moves = this.records.flatMap((record) => [
      ...record.movedSessions
        .filter((moved) => moved.agent === agent && moved.sessionId === sessionId)
        .map((moved) => ({ path: record.path, at: moved.movedAt })),
      ...record.returnedSessions
        .filter((returned) => returned.agent === agent && returned.sessionId === sessionId)
        .map((returned) => ({ path: returned.to, at: returned.returnedAt })),
    ]);
    let latest: { path: string; at: number } | null = null;
    for (const move of moves) if (latest === null || move.at >= latest.at) latest = move;
    return latest?.path ?? null;
  }

  async add(record: WorktreeRecord): Promise<void> {
    this.records = [...this.records.filter((existing) => existing.id !== record.id), record];
    await this.save();
  }

  async update(id: string, patch: Partial<Omit<WorktreeRecord, 'id'>>): Promise<WorktreeRecord | null> {
    const current = this.get(id);
    if (current === null) return null;
    const next = { ...current, ...patch };
    this.records = this.records.map((record) => (record.id === id ? next : record));
    await this.save();
    return next;
  }

  /** Espera la escritura en curso. Para el apagado y las pruebas. */
  flush(): Promise<void> {
    return this.writing;
  }

  private save(): Promise<void> {
    const removed = this.records.filter((record) => record.removedAt !== null);
    if (removed.length > MAX_REMOVED) {
      const forget = new Set(
        removed
          .sort((a, b) => (a.removedAt ?? 0) - (b.removedAt ?? 0))
          .slice(0, removed.length - MAX_REMOVED)
          .map((record) => record.id),
      );
      this.records = this.records.filter((record) => !forget.has(record.id));
    }
    const content = Buffer.from(JSON.stringify({ version: STATE_VERSION, worktrees: this.records }, null, 2), 'utf8');
    // En fila: dos cambios seguidos no pueden escribir en desorden.
    this.writing = this.writing
      .catch(() => undefined)
      .then(async () => {
        await mkdir(path.dirname(this.file), { recursive: true });
        await writeAtomically(this.file, content);
      });
    return this.writing;
  }
}
