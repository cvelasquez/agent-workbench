/**
 * Contestador del dialogo de confianza de Antigravity CLI para una carpeta de
 * rama aparte que acaba de crear Agent Workbench (pedido del usuario, 30-12-2026).
 *
 * Solo corre cuando el servidor pasa `autoTrust: true` en `SpawnedContext`
 * (nunca en un `terminal.open` cualquiera ni por orden del cliente). Medido con
 * la 1.4.3 a 1.6.5 (§12.6, §12.14, §12.19): el dialogo pregunta si se confia
 * en la carpeta y arranca con `> Yes, I trust this folder` seleccionado, seguido
 * de `No, exit`.
 *
 * Para no mandar un Enter a ciegas en otro menu, exige las tres marcas sobre la
 * pantalla emulada (con los espacios normalizados para pty angostas) en dos
 * lecturas seguidas, se cancela en cuanto el usuario escribe en la terminal o
 * la CLI ya esta lista, y manda `\r` una sola vez.
 */

import type { PtyScreen } from '../../pty-screen.js';
import { antigravityReadyScreen } from './ready-screen.js';

const TRUST_QUESTION = /Do you trust the contents of this project\?/i;
const TRUST_YES_SELECTED = />\s*Yes,\s*I\s*trust\s*this\s*folder/i;
const TRUST_NO_OPTION = /No,\s*exit/i;

/** Cada cuanto se mira la pantalla mientras la CLI arranca. */
const DEFAULT_CHECK_MS = 250;
/** Cuanto se espera antes de dejar de mirar. */
const DEFAULT_DEADLINE_MS = 30_000;

export type AutoTrustOutcome = 'answered' | 'not-needed' | 'timeout' | 'cancelled';

export interface AutoTrustOptions {
  watchScreen: () => PtyScreen | null;
  /** Escribe en la pty. Devuelve false si la terminal ya no esta. */
  write: (data: string) => boolean;
  /** Se llama una sola vez, al terminar. */
  onDone?: (outcome: AutoTrustOutcome) => void;
  checkMs?: number;
  deadlineMs?: number;
}

/** true si la pantalla muestra el dialogo de confianza con "Yes, I trust this folder" marcado. */
export function trustDialogShowsYes(lines: readonly string[]): boolean {
  const flat = lines.join(' ').replace(/\s+/g, ' ');
  return TRUST_QUESTION.test(flat) && TRUST_YES_SELECTED.test(flat) && TRUST_NO_OPTION.test(flat);
}

/**
 * Contesta Enter cuando el dialogo de confianza aparece en pantalla con "Yes,
 * I trust this folder" seleccionado. Devuelve `cancel` y `check` (para pruebas).
 */
export function autoAnswerTrustDialog(options: AutoTrustOptions): {
  cancel(): void;
  check(): Promise<void>;
} {
  const screen = options.watchScreen();
  if (screen === null) {
    options.onDone?.('cancelled');
    return { cancel: () => undefined, check: async () => undefined };
  }

  let finished = false;
  let checking = false;
  let seenOnce = false;
  const checkMs = options.checkMs ?? DEFAULT_CHECK_MS;
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;

  const finish = (outcome: AutoTrustOutcome): void => {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    clearTimeout(deadline);
    screen.dispose();
    options.onDone?.(outcome);
  };

  const check = async (): Promise<void> => {
    if (finished || checking) return;
    checking = true;
    try {
      const lines = await screen.lines();
      if (finished) return;
      if (antigravityReadyScreen(lines)) {
        finish('not-needed');
        return;
      }
      if (!trustDialogShowsYes(lines)) {
        seenOnce = false;
        return;
      }
      if (!seenOnce) {
        seenOnce = true;
        return;
      }
      // Se marca antes de escribir para no mandar dos Enter.
      finish('answered');
      options.write('\r');
    } catch {
      finish('cancelled');
    } finally {
      checking = false;
    }
  };

  const timer = setInterval(() => {
    void check();
  }, checkMs);
  timer.unref();
  const deadline = setTimeout(() => finish('timeout'), deadlineMs);
  deadline.unref();

  return {
    cancel: () => finish('cancelled'),
    check,
  };
}
