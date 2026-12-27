/**
 * La lista de modelos de la cuenta, pedida a la CLI con `agy models` (§12.23).
 *
 * Depende de la cuenta y cambia sola: en seis dias paso de 8 renglones a 23. Con
 * una lista fija, el combo ofrecia modelos que daban "Invalid model" o no
 * nombraba los nuevos hasta la version siguiente de la app.
 *
 * Medido con la 1.6.4: tarda unos 3,5 s, no gasta cuota, no toca la conversacion
 * y no deja ningun proceso, pero **arranca la CLI entera**, con los servidores MCP
 * del usuario. Por eso no se pide al arrancar la app sino al abrir una pestana de
 * esta CLI, que ya los arranca; un rato despues, para no competir con ella; y no
 * mas de una vez cada seis horas. Sin sesion o sin red termina con error: queda la
 * lista que habia y se vuelve a pedir mas adelante.
 */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import type { EffortOption, ModelOption } from '@agent-workbench/shared';
import { cliLogsTempDir, cliModelsTempDir } from '../../paths.js';
import type { CliLocation } from '../locate.js';
import { ANTIGRAVITY_EFFORT_OPTIONS, ANTIGRAVITY_MODEL_OPTIONS, effortOptionsOf, modelOptionsOf, parseModelList, type ModelRow } from './models.js';
import { reachesCli } from './paths.js';

/** Cuanto se espera desde que se abre la pestana. */
export const MODEL_LIST_DELAY_MS = 5_000;
/** Hasta cuando vale una lista. */
export const MODEL_LIST_MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** Sin red, la CLI se rinde sola a los 10 s. */
const MODEL_LIST_TIMEOUT_MS = 20_000;
/** La lista medida pesa 1 KB. */
const MODEL_LIST_MAX_BYTES = 256 * 1024;

/**
 * Corre `agy models` y lee lo que imprime. null si termino con error, si no
 * contesto o si no hay ningun modelo. Nunca lanza.
 *
 * Desde una carpeta vacia y no la del proyecto, que tiene su propia
 * configuracion; y con su log aparte, que trae el correo de la cuenta y se borra
 * al terminar (si la app se cae antes, lo borra `removeStaleCliLogs`).
 */
export async function loadAntigravityModels(
  location: CliLocation,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<ModelRow[] | null> {
  const cwd = cliModelsTempDir();
  const logPath = path.join(cliLogsTempDir(), `${randomUUID()}.log`);
  try {
    for (const dir of [cwd, path.dirname(logPath)]) await mkdir(dir, { recursive: true, mode: 0o700 });
    const output = await new Promise<string | null>((resolve) => {
      const child = execFile(
        location.file,
        // `--log-file` va antes del subcomando.
        [...location.prefixArgs, ...(reachesCli(location, logPath) ? ['--log-file', logPath] : []), 'models'],
        {
          cwd,
          windowsHide: true,
          timeout: options.timeoutMs ?? MODEL_LIST_TIMEOUT_MS,
          maxBuffer: MODEL_LIST_MAX_BYTES,
          ...(options.signal !== undefined ? { signal: options.signal } : {}),
        },
        (error, stdout) => resolve(error === null ? stdout : null),
      );
      // Sin nadie que le escriba. Si ya termino, cerrarlo da un error que no le importa a nadie.
      child.stdin?.on('error', () => undefined).end();
    });
    return output === null ? null : parseModelList(output);
  } catch {
    return null;
  } finally {
    await rm(logPath, { force: true }).catch(() => undefined);
  }
}

/** Lo que ofrecen los combos. */
export interface ModelChoices {
  models: readonly ModelOption[];
  efforts: readonly EffortOption[] | null;
}

export interface AntigravityModelListOptions {
  /** Los cuatro, para el chequeo. */
  load?: (location: CliLocation, signal: AbortSignal) => Promise<readonly ModelRow[] | null>;
  now?: () => number;
  /** Corre algo mas tarde y devuelve como cancelarlo. */
  schedule?: (run: () => void, delayMs: number) => () => void;
}

/** Los modelos de la cuenta: la lista fija hasta que la CLI diga la suya. */
export class AntigravityModelList {
  private choices: ModelChoices = { models: ANTIGRAVITY_MODEL_OPTIONS, efforts: ANTIGRAVITY_EFFORT_OPTIONS };
  private loadedAt: number | null = null;
  /** Hay un pedido esperando o en curso, y como cancelar el que espera. */
  private cancel: (() => void) | null = null;
  private readonly closing = new AbortController();
  private readonly listeners = new Set<() => void>();
  private readonly load: NonNullable<AntigravityModelListOptions['load']>;
  private readonly now: () => number;
  private readonly schedule: NonNullable<AntigravityModelListOptions['schedule']>;

  constructor(options: AntigravityModelListOptions = {}) {
    this.load = options.load ?? ((location, signal) => loadAntigravityModels(location, { signal }));
    this.now = options.now ?? Date.now;
    this.schedule =
      options.schedule ??
      ((run, delayMs) => {
        const timer = setTimeout(run, delayMs);
        timer.unref();
        return () => clearTimeout(timer);
      });
  }

  current(): ModelChoices {
    return this.choices;
  }

  /** Pide la lista, si no hay una fresca ni otro pedido en camino. No espera: avisa `subscribe`. */
  request(location: CliLocation): void {
    const fresh = this.loadedAt !== null && this.now() - this.loadedAt < MODEL_LIST_MAX_AGE_MS;
    if (fresh || this.cancel !== null || this.closing.signal.aborted) return;
    this.cancel = this.schedule(() => void this.run(location), MODEL_LIST_DELAY_MS);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.closing.abort();
    this.cancel?.();
    this.listeners.clear();
  }

  private async run(location: CliLocation): Promise<void> {
    const rows = await this.load(location, this.closing.signal).catch(() => null);
    this.cancel = null;
    if (rows === null || this.closing.signal.aborted) return;
    this.loadedAt = this.now();
    const models = modelOptionsOf(rows);
    if (JSON.stringify(models) === JSON.stringify(this.choices.models)) return;
    this.choices = { models, efforts: effortOptionsOf(models) };
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        console.warn('[antigravity] a model list listener failed:', error);
      }
    }
  }
}
