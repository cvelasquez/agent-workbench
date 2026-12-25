/**
 * Chequeo de editar un archivo desde Archivos (Hito 46, §6.36).
 *
 *   npx tsx scripts/check-file-edit.mjs
 *
 * Es la segunda escritura de la app dentro de un proyecto, despues de la
 * memoria compartida, y todo lo que puede salir mal ahi sale en silencio:
 *
 *  - **Lo que se guarda**: el texto que se mando, con los saltos de linea del
 *    archivo (un `.env` de Windows guardado en LF sale entero como cambiado), el
 *    BOM y los permisos del original, y ningun temporal suelto.
 *  - **Lo que no se escribe nunca**: afuera del proyecto, por un enlace, en un
 *    archivo que no existe (no se crea), en una carpeta, en la carpeta de una
 *    CLI, mas de 512 KB, un archivo de solo lectura o uno que el visor no ofrece
 *    editar.
 *  - **La huella**: si el disco ya no tiene lo que se abrio, no se escribe nada
 *    y se devuelve lo que hay.
 *  - **Archivos sin carpetas de CLI**: un proyecto abierto en la carpeta de
 *    usuario no lista `.claude`, no lo recorre y no lee nada de adentro, ni por
 *    una junction.
 *  - **El protocolo** de `files.write` y `files.saved`.
 *  - **Imagenes y PDF** (Hito 65, §6.4): por sus bytes y no por su nombre, con
 *    tope, solo la cabeza del archivo, las guardas de leer tambien para el pase,
 *    y la ruta que nunca recibe un nombre ni sirve lo que cambio despues del
 *    pase. Y la version con que el visor pregunta si un archivo cambio (§6.31).
 *  - **Lo que nombra el agente** (§6.33.1, 21-12-2026): las imagenes del
 *    proyecto y de afuera y lo de afuera que se abre en el explorador. Una
 *    imagen por sus bytes, de afuera solo la cabeza de lo que se llama como
 *    una, nunca la carpeta de una CLI ni por un enlace, nunca de red, la que
 *    cambio despues del mensaje, y el explorador sin `cmd`.
 *  - **Los videos que nombra el agente** (§6.33.1, 25-12-2026): un `.mp4` por
 *    sus bytes, sin tope de tamano y con las mismas guardas, y Archivos como
 *    estaba. La ruta los sirve por partes, y **cierra el archivo aunque el
 *    navegador corte el pedido**: con un video lo hace a cada rato.
 *  - **Abrir con la app del sistema** (§6.4, 21-12-2026): el explorador
 *    directo, con la ruta entre comillas armadas por la app, y nada de
 *    `reveal.ts` por `cmd`, donde un `&` en una ruta sin espacios ejecutaba lo
 *    que seguia.
 *
 * Trabaja sobre una carpeta temporal propia y un home falso. No lanza ninguna
 * CLI ni toca un proyecto real.
 */

import { createHash } from 'node:crypto';
import fsPromises, { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// Que archivos se abren y cuales siguen abiertos: envuelto antes de importar nada del servidor.
const opens = { paths: [], alive: new Set() };
const realOpen = fsPromises.open;
fsPromises.open = async (...args) => {
  const handle = await realOpen(...args);
  opens.paths.push(String(args[0]));
  opens.alive.add(handle);
  handle.once('close', () => opens.alive.delete(handle));
  return handle;
};
syncBuiltinESMExports();

// El home, APPDATA y git van a la carpeta del chequeo antes de importar nada.
const root = await mkdtemp(path.join(os.tmpdir(), 'aw-file-edit-'));
const home = path.join(root, 'home');
await mkdir(home, { recursive: true });
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.APPDATA = path.join(root, 'appdata');
const gitConfig = path.join(root, 'gitconfig');
await writeFile(gitConfig, '');
process.env.GIT_CONFIG_GLOBAL = gitConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CEILING_DIRECTORIES = root;

const shared = await import('@agent-workbench/shared');
const { cliFolders, NO_CLI_FOLDERS } = await import('../src/cli-folders.ts');
const { existingPaths, listDirectory, readPreview, searchFiles, MAX_PREVIEW_BYTES } = await import('../src/file-browser.ts');
const { FileWriteError, saveProjectFile, withLineEndings } = await import('../src/file-write.ts');
const { writeAtomically } = await import('../src/atomic-write.ts');
const { InvalidPathError } = await import('../src/path-guard.ts');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures++;
};
const json = (value) => JSON.stringify(value);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const windows = process.platform === 'win32';

/** Espera a que algo sea cierto, con limite. */
async function until(condition, ms = 5_000) {
  const deadline = Date.now() + ms;
  while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  return condition();
}

/** El principio de un archivo con la caja de un MP4, y su marca: `isom` es un video; `heic`, una foto. */
const boxed = (brand) => Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from(`ftyp${brand}`, 'latin1'), Buffer.alloc(40, 5)]);
const MP4 = boxed('isom');

/** El error que lanzo, o null. */
async function thrown(promise) {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
}

/** Ningun temporal de `atomic-write.ts` en esa carpeta. */
async function noTemporaries(dir) {
  return (await readdir(dir)).every((name) => !name.endsWith('.tmp'));
}

/** Una junction (Windows) o un enlace de carpeta; false si el sistema no deja. */
async function linkDir(target, link) {
  try {
    await symlink(target, link, 'junction');
    return true;
  } catch {
    return false;
  }
}

// --- El fixture ---------------------------------------------------------------

const project = path.join(home, 'proyecto');
const outside = path.join(root, 'afuera');
const cliDir = path.join(home, '.claude');
await mkdir(path.join(project, 'src'), { recursive: true });
await mkdir(outside, { recursive: true });
await mkdir(cliDir, { recursive: true });
await writeFile(path.join(outside, 'secreto.txt'), 'de afuera\n');
await writeFile(path.join(cliDir, '.credentials.json'), '{"token":"no se lee"}\n');

const LF = 'A=1\nB=2\n';
const CRLF = 'A=1\r\nB=2\r\nC=3\r\n';
const BOM_TEXT = '\uFEFFtitulo\nlinea\n';
await writeFile(path.join(project, 'lf.env'), LF);
await writeFile(path.join(project, 'crlf.env'), CRLF);
await writeFile(path.join(project, 'bom.txt'), BOM_TEXT);
await writeFile(path.join(project, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
await writeFile(path.join(project, 'cr.txt'), 'a\rb\r');
await writeFile(path.join(project, 'binario.bin'), Buffer.from([0x00, 0x01, 0x02]));
await writeFile(path.join(project, 'grande.txt'), 'x'.repeat(MAX_PREVIEW_BYTES + 10));
await writeFile(path.join(project, 'src', 'a.ts'), 'export const a = 1;\n');

const folders = await cliFolders([cliDir]);
/** La junction de la carpeta de usuario hacia .claude (3.8), si el sistema dejo crearla. */
let cliLink = false;

// --- 1. Lo que el visor ofrece editar ---------------------------------------------
{
  const lf = await readPreview(project, 'lf.env', folders);
  check('1.1 un texto en UTF-8 se puede editar, con la huella de sus bytes', lf.editable === true && lf.hash === sha(Buffer.from(LF)));
  const crlf = await readPreview(project, 'crlf.env', folders);
  check('1.2 uno con CRLF tambien, y el texto llega con sus \\r\\n', crlf.editable === true && crlf.text === CRLF);
  const latin = await readPreview(project, 'latin1.txt', folders);
  check('1.3 uno que no esta en UTF-8 no se edita, y no lleva huella', latin.editable === undefined && latin.hash === undefined);
  const cr = await readPreview(project, 'cr.txt', folders);
  check('1.4 uno con \\r sueltos no se edita: el cuadro los cambiaria', cr.editable === undefined);
  const big = await readPreview(project, 'grande.txt', folders);
  check('1.5 control: el grande pasa el tope', (await stat(path.join(project, 'grande.txt'))).size > MAX_PREVIEW_BYTES);
  check('1.6 uno cortado por tamano no se edita', big.truncated === true && big.editable === undefined);
  const bom = await readPreview(project, 'bom.txt', folders);
  check('1.7 uno con BOM se edita, y el BOM viene en el texto', bom.editable === true && bom.text.startsWith('\uFEFF'));
  const binary = await readPreview(project, 'binario.bin', folders);
  check('1.8 un binario no se edita', binary.binary === true && binary.editable === undefined);
  const parsed = shared.parseFilePreview({ ...lf });
  const forged = shared.parseFilePreview({ ...lf, hash: 'no-es-una-huella' });
  check('1.9 el parser conserva editable con una huella con forma, y lo descarta sin ella',
    parsed?.editable === true && parsed.hash === lf.hash && forged !== null && forged.editable === undefined && forged.hash === undefined);
}

// --- 2. Guardar ----------------------------------------------------------------------
{
  const file = path.join(project, 'lf.env');
  const result = await saveProjectFile(project, 'lf.env', 'A=1\nB=22\nC=3\n', sha(Buffer.from(LF)), folders);
  const written = await readFile(file, 'utf8');
  check('2.1 guarda lo que se mando, y devuelve el archivo como quedo',
    result.outcome === 'saved' && written === 'A=1\nB=22\nC=3\n' && result.preview?.hash === sha(Buffer.from(written)), json(written));

  const crlfFile = path.join(project, 'crlf.env');
  check('2.2 control: el original esta en CRLF', (await readFile(crlfFile, 'utf8')).includes('\r\n'));
  await saveProjectFile(project, 'crlf.env', 'A=1\nB=2\nC=3\nD=4\n', sha(Buffer.from(CRLF)), folders);
  check('2.3 un archivo en CRLF sigue en CRLF, tambien en la linea nueva',
    (await readFile(crlfFile, 'utf8')) === 'A=1\r\nB=2\r\nC=3\r\nD=4\r\n', json(await readFile(crlfFile, 'utf8')));

  check('2.4 mezclado, toman los que mas aparecen',
    withLineEndings('a\nb\nc\n', 'x\r\ny\r\nz\n') === 'a\r\nb\r\nc\r\n' && withLineEndings('a\nb\n', 'x\r\ny\nz\n') === 'a\nb\n');
  check('2.5 sin saltos en el original, y lo que llega con \\r\\n, queda en \\n',
    withLineEndings('a\nb', 'x') === 'a\nb' && withLineEndings('a\r\nb\r\n', 'x\ny\n') === 'a\nb\n');

  const bomFile = path.join(project, 'bom.txt');
  await saveProjectFile(project, 'bom.txt', '\uFEFFtitulo\notra\n', sha(Buffer.from(BOM_TEXT)), folders);
  const bomBytes = await readFile(bomFile);
  check('2.6 el BOM sigue', bomBytes[0] === 0xef && bomBytes[1] === 0xbb && bomBytes[2] === 0xbf);
  check('2.7 no queda ningun temporal', await noTemporaries(project));

  if (windows) {
    console.log('OMITIDO 2.8 permisos: en Windows no hay modo que conservar');
  } else {
    const secret = path.join(project, 'privado.env');
    await writeFile(secret, 'K=1\n');
    await chmod(secret, 0o600);
    await saveProjectFile(project, 'privado.env', 'K=2\n', sha(Buffer.from('K=1\n')), folders);
    check('2.8 un .env en 600 sigue en 600', ((await stat(secret)).mode & 0o777) === 0o600, ((await stat(secret)).mode & 0o777).toString(8));
  }

  // Un enlace de archivo del proyecto a otro del proyecto: se guarda en el destino y el enlace queda.
  const real = path.join(project, 'src', 'real.txt');
  await writeFile(real, 'uno\n');
  let fileLink = true;
  try {
    await symlink(real, path.join(project, 'enlace.txt'), 'file');
  } catch {
    fileLink = false;
  }
  if (fileLink) {
    await saveProjectFile(project, 'enlace.txt', 'dos\n', sha(Buffer.from('uno\n')), folders);
    check('2.9 por un enlace se guarda el destino, y el enlace sigue siendo un enlace',
      (await readFile(real, 'utf8')) === 'dos\n' && (await lstat(path.join(project, 'enlace.txt'))).isSymbolicLink());
  } else {
    console.log('OMITIDO 2.9 enlace de archivo: el sistema no dejo crearlo');
  }
}

// --- 3. Lo que no se escribe -------------------------------------------------------
{
  const secretPath = path.join(outside, 'secreto.txt');
  const secretHash = sha(await readFile(secretPath));
  const absolute = await thrown(saveProjectFile(project, secretPath, 'pisado', secretHash, folders));
  check('3.1 una ruta absoluta se rechaza', absolute instanceof InvalidPathError);
  const dotdot = await thrown(saveProjectFile(project, '../../afuera/secreto.txt', 'pisado', secretHash, folders));
  check('3.2 un .. se rechaza', dotdot instanceof InvalidPathError);
  if (await linkDir(outside, path.join(project, 'atajo'))) {
    const viaLink = await thrown(saveProjectFile(project, 'atajo/secreto.txt', 'pisado', secretHash, folders));
    check('3.3 un enlace hacia afuera se rechaza', viaLink instanceof InvalidPathError);
  } else {
    console.log('OMITIDO 3.3 junction: el sistema no dejo crearla');
  }
  check('3.4 lo de afuera quedo igual', (await readFile(secretPath, 'utf8')) === 'de afuera\n');

  const missing = await saveProjectFile(project, 'nuevo.txt', 'hola', sha(Buffer.from('')), folders);
  let created = true;
  try {
    await stat(path.join(project, 'nuevo.txt'));
  } catch {
    created = false;
  }
  check('3.5 un archivo que no existe: "cambio", sin vista, y no se crea', missing.outcome === 'changed' && missing.preview === null && !created);

  const dir = await thrown(saveProjectFile(project, 'src', 'texto', sha(Buffer.from('')), folders));
  check('3.6 una carpeta no se guarda', dir instanceof FileWriteError);

  const credentials = path.join(cliDir, '.credentials.json');
  const credentialsHash = sha(await readFile(credentials));
  const inCli = await thrown(saveProjectFile(home, '.claude/.credentials.json', '{}', credentialsHash, folders));
  check('3.7 en la carpeta de una CLI no se escribe, aunque caiga en el proyecto',
    inCli instanceof InvalidPathError && inCli.text.key === 'cliFolderClosed');
  cliLink = await linkDir(cliDir, path.join(home, 'enlace-cli'));
  if (cliLink) {
    const viaCliLink = await thrown(saveProjectFile(home, 'enlace-cli/.credentials.json', '{}', credentialsHash, folders));
    check('3.8 ni por una junction del proyecto hacia ella', viaCliLink instanceof InvalidPathError && viaCliLink.text.key === 'cliFolderClosed');
  } else {
    console.log('OMITIDO 3.8 junction: el sistema no dejo crearla');
  }
  check('3.9 las credenciales quedaron igual', (await readFile(credentials, 'utf8')) === '{"token":"no se lee"}\n');

  const current = await readFile(path.join(project, 'src', 'a.ts'));
  const tooBig = await thrown(saveProjectFile(project, 'src/a.ts', 'y'.repeat(MAX_PREVIEW_BYTES + 1), sha(current), folders));
  check('3.10 mas de 512 KB no se guarda', tooBig instanceof FileWriteError && tooBig.text.key === 'fileSaveTooLarge');

  const stale = await saveProjectFile(project, 'src/a.ts', 'pisado\n', sha(Buffer.from('otra version\n')), folders);
  check('3.11 con la huella de otra version: "cambio", con lo que hay ahora',
    stale.outcome === 'changed' && stale.preview?.text === current.toString('utf8') && stale.preview?.hash === sha(current));
  check('3.12 y el archivo queda byte por byte igual', (await readFile(path.join(project, 'src', 'a.ts'))).equals(current));

  const latin = await readFile(path.join(project, 'latin1.txt'));
  const notEditable = await thrown(saveProjectFile(project, 'latin1.txt', 'cafe\n', sha(latin), folders));
  check('3.13 lo que el visor no ofrece editar no se guarda, aunque llegue con su huella',
    notEditable instanceof FileWriteError && (await readFile(path.join(project, 'latin1.txt'))).equals(latin));

  const locked = path.join(project, 'solo-lectura.txt');
  await writeFile(locked, 'fijo\n');
  await chmod(locked, 0o444);
  const blocked = await thrown(saveProjectFile(project, 'solo-lectura.txt', 'cambiado\n', sha(Buffer.from('fijo\n')), folders));
  check('3.14 uno de solo lectura no se reemplaza', blocked instanceof FileWriteError && blocked.text.key === 'fileSaveBlocked');
  check('3.15 queda como estaba, sin temporales', (await readFile(locked, 'utf8')) === 'fijo\n' && (await noTemporaries(project)));
  await chmod(locked, 0o644);

  const target = path.join(project, 'atomico.txt');
  await writeFile(target, 'antes\n');
  const refused = await thrown(writeAtomically(target, Buffer.from('despues\n'), { beforeRename: async () => { throw new Error('no'); } }));
  check('3.16 si algo falla antes del rename, el destino no se toca y el temporal se borra',
    refused !== null && (await readFile(target, 'utf8')) === 'antes\n' && (await noTemporaries(project)));
}

// --- 4. Archivos sin carpetas de CLI -------------------------------------------------
{
  const open = await listDirectory(home, '', NO_CLI_FOLDERS, { includeHidden: true });
  check('4.1 control: sin el guardia, el arbol de la carpeta de usuario lista .claude', open.entries.some((entry) => entry.name === '.claude'));
  const guarded = await listDirectory(home, '', folders, { includeHidden: true });
  const plain = await listDirectory(home, '', folders);
  check('4.2 con el guardia no la lista, ni con el ojo abierto', !guarded.entries.some((entry) => entry.name === '.claude'));
  check('4.3 ni la cuenta entre lo escondido: el ojo la mostraria', plain.hiddenCount === (await listDirectory(home, '', NO_CLI_FOLDERS)).hiddenCount);
  if (cliLink) {
    check('4.4 control: sin el guardia, el enlace hacia ella se lista', open.entries.some((entry) => entry.name === 'enlace-cli'));
    check('4.5 con el guardia, el enlace tampoco', !guarded.entries.some((entry) => entry.name === 'enlace-cli'));
  } else {
    console.log('OMITIDO 4.4 y 4.5 junction: el sistema no dejo crearla');
  }
  const inside = await thrown(listDirectory(home, '.claude', folders));
  check('4.6 no entra', inside instanceof InvalidPathError && inside.text.key === 'cliFolderClosed');
  const read = await thrown(readPreview(home, '.claude/.credentials.json', folders));
  check('4.7 no lee nada de adentro', read instanceof InvalidPathError && read.text.key === 'cliFolderClosed');
  if (cliLink) {
    const viaLink = await thrown(readPreview(home, 'enlace-cli/.credentials.json', folders));
    check('4.8 ni por el enlace', viaLink instanceof InvalidPathError && viaLink.text.key === 'cliFolderClosed');
  }

  const found = await searchFiles(home, 'credentials', NO_CLI_FOLDERS, { includeHidden: true });
  check('4.9 control: sin el guardia, la busqueda encuentra las credenciales', found.entries.some((entry) => entry.name === '.credentials.json'));
  const searched = await searchFiles(home, 'credentials', folders, { includeHidden: true });
  check('4.10 con el guardia no las encuentra', searched.entries.length === 0, json(searched.entries.map((entry) => entry.path)));
  const linked = await existingPaths(home, ['.claude/.credentials.json', '.claude', 'proyecto/src/a.ts', 'proyecto'], folders);
  check('4.11 los enlaces del hilo tampoco las vuelven enlace, ni la carpeta de la CLI una carpeta que se abre',
    json(linked) === json({ files: ['proyecto/src/a.ts'], directories: ['proyecto'] }), json(linked));

  const fromInside = await thrown(listDirectory(cliDir, '', folders));
  const searchInside = await thrown(searchFiles(cliDir, 'credentials', folders));
  check('4.12 un proyecto que cae entero en una no lista ni busca nada',
    fromInside instanceof InvalidPathError && searchInside instanceof InvalidPathError);

  if (windows) {
    const upper = await cliFolders([cliDir.toUpperCase()]);
    check('4.13 en Windows, sin distinguir mayusculas', upper.holds(path.join(cliDir, '.credentials.json')));
  } else {
    console.log('OMITIDO 4.13 mayusculas: solo en Windows');
  }
  check('4.14 una CLI que no esta instalada se cuida igual', (await cliFolders([path.join(home, '.codex')])).holds(path.join(home, '.codex', 'auth.json')));
}

// --- 5. El protocolo ---------------------------------------------------------------
{
  const hash = sha(Buffer.from('x'));
  const client = (message) => shared.parseClientMessage(json(message));
  const write = { type: 'files.write', terminalId: 't1', requestId: 'r1', path: '.env', text: 'A=1\n', baseHash: hash };
  check('5.1 files.write pasa con ruta, texto y huella', json(client(write)) === json(write));
  check('5.2 sin huella con forma, sin texto o sin requestId no pasa',
    client({ ...write, baseHash: 'abc' }) === null && client({ ...write, text: undefined }) === null && client({ ...write, requestId: undefined }) === null);
  check('5.3 un texto vacio si pasa: vaciar un archivo es guardarlo', client({ ...write, text: '' })?.text === '');

  const server = (message) => shared.parseServerMessage(json(message));
  const preview = { path: '.env', language: 'bash', text: 'A=1\n', sizeBytes: 4, truncated: false, binary: false, editable: true, hash };
  const saved = { type: 'files.saved', terminalId: 't1', requestId: 'r1', path: '.env', outcome: 'saved', preview };
  check('5.4 files.saved con el archivo como quedo', json(server(saved)) === json(saved));
  check('5.5 guardado sin archivo no dice nada, y se descarta', server({ ...saved, preview: null }) === null);
  check('5.6 "cambio" sin archivo es que ya no esta', server({ ...saved, outcome: 'changed', preview: null })?.preview === null);
  check('5.7 un resultado desconocido o una vista rota se descartan',
    server({ ...saved, outcome: 'copied' }) === null && server({ ...saved, outcome: 'changed', preview: { path: 1 } }) === null);

  const hello = (extra) => server({ type: 'hello', protocolVersion: shared.PROTOCOL_VERSION, agents: [], defaultAgent: null, platform: 'win32', defaultCwd: 'D:\\x', shellName: null, ...extra });
  check('5.8 un servidor anterior no dice fileWrite, y el visor no ofrece Editar', hello({}).fileWrite === false && hello({ fileWrite: true }).fileWrite === true);
  check('5.9 el error de guardar tiene su codigo', shared.SERVER_ERROR_CODES.includes('write-failed'));
  check('5.10 la version del protocolo no cambio: todo es aditivo', shared.PROTOCOL_VERSION === 8);
}

// --- 6. El cableado, leido como texto -------------------------------------------------
{
  const { readFileSync } = await import('node:fs');
  const socket = readFileSync(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
  check('6.1 el servidor anuncia que guarda, y guarda por saveProjectFile',
    socket.includes('fileWrite: true,') && /case 'files\.write':[\s\S]{0,900}saveProjectFile\(cwd, message\.path, message\.text, message\.baseHash, await folders\)/.test(socket));
  check('6.2 leer, listar, buscar y abrir pasan por las carpetas de las CLIs',
    socket.includes('listDirectory(cwd, message.path, await folders') &&
      socket.includes('searchFiles(cwd, message.query, await folders') &&
      socket.includes('readPreview(cwd, message.path, await folders)') &&
      /case 'files\.reveal':[\s\S]{0,600}\(await folders\)\.contains\(absolute\)/.test(socket));
}

// --- 7. Imagenes y PDF, y si un archivo cambio (Hito 65, §6.4, §6.31) ------------------
{
  const { readFileSync } = await import('node:fs');
  const { open: openFile } = await import('node:fs/promises');
  const { once } = await import('node:events');
  const { DocVersions } = await import('../src/doc-version.ts');
  const { fileVersion, locateMedia, resolveForFiles } = await import('../src/file-browser.ts');
  const { MediaPasses, MEDIA_MAX_BYTES, HOST_OWNER, deviceOwner, mediaUrl, serveMedia } = await import('../src/media-passes.ts');

  const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(40, 7)]);
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 9)]);
  // Un PDF sin un NUL en el primer bloque: antes se mostraba como texto.
  const PDF = Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'latin1');
  await mkdir(path.join(project, 'media'), { recursive: true });
  await writeFile(path.join(project, 'media', 'foto.png'), PNG);
  await writeFile(path.join(project, 'media', 'doc.pdf'), PDF);
  await writeFile(path.join(project, 'media', 'falso.png'), '<html><script>alert(1)</script></html>');
  await writeFile(path.join(project, 'media', 'falso.pdf'), '<html><body>no soy un PDF</body></html>');
  await writeFile(path.join(project, 'media', 'sin-extension'), PNG);
  await writeFile(path.join(project, 'media', 'dibujo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  // Uno de mas del tope, sin escribir 30 MB: la cabecera y el resto en cero.
  const bigPdf = path.join(project, 'media', 'enorme.pdf');
  const handle = await openFile(bigPdf, 'w');
  await handle.write(PDF, 0, PDF.length, 0);
  await handle.truncate(MEDIA_MAX_BYTES.pdf + 1);
  await handle.close();
  // Y uno justo en el tope, para cortarle el pedido por la mitad.
  const longPdf = path.join(project, 'media', 'largo.pdf');
  const longPdfHandle = await openFile(longPdf, 'w');
  await longPdfHandle.write(PDF, 0, PDF.length, 0);
  await longPdfHandle.truncate(MEDIA_MAX_BYTES.pdf);
  await longPdfHandle.close();
  await writeFile(path.join(cliDir, 'captura.png'), PNG);

  const png = await readPreview(project, 'media/foto.png', folders);
  check('7.1 una imagen se reconoce por sus bytes: binaria, con media', png.binary === true && json(png.media) === json({ kind: 'image', mediaType: 'image/png' }));
  check('7.2 control: el PDF del fixture no trae un NUL', !PDF.includes(0));
  const pdf = await readPreview(project, 'media/doc.pdf', folders);
  check('7.3 un PDF se reconoce por su cabecera aunque parezca texto', pdf.binary === true && json(pdf.media) === json({ kind: 'pdf', mediaType: 'application/pdf' }));
  const fakePng = await readPreview(project, 'media/falso.png', folders);
  const fakePdf = await readPreview(project, 'media/falso.pdf', folders);
  check('7.4 un .png que no es imagen y un .pdf que es HTML: lo de siempre, sin media',
    fakePng.media === undefined && fakePng.binary === false && fakePdf.media === undefined && fakePdf.binary === false);
  check('7.5 una imagen sin extension se reconoce igual', (await readPreview(project, 'media/sin-extension', folders)).media?.kind === 'image');
  check('7.6 un SVG no se muestra como imagen: puede llevar codigo', (await readPreview(project, 'media/dibujo.svg', folders)).media === undefined);
  check('7.7 control: el PDF enorme pasa el tope', (await stat(bigPdf)).size > MEDIA_MAX_BYTES.pdf);
  const big = await readPreview(project, 'media/enorme.pdf', folders);
  check('7.8 uno de mas del tope: binario y sin media, "No se muestra"', big.binary === true && big.media === undefined);

  const browser = readFileSync(new URL('../src/file-browser.ts', import.meta.url), 'utf8');
  const previewBody = browser.slice(browser.indexOf('export async function readPreview'), browser.indexOf('export async function fileVersion'));
  check('7.9 la vista previa lee solo la cabeza: un archivo grande no se carga entero',
    previewBody.length > 0 && !/readFile\(/.test(previewBody) && previewBody.includes('readHead(absolute, MAX_PREVIEW_BYTES + 1)'));

  // La version: la de lo que se mostro y la de lo que se pregunta despues coinciden.
  const lf = await readPreview(project, 'lf.env', folders);
  const versions = new DocVersions();
  const asked = await fileVersion(project, 'lf.env', folders, versions);
  check('7.10 todo llega con su version, y preguntar da la misma mientras no cambie',
    lf.version === sha(await readFile(path.join(project, 'lf.env'))) && asked.state === 'version' && asked.version === lf.version && png.version === sha(PNG),
    json({ shown: lf.version, asked }));
  check('7.11 uno grande se versiona por tamano y fecha', big.version?.startsWith('s:') === true);
  check('7.12 uno que se borro: gone', (await fileVersion(project, 'no-esta.md', folders, versions)).state === 'gone');
  const readsBefore = versions.reads;
  const outsideVersion = await fileVersion(project, '../afuera/secreto.txt', folders, versions);
  const cliVersion = await fileVersion(home, '.claude/.credentials.json', folders, versions);
  const linkVersion = cliLink ? await fileVersion(home, 'enlace-cli/.credentials.json', folders, versions) : { state: 'unknown' };
  if (!cliLink) console.log('OMITIDO 7.13 por el enlace: el sistema no dejo crear la junction');
  check('7.13 fuera del proyecto, en la carpeta de una CLI o por un enlace hacia ella: unknown, sin leer nada',
    outsideVersion.state === 'unknown' && cliVersion.state === 'unknown' && linkVersion.state === 'unknown' && versions.reads === readsBefore);

  // Las guardas del pase son las de leer.
  const located = await locateMedia(project, 'media/foto.png', folders);
  check('7.14 una imagen del proyecto se ubica para darle un pase', located !== null && located.media.mediaType === 'image/png');
  check('7.15 un .png que no es imagen, o uno de mas del tope, no',
    (await locateMedia(project, 'media/falso.png', folders)) === null && (await locateMedia(project, 'media/enorme.pdf', folders)) === null);
  const outsideMedia = await thrown(locateMedia(project, '../afuera/secreto.txt', folders));
  const cliMedia = await thrown(locateMedia(home, '.claude/captura.png', folders));
  const linkMedia = cliLink ? await thrown(locateMedia(home, 'enlace-cli/captura.png', folders)) : new InvalidPathError({ key: 'cliFolderClosed' });
  check('7.16 ni fuera del proyecto ni en la carpeta de una CLI, ni por un enlace hacia ella, aunque sea una imagen',
    outsideMedia instanceof InvalidPathError && cliMedia instanceof InvalidPathError && cliMedia.text.key === 'cliFolderClosed' &&
      linkMedia instanceof InvalidPathError);

  // Un video se ve en el hilo (§6.33.1), y Archivos sigue como estaba: "No se muestra" y sus dos botones.
  await writeFile(path.join(project, 'media', 'clip.mp4'), MP4);
  const longClip = path.join(project, 'media', 'largo.mp4');
  const longHandle = await openFile(longClip, 'w');
  await longHandle.write(MP4, 0, MP4.length, 0);
  await longHandle.truncate(MEDIA_MAX_BYTES.pdf * 3);
  await longHandle.close();
  const clip = await readPreview(project, 'media/clip.mp4', folders);
  check('7.35 un .mp4 en Archivos sigue igual: binario, sin media, y sin nada a que darle un pase',
    clip.binary === true && clip.media === undefined && (await locateMedia(project, 'media/clip.mp4', folders)) === null);

  // El pase.
  let now = 1_000_000;
  const passes = new MediaPasses(() => now, 10 * 60_000);
  const grant = { owner: HOST_OWNER, mediaType: 'image/png', fileName: 'foto.png', locate: () => resolveForFiles(project, 'media/foto.png', folders) };
  const pass = passes.issue(grant);
  check('7.17 el pase: 128 bits al azar, uno distinto cada vez', /^[A-Za-z0-9_-]{22}$/.test(pass) && passes.issue(grant) !== pass);
  check('7.18 le sirve a quien lo pidio, y a otro no', passes.redeem(pass, HOST_OWNER) === grant && passes.redeem(pass, deviceOwner('tel')) === null);
  check('7.19 una ruta o un nombre no son un pase',
    passes.redeem('foto.png', HOST_OWNER) === null && passes.redeem('../../afuera/secreto.txt', HOST_OWNER) === null);
  now += 10 * 60_000;
  check('7.20 vence a los 10 minutos', passes.redeem(pass, HOST_OWNER) === null);

  // La ruta, con un express de verdad en loopback y la misma funcion que sirve.
  const express = (await import('express')).default;
  const app = express();
  const routePasses = new MediaPasses();
  app.get('/api/files/media/:pass', (request, response) => {
    const found = routePasses.redeem(String(request.params.pass), HOST_OWNER);
    if (found === null) {
      response.status(404).end();
      return;
    }
    void serveMedia(request, response, found);
  });
  // Uno que el navegador ya corto cuando el servidor llega a abrir el archivo.
  let lateArrived = () => undefined;
  app.get('/tarde', (request, response) => {
    void serveMedia(request, response, {
      owner: HOST_OWNER,
      mediaType: 'application/pdf',
      fileName: 'largo.pdf',
      locate: async () => {
        const closed = once(response, 'close');
        lateArrived();
        await closed;
        return longPdf;
      },
    });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const issue = (relative, mediaType) =>
      mediaUrl(routePasses.issue({ owner: HOST_OWNER, mediaType, fileName: path.basename(relative), locate: () => resolveForFiles(project, relative, folders) }));

    const whole = await fetch(base + issue('media/foto.png', 'image/png'));
    const body = Buffer.from(await whole.arrayBuffer());
    check('7.21 la ruta sirve la imagen con el tipo de su firma, nosniff, sin cache, inline y sin referer',
      whole.status === 200 && whole.headers.get('content-type') === 'image/png' && whole.headers.get('x-content-type-options') === 'nosniff' &&
        whole.headers.get('cache-control') === 'no-store' && /^inline;/.test(whole.headers.get('content-disposition') ?? '') && body.equals(PNG) &&
        whole.headers.get('referrer-policy') === 'no-referrer');
    const pdfUrl = issue('media/doc.pdf', 'application/pdf');
    const part = await fetch(base + pdfUrl, { headers: { Range: 'bytes=0-7' } });
    const partBody = Buffer.from(await part.arrayBuffer());
    check('7.22 por partes, si el visor lo pide (S6)',
      part.status === 206 && part.headers.get('content-range') === `bytes 0-7/${PDF.length}` && partBody.equals(PDF.subarray(0, 8)));
    const beyond = await fetch(base + pdfUrl, { headers: { Range: `bytes=${PDF.length + 10}-` } });
    check('7.23 un tramo fuera del archivo: 416', beyond.status === 416);
    const byName = await fetch(base + '/api/files/media/foto.png');
    const byPath = await fetch(base + '/api/files/media/' + encodeURIComponent('../media/foto.png'));
    check('7.24 la ruta nunca recibe un nombre de archivo', byName.status === 404 && byPath.status === 404);

    // Cambiado entre el pase y la descarga.
    const swap = path.join(project, 'media', 'cambia.png');
    await writeFile(swap, PNG);
    const swapUrl = issue('media/cambia.png', 'image/png');
    await writeFile(swap, '<html><script>alert(1)</script></html>');
    const swapped = await fetch(base + swapUrl);
    await writeFile(swap, JPEG);
    const otherImage = await fetch(base + swapUrl);
    check('7.25 un archivo cambiado por uno que no es imagen, o por otra imagen, no se sirve con el pase viejo',
      swapped.status === 404 && otherImage.status === 404 && swapped.headers.get('content-type')?.startsWith('text/plain') === true);
    await writeFile(swap, MP4);
    const imageToVideo = await fetch(base + swapUrl);
    await rm(swap);
    const deleted = await fetch(base + swapUrl);
    check('7.26 uno que se borro: 404', deleted.status === 404);

    // Un video (§6.33.1): por partes y sin tope, que es como lo pide el navegador.
    const videoPart = await fetch(base + issue('media/clip.mp4', 'video/mp4'), { headers: { Range: 'bytes=4-11' } });
    const videoBody = Buffer.from(await videoPart.arrayBuffer());
    const longPart = await fetch(base + issue('media/largo.mp4', 'video/mp4'), { headers: { Range: 'bytes=0-7' } });
    await longPart.arrayBuffer();
    check('7.36 un video se sirve por partes, con su tipo y nosniff, y sin tope de tamano',
      videoPart.status === 206 && videoPart.headers.get('content-type') === 'video/mp4' && videoBody.toString('latin1') === 'ftypisom' &&
        videoPart.headers.get('content-range') === `bytes 4-11/${MP4.length}` && videoPart.headers.get('x-content-type-options') === 'nosniff' &&
        longPart.status === 206 && longPart.headers.get('content-range') === `bytes 0-7/${MEDIA_MAX_BYTES.pdf * 3}`,
      json({ part: videoPart.status, long: longPart.status }));
    const changed = path.join(project, 'media', 'cambia.mp4');
    await writeFile(changed, MP4);
    const changedUrl = issue('media/cambia.mp4', 'video/mp4');
    const before = await fetch(base + changedUrl);
    await before.arrayBuffer();
    const statuses = [];
    for (const bytes of [boxed('heic'), boxed('M4A '), PNG, '<html><script>alert(1)</script></html>']) {
      await writeFile(changed, bytes);
      statuses.push((await fetch(base + changedUrl)).status);
    }
    check('7.37 el pase de un video no sirve lo que ya no es un video (una foto HEIC, un audio, una imagen, una pagina), ni el de una imagen un video',
      before.status === 200 && json(statuses) === json([404, 404, 404, 404]) && imageToVideo.status === 404,
      json({ before: before.status, statuses, imageToVideo: imageToVideo.status }));

    // Un navegador corta el pedido al tener el primer cuadro, al saltar y al cerrar el video.
    const { default: http } = await import('node:http');
    const longUrl = issue('media/largo.pdf', 'application/pdf');
    opens.paths.length = 0;
    const whole2 = await fetch(base + longUrl);
    const wholeBytes = (await whole2.arrayBuffer()).byteLength;
    check('7.38 control: uno que se baja entero se abre una vez y se cierra',
      wholeBytes === MEDIA_MAX_BYTES.pdf && opens.paths.length === 1 && (await until(() => opens.alive.size === 0)), json({ wholeBytes, opens: opens.paths.length }));
    for (let turn = 0; turn < 3; turn++) {
      await new Promise((resolve) => {
        const request = http.get(base + longUrl, { agent: false }, (response) => {
          response.once('data', () => request.destroy());
          response.on('close', resolve);
          response.on('error', () => undefined);
        });
        request.on('error', () => undefined);
      });
    }
    check('7.39 si el navegador corta el pedido a la mitad, el archivo se cierra igual',
      opens.paths.length === 4 && (await until(() => opens.alive.size === 0)), `${opens.alive.size} abiertos de ${opens.paths.length}`);
    opens.alive.clear();
    for (let turn = 0; turn < 3; turn++) {
      const arrived = new Promise((resolve) => { lateArrived = resolve; });
      const request = http.get(`${base}/tarde`, { agent: false });
      request.on('error', () => undefined);
      await arrived;
      request.destroy();
    }
    check('7.40 y si lo corta antes de que el servidor abra el archivo, tambien',
      (await until(() => opens.paths.length === 7)) && (await until(() => opens.alive.size === 0)), `${opens.alive.size} abiertos de ${opens.paths.length}`);
  } finally {
    server.close();
  }

  // El protocolo.
  const client = (message) => shared.parseClientMessage(json(message));
  const server2 = (message) => shared.parseServerMessage(json(message));
  const check1 = { type: 'docs.check', terminalId: 't1', requestId: 'r1', docs: [{ kind: 'file', path: 'a.md' }, { kind: 'plan', ref: 'proj:docs/plan.md' }] };
  check('7.27 docs.check pasa con archivos por ruta y planes por ref', json(client(check1)) === json(check1));
  check('7.28 uno sin forma, o demasiados, no pasa: la respuesta va por posicion',
    client({ ...check1, docs: [{ kind: 'file' }] }) === null && client({ ...check1, docs: Array.from({ length: shared.DOCS_CHECK_MAX + 1 }, () => ({ kind: 'file', path: 'a' })) }) === null);
  const checked = { type: 'docs.checked', terminalId: 't1', requestId: 'r1', results: [{ state: 'version', version: lf.version }, { state: 'gone' }, { state: 'unknown' }] };
  check('7.29 docs.checked con version, gone y unknown', json(server2(checked)) === json(checked));
  const media = { type: 'files.media', terminalId: 't1', requestId: 'r2', path: 'media/foto.png' };
  check('7.30 files.media pasa con la ruta relativa', json(client(media)) === json(media));
  const ready = { type: 'files.mediaReady', terminalId: 't1', requestId: 'r2', path: 'media/foto.png', url: '/api/files/media/' + 'a'.repeat(22) };
  check('7.31 files.mediaReady solo acepta una direccion de pase de este servidor',
    server2(ready)?.url === ready.url && server2({ ...ready, url: 'https://ejemplo.com/x.png' })?.url === null && server2({ ...ready, url: '/api/notes/files/x' })?.url === null);
  check('7.32 la vista previa conserva version y media; media sin binario, o con un tipo que no es el suyo, se descarta',
    json(shared.parseFilePreview(png)) === json(png) &&
      shared.parseFilePreview({ ...png, binary: false }).media === undefined &&
      shared.parseFilePreview({ ...png, media: { kind: 'pdf', mediaType: 'image/png' } }).media === undefined &&
      shared.parseFilePreview({ ...png, media: { kind: 'image', mediaType: 'image/svg+xml' } }).media === undefined);
  const plan = shared.parsePlanContent({ fileName: 'proj:plan.md', text: 'x', truncated: false, version: lf.version });
  check('7.33 un plan conserva su version; sin forma, se descarta',
    plan?.version === lf.version && shared.parsePlanContent({ fileName: 'p', text: 'x', truncated: false, version: 'con espacios' })?.version === undefined);

  const socket = readFileSync(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
  check('7.34 docs.check y files.media pasan por las guardas de leer',
    /case 'docs\.check':[\s\S]{0,900}fileVersion\(cwd, doc\.path, closed, docVersions\)/.test(socket) &&
      /case 'files\.media':[\s\S]{0,1000}locateMedia\(cwd, relativePath, closed\)[\s\S]{0,700}locate: \(\) => resolveForFiles\(cwd, relativePath, closed\)/.test(socket));
}

// --- 8. Lo que nombra el agente (§6.33.1, 21-12-2026) -----------------------------------
{
  const { readFileSync } = await import('node:fs');
  const { open: openFile, utimes } = await import('node:fs/promises');
  const { MEDIA_MAX_BYTES } = await import('../src/media-passes.ts');
  const named = await import('../src/named-paths.ts');
  const { showInFolderCommand } = await import('../src/reveal.ts');

  const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(40, 7)]);
  await writeFile(path.join(outside, 'captura.png'), PNG);
  await writeFile(path.join(outside, 'falsa.png'), '<html><script>alert(1)</script></html>');
  const bigImage = path.join(outside, 'enorme.png');
  const handle = await openFile(bigImage, 'w');
  await handle.write(PNG, 0, PNG.length, 0);
  await handle.truncate(MEDIA_MAX_BYTES.image + 1);
  await handle.close();
  await writeFile(path.join(cliDir, 'captura.png'), PNG);

  const platform = process.platform;
  const rootOf = { cwd: project, platform };
  const at = Date.now();
  const event = (textOf, role = 'assistant', when = at) => ({
    eventId: 'e1',
    role,
    at: when,
    parts: [{ kind: 'text', text: textOf }],
    model: null,
    usage: null,
    effort: null,
    durationMs: null,
  });
  const code = (value) => `\`${value}\``;
  const mentions = [
    path.join(outside, 'captura.png'),
    outside,
    path.join(outside, 'secreto.txt'),
    path.join(outside, 'falsa.png'),
    bigImage,
    'media/foto.png',
    'src/a.ts',
    path.join(outside, 'no-esta.png'),
    path.join(cliDir, 'captura.png'),
    cliDir,
    path.join(home, 'enlace-cli', 'captura.png'),
    '\\\\servidor\\share\\captura.png',
  ];
  const message = event(`Te deje: ${mentions.map(code).join(', ')}.`);
  opens.paths.length = 0;
  const found = await named.inspectNamedPaths(message, rootOf, folders);
  const readFor = () => opens.paths.map((file) => path.relative(root, file).split(path.sep).join('/')).sort();
  const imagesRead = readFor();
  const kinds = Object.fromEntries(found.map((item) => [item.path, item.kind]));
  check('8.1 una imagen de afuera, una carpeta y un archivo de afuera, y una imagen del proyecto',
    kinds[path.join(outside, 'captura.png')] === 'image' && kinds[outside] === 'directory' &&
      kinds[path.join(outside, 'secreto.txt')] === 'file' && kinds['media/foto.png'] === 'image',
    json(found));
  check('8.2 una imagen lo es por sus bytes y con el tope: una falsa o una enorme es un archivo, que solo se muestra en su carpeta',
    kinds[path.join(outside, 'falsa.png')] === 'file' && kinds[bigImage] === 'file');
  check('8.3 del proyecto solo las imagenes: un archivo lo abre Archivos (§6.33)', kinds['src/a.ts'] === undefined);
  check('8.4 lo que no esta, la carpeta de una CLI (ella o algo de adentro), un enlace hacia ella y una ruta de red no se ofrecen',
    kinds[path.join(outside, 'no-esta.png')] === undefined && kinds[path.join(cliDir, 'captura.png')] === undefined &&
      kinds[cliDir] === undefined && kinds[path.join(home, 'enlace-cli', 'captura.png')] === undefined &&
      found.every((item) => !item.path.startsWith('\\\\')),
    json(Object.keys(kinds)));
  if (!cliLink) console.log('OMITIDO el enlace hacia la carpeta de la CLI en 8.4: el sistema no dejo crear la junction');
  check('8.5 la posicion es la de namedPathsOf del texto, que la pagina usa para pedirla',
    found.every((item) => {
      const mention = shared.namedPathsOf(named.agentTextOf(message), rootOf)[item.index];
      return mention !== undefined && mention.path === item.path && mention.place === item.place;
    }));
  check('8.6 lo que escribio el usuario no nombra nada', (await named.inspectNamedPaths(event(code(path.join(outside, 'captura.png')), 'user'), rootOf, folders)).length === 0);

  const capturaAt = found.find((item) => item.path === path.join(outside, 'captura.png'))?.index ?? -1;
  const located = await named.locateNamedAt(message, capturaAt, rootOf, folders);
  check('8.7 se ubica por mensaje y posicion, con el tipo de su firma; una posicion que no esta, no',
    located?.absolute === path.join(outside, 'captura.png') && located?.mediaType === 'image/png' &&
      (await named.locateNamedAt(message, 39, rootOf, folders)) === null);

  // Cambio en el disco despues del mensaje: la miniatura mostraria otra.
  const shot = path.join(outside, 'captura.png');
  const asOf = (seconds) => new Date(at + seconds * 1000);
  await utimes(shot, asOf(30), asOf(30));
  const later = (await named.inspectNamedPaths(message, rootOf, folders)).find((item) => item.path === shot);
  await utimes(shot, asOf(1), asOf(1));
  const within = (await named.inspectNamedPaths(message, rootOf, folders)).find((item) => item.path === shot);
  const undated = (await named.inspectNamedPaths({ ...message, at: 0 }, rootOf, folders)).find((item) => item.path === shot);
  check('8.8 una imagen que cambio despues del mensaje se marca replaced; dentro del margen, o sin hora en el mensaje, no',
    later?.replaced === true && within?.replaced === false && undated?.replaced === false, json({ later, within, undated }));

  // Despues del pase: la misma ruta vuelve a pasar las guardas.
  const swapped = path.join(outside, 'cambia.png');
  await writeFile(swapped, PNG);
  const swapMessage = event(code(swapped));
  const first = await named.locateNamedAt(swapMessage, 0, rootOf, folders);
  await rm(swapped);
  let relinked = false;
  if (cliLink) {
    relinked = await linkDir(cliDir, swapped);
  }
  const again = first === null ? null : await named.locateNamed(first.mention, project, folders, platform);
  check('8.9 al servir se vuelve a ubicar: borrada, o cambiada por un enlace a la carpeta de una CLI, ya no es una imagen',
    first?.kind === 'image' && (again === null || again.kind !== 'image'), json({ first: first?.kind, again: again?.kind, relinked }));

  const source = readFileSync(new URL('../src/named-paths.ts', import.meta.url), 'utf8');
  const locateBody = source.slice(source.indexOf('export async function locateNamed('), source.indexOf('export function replacedAfter'));
  check('8.10 de un archivo solo se lee la cabeza, y solo de uno que se llama como una imagen: secreto.txt no se abre',
    json(imagesRead) === json(['afuera/captura.png', 'afuera/enorme.png', 'afuera/falsa.png', 'home/proyecto/media/foto.png']) &&
      (locateBody.match(/sniff\(/g) ?? []).length === 1 && !/readFile\(/.test(source), json(imagesRead));

  check('8.11 una ruta absoluta local, nunca de red ni sin normalizar',
    named.isLocalAbsolute('C:\\x\\y.png', 'win32') && !named.isLocalAbsolute('C:/x/y.png', 'win32') &&
      !named.isLocalAbsolute('\\\\servidor\\x\\y.png', 'win32') && !named.isLocalAbsolute('\\\\?\\C:\\x.png', 'win32') &&
      !named.isLocalAbsolute('C:\\x\\..\\y.png', 'win32') && !named.isLocalAbsolute('x\\y.png', 'win32') &&
      named.isLocalAbsolute('/home/ana/y.png', 'linux') && !named.isLocalAbsolute('//servidor/y.png', 'linux') &&
      !named.isLocalAbsolute('/home/ana/../y.png', 'linux') && !named.isLocalAbsolute('C:\\x\u0000.png', 'win32'));

  // Los videos (25-12-2026): un .mp4 que nombra el agente, con las mismas guardas que una imagen.
  await writeFile(path.join(outside, 'clip.mp4'), MP4);
  await writeFile(path.join(outside, 'falso.mp4'), '<html><script>alert(1)</script></html>');
  await writeFile(path.join(outside, 'foto-iphone.mp4'), boxed('heic'));
  await writeFile(path.join(outside, 'nota-de-voz.mp4'), boxed('M4A '));
  await writeFile(path.join(outside, 'clip.mov'), MP4);
  await writeFile(path.join(project, 'media', 'falso.mp4'), 'no soy un video\n');
  await writeFile(path.join(cliDir, 'clip.mp4'), MP4);
  const hugeClip = path.join(outside, 'enorme.mp4');
  const hugeHandle = await openFile(hugeClip, 'w');
  await hugeHandle.write(MP4, 0, MP4.length, 0);
  await hugeHandle.truncate(MEDIA_MAX_BYTES.pdf * 3);
  await hugeHandle.close();
  const videoMessage = event([
    path.join(outside, 'clip.mp4'),
    hugeClip,
    path.join(outside, 'falso.mp4'),
    path.join(outside, 'foto-iphone.mp4'),
    path.join(outside, 'nota-de-voz.mp4'),
    path.join(outside, 'clip.mov'),
    'media/clip.mp4',
    'media/falso.mp4',
    'media/no-esta.mp4',
    path.join(cliDir, 'clip.mp4'),
    path.join(home, 'enlace-cli', 'clip.mp4'),
    '\\\\servidor\\share\\clip.mp4',
  ].map(code).join(', '));
  opens.paths.length = 0;
  const videos = await named.inspectNamedPaths(videoMessage, rootOf, folders);
  const videosRead = readFor();
  const videoKinds = Object.fromEntries(videos.map((item) => [item.path, item.kind]));
  check('8.17 un .mp4, del proyecto o de afuera, es un video por sus bytes, y sin tope de tamano',
    videoKinds[path.join(outside, 'clip.mp4')] === 'video' && videoKinds['media/clip.mp4'] === 'video' && videoKinds[hugeClip] === 'video', json(videoKinds));
  check('8.18 uno que no es un video (una pagina, una foto del iPhone, un audio) es un archivo mas afuera, y nada en el proyecto; otro formato no se mira',
    videoKinds[path.join(outside, 'falso.mp4')] === 'file' && videoKinds[path.join(outside, 'foto-iphone.mp4')] === 'file' &&
      videoKinds[path.join(outside, 'nota-de-voz.mp4')] === 'file' && videoKinds[path.join(outside, 'clip.mov')] === 'file' &&
      !('media/falso.mp4' in videoKinds) && !('media/no-esta.mp4' in videoKinds), json(videoKinds));
  check('8.19 ni en la carpeta de una CLI, ni por un enlace hacia ella, ni de red: no se ofrece ni se abre',
    videos.length === 7 &&
      json(videosRead) === json([
        'afuera/clip.mp4', 'afuera/enorme.mp4', 'afuera/falso.mp4', 'afuera/foto-iphone.mp4', 'afuera/nota-de-voz.mp4',
        'home/proyecto/media/clip.mp4', 'home/proyecto/media/falso.mp4',
      ]), json({ found: videos.length, videosRead }));
  const clipPath = path.join(outside, 'clip.mp4');
  const videoAt = await named.locateNamedAt(videoMessage, videos.find((item) => item.path === clipPath)?.index ?? 39, rootOf, folders);
  check('8.20 se ubica por mensaje y posicion, con el tipo de su firma', videoAt?.absolute === clipPath && videoAt?.mediaType === 'video/mp4', json(videoAt));
  await utimes(clipPath, asOf(30), asOf(30));
  const redone = (await named.inspectNamedPaths(videoMessage, rootOf, folders)).find((item) => item.path === clipPath);
  await utimes(clipPath, asOf(1), asOf(1));
  const sameClip = (await named.inspectNamedPaths(videoMessage, rootOf, folders)).find((item) => item.path === clipPath);
  check('8.21 un video que se rehizo despues del mensaje se marca replaced; dentro del margen, no',
    redone?.kind === 'video' && redone.replaced === true && sameClip?.replaced === false, json({ redone, sameClip }));

  // El explorador, sin cmd: un & de la ruta no es otro comando.
  const dir = showInFolderCommand('C:\\Mis cosas\\a&calc', true, 'win32', 'C:\\Windows');
  const fileCmd = showInFolderCommand('C:\\Mis cosas\\a,b&c.png', false, 'win32', 'C:\\Windows');
  check('8.12 en Windows, el explorador directo: la carpeta abierta y el archivo elegido, entre comillas armadas aca',
    json(dir) === json({ command: 'C:\\Windows\\explorer.exe', args: ['"C:\\Mis cosas\\a&calc"'], verbatim: true }) &&
      json(fileCmd) === json({ command: 'C:\\Windows\\explorer.exe', args: ['/select,"C:\\Mis cosas\\a,b&c.png"'], verbatim: true }),
    json({ dir, fileCmd }));
  check('8.13 una comilla o un NUL no se escriben en esa linea',
    showInFolderCommand('C:\\a"&calc&"', true, 'win32') === null && showInFolderCommand('C:\\a\u0000', false, 'win32') === null);
  check('8.14 en macOS se elige el archivo; en Linux se abre su carpeta',
    json(showInFolderCommand('/Users/ana/x.png', false, 'darwin')) === json({ command: 'open', args: ['-R', '/Users/ana/x.png'], verbatim: false }) &&
      json(showInFolderCommand('/home/ana/x.png', false, 'linux')) === json({ command: 'xdg-open', args: ['/home/ana'], verbatim: false }) &&
      json(showInFolderCommand('/home/ana/fotos', true, 'linux')) === json({ command: 'xdg-open', args: ['/home/ana/fotos'], verbatim: false }));

  const socket = readFileSync(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
  const namedCase = socket.slice(socket.indexOf("case 'files.named':"), socket.indexOf("case 'composer.draft':"));
  check('8.15 el socket: la pagina nombra mensajes, y las rutas salen del texto que tiene el servidor, con estas guardas',
    socket.includes('namedPaths: true,') && /conversations\.agentEvents\(terminalId, eventIds\)/.test(namedCase) &&
      /inspectNamedPaths\(event, root, closed\)/.test(namedCase) && /locateNamedAt\(event, index, root, closed\)/.test(namedCase) &&
      /locate: async \(\) => \{\s*const again = await locateNamed\(found\.mention, root\.cwd, closed, root\.platform\);/.test(namedCase));
  check('8.22 el pase sale con el tipo de la firma, y al servir tiene que seguir siendo ese',
    /found === null \|\| found\.mediaType === null/.test(namedCase) && /mediaType: found\.mediaType,/.test(namedCase) &&
      /if \(again === null \|\| again\.mediaType !== found\.mediaType\) throw/.test(namedCase));
  check('8.16 y mostrar en la carpeta va al explorador, nunca a revealPath (cmd)',
    /case 'files\.namedReveal':[\s\S]{0,900}showInFolder\(found\.absolute, found\.kind === 'directory'\)/.test(namedCase) &&
      !namedCase.includes('revealPath('));
}

// --- 9. Abrir con la app del sistema, sin cmd (§6.4, 21-12-2026) -------------------------
{
  const { readFileSync } = await import('node:fs');
  const { revealCommand } = await import('../src/reveal.ts');
  const explorer = (argument) => ({ command: 'C:\\Windows\\explorer.exe', args: [argument], verbatim: true });

  // Por `cmd /c start`, un & en una ruta sin espacios era otro comando, y un %VAR% se expandia.
  const folder = revealCommand('D:\\proyecto\\a&calc', 'win32', 'C:\\Windows');
  const odd = revealCommand('C:\\Mis cosas\\R&D, 2026 ^!%OS%.pdf', 'win32', 'C:\\Windows');
  const driveRoot = revealCommand('C:\\', 'win32', 'C:\\Windows');
  check('9.1 en Windows, el explorador directo, con la ruta entera entre comillas armadas aca y la linea tal cual',
    json(folder) === json(explorer('"D:\\proyecto\\a&calc"')) &&
      json(odd) === json(explorer('"C:\\Mis cosas\\R&D, 2026 ^!%OS%.pdf"')) &&
      json(driveRoot) === json(explorer('"C:\\"')),
    json({ folder, odd, driveRoot }));
  check('9.2 una comilla o un NUL no se escriben en la linea',
    revealCommand('C:\\a"&calc&"', 'win32', 'C:\\Windows') === null && revealCommand('C:\\a\u0000', 'win32', 'C:\\Windows') === null &&
      revealCommand('/home/ana/a\u0000', 'linux') === null);
  const otherRoot = revealCommand('C:\\x', 'win32', 'D:\\Win');
  // Sin SystemRoot en el entorno (pasar undefined toma el valor por defecto, que lo lee).
  const savedRoot = process.env.SystemRoot;
  delete process.env.SystemRoot;
  let noRoot;
  try {
    noRoot = revealCommand('C:\\x', 'win32');
  } finally {
    if (savedRoot !== undefined) process.env.SystemRoot = savedRoot;
  }
  check('9.3 el explorador por su ruta entera, la del sistema, nunca por el nombre suelto',
    otherRoot?.command === 'D:\\Win\\explorer.exe' && noRoot?.command === 'C:\\Windows\\explorer.exe',
    json({ otherRoot, noRoot }));
  check('9.4 en macOS y Linux, open y xdg-open con la ruta como un argumento aparte',
    json(revealCommand('/Users/ana/R&D.pdf', 'darwin')) === json({ command: 'open', args: ['/Users/ana/R&D.pdf'], verbatim: false }) &&
      json(revealCommand('/home/ana/a&b', 'linux')) === json({ command: 'xdg-open', args: ['/home/ana/a&b'], verbatim: false }));

  // El fuente, sin comentarios: lo que se lanza sale de esas funciones, y nada pasa por cmd.
  const code = readFileSync(new URL('../src/reveal.ts', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  const body = (name) => {
    const at = code.indexOf(`function ${name}(`);
    return at === -1 ? '' : code.slice(at, code.indexOf('\n}', at));
  };
  check('9.5 revealPath y showInFolder lanzan lo que arman esas funciones, y nada de reveal.ts pasa por cmd ni por un shell',
    /const plan = revealCommand\(absolutePath\);\s*if \(plan !== null\) launch\(plan\);/.test(body('revealPath')) &&
      /const plan = showInFolderCommand\(absolutePath, isDirectory\);\s*if \(plan !== null\) launch\(plan\);/.test(body('showInFolder')) &&
      /spawn\(plan\.command, plan\.args, \{[^}]*windowsVerbatimArguments: plan\.verbatim,/.test(body('launch')) &&
      (code.match(/spawn\(/g) ?? []).length === 1 && !/\bcmd\b|ComSpec|['"]start['"]|\bshell\s*:/i.test(code));
}

await rm(root, { recursive: true, force: true });

console.log(failures === 0 ? '\nTODO OK' : `\n${failures} FALLO(S)`);
process.exit(failures === 0 ? 0 : 1);
