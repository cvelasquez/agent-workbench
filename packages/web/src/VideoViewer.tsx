/**
 * Ver en grande un video que nombro el agente (§6.33.1, 25-12-2026): el visor de
 * las imagenes, con el reproductor del navegador.
 *
 *  - **Arranca solo y con sonido.** El clic en la miniatura es el gesto que el
 *    navegador pide para eso.
 *  - **Con otra direccion, sigue donde estaba.** El navegador baja el video de a
 *    partes y el pase dura 10 minutos (§6.4.1): a uno largo, o pausado un rato,
 *    se le vence a la mitad. `onFail` pide otra; mientras llega se ve el cuadro
 *    donde quedo, y despues sigue en ese segundo, a la misma velocidad, y en
 *    pausa si lo estaba (`VideoResume`). Es siempre el mismo elemento: ni el
 *    volumen ni la pantalla completa se pierden.
 *  - **Avisa si esta andando** (`onPlaying`), para que el narrador espere.
 */

import { useEffect, useRef, useState } from 'react';
import { Viewer, type ViewerProps } from './ImageViewer.js';
import { t } from './i18n/index.js';
import { VideoResume } from './video-resume.js';

interface VideoViewerProps extends ViewerProps {
  /** null mientras llega: la primera, o la que reemplaza a una vencida. */
  src: string | null;
  /** No pudo seguir bajando. true si se pidio otra direccion; false si no tiene caso. */
  onFail: () => boolean;
  onPlaying: (playing: boolean) => void;
}

export function VideoViewer({ src, onFail, onPlaying, ...viewer }: VideoViewerProps): JSX.Element {
  const video = useRef<HTMLVideoElement>(null);
  /** La ultima que llego: se sigue mostrando mientras viene otra. */
  const shown = useRef<string | null>(null);
  if (src !== null) shown.current = src;
  const [resume] = useState(() => new VideoResume());
  const latest = useRef(onPlaying);
  latest.current = onPlaying;

  // Con el foco en el video, Espacio y las flechas lo manejan.
  const ready = shown.current !== null;
  useEffect(() => {
    if (ready) video.current?.focus();
  }, [ready]);
  // Al cerrarlo, o al irse de la pestana, el navegador lo detiene sin avisar.
  useEffect(() => () => latest.current(false), []);

  return (
    <Viewer {...viewer}>
      {shown.current === null ? (
        <span className="viewer-loading">{t('docs.media.loading')}</span>
      ) : (
        <video
          ref={video}
          className="viewer-image"
          src={shown.current}
          controls
          autoPlay
          playsInline
          onPlay={() => {
            resume.played();
            onPlaying(true);
          }}
          onPause={() => {
            if (resume.paused()) onPlaying(false);
          }}
          onError={(event) => {
            if (onFail()) resume.failed(event.currentTarget.currentTime, event.currentTarget.playbackRate);
            else onPlaying(false);
          }}
          onLoadedMetadata={(event) => {
            const at = resume.loaded();
            if (at === null) return;
            event.currentTarget.currentTime = at.time;
            event.currentTarget.playbackRate = at.rate;
            if (!at.running) event.currentTarget.pause();
          }}
        />
      )}
    </Viewer>
  );
}
