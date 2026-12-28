/**
 * Chequeo de a qué pestaña se vuelve al cerrar una (30-11-2026, §6.8.1), y lo mismo
 * en las consolas del pie (§6.0.1).
 *
 *   npx tsx scripts/check-tab-trail.mjs
 *
 * Lo que se rompe sin verse:
 *
 *  - **El recorrido.** Cerrar vuelve a la última en la que se estuvo y no a la
 *    primera; varias seguidas retroceden; cerrar otra no mueve; y sin ninguna
 *    anterior, la vecina: la derecha o, en el final de la fila, la izquierda.
 *  - **Pasar de largo no es estar**: con `Alt` apretado, las pestañas de paso no
 *    entran al recorrido, y la pestaña en la que se suelta sí.
 *  - **`Shift+Tab`** usa el mismo recorrido, y después de cerrar sigue andando.
 *  - **F5** lo conserva, leído con desconfianza, y `/?tab=` no mete en él la
 *    pestaña que nadie vio.
 *  - **Las consolas**: cada carpeta recuerda la suya, la recién abierta es la que
 *    se ve, y al cargar la página ninguna es recién abierta.
 *  - **Quién las llama**: que la página decida con estas funciones, y que un
 *    cambio que no cambia nada devuelva lo mismo (la lista llega a cada rato).
 *  - **El foco del teclado** (§5.0.1): llegar a una pestaña con la consola abierta
 *    no se lo da a la consola. Se lo daba, y `Shift+Tab` dejaba de responder.
 *  - **Cuándo pregunta antes de cerrar** (§6.8.2): si el agente no terminó o hay
 *    algo programado, por cualquier camino, y con la × de una pestaña angosta. Y que
 *    preguntar la traiga al frente, y cerrarla devuelva a la de antes.
 *
 * Puro: no carga React, ni un navegador, ni el servidor.
 */

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const trailModule = await import('../../web/src/tab-trail.ts');
const {
  startTabTrail,
  withTabs,
  withTabSelected,
  withTabPassed,
  withPassEnded,
  previousTab,
  serializeSeen,
  parseSeen,
  startConsoleTrail,
  withConsoles,
  withConsoleSelected,
  activeConsole,
} = trailModule;

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ` | ${extra}` : ''}`);
  if (!ok) failures++;
};
const json = (value) => JSON.stringify(value);
/** Una página que se abrió con esas pestañas, y las que se fueron eligiendo después. */
const opened = (open, ...selected) =>
  selected.reduce((trail, id) => withTabSelected(trail, id), withTabs(startTabTrail(null, null), open));
const without = (trail, ...closed) => withTabs(trail, trail.open.filter((id) => !closed.includes(id)));

// --- 1. Cerrar la que se ve ---------------------------------------------------------
{
  const five = ['a', 'b', 'c', 'd', 'e'];
  check('1.1 al abrir la app se ve la primera', opened(five).active === 'a');
  const visited = opened(five, 'd', 'b', 'e');
  check('1.2 cerrar la que se ve vuelve a la última en la que se estuvo, no a la primera', without(visited, 'e').active === 'b');
  check('1.3 varias seguidas retroceden por el recorrido, hasta la primera que se vio',
    without(without(visited, 'e'), 'b').active === 'd' && without(without(without(visited, 'e'), 'b'), 'd').active === 'a');
  check('1.4 varias a la vez (quitar una rama aparte) van a la última que quedó', without(visited, 'e', 'b').active === 'd');
  check('1.5 de a una, aunque la elegida se cierre enseguida, termina en la misma', without(without(visited, 'e'), 'b').active === without(visited, 'e', 'b').active);
  check('1.6 cerrar otra sin entrar no mueve de lugar', without(visited, 'b').active === 'e' && without(visited, 'a').active === 'e');
  check('1.7 y la que se cerró ya no cuenta: después se vuelve a la anterior a esa', without(without(visited, 'b'), 'e').active === 'd');
  const fresh = withTabSelected(withTabs(visited, [...five, 'n']), 'n');
  check('1.8 abrir una y cerrarla vuelve a donde se estaba', without(fresh, 'n').active === 'e');
  check('1.9 una que abrió otra ventana no mueve de lugar ni entra al recorrido',
    withTabs(visited, [...five, 'n']).active === 'e' && without(withTabs(visited, [...five, 'n']), 'e').active === 'b');
  check('1.10 volver a una ya vista la pone al final del recorrido, sin repetirla',
    json(opened(five, 'd', 'b', 'd').seen) === json(['a', 'b', 'd']));
  check('1.11 arrastrar una pestaña no cambia el recorrido',
    without(withTabs(visited, ['e', 'd', 'c', 'b', 'a']), 'e').active === 'b');
  check('1.12 cerradas todas no queda ninguna, y la que se abra después se ve', withTabs(visited, []).active === null && withTabs(withTabs(visited, []), ['z']).active === 'z');
}

// --- 2. Sin recorrido: la vecina ------------------------------------------------------
{
  const five = ['a', 'b', 'c', 'd', 'e'];
  const only = (id) => withTabs(startTabTrail(null, null), five, id);
  check('2.0 (la dirección pide una, y no se vio ninguna más)', json(only('c').seen) === json(['c']) && only('c').active === 'c');
  check('2.1 la de la derecha', without(only('c'), 'c').active === 'd');
  check('2.2 la de la izquierda, si se cerró la última de la fila', without(only('e'), 'e').active === 'd');
  check('2.3 la más cercana que siga abierta, si se cerraron varias', without(only('c'), 'c', 'd').active === 'e' && without(only('c'), 'c', 'd', 'e').active === 'b');
  check('2.4 retroceder no inventa: la vecina que se vio cuenta, y después otra vez la vecina',
    without(without(only('c'), 'c'), 'd').active === 'e' && without(without(without(only('c'), 'c'), 'd'), 'e').active === 'b');
  check('2.5 cerrada la primera al abrir la app, la segunda', without(opened(five), 'a').active === 'b');
  check('2.6 otro servidor, con otros ids: la primera, como siempre', withTabs(opened(five, 'd'), ['v', 'w']).active === 'v');
}

// --- 3. Pasar de largo con Alt ---------------------------------------------------------
{
  const five = ['a', 'b', 'c', 'd', 'e'];
  const start = opened(five, 'e', 'b');
  const passed = withTabPassed(withTabPassed(start, 'c'), 'd');
  check('3.1 pasar muestra la pestaña sin meterla en el recorrido', passed.active === 'd' && passed.passing && json(passed.seen) === json(['a', 'e', 'b']));
  check('3.2 cerrar sin soltar vuelve a donde se empezó, y ya no se está pasando',
    without(passed, 'd').active === 'b' && !without(passed, 'd').passing);
  const stayed = withPassEnded(passed);
  check('3.3 soltar Alt cuenta: entra la última, y no las de paso', !stayed.passing && json(stayed.seen) === json(['a', 'e', 'b', 'd']));
  check('3.4 y cerrarla vuelve a donde se empezó', without(stayed, 'd').active === 'b');
  check('3.5 elegir otra con un clic después de pasar no mete la de paso', json(withTabSelected(passed, 'a').seen) === json(['e', 'b', 'a']) && !withTabSelected(passed, 'a').passing);
  check('3.6 dar toda la vuelta y volver a la misma no cambia el recorrido',
    json(withPassEnded(withTabPassed(withTabPassed(start, 'c'), 'b')).seen) === json(start.seen));
  check('3.7 la lista que llega mientras se pasa no lo corta', withTabs(passed, [...five, 'n']).passing && json(withTabs(passed, [...five, 'n']).seen) === json(['a', 'e', 'b']));
  check('3.8 con una sola pestaña no se pasa a ninguna', withTabPassed(opened(['a']), 'a').passing === false);
  check('3.9 soltar sin estar pasando no hace nada', withPassEnded(start) === start);
  check('3.10 cerrada la pestaña donde se empezó, mientras se pasa, se sigue en la de paso; al cerrarla, la anterior a esa',
    without(passed, 'b').active === 'd' && without(without(passed, 'b'), 'd').active === 'e');
}

// --- 4. Shift+Tab ----------------------------------------------------------------------
{
  const five = ['a', 'b', 'c', 'd', 'e'];
  const go = (trail) => (previousTab(trail) === null ? trail : withTabSelected(trail, previousTab(trail)));
  const start = opened(five, 'd', 'b');
  check('4.1 va a la última en la que se estuvo, y otra vez vuelve', go(start).active === 'd' && go(go(start)).active === 'b');
  check('4.2 después de cerrar va a la anterior (antes no hacía nada)', go(without(start, 'b')).active === 'a');
  check('4.3 cerrar deja donde Shift+Tab habría llevado', without(start, 'b').active === go(start).active);
  check('4.4 sin otra vista no hace nada', previousTab(opened(five)) === null && previousTab(opened([])) === null);
  check('4.5 mientras se pasa con Alt, va a donde se empezó', previousTab(withTabPassed(start, 'e')) === 'b');
  check('4.6 nunca a una que ya se cerró', previousTab(without(start, 'd')) === 'a');
}

// --- 5. F5 y la dirección -----------------------------------------------------------------
{
  const five = ['a', 'b', 'c', 'd', 'e'];
  const before = opened(five, 'd', 'b', 'e');
  const reloaded = startTabTrail(before.active, serializeSeen(before.seen));
  check('5.1 hasta que llega la lista, la de antes y sin a dónde volver', reloaded.active === 'e' && previousTab(reloaded) === null);
  check('5.2 F5 deja la misma y conserva el recorrido', withTabs(reloaded, five).active === 'e' && without(withTabs(reloaded, five), 'e').active === 'b' && previousTab(withTabs(reloaded, five)) === 'b');
  check('5.3 si la cerraron mientras recargaba, la última en la que se estuvo', withTabs(reloaded, ['a', 'b', 'c', 'd']).active === 'b');
  check('5.4 una página de antes de este cambio sólo guardó la activa: cuenta como vista', json(withTabs(startTabTrail('c', null), five).seen) === json(['c']));
  check('5.5 `/?tab=` gana si está abierta', withTabs(reloaded, five, 'c').active === 'c' && without(withTabs(reloaded, five, 'c'), 'c').active === 'e');
  check('5.6 y si no está, no cambia nada: queda la que se veía',
    json(withTabs(reloaded, five, 'zzz')) === json(withTabs(reloaded, five)) && withTabs(startTabTrail('c', null), five, 'zzz').active === 'c');
  check('5.7 la que se habría mostrado sin `/?tab=` no entra al recorrido', json(withTabs(startTabTrail(null, null), five, 'c').seen) === json(['c']));
  check('5.8 ida y vuelta de lo guardado', json(parseSeen(serializeSeen(['a', 'b']))) === json(['a', 'b']));
  check('5.9 un guardado roto se lee como vacío', [null, '{no es json', '{"a":1}', '"a"', 'null', '5'].every((raw) => json(parseSeen(raw)) === '[]'));
  check('5.10 lo que no tiene forma se descarta sin llevarse lo demás, y de una repetida vale la última vez',
    json(parseSeen(json(['a', 5, '', null, 'b', 'a', 'x'.repeat(500), { id: 'c' }]))) === json(['b', 'a']));
  const many = Array.from({ length: 500 }, (_, index) => `t${index}`);
  check('5.11 un guardado enorme se corta, y se queda con lo último', parseSeen(json(many)).length === 200 && parseSeen(json(many)).at(-1) === 't499');
}

// --- 6. Un cambio que no cambia nada devuelve lo mismo ---------------------------------------
{
  const five = ['a', 'b', 'c', 'd', 'e'];
  const trail = opened(five, 'd', 'b');
  check('6.1 la misma lista otra vez (llega con cada renombre y cada estado)', withTabs(trail, [...five]) === trail);
  check('6.2 elegir la que ya se ve', withTabSelected(trail, 'b') === trail);
  check('6.3 un orden nuevo no toca el recorrido, que es lo que se guarda', withTabs(trail, [...five].reverse()).seen === trail.seen);
  const shells = [{ terminalId: 'x', cwd: 'A' }, { terminalId: 'y', cwd: 'A' }];
  const consoles = withConsoles(startConsoleTrail(null), shells);
  check('6.4 la misma lista de consolas, y elegir la que ya se ve',
    withConsoles(consoles, shells.map((shell) => ({ ...shell }))) === consoles && withConsoleSelected(consoles, 'y') === consoles);
  check('6.5 la primera lista vacía cuenta como llegada, y otra igual no cambia nada',
    withConsoles(startConsoleTrail(null), []).open !== null && withConsoles(withConsoles(startConsoleTrail(null), []), []).open?.length === 0);
}

// --- 7. Las consolas del pie --------------------------------------------------------------------
{
  const A = 'D:\\proyectos\\uno';
  const B = 'D:\\proyectos\\dos';
  const list = (...items) => items.map(([terminalId, cwd]) => ({ terminalId, cwd }));
  const close = (trail, id) => withConsoles(trail, trail.open.filter((item) => item.terminalId !== id));
  const empty = withConsoles(startConsoleTrail(null), []);
  const opening = (trail, id, cwd) => withConsoles(trail, [...trail.open, { terminalId: id, cwd }]);
  const four = ['1', '2', '3', '4'].reduce((trail, id) => opening(trail, id, A), empty);
  check('7.1 la recién abierta es la que se ve', activeConsole(four, A) === '4');
  const used = withConsoleSelected(withConsoleSelected(four, '2'), '3');
  check('7.2 cerrar la que se ve vuelve a la última que se usó, no a la primera', activeConsole(close(used, '3'), A) === '2');
  check('7.3 varias seguidas retroceden', activeConsole(close(close(used, '3'), '2'), A) === '4' && activeConsole(close(close(close(used, '3'), '2'), '4'), A) === '1');
  check('7.4 cerrar otra sin entrar no mueve de lugar', activeConsole(close(used, '1'), A) === '3');
  check('7.5 abrir una y cerrarla vuelve a donde se estaba', activeConsole(close(opening(used, '5', A), '5'), A) === '3');
  const both = withConsoleSelected(opening(opening(used, 'x', B), 'y', B), 'x');
  check('7.6 cada carpeta recuerda la suya: elegir en otro proyecto no cambia la de este', activeConsole(both, A) === '3' && activeConsole(both, B) === 'x');
  check('7.7 y cerrar en uno no mueve al otro', activeConsole(close(both, 'x'), B) === 'y' && activeConsole(close(both, 'x'), A) === '3');
  check('7.8 cerrada la última de una carpeta no queda ninguna ahí, y la otra sigue', activeConsole(close(close(both, 'x'), 'y'), B) === null && activeConsole(close(close(both, 'x'), 'y'), A) === '3');
  check('7.9 sin ninguna, o sin lista todavía, null', activeConsole(empty, A) === null && activeConsole(startConsoleTrail('["1"]'), A) === null);

  // Al cargar la página ya había: ninguna es recién abierta.
  const threeOfA = list(['1', A], ['2', A], ['3', A]);
  check('7.10 al cargar sin nada guardado se ve la última, como antes', activeConsole(withConsoles(startConsoleTrail(null), threeOfA), A) === '3');
  const saved = withConsoles(startConsoleTrail(serializeSeen(['3', '1', '2'])), threeOfA);
  check('7.11 F5 deja la que se veía, y conserva el recorrido', activeConsole(saved, A) === '2' && activeConsole(close(saved, '2'), A) === '1');
  check('7.12 con lo guardado de una carpeta, la otra igual muestra la última suya',
    activeConsole(withConsoles(startConsoleTrail(serializeSeen(['1'])), list(['1', A], ['2', A], ['x', B], ['y', B])), B) === 'y');
  const unseen = withConsoles(startConsoleTrail(null), threeOfA);
  check('7.13 sin recorrido, cerrar muestra la vecina: la izquierda de la última', activeConsole(close(unseen, '3'), A) === '2');
  const fiveOfA = list(['1', A], ['2', A], ['3', A], ['4', A], ['5', A]);
  const middle = withConsoles(startConsoleTrail(serializeSeen(['3'])), fiveOfA);
  check('7.14 y la derecha de una del medio', activeConsole(middle, A) === '3' && activeConsole(close(middle, '3'), A) === '4');
  const mixed = withConsoles(startConsoleTrail(serializeSeen(['2'])), list(['1', A], ['2', A], ['3', A], ['4', A], ['x', B]));
  check('7.15 la vecina es la de la que se veía en esa carpeta, no la de otra carpeta que se vio después',
    json(mixed.seen) === json(['2', 'x']) && activeConsole(close(mixed, '2'), A) === '3');
  check('7.16 la primera consola de una carpeta se ve sola', activeConsole(opening(used, 'x', B), B) === 'x' && activeConsole(opening(used, 'x', B), A) === '3');
}

// --- 8. Quién las llama ------------------------------------------------------------------------------
{
  /*
    Lo que las funciones puras no ven. Expresiones sobre el fuente, frágiles ante
    un refactor de esas líneas: es la forma de cubrirlo sin montar React. Lo que
    se ve andando lo prueba `docs/herramientas/volver-a-la-ultima/prueba-demo.mjs`.
  */
  const webSrc = new URL('../../web/src/', import.meta.url);
  const noComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const workspace = noComments(await readFile(new URL('useWorkspace.ts', webSrc), 'utf8'));
  const app = noComments(await readFile(new URL('App.tsx', webSrc), 'utf8'));
  const pane = noComments(await readFile(new URL('ConsolePane.tsx', webSrc), 'utf8'));

  check('8.1 la lista del servidor decide con `withTabs` y `withConsoles`, y la dirección sólo con la primera',
    /const requested = pendingTab\.current;\s*pendingTab\.current = null;/.test(workspace) &&
    /setTabTrail\(\(current\) => withTabs\(current, agentIds, requested\)\)/.test(workspace) &&
    /setConsoleTrail\(\(current\) => withConsoles\(current, consoles\)\)/.test(workspace) &&
    /useRef<TerminalId \| null>\(requestedTab\)/.test(workspace));
  check('8.2 abrir una pestaña propia y elegir una pasan por `withTabSelected`',
    /const setActiveTerminal = useCallback\(\s*\(terminalId: TerminalId\) => setTabTrail\(\(current\) => withTabSelected\(current, terminalId\)\)/.test(workspace) &&
    /if \(message\.terminal\.kind === 'agent'\) \{\s*setActiveTerminal\(message\.terminal\.terminalId\);/.test(workspace));
  check('8.3 el recorrido va a sessionStorage, el de las pestañas y el de las consolas',
    /writeSession\(TAB_TRAIL_KEY, serializeSeen\(tabTrail\.seen\)\)[\s\S]{0,60}\[tabTrail\.seen\]/.test(workspace) &&
    /writeSession\(CONSOLE_TRAIL_KEY, serializeSeen\(consoleTrail\.seen\)\)[\s\S]{0,60}\[consoleTrail\.seen\]/.test(workspace) &&
    /startTabTrail\(readSession\(ACTIVE_TAB_KEY\), readSession\(TAB_TRAIL_KEY\)\)/.test(workspace) &&
    /startConsoleTrail\(readSession\(CONSOLE_TRAIL_KEY\)\)/.test(workspace));
  check('8.4 ya nadie elige la primera por su cuenta', !/agentTabs\[0\]/.test(workspace) && !/consoleShells\[0\]/.test(app) && !/shells\[0\]/.test(pane));

  const cycle = app.slice(app.indexOf('const cycleTab = useCallback('), app.indexOf('const goToPreviousTab = useCallback('));
  check('8.5 Alt+← y Alt+→ pasan de largo; el clic y Shift+Tab, no',
    /passTab\(next\.terminalId\)/.test(cycle) && !/selectTab\(/.test(cycle) &&
    /const goToPreviousTab = useCallback\(\(\) => \{\s*if \(previousTerminalId !== null\) selectTab\(previousTerminalId\);/.test(app) &&
    /onSelect=\{selectTab\}/.test(app));
  const passEnd = app.slice(app.indexOf('if (!passingTabs) return;'), app.indexOf('[passingTabs, endPass]'));
  check('8.6 soltar Alt termina el paso, y también si la ventana pierde el foco o llega algo sin Alt',
    /if \(!event\.altKey\) endPass\(\);/.test(passEnd) &&
    ['keyup', 'keydown', 'pointerdown'].every((name) => new RegExp(`window\\.addEventListener\\('${name}', onInput, true\\)`).test(passEnd) && new RegExp(`window\\.removeEventListener\\('${name}', onInput, true\\)`).test(passEnd)) &&
    /window\.addEventListener\('blur', endPass\)/.test(passEnd) && /window\.removeEventListener\('blur', endPass\)/.test(passEnd));
  check('8.7 la consola que se ve es la de la carpeta de la pestaña, y elegir una la anota',
    /activeConsole\(consoleTrail, activeTerminal\.cwd\)/.test(app) && /onSelect=\{setActiveConsole\}/.test(app) &&
    /withConsoleSelected\(current, terminalId\)/.test(workspace));
  check('8.8 el error de antes se cierra igual al pasar con Alt que al hacer clic',
    /const passTab = useCallback\(\s*\(terminalId: TerminalId\) => \{\s*if \(terminalId !== activeTerminalId\) dismissError\(\);\s*passTerminal\(terminalId\);/.test(app));

  /*
    9. El foco del teclado es del cuadro de escritura (25-12-2026, §5.0.1). La
    consola del pie se lo llevaba al llegar a su pestaña: `Shift+Tab` le entraba
    a ella en vez de cambiar de pestaña, y lo que se escribía también. Andando, con
    Chrome: `docs/herramientas/foco-consola/prueba-demo.mjs`.
  */
  const view = noComments(await readFile(new URL('TerminalView.tsx', webSrc), 'utf8'));
  const asks = (text) => (text.match(/[fF]ocusAsked\.current = true;/g) ?? []).length;
  check('9.1 una terminal toma el foco sólo si se la pidió, y el pedido vale una vez',
    (view.match(/\.focus\(\)/g) ?? []).length === 1 &&
    /if \(focusAsked\?\.current === true\) \{\s*focusAsked\.current = false;\s*terminal\.focus\(\);\s*\}/.test(view));
  const agentView = app.slice(app.indexOf('<TerminalView'), app.indexOf('/>', app.indexOf('<TerminalView')));
  check('9.2 la terminal del agente no se pide nunca: para teclear en ella se hace clic',
    agentView.includes('sizeGroup="agent"') && !/focus/i.test(agentView) && (app.match(/<TerminalView/g) ?? []).length === 1);
  check('9.3 cambiar de pestaña borra el pedido: el que quedó sin atender no vale en la otra ni al volver',
    /useEffect\(\(\) => \{\s*consoleFocusAsked\.current = false;\s*\}, \[activeTerminalId\]\);/.test(app));
  const unfold = app.slice(app.indexOf('const unfoldConsole = useCallback('), app.indexOf('const hidePanelFromBar = useCallback('));
  check('9.4 desplegar la consola la pide, y es lo único de la página que lo hace fuera de ella',
    asks(unfold) === 1 && asks(app) === 1 && /focusAsked=\{consoleFocusAsked\}/.test(app));
  check('9.5 en la consola la piden abrir una (el + y el enlace del hueco), elegir otra y cerrar la que se ve si queda alguna',
    /const open = \(\): void => \{\s*focusAsked\.current = true;\s*onOpen\(\);\s*\};/.test(pane) &&
    (pane.match(/onClick=\{open\}/g) ?? []).length === 2 && !/onClick=\{onOpen\}/.test(pane) &&
    /if \(shell\.terminalId !== active\?\.terminalId\) focusAsked\.current = true;\s*onSelect\(shell\.terminalId\);/.test(pane) &&
    /if \(shell\.terminalId === active\?\.terminalId && shells\.length > 1\) focusAsked\.current = true;\s*onCloseShell\(shell\.terminalId\);/.test(pane) &&
    asks(pane) === 3 && /focusAsked=\{focusAsked\}/.test(pane));
}

// --- 10. Cuándo pregunta antes de cerrar (26-12-2026, §6.8.2) ------------------------------------------
{
  /*
    Cerrar termina la CLI, y lo que el agente tenía a medias se corta. Al usuario
    le pasó sin querer: en una pestaña de 44 px la × queda en el centro, y el clic
    para leerla la cerraba. Andando: `docs/herramientas/cerrar-pestana/prueba-cerrar.mjs`.
  */
  const { closeTabWarnings, isNarrowTab } = await import('../../web/src/close-tab.ts');
  const { setLocale } = await import('../../web/src/i18n/index.ts');
  await setLocale('es');
  const warnings = (extra) => closeTabWarnings({ activity: 'idle', subagents: 0, scheduled: [], ...extra });
  const unfinished = (lines) => lines.length === 1 && /todavía no terminó.*se corta/.test(lines[0]);
  check('10.1 trabajando, o frenado a esperar una respuesta, su trabajo se corta',
    unfinished(warnings({ activity: 'busy' })) && unfinished(warnings({ activity: 'waiting' })));
  check('10.2 y con el agente libre si le queda un subagente trabajando', unfinished(warnings({ subagents: 1 })));
  check('10.3 libre, sin proceso, con una CLI que no dice qué hace o sin dato: nada que avisar, cierra directo',
    ['idle', 'offline', 'unknown', undefined].every((activity) => warnings({ activity }).length === 0));
  const message = { id: 'm', agent: 'claude-code', sessionId: 's', terminalId: 't', text: 'hola', sendAt: Date.now() + 3_600_000, createdAt: 0, state: 'scheduled', note: null };
  const both = warnings({ activity: 'busy', scheduled: [message] });
  check('10.4 lo programado avisa solo, y con el agente trabajando va además, en su línea',
    warnings({ scheduled: [message] }).length === 1 && both.length === 2 && unfinished(both.slice(0, 1)) && /mensaje programado/.test(both[1]), json(both));
  check('10.5 angosta es menos de 80 px: desde ahí el centro queda lejos de la ×', isNarrowTab(44) && isNarrowTab(79) && !isNarrowTab(80));

  const webSrc = new URL('../../web/src/', import.meta.url);
  const noComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const source = async (name) => noComments(await readFile(new URL(name, webSrc), 'utf8'));
  const [app, bar, dialog, narrow] = await Promise.all(['App.tsx', 'TabBar.tsx', 'CloseTabDialog.tsx', 'useNarrowTabs.ts'].map(source));
  check('10.6 los tres caminos preguntan: la barra, la lista del teléfono y Alt+W',
    /<TabBar[\s\S]*?onClose=\{requestCloseTerminal\}/.test(app) && /onCloseTab=\{requestCloseTerminal\}/.test(app) &&
    /key === 'w'[\s\S]{0,260}requestCloseTerminal\(activeTerminalId\)/.test(app));
  check('10.7 pregunta por lo que se corta o por ser angosta, y si no, cierra sin mover de donde se está',
    /\(terminalId: TerminalId, narrowTab = false\) => \{\s*if \(!narrowTab && closeWarnings\(terminalId\)\.length === 0\) return closeTerminal\(terminalId\);/.test(app));
  check('10.8 los avisos salen de lo que pasa ahora, no de cuando se preguntó, y sin la pestaña no hay pregunta',
    /const closingTab = terminals\.find\(\(terminal\) => terminal\.terminalId === closingTabId\);/.test(app) &&
    /\{closingTab !== undefined && \(\s*<CloseTabDialog[\s\S]*?warnings=\{closeWarnings\(closingTab\.terminalId\)\}/.test(app));
  check('10.9 Alt+W sostenido cierra una: la tecla que se repite no cuenta',
    /if \(!event\.repeat\) requestCloseTerminal\(activeTerminalId\);/.test(app));
  check('10.10 la × dice si su pestaña es angosta, y ahí el segundo clic de un doble clic no es suyo',
    /const narrow = event\.currentTarget\.closest\('\.tab\[data-narrow\]'\) !== null;\s*if \(narrow && event\.detail > 1\) return;\s*onClose\(terminal\.terminalId, narrow\);/.test(bar) &&
    /useNarrowTabs\(barRef, /.test(bar) && /ref=\{barRef\}/.test(bar) && /toggleAttribute\('data-narrow', isNarrowTab\(/.test(narrow));
  check('10.11 la pregunta dice cuál es, empieza en "No cerrar" y no se va con el segundo clic de la ×',
    /<TabLabelText name=\{tabName\(terminal, sessionTitle\)\} branch=\{branch\} place=\{tabPlace\(terminal\)\} \/>/.test(dialog) &&
    /const before = document\.activeElement;\s*keepRef\.current\?\.focus\(\);/.test(dialog) && /ref=\{keepRef\} onClick=\{onClose\}>/.test(dialog) &&
    /event\.detail < 2\) onClose\(\)/.test(dialog));
  // Con `autoFocus`, lo que tenía el teclado antes sería el propio botón. Y los diálogos van al final de la página:
  // el efecto del cuadro de escritura, que lo toma al cambiar de pestaña, corre antes que el de la pregunta.
  check('10.12 al irse, el teclado vuelve a donde estaba, que en la que vino al frente es su cuadro',
    /keepRef\.current\?\.focus\(\);\s*return \(\) => \{\s*if \(before instanceof HTMLElement\) before\.focus\(\);\s*\};\s*\}, \[\]\);/.test(dialog) && !/autoFocus/.test(dialog) &&
    (app.match(/\{dialogs\}/g) ?? []).length === 2 && (app.match(/\{dialogs\}\s*<\/div>\s*\);/g) ?? []).length === 2);
  check('10.13 los subagentes cuentan en la que se ve, que es de la única que se saben',
    /subagents: terminalId === activeTerminalId \? conversation\.subagents\.length : 0,/.test(app));

  // 27-12-2026, pedido del usuario: si el clic era para leerla, ya se está en ella; y si se cierra, se vuelve.
  check('10.14 preguntar la trae al frente, salvo en la lista del teléfono, que sigue abierta encima',
    /const narrow = useNarrow\(\);/.test(app) && /return closeTerminal\(terminalId\);\s*if \(!narrow\) selectTab\(terminalId\);\s*setClosingTabId\(terminalId\);\s*\},/.test(app));
  const reading = opened(['a', 'b', 'c', 'd', 'e'], 'b', 'd');
  const asked = withTabSelected(reading, 'b');
  check('10.15 y cerrarla vuelve a donde se estaba, aunque ya se la hubiera visto antes; sin cerrarla, vuelve Shift+Tab',
    without(asked, 'b').active === 'd' && previousTab(asked) === 'd');
  check('10.16 la × no le quita el teclado al cuadro: después de "No cerrar", la barra espaciadora volvía a preguntar',
    /className="tab-close"\s*onMouseDown=\{\(event\) => event\.preventDefault\(\)\}/.test(bar));

  // 27-12-2026: con algo programado, cerrar es una de dos cosas. Dibujada de verdad, con sus botones en orden.
  const { CloseTabDialog } = await tsImport('../../web/src/CloseTabDialog.tsx', {
    parentURL: import.meta.url,
    tsconfig: fileURLToPath(new URL('../../web/tsconfig.json', import.meta.url)),
  });
  const webRequire = createRequire(new URL('../../web/src/CloseTabDialog.tsx', import.meta.url));
  const { createElement } = webRequire('react');
  const { renderToStaticMarkup } = webRequire('react-dom/server');
  // Con `tsImport` tiene su propia copia de los textos, sin idioma elegido: van en inglés, que es el de respaldo.
  const texts = JSON.parse(await readFile(new URL('i18n/locales/en.json', webSrc), 'utf8'));
  const terminal = { terminalId: 't', label: '', cwd: 'D:\\demo\\tienda', worktree: null, resumed: false };
  const buttonsOf = (props) => [...renderToStaticMarkup(createElement(CloseTabDialog, {
    terminal, sessionTitle: 'Arreglar el pago', branch: null, warnings: [], scheduledCount: 0, onConfirm() {}, onClose() {}, ...props,
  })).matchAll(/<button class="(link|primary)-button[^"]*"[^>]*>([^<]*)<\/button>/g)].map(([, kind, text]) => `${kind}:${text.replaceAll('&#x27;', "'")}`);
  const expected = (...buttons) => json(buttons.map(([kind, key]) => `${kind}:${texts[key]}`));
  check('10.17 sin nada programado, los dos botones de siempre',
    json(buttonsOf({})) === expected(['link', 'tabs.closing.keep'], ['primary', 'common.close']) &&
      json(buttonsOf({ warnings: ['algo'] })) === expected(['link', 'tabs.closing.keep'], ['primary', 'tabs.closing.confirm']), json(buttonsOf({})));
  check('10.18 con algo programado se elige: mantener el envío es el principal, y cancelarlo está al lado',
    [[1, 'one'], [2, 'other']].every(([scheduledCount, form]) => json(buttonsOf({ warnings: ['algo'], scheduledCount })) ===
      expected(['link', 'tabs.closing.keep'], ['link', `scheduled.close.cancel_${form}`], ['primary', `scheduled.close.keep_${form}`])),
    json(buttonsOf({ warnings: ['algo'], scheduledCount: 2 })));
  check('10.19 cada botón hace lo que dice, y lo que se elige llega al servidor',
    /onClick=\{\(\) => onConfirm\(false\)\}>\s*\{t\('scheduled\.close\.cancel'/.test(dialog) && /onClick=\{\(\) => onConfirm\(true\)\}>\s*\{t\('scheduled\.close\.keep'/.test(dialog) &&
      (dialog.match(/onConfirm\(true\)/g) ?? []).length === 1 &&
      /onConfirm=\{\(keepScheduled\) => \{\s*closeTerminal\(closingTab\.terminalId, keepScheduled\);/.test(app) &&
      /scheduledCount=\{scheduledPending\(scheduledByTerminal\.get\(closingTab\.terminalId\) \?\? \[\]\)\}/.test(app) &&
      /type: 'terminal\.close', terminalId, \.\.\.\(keepScheduled \? \{ keepScheduled: true \} : \{\}\)/.test(await source('useWorkspace.ts')));
}

console.log(failures === 0 ? '\nTODO OK' : `\n${failures} FALLO(S)`);
process.exit(failures === 0 ? 0 : 1);
