/**
 * La voz que se arranca con un comando (Antigravity), manejada mirando la
 * pantalla (23-12-2026, §5.3.3).
 *
 * La app la terminaba a ciegas: `/voice stop` y Enter para la charla en vivo,
 * Enter o Esc para el dictado. Con un permiso abierto ese Enter **aprobaba el
 * comando pendiente**, y la charla seguia con el microfono abierto y el boton
 * apagado. Aca ninguna tecla sale sin ver antes quien la va a recibir.
 *
 * Medido con la 1.6.3 (pantallas en `fixtures/voice-call-screens.mjs`):
 *
 *  - **La charla** se cuelga con F7 en cualquier estado con la caja a la vista
 *    (quieta, con algo escrito, trabajando), sin tocar lo escrito ni cortar al
 *    agente. **Con un permiso abierto no hay como colgarla**: las teclas son del
 *    permiso, F7 no hace nada y la pantalla no la nombra. Recien pedida, antes de
 *    que se dibuje, F7 se pierde.
 *  - **El dictado** recibe las teclas aunque un permiso tape la caja: Enter y F5
 *    insertan, Esc descarta y el permiso queda como estaba. Si la grabacion ya se
 *    habia cortado sola, esas teclas son del permiso: Enter lo aprueba, Esc lo
 *    rechaza y F5 empieza una grabacion que no se ve.
 *
 * Puro salvo `io`: lo prueba `check-native-voice.mjs` con la CLI simulada. Sin
 * nombrar ninguna: lo que se lee y las teclas los declara el adaptador.
 */

import type { VoiceHangUpWait } from '@agent-workbench/shared';
import type { NativeVoiceCall, NativeVoiceDictation } from './agents/adapter.js';
import { boxText, dictationBusy, takeDictation, type DictationOutcome } from './voice-dictation.js';

const ENTER = '\r';
const ESC = '\u001b';

/** Lo que ordeno la ventana: terminar (y quedarse con lo dictado) o descartar. Una charla se cuelga con las dos. */
export type VoiceOrder = 'stop' | 'cancel';

/**
 * Por que no se puede escribir el comando que arranca la voz. `covered`: algo
 * tapa la caja (un permiso, un menu) y el Enter del comando lo contestaria.
 * `draft`: hay algo escrito, y el comando saldria junto con eso como un mensaje
 * (§5.3.1). null: se puede.
 */
export function voiceCommandBlocker(spec: NativeVoiceDictation, lines: readonly string[]): 'covered' | 'draft' | null {
  const typed = boxText(spec, lines);
  if (typed === null) return 'covered';
  return typed.length > 0 ? 'draft' : null;
}

interface CommandIo {
  wait(ms: number): Promise<void>;
  now(): number;
  /** Escribe teclas por la fila de la pestana. false si no se pudo. */
  write(keys: string): Promise<boolean>;
  /** La pestana sigue con su CLI viva y esta voz sigue siendo la suya. */
  alive(): boolean;
}

export interface CallIo extends CommandIo {
  /** La pantalla de la CLI, de arriba abajo. */
  lines(): Promise<readonly string[]>;
  /** Ya se pidio colgar. */
  asked(): boolean;
  /** Se pidio colgar y sigue abierta: por que. Una vez por motivo. */
  onWaiting(wait: VoiceHangUpWait): void;
}

export interface CallTiming {
  pollMs: number;
  /** Pedido colgar, cuanto tiene que faltar la charla en la pantalla para darla por colgada. */
  endedMs: number;
  /** Lo mismo sin haberlo pedido: se colgo en la CLI, o se corto. Mas largo, para no creerle a un redibujo. */
  lostMs: number;
  /** Cuanto puede tardar en dibujarse una charla recien pedida. */
  startGraceMs: number;
  /** Cada cuanto se insiste con la tecla. */
  retryMs: number;
  /** Cuanto tiene que estar tapada para decirlo: menos es un redibujo. */
  coveredMs: number;
  /** Con la charla a la vista y sin que la tecla la cuelgue, cuando se dice. */
  stuckMs: number;
}

export const CALL_TIMING: CallTiming = {
  pollMs: 100,
  endedMs: 300,
  lostMs: 1_500,
  startGraceMs: 4_000,
  retryMs: 1_200,
  coveredMs: 400,
  stuckMs: 4_000,
};

/**
 * Sigue una charla en vivo hasta que termina: porque se pidio colgarla, porque
 * se colgo en la CLI o porque la CLI ya no esta.
 *
 * Colgar no se da por hecho al apretar la tecla: se espera a verla colgada, y
 * con algo que tapa la caja se espera a que se destape, sin plazo. Mientras
 * tanto el microfono sigue abierto, y se dice (`onWaiting`).
 */
export async function followCall(spec: NativeVoiceCall, io: CallIo, timing: CallTiming = CALL_TIMING): Promise<void> {
  const startedAt = io.now();
  let seen = false;
  let coveredSince: number | null = null;
  let missingSince: number | null = null;
  let pressedAt: number | null = null;
  let tryingSince: number | null = null;
  let told: VoiceHangUpWait | null = null;
  const tell = (wait: VoiceHangUpWait): void => {
    if (told === wait) return;
    told = wait;
    io.onWaiting(wait);
  };

  while (io.alive()) {
    const live = spec.isLive(await io.lines());
    const now = io.now();
    const asked = io.asked();
    if (live !== false) missingSince = null;
    if (live !== null) coveredSince = null;

    if (live === null) {
      tryingSince = null;
      coveredSince ??= now;
      if (asked && now - coveredSince >= timing.coveredMs) tell('prompt');
    } else if (live) {
      seen = true;
      if (asked) {
        tryingSince ??= now;
        if (pressedAt === null || now - pressedAt >= timing.retryMs) {
          pressedAt = now;
          await io.write(spec.hangUpKey);
        }
        if (now - tryingSince >= timing.stuckMs) tell('stuck');
      }
    } else {
      missingSince ??= now;
      const missing = now - missingSince;
      // La que no llego a verse puede estar por dibujarse: sin esperarla quedaria abierta sin que nadie lo sepa.
      if (asked ? missing >= timing.endedMs && (seen || now - startedAt >= timing.startGraceMs) : seen && missing >= timing.lostMs) return;
    }
    await io.wait(timing.pollMs);
  }
}

export interface CommandDictationIo extends CommandIo {
  /** La pantalla de la CLI sin lo atenuado, de arriba abajo. */
  screen(): Promise<readonly string[]>;
  /** Lo que ordeno la ventana; null mientras se dicta. */
  order(): VoiceOrder | null;
}

export interface CommandDictationTiming {
  pollMs: number;
  /** Cuanto puede tardar la CLI en mostrar que se conecta, despues del comando. */
  startGraceMs: number;
  /** Cuanto tiene que estar tapada la caja para creerlo: menos es un redibujo. */
  coveredMs: number;
  /** Tapada antes de haberla visto grabar, cuanto se le da a la CLI para atender el comando antes del Esc. */
  unseenMs: number;
}

export const COMMAND_DICTATION_TIMING: CommandDictationTiming = { pollMs: 60, startGraceMs: 4_000, coveredMs: 240, unseenMs: 1_500 };

/** Lo que la pantalla dice de la grabacion: que sigue, que no, o que algo tapa la caja y no se sabe. */
type DictationSight = 'on' | 'off' | 'covered';

function sightOf(spec: NativeVoiceDictation, lines: readonly string[]): DictationSight {
  if (dictationBusy(spec, lines)) return 'on';
  return spec.readBox(lines) === null ? 'covered' : 'off';
}

/**
 * La tecla que termina la grabacion, o ninguna. `last` es lo ultimo que se vio
 * de ella: con algo que tapa la caja es lo unico que dice a quien le llega.
 */
function endKey(spec: NativeVoiceDictation, sight: DictationSight, last: 'on' | 'off', order: VoiceOrder): string {
  if (sight === 'on') return order === 'stop' ? ENTER : ESC;
  if (sight === 'off' || last === 'off') return '';
  // Recien tapada y grabando: la tecla es de la grabacion, y la de insertar no podria contestar el permiso.
  return order === 'stop' ? (spec.insertKey ?? ESC) : ESC;
}

/**
 * Sigue un dictado hasta que la ventana lo suelta o lo cancela, y lo termina con
 * la tecla que corresponde a lo que hay en la pantalla. `stopped`: hay algo que
 * recoger (`collectCommandDictation`).
 *
 * **Un permiso que aparece mientras se dicta lo termina ahi mismo**, con lo dicho
 * hasta entonces. La grabacion sigue detras sin que se vea y se queda con las
 * teclas con las que el usuario quiere contestar; y si se corta sola ahi atras,
 * ya no hay tecla que sirva: Enter aprueba y F5 empieza otra.
 */
export async function endCommandDictation(
  spec: NativeVoiceDictation,
  io: CommandDictationIo,
  timing: CommandDictationTiming = COMMAND_DICTATION_TIMING,
): Promise<'stopped' | 'cancelled' | 'gone'> {
  const startedAt = io.now();
  let last: 'on' | 'off' | null = null;
  let coveredSince: number | null = null;
  let pressedUnseen = false;
  while (io.alive()) {
    const sight = sightOf(spec, await io.screen());
    const now = io.now();
    const elapsed = now - startedAt;
    if (sight === 'covered') coveredSince ??= now;
    else coveredSince = null;
    // La caja a la vista sin haberla visto grabar no dice nada hasta que pase un momento: la CLI puede estar por empezar.
    if (sight === 'on') last = 'on';
    else if (sight === 'off' && (last !== null || elapsed >= timing.startGraceMs)) last = 'off';
    const hidden = last === 'on' && coveredSince !== null && now - coveredSince >= timing.coveredMs;
    const order = io.order() ?? (hidden ? 'stop' : null);
    if (order !== null) {
      if (last !== null) {
        const key = endKey(spec, sight, last, order);
        if (key !== '' && !(await io.write(key))) return 'gone';
        return order === 'stop' ? 'stopped' : 'cancelled';
      }
      /*
        Tapada antes de haberla visto grabar: no se sabe si graba. Un Esc la
        descarta o, a lo sumo, rechaza el permiso; no aprueba nada. Y se sigue
        mirando: si al destaparse graba, se la termina.
      */
      if (sight === 'covered' && !pressedUnseen && elapsed >= timing.unseenMs) {
        pressedUnseen = true;
        if (!(await io.write(ESC))) return 'gone';
      }
    }
    await io.wait(timing.pollMs);
  }
  return 'gone';
}

/**
 * Lo dictado, de la caja de la CLI al cuadro. Con algo que la tapa se espera a
 * que se destape, sin plazo: el texto esta ahi, y decir que no se oyo nada seria
 * mentira.
 */
export async function collectCommandDictation(
  spec: NativeVoiceDictation,
  io: Omit<CommandDictationIo, 'order'>,
  timing: CommandDictationTiming = COMMAND_DICTATION_TIMING,
): Promise<DictationOutcome> {
  while (io.alive() && sightOf(spec, await io.screen()) === 'covered') await io.wait(timing.pollMs);
  if (!io.alive()) return { kind: 'empty' };
  return takeDictation(spec, { screen: () => io.screen(), wait: (ms) => io.wait(ms), now: () => io.now(), clear: (keys) => io.write(keys) });
}
