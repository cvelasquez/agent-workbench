/**
 * Chequeo de ver formateada una pagina web de Archivos (§6.4.2).
 *
 *   npx tsx scripts/check-html-view.mjs
 *
 * Una pagina corre codigo que no es de la app, y todo lo que puede salir mal
 * ahi sale en silencio:
 *
 *  - **Lo que entra**: la pagina viaja en un solo documento con sus CSS, sus
 *    scripts, sus imagenes y sus letras adentro. Lo que se arma mal no da
 *    error, se ve mal.
 *  - **Lo que no entra nunca**: un archivo de afuera del proyecto, de la carpeta
 *    de una CLI, por un enlace, o que no es de una pagina (un `.env`).
 *  - **El encierro**: sin el origen de la app, sin ventanas, sin direcciones de
 *    afuera y sin una sola conexion. Un permiso de mas en una cabecera no se
 *    nota hasta que alguien lo usa.
 *  - **Si cambio**: la version cuenta tambien los archivos de la pagina, tambien
 *    el que faltaba y aparece, y no relee lo que no cambio.
 *  - **Lo que se dice**: que falta y de donde, con el texto que aprobo el
 *    usuario, y nada por lo que no se ve (el icono de la pestana).
 *
 * Lo que solo dice un navegador (que no salga ni una conexion, que la pagina
 * arranque) esta en `docs/herramientas/html-visor/`.
 */

import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const root = await mkdtemp(path.join(os.tmpdir(), 'aw-html-view-'));
const home = path.join(root, 'home');
await mkdir(home, { recursive: true });
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.APPDATA = path.join(root, 'appdata');

const shared = await import('@agent-workbench/shared');
const { cliFolders } = await import('../src/cli-folders.ts');
const { DocVersions } = await import('../src/doc-version.ts');
const { fileVersion, readPreview } = await import('../src/file-browser.ts');
const { HOST_OWNER, MediaPasses, deviceOwner } = await import('../src/media-passes.ts');
const view = await import('../src/html-view.ts');
const { pagePrelude } = await import('../src/html-view-prelude.ts');
const web = await import('../../web/src/page-view.ts');
const { docFreshness } = await import('../../web/src/doc-freshness.ts');
const i18n = await import('../../web/src/i18n/index.ts');
await i18n.setLocale('es');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' - ' + extra : ''}`);
  if (!ok) failures++;
};
const json = (value) => JSON.stringify(value);

const project = path.join(home, 'proyecto');
const cliDir = path.join(home, 'proyecto', '.claude');
const outside = path.join(root, 'afuera');
const put = async (relative, content) => {
  const target = path.join(project, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
  return target;
};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
await mkdir(cliDir, { recursive: true });
await mkdir(outside, { recursive: true });
await writeFile(path.join(cliDir, 'robado.css'), 'body{--secreto:1}');
await writeFile(path.join(outside, 'afuera.css'), 'body{--afuera:1}');
const folders = await cliFolders([cliDir]);
const PAGE_URL = `http://127.0.0.1:4100${shared.FILE_PAGE_PATH}`;
const source = (relativePath) => ({ cwd: project, relativePath, folders });
const assemble = (relativePath, limits) => view.assemblePage(source(relativePath), PAGE_URL, limits);
/** Lo que dice adentro una direccion `data:` en base64. */
const inside = (url) => Buffer.from(url.slice(url.indexOf(';base64,') + 8), 'base64').toString('utf8');
/** La pagina sin lo que la app le pone delante. */
const bodyOf = (document) => document.slice(document.indexOf('</script>') + '</script>'.length);
const attribute = (html, name, nth = 0) => [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, 'g'))][nth]?.[1] ?? null;

try {
  // --- 1. Encontrar las etiquetas --------------------------------------------------------
  {
    const html = [
      '<!-- <img src="comentada.png"> -->',
      '<!--><img src="a.png">',
      '<script>var x = "<img src=\'en-script.png\'>";</script>',
      '<textarea><img src="en-texto.png"></textarea>',
      "<IMG SRC='b.png' alt=\"a > b\">",
      '<img src=c.png hidden>',
      '<style>p{}</style><p>',
    ].join('\n');
    const tags = view.scanTags(html);
    const images = tags.filter((tag) => tag.name === 'img').map((tag) => tag.attributes.find((item) => item.name === 'src')?.value);
    check('1.1 las etiquetas de verdad, con comillas dobles, simples o sin comillas; nada de un comentario, un script o un texto',
      json(images) === json(['a.png', 'b.png', 'c.png']), json(images));
    const style = tags.find((tag) => tag.name === 'style');
    check('1.2 lo de adentro de un <style> se sabe donde esta', style?.raw !== undefined && html.slice(style.raw.start, style.raw.end) === 'p{}');
    const upper = tags.find((tag) => tag.attributes.some((item) => item.value === 'b.png'));
    check('1.3 un > entre comillas no corta la etiqueta, y un atributo sin valor vale vacio',
      upper?.attributes.find((item) => item.name === 'alt')?.value === 'a > b' &&
        tags.find((tag) => tag.attributes.some((item) => item.value === 'c.png'))?.attributes.find((item) => item.name === 'hidden')?.value === '');
    check('1.4 una etiqueta que no se cierra, o un comentario, no cuelgan la lectura',
      view.scanTags('<img src="a.png"').length === 0 && view.scanTags('<p><!-- sin cerrar <b>').length === 1);
    check('1.5 un signo suelto no se lleva lo que sigue', json(view.scanTags('<p =x "y"><img src=a.png>').map((tag) => tag.name)) === json(['p', 'img']));
  }

  // --- 2. De una referencia a un archivo del proyecto ------------------------------------------
  {
    const { refCandidates } = view;
    check('2.1 una relativa cae al lado de quien la escribe, sin la consulta ni el ancla',
      json(refCandidates('sitio/index.html', 'css/a.css?v=3#x')) === json(['sitio/css/a.css']) &&
        json(refCandidates('sitio/css/a.css', '../img/f.png')) === json(['sitio/img/f.png']));
    check('2.2 con %20, \\ y ./ es el mismo archivo',
      json(refCandidates('index.html', './mi%20foto.png')) === json(['mi foto.png']) && json(refCandidates('index.html', 'img\\f.png')) === json(['img/f.png']));
    check('2.3 una que empieza con / se busca desde la carpeta de la pagina hacia la raiz',
      json(refCandidates('a/b/index.html', '/css/x.css')) === json(['a/b/css/x.css', 'a/css/x.css', 'css/x.css']));
    const none = ['https://fuera.example/a.css', '//fuera.example/a.css', 'data:text/css,a', '#ancla', '', '../../../a.css', 'C:/a.css', 'C%3A/a.css', 'a.css:oculto', 'file:///a.css', '%E0%A4%A'];
    check('2.4 una direccion, un ancla, una unidad, un flujo de Windows o algo que sale de la raiz no son un archivo del proyecto',
      none.every((ref) => refCandidates('sitio/index.html', ref).length === 0), json(none.filter((ref) => refCandidates('sitio/index.html', ref).length > 0)));
    const set = 'a.png 1x, b.png 2x,c.png,  data:image/png;base64,AA,BB 3x';
    check('2.5 un srcset, candidato por candidato, tambien con comas adentro de una direccion',
      json(view.srcsetUrls(set).map((item) => set.slice(item.start, item.end))) === json(['a.png', 'b.png', 'c.png', 'data:image/png;base64,AA,BB']));
  }

  // --- 3. La pagina armada ---------------------------------------------------------------------
  await put('sitio/css/estilo.css', '@import "base.css";\n/* url(comentado.png) */\nbody{background:url(../img/fondo.png)}\np{content:"url(texto.png)"}\n@font-face{src:url(\'../letras/l.woff2\')}\nh1{background:url("https://fuera.example/f.png")}\nh2{background:url(no-esta.png)}\n');
  await put('sitio/css/base.css', '@import url("estilo.css");\n.base{color:red}\n');
  await put('sitio/js/app.js', 'window.app = "ñandú";\n');
  await put('sitio/js/modulo.js', "import { x } from './otro.js';\n");
  await put('sitio/js/suelto.mjs', "import 'https://fuera.example/x.js';\n// import { b } from './b.js';\n/* import './c.js' */\nexport const a = 1;\n");
  await put('sitio/js/ayuda.js', "// Con un modulo seria: import { x } from './x.js';\nvar uso = \"import './x.js'\";\n");
  await put('sitio/img/foto.png', PNG);
  await put('sitio/img/fondo.png', PNG);
  await put('sitio/img/dibujo.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await put('sitio/letras/l.woff2', Buffer.from('letra'));
  await put('sitio/clip.mp4', Buffer.from('video'));
  await put('sitio/.env', 'CLAVE=1\n');
  await put('sitio/otra.html', '<!doctype html><p>otra');
  await put('arriba/x.png', PNG);
  await put('sitio/index.html', [
    '<!DOCTYPE html>',
    '<html lang="es"><head><meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src *">',
    '<link rel="icon" href="img/foto.png"><link rel="preconnect" href="https://fonts.gstatic.com">',
    '<link rel="stylesheet" href="css/estilo.css" integrity="sha384-x">',
    '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Baloo+2">',
    '<link rel="preload" as="style" href="css/base.css" onload="this.rel=\'stylesheet\'">',
    '<style>.a{background:url(img/fondo.png)}</style>',
    '<script src="js/app.js" defer></script>',
    '<script type="module" src="js/modulo.js"></script>',
    '<script type="module" src="js/suelto.mjs"></script>',
    '<script src="js/ayuda.js"></script><noscript><img src="img/foto.png"></noscript>',
    '</head><body style="background:url(\'img/fondo.png\')">',
    '<img src="img/foto.png" srcset="img/foto.png 1x, img/no-esta.png 2x">',
    '<img src="/arriba/x.png"><img src="img/no-esta.png"><img src=".env">',
    '<video src="clip.mp4" poster="img/foto.png"></video>',
    '<svg><image href="img/dibujo.svg#capa"/></svg>',
    '<a href="/sitio/otra.html#x">otra</a><a href="/no-esta.html">rota</a><a href="otra.html">relativa</a><a href="/">inicio</a>',
    '<!-- <img src="img/foto.png"> -->',
    '</body></html>',
  ].join('\n'));
  {
    const page = await assemble('sitio/index.html');
    const body = bodyOf(page);
    check('3.1 primero la forma del documento de la pagina, despues lo de la app y despues la pagina entera',
      page.startsWith('<!DOCTYPE html><script>') && body.includes('<html lang="es">') && body.trimEnd().endsWith('</html>'));
    const css = inside(attribute(body, 'href', 0) ?? '');
    check('3.2 el CSS de la pagina entra, con lo suyo adentro: otro CSS, una imagen y una letra',
      attribute(body, 'href', 0)?.startsWith('data:text/css;charset=utf-8;base64,') === true &&
        css.includes('@import url("data:text/css;charset=utf-8;base64,') && css.includes('background:url("data:image/png;base64,') && css.includes('src:url("data:font/woff2;base64,'),
      css.slice(0, 200));
    check('3.3 un comentario o un texto del CSS no se tocan, ni una direccion de Internet',
      css.includes('/* url(comentado.png) */') && css.includes('content:"url(texto.png)"') && css.includes('url("https://fuera.example/f.png")'));
    check('3.4 lo que falta dentro de un CSS queda con la direccion de la app: desde un CSS que viaja adentro el navegador la buscaria al lado de la pagina, y la nombraria mal',
      css.includes(`url("http://127.0.0.1:4100${shared.FILE_PAGE_FOLDER}css/no-esta.png")`), css.slice(-160));
    const imported = inside(/@import url\("([^"]+)"\)/.exec(css)?.[1] ?? '');
    check('3.5 dos CSS que se piden uno al otro no dan vueltas', imported.includes('.base{color:red}') && imported.includes('@import url("data:text/css,")'));
    check('3.6 un script entra con sus letras sanas', inside(attribute(body, 'src', 0) ?? '') === 'window.app = "ñandú";\n' && body.includes('defer'));
    check('3.7 un modulo que pide otro archivo al lado no entra: adentro no lo encontraria, y asi el navegador dice cual falta',
      body.includes('<script type="module" src="js/modulo.js">') && body.includes('<script type="module" src="data:text/javascript;charset=utf-8;base64,'));
    check('3.7b un script que solo habla de eso en un comentario o en un texto entra', !body.includes('js/ayuda.js') && !body.includes('js/suelto.mjs'));
    check('3.8 el icono de la pestana y lo que solo se precarga se van: no se ven, y avisarian que falta algo',
      !body.includes('rel="icon"') && !body.includes('preconnect'));
    check('3.9 un CSS que se precarga y se enciende solo entra como CSS',
      /<link rel="stylesheet" as="style" href="data:text\/css[^"]+">/.test(body) && !body.includes('onload='));
    check('3.10 lo de Internet queda como estaba, para que el navegador lo frene y lo cuente',
      body.includes('href="https://fonts.googleapis.com/css2?family=Baloo+2"'));
    check('3.11 la regla de seguridad de la propia pagina se va (manda la de la app), y la firma de un archivo que cambio tambien',
      !body.includes('Content-Security-Policy') && !body.includes('integrity'));
    check('3.12 las imagenes: src, cada una del srcset, el poster, el <style>, el style="" y la de un SVG con su ancla',
      /<img src="data:image\/png;base64,[^"]+" srcset="data:image\/png;base64,\S+ 1x, img\/no-esta\.png 2x">/.test(body) &&
        /poster="data:image\/png/.test(body) && /\.a\{background:url\("data:image\/png/.test(body) &&
        /style="background:url\(&quot;data:image\/png/.test(body) && /<image href="data:image\/svg\+xml;base64,[^"]+#capa"/.test(body));
    check('3.13 una que empieza con / se encuentra hacia arriba, y un video entra', /<img src="data:image\/png[^"]+"><img src="img\/no-esta\.png">/.test(body) && body.includes('src="data:video/mp4;base64,'));
    check('3.14 lo que falta y lo que no es de una pagina (.env) quedan como estaban', body.includes('<img src="img/no-esta.png">') && body.includes('<img src=".env">'));
    check('3.15 un enlace que empieza con / pasa a relativo si ese archivo esta; el resto de los enlaces no se toca',
      body.includes('<a href="otra.html#x">otra</a>') && body.includes('<a href="/no-esta.html">') && body.includes('<a href="otra.html">relativa</a>') && body.includes('<a href="index.html">inicio</a>'));
    check('3.16 lo de un comentario no se toca', body.includes('<!-- <img src="img/foto.png"> -->'));
  }

  // --- 4. Lo que no entra nunca ----------------------------------------------------------------
  {
    let linked = true;
    try {
      await symlink(outside, path.join(project, 'enlace'), 'junction');
      await symlink(cliDir, path.join(project, 'enlace-cli'), 'junction');
    } catch {
      linked = false;
      console.log('OMITIDO 4.2 por los enlaces: el sistema no dejo crearlos');
    }
    await put('malo.html', '<link rel="stylesheet" href="../../afuera/afuera.css"><link rel="stylesheet" href=".claude/robado.css"><link rel="stylesheet" href="enlace/afuera.css"><link rel="stylesheet" href="enlace-cli/robado.css"><script src=".env"></script>');
    const bad = await assemble('malo.html');
    check('4.1 control: esos archivos existen', readFileSync(path.join(cliDir, 'robado.css'), 'utf8').includes('secreto') && readFileSync(path.join(outside, 'afuera.css'), 'utf8').includes('afuera'));
    check(`4.2 ni de afuera del proyecto, ni de la carpeta de una CLI${linked ? ', ni por un enlace' : ''}: la pagina queda como estaba`, !bodyOf(bad).includes('data:'));
    const refused = async (relativePath) => view.assemblePage(source(relativePath), PAGE_URL).then(() => false, () => true);
    await writeFile(path.join(cliDir, 'pagina.html'), '<p>no');
    await writeFile(path.join(outside, 'pagina.html'), '<p>no');
    check('4.3 la pagina misma pasa por las mismas guardas: afuera, en la carpeta de una CLI, por un enlace, una carpeta o una que no esta',
      (await refused('../../afuera/pagina.html')) && (await refused('.claude/pagina.html')) && (!linked || (await refused('enlace/pagina.html'))) &&
        (await refused('sitio')) && (await refused('no-esta.html')));

    await put('topes/a.png', Buffer.alloc(300, 1));
    await put('topes/b.png', Buffer.alloc(300, 2));
    await put('topes/index.html', '<img src="a.png"><img src="b.png"><img src="a.png">');
    const count = async (limits) => (await assemble('topes/index.html', { ...view.PAGE_LIMITS, ...limits })).split('data:image/png').length - 1;
    check('4.4 control: sin topes chicos entran las tres', (await count({})) === 3);
    check('4.5 un archivo de mas del tope no entra', (await count({ partBytes: 299 })) === 0);
    check('4.6 pasada la cuenta, lo que sigue no entra', (await count({ parts: 2 })) === 2);
    check('4.7 pasado el total, tampoco: la misma imagen dos veces cuenta dos', (await count({ totalChars: 900 })) === 2);
    check('4.8 una pagina de mas del tope no se arma', await view.assemblePage(source('topes/index.html'), PAGE_URL, { ...view.PAGE_LIMITS, pageBytes: 10 }).then(() => false, () => true));
  }

  // --- 5. Las letras de la pagina -------------------------------------------------------------------
  {
    await put('letras/utf8.html', '\uFEFF<!doctype html><p>año</p>');
    await put('letras/latin.html', Buffer.from('<!doctype html><meta charset="iso-8859-1"><p>a\u00f1o</p>', 'latin1'));
    await put('letras/ruso.html', Buffer.concat([Buffer.from('<meta charset="windows-1251"><p>'), Buffer.from([0xcf, 0xf0, 0xe8]), Buffer.from('</p>')]));
    await put('letras/nada.html', Buffer.from('<p>a\u00f1o</p>', 'latin1'));
    check('5.1 UTF-8 con o sin marca', (await assemble('letras/utf8.html')).endsWith('<!doctype html><p>año</p>'));
    check('5.2 otra codificacion declarada', (await assemble('letras/latin.html')).includes('<p>año</p>') && (await assemble('letras/ruso.html')).includes('<p>При</p>'));
    check('5.3 una que no es UTF-8 y no lo dice, como la de Windows', (await assemble('letras/nada.html')).endsWith('<p>año</p>'));
    check('5.4 sin forma de documento, no se le inventa una', (await assemble('letras/nada.html')).startsWith('<script>'));
  }

  // --- 6. Si cambio ----------------------------------------------------------------------------------
  {
    await put('cambia/index.html', '<!doctype html><link rel="stylesheet" href="e.css"><img src="falta.png"><script src="s.js"></script>');
    const cssFile = await put('cambia/e.css', 'p{background:url(f.png)}');
    const imageFile = await put('cambia/f.png', PNG);
    await put('cambia/s.js', 'a()');
    await put('cambia/sola.html', '<!doctype html><p>sola');
    const versions = new DocVersions();
    const now = async (relative = 'cambia/index.html') => (await fileVersion(project, relative, folders, versions)).version;
    const first = await now();
    const preview = await readPreview(project, 'cambia/index.html', folders);
    check('6.1 la version de una pagina es la suya, un punto y la de sus archivos, y es la misma al leerla y al preguntar',
      first === preview.version && /^[0-9a-f]{64}\.[0-9a-f]{16}$/.test(first ?? '') && shared.isDocVersion(first), String(first));
    check('6.2 una pagina sola lleva la de siempre', /^[0-9a-f]{64}$/.test((await now('cambia/sola.html')) ?? ''));
    const reads = versions.reads;
    check('6.3 sin cambios, la misma, y no relee nada', (await now()) === first && versions.reads === reads, `${versions.reads - reads} lecturas`);

    await writeFile(cssFile, 'p{color:blue;background:url(f.png)}');
    const second = await now();
    check('6.4 cambio su CSS: cambio la pagina, no el archivo', second !== first && shared.ownVersion(second) === shared.ownVersion(first));
    await writeFile(imageFile, Buffer.concat([PNG, Buffer.from('x')]));
    const third = await now();
    check('6.5 cambio una imagen que pide ese CSS', third !== second);
    await put('cambia/falta.png', PNG);
    const fourth = await now();
    check('6.6 aparecio la imagen que faltaba', fourth !== third);
    await writeFile(path.join(project, 'cambia', 'index.html'), '<!doctype html><p>nueva');
    const fifth = await now();
    check('6.7 cambio la pagina, y lo que ya no usa deja de contar', shared.ownVersion(fifth) !== shared.ownVersion(fourth) && !fifth.includes('.'));

    // Tomado por otro programa un momento: no es un cambio.
    await put('cambia/index.html', '<!doctype html><script src="s.js"></script>');
    let busy = false;
    const { stat, readFile } = await import('node:fs/promises');
    const flaky = new DocVersions({
      stat: async (absolute) => {
        if (busy && absolute.endsWith('s.js')) throw Object.assign(new Error('tomado'), { code: 'EBUSY' });
        return stat(absolute);
      },
      readFile,
    });
    const before = (await fileVersion(project, 'cambia/index.html', folders, flaky)).version;
    busy = true;
    check('6.8 un archivo de la pagina que otro programa tiene tomado no se avisa como cambio',
      (await fileVersion(project, 'cambia/index.html', folders, flaky)).version === before);
    check('6.9 una pagina que se borro: gone, como todo', (await fileVersion(project, 'cambia/no-esta.html', folders, versions)).state === 'gone');

    const shown = `${'a'.repeat(64)}.${'1'.repeat(16)}`;
    const disk = { state: 'version', version: `${'a'.repeat(64)}.${'2'.repeat(16)}` };
    check('6.10 formateada, un CSS que cambio avisa; en Codigo no, porque el archivo es el mismo',
      docFreshness(shown, disk, undefined, false) === 'changed' && docFreshness(shown, disk, undefined, false, true) === 'current' &&
        docFreshness(shown, { state: 'version', version: 'b'.repeat(64) }, undefined, false, true) === 'changed' &&
        docFreshness(shown, disk, { state: 'version', version: 'a'.repeat(64) }, false, true) === 'current');
  }

  // --- 7. El pase, la ruta y el encierro ----------------------------------------------------------------
  {
    const { default: express } = await import('express');
    const passes = new MediaPasses();
    const app = express();
    app.get(shared.FILE_PAGE_PATH, (request, response) => {
      const pass = request.query[shared.FILE_PAGE_PASS_PARAM];
      const grant = typeof pass === 'string' ? passes.redeem(pass, HOST_OWNER) : null;
      if (grant === null) response.status(404).end();
      else void view.servePage(request, response, grant);
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const issue = (relativePath, owner = HOST_OWNER) => view.pageUrl(passes.issue({ owner, source: source(relativePath) }));
      const address = issue('sitio/index.html');
      check('7.1 la direccion de una pagina es siempre la misma ruta, con el pase', shared.FILE_PAGE_URL_PATTERN.test(address) && address.startsWith(`${shared.FILE_PAGE_PATH}?`), address);
      const answer = await fetch(base + address, { headers: { 'sec-fetch-dest': 'iframe' } });
      const text = await answer.text();
      check('7.2 llega armada, y lo que falta en su CSS dice la direccion de este servidor',
        answer.status === 200 && answer.headers.get('content-type') === 'text/html; charset=utf-8' && inside(attribute(bodyOf(text), 'href', 0) ?? '').includes(`url("${base}/`));

      const policy = answer.headers.get('content-security-policy') ?? '';
      const directives = new Map(policy.split(';').map((item) => item.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));
      const sandbox = directives.get('sandbox') ?? [];
      check('7.3 encerrada por cabecera: corre su codigo sin el origen de la app, sin ventanas y sin llevarse la pestana',
        json([...sandbox].sort()) === json(['allow-forms', 'allow-modals', 'allow-scripts']), json(sandbox));
      const allowed = [...directives].filter(([name]) => name !== 'sandbox' && name !== 'frame-ancestors').flatMap(([, values]) => values);
      check('7.4 nada de afuera, ni de la app: solo lo que viaja adentro',
        json(directives.get('default-src')) === json(["'none'"]) && json(directives.get('form-action')) === json(["'none'"]) && json(directives.get('base-uri')) === json(["'none'"]) &&
          allowed.every((value) => ["'none'", "'unsafe-inline'", "'unsafe-eval'", 'data:', 'blob:'].includes(value)), json(allowed));
      check('7.5 ni una conexion, ni una consulta de nombres, y solo dentro de la app',
        answer.headers.get('connection-allowlist') === '()' && answer.headers.get('x-dns-prefetch-control') === 'off' && json(directives.get('frame-ancestors')) === json(["'self'"]));
      check('7.6 sin guardarse, sin adivinar el tipo y sin decir de donde viene',
        answer.headers.get('cache-control') === 'no-store' && answer.headers.get('x-content-type-options') === 'nosniff' && answer.headers.get('referrer-policy') === 'no-referrer');

      check('7.7 abierta como una pestana, y no en el marco de la app, no existe',
        (await fetch(base + address, { headers: { 'sec-fetch-dest': 'document' } })).status === 404 && (await fetch(base + address)).status === 200);
      check('7.8 sin pase, con uno inventado o con el de otro equipo, no existe',
        (await fetch(base + shared.FILE_PAGE_PATH)).status === 404 && (await fetch(`${base}${shared.FILE_PAGE_PATH}?pass=${'a'.repeat(22)}`)).status === 404 &&
          (await fetch(base + issue('sitio/index.html', deviceOwner('tel')))).status === 404);
      await put('sitio/efimera.html', '<p>ahora');
      const gone = issue('sitio/efimera.html');
      await unlink(path.join(project, 'sitio', 'efimera.html'));
      const missing = await fetch(base + gone);
      check('7.9 una que se borro despues del pase: 404, sin decir la ruta', missing.status === 404 && !(await missing.text()).includes('proyecto'));
      check('7.10 el pase se da solo por una pagina que se puede armar',
        (await view.pageFits(source('sitio/index.html'))) && !(await view.pageFits(source('no-esta.html'))) && !(await view.pageFits(source('.claude/pagina.html'))) && !(await view.pageFits(source('sitio'))));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    const policy = view.interfacePolicy('127.0.0.1:4100');
    check('7.11 la interfaz le dice al navegador a donde puede ir un marco: a una pagina armada, a un PDF y a ningun otro lado',
      policy === `frame-src http://127.0.0.1:4100${shared.FILE_PAGE_PATH} http://127.0.0.1:4100/api/files/media/`, policy);
    check('7.12 un Host sin forma no llega a la cabecera', view.interfacePolicy('x; script-src *') === "frame-src 'none'" && view.interfacePolicy(undefined) === "frame-src 'none'");
  }

  // --- 8. Lo que la app le pone delante a la pagina ---------------------------------------------------------
  {
    /** Un navegador de mentira, con lo justo para correr el guion. */
    const run = (fileName = 'index.html') => {
      const sent = [];
      const listeners = {};
      const parent = { postMessage: (message) => sent.push(JSON.parse(JSON.stringify(message))) };
      class HTMLElement {
        click() {
          this.native = true;
        }
      }
      class HTMLAnchorElement extends HTMLElement {
        constructor(attributes, isConnected = true) {
          super();
          this.attributes = attributes;
          this.isConnected = isConnected;
        }
        getAttribute(name) {
          return this.attributes[name] ?? null;
        }
        hasAttribute(name) {
          return name in this.attributes;
        }
        matches() {
          return true;
        }
      }
      class Navigator {
        get serviceWorker() {
          throw new Error('SecurityError');
        }
      }
      const window = {
        parent,
        scrollY: 0,
        scrolled: null,
        scrollTo: (_x, y) => (window.scrolled = y),
        addEventListener: (type, listener) => (listeners[type] ??= []).push(listener),
        requestAnimationFrame: (work) => work(),
        open: () => 'ventana',
        location: { hash: '' },
        navigator: new Navigator(),
        caches: 1,
        HTMLElement,
        HTMLAnchorElement,
        Navigator,
      };
      const document = { currentScript: { remove: () => (window.removed = true) } };
      Object.assign(window, { window, document });
      const script = pagePrelude(fileName);
      const code = script.slice('<script>'.length, -'</script>'.length);
      vm.runInNewContext(code, window);
      const click = (attributes, event = {}) => {
        const target = new HTMLAnchorElement(attributes);
        const made = { target, composedPath: () => [target], defaultPrevented: false, preventDefault: () => (made.defaultPrevented = true), ...event };
        for (const listener of listeners.click ?? []) listener(made);
        return made.defaultPrevented;
      };
      return { sent, listeners, window, document, click, parent, HTMLAnchorElement, script };
    };

    const page = run();
    check('8.1 avisa que arranco antes que nada, y no deja su etiqueta en la pagina', page.sent[0]?.awb === 'ready' && page.window.removed === true);
    check('8.2 va en una sola linea y no se puede cerrar antes de tiempo', !page.script.includes('\n') && !pagePrelude('</script><script>alert(1)//.html').slice(8, -9).includes('</script'));
    vm.runInNewContext('localStorage.setItem("a", 1); localStorage.b = 2; r = [localStorage.getItem("a"), localStorage.b, localStorage.length, Object.keys(localStorage).join(), localStorage.getItem("no")]; delete localStorage.b; r.push(localStorage.length); sessionStorage.clear();', page.window);
    check('8.3 localStorage anda, y se queda en la memoria de la pagina', json(page.window.r) === json(['1', '2', 2, 'a,b', null, 1]), json(page.window.r));
    vm.runInNewContext('document.cookie = "a=1; path=/"; document.cookie = "b=2"; document.cookie = "a=; max-age=0"; document.cookie = "b=3; expires=Fri, 31 Dec 9999 23:59:59 GMT"; c = document.cookie;', page.window);
    check('8.4 las cookies tambien', page.window.c === 'b=3', String(page.window.c));
    check('8.5 lo que un marco cerrado no tiene se esconde: preguntar si esta no rompe la pagina', vm.runInNewContext('!("serviceWorker" in navigator) && !("caches" in window)', page.window));

    const links = run();
    links.sent.length = 0;
    const stopped = [
      links.click({ href: 'otra.html' }), links.click({ href: '../arriba.html#x' }), links.click({ href: 'https://fuera.example/a' }), links.click({ href: '//fuera.example/b' }), links.click({ href: 'mailto:a@b.c' }),
    ];
    check('8.6 un enlace a otra pagina se lo pide a la app; uno de Internet no abre nada y se avisa',
      stopped.every(Boolean) && json(links.sent) === json([
        { awb: 'open', href: 'otra.html' }, { awb: 'open', href: '../arriba.html#x' },
        { awb: 'blocked', uri: 'https://fuera.example/a', directive: 'link' }, { awb: 'blocked', uri: 'https://fuera.example/b', directive: 'link' }, { awb: 'blocked', uri: 'mailto:a@b.c', directive: 'link' },
      ]), json(links.sent));
    links.sent.length = 0;
    check('8.7 un ancla, un enlace vacio, uno con codigo o uno que la pagina ya atendio siguen como siempre',
      !links.click({ href: '#abajo' }) && !links.click({ href: '' }) && !links.click({ href: 'javascript:void 0' }) && links.sent.length === 0 &&
        (links.click({ href: 'otra.html' }, { defaultPrevented: true }), links.sent.length === 0));
    check('8.8 un ancla escrita con el nombre de la propia pagina baja ahi, sin abrir nada',
      links.click({ href: 'index.html#contacto' }) && links.window.location.hash === '#contacto' && links.sent.length === 0 && links.click({ href: './index.html#dos' }) && links.window.location.hash === '#dos');
    links.click({ href: 'blob:x', download: 'a.csv' });
    new links.HTMLAnchorElement({ href: 'data:,x', download: 'b.csv' }, false).click();
    check('8.9 una descarga se avisa, tambien la de un enlace que la pagina arma y toca sola', json(links.sent) === json([{ awb: 'download' }, { awb: 'download' }]), json(links.sent));
    links.sent.length = 0;
    const opened = [links.window.open('otra.html'), links.window.open('https://fuera.example/'), links.window.open('')];
    check('8.10 window.open pasa por lo mismo, y no abre ventanas',
      json(opened) === json([null, null, null]) && json(links.sent) === json([{ awb: 'open', href: 'otra.html' }, { awb: 'blocked', uri: 'https://fuera.example/', directive: 'link' }]), json(links.sent));

    const reports = run();
    reports.sent.length = 0;
    const violate = (blockedURI, effectiveDirective) => reports.listeners.securitypolicyviolation.forEach((listener) => listener({ blockedURI, effectiveDirective }));
    violate('https://a.example/x.css', 'style-src-elem');
    violate('https://a.example/x.css', 'style-src-elem');
    check('8.11 lo que el navegador freno se cuenta una vez', json(reports.sent) === json([{ awb: 'blocked', uri: 'https://a.example/x.css', directive: 'style-src-elem' }]));
    violate(`${PAGE_URL}/a.html`, 'form-action');
    violate(`${PAGE_URL}/a.html`, 'form-action');
    check('8.12 un formulario que lleva a otra pagina se avisa cada vez que se manda', reports.sent.length === 3);
    for (let index = 0; index < 1_000; index++) violate(`https://a.example/${index}`, 'img-src');
    check('8.13 una pagina que pide sin parar no llena la app de avisos', reports.sent.length < 250, `${reports.sent.length}`);

    const scrolls = run();
    scrolls.sent.length = 0;
    scrolls.window.scrollY = 120.6;
    scrolls.listeners.scroll.forEach((listener) => listener({}));
    const seen = [];
    const fromParent = { source: scrolls.parent, data: { awbScroll: 300 }, stopImmediatePropagation: () => seen.push('parado') };
    scrolls.listeners.message.forEach((listener) => listener({ source: {}, data: { awbScroll: 5 }, stopImmediatePropagation: () => seen.push('ajeno') }));
    check('8.14 lo que manda otro no mueve la pagina', scrolls.window.scrolled === null && seen.length === 0);
    scrolls.listeners.message.forEach((listener) => listener(fromParent));
    check('8.15 dice a que altura quedo, y vuelve a ella cuando la app se lo pide, sin que la pagina vea ese mensaje',
      json(scrolls.sent) === json([{ awb: 'scroll', top: 121 }]) && scrolls.window.scrolled === 300 && json(seen) === json(['parado']));
  }

  // --- 9. El protocolo ----------------------------------------------------------------------------------------
  {
    const ready = (path_, url) => shared.parseServerMessage(JSON.stringify({ type: 'files.mediaReady', terminalId: 't', requestId: 'r', path: path_, url }))?.url;
    const page = `${shared.FILE_PAGE_PATH}?pass=${'a'.repeat(22)}`;
    const media = `/api/files/media/${'a'.repeat(22)}`;
    check('9.1 a un HTML solo le llega la direccion de una pagina armada, y a lo demas la de un pase de imagen o PDF',
      ready('a.html', page) === page && ready('A.HTM', page) === page && ready('a.html', media) === null && ready('a.png', media) === media && ready('a.png', page) === null);
    check('9.2 ninguna otra direccion pasa', [`${page}&x=1`, `https://fuera.example${page}`, `${shared.FILE_PAGE_FOLDER}otra?pass=${'a'.repeat(22)}`, 'javascript:alert(1)', 3].every((url) => ready('a.html', url) === null));
    check('9.3 la version propia de una pagina, y la de un archivo cualquiera tal cual', shared.ownVersion('abc.def') === 'abc' && shared.ownVersion('s:1:2') === 's:1:2');
  }

  // --- 10. La web: que se muestra y que se dice -----------------------------------------------------------------
  {
    const formatted = ['<!DOCTYPE html><p>', '\uFEFF\n<!-- hecho por el agente -->\n<html>', '<title>x</title><h1>', '<style>a{}</style><div>', '<?xml version="1.0"?><!doctype html>'];
    const code = ['<div class="card">{{ nombre }}</div>', '{% extends "base.html" %}', '---\ntitulo: x\n---\n<html>', '', '<app-root></app-root>',
      '<!doctype html><div id="root"></div><script type="module" src="/src/main.tsx"></script>', "<!doctype html><script type=module src='./main.ts?x'></script>"];
    check('10.1 una pagina se abre formateada', formatted.every(web.opensFormatted), json(formatted.filter((text) => !web.opensFormatted(text))));
    check('10.2 un pedazo de plantilla, o la entrada de un proyecto que hay que compilar (se veria en blanco), en Codigo', !code.some(web.opensFormatted), json(code.filter(web.opensFormatted)));
    check('10.3 un script que no es de TypeScript no la manda a Codigo', web.opensFormatted('<!doctype html><script src="js/app.js"></script><script src="https://x.example/tsx.js"></script>'));

    const { nextPagePhase } = web;
    const walk = (...events) => events.reduce(nextPagePhase, 'loading');
    check('10.4 la pagina arranco, en cualquier orden en que lleguen los dos avisos', walk('ready', 'load') === 'shown' && walk('load', 'ready') === 'shown');
    check('10.5 se fue a otro lado: carga algo que no avisa', walk('ready', 'load', 'load') === 'gone' && walk('load') === 'early');
    check('10.6 se recargo sola: sigue estando', walk('ready', 'load', 'ready', 'load') === 'shown' && walk('ready', 'load', 'load', 'ready') === 'shown');

    const origin = 'http://127.0.0.1:4100';
    const add = (report, uri, directive) => web.addBlocked(report, uri, directive, origin);
    const { EMPTY_REPORT } = web;
    const fonts = add(EMPTY_REPORT, 'https://fonts.googleapis.com/css2', 'style-src-elem');
    check('10.7 el aviso y el detalle que aprobo el usuario, palabra por palabra',
      web.reportTitle(fonts) === 'Vista incompleta: esta página usa cosas de Internet.' &&
        web.reportLines(fonts, true).join('\n') === 'Esto viene de Internet y aquí no se carga:\n• Tipo de letra: fonts.googleapis.com\nLo que falta no es un error del diseño.\nPara verla completa, ábrela con la app del sistema.',
      web.reportLines(fonts, true).join(' / '));
    check('10.8 desde el telefono no se ofrece la app del sistema', !web.reportLines(fonts, false).join().includes('app del sistema'));
    let mixed = fonts;
    for (const [uri, directive] of [
      ['https://unpkg.com/a.js', 'script-src-elem'], ['https://cdn.example/a.png', 'img-src'], ['https://cdn.example/b.png', 'img-src'], ['wss://chat.example/ws', 'connect-src'],
      ['https://video.example', 'frame-src'], ['https://github.com/x', 'link'], ['https://envio.example/x', 'form-action'], ['https://m.example/a.mp3', 'media-src'],
    ]) mixed = add(mixed, uri, directive);
    check('10.9 cada cosa por su nombre y de donde, sin repetir',
      web.reportLines(mixed, true).slice(1, 9).join('\n') === ['• Tipo de letra: fonts.googleapis.com', '• Scripts: unpkg.com', '• Imágenes: cdn.example', '• Datos: chat.example, envio.example', '• Contenido de otra página: video.example', '• Enlaces: github.com', '• Audio o video: m.example', 'Lo que falta no es un error del diseño.'].join('\n'),
      web.reportLines(mixed, true).join(' / '));
    check('10.10 lo que no se ve o no es de afuera no avisa', ['inline', 'eval', 'data', 'blob', 'about', ''].every((uri) => add(EMPTY_REPORT, uri, 'script-src') === EMPTY_REPORT) &&
      add(EMPTY_REPORT, 'https://x.example/', 'base-uri') === EMPTY_REPORT && add(EMPTY_REPORT, 'https://x.example/m.json', 'manifest-src') === EMPTY_REPORT && web.reportTitle(EMPTY_REPORT) === null);
    const own = add(add(EMPTY_REPORT, `${origin}${shared.FILE_PAGE_FOLDER}img/mi%20foto.png?x=1`, 'img-src'), `${origin}/api/files/page/~/~/~/~/~/css/x.css`, 'style-src-elem');
    check('10.11 un archivo de la propia pagina que no entro se nombra como lo escribio ella',
      web.reportTitle(own) === 'Vista incompleta: faltan archivos de la página.' && web.reportLines(own, true).join('\n') === 'No se cargaron estos archivos de la página:\n• img/mi foto.png, ../css/x.css\nPuede verse completa con la app del sistema.',
      web.reportLines(own, true).join(' / '));
    const wholePath = add(add(EMPTY_REPORT, 'd', 'img-src'), 'file', 'script-src-elem');
    check('10.11b una ruta entera de esta PC tampoco entra, y se dice', web.reportLines(wholePath, false).join('\n') === 'No se cargaron estos archivos de la página:\n• D:\\, file://', web.reportLines(wholePath, false).join(' / '));
    let many = EMPTY_REPORT;
    for (let index = 0; index < 100; index++) many = add(many, `https://s${index}.example/a.png`, 'img-src');
    check('10.12 una lista larga se corta y dice cuantos mas', web.reportLines(many, true)[1] === '• Imágenes: s0.example, s1.example, s2.example +47' && add(many, 'https://otro.example/a.png', 'img-src') === many, web.reportLines(many, true)[1]);
    const download = web.addRefused(EMPTY_REPORT, 'download');
    check('10.13 una descarga que no salio lo dice', web.reportTitle(download) === 'Esta vista no descarga archivos.' && web.reportLines(download, true).join('\n') === 'Para eso, ábrela con la app del sistema.' && web.addRefused(download, 'download') === download,
      web.reportLines(download, true).join(' / '));
    const mail = add(EMPTY_REPORT, 'mailto:a@b.c', 'link');
    check('10.13b un enlace de correo no es algo de Internet: a la pagina no le falta nada',
      web.reportTitle(mail) === 'Esta vista no abre lo que pide la página.' && web.reportLines(mail, true).join('\n') === 'Para eso, ábrela con la app del sistema.' && ['tel:+1', 'file:///C:/a.html', 'D:\\a.html', '', 'data'].every((uri) => add(EMPTY_REPORT, uri, 'link').refused[0] === 'open') && web.reportLines(mail, false).length === 0,
      web.reportTitle(mail));
    const both = web.addRefused(mail, 'download');
    check('10.13c el titulo dice lo ultimo que se pidio, y el detalle, las dos cosas', web.reportTitle(both) === web.reportTitle(download) && web.reportTitle(add(both, 'tel:1', 'link')) === web.reportTitle(mail) &&
      web.reportLines(both, true).join('\n') === 'Esta vista no abre lo que pide la página.\nEsta vista no descarga archivos.\nPara eso, ábrela con la app del sistema.', web.reportLines(both, true).join(' / '));
    const fontsAndMail = add(fonts, 'mailto:a@b.c', 'link');
    check('10.13d si ademas falta algo de Internet, eso va primero', web.reportTitle(fontsAndMail) === web.reportTitle(fonts) && web.reportLines(fontsAndMail, true).slice(-3).join('\n') === 'Para verla completa, ábrela con la app del sistema.\nEsta vista no abre lo que pide la página.\nPara eso, ábrela con la app del sistema.',
      web.reportLines(fontsAndMail, true).join(' / '));

    check('10.14 un enlace de la pagina, como archivo del proyecto', web.pageLinkTarget('sitio/a.html', '../b.html#x') === 'b.html' && web.pageLinkTarget('sitio/a.html', 'docs/') === 'sitio/docs/index.html' &&
      web.pageLinkTarget('sitio/a.html', '.') === 'sitio/index.html' && web.pageLinkTarget('sitio/b/a.html', '..') === 'sitio/index.html' && web.pageLinkTarget('sitio/a.html', '?pagina=2') === 'sitio/a.html' && web.pageLinkTarget('a.html', '../afuera.html') === null && web.pageLinkTarget('a.html', '/x.html') === null && web.pageLinkTarget('a.html', 'https://x.example/') === null);
    check('10.15 a donde quiso ir el marco, como archivo del proyecto: cada ~ de menos es una carpeta mas arriba',
      web.pageAddressTarget('a/b/c.html', `${origin}${shared.FILE_PAGE_FOLDER}d.html`, origin) === 'a/b/d.html' &&
        web.pageAddressTarget('a/b/c.html', `${origin}/api/files/page/~/~/~/~/~/d%20e.html?x=1`, origin) === 'a/d e.html' &&
        web.pageAddressTarget('c.html', `${origin}/api/files/page/~/~/~/~/~/d.html`, origin) === null && web.pageAddressTarget('c.html', `${origin}/d.html`, origin) === null &&
        web.pageAddressTarget('c.html', 'https://fuera.example/d.html', origin) === null && web.pageAddressTarget('c.html', 'data', origin) === null);
    check('10.16 un mensaje de la pagina se lee con desconfianza',
      web.parsePageMessage({ awb: 'open', href: 'a.html' })?.awb === 'open' && [null, 'open', { awb: 'open' }, { awb: 'open', href: 'x'.repeat(5_000) }, { awb: 'scroll', top: 'x' }, { awb: 'scroll', top: -1 }, { awb: 'otra' }, { awb: 'blocked', uri: 3, directive: 'x' }, []].every((data) => web.parsePageMessage(data) === null));
  }

  {
    const engine = (version, platform = 'Windows', brand = 'Google Chrome') => ({ brands: [{ brand: 'Not?A_Brand', version: '24' }, { brand: 'Chromium', version }, { brand, version }], platform });
    check('10.17 formateada, solo donde se midio que el navegador cierra toda salida a Internet: Chrome y Edge desde la 159',
      web.locksPages(engine('159')) && web.locksPages(engine('160', 'macOS', 'Microsoft Edge')) && !web.locksPages(engine('158')) && !web.locksPages(engine('152')) && !web.locksPages(engine('x')) && !web.locksPages(engine('160', 'Windows', 'Brave')));
    check('10.18 ni en Firefox ni en Safari (no dicen quienes son por ahi), ni en Android',
      !web.locksPages(undefined) && !web.locksPages({ brands: [{ brand: 'Firefox', version: '170' }], platform: 'Windows' }) && !web.locksPages(engine('159', 'Android', 'Android WebView')) && !web.locksPages(engine('159', 'Android')));
  }

  // --- 11. El cableado ---------------------------------------------------------------------------------------------
  {
    const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const index = read('../src/index.ts');
    check('11.1 la ruta va detras de la guarda de todas, y su pase vale solo para quien lo pidio',
      index.indexOf('app.use(createAuthMiddleware') !== -1 && index.indexOf('app.use(createAuthMiddleware') < index.indexOf('app.get(FILE_PAGE_PATH') && /app\.get\(FILE_PAGE_PATH[\s\S]{0,400}pagePasses\.redeem\(pass, owner\)/.test(index));
    check('11.2 revocar un equipo borra tambien sus pases de paginas', /remote\.onRevoked\([\s\S]{0,200}pagePasses\.revokeDevice\(deviceId\)/.test(index));
    check('11.3 la interfaz lleva su regla de marcos, en desarrollo y compilada', index.indexOf('interfacePolicy(request.headers.host)') !== -1 && index.indexOf('interfacePolicy(request.headers.host)') < index.indexOf('mountBuiltUi(app)'));
    const socket = read('../src/terminal-socket.ts');
    check('11.4 el pase se da con las guardas de leer, y con el dueno de esta ventana', /case 'files\.media':[\s\S]{0,900}pageFits\(source\)[\s\S]{0,300}pagePasses\.issue\(\{ owner, source \}\)/.test(socket));
    const frame = read('../../web/src/PagePreview.tsx');
    const sandbox = /sandbox="([^"]*)"/.exec(frame)?.[1] ?? '';
    check('11.5 el marco lleva el mismo encierro que la cabecera', json(sandbox.split(' ').sort()) === json(['allow-forms', 'allow-modals', 'allow-scripts']), sandbox);
    check('11.6 y solo escucha a su propia pagina', /event\.source !== frameRef\.current\?\.contentWindow/.test(frame));
    const opens = frame.split('\n').filter((line) => line.includes('onOpenLink?.('));
    check('11.7 la pagina no abre documentos sola: hace falta que el usuario haya tocado algo adentro de ella',
      opens.length === 4 && opens.every((line) => /if \(.*userActed\(\)\)|onClick=/.test(line)) && /const userActed[^\n]*document\.activeElement === frameRef\.current && navigator\.userActivation\.isActive;/.test(frame), String(opens.length));
    const viewer = read('../../web/src/DocumentViewer.tsx');
    check('11.8 donde no se puede cerrar no hay conmutador ni marco: solo el codigo, y la linea que lo dice',
      /const switchable = markdown \|\| \(page && pageViewAvailable\(\)\);\n\s*const formatted = switchable && /.test(viewer) && viewer.includes('const drawn = page && formatted;') &&
        /: drawn && onRequestMedia !== undefined \? \(\n\s*<PagePreview\n/.test(viewer) && (viewer.match(/<PagePreview\b/g) ?? []).length === 1 && viewer.includes('{switchable && (') &&
        /const codeOnly = report === undefined && !pageViewAvailable\(\);/.test(frame) && /return locksPages\(\(navigator as [^)]*\)\.userAgentData\);/.test(frame));
    const limit = (name) => Number(new RegExp(`const ${name} = ([\\d_]+);`).exec(frame)?.[1].replaceAll('_', ''));
    check('11.9 una que no arranca porque otra se colgo se intenta otra vez, cuando el navegador ya solto a la colgada (medido: 10,1 s)',
      limit('START_LIMIT_MS') + limit('RELEASE_WAIT_MS') >= 10_500 && frame.includes("let settle = window.setTimeout(() => setInstead({ kind: 'waiting' }), START_LIMIT_MS);") && /if \(!redraw\(0\)\) setInstead\(\{ kind: 'failed' \}\);\n\s*\}, RELEASE_WAIT_MS\);/.test(frame));
  }
} finally {
  await rm(root, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nTodo bien.' : `\n${failures} fallo(s).`);
process.exit(failures === 0 ? 0 : 1);
