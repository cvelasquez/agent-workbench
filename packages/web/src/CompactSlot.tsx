/**
 * El lugar de la palabra del medidor de contexto, que comparte con "Compactar"
 * (30-11-2026, pedido del usuario, §6.37).
 *
 * Los dos ocupan la misma celda, del ancho del más ancho, así que cambiar uno
 * por otro no mueve nada de la fila. Antes el botón iba después del número y la
 * fila tenía que hacerle sitio: en una columna angosta no lo había, y se pintaba
 * encima de la de al lado.
 *
 * Cuál se ve lo decide `styles.css` (`meter-slot`): con el mouse encima del
 * medidor, o con el foco, el botón; si además se ofrece (`offered`), alternan
 * despacio. El turno lo lleva un temporizador y no una animación infinita del
 * CSS, por dos motivos. Entre turno y turno no gasta nada, y el contexto puede
 * pasar horas por encima del umbral. Y el cambio queda en manos de las
 * transiciones, que son las que no aceptan el clic en un botón que acaba de
 * aparecer debajo del mouse: con una animación en curso el navegador no las
 * aplica, y el clic que llegaba con el mouse compactaba (medido).
 */

import { useEffect, useState, type ReactNode } from 'react';
import { t } from './i18n/index.js';

/** El boton "Compactar": que comando manda, y por que esta apagado si lo esta. */
export interface CompactAction {
  /** El comando de la CLI, para el titulo (`/compact`). */
  command: string;
  /** Por que no se puede ahora, o null si se puede. */
  blockedReason: string | null;
  onCompact: () => void;
}

/** Lo que dura cada turno, de la palabra o del botón: lento, para que no moleste (pedido del usuario). */
export const COMPACT_TURN_MS = 5_000;

interface CompactSlotProps {
  /** La palabra del medidor. */
  word: ReactNode;
  action: CompactAction;
  /** Se ofrece solo: el umbral pasado, y se puede compactar. */
  offered: boolean;
}

export function CompactSlot({ word, action, offered }: CompactSlotProps): JSX.Element {
  const [buttonTurn, setButtonTurn] = useState(false);

  // Empieza siempre por la palabra: el botón no aparece de golpe al pasar el umbral.
  useEffect(() => {
    setButtonTurn(false);
    if (!offered) return;
    const timer = window.setInterval(() => setButtonTurn((current) => !current), COMPACT_TURN_MS);
    return () => window.clearInterval(timer);
  }, [offered]);

  return (
    <span className={`meter-slot${offered ? ' meter-slot-offered' : ''}${offered && buttonTurn ? ' meter-slot-turn' : ''}`}>
      {word}
      <button
        className="icon-button meter-compact-button"
        onClick={action.onCompact}
        disabled={action.blockedReason !== null}
        title={action.blockedReason ?? t('meter.compactTitle', { command: action.command })}
      >
        {t('meter.compact')}
      </button>
    </span>
  );
}
