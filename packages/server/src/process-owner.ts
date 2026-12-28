/**
 * Si el proceso que hoy tiene un numero es el que dejo un archivo con ese
 * numero, y no otro que lo heredo (28-12-2026, §4.13).
 *
 * `processAlive` solo dice que el numero esta en uso, y Windows los vuelve a
 * repartir. Le paso al usuario: cerro la app a la noche con una CLI abierta, que
 * dejo su `sessions/33744.json` en "libre"; a la manana el 33744 era de un
 * proceso de Outlook, y la pestana de esa conversacion se veia detenida con el
 * agente trabajando.
 *
 * El archivo dice cuando arranco el proceso que lo escribio (`startedAt`). Si el
 * que hoy tiene el numero **nacio despues**, es otro, y ese archivo no cuenta
 * nunca mas.
 *
 * Cuando nacio un proceso lo dice Windows por PowerShell: unos 400 ms (medido el
 * 28-12-2026), y esto se mira cada 700 ms. Por eso casi nunca se pregunta: se le
 * cree a un numero que se vio vivo hace menos de un minuto, o cuyo proceso
 * arranco hace menos de un minuto. Las CLIs que abre la app quedan ahi desde que
 * nacen, y no se pregunta por ninguna; si, una sola vez, por un archivo que ya
 * estaba al arrancar la app, y despues de suspender la PC.
 *
 * Fuera de Windows no se pregunta, y un archivo cuenta mientras su numero viva,
 * como antes: ahi los numeros se dan en orden y tardan mucho en volver.
 */

import { runPowerShell } from './powershell.js';
import { processAlive } from './process-alive.js';

/** Cuanto se le cree a un numero sin preguntar. */
const TRUST_MS = 60_000;

/** Lo que pueden diferir las dos horas sin que sea otro proceso. */
const BIRTH_MARGIN_MS = 10_000;

const BIRTHS_TIMEOUT_MS = 10_000;
const BIRTHS_MAX_CHARS = 64 * 1024;

/** De la epoca de Windows (1601) a la de Unix, en ms. */
const FILETIME_EPOCH_MS = 11_644_473_600_000;

/** Lo que un archivo dice del proceso que lo escribio. */
export interface ProcessMark {
  /** null: no lo dice. No hay con que mirarlo, y cuenta. */
  pid: number | null;
  /** Epoch ms en que arranco, o null si no lo dice: cuenta mientras su numero viva. */
  startedAt: number | null;
}

/**
 * Epoch ms en que nacio cada proceso. El que no viene no existe, o no se pudo
 * saber. `Win32_Process` y no `Get-Process`, que no dice cuando nacio uno del
 * sistema: justo uno de los que heredan numeros (medido).
 */
export async function processBirths(pids: readonly number[]): Promise<ReadonlyMap<number, number>> {
  const births = new Map<number, number>();
  const asked = pids.filter((pid) => Number.isInteger(pid) && pid > 0);
  if (process.platform !== 'win32' || asked.length === 0) return births;
  const filter = asked.map((pid) => `ProcessId=${pid}`).join(' OR ');
  const script =
    `Get-CimInstance Win32_Process -Filter '${filter}' -Property ProcessId,CreationDate | ` +
    "ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CreationDate.ToFileTimeUtc() }\n\n";
  const output = await runPowerShell(script, { timeoutMs: BIRTHS_TIMEOUT_MS, maxChars: BIRTHS_MAX_CHARS });
  for (const line of (output ?? '').split(/\r?\n/)) {
    const match = /^(\d+) (\d+)$/.exec(line.trim());
    if (match !== null) births.set(Number(match[1]), Number(match[2]) / 10_000 - FILETIME_EPOCH_MS);
  }
  return births;
}

/** Todo inyectable para el chequeo, que no puede inventar procesos. */
export interface ProcessOwnersOptions {
  isAlive?: (pid: number) => boolean;
  births?: (pids: readonly number[]) => Promise<ReadonlyMap<number, number>>;
  now?: () => number;
}

export class ProcessOwners {
  private readonly isAlive: (pid: number) => boolean;
  private readonly births: (pids: readonly number[]) => Promise<ReadonlyMap<number, number>>;
  private readonly now: () => number;
  /** Cuando se vio vivo cada proceso por ultima vez, por `Identity.key`. */
  private readonly seen = new Map<string, number>();
  /** Los que ya no estan. No vuelven: si su numero vive, es de otro. */
  private readonly gone = new Set<string>();
  /** De a una vuelta: dos lecturas a la vez harian la misma pregunta dos veces. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(options: ProcessOwnersOptions = {}) {
    this.isAlive = options.isAlive ?? processAlive;
    this.births = options.births ?? processBirths;
    this.now = options.now ?? Date.now;
  }

  /** Los archivos cuyo proceso sigue vivo, en el mismo orden. */
  living<T extends ProcessMark>(files: readonly T[]): Promise<T[]> {
    const result = this.turn.then(() => this.sift(files));
    this.turn = result.catch(() => undefined);
    return result;
  }

  private async sift<T extends ProcessMark>(files: readonly T[]): Promise<T[]> {
    const alive = files.filter((file) => file.pid === null || this.stillAlive(file.pid, identityOf(file)));
    const doubtful = alive.map(identityOf).filter((id): id is Identity => id !== null && this.isDoubtful(id));
    const births = doubtful.length === 0 ? new Map<number, number>() : await this.births(doubtful.map((id) => id.pid));
    return alive.filter((file) => {
      const id = identityOf(file);
      return id === null || this.isSame(id, births.get(id.pid));
    });
  }

  private stillAlive(pid: number, id: Identity | null): boolean {
    if (id !== null && this.gone.has(id.key)) return false;
    if (this.isAlive(pid)) return true;
    if (id !== null) this.gone.add(id.key);
    return false;
  }

  private isDoubtful(id: Identity): boolean {
    return this.now() - Math.max(this.seen.get(id.key) ?? 0, id.startedAt) > TRUST_MS;
  }

  /** Sin `born` (no se pregunto, o Windows no contesto), se le cree. */
  private isSame(id: Identity, born: number | undefined): boolean {
    if (born !== undefined && born > id.startedAt + BIRTH_MARGIN_MS) {
      this.gone.add(id.key);
      return false;
    }
    this.seen.set(id.key, this.now());
    return true;
  }
}

/** Un proceso, y no solo su numero. */
interface Identity {
  pid: number;
  startedAt: number;
  key: string;
}

/** null si el archivo no trae las dos cosas. */
function identityOf(file: ProcessMark): Identity | null {
  if (file.pid === null || file.startedAt === null) return null;
  return { pid: file.pid, startedAt: file.startedAt, key: `${file.pid}|${file.startedAt}` };
}
