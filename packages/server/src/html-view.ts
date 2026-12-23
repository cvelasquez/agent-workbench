/**
 * Ver formateada una pagina web de Archivos (§6.4.2).
 *
 * Pedido del usuario (23-12-2026): abrir un `.html` como un `.md`, formateado o
 * en codigo. La diferencia es que una pagina corre codigo que no es de la app,
 * y la pestana de la app tiene la credencial del servidor. Lo que se decidio:
 *
 *  - **Un solo documento.** El servidor arma la pagina con sus CSS, sus scripts,
 *    sus imagenes y sus letras adentro, y viaja entera por una sola respuesta.
 *    Asi no hay ninguna ruta que atienda a la pagina: la unica es esta, detras
 *    de la guarda de todas (§2.4), con un pase que da el servidor.
 *  - **Encerrada, por cabecera y por el marco** (`PAGE_HEADERS`): corre su codigo
 *    con un origen propio y opaco, sin ventanas, sin llevarse la pestana y sin
 *    pedir nada, ni a Internet ni a la app. `Connection-Allowlist` cierra lo que
 *    la politica de contenido no: WebRTC, y abrir una conexion sin pedir nada por
 *    ella. Donde el navegador no la respeta, la interfaz no ofrece esta vista
 *    (`locksPages`, en `page-view.ts`). La interfaz lleva ademas su propia regla
 *    (`interfacePolicy`): el marco no puede irse a otra direccion.
 *  - **Solo entra lo del proyecto.** Cada archivo pasa por las guardas de
 *    `files.read` (adentro del `cwd`, tambien por un enlace, y nunca en la
 *    carpeta de una CLI), y solo los tipos que usa una pagina: un `.env` no
 *    entra aunque ella lo pida.
 *  - **Lo que no entra queda como estaba**, y el navegador lo frena y lo cuenta:
 *    de ahi sale el aviso de "Vista incompleta" (`html-view-prelude.ts`).
 *  - **La version es la de todo** (`PageVersions`): el agente cambia el CSS, no
 *    el `.html`, y el visor avisa igual.
 */

import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Request, Response } from 'express';
import { FILE_PAGE_PASS_PARAM, FILE_PAGE_PATH } from '@agent-workbench/shared';
import type { CliFolders } from './cli-folders.js';
import type { DocVersions } from './doc-version.js';
import { pagePrelude } from './html-view-prelude.js';
import { resolveInside } from './path-guard.js';

/** Hasta cuanto se arma. Lo que pasa de un tope queda afuera, y el aviso lo nombra. */
export interface PageLimits {
  /** La pagina misma: una con sus imagenes adentro pesa varios MB. */
  pageBytes: number;
  partBytes: number;
  /** Cuantas veces se usa un archivo. Menos que lo que recuerda `DocVersions`. */
  parts: number;
  /** Lo que suman los archivos ya escritos adentro. */
  totalChars: number;
}

export const PAGE_LIMITS: PageLimits = {
  pageBytes: 20 * 1024 * 1024,
  partBytes: 20 * 1024 * 1024,
  parts: 200,
  totalChars: 60 * 1024 * 1024,
};

/** Una pagina del `cwd` de una pestana, y las carpetas que no se tocan. */
export interface PageSource {
  cwd: string;
  relativePath: string;
  folders: CliFolders;
}

/** Lo que da un pase de pagina: se vuelve a mirar todo al servirla. */
export interface PageGrant {
  owner: string;
  source: PageSource;
}

const CSS_TYPE = 'text/css';
const SCRIPT_TYPE = 'text/javascript';

/** Lo que una pagina puede traer del proyecto. Lo que no esta aca no se lee. */
const PART_TYPES: Readonly<Record<string, string>> = {
  '.css': CSS_TYPE,
  '.js': SCRIPT_TYPE,
  '.mjs': SCRIPT_TYPE,
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
};

// ---------------------------------------------------------------------------
// Leer la pagina
// ---------------------------------------------------------------------------

export interface TagAttribute {
  /** En minusculas. */
  name: string;
  /** Sin comillas y con sus `&amp;` ya leidos. */
  value: string;
  /** Donde empieza el espacio de antes: desde ahi se lo quita. */
  lead: number;
  /** Desde la primera letra del nombre hasta despues del valor. */
  start: number;
  end: number;
}

export interface PageTag {
  name: string;
  start: number;
  end: number;
  attributes: TagAttribute[];
  /** Lo de adentro de un elemento que no tiene etiquetas adentro (`<style>`, `<script>`). */
  raw?: { start: number; end: number };
}

/** Adentro de estos no hay etiquetas: un `<img>` escrito en un script es texto. Lo de `<noscript>` no se usa: aca los scripts corren. */
const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };

function decodeEntities(value: string): string {
  if (!value.includes('&')) return value;
  return value.replace(/&(?:(amp|quot|apos|lt|gt)|#(\d{1,7})|#x([0-9a-f]{1,6}));/gi, (whole, name?: string, decimal?: string, hex?: string) => {
    if (name !== undefined) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = decimal !== undefined ? Number(decimal) : parseInt(hex ?? '', 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/**
 * Las etiquetas que abren, con donde esta cada atributo. No es un analizador de
 * HTML: alcanza para encontrar que archivos pide la pagina sin confundirse con
 * un comentario, un script o un `>` entre comillas. Lo que no entiende lo deja
 * pasar, y la pagina queda como estaba.
 */
export function scanTags(html: string): PageTag[] {
  const tags: PageTag[] = [];
  const nameAt = /[a-zA-Z][^\s/>]*/y;
  const attributeAt = /[\s/]*([^\s/>=][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/y;
  const closeAt = /[\s/]*>/y;
  let at = 0;
  for (;;) {
    const open = html.indexOf('<', at);
    if (open === -1) return tags;
    if (html.startsWith('<!--', open)) {
      // `<!-->` y `<!--->` son un comentario entero.
      const short = /^-?>/.exec(html.slice(open + 4, open + 6));
      const close = short !== null ? open + 4 : html.indexOf('-->', open + 4);
      if (close === -1) return tags;
      at = short !== null ? close + short[0].length : close + 3;
      continue;
    }
    nameAt.lastIndex = open + 1;
    const name = nameAt.exec(html)?.[0].toLowerCase();
    if (name === undefined) {
      at = open + 1;
      continue;
    }
    const attributes: TagAttribute[] = [];
    let end = nameAt.lastIndex;
    for (;;) {
      closeAt.lastIndex = end;
      if (closeAt.test(html)) {
        end = closeAt.lastIndex;
        break;
      }
      // Se acabo el archivo adentro de la etiqueta.
      if (end >= html.length) return tags;
      attributeAt.lastIndex = end;
      const found = attributeAt.exec(html);
      if (found === null) {
        // Un signo suelto (`<p =x>`): se pasa de largo, y la etiqueta sigue.
        end += 1;
        continue;
      }
      end = attributeAt.lastIndex;
      const attributeName = found[1] ?? '';
      attributes.push({
        name: attributeName.toLowerCase(),
        value: decodeEntities(found[2] ?? found[3] ?? found[4] ?? ''),
        lead: found.index,
        start: found.index + found[0].indexOf(attributeName),
        end,
      });
    }
    const tag: PageTag = { name, start: open, end, attributes };
    tags.push(tag);
    at = end;
    if (RAW_TEXT_TAGS.has(name)) {
      const closing = new RegExp(`</${name}[\\s/>]`, 'gi');
      closing.lastIndex = end;
      const close = closing.exec(html)?.index ?? html.length;
      tag.raw = { start: end, end: close };
      at = close;
    }
  }
}

/** Las direcciones de un `srcset`, con su lugar: `a.png 1x, b.png 2x`. */
export function srcsetUrls(value: string): { start: number; end: number }[] {
  const found: { start: number; end: number }[] = [];
  const next = /[\s,]*(\S+)/y;
  let at = 0;
  for (;;) {
    next.lastIndex = at;
    const word = next.exec(value)?.[1];
    if (word === undefined) return found;
    // Una coma al final separa; una en el medio es de la direccion (`data:image/png;base64,…`).
    const url = word.replace(/,+$/, '');
    const start = next.lastIndex - word.length;
    if (url.length > 0) found.push({ start, end: start + url.length });
    const comma = url.length < word.length ? next.lastIndex : value.indexOf(',', next.lastIndex);
    if (comma === -1) return found;
    at = url.length < word.length ? comma : comma + 1;
  }
}

/** De un CSS: un comentario, `url(…)`, `@import "…"` o un texto entre comillas. Solo el segundo y el tercero nombran un archivo. */
const CSS_PIECES =
  /\/\*[\s\S]*?\*\/|url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)"'\s]+))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gi;

const RELATIVE_IMPORT = /(?:^|[\s;}])(?:import|export)\s*(?:[\w$*{][^'"`;]*?\bfrom\s*)?['"]\.{0,2}\//;

/**
 * Un modulo que pide otro archivo de al lado: escrito adentro de la pagina no
 * sabria donde esta, y el navegador no avisa. Un ejemplo en un comentario no
 * cuenta.
 */
function importsNeighbour(script: string): boolean {
  return RELATIVE_IMPORT.test(script.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ''));
}

/**
 * De una referencia escrita en `from` a los archivos del proyecto que puede
 * nombrar. Vacia: una direccion, un ancla, una unidad o algo que sale de la raiz.
 *
 * Una que empieza con `/` cuenta desde la raiz del sitio, y cual es la raiz no lo
 * dice nadie: se prueba desde la carpeta de la pagina hacia arriba. Asi se ve
 * `dist/index.html`, que pide `/assets/x.js`.
 */
export function refCandidates(from: string, ref: string): string[] {
  let clean: string;
  try {
    clean = decodeURIComponent(ref.replace(/[\t\r\n]/g, '').trim().split(/[?#]/)[0] ?? '').replace(/\\/g, '/');
  } catch {
    return [];
  }
  if (clean.length === 0 || clean.includes(':') || clean.startsWith('//')) return [];
  const folder = from.split('/').slice(0, -1);
  const starts = clean.startsWith('/') ? folder.map((_, index) => folder.slice(0, folder.length - index)).concat([[]]) : [folder];
  const candidates: string[] = [];
  for (const start of starts) {
    const parts = [...start];
    let inside = true;
    for (const segment of clean.split('/')) {
      if (segment === '' || segment === '.') continue;
      if (segment !== '..') parts.push(segment);
      else if (parts.pop() === undefined) inside = false;
    }
    if (inside && parts.length > 0) candidates.push(parts.join('/'));
  }
  return candidates;
}

/** El ancla de una referencia: la capa de un SVG, o el lugar de una pagina. */
function hashOf(ref: string): string {
  const at = ref.indexOf('#');
  return at === -1 ? '' : ref.slice(at);
}

/** El texto de un archivo de la pagina: UTF-8, lo que diga el, o lo de Windows. */
function decodeText(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    const declared = /charset\s*=\s*["']?\s*([\w-]+)/i.exec(bytes.subarray(0, 1_024).toString('latin1'))?.[1];
    try {
      return new TextDecoder(declared === undefined || /^utf-?8$/i.test(declared) ? 'windows-1252' : declared).decode(bytes);
    } catch {
      return new TextDecoder('windows-1252').decode(bytes);
    }
  }
}

// ---------------------------------------------------------------------------
// Armarla
// ---------------------------------------------------------------------------

interface Edit {
  start: number;
  end: number;
  text: string;
}

function applyEdits(text: string, edits: readonly Edit[]): string {
  if (edits.length === 0) return text;
  const pieces: string[] = [];
  let at = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    pieces.push(text.slice(at, edit.start), edit.text);
    at = edit.end;
  }
  pieces.push(text.slice(at));
  return pieces.join('');
}

function attributeOf(tag: PageTag, name: string): TagAttribute | undefined {
  return tag.attributes.find((attribute) => attribute.name === name);
}

function rewrite(attribute: TagAttribute, value: string): Edit {
  const written = value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return { start: attribute.start, end: attribute.end, text: `${attribute.name}="${written}"` };
}

/** Quita un atributo con el espacio de antes. */
function cut(attribute: TagAttribute): Edit {
  return { start: attribute.lead, end: attribute.end, text: '' };
}

/** Lo que se precarga o no se ve en la pagina: frenado, avisaria que falta algo, y no falta nada. */
const UNSEEN_LINKS = new Set(['icon', 'apple-touch-icon', 'mask-icon', 'preload', 'modulepreload', 'prefetch', 'preconnect', 'dns-prefetch', 'manifest']);

/** De cada etiqueta, los atributos que nombran un archivo que se ve o se oye. */
const EMBEDDED_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  script: ['src'],
  img: ['src'],
  source: ['src'],
  video: ['src', 'poster'],
  audio: ['src'],
  input: ['src'],
  image: ['href', 'xlink:href'],
};

/** Lo que vale un CSS que se esta armando y se pide a si mismo. */
const EMPTY_CSS = `data:${CSS_TYPE},`;

class PageWeaver {
  /** Las rutas de todo lo que pide la pagina, tambien lo que no esta: si aparece, la pagina cambia. */
  readonly seen = new Set<string>();
  private readonly done = new Map<string, string | null>();
  private uses = 0;
  private chars = 0;

  /** Con `pageUrl` en null no se escribe nada: solo se junta `seen`. */
  constructor(
    private readonly source: PageSource,
    private readonly pageUrl: string | null,
    private readonly limits: PageLimits,
  ) {}

  async html(text: string): Promise<string> {
    const from = this.pagePath;
    const edits: Edit[] = [];
    for (const tag of scanTags(text)) await this.tag(tag, text, from, edits);
    return applyEdits(text, edits);
  }

  private get pagePath(): string {
    return this.source.relativePath.replace(/\\/g, '/');
  }

  private async tag(tag: PageTag, text: string, from: string, edits: Edit[]): Promise<void> {
    const style = attributeOf(tag, 'style');
    if (style !== undefined && /url\(/i.test(style.value)) {
      const woven = await this.css(style.value, from, false);
      if (woven !== style.value) edits.push(rewrite(style, woven));
    }

    if (tag.name === 'style' && tag.raw !== undefined) {
      const { start, end } = tag.raw;
      edits.push({ start, end, text: await this.css(text.slice(start, end), from, false) });
      return;
    }
    if (tag.name === 'meta') {
      // La regla de la pagina se suma a la de la app, y frenaria lo que ella misma trae adentro.
      if (attributeOf(tag, 'http-equiv')?.value.toLowerCase() === 'content-security-policy') edits.push({ start: tag.start, end: tag.end, text: '' });
      return;
    }
    if (tag.name === 'link') {
      await this.link(tag, from, edits);
      return;
    }
    if (tag.name === 'a' || tag.name === 'area') {
      // Que raiz es la de `/otra.html` lo sabe quien mira el disco: se le escribe la relativa.
      const href = attributeOf(tag, 'href');
      if (href === undefined || !/^[\\/](?![\\/])/.test(href.value.trim())) return;
      const target = href.value.trim().split(/[?#]/)[0] ?? '';
      const found = await this.locate(refCandidates(from, target.endsWith('/') ? `${target}index.html` : target));
      if (found !== null) edits.push(rewrite(href, relativeRef(from, found.path) + hashOf(href.value)));
      return;
    }

    let embedded = false;
    const module = tag.name === 'script' && attributeOf(tag, 'type')?.value.trim().toLowerCase() === 'module';
    for (const name of EMBEDDED_ATTRIBUTES[tag.name] ?? []) embedded = (await this.embed(tag, name, from, edits, module)) || embedded;
    const srcset = tag.name === 'img' || tag.name === 'source' ? attributeOf(tag, 'srcset') : undefined;
    if (srcset !== undefined) {
      const inner: Edit[] = [];
      for (const { start, end } of srcsetUrls(srcset.value)) {
        const url = await this.part(srcset.value.slice(start, end), from);
        if (url !== null) inner.push({ start, end, text: url });
      }
      if (inner.length > 0) edits.push(rewrite(srcset, applyEdits(srcset.value, inner)));
    }
    if (embedded) this.dropIntegrity(tag, edits);
  }

  private async link(tag: PageTag, from: string, edits: Edit[]): Promise<void> {
    const rel = attributeOf(tag, 'rel');
    const kinds = (rel?.value ?? '').toLowerCase().split(/\s+/);
    // Un CSS que se precarga y se enciende solo al llegar: un truco conocido para que no frene la pagina.
    const onload = attributeOf(tag, 'onload');
    const wakesUp = rel !== undefined && onload !== undefined && kinds.includes('preload') && /stylesheet/i.test(onload.value);
    if (kinds.includes('stylesheet') || wakesUp) {
      if (wakesUp) edits.push(rewrite(rel, 'stylesheet'), cut(onload));
      if (await this.embed(tag, 'href', from, edits)) this.dropIntegrity(tag, edits);
      return;
    }
    if (kinds.some((kind) => UNSEEN_LINKS.has(kind))) edits.push({ start: tag.start, end: tag.end, text: '' });
  }

  /** La firma de un archivo es la de antes de armarlo, y ya no coincide. */
  private dropIntegrity(tag: PageTag, edits: Edit[]): void {
    const integrity = attributeOf(tag, 'integrity');
    if (integrity !== undefined) edits.push(cut(integrity));
  }

  private async embed(tag: PageTag, name: string, from: string, edits: Edit[], module = false): Promise<boolean> {
    const attribute = attributeOf(tag, name);
    if (attribute === undefined) return false;
    const url = await this.part(attribute.value, from, module);
    if (url === null) return false;
    edits.push(rewrite(attribute, url));
    return true;
  }

  /**
   * Un CSS con sus archivos adentro. `ownFile`: es un archivo aparte, que va a
   * viajar como `data:`. Ahi el navegador lee una relativa desde la pagina y no
   * desde su CSS: a una que no entro se le escribe la direccion entera, que es de
   * la app y esta frenada, para que el aviso la nombre bien.
   */
  private async css(text: string, from: string, ownFile: boolean): Promise<string> {
    const edits: Edit[] = [];
    for (const match of text.matchAll(CSS_PIECES)) {
      const imported = match[4] ?? match[5];
      const written = imported ?? match[1] ?? match[2] ?? match[3];
      if (written === undefined) continue;
      const ref = written.replace(/\\(.)/g, '$1');
      const url = (await this.part(ref, from)) ?? (ownFile ? this.missingUrl(ref, from) : null);
      if (url === null) continue;
      edits.push({ start: match.index, end: match.index + match[0].length, text: `${imported === undefined ? '' : '@import '}url("${url}")` });
    }
    return applyEdits(text, edits);
  }

  private missingUrl(ref: string, from: string): string | null {
    const target = refCandidates(from, ref)[0];
    if (target === undefined || this.pageUrl === null) return null;
    return new URL(relativeRef(this.pagePath, target), this.pageUrl).href;
  }

  /** La direccion `data:` de un archivo que nombra la pagina, o null: queda la que estaba. */
  private async part(ref: string, from: string, module = false): Promise<string | null> {
    const candidates = refCandidates(from, ref);
    const type = PART_TYPES[path.posix.extname(candidates[0] ?? '').toLowerCase()];
    if (type === undefined || this.uses >= this.limits.parts) return null;
    this.uses += 1;
    const found = await this.locate(candidates);
    if (found === null) return null;
    let url = this.done.get(found.absolute);
    if (url === undefined) {
      // Mientras se arma, un CSS que se pide a si mismo recibe uno vacio.
      this.done.set(found.absolute, type === CSS_TYPE ? EMPTY_CSS : null);
      url = await this.read(found, type, module);
      this.done.set(found.absolute, url);
    }
    if (url === null || this.chars + url.length > this.limits.totalChars) return null;
    this.chars += url.length;
    return type === 'image/svg+xml' ? url + hashOf(ref) : url;
  }

  private async read(found: FoundPart, type: string, module: boolean): Promise<string | null> {
    // Para la version alcanza con saber que archivos son; solo un CSS nombra a otros.
    if (found.size > this.limits.partBytes || (this.pageUrl === null && type !== CSS_TYPE)) return null;
    let bytes: Buffer;
    try {
      bytes = await readFile(found.absolute);
    } catch {
      return null;
    }
    if (type !== CSS_TYPE && type !== SCRIPT_TYPE) return `data:${type};base64,${bytes.toString('base64')}`;
    let text = decodeText(bytes);
    if (type === CSS_TYPE) text = await this.css(text, found.path, true);
    else if (module && importsNeighbour(text)) return null;
    return `data:${type};charset=utf-8;base64,${Buffer.from(text, 'utf8').toString('base64')}`;
  }

  /** El primero que es un archivo, con las guardas de `files.read`. */
  private async locate(candidates: readonly string[]): Promise<FoundPart | null> {
    for (const candidate of candidates) {
      const absolute = await guarded(this.source, candidate);
      if (absolute === null) continue;
      this.seen.add(absolute);
      const info = await stat(absolute).catch(() => null);
      if (info !== null && info.isFile()) return { path: candidate, absolute, size: info.size };
    }
    return null;
  }
}

interface FoundPart {
  /** Relativa a la raiz del proyecto. */
  path: string;
  absolute: string;
  size: number;
}

/** La ruta de verdad de un archivo del proyecto, este o no; null si no se puede mirar. */
async function guarded(source: PageSource, relativePath: string): Promise<string | null> {
  try {
    const absolute = await resolveInside(source.cwd, relativePath);
    return (await source.folders.contains(absolute)) ? null : absolute;
  } catch {
    return null;
  }
}

/** Como se nombra un archivo del proyecto desde la carpeta de otro. */
function relativeRef(from: string, target: string): string {
  const relative = path.posix.relative(path.posix.dirname(from), target);
  return relative.split('/').map(encodeURIComponent).join('/');
}

async function locatePage(source: PageSource, limits: PageLimits): Promise<string | null> {
  const absolute = await guarded(source, source.relativePath);
  const info = absolute === null ? null : await stat(absolute).catch(() => null);
  return info !== null && info.isFile() && info.size <= limits.pageBytes ? absolute : null;
}

/** Si esa pagina se puede armar: para no dar un pase que no sirve. */
export async function pageFits(source: PageSource): Promise<boolean> {
  return (await locatePage(source, PAGE_LIMITS)) !== null;
}

/**
 * La pagina entera, en un documento: la forma que ella declara, lo de la app
 * (`pagePrelude`) y la pagina. `pageUrl` es la direccion por la que se sirve.
 * Rechaza si ya no pasa las guardas, si no esta o si pasa el tope.
 */
export async function assemblePage(source: PageSource, pageUrl: string, limits: PageLimits = PAGE_LIMITS): Promise<string> {
  const absolute = await locatePage(source, limits);
  if (absolute === null) throw new Error('The page is gone or too large.');
  const text = decodeText(await readFile(absolute));
  const woven = await new PageWeaver(source, pageUrl, limits).html(text);
  /*
    El guion va antes que todo, tambien que el `<!doctype>`, y sin uno adelante
    la pagina se veria con las reglas de los anos 90: se repite el suyo.
  */
  const doctype = /^(?:\s|<!--[\s\S]*?-->)*(<!doctype[^>]*>)/i.exec(text)?.[1] ?? '';
  return `${doctype}${pagePrelude(path.basename(absolute))}${woven}`;
}

// ---------------------------------------------------------------------------
// Si cambio
// ---------------------------------------------------------------------------

/** Paginas de las que se recuerda que archivos usan: un visor tiene como mucho 8 documentos. */
const KNOWN_PAGES_MAX = 64;

/**
 * La version de una pagina con todo lo que usa (§6.31.1): la del archivo, un
 * punto y la de sus partes. Una pagina sola lleva la de siempre.
 *
 * Que archivos usa se vuelve a leer solo si alguno cambio. Preguntar por una que
 * no cambio cuesta un `stat` por archivo.
 */
export class PageVersions {
  private readonly known = new Map<string, { own: string; parts: ReadonlyMap<string, string> }>();

  async versionOf(source: PageSource, absolute: string, own: string, versions: DocVersions): Promise<string> {
    const known = this.known.get(absolute);
    if (known !== undefined && known.own === own) {
      const now = await partVersions(known.parts.keys(), versions, known.parts);
      if ([...known.parts].every(([part, version]) => now.get(part) === version)) return joinVersion(own, known.parts);
    }
    const weaver = new PageWeaver(source, null, PAGE_LIMITS);
    try {
      if ((await locatePage(source, PAGE_LIMITS)) !== null) await weaver.html(decodeText(await readFile(absolute)));
    } catch {
      return own;
    }
    const parts = await partVersions(weaver.seen, versions, known?.parts);
    this.known.delete(absolute);
    this.known.set(absolute, { own, parts });
    while (this.known.size > KNOWN_PAGES_MAX) {
      const oldest = this.known.keys().next().value;
      if (oldest === undefined) break;
      this.known.delete(oldest);
    }
    return joinVersion(own, parts);
  }
}

/** Uno que otro programa tiene tomado no se dio por cambiado: vale lo ultimo que se supo de el. */
async function partVersions(
  parts: Iterable<string>,
  versions: DocVersions,
  before: ReadonlyMap<string, string> | undefined,
): Promise<Map<string, string>> {
  const found = await Promise.all(
    [...parts].map(async (part): Promise<[string, string]> => {
      const result = await versions.check(part);
      return [part, result.state === 'version' ? result.version : result.state === 'gone' ? 'gone' : (before?.get(part) ?? 'unknown')];
    }),
  );
  return new Map(found);
}

function joinVersion(own: string, parts: ReadonlyMap<string, string>): string {
  if (parts.size === 0) return own;
  const hash = createHash('sha256');
  for (const [part, version] of [...parts].sort(([a], [b]) => (a < b ? -1 : 1))) hash.update(`${part}\0${version}\n`);
  return `${own}.${hash.digest('hex').slice(0, 16)}`;
}

/** La de todo el servidor, como `docVersions`. */
export const pageVersions = new PageVersions();

// ---------------------------------------------------------------------------
// Servirla
// ---------------------------------------------------------------------------

/**
 * Lo que encierra a la pagina. Cada linea cierra algo que se probo con una
 * pagina hecha para escaparse, en Chrome y Edge (§6.4.2).
 *
 * `allow-same-origin` no va **nunca**: con el, la pagina seria la app, con su
 * credencial. Los dialogos (`alert`, `confirm`) si, porque sin ellos los botones
 * de muchas paginas no hacen nada; una ventana nueva, llevarse la pestana o
 * bajar un archivo, no.
 */
export const PAGE_HEADERS: Readonly<Record<string, string>> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': [
    'sandbox allow-scripts allow-forms allow-modals',
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval' data: blob:",
    "style-src 'unsafe-inline' data:",
    'img-src data: blob:',
    'font-src data:',
    'media-src data: blob:',
    'connect-src data: blob:',
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join('; '),
  'Connection-Allowlist': '()',
  'X-DNS-Prefetch-Control': 'off',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

export function pageUrl(pass: string): string {
  return `${FILE_PAGE_PATH}?${FILE_PAGE_PASS_PARAM}=${pass}`;
}

/**
 * Arma y sirve lo que da un pase, con lo que hay en el disco ahora. Solo dentro
 * del marco: abierta en una pestana propia no tendria la regla de la interfaz
 * (`interfacePolicy`), que es la que no la deja irse a otra direccion.
 */
export async function servePage(request: Request, response: Response, grant: PageGrant): Promise<void> {
  const destination = request.headers['sec-fetch-dest'];
  try {
    if (destination !== undefined && destination !== 'iframe') throw new Error('Only inside the app.');
    const page = await assemblePage(grant.source, `http://${request.headers.host ?? '127.0.0.1'}${FILE_PAGE_PATH}`);
    for (const [name, value] of Object.entries(PAGE_HEADERS)) response.setHeader(name, value);
    response.status(200).end(page);
  } catch {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.status(404).type('text/plain').send('Not found.\nNo encontrado.');
  }
}

/**
 * La regla que lleva la interfaz (§6.4.2): adonde puede ir un marco suyo. A una
 * pagina armada, a una imagen o un PDF, y a ningun otro lado. Sin ella, una
 * pagina que hace `location = 'https://…?' + algo` manda ese algo afuera: lo
 * unico que la politica de la propia pagina no cierra es irse.
 */
export function interfacePolicy(host: string | undefined): string {
  if (host === undefined || !/^(?:[a-z0-9.-]+|\[[0-9a-f:]+\])(?::\d{1,5})?$/i.test(host)) return "frame-src 'none'";
  return `frame-src http://${host}${FILE_PAGE_PATH} http://${host}/api/files/media/`;
}
