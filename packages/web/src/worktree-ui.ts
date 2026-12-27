/**
 * Las reglas de las ramas aparte en la web (hito 48, §6.38), sin JSX: cuándo
 * se ve la etiqueta de la rama, qué dice cada fila, qué carpeta y qué comando
 * muestra el diálogo, y qué impide crear o quitar. Desde el hito 49, también
 * lo que dice cada fila de su base, de las otras ramas y de su revisión, cómo
 * arranca cada CLI para revisar y qué impide integrar. Desde el hito 54, qué
 * impide pasar una conversación a una rama y de qué rama sale. Desde el hito
 * 62, qué conversaciones siguen en la carpeta principal al quitar una rama.
 *
 * Todo es opcional para quien no las usa: sin ninguna rama aparte, ninguna
 * pestaña lleva etiqueta y ninguna fila cambia.
 */

import {
  WORKTREE_UNTRACKED_MAX_FILES,
  branchNameProblem,
  normalizeCwdKey,
  projectCwdOf,
  returnsByDefault,
  worktreeFolderName,
  type AgentCapabilities,
  type AgentId,
  type AgentInfo,
  type BranchNameProblem,
  type ProjectSummary,
  type ReadOnlyGuard,
  type ServerText,
  type ServerTextKey,
  type TerminalDescriptor,
  type TerminalId,
  type WorktreeCopySummary,
  type WorktreeCreateMode,
  type WorktreeDeleteBranchPlan,
  type WorktreeInspection,
  type WorktreeIntegratePlan,
  type WorktreeKeptBranch,
  type WorktreeMoveBlock,
  type WorktreeOpenTab,
  type WorktreeRemoveOutcome,
  type WorktreeRemovePlan,
  type WorktreeRepoFolders,
  type WorktreeReviewSummary,
  type WorktreeRow,
  type WorktreeUntrackedBlock,
  type WorktreeVerdict,
} from '@agent-workbench/shared';
import { formatBytes, formatList } from './i18n/format.js';
import { t, type MessageKey } from './i18n/index.js';
import { serverTextMessage } from './i18n/server-text.js';

/**
 * La rama que va en la etiqueta de una pestaña, o null.
 *
 * Una pestaña de una rama aparte la lleva siempre. Una de la carpeta principal,
 * sólo si su proyecto tiene alguna rama aparte abierta: es lo que distingue
 * `main` de `hito-48`. Sin ramas aparte, nada cambia.
 */
export function tabBranch(
  terminal: Pick<TerminalDescriptor, 'terminalId' | 'worktree'>,
  terminals: readonly Pick<TerminalDescriptor, 'terminalId' | 'worktree'>[],
  platform: string,
): string | null {
  const worktree = terminal.worktree;
  if (worktree === null || worktree.branch === null) return null;
  if (worktree.linked) return worktree.branch;
  const key = normalizeCwdKey(worktree.mainCwd, platform);
  const linkedOpen = terminals.some(
    (other) =>
      other.terminalId !== terminal.terminalId &&
      other.worktree?.linked === true &&
      normalizeCwdKey(other.worktree.mainCwd, platform) === key,
  );
  return linkedOpen ? worktree.branch : null;
}

/**
 * La línea del tooltip de una pestaña con etiqueta de rama, o null. Sólo con la
 * etiqueta a la vista: sin ramas aparte, el tooltip es el de siempre.
 */
export function tabBranchTooltip(terminal: Pick<TerminalDescriptor, 'worktree'>, branch: string | null): string | null {
  const worktree = terminal.worktree;
  if (worktree === null || branch === null) return null;
  return worktree.linked
    ? t('worktree.tab.linkedTitle', { branch, main: worktree.mainCwd })
    : t('worktree.tab.mainTitle', { branch });
}

/** La carpeta con la que se pinta una pestaña: la de su proyecto (§6.8). */
export function tabColorCwd(terminal: Pick<TerminalDescriptor, 'kind' | 'cwd' | 'worktree'>): string {
  return projectCwdOf(terminal);
}

/** Una carpeta donde el `+` de la barra de pestañas puede abrir la sesión nueva (29-11-2026). */
export interface NewSessionTarget {
  cwd: string;
  /** La rama sacada ahí; null con HEAD desprendido: se muestra la carpeta. */
  branch: string | null;
  /** La carpeta principal del proyecto. */
  main: boolean;
  /** La carpeta de la pestaña activa. */
  current: boolean;
}

/** Con lo que el `+` necesita para dibujarla: si esa carpeta ya tiene una pestaña en camino (§6.12.1). */
export interface NewSessionChoice extends NewSessionTarget {
  blocked: boolean;
}

/** El nombre de una carpeta del menú: su rama, o la carpeta si no tiene. */
export function newSessionTargetLabel(target: Pick<NewSessionTarget, 'cwd' | 'branch'>): string {
  if (target.branch !== null) return target.branch;
  const parts = target.cwd.split(/[\\/]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? target.cwd;
}

/**
 * Dónde ofrece abrir el `+` de la barra de pestañas, en orden, o null si abre
 * directo, como siempre (pedido del usuario el 29-11-2026: se equivocaba de
 * rama al abrir desde la pestaña de una). Sólo en un proyecto con alguna rama
 * aparte que creó la app, en esta PC o en otra con el mismo respaldo (§13.17):
 * primero la carpeta principal, después la de la pestaña activa si es otra, y
 * las demás por nombre.
 */
export function newSessionTargets(
  active: Pick<TerminalDescriptor, 'kind' | 'cwd' | 'worktree'> | null,
  repos: readonly WorktreeRepoFolders[],
  platform: string,
): NewSessionTarget[] | null {
  if (active === null || active.kind !== 'agent' || active.worktree === null) return null;
  const project = normalizeCwdKey(projectCwdOf(active), platform);
  const repo = repos.find((entry) => normalizeCwdKey(entry.mainRoot, platform) === project);
  if (repo === undefined || repo.worktrees.length === 0) return null;
  const inMain = !active.worktree.linked;
  const here = normalizeCwdKey(active.cwd, platform);
  const main: NewSessionTarget = {
    cwd: inMain ? active.cwd : repo.mainRoot,
    branch: inMain ? active.worktree.branch : repo.mainBranch,
    main: true,
    current: inMain,
  };
  const current: NewSessionTarget[] = inMain ? [] : [{ cwd: active.cwd, branch: active.worktree.branch, main: false, current: true }];
  return [main, ...current, ...branchTargets(repo, platform, here)];
}

/** Las ramas aparte de un repo, por nombre, sin la de la carpeta `except` (su clave normalizada). */
function branchTargets(repo: WorktreeRepoFolders, platform: string, except: string | null): NewSessionTarget[] {
  return repo.worktrees
    .filter((folder) => normalizeCwdKey(folder.path, platform) !== except)
    .map((folder): NewSessionTarget => ({ cwd: folder.path, branch: folder.branch, main: false, current: false }))
    .sort((a, b) => newSessionTargetLabel(a).localeCompare(newSessionTargetLabel(b)));
}

/**
 * Dónde ofrece abrir el `+` de un proyecto de la barra lateral, o null si abre
 * directo, como siempre (pedido del usuario el 30-11-2026: el mismo menú que el
 * de la barra de pestañas). La principal primero, con la carpeta del proyecto
 * tal como la lista la barra, y las demás por nombre. No hay pestaña de por
 * medio, así que ninguna es "esta pestaña".
 */
export function projectSessionTargets(
  project: Pick<ProjectSummary, 'cwd'>,
  repos: readonly WorktreeRepoFolders[],
  platform: string,
): NewSessionTarget[] | null {
  if (project.cwd.length === 0) return null;
  const key = normalizeCwdKey(project.cwd, platform);
  const repo = repos.find((entry) => normalizeCwdKey(entry.mainRoot, platform) === key);
  if (repo === undefined || repo.worktrees.length === 0) return null;
  return [{ cwd: project.cwd, branch: repo.mainBranch, main: true, current: false }, ...branchTargets(repo, platform, null)];
}

/** Lo que dice una fila del menú al lado de la rama: si es la principal y si es la de esta pestaña. */
export function newSessionTargetHint(target: Pick<NewSessionTarget, 'main' | 'current'>): string | null {
  if (target.main && target.current) return t('tabs.branchMenu.mainCurrent');
  if (target.main) return t('tabs.branchMenu.main');
  if (target.current) return t('tabs.branchMenu.current');
  return null;
}

const BRANCH_PROBLEM_KEYS: Readonly<Record<BranchNameProblem, MessageKey>> = {
  empty: 'worktree.branch.empty',
  'too-long': 'worktree.branch.tooLong',
  characters: 'worktree.branch.characters',
  'starts-with-dash': 'worktree.branch.startsWithDash',
  slashes: 'worktree.branch.slashes',
  dots: 'worktree.branch.dots',
  lock: 'worktree.branch.lock',
  reserved: 'worktree.branch.reserved',
};

export function branchProblemText(problem: BranchNameProblem): string {
  return t(BRANCH_PROBLEM_KEYS[problem]);
}

/**
 * Qué impide crear con lo que hay en el diálogo, o null si se puede. Con el
 * nombre vacío no dice nada (el botón queda apagado): todavía no hay error.
 */
export function createBlocker(
  inspection: WorktreeInspection,
  branch: string,
  mode: WorktreeCreateMode,
  base: string,
): string | null {
  if (branch.length === 0) return null;
  const problem = branchNameProblem(branch);
  if (problem !== null) return branchProblemText(problem);
  const found = inspection.branches.find((entry) => entry.name === branch);
  if (mode === 'new' && found !== undefined) return t('worktree.create.branchExists');
  if (mode === 'existing' && found?.checkedOut === true) return t('worktree.create.branchInUse');
  if (!inspection.branches.some((entry) => entry.name === base)) return t('worktree.create.baseMissing');
  return null;
}

const MOVE_BLOCK_TEXTS: Readonly<Record<WorktreeMoveBlock, ServerTextKey>> = {
  busy: 'worktreeMoveBusy',
  waiting: 'worktreeMoveWaiting',
  pending: 'worktreeMovePending',
};

/**
 * Hito 54. Por qué no se puede pasar ahora la conversación a una rama, o null.
 * Es el mismo texto con que se niega el servidor, que lo vuelve a mirar justo
 * antes de cerrar la CLI.
 */
export function moveBlockText(block: WorktreeMoveBlock | null): string | null {
  return block === null ? null : serverTextMessage({ key: MOVE_BLOCK_TEXTS[block] });
}

/**
 * Hito 54. Si la conversación de esta pestaña se puede pasar a una rama aparte:
 * una pestaña de agente cuya CLI lo permite, con una conversación, y en un
 * repositorio de git (la pestaña lleva su rama desde que se abre, §6.38).
 */
export function canMoveToBranch(
  terminal: Pick<TerminalDescriptor, 'kind' | 'sessionId' | 'worktree'>,
  moveToWorktree: boolean,
): boolean {
  return terminal.kind === 'agent' && moveToWorktree && terminal.sessionId.length > 0 && terminal.worktree !== null;
}

/**
 * La pestaña desde la que se pasa a una rama una conversación de la barra
 * (29-10-2026), o null. Sólo una abierta en una pestaña, con o sin CLI: una
 * cerrada no ofrece el botón, porque lo que se mueve tiene que estar a la
 * vista. `moveToWorktree` dice si la CLI de esa pestaña lo permite.
 */
export function moveTabOf<T extends Pick<TerminalDescriptor, 'kind' | 'agent' | 'sessionId' | 'worktree'>>(
  terminals: readonly T[],
  session: { agent: string; sessionId: string },
  moveToWorktree: (agent: AgentId) => boolean,
): T | null {
  const tab = terminals.find(
    (terminal) => terminal.kind === 'agent' && terminal.agent === session.agent && terminal.sessionId === session.sessionId,
  );
  if (tab === undefined || tab.agent === null) return null;
  return canMoveToBranch(tab, moveToWorktree(tab.agent)) ? tab : null;
}

/**
 * Hito 54. La base con que viene el diálogo de pasar una conversación: la rama
 * de la carpeta donde está la pestaña (decisión 4 del plan), si el repo la
 * tiene; si no, la de la carpeta principal.
 */
export function moveDefaultBase(inspection: WorktreeInspection, tabBranch: string | null): string {
  if (tabBranch !== null && inspection.branches.some((entry) => entry.name === tabBranch)) return tabBranch;
  return inspection.currentBranch ?? inspection.branches[0]?.name ?? '';
}

/** La carpeta que se va a crear, para mostrar. La arma de nuevo el servidor. */
export function folderPreview(inspection: WorktreeInspection, branch: string): string {
  return `${inspection.parentDir}${inspection.separator}${worktreeFolderName(branch)}`;
}

const quoted = (value: string): string => (/[\s"]/.test(value) ? `"${value}"` : value);

/** El comando de git que se va a correr, como lo pide §6.1: que se vea antes. */
export function createCommandPreview(
  inspection: WorktreeInspection,
  branch: string,
  base: string,
  mode: WorktreeCreateMode,
): string {
  const folder = quoted(folderPreview(inspection, branch));
  return mode === 'new'
    ? `git worktree add -b ${branch} ${folder} ${base}`
    : `git worktree add ${folder} ${branch}`;
}

export function copySummaryText(summary: WorktreeCopySummary): string {
  return t('worktree.copy.summary', { count: summary.files, size: formatBytes(summary.bytes) });
}

/** Lo que dice una fila de "Ramas aparte", en partes. Que ya está integrada lo dice `rowIntegrated`, aparte. */
export function rowStatusParts(row: WorktreeRow): string[] {
  const parts: string[] = [];
  if (row.changes !== null && row.changes > 0) parts.push(t('worktree.rows.changes', { count: row.changes }));
  if (row.ahead !== null && row.ahead > 0) parts.push(t('worktree.rows.ahead', { count: row.ahead }));
  // Ya subidos a la remota de la base, que acá quedó atrás (09-12-2026).
  if (row.ahead !== null && row.ahead > 0 && row.published !== null) parts.push(t('worktree.rows.published', { upstream: row.published }));
  if (parts.length === 0 && row.changes === 0 && row.integrated !== true) parts.push(t('worktree.rows.clean'));
  return parts;
}

/**
 * 12-12-2026. Que la base ya tiene todos los commits de la rama, nombrándola,
 * para mostrarlo en verde: "integrada" en gris, con Quitar como único botón,
 * no decía si el trabajo ya estaba a salvo. `safe` sólo en una que se puede
 * quitar desde la fila y sin nada sin commit, que no está en la base.
 */
export function rowIntegrated(row: WorktreeRow): { text: string; safe: string | null } | null {
  if (row.integrated !== true || row.base === null) return null;
  return {
    text: t('worktree.rows.integratedIn', { base: row.base }),
    safe: row.id !== null && row.changes === 0 ? t('worktree.rows.integratedSafe', { base: row.base }) : null,
  };
}

/** Las filas en el orden en que se muestran: la principal primero, después por rama. */
export function sortedRows(rows: readonly WorktreeRow[]): WorktreeRow[] {
  return [...rows].sort((a, b) => {
    if (a.isMain !== b.isMain) return a.isMain ? -1 : 1;
    return (a.branch ?? a.path).localeCompare(b.branch ?? b.path);
  });
}

/** Unos archivos para una línea, con "…" si había más. */
export function fileListText(files: readonly string[], count: number): string {
  const list = formatList(files.map((file) => file.split('/').pop() ?? file));
  return count > files.length ? `${list}…` : list;
}

/**
 * Hito 49. Lo que una fila dice de su rama contra la base y contra las otras:
 * cuánto avanzó la base, si choca y qué otra rama toca lo mismo. Cada parte en
 * su línea; vacío sin nada que decir.
 */
export function rowTeamLines(row: WorktreeRow): string[] {
  const lines: string[] = [];
  if (row.behind !== null && row.behind > 0 && row.base !== null) {
    const parts = [t('worktree.rows.behind', { base: row.base, count: row.behind })];
    if (row.merge?.state === 'clean') parts.push(t('worktree.rows.mergeClean'));
    if (row.merge?.state === 'conflicts') {
      parts.push(t('worktree.rows.mergeConflicts', { count: row.merge.fileCount, list: fileListText(row.merge.files, row.merge.fileCount) }));
    }
    lines.push(parts.join(' · '));
  }
  for (const overlap of row.overlaps) {
    lines.push(t('worktree.rows.overlap', { branch: overlap.branch, list: fileListText(overlap.files, overlap.fileCount) }));
  }
  return lines;
}

const REVIEW_KEYS: Readonly<Record<'working' | 'pending' | WorktreeVerdict, MessageKey>> = {
  working: 'worktree.review.stateWorking',
  pending: 'worktree.review.statePending',
  ready: 'worktree.review.stateReady',
  changes: 'worktree.review.stateChanges',
  none: 'worktree.review.stateNone',
};

/** "Revisión de Codex: pide cambios (de un commit anterior)". `label` es el nombre de la CLI. */
export function reviewText(review: WorktreeReviewSummary, label: string): string {
  const key = review.state === 'done' ? REVIEW_KEYS[review.verdict ?? 'none'] : REVIEW_KEYS[review.state];
  const text = t(key, { agent: label });
  return review.stale ? t('worktree.review.stale', { text }) : text;
}

/** true si la revisión contestó algo que se le puede pasar a la rama. */
export function reviewHasReply(review: WorktreeReviewSummary | null): boolean {
  return review !== null && review.state === 'done';
}

/** Las acciones del hito 49 que muestra una fila (la de quitar y la de abrir son del 48). */
export interface RowActions {
  viewChanges: boolean;
  review: boolean;
  sendReview: boolean;
  catchUp: boolean;
  integrate: boolean;
}

/**
 * Qué acciones del hito 49 ofrece una fila. Sólo las ramas que creó la app
 * (`id`), y sólo con un servidor que las conoce: el del 48 no manda `behind`, y
 * contestaría "mensaje inválido" sin `requestId`, con el diálogo en "cargando".
 * Integrar se muestra apagado cuando la fila ya sabe por qué no
 * (`rowIntegrateBlocker`).
 */
export function rowActions(row: WorktreeRow): RowActions {
  const team = row.id !== null && !row.isMain && row.behind !== null;
  const ahead = (row.ahead ?? 0) > 0;
  return {
    viewChanges: team && ahead,
    review: team && (ahead || (row.changes ?? 0) > 0),
    sendReview: team && reviewHasReply(row.review),
    catchUp: team && row.base !== null && (row.behind ?? 0) > 0,
    integrate: team && row.base !== null && ahead,
  };
}

/**
 * Por qué "Integrar" queda apagado en una fila, con lo que la fila ya sabe; el
 * resto lo dice el plan. null si se puede pedir el plan.
 */
export function rowIntegrateBlocker(row: WorktreeRow): string | null {
  if (row.base === null) return null;
  if (row.ahead === 0) return t('worktree.integrate.blockerNothing', { base: row.base });
  if (row.behind !== null && row.behind > 0) return t('worktree.integrate.blockerBehind', { base: row.base });
  return null;
}

/** Por qué no se puede integrar todavía, según el plan del servidor, o null. */
export function integrateBlockerText(plan: WorktreeIntegratePlan): string | null {
  switch (plan.blocker) {
    case 'nothing':
      return t('worktree.integrate.blockerNothing', { base: plan.base });
    case 'behind':
      return t('worktree.integrate.blockerBehind', { base: plan.base });
    case 'no-base-folder':
      return t('worktree.integrate.blockerNoBase', { base: plan.base });
    case 'local-changes':
      return t('worktree.integrate.blockerLocal', {
        base: plan.base,
        count: plan.localConflicts.length,
        list: formatList(plan.localConflicts),
      });
    case null:
      return null;
  }
}

/**
 * La frase de arriba del plan de integrar. Si la remota de la base ya tiene los
 * commits (09-12-2026), dice que integrar sólo pone al día la base, también con
 * algo que lo impide: es lo que explica por qué se ofrece integrar algo que ya
 * se subió. Si no, la de siempre, y nada cuando algo lo impide (lo dice el
 * motivo, `integrateBlockerText`).
 */
export function integrateIntroText(plan: WorktreeIntegratePlan): string | null {
  if (plan.published !== null && plan.ahead > 0) return t('worktree.integrate.published', { upstream: plan.published, base: plan.base, count: plan.ahead });
  return plan.blocker === null ? t('worktree.integrate.intro', { base: plan.base, count: plan.ahead }) : null;
}

/**
 * Cómo arranca una CLI para revisar, para el diálogo: en sólo lectura, sin sus
 * herramientas de editar, o como siempre (y el pedido le dice que no edite).
 */
export function reviewGuardText(capabilities: Pick<AgentCapabilities, 'readOnlyLaunch'>, label: string): string {
  const guard = capabilities.readOnlyLaunch?.guard ?? null;
  if (guard === 'cli') return t('worktree.review.guardCli', { agent: label });
  if (guard === 'tools') return t('worktree.review.guardTools', { agent: label });
  return t('worktree.review.guardNone', { agent: label });
}

/**
 * Las CLIs que se pueden elegir para revisar, en el orden de la lista: las
 * instaladas. Con `defaultReviewer` sale la que viene elegida.
 */
export function reviewCandidates(agents: readonly AgentInfo[]): { id: AgentId; guard: ReadOnlyGuard | null }[] {
  return agents
    .filter((info) => info.available)
    .map((info) => ({ id: info.id, guard: info.capabilities.readOnlyLaunch?.guard ?? null }));
}

/**
 * Lo que dice la fila de una rama guardada de su base, o null si no se pudo
 * leer (20-10-2026). Integrada, lo dice `keptIntegratedText` (12-12-2026).
 */
export function keptStatusText(kept: WorktreeKeptBranch): string | null {
  if (kept.ahead === null || kept.ahead === 0) return null;
  return t('worktree.rows.notIntegrated', { count: kept.ahead });
}

/** 12-12-2026. Lo mismo que `rowIntegrated` en una rama guardada: su diálogo de borrar ya dice que no se pierde nada. */
export function keptIntegratedText(kept: WorktreeKeptBranch): string | null {
  return kept.ahead === 0 ? t('worktree.rows.integratedIn', { base: kept.base }) : null;
}

/** Por qué no se puede borrar una rama guardada, según el plan del servidor, o null. */
export function deleteBranchBlockerText(plan: WorktreeDeleteBranchPlan): string | null {
  switch (plan.blocker) {
    case 'checked-out':
      return t('worktree.deleteBranch.checkedOut', { branch: plan.branch });
    case 'not-integrated':
      return plan.ahead === null
        ? t('worktree.deleteBranch.noBase', { base: plan.base })
        : t('worktree.deleteBranch.notIntegrated', { count: plan.ahead, base: plan.base });
    case null:
      return null;
  }
}

export type RemoveBlocker = 'uncommitted' | 'in-use' | 'conflicts';

/**
 * true si el usuario ya eligió perder los archivos nuevos de este plan
 * (23-10-2026): `accepted` es la huella de los que vio, y tiene que ser la
 * misma. Un plan nuevo con otros archivos vuelve a preguntar.
 */
export function filesAccepted(plan: WorktreeRemovePlan, accepted: string | null): boolean {
  return plan.untracked?.stamp != null && accepted !== null && plan.untracked.stamp === accepted;
}

/**
 * Por qué no se puede quitar todavía, o null. Las notas que no se pueden
 * juntar no bloquean del todo: el usuario puede elegir perder lo de la rama.
 * Los archivos nuevos tampoco (23-10-2026): dejan de frenar cuando eligió
 * perderlos.
 */
export function removeBlocker(plan: WorktreeRemovePlan, accepted: string | null = null): RemoveBlocker | null {
  if (plan.uncommittedCount > 0 && !filesAccepted(plan, accepted)) return 'uncommitted';
  if (plan.inUse === true) return 'in-use';
  if (plan.conflicts.length > 0) return 'conflicts';
  return null;
}

/**
 * Lo que hace el botón principal del diálogo de quitar (21-10-2026). Nunca está
 * desactivado: si algo frena, es lo que lo destraba. Antes era "Quitar",
 * apagado, con las salidas como enlaces al costado, y se leía como dos botones
 * de quitar.
 */
export type RemoveAction = 'remove' | 'ask-commit' | 'retry' | 'ask-notes';

export function removeAction(plan: WorktreeRemovePlan, accepted: string | null = null): RemoveAction {
  switch (removeBlocker(plan, accepted)) {
    case 'uncommitted':
      return 'ask-commit';
    case 'in-use':
      return 'retry';
    case 'conflicts':
      return 'ask-notes';
    case null:
      return 'remove';
  }
}

/**
 * true si el diálogo ofrece "Quitar y perder estos archivos" (23-10-2026): todo
 * lo que no está commiteado es nuevo, nada impide perderlo, y todavía no se
 * eligió. Con un archivo versionado que cambió, no: eso es trabajo, y lo
 * commitea el agente.
 */
export function offersDiscardFiles(plan: WorktreeRemovePlan, accepted: string | null): boolean {
  return plan.uncommittedCount > 0 && plan.untracked?.stamp != null && !filesAccepted(plan, accepted);
}

const UNTRACKED_BLOCK_KEYS: Readonly<Record<WorktreeUntrackedBlock, MessageKey>> = {
  'nested-repo': 'worktree.remove.untrackedNestedRepo',
  'too-many': 'worktree.remove.untrackedTooMany',
  copied: 'worktree.remove.untrackedCopied',
};

/**
 * Lo que dice el diálogo de los archivos nuevos, antes de su lista: cuántos
 * archivos tienen y cuánto pesan (una carpeta nueva no es "1 archivo"), que se
 * pierden, si ya se eligió, o por qué no se pueden perder desde acá. null si no
 * todo lo que falta commitear es nuevo.
 */
export function untrackedText(plan: WorktreeRemovePlan, accepted: string | null): string | null {
  const untracked = plan.untracked;
  if (plan.uncommittedCount === 0 || untracked === null) return null;
  if (untracked.blocked !== null) return t(UNTRACKED_BLOCK_KEYS[untracked.blocked], { max: WORKTREE_UNTRACKED_MAX_FILES });
  if (filesAccepted(plan, accepted)) return t('worktree.remove.untrackedAccepted');
  return t('worktree.remove.untracked', { count: untracked.files, size: formatBytes(untracked.bytes) });
}

/**
 * Lo que dice el diálogo de otro programa con la carpeta abierta: cuál, si el
 * servidor lo supo (23-10-2026), con su ejecutable y sus procesos, y si no, la
 * frase de antes. Los procesos de un mismo programa van juntos.
 *
 * De un cmd.exe o un PowerShell, lo que corre va junto a su PID, con sus
 * ejecutables y sin traducir: "(cmd.exe, PID 23012 - postgres.exe)"
 * (16-12-2026). Así lo pidió el usuario: le alcanza para saber qué cierra.
 */
export function inUseText(plan: WorktreeRemovePlan): string {
  if (plan.holders.length === 0) return t('worktree.remove.inUse');
  const programs: { exe: string; program: string | null; pids: string[] }[] = [];
  for (const holder of plan.holders) {
    // Una descripción que sólo repite el ejecutable no dice nada más.
    const plain = holder.name.toLowerCase().replace(/\.exe$/, '');
    const program = holder.description !== null && holder.description.toLowerCase() !== plain ? holder.description : null;
    const pid = holder.runs !== undefined && holder.runs.length > 0 ? `${holder.pid} - ${holder.runs.join(', ')}` : String(holder.pid);
    const same = programs.find((entry) => entry.exe.toLowerCase() === holder.name.toLowerCase() && entry.program === program);
    if (same !== undefined) same.pids.push(pid);
    else programs.push({ exe: holder.name, program, pids: [pid] });
  }
  const list = formatList(
    programs.map(({ exe, program, pids }) => {
      const values = { exe, pids: formatList(pids) };
      return program === null ? t('worktree.remove.holderExe', values) : t('worktree.remove.holder', { ...values, program });
    }),
  );
  return t('worktree.remove.inUseBy', { count: programs.length, list });
}

/** Las rutas sin commit para una línea, con "…" si había más. */
export function uncommittedListText(plan: WorktreeRemovePlan): string {
  return `${formatList(plan.uncommitted)}${plan.uncommittedCount > plan.uncommitted.length ? '…' : ''}`;
}

/**
 * Qué pasa con la carpeta y con la rama al quitarla, en una línea. Justo
 * después de integrarla en la misma ventana (`afterMerge`, 05-12-2026), sin el
 * "ya está integrada": la línea de arriba acaba de decirlo.
 */
export function removeFateText(plan: WorktreeRemovePlan, afterMerge = false): string {
  const { branch } = plan;
  if (plan.deletesBranch) {
    if (plan.branchUnused) return t('worktree.remove.deletesUnusedBranch', { branch });
    return afterMerge ? t('worktree.remove.deletesBranchMerged', { branch }) : t('worktree.remove.deletesBranch', { branch });
  }
  return plan.createdBranch ? t('worktree.remove.keepsBranch', { branch }) : t('worktree.remove.keepsExistingBranch', { branch });
}

/**
 * Si quitar hizo lo que el plan decía (05-12-2026): la rama borrada o
 * guardada según el plan, las conversaciones marcadas en la principal
 * (`sentReturns`, las que se mandaron) y de vuelta todas las notas de
 * `returning`. Entonces el diálogo se cierra solo: la pestaña en la principal
 * y la fila que ya no está lo muestran. Si no, queda abierto con el detalle.
 *
 * Las que chocan van aparte, en `conflicts` (`reviewNotes`), y perderlas es
 * elección del usuario: no cuentan. Sumarlas a las que volvieron taparía una
 * que se saltó.
 */
export function removedAsPlanned(plan: WorktreeRemovePlan, outcome: WorktreeRemoveOutcome, sentReturns: number): boolean {
  return (
    outcome.branchDeleted === plan.deletesBranch &&
    outcome.conversations === sentReturns &&
    outcome.returned >= plan.returning.length
  );
}

/**
 * Por qué se quedó la rama, si el plan a la vista decía que se borraba
 * (26-12-2026): entró un commit con el diálogo abierto, o git se negó. Si ya
 * decía que se quedaba, no hay nada que explicar.
 */
export function keptBranchReason(plan: WorktreeRemovePlan | null, outcome: WorktreeRemoveOutcome): ServerText | null {
  return plan !== null && !plan.deletesBranch ? null : outcome.branchKept;
}

// ---------------------------------------------------------------------------
// Hito 62: seguir en la carpeta principal al quitar la rama
// ---------------------------------------------------------------------------

/**
 * Las pestañas de la rama cuya conversación puede seguir en la carpeta
 * principal: una casilla por cada una. Ninguna con un servidor anterior, o si
 * no hay carpeta a la que volver.
 */
export function returnableTabs(plan: WorktreeRemovePlan): WorktreeOpenTab[] {
  return plan.returnTo === null ? [] : plan.tabs.filter((tab) => tab.canReturn);
}

/** Si la casilla de una pestaña está marcada: lo que eligió el usuario, o si no, `returnsByDefault`. */
export function returnChecked(plan: WorktreeRemovePlan, tab: WorktreeOpenTab, choices: ReadonlyMap<TerminalId, boolean>): boolean {
  return choices.get(tab.terminalId) ?? returnsByDefault(plan, tab);
}

/** Las pestañas marcadas, para `worktree.remove`. */
export function returnTabIds(plan: WorktreeRemovePlan, choices: ReadonlyMap<TerminalId, boolean>): TerminalId[] {
  return returnableTabs(plan)
    .filter((tab) => returnChecked(plan, tab, choices))
    .map((tab) => tab.terminalId);
}

/** Lo que se cierra al quitar la rama: las consolas y las conversaciones sin marcar. */
export function closingTabs(plan: WorktreeRemovePlan, choices: ReadonlyMap<TerminalId, boolean>): WorktreeOpenTab[] {
  const back = new Set(returnTabIds(plan, choices));
  return plan.tabs.filter((tab) => !back.has(tab.terminalId));
}

const RETURN_BLOCK_TEXTS: Readonly<Record<WorktreeMoveBlock, ServerTextKey>> = {
  busy: 'worktreeReturnBusy',
  waiting: 'worktreeReturnWaiting',
  pending: 'worktreeReturnPending',
};

/**
 * Por qué "Quitar" espera, o null: el agente de una conversación marcada
 * trabaja, espera una respuesta o tiene algo en cola (la regla de "Rama",
 * `worktreeMoveBlock`). Es el texto con que se negaría el servidor, que lo
 * vuelve a mirar al confirmar. Desmarcándola, se cierra como siempre.
 */
export function returnWaitText(
  plan: WorktreeRemovePlan,
  choices: ReadonlyMap<TerminalId, boolean>,
  blockOf: (terminalId: TerminalId) => WorktreeMoveBlock | null,
): string | null {
  for (const tab of returnableTabs(plan)) {
    if (!returnChecked(plan, tab, choices)) continue;
    const block = blockOf(tab.terminalId);
    if (block !== null) return serverTextMessage({ key: RETURN_BLOCK_TEXTS[block], params: { label: tab.label } });
  }
  return null;
}
