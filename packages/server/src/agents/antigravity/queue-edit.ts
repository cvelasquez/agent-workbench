/**
 * Sacar la cola de Antigravity para editarla en el cuadro (§6.35.1, §12.13).
 *
 * Medido con la 1.4.4 (`a16` y `a17`), con el agente escribiendo un poema y dos
 * mensajes en cola:
 *
 * ```
 * ▸ Mensaje B en cola (alt+m to send immediately)
 * ───────────────────────────────────
 * >                                     el editor, vacio
 * ───────────────────────────────────
 *   Press up to edit queued messages  accept-edits · …
 * ```
 *
 *  - **La flecha arriba** devuelve todo al editor (`> Mensaje B en cola`, y en
 *    las lineas de abajo el resto), sin cortar el turno.
 *  - **Ctrl+U y Ctrl+K lo vacian**, sin cortar el turno, como en Claude Code.
 *  - Al terminar el turno no le llego nada al agente: el log no dice
 *    `Auto-flush`, y la respuesta no los menciona.
 *  - **Sin nada en cola, la flecha trae el ultimo mensaje mandado.** La CLI no
 *    deja rastro de la flecha en ningun lado (§12.13): se reconoce la cola por
 *    su primera linea, que es la del primer mensaje que la app le mando. Con un
 *    solo mensaje en cola, el historial y la cola dicen lo mismo: si la CLI lo
 *    entrego justo antes de la flecha, vuelve al cuadro igual.
 *
 * Lo que vuelve al cuadro es lo que la app le mando (`QueueEditContext.queued`).
 * Puro salvo `io`: lo prueba `check-thread-status.mjs` con pantallas medidas.
 */

import type { QueueEditContext, QueueEditDriver, QueueEditOutcome, RewindIo } from '../adapter.js';
import { lettersOf } from '../../app-prompt-queue.js';
import { waitForStableScreen, type ScreenWaitTiming } from '../screen-wait.js';

const UP = '\x1b[A';
/** Ctrl+U y Ctrl+K (medido, a16). Con el editor vacio no hacen nada. */
export const CLEAR_LINE = '\x15\x0b';
const QUEUE_HINT = 'Press up to edit queued messages';
const CLEAR_ROUNDS = 4;

/** Una regla de las de la caja: desde la primera columna. Las de un mensaje mandado son mas cortas. */
const RULE = /^─{8,}$/;
/** La ayuda de la caja vacia: el modo, y que tecla lo cambia. */
const MODE_HELP = /^([A-Z][a-z]+(?:-[a-z]+)*) mode: .*\(shift\+tab to cycle\)$/;
/** La misma en una pantalla angosta, donde la CLI la corta con puntos suspensivos una columna antes del borde. */
const CUT_MODE_HELP = /^(Accept-edits|Auto|Plan) mode: .*\.\.\.$/;
/** La fila de teclas de un panel abierto debajo de la caja (`/model`, `/tasks`, `/context`). */
const PANEL_KEYS = /^\s*(?:Keyboard: |[↑←]\/[↓→] )/;
/** La del menu que completa un comando o un archivo: ahi se sigue escribiendo en la caja. */
const COMPLETION_KEYS = /· tab Complete$/;

/** La caja de Antigravity, tal como se ve en su pantalla. */
export interface AntigravityBox {
  /** Lo escrito en la caja, sin el `>` de la primera linea. La ayuda del modo no es algo escrito. */
  editor: string[];
  /** El modo que nombra esa ayuda, como lo dice la CLI (`Accept-edits`), o null si no se ve. */
  modeHelp: string | null;
  /** true si el pie dice que hay algo en cola. */
  queued: boolean;
  /** Las filas de debajo de la caja: el panel de tareas, si hay, y el pie. */
  below: readonly string[];
  /** El ancho de la pantalla, que es el de las reglas de la caja. */
  width: number;
}

/**
 * La caja de escribir: entre dos reglas del ancho de la pantalla, con un `>` en
 * la primera fila. null si no se ve o no es para escribir: hay un menu abierto, o
 * la CLI arranca. Con un panel abierto por un comando la caja sigue a la vista,
 * vacia, y las teclas son del panel: tampoco es la caja.
 *
 * No son siempre las dos ultimas reglas (§12.21, medido con la 1.6.1): con una
 * tarea en segundo plano va un panel debajo, cerrado por una tercera. Y la regla
 * que separa un mensaje mandado no cuenta: es mas corta que la pantalla. El `>` va
 * en la primera columna: la respuesta del agente, con sus citas, va sangrada.
 */
export function readAntigravityQueueScreen(lines: readonly string[]): AntigravityBox | null {
  const all = lines.flatMap((line, index) => (RULE.test(line) ? [{ index, width: line.length }] : []));
  const width = all.at(-1)?.width;
  if (width === undefined) return null;
  const rules = all.filter((rule) => rule.width === width).map((rule) => rule.index);
  for (let last = rules.length - 1; last > 0; last -= 1) {
    const top = rules[last - 1] as number;
    const bottom = rules[last] as number;
    if (lines[top + 1]?.startsWith('>') !== true) continue;
    const raw = lines.slice(top + 1, bottom).map((line) => line.trim());
    const first = raw[0] ?? '';
    const below = lines.slice(bottom + 1);
    if (below.some((line) => PANEL_KEYS.test(line) && !COMPLETION_KEYS.test(line))) return null;
    const editor = [first.slice(1).trim(), ...raw.slice(1)];
    while (editor.length > 0 && editor.at(-1) === '') editor.pop();
    const modeHelp = editor.length === 1 ? modeHelpOf(editor[0] as string, first.length, width) : null;
    return {
      editor: modeHelp === null ? editor : [],
      modeHelp,
      queued: below.some((line) => line.includes(QUEUE_HINT)),
      below,
      width,
    };
  }
  return null;
}

/** El modo que nombra la ayuda de la caja vacia, entera o cortada en el borde. null si la fila es otra cosa. */
function modeHelpOf(text: string, rowLength: number, width: number): string | null {
  const whole = MODE_HELP.exec(text)?.[1];
  if (whole !== undefined) return whole;
  return rowLength === width - 1 ? (CUT_MODE_HELP.exec(text)?.[1] ?? null) : null;
}

/** Sin espacios: una linea larga se corta donde cae, en medio de una palabra o no. */
function squash(text: string): string {
  return text.replace(/\s+/g, '');
}

/**
 * true si el editor empieza con el primer mensaje de la cola. Por sus letras: una
 * consola de Windows puede haberle quitado los simbolos (§10.11), y tomarlo por
 * ya entregado lo perdia. Uno que no tiene ninguna letra, tal cual.
 */
function holdsQueue(editor: readonly string[], firstQueued: string): boolean {
  const key = lettersOf(firstQueued).length > 0 ? lettersOf : squash;
  const shown = key(editor.join(''));
  const wanted = key(firstQueued).slice(0, 40);
  return wanted.length > 0 && shown.length > 0 && shown.startsWith(wanted.slice(0, shown.length));
}

export async function runAntigravityQueueEdit(
  io: RewindIo,
  context: QueueEditContext,
  timing: ScreenWaitTiming = { timeoutMs: 3_000, pollMs: 50 },
): Promise<QueueEditOutcome> {
  const firstQueued = context.queued[0];
  if (firstQueued === undefined) return { kind: 'failed', reason: 'no-queue-on-screen' };

  // 1. Algo en cola a la vista, y el editor vacio.
  const now = await waitForStableScreen(
    io,
    (lines) => {
      const screen = readAntigravityQueueScreen(lines);
      if (screen === null) return null;
      return screen.editor.length > 0 ? 'busy' : screen.queued ? 'queued' : 'none';
    },
    timing,
  );
  if (now === null || now === 'none') return { kind: 'failed', reason: 'no-queue-on-screen' };
  if (now === 'busy') return { kind: 'failed', reason: 'editor-busy' };

  // 2. La flecha: la cola vuelve al editor.
  if (!io.write(UP)) return { kind: 'failed', reason: 'gone' };
  const restored = await waitForStableScreen(
    io,
    (lines) => {
      const screen = readAntigravityQueueScreen(lines);
      return screen !== null && screen.editor.length > 0 ? screen.editor.join('\n') : null;
    },
    timing,
  );
  if (restored === null) return { kind: 'failed', reason: 'not-restored' };
  const fromQueue = holdsQueue(restored.split('\n'), firstQueued);

  // 3. Se vacia: lo que haya ahi lo trajo la flecha.
  let cleared = false;
  for (let round = 0; round < CLEAR_ROUNDS && !cleared; round += 1) {
    const screen = readAntigravityQueueScreen(await io.screen());
    if (screen === null) break;
    if (screen.editor.length === 0) {
      cleared = true;
      break;
    }
    if (!io.write(CLEAR_LINE.repeat(screen.editor.length * 2 + 2))) break;
    cleared =
      (await waitForStableScreen(
        io,
        (lines) => {
          const after = readAntigravityQueueScreen(lines);
          return after !== null && after.editor.length === 0 ? 'cleared' : null;
        },
        timing,
      )) !== null;
  }
  if (!cleared) return { kind: 'failed', reason: 'not-cleared' };
  if (!fromQueue) return { kind: 'failed', reason: 'delivered' };
  return { kind: 'done', texts: [] };
}

export function createAntigravityQueueEdit(): QueueEditDriver {
  return { run: (io, context) => runAntigravityQueueEdit(io, context) };
}
