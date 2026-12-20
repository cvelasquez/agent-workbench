/**
 * En que modo de permiso esta Antigravity, leido de su pantalla (§12.21).
 *
 * La tecla del ciclo (`shift+tab`) no se puede contar: desde la 1.4.4 hay un
 * cuarto modo, `auto`, que **entra al ciclo unos 4 segundos despues de abrir la
 * CLI** (medido con la 1.6.1, 3 de 3). La misma cantidad de teclas termina en
 * dos modos distintos segun cuando se aprieten, y "Plan" dejaba la CLI en
 * automatico. Por eso se aprieta de a una mirando donde quedo (`mode-cycle.ts`).
 *
 * Donde lo dice, siempre en la pantalla de 30 a 61 ms despues de la tecla:
 *
 * ```
 * ─────────────────────────────────────────────
 * > Plan mode: research & plan only (shift+tab to cycle)      la ayuda: con la caja vacia, despues de la tecla
 * ─────────────────────────────────────────────
 * ? for shortcuts            plan · Gemini Helium · high      el pie: si entra en el ancho
 * ```
 *
 *  - **En manual no hay palabra**: el pie empieza por el modelo, y la caja vacia
 *    queda sin ayuda.
 *  - **El pie aparece entero o no aparece** en lo que dice del modo: en el
 *    telefono (45 columnas) `accept-edits · Gemini Helium · high` no entra, y
 *    despues de mandar un mensaje tampoco queda la ayuda. Ahi el modo no se ve,
 *    pero la tecla lo vuelve a mostrar.
 *  - **Con un menu abierto no hay caja.** La tecla lo contestaria: en uno de
 *    edicion, "shift+tab to auto-approve file edits". Y en un panel abierto con
 *    un comando hace otra cosa: en `/resume` cambia de solapa.
 *
 * Puro: lo prueba `check-antigravity-events.mjs` con las pantallas medidas.
 */

import type { PermissionMode } from '@agent-workbench/shared';
import type { ModeScreenReading } from '../adapter.js';
import { fromCycleMode } from './mode-names.js';
import { readAntigravityQueueScreen, type AntigravityBox } from './queue-edit.js';

/** Lo que el pie dice a la izquierda. En una pantalla justa es lo unico que hay. */
const FOOTER_LEFT = /^(?:\? for shortcuts|esc to cancel|Press up to edit queued messages)$/;
/** Como escribe la CLI un modo en el pie: en minusculas. El modelo siempre trae una mayuscula. */
const MODE_WORD = /^[a-z][a-z-]*$/;
/** Lo que puede ir en el pie ademas del modo y el modelo. */
const FOOTER_EXTRA = /^(?:\d+ task\(s\)|\/tasks|⚑|alt\+\[|AI:)/;
/** La fila de teclas de un menu o de un panel, arriba del pie. La del dialogo de confianza es igual. */
const MENU_KEYS = /^\s*(?:Keyboard: |[↑←]\/[↓→] |enter (?:Submit|Select|Confirm)|esc (?:Back|Skip|Close|Cancel|Dismiss))/i;
/** Cuantas filas desde abajo se miran: en una pantalla angosta las teclas ocupan hasta tres, y falta el pie. */
const MENU_KEYS_ROWS = 5;

const MANUAL = 'default';

export function readAntigravityMode(lines: readonly string[]): ModeScreenReading {
  const box = readAntigravityQueueScreen(lines);
  if (box === null) {
    const bottom = lines.filter((line) => line.trim() !== '').slice(-MENU_KEYS_ROWS);
    return bottom.some((line) => MENU_KEYS.test(line)) ? { kind: 'menu' } : { kind: 'unknown' };
  }
  const name = modeInFooter(box) ?? box.modeHelp?.toLowerCase() ?? null;
  if (name !== null) return { kind: 'mode', mode: name === MANUAL ? 'default' : modeOf(name), name };
  return { kind: 'hidden', afterKey: box.editor.length === 0 ? 'default' : null };
}

function modeOf(name: string): PermissionMode | null {
  // El estado solo importa cuando falta el nombre, y aca esta.
  return fromCycleMode(name, 'idle');
}

/** El modo que dice el pie, `default` si empieza por el modelo, o null si no se ve. */
function modeInFooter(box: AntigravityBox): string | null {
  const footer = box.below.filter((line) => line.trim() !== '').at(-1) ?? '';
  // La parte de la derecha llega hasta el borde: si la fila es mas corta, no esta.
  if (footer.length < box.width - 2) return null;
  const right = footer.trim().split(/\s{2,}/).at(-1) ?? '';
  if (FOOTER_LEFT.test(right)) return null;
  const first = right.split(' · ')[0] ?? '';
  if (FOOTER_EXTRA.test(first)) return null;
  return MODE_WORD.test(first) ? first : MANUAL;
}
