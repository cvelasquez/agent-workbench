/**
 * Mandarle el primer mensaje a una conversacion nueva de una CLI que no avisa
 * cuando esta lista (hito 63, §6.6.1): una nota con ✈ a Codex o Antigravity.
 *
 * Es el camino de los mensajes programados del hito 52 (`delivery.ts`) para una
 * pestana que todavia no tiene conversacion: las dos CLIs la crean con el
 * primer mensaje (§10.1, §12.5). Tres pasos, con todo inyectado para que el
 * chequeo lo pruebe sin pty:
 *
 *  1. **Nueva y lista.** La pestana tiene la CLI viva y ninguna conversacion:
 *     si tiene una, no es nueva y no se escribe nada. Lista lo dice su pantalla
 *     emulada (`readyScreen`, lo medido de cada CLI), **la misma durante 1,5 s**
 *     y no dos lecturas seguidas como un mensaje programado: medido con Codex
 *     0.172, una CLI recien abierta muestra la caja vacia y a los 0,4 a 0,75 s
 *     la tapa con un menu (una version nueva, configurar su sandbox). Un dialogo
 *     del arranque no es la caja vacia: la app espera sin escribir, y el
 *     usuario lo contesta en la solapa CLI. Libre no hace falta mirarlo: sin
 *     conversacion, el agente no trabaja.
 *  2. **Escribirlo** por el camino del cuadro (`submit-message.ts`), con sus
 *     guardas, sus imagenes y sus adjuntos. Ese camino avisa `noteSubmitted`
 *     antes de la primera pieza, que es lo que deja casar la sesion de Codex
 *     (§10.4), y deja la burbuja "enviado" (§6.35.2). **Si una guarda lo frena
 *     sin que nada llegara a la pty**, se vuelve al paso 1 dentro del mismo
 *     plazo: medido con Codex 0.172, su aviso de version nueva sale medio
 *     segundo despues de verse la caja vacia (§10.25).
 *  3. **Verlo llegar**: la pestana recibe su conversacion. Codex la casa por el
 *     texto del mensaje y el log de Antigravity la anuncia al recibirlo. Si no
 *     llega en el plazo de la CLI, queda "no se sabe si llego" y no se
 *     reintenta: mandarlo dos veces es peor que pedirle al usuario que mire.
 */

import type { TerminalId } from '@agent-workbench/shared';
import { prepareSubmit, runSubmit, type SubmitMessageDeps, type SubmitRequest, type SubmitResult } from './submit-message.js';

/** Cada cuanto se mira, esperando a la CLI y despues la conversacion. */
export const FIRST_MESSAGE_POLL_MS = 250;

/** Cuanto se espera a que la CLI se vea lista: lo mismo que un mensaje programado. */
export const FIRST_MESSAGE_READY_TIMEOUT_MS = 60_000;

/**
 * Cuanto tiene que mantenerse la caja vacia antes de escribir. Medido con
 * Codex 0.172 (§10.25): el aviso de version nueva tapo la caja a los 0,62 a
 * 0,75 s de verse, y el menu de su sandbox a los 0,375 s. El doble del peor.
 */
export const FIRST_MESSAGE_STABLE_MS = 1_500;

/** Lo que el envio mira de la pestana en cada vuelta. */
export interface FirstMessageTab {
  /** La CLI tiene proceso. */
  alive: boolean;
  /** Vacio mientras la conversacion no existe. */
  sessionId: string;
}

/** Lo que devolvio un intento de escribir. */
export interface FirstMessageAttempt {
  /** `refusal`: se rechazo antes de encolar. */
  result: SubmitResult | { kind: 'refusal' };
  /** Si algo (una pieza o una tecla) llego a la pty. */
  wrote: boolean;
}

export interface FirstMessageDeps {
  /** La pestana ahora, o null si ya no esta. */
  tab(terminalId: TerminalId): FirstMessageTab | null;
  /** La pantalla emulada de la pestana, o null si no tiene proceso. */
  screen(terminalId: TerminalId): { lines(): readonly string[] | Promise<readonly string[]>; dispose(): void } | null;
  /** El envio del cuadro con sus guardas, con el texto, las imagenes y los adjuntos ya decididos por quien llama. */
  submit(terminalId: TerminalId): Promise<FirstMessageAttempt>;
  now(): number;
  wait(ms: number): Promise<void>;
}

export interface FirstMessageRequest {
  terminalId: TerminalId;
  /** true si la pantalla muestra la caja vacia y nada encima (`ScheduledSendSupport.readyScreen`). */
  readyScreen(lines: readonly string[]): boolean;
  /** Cuanto se espera, en total, a que la CLI se vea lista y deje escribir. */
  readyTimeoutMs: number;
  /** Cuanto se espera a que la pestana reciba su conversacion (`confirmTimeoutMs` de la CLI). */
  confirmTimeoutMs: number;
  pollMs?: number;
  /** Cuanto tiene que mantenerse la caja vacia; por omision, `FIRST_MESSAGE_STABLE_MS`. */
  stableMs?: number;
}

/**
 * Como termino. Solo `sent` es exito.
 *
 *  - `gone`: la pestana ya no esta.
 *  - `has-conversation`: ya tenia conversacion, no es nueva. Nada escrito.
 *  - `not-ready`: la CLI no se vio lista en el plazo, se cerro, o una
 *    interrupcion descarto el envio antes de empezar. Nada escrito: la nota va
 *    al cuadro.
 *  - `prepare-failed`: no se pudieron guardar las imagenes o los adjuntos. Nada escrito.
 *  - `nothing`: no habia nada que mandar.
 *  - `cli-draft`: la caja de la CLI tenia algo que no se pudo apartar (§5.3.1).
 *  - `refused`: la terminal no acepto una pieza (se durmio o se cerro).
 *  - `interrupted`: se freno o se corto despues de escribir algo; pudo quedar
 *    en la caja de la CLI.
 *  - `unconfirmed`: se escribio y la pestana no recibio su conversacion.
 */
export type FirstMessageOutcome =
  | { kind: 'sent' }
  | { kind: 'gone' }
  | { kind: 'has-conversation' }
  | { kind: 'not-ready' }
  | { kind: 'prepare-failed' }
  | { kind: 'nothing' }
  | { kind: 'cli-draft' }
  | { kind: 'refused' }
  | { kind: 'interrupted' }
  | { kind: 'unconfirmed' };

/**
 * Un intento por el camino del cuadro (`prepareSubmit` y `runSubmit`), con el
 * Enter, contando si algo llego a la pty: una guarda que frena antes de la
 * primera pieza deja volver a esperar. `noteSubmitted` lo avisa `runSubmit`
 * antes de escribir, tambien en un intento que despues se frena: repetido con
 * el mismo texto no cambia a que conversacion se casa (§10.4).
 */
export async function submitFirstMessage(
  deps: SubmitMessageDeps,
  terminalId: TerminalId,
  request: Omit<SubmitRequest, 'send' | 'onWritten'>,
): Promise<FirstMessageAttempt> {
  const plan = prepareSubmit(deps, terminalId);
  if ('refusal' in plan) return { result: { kind: 'refusal' }, wrote: false };
  let wrote = false;
  const result = await runSubmit(deps, plan, {
    ...request,
    send: true,
    write: (piece) => {
      const written = request.write(piece);
      if (written) wrote = true;
      return written;
    },
  });
  return { result, wrote };
}

type Wait = 'ready' | 'gone' | 'has-conversation' | 'not-ready';

/** Hasta que la caja vacia se mantiene `stableMs` sin cambiar, o hasta que no tenga sentido seguir. */
async function waitUntilReady(
  deps: FirstMessageDeps,
  request: FirstMessageRequest,
  screen: { lines(): readonly string[] | Promise<readonly string[]> },
  deadline: number,
  pollMs: number,
): Promise<Wait> {
  const stableMs = request.stableMs ?? FIRST_MESSAGE_STABLE_MS;
  let previous: string | null = null;
  let since = 0;
  for (;;) {
    const tab = deps.tab(request.terminalId);
    if (tab === null) return 'gone';
    // El usuario le escribio a la CLI mientras tanto: la conversacion ya no es nueva.
    if (tab.sessionId.length > 0) return 'has-conversation';
    if (!tab.alive) return 'not-ready';
    // Vencido el plazo no se escribe, aunque la caja recien se vea estable.
    if (deps.now() >= deadline) return 'not-ready';
    const lines = await screen.lines();
    const key = lines.join('\n');
    if (request.readyScreen(lines)) {
      if (key !== previous) {
        previous = key;
        since = deps.now();
      } else if (deps.now() - since >= stableMs) {
        return 'ready';
      }
    } else {
      previous = null;
    }
    await deps.wait(pollMs);
  }
}

export async function deliverFirstMessage(deps: FirstMessageDeps, request: FirstMessageRequest): Promise<FirstMessageOutcome> {
  const { terminalId } = request;
  const pollMs = request.pollMs ?? FIRST_MESSAGE_POLL_MS;
  const first = deps.tab(terminalId);
  if (first === null) return { kind: 'gone' };
  if (first.sessionId.length > 0) return { kind: 'has-conversation' };
  if (!first.alive) return { kind: 'not-ready' };

  const screen = deps.screen(terminalId);
  if (screen === null) return { kind: 'not-ready' };
  let attempt: FirstMessageAttempt;
  try {
    const deadline = deps.now() + request.readyTimeoutMs;
    for (;;) {
      // 1. Nueva y lista.
      const ready = await waitUntilReady(deps, request, screen, deadline, pollMs);
      if (ready !== 'ready') return { kind: ready };
      // 2. Escribirlo.
      attempt = await deps.submit(terminalId);
      const stoppedBeforeWriting =
        !attempt.wrote && (attempt.result.kind === 'blocked' || attempt.result.kind === 'refusal');
      if (!stoppedBeforeWriting) break;
      // Algo aparecio en la pantalla antes de la primera pieza: se vuelve a esperar.
      if (deps.now() >= deadline) return { kind: 'not-ready' };
      await deps.wait(pollMs);
    }
  } finally {
    screen.dispose();
  }

  switch (attempt.result.kind) {
    case 'written':
      break;
    case 'refusal':
    case 'dropped':
      return { kind: 'not-ready' };
    case 'prepare-failed':
      return { kind: 'prepare-failed' };
    case 'nothing':
      return { kind: 'nothing' };
    case 'cli-draft':
      return { kind: 'cli-draft' };
    case 'refused':
      return { kind: 'refused' };
    case 'blocked':
    case 'interrupted':
    case 'failed':
      return { kind: 'interrupted' };
  }

  // 3. Verlo llegar: la pestana recibe su conversacion.
  const confirmDeadline = deps.now() + request.confirmTimeoutMs;
  for (;;) {
    const tab = deps.tab(terminalId);
    if (tab === null) return { kind: 'gone' };
    if (tab.sessionId.length > 0) return { kind: 'sent' };
    if (deps.now() >= confirmDeadline) return { kind: 'unconfirmed' };
    await deps.wait(pollMs);
  }
}
