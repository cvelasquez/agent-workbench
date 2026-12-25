/**
 * Las rutas que nombra el hilo (§6.33 y §6.33.1).
 *
 * Pedido del usuario (13-10-2026): el agente cierra con "los pasos estan en
 * `docs/guia.md`", y para leerlo habia que ir a Archivos y buscarlo a mano.
 * Ahora esa mencion se abre con un clic en la solapa Archivos. Desde el
 * 21-12-2026 tambien se ven las imagenes que nombra, del proyecto o de afuera
 * (y desde el 25-12-2026 los videos), y lo de afuera se abre en el explorador del
 * sistema.
 *
 * Como se lee una mencion vive en `shared/thread-paths.ts`: el servidor la lee
 * igual, porque la pagina nombra un mensaje y una posicion, nunca una ruta de
 * afuera (§2.4). Aca queda lo que es solo de la pagina, sin DOM ni red, para que
 * `pnpm check` lo pruebe:
 *
 *  - **Que se le pregunta al servidor** de las rutas del proyecto, y que cambia
 *    con su respuesta (`pathsToCheck`, `withChecked`).
 *  - **Que se dibuja de lo que nombra un mensaje** (`shownAsThumbnails`).
 *  - **Debajo de que parrafo va cada imagen** (`assignToFirst`): la primera
 *    parte de texto que la nombra, y en ella el primer bloque.
 *
 * **Lo que sale de un texto es un candidato, no un enlace.** Que exista lo dice
 * el servidor, con su guardia de rutas (§6.3): lo que no confirma queda como
 * texto. Un archivo del proyecto se abre en Archivos; una carpeta, y lo de
 * afuera, en el explorador del sistema.
 */

import { isShownKind, type NamedPathInfo, type ShownPathKind } from '@agent-workbench/shared';

export {
  pathCandidates,
  projectLinkPathOf,
  projectPathOf,
  type ProjectRoot,
} from '@agent-workbench/shared';

/** Que es una ruta que esta: un archivo, que se abre en Archivos, o una carpeta, en el explorador del sistema. */
export type PathKind = 'file' | 'directory';

/** Lo que se sabe de una ruta: que es, null si no esta, o nada si todavia no se pregunto. */
export type KnownPaths = ReadonlyMap<string, PathKind | null>;

/**
 * De los candidatos de un texto **nuevo**, los que hay que preguntar: los que
 * no se conocen y los que la ultima vez no estaban. Un archivo que el agente
 * nombro antes de escribirlo aparece cuando lo vuelve a nombrar; uno que ya se
 * sabe que esta no se pregunta otra vez.
 */
export function pathsToCheck(candidates: readonly string[], known: KnownPaths, pending: ReadonlySet<string>): string[] {
  return candidates.filter((path) => (known.get(path) ?? null) === null && !pending.has(path));
}

/**
 * Lo que cambia con una respuesta del servidor: cada ruta pedida, que es o si
 * no esta. `directories` falta en la de un servidor anterior: ninguna es carpeta.
 */
export function withChecked(
  known: KnownPaths,
  asked: readonly string[],
  existing: readonly string[],
  directories: readonly string[] = [],
): Map<string, PathKind | null> {
  const files = new Set(existing);
  const folders = new Set(directories);
  const next = new Map(known);
  for (const path of asked) next.set(path, files.has(path) ? 'file' : folders.has(path) ? 'directory' : null);
  return next;
}

/** Cuantas miniaturas lleva un mensaje, como mucho: en un mes de historial, ninguno paso de 3. */
const MAX_THUMBNAILS_PER_EVENT = 12;

/** Una imagen o un video que se dibuja debajo del mensaje que lo nombro. */
export interface ShownPath extends NamedPathInfo {
  kind: ShownPathKind;
}

/**
 * De lo que nombro un mensaje, lo que se dibuja debajo, en su orden: las
 * imagenes y los videos, menos lo que cambio en el disco despues (`replaced`),
 * que mostraria otra cosa.
 */
export function shownAsThumbnails(paths: readonly NamedPathInfo[]): ShownPath[] {
  return paths.filter((path): path is ShownPath => isShownKind(path.kind) && !path.replaced).slice(0, MAX_THUMBNAILS_PER_EVENT);
}

/**
 * Reparte cosas con clave entre grupos: cada una va al primer grupo que nombra
 * su clave, y las que ninguno nombra quedan aparte (`rest`), en su orden.
 *
 * Es como se ubica cada imagen que nombra un mensaje (§6.33.1): primero entre
 * las partes de texto del mensaje, y despues entre los bloques de la suya (un
 * parrafo, una lista, una tabla). Asi la miniatura queda debajo de donde el
 * agente la nombro por primera vez, y una nombrada dos veces se ve una sola.
 */
export function assignToFirst<T extends { key: string }>(
  groups: readonly (readonly string[])[],
  items: readonly T[],
): { placed: T[][]; rest: T[] } {
  const placed: T[][] = groups.map(() => []);
  const rest: T[] = [];
  for (const item of items) {
    const at = groups.findIndex((keys) => keys.includes(item.key));
    if (at === -1) rest.push(item);
    else placed[at]?.push(item);
  }
  return { placed, rest };
}
