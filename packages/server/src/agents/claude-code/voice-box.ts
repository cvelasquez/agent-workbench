/**
 * La caja de Claude Code para el dictado (§5.3.3), tambien cuando el texto no
 * entra entero en lo que la CLI muestra de ella.
 *
 * Medido con la 2.1.335 (03-12-2026, con `medir-caja-larga.mjs`,
 * `medir-paginas.mjs` y `medir-flechas.mjs` de
 * `docs/herramientas/voice-dictation/`):
 *
 *  - **La caja muestra a lo sumo `max(3, filas / 2 - 5)` filas** de la terminal:
 *    17 con 45, 10 con 30, 7 con 24 y 3 con 12. Pasado eso las primeras se
 *    esconden, con la marca, y la regla de arriba dice cuantas:
 *
 *    ```
 *    ─── ↑ 9 more ──────────────      9 filas escondidas por encima
 *      palabra65 palabra66 …          sin marca: su fila es de las escondidas
 *    ─── ↓ 6 more ──────────────      y por debajo, con el cursor subido
 *    ```
 *
 *    El aviso va atenuado: sin lo atenuado la regla queda con un hueco y ya no
 *    se parece a una regla entera.
 *  - **La flecha arriba sube el cursor una fila de pantalla**, y la ventana lo
 *    sigue. En la primera fila del texto trae el historial: ahi no se aprieta
 *    nunca, y eso lo cuida quien la usa (`voice-dictation.ts`).
 *  - Hasta ese dia la caja del dictado se leia desde la ultima linea con la
 *    marca. Con el texto mas largo que la ventana esa linea ya no es de la caja:
 *    es un mensaje anterior del hilo, y lo que sigue hasta la regla tampoco.
 *
 * Puro: lo prueba `check-native-voice.mjs` con las pantallas medidas.
 */

import type { BoxWindow } from '../adapter.js';
import { readClaudeCodeBox } from './queue-edit.js';

const MARKER = '❯';
/** Una regla entera. */
const PLAIN_RULE = /^─{8,}/;
/** Una regla con el aviso de las filas escondidas, con lo atenuado a la vista. */
const MORE_RULE = /^─{3,}\s+([↑↓])\s+(\d+)\s+more\s+─{3,}/;
/** La misma sin lo atenuado: donde iba el aviso queda un hueco. */
const GAP_RULE = /^─{3,}\s{4,}─{3,}/;

interface BoxRule {
  index: number;
  /** Cuantas filas dice que esconde; null si lo dice y no se pudo leer. */
  hidden: number | null;
  arrow: '↑' | '↓' | null;
}

/** Lo atenuado de vuelta en su lugar: cada mitad trae espacios donde va la otra. */
function withFaint(clean: string, faint: string): string {
  const width = Math.max(clean.length, faint.length);
  let text = '';
  for (let x = 0; x < width; x += 1) {
    const plain = clean[x] ?? ' ';
    text += plain !== ' ' ? plain : (faint[x] ?? ' ');
  }
  return text;
}

function ruleOf(clean: string, faint: string): Omit<BoxRule, 'index'> | null {
  const plain = clean.trim();
  if (!plain.startsWith('─')) return null;
  if (PLAIN_RULE.test(plain)) return { hidden: 0, arrow: null };
  const more = MORE_RULE.exec(withFaint(clean, faint).trim());
  if (more !== null) return { hidden: Number(more[2]), arrow: more[1] === '↑' ? '↑' : '↓' };
  return GAP_RULE.test(plain) ? { hidden: null, arrow: null } : null;
}

/** Las dos ultimas reglas de la pantalla: entre ellas esta la caja. */
function boxFrame(clean: readonly string[], faint: readonly string[]): { top: BoxRule; bottom: BoxRule } | null {
  const rules: BoxRule[] = [];
  clean.forEach((line, index) => {
    const rule = ruleOf(line, faint[index] ?? '');
    if (rule !== null) rules.push({ index, ...rule });
  });
  const top = rules.at(-2);
  const bottom = rules.at(-1);
  return top === undefined || bottom === undefined ? null : { top, bottom };
}

/**
 * La caja para el dictado, linea por linea y sin la marca: lo que hay entre las
 * dos ultimas reglas, si arranca con la marca. null si no entra entera (la fila
 * de la marca quedo escondida) o si entre las reglas hay otra cosa. Sin las dos
 * reglas a la vista se lee como siempre.
 */
export function readClaudeCodeVoiceBox(lines: readonly string[]): string[] | null {
  const frame = boxFrame(lines, []);
  if (frame === null) return readClaudeCodeBox(lines);
  if (frame.top.hidden !== 0 || frame.bottom.hidden !== 0) return null;
  const rows = lines.slice(frame.top.index + 1, frame.bottom.index).map((line) => line.trim());
  const first = rows[0];
  if (first === undefined || !first.startsWith(MARKER)) return null;
  rows[0] = first.slice(MARKER.length).trim();
  while (rows.length > 1 && rows.at(-1) === '') rows.pop();
  return rows;
}

/** La caja como ventana de un texto que puede tener mas filas de las que se ven (`NativeVoiceLongBox`). */
export function readClaudeCodeBoxWindow(clean: readonly string[], faint: readonly string[]): BoxWindow | null {
  const frame = boxFrame(clean, faint);
  if (frame === null || frame.top.arrow === '↓' || frame.bottom.arrow === '↑') return null;
  const above = frame.top.hidden;
  const below = frame.bottom.hidden;
  if (above === null || below === null) return null;
  const rows = clean.slice(frame.top.index + 1, frame.bottom.index).map((line) => line.trim());
  const first = rows[0];
  if (first === undefined) return null;
  // Con el principio a la vista la primera fila es la de la marca; con filas escondidas por encima no hay marca.
  if (above === 0) {
    if (!first.startsWith(MARKER)) return null;
    rows[0] = first.slice(MARKER.length).trim();
  }
  return { rows, above, below, top: frame.top.index + 1 };
}
