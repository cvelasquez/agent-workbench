/**
 * Las imagenes que nombra un mensaje del agente, debajo del parrafo que las
 * nombra (§6.33.1, 21-12-2026).
 *
 * Pedido del usuario: el agente le dejaba la ruta de una captura y para verla
 * tenia que abrir el explorador de Windows y pegarla. Ahora se ve en el hilo,
 * del tamano de una imagen pegada, y un clic la abre entera, con un boton para
 * mostrarla en su carpeta.
 *
 * Como las de Archivos (Hito 65, §6.4.1): la direccion lleva un pase, se pide
 * al mostrarla salvo una que llego hace menos de 5 minutos, y si la imagen
 * falla se pide otra una vez. Si ya no se puede mostrar, la miniatura no
 * aparece: la ruta sigue en el texto, como antes.
 */

import { useEffect, useRef, useState } from 'react';
import { MEDIA_REUSE_MS } from './FilePreviewView.js';
import { ImageViewer } from './ImageViewer.js';
import { t } from './i18n/index.js';
import type { FileLinks, NamedImage, NamedMedia } from './useFileLinks.js';

/** El nombre del archivo, sin la carpeta. */
function fileNameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function NamedImageThumb({
  image,
  entry,
  onRequest,
  onReveal,
}: {
  image: NamedImage;
  entry: NamedMedia | undefined;
  onRequest: (image: NamedImage) => void;
  onReveal: ((image: NamedImage) => void) | null;
}): JSX.Element | null {
  // Lo que llego antes de esto no se muestra: al montarse, lo de hace menos de 5 minutos si sirve.
  const [since, setSince] = useState(() =>
    entry !== undefined && Date.now() - entry.receivedAt < MEDIA_REUSE_MS ? 0 : Date.now(),
  );
  const [retried, setRetried] = useState(false);
  const [failed, setFailed] = useState(false);
  const [viewing, setViewing] = useState(false);
  const latest = useRef({ image, onRequest });
  latest.current = { image, onRequest };
  const shown = entry !== undefined && entry.receivedAt >= since ? entry : undefined;

  // Al mostrarla, y despues de un error: si no hay una direccion que sirva, se pide.
  const wanted = shown === undefined && !failed;
  useEffect(() => {
    if (wanted) latest.current.onRequest(latest.current.image);
  }, [wanted, since, image.eventId, image.index]);

  if (failed || (shown !== undefined && shown.url === null)) return null;
  if (shown === undefined || shown.url === null) {
    return <div className="conversation-image-placeholder">{t('thread.image.loading')}</div>;
  }
  const url = shown.url;
  const name = fileNameOf(image.path);

  return (
    <>
      <img
        className="conversation-image"
        src={url}
        alt={name}
        title={t('thread.image.openTitle')}
        onClick={() => setViewing(true)}
        onError={() => {
          // El pase pudo vencer: otro, una sola vez. Si tampoco, no se muestra.
          if (retried) {
            setFailed(true);
            return;
          }
          setRetried(true);
          setSince(Date.now());
        }}
      />
      {viewing && (
        <ImageViewer
          src={url}
          caption={image.path}
          onClose={() => setViewing(false)}
          onReveal={onReveal === null ? null : () => onReveal(image)}
          revealTitle={t('files.reveal', { name })}
        />
      )}
    </>
  );
}

/** Una fila de miniaturas: las que van debajo del mismo bloque. null si no hay ninguna. */
export function NamedImages({ images, links }: { images: readonly NamedImage[]; links: FileLinks }): JSX.Element | null {
  if (images.length === 0) return null;
  return (
    <div className="named-images">
      {images.map((image) => (
        <NamedImageThumb
          key={`${image.eventId}:${image.index}`}
          image={image}
          entry={links.media(image)}
          onRequest={links.requestMedia}
          onReveal={links.reveal}
        />
      ))}
    </div>
  );
}
