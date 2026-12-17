/**
 * "Responder" (hito 67, §6.42): que se cita de un mensaje del agente, que sale
 * del cuadro con una cita puesta, como se resume en su recuadro y cual es el
 * mensaje original de una cita del hilo.
 *
 * El formato del mensaje vive en `shared/reply-quote.ts`. Aca, lo que es de la
 * interfaz. Puro y sin DOM, para que `check-composer-input.mjs` lo pruebe.
 */

import {
  REPLY_QUOTE_GAP,
  clipReplyQuote,
  withReplyQuote,
  type ConversationEvent,
  type ConversationPart,
} from '@agent-workbench/shared';
import { assembleMessage, type PastedBlock } from './composer-paste.js';
import { nextInlineToken, parseMarkdownLink } from './inline-markup.js';

// ---------------------------------------------------------------------------
// Lo que sale del cuadro
// ---------------------------------------------------------------------------

/**
 * true si la CLI va a leer el texto como una orden suya y no como un mensaje:
 * un comando (`/compact`) o una linea de consola (`!dir`). Con la cita pegada,
 * el comando la recibiria como argumento, y en una linea `!` el `>` de la cita
 * es una redireccion, que puede vaciar un archivo (D7).
 *
 * Una ruta que empieza con `/` (`/etc/hosts no existe`) es un mensaje: el
 * nombre de un comando no lleva otra barra.
 */
export function isCommandText(text: string): boolean {
  return /^\s*(?:!|\/[^\s/]*(?:\s|$))/.test(text);
}

export interface Submission {
  /** El mensaje entero, con lo pegado y con la cita. */
  body: string;
  /** La cita que se queda en el cuadro: la que habia, si lo que sale es un comando. */
  quoteLeft: string | null;
}

/**
 * Lo que se manda con lo que hay en el cuadro. Es el unico lugar que junta la
 * cita con lo escrito: lo usan Enviar, programar, la cola de Codex y la cuenta
 * de su tope.
 */
export function composeSubmission(
  blocks: readonly PastedBlock[],
  typed: string,
  quote: string | null,
): Submission {
  const body = assembleMessage(blocks, typed);
  if (quote === null) return { body, quoteLeft: null };
  if (isCommandText(body)) return { body, quoteLeft: quote };
  return { body: withReplyQuote(body, quote), quoteLeft: null };
}

// ---------------------------------------------------------------------------
// Que se cita
// ---------------------------------------------------------------------------

/** El texto de un mensaje del agente que se puede citar. */
export interface Quotable {
  text: string;
  /** true si el mensaje llego recortado por el tope de transporte. */
  truncated: boolean;
}

/**
 * Lo que se puede citar de un mensaje: solo lo que dijo. Con Antigravity y Pi
 * una tarjeta trae tambien herramientas, y esas no se citan. null si no dijo
 * nada: ahi no hay "Responder".
 */
export function quotableText(parts: readonly ConversationPart[]): Quotable | null {
  const texts = parts.flatMap((part) => (part.kind === 'text' && part.text.trim().length > 0 ? [part] : []));
  if (texts.length === 0) return null;
  return {
    text: texts.map((part) => part.text.trim()).join('\n\n'),
    truncated: texts.some((part) => part.truncated),
  };
}

/**
 * Lo que queda en el cuadro al tocar "Responder": lo seleccionado de ese
 * mensaje, si hay algo seleccionado, o el mensaje entero. Con todo
 * seleccionado va el original, que conserva sus marcas de markdown.
 */
export function quoteToUse(source: Quotable, selected: string | null): string {
  const piece = (selected ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (piece.length > 0 && !sameWords(piece, source.text)) return clipReplyQuote(piece);
  return clipReplyQuote(source.text, source.truncated);
}

// ---------------------------------------------------------------------------
// El resumen del recuadro
// ---------------------------------------------------------------------------

const FENCE = /^\s*```\S*\s*$/;
const RULE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR = /^\s*\|[\s:|-]+\|\s*$/;
const NUMBERED = /^\s{0,3}\d{1,3}[.)]\s+/;

/** Una linea sin las marcas que el hilo dibuja: `codigo`, **negrita**, enlaces. */
function plainInline(text: string): string {
  let plain = '';
  let rest = text;
  while (rest.length > 0) {
    const match = nextInlineToken(rest);
    if (match === null) return plain + rest;
    const { token } = match;
    plain += rest.slice(0, match.index);
    if (token.kind === 'link') plain += token.label;
    // Un enlace a un archivo del proyecto: se ve su nombre (`Markdown.tsx`).
    else plain += token.kind === 'plain' ? (parseMarkdownLink(token.text)?.label ?? token.text) : token.text;
    rest = rest.slice(match.index + match.length);
  }
  return plain;
}

/** Un mensaje en markdown como se lee dibujado, linea por linea. */
function plainLines(markdown: string, listNumbers: boolean): string[] {
  const lines: string[] = [];
  let fenced = false;
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) {
      lines.push(line);
      continue;
    }
    if (RULE.test(line) || TABLE_SEPARATOR.test(line)) continue;
    if (TABLE_ROW.test(line)) {
      const cells = line.trim().replace(/^\||\|$/g, '').split('|');
      lines.push(cells.map((cell) => plainInline(cell.trim())).join(' · '));
      continue;
    }
    const bare = line.replace(/^>\s?/, '').replace(/^#{1,6}\s+/, '').replace(/^(\s*)[-*+]\s+/, '$1• ');
    lines.push(plainInline(listNumbers ? bare : bare.replace(NUMBERED, '')));
  }
  return lines;
}

/** Cuantas lineas y cuantas letras lleva el recuadro, como mucho: el estilo corta antes. */
const PREVIEW_LINES = 6;
const PREVIEW_CHARS = 400;

/** Las primeras lineas de lo citado, sin marcas ni lineas en blanco, para el recuadro. */
export function quotePreview(quote: string): string {
  const lines = plainLines(quote, true).map((line) => line.trimEnd()).filter((line) => line.length > 0);
  const preview = lines.slice(0, PREVIEW_LINES).join('\n');
  if (preview.length > PREVIEW_CHARS) return `${preview.slice(0, PREVIEW_CHARS).trimEnd()}…`;
  return preview;
}

// ---------------------------------------------------------------------------
// El original de una cita
// ---------------------------------------------------------------------------

/** Solo letras y numeros: lo que queda igual escrito con sus marcas y leido de la pantalla. */
function words(text: string): string {
  return text.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Las dos formas de comparar un texto: como se escribio y como se ve dibujado. */
function wordForms(text: string): string[] {
  return [words(text), words(plainLines(text, false).join('\n'))];
}

function sameWords(a: string, b: string): boolean {
  const others = wordForms(b);
  return wordForms(a).some((form) => form.length > 0 && others.includes(form));
}

/** Las puntas de una cita cortada por el tope, o la cita entera. */
function quotedEnds(quote: string): string[] {
  return quote
    .split(`\n${REPLY_QUOTE_GAP}`)
    .map((piece) => piece.trim())
    .filter((piece) => piece.length > 0);
}

/**
 * El mensaje del agente que dice eso, o null si no esta cargado: el mas cercano
 * por encima de `beforeId`, el mensaje que cita, o del final si todavia no esta
 * en el hilo (en cola, programado). Gana el que dice eso y nada mas: "Listo."
 * esta tambien en otros mas largos.
 *
 * La cita no lleva el id del original, que al agente no le dice nada: se busca
 * por el texto, y asi sirve tambien despues de recargar o de volver al cuadro.
 */
export function findQuotedEvent(
  events: readonly ConversationEvent[],
  quote: string,
  beforeId: string | null,
): string | null {
  const ends = quotedEnds(quote);
  if (ends.length === 0) return null;
  const from = beforeId === null ? -1 : events.findIndex((event) => event.eventId === beforeId);
  let holder: string | null = null;
  for (let index = (from === -1 ? events.length : from) - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event === undefined || event.role !== 'assistant') continue;
    const source = quotableText(event.parts);
    if (source === null) continue;
    if (sameWords(quote, source.text) || source.text.trim() === quote.trim()) return event.eventId;
    if (holder !== null) continue;
    const forms = wordForms(source.text);
    const inside = ends.every((end) => {
      const wanted = wordForms(end).filter((form) => form.length > 0);
      return wanted.length === 0 ? source.text.includes(end) : wanted.some((form) => forms.some((each) => each.includes(form)));
    });
    if (inside) holder = event.eventId;
  }
  return holder;
}
