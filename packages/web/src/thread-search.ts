/**
 * Lo que mira la lupa del hilo (§6.22.1): lo que se dijo, no lo que se hizo
 * (10-12-2026, pedido del usuario para la 1.3).
 *
 * Los mensajes del usuario (con lo pegado), los del agente, sus preguntas con
 * sus opciones y los avisos del hilo. Las herramientas no: su llamada y su
 * resultado son megas de ruido, y buscar "npm" saltaba por cada Bash y cada
 * salida, abriéndolas. Es lo mismo que mira "Buscar en todo" (§6.19, D22). El
 * razonamiento y las imágenes no traen texto.
 *
 * Lo que cita una respuesta ("Responder", hito 67, §6.42) tampoco: es un
 * mensaje del agente que ya se busca en su lugar, y contaría dos veces.
 *
 * Copiar una tarjeta es otra cosa y sigue llevando sus herramientas
 * (`cardText`, en la vista).
 *
 * Puro y sin DOM, para que `check-thread-status.mjs` lo pueda importar.
 */

import { withoutReplyQuotes, type ConversationPart } from '@agent-workbench/shared';
import { noticeText } from './conversation-notice.js';

function searchablePartText(part: ConversationPart, mine: boolean): string {
  switch (part.kind) {
    case 'text':
      return mine ? withoutReplyQuotes(part.text, part.truncated) : part.text;
    case 'question':
      return part.questions
        .map((item) => `${item.question} ${item.options.map((option) => option.label).join(' ')}`)
        .join('\n');
    case 'notice':
      return noticeText(part);
    case 'tool-call':
    case 'tool-result':
    case 'thinking':
    case 'image':
      return '';
  }
}

/** El texto de una tarjeta en el que busca la lupa. `mine`: la escribió el usuario, y puede citar. */
export function searchableText(parts: readonly ConversationPart[], mine = false): string {
  return parts
    .map((part) => searchablePartText(part, mine))
    .filter((text) => text.length > 0)
    .join('\n');
}

/** true si la tarjeta tiene lo que se busca, sin distinguir mayúsculas. Vacío no coincide. */
export function matchesThreadSearch(parts: readonly ConversationPart[], needle: string, mine = false): boolean {
  const target = needle.trim().toLowerCase();
  if (target.length === 0) return false;
  return searchableText(parts, mine).toLowerCase().includes(target);
}
