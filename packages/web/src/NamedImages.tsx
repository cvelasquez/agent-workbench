/**
 * Las imagenes y los videos que nombra un mensaje del agente, debajo del parrafo
 * que los nombra (§6.33.1, 21-12-2026).
 *
 * Pedido del usuario: el agente le dejaba la ruta de una captura y para verla
 * tenia que abrir el explorador de Windows y pegarla. Ahora se ve en el hilo,
 * del tamano de una imagen pegada, y un clic la abre entera, con un boton para
 * mostrarla en su carpeta. Desde el 25-12-2026 tambien un video MP4: su primer
 * cuadro con el boton de reproducir, y un clic lo abre en grande y andando. En
 * Archivos los videos siguen igual, a proposito: la app del sistema puede ser
 * con la que el usuario los edita.
 *
 * Como las de Archivos (Hito 65, §6.4.1): la direccion lleva un pase, se pide
 * al mostrarla salvo una que llego hace menos de 5 minutos, y si falla se pide
 * otra. Si ya no se puede mostrar, la miniatura no aparece: la ruta sigue en el
 * texto, como antes.
 */

import { useEffect, useRef, useState } from 'react';
import { MEDIA_REUSE_MS } from './FilePreviewView.js';
import { ImageViewer } from './ImageViewer.js';
import { VideoViewer } from './VideoViewer.js';
import { t } from './i18n/index.js';
import type { FileLinks, NamedImage, NamedMedia } from './useFileLinks.js';

/** El nombre del archivo, sin la carpeta. */
function fileNameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

const isRecent = (entry: NamedMedia | undefined): boolean => entry !== undefined && Date.now() - entry.receivedAt < MEDIA_REUSE_MS;

/**
 * La direccion con que se muestra una miniatura, o su video en grande: la ultima
 * que llego si es de hace menos de 5 minutos, o una que se pide. **Se queda con
 * esa aunque llegue otra**: la que pide el video en grande no vuelve a cargar su
 * miniatura.
 *
 * `url` es undefined mientras no llega, y null si ya no se puede mostrar.
 * `renew` pide otra porque con esta fallo: el pase pudo vencer. Devuelve false
 * si no tiene caso, porque la que fallo ya era otra y recien llegada.
 */
function useMediaAddress(
  image: NamedImage,
  entry: NamedMedia | undefined,
  onRequest: (image: NamedImage) => void,
): { url: string | null | undefined; renew: () => boolean } {
  // Lo que llego antes de esto no sirve.
  const [since, setSince] = useState(() => (isRecent(entry) ? 0 : Date.now()));
  const held = useRef<NamedMedia | undefined>(undefined);
  const renewed = useRef(false);
  const latest = useRef({ image, onRequest });
  latest.current = { image, onRequest };
  if (held.current === undefined || held.current.receivedAt < since) {
    held.current = entry !== undefined && entry.receivedAt >= since ? entry : undefined;
  }

  const wanted = held.current === undefined;
  useEffect(() => {
    if (wanted) latest.current.onRequest(latest.current.image);
  }, [wanted, since, image.eventId, image.index]);

  const renew = (): boolean => {
    if (renewed.current && isRecent(held.current)) return false;
    renewed.current = true;
    setSince(Date.now());
    return true;
  };
  return { url: held.current?.url, renew };
}

interface NamedThumbProps {
  image: NamedImage;
  entry: NamedMedia | undefined;
  onRequest: (image: NamedImage) => void;
  onReveal: ((image: NamedImage) => void) | null;
}

function NamedImageThumb({ image, entry, onRequest, onReveal }: NamedThumbProps): JSX.Element | null {
  const { url, renew } = useMediaAddress(image, entry, onRequest);
  const [failed, setFailed] = useState(false);
  const [viewing, setViewing] = useState(false);

  if (failed || url === null) return null;
  if (url === undefined) return <div className="conversation-image-placeholder">{t('thread.image.loading')}</div>;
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
          if (!renew()) setFailed(true);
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

function PlayIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path d="M8 5v14l11-7z" fill="currentColor" />
    </svg>
  );
}

interface NamedVideoProps extends NamedThumbProps {
  onPlaying: (playing: boolean) => void;
}

function NamedVideoThumb({ onPlaying, ...thumb }: NamedVideoProps): JSX.Element | null {
  const { image, entry, onRequest } = thumb;
  const { url, renew } = useMediaAddress(image, entry, onRequest);
  const [failed, setFailed] = useState(false);
  const [viewing, setViewing] = useState(false);

  if (failed || url === null) return null;
  if (url === undefined) return <div className="conversation-image-placeholder">{t('docs.media.loading')}</div>;

  return (
    <>
      <button className="named-video" onClick={() => setViewing(true)} title={t('thread.video.openTitle')} aria-label={fileNameOf(image.path)}>
        {/* `metadata`: baja el principio, que alcanza para el primer cuadro, y no el video entero. */}
        <video
          className="conversation-image"
          src={url}
          preload="metadata"
          muted
          playsInline
          tabIndex={-1}
          onLoadedMetadata={(event) => {
            // Un formato que este navegador no sabe leer no da error: el video queda sin imagen.
            if (event.currentTarget.videoWidth === 0) setFailed(true);
          }}
          onError={() => {
            if (!renew()) setFailed(true);
          }}
        />
        <span className="named-video-play">
          <PlayIcon />
        </span>
      </button>
      {viewing && <NamedVideoInLarge {...thumb} onPlaying={onPlaying} onClose={() => setViewing(false)} onGone={() => setFailed(true)} />}
    </>
  );
}

/** El video en grande, con una direccion aparte de la de su miniatura: puede durar mas que un pase. */
function NamedVideoInLarge({
  image,
  entry,
  onRequest,
  onReveal,
  onPlaying,
  onClose,
  onGone,
}: NamedVideoProps & { onClose: () => void; onGone: () => void }): JSX.Element {
  const { url, renew } = useMediaAddress(image, entry, onRequest);
  const gone = useRef(onGone);
  gone.current = onGone;
  useEffect(() => {
    if (url === null) gone.current();
  }, [url]);

  return (
    <VideoViewer
      src={url ?? null}
      caption={image.path}
      onClose={onClose}
      onReveal={onReveal === null ? null : () => onReveal(image)}
      revealTitle={t('files.reveal', { name: fileNameOf(image.path) })}
      onFail={renew}
      onPlaying={onPlaying}
    />
  );
}

/** Una fila de miniaturas: las que van debajo del mismo bloque. null si no hay ninguna. */
export function NamedImages({ images, links }: { images: readonly NamedImage[]; links: FileLinks }): JSX.Element | null {
  if (images.length === 0) return null;
  return (
    <div className="named-images">
      {images.map((image) => {
        const key = `${image.eventId}:${image.index}`;
        const thumb = { image, entry: links.media(image), onRequest: links.requestMedia, onReveal: links.reveal };
        return image.kind === 'video' ? (
          <NamedVideoThumb key={key} {...thumb} onPlaying={links.onVideoPlaying} />
        ) : (
          <NamedImageThumb key={key} {...thumb} />
        );
      })}
    </div>
  );
}
