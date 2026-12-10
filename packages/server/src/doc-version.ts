/**
 * La version de un documento abierto en el visor, y si cambio (Hito 65, §6.31).
 *
 * El visor pregunta cada 5 s por el documento que se ve (`docs.check`). La
 * version de un archivo de hasta 512 KB es la huella de su contenido
 * (SHA-256): el agente que reescribe lo mismo no lo cambia, y no avisa. Uno mas
 * grande se mira por tamano y fecha: leerlo entero cada 5 s no vale lo que
 * cuesta.
 *
 * La cache por ruta guarda tamano y fecha junto a la huella: si el `stat` dice
 * lo mismo, no se relee. Preguntar por un archivo que no cambio cuesta un
 * `stat`. Es opaca para el cliente, que solo la compara.
 */

import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import type { DocCheckResult } from '@agent-workbench/shared';

/** Hasta aca se compara el contenido; mas grande, tamano y fecha. Es el tope de la vista previa (§6.36). */
export const HASHED_VERSION_MAX_BYTES = 512 * 1024;

/** Rutas que recuerda la cache: un visor tiene como mucho 8 documentos por solapa. */
const CACHE_MAX = 256;

export const UNKNOWN_VERSION: DocCheckResult = { state: 'unknown' };
const GONE: DocCheckResult = { state: 'gone' };

export function hashVersion(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

export function statVersion(info: { size: number; mtimeMs: number }): string {
  return `s:${info.size}:${Math.round(info.mtimeMs * 1000)}`;
}

/**
 * La version de lo que se leyo de un archivo. `complete`: se leyo entero. Es la
 * misma regla que `DocVersions.check`, para que lo que se mostro y lo que se
 * pregunta despues coincidan mientras el archivo no cambie.
 */
export function versionOfRead(content: Buffer, complete: boolean, info: { size: number; mtimeMs: number }): string {
  return complete && content.length <= HASHED_VERSION_MAX_BYTES ? hashVersion(content) : statVersion(info);
}

/** La version de un archivo leido entero (un plan): la huella, o tamano y fecha si es grande. */
export async function versionOfFile(absolute: string, content: Buffer): Promise<string> {
  return content.length <= HASHED_VERSION_MAX_BYTES ? hashVersion(content) : statVersion(await stat(absolute));
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

export interface DocVersionFs {
  stat: (absolute: string) => Promise<Stats>;
  readFile: (absolute: string) => Promise<Buffer>;
}

interface CachedVersion {
  size: number;
  mtimeMs: number;
  version: string;
}

export class DocVersions {
  private readonly cache = new Map<string, CachedVersion>();
  /** Cuantas veces se leyo un archivo: el chequeo cuenta que sin cambios no se relee. */
  reads = 0;

  constructor(private readonly fs: DocVersionFs = { stat, readFile }) {}

  /**
   * Lo que hay ahora en esa ruta, ya validada por quien pregunta. `gone` solo
   * si no esta (o ya no es un archivo); cualquier otro error, `unknown`: en
   * Windows un archivo tomado por el antivirus no se dio por borrado.
   */
  async check(absolute: string): Promise<DocCheckResult> {
    let info: Stats;
    try {
      info = await this.fs.stat(absolute);
    } catch (error) {
      return isMissing(error) ? GONE : UNKNOWN_VERSION;
    }
    if (!info.isFile()) return GONE;
    if (info.size > HASHED_VERSION_MAX_BYTES) return { state: 'version', version: statVersion(info) };

    const cached = this.cache.get(absolute);
    if (cached !== undefined && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
      return { state: 'version', version: cached.version };
    }

    let content: Buffer;
    try {
      this.reads += 1;
      content = await this.fs.readFile(absolute);
    } catch (error) {
      return isMissing(error) ? GONE : UNKNOWN_VERSION;
    }
    const version = versionOfRead(content, true, info);
    // Si cambio entre el `stat` y la lectura no se recuerda: la proxima pregunta lo ve quieto.
    if (content.length === info.size) this.remember(absolute, { size: info.size, mtimeMs: info.mtimeMs, version });
    return { state: 'version', version };
  }

  private remember(absolute: string, entry: CachedVersion): void {
    this.cache.delete(absolute);
    this.cache.set(absolute, entry);
    while (this.cache.size > CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}

/** La de todo el servidor: archivos de Archivos y planes que son archivos. */
export const docVersions = new DocVersions();
