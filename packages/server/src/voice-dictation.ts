/**
 * Recoger el dictado de la caja de la CLI para el cuadro (06-11-2026, §5.3.3).
 *
 * El dictado nativo (Claude Code, Antigravity) termina con el texto escrito en
 * la caja de la CLI, y el cuadro de la app seguia vacio. Aca se espera a que la
 * CLI termine de transcribir, se lee la caja de la pantalla emulada, se vacia
 * con las teclas de la CLI y el texto sale hacia el cuadro. Si queda en las dos
 * partes, al enviar saldria duplicado.
 *
 * Medido contra Claude Code 2.1.318 y Antigravity 1.5.x (sin hablar: el texto
 * es lo mismo que la CLI deja al insertar un dictado):
 *
 *  - **Mientras graba o transcribe, lo dice fuera de la caja.** Claude:
 *    `listening…` y `Voice: processing…` sobre la caja, `keep holding…` al
 *    arrancar, y un medidor de nivel (`▁` a `█`) en la propia caja.
 *    Antigravity: `Connecting...`, `Recording 00:01` y `Finishing up...` debajo.
 *    Esos indicadores se buscan **solo fuera de la caja**: un dictado que
 *    contuviera "listening" no puede dejarla ocupada para siempre.
 *  - **Sin voz**, Claude avisa (`No speech detected.`) y Antigravity no dice
 *    nada: se espera un plazo de gracia y se da por vacio.
 *  - **La ayuda de la caja vacia de Antigravity no es atenuada** (un gris fijo,
 *    una linea por modo que termina en `(shift+tab to cycle)`): el lector sin lo
 *    atenuado la leeria como texto, asi que el adaptador la declara (`hint`).
 *  - **Ctrl+U y Ctrl+K vacian la caja**, de a una linea de pantalla, en las dos
 *    (los mismos de editar la cola, §6.35.1); con la caja vacia no hacen nada.
 *  - Las lineas partidas por el ancho se juntan con un espacio y dan lo escrito.
 *
 * **El dictado apagado en la CLI** (01-12-2026, `watchHold` en adelante): una CLI
 * cuyo dictado se mantiene con una tecla la escribe en su caja si esta apagado.
 * Se da por apagado con dos cosas a la vez: pasa un segundo sin que diga nada, y
 * los espacios **se ven entrar** en la caja (el cursor los deja atras). Con una
 * sola, una CLI atrasada o una version que lo diga con otras palabras perderia el
 * dictado a medias.
 *
 * **Con el microfono abierto** (03-12-2026, Claude Code 2.1.335, voz sintetica
 * por los parlantes):
 *
 *  - **Al soltar dice `Transcribing…`**, y puede decirlo con la caja vacia y
 *    entregar el texto despues. Sin reconocerlo, la app daba el dictado por
 *    vacio al segundo y medio y el texto caia despues en la caja de la CLI.
 *  - **Mientras graba escribe lo que va entendiendo**, en gris y sin atenuar,
 *    con el medidor detras (`❯ Hola, esto es▇`). Eso se le muestra al usuario
 *    (`followDictation`), y no se toma por el dictado mientras la CLI diga que
 *    sigue: sacarlo antes le hace descartar el texto final.
 *  - **Un texto de mas filas de las que la caja muestra** no se lee de una vez:
 *    se sube el cursor de a una ventana, sin apretar nunca la flecha en la
 *    primera fila (ahi trae el historial), y se junta por numero de fila.
 *    Recien con todo leido se vacia; si algo no cierra, el texto queda en la CLI.
 *  - **Una tanda de teclas larga se ignora entera**: 28 veces Ctrl+U Ctrl+K en
 *    una escritura (56 bytes) borran, 32 (64 bytes) no borran nada. Por eso van
 *    de a pocas, mirando la pantalla entre una tanda y la siguiente.
 *
 * Puro salvo `io`: lo prueba `check-native-voice.mjs` con pantallas medidas.
 * Sin nombrar ninguna CLI: lo que cada una dice lo declara su adaptador.
 */

import type { BoxWindow, NativeVoiceDictation, NativeVoiceHold } from './agents/adapter.js';
import type { ScreenWaitTiming } from './agents/screen-wait.js';
import type { CursorSpot, ScreenSnapshot } from './pty-screen.js';

export interface DictationTiming {
  /** Tope de todo: pasado, se da por vacio y lo que haya queda en la CLI. */
  totalMs: number;
  /** Cada cuanto se mira la pantalla. */
  pollMs: number;
  /** Sin indicadores y con la caja vacia, cuanto se espera antes de decir que no se oyo nada. */
  emptyGraceMs: number;
  /** Un "no oi nada" visto antes de esto, sin haber visto grabar, es de un intento anterior. */
  settleMs: number;
  /** Cuanto se espera ver la caja vacia despues de cada tanda de teclas. */
  clear: ScreenWaitTiming;
}

export const DICTATION_TIMING: DictationTiming = {
  totalMs: 20_000,
  pollMs: 60,
  emptyGraceMs: 1_500,
  settleMs: 800,
  clear: { timeoutMs: 3_000, pollMs: 50 },
};

/** Un dictado que se arranca manteniendo una tecla (`NativeVoiceDictation.hold`). */
export type HeldVoiceDictation = NativeVoiceDictation & { readonly hold: NativeVoiceHold };

export function holdsKey(spec: NativeVoiceDictation | undefined): spec is HeldVoiceDictation {
  return spec?.hold !== undefined;
}

export interface HoldTiming {
  /** Con la tecla abajo y sin que la CLI diga nada, cuando se puede dar por apagada. */
  offMs: number;
  /** Cuantos espacios tienen que verse en la caja, como minimo, para darla por apagada. */
  minSpaces: number;
  /** Cuanto se mira. Pasado, decide el final, al soltar. */
  watchMs: number;
  pollMs: number;
  /** Soltada la tecla por apagada, cuanto se espera por si la CLI venia atrasada. */
  settleMs: number;
  /** Lo mismo al cancelar, que puede llegar apenas empieza. */
  cancelMs: number;
  /** Con la CLI todavia avisando que falta mantener, cuanto mas se espera a que lo quite. */
  warmupMs: number;
  /** Cuanto se espera ver la caja sin lo escrito. */
  erase: ScreenWaitTiming;
}

/** Con la voz encendida, la CLI avisa a los 154 ms y graba a los 434 (medido el 06-11-2026, en la PC mas lenta). */
export const HOLD_TIMING: HoldTiming = {
  offMs: 1_000,
  minSpaces: 10,
  watchMs: 6_000,
  pollMs: 60,
  settleMs: 300,
  cancelMs: 700,
  warmupMs: 1_500,
  erase: { timeoutMs: 1_500, pollMs: 50 },
};

/** Cuantas tandas de borrar seguidas, sin que la caja cambie, se intentan antes de dejar el texto en la CLI. */
const CLEAR_ROUNDS = 4;
/**
 * Cuantas veces van las teclas de vaciar en una escritura. Una tanda larga la
 * CLI la ignora entera (medido: 28 veces borran, 32 no borran nada); la mitad
 * queda lejos de ese borde.
 */
const CLEAR_BURST = 16;
/** Tope de tandas al vaciar una caja larga: mientras se achique se sigue, pero no para siempre. */
const CLEAR_MAX_ROUNDS = 60;
/** Cuantas flechas de subir van en una escritura: tres bytes cada una, por lo mismo. */
const SCROLL_BURST = 10;
/** Cada cuanto se mira la caja mientras la CLI graba, para mostrar lo que lleva. */
export const FOLLOW_POLL_MS = 120;

/** Cancela un dictado en curso. Sin nada grabando interrumpe al agente, asi que solo sale viendolo grabar. */
const ESC = '\u001b';

/** Una regla de la caja. La de arriba puede traer en medio cuantas filas esconde: sin lo atenuado queda un hueco. */
const RULE = /^─{8,}|^─{3,}[^─]{4,24}─{8,}/;
/** El medidor de nivel que Claude Code dibuja en su caja mientras graba. */
const LEVEL_METER = /^[▁▂▃▄▅▆▇█]+$/;
/** El mismo, detras de lo que lleva escrito del dictado. */
const TRAILING_METER = /[▁▂▃▄▅▆▇█]+$/;

export interface DictationIo {
  /** La pantalla de la CLI, sin lo atenuado, de arriba abajo. */
  screen(): Promise<readonly string[]>;
  /**
   * La misma con lo atenuado aparte y el cursor. Hace falta para leer una caja
   * que no entra entera en lo que la CLI muestra; sin ella no se intenta.
   */
  view?(): Promise<ScreenSnapshot>;
  wait(ms: number): Promise<void>;
  now(): number;
  /**
   * Escribe teclas por la fila de la pestana: las de vaciar, y la que sube el
   * cursor en una caja larga. false si no se pudo.
   */
  clear(keys: string): Promise<boolean>;
}

/**
 * Como termino. `kept`: habia texto y no se pudo sacar de la caja, asi que
 * queda ahi y no se entrega (en las dos partes saldria duplicado).
 */
export type DictationOutcome = { kind: 'text'; text: string } | { kind: 'empty' } | { kind: 'kept' };

/** Como termino uno que se mantuvo con una tecla: ademas, `off` (apagado en la CLI) y `short` (soltado antes de grabar). */
export type HeldOutcome = DictationOutcome | { kind: 'off' } | { kind: 'short' };

/**
 * Lo que la CLI muestra con la tecla abajo: nada, que falta mantener un momento
 * mas, que graba, o que graba en su modo de un toque.
 */
export type HoldState = 'none' | 'warmup' | 'recording' | 'toggle';

/** Una tecla mantenida: lo que se le escribio a la CLI y lo que se vio mientras tanto. */
export interface HeldKey {
  /** Cuantas veces se escribio. */
  typed: number;
  /** Cuanto estuvo abajo. */
  heldMs: number;
  state: HoldState;
  /** Lo que habia en la caja al arrancar; null si no llego a verse. */
  before: string | null;
}

/** Las reglas de arriba y de abajo de la caja, o null si no se ven las dos. */
function boxRules(lines: readonly string[]): { top: number; bottom: number } | null {
  const rules: number[] = [];
  lines.forEach((line, index) => {
    if (RULE.test(line.trim())) rules.push(index);
  });
  const top = rules.at(-2);
  const bottom = rules.at(-1);
  return top === undefined || bottom === undefined ? null : { top, bottom };
}

/**
 * Las lineas de la pantalla que **no** son la caja y donde la CLI dice que esta
 * haciendo: la de arriba de su regla de arriba y todo lo de debajo de la de
 * abajo. Sin dos reglas, las ultimas ocho.
 */
function outsideBox(lines: readonly string[]): string[] {
  const rules = boxRules(lines);
  if (rules === null) return lines.slice(-8).map((line) => line.trim());
  return [lines[rules.top - 1] ?? '', ...lines.slice(rules.bottom + 1)].map((line) => line.trim());
}

/**
 * Cuantos espacios seguidos hay justo antes del cursor, en su linea; null si el
 * cursor no esta dentro de la caja. En la caja vacia cuenta tambien el hueco que
 * hay detras de la marca.
 */
export function spacesBeforeCursor(lines: readonly string[], cursor: CursorSpot | null): number | null {
  const rules = boxRules(lines);
  if (rules === null || cursor === null || cursor.row <= rules.top || cursor.row >= rules.bottom) return null;
  return cursor.before.length - cursor.before.trimEnd().length;
}

/**
 * Lo escrito en la caja, en una linea: lo que se ve partido por el ancho se
 * junta con un espacio, y la ayuda propia de la CLI no cuenta. null si la caja
 * no se ve; '' si esta vacia.
 */
export function boxText(spec: NativeVoiceDictation, lines: readonly string[]): string | null {
  const box = spec.readBox(lines);
  if (box === null) return null;
  return box
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !(spec.hint?.test(line) ?? false))
    .join(' ');
}

/** La CLI esta grabando o transcribiendo: lo que haya en la caja todavia no es el dictado. */
export function dictationBusy(spec: NativeVoiceDictation, lines: readonly string[]): boolean {
  if (outsideBox(lines).some((line) => spec.busy.test(line))) return true;
  const text = boxText(spec, lines);
  return text !== null && LEVEL_METER.test(text);
}

/** Lo que la CLI muestra de una tecla mantenida. */
export function holdState(spec: NativeVoiceDictation, lines: readonly string[]): HoldState {
  const { hold } = spec;
  const outside = outsideBox(lines);
  const says = (pattern: RegExp | undefined): boolean => pattern !== undefined && outside.some((line) => pattern.test(line));
  if (says(hold?.toggle)) return 'toggle';
  if (outside.some((line) => spec.busy.test(line) && hold?.warmup.test(line) !== true)) return 'recording';
  const text = boxText(spec, lines);
  if (text !== null && LEVEL_METER.test(text)) return 'recording';
  return says(hold?.warmup) ? 'warmup' : 'none';
}

/** El mismo texto, sin contar los espacios: los de la tecla pueden haber caido en medio de lo escrito. */
function sameText(a: string, b: string): boolean {
  return a.replace(/\s+/g, '') === b.replace(/\s+/g, '');
}

function saysNoSpeech(spec: NativeVoiceDictation, lines: readonly string[]): boolean {
  return spec.noSpeech !== undefined && outsideBox(lines).some((line) => spec.noSpeech?.test(line) === true);
}

/** Lo que se ve de la caja en una lectura. */
interface BoxLook {
  /** Se ve, y sin nada escrito. */
  empty: boolean;
  /** Cuantas filas tiene el texto, contando las que la CLI esconde; null si la caja no se ve. */
  rows: number | null;
  /** Para compararla con otra lectura. */
  key: string;
  /** La caja como ventana, cuando el texto no entra entero en lo que la CLI muestra. */
  window: BoxWindow | null;
  /** En que fila de esa ventana esta el cursor, desde 0; null si esta en otro lado. */
  cursorRow: number | null;
}

function lookOf(spec: NativeVoiceDictation, lines: readonly string[], shot: ScreenSnapshot | null): BoxLook {
  const text = boxText(spec, lines);
  if (text !== null) {
    return { empty: text.length === 0, rows: spec.readBox(lines)?.length ?? 1, key: `box\n${text}`, window: null, cursorRow: null };
  }
  const window = shot === null || spec.long === undefined ? null : spec.long.readWindow(shot.clean, shot.faint ?? []);
  if (window === null) return { empty: false, rows: null, key: 'none', window: null, cursorRow: null };
  const at = shot === null || shot.cursor === null ? -1 : shot.cursor.row - window.top;
  const cursorRow = at >= 0 && at < window.rows.length ? at : null;
  return {
    empty: window.above === 0 && window.below === 0 && window.rows.every((row) => row.length === 0),
    rows: window.above + window.rows.length + window.below,
    key: ['long', window.above, window.below, cursorRow, ...window.rows].join('\n'),
    window,
    cursorRow,
  };
}

async function lookAtBox(spec: NativeVoiceDictation, io: DictationIo): Promise<BoxLook> {
  const shot = io.view === undefined ? null : await io.view();
  return lookOf(spec, shot?.clean ?? (await io.screen()), shot);
}

/**
 * Despues de escribirle, espera a que la caja quede quieta: vacia, o distinta de
 * como estaba, en dos lecturas seguidas. Si no cambia, devuelve lo ultimo que se
 * vio al vencer el plazo.
 */
async function afterKeys(spec: NativeVoiceDictation, io: DictationIo, before: BoxLook, timing: ScreenWaitTiming): Promise<BoxLook> {
  const deadline = io.now() + timing.timeoutMs;
  let previous: string | null = null;
  for (;;) {
    const look = await lookAtBox(spec, io);
    if (look.key === previous && (look.empty || look.key !== before.key)) return look;
    previous = look.key;
    if (io.now() >= deadline) return look;
    await io.wait(timing.pollMs);
  }
}

/**
 * Vacia la caja con las teclas de la CLI, de a tandas y mirando la pantalla.
 * Mientras la caja cambie se sigue: una larga no se vacia de una vez, porque
 * una tanda larga la CLI la ignora entera. Si no cambia en varias seguidas, el
 * texto queda en la CLI.
 */
async function moveOut(spec: NativeVoiceDictation, io: DictationIo, text: string, timing: DictationTiming): Promise<DictationOutcome> {
  let look = await lookAtBox(spec, io);
  let stalled = 0;
  for (let round = 0; round < CLEAR_MAX_ROUNDS && stalled < CLEAR_ROUNDS; round += 1) {
    // Una pasada por linea de pantalla, y de mas: con la caja vacia no hacen nada.
    const passes = Math.min(Math.max(1, look.rows ?? 1) * 2 + 2, CLEAR_BURST);
    if (!(await io.clear(spec.clearKeys.repeat(passes)))) return { kind: 'kept' };
    const after = await afterKeys(spec, io, look, timing.clear);
    if (after.empty) return { kind: 'text', text };
    stalled = after.key === look.key ? stalled + 1 : 0;
    look = after;
  }
  return { kind: 'kept' };
}

/** Espera a ver el cursor quieto en esa fila del texto, contando las escondidas; null si no llega. */
async function cursorAt(spec: NativeVoiceDictation, io: DictationIo, goal: number, timing: ScreenWaitTiming): Promise<BoxLook | null> {
  const deadline = io.now() + timing.timeoutMs;
  let previous: string | null = null;
  for (;;) {
    const look = await lookAtBox(spec, io);
    const there = look.window !== null && look.cursorRow !== null && look.window.above + look.cursorRow === goal;
    if (there && look.key === previous) return look;
    previous = there ? look.key : null;
    if (io.now() >= deadline) return null;
    await io.wait(timing.pollMs);
  }
}

/**
 * Lee entero un texto del que la CLI muestra solo una ventana: sube el cursor de
 * a una ventana y junta las filas por su numero. null si algo no cierra (el
 * texto cambio mientras se leia, el cursor no esta donde se lo espera, la
 * escritura se nego): ahi no se escribe nada mas, y el texto queda en la CLI.
 */
async function readLongBox(spec: NativeVoiceDictation, io: DictationIo, timing: ScreenWaitTiming): Promise<string | null> {
  const upKey = spec.long?.upKey;
  if (upKey === undefined) return null;
  let look = await lookAtBox(spec, io);
  const first = look.window;
  // Con filas escondidas por debajo alguien movio el cursor: lo de ahi abajo no se llega a ver subiendo.
  if (first === null || first.below > 0) return null;
  const total = first.above + first.rows.length + first.below;
  const known = new Map<number, string>();
  // Cada vuelta sube al menos una fila: con tantas como filas, alcanza.
  for (let step = 0; step <= total; step += 1) {
    const window = look.window;
    if (window === null || window.above + window.rows.length + window.below !== total) return null;
    for (const [index, row] of window.rows.entries()) {
      const at = window.above + index;
      const seen = known.get(at);
      // Una fila leida dos veces dice lo mismo, o el texto cambio mientras se leia.
      if (seen !== undefined && seen !== row) return null;
      known.set(at, row);
    }
    if (window.above === 0) break;
    if (look.cursorRow === null) return null;
    /*
      Tantas flechas como la fila del cursor dentro de lo que se ve, y una mas:
      queda en la fila de arriba de la ventana, que nunca es anterior a la
      primera del texto. En esa, la flecha traeria el historial.
    */
    const from = window.above + look.cursorRow;
    const goal = from - Math.min(look.cursorRow + 1, SCROLL_BURST);
    if (!(await io.clear(upKey.repeat(from - goal)))) return null;
    const next = await cursorAt(spec, io, goal, timing);
    if (next === null) return null;
    look = next;
  }
  const rows: string[] = [];
  for (let at = 0; at < total; at += 1) {
    const row = known.get(at);
    if (row === undefined) return null;
    if (row.length > 0 && !(spec.hint?.test(row) ?? false)) rows.push(row);
  }
  return rows.join(' ');
}

/** Un dictado mas largo que la ventana de la caja: se lee entero y recien entonces se vacia. */
async function takeLongBox(spec: NativeVoiceDictation, io: DictationIo, timing: DictationTiming): Promise<DictationOutcome> {
  const text = await readLongBox(spec, io, timing.clear);
  if (text === null || text.length === 0) return { kind: 'kept' };
  return moveOut(spec, io, text, timing);
}

/**
 * Espera a que la CLI termine con el dictado y saca el texto de su caja.
 *
 * Se acepta una lectura solo si la siguiente da lo mismo (un redibujo a medias
 * no decide), y nunca mientras se vean los indicadores de la CLI. Un texto que
 * no entra entero en lo que la CLI muestra de su caja se lee aparte
 * (`readLongBox`), y solo si se la vio grabar.
 *
 * Con una tecla mantenida (`held`), lo que ya estaba en la caja al arrancar no es
 * un dictado mientras no se haya visto grabar: es del usuario, y se queda ahi.
 */
export async function takeDictation(
  spec: NativeVoiceDictation,
  io: DictationIo,
  timing: DictationTiming = DICTATION_TIMING,
  held?: { state: HoldState; before: string | null; onState(state: HoldState): void },
): Promise<DictationOutcome> {
  const startedAt = io.now();
  const deadline = startedAt + timing.totalMs;
  let sawBusy = held !== undefined && held.state !== 'none';
  const before = held?.before ?? null;
  let recorded = held === undefined || held.state === 'recording';
  let quietSince: number | null = null;
  let previous: string | null = null;
  let previousLong: string | null = null;
  for (;;) {
    const shot = io.view === undefined ? null : await io.view();
    const lines = shot?.clean ?? (await io.screen());
    const now = io.now();
    const busy = dictationBusy(spec, lines);
    const text = boxText(spec, lines);
    let long: string | null = null;

    if (busy) {
      sawBusy = true;
      quietSince = null;
      previous = null;
      const state = holdState(spec, lines);
      if (state === 'recording') recorded = true;
      held?.onState(state);
    } else if (text === null) {
      // Un dialogo tapa la caja, o el texto no entra entero en lo que la CLI muestra de ella.
      quietSince = null;
      previous = null;
      const look = lookOf(spec, lines, shot);
      long = look.window === null ? null : look.key;
      // Como con un texto corto: dos lecturas seguidas iguales. Y solo de una CLI que se vio grabar.
      if (recorded && long !== null && long === previousLong) return takeLongBox(spec, io, timing);
    } else if (text.length > 0 && (recorded || before === null || !sameText(text, before))) {
      quietSince = null;
      if (text === previous) return moveOut(spec, io, text, timing);
      previous = text;
    } else {
      previous = null;
      quietSince ??= now;
      // El aviso de la CLI solo vale si ya la vimos grabar: el de un intento anterior sigue en pantalla.
      const told = saysNoSpeech(spec, lines) && (sawBusy || now - startedAt >= timing.settleMs);
      if (told || now - quietSince >= timing.emptyGraceMs) return { kind: 'empty' };
    }
    previousLong = long;

    if (now >= deadline) {
      // Con algo escrito que no llego a quedarse quieto, "no se oyo nada" seria mentira: queda en la CLI.
      const written = text === null ? long !== null : text.length > 0 && !LEVEL_METER.test(text);
      return { kind: recorded && written ? 'kept' : 'empty' };
    }
    await io.wait(timing.pollMs);
  }
}

/** Lo que hace falta para seguir un dictado mientras la CLI graba. */
export interface DictationFollowIo {
  snapshot(): Promise<ScreenSnapshot>;
  wait(ms: number): Promise<void>;
  /** La tecla sigue abajo. */
  held(): boolean;
  /** Lo que la CLI lleva escrito del dictado, cada vez que cambia. */
  onPartial(text: string): void;
}

/**
 * Lo que la CLI lleva escrito del dictado en su caja mientras graba, sin el
 * medidor de nivel. null si no esta grabando o la caja no se ve.
 *
 * `known` guarda las filas ya vistas, por su numero: cuando el texto pasa de lo
 * que la caja muestra, las primeras se esconden y se siguen contando con lo que
 * decian. Es una vista previa; el dictado se lee de nuevo, entero, al terminar.
 */
export function partialOf(spec: NativeVoiceDictation, shot: ScreenSnapshot, known: Map<number, string>): string | null {
  if (holdState(spec, shot.clean) !== 'recording') return null;
  const box = spec.readBox(shot.clean);
  const window: Pick<BoxWindow, 'rows' | 'above' | 'below'> | null =
    box !== null ? { rows: box, above: 0, below: 0 } : (spec.long?.readWindow(shot.clean, shot.faint ?? []) ?? null);
  if (window === null) return null;
  const total = window.above + window.rows.length + window.below;
  for (const at of [...known.keys()]) if (at >= total) known.delete(at);
  window.rows.forEach((row, index) => known.set(window.above + index, row.trim()));
  const rows: string[] = [];
  for (let at = 0; at < total; at += 1) {
    // El medidor va detras de lo ultimo escrito; en una fila que ya no es la ultima, quedo de una lectura anterior.
    const row = (known.get(at) ?? '').replace(TRAILING_METER, '').trimEnd();
    if (row.length > 0 && !(spec.hint?.test(row) ?? false)) rows.push(row);
  }
  return rows.join(' ');
}

/**
 * Sigue un dictado mientras la tecla esta abajo y cuenta lo que la CLI lleva
 * escrito, para mostrarlo en el cuadro (03-12-2026). No escribe nada. Termina al
 * soltar: desde ahi la caja la lee y la vacia `takeHeldDictation`, y eso no es
 * para mostrar.
 */
export async function followDictation(spec: NativeVoiceDictation, io: DictationFollowIo, pollMs: number = FOLLOW_POLL_MS): Promise<void> {
  const known = new Map<number, string>();
  let last = '';
  for (;;) {
    const shot = await io.snapshot();
    // Despues de leer, que es asincrono: se cuenta solo lo visto con la tecla abajo.
    if (!io.held()) return;
    const text = partialOf(spec, shot, known);
    if (text !== null && text !== last) {
      last = text;
      io.onPartial(text);
    }
    await io.wait(pollMs);
  }
}

/** La pantalla con su cursor, y por donde se le escribe a la CLI. */
export interface HoldIo {
  snapshot(): Promise<ScreenSnapshot>;
  wait(ms: number): Promise<void>;
  now(): number;
  /** Escribe por la fila de la pestana; false si no se pudo. */
  write(keys: string): Promise<boolean>;
}

/** Lo que hace falta para mirar una tecla que sigue abajo. */
export interface HoldWatchIo extends HoldIo {
  /** La tecla sigue abajo: se le sigue escribiendo a la CLI. */
  held(): boolean;
  /** Cuantas veces se escribio hasta ahora. */
  typed(): number;
  /** La CLI dijo algo: que falta mantener, o que graba. Cada cosa, una vez. */
  onState(state: 'warmup' | 'recording'): void;
  /** Lo escrito en la caja, en cada lectura en que todavia no se sabe nada. */
  onBox?(text: string): void;
}

/**
 * Que se decidio de una tecla que sigue abajo. `released`: se solto antes.
 * `unknown`: se dejo de mirar sin saberlo, y decide el final.
 */
export type HoldVerdict = 'recording' | 'off' | 'toggle' | 'released' | 'unknown';

/**
 * Mira la pantalla con la tecla abajo hasta saber si la CLI graba (§5.3.3). No
 * escribe nada: de una CLI con el dictado apagado, quien llama suelta la tecla y
 * saca lo escrito (`undoHold`).
 */
export async function watchHold(
  spec: HeldVoiceDictation,
  io: HoldWatchIo,
  timing: HoldTiming = HOLD_TIMING,
): Promise<HoldVerdict> {
  const startedAt = io.now();
  let warned = false;
  for (;;) {
    const { clean, cursor } = await io.snapshot();
    // Despues de leer, que es asincrono: se decide sobre una tecla que sigue abajo.
    if (!io.held()) return 'released';
    const state = holdState(spec, clean);
    if (state === 'toggle') return 'toggle';
    if (state === 'recording') {
      io.onState('recording');
      return 'recording';
    }
    if (state === 'warmup' && !warned) {
      warned = true;
      io.onState('warmup');
    }
    const text = boxText(spec, clean);
    if (text !== null) io.onBox?.(text);

    const elapsed = io.now() - startedAt;
    if (!warned && elapsed >= timing.offMs) {
      // Ver entrar los espacios es lo que distingue apagada de atrasada, o de una que lo dice con otras palabras.
      const seen = spacesBeforeCursor(clean, cursor);
      if (seen !== null && seen >= Math.max(timing.minSpaces, Math.floor(io.typed() / 2))) return 'off';
    }
    if (elapsed >= timing.watchMs) return 'unknown';
    await io.wait(timing.pollMs);
  }
}

/**
 * Saca de la caja lo que escribio una tecla con la que la CLI no llego a grabar.
 * Se llama con la tecla ya suelta; antes mira `settleMs` mas, por si la CLI venia
 * atrasada.
 *
 *  - `recording`: si graba. No se escribio nada.
 *  - `undone`: se saco, y se vio salir.
 *  - `left`: no se pudo (no se ve la caja, no hay nada que sacar, la terminal ya
 *    no esta).
 *
 * Nunca borra mas de lo que se escribio, ni otra cosa que espacios: con texto en
 * la caja, a lo sumo los que hay justo antes del cursor. Con la caja en blanco
 * puede sobrar algun borrado, que ahi no hace nada (medido).
 */
export async function undoHold(
  spec: HeldVoiceDictation,
  io: HoldIo,
  held: Pick<HeldKey, 'typed'>,
  settleMs: number,
  timing: HoldTiming = HOLD_TIMING,
): Promise<'recording' | 'undone' | 'left'> {
  const startedAt = io.now();
  let shot = await io.snapshot();
  for (;;) {
    const state = holdState(spec, shot.clean);
    if (state === 'recording' || state === 'toggle') return 'recording';
    const elapsed = io.now() - startedAt;
    if (elapsed >= (state === 'warmup' ? settleMs + timing.warmupMs : settleMs)) break;
    await io.wait(timing.pollMs);
    shot = await io.snapshot();
  }

  const text = boxText(spec, shot.clean);
  // Sin caja a la vista hay un dialogo encima: los borrados caerian en el.
  if (text === null) return 'left';
  const seen = spacesBeforeCursor(shot.clean, shot.cursor) ?? 0;
  const count = text.length === 0 ? held.typed : Math.min(held.typed, seen);
  if (count === 0 || !(await io.write(spec.hold.eraseKey.repeat(count)))) return 'left';

  const deadline = io.now() + timing.erase.timeoutMs;
  for (;;) {
    const { clean, cursor } = await io.snapshot();
    const left = spacesBeforeCursor(clean, cursor);
    // En la caja vacia queda el hueco de detras de la marca.
    if (left === null || left <= Math.max(1, seen - count)) return 'undone';
    if (io.now() >= deadline) return 'left';
    await io.wait(timing.erase.pollMs);
  }
}

/**
 * Cancelar una tecla sin haber visto grabar. Un Esc ahi no cancela un dictado:
 * **interrumpe al agente** (medido el 01-12-2026 con un turno a medias). Se mira
 * un momento, y solo si la CLI si graba sale el Esc; si no, se saca lo escrito.
 */
export async function cancelHeld(
  spec: HeldVoiceDictation,
  io: HoldIo,
  held: HeldKey,
  timing: HoldTiming = HOLD_TIMING,
): Promise<void> {
  if ((await undoHold(spec, io, held, timing.cancelMs, timing)) === 'recording') await io.write(ESC);
}

/**
 * Recoge el dictado de una tecla que se solto. Si la CLI grabo, es
 * `takeDictation`; si no, se saca lo escrito y se dice por que: `off` si se
 * mantuvo lo suficiente y la CLI no dijo nada, `short` si se solto antes.
 */
export async function takeHeldDictation(
  spec: HeldVoiceDictation,
  io: HoldIo & Pick<DictationIo, 'clear'>,
  held: HeldKey,
  timing: DictationTiming = DICTATION_TIMING,
  holdTiming: HoldTiming = HOLD_TIMING,
): Promise<HeldOutcome> {
  let { state } = held;
  const outcome = await takeDictation(
    spec,
    {
      screen: async () => (await io.snapshot()).clean,
      view: () => io.snapshot(),
      wait: (ms) => io.wait(ms),
      now: () => io.now(),
      clear: (keys) => io.clear(keys),
    },
    timing,
    {
      state,
      before: held.before,
      onState: (seen) => {
        if (seen === 'recording' || state === 'none') state = seen;
      },
    },
  );
  if (outcome.kind !== 'empty') return outcome;

  const longEnough = held.heldMs >= holdTiming.offMs;
  // En su modo de un toque la tecla repetida la prende y la apaga, y puede quedar grabando sola.
  if (holdState(spec, (await io.snapshot()).clean) === 'toggle') {
    await io.write(ESC);
    return { kind: 'off' };
  }
  if (state === 'recording' || (await undoHold(spec, io, held, 0, holdTiming)) === 'recording') return outcome;
  // Aviso que faltaba mantener y no llego a grabar: su dictado esta encendido.
  if (state !== 'none' && longEnough) return outcome;
  return { kind: longEnough ? 'off' : 'short' };
}
