/**
 * El menu del reloj del cuadro (hito 51, §6.39): programar el envio de lo
 * escrito. Dos atajos (en una hora, manana a las 9) y un dia y una hora
 * elegidos a mano, con los selectores del navegador.
 *
 * Va en `document.body` con un portal; donde se ubica y como se cierra lo lleva
 * `useAnchoredPanel`.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatDayTime } from './i18n/format.js';
import { t, type MessageKey } from './i18n/index.js';
import {
  customDefaults,
  customScheduleAt,
  dateInputBounds,
  quickSchedules,
  scheduleTimeHint,
  type QuickSchedule,
} from './scheduled-ui.js';
import { useAnchoredPanel } from './useAnchoredPanel.js';

const QUICK_LABELS: Readonly<Record<QuickSchedule['id'], MessageKey>> = {
  'in-hour': 'scheduled.menu.inHour',
  'tomorrow-morning': 'scheduled.menu.tomorrow',
};

interface ScheduleMenuProps {
  /** El reloj que lo abrio: de ahi sale la posicion, y ahi vuelve el foco al cerrar con `Escape`. */
  anchor: HTMLElement;
  onPick: (sendAt: number) => void;
  onClose: () => void;
}

export function ScheduleMenu({ anchor, onPick, onClose }: ScheduleMenuProps): JSX.Element {
  // La hora de abrirlo: los atajos no se corren mientras se mira el menu.
  const [openedAt] = useState(() => Date.now());
  const quick = useMemo(() => quickSchedules(openedAt), [openedAt]);
  const bounds = useMemo(() => dateInputBounds(openedAt), [openedAt]);
  const [custom, setCustom] = useState(() => customDefaults(openedAt));
  const customAt = customScheduleAt(custom.date, custom.time);
  // Contra la hora de ahora, no la de abrirlo: si el menu quedo abierto, la hora elegida pudo pasar.
  const hint = scheduleTimeHint(customAt, Date.now());

  const { panelRef, placed, style } = useAnchoredPanel(anchor, onClose);
  const firstRef = useRef<HTMLButtonElement | null>(null);
  const focusedRef = useRef(false);

  // El foco va al primer atajo una sola vez: volver a ubicarlo no se lo saca a un campo.
  useEffect(() => {
    if (!placed || focusedRef.current) return;
    focusedRef.current = true;
    firstRef.current?.focus();
  }, [placed]);

  return createPortal(
    <div ref={panelRef} className="schedule-menu" role="dialog" aria-label={t('scheduled.menu.title')} style={style}>
      <div className="schedule-menu-title">{t('scheduled.menu.title')}</div>
      {quick.map((option, index) => (
        <button
          key={option.id}
          ref={index === 0 ? firstRef : undefined}
          className="schedule-menu-item"
          onClick={() => onPick(option.at)}
        >
          <span className="schedule-menu-label">{t(QUICK_LABELS[option.id])}</span>
          <span className="schedule-menu-when">{formatDayTime(option.at)}</span>
        </button>
      ))}
      <div className="schedule-menu-custom">
        <label className="schedule-menu-field">
          <span>{t('scheduled.menu.day')}</span>
          <input
            type="date"
            value={custom.date}
            min={bounds.min}
            max={bounds.max}
            onChange={(event) => setCustom((current) => ({ ...current, date: event.target.value }))}
          />
        </label>
        <label className="schedule-menu-field">
          <span>{t('scheduled.menu.time')}</span>
          <input
            type="time"
            value={custom.time}
            onChange={(event) => setCustom((current) => ({ ...current, time: event.target.value }))}
          />
        </label>
        <button
          className="primary-button primary-button-small"
          disabled={hint !== null || customAt === null}
          title={hint ?? undefined}
          onClick={() => {
            if (customAt !== null) onPick(customAt);
          }}
        >
          {t('scheduled.menu.schedule')}
        </button>
      </div>
      {hint !== null && <p className="schedule-menu-hint">{hint}</p>}
    </div>,
    document.body,
  );
}
