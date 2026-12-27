/**
 * La pantalla de una pty, emulada para leerla (hito 44).
 *
 * Existe para manejar un menu de la CLI sin equivocarse de opcion: el de
 * rewind de Claude Code (§4.16). Buscar texto en la salida cruda no alcanza,
 * porque la CLI no escribe espacios, mueve el cursor (lo mismo que encontro el
 * contestador del dialogo de reanudar, §4.14); y una opcion marcada solo se
 * sabe por donde quedo el `❯` en la pantalla.
 *
 * Se emula con `@xterm/headless`, la misma version que dibuja la terminal en la
 * web, alimentado como ella: la salida reciente de la pestana y despues lo que
 * llegue. Vive mientras se maneja el menu; despues se suelta.
 */

import headless from '@xterm/headless';

const { Terminal } = headless;

export interface PtyScreen {
  /** Actualiza las dimensiones del emulador cuando cambia la terminal. */
  resize?(cols: number, rows: number): void;
  /** Un trozo de salida de la pty. */
  feed(chunk: string): void;
  /** Las lineas visibles, de arriba abajo, con lo recibido hasta ahora ya aplicado. Sin los espacios del final. */
  lines(): Promise<string[]>;
  /**
   * Las mismas, con el texto atenuado (SGR 2) en blanco: lo que la CLI dibuja en
   * gris en su caja es ayuda o una sugerencia, no algo escrito (§5.3.1). La letra
   * que queda debajo del cursor que se dibuja la CLI es de ese texto tambien.
   */
  linesWithoutFaint(): Promise<string[]>;
  /**
   * De la misma lectura, las dos mitades: sin lo atenuado y solo lo atenuado,
   * cada caracter en su columna. Para la sugerencia que la CLI dibuja en gris en
   * su caja vacia (hito 53, §5.3.2): la caja se ubica en una y se lee en la otra.
   */
  splitByFaint(): Promise<FaintSplit>;
  /**
   * Las lineas sin lo atenuado y donde esta el cursor, de la misma lectura. Los
   * espacios del final de una linea no se ven en las demas lecturas: el cursor es
   * lo unico que dice si lo que se escribio entro en la caja (§5.3.3).
   */
  snapshot(): Promise<ScreenSnapshot>;
  /**
   * De la misma lectura, las lineas y solo lo que esta en video inverso, cada
   * caracter en su columna. Codex marca asi el mensaje elegido al volver atras
   * (hito 64, §10.26): ni un `❯` ni otro color, solo el inverso.
   */
  splitByInverse?(): Promise<InverseSplit>;
  /**
   * El titulo que la CLI le puso a su terminal (OSC 0 o 2), hasta donde llego la
   * ultima lectura: Codex dice ahi que su microfono escucha, tambien con un
   * permiso que tapa la caja (§5.3.3). Vacio sin ninguno en lo que se recibio.
   */
  title(): string;
  dispose(): void;
}

export interface InverseSplit {
  /** Las lineas, como `lines`. */
  lines: string[];
  /** Solo lo que esta en inverso; lo demas, en blanco. */
  inverse: string[];
}

/** El cursor de la terminal: su fila, de las visibles, y lo que hay en ella hasta el, sin recortar nada. */
export interface CursorSpot {
  row: number;
  before: string;
}

export interface ScreenSnapshot {
  /** Las lineas sin el texto atenuado, como `linesWithoutFaint`. */
  clean: string[];
  /**
   * Solo lo atenuado, de la misma lectura y cada caracter en su columna. Lo que
   * la CLI dibuja asi en el borde de su caja (cuantas filas quedan escondidas)
   * no esta en `clean` (§5.3.3). La pantalla real lo trae siempre; una de prueba
   * que no lo necesita puede no traerlo.
   */
  faint?: string[];
  /** null si la pantalla ya se solto o no se pudo leer. */
  cursor: CursorSpot | null;
}

export interface FaintSplit {
  /** Las lineas sin el texto atenuado. */
  clean: string[];
  /** Solo el texto atenuado; lo demas, en blanco. */
  faint: string[];
}

type HeadlessTerminal = InstanceType<typeof Terminal>;
type BufferLine = NonNullable<ReturnType<HeadlessTerminal['buffer']['active']['getLine']>>;
type BufferCell = ReturnType<HeadlessTerminal['buffer']['active']['getNullCell']>;

type SplitLine = [clean: string, faint: string];

/**
 * Una linea partida en lo que no esta atenuado y lo que si, sin los espacios del final.
 *
 * Una CLI que se dibuja su propio cursor lo pone encima de la primera letra de la ayuda
 * de su caja vacia, y esa celda va en inverso y sin atenuar: `[S]end a message…`
 * (Claude Code 2.1.358, con el foco en su pestana). Es una letra de la ayuda, no algo
 * escrito (§5.3.1). Se la reconoce por estar sola en inverso y pegada a algo atenuado: lo
 * que sigue al cursor en un texto escrito no va atenuado, y una etiqueta en inverso
 * (` PLAN `) tiene mas de una celda.
 */
function splitLine(line: BufferLine, cols: number, cell: BufferCell): SplitLine {
  let clean = '';
  let faint = '';
  let afterInverse = false;
  for (let x = 0; x < cols; x += 1) {
    const current = line.getCell(x, cell);
    if (current === undefined) break;
    // La segunda mitad de un caracter ancho: ya va con la primera.
    if (current.getWidth() === 0) continue;
    const chars = current.getChars() === '' ? ' ' : current.getChars();
    const inverse = current.isInverse() !== 0;
    const cursor = inverse && !afterInverse && faintAt(line, x + current.getWidth(), cols);
    const dim = cursor || current.isDim() !== 0;
    clean += dim ? ' ' : chars;
    faint += dim ? chars : ' ';
    afterInverse = inverse;
  }
  return [clean.trimEnd(), faint.trimEnd()];
}

/** Si en esa columna, de las que se ven, hay algo atenuado y sin inverso. */
function faintAt(line: BufferLine, x: number, cols: number): boolean {
  // Sin la celda que se reusa: quien pregunta todavia esta leyendo la suya.
  const cell = x < cols ? line.getCell(x) : undefined;
  return cell !== undefined && cell.isDim() !== 0 && cell.isInverse() === 0;
}

/**
 * El texto de una fila, sin los espacios del final. Solo las columnas de ahora: al
 * achicar el ancho, xterm conserva el resto de la linea (texto de una pantalla
 * anterior) pegado al final de la actual, y un pie como "Press enter to confirm or esc
 * to cancel     something went wrong" ya no se reconoce (§10.23).
 *
 * Los espacios los saca la app: el emulador saca las celdas vacias, y una CLI que borra
 * escribiendo espacios las deja escritas (Antigravity CLI con la pantalla ya llena,
 * §12.23). Una fila en blanco dejaba de ser `` y ningun lector armaba su tarjeta. Solo
 * los espacios: el que no se corta, detras de un `❯`, lo dibujo la CLI.
 */
function rowText(line: BufferLine, cols: number): string {
  return line.translateToString(true, 0, cols).replace(/ +$/, '');
}

/** Una linea y lo que tiene en inverso, cada caracter en su columna, sin los espacios del final. */
function inverseLine(line: BufferLine, cols: number, cell: BufferCell): [text: string, inverse: string] {
  let inverse = '';
  for (let x = 0; x < cols; x += 1) {
    const current = line.getCell(x, cell);
    if (current === undefined) break;
    if (current.getWidth() === 0) continue;
    const chars = current.getChars() === '' ? ' ' : current.getChars();
    inverse += current.isInverse() !== 0 ? chars : ' ';
  }
  return [rowText(line, cols), inverse.trimEnd()];
}

export function createPtyScreen(cols: number, rows: number, replay: string): PtyScreen {
  // `buffer` es API propuesta en la version sin pantalla: sin esto, leer lanza.
  const term = new Terminal({ cols, rows, scrollback: 0, allowProposedApi: true });
  let disposed = false;
  let title = '';
  term.onTitleChange((next) => { title = next; });
  if (replay.length > 0) term.write(replay);
  const read = <T>(
    render: (line: BufferLine, cell: BufferCell) => T,
    empty: T,
    also?: (buffer: HeadlessTerminal['buffer']['active']) => void,
  ): Promise<T[]> =>
    new Promise((resolve) => {
      if (disposed) {
        resolve([]);
        return;
      }
      // Una escritura vacia se resuelve cuando todo lo anterior ya se aplico.
      // Corre dentro de un temporizador del emulador: un error aca no lo
      // atrapa nadie y tiraria el servidor entero, asi que no sale.
      term.write('', () => {
        try {
          const buffer = term.buffer.active;
          const cell = buffer.getNullCell();
          const lines: T[] = [];
          for (let y = 0; y < term.rows; y += 1) {
            const line = buffer.getLine(buffer.viewportY + y);
            lines.push(line === undefined ? empty : render(line, cell));
          }
          also?.(buffer);
          resolve(lines);
        } catch {
          resolve([]);
        }
      });
    });
  return {
    resize(cols, rows) {
      if (!disposed) term.resize(cols, rows);
    },
    feed(chunk) {
      if (!disposed) term.write(chunk);
    },
    lines() {
      return read((line) => rowText(line, term.cols), '');
    },
    async linesWithoutFaint() {
      return (await read<SplitLine>((line, cell) => splitLine(line, term.cols, cell), ['', ''])).map(([clean]) => clean);
    },
    async splitByFaint() {
      const split = await read<SplitLine>((line, cell) => splitLine(line, term.cols, cell), ['', '']);
      return { clean: split.map(([clean]) => clean), faint: split.map(([, faint]) => faint) };
    },
    async snapshot() {
      let cursor: CursorSpot | null = null;
      const split = await read<SplitLine>((line, cell) => splitLine(line, term.cols, cell), ['', ''], (buffer) => {
        // Con lo atenuado: un dictado a medias se dibuja asi, y sin el pareceria que hay espacios.
        const line = buffer.getLine(buffer.baseY + buffer.cursorY);
        if (line !== undefined) cursor = { row: buffer.cursorY, before: line.translateToString(false, 0, buffer.cursorX) };
      });
      return { clean: split.map(([clean]) => clean), faint: split.map(([, faint]) => faint), cursor };
    },
    async splitByInverse() {
      const split = await read<[string, string]>((line, cell) => inverseLine(line, term.cols, cell), ['', '']);
      return { lines: split.map(([text]) => text), inverse: split.map(([, inverse]) => inverse) };
    },
    title: () => title,
    dispose() {
      if (disposed) return;
      disposed = true;
      term.dispose();
    },
  };
}
