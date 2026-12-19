/**
 * Lo que en Windows se le escribe a una CLI como teclas, y no como texto
 * (`AgentInput.windowsKeys`, 17-12-2026, §10.11).
 *
 * En Windows, lo que se escribe en una pty pasa por la consola del sistema, que
 * se lo entrega a la CLI tecla por tecla. Un caracter que no esta en el teclado
 * de la PC lo convierte en Alt y su codigo, y llega al *soltar* Alt: una CLI que
 * solo mira las teclas que bajan no lo lee. Medido con Codex y Antigravity: se
 * pierden las flechas, las comillas curvas, los guiones largos, los acentos
 * sueltos, el espacio duro y los emojis, enteros o en parte.
 *
 * La misma consola acepta una tecla con su caracter (win32-input-mode), y asi
 * llega todo. Va asi **todo lo que no es ASCII**, tambien las letras que ya
 * llegaban: cuales se pierden depende del teclado y de la version de Windows, y
 * no vale la pena adivinarlo.
 *
 * Desde la primera de estas teclas, la consola **retiene el ESC con que termina
 * una escritura**, esperando el resto de una secuencia, y lo junta con la que
 * sigue: un Esc y despues una `a` llegaban como Alt+a, y ni Detener ni volver
 * atras ni el Esc de la solapa CLI hacian nada (medido el 19-12-2026). Por eso
 * tambien va como tecla ese ESC del final, solo o con lo que la consola retiene
 * con el.
 *
 * Puro y sin pty: lo prueba `check-composer-input.mjs`.
 */

import type { WindowsKeys } from './agents/adapter.js';

/**
 * Lo que la consola escribe al arrancar cuando acepta estas teclas. Una que no
 * lo avisa (medido con la de 2023) las deja escritas como texto en la caja.
 */
const ACCEPTS_KEYS = '\x1b[?9001h';

/** Los modificadores, con los valores de la consola. */
const ALT = 0x02;
const SHIFT = 0x10;

/** `ESC[tecla;posicion;caracter;baja;modificadores;veces_`. Sin tecla ni posicion: solo el caracter. */
function key(vk: number, scan: number, unit: number, down: boolean, state: number): string {
  return `\x1b[${vk};${scan};${unit};${down ? 1 : 0};${state};1_`;
}

/** Una tecla que baja y sube. */
function press(vk: number, scan: number, unit: number, state: number): string {
  return key(vk, scan, unit, true, state) + key(vk, scan, unit, false, state);
}

/**
 * Lo que va como tecla, de a uno y con el ESC que tenga delante, que es Alt:
 * todo lo que no es ASCII (la mitad suelta de un emoji queda afuera: se juntaria
 * con la de otro) y, en la CLI que lo pide, el salto de linea. Y al final de lo
 * escrito, un ESC solo o con lo que la consola retiene con el: lo que abre una
 * secuencia (`[`, `O`, `]`, `P`, `X`, `^`, `_`), otro ESC o Borrar.
 */
const TO_KEYS = /\x1b?[\u0080-\ud7ff\ue000-\u{10ffff}]|\x1b[\x1b[O\]PX^_\x7f]?$/gu;
const TO_KEYS_AND_NEWLINES = /\x1b?[\u0080-\ud7ff\ue000-\u{10ffff}\n]|\x1b[\x1b[O\]PX^_\x7f]?$/gu;

function keysOf(token: string): string {
  const alt = token.length > 1 && token.startsWith('\x1b');
  const char = alt ? token.slice(1) : token;
  const state = alt ? ALT : 0;
  // Esc y Borrar, con su tecla y su posicion: como los da la consola de lo escrito tal cual (medido). Alt+Esc
  // no llega: la consola no la entrega como tecla, como desde Windows Terminal (es un atajo de Windows), y lo que
  // sigue llega bien. Nadie la manda: Windows no se la deja al navegador.
  if (char === '\x1b') return press(27, 1, 27, state);
  if (char === '\x7f') return press(8, 14, 8, state);
  // Shift+Enter. La consola convierte un `\n` en Ctrl+Enter, que Codex toma como salto solo si ya venia juntando un pegado.
  if (char === '\n') return press(13, 28, 13, SHIFT | state);
  // Un emoji son dos mitades, y solo bajan: esas CLIs leen una mitad tambien al subir, y saldria dos veces.
  if (char.length === 2) return key(0, 0, char.charCodeAt(0), true, state) + key(0, 0, char.charCodeAt(1), true, state);
  // Los demas bajan y suben: sin la que sube, la consola junta en uno dos iguales seguidos (`──`).
  return press(0, 0, char.charCodeAt(0), state);
}

/**
 * Una tecla sin caracter que sube: no escribe nada. Va delante porque la consola
 * lee de a 4 KB y, hasta ver la primera de estas secuencias, un ESC que cae al
 * final de un trozo lo entrega como la tecla Escape (segun su fuente).
 */
const OPENER = key(0, 0, 0, false, 0);

/** El texto tal como se escribe en la consola. Lo demas, con sus secuencias de escape, sale byte por byte igual. */
export function asWindowsKeys(data: string, keys: WindowsKeys): string {
  const written = data.replace(keys.newlines ? TO_KEYS_AND_NEWLINES : TO_KEYS, keysOf);
  return written === data ? data : `${OPENER}${written}`;
}

/** El teclado de una pty: convierte lo que se le escribe desde que su consola avisa que acepta estas teclas. */
export class WindowsKeyboard {
  private readonly keys: WindowsKeys | null;
  private accepted = false;
  /** El final de lo ultimo que escribio la pty, por si el aviso llega partido. */
  private tail = '';

  constructor(keys: WindowsKeys | undefined, platform: NodeJS.Platform) {
    this.keys = platform === 'win32' ? (keys ?? null) : null;
  }

  /** Lo que sale de la pty. Deja de mirar en cuanto ve el aviso, que es de los primeros bytes. */
  watch(output: string): void {
    if (this.keys === null || this.accepted) return;
    const seen = this.tail + output;
    this.accepted = seen.includes(ACCEPTS_KEYS);
    this.tail = this.accepted ? '' : seen.slice(1 - ACCEPTS_KEYS.length);
  }

  encode(data: string): string {
    return this.keys !== null && this.accepted ? asWindowsKeys(data, this.keys) : data;
  }
}
