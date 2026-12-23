/**
 * Un pedido hecho hablando: la voz en vivo (`/voice live`) en el transcript (§12.22).
 *
 * En una charla hay dos: la voz, que oye, contesta lo suelto y habla, y el agente,
 * que recibe el pedido por escrito. Al transcript llega ese pedido, medido con la
 * 1.6.3: instrucciones de la CLI (solo en el primero), y las lineas de los dos
 * desde el pedido anterior. El audio va aparte, como un adjunto.
 *
 *     <voice_instructions>…</voice_instructions>
 *     <talker_agent_context>
 *     [2026-12-23T09:27:47-08:00] user: "In one sentence, what does this project do?"
 *     user: "Summarize what this project does in one sentence."
 *     [2026-12-23T09:27:50-08:00] talker: "This project is a storefront that lets users"
 *     </talker_agent_context>
 *
 * La linea sin hora es el pedido como lo entendio la voz. Y la respuesta del agente
 * **sigue la ultima frase de la voz**, sin repetirla: sola, empezaria por la mitad.
 *
 * Lo suelto ("Can you hear me well?") lo contesta la voz sola y llega aca con el
 * pedido siguiente: va en el mismo mensaje, y su respuesta delante de la del agente.
 * Lo suelto que ya no tuvo un pedido detras no se muestra: la CLI lo anota como
 * contexto (`voice_call_context`, de `SYSTEM`), y con el agente quieto recien despues
 * del mensaje siguiente del usuario, donde se leeria como la respuesta a ese mensaje.
 */

export interface VoiceTurn {
  /** Lo que dijo el usuario. */
  text: string;
  /**
   * Lo que contesto la voz desde que hablo el usuario, un parrafo por vez. La
   * respuesta del agente sigue desde ahi: la ultima frase queda abierta, y si
   * despues hablo el usuario termina en `PARAGRAPH`.
   */
  spoken: string | null;
}

/** Lo que separa dos cosas dichas. */
const PARAGRAPH = '\n\n';

/** Nombran la etiqueta del contexto adentro: se quitan antes de buscarla. */
const INSTRUCTIONS = /^<voice_instructions>[\s\S]*?<\/voice_instructions>\s*/;
/** El pedido entero, y no una etiqueta que el usuario pego en su mensaje. */
const CONTEXT = /^<talker_agent_context>([\s\S]*)<\/talker_agent_context>$/;
const LINE = /^(?:\[([^\]]*)\]\s+)?(user|talker):\s*(.*)$/;

/** El texto de una linea, que va entre comillas; las de adentro, escapadas o no. */
function unquote(value: string): string {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed === 'string') return parsed.trim();
  } catch {
    // Con comillas sueltas adentro no es JSON: se quitan las de afuera.
  }
  return value.replace(/^"/, '').replace(/"$/, '').trim();
}

/**
 * El pedido de una charla, o null si es un mensaje escrito. Null tambien si no se
 * reconoce ninguna linea: con otra forma se muestra como vino, que es mejor que
 * esconderlo.
 */
export function voiceTurn(request: string): VoiceTurn | null {
  const context = CONTEXT.exec(request.replace(INSTRUCTIONS, ''));
  if (context === null) return null;

  const lines: { speaker: string; stamped: boolean; said: string }[] = [];
  for (const line of (context[1] ?? '').split('\n')) {
    const match = LINE.exec(line.trim());
    if (match === null) continue;
    lines.push({ speaker: match[2] ?? '', stamped: match[1] !== undefined, said: unquote(match[3] ?? '') });
  }
  if (lines.length === 0) return null;

  const user = lines.filter((line) => line.speaker === 'user');
  const heard = user.some((line) => line.stamped) ? user.filter((line) => line.stamped) : user;

  // Lo que dijo la voz antes de que hable el usuario es la respuesta anterior, que ya esta escrita.
  const since = heard[0] === undefined ? lines.slice(-1) : lines.slice(lines.indexOf(heard[0]));
  let spoken: string | undefined;
  for (const line of since) {
    if (line.speaker === 'talker') {
      if (line.said.length > 0) spoken = afterSpoken(spoken, line.said);
    } else if (spoken !== undefined && heard.includes(line) && !spoken.endsWith(PARAGRAPH)) {
      spoken += PARAGRAPH;
    }
  }
  return { text: heard.map((line) => line.said).join('\n'), spoken: spoken ?? null };
}

/** Lo que solo es Markdown a principio de linea: pegado a una frase dejaria de serlo. */
const MARKDOWN_BLOCK = /^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||```|~~~)/;

/** Lo que dijo la voz y lo que escribio el agente a continuacion, en un solo texto. */
export function afterSpoken(spoken: string | undefined, written: string): string {
  if (spoken === undefined) return written;
  if (written.length === 0) return spoken.trimEnd();
  if (spoken.endsWith(PARAGRAPH)) return `${spoken}${written}`;
  if (MARKDOWN_BLOCK.test(written)) return `${spoken}${PARAGRAPH}${written}`;
  return /^[,.;:!?)]/.test(written) ? `${spoken}${written}` : `${spoken} ${written}`;
}
