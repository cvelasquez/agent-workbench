/**
 * Una pagina web de Archivos, formateada, y su linea de abajo (§6.4.2).
 *
 *  - **Corre encerrada**: el marco no tiene el origen de la app, asi que no ve su
 *    pagina, sus preferencias ni su credencial. Lo repite la cabecera con que
 *    llega (`html-view.ts` del servidor), y la interfaz no deja que el marco se
 *    vaya a otra direccion. Solo se dibuja en un navegador que ademas le cierra
 *    toda salida a Internet (`pageViewAvailable`).
 *  - **Se arma con lo que hay en el disco al dibujarla**, asi que al mostrarla se
 *    vuelve a leer: sin eso, el aviso de "cambio en el disco" salia encima de la
 *    version nueva. Despues, cada contenido que llega (⟳, "Ver la version nueva")
 *    la dibuja otra vez, a la altura donde estaba.
 *  - **Un enlace a otra pagina del proyecto** abre otra pestana de Archivos, si
 *    se lo toco: la pagina sola no abre nada. Una que se va sola a otra direccion
 *    se reemplaza por una linea que dice adonde, con el boton para abrirla.
 *  - **La linea de abajo esta siempre** (pedido del usuario): la vista no tiene
 *    Internet y no guarda nada. Si a la pagina le falta algo, la linea lo avisa,
 *    y al pasar el mouse o tocarla dice que y de donde.
 *  - **Una pagina que se cuelga no cuelga la app**: el navegador la corre en otro
 *    proceso, porque el marco esta encerrado. Pero es uno solo para todas, y la
 *    que se abre enseguida no arranca hasta que lo suelta: se la saca, se dice y
 *    se intenta otra vez.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from './i18n/index.js';
import {
  addBlocked,
  addOwn,
  addRefused,
  EMPTY_REPORT,
  isSiteAddress,
  locksPages,
  nextPagePhase,
  pageAddressTarget,
  pageLinkTarget,
  parsePageMessage,
  reportLines,
  reportTitle,
  type BrowserIdentity,
  type PagePhase,
  type PageReport,
} from './page-view.js';
import type { DocMedia, LoadedDoc } from './useDocuments.js';

/** Si en este rato no arranco ni cargo nada, el proceso esta tomado por una que se colgo. */
const START_LIMIT_MS = 5_000;
/** Cuanto se la deja afuera. Medido: Chrome y Edge sueltan a la colgada 10,1 s despues de sacarla. */
const RELEASE_WAIT_MS = 6_000;
/** Cuanto se espera al guion de la pagina despues de que cargo algo: si no llega, no era ella. */
const START_WAIT_MS = 1_500;
/** Lo mismo cuando ya se mostraba: el aviso de que se recargo puede llegar un poco despues. */
const GONE_WAIT_MS = 250;
/** Una que se recarga se dibuja otra vez. Si dura menos que esto, tantas veces seguidas: no pararia nunca. */
const QUICK_RELOAD_MS = 2_000;
const MAX_QUICK_RELOADS = 2;

/** Si esta ventana puede mostrar formateada una pagina web: `locksPages`. */
export function pageViewAvailable(): boolean {
  // TypeScript todavia no conoce `userAgentData`.
  return locksPages((navigator as Navigator & { userAgentData?: BrowserIdentity }).userAgentData);
}

interface PagePreviewProps {
  docKey: string;
  name: string;
  /** El contenido que llego: con cada uno nuevo la pagina se pide otra vez. */
  loaded: LoadedDoc;
  /** Ya estaba leido cuando se la mostro: puede ser de hace rato. */
  stale: boolean;
  /** Hay uno en camino: se espera a que llegue. */
  loading: boolean;
  /** El ultimo no llego: el archivo ya no esta, o no se pudo leer. */
  failed: boolean;
  /** La direccion con pase que llego, de ahora o de antes. */
  entry: DocMedia | undefined;
  onReload: () => void;
  onRequest: () => void;
  onOpenLink?: (path: string) => void;
  onOpenWithSystem: (() => void) | null;
  initialScroll: number | undefined;
  onScrollChange: (top: number) => void;
}

export function PagePreview({
  loaded,
  stale,
  loading,
  failed,
  entry,
  onReload,
  onRequest,
  onOpenWithSystem,
  ...frame
}: PagePreviewProps): JSX.Element {
  // Una direccion de antes de mostrarla es de otra vez: puede haber vencido, o ser de lo que habia.
  const [since] = useState(() => Date.now());
  const [report, setReport] = useState<PageReport>(EMPTY_REPORT);
  const requestRef = useRef(onRequest);
  requestRef.current = onRequest;

  const quickReloads = useRef(0);
  // Una relectura que fallo no cambia nada: sigue la pagina que se veia.
  const ready = !loading && !failed;
  useEffect(() => {
    if (!ready) return;
    if (stale) {
      onReload();
      return;
    }
    setReport(EMPTY_REPORT);
    quickReloads.current = 0;
    requestRef.current();
  }, [loaded, ready]);

  // Dibujarla otra vez es pedir otra direccion: la que hay pudo vencer. false: ya se intento demasiado.
  const redraw = useCallback((shownFor: number): boolean => {
    quickReloads.current = shownFor < QUICK_RELOAD_MS ? quickReloads.current + 1 : 0;
    if (quickReloads.current > MAX_QUICK_RELOADS) return false;
    requestRef.current();
    return true;
  }, []);
  const shown = entry !== undefined && entry.receivedAt >= since ? entry : undefined;

  return (
    <div className="doc-page">
      {shown === undefined ? (
        <p className="panel-note doc-page-body">{failed ? t('docs.failed') : t('docs.media.loading')}</p>
      ) : shown.url === null ? (
        <p className="panel-note doc-page-body">{t('docs.failed')}</p>
      ) : (
        <PageFrame key={shown.url} url={shown.url} redraw={redraw} onReport={setReport} {...frame} />
      )}
      <PageLine report={report} onOpenWithSystem={onOpenWithSystem} />
    </div>
  );
}

/**
 * Lo que se ve en lugar de la pagina:
 *  - `left`: se fue sola. A un archivo del proyecto (`path`), que se puede
 *    abrir; a un sitio de afuera; o a otro programa, y ahi `target` es null.
 *  - `waiting`: no arranco, y se intenta otra vez en un rato.
 *  - `failed`: no se pudo.
 */
type Instead = { kind: 'left'; target: string | null; path: string | null } | { kind: 'waiting' } | { kind: 'failed' };

function insteadText(instead: Instead): string {
  if (instead.kind === 'waiting') return t('docs.page.notStarting');
  if (instead.kind === 'failed') return t('docs.failed');
  return instead.target === null ? t('docs.page.cannotOpen') : t('docs.page.leadsTo', { target: instead.target });
}

/** Una pagina, dibujada una vez: cada direccion nueva es otra. */
function PageFrame({
  docKey,
  name,
  url,
  redraw,
  onReport,
  onOpenLink,
  initialScroll,
  onScrollChange,
}: Pick<PagePreviewProps, 'docKey' | 'name' | 'onOpenLink' | 'initialScroll' | 'onScrollChange'> & {
  url: string;
  redraw: (shownFor: number) => boolean;
  onReport: (change: (report: PageReport) => PageReport) => void;
}): JSX.Element {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [instead, setInstead] = useState<Instead | null>(null);
  // La altura de cuando se dibuja: la que se va guardando es la de esta misma pagina.
  const [scroll] = useState(initialScroll);
  const [dark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const latest = useRef({ onOpenLink, onScrollChange });
  latest.current = { onOpenLink, onScrollChange };
  const onLoadRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const drawnAt = Date.now();
    let phase: PagePhase = 'loading';
    let settle = window.setTimeout(() => setInstead({ kind: 'waiting' }), START_LIMIT_MS);

    /**
     * El usuario acaba de tocar algo adentro de la pagina. Con el foco no
     * alcanza, y con la actividad de la ventana tampoco: la da el clic en el
     * arbol que abrio el documento.
     */
    const userActed = (): boolean => document.activeElement === frameRef.current && navigator.userActivation.isActive;

    const step = (event: 'ready' | 'load'): void => {
      phase = nextPagePhase(phase, event);
      window.clearTimeout(settle);
      if (phase === 'shown' && scroll !== undefined && scroll > 0) {
        frameRef.current?.contentWindow?.postMessage({ awbScroll: scroll }, '*');
      }
      if (phase === 'early') settle = window.setTimeout(() => setInstead({ kind: 'failed' }), START_WAIT_MS);
      if (phase === 'gone') {
        const shownFor = Date.now() - drawnAt;
        settle = window.setTimeout(() => {
          if (!redraw(shownFor)) setInstead({ kind: 'failed' });
        }, GONE_WAIT_MS);
      }
    };
    onLoadRef.current = () => step('load');

    const onMessage = (event: MessageEvent): void => {
      if (event.source !== frameRef.current?.contentWindow || event.origin !== 'null') return;
      const message = parsePageMessage(event.data);
      if (message === null) return;
      if (message.awb === 'ready') step('ready');
      if (message.awb === 'scroll') latest.current.onScrollChange(message.top);
      if (message.awb === 'download') onReport((report) => addRefused(report, 'download'));
      if (message.awb === 'open') {
        const target = pageLinkTarget(docKey, message.href);
        if (target === null) onReport((report) => addOwn(report, message.href));
        else if (userActed()) latest.current.onOpenLink?.(target);
      }
      if (message.awb === 'blocked') {
        // Un formulario que lleva a otra pagina del proyecto es como un enlace.
        const target = message.directive === 'form-action' ? pageAddressTarget(docKey, message.uri, window.location.origin) : null;
        if (target === null) onReport((report) => addBlocked(report, message.uri, message.directive, window.location.origin));
        else if (userActed()) latest.current.onOpenLink?.(target);
      }
    };

    /*
      La pagina quiso irse a otra direccion y la interfaz no la dejo
      (`interfacePolicy`): el navegador deja su pagina de error en el marco, y se
      lo cuenta a la app. La direccion llega entera si es de la app, solo el sitio
      si es de afuera, y vacia si no es de un sitio (`mailto:`, `data:`).
    */
    const onViolation = (event: SecurityPolicyViolationEvent): void => {
      if (event.effectiveDirective !== 'frame-src') return;
      const path = pageAddressTarget(docKey, event.blockedURI, window.location.origin);
      if (path !== null && userActed()) latest.current.onOpenLink?.(path);
      else if (userActed()) onReport((report) => addBlocked(report, event.blockedURI, 'link', window.location.origin));
      else setInstead({ kind: 'left', target: path ?? (isSiteAddress(event.blockedURI) ? event.blockedURI : null), path });
    };

    window.addEventListener('message', onMessage);
    document.addEventListener('securitypolicyviolation', onViolation);
    return () => {
      window.removeEventListener('message', onMessage);
      document.removeEventListener('securitypolicyviolation', onViolation);
      window.clearTimeout(settle);
    };
  }, [docKey, onReport, redraw, scroll]);

  useEffect(() => {
    if (instead?.kind !== 'waiting') return;
    const timer = window.setTimeout(() => {
      if (!redraw(0)) setInstead({ kind: 'failed' });
    }, RELEASE_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [instead, redraw]);

  if (instead !== null) {
    const path = instead.kind === 'left' ? instead.path : null;
    return (
      <div className="preview-fallback doc-page-body">
        <p className="panel-note">{insteadText(instead)}</p>
        {path !== null && (
          <button className="primary-button primary-button-small preview-open" onClick={() => onOpenLink?.(path)}>
            {t('docs.page.openTarget', { name: path.split('/').pop() ?? path })}
          </button>
        )}
      </div>
    );
  }
  return (
    <iframe
      ref={frameRef}
      className="doc-page-frame"
      src={url}
      title={name}
      // Sin `allow-same-origin`, nunca: con el, la pagina seria la app (`PAGE_HEADERS`).
      sandbox="allow-scripts allow-forms allow-modals"
      allow="clipboard-write; fullscreen"
      referrerPolicy="no-referrer"
      // El tema del sistema, como abierta con su app, y no el de esta interfaz.
      style={{ colorScheme: dark ? 'dark' : 'light' }}
      onLoad={() => onLoadRef.current()}
    />
  );
}

/**
 * La linea de abajo, siempre a la vista. Formateada (con `report`), dice que la
 * vista no tiene Internet, o que le falta algo. En Codigo queda solo el boton,
 * porque ahi Editar si guarda; y donde no se puede ver formateada, tambien donde
 * si. `onOpenWithSystem` es null en una ventana remota.
 */
export function PageLine({ report, onOpenWithSystem }: { report?: PageReport; onOpenWithSystem: (() => void) | null }): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const codeOnly = report === undefined && !pageViewAvailable();
  if (report === undefined && !codeOnly && onOpenWithSystem === null) return null;
  const title = report === undefined ? null : reportTitle(report);
  const lines = report === undefined || title === null ? [] : reportLines(report, onOpenWithSystem !== null);
  const expanded = open && lines.length > 0;

  return (
    <div className="doc-page-line">
      {expanded && (
        <div className="doc-page-detail">
          {lines.map((line, index) => (
            <p key={index}>{line}</p>
          ))}
        </div>
      )}
      <div className="doc-page-bar">
        {title !== null ? (
          <button className="doc-page-warning" title={lines.join('\n')} aria-expanded={expanded} onClick={() => setOpen(!open)}>
            ⚠ {title}
          </button>
        ) : (
          (report !== undefined || codeOnly) && (
            <span className="doc-page-offline">{codeOnly ? t('docs.page.codeOnly') : t('docs.page.offline')}</span>
          )
        )}
        {onOpenWithSystem !== null && (
          <button className="primary-button primary-button-small doc-page-open" onClick={onOpenWithSystem}>
            {t('files.menu.openWithSystem')}
          </button>
        )}
      </div>
    </div>
  );
}
