/**
 * Las piezas de la previsualizacion de un archivo, de solo lectura.
 *
 * Desde el Hito 40 las arma `DocumentViewer`, que es el visor unico de Archivos
 * y Planes (§6.31): aca quedan el cuerpo de codigo y los botones de respaldo.
 *
 * Dos cosas que valen la pena tener presentes:
 *
 *  - **El resaltador se carga cuando se abre el primer archivo, no antes.**
 *    highlight.js con sus 25 gramaticas pesa mas que el resto de la interfaz
 *    junta, y lo primero que tiene que aparecer en esta app es la terminal.
 *    Con el `import()` dinamico queda en un fragmento aparte que solo baja
 *    quien abre un archivo.
 *  - **Lo que entra a `dangerouslySetInnerHTML` sale siempre de highlight.js**,
 *    que escapa el texto. Si no hay gramatica, `highlightCode` devuelve null y
 *    el texto se renderiza como texto. Cualquier cambio en este archivo tiene
 *    que conservar esa propiedad.
 *
 * Los numeros de linea van en una columna aparte y el codigo **no** se parte en
 * lineas: partirlo romperia los bloques que highlight.js abre en una linea y
 * cierra en otra (un comentario de varias lineas, por ejemplo). La columna se
 * alinea porque las dos usan la misma `line-height` y el codigo no envuelve.
 * Y la columna no entra en la busqueda del documento (`data-search-skip`):
 * buscar "1" no tiene que encontrar los numeros de linea.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { FileMedia } from '@agent-workbench/shared';
import { newTabClickKey } from './doc-search.js';
import { formatBytes } from './i18n/format.js';
import { t } from './i18n/index.js';
import { ImageViewer } from './ImageViewer.js';
import type { DocMedia } from './useDocuments.js';
import { readStored, writeStored } from './window-prefs.js';

/** Ya se cerro la linea de Ctrl+clic bajo el PDF (13-12-2026): no vuelve en este equipo. */
const PDF_LINK_HINT_KEY = 'agent-workbench.pdf-link-hint-dismissed';

/** El codigo con sus numeros de linea, resaltado si hay gramatica. */
export function CodePreview({ text, language }: { text: string; language: string | null }): JSX.Element {
  const [html, setHtml] = useState<string | null>(null);

  useEffect(() => {
    if (language === null) {
      setHtml(null);
      return;
    }

    let cancelled = false;
    void import('./highlight.js')
      .then(({ highlightCode }) => {
        if (cancelled) return;
        setHtml(highlightCode(text, language));
      })
      .catch(() => {
        // Sin resaltador se muestra el texto plano. No es un error que valga
        // la pena mostrarle al usuario.
        if (!cancelled) setHtml(null);
      });

    return () => {
      cancelled = true;
      setHtml(null);
    };
  }, [text, language]);

  const lineCount = useMemo(() => text.split('\n').length, [text]);

  return (
    <div className="preview">
      <div className="preview-gutter" aria-hidden="true" data-search-skip="">
        {Array.from({ length: lineCount }, (_, index) => (
          <span key={index}>{index + 1}</span>
        ))}
      </div>
      {html !== null ? (
        <pre className="preview-code hljs" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre className="preview-code">{text}</pre>
      )}
    </div>
  );
}

interface PreviewActionsProps {
  /**
   * Pone la ruta del archivo en el cuadro de escritura, entre comillas, igual
   * que el boton de su fila en el arbol (§6.4). Nacio en el hito 38 como
   * "Insertar como @ruta", que escribia en la terminal y no en el cuadro; el
   * usuario lo pidio como el del arbol el 05-10-2026.
   */
  onInsert?: () => void;
  /**
   * Abre el archivo con la app del sistema. Se ofrece donde la vista previa no
   * alcanza —un binario, un archivo cortado—: antes el texto mandaba al menu
   * contextual del arbol, que desde aca ya no se ve. null en una ventana remota
   * (hito 37): abriria el archivo en el escritorio del anfitrion.
   */
  onOpenWithSystem: (() => void) | null;
}

/** Lo que se ofrece donde la vista previa no alcanza: un binario, un archivo cortado. */
export function PreviewActions({ onInsert, onOpenWithSystem }: PreviewActionsProps): JSX.Element {
  /*
    El acuse del boton de la fila, en texto: poner la ruta en el cuadro no
    cambia nada alrededor del boton, y en la vista angosta el cuadro ni se ve.
  */
  const [inserted, setInserted] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  const insert = (): void => {
    onInsert?.();
    setInserted(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setInserted(false), 1_200);
  };

  return (
    <div className="preview-actions">
      {onInsert !== undefined && (
        <button className="primary-button primary-button-small preview-open" onClick={insert}>
          {inserted ? t('files.pathInserted') : t('files.preview.insertPath')}
        </button>
      )}
      {onOpenWithSystem !== null && (
        <button className="primary-button primary-button-small preview-open" onClick={onOpenWithSystem}>
          {t('files.menu.openWithSystem')}
        </button>
      )}
    </div>
  );
}

/**
 * El navegador muestra un PDF en un marco (Hito 65, D2): `pdfViewerEnabled`
 * lo dice en Chrome, Edge y Firefox de la PC. Sin el, el PDF sigue con "No se
 * muestra" y "Abrir con la app del sistema", como antes.
 */
export function pdfViewerAvailable(): boolean {
  return typeof navigator !== 'undefined' && navigator.pdfViewerEnabled === true;
}

/** Cuanto se reusa una direccion ya pedida al volver a mostrar el documento: el pase vence a los 10 minutos de darse. */
export const MEDIA_REUSE_MS = 5 * 60_000;

interface MediaPreviewProps {
  media: FileMedia;
  /** La direccion que llego, de esta version o de otra. */
  entry: DocMedia | undefined;
  version: string | undefined;
  sizeBytes: number;
  name: string;
  /** Pide una direccion nueva al servidor. */
  onRequest: () => void;
  /** Lo que se ofrece si ya no se puede mostrar: los botones de siempre. */
  fallback: ReactNode;
}

/**
 * Una imagen o un PDF de Archivos (Hito 65, §6.4), por una direccion con pase.
 *
 *  - **La direccion se pide al mostrarlo**, salvo una de esta version que
 *    llego hace menos de 5 minutos: el pase vence a los 10 de darse. Si la
 *    imagen igual falla, se pide otra una vez.
 *  - **La imagen, ajustada al ancho**, con su tamano en px y KB. Un clic la
 *    abre superpuesta, como las del hilo (§6.10), tambien en el telefono.
 *  - **El PDF, en un marco**, con el visor del propio navegador: paginas, zoom
 *    y busqueda. Solo si el navegador lo tiene (`pdfViewerAvailable`). Un
 *    enlace dentro del PDF pregunta antes de dejar la app (abajo), y la linea
 *    de abajo dice como abrirlo en otra pestana: Ctrl+clic.
 */
export function MediaPreview({ media, entry, version, sizeBytes, name, onRequest, fallback }: MediaPreviewProps): JSX.Element {
  const usable = (candidate: DocMedia | undefined, since: number): boolean =>
    candidate !== undefined && candidate.version === version && candidate.receivedAt >= since;
  // Lo que llego antes de esto no se muestra: al montarse, lo de hace menos de 5 minutos si sirve.
  const [since, setSince] = useState(() =>
    entry !== undefined && entry.version === version && Date.now() - entry.receivedAt < MEDIA_REUSE_MS ? 0 : Date.now(),
  );
  const [retried, setRetried] = useState(false);
  const [dims, setDims] = useState<{ width: number; height: number } | null>(null);
  const [viewing, setViewing] = useState(false);
  const [linkHintVisible, setLinkHintVisible] = useState(() => readStored(PDF_LINK_HINT_KEY, true, (raw) => raw !== 'true'));
  const requestRef = useRef(onRequest);
  requestRef.current = onRequest;
  const shown = usable(entry, since) ? entry : undefined;

  // Al mostrarlo y con cada version: si no hay una direccion que sirva, se pide.
  const wanted = shown === undefined;
  useEffect(() => {
    if (wanted) requestRef.current();
  }, [wanted, version, since]);

  /*
    Un enlace dentro del PDF no navega el marco: el visor del navegador cambia la
    pestana entera, y la app se iria (S2, medido en Chrome el 10-12-2026). Ni un
    `sandbox` en el marco (el visor ya no se dibuja) ni el evento `navigate`
    (esa navegacion no pasa por el) lo frenan: lo que queda es pedir
    confirmacion al salir, y solo con el foco en el PDF, que es donde queda
    despues de tocarlo. Con el foco en la app, F5 no pregunta.
  */
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const guarded = media.kind === 'pdf' && shown !== undefined && shown.url !== null;
  useEffect(() => {
    if (!guarded) return;
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (frameRef.current === null || document.activeElement !== frameRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [guarded]);

  if (shown === undefined) return <p className="panel-note">{t('docs.media.loading')}</p>;
  if (shown.url === null) {
    return (
      <div className="preview-fallback">
        <p className="panel-note">{t('files.preview.binary')}</p>
        {fallback}
      </div>
    );
  }
  const url = shown.url;

  if (media.kind === 'pdf') {
    return (
      <div className="doc-media doc-media-pdf-wrap">
        <iframe ref={frameRef} className="doc-media-pdf" src={url} title={name} />
        {linkHintVisible && (
          <div className="doc-media-info doc-media-hint">
            <span>{t('docs.media.pdfLinkHint', { key: newTabClickKey(navigator.platform) })}</span>
            <button
              className="banner-close"
              onClick={() => {
                setLinkHintVisible(false);
                writeStored(PDF_LINK_HINT_KEY, 'true');
              }}
              title={t('common.gotIt')}
              aria-label={t('common.gotIt')}
            >
              ×
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="panel-scroll doc-media">
      <img
        className="doc-media-image"
        src={url}
        alt={name}
        title={t('thread.image.openTitle')}
        onLoad={(event) => setDims({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        onError={() => {
          // El pase pudo vencer: otro, una sola vez.
          if (retried) return;
          setRetried(true);
          setSince(Date.now());
        }}
        onClick={() => setViewing(true)}
      />
      <p className="doc-media-info">
        {dims === null
          ? formatBytes(sizeBytes)
          : t('docs.media.size', { width: dims.width, height: dims.height, size: formatBytes(sizeBytes) })}
      </p>
      {viewing && <ImageViewer src={url} caption={name} onClose={() => setViewing(false)} />}
    </div>
  );
}
