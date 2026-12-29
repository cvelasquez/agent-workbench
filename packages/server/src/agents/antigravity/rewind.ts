/**
 * Volver atras en Antigravity CLI, manejado por la app (§12.25).
 *
 * Medido el 28-12-2026 con la 1.6.4 usando `gemini-helium-low`:
 *
 * ```
 * ──────────────────────────────────────────────────────────────────────────────
 * >
 * ──────────────────────────────────────────────────────────────────────────────
 * Rewind Conversation (chat only)
 * Workspace and artifact files are left untouched.
 *
 *   no hagas nada, responde exactamente UNO
 *     (just now)
 *
 * > Crea el archivo nota.txt en este directorio con el contenido hola. No hagas n...
 *     (just now) · 1 file changed +1 -0
 *
 *   (current)
 *
 * Keyboard: ↑/↓ Navigate  enter Select  esc Cancel
 * ```
 *
 *  - `Esc Esc` con la caja vacia y el agente libre abre el panel `Rewind
 *    Conversation` debajo de la caja (sin cambios de archivos, sin "(chat only)").
 *  - Arranca en `> (current)`. Cada flecha arriba marca el mensaje anterior del
 *    usuario; un mensaje largo se corta con `...`.
 *  - `Enter` vuelve de inmediato, sin submenu de confirmacion: cierra el panel,
 *    **deja intactos los archivos del workspace** (`rewindKeepsFiles: true`) y
 *    coloca el mensaje elegido en la caja `>` de la CLI.
 *  - La caja se vacia con `Ctrl+U` `Ctrl+K` (`CLEAR_LINE`, igual que al editar
 *    la cola en `queue-edit.ts`).
 *  - En el disco, `transcript_full.jsonl` no se toca hasta el mensaje siguiente;
 *    cuando llega, la CLI agrega un `USER_INPUT` nuevo con el `step_index` al que
 *    volvio (`transcript-mapper.ts` oculta los pasos viejos >= ese indice).
 *
 * Cada paso se comprueba en la pantalla antes del siguiente. Ante cualquier duda
 * se cierra el panel con `Esc` sin elegir nada.
 */

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { RewindDriver, RewindFailure, RewindIo, RewindOutcome, RewindRequest } from '../adapter.js';
import { parseJsonlLine } from '../../jsonl-reader.js';
import { transcriptPaths } from './paths.js';
import { CLEAR_LINE, readAntigravityQueueScreen } from './queue-edit.js';
import { unwrapUserInput, withoutPastedImageLines } from './transcript-mapper.js';

const ESC = '\x1b';
const UP = '\x1b[A';
const ENTER = '\r';
const CLEAR_ROUNDS = 6;

const TITLE = /^Rewind Conversation(?:\s+\(chat only\))?$/;
const FOOTER = /^Keyboard:\s*↑\/↓/;
const RULE = /^─{8,}$/;

export type AntigravityRewindScreen =
  | { kind: 'none' }
  | {
      kind: 'list';
      /** La primera linea del mensaje marcado, o null si esta en `(current)`. */
      selected: string | null;
      /** Todo el bloque del panel, para saber cuando cambio la seleccion. */
      block: string;
    };

/** Lee la pantalla de Antigravity CLI buscando el panel de rewind debajo de la caja. */
export function readAntigravityRewindScreen(lines: readonly string[]): AntigravityRewindScreen {
  let titleIndex = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (TITLE.test((lines[i] ?? '').trim())) {
      titleIndex = i;
      break;
    }
  }
  if (titleIndex === -1) return { kind: 'none' };

  const block: string[] = [];
  let selected: string | null | undefined;
  let sawFooter = false;
  for (const raw of lines.slice(titleIndex + 1)) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    if (FOOTER.test(trimmed)) {
      sawFooter = true;
      break;
    }
    if (RULE.test(trimmed)) break;
    block.push(trimmed);
    if (selected === undefined && /^>\s+/.test(trimmed)) {
      const text = trimmed.replace(/^>\s+/, '').trim();
      selected = text === '(current)' ? null : text;
    }
  }
  if (!sawFooter || selected === undefined) return { kind: 'none' };
  return { kind: 'list', selected, block: block.join('\n') };
}

/** true si el titulo del panel sigue visible debajo de la ultima raya. */
function menuIsOpen(lines: readonly string[]): boolean {
  let title = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (TITLE.test((lines[i] ?? '').trim())) {
      title = i;
      break;
    }
  }
  return title !== -1 && !lines.slice(title + 1).some((line) => RULE.test(line.trim()));
}

function comparable(text: string): string {
  return withoutPastedImageLines(text).replace(/\s+/g, ' ').trim();
}

/**
 * true si lo que muestra el panel coincide con la primera linea del mensaje.
 * Antigravity corta las lineas largas con `...` (o `…`).
 */
export function shownMatches(shown: string, firstLine: string): boolean {
  const cut = /(?:\.\.\.|…)\s*$/.test(shown);
  const visible = comparable(shown.replace(/(?:\.\.\.|…)\s*$/, ''));
  const wanted = comparable(firstLine);
  if (visible.length === 0 || wanted.length === 0) return false;
  return cut ? wanted.startsWith(visible) : wanted === visible;
}

export interface AntigravityRewindTiming {
  keyGapMs: number;
  stepTimeoutMs: number;
  pollMs: number;
}

const DEFAULT_TIMING: AntigravityRewindTiming = { keyGapMs: 180, stepTimeoutMs: 3_000, pollMs: 50 };

async function waitForScreen(
  io: RewindIo,
  timing: AntigravityRewindTiming,
  accept: (screen: AntigravityRewindScreen, lines: readonly string[]) => boolean,
): Promise<{ screen: AntigravityRewindScreen; lines: readonly string[]; ok: boolean }> {
  const deadline = io.now() + timing.stepTimeoutMs;
  let candidate: string | null = null;
  for (;;) {
    const lines = await io.screen();
    const screen = readAntigravityRewindScreen(lines);
    const box = screen.kind === 'none' ? readAntigravityQueueScreen(lines) : null;
    const key = screen.kind === 'list' ? screen.block : (box?.editor.join('\n') ?? '');
    if (accept(screen, lines)) {
      if (candidate === key) return { screen, lines, ok: true };
      candidate = key;
    } else {
      candidate = null;
    }
    if (io.now() >= deadline) return { screen, lines, ok: false };
    await io.wait(timing.pollMs);
  }
}

async function closeMenu(io: RewindIo, timing: AntigravityRewindTiming): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (!menuIsOpen(await io.screen())) return;
    if (!io.write(ESC)) return;
    await waitForScreen(io, timing, (_screen, lines) => !menuIsOpen(lines));
  }
}

async function fail(io: RewindIo, timing: AntigravityRewindTiming, reason: RewindFailure): Promise<RewindOutcome> {
  await closeMenu(io, timing);
  return { kind: 'failed', reason };
}

export async function runAntigravityRewind(
  io: RewindIo,
  request: RewindRequest,
  timing: AntigravityRewindTiming = DEFAULT_TIMING,
): Promise<RewindOutcome> {
  // 1. Abrir el panel con Esc Esc.
  if (!io.write(ESC)) return { kind: 'failed', reason: 'gone' };
  await io.wait(timing.keyGapMs);
  if (!io.write(ESC)) return { kind: 'failed', reason: 'gone' };
  let current = await waitForScreen(io, timing, (screen) => screen.kind === 'list');
  if (!current.ok) return fail(io, timing, 'menu-not-open');

  // 2. Subir paso a paso comprobando el texto del mensaje seleccionado.
  let matches = 0;
  for (let step = 0; ; step += 1) {
    if (step >= request.maxSteps) return fail(io, timing, 'message-not-found');
    const before = current.screen.kind === 'list' ? current.screen.block : '';
    if (!io.write(UP)) return { kind: 'failed', reason: 'gone' };
    current = await waitForScreen(io, timing, (screen) => screen.kind === 'list' && screen.block !== before);
    if (!current.ok || current.screen.kind !== 'list') return fail(io, timing, 'message-not-found');
    const selected = current.screen.selected;
    if (selected !== null && shownMatches(selected, request.firstLine)) {
      matches += 1;
      if (matches >= request.occurrence) break;
    }
  }

  // 3. Enter ejecuta el rewind de inmediato (solo conversacion: archivos intactos).
  if (!io.write(ENTER)) return { kind: 'failed', reason: 'gone' };
  const closed = await waitForScreen(io, timing, (screen, lines) => screen.kind === 'none' && !menuIsOpen(lines));
  if (!closed.ok) return fail(io, timing, 'not-confirmed');

  // 4. El mensaje queda en la caja `>` de la CLI: se vacia con Ctrl+U Ctrl+K.
  let editorCleared = false;
  const holding = await waitForScreen(io, timing, (_screen, lines) => {
    const box = readAntigravityQueueScreen(lines);
    return box !== null && box.editor.length > 0;
  });
  if (holding.ok) {
    for (let round = 0; round < CLEAR_ROUNDS && !editorCleared; round += 1) {
      const box = readAntigravityQueueScreen(await io.screen());
      if (box === null) break;
      if (box.editor.length === 0) {
        editorCleared = true;
        break;
      }
      if (!io.write(CLEAR_LINE.repeat(box.editor.length * 2 + 2))) break;
      const cleared = await waitForScreen(io, timing, (_screen, lines) => {
        const after = readAntigravityQueueScreen(lines);
        return after !== null && after.editor.length === 0;
      });
      editorCleared = cleared.ok;
    }
  }

  return { kind: 'done', codeRestored: false, editorCleared };
}

/**
 * Lee del transcript el texto completo de un mensaje del usuario (`s<n>`).
 * Si hubo un rewind previo sobre ese `step_index`, gana la ultima aparicion.
 */
export async function readAntigravityPromptText(sessionId: string, eventId: string): Promise<string | null> {
  const match = /^s(\d+)$/.exec(eventId);
  if (match === null) return null;
  const wantedStep = Number(match[1]);
  const paths = transcriptPaths(sessionId);
  if (paths === null) return null;

  let file: string | null = null;
  for (const candidate of [paths.full, paths.compact]) {
    try {
      await stat(candidate);
      file = candidate;
      break;
    } catch {
      // Siguiente candidato.
    }
  }
  if (file === null) return null;

  const stream = createReadStream(file, { encoding: 'utf8' });
  const failed = new Promise<null>((resolve) => stream.once('error', () => resolve(null)));
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  const found = (async (): Promise<string | null> => {
    let lastText: string | null = null;
    try {
      for await (const line of lines) {
        if (!line.includes('USER_INPUT')) continue;
        const record = parseJsonlLine(line.trim());
        if (
          record === null ||
          record['step_index'] !== wantedStep ||
          record['type'] !== 'USER_INPUT' ||
          record['source'] !== 'USER_EXPLICIT'
        ) {
          continue;
        }
        const content = typeof record['content'] === 'string' ? record['content'] : '';
        const { text } = unwrapUserInput(content);
        const clean = withoutPastedImageLines(text).trim();
        if (clean.length > 0) lastText = clean;
      }
    } catch {
      return null;
    }
    return lastText;
  })();
  try {
    return await Promise.race([found, failed]);
  } finally {
    lines.close();
    stream.destroy();
  }
}

export function createAntigravityRewind(timing: AntigravityRewindTiming = DEFAULT_TIMING): RewindDriver {
  return {
    run: (io, request) => runAntigravityRewind(io, request, timing),
    fullText: (target, eventId) => readAntigravityPromptText(target.sessionId, eventId),
  };
}
