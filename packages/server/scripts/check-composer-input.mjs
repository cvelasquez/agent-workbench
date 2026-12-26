/**
 * Chequeo del camino que va del cuadro de escritura a la pty.
 *
 *   npx tsx scripts/check-composer-input.mjs [carpeta-temporal]
 *
 * Cubre las dos cosas del Hito 8 que fallan en silencio, las dos verificadas
 * antes contra la CLI real:
 *
 *  - **El armado del pegado.** Un `\r` que se cuele dentro de los delimitadores
 *    envia el mensaje partido en pedazos, uno por linea; un `ESC[201~` en el
 *    texto del usuario cierra el pegado a mitad y convierte el resto de su
 *    propio texto en teclas. Las dos cosas se ven como "la CLI hizo algo raro",
 *    nunca como un error.
 *  - **Que se acepta como imagen.** Es el unico sitio del servidor que escribe
 *    archivos con datos del cliente. Si se le cree al `mediaType` en vez de
 *    mirar los bytes, cualquier cosa aterriza en disco con nombre de imagen.
 *
 * Y desde el hito 33, dos mas:
 *
 *  - **Los archivos adjuntos** (§6.21). No tienen firma que comprobar, asi que
 *    lo que se cuida es el nombre: que una pista hostil no salga de la carpeta
 *    de la pestana, que un ejecutable no se guarde, y que la linea del mensaje
 *    nombre el archivo como lo lee cada CLI.
 *  - **El tamano de letra del hilo** (§6.22): el ciclo de tres pasos y lo que
 *    se acepta de `localStorage`. La web no tiene tests; se importa de aca.
 *
 * Y desde las mejoras de la 0.4.0: la ruta que el arbol de archivos pone en el
 * cuadro (§6.4), y la cookie donde van las preferencias de la ventana para que
 * sobrevivan a que la app arranque en otro puerto.
 *
 * Y desde las mejoras del hilo: que tecla pega en una consola del pie (§5.2).
 * Una de mas le quita una tecla a la consola; la del agente no la tiene nunca.
 *
 * Y desde el hito 67, **la cita de un mensaje del agente** (§6.42): como se arma
 * el mensaje, que se lee de vuelta, que un comando vaya solo y que Claude Code
 * reciba la respuesta y la cita en dos pegados. Si la cita no se reconoce al
 * volver, el hilo muestra la marca en ingles y el cuadro la duplica; si va
 * pegada a un comando, es su argumento.
 *
 * Y con el, **lo que la consola de Windows le entrega a cada CLI** (§10.11): los
 * simbolos que Codex y Antigravity perdian van como teclas. Se comprueba leyendo
 * las secuencias como la consola y esas CLIs: un caracter que falta, repetido o
 * partido no da ningun error, se ve recien en el mensaje que ya llego mal.
 *
 * Trabaja sobre una carpeta temporal propia.
 */

import { mkdir, readdir, readFile, rm, writeFile, utimes } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import {
  buildModeKeys,
  buildAnswerKeys,
  buildSubmission,
  fileReference,
  sanitizeForPaste,
} from '../src/pty-input.ts';
import { MAX_FILE_BYTES, PasteFileError, PasteImageError, PasteStore } from '../src/paste-store.ts';
import {
  attachmentLine,
  attachmentReference,
  safeFileName,
  textWithAttachments,
} from '../src/attachments.ts';
import { buildSubmissionWrites } from '../src/pty-input.ts';
import { toTitle } from '../src/agents/session-title.ts';
import {
  MAX_REPLY_QUOTE_CHARS,
  REPLY_QUOTE_GAP,
  REPLY_QUOTE_LINE,
  clipReplyQuote,
  detachReplyQuote,
  parseClientMessage,
  splitReplies,
  withReplyQuote,
  withoutReplyQuotes,
} from '@agent-workbench/shared';
import {
  composeSubmission,
  findQuotedEvent,
  isCommandText,
  quotableText,
  quotePreview,
  quoteToUse,
} from '../../web/src/reply-quote.ts';
import {
  DEFAULT_NOTES_FONT_SIZE,
  DEFAULT_THREAD_FONT_SIZE,
  NOTES_FONT_STORAGE_KEY,
  THREAD_FONT_STORAGE_KEY,
  nextThreadFontSize,
  parseThreadFontSize,
  threadFontTitle,
} from '../../web/src/thread-font.ts';
import {
  assembleMessage,
  insertPasteReference,
  insertPathAtCursor,
  nextPasteNumber,
  pasteEndLine,
  pasteReference,
  pasteStartLine,
  pastedChipLabel,
  pastedLineCount,
  referencedPasteNumbers,
  removePasteReferences,
  splitPastedBlocks,
} from '../../web/src/composer-paste.ts';
import { setLocale } from '../../web/src/i18n/index.ts';
import {
  REPO_URL,
  STAR_OPENED_STORAGE_KEY,
  SUPPORT_NOTICE_STORAGE_KEY,
  SUPPORT_URL,
  parseStoredStarOpened,
  parseStoredSupportNotice,
  shouldShowSupportNotice,
} from '../../web/src/support.ts';
import {
  PREFS_COOKIE,
  encodePrefsCookie,
  prefsCookieLine,
  readPrefsCookie,
} from '../../web/src/prefs-cookie.ts';
import { DEVICE_COOKIE, TOKEN_COOKIE } from '../src/security.ts';
import { isConsolePasteKey, isWindowsClient } from '../../web/src/console-paste.ts';
import {
  noteImagesForComposer,
  noteImagesReady,
  noteTextInsertion,
  parseDataUrl,
} from '../../web/src/note-to-composer.ts';

// Los textos de la interfaz salen de `t()` (§6.23): este chequeo los compara
// con el español de siempre, así que lo fija antes de la primera comparación.
await setLocale('es');

const dir = process.argv[2] ?? path.join(process.cwd(), '.check-composer');
await rm(dir, { recursive: true, force: true });
await mkdir(dir, { recursive: true });

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures++;
};

// ---------------------------------------------------------------------------
// Saneado del texto
// ---------------------------------------------------------------------------

check(
  'los saltos de linea se conservan',
  sanitizeForPaste('una\ndos\ntres') === 'una\ndos\ntres',
);

check(
  'CRLF pasa a LF — un \\r suelto adentro del pegado enviaria',
  sanitizeForPaste('una\r\ndos\rtres') === 'una\ndos\ntres',
);

check(
  'el cierre de pegado del usuario se quita',
  sanitizeForPaste('inocente\x1b[201~ls -la') === 'inocentels -la',
);

check(
  'la apertura de pegado tambien',
  sanitizeForPaste('\x1b[200~hola') === 'hola',
);

check(
  'otras secuencias de escape se quitan',
  sanitizeForPaste('rojo \x1b[31m y \x07 campana') === 'rojo [31m y  campana',
);

check('el tabulador sobrevive', sanitizeForPaste('a\tb') === 'a\tb');

check(
  'los acentos y emojis no se tocan',
  sanitizeForPaste('ñandú 🎉 año') === 'ñandú 🎉 año',
);

// ---------------------------------------------------------------------------
// Armado del envio
// ---------------------------------------------------------------------------

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

const simple = buildSubmission('hola', []);
check(
  'el texto va dentro del pegado y el Enter fuera',
  simple === `${PASTE_START}hola${PASTE_END}\r`,
  JSON.stringify(simple),
);

const multi = buildSubmission('una\ndos', []);
check(
  'el multilinea no lleva ningun \\r adentro',
  multi.slice(0, -1).indexOf('\r') === -1 && multi.endsWith('\r'),
);

const withImage = buildSubmission('que ves?', [fileReference('C:\\tmp\\a b\\p.png')]);
check(
  'los adjuntos van primero y entrecomillados',
  withImage === `${PASTE_START}@"C:\\tmp\\a b\\p.png" que ves?${PASTE_END}\r`,
  JSON.stringify(withImage),
);

check(
  'una ruta con espacios va entre comillas — sin ellas la CLI corta en el espacio',
  fileReference('C:\\Users\\Jane Doe\\x.png') === '@"C:\\Users\\Jane Doe\\x.png"',
);

check('un cuadro vacio no manda nada', buildSubmission('   ', []) === null);
check('ni con saltos de linea sueltos', buildSubmission('\n\n', []) === null);

check(
  'solo una imagen, sin texto, si se manda',
  buildSubmission('', [fileReference('C:\\a.png')]) === `${PASTE_START}@"C:\\a.png"${PASTE_END}\r`,
);

check(
  'send:false deja el texto escrito y no envia',
  buildSubmission('hola', [], { send: false }) === `${PASTE_START}hola${PASTE_END}`,
);

// ---------------------------------------------------------------------------
// Imagenes: manda la firma, no el tipo declarado
// ---------------------------------------------------------------------------

const store = new PasteStore(path.join(dir, 'pasted'));

/** PNG minimo real: firma + IHDR + IEND. */
const PNG = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  Buffer.from('0000000d49484452', 'hex'),
  Buffer.alloc(20),
]);

const saved = await store.save('term-1', 'image/png', PNG.toString('base64'));
check('un png real se guarda', saved.path.endsWith('.png') && saved.bytes === PNG.length);

let rejected = null;
try {
  await store.save('term-1', 'image/png', Buffer.from('esto no es un png').toString('base64'));
} catch (error) {
  rejected = error;
}
check(
  'un texto disfrazado de png se rechaza',
  rejected instanceof PasteImageError,
  rejected === null ? 'no lanzo' : rejected.message,
);

rejected = null;
try {
  await store.save('term-1', 'application/x-msdownload', PNG.toString('base64'));
} catch (error) {
  rejected = error;
}
check('un tipo no admitido se rechaza', rejected instanceof PasteImageError);

// La extension sale de la firma: un JPEG anunciado como png se guarda .jpg.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
const asJpg = await store.save('term-1', 'image/png', JPEG.toString('base64'));
check(
  'la extension la decide el contenido, no lo que dijo el navegador',
  asJpg.path.endsWith('.jpg'),
  path.basename(asJpg.path),
);

// Un id de terminal con travesuras no puede escribir fuera de su carpeta.
const escaped = await store.save('../../fuera', 'image/png', PNG.toString('base64'));
check(
  'un id de terminal con .. no escapa de la carpeta de pegados',
  path.resolve(escaped.path).startsWith(path.resolve(path.join(dir, 'pasted'))),
  escaped.path,
);

// Borrado por pestana.
await store.clearTerminal('term-1');
const left = await readdir(path.join(dir, 'pasted'));
check('cerrar una pestana borra sus imagenes', !left.includes('term-1'), left.join(', '));

// Purga de lo viejo: una carpeta con fecha vieja se va, una de ahora se queda.
const stale = path.join(dir, 'pasted', 'vieja');
await mkdir(stale, { recursive: true });
await writeFile(path.join(stale, 'x.png'), PNG);
const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
await utimes(stale, old, old);
await store.save('reciente', 'image/png', PNG.toString('base64'));

await store.purgeStale();
const afterPurge = await readdir(path.join(dir, 'pasted'));
check('la purga borra lo de hace dos dias', !afterPurge.includes('vieja'));
check('y deja lo de ahora', afterPurge.includes('reciente'), afterPurge.join(', '));

// ---------------------------------------------------------------------------
// Modelo y esfuerzo: reconocer lo observado (hito 10)
// ---------------------------------------------------------------------------

const { modelOptionFor, modelCommand, effortCommand, MODEL_OPTIONS, modelOptionLabel, contextWindowFor } =
  await import('@agent-workbench/shared');

check(
  'claude-opus-5 -> Opus (200k)',
  modelOptionFor('claude-opus-5')?.value === 'opus',
  String(modelOptionFor('claude-opus-5')?.value),
);
check(
  'claude-opus-5[1m] -> Opus 1M — el sufijo manda sobre la familia',
  modelOptionFor('claude-opus-5[1m]')?.value === 'opus[1m]',
  String(modelOptionFor('claude-opus-5[1m]')?.value),
);
check(
  'un id con fecha se reconoce igual',
  modelOptionFor('claude-haiku-4-5-20251001')?.value === 'haiku',
  String(modelOptionFor('claude-haiku-4-5-20251001')?.value),
);
check('claude-sonnet-5 -> Sonnet', modelOptionFor('claude-sonnet-5')?.value === 'sonnet');
check('claude-fable-5-1[1m] -> Fable 1M', modelOptionFor('claude-fable-5-1[1m]')?.value === 'fable[1m]');
check(
  'un modelo desconocido no se fuerza a ninguna opcion',
  modelOptionFor('gpt-5.6-terra') === null,
);
check('sin modelo observado, no hay opcion', modelOptionFor(null) === null);
// La lista trae cada familia dos veces, una por ventana. Si las dos filas se
// leyeran igual, la lista pareceria traer el modelo repetido — que es
// exactamente la duda que provoco etiquetar la ventana en las dos.
const labels = MODEL_OPTIONS.map((option) => modelOptionLabel(option));
check(
  'ninguna opcion de la lista se lee igual que otra',
  new Set(labels).size === labels.length,
  labels.join(' | '),
);
check('la variante corta dice su ventana', labels.includes('Opus · 200k'), labels.join(' | '));
check('y la larga tambien', labels.includes('Opus · 1M'), labels.join(' | '));

// La ventana de la lista no puede contradecir a la que usa el medidor: son el
// mismo dato en dos pantallas, y verlas discrepar seria peor que no verlas.
for (const option of MODEL_OPTIONS) {
  if (!option.long) continue;
  check(
    `la ventana de ${option.value} coincide con la del medidor`,
    option.window === contextWindowFor(option.value),
    `${option.window} vs ${contextWindowFor(option.value)}`,
  );
}

check('los comandos se arman con su argumento', modelCommand('opus[1m]') === '/model opus[1m]');
check('y el de esfuerzo tambien', effortCommand('xhigh') === '/effort xhigh');

// ---------------------------------------------------------------------------
// Respuestas a una pregunta de eleccion
// ---------------------------------------------------------------------------
//
// Cada caso de aca es una secuencia que se probo contra la CLI 2.1.259,
// lanzandola en una pty y leyendo el `toolUseResult` que quedaba en el JSONL.
// Es lo unico del proyecto que escribe a ciegas en un TUI con estado: si estas
// reglas se desvian, no falla nada — se eligen otras opciones, o quedan
// numeros sueltos escritos en el prompt.

const unica = [{ multiSelect: false, optionCount: 3 }];
const dosPreguntas = [
  { multiSelect: false, optionCount: 3 },
  { multiSelect: false, optionCount: 2 },
];
const variasOpciones = [{ multiSelect: true, optionCount: 4 }];
const mixta = [
  { multiSelect: true, optionCount: 4 },
  { multiSelect: false, optionCount: 2 },
];

check(
  'una pregunta de opcion unica se responde con su numero, sin submit',
  buildAnswerKeys(unica, [[1]])?.join('') === '2',
  JSON.stringify(buildAnswerKeys(unica, [[1]])),
);

check(
  'dos preguntas: la CLI avanza sola, y al final va el submit',
  buildAnswerKeys(dosPreguntas, [[1], [0]])?.join('') === '211',
  JSON.stringify(buildAnswerKeys(dosPreguntas, [[1], [0]])),
);

// Desde el 26-12-2026, con Enter: el menu nuevo de Claude Code (2.1.351) no
// tiene resumen con una sola pregunta, Tab lleva a "Submit" y un `1` desmarcaba
// la primera opcion sin mandar nada. En el de antes, Enter elige "1. Submit
// answers" (medido con la 2.1.335).
check(
  'una sola de opcion multiple: marca, Tab para salir de la pregunta, y Enter',
  JSON.stringify(buildAnswerKeys(variasOpciones, [[0, 2]])) === JSON.stringify(['1', '3', '\t', '\r']),
  JSON.stringify(buildAnswerKeys(variasOpciones, [[0, 2]])),
);

check(
  'con dos preguntas hay resumen en los dos menus: el envio sigue siendo el 1',
  JSON.stringify(buildAnswerKeys([...unica, ...variasOpciones], [[1], [0, 2]])) === JSON.stringify(['2', '1', '3', '\t', '1']),
  JSON.stringify(buildAnswerKeys([...unica, ...variasOpciones], [[1], [0, 2]])),
);

check(
  'multiple y unica en la misma llamada',
  buildAnswerKeys(mixta, [[0, 2], [1]])?.join('') === '13	21',
  JSON.stringify(buildAnswerKeys(mixta, [[0, 2], [1]])),
);

check(
  'las pulsaciones viajan sueltas — juntas en un write el menu no responde',
  buildAnswerKeys(mixta, [[0, 2], [1]])?.length === 5,
  JSON.stringify(buildAnswerKeys(mixta, [[0, 2], [1]])),
);

// Lo que sigue no se manda a medias: una secuencia incompleta deja el menu a
// mitad de camino y el resto de las teclas escritas en el prompt.
check('una pregunta sin responder no manda nada', buildAnswerKeys(dosPreguntas, [[0], []]) === null);
check('un indice fuera de rango no manda nada', buildAnswerKeys(unica, [[3]]) === null);
check('un indice negativo tampoco', buildAnswerKeys(unica, [[-1]]) === null);
check(
  'dos opciones en una pregunta de opcion unica no mandan nada',
  buildAnswerKeys(unica, [[0, 1]]) === null,
);
check(
  'una opcion repetida no manda nada — el segundo numero la desmarcaria',
  buildAnswerKeys(variasOpciones, [[1, 1]]) === null,
);
check(
  'menos respuestas que preguntas no manda nada',
  buildAnswerKeys(dosPreguntas, [[0]]) === null,
);
check(
  'una opcion mas alla de la novena no se puede teclear',
  buildAnswerKeys([{ multiSelect: false, optionCount: 12 }], [[9]]) === null,
);

// ---------------------------------------------------------------------------
// Respuestas escritas y modo de permiso (hito 16)
// ---------------------------------------------------------------------------
//
// Las dos cosas escriben teclas en un TUI con estado, que es lo unico del
// proyecto que no se puede deshacer. Todo lo de aca sale de medir contra la
// CLI 2.1.260, lanzandola en una pty y leyendo el `toolUseResult` del JSONL.

// La opcion `Type something` es la que sigue a las reales: con tres opciones,
// la cuarta. Despues va el texto pegado y el Enter que lo confirma.
const libreUnica = buildAnswerKeys(unica, [{ kind: 'free', text: 'otra cosa' }]);
check(
  'una respuesta escrita elige la opcion que sigue a las reales',
  libreUnica?.[0] === '4',
  JSON.stringify(libreUnica),
);
check(
  'el texto viaja como pegado, no tecleado',
  libreUnica?.[1] === '\x1b[200~otra cosa\x1b[201~',
  JSON.stringify(libreUnica?.[1]),
);
check('y lo confirma un Enter', libreUnica?.[2] === '\r');
check(
  'con una sola pregunta de opcion unica, el Enter ya envia',
  libreUnica?.length === 3,
  JSON.stringify(libreUnica),
);

// Con dos preguntas hace falta el `1` de "Submit answers", escriba el usuario
// en la primera o en la segunda. Medido en las dos posiciones.
const librePrimera = buildAnswerKeys(dosPreguntas, [{ kind: 'free', text: 'mi idea' }, [0]]);
check(
  'escribir en la primera de dos deja la segunda y el envio',
  JSON.stringify(librePrimera) ===
    JSON.stringify(['4', '\x1b[200~mi idea\x1b[201~', '\r', '1', '1']),
  JSON.stringify(librePrimera),
);

const libreUltima = buildAnswerKeys(dosPreguntas, [[1], { kind: 'free', text: 'mi idea' }]);
check(
  'escribir en la ultima de dos tambien termina con el envio',
  JSON.stringify(libreUltima) ===
    JSON.stringify(['2', '3', '\x1b[200~mi idea\x1b[201~', '\r', '1']),
  JSON.stringify(libreUltima),
);

// En una de opcion multiple, con la 2.1.309, el numero de `Type something`
// solo marca su casilla: el texto se pierde y el Enter marca la opcion del
// cursor (§5.5.4). Sin secuencia medida no se manda nada.
const libreMultiple = buildAnswerKeys(variasOpciones, [{ kind: 'free', text: 'x' }]);
check(
  'en una de opcion multiple, la respuesta escrita no se manda',
  libreMultiple === null,
  JSON.stringify(libreMultiple),
);
check(
  'tampoco si la de opcion multiple va con otra',
  buildAnswerKeys(mixta, [{ kind: 'free', text: 'x' }, [1]]) === null,
);

// El texto entra a un pegado, asi que se sanea igual que un mensaje: un
// delimitador de pegado adentro cerraria el pegado y el resto del texto
// entraria al menu como teclas.
const libreSucia = buildAnswerKeys(unica, [{ kind: 'free', text: 'malo\x1b[201~1234' }]);
check(
  'un delimitador de pegado dentro del texto se quita',
  libreSucia?.[1] === '\x1b[200~malo1234\x1b[201~',
  JSON.stringify(libreSucia?.[1]),
);
check(
  'un texto que queda vacio no manda nada',
  buildAnswerKeys(unica, [{ kind: 'free', text: '   ' }]) === null,
);
check(
  'con nueve o mas opciones, la de escribir tampoco se puede teclear',
  buildAnswerKeys([{ multiSelect: false, optionCount: 9 }], [{ kind: 'free', text: 'x' }]) === null,
);

// El modo de permiso: `shift+tab` cicla, asi que llegar a uno es contar
// pulsaciones. Ciclo medido: auto -> default -> acceptEdits -> plan -> auto.
const SHIFT_TAB = '\x1b[Z';
check(
  'de auto a plan son tres shift+tab',
  JSON.stringify(buildModeKeys('auto', 'plan')) ===
    JSON.stringify([SHIFT_TAB, SHIFT_TAB, SHIFT_TAB]),
  JSON.stringify(buildModeKeys('auto', 'plan')),
);
check(
  'de plan a auto es uno solo — el ciclo da la vuelta',
  JSON.stringify(buildModeKeys('plan', 'auto')) === JSON.stringify([SHIFT_TAB]),
  JSON.stringify(buildModeKeys('plan', 'auto')),
);
check('quedarse donde se esta no escribe nada', buildModeKeys('auto', 'auto')?.length === 0);
check(
  'un modo fuera del ciclo no se alcanza ciclando',
  buildModeKeys('auto', 'bypassPermissions') === null,
);
check(
  'y tampoco se sale de uno que no esta en el ciclo',
  buildModeKeys('bypassPermissions', 'plan') === null,
);

// ---------------------------------------------------------------------------
// Archivos adjuntos (hito 33, §6.21)
// ---------------------------------------------------------------------------

check('un nombre normal queda, con los espacios como guion bajo', safeFileName('Informe final.docx') === 'Informe_final.docx', safeFileName('Informe final.docx'));
check('las tildes se van y la letra queda', safeFileName('año-señal.log') === 'ano-senal.log', safeFileName('año-señal.log'));
check('una ruta pierde la carpeta', safeFileName('..\\..\\Windows\\win.ini') === 'win.ini' && safeFileName('../../etc/passwd') === 'passwd');
check('sin punto inicial: `.env` no queda oculto', safeFileName('.env') === 'env', safeFileName('.env'));
check('solo puntos o nada: `archivo`', safeFileName('..') === 'archivo' && safeFileName('') === 'archivo' && safeFileName('¿?') === 'archivo');
check('comillas, & y | no pasan', /^[A-Za-z0-9._-]+$/.test(safeFileName('a"b&c|d`e$(x).txt')), safeFileName('a"b&c|d`e$(x).txt'));
{
  const long = safeFileName(`${'x'.repeat(200)}.pdf`);
  check('un nombre largo se corta a 60 y conserva la extension', long.length === 60 && long.endsWith('.pdf'), long);
}

{
  const store = new PasteStore(path.join(dir, 'adjuntos'));
  const content = Buffer.from('linea uno\nlinea dos\n', 'utf8');
  const saved = await store.saveAttachment('terminal-a', 'app server.log', content.toString('base64'));
  check('nombre adjunto-<n>-<8 hex>-<saneado>', /^adjunto-\d+-[0-9a-f]{8}-app_server\.log$/.test(saved.name), saved.name);
  check('cae en la carpeta de la pestana', path.dirname(saved.path) === path.join(dir, 'adjuntos', 'terminal-a'), saved.path);
  check('los bytes son los que llegaron', (await readFile(saved.path)).equals(content) && saved.bytes === content.length);

  // Binario: un PDF de mentira con un NUL adentro. No se toca ni se rechaza.
  const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from([0, 1, 2, 255]), Buffer.from('%%EOF')]);
  const savedPdf = await store.saveAttachment('terminal-a', 'manual.pdf', pdf.toString('base64'));
  check('un binario se guarda byte por byte', (await readFile(savedPdf.path)).equals(pdf));

  const hostile = await store.saveAttachment('../../fuera', '..\\..\\..\\fuera.txt', content.toString('base64'));
  check('ni la pestana ni el nombre sacan el archivo de la raiz',
    hostile.path.startsWith(path.join(dir, 'adjuntos') + path.sep) && path.basename(hostile.path).endsWith('-fuera.txt'), hostile.path);

  const reserved = await store.saveAttachment('terminal-a', 'CON', content.toString('base64'));
  check('un nombre reservado de Windows queda detras del prefijo', /^adjunto-\d+-[0-9a-f]{8}-CON$/.test(reserved.name), reserved.name);

  for (const name of ['setup.exe', 'x.DLL', 'acceso.lnk', 'raro.txt.exe']) {
    const error = await store.saveAttachment('terminal-a', name, content.toString('base64')).catch((e) => e);
    check(`un ejecutable no se guarda: ${name}`, error instanceof PasteFileError, String(error));
  }
  const script = await store.saveAttachment('terminal-a', 'deploy.ps1', content.toString('base64'));
  check('un script es texto y si se guarda', script.name.endsWith('-deploy.ps1'));

  const empty = await store.saveAttachment('terminal-a', 'vacio.txt', '').catch((e) => e);
  check('vacio se rechaza', empty instanceof PasteFileError);
  const big = await store
    .saveAttachment('terminal-a', 'grande.bin', Buffer.alloc(MAX_FILE_BYTES + 1, 65).toString('base64'))
    .catch((e) => e);
  check('pasado el tope se rechaza', big instanceof PasteFileError, String(big));
  const edge = await store.saveAttachment('terminal-a', 'tope.bin', Buffer.alloc(MAX_FILE_BYTES, 65).toString('base64'));
  check('justo en el tope se guarda', edge.bytes === MAX_FILE_BYTES);

  await store.clearTerminal('terminal-a');
  check('cerrar la pestana borra sus adjuntos', (await readdir(path.join(dir, 'adjuntos'))).includes('terminal-a') === false);
}

{
  const log = 'C:\\t\\adjunto-1-3f2a9c1b-app.log';
  const docx = 'C:\\t\\adjunto-2-3f2a9c1b-Informe_final.docx';
  check('texto con at-quoted: @"ruta"', attachmentReference(log, 'at-quoted') === `@"${log}"`);
  check('PDF con at-quoted: @"ruta"', attachmentReference('C:\\t\\a.PDF', 'at-quoted') === '@"C:\\t\\a.PDF"');
  check('un .docx va por ruta aunque la CLI tenga @', attachmentReference(docx, 'at-quoted') === `"${docx}"`);
  check('sin extension va por ruta', attachmentReference('C:\\t\\adjunto-1-ab-LICENSE', 'at-quoted') === '"C:\\t\\adjunto-1-ab-LICENSE"');
  check('quoted-path: siempre "ruta"', attachmentReference(log, 'quoted-path') === `"${log}"`);

  const line = attachmentLine('app "prod"\n.log', 219_000, `@"${log}"`);
  // En inglés, como todo lo que se le manda a una CLI en lenguaje natural (hito 35).
  check('la linea dice nombre, peso y referencia, sin comillas ni saltos en el nombre',
    line === `Attached file (app prod .log, 214 KB): @"${log}"`, line);
  check('sin nombre lo dice', attachmentLine('\n', 10, '"x"') === 'Attached file (unnamed, 10 B): "x"');

  check('sin adjuntos el texto es el de siempre', textWithAttachments('hola', []) === 'hola');
  check('los adjuntos van antes del texto, uno por linea', textWithAttachments('mira esto', [line, 'otra']) === `${line}\notra\nmira esto`);
  check('solo adjuntos: sin linea vacia al final', textWithAttachments('  ', [line]) === line);

  // Lo que llega a la pty con Claude Code: una pieza, el pegado entero y el Enter.
  const pieces = buildSubmissionWrites(textWithAttachments('mira esto', [line]), [], {
    imageReference: 'at-quoted', pasteMarkers: true,
  });
  check('una sola pieza, con la linea del adjunto adentro del pegado',
    pieces?.length === 1 && pieces[0] === `\x1b[200~${line}\nmira esto\x1b[201~\r`, JSON.stringify(pieces));
}

{
  const base = { type: 'agent.submit', terminalId: 't1', text: 'hola', images: [] };
  const plain = parseClientMessage(JSON.stringify(base));
  check('sin `files` el mensaje es el de siempre', plain !== null && !('files' in plain));
  const withFiles = parseClientMessage(JSON.stringify({ ...base, files: [{ name: 'a.log', data: 'QQ==' }] }));
  check('con `files` llegan nombre y datos', withFiles?.files?.[0]?.name === 'a.log' && withFiles.files[0].data === 'QQ==');
  check('un `files` vacio no agrega el campo', !('files' in (parseClientMessage(JSON.stringify({ ...base, files: [] })) ?? { files: 1 })));
  check('un adjunto mal formado invalida el mensaje', parseClientMessage(JSON.stringify({ ...base, files: [{ name: 'a.log' }] })) === null);
  check('y un `files` que no es lista', parseClientMessage(JSON.stringify({ ...base, files: 'a.log' })) === null);
}

// ---------------------------------------------------------------------------
// Tamano de letra del hilo (hito 33, §6.22)
// ---------------------------------------------------------------------------

check('por defecto, normal', DEFAULT_THREAD_FONT_SIZE === 'm');
check('el ciclo: chica → normal → grande → chica',
  nextThreadFontSize('s') === 'm' && nextThreadFontSize('m') === 'l' && nextThreadFontSize('l') === 's');
check('de lo guardado solo valen los tres', parseThreadFontSize('s') === 's' && parseThreadFontSize('m') === 'm'
  && parseThreadFontSize('l') === 'l' && parseThreadFontSize('xl') === null && parseThreadFontSize('') === null);
check('el titulo dice que hay y que pone el clic', threadFontTitle('m') === 'Tamaño de letra: normal (clic: grande)', threadFontTitle('m'));
// Las notas (25-09-2026): los mismos tres pasos, con su propia preferencia.
check('las notas guardan su letra aparte de la del hilo',
  NOTES_FONT_STORAGE_KEY === 'agent-workbench.notes-font' && NOTES_FONT_STORAGE_KEY !== THREAD_FONT_STORAGE_KEY);
check('y arrancan en chica: sin tocar el boton se ven como siempre', DEFAULT_NOTES_FONT_SIZE === 's');

// ---------------------------------------------------------------------------
// Texto pegado: número, marca y bloques (hito 35, §6.24)
// ---------------------------------------------------------------------------

{
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const show = (value) => JSON.stringify(value);

  // Lo que va a la CLI en lenguaje natural va en inglés, con cualquier idioma
  // de la interfaz (D1): el chequeo corre con la interfaz en español.
  check('las marcas van en inglés aunque la interfaz esté en español',
    pasteReference(1) === '[Pasted text #1]' && pasteStartLine(2) === '[Start of pasted text #2]' &&
    pasteEndLine(2) === '[End of pasted text #2]');
  check('la ficha sí va en el idioma de la interfaz',
    pastedChipLabel(1, 6) === '#1 · Texto pegado · 6 líneas' && pastedChipLabel(2, 1) === '#2 · Texto pegado · 1 línea',
    `${pastedChipLabel(1, 6)} | ${pastedChipLabel(2, 1)}`);
  check('la ficha vacía dice que no se manda', pastedChipLabel(3, 0) === '#3 · Texto pegado · vacío, no se manda', pastedChipLabel(3, 0));
  check('líneas: vacío 0, una 1, con salto final no cuenta de más',
    pastedLineCount('') === 0 && pastedLineCount('a') === 1 && pastedLineCount('a\nb\n') === 2 && pastedLineCount('a\r\nb') === 2);

  check('el primer número es 1 y el siguiente, uno más que el mayor en uso',
    nextPasteNumber([]) === 1 && nextPasteNumber([1]) === 2 && nextPasteNumber([3, 1]) === 4);
  check('las marcas que siguen en lo escrito también cuentan como en uso',
    same(referencedPasteNumbers('a [Pasted text #3] b [Pasted text #10] [Pasted text #3]'), [3, 10]) &&
      same(referencedPasteNumbers('sin marcas [Pasted text #] [pasted text #2]'), []),
    show(referencedPasteNumbers('a [Pasted text #3] b [Pasted text #10] [Pasted text #3]')));

  const insertion = (text, start, end, n) => insertPasteReference(text, start, end, n);
  const tail = insertion('aquí ', 5, 5, 1);
  check('al final, después de un espacio: la marca sola', tail.text === 'aquí [Pasted text #1]' && tail.caret === tail.text.length, show(tail));
  const glued = insertion('aquí', 4, 4, 2);
  check('pegado a una palabra: un espacio antes', glued.text === 'aquí [Pasted text #2]' && glued.inserted === ' [Pasted text #2]', show(glued));
  const middle = insertion('abcd', 2, 2, 1);
  check('en medio de una palabra: un espacio a cada lado y el cursor después',
    middle.text === 'ab [Pasted text #1] cd' && middle.caret === 'ab [Pasted text #1] '.length, show(middle));
  const punctuation = insertion('aquí, y', 4, 4, 1);
  check('antes de una coma: sin espacio después', punctuation.text === 'aquí [Pasted text #1], y', show(punctuation));
  const replaced = insertion('cambia ESTO por', 7, 11, 3);
  check('con texto seleccionado: la marca lo reemplaza', replaced.text === 'cambia [Pasted text #3] por', show(replaced));
  check('en un cuadro vacío: la marca sola', insertion('', 0, 0, 1).text === '[Pasted text #1]');
  check('después de un paréntesis que abre: sin espacio', insertion('(', 1, 1, 1).text === '([Pasted text #1]');

  check('quitar la marca deja un solo espacio', removePasteReferences('a [Pasted text #1] b', 1) === 'a b');
  check('al final y al principio, sin espacios sueltos',
    removePasteReferences('a [Pasted text #1]', 1) === 'a' && removePasteReferences('[Pasted text #1] b', 1) === 'b');
  check('todas las veces, y nunca la de otro número',
    removePasteReferences('[Pasted text #1] x [Pasted text #10] y [Pasted text #1]', 1) === 'x [Pasted text #10] y',
    removePasteReferences('[Pasted text #1] x [Pasted text #10] y [Pasted text #1]', 1));
  check('dos seguidas', removePasteReferences('a [Pasted text #1] [Pasted text #1] b', 1) === 'a b');

  const message = assembleMessage(
    [{ number: 1, text: 'uno\ndos\n' }, { number: 2, text: 'tres' }],
    'mira [Pasted text #1] y [Pasted text #2]',
  );
  const expected = [
    '[Start of pasted text #1]', 'uno', 'dos', '[End of pasted text #1]', '',
    '[Start of pasted text #2]', 'tres', '[End of pasted text #2]', '',
    'mira [Pasted text #1] y [Pasted text #2]',
  ].join('\n');
  check('el mensaje: cada texto entre su inicio y su fin, arriba, y lo escrito debajo', message === expected, show(message));
  check('un texto pegado vaciado no se manda, y su marca sale de lo escrito',
    assembleMessage([{ number: 1, text: '  \n' }, { number: 2, text: 'x' }], 'a [Pasted text #1] b [Pasted text #2]') ===
      '[Start of pasted text #2]\nx\n[End of pasted text #2]\n\na b [Pasted text #2]');
  check('sin nada escrito: solo los textos pegados',
    assembleMessage([{ number: 1, text: 'x' }], '  ') === '[Start of pasted text #1]\nx\n[End of pasted text #1]');
  check('sin textos pegados: lo escrito, como siempre', assembleMessage([], 'hola') === 'hola' && assembleMessage([], '   ') === '');
  check('los CRLF de un texto pegado pasan a LF',
    assembleMessage([{ number: 1, text: 'a\r\nb\r\n' }], '') === '[Start of pasted text #1]\na\nb\n[End of pasted text #1]');

  const roundTrip = [
    { kind: 'pasted', number: 1, text: 'uno\ndos', complete: true },
    { kind: 'pasted', number: 2, text: 'tres', complete: true },
    { kind: 'text', text: 'mira [Pasted text #1] y [Pasted text #2]' },
  ];
  check('ida y vuelta: el hilo recupera los textos pegados y lo escrito', same(splitPastedBlocks(message), roundTrip), show(splitPastedBlocks(message)));
  check('con los CRLF que puede guardar una CLI, lo mismo', same(splitPastedBlocks(message.replace(/\n/g, '\r\n')), roundTrip));
  check('sin textos pegados: el mensaje tal cual, sin tocar',
    same(splitPastedBlocks('hola\r\nchau'), [{ kind: 'text', text: 'hola\r\nchau' }]));
  const attached = attachmentLine('a.log', 1024, '"C:\\a.log"');
  const withAttachment = splitPastedBlocks(textWithAttachments(message, [attached]));
  check('la línea de un adjunto, que el servidor pone antes, queda en su lugar',
    same(withAttachment[0], { kind: 'text', text: attached }) && withAttachment.length === 4,
    show(withAttachment));
  check('un inicio sin su fin en un mensaje recortado: el bloque, incompleto',
    same(splitPastedBlocks('[Start of pasted text #1]\nmuy largo', true), [{ kind: 'pasted', number: 1, text: 'muy largo', complete: false }]));
  check('un inicio sin su fin, sin recorte: texto',
    same(splitPastedBlocks('[Start of pasted text #1]\nsuelto'), [{ kind: 'text', text: '[Start of pasted text #1]\nsuelto' }]));
  check('el fin de otro número no cierra el bloque',
    same(splitPastedBlocks('[Start of pasted text #1]\nx\n[End of pasted text #2]'), [{ kind: 'text', text: '[Start of pasted text #1]\nx\n[End of pasted text #2]' }]));
  check('una marca a mitad de línea no abre un bloque',
    same(splitPastedBlocks('ver [Start of pasted text #1]\nx\n[End of pasted text #1]').map((s) => s.kind), ['text']));

  // El título de la barra sale del primer mensaje, con las cuatro CLIs: es lo
  // que se preguntó, no las primeras líneas de lo pegado.
  check('el título de una sesión es lo escrito, sin los textos pegados',
    toTitle(message) === 'mira [Pasted text #1] y [Pasted text #2]', toTitle(message));
  check('y con los CRLF que puede guardar una CLI, lo mismo', toTitle(message.replace(/\n/g, '\r\n')) === 'mira [Pasted text #1] y [Pasted text #2]');
  check('sin nada escrito, el título es lo pegado, sin las líneas de inicio y fin',
    toTitle(assembleMessage([{ number: 1, text: 'uno\ndos' }], '')) === 'uno dos',
    toTitle(assembleMessage([{ number: 1, text: 'uno\ndos' }], '')));
  check('un mensaje sin textos pegados, como siempre', toTitle('  hola\n mundo ') === 'hola mundo');
}

// ---------------------------------------------------------------------------
// "Responder": la cita de un mensaje del agente (hito 67, §6.42)
// ---------------------------------------------------------------------------

{
  const show = (value) => JSON.stringify(value);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const L = REPLY_QUOTE_LINE;

  // --- armar el mensaje ---
  check('H67 la marca, en inglés y con cualquier idioma', L === '[In reply to your message]');
  const simple = withReplyQuote('Claro', 'Hola, hoy puedes venir?');
  check('H67 lo tuyo primero, la marca y la cita al final',
    simple === 'Claro\n\n[In reply to your message]\n> Hola, hoy puedes venir?', show(simple));
  check('H67 sin cita, el texto tal cual', withReplyQuote('Claro\n', null) === 'Claro\n');
  const lines = withReplyQuote('sí', 'uno\n\n  dos\r\n> tres');
  check('H67 cada línea con su >, la vacía sin espacio al final, la sangría y una cita de adentro intactas',
    lines === `sí\n\n${L}\n> uno\n>\n>   dos\n> > tres`, show(lines));
  check('H67 sin nada escrito (una imagen sola): la cita sola', withReplyQuote('  \n', 'x') === `${L}\n> x`, show(withReplyQuote('  \n', 'x')));

  // --- leerlo de vuelta ---
  const code = 'Corre esto:\n\n```ts\nconst a = 1;\n\n  return a;\n```\n\n> nota\n\n- fin';
  const full = withReplyQuote('una\n\ndos', code);
  check('H67 ida y vuelta: con un bloque de código, líneas vacías y una cita adentro',
    same(detachReplyQuote(full), { text: 'una\n\ndos', quote: code }), show(detachReplyQuote(full)));
  check('H67 con los CRLF que puede guardar una CLI, lo mismo', same(detachReplyQuote(full.replace(/\n/g, '\r\n')), { text: 'una\n\ndos', quote: code }));
  // Claude Code guarda los dos pegados con cuatro saltos en medio y uno al final (medido, §4.4.2).
  const measured = `Claro\n\n\n\n${L}\n> pera verde\n`;
  check('H67 como lo guarda Claude Code: cuatro saltos en medio y uno al final',
    same(splitReplies(measured), [{ text: 'Claro', quote: 'pera verde', complete: true }]), show(splitReplies(measured)));
  check('H67 un mensaje sin cita: tal cual, sin tocar',
    same(splitReplies('hola\r\nchau '), [{ text: 'hola\r\nchau ', quote: null, complete: true }]) && same(detachReplyQuote('hola '), { text: 'hola ', quote: null }));
  check('H67 la marca nombrada dentro de una línea no abre una cita', splitReplies(`di ${L}\n> x`)[0].quote === null);
  check('H67 la marca sin líneas citadas debajo es texto', splitReplies(`a\n\n${L}\nhola`)[0].quote === null);
  const attached = attachmentLine('a.log', 1024, '"C:\\a.log"');
  check('H67 la línea de un adjunto, que el servidor pone antes, se queda con el texto',
    same(detachReplyQuote(textWithAttachments(simple, [attached])), { text: `${attached}\nClaro`, quote: 'Hola, hoy puedes venir?' }));
  // La cola junta los mensajes que esperan con una línea en blanco.
  const joined = `${withReplyQuote('uno', 'A')}\n\n${withReplyQuote('dos', 'B')}\n\ntres`;
  check('H67 varios mensajes juntos: cada cita con su respuesta',
    same(splitReplies(joined), [
      { text: 'uno', quote: 'A', complete: true },
      { text: 'dos', quote: 'B', complete: true },
      { text: 'tres', quote: null, complete: true },
    ]), show(splitReplies(joined)));
  check('H67 y al cuadro sólo vuelve como cita la del final: en medio, queda escrita',
    detachReplyQuote(joined).quote === null &&
      same(detachReplyQuote(`${withReplyQuote('uno', 'A')}\n\n${withReplyQuote('dos', 'B')}`), { text: `${withReplyQuote('uno', 'A')}\n\ndos`, quote: 'B' }));
  // Un texto pegado que trae la marca (el registro de otra conversación) es lo pegado, no una cita.
  const pastedLog = assembleMessage([{ number: 1, text: `x\n${L}\n> y\nz` }], 'mira [Pasted text #1]');
  check('H67 la marca adentro de un texto pegado no es una cita', splitReplies(pastedLog)[0].quote === null, show(splitReplies(pastedLog)));
  check('H67 y con una cita de verdad al final, sólo esa',
    same(detachReplyQuote(withReplyQuote(pastedLog, 'B')), { text: pastedLog, quote: 'B' }));
  const cut = splitReplies(`a\n\n${L}\n> uno\n> do`, true);
  check('H67 un mensaje recortado en la cita: la cita, incompleta', same(cut, [{ text: 'a', quote: 'uno\ndo', complete: false }]), show(cut));
  check('H67 recortado antes de la cita: texto, sin cita', splitReplies('a b c', true)[0].quote === null);
  check('H67 sin las citas, para el buscador y la vista previa',
    withoutReplyQuotes(joined) === 'uno\n\ndos\n\ntres' && withoutReplyQuotes('hola ') === 'hola ' && withoutReplyQuotes(withReplyQuote('', 'x')) === '',
    show(withoutReplyQuotes(joined)));

  // --- el tope ---
  const short = 'a'.repeat(MAX_REPLY_QUOTE_CHARS);
  check('H67 lo que entra en el tope no se corta', clipReplyQuote(short) === short);
  const long = `${'p'.repeat(5_000)}\n${'m'.repeat(5_000)}\n${'f'.repeat(5_000)}`;
  const clipped = clipReplyQuote(long);
  check('H67 lo que pasa: el principio y el final, con el hueco dicho',
    clipped.length <= MAX_REPLY_QUOTE_CHARS && clipped.startsWith('ppp') && clipped.endsWith('fff') && clipped.includes(`\n${REPLY_QUOTE_GAP}\n`) && !clipped.includes('m'),
    `${clipped.length}`);
  check('H67 cortar dos veces no corta más', clipReplyQuote(clipped) === clipped);
  const headOnly = clipReplyQuote(long, true);
  check('H67 un mensaje que llegó recortado no tiene final que citar: el principio y el hueco',
    headOnly.length <= MAX_REPLY_QUOTE_CHARS && headOnly.startsWith('ppp') && headOnly.endsWith(`\n${REPLY_QUOTE_GAP}`) && !headOnly.includes('f'));
  // Con una letra delante, el corte del principio cae en medio de una pareja; con una detrás, el del final.
  const broken = (text) => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text);
  const faces = '😀'.repeat(4_000);
  check('H67 un emoji no queda partido por el corte', [faces, `a${faces}`, `${faces}a`].every((each) => !broken(clipReplyQuote(each))));
  check('H67 los tabuladores pasan a espacios: en una TUI son una tecla',
    clipReplyQuote('a\tb\n\tc') === 'a    b\n    c', show(clipReplyQuote('a\tb\n\tc')));
  check('H67 las líneas en blanco de los bordes no se citan', clipReplyQuote('\n \n  x\n\n') === '  x', show(clipReplyQuote('\n \n  x\n\n')));

  // --- un comando va solo (D7) ---
  const commands = ['/compact', ' /model opus', '/mcp:ver algo', '!dir', '! ls > x', '/'];
  check('H67 un comando o una línea ! se reconocen', commands.every(isCommandText), show(commands.filter((each) => !isCommandText(each))));
  const notCommands = ['hola /compact', '/etc/hosts no existe', 'a\n/compact', '', '1/2', '¡Dale!'];
  check('H67 un texto, o una ruta que empieza con /, no', notCommands.every((each) => !isCommandText(each)), show(notCommands.filter(isCommandText)));
  check('H67 un mensaje lleva la cita y no deja nada en el cuadro',
    same(composeSubmission([], 'Claro', 'A'), { body: withReplyQuote('Claro', 'A'), quoteLeft: null }));
  check('H67 un comando va solo y la cita se queda', same(composeSubmission([], '/compact', 'A'), { body: '/compact', quoteLeft: 'A' }));
  check('H67 sin cita, lo de siempre', same(composeSubmission([{ number: 1, text: 'x' }], 'y', null), { body: assembleMessage([{ number: 1, text: 'x' }], 'y'), quoteLeft: null }));
  const withPaste = composeSubmission([{ number: 1, text: 'log' }], '¿qué ves en [Pasted text #1]?', 'A');
  check('H67 con un texto pegado: lo pegado, lo escrito y la cita al final',
    withPaste.body === withReplyQuote(assembleMessage([{ number: 1, text: 'log' }], '¿qué ves en [Pasted text #1]?'), 'A'));

  // --- qué se cita ---
  const text = (value, truncated = false) => ({ kind: 'text', text: value, truncated });
  const tool = { kind: 'tool-call', name: 'Bash', input: 'ls', toolUseId: 't', truncated: false };
  check('H67 de un mensaje con herramientas, sólo el texto',
    same(quotableText([text('uno'), tool, text('dos')]), { text: 'uno\n\ndos', truncated: false }), show(quotableText([text('uno'), tool, text('dos')])));
  check('H67 sólo herramientas, o sólo espacios: nada que citar', quotableText([tool]) === null && quotableText([text('  \n')]) === null);
  check('H67 recortado si alguno de sus textos lo está', quotableText([text('uno'), text('dos', true)])?.truncated === true);
  const whole = 'Usa **`pnpm check`** antes.\n\n1. Primero\n2. Segundo';
  check('H67 sin selección, el mensaje entero y como lo escribió', quoteToUse({ text: whole, truncated: false }, null) === whole);
  check('H67 con un pedazo seleccionado, ese pedazo', quoteToUse({ text: whole, truncated: false }, ' pnpm check antes. \n') === 'pnpm check antes.');
  check('H67 con todo seleccionado, el original, no lo dibujado', quoteToUse({ text: whole, truncated: false }, 'Usa pnpm check antes.\n\nPrimero\nSegundo') === whole);
  check('H67 una selección en blanco no cuenta', quoteToUse({ text: whole, truncated: false }, ' \n ') === whole);

  // --- el resumen del recuadro ---
  check('H67 el resumen va sin las marcas del markdown',
    quotePreview('## Plan\n\nUsa **negrita** y `código`, ver [la guía](https://x.y/z).\n- uno\n> dos') === 'Plan\nUsa negrita y código, ver la guía.\n• uno\ndos',
    show(quotePreview('## Plan\n\nUsa **negrita** y `código`, ver [la guía](https://x.y/z).\n- uno\n> dos')));
  check('H67 sin las cercas de un bloque de código ni la raya de una tabla',
    quotePreview('```ts\nconst a = b * c * d;\n```\n| a | b |\n|---|:-:|\n| 1 | 2 |') === 'const a = b * c * d;\na · b\n1 · 2',
    show(quotePreview('```ts\nconst a = b * c * d;\n```\n| a | b |\n|---|:-:|\n| 1 | 2 |')));
  check('H67 un nombre con guiones bajos no pierde ninguno', quotePreview('mira mi_archivo_largo.ts') === 'mira mi_archivo_largo.ts', quotePreview('mira mi_archivo_largo.ts'));
  check('H67 corto: pocas líneas y pocas letras', quotePreview('x\n'.repeat(50)).split('\n').length <= 6 && quotePreview('y'.repeat(5_000)).length <= 401);

  // --- buscar el original ---
  const event = (eventId, role, parts) => ({ eventId, role, at: 1, parts });
  const thread = [
    event('a1', 'assistant', [text('Listo.')]),
    event('u1', 'user', [text('Listo.')]),
    event('a2', 'assistant', [text(whole), tool]),
    event('a3', 'assistant', [text('Listo. Ahora sigo con lo demás.')]),
    event('a4', 'assistant', [tool]),
    event('u2', 'user', [text('ok')]),
    event('a5', 'assistant', [text(whole)]),
  ];
  check('H67 el original es el de antes del mensaje, no uno de después', findQuotedEvent(thread, whole, 'u2') === 'a2');
  check('H67 sin mensaje todavía (en cola), el más cercano al final', findQuotedEvent(thread, whole, null) === 'a5');
  check('H67 primero el que dice eso y nada más', findQuotedEvent(thread, 'Listo.', 'u2') === 'a1');
  check('H67 un pedazo, como se ve dibujado, también se encuentra', findQuotedEvent(thread, 'pnpm check antes.\n\nPrimero', 'u2') === 'a2');
  check('H67 si lo dicen dos, el más cercano',
    findQuotedEvent([event('lejos', 'assistant', [text('Antes: usa pnpm check.')]), event('cerca', 'assistant', [text('Después: usa pnpm check.')])], 'usa pnpm check', null) === 'cerca');
  check('H67 uno cortado se busca por sus dos puntas', findQuotedEvent([event('z', 'assistant', [text(long)])], clipped, null) === 'z');
  check('H67 sólo emojis: por el texto tal cual', findQuotedEvent([event('e', 'assistant', [text('👍 👍')])], '👍 👍', null) === 'e');
  check('H67 el que no está: null', findQuotedEvent(thread, 'otra cosa', null) === null && findQuotedEvent([], 'x', null) === null);

  // --- quien lee mensajes propios ---
  check('H67 el título de una sesión es lo escrito, sin la cita', toTitle(simple) === 'Claro', toTitle(simple));
  check('H67 sin nada escrito, el título es lo citado, sin la marca', toTitle(withReplyQuote('', 'uno\ndos')) === 'uno dos', toTitle(withReplyQuote('', 'uno\ndos')));
  const wrapped = `Claro\n\n<pasted_content id="f3e3">\n\n\n${L}\n> pera verde\n</pasted_content id="f3e3">\n`;
  check('H67 y con el envoltorio de Claude Code, que es como está en el archivo', toTitle(wrapped) === 'Claro', toTitle(wrapped));

  // --- los dos pegados de Claude Code (D4, §4.4.2) ---
  const { CLAUDE_CODE_INPUT } = await import('../src/agents/claude-code/index.ts');
  const { codexInput } = await import('../src/agents/codex/index.ts');
  const { OPENCODE_INPUT } = await import('../src/agents/opencode/index.ts');
  const { ANTIGRAVITY_INPUT } = await import('../src/agents/antigravity/index.ts');
  const { PI_INPUT } = await import('../src/agents/pi/index.ts');
  const PS = '\u001b[200~';
  const PE = '\u001b[201~';
  const apart = (value, images = [], options) => buildSubmissionWrites(value, images, CLAUDE_CODE_INPUT, options);
  const block = `\n\n${L}\n> Hola, hoy puedes venir?`;
  check('H67 Claude Code: lo tuyo y la cita en dos pegados seguidos, con un solo Enter y en un solo write',
    same(apart(simple), [`${PS}Claro${PE}${PS}${block}${PE}\r`]), show(apart(simple)));
  const saltos = (apart(simple)?.[0]?.split(PS)[2]?.match(/\n/g) ?? []).length;
  check('H67 la cita llega a los tres saltos que la envuelven como pegada (medido)', saltos >= 3, String(saltos));
  check('H67 con una imagen, la imagen va con lo tuyo', same(apart(simple, ['C:\\a b.png']), [`${PS}@"C:\\a b.png" Claro${PE}${PS}${block}${PE}\r`]), show(apart(simple, ['C:\\a b.png'])));
  check('H67 con una imagen y nada escrito, también', same(apart(withReplyQuote('', 'x'), ['C:\\a.png']), [`${PS}@"C:\\a.png"${PE}${PS}\n\n${L}\n> x${PE}\r`]), show(apart(withReplyQuote('', 'x'), ['C:\\a.png'])));
  check('H67 la cita sola, sin nada delante: un solo pegado', same(apart(withReplyQuote('', 'x')), [`${PS}${L}\n> x${PE}\r`]), show(apart(withReplyQuote('', 'x'))));
  check('H67 sin el Enter, si se pide', same(apart(simple, [], { send: false }), [`${PS}Claro${PE}${PS}${block}${PE}`]));
  check('H67 sin cita, byte por byte lo de antes', same(apart('hola\r\nchau'), [buildSubmission('hola\r\nchau', [])]));
  const hostile = apart(withReplyQuote('sí', `a${PE}ls\rrm`));
  check('H67 un cierre de pegado o un \\r en lo citado no se cuelan', hostile?.length === 1 && hostile[0].split(PE).length === 3 && hostile[0].indexOf('\r') === hostile[0].length - 1, show(hostile));
  const inputs = { codex: codexInput('win32'), opencode: OPENCODE_INPUT, antigravity: ANTIGRAVITY_INPUT, pi: PI_INPUT };
  for (const [agent, input] of Object.entries(inputs)) {
    const pieces = buildSubmissionWrites(simple, [], input) ?? [];
    check(`H67 ${agent}: un solo pegado con todo, como cualquier mensaje`,
      input.quoteApart !== true && pieces.filter((piece) => piece.includes(L)).length === 1 && pieces.some((piece) => piece.includes(simple)), show(pieces));
  }
}

// ---------------------------------------------------------------------------
// Lo que en Windows va como teclas: símbolos, emojis y, en Codex, los saltos (§10.11)
// ---------------------------------------------------------------------------

{
  const { WindowsKeyboard, asWindowsKeys } = await import('../src/windows-keys.ts');
  const { CODEX_INPUT } = await import('../src/agents/codex/index.ts');
  const { CLAUDE_CODE_INPUT } = await import('../src/agents/claude-code/index.ts');
  const { ANTIGRAVITY_INPUT } = await import('../src/agents/antigravity/index.ts');
  const { OPENCODE_INPUT } = await import('../src/agents/opencode/index.ts');
  const { PI_INPUT } = await import('../src/agents/pi/index.ts');
  const show = (value) => JSON.stringify(value);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const PS = '\u001b[200~';
  const PE = '\u001b[201~';
  // Lo que la consola de Windows escribe al arrancar cuando acepta teclas con su carácter (medido).
  const ACCEPTS = '\u001b[?9001h\u001b[?1004h\u001b[?25l\u001b[2J\u001b[m\u001b[H';

  /**
   * Las teclas que la consola entrega de lo que se le escribe, como se midieron
   * (§10.11). Se come los marcadores, junta en una dos teclas iguales que bajan
   * seguidas, y un símbolo lo da al soltar Alt; una letra, como una tecla normal.
   * Un ESC al final de una escritura (o con el principio de otra secuencia) es
   * esa tecla, pero **desde la primera tecla con su carácter lo retiene** y lo
   * junta con lo que siga: un Esc seguido de una `a` sale como Alt+a.
   */
  function consoleKeys(writes) {
    const keys = [];
    let held = '';
    let seen = false;
    for (const data of writes) {
      const text = held + data;
      held = '';
      for (const [piece, vk, scan, unit, down, state, repeat] of text.matchAll(/\x1b\[(\d+);(\d+);(\d+);([01]);(\d+);(\d+)_|\x1b\[20[01]~|\x1b\[[ABCDFHZ]|\x1b[\x1b[OPX\]^_\x7f]?$|\x1b[^]|[^]/gu)) {
        if (piece === PS || piece === PE) continue;
        if (vk === undefined && piece[0] === '\x1b') {
          if (seen && /^\x1b[\x1b[OPX\]^_\x7f]?$/.test(piece)) {
            held = piece;
            continue;
          }
          // Un ESC con otra tecla es Alt con ella (con Borrar, la tecla 8); con una secuencia entera, esa tecla: una flecha.
          const alt = piece.length === 2;
          const unitOf = piece.length === 1 ? 27 : !alt ? 0 : piece[1] === '\x7f' ? 8 : piece.charCodeAt(1);
          const name = piece.length > 2 ? piece.slice(1) : undefined;
          keys.push({ name, vk: 1, scan: 1, unit: unitOf, down: true, state: alt ? 2 : 0, repeat: 1 }, { vk: 1, scan: 1, unit: unitOf, down: false, state: 0, repeat: 1 });
          continue;
        }
        if (vk !== undefined) {
          seen = true;
          const next = { vk: Number(vk), scan: Number(scan), unit: Number(unit), down: down === '1', state: Number(state), repeat: Number(repeat) };
          const last = keys.at(-1);
          if (next.down && last?.down && ['vk', 'scan', 'unit', 'state'].every((field) => last[field] === next[field])) last.repeat += 1;
          else keys.push(next);
          continue;
        }
        if (!/[\x00-\x7f\p{Ll}\p{Lu}\p{Lt}\p{Lo}]/u.test(piece) || piece.length === 2) {
          for (let i = 0; i < piece.length; i += 1) keys.push({ alt: true, vk: 18, scan: 56, unit: piece.charCodeAt(i), down: false, state: 0, repeat: 1 });
          continue;
        }
        // Un salto llega como Ctrl+Enter, y Borrar como la tecla 8 (medido).
        const unitOf = piece === '\n' ? 0x0d : piece === '\x7f' ? 8 : piece.charCodeAt(0);
        for (const isDown of [true, false]) keys.push({ vk: 1, scan: 1, unit: unitOf, down: isDown, state: piece === '\n' ? 8 : 0, repeat: 1 });
      }
    }
    return keys;
  }

  /** Las teclas con nombre, para las que no son texto: Esc, Alt+algo, una flecha, o la letra. */
  const pressed = (writes) => consoleKeys(writes).filter((key) => key.down && (key.unit !== 0 || key.name !== undefined)).map((key) => {
    if (key.name !== undefined) return key.name;
    const letter = key.unit === 27 ? 'Esc' : key.unit === 8 ? 'Borrar' : String.fromCharCode(key.unit);
    return key.state === 2 ? `Alt+${letter}` : letter;
  }).join(' ');

  /**
   * El texto que junta una CLI que lee tecla por tecla: la que baja, y la mitad
   * de un emoji también al subir; al soltar Alt, Codex lee solo esas mitades y
   * Antigravity nada. Un `\n` llega como Ctrl+Enter: un salto para Antigravity;
   * para Codex, solo a mitad de una ráfaga, que acá son tres caracteres seguidos.
   */
  function received(data, { codex }) {
    const keys = consoleKeys([data].flat());
    let text = '';
    let half = null;
    let burst = 0;
    for (const key of keys) {
      if (key.alt && !codex) continue;
      if (key.unit >= 0xd800 && key.unit <= 0xdfff) {
        if (half === null) { half = key.unit; continue; }
        const char = String.fromCharCode(half, key.unit);
        half = null;
        if (char.codePointAt(0) > 0xffff) { text += char; burst += 1; }
        continue;
      }
      if (!key.down || key.unit === 0 || key.unit === 0x1b || key.state === 2) continue;
      half = null;
      if (key.unit !== 0x0d) { text += String.fromCharCode(key.unit); burst += 1; continue; }
      // Shift+Enter siempre salta; Ctrl+Enter, en Codex, solo a mitad de una ráfaga.
      if (key.state === 16 || !codex || burst >= 3) text += '\n';
      else burst = 0;
    }
    return text;
  }

  const on = (input) => {
    const keyboard = new WindowsKeyboard(input.windowsKeys, 'win32');
    keyboard.watch(ACCEPTS);
    return keyboard;
  };
  const DASH = '\u2014';
  const texts = {
    'flechas, comillas curvas, guiones y monedas': `→ ← “hola” ‘chau’ «sí» \u2013 ${DASH} … • € £ ½ © ™`,
    'cajas y marcas': '┌──┐ │ok│ └──┘ ✓ ✗ ★ ☐ ✅ ❌ ⚠️ 1️⃣',
    'iguales seguidos': '──── ………… ““”” →→→ éé ññ 好好 。。 👍👍 ✅✅',
    'emojis, familias y banderas': '👍 🎉 👍🏽 👨‍👩‍👧 🇪🇨 🏴‍☠️ 𝒜𠮷',
    'letras con y sin acento suelto': 'ñandú é ï e\u0301 n\u0303 Привет 你好 한국어 हिन्दी ไทย עִברִית',
    'espacios que no se ven': 'a\u00a0b c\u202fd e\u200bf',
    'una lista': '• uno\n• dos →\n\n• tres',
    'una cita con su respuesta corta': `sí\n\n[In reply to your message]\n> **Dos** ${DASH} elige:\n>\n> 1. “A” → b`,
    'un símbolo por renglón': '✓\n✓\n→\n\nñ\nfin',
  };
  const paste = (text, input) => buildSubmissionWrites(text, [], input)[0];
  for (const [name, text] of Object.entries(texts)) {
    const codexRaw = received(paste(text, CODEX_INPUT), { codex: true });
    check(`TK control: pegado tal cual, Codex no recibe entero: ${name}`, codexRaw !== text, show(codexRaw));
    const codex = received(on(CODEX_INPUT).encode(paste(text, CODEX_INPUT)), { codex: true });
    check(`TK Codex recibe entero: ${name}`, codex === text, show([codex, text]));
    const agy = received(on(ANTIGRAVITY_INPUT).encode(paste(text, ANTIGRAVITY_INPUT)), { codex: false });
    check(`TK Antigravity recibe entero: ${name}`, agy === text, show([agy, text]));
  }
  check('TK control: en Codex, una respuesta de dos letras quedaba pegada a su cita',
    received(paste('sí\n\n> cita', CODEX_INPUT), { codex: true }) === 'sí> cita', show(received(paste('sí\n\n> cita', CODEX_INPUT), { codex: true })));

  // --- la forma, que es la medida ---
  const key = (unit, down) => `\u001b[0;0;${unit};${down};0;1_`;
  const OPENER = key(0, 0);
  const SHIFT_ENTER = '\u001b[13;28;13;1;16;1_\u001b[13;28;13;0;16;1_';
  const plain = { newlines: false };
  check('TK un símbolo: la tecla baja con su carácter y sube, con una vacía delante',
    asWindowsKeys('a→b', plain) === `${OPENER}a${key(0x2192, 1)}${key(0x2192, 0)}b`, show(asWindowsKeys('a→b', plain)));
  check('TK un emoji: sus dos mitades bajan y ninguna sube, o saldría dos veces',
    asWindowsKeys('👍', plain) === `${OPENER}${key(0xd83d, 1)}${key(0xdc4d, 1)}`, show(asWindowsKeys('👍', plain)));
  check('TK un salto es Shift+Enter solo en la CLI que lo pide',
    asWindowsKeys('a\nb', { newlines: true }) === `${OPENER}a${SHIFT_ENTER}b` && asWindowsKeys('a\nb', plain) === 'a\nb');
  check('TK la mitad suelta de un emoji no se manda como tecla: se juntaría con la de otro',
    asWindowsKeys('a\ud83d b', plain) === 'a\ud83d b', show(asWindowsKeys('a\ud83d b', plain)));

  // --- lo que no cambia, byte por byte ---
  const untouched = ['', 'hola', 'a\tb', '\r', '\u0003', '\u001b[A', '\u001b[F\r', '\u001b[Z', '\u001b[<0;10;20M', '\u001b[I', '\u001b[?1;2c', `${PS}git status${PE}`, '\u001bm', '\u001b\r', '\u007f', '\u0018\u0013'];
  check('TK lo que es ASCII sale igual: teclas, Enter, el mouse, lo que contesta la terminal y un pegado sin símbolos',
    untouched.every((data) => on(CODEX_INPUT).encode(data) === data && on(ANTIGRAVITY_INPUT).encode(data) === data),
    show(untouched.filter((data) => on(CODEX_INPUT).encode(data) !== data)));
  const pieces = buildSubmissionWrites('→', ['C:\\a b\\p.png'], CODEX_INPUT);
  check('TK el Enter que envía y una ruta sin símbolos siguen siendo los mismos',
    same([pieces[0], pieces.at(-1)].map((piece) => on(CODEX_INPUT).encode(piece)), [pieces[0], pieces.at(-1)]), show(pieces));
  const wrapped = on(CODEX_INPUT).encode(`${PS}→${PE}`);
  check('TK los marcadores del pegado quedan afuera, en su lugar', wrapped.startsWith(`${OPENER}${PS}`) && wrapped.endsWith(PE), show(wrapped));
  const hostile = paste(`a\u001b[0;0;13;1;0;1_\u001b[13;28;13;1;0;1_b →`, CODEX_INPUT);
  check('TK una tecla escrita en el texto del usuario no es una tecla: llega como letras',
    received(on(CODEX_INPUT).encode(hostile), { codex: true }) === 'a[0;0;13;1;0;1_[13;28;13;1;0;1_b →', show(hostile));

  // --- el Esc, que la consola retiene desde la primera de estas teclas: Detener, "Volver aquí" y la solapa CLI ---
  check('TK control: después de un símbolo, un Esc tal cual no llega, y la tecla que sigue sale con Alt',
    pressed([key(0x2192, 1) + key(0x2192, 0), '\u001b']) === '→' && pressed([key(0x2192, 1) + key(0x2192, 0), '\u001b', 'a']) === '→ Alt+a' &&
      pressed(['\u001b', 'a']) === 'Esc a', show(pressed([key(0x2192, 1) + key(0x2192, 0), '\u001b', 'a'])));
  const loose = {
    Esc: '\u001b', 'Alt+Esc': '\u001b\u001b', Borrar: '\u007f', 'Alt+Borrar': '\u001b\u007f', 'Alt+[': '\u001b[', 'Alt+O': '\u001bO', 'Alt+]': '\u001b]',
    'Alt+X': '\u001bX', 'Alt+m': '\u001bm', 'Alt+ñ': '\u001bñ', '[A': '\u001b[A',
  };
  for (const [agent, input] of Object.entries({ Codex: CODEX_INPUT, Antigravity: ANTIGRAVITY_INPUT })) {
    const wrong = Object.entries(loose).filter(([name, data]) => {
      const keyboard = on(input);
      return pressed([data, '→', data, 'a', data, data, 'b'].map((each) => keyboard.encode(each))) !== `${name} → ${name} a ${name} ${name} b`;
    });
    check(`TK ${agent}: Esc, Alt con una tecla y las flechas llegan igual antes y después de un símbolo`, wrong.length === 0, show(wrong));
  }
  // Como los da la consola de lo escrito tal cual, sin ninguna de estas teclas antes (medido el 19-12-2026). Alt+Esc
  // va como la manda Windows Terminal, y la consola no la entrega (es un atajo de Windows): nada la manda.
  const measured = { Esc: ['\u001b', '27;1;27', 0], 'Alt+Esc': ['\u001b\u001b', '27;1;27', 2], 'Alt+Borrar': ['\u001b\u007f', '8;14;8', 2], 'Alt+[': ['\u001b[', '0;0;91', 2] };
  const unlike = Object.entries(measured).filter(([, [data, id, state]]) =>
    on(CODEX_INPUT).encode(data) !== `${OPENER}\u001b[${id};1;${state};1_\u001b[${id};0;${state};1_`);
  check('TK Esc, Alt+Esc y Alt+Borrar son las teclas de siempre, con su código y su posición (medido)', unlike.length === 0,
    show(unlike.map(([name, [data]]) => [name, on(CODEX_INPUT).encode(data)])));

  // --- cuándo: la consola tiene que avisar que las acepta ---
  const sent = `${PS}→\n✓${PE}`;
  const quiet = new WindowsKeyboard(CODEX_INPUT.windowsKeys, 'win32');
  check('TK antes del aviso de la consola, todo como siempre', quiet.encode(sent) === sent && quiet.encode('\u001b') === '\u001b');
  quiet.watch('\u001b[?25l\u001b[2J\u001b[m\u001b[Halgo \u001b[?1004h\u001b[?2004h');
  check('TK una consola que no avisa (las de antes) no recibe teclas: las escribiría como texto', quiet.encode(sent) === sent);
  quiet.watch('mas\u001b[?90');
  check('TK control: el aviso partido todavía no cuenta', quiet.encode(sent) === sent);
  quiet.watch('01h y sigue');
  check('TK el aviso partido entre dos trozos de salida se reconoce', quiet.encode(sent) !== sent);
  quiet.watch('\u001b[2J mucho mas texto');
  check('TK y queda para todo el proceso', quiet.encode(sent) !== sent);
  for (const platform of ['darwin', 'linux']) {
    const elsewhere = new WindowsKeyboard(CODEX_INPUT.windowsKeys, platform);
    elsewhere.watch(ACCEPTS);
    check(`TK en ${platform} no se toca nada, aunque una CLI escriba ese aviso`, elsewhere.encode(sent) === sent && elsewhere.encode('\u001b') === '\u001b');
  }

  // --- quién ---
  check('TK lo piden Codex, con los saltos, y Antigravity, sin ellos',
    same(CODEX_INPUT.windowsKeys, { newlines: true }) && same(ANTIGRAVITY_INPUT.windowsKeys, { newlines: false }));
  check('TK Claude Code, OpenCode y Pi, que ya reciben todo, no: byte por byte lo de siempre',
    [CLAUDE_CODE_INPUT, OPENCODE_INPUT, PI_INPUT].every((input) => input.windowsKeys === undefined && on(input).encode(sent) === sent && on(input).encode('\u001b') === '\u001b'));
  // Este chequeo no carga node-pty: que la pty pase por aquí se mira en el fuente.
  const source = async (file) => (await readFile(path.join(import.meta.dirname, '..', 'src', file), 'utf8')).replace(/\r/g, '').replace(/\/\*[^]*?\*\/|\/\/.*/g, '');
  const pty = await source('pty-session.ts');
  check('TK la pty mira su salida y convierte todo lo que escribe',
    /onData\(\(chunk\) => \{\s*this\.keyboard\.watch\(chunk\);/.test(pty) && same(pty.match(/this\.pty\.write\([^\n]*/g), ['this.pty.write(this.keyboard.encode(data));']) &&
      /new WindowsKeyboard\(options\.windowsKeys, process\.platform\)/.test(pty), show(pty.match(/this\.pty\.write\([^\n]*/g)));
  check('TK y el registro le pasa lo que declara la CLI de la pestaña', /windowsKeys: adapter\?\.input\.windowsKeys,/.test(await source('terminal-registry.ts')));
}

// ---------------------------------------------------------------------------
// La ruta del árbol de archivos en el cuadro (§6.4)
// ---------------------------------------------------------------------------

{
  const show = (value) => JSON.stringify(value);
  const path = '"D:\\Mi App\\src\\a.ts"';
  const put = (text, start, end = start) => insertPathAtCursor(text, start, end, path);

  const empty = put('', 0);
  check('en un cuadro vacío: la ruta y un espacio para seguir escribiendo',
    empty.text === `${path} ` && empty.caret === empty.text.length, show(empty));
  check('al final, pegada a una palabra: un espacio antes', put('mira', 4).text === `mira ${path} `, show(put('mira', 4)));
  check('al final, después de un espacio: sin otro', put('mira ', 5).text === `mira ${path} `, show(put('mira ', 5)));
  const twice = insertPathAtCursor(empty.text, empty.caret, empty.caret, '"b"');
  check('dos rutas seguidas quedan separadas', twice.text === `${path} "b" `, show(twice));
  check('justo después de una comilla, también separadas', put('"a"', 3).text === `"a" ${path} `, show(put('"a"', 3)));
  const middle = put('abcd', 2);
  check('en medio de una palabra: un espacio a cada lado y el cursor después de la ruta',
    middle.text === `ab ${path} cd` && middle.caret === `ab ${path} `.length, show(middle));
  check('antes de un espacio: sin otro después', put('mira y', 4).text === `mira ${path} y`, show(put('mira y', 4)));
  check('antes de una coma: sin espacio después', put('mira, y', 4).text === `mira ${path}, y`, show(put('mira, y', 4)));
  check('entre paréntesis: sin espacios', put('()', 1).text === `(${path})`, show(put('()', 1)));
  check('con texto seleccionado: la ruta lo reemplaza', put('cambia ESTO por', 7, 11).text === `cambia ${path} por`,
    show(put('cambia ESTO por', 7, 11)));
  check('un cursor fuera del texto cae al final', put('ab', 99).text === `ab ${path} `, show(put('ab', 99)));
}

// ---------------------------------------------------------------------------
// "Al cuadro": una nota en el cuadro de la pestaña activa (hito 50, §6.6.2)
// ---------------------------------------------------------------------------

{
  const show = (value) => JSON.stringify(value);
  const apply = (current, note) => {
    const insertion = noteTextInsertion(current, note);
    return insertion === null ? current : current.slice(0, insertion.from) + insertion.inserted;
  };
  check('en un cuadro vacío, el texto de la nota tal cual', apply('', 'el botón se corta') === 'el botón se corta');
  check('con algo escrito: al final, después de una línea en blanco',
    apply('mira esto', 'el botón se corta') === 'mira esto\n\nel botón se corta', show(apply('mira esto', 'el botón se corta')));
  check('los espacios y saltos que sobraban al final no se acumulan',
    apply('mira esto  \n\n\n', 'nota') === 'mira esto\n\nnota', show(apply('mira esto  \n\n\n', 'nota')));
  check('la nota pierde las líneas en blanco de los bordes, no la sangría ni las de adentro',
    apply('', '\n\n  - uno\n\n  - dos\n\n') === '  - uno\n\n  - dos', show(apply('', '\n\n  - uno\n\n  - dos\n\n')));
  check('una nota sin texto no toca lo escrito', noteTextInsertion('hola ', '  \n ') === null);
  const insertion = noteTextInsertion('a \n', 'b');
  check('lo que se reemplaza empieza donde termina lo escrito', insertion?.from === 1 && insertion.inserted === '\n\nb', show(insertion));

  // El peso sale del base64 sin decodificarlo: con 0, 1 y 2 signos de relleno.
  const sizes = [14, 15, 16].map((length) => {
    const bytes = Buffer.alloc(length, 7);
    return parseDataUrl(`data:image/png;base64,${bytes.toString('base64')}`)?.bytes === length;
  });
  check('una imagen de la nota: su tipo, sus datos y su peso exacto', sizes.every(Boolean), show(sizes));
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const pngUrl = `data:image/png;base64,${png.toString('base64')}`;
  const parsed = parseDataUrl(pngUrl);
  check('los datos son los de la imagen, byte a byte',
    parsed?.mediaType === 'image/png' && Buffer.from(parsed.base64, 'base64').equals(png));
  check('algo que no es un data URL en base64 no es una imagen',
    parseDataUrl('data:image/png,xyz') === null && parseDataUrl('hola') === null &&
      parseDataUrl('data:image/png;base64,***') === null);

  const jpgUrl = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64')}`;
  const images = [
    { imageId: 'a', mediaType: 'image/png', bytes: png.length },
    { imageId: 'b', mediaType: 'image/png', bytes: png.length },
    { imageId: 'c', mediaType: 'image/jpeg', bytes: 4 },
  ];
  const ready = noteImagesForComposer(images, { a: pngUrl, b: null, c: jpgUrl }, (index) => `Imagen ${index + 1}`);
  check('van las que el navegador tiene, en el orden de la nota; la que la PC ya no encuentra, no',
    ready.map((entry) => `${entry.name}:${entry.mediaType}:${entry.bytes}`).join(',') === `Imagen 1:image/png:${png.length},Imagen 3:image/jpeg:4`,
    show(ready.map((entry) => entry.name)));
  check('cada una lleva su data URL para la miniatura', ready[0]?.dataUrl === pngUrl && ready[1]?.dataUrl === jpgUrl);
  check('el botón espera a que estén todas: una sin pedir todavía lo frena, una que no está ya no',
    !noteImagesReady(images, { a: pngUrl, b: null }) && noteImagesReady(images, { a: pngUrl, b: null, c: pngUrl }) &&
      noteImagesReady([], {}));
}

// ---------------------------------------------------------------------------
// Ctrl+V en una consola del pie (§5.2)
// ---------------------------------------------------------------------------

{
  // Lo que xterm convierte en `^V` es la tecla 86 con Ctrl y nada mas.
  const key = (overrides = {}) => ({ keyCode: 86, ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, ...overrides });
  check('Ctrl+V es el pegado de la consola', isConsolePasteKey(key()));
  check('Ctrl+Shift+V no: ese ya lo pega el navegador', !isConsolePasteKey(key({ shiftKey: true })));
  check('AltGr+V (Ctrl+Alt en Windows) no es un pegado', !isConsolePasteKey(key({ altKey: true })));
  check('V sola, Cmd+V u otra letra con Ctrl, tampoco',
    !isConsolePasteKey(key({ ctrlKey: false })) &&
      !isConsolePasteKey(key({ metaKey: true })) &&
      !isConsolePasteKey(key({ keyCode: 67 })));
  check('decide el equipo del navegador: Windows si, macOS, Linux y Android no',
    isWindowsClient('Win32') && isWindowsClient('Windows') &&
      !isWindowsClient('MacIntel') && !isWindowsClient('Linux x86_64') && !isWindowsClient('Linux armv8l') && !isWindowsClient(''));
}

// ---------------------------------------------------------------------------
// Las preferencias de la ventana, en la cookie del equipo
// ---------------------------------------------------------------------------

{
  const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  const show = (map) => JSON.stringify([...map]);
  const today = new Map([
    ['agent-workbench.locale', 'es'],
    ['agent-workbench.sound-volume', '0.35'],
    ['agent-workbench.sound', 'on'],
    ['agent-workbench.theme', 'dark'],
    ['agent-workbench.thread-font', 'l'],
    ['agent-workbench.notes-font', 'm'],
    ['agent-workbench.panel-width', '640'],
    ['agent-workbench.files.hidden', 'true'],
    ['agent-workbench.notes-active', '3f2a9c1b-6519-41de-ac8e-2a2e6a94c4ce'],
  ]);
  const encoded = encodePrefsCookie(today);
  const header = `otra=1; ${PREFS_COOKIE}=${encoded}; ${TOKEN_COOKIE}=abc`;
  check('ida y vuelta: las preferencias de hoy vuelven iguales, entre otras cookies',
    encoded !== null && same(readPrefsCookie(header), today), show(readPrefsCookie(header)));
  check('el valor no trae nada que corte una cookie', encoded !== null && !/[;,\s]/.test(encoded));
  check('solo entran las claves de la app',
    same(readPrefsCookie(`${PREFS_COOKIE}=${encodePrefsCookie(new Map([['otra.clave', 'x'], ['agent-workbench.locale', 'es']]))}`),
      new Map([['agent-workbench.locale', 'es']])));
  check('sin la cookie, ninguna', readPrefsCookie('otra=1; y=2').size === 0 && readPrefsCookie('').size === 0);
  // La sugerencia de apoyar el proyecto (§6.28): una vez por version, guardada con las preferencias.
  check('apoyo: sin nada guardado se muestra; con la misma version no; con otra, si',
    shouldShowSupportNotice(null, '0.4.0') && !shouldShowSupportNotice('0.4.0', '0.4.0') && shouldShowSupportNotice('0.3.1', '0.4.0'));
  check('apoyo: lo guardado tiene forma de version',
    parseStoredSupportNotice('0.4.0') === '0.4.0' && parseStoredSupportNotice('dev') === 'dev' &&
      parseStoredSupportNotice('') === null && parseStoredSupportNotice('x'.repeat(41)) === null && parseStoredSupportNotice('a b') === null);
  check('apoyo: la clave entra en la cookie de preferencias',
    readPrefsCookie(`${PREFS_COOKIE}=${encodePrefsCookie(new Map([[SUPPORT_NOTICE_STORAGE_KEY, '0.4.0']]))}`).get(SUPPORT_NOTICE_STORAGE_KEY) === '0.4.0');
  const rootPkg = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'));
  check('apoyo: el funding del package.json es la direccion de la app', rootPkg.funding?.url === SUPPORT_URL, String(rootPkg.funding?.url));
  // La estrella (§6.28, 22-12-2026): el cartel la pide hasta que alguien abre GitHub desde la app.
  check('estrella: solo cuenta un "true" guardado; con otra cosa se vuelve a pedir',
    parseStoredStarOpened('true') === true && ['', 'false', '1', 'TRUE', 'true '].every((raw) => parseStoredStarOpened(raw) === null));
  const buildNpm = await readFile(new URL('../../../scripts/build-npm.mjs', import.meta.url), 'utf8');
  check('estrella: la direccion es la del repositorio que publica el paquete', buildNpm.includes(`const REPO_URL = '${REPO_URL}';`), String(REPO_URL));
  {
    const webImport = (file) => tsImport(`../../web/src/${file}`, {
      parentURL: import.meta.url,
      tsconfig: fileURLToPath(new URL('../../web/tsconfig.json', import.meta.url)),
    });
    const { SupportNotice, StarLink } = await webImport('SupportNotice.tsx');
    const { ShortcutsDialog } = await webImport('ShortcutsDialog.tsx');
    const webRequire = createRequire(new URL('../../web/src/SupportNotice.tsx', import.meta.url));
    const { createElement } = webRequire('react');
    const { renderToStaticMarkup } = webRequire('react-dom/server');
    const before = { document: globalThis.document, window: globalThis.window };
    let cookie = '';
    // Una ventana con estas preferencias en la cookie, y nada en su `localStorage`.
    const openWindow = (prefs) => {
      cookie = `${PREFS_COOKIE}=${encodePrefsCookie(new Map(prefs))}`;
      globalThis.document = { get cookie() { return cookie; }, set cookie(line) { cookie = line.split(';')[0]; } };
      globalThis.window = { localStorage: { getItem: () => null, setItem() {} } };
    };
    const notice = () => renderToStaticMarkup(createElement(SupportNotice));
    const asks = (markup) => ({ star: markup.includes(`href="${REPO_URL}"`), donate: markup.includes(`href="${SUPPORT_URL}"`) });
    try {
      openWindow([[SUPPORT_NOTICE_STORAGE_KEY, '0.4.0']]);
      const first = notice();
      check('estrella: el cartel pide la estrella primero, y la donacion sigue al lado',
        asks(first).star && asks(first).donate && first.indexOf(REPO_URL) < first.indexOf(SUPPORT_URL), first);
      openWindow([[SUPPORT_NOTICE_STORAGE_KEY, 'dev']]);
      check('estrella: con la version ya mostrada no hay cartel', notice() === '', notice());

      openWindow([[SUPPORT_NOTICE_STORAGE_KEY, '0.4.0']]);
      let closed = 0;
      StarLink({ onOpen: () => { closed += 1; } }).props.onClick();
      check('estrella: abrir GitHub se recuerda en la cookie de preferencias, y avisa para cerrar el cartel',
        closed === 1 && readPrefsCookie(cookie).get(STAR_OPENED_STORAGE_KEY) === 'true' && readPrefsCookie(cookie).get(SUPPORT_NOTICE_STORAGE_KEY) === '0.4.0', cookie);
      const later = notice();
      check('estrella: desde ahi el cartel no la vuelve a pedir, y es el de la donacion de siempre',
        !asks(later).star && asks(later).donate, later);
      const dialog = renderToStaticMarkup(createElement(ShortcutsDialog, { agent: null, onClose() {} }));
      check('estrella: el dialogo de atajos ofrece las dos siempre', asks(dialog).star && asks(dialog).donate);
      const noticeSource = await readFile(new URL('../../web/src/SupportNotice.tsx', import.meta.url), 'utf8');
      check('estrella: en el cartel, abrir GitHub tambien lo cierra', /<StarLink className="banner-support-link" onOpen=\{close\} \/>/.test(noticeSource));
    } finally {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete globalThis[key];
        else globalThis[key] = value;
      }
    }
  }
  check('ilegible o con otra forma, ninguna',
    readPrefsCookie(`${PREFS_COOKIE}=%7Bno-json`).size === 0 &&
      readPrefsCookie(`${PREFS_COOKIE}=${encodeURIComponent('["es"]')}`).size === 0 &&
      readPrefsCookie(`${PREFS_COOKIE}=${encodeURIComponent('"es"')}`).size === 0);
  // Otra pagina de 127.0.0.1 puede escribirla: se leen solo claves y textos con forma.
  const hostile = readPrefsCookie(`${PREFS_COOKIE}=${encodeURIComponent(JSON.stringify({
    locale: 'es', __proto__x: 'a', 'Mayus': 'b', 'con espacio': 'c', volumen: 3, largo: 'x'.repeat(201),
  }))}`);
  check('de una cookie ajena, solo lo que tiene forma de preferencia', same(hostile, new Map([['agent-workbench.locale', 'es']])), show(hostile));
  const huge = new Map(Array.from({ length: 40 }, (_, i) => [`agent-workbench.clave-${i}`, 'x'.repeat(150)]));
  check('pasado el tope no se escribe: quedan en localStorage', encodePrefsCookie(huge) === null);
  const line = prefsCookieLine('abc');
  check('la línea: todo el equipo y cualquier puerto, 400 días, SameSite=Strict, legible desde la página',
    line === `${PREFS_COOKIE}=abc; Path=/; Max-Age=34560000; SameSite=Strict` && !/Domain|HttpOnly/i.test(line), line);
  check('no choca con las cookies del servidor', PREFS_COOKIE !== TOKEN_COOKIE && PREFS_COOKIE !== DEVICE_COOKIE);
}


// S52. Hito 52: el envio del cuadro sacado del socket (`submit-message.ts`) arma
// las mismas piezas que `buildSubmissionWrites`, con las mismas guardas, para
// el cuadro y para el reloj de los mensajes programados.
{
  const { prepareSubmit, runSubmit } = await import('../src/submit-message.ts');
  const { CLAUDE_CODE_INPUT } = await import('../src/agents/claude-code/index.ts');
  const { codexInput } = await import('../src/agents/codex/index.ts');
  const { PI_INPUT } = await import('../src/agents/pi/index.ts');
  const { ANTIGRAVITY_INPUT } = await import('../src/agents/antigravity/index.ts');
  const { OPENCODE_INPUT } = await import('../src/agents/opencode/index.ts');
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const NOW = 1_000_000;

  /** Una pestana de mentira: la fila corre el trabajo en el acto y anota cada pieza. */
  function fake({ input, adapter = null, blind = false, openTool = false, waitingFor = null, activity = 'idle', sessionId = 's1', screen = null, launchedAt = NOW - 60_000, drop = false, stopAfter = null } = {}) {
    const log = [];
    // Lo que se anoto para la burbuja, entero: las rutas de sus imagenes no viajan en `log`.
    const noted = [];
    const deps = {
      adapterOf: () => adapter,
      inputOf: () => input,
      launchedAtOf: () => launchedAt,
      activityOf: () => activity,
      sessionIdOf: () => sessionId,
      watchScreen: () => (screen === null ? null : { lines: () => screen, dispose: () => undefined }),
      noteSubmitted: (_t, fullText) => log.push(['noteSubmitted', fullText]),
      conversations: {
        isBlindToApprovals: () => blind,
        getWaitingFor: () => waitingFor,
        hasOpenToolCall: () => openTool,
        checkOpenToolCall: async () => openTool,
        checkWaitingFor: async () => waitingFor,
        noteQueued: (_t, queued) => {
          log.push(['noteQueued', queued.text, queued.images]);
          noted.push(queued);
        },
        noteSent: (_t, sent) => {
          log.push(['noteSent', sent.text, sent.images]);
          noted.push(sent);
        },
      },
      queuedSubmits: { note: (_t, noted) => log.push(['queuedSubmit', noted]) },
      enqueue: async (_t, job, options) => {
        if (drop) {
          options?.onDropped?.();
          return;
        }
        await job({
          writePieces: async (pieces, gapMs, write, guard, writeOptions) => {
            log.push(['writePieces', gapMs, writeOptions?.startAfterMs ?? 0]);
            let accepted = 0;
            for (const piece of pieces) {
              if (stopAfter !== null && accepted >= stopAfter) return 'interrupted';
              if (guard !== undefined && !(await guard(pieces.slice(0, accepted)))) return 'blocked';
              if (!write(piece)) return 'refused';
              accepted += 1;
            }
            return 'written';
          },
        });
      },
      now: () => NOW,
    };
    return { deps, log, noted };
  }
  const caps = (over = {}) => ({ permissionCycle: null, waitingBlocksSubmit: false, ...over });
  const send = async (world, textToSend, imagePaths = [], extra = {}) => {
    const written = [];
    const plan = prepareSubmit(world.deps, 't1');
    if ('refusal' in plan) return { refusal: plan.refusal, written };
    const result = await runSubmit(world.deps, plan, {
      text: textToSend,
      imageCount: imagePaths.length,
      send: extra.send ?? true,
      prepare: async () => (extra.prepareFails ? null : { fullText: textToSend, imagePaths }),
      write: (piece) => {
        written.push(piece);
        world.log.push(['piece']);
        return true;
      },
      onWritten: (outcome) => world.log.push(['onWritten', outcome]),
    });
    return { result, written };
  };

  const inputs = { claude: CLAUDE_CODE_INPUT, codex: codexInput('win32'), pi: PI_INPUT, antigravity: ANTIGRAVITY_INPUT, opencode: OPENCODE_INPUT };
  const text = 'Revisa el PR:\nlinea dos con ESC \u001b[201~ adentro';
  const different = [];
  for (const [name, input] of Object.entries(inputs)) {
    const images = input.imageReference === null ? [] : ['C:\\tmp\\uno.png', 'C:\\tmp\\dos.png'];
    for (const sendFlag of [true, false]) {
      const world = fake({ input });
      const { result, written } = await send(world, text, images, { send: sendFlag });
      const expected = buildSubmissionWrites(text, images, input, { send: sendFlag });
      if (result?.kind !== 'written' || !same(written, expected)) different.push(`${name} send=${sendFlag}`);
    }
  }
  check('S52 las mismas piezas que buildSubmissionWrites, con y sin Enter, para las cinco CLIs', same(different, []), different.join(', '));

  {
    const world = fake({ input: inputs.codex, launchedAt: NOW - 1000 });
    await send(world, 'hola');
    const writes = world.log.find((entry) => entry[0] === 'writePieces');
    check('S52 la separacion entre piezas y la espera del arranque de Codex (3 s, a 1 s de lanzar: 2 s)',
      writes?.[1] === inputs.codex.pieceGapMs && writes?.[2] === 2000, JSON.stringify(writes));
    check('S52 noteSubmitted antes de la primera pieza',
      world.log.findIndex((entry) => entry[0] === 'noteSubmitted') < world.log.findIndex((entry) => entry[0] === 'piece'));
  }
  {
    const firstScreenBusy = fake({
      input: inputs.codex,
      adapter: { label: 'Codex', capabilities: caps({ waitingBlocksSubmit: true }), status: null },
      sessionId: '',
      activity: 'unknown',
      screen: ['Esc to interrupt'],
    });
    const { result, written } = await send(firstScreenBusy, 'Analiza la imagen', ['C:\\tmp\\cold.png']);
    check('S52 una sesion sin id solo acepta una pantalla claramente libre antes de pegar',
      result?.kind === 'blocked' && result.starting && written.length === 0, JSON.stringify({ result, written }));
  }
  {
    const adapter = { label: 'Codex', capabilities: caps(), status: null };
    const world = fake({ input: inputs.codex, adapter, blind: true, openTool: true });
    const { refusal, written } = await send(world, 'hola');
    check('S52 sin estado y con una herramienta abierta: rechazado antes de encolar, sin escribir',
      refusal?.key === 'openToolSubmit' && written.length === 0, JSON.stringify(refusal));
  }
  {
    let activity = 'idle';
    const adapter = { label: 'Codex', capabilities: caps({ waitingBlocksSubmit: true }), status: { refresh: async () => { activity = 'waiting'; } } };
    const world = fake({ input: inputs.codex, adapter, blind: true });
    world.deps.activityOf = () => activity;
    const { result, written } = await send(world, 'hola');
    check('Codex relee el permiso antes de pegar y no escribe', result?.kind === 'blocked' && result.waitingNow && !result.unknownActivity && written.length === 0);
  }
  {
    const adapter = { label: 'Codex', capabilities: caps({ waitingBlocksSubmit: true }), status: { refresh: async () => undefined } };
    const world = fake({ input: inputs.codex, adapter, blind: true, activity: 'unknown' });
    const { result, written } = await send(world, 'hola');
    check('Codex no escribe si la pantalla viva no se reconoce', result?.kind === 'blocked' && result.unknownActivity && !result.waitingNow && written.length === 0);
  }
  {
    const adapter = { label: 'Codex', capabilities: caps({ waitingBlocksSubmit: true }), status: {} };
    for (const screen of [[], ['Confirm an unfamiliar prompt', 'Press enter to continue']]) {
      const world = fake({ input: inputs.codex, adapter, sessionId: '', screen });
      const { result, written } = await send(world, 'hola');
      check('Codex sin sesion no escribe en una pantalla desconocida', result?.kind === 'blocked' && result.unknownActivity && written.length === 0);
    }
    const world = fake({ input: inputs.codex, adapter, sessionId: '', screen: ['› Ask Codex to do anything', '? for shortcuts'] });
    const { result } = await send(world, 'hola');
    check('Codex sin sesion admite el cuadro reconocido', result?.kind === 'written');
    const waiting = fake({ input: inputs.codex, adapter, sessionId: '', screen: ['tab to add notes | enter to submit answer | esc to interrupt'] });
    const blocked = await send(waiting, 'hola');
    check('Codex sin sesion identifica la pregunta sin atribuirla a una herramienta',
      blocked.result?.kind === 'blocked' && blocked.result.waitingNow && !blocked.result.unknownActivity && blocked.written.length === 0);
  }
  {
    const adapter = { label: 'Codex', capabilities: caps({ waitingBlocksSubmit: true }), status: {} };
    const world = fake({ input: inputs.codex, adapter, sessionId: '' });
    world.deps.watchScreen = () => ({
      lines: () => world.log.some((entry) => entry[0] === 'piece')
        ? ['› C:\\tmp\\uno.png', 'Waiting for startup · esc cancel']
        : ['› Ask Codex to do anything', '? for shortcuts'],
      dispose: () => undefined,
    });
    const { result, written } = await send(world, 'describe la imagen', ['C:\\tmp\\uno.png']);
    check('Codex detiene el texto y Enter si el arranque espera tras pegar la imagen',
      result?.kind === 'blocked' && result.starting && written.length === 1);
  }
  /*
    23-12-2026 (§10.27): con una linea de estado propia, o con un mensaje mas alto
    que la pantalla, debajo de la caja no queda nada que se conozca. Con algo ya
    escrito, lo que dice que es la caja es lo que se ve en ella.
  */
  {
    const { CODEX_FOOTER_SCREENS: F, CODEX_DIALOG_SCREENS: D } = await import('./fixtures/codex-footer-screens.mjs');
    const { codexScreenStatus } = await import('../src/agents/codex/screen-status.ts');
    const adapter = { label: 'Codex', capabilities: caps({ waitingBlocksSubmit: true }), status: {} };
    /**
     * Codex de mentira: `screens[n]` es lo que se ve con n piezas escritas (o una funcion de cuantas esperas van, si
     * cambia sola), y `torn` cuantas lecturas de esa pantalla salen a medio dibujar.
     */
    const codex = ({ sessionId = 's1', screens, torn = 0, input = inputs.codex }) => {
      const world = fake({ input, adapter, sessionId });
      let bad = torn;
      const waits = [];
      const now = () => {
        const screen = screens[Math.min(world.log.filter((entry) => entry[0] === 'piece').length, screens.length - 1)];
        return typeof screen === 'function' ? screen(waits.length) : screen;
      };
      const blank = { lines: Array(20).fill(''), clean: Array(20).fill('') };
      const look = () => (world.log.some((entry) => entry[0] === 'piece') && bad > 0 ? (bad -= 1, blank) : now());
      world.deps.activityOf = () => codexScreenStatus(look().lines).activity;
      world.deps.watchScreen = () => ({ lines: async () => look().lines, linesWithoutFaint: async () => look().clean, dispose: () => undefined });
      // Solo las de la guarda: antes de pegar tambien espera, menos, quien mira si la caja tiene algo escrito.
      world.deps.wait = async (ms) => { if (ms === 100) waits.push(ms); };
      return Object.assign(world, { waits });
    };
    const LINES = Array.from({ length: 40 }, (_, index) => `linea ${index + 1}`).join('\n');
    const ENTER = buildSubmissionWrites('x', [], inputs.codex).at(-1);
    check('Q1 (control) escribiendo con esa linea de estado la pantalla no se reconoce, y con la caja vacia si',
      codexScreenStatus(F.own74.typed.lines).activity === 'unknown' && codexScreenStatus(F.own74.empty.lines).activity === 'idle' && codexScreenStatus(F.own74.typedTall.lines).activity === 'unknown');
    for (const sessionId of ['s1', '']) {
      const where = sessionId === '' ? 'nueva' : 'con conversacion';
      const own = codex({ sessionId, screens: [F.own74.empty, F.own74.typed] });
      const sent = await send(own, 'hola que tal');
      check(`Q2 ${where}: con una linea de estado propia, el Enter sale porque la caja muestra lo pegado`,
        sent.result?.kind === 'written' && sent.written.at(-1) === ENTER && own.waits.length === 0, JSON.stringify(sent));
      const tall = await send(codex({ sessionId, screens: [F.long45.empty, F.long45.typedTall] }), LINES.split('\n').slice(0, 36).join('\n'));
      check(`Q2 ${where}: un mensaje mas alto que la pantalla`, tall.result?.kind === 'written' && tall.written.at(-1) === ENTER, JSON.stringify(tall.result));
      const foreign = codex({ sessionId, screens: [F.own74.empty, F.own74.typed] });
      const stopped = await send(foreign, 'otra cosa muy distinta');
      check(`Q3 ${where}: si lo que se ve no es lo pegado, el Enter no sale`,
        stopped.result?.kind === 'blocked' && stopped.result.unknownActivity && stopped.written.length === 1 && !stopped.written.includes(ENTER), JSON.stringify(stopped));
      const insisted = foreign.waits.reduce((sum, ms) => sum + ms, 0);
      check(`Q3 ${where}: insiste un par de segundos, y no mas`, insisted >= 1_000 && insisted <= 3_000, `${insisted} ms`);
      const theirs = codex({ sessionId, screens: [F.own74.typed] });
      const draft = await send(theirs, 'hola que tal');
      check(`Q4 ${where}: antes de la primera pieza no alcanza: lo que hay en la caja es del usuario`,
        draft.result?.kind === 'blocked' && draft.result.unknownActivity && draft.written.length === 0 && theirs.waits.length === 0, JSON.stringify({ draft, waits: theirs.waits }));
      const dialog = await send(codex({ sessionId, screens: [F.own74.empty, D.inline74.rename] }), 'hola que tal');
      check(`Q5 ${where}: un dialogo que se abrio despues de pegar`, dialog.result?.kind === 'blocked' && dialog.written.length === 1, JSON.stringify(dialog));
      // Uno centrado deja la caja a la vista: un "1" de lo pegado elegia "Yes, continue anyway" en el de acceso completo.
      const floating = await send(codex({ sessionId, screens: [D.floating120.fullaccess] }), '120: hola que tal');
      check(`Q5 ${where}: con el de acceso completo flotando sobre la conversacion no se escribe nada`, floating.written.length === 0 && floating.result?.kind !== 'written', JSON.stringify(floating));
      const late = await send(codex({ sessionId, screens: [F.short74.empty, D.floating90.fullaccess] }), 'hola que tal');
      check(`Q5 ${where}: y si se abrio despues de pegar, el Enter no sale`, late.result?.kind === 'blocked' && late.result.waitingNow && late.written.length === 1, JSON.stringify(late));
      // La marca de un mensaje ya mandado va atenuada: uno igual, arriba de un dialogo, no es la caja.
      const again = { lines: ['› hola que tal', '', '  Press any key'], clean: ['  hola que tal', '', '  Press any key'] };
      const twice = await send(codex({ sessionId, screens: [F.own74.empty, again] }), 'hola que tal');
      check(`Q5 ${where}: ni con el mismo mensaje ya mandado a la vista`, twice.result?.kind === 'blocked' && twice.written.length === 1, JSON.stringify(twice));
      const half = codex({ sessionId, screens: [F.short74.empty, F.short74.typed], torn: 6 });
      const redrawn = await send(half, 'hola que tal');
      check(`Q6 ${where}: una lectura a medio dibujar con algo ya escrito no lo deja sin mandar`,
        redrawn.result?.kind === 'written' && redrawn.written.at(-1) === ENTER && half.waits.length > 0, JSON.stringify({ redrawn, waits: half.waits }));
    }
    /*
      Con la PC ocupada Codex dibuja lo pegado letra por letra, y mientras arranca no hay ningun pie: 26 lineas tardaron
      17 s atadas a un procesador (medido). Frenar a los dos segundos dejaba el mensaje en su caja, sin mandar.
    */
    const drawn = (text, perLetter) => (waited) => {
      const lines = ['  >_ OpenAI Codex (v0.172.0)', '     ~\\Projects\\web', '', ...`› ${text.slice(0, 1 + Math.floor(waited / perLetter))}`.split('\n')];
      return { lines, clean: lines };
    };
    for (const sessionId of ['s1', '']) {
      const slow = codex({ sessionId, screens: [F.short74.empty, drawn(LINES, 5)] });
      const late = await send(slow, LINES);
      check(`Q9 ${sessionId === '' ? 'nueva' : 'con conversacion'}: dibujado de a una letra cada medio segundo, se espera y el Enter sale`,
        late.result?.kind === 'written' && late.written.at(-1) === ENTER && slow.waits.length > 60, JSON.stringify({ kind: late.result?.kind, waits: slow.waits.length }));
    }
    const stuck = codex({ screens: [F.short74.empty, (waited) => drawn(LINES, 5)(Math.min(waited, 30))] });
    const half = await send(stuck, LINES);
    check('Q9 si deja de avanzar, se frena un par de segundos despues', half.result?.kind === 'blocked' && half.written.length === 1 && stuck.waits.length > 40 && stuck.waits.length < 60, `${stuck.waits.length} esperas`);
    const spinning = codex({ screens: [F.short74.empty, (waited) => ({ lines: [`  ${'⠋⠙⠹⠸'[waited % 4]} algo que no se conoce`], clean: [`  ${'⠋⠙⠹⠸'[waited % 4]} algo que no se conoce`] })] });
    const endless = await send(spinning, 'hola que tal');
    check('Q9 una pantalla que no se conoce y no para de moverse no lo deja esperando para siempre',
      endless.result?.kind === 'blocked' && endless.written.length === 1 && spinning.waits.length >= 200 && spinning.waits.length <= 600, `${spinning.waits.length} esperas`);
    const waiting = codex({ screens: [F.own74.empty, { lines: ['  Press enter to confirm or esc to cancel'], clean: [] }] });
    const asked = await send(waiting, 'hola que tal');
    check('Q5 un permiso que se abrio despues de pegar: espera, y sin mirar de nuevo', asked.result?.kind === 'blocked' && asked.result.waitingNow && waiting.waits.length === 0, JSON.stringify(asked));
    const image = { lines: ['› [Image #1]', '', '  GPT-6-Luna default · Context 100% left'], clean: ['› [Image #1]', '', '  GPT-6-Luna default · Context 100% left'] };
    const both = { lines: ['› [Image #1] que ves', '', '  GPT-6-Luna default · Context 100% left'], clean: ['› [Image #1] que ves', '', '  GPT-6-Luna default · Context 100% left'] };
    const pictured = await send(codex({ screens: [F.own74.empty, image, both] }), 'que ves', ['C:\\tmp\\uno.png']);
    check('Q7 con una imagen: la etiqueta, y despues la etiqueta y el texto', pictured.result?.kind === 'written' && pictured.written.length === 3, JSON.stringify(pictured));
    const gone = codex({ sessionId: '', screens: [F.own74.empty] });
    gone.deps.watchScreen = () => null;
    const blindly = await send(gone, 'hola que tal');
    check('Q8 una conversacion nueva sin pantalla que mirar: no se escribe', blindly.result?.kind === 'blocked' && blindly.result.unknownActivity && blindly.written.length === 0, JSON.stringify(blindly));
    const without = { ...inputs.codex, showsWritten: undefined };
    const strict = await send(codex({ input: without, screens: [F.own74.empty, F.own74.typed] }), 'hola que tal');
    check('Q8 una CLI que no lo declara se frena como siempre', strict.result?.kind === 'blocked' && strict.result.unknownActivity && strict.written.length === 1);
  }
  {
    const adapter = { label: 'Antigravity CLI', capabilities: caps({ permissionCycle: { approvesPendingOnCycle: true } }), status: {} };
    const world = fake({ input: inputs.antigravity, adapter, waitingFor: 'permission prompt' });
    const { refusal } = await send(world, 'hola');
    check('S52 una confirmacion abierta que aprobaria el Enter: rechazado', refusal !== undefined && refusal !== null);
  }
  {
    const input = { ...inputs.antigravity, startupDialog: /Do you trust/ };
    const adapter = { label: 'Antigravity CLI', capabilities: caps(), status: {} };
    const world = fake({ input, adapter, sessionId: '', screen: ['Do you trust the files in this folder?'] });
    const { result, written } = await send(world, 'hola');
    check('S52 el dialogo del arranque en pantalla: frenado sin escribir nada', result?.kind === 'blocked' && result.byDialog === true && written.length === 0,
      JSON.stringify(result));
  }
  {
    const adapter = { label: 'OpenCode', capabilities: caps({ waitingBlocksSubmit: true }), status: {} };
    const world = fake({ input: inputs.opencode, adapter, activity: 'waiting' });
    const { refusal } = await send(world, 'hola');
    check('S52 la espera que bloquea el cuadro (D12): rechazado', refusal !== undefined && refusal !== null);
  }
  {
    const adapter = { label: 'Pi', capabilities: caps(), status: {}, promptQueue: { source: 'app' }, queuedSubmits: {} };
    const world = fake({ input: inputs.pi, adapter, activity: 'busy' });
    await send(world, 'mensaje en cola', ['C:\\tmp\\uno.png']);
    const queued = world.log.find((entry) => entry[0] === 'noteQueued');
    check('S52 con la CLI trabajando y la cola de la app: se anota en cola con su texto y sus imagenes', same(queued, ['noteQueued', 'mensaje en cola', 1]), JSON.stringify(queued));
    check('S52 y lo que la CLI devolveria al interrumpir', world.log.some((entry) => entry[0] === 'queuedSubmit'));
    check('S52 la cola anota donde quedaron sus imagenes, para la burbuja (10-12-2026)',
      same(world.noted.map((each) => each.imagePaths), [['C:\\tmp\\uno.png']]), JSON.stringify(world.noted));
    check('S52 el acuse sale antes de las anotaciones',
      world.log.findIndex((entry) => entry[0] === 'onWritten') < world.log.findIndex((entry) => entry[0] === 'noteQueued'));
    const slash = fake({ input: inputs.pi, adapter, activity: 'busy' });
    await send(slash, '/model gpt');
    check('S52 un comando de barra no hace cola', !slash.log.some((entry) => entry[0] === 'noteQueued'));
  }
  // La burbuja "enviado" (§6.35.2): lo que no va a ninguna cola.
  {
    const notes = (world) => world.log.filter((entry) => entry[0] === 'noteSent' || entry[0] === 'noteQueued');
    const claude = { label: 'Claude Code', capabilities: caps(), status: {}, promptQueue: { source: 'session' }, queuedSubmits: {} };
    const idle = fake({ input: inputs.claude, adapter: claude, activity: 'idle' });
    await send(idle, 'corrige el titulo', ['C:\\tmp\\uno.png']);
    check('S53 con la CLI libre: "enviado", con su texto y sus imagenes, y nada en cola',
      same(notes(idle), [['noteSent', 'corrige el titulo', 1]]), JSON.stringify(notes(idle)));
    check('S53 "enviado" anota donde quedaron sus imagenes, para la burbuja (10-12-2026)',
      same(idle.noted.map((each) => each.imagePaths), [['C:\\tmp\\uno.png']]), JSON.stringify(idle.noted));
    check('S53 y despues del acuse del cuadro',
      idle.log.findIndex((entry) => entry[0] === 'onWritten') < idle.log.findIndex((entry) => entry[0] === 'noteSent'));
    const busy = fake({ input: inputs.claude, adapter: claude, activity: 'busy' });
    await send(busy, 'otro');
    check('S53 trabajando, con una CLI que escribe su cola: ni burbuja ni cola de la app (la CLI ya lo muestra en cola)',
      notes(busy).length === 0, JSON.stringify(notes(busy)));
    const pi = { label: 'Pi', capabilities: caps(), status: {}, promptQueue: { source: 'app' }, queuedSubmits: {} };
    const piIdle = fake({ input: inputs.pi, adapter: pi, activity: 'idle' });
    await send(piIdle, 'hola pi');
    check('S53 la CLI cuya cola lleva la app, libre: "enviado", no en cola', same(notes(piIdle), [['noteSent', 'hola pi', 0]]), JSON.stringify(notes(piIdle)));
    const codex = { label: 'Codex', capabilities: caps(), status: null };
    const codexBusy = fake({ input: inputs.codex, adapter: codex, activity: 'unknown' });
    await send(codexBusy, 'hola codex');
    check('S53 una CLI sin cola: siempre "enviado"', same(notes(codexBusy), [['noteSent', 'hola codex', 0]]), JSON.stringify(notes(codexBusy)));
    const slash = fake({ input: inputs.claude, adapter: claude, activity: 'idle' });
    await send(slash, '  /compact');
    const noEnter = fake({ input: inputs.claude, adapter: claude, activity: 'idle' });
    await send(noEnter, 'sin enter', [], { send: false });
    check('S53 ni un comando de barra ni lo escrito sin Enter dejan burbuja', notes(slash).length === 0 && notes(noEnter).length === 0);
  }
  {
    const world = fake({ input: inputs.claude, drop: true });
    const { result, written } = await send(world, 'hola');
    check('S52 descartado por una interrupcion antes de empezar: dropped, nada escrito', result?.kind === 'dropped' && written.length === 0);
    const failed = fake({ input: inputs.claude });
    const prep = await send(failed, 'hola', [], { prepareFails: true });
    check('S52 no se pudieron guardar los adjuntos: prepare-failed, nada escrito', prep.result?.kind === 'prepare-failed' && prep.written.length === 0);
    const empty = fake({ input: inputs.claude });
    const none = await send(empty, '   ');
    check('S52 un cuadro vacio no manda un Enter', none.result?.kind === 'nothing' && none.written.length === 0);
  }
  {
    const imagePath = 'C:\\tmp\\codex-partial.png';
    const full = buildSubmissionWrites('describe la imagen', [imagePath], inputs.codex);
    const beforePaste = fake({ input: inputs.codex });
    const notPrepared = await send(beforePaste, 'describe la imagen', [imagePath], { prepareFails: true });
    check('S52 Codex falla antes del primer pegado: no escribe ninguna pieza',
      notPrepared.result?.kind === 'prepare-failed' && notPrepared.written.length === 0);

    const afterImage = fake({ input: inputs.codex, stopAfter: 1 });
    const imageCut = await send(afterImage, 'describe la imagen', [imagePath]);
    check('S52 Codex interrumpido después del adjunto: solo quedó el primer pegado y no el texto',
      imageCut.result?.kind === 'interrupted' && same(imageCut.written, full?.slice(0, 1)));
    afterImage.deps.watchScreen = () => ({
      lines: async () => ['› [Image #1]', '', '  fake-model default · D:\\project'],
      linesWithoutFaint: async () => ['› [Image #1]', '', '  fake-model default · D:\\project'],
      dispose: () => undefined,
    });
    const imageRetry = await send(afterImage, 'describe la imagen', [imagePath]);
    check('S52 el reintento ve la miniatura parcial y no duplica el adjunto',
      imageRetry.result?.kind === 'cli-draft' && imageRetry.written.length === 0);

    const beforeEnter = fake({ input: inputs.codex, stopAfter: 2 });
    const textCut = await send(beforeEnter, 'describe la imagen', [imagePath]);
    check('S52 Codex interrumpido después del texto y antes de Fin+Enter: no envía Enter',
      textCut.result?.kind === 'interrupted' && same(textCut.written, full?.slice(0, 2)) && !textCut.written.some((piece) => piece.includes('\r')));

    beforeEnter.deps.watchScreen = () => ({
      lines: async () => ['› describe la imagen', '  fake-model default · D:\\project'],
      linesWithoutFaint: async () => ['› describe la imagen', '  fake-model default · D:\\project'],
      dispose: () => undefined,
    });
    const retry = await send(beforeEnter, 'describe la imagen', [imagePath]);
    check('S52 tras un corte parcial, el reintento se detiene y no duplica el texto de la TUI',
      retry.result?.kind === 'cli-draft' && retry.written.length === 0);
  }
}

// S54. Lo escrito en la caja de la CLI (§5.3.1, 28-10-2026). Con texto ahi, lo
// que pega el cuadro se sumaba y salia todo junto; Claude Code tiene Ctrl+S para
// apartarlo, y lo devuelve sola despues del envio. Pantallas medidas con la
// 2.1.312 (`fixtures/draft-screens.mjs`).
{
  const screens = await import('./fixtures/draft-screens.mjs');
  const questions = await import('./fixtures/question-screens.mjs');
  const { readClaudeCodeDraftBox, CLAUDE_CODE_DRAFT_STASH } = await import('../src/agents/claude-code/draft-stash.ts');
  const { setCliDraftAside } = await import('../src/cli-draft.ts');
  const { createPtyScreen } = await import('../src/pty-screen.ts');
  const { prepareSubmit, runSubmit } = await import('../src/submit-message.ts');
  const { CLAUDE_CODE_INPUT } = await import('../src/agents/claude-code/index.ts');
  const { PI_INPUT } = await import('../src/agents/pi/index.ts');
  const { codexInput } = await import('../src/agents/codex/index.ts');
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const box = (lines) => readClaudeCodeDraftBox(lines);

  // El lector, contra lo medido. Un control por condicion de cada pantalla.
  check('S54 control: la ayuda atenuada esta en la pantalla tal cual, y no en la limpia',
    screens.PLACEHOLDER_WITH_FAINT.some((line) => line.includes('Try "')) && !screens.PLACEHOLDER.some((line) => line.includes('Try')));
  check('S54 la caja vacia con la ayuda atenuada: nada escrito', same(box(screens.PLACEHOLDER), { text: false, saved: false }), JSON.stringify(box(screens.PLACEHOLDER)));
  check('S54 sin quitar lo atenuado, la ayuda pareceria texto (por eso se lee sin ella)', box(screens.PLACEHOLDER_WITH_FAINT)?.text === true);
  check('S54 texto tecleado: escrito, nada apartado', same(box(screens.TYPED), { text: true, saved: false }), JSON.stringify(box(screens.TYPED)));
  check('S54 despues de Ctrl+S: la caja vacia y algo apartado', same(box(screens.STASHED_EMPTY), { text: false, saved: true }), JSON.stringify(box(screens.STASHED_EMPTY)));
  check('S54 el texto de vuelta tras enviar, libre y trabajando',
    same(box(screens.RESTORED), { text: true, saved: false }) && same(box(screens.RESTORED_BUSY), { text: true, saved: false }));
  check('S54 control: "Draft restored" y "› stashed" comparten la linea de avisos',
    screens.STASHED_BUSY.some((line) => /Draft restored · › stashed/.test(line)) && screens.TEXT_AND_SAVED.some((line) => /› stashed/.test(line)));
  check('S54 trabajando, tras Ctrl+S: vacia y apartado', same(box(screens.STASHED_BUSY), { text: false, saved: true }), JSON.stringify(box(screens.STASHED_BUSY)));
  check('S54 texto y otro ya apartado', same(box(screens.TEXT_AND_SAVED), { text: true, saved: true }), JSON.stringify(box(screens.TEXT_AND_SAVED)));
  check('S54 un pegado largo cuenta como escrito', box(screens.PASTED)?.text === true);
  const rule = '─'.repeat(110);
  check('S54 la caja que dice que hay algo en cola (§4.4.3) no es algo escrito',
    box(['', rule, '❯ Press up to edit queued messages', rule, '  ⏵⏵ auto mode on']).text === false);
  const menus = Object.entries(questions).filter(([name, value]) => Array.isArray(value) && name !== 'BASIC_ANSWERED' && name !== 'INPUTS');
  const misread = menus.filter(([, lines]) => box(lines)?.text === true).map(([name]) => name);
  check(`S54 un menu de pregunta abierto (${menus.length} pantallas medidas) no se lee como caja con texto`, menus.length > 5 && misread.length === 0, misread.join(', '));
  check('S54 sin la flecha en pantalla: no se ve la caja', box(['', 'cargando…', '']) === null);

  // La pantalla emulada sin lo atenuado (SGR 2), con el emulador de verdad.
  {
    const screen = createPtyScreen(40, 3, '❯ \u001b[2mTry "algo"\u001b[22m\r\nabc\u001b[2mdef\u001b[22mghi');
    const plain = await screen.lines();
    const clean = await screen.linesWithoutFaint();
    screen.dispose();
    check('S54 linesWithoutFaint borra lo atenuado y deja lo demas en su lugar',
      plain[0] === '❯ Try "algo"' && clean[0] === '❯' && plain[1] === 'abcdefghi' && clean[1] === 'abc   ghi', JSON.stringify({ plain, clean }));
  }

  // El paso comun, con una pantalla que cambia cuando se aprieta la tecla.
  function world(initial, afterKey = initial, { pressResult = 'written', screen = true } = {}) {
    let current = initial;
    let clock = 0;
    const presses = [];
    let disposed = 0;
    const deps = {
      screen: () => (screen ? { linesWithoutFaint: async () => current, dispose: () => { disposed += 1; } } : null),
      press: async (key) => {
        presses.push(key);
        if (pressResult === 'written') current = afterKey;
        return pressResult;
      },
      wait: async (ms) => { clock += ms; },
      now: () => clock,
    };
    return { deps, presses, disposed: () => disposed, elapsed: () => clock };
  }
  {
    const empty = world(screens.PLACEHOLDER);
    const result = await setCliDraftAside(CLAUDE_CODE_DRAFT_STASH, empty.deps);
    check('S54 caja vacia: no se aprieta nada', result.kind === 'clear' && empty.presses.length === 0 && empty.disposed() === 1, JSON.stringify(result));
    const saved = world(screens.STASHED_EMPTY);
    check('S54 caja vacia con algo apartado: tampoco (la tecla lo sacaria y se sumaria al mensaje)',
      (await setCliDraftAside(CLAUDE_CODE_DRAFT_STASH, saved.deps)).kind === 'clear' && saved.presses.length === 0);
    const typed = world(screens.TYPED, screens.STASHED_EMPTY);
    const set = await setCliDraftAside(CLAUDE_CODE_DRAFT_STASH, typed.deps);
    check('S54 con texto: una Ctrl+S, y la caja vacia', set.kind === 'set-aside' && same(typed.presses, ['\u0013']) && typed.disposed() === 1, JSON.stringify(set));
    const kept = world(screens.TEXT_AND_SAVED, screens.STASHED_EMPTY);
    check('S54 texto y otro apartado: no se toca nada', (await setCliDraftAside(CLAUDE_CODE_DRAFT_STASH, kept.deps)).kind === 'kept' && kept.presses.length === 0);
    const stuck = world(screens.TYPED, screens.TYPED);
    const stuckResult = await setCliDraftAside(CLAUDE_CODE_DRAFT_STASH, stuck.deps);
    check('S54 la tecla no vacia la caja (cambiada en su configuracion): stuck, con su plazo',
      stuckResult.kind === 'stuck' && stuck.presses.length === 1 && stuck.elapsed() >= 3_000, JSON.stringify({ stuckResult, ms: stuck.elapsed() }));
    const menu = world(questions.BASIC_OPEN);
    check('S54 un menu abierto encima: se manda como siempre, sin tecla',
      (await setCliDraftAside(CLAUDE_CODE_DRAFT_STASH, menu.deps)).kind === 'clear' && menu.presses.length === 0);
    const none = world(screens.TYPED, screens.TYPED, { screen: false });
    check('S54 sin pantalla (sin proceso): como siempre', (await setCliDraftAside(CLAUDE_CODE_DRAFT_STASH, none.deps)).kind === 'clear');
    const cut = world(screens.TYPED, screens.TYPED, { pressResult: 'interrupted' });
    const cutResult = await setCliDraftAside(CLAUDE_CODE_DRAFT_STASH, cut.deps);
    check('S54 una interrupcion antes de la tecla: no escrita, y lo dice', cutResult.kind === 'not-written' && cutResult.outcome === 'interrupted', JSON.stringify(cutResult));
  }

  // El envio del cuadro entero: la tecla, despues el mensaje; o nada.
  function tab(input, initial, afterKey) {
    let current = initial;
    let clock = 1_000_000;
    const log = [];
    const deps = {
      adapterOf: () => null,
      inputOf: () => input,
      launchedAtOf: () => clock - 60_000,
      activityOf: () => 'idle',
      sessionIdOf: () => 's1',
      watchScreen: () => ({ lines: async () => current, linesWithoutFaint: async () => current, dispose: () => undefined }),
      noteSubmitted: () => log.push('noteSubmitted'),
      conversations: {
        isBlindToApprovals: () => false, getWaitingFor: () => null, hasOpenToolCall: () => false,
        checkOpenToolCall: async () => false, checkWaitingFor: async () => null, noteQueued: () => undefined, noteSent: () => log.push('noteSent'),
      },
      queuedSubmits: { note: () => undefined },
      enqueue: async (_t, job) => {
        await job({
          writePieces: async (pieces, _gap, write) => {
            for (const piece of pieces) if (!write(piece)) return 'refused';
            return 'written';
          },
        });
      },
      now: () => clock,
      wait: async (ms) => { clock += ms; },
    };
    const run = async (text, send = true) => {
      const plan = prepareSubmit(deps, 't1');
      const written = [];
      const result = await runSubmit(deps, plan, {
        text, imageCount: 0, send,
        prepare: async () => ({ fullText: text, imagePaths: [] }),
        write: (piece) => {
          written.push(piece);
          log.push(piece === '\u0013' ? 'key' : 'piece');
          if (piece === '\u0013') current = afterKey;
          return true;
        },
        onWritten: (outcome) => log.push(`onWritten:${outcome}`),
      });
      return { result, written };
    };
    return { run, log };
  }
  {
    const typed = tab(CLAUDE_CODE_INPUT, screens.TYPED, screens.STASHED_EMPTY);
    const { result, written } = await typed.run('/effort max');
    check('S54 Claude Code con texto en su caja: Ctrl+S y despues las piezas de siempre',
      result.kind === 'written' && same(written, ['\u0013', ...buildSubmissionWrites('/effort max', [], CLAUDE_CODE_INPUT)]), JSON.stringify({ result, written }));
    check('S54 noteSubmitted despues de la tecla y antes del mensaje', same(typed.log.slice(0, 3), ['key', 'noteSubmitted', 'piece']), JSON.stringify(typed.log));
    const kept = tab(CLAUDE_CODE_INPUT, screens.TEXT_AND_SAVED, screens.STASHED_EMPTY);
    const keptRun = await kept.run('hola');
    check('S54 texto y otro apartado: cli-draft, nada escrito, sin acuse de escrito ni burbuja',
      keptRun.result.kind === 'cli-draft' && keptRun.written.length === 0 && kept.log.length === 0, JSON.stringify({ keptRun, log: kept.log }));
    const empty = tab(CLAUDE_CODE_INPUT, screens.PLACEHOLDER, screens.PLACEHOLDER);
    const emptyRun = await empty.run('hola');
    check('S54 la caja vacia: byte por byte lo de antes', emptyRun.result.kind === 'written' && same(emptyRun.written, buildSubmissionWrites('hola', [], CLAUDE_CODE_INPUT)));
    const noEnter = tab(CLAUDE_CODE_INPUT, screens.TYPED, screens.STASHED_EMPTY);
    const noEnterRun = await noEnter.run('agregado', false);
    check('S54 lo que se pega sin Enter se suma a la caja, como siempre: sin tecla',
      same(noEnterRun.written, buildSubmissionWrites('agregado', [], CLAUDE_CODE_INPUT, { send: false })), JSON.stringify(noEnterRun.written));
    const pi = tab(PI_INPUT, screens.TYPED, screens.STASHED_EMPTY);
    const piRun = await pi.run('hola');
    check('S54 una CLI sin la tecla (Pi): nada cambia', same(piRun.written, buildSubmissionWrites('hola', [], PI_INPUT)), JSON.stringify(piRun.written));
    const codexInputWindows = codexInput('win32');
    const codexTyped = [
      '  >_ OpenAI Codex (v0.166.0)',
      '› BORRADOR_TUI_NO_BORRAR_7319',
      '',
      '  fake-model default · D:\\project',
    ];
    const codexEmpty = [
      '  >_ OpenAI Codex (v0.166.0)',
      '› Ask Codex to do anything',
      '',
      '  fake-model default · D:\\project',
      '  ← for agents · ? for shortcuts',
    ];
    const codexKept = tab(codexInputWindows, codexTyped, codexEmpty);
    const codexKeptRun = await codexKept.run('MENSAJE_AWB_SEPARADO_4826');
    check('S54 Codex conserva el borrador TUI y rechaza AWB sin escribir ninguna pieza',
      codexKeptRun.result.kind === 'cli-draft' && codexKeptRun.written.length === 0 && codexKept.log.length === 0,
      JSON.stringify({ result: codexKeptRun.result, written: codexKeptRun.written }));
    const codexControl = tab(codexInputWindows, codexTyped, codexEmpty);
    const codexControlRun = await codexControl.run('/model fake-model');
    check('S54 un comando de modelo también se detiene ante un borrador TUI de Codex',
      codexControlRun.result.kind === 'cli-draft' && codexControlRun.written.length === 0);
    const codexEffortRun = await codexControl.run('/model --reasoning=high');
    check('S54 un comando de esfuerzo también se detiene ante un borrador TUI de Codex',
      codexEffortRun.result.kind === 'cli-draft' && codexEffortRun.written.length === 0);
    const codexBlank = tab(codexInputWindows, codexEmpty, codexEmpty);
    const codexBlankRun = await codexBlank.run('MENSAJE_AWB');
    check('S54 Codex permite enviar cuando solo aparece el placeholder',
      codexBlankRun.result.kind === 'written' && same(codexBlankRun.written, buildSubmissionWrites('MENSAJE_AWB', [], codexInputWindows)));
    check('S54 solo Claude Code declara la tecla',
      CLAUDE_CODE_INPUT.draftStash === CLAUDE_CODE_DRAFT_STASH && PI_INPUT.draftStash === undefined &&
      codexInputWindows.draftStash?.key === undefined);
  }

  // Con el foco en la pestana (el de siempre: la que se mira), la 2.1.358 dibuja
  // su cursor encima de la primera letra de la ayuda de su caja vacia. Esa celda va
  // en inverso y sin atenuar: se leia como una letra escrita, la tecla no la
  // apartaba, y despues de un corte de Internet nada salia desde el cuadro
  // (26-12-2026). Pantallas medidas, por el emulador de verdad.
  {
    const focused = await import('./fixtures/focused-box-screens.mjs');
    const readScreen = async (rows, cols = focused.COLS) => {
      const screen = createPtyScreen(cols, rows.length, rows.join('\r\n'));
      const plain = await screen.lines();
      const { clean, faint } = await screen.splitByFaint();
      screen.dispose();
      return { plain, clean, faint };
    };
    const seen = {};
    for (const [name, rows] of Object.entries(focused)) if (Array.isArray(rows)) seen[name] = await readScreen(rows);
    const boxes = (names) => JSON.stringify(Object.fromEntries(names.map((name) => [name, box(seen[name].clean)])));
    const all = (names, expected) => names.every((name) => same(box(seen[name].clean), expected));

    const HELP = ['AFTER_ERROR', 'NEW_CONVERSATION', 'QUEUED', 'SUGGESTION'];
    check('S54 control: en lo medido, la primera letra va en inverso y sin atenuar, y el resto atenuado',
      HELP.every((name) => focused[name].some((row) => /^❯.\u001b\[7m\S\u001b\[27m\u001b\[2m\S/.test(row))));
    check('S54 control: la ayuda esta en la pantalla, entera',
      seen.AFTER_ERROR.plain.some((row) => /^❯.Send a message to try again$/.test(row)) &&
        seen.QUEUED.plain.some((row) => /^❯.Press up to edit queued messages$/.test(row)));
    for (const name of HELP) {
      check(`S54 con el cursor encima de su primera letra, la ayuda no es algo escrito: ${name}`,
        same(box(seen[name].clean), { text: false, saved: false }), boxes([name]));
    }
    const EMPTY = ['EMPTY', 'AFTER_ERROR_UNFOCUSED', 'SUGGESTION_UNFOCUSED'];
    check('S54 sin el foco, o sin ayuda, tampoco', all(EMPTY, { text: false, saved: false }), boxes(EMPTY));
    const WRITTEN = ['TYPED_OVER_HELP', 'SUGGESTION_TAKEN', 'CURSOR_ON_FIRST_LETTER', 'CURSOR_ON_ONLY_LETTER', 'RESTORED'];
    check('S54 lo escrito de verdad se sigue viendo, tambien con el cursor encima de su primera letra o de la unica',
      all(WRITTEN, { text: true, saved: false }), boxes(WRITTEN));

    // La regla, sin ninguna CLI: el cursor encima de algo atenuado es de lo atenuado.
    const row = async (text, cols = 40) => {
      const { clean, faint } = await readScreen([text], cols);
      return [clean[0], faint[0]];
    };
    const CURSOR = (letter) => `\u001b[7m${letter}\u001b[27m`;
    const FAINT = (text) => `\u001b[2m${text}\u001b[22m`;
    const rows = {
      letter: await row(`> ${CURSOR('h')}${FAINT('ola')}`),
      oneLetterWord: await row(`> ${CURSOR('Y')}${FAINT(' ahora')}`),
      wide: await row(`> ${CURSOR('日')}${FAINT('本')}`),
      afterText: await row(`> /mod${CURSOR('e')}${FAINT('l')}`),
      label: await row(`${CURSOR(' PLAN')}${FAINT('ayuda')}`),
      apart: await row(`${CURSOR('A')} ${FAINT('ayuda')}`),
      real: await row(`> ${CURSOR('h')}ola`),
      alone: await row(`> ${CURSOR('x')}`),
      selected: await row(`> ${CURSOR('h')}\u001b[2;7mola\u001b[22;27m`),
    };
    check('S54 el cursor encima de la primera letra de algo atenuado va con lo atenuado, en su columna',
      same(rows.letter, ['>', '  hola']) && same(rows.oneLetterWord, ['>', '  Y ahora']) && same(rows.wide, ['>', '  日本']) &&
        same(rows.afterText, ['> /mod', '      el']), JSON.stringify(rows));
    check('S54 una etiqueta en inverso de mas de una letra, o separada de lo atenuado, se queda donde estaba',
      same(rows.label, [' PLAN', '     ayuda']) && same(rows.apart, ['A', '  ayuda']), JSON.stringify(rows));
    check('S54 y el cursor encima de algo escrito tambien',
      same(rows.real, ['> hola', '']) && same(rows.alone, ['> x', '']) && same(rows.selected, ['> h', '   ola']), JSON.stringify(rows));
    {
      // Al achicar el ancho en la pantalla alternativa (la de una CLI a pantalla completa), el emulador guarda el
      // resto de la linea: lo que quedo fuera no decide nada. En la normal lo parte, y no probaria nada.
      const screen = createPtyScreen(20, 1, `\u001b[?1049h> ab${CURSOR('x')}${FAINT('yyy')}`);
      const wide = await screen.linesWithoutFaint();
      screen.resize(5, 1);
      const narrow = await screen.linesWithoutFaint();
      screen.resize(20, 1);
      const back = await screen.linesWithoutFaint();
      screen.dispose();
      check('S54 control: lo que quedo fuera del ancho sigue en la linea del emulador', same(back, wide), JSON.stringify({ wide, back }));
      check('S54 lo atenuado que quedo fuera del ancho de ahora no cuenta', wide[0] === '> ab' && narrow[0] === '> abx', JSON.stringify({ wide, narrow }));
    }

    // El aviso de lo apartado cambio de "› stashed" a "draft stashed": sin reconocerlo, la tecla pisaba lo apartado.
    const NOTICE = ['STASHED', 'TEXT_AND_STASHED', 'TEXT_AND_STASHED_AFTER_TURN'];
    check('S54 control: la 2.1.358 ya no dice "› stashed"',
      NOTICE.every((name) => seen[name].plain.some((line) => /draft stashed$/.test(line)) && !seen[name].plain.some((line) => line.includes('›'))));
    check('S54 "draft stashed" con la caja vacia: hay algo apartado', all(['STASHED'], { text: false, saved: true }), boxes(['STASHED']));
    check('S54 "draft stashed" con texto en la caja, tambien al lado de "draft restored"',
      all(['TEXT_AND_STASHED', 'TEXT_AND_STASHED_AFTER_TURN'], { text: true, saved: true }), boxes(NOTICE));

    // El paso comun y el envio entero, con esas pantallas.
    for (const name of HELP) {
      const help = world(seen[name].clean);
      const result = await setCliDraftAside(CLAUDE_CODE_DRAFT_STASH, help.deps);
      check(`S54 con la ayuda a la vista no se aprieta ninguna tecla: ${name}`, result.kind === 'clear' && help.presses.length === 0, JSON.stringify({ result, presses: help.presses }));
    }
    const twice = world(seen.TEXT_AND_STASHED.clean, seen.STASHED.clean);
    check('S54 texto y otro ya apartado, con el aviso nuevo: no se aprieta la tecla, que pisaria el primero',
      (await setCliDraftAside(CLAUDE_CODE_DRAFT_STASH, twice.deps)).kind === 'kept' && twice.presses.length === 0, JSON.stringify(twice.presses));
    const back = tab(CLAUDE_CODE_INPUT, seen.AFTER_ERROR.clean, seen.AFTER_ERROR.clean);
    const backRun = await back.run('continúa');
    check('S54 volvio Internet despues de un error: lo del cuadro sale, byte por byte lo de siempre',
      backRun.result.kind === 'written' && same(backRun.written, buildSubmissionWrites('continúa', [], CLAUDE_CODE_INPUT)), JSON.stringify(backRun));
  }
}

// S55. La sugerencia de la CLI en el cuadro (hito 53, §5.3.2). Claude Code la
// dibuja en gris en su caja vacia y no la escribe en ningun archivo: se lee de la
// pantalla. Pantallas medidas con la 2.1.312 (`fixtures/suggestion-screens.mjs`).
{
  const shots = await import('./fixtures/suggestion-screens.mjs');
  const questions = await import('./fixtures/question-screens.mjs');
  const { readClaudeCodeSuggestion } = await import('../src/agents/claude-code/suggestion-screen.ts');
  const { CliSuggestions, SUGGESTION_QUIET_MS } = await import('../src/cli-suggestions.ts');
  const { createPtyScreen } = await import('../src/pty-screen.ts');
  const { CLAUDE_CODE_PROMPT_SUGGESTION } = await import('../src/agents/claude-code/suggestion-screen.ts');
  const { visibleSuggestion, takesSuggestion, withSuggestion } = await import('../../web/src/composer-suggestion.ts');
  const { parseServerMessage } = await import('@agent-workbench/shared');
  const read = (shot) => readClaudeCodeSuggestion(shot.clean, shot.faint);
  const WANTED = 'Respuesta de prueba: ahora agregá una sección de uso';

  // El lector, contra lo medido. Un control por condicion.
  const boxLine = (shot) => shot.clean.findIndex((line) => line.trim().startsWith('❯'));
  check('S55 control: en la medida, la sugerencia esta en lo atenuado y la caja limpia solo tiene la marca',
    shots.SUGGESTION.faint[boxLine(shots.SUGGESTION)].trim() === WANTED && shots.SUGGESTION.clean[boxLine(shots.SUGGESTION)].trim() === '❯');
  check('S55 la sugerencia se lee entera', read(shots.SUGGESTION) === WANTED, JSON.stringify(read(shots.SUGGESTION)));
  check('S55 control: la ayuda de una sesion nueva tambien esta atenuada', shots.START.faint.some((line) => line.includes('Try "')));
  check('S55 la ayuda de una sesion nueva (Try "…") no es una sugerencia', read(shots.START) === null, JSON.stringify(read(shots.START)));
  check('S55 la caja vacia sin nada en gris: no hay', read(shots.AFTER_FIRST_TURN) === null);
  check('S55 tecleado o pegado encima la tapa: no hay',
    read(shots.TYPED_OVER) === null && read(shots.PASTED_OVER) === null);
  check('S55 despues de Tab ya es texto escrito, no una sugerencia', read(shots.TAKEN_WITH_TAB) === null);
  check('S55 al vaciar la caja vuelve', read(shots.CLEARED_AGAIN) === WANTED);
  const rule = '─'.repeat(110);
  check('S55 una que la CLI partio en dos lineas se junta con un espacio',
    readClaudeCodeSuggestion(['', rule, '❯', '', rule, ''], ['', '', '  primera parte de la', '  sugerencia larga', '', '']) === 'primera parte de la sugerencia larga');
  check('S55 con algo escrito en la caja, lo que siga en gris no es una sugerencia para el cuadro',
    readClaudeCodeSuggestion(['', rule, '❯ hola', rule], ['', '', '       mundo', '']) === null);
  check('S55 una cortada con "…" no se ofrece: no se sabe como sigue',
    readClaudeCodeSuggestion(['', rule, '❯', rule], ['', '', '  una sugerencia cortad…', '']) === null);
  check('S55 el aviso de la cola en gris no es una sugerencia',
    readClaudeCodeSuggestion(['', rule, '❯', rule], ['', '', '  Press up to edit queued messages', '']) === null);
  const menus = Object.entries(questions).filter(([name, value]) => Array.isArray(value) && name !== 'INPUTS' && name !== 'BASIC_ANSWERED');
  const misread = menus.filter(([, lines]) => readClaudeCodeSuggestion(lines, lines) !== null).map(([name]) => name);
  check(`S55 un menu de pregunta (${menus.length} pantallas medidas, todo como si fuera gris) no se lee como sugerencia`,
    menus.length > 5 && misread.length === 0, misread.join(', '));
  check('S55 el lector que declara Claude Code es este', CLAUDE_CODE_PROMPT_SUGGESTION.read === readClaudeCodeSuggestion);

  // La pantalla emulada partida en lo atenuado y lo demas, con el emulador de verdad.
  {
    const screen = createPtyScreen(60, 4, `${rule.slice(0, 60)}\r\n❯ \u001b[2mhola mundo\u001b[22m\r\n${rule.slice(0, 60)}`);
    const split = await screen.splitByFaint();
    screen.dispose();
    check('S55 splitByFaint: cada caracter en su columna, en una mitad o en la otra',
      split.clean[1] === '❯' && split.faint[1] === '  hola mundo' && split.clean[0] === rule.slice(0, 60) && split.faint[0] === '',
      JSON.stringify(split));
    check('S55 y el lector sobre esa lectura', readClaudeCodeSuggestion(split.clean, split.faint) === 'hola mundo');
  }

  // Con el foco en la pestana, la 2.1.358 dibuja su cursor encima de la primera
  // letra de la sugerencia: la caja parecia tener algo escrito y al cuadro no le
  // llegaba nunca (26-12-2026, §5.3.1).
  {
    const focused = await import('./fixtures/focused-box-screens.mjs');
    const offered = {};
    for (const [name, rows] of Object.entries(focused)) {
      if (!Array.isArray(rows)) continue;
      const screen = createPtyScreen(focused.COLS, rows.length, rows.join('\r\n'));
      const split = await screen.splitByFaint();
      screen.dispose();
      offered[name] = readClaudeCodeSuggestion(split.clean, split.faint);
    }
    const MEASURED = 'En dos frases, que lleva la seccion de uso de un README?';
    check('S55 con el cursor encima de su primera letra, la sugerencia se lee entera', offered.SUGGESTION === MEASURED, JSON.stringify(offered.SUGGESTION));
    check('S55 y es la misma sin el foco', offered.SUGGESTION_UNFOCUSED === MEASURED, JSON.stringify(offered.SUGGESTION_UNFOCUSED));
    const others = Object.entries(offered).filter(([name, text]) => !name.startsWith('SUGGESTION') && text !== null);
    check('S55 la ayuda de despues de un error, la de una conversacion nueva, la de la cola y lo escrito no son sugerencias',
      Object.keys(offered).length === 15 && others.length === 0, JSON.stringify(others));
    check('S55 y tomada con Tab ya es texto escrito', offered.SUGGESTION_TAKEN === null, JSON.stringify(offered.SUGGESTION_TAKEN));
  }

  // El ciclo de vida, con una pantalla y un reloj de mentira.
  function lifecycle({ reader = { read: (clean, faint) => readClaudeCodeSuggestion(clean, faint) }, screenAvailable = true } = {}) {
    let shot = shots.SUGGESTION;
    const timers = [];
    const published = [];
    let opened = 0;
    let disposed = 0;
    let pendingRead = null;
    const suggestions = new CliSuggestions({
      readerOf: () => reader,
      openScreen: () => {
        if (!screenAvailable) return null;
        opened += 1;
        return {
          splitByFaint: () => (pendingRead === null ? Promise.resolve(shot) : pendingRead.promise),
          dispose: () => { disposed += 1; },
        };
      },
      publish: (terminalId, text) => published.push([terminalId, text]),
      setTimer: (callback, ms) => {
        const timer = { callback, ms, cancelled: false };
        timers.push(timer);
        return () => { timer.cancelled = true; };
      },
    });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const fire = async () => {
      const due = timers.splice(0).filter((timer) => !timer.cancelled);
      for (const timer of due) timer.callback();
      await settle();
      return due;
    };
    return {
      suggestions, published, timers, fire, settle,
      show: (next) => { shot = next; },
      hold: () => {
        let resolve;
        const promise = new Promise((done) => { resolve = done; });
        pendingRead = { promise };
        return () => { pendingRead = null; resolve(shot); };
      },
      opened: () => opened,
      disposed: () => disposed,
    };
  }
  {
    const life = lifecycle();
    life.suggestions.activity('t1', 'idle');
    check('S55 libre: se abre la pantalla y se lee cuando se calma, no en el acto',
      life.opened() === 1 && life.published.length === 0 && life.timers[0]?.ms === SUGGESTION_QUIET_MS);
    await life.fire();
    check('S55 y se avisa la sugerencia', JSON.stringify(life.published) === JSON.stringify([['t1', WANTED]]), JSON.stringify(life.published));
    check('S55 la foto para la ventana que se conecta', JSON.stringify(life.suggestions.snapshot()) === JSON.stringify([{ terminalId: 't1', text: WANTED }]));
    life.suggestions.output('t1');
    await life.fire();
    check('S55 releer lo mismo no vuelve a avisar', life.published.length === 1);
    life.show(shots.TYPED_OVER);
    life.suggestions.output('t1');
    await life.fire();
    check('S55 tecleado encima en la solapa CLI: ya no hay', JSON.stringify(life.published.at(-1)) === JSON.stringify(['t1', null]));
    life.show(shots.CLEARED_AGAIN);
    life.suggestions.output('t1');
    await life.fire();
    check('S55 la caja vaciada: vuelve', JSON.stringify(life.published.at(-1)) === JSON.stringify(['t1', WANTED]));
    life.suggestions.submitted('t1');
    check('S55 se mando algo desde el cuadro: ya no hay, en el acto', JSON.stringify(life.published.at(-1)) === JSON.stringify(['t1', null]));
    await life.fire();
    check('S55 y si la CLI la sigue mostrando (un comando que no abre turno), se vuelve a avisar',
      JSON.stringify(life.published.at(-1)) === JSON.stringify(['t1', WANTED]));
    life.suggestions.activity('t1', 'busy');
    check('S55 trabajando: ya no hay, y la pantalla se suelta',
      JSON.stringify(life.published.at(-1)) === JSON.stringify(['t1', null]) && life.disposed() === 1);
    const before = life.published.length;
    life.suggestions.output('t1');
    const due = await life.fire();
    check('S55 sin mirar, la salida no lee nada', due.length === 0 && life.published.length === before);
    life.suggestions.activity('t1', 'idle');
    life.suggestions.activity('t1', 'idle');
    check('S55 libre otra vez: una pantalla nueva, y una sola aunque se repita el aviso', life.opened() === 2);
    await life.fire();
    life.suggestions.forget('t1');
    check('S55 la pestana se cerro: ya no hay, y la pantalla se suelta',
      JSON.stringify(life.published.at(-1)) === JSON.stringify(['t1', null]) && life.disposed() === 2 && life.suggestions.snapshot().length === 0);
  }
  {
    const life = lifecycle();
    life.suggestions.activity('t1', 'idle');
    const release = life.hold();
    life.timers.splice(0).forEach((timer) => timer.callback());
    life.suggestions.activity('t1', 'waiting');
    release();
    await life.settle();
    await life.settle();
    check('S55 una lectura que termina despues de soltar la pantalla no avisa nada',
      life.published.every(([, text]) => text === null), JSON.stringify(life.published));
  }
  {
    const other = lifecycle({ reader: null });
    other.suggestions.activity('t1', 'idle');
    check('S55 una CLI sin sugerencia: no se abre ninguna pantalla', other.opened() === 0 && other.timers.length === 0);
    const asleep = lifecycle({ screenAvailable: false });
    asleep.suggestions.activity('t1', 'idle');
    check('S55 sin proceso no hay pantalla: nada', asleep.timers.length === 0 && asleep.published.length === 0);
    const failing = lifecycle({ reader: { read: () => { throw new Error('pantalla rara'); } } });
    failing.suggestions.activity('t1', 'idle');
    await failing.fire();
    check('S55 un lector que falla no tira el servidor: no hay sugerencia', failing.published.length === 0);
    const all = lifecycle();
    all.suggestions.activity('t1', 'idle');
    await all.fire();
    all.suggestions.dispose();
    check('S55 al apagar se sueltan las pantallas', all.disposed() === 1 && all.suggestions.snapshot().length === 0);
  }

  // El mensaje del protocolo.
  {
    const parse = (value) => parseServerMessage(JSON.stringify(value));
    const ok = parse({ type: 'composer.suggestion', terminalId: 't1', text: WANTED });
    const cleared = parse({ type: 'composer.suggestion', terminalId: 't1', text: null });
    check('S55 composer.suggestion con texto y con null',
      ok?.type === 'composer.suggestion' && ok.text === WANTED && cleared?.type === 'composer.suggestion' && cleared.text === null);
    check('S55 sin pestana, con un texto vacio o que no es texto: se descarta',
      parse({ type: 'composer.suggestion', text: WANTED }) === null &&
        parse({ type: 'composer.suggestion', terminalId: 't1', text: '' }) === null &&
        parse({ type: 'composer.suggestion', terminalId: 't1', text: 3 }) === null &&
        parse({ type: 'composer.suggestion', terminalId: 't1' }) === null);
  }

  // El cuadro (web/src/composer-suggestion.ts): se pinta vacio, y solo Tab la escribe.
  {
    const view = (over) => visibleSuggestion({ suggestion: WANTED, text: '', attachments: 0, disabled: false, ...over });
    check('S55 el cuadro vacio la pinta', view({}) === WANTED);
    check('S55 con algo escrito, aunque sea un espacio, o con una ficha: no',
      view({ text: ' ' }) === null && view({ text: 'hola' }) === null && view({ attachments: 1 }) === null);
    check('S55 sin CLI, o sin sugerencia: no', view({ disabled: true }) === null && view({ suggestion: null }) === null && view({ suggestion: '   ' }) === null);
    const key = (over) => takesSuggestion({ key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, ...over });
    check('S55 Tab sola la escribe', key({}) === true);
    check('S55 Shift+Tab, Ctrl+Tab, Alt+Tab, con el IME a mitad, o Enter: no',
      !key({ shiftKey: true }) && !key({ ctrlKey: true }) && !key({ altKey: true }) && !key({ metaKey: true }) && !key({ isComposing: true }) && !key({ key: 'Enter' }));
    const empty = new Map();
    const one = withSuggestion(empty, 't1', WANTED);
    check('S55 las de cada pestana: se agrega, se saca con null, y la misma si no cambio nada',
      one.get('t1') === WANTED && withSuggestion(one, 't1', WANTED) === one && withSuggestion(one, 't1', null).size === 0 && withSuggestion(empty, 't1', null) === empty);
  }
}

// S56. El foco que se le reporta a la CLI: el de la pestana (hito 53, §5.3.2).
// Claude Code sin foco no pide la sugerencia, y la terminal de la pagina le
// decia "foco afuera" en cuanto se escribia en el cuadro. Lo decidio el usuario:
// la pestana activa, en una ventana con foco, es como tener la CLI abierta.
{
  const { TabFocus, FOCUS_IN, FOCUS_OUT } = await import('../src/tab-focus.ts');
  const { attentionOf } = await import('../../web/src/tab-attention.ts');
  const { parseClientMessage: parseClient } = await import('@agent-workbench/shared');
  const ON = '\u001b[?1004h';
  const OFF = '\u001b[?1004l';

  function focusWorld({ applies = true, accepts = true } = {}) {
    const writes = [];
    const focus = new TabFocus({
      appliesTo: () => applies,
      write: (terminalId, data) => {
        if (!accepts) return false;
        writes.push([terminalId, data === FOCUS_IN ? 'in' : data === FOCUS_OUT ? 'out' : data]);
        return true;
      },
    });
    return { focus, writes };
  }
  const shown = (writes) => JSON.stringify(writes);
  {
    const { focus, writes } = focusWorld();
    const w1 = {};
    const w2 = {};
    focus.attend(w1, 't1');
    check('S56 antes de que la CLI pida los avisos de foco no se le escribe nada', writes.length === 0 && focus.focused('t1'));
    focus.output('t1', `algo${ON}mas`);
    check('S56 al pedirlos, se le dice el de ahora: alguien mira la pestana', shown(writes) === shown([['t1', 'in']]), shown(writes));
    focus.attend(w2, 't1');
    check('S56 otra ventana que mira la misma: nada nuevo', writes.length === 1);
    focus.attend(w1, null);
    check('S56 una de las dos deja de mirar: sigue con foco, sin escribir', writes.length === 1 && focus.focused('t1'));
    focus.leave(w2);
    check('S56 la ultima se cierra: foco afuera', shown(writes.at(-1)) === shown(['t1', 'out']) && !focus.focused('t1'));
    focus.attend(w1, 't1');
    focus.output('t2', ON);
    check('S56 una CLI que pide los avisos sin nadie mirando: foco afuera', shown(writes.at(-1)) === shown(['t2', 'out']), shown(writes));
    focus.attend(w1, 't2');
    check('S56 cambiar de pestana: afuera la de antes y adentro la nueva',
      shown(writes.slice(-2)) === shown([['t1', 'out'], ['t2', 'in']]), shown(writes));
    const count = writes.length;
    focus.output('t2', OFF);
    focus.attend(w1, null);
    check('S56 con los avisos apagados no se le escribe', writes.length === count);
    focus.output('t2', ON);
    check('S56 al volver a pedirlos (una CLI nueva, al abrirla otra vez), se le dice el de ahora', shown(writes.at(-1)) === shown(['t2', 'out']), shown(writes));
  }
  {
    const { focus, writes } = focusWorld();
    const watcher = {};
    focus.attend(watcher, 't1');
    focus.output('t1', 'texto \u001b[?10');
    check('S56 control: el pedido cortado en dos trozos todavia no cuenta', writes.length === 0);
    focus.output('t1', '04h y sigue');
    check('S56 el pedido cortado entre dos trozos de salida se reconoce', shown(writes) === shown([['t1', 'in']]), shown(writes));
    const both = focusWorld();
    both.focus.attend(watcher, 't1');
    both.focus.output('t1', '\u001b[?1000;1004;1006h');
    check('S56 junto con otros modos en la misma secuencia, tambien', shown(both.writes) === shown([['t1', 'in']]), shown(both.writes));
    const other = focusWorld();
    other.focus.attend(watcher, 't1');
    other.focus.output('t1', '\u001b[?2004h\u001b[?1049h');
    check('S56 otros modos no son el de foco', other.writes.length === 0);
  }
  {
    const { focus, writes } = focusWorld({ applies: false });
    focus.attend({}, 't1');
    focus.output('t1', ON);
    check('S56 una CLI sin foco por pestana: no se le escribe nada', writes.length === 0);
    check('S56 y los avisos de su terminal pasan como siempre', !focus.isFocusReport('t1', FOCUS_OUT) && !focus.isFocusReport('t1', FOCUS_IN));
    const claude = focusWorld();
    check('S56 con foco por pestana, los avisos de la terminal de la pagina no pasan',
      claude.focus.isFocusReport('t1', FOCUS_OUT) && claude.focus.isFocusReport('t1', FOCUS_IN));
    check('S56 lo demas que se teclea si pasa (Esc, una letra, un aviso con algo mas)',
      !claude.focus.isFocusReport('t1', '\u001b') && !claude.focus.isFocusReport('t1', 'a') && !claude.focus.isFocusReport('t1', `${FOCUS_OUT}a`));
    const asleep = focusWorld({ accepts: false });
    asleep.focus.attend({}, 't1');
    asleep.focus.output('t1', ON);
    check('S56 una pty que no acepta la escritura no la da por dicha', asleep.writes.length === 0);
  }
  {
    const { focus, writes } = focusWorld();
    const watcher = {};
    focus.attend(watcher, 't1');
    focus.output('t1', ON);
    focus.forget('t1');
    focus.attend(watcher, 't2');
    check('S56 una pestana cerrada se olvida, y su ventana puede mirar otra', !focus.focused('t1') && focus.focused('t2') && writes.length === 1);
  }

  check('S56 la ventana mira la pestana activa solo con foco y a la vista',
    attentionOf({ activeTerminalId: 't1', focused: true, visible: true }) === 't1' &&
      attentionOf({ activeTerminalId: 't1', focused: false, visible: true }) === null &&
      attentionOf({ activeTerminalId: 't1', focused: true, visible: false }) === null &&
      attentionOf({ activeTerminalId: null, focused: true, visible: true }) === null);
  const attention = (value) => parseClient(JSON.stringify(value));
  check('S56 terminal.attention con una pestana y con null',
    attention({ type: 'terminal.attention', terminalId: 't1' })?.terminalId === 't1' && attention({ type: 'terminal.attention', terminalId: null })?.terminalId === null);
  check('S56 terminal.attention mal formado se descarta',
    attention({ type: 'terminal.attention', terminalId: 3 }) === null && attention({ type: 'terminal.attention' }) === null && attention({ type: 'terminal.attention', terminalId: '' }) === null);
}

await rm(dir, { recursive: true, force: true });

console.log(failures === 0 ? '\nTODO OK' : `\n${failures} FALLO(S)`);
process.exit(failures === 0 ? 0 : 1);
