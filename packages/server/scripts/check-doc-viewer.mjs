/**
 * Chequeo del visor de documentos de Archivos y Planes (Hito 40, §6.31).
 *
 *   npx tsx scripts/check-doc-viewer.mjs
 *
 * Lo que se rompe sin verse:
 *
 *  - **Las pestañas de documentos.** Abrir dos veces el mismo no lo duplica, el
 *    tope cierra el que hace mas que no se mira y nunca el que se acaba de
 *    abrir, cerrar el activo muestra el vecino, y cada pestana de proyecto
 *    tiene las suyas: ir a otro proyecto y volver no cierra nada.
 *  - **Lo guardado para F5** se lee con desconfianza: un valor roto o tocado no
 *    tira la pagina, y lo de una pestana que ya no esta se olvida.
 *  - **La busqueda**: sin distinguir mayusculas, sin cambiar el largo del texto
 *    (las posiciones se usan para marcar en la pagina) y a traves de los trozos
 *    en que el resaltador parte una linea.
 *  - **Un enlace de un .md** abre otro documento del proyecto, y nunca algo de
 *    afuera.
 *  - **Si cambio en el disco** (Hito 65): que aviso corresponde a cada estado,
 *    nada mientras se edita, y la cache que no relee lo que no cambio.
 *
 * Puro: no carga React, ni un navegador, ni el servidor.
 */

const tabs = await import('../../web/src/doc-tabs.ts');
const search = await import('../../web/src/doc-search.ts');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures++;
};
const json = (value) => JSON.stringify(value);
const keys = (strip) => strip.docs.map((doc) => doc.key).join(',');

// --- 1. Las pestanas de una solapa --------------------------------------------
{
  const { EMPTY_STRIP, openDoc, closeDoc, selectDoc, showList, setDocMode, MAX_OPEN_DOCS } = tabs;
  let strip = openDoc(EMPTY_STRIP, { key: 'a.md', title: 'a.md' });
  strip = openDoc(strip, { key: 'b.md', title: 'b.md' });
  check('1.1 abrir agrega al final y lo muestra', keys(strip) === 'a.md,b.md' && strip.active === 'b.md');
  strip = openDoc(strip, { key: 'a.md', title: 'a.md' });
  check('1.2 abrir uno que ya esta no lo duplica: lo trae al frente', keys(strip) === 'a.md,b.md' && strip.active === 'a.md');
  check('1.3 la lista se ve sin cerrar nada', json(showList(strip)) === json({ ...strip, active: null }));
  const listed = showList(strip);
  check('1.4 elegir una pestana desde la lista la muestra', selectDoc(listed, 'b.md').active === 'b.md');
  check('1.5 elegir una que no esta no cambia nada', json(selectDoc(listed, 'zzz')) === json(listed));

  let three = openDoc(openDoc(openDoc(EMPTY_STRIP, { key: 'x', title: 'x' }), { key: 'y', title: 'y' }), { key: 'z', title: 'z' });
  three = selectDoc(three, 'y');
  const closedActive = closeDoc(three, 'y');
  check('1.6 cerrar la activa muestra la que queda en su lugar', keys(closedActive) === 'x,z' && closedActive.active === 'z');
  const closedLast = closeDoc(selectDoc(three, 'z'), 'z');
  check('1.7 cerrar la ultima, activa, muestra la anterior', closedLast.active === 'y');
  const closedOther = closeDoc(three, 'x');
  check('1.8 cerrar otra no cambia la que se ve', closedOther.active === 'y' && keys(closedOther) === 'y,z');
  const closedAll = closeDoc(closeDoc(closeDoc(three, 'x'), 'y'), 'z');
  check('1.9 sin documentos, se ve la lista', closedAll.docs.length === 0 && closedAll.active === null);

  let full = EMPTY_STRIP;
  for (let index = 1; index <= MAX_OPEN_DOCS; index++) full = openDoc(full, { key: `d${index}`, title: `d${index}` });
  full = selectDoc(full, 'd1');
  full = openDoc(full, { key: 'nuevo', title: 'nuevo' });
  check(`1.10 pasado el tope (${MAX_OPEN_DOCS}) se cierra el que hace mas que no se mira, no el primero`,
    full.docs.length === MAX_OPEN_DOCS && !keys(full).split(',').includes('d2') && keys(full).includes('d1') && full.active === 'nuevo',
    keys(full));
  check('1.11 el modo de un .md se guarda en su pestana', setDocMode(full, 'nuevo', 'source').docs.find((doc) => doc.key === 'nuevo')?.mode === 'source');
}

// --- 2. Cada pestana de proyecto tiene las suyas ----------------------------------
{
  const { EMPTY_DOC_TABS, stripOf, withStrip, openDoc, pruneTerminals } = tabs;
  let state = withStrip(EMPTY_DOC_TABS, 't1', 'file', openDoc(stripOf(EMPTY_DOC_TABS, 't1', 'file'), { key: 'src/a.ts', title: 'a.ts' }));
  state = withStrip(state, 't1', 'plan', openDoc(stripOf(state, 't1', 'plan'), { key: 'cli:plan.md', title: 'plan' }));
  state = withStrip(state, 't2', 'file', openDoc(stripOf(state, 't2', 'file'), { key: 'README.md', title: 'README.md' }));
  check('2.1 los archivos y los planes de una pestana van por separado',
    keys(stripOf(state, 't1', 'file')) === 'src/a.ts' && keys(stripOf(state, 't1', 'plan')) === 'cli:plan.md');
  check('2.2 otra pestana de proyecto tiene los suyos, y no toca los de la primera',
    keys(stripOf(state, 't2', 'file')) === 'README.md' && keys(stripOf(state, 't1', 'file')) === 'src/a.ts');
  check('2.3 una pestana sin nada abierto da una tira vacia', stripOf(state, 't9', 'file').docs.length === 0);
  const pruned = pruneTerminals(state, ['t2']);
  check('2.4 lo de una pestana cerrada se olvida', stripOf(pruned, 't1', 'file').docs.length === 0 && keys(stripOf(pruned, 't2', 'file')) === 'README.md');
  check('2.5 sin pestanas en la lista no se olvida nada (todavia no llego)', json(pruneTerminals(state, [])) === json(state));
}

// --- 2b. Lo que sigue abierto, para soltar el contenido de lo que no --------------
{
  const { EMPTY_DOC_TABS, stripOf, withStrip, openDoc, liveDocIds, docId, MAX_OPEN_DOCS } = tabs;
  let strip = stripOf(EMPTY_DOC_TABS, 't1', 'file');
  for (let index = 0; index <= MAX_OPEN_DOCS; index++) strip = openDoc(strip, { key: `f${index}`, title: `f${index}` });
  const state = withStrip(withStrip(EMPTY_DOC_TABS, 't1', 'file', strip), 't1', 'plan', openDoc(stripOf(EMPTY_DOC_TABS, 't1', 'plan'), { key: 'cli:p.md', title: 'p' }));
  const live = liveDocIds(state);
  check('2.6 lo que el tope cerro ya no esta entre lo abierto: su contenido se suelta',
    !live.has(docId('t1', 'file', 'f0')) && live.has(docId('t1', 'file', `f${MAX_OPEN_DOCS}`)) && live.has(docId('t1', 'plan', 'cli:p.md')) &&
      live.size === MAX_OPEN_DOCS + 1);
}

// --- 3. Lo guardado para F5 -------------------------------------------------------
{
  const { EMPTY_DOC_TABS, stripOf, withStrip, openDoc, serializeDocTabs, parseDocTabs, MAX_OPEN_DOCS } = tabs;
  const state = withStrip(EMPTY_DOC_TABS, 't1', 'file', openDoc(stripOf(EMPTY_DOC_TABS, 't1', 'file'), { key: 'docs/x.md', title: 'x.md' }));
  const back = parseDocTabs(serializeDocTabs(state));
  check('3.1 ida y vuelta', json(stripOf(back, 't1', 'file')) === json(stripOf(state, 't1', 'file')));
  check('3.2 un valor roto se lee como vacio', json(parseDocTabs('{no es json')) === json(EMPTY_DOC_TABS) && json(parseDocTabs('[1,2]')) === json(EMPTY_DOC_TABS));
  const tampered = parseDocTabs(JSON.stringify({
    t1: { file: { docs: [{ key: 'ok.md', title: 'ok' }, { key: '', title: 'vacia' }, { key: 5, title: 'numero' }, 'basura'], active: 'no-esta' }, plan: 'x' },
    t2: null,
  }));
  check('3.3 lo que no tiene forma se descarta sin llevarse lo demas',
    keys(stripOf(tampered, 't1', 'file')) === 'ok.md' && stripOf(tampered, 't1', 'file').active === null && stripOf(tampered, 't1', 'plan').docs.length === 0,
    json(tampered));
  const many = { t1: { file: { docs: Array.from({ length: 30 }, (_, index) => ({ key: `f${index}`, title: `f${index}` })), active: null } } };
  check(`3.4 nunca mas de ${MAX_OPEN_DOCS} por tira, aunque el guardado traiga mas`, stripOf(parseDocTabs(JSON.stringify(many)), 't1', 'file').docs.length === MAX_OPEN_DOCS);
  const longKey = { t1: { file: { docs: [{ key: 'x'.repeat(5_000), title: 'larga' }], active: null } } };
  check('3.5 una ruta absurda no se lee', stripOf(parseDocTabs(JSON.stringify(longKey)), 't1', 'file').docs.length === 0);
}

// --- 4. La busqueda en el documento -----------------------------------------------
{
  const { foldForSearch, findMatches, locateOffset, stepIndex } = search;
  check('4.1 sin distinguir mayusculas', json(findMatches('Hola hola HOLA', 'hola')) === json([0, 5, 10]));
  check('4.2 sin solaparse', json(findMatches('aaaa', 'aa')) === json([0, 2]));
  check('4.3 sin aguja no hay coincidencias', findMatches('texto', '').length === 0);
  const tricky = 'İstanbul ß ǅ';
  check('4.4 doblar no cambia el largo (las posiciones marcan en la pagina)', foldForSearch(tricky).length === tricky.length);
  // "const foo" partido por el resaltador en tres nodos: "const", " ", "foo = 1"
  const nodes = ['const', ' ', 'foo = 1'];
  const ends = [];
  let total = 0;
  for (const node of nodes) ends.push((total += node.length));
  const [start] = findMatches(nodes.join(''), 'const foo');
  check('4.5 una coincidencia que cruza trozos empieza en el primero',
    json(locateOffset(ends, start, 'start')) === json({ node: 0, offset: 0 }));
  check('4.6 y termina en el ultimo', json(locateOffset(ends, start + 'const foo'.length, 'end')) === json({ node: 2, offset: 3 }));
  check('4.7 un final justo en el borde de un trozo queda en ese trozo, no en el siguiente',
    json(locateOffset(ends, 5, 'end')) === json({ node: 0, offset: 5 }) && json(locateOffset(ends, 5, 'start')) === json({ node: 1, offset: 0 }));
  check('4.8 Enter y Mayus+Enter dan la vuelta', stepIndex(2, 3, 1) === 0 && stepIndex(0, 3, -1) === 2 && stepIndex(0, 0, 1) === 0);
}

// --- 5. Los enlaces de un .md -------------------------------------------------------
{
  const { resolveDocLink, isMarkdownPath } = search;
  check('5.1 relativo a la carpeta del documento', resolveDocLink('docs/plan.md', 'ref-x.md') === 'docs/ref-x.md');
  check('5.2 con ./ y ../ dentro del proyecto', resolveDocLink('docs/a/plan.md', './b.md') === 'docs/a/b.md' && resolveDocLink('docs/plan.md', '../README.md') === 'README.md');
  check('5.3 sin el ancla ni la consulta', resolveDocLink('plan.md', 'otro.md#seccion') === 'otro.md' && resolveDocLink('plan.md', 'otro.md?x=1') === 'otro.md');
  check('5.4 nada que salga del proyecto, ni absoluto, ni una direccion, ni un ancla sola',
    resolveDocLink('plan.md', '../afuera.md') === null && resolveDocLink('docs/plan.md', '../../afuera.md') === null &&
      resolveDocLink('plan.md', '/etc/passwd') === null && resolveDocLink('plan.md', 'C:/x.md') === null &&
      resolveDocLink('plan.md', '\\\\server\\share\\x.md') === null && resolveDocLink('plan.md', 'https://example.com/x.md') === null &&
      resolveDocLink('plan.md', 'mailto:alguien') === null && resolveDocLink('plan.md', '#arriba') === null);
  check('5.5 los espacios codificados se leen', resolveDocLink('plan.md', 'mi%20nota.md') === 'mi nota.md');
  check('5.7 lo codificado se mira despues de decodificar: ni una unidad, ni una raiz, ni subir afuera',
    resolveDocLink('README.md', 'C%3A/Windows/win.ini') === null && resolveDocLink('x.md', '%2Fetc%2Fpasswd') === null &&
      resolveDocLink('docs/a.md', '..%2F..%2Fafuera.md') === null && resolveDocLink('a.md', 'b%5C..%5C..%5Cafuera.md') === null);
  check('5.8 ningun tramo con dos puntos (una unidad o un flujo alterno de Windows)',
    resolveDocLink('a.md', 'notas.md:oculto') === null && resolveDocLink('a.md', 'sub/C:x.md') === null);
  check('5.6 que es Markdown: por la extension', isMarkdownPath('docs/x.md') && isMarkdownPath('X.MARKDOWN') && !isMarkdownPath('x.mdx.ts') && !isMarkdownPath('md'));
}

// --- 6. Las rutas que nombra el hilo (§6.33, 13-10-2026) -----------------------------
//
// El agente nombra un archivo del proyecto y un clic lo abre en Archivos. Lo
// que se rompe sin verse: que el cliente le pregunte al servidor por algo de
// afuera del proyecto, que cada palabra entre acentos graves sea un pedido, o
// que una ruta que el servidor no confirmo se vuelva enlace.
{
  const paths = await import('../../web/src/project-paths.ts');
  const shared = await import('@agent-workbench/shared');
  const { readFileSync } = await import('node:fs');
  const win = { cwd: 'D:\\Mi Proyecto', platform: 'win32' };
  const codexWin = { ...win, agent: 'codex' };
  const posix = { cwd: '/home/ana/proyecto', platform: 'linux' };
  const of = (mention, root = win) => paths.projectPathOf(mention, root);

  check('6.1 una relativa, con cualquiera de las dos barras y sin el ./ de adelante',
    of('apps/mobile/store/listing.md') === 'apps/mobile/store/listing.md' && of('src\\app\\main.ts') === 'src/app/main.ts' &&
      of('./docs/guia.md') === 'docs/guia.md');
  check('6.2 sin la linea ni el ancla: src/app.ts:12, :12:5, :12-20 y #L12',
    of('src/app.ts:12') === 'src/app.ts' && of('src/app.ts:12:5') === 'src/app.ts' && of('src/app.ts:12-20') === 'src/app.ts' &&
      of('src/app.ts#L12-L20') === 'src/app.ts');
  check('6.3 entre comillas, como la deja el boton del arbol, y con el @ de una mencion',
    of('"D:\\Mi Proyecto\\docs\\guia.md"') === 'docs/guia.md' && of('@src/app.ts') === 'src/app.ts');
  check('6.4 una absoluta vale solo si cae dentro del proyecto; en Windows, sin distinguir mayusculas',
    of('D:\\Mi Proyecto\\docs\\guia.md') === 'docs/guia.md' && of('d:/mi proyecto/docs/guia.md') === 'docs/guia.md' &&
      of('D:\\Otro\\docs\\guia.md') === null && of('C:\\Windows\\win.ini') === null && of('\\\\servidor\\share\\x.md') === null &&
      of('D:\\Mi Proyecto Dos\\x.md') === null && of('D:\\Mi Proyecto') === null);
  check('6.5 fuera de Windows: una absoluta de adentro vale, distinguiendo mayusculas; una con unidad, no',
    of('/home/ana/proyecto/src/a.ts', posix) === 'src/a.ts' && of('/home/ana/Proyecto/src/a.ts', posix) === null &&
      of('/etc/passwd', posix) === null && of('C:/x/a.ts', posix) === null);
  check('6.6 en Windows, una que empieza con / no se adivina', of('/d/Mi Proyecto/src/a.ts') === null && of('/src/a.ts') === null);
  check('6.C1 una ruta Codex /D:/ dentro del proyecto se normaliza con contención',
    of('/D:/Mi Proyecto/docs/voz evidencia.md', codexWin) === 'docs/voz evidencia.md' &&
      of('/D:/Otro/docs/voz evidencia.md', codexWin) === null &&
      of('/c:/Mi Proyecto/docs/voz evidencia.md', codexWin) === null &&
      of('/D:/Mi Proyecto/docs/voz evidencia.md', { ...win, agent: 'claude-code' }) === null);
  check('6.7 nada que salga con .., ni el home, ni una direccion, ni un patron, ni una opcion',
    of('../afuera/x.md') === null && of('docs/../../x.md') === null && of('~/notas/x.md') === null &&
      of('https://example.com/a/b.md') === null && of('src/**/*.ts') === null && of('--force/x.md') === null &&
      of('a.md\nb.md') === null && of('sub/C:x.md') === null);
  check('6.8 un .. que se queda adentro se resuelve', of('docs/a/../guia.md') === 'docs/guia.md');
  check('6.9 una palabra sola sin extension no se pregunta; un archivo de la raiz, si',
    of('main') === null && of('README') === null && of('npm run build') === null && of('localhost:3000') === null &&
      of('README.md') === 'README.md' && of('.gitignore') === '.gitignore' && of('package.json:5') === 'package.json');
  check('6.10 vacia, o mas larga de lo que el servidor acepta, no', of('') === null && of('   ') === null &&
    of(`src/${'x'.repeat(shared.FILES_CHECK_MAX_PATH_CHARS)}.ts`) === null);

  const link = (href, root = win) => paths.projectLinkPathOf(href, root);
  check('6.11 el destino de un enlace: sin ancla ni consulta, y decodificado',
    link('docs/mi%20guia.md#pasos') === 'docs/mi guia.md' && link('docs/guia.md?x=1') === 'docs/guia.md');
  check('6.C2 el enlace Codex entre angulos acepta espacios y ruta /D:/',
    link('</D:/Mi Proyecto/docs/voz evidencia.md>', codexWin) === 'docs/voz evidencia.md' &&
      link('/D:/Mi%20Proyecto/docs/voz%20evidencia.md', codexWin) === 'docs/voz evidencia.md');
  check('6.12 un enlace con esquema, una unidad codificada o un ancla sola no son del proyecto',
    link('mailto:alguien') === null && link('file:///etc/passwd') === null && link('C%3A/Windows/win.ini') === null &&
      link('#arriba') === null && link('..%2F..%2Fafuera.md') === null && link('%E0%A4%A') === null);

  check('6.31 un file:/// de adentro del proyecto es ese archivo: asi los nombra Antigravity (§12.21)',
    link('file:///D:/Mi%20Proyecto/docs/guia.md') === 'docs/guia.md' && link('file:///d:/mi proyecto/src/app.ts#L3-L9') === 'src/app.ts' &&
      link('file:///d%3A/Mi%20Proyecto/docs/guia.md') === 'docs/guia.md' && link('file://D:/Mi%20Proyecto/docs/guia.md') === 'docs/guia.md' &&
      link('file:///home/ana/proyecto/src/a.ts', posix) === 'src/a.ts', json(link('file:///D:/Mi%20Proyecto/docs/guia.md')));
  check('6.32 y uno de afuera, de otra maquina o que sale con .. no se pregunta',
    link('file:///C:/Users/ana/.cli/brain/1/plan.md') === null && link('file:///D:/Mi%20Proyecto%20Dos/x.md') === null && link('file://servidor/Mi%20Proyecto/x.md') === null &&
      link('file:///D:/Mi%20Proyecto/../x.md') === null && link('file:///D:/Mi%20Proyecto') === null && link('file:///etc/passwd', posix) === null &&
      link('file:docs/guia.md') === null && link('file:///C:/proyecto/a.ts', posix) === null);
  check('6.33 los candidatos de un mensaje de Antigravity, con los espacios sin codificar',
    json(paths.pathCandidates('Creé [guia.md](file:///D:/Mi Proyecto/docs/guia.md) y **[app.ts](file:///D:/Mi%20Proyecto/src/app.ts#L1)**.', win)) === json(['docs/guia.md', 'src/app.ts']));

  const text = [
    'Los pasos estan en `docs/guia.md` y en [la lista](apps/mobile/notes.md#L3).',
    'Corre `pnpm build`, mira `src/app.ts:12` y otra vez `docs/guia.md`.',
    'Texto suelto con barras, src/suelto.ts, no cuenta. Tampoco https://example.com/x.md',
    '```',
    'npm run dev',
    '```',
  ].join('\n');
  check('6.13 los candidatos de un texto: lo que va entre acentos graves y los enlaces, sin repetir',
    json(paths.pathCandidates(text, win)) === json(['docs/guia.md', 'src/app.ts', 'apps/mobile/notes.md']), json(paths.pathCandidates(text, win)));
  check('6.C3 el mensaje Codex deja el destino completo como candidato para Archivos',
    json(paths.pathCandidates('Quedo [la evidencia](</D:/Mi Proyecto/docs/voz evidencia.md>).', codexWin)) ===
      json(['docs/voz evidencia.md']));

  const known = new Map([['docs/guia.md', 'file'], ['docs/plan.md', null], ['docs/capturas', 'directory']]);
  check('6.14 se pregunta lo que no se conoce y lo que antes no estaba; lo que ya esta, o va en camino, no',
    json(paths.pathsToCheck(['docs/guia.md', 'docs/plan.md', 'docs/capturas', 'src/a.ts', 'src/b.ts'], known, new Set(['src/b.ts']))) ===
      json(['docs/plan.md', 'src/a.ts']));
  const after = paths.withChecked(known, ['docs/plan.md', 'src/a.ts'], ['docs/plan.md'], []);
  check('6.15 la respuesta dice de cada ruta pedida si esta: lo que no volvio, no esta',
    after.get('docs/plan.md') === 'file' && after.get('src/a.ts') === null && after.get('docs/guia.md') === 'file' && known.get('docs/plan.md') === null);

  // Una carpeta que nombra el agente se abre en el explorador del sistema (23-10-2026).
  check('6.24 una carpeta, absoluta o relativa, con la barra del final o sin ella',
    of('D:\\Mi Proyecto\\mobile\\store\\capturas\\') === 'mobile/store/capturas' && of('mobile/store/capturas/') === 'mobile/store/capturas' &&
      of('mobile\\store\\capturas') === 'mobile/store/capturas');
  check('6.25 una palabra sola con la barra del final es una carpeta, y se pregunta; sin la barra, sigue sin preguntarse',
    of('docs/') === 'docs' && of('docs\\') === 'docs' && of('docs') === null &&
      of('/') === null && of('./') === null && of('D:\\Mi Proyecto\\') === null);
  check('6.28 la carpeta de la captura del usuario sale de su mensaje',
    json(paths.pathCandidates('Están en `D:\\Mi Proyecto\\mobile\\store\\capturas\\`.', win)) === json(['mobile/store/capturas']));
  const withFolders = paths.withChecked(new Map(), ['mobile/store/capturas', 'src/a.ts', 'nada.md'], ['src/a.ts'], ['mobile/store/capturas']);
  check('6.26 la respuesta distingue un archivo de una carpeta; lo que no volvio en ninguna, no esta',
    withFolders.get('mobile/store/capturas') === 'directory' && withFolders.get('src/a.ts') === 'file' && withFolders.get('nada.md') === null,
    json([...withFolders]));
  check('6.27 un servidor anterior no manda las carpetas: ninguna es carpeta',
    paths.withChecked(new Map(), ['docs'], [], undefined).get('docs') === null);

  // El protocolo.
  const many = Array.from({ length: shared.FILES_CHECK_MAX_PATHS + 20 }, (_, index) => `src/f${index}.ts`);
  const parsed = shared.parseClientMessage(json({ type: 'files.check', terminalId: 't1', requestId: 'r1', paths: ['a.md', 7, '', 'x'.repeat(shared.FILES_CHECK_MAX_PATH_CHARS + 1), 'b.md'] }));
  check('6.16 files.check: lo que no tiene forma se descarta solo, sin invalidar el pedido',
    json(parsed) === json({ type: 'files.check', terminalId: 't1', requestId: 'r1', paths: ['a.md', 'b.md'] }), json(parsed));
  check('6.17 y pasado el tope, el resto tampoco',
    shared.parseClientMessage(json({ type: 'files.check', terminalId: 't1', requestId: 'r1', paths: many })).paths.length === shared.FILES_CHECK_MAX_PATHS);
  check('6.18 sin pestana, sin eco o sin lista, no es un pedido',
    shared.parseClientMessage(json({ type: 'files.check', requestId: 'r', paths: [] })) === null &&
      shared.parseClientMessage(json({ type: 'files.check', terminalId: 't', paths: [] })) === null &&
      shared.parseClientMessage(json({ type: 'files.check', terminalId: 't', requestId: 'r' })) === null);
  check('6.19 files.checked se lee con su eco, y sin las carpetas de un servidor anterior no hay ninguna',
    json(shared.parseServerMessage(json({ type: 'files.checked', terminalId: 't1', requestId: 'r1', existing: ['a.md'] }))) ===
      json({ type: 'files.checked', terminalId: 't1', requestId: 'r1', existing: ['a.md'], directories: [] }) &&
      json(shared.parseServerMessage(json({ type: 'files.checked', terminalId: 't1', requestId: 'r1', existing: [], directories: ['docs'] }))) ===
        json({ type: 'files.checked', terminalId: 't1', requestId: 'r1', existing: [], directories: ['docs'] }) &&
      shared.parseServerMessage(json({ type: 'files.checked', terminalId: 't1', existing: [] })) === null);
  const hello = (extra) => shared.parseServerMessage(json({ type: 'hello', protocolVersion: shared.PROTOCOL_VERSION, agents: [], defaultAgent: null, platform: 'win32', defaultCwd: 'D:\\x', shellName: null, ...extra }));
  check('6.20 un servidor anterior no dice fileCheck, y la pagina no pregunta', hello({}).fileCheck === false && hello({ fileCheck: true }).fileCheck === true);

  // El cableado, leido como texto.
  const hook = readFileSync(new URL('../../web/src/useFileLinks.ts', import.meta.url), 'utf8');
  const view = readFileSync(new URL('../../web/src/ConversationView.tsx', import.meta.url), 'utf8');
  const socket = readFileSync(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
  check('6.21 solo es enlace lo que el servidor confirmo, y solo se pregunta con el servidor que contesta',
    hook.includes("if (kind === 'file') return { open: () => onOpen(path), explorer: false };") &&
      /if \(!enabled \|\| terminalId === null \|\| cwd\.length === 0\) return;/.test(hook));
  check('6.22 solo el texto del agente: lo del usuario se muestra tal cual',
    hook.includes("if (event.role !== 'assistant') continue;") && /<Markdown\s+text=\{part\.text\}\s+needle=\{needle\}\s+codeLink=\{fileLinks\?\.code\}\s+localLink=\{fileLinks\?\.link\}/.test(view));
  check('6.23 el servidor anuncia que contesta, y contesta por el guardia de rutas',
    socket.includes('fileCheck: true,') && socket.includes('await existingPaths(cwd, message.paths, await folders)'));

  // Una carpeta se abre en el explorador del sistema: el de la PC, nunca desde un equipo remoto.
  const app = readFileSync(new URL('../../web/src/App.tsx', import.meta.url), 'utf8');
  const remote = readFileSync(new URL('../src/remote-access.ts', import.meta.url), 'utf8');
  check('6.29 una carpeta abre el explorador solo sin acceso remoto, y el servidor le niega files.reveal a un remoto',
    app.includes('onOpenFolder: remoteClient ? null : revealPath') &&
      hook.includes("if (kind === 'directory' && onOpenFolder !== null) return { open: () => onOpenFolder(path), explorer: true };") &&
      remote.includes("'files.reveal',"));
  check('6.30 y abrirla pasa por el guardia de rutas y nunca abre la carpeta de una CLI',
    /case 'files\.reveal':[\s\S]{0,400}resolveInside\(cwd, message\.path, \{ mustExist: true \}\)[\s\S]{0,300}\(await folders\)\.contains\(absolute\)/.test(socket));

  // --- Lo de afuera y las imagenes (§6.33.1, 21-12-2026) ---
  //
  // El agente deja la ruta de una captura en la temporal y el hilo la muestra;
  // una carpeta o un archivo de afuera se abre en el explorador. Lo que se
  // rompe sin verse: que una ruta de red pase, que algo del proyecto se lea
  // como de afuera, que la pagina y el servidor numeren distinto las rutas de un
  // mensaje, o que la pagina mande una ruta en vez de un mensaje.
  const out = (mention, root = win) => shared.outsidePathOf(mention, root);
  check('6.40 una absoluta de afuera, en la forma de Windows: con la unidad en mayuscula y \\',
    out('C:\\Users\\ana\\AppData\\Local\\Temp\\claude\\x\\scratchpad\\captura.png') === 'C:\\Users\\ana\\AppData\\Local\\Temp\\claude\\x\\scratchpad\\captura.png' &&
      out('c:/Users/ana/fotos/') === 'C:\\Users\\ana\\fotos' && out('"C:\\Otro\\informe final.pdf"') === 'C:\\Otro\\informe final.pdf' &&
      out('C:\\Otro\\app.ts:12') === 'C:\\Otro\\app.ts' && out('D:\\Otro\\a\\..\\b.png') === 'D:\\Otro\\b.png');
  check('6.41 lo del proyecto, el proyecto mismo, lo relativo, una unidad sola, el home y una ruta de red no son de afuera',
    out('D:\\Mi Proyecto\\docs\\a.png') === null && out('d:/mi proyecto/x.png') === null && out('D:\\Mi Proyecto') === null &&
      out('D:\\Mi Proyecto\\') === null && out('docs/a.png') === null && out('C:\\') === null && out('~/x.png') === null &&
      out('\\\\servidor\\share\\x.png') === null && out('//servidor/share/x.png') === null && out('\\\\?\\C:\\x.png') === null &&
      out('C:\\x\\a.png:oculto') === null && out('C:\\x\\..\\..\\..') === null && out('https://ejemplo.com/a.png') === null);
  check('6.42 fuera de Windows: absoluta con /, nunca // ni una unidad',
    out('/home/ana/fotos/a.png', posix) === '/home/ana/fotos/a.png' && out('/home/ana/proyecto/a.png', posix) === null &&
      out('//servidor/a.png', posix) === null && out('C:/x/a.png', posix) === null && out('/', posix) === null);
  check('6.43 la de Codex, /D:/, afuera del proyecto',
    out('/D:/Otro/captura.png', codexWin) === 'D:\\Otro\\captura.png' && out('/D:/Otro/captura.png', win) === null);

  const mention = (value, root = win) => shared.namedMentionOf(value, root);
  check('6.44 que interesa mostrar o abrir: cualquier cosa de afuera, y del proyecto solo una imagen o un .mp4',
    json(mention('C:\\Otro\\x.mp4')) === json({ place: 'outside', path: 'C:\\Otro\\x.mp4' }) &&
      json(mention('media/foto.PNG')) === json({ place: 'project', path: 'media/foto.PNG' }) &&
      json(mention('D:\\Mi Proyecto\\media\\foto.jpg')) === json({ place: 'project', path: 'media/foto.jpg' }) &&
      json(mention('videos/demo.MP4')) === json({ place: 'project', path: 'videos/demo.MP4' }) &&
      mention('src/app.ts') === null && mention('main') === null && mention('media/dibujo.svg') === null &&
      mention('videos/demo.mov') === null && mention('videos/demo.webm') === null && mention('videos/demo.mp4.txt') === null);
  check('6.45 el destino de un enlace: un file:/// de afuera y una ruta con unidad',
    json(shared.namedLinkMentionOf('file:///C:/Users/ana/Temp/captura%201.png', win)) === json({ place: 'outside', path: 'C:\\Users\\ana\\Temp\\captura 1.png' }) &&
      json(shared.namedLinkMentionOf('<C:/Otro/a b.png>', win)) === json({ place: 'outside', path: 'C:\\Otro\\a b.png' }) &&
      shared.namedLinkMentionOf('https://ejemplo.com/a.png', win) === null && shared.namedLinkMentionOf('file://servidor/a.png', win) === null);

  const message = [
    'La captura quedo en `C:\\Temp\\claude\\s\\1\\scratchpad\\antes.png` y [la otra](C:/Temp/despues.png).',
    'Tambien en `c:\\temp\\claude\\s\\1\\scratchpad\\ANTES.png` (la misma), `media/foto.png`, `src/app.ts` y `C:\\Temp\\salida\\`.',
  ].join('\n');
  check('6.46 las rutas de un mensaje: primero lo de acentos graves, despues los enlaces, sin repetir (en Windows sin mayusculas)',
    json(shared.namedPathsOf(message, win)) === json([
      { place: 'outside', path: 'C:\\Temp\\claude\\s\\1\\scratchpad\\antes.png' },
      { place: 'project', path: 'media/foto.png' },
      { place: 'outside', path: 'C:\\Temp\\salida' },
      { place: 'outside', path: 'C:\\Temp\\despues.png' },
    ]), json(shared.namedPathsOf(message, win)));
  const crowded = Array.from({ length: shared.NAMED_PATHS_MAX + 5 }, (_, index) => `\`C:\\x\\f${index}.png\``).join(' ');
  check('6.47 con tope por mensaje', shared.namedPathsOf(crowded, win).length === shared.NAMED_PATHS_MAX);
  check('6.48 la misma clave para la misma ruta, en Windows sin mayusculas',
    shared.namedMentionKey({ place: 'outside', path: 'C:\\A\\b.png' }, 'win32') === shared.namedMentionKey({ place: 'outside', path: 'C:\\a\\B.PNG' }, 'win32') &&
      shared.namedMentionKey({ place: 'outside', path: '/a/b.png' }, 'linux') !== shared.namedMentionKey({ place: 'outside', path: '/A/b.png' }, 'linux') &&
      shared.namedMentionKey({ place: 'project', path: 'a.png' }, 'win32') !== shared.namedMentionKey({ place: 'outside', path: 'a.png' }, 'win32'));

  const placed = paths.assignToFirst([['k1'], [], ['k2', 'k1']], [{ key: 'k1' }, { key: 'k2' }, { key: 'k3' }]);
  check('6.49 cada imagen va con el primer bloque que la nombra; la que ninguno nombra, al final',
    json(placed) === json({ placed: [[{ key: 'k1' }], [], [{ key: 'k2' }]], rest: [{ key: 'k3' }] }), json(placed));

  // El protocolo: mensajes y posiciones, nunca rutas.
  const client = (message) => shared.parseClientMessage(json(message));
  const server = (message) => shared.parseServerMessage(json(message));
  const askMany = Array.from({ length: shared.FILES_NAMED_MAX_EVENTS + 5 }, (_, index) => `ev${index}`);
  const asked = client({ type: 'files.named', terminalId: 't1', requestId: 'r1', eventIds: ['a', 'a', 7, '', 'x'.repeat(shared.FILES_NAMED_MAX_EVENT_ID_CHARS + 1), 'b'] });
  check('6.50 files.named lleva ids de mensajes: sin repetir, sin los que no tienen forma, y con tope',
    json(asked) === json({ type: 'files.named', terminalId: 't1', requestId: 'r1', eventIds: ['a', 'b'] }) &&
      client({ type: 'files.named', terminalId: 't1', requestId: 'r1', eventIds: askMany }).eventIds.length === shared.FILES_NAMED_MAX_EVENTS &&
      client({ type: 'files.named', terminalId: 't1', requestId: 'r1' }) === null, json(asked));
  check('6.51 la miniatura y el explorador se piden por mensaje y posicion: una posicion fuera del tope, o una ruta, no pasan',
    json(client({ type: 'files.namedMedia', terminalId: 't1', requestId: 'r2', eventId: 'a', index: 3 })) ===
      json({ type: 'files.namedMedia', terminalId: 't1', requestId: 'r2', eventId: 'a', index: 3 }) &&
      client({ type: 'files.namedMedia', terminalId: 't1', requestId: 'r2', eventId: 'a', index: shared.NAMED_PATHS_MAX }) === null &&
      client({ type: 'files.namedMedia', terminalId: 't1', requestId: 'r2', eventId: 'a', index: 1.5 }) === null &&
      json(client({ type: 'files.namedReveal', terminalId: 't1', eventId: 'a', index: 0, path: 'C:\\Windows' })) ===
        json({ type: 'files.namedReveal', terminalId: 't1', eventId: 'a', index: 0 }) &&
      client({ type: 'files.namedReveal', terminalId: 't1', eventId: 'a', index: -1 }) === null);
  const confirmed = server({
    type: 'files.namedChecked', terminalId: 't1', requestId: 'r1',
    events: [
      { eventId: 'a', paths: [
        { index: 0, place: 'outside', path: 'C:\\x\\a.png', kind: 'image', replaced: true },
        { index: 1, place: 'outside', path: 'C:\\x', kind: 'directory', replaced: true },
        { index: 2, place: 'afuera', path: 'C:\\x', kind: 'file', replaced: false },
        { index: 3, place: 'outside', path: 'C:\\x\\b.exe', kind: 'ejecutable', replaced: false },
        { index: 4, place: 'project', path: 'videos/demo.mp4', kind: 'video', replaced: true },
        { index: 5, place: 'outside', path: 'C:\\x\\informe.pdf', kind: 'file', replaced: true },
      ] },
      { eventId: '', paths: [] },
    ],
  });
  check('6.52 files.namedChecked: lo que no se entiende se descarta solo, y replaced es solo de una imagen o un video',
    json(confirmed?.events) === json([{ eventId: 'a', paths: [
      { index: 0, place: 'outside', path: 'C:\\x\\a.png', kind: 'image', replaced: true },
      { index: 1, place: 'outside', path: 'C:\\x', kind: 'directory', replaced: false },
      { index: 4, place: 'project', path: 'videos/demo.mp4', kind: 'video', replaced: true },
      { index: 5, place: 'outside', path: 'C:\\x\\informe.pdf', kind: 'file', replaced: false },
    ] }]), json(confirmed));
  const mediaReady = { type: 'files.namedMediaReady', terminalId: 't1', requestId: 'r2', eventId: 'a', index: 0, url: '/api/files/media/' + 'a'.repeat(22) };
  check('6.53 files.namedMediaReady solo acepta una direccion de pase de este servidor',
    server(mediaReady)?.url === mediaReady.url && server({ ...mediaReady, url: 'file:///C:/x/a.png' })?.url === null &&
      server({ ...mediaReady, url: 'https://ejemplo.com/a.png' })?.url === null);
  check('6.54 un servidor anterior no dice namedPaths, y la pagina no pregunta', hello({}).namedPaths === false && hello({ namedPaths: true }).namedPaths === true);

  // El cableado, leido como texto.
  const viewSource = view;
  check('6.55 la pagina pregunta por mensajes solo con el servidor que contesta, y no depende de la solapa Archivos',
    app.includes('namedEnabled: namedPaths,') && /if \(!namedEnabled \|\| terminalId === null \|\| cwd\.length === 0\) return;/.test(hook) &&
      hook.includes("connection.send({ type: 'files.named', terminalId, requestId, eventIds });") && !/type: 'files\.reveal'/.test(hook));
  check('6.56 lo de afuera se abre por mensaje y posicion, solo lo que el servidor confirmo, y nunca desde un equipo remoto',
    hook.includes("if (mention === null || mention.place !== 'outside' || onOpenFolder === null) return null;") &&
      hook.includes("connection.send({ type: 'files.namedReveal', terminalId, eventId, index });") &&
      remote.includes("'files.namedReveal',"));
  const namedAs = (kind, index, replaced = false) => ({ index, place: 'outside', path: `C:\\x\\${kind}-${index}`, kind, replaced });
  const shown = paths.shownAsThumbnails([
    namedAs('image', 0), namedAs('image', 1, true), namedAs('video', 2), namedAs('video', 3, true), namedAs('file', 4), namedAs('directory', 5), namedAs('image', 6),
  ]);
  const manyShown = paths.shownAsThumbnails(Array.from({ length: 30 }, (_, index) => namedAs(index % 2 === 0 ? 'image' : 'video', index)));
  check('6.57 una miniatura solo de una imagen o un video que no cambio despues del mensaje, en su orden y con tope por mensaje',
    json(shown.map(({ kind, index }) => [kind, index])) === json([['image', 0], ['video', 2], ['image', 6]]) &&
      manyShown.length === 12 && manyShown[11].index === 11 && hook.includes('shownAsThumbnails(tab?.byEvent.get(eventId) ?? [])'), json(shown));
  check('6.58 el hilo las dibuja debajo del bloque que las nombra, y no en lo que escribio el usuario',
    viewSource.includes('const shownImages = mine ? NO_NAMED_IMAGES : (fileLinks?.imagesOf(event.eventId) ?? NO_NAMED_IMAGES);') &&
      viewSource.includes('afterBlocks={') && viewSource.includes('<NamedImages key={at} images={group} links={fileLinks} />'));
}

// --- 7. Editar un archivo (Hito 46, §6.36) ---------------------------------------------
{
  const { EMPTY_STRIP, openDoc, selectDoc, MAX_OPEN_DOCS } = tabs;
  const { editChanges, plainLineBreaks, CHANGES_GAP } = await import('../../web/src/edit-changes.ts');
  const { readFileSync } = await import('node:fs');

  let full = EMPTY_STRIP;
  for (let index = 1; index <= MAX_OPEN_DOCS; index++) full = openDoc(full, { key: `d${index}`, title: `d${index}` });
  full = selectDoc(full, 'd3');
  const kept = openDoc(full, { key: 'nuevo', title: 'nuevo' }, new Set(['d1', 'd2']));
  check('7.1 el tope no cierra uno con cambios sin guardar: cierra el siguiente que hace mas que no se mira',
    keys(kept).includes('d1') && keys(kept).includes('d2') && !keys(kept).includes('d4') && kept.docs.length === MAX_OPEN_DOCS, keys(kept));
  const allKept = openDoc(full, { key: 'otro', title: 'otro' }, new Set(full.docs.map((doc) => doc.key)));
  check('7.2 si todos tienen cambios, la tira pasa del tope antes que perder algo', allKept.docs.length === MAX_OPEN_DOCS + 1);

  const kinds = (lines) => lines.map((line) => (line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : line.kind === 'hunk' ? '~' : ' ') + line.text).join('|');
  const opened = 'A=1\nB=2\nC=3\nD=4\nE=5\nF=6\nG=7\n';
  check('7.3 sin cambios, la lista esta vacia', editChanges(opened, opened).length === 0);
  const changed = editChanges(opened, 'A=1\nB=22\nC=3\nD=4\nE=5\nF=6\nG=7\nH=8\n');
  check('7.4 solo las lineas que cambiaron, con una de contexto, y una marca donde se salta algo',
    kinds(changed) === ' A=1|-B=2|+B=22| C=3|~…| G=7|+H=8', kinds(changed));
  const swap = changed.find((line) => line.kind === 'added' && line.text === 'B=22');
  const gone = changed.find((line) => line.kind === 'removed');
  check('7.5 cada linea lleva su numero: la quitada el de lo que abriste, la agregada el de lo que escribiste',
    swap?.newLine === 2 && swap?.oldLine === null && gone?.oldLine === 2 && gone?.newLine === null);
  check('7.6 un archivo con CRLF no sale entero como cambiado',
    kinds(editChanges('A=1\r\nB=2\r\nC=3\r\n', 'A=1\nB=2\nC=33\n')) === ' B=2|-C=3|+C=33');
  check('7.7 los saltos se pasan como los deja el cuadro del navegador', plainLineBreaks('a\r\nb\rc\n') === 'a\nb\nc\n');
  check('7.8 lo agregado en el medio se ve entre sus vecinas, sin tocarlas',
    kinds(editChanges('a\nb\nc\nd\n', 'a\nb\nnueva\nc\nd\n')) === ' b|+nueva| c');
  check('7.9 la marca de salto es una linea de tramo, sin numeros', CHANGES_GAP.kind === 'hunk' && CHANGES_GAP.oldLine === null);

  const big = Array.from({ length: 4_000 }, (_, index) => `linea ${index}`);
  const rewritten = big.map((line, index) => (index % 2 === 0 ? `${line} cambiada` : line));
  const started = Date.now();
  const huge = editChanges(`${big.join('\n')}\n`, `${rewritten.join('\n')}\n`);
  const elapsed = Date.now() - started;
  check('7.10 un medio enorme no cuelga la pagina: sale como un bloque, y entero',
    elapsed < 2_000 && huge.filter((line) => line.kind === 'removed').length === 4_000 - 1 && huge.filter((line) => line.kind === 'added').length === 4_000 - 1,
    `${elapsed} ms, ${huge.length} lineas`);

  const viewer = readFileSync(new URL('../../web/src/DocumentViewer.tsx', import.meta.url), 'utf8');
  const documents = readFileSync(new URL('../../web/src/useDocuments.ts', import.meta.url), 'utf8');
  check('7.11 Ctrl+S guarda y Esc no descarta: el cuadro no mira Escape',
    /event\.key\.toLowerCase\(\) === 's'/.test(viewer) && !/Escape/.test(viewer.slice(viewer.indexOf('function FileEditor'))));
  check('7.12 lo que se edita no va a sessionStorage, y F5 con algo sin guardar pregunta',
    !/sessionStorage[^\n]*edit/i.test(documents) && documents.includes("window.addEventListener('beforeunload', onBeforeUnload)"));
}

// --- 8. Si el documento cambio en el disco (Hito 65, §6.31) -----------------------------
{
  const { readFileSync } = await import('node:fs');
  const { DOC_CHECK_INTERVAL_MS, docFreshness, nextDisk } = await import('../../web/src/doc-freshness.ts');
  const { DocVersions, HASHED_VERSION_MAX_BYTES, hashVersion, statVersion, versionOfRead } = await import('../src/doc-version.ts');
  const v = (version) => ({ state: 'version', version });
  const gone = { state: 'gone' };

  check('8.1 al dia, o sin preguntar todavia: nada',
    docFreshness('a', v('a'), undefined, false) === 'current' && docFreshness('a', undefined, undefined, false) === 'current');
  check('8.2 cambio: el aviso', docFreshness('a', v('b'), undefined, false) === 'changed');
  check('8.3 "Seguir con esta": la marca, para esa version', docFreshness('a', v('b'), v('b'), false) === 'older');
  check('8.4 si vuelve a cambiar, vuelve el aviso', docFreshness('a', v('c'), v('b'), false) === 'changed');
  check('8.5 ya no esta: el aviso; "Seguir con esta": la marca',
    docFreshness('a', gone, undefined, false) === 'gone' && docFreshness('a', gone, gone, false) === 'goneKept');
  check('8.6 vuelve con otra version despues de "ya no esta": el aviso; igual a lo que se ve: nada',
    docFreshness('a', v('d'), gone, false) === 'changed' && docFreshness('a', v('a'), gone, false) === 'current');
  check('8.7 mientras se edita, nada (§6.36)',
    docFreshness('a', v('b'), undefined, true) === 'current' && docFreshness('a', gone, undefined, true) === 'current');
  check('8.8 un documento sin version (un plan de Codex que no es un archivo) no avisa nunca',
    docFreshness(undefined, v('b'), undefined, false) === 'current');
  const previous = v('a');
  check('8.9 "no se pudo mirar" no cambia nada, y la misma respuesta devuelve lo mismo',
    nextDisk(previous, { state: 'unknown' }) === previous && nextDisk(previous, v('a')) === previous && nextDisk(previous, v('b'))?.version === 'b');
  check('8.10 pregunta cada 5 s', DOC_CHECK_INTERVAL_MS === 5_000);

  // La cache, con un disco de mentira que cuenta lecturas.
  const disk = new Map();
  const missing = () => Object.assign(new Error('no esta'), { code: 'ENOENT' });
  const fakeFs = {
    stat: async (file) => {
      const entry = disk.get(file);
      if (entry === undefined) throw missing();
      return { size: entry.content.length, mtimeMs: entry.mtimeMs, isFile: () => true };
    },
    readFile: async (file) => {
      const entry = disk.get(file);
      if (entry === undefined) throw missing();
      return entry.content;
    },
  };
  const versions = new DocVersions(fakeFs);
  disk.set('/p/a.md', { content: Buffer.from('uno'), mtimeMs: 1_000 });
  const first = await versions.check('/p/a.md');
  const second = await versions.check('/p/a.md');
  check('8.11 sin cambios no relee: un stat y nada mas',
    versions.reads === 1 && first.version === second.version && first.version === hashVersion(Buffer.from('uno')), `${versions.reads} lecturas`);
  disk.set('/p/a.md', { content: Buffer.from('uno'), mtimeMs: 2_000 });
  const touched = await versions.check('/p/a.md');
  check('8.12 el mismo contenido con otra fecha da la misma version: el agente que reescribe lo mismo no avisa',
    touched.version === first.version && versions.reads === 2);
  disk.set('/p/a.md', { content: Buffer.from('dos'), mtimeMs: 3_000 });
  check('8.13 otro contenido, otra version', (await versions.check('/p/a.md')).version !== first.version);
  disk.delete('/p/a.md');
  check('8.14 borrado: gone', (await versions.check('/p/a.md')).state === 'gone');
  const busy = new DocVersions({ stat: async () => { throw Object.assign(new Error('tomado'), { code: 'EBUSY' }); }, readFile: fakeFs.readFile });
  check('8.15 tomado por otro programa: unknown, no "ya no esta"', (await busy.check('/p/x')).state === 'unknown');
  disk.set('/p/grande.bin', { content: Buffer.alloc(HASHED_VERSION_MAX_BYTES + 1), mtimeMs: 5_000 });
  const before = versions.reads;
  const big = await versions.check('/p/grande.bin');
  check('8.16 uno de mas de 512 KB se mira por tamano y fecha, sin leerlo',
    versions.reads === before && big.version === statVersion({ size: HASHED_VERSION_MAX_BYTES + 1, mtimeMs: 5_000 }));
  const content = Buffer.from('hola');
  check('8.17 la version de lo que se mostro es la misma que la de preguntar',
    versionOfRead(content, true, { size: 4, mtimeMs: 1 }) === hashVersion(content) &&
      versionOfRead(content, false, { size: 9, mtimeMs: 1 }) === statVersion({ size: 9, mtimeMs: 1 }));

  const viewer = readFileSync(new URL('../../web/src/DocumentViewer.tsx', import.meta.url), 'utf8');
  const documents = readFileSync(new URL('../../web/src/useDocuments.ts', import.meta.url), 'utf8');
  check('8.18 el visor pregunta solo con la ventana enfocada y nunca mientras se edita',
    /document\.visibilityState === 'visible' && document\.hasFocus\(\)/.test(viewer) &&
      viewer.includes('const checkable = shownVersion !== undefined && onCheck !== undefined && !editing;') &&
      /checking\.current\.has\(id\) \|\| editsRef\.current\.has\(id\)/.test(documents));
  check('8.19 una respuesta de antes de que llegara otro contenido no se usa',
    /pending\.seq !== \(arrivals\.current\.get\(pending\.id\) \?\? 0\)/.test(documents));
  const preview = readFileSync(new URL('../../web/src/FilePreviewView.tsx', import.meta.url), 'utf8');
  check('8.21 un enlace del PDF pregunta antes de dejar la app, solo con el foco en el PDF; el marco va sin sandbox (no se dibuja)',
    /document\.activeElement !== frameRef\.current\) return;\s*event\.preventDefault\(\);/.test(preview) &&
      preview.includes('<iframe ref={frameRef} className="doc-media-pdf"') && !/<iframe[^>]*sandbox/.test(preview));
  check('8.20 avisa y no recarga solo: la version nueva se pide con un boton, y el visor nunca recarga por su cuenta',
    /freshness === 'changed'[\s\S]{0,300}onClick=\{onReload\}/.test(viewer) && !/onReload\(/.test(viewer));
  // 11-12-2026: el plan abierto pone su ruta en tu mensaje, como un archivo en Archivos.
  const plansPanel = readFileSync(new URL('../../web/src/PlansPanel.tsx', import.meta.url), 'utf8');
  check('8.23 el plan abierto trae el boton de poner su ruta en tu mensaje, solo con la lista de esta pestana y si es un archivo que existe',
    /const activePlan =\s*activeDoc !== null && view\.listFor === docs\.terminalId \? plans\.find\(\(plan\) => plan\.fileName === activeDoc\.key\) : undefined;/.test(plansPanel) &&
      /insertButton=\{\s*activePlan === undefined \? undefined : \(\s*<PlanInsertButton plan=\{activePlan\}/.test(plansPanel) &&
      /if \(!plan\.exists \|\| plan\.absolutePath\.length === 0\) return null;/.test(plansPanel) &&
      plansPanel.includes('onInsert={() => onInsertPath(`"${plan.absolutePath}"`)}') &&
      plansPanel.includes('<PlanInsertButton plan={plan} className="tree-action plan-action" onInsertPath={onInsertPath} />'));
  // 11-12-2026: el clic en un enlace del PDF cambia la pestana entera; Ctrl+clic lo abre en otra.
  check('8.22 bajo el PDF, como abrir un enlace en otra pestana: Ctrl+clic, y en un Mac la tecla Comando',
    search.newTabClickKey('Win32') === 'Ctrl' && search.newTabClickKey('Linux x86_64') === 'Ctrl' &&
      search.newTabClickKey('') === 'Ctrl' && search.newTabClickKey('MacIntel') === '\u2318' &&
      search.newTabClickKey('iPhone') === '\u2318' && search.newTabClickKey('iPad') === '\u2318' &&
      /className="doc-media-pdf"[^\n]*\/>[\s\S]{0,200}<span>\{t\('docs\.media\.pdfLinkHint', \{ key: newTabClickKey\(navigator\.platform\) \}\)\}<\/span>/.test(preview));
  // 13-12-2026, pedido del usuario: esa linea no se podia cerrar. Su × la
  // esconde y no vuelve en este equipo, como el aviso de la variable quitada.
  check('8.24 la linea bajo el PDF se cierra con su ×, y no vuelve en este equipo',
    /useState\(\(\) => readStored\(PDF_LINK_HINT_KEY, true, \(raw\) => raw !== 'true'\)\)/.test(preview) &&
      /\{linkHintVisible && \(\s*<div className="doc-media-info doc-media-hint">/.test(preview) &&
      /setLinkHintVisible\(false\);\s*writeStored\(PDF_LINK_HINT_KEY, 'true'\);/.test(preview) &&
      /title=\{t\('common\.gotIt'\)\}\s*aria-label=\{t\('common\.gotIt'\)\}\s*>\s*×\s*<\/button>/.test(preview));
}

console.log(failures === 0 ? '\nTODO OK' : `\n${failures} FALLO(S)`);
process.exit(failures === 0 ? 0 : 1);
