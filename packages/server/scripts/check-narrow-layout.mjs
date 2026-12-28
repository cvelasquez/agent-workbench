/**
 * Chequeo de la vista angosta (hito 38, §6.25).
 *
 *   npx tsx scripts/check-narrow-layout.mjs
 *
 * Lo que se rompe en silencio: una vista que se ofrece sin pestaña, un `tab`
 * de la dirección que se toma sin mirarle la forma, una tecla de la fila que
 * manda otra secuencia, y —lo que más cuesta ver usando la app en una PC— una
 * regla CSS de la vista angosta que se sale de sus dos `@media` y cambia el
 * escritorio. Importa `narrow-layout.ts`, que no tiene JSX ni toca el
 * navegador, y lee `styles.css` e `index.html` como texto.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONSOLE_KEY_ROWS,
  NARROW_MAX_WIDTH,
  NARROW_MEDIA_QUERY,
  NARROW_VIEWS,
  NATIVE_BACK_HOOK,
  PHONE_APP_DISCONNECT_URL,
  PHONE_APP_SETTINGS_URL,
  PHONE_APP_UA_TOKEN,
  TAB_QUERY_PARAM,
  TERMINAL_KEYS,
  TOUCH_MEDIA_QUERY,
  enterSubmits,
  insidePhoneApp,
  isNarrowView,
  narrowBackAction,
  narrowViewLabelKey,
  narrowViews,
  panelTabOf,
  parseStoredNarrowView,
  readTabParam,
  resolveNarrowView,
  terminalKeyRows,
  withoutParams,
} from '../../web/src/narrow-layout.ts';
import {
  DRAG_SLOP_PX,
  MOMENTUM_MAX_VELOCITY,
  MOMENTUM_MIN_VELOCITY,
  isDrag,
  momentumStep,
  releaseVelocity,
  wholePixels,
} from '../../web/src/touch-scroll.ts';
import {
  NARROW_THREAD_TOOLS_STORAGE_KEY,
  THREAD_TOOLS_STORAGE_KEY,
  defaultThreadToolsOpen,
  parseStoredThreadTools,
  SEARCH_FIELD_HYSTERESIS_PX,
  SEARCH_FIELD_MIN_PX,
  nextCompactSearch,
  threadBarLayout,
  threadToolsStorageKey,
  threadToolsValue,
} from '../../web/src/thread-tools.ts';
import {
  NARROW_THREAD_BAR_STEPS,
  SEARCHING_THREAD_BAR_STEPS,
  THREAD_BAR_CUTS,
  THREAD_BAR_STEPS,
  fitThreadBar,
  threadBarSteps,
} from '../../web/src/thread-bar-fit.ts';
import { setLocale, t } from '../../web/src/i18n/index.ts';

// Los textos de la interfaz salen de `t()` (§6.23): se comparan con el español.
await setLocale('es');

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures++;
};
const json = (value) => JSON.stringify(value);

// --- 1. El punto de corte y las vistas -----------------------------------------
{
  check('el punto de corte es 768 px (una tablet vertical entra), y las dos consultas lo dicen',
    NARROW_MAX_WIDTH === 768 && NARROW_MEDIA_QUERY === '(max-width: 768px)' && TOUCH_MEDIA_QUERY === '(hover: none)');
  check('las ocho vistas, en el orden de la tira',
    json(NARROW_VIEWS) === json(['chat', 'cli', 'git', 'files', 'plans', 'memory', 'notes', 'console']));
  check('sin pestaña solo hay chat (el estado vacío) y notas',
    json(narrowViews({ hasTab: false, plansAvailable: true })) === json(['chat', 'notes']));
  check('con pestaña y sin planes, todas menos planes',
    json(narrowViews({ hasTab: true, plansAvailable: false })) === json(['chat', 'cli', 'git', 'files', 'memory', 'notes', 'console']));
  check('con planes, en su lugar', json(narrowViews({ hasTab: true, plansAvailable: true })) === json([...NARROW_VIEWS]));
  const some = narrowViews({ hasTab: true, plansAvailable: false });
  check('la vista pedida se muestra si se ofrece; si no, chat',
    resolveNarrowView('files', some) === 'files' && resolveNarrowView('plans', some) === 'chat' &&
    resolveNarrowView('cli', ['chat', 'notes']) === 'chat');
  check('la guardada se lee, y otra cosa no',
    parseStoredNarrowView('git') === 'git' && parseStoredNarrowView('panel') === null && parseStoredNarrowView('') === null &&
    isNarrowView('console') && !isNarrowView('Chat'));
  check('cinco vistas dibujan una solapa del panel; chat, notas (solapa en la PC, vista propia aquí) y consola no',
    ['cli', 'git', 'files', 'plans', 'memory'].every((view) => panelTabOf(view) === view) &&
    ['chat', 'notes', 'console'].every((view) => panelTabOf(view) === null));
  check('cada vista tiene su texto',
    NARROW_VIEWS.every((view) => typeof t(narrowViewLabelKey(view)) === 'string' && t(narrowViewLabelKey(view)).length > 0) &&
    t(narrowViewLabelKey('chat')) === 'Chat' && t(narrowViewLabelKey('git')) === 'Cambios' && t(narrowViewLabelKey('notes')) === 'Notas');
}

// --- 2. `?tab=` en la dirección ---------------------------------------------------
{
  check('el parámetro se llama tab', TAB_QUERY_PARAM === 'tab');
  check('se lee, también junto al token',
    readTabParam('?tab=3b1f0c2e-9a2f-4c1b-8f3e-1234567890ab') === '3b1f0c2e-9a2f-4c1b-8f3e-1234567890ab' &&
    readTabParam('?token=abc&tab=x_y-Z9') === 'x_y-Z9');
  check('sin él, o con una forma que no es un id, null',
    readTabParam('') === null && readTabParam('?token=abc') === null && readTabParam('?tab=') === null &&
    readTabParam('?tab=a%20b') === null && readTabParam('?tab=<script>') === null && readTabParam(`?tab=${'a'.repeat(81)}`) === null);
  check('quitar parámetros conserva los demás, y sin ninguno no queda ni el signo',
    withoutParams('?token=abc&tab=x&renderer=webgl', ['token', 'tab']) === '?renderer=webgl' &&
    withoutParams('?token=abc&tab=x', ['token', 'tab']) === '' && withoutParams('', ['tab']) === '');
}

// --- 3. La fila de teclas -----------------------------------------------------------
{
  const ids = (keys) => keys.map((key) => key.id);
  const byId = new Map(TERMINAL_KEYS.map((key) => [key.id, key]));
  const consoleKeys = CONSOLE_KEY_ROWS.flat();
  const consoleById = new Map(consoleKeys.map((key) => [key.id, key]));
  const everyKey = [...new Set([...TERMINAL_KEYS, ...consoleKeys])];

  // La CLI: con Enter, los números, Esc y las flechas se contesta un menú que el hilo no dibuja.
  check('la CLI: quince teclas, cada una con su secuencia y sin repetirse',
    TERMINAL_KEYS.length === 15 && TERMINAL_KEYS.every((key) => key.data.length > 0 && key.label.length > 0) &&
    new Set(ids(TERMINAL_KEYS)).size === 15);
  check('Enter va primera, manda el retorno de carro y es la única destacada',
    TERMINAL_KEYS[0]?.id === 'enter' && TERMINAL_KEYS[0]?.data === '\r' && TERMINAL_KEYS[0]?.label === 'Enter' &&
    TERMINAL_KEYS.filter((key) => key.primary === true).length === 1 && TERMINAL_KEYS[0]?.primary === true);
  check('los números 1, 2 y 3, detrás de Enter, mandan ese carácter',
    json(TERMINAL_KEYS.slice(1, 4).map((key) => [key.label, key.data])) === json([['1', '1'], ['2', '2'], ['3', '3']]));
  check('con lo que se contesta un menú (Enter, 1 a 3, Esc y las flechas) delante de Tab y de las combinaciones con Ctrl',
    json(ids(TERMINAL_KEYS.slice(0, 9))) === json(['enter', 'option-1', 'option-2', 'option-3', 'esc', 'up', 'down', 'left', 'right']) &&
    json(ids(TERMINAL_KEYS.slice(9))) === json(['tab', 'shift-tab', 'interrupt', 'ctrl-o', 'ctrl-t', 'ctrl-x']));
  check('Esc, Tab y Shift+Tab mandan lo que manda un teclado',
    byId.get('esc')?.data === '\x1b' && byId.get('tab')?.data === '\t' && byId.get('shift-tab')?.data === '\x1b[Z');
  check('las flechas, en la forma que leen las CLIs',
    byId.get('up')?.data === '\x1b[A' && byId.get('down')?.data === '\x1b[B' && byId.get('left')?.data === '\x1b[D' && byId.get('right')?.data === '\x1b[C');
  check('Ctrl+C es el byte 3',
    byId.get('interrupt')?.data === '\x03');
  check('Ctrl+O, Ctrl+T y Ctrl+X son los bytes 15, 20 y 24',
    byId.get('ctrl-o')?.data === '\x0f' && byId.get('ctrl-t')?.data === '\x14' && byId.get('ctrl-x')?.data === '\x18' &&
    byId.get('ctrl-o')?.label === '^O' && byId.get('ctrl-t')?.label === '^T' && byId.get('ctrl-x')?.label === '^X');
  // Desde el teléfono el byte llega a la PC y pega su portapapeles, no el del teléfono (§5.2):
  // la CLI no lo ofrece, y la Consola lo trae sólo por nano, donde es "página siguiente".
  check('Ctrl+V no está en la CLI (pegaría el portapapeles de la PC); la Consola lo trae por nano',
    !TERMINAL_KEYS.some((key) => key.data === '\x16') && consoleById.get('ctrl-v')?.data === '\x16');

  // La Consola: que sobren y no que falten, porque lo que falta obliga a ir a la PC.
  check('la Consola: dos líneas de 15 y de 14 teclas, ninguna repetida (ni dentro de una línea ni entre las dos)',
    CONSOLE_KEY_ROWS.length === 2 && json(CONSOLE_KEY_ROWS.map((row) => row.length)) === json([15, 14]) &&
    consoleKeys.length === 29 && new Set(ids(consoleKeys)).size === 29 &&
    consoleKeys.every((key) => key.data.length > 0 && key.label.length > 0));
  // El teclado del teléfono ya tiene los números; en la CLI están para contestar un menú sin abrirlo.
  check('la Consola lleva las de la CLI con Enter primero, menos los números 1, 2 y 3',
    TERMINAL_KEYS.filter((key) => !/^option-\d$/.test(key.id)).every((key) => consoleKeys.includes(key)) &&
    !consoleKeys.some((key) => /^option-\d$/.test(key.id) || /^\d$/.test(key.data)) &&
    CONSOLE_KEY_ROWS[0]?.[0]?.id === 'enter');
  check('la primera pantalla de arriba son las ocho de siempre: Enter, Tab, ⇧Tab, Esc y las flechas',
    json(ids(CONSOLE_KEY_ROWS[0].slice(0, 8))) === json(['enter', 'tab', 'shift-tab', 'esc', 'up', 'down', 'left', 'right']));
  check('Ctrl+O y Ctrl+X (guardar y salir de nano) están en la primera pantalla de su línea, detrás de Ctrl+C',
    json(ids(CONSOLE_KEY_ROWS[1].slice(0, 8))) === json(['interrupt', 'ctrl-o', 'ctrl-x', 'ctrl-k', 'ctrl-u', 'ctrl-w', 'ctrl-r', 'ctrl-l']));
  check('Home, End, RePág, AvPág y Supr, en la forma que leen los shells y nano',
    consoleById.get('home')?.data === '\x1b[H' && consoleById.get('end')?.data === '\x1b[F' &&
    consoleById.get('page-up')?.data === '\x1b[5~' && consoleById.get('page-down')?.data === '\x1b[6~' &&
    consoleById.get('delete')?.data === '\x1b[3~');
  const ctrlKeys = consoleKeys.filter((key) => /^\^[A-Z]$/.test(key.label));
  check('cada Ctrl+letra de la Consola (dieciséis) manda el byte de su letra, que es la letra menos 64',
    ctrlKeys.length === 16 && ctrlKeys.every((key) => key.data === String.fromCharCode(key.label.charCodeAt(1) - 64)));
  check('las de un shell y de nano están: K, U, W, R, L, D, Z, A, E, G, V e Y',
    ['K', 'U', 'W', 'R', 'L', 'D', 'Z', 'A', 'E', 'G', 'V', 'Y'].every((letter) => consoleById.get(`ctrl-${letter.toLowerCase()}`)?.label === `^${letter}`));
  check('la CLI se ve en una línea y la Consola en dos',
    terminalKeyRows('cli').length === 1 && terminalKeyRows('cli')[0] === TERMINAL_KEYS &&
    terminalKeyRows('console') === CONSOLE_KEY_ROWS);

  check('cada tecla tiene su texto, con sus valores puestos',
    everyKey.every((key) => {
      const text = t(key.titleKey, key.titleParams);
      return text.length > 0 && !text.includes('{{');
    }));
  check('los textos nuevos, en español',
    t('narrow.keys.enter') === 'Enter (confirma la opción marcada)' &&
    t('narrow.keys.number', { number: '2' }) === 'Tecla 2 (elige la opción 2 de un menú)' &&
    t('narrow.keys.ctrl', { letter: 'K' }) === 'Ctrl+K' && t('narrow.keys.ctrlT') === 'Ctrl+T (en Codex muestra la transcripción)');

  // El cableado: qué fila ve cada vista, y que un botón no le robe el foco al teclado en pantalla.
  const shell = readFileSync(join(WEB, 'src', 'NarrowShell.tsx'), 'utf8');
  const keysView = readFileSync(join(WEB, 'src', 'TerminalKeys.tsx'), 'utf8');
  check('la Consola ve su fila y la CLI la suya, y al cambiar de vista la fila vuelve al principio',
    /const keysKind = view === 'console' \? 'console' : 'cli';/.test(shell) &&
    /<TerminalKeys key=\{keysKind\} kind=\{keysKind\} onKey=\{onTerminalKey\} \/>/.test(shell) &&
    /terminalKeyRows\(kind\)/.test(keysView));
  check('cada botón manda su secuencia, y no toma el foco: si no, el teclado en pantalla se cerraría',
    /onClick=\{\(\) => onKey\(key\.data\)\}/.test(keysView) && /onPointerDown=\{\(event\) => event\.preventDefault\(\)\}/.test(keysView));
}

// --- 3b. Enter en el cuadro de escritura --------------------------------------------
{
  const key = (mods = {}) => ({ shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...mods });
  check('en la PC, Enter manda y Shift+Enter o Alt+Enter no',
    enterSubmits(key(), false) && !enterSubmits(key({ shiftKey: true }), false) && !enterSubmits(key({ altKey: true }), false));
  check('en una pantalla táctil, Enter salta de línea: se manda con el botón',
    !enterSubmits(key(), true) && !enterSubmits(key({ shiftKey: true }), true));
  check('con un teclado físico en la pantalla táctil, Ctrl+Enter (o Cmd+Enter) manda',
    enterSubmits(key({ ctrlKey: true }), true) && enterSubmits(key({ metaKey: true }), true) &&
    !enterSubmits(key({ ctrlKey: true, shiftKey: true }), true));
}

// --- 3c. Deslizar el dedo sobre la terminal -----------------------------------------
{
  check('un toque que se mueve poco no es un arrastre: sigue abriendo el teclado',
    !isDrag(0, 0) && !isDrag(DRAG_SLOP_PX - 1, 0) && !isDrag(3, -3) && isDrag(0, DRAG_SLOP_PX + 1) && isDrag(-10, 2));
  // El dedo sube 300 px en 60 ms: la terminal va hacia el final, como la rueda hacia abajo.
  const flick = [{ t: 1000, y: 700 }, { t: 1020, y: 600 }, { t: 1040, y: 500 }, { t: 1060, y: 400 }];
  const up = releaseVelocity(flick, 1065);
  check('soltar tras un deslizón rápido hacia arriba da velocidad hacia el final', up > 4 && up <= MOMENTUM_MAX_VELOCITY, String(up));
  const down = releaseVelocity(flick.map((sample) => ({ ...sample, y: 1100 - sample.y })), 1065);
  check('y hacia abajo, hacia el principio, con la misma rapidez', Math.abs(down + up) < 1e-9, String(down));
  check('muy rápido no pasa del tope: un dedo no manda miles de líneas',
    releaseVelocity([{ t: 0, y: 2000 }, { t: 10, y: 0 }], 10) === MOMENTUM_MAX_VELOCITY);
  check('si el dedo se quedó quieto antes de soltar, no hay inercia', releaseVelocity(flick, 1200) === 0);
  check('con una sola muestra, tampoco', releaseVelocity([{ t: 0, y: 10 }], 5) === 0 && releaseVelocity([], 5) === 0);
  check('sólo cuenta el final del gesto: un arranque lento no frena un final rápido',
    releaseVelocity([{ t: 0, y: 900 }, { t: 500, y: 890 }, ...flick.map((s) => ({ ...s, t: s.t - 400 }))], 665) > 4);

  // La inercia se frena sola, cada vez menos, y siempre termina.
  let velocity = up;
  let travelled = 0;
  let frames = 0;
  let slowing = true;
  while (velocity !== 0 && frames < 10_000) {
    const step = momentumStep(velocity, 16);
    if (Math.abs(step.velocity) > Math.abs(velocity)) slowing = false;
    travelled += step.delta;
    velocity = step.velocity;
    frames += 1;
  }
  check('la inercia avanza en la dirección del gesto, se frena y termina en menos de 4 s',
    travelled > 300 && slowing && frames < 250 && velocity === 0, `${Math.round(travelled)} px en ${frames} cuadros`);
  check('por debajo del mínimo no arranca', momentumStep(MOMENTUM_MIN_VELOCITY / 2, 16).velocity === 0);
  check('un cuadro muy tardío (la pestaña estuvo en segundo plano) no hace saltar la terminal',
    Math.abs(momentumStep(2, 5000).delta) <= 2 * 50);
  // xterm redondea el desplazamiento: los restos se juntan para no perder distancia.
  let carry = 0;
  let sent = 0;
  for (let i = 0; i < 12; i++) {
    const whole = wholePixels(carry + 0.25);
    sent += whole.pixels;
    carry = whole.rest;
  }
  check('los restos de píxel se acumulan: doce pasos de 0,25 px mandan 3 px', sent === 3 && carry === 0, `${sent} + ${carry}`);
  const negative = wholePixels(-2.7);
  check('y hacia atrás igual', negative.pixels === -2 && Math.abs(negative.rest + 0.7) < 1e-9, json(negative));
}

// --- 4. El CSS de la vista angosta no se sale de sus @media ---------------------
{
  const css = readFileSync(join(WEB, 'src', 'styles.css'), 'utf8');
  /** El cuerpo del bloque `@media <query>`, por conteo de llaves. */
  const mediaBlock = (query) => {
    const starts = [];
    for (let at = css.indexOf(`@media ${query}`); at !== -1; at = css.indexOf(`@media ${query}`, at + 1)) starts.push(at);
    if (starts.length !== 1) return { count: starts.length, body: '' };
    const open = css.indexOf('{', starts[0]);
    let depth = 0;
    for (let i = open; i < css.length; i++) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) return { count: 1, body: css.slice(open + 1, i) };
      }
    }
    return { count: 1, body: '' };
  };
  /**
   * Los selectores de un bloque, uno por regla y por coma, sin comentarios. Un
   * `@container` adentro (el medidor del plan, §6.37) no es un selector: cuenta
   * lo que va dentro de el.
   */
  const selectors = (body) =>
    body
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('}')
      .map((rule) => {
        const parts = rule.split('{');
        return parts.length < 2 ? '' : parts[parts.length - 2].replace(/^\s*@container[^{]*$/, '').trim();
      })
      .filter((selector) => selector.length > 0)
      .flatMap((selector) => selector.split(',').map((part) => part.trim()));

  const narrow = mediaBlock(NARROW_MEDIA_QUERY);
  check('hay un solo bloque @media de la vista angosta, y no está vacío', narrow.count === 1 && narrow.body.trim().length > 0);
  const narrowSelectors = selectors(narrow.body);
  const loose = narrowSelectors.filter((selector) => !/^(\.app-narrow\b|\.narrow-)/.test(selector));
  check(`las ${narrowSelectors.length} reglas de la vista angosta llevan .app-narrow o .narrow-: el escritorio no las ve`,
    narrowSelectors.length > 20 && loose.length === 0, loose.slice(0, 5).join(' | '));

  const touch = mediaBlock(TOUCH_MEDIA_QUERY);
  check('hay un solo bloque @media táctil', touch.count === 1 && touch.body.trim().length > 0);
  const touchSelectors = selectors(touch.body);
  const ALLOWED_TOUCH = /^(\.session-action|\.session-continue|\.session-move|\.session-scheduled|\.session-row|\.project-action|\.project-actions|\.tab-close|\.chip-remove|\.turn-actions|\.turn-reply|\.composer-quote|\.tree-action|\.md-code-copy|\.strip-tab-close|\.icon-button|\.tree-item|\.session-item|\.project-row|\.tab\b|\.question-option|\.side-panel-tab|\.strip-tab\b|\.link-button|\.sidebar-scheduled-line|\.scheduled-closed-actions|\.narrow-)/;
  const foreign = touchSelectors.filter((selector) => !ALLOWED_TOUCH.test(selector));
  check('el bloque táctil solo toca lo que aparecía con el mouse y los objetivos táctiles', foreign.length === 0, foreign.slice(0, 5).join(' | '));
  // En la regla que los muestra, no en cualquiera del bloque: un tamaño de dedo
  // para un botón invisible no sirve (29-10-2026).
  const shownRule = touch.body
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('}')
    .map((rule) => rule.split('{'))
    .find((parts) => parts.length === 2 && /opacity:\s*1;/.test(parts[1]) && /pointer-events:\s*auto;/.test(parts[1]));
  const shown = shownRule === undefined ? [] : shownRule[0].split(',').map((part) => part.trim());
  check('lo que aparecía con el mouse queda visible en táctil',
    ['.session-action', '.project-action', '.session-continue', '.session-move', '.tab-close', '.chip-remove', '.turn-actions', '.turn-reply', '.tree-action', '.md-code-copy']
      .every((selector) => shown.includes(selector)), shown.join(' '));
  check('fuera de los dos @media no hay ninguna regla .narrow-',
    !/^\s*\.narrow-/m.test(css.replace(narrow.body, '').replace(touch.body, '')));

  // El chat velado conserva su tamaño (y su scroll), pero no se ve ni se toca nada de
  // adentro: la regla táctil deja visibles los botones de copiar, y sin el
  // `!important` le ganaban al velo y quedaban flotando sobre la otra vista.
  check('el chat velado esconde todo lo de adentro, también lo que lo táctil deja a la vista',
    /\.narrow-pane-veiled,\s*\.narrow-pane-veiled \*\s*\{\s*visibility:\s*hidden !important;\s*pointer-events:\s*none !important;\s*\}/.test(narrow.body));
  check('cada vista apilada es su propia capa: un z-index de adentro no pinta sobre la siguiente',
    /\n  \.narrow-pane \{[^}]*isolation:\s*isolate;/.test(narrow.body));
  const outside = css.replace(narrow.body, '').replace(touch.body, '');
  check('la terminal se queda con el gesto del dedo, en cualquier ancho',
    /\n\.terminal-surface \{[^}]*touch-action:\s*none;/.test(outside));

  // La fila de teclas: una o dos líneas dentro de una caja que se desliza de lado.
  check('la fila de teclas se desliza de lado, y sus líneas miden lo que la más larga para terminar alineadas',
    /\n {2}\.narrow-keys \{[^}]*overflow-x:\s*auto;/.test(narrow.body) &&
    /\n {2}\.narrow-keys-grid \{[^}]*width:\s*max-content;[^}]*min-width:\s*100%;/.test(narrow.body));
  const keyRule = narrow.body.indexOf('.narrow-key {');
  check('Enter lleva su color y su ancho después de `.narrow-key`: antes, la regla de todas se los pisa',
    keyRule > -1 && narrow.body.indexOf('.narrow-key-primary {') > keyRule);
}

// --- 4b. La app del teléfono (hito 38, Fase B) -------------------------------------
{
  const closed = { dialogOpen: false, sheetOpen: false, drawerOpen: false };
  check('Atrás cierra lo de más arriba primero: diálogo, hoja, cajón',
    narrowBackAction({ dialogOpen: true, sheetOpen: true, drawerOpen: true, view: 'cli' }) === 'close-dialog' &&
    narrowBackAction({ dialogOpen: false, sheetOpen: true, drawerOpen: true, view: 'cli' }) === 'close-sheet' &&
    narrowBackAction({ dialogOpen: false, sheetOpen: false, drawerOpen: true, view: 'cli' }) === 'close-drawer');
  check('sin nada encima vuelve al chat, y en el chat no hace nada: la app se va al fondo',
    narrowBackAction({ ...closed, view: 'git' }) === 'show-chat' && narrowBackAction({ ...closed, view: 'console' }) === 'show-chat' &&
    narrowBackAction({ ...closed, view: 'chat' }) === null);
  check('la app se reconoce por su marca en el user agent, y un navegador no',
    insidePhoneApp('Mozilla/5.0 (Linux; Android 15; wv) Chrome/124.0 Mobile Safari/537.36 AgentWorkbenchAndroid/0.1.0') &&
    !insidePhoneApp('Mozilla/5.0 (Linux; Android 15) Chrome/124.0 Mobile Safari/537.36') && PHONE_APP_UA_TOKEN === 'AgentWorkbenchAndroid/');
  check('el contrato con la app: la función de Atrás y las direcciones de ajustes y desconectar',
    NATIVE_BACK_HOOK === 'agentWorkbenchBack' && PHONE_APP_SETTINGS_URL === 'agentworkbench://settings' &&
    PHONE_APP_DISCONNECT_URL === 'agentworkbench://disconnect');
  check('los enlaces de la app, en la fila de Conexión, y el selector de sonido tienen sus textos',
    t('narrow.menu.chimeSystem') === 'Del sistema' && t('narrow.menu.chimePage') === 'De esta web' && t('narrow.menu.phoneAppSettings') === 'Ajustes' &&
    t('narrow.menu.phoneAppDisconnect') === 'Desconectar');
}

// --- 5. El viewport -------------------------------------------------------------------
{
  const html = readFileSync(join(WEB, 'index.html'), 'utf8');
  const viewport = /<meta\s+name="viewport"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';
  check('el viewport llega a los bordes y se achica con el teclado en pantalla',
    /width=device-width/.test(viewport) && /viewport-fit=cover/.test(viewport) && /interactive-widget=resizes-content/.test(viewport), viewport);
  check('theme-color, para la barra del sistema', /<meta name="theme-color"/.test(html));
}

// --- 6. Las ramas aparte en el teléfono (hito 48, §6.38) ----------------------------
// Lo mismo que en la PC (decisión 5): la hoja de pestañas lleva la etiqueta de
// rama y el color del proyecto con las mismas reglas que la barra de pestañas.
{
  const shell = readFileSync(join(WEB, 'src', 'NarrowShell.tsx'), 'utf8');
  const tabBar = readFileSync(join(WEB, 'src', 'TabBar.tsx'), 'utf8');
  check('la hoja de pestañas y la barra usan la misma regla de la etiqueta de rama',
    /tabBranch\(terminal, terminals, platform\)/.test(shell) && /tabBranch\(terminal, terminals, platform\)/.test(tabBar));
  check('y el mismo color de proyecto',
    /projectColor\(tabColorCwd\(terminal\)\)/.test(shell) && /projectColor\(tabColorCwd\(activeTerminal\)\)/.test(shell) &&
      /projectColor\(tabColorCwd\(terminal\)\)/.test(tabBar));
  // 15-12-2026: el nombre primero, y la rama dentro del texto, en las dos.
  const labelText = /<TabLabelText name=\{tabName\(terminal, sessionTitle\)\} branch=\{branch\} place=\{tabPlace\(terminal\)\} \/>/;
  check('y la misma etiqueta: el nombre primero, después la rama y la carpeta',
    labelText.test(shell) && labelText.test(tabBar) && !/<span className="tab-branch">/.test(shell));
  check('arriba, la pestaña activa del teléfono también dice su título',
    /defaultTabLabel\(activeTerminal, sessionTitles\.get\(activeTerminal\.terminalId\)\)/.test(shell));
}

// --- 7. La barra del hilo plegable (29-10-2026) ---------------------------------------
// Se pliegan la búsqueda y sus botones; los medidores quedan siempre. En el
// teléfono empieza plegada, en la PC desplegada, y cada vista guarda la suya.
{
  check('la PC y la vista angosta guardan en claves distintas',
    threadToolsStorageKey(false) === THREAD_TOOLS_STORAGE_KEY && threadToolsStorageKey(true) === NARROW_THREAD_TOOLS_STORAGE_KEY &&
      THREAD_TOOLS_STORAGE_KEY !== NARROW_THREAD_TOOLS_STORAGE_KEY);
  check('sin nada guardado: desplegada en la PC, plegada en el teléfono',
    defaultThreadToolsOpen(false) === true && defaultThreadToolsOpen(true) === false);
  check('lo guardado vuelve tal cual, y lo que no tiene forma no se toma',
    parseStoredThreadTools(threadToolsValue(true)) === true && parseStoredThreadTools(threadToolsValue(false)) === false &&
      parseStoredThreadTools('true') === null && parseStoredThreadTools('') === null);

  // 16-11-2026: la lupa se separa de la flecha. La flecha muestra los botones; la
  // lupa abre el cuadro de búsqueda, que en el teléfono crece sobre la línea.
  const bar = (narrow, toolsOpen, searchOpen, compact = false) => threadBarLayout({ narrow, compact, toolsOpen, searchOpen });
  // 16-11-2026, antes de la 1.1.0: en una columna angosta de la PC el cuadro se
  // achicaba hasta quedar en la lupa. Sin lugar, la PC se comporta como el teléfono.
  check('PC sin lugar para el cuadro: la lupa, los botones y los dos medidores',
    json(bar(false, true, false, true)) ===
      json({ searchField: false, searchClosable: true, toolButtons: true, context: true, plan: 'beside-context' }));
  check('PC sin lugar, buscando: el cuadro con su × toma el lugar de los medidores, y los botones quedan',
    json(bar(false, true, true, true)) ===
      json({ searchField: true, searchClosable: true, toolButtons: true, context: false, plan: 'hidden' }));
  check('sin lugar no cambia nada plegada ni en el teléfono: ahí ya hay lugar, o ya es una lupa',
    json(bar(false, false, true, true)) === json(bar(false, false, true)) && json(bar(false, false, false, true)) === json(bar(false, false, false)) &&
      json(bar(true, true, false, true)) === json(bar(true, true, false)) && json(bar(true, true, true, true)) === json(bar(true, true, true)));
  check(`la lupa sola cuando el cuadro mide menos de ${SEARCH_FIELD_MIN_PX} px, y el cuadro vuelve con un margen: no parpadea`,
    SEARCH_FIELD_MIN_PX >= 120 && SEARCH_FIELD_HYSTERESIS_PX >= 20 &&
      nextCompactSearch(false, { fieldWidth: SEARCH_FIELD_MIN_PX - 1, freeWidth: 0 }) === true &&
      nextCompactSearch(false, { fieldWidth: SEARCH_FIELD_MIN_PX, freeWidth: 0 }) === false &&
      nextCompactSearch(false, { fieldWidth: null, freeWidth: 0 }) === false &&
      nextCompactSearch(true, { fieldWidth: null, freeWidth: SEARCH_FIELD_MIN_PX + 1 }) === true &&
      nextCompactSearch(true, { fieldWidth: null, freeWidth: SEARCH_FIELD_MIN_PX + SEARCH_FIELD_HYSTERESIS_PX }) === false);
  check('PC desplegada: el cuadro siempre a la vista y sin ×, los botones, y los dos medidores juntos',
    json(bar(false, true, false)) ===
      json({ searchField: true, searchClosable: false, toolButtons: true, context: true, plan: 'beside-context' }) &&
      json(bar(false, true, true)) === json(bar(false, true, false)));
  check('PC plegada: sólo la lupa y los medidores; con la lupa tocada, el cuadro con su ×',
    json(bar(false, false, false)) ===
      json({ searchField: false, searchClosable: false, toolButtons: false, context: true, plan: 'beside-context' }) &&
      json(bar(false, false, true)) ===
      json({ searchField: true, searchClosable: true, toolButtons: false, context: true, plan: 'beside-context' }));
  check('teléfono plegado: la lupa y el contexto en una línea; el de la semana se va con los botones',
    json(bar(true, false, false)) ===
      json({ searchField: false, searchClosable: true, toolButtons: false, context: true, plan: 'hidden' }));
  check('teléfono desplegado: los botones y el medidor de la semana, cada uno en su línea',
    json(bar(true, true, false)) ===
      json({ searchField: false, searchClosable: true, toolButtons: true, context: true, plan: 'own-line' }));
  check('teléfono buscando: el cuadro ocupa la línea y el contexto se esconde, plegada o no',
    bar(true, false, true).searchField && !bar(true, false, true).context && bar(true, false, true).plan === 'hidden' &&
      bar(true, true, true).searchField && !bar(true, true, true).context && bar(true, true, true).toolButtons);

  const view = readFileSync(join(WEB, 'src', 'ConversationView.tsx'), 'utf8');
  check('la vista dibuja lo que dice threadBarLayout: el cuadro, los botones y cada medidor',
    /threadBarLayout\(\{ narrow, compact, toolsOpen, searchOpen \}\)/.test(view) &&
      /\{bar\.searchField \? \(/.test(view) && /\{bar\.searchClosable && \(/.test(view) &&
      /\{bar\.plan === 'beside-context' && <PlanMeter/.test(view) && /\{bar\.context && \(\s*<ContextMeter/.test(view) &&
      /\{bar\.plan === 'own-line' && \(/.test(view));
  const toggleMarkup = view.match(/className="icon-button thread-tools-toggle"[\s\S]*?<\/button>/)?.[0] ?? '';
  check('la flecha ya no lleva la lupa: son dos botones',
    toggleMarkup.length > 0 && !toggleMarkup.includes('<SearchIcon') &&
      /className="icon-button thread-search-button"[\s\S]*?<SearchIcon \/>/.test(view));
  check('lo buscado se borra cuando el cuadro se va, y un acierto del buscador general lo abre',
    /if \(!threadBarLayout\(\{ narrow, compact, toolsOpen: next, searchOpen \}\)\.searchField\) setQuery\(''\);/.test(view) &&
      /const closeSearch = \(\): void => \{\s*setSearchOpen\(false\);\s*setQuery\(''\);/.test(view) &&
      /setQuery\(searchRequest\.query\);\s*setSearchOpen\(true\);/.test(view) &&
      /const needle = bar\.searchField \? query\.trim\(\) : '';/.test(view));
  check('la PC mide si hay lugar después de dibujar y al cambiar de ancho, pero no buscando ni en el teléfono',
    /const measuring = !narrow && toolsOpen && !searchOpen;/.test(view) &&
      /new ResizeObserver\(\(\) => measureCompact\(\)\)/.test(view) &&
      /useLayoutEffect\(\(\) => \{\s*if \(measuring\) measureCompact\(\);\s*\}\);/.test(view));
  // 29-11-2026: arrastrar el divisor de la columna derecha dejaba la ventana en
  // negro. La medida iba dentro de la función que se le pasa a `setCompact`, y
  // React la vuelve a correr en dibujados posteriores (al rehacer su cola detrás
  // de la del ResizeObserver): medía un cuadro que ya no estaba en la página, 0 px,
  // y pasaba a la lupa; el dibujado siguiente volvía al cuadro, y así hasta que
  // React cortaba el bucle desmontando la app. Se mide antes y llega el valor, con
  // la fila que se midió: sin cuadro, la de la lupa.
  const measureBody = view.match(/const measureCompact = useCallback\(\(\) => \{([\s\S]*?)\n {2}\}, \[\]\);/)?.[1] ?? '';
  check('la PC mide antes de decidir: a setCompact le llega el valor, no una función que mida (pantalla negra al arrastrar el divisor)',
    measureBody.includes('getBoundingClientRect') && !/setCompact\(\s*\(/.test(measureBody) &&
      /setCompact\(\s*nextCompactSearch\(field === null, \{/.test(measureBody));
  check('al quedarse sin lugar con algo buscado, el cuadro sigue abierto con su texto',
    /if \(compact && query\.trim\(\)\.length > 0\) setSearchOpen\(true\);/.test(view));

  const css = readFileSync(join(WEB, 'src', 'styles.css'), 'utf8');
  // `flex: 1 1 0` y no `auto`: con su ancho propio la línea se partiría en vez de achicarse.
  check('en el teléfono, la primera línea no se parte: el contexto se achica a la derecha en vez de bajar',
    /\n {2}\.app-narrow \.thread-meters \{[^}]*flex: 1 1 0;[^}]*min-width: 0;[^}]*justify-content: flex-end;/.test(css));
  check('en el teléfono, los botones y el medidor de la semana ocupan cada uno su línea, alineados a la izquierda',
    /\n {2}\.app-narrow \.thread-tool-buttons \{[^}]*flex: 0 0 100%;[^}]*justify-content: flex-start;/.test(css) &&
      /\n {2}\.app-narrow \.thread-plan-line \{[^}]*flex: 0 0 100%;/.test(css) &&
      /\n {2}\.app-narrow \.thread-plan-line:empty \{\s*display: none;/.test(css));
  check('en el escritorio el envoltorio de los botones no es una caja: quedan como estaban',
    /\n\.thread-tool-buttons \{\s*display: contents;\s*\}/.test(css));
}

// --- 7b. La barra del hilo no se sale de su columna (30-11-2026) -----------------------
// Cuatro anchos fijos del CSS decían qué se escondía, medidos cuando la fila tenía
// menos botones: con "Compactar" a la vista se pintaba encima de la columna de al
// lado. Ahora la fila se mide y prueba pasos, en orden, hasta que cabe.
{
  /** Qué pasos probó y con cuál se quedó, si cabe desde el paso `from` (o ninguno). */
  const run = (steps, from) => {
    const tried = [];
    const kept = fitThreadBar(steps, (cuts) => {
      tried.push(json(cuts));
      return from !== null && tried.length > from;
    });
    return { tried, kept: json(kept) };
  };
  const steps = THREAD_BAR_STEPS;
  const all = steps.map(json);
  check('con lugar no suelta nada, y no prueba más', json(run(steps, 0)) === json({ tried: [all[0]], kept: '[]' }));
  check('sin lugar prueba en orden y se queda con el primero que cabe',
    json(run(steps, 3)) === json({ tried: all.slice(0, 4), kept: all[3] }));
  check('si ninguno alcanza, el último, después de probarlos todos',
    json(run(steps, null)) === json({ tried: all, kept: all[all.length - 1] }));

  /** En qué orden aparece cada cosa que se suelta. */
  const order = (list) => list.flat().filter((cut, index, flat) => flat.indexOf(cut) === index);
  check('en la PC ceden en orden: las barritas se acortan, la otra ventana del plan, su palabra, su barra, la del contexto, los textos de CLI y Rama, el plan, los botones y el texto sin medir',
    json(order(steps)) ===
      json(['short-bars', 'no-extra', 'no-plan-word', 'no-plan-bar', 'no-context-bar', 'no-tool-text', 'no-plan', 'no-tools', 'short-text']));
  check('antes de esconder una palabra con las dos ventanas o con una, las barritas se acortan',
    json(steps[1]) === json(['short-bars']) && json(steps[2]) === json(['no-extra']) && json(steps[3]) === json(['no-extra', 'short-bars']) &&
      steps.findIndex((cuts) => cuts.includes('no-plan-word')) === 4);
  // Lo que se escondió no vuelve en un paso posterior: si no, un paso más angosto ocuparía más.
  const implied = { 'no-plan': ['no-extra', 'no-plan-word', 'no-plan-bar'], 'no-tools': ['no-tool-text'] };
  const hidden = (cuts) => new Set(cuts.filter((cut) => cut !== 'short-bars').flatMap((cut) => [cut, ...(implied[cut] ?? [])]));
  check('lo que se esconde en un paso sigue escondido en los siguientes',
    steps.every((cuts, index) => index === 0 || [...hidden(steps[index - 1])].every((cut) => hidden(cuts).has(cut))));
  check('en el teléfono ceden la barra del contexto y su texto sin medir: nunca la semana ni los botones, que tienen su línea',
    json(NARROW_THREAD_BAR_STEPS) === json([[], ['short-bars'], ['no-context-bar'], ['no-context-bar', 'short-text']]) &&
      [true, false].every((searching) => threadBarSteps({ narrow: true, searching }) === NARROW_THREAD_BAR_STEPS) &&
      threadBarSteps({ narrow: false, searching: false }) === THREAD_BAR_STEPS);
  const searchSteps = threadBarSteps({ narrow: false, searching: true });
  check('buscando en la PC, lo mismo y un paso más: si ni así alcanza, el cuadro toma el lugar de los medidores',
    searchSteps === SEARCHING_THREAD_BAR_STEPS && json(searchSteps.slice(0, -1)) === json(steps) && json(searchSteps[searchSteps.length - 1]) === json(['no-meters', 'no-tools']));

  const css = readFileSync(join(WEB, 'src', 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const named = [...new Set([...css.matchAll(/\[data-fit~='([a-z-]+)'\]/g)].map((match) => match[1]))].sort();
  check('cada cosa que se suelta tiene su regla, y ninguna regla nombra otra',
    json(named) === json([...THREAD_BAR_CUTS].sort()) && json(order(searchSteps).sort()) === json([...THREAD_BAR_CUTS].sort()), json(named));
  // El contexto es lo que siempre se ve (pedido del usuario): su palabra, "Compactar" y su número no se sueltan.
  // Buscando sí, con los dos medidores enteros, y solo ahí: el cuadro toma su lugar.
  const fitRules = [...css.matchAll(/\n([^{}]*\[data-fit~=[^{}]*)\{([^}]*)\}/g)];
  const hides = fitRules.filter((rule) => /display: none/.test(rule[2])).flatMap((rule) => rule[1].split(',').map((selector) => selector.trim()));
  check('la palabra del contexto, "Compactar" y el número no se esconden nunca sin estar buscando',
    ![...steps, ...NARROW_THREAD_BAR_STEPS].flat().includes('no-meters') && hides.length >= THREAD_BAR_CUTS.length - 2 &&
      hides.every((selector) => !/meter-slot|meter-compact-button/.test(selector) && (!/meter-label|meter-value/.test(selector) || /\.plan-meter /.test(selector))),
    json(hides));
  check('lo que se acorta con puntos suspensivos es el texto de un contexto sin medir, nunca un número',
    fitRules.filter((rule) => /short-text/.test(rule[1])).length === 2 && fitRules.filter((rule) => /short-text/.test(rule[1])).every((rule) => /\.meter-idle(?: \.meter-value)?\s*$/.test(rule[1])) &&
      /text-overflow: ellipsis;/.test(fitRules.find((rule) => /short-text'\] \.thread-meters \.meter-idle \.meter-value/.test(rule[1]))?.[2] ?? ''));
  check('el plan solo se suelta al lado del contexto: en el teléfono tiene su línea y no pierde la semana',
    hides.filter((selector) => /plan-/.test(selector)).length > 0 && hides.filter((selector) => /plan-/.test(selector)).every((selector) => /\.thread-meters \.plan-/.test(selector)), json(hides));
  check('ningún corte por un ancho fijo, y pase lo que pase la fila no pinta encima de la columna de al lado',
    !/container-name: thread/.test(css) && !/@container[^{]*\{[^}]*\.(?:plan|meter|thread|conversation)-/.test(css) &&
      /\n\.conversation-search \{[^}]*overflow-x: clip;/.test(css));
  check('el cuadro que abrió la lupa no se queda sin ancho por los medidores: en la PC ceden ellos; en el teléfono, como estaba',
    /\n\.conversation-search-field-closable \{\s*min-width: 140px;\s*\}/.test(css) &&
      /\n {2}\.app-narrow \.conversation-search-field-closable \{\s*min-width: 0;\s*\}/.test(css) && SEARCH_FIELD_MIN_PX === 140);

  const view = readFileSync(join(WEB, 'src', 'ConversationView.tsx'), 'utf8');
  const hook = readFileSync(join(WEB, 'src', 'useThreadBarFit.ts'), 'utf8');
  check('la vista mide su barra, y sabe cuándo se está buscando; sin los cortes viejos',
    /useThreadBarFit\(barRef, \{ narrow, searching: bar\.searchField && bar\.searchClosable \}\);/.test(view) &&
      /\}, \[rowRef, narrow, searching\]\);/.test(hook) && !/thread-bar-busy/.test(view + css));
  check('se vuelve a medir al cambiar el ancho de la fila o lo que tiene adentro, pero no por su propio `data-fit`: sería un bucle',
    /new ResizeObserver\(fit\)/.test(hook) && /sizes\?\.observe\(row\);/.test(hook) && /changes\.observe\(row, \{ subtree: true, childList: true, characterData: true \}\);/.test(hook) &&
      !/attributes: true|attributeFilter/.test(hook));
  check('y no toca el estado de React: la ventana en negro del 29-11 salió de medir adentro de un set',
    !/useState|setState/.test(hook) && /row\.dataset\.fit = /.test(hook));
  // El cuadro o la lupa se decide con la fila entera: si lo que suelta le devolviera lugar, irían y vendrían.
  const measureBody = view.match(/const measureCompact = useCallback\(\(\) => \{([\s\S]*?)\n {2}\}, \[\]\);/)?.[1] ?? '';
  check('la lupa se decide con la fila entera, y después vuelve lo que había soltado',
    /const fitted = element\.dataset\.fit;\s*if \(fitted !== undefined\) element\.dataset\.fit = '';[\s\S]*getBoundingClientRect[\s\S]*if \(fitted !== undefined\) element\.dataset\.fit = fitted;\s*$/.test(measureBody));
}

// --- 8. Los botones fuera del cuadro de escritura (16-11-2026) ------------------------
// Enviar, Detener y la voz salen del cuadro a la barra de abajo, a la derecha, en
// la PC y en el teléfono. En el teléfono la barra son dos filas fijas (lo que se
// agrega y el modo; el modelo y el esfuerzo) y los botones, a su derecha, ocupan
// el alto de las dos. Sin CLI, en el teléfono la barra no se dibuja.
{
  const composer = readFileSync(join(WEB, 'src', 'Composer.tsx'), 'utf8');
  const app = readFileSync(join(WEB, 'src', 'App.tsx'), 'utf8');
  check('los botones van en la barra, en las dos vistas: dentro del cuadro no queda ninguno',
    !composer.includes('composer-field-actions') &&
      /const barActions = \(\s*<div className="composer-bar-actions"[^>]*>\s*\{fieldActions\}\s*<\/div>\s*\);/.test(composer) &&
      (composer.match(/\{barActions\}/g) ?? []).length === 1 && (app.match(/\bnarrow=\{narrow\}/g) ?? []).length >= 2);
  check('una sola estructura: los dos grupos a la izquierda (el segundo, solo con modelo o esfuerzo) y los botones a la derecha',
    /<div className="composer-bar-rows">\s*<div className="composer-bar-row">\s*\{barTools\}\s*\{leading\}\s*<\/div>\s*\{controls !== undefined && <div className="composer-bar-row composer-bar-controls">\{controls\}<\/div>\}\s*<\/div>\s*\{barActions\}/.test(composer));
  check('sin CLI, en el teléfono la barra de abajo no se dibuja (todo estaría apagado)',
    /\{!\(narrow && disabled\) && \(\s*<div className="composer-bar">/.test(composer));
  const css = readFileSync(join(WEB, 'src', 'styles.css'), 'utf8');
  check('el texto usa todo el ancho del cuadro, en las dos vistas',
    /\n\.composer-field \.composer-input \{[^}]*padding-right: 10px;/.test(css) && !/\.composer-field-actions/.test(css) &&
      !/\.app-narrow \.composer-field \.composer-input/.test(css));
  check('los botones reservan su lugar: Enviar no corre a los demás al aparecer',
    /\n\.composer-bar-actions \{[^}]*min-width: calc\(34px \* var\(--composer-slots, 1\) - 6px\);/.test(css) &&
      /\n {2}\.app-narrow \.composer-bar-actions \{[^}]*min-width: calc\(42px \* var\(--composer-slots, 1\) - 6px\);/.test(css));
  check('en la PC los grupos van en una fila, el segundo contra los botones, y si no caben el segundo baja',
    /\n\.composer-bar-rows \{[^}]*flex: 1 1 auto;[^}]*min-width: 0;[^}]*flex-wrap: wrap;/.test(css) &&
      /\n\.composer-bar-controls \{\s*margin-left: auto;\s*\}/.test(css) && /\n\.composer-bar \{[^}]*align-items: center;/.test(css));
  check('en el teléfono, siempre dos filas, una sobre otra y a la izquierda, y los botones centrados en su alto',
    /\n {2}\.app-narrow \.composer-bar-rows \{[^}]*flex-direction: column;[^}]*flex-wrap: nowrap;/.test(css) &&
      /\n {2}\.app-narrow \.composer-bar-controls \{\s*margin-left: 0;\s*\}/.test(css) &&
      /\n {2}\.app-narrow \.composer-bar \{[^}]*flex-wrap: nowrap;[^}]*align-items: center;/.test(css));
}

// --- 9. Copiar en táctil, en la línea de la hora (16-11-2026) -------------------------
// Siempre a la vista, arriba a la derecha tapaban el final de la primera línea.
{
  const css = readFileSync(join(WEB, 'src', 'styles.css'), 'utf8');
  const touch = css.slice(css.indexOf('@media (hover: none) {'));
  check('en táctil, copiar y volver van abajo, a la altura del relleno de su mensaje',
    /\n {2}\.turn-actions \{\s*top: auto;\s*bottom: var\(--turn-actions-bottom, 2px\);\s*\}/.test(touch) &&
      /\n\.turn-user \{[^}]*padding: 8px 12px;[^}]*--turn-actions-bottom: 8px;/.test(css));
  check('y la línea de la hora crece a su alto: no pisan la última línea del texto',
    /\n {2}\.turn-actions ~ \.turn-meta \{\s*min-height: 26px;\s*\}/.test(touch));
}

// --- 10. La pestaña de la PC: la × y la rama no le quitan lugar al nombre (15-12-2026) ---
// Con mouse la × va encima del final del nombre; en táctil se ve siempre y sigue en su lugar.
{
  const css = readFileSync(join(WEB, 'src', 'styles.css'), 'utf8');
  const hoverBlocks = [...css.matchAll(/@media \(hover: hover\) \{([\s\S]*?)\r?\n\}/g)].map((match) => match[1]);
  check('con mouse, la × de la pestaña va encima del final del nombre, que se desvanece debajo',
    hoverBlocks.some((body) => /\.tab-close \{[^}]*position: absolute;/.test(body) && /\.tab-active \.tab-label \{[^}]*mask-image:/.test(body)));
  check('y solo con mouse: fuera de ese bloque la × sigue en su lugar',
    (css.match(/\.tab-close \{[^}]*position: absolute;/g) ?? []).length === 1);
  // 26-12-2026, §6.8.2: al mínimo la × queda en el centro, y el clic para abrir la pestaña la cerraba.
  const narrowClose = css.match(/\n\.tab\[data-narrow\]:not\(\.tab-active\) \.tab-close \{([^}]*)\}/)?.[1] ?? '';
  check('en una pestaña angosta que no es la activa la × no se ve, y guarda su lugar: sacarla cambiaría el ancho que decide si es angosta',
    /visibility: hidden;/.test(narrowClose) && !/display/.test(narrowClose));
  check('y ahí el nombre no se desvanece: no hay nada encima',
    hoverBlocks.some((body) => /\.tab:hover:not\(\.tab-pending\):not\(\[data-narrow\]\) \.tab-label,\s*\.tab-active \.tab-label \{/.test(body)));
  check('la rama y la revisión van en línea: si no entran se recortan, y no esconden el nombre que sigue',
    /\n\.tab-branch \{\s*display: inline;/.test(css) && /\n\.tab-review \{\s*display: inline;/.test(css));

  // El nombre y el cuadro de renombrar, con la letra de la ruta del encabezado (16-12-2026, pedido
  // del usuario). Se compara contra `.meta`: si una cambia, la otra tiene que seguirla.
  const ruleOf = (selector) => css.match(new RegExp(`\\n${selector.replace('.', '\\.')} \\{([^}]*)\\}`))?.[1] ?? '';
  const declared = (rule, property) => rule.match(new RegExp(`(?:^|\\n)\\s*${property}: ([^;]+);`))?.[1] ?? null;
  const pathFont = { family: declared(ruleOf('.meta'), 'font-family'), size: declared(ruleOf('.meta'), 'font-size') };
  const sameAsPath = (selector) =>
    pathFont.family !== null && pathFont.size !== null &&
    declared(ruleOf(selector), 'font-family') === pathFont.family && declared(ruleOf(selector), 'font-size') === pathFont.size;
  check('el nombre de la pestaña y el cuadro de renombrarla van con la letra de la ruta del encabezado',
    sameAsPath('.tab-label') && sameAsPath('.tab-input'), JSON.stringify(pathFont));
  check('con su alto de línea: la pestaña no cambia de alto, y renombrar no la agranda',
    declared(ruleOf('.tab-label'), 'line-height') === '17px' && declared(ruleOf('.tab-input'), 'line-height') === '13px');
}

console.log(failures === 0 ? '\nTodo bien.' : `\n${failures} fallo(s).`);
process.exit(failures === 0 ? 0 : 1);
