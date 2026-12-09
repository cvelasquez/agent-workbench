/**
 * "Integrar en <base>" (hito 49, §6.38).
 *
 * Primero el plan, que arma el servidor sin tocar nada: el comando
 * (`git merge --ff-only`, que no crea commits) y en qué carpeta corre, cuántos
 * commits y qué archivos entran, la última revisión (informa y no frena), las
 * pestañas cuyos archivos van a cambiar, lo que la rama tiene sin commit (eso
 * no entra) y, si algo lo impide, qué. Después la confirmación, y el servidor
 * lo rehace antes de correr el comando.
 *
 * Desde el 21-10-2026 las notas de la rama viajan con los commits a la carpeta
 * principal, juntas con lo que cambió allá si hace falta, y el plan dice
 * cuáles; las que no se pueden juntar se quedan en la rama hasta quitarla.
 *
 * Si la rama remota de la base ya tiene los commits (alguien los subió desde la
 * rama), la primera frase lo dice: integrar sólo pone al día la base
 * (09-12-2026, `integrateIntroText`).
 *
 * Al terminar, la misma ventana sigue con el plan de quitar la rama aparte
 * (05-12-2026): es el diálogo del hito 48 con lo integrado arriba y un solo
 * "Quitar la rama aparte", y ahí `branch -d` ya funciona. Antes este diálogo
 * terminaba en "Listo" con su propio botón de quitar, que sólo abría el otro.
 */

import { useEffect } from 'react';
import type { AgentId } from '@agent-workbench/shared';
import { formatList } from './i18n/format.js';
import { t } from './i18n/index.js';
import type { IntegrateDialog } from './useWorktrees.js';
import { WorktreeNotesLine } from './WorktreeNotesLine.js';
import { integrateBlockerText, integrateIntroText, reviewText } from './worktree-ui.js';

interface WorktreeIntegrateDialogProps {
  dialog: IntegrateDialog;
  agentLabel: (agent: AgentId) => string;
  onConfirm: () => void;
  onClose: () => void;
}

export function WorktreeIntegrateDialog({ dialog, agentLabel, onConfirm, onClose }: WorktreeIntegrateDialogProps): JSX.Element {
  const { state } = dialog;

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

  const plan = state.phase === 'loading' ? null : state.plan;
  const blocker = plan === null ? null : integrateBlockerText(plan);
  const intro = plan === null ? null : integrateIntroText(plan);
  const busy = state.phase === 'integrating';
  const title = plan === null ? t('worktree.integrate.titleLoading', { branch: dialog.branch }) : t('worktree.integrate.title', { branch: plan.branch, base: plan.base });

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
          {state.phase === 'loading' && <p className="modal-hint">{t('worktree.integrate.loading')}</p>}

          {plan !== null && (
            <>
              {intro !== null && <p className="modal-hint">{intro}</p>}
              {blocker !== null && <p className="worktree-problem">{blocker}</p>}

              {plan.fileCount > 0 && (
                <p className="modal-hint">
                  {t('worktree.integrate.files', {
                    count: plan.fileCount,
                    list: `${formatList(plan.files)}${plan.fileCount > plan.files.length ? '…' : ''}`,
                  })}
                </p>
              )}

              {plan.notes !== null && (
                <WorktreeNotesLine returning={plan.notes.returning} merging={plan.notes.merging} resolved={plan.notes.resolved} />
              )}
              {plan.notes !== null && plan.notes.conflicts.length > 0 && (
                <p className="worktree-warning">{t('worktree.integrate.notesStay', { list: formatList(plan.notes.conflicts) })}</p>
              )}

              <p className={plan.review === null ? 'modal-hint' : plan.review.state === 'done' && plan.review.verdict === 'ready' && !plan.review.stale ? 'modal-hint' : 'worktree-warning'}>
                {plan.review === null ? t('worktree.integrate.noReview') : reviewText(plan.review, agentLabel(plan.review.agent))}
              </p>

              {plan.tabs.length > 0 && (
                <p className="modal-hint">{t('worktree.integrate.tabs', { list: formatList(plan.tabs.map((tab) => tab.label)) })}</p>
              )}
              {plan.branchUncommitted > 0 && (
                <p className="worktree-warning">{t('worktree.integrate.branchUncommitted', { count: plan.branchUncommitted })}</p>
              )}

              {plan.command !== null && plan.baseFolder !== null && (
                <>
                  <h3 className="modal-section">{t('worktree.integrate.folder')}</h3>
                  <p className="worktree-path">{plan.baseFolder}</p>
                  <h3 className="modal-section">{t('worktree.integrate.command')}</h3>
                  <pre className="tool-pre worktree-command">{plan.command}</pre>
                </>
              )}

              {state.phase === 'failed' && <p className="worktree-problem">{state.message}</p>}

              <div className="worktree-actions">
                <button className="link-button" onClick={onClose}>
                  {t('common.cancel')}
                </button>
                <button
                  className="primary-button"
                  onClick={onConfirm}
                  disabled={busy || blocker !== null || state.phase === 'failed'}
                >
                  {busy ? t('worktree.integrate.integrating') : t('worktree.integrate.submit')}
                </button>
              </div>
            </>
          )}

          {state.phase === 'failed' && plan === null && <p className="worktree-problem">{state.message}</p>}
        </div>
      </div>
    </div>
  );
}
