/**
 * Llevar una CLI al modo de permiso que eligio el usuario, mirando su pantalla
 * despues de cada tecla (20-12-2026, §5.4.2).
 *
 * Con Claude Code las pulsaciones se cuentan (`planModeChange`): su ciclo es
 * siempre el mismo. Hay CLIs en las que no: un modo entra al ciclo unos segundos
 * despues de abrirlas, o la cuenta no lo tiene, y la misma cantidad de teclas
 * deja la pestana donde nadie pidio. Con esas se aprieta **de a una**: se lee el
 * modo, se aprieta, se espera a ver otro, y se para en el pedido.
 *
 * Lo que no cede:
 *
 *  - **Con un menu abierto no se escribe.** Se mira justo antes de cada tecla: la
 *    misma que cambia el modo aprueba una edicion pendiente.
 *  - **Nunca dos teclas sin haber visto el efecto de la primera.** Si la pantalla
 *    no cambia se deja ahi, y se dice en que modo quedo.
 *  - **Si la CLI no ofrece el modo, queda en el que estaba**: despues de una
 *    vuelta entera, y de las que hagan falta mientras pueda estar por entrar
 *    (`joinUntil`).
 *
 * Sin nombrar ninguna CLI: la lectura la da el adaptador (`readMode`) y la tecla
 * la pone `pty-input.ts`. Puro salvo `io`.
 */

import type { PermissionMode } from '@agent-workbench/shared';
import type { ModeScreenReading, RewindIo } from './agents/adapter.js';
import { waitForStableScreen } from './agents/screen-wait.js';

export interface ModeCycleTiming {
  /** Cada cuanto se mira la pantalla. Una lectura vale si la siguiente da lo mismo. */
  pollMs: number;
  /** Cuanto se espera ver la caja: la CLI puede estar arrancando. */
  firstMs: number;
  /** Cuanto se espera ver el efecto de una tecla. */
  keyMs: number;
  /** Lo mismo si antes el modo no se veia: pasado, lo que se ve es lo que hay. */
  hiddenMs: number;
  /** Entre una vuelta y la siguiente, mientras el modo pueda estar por entrar al ciclo. */
  retryMs: number;
}

export const MODE_CYCLE_TIMING: ModeCycleTiming = {
  pollMs: 40,
  firstMs: 6_000,
  keyMs: 3_000,
  hiddenMs: 1_000,
  retryMs: 1_000,
};

/**
 * Cuanto despues de abrir una CLI puede entrar todavia un modo a su ciclo. Lo
 * medido es 4 segundos (§12.21); de mas, por una PC lenta.
 */
export const MODE_JOIN_WINDOW_MS = 8_000;

/** Mas teclas que esto no son vueltas al ciclo: algo no es como se midio. */
const MAX_PRESSES = 40;

export type ModeCycleFailure =
  /** Hay un menu abierto: no se apreto nada mas. */
  | 'menu'
  /** No se ve el modo, o una tecla no cambio nada. */
  | 'unreadable'
  /** Una vuelta entera sin el modo pedido. */
  | 'not-offered'
  /** La terminal ya no esta. */
  | 'gone';

export type ModeCycleOutcome =
  | { readonly kind: 'done'; readonly mode: PermissionMode }
  /** `mode` es el modo en el que se vio que quedo, o null si no se sabe. */
  | { readonly kind: 'failed'; readonly reason: ModeCycleFailure; readonly mode: PermissionMode | null };

export interface ModeCycleInput {
  readonly io: Pick<RewindIo, 'write' | 'screen' | 'wait' | 'now'>;
  /** Lo que la pantalla dice del modo. */
  readonly read: (lines: readonly string[]) => ModeScreenReading;
  /** La tecla del ciclo. */
  readonly key: string;
  readonly target: PermissionMode;
  /** Hasta cuando un modo que falta puede estar por entrar al ciclo. */
  readonly joinUntil: number;
  readonly timing?: ModeCycleTiming;
}

/** El modo en el que esta la pestana. Uno que la app no conoce solo tiene nombre. */
interface Place {
  readonly name: string;
  readonly mode: PermissionMode | null;
}

export async function cycleToMode(input: ModeCycleInput): Promise<ModeCycleOutcome> {
  const { io, read, key, target, joinUntil, timing = MODE_CYCLE_TIMING } = input;
  const failed = (reason: ModeCycleFailure, mode: PermissionMode | null): ModeCycleOutcome => ({ kind: 'failed', reason, mode });

  /** La primera lectura que cumple y que la siguiente confirma, o null. */
  const settle = async (
    accept: (reading: ModeScreenReading) => boolean,
    timeoutMs: number,
  ): Promise<ModeScreenReading | null> => {
    let last: ModeScreenReading = { kind: 'unknown' };
    const seen = await waitForStableScreen(
      io,
      (lines) => {
        last = read(lines);
        return last.kind !== 'unknown' && accept(last) ? JSON.stringify(last) : null;
      },
      { timeoutMs, pollMs: timing.pollMs },
    );
    return seen === null ? null : last;
  };

  const first = await settle(() => true, timing.firstMs);
  if (first === null) return failed('unreadable', null);
  if (first.kind === 'menu') return failed('menu', null);
  // Con texto escrito en la caja y sin lugar para el modo, despues de la tecla tampoco se veria: no se toca.
  if (first.kind === 'hidden' && first.afterKey === null) return failed('unreadable', null);

  let shown: ModeScreenReading = first;
  let at = placeOf(shown, false);
  /** A donde se vuelve si el modo no aparece. Sin verlo al empezar, lo dice la primera vuelta. */
  let home = at?.name ?? null;
  let turn = new Set(at === null ? [] : [at.name]);

  for (let presses = 0; presses < MAX_PRESSES; presses += 1) {
    if (at?.mode === target) return { kind: 'done', mode: target };

    // Justo antes de la tecla: un menu que se abrio recien se la comeria.
    if (read(await io.screen()).kind === 'menu') return failed('menu', at?.mode ?? null);
    if (!io.write(key)) return failed('gone', at?.mode ?? null);

    // Lo que se espera es otra lectura, no otro modo: en manual puede no verse ninguno.
    const before = JSON.stringify(shown);
    const hidden: boolean = shown.kind === 'hidden';
    const changed = await settle((reading) => JSON.stringify(reading) !== before, hidden ? timing.hiddenMs : timing.keyMs);
    // Si antes no se veia y sigue sin verse, la tecla llevo al modo que no se ve.
    const now: ModeScreenReading | null = changed ?? (hidden ? read(await io.screen()) : null);
    if (now === null) return failed('unreadable', at?.mode ?? null);
    if (now.kind === 'menu') return failed('menu', null);
    const previous: Place | null = at;
    at = placeOf(now, true);
    if (at === null) return failed('unreadable', null);
    shown = now;

    if (!turn.has(at.name)) {
      turn.add(at.name);
      continue;
    }
    // Una vuelta entera sin el pedido. Primero se vuelve al modo en el que estaba.
    home ??= previous?.name ?? at.name;
    if (at.name !== home) continue;
    if (io.now() >= joinUntil) return failed('not-offered', at.mode);
    await io.wait(timing.retryMs);
    turn = new Set([at.name]);
  }
  return failed('not-offered', at?.mode ?? null);
}

/** Donde dice la lectura que esta la pestana. Que no se vea el modo solo dice algo despues de la tecla. */
function placeOf(reading: ModeScreenReading, afterKey: boolean): Place | null {
  if (reading.kind === 'mode') return { name: reading.name, mode: reading.mode };
  if (afterKey && reading.kind === 'hidden' && reading.afterKey !== null) {
    return { name: reading.afterKey, mode: reading.afterKey };
  }
  return null;
}
