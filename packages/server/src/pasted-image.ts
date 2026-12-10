/**
 * Leer una imagen que dejo `PasteStore` en la carpeta de lo pegado, sin confiar
 * en la ruta (§2.4, §4.4.1). La usa la burbuja de un mensaje "en cola" o
 * "enviado" (§6.35, §6.35.2; 10-12-2026): la pagina pide por el id del mensaje
 * y su posicion, y la ruta sale de lo que anoto el servidor o de lo que la CLI
 * escribio en su cola.
 *
 * Tres comprobaciones, las mismas que una imagen pegada del hilo: el nombre es
 * el que pone `PasteStore` (`pastedImageMediaType`), la ruta cae dentro de la
 * carpeta de lo pegado sin salir por `..` ni por un enlace (`resolveInside`), y
 * los bytes son de una imagen (`detectImageFormat`), que gana sobre la
 * extension.
 */

import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { MAX_SUBMIT_IMAGE_BYTES } from '@agent-workbench/shared';
import type { LoadedImage } from './agents/adapter.js';
import { detectImageFormat } from './image-signature.js';
import { pasteRoot, pastedImageMediaType } from './paste-paths.js';
import { resolveInside } from './path-guard.js';

/** Los bytes de una imagen pegada, o null si no esta, no es de la carpeta o no es una imagen. */
export async function readPastedImageFile(target: string, pastedDir: string = pasteRoot()): Promise<LoadedImage | null> {
  if (pastedImageMediaType(target) === null) return null;
  try {
    const inside = await resolveInside(pastedDir, path.relative(pastedDir, target), { mustExist: true });
    const info = await stat(inside);
    if (!info.isFile() || info.size === 0 || info.size > MAX_SUBMIT_IMAGE_BYTES) return null;
    const bytes = await readFile(inside);
    const format = detectImageFormat(bytes);
    return format === null ? null : { mediaType: format.mediaType, data: bytes.toString('base64') };
  } catch {
    // Ya no esta (la pestana se cerro), o la ruta no es de la carpeta.
    return null;
  }
}
