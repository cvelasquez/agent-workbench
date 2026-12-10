/**
 * Las imagenes de la burbuja "en cola" o "enviado" en la cache de la pagina
 * (§6.35, §6.35.2; 10-12-2026). Se piden por el id del mensaje
 * (`source: 'queued'`), y un id puede volver a usarse cuando la CLI arranca de
 * nuevo (`queue-1`): las de un mensaje que ya salio de la burbuja se sueltan,
 * para que uno nuevo con el mismo id no muestre la imagen de otro. Ya
 * entregado, el mensaje del hilo pide las suyas con su propia clave.
 *
 * Puro y sin DOM, para que `check-thread-status.mjs` lo pueda importar.
 */

import type { ConversationImageRequestSource } from '@agent-workbench/shared';

/**
 * La clave de una imagen en la cache de la pagina: un mensaje, su forma y su
 * posicion. El `source` es parte de la clave y no un adorno: un mensaje puede
 * traer una imagen pegada en la CLI y otra adjuntada por ruta, y las dos se
 * numeran desde cero por separado.
 */
export function imageKey(eventId: string, index: number, source: ConversationImageRequestSource): string {
  return `${eventId}:${source}:${index}`;
}

/** El id del mensaje de una clave, si es de una imagen de la burbuja; null si es de una del hilo. */
export function queuedImageOwner(key: string): string | null {
  const at = key.lastIndexOf(':queued:');
  return at === -1 ? null : key.slice(0, at);
}

/** La cache sin las imagenes de mensajes que ya no estan en la burbuja; la misma si no sobra ninguna. */
export function withoutStaleQueuedImages<T>(
  images: Readonly<Record<string, T>>,
  alive: ReadonlySet<string>,
): Readonly<Record<string, T>> {
  const stale = Object.keys(images).filter((key) => {
    const owner = queuedImageOwner(key);
    return owner !== null && !alive.has(owner);
  });
  if (stale.length === 0) return images;
  const next = { ...images };
  for (const key of stale) delete next[key];
  return next;
}
