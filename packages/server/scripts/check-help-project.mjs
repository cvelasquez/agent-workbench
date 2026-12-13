/**
 * Chequeo del proyecto de ayuda (Hito 66, §6.41).
 *
 *   npx tsx scripts/check-help-project.mjs
 *
 * Lo que se rompe sin verse:
 *
 *  - **La carpeta**: lo que lleva, la version en las instrucciones, `AGENTS.md`
 *    igual a `CLAUDE.md`, y el paquete con la misma lista que el repositorio.
 *  - **Se reescribe solo si cambio algo**, y nunca borra lo que no escribio
 *    (una CLI deja la suya, como `.claude/`).
 *  - **No escribe a traves de un enlace**: ni `help`, ni `help/docs`, ni un
 *    archivo. Escribir por ahi seria escribir fuera de la carpeta.
 *  - **El navegador no nombra la carpeta**: `help.open` no lleva ruta, y un
 *    equipo remoto puede abrirla y descartar la oferta (E10).
 *  - **Solo lectura** (E6): una pestana de agente en la carpeta de ayuda arranca
 *    como una revision, y la ayuda no se abre con OpenCode si hay otra CLI. Las
 *    banderas de cada CLI en solo lectura las prueba `check-agent-registry`.
 *  - **La ventana**: el nombre en su idioma (E8), cuando se ofrece, y el verde
 *    de los botones con el robot de la app, para encontrarla de un vistazo.
 *  - **La guia**: dice la version del paquete (E4), sus enlaces llevan a una
 *    seccion que existe, y no tiene rutas de nadie (es publica).
 *  - **Ajustes**: descartar la oferta se guarda una vez y lo ven todas las
 *    ventanas.
 *
 * Sobre una carpeta temporal propia: no toca la configuracion real, no lanza
 * ninguna CLI ni carga node-pty.
 */

import { lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = await mkdtemp(path.join(os.tmpdir(), 'aw-help-'));
const home = path.join(root, 'home');
await mkdir(home, { recursive: true });
process.env['HOME'] = home;
process.env['USERPROFILE'] = home;
process.env['APPDATA'] = path.join(root, 'appdata');
process.env['XDG_CONFIG_HOME'] = path.join(root, 'xdg');
process.env['CODEX_HOME'] = path.join(root, 'codex');
process.env['XDG_DATA_HOME'] = path.join(root, 'xdg-data');
process.env['XDG_CACHE_HOME'] = path.join(root, 'xdg-cache');
process.env['XDG_STATE_HOME'] = path.join(root, 'xdg-state');

const {
  NO_CAPABILITIES,
  helpProjectInfo,
  isHelpFolder,
  isInsideHelpFolder,
  parseClientMessage,
  parseServerMessage,
  parseHelpProjectInfo,
  parseTerminalDescriptor,
  tabStartsReadOnly,
} = await import('@agent-workbench/shared');
const {
  HELP_MARKER,
  HelpProject,
  HelpProjectError,
  chooseHelpAgent,
  helpInstructionsFor,
  packagedHelpSources,
  repoHelpSources,
  stageHelpSources,
} = await import('../src/help-project.ts');
const { remoteRefusal } = await import('../src/remote-access.ts');
const { SettingsStore, parseAppSettings, defaultAppSettings } = await import('../src/settings-store.ts');
const { AppSettingsService } = await import('../src/app-settings-service.ts');
const { setLocale } = await import('../../web/src/i18n/index.ts');
const { folderLabel, helpOfferVisible, helpProjectName, isHelpProject, rememberHelpProject } = await import('../../web/src/help-ui.ts');
const { projectColor } = await import('../../web/src/project-color.ts');

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' - ' + extra : ''}`);
  if (!ok) failures++;
};
const skip = (label, reason) => console.log(`SALTO ${label} - ${reason}`);
const json = (value) => JSON.stringify(value);
const quiet = { warn: () => undefined };

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const packageVersion = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8')).version;
const exists = async (target) => {
  try {
    await lstat(target);
    return true;
  } catch {
    return false;
  }
};
const read = (target) => readFile(target, 'utf8');
/** Lo que dice un archivo, o null si no esta: un sabotaje que lo borra tiene que fallar en su caso, no tirar el chequeo. */
const readOrNull = (target) => read(target).catch(() => null);
const mtime = async (target) => (await stat(target)).mtimeMs;
/** Todo lo que hay en una carpeta, relativo y con `/`, sin entrar en enlaces. */
async function listTree(dir, prefix = '') {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix + entry.name;
    if (entry.isDirectory()) out.push(...(await listTree(path.join(dir, entry.name), rel + '/')));
    else out.push(rel);
  }
  return out.sort();
}
/** Una union en Windows, un enlace de carpeta en lo demas: los dos sin permisos especiales. */
const linkFolder = (target, at) => symlink(target, at, 'junction');

try {
  // ---------------------------------------------------------------------------
  // 1. La carpeta: lo que lleva y la version.
  // ---------------------------------------------------------------------------
  const sources = await repoHelpSources(repoRoot);
  const targets = sources.map((file) => file.to);
  const readmes = targets.filter((to) => /^docs\/README(\.[A-Za-z-]+)?\.md$/.test(to));
  const locales = targets.filter((to) => to.startsWith('ui/'));
  check('1.1 las fuentes del repositorio: la guia, las instrucciones, nueve README, los tres documentos y nueve idiomas',
    targets.includes('GUIDE.md') && targets.includes('AGENTS.md') && readmes.length === 9 &&
      ['docs/CHANGELOG.md', 'docs/PRIVACY.md', 'docs/SECURITY.md'].every((to) => targets.includes(to)) &&
      locales.length === 9 && locales.includes('ui/en.json') && locales.includes('ui/zh-CN.json') &&
      targets.length === 2 + 9 + 3 + 9,
    json(targets));
  check('1.2 nada de la carpeta docs/ interna ni de otro lado del repositorio',
    sources.every((file) => !/[\\/]docs[\\/]ref-/.test(file.from) && !file.from.includes('CLAUDE.md')));

  const dir1 = path.join(root, 'config1', 'help');
  const project1 = new HelpProject({ dir: dir1, sources: () => repoHelpSources(repoRoot), version: '9.9.9', log: quiet });
  check('1.3 antes de pedirla no existe, y al arrancar no se crea (E7)',
    (await project1.refreshIfPresent()) === null && !(await exists(dir1)));
  const first = await project1.prepare();
  const tree1 = await listTree(dir1);
  check('1.4 al pedirla se arma entera: lo de las fuentes, CLAUDE.md y .version',
    !first.upToDate && first.refused.length === 0 &&
      json(tree1) === json([...targets, 'CLAUDE.md', HELP_MARKER].sort()),
    json(tree1));
  const agents1 = await read(path.join(dir1, 'AGENTS.md'));
  const claude1 = await read(path.join(dir1, 'CLAUDE.md'));
  const template = await read(path.join(repoRoot, 'help', 'AGENTS.md'));
  check('1.5 las instrucciones llevan la version, y AGENTS.md es igual a CLAUDE.md (E5)',
    template.includes('{{version}}') && agents1.includes('9.9.9') && !agents1.includes('{{version}}') &&
      agents1 === claude1 && agents1 === helpInstructionsFor(template, '9.9.9'));
  check('1.6 la guia y los textos se copian tal cual',
    (await read(path.join(dir1, 'GUIDE.md'))) === (await read(path.join(repoRoot, 'help', 'GUIDE.md'))) &&
      (await read(path.join(dir1, 'ui', 'es.json'))) ===
        (await read(path.join(repoRoot, 'packages', 'web', 'src', 'i18n', 'locales', 'es.json'))));
  const marker1 = (await read(path.join(dir1, HELP_MARKER))).split('\n');
  check('1.7 .version: la version y una huella', marker1[0] === '9.9.9' && /^[0-9a-f]{64}$/.test(marker1[1] ?? ''), json(marker1));

  // El paquete de npm: la misma lista, copiada por `stageHelpSources` y leida por `packagedHelpSources`.
  const staged = path.join(root, 'staged');
  const stagedCount = await stageHelpSources(repoRoot, staged);
  const packaged = await packagedHelpSources(staged);
  check('1.8 el paquete lleva lo mismo que el repositorio, con los mismos nombres',
    stagedCount === sources.length && json(packaged.map((file) => file.to)) === json(targets));
  const dirPkg = path.join(root, 'config-pkg', 'help');
  await new HelpProject({ dir: dirPkg, sources: () => packagedHelpSources(staged), version: '9.9.9', log: quiet }).prepare();
  check('1.9 la carpeta armada desde el paquete es la misma que desde el repositorio',
    json(await listTree(dirPkg)) === json(tree1) &&
      (await read(path.join(dirPkg, HELP_MARKER))) === (await read(path.join(dir1, HELP_MARKER))));

  // ---------------------------------------------------------------------------
  // 2. Se reescribe solo si cambio algo; nunca borra lo ajeno.
  // ---------------------------------------------------------------------------
  const guideTime = await mtime(path.join(dir1, 'GUIDE.md'));
  const second = await project1.prepare();
  check('2.1 sin cambios no se escribe nada', second.upToDate && second.written.length === 0 &&
    (await mtime(path.join(dir1, 'GUIDE.md'))) === guideTime);
  check('2.2 al arrancar, con la carpeta ya armada, tampoco', (await project1.refreshIfPresent())?.upToDate === true);

  // Lo que deja una CLI y lo que deja el usuario.
  await mkdir(path.join(dir1, '.claude'), { recursive: true });
  await writeFile(path.join(dir1, '.claude', 'settings.local.json'), '{"ajeno":true}');
  await writeFile(path.join(dir1, 'mis-notas.md'), 'mias');
  await writeFile(path.join(dir1, 'docs', 'extra.md'), 'tambien mias');
  const project1b = new HelpProject({ dir: dir1, sources: () => repoHelpSources(repoRoot), version: '9.9.10', log: quiet });
  const upgraded = await project1b.prepare();
  check('2.3 otra version reescribe todo lo suyo', !upgraded.upToDate && upgraded.written.length === targets.length + 1 &&
    (await read(path.join(dir1, 'AGENTS.md'))).includes('9.9.10') &&
    (await read(path.join(dir1, HELP_MARKER))).startsWith('9.9.10\n'));
  check('2.4 y no borra ni toca lo ajeno: lo de la CLI, del usuario, ni lo de adentro de docs/',
    (await readOrNull(path.join(dir1, '.claude', 'settings.local.json'))) === '{"ajeno":true}' &&
      (await readOrNull(path.join(dir1, 'mis-notas.md'))) === 'mias' &&
      (await readOrNull(path.join(dir1, 'docs', 'extra.md'))) === 'tambien mias');

  // Una fuente que cambia de contenido con la misma version.
  const srcDir = path.join(root, 'src-copy');
  await mkdir(srcDir, { recursive: true });
  await writeFile(path.join(srcDir, 'GUIDE.md'), '# Guide\n\nThis guide describes Agent Workbench 9.9.10.\n');
  const withGuide = async () => (await repoHelpSources(repoRoot)).map((file) =>
    file.to === 'GUIDE.md' ? { ...file, from: path.join(srcDir, 'GUIDE.md') } : file);
  const project1c = new HelpProject({ dir: dir1, sources: withGuide, version: '9.9.10', log: quiet });
  const changed = await project1c.prepare();
  check('2.5 el mismo numero con otro contenido tambien se escribe (la huella es del contenido)',
    !changed.upToDate && (await read(path.join(dir1, 'GUIDE.md'))).includes('9.9.10'));
  await rm(path.join(dir1, 'ui', 'fr.json'));
  const repaired = await project1c.prepare();
  check('2.6 un archivo suyo que falta se vuelve a escribir', !repaired.upToDate && await exists(path.join(dir1, 'ui', 'fr.json')));
  const missingSource = new HelpProject({
    dir: path.join(root, 'config-missing', 'help'),
    sources: async () => [...(await repoHelpSources(repoRoot)), { from: path.join(root, 'no-existe.md'), to: 'docs/no-existe.md' }],
    version: '9.9.9',
    log: quiet,
  });
  let missingError = null;
  try {
    await missingSource.prepare();
  } catch (error) {
    missingError = error;
  }
  check('2.7 una fuente que falta es un error con nombre, y no deja la carpeta a medias',
    missingError instanceof HelpProjectError && missingError.reason === 'source-missing' &&
      !(await exists(path.join(root, 'config-missing', 'help'))));
  const queued = new HelpProject({ dir: path.join(root, 'config-queue', 'help'), sources: () => repoHelpSources(repoRoot), version: '9.9.9', log: quiet });
  const [a, b] = await Promise.all([queued.prepare(), queued.prepare()]);
  check('2.8 dos pedidos juntos (dos ventanas) escriben de a uno: el segundo ya la encuentra lista',
    !a.upToDate && b.upToDate && b.written.length === 0);

  // ---------------------------------------------------------------------------
  // 3. Enlaces: no se escribe a traves de ellos.
  // ---------------------------------------------------------------------------
  const outside = path.join(root, 'outside');
  await mkdir(outside, { recursive: true });
  const dir3 = path.join(root, 'config3', 'help');
  await mkdir(dir3, { recursive: true });
  await linkFolder(outside, path.join(dir3, 'docs'));
  const warned = [];
  const project3 = new HelpProject({ dir: dir3, sources: () => repoHelpSources(repoRoot), version: '9.9.9', log: { warn: (line) => warned.push(line) } });
  const linked = await project3.prepare();
  check('3.1 help/docs es un enlace: no se escribe nada adentro de lo que apunta',
    (await readdir(outside)).length === 0, json(await readdir(outside)));
  check('3.2 lo de docs/ queda rechazado, lo demas se escribe, y lo dice',
    linked.refused.length === 12 && linked.refused.every((name) => name.startsWith('docs/')) &&
      linked.written.includes('GUIDE.md') && warned.length === 1);
  check('3.3 sin .version: la proxima vez lo intenta otra vez', !(await exists(path.join(dir3, HELP_MARKER))));

  const dir3b = path.join(root, 'config3b', 'help');
  await mkdir(path.dirname(dir3b), { recursive: true });
  await linkFolder(outside, dir3b);
  let rootError = null;
  try {
    await new HelpProject({ dir: dir3b, sources: () => repoHelpSources(repoRoot), version: '9.9.9', log: quiet }).prepare();
  } catch (error) {
    rootError = error;
  }
  check('3.4 help misma es un enlace: no se escribe nada y es un error con nombre',
    rootError instanceof HelpProjectError && rootError.reason === 'not-a-folder' && (await readdir(outside)).length === 0);
  check('3.5 y al arrancar tampoco se toca', (await new HelpProject({ dir: dir3b, sources: () => repoHelpSources(repoRoot), version: '9.9.9', log: quiet }).refreshIfPresent()) === null &&
    (await readdir(outside)).length === 0);

  const dir3c = path.join(root, 'config3c', 'help');
  await mkdir(dir3c, { recursive: true });
  const outsideFile = path.join(outside, 'victim.md');
  await writeFile(outsideFile, 'no me toques');
  let fileLink = true;
  try {
    await symlink(outsideFile, path.join(dir3c, 'GUIDE.md'), 'file');
  } catch (error) {
    fileLink = false;
    skip('3.6 un archivo que es un enlace', `no se pudo crear el enlace (${error.code ?? error}): en Windows hace falta el modo de desarrollador; el CI de Ubuntu lo prueba`);
  }
  if (fileLink) {
    const result = await new HelpProject({ dir: dir3c, sources: () => repoHelpSources(repoRoot), version: '9.9.9', log: quiet }).prepare();
    check('3.6 un archivo que es un enlace no se escribe, y lo que apunta queda igual',
      result.refused.includes('GUIDE.md') && (await readOrNull(outsideFile)) === 'no me toques' &&
        (await lstat(path.join(dir3c, 'GUIDE.md'))).isSymbolicLink());
  }
  await rm(outsideFile);

  const dir3d = path.join(root, 'config3d', 'help');
  await mkdir(path.join(dir3d, HELP_MARKER), { recursive: true });
  const markerDir = await new HelpProject({ dir: dir3d, sources: () => repoHelpSources(repoRoot), version: '9.9.9', log: quiet }).prepare();
  check('3.7 un .version que es una carpeta no rompe la apertura: escribe lo demas y lo intenta la proxima',
    markerDir.written.includes('GUIDE.md') && (await stat(path.join(dir3d, HELP_MARKER))).isDirectory());

  // ---------------------------------------------------------------------------
  // 4. El navegador no nombra la carpeta (§2.4).
  // ---------------------------------------------------------------------------
  const open = parseClientMessage(JSON.stringify({ type: 'help.open', requestId: 'r1', cwd: 'C:\\otra', path: '..', dir: '/etc' }));
  check('4.1 help.open no lleva ruta: lo que mande el navegador se descarta',
    open !== null && json(Object.keys(open).sort()) === json(['requestId', 'type']), json(open));
  const withAgent = parseClientMessage(JSON.stringify({ type: 'help.open', requestId: 'r2', agent: 'codex' }));
  const unknownAgent = parseClientMessage(JSON.stringify({ type: 'help.open', requestId: 'r3', agent: 'otra-cli' }));
  check('4.2 una CLI conocida pasa; una desconocida se ignora; sin requestId no se acepta',
    withAgent?.agent === 'codex' && unknownAgent !== null && unknownAgent.agent === undefined &&
      parseClientMessage(JSON.stringify({ type: 'help.open' })) === null);
  check('4.3 help.dismiss no lleva nada', json(parseClientMessage(JSON.stringify({ type: 'help.dismiss', offerDismissed: false }))) === json({ type: 'help.dismiss' }));
  check('4.4 un equipo remoto puede abrir la ayuda y descartar la oferta (E10), pero no cambiar Ajustes',
    remoteRefusal('help.open', true) === null && remoteRefusal('help.dismiss', true) === null &&
      remoteRefusal('settings.update', true) !== null);
  const socketSource = await read(path.join(repoRoot, 'packages', 'server', 'src', 'terminal-socket.ts'));
  const openCase = socketSource.slice(socketSource.indexOf("case 'help.open':"), socketSource.indexOf("case 'help.dismiss':"));
  check('4.5 el socket abre la carpeta del servidor y no una del mensaje',
    openCase.length > 0 && openCase.includes('cwd: helpProject.dir') && !/message\.(cwd|path|dir)\b/.test(openCase));
  check('4.6 parseHelpProjectInfo: con las dos, si; sin una (un servidor anterior), null',
    json(parseHelpProjectInfo({ key: 'k', cwd: 'c' })) === json({ key: 'k', cwd: 'c' }) &&
      parseHelpProjectInfo({ key: 'k' }) === null && parseHelpProjectInfo('c') === null && parseHelpProjectInfo(undefined) === null);

  // ---------------------------------------------------------------------------
  // 5. Solo lectura (E6).
  // ---------------------------------------------------------------------------
  check('5.1 tabStartsReadOnly: la revision y la ayuda; nada mas',
    tabStartsReadOnly({ review: false, help: true }) && tabStartsReadOnly({ review: true }) &&
      !tabStartsReadOnly({ review: false }) && !tabStartsReadOnly({ review: false, help: false }) &&
      !tabStartsReadOnly(null) && !tabStartsReadOnly(undefined));
  const helpDir = process.platform === 'win32' ? 'C:\\Users\\u\\AppData\\Roaming\\agent-workbench\\help' : '/home/u/.config/agent-workbench/help';
  const platform = process.platform;
  check('5.2 la carpeta y lo de adentro cuentan; la de al lado y la de arriba, no',
    isInsideHelpFolder(helpDir, helpDir, platform) && isInsideHelpFolder(path.join(helpDir, 'docs'), helpDir, platform) &&
      !isInsideHelpFolder(helpDir + '-otra', helpDir, platform) && !isInsideHelpFolder(path.dirname(helpDir), helpDir, platform));
  if (platform === 'win32') {
    check('5.3 en Windows, sin importar mayusculas ni la barra final',
      isInsideHelpFolder(helpDir.toUpperCase() + '\\', helpDir, platform) &&
        isHelpFolder(helpDir.toLowerCase(), helpProjectInfo(helpDir, platform), platform));
  }
  const descriptor = { cwd: helpDir, sessionId: '', label: 'l', resumed: false, createdAt: 1, alive: true, exitCode: null, sleeping: false };
  const agentTab = parseTerminalDescriptor({ ...descriptor, terminalId: 't1', kind: 'agent', agent: 'claude-code', help: true, review: false });
  const shellTab = parseTerminalDescriptor({ ...descriptor, terminalId: 't2', kind: 'shell', help: true });
  const plainTab = parseTerminalDescriptor({ ...descriptor, terminalId: 't3', kind: 'agent', agent: 'codex' });
  check('5.4 el descriptor lleva help solo en una pestana de agente',
    agentTab?.help === true && shellTab !== null && shellTab.help === undefined && plainTab !== null && plainTab.help === undefined &&
      tabStartsReadOnly(agentTab) && !tabStartsReadOnly(plainTab),
    json({ agentTab, shellTab, plainTab }));

  const registrySource = await read(path.join(repoRoot, 'packages', 'server', 'src', 'terminal-registry.ts'));
  check('5.5 el registro arranca en solo lectura por el descriptor, como la revision',
    registrySource.includes('tabStartsReadOnly(entry.descriptor)'));
  check('5.6 y marca la pestana al abrir, al restaurar y al mudarla de carpeta',
    (registrySource.match(/this\.helpFieldFor\(/g) ?? []).length === 3);
  const hubSource = await read(path.join(repoRoot, 'packages', 'server', 'src', 'conversation-hub.ts'));
  check('5.7 el hilo supone el modo de solo lectura en una pestana de ayuda',
    hubSource.includes('tabStartsReadOnly(this.registry.get(terminalId))'));
  const appSource = await read(path.join(repoRoot, 'packages', 'web', 'src', 'App.tsx'));
  check('5.8 la ventana dibuja los controles de una pestana que arranco en solo lectura',
    appSource.includes('tabStartsReadOnly(activeTerminal)'));

  const caps = (readOnly) => ({ ...NO_CAPABILITIES, readOnlyLaunch: readOnly ? { mode: 'plan', guard: 'cli' } : null });
  const info = (id, available, readOnly) => ({ id, label: id, available, capabilities: caps(readOnly) });
  const claude = info('claude-code', true, true);
  const codex = info('codex', true, true);
  const opencode = info('opencode', true, false);
  const piMissing = info('pi', false, true);
  check('5.9 la pedida, si arranca en solo lectura', chooseHelpAgent([claude, codex, opencode], 'codex', 'claude-code') === 'codex');
  check('5.10 OpenCode pedida o por defecto: la primera instalada que si puede',
    chooseHelpAgent([opencode, claude], 'opencode', 'opencode') === 'claude-code' &&
      chooseHelpAgent([opencode, codex], null, 'opencode') === 'codex');
  check('5.11 una que no esta instalada no cuenta', chooseHelpAgent([piMissing, opencode, codex], 'pi', 'pi') === 'codex');
  check('5.12 con OpenCode sola, OpenCode (abre como siempre)',
    chooseHelpAgent([opencode, piMissing], null, 'opencode') === 'opencode' &&
      chooseHelpAgent([opencode], 'opencode', null) === 'opencode');
  check('5.13 sin ninguna instalada, la de por defecto (el registro lo dice como siempre)',
    chooseHelpAgent([piMissing], null, null) === null);

  // ---------------------------------------------------------------------------
  // 6. La ventana: el nombre y la oferta.
  // ---------------------------------------------------------------------------
  const help = helpProjectInfo(helpDir, platform);
  await setLocale('en');
  const nameEn = helpProjectName();
  await setLocale('es');
  const nameEs = helpProjectName();
  check('6.1 el nombre sale del idioma de la ventana (E8)',
    nameEn === 'Agent Workbench help' && nameEs === 'Ayuda de Agent Workbench', json([nameEn, nameEs]));
  check('6.2 folderLabel: la ayuda por su nombre, cualquier otra por su ultimo tramo',
    folderLabel(helpDir, help, platform) === nameEs &&
      folderLabel(path.join(helpDir, 'docs'), help, platform) === 'docs' &&
      folderLabel(path.join(path.dirname(helpDir), 'otra'), help, platform) === 'otra' &&
      folderLabel(helpDir, null, platform) === 'help');
  check('6.3 isHelpProject por la clave', isHelpProject({ key: help.key }, help) && !isHelpProject({ key: 'x' }, help) && !isHelpProject({ key: help.key }, null));
  const base = { help, dismissed: false, projects: [{ key: 'otro' }], terminals: [], cliAvailable: true, platform };
  check('6.4 se ofrece: servidor con ayuda, una CLI, sin descartar y sin el proyecto', helpOfferVisible(base));
  check('6.5 no se ofrece: servidor viejo, Ajustes sin contestar, descartada o sin CLI',
    !helpOfferVisible({ ...base, help: null }) && !helpOfferVisible({ ...base, dismissed: null }) &&
      !helpOfferVisible({ ...base, dismissed: true }) && !helpOfferVisible({ ...base, cliAvailable: false }));
  check('6.6 no se ofrece si el proyecto ya esta en la barra, o una pestana de agente ya esta ahi',
    !helpOfferVisible({ ...base, projects: [{ key: help.key }] }) &&
      !helpOfferVisible({ ...base, terminals: [{ kind: 'agent', cwd: helpDir }] }));
  check('6.7 una consola en la carpeta no es el proyecto', helpOfferVisible({ ...base, terminals: [{ kind: 'shell', cwd: helpDir }] }));

  // El color y el robot (13-12-2026, pedido del usuario): la ayuda lleva el
  // verde de los botones, en la barra y en sus pestanas, y su fila el robot de
  // la app. El color sale de lo que dejo el `hello`, como el nombre.
  const otherDir = path.join(path.dirname(helpDir), 'otra');
  rememberHelpProject(null, platform);
  const helpBefore = projectColor(helpDir);
  const otherBefore = projectColor(otherDir);
  rememberHelpProject(help, platform);
  const helpAfter = projectColor(helpDir);
  check('6.8 la ayuda lleva el verde de los botones; las demas carpetas, su tono de siempre',
    helpAfter === 'var(--accent)' && projectColor(otherDir) === otherBefore &&
      projectColor(path.join(helpDir, 'docs')).startsWith('hsl('), json([helpAfter, otherBefore]));
  check('6.9 con un servidor sin ayuda, la carpeta tiene su tono de siempre', helpBefore.startsWith('hsl('), helpBefore);
  const sidebar = await read(path.join(repoRoot, 'packages', 'web', 'src', 'Sidebar.tsx'));
  check('6.10 la fila de la ayuda lleva el robot en lugar del cuadrito de color, y ya no el "?"',
    /isHelpProject\(project\)\s*\?\s*\(\s*<HelpRobotIcon\b/.test(sidebar) && !sidebar.includes('project-help-mark'));

  // ---------------------------------------------------------------------------
  // 7. La guia.
  // ---------------------------------------------------------------------------
  const guide = await read(path.join(repoRoot, 'help', 'GUIDE.md'));
  const stated = /^This guide describes Agent Workbench (\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\.$/m.exec(guide)?.[1] ?? null;
  check('7.1 la guia dice la version del paquete (E4): al subirla, se revisa la guia',
    stated === packageVersion, `la guia dice ${stated ?? 'nada'}, el paquete ${packageVersion}`);
  const slug = (heading) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
  const seen = new Map();
  const anchors = new Set();
  let fenced = false;
  for (const line of guide.split(/\r?\n/)) {
    if (line.startsWith('```')) fenced = !fenced;
    if (fenced) continue;
    const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1];
    if (heading === undefined) continue;
    const base = slug(heading);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  const links = [...guide.matchAll(/\]\(#([^)]+)\)/g)].map((match) => match[1]);
  const broken = links.filter((anchor) => !anchors.has(anchor));
  check('7.2 cada enlace interno lleva a una seccion que existe', links.length > 10 && broken.length === 0, json(broken));
  const relative = [...guide.matchAll(/\]\((?!#|https?:\/\/)([^)]+)\)/g)].map((match) => match[1]);
  check('7.3 sin enlaces relativos a archivos: en la carpeta de ayuda no llevan a ningun lado', relative.length === 0, json(relative));
  const personal = [
    /[A-Za-z]:\\Users\\(?!<)[^\\\s`]+/,
    /\/Users\/(?!<)[a-z][^/\s`]*/,
    /\/home\/(?!<)[a-z][^/\s`]*/,
    /@(?!users\.noreply)[a-z0-9-]+\.(com|net|org)\b/i,
  ];
  for (const name of ['GUIDE.md', 'AGENTS.md']) {
    const text = await read(path.join(repoRoot, 'help', name));
    const hits = personal.map((pattern) => pattern.exec(text)?.[0]).filter((hit) => hit !== undefined);
    check(`7.4 ${name} es publico: sin rutas ni correos de nadie`, hits.length === 0, json(hits));
  }

  // ---------------------------------------------------------------------------
  // 8. Ajustes: descartar la oferta.
  // ---------------------------------------------------------------------------
  check('8.1 un settings.json de antes la ofrece; uno que la descarto, no',
    parseAppSettings({ version: 1 }, platform)?.help.offerDismissed === false &&
      defaultAppSettings().help.offerDismissed === false &&
      parseAppSettings({ version: 1, help: { offerDismissed: true } }, platform)?.help.offerDismissed === true &&
      parseAppSettings({ version: 1, help: { offerDismissed: 'si' } }, platform)?.help.offerDismissed === false &&
      parseAppSettings({ version: 1, help: { offerDismissed: true }, vault: { enabled: true, dir: null, toolResultMaxChars: 64000 } }, platform)
        ?.help.offerDismissed === true);
  const settingsFile = path.join(root, 'settings', 'settings.json');
  const store = new SettingsStore(settingsFile, { log: quiet });
  await store.load();
  await store.update({ scheduledMessages: { enabled: true } });
  const service = new AppSettingsService({ settings: store, agents: { disabledIds: () => [] }, shells: [], onShellChange: () => undefined });
  const statuses = [];
  service.on('status', (status) => statuses.push(status));
  check('8.2 el estado dice que no se descarto', service.status().helpOfferDismissed === false);
  await service.dismissHelpOffer();
  await service.dismissHelpOffer();
  const onDisk = JSON.parse(await read(settingsFile));
  check('8.3 descartarla se guarda una vez, avisa a las ventanas una vez, y no pisa lo demas',
    statuses.length === 1 && statuses[0].helpOfferDismissed === true && onDisk.help?.offerDismissed === true &&
      onDisk.scheduledMessages?.enabled === true, json({ statuses: statuses.length, onDisk }));
  const reread = new SettingsStore(settingsFile, { log: quiet });
  await reread.load();
  check('8.4 otra instancia la lee descartada', reread.get().help.offerDismissed === true);
  const status = parseServerMessage(JSON.stringify({ type: 'settings.status', settings: { ...service.status() } }));
  const oldStatus = parseServerMessage(JSON.stringify({ type: 'settings.status', settings: { ...service.status(), helpOfferDismissed: undefined } }));
  check('8.5 settings.status la lleva; de un servidor anterior, no descartada',
    status?.settings?.helpOfferDismissed === true && oldStatus?.settings?.helpOfferDismissed === false);
} finally {
  await rm(root, { recursive: true, force: true });
}

console.log(failures === 0 ? '\ncheck-help-project: todo OK' : `\ncheck-help-project: ${failures} fallo(s)`);
process.exit(failures === 0 ? 0 : 1);
