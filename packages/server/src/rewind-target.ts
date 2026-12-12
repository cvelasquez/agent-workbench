/**
 * Lo que el menu de rewind de una CLI necesita saber del mensaje del hilo antes
 * del que se vuelve (hito 44, §4.16).
 *
 * Generico: lo arma el hub con los eventos que se ven, y el menu de cada CLI lo
 * usa a su manera. Puro: lo prueba `check-prompt-editing.mjs`.
 */

import type { ConversationEvent } from '@agent-workbench/shared';

export interface RewindTarget {
  /** El texto del mensaje, para el cuadro. */
  text: string;
  /** true si algun trozo llego recortado por el tope de transporte: hay que leerlo entero. */
  truncated: boolean;
  /** Su primera linea con texto, que es como lo muestra la CLI en su lista. */
  firstLine: string;
  /** Cuantos mensajes con esa misma primera linea hay desde este hasta el final, contandolo. */
  occurrence: number;
  /**
   * Hito 64: cuantos con el mismo texto entero (`promptKey`), para la CLI que
   * muestra el mensaje elegido entero (Codex, §10.26).
   */
  textOccurrence: number;
  /** Hito 64: el `promptKey` de cada mensaje desde este hasta el final, este primero. */
  promptKeysFromHere: string[];
  /** Cuantos mensajes del usuario hay desde este hasta el final, contandolo. */
  promptsFromHere: number;
}

/** El texto de un mensaje que escribio el usuario, o null si el evento no es uno. */
export function promptTextOf(event: ConversationEvent): { text: string; truncated: boolean } | null {
  if (event.role !== 'user') return null;
  if (event.parts.some((part) => part.kind === 'tool-result' || part.kind === 'notice')) return null;
  const texts = event.parts.flatMap((part) => (part.kind === 'text' ? [part] : []));
  if (texts.length === 0 && !event.parts.some((part) => part.kind === 'image')) return null;
  return {
    text: texts.map((part) => part.text).join('\n'),
    truncated: texts.some((part) => part.truncated),
  };
}

/** La primera linea con texto. */
export function firstLineOf(text: string): string {
  return text.split('\n').map((line) => line.trim()).find((line) => line.length > 0) ?? '';
}

const comparable = (line: string): string => line.replace(/\s+/g, ' ').trim();

/**
 * Lo que se compara del texto de un mensaje con lo que dibuja la CLI (hito 64):
 * sin las marcas de imagen y sin ningun espacio. La CLI parte las lineas largas
 * donde cabe y antepone su marca a la primera: sin espacios, eso no importa.
 */
export function promptKey(text: string): string {
  return text.replace(/\[Image #\d+\]/g, '').replace(/\s+/g, '');
}

/** El mensaje `eventId` de la lista, o null si no esta o no lo escribio el usuario. */
export function rewindTargetFrom(events: readonly ConversationEvent[], eventId: string): RewindTarget | null {
  const index = events.findIndex((event) => event.eventId === eventId);
  if (index === -1) return null;
  const event = events[index];
  const prompt = event === undefined ? null : promptTextOf(event);
  if (prompt === null) return null;
  const firstLine = firstLineOf(prompt.text);
  const key = promptKey(prompt.text);
  let occurrence = 0;
  let textOccurrence = 0;
  let promptsFromHere = 0;
  const promptKeysFromHere: string[] = [];
  for (const later of events.slice(index)) {
    const text = promptTextOf(later);
    if (text === null) continue;
    promptsFromHere += 1;
    if (comparable(firstLineOf(text.text)) === comparable(firstLine)) occurrence += 1;
    const laterKey = promptKey(text.text);
    if (laterKey === key) textOccurrence += 1;
    promptKeysFromHere.push(laterKey);
  }
  return { text: prompt.text, truncated: prompt.truncated, firstLine, occurrence, textOccurrence, promptKeysFromHere, promptsFromHere };
}
