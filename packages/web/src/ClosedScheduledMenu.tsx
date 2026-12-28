/**
 * Lo programado en conversaciones con la pestana cerrada (27-12-2026, §6.39).
 *
 * Se abre desde la linea de la barra de proyectos, con todos, y desde el reloj de
 * la fila de una conversacion, con los suyos. Es lo que la burbuja del hilo dice
 * de una abierta: que se va a mandar, cuando, y los dos botones.
 */

import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ScheduledMessage } from '@agent-workbench/shared';
import { t } from './i18n/index.js';
import { scheduledActionable, scheduledStateText } from './scheduled-ui.js';
import { useAnchoredPanel } from './useAnchoredPanel.js';

/** Cada cuanto se redibuja cuanto falta: dice minutos, no segundos. */
const CLOCK_MS = 30_000;

interface ClosedScheduledMenuProps {
  /** El boton que lo abrio. */
  anchor: HTMLElement;
  /** Los que muestra, en orden de hora. Sin ninguno, quien lo monta lo cierra. */
  messages: readonly ScheduledMessage[];
  /** De que conversacion es cada uno. */
  nameOf: (message: ScheduledMessage) => string;
  onCancel: (id: string) => void;
  /** Ausente con los mensajes programados apagados en Ajustes: estan en pausa. */
  onSendNow?: (id: string) => void;
  onClose: () => void;
}

export function ClosedScheduledMenu({ anchor, messages, nameOf, onCancel, onSendNow, onClose }: ClosedScheduledMenuProps): JSX.Element {
  const { panelRef, placed, style, place } = useAnchoredPanel(anchor, onClose);
  // Con uno menos mide otra cosa.
  useLayoutEffect(place, [place, messages.length]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(timer);
  }, []);

  // El foco va al panel y no a un boton: un Enter de mas no manda ni cancela nada.
  useEffect(() => {
    if (placed) panelRef.current?.focus();
  }, [placed, panelRef]);

  const title = t('settings.section.scheduled');
  return createPortal(
    <div ref={panelRef} className="schedule-menu scheduled-closed" role="dialog" aria-label={title} tabIndex={-1} style={style}>
      <div className="schedule-menu-title">{title}</div>
      {messages.map((message) => {
        const failed = message.state === 'failed';
        const actionable = scheduledActionable(message);
        return (
          <article key={message.id} className="scheduled-closed-item">
            <p className="scheduled-closed-name">{nameOf(message)}</p>
            <p className="scheduled-closed-text">{message.text}</p>
            <p className={`scheduled-closed-state${failed ? ' is-failed' : ''}`}>{scheduledStateText(message, now)}</p>
            <div className="scheduled-closed-actions">
              {onSendNow !== undefined && message.state !== 'paused' && (
                <button
                  className="link-button"
                  onClick={() => onSendNow(message.id)}
                  disabled={!actionable}
                  title={t('scheduled.closed.sendNowTitle')}
                >
                  {t('scheduled.thread.sendNow')}
                </button>
              )}
              <button
                className="link-button"
                onClick={() => onCancel(message.id)}
                disabled={!actionable}
                title={t('scheduled.closed.cancelTitle')}
              >
                {t('scheduled.thread.cancel')}
              </button>
            </div>
          </article>
        );
      })}
    </div>,
    document.body,
  );
}
