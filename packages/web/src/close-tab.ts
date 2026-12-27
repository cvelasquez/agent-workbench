/**
 * Cuándo se pregunta antes de cerrar una pestaña, y qué se dice (26-12-2026, §6.8.2).
 *
 * Cerrar una pestaña termina su CLI, y lo que el agente tenía a medias se corta.
 * Al usuario le pasó más de una vez sin querer: con la barra de proyectos abierta
 * las pestañas se achican, y el clic para leer una caía en su ×. Se pregunta en
 * dos casos; en los demás se cierra directo, como siempre:
 *
 *  - **Algo se corta** (`closeTabWarnings`), por cualquier camino: la ×, `Alt+W` y
 *    la lista del teléfono.
 *  - **La × de una pestaña angosta**, trabaje o no: ahí no se alcanza a leer cuál
 *    es ni se sabe si el clic era para cerrarla.
 *
 * Puro, sin React ni DOM: lo prueba `check-tab-trail.mjs`.
 */

import type { ScheduledMessage, TerminalActivity } from '@agent-workbench/shared';
import { t } from './i18n/index.js';
import { scheduledCloseWarning } from './scheduled-ui.js';

/**
 * Con menos de este ancho una pestaña es angosta. La × ocupa de los 22 a los 8 px
 * antes del borde derecho: al mínimo, 44 px, eso es el centro de la pestaña; desde
 * los 80 el centro le queda a 18 px o más, y un clic para abrirla no la toca.
 */
const NARROW_TAB_PX = 80;

export function isNarrowTab(width: number): boolean {
  return width < NARROW_TAB_PX;
}

export interface TabToClose {
  /** `unknown` es una CLI que no dice qué hace: no se avisa de lo que no se sabe. */
  activity: TerminalActivity | undefined;
  /** Los que siguen trabajando con el agente ya libre (§4.15). */
  subagents: number;
  scheduled: readonly ScheduledMessage[];
}

/** Lo que se pierde si se cierra ahora, una línea por cosa. Vacío: nada. */
export function closeTabWarnings({ activity, subagents, scheduled }: TabToClose): string[] {
  const unfinished = activity === 'busy' || activity === 'waiting' || subagents > 0;
  return [unfinished ? t('tabs.closing.unfinished') : null, scheduledCloseWarning(scheduled)].filter(
    (line): line is string => line !== null,
  );
}
