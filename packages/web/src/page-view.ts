/**
 * Ver formateada una pagina web de Archivos: las decisiones (§6.4.2). Puro.
 *
 * La pagina corre encerrada en un marco (`PagePreview`), y de ella llegan dos
 * cosas: lo que dice el guion que la app le pone delante (`html-view-prelude.ts`)
 * y lo que el navegador le cuenta a la app cuando no la deja irse. **Ninguna de
 * las dos es de confianza**: la pagina puede mandar lo que quiera. Aca se lee
 * cada mensaje por su forma, y lo peor que puede hacer uno inventado es escribir
 * un nombre en el aviso de esa misma pagina.
 *
 * El aviso es un pedido del usuario: la vista no tiene Internet, y sin decirlo
 * pareceria que la letra o la imagen que falta es un error del diseno, y se
 * pediria corregir algo que esta bien.
 */

import { FILE_PAGE_FOLDER, FILE_PAGE_LEVELS } from '@agent-workbench/shared';
import { resolveDocLink } from './doc-search.js';
import { t, type MessageKey } from './i18n/index.js';

/** Lo que el navegador dice de si mismo (`navigator.userAgentData`). Firefox y Safari no lo tienen. */
export interface BrowserIdentity {
  readonly brands: readonly { readonly brand: string; readonly version: string }[];
  readonly platform: string;
}

/** Los que se midieron. Otro con el mismo motor (Brave, Opera) puede traer la regla apagada. */
const MEASURED_BROWSERS: readonly string[] = ['Google Chrome', 'Microsoft Edge'];
/** Desde cual cierran del todo: la 152 ya lee la cabecera, y deja salir a una direccion escrita a mano. */
const LOCKS_SINCE = 159;

/**
 * Si aca se puede ver formateada una pagina: solo donde el navegador le cierra
 * **toda** salida a Internet. Lo que las reglas de siempre no cierran es WebRTC, y
 * lo cierra una cabecera (`PAGE_HEADERS`) que Firefox y Safari no tienen: medido
 * el 23-12-2026 con una pagina hecha para escaparse, que en Firefox mando 12
 * paquetes, en Chrome 152 mando 48, y en Chrome y Edge 159, ninguno.
 *
 * En Android tampoco: la app del telefono le abre a otra app cualquier enlace que
 * no sea `http`, aunque lo pida un marco (`shouldOverrideUrlLoading`), y por
 * ahi se sale. Cuando la app lo corrija, se puede sumar.
 */
export function locksPages(browser: BrowserIdentity | undefined): boolean {
  if (browser === undefined || browser.platform === 'Android') return false;
  const measured = browser.brands.find(({ brand }) => MEASURED_BROWSERS.includes(brand));
  return measured !== undefined && Number.parseInt(measured.version, 10) >= LOCKS_SINCE;
}

/** Lo que trae al principio una pagina, y no un pedazo de plantilla (`<div>{{ nombre }}</div>`). */
const PAGE_START = /^(?:\s|\uFEFF|<!--[\s\S]*?-->|<\?xml[\s\S]*?\?>)*<(?:!doctype\s+html|html|head|body|meta|title|link|style|base|script)\b/i;

/** La entrada de un proyecto que hay que compilar: el navegador no entiende TypeScript, y se veria en blanco. */
const APP_ENTRY = /<script\b[^>]*?\ssrc\s*=\s*["']?[^"'>\s]+\.(?:tsx?|mts|jsx|vue|svelte)(?=[?#"'\s>])/i;

/** Si un HTML se abre formateado. Es solo el principio: el conmutador esta siempre. */
export function opensFormatted(text: string): boolean {
  return PAGE_START.test(text) && !APP_ENTRY.test(text);
}

// ---------------------------------------------------------------------------
// Si la pagina sigue ahi
// ---------------------------------------------------------------------------

/**
 *  - `loading`: se pidio. `ready`: su guion arranco. `shown`: termino de cargar.
 *  - `early`: cargo algo y todavia no se sabe que. Si el guion no llega, no era
 *    la pagina: el pase vencio, o el servidor ya no esta.
 *  - `gone`: despues de mostrarse cargo otra cosa que no avisa. Es la pagina de
 *    error que deja el navegador cuando no la dejan irse, o al recargarse sola.
 *
 * Los dos avisos vienen por caminos distintos y pueden llegar cruzados.
 */
export type PagePhase = 'loading' | 'ready' | 'early' | 'shown' | 'gone';

export function nextPagePhase(phase: PagePhase, event: 'ready' | 'load'): PagePhase {
  if (event === 'ready') return phase === 'early' || phase === 'gone' ? 'shown' : 'ready';
  if (phase === 'ready') return 'shown';
  return phase === 'loading' || phase === 'early' ? 'early' : 'gone';
}

// ---------------------------------------------------------------------------
// Lo que manda la pagina
// ---------------------------------------------------------------------------

export type PageMessage =
  | { awb: 'ready' }
  | { awb: 'open'; href: string }
  | { awb: 'blocked'; uri: string; directive: string }
  | { awb: 'download' }
  | { awb: 'scroll'; top: number };

const MAX_TEXT = 2_048;

function shortText(value: unknown): string | null {
  return typeof value === 'string' && value.length <= MAX_TEXT ? value : null;
}

export function parsePageMessage(data: unknown): PageMessage | null {
  if (typeof data !== 'object' || data === null) return null;
  const { awb, href, uri, directive, top } = data as Record<string, unknown>;
  switch (awb) {
    case 'ready':
    case 'download':
      return { awb };
    case 'open': {
      const target = shortText(href);
      return target === null ? null : { awb, href: target };
    }
    case 'blocked': {
      const address = shortText(uri);
      const rule = shortText(directive);
      return address === null || rule === null ? null : { awb, uri: address, directive: rule };
    }
    case 'scroll':
      return typeof top === 'number' && Number.isFinite(top) && top >= 0 ? { awb, top } : null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Lo que falta, y como se dice
// ---------------------------------------------------------------------------

export type MissingKind = 'font' | 'style' | 'script' | 'image' | 'media' | 'data' | 'frame' | 'link';

const KIND_LABELS: Readonly<Record<MissingKind, MessageKey>> = {
  font: 'docs.page.kind.font',
  style: 'docs.page.kind.style',
  script: 'docs.page.kind.script',
  image: 'docs.page.kind.image',
  media: 'docs.page.kind.media',
  data: 'docs.page.kind.data',
  frame: 'docs.page.kind.frame',
  link: 'docs.page.kind.link',
};

/** Lo que esta vista no hace: bajar un archivo, o abrir otra cosa que un sitio (un correo, otro programa). */
export type Refusal = 'download' | 'open';

const REFUSAL_LABELS: Readonly<Record<Refusal, MessageKey>> = {
  download: 'docs.page.noDownloads',
  open: 'docs.page.cannotOpen',
};

/** Lo que se junto de una pagina desde que se dibujo. */
export interface PageReport {
  /** De Internet: que es y de que sitios, en el orden en que aparecio. */
  internet: Readonly<Partial<Record<MissingKind, readonly string[]>>>;
  /** Archivos de la propia pagina que no entraron, como los nombra ella. */
  own: readonly string[];
  /** Lo que pidio y esta vista no hace. Lo ultimo, al final. */
  refused: readonly Refusal[];
}

export const EMPTY_REPORT: PageReport = { internet: {}, own: [], refused: [] };

/** Cuantos se recuerdan de cada lista, y cuantos se escriben. */
const MAX_KEPT = 50;
const MAX_SHOWN = 3;

/** El sitio de donde viene un CSS que solo trae letras: para quien mira, falta la letra y no el estilo. */
const FONT_HOST = /^fonts?[.-]|(?:^|\.)typekit\.net$/i;

/** Que es lo que falta, por la regla que lo freno. null: no se ve en la pagina. */
function missingKind(directive: string, host: string): MissingKind | null {
  if (directive === 'link') return 'link';
  if (directive === 'font-src' || (directive.startsWith('style-src') && FONT_HOST.test(host))) return 'font';
  if (directive.startsWith('style-src')) return 'style';
  if (directive.startsWith('script-src') || directive === 'worker-src') return 'script';
  if (directive === 'img-src') return 'image';
  if (directive === 'media-src') return 'media';
  if (directive === 'connect-src' || directive === 'form-action') return 'data';
  if (directive === 'frame-src' || directive === 'child-src' || directive === 'object-src') return 'frame';
  return null;
}

function withItem(list: readonly string[], item: string): readonly string[] {
  return list.includes(item) || list.length >= MAX_KEPT ? list : [...list, item];
}

/** Un archivo de la pagina que no entro. Devuelve el mismo aviso si ya estaba. */
export function addOwn(report: PageReport, name: string): PageReport {
  const own = withItem(report.own, name);
  return own === report.own ? report : { ...report, own };
}

/** Algo que pidio y esta vista no hace. Devuelve el mismo aviso si es lo ultimo que se dijo. */
export function addRefused(report: PageReport, what: Refusal): PageReport {
  if (report.refused.at(-1) === what) return report;
  return { ...report, refused: [...report.refused.filter((item) => item !== what), what] };
}

/** La direccion de un sitio, y no de otro programa (`mailto:`) ni de algo que arma la pagina (`data:`). */
export function isSiteAddress(uri: string): boolean {
  return /^https?:/i.test(uri);
}

/**
 * Suma algo que el navegador freno. `appOrigin`: con ese origen es un archivo de
 * la propia pagina. Devuelve el mismo aviso si no hay nada nuevo que decir.
 */
export function addBlocked(report: PageReport, uri: string, directive: string, appOrigin: string): PageReport {
  // Un enlace que no es a un sitio no es algo de Internet, y a la pagina no le falta nada.
  if (directive === 'link' && !isSiteAddress(uri)) return addRefused(report, 'open');
  /*
    De una direccion que no es de un sitio, el navegador da solo el esquema. La de
    un archivo de esta PC es una ruta entera que escribio la pagina (`file:///…`,
    o `D:\fotos\a.png`, donde el esquema es la unidad): no entra, y falta.
  */
  if (/^(?:file\b|[a-z]$)/i.test(uri)) {
    return missingKind(directive, '') === null ? report : addOwn(report, uri.length === 1 ? `${uri.toUpperCase()}:\\` : 'file://');
  }
  let address: URL;
  try {
    address = new URL(uri);
  } catch {
    return report;
  }
  const kind = missingKind(directive, address.hostname);
  if (kind === null) return report;
  if (address.origin === appOrigin) return addOwn(report, writtenAddress(address.pathname) ?? address.pathname);
  const known = report.internet[kind] ?? [];
  const hosts = withItem(known, address.host === '' ? address.protocol : address.host);
  return hosts === known ? report : { ...report, internet: { ...report.internet, [kind]: hosts } };
}

/** El aviso de la linea, o null: no falta nada. */
export function reportTitle(report: PageReport): string | null {
  if (Object.keys(report.internet).length > 0) return t('docs.page.usesInternet');
  if (report.own.length > 0) return t('docs.page.missingFiles');
  const last = report.refused.at(-1);
  return last === undefined ? null : t(REFUSAL_LABELS[last]);
}

function shortList(items: readonly string[]): string {
  const rest = items.length - MAX_SHOWN;
  return `${items.slice(0, MAX_SHOWN).join(', ')}${rest > 0 ? ` +${rest}` : ''}`;
}

/**
 * De que se trata, renglon por renglon: es lo que se ve al pasar el mouse, o al
 * tocar el aviso. `systemApp`: esta ventana puede abrirla con la app del sistema.
 *
 * Que "no es un error del diseno" se dice de lo de Internet, y no de un archivo
 * de la pagina: ese puede faltar de verdad.
 */
export function reportLines(report: PageReport, systemApp: boolean): string[] {
  const lines: string[] = [];
  const internet = Object.entries(report.internet) as [MissingKind, readonly string[]][];
  if (internet.length > 0) {
    lines.push(t('docs.page.fromInternet'));
    for (const [kind, hosts] of internet) lines.push(t('docs.page.item', { kind: t(KIND_LABELS[kind]), from: shortList(hosts) }));
    lines.push(t('docs.page.notAnError'));
  }
  if (report.own.length > 0) {
    lines.push(t('docs.page.notLoaded'));
    lines.push(`• ${shortList(report.own)}`);
  }
  if (systemApp && internet.length > 0) lines.push(t('docs.page.complete'));
  else if (systemApp && report.own.length > 0) lines.push(t('docs.page.maybeComplete'));
  // Si es una sola cosa y no falta nada mas, ya la dice el titulo.
  if (lines.length > 0 || report.refused.length > 1) lines.push(...report.refused.map((what) => t(REFUSAL_LABELS[what])));
  if (systemApp && report.refused.length > 0) lines.push(t('docs.page.elsewhere'));
  return lines;
}

// ---------------------------------------------------------------------------
// Adonde lleva
// ---------------------------------------------------------------------------

/**
 * Un enlace de la pagina, como ruta de un archivo del proyecto. Uno a una
 * carpeta es su `index.html`, y uno que solo cambia la consulta (`?pagina=2`) es
 * ella misma. null: no es de este proyecto, o empieza con `/` y el servidor no
 * encontro que archivo es (`html-view.ts` ya escribio los otros).
 */
export function pageLinkTarget(docKey: string, href: string): string | null {
  const bare = href.split(/[?#]/)[0] ?? '';
  if (bare === '') return docKey;
  const written = /(?:^|\/)\.{1,2}$/.test(bare) ? `${bare}/` : bare;
  return resolveDocLink(docKey, written.endsWith('/') ? `${written}index.html` : written);
}

const PAGE_ROOT = FILE_PAGE_FOLDER.slice(0, -2 * FILE_PAGE_LEVELS);

/**
 * Lo que habia escrito la pagina en una direccion que ya resolvio el navegador:
 * cada `~` que falta es una carpeta que subio (`FILE_PAGE_FOLDER`). null si no es
 * de esta pagina.
 */
function writtenAddress(pathname: string): string | null {
  if (!pathname.startsWith(PAGE_ROOT)) return null;
  const segments = pathname.slice(PAGE_ROOT.length).split('/');
  let levels = 0;
  while (levels < FILE_PAGE_LEVELS && segments[levels] === '~') levels += 1;
  try {
    return `${'../'.repeat(FILE_PAGE_LEVELS - levels)}${decodeURIComponent(segments.slice(levels).join('/'))}`;
  } catch {
    return null;
  }
}

/** Adonde quiso irse el marco, como archivo del proyecto. null si era a otro lado. */
export function pageAddressTarget(docKey: string, url: string, appOrigin: string): string | null {
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    return null;
  }
  const written = address.origin === appOrigin ? writtenAddress(address.pathname) : null;
  // Ya viene leida: se vuelve a escribir para que `%` y `#` en un nombre no se lean dos veces.
  return written === null ? null : pageLinkTarget(docKey, written.split('/').map(encodeURIComponent).join('/'));
}
