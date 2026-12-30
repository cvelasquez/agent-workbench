/**
 * Las ramas aparte del lado de la web (hito 48, §6.38): las filas de "Ramas
 * aparte" en Cambios y los dos diálogos, crear y quitar. Desde el hito 49,
 * `useWorktreeTeam`: "Ver cambios", pedir revisión, integrar y los dos pedidos
 * que quedan en el cuadro del autor (mandarle la revisión, ponerse al día).
 *
 * Ningún pedido lleva una ruta (§2.4): una rama nueva sale de un proyecto o de
 * una pestaña, y una que ya existe se nombra por el id del registro del
 * servidor. Los errores de un diálogo los muestra ese diálogo, no el aviso de
 * arriba (`isWorktreeDialogRequest`).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentId,
  GitDiff,
  ServerComposerPrefillMessage,
  TerminalId,
  WorktreeChanges,
  WorktreeCreateMode,
  WorktreeDeleteBranchPlan,
  WorktreeInspection,
  WorktreeIntegrateOutcome,
  WorktreeIntegratePlan,
  WorktreeKeptBranch,
  WorktreeRemoveOutcome,
  WorktreeRemovePlan,
  WorktreeRepoFolders,
  WorktreeReviewPlan,
  WorktreeRow,
  WorktreeSource,
} from '@agent-workbench/shared';
import type { AgentConnection } from './connection.js';
import { LastStateCache } from './git-last-state.js';
import { serverTextMessage } from './i18n/server-text.js';
import { filesAccepted, keptBranchReason, removeAction, removedAsPlanned, returnChecked, returnTabIds, returnableTabs } from './worktree-ui.js';

/** Los pedidos de los diálogos: su error lo explica el diálogo. Como los del panel de memoria. */
const dialogRequests = new Set<string>();

export function isWorktreeDialogRequest(requestId: string | undefined): boolean {
  return requestId !== undefined && dialogRequests.has(requestId);
}

function claim(): string {
  const requestId = crypto.randomUUID();
  dialogRequests.add(requestId);
  return requestId;
}

/**
 * Si un prellenado contesta el pedido en curso: el del hito 49 dice a cuál, y
 * así un pedido que llega al mismo tiempo (la revisión de otra rama) no pasa a
 * la vista su pestaña. Un servidor del 48 no lo dice: el que esté en curso.
 */
function answersRequest(message: Pick<ServerComposerPrefillMessage, 'reason' | 'requestId'>, pending: string | null): boolean {
  return message.reason === 'requested' && pending !== null && (message.requestId === undefined || message.requestId === pending);
}

/**
 * "Ramas aparte" de la pestaña que se mira: las filas, y desde el 20-10-2026 las
 * ramas guardadas (sin carpeta, todavía en el repo).
 */
export interface WorktreeRowsState {
  rows: WorktreeRow[];
  kept: WorktreeKeptBranch[];
  /** Son las de la última vez que se miró esta pestaña: todavía no llegaron las de ahora (§6.2.1). */
  stale: boolean;
}

type SavedRows = Pick<WorktreeRowsState, 'rows' | 'kept'>;

const NO_ROWS: SavedRows = { rows: [], kept: [] };

/** Las últimas filas de cada pestaña, como el estado de git de Cambios (`useGit`). */
const lastRows = new LastStateCache<SavedRows>();

/** Las filas de "Ramas aparte" de la pestaña que se mira. Se vuelven a pedir con cada estado de git. */
export function useWorktreeRows(
  connection: AgentConnection,
  terminalId: TerminalId | null,
  /** El `updatedAt` del último estado de git: cambia cuando el panel se refresca. */
  gitUpdatedAt: number,
): WorktreeRowsState {
  const [rows, setRows] = useState<WorktreeRowsState>({ ...NO_ROWS, stale: false });

  useEffect(() => {
    if (terminalId === null) {
      setRows({ ...NO_ROWS, stale: false });
      return;
    }
    const entered = lastRows.enter(terminalId, NO_ROWS);
    setRows({ ...entered.value, stale: entered.stale });
    const ask = (): void => {
      connection.send({ type: 'worktree.status', terminalId });
    };
    const offMessage = connection.onMessage((message) => {
      if (message.type === 'worktree.rows' && message.terminalId === terminalId) {
        // Un servidor anterior no manda las guardadas: ninguna.
        const fresh: SavedRows = { rows: message.rows, kept: message.kept ?? [] };
        lastRows.store(terminalId, fresh);
        setRows({ ...fresh, stale: false });
      }
      if (message.type === 'worktree.changed') ask();
    });
    const offReopen = connection.onReopen(ask);
    return () => {
      offMessage();
      offReopen();
    };
  }, [connection, terminalId]);

  // Con cada lectura de git del panel: el servidor guarda el resultado unos segundos.
  useEffect(() => {
    if (terminalId !== null && gitUpdatedAt > 0) connection.send({ type: 'worktree.status', terminalId });
  }, [connection, terminalId, gitUpdatedAt]);

  return rows;
}

const NO_FOLDERS: readonly WorktreeRepoFolders[] = [];

/**
 * Las ramas aparte de la app con su carpeta, por repo (29-11-2026): con alguna
 * en el proyecto de la pestaña activa, el `+` de la barra pregunta en cuál
 * abrir (§6.38). Las manda el servidor al conectar y con cada cambio; uno
 * anterior no las manda, y el `+` abre directo, como siempre.
 */
export function useWorktreeFolders(connection: AgentConnection): readonly WorktreeRepoFolders[] {
  const [repos, setRepos] = useState<readonly WorktreeRepoFolders[]>(NO_FOLDERS);
  useEffect(
    () =>
      connection.onMessage((message) => {
        if (message.type === 'worktree.folders') setRepos(message.repos);
      }),
    [connection],
  );
  return repos;
}

export type CreateDialogState =
  | { phase: 'loading' }
  | { phase: 'ready'; inspection: WorktreeInspection }
  | { phase: 'creating'; inspection: WorktreeInspection }
  | { phase: 'failed'; inspection: WorktreeInspection | null; message: string };

export type RemoveDialogState =
  | { phase: 'loading' }
  | { phase: 'ready'; plan: WorktreeRemovePlan }
  | { phase: 'removing'; plan: WorktreeRemovePlan }
  | { phase: 'done'; outcome: WorktreeRemoveOutcome }
  | { phase: 'failed'; plan: WorktreeRemovePlan | null; message: string };

export interface CreateDialog {
  source: WorktreeSource;
  /** La carpeta del proyecto, para el lugar y el color de la pestaña en camino. */
  projectCwd: string;
  projectName: string;
  state: CreateDialogState;
  /**
   * Hito 54: el diálogo pasa a la rama la conversación de esta pestaña, en vez
   * de abrir una sesión nueva. null: crear, como siempre.
   */
  move: MoveTarget | null;
}

/** La pestaña cuya conversación se pasa a una rama aparte (Hito 54 / Hito 70). */
export interface MoveTarget {
  terminalId: TerminalId;
  /** La rama de su carpeta: la base con que viene el diálogo. */
  tabBranch: string | null;
  /** Hito 70. true si la CLI pasa por continuación en una sesión nueva (Antigravity, Pi). */
  byContinue: boolean;
  /** Hito 70. La CLI de la pestaña, para la provisional cuando abre una pestaña nueva. */
  agent: AgentId | null;
}

export interface RemoveDialog {
  worktreeId: string;
  branch: string;
  state: RemoveDialogState;
  /**
   * La huella de los archivos nuevos que el usuario eligió perder (23-10-2026),
   * o null. Sobrevive a "Volver a intentar"; si el plan nuevo trae otros, ya no
   * vale y se vuelve a preguntar.
   */
  acceptedFiles: string | null;
  /**
   * Hito 62. Las casillas "Seguir en la carpeta principal" que el usuario
   * cambió, por pestaña; las demás valen lo de `returnsByDefault`. Sobreviven
   * a "Volver a intentar".
   */
  returnChoices: ReadonlyMap<TerminalId, boolean>;
  /**
   * Lo que se acaba de integrar en esta misma ventana (05-12-2026), o null si
   * se abrió con "Quitar" de la fila. Con él, el diálogo sigue siendo el de
   * integrar: su título, lo integrado arriba y "Quitar la rama aparte".
   */
  merged: WorktreeIntegrateOutcome | null;
  /** Pedirle después al agente que borre la copia de la rama en el servidor (26-12-2026). Sobrevive a "Volver a intentar". */
  askRemoteCopy: boolean;
}

export type DeleteBranchDialogState =
  | { phase: 'loading' }
  | { phase: 'ready'; plan: WorktreeDeleteBranchPlan }
  | { phase: 'deleting'; plan: WorktreeDeleteBranchPlan }
  | { phase: 'done' }
  | { phase: 'failed'; plan: WorktreeDeleteBranchPlan | null; message: string };

/** "Borrar la rama" de una rama guardada (20-10-2026). */
export interface DeleteBranchDialog {
  worktreeId: string;
  branch: string;
  state: DeleteBranchDialogState;
  /** Como en el diálogo de quitar. */
  askRemoteCopy: boolean;
}

export interface WorktreeCreateChoice {
  branch: string;
  base: string;
  mode: WorktreeCreateMode;
  agent?: AgentId;
  copyNotes: boolean;
  /** Hito 54, al pasar una conversación: dejarle al agente el pedido de llevarse sus cambios sin commit. */
  askChanges?: boolean;
}

/** Lo que el workspace hace con una pestaña pedida desde acá: activarla al llegar, y la provisional. */
export type ExpectTab = (requestId: string, pending: { cwd: string; label: string; agent: AgentId | null } | null) => void;

export interface WorktreeDialogs {
  create: CreateDialog | null;
  /** `onOpened`, si llega: se llama cuando la pestaña de la rama nueva ya está abierta. */
  openCreate: (source: WorktreeSource, projectCwd: string, projectName: string, onOpened?: () => void) => void;
  /** Hito 54. El mismo diálogo, para pasar a una rama la conversación de una pestaña. */
  openMove: (target: MoveTarget, projectCwd: string, projectName: string) => void;
  submitCreate: (choice: WorktreeCreateChoice) => void;
  closeCreate: () => void;
  remove: RemoveDialog | null;
  /** `merged`: lo que se acaba de integrar, cuando quitar sigue a integrar en la misma ventana. */
  openRemove: (worktreeId: string, branch: string, merged?: WorktreeIntegrateOutcome) => void;
  confirmRemove: (discardConflicts: boolean) => void;
  /** Hito 62. Marca o desmarca "Seguir en la carpeta principal" de una pestaña. */
  setReturn: (terminalId: TerminalId, checked: boolean) => void;
  /**
   * "Quitar y perder estos archivos" (23-10-2026). Sin nada más que frene, quita;
   * si no, el diálogo pasa a lo que sigue (otro programa, notas que chocan).
   */
  discardFiles: () => void;
  /** Deja en el cuadro del agente de la rama el pedido de juntar las notas que no se pudieron juntar solas. */
  askNotes: () => void;
  /** Deja en el cuadro del agente de la rama el pedido de commitear lo que no deja quitarla (21-10-2026). */
  askCommit: () => void;
  /** Vuelve a pedir el plan: otro programa soltó la carpeta, o algo falló. */
  retryRemove: () => void;
  closeRemove: () => void;
  /** Vuelve a abrir la rama quitada de una sesión de la barra. Su error va al aviso de arriba. */
  reopen: (agent: AgentId, sessionId: string, projectCwd: string, label: string) => void;
  deleteBranch: DeleteBranchDialog | null;
  openDeleteBranch: (worktreeId: string, branch: string) => void;
  confirmDeleteBranch: () => void;
  closeDeleteBranch: () => void;
  /** Marca o desmarca la casilla de la copia en el diálogo abierto: el de quitar o el de borrar. */
  setAskRemoteCopy: (checked: boolean) => void;
}

export function useWorktreeDialogs(
  connection: AgentConnection,
  expectTab: ExpectTab,
  activate: (terminalId: TerminalId) => void,
  /** La pestaña que se mira: ahí queda el pedido de borrar la copia de una rama. */
  viewed: TerminalId | null,
): WorktreeDialogs {
  const [create, setCreate] = useState<CreateDialog | null>(null);
  const [remove, setRemove] = useState<RemoveDialog | null>(null);
  const [deleteBranch, setDeleteBranch] = useState<DeleteBranchDialog | null>(null);
  /** El pedido en curso de cada diálogo: una respuesta de otro pedido no se aplica. */
  const createRequest = useRef<string | null>(null);
  /** Lo que pidió quien abrió el diálogo de crear para cuando llegue la pestaña. */
  const createOpened = useRef<(() => void) | null>(null);
  const removeRequest = useRef<string | null>(null);
  /** El pedido para el agente de la rama que salió del diálogo de quitar: juntar las notas o commitear. */
  const agentRequest = useRef<string | null>(null);
  const deleteBranchRequest = useRef<string | null>(null);
  /** El pedido de quitar o de borrar que salió con la casilla de la copia marcada. */
  const remoteCopyAfter = useRef<string | null>(null);
  const viewedRef = useRef(viewed);
  viewedRef.current = viewed;

  /** Con la rama ya borrada: el pedido de borrar su copia, al cuadro de la pestaña que se mira o de una de la principal. */
  const askRemoteCopy = useCallback(
    (worktreeId: string) => {
      const requestId = crypto.randomUUID();
      agentRequest.current = requestId;
      expectTab(requestId, null);
      const terminalId = viewedRef.current;
      connection.send({ type: 'worktree.askRemoteCopy', requestId, worktreeId, ...(terminalId !== null ? { terminalId } : {}) });
    },
    [connection, expectTab],
  );

  useEffect(
    () =>
      connection.onMessage((message) => {
        switch (message.type) {
          case 'worktree.inspected':
            if (message.requestId !== createRequest.current) break;
            setCreate((current) => (current === null ? null : { ...current, state: { phase: 'ready', inspection: message.inspection } }));
            break;
          case 'terminal.opened':
            if (message.requestId === createRequest.current) {
              createRequest.current = null;
              setCreate(null);
              const opened = createOpened.current;
              createOpened.current = null;
              opened?.();
            }
            break;
          case 'worktree.moved':
            // Hito 54: la misma pestaña ya está en la rama; el pedido al agente, si hay, ya está en su cuadro.
            if (message.requestId === createRequest.current) {
              createRequest.current = null;
              setCreate(null);
            }
            break;
          case 'worktree.removePlan':
            // También contesta a quitar, si otro programa tenía la carpeta: el plan dice cuál (23-10-2026).
            if (message.requestId !== removeRequest.current) break;
            setRemove((current) => (current === null ? null : { ...current, state: { phase: 'ready', plan: message.plan } }));
            break;
          case 'worktree.removed': {
            // Antes de mirar si el diálogo sigue abierto: cerrarlo no deshace lo que se pidió con él.
            const wanted = remoteCopyAfter.current === message.requestId;
            if (wanted && message.outcome.branchDeleted) askRemoteCopy(message.worktreeId);
            if (message.requestId !== removeRequest.current) break;
            removeRequest.current = null;
            setRemove((current) => {
              if (current === null) return null;
              // Si salió como decía el plan, se cierra solo (05-12-2026); si no, queda con el detalle.
              const plan = current.state.phase === 'removing' ? current.state.plan : null;
              if (plan !== null && removedAsPlanned(plan, message.outcome, returnTabIds(plan, current.returnChoices).length)) return null;
              return { ...current, state: { phase: 'done', outcome: { ...message.outcome, branchKept: keptBranchReason(plan, message.outcome) } } };
            });
            break;
          }
          case 'worktree.deleteBranchPlan':
            if (message.requestId !== deleteBranchRequest.current) break;
            setDeleteBranch((current) => (current === null ? null : { ...current, state: { phase: 'ready', plan: message.plan } }));
            break;
          case 'worktree.branchDeleted': {
            const wanted = remoteCopyAfter.current === message.requestId;
            if (wanted) askRemoteCopy(message.worktreeId);
            if (message.requestId !== deleteBranchRequest.current) break;
            deleteBranchRequest.current = null;
            // Con el pedido en camino se cierra: lo que sigue está en el cuadro de esa pestaña.
            setDeleteBranch((current) => (current === null || wanted ? null : { ...current, state: { phase: 'done' } }));
            break;
          }
          case 'composer.prefill':
            // El pedido quedó en el cuadro de esa pestaña: se la muestra.
            if (answersRequest(message, agentRequest.current)) {
              agentRequest.current = null;
              activate(message.terminalId);
            }
            break;
          case 'error': {
            const text = serverTextMessage(message.text);
            if (message.requestId !== undefined && message.requestId === createRequest.current) {
              createRequest.current = null;
              setCreate((current) => {
                if (current === null) return null;
                const inspection = current.state.phase === 'loading' ? null : current.state.inspection;
                return { ...current, state: { phase: 'failed', inspection, message: text } };
              });
            }
            if (message.requestId !== undefined && message.requestId === removeRequest.current) {
              removeRequest.current = null;
              setRemove((current) => {
                if (current === null) return null;
                const plan = current.state.phase === 'ready' || current.state.phase === 'removing' ? current.state.plan : null;
                return { ...current, state: { phase: 'failed', plan, message: text } };
              });
            }
            if (message.requestId !== undefined && message.requestId === deleteBranchRequest.current) {
              deleteBranchRequest.current = null;
              setDeleteBranch((current) => {
                if (current === null) return null;
                const plan = current.state.phase === 'ready' || current.state.phase === 'deleting' ? current.state.plan : null;
                return { ...current, state: { phase: 'failed', plan, message: text } };
              });
            }
            // El del pedido al agente va al aviso de arriba: su diálogo ya se cerró.
            if (message.requestId !== undefined && message.requestId === agentRequest.current) agentRequest.current = null;
            break;
          }
          default:
            break;
        }
      }),
    [connection, activate, askRemoteCopy],
  );

  const openCreate = useCallback(
    (source: WorktreeSource, projectCwd: string, projectName: string, onOpened?: () => void) => {
      const requestId = claim();
      createRequest.current = requestId;
      createOpened.current = onOpened ?? null;
      setCreate({ source, projectCwd, projectName, state: { phase: 'loading' }, move: null });
      connection.send({ type: 'worktree.inspect', requestId, source });
    },
    [connection],
  );

  const openMove = useCallback(
    (target: MoveTarget, projectCwd: string, projectName: string) => {
      const requestId = claim();
      createRequest.current = requestId;
      createOpened.current = null;
      const source: WorktreeSource = { kind: 'terminal', terminalId: target.terminalId };
      setCreate({ source, projectCwd, projectName, state: { phase: 'loading' }, move: target });
      connection.send({ type: 'worktree.inspect', requestId, source });
    },
    [connection],
  );

  const submitCreate = useCallback(
    (choice: WorktreeCreateChoice) => {
      if (create === null || (create.state.phase !== 'ready' && create.state.phase !== 'failed')) return;
      const { inspection } = create.state;
      if (inspection === null) return;
      const requestId = claim();
      createRequest.current = requestId;
      setCreate({ ...create, state: { phase: 'creating', inspection } });
      if (create.move !== null) {
        // Hito 70: por continuación se abre una pestaña nueva; con mudanza nativa es la misma.
        if (create.move.byContinue) {
          expectTab(requestId, { cwd: create.projectCwd, label: choice.branch, agent: create.move.agent });
        }
        connection.send({
          type: 'worktree.move',
          requestId,
          terminalId: create.move.terminalId,
          branch: choice.branch,
          base: choice.base,
          mode: choice.mode,
          copyNotes: choice.copyNotes,
          askChanges: choice.askChanges === true,
        });
        return;
      }
      expectTab(requestId, { cwd: create.projectCwd, label: choice.branch, agent: choice.agent ?? null });
      connection.send({
        type: 'worktree.create',
        requestId,
        source: create.source,
        branch: choice.branch,
        base: choice.base,
        mode: choice.mode,
        copyNotes: choice.copyNotes,
        ...(choice.agent !== undefined ? { agent: choice.agent } : {}),
      });
    },
    [connection, create, expectTab],
  );

  const closeCreate = useCallback(() => {
    // Lo que esté en camino sigue: si llega la pestaña, se abre igual.
    if (create?.state.phase !== 'creating') {
      createRequest.current = null;
      createOpened.current = null;
    }
    setCreate(null);
  }, [create]);

  const planRemove = useCallback(
    (worktreeId: string) => {
      const requestId = claim();
      removeRequest.current = requestId;
      connection.send({ type: 'worktree.planRemove', requestId, worktreeId });
    },
    [connection],
  );

  const openRemove = useCallback(
    (worktreeId: string, branch: string, merged?: WorktreeIntegrateOutcome) => {
      setRemove({
        worktreeId,
        branch,
        state: { phase: 'loading' },
        acceptedFiles: null,
        returnChoices: new Map(),
        merged: merged ?? null,
        askRemoteCopy: false,
      });
      planRemove(worktreeId);
    },
    [planRemove],
  );

  /** Manda quitar el plan a la vista, con los archivos nuevos si el usuario eligió perder justo ésos. */
  const sendRemove = useCallback(
    (dialog: RemoveDialog, plan: WorktreeRemovePlan, discardConflicts: boolean, accepted: string | null) => {
      const requestId = claim();
      removeRequest.current = requestId;
      remoteCopyAfter.current = dialog.askRemoteCopy && plan.remoteCopy !== null ? requestId : null;
      setRemove({ ...dialog, acceptedFiles: accepted, state: { phase: 'removing', plan } });
      const discardUntracked = filesAccepted(plan, accepted) ? accepted : null;
      // Hito 62: sin ninguna marcada no va nada, y el servidor cierra todo como siempre.
      const returnTabs = returnTabIds(plan, dialog.returnChoices);
      // Hito 69: si alguna vuelve por continuación, activar la pestaña nueva cuando se abra.
      const continues = returnableTabs(plan).some(
        (tab) => tab.returnByContinue === true && returnChecked(plan, tab, dialog.returnChoices),
      );
      if (continues) expectTab(requestId, null);
      connection.send({
        type: 'worktree.remove',
        requestId,
        worktreeId: dialog.worktreeId,
        discardConflicts,
        ...(discardUntracked !== null ? { discardUntracked } : {}),
        ...(returnTabs.length > 0 ? { returnTabs } : {}),
      });
    },
    [connection, expectTab],
  );

  const confirmRemove = useCallback(
    (discardConflicts: boolean) => {
      if (remove === null || remove.state.phase !== 'ready') return;
      sendRemove(remove, remove.state.plan, discardConflicts, remove.acceptedFiles);
    },
    [remove, sendRemove],
  );

  const setReturn = useCallback((terminalId: TerminalId, checked: boolean) => {
    setRemove((current) =>
      current === null || current.state.phase !== 'ready'
        ? current
        : { ...current, returnChoices: new Map(current.returnChoices).set(terminalId, checked) },
    );
  }, []);

  const discardFiles = useCallback(() => {
    if (remove === null || remove.state.phase !== 'ready') return;
    const { plan } = remove.state;
    const accepted = plan.untracked?.stamp ?? null;
    if (accepted === null) return;
    // Como "Quitar y perder esos cambios": si ya no queda nada que frene, quita con el mismo clic.
    if (removeAction(plan, accepted) === 'remove') sendRemove(remove, plan, false, accepted);
    else setRemove({ ...remove, acceptedFiles: accepted });
  }, [remove, sendRemove]);

  const askAgent = useCallback(
    (type: 'worktree.askNotes' | 'worktree.askCommit') => {
      if (remove === null) return;
      const requestId = crypto.randomUUID();
      agentRequest.current = requestId;
      // Si la rama no tiene pestaña, el servidor abre una: que pase a ser la activa.
      expectTab(requestId, null);
      connection.send({ type, requestId, worktreeId: remove.worktreeId });
      removeRequest.current = null;
      setRemove(null);
    },
    [connection, expectTab, remove],
  );

  const askNotes = useCallback(() => askAgent('worktree.askNotes'), [askAgent]);
  const askCommit = useCallback(() => askAgent('worktree.askCommit'), [askAgent]);

  const retryRemove = useCallback(() => {
    if (remove === null) return;
    // Lo que el usuario ya eligió perder se conserva: vale mientras el plan nuevo traiga los mismos archivos.
    setRemove({ ...remove, state: { phase: 'loading' } });
    planRemove(remove.worktreeId);
  }, [planRemove, remove]);

  const closeRemove = useCallback(() => {
    removeRequest.current = null;
    setRemove(null);
  }, []);

  const reopen = useCallback(
    (agent: AgentId, sessionId: string, projectCwd: string, label: string) => {
      const requestId = crypto.randomUUID();
      expectTab(requestId, { cwd: projectCwd, label, agent });
      connection.send({ type: 'worktree.reopen', requestId, agent, sessionId });
    },
    [connection, expectTab],
  );

  const openDeleteBranch = useCallback(
    (worktreeId: string, branch: string) => {
      const requestId = claim();
      deleteBranchRequest.current = requestId;
      setDeleteBranch({ worktreeId, branch, state: { phase: 'loading' }, askRemoteCopy: false });
      connection.send({ type: 'worktree.planDeleteBranch', requestId, worktreeId });
    },
    [connection],
  );

  const confirmDeleteBranch = useCallback(() => {
    if (deleteBranch === null || deleteBranch.state.phase !== 'ready' || deleteBranch.state.plan.blocker !== null) return;
    const { plan } = deleteBranch.state;
    const requestId = claim();
    deleteBranchRequest.current = requestId;
    remoteCopyAfter.current = deleteBranch.askRemoteCopy && plan.remoteCopy !== null ? requestId : null;
    setDeleteBranch({ ...deleteBranch, state: { phase: 'deleting', plan } });
    connection.send({ type: 'worktree.deleteBranch', requestId, worktreeId: deleteBranch.worktreeId });
  }, [connection, deleteBranch]);

  const closeDeleteBranch = useCallback(() => {
    deleteBranchRequest.current = null;
    setDeleteBranch(null);
  }, []);

  const setAskRemoteCopy = useCallback((checked: boolean) => {
    setRemove((current) => (current === null ? null : { ...current, askRemoteCopy: checked }));
    setDeleteBranch((current) => (current === null ? null : { ...current, askRemoteCopy: checked }));
  }, []);

  return {
    create,
    openCreate,
    openMove,
    submitCreate,
    closeCreate,
    remove,
    openRemove,
    confirmRemove,
    setReturn,
    discardFiles,
    askNotes,
    askCommit,
    retryRemove,
    closeRemove,
    reopen,
    deleteBranch,
    openDeleteBranch,
    confirmDeleteBranch,
    closeDeleteBranch,
    setAskRemoteCopy,
  };
}

// ---------------------------------------------------------------------------
// Hito 49: ver cambios, revisar, ponerse al dia e integrar
// ---------------------------------------------------------------------------

/** "Ver cambios" de una rama: lo que trae, y el diff de un archivo cuando se abre uno. */
export interface ChangesView {
  worktreeId: string;
  branch: string;
  state: { phase: 'loading' } | { phase: 'ready'; changes: WorktreeChanges } | { phase: 'failed'; message: string };
  /** El archivo abierto, o null: la lista. */
  diff: { path: string; diff: GitDiff | null; message: string | null } | null;
}

export type ReviewDialogState =
  | { phase: 'loading' }
  | { phase: 'ready'; plan: WorktreeReviewPlan }
  | { phase: 'requesting'; plan: WorktreeReviewPlan }
  | { phase: 'failed'; plan: WorktreeReviewPlan | null; message: string };

export interface ReviewDialog {
  worktreeId: string;
  branch: string;
  /** La carpeta del proyecto, para el lugar y el color de la pestana en camino. */
  projectCwd: string;
  state: ReviewDialogState;
}

export type IntegrateDialogState =
  | { phase: 'loading' }
  | { phase: 'ready'; plan: WorktreeIntegratePlan }
  | { phase: 'integrating'; plan: WorktreeIntegratePlan }
  | { phase: 'failed'; plan: WorktreeIntegratePlan | null; message: string };

export interface IntegrateDialog {
  worktreeId: string;
  branch: string;
  state: IntegrateDialogState;
}

export interface WorktreeTeam {
  changes: ChangesView | null;
  openChanges: (worktreeId: string, branch: string) => void;
  openChangeDiff: (path: string) => void;
  closeChangeDiff: () => void;
  closeChanges: () => void;
  review: ReviewDialog | null;
  openReview: (worktreeId: string, branch: string, projectCwd: string) => void;
  submitReview: (agent: AgentId) => void;
  closeReview: () => void;
  integrate: IntegrateDialog | null;
  openIntegrate: (worktreeId: string, branch: string) => void;
  confirmIntegrate: () => void;
  closeIntegrate: () => void;
  /** Deja la respuesta del revisor en el cuadro de la rama. Su error va al aviso de arriba. */
  sendReview: (worktreeId: string) => void;
  /** Deja el pedido de ponerse al dia en el cuadro de la rama. Su error va al aviso de arriba. */
  catchUp: (worktreeId: string) => void;
}

export function useWorktreeTeam(
  connection: AgentConnection,
  expectTab: ExpectTab,
  activate: (terminalId: TerminalId) => void,
  /**
   * La rama se integró (05-12-2026): el diálogo de integrar se cierra, y quien
   * usa el hook abre en su lugar el de quitarla, con lo integrado arriba. Así
   * no hay una ventana intermedia con su propio botón de quitar.
   */
  onIntegrated: (worktreeId: string, branch: string, outcome: WorktreeIntegrateOutcome) => void,
): WorktreeTeam {
  const [changes, setChanges] = useState<ChangesView | null>(null);
  const [review, setReview] = useState<ReviewDialog | null>(null);
  const [integrate, setIntegrate] = useState<IntegrateDialog | null>(null);
  const changesRequest = useRef<string | null>(null);
  const diffRequest = useRef<string | null>(null);
  const reviewRequest = useRef<string | null>(null);
  const integrateRequest = useRef<string | null>(null);
  /** La rama del diálogo de integrar abierto, para pasarla al de quitar. */
  const integrateTarget = useRef<{ worktreeId: string; branch: string } | null>(null);
  const integratedRef = useRef(onIntegrated);
  integratedRef.current = onIntegrated;
  /** El pedido para el autor en curso: cuando su texto llega a un cuadro, esa pestana pasa a la vista. */
  const authorRequest = useRef<string | null>(null);

  useEffect(
    () =>
      connection.onMessage((message) => {
        switch (message.type) {
          case 'worktree.branchChanges':
            if (message.requestId !== changesRequest.current) break;
            changesRequest.current = null;
            setChanges((current) => (current === null ? null : { ...current, state: { phase: 'ready', changes: message.changes } }));
            break;
          case 'worktree.branchDiff':
            if (message.requestId !== diffRequest.current) break;
            diffRequest.current = null;
            setChanges((current) =>
              current === null || current.diff === null ? current : { ...current, diff: { ...current.diff, diff: message.diff } },
            );
            break;
          case 'worktree.reviewPlan':
            if (message.requestId !== reviewRequest.current) break;
            reviewRequest.current = null;
            setReview((current) => (current === null ? null : { ...current, state: { phase: 'ready', plan: message.plan } }));
            break;
          case 'terminal.opened':
            // La pestana del revisor llego: el dialogo ya cumplio.
            if (message.requestId !== undefined && message.requestId === reviewRequest.current) {
              reviewRequest.current = null;
              setReview(null);
            }
            break;
          case 'worktree.integratePlan':
            if (message.requestId !== integrateRequest.current) break;
            integrateRequest.current = null;
            setIntegrate((current) => (current === null ? null : { ...current, state: { phase: 'ready', plan: message.plan } }));
            break;
          case 'worktree.integrated': {
            // Integrada: la misma ventana sigue con el plan de quitarla (05-12-2026), que abre quien usa el hook.
            if (message.requestId !== integrateRequest.current) break;
            integrateRequest.current = null;
            const target = integrateTarget.current;
            integrateTarget.current = null;
            setIntegrate(null);
            if (target !== null) integratedRef.current(target.worktreeId, target.branch, message.outcome);
            break;
          }
          case 'composer.prefill':
            // El pedido para el autor quedo en el cuadro de esa pestana: se la muestra.
            if (answersRequest(message, authorRequest.current)) {
              authorRequest.current = null;
              activate(message.terminalId);
            }
            break;
          case 'error': {
            const { requestId } = message;
            if (requestId === undefined) break;
            const text = serverTextMessage(message.text);
            if (requestId === changesRequest.current) {
              changesRequest.current = null;
              setChanges((current) => (current === null ? null : { ...current, state: { phase: 'failed', message: text } }));
            }
            if (requestId === diffRequest.current) {
              diffRequest.current = null;
              setChanges((current) =>
                current === null || current.diff === null ? current : { ...current, diff: { ...current.diff, message: text } },
              );
            }
            if (requestId === reviewRequest.current) {
              reviewRequest.current = null;
              setReview((current) => {
                if (current === null) return null;
                const plan = current.state.phase === 'loading' || current.state.phase === 'failed' ? null : current.state.plan;
                return { ...current, state: { phase: 'failed', plan, message: text } };
              });
            }
            if (requestId === integrateRequest.current) {
              integrateRequest.current = null;
              setIntegrate((current) => {
                if (current === null) return null;
                const plan = current.state.phase === 'ready' || current.state.phase === 'integrating' ? current.state.plan : null;
                return { ...current, state: { phase: 'failed', plan, message: text } };
              });
            }
            // El de un pedido para el autor va al aviso de arriba: no tiene dialogo.
            if (requestId === authorRequest.current) authorRequest.current = null;
            break;
          }
          default:
            break;
        }
      }),
    [connection, activate],
  );

  const openChanges = useCallback(
    (worktreeId: string, branch: string) => {
      const requestId = claim();
      changesRequest.current = requestId;
      diffRequest.current = null;
      setChanges({ worktreeId, branch, state: { phase: 'loading' }, diff: null });
      connection.send({ type: 'worktree.changes', requestId, worktreeId });
    },
    [connection],
  );

  const openChangeDiff = useCallback(
    (path: string) => {
      if (changes === null) return;
      const requestId = claim();
      diffRequest.current = requestId;
      setChanges({ ...changes, diff: { path, diff: null, message: null } });
      connection.send({ type: 'worktree.changesDiff', requestId, worktreeId: changes.worktreeId, path });
    },
    [connection, changes],
  );

  const closeChangeDiff = useCallback(() => {
    diffRequest.current = null;
    setChanges((current) => (current === null ? null : { ...current, diff: null }));
  }, []);

  const closeChanges = useCallback(() => {
    changesRequest.current = null;
    diffRequest.current = null;
    setChanges(null);
  }, []);

  const openReview = useCallback(
    (worktreeId: string, branch: string, projectCwd: string) => {
      const requestId = claim();
      reviewRequest.current = requestId;
      setReview({ worktreeId, branch, projectCwd, state: { phase: 'loading' } });
      connection.send({ type: 'worktree.planReview', requestId, worktreeId });
    },
    [connection],
  );

  const submitReview = useCallback(
    (agent: AgentId) => {
      if (review === null || (review.state.phase !== 'ready' && review.state.phase !== 'failed')) return;
      const { plan } = review.state;
      if (plan === null) return;
      const requestId = claim();
      reviewRequest.current = requestId;
      setReview({ ...review, state: { phase: 'requesting', plan } });
      // La provisional se llama como se va a llamar la de verdad: como su proyecto.
      const label = review.projectCwd.split(/[\\/]/).filter((part) => part.length > 0).pop() ?? review.projectCwd;
      expectTab(requestId, { cwd: review.projectCwd, label, agent });
      connection.send({ type: 'worktree.requestReview', requestId, worktreeId: review.worktreeId, agent });
    },
    [connection, expectTab, review],
  );

  const closeReview = useCallback(() => {
    // Lo que esta en camino sigue: si llega la pestana, se abre igual.
    if (review?.state.phase !== 'requesting') reviewRequest.current = null;
    setReview(null);
  }, [review]);

  const openIntegrate = useCallback(
    (worktreeId: string, branch: string) => {
      const requestId = claim();
      integrateRequest.current = requestId;
      integrateTarget.current = { worktreeId, branch };
      setIntegrate({ worktreeId, branch, state: { phase: 'loading' } });
      connection.send({ type: 'worktree.planIntegrate', requestId, worktreeId });
    },
    [connection],
  );

  const confirmIntegrate = useCallback(() => {
    if (integrate === null || integrate.state.phase !== 'ready') return;
    const requestId = claim();
    integrateRequest.current = requestId;
    const { plan } = integrate.state;
    setIntegrate({ ...integrate, state: { phase: 'integrating', plan } });
    // La punta que mostró el plan: si la rama avanzó desde entonces, el servidor no integra nada.
    connection.send({
      type: 'worktree.integrate',
      requestId,
      worktreeId: integrate.worktreeId,
      ...(plan.branchCommit !== null ? { branchCommit: plan.branchCommit } : {}),
    });
  }, [connection, integrate]);

  const closeIntegrate = useCallback(() => {
    integrateRequest.current = null;
    integrateTarget.current = null;
    setIntegrate(null);
  }, []);

  const askAuthor = useCallback(
    (type: 'worktree.sendReview' | 'worktree.catchUp', worktreeId: string) => {
      // Sin reclamar: su error va al aviso de arriba. Si la rama no tiene pestana, la que se abre pasa a la vista.
      const requestId = crypto.randomUUID();
      authorRequest.current = requestId;
      expectTab(requestId, null);
      connection.send({ type, requestId, worktreeId });
    },
    [connection, expectTab],
  );

  const sendReview = useCallback((worktreeId: string) => askAuthor('worktree.sendReview', worktreeId), [askAuthor]);
  const catchUp = useCallback((worktreeId: string) => askAuthor('worktree.catchUp', worktreeId), [askAuthor]);

  return {
    changes,
    openChanges,
    openChangeDiff,
    closeChangeDiff,
    closeChanges,
    review,
    openReview,
    submitReview,
    closeReview,
    integrate,
    openIntegrate,
    confirmIntegrate,
    closeIntegrate,
    sendReview,
    catchUp,
  };
}
