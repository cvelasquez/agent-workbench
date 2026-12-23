/**
 * Chequeo del adaptador de Codex y de lo que el hito 25 saco del de Claude Code
 * para compartirlo.
 *
 *   npx tsx scripts/check-codex-adapter.mjs
 *
 * Por ahora cubre:
 *
 *  - A: el seguidor generico por offset (`agents/jsonl-follower.ts`): lineas
 *    partidas, numero de linea, archivo que encoge, tope y paginado. Es la
 *    pieza que el seguidor de Claude Code y el de Codex comparten, y un cambio
 *    silencioso ahi cambia los ids de conversaciones ya entregadas.
 *  - B: el envio por piezas (`buildSubmissionWrites`), con Claude Code byte por
 *    byte igual que antes, los literales nuevos de `shared` y lo que la web
 *    deriva de ellos sin JSX.
 *  - M5: la fila de escrituras por terminal (`terminal-write-queue.ts`): orden,
 *    separacion entre piezas, interrupcion y la guarda antes de cada pieza.
 *  - C: el adaptador de Codex sin registrar: rutas, mapeo del rollout, medidor,
 *    seguidor, busqueda del archivo, escaneo, descubrimiento y llamadas
 *    abiertas.
 *  - D: lo generico que el hito 24 difirio: donde cae una pestana nueva, el
 *    libro de actividad, `workspace.json` con pestanas de otras CLIs, sesiones
 *    archivadas, el hub que cambia de sesion, el indice con un escaneo null y
 *    el gancho posterior al lanzamiento.
 *  - E4: el watcher con una raiz de historial que todavia no existe.
 *  - E1–E3: el adaptador de Codex registrado: capacidades, lanzamiento, entorno,
 *    gancho de descubrimiento, carpetas protegidas y el registro de la app.
 *  - A6: el arranque y el cartel de la web cuentan CLIs disponibles, no
 *    registradas: con Claude Code sola no cambia nada.
 *  - M7: la demo no ve ninguna CLI de verdad (`scripts/demo/isolation.mjs`).
 *  - W: la web con dos CLIs, sin JSX: tandas de herramientas de Codex, con que
 *    CLI abre el `+` (boton partido), el menu, las insignias, la espera de la
 *    sesion, y la llamada abierta (A1) de punta a punta: protocolo y hub.
 *
 * El registro de terminales y el socket no se importan (cargan `node-pty`): lo
 * que deciden esta sacado a modulos puros, y eso es lo que se prueba.
 *
 * Trabaja con `HOME`, `USERPROFILE`, `APPDATA`, `XDG_CONFIG_HOME` y `CODEX_HOME`
 * apuntando a una carpeta temporal propia, fijadas **antes** de importar nada:
 * nunca lee ni escribe el `~/.claude` ni el `~/.codex` de verdad. No importa
 * nada que cargue `node-pty`.
 */

import { appendFile, mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setLocale } from '../../web/src/i18n/index.ts';
import { serverTextMessage as es } from '../../web/src/i18n/server-text.ts';

// Los textos de la interfaz salen de `t()` (§6.23): este chequeo los compara
// con el español de siempre, así que lo fija antes de la primera comparación.
await setLocale('es');

const root = await mkdtemp(path.join(os.tmpdir(), 'aw-codex-'));
const home = path.join(root, 'home');
const codexHome = path.join(root, 'codex');
await mkdir(home, { recursive: true });
await mkdir(path.join(codexHome, 'sessions'), { recursive: true });
process.env['HOME'] = home;
process.env['USERPROFILE'] = home;
process.env['APPDATA'] = path.join(root, 'appdata');
process.env['XDG_CONFIG_HOME'] = path.join(root, 'xdg');
process.env['CODEX_HOME'] = codexHome;
// El registro de la app tambien trae el adaptador de OpenCode (hito 26): sus carpetas, adentro.
process.env['XDG_DATA_HOME'] = path.join(root, 'xdg-data');
process.env['XDG_CACHE_HOME'] = path.join(root, 'xdg-cache');
process.env['XDG_STATE_HOME'] = path.join(root, 'xdg-state');
delete process.env['OPENCODE_DB'];
delete process.env['OPENCODE_MODELS_PATH'];
delete process.env['OPENCODE_MODELS_URL'];

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures++;
};

const work = path.join(root, 'work');
await mkdir(work, { recursive: true });
const line = (o) => JSON.stringify(o) + '\n';

// ---------------------------------------------------------------------------
// A. JsonlFollower (paso 1: D2)
// ---------------------------------------------------------------------------

const { JsonlFollower } = await import('../src/agents/jsonl-follower.ts');

/**
 * Sink de prueba: anota que lineas le llegaron y cuantas veces se reinicio.
 * Un registro `{ skip: true }` no genera evento; el resto, uno de texto con el
 * `id` del registro o `line-<n>`.
 */
class RecordingSink {
  lines = [];
  resets = 0;
  consume(record, lineNumber) {
    this.lines.push(lineNumber);
    if (record.skip === true) return null;
    return {
      eventId: typeof record.id === 'string' ? record.id : `line-${lineNumber}`,
      role: 'user',
      at: 0,
      parts: [{ kind: 'text', text: typeof record.text === 'string' ? record.text : '', truncated: false }],
      model: null,
      usage: null,
      effort: null,
      durationMs: null,
      queued: false,
    };
  }
  reset() {
    this.resets += 1;
  }
}

const ids = (events) => events.map((event) => event.eventId).join(',');

// A1. Sin archivo, o sin ruta todavia.
{
  const missing = new JsonlFollower(path.join(work, 'no-existe.jsonl'), new RecordingSink());
  const r = await missing.poll();
  check('A1 archivo inexistente -> waiting, sin reset ni eventos',
    missing.getState() === 'waiting' && r.reset === false && r.added.length === 0);

  const sink = new RecordingSink();
  const pathless = new JsonlFollower(null, sink);
  const r2 = await pathless.poll();
  check('A1 filePath null -> waiting, sin reset ni eventos, sin llamar al sink',
    pathless.filePath === null && pathless.getState() === 'waiting' &&
    r2.reset === false && r2.added.length === 0 && sink.lines.length === 0);

  let threw = false;
  try {
    missing.setPath(path.join(work, 'otra.jsonl'));
  } catch {
    threw = true;
  }
  check('A1 setPath con una ruta ya fijada lanza', threw);

  const late = path.join(work, 'tardia.jsonl');
  await writeFile(late, line({ id: 'x1', text: 'hola' }));
  pathless.setPath(late);
  const r3 = await pathless.poll();
  check('A1 setPath sobre null fija la ruta y la siguiente lectura la sigue',
    pathless.filePath === late && pathless.getState() === 'live' && ids(r3.added) === 'x1');
}

// A2. Una linea partida en tres escrituras, cortando una ñ y un emoji al medio.
{
  const file = path.join(work, 'partida.jsonl');
  await writeFile(file, '');
  const follower = new JsonlFollower(file, new RecordingSink());
  await follower.poll();

  const bytes = Buffer.from(line({ id: 'u1', text: 'ñandú 🐍 fin' }), 'utf8');
  const enye = bytes.indexOf(Buffer.from('ñ', 'utf8'));
  const snake = bytes.indexOf(Buffer.from('🐍', 'utf8'));
  const pieces = [bytes.subarray(0, enye + 1), bytes.subarray(enye + 1, snake + 2), bytes.subarray(snake + 2)];
  const counts = [];
  let last = null;
  for (const piece of pieces) {
    await appendFile(file, piece);
    last = await follower.poll();
    counts.push(last.added.length);
  }
  const text = last.added[0]?.parts[0]?.text;
  check('A2 corte a mitad de ñ y de emoji -> nada hasta completar la linea, despues un evento',
    counts.join(',') === '0,0,1', counts.join(','));
  check('A2 el texto llega intacto', text === 'ñandú 🐍 fin', JSON.stringify(text));
}

// A3. El numero de linea cuenta vacias e invalidas.
{
  const file = path.join(work, 'numeros.jsonl');
  await writeFile(
    file,
    line({ text: 'uno' }) + '   \n' + line({ text: 'tres' }) + '{"esto no es json\n' + line({ text: 'cinco' }),
  );
  const sink = new RecordingSink();
  const follower = new JsonlFollower(file, sink);
  const r = await follower.poll();
  check('A3 el sink recibe las lineas 1, 3 y 5 (la vacia y la invalida cuentan y no le llegan)',
    sink.lines.join(',') === '1,3,5', sink.lines.join(','));
  check('A3 los ids de respaldo siguen ese numero', ids(r.added) === 'line-1,line-3,line-5', ids(r.added));

  const skipSink = new RecordingSink();
  const skipFile = path.join(work, 'nulos.jsonl');
  await writeFile(skipFile, line({ id: 'a' }) + line({ skip: true }) + line({ id: 'b' }));
  const skipping = new JsonlFollower(skipFile, skipSink);
  const r2 = await skipping.poll();
  check('A3 un null del sink no se guarda como evento',
    ids(r2.added) === 'a,b' && skipping.eventCount() === 2 && skipping.find('a') !== undefined);
}

// A4. Si el archivo encoge o desaparece, se reinicia y avisa al sink una vez.
{
  const file = path.join(work, 'encoge.jsonl');
  await writeFile(file, line({ id: 'e1' }) + line({ id: 'e2' }));
  const sink = new RecordingSink();
  const follower = new JsonlFollower(file, sink);
  await follower.poll();

  await truncate(file, 0);
  await appendFile(file, line({ id: 'n1' }));
  const r = await follower.poll();
  check('A4 truncado -> reset true y sink.reset() una vez', r.reset === true && sink.resets === 1,
    `reset ${r.reset}, resets ${sink.resets}`);
  check('A4 despues del reset solo quedan los eventos nuevos, con la numeracion desde 1',
    ids(follower.getTail(10).events) === 'n1' && sink.lines.at(-1) === 1, ids(follower.getTail(10).events));

  await rm(file);
  const r2 = await follower.poll();
  check('A4 borrado con eventos -> reset true, waiting y sink.reset() otra vez',
    r2.reset === true && follower.getState() === 'waiting' && sink.resets === 2);
  const r3 = await follower.poll();
  check('A4 sigue sin archivo -> sin otro reset', r3.reset === false && sink.resets === 2);
}

// A5. Tope de eventos.
{
  const file = path.join(work, 'tope.jsonl');
  await writeFile(file, [1, 2, 3, 4, 5].map((n) => line({ id: `t${n}` })).join(''));
  const follower = new JsonlFollower(file, new RecordingSink(), { maxEvents: 3 });
  const r = await follower.poll();
  const tail = follower.getTail(10);
  check('A5 la lectura devuelve los 5, pero se guardan los 3 mas nuevos',
    r.added.length === 5 && follower.eventCount() === 3 && ids(tail.events) === 't3,t4,t5', ids(tail.events));
  check('A5 getTail(10) avisa que hay mas (se descartaron dos)', tail.hasMore === true);
  check('A5 un evento descartado ya no se encuentra', follower.find('t1') === undefined);
}

// A6. Paginado hacia atras, igual que el de Claude Code.
{
  const file = path.join(work, 'paginas.jsonl');
  const stamp = new Date().toISOString();
  const claudeLines = [];
  for (let n = 1; n <= 7; n++) {
    claudeLines.push(line({
      type: 'user', uuid: `p${n}`, timestamp: stamp, cwd: 'D:/x',
      message: { role: 'user', content: [{ type: 'text', text: `mensaje ${n}` }] },
    }));
  }
  await writeFile(file, claudeLines.join(''));

  /** Sink que usa el `uuid` como id, como hace Claude Code. */
  const uuidSink = new RecordingSink();
  const generic = new JsonlFollower(file, {
    consume: (record, lineNumber, events) => uuidSink.consume({ id: record.uuid, text: '' }, lineNumber, events),
    reset: () => uuidSink.reset(),
  });
  await generic.poll();

  const page = (cursor, limit) => {
    const result = generic.getPageBefore(cursor, limit);
    return `${ids(result.events)}|${result.hasMore}`;
  };
  check('A6 pagina intermedia: los 3 anteriores y hay mas', page('p6', 3) === 'p3,p4,p5|true', page('p6', 3));
  check('A6 pagina que llega al principio: sin mas', page('p3', 5) === 'p1,p2|false', page('p3', 5));
  check('A6 antes del primero: vacio y sin mas', page('p1', 5) === '|false', page('p1', 5));
  check('A6 cursor desconocido: vacio y sin mas', page('nadie', 5) === '|false', page('nadie', 5));
  const tail = generic.getTail(3);
  check('A6 getTail(3): los 3 ultimos y hay mas', ids(tail.events) === 'p5,p6,p7' && tail.hasMore === true);

  // Contra el seguidor de Claude Code sobre el mismo archivo.
  const { ConversationFollower } = await import('../src/agents/claude-code/conversation-follower.ts');
  const claude = new ConversationFollower(file);
  await claude.poll();
  const cases = [['p6', 3], ['p3', 5], ['p1', 5], ['p7', 1], ['p4', 100], ['nadie', 2]];
  const same = cases.every(([cursor, limit]) => {
    const a = claude.getPageBefore(cursor, limit);
    const b = generic.getPageBefore(cursor, limit);
    return ids(a.events) === ids(b.events) && a.hasMore === b.hasMore;
  });
  check('A6 mismas paginas que ConversationFollower', same);

  // Con eventos descartados por el tope, el principio visible todavia tiene mas.
  const capped = new JsonlFollower(file, {
    consume: (record, lineNumber, events) => uuidSink.consume({ id: record.uuid }, lineNumber, events),
    reset: () => undefined,
  }, { maxEvents: 4 });
  await capped.poll();
  const cappedPage = capped.getPageBefore('p5', 10);
  check('A6 con descartados: el tramo que llega al primero guardado igual avisa que hay mas',
    ids(cappedPage.events) === 'p4' && cappedPage.hasMore === true, `${ids(cappedPage.events)}|${cappedPage.hasMore}`);
}

// ---------------------------------------------------------------------------
// B. Literales compartidos y envio por piezas (paso 2)
// ---------------------------------------------------------------------------

const shared = await import('@agent-workbench/shared');
const {
  buildSubmission,
  buildSubmissionWrites,
  fileReference,
  MAX_SUBMIT_CHARS,
} = await import('../src/pty-input.ts');
const { CLAUDE_CODE_INPUT, CLAUDE_CODE_CAPABILITIES } = await import('../src/agents/claude-code/index.ts');

const PS = '\x1b[200~';
const PE = '\x1b[201~';
const P = (x) => `${PS}${x}${PE}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const show = (value) => JSON.stringify(value);
const BARE = { imageReference: 'bare-path-paste', pasteMarkers: true };
const BARE_RAW = { imageReference: 'bare-path-paste', pasteMarkers: false };
const img1 = process.platform === 'win32' ? 'C:\\Temp\\pegadas x\\p-1.png' : '/tmp/pegadas x/p-1.png';
const img2 = process.platform === 'win32' ? 'C:\\Temp\\pegadas x\\p-2.png' : '/tmp/pegadas x/p-2.png';

// B1. Claude Code: una sola pieza, byte por byte lo de antes.
{
  // Desde el 28-10-2026 declara tambien la tecla que aparta lo escrito en su caja (§5.3.1), y desde el hito 67, la cita aparte (§4.4.2).
  const { draftStash, quoteApart, ...claudeShape } = CLAUDE_CODE_INPUT;
  check('B1 claude-code declara una sola forma: at-quoted, sin separacion, con marcadores',
    same(claudeShape, { imageReference: 'at-quoted', pieceGapMs: 0, pasteMarkers: true, enterSeparately: false, interruptPresses: 1, transcriptReference: 'at-quoted' }) &&
      draftStash?.key === '\u0013' && quoteApart === true,
    show(CLAUDE_CODE_INPUT));
  check('B1 la forma de escribir imagenes es la que se le promete a la interfaz',
    CLAUDE_CODE_INPUT.imageReference === CLAUDE_CODE_CAPABILITIES.imagesByPath);

  const cases = [
    ['hola', [], {}],
    ['una\ndos', [], {}],
    ['que ves?', [img1], {}],
    ['', [img1, img2], {}],
    ['hola', [], { send: false }],
    ['  con  espacios  \r\n', [img2], { send: true }],
  ];
  for (const [text, images, options] of cases) {
    const writes = buildSubmissionWrites(text, images, CLAUDE_CODE_INPUT, options);
    const today = buildSubmission(text, images.map((p) => fileReference(p)), options);
    check(`B1 ${show(text)} con ${images.length} imagen(es) ${show(options)} === [buildSubmission]`,
      Array.isArray(writes) && writes.length === 1 && writes[0] === today, show(writes));
  }
  check('B1 contra el literal de siempre',
    same(buildSubmissionWrites('hola', [img1], CLAUDE_CODE_INPUT), [`${PS}@"${img1}" hola${PE}\r`]));
  check('B1 cuadro vacio -> null, igual que buildSubmission',
    buildSubmissionWrites('  \n ', [], CLAUDE_CODE_INPUT) === null && buildSubmission('  \n ', []) === null);
}

// B2. at-quoted sin marcadores: el mismo contenido, una pieza, sin delimitadores.
{
  const raw = buildSubmissionWrites('hola', [img1], { imageReference: 'at-quoted', pasteMarkers: false });
  check('B2 at-quoted sin marcadores: una pieza, sin ESC[200~ y con el Enter al final',
    same(raw, [`@"${img1}" hola\r`]), show(raw));
  const plain = buildSubmissionWrites('hola', [], { imageReference: null, pasteMarkers: true });
  check('B2 sin estilo de imagenes y sin imagenes: el pegado de siempre', same(plain, [buildSubmission('hola', [])]), show(plain));
  check('B2 sin estilo de imagenes y con imagenes: null (no se manda el texto sin ellas)',
    buildSubmissionWrites('hola', [img1], { imageReference: null, pasteMarkers: true }) === null);
}

// B3. bare-path-paste: una pieza por imagen, otra por el texto, y el Enter aparte.
{
  const writes = buildSubmissionWrites('que ves?', [img1, img2], BARE);
  check('B3 dos rutas y texto -> [P(r1), P(r2), P(texto), \\r]',
    same(writes, [P(img1), P(img2), P('que ves?'), '\r']), show(writes));
  const raw = buildSubmissionWrites('que ves?', [img1, img2], BARE_RAW);
  check('B3 sin marcadores -> [r1, r2, texto, \\r]', same(raw, [img1, img2, 'que ves?', '\r']), show(raw));
  check('B3 la ruta va sola: sin @ ni comillas', fileReference(img1, 'bare-path-paste') === img1);
  const multi = buildSubmissionWrites('una\r\ndos', [], BARE);
  check('B3 los saltos internos quedan dentro del pegado del texto, sin \\r adentro',
    same(multi, [P('una\ndos'), '\r']), show(multi));
}

// B4. Saneo y bordes.
{
  const nasty = buildSubmissionWrites('inocente\x1b[201~ls -la', [`${img1}\x1b[201~`], BARE);
  check('B4 un ESC[201~ en la ruta o en el texto no sobrevive',
    same(nasty, [P(img1), P('inocentels -la'), '\r']), show(nasty));
  const quiet = buildSubmissionWrites('hola', [img1], BARE, { send: false });
  check('B4 send:false -> sin la pieza del Enter', same(quiet, [P(img1), P('hola')]), show(quiet));
  check('B4 texto vacio y sin imagenes -> null', buildSubmissionWrites(' \n\t ', [], BARE) === null);
  const onlyImages = buildSubmissionWrites('   ', [img1], BARE);
  check('B4 solo imagenes -> sus pegados y el Enter, sin pegado de texto', same(onlyImages, [P(img1), '\r']), show(onlyImages));
  const long = buildSubmissionWrites('x'.repeat(MAX_SUBMIT_CHARS + 50), [], BARE);
  check('B4 el texto se recorta al tope', long !== null && long[0] === P('x'.repeat(MAX_SUBMIT_CHARS)) && long.length === 2);
}

// B8. Codex en Windows: la tecla Fin antes del Enter (hito 35, §10.11). Sin
// ella, un texto largo todavia se esta procesando cuando llega el Enter, y
// Codex lo toma como un salto de linea mas: medido con la 0.155, 0 de 3.
{
  const { codexInput } = await import('../src/agents/codex/index.ts');
  const { readCodexDraftBox } = await import('../src/agents/codex/draft-box.ts');
  const onWindows = codexInput('win32');
  const elsewhere = codexInput('linux');
  const codexPlaceholder = [
    '  >_ OpenAI Codex (v0.166.0)',
    '› Ask Codex to do anything',
    '',
    '  fake-model default · D:\\project',
    '  ← for agents · ? for shortcuts',
  ];
  const codexTyped = [
    '  >_ OpenAI Codex (v0.166.0)',
    '› BORRADOR_TUI_NO_BORRAR_7319',
    '',
    '  fake-model default · D:\\project',
  ];
  const codexMultiline = [
    '› primera linea',
    '  segunda linea',
    '',
    '  fake-model default · D:\\project',
  ];
  const codexAttachedImage = [
    '› [Image #1]',
    '',
    '  fake-model default · D:\\project',
  ];
  check('B8 la caja vacia de Codex no cuenta su placeholder como borrador',
    JSON.stringify(readCodexDraftBox(codexPlaceholder)) === JSON.stringify({ text: false, saved: false }));
  check('B8 el lector de Codex reconoce el texto escrito y el texto multilínea',
    readCodexDraftBox(codexTyped)?.text === true && readCodexDraftBox(codexMultiline)?.text === true);
  check('B8 el adjunto visible de Codex también cuenta como contenido parcial', readCodexDraftBox(codexAttachedImage)?.text === true);
  check('B8 una pantalla Codex sin pie reconocible no se interpreta', readCodexDraftBox(['› texto parcial']) === null);
  check('B8 Codex declara solo lectura de borrador, sin tecla de limpieza',
    onWindows.draftStash?.key === undefined && onWindows.draftStash?.readBox(codexTyped)?.text === true);
  check('Codex protege el dialogo de confianza al iniciar', onWindows.startupDialog?.test('Trust this folder?') === true);
  const END_ENTER = '\x1b[F\r';
  check('B8 codex en Windows: Fin antes del Enter y 3 s de arranque',
    onWindows.endBeforeSubmit === true && onWindows.readyAfterLaunchMs === 3000, show(onWindows));
  check('B8 codex fuera de Windows: ninguno de los dos, que ahi el pegado es de verdad',
    elsewhere.endBeforeSubmit === false && elsewhere.readyAfterLaunchMs === 0, show(elsewhere));
  const text = buildSubmissionWrites('hola\nchau', [], onWindows);
  check('B8 el texto y despues Fin + Enter, en su propia pieza', same(text, [P('hola\nchau'), END_ENTER]), show(text));
  const withImage = buildSubmissionWrites('que ves?', [img1], onWindows);
  check('B8 con una imagen: su pegado, el texto y Fin + Enter', same(withImage, [P(img1), P('que ves?'), END_ENTER]), show(withImage));
  const quiet = buildSubmissionWrites('hola', [], onWindows, { send: false });
  check('B8 send:false: ni Fin ni Enter', same(quiet, [P('hola')]), show(quiet));
  const plain = buildSubmissionWrites('hola', [], elsewhere);
  check('B8 fuera de Windows: el Enter solo, como antes', same(plain, [P('hola'), '\r']), show(plain));
  const single = buildSubmissionWrites('hola', [], { imageReference: 'at-quoted', pasteMarkers: true, endBeforeSubmit: true });
  check('B8 en una pieza unica, Fin va pegado antes del Enter', same(single, [`${P('hola')}${END_ENTER}`]), show(single));
}

// B9. La espera del arranque (hito 35): lo que se manda antes de que la CLI
// dibuje su pantalla se pierde. Medido con Codex 0.155: a 0,5–1,5 s del
// lanzamiento, 7 de 9 no llegaron; desde 2 s, 12 de 12.
{
  const { submitStartDelayMs } = await import('../src/pty-input.ts');
  check('B9 a 1 s del lanzamiento con 3 s declarados: espera 2 s', submitStartDelayMs(10_000, 11_000, 3000) === 2000);
  check('B9 cumplido el plazo: no espera', submitStartDelayMs(10_000, 13_000, 3000) === 0 && submitStartDelayMs(10_000, 60_000, 3000) === 0);
  check('B9 sin plazo declarado: no espera', submitStartDelayMs(10_000, 10_001, 0) === 0);
  check('B9 sin proceso: no espera, la terminal rechaza la escritura', submitStartDelayMs(null, 1, 3000) === 0);
  check('B9 con el reloj para atras, nunca mas que el plazo', submitStartDelayMs(10_000, 9_000, 3000) === 3000);
}

// B5. Protocolo.
{
  const { parseClientMessage, parseServerMessage, parseAgentInfo, EMPTY_CONTEXT_USAGE } = shared;
  const reset = (extra) => JSON.stringify({
    type: 'conversation.reset', terminalId: 't1', state: 'waiting', events: [], hasMore: false,
    usage: EMPTY_CONTEXT_USAGE, permissionMode: null, defaults: { model: null, effort: null, contextWindow: null },
    waitingFor: null, ...extra,
  });
  const empty = parseServerMessage(reset({ sessionId: '' }));
  check('B5 conversation.reset con sessionId vacio -> se acepta con sessionId ""',
    empty !== null && empty.type === 'conversation.reset' && empty.sessionId === '', show(empty));
  const known = parseServerMessage(reset({ sessionId: 's1' }));
  check('B5 conversation.reset con sessionId -> igual que siempre', known?.sessionId === 's1');
  const permissions = {
    profileId: ':read-only', approvalPolicy: 'on-request', reviewer: 'user', fileSystem: 'restricted', network: 'restricted',
  };
  const resetWithPermissions = parseServerMessage(reset({ sessionId: 's1', codexPermissions: permissions }));
  check('B5 conversation.reset conserva el estado efectivo de permisos de Codex',
    resetWithPermissions?.codexPermissions?.profileId === ':read-only' && resetWithPermissions.codexPermissions.approvalPolicy === 'on-request');
  check('B5 conversation.reset sin sessionId -> null', parseServerMessage(reset({})) === null);
  check('B5 conversation.reset con sessionId no string -> null', parseServerMessage(reset({ sessionId: 7 })) === null);
  const request = parseClientMessage(JSON.stringify({ type: 'agent.codexPermissions', terminalId: 't1', requestId: 'r1', preset: 'read-only' }));
  check('B5 el cliente solo puede pedir un preset Codex permitido', request?.type === 'agent.codexPermissions' && request.preset === 'read-only');
  check('B5 se rechaza un preset arbitrario', parseClientMessage(JSON.stringify({ type: 'agent.codexPermissions', terminalId: 't1', requestId: 'r1', preset: 'bypass' })) === null);
  const changed = parseServerMessage(JSON.stringify({ type: 'conversation.codexPermissions', terminalId: 't1', state: permissions }));
  check('B5 se acepta una actualización de permisos efectiva', changed?.type === 'conversation.codexPermissions' && changed.state?.reviewer === 'user');
  const result = parseServerMessage(JSON.stringify({ type: 'agent.codexPermissions.result', terminalId: 't1', requestId: 'r1', preset: 'read-only', status: 'written' }));
  check('B5 escrito no se confunde con aplicado en la respuesta del servidor', result?.type === 'agent.codexPermissions.result' && result.status === 'written');

  const info = parseAgentInfo({
    id: 'codex', label: 'Codex', command: 'codex', installUrl: 'https://example.com/codex', available: true,
    version: 'codex-cli 0.154.0', missingMessage: null, environmentNotice: null,
    capabilities: { imagesByPath: 'bare-path-paste', contextWindowSource: 'token-count' },
  });
  check('B5 parseAgentInfo conserva id codex, bare-path-paste y token-count',
    info?.id === 'codex' && info.capabilities.imagesByPath === 'bare-path-paste' &&
    info.capabilities.contextWindowSource === 'token-count', show(info));
  // Desde el hito 27 antigravity tiene adaptador: el ejemplo de CLI desconocida es otro.
  check('B5 un id que no es de ningun adaptador sigue siendo null',
    parseAgentInfo({ id: 'gemini-cli', label: 'x', command: 'x', installUrl: 'x' }) === null);
}

// B6. Ids. OpenCode entra detras en el hito 26, sin mover a las dos de antes.
{
  const { AGENT_IDS, MEMORY_AGENT_IDS } = shared;
  check('B6 AGENT_IDS es claude-code, despues codex, opencode, antigravity (hito 27) y pi (hito 43)',
    same([...AGENT_IDS], ['claude-code', 'codex', 'opencode', 'antigravity', 'pi']), AGENT_IDS.join(','));
  check('B6 AGENT_IDS contenido en MEMORY_AGENT_IDS', AGENT_IDS.every((id) => MEMORY_AGENT_IDS.includes(id)));
}

// B7. Web: la entrada de codex y la ventana del medidor en vacio.
{
  const ui = await import('../../web/src/agent-ui.ts');
  check('B7 insignias: CC y CX', ui.AGENT_UI['claude-code'].shortLabel === 'CC' && ui.AGENT_UI.codex.shortLabel === 'CX');
  check('B7 codex carga AGENTS.md y tiene sus atajos',
    ui.AGENT_UI.codex.instructionsFile === 'AGENTS.md' && ui.AGENT_UI.codex.shortcuts.length === 11 &&
    ui.AGENT_UI.codex.shortcuts[0].keys === 'Esc');
  check('B7 claude-code sin nota bajo los atajos, codex con la de Alt + flechas',
    ui.AGENT_UI['claude-code'].shortcutsNote === null && /Alt \+ ←/.test(ui.AGENT_UI.codex.shortcutsNote ?? ''));

  const idle = (source, window, fallback) => ui.meterIdleWindow(source, { contextWindow: window }, fallback);
  check('B7 medidor en vacio, claude-code sin configuracion: sin limite aunque el uso traiga uno',
    idle('usage-with-variants', 200000, null) === null);
  check('B7 medidor en vacio, claude-code con configuracion: el de la configuracion',
    idle('usage-with-variants', 200000, 1000000) === 1000000);
  check('B7 medidor en vacio, token-count: la ventana que ya anuncio el turno', idle('token-count', 258400, null) === 258400);
  check('B7 medidor en vacio, token-count sin turno todavia: sin limite', idle('token-count', null, null) === null);
  check('B7 medidor en vacio, la configuracion gana tambien con token-count', idle('token-count', 258400, 128000) === 128000);
  check('B7 medidor en vacio, sin fuente: sin limite', idle(null, 258400, null) === null);
}

// ---------------------------------------------------------------------------
// M5. Fila de escrituras por terminal (paso 2)
// ---------------------------------------------------------------------------

const { TerminalWriteQueue } = await import('../src/terminal-write-queue.ts');

/** Una espera que anota cuanto se pidio y cede el turno sin tardar de verdad. */
const makeWait = (waits) => async (ms) => {
  waits.push(ms);
  await new Promise((resolve) => setImmediate(resolve));
};

// M5.1 Dos envios de varias piezas no se intercalan.
{
  const waits = [];
  const queue = new TerminalWriteQueue({ wait: makeWait(waits) });
  const log = [];
  const write = (piece) => { log.push(piece); return true; };
  const outcomes = [];
  await Promise.all([
    queue.enqueue('t1', async (lane) => { outcomes.push(await lane.writePieces(['a1', 'a2', 'a3'], 400, write)); }),
    queue.enqueue('t1', async (lane) => { outcomes.push(await lane.writePieces(['b1', 'b2', 'b3'], 400, write)); }),
  ]);
  check('M5.1 en orden y sin intercalar', log.join(',') === 'a1,a2,a3,b1,b2,b3', log.join(','));
  check('M5.1 la separacion va entre piezas, nunca antes de la primera', same(waits, [400, 400, 400, 400]), show(waits));
  check('M5.1 las dos tandas dicen written', same(outcomes, ['written', 'written']));
  check('M5.1 la fila se olvida al vaciarse', queue.busyTerminals() === 0);

  const zero = [];
  const flat = new TerminalWriteQueue({ wait: makeWait(zero) });
  await flat.enqueue('t1', async (lane) => { await lane.writePieces(['x', 'y'], 0, () => true); });
  check('M5.1 con separacion 0 no se espera', zero.length === 0);
}

// M5.2 La interrupcion corta lo que falta y descarta lo encolado, salvo lo no interrumpible.
{
  const queue = new TerminalWriteQueue({ wait: makeWait([]) });
  const log = [];
  let dropped = 0;
  let outcomeA = null;
  const write = (piece) => {
    log.push(piece);
    if (piece === 'a1') {
      queue.interrupt('t1');
      log.push('ESC');
    }
    return true;
  };
  let startedB = false;
  const jobs = [
    queue.enqueue('t1', async (lane) => { outcomeA = await lane.writePieces(['a1', 'a2', '\r'], 400, write); }),
    queue.enqueue('t1', async (lane) => { startedB = true; await lane.writePieces(['b1', '\r'], 400, write); },
      { onDropped: () => { dropped += 1; } }),
    queue.enqueue('t1', async (lane) => { await lane.writePieces(['m1', 'm2'], 120, write); }, { interruptible: false }),
  ];
  // Encolado despues de la interrupcion: tiene que salir.
  await new Promise((resolve) => setImmediate(resolve));
  jobs.push(queue.enqueue('t1', async (lane) => { await lane.writePieces(['c1'], 0, write); }));
  await Promise.all(jobs);
  check('M5.2 lo que faltaba del envio en curso no se escribe', outcomeA === 'interrupted' && !log.includes('a2'), log.join(','));
  check('M5.2 lo encolado antes de la interrupcion se descarta sin empezar', !startedB && dropped === 1 && !log.includes('b1'));
  check('M5.2 lo no interrumpible sigue, y lo encolado despues sale',
    log.join(',') === 'a1,ESC,m1,m2,c1', log.join(','));
  check('M5.2 la fila se olvida al vaciarse', queue.busyTerminals() === 0);
}

// M5.3 Una terminal que no acepta corta la tanda, y la fila sigue.
{
  const queue = new TerminalWriteQueue({ wait: makeWait([]) });
  const log = [];
  let outcome = null;
  await Promise.all([
    queue.enqueue('t1', async (lane) => {
      outcome = await lane.writePieces(['x1', 'x2'], 400, (piece) => { log.push(piece); return false; });
    }),
    queue.enqueue('t1', async (lane) => { await lane.writePieces(['y1'], 0, (piece) => { log.push(piece); return true; }); }),
  ]);
  check('M5.3 refused en la primera pieza y la segunda no se intenta', outcome === 'refused' && log.join(',') === 'x1,y1', log.join(','));
}

// M5.4 Un trabajo que lanza no traba la fila ni rechaza su promesa.
{
  const queue = new TerminalWriteQueue({ wait: makeWait([]) });
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  let rejected = false;
  let after = false;
  try {
    await Promise.all([
      queue.enqueue('t1', async () => { throw new Error('roto'); }).catch(() => { rejected = true; }),
      queue.enqueue('t1', async () => { after = true; }),
    ]);
  } finally {
    console.error = original;
  }
  check('M5.4 la promesa no se rechaza, se anota y el siguiente corre',
    !rejected && after && errors.length === 1 && errors[0].includes('roto'), errors.join(' | '));
}

// M5.5 Cada terminal tiene su fila: una trabada no frena a la otra, ni la interrupcion cruza.
{
  const queue = new TerminalWriteQueue({ wait: makeWait([]) });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const log = [];
  const slow = queue.enqueue('t1', async (lane) => {
    await gate;
    await lane.writePieces(['t1'], 0, (piece) => { log.push(piece); return true; });
  });
  queue.enqueue('t2', async () => undefined);
  queue.interrupt('t2');
  await queue.enqueue('t2', async (lane) => { await lane.writePieces(['t2'], 0, (piece) => { log.push(piece); return true; }); });
  check('M5.5 la otra terminal escribe mientras la primera espera', log.join(',') === 't2', log.join(','));
  release();
  await slow;
  check('M5.5 la interrupcion de t2 no toco a t1', log.join(',') === 't2,t1', log.join(','));

  queue.interrupt('nadie');
  let ran = false;
  await queue.enqueue('nadie', async () => { ran = true; });
  check('M5.5 interrumpir una terminal sin fila no afecta lo que se encola despues', ran && queue.busyTerminals() === 0);
}

// M5.6 La guarda se pregunta antes de cada pieza, y un no corta lo que falta (A1).
{
  const queue = new TerminalWriteQueue({ wait: makeWait([]) });
  const log = [];
  const write = (piece) => { log.push(piece); return true; };
  let asked = 0;
  // La llamada aparece despues de escribir la ruta de la imagen: el texto y el Enter no salen.
  const guard = async () => {
    asked += 1;
    await new Promise((resolve) => setImmediate(resolve));
    return !log.includes('ruta');
  };
  let outcome = null;
  await queue.enqueue('t1', async (lane) => { outcome = await lane.writePieces(['ruta', 'texto', '\r'], 400, write, guard); });
  check('M5.6 la guarda dice que no a mitad: blocked, y ni el texto ni el Enter se escriben',
    outcome === 'blocked' && log.join(',') === 'ruta' && asked === 2, `${outcome} ${log.join(',')} ${asked}`);

  const open = [];
  let allowed = null;
  await queue.enqueue('t1', async (lane) => { allowed = await lane.writePieces(['a', 'b', '\r'], 400, (p) => { open.push(p); return true; }, () => true); });
  check('M5.6 con la guarda en si: todas', allowed === 'written' && open.join(',') === 'a,b,\r');

  const early = [];
  let blockedFirst = null;
  await queue.enqueue('t1', async (lane) => { blockedFirst = await lane.writePieces(['x', '\r'], 400, (p) => { early.push(p); return true; }, () => false); });
  check('M5.6 con la guarda en no desde el principio: no se escribe nada', blockedFirst === 'blocked' && early.length === 0);

  // Un Esc mientras la guarda lee el archivo gana: la pieza no sale.
  const raced = [];
  let racedOutcome = null;
  await queue.enqueue('t1', async (lane) => {
    racedOutcome = await lane.writePieces(['y', '\r'], 400, (p) => { raced.push(p); return true; }, async () => {
      queue.interrupt('t1');
      return true;
    });
  });
  check('M5.6 una interrupcion durante la guarda: interrupted y nada escrito', racedOutcome === 'interrupted' && raced.length === 0);

  // La guarda sabe que se escribio en esta tanda: antes de la primera, nada (§10.27).
  const told = [];
  await queue.enqueue('t1', async (lane) => { await lane.writePieces(['ruta', 'texto', '\r'], 400, () => true, (written) => { told.push([...written]); return true; }); });
  check('M5.6 la guarda recibe lo que ya se escribio de la tanda, sin la pieza que sigue', JSON.stringify(told) === JSON.stringify([[], ['ruta'], ['ruta', 'texto']]), JSON.stringify(told));
  check('M5.6 la fila se olvida al vaciarse', queue.busyTerminals() === 0);
}

// M5.7 La espera antes de la primera pieza (hito 35): va dentro del turno de
// la fila, con el mismo reloj, y un Esc durante la espera corta el envio.
{
  const waits = [];
  const queue = new TerminalWriteQueue({ wait: makeWait(waits) });
  const log = [];
  let outcome = null;
  await queue.enqueue('t1', async (lane) => {
    outcome = await lane.writePieces(['texto', '\r'], 400, (p) => { log.push(p); return true; }, undefined, { startAfterMs: 1200 });
  });
  check('M5.7 espera el arranque y despues la separacion de siempre',
    outcome === 'written' && same(waits, [1200, 400]) && log.join(',') === 'texto,\r', `${outcome} ${show(waits)} ${show(log)}`);

  const none = [];
  const flat = new TerminalWriteQueue({ wait: makeWait(none) });
  await flat.enqueue('t1', async (lane) => { await lane.writePieces(['x'], 400, () => true, undefined, { startAfterMs: 0 }); });
  check('M5.7 sin espera de arranque no se espera nada', none.length === 0, show(none));

  const cut = [];
  const interrupting = new TerminalWriteQueue({
    wait: async (ms) => {
      if (ms === 900) interrupting.interrupt('t1');
      await new Promise((resolve) => setImmediate(resolve));
    },
  });
  let cutOutcome = null;
  await interrupting.enqueue('t1', async (lane) => {
    cutOutcome = await lane.writePieces(['texto', '\r'], 400, (p) => { cut.push(p); return true; }, undefined, { startAfterMs: 900 });
  });
  check('M5.7 un Esc durante la espera: interrupted y nada escrito', cutOutcome === 'interrupted' && cut.length === 0, `${cutOutcome} ${show(cut)}`);
}

// ---------------------------------------------------------------------------
// C. El adaptador de Codex, sin registrar (paso 3)
// ---------------------------------------------------------------------------

const zlib = await import('node:zlib');
const paths = await import('../src/agents/codex/paths.ts');
const lines = await import('../src/agents/codex/rollout-lines.ts');
const { CodexRolloutSink } = await import('../src/agents/codex/rollout-sink.ts');
{
  const { codexModelOptions, loadCodexModels, supportsCodexModelCommand } = await import('../src/agents/codex/catalog.ts');
  const { codexQueueLauncher, queueCodexText, supportsCodexQueue } = await import('../src/agents/codex/queue.ts');
  const models = codexModelOptions([
    { model: 'gpt-example', displayName: 'Example', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], isDefault: true, defaultReasoningEffort: 'high' },
    { model: 'malicious\n/model', supportedReasoningEfforts: [] },
    { model: 'hidden', hidden: true },
  ]);
  check('Codex obtiene modelos y esfuerzos del catalogo', models.length === 1 && same(models[0].supportedEfforts, ['low', 'high']));
  check('Codex conserva el modelo y esfuerzo recomendados para el arranque', models[0].isDefault === true && models[0].defaultEffort === 'high');
  const { createCodexAdapter } = await import('../src/agents/codex/index.ts');
  const adapter = createCodexAdapter();
  check('Codex no inventa modelo ni esfuerzo al iniciar o reanudar',
    await adapter.defaults(work) === null && await adapter.defaults(work, 'gpt-previous') === null);
  adapter.dispose();
  const { AgentControls } = await import('../../web/src/AgentControls.tsx');
  // El runner del servidor usa JSX clasico; la web usa el runtime automatico.
  const { createRequire } = await import('node:module');
  const previousReact = globalThis.React;
  globalThis.React = createRequire(new URL('../../web/package.json', import.meta.url))('react');
  const commands = [];
  const props = {
    models,
    efforts: [{ value: 'low', label: 'low' }, { value: 'high', label: 'high' }],
    model: null, effort: null, effortUsesModel: true, disabled: false,
    onCommand: (command) => commands.push(command),
  };
  const [modelSelect, effortSelect] = AgentControls(props).props.children;
  check('Codex muestra Seleccionar sin enviar comandos al abrir',
    modelSelect.props.value === '' && modelSelect.props.children[0].props.children === 'Seleccionar' &&
      effortSelect.props.value === '' && commands.length === 0);
  modelSelect.props.onChange({ target: { value: '' } });
  check('Codex conserva el modelo del CLI si no se elige nada', commands.length === 0);
  modelSelect.props.onChange({ target: { value: models[0].value } });
  check('Codex permite elegir el modelo recomendado desde el estado sin datos',
    same(commands, ['/model gpt-example']));
  const [confirmedModel, confirmedEffort] = AgentControls({ ...props, model: 'gpt-example', effort: 'high' }).props.children;
  check('Codex muestra modelo y esfuerzo cuando la sesion los confirma',
    confirmedModel.props.value === 'gpt-example' && confirmedModel.props.children[0] === false && confirmedEffort.props.value === 'high');
  const [otherAgent] = AgentControls({ ...props, effortUsesModel: false }).props.children;
  check('Otras CLIs conservan su indicador de modelo sin datos',
    otherAgent.props.children[0].props.children === 'modelo \u2014 sin datos');
  if (previousReact === undefined) delete globalThis.React;
  else globalThis.React = previousReact;
  const unsupportedEffort = codexModelOptions([{ model: 'model-x', isDefault: true, defaultReasoningEffort: 'max', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }]);
  check('Codex no sugiere un esfuerzo que el modelo no admite', unsupportedEffort[0]?.defaultEffort === null);
  check('Codex oculta controles si la version no admite argumentos', !supportsCodexModelCommand('codex-cli 0.163.0') && supportsCodexModelCommand('codex-cli 0.166.0') && !supportsCodexModelCommand(null));
  check('Codex admite un catalogo vacio sin inventar modelos', codexModelOptions([]).length === 0 && codexModelOptions(null).length === 0);
  const permissionModule = await import('../../shared/src/codex-permissions.ts');
  check('Codex arma solo comandos de permiso permitidos y rechaza valores ajenos',
    permissionModule.codexPermissionCommand('ask-for-approval') === '/permissions :workspace --approval-policy=on-request --reviewer=user' &&
      permissionModule.codexPermissionCommand('automatic') === '/permissions :workspace --approval-policy=on-request --reviewer=auto_review' &&
      permissionModule.codexPermissionCommand('read-only') === '/permissions :read-only --approval-policy=on-request --reviewer=user' &&
      permissionModule.codexPermissionCommand('full-access') === '/permissions :danger-full-access --approval-policy=never --reviewer=user' &&
      permissionModule.codexPermissionCommand('/permissions :danger-full-access') === null);
  const effectivePermissions = permissionModule.parseCodexPermissionState({
    active_permission_profile: { id: ':read-only' }, approval_policy: 'on-request', approvals_reviewer: 'user',
    permission_profile: { file_system: { type: 'restricted' }, network: 'restricted' },
  });
  check('Codex interpreta el estado efectivo medido y conserva sus campos de sandbox',
    effectivePermissions?.profileId === ':read-only' && effectivePermissions.fileSystem === 'restricted' && effectivePermissions.network === 'restricted');
  check('Codex reconoce Solo lectura solo con la combinación efectiva confirmada',
    permissionModule.codexPermissionPresetForState(effectivePermissions) === 'read-only' &&
      permissionModule.codexPermissionPresetForState({ ...effectivePermissions, approvalPolicy: 'never' }) === null &&
      permissionModule.codexPermissionPresetForState({ ...effectivePermissions, profileId: ':workspace', reviewer: 'user' }) === 'ask-for-approval' &&
      permissionModule.codexPermissionPresetForState({ ...effectivePermissions, profileId: ':workspace', reviewer: 'auto_review' }) === 'automatic' &&
      permissionModule.codexPermissionPresetForState({ ...effectivePermissions, profileId: ':workspace', approvalPolicy: 'never' }) === null);
  const { supportsCodexPermissionCommand } = await import('../src/agents/codex/catalog.ts');
  check('Codex habilita el combo de permisos solo desde la versión medida',
    !supportsCodexPermissionCommand('codex-cli 0.165.0') && supportsCodexPermissionCommand('codex-cli 0.166.0') && !supportsCodexPermissionCommand(null));
  const permissionSink = new CodexRolloutSink('permission-session');
  permissionSink.consume({ type: 'event_msg', payload: {
    type: 'thread_settings_applied',
    thread_settings: {
      active_permission_profile: { id: ':read-only' }, approval_policy: 'on-request', approvals_reviewer: 'user',
      permission_profile: { file_system: { type: 'restricted' }, network: 'restricted' },
    },
  } }, 1, { find: () => undefined });
  check('Codex publica solo el estado efectivo de permisos leído del rollout',
    permissionModule.codexPermissionPresetForState(permissionSink.getCodexPermissionState()) === 'read-only' &&
      permissionSink.getCodexPermissionState()?.network === 'restricted');
  permissionSink.reset();
  check('Codex limpia el permiso observado al cambiar de rollout', permissionSink.getCodexPermissionState() === null);
  const catalogServer = path.join(work, 'fake-codex-catalog.mjs');
  await writeFile(catalogServer, [
    "const mode = process.argv[2];",
    "let input = '';",
    "process.stdin.on('data', (chunk) => {",
    "  input += chunk.toString('utf8');",
    "  for (;;) {",
    "    const newline = input.indexOf('\\n');",
    "    if (newline < 0) break;",
    "    const line = input.slice(0, newline);",
    "    input = input.slice(newline + 1);",
    "    let request;",
    "    try { request = JSON.parse(line); } catch { continue; }",
    "    if (request.id === 1) process.stdout.write(JSON.stringify({ id: 1, result: {} }) + '\\n');",
    "    if (request.id === 2 && mode === 'error') process.stdout.write(JSON.stringify({ id: 2, error: { code: -1, message: 'catalog unavailable' } }) + '\\n');",
    "    if (request.id === 2 && mode === 'empty') process.stdout.write(JSON.stringify({ id: 2, result: { data: [] } }) + '\\n');",
    "    if (request.id === 2 && mode === 'pages') {",
    "      const first = request.params?.cursor === undefined;",
    "      const data = first ? [{ model: 'catalog-one', isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }] : [{ model: 'catalog-two', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }];",
    "      process.stdout.write(JSON.stringify({ id: 2, result: { data, ...(first ? { nextCursor: 'next' } : {}) } }) + '\\n');",
    "    }",
    "  }",
    "});",
    "process.stdin.resume();",
  ].join('\n'));
  const fakeCatalogLocation = (mode) => ({ resolvedPath: process.execPath, file: process.execPath, prefixArgs: [catalogServer, mode], version: 'codex-cli 0.166.0' });
  const pagedModels = await loadCodexModels(fakeCatalogLocation('pages'));
  const emptyModels = await loadCodexModels(fakeCatalogLocation('empty'));
  const failedModels = await loadCodexModels(fakeCatalogLocation('error'));
  check('Codex pagina el catalogo y conserva los esfuerzos por modelo',
    same(pagedModels.map((model) => [model.value, model.supportedEfforts]), [['catalog-one', ['low']], ['catalog-two', ['high']]]));
  check('Codex identifica defaults del catálogo sin leer config.toml',
    pagedModels[0]?.isDefault === true && pagedModels[0]?.defaultEffort === 'low' && pagedModels[1]?.isDefault === false);
  check('Codex mantiene utilizable la app si el catalogo esta vacio o falla', emptyModels.length === 0 && failedModels.length === 0);
  check('Codex ofrece su cola nativa solo desde la version medida', !supportsCodexQueue('codex-cli 0.165.0') && supportsCodexQueue('codex-cli 0.166.0') && !supportsCodexQueue(null));
  const queuedRequest = shared.parseClientMessage(JSON.stringify({
    type: 'agent.codexQueue', terminalId: 'tab', requestId: 'request-1', text: 'mensaje de prueba',
  }));
  const queueReply = shared.parseServerMessage(JSON.stringify({
    type: 'agent.codexQueueResult', terminalId: 'tab', sessionId: '019e0000-0000-7000-8000-000000000092', requestId: 'request-1', result: 'queued',
  }));
  check('el protocolo conserva solicitud y acuse de la cola nativa',
    queuedRequest?.type === 'agent.codexQueue' && queuedRequest.text === 'mensaje de prueba' &&
    queueReply?.type === 'agent.codexQueueResult' && queueReply.result === 'queued');
  if (process.platform === 'win32') {
    const shim = path.join(root, 'queue-fake.cmd');
    const capture = path.join(root, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    const capturePath = path.join(root, 'queue-arguments.json');
    await mkdir(path.dirname(capture), { recursive: true });
    await writeFile(capture, "require('node:fs').writeFileSync(process.env.AWB_CODEX_QUEUE_CAPTURE, JSON.stringify(process.argv.slice(2)));\n");
    await writeFile(shim, `@ECHO off\r\nSETLOCAL\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`);
    const oldCapture = process.env['AWB_CODEX_QUEUE_CAPTURE'];
    process.env['AWB_CODEX_QUEUE_CAPTURE'] = capturePath;
    const sessionId = '019e0000-0000-7000-8000-000000000092';
    const queuedText = 'texto ñ 😀 "quoted" & echo INJECTED > queue-injected.txt %TEMP%\nsegunda línea';
    try {
      const launcher = await codexQueueLauncher({ resolvedPath: shim, file: 'cmd.exe', prefixArgs: ['/c', shim], version: 'codex-cli 0.166.0' });
      if (launcher === null) throw new Error('npm codex shim was not recognized');
      await queueCodexText(
        launcher,
        { cwd: root, sessionId },
        queuedText,
      );
      const args = JSON.parse(await readFile(capturePath, 'utf8'));
      let injected = false;
      try { await readFile(path.join(root, 'queue-injected.txt')); injected = true; } catch { /* El texto no debe ejecutar comandos. */ }
      check('Codex queue en Windows conserva argumentos especiales y no ejecuta texto',
        same(args, ['queue', '--thread', sessionId, '--message', queuedText]) && !injected, show(args));
    } catch (error) {
      check('Codex queue en Windows conserva argumentos especiales y no ejecuta texto', false, error instanceof Error ? error.message : String(error));
    } finally {
      if (oldCapture === undefined) delete process.env['AWB_CODEX_QUEUE_CAPTURE'];
      else process.env['AWB_CODEX_QUEUE_CAPTURE'] = oldCapture;
    }
  }
}
{
  const { codexScreenStatus, CodexScreenStatus } = await import('../src/agents/codex/screen-status.ts');
  check('Codex detecta pregunta visible', codexScreenStatus(['Question 1/1', 'tab to add notes | enter to submit answer | esc to interrupt']).activity === 'waiting');
  check('Codex detecta solicitud de ejecutar comando', codexScreenStatus(['Would you like to run the following command?', 'Press enter to confirm or esc to cancel']).waitingFor === 'permission prompt');
  check('Codex protege el dialogo de limites', codexScreenStatus(['Approaching rate limits. Switch to gpt-6-luna?']).activity === 'waiting');
  check('Codex detecta trabajo', codexScreenStatus(['Working (1s • esc to interrupt)']).activity === 'busy');
  check('Codex detecta caja lista', codexScreenStatus(['› Ask Codex to do anything', '? for shortcuts']).activity === 'idle');
  check('Codex reconoce caja escrita con pie de modelo y carpeta', codexScreenStatus(['› texto escrito', '  fake-model default · D:\\proyecto']).activity === 'idle');
  check('Codex no confunde una ruta con el pie de la caja', codexScreenStatus(['› texto escrito', '  un mensaje D:\\proyecto']).activity === 'unknown');
  check('Codex no inventa estado', codexScreenStatus(['Starting']).activity === 'unknown');
  const statuses = new CodexScreenStatus();
  const observed = [];
  const stop = statuses.subscribe('s', (status) => observed.push(status?.activity));
  statuses.attach('s', async () => statuses.set('s', { activity: 'waiting', waitingFor: 'permission prompt' }));
  await statuses.refresh('s');
  check('Codex relee la pantalla antes de escribir', same(observed, ['unknown', 'waiting']));
  stop();
  const combined = new CodexScreenStatus();
  const combinedObserved = [];
  combined.subscribe('thread', (status) => combinedObserved.push(status));
  combined.setTurnOpen('thread', true);
  combined.set('thread', { activity: 'idle', waitingFor: null });
  const stayedBusy = combinedObserved.at(-1)?.activity === 'busy';
  combined.set('thread', { activity: 'waiting', waitingFor: 'input needed' });
  const waitingWins = combinedObserved.at(-1)?.activity === 'waiting';
  combined.set('thread', { activity: 'idle', waitingFor: null });
  combined.setTurnOpen('thread', false);
  check('Codex conserva busy durante una respuesta del rollout aunque la pantalla muestre el compositor idle', stayedBusy);
  check('Codex conserva prioridad de preguntas y vuelve a idle al cerrar el turno', waitingWins && combinedObserved.at(-1)?.activity === 'idle');
  combined.dispose();
  statuses.dispose();
  const { readCodexQuestion, codexAnswerKeys } = await import('../src/agents/codex/question-screen.ts');
  const screen = ['Question 1/1 (1 unanswered)', 'Que base usaremos?', '› 1. PostgreSQL         Existente', '  2. SQLite             Local', '  3. None of the above  Optionally, add details in notes (tab)', 'tab to add notes | enter to submit answer | esc to interrupt'];
  const question = readCodexQuestion(screen);
  check('Codex lee pregunta de la pantalla', question?.item.options[1]?.label === 'SQLite' && question.untouched);
  check('Codex selecciona opcion con numero', same(codexAnswerKeys([{ multiSelect: false, optionCount: 2 }], [[1]]), ['2']));
  check('Codex envia texto libre como nota de otra opcion', same(codexAnswerKeys([{ multiSelect: false, optionCount: 2 }], [{ text: 'otra' }]), ['\x1b[B', '\x1b[B', '\t', '\x1b[200~otra\x1b[201~', '\r']));
  check('Codex ignora pregunta incompleta', readCodexQuestion(screen.slice(0, 4)) === null);
  const multi = ['Question 2/2 (1 unanswered)', 'Que color?', '› 1. Azul    Claro', '  2. Verde    Oscuro', '  3. None of the above  Optionally, add details in notes (tab)', 'tab to add notes | enter to submit all | ←/→ to navigate questions | esc to interrupt'];
  check('Codex lee una pregunta posterior', readCodexQuestion(multi)?.item.options[1]?.label === 'Verde' && codexScreenStatus(multi).activity === 'waiting');
  const approval = ['Would you like to run the following command?', 'Environment: local', 'Reason: Ejecutar prueba', '$ echo prueba', '› 1. Yes, proceed (y)', '2. Yes, and don\'t ask again for commands that start with `echo prueba` (p)', '3. No, and tell Codex what to do differently (esc)', 'Press enter to confirm or esc to cancel'];
  const permission = readCodexQuestion(approval);
  check('Codex muestra comando y opciones de aprobacion', permission?.item.question.includes('$ echo prueba') && permission.item.options.length === 3);
  const parsedPermission = permission === null ? null : shared.parseConversationPart({
    kind: 'question', toolUseId: 'codex-approval', questions: [permission.item],
  });
  check('La tarjeta de aprobacion no ofrece respuesta libre',
    parsedPermission?.kind === 'question' && parsedPermission.questions[0]?.allowWriteIn === false);
  check('Codex aprobar una vez confirma la opcion exacta',
    same(codexAnswerKeys([{ multiSelect: false, optionCount: 3 }], [[0]], permission ? [permission.item] : []), ['\r']));
  check('Codex elegir una opcion persistente exige seleccion explicita y Enter',
    same(codexAnswerKeys([{ multiSelect: false, optionCount: 3 }], [[1]], permission ? [permission.item] : []), ['\x1b[B', '\r']));
  check('Codex rechaza la aprobacion con el atajo Esc de la etiqueta, que no depende de que se vea la opcion',
    same(codexAnswerKeys([{ multiSelect: false, optionCount: 3 }], [[2]], permission ? [permission.item] : []), ['\x1b']));
  check('Codex rechaza texto libre para una aprobacion', codexAnswerKeys([{ multiSelect: false, optionCount: 3 }], [{ text: 'no' }], permission ? [permission.item] : []) === null);
  check('Codex omite una aprobacion sin su pie', readCodexQuestion(approval.slice(0, -1)) === null);
  check('Codex omite una aprobacion sin titulo', readCodexQuestion(approval.slice(1)) === null);
  // Con la terminal baja Codex deja caer la ultima opcion a veces sin marca (§10.23): se completa con la
  // negativa, que Esc contesta sin verla. Los mismos textos que la opcion de verdad, para que la tarjeta no cambie.
  const dropped = readCodexQuestion(approval.slice(0, -2).concat(approval.at(-1)));
  check('Codex completa con la negativa la aprobacion a la que la terminal baja le quito la ultima opcion',
    dropped?.item.options.length === 3 && dropped.item.options[2]?.label === permission?.item.options[2]?.label && dropped.key === permission?.key);
}
// Los menus de la 0.167 medidos (§10.23): las pantallas reales a 120, 74 y 45 columnas, y recortadas. 74 es la CLI de
// la web de escritorio con la consola del pie abierta y 45 la del telefono: a esos anchos el lector de antes no
// reconocia ni `mkdir probe-a`.
{
  const { CODEX_MENU_SCREENS: S } = await import('./fixtures/codex-menu-screens.mjs');
  const { codexScreenStatus } = await import('../src/agents/codex/screen-status.ts');
  const { readCodexQuestion, codexAnswerKeys, CODEX_DENY_LABEL } = await import('../src/agents/codex/question-screen.ts');
  const { parseCodexMenu, codexMenuOpen } = await import('../src/agents/codex/menu-screen.ts');
  const { codexReadyScreen, codexEmptyComposerScreen, codexPermissionComposerScreen } = await import('../src/agents/codex/ready-screen.ts');
  const labels = (card) => card?.item.options.map((option) => option.label) ?? [];
  const YES = 'Yes, proceed (y)';
  const NO = CODEX_DENY_LABEL;
  const PERSIST = /^Yes, and don't ask again for commands that start with `/;
  const full = (name) => {
    const card = readCodexQuestion(S[name].lines);
    return card !== null && card.untouched && card.item.header === 'Approval' && card.item.allowWriteIn === false &&
      card.item.options.length === 3 && labels(card)[0] === YES && PERSIST.test(labels(card)[1] ?? '') && labels(card)[2] === NO &&
      codexScreenStatus(S[name].lines).waitingFor === 'permission prompt';
  };

  // ---- Comando, entero: la opcion 2 se parte con el ancho y la tarjeta sale igual ----
  for (const name of ['cmd-120x32-1', 'cmd-74x22-1', 'cmd-45x30-1', 'cmd-noreason-120x32-1', 'cmd-typ-74x22-1', 'cmd-typ-74x35-1', 'stdin-45x30-1', 'cmd-long-120x32-1', 'cmd-long-120x20-1']) {
    check(`menu ${name}: tarjeta de aprobacion con las tres opciones y espera de permiso`, full(name));
  }
  const widths = ['cmd-120x32-1', 'cmd-74x22-1', 'cmd-45x30-1'].map((name) => readCodexQuestion(S[name].lines));
  check('el mismo comando da la misma tarjeta a 120, 74 y 45 columnas',
    widths.every((card) => card !== null && card.key === widths[0]?.key && card.item.question === widths[0]?.item.question));
  check('el comando partido por el ancho vuelve entero en la tarjeta',
    readCodexQuestion(S['cmd-typ-74x22-1'].lines)?.item.question.includes('$ rg -n "readCodexQuestion|codexScreenStatus" packages/server/src packages/server/scripts -g "*.ts" -g "*.mjs" --max-columns 160') === true &&
    readCodexQuestion(S['cmd-long-120x32-1'].lines)?.item.question.endsWith('Out-String -Width 200') === true &&
    readCodexQuestion(S['cmd-45x30-1'].lines)?.item.question === 'Would you like to run the following command?\n\nEnvironment: local\nReason: Prueba de menu\n$ mkdir probe-a');
  check('sin motivo no se inventa uno',
    readCodexQuestion(S['cmd-noreason-120x32-1'].lines)?.item.question.includes('Reason:') === false);
  // Codex corta tambien despues de un guion o una barra dentro de una palabra: ahi no habia espacio, y ponerlo
  // cambiaria el nombre que se aprueba (medido con la app: `mkdir probe- s1`).
  const cutAfterHyphen = [
    '  Would you like to run the following command?', '',
    '  $ mkdir probe-', '  s1', '',
    '› 1. Yes, proceed (y)',
    "  2. Yes, and don't ask again for commands that start with `mkdir probe-",
    '     s1` (p)',
    '  3. No, and tell Codex what to do differently (esc)', '',
    '  Press enter to confirm or esc to cancel',
  ];
  const hyphenCard = readCodexQuestion(cutAfterHyphen);
  check('un comando cortado despues de un guion vuelve sin un espacio de mas',
    hyphenCard?.item.question.endsWith('$ mkdir probe-s1') === true && hyphenCard.item.options[1]?.label.endsWith('`mkdir probe-s1` (p)') === true);
  check('una ruta cortada despues de una barra tambien',
    labels(readCodexQuestion(S['cmd-typ-120x16-1'].lines))[1]?.includes('packages/server/src packages/server/scripts') === true);
  check('pero un corte entre palabras conserva su espacio',
    readCodexQuestion(cutAfterHyphen.map((row) => row.replace('$ mkdir probe-', '$ git log --oneline').replace(/^ {2}s1$/, '  main')))?.item.question.endsWith('$ git log --oneline main') === true);

  // ---- Comando recortado por la terminal baja: solo lo completo, mas la negativa que Esc contesta ----
  const clipped = {
    'cmd-long-45x30-1': 'el menu sigue abajo (↓) y la opcion 2 llega cortada',
    'cmd-long-50x17-1': 'la opcion 2 llega cortada',
    'cmd-long-120x14-1': 'la opcion 2 llega cortada, sin marca',
    'cmd-typ-74x14-1': 'la opcion 2 llega cortada',
  };
  for (const [name, why] of Object.entries(clipped)) {
    const card = readCodexQuestion(S[name].lines);
    check(`menu recortado ${name} (${why}): Yes y la negativa, sin la etiqueta cortada`,
      same(labels(card), [YES, NO]) && card?.untouched === true && codexScreenStatus(S[name].lines).activity === 'waiting');
  }
  for (const name of ['cmd-typ-120x16-1', 'cmd-typ-120x12-1']) {
    const card = readCodexQuestion(S[name].lines);
    check(`menu recortado ${name}: la opcion 2 completa se ofrece y la 3 se agrega`,
      card?.item.options.length === 3 && PERSIST.test(labels(card)[1] ?? '') && labels(card)[2] === NO);
  }
  check('el menu recortado se ve como recortado', parseCodexMenu(S['cmd-long-45x30-1'].lines)?.moreBelow === true && parseCodexMenu(S['cmd-typ-120x16-1'].lines)?.moreBelow === true);
  check('contestar la negativa que la pantalla no muestra es Esc; las demas, flechas y Enter',
    same(codexAnswerKeys([{ multiSelect: false, optionCount: 2 }], [[1]], readCodexQuestion(S['cmd-long-45x30-1'].lines)?.item ? [readCodexQuestion(S['cmd-long-45x30-1'].lines).item] : []), ['\x1b']) &&
    same(codexAnswerKeys([{ multiSelect: false, optionCount: 2 }], [[0]], [readCodexQuestion(S['cmd-long-45x30-1'].lines).item]), ['\r']) &&
    same(codexAnswerKeys([{ multiSelect: false, optionCount: 3 }], [[1]], [readCodexQuestion(S['cmd-typ-120x16-1'].lines).item]), ['\x1b[B', '\r']));

  // ---- Editar archivos ----
  for (const name of ['patch-120x32-1', 'patch-74x22-1', 'patch-45x30-1', 'patch-big-120x32-1', 'patch-update-120x32-1']) {
    const card = readCodexQuestion(S[name].lines);
    check(`menu ${name}: edicion con tres opciones`,
      card !== null && card.untouched && card.item.question.startsWith('Would you like to make the following edits?') &&
      same(labels(card), [YES, "Yes, and don't ask again for these files (a)", NO]) &&
      codexScreenStatus(S[name].lines).waitingFor === 'permission prompt');
  }
  check('la edicion lista cada archivo en su renglon, tambien cuando la ruta cae en el renglon de abajo',
    readCodexQuestion(S['patch-big-120x32-1'].lines)?.item.question.split('\n').filter((line) => line.startsWith('Destination:')).length === 3 &&
    readCodexQuestion(S['patch-45x30-1'].lines)?.item.question.includes('Description: Apply proposed file edits\nDestination: C:\\work\\project\\notas.txt') === true);

  // ---- Entrada a una terminal: dos opciones ----
  for (const name of ['stdin-120x32-2', 'stdin-74x22-2', 'stdin-45x30-2']) {
    const card = readCodexQuestion(S[name].lines);
    check(`menu ${name}: entrada a una terminal con dos opciones`,
      card !== null && card.untouched && same(labels(card), [YES, NO]) &&
      /^Would you like to send input to terminal \d+\?/.test(card.item.question) && card.item.question.includes('Input: "Get-Date\\n"') &&
      codexScreenStatus(S[name].lines).waitingFor === 'permission prompt');
  }

  // ---- Herramienta MCP: cuatro opciones con descripcion, tambien partidas en dos columnas ----
  const MCP = ['Allow', 'Allow for this session', 'Always allow', 'Cancel'];
  for (const name of ['mcp-120x32-1', 'mcp-74x22-1', 'mcp-45x30-1']) {
    const card = readCodexQuestion(S[name].lines);
    check(`menu ${name}: herramienta MCP con sus cuatro opciones`,
      card !== null && card.untouched && same(labels(card), MCP) && card.item.question === 'Allow the probe MCP server to run tool "hello"?\n\nwho: mundo' &&
      card.item.options[1]?.description === 'Run the tool and remember this choice for this session' &&
      codexScreenStatus(S[name].lines).waitingFor === 'permission prompt');
  }
  const mcpBase = S['mcp-120x32-1'].lines;
  const mcpTouched = mcpBase.map((line) => line.replace('Field 1/1', 'Field 1/1 (1 required unanswered)').replace(/^(\s*)› 1\./, '$1  1.').replace(/^(\s*)  2\./, '$1› 2.'));
  const mcpFirst = readCodexQuestion(mcpBase);
  const mcpMoved = readCodexQuestion(mcpTouched);
  check('MCP: tocar la lista en la solapa CLI no cambia la pregunta pero la deja tocada',
    mcpFirst !== null && mcpMoved !== null && mcpFirst.key === mcpMoved.key && mcpFirst.untouched && !mcpMoved.untouched);

  // ---- Plan ----
  for (const name of ['plan-120x32-1', 'plan-74x22-1', 'plan-45x30-1']) {
    const card = readCodexQuestion(S[name].lines);
    check(`menu ${name}: implementar el plan`,
      card !== null && card.untouched && card.item.header === 'Plan' && card.item.question === 'Implement this plan?' &&
      same(labels(card), ['Yes, implement this plan', 'Yes, clear context and implement', 'No, stay in Plan mode']) &&
      codexScreenStatus(S[name].lines).waitingFor === 'input needed');
  }
  check('contestar el plan: la tercera opcion es dos flechas y Enter, no Esc',
    same(codexAnswerKeys([{ multiSelect: false, optionCount: 3 }], [[2]], [readCodexQuestion(S['plan-45x30-1'].lines).item]), ['\x1b[B', '\x1b[B', '\r']));

  // ---- La pregunta del modelo, que ya se leia a 120 columnas ----
  for (const name of ['question-120x32-1', 'question-74x22-1', 'question-45x30-1']) {
    const card = readCodexQuestion(S[name].lines);
    check(`menu ${name}: pregunta del modelo, con el pie partido a 45 columnas`,
      card !== null && card.untouched && card.item.header === 'Question 1/1' && card.item.question === 'Que base usaremos?' &&
      same(labels(card), ['PostgreSQL', 'SQLite']) && codexScreenStatus(S[name].lines).waitingFor === 'input needed');
  }

  // ---- Los dialogos sin tarjeta: esperan, y nada que se escriba debe caer adentro ----
  for (const name of ['fullaccess-120x32-1', 'fullaccess-45x30-1', 'workspace-120x32-1']) {
    const status = codexScreenStatus(S[name].lines);
    check(`dialogo ${name}: espera una respuesta, sin tarjeta, y no deja la caja lista`,
      status.activity === 'waiting' && status.waitingFor === 'dialog open' && readCodexQuestion(S[name].lines) === null &&
      codexMenuOpen(S[name].lines) && !codexReadyScreen(S[name].lines) && !codexEmptyComposerScreen(S[name].lines) &&
      !codexPermissionComposerScreen(S[name].lines) && !codexPermissionComposerScreen(S[name].lines, false));
  }
  check('el dialogo de acceso completo ya no se ve como libre aunque la caja se vea debajo',
    S['fullaccess-120x32-1'].lines.some((line) => /Ask Codex to do anything/.test(line)) && codexScreenStatus(S['fullaccess-120x32-1'].lines).activity === 'waiting');
  check('la aprobacion de permisos (flag apagado) espera como permiso pero no tiene tarjeta',
    codexScreenStatus(S['perms-120x32-1'].lines).waitingFor === 'permission prompt' && readCodexQuestion(S['perms-120x32-1'].lines) === null);

  // ---- La pantalla emulada despues de achicar el ancho (§10.23): xterm conserva lo que caia mas alla ----
  {
    const { createPtyScreen } = await import('../src/pty-screen.ts');
    // Una pantalla de 74 columnas con el pie del menu y, mas a la derecha, texto de una pantalla anterior.
    const screen = createPtyScreen(74, 4, '\x1b[3;3HPress enter to confirm or esc to cancel\x1b[3;50Hsomething went wrong');
    // Leer primero: la escritura del replay es asincrona, y sin esperarla el cambio de ancho llegaria antes que el texto.
    const wide = await screen.lines();
    screen.resize(45, 4);
    const lines = await screen.lines();
    screen.dispose();
    check('la linea ancha de partida si trae el texto de mas (si no, el caso no prueba nada)', wide[2]?.includes('something went wrong') === true);
    check('al achicar el ancho la pantalla emulada no conserva el texto que cae mas alla de la ultima columna',
      lines.every((line) => line.length <= 45) && lines[2] === '  Press enter to confirm or esc to cancel');
    check('y el pie del menu se sigue reconociendo despues de achicar el ancho', codexMenuOpen(lines) && codexScreenStatus(lines).activity === 'waiting');
  }

  // ---- Lo que no es un menu sigue sin serlo ----
  const answer = ['• Opciones:', '  1. PostgreSQL', '  2. SQLite', '', '› Ask Codex to do anything', '', '  ? for shortcuts'];
  check('una lista numerada en la respuesta del asistente no es un menu', parseCodexMenu(answer) === null && codexScreenStatus(answer).activity === 'idle' && readCodexQuestion(answer) === null);
  check('la marca de una opcion no se toma por la caja', codexScreenStatus(['› 1. Algo', '  ? for shortcuts']).activity === 'unknown');
  check('la caja lista de siempre sigue lista', codexReadyScreen(['', '› Ask Codex to do anything', '', '  ? for shortcuts']) === true);

  // ---- Lo que se parece a un menu pero no tiene su forma medida no se lee (cada familia pide la suya) ----
  const rename = (lines, from, to) => lines.map((line) => line.replace(from, to));
  check('un plan con otras opciones no se toma por el plan', readCodexQuestion(rename(S['plan-120x32-1'].lines, 'Yes, implement this plan', 'Do something else')) === null);
  check('una aprobacion cuya primera opcion no es "Yes, proceed" no se lee', readCodexQuestion(rename(S['cmd-120x32-1'].lines, 'Yes, proceed (y)', 'Run it (y)')) === null);
  check('una herramienta MCP sin "Cancel" al final no se lee', readCodexQuestion(rename(S['mcp-120x32-1'].lines, 'Cancel', 'Ignore')) === null);
  check('una pregunta a la que le falta la opcion 1 no se lee: el numero elegiria otra opcion',
    readCodexQuestion(S['question-120x32-1'].lines.filter((line) => !/1\. PostgreSQL/.test(line))) === null);
  check('una pregunta sin "None of the above" al final no se lee', readCodexQuestion(rename(S['question-120x32-1'].lines, 'None of the above', 'Something else')) === null);

  // ---- Tocado, cambiado o movido: nada se contesta ----
  const move = (lines) => lines.map((line) => line.replace(/^(\s*)› 1\./, '$1  1.').replace(/^(\s*)  2\./, '$1› 2.'));
  check('una aprobacion con la marca movida a otra opcion queda tocada', readCodexQuestion(move(S['cmd-74x22-1'].lines))?.untouched === false && readCodexQuestion(move(S['patch-45x30-1'].lines))?.untouched === false);
  const scrolled = S['cmd-74x22-1'].lines.filter((line) => !/^\s*›? ?1\. Yes, proceed/.test(line));
  check('si la opcion 1 ya no se ve (alguien bajo la lista) no hay tarjeta', readCodexQuestion(scrolled) === null);
}
// El pie de la caja (§10.27), con las pantallas medidas de la 0.172. Desde la 0.170 la linea `modelo · carpeta · titulo`
// se parte en varias filas, y se puede cambiar o apagar con `/statusline`: con una carpeta de ruta larga, o en un
// telefono, la app decia "no se reconoce la pantalla" o "Codex tiene algo escrito" y no le mandaba nada.
{
  const { CODEX_FOOTER_SCREENS: F, CODEX_DIALOG_SCREENS: D } = await import('./fixtures/codex-footer-screens.mjs');
  const { CODEX_MENU_SCREENS: MENUS } = await import('./fixtures/codex-menu-screens.mjs');
  const { parseCodexMenu } = await import('../src/agents/codex/menu-screen.ts');
  const { composerFoot, composerRow, showsWritten } = await import('../src/agents/codex/composer-box.ts');
  const { codexScreenStatus } = await import('../src/agents/codex/screen-status.ts');
  const { readCodexDraftBox } = await import('../src/agents/codex/draft-box.ts');
  const { codexReadyScreen, codexEmptyComposerScreen, codexPermissionComposerScreen } = await import('../src/agents/codex/ready-screen.ts');
  const EMPTY = ['empty', 'plan', 'afterTurn', 'shortcuts', 'escHint'];
  const each = (test) => Object.entries(F)
    .flatMap(([group, states]) => Object.entries(states).filter(([state]) => state !== 'browsing').map(([state, screen]) => [`${group}.${state}`, state, screen]))
    .filter(([name, state, screen]) => !test(state, screen, name)).map(([name]) => name);
  const none = (names, label) => check(label, names.length === 0, names.join(', '));
  /** Lo escrito con una linea de estado propia, o mas alto que la pantalla: el pie no dice nada que se conozca, o no esta. */
  const ODD = new Set(['own74.typed', 'own74.typedLines', 'own74.command', 'own74.bigPaste', 'own74.typedWrapped', 'own74.typedHalf',
    'long45.typedTall', 'low74.typedHalf', 'low74.typedTall', 'short74.typedTall', 'own74.typedTall', 'off74.typedTall']);

  // ---- Los fixtures tienen lo que cada caso necesita: si no, no probarian nada ----
  const split = F.long45.typed.lines.filter((line) => /AppData|Online Store|checkout/.test(line));
  check('F1 el fixture de la carpeta larga trae la linea de estado partida en filas, sin ` · carpeta` en ninguna',
    split.length === 3 && !F.long45.typed.lines.some((line) => /·\s+[~A-Z]/.test(line)), JSON.stringify(split));
  check('F1 el de la linea propia no nombra ni atajos ni carpeta al escribir',
    !/for shortcuts|for agents|[~\\]/.test(F.own74.typed.lines.join('\n')) && /Context 100% left/.test(F.own74.typed.lines.join('\n')));
  check('F1 el de un mensaje mas alto que la pantalla no trae ningun pie', !/GPT-6|AppData/.test(F.long45.typedTall.lines.join('\n')) && /linea 36/.test(F.long45.typedTall.lines.join('\n')));

  // ---- El pie: el ultimo bloque de filas, aparte de la caja por un renglon en blanco ----
  const foot = (screen) => composerFoot(screen.lines, composerRow(screen.lines));
  none(each((state, screen, name) => (foot(screen)?.known === true) !== ODD.has(name)), 'F2 el pie se reconoce en todas las pantallas medidas, salvo donde no dice nada conocido');
  check('F2 empieza en la linea de estado, tambien partida: ni una fila de ella queda en la caja',
    /GPT-6-Luna default ·$/.test(F.long45.typed.lines[foot(F.long45.typed)?.row] ?? '') && foot(F.long45.typed).row === 26 &&
      /GPT-6-Luna default ·$/.test(F.long45.empty.lines[foot(F.long45.empty)?.row] ?? ''));
  check('F2 una linea propia se ubica igual, y se dice que no se conoce', foot(F.own74.typed)?.known === false && /Context 100% left/.test(F.own74.typed.lines[foot(F.own74.typed).row]));
  check('F2 con la linea de estado apagada lo dice lo que queda a la derecha', foot(F.off74.typed)?.known === true);
  check('F2 un texto que parece un pie, adentro de la caja, no lo es',
    foot(F.long45.typedLikeFooter)?.row > composerRow(F.long45.typedLikeFooter.lines) + 1 && /GPT-6-Luna/.test(F.long45.typedLikeFooter.lines[foot(F.long45.typedLikeFooter).row]));
  check('F2 sin renglon en blanco en el medio no hay pie aparte: es lo escrito', composerFoot(['› linea 1', '  linea 2', '  linea 3'], 0) === null);
  check('F2 mas de cuatro filas seguidas no son el pie de Codex', composerFoot(['› hola', '', '  a', '  b', '  c', '  d', '  e'], 0) === null);
  const known = (...rows) => composerFoot(['› hola', '', ...rows.map((row) => `  ${row}`)], 0)?.known === true;
  const unknown = ['? for shortcuts', '← for agents', '? / esc close', 'tab to queue message', 'esc again to edit previous message', 'ctrl + c again to quit', 'Plan mode',
    '⚠ 1 warning · f2 to view', '⚠ 2 warnings · /warnings to view', '⚠ 1 · f2', '⚠ 12', '42% context left'].filter((row) => !known('Context 100% left', row));
  none(unknown, 'F2 cada cosa que Codex escribe ahi alcanza sola, debajo de una linea de estado que no dice nada');
  check('F2 (control) y esa linea sola no alcanza', !known('Context 100% left') && !known('Context 100% left', 'otra cosa'));
  const nowhere = ['~\\Projects\\web', 'GPT-6-Luna default · ~', 'GPT-6-Luna default · ~ · titulo del hilo', '/home/ana/web', 'GPT-6-Luna default · \\\\servidor\\proyectos\\web'].filter((row) => !known(row));
  none(nowhere, 'F2 la carpeta, este donde este: sola, la del usuario, con el titulo detras o en la red');
  check('F2 y con el punto que la separa caido en otra fila', known('GPT-6-Luna default', '· C:\\Projects\\web') && known('GPT-6-Luna default ·', 'C:\\Projects\\web'));
  check('F2 nombrada en medio de un texto no cuenta', !known('Codex va a leer C:\\Projects\\web y nada mas'));

  // ---- El estado ----
  none(each((state, screen, name) => {
    const expected = /^working/.test(state) ? 'busy' : ODD.has(name) ? 'unknown' : 'idle';
    return codexScreenStatus(screen.lines).activity === expected;
  }), 'F3 el estado: libre con el pie de Codex, trabajando con su aviso, y sin reconocer solo donde el pie no dice nada');
  check('F3 un primer mensaje que empieza con "1." no se toma por la opcion de un menu', codexScreenStatus(F.cases110.typedNumbered.lines).activity === 'idle');
  check('F3 con la vista de volver atras abierta no esta libre: lo pegado perdia sus primeras letras (`hjkl` son teclas ahi)',
    ['cases110', 'long45', 'own74', 'off74'].every((group) => codexScreenStatus(F[group].browsing.lines).activity === 'unknown'));
  check('F3 y ya cerrada, si', codexScreenStatus(F.cases110.pasteOverBrowsing.lines).activity === 'idle');

  // ---- Lo que hay escrito en la caja ----
  none(each((state, screen, name) => {
    const box = readCodexDraftBox(screen.clean);
    if (ODD.has(name)) return box === null;
    return box !== null && box.text === !(EMPTY.includes(state) || state === 'working');
  }), 'F4 la caja: vacia o con texto en todas, y sin leer donde no se sabe');

  // ---- Lista para un mensaje programado o una nota, y para el comando de permisos ----
  none(each((state, screen) => codexReadyScreen(screen.lines) === EMPTY.includes(state)), 'F5 lista: con la caja vacia y nada mas, tambien en un telefono con plan o con un aviso');
  none(each((state, screen) => codexEmptyComposerScreen(screen.lines) === EMPTY.includes(state)), 'F5 y vacia, lo mismo');
  none(each((state, screen) => codexPermissionComposerScreen(screen.lines) === (EMPTY.includes(state) || state === 'working')), 'F5 los permisos se piden con la caja vacia, tambien trabajando');
  check('F5 con la vista de volver atras no esta lista, aunque debajo se vea la caja vacia',
    ['cases110', 'long45', 'own74', 'off74'].every((group) => !codexReadyScreen(F[group].browsing.lines) && !codexPermissionComposerScreen(F[group].browsing.lines)));
  const busyAbove = F.long45.working.lines;
  const working = busyAbove.findIndex((line) => /esc to interrupt/.test(line));
  const queued = [...busyAbove.slice(5, working + 1), '  • uno en cola', '  • otro en cola', '  • y otro mas', ...busyAbove.slice(working + 1)];
  check('F5 un pie de cuatro filas no esconde el aviso de que esta trabajando',
    working > 0 && codexReadyScreen(queued.filter((line) => !/^› /.test(line) || /Ask Codex/.test(line))) === false);

  // ---- Un dialogo no es la caja ----
  check('F6 ningun menu medido se toma por la caja', Object.entries(MENUS).every(([, { lines }]) => codexScreenStatus(lines).activity === 'waiting' && readCodexDraftBox(lines) === null && !codexReadyScreen(lines)));
  const free = Object.entries(D.inline74).filter(([, { lines, clean }]) => codexScreenStatus(lines).activity === 'idle' || readCodexDraftBox(clean) !== null || codexReadyScreen(lines));
  none(free.map(([name]) => name), 'F6 ningun otro dialogo tampoco');
  // Su `esc cancel` se leia como el arranque de Codex: ocupado, y un mensaje caia adentro. A 45 columnas el pie va en dos filas (medido).
  const toggles = { ...Object.fromEntries(['statusline', 'title', 'experimental'].map((name) => [name, D.inline74[name].lines])),
    'statusline a 45': ['  Configure Status Line', '', '› [x] model', '  [ ] current-dir', '', '  space toggle · ←/→ reorder · enter save ·', '  esc cancel'] };
  none(Object.entries(toggles).filter(([, lines]) => { const { activity, waitingFor } = codexScreenStatus(lines); return activity !== 'waiting' || waitingFor !== 'dialog open'; }).map(([name]) => name),
    'F6 /statusline, /title y /experimental: hay un dialogo abierto');
  /*
    Desde la 0.166 las confirmaciones flotan en el centro, de 72 columnas como mucho: la conversacion queda a los lados y
    la caja debajo, con su pie. Con "Enable full access?" abierto la app veia a Codex libre: un "1" del mensaje elegia
    "Yes, continue anyway", y sin el, su Enter contestaba y el mensaje se perdia.
  */
  const floating = Object.entries(D).filter(([group]) => group !== 'inline74').flatMap(([group, states]) => Object.entries(states).map(([state, screen]) => [`${group}.${state}`, screen]));
  const shared = ['floating90', 'floating120'].map((group) => D[group].fullaccess.lines);
  check('F6 (control) hay dialogos centrados que comparten el renglon de su pie con la conversacion, y dejan la caja con el suyo',
    shared.every((lines) => lines.some((line) => /\S.*\s{2}enter select · esc back/.test(line)) && !lines.some((line) => /^\s*enter select · esc back\s*$/.test(line)) && composerFoot(lines, composerRow(lines))?.known === true));
  /** Lo que se ve mal de una pantalla con un dialogo: null si nada. */
  const asFree = (lines) => {
    const { activity, waitingFor } = codexScreenStatus(lines);
    if (activity !== 'waiting' || waitingFor !== 'dialog open') return `${activity} ${waitingFor}`;
    return codexReadyScreen(lines) || codexEmptyComposerScreen(lines) || codexPermissionComposerScreen(lines) ? 'lista' : null;
  };
  const wrongOnes = (cases) => cases.flatMap(([name, lines]) => { const wrong = asFree(lines); return wrong === null ? [] : [`${name}: ${wrong}`]; });
  none(wrongOnes(floating.map(([name, { lines }]) => [name, lines])), 'F6 con un dialogo centrado Codex espera, y no se le escribe nada');
  const over = D.floating74.memories.lines;
  const hint = over.findIndex((line) => /enter select · esc back/.test(line));
  const beside = (left, right = '') => over.with(hint, `${left.padEnd(2)}${over[hint].trimEnd().slice(2).padEnd(70)}${right}`);
  none(wrongOnes([...['•', '›', '──', '■', '└', 'co', '1.'].map((left) => [left, beside(left)]), ['co a los dos lados', beside('co', 'co')], ['co a la derecha', beside('', 'co')]]),
    'F6 tampoco con lo que asoma por sus dos columnas de margen');
  // La conversacion habla de una aprobacion, y sus renglones y los del dialogo forman juntos un menu entero: 1, 2 y 3.
  const quoted = [...D.floating120.fullaccess.lines];
  const left = (row, text) => { quoted[row] = `${text.padEnd(24)}${quoted[row].slice(24)}`; };
  quoted[10] = '  Would you like to run the following command?';
  quoted[11] = '';
  quoted[12] = '  $ mkdir algo';
  left(18, '  1. Yes, proceed (y)');
  left(22, '  3. No (esc)');
  const mixed = parseCodexMenu(quoted);
  check('F6 de un dialogo que comparte sus renglones no se lee mas que eso: ninguna tarjeta sale de la conversacion que asoma',
    mixed?.kind === 'dialog' && mixed.title === '' && mixed.options.length === 0 && mixed.selected === 0, JSON.stringify(mixed));
  const alone = parseCodexMenu(quoted.map((line, row) => (row === 23 ? `${''.padEnd(26)}enter select · esc back` : line)));
  check('F6 (control) con el pie solo en su renglon, esa pantalla si se lee como una aprobacion', alone?.kind === 'command' && alone.options.length === 3, JSON.stringify(alone));
  const saying = (text) => F.short74.empty.lines.with(12, `  ${text}`);
  check('F6 el agente que nombra esas teclas en medio de una frase no abre ningun dialogo',
    F.short74.empty.lines[12] === '' && ['Con enter select · esc back sales de ahi', 'el pie dice "enter select · esc back"', 'enter select · esc back y listo'].every((text) => codexScreenStatus(saying(text)).activity === 'idle'));
  check('F6 la casilla elegida de un menu que no se conoce no es la caja', codexScreenStatus(['› [x] algo', '', '  GPT-6-Luna · a', '  b', '  c', '  d', '  modelo · C:\\web']).activity === 'unknown');

  // ---- Lo que se acaba de escribir, a la vista en la caja ----
  const LINES = (count) => Array.from({ length: count }, (_, index) => `linea ${index + 1}`).join('\n');
  const WORDS = (count) => Array.from({ length: count }, (_, index) => `palabra${index}`).join(' ');
  check('F7 con una linea de estado propia, la caja muestra lo pegado',
    showsWritten(F.own74.typed.clean, ['hola que tal']) && showsWritten(F.own74.typedLines.clean, ['primera linea\n\ntercera linea, despues de una en blanco']) &&
      showsWritten(F.own74.typedWrapped.clean, [`${WORDS(60)} · fin`]));
  check('F7 un mensaje mas alto que la pantalla se reconoce por la parte que se ve',
    showsWritten(F.long45.typedTall.clean, [LINES(36)]) && showsWritten(F.own74.typedTall.clean, [LINES(40)]) && showsWritten(F.low74.typedTall.clean, [LINES(19)]));
  check('F7 lo largo, que Codex resume, tambien', showsWritten(F.own74.bigPaste.clean, [WORDS(200)]));
  check('F7 sin pie a la vista, el ultimo parrafo tambien es de lo escrito', showsWritten(['› a', '', '', '', '', '  b'], ['a\n\n\n\n\nb']));
  check('F7 otro texto no', !showsWritten(F.own74.typed.clean, ['hola que tal estas']) && !showsWritten(F.own74.typed.clean, ['algo distinto']) && !showsWritten(F.long45.typedTall.clean, [WORDS(200)]));
  check('F7 ni una parte corta: podria ser la opcion de un dialogo', !showsWritten(['› Yes', '', '  algo que no se conoce'], ['Yes, hazlo asi']) && showsWritten(['› Yes', '', '  algo que no se conoce'], ['Yes.']));
  check('F7 ni la caja vacia', !showsWritten(F.own74.empty.clean, ['hola que tal']) && !showsWritten(['› ', '', '  algo'], ['👍']));
  check('F7 solo simbolos: los mismos', showsWritten(['› 👍', '', '  algo'], ['👍']) && !showsWritten(['› ?', '', '  algo'], ['👍']) && showsWritten(['› ¿?', '', '  algo'], ['¿?']));
  check('F7 una imagen se ve como su etiqueta, sola o con el texto detras',
    showsWritten(['› [Image #1]', '', '  algo'], ['C:\\tmp\\uno.png']) && showsWritten(['› [Image #1] [Image #2] que ves', '', '  algo'], ['C:\\tmp\\uno.png', 'C:\\tmp\\dos.png', 'que ves']) &&
      showsWritten(['› [Image #1] que ves [Image', '  #2]', '', '  algo'], ['C:\\tmp\\uno.png', 'que ves']) && !showsWritten(['› [Image #1] borralo todo', '', '  algo'], ['C:\\tmp\\uno.png', 'que ves']));
  check('F7 y si Codex no la adjunta, su ruta delante del texto', showsWritten(['› C:\\tmp\\uno.png que ves', '', '  algo'], ['C:\\tmp\\uno.png', 'que ves']));
  check('F7 un mensaje que empieza con "1." o trae una linea con la marca de la caja',
    showsWritten(['› 1. Revisa el titulo', '  2. No hagas nada', '', '  algo'], ['1. Revisa el titulo\n2. No hagas nada']) &&
      showsWritten(['› mira lo que dice Codex:', '  › 1. Yes, proceed', '', '  algo'], ['mira lo que dice Codex:\n› 1. Yes, proceed']));
  check('F7 la marca atenuada de un mensaje ya mandado no es la caja: sin lo atenuado no esta',
    !/^›/m.test(F.long45.browsing.clean.join('\n')) && !showsWritten(F.long45.browsing.clean, ['Ask Codex to do anything']));
  check('F7 ningun menu ni dialogo muestra lo pegado',
    Object.values(MENUS).every(({ lines }) => !showsWritten(lines, ['haz algo, por favor'])) && Object.values(D).flatMap((states) => Object.values(states)).every(({ clean }) => !showsWritten(clean, ['hola que tal'])));
}
/*
  El cableado de los permisos (§10.27): la caja vacia se mira una sola vez, antes de escribir. Con el comando ya escrito
  decide la guarda de siempre, que espera mientras Codex lo dibuja: mirar otra vez dejaba "› /" en la caja, sin su Enter,
  en una PC ocupada.
*/
{
  const socket = await (await import('node:fs/promises')).readFile(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
  const picker = socket.slice(socket.indexOf("case 'agent.codexPermissions'"), socket.indexOf("case 'agent.mode'"));
  check('F8 el selector de permisos mira la caja vacia solo antes de escribir',
    /if \(written\.length === 0 && !\(await emptyBox\(\)\)\) \{ reason = 'not-ready'; return false; \}/.test(picker) && picker.split('codexPermissionComposerScreen(').length === 2);
  check('F8 y le pasa a la guarda de siempre lo que ya escribio', /if \(normalGuard !== undefined && !\(await normalGuard\(written\)\)\) \{/.test(picker));
  check('F8 frenado porque la pantalla no se reconoce, dice que Codex no esta lista y no que hay una herramienta abierta', /const notReady = [^;]*plan\.stoppedByUnknownActivity\(\);\s+reason = [^;]*notReady \? 'not-ready'/.test(picker));
}
// La tarjeta de la pregunta de Codex debe caducar al cerrarse la TUI o cambiar
// la sesion; una tarjeta anterior nunca puede contestar la sesion siguiente.
{
  const { EventEmitter } = await import('node:events');
  const { ConversationHub } = await import('../src/conversation-hub.ts');
  const { CodexScreenStatus } = await import('../src/agents/codex/screen-status.ts');
  const { createCodexScreenQuestions, readCodexQuestion } = await import('../src/agents/codex/question-screen.ts');
  const { questionCardLock } = await import('../../web/src/live-question-ui.ts');
  const session1 = '019e0000-0000-7000-8000-000000000094';
  const session2 = '019e0000-0000-7000-8000-000000000095';
  const terminalId = 'codex-question';
  const questionScreen = [
    'Question 1/1 (1 unanswered)',
    'Que base usaremos?',
    '› 1. PostgreSQL         Existente',
    '  2. SQLite             Local',
    '  3. None of the above  Optionally, add details in notes (tab)',
    'tab to add notes | enter to submit answer | esc to interrupt',
  ];
  let screenLines = questionScreen;
  let disposedScreens = 0;
  let descriptor = {
    terminalId, kind: 'agent', cwd: work, agent: 'codex', sessionId: session1,
    label: terminalId, resumed: false, createdAt: 0, alive: true, exitCode: null, sleeping: false,
  };
  const status = new CodexScreenStatus();
  const registry = new EventEmitter();
  registry.get = (id) => id === terminalId ? descriptor : null;
  registry.launchedAtOf = (id) => id === terminalId ? 100 : null;
  registry.watchScreen = () => ({
    lines: async () => [...screenLines],
    dispose: () => { disposedScreens += 1; },
  });
  const makeFollower = () => ({
    label: 'codex-rollout',
    start: async () => undefined,
    poll: async () => ({ reset: false, added: [], turns: [], plans: [], parts: [] }),
    getState: () => 'live',
    getUsage: () => ({ ...shared.EMPTY_CONTEXT_USAGE }),
    getPermissionMode: () => null,
    getTail: () => ({ events: [], hasMore: false }),
    getPageBefore: () => ({ events: [], hasMore: false }),
    getPlanFiles: () => [],
    readImage: async () => null,
    noticeChange: () => true,
    hasOpenToolCall: () => false,
  });
  const adapter = {
    id: 'codex',
    capabilities: { ...shared.NO_CAPABILITIES, sessionIdAtLaunch: false, questionCards: true },
    status,
    screenQuestions: createCodexScreenQuestions(),
    history: { follow: () => makeFollower(), plans: null },
  };
  const hub = new ConversationHub(registry, {
    get: (id) => id === 'codex' ? { adapter, location: null } : null,
  });
  const resets = [];
  hub.on('reset', (id) => resets.push({ id, snapshot: hub.getSnapshot(id) }));
  await hub.subscribe(terminalId);
  status.set(session1, { activity: 'waiting', waitingFor: 'input needed' });
  const firstShown = await waitFor(() => hub.getLiveQuestion(terminalId) !== null);
  const firstId = hub.getLiveQuestion(terminalId)?.toolUseId;
  check('Codex publica la pregunta completa mientras la TUI espera',
    firstShown && firstId?.startsWith('screen-') === true &&
      hub.getLiveQuestion(terminalId)?.questions[0]?.options[1]?.label === 'SQLite');
  check('Codex vuelve a leer la pantalla antes de aceptar la respuesta',
    firstId !== undefined && await hub.verifyLiveQuestion(terminalId, firstId) === 'ok');

  screenLines = ['› Ask Codex to do anything', '? for shortcuts'];
  status.set(session1, { activity: 'idle', waitingFor: null });
  const closed = await waitFor(() => hub.getLiveQuestion(terminalId) === null);
  check('Codex invalida la tarjeta al cancelar o contestar la pregunta en la TUI',
    closed && firstId !== undefined && await hub.verifyLiveQuestion(terminalId, firstId) === 'gone' && disposedScreens === 1);
  check('La interfaz bloquea una pregunta del proceso anterior',
    questionCardLock({ questionCards: true, cliOpen: true, launchedAt: 100 }, 99) === 'closed');

  screenLines = questionScreen;
  status.set(session1, { activity: 'waiting', waitingFor: 'input needed' });
  const beforeChange = await waitFor(() => hub.getLiveQuestion(terminalId) !== null);
  const staleId = hub.getLiveQuestion(terminalId)?.toolUseId;
  descriptor = { ...descriptor, sessionId: session2 };
  registry.emit('session', terminalId, session2);
  const reset = await waitFor(() => resets.length === 1);
  check('Cambiar la sesion limpia la tarjeta vieja del reset',
    beforeChange && reset && resets[0]?.snapshot?.sessionId === session2 &&
      resets[0]?.snapshot?.liveQuestion === null && staleId !== undefined &&
      await hub.verifyLiveQuestion(terminalId, staleId) === 'gone' && disposedScreens === 2);

  status.set(session2, { activity: 'waiting', waitingFor: 'input needed' });
  const afterChange = await waitFor(() => hub.getLiveQuestion(terminalId) !== null);
  check('La tarjeta de la sesion nueva recibe un id distinto',
    afterChange && hub.getLiveQuestion(terminalId)?.toolUseId !== staleId);

  const approvalMarker = String.fromCodePoint(0x203a);
  screenLines = [
    'Would you like to run the following command?',
    'Environment: local',
    'Reason: Ejecutar prueba',
    '$ echo prueba',
    `${approvalMarker} 1. Yes, proceed (y)`,
    '2. Yes, and don\'t ask again for commands that start with `echo prueba` (p)',
    '3. No, and tell Codex what to do differently (esc)',
    'Press enter to confirm or esc to cancel',
  ];
  status.set(session2, { activity: 'waiting', waitingFor: 'permission prompt' });
  const approvalShown = await waitFor(() => hub.getLiveQuestion(terminalId)?.questions[0]?.header === 'Approval');
  const approvalId = hub.getLiveQuestion(terminalId)?.toolUseId;
  check('Codex publica el comando y las tres decisiones exactas de aprobacion',
    approvalShown && approvalId !== undefined && hub.getLiveQuestion(terminalId)?.questions[0]?.options.length === 3,
    JSON.stringify({ waitingFor: hub.getWaitingFor(terminalId), read: readCodexQuestion(screenLines), live: hub.getLiveQuestion(terminalId) }));
  const approvalCheck = approvalId === undefined ? 'no-id' : await hub.verifyLiveQuestion(terminalId, approvalId);
  check('Codex revalida la aprobacion completa antes de responder', approvalCheck === 'ok', approvalCheck);
  screenLines = screenLines.map((line) => line.startsWith(`${approvalMarker} 1.`)
    ? line.replace(`${approvalMarker} `, '  ')
    : line.replace(/^2\./, `${approvalMarker} 2.`));
  const touchedApproval = approvalId === undefined ? 'no-id' : await hub.verifyLiveQuestion(terminalId, approvalId);
  check('Codex bloquea una tarjeta si alguien movio la seleccion en la TUI', touchedApproval === 'touched', touchedApproval);
  hub.disposeAll();
  status.dispose();
}
{
  const { describeCodexPlans, patchDocuments, readCodexPlan, referencedMarkdownDocuments, shellCommandDocuments } = await import('../src/agents/codex/plans.ts');
  const sink = new CodexRolloutSink('');
  const send = (plan) => sink.consume({ type: 'response_item', payload: {
    type: 'function_call', call_id: 'plan', name: 'update_plan', arguments: JSON.stringify({ plan }),
  } }, 1, { find: () => undefined });
  send([{ step: 'Revisar', status: 'in_progress' }, { step: 'Probar', status: 'pending' }]);
  const first = sink.takePlans();
  const target = { cwd: work, sessionId: 'test' };
  const content = await readCodexPlan(target, first[0]);
  check('Codex muestra pasos del plan', first.length === 1 && content?.text.includes('Revisar') && content?.text.includes('- [ ] Probar'));
  check('Codex describe plan de sesion', (await describeCodexPlans(target, sink.getPlanFiles())).length === 1);
  const shellRefs = shellCommandDocuments('Set-Content -Path "docs/Plan.md"', work, 'test');
  check('Codex reconoce un destino explicito de PowerShell', shellRefs.length === 1 && /^codex-doc:[a-f0-9]{64}$/.test(shellRefs[0]));
  check('Codex no confunde lecturas con escrituras', shellCommandDocuments('Get-Content docs/Plan.md', work, 'test').length === 0);
  check('Codex reconoce redireccion y rechaza rutas externas', shellCommandDocuments('cat > docs/plan.md && Out-File -FilePath ../outside.md', work, 'test').length === 1);
  check('Codex reconoce actualizaciones y destinos de renombrado', patchDocuments('*** Begin Patch\n*** Update File: old.md\n*** Move to: docs/new.md\n*** End Patch', work, 'test').length === 2);
  await mkdir(path.join(work, 'docs'), { recursive: true });
  const shellDocSink = new CodexRolloutSink('shell-session', undefined, undefined, work);
  shellDocSink.consume({ type: 'response_item', payload: {
    type: 'function_call', call_id: 'shell-doc', name: 'shell_command',
    arguments: JSON.stringify({ command: "Set-Content -Path 'docs/plan-proyecto.md'" }),
  } }, 1, { find: () => undefined });
  shellDocSink.consume({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'shell-doc', output: 'Exit code: 0' } }, 2, { find: () => undefined });
  await shellDocSink.verifyDocuments();
  check('Codex no publica shell antes de comprobar existencia', shellDocSink.getPlanFiles().length === 0);
  await writeFile(path.join(work, 'docs', 'plan-proyecto.md'), '# Plan de proyecto', 'utf8');
  await shellDocSink.verifyDocuments();
  const shellRef = shellDocSink.takePlans()[0];
  check('Codex publica el documento shell confirmado', shellRef !== undefined && (await readCodexPlan({ cwd: work, sessionId: 'shell-session' }, shellRef))?.text === '# Plan de proyecto');
  send([{ step: 'Revisar', status: 'completed' }]);
  const next = sink.takePlans();
  check('Codex actualiza plan', next.length === 1 && next[0] !== first[0] && (await readCodexPlan(target, next[0]))?.text.includes('- [x] Revisar'));
  sink.reset();
  check('Codex descarta plan al reiniciar', sink.getPlanFiles().length === 0 && sink.takePlans().length === 0);
  check('Codex rechaza referencias ajenas', await readCodexPlan(target, 'codex-doc:' + '0'.repeat(64)) === null);
  const docSink = new CodexRolloutSink('patch-session', undefined, undefined, work);
  const patch = '*** Begin Patch\n*** Add File: informe.md\n+texto\n*** Add File: ../fuera.md\n+no\n*** End Patch';
  docSink.consume({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'p', input: patch } }, 1, { find: () => undefined });
  check('Codex espera resultado antes de anunciar documento', docSink.getPlanFiles().length === 0);
  docSink.consume({ type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'p', output: 'Success.' } }, 2, { find: () => undefined });
  await docSink.verifyDocuments();
  check('Codex no anuncia un parche si el archivo aun no existe', docSink.getPlanFiles().length === 0);
  await writeFile(path.join(work, 'informe.md'), '# Informe', 'utf8');
  await docSink.verifyDocuments();
  const patchRef = docSink.takePlans()[0];
  check('Codex incluye el documento parcheado y abre su contenido', patchRef !== undefined && (await readCodexPlan({ cwd: work, sessionId: 'patch-session' }, patchRef))?.text === '# Informe');
  const wrapped = new CodexRolloutSink('wrapped-session', undefined, undefined, work);
  const wrappedPatch = '*** Begin Patch\n*** Add File: docs/wrapped.md\n+envuelto\n*** End Patch';
  wrapped.consume({ type: 'response_item', payload: { type: 'function_call', name: 'apply_patch', call_id: 'wrap', arguments: JSON.stringify({ patch: wrappedPatch }) } }, 1, { find: () => undefined });
  wrapped.consume({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'wrap', output: 'Success. Updated the following files.' } }, 2, { find: () => undefined });
  await writeFile(path.join(work, 'docs', 'wrapped.md'), '# Envuelto', 'utf8');
  await wrapped.verifyDocuments();
  check('Codex reconoce apply_patch envuelto en argumentos JSON', wrapped.takePlans().length === 1);
  const failed = new CodexRolloutSink('failed-session', undefined, undefined, work);
  failed.consume({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'fail', input: '*** Begin Patch\n*** Add File: fallido.md\n+no\n*** End Patch' } }, 1, { find: () => undefined });
  failed.consume({ type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'fail', output: JSON.stringify({ output: 'Patch failed', metadata: { exit_code: 1 } }) } }, 2, { find: () => undefined });
  check('Codex no anuncia parches fallidos', failed.getPlanFiles().length === 0);
  const running = new CodexRolloutSink('running-session', undefined, undefined, work);
  running.consume({ type: 'response_item', payload: { type: 'function_call', call_id: 'run', name: 'exec_command', arguments: JSON.stringify({ cmd: 'cat > docs/running.md', workdir: work }) } }, 1, { find: () => undefined });
  running.consume({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'run', output: 'Process running with session ID 7' } }, 2, { find: () => undefined });
  running.consume({ type: 'response_item', payload: { type: 'function_call', call_id: 'poll', name: 'write_stdin', arguments: JSON.stringify({ session_id: 7 }) } }, 3, { find: () => undefined });
  running.consume({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'poll', output: 'Process running with session ID 7' } }, 4, { find: () => undefined });
  check('Codex no anuncia un comando mientras siga ejecutandose', running.getPlanFiles().length === 0);
  await writeFile(path.join(work, 'docs', 'running.md'), '# Running', 'utf8');
  running.consume({ type: 'response_item', payload: { type: 'function_call', call_id: 'poll-final', name: 'write_stdin', arguments: JSON.stringify({ session_id: 7 }) } }, 5, { find: () => undefined });
  running.consume({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'poll-final', output: 'Process exited with code 0\nOutput:\n' } }, 6, { find: () => undefined });
  await running.verifyDocuments();
  check('Codex publica un shell cuando termina con exito', running.takePlans().length === 1);
  await writeFile(path.join(work, 'docs', 'referenciado.md'), '# Referenciado', 'utf8');
  const links = new CodexRolloutSink('link-session', undefined, undefined, work);
  const linkedText = '[plan](docs/referenciado.md) [web](https://example.com/externo.md)';
  check('Codex extrae solo enlaces locales Markdown', referencedMarkdownDocuments(linkedText, work, 'link-session').length === 1);
  links.consume({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: linkedText }] } }, 1, { find: () => undefined });
  await links.verifyDocuments();
  const linkedRef = links.takePlans()[0];
  const linked = linkedRef === undefined ? undefined : (await describeCodexPlans(target, [linkedRef]))[0];
  check('Codex lista enlaces locales existentes como referencias', linked?.origin === 'reference' && linked.exists);
  const spacedProject = path.join(work, 'Codex Project');
  const spacedDocument = path.join(spacedProject, 'docs', 'voice-dictation-evidence.md');
  await mkdir(path.dirname(spacedDocument), { recursive: true });
  await writeFile(spacedDocument, '# Evidencia de dictado', 'utf8');
  const codexDestination = process.platform === 'win32'
    ? `/${spacedDocument.replace(/\\/g, '/')}`
    : spacedDocument;
  const codexMarkdownLink = `[evidencia y pendientes](<${codexDestination}>)`;
  const codexRefs = referencedMarkdownDocuments(codexMarkdownLink, spacedProject, 'codex-link-session');
  check('Codex reconoce el enlace Markdown Windows /D:/ con espacios', codexRefs.length === 1);
  const codexLinkSink = new CodexRolloutSink('codex-link-session', undefined, undefined, spacedProject);
  codexLinkSink.consume({ type: 'response_item', payload: {
    type: 'message', role: 'assistant', content: [{ type: 'output_text', text: codexMarkdownLink }],
  } }, 1, { find: () => undefined });
  await codexLinkSink.verifyDocuments();
  const codexLinkRef = codexLinkSink.takePlans()[0];
  const codexLinked = codexLinkRef === undefined ? undefined : (await describeCodexPlans(
    { cwd: spacedProject, sessionId: 'codex-link-session' }, [codexLinkRef],
  ))[0];
  check('Codex publica en Planes el documento enlazado con ruta /D:/ y espacios',
    codexLinked?.exists === true && codexLinked.origin === 'reference' &&
      (await readCodexPlan({ cwd: spacedProject, sessionId: 'codex-link-session' }, codexLinkRef ?? ''))?.text === '# Evidencia de dictado');
  const branchRoot = path.join(root, 'worktree');
  await mkdir(branchRoot, { recursive: true });
  await writeFile(path.join(branchRoot, 'branch.md'), '# Rama', 'utf8');
  const branch = new CodexRolloutSink('branch-session', undefined, undefined, work);
  branch.consume({ type: 'turn_context', payload: { type: 'turn_context', cwd: branchRoot } }, 1, { find: () => undefined });
  branch.consume({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '[plan](branch.md)' }] } }, 2, { find: () => undefined });
  await branch.verifyDocuments();
  const branchRef = branch.takePlans()[0];
  const branchPlan = branchRef === undefined ? undefined : (await describeCodexPlans(target, [branchRef]))[0];
  check('Codex conserva la raiz de trabajo observada al cambiar de carpeta', branchPlan?.absolutePath.startsWith(branchRoot) === true);
  docSink.consume({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '<proposed_plan>\n# Plan de trabajo\nRevisar.\n</proposed_plan>' }] } }, 3, { find: () => undefined });
  const proposed = docSink.takePlans().find((ref) => ref.startsWith('codex-plan:'));
  check('Codex incluye el plan propuesto', proposed !== undefined && (await readCodexPlan(target, proposed))?.text.includes('# Plan de trabajo'));
}

const { CodexSessionFollower } = await import('../src/agents/codex/session-follower.ts');
const { findCompressedRollout, findRollout } = await import('../src/agents/codex/find-rollout.ts');
const { loadRolloutImage } = await import('../src/agents/codex/rollout-image.ts');
const { scanRollout } = await import('../src/agents/codex/rollout-scan.ts');
const { createCodexHistory } = await import('../src/agents/codex/history.ts');
const { CodexSessionDiscovery, pickPendingTab } = await import('../src/agents/codex/discovery.ts');

const DAY = 86_400_000;
const win = process.platform === 'win32';
const CWD = win ? 'D:\\Mi App' : '/home/u/mi-app';
const OTHER_CWD = win ? 'D:\\Otra' : '/home/u/otra';
const sessionsRoot = path.join(codexHome, 'sessions');
const archivedRoot = path.join(codexHome, 'archived_sessions');

/** Un PNG de 1x1 de verdad, armado aca: firma, IHDR, IDAT y IEND con su CRC. */
function png1x1() {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buffer) => {
    let c = 0xffffffff;
    for (const byte of buffer) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.from([0, 255, 0, 0]))),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}
const PNG = png1x1();

// ---- Fixtures con la forma de §3 de la especificacion, textos inventados ----

const cid = (n) => `019e0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const iso = (ms) => new Date(ms).toISOString();
const BASE = Date.UTC(2026, 4, 5, 14, 12, 27, 787);
const rec = (ms, type, payload, extra = {}) => line({ timestamp: iso(ms), type, payload, ...extra });

const sessionMeta = ({ id, createdAt = BASE, cwd = CWD, source = 'cli', historyMode, forkedFromId }) =>
  rec(createdAt + 5000, 'session_meta', {
    id, timestamp: iso(createdAt), cwd, originator: 'codex-tui', cli_version: '0.154.0', source,
    model_provider: 'openai', base_instructions: { text: 'Instrucciones de base.' },
    ...(historyMode === undefined ? {} : { history_mode: historyMode }),
    ...(forkedFromId === undefined ? {} : { forked_from_id: forkedFromId }),
  });
const taskStarted = (ms, window = 258400) => rec(ms, 'event_msg', {
  type: 'task_started', turn_id: 'turno-1', started_at: 1, model_context_window: window, collaboration_mode_kind: 'default',
});
const developer = (ms) => rec(ms, 'response_item', {
  type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<permissions instructions>…' }],
});
const environmentContext = (ms) => rec(ms, 'response_item', {
  type: 'message', role: 'user', content: [{ type: 'input_text', text: `<environment_context>\n  <cwd>${CWD}</cwd>\n</environment_context>` }],
});
const turnContext = (ms, options = {}) => {
  const model = options.model ?? 'gpt-5.5';
  return rec(ms, 'turn_context', {
    turn_id: 'turno-1', cwd: options.cwd ?? CWD, approval_policy: 'on-request', model,
    collaboration_mode: { mode: 'default', settings: { model, reasoning_effort: null } },
    ...('effort' in options ? (options.effort === null ? {} : { effort: options.effort }) : { effort: 'high' }),
    summary: 'none',
  });
};
/** El `message/user` y el `user_message`, con imagenes `{ mediaType, data }` si hay. */
const userPair = (ms, text, images = [], { withPath = true } = {}) => {
  const content = [];
  images.forEach((image, i) => {
    const label = `[Image #${i + 1}]`;
    content.push({ type: 'input_text', text: withPath ? `<image name=${label} path="C:\\tmp\\p-${i + 1}.png">` : `<image name=${label}>` });
    content.push({ type: 'input_image', image_url: `data:${image.mediaType};base64,${image.data}`, detail: 'auto' });
    content.push({ type: 'input_text', text: '</image>' });
  });
  content.push({ type: 'input_text', text });
  return rec(ms, 'response_item', { type: 'message', role: 'user', content }) +
    rec(ms + 1, 'event_msg', { type: 'user_message', message: text, images: [], local_images: images.map((_, i) => `C:\\tmp\\p-${i + 1}.png`), text_elements: [] });
};
const userMessageOnly = (ms, text) => rec(ms, 'event_msg', { type: 'user_message', message: text, images: [], local_images: [], text_elements: [] });
const assistant = (ms, text, phase = 'final_answer') => rec(ms, 'response_item', {
  type: 'message', role: 'assistant', content: [{ type: 'output_text', text }], phase,
});
const agentMessage = (ms, text) => rec(ms, 'event_msg', { type: 'agent_message', message: text, phase: 'commentary' });
const reasoning = (ms) => rec(ms, 'response_item', { type: 'reasoning', summary: [], content: null, encrypted_content: 'gAAAA' });
const fnCall = (ms, id, name, args) => rec(ms, 'response_item', { type: 'function_call', name, arguments: args, call_id: id });
const customCall = (ms, id, name, input) => rec(ms, 'response_item', { type: 'custom_tool_call', status: 'completed', call_id: id, name, input });
const fnOutput = (ms, id, output) => rec(ms, 'response_item', { type: 'function_call_output', call_id: id, output });
const customOutput = (ms, id, output) => rec(ms, 'response_item', { type: 'custom_tool_call_output', call_id: id, output });
const tokenCountNull = (ms) => rec(ms, 'event_msg', { type: 'token_count', info: null, rate_limits: {} });
const usageOf = (u) => ({
  input_tokens: u.input, cached_input_tokens: u.cached ?? 0, output_tokens: u.output ?? 0,
  reasoning_output_tokens: 0, ...(u.total === undefined ? {} : { total_tokens: u.total }),
});
const tokenCount = (ms, last, total, window = 258400) => rec(ms, 'event_msg', {
  type: 'token_count', info: { total_token_usage: usageOf(total), last_token_usage: usageOf(last), model_context_window: window }, rate_limits: {},
});
const execEnd = (ms, id) => rec(ms, 'event_msg', { type: 'exec_command_end', call_id: id, exit_code: 0, status: 'completed', aggregated_output: 'x' });
const turnEnd = (ms, type, durationMs) => rec(ms, 'event_msg', { type, turn_id: 'turno-1', completed_at: 1, duration_ms: durationMs });

const pad2 = (n) => String(n).padStart(2, '0');
const rolloutName = (ms, id) => {
  const d = new Date(ms);
  return `rollout-${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}-${id}.jsonl`;
};
/** Escribe un rollout en la carpeta de dia local de `folderMs`, como Codex. */
async function writeRollout(base, id, content, folderMs) {
  const folder = paths.localDayFolder(base, folderMs);
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, rolloutName(folderMs, id));
  await writeFile(file, content);
  return file;
}

let sinkFiles = 0;
/** Lee un contenido con `JsonlFollower` + `CodexRolloutSink`. */
async function sinkRead(content, sessionId = '') {
  const file = path.join(work, `sink-${++sinkFiles}.jsonl`);
  await writeFile(file, content);
  const sink = new CodexRolloutSink(sessionId);
  const follower = new JsonlFollower(file, sink);
  const result = await follower.poll();
  return { sink, follower, result, file };
}
const shape = (events) => events.map((e) => `${e.eventId}:${e.role}:${e.parts.map((p) => p.kind).join('+')}`).join(',');

async function captureWarnings(fn) {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.map(String).join(' '));
  try {
    await fn();
  } finally {
    console.warn = original;
  }
  return warnings;
}

async function waitFor(condition, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return true;
}

// C1. paths.ts
{
  const name = paths.parseRolloutFileName('rollout-2026-05-05T11-12-27-019E0000-AAAA-7000-8000-000000000001.jsonl');
  check('C1 parseRolloutFileName: fecha, hora y uuid en minusculas',
    name !== null && name.year === 2026 && name.month === 5 && name.day === 5 && name.hour === 11 &&
    name.minute === 12 && name.second === 27 && name.sessionId === '019e0000-aaaa-7000-8000-000000000001', show(name));
  check('C1 .jsonl.zst no se lee',
    paths.parseRolloutFileName('rollout-2026-05-05T11-12-27-019e0000-aaaa-7000-8000-000000000001.jsonl.zst') === null);
  check('C1 la forma <uuid>_<rollout_id> no se lee',
    paths.parseRolloutFileName('rollout-2026-05-05T11-12-27-019e0000-aaaa-7000-8000-000000000001_019e0000-bbbb-7000-8000-000000000002.jsonl') === null);
  check('C1 history.jsonl no es un rollout', paths.parseRolloutFileName('history.jsonl') === null);

  const hex = BASE.toString(16).padStart(12, '0');
  const v7 = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7abc-8000-000000000001`;
  check('C1 uuidV7Millis de un v7 da su marca', paths.uuidV7Millis(v7) === BASE, String(paths.uuidV7Millis(v7)));
  check('C1 uuidV7Millis de un v4 es null', paths.uuidV7Millis('a1a1a1a1-1111-4111-8111-111111111111') === null);
  check('C1 uuidV7Millis de algo que no es uuid es null', paths.uuidV7Millis('019e0000-0000-7000-8000') === null);

  const lateNight = new Date(2026, 0, 1, 23, 59, 30).getTime();
  const earlyMorning = new Date(2026, 0, 2, 0, 0, 30).getTime();
  check('C1 localDayFolder usa la fecha local',
    paths.localDayFolder('R', lateNight) === path.join('R', '2026', '01', '01') &&
    paths.localDayFolder('R', earlyMorning) === path.join('R', '2026', '01', '02'));
  const folders = paths.localDayFolders('R', lateNight - DAY, earlyMorning + DAY);
  check('C1 localDayFolders cubre cada dia una vez y en orden',
    same(folders, ['2025/12/31', '2026/01/01', '2026/01/02', '2026/01/03'].map((d) => path.join('R', ...d.split('/')))), show(folders));
}

// C2. CODEX_HOME, y el que no es absoluto (B9).
{
  check('C2 con la variable, esa carpeta', paths.codexHome() === codexHome && paths.codexSessionsRoot() === sessionsRoot);
  const saved = process.env['CODEX_HOME'];
  try {
    process.env['CODEX_HOME'] = '';
    check('C2 vacia, ~/.codex del home', paths.codexHome() === path.join(os.homedir(), '.codex') && os.homedir() === home,
      String(paths.codexHome()));

    process.env['CODEX_HOME'] = 'codex-relativo';
    let listed = 'sin llamar';
    let roots = null;
    const warnings = await captureWarnings(async () => {
      const first = paths.codexHome();
      const second = paths.codexArchivedRoot();
      roots = createCodexHistory().roots();
      listed = await createCodexHistory().list();
      check('C2 relativa: null en todas', first === null && second === null && paths.codexSessionsRoot() === null);
    });
    check('C2 relativa: avisa una sola vez', warnings.length === 1 && warnings[0].includes('codex-relativo'), warnings.join(' | '));
    check('C2 relativa: el historial no declara raices ni lista nada', same(roots, []) && listed === null, show(listed));
    const found = await findRollout(cid(1));
    check('C2 relativa: findRollout no busca', found === null);

    if (win) {
      process.env['CODEX_HOME'] = '\\codex';
      const rooted = await captureWarnings(async () => {
        check('C2 win32: \\codex cuelga de la unidad actual y no vale', paths.codexHome() === null);
      });
      check('C2 win32: y avisa', rooted.length === 1);
    }
  } finally {
    process.env['CODEX_HOME'] = saved;
  }
}

// C3. Una conversacion basica: que lineas son tarjetas y cuales no.
{
  const args = { command: 'pnpm test', workdir: CWD, timeout_ms: 120000 };
  const content =
    sessionMeta({ id: cid(3) }) + taskStarted(BASE + 10) + developer(BASE + 11) + environmentContext(BASE + 12) +
    turnContext(BASE + 13) + userPair(BASE + 14, 'corré los tests del paquete') + tokenCountNull(BASE + 20) +
    reasoning(BASE + 30) + agentMessage(BASE + 31, 'Voy a correr los tests.') +
    assistant(BASE + 32, 'Voy a correr los tests.', 'commentary') + fnCall(BASE + 33, 'call_A1', 'shell_command', JSON.stringify(args)) +
    tokenCount(BASE + 34, { input: 13695, cached: 6528, output: 226, total: 13921 }, { input: 13695, cached: 6528, output: 226, total: 13921 }) +
    execEnd(BASE + 40, 'call_A1') + fnOutput(BASE + 41, 'call_A1', 'Exit code: 0\nWall time: 24.8 seconds\nOutput:\nok') +
    assistant(BASE + 50, 'Pasaron los 42 tests.') + turnEnd(BASE + 51, 'task_complete', 33643);
  const { result } = await sinkRead(content, cid(3));
  check('C3 eventos: usuario, comentario, llamada, resultado y respuesta final',
    shape(result.added) === 'line-7:user:text,line-11:assistant:text,line-12:assistant:tool-call,line-15:user:tool-result,line-16:assistant:text',
    shape(result.added));
  const [user, commentary, call, output, final] = result.added;
  check('C3 el mensaje del usuario sale de user_message, con su texto', user?.parts[0]?.text === 'corré los tests del paquete' && user.model === null);
  check('C3 la llamada lleva nombre, id y la entrada JSON indentada',
    call?.parts[0]?.name === 'shell_command' && call.parts[0].toolUseId === 'call_A1' &&
    call.parts[0].input === JSON.stringify(args, null, 2), show(call?.parts[0]));
  check('C3 el resultado casa con la llamada y no es error',
    output?.parts[0]?.toolUseId === 'call_A1' && output.parts[0].isError === false && output.parts[0].text.startsWith('Exit code: 0'));
  check('C3 las respuestas llevan modelo y esfuerzo del turno',
    commentary?.model === 'gpt-5.5' && commentary.effort === 'high' && final?.parts[0]?.text === 'Pasaron los 42 tests.');
  check('C3 la hora del evento es la de su linea', user?.at === BASE + 15);
  check('C3 el cierre del turno le pone la duracion a la ultima respuesta', final?.durationMs === 33643 && commentary?.durationMs === null);
}

// C4. Modelo y esfuerzo.
{
  const content =
    sessionMeta({ id: cid(4) }) + taskStarted(BASE) + turnContext(BASE + 1, { effort: 'high' }) + userPair(BASE + 2, 'uno') +
    assistant(BASE + 3, 'respuesta uno') + turnEnd(BASE + 4, 'task_complete', 10) +
    taskStarted(BASE + 5) + turnContext(BASE + 6, { effort: null, model: 'gpt-5.5-mini' }) + userPair(BASE + 7, 'dos') +
    assistant(BASE + 8, 'respuesta dos');
  const { sink, result } = await sinkRead(content);
  const answers = result.added.filter((e) => e.role === 'assistant');
  check('C4 turn_context con effort high: la respuesta dice high y gpt-5.5',
    answers[0]?.effort === 'high' && answers[0].model === 'gpt-5.5', show(answers[0]));
  check('C4 turn_context sin effort y con reasoning_effort null: effort null, y el modelo nuevo',
    answers[1]?.effort === null && answers[1].model === 'gpt-5.5-mini', show(answers[1]));
  check('C4 turn_context actualiza modelo y esfuerzo sin inventar uso',
    sink.getUsage().lastModel === 'gpt-5.5-mini' && sink.getUsage().lastEffort === undefined &&
    sink.getUsage().assistantMessages === 0 && sink.getUsage().lastRequestTokens === 0 && result.added.length === 4,
    JSON.stringify(sink.getUsage()));
}

// C5. Medidor (y B5: un token_count repetido no es otra respuesta).
{
  const file = path.join(work, 'medidor.jsonl');
  await writeFile(file, '');
  const sink = new CodexRolloutSink('');
  const follower = new JsonlFollower(file, sink);
  await follower.poll();
  check('C5 antes de todo: EMPTY_CONTEXT_USAGE', same(sink.getUsage(), shared.EMPTY_CONTEXT_USAGE));

  await appendFile(file, sessionMeta({ id: cid(5) }) + taskStarted(BASE, 258400) + turnContext(BASE + 1));
  await follower.poll();
  check('C5 tras task_started: la ventana, y cero respuestas',
    sink.getUsage().contextWindow === 258400 && sink.getUsage().assistantMessages === 0, show(sink.getUsage()));

  await appendFile(file, tokenCountNull(BASE + 2));
  await follower.poll();
  check('C5 token_count con info null: sin cambios',
    sink.getUsage().lastRequestTokens === 0 && sink.getUsage().assistantMessages === 0 && sink.getUsage().contextWindow === 258400);

  await appendFile(file, tokenCount(BASE + 3, { input: 13695, cached: 6528, output: 226, total: 13921 }, { input: 20000, cached: 9000, output: 500, total: 20500 }));
  await follower.poll();
  const u = sink.getUsage();
  check('C5 con info: last.input_tokens, totales, modelo, ventana exacta y una respuesta',
    u.lastRequestTokens === 13695 && u.lastOutputTokens === 226 && u.totalInputTokens === 20000 &&
    u.totalOutputTokens === 500 && u.totalCacheReadTokens === 9000 && u.lastModel === 'gpt-5.5' &&
    u.contextWindow === 258400 && u.contextWindowEstimated === false && u.assistantMessages === 1, show(u));

  await appendFile(file, tokenCount(BASE + 4, { input: 13695, output: 226, total: 13921 }, { input: 20000, cached: 9000, output: 500, total: 20500 }));
  await follower.poll();
  check('B5 el mismo total acumulado otra vez no suma una respuesta', sink.getUsage().assistantMessages === 1, String(sink.getUsage().assistantMessages));

  await appendFile(file, tokenCount(BASE + 5, { input: 30000, output: 10, total: 30010 }, { input: 50000, output: 510, total: 50510 }, 400000));
  await follower.poll();
  check('B5 un total mayor si suma, y la ventana del token_count manda',
    sink.getUsage().assistantMessages === 2 && sink.getUsage().contextWindow === 400000 && sink.getUsage().lastRequestTokens === 30000);

  await appendFile(file, tokenCount(BASE + 6, { input: 500, output: 5, total: 505 }, { input: 500, output: 5, total: 505 }));
  await follower.poll();
  check('B5 un total menor (proceso relanzado, cuenta de nuevo) tambien suma', sink.getUsage().assistantMessages === 3);

  await appendFile(file, tokenCount(BASE + 7, { input: 600 }, { input: 1100 }));
  await follower.poll();
  check('B5 sin total_tokens no hay como comparar: suma', sink.getUsage().assistantMessages === 4);
}

// C5b. La compactacion (§10.16), con la secuencia medida con la 0.162.1: el
// token_count del pedido que resume, `compacted`, un token_count con la ultima
// peticion en cero, y el de la peticion siguiente.
{
  const ui = await import('../../web/src/agent-ui.ts');
  const compacted = (ms) => rec(ms, 'compacted', { message: 'Another language model started to solve this problem', replacement_history: [] });
  const early = await sinkRead(sessionMeta({ id: cid(51) }) + taskStarted(BASE, 95000) + compacted(BASE + 1));
  check('C5b compactar sin ninguna peticion medida: el aviso, y el medidor sin la marca',
    shape(early.result.added) === 'line-3:assistant:notice' && early.sink.getUsage().compacted === undefined, shape(early.result.added));

  const file = path.join(work, 'compactar.jsonl');
  await writeFile(file, sessionMeta({ id: cid(52) }) + taskStarted(BASE, 95000) + turnContext(BASE + 1) +
    tokenCount(BASE + 2, { input: 61000, output: 50, total: 61050 }, { input: 101000, output: 100, total: 101100 }, 95000) +
    tokenCount(BASE + 3, { input: 9500, output: 50, total: 9550 }, { input: 110500, output: 150, total: 110650 }, 95000));
  const sink = new CodexRolloutSink('');
  const follower = new JsonlFollower(file, sink);
  await follower.poll();
  check('C5b antes de compactar, medido y sin la marca', sink.getUsage().lastRequestTokens === 9500 && sink.getUsage().compacted === undefined);

  await appendFile(file, compacted(BASE + 4));
  const { added } = await follower.poll();
  const notice = added[0];
  check('C5b compacted: un aviso "Contexto compactado", sin modelo, y el medidor sin medir',
    added.length === 1 && notice.role === 'assistant' && notice.parts.length === 1 && notice.parts[0].kind === 'notice' &&
    notice.parts[0].notice === 'compacted' && notice.parts[0].detail === '' && notice.model === null && sink.getUsage().compacted === true,
    show({ added, usage: sink.getUsage() }));
  check('C5b y la web lo dibuja sin medir, con la ventana', ui.meterMeasured('token-count', sink.getUsage()) === false &&
    ui.meterIdleWindow('token-count', sink.getUsage(), null) === 95000);

  await appendFile(file, rec(BASE + 5, 'event_msg', { type: 'token_count', rate_limits: {}, info: {
    total_token_usage: usageOf({ input: 110500, output: 150, total: 110650 }),
    last_token_usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 7326 },
    model_context_window: 95000,
  } }));
  await follower.poll();
  check('C5b el token_count de despues, con la ultima peticion en cero: sigue sin medir (nunca un 0)',
    sink.getUsage().compacted === true && ui.meterMeasured('token-count', sink.getUsage()) === false, show(sink.getUsage()));

  await appendFile(file, tokenCount(BASE + 6, { input: 10000, output: 50, total: 10050 }, { input: 120500, output: 200, total: 120700 }, 95000));
  await follower.poll();
  check('C5b la peticion siguiente vuelve a medir', sink.getUsage().compacted === undefined &&
    sink.getUsage().lastRequestTokens === 10000 && ui.meterMeasured('token-count', sink.getUsage()) === true, show(sink.getUsage()));
}

// C6. Duracion del turno.
{
  const id = cid(6);
  const ms = paths.uuidV7Millis(id);
  const file = await writeRollout(sessionsRoot, id,
    sessionMeta({ id }) + taskStarted(BASE) + userPair(BASE + 1, 'uno') + assistant(BASE + 3, 'a') + turnEnd(BASE + 4, 'task_complete', 1500),
    ms);
  const follower = new CodexSessionFollower(CWD, id);
  await follower.start();
  const first = await follower.poll();
  const answer = first.added.find((e) => e.role === 'assistant');
  check('C6 task_complete en la misma lectura: la duracion viaja dentro del evento y turns vacio',
    answer?.durationMs === 1500 && first.turns.length === 0, show(first.turns));

  await appendFile(file, taskStarted(BASE + 10) + userPair(BASE + 11, 'dos') + assistant(BASE + 13, 'b'));
  const second = await follower.poll();
  const b = second.added.find((e) => e.role === 'assistant');
  await appendFile(file, turnEnd(BASE + 14, 'task_complete', 2500));
  const third = await follower.poll();
  check('C6 task_complete en una lectura posterior: turns con el evento y su duracion',
    third.added.length === 0 && same(third.turns, [{ eventId: b?.eventId, durationMs: 2500 }]), show(third.turns));
  check('C6 y el evento guardado tambien la tiene', follower.getTail(10).events.find((e) => e.eventId === b?.eventId)?.durationMs === 2500);

  await appendFile(file, taskStarted(BASE + 20) + userPair(BASE + 21, 'tres') + assistant(BASE + 23, 'c') + turnEnd(BASE + 24, 'turn_aborted', 700));
  const fourth = await follower.poll();
  check('C6 turn_aborted con duration_ms: igual', fourth.added.find((e) => e.role === 'assistant')?.durationMs === 700);

  await appendFile(file, taskStarted(BASE + 30) + userPair(BASE + 31, 'cuatro') + turnEnd(BASE + 34, 'task_complete', 900));
  const fifth = await follower.poll();
  const tail = follower.getTail(20).events;
  check('C6 task_complete sin respuesta en el turno: no toca a nadie',
    fifth.turns.length === 0 && tail.filter((e) => e.durationMs === 900).length === 0 &&
    tail.find((e) => e.role === 'assistant' && e.parts[0]?.text === 'c')?.durationMs === 700, show(fifth.turns));

  // Un turno que se corto sin cierre (la CLI murio) no le presta su respuesta al siguiente.
  await appendFile(file, taskStarted(BASE + 40) + userPair(BASE + 41, 'cinco') + assistant(BASE + 43, 'd') +
    taskStarted(BASE + 50) + userPair(BASE + 51, 'seis') + turnEnd(BASE + 54, 'task_complete', 800));
  const sixth = await follower.poll();
  check('C6 un turno nuevo suelta la respuesta del turno sin cierre',
    sixth.added.find((e) => e.role === 'assistant')?.durationMs === null && sixth.turns.length === 0, show(sixth.turns));
}

// C7. Salidas de herramientas.
{
  const r = lines.readToolOutput;
  check('C7 Exit code: 1 es error', r('Exit code: 1\nWall time: 2 seconds\nOutput:\nfallo').isError === true);
  check('C7 Exit code: 0 no es error', r('Exit code: 0\nOutput:\nok').isError === false);
  // `exec_command`, la consola de la TUI de la 0.162 (§10.12): el codigo va en la cabecera.
  const unified = (code, out = '') =>
    `Chunk ID: 47c633\nWall time: 1.0511 seconds\nProcess exited with code ${code}\nOriginal token count: 0\nOutput:\n${out}`;
  check('C7 exec_command con codigo 3: error (medido con la 0.162.1)', r(unified(3)).isError === true);
  check('C7 exec_command con codigo 0: no es error', r(unified(0, 'hola-medicion\r\n')).isError === false);
  check('C7 exec_command con codigo negativo: error', r(unified(-1073741510)).isError === true);
  check('C7 exec_command: la frase dentro de la salida no cuenta', r(unified(0, 'Process exited with code 9\n')).isError === false);
  check('C7 exec_command todavia corriendo: no es error',
    r('Chunk ID: 1\nWall time: 10.0 seconds\nProcess running with session ID 7\nOriginal token count: 3\nOutput:\nalgo').isError === false);
  check('C7 solo Wall time no es error', r('Wall time: 1.2 seconds\nOutput:\nok').isError === false);
  const patch = r(JSON.stringify({ output: 'Success. Updated the following files:\nA NOTAS.md\n', metadata: { exit_code: 2, duration_seconds: 0.1 } }));
  check('C7 JSON con metadata.exit_code 2: error y el texto es output',
    patch.isError === true && patch.text === 'Success. Updated the following files:\nA NOTAS.md\n', show(patch));
  check('C7 JSON con exit_code 0 no es error', r(JSON.stringify({ output: 'ok', metadata: { exit_code: 0 } })).isError === false);
  check('C7 un texto que empieza con { y no es ese JSON queda tal cual', r('{ no es json').text === '{ no es json');
  const items = r([{ type: 'input_text', text: 'hola' }, { type: 'input_image', image_url: 'data:image/png;base64,xx' }, { type: 'output_text', text: 'chau' }]);
  check('C7 array: textos unidos e imagenes contadas', items.text === 'hola\nchau' && items.imageCount === 1 && items.isError === false, show(items));
  const object = r({ content: [{ type: 'text', text: 'x' }], success: false });
  check('C7 objeto con content y success false: error', object.isError === true && object.text === 'x');
  const long = r('y'.repeat(5000));
  check('C7 5000 caracteres: recortado a 4000 y truncated', long.truncated === true && long.text.length === 4000);
  check('C7 otra cosa: vacio', same(r(42), { text: '', truncated: false, isError: false, imageCount: 0 }));

  const content =
    taskStarted(BASE) + customCall(BASE + 1, 'call_P1', 'apply_patch', '*** Begin Patch\n*** Add File: NOTAS.md\n+# Notas\n*** End Patch') +
    customOutput(BASE + 2, 'call_P1', JSON.stringify({ output: 'Success.', metadata: { exit_code: 0 } })) +
    fnCall(BASE + 3, 'call_X', 'shell_command', '{roto') + fnCall(BASE + 4, '', 'shell_command', '{}') +
    fnCall(BASE + 5, 'call_Y', '', '{}') + fnOutput(BASE + 6, '', 'Exit code: 0');
  const { result } = await sinkRead(content);
  check('C7 apply_patch: la entrada va tal cual, sin reformatear',
    result.added[0]?.parts[0]?.input === '*** Begin Patch\n*** Add File: NOTAS.md\n+# Notas\n*** End Patch');
  check('C7 custom_tool_call_output: el texto de output', result.added[1]?.parts[0]?.text === 'Success.' && result.added[1].role === 'user');
  check('C7 argumentos que no parsean: tal cual', result.added[2]?.parts[0]?.input === '{roto');
  check('C7 llamadas o salidas sin id o sin nombre no son tarjetas', result.added.length === 3, shape(result.added));
  const huge = await sinkRead(fnCall(BASE, 'call_Z', 'shell_command', JSON.stringify({ command: 'z'.repeat(3000) })));
  check('C7 la entrada se recorta a 2000', huge.result.added[0]?.parts[0]?.input.length === 2000 && huge.result.added[0].parts[0].truncated === true);
}

// C8. Imagenes.
{
  const png = { mediaType: 'image/png', data: PNG };
  const jpeg = { mediaType: 'image/jpeg', data: Buffer.from('no es un jpeg de verdad').toString('base64') };
  const id = cid(8);
  const file = await writeRollout(sessionsRoot, id,
    sessionMeta({ id }) + taskStarted(BASE) +
    userPair(BASE + 1, '[Image #1] qué ves acá', [png]) +
    userPair(BASE + 3, '[Image #1] [Image #2] compará', [png, jpeg], { withPath: false }) +
    userPair(BASE + 5, '[Image #1] [Image #2] y la otra', [png]) +
    rec(BASE + 7, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:image/png;base64,${PNG}` }] }) +
    tokenCountNull(BASE + 8) + userMessageOnly(BASE + 9, '[Image #1] lejos') +
    userPair(BASE + 10, '', [png]),
    paths.uuidV7Millis(id));
  const follower = new CodexSessionFollower(CWD, id);
  await follower.start();
  const { added } = await follower.poll();
  const users = added.filter((e) => e.role === 'user');
  check('C8 una imagen (formato con path): imagen 0 de content y el texto sin la etiqueta',
    same(users[0]?.parts, [{ kind: 'image', index: 0, mediaType: 'image/png', source: 'content' }, { kind: 'text', text: 'qué ves acá', truncated: false }]),
    show(users[0]?.parts));
  check('C8 dos imagenes (formato 0.128, sin path): las dos, con su tipo',
    same(users[1]?.parts.map((p) => p.kind === 'image' ? `${p.index}:${p.mediaType}` : p.text), ['0:image/png', '1:image/jpeg', 'compará']),
    show(users[1]?.parts));
  check('C8 [Image #2] sin segunda imagen queda en el texto', users[2]?.parts.at(-1)?.text === '[Image #2] y la otra', show(users[2]?.parts));
  check('C8 un user_message sin su message/user justo antes: sin imagen, etiqueta intacta',
    same(users[3]?.parts, [{ kind: 'text', text: '[Image #1] lejos', truncated: false }]), show(users[3]?.parts));
  check('C8 solo imagen, sin texto: una parte de imagen', same(users[4]?.parts.map((p) => p.kind), ['image']));

  const loaded = await follower.readImage(users[0].eventId, 0, 'content');
  check('C8 readImage: image/png y el base64 original', loaded?.mediaType === 'image/png' && loaded.data === PNG);
  const second = await follower.readImage(users[1].eventId, 1, 'content');
  check('C8 readImage de la segunda: la segunda', second?.mediaType === 'image/jpeg' && second.data === jpeg.data);
  check('C8 readImage con source attachment: null', (await follower.readImage(users[0].eventId, 0, 'attachment')) === null);
  check('C8 readImage de una posicion que no esta: null', (await follower.readImage(users[0].eventId, 1, 'content')) === null);
  check('C8 readImage de un evento sin imagenes: null', (await follower.readImage(users[3].eventId, 0, 'content')) === null);

  check('C8 loadRolloutImage de una linea que no es message/user: null', (await loadRolloutImage(file, 1, 0)) === null);
  check('C8 loadRolloutImage de un archivo que no existe: null', (await loadRolloutImage(path.join(work, 'no.jsonl'), 1, 0)) === null);
  check('C8 loadRolloutImage de una linea que no existe: null', (await loadRolloutImage(file, 9999, 0)) === null);

  const url = rec(BASE, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'https://example.com/x.png' }] });
  const bigData = 'A'.repeat(Math.ceil((shared.MAX_SUBMIT_IMAGE_BYTES + 10) * 4 / 3));
  const big = rec(BASE, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:image/png;base64,${bigData}` }] });
  const odd = path.join(work, 'imagenes-raras.jsonl');
  await writeFile(odd, url + big);
  check('C8 una imagen que no es data: null', (await loadRolloutImage(odd, 1, 0)) === null);
  check('C8 una imagen que pasa el tope: null', (await loadRolloutImage(odd, 2, 0)) === null);
}

// C9. Desconocido, ordinal y metadata.
{
  const unknown =
    rec(BASE, 'world_state', { anything: 1 }) + rec(BASE, 'token_usage_record', { x: 1 }) +
    rec(BASE, 'event_msg', { type: 'item_completed', item: { type: 'function_call_output', call_id: 'c', output: 'Exit code: 0' } }) +
    rec(BASE, 'response_item', { type: 'local_shell_call', call_id: 'c' }) + line({ type: 'nuevo' }) +
    line({ timestamp: iso(BASE), type: 'response_item', payload: [1, 2] }) + line({ timestamp: iso(BASE), type: 'event_msg', payload: 'x' }) +
    rec(BASE, 'response_item', { type: 'message', role: 'developer', content: 'no es array' }) +
    rec(BASE, 'response_item', { type: 'message', role: 'assistant', content: 'no es array' });
  let threw = false;
  let added = [];
  try {
    ({ result: { added } } = await sinkRead(unknown));
  } catch {
    threw = true;
  }
  check('C9 lineas desconocidas o con forma rara: ningun evento ni excepcion', !threw && added.length === 0, shape(added));

  const plain = await sinkRead(assistant(BASE, 'hola'));
  const withOrdinal = await sinkRead(line({ timestamp: iso(BASE), ordinal: 7, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hola' }] } }));
  const withMetadata = await sinkRead(line({ timestamp: iso(BASE), type: 'response_item', metadata: { a: 1 }, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hola' }] } }));
  check('C9 una linea con ordinal da el mismo evento', same(plain.result.added, withOrdinal.result.added), show(withOrdinal.result.added));
  check('C9 un response_item con metadata de primer nivel da el mismo evento', same(plain.result.added, withMetadata.result.added));
}

// C10. El seguidor.
{
  let clock = 1_000_000;
  const id = cid(10);
  const follower = new CodexSessionFollower(CWD, id, { now: () => clock });
  check('C10 label sin archivo: codex:<id8>', follower.label === 'codex:019e0000', follower.label);
  await follower.start();
  await follower.poll();
  check('C10 sin archivo: waiting', follower.getState() === 'waiting');

  const file = await writeRollout(sessionsRoot, id,
    sessionMeta({ id }) + taskStarted(BASE) + turnContext(BASE + 1, { model: 'gpt-5.5-mini', effort: 'low' }) + userPair(BASE + 2, 'hola'),
    paths.uuidV7Millis(id));
  clock += 500;
  const early = await follower.poll();
  check('C10 el archivo aparecio, pero no se busca de nuevo antes de 2 s', follower.getState() === 'waiting' && early.added.length === 0);
  clock += 2000;
  const found = await follower.poll();
  check('C10 pasados 2 s se vuelve a buscar, lo encuentra y queda live',
    follower.getState() === 'live' && found.added.length === 1 && follower.label === file, follower.label);
  check('C10 modelo y esfuerzo efectivos se publican al leer turn_context, antes de una respuesta',
    found.usageChanged === true && follower.getUsage().lastModel === 'gpt-5.5-mini' &&
    follower.getUsage().lastEffort === 'low' && follower.getUsage().assistantMessages === 0,
    JSON.stringify({ changed: found.usageChanged, usage: follower.getUsage() }));
  check('C10 noticeChange de su ruta: true', follower.noticeChange(file) === true);
  check('C10 noticeChange de otra ruta: false', follower.noticeChange(path.join(path.dirname(file), rolloutName(BASE, cid(11)))) === false);
  check('C10 plans, permisos y usage de Codex', same(follower.getPlanFiles(), []) && follower.getPermissionMode() === null);

  // El watcher antes que el reintento: se queda con el rollout que nombra su id.
  const watcherId = cid(12);
  const watched = new CodexSessionFollower(CWD, watcherId, { now: () => clock });
  await watched.start();
  const watchedFile = await writeRollout(sessionsRoot, watcherId, sessionMeta({ id: watcherId }) + userPair(BASE + 1, 'visto'), paths.uuidV7Millis(watcherId));
  check('C10 sin archivo, un aviso de un rollout de otra sesion: false', watched.noticeChange(file) === false);
  check('C10 sin archivo, un aviso con su id: true y se fija esa ruta', watched.noticeChange(watchedFile) === true && watched.label === watchedFile);
  const watchedPoll = await watched.poll();
  check('C10 y la lectura siguiente ya es live', watched.getState() === 'live' && watchedPoll.added.length === 1);

  const empty = new CodexSessionFollower(CWD, '');
  await empty.start();
  await empty.poll();
  check('C10 sessionId vacio: waiting, label sin sesion y noticeChange siempre false',
    empty.getState() === 'waiting' && empty.label === 'codex:(no session)' && empty.noticeChange(file) === false &&
    empty.noticeChange(watchedFile) === false);
}

// C11. findRollout.
{
  const inDay = cid(20);
  const dayFile = await writeRollout(sessionsRoot, inDay, sessionMeta({ id: inDay }), paths.uuidV7Millis(inDay));
  check('C11 un v7 en la carpeta de su dia', (await findRollout(inDay)) === dayFile);
  check('C11 el id en mayusculas tambien', (await findRollout(inDay.toUpperCase())) === dayFile);

  const dayBefore = cid(21);
  const beforeFile = await writeRollout(sessionsRoot, dayBefore, sessionMeta({ id: dayBefore }), paths.uuidV7Millis(dayBefore) - DAY);
  check('C11 un v7 en la carpeta del dia anterior', (await findRollout(dayBefore)) === beforeFile);

  const archived = cid(22);
  await mkdir(archivedRoot, { recursive: true });
  const archivedFile = path.join(archivedRoot, rolloutName(BASE, archived));
  await writeFile(archivedFile, sessionMeta({ id: archived }));
  check('C11 en archived_sessions', (await findRollout(archived)) === archivedFile);

  const far = cid(23);
  await writeRollout(sessionsRoot, far, sessionMeta({ id: far }), paths.uuidV7Millis(far) + 5 * DAY);
  check('C11 un v7 a mas de un dia de su marca: null', (await findRollout(far)) === null);
  check('C11 un id que no existe: null', (await findRollout(cid(24))) === null);
  check('C11 algo que no es un uuid: null', (await findRollout('../../auth')) === null);

  const v4 = 'a4a4a4a4-4444-4444-8444-444444444444';
  const v4File = await writeRollout(sessionsRoot, v4, sessionMeta({ id: v4 }), Date.UTC(2020, 0, 15, 12));
  check('C11 un v4 guardado en cualquier carpeta: por el recorrido', (await findRollout(v4)) === v4File);
  const junk = path.join(sessionsRoot, 'basura');
  await mkdir(junk, { recursive: true });
  const lost = 'b5b5b5b5-5555-4555-8555-555555555555';
  await writeFile(path.join(junk, rolloutName(BASE, lost)), sessionMeta({ id: lost }));
  check('C11 el recorrido no entra en carpetas que no son de fecha', (await findRollout(lost)) === null);

  // Comprimidos (§10.12): se encuentran aparte y nunca como rollout que se lee.
  const packed = cid(25);
  const packedName = `${rolloutName(paths.uuidV7Millis(packed), packed)}.zst`;
  check('C11 nombre comprimido: mismo id, y ninguno de los dos parsers acepta el del otro',
    paths.parseCompressedRolloutFileName(packedName)?.sessionId === packed &&
    paths.parseRolloutFileName(packedName) === null &&
    paths.parseCompressedRolloutFileName(rolloutName(BASE, packed)) === null);
  const packedFolder = paths.localDayFolder(sessionsRoot, paths.uuidV7Millis(packed));
  await mkdir(packedFolder, { recursive: true });
  const packedFile = path.join(packedFolder, packedName);
  await writeFile(packedFile, 'zst');
  check('C11 un comprimido no es un rollout que se lea: findRollout null', (await findRollout(packed)) === null);
  check('C11 findCompressedRollout lo encuentra en la carpeta de su dia', (await findCompressedRollout(packed)) === packedFile);
  check('C11 findCompressedRollout de una sesion sin comprimir: null', (await findCompressedRollout(inDay)) === null);
  const packedArchived = cid(26);
  const packedArchivedFile = path.join(archivedRoot, `${rolloutName(BASE, packedArchived)}.zst`);
  await writeFile(packedArchivedFile, 'zst');
  check('C11 comprimido en archived_sessions', (await findCompressedRollout(packedArchived)) === packedArchivedFile);
  const v4Packed = 'c6c6c6c6-6666-4666-8666-666666666666';
  const v4PackedFolder = paths.localDayFolder(sessionsRoot, Date.UTC(2020, 0, 16, 12));
  await mkdir(v4PackedFolder, { recursive: true });
  const v4PackedFile = path.join(v4PackedFolder, `${rolloutName(Date.UTC(2020, 0, 16, 12), v4Packed)}.zst`);
  await writeFile(v4PackedFile, 'zst');
  check('C11 comprimido v4: por el recorrido', (await findCompressedRollout(v4Packed)) === v4PackedFile);
  check('C11 comprimido: algo que no es un uuid da null', (await findCompressedRollout('../../auth')) === null);
}

// C12. scanRollout.
{
  const scanDir = path.join(work, 'scan');
  await mkdir(scanDir, { recursive: true });
  let n = 0;
  const scan = async (content, { id = cid(30), nameId = id } = {}) => {
    const file = path.join(scanDir, `${++n}-${rolloutName(BASE, nameId)}`);
    await writeFile(file, content);
    return scanRollout({ ref: file, sessionId: nameId, group: nameId, mtimeMs: 1234, sizeBytes: 99 });
  };

  const moved = win ? 'D:\\Mi App\\sub' : '/home/u/mi-app/sub';
  const cli = await scan(
    sessionMeta({ id: cid(30) }) + taskStarted(BASE) + turnContext(BASE + 1) + userPair(BASE + 2, '[Image #1] mirá <b>esto</b>', [{ mediaType: 'image/png', data: PNG }]) +
    assistant(BASE + 3, 'ok') + taskStarted(BASE + 4) + turnContext(BASE + 5, { cwd: moved }) + userPair(BASE + 6, 'segundo'));
  check('C12 cli: titulo del primer mensaje sin la etiqueta, first-message, cwd de meta y de reanudar el ultimo',
    cli !== null && cli.summary.title === 'mirá esto' && cli.summary.titleSource === 'first-message' &&
    cli.cwd === CWD && cli.resumeCwd === moved && cli.summary.sessionId === cid(30) &&
    cli.summary.updatedAt === 1234 && cli.summary.sizeBytes === 99 && same(cli.extra, {}), show(cli));
  const stayed = await scan(sessionMeta({ id: cid(30) }) + turnContext(BASE + 1) + userPair(BASE + 2, 'quieto'));
  check('C12 sin cambio de carpeta: resumeCwd null', stayed?.resumeCwd === null && stayed.cwd === CWD);
  const vscode = await scan(sessionMeta({ id: cid(30), source: 'vscode', historyMode: 'legacy' }) + userPair(BASE + 2, 'desde el editor'));
  check('C12 vscode y legacy: se lista', vscode?.summary.title === 'desde el editor');

  check('C12 exec: null', (await scan(sessionMeta({ id: cid(30), source: 'exec' }) + userPair(BASE, 'x'))) === null);
  check('C12 source objeto (subagente): null', (await scan(sessionMeta({ id: cid(30), source: { subagent: 'review' } }) + userPair(BASE, 'x'))) === null);
  check('C12 linea 0 que no es session_meta: null', (await scan(taskStarted(BASE) + sessionMeta({ id: cid(30) }) + userPair(BASE, 'x'))) === null);
  check('C12 history_mode desconocido: null', (await scan(sessionMeta({ id: cid(30), historyMode: 'otro' }) + userPair(BASE, 'x'))) === null);
  check('C12 id del nombre distinto de payload.id: null', (await scan(sessionMeta({ id: cid(31) }) + userPair(BASE, 'x'), { id: cid(31), nameId: cid(30) })) === null);
  check('C12 sin cwd: null', (await scan(sessionMeta({ id: cid(30), cwd: '' }) + userPair(BASE, 'x'))) === null);
  const untitled = await scan(sessionMeta({ id: cid(30) }) + taskStarted(BASE));
  check('C12 sin user_message: el titulo de una sesion sin titulo y none',
    untitled?.summary.title === 'Sesion sin titulo' && untitled.summary.titleSource === 'none', show(untitled?.summary));

  // Lo que usa scanRollout para no leer la cabeza de lo que no se lista.
  const { readHeadLines } = await import('../src/jsonl-reader.ts');
  const headFile = path.join(scanDir, 'cabeza.jsonl');
  await writeFile(headFile, 'uno\n\ndos\ntres\n');
  const asked = [];
  const cut = await readHeadLines(headFile, { maxLines: 40, maxBytes: 1024, stopAfter: (text, index) => { asked.push(`${index}:${text}`); return index === 0; } });
  check('C12 readHeadLines con stopAfter en true en la linea 0: esa sola, y no pregunta mas', same(cut, ['uno']) && same(asked, ['0:uno']), show([cut, asked]));
  asked.length = 0;
  const whole = await readHeadLines(headFile, { maxLines: 40, maxBytes: 1024, stopAfter: (text, index) => { asked.push(`${index}:${text}`); return false; } });
  check('C12 readHeadLines con stopAfter en false: todas, con el indice de las lineas no vacias',
    same(whole, ['uno', 'dos', 'tres']) && same(asked, ['0:uno', '1:dos', '2:tres']), show([whole, asked]));
  const plain = await readHeadLines(headFile, { maxLines: 2, maxBytes: 1024 });
  check('C12 readHeadLines sin stopAfter: como siempre', same(plain, ['uno', 'dos']), show(plain));
  const execTail = await scan(sessionMeta({ id: cid(30), source: 'exec' }) + userPair(BASE, 'x') + turnContext(BASE + 1, { cwd: moved }));
  check('C12 exec con cabeza y cola completas: null igual', execTail === null);
}

// E2 (adelantado): la fuente de historial, sin registrar el adaptador.
{
  const history = createCodexHistory();
  const roots = history.roots();
  check('E2 roots declara las dos raices aunque no existan',
    roots.length === 2 && roots[0].path === sessionsRoot && roots[0].depth === 3 &&
    roots[1].path === archivedRoot && roots[1].depth === 0, show(roots.map((r) => [r.path, r.depth])));
  const good = path.join(sessionsRoot, '2026', '05', '05', rolloutName(BASE, cid(40)));
  check('E2 accepts: un rollout y su comprimido si, history.jsonl y un .zst que no es rollout no',
    roots[0].accepts(good) && roots[0].accepts(`${good}.zst`) && !roots[0].accepts(path.join(codexHome, 'history.jsonl')) &&
    !roots[0].accepts(path.join(codexHome, 'history.jsonl.zst')));
  const archivedRef = path.join(archivedRoot, rolloutName(BASE, cid(41)));
  check('E2 changedRefs de un rollout de sessions o de archived: la ruta y su comprimido',
    same(await history.changedRefs(good), [good, `${good}.zst`]) &&
    same(await history.changedRefs(archivedRef), [archivedRef, `${archivedRef}.zst`]));
  check('E2 changedRefs de history.jsonl o de fuera de las raices: null',
    (await history.changedRefs(path.join(codexHome, 'history.jsonl'))) === null &&
    (await history.changedRefs(path.join(work, rolloutName(BASE, cid(42))))) === null);

  const zst = path.join(paths.localDayFolder(sessionsRoot, BASE), `${rolloutName(BASE, cid(43))}.zst`);
  await mkdir(path.dirname(zst), { recursive: true });
  await writeFile(zst, 'x');
  const listed = await history.list();
  const refs = listed?.map((item) => item.ref) ?? [];
  check('E2 list: los rollouts de sessions y de archived, comprimidos incluidos, sin carpetas que no son de fecha',
    refs.length > 0 && refs.some((ref) => ref === zst) &&
    refs.every((ref) => paths.parseRolloutFileName(path.basename(ref)) !== null || paths.parseCompressedRolloutFileName(path.basename(ref)) !== null) &&
    refs.some((ref) => ref.startsWith(archivedRoot)) && !refs.some((ref) => ref.includes('basura')), show(refs.length));
  const item = listed?.find((entry) => entry.sessionId === cid(20));
  check('E2 cada item: la sesion es su propio grupo', item !== undefined && item.group === cid(20) && item.sizeBytes > 0);
  check('E2 item de una ruta que ya no esta: null', (await history.item(path.join(sessionsRoot, rolloutName(BASE, cid(44))))) === null);
  check('E2 exists con y sin rollout', (await history.exists('', cid(20))) === true && (await history.exists(CWD, cid(45))) === false);
  // `codex resume` descomprime: sin esto, despertar su pestana abria una sesion nueva (§10.12).
  check('E2 exists de una sesion que solo esta comprimida: true', (await history.exists(CWD, cid(25))) === true);
  check('E2 list trae la comprimida', (listed ?? []).some((entry) => entry.sessionId === cid(25)));
  check('E2 fuente de planes', history.plans !== null);
}

// Z. Rollouts comprimidos (§10.12): la app de escritorio de Codex comprime los
// `.jsonl` en `.jsonl.zst`, y `codex resume` reemplaza el comprimido por el
// `.jsonl`. Se leen descomprimidos en memoria y el `.jsonl` gana siempre.
{
  const zstd = await import('../src/agents/codex/compressed-rollout.ts');
  /**
   * Un frame zstd valido con bloques sin comprimir (Raw_Block, RFC 8878): sin
   * compresor a mano en Node 22.14. Los rollouts reales los comprime la app de
   * escritorio; los 17 de la maquina donde se escribio esto se leyeron bien.
   */
  const zstdRaw = (content) => {
    const data = Buffer.from(content);
    const header = Buffer.alloc(9);
    header.writeUInt32LE(0xfd2fb528, 0);
    header[4] = 0xa0; // tamano de 4 bytes y un solo segmento: sin descriptor de ventana
    header.writeUInt32LE(data.length, 5);
    const parts = [header];
    let offset = 0;
    do {
      const size = Math.min(128 * 1024, data.length - offset);
      const block = Buffer.alloc(3);
      block.writeUIntLE((offset + size >= data.length ? 1 : 0) | (size << 3), 0, 3);
      parts.push(block, data.subarray(offset, offset + size));
      offset += size;
    } while (offset < data.length);
    return Buffer.concat(parts);
  };
  const writePacked = async (base, id, content, folderMs) => {
    const folder = paths.localDayFolder(base, folderMs);
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, `${rolloutName(folderMs, id)}.zst`);
    await writeFile(file, zstdRaw(content));
    return file;
  };

  const text = 'línea uno ñ\n{"a":1}\n';
  check('Z1 un frame de bloques sin comprimir vuelve igual', zstd.decompressRolloutBytes(zstdRaw(text)).toString('utf8') === text);
  const big = `${'x'.repeat(300 * 1024)}\nfin\n`;
  check('Z1 tres bloques: vuelve entero', zstd.decompressRolloutBytes(zstdRaw(big)).toString('utf8') === big);
  const zlib = await import('node:zlib');
  if (typeof zlib.zstdCompressSync === 'function') {
    check('Z1 un frame comprimido de verdad (zlib de este Node)',
      zstd.decompressRolloutBytes(zlib.zstdCompressSync(Buffer.from(big))).toString('utf8') === big);
  } else {
    console.log('     Z1 este Node no comprime zstd: se salta el frame comprimido de verdad');
  }
  let garbage = null;
  try {
    zstd.decompressRolloutBytes(Buffer.from('esto no es zstd'));
  } catch (error) {
    garbage = error;
  }
  check('Z1 algo que no es zstd lanza', garbage !== null);
  check('Z1 nombres: comprimido y su .jsonl',
    zstd.isCompressedRollout('C:\\x\\rollout-a.JSONL.ZST') && !zstd.isCompressedRollout('rollout-a.jsonl') &&
    zstd.plainRolloutPathOf('d/r.jsonl.zst') === 'd/r.jsonl' && zstd.compressedRolloutPathOf('d/r.jsonl') === 'd/r.jsonl.zst');

  // Z2. La barra: cabeza y cola del comprimido.
  const moved = win ? 'D:\\Mi App\\sub' : '/home/u/mi-app/sub';
  const packedId = cid(60);
  const packedContent = sessionMeta({ id: packedId }) + taskStarted(BASE) + turnContext(BASE + 1) +
    userPair(BASE + 2, 'desde el comprimido', [{ mediaType: 'image/png', data: PNG }]) + assistant(BASE + 3, 'listo') +
    turnContext(BASE + 4, { cwd: moved });
  const packedFile = await writePacked(sessionsRoot, packedId, packedContent, paths.uuidV7Millis(packedId));
  const history = createCodexHistory();
  const packedItem = await history.item(packedFile);
  const scanned = packedItem === null ? null : await history.scan(packedItem);
  check('Z2 item y scan de un comprimido: titulo, cwd y carpeta de reanudar',
    packedItem?.sessionId === packedId && scanned?.summary.title === 'desde el comprimido' &&
    scanned.cwd === CWD && scanned.resumeCwd === moved, show(scanned?.summary));
  check('Z2 accepts y changedRefs: las dos formas de la sesion, siempre juntas',
    history.roots()[0].accepts(packedFile) &&
    same(await history.changedRefs(packedFile), [zstd.plainRolloutPathOf(packedFile), packedFile]) &&
    same(await history.changedRefs(zstd.plainRolloutPathOf(packedFile)), [zstd.plainRolloutPathOf(packedFile), packedFile]));
  const listedPacked = (await history.list())?.filter((entry) => entry.sessionId === packedId) ?? [];
  check('Z2 list trae el comprimido sin .jsonl', listedPacked.length === 1 && listedPacked[0].ref === packedFile);
  check('Z2 exists del comprimido', (await history.exists(CWD, packedId)) === true);

  // Z3. El seguidor de un comprimido, y `codex resume` que lo reemplaza.
  let clock = 5_000_000;
  const follower = new CodexSessionFollower(CWD, packedId, { now: () => clock });
  await follower.start();
  const first = await follower.poll();
  check('Z3 el seguidor lee el comprimido: live, con sus eventos y su ruta',
    follower.getState() === 'live' && first.added.length === 2 && follower.label === packedFile &&
    follower.sourcePath === packedFile, shape(first.added));
  const userEvent = first.added.find((event) => event.role === 'user');
  const image = userEvent === undefined ? null : await follower.readImage(userEvent.eventId, 0, 'content');
  check('Z3 la miniatura sale del comprimido', image?.mediaType === 'image/png' && image.data === PNG);
  const quiet = await follower.poll();
  check('Z3 otra vuelta sin cambios: nada nuevo', quiet.reset === false && quiet.added.length === 0);

  const plainFile = zstd.plainRolloutPathOf(packedFile);
  await writeFile(plainFile, packedContent + userPair(BASE + 10, 'reanudada') + assistant(BASE + 11, 'sigo'));
  check('Z3 con las dos formas: list trae solo el .jsonl, y el comprimido no es item',
    ((await history.list()) ?? []).filter((entry) => entry.sessionId === packedId).map((entry) => entry.ref).join() === plainFile &&
    (await history.item(packedFile)) === null);
  await rm(packedFile);
  check('Z3 un aviso del .jsonl de su sesion: true', follower.noticeChange(plainFile) === true);
  const resumed = await follower.poll();
  check('Z3 codex resume lo reemplazo: reinicio, todo desde el .jsonl y la ruta nueva',
    resumed.reset === true && resumed.added.length === 4 && follower.label === plainFile &&
    resumed.added.at(-1)?.parts[0]?.text === 'sigo', shape(resumed.added));
  check('Z3 un aviso de otra sesion sigue siendo false', follower.noticeChange(path.join(path.dirname(plainFile), rolloutName(BASE, cid(61)))) === false);

  // Z4. La app de escritorio comprime el que se esta siguiendo.
  const repacked = zstd.compressedRolloutPathOf(plainFile);
  await writeFile(repacked, zstdRaw(await readFile(plainFile)));
  await rm(plainFile);
  clock += 2_000;
  const packedAgain = await follower.poll();
  check('Z4 el .jsonl se comprimio: reinicio, los mismos eventos y la ruta del comprimido',
    packedAgain.reset === true && packedAgain.added.length === 4 && follower.label === repacked && follower.getState() === 'live',
    `${packedAgain.reset} ${packedAgain.added.length} ${follower.label}`);

  // Z5. Desaparece sin otra forma: queda esperando, sin reinicios de mas.
  await rm(repacked);
  clock += 2_000;
  const gone = await follower.poll();
  check('Z5 sin ninguna de las dos formas: reinicio una vez y waiting', gone.reset === true && follower.getState() === 'waiting');
  clock += 2_000;
  const still = await follower.poll();
  check('Z5 la vuelta siguiente: nada', still.reset === false && still.added.length === 0);
}

// P. Las paginas de la 0.172 (§10.26): volver atras abre otro archivo de la
// misma sesion, con un `history_base` que dice hasta donde vale lo anterior, y
// la conversacion sigue en la pagina mas nueva. Medido: el corte es el byte
// donde empieza el `task_started` del turno deshecho, las paginas se encadenan,
// y una sin `history_base` es haber vuelto al primer mensaje.
{
  const finder = await import('../src/agents/codex/find-rollout.ts');
  const paged = await import('../src/agents/codex/paged-rollout.ts');
  const { createRolloutFiles } = await import('../src/agents/codex/compressed-rollout.ts');

  /** Un uuid v7 con esa hora, como los ids de pagina de Codex. */
  const v7 = (ms, n) => {
    const hex = Math.floor(ms).toString(16).padStart(12, '0');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-9000-${String(n).padStart(12, '0')}`;
  };
  const pageName = (ms, sessionId, pageId) => rolloutName(ms, sessionId).replace(/\.jsonl$/, `_${pageId}.jsonl`);
  const writePage = async (sessionId, pageId, content, folderMs) => {
    const folder = paths.localDayFolder(sessionsRoot, folderMs);
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, pageName(folderMs, sessionId, pageId));
    await writeFile(file, content);
    return file;
  };
  const pageMeta = (sessionId, base) => rec(BASE + 9000, 'session_meta', {
    id: sessionId, timestamp: iso(BASE), cwd: CWD, originator: 'codex-tui', cli_version: '0.172.0', source: 'cli',
    model_provider: 'openai', base_instructions: { text: 'Instrucciones de base.' }, history_mode: 'paginated',
    ...(base === undefined ? {} : { history_base: base }),
  });
  const turn = (ms, text, images = []) =>
    taskStarted(ms) + turnContext(ms + 1) + userPair(ms + 2, text, images) + assistant(ms + 4, `ok ${text}`) + turnEnd(ms + 5, 'task_complete', 900);
  const bytes = (text) => Buffer.byteLength(text);
  const linesIn = (text) => text.split('\n').length - 1;
  const baseOf = (threadId, before) => ({ thread_id: threadId, end_ordinal_exclusive: linesIn(before), end_byte_offset: bytes(before) });
  const texts = (events) => events.map((event) => event.parts.filter((part) => part.kind === 'text').map((part) => part.text).join(''));
  const readAll = async (files, filePath) => {
    const size = await files.size(filePath);
    const handle = await files.open(filePath);
    try {
      const buffer = Buffer.alloc(size);
      let done = 0;
      // De a trozos que cruzan los cortes, como lee el seguidor.
      while (done < size) {
        const { bytesRead } = await handle.read(buffer, done, Math.min(7, size - done), done);
        if (bytesRead === 0) break;
        done += bytesRead;
      }
      return buffer.subarray(0, done).toString('utf8');
    } finally {
      await handle.close();
    }
  };
  const followAll = async (sessionId) => {
    const follower = new CodexSessionFollower(CWD, sessionId);
    await follower.start();
    const result = await follower.poll();
    return { follower, result };
  };

  // P1. Los nombres.
  const sid = cid(90);
  const sessionMs = paths.uuidV7Millis(sid);
  const p1 = v7(sessionMs + 3 * DAY, 1);
  const sample = pageName(sessionMs, sid, p1);
  const parsedPage = paths.parseRolloutPageFileName(sample);
  check('P1 el nombre de una pagina: la sesion y la pagina',
    parsedPage?.sessionId === sid && parsedPage.pageId === p1 &&
    paths.parseCompressedRolloutPageFileName(`${sample}.zst`)?.pageId === p1, show(parsedPage));
  check('P1 el descubrimiento sigue sin ver paginas: parseRolloutFileName da null',
    paths.parseRolloutFileName(sample) === null && paths.parseCompressedRolloutFileName(`${sample}.zst`) === null);
  check('P1 parseAnyRolloutFileName: las cuatro formas',
    paths.parseAnyRolloutFileName(rolloutName(BASE, sid))?.pageId === null &&
    paths.parseAnyRolloutFileName(`${rolloutName(BASE, sid)}.zst`)?.compressed === true &&
    paths.parseAnyRolloutFileName(sample)?.pageId === p1 &&
    paths.parseAnyRolloutFileName(`${sample}.zst`)?.compressed === true &&
    paths.parseAnyRolloutFileName('rollout-otra-cosa.jsonl') === null);
  check('P1 isRolloutPage mira solo el nombre', paged.isRolloutPage(path.join(work, sample)) && !paged.isRolloutPage(path.join(work, rolloutName(BASE, sid))));
  const older = pageName(sessionMs, sid, v7(sessionMs + DAY, 2));
  check('P1 cual se lee: pagina > sesion, la mas nueva > la vieja, el .jsonl > su comprimido',
    finder.compareRolloutFiles(sample, rolloutName(BASE, sid)) > 0 && finder.compareRolloutFiles(older, sample) < 0 &&
    finder.compareRolloutFiles(`${sample}.zst`, sample) < 0 &&
    finder.currentRolloutOf([rolloutName(BASE, sid), `${sample}.zst`, older, sample]) === sample);

  // La sesion: tres turnos en su archivo, y cuatro paginas en carpetas de dias despues.
  const head0 = sessionMeta({ id: sid, historyMode: 'paginated' });
  const t1 = turn(BASE + 10, 'uno');
  const t2 = turn(BASE + 20, 'dos');
  const t3 = turn(BASE + 30, 'tres');
  const baseFile = await writeRollout(sessionsRoot, sid, head0 + t1 + t2 + t3, sessionMs);

  // Pagina 1: volver a "dos" (deshace dos y tres).
  const page1Meta = pageMeta(sid, baseOf(sid, head0 + t1));
  const p1a = turn(BASE + 40, 'dos editado');
  const p1b = turn(BASE + 50, 'cuatro');
  const page1 = await writePage(sid, p1, page1Meta + p1a + p1b, sessionMs + 3 * DAY);
  // Pagina 2: volver a "cuatro", dentro de la pagina 1.
  const p2 = v7(sessionMs + 3 * DAY + 60_000, 2);
  const page2Meta = pageMeta(sid, baseOf(p1, page1Meta + p1a));
  const p2a = turn(BASE + 60, 'cuatro bis');
  const page2 = await writePage(sid, p2, page2Meta + p2a, sessionMs + 3 * DAY);

  // P2. Encontrarlas.
  const found = await finder.findSessionPages(sid);
  check('P2 findSessionPages: las dos, en la carpeta de tres dias despues', found.length === 2 && found.includes(page1) && found.includes(page2), show(found));
  check('P2 findReadableRollout da la mas nueva, y findSessionRollout el de la sesion',
    (await finder.findReadableRollout(sid)) === page2 && (await finder.findSessionRollout(sid)) === baseFile);
  check('P2 una sesion sin paginas: su archivo, como antes', (await finder.findReadableRollout(cid(4))) === (await findRollout(cid(4))));

  // P3. La conversacion entera desde la pagina 1, y desde la 2.
  paged.forgetPagedRollouts();
  const files = createRolloutFiles();
  check('P3 desde la pagina 1: lo de antes del corte y la pagina sin su linea 0',
    (await readAll(files, page1)) === head0 + t1 + p1a + p1b);
  check('P3 desde la pagina 2: la sesion, la pagina 1 hasta su corte y la 2',
    (await readAll(createRolloutFiles(), page2)) === head0 + t1 + p1a + p2a);
  check('P3 el tamano es el de lo que se entrega', (await files.size(page2)) === bytes(head0 + t1 + p1a + p2a));
  const { follower: chainFollower, result: chainRead } = await followAll(sid);
  check('P3 el seguidor de la sesion lee la pagina mas nueva, entera',
    chainFollower.sourcePath === page2 && chainFollower.getState() === 'live' &&
    same(texts(chainRead.added), ['uno', 'ok uno', 'dos editado', 'ok dos editado', 'cuatro bis', 'ok cuatro bis']), show(texts(chainRead.added)));
  check('P3 los ids de lo que quedo son los de la sesion: la misma linea',
    chainRead.added[0]?.eventId === `line-${linesIn(head0 + taskStarted(BASE + 10) + turnContext(BASE + 11)) + 2}`, chainRead.added[0]?.eventId);
  await appendFile(page2, turn(BASE + 70, 'cinco'));
  const grown = await chainFollower.poll();
  check('P3 lo que Codex sigue escribiendo en la pagina llega sin reinicio',
    grown.reset === false && same(texts(grown.added), ['cinco', 'ok cinco']), show(texts(grown.added)));

  // P4. La barra: una fila por sesion, la de la pagina mas nueva.
  const history = createCodexHistory();
  const listed = ((await history.list()) ?? []).filter((item) => item.sessionId === sid);
  check('P4 list: una sola fila, la pagina mas nueva', listed.length === 1 && listed[0].ref === page2, show(listed.map((item) => item.ref)));
  check('P4 item del archivo de la sesion y de la pagina vieja: null; de la nueva: el item',
    (await history.item(baseFile)) === null && (await history.item(page1)) === null && (await history.item(page2))?.ref === page2);
  const scanned = await history.scan(await history.item(page2));
  check('P4 el titulo y la carpeta salen del principio de la conversacion', scanned?.summary.title === 'uno' && scanned.cwd === CWD, show(scanned?.summary));
  check('P4 accepts las paginas', history.roots()[0].accepts(page2) && history.roots()[0].accepts(`${page2}.zst`));
  const refs = (await history.changedRefs(page2)) ?? [];
  check('P4 changedRefs de una pagina: la sesion y todas sus paginas, con sus comprimidos',
    [baseFile, `${baseFile}.zst`, page1, `${page1}.zst`, page2, `${page2}.zst`].every((ref) => refs.includes(ref)), show(refs));
  const baseRefs = (await history.changedRefs(baseFile)) ?? [];
  check('P4 changedRefs del archivo de la sesion tambien trae las paginas', baseRefs.includes(page2) && baseRefs.includes(baseFile));
  check('P4 exists', (await history.exists(CWD, sid)) === true);

  // P5. Volver al primer mensaje: una pagina sin history_base, que empieza vacia.
  const p3 = v7(sessionMs + 3 * DAY + 120_000, 3);
  const page3Meta = pageMeta(sid);
  const p3a = turn(BASE + 80, 'desde cero');
  const p3b = turn(BASE + 90, 'otra');
  const page3 = await writePage(sid, p3, page3Meta + p3a + p3b, sessionMs + 3 * DAY);
  check('P5 una pagina raiz se lee entera, con su propia linea 0', (await readAll(createRolloutFiles(), page3)) === page3Meta + p3a + p3b);
  // Pagina 4: volver a "otra", dentro de la raiz.
  const p4 = v7(sessionMs + 3 * DAY + 180_000, 4);
  const page4 = await writePage(sid, p4, pageMeta(sid, baseOf(p3, page3Meta + p3a)) + turn(BASE + 100, 'otra bis'), sessionMs + 3 * DAY);
  check('P5 una pagina encadenada a la raiz', (await readAll(createRolloutFiles(), page4)) === page3Meta + p3a + turn(BASE + 100, 'otra bis'));
  const rootScan = await history.scan(await history.item(page4));
  check('P5 el titulo es el primer mensaje de despues de volver', rootScan?.summary.title === 'desde cero', show(rootScan?.summary));

  // P6. Una cadena que no cierra: la pagina sola, con su linea 0, y un aviso en el log.
  const brokenId = cid(91);
  const brokenMs = paths.uuidV7Millis(brokenId);
  const brokenHead = sessionMeta({ id: brokenId, historyMode: 'paginated' });
  const brokenTurn = turn(BASE + 10, 'roto');
  await writeRollout(sessionsRoot, brokenId, brokenHead + brokenTurn + turn(BASE + 20, 'despues'), brokenMs);
  const cases = [
    ['falta el archivo de antes', { thread_id: v7(brokenMs + 1000, 99), end_ordinal_exclusive: 1, end_byte_offset: bytes(brokenHead) }],
    ['el corte no cae al principio de una linea', { ...baseOf(brokenId, brokenHead + brokenTurn), end_byte_offset: bytes(brokenHead + brokenTurn) + 3 }],
    ['el corte pasa el final', { ...baseOf(brokenId, brokenHead), end_byte_offset: 10_000_000 }],
    ['el corte cae en la linea 0', { ...baseOf(brokenId, brokenHead), end_byte_offset: 0 }],
    ['un history_base que no se entiende', { thread_id: 7 }],
  ];
  let n = 10;
  for (const [label, base] of cases) {
    n += 1;
    const pageContent = pageMeta(brokenId, base) + turn(BASE + 200 + n, `sola ${n}`);
    const file = await writePage(brokenId, v7(brokenMs + n * 60_000, n), pageContent, brokenMs);
    paged.forgetPagedRollouts();
    let first = '';
    let second = '';
    const warnings = await captureWarnings(async () => {
      first = await readAll(createRolloutFiles(), file);
      second = await readAll(createRolloutFiles(), file);
    });
    check(`P6 ${label}: la pagina sola, y un solo aviso`,
      first === pageContent && second === pageContent && warnings.length === 1 && warnings[0].includes(path.basename(file)), show(warnings));
    await rm(file);
  }
  // Una vuelta: dos paginas que se nombran entre si, cada corte al final de la linea 0 de la otra.
  const cycleA = v7(brokenMs + 50 * 60_000, 50);
  const cycleB = v7(brokenMs + 51 * 60_000, 51);
  const cycleMeta = (other, offset) => pageMeta(brokenId, { thread_id: other, end_ordinal_exclusive: 1, end_byte_offset: offset });
  const lenA = bytes(cycleMeta(cycleB, 999));
  const lenB = bytes(cycleMeta(cycleA, 999));
  const cycleAContent = cycleMeta(cycleB, lenB) + turn(BASE + 300, 'vuelta a');
  check('P6 control del fixture: los cortes de la vuelta caen al final de cada linea 0',
    bytes(cycleMeta(cycleB, lenB)) === lenA && bytes(cycleMeta(cycleA, lenA)) === lenB);
  const cycleAFile = await writePage(brokenId, cycleA, cycleAContent, brokenMs);
  await writePage(brokenId, cycleB, cycleMeta(cycleA, lenA) + turn(BASE + 310, 'vuelta b'), brokenMs);
  paged.forgetPagedRollouts();
  let cycleRead = '';
  const cycleWarnings = await captureWarnings(async () => {
    cycleRead = await readAll(createRolloutFiles(), cycleAFile);
  });
  check('P6 una vuelta entre paginas: la pagina sola', cycleRead === cycleAContent && cycleWarnings.some((text) => text.includes('circle')), show(cycleWarnings));
  // Una pagina con el nombre de esta sesion y la linea 0 de otra: no se le pega lo de esta.
  const foreignContent = pageMeta(cid(92), baseOf(brokenId, brokenHead + brokenTurn)) + turn(BASE + 400, 'ajena');
  const foreignFile = await writePage(brokenId, v7(brokenMs + 60 * 60_000, 60), foreignContent, brokenMs);
  paged.forgetPagedRollouts();
  let foreignRead = '';
  const foreignWarnings = await captureWarnings(async () => {
    foreignRead = await readAll(createRolloutFiles(), foreignFile);
  });
  check('P6 una pagina con la linea 0 de otra sesion: sola, sin lo de esta',
    foreignRead === foreignContent && foreignWarnings.some((text) => text.includes('another session')), show(foreignWarnings));
  await rm(foreignFile);

  // P7. Una pagina con la linea 0 a medio escribir: todavia no hay nada que leer.
  const halfId = cid(92);
  const halfMs = paths.uuidV7Millis(halfId);
  await writeRollout(sessionsRoot, halfId, sessionMeta({ id: halfId }) + turn(BASE + 10, 'medio'), halfMs);
  const halfMeta = pageMeta(halfId, baseOf(halfId, sessionMeta({ id: halfId })));
  const halfFile = await writePage(halfId, v7(halfMs + 60_000, 1), halfMeta.slice(0, 40), halfMs);
  paged.forgetPagedRollouts();
  let halfError = null;
  try {
    await createRolloutFiles().size(halfFile);
  } catch (error) {
    halfError = error;
  }
  check('P7 la linea 0 sin terminar: size lanza (el seguidor espera)', halfError instanceof paged.IncompleteLineZeroError, String(halfError));
  await writeFile(halfFile, halfMeta + turn(BASE + 20, 'ya entera'));
  check('P7 cuando termina de escribirse, se lee', (await readAll(createRolloutFiles(), halfFile)) === sessionMeta({ id: halfId }) + turn(BASE + 20, 'ya entera'));

  // P8. El seguidor que mira la sesion cuando se vuelve atras: por el aviso, por quien lo hizo, o mirando hoy.
  const liveId = cid(93);
  const liveMs = paths.uuidV7Millis(liveId);
  const liveHead = sessionMeta({ id: liveId, historyMode: 'paginated' });
  const l1 = turn(BASE + 10, 'con imagen', [{ mediaType: 'image/png', data: PNG }]);
  const l2 = turn(BASE + 20, 'segundo');
  await writeRollout(sessionsRoot, liveId, liveHead + l1 + l2, liveMs);
  let clock = 9_000_000;
  const live = new CodexSessionFollower(CWD, liveId, { now: () => clock });
  await live.start();
  const before = await live.poll();
  check('P8 antes de volver: los dos turnos', same(texts(before.added), ['con imagen', 'ok con imagen', 'segundo', 'ok segundo']), show(texts(before.added)));
  const imageEvent = before.added[0];

  const lp1 = v7(liveMs + 60_000, 1);
  const livePage1 = await writePage(liveId, lp1, pageMeta(liveId, baseOf(liveId, liveHead + l1)), liveMs);
  check('P8 un aviso de una pagina de su sesion: true', live.noticeChange(livePage1) === true);
  const switched = await live.poll();
  check('P8 pasa a la pagina: reinicio y sin lo deshecho',
    switched.reset === true && live.sourcePath === livePage1 && same(texts(switched.added), ['con imagen', 'ok con imagen']), show(texts(switched.added)));
  const kept = switched.added[0];
  check('P8 el mensaje que quedo conserva su id', kept?.eventId === imageEvent?.eventId);
  const image = kept === undefined ? null : await live.readImage(kept.eventId, 0, 'content');
  check('P8 su imagen se lee desde la pagina: esta en el archivo de antes', image?.mediaType === 'image/png' && image.data === PNG);

  await appendFile(livePage1, turn(BASE + 30, 'tercero'));
  const lp2 = v7(liveMs + 120_000, 2);
  const livePage1Content = await readFile(livePage1, 'utf8');
  const livePage2 = await writePage(liveId, lp2, pageMeta(liveId, baseOf(lp1, livePage1Content.slice(0, livePage1Content.indexOf('\n') + 1))), liveMs);
  live.lookAgain();
  const viaApp = await live.poll();
  check('P8 lookAgain: pasa a la pagina nueva sin aviso del watcher',
    viaApp.reset === true && live.sourcePath === livePage2 && same(texts(viaApp.added), ['con imagen', 'ok con imagen']), show(texts(viaApp.added)));

  // Sin aviso ni lookAgain: la pagina nace en la carpeta de hoy, y se mira cada 5 s.
  const now = Date.now();
  const livePage3 = await writePage(liveId, v7(now, 3), pageMeta(liveId), now);
  const quiet = await live.poll();
  check('P8 sin aviso, antes de los 5 s: sigue en la que estaba', quiet.reset === false && live.sourcePath === livePage2);
  clock += 5_000;
  const checked = await live.poll();
  check('P8 a los 5 s mira la carpeta de hoy y pasa a la pagina nueva',
    checked.reset === true && live.sourcePath === livePage3 && checked.added.length === 0, `${live.sourcePath} ${checked.added.length}`);
  await rm(livePage3);

  // P9. El indice: la fila de la sesion pasa a la pagina nueva, sin duplicarse.
  const { SessionIndex } = await import('../src/session-index.ts');
  const { sessionIndexCachePath } = await import('../src/paths.ts');
  const indexAdapter = { id: 'codex', history: createCodexHistory() };
  const index = new SessionIndex({ all: () => [{ adapter: indexAdapter, location: null }], adapter: () => indexAdapter });
  await index.scan();
  const rowsOf = (id) => index.nativeSessions().filter((session) => session.summary.sessionId === id);
  check('P9 el indice: una fila de la sesion, la de su pagina mas nueva', rowsOf(liveId).length === 1 && rowsOf(liveId)[0].ref === livePage2, show(rowsOf(liveId).map((s) => s.ref)));
  const lp4 = v7(liveMs + 180_000, 4);
  const livePage4 = await writePage(liveId, lp4, pageMeta(liveId, baseOf(liveId, liveHead + l1)) + turn(BASE + 40, 'cuarto'), liveMs);
  await index.refreshPath('codex', livePage4);
  check('P9 aparece otra pagina: sigue una fila, ahora la nueva', rowsOf(liveId).length === 1 && rowsOf(liveId)[0].ref === livePage4, show(rowsOf(liveId).map((s) => s.ref)));
  await index.refreshPath('codex', path.join(paths.localDayFolder(sessionsRoot, liveMs), rolloutName(liveMs, liveId)));
  check('P9 un aviso del archivo de la sesion no la vuelve a poner', rowsOf(liveId).length === 1 && rowsOf(liveId)[0].ref === livePage4, show(rowsOf(liveId).map((s) => s.ref)));
  await rm(sessionIndexCachePath(), { force: true });

  // P10. El texto entero de un mensaje, para el cuadro al volver atras (hito 64): de la conversacion entera, por su id.
  const { readCodexPromptText } = await import('../src/agents/codex/rewind.ts');
  const { result: whole } = await followAll(liveId);
  const idOf = (wanted) => whole.added.find((event) => event.role === 'user' && texts([event])[0] === wanted)?.eventId ?? null;
  const fourthId = idOf('cuarto');
  const imageId = idOf('con imagen');
  check('P10 (control del fixture) la pagina nueva trae el mensaje de antes y el suyo', fourthId !== null && imageId !== null, show(texts(whole.added)));
  check('P10 el texto entero de un mensaje: el de la pagina y el que quedo del archivo de antes, sin la marca de su imagen',
    (await readCodexPromptText(liveId, fourthId ?? '')) === 'cuarto' && (await readCodexPromptText(liveId, imageId ?? '')) === 'con imagen');
  check('P10 un id que no es de una linea, o una linea que no es un mensaje: null',
    (await readCodexPromptText(liveId, 'u1')) === null && (await readCodexPromptText(liveId, 'line-1')) === null &&
      (await readCodexPromptText(cid(99), fourthId ?? '')) === null);

  // P11. Volver atras se ofrece desde la 0.172, la version medida, y sin deshacer archivos.
  const codexIndex = await import('../src/agents/codex/index.ts');
  const versions = ['codex-cli 0.171.0', 'codex-cli 0.172.0', 'codex-cli 0.180.2', 'codex-cli 1.0.0', null, 'dev'];
  check('P11 la version: desde la 0.172', same(versions.map(codexIndex.supportsCodexRewindVersion), [false, true, true, true, false, false]));
  const caps172 = codexIndex.codexCapabilitiesForVersion('codex-cli 0.172.0');
  const caps171 = codexIndex.codexCapabilitiesForVersion('codex-cli 0.171.0');
  check('P11 con la 0.172: rewind, sin deshacer archivos y Editar por el menu; con la 0.171, como antes',
    caps172.rewind === true && caps172.rewindKeepsFiles === true && caps172.editSentByRewind === true && caps172.nativeVoice !== undefined &&
      same(caps171, { ...codexIndex.CODEX_CAPABILITIES, nativeVoice: caps172.nativeVoice }), show({ caps172, caps171 }));
  const probe = codexIndex.createCodexAdapter();
  check('P11 el adaptador trae el conductor del menu', probe.rewind !== undefined);
  probe.dispose();

  // P12. El respaldo (§13) copia la conversacion de despues de volver: la pagina mas nueva, entera, sin lo deshecho.
  const { readWholeSession } = await import('../src/vault/read-session.ts');
  const baseOnly = await readAll(createRolloutFiles(), path.join(paths.localDayFolder(sessionsRoot, liveMs), rolloutName(liveMs, liveId)));
  check('P12 (control del fixture) el archivo de la sesion todavia tiene lo deshecho', baseOnly.includes('segundo'));
  const backup = await readWholeSession(createCodexHistory(), { cwd: CWD, sessionId: liveId },
    { textMaxChars: Infinity, toolInputMaxChars: Infinity, toolResultMaxChars: 64_000 });
  const backupTexts = texts(backup?.events ?? []).filter((text) => text.length > 0);
  check('P12 el respaldo lee lo de la pagina mas nueva: lo de antes del corte y lo suyo, sin lo deshecho',
    backup?.state === 'live' && same(backupTexts, ['con imagen', 'ok con imagen', 'cuarto', 'ok cuarto']), show(backupTexts));
  const backupImageEvent = backup?.events.find((event) => texts([event])[0] === 'con imagen');
  const backupImage = backupImageEvent === undefined ? null : await backup.readImage(backupImageEvent.eventId, 0, 'content');
  check('P12 y la imagen del mensaje que quedo en el archivo de antes', backupImage?.mediaType === 'image/png' && backupImage.data === PNG);
}

// C13. pickPendingTab, pura.
{
  const key = (cwd, platform = 'win32') => shared.normalizeCwdKey(cwd, platform);
  const cand = (over) => ({ path: 'p', sessionId: cid(50), cwdKey: key('D:\\Mi App'), createdAt: 10_000, interactive: true, firstText: 'hola', ...over });
  const tab = (terminalId, launchedAt, over = {}) => ({ terminalId, cwdKey: key('D:\\Mi App'), launchedAt, submitted: [], ...over });

  const a = pickPendingTab(cand({ cwdKey: key('d:/mi app/') }), [tab('t1', 9_000)]);
  check('C13 (a) mismo cwd con otra mayuscula y barra final: elegida, por lanzamiento, segura',
    same(a, { terminalId: 't1', confirmedByText: false, uncertain: false, reason: null }), show(a));
  check('C13 (b) otro cwd: null', pickPendingTab(cand({ cwdKey: key('D:\\Otra') }), [tab('t1', 9_000)]) === null);
  check('C13 (c) rollout creado 2 s antes del lanzamiento: null', pickPendingTab(cand({ createdAt: 7_000 }), [tab('t1', 9_000)]) === null);
  check('C13 (c) dentro del margen de 1 s: elegida', pickPendingTab(cand({ createdAt: 8_200 }), [tab('t1', 9_000)])?.terminalId === 't1');

  const pair = [tab('vieja', 0), tab('nueva', 5_000)];
  check('C13 (d) rollout creado entre las dos: la primera', pickPendingTab(cand({ createdAt: 2_000 }), pair)?.terminalId === 'vieja');
  const d2 = pickPendingTab(cand({ createdAt: 7_000 }), pair);
  check('C13 (d) rollout despues de la segunda: la segunda, segura', d2?.terminalId === 'nueva' && d2.uncertain === false, show(d2));
  const e = pickPendingTab(cand({ createdAt: 2_000 }), [tab('vieja', 0), tab('nueva', 800)]);
  check('C13 (e) dos lanzamientos a 800 ms: la mas nueva y dudosa', e?.terminalId === 'nueva' && e.uncertain === true && /1\.5 s/.test(e.reason ?? ''), show(e));
  const f = pickPendingTab(cand({ createdAt: 7_000 }), [tab('vieja', 0, { submitted: ['hola'] }), tab('nueva', 5_000)]);
  check('C13 (f) el texto casa con la mas vieja: la mas vieja, confirmada', f?.terminalId === 'vieja' && f.confirmedByText === true && f.uncertain === false, show(f));
  const g = pickPendingTab(cand({ firstText: 'otra cosa' }), [tab('t1', 9_000, { submitted: ['hola'] })]);
  check('C13 (g) la elegida mando otro texto: elegida y dudosa', g?.terminalId === 't1' && g.uncertain === true && /first message/.test(g.reason ?? ''), show(g));
  const twice = pickPendingTab(cand({ createdAt: 7_000 }), [tab('vieja', 0, { submitted: ['hola'] }), tab('nueva', 5_000, { submitted: ['hola'] })]);
  check('C13 dos pestanas mandaron el mismo texto: la mas nueva y dudosa', twice?.terminalId === 'nueva' && twice.uncertain === true && twice.confirmedByText === true);
  const h = pickPendingTab(cand({ firstText: null }), [tab('t1', 9_000)], [{ terminalId: 'casada', cwdKey: key('D:\\Mi App') }]);
  check('C13 (M4) otra pestana ya casada en el mismo proyecto: dudosa', h?.terminalId === 't1' && h.uncertain === true && /another Codex tab/.test(h.reason ?? ''), show(h));
  const h2 = pickPendingTab(cand({}), [tab('t1', 9_000)], [{ terminalId: 'casada', cwdKey: key('D:\\Otra') }]);
  check('C13 (M4) casada en otro proyecto: segura', h2?.uncertain === false);
  const h3 = pickPendingTab(cand({}), [tab('t1', 9_000, { submitted: ['hola'] })], [{ terminalId: 'casada', cwdKey: key('D:\\Mi App') }]);
  check('C13 (M4) con el texto confirmado, la casada no la vuelve dudosa', h3?.confirmedByText === true && h3.uncertain === false);
  const linux = pickPendingTab(cand({ cwdKey: key('/Home/u', 'linux') }), [tab('t1', 9_000, { cwdKey: key('/home/u', 'linux') })]);
  check('C13 linux: las mayusculas cuentan', linux === null);
}

// C14. CodexSessionDiscovery de punta a punta.
{
  const discRoot = path.join(root, 'disc', 'sessions');
  await mkdir(discRoot, { recursive: true });
  // El reloj falso va por detras del de verdad: los rollouts se escriben con el
  // mtime real, y uno "anterior" a todo lanzamiento se salta sin leer.
  const T0 = Date.now() - 900_000;
  let clock = T0 + 20_000;
  const discovery = new CodexSessionDiscovery({ pollMs: 2_000_000_000, now: () => clock, sessionsRoot: () => discRoot });
  const reports = [];
  const register = (terminalId, launchedAt, cwd = CWD) =>
    discovery.register({ terminalId, cwd, launchedAt, reportSessionId: (id) => reports.push(`${terminalId}=${id}`) });
  const did = (n) => `019f0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
  const writeDisc = (id, content, createdAt) => writeRollout(discRoot, id, content, createdAt);

  const hookA = register('tab-a', T0);
  const hookB = register('tab-b', T0 + 5_000);
  check('C14 dos pendientes y el sondeo andando', discovery.pendingCount() === 2 && discovery.isPolling());
  hookB.onSubmitted('  hola\r\n  codex ');

  await writeDisc(did(1), sessionMeta({ id: did(1), createdAt: T0 + 6_000 }) + taskStarted(T0 + 6_001) + userPair(T0 + 6_002, 'hola codex'), T0 + 6_000);
  await writeDisc(did(2), sessionMeta({ id: did(2), createdAt: T0 + 6_500, source: 'exec' }) + userPair(T0 + 6_501, 'otra app'), T0 + 6_500);
  await writeDisc(did(3), sessionMeta({ id: did(3), createdAt: T0 + 6_600, cwd: OTHER_CWD }) + userPair(T0 + 6_601, 'hola codex'), T0 + 6_600);
  const first = await captureWarnings(() => discovery.scanOnce());
  check('C14 una pasada: reportSessionId una vez, en la segunda, con su id', same(reports, [`tab-b=${did(1)}`]), show(reports));
  check('C14 confirmada por texto: sin aviso', first.length === 0, first.join(' | '));
  await discovery.scanOnce();
  check('C14 otra pasada: nada nuevo', reports.length === 1);

  const fileA = await writeDisc(did(4), sessionMeta({ id: did(4), createdAt: T0 + 1_000 }) + taskStarted(T0 + 1_001), T0 + 1_000);
  await discovery.scanOnce();
  check('C14 cabeza sin user_message leida hasta el final: no se asigna todavia', reports.length === 1 && discovery.pendingCount() === 1);
  await appendFile(fileA, userPair(T0 + 1_002, 'algo'));
  const second = await captureWarnings(() => discovery.scanOnce());
  check('C14 completada: se asigna a la primera', reports.at(-1) === `tab-a=${did(4)}`, show(reports));
  check('C14 con la segunda ya casada en el mismo proyecto: avisa (M4)', second.length === 1 && second[0].includes('another Codex tab'), second.join(' | '));
  check('C14 sin pendientes el sondeo para', discovery.pendingCount() === 0 && !discovery.isPolling());

  // M2: 40 lineas sin user_message -> se casa sin texto en vez de esperar para siempre.
  clock = T0 + 60_000;
  const cwdC = win ? 'D:\\Proyecto C' : '/home/u/proyecto-c';
  register('tab-c', T0 + 30_000, cwdC);
  let crowded = sessionMeta({ id: did(5), createdAt: T0 + 31_000, cwd: cwdC });
  for (let i = 0; i < 45; i++) crowded += tokenCountNull(T0 + 31_001);
  await writeDisc(did(5), crowded + userPair(T0 + 31_100, 'tarde'), T0 + 31_000);
  await discovery.scanOnce();
  check('C14 (M2) tope de lineas sin user_message: se casa igual', reports.at(-1) === `tab-c=${did(5)}`, show(reports));

  // M2: rechazo definitivo de un candidato sin pestana elegible, y M4: fuera los /fork.
  clock = T0 + 200_000;
  const guard = register('tab-g', T0 + 100_000, win ? 'D:\\Guardia' : '/home/u/guardia');
  await writeDisc(did(6), sessionMeta({ id: did(6), createdAt: T0 + 150_000 }) + userPair(T0 + 150_001, 'nadie'), T0 + 150_000);
  await discovery.scanOnce();
  // Lanzada "antes" del rollout: no puede pasar, y por eso rechazarlo es seguro.
  const late = register('tab-h', T0 + 140_000);
  await writeDisc(did(7), sessionMeta({ id: did(7), createdAt: T0 + 160_000, forkedFromId: did(1) }) + userPair(T0 + 160_001, 'bifurcada'), T0 + 160_000);
  await captureWarnings(() => discovery.scanOnce());
  check('C14 (M2) un candidato sin elegible y viejo queda rechazado: no se lo lleva una pendiente posterior',
    !reports.some((r) => r.includes(did(6))), show(reports));
  check('C14 (M4) un rollout con forked_from_id no se asigna', !reports.some((r) => r.includes(did(7))), show(reports));

  const freshCwd = win ? 'D:\\Reciente' : '/home/u/reciente';
  await writeDisc(did(8), sessionMeta({ id: did(8), createdAt: clock - 1_000, cwd: freshCwd }) + userPair(clock - 999, 'recien'), clock - 1_000);
  await discovery.scanOnce();
  register('tab-i', clock - 5_000, freshCwd);
  await discovery.scanOnce();
  check('C14 (M2) uno creado hace menos de 2 s no se rechaza: lo toma la pendiente que llega', reports.at(-1) === `tab-i=${did(8)}`, show(reports));

  // Se recuerdan los ultimos cinco textos.
  const cwdJ = win ? 'D:\\Textos' : '/home/u/textos';
  const hookJ = register('tab-j', clock + 1_000, cwdJ);
  for (let i = 1; i <= 6; i++) hookJ.onSubmitted(`mensaje ${i}`);
  const cwdK = win ? 'D:\\Textos2' : '/home/u/textos2';
  const hookK = register('tab-k', clock + 1_000, cwdK);
  for (let i = 1; i <= 6; i++) hookK.onSubmitted(`mensaje ${i}`);
  clock += 10_000;
  await writeDisc(did(9), sessionMeta({ id: did(9), createdAt: clock - 5_000, cwd: cwdJ }) + userPair(clock - 4_999, 'mensaje 1'), clock - 5_000);
  await writeDisc(did(10), sessionMeta({ id: did(10), createdAt: clock - 5_000, cwd: cwdK }) + userPair(clock - 4_999, 'mensaje 6'), clock - 5_000);
  const texts = await captureWarnings(() => discovery.scanOnce());
  check('C14 un texto mas viejo que los ultimos cinco ya no confirma: avisa',
    reports.includes(`tab-j=${did(9)}`) && texts.some((w) => w.includes('first message')), texts.join(' | '));
  check('C14 el ultimo si confirma: sin aviso para esa', reports.includes(`tab-k=${did(10)}`) && texts.length === 1, texts.join(' | '));

  // Pasada final al salir el proceso.
  const cwdE = win ? 'D:\\Salida' : '/home/u/salida';
  const hookE = register('tab-e', clock + 1_000, cwdE);
  clock += 10_000;
  await writeDisc(did(11), sessionMeta({ id: did(11), createdAt: clock - 5_000, cwd: cwdE }) + userPair(clock - 4_999, 'chau'), clock - 5_000);
  const pendingBefore = discovery.pendingCount();
  hookE.onExit();
  check('C14 al salir, una pasada final encuentra el rollout que dejo',
    await waitFor(() => reports.includes(`tab-e=${did(11)}`)), show(reports));
  check('C14 y despues la suelta', await waitFor(() => discovery.pendingCount() === pendingBefore - 1));

  const running = discovery.scanOnce();
  check('C14 no corren dos pasadas a la vez', discovery.scanOnce() === running);
  await running;

  guard.cancel();
  late.cancel();
  hookA.cancel();
  hookB.cancel();
  hookB.cancel();
  check('C14 cancel de todas: sin pendientes y sin sondeo', discovery.pendingCount() === 0 && !discovery.isPolling());
  const reportsBefore = reports.length;
  guard.onSubmitted('tarde');
  await writeDisc(did(12), sessionMeta({ id: did(12), createdAt: T0 + 100_500, cwd: win ? 'D:\\Guardia' : '/home/u/guardia' }) + userPair(T0 + 100_501, 'tarde'), T0 + 100_500);
  await discovery.scanOnce();
  check('C14 una pestana cancelada no recibe nada', reports.length === reportsBefore);

  register('tab-z', clock);
  check('C14 registrar de nuevo arranca el sondeo', discovery.isPolling());
  discovery.dispose();
  check('C14 dispose: sin temporizador y sin pendientes', !discovery.isPolling() && discovery.pendingCount() === 0);
}

// C14 (M4). Una pestana reanudada y viva cuenta como casada: sus /new avisan.
{
  const discRoot = path.join(root, 'disc-m4', 'sessions');
  await mkdir(discRoot, { recursive: true });
  const T0 = Date.now() - 900_000;
  const discovery = new CodexSessionDiscovery({ pollMs: 2_000_000_000, now: () => T0 + 60_000, sessionsRoot: () => discRoot });
  const reports = [];
  const did = (n) => `019f0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
  const register = (terminalId, launchedAt) =>
    discovery.register({ terminalId, cwd: CWD, launchedAt, reportSessionId: (id) => reports.push(`${terminalId}=${id}`) });
  const writeNew = (n, createdAt, text) =>
    writeRollout(discRoot, did(n), sessionMeta({ id: did(n), createdAt }) + userPair(createdAt + 1, text), createdAt);

  // A se desperto con `codex resume` tras reiniciar; B se abre despues en el mismo proyecto.
  // En Windows con otra forma de escribir la misma carpeta: se compara por clave.
  const live = discovery.watchLive({ terminalId: 'tab-a', cwd: win ? 'd:/mi app/' : CWD });
  check('C14 (M4) la reanudada no queda pendiente ni arranca el sondeo', discovery.pendingCount() === 0 && !discovery.isPolling());
  live.onInput();
  const hookB = register('tab-b', T0 + 1_000);
  await writeNew(20, T0 + 5_000, 'desde la reanudada');
  const warned = await captureWarnings(() => discovery.scanOnce());
  check('C14 (M4) un /new en la reanudada y viva: se asigna, pero avisa',
    same(reports, [`tab-b=${did(20)}`]) && warned.length === 1 && warned[0].includes('another Codex tab'), show([reports, warned]));

  // Al salir su proceso deja de contar; B tambien se cierra.
  live.onExit();
  hookB.cancel();
  const hookC = register('tab-c', T0 + 10_000);
  await writeNew(21, T0 + 12_000, 'sin nadie al lado');
  const quiet = await captureWarnings(() => discovery.scanOnce());
  check('C14 (M4) la reanudada ya salio: sin aviso', reports.at(-1) === `tab-c=${did(21)}` && quiet.length === 0, show([reports, quiet]));
  hookC.cancel();

  // Relanzada reanudando otra vez: el registro pone el gancho nuevo y despues cancela el viejo.
  const older = discovery.watchLive({ terminalId: 'tab-e', cwd: CWD });
  const newer = discovery.watchLive({ terminalId: 'tab-e', cwd: CWD });
  older.cancel();
  register('tab-f', T0 + 20_000);
  await writeNew(22, T0 + 22_000, 'tras relanzar');
  const relaunched = await captureWarnings(() => discovery.scanOnce());
  check('C14 (M4) cancelar el gancho viejo no suelta al del lanzamiento nuevo',
    reports.at(-1) === `tab-f=${did(22)}` && relaunched.length === 1 && relaunched[0].includes('another Codex tab'), show([reports, relaunched]));
  newer.cancel();
  discovery.dispose();
}

// C16. Modo paginated: lo que escribe la TUI de la 0.154 (medido en la verificacion de cierre).
// El mensaje del usuario no es `user_message` sino `item_completed` de un `UserMessage`.
{
  const itemCompleted = (ms, item) => rec(ms, 'event_msg', {
    type: 'item_completed', thread_id: 'hilo', turn_id: 'turno-1', item, started_at_ms: ms, completed_at_ms: ms,
  });
  const userPaged = (ms, text) =>
    rec(ms, 'response_item', { type: 'message', id: 'msg_u', role: 'user', content: [{ type: 'input_text', text }] }) +
    itemCompleted(ms + 1, { type: 'UserMessage', id: 'u1', client_id: 'c1', content: [{ type: 'text', text, text_elements: [] }] });
  const agentPaged = (ms, text) => itemCompleted(ms, { type: 'AgentMessage', id: 'msg_a', content: [{ type: 'Text', text }], phase: 'final_answer' });
  const withOrdinals = (content) => content.split('\n').filter(Boolean)
    .map((raw, ordinal) => JSON.stringify({ ...JSON.parse(raw), ordinal })).join('\n') + '\n';
  const usage = { input: 15035, cached: 9984, output: 5, total: 15040 };
  const paged = (id, text, historyMode = 'paginated', createdAt = BASE, cwd = CWD) => withOrdinals(
    sessionMeta({ id, createdAt, cwd, historyMode }) + taskStarted(createdAt + 1) + developer(createdAt + 2) + environmentContext(createdAt + 3) +
    rec(createdAt + 4, 'world_state', { full: {}, state: {} }) + turnContext(createdAt + 5) + userPaged(createdAt + 6, text) +
    agentPaged(createdAt + 8, 'OK') + assistant(createdAt + 9, 'OK') + rec(createdAt + 10, 'token_usage_record', { usage: {} }) +
    tokenCount(createdAt + 11, usage, usage) + turnEnd(createdAt + 12, 'task_complete', 10951));

  const { result, sink } = await sinkRead(paged(cid(16), 'Respondé solo OK'), cid(16));
  check('C16 paginated: el mensaje del usuario sale del item_completed y la respuesta una sola vez',
    shape(result.added) === 'line-8:user:text,line-10:assistant:text', shape(result.added));
  check('C16 paginated: con su texto, y la duracion en la respuesta',
    result.added[0]?.parts[0]?.text === 'Respondé solo OK' && result.added[1]?.durationMs === 10951, show(result.added));
  check('C16 paginated: el medidor igual que en legacy',
    sink.getUsage().lastRequestTokens === 15035 && sink.getUsage().contextWindow === 258400 && sink.getUsage().assistantMessages === 1, show(sink.getUsage()));
  // La forma medida con una imagen pegada desde el cuadro en la 0.154.
  const imageId = cid(19);
  const imageFile = await writeRollout(sessionsRoot, imageId, withOrdinals(
    sessionMeta({ id: imageId, historyMode: 'paginated' }) + taskStarted(BASE + 1) +
    rec(BASE + 2, 'response_item', { type: 'message', role: 'user', content: [
      { type: 'input_text', text: '<image name=[Image #1] path="C:\\tmp\\pegada-1.png">' },
      { type: 'input_image', image_url: `data:image/png;base64,${PNG}`, detail: 'high' },
      { type: 'input_text', text: '</image>' },
      { type: 'input_text', text: '[Image #1] De qué color es?' },
    ] }) +
    itemCompleted(BASE + 3, { type: 'UserMessage', id: 'u2', client_id: 'c2', content: [
      { type: 'local_image', path: 'C:\\tmp\\pegada-1.png' },
      { type: 'text', text: '[Image #1] De qué color es?', text_elements: [{ byte_range: { start: 0, end: 10 }, placeholder: '[Image #1]' }] },
    ] })), paths.uuidV7Millis(imageId));
  const imageFollower = new CodexSessionFollower(CWD, imageId);
  await imageFollower.start();
  const imagePoll = await imageFollower.poll();
  const imageUser = imagePoll.added.find((e) => e.role === 'user');
  check('C16 paginated con imagen: la miniatura y el texto sin la etiqueta',
    same(imageUser?.parts, [{ kind: 'image', index: 0, mediaType: 'image/png', source: 'content' }, { kind: 'text', text: 'De qué color es?', truncated: false }]), show(imageUser?.parts));
  const imageBytes = await imageFollower.readImage(imageUser?.eventId ?? '', 0, 'content');
  check('C16 paginated con imagen: los bytes salen del rollout', imageBytes?.data === PNG && imageFile.length > 0);

  const other = await sinkRead(itemCompleted(BASE, { type: 'FunctionCallOutput', call_id: 'x', output: 'ok' }) +
    itemCompleted(BASE + 1, { type: 'UserMessage' }) + itemCompleted(BASE + 2, { type: 'Plan', text: 'pasos' }));
  check('C16 un UserMessage sin contenido y los demas item_completed no generan eventos', other.result.added.length === 0, shape(other.result.added));

  const scanPaged = path.join(root, 'scan-paged');
  await mkdir(scanPaged, { recursive: true });
  const scanOne = async (id, content) => {
    const file = path.join(scanPaged, rolloutName(BASE, id));
    await writeFile(file, content);
    return scanRollout({ ref: file, sessionId: id, group: id, mtimeMs: 1, sizeBytes: 2 });
  };
  const listed = await scanOne(cid(17), paged(cid(17), '[Image #1] Respondé solo OK'));
  check('C16 paginated se lista, con el titulo del UserMessage', listed?.summary.title === 'Respondé solo OK' && listed.summary.titleSource === 'first-message', show(listed?.summary));
  check('C16 un modo que no se conoce no se lista', (await scanOne(cid(18), paged(cid(18), 'x', 'otro'))) === null);

  const discRoot = path.join(root, 'disc-paged', 'sessions');
  await mkdir(discRoot, { recursive: true });
  const T0 = Date.now() - 900_000;
  const discovery = new CodexSessionDiscovery({ pollMs: 2_000_000_000, now: () => T0 + 60_000, sessionsRoot: () => discRoot });
  const reports = [];
  const did = (n) => `019f1000-0000-7000-8000-${String(n).padStart(12, '0')}`;
  const cwdP = win ? 'D:\\Paginado' : '/home/u/paginado';
  const cwdQ = win ? 'D:\\Otro modo' : '/home/u/otro-modo';
  const hookP = discovery.register({ terminalId: 'tab-p', cwd: cwdP, launchedAt: T0, reportSessionId: (id) => reports.push(`tab-p=${id}`) });
  // La TUI en Windows pierde `¿` y `¡`: lo escrito tiene que confirmar igual.
  hookP.onSubmitted('¡Respondé solo OK!');
  const hookQ = discovery.register({ terminalId: 'tab-q', cwd: cwdQ, launchedAt: T0, reportSessionId: (id) => reports.push(`tab-q=${id}`) });
  await writeRollout(discRoot, did(1), paged(did(1), '[Image #1] Respondé solo OK!', 'paginated', T0 + 2_000, cwdP), T0 + 2_000);
  await writeRollout(discRoot, did(2), paged(did(2), 'x', 'otro', T0 + 2_000, cwdQ), T0 + 2_000);
  const warned = await captureWarnings(() => discovery.scanOnce());
  check('C16 descubrimiento en paginated: casada por texto y sin aviso', same(reports, [`tab-p=${did(1)}`]) && warned.length === 0, show([reports, warned]));
  check('C16 descubrimiento: un modo que no se lee no se asigna', !reports.some((r) => r.startsWith('tab-q')) && discovery.pendingCount() === 1);
  hookQ.cancel();
  discovery.dispose();
}

// C15. Una llamada abierta (A1).
{
  const t = BASE + 1_000;
  const open = await sinkRead(taskStarted(BASE) + userPair(BASE + 1, 'borrá la carpeta') + fnCall(t, 'call_O', 'shell_command', '{}'));
  check('C15 llamada sin resultado, de este proceso: true', open.sink.hasOpenToolCall(t - 5_000) === true);
  check('C15 la pty se lanzo despues de la llamada: false', open.sink.hasOpenToolCall(t + 5_000) === false);
  await appendFile(open.file, fnOutput(t + 10, 'call_O', 'Exit code: 0'));
  await open.follower.poll();
  check('C15 con su salida: false', open.sink.hasOpenToolCall(0) === false);

  const custom = await sinkRead(taskStarted(BASE) + customCall(t, 'call_C', 'apply_patch', '*** Begin Patch'));
  check('C15 custom_tool_call abierta: true', custom.sink.hasOpenToolCall(t) === true);
  await appendFile(custom.file, customOutput(t + 1, 'call_C', '{"output":"ok"}'));
  await custom.follower.poll();
  check('C15 con custom_tool_call_output: false', custom.sink.hasOpenToolCall(0) === false);

  for (const [label, closing] of [
    ['turn_aborted', turnEnd(t + 5, 'turn_aborted', 10)],
    ['task_complete', turnEnd(t + 5, 'task_complete', 10)],
    ['un task_started nuevo', taskStarted(t + 5)],
  ]) {
    const r = await sinkRead(taskStarted(BASE) + fnCall(t, 'call_Q', 'shell_command', '{}') + closing);
    check(`C15 llamada abierta y despues ${label}: false`, r.sink.hasOpenToolCall(0) === false);
  }
  const two = await sinkRead(taskStarted(BASE) + fnCall(t, 'call_1', 'shell_command', '{}') + fnCall(t + 1, 'call_2', 'shell_command', '{}') + fnOutput(t + 2, 'call_1', 'Exit code: 0'));
  check('C15 dos llamadas y una sola salida: true', two.sink.hasOpenToolCall(0) === true);
  const undated = await sinkRead(line({ type: 'response_item', payload: { type: 'function_call', name: 'shell_command', arguments: '{}', call_id: 'call_S' } }));
  check('C15 una llamada sin hora no se puede descartar como vieja: true', undated.sink.hasOpenToolCall(Date.now()) === true);
  undated.sink.reset();
  check('C15 reset: false', undated.sink.hasOpenToolCall(0) === false);

  /*
    El seguidor que usan el hub y el socket, sobre un rollout de verdad con una
    llamada abierta: un `return false` fijo, o uno que no pase el lanzamiento,
    no pasa esto.
  */
  const openId = cid(13);
  const openFile = await writeRollout(sessionsRoot, openId,
    sessionMeta({ id: openId }) + taskStarted(BASE) + userPair(BASE + 1, 'borrá la carpeta') + fnCall(t, 'call_F', 'shell_command', '{}'),
    paths.uuidV7Millis(openId));
  const follower = new CodexSessionFollower(CWD, openId);
  await follower.start();
  await follower.poll();
  check('C15 el seguidor de Codex lo delega en el sink: llamada abierta de este proceso, true', follower.hasOpenToolCall(t - 5_000) === true);
  check('C15 el seguidor de Codex pasa el lanzamiento: la pty es posterior, false', follower.hasOpenToolCall(t + 5_000) === false);
  await appendFile(openFile, fnOutput(t + 10, 'call_F', 'Exit code: 0'));
  await follower.poll();
  check('C15 el seguidor de Codex, despues de leer la salida: false', follower.hasOpenToolCall(t - 5_000) === false);

  const { createClaudeCodeAdapter } = await import('../src/agents/claude-code/index.ts');
  const claude = createClaudeCodeAdapter();
  const claudeFollower = claude.history.follow({ cwd: CWD, sessionId: 'dddddddd-4444-4444-8444-444444444444' });
  check('C15 Claude Code: siempre false', claudeFollower.hasOpenToolCall(0) === false);
  claude.dispose();
}

// ---------------------------------------------------------------------------
// D8. El indice con un scan que devuelve null, y el cwd de reanudar (paso 3)
// ---------------------------------------------------------------------------

{
  const { SessionIndex, migrateIndexCache } = await import('../src/session-index.ts');
  const { sessionIndexCachePath } = await import('../src/paths.ts');
  const { readFile } = await import('node:fs/promises');
  const readCache = async () => {
    try { return JSON.parse(await readFile(sessionIndexCachePath(), 'utf8')); } catch { return null; }
  };

  const projectDir = path.join(root, 'idx-proyecto');
  const resumeDir = path.join(projectDir, 'sub');
  await mkdir(resumeDir, { recursive: true });
  const items = [
    { ref: 'ref-a', sessionId: cid(60), group: cid(60), mtimeMs: 10, sizeBytes: 1 },
    { ref: 'ref-b', sessionId: cid(61), group: cid(61), mtimeMs: 20, sizeBytes: 1 },
    { ref: 'ref-c', sessionId: cid(62), group: cid(62), mtimeMs: 30, sizeBytes: 1 },
  ];
  const summaryOf = (item, title) => ({ sessionId: item.sessionId, title, titleSource: 'first-message', updatedAt: item.mtimeMs, sizeBytes: 1 });
  const scans = [];
  const scanners = {
    'ref-a': (item) => ({ cwd: projectDir, resumeCwd: resumeDir, summary: summaryOf(item, 'movida'), extra: {} }),
    'ref-b': () => null,
    'ref-c': (item) => ({ cwd: projectDir, resumeCwd: projectDir, summary: summaryOf(item, 'quieta'), extra: {} }),
  };
  const makeAgents = () => {
    const adapter = {
      id: 'codex',
      history: {
        roots: () => [], list: async () => items, changedRefs: async (p) => [p],
        item: async (ref) => items.find((i) => i.ref === ref) ?? null,
        scan: async (item) => { scans.push(item.ref); return scanners[item.ref](item); },
        restored: () => undefined, exists: async () => false, follow: () => { throw new Error('no'); }, plans: null,
      },
    };
    return { all: () => [{ adapter, location: null }], adapter: () => adapter };
  };

  const index = new SessionIndex(makeAgents());
  await index.scan();
  const sessions = index.getProjects().flatMap((p) => p.sessions);
  const status = index.getStatus();
  check('D8 el item con scan null cuenta como escaneado', status.scannedFiles === 3 && status.totalFiles === 3, show(status));
  check('D8 el item con scan null no esta en la barra', sessions.length === 2 && !sessions.some((s) => s.sessionId === cid(61)), show(sessions.map((s) => s.sessionId)));
  const projects = index.getProjects();
  check('D8 un solo proyecto, con la clave del cwd del archivo',
    projects.length === 1 && projects[0].key === shared.normalizeCwdKey(projectDir, process.platform));
  check('D8 resumeCwd distinto: el resumen lleva el de reanudar', sessions.find((s) => s.sessionId === cid(60))?.cwd === resumeDir);
  check('D8 resumeCwd igual: el del archivo', sessions.find((s) => s.sessionId === cid(62))?.cwd === projectDir);
  const cache = await readCache();
  check('D8 la cache no guarda el null', cache !== null && !('codex:ref-b' in cache.entries) && 'codex:ref-a' in cache.entries, show(Object.keys(cache?.entries ?? {})));
  check('D8 la cache guarda resumeCwd solo cuando difiere',
    cache?.entries['codex:ref-a']?.resumeCwd === resumeDir && !('resumeCwd' in (cache?.entries['codex:ref-c'] ?? {})), show(cache?.entries));

  scans.length = 0;
  const warm = new SessionIndex(makeAgents());
  await warm.start();
  check('D8 en caliente termina', await waitFor(() => warm.getStatus().state === 'ready'));
  const warmSessions = warm.getProjects().flatMap((p) => p.sessions);
  check('D8 en caliente solo se relee el null', same(scans, ['ref-b']), show(scans));
  check('D8 en caliente el cwd de reanudar sale de la cache', warmSessions.find((s) => s.sessionId === cid(60))?.cwd === resumeDir);

  // Una entrada vieja del mismo archivo, de cuando si se listaba.
  const stale = await readCache();
  stale.entries['codex:ref-b'] = {
    agent: 'codex', ref: 'ref-b', group: cid(61), mtimeMs: 5, sizeBytes: 1, cwd: projectDir,
    summary: { ...summaryOf(items[1], 'vieja'), archived: false }, extra: {},
  };
  await writeFile(sessionIndexCachePath(), JSON.stringify(stale));
  const again = new SessionIndex(makeAgents());
  await again.start();
  check('D8 con una entrada vieja: termina', await waitFor(() => again.getStatus().state === 'ready'));
  check('D8 la entrada vieja de un null se borra de la cache', await waitFor(async () => !('codex:ref-b' in ((await readCache())?.entries ?? {}))));
  check('D8 y no aparece en la barra', !again.getProjects().flatMap((p) => p.sessions).some((s) => s.sessionId === cid(61)));

  let emitted = 0;
  again.on('projects', () => { emitted += 1; });
  await rm(sessionIndexCachePath(), { force: true });
  await again.refreshPath('codex', 'ref-b');
  check('D8 refreshPath de un null no lo agrega', !again.getProjects().flatMap((p) => p.sessions).some((s) => s.sessionId === cid(61)));
  check('D8 refreshPath de un null que no estaba: ni reemite la barra ni reescribe la cache',
    emitted === 0 && (await readCache()) === null, `${emitted} avisos`);
  await again.refreshPath('codex', 'ref-a');
  check('D8 refreshPath de una que se lista: reemite y guarda', emitted === 1 && 'codex:ref-a' in ((await readCache())?.entries ?? {}), `${emitted} avisos`);
  items[0] = { ...items[0], mtimeMs: 11 };
  scanners['ref-a'] = () => null;
  await again.refreshPath('codex', 'ref-a');
  check('D8 refreshPath de una que dejo de listarse: la saca, reemite y la borra de la cache',
    emitted === 2 && !again.getProjects().flatMap((p) => p.sessions).some((s) => s.sessionId === cid(60)) &&
    !('codex:ref-a' in ((await readCache())?.entries ?? {})), `${emitted} avisos`);

  const entry = (extra) => ({
    version: 4,
    entries: { 'codex:r': { agent: 'codex', ref: 'r', group: 'g', mtimeMs: 1, sizeBytes: 1, cwd: '/p', summary: { ...summaryOf(items[0], 't'), archived: false }, extra: {}, ...extra } },
  });
  check('D8 cache: una entrada sin resumeCwd sigue valiendo', 'codex:r' in (migrateIndexCache(entry({}))?.entries ?? {}));
  check('D8 cache: con resumeCwd string se conserva', migrateIndexCache(entry({ resumeCwd: '/q' }))?.entries['codex:r']?.resumeCwd === '/q');
  check('D8 cache: con resumeCwd que no es un string no vacio se descarta',
    !('codex:r' in (migrateIndexCache(entry({ resumeCwd: 5 }))?.entries ?? {})) &&
    !('codex:r' in (migrateIndexCache(entry({ resumeCwd: '' }))?.entries ?? {})));
}

// ---------------------------------------------------------------------------
// D. Lo que el hito 24 difirio, en el servidor (paso 4)
// ---------------------------------------------------------------------------

// D1. Donde cae una pestana nueva: junto a las de su proyecto, por clave normalizada.
{
  const { insertionIndex } = await import('@agent-workbench/shared');
  const tabs = {
    a: { kind: 'agent', cwd: 'D:\\Mi App' },
    b: { kind: 'agent', cwd: 'D:\\otra' },
    a2: { kind: 'agent', cwd: 'D:\\MI APP\\' },
    s: { kind: 'shell', cwd: 'D:\\Mi App' },
  };
  const describe = (id) => tabs[id];
  const agentAt = (cwd) => ({ kind: 'agent', cwd });
  check('D1 win32: d:/mi app/ cae despues de D:\\Mi App', insertionIndex(['a', 'b'], describe, agentAt('d:/mi app/'), 'win32') === 1);
  check('D1 despues de la ultima del proyecto, no de la primera',
    insertionIndex(['a', 'b', 'a2'], describe, agentAt('D:\\Mi App'), 'win32') === 3);
  check('D1 una consola va al final', insertionIndex(['a', 'b'], describe, { kind: 'shell', cwd: 'D:\\Mi App' }, 'win32') === 2);
  check('D1 una consola del mismo cwd no agrupa', insertionIndex(['s', 'b'], describe, agentAt('D:\\Mi App'), 'win32') === 2);
  check('D1 sin ninguna del proyecto: al final', insertionIndex(['a', 'b'], describe, agentAt('D:\\nueva'), 'win32') === 2);
  check('D1 un id que ya no esta se salta', insertionIndex(['fantasma', 'a'], describe, agentAt('D:\\Mi App'), 'win32') === 2);
  const linux = { x: { kind: 'agent', cwd: '/Home/u' }, y: { kind: 'agent', cwd: '/otro' } };
  check('D1 linux: /Home/u y /home/u son dos proyectos',
    insertionIndex(['x', 'y'], (id) => linux[id], agentAt('/home/u'), 'linux') === 2 &&
    insertionIndex(['x', 'y'], (id) => linux[id], agentAt('/Home/u/'), 'linux') === 1);
}

// D2. El libro de actividad.
{
  const { ActivityBook } = await import('../src/terminal-activity.ts');
  const book = new ActivityBook();
  book.set('t1', 'busy');
  book.set('t2', 'idle');
  book.set('t1', 'waiting');
  check('D2 el mismo id dos veces: una entrada, con el ultimo valor y en su lugar',
    same(book.snapshot(), [{ terminalId: 't1', activity: 'waiting' }, { terminalId: 't2', activity: 'idle' }]), show(book.snapshot()));
  book.snapshot().push({ terminalId: 'intruso', activity: 'busy' });
  check('D2 el snapshot es una copia', book.snapshot().length === 2);
  book.delete('t1');
  check('D2 delete', same(book.snapshot(), [{ terminalId: 't2', activity: 'idle' }]));
  book.clear();
  check('D2 clear', book.snapshot().length === 0);
}

const workspace = await import('../src/workspace-store.ts');
const T = (agent, sessionId, cwd = '/p') => ({ agent, cwd, sessionId, label: '' });
const orderedIds = (state) => workspace.orderedTabs(state).map((e) => (e.kind === 'known' ? e.tab.sessionId : `ajena:${e.raw.sessionId}`)).join(',');

// D3. Lo que se guarda: vivas, y las que no se muestran de vuelta en su lugar.
{
  const live = [T('claude-code', 'c1'), T('claude-code', 'c2')];
  const unavailable = [
    { position: 1, tab: T('codex', 'x1') },
    { position: 5, tab: T('codex', 'x9') },
    { position: 0, tab: T('claude-code', 'c1') },
  ];
  const foreign = [{ position: 2, raw: { agent: 'gemini-cli', cwd: '/p', sessionId: 'o1', futuro: { a: 1 } } }];
  const merged = workspace.mergePersistedTabs(live, unavailable, foreign);
  check('D3 las no disponibles y las ajenas vuelven a su lugar, sin repetir una viva',
    orderedIds(merged) === 'c1,x1,ajena:o1,c2,x9', orderedIds(merged));
  check('D3 tabs son las conocidas en orden', merged.tabs.map((t) => t.sessionId).join(',') === 'c1,x1,c2,x9');
  check('D3 la ajena conserva el objeto crudo y su posicion', same(merged.foreignTabs, [{ position: 2, raw: foreign[0].raw }]), show(merged.foreignTabs));
  const tie = workspace.mergePersistedTabs([T('claude-code', 'c1')], [{ position: 0, tab: T('codex', 'p') }, { position: 0, tab: T('codex', 'q') }], []);
  check('D3 dos con la misma posicion conservan su orden', orderedIds(tie) === 'p,q,c1', orderedIds(tie));
  check('D3 sin nada que conservar: las vivas tal cual',
    same(workspace.mergePersistedTabs(live, [], []), { tabs: live, foreignTabs: [] }));
  const file = workspace.serializeState(merged);
  check('D3 al archivo: tabs solo con claude-code', same(file.tabs, live), show(file.tabs));
  check('D3 al archivo: el resto en otherTabs con su posicion',
    same(file.otherTabs, [{ ...T('codex', 'x1'), position: 1 }, { ...foreign[0].raw, position: 2 }, { ...T('codex', 'x9'), position: 4 }]), show(file.otherTabs));
  check('D3 con claude-code sola el archivo no lleva otherTabs', same(Object.keys(workspace.serializeState({ tabs: live, foreignTabs: [] })), ['version', 'tabs']));
}

// D4. workspace.json: una pestana de otra CLI nunca la lee mal una build anterior (M1).
{
  const { WorkspaceStore } = workspace;
  const { workspaceStatePath } = await import('../src/paths.ts');
  const { readFile } = await import('node:fs/promises');
  const statePath = workspaceStatePath();
  check('D4 workspace.json cae en la carpeta temporal', statePath.startsWith(root), statePath);
  await mkdir(path.dirname(statePath), { recursive: true });

  /** Copia literal del parser de la version 1 anterior al hito 24: no mira `agent`. */
  function legacyParseState(raw) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null) return null;
      if (parsed['version'] !== 1) return null;
      const rawTabs = parsed['tabs'];
      if (!Array.isArray(rawTabs)) return null;
      const tabs = [];
      for (const entry of rawTabs) {
        if (typeof entry !== 'object' || entry === null) continue;
        const cwd = entry['cwd'];
        const sessionId = entry['sessionId'];
        const label = entry['label'];
        if (typeof cwd !== 'string' || typeof sessionId !== 'string') continue;
        tabs.push({ cwd, sessionId, label: typeof label === 'string' ? label : '' });
      }
      return { tabs };
    } catch {
      return null;
    }
  }

  const store = new WorkspaceStore();
  // Una CLI que esta build no conoce: desde el hito 26 OpenCode, y desde el 27 Antigravity, ya no sirven de ejemplo.
  const ajena = { agent: 'gemini-cli', cwd: 'D:\\b', sessionId: 'sb', label: '', futuro: { x: 1 } };
  await writeFile(statePath, JSON.stringify({ version: 1, tabs: [{ agent: 'claude-code', cwd: 'D:\\a', sessionId: 'sa' }, ajena] }));
  let loaded;
  const warnings = await captureWarnings(async () => { loaded = await store.load(); });
  check('D4 un v1 con una pestana de una CLI desconocida: no se restaura', same(loaded.tabs, [T('claude-code', 'sa', 'D:\\a')]), show(loaded.tabs));
  check('D4 se conserva el objeto crudo, con su lugar', same(loaded.foreignTabs, [{ position: 1, raw: ajena }]), show(loaded.foreignTabs));
  check('D4 y se avisa', warnings.length === 1 && warnings[0].includes('D:\\b'), warnings.join(' | '));

  store.save(loaded);
  await store.flush();
  const writtenForeign = JSON.parse(await readFile(statePath, 'utf8'));
  check('D4 al guardar, la ajena sigue en el archivo, fuera de tabs',
    same(writtenForeign.tabs, [T('claude-code', 'sa', 'D:\\a')]) && same(writtenForeign.otherTabs, [{ ...ajena, position: 1 }]), show(writtenForeign));
  await captureWarnings(async () => { loaded = await store.load(); });
  check('D4 ida y vuelta con la ajena', same(loaded.foreignTabs, [{ position: 1, raw: ajena }]) && loaded.tabs.length === 1);

  const codexId = cid(70);
  const withCodex = { tabs: [T('claude-code', 'sa', 'D:\\a'), T('codex', codexId, 'D:\\c'), T('claude-code', 'sc', 'D:\\a')], foreignTabs: [] };
  store.save(withCodex);
  await store.flush();
  const raw = await readFile(statePath, 'utf8');
  const legacy = legacyParseState(raw);
  check('D4 el parser anterior no ve ninguna pestana con el id de la de Codex',
    legacy !== null && legacy.tabs.length === 2 && !legacy.tabs.some((tab) => tab.sessionId === codexId), show(legacy));
  check('D4 y ve las de claude-code en orden', legacy?.tabs.map((t) => t.sessionId).join(',') === 'sa,sc');
  const again = await store.load();
  check('D4 esta build la restaura en su lugar', orderedIds(again) === `sa,${codexId},sc`, orderedIds(again));
  check('D4 como pestana de codex', again.tabs[1]?.agent === 'codex');

  await writeFile(statePath, JSON.stringify({
    version: 1,
    tabs: [T('claude-code', 'k1'), { agent: 'codex', cwd: '/p', sessionId: 'viejo-formato', label: '' }],
    otherTabs: [
      'no es un objeto',
      { agent: 'codex', cwd: '/p', sessionId: 'sin-posicion', label: '' },
      { cwd: '/p', sessionId: 'sin-cli', label: '', position: 0 },
      { agent: 'codex', cwd: 5, sessionId: 'mal', position: 0 },
      { agent: 'codex', cwd: '/p', sessionId: 'primera', label: 'l', position: 0 },
    ],
  }));
  const messy = await store.load();
  check('D4 otherTabs: sin posicion al final, sin CLI o sin cwd se descarta, codex en tabs se acepta',
    orderedIds(messy) === 'primera,k1,viejo-formato,sin-posicion', orderedIds(messy));
}

// D5. archived-sessions sigue con el id solo: uuid v7, v4 y v5 no chocan (C23).
{
  const { ArchivedSessions } = await import('../src/archived-sessions.ts');
  const v7 = cid(71);
  const v4 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const v5 = 'aaaaaaaa-bbbb-5ccc-8ddd-eeeeeeeeeeee';
  const archived = new ArchivedSessions();
  await archived.load();
  check('D5 archivar los tres', archived.set([v7, v4, v5], true) === true);
  await archived.flush();
  const reloaded = new ArchivedSessions();
  await reloaded.load();
  check('D5 ida y vuelta: los tres presentes', reloaded.has(v7) && reloaded.has(v4) && reloaded.has(v5), show(reloaded.snapshot()));
}

// D6 y D7. El hub: una pestana que gana su sesion despues de lanzar.
{
  const { EventEmitter } = await import('node:events');
  const { ConversationHub } = await import('../src/conversation-hub.ts');

  const followers = [];
  const makeFollower = (sessionId) => {
    const follower = {
      sessionId, polls: 0, started: 0, label: `seguidor-${sessionId || 'vacio'}`,
      start: async () => { follower.started += 1; },
      poll: async () => { follower.polls += 1; return { reset: false, added: [], turns: [], plans: [], parts: [] }; },
      getState: () => (sessionId === '' ? 'waiting' : 'live'),
      getUsage: () => ({ ...shared.EMPTY_CONTEXT_USAGE }),
      getPermissionMode: () => null,
      getTail: () => ({ events: sessionId === '' ? [] : [{ eventId: 'line-1', role: 'user', parts: [] }], hasMore: false }),
      getPageBefore: () => ({ events: [], hasMore: false }),
      getPlanFiles: () => [],
      readImage: async () => null,
      noticeChange: () => true,
      hasOpenToolCall: (launchedAt) => sessionId !== '' && launchedAt < 100,
    };
    followers.push(follower);
    return follower;
  };
  const statusCalls = [];
  const makeAdapter = (id, sessionIdAtLaunch) => ({
    id,
    capabilities: { ...shared.NO_CAPABILITIES, sessionIdAtLaunch },
    status: {
      subscribe: (sessionId) => { statusCalls.push(`+${sessionId}`); return () => statusCalls.push(`-${sessionId}`); },
    },
    history: { follow: ({ sessionId }) => makeFollower(sessionId), plans: null },
  });
  const adapters = { codex: makeAdapter('codex', false), 'fija-el-id': makeAdapter('fija-el-id', true) };
  const fakeAgents = { get: (id) => (adapters[id] === undefined ? null : { adapter: adapters[id], location: null }) };
  const descriptors = new Map();
  const registry = new EventEmitter();
  registry.get = (terminalId) => descriptors.get(terminalId) ?? null;
  // Sin pty viva: el aviso de llamada abierta lo prueba W7 aparte.
  registry.launchedAtOf = () => null;
  const describe = (terminalId, agent, sessionId) => ({
    terminalId, kind: 'agent', agent, cwd: CWD, sessionId, label: '', resumed: false,
    createdAt: 0, alive: true, exitCode: null, sleeping: false,
  });

  const hub = new ConversationHub(registry, fakeAgents);
  const resets = [];
  hub.on('reset', (terminalId) => resets.push(terminalId));

  descriptors.set('t-sin-id', describe('t-sin-id', 'fija-el-id', ''));
  const unavailable = await hub.subscribe('t-sin-id');
  check('D7 sin sesion, de una CLI que fija el id al lanzar: unavailable', unavailable?.state === 'unavailable');
  check('D7 y no se crea entrada ni seguidor', hub.getSnapshot('t-sin-id') === null && followers.length === 0);

  descriptors.set('t', describe('t', 'codex', ''));
  const waiting = await hub.subscribe('t');
  await hub.subscribe('t');
  check('D6 sin sesion, de una CLI que la descubre: waiting con sessionId vacio',
    waiting?.state === 'waiting' && waiting.sessionId === '' && hub.getSnapshot('t')?.sessionId === '', show(waiting));
  check('D6 se sigue con un seguidor de sesion vacia', followers.length === 1 && followers[0].sessionId === '' && followers[0].started === 1);
  check('D6 sin sesion no se mira el estado del proceso', statusCalls.length === 0, show(statusCalls));
  check('D6 hasOpenToolCall sin sesion: lo que diga el seguidor', hub.hasOpenToolCall('t', 0) === false);

  descriptors.set('t', describe('t', 'codex', 'S1'));
  registry.emit('session', 't', 'S1');
  check('D6 cambia la sesion: el hub avisa reset una vez', await waitFor(() => resets.length === 1) && same(resets, ['t']), show(resets));
  const oldFollower = followers[0];
  const newFollower = followers[1];
  check('D6 el snapshot ya es de la sesion nueva', hub.getSnapshot('t')?.sessionId === 'S1' && hub.getSnapshot('t')?.state === 'live');
  check('D6 el seguidor nuevo arranco y leyo', newFollower?.sessionId === 'S1' && newFollower.started === 1 && newFollower.polls >= 1);
  check('D6 y ahora si se mira el estado, con el id nuevo', same(statusCalls, ['+S1']), show(statusCalls));

  const oldPolls = oldFollower.polls;
  const newPolls = newFollower.polls;
  hub.onHistoryChanged('codex', path.join(sessionsRoot, 'x.jsonl'));
  check('D6 un aviso del historial lo lee el seguidor nuevo', await waitFor(() => newFollower.polls > newPolls));
  check('D6 el viejo no se vuelve a sondear', oldFollower.polls === oldPolls, `${oldFollower.polls} vs ${oldPolls}`);

  check('D6 hasOpenToolCall pregunta al seguidor nuevo con el lanzamiento',
    hub.hasOpenToolCall('t', 50) === true && hub.hasOpenToolCall('t', 500) === false && hub.hasOpenToolCall('no-existe', 50) === false);

  registry.emit('session', 't', 'S1');
  await hub.subscribe('t');
  hub.unsubscribe('t');
  check('D6 el mismo id otra vez no rehace nada', followers.length === 2 && resets.length === 1);

  descriptors.set('t', describe('t', 'codex', 'S2'));
  registry.emit('session', 't', 'S2');
  check('D6 otro cambio: suelta el estado del anterior', await waitFor(() => resets.length === 2) && same(statusCalls, ['+S1', '-S1', '+S2']), show(statusCalls));

  hub.unsubscribe('t');
  check('D6 los que miraban se conservaron: con uno menos sigue', hub.getSnapshot('t') !== null);
  hub.unsubscribe('t');
  check('D6 y con el ultimo se apaga', hub.getSnapshot('t') === null);

  descriptors.set('nadie', describe('nadie', 'codex', ''));
  registry.emit('session', 'nadie', 'S9');
  check('D6 un cambio en una pestana que nadie sigue no crea nada', followers.length === 3 && resets.length === 2);
  hub.disposeAll();
}

// La actividad del rollout complementa la pantalla cuando esta deja visible el compositor.
{
  const { EventEmitter } = await import('node:events');
  const { ConversationHub } = await import('../src/conversation-hub.ts');
  const { CodexScreenStatus } = await import('../src/agents/codex/screen-status.ts');
  const sessionId = '019e0000-0000-7000-8000-000000000093';
  const launchedAt = 1_000;
  let openTurn = false;
  const follower = {
    label: 'turno-codex-falso',
    start: async () => undefined,
    poll: async () => ({ reset: false, added: [], turns: [], plans: [], parts: [] }),
    getState: () => 'live',
    getUsage: () => ({ ...shared.EMPTY_CONTEXT_USAGE }),
    getPermissionMode: () => null,
    getTail: () => ({ events: [], hasMore: false }),
    getPageBefore: () => ({ events: [], hasMore: false }),
    getPlanFiles: () => [],
    readImage: async () => null,
    noticeChange: () => true,
    hasOpenToolCall: () => false,
    hasOpenTurn: () => openTurn,
    runningSubagents: () => [],
  };
  const status = new CodexScreenStatus();
  const observed = [];
  status.subscribe(sessionId, (value) => observed.push(value?.activity));
  const adapter = {
    id: 'codex',
    capabilities: { ...shared.NO_CAPABILITIES, sessionIdAtLaunch: false },
    status,
    history: { follow: () => follower, plans: null },
  };
  const descriptor = {
    terminalId: 'turn', kind: 'agent', cwd: CWD, agent: 'codex', sessionId,
    label: 'turn', resumed: false, createdAt: 0, alive: true, exitCode: null, sleeping: false,
  };
  const registry = new EventEmitter();
  registry.get = (id) => id === 'turn' ? descriptor : null;
  registry.launchedAtOf = (id) => id === 'turn' ? launchedAt : null;
  registry.watchScreen = () => null;
  const hub = new ConversationHub(registry, { get: (id) => id === 'codex' ? { adapter, location: null } : null });
  await hub.subscribe('turn');
  openTurn = true;
  const opened = await hub.checkOpenTurn('turn', launchedAt);
  status.set(sessionId, { activity: 'idle', waitingFor: null });
  const busyDespiteComposer = observed.at(-1) === 'busy';
  openTurn = false;
  const closed = await hub.checkOpenTurn('turn', launchedAt);
  check('Codex relee hasOpenTurn antes de decidir si puede encolar y lo publica como busy', opened && busyDespiteComposer);
  check('Codex retira busy cuando el rollout cierra el turno', !closed && observed.at(-1) === 'idle');
  hub.disposeAll();
  status.dispose();
}

// Codex debe cerrar el turno aunque el usuario ya mire otra pestana.
{
  const { EventEmitter } = await import('node:events');
  const { ConversationHub } = await import('../src/conversation-hub.ts');
  const { CodexScreenStatus } = await import('../src/agents/codex/screen-status.ts');
  const sessionId = cid(980);
  const file = await writeRollout(sessionsRoot, sessionId,
    sessionMeta({ id: sessionId }) + taskStarted(BASE) + userPair(BASE + 1, 'no hagas nada, responde ok'),
    paths.uuidV7Millis(sessionId));
  let launchedAt = BASE - 1000;
  let descriptor = {
    terminalId: 'background', kind: 'agent', cwd: CWD, agent: 'codex', sessionId,
    label: '', resumed: false, createdAt: 0, alive: true, exitCode: null, sleeping: false,
  };
  const status = new CodexScreenStatus();
  const activities = [];
  status.subscribe(sessionId, (value) => activities.push(value?.activity));
  status.set(sessionId, { activity: 'idle', waitingFor: null });
  const followers = [];
  const adapter = {
    id: 'codex',
    capabilities: { ...shared.NO_CAPABILITIES, sessionIdAtLaunch: false },
    status,
    history: {
      follow: ({ cwd, sessionId }) => {
        const follower = new CodexSessionFollower(cwd, sessionId);
        const tracked = { follower, closed: false };
        follower.close = async () => { tracked.closed = true; };
        followers.push(tracked);
        return follower;
      },
      plans: null,
      followPollMs: 50,
    },
  };
  const registry = new EventEmitter();
  registry.get = (id) => id === 'background' ? descriptor : null;
  registry.launchedAtOf = (id) => id === 'background' ? launchedAt : null;
  registry.watchScreen = () => null;
  const hub = new ConversationHub(registry, { get: () => ({ adapter, location: null }) });
  try {
    await hub.subscribe('background');
    await hub.subscribe('background');
    check('Codex en segundo plano: el turno abierto esta ocupado', activities.at(-1) === 'busy');
    hub.unsubscribe('background');
    hub.unsubscribe('background');
    hub.unsubscribe('background');
    // El watcher de Windows puede no avisar: la finalizacion tiene que llegar por el sondeo.
    await appendFile(file, assistant(BASE + 3, 'ok') + turnEnd(BASE + 4, 'task_complete', 100));
    status.set(sessionId, { activity: 'idle', waitingFor: null });
    check('Codex en segundo plano: avisa libre sin volver a suscribirse',
      await waitFor(() => activities.at(-1) === 'idle'));
    const { chimeFor } = await import('../../web/src/notification-sound.ts');
    check('Codex en segundo plano: la transicion dispara el aviso de finalizacion',
      activities.slice(1).some((activity, index) => chimeFor(activities[index], activity) === 'done'));
    await hub.subscribe('background');
    check('Codex en segundo plano: volver reutiliza el mismo seguidor', followers.length === 1 && !followers[0].closed);
    hub.unsubscribe('background');
    await appendFile(file, taskStarted(BASE + 10));
    check('Codex en segundo plano: tambien detecta el siguiente turno sin mirar',
      await waitFor(() => activities.at(-1) === 'busy'));

    const nextId = cid(981);
    const nextFile = await writeRollout(sessionsRoot, nextId,
      sessionMeta({ id: nextId }) + taskStarted(BASE + 20), paths.uuidV7Millis(nextId));
    descriptor = { ...descriptor, sessionId: nextId };
    status.subscribe(nextId, (value) => activities.push(value?.activity));
    status.set(nextId, { activity: 'idle', waitingFor: null });
    registry.emit('session', 'background', nextId);
    check('Codex en segundo plano: sigue una sesion nueva y cierra el lector anterior',
      await waitFor(() => followers.length === 2 && followers[0].closed && activities.at(-1) === 'busy'));
    await appendFile(nextFile, turnEnd(BASE + 21, 'turn_aborted', 100));
    check('Codex en segundo plano: tambien reconoce un turno interrumpido',
      await waitFor(() => activities.at(-1) === 'idle'));
    launchedAt = null;
    registry.emit('changed');
    check('Codex en segundo plano: al salir el proceso suelta el seguimiento sin espectadores',
      hub.getSnapshot('background') === null && await waitFor(() => followers[1]?.closed));

    launchedAt = BASE - 1000;
    await hub.subscribe('background');
    hub.unsubscribe('background');
    const delayed = followers[2].follower;
    const poll = delayed.poll.bind(delayed);
    let reading = false;
    let releaseRead;
    const readGate = new Promise((resolve) => { releaseRead = resolve; });
    delayed.poll = async () => { reading = true; await readGate; return poll(); };
    await appendFile(nextFile, taskStarted(BASE + 30));
    check('Codex en segundo plano: inicia una lectura pendiente antes de cerrar', await waitFor(() => reading));
    const beforeDrop = activities.length;
    hub.drop('background');
    releaseRead();
    check('Codex en segundo plano: cerrar la pestana libera el lector aunque el proceso siga vivo',
      hub.getSnapshot('background') === null && await waitFor(() => followers[2]?.closed));
    check('Codex en segundo plano: una lectura tardia no publica actividad tras cerrar', activities.length === beforeDrop);
    await hub.subscribe('background');
    await hub.subscribe('background');
    hub.unsubscribe('background');
    launchedAt = null;
    registry.emit('changed');
    check('Codex en segundo plano: al salir el proceso conserva el hilo que otra ventana mira',
      hub.getSnapshot('background') !== null && !followers[3]?.closed);
    hub.unsubscribe('background');
    check('Codex en segundo plano: el ultimo espectador libera el hilo del proceso terminado',
      hub.getSnapshot('background') === null && await waitFor(() => followers[3]?.closed));
    launchedAt = BASE - 1000;
    await hub.subscribe('background');
    hub.unsubscribe('background');
    hub.disposeAll();
    check('Codex en segundo plano: apagar el servidor libera los lectores retenidos',
      hub.getSnapshot('background') === null && await waitFor(() => followers[4]?.closed));
  } finally {
    hub.disposeAll();
    status.dispose();
  }
}

// Una cola nativa confirmada se muestra hasta que el rollout la entrega.
{
  const { EventEmitter } = await import('node:events');
  const { ConversationHub } = await import('../src/conversation-hub.ts');
  const session1 = '019e0000-0000-7000-8000-000000000096';
  const session2 = '019e0000-0000-7000-8000-000000000097';
  const session3 = '019e0000-0000-7000-8000-000000000098';
  const secondTerminalId = 'codex-queue-second';
  const thirdTerminalId = 'codex-queue-same-session';
  const launchTimes = new Map([['codex-queue', 100], [secondTerminalId, 200]]);
  launchTimes.set(thirdTerminalId, 300);
  let descriptor = {
    terminalId: 'codex-queue', kind: 'agent', cwd: CWD, agent: 'codex', sessionId: session1,
    label: 'Codex', resumed: false, createdAt: 0, alive: true, exitCode: null, sleeping: false,
  };
  const secondDescriptor = { ...descriptor, terminalId: secondTerminalId, sessionId: session3, label: 'Codex 2' };
  const thirdDescriptor = { ...descriptor, terminalId: thirdTerminalId, label: 'Codex misma sesión' };
  const followers = [];
  const makeFollower = (sessionId) => {
    const follower = {
      sessionId,
      events: [],
      next: [],
      label: `codex-queue-${sessionId}`,
      start: async () => undefined,
      poll: async () => {
        const added = follower.next;
        follower.next = [];
        follower.events.push(...added);
        return { reset: false, added, turns: [], plans: [], parts: [] };
      },
      getState: () => 'live',
      getUsage: () => ({ ...shared.EMPTY_CONTEXT_USAGE }),
      getPermissionMode: () => null,
      getTail: () => ({ events: [...follower.events], hasMore: false }),
      getPageBefore: () => ({ events: [], hasMore: false }),
      getPlanFiles: () => [],
      readImage: async () => null,
      noticeChange: () => true,
      hasOpenToolCall: () => false,
    };
    followers.push(follower);
    return follower;
  };
  const adapter = {
    id: 'codex',
    capabilities: { ...shared.NO_CAPABILITIES, sessionIdAtLaunch: false, codexNativeQueue: true },
    status: null,
    history: { follow: ({ sessionId }) => makeFollower(sessionId), plans: null },
  };
  const registry = new EventEmitter();
  registry.get = (id) => id === descriptor.terminalId ? descriptor : id === secondTerminalId ? secondDescriptor : id === thirdTerminalId ? thirdDescriptor : null;
  registry.launchedAtOf = (id) => launchTimes.get(id) ?? null;
  const hub = new ConversationHub(registry, {
    get: (id) => id === 'codex' ? { adapter, location: null } : null,
  });
  const queueChanges = [];
  const appends = [];
  const resets = [];
  hub.on('queue', (_id, queue) => queueChanges.push(queue));
  hub.on('append', (_id, events, _usage, _mode, queue) => appends.push({ events, queue }));
  hub.on('reset', (id) => resets.push({ snapshot: hub.getSnapshot(id), queue: hub.getQueue(id) }));
  await hub.subscribe(descriptor.terminalId);
  await hub.subscribe(secondTerminalId);
  await hub.subscribe(thirdTerminalId);

  const canTrackNativeQueue = typeof hub.noteCodexQueued === 'function';
  check('Codex confirma mensajes propios en una cola visible', canTrackNativeQueue);
  if (canTrackNativeQueue) {
    hub.noteCodexQueued(descriptor.terminalId, session1, { text: 'Mensaje B', at: 200 });
    const firstQueue = hub.getQueue(descriptor.terminalId);
    check('El acuse queued crea una burbuja con el texto exacto',
      firstQueue.length === 1 && firstQueue[0]?.text === 'Mensaje B' && firstQueue[0]?.images === 0);
    hub.noteCodexQueued(secondTerminalId, session3, { text: 'Mensaje de otra sesion', at: 210 });
    const secondQueue = hub.getQueue(secondTerminalId);
    check('Dos sesiones Codex mantienen independientes sus colas locales',
      firstQueue.length === 1 && firstQueue[0]?.text === 'Mensaje B' &&
      secondQueue.length === 1 && secondQueue[0]?.text === 'Mensaje de otra sesion');
    hub.noteCodexQueued(thirdTerminalId, session1, { text: 'Mensaje de la misma sesión', at: 220 });
    const thirdQueue = hub.getQueue(thirdTerminalId);
    check('La misma sesión abierta en dos terminales conserva colas locales por terminal',
      thirdQueue.length === 1 && thirdQueue[0]?.text === 'Mensaje de la misma sesión' &&
      hub.getQueue(descriptor.terminalId).length === 1 && hub.getQueue(descriptor.terminalId)[0]?.text === 'Mensaje B');

    const queuedEvent = {
      eventId: 'codex-queued-message',
      role: 'user',
      at: 250,
      parts: [{ kind: 'text', text: 'Mensaje B', truncated: false }],
    };
    followers[0].next = [queuedEvent];
    hub.onHistoryChanged('codex', path.join(sessionsRoot, 'codex-queue.jsonl'));
    const delivered = await waitFor(() => appends.length === 1 && appends[0]?.queue?.length === 0);
    check('Al aparecer en el rollout, el mismo append entrega el mensaje y vacia la burbuja',
      delivered && appends[0]?.events[0]?.eventId === queuedEvent.eventId && hub.getQueue(descriptor.terminalId).length === 0);

    hub.noteCodexQueued(descriptor.terminalId, session1, { text: 'Otra cola', at: 300 });
    descriptor = { ...descriptor, sessionId: session2 };
    registry.emit('session', descriptor.terminalId, session2);
    const rebound = await waitFor(() => resets.length === 1);
    check('Cambiar de sesion vacia la burbuja del rollout anterior',
      rebound && resets[0]?.snapshot?.sessionId === session2 && resets[0]?.queue?.length === 0);

    hub.noteCodexQueued(descriptor.terminalId, session2, { text: 'Cola al cerrar', at: 400 });
    launchTimes.delete(descriptor.terminalId);
    registry.emit('changed');
    check('Cerrar la TUI retira la cola local que ya no puede observarse',
      hub.getQueue(descriptor.terminalId).length === 0);
    check('Cerrar una sesion no retira la cola de otra sesion',
      hub.getQueue(secondTerminalId).length === 1 && hub.getQueue(secondTerminalId)[0]?.text === 'Mensaje de otra sesion');
    check('Cerrar un terminal no retira la cola de la misma sesión en otro terminal',
      hub.getQueue(thirdTerminalId).length === 1 && hub.getQueue(thirdTerminalId)[0]?.text === 'Mensaje de la misma sesión');
  }
  hub.disposeAll();
}

// D10. La relectura periodica: una CLI que escribe con el archivo abierto no le da
// avisos al watcher en Windows (medido con Codex en la verificacion de cierre).
{
  const { EventEmitter } = await import('node:events');
  const { ConversationHub } = await import('../src/conversation-hub.ts');
  const followers = [];
  const makeFollower = (sessionId) => {
    const follower = {
      sessionId, polls: 0, label: `seguidor-${sessionId || 'vacio'}`,
      start: async () => undefined,
      poll: async () => { follower.polls += 1; return { reset: false, added: [], turns: [], plans: [], parts: [] }; },
      getState: () => 'live',
      getUsage: () => ({ ...shared.EMPTY_CONTEXT_USAGE }),
      getPermissionMode: () => null,
      getTail: () => ({ events: [], hasMore: false }),
      getPageBefore: () => ({ events: [], hasMore: false }),
      getPlanFiles: () => [],
      readImage: async () => null,
      noticeChange: () => false,
      hasOpenToolCall: () => false,
    };
    followers.push(follower);
    return follower;
  };
  const makeAdapter = (id, followPollMs) => ({
    id,
    capabilities: { ...shared.NO_CAPABILITIES, sessionIdAtLaunch: false },
    status: null,
    history: { follow: ({ sessionId }) => makeFollower(sessionId), plans: null, followPollMs },
  });
  const adapters = { lenta: makeAdapter('lenta', 40), avisada: makeAdapter('avisada', null) };
  const descriptors = new Map();
  const registry = new EventEmitter();
  registry.get = (terminalId) => descriptors.get(terminalId) ?? null;
  registry.launchedAtOf = () => null;
  const describe = (terminalId, agent, sessionId) => ({
    terminalId, kind: 'agent', agent, cwd: CWD, sessionId, label: '', resumed: false,
    createdAt: 0, alive: true, exitCode: null, sleeping: false,
  });
  const hub = new ConversationHub(registry, { get: (id) => ({ adapter: adapters[id], location: null }) });

  descriptors.set('a', describe('a', 'avisada', 'S1'));
  descriptors.set('l', describe('l', 'lenta', ''));
  await hub.subscribe('a');
  await hub.subscribe('l');
  const [avisada, lenta] = followers;
  const baseA = avisada.polls;
  check('D10 con followPollMs, el hub relee sin ningun aviso del watcher', await waitFor(() => lenta.polls >= 3, 3000), String(lenta.polls));
  check('D10 con followPollMs null (Claude Code), solo lee con avisos', avisada.polls === baseA, `${avisada.polls} vs ${baseA}`);

  descriptors.set('l', describe('l', 'lenta', 'S2'));
  registry.emit('session', 'l', 'S2');
  const nueva = await waitFor(() => followers.length === 3) ? followers[2] : null;
  const viejoAntes = lenta.polls;
  check('D10 tras cambiar de sesion relee el seguidor nuevo', nueva !== null && await waitFor(() => nueva.polls >= 3, 3000), String(nueva?.polls));
  check('D10 y el viejo ya no', lenta.polls <= viejoAntes + 1, `${lenta.polls} vs ${viejoAntes}`);

  hub.unsubscribe('l');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const alSoltar = nueva.polls;
  await new Promise((resolve) => setTimeout(resolve, 300));
  check('D10 al soltar la pestana deja de releer', nueva.polls === alSoltar, `${nueva.polls} vs ${alSoltar}`);
  hub.disposeAll();

  const { createClaudeCodeAdapter } = await import('../src/agents/claude-code/index.ts');
  check('D10 los adaptadores: Codex relee cada segundo, Claude Code no',
    createCodexHistory().followPollMs === 1000 && createClaudeCodeAdapter().history.followPollMs === null);
}

// D11. La barra se entera de lo que el watcher no ve (§10.10): con el daemon de
// Codex en frio el rollout nace sin el mensaje, y la barra lo listaba "sin
// titulo" (medido con la 0.162.1). El hub avisa `historyGrew` cuando la
// relectura periodica trae algo nuevo, una vez por ventana.
{
  const { EventEmitter } = await import('node:events');
  const { ConversationHub } = await import('../src/conversation-hub.ts');
  const event = (n) => ({ eventId: `e${n}`, role: 'user', ts: '', parts: [] });
  let serial = 0;
  const makeAdapter = (id, followPollMs, sourcePath) => ({
    id,
    capabilities: { ...shared.NO_CAPABILITIES, sessionIdAtLaunch: true },
    status: null,
    history: {
      plans: null,
      followPollMs,
      follow: () => {
        const follower = {
          label: id,
          ...(sourcePath === undefined ? {} : { sourcePath }),
          start: async () => undefined,
          // Siempre crece: cada lectura trae un evento nuevo.
          poll: async () => ({ reset: false, added: [event(++serial)], turns: [], plans: [], parts: [] }),
          getState: () => 'live',
          getUsage: () => ({ ...shared.EMPTY_CONTEXT_USAGE }),
          getPermissionMode: () => null,
          getTail: () => ({ events: [], hasMore: false }),
          getPageBefore: () => ({ events: [], hasMore: false }),
          getPlanFiles: () => [],
          readImage: async () => null,
          noticeChange: () => true,
          hasOpenToolCall: () => false,
        };
        return follower;
      },
    },
  });
  const grownPath = path.join(sessionsRoot, 'crece.jsonl');
  const adapters = {
    crece: makeAdapter('crece', 40, grownPath),
    suelta: makeAdapter('suelta', 40, path.join(sessionsRoot, 'suelta.jsonl')),
    'sin-ruta': makeAdapter('sin-ruta', 40, undefined),
    avisada: makeAdapter('avisada', null, path.join(sessionsRoot, 'avisada.jsonl')),
  };
  const descriptors = new Map();
  const registry = new EventEmitter();
  registry.get = (terminalId) => descriptors.get(terminalId) ?? null;
  registry.launchedAtOf = () => null;
  for (const id of Object.keys(adapters)) {
    descriptors.set(id, {
      terminalId: id, kind: 'agent', agent: id, cwd: CWD, sessionId: `S-${id}`, label: '', resumed: false,
      createdAt: 0, alive: true, exitCode: null, sleeping: false,
    });
  }
  const hub = new ConversationHub(registry, { get: (id) => ({ adapter: adapters[id], location: null }) });
  const grown = [];
  hub.on('historyGrew', (agent, filePath) => grown.push(`${agent}:${filePath}`));
  for (const id of Object.keys(adapters)) await hub.subscribe(id);
  hub.onHistoryChanged('avisada', path.join(sessionsRoot, 'avisada.jsonl'));
  hub.unsubscribe('suelta');

  check('D11 crece en cada relectura: un solo aviso por ventana, con su ruta',
    (await waitFor(() => grown.length >= 1, 6000)) && same(grown, [`crece:${grownPath}`]), show(grown));
  check('D11 sin ruta, con el watcher que avisa (followPollMs null) o soltada antes de tiempo: ningun aviso',
    !grown.some((entry) => /^(sin-ruta|avisada|suelta):/.test(entry)), show(grown));
  hub.disposeAll();
  const afterDispose = grown.length;
  await new Promise((resolve) => setTimeout(resolve, 3500));
  check('D11 despues de cerrar todo no queda ningun aviso pendiente', grown.length === afterDispose, `${grown.length} vs ${afterDispose}`);

  check('D11 el seguidor de Codex dice su rollout', (() => {
    const follower = new CodexSessionFollower(CWD, cid(70));
    return follower.sourcePath === null;
  })());
}

// D9. El gancho posterior al lanzamiento: a quien le toca cada momento.
{
  const { LaunchHookSlot } = await import('../src/launch-hook-slot.ts');
  const makeHook = (members = {}) => {
    const calls = [];
    const hook = { cancel: () => calls.push('cancel') };
    for (const name of members.with ?? []) hook[name] = (arg) => calls.push(arg === undefined ? name : `${name}:${arg}`);
    return { hook, calls };
  };

  const plain = makeHook();
  const slot = new LaunchHookSlot();
  slot.set(plain.hook);
  slot.submitted('hola');
  slot.input();
  slot.input();
  check('D9 sin onInput, escribir cancela una vez y lo suelta', same(plain.calls, ['cancel']) && !slot.active, show(plain.calls));

  const lasting = makeHook({ with: ['onInput', 'onSubmitted', 'onExit'] });
  slot.set(lasting.hook);
  slot.submitted('hola');
  slot.input();
  check('D9 con onInput, escribir no lo suelta', same(lasting.calls, ['onSubmitted:hola', 'onInput']) && slot.active, show(lasting.calls));
  slot.exit();
  slot.exit();
  check('D9 al salir el proceso: onExit y no cancel, una vez', same(lasting.calls, ['onSubmitted:hola', 'onInput', 'onExit']) && !slot.active, show(lasting.calls));

  const noExit = makeHook();
  slot.set(noExit.hook);
  slot.exit();
  check('D9 sin onExit, salir cancela', same(noExit.calls, ['cancel']));

  const closing = makeHook({ with: ['onExit'] });
  slot.set(closing.hook);
  slot.cancel();
  slot.submitted('tarde');
  check('D9 cerrar cancela sin pasada final, y despues no llega nada', same(closing.calls, ['cancel']), show(closing.calls));

  const first = makeHook();
  const second = makeHook();
  slot.set(first.hook);
  slot.set(second.hook);
  check('D9 un lanzamiento nuevo cancela el gancho que quedaba', same(first.calls, ['cancel']) && second.calls.length === 0 && slot.active);
  slot.forget(first.hook);
  check('D9 el aviso tardio de un gancho viejo no suelta al nuevo', slot.active);
  slot.forget(second.hook);
  check('D9 el propio termina solo: se olvida sin cancelar', !slot.active && second.calls.length === 0);
  const empty = makeHook();
  slot.set(empty.hook);
  slot.set(null);
  check('D9 relanzar sin gancho cancela el que quedaba', same(empty.calls, ['cancel']) && !slot.active);

  // Un cancel que vuelve a entrar en el acto, como el `onDone` del contestador de Claude Code.
  let reentrant = 0;
  const selfForget = { cancel: () => { reentrant += 1; if (reentrant < 5) slot.input(); } };
  slot.set(selfForget);
  slot.input();
  check('D9 un cancel que vuelve a entrar no cancela dos veces', reentrant === 1 && !slot.active, String(reentrant));

  // Con los ganchos de verdad.
  const discovery = new CodexSessionDiscovery({ pollMs: 2_000_000_000, sessionsRoot: () => null });
  const real = new LaunchHookSlot();
  real.set(discovery.register({ terminalId: 'tab', cwd: CWD, launchedAt: Date.now(), reportSessionId: () => undefined }));
  real.input();
  check('D9 el descubrimiento de Codex sigue esperando aunque se escriba', discovery.pendingCount() === 1 && real.active);
  real.cancel();
  check('D9 y cerrar la pestana lo suelta', discovery.pendingCount() === 0);
  discovery.dispose();

  const { createClaudeCodeAdapter } = await import('../src/agents/claude-code/index.ts');
  const claude = createClaudeCodeAdapter();
  let outcome = null;
  const claudeSlot = new LaunchHookSlot();
  claudeSlot.set(claude.onSpawned({
    terminalId: 't', sessionId: 's', cwd: CWD, resumed: true, pid: 1, launchedAt: Date.now(),
    readOutput: () => '', write: () => true, onDone: (value) => { outcome = value; }, reportSessionId: () => undefined,
  }));
  claudeSlot.input();
  check('D9 el contestador de Claude Code se abandona en cuanto alguien escribe', outcome === 'cancelled' && !claudeSlot.active, String(outcome));
  claude.dispose();
}

// ---------------------------------------------------------------------------
// E4. Una raiz de historial que todavia no existe (A3)
// ---------------------------------------------------------------------------

{
  const { watchSessions } = await import('../src/session-watcher.ts');
  const chokidar = (await import('chokidar')).default;
  const cliHome = path.join(root, 'e4-cli');
  const lateRoot = path.join(cliHome, 'sessions');
  await mkdir(cliHome, { recursive: true });
  const same4 = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

  const watched = [];
  let ready = 0;
  const factory = (target, options) => {
    watched.push(target);
    const watcher = chokidar.watch(target, options);
    watcher.on('ready', () => { ready += 1; });
    return watcher;
  };
  const notices = [];
  const refreshed = [];
  const hub = { onHistoryChanged: (agent, filePath) => notices.push([agent, filePath]) };
  const index = { refreshPath: async (agent, filePath) => { refreshed.push([agent, filePath]); } };
  let probes = 0;
  const lateDef = {
    get path() { probes += 1; return lateRoot; },
    depth: 3,
    accepts: (filePath) => filePath.endsWith('.jsonl'),
    awaitWriteFinish: false,
  };
  const agents = { all: () => [{ adapter: { id: 'codex', history: { roots: () => [lateDef] } }, location: null }] };

  const stop = watchSessions(index, hub, agents, { rootProbeMs: 40, watch: factory });
  check('E4 mientras no existe se la mira con stat', await waitFor(() => probes >= 4));
  check('E4 y no se vigila nada: ni la raiz ni su padre', watched.length === 0, show(watched));

  const dayFolder = path.join(lateRoot, '2026', '05', '05');
  await mkdir(dayFolder, { recursive: true });
  const firstFile = path.join(dayFolder, rolloutName(BASE, cid(80)));
  await writeFile(firstFile, sessionMeta({ id: cid(80) }));
  check('E4 cuando aparece se vigila esa ruta exacta', await waitFor(() => watched.length === 1) && watched[0] === lateRoot, show(watched));
  check('E4 lo que ya traia le llega al hub', await waitFor(() => notices.some(([agent, p]) => agent === 'codex' && same4(p, firstFile))), show(notices));
  check('E4 y al indice', await waitFor(() => refreshed.some(([agent, p]) => agent === 'codex' && same4(p, firstFile))), show(refreshed));
  const probesAfter = probes;
  const before = notices.length;
  await appendFile(firstFile, userPair(BASE + 1, 'hola'));
  check('E4 despues, los cambios llegan por el watcher', await waitFor(() => notices.length > before), show(notices.length));
  // Ausencia: con el sondeo a 40 ms, en 300 ms habria siete pasadas mas.
  check('E4 y se deja de sondear', !(await waitFor(() => probes > probesAfter, 300)), `${probes} vs ${probesAfter}`);
  stop();

  // Una raiz que ya existe al arrancar: lo de antes no se avisa, lo nuevo si.
  const presentRoot = path.join(root, 'e4-presente');
  const oldFile = path.join(presentRoot, rolloutName(BASE, cid(81)));
  await mkdir(presentRoot, { recursive: true });
  await writeFile(oldFile, sessionMeta({ id: cid(81) }));
  notices.length = 0;
  watched.length = 0;
  ready = 0;
  const presentDef = { path: presentRoot, depth: 0, accepts: (filePath) => filePath.endsWith('.jsonl'), awaitWriteFinish: false };
  const stopPresent = watchSessions(index, hub, { all: () => [{ adapter: { id: 'codex', history: { roots: () => [presentDef] } }, location: null }] }, { rootProbeMs: 40, watch: factory });
  check('E4 una raiz existente se vigila de entrada', await waitFor(() => ready === 1) && same(watched, [presentRoot]), show(watched));
  const newFile = path.join(presentRoot, rolloutName(BASE, cid(82)));
  await writeFile(newFile, sessionMeta({ id: cid(82) }));
  check('E4 un archivo nuevo avisa', await waitFor(() => notices.some(([, p]) => same4(p, newFile))), show(notices));
  check('E4 el que ya estaba al arrancar no', !notices.some(([, p]) => same4(p, oldFile)), show(notices));
  stopPresent();
}

// ---------------------------------------------------------------------------
// E. Codex registrado (paso 5)
// ---------------------------------------------------------------------------

const { createCodexAdapter, CODEX_INSTALL_URL } = await import('../src/agents/codex/index.ts');
const { createCodexDaemonPrewarmer, supportsCodexDaemonStart } = await import('../src/agents/codex/daemon.ts');
const { AgentRegistry, createAgentRegistry } = await import('../src/agents/registry.ts');
const { createClaudeCodeAdapter } = await import('../src/agents/claude-code/index.ts');
const { summarizeAgents } = await import('../../web/src/agent-summary.ts');

const throwsOn = (run) => {
  try {
    run();
    return false;
  } catch {
    return true;
  }
};
const rejectsOn = async (run) => {
  try {
    await run();
    return false;
  } catch {
    return true;
  }
};

// D.8: el daemon de Codex se prepara y confirma antes de abrir la TUI.
{
  const location = {
    resolvedPath: 'C:\\Program Files\\Codex\\codex.cmd',
    file: 'cmd.exe',
    prefixArgs: ['/c', 'C:\\Program Files\\Codex\\codex.cmd'],
    version: 'codex-cli 0.166.0',
  };
  const env = { CODEX_HOME: 'D:\\codex-prueba' };
  const calls = [];
  let releaseStart;
  let startEntered = false;
  const startGate = new Promise((resolve) => { releaseStart = resolve; });
  const prewarm = createCodexDaemonPrewarmer(async (receivedLocation, args, receivedEnv, timeoutMs) => {
    calls.push({ receivedLocation, args, receivedEnv, timeoutMs });
    if (args.at(-1) === 'start') {
      startEntered = true;
      await startGate;
      return 'diagnostico\\n{"status":"started"}';
    }
    if (!startEntered) throw new Error('daemon detenido');
    return '{"status":"running","appServerVersion":"0.166.0"}';
  });
  const first = prewarm(location, env);
  const second = prewarm(location, env);
  releaseStart();
  await Promise.all([first, second]);
  check('D.8 el arranque confirma el daemon una sola vez para pestanas concurrentes',
    calls.length === 3 && calls[0].args.join(' ') === 'app-server daemon version' &&
    calls[1].args.join(' ') === 'app-server daemon start' && calls[2].args.join(' ') === 'app-server daemon version' &&
    calls[1].receivedLocation.file === 'cmd.exe' && calls[1].receivedLocation.prefixArgs[1] === location.resolvedPath &&
    calls[1].receivedEnv === env && calls[1].timeoutMs > calls[2].timeoutMs,
    JSON.stringify(calls.map(({ args }) => args)));
  const activeCalls = [];
  const activeDaemon = createCodexDaemonPrewarmer(async (_location, args) => {
    activeCalls.push(args);
    return '{"status":"running","appServerVersion":"0.166.0"}';
  });
  await activeDaemon(location, env);
  check('D.8 un daemon activo solo se consulta; no se ejecuta start',
    activeCalls.length === 1 && activeCalls[0].at(-1) === 'version');
  check('D.8 solo intenta preinicializar desde Codex 0.166.0',
    !supportsCodexDaemonStart('codex-cli 0.165.0') && supportsCodexDaemonStart('codex-cli 0.166.0') &&
    supportsCodexDaemonStart('codex-cli 0.167.0') && !supportsCodexDaemonStart(null));
  let versionCalls = 0;
  const unavailable = createCodexDaemonPrewarmer(async (_location, args) => {
    if (args.at(-1) === 'start') return '{"status":"started"}';
    versionCalls += 1;
    return versionCalls === 1 ? '{"status":"stopped"}' : '{"status":"notRunning"}';
  });
  check('D.8 no confirma disponibilidad si el daemon no responde running',
    await rejectsOn(() => unavailable(location, env)));
  const oldVersion = createCodexDaemonPrewarmer(async () => { throw new Error('no debe ejecutarse'); });
  await oldVersion({ ...location, version: 'codex-cli 0.165.0' }, env);
  check('D.8 una version anterior sigue abriendo sin invocar un comando no verificado', true);
}

// E1. El adaptador, miembro por miembro.
{
  const adapter = createCodexAdapter();
  check('E1 id, etiqueta, comando y guia de instalacion',
    adapter.id === 'codex' && adapter.label === 'Codex' && adapter.command === 'codex' &&
    adapter.installUrl === CODEX_INSTALL_URL && /^https:\/\//.test(CODEX_INSTALL_URL));
  check('E1 capacidades: exactamente las medidas', same(adapter.capabilities, {
    sessionIdAtLaunch: false,
    resume: true,
    statusSource: false,
    readySignal: false,
    permissionCycle: null,
    codexPermissions: false,
    models: null,
    efforts: null,
    questionCards: true,
    imagesByPath: 'bare-path-paste',
    fileMentions: null,
    rewind: false,
    contextWindowSource: 'token-count',
    plans: true,
    waitingBlocksSubmit: true,
    forceSend: false,
    editQueue: false,
    // Hito 51: no se le programa nada todavia (el 52).
    scheduledSend: true,
    codexNativeQueue: false,
    // Hito 55: `resume -C .` retoma desde la carpeta de una rama aparte (§10.19).
    moveToWorktree: true,
    // Hito 49: la sandbox de solo lectura, medida con la 0.162.1 (§10.15).
    readOnlyLaunch: { mode: null, guard: 'cli' },
    // Hito 63: la nota a una conversacion nueva, mirando la pantalla (§10.25).
    firstMessageSend: true,
  }), show(adapter.capabilities));
  const onWindows = process.platform === 'win32';
  check('E1 envio: imagenes por ruta sola, 400 ms entre piezas, con marcadores, transcript entre comillas; en Windows, Fin antes del Enter y 3 s de arranque',
    same(adapter.input, {
      imageReference: 'bare-path-paste', pieceGapMs: 400, pasteMarkers: true, enterSeparately: true, interruptPresses: 1,
      transcriptReference: 'quoted-path', endBeforeSubmit: onWindows, readyAfterLaunchMs: onWindows ? 3000 : 0,
      // 17-12-2026: los simbolos y los saltos, como teclas (§10.11).
      windowsKeys: { newlines: true },
      startupDialog: /trust this folder|do you trust|allow Codex to work/i, draftStash: {}, requireKnownActivity: true,
      startupPendingScreen: /Waiting for startup/i,
    }),
    show(adapter.input));
  check('E1 lo que se escribe coincide con lo que se le promete a la interfaz',
    adapter.input.imageReference === adapter.capabilities.imagesByPath);
  const missing = es(adapter.missingMessage());
  check('E1 el texto de ausencia nombra el comando y la guia', missing.includes('"codex"') && missing.includes(CODEX_INSTALL_URL), missing);

  const id = cid(90);
  const plain = { resolvedPath: '/bin/codex', file: '/bin/codex', prefixArgs: [], version: 'codex-cli 0.154.0' };
  const shim = { resolvedPath: 'x.cmd', file: 'cmd.exe', prefixArgs: ['/c', 'x.cmd'], version: null };
  const prepared = [];
  const lifecycle = createCodexAdapter({ prewarmDaemon: async (location, env) => { prepared.push({ location, env }); } });
  const launchEnvironment = { CODEX_HOME: 'D:\\codex-prueba' };
  await lifecycle.beforeLaunch?.({ location: plain, cwd: CWD, resumeSessionId: null, proposedSessionId: cid(91) }, launchEnvironment);
  check('E1 el hook de Codex prepara el daemon con la CLI y el entorno de la pestana',
    prepared.length === 1 && prepared[0].location === plain && prepared[0].env === launchEnvironment);
  const fresh = adapter.launch({ location: plain, cwd: CWD, resumeSessionId: null, proposedSessionId: cid(91) });
  check('E1 sesion nueva: sin argumentos, el id se descubre y el propuesto no se usa',
    fresh.file === '/bin/codex' && same(fresh.args, []) && same(fresh.session, { kind: 'discover' }), show(fresh));
  const resumed = adapter.launch({ location: plain, cwd: CWD, resumeSessionId: id, proposedSessionId: cid(91) });
  /*
    Hito 55 (§10.19): `-C .` en la carpeta de la pestana. Sin el, desde otra
    carpeta Codex pregunta con la de antes marcada; y un `-C <cwd>` con espacios
    romperia el lanzamiento detras de `cmd /c` (§3.1).
  */
  check('E1 reanudar: resume -C . <id> y la sesion es conocida',
    same(resumed.args, ['resume', '-C', '.', id]) && same(resumed.session, { kind: 'known', sessionId: id }), show(resumed));
  const viaShim = adapter.launch({ location: shim, cwd: CWD, resumeSessionId: id, proposedSessionId: '' });
  const freshShim = adapter.launch({ location: shim, cwd: CWD, resumeSessionId: null, proposedSessionId: '' });
  check('E1 con el shim, los argumentos del interprete van primero',
    viaShim.file === 'cmd.exe' && same(viaShim.args, ['/c', 'x.cmd', 'resume', '-C', '.', id]) && same(freshShim.args, ['/c', 'x.cmd']),
    show([viaShim.args, freshShim.args]));
  check('55 ningun argumento de reanudar lleva espacios ni comillas (pasan enteros por cmd /c)',
    viaShim.args.every((arg) => !/[\s"]/.test(arg)), show(viaShim.args));
  check('E1 un id con espacio, comilla o que no es uuid no llega a la linea de comando',
    throwsOn(() => adapter.launch({ location: shim, cwd: CWD, resumeSessionId: `${id} x`, proposedSessionId: '' })) &&
    throwsOn(() => adapter.launch({ location: shim, cwd: CWD, resumeSessionId: `"${id}"`, proposedSessionId: '' })) &&
    throwsOn(() => adapter.launch({ location: shim, cwd: CWD, resumeSessionId: 'a&calc', proposedSessionId: '' })));

  const base = { PATH: 'p', CLAUDE_CODE_CHILD_SESSION: '1', CODEX_HOME: 'x', VACIA: undefined };
  const environment = adapter.environment(base);
  check('E1 entorno: no quita nada, no agrega nada, sin aviso',
    same(environment.env, { PATH: 'p', CLAUDE_CODE_CHILD_SESSION: '1', CODEX_HOME: 'x' }) && environment.notice === null,
    show(environment));
  // `same` compara JSON, que se come las claves con undefined: esta va aparte.
  check('E1 entorno: un valor undefined no pasa', !('VACIA' in environment.env), Object.keys(environment.env).join(','));

  const context = (over) => ({
    terminalId: 'tab-e1', sessionId: '', cwd: CWD, resumed: false, pid: 1, launchedAt: Date.now(),
    readOutput: () => '', write: () => true, onDone: () => undefined, reportSessionId: () => undefined, ...over,
  });
  const liveHook = adapter.onSpawned(context({ resumed: true, sessionId: id }));
  check('E1 reanudando: un gancho que solo anota la pestana viva (M4), sin descubrir ni recibir textos',
    liveHook !== null && typeof liveHook.cancel === 'function' && typeof liveHook.onInput === 'function' &&
    typeof liveHook.onExit === 'function' && liveHook.onSubmitted === undefined);
  liveHook?.cancel();

  // Una pestana nueva queda esperando su sesion, y el gancho la encuentra con el sondeo real.
  const e1Cwd = win ? 'D:\\Mi App E1' : '/home/u/mi-app-e1';
  const launchedAt = Date.now();
  const reported = [];
  const hook = adapter.onSpawned(context({ cwd: e1Cwd, launchedAt, reportSessionId: (sessionId) => reported.push(sessionId) }));
  check('E1 sesion nueva: gancho que sobrevive a lo que se escribe y mira al salir',
    hook !== null && typeof hook.cancel === 'function' && typeof hook.onInput === 'function' &&
    typeof hook.onExit === 'function' && typeof hook.onSubmitted === 'function');
  hook?.onSubmitted?.('mensaje de e1');
  const e1Id = cid(92);
  await writeRollout(sessionsRoot, e1Id,
    sessionMeta({ id: e1Id, createdAt: launchedAt + 300, cwd: e1Cwd }) + userPair(launchedAt + 400, 'mensaje de e1'), Date.now());
  check('E1 el descubrimiento del adaptador casa la sesion con la pestana, con su cwd y su hora',
    await waitFor(() => reported.length > 0) && same(reported, [e1Id]), show(reported));
  hook?.cancel();

  check('E1 sin configuracion que leer', (await adapter.defaults(CWD)) === null);
  check('E1 publica estado de la pantalla', adapter.status !== null);
  check('E1 el historial lee el CODEX_HOME temporal', adapter.history.roots()[0]?.path === sessionsRoot, show(adapter.history.roots()));
  const dirs = adapter.protectedDirs();
  check('E1 protege el CODEX_HOME y la carpeta de siempre del home',
    same([...dirs].sort(), [codexHome, path.join(home, '.codex')].sort()), show(dirs));
  const savedHome = process.env['CODEX_HOME'];
  let relativeDirs = [];
  const warnings = await captureWarnings(() => {
    process.env['CODEX_HOME'] = 'codex-relativo-e1';
    relativeDirs = adapter.protectedDirs();
  });
  process.env['CODEX_HOME'] = savedHome;
  check('E1 con un CODEX_HOME relativo protege la del home y avisa',
    same(relativeDirs, [path.join(home, '.codex')]) && warnings.some((w) => w.includes('codex-relativo-e1')), show([relativeDirs, warnings]));
  adapter.dispose();
}

// E1. En el registro de la app.
{
  const registry = createAgentRegistry();
  check('E1 el registro de la app trae claude-code y despues codex (y opencode desde el hito 26, antigravity desde el 27, pi al final desde el 43)',
    same(registry.all().map(({ adapter }) => adapter.id), ['claude-code', 'codex', 'opencode', 'antigravity', 'pi']));
  check('E1 sin ninguna instalada, ninguna por defecto', registry.defaultAgent() === null);
  const codexInfo = registry.list().find((info) => info.id === 'codex');
  check('E1 hello: codex ausente con su texto y sus capacidades',
    codexInfo !== undefined && codexInfo.available === false && codexInfo.missingMessage !== null &&
    es(codexInfo.missingMessage).includes(CODEX_INSTALL_URL) &&
    same(codexInfo.capabilities, registry.adapter('codex').capabilities), show(codexInfo));
  const parsedInfo = shared.parseAgentInfo(JSON.parse(JSON.stringify(codexInfo)));
  check('E1 hello: el cliente la lee entera', parsedInfo !== null && same(parsedInfo.capabilities, codexInfo.capabilities), show(parsedInfo));

  registry.get('codex').location = { resolvedPath: '/bin/codex', file: '/bin/codex', prefixArgs: [], version: 'codex-cli 0.154.0' };
  check('E1 con codex sola, codex es la de por defecto', registry.defaultAgent() === 'codex');
  registry.get('claude-code').location = { resolvedPath: '/bin/claude', file: '/bin/claude', prefixArgs: [], version: '2.1.270' };
  check('E1 con las dos, sigue siendo claude-code', registry.defaultAgent() === 'claude-code');
  const protectedDirs = registry.protectedDirs();
  check('E1 el selector protege las carpetas de las dos',
    protectedDirs.includes(path.join(home, '.claude')) && protectedDirs.includes(codexHome), show(protectedDirs));

  // E3. El entorno compuesto (C22).
  const composed = registry.composedEnvironment({ CLAUDE_CODE_CHILD_SESSION: '1', CODEX_HOME: 'x', PATH: 'p', VACIA: undefined });
  check('E3 entorno compuesto: sin el marcador, con CODEX_HOME, sin nada nuevo',
    same(composed, { CODEX_HOME: 'x', PATH: 'p' }), show(composed));
  registry.disposeAll();
}

// A6. El arranque y el cartel cuentan CLIs disponibles.
{
  const { startupAgentLines, AVAILABLE_AGENTS_LABEL, supportStartupLine, supportStartupLineColored } = await import('../src/startup-summary.ts');
  const claude = (over = {}) => ({ id: 'claude-code', label: 'Claude Code', version: '2.1.270', resolvedPath: '/bin/claude', missingMessage: null, ...over });
  const codex = (over = {}) => ({ id: 'codex', label: 'Codex', version: 'codex-cli 0.154.0', resolvedPath: '/bin/codex', missingMessage: null, ...over });
  const raw = (text) => ({ key: 'raw', params: { text } });
  const claudeMissing = claude({ version: null, resolvedPath: null, missingMessage: raw('falta claude') });
  const codexMissing = codex({ version: null, resolvedPath: null, missingMessage: raw('falta codex') });

  // La consola del servidor esta en ingles desde el hito 34 (D19).
  const legacyAvailable = ['  CLI          2.1.270', '  Binary       /bin/claude'];
  // La linea de apoyo (§6.28): una, alineada como las demas, con la direccion de la app.
  check('A6 la linea de apoyo del arranque',
    supportStartupLine() === '  Support      If Agent Workbench is useful to you, consider supporting it: https://buymeacoffee.com/cvelasquez',
    supportStartupLine());
  // Con color: sin las secuencias queda la lisa; rotulo fucsia, texto amarillo, direccion azul subrayada.
  const colored = supportStartupLineColored();
  check('A6 la de color, sin las secuencias, es la lisa', colored.replace(/[[0-9;]*m/g, '') === supportStartupLine(), JSON.stringify(colored));
  check('A6 la de color: fucsia, amarillo y azul subrayado, cada uno cerrado',
    colored.includes('[95mSupport[0m') && colored.includes('[33mIf Agent Workbench') && colored.includes('[4;94mhttps://buymeacoffee.com/cvelasquez[0m'));
  check('A6 claude-code sola: las lineas de siempre y la de disponibles',
    same(startupAgentLines([claude()]), ['  Available CLIs  claude-code', ...legacyAvailable]), show(startupAgentLines([claude()])));
  const withoutCodex = startupAgentLines([claude(), codexMissing]);
  check('A6 claude-code instalada y codex no: identico a claude-code sola, sin nombrar codex',
    same(withoutCodex, startupAgentLines([claude()])) && !withoutCodex.join('\n').toLowerCase().includes('codex'), show(withoutCodex));
  check('A6 codex sola: sus lineas sin etiqueta',
    same(startupAgentLines([claudeMissing, codex()]), ['  Available CLIs  codex', '  CLI          codex-cli 0.154.0', '  Binary       /bin/codex']),
    show(startupAgentLines([claudeMissing, codex()])));
  check('A6 las dos: una linea por cada una, con su nombre',
    same(startupAgentLines([claude(), codex({ version: null })]), [
      '  Available CLIs  claude-code, codex',
      '  CLI (Claude Code)  2.1.270', '  Binary       /bin/claude',
      '  CLI (Codex)  unknown version', '  Binary       /bin/codex',
    ]), show(startupAgentLines([claude(), codex({ version: null })])));
  check('A6 ninguna: el texto de la primera y las demas por nombre',
    same(startupAgentLines([claudeMissing, codexMissing]), [
      '  Available CLIs  none', '  CLI          NOT FOUND', '', '  falta claude', '  Also works with: Codex',
    ]), show(startupAgentLines([claudeMissing, codexMissing])));
  check('A6 ninguna con una sola registrada: lo de siempre, sin "tambien"',
    same(startupAgentLines([claudeMissing]), ['  Available CLIs  none', '  CLI          NOT FOUND', '', '  falta claude']),
    show(startupAgentLines([claudeMissing])));
  check('A6 la linea de disponibles empieza con su rotulo', startupAgentLines([claude()])[0].trim().startsWith(AVAILABLE_AGENTS_LABEL));

  // El cartel de la web, con el hello del registro real.
  const registry = createAgentRegistry();
  const claudeText = registry.adapter('claude-code').missingMessage();
  const none = summarizeAgents(registry.list(), true);
  check('A6 cartel sin ninguna: el de claude-code de siempre y "tambien funciona con: Codex, OpenCode, Antigravity CLI, Pi"',
    none.cliAvailable === false && none.cliMissingMessage === `${es(claudeText)}\nTambién funciona con: Codex, OpenCode, Antigravity CLI, Pi`, show(none));
  registry.get('claude-code').location = { resolvedPath: '/bin/claude', file: '/bin/claude', prefixArgs: [], version: '2.1.270' };
  const onlyClaude = summarizeAgents(registry.list(), true);
  const alone = new AgentRegistry([createClaudeCodeAdapter()]);
  alone.get('claude-code').location = { resolvedPath: '/bin/claude', file: '/bin/claude', prefixArgs: [], version: '2.1.270' };
  const aloneSummary = summarizeAgents(alone.list(), true);
  check('A6 con claude-code instalada y codex no, la cabecera y el cartel son los de claude-code sola',
    same(onlyClaude, aloneSummary) && onlyClaude.cliVersion === '2.1.270' && onlyClaude.cliMissingMessage === null, show([onlyClaude, aloneSummary]));
  check('A6 con claude-code instalada y codex no, no se ofrece elegir CLI', shared.shouldOfferAgentChoice(registry.list()) === false);
  registry.disposeAll();
  alone.disposeAll();
}

// M7. La demo no ve ninguna CLI de verdad.
{
  const demo = await import('../../../scripts/demo/isolation.mjs');
  const { startupAgentLines } = await import('../src/startup-summary.ts');
  const delimiter = win ? ';' : ':';
  const pathext = '.EXE;.CMD';
  const options = { platform: process.platform, pathext };
  const m7 = path.join(root, 'm7');
  const tool = async (dir, name) => {
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, win ? `${name}.cmd` : name);
    await writeFile(file, win ? '@echo off\r\n' : '#!/bin/sh\n');
    if (!win) {
      const { chmod } = await import('node:fs/promises');
      await chmod(file, 0o755);
    }
    return file;
  };
  const bin = path.join(m7, 'bin');
  const nodeDir = path.join(m7, 'nodejs');
  const gitDir = path.join(m7, 'git con espacio');
  const realClaudeDir = path.join(m7, 'local-bin');
  const agyDir = path.join(m7, 'agy');
  const emptyDir = path.join(m7, 'vacia');
  const onlyClaudeBin = path.join(m7, 'bin-solo-claude');
  // Hito 30: la demo simula las cuatro CLIs, todas en su carpeta.
  for (const command of demo.AGENT_COMMANDS) await tool(bin, command);
  await tool(onlyClaudeBin, 'claude');
  await tool(nodeDir, 'codex');
  await tool(nodeDir, 'node');
  await tool(gitDir, 'git');
  await tool(realClaudeDir, 'claude');
  await tool(agyDir, 'agy');
  await mkdir(emptyDir, { recursive: true });
  if (win) await writeFile(path.join(emptyDir, 'codex'), 'sin extension');  // locate.ts no lo mira en Windows

  const original = [nodeDir, `"${gitDir}"`, realClaudeDir, agyDir, emptyDir, ''].join(delimiter);
  const filtered = demo.demoPath(bin, original, options);
  check('M7 PATH de la demo: las simuladas primero y fuera toda carpeta con un comando de agente',
    filtered === [bin, gitDir, emptyDir].join(delimiter), filtered);
  check('M7 con ese PATH arranca', !throwsOn(() => demo.assertDemoPath(bin, filtered, options)));
  const rejection = (pathValue, simulatedBin = bin) => {
    try {
      demo.assertDemoPath(simulatedBin, pathValue, options);
      return '';
    } catch (error) {
      return error.message;
    }
  };
  // Los mensajes de la demo estan en ingles desde el hito 34 (D19).
  check('M7 si codex resuelve a uno de verdad no arranca, y dice donde', /found codex in/.test(rejection([nodeDir, bin, gitDir].join(delimiter))),
    rejection([nodeDir, bin, gitDir].join(delimiter)));
  check('M7 si agy resuelve a uno de verdad no arranca', /found agy/.test(rejection([agyDir, bin, gitDir].join(delimiter))));
  check('M7 si claude resuelve fuera de las simuladas no arranca', /simulated/.test(rejection([realClaudeDir, bin, gitDir].join(delimiter))));
  check('M7 si falta una simulada no arranca: la captura saldria sin esa CLI',
    /didn't find the simulated CLI codex/.test(rejection([onlyClaudeBin, gitDir].join(delimiter), onlyClaudeBin)),
    rejection([onlyClaudeBin, gitDir].join(delimiter), onlyClaudeBin));
  check('M7 sin git no arranca', /git/.test(rejection([bin, emptyDir].join(delimiter))));

  // Hito 43: una carpeta con la Pi de verdad tambien queda fuera, y si resuelve ahi no arranca.
  const piDir = path.join(m7, 'pi-de-verdad');
  await tool(piDir, 'pi');
  await tool(piDir, 'node');
  check('M7 una carpeta con pi tambien sale del PATH de la demo',
    demo.AGENT_COMMANDS.includes('pi') && demo.demoPath(bin, [piDir, gitDir].join(delimiter), options) === [bin, gitDir].join(delimiter));
  check('M7 si pi resuelve a una de verdad no arranca', /found pi in/.test(rejection([piDir, bin, gitDir].join(delimiter))), rejection([piDir, bin, gitDir].join(delimiter)));

  const base = {
    [win ? 'Path' : 'PATH']: original, PATHEXT: pathext, HOME: 'real', USERPROFILE: 'real', CODEX_HOME: 'real-codex',
    CLAUDE_CODE_CHILD_SESSION: '1', OPENCODE_DB: 'db', CODEX_SQLITE_HOME: 'sq', OTRA: 'se queda',
    PI_CODING_AGENT_DIR: 'real-pi', PI_CODING_AGENT_SESSION_DIR: 'real-pi-sesiones',
  };
  const demoHome = path.join(m7, 'home');
  const env = demo.demoEnvironment(base, { home: demoHome, bin, mainCwd: 'W:\\Proyectos\\x' });
  const pathKeys = Object.keys(env).filter((key) => key.toUpperCase() === 'PATH');
  check('M7 entorno: un solo PATH, el filtrado', same(pathKeys, ['PATH']) && env['PATH'] === filtered, show(pathKeys));
  check('M7 entorno: home, configuracion y CODEX_HOME de la demo',
    env['HOME'] === demoHome && env['USERPROFILE'] === demoHome && env['CODEX_HOME'] === path.join(demoHome, '.codex') &&
    env['APPDATA'] === path.join(demoHome, 'AppData', 'Roaming') && env['LOCALAPPDATA'] === path.join(demoHome, 'AppData', 'Local') &&
    env['XDG_CONFIG_HOME'] === path.join(demoHome, '.config') && env['XDG_DATA_HOME'] === path.join(demoHome, '.local', 'share') &&
    env['AGENT_WORKBENCH_CWD'] === 'W:\\Proyectos\\x', show(env));
  check('M7 entorno: sin el marcador ni las bases de otras CLIs, y lo demas intacto',
    !('CLAUDE_CODE_CHILD_SESSION' in env) && !('OPENCODE_DB' in env) && !('CODEX_SQLITE_HOME' in env) && env['OTRA'] === 'se queda');
  check('M7 entorno: sin las carpetas de Pi del usuario, que apuntarian a su historial de verdad',
    !('PI_CODING_AGENT_DIR' in env) && !('PI_CODING_AGENT_SESSION_DIR' in env));

  const startup = ['  URL          http://127.0.0.1:1/?token=x', ...startupAgentLines([
    { id: 'claude-code', label: 'Claude Code', version: '2.1.263', resolvedPath: bin, missingMessage: null },
    { id: 'codex', label: 'Codex', version: 'codex-cli 0.154.0', resolvedPath: nodeDir, missingMessage: null },
  ])].join('\n');
  check('M7 la demo lee la linea de disponibles que imprime el servidor', same(demo.availableAgentsFromStartup(startup), ['claude-code', 'codex']));
  check('M7 sin la linea todavia: null', demo.availableAgentsFromStartup('  URL          http://127.0.0.1:1/') === null);
  check('M7 ninguna: lista vacia', same(demo.availableAgentsFromStartup('  Available CLIs  none\n'), []));
  // Cinco desde el hito 43, que sumo a Pi.
  const four = ['claude-code', 'codex', 'opencode', 'antigravity', 'pi'];
  check('M7 las capturas solo con las cinco simuladas, en cualquier orden',
    same(demo.SIMULATED_AGENT_IDS, four) &&
    !throwsOn(() => demo.assertOnlySimulatedAgents(four)) &&
    !throwsOn(() => demo.assertOnlySimulatedAgents([...four].reverse())) &&
    throwsOn(() => demo.assertOnlySimulatedAgents(['claude-code'])) &&
    throwsOn(() => demo.assertOnlySimulatedAgents(['claude-code', 'codex', 'opencode'])) &&
    throwsOn(() => demo.assertOnlySimulatedAgents(['claude-code', 'codex', 'opencode', 'antigravity'])) &&
    throwsOn(() => demo.assertOnlySimulatedAgents([...four, 'codex'])) &&
    throwsOn(() => demo.assertOnlySimulatedAgents([...four, 'otra'])) && throwsOn(() => demo.assertOnlySimulatedAgents([])));

  const { createRequire } = await import('node:module');
  const { fileURLToPath } = await import('node:url');
  const serverPackage = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
  let tsxCli = null;
  try {
    tsxCli = createRequire(serverPackage).resolve('tsx/cli');
  } catch {
    tsxCli = null;
  }
  check('M7 la demo encuentra el CLI de tsx desde el paquete del servidor', tsxCli !== null && /tsx/.test(tsxCli), String(tsxCli));
}

// ---------------------------------------------------------------------------
// W. La web con dos CLIs (paso 6): boton partido, menu, insignias, la vista
// que espera su sesion y la llamada abierta (A1). Todo lo que decide la web
// vive en modulos sin JSX, y eso es lo que se prueba.
// ---------------------------------------------------------------------------

const webUi = await import('../../web/src/agent-ui.ts');
const { CODEX_CAPABILITIES } = await import('../src/agents/codex/index.ts');
const agentInfo = (id, label, available, extra = {}) => ({
  id, label, command: id, available, version: available ? `${label} 1.0` : null, installUrl: 'https://example.com',
  missingMessage: available ? null : 'falta', capabilities: shared.NO_CAPABILITIES, environmentNotice: null, ...extra,
});
const bothAgents = [agentInfo('claude-code', 'Claude Code', true), agentInfo('codex', 'Codex', true)];
const onlyClaudeAgents = [agentInfo('claude-code', 'Claude Code', true), agentInfo('codex', 'Codex', false)];
const noAgents = [agentInfo('claude-code', 'Claude Code', false), agentInfo('codex', 'Codex', false)];
const tab = (agent, cwd, kind = 'agent') => ({ kind, agent, cwd });

// W1. Las tandas de herramientas conocen los nombres de Codex, sin tocar los de Claude Code.
{
  const { TOOL_CATEGORIES, toolCategory, toolRunSummary } = await import('../../web/src/tool-categories.ts');
  const before = {
    shell: ['Bash', 'PowerShell', 'BashOutput', 'KillShell'], read: ['Read', 'NotebookRead'], find: ['Glob', 'Grep', 'LS'],
    edit: ['Edit', 'Write', 'NotebookEdit', 'MultiEdit'], web: ['WebSearch', 'WebFetch', 'ToolSearch'], agent: ['Task', 'Agent'],
    todo: ['TodoWrite'],
  };
  const codexNames = ['shell_command', 'apply_patch', 'update_plan'];
  // Los de OpenCode (hito 26) se prueban en check-opencode-db.mjs, caso 14.
  const openCodeNames = ['bash', 'read', 'grep', 'glob', 'list', 'edit', 'write', 'webfetch', 'websearch', 'codesearch', 'task', 'todowrite', 'todoread'];
  const kept = Object.fromEntries(TOOL_CATEGORIES.map((entry) => [
    entry.key, entry.names.filter((name) => !codexNames.includes(name) && !openCodeNames.includes(name)),
  ]));
  check('W1 las categorias de Claude Code siguen exactamente iguales', same(kept, before), show(kept));
  check('W1 shell_command es un comando de consola',
    toolCategory('shell_command').key === 'shell' && toolRunSummary('shell', 3, 'shell_command') === '3 comandos de consola');
  check('W1 apply_patch es una edicion y update_plan una lista de tareas',
    toolCategory('apply_patch').key === 'edit' && toolCategory('update_plan').key === 'todo');
  check('W1 un nombre desconocido se agrupa por nombre y sin etiqueta',
    same(toolCategory('mcp__x__y'), { key: 'name:mcp__x__y', known: false }) &&
    toolRunSummary('name:mcp__x__y', 2, 'mcp__x__y') === '2 llamadas a mcp__x__y');
}

// W2. La CLI del ultimo trabajo en un proyecto: la regla de Alt+T.
{
  const tabs = [tab('claude-code', 'D:\\Mi App'), tab(null, 'D:\\Mi App', 'shell'), tab('codex', 'd:/mi app/'), tab('claude-code', 'D:\\otra')];
  check('W2 win32: la ultima pestana de agente del proyecto, con el cwd normalizado', webUi.lastAgentFor(tabs, 'D:\\Mi App', 'win32') === 'codex');
  check('W2 las consolas no cuentan, aunque traigan CLI', webUi.lastAgentFor([tab('codex', 'D:\\x'), tab(null, 'D:\\x', 'shell')], 'D:\\x', 'win32') === 'codex' &&
    webUi.lastAgentFor([tab('codex', 'D:\\x'), tab('claude-code', 'D:\\x', 'shell')], 'D:\\x', 'win32') === 'codex' &&
    webUi.lastAgentFor([tab(null, 'D:\\x', 'shell')], 'D:\\x', 'win32') === null);
  check('W2 linux: las mayusculas separan proyectos', webUi.lastAgentFor([tab('codex', '/Home/u')], '/home/u', 'linux') === null &&
    webUi.lastAgentFor([tab('codex', '/home/u/')], '/home/u', 'linux') === 'codex');
  check('W2 sin pestanas del proyecto: null', webUi.lastAgentFor(tabs, 'D:\\nada', 'win32') === null);
}

// W3. Con que CLI abre el + directo.
{
  const tabs = [tab('codex', 'D:\\Mi App')];
  check('W3 barra: la del ultimo trabajo en el proyecto', webUi.tabBarAgent(tabs, 'd:\\mi app', 'win32', bothAgents, 'claude-code') === 'codex');
  check('W3 barra: sin pestanas ahi, la de por defecto', webUi.tabBarAgent(tabs, 'D:\\otra', 'win32', bothAgents, 'claude-code') === 'claude-code');
  check('W3 barra: si la del proyecto ya no esta instalada, la de por defecto',
    webUi.tabBarAgent(tabs, 'D:\\Mi App', 'win32', onlyClaudeAgents, 'claude-code') === 'claude-code');
  check('W3 sin candidata instalada: la primera instalada', webUi.firstAvailableAgent([null, 'codex'], onlyClaudeAgents) === 'claude-code' &&
    webUi.firstAvailableAgent(['codex'], noAgents) === null);

  const project = { cwd: 'D:\\Mi App', sessions: [{ agent: 'claude-code', updatedAt: 1 }, { agent: 'codex', updatedAt: 5 }, { agent: 'claude-code', updatedAt: 3 }] };
  check('W3 proyecto sin pestanas: la CLI de la sesion mas reciente', webUi.projectAgent([], project, 'win32', bothAgents, 'claude-code') === 'codex');
  check('W3 proyecto con pestana: gana la pestana', webUi.projectAgent([tab('claude-code', 'D:\\Mi App')], project, 'win32', bothAgents, 'codex') === 'claude-code');
  check('W3 proyecto sin pestanas ni sesiones: la de por defecto',
    webUi.projectAgent([], { cwd: 'D:\\Mi App', sessions: [] }, 'win32', bothAgents, 'claude-code') === 'claude-code');
  check('W3 sin sesiones no hay CLI de la mas reciente', webUi.latestSessionAgent([]) === null);
}

// W4. El menu: que ofrece, donde arranca, como se mueve y donde se dibuja.
{
  const mixed = [agentInfo('claude-code', 'Claude Code', false), agentInfo('codex', 'Codex', true)];
  check('W4 el menu ofrece solo las instaladas, en orden', same(webUi.menuAgents(bothAgents).map((a) => a.id), ['claude-code', 'codex']) &&
    same(webUi.menuAgents(mixed).map((a) => a.id), ['codex']));
  check('W4 arranca en la preelegida, o en la primera', webUi.menuStartIndex(bothAgents, 'codex') === 1 &&
    webUi.menuStartIndex(bothAgents, null) === 0 && webUi.menuStartIndex(mixed, 'claude-code') === 0);
  check('W4 las flechas dan la vuelta', webUi.menuStep(0, -1, 2) === 1 && webUi.menuStep(1, 1, 2) === 0 && webUi.menuStep(0, 1, 2) === 1 &&
    webUi.menuStep(3, 1, 0) === 0);

  const viewport = { width: 1000, height: 800 };
  const menu = { width: 200, height: 80 };
  check('W4 debajo del boton y alineado a su izquierda', same(webUi.menuPlacement({ left: 100, top: 30, bottom: 56 }, menu, viewport), { left: 100, top: 58 }));
  check('W4 sin lugar abajo, arriba', same(webUi.menuPlacement({ left: 100, top: 760, bottom: 786 }, menu, viewport), { left: 100, top: 678 }));
  check('W4 por la derecha no se sale', webUi.menuPlacement({ left: 950, top: 30, bottom: 56 }, menu, viewport).left === 796);
  const tall = webUi.menuPlacement({ left: 10, top: 40, bottom: 60 }, { width: 200, height: 790 }, viewport);
  check('W4 sin lugar ni arriba ni abajo, lo mas abajo que entra', same(tall, { left: 10, top: 6 }), show(tall));
}

// W5. Insignias y filas de una CLI que no esta.
{
  check('W5 pestana: insignia solo si las pestanas la llevan, y con CLI', webUi.tabBadgeVisible(true, 'codex') && !webUi.tabBadgeVisible(false, 'codex') &&
    !webUi.tabBadgeVisible(true, null));
  // 15-12-2026: con todas las pestanas de la misma CLI, la insignia sobra aunque haya dos instaladas.
  const tabsOf = (...agents) => agents.map((agent) => ({ agent }));
  check('W5 pestanas: todas de la misma CLI, sin insignia aunque haya para elegir',
    !webUi.tabBadgesShown(true, tabsOf('claude-code', 'claude-code', 'claude-code')) && !webUi.tabBadgesShown(true, tabsOf('codex')));
  check('W5 pestanas: de dos CLIs, con insignia en todas', webUi.tabBadgesShown(true, tabsOf('claude-code', 'claude-code', 'codex')) &&
    webUi.tabBadgesShown(true, tabsOf('codex', 'claude-code')));
  check('W5 pestanas: una consola no cuenta como otra CLI, y sin pestanas no hay insignia',
    !webUi.tabBadgesShown(true, tabsOf(null, 'claude-code', null)) && !webUi.tabBadgesShown(true, tabsOf(null)) && !webUi.tabBadgesShown(true, []));
  check('W5 pestanas: con una sola CLI instalada, nunca', !webUi.tabBadgesShown(false, tabsOf('claude-code', 'codex')));
  const tabBarSource = await readFile(new URL('../../web/src/TabBar.tsx', import.meta.url), 'utf8');
  check('W5 la barra decide la insignia con las pestanas abiertas, no solo con las CLIs instaladas',
    /const badgesShown = tabBadgesShown\(offerAgentChoice, terminals\);/.test(tabBarSource) &&
      /tabBadgeVisible\(badgesShown, terminal\.agent\)/.test(tabBarSource) && !/tabBadgeVisible\(offerAgentChoice/.test(tabBarSource));
  check('W5 fila con dos instaladas: insignia y sin aviso', same(webUi.sessionAgentView('claude-code', bothAgents, true), { badge: true, unavailableTitle: null }));
  check('W5 fila de Codex con solo Claude Code: insignia y el aviso',
    same(webUi.sessionAgentView('codex', onlyClaudeAgents, false), { badge: true, unavailableTitle: 'La CLI Codex no está instalada.' }),
    show(webUi.sessionAgentView('codex', onlyClaudeAgents, false)));
  check('W5 fila de Claude Code con solo Claude Code: como siempre',
    same(webUi.sessionAgentView('claude-code', onlyClaudeAgents, false), { badge: false, unavailableTitle: null }));
  check('W5 sin ninguna instalada ni hello: nada fila por fila',
    same(webUi.sessionAgentView('claude-code', noAgents, false), { badge: false, unavailableTitle: null }) &&
    same(webUi.sessionAgentView('codex', [], false), { badge: false, unavailableTitle: null }));
}

// W6. La espera de la sesion y la llamada abierta, del lado de la web.
{
  const fixed = { ...shared.NO_CAPABILITIES, sessionIdAtLaunch: true, statusSource: true };
  check('W6 Codex sin sesion todavia: descubriendo', webUi.discoveringSession('codex', '', CODEX_CAPABILITIES));
  check('W6 con sesion, o con una CLI que fija el id, o sin CLI: no',
    !webUi.discoveringSession('codex', '019e0000-0000-7000-8000-000000000001', CODEX_CAPABILITIES) &&
    !webUi.discoveringSession('claude-code', '', fixed) && !webUi.discoveringSession(null, '', CODEX_CAPABILITIES));
  const notice = webUi.openToolCallNotice(CODEX_CAPABILITIES, true, 'Codex', true);
  check('W6 llamada abierta en una CLI sin estado: el motivo, con su nombre',
    notice === 'Codex tiene una herramienta sin resultado: puede estar pidiendo una aprobación. Contéstala en la solapa CLI.', String(notice));
  check('W6 sin llamada, sin proceso o con una CLI que publica su estado: nada',
    webUi.openToolCallNotice(CODEX_CAPABILITIES, false, 'Codex', true) === null &&
    webUi.openToolCallNotice(CODEX_CAPABILITIES, true, 'Codex', false) === null &&
    webUi.openToolCallNotice(fixed, true, 'Claude Code', true) === null);
}

// W7. La llamada abierta viaja del servidor: protocolo y hub.
{
  const { parseServerMessage, EMPTY_CONTEXT_USAGE } = shared;
  check('W7 conversation.toolCall se lee', same(parseServerMessage(JSON.stringify({ type: 'conversation.toolCall', terminalId: 't', open: true })),
    { type: 'conversation.toolCall', terminalId: 't', open: true }));
  check('W7 sin open, o no booleano: null',
    parseServerMessage(JSON.stringify({ type: 'conversation.toolCall', terminalId: 't' })) === null &&
    parseServerMessage(JSON.stringify({ type: 'conversation.toolCall', terminalId: 't', open: 'si' })) === null);
  const reset = (extra) => parseServerMessage(JSON.stringify({
    type: 'conversation.reset', terminalId: 't', sessionId: 's', state: 'live', events: [], hasMore: false,
    usage: EMPTY_CONTEXT_USAGE, permissionMode: null, defaults: {}, waitingFor: null, ...extra,
  }));
  check('W7 un reset sin el campo (servidor anterior) no bloquea', reset({})?.openToolCall === false);
  check('W7 un reset con la llamada abierta la trae', reset({ openToolCall: true })?.openToolCall === true);

  const { EventEmitter } = await import('node:events');
  const { ConversationHub } = await import('../src/conversation-hub.ts');
  const openCalls = [];
  // Llamadas ya escritas en el "archivo" que ninguna lectura vio todavia.
  const unread = [];
  // Cuantas veces se pregunto: el hub pregunta despues de cada lectura, asi que
  // es la condicion para saber que una lectura ya termino.
  let asked = 0;
  const makeFollower = () => ({
    label: 'rollout', start: async () => undefined,
    poll: async () => {
      openCalls.push(...unread.splice(0));
      return { reset: false, added: [], turns: [], plans: [], parts: [] };
    },
    getState: () => 'live', getUsage: () => ({ ...EMPTY_CONTEXT_USAGE }), getPermissionMode: () => null,
    getTail: () => ({ events: [], hasMore: false }), getPageBefore: () => ({ events: [], hasMore: false }),
    getPlanFiles: () => [], readImage: async () => null, noticeChange: () => true,
    hasOpenToolCall: (launchedAt) => {
      asked += 1;
      return openCalls.some((at) => at >= launchedAt);
    },
  });
  const adapterWith = (id, statusSource) => ({
    id, capabilities: { ...CODEX_CAPABILITIES, statusSource },
    status: statusSource ? { subscribe: () => () => undefined } : null,
    history: { follow: () => makeFollower(), plans: null },
  });
  const adapters = { codex: adapterWith('codex', false), 'con-estado': adapterWith('con-estado', true) };
  const registry = new EventEmitter();
  const descriptors = new Map([
    ['tx', { terminalId: 'tx', kind: 'agent', agent: 'codex', cwd: CWD, sessionId: 's1', label: '', resumed: false, createdAt: 0, alive: true, exitCode: null, sleeping: false }],
    ['ty', { terminalId: 'ty', kind: 'agent', agent: 'con-estado', cwd: CWD, sessionId: 's2', label: '', resumed: false, createdAt: 0, alive: true, exitCode: null, sleeping: false }],
  ]);
  const launched = new Map([['tx', 100], ['ty', 100]]);
  registry.get = (terminalId) => descriptors.get(terminalId) ?? null;
  registry.launchedAtOf = (terminalId) => launched.get(terminalId) ?? null;
  const hub = new ConversationHub(registry, { get: (id) => (adapters[id] === undefined ? null : { adapter: adapters[id], location: null }) });
  const toolCalls = [];
  hub.on('toolCall', (terminalId, open) => toolCalls.push([terminalId, open]));

  const first = await hub.subscribe('tx');
  check('W7 sin llamadas: el snapshot no bloquea y no se avisa nada', first?.openToolCall === false && toolCalls.length === 0, show(toolCalls));

  openCalls.push(150);
  hub.onHistoryChanged('codex', 'rollout');
  check('W7 aparece una llamada de este proceso: se avisa una vez', await waitFor(() => toolCalls.length === 1) && same(toolCalls, [['tx', true]]) &&
    hub.isToolCallOpen('tx') && hub.getSnapshot('tx')?.openToolCall === true, show(toolCalls));
  const askedBefore = asked;
  hub.onHistoryChanged('codex', 'rollout');
  check('W7 otra lectura con lo mismo no repite el aviso', await waitFor(() => asked > askedBefore) && toolCalls.length === 1, show(toolCalls));

  launched.set('tx', 200);
  registry.emit('changed');
  check('W7 la pty se relanzo: la llamada vieja quedo huerfana y se avisa que no bloquea',
    same(toolCalls, [['tx', true], ['tx', false]]) && !hub.isToolCallOpen('tx'), show(toolCalls));
  launched.set('tx', 120);
  registry.emit('changed');
  launched.delete('tx');
  registry.emit('changed');
  check('W7 sin pty viva no bloquea', same(toolCalls.slice(2), [['tx', true], ['tx', false]]), show(toolCalls));

  launched.set('tx', 100);
  const late = await hub.subscribe('tx');
  check('W7 al suscribirse con la llamada ya abierta, el snapshot la trae', late?.openToolCall === true, show(late));

  const withStatus = await hub.subscribe('ty');
  registry.emit('changed');
  check('W7 una CLI que publica su estado nunca bloquea por esto', withStatus?.openToolCall === false && !hub.isToolCallOpen('ty') &&
    toolCalls.every(([terminalId]) => terminalId !== 'ty'), show(toolCalls));
  check('W7 una pestana que nadie sigue: false', hub.isToolCallOpen('nadie') === false);

  // A1 antes de cada pieza: la llamada ya esta escrita y el watcher todavia no aviso.
  launched.set('tx', 1_000);
  registry.emit('changed');
  const beforeCheck = toolCalls.length;
  unread.push(1_500);
  check('W7 sin lectura, la llamada recien escrita no se ve', hub.hasOpenToolCall('tx', 1_000) === false);
  check('W7 checkOpenToolCall lee antes de contestar: true', (await hub.checkOpenToolCall('tx', 1_000)) === true);
  check('W7 y lo que leyo le llega al cliente como con el watcher',
    same(toolCalls.slice(beforeCheck), [['tx', true]]) && hub.isToolCallOpen('tx'), show(toolCalls.slice(beforeCheck)));
  check('W7 checkOpenToolCall de una pestana que nadie sigue: false', (await hub.checkOpenToolCall('nadie', 0)) === false);

  // Antes de la lectura inicial no se lee con aviso: duplicaria lo que trae el snapshot.
  let releaseStart;
  const startGate = new Promise((resolve) => { releaseStart = resolve; });
  let slowPolls = 0;
  adapters.lento = {
    ...adapterWith('lento', false),
    history: {
      plans: null,
      follow: () => ({
        ...makeFollower(),
        start: () => startGate,
        poll: async () => { slowPolls += 1; return { reset: false, added: [], turns: [], plans: [], parts: [] }; },
      }),
    },
  };
  descriptors.set('tz', { ...descriptors.get('tx'), terminalId: 'tz', agent: 'lento', sessionId: 's3' });
  launched.set('tz', 5_000);
  const subscribing = hub.subscribe('tz');
  await new Promise((resolve) => setImmediate(resolve));
  const early = await hub.checkOpenToolCall('tz', 5_000);
  check('W7 checkOpenToolCall mientras arranca el seguidor: no lee', early === false && slowPolls === 0, `${early} ${slowPolls}`);
  releaseStart();
  await subscribing;
  check('W7 y la lectura inicial es la unica', slowPolls === 1, String(slowPolls));
  hub.disposeAll();
}

// W8. La cabecera con dos CLIs no repite el nombre que ya trae la version.
{
  const { summarizeAgents } = await import('../../web/src/agent-summary.ts');
  const two = summarizeAgents([
    agentInfo('claude-code', 'Claude Code', true, { version: '2.1.270 (Claude Code)' }),
    agentInfo('codex', 'Codex', true, { version: 'codex-cli 0.154.0' }),
  ], true);
  check('W8 las versiones que ya nombran su CLI van solas', two.cliVersion === '2.1.270 (Claude Code) · codex-cli 0.154.0', String(two.cliVersion));
  const bare = summarizeAgents([
    agentInfo('claude-code', 'Claude Code', true, { version: '2.1.263' }),
    agentInfo('codex', 'Codex', true, { version: null }),
  ], true);
  check('W8 las que no lo nombran llevan la etiqueta delante', bare.cliVersion === 'Claude Code 2.1.263 · Codex ?', String(bare.cliVersion));
  const alone = summarizeAgents(onlyClaudeAgents.map((a) => (a.available ? { ...a, version: '2.1.270 (Claude Code)' } : a)), true);
  check('W8 con una sola, la version tal cual, como siempre', alone.cliVersion === '2.1.270 (Claude Code)', String(alone.cliVersion));
}

// R52. Hito 52 (§10.18): la pantalla lista para un mensaje programado, y el turno abierto.
{
  const { codexEmptyComposerScreen, codexPermissionComposerScreen, codexReadyScreen } = await import('../src/agents/codex/ready-screen.ts');
  const { codexScreenStatus } = await import('../src/agents/codex/screen-status.ts');
  // Pantallas medidas con la 0.164 (medir-52.mjs), sin el banner de arriba.
  const ready = [
    '  >_ OpenAI Codex (v0.164.0)',
    '     D:\\proyecto',
    '',
    '› Ask Codex to do anything',
    '',
    '  ? for shortcuts',
  ];
  const resumed = [
    '     loading',
    '  Resuming session…',
    '     D:\\proyecto',
    '› Mensaje de prueba: no hagas nada.',
    '• UNO',
    '  Worked for 4s • 21:12',
    '',
    '› Ask Codex to do anything',
    '',
    '  ← for agents · ? for shortcuts',
  ];
  const working = [
    '› Mensaje de prueba: no hagas nada.',
    '',
    '◦ Working (1s • esc to interrupt)',
    '',
    '› Ask Codex to do anything',
    '',
    '  ← for agents · ? for shortcuts                 ⚠ 1 warning · f2 to view',
  ];
  const coldTyped = [
    '› Mensaje de prueba: no hagas nada.',
    '  Responde solo con la palabra UNO.',
    '  Waiting for startup  · esc cancel',
  ];
  const menu = [
    '  Approaching rate limits. Switch to gpt-6-luna for lower credit usage?',
    '› 1. Switch to gpt-6-luna',
    '  2. Keep current model',
    '  Press enter to confirm or esc to go back',
  ];
  check('R52 la caja vacia con su pie: lista', codexReadyScreen(ready) === true);
  check('R52 el selector de permisos requiere el placeholder de compositor vacio', codexEmptyComposerScreen(ready) === true);
  check('R52 un borrador en el compositor no se acepta para comandos de permisos', codexEmptyComposerScreen(ready.map((line) => line.replace('Ask Codex to do anything', '/permissions'))) === false);
  check('R52 reanudada, con turnos arriba: lista', codexReadyScreen(resumed) === true);
  check('R52 trabajando (la caja se ve igual): no', codexReadyScreen(working) === false);
  check('permisos: la caja vacia acepta el comando mientras trabaja', codexPermissionComposerScreen(working) === true);
  check('permisos: no reemplaza un borrador', codexPermissionComposerScreen(working.map((line) => line.replace('Ask Codex to do anything', 'draft'))) === false);
  check('permisos: no escribe en un menu', codexPermissionComposerScreen(menu) === false);
  const permissionTyped = [
    '\u203a /permissions :workspace --approval-policy=on-request --reviewer=user',
    '',
    ' GPT-6.1-Sol high \u00b7 D:\\proyecto \u00b7 Permite cambiar permisos',
    ' 1 warning \u00b7 f2 to view',
  ];
  check('permisos: con el pie de modelo que reemplaza los atajos se ve libre, y el Enter sale', codexScreenStatus(permissionTyped).activity === 'idle');
  check('permisos: el comando pegado no se confunde con una caja vacia', codexPermissionComposerScreen(permissionTyped) === false);
  check('permisos: con un menu abierto no', codexScreenStatus(menu).activity === 'waiting');
  check('R52 lo escrito esperando el arranque del daemon: no', codexReadyScreen(coldTyped) === false);
  check('R52 un menu en lugar de la caja: no', codexReadyScreen(menu) === false);
  check('R52 pantalla vacia: no', codexReadyScreen([]) === false && codexReadyScreen(['', '']) === false);

  // El turno abierto: desde task_started hasta task_complete o turn_aborted, del proceso de ahora.
  const id = cid(52);
  const open = await sinkRead(sessionMeta({ id }) + taskStarted(BASE) + userPair(BASE + 1, 'uno'), id);
  check('R52 task_started sin cerrar: turno abierto', open.sink.hasOpenTurn(BASE - 1000) === true);
  check('R52 de un proceso anterior (lanzado despues del turno): no cuenta', open.sink.hasOpenTurn(BASE + 5000) === false);
  const closed = await sinkRead(sessionMeta({ id }) + taskStarted(BASE) + userPair(BASE + 1, 'uno') + assistant(BASE + 3, 'a') + turnEnd(BASE + 4, 'task_complete', 1500), id);
  check('R52 cerrado con task_complete: no', closed.sink.hasOpenTurn(BASE - 1000) === false);
  const aborted = await sinkRead(sessionMeta({ id }) + taskStarted(BASE) + userPair(BASE + 1, 'uno') + turnEnd(BASE + 4, 'turn_aborted', 10), id);
  check('R52 cortado (turn_aborted): no', aborted.sink.hasOpenTurn(BASE - 1000) === false);
  const twice = await sinkRead(
    sessionMeta({ id }) + taskStarted(BASE) + turnEnd(BASE + 4, 'task_complete', 10) + taskStarted(BASE + 10) + userPair(BASE + 11, 'dos'),
    id,
  );
  check('R52 el segundo turno abierto despues de uno cerrado: si', twice.sink.hasOpenTurn(BASE - 1000) === true);
}

// R63. Hito 63 (§10.25): lo que Codex 0.172 abre al arrancar, sobre la caja o en su lugar.
{
  const { codexReadyScreen } = await import('../src/agents/codex/ready-screen.ts');
  const { codexScreenStatus } = await import('../src/agents/codex/screen-status.ts');
  const { CODEX_INPUT, CODEX_CAPABILITIES } = await import('../src/agents/codex/index.ts');
  const { screenShowsDialog } = await import('../src/pty-input.ts');
  // Medidas con la 0.172 (medir-63.mjs).
  const {
    CODEX_READY: ready,
    CODEX_UPDATE_MENU: update,
    CODEX_TRUST_DIALOG: trust,
    CODEX_SANDBOX_MENU: sandbox,
    CODEX_READY_AFTER_UPDATE: afterUpdate,
  } = await import('./fixtures/first-message-screens.mjs');
  check('R63 la caja vacia de la 0.172, con "loading" arriba: lista y libre', codexReadyScreen(ready) === true && codexScreenStatus(ready).activity === 'idle');
  check('R63 el aviso de version nueva no es la caja lista', codexReadyScreen(update) === false);
  check('R63 y la guarda de cada pieza no lo toma por libre', codexScreenStatus(update).activity !== 'idle');
  check('R63 la confianza en la carpeta no es la caja lista, aunque la caja asome abajo', codexReadyScreen(trust) === false);
  check('R63 y la guarda del arranque la reconoce', CODEX_INPUT.startupDialog !== undefined && screenShowsDialog(trust, CODEX_INPUT.startupDialog));
  check('R63 el menu de su sandbox no es la caja lista', codexReadyScreen(sandbox) === false && codexScreenStatus(sandbox).activity !== 'idle');
  check('R63 la caja con el recuadro de version nueva encima: lista', codexReadyScreen(afterUpdate) === true && codexScreenStatus(afterUpdate).activity === 'idle');
  check('R63 Codex declara mandar el primer mensaje sin readySignal', CODEX_CAPABILITIES.firstMessageSend === true && CODEX_CAPABILITIES.readySignal === false);
}

await rm(root, { recursive: true, force: true });
console.log(failures === 0 ? '\nTODO OK' : `\n${failures} FALLO(S)`);
process.exit(failures === 0 ? 0 : 1);
