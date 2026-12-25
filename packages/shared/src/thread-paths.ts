/**
 * Las rutas que nombra el hilo (§6.33 y §6.33.1): que cuenta como una y como se lee.
 *
 * Vivia en la web (`project-paths.ts`, 13-10-2026) y paso aca el 21-12-2026,
 * cuando el hilo empezo a mostrar las imagenes que nombra el agente y a abrir lo
 * que nombra fuera del proyecto. Para eso el servidor tiene que leer el texto
 * del agente exactamente como la pagina: la pagina nombra un mensaje y una
 * posicion, nunca una ruta absoluta (§2.4), y el servidor saca la ruta de ese
 * mensaje con estas mismas funciones.
 *
 *  - **Que cuenta como mencion**: lo que va entre acentos graves, y el destino
 *    de un enlace de Markdown que no es una direccion. El texto suelto no: una
 *    frase con barras ("y/o", "24/7") no es una ruta, y no hay forma de saber
 *    donde termina una con espacios.
 *  - **Como se lee una**: sin las comillas, sin el `:12` o `#L12` de una linea,
 *    con `/`. Una del proyecto, relativa a su carpeta (`projectPathOf`); una de
 *    afuera, absoluta y en la forma del sistema del servidor (`outsidePathOf`).
 *  - **De afuera, nunca una de red** (`\\servidor\…`, `//servidor/…`, `\\?\…`):
 *    abrirla le pediria a Windows conectarse a otra maquina, y la app no hace
 *    llamadas de red (§2.4). Tampoco una relativa al home (`~`), una unidad
 *    sola o un flujo alterno (`a.png:oculto`).
 *
 * **Lo que sale de aca es un candidato, no un enlace.** Que exista, que sea una
 * imagen o un video y que no este en la carpeta de una CLI lo dice el servidor.
 */

/** El largo de una ruta que se acepta: una mas larga no es de un proyecto real. */
export const FILES_CHECK_MAX_PATH_CHARS = 512;

/** Donde corre el servidor: decide como se lee una ruta absoluta. */
export interface ProjectRoot {
  /** La carpeta de la pestana. */
  cwd: string;
  /** `process.platform` del servidor. */
  platform: string;
  /** La CLI activa, para interpretar solo sus formatos especiales de rutas. */
  agent?: string;
}

/**
 * El destino de un enlace a un archivo de la PC, `file:///C:/x/y.html`. A
 * diferencia de los otros puede traer espacios y parentesis sin codificar: los
 * escribe un modelo copiando la ruta.
 */
export const FILE_TARGET_SOURCE = String.raw`file:(?:[^()\r\n]|\([^()\r\n]*\))+`;

/**
 * Como se llama lo que el hilo muestra: las imagenes que reconoce la firma del
 * servidor y, desde el 25-12-2026, los videos MP4. Que lo sea lo dicen sus bytes.
 */
export const SHOWN_PATH_EXTENSION = /\.(?:png|jpe?g|gif|webp|mp4)$/i;

/** Cuantas rutas de un mensaje mira el servidor, como mucho. */
export const NAMED_PATHS_MAX = 40;

/** `src/app.ts:12`, `src/app.ts:12:5`, `src/app.ts:12-20`, `src/app.ts#L12` y `#L12-L20`. */
const LINE_SUFFIX = /(?::\d+(?:[:-]\d+)?|#L\d+(?:-L?\d+)?)$/;
/** Lo que no puede estar en una ruta que se le pregunte al servidor. */
const FORBIDDEN = /[\n\r\t*?<>|"`]/;
const EXTENSION = /\.[A-Za-z0-9_-]{1,12}$/;

const withSlashes = (value: string): string => value.replace(/\\/g, '/');
const withoutTrailingSlash = (value: string): string => value.replace(/\/+$/, '');

/**
 * La ruta que nombra un `file:///…`, decodificada y sin el esquema. null si es
 * otra cosa, o un archivo de otra maquina.
 */
export function pathOfFileUri(href: string): string | null {
  const rest = /^file:\/\/(?:localhost(?=\/))?(.+)$/i.exec(href)?.[1];
  if (rest === undefined) return null;
  let path = rest;
  try {
    path = decodeURIComponent(rest);
  } catch {
    // Un `%` suelto en un nombre: no venia codificada.
  }
  // La unidad de Windows va despues de la barra: `file:///C:/x`.
  path = path.replace(/^\/(?=[A-Za-z]:[\\/])/, '');
  return /^(?:[A-Za-z]:[\\/]|\/)/.test(path) ? path : null;
}

/**
 * La parte de una ruta absoluta que queda dentro del proyecto, o null si cae
 * afuera. En Windows no se distinguen mayusculas, como el sistema de archivos.
 */
function insideProject(absolute: string, root: ProjectRoot): string | null {
  const base = withoutTrailingSlash(withSlashes(root.cwd));
  if (base.length === 0) return null;
  const windows = root.platform === 'win32';
  const starts = windows
    ? absolute.toLowerCase().startsWith(`${base.toLowerCase()}/`)
    : absolute.startsWith(`${base}/`);
  return starts ? absolute.slice(base.length + 1) : null;
}

/** true si la ruta es la carpeta del proyecto misma. */
function isProjectRoot(absolute: string, root: ProjectRoot): boolean {
  const base = withoutTrailingSlash(withSlashes(root.cwd));
  const candidate = withoutTrailingSlash(absolute);
  return root.platform === 'win32' ? candidate.toLowerCase() === base.toLowerCase() : candidate === base;
}

/**
 * Lo escrito, ya leido: sin comillas ni `@`, sin la linea y con `/`. null si no
 * puede ser una ruta.
 */
function readMention(mention: string, root: ProjectRoot): string | null {
  let text = mention.trim();
  // Entre comillas, como la deja el boton del arbol; y el `@` con que algunas CLIs mencionan archivos.
  const quoted = /^(["'])(.*)\1$/.exec(text);
  if (quoted !== null) text = (quoted[2] ?? '').trim();
  if (text.startsWith('@')) text = text.slice(1);
  if (text.length === 0 || text.length > FILES_CHECK_MAX_PATH_CHARS || FORBIDDEN.test(text)) return null;
  // Una direccion (`https://…`), el home (`~/…`) o una opcion (`--force`) no son rutas que se puedan ubicar.
  if (text.includes('://') || text.startsWith('~') || text.startsWith('-')) return null;

  text = withSlashes(text.replace(LINE_SUFFIX, '')).replace(/[.,;:]+$/, '');
  if (text.length === 0) return null;
  // Codex CLI en Windows representa rutas absolutas como `/D:/...`.
  if (root.platform === 'win32' && root.agent === 'codex' && /^\/[A-Za-z]:\//.test(text)) text = text.slice(1);
  return text;
}

/**
 * Los tramos de una ruta, con los `..` resueltos. null si uno sale de la raiz,
 * trae una unidad o un flujo alterno en el medio, o empieza o termina en blanco.
 */
function segmentsOf(text: string): string[] | null {
  const parts: string[] = [];
  for (const segment of text.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    if (segment.includes(':') || segment !== segment.trim()) return null;
    parts.push(segment);
  }
  return parts;
}

/**
 * La ruta relativa al proyecto de una mencion, con `/`, o null si no puede ser
 * un archivo de el.
 */
export function projectPathOf(mention: string, root: ProjectRoot): string | null {
  let text = readMention(mention, root);
  if (text === null) return null;

  const windows = root.platform === 'win32';
  if (/^[A-Za-z]:\//.test(text) || text.startsWith('//')) {
    // Con unidad o de red: solo si es de este proyecto, y solo en Windows.
    const inside = windows ? insideProject(text, root) : null;
    if (inside === null) return null;
    text = inside;
  } else if (text.startsWith('/')) {
    // Fuera de Windows, absoluta. En Windows, `/d/proyecto/…` es de otra consola: no se adivina.
    const inside = windows ? null : insideProject(text, root);
    if (inside === null) return null;
    text = inside;
  }

  // `docs/`: la barra del final dice que es una carpeta, aunque sea una palabra sola.
  const markedFolder = text.endsWith('/');
  const parts = segmentsOf(text);
  const last = parts?.[parts.length - 1];
  if (parts === null || last === undefined) return null;
  // Una palabra sola sin extension no se pregunta: es casi todo lo que va entre acentos graves.
  if (parts.length === 1 && !EXTENSION.test(last) && !markedFolder) return null;
  return parts.join('/');
}

/**
 * La ruta absoluta de una mencion que cae **fuera** del proyecto (§6.33.1), en
 * la forma del sistema del servidor (`C:\x\y.png`, `/home/ana/y.png`), o null:
 * relativa, de adentro, la carpeta del proyecto misma, de red o sin forma.
 */
export function outsidePathOf(mention: string, root: ProjectRoot): string | null {
  const text = readMention(mention, root);
  if (text === null) return null;
  const windows = root.platform === 'win32';
  // De red o de dispositivo: nunca (arriba).
  if (text.startsWith('//')) return null;
  if (windows ? !/^[A-Za-z]:\//.test(text) : !text.startsWith('/')) return null;

  const parts = segmentsOf(windows ? text.slice(3) : text.slice(1));
  // Una unidad o la raiz sola no es algo que el agente quiera mostrar.
  if (parts === null || parts.length === 0) return null;
  const slashed = windows ? `${text.slice(0, 1).toUpperCase()}:/${parts.join('/')}` : `/${parts.join('/')}`;
  if (insideProject(slashed, root) !== null || isProjectRoot(slashed, root)) return null;
  return windows ? slashed.replace(/\//g, '\\') : slashed;
}

/**
 * El destino de un enlace de Markdown, sin el ancla ni la consulta y **despues
 * de decodificar**: `C%3A/Windows/win.ini` es una unidad, y mirada antes pasaba
 * por relativa (§6.31). Un `file:///…` es la ruta absoluta que dice (§12.21).
 * null si es una direccion u otro esquema.
 */
function linkDestinationOf(href: string): string | null {
  const destination = href.startsWith('<') && href.endsWith('>') ? href.slice(1, -1) : href;
  const bare = destination.split('#')[0]?.split('?')[0] ?? '';
  if (bare.length === 0) return null;
  // `file:///C:/proyecto/x.ts`, que es como los nombra Antigravity (§12.21): la ruta absoluta que dice.
  const filePath = pathOfFileUri(bare);
  if (filePath !== null) return filePath;
  let decoded: string;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    return null;
  }
  // Un esquema (`mailto:`, `file:`) tiene mas de una letra antes de los dos puntos; una unidad, una sola.
  return /^[a-z][a-z0-9+.-]+:/i.test(decoded) ? null : decoded;
}

/** `projectPathOf` para el destino de un enlace de Markdown. */
export function projectLinkPathOf(href: string, root: ProjectRoot): string | null {
  const destination = linkDestinationOf(href);
  return destination === null ? null : projectPathOf(destination, root);
}

/** `outsidePathOf` para el destino de un enlace de Markdown. */
export function outsideLinkPathOf(href: string, root: ProjectRoot): string | null {
  const destination = linkDestinationOf(href);
  return destination === null ? null : outsidePathOf(destination, root);
}

const CODE_SPAN = /`([^`\n]+)`/g;
const LINK_TARGET = new RegExp(String.raw`\]\((<[^>\r\n]+>|${FILE_TARGET_SOURCE}|[^)\s]+)\)`, 'g');

/**
 * Los candidatos del proyecto en un texto del agente, sin repetir: las rutas
 * relativas que vale la pena preguntarle al servidor (`files.check`, §6.33).
 */
export function pathCandidates(text: string, root: ProjectRoot): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(CODE_SPAN)) {
    const path = projectPathOf(match[1] ?? '', root);
    if (path !== null) found.add(path);
  }
  for (const match of text.matchAll(LINK_TARGET)) {
    const path = projectLinkPathOf(match[1] ?? '', root);
    if (path !== null) found.add(path);
  }
  return [...found];
}

/**
 * Donde cae una ruta que nombra el agente (§6.33.1): `project`, una imagen o un
 * video del proyecto, relativa; `outside`, cualquier cosa de afuera, absoluta.
 */
export type NamedPlace = 'project' | 'outside';

export const NAMED_PLACES: readonly NamedPlace[] = ['project', 'outside'];

/** Una ruta que nombra un mensaje del agente, ya leida. */
export interface NamedMention {
  place: NamedPlace;
  path: string;
}

/**
 * Lo que interesa de una mencion entre acentos graves para mostrar o abrir:
 * algo de afuera del proyecto, o una imagen o un video de adentro. null si no es
 * ninguna de las dos (los demas archivos del proyecto se abren por §6.33).
 */
export function namedMentionOf(mention: string, root: ProjectRoot): NamedMention | null {
  const outside = outsidePathOf(mention, root);
  if (outside !== null) return { place: 'outside', path: outside };
  const inside = projectPathOf(mention, root);
  return inside !== null && SHOWN_PATH_EXTENSION.test(inside) ? { place: 'project', path: inside } : null;
}

/** `namedMentionOf` para el destino de un enlace de Markdown. */
export function namedLinkMentionOf(href: string, root: ProjectRoot): NamedMention | null {
  const destination = linkDestinationOf(href);
  return destination === null ? null : namedMentionOf(destination, root);
}

/**
 * Con que se reconoce una mencion: la misma ruta en Windows sin distinguir
 * mayusculas, como el disco.
 */
export function namedMentionKey(mention: NamedMention, platform: string): string {
  return `${mention.place}:${platform === 'win32' ? mention.path.toLowerCase() : mention.path}`;
}

/**
 * Las rutas de un texto del agente que interesan para mostrar o abrir, sin
 * repetir y en un orden fijo: primero lo que va entre acentos graves, despues
 * los destinos de los enlaces. La posicion en esta lista es como la pagina las
 * nombra (`files.namedMedia`), y el servidor la recalcula del mismo texto: la
 * ruta nunca viaja de la pagina al servidor (§2.4).
 */
export function namedPathsOf(text: string, root: ProjectRoot): NamedMention[] {
  const found: NamedMention[] = [];
  const seen = new Set<string>();
  const add = (mention: NamedMention | null): void => {
    if (mention === null || found.length >= NAMED_PATHS_MAX) return;
    const key = namedMentionKey(mention, root.platform);
    if (seen.has(key)) return;
    seen.add(key);
    found.push(mention);
  };
  for (const match of text.matchAll(CODE_SPAN)) add(namedMentionOf(match[1] ?? '', root));
  for (const match of text.matchAll(LINK_TARGET)) add(namedLinkMentionOf(match[1] ?? '', root));
  return found;
}

/** Lo que se ve debajo del mensaje que lo nombra. */
export type ShownPathKind = 'image' | 'video';

/** Que es una ruta nombrada que el servidor confirmo. */
export type NamedPathKind = ShownPathKind | 'file' | 'directory';

export const NAMED_PATH_KINDS: readonly NamedPathKind[] = ['image', 'video', 'file', 'directory'];

export function isShownKind(kind: NamedPathKind): kind is ShownPathKind {
  return kind === 'image' || kind === 'video';
}

/**
 * Una ruta que nombro un mensaje del agente y que el servidor confirmo
 * (`files.namedChecked`, §6.33.1).
 */
export interface NamedPathInfo {
  /** Su posicion en `namedPathsOf` del texto del mensaje: con ella se la pide. */
  index: number;
  place: NamedPlace;
  /** La de `namedPathsOf`: relativa con `/` en el proyecto, absoluta afuera. */
  path: string;
  kind: NamedPathKind;
  /**
   * Una imagen o un video que cambio en el disco despues del mensaje: la
   * miniatura mostraria otra cosa, asi que no se dibuja.
   */
  replaced: boolean;
}
