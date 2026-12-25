/**
 * Lo que nombra un mensaje del agente y el hilo puede mostrar o abrir (§6.33.1,
 * 21-12-2026): las imagenes, del proyecto o de afuera, que se ven como
 * miniaturas (desde el 25-12-2026 tambien los videos MP4), y las carpetas y los
 * archivos de afuera, que se abren en el explorador del sistema.
 *
 * Pedido del usuario: el agente le dejaba `C:\Users\…\Temp\claude\…\captura.png`
 * y para verla tenia que abrir el explorador de Windows y pegar la ruta. Hasta
 * aca el hilo solo abria lo que estaba dentro del proyecto (§6.33).
 *
 * **La pagina nunca nombra una ruta** (§2.4). Nombra un mensaje y una posicion;
 * la ruta sale del texto de ese mensaje, que este servidor leyo de la CLI, con
 * `namedPathsOf`, el mismo parser de la pagina. Asi solo se puede mostrar o
 * abrir lo que el agente escribio en esa conversacion, y nada que invente una
 * pagina que consiga hablarle al servidor.
 *
 * Las guardas, segun donde caiga:
 *
 *  - **Del proyecto** (solo imagenes y videos): las de Archivos,
 *    `resolveForFiles` (dentro del `cwd`, tambien por un enlace, y fuera de la
 *    carpeta de toda CLI).
 *  - **De afuera**: absoluta y local, nunca de red (el parser ya las descarta, y
 *    aca se mira otra vez), y nunca en la carpeta de una CLI, tampoco por un
 *    enlace (`CliFolders.contains`). De un archivo de afuera **solo se leen los
 *    primeros bytes de los que se llaman como una imagen o un `.mp4`**, para
 *    mirar su firma: un `id_rsa` que nombre el agente se ofrece para mostrar en
 *    su carpeta, sin abrirlo.
 *
 * Una imagen o un video es lo que dicen sus bytes (`detectServed`), nunca su
 * nombre; la imagen, con el tope de Archivos (§6.4.1), y el video sin tope. Lo
 * que cambio en el disco despues del mensaje se marca `replaced`: su miniatura
 * mostraria otra cosa.
 */

import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  SHOWN_PATH_EXTENSION,
  isShownKind,
  namedPathsOf,
  type ConversationEvent,
  type NamedMention,
  type NamedPathInfo,
  type NamedPathKind,
  type ProjectRoot,
} from '@agent-workbench/shared';
import type { CliFolders } from './cli-folders.js';
import { resolveForFiles } from './file-browser.js';
import { MEDIA_SNIFF_BYTES, detectServed, mediaFits } from './media-passes.js';

/**
 * Cuanto despues del mensaje puede tener fecha la imagen o el video sin que
 * cuente como otro: la hora del mensaje y la del archivo salen del mismo reloj,
 * y esto cubre los discos que la guardan de a 2 s (FAT32).
 */
export const NAMED_REPLACED_MARGIN_MS = 2_000;

/** Una ruta nombrada, ya ubicada en el disco y con lo que es. */
export interface LocatedNamedPath {
  mention: NamedMention;
  absolute: string;
  kind: NamedPathKind;
  /** Solo de un archivo: su fecha de modificacion, en ms. */
  modifiedAt: number;
  /** Solo de una imagen o un video: el tipo que dicen sus bytes, el que se sirve. */
  mediaType: string | null;
}

/** El texto del agente en un mensaje: lo mismo que la pagina dibuja como Markdown. */
export function agentTextOf(event: ConversationEvent): string {
  if (event.role !== 'assistant') return '';
  return event.parts
    .filter((part) => part.kind === 'text')
    .map((part) => (part.kind === 'text' ? part.text : ''))
    .join('\n');
}

/**
 * true si es una ruta absoluta de un disco de esta maquina: con unidad en
 * Windows, con `/` en las demas. Nunca una de red ni de dispositivo
 * (`\\servidor\…`, `\\?\…`, `//servidor/…`): abrirla le pide al sistema que se
 * conecte a otra maquina, y la app no hace llamadas de red (§2.4).
 */
export function isLocalAbsolute(value: string, platform: string = process.platform): boolean {
  if (value.length === 0 || value.includes('\0')) return false;
  if (platform === 'win32') {
    if (!/^[A-Za-z]:\\/.test(value)) return false;
    return path.win32.normalize(value) === value;
  }
  return value.startsWith('/') && !value.startsWith('//') && path.posix.normalize(value) === value;
}

/**
 * Donde esta en el disco lo que nombra una mencion, con las guardas de su
 * lugar (arriba). null si no pasa alguna.
 */
async function locateMention(mention: NamedMention, cwd: string, folders: CliFolders, platform: string): Promise<string | null> {
  if (mention.place === 'project') {
    if (!SHOWN_PATH_EXTENSION.test(mention.path)) return null;
    return resolveForFiles(cwd, mention.path, folders).catch(() => null);
  }
  if (!isLocalAbsolute(mention.path, platform)) return null;
  // La carpeta de una CLI, o un enlace que lleva a ella: no se ofrece ni se lee (CLAUDE.md 2.1).
  if (await folders.contains(mention.path)) return null;
  return mention.path;
}

/** Que dicen los primeros bytes de un archivo, o null si no se pudo leer. */
async function sniff(absolute: string): Promise<Buffer | null> {
  let handle;
  try {
    handle = await open(absolute, 'r');
    const head = Buffer.alloc(MEDIA_SNIFF_BYTES);
    const { bytesRead } = await handle.read(head, 0, MEDIA_SNIFF_BYTES, 0);
    return head.subarray(0, bytesRead);
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/**
 * Ubica una mencion y dice que es: una imagen o un video que se puede mostrar,
 * una carpeta o un archivo. null si no esta, no pasa las guardas, o es algo del
 * proyecto que no se muestra (eso lo abre §6.33, no esto).
 */
export async function locateNamed(
  mention: NamedMention,
  cwd: string,
  folders: CliFolders,
  platform: string = process.platform,
): Promise<LocatedNamedPath | null> {
  const absolute = await locateMention(mention, cwd, folders, platform);
  if (absolute === null) return null;
  let info;
  try {
    info = await stat(absolute);
  } catch {
    return null;
  }
  const outside = mention.place === 'outside';
  if (info.isDirectory()) return outside ? { mention, absolute, kind: 'directory', modifiedAt: 0, mediaType: null } : null;
  if (!info.isFile()) return null;
  const located = (kind: NamedPathKind, mediaType: string | null = null): LocatedNamedPath => ({
    mention,
    absolute,
    kind,
    modifiedAt: info.mtimeMs,
    mediaType,
  });
  // Solo se abre lo que se llama como una imagen o un video, y es lo que digan sus bytes.
  if (SHOWN_PATH_EXTENSION.test(absolute)) {
    const head = await sniff(absolute);
    const media = head === null ? null : detectServed(head);
    if (media !== null && media.kind !== 'pdf' && mediaFits(media, info.size)) return located(media.kind, media.mediaType);
  }
  return outside ? located('file') : null;
}

/** true si la imagen o el video cambio en el disco despues del mensaje que lo nombra. */
export function replacedAfter(modifiedAt: number, messageAt: number): boolean {
  return messageAt > 0 && modifiedAt > messageAt + NAMED_REPLACED_MARGIN_MS;
}

/**
 * Lo que nombra un mensaje del agente que existe y pasa las guardas, en el
 * orden de `namedPathsOf`. Un mensaje del usuario no nombra nada: lo suyo se
 * muestra tal cual (§6.27).
 */
export async function inspectNamedPaths(event: ConversationEvent, root: ProjectRoot, folders: CliFolders): Promise<NamedPathInfo[]> {
  const mentions = namedPathsOf(agentTextOf(event), root);
  const found: NamedPathInfo[] = [];
  for (const [index, mention] of mentions.entries()) {
    const located = await locateNamed(mention, root.cwd, folders, root.platform);
    if (located === null) continue;
    found.push({
      index,
      place: mention.place,
      path: mention.path,
      kind: located.kind,
      replaced: isShownKind(located.kind) && replacedAfter(located.modifiedAt, event.at),
    });
  }
  return found;
}

/** La ruta en esa posicion del mensaje, ya ubicada, o null. */
export async function locateNamedAt(
  event: ConversationEvent,
  index: number,
  root: ProjectRoot,
  folders: CliFolders,
): Promise<LocatedNamedPath | null> {
  const mention = namedPathsOf(agentTextOf(event), root)[index];
  return mention === undefined ? null : locateNamed(mention, root.cwd, folders, root.platform);
}
