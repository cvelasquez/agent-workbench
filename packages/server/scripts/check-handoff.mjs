/**
 * Chequeo de "Continuar en otra CLI" (hito 29).
 *
 *   npx tsx scripts/check-handoff.mjs
 *
 * Lo que se rompe en silencio al continuar una conversacion es el transcript:
 * un turno mal partido cita otro pedido, un tope que no se cumple deja a la CLI
 * que continua sin la cola, y un `ESC[201~` que se cuela termina escrito en una
 * pty. Cada caso de la especificacion tiene su bloque, numerado igual:
 *
 *  - H1: `splitTurns` y `selectTurns`, con la lectura que no llega al principio
 *    (M5): sin pedido inicial y la cuenta como minimo.
 *  - H2: `renderTranscript`: encabezados, una linea por herramienta, imagenes,
 *    preguntas y avisos; los dos topes (60 KB y 1 500 lineas, A2), soltando
 *    turnos viejos, y un solo turno enorme que se corta y se conserva.
 *  - H3: el saneado de todo lo que entra, tambien titulo y carpeta.
 *  - H4: `buildContinuationMessage` y `transcriptReferenceFor`.
 *  - H5: sin turnos no hay continuacion, y el motivo (`planTranscript`); y
 *    `continueSession` no abre ninguna pestana (espia del registro).
 *  - H6: la fuente de `continueSession`: la copia si la da (sin crear seguidor),
 *    si no el seguidor de la CLI con el tope de M5; sesion que el indice no
 *    tiene, sin carpeta, ilegible o importada sin copia; destino que no esta,
 *    la misma CLI, un fallo al abrir o al guardar. `SessionIndex.find` con una
 *    sesion nativa real y una fila de la copia, y el seguidor real de Claude Code.
 *    `resolveLaunchPlan` (M1a). H6b: en la carpeta de una rama de la app, el
 *    texto de la rama delante del mensaje (02-12-2026, §6.38).
 *  - H7: todas las CLIs dejan la continuacion editable, con o sin senal de lista.
 *  - H8: `deliverWhenReady` (M3): sin sesion en el plazo, sin "lista", sin senal
 *    de "lista", imagenes que la CLI no recibe: cero escrituras. Con Claude
 *    Code, `noteSubmitted` antes de la primera escritura y las piezas de
 *    `buildSubmissionWrites`. `prefillReasonFor`.
 *  - H9: `PasteStore.saveText`: nombre, carpeta, contenido UTF-8, tope y borrado;
 *    fuera de Windows, permisos `0o700` y `0o600` (R29-4).
 *  - H10: la web: `continueTargets`, `noteSendable`, `waitingBarText` (B6), el
 *    aviso, el prellenado y el `↪` apagado sin mensajes (R29-5).
 *  - H63: la nota a la conversacion nueva de una CLI sin senal de "lista"
 *    (`deliverFirstMessage`, hito 63): la caja vacia estable 1,5 s, nada escrito
 *    con un dialogo o un menu a la vista ni en una pestana con conversacion,
 *    otra espera si una guarda frena antes de la primera pieza, enviada cuando
 *    la pestana recibe su conversacion y sin reintentar lo escrito; y el intento
 *    (`submitFirstMessage`): las piezas del cuadro de esa CLI, con
 *    `noteSubmitted` antes de la primera.
 *
 * Trabaja con `HOME`, `USERPROFILE`, `APPDATA` y las carpetas XDG apuntando a
 * una carpeta temporal propia, fijadas **antes** de importar nada. No importa
 * nada que cargue `node-pty` ni lanza ninguna CLI. Los textos son inventados.
 */

import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setLocale } from '../../web/src/i18n/index.ts';
import { serverTextMessage as es } from '../../web/src/i18n/server-text.ts';

// Los textos de la interfaz salen de `t()` (§6.23): este chequeo los compara
// con el español de siempre, así que lo fija antes de la primera comparación.
await setLocale('es');

const root = await mkdtemp(path.join(os.tmpdir(), 'aw-handoff-'));
const home = path.join(root, 'home');
await mkdir(home, { recursive: true });
process.env['HOME'] = home;
process.env['USERPROFILE'] = home;
process.env['APPDATA'] = path.join(root, 'appdata');
process.env['XDG_CONFIG_HOME'] = path.join(root, 'xdg');
process.env['XDG_DATA_HOME'] = path.join(root, 'xdg-data');
process.env['XDG_CACHE_HOME'] = path.join(root, 'xdg-cache');
process.env['XDG_STATE_HOME'] = path.join(root, 'xdg-state');
process.env['CODEX_HOME'] = path.join(root, 'codex');

const transcript = await import('../src/handoff/transcript.ts');
const {
  HANDOFF_EMPTY_TEXT,
  HANDOFF_MAX_BYTES,
  HANDOFF_MAX_LINES,
  HANDOFF_MAX_TURNS,
  HANDOFF_NO_TRANSCRIPT_TEXT,
  HANDOFF_QUOTE_CHARS,
  HANDOFF_TOOL_INPUT_CHARS,
  HANDOFF_TOOL_RESULT_CHARS,
  buildContinuationMessage,
  planTranscript,
  renderTranscript,
  selectTurns,
  splitTurns,
  transcriptReferenceFor,
} = transcript;

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures++;
};
const show = (value) => JSON.stringify(value)?.slice(0, 400) ?? String(value);
const bytesOf = (text) => Buffer.byteLength(text, 'utf8');
const linesOf = (text) => text.split('\n').length - 1;

// ---------------------------------------------------------------------------
// Fixture: una conversacion inventada de 30 turnos
// ---------------------------------------------------------------------------

let clock = Date.UTC(2026, 8, 14, 10, 0, 0);
const ev = (eventId, role, parts, extra = {}) => ({
  eventId, role, at: (clock += 1000), parts, model: role === 'assistant' ? 'modelo-de-prueba' : null,
  usage: null, effort: null, durationMs: null, queued: false, ...extra,
});
const text = (value, truncated = false) => ({ kind: 'text', text: value, truncated });
const image = (index = 0) => ({ kind: 'image', index, mediaType: 'image/png', source: 'content' });
/** Un texto sin blancos cuyos cortes se distinguen: el caracter N+1 no es el N. */
const patterned = (length, seed) => Array.from({ length }, (_, k) => `${seed}0123456789`[k % 11]).join('');

const TOOL_INPUT = patterned(900, 'e');
const TOOL_RESULT = patterned(5_000, 'r');

function fixtureEvents(turnCount = 30) {
  const events = [
    // Lo anterior al primer pedido del usuario no es turno.
    ev('pre', 'assistant', [text('Hola, ¿en qué te ayudo?')]),
    ev('pre-blank', 'user', [text('   \n ')]),
  ];
  for (let n = 1; n <= turnCount; n += 1) {
    const userParts = [text(`Ajustá el importador de CSV, paso ${n}.`)];
    if (n === 1 || n === 30) userParts.push(image());
    events.push(ev(`u${n}`, 'user', userParts));
    events.push(ev(`a${n}`, 'assistant', [
      { kind: 'thinking' },
      text(`Reviso el paso ${n}.`),
      { kind: 'tool-call', toolUseId: `t${n}`, name: 'Bash', input: TOOL_INPUT, truncated: false },
    ]));
    events.push(ev(`r${n}`, 'user', [{ kind: 'tool-result', toolUseId: `t${n}`, text: TOOL_RESULT, isError: false, truncated: false, imageCount: 0 }]));
    if (n === 25) {
      events.push(ev('q25', 'assistant', [{
        kind: 'question', toolUseId: 'q-25',
        questions: [{ question: '¿Qué formato preferís?', header: 'Formato', multiSelect: false, options: [{ label: 'CSV', description: '' }, { label: 'JSON', description: '' }] }],
      }]));
      events.push(ev('qa25', 'user', [{ kind: 'tool-result', toolUseId: 'q-25', text: 'CSV', isError: false, truncated: false, imageCount: 0 }]));
    }
    if (n === 26) events.push(ev('n26', 'assistant', [{ kind: 'notice', notice: 'compacted', detail: '' }]));
    events.push(ev(`z${n}`, 'assistant', [text(`Listo el paso ${n}.`)]));
  }
  return events;
}

const header = (extra = {}) => ({
  sourceLabel: 'OpenCode', agent: 'opencode', cwd: 'D:\\Mi App', title: 'Ajustar el importador',
  sessionId: 'ses_prueba', lastAt: clock, partial: false, ...extra,
});

// ---------------------------------------------------------------------------
// H1. Turnos
// ---------------------------------------------------------------------------

const events = fixtureEvents();
const turns = splitTurns(events);
{
  check('H1 30 turnos', turns.length === 30, String(turns.length));
  check('H1 numerados de 1 a 30, en orden', turns.every((turn, index) => turn.number === index + 1));
  check('H1 lo anterior al primer pedido no es turno (ni un pedido en blanco)',
    turns[0].events[0].eventId === 'u1' && !turns.some((turn) => turn.events.some((event) => event.eventId === 'pre' || event.eventId === 'pre-blank')));
  check('H1 un user con solo tool-result no abre turno: queda en el turno en curso',
    turns[0].events.some((event) => event.eventId === 'r1') && turns[1].events[0].eventId === 'u2', show(turns[0].events.map((event) => event.eventId)));

  const selection = selectTurns(turns);
  check('H1 selectTurns: los ultimos 20, del 11 al 30',
    selection.turns.length === HANDOFF_MAX_TURNS && HANDOFF_MAX_TURNS === 20 && selection.turns[0].number === 11 && selection.turns.at(-1).number === 30);
  check('H1 selectTurns: opening = turno 1, totalTurns 30, completa',
    selection.opening?.number === 1 && selection.totalTurns === 30 && selection.complete === true);
  const twelve = selectTurns(turns.slice(0, 12));
  check('H1 con 12 turnos entran todos y opening es null', twelve.turns.length === 12 && twelve.opening === null && twelve.totalTurns === 12);

  // M5: la lectura se corto antes del principio.
  const partialRead = selectTurns(turns, 20, false);
  check('H1 (M5) lectura incompleta: sin pedido inicial y marcada',
    partialRead.opening === null && partialRead.complete === false && partialRead.turns.length === 20 && partialRead.totalTurns === 30);
  const plan = planTranscript({ header: header(), events, complete: false });
  check('H1 (M5) el transcript dice "más de N turnos", sin "Pedido inicial", y la cuenta es un minimo',
    plan.ok && plan.totalTurnsIsMinimum === true && plan.markdown.includes('of more than 30 turns') && !plan.markdown.includes('## Initial request'),
    plan.ok ? plan.markdown.slice(0, 400) : show(plan));
  const completePlan = planTranscript({ header: header(), events });
  check('H1 (M5) la lectura completa no se marca', completePlan.ok && completePlan.totalTurnsIsMinimum === false && completePlan.totalTurns === 30);
}

// ---------------------------------------------------------------------------
// H2. El documento
// ---------------------------------------------------------------------------

{
  const { markdown, includedTurns } = renderTranscript(header(), selectTurns(turns));
  const lines = markdown.split('\n');
  check('H2 entran los 20 turnos', includedTurns === 20, String(includedTurns));
  check('H2 "## Initial request" antes de "## Turn 11 · user", y hasta "## Turn 30 · assistant"',
    markdown.indexOf('## Initial request') !== -1 && markdown.indexOf('## Initial request') < markdown.indexOf('## Turn 11 · user') &&
    markdown.includes('## Turn 30 · assistant') && !markdown.includes('## Turn 10 · user'));
  check('H2 el pedido inicial es el texto del turno 1',
    markdown.slice(markdown.indexOf('## Initial request'), markdown.indexOf('## Turn 11')).includes('Ajustá el importador de CSV, paso 1.'));
  check('H2 la cabecera dice de donde viene y cuanto incluye',
    markdown.startsWith('# Continuation of a conversation with OpenCode\n') && markdown.includes('- Project: `D:\\Mi App`') &&
    markdown.includes('- Conversation: Ajustar el importador (opencode, ses_prueba)') && markdown.includes('Includes the last 20 of 30 turns.'),
    markdown.slice(0, 500));

  const toolLines = lines.filter((line) => line.startsWith('- `Bash`'));
  const toolLine = toolLines[0] ?? '';
  check('H2 una linea por herramienta, una por turno incluido', toolLines.length === 20, String(toolLines.length));
  check(`H2 la entrada va a ${HANDOFF_TOOL_INPUT_CHARS} caracteres con "…"`,
    HANDOFF_TOOL_INPUT_CHARS === 300 && toolLine.includes(`\`${TOOL_INPUT.slice(0, 300)}…\``) && !toolLine.includes(TOOL_INPUT.slice(0, 301)), toolLine.slice(0, 120));
  check(`H2 el resultado va a ${HANDOFF_TOOL_RESULT_CHARS} caracteres, marcado "recortado"`,
    HANDOFF_TOOL_RESULT_CHARS === 600 && toolLine.includes(`→ truncated: ${TOOL_RESULT.slice(0, 600)}…`) && !toolLine.includes(TOOL_RESULT.slice(0, 601)),
    toolLine.slice(-120));
  check('H2 "[image not included]" en el turno 30 y en el pedido inicial',
    markdown.split('[image not included]').length - 1 === 2 &&
    markdown.slice(markdown.indexOf('## Turn 30 · user')).includes('[image not included]'));
  check('H2 la pregunta con su respuesta', markdown.includes('- Question "¿Qué formato preferís?": answered "CSV"'));
  check('H2 el aviso', markdown.includes('- Notice: Context compacted'));
  check('H2 ninguna parte thinking deja rastro, y nada sale "undefined"',
    !/thinking|razon|undefined|\[object/i.test(markdown));
  check(`H2 dentro de los topes (${HANDOFF_MAX_BYTES} bytes, ${HANDOFF_MAX_LINES} lineas)`,
    HANDOFF_MAX_BYTES === 60_000 && HANDOFF_MAX_LINES === 1_500 && bytesOf(markdown) <= 60_000 && linesOf(markdown) <= 1_500,
    `${bytesOf(markdown)} bytes, ${linesOf(markdown)} lineas`);
  check('H2 la ultima respuesta es lo ultimo del documento', markdown.trimEnd().endsWith('Listo el paso 30.'));

  // Textos de 9 000 x 40: no entran 20 turnos.
  const heavy = [];
  for (let n = 1; n <= 40; n += 1) {
    heavy.push(ev(`hu${n}`, 'user', [text(`${n} ${patterned(9_000, 'u')}`)]));
    heavy.push(ev(`ha${n}`, 'assistant', [text(`respuesta ${n}`)]));
  }
  const heavySelection = selectTurns(splitTurns(heavy));
  const heavyRender = renderTranscript(header(), heavySelection);
  check('H2 textos de 9 000 x 40: dentro de 60 KB, soltando turnos viejos',
    bytesOf(heavyRender.markdown) <= HANDOFF_MAX_BYTES && heavyRender.includedTurns < 20 && heavyRender.includedTurns >= 1 &&
    heavyRender.markdown.includes('## Turn 40 · user') && !heavyRender.markdown.includes('## Turn 21 · user'),
    `${bytesOf(heavyRender.markdown)} bytes, ${heavyRender.includedTurns} turnos`);
  check('H2 la cabecera cuenta los que entraron, y el texto largo va cortado a 8 000',
    heavyRender.markdown.includes(`Includes the last ${heavyRender.includedTurns} of 40 turns.`) &&
    heavyRender.markdown.includes('… (truncated)') && !heavyRender.markdown.includes(`40 ${patterned(9_000, 'u')}`.slice(0, 8_001)));
  check('H2 el pedido inicial se conserva aunque se suelten turnos', heavyRender.markdown.includes('## Initial request'));

  // Muchas herramientas cortas: el que corta es el tope de lineas.
  const busy = [];
  for (let n = 1; n <= 40; n += 1) {
    busy.push(ev(`bu${n}`, 'user', [text(`pedido ${n}`)]));
    const calls = Array.from({ length: 100 }, (_, k) => ({ kind: 'tool-call', toolUseId: `b${n}-${k}`, name: 'Read', input: `archivo-${k}.txt`, truncated: false }));
    busy.push(ev(`ba${n}`, 'assistant', calls));
  }
  const busyRender = renderTranscript(header(), selectTurns(splitTurns(busy)));
  check('H2 100 herramientas por turno: dentro de 1 500 lineas, soltando turnos viejos',
    linesOf(busyRender.markdown) <= HANDOFF_MAX_LINES && busyRender.includedTurns < 20 && busyRender.includedTurns >= 1 &&
    bytesOf(busyRender.markdown) <= HANDOFF_MAX_BYTES && busyRender.markdown.includes('## Turn 40 · assistant'),
    `${linesOf(busyRender.markdown)} lineas, ${busyRender.includedTurns} turnos`);

  // Un solo turno enorme: se cortan sus textos y se conserva.
  const huge = [ev('hx', 'user', [text(`Revisá todo. ${patterned(9_000, 'x')}`)])];
  for (let k = 0; k < 30; k += 1) huge.push(ev(`hy${k}`, 'assistant', [text(`Parte ${k}: ${patterned(8_000, 'y')}`)]));
  const hugeRender = renderTranscript(header(), selectTurns(splitTurns(huge)));
  check('H2 un solo turno enorme: se corta, entra en 60 KB y el turno queda',
    hugeRender.includedTurns === 1 && bytesOf(hugeRender.markdown) <= HANDOFF_MAX_BYTES &&
    hugeRender.markdown.includes('## Turn 1 · user') && hugeRender.markdown.includes('Revisá todo.') &&
    hugeRender.markdown.includes('Parte 29:') && hugeRender.markdown.includes('… (truncated)'),
    `${bytesOf(hugeRender.markdown)} bytes`);

  // Un solo turno con 3 000 herramientas: ni cortando textos entra; se omite el medio.
  const endless = [ev('ex', 'user', [text('Recorré el repositorio.')])];
  endless.push(ev('ey', 'assistant', Array.from({ length: 3_000 }, (_, k) => ({
    kind: 'tool-call', toolUseId: `e-${k}`, name: 'Read', input: `herramienta-${k} ${patterned(400, 'i')}`, truncated: false,
  }))));
  endless.push(ev('ez', 'assistant', [text('Terminé de recorrerlo.')]));
  const endlessRender = renderTranscript(header(), selectTurns(splitTurns(endless)));
  check('H2 un turno con 3 000 herramientas: el medio se omite, dentro de los dos topes',
    endlessRender.includedTurns === 1 && bytesOf(endlessRender.markdown) <= HANDOFF_MAX_BYTES && linesOf(endlessRender.markdown) <= HANDOFF_MAX_LINES &&
    endlessRender.markdown.includes('lines omitted'),
    `${bytesOf(endlessRender.markdown)} bytes, ${linesOf(endlessRender.markdown)} lineas`);
  check('H2 y conserva el pedido, la primera herramienta y lo ultimo que respondio',
    endlessRender.markdown.includes('## Turn 1 · user') && endlessRender.markdown.includes('Recorré el repositorio.') &&
    endlessRender.markdown.includes('herramienta-0 ') && endlessRender.markdown.trimEnd().endsWith('Terminé de recorrerlo.'));

  // Topes chicos a mano: la misma regla con otros numeros.
  const tight = renderTranscript(header(), selectTurns(turns), 8_000, 60);
  check('H2 con topes de 8 KB y 60 lineas tambien se cumplen',
    bytesOf(tight.markdown) <= 8_000 && linesOf(tight.markdown) <= 60 && tight.includedTurns >= 1 && tight.markdown.includes('## Turn 30 · user'),
    `${bytesOf(tight.markdown)} bytes, ${linesOf(tight.markdown)} lineas, ${tight.includedTurns} turnos`);
}

// ---------------------------------------------------------------------------
// H3. Saneado
// ---------------------------------------------------------------------------

{
  const hostile = 'a\x1b[201~b\x1b[31mrojo\r\nsegunda\x00fin';
  const dirty = [
    ev('du', 'user', [text(hostile)]),
    ev('da', 'assistant', [
      text(hostile),
      { kind: 'tool-call', toolUseId: 'dt', name: 'Ba\x1bsh', input: hostile, truncated: false },
    ]),
    ev('dr', 'user', [{ kind: 'tool-result', toolUseId: 'dt', text: hostile, isError: true, truncated: false, imageCount: 0 }]),
  ];
  const plan = planTranscript({
    header: header({ title: `Título ${hostile}`, cwd: `D:\\carpeta\x1b[200~ rara\r\n`, sourceLabel: `Open\x1b[201~Code`, sessionId: 'ses\x00_x' }),
    events: dirty,
  });
  const markdown = plan.ok ? plan.markdown : '';
  check('H3 el transcript no lleva ESC, NUL ni CR', plan.ok && !markdown.includes('\x1b') && !markdown.includes('\x00') && !markdown.includes('\r'), show(markdown));
  check('H3 lo que queda del texto es texto: \\r\\n pasa a \\n', markdown.includes('ab[31mrojo\nsegundafin'), show(markdown));
  check('H3 titulo, carpeta, etiqueta e id saneados',
    markdown.includes('Continuation of a conversation with OpenCode') && markdown.includes('Título ab[31mrojo segundafin') &&
    markdown.includes('- Project: `D:\\carpeta rara`') && markdown.includes('ses_x'), markdown.slice(0, 400));
  const message = buildContinuationMessage({
    sourceLabel: `Open\x1b[201~Code`, includedTurns: 1, reference: transcriptReferenceFor('C:\\t\\c.md', 'at-quoted'), lastRequest: hostile,
  });
  check('H3 el mensaje no lleva ESC, NUL ni CR', !message.includes('\x1b') && !message.includes('\x00') && !message.includes('\r'), show(message));
  check('H3 y cita el pedido saneado, linea por linea', message.includes('> ab[31mrojo\n> segundafin'), show(message));
}

// ---------------------------------------------------------------------------
// H4. El mensaje y la referencia
// ---------------------------------------------------------------------------

{
  const longRequest = Array.from({ length: 30 }, (_, k) => `${String(k).padStart(2, '0')}${patterned(98, 'q')}`).join('\n');
  check('H4 el pedido del fixture mide 3 000 o mas', longRequest.length >= 3_000, String(longRequest.length));
  const message = buildContinuationMessage({
    sourceLabel: 'OpenCode', includedTurns: 20, reference: '"C:\\t\\continuacion-1-3f2a9c1b.md"', lastRequest: longRequest,
  });
  const intro = message.split('\n\n')[0];
  const quoted = message.split('\n\n').find((block) => block.startsWith('> '));
  check('H4 presenta la continuacion, la cantidad y la referencia',
    intro.startsWith('This continues a conversation that started with another assistant (OpenCode).\nThe transcript of the last 20 turns is in "C:\\t\\continuacion-1-3f2a9c1b.md".\n'),
    show(intro));
  const quoteLines = (quoted ?? '').split('\n');
  const body = quoteLines.map((line) => line.replace(/^> ?/, '')).join('\n');
  check(`H4 el pedido de 3 000 se cita cortado a ${HANDOFF_QUOTE_CHARS}, con "…"`,
    HANDOFF_QUOTE_CHARS === 1_000 && body === `${longRequest.slice(0, 1_000)}…`, `${body.length} caracteres`);
  check('H4 cada linea citada empieza con "> "', quoteLines.length > 1 && quoteLines.every((line) => line.startsWith('> ')), show(quoteLines.slice(0, 3)));

  const bare = buildContinuationMessage({ sourceLabel: 'Codex', includedTurns: 1, reference: '"C:\\t\\c.md"', lastRequest: null });
  check('H4 sin pedido: sin cita y conserva las instrucciones para recuperar el estado',
    !bare.includes('>') && bare.includes('including the final assistant reply') && bare.includes('of the last turn'), show(bare));
  check('H4 un pedido en blanco cuenta como sin pedido',
    !buildContinuationMessage({ sourceLabel: 'Codex', includedTurns: 2, reference: 'x', lastRequest: '  \n ' }).includes('>'));

  check('H4 at-quoted: @"ruta" con espacios, igual que una imagen',
    transcriptReferenceFor('C:\\Carpeta con espacios\\c.md', 'at-quoted') === '@"C:\\Carpeta con espacios\\c.md"');
  check('H4 quoted-path: "ruta" entre comillas, sin @',
    transcriptReferenceFor('C:\\Carpeta con espacios\\c.md', 'quoted-path') === '"C:\\Carpeta con espacios\\c.md"');

  check('H4 la continuacion exige leer hasta la ultima respuesta y respetar las aprobaciones pendientes',
    message.includes('including the final assistant reply') && message.includes('pending approvals') &&
    message.includes('Changing CLI does not approve a pending plan'));
  check('H4 el ultimo pedido es referencia historica, sin ordenar repetirlo',
    message.includes('may already have been answered') && !message.includes('continue from the last request'));
  check('H4 se pueden agregar instrucciones para la siguiente tarea, y sin ellas solo se continua trabajo autorizado pendiente',
    message.includes('Follow any new instructions appended below') && message.includes('unfinished, authorized work') &&
    message.endsWith('Additional instructions for this continuation:\n\n'));

  for (const [name, tail] of [
    ['respuesta terminada', [ev('done', 'assistant', [text('El ajuste esta listo y verificado.')])]],
    ['plan pendiente', [ev('plan', 'assistant', [text('Plan guardado en [migration-plan.md](docs/migration-plan.md). Espero tu aprobacion antes de implementar.')])]],
    ['interrupcion', [ev('partial', 'assistant', [text('Revise las rutas. Falta verificar la exportacion.')]),
      ev('interrupted', 'assistant', [{ kind: 'notice', notice: 'interrupted', detail: '' }])]],
  ]) {
    const source = [ev('request', 'user', [text('Prepara un plan para la migracion.')]), ...tail];
    const plan = planTranscript({ header: header(), events: source });
    check(`H4 ${name}: el transcript conserva el pedido y toda la respuesta final`,
      plan.ok && plan.markdown.includes('Prepara un plan para la migracion.') &&
      tail.every((event) => event.parts.every((part) => plan.markdown.includes(part.kind === 'text' ? part.text : 'Interrupted'))));
  }
  const { fileReference } = await import('../src/pty-input.ts');
  check('H4 (B2) at-quoted es fileReference', transcriptReferenceFor('/tmp/a b/c.md', 'at-quoted') === fileReference('/tmp/a b/c.md', 'at-quoted'));
}

// ---------------------------------------------------------------------------
// H5. Sin turnos no hay continuacion
// ---------------------------------------------------------------------------

{
  const empty = planTranscript({ header: header(), events: [] });
  check('H5 sin eventos: no hay continuacion, con el motivo', empty.ok === false && empty.text === HANDOFF_EMPTY_TEXT && !('markdown' in empty), show(empty));
  const noRequest = planTranscript({
    header: header(),
    events: [
      ev('x1', 'assistant', [text('Hola.')]),
      ev('x2', 'user', [{ kind: 'tool-result', toolUseId: 'x', text: 'salida', isError: false, truncated: false, imageCount: 0 }]),
      ev('x3', 'user', [image()]),
    ],
  });
  check('H5 sin ningun pedido con texto (solo asistente, resultados e imagenes): igual', noRequest.ok === false && noRequest.text === HANDOFF_EMPTY_TEXT, show(noRequest));
  const noTranscript = planTranscript({ header: header({ agent: 'antigravity', sourceLabel: 'Antigravity CLI' }), events: [], state: 'no-transcript' });
  check('H5 una fuente en no-transcript dice que esa CLI no dejo transcript legible',
    noTranscript.ok === false && noTranscript.text === HANDOFF_NO_TRANSCRIPT_TEXT && es(noTranscript.text).includes('no dejó transcript legible'), show(noTranscript));
  const partialImport = planTranscript({ header: header({ agent: 'antigravity-ide', partial: true }), events: [] });
  check('H5 (B9) una sesion importada parcial sin eventos: tampoco', partialImport.ok === false && partialImport.text === HANDOFF_EMPTY_TEXT);

  const fine = planTranscript({ header: header({ partial: true }), events });
  check('H5 con turnos si hay continuacion, con el ultimo pedido y las cuentas',
    fine.ok === true && fine.includedTurns === 20 && fine.totalTurns === 30 && fine.lastRequest === 'Ajustá el importador de CSV, paso 30.' &&
    fine.markdown.includes('- Partial history:'), fine.ok ? '' : show(fine));
}

// ---------------------------------------------------------------------------
// Piezas comunes de H5 a H9: dobles del registro, el indice y las CLIs
// ---------------------------------------------------------------------------

const shared = await import('@agent-workbench/shared');
const handoff = await import('../src/handoff/handoff.ts');
const { continueSession, readSourceEvents, continuationLabel } = handoff;
const { deliverWhenReady, prefillReasonFor } = await import('../src/deliver-when-ready.ts');
const { PasteStore, PasteTextError, MAX_TEXT_BYTES } = await import('../src/paste-store.ts');
const { TerminalOpenError, resolveLaunchPlan } = await import('../src/terminal-open-error.ts');
const { TerminalWriteQueue } = await import('../src/terminal-write-queue.ts');
const { buildSubmissionWrites } = await import('../src/pty-input.ts');
const { CLAUDE_CODE_CAPABILITIES, CLAUDE_CODE_INPUT } = await import('../src/agents/claude-code/index.ts');
const { CODEX_CAPABILITIES, CODEX_INPUT } = await import('../src/agents/codex/index.ts');
const { OPENCODE_CAPABILITIES } = await import('../src/agents/opencode/index.ts');
const { ANTIGRAVITY_BASE_CAPABILITIES, ANTIGRAVITY_STATUS_LINE_CAPABILITIES } = await import('../src/agents/antigravity/index.ts');
const { PI_BASE_CAPABILITIES, PI_INPUT } = await import('../src/agents/pi/index.ts');

const HANDOFF_CWD = path.join(root, 'proyecto con espacios');
await mkdir(HANDOFF_CWD, { recursive: true });

/**
 * Un seguidor falso que se comporta como `JsonlFollower`: guarda los ultimos
 * `maxEvents` y pagina hacia atras dentro de lo que guardo. Cuenta cuantas veces
 * se lo creo y con que opciones.
 */
function fakeHistory(events, { state = 'live', wholeRead = true } = {}) {
  const calls = { follow: 0, options: [], targets: [] };
  return {
    calls,
    ...(wholeRead ? { wholeRead: true } : {}),
    follow(target, options) {
      calls.follow += 1;
      calls.options.push(options);
      calls.targets.push(target);
      const max = options?.maxEvents ?? 4_000;
      const kept = events.slice(-max);
      const dropped = events.length - kept.length;
      let polls = 0;
      return {
        label: 'seguidor-falso',
        start: async () => undefined,
        poll: async () => ({ reset: false, added: polls++ === 0 ? kept : [], turns: [], plans: [], parts: [] }),
        getState: () => state,
        getUsage: () => shared.EMPTY_CONTEXT_USAGE,
        getPermissionMode: () => null,
        getTail: (limit) => {
          const page = kept.slice(-limit);
          return { events: page, hasMore: kept.length > page.length || dropped > 0 };
        },
        getPageBefore: (id, limit) => {
          const index = kept.findIndex((event) => event.eventId === id);
          if (index <= 0) return { events: [], hasMore: false };
          const start = Math.max(0, index - limit);
          return { events: kept.slice(start, index), hasMore: start > 0 || dropped > 0 };
        },
        getPlanFiles: () => [],
        readImage: async () => null,
        noticeChange: () => false,
        hasOpenToolCall: () => false,
      };
    },
  };
}

const LOCATED = { resolvedPath: 'x', file: 'x', prefixArgs: [], version: '1.0' };
const registered = (id, label, capabilities, input, history, location = LOCATED) => ({
  adapter: { id, label, capabilities, input, history }, location,
});

const summaryOf = (agent, sessionId, extra = {}) => ({
  agent, sessionId, cwd: HANDOFF_CWD, title: 'Ajustar el importador de CSV con BOM y otros detalles largos', titleSource: 'first-message',
  updatedAt: clock, sizeBytes: 10, archived: false, storage: 'native', partial: false, ...extra,
});

function fakeRegistry({ fail = null } = {}) {
  const opened = [];
  return {
    opened,
    async open(options) {
      opened.push(options);
      if (fail !== null) throw fail;
      return {
        terminalId: `tab-${opened.length}`, kind: 'agent', agent: options.agent, cwd: options.cwd, sessionId: `ses-${opened.length}`,
        label: options.label, resumed: false, createdAt: 1, alive: true, exitCode: null, sleeping: false,
      };
    },
  };
}

const pasteRoot = path.join(root, 'pegados');

/** Deps de `continueSession` con todo falso salvo lo que se pise. */
function continueDeps({ sessions = [summaryOf('opencode', 'ses_origen')], history = fakeHistory(events), archive = null, registry = fakeRegistry(), pasteStore = new PasteStore(pasteRoot), targets, maxEvents, linkOf, relocationOf, branchText, returnToMain } = {}) {
  const closed = [];
  const agents = new Map([
    ['claude-code', registered('claude-code', 'Claude Code', CLAUDE_CODE_CAPABILITIES, CLAUDE_CODE_INPUT, fakeHistory([]))],
    ['codex', registered('codex', 'Codex', CODEX_CAPABILITIES, CODEX_INPUT, fakeHistory([]))],
    ['opencode', registered('opencode', 'OpenCode', OPENCODE_CAPABILITIES, { transcriptReference: 'quoted-path' }, history)],
    ...(targets ?? []),
  ]);
  return {
    closed,
    registry,
    deps: {
      registry,
      closeTab: (terminalId) => closed.push(terminalId),
      agents: { get: (id) => agents.get(id) ?? null },
      index: {
        find: (agent, sessionId) => sessions.find((s) => s.agent === agent && s.sessionId === sessionId) ?? null,
        ...(linkOf !== undefined ? { linkOf } : {}),
        ...(relocationOf !== undefined ? { relocationOf } : {}),
      },
      pasteStore,
      archive,
      ...(maxEvents !== undefined ? { maxEvents } : {}),
      ...(branchText !== undefined ? { branchText } : {}),
      ...(returnToMain !== undefined ? { returnToMain } : {}),
    },
  };
}

const request = (extra = {}) => ({ agent: 'opencode', sessionId: 'ses_origen', target: 'claude-code', ...extra });
/** La ruta que nombra el mensaje, en cualquiera de las dos formas. */
const pathInMessage = (message) => /"([^"]+\.md)"/.exec(message)?.[1] ?? null;

// ---------------------------------------------------------------------------
// H5 (continuacion). Sin turnos no se abre nada
// ---------------------------------------------------------------------------

{
  const noTurns = [ev('nt1', 'assistant', [text('Hola.')]), ev('nt2', 'user', [image()])];
  const { deps, registry } = continueDeps({ archive: { events: async () => ({ events: noTurns, partial: false, complete: true }) } });
  const outcome = await continueSession(deps, request());
  check('H5 continueSession sin turnos: continue-failed con el motivo, y registry.open no se llamo',
    outcome.ok === false && outcome.code === 'continue-failed' && outcome.text === HANDOFF_EMPTY_TEXT && registry.opened.length === 0, show(outcome));

  const blank = continueDeps({ history: fakeHistory([], { state: 'no-transcript' }), sessions: [summaryOf('opencode', 'ses_origen')] });
  const noTranscript = await continueSession(blank.deps, request());
  check('H5 continueSession de una fuente en no-transcript: el motivo de esa CLI, y nada abierto',
    noTranscript.ok === false && noTranscript.text === HANDOFF_NO_TRANSCRIPT_TEXT && blank.registry.opened.length === 0, show(noTranscript));
}

// ---------------------------------------------------------------------------
// H6. De donde salen los eventos, y lo que corta antes de abrir
// ---------------------------------------------------------------------------

{
  // La copia da eventos: se usan y el seguidor ni se crea.
  const history = fakeHistory(events);
  const archivedEvents = fixtureEvents(3).map((event) =>
    event.eventId === 'u3' ? { ...event, parts: [text('Pedido que solo esta en la copia.')] } : event);
  let archiveCalls = 0;
  const fromArchive = continueDeps({
    history,
    archive: { events: async (agent, sessionId) => { archiveCalls += 1; return agent === 'opencode' && sessionId === 'ses_origen' ? { events: archivedEvents, partial: true, complete: true } : null; } },
  });
  const outcome = await continueSession(fromArchive.deps, request());
  const file = outcome.ok ? pathInMessage(outcome.message) : null;
  const markdown = file === null ? '' : await readFile(file, 'utf8');
  check('H6 la copia da eventos: se usan y el seguidor falso no se crea',
    outcome.ok && archiveCalls === 1 && history.calls.follow === 0 && markdown.includes('Pedido que solo esta en la copia.'), show(outcome));
  check('H6 lo parcial de la copia llega a la cabecera, y la cuenta sale de la copia',
    outcome.ok && markdown.includes('- Partial history:') && outcome.continued.totalTurns === 3 && outcome.continued.includedTurns === 3 &&
    outcome.continued.totalTurnsIsMinimum === false);
  check('H6 la pestana se abre con la CLI pedida, en la carpeta de la sesion y con su etiqueta',
    fromArchive.registry.opened.length === 1 && fromArchive.registry.opened[0].agent === 'claude-code' &&
    fromArchive.registry.opened[0].cwd === HANDOFF_CWD && fromArchive.registry.opened[0].kind === 'agent' &&
    fromArchive.registry.opened[0].label === continuationLabel(summaryOf('opencode', 'x').title), show(fromArchive.registry.opened));
  check('H6 continued describe el origen y la pestana nueva',
    outcome.ok && outcome.continued.terminalId === 'tab-1' && outcome.descriptor.terminalId === 'tab-1' &&
    shared.parseServerMessage(JSON.stringify({ type: 'session.continued', requestId: 'r', ...outcome.continued }))?.source.sessionId === 'ses_origen');

  // La copia da null: el seguidor nativo, con el tope de M5.
  const nativeHistory = fakeHistory(events);
  const native = continueDeps({ history: nativeHistory, archive: { events: async () => null } });
  const nativeOutcome = await continueSession(native.deps, request());
  check('H6 la copia da null: lee el seguidor de la CLI de origen, con maxEvents 5 000 y la carpeta de la sesion',
    nativeOutcome.ok && nativeHistory.calls.follow === 1 && nativeHistory.calls.options[0]?.maxEvents === 5_000 &&
    nativeHistory.calls.targets[0]?.cwd === HANDOFF_CWD && nativeHistory.calls.targets[0]?.sessionId === 'ses_origen' &&
    nativeOutcome.continued.totalTurns === 30 && nativeOutcome.continued.includedTurns === 20, show(nativeOutcome));
  const nativeFile = nativeOutcome.ok ? pathInMessage(nativeOutcome.message) : null;
  const nativeMarkdown = nativeFile === null ? '' : await readFile(nativeFile, 'utf8');
  check('H6 y el archivo guardado es el transcript: pedido inicial, turno 30, sin marca de parcial',
    nativeMarkdown.includes('## Initial request') && nativeMarkdown.includes('## Turn 30 · user') && !nativeMarkdown.includes('Partial history'));
  check('H6 sin copia (archive null) tambien lee el seguidor', (await continueSession(continueDeps({ archive: null }).deps, request())).ok === true);

  // M5: la lectura se corta en el tope.
  const capped = continueDeps({ history: fakeHistory(events), maxEvents: 50 });
  const cappedOutcome = await continueSession(capped.deps, request());
  const cappedFile = cappedOutcome.ok ? pathInMessage(cappedOutcome.message) : null;
  const cappedMarkdown = cappedFile === null ? '' : await readFile(cappedFile, 'utf8');
  check('H6 (M5) con mas eventos que el tope: la cuenta es un minimo y no hay pedido inicial',
    cappedOutcome.ok && cappedOutcome.continued.totalTurnsIsMinimum === true && !cappedMarkdown.includes('## Initial request') &&
    cappedMarkdown.includes('of more than'), show(cappedOutcome.ok ? cappedOutcome.continued : cappedOutcome));
  const whole = await readSourceEvents(fakeHistory(events), { cwd: HANDOFF_CWD, sessionId: 'x' });
  check('H6 (M5) readSourceEvents pagina hasta el principio: todos los eventos, en orden, completa',
    whole !== null && whole.complete === true && whole.events.length === events.length &&
    whole.events.every((event, index) => event.eventId === events[index].eventId), show(whole?.events.length));
  const cut = await readSourceEvents(fakeHistory(events), { cwd: HANDOFF_CWD, sessionId: 'x' }, 120);
  check('H6 (M5) con tope 120: los ultimos 120, marcada incompleta',
    cut !== null && cut.complete === false && cut.events.length === 120 && cut.events.at(-1).eventId === events.at(-1).eventId);
  const noWhole = await readSourceEvents(fakeHistory(events, { wholeRead: false }), { cwd: HANDOFF_CWD, sessionId: 'x' });
  check('H6 (M5) una fuente sin wholeRead se sigue sin opciones y se pagina igual',
    noWhole !== null && noWhole.events.length === events.length && noWhole.complete === true);

  // Lo que corta antes de abrir nada.
  const refusals = [
    ['la sesion que el indice no tiene', continueDeps({ sessions: [] }), request(), 'continue-failed', 'no está en el historial'],
    ['una sesion sin carpeta (M4)', continueDeps({ sessions: [summaryOf('opencode', 'ses_origen', { cwd: '' })] }), request(), 'continue-failed', 'no dice en qué carpeta'],
    ['un seguidor que no llega a live', continueDeps({ history: fakeHistory(events, { state: 'waiting' }) }), request(), 'continue-failed', 'No se encontró el historial'],
    ['una importada sin copia', continueDeps({ sessions: [summaryOf('gemini-cli', 'g1', { storage: 'vault' })] }), request({ agent: 'gemini-cli', sessionId: 'g1' }), 'continue-failed', 'No se encontró el historial'],
    ['un destino que este servidor no tiene', continueDeps(), request({ target: 'antigravity' }), 'agent-unsupported', 'no sabe lanzar'],
    ['un destino no instalado', continueDeps({ targets: [['antigravity', registered('antigravity', 'Antigravity CLI', ANTIGRAVITY_BASE_CAPABILITIES, CODEX_INPUT, fakeHistory([]), null)]] }), request({ target: 'antigravity' }), 'cli-not-found', 'no está instalada'],
    ['la misma CLI', continueDeps(), request({ target: 'opencode' }), 'continue-failed', 'ya es de esa CLI'],
  ];
  for (const [label, setup, input, code, fragment] of refusals) {
    const refused = await continueSession(setup.deps, input);
    check(`H6 ${label}: ${code} y registry.open no se llamo`,
      refused.ok === false && refused.code === code && es(refused.text).includes(fragment) && setup.registry.opened.length === 0, show(refused));
  }
  const throwing = continueDeps({ history: { wholeRead: true, follow: () => { throw new Error('base ilegible'); } } });
  const threw = await continueSession(throwing.deps, request());
  check('H6 un seguidor que lanza: continue-failed con el detalle, nada abierto',
    threw.ok === false && threw.code === 'continue-failed' && threw.detail === 'base ilegible' && throwing.registry.opened.length === 0, show(threw));

  // Fallos despues de decidir.
  const badCwd = continueDeps({ registry: fakeRegistry({ fail: new TerminalOpenError('invalid-cwd', 'El directorio no existe: x') }) });
  const openFailed = await continueSession(badCwd.deps, request());
  check('H6 un TerminalOpenError al abrir pasa con su codigo', openFailed.ok === false && openFailed.code === 'invalid-cwd' && badCwd.closed.length === 0, show(openFailed));
  const brokenStore = continueDeps({ pasteStore: { saveText: async () => { throw new Error('disco lleno'); } } });
  const saveFailed = await continueSession(brokenStore.deps, request());
  check('H6 si el transcript no se guarda: se cierra la pestana recien abierta y continue-failed',
    saveFailed.ok === false && saveFailed.code === 'continue-failed' && saveFailed.detail === 'disco lleno' &&
    brokenStore.registry.opened.length === 1 && brokenStore.closed.length === 1 && brokenStore.closed[0] === 'tab-1', show(saveFailed));

  // Hito 48 (20-10-2026): la de una rama aparte quitada sigue en la carpeta principal.
  const MAIN_CWD = path.join(root, 'principal');
  const branchLink = (exists) => (cwd) => (cwd === HANDOFF_CWD ? { mainCwd: MAIN_CWD, worktree: { branch: 'feat/x', exists, reopenable: false } } : null);
  const markdownOf = async (outcome) => {
    const file = outcome.ok ? pathInMessage(outcome.message) : null;
    return file === null ? '' : readFile(file, 'utf8');
  };
  const gone = continueDeps({ linkOf: branchLink(false) });
  const goneOutcome = await continueSession(gone.deps, request());
  const goneMarkdown = await markdownOf(goneOutcome);
  check('H6 la de una rama quitada se abre en la carpeta principal, y el transcript dice por que',
    goneOutcome.ok && gone.registry.opened.length === 1 && gone.registry.opened[0].cwd === MAIN_CWD &&
    goneMarkdown.includes(`- Project: \`${HANDOFF_CWD}\``) &&
    goneMarkdown.includes(`separate checkout of the branch \`feat/x\`, and it was removed: you are in the project's main folder, \`${MAIN_CWD}\`.`),
    show(gone.registry.opened));
  const live = continueDeps({ linkOf: branchLink(true) });
  const liveOutcome = await continueSession(live.deps, request());
  const liveMarkdown = await markdownOf(liveOutcome);
  check('H6 la de una rama que sigue, en su carpeta y sin esa linea',
    liveOutcome.ok && live.registry.opened[0]?.cwd === HANDOFF_CWD && !liveMarkdown.includes('separate checkout'), show(live.registry.opened));

  // 23-10-2026: con la rama quitada, tambien la misma CLI. Reanudarla desde su
  // fila la abre en la carpeta de la rama, y seguirla en la principal no tenia otro camino.
  const sameGone = continueDeps({ linkOf: branchLink(false) });
  const sameGoneOutcome = await continueSession(sameGone.deps, request({ target: 'opencode' }));
  check('H6 la de una rama quitada se continua tambien con su misma CLI, en la carpeta principal',
    sameGoneOutcome.ok && sameGone.registry.opened.length === 1 && sameGone.registry.opened[0].cwd === MAIN_CWD &&
    sameGone.registry.opened[0].agent === 'opencode', show(sameGoneOutcome));
  const sameLive = continueDeps({ linkOf: branchLink(true) });
  const sameLiveOutcome = await continueSession(sameLive.deps, request({ target: 'opencode' }));
  check('H6 con la rama todavia sacada, la misma CLI se sigue rechazando: se reanuda desde su fila',
    sameLiveOutcome.ok === false && sameLiveOutcome.code === 'continue-failed' && es(sameLiveOutcome.text).includes('ya es de esa CLI') &&
    sameLive.registry.opened.length === 0, show(sameLiveOutcome));

  // 30-11-2026 (§13.17): la que solo esta en el respaldo y se paso a una rama, aca o en otra PC. La barra la
  // ubica en la carpeta de la rama, y se sigue ahi, tambien con su misma CLI: no se puede retomar desde su fila.
  const copyInBranch = continueDeps({ sessions: [summaryOf('opencode', 'ses_origen', { storage: 'vault' })], linkOf: branchLink(true) });
  const copyOutcome = await continueSession(copyInBranch.deps, request({ target: 'opencode' }));
  check('H6 una copia en una rama que sigue se continua en la carpeta de la rama, tambien con su misma CLI',
    copyOutcome.ok && copyInBranch.registry.opened.length === 1 && copyInBranch.registry.opened[0].cwd === HANDOFF_CWD &&
    copyInBranch.registry.opened[0].agent === 'opencode', show(copyOutcome));
  const copyGone = continueDeps({ sessions: [summaryOf('opencode', 'ses_origen', { storage: 'vault' })], linkOf: branchLink(false) });
  const copyGoneOutcome = await continueSession(copyGone.deps, request({ target: 'opencode' }));
  check('H6 y si la carpeta de la rama no esta en esta PC, en la principal',
    copyGoneOutcome.ok && copyGone.registry.opened[0]?.cwd === MAIN_CWD, show(copyGone.registry.opened));

  check('H6 la etiqueta corta el titulo a 40 con "…", y sin titulo dice solo Continuacion',
    continuationLabel('x'.repeat(60)) === `Continuación: ${'x'.repeat(40)}…` && continuationLabel('Corto') === 'Continuación: Corto' &&
    continuationLabel('  ') === 'Continuación');

  // M1a: un launch que falla, de cualquier forma, es spawn-failed con el mensaje.
  const syncThrow = await resolveLaunchPlan(() => { throw new Error('Id de sesion invalido.'); }).catch((error) => error);
  const asyncThrow = await resolveLaunchPlan(async () => { throw new Error('No se pudo arrancar el servidor'); }).catch((error) => error);
  const passThrough = await resolveLaunchPlan(() => { throw new TerminalOpenError('cli-not-found', 'falta'); }).catch((error) => error);
  const plan = { file: 'x', args: ['--a'], session: { kind: 'discover' } };
  check('H6 (M1a) resolveLaunchPlan: un throw sincronico es spawn-failed con el mensaje como detalle',
    syncThrow instanceof TerminalOpenError && syncThrow.code === 'spawn-failed' && syncThrow.detail === 'Id de sesion invalido.', show(syncThrow));
  check('H6 (M1a) una promesa rechazada tambien, y un TerminalOpenError pasa tal cual',
    asyncThrow instanceof TerminalOpenError && asyncThrow.code === 'spawn-failed' && asyncThrow.detail === 'No se pudo arrancar el servidor' &&
    passThrough instanceof TerminalOpenError && passThrough.code === 'cli-not-found');
  check('H6 (M1a) un plan sincronico y uno asincronico salen iguales',
    (await resolveLaunchPlan(() => plan)) === plan && (await resolveLaunchPlan(async () => plan)) === plan);
}

// ---------------------------------------------------------------------------
// H6 (hito 56). Un proyecto que se movio de carpeta: se continua en la nueva
// ---------------------------------------------------------------------------

{
  const OLD_CWD = path.join(root, 'viejo', 'proyecto');
  const NEW_CWD = path.join(root, 'nuevo', 'proyecto');
  await mkdir(NEW_CWD, { recursive: true });
  const moved = (cwd) => (cwd === OLD_CWD ? { cwd: NEW_CWD, from: OLD_CWD, to: NEW_CWD, paused: false } : null);
  const onOld = (extra = {}) => [summaryOf('opencode', 'ses_origen', { cwd: OLD_CWD, ...extra })];
  const markdownOf = async (outcome) => {
    const file = outcome.ok ? pathInMessage(outcome.message) : null;
    return file === null ? '' : readFile(file, 'utf8');
  };
  const movedLine = (folder) => `- The project's folder moved after this conversation: you are in \`${folder}\` now, and the file paths in the transcript are from the old location.`;

  const relocated = continueDeps({ sessions: onOld(), relocationOf: moved });
  const outcome = await continueSession(relocated.deps, request());
  const markdown = await markdownOf(outcome);
  check('H6r.1 la de un proyecto movido se abre en la carpeta nueva, no en la que ya no esta',
    outcome.ok && relocated.registry.opened.length === 1 && relocated.registry.opened[0].cwd === NEW_CWD && relocated.registry.opened[0].agent === 'claude-code', show(relocated.registry.opened));
  check('H6r.1 el transcript sigue diciendo la carpeta donde corrio, y dice que el proyecto se movio y que las rutas son las de antes',
    markdown.includes(`- Project: \`${OLD_CWD}\``) && markdown.includes(movedLine(NEW_CWD)), markdown.split('\n').slice(0, 8).join(' | '));
  check('H6r.1 nada del texto de la conversacion se reescribe', markdown.includes('## Turn 30 · user') && !markdown.includes(NEW_CWD.replace(/\\/g, '\\\\') + '\\\\turno'));

  const same = continueDeps({ sessions: onOld(), relocationOf: moved });
  const sameOutcome = await continueSession(same.deps, request({ target: 'opencode' }));
  check('H6r.2 con la misma CLI tambien: reanudarla en la carpeta vieja no se puede, y esta es la forma de seguirla',
    sameOutcome.ok && same.registry.opened.length === 1 && same.registry.opened[0].cwd === NEW_CWD && same.registry.opened[0].agent === 'opencode', show(sameOutcome));

  // Una fila "copia": la CLI ya no la tiene, asi que seguirla con ella no choca con reanudar.
  const viaCopy = continueDeps({
    sessions: [summaryOf('opencode', 'ses_origen', { storage: 'vault' })],
    archive: { events: async () => ({ events, partial: false, complete: true }) },
  });
  const copyOutcome = await continueSession(viaCopy.deps, request({ target: 'opencode' }));
  check('H6r.3 una fila que solo esta en la copia se continua con su misma CLI, en su carpeta',
    copyOutcome.ok && viaCopy.registry.opened.length === 1 && viaCopy.registry.opened[0].cwd === HANDOFF_CWD && viaCopy.registry.opened[0].agent === 'opencode', show(copyOutcome));
  const copyMarkdown = await markdownOf(copyOutcome);
  check('H6r.3 sin ubicacion, el transcript no dice nada de que se haya movido', !copyMarkdown.includes('moved after this conversation'));

  // Lo que no cambia: una nativa en su carpeta con la misma CLI se reanuda desde su fila.
  const native = continueDeps({ sessions: [summaryOf('opencode', 'ses_origen')], relocationOf: moved });
  const nativeSame = await continueSession(native.deps, request({ target: 'opencode' }));
  check('H6r.4 una nativa que no se movio sigue rechazando la misma CLI',
    nativeSame.ok === false && es(nativeSame.text).includes('ya es de esa CLI') && native.registry.opened.length === 0, show(nativeSame));
  const nativeOther = await continueSession(native.deps, request());
  const nativeOtherMarkdown = await markdownOf(nativeOther);
  check('H6r.4 y con otra CLI se abre donde corrio, sin la linea de que se movio',
    nativeOther.ok && native.registry.opened[0]?.cwd === HANDOFF_CWD && !nativeOtherMarkdown.includes('moved after this conversation'), show(native.registry.opened));

  // Una rama aparte de la PC anterior, sin carpeta: cae en su principal, que tambien se movio.
  const OLD_BRANCH = path.join(root, 'viejo', 'proyecto.worktrees', 'rama');
  const branchLink = (cwd) => (cwd === OLD_BRANCH ? { mainCwd: OLD_CWD, worktree: { branch: 'feat/x', exists: false, reopenable: false } } : null);
  const branch = continueDeps({ sessions: onOld({ cwd: OLD_BRANCH }), linkOf: branchLink, relocationOf: moved });
  const branchOutcome = await continueSession(branch.deps, request());
  const branchMarkdown = await markdownOf(branchOutcome);
  check('H6r.5 la de una rama quitada de un proyecto movido se abre en la carpeta nueva del proyecto',
    branchOutcome.ok && branch.registry.opened.length === 1 && branch.registry.opened[0].cwd === NEW_CWD, show(branch.registry.opened));
  check('H6r.5 y el transcript dice las dos cosas: que era una rama quitada y que el proyecto se movio',
    branchMarkdown.includes(`- Project: \`${OLD_BRANCH}\``) &&
    branchMarkdown.includes(`separate checkout of the branch \`feat/x\`, and it was removed: you are in the project's main folder, \`${NEW_CWD}\`.`) &&
    branchMarkdown.includes(movedLine(NEW_CWD)), branchMarkdown.split('\n').slice(0, 8).join(' | '));
  const branchSame = continueDeps({ sessions: onOld({ cwd: OLD_BRANCH }), linkOf: branchLink, relocationOf: moved });
  const branchSameOutcome = await continueSession(branchSame.deps, request({ target: 'opencode' }));
  check('H6r.5 con su misma CLI tambien', branchSameOutcome.ok && branchSame.registry.opened[0]?.cwd === NEW_CWD, show(branchSameOutcome));

  // Una rama quitada de un proyecto que no se movio: como antes.
  const branchOnly = continueDeps({ sessions: onOld({ cwd: OLD_BRANCH }), linkOf: branchLink });
  const branchOnlyOutcome = await continueSession(branchOnly.deps, request());
  const branchOnlyMarkdown = await markdownOf(branchOnlyOutcome);
  check('H6r.6 sin ubicacion la rama quitada se abre en la carpeta principal de siempre, sin la linea de que se movio',
    branchOnlyOutcome.ok && branchOnly.registry.opened[0]?.cwd === OLD_CWD && !branchOnlyMarkdown.includes('moved after this conversation'), show(branchOnly.registry.opened));

  // Una sesion sin carpeta sigue siendo un error claro, haya o no ubicaciones.
  const noFolder = continueDeps({ sessions: [summaryOf('opencode', 'ses_origen', { cwd: '' })], relocationOf: moved });
  const noFolderOutcome = await continueSession(noFolder.deps, request());
  check('H6r.7 una sesion que no dice su carpeta se rechaza antes de abrir nada',
    noFolderOutcome.ok === false && es(noFolderOutcome.text).includes('no dice en qué carpeta') && noFolder.registry.opened.length === 0);
}

// ---------------------------------------------------------------------------
// H6b (02-12-2026). En la carpeta de una rama de la app, el mensaje empieza con
// el texto de la rama, como una conversacion nueva con el `+` (§6.38): la sesion
// que continua es nueva y no sabe donde esta lo que git ignora
// ---------------------------------------------------------------------------

{
  const { branchFolderPrompt } = await import('../src/worktrees/review.ts');
  const MAIN_CWD = path.join(root, 'principal');
  const BRANCH_TEXT = branchFolderPrompt('feat/x', MAIN_CWD);
  const branchLink = (exists) => (cwd) => (cwd === HANDOFF_CWD ? { mainCwd: MAIN_CWD, worktree: { branch: 'feat/x', exists, reopenable: false } } : null);
  // Como `WorktreeService.newSessionText`: el texto solo para la carpeta de la rama, y anota por cual le preguntaron.
  const branchTextSpy = () => {
    const asked = [];
    return { asked, branchText: async (cwd) => { asked.push(cwd); return cwd === HANDOFF_CWD ? BRANCH_TEXT : null; } };
  };
  /** El mensaje sin la ruta del transcript, que cambia de una continuacion a otra. */
  const withoutPath = (message) => {
    const file = pathInMessage(message);
    return file === null ? message : message.replace(file, '<transcript>');
  };
  const plain = await continueSession(continueDeps({ linkOf: branchLink(true) }).deps, request());
  check('H6b el fixture: sin branchText el mensaje es el de siempre, nombra el transcript y no dice nada de la rama',
    plain.ok && pathInMessage(plain.message) !== null && !plain.message.includes('separate checkout'), show(plain));

  const spy = branchTextSpy();
  const inBranch = continueDeps({ linkOf: branchLink(true), branchText: spy.branchText });
  const outcome = await continueSession(inBranch.deps, request());
  check('H6b.1 en la carpeta de una rama de la app: el texto de la rama primero, y despues el mensaje de siempre',
    outcome.ok && plain.ok && outcome.message.startsWith(BRANCH_TEXT) &&
    withoutPath(outcome.message.slice(BRANCH_TEXT.length)) === withoutPath(plain.message), show(outcome.ok ? outcome.message : outcome));
  check('H6b.1 se pregunta por la carpeta donde se abrio la pestana, una vez',
    spy.asked.length === 1 && spy.asked[0] === inBranch.registry.opened[0]?.cwd && spy.asked[0] === HANDOFF_CWD, show(spy.asked));

  // El caso del 02-12-2026: una conversacion que solo esta en el respaldo, pasada a una rama en otra PC.
  const copySpy = branchTextSpy();
  const copy = continueDeps({ sessions: [summaryOf('opencode', 'ses_origen', { storage: 'vault' })], linkOf: branchLink(true), branchText: copySpy.branchText });
  const copyOutcome = await continueSession(copy.deps, request());
  const copySame = await continueSession(continueDeps({
    sessions: [summaryOf('opencode', 'ses_origen', { storage: 'vault' })], linkOf: branchLink(true), branchText: branchTextSpy().branchText,
  }).deps, request({ target: 'opencode' }));
  check('H6b.2 una fila del respaldo en una rama tambien, con otra CLI y con la suya',
    copyOutcome.ok && copyOutcome.message.startsWith(BRANCH_TEXT) && copySame.ok && copySame.message.startsWith(BRANCH_TEXT),
    show(copyOutcome.ok ? copyOutcome.message : copyOutcome));

  // Una rama quitada se sigue en la principal: ahi no va, aunque la sesion haya corrido en la rama.
  const goneSpy = branchTextSpy();
  const gone = continueDeps({ linkOf: branchLink(false), branchText: goneSpy.branchText });
  const goneOutcome = await continueSession(gone.deps, request());
  check('H6b.3 la de una rama quitada abre en la principal y va sin el texto: cuenta la carpeta donde abre, no la del historial',
    goneOutcome.ok && gone.registry.opened[0]?.cwd === MAIN_CWD && !goneOutcome.message.includes('separate checkout') &&
    goneSpy.asked.length === 1 && goneSpy.asked[0] === MAIN_CWD, show(goneSpy.asked));

  const mainSpy = branchTextSpy();
  const inMain = continueDeps({ sessions: [summaryOf('opencode', 'ses_origen', { cwd: MAIN_CWD })], branchText: mainSpy.branchText });
  const mainOutcome = await continueSession(inMain.deps, request());
  check('H6b.4 en una carpeta que no es una rama de la app, el mensaje de siempre',
    mainOutcome.ok && withoutPath(mainOutcome.message) === withoutPath(plain.message) && mainSpy.asked[0] === MAIN_CWD,
    show(mainOutcome.ok ? mainOutcome.message : mainOutcome));

  // Si no se puede saber, se continua igual: el texto ayuda, pero no es motivo para dejar la pestana sin mensaje.
  const unreadable = [
    ['una promesa rechazada', async () => { throw new Error('.git ilegible'); }],
    ['un throw sincronico', () => { throw new Error('.git ilegible'); }],
  ];
  for (const [label, branchText] of unreadable) {
    const broken = continueDeps({ linkOf: branchLink(true), branchText });
    // Si continueSession lanza, el caso falla y el chequeo sigue con los demas.
    const brokenOutcome = await continueSession(broken.deps, request()).catch((error) => ({ ok: false, thrown: String(error) }));
    check(`H6b.5 con ${label} al leer la rama, se continua con el mensaje de siempre y la pestana no se cierra`,
      brokenOutcome.ok && withoutPath(brokenOutcome.message) === withoutPath(plain.message) && broken.closed.length === 0,
      show(brokenOutcome.ok ? brokenOutcome.message : brokenOutcome));
  }

  // El cableado: el socket le pasa a la continuacion lo mismo que usa para el `+`.
  const socketSource = await readFile(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
  check('H6b.6 terminal-socket le da a continueSession el texto de WorktreeService.newSessionText',
    /const continueDeps: ContinueDeps = \{[\s\S]{0,1500}?branchText: \(cwd\) => worktrees\.newSessionText\(cwd\)/.test(socketSource));
}

// ---------------------------------------------------------------------------
// H62. Con su misma CLI, la de una rama quitada que creó la app en esta PC
// vuelve entera a la carpeta principal, en vez de un resumen (hito 62, §6.38)
// ---------------------------------------------------------------------------

{
  const MAIN_CWD = path.join(root, 'principal');
  const linkWith = (exists, returnable) => (cwd) =>
    cwd === HANDOFF_CWD ? { mainCwd: MAIN_CWD, worktree: { branch: 'feat/x', exists, reopenable: false, returnable } } : null;
  const spy = (result) => {
    const calls = [];
    return {
      calls,
      returnToMain: async (agent, sessionId) => {
        calls.push(`${agent}:${sessionId}`);
        if (result instanceof Error) throw result;
        return result;
      },
    };
  };
  const returnedTab = {
    terminalId: 'vuelta-1', kind: 'agent', agent: 'opencode', cwd: MAIN_CWD, sessionId: 'ses_origen', label: '', resumed: true,
    createdAt: 1, alive: true, exitCode: null, sleeping: false,
  };
  const notice = 'You were moved to the main folder.\n\n';
  const whole = spy({ terminal: returnedTab, text: notice });
  const wholeSetup = continueDeps({ linkOf: linkWith(false, true), returnToMain: whole.returnToMain });
  const wholeOutcome = await continueSession(wholeSetup.deps, request({ target: 'opencode' }));
  check('H62.1 con su misma CLI, la de una rama quitada que creó la app vuelve entera: sin transcript, con el aviso para su cuadro',
    wholeOutcome.ok && wholeOutcome.returned === true && wholeOutcome.descriptor === returnedTab && wholeOutcome.message === notice &&
      JSON.stringify(whole.calls) === JSON.stringify(['opencode:ses_origen']) && wholeSetup.registry.opened.length === 0,
    show(wholeOutcome));

  const fallback = spy(null);
  const fallbackSetup = continueDeps({ linkOf: linkWith(false, true), returnToMain: fallback.returnToMain });
  const fallbackOutcome = await continueSession(fallbackSetup.deps, request({ target: 'opencode' }));
  check('H62.2 si su CLI no sabe pasarla, el resumen en la principal, como antes',
    fallbackOutcome.ok && !('returned' in fallbackOutcome) && fallback.calls.length === 1 && fallbackSetup.registry.opened[0]?.cwd === MAIN_CWD,
    show(fallbackOutcome));

  const never = spy(new Error('no se debía llamar'));
  const notCalled = {
    otherCli: await continueSession(continueDeps({ linkOf: linkWith(false, true), returnToMain: never.returnToMain }).deps, request()),
    notOurs: await continueSession(continueDeps({ linkOf: linkWith(false, false), returnToMain: never.returnToMain }).deps, request({ target: 'opencode' })),
    copy: await continueSession(
      continueDeps({ sessions: [summaryOf('opencode', 'ses_origen', { storage: 'vault' })], linkOf: linkWith(false, true), returnToMain: never.returnToMain }).deps,
      request({ target: 'opencode' }),
    ),
    stillThere: await continueSession(continueDeps({ linkOf: linkWith(true, true), returnToMain: never.returnToMain }).deps, request({ target: 'opencode' })),
    relocated: await continueSession(
      continueDeps({
        linkOf: linkWith(false, true),
        relocationOf: (cwd) => (cwd === MAIN_CWD ? { cwd: path.join(root, 'movido') } : null),
        returnToMain: never.returnToMain,
      }).deps,
      request({ target: 'opencode' }),
    ),
  };
  check('H62.3 nunca con otra CLI, de una rama que no creó la app en esta PC, de una copia del respaldo, de una rama que sigue ni de un proyecto movido',
    never.calls.length === 0 && notCalled.otherCli.ok && notCalled.notOurs.ok && notCalled.copy.ok && notCalled.stillThere.ok === false &&
      notCalled.relocated.ok && Object.values(notCalled).every((outcome) => !('returned' in outcome)),
    show(notCalled));
  const withoutDep = continueDeps({ linkOf: linkWith(false, true) });
  const withoutOutcome = await continueSession(withoutDep.deps, request({ target: 'opencode' }));
  check('H62.3 sin quien la devuelva, el resumen de siempre',
    withoutOutcome.ok && !('returned' in withoutOutcome) && withoutDep.registry.opened[0]?.cwd === MAIN_CWD, show(withoutOutcome));

  const attempts = [];
  for (const thrown of [
    new shared.ServerTextError(shared.serverText('continueReturnFailed', { cli: 'OpenCode', detail: 'Session not found' })),
    new TerminalOpenError('cli-not-found', 'falta'),
    new Error('se cayó'),
  ]) {
    const setup = continueDeps({ linkOf: linkWith(false, true), returnToMain: spy(thrown).returnToMain });
    attempts.push({ outcome: await continueSession(setup.deps, request({ target: 'opencode' })), opened: setup.registry.opened.length });
  }
  check('H62.4 si su CLI no pudo pasarla: el motivo, y no se abre el resumen en su lugar',
    attempts[0].outcome.ok === false && attempts[0].outcome.code === 'continue-failed' && attempts[0].outcome.text.key === 'continueReturnFailed' &&
      es(attempts[0].outcome.text).includes('Session not found') &&
      attempts[1].outcome.ok === false && attempts[1].outcome.code === 'cli-not-found' &&
      attempts[2].outcome.ok === false && attempts[2].outcome.code === 'continue-failed' && attempts[2].outcome.detail === 'se cayó' &&
      attempts.every((attempt) => attempt.opened === 0),
    show(attempts));

  const socketSource = await readFile(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
  const continueCase = socketSource.match(/case 'session\.continue': \{[\s\S]*?\r?\n {8}\}\r?\n/)?.[0] ?? '';
  check('H62.5 el socket: la retomada entera va sin aviso de continuación, y su aviso queda en el cuadro sin mandarse; la devuelve WorktreeService',
    /if \('returned' in outcome\) \{\s*send\(socket, \{ type: 'composer\.prefill', terminalId, text: outcome\.message, reason: 'requested', requestId \}\);\s*return;/.test(continueCase) &&
      socketSource.includes('returnToMain: (agent, sessionId) => worktrees.returnSession(agent, sessionId),'),
    `${continueCase.length} caracteres`);
}

// H6 con piezas reales: el indice encuentra la fila, y el seguidor de Claude Code la lee.
{
  const { AgentRegistry } = await import('../src/agents/registry.ts');
  const { createClaudeCodeAdapter } = await import('../src/agents/claude-code/index.ts');
  const { sessionFilePath } = await import('../src/agents/claude-code/paths.ts');
  const { SessionIndex } = await import('../src/session-index.ts');

  const sessionId = '2b3c4d5e-0000-4000-8000-000000000029';
  const file = sessionFilePath(HANDOFF_CWD, sessionId);
  await mkdir(path.dirname(file), { recursive: true });
  const at = new Date(Date.UTC(2026, 8, 14, 9, 0, 0)).toISOString();
  const lines = [];
  for (let n = 1; n <= 3; n += 1) {
    lines.push({ type: 'user', uuid: `real-u${n}`, timestamp: at, cwd: HANDOFF_CWD, sessionId, message: { role: 'user', content: `Pedido real número ${n}: revisá el importador.` } });
    lines.push({ type: 'assistant', uuid: `real-a${n}`, timestamp: at, cwd: HANDOFF_CWD, sessionId, message: { role: 'assistant', model: 'modelo-de-prueba', content: [{ type: 'text', text: `Respuesta ${n}, ñandú 🦤.` }] } });
  }
  await writeFile(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');

  const vaultCopy = {
    agent: 'gemini-cli', sessionId: 'gemini-copia-1', cwd: HANDOFF_CWD, group: 'g', title: 'Una charla importada',
    titleSource: 'first-message', updatedAt: 5, sizeBytes: 1, partial: false,
  };
  const catalog = { summaries: () => [vaultCopy], onChange: () => () => undefined };
  const adapter = createClaudeCodeAdapter();
  const agentRegistry = new AgentRegistry([adapter]);
  const index = new SessionIndex(agentRegistry, undefined, catalog);
  await index.start();
  const deadline = Date.now() + 10_000;
  while (index.getStatus().state !== 'ready' && Date.now() < deadline) await new Promise((resolve) => setImmediate(resolve));

  const found = index.find('claude-code', sessionId);
  check('H6 SessionIndex.find: la sesion nativa, con su carpeta y storage native',
    found !== null && found.sessionId === sessionId && found.cwd === HANDOFF_CWD && found.storage === 'native' && found.agent === 'claude-code', show(found));
  check('H6 SessionIndex.find: la fila que solo esta en la copia, con storage vault',
    index.find('gemini-cli', 'gemini-copia-1')?.storage === 'vault');
  check('H6 SessionIndex.find: por par, no por id: otra CLI con el mismo id no la encuentra',
    index.find('codex', sessionId) === null && index.find('claude-code', 'no-existe') === null);

  const real = continueDeps({ sessions: [], targets: [] });
  real.deps.index = index;
  real.deps.agents = {
    get: (id) => id === 'claude-code'
      ? { adapter, location: null }
      : id === 'codex' ? registered('codex', 'Codex', CODEX_CAPABILITIES, CODEX_INPUT, fakeHistory([])) : null,
  };
  const outcome = await continueSession(real.deps, { agent: 'claude-code', sessionId, target: 'codex' });
  const saved = outcome.ok ? pathInMessage(outcome.message) : null;
  const markdown = saved === null ? '' : await readFile(saved, 'utf8');
  check('H6 con el seguidor real de Claude Code (instalada o no): el transcript sale del archivo',
    outcome.ok && outcome.continued.totalTurns === 3 && markdown.includes('Pedido real número 3') && markdown.includes('Respuesta 3, ñandú 🦤.') &&
    markdown.startsWith('# Continuation of a conversation with Claude Code'), show(outcome));
  check('H6 (H7) hacia Codex: prefilled y la ruta entre comillas, sin @',
    outcome.ok && outcome.continued.delivery === 'prefilled' && outcome.message.includes(`"${saved}"`) && !outcome.message.includes('@"'));
  index.dispose();
  agentRegistry.disposeAll();
}

// ---------------------------------------------------------------------------
// H7. Como llega
// ---------------------------------------------------------------------------

{
  for (const [id, capabilities] of [
    ['claude-code', CLAUDE_CODE_CAPABILITIES], ['codex', CODEX_CAPABILITIES], ['opencode', OPENCODE_CAPABILITIES],
    ['antigravity', ANTIGRAVITY_BASE_CAPABILITIES], ['antigravity', ANTIGRAVITY_STATUS_LINE_CAPABILITIES], ['pi', PI_BASE_CAPABILITIES],
  ]) {
    const setup = continueDeps({
      sessions: [summaryOf('gemini-cli', 'imported', { storage: 'vault' })],
      archive: { events: async () => ({ events, partial: false, complete: true }) },
      targets: [[id, registered(id, id, capabilities, id === 'pi' ? PI_INPUT : { transcriptReference: 'quoted-path' }, fakeHistory([]))]],
    });
    const outcome = await continueSession(setup.deps, { agent: 'gemini-cli', sessionId: 'imported', target: id });
    check(`H7 ${id} (readySignal=${capabilities.readySignal}): continuacion editable sin condicion de cuota`,
      outcome.ok && outcome.continued.delivery === 'prefilled', show(outcome.ok ? outcome.continued : outcome));
  }

  const toClaude = await continueSession(continueDeps().deps, request({ target: 'claude-code' }));
  check('H7 hacia Claude Code: prefilled, y el archivo nombrado con @"ruta"',
    toClaude.ok && toClaude.continued.delivery === 'prefilled' && /@"[^"]+continuacion-\d+-[0-9a-f]{8}\.md"/.test(toClaude.message), show(toClaude));
  check('H7 el mensaje presenta la CLI de origen y cita el ultimo pedido',
    toClaude.ok && toClaude.message.startsWith('This continues a conversation that started with another assistant (OpenCode).') &&
    toClaude.message.includes('> Ajustá el importador de CSV, paso 30.'));
}

// ---------------------------------------------------------------------------
// H8. deliverWhenReady
// ---------------------------------------------------------------------------

{
  /** Una pestana falsa, su CLI y una fila real que cuenta lo que escribe. */
  function deliverSetup({ sessionId = 'ses-1', kind = 'agent', capabilities = CLAUDE_CODE_CAPABILITIES, input = CLAUDE_CODE_INPUT, ready = true, timer = 'never' } = {}) {
    const log = [];
    const tab = { kind, sessionId };
    let exists = true;
    const listeners = new Set();
    const queue = new TerminalWriteQueue({ wait: async () => undefined });
    const waits = [];
    let saved = 0;
    const deps = {
      describe: () => (exists ? { ...tab } : null),
      onChanged: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      adapterOf: () => ({
        capabilities,
        input,
        status: { subscribe: () => () => undefined, dispose: () => undefined, waitUntilReady: async (id, ms) => { waits.push([id, ms]); return ready; } },
      }),
      saveImage: async (terminalId, mediaType) => { log.push(`save:${mediaType}`); saved += 1; return path.join(root, 'img', `${saved}.png`); },
      noteSubmitted: (terminalId, submitted) => log.push(`submitted:${submitted}`),
      enqueue: (terminalId, job, options) => { log.push('enqueue'); return queue.enqueue(terminalId, job, options); },
      setTimer: (callback) => {
        if (timer === 'now') callback();
        return () => log.push('timer-cancelled');
      },
    };
    const writes = [];
    const write = (piece) => { writes.push(piece); log.push('write'); return true; };
    return {
      deps, log, writes, write, waits, queue, listeners,
      setSession: (id) => { tab.sessionId = id; for (const listener of [...listeners]) listener(); },
      remove: () => { exists = false; for (const listener of [...listeners]) listener(); },
    };
  }
  const deliver = (setup, extra = {}) => deliverWhenReady(setup.deps, { terminalId: 't1', text: 'Hola agente.', images: [], timeoutMs: 15_000, write: setup.write, ...extra });

  const noSession = deliverSetup({ sessionId: '', timer: 'now' });
  const noSessionOutcome = await deliver(noSession);
  check('H8 una pestana que no gana sesion en el plazo (reloj inyectado): no-session y 0 escrituras',
    noSessionOutcome.kind === 'no-session' && noSession.writes.length === 0 && !noSession.log.includes('enqueue') && noSession.waits.length === 0,
    show(noSession.log));
  check('H8 y suelta el aviso del registro', noSession.listeners.size === 0);
  check('H8 prefillReasonFor(no-session) es not-ready', prefillReasonFor(noSessionOutcome) === 'not-ready');

  const late = deliverSetup({ sessionId: '' });
  const latePromise = deliver(late);
  await new Promise((resolve) => setImmediate(resolve));
  const waitedBefore = late.waits.length;
  late.setSession('ses-tarde');
  const lateOutcome = await latePromise;
  check('H8 la sesion llega por el aviso del registro, sin sondeo: recien ahi espera "lista" y escribe',
    waitedBefore === 0 && lateOutcome.kind === 'sent' && late.waits[0]?.[0] === 'ses-tarde' && late.listeners.size === 0 && late.writes.length === 1,
    show(late.log));

  const gone = deliverSetup({ sessionId: '' });
  const gonePromise = deliver(gone);
  await new Promise((resolve) => setImmediate(resolve));
  gone.remove();
  const goneOutcome = await gonePromise;
  check('H8 la pestana se cierra mientras espera: gone, 0 escrituras y sin nada que prellenar',
    goneOutcome.kind === 'gone' && gone.writes.length === 0 && prefillReasonFor(goneOutcome) === null);

  const notReady = deliverSetup({ ready: false });
  const notReadyOutcome = await deliver(notReady);
  check('H8 waitUntilReady false: not-ready y 0 escrituras', notReadyOutcome.kind === 'not-ready' && notReady.writes.length === 0 && !notReady.log.includes('enqueue'));

  const noSignal = deliverSetup({ capabilities: CODEX_CAPABILITIES, input: CODEX_INPUT });
  const noSignalOutcome = await deliver(noSignal);
  check('H8 sin readySignal no se escribe nada ni se espera',
    noSignalOutcome.kind === 'no-ready-signal' && noSignal.writes.length === 0 && noSignal.waits.length === 0 && prefillReasonFor(noSignalOutcome) === 'send-failed');

  const noImages = deliverSetup({ input: { ...CLAUDE_CODE_INPUT, imageReference: null } });
  const noImagesOutcome = await deliver(noImages, { images: [{ mediaType: 'image/png', data: 'AA==' }] });
  check('H8 imagenes que la CLI no recibe: no-images, antes de esperar, 0 escrituras',
    noImagesOutcome.kind === 'no-images' && noImages.writes.length === 0 && noImages.waits.length === 0);

  const shell = deliverSetup({ kind: 'shell' });
  check('H8 una consola no es un agente', (await deliver(shell)).kind === 'no-agent' && shell.writes.length === 0);

  // M3: el caso de Claude Code, igual que una nota de siempre.
  const claude = deliverSetup();
  const images = [{ mediaType: 'image/png', data: 'AA==' }, { mediaType: 'image/jpeg', data: 'AQ==' }];
  const claudeOutcome = await deliver(claude, { text: 'Revisá esto:\nlinea dos', images });
  const expected = buildSubmissionWrites('Revisá esto:\nlinea dos', [path.join(root, 'img', '1.png'), path.join(root, 'img', '2.png')], CLAUDE_CODE_INPUT);
  check('H8 (M3) Claude Code: readySignal, id conocido y lista: sent, con la espera por su id y el plazo pedido',
    claudeOutcome.kind === 'sent' && claude.waits.length === 1 && claude.waits[0][0] === 'ses-1' && claude.waits[0][1] === 15_000, show(claudeOutcome));
  check('H8 (M3) noteSubmitted antes de la primera escritura, despues de guardar las imagenes',
    JSON.stringify(claude.log) === JSON.stringify(['enqueue', 'save:image/png', 'save:image/jpeg', 'submitted:Revisá esto:\nlinea dos', 'write']), show(claude.log));
  check('H8 (M3) las piezas son las de buildSubmissionWrites(text, images, CLAUDE_CODE_INPUT)',
    JSON.stringify(claude.writes) === JSON.stringify(expected) && expected !== null, show(claude.writes));

  const codexPieces = deliverSetup({ capabilities: { ...CODEX_CAPABILITIES, readySignal: true }, input: CODEX_INPUT });
  await deliver(codexPieces);
  check('H8 una CLI de piezas separadas escribe sus piezas en orden',
    JSON.stringify(codexPieces.writes) === JSON.stringify(buildSubmissionWrites('Hola agente.', [], CODEX_INPUT)) && codexPieces.writes.length > 1, show(codexPieces.writes));

  const refused = deliverSetup();
  const refusedOutcome = await deliverWhenReady(refused.deps, { terminalId: 't1', text: 'x', images: [], timeoutMs: 1, write: () => false });
  check('H8 una terminal que no acepta la pieza: refused, y la continuacion va al cuadro con send-failed',
    refusedOutcome.kind === 'refused' && prefillReasonFor(refusedOutcome) === 'send-failed');

  const interrupted = deliverSetup();
  interrupted.deps.enqueue = (terminalId, job, options) => {
    const run = interrupted.queue.enqueue(terminalId, job, options);
    interrupted.queue.interrupt(terminalId);
    return run;
  };
  const interruptedOutcome = await deliver(interrupted);
  check('H8 una interrupcion antes de empezar: interrupted y 0 escrituras', interruptedOutcome.kind === 'interrupted' && interrupted.writes.length === 0);

  const failedImage = deliverSetup();
  failedImage.deps.saveImage = async () => { throw new Error('firma desconocida'); };
  const failedImageOutcome = await deliver(failedImage, { images });
  check('H8 una imagen que no se guarda: image-failed con el detalle y 0 escrituras',
    failedImageOutcome.kind === 'image-failed' && failedImageOutcome.detail === 'firma desconocida' && failedImage.writes.length === 0);
  // §5.3.1: una nota a una pestana con algo escrito en la caja de la CLI.
  {
    const draftScreens = await import('./fixtures/draft-screens.mjs');
    const withScreen = (initial, afterKey) => {
      const setup = deliverSetup();
      let current = initial;
      setup.deps.watchScreen = () => ({ linesWithoutFaint: async () => current, dispose: () => undefined });
      setup.deps.wait = async () => undefined;
      const write = setup.write;
      setup.write = (piece) => {
        if (piece === '\u0013') current = afterKey;
        return write(piece);
      };
      return setup;
    };
    const typed = withScreen(draftScreens.TYPED, draftScreens.STASHED_EMPTY);
    const typedOutcome = await deliver(typed);
    check('H8 (§5.3.1) con texto en la caja de Claude Code: Ctrl+S, y despues la nota',
      typedOutcome.kind === 'sent' && JSON.stringify(typed.writes) === JSON.stringify(['\u0013', ...buildSubmissionWrites('Hola agente.', [], CLAUDE_CODE_INPUT)]),
      show(typed.writes));
    const kept = withScreen(draftScreens.TEXT_AND_SAVED, draftScreens.STASHED_EMPTY);
    const keptOutcome = await deliver(kept);
    check('H8 (§5.3.1) texto y otro ya apartado: cli-draft, nada escrito, y una continuacion iria al cuadro',
      keptOutcome.kind === 'cli-draft' && kept.writes.length === 0 && prefillReasonFor(keptOutcome) === 'send-failed', show(keptOutcome));
    const empty = withScreen(draftScreens.PLACEHOLDER, draftScreens.PLACEHOLDER);
    await deliver(empty);
    check('H8 (§5.3.1) la caja vacia: las piezas de siempre',
      JSON.stringify(empty.writes) === JSON.stringify(buildSubmissionWrites('Hola agente.', [], CLAUDE_CODE_INPUT)), show(empty.writes));
  }

  check('H8 prefillReasonFor: sent y nothing no prellenan', prefillReasonFor({ kind: 'sent' }) === null && prefillReasonFor({ kind: 'nothing' }) === null);
}

// ---------------------------------------------------------------------------
// H63. La nota a la conversacion nueva de una CLI sin senal de "lista"
// ---------------------------------------------------------------------------

{
  const { deliverFirstMessage, submitFirstMessage, FIRST_MESSAGE_POLL_MS, FIRST_MESSAGE_READY_TIMEOUT_MS, FIRST_MESSAGE_STABLE_MS } =
    await import('../src/first-message-delivery.ts');
  const { codexReadyScreen } = await import('../src/agents/codex/ready-screen.ts');
  const { antigravityReadyScreen } = await import('../src/agents/antigravity/ready-screen.ts');
  const { ANTIGRAVITY_INPUT } = await import('../src/agents/antigravity/index.ts');
  const S = await import('./fixtures/first-message-screens.mjs');

  // Cada pantalla dice lo que el caso supone de ella.
  check('H63 fixture: la caja de cada CLI se lee lista, y sus dialogos y menus no',
    codexReadyScreen(S.CODEX_READY) && codexReadyScreen(S.CODEX_READY_AFTER_UPDATE) &&
      !codexReadyScreen(S.CODEX_UPDATE_MENU) && !codexReadyScreen(S.CODEX_TRUST_DIALOG) && !codexReadyScreen(S.CODEX_SANDBOX_MENU) &&
      antigravityReadyScreen(S.ANTIGRAVITY_READY) && !antigravityReadyScreen(S.ANTIGRAVITY_TRUST_DIALOG));
  check('H63 la ventana de 1,5 s es mas que dos lecturas seguidas, y mas que el peor menu medido (0,75 s)',
    FIRST_MESSAGE_STABLE_MS >= 2 * 750 && FIRST_MESSAGE_STABLE_MS > FIRST_MESSAGE_POLL_MS && FIRST_MESSAGE_READY_TIMEOUT_MS === 60_000);

  /**
   * Una pestana nueva con un reloj de mentira: `screens` y `sessions` son
   * [desde ms, valor], y `wait` adelanta el reloj. Cada intento de escribir toma
   * el siguiente de `attempts` (por omision, escrito, y la conversacion llega
   * 3 s despues).
   */
  function firstWorld({ screens, sessions = [], alive = true, attempts = [], goneAt = null, screenNull = false } = {}) {
    let clock = 0;
    let reads = 0;
    let disposed = 0;
    const submits = [];
    const timeline = [...sessions];
    const at = (entries, fallback) => {
      let value = fallback;
      for (const [from, entry] of entries) if (clock >= from) value = entry;
      return value;
    };
    const deps = {
      tab: () => (goneAt !== null && clock >= goneAt ? null : { alive, sessionId: at(timeline, '') }),
      screen: () =>
        screenNull
          ? null
          : {
              lines: () => {
                reads += 1;
                return at(screens, []);
              },
              dispose: () => {
                disposed += 1;
              },
            },
      submit: async () => {
        const attempt = attempts[submits.length] ?? { result: { kind: 'written' }, wrote: true, sessionAfterMs: 3_000 };
        submits.push(clock);
        if (attempt.sessionAfterMs !== undefined) {
          timeline.push([clock + attempt.sessionAfterMs, 'ses-nueva']);
          timeline.sort((a, b) => a[0] - b[0]);
        }
        return { result: attempt.result, wrote: attempt.wrote };
      },
      now: () => clock,
      wait: async (ms) => {
        clock += ms;
      },
    };
    return { deps, submits, clock: () => clock, reads: () => reads, disposed: () => disposed };
  }
  const codexRequest = { terminalId: 't63', readyScreen: codexReadyScreen, readyTimeoutMs: FIRST_MESSAGE_READY_TIMEOUT_MS, confirmTimeoutMs: 120_000 };
  const agyRequest = { ...codexRequest, readyScreen: antigravityReadyScreen, confirmTimeoutMs: 60_000 };
  const first = (world, request = codexRequest) => deliverFirstMessage(world.deps, request);
  const blocked = (over = {}) => ({ kind: 'blocked', byDialog: false, waitingNow: false, unknownActivity: false, starting: false, ...over });

  // Lista: la caja vacia, la misma durante 1,5 s.
  const cold = firstWorld({ screens: [[0, []], [2_000, S.CODEX_READY]] });
  const coldOutcome = await first(cold);
  check('H63 Codex: la caja vacia la misma 1,5 s, un intento, y enviada cuando la pestana recibe su conversacion',
    coldOutcome.kind === 'sent' && cold.submits.length === 1 &&
      cold.submits[0] >= 2_000 + FIRST_MESSAGE_STABLE_MS && cold.submits[0] <= 2_000 + FIRST_MESSAGE_STABLE_MS + 2 * FIRST_MESSAGE_POLL_MS &&
      cold.clock() >= cold.submits[0] + 3_000,
    show({ coldOutcome, submits: cold.submits, clock: cold.clock() }));
  check('H63 la pantalla se suelta una vez', cold.disposed() === 1);

  // El aviso de version nueva tapa la caja a los 0,75 s (medido con la 0.172, §10.25).
  const update = firstWorld({ screens: [[0, []], [2_000, S.CODEX_READY], [2_750, S.CODEX_UPDATE_MENU], [4_270, S.CODEX_READY_AFTER_UPDATE]] });
  const updateOutcome = await first(update);
  check('H63 Codex: con el aviso de version nueva a los 0,75 s de la caja, nada se escribe hasta que se cierra, y despues 1,5 s de caja',
    updateOutcome.kind === 'sent' && update.submits.length === 1 && update.submits[0] >= 4_270 + FIRST_MESSAGE_STABLE_MS,
    show({ updateOutcome, submits: update.submits }));

  // Un destello de la caja entre la confianza y el menu de su sandbox, que nadie contesta.
  const sandbox = firstWorld({ screens: [[0, S.CODEX_TRUST_DIALOG], [8_000, S.CODEX_READY], [8_375, S.CODEX_SANDBOX_MENU]] });
  const sandboxOutcome = await first(sandbox);
  check('H63 Codex: la confianza, un destello de la caja y su sandbox sin contestar: not-ready a los 60 s, nada escrito',
    sandboxOutcome.kind === 'not-ready' && sandbox.submits.length === 0 &&
      sandbox.clock() >= FIRST_MESSAGE_READY_TIMEOUT_MS && sandbox.clock() <= FIRST_MESSAGE_READY_TIMEOUT_MS + FIRST_MESSAGE_POLL_MS &&
      sandbox.disposed() === 1,
    show({ sandboxOutcome, clock: sandbox.clock() }));

  for (const [name, screen, request] of [['Codex', S.CODEX_TRUST_DIALOG, codexRequest], ['Antigravity', S.ANTIGRAVITY_TRUST_DIALOG, agyRequest]]) {
    const trust = firstWorld({ screens: [[0, screen]] });
    const outcome = await first(trust, request);
    check(`H63 ${name}: con su dialogo de confianza a la vista no se escribe nada, se sigue mirando, y a los 60 s la nota va al cuadro`,
      outcome.kind === 'not-ready' && trust.submits.length === 0 && trust.reads() > 100, show({ outcome, reads: trust.reads() }));
  }

  // El usuario contesta el dialogo en la solapa CLI: la nota sale sola.
  const answered = firstWorld({ screens: [[0, S.ANTIGRAVITY_TRUST_DIALOG], [9_000, S.ANTIGRAVITY_READY]] });
  const answeredOutcome = await first(answered, agyRequest);
  check('H63 Antigravity: contestada la confianza, la nota sale 1,5 s despues de verse la caja',
    answeredOutcome.kind === 'sent' && answered.submits.length === 1 && answered.submits[0] >= 9_000 + FIRST_MESSAGE_STABLE_MS,
    show({ answeredOutcome, submits: answered.submits }));

  // Una conversacion que ya existe no es nueva.
  const existing = firstWorld({ screens: [[0, S.CODEX_READY]], sessions: [[0, 'ses-vieja']] });
  const existingOutcome = await first(existing);
  check('H63 una pestana con conversacion: has-conversation, sin mirar la pantalla ni escribir',
    existingOutcome.kind === 'has-conversation' && existing.submits.length === 0 && existing.reads() === 0, show(existingOutcome));
  const typedMeanwhile = firstWorld({ screens: [[0, S.CODEX_TRUST_DIALOG]], sessions: [[20_000, 'ses-del-usuario']] });
  const typedOutcome = await first(typedMeanwhile);
  check('H63 el usuario le escribe a la CLI mientras tanto: has-conversation en cuanto aparece, nada escrito',
    typedOutcome.kind === 'has-conversation' && typedMeanwhile.submits.length === 0 && typedMeanwhile.clock() <= 20_000 + FIRST_MESSAGE_POLL_MS,
    show({ typedOutcome, clock: typedMeanwhile.clock() }));

  // Cerrada, sin la CLI o sin pantalla.
  const gone = firstWorld({ screens: [[0, S.CODEX_TRUST_DIALOG]], goneAt: 5_000 });
  check('H63 la pestana se cierra esperando: gone, nada escrito y la pantalla suelta',
    (await first(gone)).kind === 'gone' && gone.submits.length === 0 && gone.disposed() === 1);
  const dead = firstWorld({ screens: [[0, S.CODEX_READY]], alive: false });
  check('H63 sin la CLI viva: not-ready, nada escrito', (await first(dead)).kind === 'not-ready' && dead.submits.length === 0);
  const noScreen = firstWorld({ screens: [[0, S.CODEX_READY]], screenNull: true });
  check('H63 sin pantalla: not-ready, nada escrito', (await first(noScreen)).kind === 'not-ready' && noScreen.submits.length === 0);

  // Una guarda que frena antes de la primera pieza: se vuelve a esperar, dentro del mismo plazo.
  const blockedFirst = firstWorld({ screens: [[0, S.CODEX_READY]], attempts: [{ result: blocked({ starting: true }), wrote: false }] });
  const blockedFirstOutcome = await first(blockedFirst);
  check('H63 frenada antes de escribir: otra vez 1,5 s de caja, y el segundo intento sale',
    blockedFirstOutcome.kind === 'sent' && blockedFirst.submits.length === 2 &&
      blockedFirst.submits[1] - blockedFirst.submits[0] >= FIRST_MESSAGE_STABLE_MS,
    show({ blockedFirstOutcome, submits: blockedFirst.submits }));
  const refusedFirst = firstWorld({ screens: [[0, S.CODEX_READY]], attempts: [{ result: { kind: 'refusal' }, wrote: false }] });
  check('H63 rechazada antes de encolar: lo mismo', (await first(refusedFirst)).kind === 'sent' && refusedFirst.submits.length === 2);
  const alwaysBlocked = firstWorld({
    screens: [[0, S.CODEX_READY]],
    attempts: Array.from({ length: 200 }, () => ({ result: blocked({ unknownActivity: true }), wrote: false })),
  });
  const alwaysBlockedOutcome = await first(alwaysBlocked);
  check('H63 frenada siempre: not-ready al vencer el plazo, y ningun intento despues',
    alwaysBlockedOutcome.kind === 'not-ready' && alwaysBlocked.submits.length > 1 &&
      alwaysBlocked.submits.every((at) => at < FIRST_MESSAGE_READY_TIMEOUT_MS),
    show({ alwaysBlockedOutcome, submits: alwaysBlocked.submits.length, last: alwaysBlocked.submits.at(-1) }));

  // Lo que se escribio no se vuelve a mandar.
  const blockedAfter = firstWorld({ screens: [[0, S.CODEX_READY]], attempts: [{ result: blocked({ waitingNow: true }), wrote: true }] });
  check('H63 frenada despues de escribir algo: interrupted, sin otro intento',
    (await first(blockedAfter)).kind === 'interrupted' && blockedAfter.submits.length === 1);
  const unconfirmed = firstWorld({ screens: [[0, S.CODEX_READY]], attempts: [{ result: { kind: 'written' }, wrote: true }] });
  const unconfirmedOutcome = await first(unconfirmed);
  const waited = unconfirmed.clock() - (unconfirmed.submits[0] ?? 0);
  check('H63 escrita y sin conversacion en el plazo de Codex (120 s): unconfirmed, sin otro intento',
    unconfirmedOutcome.kind === 'unconfirmed' && unconfirmed.submits.length === 1 && waited >= 120_000 && waited <= 120_000 + FIRST_MESSAGE_POLL_MS,
    show({ unconfirmedOutcome, waited }));
  const agyUnconfirmed = firstWorld({ screens: [[0, S.ANTIGRAVITY_READY]], attempts: [{ result: { kind: 'written' }, wrote: true }] });
  const agyUnconfirmedOutcome = await first(agyUnconfirmed, agyRequest);
  const agyWaited = agyUnconfirmed.clock() - (agyUnconfirmed.submits[0] ?? 0);
  check('H63 con Antigravity, su plazo (60 s)',
    agyUnconfirmedOutcome.kind === 'unconfirmed' && agyWaited >= 60_000 && agyWaited <= 60_000 + FIRST_MESSAGE_POLL_MS, show({ agyWaited }));
  const goneAfter = firstWorld({ screens: [[0, S.CODEX_READY]], attempts: [{ result: { kind: 'written' }, wrote: true }], goneAt: 10_000 });
  check('H63 escrita y la pestana se cierra antes de su conversacion: gone',
    (await first(goneAfter)).kind === 'gone' && goneAfter.submits.length === 1);

  // Los demas resultados del camino del cuadro, como los cuenta el socket.
  const mapped = {};
  for (const [kind, wrote] of [['prepare-failed', false], ['nothing', false], ['cli-draft', false], ['refused', true], ['dropped', false], ['failed', true], ['interrupted', true]]) {
    const world = firstWorld({ screens: [[0, S.CODEX_READY]], attempts: [{ result: { kind }, wrote }] });
    mapped[kind] = (await first(world)).kind;
  }
  check('H63 prepare-failed, nothing, cli-draft y refused tal cual; dropped no escribio nada (la nota va al cuadro); failed e interrupted, interrupted',
    JSON.stringify(mapped) ===
      JSON.stringify({ 'prepare-failed': 'prepare-failed', nothing: 'nothing', 'cli-draft': 'cli-draft', refused: 'refused', dropped: 'not-ready', failed: 'interrupted', interrupted: 'interrupted' }),
    show(mapped));

  /*
    El intento: el camino del cuadro de esa CLI, con sus guardas. Una pestana de
    mentira sin conversacion, lanzada hace un minuto, con su pantalla.
  */
  function attemptWorld({ adapter, input, screen, activity = null }) {
    const log = [];
    const pieces = [];
    const queue = new TerminalWriteQueue({ wait: async () => undefined });
    const deps = {
      adapterOf: () => adapter,
      inputOf: () => input,
      launchedAtOf: () => 1_000,
      activityOf: () => activity,
      sessionIdOf: () => '',
      watchScreen: () => ({ lines: () => screen, dispose: () => undefined }),
      noteSubmitted: (_t, submitted) => log.push(`noteSubmitted:${submitted}`),
      conversations: {
        isBlindToApprovals: () => false,
        getWaitingFor: () => null,
        hasOpenToolCall: () => false,
        checkOpenToolCall: async () => false,
        checkWaitingFor: async () => null,
        noteQueued: () => log.push('noteQueued'),
        noteSent: (_t, sent) => log.push(`noteSent:${sent.images}`),
      },
      queuedSubmits: { note: () => log.push('queuedSubmit') },
      enqueue: (terminalId, job, options) => queue.enqueue(terminalId, job, options),
      now: () => 61_000,
      wait: async () => undefined,
    };
    const write = (piece) => {
      pieces.push(piece);
      log.push('piece');
      return true;
    };
    return { deps, log, pieces, write };
  }
  const attempt = (world, fullText, imagePaths) =>
    submitFirstMessage(world.deps, 't63', {
      text: 'la nota',
      imageCount: imagePaths.length,
      write: world.write,
      prepare: async () => ({ fullText, imagePaths }),
    });
  const noteText = '¿Cuántas imágenes ves? ¡Responde solo el número!\nñandú, segunda línea';
  const imagePaths = ['C:\\tmp\\uno.png', 'C:\\tmp\\dos.png'];
  const cliCases = [
    ['Codex', { label: 'Codex', capabilities: CODEX_CAPABILITIES, input: CODEX_INPUT }, CODEX_INPUT, S.CODEX_READY, S.CODEX_TRUST_DIALOG],
    ['Antigravity', { label: 'Antigravity CLI', capabilities: ANTIGRAVITY_BASE_CAPABILITIES, input: ANTIGRAVITY_INPUT }, ANTIGRAVITY_INPUT, S.ANTIGRAVITY_READY, S.ANTIGRAVITY_TRUST_DIALOG],
  ];
  for (const [name, adapter, input, readyScreen, trustScreen] of cliCases) {
    const ok = attemptWorld({ adapter, input, screen: readyScreen });
    const okAttempt = await attempt(ok, noteText, imagePaths);
    const expected = buildSubmissionWrites(noteText, imagePaths, input);
    check(`H63 ${name}: el intento escribe las piezas del cuadro de esa CLI, con sus imagenes`,
      okAttempt.result.kind === 'written' && okAttempt.wrote === true && expected !== null && JSON.stringify(ok.pieces) === JSON.stringify(expected),
      show({ okAttempt, pieces: ok.pieces }));
    check(`H63 ${name}: noteSubmitted con el texto entero antes de la primera pieza, y la burbuja "enviado" con sus 2 imagenes`,
      ok.log[0] === `noteSubmitted:${noteText}` && ok.log[1] === 'piece' && ok.log.includes('noteSent:2'), show(ok.log));

    const trust = attemptWorld({ adapter, input, screen: trustScreen });
    const trustAttempt = await attempt(trust, noteText, imagePaths);
    check(`H63 ${name}: con su dialogo de confianza la guarda frena antes de la primera pieza (wrote false), sin burbuja`,
      trustAttempt.result.kind === 'blocked' && trustAttempt.result.byDialog === true && trustAttempt.wrote === false &&
        trust.pieces.length === 0 && !trust.log.some((entry) => entry.startsWith('noteSent')),
      show({ trustAttempt, log: trust.log }));
  }
  const codexAdapter = cliCases[0][1];
  const updateAttempt = await attempt(attemptWorld({ adapter: codexAdapter, input: CODEX_INPUT, screen: S.CODEX_UPDATE_MENU }), noteText, []);
  check('H63 Codex: con el aviso de version nueva la guarda frena antes de la primera pieza (lo medido de N2b)',
    updateAttempt.result.kind === 'blocked' && updateAttempt.wrote === false, show(updateAttempt));
  const refusal = await attempt(attemptWorld({ adapter: codexAdapter, input: CODEX_INPUT, screen: S.CODEX_READY, activity: 'waiting' }), noteText, []);
  check('H63 Codex esperando una respuesta (actividad waiting): rechazada antes de encolar, sin escribir', refusal.result.kind === 'refusal' && refusal.wrote === false, show(refusal));

  // La respuesta de lo que no se escribio: la web pone la nota en el cuadro de esa pestana.
  const notSent = { type: 'notes.notSent', noteId: 'nota-1', terminalId: 't63' };
  check('H63 notes.notSent viaja entero, y sin nota o sin pestana no se lee',
    JSON.stringify(shared.parseServerMessage(shared.encodeServerMessage(notSent))) === JSON.stringify(notSent) &&
      shared.parseServerMessage(JSON.stringify({ type: 'notes.notSent', terminalId: 't63' })) === null &&
      shared.parseServerMessage(JSON.stringify({ type: 'notes.notSent', noteId: 'nota-1', terminalId: '' })) === null);

  /*
    El cableado del socket, contra el fuente: lo de arriba prueba la entrega, y
    esto que `notes.send` la use con la capacidad y que lo no escrito vuelva
    como `notes.notSent`. La prueba de punta a punta esta en
    docs/herramientas/notas-nuevas.
  */
  const socketSource = (await readFile(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  check('H63 el socket: notes.send toma el camino nuevo por la capacidad, escribe con submitFirstMessage y lo no escrito vuelve como notes.notSent',
    socketSource.includes("const firstMessage = descriptor.kind === 'agent' ? firstMessageSupport(message.terminalId) : null;") &&
      socketSource.includes("adapter.capabilities.readySignal || adapter.capabilities.firstMessageSend !== true) return null;") &&
      socketSource.includes('submitFirstMessage(submitDeps, id, {') &&
      /case 'not-ready':\n\s*case 'has-conversation':\n\s*send\(socket, \{ type: 'notes\.notSent', noteId, terminalId \}\);/.test(socketSource));
}

// ---------------------------------------------------------------------------
// H9. PasteStore.saveText
// ---------------------------------------------------------------------------

{
  const storeRoot = path.join(root, 'pegados-h9');
  const store = new PasteStore(storeRoot);
  const content = '# Continuación\n\nÑandú, café y un emoji 🦤 al final.\n';
  const saved = await store.saveText('terminal-h9', 'continuacion', content);
  const name = path.basename(saved.path);
  check('H9 nombre continuacion-<n>-<8 hex>.md', /^continuacion-\d+-[0-9a-f]{8}\.md$/.test(name), name);
  check('H9 dentro de la subcarpeta de la pestana', path.dirname(saved.path) === path.join(storeRoot, 'terminal-h9'), saved.path);
  const back = await readFile(saved.path);
  check('H9 contenido UTF-8 identico, sin BOM, y bytes contados',
    back.toString('utf8') === content && back[0] !== 0xef && saved.bytes === Buffer.byteLength(content, 'utf8'));
  const second = await store.saveText('terminal-h9', 'continuacion', 'otra');
  check('H9 dos guardados no se pisan', second.path !== saved.path && (await readdir(path.join(storeRoot, 'terminal-h9'))).length === 2);

  const hostile = await store.saveText('../../fuera', 'continuacion', 'x');
  check('H9 un id de pestana hostil no saca el archivo de la carpeta', path.dirname(path.dirname(hostile.path)) === storeRoot, hostile.path);

  const tooBig = await store.saveText('terminal-grande', 'continuacion', 'a'.repeat(MAX_TEXT_BYTES + 1)).catch((error) => error);
  const bigFolder = await stat(path.join(storeRoot, 'terminal-grande')).then(() => true, () => false);
  check(`H9 mas de ${MAX_TEXT_BYTES} bytes: PasteTextError y ningun archivo`,
    tooBig instanceof PasteTextError && !bigFolder && MAX_TEXT_BYTES === HANDOFF_MAX_BYTES + 4 * 1024, show(String(tooBig)));
  check('H9 justo en el tope se guarda', (await store.saveText('terminal-tope', 'continuacion', 'b'.repeat(MAX_TEXT_BYTES))).bytes === MAX_TEXT_BYTES);

  /*
    R29-4: en Linux la temporal es compartida, y el transcript trae la
    conversacion. En Windows %TEMP% es por usuario y los bits no dicen nada.
  */
  if (process.platform !== 'win32') {
    const modeOf = async (file) => (await stat(file)).mode & 0o777;
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
    const image = await store.save('terminal-modos', 'image/png', png);
    check('H9 (R29-4) la carpeta de la pestana 0700; el transcript y la imagen pegada 0600',
      (await modeOf(path.dirname(saved.path))) === 0o700 && (await modeOf(saved.path)) === 0o600 &&
      (await modeOf(path.dirname(image.path))) === 0o700 && (await modeOf(image.path)) === 0o600,
      show([await modeOf(path.dirname(saved.path)), await modeOf(saved.path), await modeOf(image.path)]));
  } else {
    console.log('--    H9 (R29-4) permisos 0700 y 0600: solo fuera de Windows');
  }

  await store.clearTerminal('terminal-h9');
  const cleared = await stat(path.join(storeRoot, 'terminal-h9')).then(() => false, () => true);
  check('H9 clearTerminal lo borra', cleared);
}

// ---------------------------------------------------------------------------
// H10. La web
// ---------------------------------------------------------------------------

{
  const ui = await import('../../web/src/agent-ui.ts');
  const info = (id, label, available, capabilities = shared.NO_CAPABILITIES) => ({
    id, label, command: id, available, version: available ? '1.0' : null, installUrl: 'https://example.com',
    missingMessage: available ? null : 'falta', capabilities, environmentNotice: null, statusLine: null,
  });
  const onlyClaude = [info('claude-code', 'Claude Code', true), info('codex', 'Codex', false), info('opencode', 'OpenCode', false), info('antigravity', 'Antigravity CLI', false)];
  const all = [info('claude-code', 'Claude Code', true), info('codex', 'Codex', true), info('opencode', 'OpenCode', true), info('antigravity', 'Antigravity CLI', true)];
  const ids = (list) => list.map((agent) => agent.id).join(',');

  check('H10 continueTargets con solo Claude Code disponible: [] (D21)',
    ui.continueTargets(onlyClaude, 'claude-code').length === 0 && ui.continueTargets(onlyClaude, 'codex').length === 0 &&
    ui.continueTargets(onlyClaude, 'gemini-cli').length === 0);
  check('H10 con las cuatro y fuente OpenCode: Claude Code, Codex y Antigravity CLI, en orden de registro (decision 1)',
    ids(ui.continueTargets(all, 'opencode')) === 'claude-code,codex,antigravity', ids(ui.continueTargets(all, 'opencode')));
  check('H10 una no instalada no se ofrece',
    ids(ui.continueTargets([all[0], all[1], info('opencode', 'OpenCode', false)], 'claude-code')) === 'codex');
  check('H10 fuente importada: todas las instaladas; parcial o sin fuente: []',
    ids(ui.continueTargets(all, 'gemini-cli')) === 'claude-code,codex,opencode,antigravity' &&
    ui.continueTargets(all, 'antigravity-ide', true).length === 0 && ui.continueTargets(all, null).length === 0);
  check('H10 antes del hello (sin CLIs) no se ofrece nada', ui.continueTargets([], 'claude-code').length === 0);
  check('H10 la de una rama quitada ofrece tambien la de origen, aunque sea la unica instalada (23-10-2026)',
    ids(ui.continueTargets(onlyClaude, 'claude-code', false, true)) === 'claude-code' &&
    ids(ui.continueTargets(onlyClaude, 'codex', false, true)) === 'claude-code' &&
    ids(ui.continueTargets(all, 'opencode', false, true)) === 'claude-code,codex,opencode,antigravity' &&
    ui.continueTargets(all, 'claude-code', true, true).length === 0 && ui.continueTargets([], 'claude-code', false, true).length === 0,
    ids(ui.continueTargets(onlyClaude, 'claude-code', false, true)));

  // Hito 56: la fila que no se retoma con un clic se continua en una sesion nueva, tambien con su misma CLI.
  const nativeRow = { storage: 'native', worktree: null };
  const goneBranch = { branch: 'feat/x', exists: false, reopenable: false };
  check('H10r (56) una nativa en su carpeta se reanuda desde su fila: no ofrece su misma CLI y titula como siempre',
    ui.rowContinuation(nativeRow).sameCliToo === false && ui.rowContinuation(nativeRow).title === ui.continueButtonTitle() &&
    ui.rowContinuation({ ...nativeRow, worktree: { ...goneBranch, exists: true } }).sameCliToo === false);
  check('H10r (56) la de una rama quitada, la de un proyecto movido y la que solo queda en la copia ofrecen su misma CLI',
    ui.rowContinuation({ ...nativeRow, worktree: goneBranch }).sameCliToo === true &&
    ui.rowContinuation({ ...nativeRow, relocated: true }).sameCliToo === true &&
    ui.rowContinuation({ ...nativeRow, storage: 'vault' }).sameCliToo === true);
  check('H10r (56) y cada una titula su ↪ con lo que hace: la carpeta principal, la carpeta nueva o una sesion nueva',
    ui.rowContinuation({ ...nativeRow, worktree: goneBranch }).title === 'Continuar esta conversación en la carpeta principal' &&
    ui.rowContinuation({ ...nativeRow, relocated: true }).title === 'Continuar esta conversación en la carpeta nueva del proyecto' &&
    ui.rowContinuation({ ...nativeRow, storage: 'vault' }).title === 'Continuar esta conversación en una sesión nueva' &&
    ui.rowContinuation({ ...nativeRow, relocated: true, worktree: goneBranch }).title === 'Continuar esta conversación en la carpeta nueva del proyecto',
    ui.rowContinuation({ ...nativeRow, relocated: true, worktree: goneBranch }).title);
  check('H10r (56) con una sola CLI instalada, la fila movida o de la copia ofrece esa CLI y la nativa no',
    ids(ui.continueTargets(onlyClaude, 'claude-code', false, ui.rowContinuation({ ...nativeRow, relocated: true }).sameCliToo)) === 'claude-code' &&
    ids(ui.continueTargets(onlyClaude, 'claude-code', false, ui.rowContinuation({ ...nativeRow, storage: 'vault' }).sameCliToo)) === 'claude-code' &&
    ui.continueTargets(onlyClaude, 'claude-code', false, ui.rowContinuation(nativeRow).sameCliToo).length === 0);
  check('H10r (56) con la carpeta del proyecto ausente el ↪ se apaga y dice que hay que ubicarla; con carpeta, o sin ninguna, no',
    ui.rowContinueBlockedReason({ cwd: 'D:\\Viejo', cwdExists: false }) === 'Ubica primero la carpeta del proyecto para continuar aquí' &&
    ui.rowContinueBlockedReason({ cwd: 'D:\\Nuevo', cwdExists: true }) === null && ui.rowContinueBlockedReason({ cwd: '', cwdExists: false }) === null,
    String(ui.rowContinueBlockedReason({ cwd: 'D:\\Viejo', cwdExists: false })));

  // Hito 62: en la fila de una rama quitada que creó la app, la misma CLI la retoma entera y las demás con un resumen.
  const movable = { ...shared.NO_CAPABILITIES, moveToWorktree: true };
  const withMove = [info('claude-code', 'Claude Code', true, movable), info('codex', 'Codex', true, movable), info('pi', 'Pi', true)];
  const ours = { agent: 'claude-code', storage: 'native', relocated: false, worktree: { ...goneBranch, returnable: true } };
  const noteOf = ui.continueNoteOf(ours, withMove);
  check('H10 (62) el ↪ de una rama quitada que creó la app: su misma CLI, la conversación entera; las demás, un resumen',
    noteOf !== null && noteOf('claude-code') === 'la conversación entera' && noteOf('codex') === 'un resumen' && noteOf('pi') === 'un resumen',
    String(noteOf?.('claude-code')));
  check('H10 (62) sin nota en las demás filas: una rama que sigue, que no creó la app acá, una copia, un proyecto movido o una CLI que no sabe pasarla',
    ui.continueNoteOf({ ...ours, worktree: { ...ours.worktree, exists: true } }, withMove) === null &&
      ui.continueNoteOf({ ...ours, worktree: { ...goneBranch, returnable: false } }, withMove) === null &&
      ui.continueNoteOf({ ...ours, storage: 'vault' }, withMove) === null && ui.continueNoteOf({ ...ours, relocated: true }, withMove) === null &&
      ui.continueNoteOf({ ...ours, agent: 'pi' }, withMove) === null && ui.continueNoteOf({ ...ours, worktree: null }, withMove) === null &&
      ui.continueNoteOf(ours, []) === null);
  const sidebarSource = await readFile(new URL('../../web/src/Sidebar.tsx', import.meta.url), 'utf8');
  check('H10 (62) la barra le pasa la nota al ↪ de cada fila, y el menú la muestra al lado de cada CLI',
    sidebarSource.includes('noteOf={continueNoteOf(session, agents)}') &&
      (await readFile(new URL('../../web/src/AgentMenu.tsx', import.meta.url), 'utf8')).includes('{noteOf !== null && <span className="agent-menu-note">{noteOf(agent.id)}</span>}'));

  /*
    Hito 63 (§6.6.1): la nota sale tambien con una CLI que no avisa cuando esta
    lista pero cuya pantalla se sabe leer (`firstMessageSend`): Codex y
    Antigravity, con su status line o sin ella. OpenCode y Pi, todavia no.
  */
  const sendable = {
    'claude-code': ui.controlsFor(CLAUDE_CODE_CAPABILITIES).noteSendable,
    codex: ui.controlsFor(CODEX_CAPABILITIES).noteSendable,
    opencode: ui.controlsFor(OPENCODE_CAPABILITIES).noteSendable,
    antigravity: ui.controlsFor(ANTIGRAVITY_STATUS_LINE_CAPABILITIES).noteSendable,
    'antigravity sin status line': ui.controlsFor(ANTIGRAVITY_BASE_CAPABILITIES).noteSendable,
    pi: ui.controlsFor(PI_BASE_CAPABILITIES).noteSendable,
  };
  check('H10 (63) noteSendable: Claude Code por su senal; Codex y Antigravity por su pantalla; OpenCode y Pi no',
    JSON.stringify(sendable) ===
      JSON.stringify({ 'claude-code': true, codex: true, opencode: false, antigravity: true, 'antigravity sin status line': true, pi: false }),
    JSON.stringify(sendable));
  const whenScreenReady = {
    'claude-code': ui.controlsFor(CLAUDE_CODE_CAPABILITIES).noteSendsWhenScreenReady,
    codex: ui.controlsFor(CODEX_CAPABILITIES).noteSendsWhenScreenReady,
    antigravity: ui.controlsFor(ANTIGRAVITY_BASE_CAPABILITIES).noteSendsWhenScreenReady,
  };
  check('H10 (63) el titulo que pide contestar en la solapa CLI: Codex y Antigravity, no Claude Code',
    JSON.stringify(whenScreenReady) === JSON.stringify({ 'claude-code': false, codex: true, antigravity: true }), JSON.stringify(whenScreenReady));

  check('H10 (B6) waitingBarText con permission prompt: el texto de hoy, palabra por palabra, con tarjetas o sin',
    ui.waitingBarText('permission prompt') === 'La CLI está esperando que autorices una herramienta.' &&
    ui.waitingBarText('permission prompt', true) === 'La CLI está esperando que autorices una herramienta.');
  check('H10 (B6) el resto: el texto de hoy, con tarjetas o sin',
    ['dialog open', 'input needed', 'worker request', ''].every((label) =>
      ui.waitingBarText(label) === 'La CLI está esperando una respuesta tuya.' && ui.waitingBarText(label, true) === 'La CLI está esperando una respuesta tuya.'));
  check('H10 (B6) una pregunta con tarjetas se contesta en el hilo; sin tarjetas, el texto de siempre',
    ui.waitingBarText('question', true) === 'El agente te hizo una pregunta: respóndela en el hilo.' &&
    ui.waitingBarText('question', false) === 'La CLI está esperando una respuesta tuya.');

  check('H10 el aviso: CLI, N de M turnos y lo que se pierde',
    ui.handoffNoticeText('OpenCode', 20, 57, false) ===
      'Continuación de OpenCode: el agente arranca de un transcript de los últimos 20 de 57 turnos, no del contexto que tenía. Los resultados de herramientas van recortados y las imágenes no viajan.',
    ui.handoffNoticeText('OpenCode', 20, 57, false));
  check('H10 el aviso con una lectura cortada dice "de más de M", y con todos no dice "últimos"',
    ui.handoffNoticeText('Codex', 20, 57, true).includes('de los últimos 20 de más de 57 turnos') &&
    ui.handoffNoticeText('Codex', 3, 3, false).includes('de los 3 turnos,') && ui.handoffNoticeText('Codex', 1, 1, false).includes('del único turno'));
  check('H10 prellenar: el texto solo con el cuadro vacio; si no, antes y con una linea en blanco',
    ui.mergePrefill('', 'Continuá.') === 'Continuá.' && ui.mergePrefill('  \n', 'Continuá.') === 'Continuá.' &&
    ui.mergePrefill('lo mio', 'Continuá.') === 'Continuá.\n\nlo mio');
  check('H10 un texto que deja donde seguir escribiendo lo conserva con el cuadro vacio, y con algo escrito no suma lineas en blanco',
    ui.mergePrefill('', 'Dónde estás.\n\n') === 'Dónde estás.\n\n' && ui.mergePrefill('lo mio', 'Dónde estás.\n\n') === 'Dónde estás.\n\nlo mio',
    JSON.stringify(ui.mergePrefill('lo mio', 'Dónde estás.\n\n')));
  // 26-12-2026: al quitar una rama llegan dos, el aviso de que volvió a la carpeta principal y el pedido de borrar su copia.
  check('H10 lo que llega a un cuadro que espera que se siga debajo va debajo: dos seguidos quedan en el orden en que llegaron',
    ui.mergePrefill('Dónde estás.\n\n', 'Haz esto.') === 'Dónde estás.\n\nHaz esto.' &&
      ui.mergePrefill('Pasaste a la rama.\n\n', 'Volviste.\n\n') === 'Pasaste a la rama.\n\nVolviste.\n\n' &&
      ui.mergePrefill('lo mio\n', 'Haz esto.') === 'Haz esto.\n\nlo mio\n',
    JSON.stringify([ui.mergePrefill('Dónde estás.\n\n', 'Haz esto.'), ui.mergePrefill('lo mio\n', 'Haz esto.')]));
  check('H10 el medidor apaga el boton mientras la sesion se descubre o si no hay sesion',
    ui.continueBlockedReason('abc', true, true) !== null && ui.continueBlockedReason('', false, true) !== null && ui.continueBlockedReason('abc', false, true) === null);
  // R29-5: Claude Code tiene id desde el lanzamiento, pero sin mensajes no hay nada en el historial que continuar.
  check('H10 (R29-5) con id y sin mensajes en el hilo, el boton se apaga y dice por que',
    ui.continueBlockedReason('abc', false, false) === 'Esta conversación todavía no tiene mensajes que continuar.',
    String(ui.continueBlockedReason('abc', false, false)));

  /*
    Medido en la prueba en vivo: con texto largo en el filtro de la barra, el clic
    en `↪` le saca el foco al campo, Chrome devuelve su scroll a cero y ese scroll
    cerraba el menu recien abierto. Nodos de mentira: solo `contains`.
  */
  const node = (name, children = []) => ({ name, contains: (other) => other === node.all[name] || children.some((c) => node.all[c]?.contains(other)) });
  node.all = {};
  for (const [name, children] of [['anchor', []], ['menuItem', []], ['filter', []], ['list', ['anchor']], ['menu', ['menuItem']], ['document', ['list', 'filter', 'menu']]]) {
    node.all[name] = node(name, children);
  }
  const { anchor, menu, menuItem, filter, list, document } = node.all;
  check('H10 el scroll de un campo de texto que pierde el foco no cierra el menu de ↪',
    ui.scrollClosesMenu(filter, anchor, menu) === false);
  check('H10 el scroll de la lista que contiene el boton, o del documento, si lo cierra',
    ui.scrollClosesMenu(list, anchor, menu) === true && ui.scrollClosesMenu(document, anchor, menu) === true);
  check('H10 el scroll dentro del propio menu no lo cierra; un destino sin contains, si',
    ui.scrollClosesMenu(menuItem, anchor, menu) === false && ui.scrollClosesMenu(null, anchor, menu) === true && ui.scrollClosesMenu({}, anchor, null) === true);
  const menuSource = await readFile(new URL('../../web/src/AgentMenu.tsx', import.meta.url), 'utf8');
  check('H10 AgentMenu decide el cierre por scroll con scrollClosesMenu',
    /onScroll[\s\S]{0,200}scrollClosesMenu\(event\.target, anchor, menuRef\.current\)/.test(menuSource));
}

// H11 (Hito 69): continuedFrom en el protocolo, readPriorEvents con paginación y session.openReadOnly.
{
  const { parseClientMessage, parseServerMessage, parseTerminalDescriptor } = await import('@agent-workbench/shared');
  const { readPriorEvents } = await import('../src/handoff/handoff.js');
  const { persistableTabs, serializeState } = await import('../src/workspace-store.js');

  const priorReq = parseClientMessage(JSON.stringify({ type: 'conversation.prior', terminalId: 't1', limit: 50 }));
  check('H11 conversation.prior sin beforeEventId se parsea',
    priorReq?.type === 'conversation.prior' && priorReq.limit === 50 && priorReq.beforeEventId === undefined);
  const priorPageReq = parseClientMessage(JSON.stringify({ type: 'conversation.prior', terminalId: 't1', beforeEventId: 'e3', limit: 20 }));
  check('H11 conversation.prior con beforeEventId se parsea',
    priorPageReq?.type === 'conversation.prior' && priorPageReq.beforeEventId === 'e3' && priorPageReq.limit === 20);
  const roReq = parseClientMessage(JSON.stringify({ type: 'session.openReadOnly', requestId: 'r1', agent: 'antigravity', sessionId: 's1', label: 'Rama' }));
  check('H11 session.openReadOnly se parsea sin ruta',
    roReq?.type === 'session.openReadOnly' && roReq.agent === 'antigravity' && roReq.sessionId === 's1');
  const priorRes = parseServerMessage(JSON.stringify({ type: 'conversation.prior', terminalId: 't1', events: [], hasMore: true, prepend: true }));
  check('H11 respuesta conversation.prior se parsea',
    priorRes?.type === 'conversation.prior' && priorRes.hasMore === true && priorRes.prepend === true);

  const desc = parseTerminalDescriptor({
    terminalId: 't2', kind: 'agent', agent: 'antigravity', cwd: 'D:\\repo', sessionId: 's2', label: 'Nueva',
    resumed: false, createdAt: 1, alive: true, exitCode: null, sleeping: false, launchedAt: 1, worktree: null, review: false,
    continuedFrom: { agent: 'antigravity', sessionId: 's1', title: 'Anterior', branch: '145/rama' },
  });
  check('H11 TerminalDescriptor conserva continuedFrom',
    desc?.continuedFrom?.agent === 'antigravity' && desc.continuedFrom.sessionId === 's1' && desc.continuedFrom.branch === '145/rama');
  const roDesc = parseTerminalDescriptor({
    terminalId: 't3', kind: 'agent', agent: 'antigravity', cwd: 'D:\\repo.worktrees\\145', sessionId: 's1', label: 'Vieja',
    resumed: true, createdAt: 1, alive: false, exitCode: null, sleeping: false, launchedAt: null, worktree: null, review: false,
    readOnly: true,
  });
  check('H11 TerminalDescriptor conserva readOnly', roDesc?.readOnly === true);
  const saved = persistableTabs([desc, roDesc]);
  check('H11 workspace-store persiste continuedFrom y excluye pestañas readOnly',
    saved.length === 1 && saved[0]?.continuedFrom?.sessionId === 's1' && JSON.stringify(serializeState({ tabs: saved, foreignTabs: [] })).includes('145/rama'));

  const makeEv = (n) => ({ eventId: `e${n}`, role: 'user', timestamp: n * 1000, parts: [{ kind: 'text', text: `msg ${n}` }] });
  const priorDeps = {
    agents: { get: () => null },
    index: { find: () => ({ agent: 'antigravity', sessionId: 's1', cwd: 'D:\\repo', title: 'Anterior', titleSource: 'custom', updatedAt: 1, archived: false, storage: 'vault', partial: false, worktree: null }) },
    archive: { events: async () => ({ events: [1, 2, 3, 4, 5].map(makeEv), complete: true, partial: false }) },
  };
  const tail = await readPriorEvents(priorDeps, 'antigravity', 's1', undefined, 2);
  check('H11 readPriorEvents sin cursor devuelve los últimos N eventos con hasMore',
    tail.events.map((e) => e.eventId).join(',') === 'e4,e5' && tail.hasMore === true && tail.prepend === false);
  const older = await readPriorEvents(priorDeps, 'antigravity', 's1', 'e4', 2);
  check('H11 readPriorEvents con beforeEventId pagina hacia atrás',
    older.events.map((e) => e.eventId).join(',') === 'e2,e3' && older.hasMore === true && older.prepend === true);
  const first = await readPriorEvents(priorDeps, 'antigravity', 's1', 'e2', 2);
  check('H11 readPriorEvents al principio devuelve hasMore false',
    first.events.map((e) => e.eventId).join(',') === 'e1' && first.hasMore === false && first.prepend === true);
}

// H12 (Hito 70): continuar a una rama aparte nueva (toBranch) para CLIs sin mudanza nativa.
{
  const { planTranscript, buildContinuationMessage } = await import('../src/handoff/transcript.js');
  const { continueSession } = await import('../src/handoff/handoff.js');
  const makeEv = (id, role, text) => ({ eventId: id, role, timestamp: 1000, parts: [{ kind: 'text', text }] });
  const planned = planTranscript({
    header: {
      sourceLabel: 'Antigravity',
      agent: 'antigravity',
      cwd: 'D:\\repo',
      title: 'Medicion inicial',
      sessionId: 'agy-1',
      lastAt: 1000,
      partial: false,
      movedToBranch: { cwd: 'D:\\repo.worktrees\\feat-x', branch: 'feat-x', mainRoot: 'D:\\repo' },
    },
    events: [makeEv('e1', 'user', 'mide la latencia'), makeEv('e2', 'assistant', 'tardo 12 ms')],
  });
  check('H12 la cabecera del transcript dice a que rama y carpeta paso, y cual es la principal',
    planned.ok &&
      planned.markdown.includes('Moved to a separate checkout of branch `feat-x` at `D:\\repo.worktrees\\feat-x` (main folder: `D:\\repo`).'),
    planned.ok ? planned.markdown.slice(0, 400) : 'fail');

  const sameMsg = buildContinuationMessage({
    sourceLabel: 'Antigravity',
    includedTurns: 1,
    reference: '"C:\\t\\continuacion.md"',
    lastRequest: 'mide la latencia',
    sameCli: true,
  });
  check('H12 con la misma CLI el mensaje no dice another assistant ni Changing CLI',
    sameMsg.startsWith('This continues an earlier conversation (Antigravity) in a new session.\n') &&
      sameMsg.includes('Continuing in a new session does not approve a pending plan') &&
      !sameMsg.includes('another assistant') && !sameMsg.includes('Changing CLI'),
    sameMsg.slice(0, 260));

  let prepareCalls = 0;
  const opened = [];
  const savedTexts = [];
  const makeDeps = (events) => ({
    registry: {
      open: async (opts) => {
        opened.push(opts);
        return {
          terminalId: 't-new', kind: 'agent', agent: opts.agent, cwd: opts.cwd, sessionId: '', label: opts.label,
          resumed: false, createdAt: 2, alive: true, exitCode: null, sleeping: false, launchedAt: 2, worktree: null, review: false,
          continuedFrom: opts.continuedFrom ?? null,
        };
      },
    },
    closeTab: () => {},
    agents: {
      get: (id) => (id === 'antigravity' ? {
        adapter: { label: 'Antigravity', capabilities: { ...shared.NO_CAPABILITIES }, input: { transcriptReference: 'quoted-path' }, history: null },
        location: { file: 'agy', prefixArgs: [], version: '1.6.5' },
      } : null),
    },
    index: {
      find: () => ({
        agent: 'antigravity', sessionId: 'agy-1', cwd: 'D:\\repo', title: 'Medicion inicial', titleSource: 'custom',
        updatedAt: 1000, archived: false, storage: 'native', partial: false, worktree: null,
      }),
    },
    pasteStore: {
      saveText: async (_id, _name, content) => {
        savedTexts.push(content);
        return { path: 'C:\\tmp\\continuacion.md' };
      },
    },
    archive: { events: async () => ({ events, complete: true, partial: false }) },
    branchText: async () => 'NO DEBERIA DUPLICARSE\n\n',
  });

  // Sin turnos legibles: falla antes de llamar prepare (no crea el worktree).
  const emptyOutcome = await continueSession(makeDeps([]), {
    agent: 'antigravity',
    sessionId: 'agy-1',
    target: 'antigravity',
    toBranch: {
      folder: 'D:\\repo.worktrees\\feat-x',
      branch: 'feat-x',
      mainRoot: 'D:\\repo',
      prepare: async () => {
        prepareCalls += 1;
        return { cwd: 'D:\\repo.worktrees\\feat-x', movedText: 'MOVED\n\n' };
      },
    },
  });
  check('H12 sin turnos falla antes de crear la rama (prepare no corre y no abre pestana)',
    !emptyOutcome.ok && prepareCalls === 0 && opened.length === 0, JSON.stringify({ emptyOutcome, prepareCalls, opened: opened.length }));

  // Con turnos: crea la rama, abre en su carpeta con continuedFrom, y pone movedText despues del transcript sin duplicar branchText.
  const okOutcome = await continueSession(makeDeps([makeEv('e1', 'user', 'mide la latencia'), makeEv('e2', 'assistant', 'tardo 12 ms')]), {
    agent: 'antigravity',
    sessionId: 'agy-1',
    target: 'antigravity',
    label: 'Medicion inicial',
    toBranch: {
      folder: 'D:\\repo.worktrees\\feat-x',
      branch: 'feat-x',
      mainRoot: 'D:\\repo',
      prepare: async () => {
        prepareCalls += 1;
        return { cwd: 'D:\\repo.worktrees\\feat-x', movedText: 'You were moved to this branch folder from `D:\\repo`\n\n' };
      },
    },
  });
  const transcriptAt = okOutcome.ok ? okOutcome.message.indexOf('"C:\\tmp\\continuacion.md"') : -1;
  const movedAt = okOutcome.ok ? okOutcome.message.indexOf('You were moved to this branch folder') : -1;
  check('H12 con turnos crea la rama, abre con continuedFrom, lee transcript antes del pedido de mudanza y no duplica branchText',
    okOutcome.ok && !('returned' in okOutcome) && prepareCalls === 1 &&
      opened[0]?.cwd === 'D:\\repo.worktrees\\feat-x' &&
      opened[0]?.continuedFrom?.sessionId === 'agy-1' &&
      opened[0]?.autoTrust === true &&
      transcriptAt > 0 && movedAt > transcriptAt &&
      !okOutcome.message.includes('NO DEBERIA DUPLICARSE') &&
      savedTexts[0]?.includes('Moved to a separate checkout of branch `feat-x`'),
    okOutcome.ok ? `${transcriptAt}/${movedAt}` : JSON.stringify(okOutcome));

  // Hito 69 (fix 30-12-2026): con linkOf todavia en exists: true (cache sin refrescar),
  // fromRemovedBranch igual deja continuar con la misma CLI en la carpeta de destino.
  const staleDeps = makeDeps([makeEv('e1', 'user', 'hola'), makeEv('e2', 'assistant', 'ok')]);
  staleDeps.index = {
    find: () => ({
      agent: 'antigravity', sessionId: 'agy-1', cwd: 'D:\\repo.worktrees\\160-feat', title: 'Task 160', titleSource: 'custom',
      updatedAt: 1000, archived: false, storage: 'native', partial: false, worktree: null,
    }),
    linkOf: () => ({ mainCwd: 'D:\\repo', worktree: { branch: '160/feat', exists: true, reopenable: false, returnable: false } }),
  };
  const staleWithout = await continueSession(staleDeps, { agent: 'antigravity', sessionId: 'agy-1', target: 'antigravity' });
  const staleOpened = [];
  staleDeps.registry.open = async (opts) => {
    staleOpened.push(opts);
    return {
      terminalId: 't-main', kind: 'agent', agent: opts.agent, cwd: opts.cwd, sessionId: '', label: opts.label,
      resumed: false, createdAt: 2, alive: true, exitCode: null, sleeping: false, launchedAt: 2, worktree: null, review: false,
      continuedFrom: opts.continuedFrom ?? null,
    };
  };
  const staleWith = await continueSession(staleDeps, {
    agent: 'antigravity',
    sessionId: 'agy-1',
    target: 'antigravity',
    fromRemovedBranch: { cwd: 'D:\\repo', branch: '160/feat' },
  });
  check('H12 fromRemovedBranch continua en la principal aunque index.linkOf siga diciendo exists: true',
    !staleWithout.ok && staleWithout.text.key === 'continueSameCli' &&
      staleWith.ok && !('returned' in staleWith) &&
      staleOpened[0]?.cwd === 'D:\\repo' &&
      staleOpened[0]?.continuedFrom?.branch === '160/feat' &&
      staleOpened[0]?.autoTrust === undefined,
    JSON.stringify({ staleWithout: staleWithout.ok ? 'ok' : staleWithout.text.key, staleWith: staleWith.ok, opened: staleOpened[0] }));
}

await rm(root, { recursive: true, force: true });
console.log(failures === 0 ? '\nTODO OK' : `\n${failures} FALLO(S)`);
process.exit(failures === 0 ? 0 : 1);
