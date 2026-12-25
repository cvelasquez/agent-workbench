/**
 * Chequeo del marcado en linea del hilo.
 *
 *   npx tsx scripts/check-inline-markup.mjs
 *
 * Cubre lo que no se ve a ojo: el orden de las alternativas —que una URL
 * dentro de `codigo` no se convierta, que el enlace de markdown le gane a la
 * URL que lleva adentro— y el recorte de lo que en realidad era de la frase y
 * no de la direccion. Y los enlaces `file:///` (seccion 9, §6.33), y lo que el
 * hilo pone debajo de cada bloque, las miniaturas (seccion 10, §6.33.1).
 *
 * Importa el modulo de la interfaz, que no tiene JSX justamente para esto. Las
 * secciones 9 y 10 dibujan ademas `Markdown.tsx` con react-dom/server, por `tsImport`.
 */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import * as inlineMarkup from '../../web/src/inline-markup.ts';

const { nextInlineToken, nextUrl, parseMarkdownLink, trimUrl } = inlineMarkup;

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures++;
};

/** Todos los tokens de un texto, como los recorre el renderizador. */
function tokenize(text) {
  const out = [];
  let rest = text;
  while (rest.length > 0) {
    const match = nextInlineToken(rest);
    if (match === null) {
      out.push({ kind: 'text', text: rest });
      break;
    }
    if (match.index > 0) out.push({ kind: 'text', text: rest.slice(0, match.index) });
    out.push(match.token);
    rest = rest.slice(match.index + match.length);
  }
  return out;
}

const links = (text) => tokenize(text).filter((token) => token.kind === 'link');
const firstLink = (text) => links(text)[0] ?? null;

// --- 1. URL desnuda: lo que motiva todo esto ---------------------------------
{
  const token = firstLink('mira https://github.com/foo/bar a ver');
  check('URL suelta -> enlace', token?.href === 'https://github.com/foo/bar', `dio ${token?.href}`);
  check('la etiqueta es la direccion', token?.label === token?.href);
}

// --- 2. La puntuacion es de la frase, no de la URL ---------------------------
check('punto final fuera', firstLink('ver https://x.dev/a.')?.href === 'https://x.dev/a');
check('coma final fuera', firstLink('https://x.dev/a, y despues')?.href === 'https://x.dev/a');
check(
  'dos puntos y punto y coma fuera',
  firstLink('leelo en https://x.dev/a;')?.href === 'https://x.dev/a',
);
check(
  'parentesis que no abrio, fuera',
  firstLink('(ver https://x.dev/a)')?.href === 'https://x.dev/a',
);
check(
  'parentesis balanceado, adentro',
  firstLink('https://es.wikipedia.org/wiki/Ruby_(lenguaje)')?.href ===
    'https://es.wikipedia.org/wiki/Ruby_(lenguaje)',
);
check('trimUrl no se come una ruta normal', trimUrl('https://x.dev/a/b') === 'https://x.dev/a/b');

// --- 3. El texto que sigue a la URL no se pierde -----------------------------
{
  const tokens = tokenize('ver https://x.dev/a. Y despues otra cosa');
  const tail = tokens[tokens.length - 1];
  check(
    'lo que sigue al enlace se conserva',
    tail?.kind === 'text' && tail.text === '. Y despues otra cosa',
    JSON.stringify(tail),
  );
}

// --- 4. Dos URLs en la misma linea -------------------------------------------
{
  const found = links('uno https://a.dev/1 y dos https://b.dev/2');
  check(
    'dos URLs -> dos enlaces',
    found.length === 2 && found[0].href === 'https://a.dev/1' && found[1].href === 'https://b.dev/2',
    `dio ${found.map((l) => l.href).join(', ')}`,
  );
}

// --- 5. El orden de las alternativas -----------------------------------------
{
  const tokens = tokenize('`https://x.dev/a`');
  check(
    'una URL dentro de codigo sigue siendo codigo',
    tokens.length === 1 && tokens[0].kind === 'code',
    JSON.stringify(tokens),
  );
}
{
  const token = firstLink('[el repo](https://github.com/foo)');
  check(
    'el enlace de markdown le gana a la URL que lleva adentro',
    token?.href === 'https://github.com/foo' && token?.label === 'el repo',
    JSON.stringify(token),
  );
}
{
  const raw = '[evidencia y pendientes](</D:/My Project/docs/evidence.md>)';
  const parsed = parseMarkdownLink(raw);
  const tokens = tokenize(raw);
  check(
    'destino local entre angulos conserva una ruta de Codex con espacios',
    parsed?.label === 'evidencia y pendientes' && parsed.href === '/D:/My Project/docs/evidence.md' &&
      tokens.length === 1 && tokens[0]?.kind === 'plain' && tokens[0].text === raw,
    JSON.stringify({ parsed, tokens }),
  );
}
{
  const parsed = parseMarkdownLink('[sitio](<https://example.com/ruta>)');
  const token = firstLink('[sitio](<https://example.com/ruta>)');
  check(
    'destino externo entre angulos conserva su esquema seguro',
    parsed?.href === 'https://example.com/ruta' && token?.href === parsed.href,
    JSON.stringify({ parsed, token }),
  );
}

// --- 6. Esquemas: solo lo navegable ------------------------------------------
{
  const tokens = tokenize('[x](javascript:alert(1))');
  check(
    'javascript: no se convierte en enlace',
    tokens.every((token) => token.kind !== 'link'),
    JSON.stringify(tokens),
  );
}
check('mailto: si', firstLink('[escribime](mailto:a@b.com)')?.href === 'mailto:a@b.com');
check('ftp:// no se autovincula', links('ftp://x.dev/a').length === 0);

// --- 7. Lo de siempre sigue andando ------------------------------------------
{
  const tokens = tokenize('esto es **fuerte** y esto *suave* y ~~esto no~~');
  const kinds = tokens.map((token) => token.kind).join(',');
  check(
    'negrita, cursiva y tachado',
    kinds === 'text,strong,text,em,text,del',
    kinds,
  );
}
check('texto sin marcado -> no hay token', nextInlineToken('nada que marcar aca') === null);

// --- 8. El texto del usuario: URLs si, markdown no --------------------------
//
// Lo que uno escribe se muestra tal cual —es texto, no un documento— pero los
// enlaces se tienen que poder abrir. `nextUrl` es el camino de ese texto, y es
// otro que el del markdown: encontro el bug de que los enlaces del asistente
// andaban y los propios no.
{
  const found = nextUrl('mira el ticket https://jira.local/AAA-1394 y decime');
  check(
    'nextUrl encuentra la URL de un mensaje propio',
    found?.href === 'https://jira.local/AAA-1394',
    JSON.stringify(found),
  );
  check('y dice donde empieza', found?.index === 15, String(found?.index));
  check('y cuanto consume, ya recortada', found?.length === 27, String(found?.length));
}
check('sin URL no hay nada que convertir', nextUrl('esto no es un enlace') === null);
check('el markdown del usuario no se toca', nextUrl('escribi **negrita** y punto') === null);
check(
  'el parentesis de la frase queda afuera',
  nextUrl('(ver https://x.dev/a) despues')?.href === 'https://x.dev/a',
);

// --- 9. Un archivo de la PC: `file:///…` -------------------------------------
//
// Asi nombra Antigravity cada archivo que toca (§12.21). En el hilo se veia el
// marcado crudo, con la ruta entera tapando el mensaje.
{
  const { parseFileLink } = inlineMarkup;
  const file = (raw) => JSON.stringify(parseFileLink(raw));
  const is = (label, path) => JSON.stringify({ label, path });
  check('9.1 la etiqueta y la ruta, con la unidad de Windows o sin ella',
    file('[index.html](file:///C:/Users/ana/demo/index.html)') === is('index.html', 'C:/Users/ana/demo/index.html') &&
      file('[app.ts](file:///home/ana/demo/src/app.ts#L10-L20)') === is('app.ts', '/home/ana/demo/src/app.ts#L10-L20') &&
      file('[a](file://localhost/home/ana/a.md)') === is('a', '/home/ana/a.md'),
    file('[index.html](file:///C:/Users/ana/demo/index.html)'));
  check('9.2 decodificada: los espacios y la unidad codificada; un % suelto queda como esta',
    file('[guia](file:///d%3A/Mi%20Proyecto/gu%C3%ADa.md)') === is('guia', 'd:/Mi Proyecto/guía.md') && file('[x](file:///C:/a/100%.md)') === is('x', 'C:/a/100%.md'));
  check('9.3 con espacios o parentesis sin codificar, como los deja un modelo',
    file('[guia](file:///C:/Users/Ana Paz/demo (copia)/guia.md)') === is('guia', 'C:/Users/Ana Paz/demo (copia)/guia.md') && file('[guia](<file:///C:/Mi Proyecto/guia.md>)') === is('guia', 'C:/Mi Proyecto/guia.md'));
  check('9.4 otra direccion, una relativa o un archivo de otra maquina no lo son',
    ['[x](https://x.dev/a)', '[x](docs/a.md)', '[x](file://servidor/compartida/a.md)', '[x](file:a.md)', '[x](file://)', 'file:///C:/a.md'].every((raw) => parseFileLink(raw) === null));
  const tokens = tokenize('Creé [index.html](file:///C:/Users/Ana Paz/demo/index.html) y [a.css](file:///C:/demo/a.css), listo.');
  check('9.5 en una frase, cada uno termina en su parentesis, y nunca es una direccion que navega',
    JSON.stringify(tokens.map((token) => token.kind)) === JSON.stringify(['text', 'plain', 'text', 'plain', 'text']) && tokens[4].text === ', listo.', JSON.stringify(tokens));

  // Dibujado de verdad: el componente del hilo.
  const { Markdown } = await tsImport('../../web/src/Markdown.tsx', { parentURL: import.meta.url, tsconfig: fileURLToPath(new URL('../../web/tsconfig.json', import.meta.url)) });
  const webRequire = createRequire(new URL('../../web/src/Markdown.tsx', import.meta.url));
  const { createElement } = webRequire('react');
  const { renderToStaticMarkup } = webRequire('react-dom/server');
  const draw = (text, props = {}) => renderToStaticMarkup(createElement(Markdown, { text, ...props }));
  const plan = 'Dejé el plan en [implementation_plan.md](file:///C:/Users/ana/.cli/brain/1/implementation_plan.md).';
  const closed = draw(plan);
  check('9.6 uno que no se puede abrir se ve por su nombre, con la ruta en la ayuda y sin nada que navegue',
    closed.includes('<span title="C:/Users/ana/.cli/brain/1/implementation_plan.md">implementation_plan.md</span>') && !closed.includes('file:') && !closed.includes('<a ') && !closed.includes('<button'), closed);
  const asked = [];
  const opened = draw('Listo: **[index.html](file:///C:/demo/index.html)**', { localLink: (href) => { asked.push(href); return () => undefined; } });
  check('9.7 uno del proyecto es el enlace de siempre, tambien en negrita, con la ruta legible en la ayuda',
    /<strong><button[^>]*class="md-local-link"[^>]*title="C:\/demo\/index\.html"[^>]*>index\.html<\/button><\/strong>/.test(opened) && JSON.stringify(asked) === JSON.stringify(['file:///C:/demo/index.html']), opened);
  check('9.8 la busqueda lo marca por su nombre', draw(plan, { needle: 'plan.md' }).includes('implementation_<mark>plan.md</mark></span>'));
  const relative = draw('[la guia](docs/guia.md)');
  check('9.9 uno relativo que nadie reconoce sigue como se escribio', relative.includes('[la guia](docs/guia.md)'), relative);

  // --- 10. Lo que va debajo de cada bloque: las miniaturas del hilo (§6.33.1) ---------
  // El hilo pone las imagenes que nombra un parrafo debajo de ese parrafo: `afterBlocks`
  // recibe las lineas de cada bloque y devuelve que va despues de cada uno, y al final.
  const text = '# Titulo\n\nUn parrafo\nen dos lineas.\n\n- uno\n- dos';
  let sources = null;
  const after = (seen) => {
    sources = seen;
    return [...seen.map((_, at) => createElement('i', { key: `b${at}` }, `despues-${at}`)), createElement('i', { key: 'fin' }, 'al-final')];
  };
  const drawn = draw(text, { afterBlocks: after });
  check('10.1 afterBlocks recibe las lineas de cada bloque, tal cual',
    JSON.stringify(sources) === JSON.stringify(['# Titulo', 'Un parrafo\nen dos lineas.', '- uno\n- dos']), JSON.stringify(sources));
  const shown = drawn.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  check('10.2 lo de cada bloque va justo despues de el, y lo del final, al final',
    shown === 'Titulo despues-0 Un parrafo en dos lineas. despues-1 uno dos despues-2 al-final', shown);
  let numbered = null;
  const ordered = draw('Antes:\n\n7. siete\n8. ocho', { afterBlocks: (seen) => { numbered = seen; return []; } });
  check('10.2b una lista numerada es sus propias lineas aunque empiece en el 7, y sigue en el 7',
    JSON.stringify(numbered) === JSON.stringify(['Antes:', '7. siete\n8. ocho']) && ordered.includes('<ol class="md-list" start="7">'),
    JSON.stringify(numbered));
  check('10.3 sin nada que poner, el mismo dibujo de siempre',
    draw(text, { afterBlocks: () => [] }) === draw(text) && draw(text, { afterBlocks: (seen) => seen.map(() => null) }) === draw(text));

  // Las miniaturas mismas: una imagen, y desde el 25-12-2026 un video con su boton de reproducir.
  const { NamedImages } = await tsImport('../../web/src/NamedImages.tsx', {
    parentURL: import.meta.url,
    tsconfig: fileURLToPath(new URL('../../web/tsconfig.json', import.meta.url)),
  });
  const thumb = (kind, index, path) => ({ eventId: 'e1', index, path, key: path, kind });
  const drawThumbs = (images, addresses) =>
    renderToStaticMarkup(createElement(NamedImages, {
      images,
      links: { media: (image) => addresses[image.index], requestMedia: () => undefined, reveal: null, onVideoPlaying: () => undefined },
    }));
  const ready = (url) => ({ url, receivedAt: Date.now() });
  const picture = thumb('image', 0, 'C:\\x\\captura.png');
  const film = thumb('video', 1, 'C:\\x\\con espacio\\demo.mp4');
  const both = drawThumbs([picture, film], [ready('/api/files/media/a'), ready('/api/files/media/b')]);
  check('10.4 una imagen es una imagen, y un video un boton con su primer cuadro, sin sonido y sin bajarlo entero',
    /^<div class="named-images"><img class="conversation-image" src="\/api\/files\/media\/a" alt="captura\.png"[^>]*\/?><button [^>]*class="named-video"/.test(both) &&
      /<video class="conversation-image"[^>]* src="\/api\/files\/media\/b"/.test(both) && /<video[^>]* preload="metadata"/.test(both) && /<video[^>]* muted=""/.test(both) &&
      !/<video[^>]* (?:controls|autoplay)/i.test(both), both);
  check('10.5 el boton dice que video es y que hace el clic',
    /<button [^>]*aria-label="demo\.mp4"/.test(both) && /<button [^>]*title="[^"]+"/.test(both), both);
  const waiting = drawThumbs([film], []);
  const gone = drawThumbs([film], [undefined, ready(null)]);
  check('10.6 mientras llega su direccion, un aviso; si ya no se puede mostrar, nada: la ruta sigue en el texto',
    /class="conversation-image-placeholder"/.test(waiting) && !waiting.includes('<video') && !/<video|<button|placeholder/.test(gone), `${waiting} | ${gone}`);

  // El video en grande, cuando su direccion vence a la mitad. Los avisos van en el orden medido en Chrome y
  // Edge 159: el error, y a los 2 ms una pausa que hace el navegador.
  const { VideoResume } = await import('../../web/src/video-resume.ts');
  const expired = new VideoResume();
  const first = expired.loaded();
  expired.played();
  expired.failed(754.2, 1.5);
  const byBrowser = expired.paused();
  const goesOn = expired.loaded();
  check('10.7 el que andaba sigue andando en ese segundo y a esa velocidad: la pausa de despues del error no es del usuario',
    first === null && byBrowser === false && JSON.stringify(goesOn) === '{"time":754.2,"rate":1.5,"running":true}' && expired.loaded() === null,
    JSON.stringify({ first, byBrowser, goesOn }));
  const paused = new VideoResume();
  const byUser = paused.paused();
  paused.failed(30, 1);
  paused.failed(0, 1);
  const stays = paused.loaded();
  check('10.8 el que el usuario pauso sigue en pausa, y si la direccion nueva tambien falla no se pierde por donde iba',
    byUser === true && JSON.stringify(stays) === '{"time":30,"rate":1,"running":false}', JSON.stringify({ byUser, stays }));
}

console.log(failures === 0 ? '\nTodo bien.' : `\n${failures} fallo(s).`);
process.exit(failures === 0 ? 0 : 1);
