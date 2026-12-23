/**
 * La caja de Codex y lo que dibuja debajo de ella (23-12-2026, §10.27).
 *
 * ```
 * › hola que tal                                 la caja
 *                                                siempre un renglon en blanco
 *   GPT-6-Luna default ·                         la linea de estado, partida si no entra
 *   ~\Projects\Partners and suppliers\Online
 *   Store 2026 · titulo del hilo
 *   ← for agents · ? for shortcuts               una fila de atajos y avisos
 * ```
 *
 * El pie es lo que dice que la caja esta ahi y no hay un dialogo encima, y hasta
 * el 23-12-2026 se buscaba en una sola fila: ` · C:\...` o `? for shortcuts`.
 * Medido con la 0.172 (`docs/herramientas/codex-pie/`) y leido en su codigo
 * publico hasta la 0.180, no alcanza:
 *
 *  - **Desde la 0.170 la linea de estado se parte** en vez de recortarse. Con una
 *    carpeta de ruta larga, o a las 45 columnas de un telefono, ninguna fila tiene
 *    ` · ` y la carpeta juntas. Ocupa hasta cuatro filas con la de los atajos.
 *  - **`/statusline` la cambia o la apaga**: puede no nombrar la carpeta.
 *  - **La fila de los atajos cambia sola**: sin nada escrito dice `? for
 *    shortcuts`, que angosto, en modo plan o con un aviso no entra; con algo
 *    escrito queda vacia, o dice `tab to queue message` si el agente trabaja.
 *  - **Un mensaje largo la tapa**: la caja crece hasta el 60 % de la pantalla y se
 *    queda sin pie, con una `↑` en el margen si sigue hacia arriba.
 *
 * Lo que no cambia es la forma: un bloque de filas seguidas al final, aparte de
 * la caja por un renglon en blanco. Donde ese bloque no dice nada que se conozca
 * no se puede saber si es la caja, y ahi decide lo escrito en ella (`showsWritten`).
 */

/** La marca de la caja. La llevan tambien la opcion elegida de un menu y, atenuada, los mensajes ya mandados. */
export const COMPOSER_MARK = /^\s*›(?:\s|$)/;

/** La opcion elegida de un menu: su numero o su casilla. Tambien puede ser lo escrito en la caja ("1. Revisa..."). */
export const MARKED_OPTION = /^\s*›\s+(?:\d+\.|\[[ x-]\])\s/;

/** Cuantas filas ocupa el pie como mucho, contando la de los atajos (`FooterLayout` de la 0.172 y la 0.180). */
const MAX_FOOT_ROWS = 4;

/** Una carpeta como la escribe la linea de estado, sola o detras de otro dato. */
const FOLDER = /(?:^|\s·\s)(?:[A-Za-z]:[\\/]|\/|~(?:[\\/\s]|$)|\\\\)/;

/** Lo que Codex escribe debajo de su caja con la linea de estado que sea: atajos, el modo, un aviso o el contexto que queda. */
const HINT =
  /\? for shortcuts|← for agents|\? \/ esc close|tab to queue message|again to (?:edit previous message|quit)|Plan mode|⚠ \d+(?: warnings?)?(?: · |$)|\d+% context left/;

/** Una fila que sola ya es un pie, aunque no este aparte de la caja. Es como se buscaba antes. */
const FOOT_ROW = /^\s*(?:← for agents · )?\? for shortcuts\s*$|^\s*\S.*\s·\s(?:[A-Za-z]:[\\/]|\/|~(?:[\\/]|$))/;

/** La conversacion abierta para volver atras (§10.26): la ultima fila de la pantalla. */
const BROWSING = /^\s*Browsing\b.*↵ rewind/;

const isBlank = (line: string | undefined): boolean => line === undefined || line.trim() === '';

/** La fila de la caja: la ultima con su marca, o -1. */
export function composerRow(lines: readonly string[]): number {
  let row = lines.length - 1;
  while (row >= 0 && !COMPOSER_MARK.test(lines[row] ?? '')) row -= 1;
  return row;
}

export interface ComposerFoot {
  /** Su primera fila. */
  readonly row: number;
  /**
   * true si dice algo de Codex: sus atajos, un modo, un aviso o la carpeta.
   * false: una linea de estado del usuario, el final de un mensaje que tapa el
   * pie, o los atajos de un dialogo que no se conoce.
   */
  readonly known: boolean;
}

/** El bloque de filas del final, si esta aparte de lo que empieza en `marker`. */
export function composerFoot(lines: readonly string[], marker: number): ComposerFoot | null {
  let end = lines.length - 1;
  while (end > marker && isBlank(lines[end])) end -= 1;
  let above = end;
  while (above > marker && !isBlank(lines[above])) above -= 1;
  if (above <= marker || end - above > MAX_FOOT_ROWS) return null;
  const rows = lines.slice(above + 1, end + 1).map((line) => line.trim());
  // La carpeta se busca en las filas juntas: el corte puede caer en cualquier parte.
  return { row: above + 1, known: rows.some((row) => HINT.test(row) || BROWSING.test(row)) || FOLDER.test(rows.join(' ')) };
}

/** Donde termina la caja: la primera fila de su pie, o null si no se reconoce ninguno. */
export function composerEnd(lines: readonly string[], marker: number): number | null {
  const foot = composerFoot(lines, marker);
  if (foot?.known === true) return foot.row;
  const row = lines.findIndex((line, index) => index > marker && FOOT_ROW.test(line));
  return row < 0 ? null : row;
}

/**
 * Las ultimas filas con algo: ocho, y las que el pie ocupe de mas, para que uno
 * de cuatro no esconda el aviso de que el agente trabaja.
 */
export function bottomRows(lines: readonly string[]): string[] {
  const filled = (rows: readonly string[]): string[] => rows.filter((line) => !isBlank(line));
  const marker = composerRow(lines);
  const foot = marker < 0 ? null : composerFoot(lines, marker);
  const extra = foot === null ? 0 : Math.max(0, filled(lines.slice(foot.row)).length - 2);
  return filled(lines).slice(-(8 + extra));
}

/** true con la conversacion abierta para volver atras: sus letras son teclas, y Enter vuelve. */
export function codexBrowsing(lines: readonly string[]): boolean {
  let last = lines.length - 1;
  while (last >= 0 && isBlank(lines[last])) last -= 1;
  return BROWSING.test(lines[last] ?? '');
}

/** Lo que Codex dibuja en vez de lo pegado: una imagen, y un texto de mas de mil letras. */
const LABEL = /\[(?:Image #\d+|Pasted Content \d+ chars)\]/g;

/** Desde cuantas letras alcanza con ver una parte. Menos podria ser la opcion de un dialogo ("Yes"). */
const MIN_PART = 20;

const lettersOf = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, '');
const inkOf = (text: string): string => text.replace(/\s+/g, '');

/**
 * true si `body`, lo que se ve en la caja, es lo escrito: entero, o una parte de
 * al menos `minPart` letras. `written` es cada pegado, en orden: las imagenes
 * van primero, y Codex muestra su etiqueta o, si no la adjunto, su ruta.
 *
 * Se comparan letras y numeros: Codex parte las lineas donde no entran, y no
 * dibuja todos los simbolos. Sin ninguna letra, los simbolos tal cual.
 */
export function isWritten(body: string, written: readonly string[], minPart = MIN_PART): boolean {
  // Una etiqueta tambien se parte al ancho de la caja.
  const flat = body.replace(/\s+/g, ' ');
  const text = flat.replace(LABEL, ' ');
  const sent = (from: number): string => written.slice(from).join(' ').replace(LABEL, ' ');
  const same = (shown: string, reduce: (text: string) => string): boolean => written.some((_, from) => reduce(sent(from)) === shown);
  const letters = lettersOf(text);
  if (letters.length > 0) return same(letters, lettersOf) || (letters.length >= minPart && lettersOf(sent(0)).includes(letters));
  const ink = inkOf(text);
  return ink.length > 0 ? same(ink, inkOf) : flat !== text;
}

/**
 * true si la caja muestra lo que se acaba de escribir en ella. Para la pantalla
 * que no se reconoce por su pie, y solo con algo ya escrito: antes, lo que hay
 * en la caja puede ser del usuario.
 *
 * `lines` va sin lo atenuado: la marca de un mensaje ya mandado lo esta, y la de
 * la caja tambien con la vista de volver atras abierta. Se prueba desde cada
 * marca, porque lo escrito puede traer una, y todo lo que hay desde ella hasta el
 * pie tiene que ser de lo escrito. Sin pie, el ultimo parrafo tambien lo es.
 */
export function showsWritten(lines: readonly string[], written: readonly string[]): boolean {
  return lines.some((line, marker) => {
    if (!COMPOSER_MARK.test(line)) return false;
    const shown = (end?: number): boolean => isWritten(lines.slice(marker, end).join('\n').replace(/^\s*›/, ''), written);
    return shown(composerFoot(lines, marker)?.row) || shown();
  });
}
