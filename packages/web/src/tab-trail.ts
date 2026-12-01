/**
 * A qué pestaña se vuelve al cerrar una (30-11-2026, pedido del usuario, §6.8.1):
 * a la última en la que se estuvo. Hasta ese día se volvía siempre a la primera
 * de la barra. Las consolas del pie hacen lo mismo (§6.0.1).
 *
 * Por qué esa y no la vecina, como un navegador: aquí las pestañas son pocas y
 * son conversaciones entre las que se va y se viene, y la vecina puede ser de
 * otro proyecto. La vecina queda de respaldo, para cuando no hay ninguna
 * anterior: la de la derecha o, si se cerró la última de la fila, la de la
 * izquierda.
 *
 * Cuatro reglas:
 *
 *  - **El recorrido es de la ventana**, como la pestaña activa: lo que se mira en
 *    el teléfono no mueve lo de la PC. Va a `sessionStorage`, así que sobrevive
 *    a F5 y no a reiniciar el servidor, que cambia los ids.
 *  - **Es el mismo de `Shift+Tab`** (§5.0): cerrar deja donde él habría llevado.
 *  - **Pasar de largo no es estar.** Con `Alt` apretado, las pestañas por las que
 *    pasa `Alt+→` no entran al recorrido; entra aquella en la que se suelta, como
 *    en el `Alt+Tab` del sistema. Sin reloj a propósito: "estuve más de un
 *    segundo" volvería unas veces a una y otras veces a otra.
 *  - **Cada consola es de una carpeta**: se vuelve a la última que se usó en esa
 *    carpeta, también al volver a su proyecto.
 *
 * Puro, sin React ni DOM: lo prueba `check-tab-trail.mjs`.
 */

import type { TerminalDescriptor, TerminalId } from '@agent-workbench/shared';

/** Lo que se vio, de lo que hace más que no se mira a lo último. */
export type Seen = readonly TerminalId[];

/** Un guardado con más que esto, o con un id más largo, no lo escribió la app. */
const MAX_SEEN = 200;
const MAX_ID_LENGTH = 100;

function see(seen: Seen, id: TerminalId): Seen {
  if (seen[seen.length - 1] === id) return seen;
  return [...seen.filter((item) => item !== id), id];
}

/** Lo último que se vio de las que hay en `among`, o null. `except` no cuenta. */
function lastSeen(seen: Seen, among: readonly TerminalId[], except: TerminalId | null = null): TerminalId | null {
  for (let index = seen.length - 1; index >= 0; index -= 1) {
    const id = seen[index];
    if (id !== undefined && id !== except && among.includes(id)) return id;
  }
  return null;
}

/** La vecina de una que se cerró: la de la derecha que siga abierta o, si no hay, la de la izquierda. */
function neighborOf(
  closed: TerminalId | null,
  before: readonly TerminalId[],
  open: readonly TerminalId[],
): TerminalId | null {
  const index = closed === null ? -1 : before.indexOf(closed);
  if (index === -1) return null;
  const right = before.slice(index + 1).find((id) => open.includes(id));
  const left = before.slice(0, index).reverse().find((id) => open.includes(id));
  return right ?? left ?? null;
}

function sameItems(a: readonly TerminalId[], b: readonly TerminalId[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export function serializeSeen(seen: Seen): string {
  return JSON.stringify(seen);
}

/** Lo guardado para F5. Lo que no tiene forma se descarta sin llevarse lo demás. */
export function parseSeen(raw: string | null): Seen {
  if (raw === null) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const ids = value.filter(
    (item): item is string => typeof item === 'string' && item.length > 0 && item.length <= MAX_ID_LENGTH,
  );
  // De una repetida vale la última vez.
  return [...new Set(ids.reverse())].slice(0, MAX_SEEN).reverse();
}

// ---- las pestañas ----

export interface TabTrail {
  readonly active: TerminalId | null;
  /** Se está pasando de largo: `Alt` sigue apretado después de `Alt+→`. */
  readonly passing: boolean;
  readonly seen: Seen;
  /** Las abiertas, en el orden de la barra, según la última lista del servidor. */
  readonly open: readonly TerminalId[];
}

/** Al cargar la página: lo que dejó la carga anterior en esta misma ventana. */
export function startTabTrail(active: TerminalId | null, saved: string | null): TabTrail {
  return { active, passing: false, seen: parseSeen(saved), open: [] };
}

/**
 * Llegó la lista de pestañas. Si la activa ya no está, se elige: la última en la
 * que se estuvo, la vecina o la primera.
 *
 * `requested` es la que pide la dirección (`/?tab=<id>`), y sólo viene con la
 * primera lista: gana si está abierta. Se resuelve aquí, y no eligiéndola
 * después, para que la que se habría mostrado sin ella no entre al recorrido:
 * nadie la vio.
 */
export function withTabs(trail: TabTrail, open: readonly TerminalId[], requested: TerminalId | null = null): TabTrail {
  const kept = trail.seen.filter((id) => open.includes(id));
  const wanted = requested !== null && open.includes(requested) ? requested : trail.active;
  const stays = wanted !== null && open.includes(wanted);
  const active = stays ? wanted : (lastSeen(kept, open) ?? neighborOf(wanted, trail.open, open) ?? open[0] ?? null);
  const passing = stays && wanted === trail.active && trail.passing;
  const seen = active === null || passing ? kept : see(kept, active);
  if (
    active === trail.active &&
    passing === trail.passing &&
    sameItems(seen, trail.seen) &&
    sameItems(open, trail.open)
  ) {
    return trail;
  }
  return { active, passing, seen: sameItems(seen, trail.seen) ? trail.seen : seen, open };
}

/** Se eligió una pestaña: con un clic, porque se abrió, por un aviso… */
export function withTabSelected(trail: TabTrail, id: TerminalId): TabTrail {
  const seen = see(trail.seen, id);
  if (trail.active === id && !trail.passing && seen === trail.seen) return trail;
  return { ...trail, active: id, passing: false, seen };
}

/** Se pasó a una con `Alt` apretado: se ve, pero todavía no se estuvo en ella. */
export function withTabPassed(trail: TabTrail, id: TerminalId): TabTrail {
  return trail.active === id ? trail : { ...trail, active: id, passing: true };
}

/** Se soltó `Alt`: en la que quedó, sí se está. */
export function withPassEnded(trail: TabTrail): TabTrail {
  if (!trail.passing) return trail;
  return { ...trail, passing: false, seen: trail.active === null ? trail.seen : see(trail.seen, trail.active) };
}

/** A dónde va `Shift+Tab`: la última en la que se estuvo, sin contar la que se ve. */
export function previousTab(trail: TabTrail): TerminalId | null {
  return lastSeen(trail.seen, trail.open, trail.active);
}

// ---- las consolas del pie ----

export type ConsoleRef = Pick<TerminalDescriptor, 'terminalId' | 'cwd'>;

export interface ConsoleTrail {
  /** De todas las carpetas juntas: una consola es de una sola. */
  readonly seen: Seen;
  /** Las abiertas, de todas las carpetas. null hasta la primera lista. */
  readonly open: readonly ConsoleRef[] | null;
}

function consoleIds(consoles: readonly ConsoleRef[]): TerminalId[] {
  return consoles.map((item) => item.terminalId);
}

function consolesOf(consoles: readonly ConsoleRef[], cwd: string): TerminalId[] {
  return consoleIds(consoles.filter((item) => item.cwd === cwd));
}

export function startConsoleTrail(saved: string | null): ConsoleTrail {
  return { seen: parseSeen(saved), open: null };
}

/**
 * Llegó la lista de consolas.
 *
 *  - **La recién abierta es la que se ve**: el servidor le pone el id y la
 *    respuesta no viene casada con el pedido, así que se detecta la aparición.
 *    Con la primera lista de la página no aparece ninguna: ya estaban.
 *  - **Toda carpeta con consolas tiene una que se ve**: la última que se usó ahí;
 *    sin ninguna, la vecina de la que se cerró y, al cargar, la última.
 */
export function withConsoles(trail: ConsoleTrail, open: readonly ConsoleRef[]): ConsoleTrail {
  const ids = consoleIds(open);
  let seen: Seen = trail.seen.filter((id) => ids.includes(id));
  if (trail.open !== null) {
    const known = consoleIds(trail.open);
    for (const id of ids) if (!known.includes(id)) seen = see(seen, id);
  }
  for (const cwd of new Set(open.map((item) => item.cwd))) {
    const here = consolesOf(open, cwd);
    if (lastSeen(seen, here) !== null) continue;
    const before = consolesOf(trail.open ?? [], cwd);
    const next = neighborOf(lastSeen(trail.seen, before), before, here) ?? here[here.length - 1];
    if (next !== undefined) seen = see(seen, next);
  }
  const sameOpen =
    trail.open !== null &&
    sameItems(ids, consoleIds(trail.open)) &&
    trail.open.every((item, index) => item.cwd === open[index]?.cwd);
  if (sameOpen && sameItems(seen, trail.seen)) return trail;
  return {
    seen: sameItems(seen, trail.seen) ? trail.seen : seen,
    open: open.map(({ terminalId, cwd }) => ({ terminalId, cwd })),
  };
}

/** Se eligió una consola en su solapa. */
export function withConsoleSelected(trail: ConsoleTrail, id: TerminalId): ConsoleTrail {
  const seen = see(trail.seen, id);
  return seen === trail.seen ? trail : { ...trail, seen };
}

/** La consola que se ve en una carpeta, o null si no tiene ninguna. */
export function activeConsole(trail: ConsoleTrail, cwd: string): TerminalId | null {
  return lastSeen(trail.seen, consolesOf(trail.open ?? [], cwd));
}
