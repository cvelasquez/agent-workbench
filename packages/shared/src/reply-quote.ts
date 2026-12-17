/**
 * El formato de una respuesta que cita un mensaje del agente ("Responder",
 * hito 67, §6.42): lo que escribio el usuario, la linea que dice que sigue la
 * cita, y el mensaje citado con un `>` en cada linea.
 *
 * ```
 * Claro
 *
 * [In reply to your message]
 * > Hola, hoy puedes venir?
 * ```
 *
 * **Lo escrito va primero** (D1), aunque en pantalla la cita se dibuje arriba:
 * "Volver aqui" busca el mensaje en el menu de la CLI por su primera linea, y
 * los titulos y los recortes empiezan por ahi. **La marca va siempre en ingles**
 * (D2): es para el agente, y el hilo la reconoce con cualquier idioma de la
 * interfaz, igual que los textos pegados (`pasted-text.ts`).
 *
 * La arma la web y la leen los dos lados: el hilo y el cuadro para dibujarla, y
 * el servidor para el titulo y para mandarla aparte con la CLI que envuelve lo
 * pegado (`AgentInput.quoteApart`).
 */

import { pastedBlockPattern, pastedBlockStartPattern } from './pasted-text.js';

/** La linea que abre la cita. */
export const REPLY_QUOTE_LINE = '[In reply to your message]';

/** Lo que reemplaza a la parte de un mensaje largo que no se cita. En ASCII: `…` se pierde en algunas CLIs (§10.11). */
export const REPLY_QUOTE_GAP = '[...]';

/**
 * Cuanto se cita, como mucho (D3). Es un tope de seguridad, no un resumen: de
 * 1 101 mensajes del agente medidos, el mas largo tenia 2 698 caracteres.
 */
export const MAX_REPLY_QUOTE_CHARS = 4_000;

/** Pasado el tope, cuanto queda del principio y cuanto del final. */
const HEAD_CHARS = 2_600;
const TAIL_CHARS = 1_300;

/** Un corte no puede dejar media pareja de un emoji en la punta. */
function withoutHalfPairs(text: string): string {
  return text.replace(/^[\udc00-\udfff]/, '').replace(/[\ud800-\udbff]$/, '');
}

/**
 * Lo que se cita, listo para el cuadro: sin lineas en blanco en los bordes y
 * con espacios en vez de tabuladores. Una TUI que recibe lo pegado como teclas
 * toma un tabulador por la tecla Tab, y en Codex esa tecla manda a la cola.
 *
 * `truncated`: el mensaje llego recortado por el tope de transporte. Su final
 * no esta, asi que queda el principio y el hueco.
 */
export function clipReplyQuote(text: string, truncated = false): string {
  const clean = text
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ')
    .replace(/^(?:[^\S\n]*\n)+/, '')
    .trimEnd();
  if (!truncated && clean.length <= MAX_REPLY_QUOTE_CHARS) return clean;
  const limit = truncated ? HEAD_CHARS + TAIL_CHARS : HEAD_CHARS;
  const head = withoutHalfPairs(clean.slice(0, limit)).trimEnd();
  if (truncated) return `${head}\n${REPLY_QUOTE_GAP}`;
  return `${head}\n${REPLY_QUOTE_GAP}\n${withoutHalfPairs(clean.slice(-TAIL_CHARS)).trimStart()}`;
}

/** La cita tal como viaja: la marca y cada linea con su `>`. */
function quoteBlock(quote: string): string {
  const lines = quote.replace(/\r\n?/g, '\n').split('\n');
  return [REPLY_QUOTE_LINE, ...lines.map((line) => (line.trim().length === 0 ? '>' : `> ${line}`))].join('\n');
}

/** El mensaje que se manda: lo escrito y, al final, la cita. Sin cita, lo escrito tal cual. */
export function withReplyQuote(text: string, quote: string | null): string {
  if (quote === null) return text;
  return text.trim().length === 0 ? quoteBlock(quote) : `${text.trimEnd()}\n\n${quoteBlock(quote)}`;
}

/** Una cita dentro de un mensaje, con donde empieza y donde termina. */
interface QuoteBlock {
  start: number;
  end: number;
  quote: string;
  /** false si el mensaje llego recortado adentro de la cita. */
  complete: boolean;
}

/** Los tramos de los textos pegados: una marca ahi adentro es de lo pegado, no de una respuesta. */
function pastedRanges(text: string, truncated: boolean): { start: number; end: number }[] {
  const ranges = [...text.matchAll(pastedBlockPattern())].map((match) => ({
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
  if (!truncated) return ranges;
  const from = ranges.at(-1)?.end ?? 0;
  const open = pastedBlockStartPattern().exec(text.slice(from));
  if (open !== null) ranges.push({ start: from + open.index, end: text.length });
  return ranges;
}

/**
 * Las citas de un mensaje con saltos `\n`, en orden: la marca sola en su linea
 * y, debajo, al menos una linea con `>`. Una marca nombrada en medio de una
 * frase, o sin nada citado debajo, es texto.
 */
function quoteBlocks(text: string, truncated: boolean): QuoteBlock[] {
  if (!text.includes(REPLY_QUOTE_LINE)) return [];
  const pasted = pastedRanges(text, truncated);
  const lines = text.split('\n');
  const blocks: QuoteBlock[] = [];
  let offset = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const start = offset;
    offset += line.length + 1;
    if (line.trimEnd() !== REPLY_QUOTE_LINE) continue;
    if (pasted.some((range) => start >= range.start && start < range.end)) continue;
    const quoted: string[] = [];
    for (let next = lines[index + 1]; next !== undefined && next.startsWith('>'); next = lines[index + 1]) {
      quoted.push(next.replace(/^> ?/, ''));
      offset += next.length + 1;
      index += 1;
    }
    if (quoted.length === 0) continue;
    const end = Math.min(offset, text.length);
    blocks.push({ start, end, quote: quoted.join('\n'), complete: !(truncated && end === text.length) });
  }
  return blocks;
}

/** Sin las lineas en blanco que separaban lo escrito de la cita. */
function trimBlankEdges(text: string): string {
  return text.replace(/^(?:[^\S\n]*\n)+/, '').trimEnd();
}

/** Un tramo de un mensaje propio: lo escrito y lo que cita, si cita. */
export interface ReplyPiece {
  text: string;
  quote: string | null;
  complete: boolean;
}

/**
 * Parte un mensaje propio en lo escrito y lo citado. Casi siempre es un solo
 * tramo; son varios cuando la cola de la CLI junto mas de una respuesta, y cada
 * cita queda con la suya. Sin ninguna cita, el mensaje tal cual, sin tocarlo.
 *
 * `truncated` es el recorte del transporte: la ultima cita puede llegar cortada.
 */
export function splitReplies(text: string, truncated = false): ReplyPiece[] {
  const normalized = text.replace(/\r\n?/g, '\n');
  const blocks = quoteBlocks(normalized, truncated);
  if (blocks.length === 0) return [{ text, quote: null, complete: true }];
  const pieces: ReplyPiece[] = [];
  let from = 0;
  for (const block of blocks) {
    pieces.push({ text: trimBlankEdges(normalized.slice(from, block.start)), quote: block.quote, complete: block.complete });
    from = block.end;
  }
  const rest = trimBlankEdges(normalized.slice(from));
  if (rest.length > 0) pieces.push({ text: rest, quote: null, complete: true });
  return pieces;
}

/** La cita del final de un mensaje con saltos `\n`, o null: es donde va siempre. */
function trailingQuote(text: string): QuoteBlock | null {
  const last = quoteBlocks(text, false).at(-1);
  return last === undefined || text.slice(last.end).trim().length > 0 ? null : last;
}

/**
 * Donde empieza la cita del final en un texto con saltos `\n`, o null. Para
 * quien la manda aparte de lo escrito sin tocar ninguna de las dos partes.
 */
export function replyQuoteStart(text: string): number | null {
  return trailingQuote(text)?.start ?? null;
}

/**
 * Un mensaje que vuelve al cuadro: lo escrito por un lado y su cita por el
 * otro, para que quede en su recuadro. Solo la cita del final. Una que quedo en
 * medio (mensajes juntados por la cola) sigue escrita donde estaba, y al
 * mandarlo de nuevo es el mismo mensaje.
 */
export function detachReplyQuote(text: string): { text: string; quote: string | null } {
  const normalized = text.replace(/\r\n?/g, '\n');
  const last = trailingQuote(normalized);
  if (last === null) return { text, quote: null };
  return { text: trimBlankEdges(normalized.slice(0, last.start)), quote: last.quote };
}

/**
 * Lo escrito sin lo citado, para quien lee el mensaje sin dibujarlo: el
 * buscador del hilo (el original ya aparece, D9), la vista previa de "Volver
 * aqui" y el titulo. Vacio si no habia nada mas que la cita.
 */
export function withoutReplyQuotes(text: string, truncated = false): string {
  // Casi ningun mensaje cita, y quien busca pasa por miles.
  if (!text.includes(REPLY_QUOTE_LINE)) return text;
  const pieces = splitReplies(text, truncated);
  if (pieces.every((piece) => piece.quote === null)) return text;
  return pieces.map((piece) => piece.text).filter((piece) => piece.length > 0).join('\n\n');
}
