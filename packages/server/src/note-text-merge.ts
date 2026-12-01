/**
 * Juntar dos textos de una nota suelta que cambiaron por separado (§13.16).
 *
 * Es la misma junta que usan las notas de las ramas aparte (§6.38,
 * `worktrees/merge-notes.ts`): por lineas, contra el texto del que salieron los
 * dos, y solo choca lo que los dos cambiaron en las mismas lineas.
 */

import { mergeNote } from './worktrees/merge-notes.js';

/**
 * Los dos textos juntos, o null si chocan. En el mismo lugar va primero lo de
 * `first`: quien junta en dos PCs tiene que pasarlos en el mismo orden en las
 * dos, o cada una armaria un texto distinto.
 */
export function mergeNoteTexts(base: string, first: string, second: string): string | null {
  if (first === second || second === base) return first;
  if (first === base) return second;
  const merged = mergeNote(Buffer.from(base, 'utf8'), Buffer.from(first, 'utf8'), Buffer.from(second, 'utf8'));
  return merged === null ? null : merged.toString('utf8');
}
