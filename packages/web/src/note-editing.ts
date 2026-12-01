/**
 * Una nota que cambia mientras la pagina la tiene abierta (§13.16): lo que llego de
 * otra PC, deshacerlo, o dos textos que se juntaron. Puro: lo prueba
 * `check-notes-sync.mjs`.
 */

import type { Note } from '@agent-workbench/shared';

/**
 * Donde queda el cursor cuando el texto cambia sin que nadie lo teclee aca. Sin
 * esto el navegador lo manda al final. Lo que cambio se toma como un solo tramo:
 * antes de el, el cursor no se mueve; despues, se corre con el texto; adentro,
 * queda al final de lo nuevo.
 */
export function caretAfterChange(before: string, after: string, caret: number): number {
  const shortest = Math.min(before.length, after.length);
  let head = 0;
  while (head < shortest && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < shortest - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  if (caret <= head) return caret;
  if (caret >= before.length - tail) return after.length - (before.length - caret);
  return after.length - tail;
}

/** Cuanto se confia en lo tecleado aca antes que en la lista del servidor. */
export const TYPED_HOLD_MS = 2_000;

/** Lo ultimo tecleado en una nota en esta ventana, y el `rev` del texto sobre el que se tecleo. */
export interface TypedNote {
  text: string;
  rev: number;
  at: number;
}

/**
 * La lista del servidor sin pisar lo que se acaba de teclear aca y todavia viaja:
 * el servidor no devuelve cada tecla a quien la escribio, pero una lista por otra
 * nota trae todas, con esta como estaba unas teclas atras. Si el texto se
 * reemplazo (`rev` distinto), gana el del servidor.
 */
export function withTyped(notes: readonly Note[], typed: ReadonlyMap<string, TypedNote>, now: number): Note[] {
  return notes.map((note) => {
    const mine = typed.get(note.noteId);
    return mine !== undefined && now - mine.at < TYPED_HOLD_MS && mine.rev === (note.rev ?? 0) ? { ...note, text: mine.text } : note;
  });
}
