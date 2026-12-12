/**
 * Volver atras en Codex, manejado por la app (hito 64, §10.26).
 *
 * Medido con la 0.172 (`docs/herramientas/codex-rewind/`, con las pantallas en
 * `capturas/`):
 *
 * ```
 * › Ask Codex to do anything
 *   GPT-6-Luna default fast · D:\proyecto
 *   esc again to edit previous message            despues de un Esc
 * ```
 * ```
 * › primero                                       (en inverso: el elegido)
 * • ok: primero
 * › Ask Codex to do anything
 *   GPT-6-Luna default fast · D:\proyecto
 *   Browsing transcript · ↑↓/jk scroll · ←→/hl prompts · ctrl+t details · ↵ rewind · esc back
 * ```
 *
 *  - `Esc` con la caja vacia y el agente libre cambia el pie por "esc again to
 *    edit previous message", y se queda asi.
 *  - Otro `Esc` abre la conversacion con el ultimo mensaje del usuario elegido.
 *    El pie se acorta con el ancho: `Browsing · ↑↓/jk ←→/hl · ↵ rewind · esc`
 *    a 45 columnas.
 *  - **El mensaje elegido solo se distingue por el video inverso**: todas sus
 *    lineas, con `[Image #N]` si tenia imagenes. La marca `›` no va en inverso.
 *  - `←` elige el mensaje anterior y lleva la vista hasta el; en el primero no
 *    cambia nada. Los de antes de un `/compact` tambien se eligen.
 *  - `Enter` vuelve: la vista se cierra, la conversacion queda hasta antes de
 *    ese mensaje (Codex abre una pagina) y el mensaje queda en la caja. Los
 *    archivos no se tocan: Codex no los deshace.
 *  - `Esc` en la vista sale sin cambiar nada.
 *  - La caja se vacia con `Ctrl+U`, que borra hasta el principio de la linea
 *    (2n-1 veces para n lineas) y con la caja vacia no hace nada. **Nunca
 *    `Ctrl+C`**: con la caja vacia arma la salida y el segundo cierra Codex
 *    (paso midiendo).
 *
 * Cada paso se comprueba en la pantalla antes del siguiente, y el mensaje se
 * reconoce por su texto entero (`promptKey`), nunca por su posicion. Si algo no
 * coincide antes de `Enter`, se sale de la vista con `Esc` sin elegir nada.
 * Puro salvo `io`: lo prueba `check-prompt-editing.mjs` con las pantallas
 * medidas.
 */

import { asRecord } from '@agent-workbench/shared';
import type { RewindDriver, RewindFailure, RewindIo, RewindOutcome, RewindRequest } from '../adapter.js';
import { parseJsonlLine } from '../../jsonl-reader.js';
import { promptKey } from '../../rewind-target.js';
import { findReadableRollout } from './find-rollout.js';
import { codexMenuOpen } from './menu-screen.js';
import { readRolloutLine } from './rollout-image.js';
import { readUserMessageEvent, stripImageLabels } from './rollout-lines.js';

const ESC = '\x1b';
const LEFT = '\x1b[D';
const ENTER = '\r';
/** Borra hasta el principio de la linea de la caja; con la caja vacia no hace nada (medido). */
const CLEAR_LINE = '\x15';

/** Tope de `Ctrl+U`: dos por linea de un mensaje muy largo. */
const MAX_CLEAR_PRESSES = 1_000;

const COMPOSER = /^\s*›(?:\s|$)/;
const MENU_OPTION = /^\s*›\s+\d+\.\s/;
const SHORTCUTS_FOOTER = /^\s*(?:← for agents · \? for shortcuts|\? for shortcuts)\s*$/;
const LOCATION_FOOTER = /^\s*\S.*\s·\s(?:[A-Za-z]:[\\/]|\/|~(?:[\\/]|$))/;
const ESC_AGAIN = /^\s*esc again to edit previous message\s*$/;
const BROWSING = /^\s*Browsing\b.*↵ rewind/;
const EMPTY_PROMPT = /^Ask Codex to do anything[.!…]*$/i;
const BUSY = /esc to interrupt|Working \(|Waiting for startup|esc cancel/;

/** En que esta la pantalla de Codex, para volver atras. */
export interface CodexRewindScreen {
  /**
   * `normal`: la caja con su pie. `hint`: el aviso de un primer Esc. `browsing`:
   * la conversacion para elegir. `other`: un menu, el agente trabajando o algo
   * que no se reconoce.
   */
  mode: 'normal' | 'hint' | 'browsing' | 'other';
  /** Lo escrito en la caja; '' vacia; null si no se encuentra. */
  box: string | null;
  /**
   * La caja tal cual, con su fila y sus lineas en blanco: cambia con cada
   * `Ctrl+U`, tambien el que borra un salto de linea y deja el mismo texto.
   */
  boxKey: string;
  /** El mensaje elegido, lo que esta en inverso, linea por linea; null si no hay. */
  selected: string | null;
  /**
   * true si el elegido llega hasta el final de la conversacion visible: puede
   * ser mas alto que la vista, y verse solo su principio.
   */
  cut: boolean;
  /** Lo que esta en inverso, con su fila: cambia en cuanto se mueve la eleccion. */
  inverseKey: string;
}

/** El texto de la caja: la ultima marca `›` y lo que sigue hasta el pie, sin la marca ni la sangria. */
function boxOf(lines: readonly string[]): { text: string; row: number; key: string } | null {
  let marker = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index] ?? '';
    if (COMPOSER.test(line) && !MENU_OPTION.test(line)) {
      marker = index;
      break;
    }
  }
  if (marker < 0) return null;
  const body: string[] = [];
  for (let index = marker; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (index > marker && (LOCATION_FOOTER.test(line) || SHORTCUTS_FOOTER.test(line) || ESC_AGAIN.test(line) || BROWSING.test(line))) break;
    body.push(index === marker ? line.replace(/^\s*›\s?/, '') : line.replace(/^ {2}/, ''));
  }
  const text = body.join('\n').trim();
  return { text: EMPTY_PROMPT.test(text) ? '' : text, row: marker, key: `${marker}:${body.map((line) => line.trimEnd()).join('\n')}` };
}

/** Lee la pantalla de Codex: las lineas y, de la misma lectura, lo que esta en inverso. */
export function readCodexRewindScreen(lines: readonly string[], inverse: readonly string[]): CodexRewindScreen {
  const filled = lines.map((line, row) => ({ line, row })).filter(({ line }) => line.trim().length > 0);
  const last = filled.at(-1)?.line ?? '';
  const tail = filled.slice(-8).map(({ line }) => line);
  const box = boxOf(lines);
  const inverseKey = inverse.map((text, row) => (text.trim().length > 0 ? `${row}:${text.trim()}` : '')).filter(Boolean).join('\n');

  let mode: CodexRewindScreen['mode'];
  if (BROWSING.test(last)) mode = 'browsing';
  else if (ESC_AGAIN.test(last)) mode = 'hint';
  else if (tail.some((line) => BUSY.test(line)) || codexMenuOpen(lines)) mode = 'other';
  else if (box !== null && (SHORTCUTS_FOOTER.test(last) || LOCATION_FOOTER.test(last) || filled.slice(-4).some(({ line }) => LOCATION_FOOTER.test(line)))) mode = 'normal';
  else mode = 'other';

  let selected: string | null = null;
  let cut = false;
  if (mode === 'browsing') {
    const rows = inverse.map((text, row) => ({ text: text.trim(), row })).filter(({ text }) => text.length > 0);
    const first = rows[0];
    if (first !== undefined) {
      // El primer grupo de filas seguidas: el mensaje elegido.
      const block = [first];
      for (const next of rows.slice(1)) {
        if (next.row !== (block.at(-1)?.row ?? 0) + 1) break;
        block.push(next);
      }
      selected = block.map(({ text }) => text).join('\n');
      const end = block.at(-1)?.row ?? first.row;
      const boxRow = box?.row ?? lines.length;
      cut = lines.slice(end + 1, boxRow).every((line) => line.trim().length === 0);
    }
  }
  return { mode, box: box?.text ?? null, boxKey: box?.key ?? '', selected, cut, inverseKey };
}

/**
 * true si el mensaje elegido es el que se busca. Por su texto entero, sin
 * espacios ni marcas de imagen (`promptKey`): Codex lo dibuja entero, partido
 * donde cabe. Si el hilo lo tenia recortado, alcanza con que empiece igual.
 * Si el elegido es mas alto que la vista y se ve solo su principio, ese
 * principio tiene que ser de este mensaje y de ningun otro desde aca: si no,
 * no se sabe cual es, y no se elige.
 */
export function selectedMatches(selected: string, cut: boolean, request: RewindRequest): boolean {
  const shown = promptKey(selected);
  if (shown.length === 0) return false;
  const wanted = promptKey(request.text ?? request.firstLine);
  if (wanted.length === 0) return false;
  if (shown === wanted) return true;
  if (request.textTruncated === true && shown.startsWith(wanted)) return true;
  if (!cut || request.text === undefined || !wanted.startsWith(shown)) return false;
  const keys = request.promptKeysFromHere;
  return keys !== undefined && keys.filter((key) => key.startsWith(shown)).length === 1;
}

export interface CodexRewindTiming {
  /** Entre los dos Esc. */
  keyGapMs: number;
  /** Cuanto se espera a que la pantalla cambie despues de una tecla. */
  stepTimeoutMs: number;
  /** Cada cuanto se mira la pantalla. */
  pollMs: number;
}

const DEFAULT_TIMING: CodexRewindTiming = { keyGapMs: 150, stepTimeoutMs: 3_000, pollMs: 50 };

interface Seen {
  screen: CodexRewindScreen;
  ok: boolean;
}

/**
 * Espera una pantalla que cumpla y que este quieta: la misma en dos lecturas
 * seguidas, como el menu de Claude Code. La ultima leida si no llego a tiempo.
 */
async function waitForScreen(
  io: RewindIo,
  timing: CodexRewindTiming,
  accept: (screen: CodexRewindScreen) => boolean,
): Promise<Seen> {
  const deadline = io.now() + timing.stepTimeoutMs;
  let candidate: string | null = null;
  for (;;) {
    const read = await io.screenWithInverse?.();
    const screen = readCodexRewindScreen(read?.lines ?? [], read?.inverse ?? []);
    const key = `${screen.mode}\n${screen.inverseKey}\n${screen.boxKey}`;
    if (accept(screen)) {
      if (candidate === key) return { screen, ok: true };
      candidate = key;
    } else {
      candidate = null;
    }
    if (io.now() >= deadline) return { screen, ok: false };
    await io.wait(timing.pollMs);
  }
}

/** Sale de la conversacion sin elegir nada, si esta abierta. */
async function leave(io: RewindIo, timing: CodexRewindTiming, reason: RewindFailure): Promise<RewindOutcome> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const read = await io.screenWithInverse?.();
    if (readCodexRewindScreen(read?.lines ?? [], read?.inverse ?? []).mode !== 'browsing') break;
    if (!io.write(ESC)) break;
    await waitForScreen(io, timing, (screen) => screen.mode !== 'browsing');
  }
  return { kind: 'failed', reason };
}

const GONE: RewindOutcome = { kind: 'failed', reason: 'gone' };

/** Vacia la caja de a una linea, mirando que cambie cada vez. true si quedo vacia. */
async function clearBox(io: RewindIo, timing: CodexRewindTiming): Promise<boolean> {
  for (let press = 0; press < MAX_CLEAR_PRESSES; press += 1) {
    const now = await waitForScreen(io, timing, (screen) => screen.mode === 'normal' && screen.box !== null);
    if (!now.ok || now.screen.box === null) return false;
    if (now.screen.box.length === 0) return true;
    const before = now.screen.boxKey;
    if (!io.write(CLEAR_LINE)) return false;
    const changed = await waitForScreen(io, timing, (screen) => screen.boxKey !== before);
    if (!changed.ok) return false;
  }
  return false;
}

export async function runCodexRewind(
  io: RewindIo,
  request: RewindRequest,
  timing: CodexRewindTiming = DEFAULT_TIMING,
): Promise<RewindOutcome> {
  if (io.screenWithInverse === undefined) return { kind: 'failed', reason: 'menu-not-open' };

  /*
    0. La caja vacia y el agente libre: si no, Esc haria otra cosa. Puede estar
    ya el aviso de un Esc de antes (el de Detener, con "Editar"): ahi alcanza
    con uno.
  */
  const idle = (screen: CodexRewindScreen): boolean => (screen.mode === 'normal' || screen.mode === 'hint') && screen.box === '';
  const start = await waitForScreen(io, timing, idle);
  if (!start.ok) return { kind: 'failed', reason: 'menu-not-open' };

  /*
    1 y 2. Esc: el aviso; Esc: la conversacion, con el ultimo mensaje elegido.
    Cada tecla espera lo que tiene que venir. Si el aviso se fue justo antes de
    la segunda, vuelve a estar la caja, y otra tecla lo trae: tres como mucho.
  */
  let screen = start.screen;
  let current: Seen | null = null;
  for (let presses = 0; current === null; presses += 1) {
    if (presses >= 3 || !idle(screen)) return leave(io, timing, 'menu-not-open');
    const from = screen.mode;
    if (from === 'hint' && presses > 0) await io.wait(timing.keyGapMs);
    if (!io.write(ESC)) return GONE;
    const next = await waitForScreen(
      io,
      timing,
      (seen) => (seen.mode === 'browsing' && seen.selected !== null) || (from === 'normal' && seen.mode === 'hint'),
    );
    if (next.ok && next.screen.mode === 'browsing') current = next;
    else if (next.ok || next.screen.mode === 'normal' || next.screen.mode === 'hint') screen = next.screen;
    else return leave(io, timing, 'menu-not-open');
  }

  // 3. Hasta el mensaje, desde el ultimo y mirando cada uno: cuenta el texto, no la posicion.
  const occurrence = Math.max(1, request.textOccurrence ?? request.occurrence);
  let matches = 0;
  for (let step = 0; ; step += 1) {
    const shown = current.screen;
    if (shown.selected !== null && selectedMatches(shown.selected, shown.cut, request)) {
      matches += 1;
      if (matches >= occurrence) break;
    }
    if (step >= request.maxSteps) return leave(io, timing, 'message-not-found');
    const before = shown.inverseKey;
    if (!io.write(LEFT)) return GONE;
    current = await waitForScreen(
      io,
      timing,
      (screen) => screen.mode === 'browsing' && screen.selected !== null && screen.inverseKey !== before,
    );
    // Nada se movio: se llego al primero sin encontrarlo.
    if (!current.ok) return leave(io, timing, 'message-not-found');
  }

  // 4. Enter: vuelve. Desde aca Codex ya lo hizo: lo que sigue no se deshace.
  if (!io.write(ENTER)) return GONE;
  const done = await waitForScreen(io, timing, (screen) => screen.mode === 'normal' && (screen.box ?? '').length > 0);
  if (!done.ok) {
    // La conversacion sigue abierta: no volvio. Se sale sin elegir.
    if (done.screen.mode === 'browsing') return leave(io, timing, 'not-confirmed');
    return { kind: 'failed', reason: 'not-confirmed' };
  }

  // 5. El mensaje quedo en la caja, que estaba vacia: se vacia.
  const editorCleared = await clearBox(io, timing);
  return { kind: 'done', codeRestored: false, editorCleared };
}

/**
 * El texto entero de un mensaje del usuario, leido del rollout: para el cuadro,
 * cuando el hilo lo tiene recortado. El id es `line-<n>`, la linea del
 * `user_message` en la conversacion entera, que se lee desde la pagina mas
 * nueva como la lee el seguidor. Sin las marcas de sus imagenes, como el hilo.
 */
export async function readCodexPromptText(sessionId: string, eventId: string): Promise<string | null> {
  const match = /^line-(\d+)$/.exec(eventId);
  if (match === null) return null;
  const lineNumber = Number(match[1]);
  const filePath = await findReadableRollout(sessionId);
  if (filePath === null) return null;
  const raw = await readRolloutLine(filePath, lineNumber);
  const record = raw === null ? null : parseJsonlLine(raw.trim());
  const message = record === null ? null : readUserMessageEvent(record['payload']);
  if (message === null) return null;
  // Las imagenes van en el `message/user` de la linea de antes.
  const before = lineNumber > 1 ? await readRolloutLine(filePath, lineNumber - 1) : null;
  const content = before === null ? null : asRecord(asRecord(parseJsonlLine(before.trim()))?.['payload'])?.['content'];
  const images = Array.isArray(content) ? content.filter((item) => asRecord(item)?.['type'] === 'input_image').length : 0;
  return stripImageLabels(message.message, images);
}

export function createCodexRewind(timing: CodexRewindTiming = DEFAULT_TIMING): RewindDriver {
  return {
    run: (io, request) => runCodexRewind(io, request, timing),
    fullText: (target, eventId) => readCodexPromptText(target.sessionId, eventId),
  };
}
