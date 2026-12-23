/**
 * Lo que la app le pone delante a una pagina que se ve formateada (§6.4.2).
 *
 * La pagina corre encerrada, sin el origen de la app: ahi `localStorage` lanza,
 * un enlace no lleva a ningun lado y nadie se entera de lo que el navegador
 * freno. Este guion corre antes que todo lo de la pagina, y hace cuatro cosas:
 *
 *  - **Que arranque**: un `localStorage`, un `sessionStorage` y unas cookies que
 *    viven en la memoria de la pagina y se van con ella. Lo que un marco cerrado
 *    no tiene (`serviceWorker`, `caches`) se esconde, para que preguntar si esta
 *    no la rompa.
 *  - **Los enlaces**: uno a otra pagina se lo pide a la app, que la abre en otra
 *    pestana de Archivos; uno de Internet no abre nada y se avisa.
 *  - **Lo que falta**: cada cosa que el navegador freno, una vez.
 *  - **La altura**: dice donde quedo, y vuelve ahi cuando la app se lo pide.
 *
 * **No es una guarda.** Es codigo adentro de la pagina, y ella puede
 * deshacerlo: lo que la encierra son las cabeceras (`html-view.ts`), el marco y
 * la regla de la interfaz. Por eso la app lee con desconfianza todo lo que
 * llega de aca (`parsePageMessage`).
 *
 * Va escrito como texto, y no como una funcion pasada a texto: `tsx` y esbuild
 * le agregan llamadas a ayudantes que en la pagina no existen.
 */

/** Cuantas cosas frenadas se cuentan de una pagina: una que pide sin parar no llena la app. */
const MAX_REPORTS = 200;

const SCRIPT = String.raw`
(function () {
  var parent = window.parent;
  var post = parent.postMessage.bind(parent);
  function tell(message) { post(message, '*'); }
  tell({ awb: 'ready' });

  function memory() {
    var items = new Map();
    var methods = {
      getItem: function (key) { key = String(key); return items.has(key) ? items.get(key) : null; },
      setItem: function (key, value) { items.set(String(key), String(value)); },
      removeItem: function (key) { items.delete(String(key)); },
      clear: function () { items.clear(); },
      key: function (index) { var keys = Array.from(items.keys()); return index in keys ? keys[index] : null; }
    };
    return new Proxy(methods, {
      get: function (target, name) {
        if (name === 'length') return items.size;
        if (name in target) return target[name];
        return items.has(name) ? items.get(name) : undefined;
      },
      set: function (target, name, value) { items.set(String(name), String(value)); return true; },
      has: function (target, name) { return name in target || items.has(name); },
      deleteProperty: function (target, name) { items.delete(name); return true; },
      ownKeys: function () { return Array.from(items.keys()); },
      getOwnPropertyDescriptor: function (target, name) {
        return items.has(name) ? { value: items.get(name), writable: true, enumerable: true, configurable: true } : undefined;
      }
    });
  }
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    Object.defineProperty(window, name, { value: memory(), configurable: true });
  });

  var cookies = new Map();
  Object.defineProperty(document, 'cookie', {
    configurable: true,
    get: function () { return Array.from(cookies, function (pair) { return pair[0] + '=' + pair[1]; }).join('; '); },
    set: function (line) {
      line = String(line);
      var pair = line.split(';')[0];
      var equals = pair.indexOf('=');
      var name = (equals === -1 ? '' : pair.slice(0, equals)).trim();
      var age = /;\s*max-age\s*=\s*(-?\d+)/i.exec(line);
      var expires = /;\s*expires\s*=\s*([^;]+)/i.exec(line);
      if (age ? Number(age[1]) <= 0 : expires && Date.parse(expires[1]) < Date.now()) cookies.delete(name);
      else cookies.set(name, pair.slice(equals + 1).trim());
    }
  });

  try { delete Navigator.prototype.serviceWorker; } catch (error) {}
  try { delete window.caches; } catch (error) {}

  var told = new Set();
  function blocked(uri, directive) {
    uri = String(uri).slice(0, 300);
    if (directive !== 'link' && directive !== 'form-action') {
      var key = directive + ' ' + uri;
      if (told.has(key) || told.size >= MAX_REPORTS) return;
      told.add(key);
    }
    tell({ awb: 'blocked', uri: uri, directive: directive });
  }
  window.addEventListener('securitypolicyviolation', function (event) {
    blocked(event.blockedURI, String(event.effectiveDirective));
  }, true);

  function isThisPage(name) {
    try { name = decodeURIComponent(name.split('?')[0]); } catch (error) { return false; }
    return name.replace(/^\.\//, '') === PAGE_NAME;
  }
  function go(href) {
    if (/^[\\/]{2}/.test(href)) href = 'https:' + href.replace(/\\/g, '/');
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) { blocked(href, 'link'); return; }
    var hash = href.indexOf('#');
    if (hash > 0 && isThisPage(href.slice(0, hash))) { window.location.hash = href.slice(hash); return; }
    tell({ awb: 'open', href: href });
  }
  function follow(anchor) {
    if (anchor.hasAttribute('download')) { tell({ awb: 'download' }); return true; }
    var href = (anchor.getAttribute('href') || anchor.getAttribute('xlink:href') || '').trim();
    if (href === '' || href.charAt(0) === '#' || /^(javascript|data|blob|about):/i.test(href)) return false;
    go(href);
    return true;
  }
  window.addEventListener('click', function (event) {
    if (event.defaultPrevented) return;
    var anchor = event.composedPath().find(function (node) { return node.matches && node.matches('a, area'); });
    if (anchor && follow(anchor)) event.preventDefault();
  });
  HTMLAnchorElement.prototype.click = function () {
    if (this.isConnected || !follow(this)) HTMLElement.prototype.click.call(this);
  };
  window.open = function (url) {
    url = url === undefined || url === null ? '' : String(url).trim();
    if (url !== '' && !/^(javascript|data|blob|about):/i.test(url)) go(url);
    return null;
  };

  var moving = false;
  window.addEventListener('scroll', function () {
    if (moving) return;
    moving = true;
    window.requestAnimationFrame(function () {
      moving = false;
      tell({ awb: 'scroll', top: Math.round(window.scrollY) });
    });
  }, { passive: true });
  window.addEventListener('message', function (event) {
    if (event.source !== parent || !event.data || typeof event.data.awbScroll !== 'number') return;
    event.stopImmediatePropagation();
    window.scrollTo(0, event.data.awbScroll);
  });

  document.currentScript.remove();
})();
`;

/**
 * El guion, en una sola linea y con el nombre de la pagina: un enlace a
 * `index.html#contacto` dentro de `index.html` baja en la misma pagina.
 */
export function pagePrelude(fileName: string): string {
  // Un nombre de archivo no puede cerrar la etiqueta: el `<` va escapado.
  const name = JSON.stringify(fileName).replace(/</g, '\\u003c');
  const code = SCRIPT.replace('PAGE_NAME', () => name)
    .replace('MAX_REPORTS', String(MAX_REPORTS))
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(' ');
  return `<script>${code}</script>`;
}
