/**
 * Chequeo de la pregunta leida de la pantalla (23-10-2026, §5.5.4).
 *
 *   npx tsx scripts/check-live-question.mjs
 *
 * Claude Code no escribe la pregunta de `AskUserQuestion` en su historial hasta
 * que se contesta, y la app la lee del menu que la CLI dibuja. Lo que se rompe
 * en silencio:
 *
 *  - **Contestar otra cosa.** Una lectura que corre las opciones, o un menu
 *    tocado en la solapa CLI que se toma por recien abierto: los numeros eligen
 *    otra opcion, o caen dentro de un texto. Nada se manda sin releer
 *    (`verify`), y el lector es estricto: lo que no tiene la forma medida no es
 *    una pregunta.
 *  - **Leer lo que no se contesta con teclas.** Varias preguntas (se ve una),
 *    opciones con vista previa (el numero no contesta), la lista recortada de
 *    una terminal baja, la pantalla de enviar.
 *  - **Mostrarla dos veces**, si la linea del historial llego antes de
 *    contestarla.
 *  - **Que la tarjeta cambie de id** por un redibujo a medias: la web perderia
 *    lo que ya se mando.
 *  - **Decir "Respondida" sin CLI** (24-10-2026, §5.5.3). Una pestana dormida
 *    o terminada no recibe la respuesta: la tarjeta no la acepta, y una que
 *    llega igual al servidor vuelve como `answer-failed`.
 *  - **Contestar la pregunta de una CLI que se cerro** (24-10-2026, §5.5.3).
 *    Reabierta, la CLI no vuelve a abrir su menu: la tarjeta no la acepta, el
 *    servidor no la da por pendiente y no esconde una igual de la CLI de ahora.
 *
 * Las pantallas son las medidas: con la CLI 2.1.309 (`fixtures/question-screens.mjs`)
 * y, del menu nuevo, con la 2.1.358 (`fixtures/question-ask-screens.mjs`).
 * No lanza la CLI, no carga node-pty y no lee `~/.claude`: el home apunta a una
 * carpeta temporal antes de importar nada.
 */

import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = await mkdtemp(path.join(tmpdir(), 'agent-workbench-check-live-question-'));
process.env.HOME = root;
process.env.USERPROFILE = root;
process.env.APPDATA = path.join(root, 'AppData', 'Roaming');
process.env.LOCALAPPDATA = path.join(root, 'AppData', 'Local');

const shared = await import('@agent-workbench/shared');
const screens = await import('./fixtures/question-screens.mjs');
const ask = await import('./fixtures/question-ask-screens.mjs');
const { readQuestionScreen, createClaudeCodeScreenQuestions, QUESTION_WAITING_FOR } = await import(
  '../src/agents/claude-code/question-screen.ts'
);
const { LiveQuestionWatch, LIVE_QUESTION_ID_PREFIX } = await import('../src/live-question.ts');
const { buildAnswerKeys, answerKeysRefusal, ANSWER_FREE_TEXT_MULTI_TEXT, ANSWER_INVALID_TEXT } = await import(
  '../src/pty-input.ts'
);
const { ConversationHub } = await import('../src/conversation-hub.ts');
const { AgentRegistry } = await import('../src/agents/registry.ts');
const { createClaudeCodeAdapter } = await import('../src/agents/claude-code/index.ts');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' - ' + extra : ''}`);
  if (!ok) failures++;
};
const json = (value) => JSON.stringify(value);
const same = (a, b) => json(a) === json(b);

/** Espera por condicion, con tope: nunca un tiempo fijo. */
async function waitFor(condition, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return condition();
}

/** La pregunta del input real, en la forma que lee la pantalla. */
const itemOf = (scenario) => {
  const question = screens.INPUTS[scenario]?.questions?.[0];
  return {
    question: question.question,
    header: question.header,
    multiSelect: question.multiSelect === true,
    options: question.options.map((option) => ({ label: option.label, description: option.description })),
  };
};

// --- A. El lector, contra las pantallas medidas -------------------------------

{
  const basic = readQuestionScreen(screens.BASIC_OPEN);
  check('A1 la basica: pregunta, encabezado y tres opciones con su descripcion, igual que el input',
    basic !== null && same(basic.item, itemOf('q1-basica')), json(basic?.item));
  check('A1 recien abierta esta sin tocar', basic?.untouched === true);

  const moved = readQuestionScreen(screens.BASIC_CURSOR_MOVED);
  check('A2 la marca en otra opcion: la misma pregunta (la clave no lleva la marca)', moved !== null && moved.key === basic?.key);
  check('A2 y sigue sin tocar: el numero elige la opcion este donde este la marca (medido: flecha abajo y el 3 eligio la 3)',
    moved?.untouched === true);

  check('A3 contestada: ya no hay menu', readQuestionScreen(screens.BASIC_ANSWERED) === null);

  const two = readQuestionScreen(screens.TWO_OPTIONS);
  check('A4 dos opciones, con el pie en la ultima fila de la pantalla', two !== null && same(two.item, itemOf('q2-cancelar')),
    json(two?.item));

  const long = readQuestionScreen(screens.LONG_OPEN);
  check('A5 la pregunta larga va con la barra a la izquierda: se quita y se juntan las lineas, igual que el input',
    long !== null && same(long.item, itemOf('q3-larga')), json(long?.item));

  check('A6 un redibujo a medias al achicar la terminal no es una pregunta', readQuestionScreen(screens.LONG_RESIZED) === null);

  const writing = readQuestionScreen(screens.LONG_WRITING);
  check('A7 con la marca en "Type something" es la misma pregunta', writing !== null && writing.key === long?.key);
  check('A7 pero tocada: ahi un numero se escribe como texto', writing?.untouched === false);

  const multi = readQuestionScreen(screens.MULTI_OPEN);
  check('A8 opcion multiple: las etiquetas sin la casilla, y la de enviar no es una opcion',
    multi !== null && same(multi.item, itemOf('q4-multiple')), json(multi?.item));
  check('A8 recien abierta, sin tocar', multi?.untouched === true);

  const checked = readQuestionScreen(screens.MULTI_CHECKED);
  check('A9 con una casilla marcada en la solapa CLI: la misma pregunta', checked !== null && checked.key === multi?.key);
  check('A9 pero tocada: el numero la desmarcaria', checked?.untouched === false);

  check('A10 la pantalla de enviar no es una pregunta', readQuestionScreen(screens.MULTI_REVIEW) === null);
  check('A11 dos preguntas en una llamada: se ve una sola, no se lee', readQuestionScreen(screens.TWO_QUESTIONS) === null);
  check('A12 opciones con vista previa: el numero no contesta (medido), no se lee', readQuestionScreen(screens.PREVIEW) === null);

  const narrow = readQuestionScreen(screens.NARROW);
  check('A13 en 45 columnas: la pregunta y el pie partidos en dos lineas se juntan', narrow !== null && same(narrow.item, itemOf('q8-angosta')),
    json(narrow?.item));
  check('A13 y es la misma pregunta que en 110 columnas', narrow?.key === basic?.key);

  check('A14 la lista recortada de una terminal baja, sin la pregunta: no se lee', readQuestionScreen(screens.SHORT) === null);

  const markdown = readQuestionScreen(screens.MARKDOWN);
  check('A15 markdown sin dibujar, una etiqueta "1. Instalar" y una descripcion "2. Despues": igual que el input',
    markdown !== null && same(markdown.item, itemOf('r1-markdown')), json(markdown?.item));

  const medium = readQuestionScreen(screens.MEDIUM_OPEN);
  check('A16 una pregunta de dos lineas, con la barra', medium !== null && same(medium.item, itemOf('r3-mediana')), json(medium?.item));
  check('A17 con la marca en "Type something" por flechas: tocada', readQuestionScreen(screens.MEDIUM_ON_WRITE)?.untouched === false);
  check('A18 con texto escrito en la respuesta propia: no se lee', readQuestionScreen(screens.MEDIUM_TYPED) === null);

  const newline = readQuestionScreen(screens.NEWLINE);
  const newlineInput = itemOf('r4-dos-parrafos');
  check('A19 un salto de linea en la pregunta se lee como espacio, y las opciones sin descripcion quedan sin ella',
    newline !== null && same(newline.item, { ...newlineInput, question: newlineInput.question.replace(/\n/g, ' ') }), json(newline?.item));

  const cut = readQuestionScreen(screens.NARROW_LONG_LABELS);
  const cutInput = itemOf('r5-etiqueta-larga');
  check('A20 etiquetas partidas en 45 columnas: se lee, con las dos opciones en su numero',
    cut !== null && cut.item.options.length === 2);
  check('A20 lo partido de la etiqueta pasa a la descripcion, pero no se pierde nada (limite conocido, §5.5.4)',
    cut !== null && cut.item.options.every((option, index) => {
      const input = cutInput.options[index];
      return `${option.label} ${option.description}` === `${input.label} ${input.description}`;
    }), json(cut?.item.options));
  check('A20 y sigue casando con la del historial: la etiqueta leida es el principio de la de verdad',
    cut !== null && shared.sameQuestionItem(cut.item, cutInput));
  check('A20 (control) una etiqueta distinta no casa',
    cut !== null && !shared.sameQuestionItem(cut.item, { ...cutInput, options: [cutInput.options[0], { label: 'Otra cosa', description: '' }] }));

  const four = readQuestionScreen(screens.FOUR_OPTIONS);
  check('A21 cuatro opciones en 110x24', four !== null && same(four.item, itemOf('r6-cuatro-cortas')), json(four?.item));
  check('A22 con la marca en "Chat about this": tocada (medido: el numero no hace nada ahi)',
    readQuestionScreen(screens.FOUR_ON_CHAT)?.untouched === false);

  // La del historial casa con la leida: el hub no muestra dos y la web marca la de verdad.
  const pairs = [
    [basic, 'q1-basica'], [two, 'q2-cancelar'], [long, 'q3-larga'], [multi, 'q4-multiple'], [narrow, 'q8-angosta'],
    [markdown, 'r1-markdown'], [medium, 'r3-mediana'], [newline, 'r4-dos-parrafos'], [four, 'r6-cuatro-cortas'],
  ];
  check('A23 cada pregunta leida casa con la del historial (sameQuestionItem)',
    pairs.every(([read, scenario]) => read !== null && shared.sameQuestionItem(read.item, itemOf(scenario))));
  check('A23 (control) dos preguntas distintas no casan', !shared.sameQuestionItem(basic.item, two.item));

  // Lo que no tiene la forma medida no es una pregunta.
  const base = screens.BASIC_OPEN;
  const replaceLine = (lines, from, to) => lines.map((line) => (line === from ? to : line));
  check('A24 una opcion sin su numero de corrido: no se lee',
    readQuestionScreen(replaceLine(base, '  3. DuckDB', '  5. DuckDB')) === null);
  check('A24 "Chat about this" con un numero que no sigue: no se lee',
    readQuestionScreen(replaceLine(base, '  5. Chat about this', '  7. Chat about this')) === null);
  check('A24 sin encabezado: no se lee', readQuestionScreen(replaceLine(base, ' ☐ Base', 'Base')) === null);
  check('A24 una linea que no es de una opcion entre las opciones: no se lee',
    readQuestionScreen(replaceLine(base, '     Un archivo local, sin servidor.', 'Un archivo local, sin servidor.')) === null);
  check('A24 otro pie: no se lee',
    readQuestionScreen(replaceLine(base, 'Enter to select · ↑/↓ to navigate · Esc to cancel', 'Enter to confirm · Esc to exit')) === null);
  check('A24 el pie de la vista previa: no se lee',
    readQuestionScreen(replaceLine(base, 'Enter to select · ↑/↓ to navigate · Esc to cancel',
      'Enter to select · ↑/↓ to navigate · n to add notes · Esc to cancel')) === null);
  check('A24 casillas en una sin barra de solapas: no se lee',
    readQuestionScreen(replaceLine(base, '  2. SQLite', '  2. [ ] SQLite')) === null);
  check('A24 una flecha de lista recortada en lugar de la marca: no se lee',
    readQuestionScreen(replaceLine(base, '  3. DuckDB', '↓ 3. DuckDB')) === null);

  /*
    Cada senal de "tocada" y de "varias preguntas" sola, sin la que en la CLI
    real la acompana: medidas, aparecen juntas, y una sola defensa rota no se
    notaria.
  */
  const FOOTER = 'Enter to select · ↑/↓ to navigate · Esc to cancel';
  const FOOTER_EDIT = 'Enter to select · ↑/↓ to navigate · ctrl+g to edit in Notepad · Esc to cancel';
  const markerOnWrite = replaceLine(replaceLine(base, '❯ 1. PostgreSQL', '  1. PostgreSQL'), '  4. Type something.', '❯ 4. Type something.');
  check('A26 la marca en "Type something", sin el ctrl+g del pie: tocada', readQuestionScreen(markerOnWrite)?.untouched === false);
  check('A26 el ctrl+g en el pie con la marca en una opcion: tocada',
    readQuestionScreen(replaceLine(base, FOOTER, FOOTER_EDIT))?.untouched === false);
  check('A26 una casilla marcada con el cuadrito sin tachar: tocada',
    readQuestionScreen(replaceLine(screens.MULTI_CHECKED, '←  ☒ Revisión  ✔ Submit  →', '←  ☐ Revisión  ✔ Submit  →'))?.untouched === false);
  check('A26 el cuadrito tachado sin casillas marcadas: tocada',
    readQuestionScreen(replaceLine(screens.MULTI_OPEN, '←  ☐ Revisión  ✔ Submit  →', '←  ☒ Revisión  ✔ Submit  →'))?.untouched === false);
  check('A26 dos preguntas con el pie de una sola: no se lee (la barra de solapas)',
    readQuestionScreen(replaceLine(screens.TWO_QUESTIONS, 'Enter to select · Tab/Arrow keys to navigate · Esc to cancel', FOOTER)) === null);
  check('A26 una de opcion multiple con otra pregunta en la barra, y el pie de una sola: no se lee',
    readQuestionScreen(replaceLine(screens.MULTI_OPEN, '←  ☐ Revisión  ✔ Submit  →', '←  ☐ Revisión  ☐ Otra  ✔ Submit  →')) === null);
  check('A26 el pie de varias preguntas con una sola solapa: no se lee',
    readQuestionScreen(replaceLine(screens.TWO_QUESTIONS, '←  ☐ Lenguaje  ☐ Pruebas  ✔ Submit  →', ' ☐ Lenguaje')) === null);
  check('A26 (control) la de una pregunta armada asi se lee',
    readQuestionScreen(replaceLine(replaceLine(screens.TWO_QUESTIONS, 'Enter to select · Tab/Arrow keys to navigate · Esc to cancel', FOOTER),
      '←  ☐ Lenguaje  ☐ Pruebas  ✔ Submit  →', ' ☐ Lenguaje'))?.untouched === true);

  const adapter = createClaudeCodeAdapter();
  check('A25 Claude Code declara el lector, para "input needed", y tarjetas de pregunta',
    adapter.screenQuestions?.waitingFor === QUESTION_WAITING_FOR && QUESTION_WAITING_FOR === 'input needed' &&
      adapter.screenQuestions?.read === readQuestionScreen && adapter.capabilities.questionCards === true);
  adapter.dispose();
}

// --- N. El menu nuevo (26-12-2026) ------------------------------------------------
//
// Claude Code rehizo su menu entre la 2.1.335 y la 2.1.351, sin decirlo en sus
// notas, y ninguna pregunta salia como tarjeta: el lector exigia el de antes.
// Los dos se leen: otra PC puede seguir con el anterior.

{
  /** El menu en su lugar: abajo de lo que la CLI ya escribio. */
  const onScreen = (menu, above = ['● Voy a hacerte una pregunta.', '']) => [...above, ...menu];
  const read = (menu) => readQuestionScreen(onScreen(menu));
  const askItem = (scenario) => {
    const question = ask.INPUTS[scenario].questions[0];
    return { ...question, options: question.options.map(({ label, description }) => ({ label, description })) };
  };
  const equals = (found, scenario) => {
    const { question, header, multiSelect, options } = askItem(scenario);
    return found !== null && same(found.item, { question: question.replace(/\n/g, ' '), header, multiSelect, options });
  };

  const basic = read(ask.BASIC_OPEN);
  check('N1 la basica: igual que el input, y sin tocar', equals(basic, 'basica') && basic.untouched, json(basic));
  check('N1 la misma pregunta da la misma lectura en los dos menus',
    basic !== null && basic.key === readQuestionScreen(screens.BASIC_OPEN)?.key);
  const moved = read(ask.BASIC_MOVED);
  check('N2 la marca en otra opcion: la misma, y sin tocar (medido: flecha abajo y el 3 eligio la 3)',
    moved !== null && moved.key === basic?.key && moved.untouched);

  const long = read(ask.LONG_OPEN);
  check('N3 la pregunta larga, con la barra: se quita y se juntan las lineas', equals(long, 'larga') && long.untouched, json(long?.item));
  const own = read(ask.LONG_OWN);
  check('N3 con la marca en la respuesta propia: la misma, pero tocada', own !== null && own.key === long?.key && !own.untouched);
  check('N3 con texto escrito ahi: no se lee', read(ask.LONG_OWN_TYPED) === null && read(ask.FOUR_TYPED) === null);

  const markdown = read(ask.MARKDOWN);
  check('N4 markdown sin dibujar, y etiquetas que parecen numeros', equals(markdown, 'markdown'), json(markdown?.item));
  const newline = read(ask.NEWLINE);
  check('N5 un salto de linea se lee como espacio, y las opciones sin descripcion quedan sin ella', equals(newline, 'renglon'), json(newline?.item));

  const multi = read(ask.MULTI_OPEN);
  check('N6 opcion multiple: sin la casilla, y Submit no es una opcion', equals(multi, 'multiple') && multi.untouched, json(multi));
  const touched = [ask.MULTI_CHECKED, ask.MULTI_ON_SUBMIT, ask.MULTI_OWN_CHECKED].map(read);
  check('N6 con casillas marcadas, con la marca en Submit o con la propia marcada: la misma, pero tocada',
    touched.every((each) => each !== null && each.key === multi?.key && !each.untouched), json(touched.map((each) => each?.untouched)));
  check('N6 con la respuesta propia escrita: no se lee', read(ask.MULTI_OWN_TYPED_74) === null && read(ask.MULTI_OWN_ON_SUBMIT) === null);

  const several = ['TWO_OPEN', 'TWO_SECOND', 'TWO_REVIEW', 'TWO_OWN', 'TWO_MULTI', 'TWO_45', 'TWO_45_MULTI', 'TWO_45_REVIEW'];
  check('N7 varias preguntas: se ve una sola, no se lee ninguna de sus pantallas (en 45 columnas el pie es el de una)',
    several.every((name) => read(ask[name]) === null), json(several.filter((name) => read(ask[name]) !== null)));

  const long74 = read(ask.LONG_74);
  check('N8 en 74 columnas (la web de escritorio): la misma lectura que en 120', long74 !== null && long74.key === long?.key && long74.untouched);
  const own74 = read(ask.LONG_74_OWN);
  check('N8 el pie de la respuesta propia, sin las flechas: tocada', own74 !== null && own74.key === long?.key && !own74.untouched);
  check('N8 etiquetas largas enteras, y cuatro opciones en 74x24', equals(read(ask.LABELS_74), 'etiquetas') && equals(read(ask.FOUR_74), 'cuatro'));
  const moved74 = read(ask.MULTI_MOVED_74);
  check('N8 opcion multiple con la marca en la segunda: sin tocar (medido: 1, 3, Tab y Enter mandaron la 1 y la 3)',
    moved74 !== null && moved74.key === multi?.key && moved74.untouched);

  check('N9 en 45 columnas (el telefono): la misma lectura que en 120',
    [[ask.BASIC_45, basic], [ask.MULTI_45, multi], [ask.MARKDOWN_45, markdown]]
      .every(([menu, wide]) => wide !== null && read(menu)?.key === wide.key && read(menu).untouched));
  check('N9 y con la marca en Submit, tocada', read(ask.MULTI_45_ON_SUBMIT)?.untouched === false);
  for (const [name, scenario] of [['LABELS_45', 'etiquetas'], ['MULTI_LABELS_45', 'multiple-etiquetas']]) {
    const cut = read(ask[name]);
    const input = askItem(scenario);
    check(`N9 ${name}: lo partido de la etiqueta pasa a la descripcion y no se pierde nada (limite conocido, §5.5.4)`,
      cut !== null && cut.item.multiSelect === input.multiSelect && cut.item.options.length === input.options.length &&
        cut.item.options.every((option, index) =>
          `${option.label} ${option.description}` === `${input.options[index].label} ${input.options[index].description}`), json(cut?.item));
    check(`N9 ${name}: y casa con la del historial`, cut !== null && shared.sameQuestionItem(cut.item, input));
  }

  const cuts = Object.keys(ask).filter((name) => name.startsWith('CUT_'));
  check('N10 la que no entra en la terminal, recortada o corrida: no se lee', cuts.length === 7 && cuts.every((name) => readQuestionScreen(ask[name]) === null),
    json(cuts.filter((name) => readQuestionScreen(ask[name]) !== null)));

  check('N11 cada una casa con la del historial (sameQuestionItem)',
    [[basic, 'basica'], [long, 'larga'], [markdown, 'markdown'], [newline, 'renglon'], [multi, 'multiple']]
      .every(([found, scenario]) => found !== null && shared.sameQuestionItem(found.item, askItem(scenario))));

  check('N12 con otro menu igual mas arriba, en lo ya escrito: se lee el de abajo',
    basic !== null && readQuestionScreen(onScreen(ask.BASIC_OPEN, [...ask.MULTI_OPEN, '', ...screens.BASIC_OPEN, '']))?.key === basic.key);
  check('N12 con filas vacias debajo tambien', basic !== null && readQuestionScreen([...onScreen(ask.BASIC_OPEN), '', '', ''])?.key === basic.key);

  // Lo que no tiene la forma medida no es una pregunta.
  const swap = (menu, ...changes) => {
    let lines = menu;
    for (const [from, to] of changes) {
      if (!lines.includes(from)) throw new Error(`el fixture no tiene: ${from}`);
      lines = lines.flatMap((line) => (line === from ? (to === null ? [] : [to].flat()) : [line]));
    }
    return lines;
  };
  const FOOT = '  ↑/↓ to navigate · enter to select · esc to cancel';
  const FOOT_OWN = '  ↑/↓ to navigate · enter to submit · ctrl+g to edit in Notepad · esc to cancel';
  const FOOT_MULTI = '  ↑/↓ to navigate · space to toggle · esc to cancel';
  const refused = {
    'una opcion sin su numero de corrido': swap(ask.BASIC_OPEN, ['    3. DuckDB', '    5. DuckDB']),
    'sin encabezado': swap(ask.BASIC_OPEN, ['  Ask · Base', '  Base']),
    'con el encabezado de varias y el pie de una': swap(ask.BASIC_OPEN, ['  Ask · Base', '  Ask  Base   Submit']),
    'con el encabezado de una y el pie de varias': swap(ask.BASIC_OPEN, [FOOT, '  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel']),
    'sin la pregunta': swap(ask.BASIC_OPEN, ['  ¿Qué base de datos usamos para el módulo de reportes?', null]),
    'una linea que no es de una opcion': swap(ask.BASIC_OPEN, ['       Un archivo local, sin servidor.', '  Un archivo local, sin servidor.']),
    'otro pie': swap(ask.BASIC_OPEN, [FOOT, '  enter to confirm · esc to exit']),
    'un pie con algo que no se midio': swap(ask.BASIC_OPEN, [FOOT, '  ↑/↓ to navigate · enter to select · n to add notes · esc to cancel']),
    'sin la respuesta propia al final': swap(ask.BASIC_OPEN, ['    4. Type something else', null]),
    'una sola con casilla': swap(ask.BASIC_OPEN, ['    2. SQLite', '    2. [ ] SQLite']),
    'casillas sin Submit': swap(ask.MULTI_OPEN, ['       Submit', null]),
    'Submit sin casillas': swap(ask.BASIC_OPEN, ['    4. Type something else', ['    4. Type something else', '       Submit']]),
    'Next en lugar de Submit': swap(ask.MULTI_OPEN, ['       Submit', '       Next']),
    'una flecha de lista recortada en lugar de la marca': swap(ask.BASIC_OPEN, ['    3. DuckDB', '  ↓ 3. DuckDB']),
    'la cuenta de lo recortado encima del pie': swap(ask.BASIC_OPEN, [FOOT, ['  +1 more option', FOOT]]),
    'sin la raya de arriba': ask.BASIC_OPEN.slice(1),
    'sin la fila vacia debajo del encabezado (se perderia el principio)': ask.LONG_OPEN.filter((_line, index) => index !== 2),
    'la pregunta sin su sangria':
      swap(ask.BASIC_OPEN, ['  ¿Qué base de datos usamos para el módulo de reportes?', '¿Qué base de datos usamos para el módulo de reportes?']),
    'algo debajo de la respuesta propia':
      swap(ask.BASIC_OPEN, ['    4. Type something else', ['    4. Type something else', '       Escribe lo tuyo.']]),
  };
  for (const [what, menu] of Object.entries(refused)) check(`N13 ${what}: no se lee`, read(menu) === null, json(read(menu)?.item));

  // Cada senal de "tocada" sola: en la CLI vienen juntas, y una rota no se notaria.
  const alone = {
    'la marca en la respuesta propia, con el pie de una opcion':
      swap(ask.BASIC_OPEN, ['  ❯ 1. PostgreSQL', '    1. PostgreSQL'], ['    4. Type something else', '  ❯ 4. Type something else']),
    'el pie de la respuesta propia, con la marca en una opcion': swap(ask.BASIC_OPEN, [FOOT, FOOT_OWN]),
    'y ese pie partido en dos lineas (45 columnas)':
      swap(ask.BASIC_45, ['  enter to select · esc to cancel', ['  enter to submit · ctrl+g to edit in', '  Notepad · esc to cancel']]),
    'una casilla marcada': swap(ask.MULTI_OPEN, ['    3. [ ] Android', '    3. [✔] Android']),
    'la casilla de la respuesta propia': swap(ask.MULTI_OPEN, ['    4. [ ] Type something else', '    4. [✔] Type something else']),
    'la marca en Submit, sin nada marcado y con el pie de las opciones':
      swap(ask.MULTI_OPEN, ['  ❯ 1. [ ] Servidor', '    1. [ ] Servidor'], ['       Submit', '  ❯    Submit']),
    'el pie de Submit, con la marca en una opcion': swap(ask.MULTI_OPEN, [FOOT_MULTI, '  ↑/↓ to navigate · enter to confirm · esc to cancel']),
    'la marca en ningun lado': swap(ask.BASIC_OPEN, ['  ❯ 1. PostgreSQL', '    1. PostgreSQL']),
  };
  for (const [what, menu] of Object.entries(alone)) check(`N14 ${what}: tocada`, read(menu)?.untouched === false, json(read(menu)));
}

// --- B. Las teclas de una pregunta leida ---------------------------------------

{
  const shapeOf = (read) => read.item.options.length > 0 ? [{ multiSelect: read.item.multiSelect, optionCount: read.item.options.length }] : [];
  const basic = readQuestionScreen(screens.BASIC_OPEN);
  check('B1 la tercera opcion es el 3 (medido: DuckDB)', same(buildAnswerKeys(shapeOf(basic), [[2]]), ['3']));
  check('B2 la respuesta escrita es el numero de "Type something", el pegado y Enter (medido con el 5 de cuatro opciones)',
    same(buildAnswerKeys(shapeOf(readQuestionScreen(screens.LONG_OPEN)), [{ kind: 'free', text: 'otra' }]),
      ['5', '\x1b[200~otra\x1b[201~', '\r']));
  const multi = readQuestionScreen(screens.MULTI_OPEN);
  check('B3 una sola de opcion multiple: marca, Tab y Enter (medido en los dos menus: "Servidor, Android"; el nuevo no tiene resumen, y un 1 desmarcaba la primera)',
    same(buildAnswerKeys(shapeOf(multi), [[0, 2]]), ['1', '3', '\t', '\r']), json(buildAnswerKeys(shapeOf(multi), [[0, 2]])));
  check('B3 y es la misma con la leida del menu nuevo',
    same(buildAnswerKeys(shapeOf(readQuestionScreen(ask.MULTI_OPEN) ?? multi), [[0, 2]]), buildAnswerKeys(shapeOf(multi), [[0, 2]])));
  const free = [{ kind: 'free', text: 'x' }];
  check('B4 opcion multiple con respuesta escrita: no hay teclas (medido: el texto se pierde)',
    buildAnswerKeys(shapeOf(multi), free) === null);
  check('B4 y el aviso lo dice', answerKeysRefusal(shapeOf(multi), free) === ANSWER_FREE_TEXT_MULTI_TEXT);
  check('B4 (control) lo demas es "no corresponde"', answerKeysRefusal(shapeOf(basic), [[7]]) === ANSWER_INVALID_TEXT);
}

// --- C. El vigilante de la pantalla ----------------------------------------------

/** Una pantalla de mentira: devuelve las lineas que se le pongan y cuenta las lecturas. */
function fakeScreen(initial) {
  const state = { lines: initial, reads: 0, disposed: false };
  return {
    state,
    screen: {
      feed: () => undefined,
      lines: async () => {
        state.reads += 1;
        return state.lines;
      },
      dispose: () => {
        state.disposed = true;
      },
    },
  };
}
const FAST = { fastPollMs: 2, slowPollMs: 2, settleMs: 1_000, verifyTimeoutMs: 500 };
const reader = createClaudeCodeScreenQuestions();

{
  const fake = fakeScreen(screens.BASIC_OPEN);
  let changes = 0;
  let next = 0;
  const watch = new LiveQuestionWatch({
    openScreen: () => fake.screen,
    reader,
    onChange: () => (changes += 1),
    timing: FAST,
    newId: () => `${LIVE_QUESTION_ID_PREFIX}${++next}`,
  });
  watch.start();
  await waitFor(() => watch.current() !== null);
  const first = watch.current();
  check('C1 se publica la pregunta leida, con un id de la app', first?.part.toolUseId === `${LIVE_QUESTION_ID_PREFIX}1` &&
    same(first?.part.questions, [readQuestionScreen(screens.BASIC_OPEN).item]), json(first));
  check('C1 solo despues de dos lecturas iguales', fake.state.reads >= 2);

  fake.state.lines = screens.BASIC_CURSOR_MOVED;
  const readsBefore = fake.state.reads;
  await waitFor(() => fake.state.reads >= readsBefore + 6);
  check('C3 mover la marca no cambia la tarjeta ni su id', changes === 1 && watch.current()?.part.toolUseId === first?.part.toolUseId);

  check('C6 releer antes de contestar: la misma, sin tocar', (await watch.verify(first.part.toolUseId)) === 'ok');
  check('C6 con otro id: ya no es la que se muestra', (await watch.verify('screen-otro')) === 'gone');

  fake.state.lines = screens.TWO_OPTIONS;
  check('C6 otra pregunta en pantalla: cambio', (await watch.verify(first.part.toolUseId)) === 'changed');

  fake.state.lines = screens.BASIC_ANSWERED;
  await waitFor(() => watch.current() === null);
  check('C4 sin menu en pantalla, se deja de publicar', watch.current() === null && changes >= 2);

  fake.state.lines = screens.BASIC_OPEN;
  await waitFor(() => watch.current() !== null);
  check('C5 la misma pregunta que vuelve (un redibujo a medias) conserva su id', watch.current()?.part.toolUseId === first?.part.toolUseId);

  watch.stop();
  const readsAtStop = fake.state.reads;
  check('C8 parar suelta la pantalla y no publica nada', fake.state.disposed && watch.current() === null);
  // Otro vigilante como reloj: cuando el haya leido varias veces, el parado tuvo tiempo de leer y no lo hizo.
  const clock = fakeScreen(screens.BASIC_OPEN);
  const ticking = new LiveQuestionWatch({ openScreen: () => clock.screen, reader, onChange: () => undefined, timing: FAST });
  ticking.start();
  await waitFor(() => clock.state.reads >= 8);
  ticking.stop();
  check('C8 y no vuelve a leer', fake.state.reads <= readsAtStop + 1, `${readsAtStop} -> ${fake.state.reads}`);
}

{
  // Una pantalla que no se queda quieta no publica nada.
  const fake = fakeScreen(screens.BASIC_OPEN);
  let flip = false;
  fake.screen.lines = async () => {
    fake.state.reads += 1;
    flip = !flip;
    return flip ? screens.BASIC_OPEN : screens.TWO_OPTIONS;
  };
  const watch = new LiveQuestionWatch({ openScreen: () => fake.screen, reader, onChange: () => undefined, timing: FAST });
  watch.start();
  await waitFor(() => fake.state.reads >= 12);
  check('C2 una pantalla que cambia en cada lectura no se publica', watch.current() === null);
  watch.stop();
}

{
  const fake = fakeScreen(screens.MULTI_OPEN);
  const watch = new LiveQuestionWatch({ openScreen: () => fake.screen, reader, onChange: () => undefined, timing: FAST });
  watch.start();
  await waitFor(() => watch.current() !== null);
  fake.state.lines = screens.MULTI_CHECKED;
  check('C6 la misma con una casilla marcada en la solapa CLI: tocada', (await watch.verify(watch.current().part.toolUseId)) === 'touched');
  fake.state.lines = screens.BASIC_ANSWERED;
  check('C6 sin menu: ya no esta', (await watch.verify(watch.current()?.part.toolUseId ?? '')) === 'gone');
  watch.stop();
}

{
  // El menu nuevo por el mismo circuito: se publica, se relee, y tocado no se contesta.
  const fake = fakeScreen(ask.MULTI_OPEN);
  const watch = new LiveQuestionWatch({ openScreen: () => fake.screen, reader, onChange: () => undefined, timing: FAST });
  watch.start();
  await waitFor(() => watch.current() !== null);
  const shown = watch.current()?.part;
  check('C11 el menu nuevo: se publica la pregunta', shown?.questions[0]?.header === 'Revisión' && shown.questions[0].options.length === 3, json(shown));
  fake.state.lines = ask.MULTI_MOVED_74;
  check('C11 releida con la marca en otra opcion: bien', (await watch.verify(shown?.toolUseId ?? '')) === 'ok');
  fake.state.lines = ask.MULTI_CHECKED;
  check('C11 con casillas marcadas en la solapa CLI: tocada', (await watch.verify(shown?.toolUseId ?? '')) === 'touched');
  fake.state.lines = ask.TWO_MULTI;
  check('C11 y con varias preguntas en pantalla, ya no esta', (await watch.verify(shown?.toolUseId ?? '')) === 'gone');
  watch.stop();
}

{
  const fake = fakeScreen(screens.BASIC_OPEN);
  const throwing = { waitingFor: 'input needed', read: () => { throw new Error('lector roto'); } };
  const watch = new LiveQuestionWatch({ openScreen: () => fake.screen, reader: throwing, onChange: () => undefined, timing: FAST });
  watch.start();
  await waitFor(() => fake.state.reads >= 4);
  check('C7 un lector que falla no publica nada ni tira el servidor', watch.current() === null);
  watch.stop();

  const none = new LiveQuestionWatch({ openScreen: () => null, reader, onChange: () => undefined, timing: FAST });
  none.start();
  check('C9 sin pantalla (sin proceso), nada', none.current() === null && (await none.verify('screen-x')) === 'gone');
  check('C9 y la del historial se contesta como siempre', (await none.check(itemOf('q1-basica'))) === 'unknown');
  none.stop();
}

{
  // La pregunta del historial (la CLI la escribio antes de contestarla): tambien se relee.
  const fake = fakeScreen(screens.BASIC_OPEN);
  const watch = new LiveQuestionWatch({ openScreen: () => fake.screen, reader, onChange: () => undefined, timing: FAST });
  watch.start();
  check('C10 la del historial, la misma en pantalla y sin tocar', (await watch.check(itemOf('q1-basica'))) === 'ok');
  fake.state.lines = screens.BASIC_CURSOR_MOVED;
  check('C10 con la marca movida sigue bien', (await watch.check(itemOf('q1-basica'))) === 'ok');
  fake.state.lines = screens.LONG_WRITING;
  check('C10 con la marca en "Type something": tocada', (await watch.check(itemOf('q3-larga'))) === 'touched');
  fake.state.lines = screens.TWO_OPTIONS;
  check('C10 otra pregunta en pantalla: cambio', (await watch.check(itemOf('q1-basica'))) === 'changed');
  fake.state.lines = screens.NARROW_LONG_LABELS;
  check('C10 la misma con las etiquetas partidas (45 columnas): bien', (await watch.check(itemOf('r5-etiqueta-larga'))) === 'ok');
  fake.state.lines = screens.TWO_QUESTIONS;
  check('C10 varias preguntas no se leen: se contesta como siempre', (await watch.check(itemOf('q1-basica'))) === 'unknown');
  fake.state.lines = screens.BASIC_ANSWERED;
  check('C10 sin menu: tampoco se sabe', (await watch.check(itemOf('q1-basica'))) === 'unknown');
  watch.stop();
}

// --- D. El hub: cuando se lee, cuando no, y la del historial gana --------------

/**
 * Una CLI de mentira con lo justo: estado que el chequeo empuja, tarjetas de
 * pregunta, el lector de Claude Code y un seguidor cuyo final se elige.
 */
function fakeCli({ screenQuestions = createClaudeCodeScreenQuestions() } = {}) {
  const listeners = [];
  const tail = { events: [] };
  let pending = [];
  const follower = {
    label: 'mentira.jsonl',
    start: async () => undefined,
    poll: async () => {
      const added = pending;
      pending = [];
      return { reset: false, added, turns: [], plans: [], parts: [] };
    },
    getState: () => 'live',
    getUsage: () => ({ ...shared.EMPTY_CONTEXT_USAGE }),
    getPermissionMode: () => null,
    getTail: () => ({ events: tail.events, hasMore: false }),
    getPageBefore: () => ({ events: [], hasMore: false }),
    getPlanFiles: () => [],
    readImage: async () => null,
    noticeChange: (filePath) => filePath === 'mentira.jsonl',
    hasOpenToolCall: () => false,
    runningSubagents: () => [],
  };
  const adapter = {
    id: 'claude-code', label: 'Mentira', command: 'mentira', installUrl: 'https://example.com',
    capabilities: { ...shared.NO_CAPABILITIES, questionCards: true },
    locate: async () => null, missingMessage: () => ({ key: 'raw', params: { text: 'falta' } }),
    launch: () => { throw new Error('no'); },
    environment: (base) => ({ env: { ...base }, notice: null }), onSpawned: () => null,
    history: {
      roots: () => [], list: async () => null, changedRefs: async () => null, item: async () => null,
      scan: async () => { throw new Error('no'); }, restored: () => undefined, exists: async () => false,
      follow: () => follower, plans: null,
    },
    status: {
      subscribe: (_sessionId, listener) => {
        listeners.push(listener);
        return () => listeners.splice(listeners.indexOf(listener), 1);
      },
      waitUntilReady: async () => true,
      dispose: () => undefined,
    },
    ...(screenQuestions === null ? {} : { screenQuestions }),
    defaults: async () => null, protectedDirs: () => [], dispose: () => undefined,
  };
  return {
    adapter,
    tail,
    push: (status) => listeners.forEach((listener) => listener(status)),
    arrive: (events) => {
      pending = events;
      tail.events = [...tail.events, ...events];
    },
  };
}

function hubWith(cli, screen, launchedAtOf = () => 1) {
  let opened = 0;
  const registry = {
    get: (terminalId) => terminalId === 't1'
      ? { terminalId: 't1', kind: 'agent', cwd: root, agent: 'claude-code', sessionId: '11111111-2222-4333-8444-555555555555',
          label: 't1', resumed: false, createdAt: 0, alive: true, exitCode: null, sleeping: false }
      : null,
    on: () => undefined,
    launchedAtOf,
    watchScreen: () => {
      opened += 1;
      return screen;
    },
  };
  const hub = new ConversationHub(registry, new AgentRegistry([cli.adapter]));
  const emitted = [];
  hub.on('liveQuestion', (terminalId, question) => emitted.push({ terminalId, question }));
  return { hub, emitted, opened: () => opened };
}

const WAITING = { activity: 'waiting', waitingFor: 'input needed' };

{
  const cli = fakeCli();
  const fake = fakeScreen(screens.BASIC_OPEN);
  const { hub, emitted, opened } = hubWith(cli, fake.screen);
  const snapshot = await hub.subscribe('t1');
  check('D1 sin espera, el snapshot no trae pregunta', snapshot?.liveQuestion === null);

  cli.push(WAITING);
  await waitFor(() => emitted.length > 0, 5_000);
  const shown = emitted.at(-1)?.question;
  check('D2 esperando "input needed" con el menu en pantalla: se avisa la pregunta',
    shown?.kind === 'question' && shown.toolUseId.startsWith(LIVE_QUESTION_ID_PREFIX) &&
      same(shown.questions, [readQuestionScreen(screens.BASIC_OPEN).item]), json(shown));
  check('D2 y es la que contesta el socket', hub.getLiveQuestion('t1')?.toolUseId === shown?.toolUseId);
  check('D2 el snapshot la trae', hub.getSnapshot('t1')?.liveQuestion?.toolUseId === shown?.toolUseId);
  check('D3 releer antes de contestar: ok', (await hub.verifyLiveQuestion('t1', shown.toolUseId)) === 'ok');
  check('D3 con otro id, o sin seguir la pestana: ya no esta',
    (await hub.verifyLiveQuestion('t1', 'screen-otro')) === 'gone' && (await hub.verifyLiveQuestion('t9', shown.toolUseId)) === 'gone');

  const historyPart = { kind: 'question', toolUseId: 'toolu_1', questions: [itemOf('q1-basica')] };
  check('D8 la del historial se relee con la pantalla de la espera', (await hub.checkHistoryQuestion('t1', historyPart)) === 'ok');
  check('D8 una de varias preguntas no se relee',
    (await hub.checkHistoryQuestion('t1', { ...historyPart, questions: [itemOf('q1-basica'), itemOf('q2-cancelar')] })) === 'unknown');
  check('D8 una pestana que nadie sigue tampoco', (await hub.checkHistoryQuestion('t9', historyPart)) === 'unknown');

  // La linea de la pregunta llega al historial sin respuesta: gana la tarjeta de siempre.
  const input = itemOf('q1-basica');
  cli.arrive([{ eventId: 'e-pregunta', role: 'assistant', timestamp: null, parts: [{ kind: 'question', toolUseId: 'toolu_1', questions: [input] }] }]);
  hub.onHistoryChanged('claude-code', 'mentira.jsonl');
  await waitFor(() => emitted.at(-1)?.question === null, 5_000);
  check('D4 la pregunta que llego al historial antes de contestarla no se muestra dos veces',
    emitted.at(-1)?.question === null && hub.getLiveQuestion('t1') === null);

  cli.push({ activity: 'busy', waitingFor: null });
  check('D5 al dejar de esperar se suelta la pantalla', fake.state.disposed);
  check('D5 la pantalla se abrio una sola vez en toda la espera', opened() === 1);
  hub.disposeAll();
}

{
  const cli = fakeCli();
  const fake = fakeScreen(screens.BASIC_OPEN);
  const { hub, emitted, opened } = hubWith(cli, fake.screen);
  await hub.subscribe('t1');
  cli.push(WAITING);
  await waitFor(() => emitted.length > 0, 5_000);
  cli.push({ activity: 'idle', waitingFor: null });
  check('D5 contestada en la solapa CLI: al dejar de esperar se avisa que ya no hay',
    emitted.at(-1)?.question === null && hub.getLiveQuestion('t1') === null);

  // El oyente del estado decide en el acto: si fuera a leer, ya habria abierto la pantalla.
  cli.push({ activity: 'waiting', waitingFor: 'permission prompt' });
  check('D6 un permiso no se lee de la pantalla', opened() === 1);
  hub.disposeAll();
}

{
  const cli = fakeCli({ screenQuestions: null });
  const fake = fakeScreen(screens.BASIC_OPEN);
  const { hub, opened } = hubWith(cli, fake.screen);
  await hub.subscribe('t1');
  cli.push(WAITING);
  check('D7 una CLI sin lector no abre la pantalla nunca', opened() === 0 && hub.getLiveQuestion('t1') === null);
  hub.disposeAll();
}

/*
  La pregunta de un proceso anterior (24-10-2026, §5.5.3). Medido con la
  2.1.310: la CLI cerrada con el menu abierto y reabierta no lo vuelve a
  mostrar, y no escribe nada: la pregunta sigue sin resultado en el archivo.
  Para la CLI de ahora no esta pendiente: el socket no le manda teclas, y una
  igual en la pantalla de ahora no se esconde detras de ella.
*/
{
  const cli = fakeCli();
  const fake = fakeScreen(screens.BASIC_OPEN);
  let launchedAt = 5_000;
  const { hub, emitted } = hubWith(cli, fake.screen, () => launchedAt);
  await hub.subscribe('t1');
  const input = itemOf('q1-basica');
  const asked = (id, at) => ({ eventId: `e-${id}`, role: 'assistant', at, parts: [{ kind: 'question', toolUseId: id, questions: [input] }] });

  cli.tail.events = [asked('toolu_viejo', 1_000)];
  check('D9 la que hizo un proceso anterior ya no esta pendiente: el socket no manda teclas', hub.getPendingQuestion('t1') === null);
  cli.tail.events = [asked('toolu_nuevo', 6_000)];
  check('D9 la de la CLI de ahora si', hub.getPendingQuestion('t1')?.toolUseId === 'toolu_nuevo');
  cli.tail.events = [asked('toolu_sin_hora', 0)];
  check('D9 sin hora no se sabe: como antes', hub.getPendingQuestion('t1')?.toolUseId === 'toolu_sin_hora');
  launchedAt = null;
  cli.tail.events = [asked('toolu_viejo', 1_000)];
  check('D9 sin proceso sigue pendiente: la escritura falla con el aviso de la pestana sin CLI',
    hub.getPendingQuestion('t1')?.toolUseId === 'toolu_viejo');

  // La misma pregunta, hecha otra vez por la CLI de ahora y en su pantalla: la vieja no la esconde.
  launchedAt = 5_000;
  cli.push(WAITING);
  await waitFor(() => emitted.some((each) => each.question !== null), 5_000);
  check('D9 una igual de un proceso anterior no esconde la que la CLI de ahora tiene en pantalla',
    hub.getLiveQuestion('t1')?.toolUseId.startsWith(LIVE_QUESTION_ID_PREFIX) === true, json(emitted.at(-1)));
  hub.disposeAll();
}

// --- F. La web: la tarjeta del historial hereda lo de la leida -----------------

{
  const { liveCarryOvers, questionCardLock } = await import('../../web/src/live-question-ui.ts');
  const base = itemOf('q1-basica');
  const asked = (id, item = base) => ({ eventId: `e-${id}`, role: 'assistant', parts: [{ kind: 'question', toolUseId: id, questions: [item] }] });
  const record = (patch = {}) => ({ terminalId: 't1', item: base, selections: [[1]], failure: null, ...patch });

  const sent = liveCarryOvers([asked('toolu_1')], new Map([['screen-1', record()]]), 't1');
  check('F1 la mandada desde la leida: la del historial hereda lo elegido',
    same(sent, [{ liveId: 'screen-1', toolUseId: 'toolu_1', selections: [[1]], failure: null }]), json(sent));

  const refused = liveCarryOvers([asked('toolu_1')], new Map([['screen-1', record({ selections: null, failure: 'no' })]]), 't1');
  check('F2 la rechazada: hereda el rechazo, no lo elegido (diria "Respondida" con la CLI esperando)',
    same(refused, [{ liveId: 'screen-1', toolUseId: 'toolu_1', selections: null, failure: 'no' }]), json(refused));

  const twice = liveCarryOvers([asked('toolu_viejo'), asked('toolu_nuevo')], new Map([['screen-1', record()]]), 't1');
  check('F3 con la misma pregunta dos veces, la hereda la de abajo', twice.length === 1 && twice[0]?.toolUseId === 'toolu_nuevo', json(twice));

  check('F4 la de otra pestana no', liveCarryOvers([asked('toolu_1')], new Map([['screen-1', record({ terminalId: 't2' })]]), 't1').length === 0);
  check('F5 otra pregunta no', liveCarryOvers([asked('toolu_1', itemOf('q2-cancelar'))], new Map([['screen-1', record()]]), 't1').length === 0);
  const severalParts = { eventId: 'e-x', role: 'assistant', parts: [{ kind: 'question', toolUseId: 'toolu_x', questions: [base, itemOf('q2-cancelar')] }] };
  check('F6 una de varias preguntas no (la leida es siempre de una)', liveCarryOvers([severalParts], new Map([['screen-1', record()]]), 't1').length === 0);

  const two = liveCarryOvers([asked('toolu_a'), asked('toolu_b', itemOf('q2-cancelar'))],
    new Map([['screen-1', record()], ['screen-2', record({ item: itemOf('q2-cancelar'), selections: [[0]] })]]), 't1');
  check('F7 dos leidas, cada una con la suya',
    two.length === 2 && two.some((each) => each.liveId === 'screen-1' && each.toolUseId === 'toolu_a') &&
      two.some((each) => each.liveId === 'screen-2' && each.toolUseId === 'toolu_b'), json(two));

  /*
    Sin la CLI abierta la tarjeta no se contesta (24-10-2026, §5.5.3). Visto en
    la demo: una pestana dormida aceptaba el clic, el servidor contestaba
    `terminal-asleep` a los 0,17 s y la tarjeta decia "Respondida" 20 s, y
    despues "la CLI no confirmo", que tampoco era el motivo.
  */
  // La pestana de las tarjetas: con tarjetas de pregunta, la CLI abierta y lanzada a los 5 s.
  const tab = (patch = {}) => ({ questionCards: true, cliOpen: true, launchedAt: 5_000, ...patch });
  const closedTab = tab({ cliOpen: false, launchedAt: null });
  check('F8 con la CLI abierta, la pregunta de esa CLI se contesta', questionCardLock(tab(), 6_000) === null);
  check('F8 sin la CLI abierta (dormida o terminada), no: diria "Respondida" con la respuesta rechazada',
    questionCardLock(closedTab, 6_000) === 'no-cli' && questionCardLock(closedTab, 1_000) === 'no-cli',
    json([questionCardLock(closedTab, 6_000), questionCardLock(closedTab, 1_000)]));
  check('F8 una CLI sin tarjetas sigue con "Responde en la solapa CLI", abierta o no',
    questionCardLock(tab({ questionCards: false }), 6_000) === 'unsupported' &&
      questionCardLock({ ...closedTab, questionCards: false }, 6_000) === 'unsupported',
    json([questionCardLock(tab({ questionCards: false }), 6_000), questionCardLock({ ...closedTab, questionCards: false }, 6_000)]));

  /*
    La pregunta de un proceso anterior (24-10-2026, §5.5.3). Medido con la
    2.1.310: se cerro la CLI con el menu abierto y al reabrirla no lo volvio a
    mostrar; la dio por rechazada sin escribirlo, y el clic mandaba el "1" a su
    prompt.
  */
  check('F10 la pregunta que hizo un proceso anterior no se contesta: la CLI de ahora no tiene su menu',
    questionCardLock(tab(), 1_000) === 'closed', json(questionCardLock(tab(), 1_000)));
  check('F10 sin hora de la pregunta, o sin saber cuando arranco la CLI, como antes',
    questionCardLock(tab(), 0) === null && questionCardLock(tab({ launchedAt: null }), 1_000) === null);
  check('F10 la leida de la pantalla es siempre de la CLI de ahora', questionCardLock(tab(), null) === null);
  check('F10 la regla compartida: antes del arranque si; a la misma hora, despues, sin hora o sin proceso, no',
    shared.askedBeforeLaunch(4_999, 5_000) && !shared.askedBeforeLaunch(5_000, 5_000) && !shared.askedBeforeLaunch(6_000, 5_000) &&
      !shared.askedBeforeLaunch(0, 5_000) && !shared.askedBeforeLaunch(1_000, null));

  // Lo que la funcion pura no ve: que la vista decida con ella. Expresiones exactas sobre el fuente.
  const { readFileSync } = await import('node:fs');
  const view = readFileSync(new URL('../../web/src/ConversationView.tsx', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../../web/src/App.tsx', import.meta.url), 'utf8');
  check('F9 fuente: la vista arma el candado con la CLI de la pestana y cuando arranco, que le pasa App',
    view.includes("cliOpen: cliPresence === 'live', launchedAt: cliLaunchedAt") &&
      app.includes('cliLaunchedAt={activeTerminal?.launchedAt ?? null}'));
  // Las dos de la lista pasan la pestana; cada mensaje calcula su candado con la hora de su evento y lo baja a su tarjeta.
  const counts = [/questionTab=\{questionTab\}/g, /questionLock=\{questionLock\}/g, /\slock=\{questionLock\}/g].map((re) => (view.match(re) ?? []).length);
  check('F9 fuente: ninguna tarjeta se dibuja sin su candado, y la del historial lo mira con la hora de su pregunta',
    !/answerable=\{/.test(view) && same(counts, [2, 1, 1]) &&
      view.includes('const questionLock = questionCardLock(questionTab, event.at);') &&
      view.includes('lock={questionCardLock(questionTab, null)}'),
    json(counts));
  check('F9 fuente: la tarjeta con candado no acepta clics, dice por que y no repite un rechazo viejo',
    view.includes('const locked = done || lock !== null;') && view.includes("t('thread.question.noCli')") &&
      view.includes("t('thread.question.closed')") && view.includes('{failure !== null && lock === null && <span'));
}

// --- G. El socket: las teclas de una respuesta que no se pudieron escribir --------
//
// Una pestana sin proceso no acepta teclas. Con el aviso de siempre
// (`terminal-asleep`) la tarjeta no se reabria: solo lo hace con `answer-failed`.
// Cubre la carrera que el candado de la web no ve: la CLI se cierra entre el
// clic y la primera tecla, o la pagina todavia no sabe que se cerro.

{
  const { readFileSync } = await import('node:fs');
  const socket = readFileSync(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
  const start = socket.indexOf("case 'agent.answer': {");
  const end = socket.indexOf("\n        case '", start + 1);
  const block = start === -1 || end === -1 ? '' : socket.slice(start, end);
  check('G1 fuente: el bloque de agent.answer se encuentra', block.length > 0);
  check('G2 fuente: las teclas de los dos caminos van con answerWriter, ninguna con pieceWriter',
    (block.match(/answerWriter\(socket, message\.terminalId\)/g) ?? []).length === 2 && !block.includes('pieceWriter('),
    `${(block.match(/answerWriter\(/g) ?? []).length} answerWriter, ${(block.match(/pieceWriter\(/g) ?? []).length} pieceWriter`);
  check('G3 fuente: answerWriter avisa con answer-failed',
    /const answerWriter =[\s\S]{0,200}?writeToTerminal\(socket, terminalId, piece, 'answer-failed'\);/.test(socket));
  check('G4 fuente: writeToTerminal usa ese codigo en los dos casos, con el texto de siempre',
    socket.includes("sendError(socket, refusedAs ?? 'terminal-asleep', serverText('terminalAsleep'));") &&
      socket.includes("sendError(socket, refusedAs ?? 'unknown-terminal', serverText('terminalGone'));"));
}

// --- E. El protocolo ---------------------------------------------------------------

{
  const part = { kind: 'question', toolUseId: 'screen-1', questions: [itemOf('q1-basica')] };
  const parsed = shared.parseServerMessage(json({ type: 'conversation.liveQuestion', terminalId: 't1', question: part }));
  check('E1 conversation.liveQuestion se lee con su pregunta', parsed?.type === 'conversation.liveQuestion' && same(parsed.question, part));
  const gone = shared.parseServerMessage(json({ type: 'conversation.liveQuestion', terminalId: 't1', question: null }));
  check('E2 null es "ya no hay"', gone?.type === 'conversation.liveQuestion' && gone.question === null);
  check('E3 algo que no es una pregunta no se toma por null',
    shared.parseServerMessage(json({ type: 'conversation.liveQuestion', terminalId: 't1', question: { kind: 'text', text: 'x' } })) === null);

  const reset = {
    type: 'conversation.reset', terminalId: 't1', sessionId: 's', state: 'live', events: [], hasMore: false,
    usage: shared.EMPTY_CONTEXT_USAGE, permissionMode: null, defaults: { model: null, effort: null, contextWindow: null },
    waitingFor: null, openToolCall: false, subagents: [], queue: [],
  };
  const old = shared.parseServerMessage(json(reset));
  check('E4 un servidor anterior no la manda: el reset se lee con ninguna', old?.type === 'conversation.reset' && old.liveQuestion === null);
  const fresh = shared.parseServerMessage(json({ ...reset, liveQuestion: part }));
  check('E4 y con ella, la trae', fresh?.type === 'conversation.reset' && same(fresh.liveQuestion, part));
}

console.log(failures === 0 ? '\nTodo bien.' : `\n${failures} fallo(s).`);
process.exit(failures === 0 ? 0 : 1);
