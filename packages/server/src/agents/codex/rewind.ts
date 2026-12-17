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
 *    lineas, con `[Image #N]` si tenia imagenes. La marca `›` no va en inverso,
 *    ni las filas en blanco entre parrafos.
 *  - **Codex lo dibuja como Markdown** (medido el 17-12-2026, hito 67): sin
 *    las marcas de negrita, de codigo ni las de un bloque, con los numeros y las
 *    viñetas de una lista fuera del inverso, una tabla partida en columnas y un
 *    enlace sin su direccion. De "1." o "-" no queda nada en inverso.
 *  - Si el ultimo mensaje es mas alto que la vista, se ve su final. Uno
 *    anterior queda con su principio arriba, pero si ya se veia una parte la
 *    vista no se mueve.
 *  - `←` elige el mensaje anterior y lleva la vista hasta el; en el primero no
 *    cambia nada. Los de antes de un `/compact` tambien se eligen.
 *  - `Enter` vuelve: la vista se cierra, la conversacion queda hasta antes de
 *    ese mensaje (Codex abre una pagina) y el mensaje queda en la caja. Los
 *    archivos no se tocan: Codex no los deshace.
 *  - `Esc` en la vista sale sin cambiar nada.
 *  - La caja crece hasta el 60 % de la pantalla, y asi de alta tapa su pie.
 *  - Se vacia con `Ctrl+U`, que borra hasta el principio de la linea
 *    (2n-1 veces para n lineas) y con la caja vacia no hace nada. **Nunca
 *    `Ctrl+C`**: con la caja vacia arma la salida y el segundo cierra Codex
 *    (paso midiendo).
 *
 * Cada paso se comprueba en la pantalla antes del siguiente, y el mensaje se
 * reconoce por su texto entero (`promptKey`). El que Codex dibujo distinto, o
 * del que se ve solo una parte, por sus palabras y ademas por su lugar en el
 * hilo: nunca por su lugar solo. Si algo no coincide antes de `Enter`, se sale
 * de la vista con `Esc` sin elegir nada.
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

/** Cuantas tandas de `Ctrl+U`, como mucho: alcanza con una, salvo que la caja tenga mas lineas que el mensaje del hilo. */
const MAX_CLEAR_ROUNDS = 20;

const COMPOSER = /^\s*›(?:\s|$)/;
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
  /** El mensaje elegido, lo que esta en inverso, linea por linea; '' si Codex no marco nada ("1."), null sin la vista. */
  selected: string | null;
  /** true si el elegido se ve de punta a punta: su marca `›` arriba, y abajo algo mas de la conversacion. */
  whole: boolean;
  /** La conversacion como se ve y lo que esta en inverso: cambia en cuanto se mueve la eleccion. */
  viewKey: string;
}

/**
 * El texto de la caja: la ultima marca `›` y lo que sigue hasta el pie, sin la
 * marca ni la sangria. Una opcion de un menu lleva la misma marca (`› 1. Yes`),
 * pero con un menu abierto el modo es `other` y la caja no se usa: descartarla
 * aca dejaba sin leer un mensaje que empieza con "1.".
 *
 * `tall`: no tiene pie y ocupa al menos media pantalla. Asi queda con un texto
 * largo: crece hasta el 60 % (medido a 74x40, 45x30 y 120x32), y el cursor
 * puede dejar una fila en blanco al final.
 */
function boxOf(lines: readonly string[]): { text: string; row: number; tall: boolean; key: string } | null {
  let marker = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (COMPOSER.test(lines[index] ?? '')) {
      marker = index;
      break;
    }
  }
  if (marker < 0) return null;
  const body: string[] = [];
  let height = 1;
  let footer = false;
  for (let index = marker; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    footer = index > marker && (LOCATION_FOOTER.test(line) || SHORTCUTS_FOOTER.test(line) || ESC_AGAIN.test(line) || BROWSING.test(line));
    if (footer) break;
    body.push(index === marker ? line.replace(/^\s*›\s?/, '') : line.replace(/^ {2}/, ''));
    if (line.trim().length > 0) height = body.length;
  }
  const text = body.join('\n').trim();
  return {
    text: EMPTY_PROMPT.test(text) ? '' : text,
    row: marker,
    tall: !footer && height * 2 >= lines.length,
    key: `${marker}:${body.map((line) => line.trimEnd()).join('\n')}`,
  };
}

/** Lee la pantalla de Codex: las lineas y, de la misma lectura, lo que esta en inverso. */
export function readCodexRewindScreen(lines: readonly string[], inverse: readonly string[]): CodexRewindScreen {
  const filled = lines.map((line, row) => ({ line, row })).filter(({ line }) => line.trim().length > 0);
  const last = filled.at(-1)?.line ?? '';
  const tail = filled.slice(-8).map(({ line }) => line);
  const box = boxOf(lines);
  // Con la caja asi de alta, lo del final es lo que hay escrito en ella: el estado del agente va encima.
  const status = box?.tall === true ? filled.filter(({ row }) => row < box.row).slice(-8).map(({ line }) => line) : tail;

  let mode: CodexRewindScreen['mode'];
  if (BROWSING.test(last)) mode = 'browsing';
  else if (ESC_AGAIN.test(last)) mode = 'hint';
  else if (status.some((line) => BUSY.test(line)) || codexMenuOpen(lines)) mode = 'other';
  else if (box !== null && (box.tall || SHORTCUTS_FOOTER.test(last) || LOCATION_FOOTER.test(last) || filled.slice(-4).some(({ line }) => LOCATION_FOOTER.test(line)))) mode = 'normal';
  else mode = 'other';

  let selected: string | null = null;
  let whole = false;
  let viewKey = '';
  if (mode === 'browsing') {
    const boxRow = box?.row ?? lines.length;
    // Todo lo que esta en inverso: entre dos parrafos del elegido hay filas en blanco que no lo estan.
    const rows = inverse.slice(0, boxRow).map((text, row) => ({ text: text.trim(), row })).filter(({ text }) => text.length > 0);
    selected = rows.map(({ text }) => text).join('\n');
    const first = rows[0]?.row;
    const end = rows.at(-1)?.row;
    // Debajo, algo con letras: un renglon en blanco de una cita (`>`) puede ser el ultimo que se ve del elegido.
    whole =
      first === undefined || end === undefined ||
      (COMPOSER.test(lines[first] ?? '') && lines.slice(end + 1, boxRow).some((line) => /[\p{L}\p{N}]/u.test(line)));
    viewKey = [...lines.slice(0, boxRow), ...rows.map(({ text, row }) => `${row}:${text}`)].join('\n');
  }
  return { mode, box: box?.text ?? null, boxKey: box?.key ?? '', selected, whole, viewKey };
}

/**
 * Lo que Codex puede no dibujar, o dibujar fuera del inverso: el numero o la
 * viñeta de una lista y su casilla, la cerca de un bloque de codigo con su
 * lenguaje, a donde lleva un enlace, y una entidad de HTML.
 */
const MAYBE_HIDDEN = /^[\s>]*(?:```|~~~).*$|^[\s>]*(?:[-*+]|\d{1,9}[.)])(?:\s+\[[ xX]\])?(?=\s|$)|\]\([^()\s]*(?:\s+"[^"\n]*")?\)|&#?\w+;/gm;

const WORDS = /[\p{L}\p{N}]+/gu;

/**
 * true si `word` es la suma de palabras de `pieces`: la que no entra en su
 * columna, una tabla la parte en renglones, con las otras celdas en medio.
 */
function isSplitInto(word: string, pieces: ReadonlySet<string>): boolean {
  const reached = new Set([0]);
  for (let at = 0; at < word.length; at += 1) {
    if (!reached.has(at)) continue;
    for (const piece of pieces) if (word.startsWith(piece, at)) reached.add(at + piece.length);
  }
  return reached.has(word.length);
}

/**
 * true si casi todas las palabras de `part` estan en `text`: todas, si son
 * pocas letras, y si no, hasta una de cada diez puede faltar, por lo que Codex
 * no dibuje y no se haya medido. Sin espacios, porque corta una palabra larga
 * donde no entra. Con `split`, vale tambien la que esta en pedazos.
 *
 * Deja de mirar en cuanto falta de mas: un mensaje puede tener cien mil letras,
 * y esto corre en cada lectura de la pantalla.
 */
function wordsAreIn(part: string, text: string, split = false): boolean {
  const words = part.match(WORDS) ?? [];
  const there = text.match(WORDS) ?? [];
  const letters = there.join('');
  const pieces = new Set(split ? there : []);
  const total = words.reduce((sum, word) => sum + word.length, 0);
  let spare = total < 40 ? 0 : total / 10;
  for (const word of words) {
    if (letters.includes(word) || (split && word.length <= letters.length && isSplitInto(word, pieces))) continue;
    spare -= word.length;
    if (spare < 0) return false;
  }
  return true;
}

/**
 * Cuanto se parece el elegido a un mensaje del hilo. `same`: es su texto, sin
 * contar espacios ni marcas de imagen (`promptKey`); si el hilo lo tenia
 * recortado, alcanza con que empiece igual. `alike`: Codex lo dibujo distinto
 * o se ve una parte, y lo que se ve es de el. Si se ve entero, tampoco puede
 * faltar nada del mensaje: "hola" no es "hola mundo".
 */
export function likeness(
  screen: Pick<CodexRewindScreen, 'selected' | 'whole'>,
  text: string,
  truncated = false,
): 'same' | 'alike' | 'other' {
  if (screen.selected === null) return 'other';
  const shown = promptKey(screen.selected);
  const wanted = promptKey(text);
  if (shown.length > 0 && (shown === wanted || (truncated && wanted.length > 0 && shown.startsWith(wanted)))) return 'same';
  const drawn = wordsAreIn(screen.selected.replace(/\[Image\s#\d+\]/g, ''), text);
  // Sin ninguna palabra a la vista no hay con que comparar: los simbolos, tal cual.
  const symbols = screen.selected.search(/[\p{L}\p{N}]/u) !== -1 || wanted.includes(shown);
  return drawn && symbols && (!screen.whole || wordsAreIn(text.replace(MAYBE_HIDDEN, ' '), screen.selected, true)) ? 'alike' : 'other';
}

export interface CodexRewindTiming {
  /** Entre los dos Esc. */
  keyGapMs: number;
  /** Cuanto se espera a que la pantalla cambie despues de una tecla. */
  stepTimeoutMs: number;
  /** Cada cuanto se mira la pantalla. */
  pollMs: number;
  /** Cuanto mas se espera si lo elegido no es el mensaje que toca ahi. */
  settleMs: number;
}

const DEFAULT_TIMING: CodexRewindTiming = { keyGapMs: 150, stepTimeoutMs: 3_000, pollMs: 50, settleMs: 1_000 };

interface Seen {
  screen: CodexRewindScreen;
  ok: boolean;
}

async function readScreen(io: RewindIo): Promise<CodexRewindScreen> {
  const read = await io.screenWithInverse?.();
  return readCodexRewindScreen(read?.lines ?? [], read?.inverse ?? []);
}

/**
 * Espera una pantalla que cumpla y que este quieta: la misma en dos lecturas
 * seguidas, como el menu de Claude Code. La ultima leida si no llego a tiempo.
 */
async function waitForScreen(
  io: RewindIo,
  timing: CodexRewindTiming,
  accept: (screen: CodexRewindScreen) => boolean,
  timeoutMs = timing.stepTimeoutMs,
): Promise<Seen> {
  const deadline = io.now() + timeoutMs;
  let candidate: string | null = null;
  for (;;) {
    const screen = await readScreen(io);
    const key = `${screen.mode}\n${screen.viewKey}\n${screen.boxKey}`;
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
    if ((await readScreen(io)).mode !== 'browsing') break;
    if (!io.write(ESC)) break;
    await waitForScreen(io, timing, (screen) => screen.mode !== 'browsing');
  }
  return { kind: 'failed', reason };
}

const GONE: RewindOutcome = { kind: 'failed', reason: 'gone' };

/**
 * Vacia la caja, donde quedo un mensaje de `lines` lineas. true si quedo vacia.
 *
 * Los `Ctrl+U` van juntos, dos por linea (uno borra lo escrito y otro el
 * salto): de a uno y mirando la pantalla, una cita larga tardaba demasiado. Con
 * la caja vacia los que sobran no hacen nada (medido).
 */
async function clearBox(io: RewindIo, timing: CodexRewindTiming, lines: number): Promise<boolean> {
  for (let round = 0; round < MAX_CLEAR_ROUNDS; round += 1) {
    const start = await waitForScreen(io, timing, (screen) => screen.mode === 'normal' && screen.box !== null);
    if (!start.ok) return false;
    if (start.screen.box === '') return true;
    if (!io.write(CLEAR_LINE.repeat(2 * lines - 1))) return false;
    // Codex los toma de a uno: se espera a que quede vacia, o a que deje de cambiar.
    let last = start.screen.boxKey;
    for (let changedAt = io.now(); io.now() - changedAt < timing.stepTimeoutMs; ) {
      await io.wait(timing.pollMs);
      const screen = await readScreen(io);
      if (screen.boxKey !== last) {
        last = screen.boxKey;
        changedAt = io.now();
      }
      if (screen.mode === 'normal' && screen.box === '') break;
    }
    if (last === start.screen.boxKey) return false;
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
      (seen) => seen.mode === 'browsing' || (from === 'normal' && seen.mode === 'hint'),
    );
    if (next.ok && next.screen.mode === 'browsing') current = next;
    else if (next.ok || next.screen.mode === 'normal' || next.screen.mode === 'hint') screen = next.screen;
    else return leave(io, timing, 'menu-not-open');
  }

  /*
    3. Hasta el mensaje, desde el ultimo y mirando cada uno. Su texto tal cual
    alcanza, y los iguales se cuentan desde el final, aunque la lista de Codex
    tenga uno mas o uno menos que el hilo; salvo que ahi el hilo tenga otro que
    Codex dibuja igual ("si" y "**si**"). Si solo se le parece, tiene que estar
    ademas en su lugar.

    Y el lugar no se cuenta a ciegas: con la PC cargada, una lectura puede ser
    un cuadro a medio dibujar, o el del paso anterior que recien termina de
    llegar (medido). Si lo elegido no es lo que el hilo tiene en ese lugar, se
    espera un poco mas a que lo sea.
  */
  const texts = request.textsFromHere ?? [request.firstLine];
  const target = texts[0] ?? request.firstLine;
  const isTarget = (text: string): boolean => promptKey(text) === promptKey(target);
  const repeated = texts.filter(isTarget).length;
  let seen = 0;
  for (let step = 0; ; step += 1) {
    const here = texts[texts.length - 1 - step];
    if (here !== undefined && likeness(current.screen, here) === 'other') {
      const settled = await waitForScreen(
        io,
        timing,
        (screen) => screen.mode === 'browsing' && likeness(screen, here) !== 'other',
        timing.settleMs,
      );
      if (settled.ok) current = settled;
    }
    const shown = current.screen;
    const found = likeness(shown, target, request.textTruncated);
    if (found === 'same') {
      seen += 1;
      if (seen >= repeated && (here === undefined || isTarget(here) || likeness(shown, here) === 'other')) break;
    } else if (found === 'alike' && step === texts.length - 1) {
      break;
    }
    if (step >= request.maxSteps) return leave(io, timing, 'message-not-found');
    const before = shown.viewKey;
    if (!io.write(LEFT)) return GONE;
    current = await waitForScreen(io, timing, (screen) => screen.mode === 'browsing' && screen.viewKey !== before);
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
  const editorCleared = await clearBox(io, timing, target.split('\n').length);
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
