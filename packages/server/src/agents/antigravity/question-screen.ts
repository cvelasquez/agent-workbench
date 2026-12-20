/**
 * Los permisos y las preguntas de Antigravity CLI, leidos de su pantalla
 * (§5.5.4, §12.21). Medido con la 1.6.1 a 120, 74 y 45 columnas:
 *
 * ```
 * Command                                        el titulo
 * ─────────────────────────────────────────      una regla del ancho de la pantalla
 *
 * Requesting permission for:
 *    git log --oneline                           lo que va a hacer
 *
 * Run this command?                              que pregunta
 * > 1. Yes, run command                          las opciones, con el cursor en `>`
 *   2. Yes, and always allow in this conversation for commands that start
 * with 'git log --oneline'                       lo que no entra sigue en la primera columna
 *   4. No, cancel
 *
 *   ↑/↓ Navigate · tab Amend · …                 las teclas
 * esc to cancel     Gemini Helium · low · ⚑ 1 needs you · alt+[ agents
 * ```
 *
 * Las mismas filas sirven para leer un archivo de afuera (`File access`), crear
 * uno (`Create file`), editarlo (`Pending edit`) y las preguntas del agente
 * (`Question`), que van de a una aunque sean varias, con `Write-in...` al final.
 *
 *  - **El numero elige en el acto**, este donde este el cursor. En una de varias
 *    respuestas marca la casilla, y el Enter la manda.
 *  - **`Write-in...` se abre con su numero**: despues se pega el texto y Enter.
 *  - **Lo que la CLI corta no se completa**: una ruta mas larga que la pantalla
 *    va con `…`, y de un archivo largo, cuantas lineas faltan.
 *  - **Sin el titulo a la vista no hay tarjeta**: un comando mas alto que la
 *    terminal aprobaria algo que no se leyo entero. Se contesta en la solapa CLI.
 *
 * Puro: lo prueba `check-antigravity-events.mjs` con las pantallas medidas.
 */

import type { AnswerSelection, ConversationQuestionItem, ConversationQuestionOption } from '@agent-workbench/shared';
import { sanitizeForPaste } from '../../pty-input.js';
import type { ScreenQuestion, ScreenQuestionReader } from '../adapter.js';
import { readAntigravityQueueScreen } from './queue-edit.js';

const RULE = /^─{8,}$/;
/** Las teclas del menu. Con la respuesta escrita abierta son otras. */
const NAVIGATE_KEYS = /^\s*↑\/↓ Navigate\b/;
const WRITE_IN_KEYS = /^\s*enter Submit · esc Back\b/;
const OPTION = /^(>| ) (\d+)\. (.*)$/;
const CHECKBOX = /^\[([ x])\] /;
const WRITE_IN = 'Write-in...';
/** Hasta nueve: con mas, no hay una tecla que las elija. */
const MAX_OPTIONS = 9;
/** El aire que la CLI deja al partir una linea del cuerpo: una fila mas larga que esto llego al borde. */
const BODY_MARGIN = 6;
/** Entre una tecla y la siguiente. Lo mismo que entre un mensaje y su Enter (`pieceGapMs`): lo pegado tiene que haber entrado. */
const KEY_INTERVAL_MS = 400;

interface MenuOption {
  readonly label: string;
  readonly selected: boolean;
}

interface Menu {
  readonly body: readonly string[];
  readonly options: readonly MenuOption[];
  /** Filas entre las opciones y las teclas: la respuesta que se escribe. */
  readonly openInput: boolean;
  readonly width: number;
}

function lastIndexWhere(rows: readonly string[], matches: (row: string) => boolean): number {
  for (let index = rows.length - 1; index >= 0; index -= 1) if (matches(rows[index] as string)) return index;
  return -1;
}

/** Junta una linea que la CLI partio: con un espacio, o pegada si lo que se corto fue una palabra. */
function joinRow(previous: string, row: string, previousRow: string, width: number): string {
  const cutWord = !/\s/.test(previousRow.trim()) && previousRow.trimEnd().length >= width - BODY_MARGIN;
  return `${previous}${cutWord ? '' : ' '}${row}`;
}

/** El menu abierto, o null si la pantalla no muestra uno entero. */
function readMenu(lines: readonly string[]): Menu | null {
  const ruleAt = lastIndexWhere(lines, (line) => RULE.test(line));
  if (ruleAt < 0) return null;
  const width = (lines[ruleAt] as string).length;
  // Debajo, una fila vacia: la regla de un mensaje mandado o de la caja no tiene esa forma.
  if ((lines[ruleAt + 1] ?? '') !== '') return null;

  const keysAt = lastIndexWhere(lines, (line) => NAVIGATE_KEYS.test(line) || WRITE_IN_KEYS.test(line));
  if (keysAt < ruleAt || lines.slice(keysAt + 1).filter((line) => line.trim() !== '').length > 1) return null;

  const rows = lines.slice(ruleAt + 1, keysAt);
  const firstAt = lastIndexWhere(rows, (row) => OPTION.exec(row)?.[2] === '1');
  if (firstAt < 0) return null;
  const options: { label: string; selected: boolean; lastRow: string }[] = [];
  let at = firstAt;
  for (; at < rows.length && rows[at] !== ''; at += 1) {
    const row = rows[at] as string;
    const match = OPTION.exec(row);
    const open = options.at(-1);
    if (match !== null && Number(match[2]) === options.length + 1) {
      options.push({ label: (match[3] as string).trimEnd(), selected: match[1] === '>', lastRow: row });
    } else if (open !== undefined) {
      // Las opciones, a diferencia del cuerpo, se parten tambien detras de un guion.
      const text = row.trim();
      open.label = open.label.endsWith('-') ? `${open.label}${text}` : joinRow(open.label, text, open.lastRow, width);
      open.lastRow = row;
    }
  }
  if (options.length < 2 || options.length > MAX_OPTIONS) return null;
  return {
    body: rows.slice(0, firstAt),
    options,
    openInput: !NAVIGATE_KEYS.test(lines[keysAt] as string) || rows.slice(at).some((row) => row.trim() !== ''),
    width,
  };
}

/** Las filas del cuerpo sin las vacias de las puntas. */
function trimBlank(rows: readonly string[]): readonly string[] {
  const first = rows.findIndex((row) => row.trim() !== '');
  if (first < 0) return [];
  return rows.slice(first, lastIndexWhere(rows, (row) => row.trim() !== '') + 1);
}

/** Una linea de un cambio: `  12  +  texto`. */
const DIFF_ROW = /^\s*(\d+)\s+([+-])(?:\s{1,2}(.*))?$/;
const MORE_LINES = /^\s*(… \d+ more lines)\b/;
const LABEL_ROW = /^[A-Z][A-Za-z ]*:(?: |$)/;

/**
 * Lo que el permiso va a hacer, una linea por cosa. Lo que se parte por el ancho
 * sigue en la primera columna, y una linea nueva va con sangria, es un campo
 * (`Reason: …`) o es parte de un cambio.
 */
function bodyLines(rows: readonly string[], width: number): string[] {
  const out: string[] = [];
  let previousRow: string | null = null;
  for (const [index, row] of rows.entries()) {
    if (/^Requesting permission for:$/.test(row) || /^\s*shift\+tab to auto-approve\b/.test(row)) {
      previousRow = null;
      continue;
    }
    const diff = DIFF_ROW.exec(row);
    const more = MORE_LINES.exec(row);
    if (diff !== null) {
      out.push(`${diff[1]} ${diff[2]} ${diff[3] ?? ''}`.trimEnd());
      previousRow = null;
    } else if (more !== null) {
      out.push(more[1] as string);
      previousRow = null;
    } else if (row === '' || previousRow === null || /^\s{2,}/.test(row) || LABEL_ROW.test(row)) {
      const next = rows[index + 1] ?? '';
      // La ruta del archivo no se parte: se corta una columna antes del borde.
      const cut = row.length >= width - 1 && (DIFF_ROW.test(next) || MORE_LINES.test(next));
      out.push(`${row.replace(/^\s{1,3}/, '').trimEnd()}${cut ? '…' : ''}`);
      previousRow = row;
    } else {
      out.push(joinRow(out.pop() ?? '', row.trimEnd(), previousRow, width));
      previousRow = row;
    }
  }
  return out;
}

/** Un permiso: `Yes, …` primero, `No, …` al final, y la pregunta en la fila de arriba. */
function readApproval(menu: Menu): ScreenQuestion | null {
  if (!/^Yes\b/.test(menu.options[0]?.label ?? '') || !/^No\b/.test(menu.options.at(-1)?.label ?? '')) return null;
  const rows = trimBlank(menu.body);
  const asking = rows.at(-1)?.trim() ?? '';
  if (!asking.endsWith('?')) return null;
  const what = bodyLines(trimBlank(rows.slice(0, -1)), menu.width);
  while (what.at(-1) === '') what.pop();
  if (what.length === 0) return null;
  return card(
    {
      header: 'Approval',
      question: [asking, '', ...what].join('\n'),
      options: menu.options.map(({ label }) => ({ label, description: '' })),
      multiSelect: false,
      allowWriteIn: false,
    },
    !menu.openInput,
  );
}

/** Una pregunta del agente: `Question 2/3: …`, sus opciones y la respuesta escrita al final. */
function readQuestion(menu: Menu): ScreenQuestion | null {
  let text = '';
  let previousRow = '';
  for (const row of trimBlank(menu.body)) {
    text = text === '' ? row.trim() : row.trim() === '' ? `${text}\n` : joinRow(text, row.trim(), previousRow, menu.width);
    previousRow = row;
  }
  const match = /^Question (\d+)\/(\d+): ([\s\S]+)$/.exec(text);
  const writeIn = menu.options.at(-1);
  if (match === null || writeIn?.label !== WRITE_IN) return null;
  const listed = menu.options.slice(0, -1);
  const boxes = listed.map(({ label }) => CHECKBOX.exec(label));
  const multiSelect = boxes.every((box) => box !== null);
  if (!multiSelect && boxes.some((box) => box !== null)) return null;
  const options: ConversationQuestionOption[] = listed.map(({ label }) => ({ label: label.replace(CHECKBOX, ''), description: '' }));
  const ticked = boxes.some((box) => box?.[1] === 'x');
  return card(
    {
      header: match[2] === '1' ? 'Question' : `Question ${match[1]}/${match[2]}`,
      question: (match[3] as string).trim(),
      options,
      multiSelect,
      allowWriteIn: true,
    },
    !menu.openInput && !ticked && !writeIn.selected,
  );
}

function card(item: ConversationQuestionItem, untouched: boolean): ScreenQuestion {
  return { item, key: JSON.stringify(item), untouched };
}

export function readAntigravityQuestion(lines: readonly string[]): ScreenQuestion | null {
  // Con la caja a la vista no hay ningun menu: lo que se parezca a uno lo escribio el agente.
  if (readAntigravityQueueScreen(lines) !== null) return null;
  const menu = readMenu(lines);
  return menu === null ? null : (readApproval(menu) ?? readQuestion(menu));
}

/**
 * Las teclas de una respuesta, o null si no describe una. Van de a una, con
 * `keyIntervalMs` en el medio: la CLI abre la respuesta escrita con el numero, y
 * lo pegado tiene que llegar despues.
 */
export function antigravityAnswerKeys(
  shape: readonly { readonly multiSelect: boolean; readonly optionCount: number }[],
  selections: readonly AnswerSelection[],
  questions?: readonly ConversationQuestionItem[],
): string[] | null {
  const [only] = shape;
  const [selection] = selections;
  if (shape.length !== 1 || selections.length !== 1 || only === undefined || selection === undefined) return null;
  if (only.optionCount < 1 || only.optionCount > MAX_OPTIONS) return null;

  if (Array.isArray(selection)) {
    const valid = selection.every((index) => Number.isInteger(index) && index >= 0 && index < only.optionCount);
    if (!valid || selection.length === 0 || new Set(selection).size !== selection.length) return null;
    const digits = selection.map((index) => String(index + 1));
    if (only.multiSelect) return [...digits, '\r'];
    return digits.length === 1 ? digits : null;
  }

  // `Write-in...` va detras de las opciones, con el numero que sigue.
  const writeIn = only.optionCount + 1;
  if (questions?.[0]?.allowWriteIn === false || writeIn > MAX_OPTIONS) return null;
  const text = sanitizeForPaste(selection.text).trim();
  if (text.length === 0 || text.length > 400 || /[\r\n]/.test(text)) return null;
  return [String(writeIn), `\x1b[200~${text}\x1b[201~`, '\r'];
}

export function createAntigravityScreenQuestions(): ScreenQuestionReader {
  return {
    waitingFor: 'input needed',
    waitingForKinds: ['permission prompt'],
    read: readAntigravityQuestion,
    answerKeys: antigravityAnswerKeys,
    keyIntervalMs: KEY_INTERVAL_MS,
  };
}

export const createAntigravityQuestionScreen = createAntigravityScreenQuestions;
