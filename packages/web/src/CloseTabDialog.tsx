/**
 * La pregunta antes de cerrar una pestaña (§6.8.2). Nació para la que tiene algo
 * programado (hito 51, §6.39); desde el 26-12-2026 sale también si el agente no
 * terminó, y con la × de una pestaña angosta.
 *
 * Con algo programado, cerrar es una de dos cosas (27-12-2026): mantener el envío,
 * que es el botón principal, o cancelarlo.
 *
 * Dice cuál es, porque en una angosta no se alcanza a leer, y qué se pierde, si se
 * pierde algo. Sin `confirm()` del navegador, que bloquea la página entera (§6.6).
 * `Escape` no cierra la pestaña: cierra la pregunta.
 */

import { useEffect, useRef } from 'react';
import type { TerminalDescriptor } from '@agent-workbench/shared';
import { t } from './i18n/index.js';
import { TabLabelText, tabName, tabPlace } from './TabBar.js';

interface CloseTabDialogProps {
  terminal: TerminalDescriptor;
  sessionTitle: string | undefined;
  /** La de su etiqueta (`tabBranch`). */
  branch: string | null;
  /** Lo que se pierde ahora (`closeTabWarnings`): si el agente termina con la pregunta abierta, su línea se va. */
  warnings: readonly string[];
  /** Cuántos mensajes programados tiene por mandar (`scheduledPending`). */
  scheduledCount: number;
  onConfirm: (keepScheduled: boolean) => void;
  onClose: () => void;
}

export function CloseTabDialog({
  terminal,
  sessionTitle,
  branch,
  warnings,
  scheduledCount,
  onConfirm,
  onClose,
}: CloseTabDialogProps): JSX.Element {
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

  // El teclado, a "No cerrar", y al irse de vuelta a donde estaba. En un efecto y no con `autoFocus`: la pestaña que
  // la pregunta trae al frente se lo da antes a su cuadro de escritura, y ahí tiene que volver.
  const keepRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const before = document.activeElement;
    keepRef.current?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  const title = t('tabs.closing.title');
  return (
    <div
      className="modal-backdrop"
      onClick={(event) => {
        // El segundo clic de un doble clic en la × cae aquí: no es para irse.
        if (event.detail < 2) onClose();
      }}
    >
      <div className="modal worktree-dialog" role="dialog" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <header className="modal-header">
          <span className="modal-title">{title}</span>
          <button className="icon-button" onClick={onClose} title={t('common.close')}>
            ×
          </button>
        </header>
        <div className="modal-body">
          <p className="close-tab-name">
            <TabLabelText name={tabName(terminal, sessionTitle)} branch={branch} place={tabPlace(terminal)} />
          </p>
          {warnings.map((warning) => (
            <p key={warning} className="worktree-warning">
              {warning}
            </p>
          ))}
          <div className="worktree-actions close-tab-actions">
            <button className="link-button" ref={keepRef} onClick={onClose}>
              {t('tabs.closing.keep')}
            </button>
            {scheduledCount > 0 ? (
              <>
                <button className="link-button" onClick={() => onConfirm(false)}>
                  {t('scheduled.close.cancel', { count: scheduledCount })}
                </button>
                <button className="primary-button" onClick={() => onConfirm(true)}>
                  {t('scheduled.close.keep', { count: scheduledCount })}
                </button>
              </>
            ) : (
              <button className="primary-button" onClick={() => onConfirm(false)}>
                {warnings.length > 0 ? t('tabs.closing.confirm') : t('common.close')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
