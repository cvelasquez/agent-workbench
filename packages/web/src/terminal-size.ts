/**
 * El ultimo tamano que midio una terminal a la vista, para la que se engancha
 * sin estarlo (03-12-2026, §5.3.3).
 *
 * Una terminal que no se ve no se puede medir: su contenedor no tiene caja. Hasta
 * ese dia se enganchaba con el tamano con el que nace xterm, 80x24, y el servidor
 * se lo aplicaba a la pty. Con la columna de la CLI oculta, una pestana recien
 * abierta (o cualquiera despues de recargar la pagina) quedaba con una CLI de 24
 * filas, cuya caja de escribir muestra 7: un dictado mas largo ya no entraba.
 *
 * Las terminales que comparten lugar en la pantalla miden lo mismo, asi que la
 * que no se ve toma lo ultimo que midio una de su grupo. Se guarda como las demas
 * preferencias de la ventana, para que sirva tambien despues de reiniciar la app.
 * Sin nada guardado, 80x24 como siempre.
 */

import { readStored, writeStored } from './window-prefs.js';

export interface TerminalSize {
  cols: number;
  rows: number;
}

const STORAGE_PREFIX = 'agent-workbench.terminal-size.';
const MIN_COLS = 20;
const MAX_COLS = 500;
const MIN_ROWS = 5;
const MAX_ROWS = 200;

/** Un tamano guardado (`120x40`): dos enteros dentro de lo razonable, o nada. */
export function parseTerminalSize(raw: string): TerminalSize | null {
  const match = /^(\d{1,3})x(\d{1,3})$/.exec(raw.trim());
  if (match === null) return null;
  const cols = Number(match[1]);
  const rows = Number(match[2]);
  return cols >= MIN_COLS && cols <= MAX_COLS && rows >= MIN_ROWS && rows <= MAX_ROWS ? { cols, rows } : null;
}

export function formatTerminalSize(size: TerminalSize): string {
  return `${size.cols}x${size.rows}`;
}

const remembered = new Map<string, TerminalSize>();

/** Una terminal de ese grupo acaba de medirse a la vista. */
export function rememberTerminalSize(group: string, size: TerminalSize): void {
  if (parseTerminalSize(formatTerminalSize(size)) === null) return;
  const known = remembered.get(group);
  if (known !== undefined && known.cols === size.cols && known.rows === size.rows) return;
  remembered.set(group, { cols: size.cols, rows: size.rows });
  writeStored(`${STORAGE_PREFIX}${group}`, formatTerminalSize(size));
}

/** Lo ultimo que midio una terminal de ese grupo, o null si ninguna se midio nunca. */
export function recallTerminalSize(group: string): TerminalSize | null {
  return remembered.get(group) ?? readStored<TerminalSize | null>(`${STORAGE_PREFIX}${group}`, null, parseTerminalSize);
}
