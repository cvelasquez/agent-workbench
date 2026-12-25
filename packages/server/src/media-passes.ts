/**
 * Las imagenes y los PDF del visor de Archivos (Hito 65, §6.4).
 *
 * Los bytes no van por el WebSocket: un PDF de 30 MB trabaria las terminales
 * mientras viaja, sobre todo por el tunel del telefono. Van por una ruta HTTP,
 * `GET /api/files/media/<pase>`, detras de la misma guarda que todas (§2.4). El
 * pase es lo unico que la ruta recibe: nunca un nombre de archivo.
 *
 *  - **El pase** es al azar (128 bits), dura 10 minutos y vale solo para quien
 *    lo pidio: la PC (el token del arranque) o ese equipo emparejado. Uno
 *    revocado ya no entra por la guarda, y sus pases se borran.
 *  - **No se gasta al usarlo**: el visor de PDF del navegador pide el archivo
 *    por partes, y una imagen se vuelve a pedir al volver a mostrarla.
 *  - **Al servir se vuelve a mirar todo**: la ruta con las guardas de
 *    `files.read` (dentro del `cwd`, fuera de la carpeta de toda CLI), que siga
 *    siendo un archivo, el tope, y que sus bytes digan lo mismo que cuando se
 *    dio el pase. El tipo que se manda es el de esa firma, nunca uno adivinado,
 *    con `nosniff`: un HTML con nombre `.png` no se sirve.
 *  - **Ni SVG ni HTML**: los dos pueden llevar codigo que correria con los
 *    permisos de la pagina, que tiene la credencial del servidor. Un HTML se ve
 *    formateado por otra ruta, encerrado (`html-view.ts`, §6.4.2), con pases de
 *    esta misma clase en otra lista: uno de aca no abre una pagina, ni al reves.
 */

import { randomBytes } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { pipeline } from 'node:stream';
import type { Request, Response } from 'express';
import { FILE_MEDIA_TYPES, type FileMedia, type FileMediaKind } from '@agent-workbench/shared';
import { detectImageFormat } from './image-signature.js';

/** Hasta cuanto se muestra: mas grande, "No se muestra", como siempre. */
export const MEDIA_MAX_BYTES: Readonly<Record<FileMediaKind, number>> = {
  image: 20 * 1024 * 1024,
  pdf: 30 * 1024 * 1024,
};

/** Cuantos bytes del principio hacen falta para reconocerlo. */
export const MEDIA_SNIFF_BYTES = 16;

export const MEDIA_PASS_TTL_MS = 10 * 60_000;
const MAX_PASSES = 256;
const PASS_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');

/** Una imagen o un PDF, por sus bytes: PNG, JPEG, GIF y WebP por su firma, y un PDF por su cabecera. */
export function detectMedia(head: Buffer): FileMedia | null {
  if (head.length >= PDF_MAGIC.length && head.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
    return { kind: 'pdf', mediaType: 'application/pdf' };
  }
  const image = detectImageFormat(head);
  return image === null ? null : { kind: 'image', mediaType: image.mediaType };
}

/** Si se muestra: tiene bytes y no pasa el tope de su tipo. */
export function mediaFits(media: FileMedia, size: number): boolean {
  return size > 0 && size <= MEDIA_MAX_BYTES[media.kind];
}

/** De quien es un pase: la PC, o un equipo emparejado. */
export const HOST_OWNER = 'host';
export function deviceOwner(deviceId: string): string {
  return `device:${deviceId}`;
}

export interface MediaGrant {
  owner: string;
  mediaType: string;
  /** El nombre que se sugiere al guardarlo desde el visor del navegador. */
  fileName: string;
  /** Vuelve a resolver la ruta con las guardas de `files.read`; rechaza si ya no pasa. */
  locate: () => Promise<string>;
}

/** Los pases de una ruta. `Grant` es lo que da cada uno: un archivo, o una pagina web (§6.4.2). */
export class MediaPasses<Grant extends { owner: string } = MediaGrant> {
  private readonly passes = new Map<string, { grant: Grant; expiresAt: number }>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs: number = MEDIA_PASS_TTL_MS,
  ) {}

  issue(grant: Grant): string {
    const now = this.now();
    for (const [pass, entry] of this.passes) if (entry.expiresAt <= now) this.passes.delete(pass);
    while (this.passes.size >= MAX_PASSES) {
      const oldest = this.passes.keys().next().value;
      if (oldest === undefined) break;
      this.passes.delete(oldest);
    }
    const pass = randomBytes(16).toString('base64url');
    this.passes.set(pass, { grant, expiresAt: now + this.ttlMs });
    return pass;
  }

  /** Lo que da ese pase a quien lo presenta, o null: no existe, vencio, o es de otro. */
  redeem(pass: string, owner: string): Grant | null {
    if (!PASS_PATTERN.test(pass)) return null;
    const entry = this.passes.get(pass);
    if (entry === undefined) return null;
    if (entry.expiresAt <= this.now()) {
      this.passes.delete(pass);
      return null;
    }
    return entry.grant.owner === owner ? entry.grant : null;
  }

  /** Un equipo revocado: sus pases dejan de existir. null: todos los equipos. */
  revokeDevice(deviceId: string | null): void {
    for (const [pass, entry] of this.passes) {
      const ofDevices = entry.grant.owner !== HOST_OWNER;
      if (deviceId === null ? ofDevices : entry.grant.owner === deviceOwner(deviceId)) this.passes.delete(pass);
    }
  }

  get size(): number {
    return this.passes.size;
  }
}

export function mediaUrl(pass: string): string {
  return `/api/files/media/${pass}`;
}

const NOT_FOUND_TEXT = 'Not found.\nNo encontrado.';

/** `inline`, con el nombre en ASCII y en UTF-8: el visor de PDF lo usa al guardar. */
function inlineDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/**
 * Sirve lo que da un pase, mirando todo otra vez (arriba). Por partes si el
 * visor lo pide (`Range`), con un solo tramo; varios, o uno mal escrito, van
 * enteros.
 */
export async function serveMedia(request: Request, response: Response, grant: MediaGrant): Promise<void> {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  // Un enlace dentro de un PDF no le dice al sitio de afuera la direccion del pase ni el puerto.
  response.setHeader('Referrer-Policy', 'no-referrer');
  const notFound = (): void => {
    if (!response.headersSent) response.status(404).type('text/plain').send(NOT_FOUND_TEXT);
  };

  let handle: FileHandle | null = null;
  try {
    const absolute = await grant.locate();
    handle = await open(absolute, 'r');
    const info = await handle.stat();
    const kind = FILE_MEDIA_TYPES[grant.mediaType];
    const head = Buffer.alloc(MEDIA_SNIFF_BYTES);
    const { bytesRead } = info.isFile() ? await handle.read(head, 0, MEDIA_SNIFF_BYTES, 0) : { bytesRead: 0 };
    const media = detectMedia(head.subarray(0, bytesRead));
    if (!info.isFile() || kind === undefined || media === null || media.mediaType !== grant.mediaType || !mediaFits(media, info.size)) {
      notFound();
      return;
    }

    response.setHeader('Content-Type', grant.mediaType);
    response.setHeader('Content-Disposition', inlineDisposition(grant.fileName));
    response.setHeader('Accept-Ranges', 'bytes');

    const range = request.range(info.size, { combine: true });
    if (range === -1) {
      response.setHeader('Content-Range', `bytes */${info.size}`);
      response.status(416).end();
      return;
    }
    let start = 0;
    let end = info.size - 1;
    const single = Array.isArray(range) && range.type === 'bytes' && range.length === 1 ? range[0] : undefined;
    if (single !== undefined) {
      start = single.start;
      end = single.end;
      response.status(206);
      response.setHeader('Content-Range', `bytes ${start}-${end}/${info.size}`);
    } else {
      response.status(200);
    }
    response.setHeader('Content-Length', String(end - start + 1));
    if (request.method === 'HEAD') {
      response.end();
      return;
    }

    /*
      El flujo se queda con el archivo, y `pipeline` lo cierra al terminar y
      tambien si el navegador corta el pedido, antes o durante. Con `pipe`
      quedaba abierto (25-12-2026).
    */
    const stream = handle.createReadStream({ start, end, autoClose: true });
    handle = null;
    pipeline(stream, response, () => undefined);
  } catch {
    notFound();
  } finally {
    if (handle !== null) await handle.close().catch(() => undefined);
  }
}
