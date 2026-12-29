/**
 * "Quitar la rama aparte" (hito 48, §6.38).
 *
 * Primero el plan, que arma el servidor sin tocar nada: qué pasa con la
 * carpeta y con la rama, qué notas vuelven a la carpeta principal, qué lo
 * impide y qué comandos de git se van a correr. Después la confirmación, y el
 * servidor lo rehace antes de escribir.
 *
 * **Un solo botón principal, y siempre hace algo** (21-10-2026). Antes "Quitar"
 * quedaba apagado con las salidas como enlaces al costado, y el usuario leyó
 * dos botones de quitar. Si algo frena, el botón es lo que lo destraba
 * (`removeAction`):
 *
 *  - trabajo sin commit: pedirle al agente de la rama que lo commitee (nunca
 *    `--force`). Si todo son archivos nuevos, también quitarla perdiéndolos,
 *    con un botón que lo dice y cuántos son (23-10-2026); si después frena
 *    otra cosa, el diálogo pasa a esa;
 *  - otro programa con la carpeta abierta: volver a intentar, después de
 *    cerrarlo. Desde el 23-10-2026 dice cuál, si el servidor lo supo, y
 *    también cuando quitar se frena después de cerrar las pestañas;
 *  - notas que cambiaron en los dos lados y no se pueden juntar solas:
 *    pedirle al agente que las junte, o quitarla perdiendo lo que la rama
 *    cambió en ellas, con un botón que lo dice.
 *
 * Una rama integrada se borra con la carpeta, y sus conversaciones se pueden
 * volver a abrir igual: el servidor la crea otra vez en el commit donde quedó
 * (20-10-2026). Si tiene una copia en un servidor, esa se queda, y el diálogo
 * ofrece pedirle al agente que la borre (26-12-2026).
 *
 * Hito 62: cada conversación de la rama que puede seguir en la carpeta
 * principal trae su casilla, marcada si la rama está integrada. Lo que se
 * cierra es lo demás. Con el agente de una marcada trabajando, "Quitar" espera
 * a que termine (o a que se desmarque), con la regla de "Rama".
 *
 * **Integrar y quitar, en una sola ventana** (05-12-2026). Al integrar, la
 * ventana de integrar ya no termina en "Listo" con su propio "Quitar la rama
 * aparte" (el usuario leyó otra vez dos botones de quitar): sigue en ésta, con
 * el título de integrar, lo integrado arriba y un solo "Quitar la rama
 * aparte", que quita sin otro paso. Y si quitar sale como decía el plan, el
 * diálogo se cierra solo (`removedAsPlanned`); si no, queda con el detalle.
 */

import { useEffect } from 'react';
import type { TerminalId, WorktreeIntegrateOutcome, WorktreeMoveBlock } from '@agent-workbench/shared';
import { formatList } from './i18n/format.js';
import { t } from './i18n/index.js';
import { serverTextMessage } from './i18n/server-text.js';
import type { RemoveDialog } from './useWorktrees.js';
import { WorktreeNotesLine } from './WorktreeNotesLine.js';
import { WorktreeRemoteCopyCheck } from './WorktreeRemoteCopyCheck.js';
import {
  closingTabs,
  filesAccepted,
  inUseText,
  offersDiscardFiles,
  removeAction,
  removeFateText,
  returnChecked,
  returnWaitText,
  returnableTabs,
  uncommittedListText,
  untrackedText,
} from './worktree-ui.js';

interface WorktreeRemoveDialogProps {
  dialog: RemoveDialog;
  onConfirm: (discardConflicts: boolean) => void;
  /** Hito 62. Marca o desmarca "Seguir en la carpeta principal" de una pestaña. */
  onSetReturn: (terminalId: TerminalId, checked: boolean) => void;
  /** Marca o desmarca pedirle al agente que borre también la copia del servidor. */
  onAskRemoteCopy: (checked: boolean) => void;
  /**
   * Hito 62. Por qué la conversación de una pestaña no puede pasar ahora: el
   * agente trabaja, espera una respuesta o tiene algo en cola. Ausente: nada.
   */
  returnBlockOf?: (terminalId: TerminalId) => WorktreeMoveBlock | null;
  onDiscardFiles: () => void;
  onAskNotes: () => void;
  onAskCommit: () => void;
  onRetry: () => void;
  onClose: () => void;
  /**
   * Cuantos mensajes programados tienen esas pestanas (hito 51): quitar la rama
   * las cierra, y cerrar una pestana cancela lo suyo. Y los de las que ya se
   * cerraron manteniendo el envio (27-12-2026): se iban a abrir en esa carpeta.
   * Ausente: no se dice nada.
   */
  scheduledCountFor?: (terminalIds: string[], folder: string) => number;
}

export function WorktreeRemoveDialog({
  dialog,
  onConfirm,
  onSetReturn,
  onAskRemoteCopy,
  returnBlockOf,
  onDiscardFiles,
  onAskNotes,
  onAskCommit,
  onRetry,
  onClose,
  scheduledCountFor,
}: WorktreeRemoveDialogProps): JSX.Element {
  const { state, acceptedFiles, returnChoices } = dialog;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const plan = state.phase === 'ready' || state.phase === 'removing' || state.phase === 'failed' ? state.plan : null;
  const busy = state.phase === 'removing';
  const failed = state.phase === 'failed';
  const action = plan === null || failed ? null : removeAction(plan, acceptedFiles);
  const discardFiles = plan !== null && !failed && offersDiscardFiles(plan, acceptedFiles);
  const newFiles = plan === null ? null : untrackedText(plan, acceptedFiles);
  // Hito 62: lo que vuelve no se cierra, y sus mensajes programados se quedan.
  const returnable = plan === null ? [] : returnableTabs(plan);
  const closing = plan === null ? [] : closingTabs(plan, returnChoices);
  const waitText = plan === null || returnBlockOf === undefined ? null : returnWaitText(plan, returnChoices, returnBlockOf);
  const scheduledCount =
    plan === null || scheduledCountFor === undefined ? 0 : scheduledCountFor(closing.map((tab) => tab.terminalId), plan.path);
  // Recién integrada en esta ventana: sigue siendo la de integrar, con un solo "Quitar la rama aparte".
  const { merged } = dialog;
  const title =
    merged === null ? t('worktree.remove.title', { branch: dialog.branch }) : t('worktree.integrate.title', { branch: dialog.branch, base: merged.base });

  const primary = failed
    ? { label: t('worktree.remove.retry'), hint: undefined, run: onRetry }
    : action === 'ask-commit' && plan !== null
      ? {
          // Una carpeta nueva con 37 archivos es "los", no "lo". Sin huella, el recorrido se cortó y no se sabe cuántos.
          label: t('worktree.remove.askCommit', {
            count: plan.untracked?.stamp != null && plan.untracked.files > 0 ? plan.untracked.files : plan.uncommittedCount,
          }),
          hint: t('worktree.remove.askTitle'),
          run: onAskCommit,
        }
      : action === 'retry'
        ? { label: t('worktree.remove.retry'), hint: undefined, run: onRetry }
        : action === 'ask-notes'
          ? { label: t('worktree.remove.askNotes'), hint: t('worktree.remove.askTitle'), run: onAskNotes }
          : action === 'remove'
            ? {
                label: merged === null ? t('worktree.remove.submit') : t('worktree.integrate.remove'),
                hint: waitText ?? undefined,
                run: () => onConfirm(false),
              }
            : null;
  // Con el agente de una conversación marcada trabajando, quitar espera; destrabar notas o archivos no.
  const waiting = waitText !== null && (action === 'remove' || action === 'ask-notes');

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal worktree-dialog" role="dialog" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <header className="modal-header">
          <span className="modal-title">{title}</span>
          <button className="icon-button" onClick={onClose} title={t('common.close')}>
            ×
          </button>
        </header>

        <div className="modal-body">
          {merged !== null && <MergedLines merged={merged} />}
          {state.phase === 'loading' && <p className="modal-hint">{t('worktree.remove.loading')}</p>}

          {state.phase === 'done' && (
            <>
              <p className="modal-hint">{t('worktree.remove.done')}</p>
              {state.outcome.returned > 0 && <p className="modal-hint">{t('worktree.notes.returned', { count: state.outcome.returned })}</p>}
              {state.outcome.discarded > 0 && (
                <p className="modal-hint">{t('worktree.remove.doneDiscarded', { count: state.outcome.discarded })}</p>
              )}
              {state.outcome.discardedFiles > 0 && (
                <p className="modal-hint">{t('worktree.remove.doneDiscardedFiles', { count: state.outcome.discardedFiles })}</p>
              )}
              {state.outcome.branchDeleted && <p className="modal-hint">{t('worktree.remove.doneBranch')}</p>}
              {state.outcome.branchKept !== null && <p className="worktree-problem">{serverTextMessage(state.outcome.branchKept)}</p>}
              {state.outcome.conversations > 0 && (
                <p className="modal-hint">{t('worktree.remove.doneConversations', { count: state.outcome.conversations })}</p>
              )}
              <div className="worktree-actions">
                <button className="primary-button" onClick={onClose}>
                  {t('common.close')}
                </button>
              </div>
            </>
          )}

          {plan !== null && state.phase !== 'done' && (
            <>
              {plan.uncommittedCount > 0 && (
                <p className={filesAccepted(plan, acceptedFiles) ? 'worktree-warning' : 'worktree-problem'}>
                  {newFiles ?? t('worktree.remove.uncommitted', { count: plan.uncommittedCount })}{' '}
                  <span className="worktree-files">{uncommittedListText(plan)}</span>
                </p>
              )}
              {plan.inUse === true && <p className="worktree-problem">{inUseText(plan)}</p>}
              {plan.conflicts.length > 0 && (
                <p className="worktree-warning">{t('worktree.remove.conflicts', { list: formatList(plan.conflicts) })}</p>
              )}

              <p className="modal-hint">{removeFateText(plan, merged !== null)}</p>
              {plan.remoteCopy !== null && (
                <WorktreeRemoteCopyCheck copy={plan.remoteCopy} checked={dialog.askRemoteCopy} onChange={onAskRemoteCopy} disabled={busy} />
              )}
              <WorktreeNotesLine returning={plan.returning} merging={plan.merging} resolved={plan.resolved} />

              {returnable.length > 0 && plan.returnTo !== null && (
                <>
                  <h3 className="modal-section">{t('worktree.remove.conversations')}</h3>
                  <p className="modal-hint">
                    {plan.integrated
                      ? t('worktree.remove.returnHint', { folder: plan.returnTo })
                      : t('worktree.remove.returnHintNotIntegrated', { folder: plan.returnTo })}
                  </p>
                  {returnable.map((tab) => (
                    <label key={tab.terminalId} className="worktree-check">
                      <input
                        type="checkbox"
                        checked={returnChecked(plan, tab, returnChoices)}
                        onChange={(event) => onSetReturn(tab.terminalId, event.target.checked)}
                        disabled={busy}
                      />
                      <span>
                        {tab.label}
                        {tab.review && <span className="modal-hint"> {t('worktree.remove.returnReview')}</span>}
                        {tab.returnByContinue === true && (
                          <span className="modal-hint"> {t('worktree.remove.returnContinue')}</span>
                        )}
                      </span>
                    </label>
                  ))}
                  {waitText !== null && <p className="worktree-problem">{waitText}</p>}
                </>
              )}

              {closing.length > 0 && (
                <p className="modal-hint">{t('worktree.remove.tabs', { list: formatList(closing.map((tab) => tab.label)) })}</p>
              )}
              {scheduledCount > 0 && (
                <p className="worktree-warning">{t('scheduled.worktree.cancels', { count: scheduledCount })}</p>
              )}

              {plan.commands.length > 0 && (
                <>
                  <h3 className="modal-section">{t('worktree.remove.commands')}</h3>
                  <pre className="tool-pre worktree-command">{plan.commands.join('\n')}</pre>
                </>
              )}
            </>
          )}

          {failed && <p className="worktree-problem">{state.message}</p>}

          {state.phase !== 'loading' && state.phase !== 'done' && (
            <div className="worktree-actions">
              {/* Recién integrada, cerrar no cancela nada: la rama sigue ahí, para quitarla después. */}
              <button className="link-button" onClick={onClose}>
                {merged === null ? t('common.cancel') : t('common.close')}
              </button>
              {discardFiles && (
                <button className="link-button" onClick={onDiscardFiles} disabled={busy || waitText !== null}>
                  {t('worktree.remove.discardFiles')}
                </button>
              )}
              {action === 'ask-notes' && (
                <button className="link-button" onClick={() => onConfirm(true)} disabled={busy || waiting}>
                  {t('worktree.remove.discard')}
                </button>
              )}
              {primary !== null && (
                <button
                  className="primary-button"
                  onClick={primary.run}
                  title={primary.hint}
                  disabled={busy || (waiting && action === 'remove' && !failed)}
                >
                  {busy ? t('worktree.remove.removing') : primary.label}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Lo que se acaba de integrar en esta misma ventana, arriba de lo de quitar (05-12-2026). */
function MergedLines({ merged }: { merged: WorktreeIntegrateOutcome }): JSX.Element {
  return (
    <>
      <p className="modal-hint worktree-done">✓ {t('worktree.integrate.done', { base: merged.base, count: merged.commits })}</p>
      {merged.notes !== undefined && merged.notes.returned > 0 && (
        <p className="modal-hint">{t('worktree.notes.returned', { count: merged.notes.returned })}</p>
      )}
      {merged.notes !== undefined && merged.notes.stayed.length > 0 && (
        <p className="worktree-warning">{t('worktree.integrate.notesStayed', { list: formatList(merged.notes.stayed) })}</p>
      )}
    </>
  );
}
