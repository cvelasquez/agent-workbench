/**
 * Traduce una linea del JSONL a un evento de conversacion.
 *
 * Reglas que salen de haber medido las 230 sesiones de esta instalacion:
 *
 *  - **Desconocido = se ignora en silencio.** Hay 17 tipos de linea distintos y
 *    cambian entre versiones de la CLI (`file-history-delta` no estaba
 *    documentado y aparece 44 veces). Producen eventos `user`, `assistant` y,
 *    solo en dos casos muy acotados, `attachment` y `system` (la marca de una
 *    compactacion, como aviso); todo lo demas devuelve null sin lanzar.
 *  - **Todo se recorta.** Una linea puede pesar 290 KB. El panel es un resumen
 *    navegable, no un visor de adjuntos.
 *  - **Las imagenes no viajan.** Se cuentan y se descartan: son base64 de
 *    cientos de KB.
 */

import path from 'node:path';
import type {
  ConversationEvent,
  ConversationPart,
  ConversationQuestionItem,
  ConversationQuestionOption,
  ConversationRole,
  MessageUsage,
} from '@agent-workbench/shared';
import { pastedImageMediaType } from '../../paste-paths.js';
import { TRANSPORT_LIMITS, cut, type EventLimits } from '../transport-limits.js';
import { declaredScratchRoot, scratchRoot } from './paths.js';

/**
 * Envoltorios que escribe la CLI cuando el usuario le da una orden **a ella**.
 *
 * Un `/model`, un `/effort`, un `!git status`: la CLI los anota en el
 * transcript con estas etiquetas, y el modelo nunca los vio. Inventario de
 * esta instalacion, contando solo los mensajes que empiezan con la etiqueta:
 * `command-name` 21, `local-command-stdout` 21, `local-command-caveat` 20,
 * `bash-input` y `bash-stdout` 1 cada uno.
 *
 * `system-reminder` va aparte porque no es una orden sino contexto que
 * inyecta el arnes, pero se descarta por lo mismo: no lo escribio nadie.
 * `task-notification` (hito 32) es el aviso de una tarea en segundo plano:
 * su linea se descarta entera por `origin` (`isHumanOrigin`), y la etiqueta
 * queda aca por si una version de la CLI deja de escribir `origin`.
 */
const HARNESS_TAGS = [
  'system-reminder',
  'task-notification',
  'command-name',
  'command-message',
  'command-args',
  'local-command-stdout',
  'local-command-stderr',
  'local-command-caveat',
  'bash-input',
  'bash-stdout',
  'bash-stderr',
];

const HARNESS_BLOCK = new RegExp(`<(${HARNESS_TAGS.join('|')})>[\\s\\S]*?</\\1>`, 'g');

/**
 * El envoltorio con que la CLI marca lo que el usuario pego (medido con la
 * 2.1.296, 13-10-2026):
 *
 * ```
 * \n\n<pasted_content id="dff7">\n…lo pegado…\n</pasted_content id="dff7">\n
 * ```
 *
 * Las dos etiquetas llevan el mismo id, tambien la de cierre, y van cada una en
 * su linea. Un mensaje del cuadro de la app llega a la CLI como un pegado, asi
 * que uno largo queda envuelto **entero**: en el hilo salia con las dos
 * etiquetas a la vista, arriba y abajo de lo que el usuario escribio.
 *
 * Grupos: 1, el id; 2, lo pegado. Solo casa un par con el **mismo** id: una
 * etiqueta suelta, o un texto que las nombra sin cerrarlas, se queda como esta.
 */
const PASTED_CONTENT = /<pasted_content id="([0-9A-Za-z_-]{1,64})">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g;

/**
 * Saca del texto del usuario lo que inyecta el arnes y no escribio nadie.
 *
 * **Los comandos se quitan enteros, no se desenvuelven.** Hasta el hito 15 se
 * conservaba el nombre del comando —`/model` quedaba escrito en el hilo— y el
 * resultado eran cuatro tarjetas seguidas diciendo `/model`, `opus[1m]`,
 * `Set model to...`, `/effort`, en medio de la conversacion. Es ruido de la
 * herramienta, no del trabajo: eso se ve en la solapa CLI, que es donde el
 * comando se ejecuto. Un mensaje que era solo eso queda vacio y no genera
 * tarjeta, que es lo que hace el llamador con cualquier texto vacio.
 *
 * Sigue siendo quirurgica y no una purga de etiquetas: se quitan estos
 * envoltorios y nada mas. Un usuario que pega HTML tiene que ver su HTML, y
 * por eso lo que sobreviva al filtro se muestra igual — un mensaje con un
 * comando **y** texto propio conserva el texto propio.
 *
 * **Lo pegado se desenvuelve, no se quita** (`PASTED_CONTENT`): es lo que el
 * usuario mando, y lo unico que sobra son las dos etiquetas que le puso la CLI.
 * Va antes que los envoltorios del arnes, para que lo de adentro reciba el
 * mismo trato que cuando la etiqueta no existia.
 */
export function cleanUserText(raw: string): string {
  return raw.replace(PASTED_CONTENT, '$2').replace(HARNESS_BLOCK, '').trim();
}

/**
 * Si el `origin` de una linea dice que la escribio una persona.
 *
 * Sin `origin` es humana: las versiones viejas de la CLI no lo escribian y
 * todo lo que hay en el historial de antes es del usuario. Con `origin`, solo
 * `human` lo es; `task-notification`, o cualquier otro, es el arnes.
 */
function isHumanOrigin(origin: unknown): boolean {
  if (typeof origin !== 'object' || origin === null) return true;
  const kind = (origin as Record<string, unknown>)['kind'];
  return typeof kind !== 'string' || kind === 'human';
}

/**
 * `/compact` a secas, o con lo que se le pide que conserve.
 *
 * Desde la 2.1.305 la CLI escribe el comando **sin envoltorio**, en una linea
 * `user` propia antes de compactar, ademas del `command-name` de siempre
 * (medido el 20-10-2026: 3 casos en el historial desde septiembre, y ningun
 * otro comando escrito asi). Es la orden a la CLI, no un mensaje al modelo, y
 * en el hilo salia como si el usuario lo hubiera escrito (§4.12, §6.37). En su
 * lugar va el aviso de `compact_boundary` (`toCompactNotice`).
 */
const COMPACT_COMMAND = /^\/compact(?:\s|$)/;

function isCompactCommand(content: unknown): boolean {
  return typeof content === 'string' && COMPACT_COMMAND.test(content.trim());
}

/**
 * true si la linea es la marca de una compactacion de la conversacion
 * principal: `{"type":"system","subtype":"compact_boundary",…}`. Lo que sigue
 * en el archivo ya es el contexto resumido.
 */
export function isCompactBoundary(record: Record<string, unknown>): boolean {
  return (
    record['type'] === 'system' &&
    record['subtype'] === 'compact_boundary' &&
    record['isSidechain'] !== true
  );
}

/**
 * El aviso "Contexto compactado" en el lugar de la marca, como en las CLIs que
 * lo guardan como dato (§6.17): "automaticamente" si `compactMetadata.trigger`
 * es `auto`. Sin el, compactar con el boton no dejaba rastro en el hilo una vez
 * descartado el `/compact`.
 */
function toCompactNotice(record: Record<string, unknown>, lineNumber: number): ConversationEvent | null {
  if (!isCompactBoundary(record)) return null;
  const uuid = record['uuid'];
  const trigger = recordOf(record['compactMetadata'])?.['trigger'];
  return {
    eventId: typeof uuid === 'string' && uuid.length > 0 ? uuid : `line-${lineNumber}`,
    role: 'assistant',
    at: readTimestamp(record['timestamp']),
    parts: [{ kind: 'notice', notice: 'compacted', detail: trigger === 'auto' ? 'auto' : '' }],
    model: null,
    usage: null,
    effort: null,
    durationMs: null,
    queued: false,
  };
}

/** `message.usage`, con los nombres del JSONL pasados a los nuestros. */
function readUsage(value: unknown): MessageUsage | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;

  const read = (key: string): number => {
    const raw = record[key];
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
  };

  const usage: MessageUsage = {
    inputTokens: read('input_tokens'),
    outputTokens: read('output_tokens'),
    cacheCreationInputTokens: read('cache_creation_input_tokens'),
    cacheReadInputTokens: read('cache_read_input_tokens'),
  };

  // Un usage con todo en cero no es un usage: es una linea que no lo traia.
  const total =
    usage.inputTokens +
    usage.outputTokens +
    usage.cacheCreationInputTokens +
    usage.cacheReadInputTokens;
  return total > 0 ? usage : null;
}

/**
 * Aplana el contenido de un `tool_result`.
 *
 * Puede ser un string (382 casos) o un array de bloques (72), y adentro del
 * array hay `text`, `image` y `tool_reference`.
 */
function flattenToolResultContent(content: unknown): { text: string; imageCount: number } {
  if (typeof content === 'string') return { text: content, imageCount: 0 };
  if (!Array.isArray(content)) return { text: '', imageCount: 0 };

  const parts: string[] = [];
  let imageCount = 0;

  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const record = block as Record<string, unknown>;
    if (record['type'] === 'image') {
      imageCount += 1;
      continue;
    }
    if (record['type'] === 'text' && typeof record['text'] === 'string') {
      parts.push(record['text']);
    }
    // `tool_reference` y cualquier otro tipo se ignoran: no son contenido.
  }

  return { text: parts.join('\n'), imageCount };
}

/**
 * La herramienta con la que la CLI hace preguntas de eleccion.
 *
 * Se compara por nombre y es lo unico que se trata distinto: no hay una marca
 * en la linea que diga "esto espera una respuesta". Si la CLI la renombra,
 * la tarjeta vuelve a ser la generica y nada se rompe.
 */
const ASK_TOOL_NAME = 'AskUserQuestion';

/** Tope de texto por pregunta y por opcion. Una tarjeta, no un documento. */
const QUESTION_MAX_CHARS = 400;

function readQuestionOption(value: unknown): ConversationQuestionOption | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const label = record['label'];
  if (typeof label !== 'string' || label.length === 0) return null;
  const description = record['description'];
  return {
    label: cut(label, QUESTION_MAX_CHARS).text,
    description:
      typeof description === 'string' ? cut(description, QUESTION_MAX_CHARS).text : '',
  };
}

/**
 * Las preguntas del input de `AskUserQuestion`, o null si no tienen esa forma.
 *
 * **El orden de `options` no es cosmetico: es la respuesta.** La CLI numera las
 * opciones en pantalla siguiendo este array, y el numero es lo que se le manda
 * a la pty para elegir (ver `buildAnswerKeys` en `pty-input.ts`). Reordenarlas
 * en cualquier punto del camino elige otra cosa.
 */
function readQuestions(value: unknown): ConversationQuestionItem[] | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = (value as Record<string, unknown>)['questions'];
  if (!Array.isArray(raw) || raw.length === 0) return null;

  const questions: ConversationQuestionItem[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) return null;
    const record = entry as Record<string, unknown>;
    const question = record['question'];
    if (typeof question !== 'string' || question.length === 0) return null;
    if (!Array.isArray(record['options']) || record['options'].length === 0) return null;

    const options: ConversationQuestionOption[] = [];
    for (const option of record['options']) {
      const parsed = readQuestionOption(option);
      // Una opcion que no se entiende desplaza a todas las que le siguen, y
      // con ellas el numero que las elige. Se descarta la pregunta entera.
      if (parsed === null) return null;
      options.push(parsed);
    }

    const header = record['header'];
    questions.push({
      question: cut(question, QUESTION_MAX_CHARS).text,
      header: typeof header === 'string' ? cut(header, QUESTION_MAX_CHARS).text : '',
      multiSelect: record['multiSelect'] === true,
      options,
    });
  }
  return questions;
}

function toPart(
  block: unknown,
  role: ConversationRole,
  index: number,
  limits: EventLimits,
  pasted?: PastedImage[],
): ConversationPart | null {
  if (typeof block !== 'object' || block === null) return null;
  const record = block as Record<string, unknown>;

  switch (record['type']) {
    case 'text': {
      const raw = record['text'];
      if (typeof raw !== 'string') return null;
      let cleaned = role === 'user' ? cleanUserText(raw) : raw;
      // Las imagenes del cuadro que nombra el texto salen de el: las junta quien arma el evento (§4.9.2).
      if (pasted !== undefined) {
        const taken = takePastedImages(cleaned);
        pasted.push(...taken.images);
        cleaned = taken.text;
      }
      if (cleaned.length === 0) return null;
      const { text, truncated } = cut(cleaned, limits.textMaxChars);
      return { kind: 'text', text, truncated };
    }

    /*
      El contenido del razonamiento no esta en el JSONL: solo la firma. Se deja
      la marca de que hubo, sin prometer un texto que no existe.

      **Salvo la nota para el usuario** (§4.9). Desde la CLI 2.1.278, alrededor
      de uno de cada diez bloques trae texto, y no es el razonamiento: es un
      aviso corto de lo que el agente encontro o va a hacer ("Encontre la
      causa: …"), en una linea propia detras de la del razonamiento vacio del
      mismo mensaje. La CLI lo dibuja como un mensaje mas, y aca va como texto:
      descartado con el resto del razonamiento, el hilo se lo perdia.
    */
    case 'thinking': {
      const raw = record['thinking'];
      const note = typeof raw === 'string' ? raw.trim() : '';
      if (note.length === 0) return { kind: 'thinking' };
      const { text, truncated } = cut(note, limits.textMaxChars);
      return { kind: 'text', text, truncated };
    }
    case 'redacted_thinking':
      return { kind: 'thinking' };

    case 'tool_use': {
      const toolUseId = record['id'];
      const name = record['name'];
      if (typeof toolUseId !== 'string' || typeof name !== 'string') return null;

      // Una pregunta de eleccion se estructura aca, donde el input esta
      // entero: el recorte de abajo la partiria a la mitad y el navegador no
      // podria parsearla. Si no tiene la forma esperada cae a la tarjeta
      // generica, que muestra exactamente lo que mostraba antes.
      if (name === ASK_TOOL_NAME) {
        const questions = readQuestions(record['input']);
        if (questions !== null) return { kind: 'question', toolUseId, questions };
      }

      let serialized: string;
      try {
        serialized = JSON.stringify(record['input'], null, 2) ?? '';
      } catch {
        // Entradas con referencias circulares no deberian existir, pero una
        // tarjeta sin entrada es mejor que un evento perdido.
        serialized = '';
      }
      const { text, truncated } = cut(serialized, limits.toolInputMaxChars);
      return { kind: 'tool-call', toolUseId, name, input: text, truncated };
    }

    /*
      Una imagen del usuario. Viaja la referencia, nunca los bytes: el bloque
      trae base64 de cientos de KB y esto se manda con cada evento. El contenido
      se pide aparte, y solo si alguien mira la miniatura.

      Esta es la que deja `Alt+V` en la solapa CLI. La otra forma —la que usa el
      cuadro de escritura— no es un bloque sino una linea aparte, y sale por
      `toUserImageAttachment`.
    */
    case 'image': {
      const source = record['source'];
      if (typeof source !== 'object' || source === null) return null;
      const mediaType = (source as Record<string, unknown>)['media_type'];
      return {
        kind: 'image',
        index,
        mediaType: typeof mediaType === 'string' ? mediaType : 'image/png',
        source: 'content',
      };
    }

    case 'tool_result': {
      const toolUseId = record['tool_use_id'];
      if (typeof toolUseId !== 'string') return null;
      const flat = flattenToolResultContent(record['content']);
      const { text, truncated } = cut(flat.text, limits.toolResultMaxChars);
      return {
        kind: 'tool-result',
        toolUseId,
        text,
        isError: record['is_error'] === true,
        truncated,
        imageCount: flat.imageCount,
      };
    }

    default:
      return null;
  }
}

/** Epoch ms del `timestamp` ISO, o 0 si la linea no lo trae. */
export function readTimestamp(value: unknown): number {
  if (typeof value !== 'string') return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Un mensaje escrito mientras el agente ya estaba trabajando.
 *
 * **No es una linea `user`, y por eso no se veia.** Lo que la CLI escribe
 * cuando uno teclea con el agente en marcha son tres lineas distintas, medidas
 * sobre el archivo real donde el usuario reporto el bug:
 *
 * ```
 * 409 queue-operation  {"operation":"enqueue","content":"Ya esta activa la vpn…"}
 * 411 queue-operation  {"operation":"remove","reason":"absorbed_mid_turn",…}
 * 413 attachment       {"attachment":{"type":"queued_command","prompt":"Ya esta…",
 *                       "commandMode":"prompt","origin":{"kind":"human"}}}
 * ```
 *
 * De las tres se dibuja **esta**, y el conteo de la instalacion dice por que:
 * 69 `enqueue`, 39 `dequeue`, 26 `absorbed_mid_turn` y **26**
 * `queued_command`. Los 39 que salen por `dequeue` arrancan un turno propio y
 * ya llegan como linea `user` normal; dibujar tambien su `enqueue` los
 * mostraria dos veces. Los absorbidos a mitad de turno son exactamente los que
 * hoy no se ven, y son exactamente los que dejan un `queued_command`.
 *
 * Va en la posicion del archivo, que es donde el agente lo vio, no donde se
 * tecleo. Es lo mismo que hace la CLI en su propia pantalla.
 *
 * **El filtro es por `commandMode`**, no por `origin`: de los 26, veinte son
 * `task-notification` —avisos que se manda el propio agente— y seis son
 * `prompt` con `origin.kind: "human"`. `commandMode` es el que separa las dos
 * cosas; `origin` se comprueba solo si viene, para que una version futura que
 * lo deje de escribir no haga desaparecer el mensaje otra vez.
 *
 * **Sus imagenes no llegan adjuntas.** Un mensaje del cuadro nombra cada
 * imagen pegada por ruta, y en una linea `user` la CLI la adjunta ella
 * (`toUserImageAttachment`; desde la 2.1.312, no siempre todas: §4.9.2).
 * Encolado, no: el agente recibe el texto con la ruta y la abre con `Read`, si
 * quiere. Por eso cada `@"ruta"` de una imagen pegada se vuelve una parte
 * `pasted` y sale del texto, como sale el de un adjunto; los bytes los busca
 * `loadConversationImage`.
 */
function toQueuedUserEvent(
  record: Record<string, unknown>,
  lineNumber: number,
  limits: EventLimits,
): ConversationEvent | null {
  const attachment = record['attachment'];
  if (typeof attachment !== 'object' || attachment === null) return null;
  const attachmentRecord = attachment as Record<string, unknown>;
  if (attachmentRecord['type'] !== 'queued_command') return null;
  if (attachmentRecord['commandMode'] !== 'prompt') return null;

  if (!isHumanOrigin(attachmentRecord['origin'])) return null;

  const prompt = attachmentRecord['prompt'];
  if (typeof prompt !== 'string') return null;
  const { text: cleaned, images } = takePastedImages(cleanUserText(prompt));

  // Las imagenes primero, como en un mensaje con adjuntos.
  const parts: ConversationPart[] = images.map((image, index) => ({
    kind: 'image',
    index,
    mediaType: image.mediaType,
    source: 'pasted',
  }));
  if (cleaned.length > 0) {
    const { text, truncated } = cut(cleaned, limits.textMaxChars);
    parts.push({ kind: 'text', text, truncated });
  }
  if (parts.length === 0) return null;

  const uuid = record['uuid'];

  return {
    eventId: typeof uuid === 'string' && uuid.length > 0 ? uuid : `line-${lineNumber}`,
    role: 'user',
    // El `timestamp` de la linea es el de cuando se escribio, no el de cuando
    // se absorbio. Es el que corresponde: es cuando el usuario lo mando.
    at: readTimestamp(record['timestamp'] ?? attachmentRecord['timestamp']),
    parts,
    model: null,
    usage: null,
    effort: null,
    durationMs: null,
    queued: true,
  };
}

// ---------------------------------------------------------------------------
// La otra forma de las imagenes del usuario
// ---------------------------------------------------------------------------

/**
 * Una imagen que la CLI adjunto por ruta, y que vive en su **propia linea**.
 *
 * Es lo que deja el cuadro de escritura. Al mandar una imagen no se le pasan
 * los bytes a la CLI: se le nombra la ruta del archivo (§5.3,
 * `fileReference`), y la CLI la lee y la adjunta ella. Lo que escribe en el
 * JSONL son dos lineas y no una:
 *
 * ```
 * 6  user        {"message":{"content":"@\"C:\\…\\pegada-2.png\" compartir…"}}
 * 7  attachment  {"parentUuid":"6c33dd3f-…","attachment":{"type":"file",
 *                 "filename":"C:\\…\\pegada-2.png",
 *                 "content":{"type":"image","file":{"base64":"iVBORw0…",
 *                 "type":"image/png"}}}}
 * ```
 *
 * **Con dos imagenes, la segunda cuelga de la primera.** Es lo que rompia la
 * miniatura de la segunda, y no se ve hasta que se miran los `parentUuid`
 * seguidos:
 *
 * ```
 * 1323 user        uuid=06511bc8   @"…pegada-6.png" @"…pegada-7.png" pero yo…
 * 1324 attachment  parent=06511bc8  uuid=e7e2efda   pegada-6.png
 * 1325 attachment  parent=e7e2efda  <- el adjunto anterior   pegada-7.png
 * ```
 *
 * Remedido sobre los 39 adjuntos de imagen de la instalacion: 34 cuelgan de una
 * linea `user` y **5 de otro adjunto**, y los 39 estan a una linea de su padre.
 * La distancia igual no se usa —se sigue el `parentUuid`, que es el unico dato
 * que lo dice de verdad— asi que quien aplica el adjunto tiene que saber
 * recorrer la cadena hasta el mensaje. De ahi `attachmentId`.
 *
 * Sin bytes, igual que la otra forma: viaja la referencia y el contenido se
 * pide aparte (`loadConversationImage`).
 */
export interface UserImageAttachment {
  /** `uuid` de la propia linea, que es de quien puede colgar la siguiente. */
  attachmentId: string;
  /** `uuid` del mensaje **o del adjunto anterior** del que cuelga. */
  eventId: string;
  mediaType: string;
  /**
   * La ruta con la que la CLI la adjunto.
   *
   * Es lo que se busca en el texto del mensaje para sacarlo de ahi: sin esto,
   * el hilo muestra un `@"C:\Users\…\pegada-2-7b3a5273.png"` de sesenta
   * caracteres donde deberia haber una miniatura.
   */
  filename: string;
}

export function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Lee una linea `attachment` de imagen, o null si no lo es.
 *
 * Se exige el `base64`: sin bytes no hay miniatura que dibujar, y una
 * referencia que no se puede resolver deja un "cargando imagen…" para siempre.
 * Cualquier otra forma devuelve null y la linea se sigue ignorando como hasta
 * ahora — desconocido no rompe (§4.4).
 */
export function toUserImageAttachment(
  record: Record<string, unknown>,
): UserImageAttachment | null {
  if (record['type'] !== 'attachment') return null;
  if (record['isSidechain'] === true) return null;

  const attachment = recordOf(record['attachment']);
  if (attachment === null || attachment['type'] !== 'file') return null;

  const content = recordOf(attachment['content']);
  if (content === null || content['type'] !== 'image') return null;

  const file = recordOf(content['file']);
  if (file === null) return null;
  const base64 = file['base64'];
  if (typeof base64 !== 'string' || base64.length === 0) return null;

  const eventId = record['parentUuid'];
  if (typeof eventId !== 'string' || eventId.length === 0) return null;

  const attachmentId = record['uuid'];
  const mediaType = file['type'];
  const filename = attachment['filename'] ?? attachment['displayPath'];

  return {
    attachmentId: typeof attachmentId === 'string' ? attachmentId : '',
    eventId,
    mediaType: typeof mediaType === 'string' && mediaType.length > 0 ? mediaType : 'image/png',
    filename: typeof filename === 'string' ? filename : '',
  };
}

/** Una ruta comparable: los separadores dan igual, y Windows no distingue caja. */
function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').toLowerCase();
}

function baseNameOf(value: string): string {
  const slash = value.lastIndexOf('/');
  return slash === -1 ? value : value.slice(slash + 1);
}

/**
 * Saca del texto la referencia `@ruta` que nombra a un adjunto ya resuelto.
 *
 * **Se quita el envoltorio, no el mensaje** (§4.12). Solo se borra el token que
 * nombra a *este* adjunto; si no hay ninguno que case, el texto sale intacto.
 * Un `@"foto.png"` que la CLI no llego a adjuntar se sigue viendo, que es lo
 * correcto: ahi no hay miniatura que lo reemplace.
 *
 * La comparacion es tolerante porque el `filename` del adjunto viene
 * normalizado por la CLI y lo tecleado no. Medido sobre los 17 adjuntos de la
 * instalacion: 14 casan literal, y los 3 que no son rutas escritas a mano con
 * `/` o relativas (`@red.png`). Por eso hay dos vueltas — ruta completa y, si
 * no, nombre de archivo—: lo que manda esta app siempre cae en la primera.
 */
export function stripFileReference(text: string, filename: string): string {
  if (filename.length === 0) return text;

  const target = normalizePath(filename);
  const targetBase = baseNameOf(target);

  // `@"con espacios"` o `@sin-espacios`, y siempre al principio o tras un
  // blanco: sin eso, el `@` de un correo entraria en el reparto.
  const tokens = /(^|\s)@(?:"([^"]*)"|(\S+))/g;

  for (const round of [0, 1]) {
    tokens.lastIndex = 0;
    let match = tokens.exec(text);
    while (match !== null) {
      const raw = match[2] ?? match[3] ?? '';
      const candidate = normalizePath(raw);
      const hit = round === 0 ? candidate === target : baseNameOf(candidate) === targetBase;
      if (hit && raw.length > 0) {
        const lead = match[1] ?? '';
        const start = match.index + lead.length;
        const end = match.index + match[0].length;
        const before = text.slice(0, start);
        // El hueco no puede dejar dos blancos pegados donde habia uno.
        const after = /[ \t]$/.test(before) ? text.slice(end).replace(/^[ \t]/, '') : text.slice(end);
        return `${before}${after}`.trim();
      }
      match = tokens.exec(text);
    }
  }
  return text;
}

/** Si dos rutas nombran el mismo archivo, sin mirar el disco: separadores y caja dan igual. */
export function sameFilePath(a: string, b: string): boolean {
  return normalizePath(a) === normalizePath(b);
}

/** Una imagen del cuadro que un texto nombra por `@"ruta"`. */
export interface PastedImage {
  path: string;
  mediaType: string;
}

/**
 * Las imagenes pegadas en el cuadro que nombra un texto, en orden, y el texto
 * sin sus `@"ruta"`.
 *
 * Solo las que tienen la forma de una de `PasteStore` (`pastedImageMediaType`):
 * un `@docs/captura.png` tecleado a mano sigue siendo texto, porque nada
 * garantiza que haya bytes que mostrar en su lugar.
 */
export function takePastedImages(text: string): {
  text: string;
  images: PastedImage[];
} {
  const images: PastedImage[] = [];
  const tokens = /(^|\s)@(?:"([^"]*)"|(\S+))/g;
  let match = tokens.exec(text);
  while (match !== null) {
    const raw = match[2] ?? match[3] ?? '';
    const mediaType = pastedImageMediaType(raw);
    if (mediaType !== null) images.push({ path: raw, mediaType });
    match = tokens.exec(text);
  }

  let rest = text;
  for (const image of images) rest = stripFileReference(rest, image.path);
  return { text: rest, images };
}

/**
 * Las rutas de las imagenes pegadas de una linea `queued_command`, en el orden
 * de sus partes `pasted` (`toQueuedUserEvent`). [] si la linea no es una.
 */
export function queuedPastedImages(record: Record<string, unknown>): string[] {
  const attachment = recordOf(record['attachment']);
  if (attachment === null || attachment['type'] !== 'queued_command') return [];
  const prompt = attachment['prompt'];
  if (typeof prompt !== 'string') return [];
  return takePastedImages(cleanUserText(prompt)).images.map((image) => image.path);
}

/**
 * Las rutas de las imagenes del cuadro de una linea, en el orden de sus partes
 * `pasted`: las de un `queued_command` (§4.4.1) o las de un mensaje del
 * usuario (§4.9.2), con el mismo recorrido con que `toConversationEvent` arma
 * esas partes. [] si la linea no trae ninguna.
 */
export function pastedImagePaths(record: Record<string, unknown>): string[] {
  if (record['type'] === 'attachment') return queuedPastedImages(record);
  if (record['type'] !== 'user') return [];
  const content = recordOf(record['message'])?.['content'];
  if (typeof content === 'string') return takePastedImages(cleanUserText(content)).images.map((image) => image.path);
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    const text = recordOf(block);
    const raw = text?.['type'] === 'text' ? text['text'] : null;
    return typeof raw === 'string' ? takePastedImages(cleanUserText(raw)).images.map((image) => image.path) : [];
  });
}

/**
 * Una linea ya parseada a objeto -> evento, o null si no corresponde mostrarla.
 *
 * `lineNumber` solo se usa para fabricar un id cuando la linea no trae `uuid`.
 * `limits`: los topes de cada parte; los de transporte salvo que se lea para la
 * copia propia (hito 28).
 */
export function toConversationEvent(
  record: Record<string, unknown>,
  lineNumber: number,
  limits: EventLimits = TRANSPORT_LIMITS,
): ConversationEvent | null {
  const type = record['type'];

  // Ruido interno del arnes: no lo escribio ni el usuario ni el modelo.
  if (record['isMeta'] === true) return null;
  if (record['isVisibleInTranscriptOnly'] === true) return null;
  // Las ramas de subagente son otra conversacion; mezclarlas confunde el hilo.
  if (record['isSidechain'] === true) return null;

  // El unico `attachment` que es un mensaje de alguien. El resto son avisos
  // del arnes y siguen ignorandose en silencio (§4.4).
  if (type === 'attachment') return toQueuedUserEvent(record, lineNumber, limits);

  // De las lineas `system`, solo la marca de una compactacion se ve: como aviso.
  if (type === 'system') return toCompactNotice(record, lineNumber);

  if (type !== 'user' && type !== 'assistant') return null;

  // Una linea `user` que no escribio el usuario (hito 32). El aviso de que
  // termino una tarea en segundo plano llega como linea `user` con
  // `origin.kind: "task-notification"` y `promptSource: "system"`, y se
  // dibujaba como si lo hubiera escrito el. Medido en esta instalacion: 58
  // lineas asi, todas con esa marca; las humanas traen `human` o no traen
  // `origin` (las versiones viejas de la CLI no lo escribian). Se mira solo
  // `origin.kind`, como en `toQueuedUserEvent`: `promptSource` es redundante.
  if (type === 'user' && !isHumanOrigin(record['origin'])) return null;

  const message = record['message'];
  if (typeof message !== 'object' || message === null) return null;
  const messageRecord = message as Record<string, unknown>;

  const role: ConversationRole = type;
  const content = messageRecord['content'];
  if (role === 'user' && isCompactCommand(content)) return null;

  const parts: ConversationPart[] = [];
  // §4.9.2: las imagenes del cuadro que nombra un mensaje del usuario.
  const pasted: PastedImage[] = [];
  if (typeof content === 'string') {
    let cleaned = content;
    if (role === 'user') {
      const taken = takePastedImages(cleanUserText(content));
      pasted.push(...taken.images);
      cleaned = taken.text;
    }
    if (cleaned.length > 0) {
      const { text, truncated } = cut(cleaned, limits.textMaxChars);
      parts.push({ kind: 'text', text, truncated });
    }
  } else if (Array.isArray(content)) {
    content.forEach((block, index) => {
      const part = toPart(block, role, index, limits, role === 'user' ? pasted : undefined);
      if (part !== null) parts.push(part);
    });
  }

  /*
    Cada imagen del cuadro es una parte `pasted` desde el principio, antes del
    texto, y su `@"ruta"` sale de el. Hasta la 2.1.311 la CLI las adjuntaba
    todas; desde la 2.1.312 a veces adjunta una sola (§4.9.2), y la que no
    quedaba como sesenta caracteres de ruta sin miniatura. La que si adjunta la
    reemplaza el seguidor cuando llega su linea (`applyImageAttachment`); la
    que no, se ve igual que una encolada (§4.4.1): del archivo de lo pegado o del
    `Read` del agente.
  */
  parts.unshift(
    ...pasted.map((image, index): ConversationPart => ({ kind: 'image', index, mediaType: image.mediaType, source: 'pasted' })),
  );

  // Un mensaje que quedo sin nada visible no genera tarjeta.
  if (parts.length === 0) return null;

  const uuid = record['uuid'];
  const model = messageRecord['model'];
  // `effort` vive en la raiz de la linea, no dentro de `message`.
  const effort = record['effort'];

  return {
    eventId: typeof uuid === 'string' && uuid.length > 0 ? uuid : `line-${lineNumber}`,
    role,
    at: readTimestamp(record['timestamp']),
    parts,
    model: typeof model === 'string' ? model : null,
    usage: readUsage(messageRecord['usage']),
    effort: typeof effort === 'string' && effort.length > 0 ? effort : null,
    // Lo completa la linea `system/turn_duration` que viene despues.
    durationMs: null,
    // Un mensaje que llego como linea `user` arranco su propio turno.
    queued: false,
  };
}

/**
 * Las refs de los documentos que esta linea nombra.
 *
 * Hasta el hito 30 esto era `toPlanFileName` y devolvia como mucho un nombre,
 * el de un plan de `~/.claude/plans/`. El pedido del usuario que lo cambio es
 * concreto: su plan estaba en `D:\Mi App\plans\plan-de-sincronizacion.md` —el
 * agente lo escribio **dentro del proyecto**, que es lo que su `CLAUDE.md`
 * pide cuando el plan es largo— y la solapa decia que la conversacion no habia
 * escrito ninguno. Para el panel ese archivo no existia.
 *
 * Ahora se reconocen **tres** origenes, y la ref lleva cual (`PlanOrigin`):
 *
 *  1. `cli:<archivo>` — `~/.claude/plans/`. Lo anuncian dos formas distintas,
 *     y las dos hacen falta. Medido sobre los archivos de esta instalacion:
 *
 *     - una linea `attachment` con `plan_mode` o `plan_mode_exit`, que trae
 *       `planFilePath` (ocho casos, los ocho con la ruta):
 *
 *       ```
 *       {"type":"attachment","attachment":{"type":"plan_mode",
 *         "planFilePath":"C:\\Users\\…\\.claude\\plans\\virtual-chasing-peacock.md",
 *         "planExists":false}}
 *       ```
 *
 *     - un `tool_use` de `Write` a esa misma carpeta. Es lo que hizo la sesion
 *       que motivo el panel: **no** tiene ninguna linea `plan_mode`.
 *
 *  2. `tmp:<relativa>` — un `.md` escrito en la carpeta temporal de **esta**
 *     sesion. Es donde viven las especificaciones de los hitos 23 a 25 de este
 *     mismo repositorio. Desde el 21-12-2026, la que la conversacion anuncio
 *     (`target.scratchRoots`, `scratchRootOf`), y si no, `scratchRoot`: la CLI
 *     cambio el nombre de esa carpeta en la 2.1.330 (§4.18).
 *
 *  3. `proj:<relativa>` — un `.md` escrito dentro del `cwd` de la pestana.
 *
 * Tres reglas que no son evidentes:
 *
 *  - **Solo `Write`, nunca `Edit`.** Escribir un archivo entero es crear un
 *    documento; editarlo es trabajar en el proyecto. Si `Edit` contara,
 *    `CHECKLIST.md`, `README.md` y el propio `CLAUDE.md` aparecerian en la
 *    solapa cada vez que el agente los toca.
 *  - **`file_path` puede ser relativo**, y se resuelve contra el `cwd` de la
 *    sesion antes de decidir en que raiz cae.
 *  - **Las raices se prueban en orden**: planes, temporal, proyecto. La
 *    temporal va antes que el proyecto porque un `cwd` que estuviera adentro
 *    de la temporal haria ambigua la ref, y un documento con dos origenes
 *    posibles es un documento que se lista dos veces.
 *
 * Devuelve **refs**, no rutas: la raiz de cada origen la pone el servidor, y
 * `plans-store.ts` la vuelve a resolver con el guardia de rutas antes de abrir
 * nada (CLAUDE.md 2.4).
 */
export function toPlanRefs(record: Record<string, unknown>, target: DocumentTarget): string[] {
  const attachment = recordOf(record['attachment']);
  if (attachment !== null) {
    const type = attachment['type'];
    if (type === 'plan_mode' || type === 'plan_mode_exit') {
      const name = planFileNameOf(attachment['planFilePath']);
      return name === null ? [] : [`cli:${name}`];
    }
  }

  if (record['type'] !== 'assistant') return [];
  const message = recordOf(record['message']);
  if (message === null) return [];
  const content = message['content'];
  if (!Array.isArray(content)) return [];

  const refs: string[] = [];
  for (const block of content) {
    const blockRecord = recordOf(block);
    if (blockRecord === null || blockRecord['type'] !== 'tool_use') continue;
    if (blockRecord['name'] !== 'Write') continue;
    const input = recordOf(blockRecord['input']);
    if (input === null) continue;
    const ref = documentRefOf(input['file_path'], target);
    if (ref !== null && !refs.includes(ref)) refs.push(ref);
  }

  return refs;
}

/**
 * La ref de un `.md` escrito por un `Write`, o null.
 *
 * Decide **por la forma de la ruta**, sin tocar el disco: el seguidor corre en
 * cada lectura del JSONL y no puede hacer un `stat` por linea. Lo que existe
 * de verdad lo dice `describePlans` despues, y lo que resuelve fuera de su
 * raiz lo para el guardia de rutas al abrirlo.
 */
function documentRefOf(value: unknown, target: DocumentTarget): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;

  const plan = planFileNameOf(value);
  if (plan !== null) return `cli:${plan}`;

  if (!value.toLowerCase().endsWith('.md')) return null;
  if (value.includes('\u0000')) return null;
  if (target.cwd.length === 0) return null;

  // Relativa: es relativa al `cwd` de la sesion, que es donde corre la CLI.
  const absolute = path.isAbsolute(value) ? value : path.resolve(target.cwd, value);

  for (const root of scratchRootsOf(target)) {
    const inScratch = relativeInside(root, absolute);
    if (inScratch !== null) return `tmp:${inScratch}`;
  }

  const inProject = relativeInside(target.cwd, absolute);
  return inProject === null ? null : `proj:${inProject}`;
}

/**
 * La pestana cuyos documentos se reconocen (hito 31), con las carpetas
 * temporales que la conversacion anuncio, de la mas nueva a la mas vieja.
 */
export interface DocumentTarget {
  cwd: string;
  sessionId: string;
  scratchRoots?: readonly string[];
}

/**
 * Las carpetas temporales donde un `.md` cuenta como de esta sesion, en el
 * orden en que se prueban: las que anuncio la conversacion (§4.18) y, al
 * final, la que se calcula, que es la de las versiones anteriores a la 2.1.330.
 */
export function scratchRootsOf(target: DocumentTarget): string[] {
  const roots = [...(target.scratchRoots ?? [])];
  if (target.cwd.length > 0 && target.sessionId.length > 0) roots.push(scratchRoot(target.cwd, target.sessionId));
  return roots;
}

/**
 * La carpeta temporal que anuncia una linea `environment` (§4.18), o null si la
 * linea es otra o no trae una con forma. La CLI la escribe al empezar y al
 * reanudar, con lo que una conversacion retomada con otra version puede tener
 * mas de una.
 *
 * ```
 * {"type":"attachment","attachment":{"type":"environment","snapshot":{
 *   "workingDirectory":"D:\\…","scratchpadDirectory":"C:\\…\\Temp\\claude\\s\\…\\scratchpad"}}}
 * ```
 */
export function scratchRootOf(record: Record<string, unknown>): string | null {
  if (record['type'] !== 'attachment') return null;
  const attachment = recordOf(record['attachment']);
  if (attachment === null || attachment['type'] !== 'environment') return null;
  const snapshot = recordOf(attachment['snapshot']);
  return snapshot === null ? null : declaredScratchRoot(snapshot['scratchpadDirectory']);
}

/**
 * La ruta de `absolute` relativa a `root`, en formato posix, o null si cae
 * fuera.
 *
 * Es una comprobacion **sintactica**, con las mayusculas de Windows tratadas
 * como las trata el disco. No reemplaza al guardia de rutas: los enlaces los
 * resuelve `resolveInside` cuando se va a leer de verdad.
 */
function relativeInside(root: string, absolute: string): string | null {
  const relative = path.relative(root, absolute);
  if (relative.length === 0) return null;
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    if (process.platform !== 'win32') return null;
    // NTFS no distingue mayusculas: `D:\Mi App` y `d:\mi app` son la misma
    // carpeta, y `path.relative` las da por distintas.
    const lower = path.relative(root.toLowerCase(), absolute.toLowerCase());
    if (lower.length === 0 || lower.startsWith('..') || path.isAbsolute(lower)) return null;
    return lower.split(path.sep).join('/');
  }
  return relative.split(path.sep).join('/');
}

/**
 * El nombre del archivo, si la ruta esta dentro de la carpeta de planes.
 *
 * Se compara el tramo `.claude/plans/` y se acepta un solo segmento detras:
 * cualquier otra cosa —un `..`, una subcarpeta, una ruta de otro lado— no es un
 * plan de la CLI y devuelve null. La comparacion tolera los dos separadores
 * porque el JSONL de Windows trae `\\` y el de macOS `/`.
 */
function planFileNameOf(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const normalized = value.replace(/\\/g, '/');
  const marker = '/.claude/plans/';
  const at = normalized.toLowerCase().lastIndexOf(marker);
  if (at === -1) return null;

  const name = normalized.slice(at + marker.length);
  if (name.length === 0 || name.includes('/')) return null;
  if (name === '.' || name === '..') return null;
  return name;
}

/**
 * Cuanto duro un turno, si la linea lo dice.
 *
 * La CLI escribe `{"type":"system","subtype":"turn_duration","durationMs":...}`
 * con `parentUuid` apuntando al ultimo mensaje del turno. Medido sobre 50
 * casos de esta instalacion: **siempre** apunta a un `assistant` y **siempre**
 * esta en la linea inmediatamente siguiente.
 *
 * Se lee de ahi y no se calcula restando marcas de tiempo: la resta entre el
 * mensaje del usuario y la respuesta incluye el rato que el usuario tardo en
 * mandar el siguiente, y da numeros que no significan nada.
 */
export function toTurnDuration(
  record: Record<string, unknown>,
): { eventId: string; durationMs: number } | null {
  if (record['type'] !== 'system' || record['subtype'] !== 'turn_duration') return null;
  const eventId = record['parentUuid'];
  const durationMs = record['durationMs'];
  if (typeof eventId !== 'string' || eventId.length === 0) return null;
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return null;
  return { eventId, durationMs };
}
