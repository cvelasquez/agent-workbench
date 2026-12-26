/**
 * La pregunta de eleccion de Claude Code, leida de su pantalla (23-10-2026,
 * §5.5.4).
 *
 * La CLI no escribe en el historial la linea de `AskUserQuestion` hasta que se
 * contesta (medido con la 2.1.309: tres de tres), y mientras tanto solo publica
 * `waiting` con `input needed`. Lo que si hay es el menu en la pantalla, leido
 * con el mismo emulador que la terminal (`docs/herramientas/claude-preguntas/`).
 *
 * **Hay dos menus, y se leen los dos.** La CLI lo rehizo entre la 2.1.335 y la
 * 2.1.351, sin decirlo en sus notas: el lector, que exigia el de antes, dejo de
 * reconocer todas las preguntas (26-12-2026). El nuevo, medido con la 2.1.351 y
 * la 2.1.358 a 120, 74 y 45 columnas:
 *
 * ```
 * ────────────────────────────────────────────────
 *   Ask · Base
 *
 *   ¿Qué base de datos usamos para el módulo de reportes?
 *   ❯ 1. PostgreSQL
 *        La que ya usa el resto del sistema.
 *     2. SQLite
 *        Un archivo local, sin servidor.
 *     3. Type something else
 *
 *   ↑/↓ to navigate · enter to select · esc to cancel
 * ```
 *
 *  - **Una pregunta de mas de una linea** lleva `│ ` delante de cada una. Se quita.
 *  - **Terminal angosta**: el pie pierde `↑/↓ to navigate` y, con la marca en la
 *    respuesta propia, se parte en dos lineas.
 *  - **Opcion multiple**: cada opcion lleva `[ ]` o `[✔]`, la propia tambien, y
 *    debajo hay un `Submit` sin numero. Se lee.
 *  - **Varias preguntas**: el encabezado las nombra a todas (`Ask  Lenguaje ✔
 *    Pruebas   Submit`). El pie no alcanza para saberlo: en 45 columnas, o con la
 *    marca en la respuesta propia, es el de una. Solo se ve una: no se lee.
 *  - **Terminal baja**: la lista se recorta con `↑`/`↓` y un `+1 more option`, o
 *    el menu se corre y falta el principio (`↑ 4 more lines`). No se lee.
 *
 * El de antes, medido con la 2.1.309:
 *
 * ```
 * ────────────────────────────────────────────────
 *  ☐ Base
 *
 * ¿Qué base de datos usamos para el módulo de reportes?
 *
 * ❯ 1. PostgreSQL
 *      La que ya usa el resto del sistema.
 *   2. SQLite
 *      Un archivo local, sin servidor.
 *   3. Type something.
 * ────────────────────────────────────────────────
 *   4. Chat about this
 *
 * Enter to select · ↑/↓ to navigate · Esc to cancel
 * ```
 *
 *  - **Opcion multiple**: arriba va una barra de solapas (`←  ☐ Revisión  ✔
 *    Submit  →`), la descripcion va mas adentro y debajo de "Type something" (sin
 *    punto) hay un "Submit". Se lee.
 *  - **Varias preguntas**: la barra tiene una solapa por pregunta y el pie dice
 *    `Tab/Arrow keys`. No se lee.
 *  - **Opciones con vista previa**: otro dibujo, sin "Type something", y el
 *    numero no contesta (hace falta Enter). No se lee. La 2.1.358 ya no las acepta.
 *
 * Lo que dice si el menu esta tocado: la marca `❯` fuera de las opciones (sobre
 * la respuesta propia un numero se escribe como texto, y el pie suma `ctrl+g to
 * edit`), o una casilla marcada en una de opcion multiple.
 *
 * Estricto a proposito: si una sola linea no tiene la forma medida, no hay
 * pregunta. Lo peor que pasa es lo de antes, la barra de "esperando".
 */

import type { ConversationQuestionOption } from '@agent-workbench/shared';
import type { ScreenQuestion, ScreenQuestionReader } from '../adapter.js';

/** La etiqueta de `waitingFor` con la que la CLI espera la respuesta a una pregunta (ver `cli-status.ts`). */
export const QUESTION_WAITING_FOR = 'input needed';

/** El menu nuevo: la raya de arriba, su encabezado y lo demas con dos espacios de sangria. */
const ASK_RULE = /^─{8,}$/;
const ASK_HEADER = /^ {2}Ask · (.+)$/;
const ASK_QUESTION = /^ {2}\S/;
const ASK_QUOTE = /^ {2}│ ?/;
const ASK_OPTION = /^ {2}([❯↑↓ ]) (\d+)\. (.*)$/;
const ASK_CONTINUATION = /^ {7,}\S/;
const ASK_OWN_ANSWER = /^(?:\[[ ✔]\] )?Type something else$/;
const ASK_SUBMIT = /^ {2}[❯ ] {4}Submit$/;
const ASK_CANCEL = 'esc to cancel';
/** Lo que dice el pie con la marca en una opcion. */
const ASK_CHOOSING = new Set(['↑/↓ to navigate', 'enter to select', 'space to toggle', ASK_CANCEL]);
/** Y con la marca en la respuesta propia o en Submit. */
const ASK_ELSEWHERE = /^(?:enter to submit|enter to confirm|ctrl\+g to edit in .+)$/;

/** El menu de antes. */
const SEPARATOR = /^─{8,}$/;
const FOOTER_START = 'Enter to select';
/** El numero y el texto de una opcion. Delante, la marca, una flecha de lista recortada, o un espacio. */
const OPTION = /^([❯↑↓ ]) (\d+)\. (.*)$/;
const CHAT = /^[❯ ] (\d+)\. Chat about this$/;
const TYPE_SOMETHING = /^(?:\[[ ✔]\] )?Type something\.?$/;
const CHECKBOX = /^\[([ ✔])\] (.*)$/;
const SINGLE_HEADER = /^ ([☐☒]) (.+)$/;
const TAB_BAR = /^←\s+(.+?)\s+→$/;
const QUESTION_TAB = /^([☐☒]) (.+)$/;
/** Lo que trae cada linea de la pregunta larga. */
const QUOTE = /^│ ?/;
/** Una linea que sigue a la de su opcion: la descripcion, o el resto de una etiqueta partida. */
const CONTINUATION = /^ {3,}\S/;

/** Espacios juntados: como queda el texto que la CLI partio en lineas. */
function joined(parts: readonly string[]): string {
  return parts
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join(' ');
}

interface Header {
  text: string;
  /** La barra de solapas: va con la opcion multiple (una pregunta y "Submit"). */
  tabBar: boolean;
  /** El cuadrito tachado: algo ya se eligio en la solapa CLI. */
  marked: boolean;
}

function readHeader(line: string): Header | null {
  const single = SINGLE_HEADER.exec(line);
  if (single !== null) return { text: (single[2] ?? '').trim(), tabBar: false, marked: single[1] === '☒' };
  const bar = TAB_BAR.exec(line);
  if (bar === null) return null;
  const tabs = (bar[1] ?? '').split(/\s{2,}/).map((tab) => tab.trim());
  const questions = tabs.flatMap((tab) => {
    const found = QUESTION_TAB.exec(tab);
    return found === null ? [] : [{ text: (found[2] ?? '').trim(), marked: found[1] === '☒' }];
  });
  // Una solapa por pregunta y la de enviar. Con dos preguntas o mas, la pantalla muestra una sola.
  if (questions.length !== 1 || tabs.length !== 2 || !tabs.includes('✔ Submit')) return null;
  const only = questions[0];
  return only === undefined ? null : { text: only.text, tabBar: true, marked: only.marked };
}

interface OptionLines {
  marker: string;
  number: number;
  first: string;
  rest: string[];
}

/**
 * Las opciones, cada una con las lineas que la siguen. null si hay una linea que
 * no es de ninguna, si no van numeradas de corrido o si la lista esta recortada
 * por una terminal baja: no estan todas.
 */
function readOptions(rows: readonly string[], option: RegExp, continuation: RegExp): OptionLines[] | null {
  const options: OptionLines[] = [];
  for (const row of rows) {
    if (row.trim().length === 0) continue;
    const found = option.exec(row);
    if (found !== null) {
      options.push({ marker: found[1] ?? ' ', number: Number(found[2]), first: (found[3] ?? '').trim(), rest: [] });
      continue;
    }
    const current = options.at(-1);
    if (current === undefined || !continuation.test(row)) return null;
    current.rest.push(row);
  }
  if (options.length < 2 || options.some((each, index) => each.number !== index + 1)) return null;
  if (options.some((each) => each.marker === '↑' || each.marker === '↓')) return null;
  return options;
}

/** La pregunta leida, sin la respuesta propia. null si una opcion quedo sin etiqueta. */
function screenQuestion(
  header: string,
  question: string,
  multiSelect: boolean,
  options: readonly OptionLines[],
  untouched: boolean,
): ScreenQuestion | null {
  const parsed: ConversationQuestionOption[] = options.map((option) => ({
    label: (multiSelect ? (CHECKBOX.exec(option.first)?.[2] ?? '') : option.first).trim(),
    description: joined(option.rest),
  }));
  if (question.length === 0 || parsed.some((option) => option.label.length === 0)) return null;
  return {
    item: { question, header, multiSelect, options: parsed },
    key: JSON.stringify([header, question, multiSelect, parsed.map((option) => [option.label, option.description])]),
    untouched,
  };
}

/** Lee la pantalla de la CLI. null si no hay una pregunta que se pueda contestar desde el hilo. */
export function readQuestionScreen(lines: readonly string[]): ScreenQuestion | null {
  const rows = lines.map((line) => line.replace(/\s+$/, ''));
  return readAskMenu(rows) ?? readTwoRuleMenu(rows);
}

/** El menu nuevo, el de `Ask · <encabezado>`. */
function readAskMenu(rows: readonly string[]): ScreenQuestion | null {
  // 1. El pie: lo ultimo escrito, separado del menu por una fila vacia. Lo que
  // avisa de un recorte va pegado encima, y queda adentro como algo desconocido.
  let end = rows.length;
  while (end > 0 && rows[end - 1] === '') end -= 1;
  let footer = end;
  while (footer > 0 && rows[footer - 1] !== '') footer -= 1;
  const hints = joined(rows.slice(footer, end)).split(' · ');
  if (hints.at(-1) !== ASK_CANCEL) return null;
  const choosing = hints.every((hint) => ASK_CHOOSING.has(hint));
  if (!choosing && !hints.every((hint) => ASK_CHOOSING.has(hint) || ASK_ELSEWHERE.test(hint))) return null;

  // 2. La raya de arriba, y debajo el encabezado de una sola pregunta.
  let rule = footer - 1;
  while (rule >= 0 && !ASK_RULE.test(rows[rule] ?? '')) rule -= 1;
  const header = rule === -1 ? null : ASK_HEADER.exec(rows[rule + 1] ?? '');
  if (header === null || rows[rule + 2] !== '') return null;

  // 3. La pregunta, hasta la primera opcion.
  const body = rows.slice(rule + 3, footer).filter((row) => row.length > 0);
  const first = body.findIndex((row) => ASK_OPTION.test(row));
  const questionRows = body.slice(0, Math.max(0, first));
  if (questionRows.some((row) => !ASK_QUESTION.test(row))) return null;
  const question = joined(questionRows.map((row) => row.replace(ASK_QUOTE, '')));

  // 4. Las opciones, la respuesta propia al final y, en las de opcion multiple, Submit.
  const multiSelect = ASK_SUBMIT.test(body.at(-1) ?? '');
  const options = readOptions(body.slice(questionRows.length, multiSelect ? -1 : undefined), ASK_OPTION, ASK_CONTINUATION);
  const own = options?.at(-1);
  if (options === null || own === undefined || !ASK_OWN_ANSWER.test(own.first) || own.rest.length > 0) return null;
  const boxes = options.map((option) => CHECKBOX.exec(option.first));
  if (boxes.some((box) => (box !== null) !== multiSelect)) return null;

  const real = options.slice(0, -1);
  const untouched = choosing && real.some((option) => option.marker === '❯') && !boxes.some((box) => box?.[1] === '✔');
  return screenQuestion((header[1] ?? '').trim(), question, multiSelect, real, untouched);
}

/** El menu de antes, el de las dos rayas y "Chat about this". */
function readTwoRuleMenu(rows: readonly string[]): ScreenQuestion | null {
  // 1. El pie, el ultimo. En una terminal angosta sigue en las lineas de abajo.
  let footer = -1;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    if ((rows[index] ?? '').startsWith(FOOTER_START)) {
      footer = index;
      break;
    }
  }
  if (footer === -1) return null;
  const footerText = joined(rows.slice(footer));
  if (!/Esc to\s+cancel$/.test(footerText)) return null;
  // La vista previa (el numero no contesta) y varias preguntas (se ve una sola).
  if (footerText.includes('to add notes') || footerText.includes('Tab/Arrow keys')) return null;
  const editing = footerText.includes('ctrl+g to edit');

  // 2. Las dos rayas: la que cierra la lista y la de arriba de todo.
  const separators: number[] = [];
  for (let index = footer - 1; index >= 0 && separators.length < 2; index -= 1) {
    if (SEPARATOR.test((rows[index] ?? '').trim())) separators.push(index);
  }
  const [bottom, top] = separators;
  if (bottom === undefined || top === undefined) return null;

  // 3. Entre la raya de abajo y el pie, solo "Chat about this".
  const tail = rows.slice(bottom + 1, footer).filter((line) => line.trim().length > 0);
  const chat = tail.length === 1 ? CHAT.exec(tail[0] ?? '') : null;
  if (chat === null) return null;
  const chatNumber = Number(chat[1]);
  const markerOnChat = (tail[0] ?? '').startsWith('❯');

  // 4. El cuerpo: encabezado, pregunta y opciones.
  const body = rows.slice(top + 1, bottom);
  const header = readHeader(body[0] ?? '');
  if (header === null) return null;

  let at = 1;
  while (at < body.length && (body[at] ?? '').trim().length === 0) at += 1;
  const questionLines: string[] = [];
  while (at < body.length && (body[at] ?? '').trim().length > 0) {
    const line = body[at] ?? '';
    if (OPTION.test(line)) break;
    questionLines.push(line.replace(QUOTE, ''));
    at += 1;
  }
  const question = joined(questionLines);

  // 5. Las opciones, "Type something" al final y "Chat about this" despues.
  const options = readOptions(body.slice(at), OPTION, CONTINUATION);
  const typeSomething = options?.at(-1);
  if (options === null || typeSomething === undefined || !TYPE_SOMETHING.test(typeSomething.first)) return null;
  if (chatNumber !== typeSomething.number + 1) return null;

  const real = options.slice(0, -1);
  const checkboxes = real.map((option) => CHECKBOX.exec(option.first));
  const multiSelect = checkboxes.every((found) => found !== null);
  if (!multiSelect && checkboxes.some((found) => found !== null)) return null;
  // La barra de solapas va con la opcion multiple, y solo con ella.
  if (multiSelect !== header.tabBar) return null;
  // Debajo de "Type something" de una de opcion multiple va "Submit", y nada mas.
  const typeRest = joined(typeSomething.rest);
  if (multiSelect ? typeRest !== 'Submit' : typeRest.length > 0) return null;

  const markerOnReal = real.some((option) => option.marker === '❯');
  const checked = checkboxes.some((found) => found?.[1] === '✔');
  const untouched = markerOnReal && !markerOnChat && !editing && !checked && !header.marked;
  return screenQuestion(header.text, question, multiSelect, real, untouched);
}

export function createClaudeCodeScreenQuestions(): ScreenQuestionReader {
  return { waitingFor: QUESTION_WAITING_FOR, read: readQuestionScreen };
}
