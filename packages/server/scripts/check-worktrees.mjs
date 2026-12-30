/**
 * Chequeo de las ramas aparte (hito 48, §6.38).
 *
 *   npx tsx scripts/check-worktrees.mjs
 *
 * Es lo primero de la app que escribe en git, y todo lo que puede salir mal
 * sale mal en silencio: una nota ignorada que se borra al quitar la rama, una
 * carpeta que otro programa tiene abierta y deja a git a medias, un enlace de
 * pnpm que se sigue hacia afuera, un `CLAUDE.md` que no llega a la rama, la
 * configuración de una CLI copiada con sus claves, un comando de git que
 * escribe fuera del único archivo que puede.
 *
 * Trabaja sobre repos temporales propios, con git aislado (sin configuración
 * global ni de sistema, y sin subir a buscar un repo de afuera), y la carpeta
 * de la app en una temporal. No toca ningún repositorio real.
 */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { appendFile, chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? 'OK  ' : 'FALLO'} ${label}${extra ? ' (' + extra + ')' : ''}`);
  if (!ok) failures++;
};

/*
  Con la ruta larga de la temporal. En el CI de Windows viene con el nombre corto
  8.3 del usuario (`C:\Users\RUNNER~1\...`) y git escribe la larga
  (`runneradmin`): las dos formas no casan y fallaban 17 casos que no prueban eso
  (23-10-2026). Un proyecto elegido en la app llega con la larga; el caso de uno
  abierto con la corta quedó como deuda, al final de docs/ref-interfaz.md.
*/
const root = await mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'aw-worktrees-'));
// git aislado: sin configuración global ni de sistema, y sin subir a buscar un repo de afuera.
const gitConfig = path.join(root, 'gitconfig');
await writeFile(gitConfig, '');
process.env.GIT_CONFIG_GLOBAL = gitConfig;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CEILING_DIRECTORIES = root;
process.env.GIT_AUTHOR_NAME = 'Prueba';
process.env.GIT_AUTHOR_EMAIL = 'prueba@example.invalid';
process.env.GIT_COMMITTER_NAME = 'Prueba';
process.env.GIT_COMMITTER_EMAIL = 'prueba@example.invalid';
// La carpeta de la app y el home, propios, antes de importar nada.
process.env.APPDATA = path.join(root, 'appdata');
process.env.XDG_CONFIG_HOME = path.join(root, 'xdg');
process.env.HOME = path.join(root, 'home');
process.env.USERPROFILE = path.join(root, 'home');

const shared = await import('@agent-workbench/shared');
const { worktreeFolderFor, mainRootFromShape } = await import('../src/worktrees/names.ts');
const { readCheckout, branchFromHead, mainCwdFor } = await import('../src/worktrees/checkout.ts');
const wtGit = await import('../src/worktrees/git.ts');
const include = await import('../src/worktrees/include.ts');
const { WorktreeStore, parseWorktreesState } = await import('../src/worktrees/store.ts');
const { WorktreeLinks } = await import('../src/worktrees/links.ts');
const { WorktreePeers, parsePeerWorktree, publishedWorktrees } = await import('../src/worktrees/peers.ts');
const { WorktreeService, WorktreeError, WorktreeInUseError, folderInUse, notesConflictPrompt } = await import('../src/worktrees/service.ts');
const { parseHoldersOutput, holdersScript } = await import('../src/worktrees/holders.ts');
const overlap = await import('../src/worktrees/overlap.ts');
const review = await import('../src/worktrees/review.ts');
const mergeNotes = await import('../src/worktrees/merge-notes.ts');
const { NoteBases, keepsNoteBase, NOTE_BASE_MAX_BYTES } = await import('../src/worktrees/note-bases.ts');
const { scanUntracked } = await import('../src/worktrees/untracked.ts');
const { reviewPrompt, catchUpPrompt, sendBackPrompt } = review;
const { buildProjects } = await import('../src/session-index.ts');
const { setLocale } = await import('../../web/src/i18n/index.ts');
const ui = await import('../../web/src/worktree-ui.ts');
await setLocale('es');

const windows = process.platform === 'win32';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
const children = [];
process.on('exit', () => {
  for (const child of children) child.kill();
});

// ---------------------------------------------------------------------------
// N. El nombre de la rama y su carpeta (puro)
// ---------------------------------------------------------------------------

{
  const ok = ['hito-48', 'feat/login', 'a.b', 'Release_1.2', 'x'];
  const bad = {
    '': 'empty',
    '-x': 'starts-with-dash',
    'a..b': 'dots',
    'a b': 'characters',
    'ñandú': 'characters',
    'a.lock': 'lock',
    'a/b.lock/c': 'lock',
    '/a': 'slashes',
    'a/': 'slashes',
    'a//b': 'slashes',
    '.a': 'dots',
    'a/.b': 'dots',
    'a.': 'dots',
    con: 'reserved',
    'NUL.txt': 'reserved',
    'x/aux': null,
    HEAD: 'reserved',
    [`${'a'.repeat(101)}`]: 'too-long',
  };
  check('N1 nombres que sirven', ok.every((name) => shared.branchNameProblem(name) === null));
  const wrong = Object.entries(bad).filter(([name, problem]) => shared.branchNameProblem(name) !== problem);
  check('N2 cada nombre malo dice qué tiene', wrong.length === 0, wrong.map(([name]) => JSON.stringify(name)).join(' '));
  check('N3 la / de una rama pasa a - en su carpeta', shared.worktreeFolderName('feat/login/v2') === 'feat-login-v2');
  check('N4 la carpeta va al lado del proyecto, en <proyecto>.worktrees',
    worktreeFolderFor('D:\\Mi App', 'feat/login', path.win32) === 'D:\\Mi App.worktrees\\feat-login' &&
      worktreeFolderFor('/home/u/app', 'x', path.posix) === '/home/u/app.worktrees/x');
  check('N5 se reconoce la principal por la forma de la ruta',
    mainRootFromShape('D:\\Mi App.worktrees\\feat-login', path.win32) === 'D:\\Mi App' &&
      mainRootFromShape('/r/app/.claude/worktrees/x', path.posix) === '/r/app' &&
      mainRootFromShape('/r/app/otra', path.posix) === null &&
      mainRootFromShape('/r/.worktrees/x', path.posix) === null);
  check('N6 HEAD a rama', branchFromHead('ref: refs/heads/feat/x\n') === 'feat/x' && branchFromHead('0123abcd\n') === null);
}

// ---------------------------------------------------------------------------
// R. Un repo de prueba
// ---------------------------------------------------------------------------

async function makeRepo(name) {
  const repo = path.join(root, name);
  await mkdir(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  await writeFile(path.join(repo, 'README.md'), '# prueba\n');
  await writeFile(
    path.join(repo, '.gitignore'),
    ['CLAUDE.md', 'CHECKLIST.md', 'docs/', 'node_modules/', '.claude/', '.mcp.json', 'big/', 'linked/', 'suelto.txt', ''].join('\n'),
  );
  await writeFile(path.join(repo, '.worktreeinclude'), ['CHECKLIST.md', 'docs/', '.claude/', '.mcp.json', 'linked/', ''].join('\n'));
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'inicio');
  await writeFile(path.join(repo, 'CLAUDE.md'), '# Notas\nuna regla\n');
  await writeFile(path.join(repo, 'CHECKLIST.md'), '- [ ] uno\n- [ ] dos\n');
  await mkdir(path.join(repo, 'docs'), { recursive: true });
  await writeFile(path.join(repo, 'docs', 'a.md'), 'a\n');
  await mkdir(path.join(repo, '.claude'), { recursive: true });
  await writeFile(path.join(repo, '.claude', 'settings.local.json'), '{"env":{"CLAVE":"secreta"}}');
  await writeFile(path.join(repo, '.mcp.json'), '{"secreto":true}');
  return repo;
}

/** Un registro de pestañas de mentira: lo que el servicio abre, sin pty. */
function fakeRegistry() {
  const tabs = [];
  return {
    tabs,
    opened: [],
    async open(options) {
      const descriptor = {
        terminalId: `t${tabs.length + 1}`,
        kind: options.kind ?? 'agent',
        agent: options.agent ?? 'claude-code',
        cwd: options.cwd,
        sessionId: options.resumeSessionId ?? 's',
        label: '',
        resumed: options.resumeSessionId !== undefined,
        createdAt: 0,
        alive: false,
        exitCode: null,
        sleeping: true,
        launchedAt: null,
        worktree: null,
      };
      tabs.push(descriptor);
      this.opened.push(options);
      return descriptor;
    },
    list() {
      return [...tabs];
    },
    get(terminalId) {
      return tabs.find((tab) => tab.terminalId === terminalId) ?? null;
    },
  };
}

const repo = await makeRepo('proyecto');
const outside = path.join(root, 'afuera');
await mkdir(outside, { recursive: true });
await writeFile(path.join(outside, 'testigo.txt'), 'no me borres\n');
// Un enlace hacia afuera que el `.worktreeinclude` nombra: no se sigue ni se copia.
await symlink(outside, path.join(repo, 'linked'), 'junction');

const store = new WorktreeStore(path.join(root, 'appdata', 'worktrees.json'));
await store.load();
const registry = fakeRegistry();
const sessions = new Map();
const service = new WorktreeService({
  store,
  registry,
  projectCwd: (key) => (key === 'proyecto' ? repo : null),
  findSession: (agent, sessionId) => sessions.get(`${agent}:${sessionId}`) ?? null,
});
const mainTab = await registry.open({ cwd: repo });

// ---------------------------------------------------------------------------
// I. Mirar antes de crear, y lo que se copia
// ---------------------------------------------------------------------------

{
  const inspection = await service.inspect({ kind: 'project', projectKey: 'proyecto' });
  check('I1 la principal y su rama', inspection.mainRoot === path.resolve(repo) && inspection.currentBranch === 'main');
  check('I2 la carpeta de las ramas va al lado', inspection.parentDir === `${path.resolve(repo)}.worktrees`);
  check('I3 la principal sin cambios', inspection.mainChanges === 0, String(inspection.mainChanges));
  const includeFiles = inspection.include?.sample ?? [];
  check('I4 el .worktreeinclude copia lo ignorado que nombra', includeFiles.includes('CHECKLIST.md') && includeFiles.includes('docs/a.md'), includeFiles.join(' '));
  check('I5 nunca la configuración de una CLI, aunque el archivo la pida',
    !includeFiles.some((file) => file.startsWith('.claude') || file === '.mcp.json'), includeFiles.join(' '));
  check('I6 un enlace hacia afuera no se copia', !includeFiles.some((file) => file.startsWith('linked')), includeFiles.join(' '));
  check('I7 las instrucciones ignoradas van aparte, y lo del .worktreeinclude no se cuenta dos veces',
    JSON.stringify(inspection.notes.sample) === JSON.stringify(['CLAUDE.md']), inspection.notes.sample.join(' '));
  let rejected = null;
  try {
    await service.inspect({ kind: 'project', projectKey: 'otro' });
  } catch (error) {
    rejected = error;
  }
  check('I8 un proyecto que la barra no tiene se rechaza', rejected instanceof WorktreeError);
}

{
  // El tope: un `node_modules` por un error en el archivo no entra.
  const big = await makeRepo('grande');
  await writeFile(path.join(big, '.worktreeinclude'), 'big/\n');
  git(big, 'add', '.worktreeinclude');
  git(big, 'commit', '-q', '-m', 'tope');
  await mkdir(path.join(big, 'big'), { recursive: true });
  await Promise.all(
    Array.from({ length: shared.WORKTREE_COPY_MAX_FILES + 1 }, (_, index) => writeFile(path.join(big, 'big', `f${index}.txt`), 'x')),
  );
  const plan = await include.planCopy(big);
  check('I9 pasado el tope, la selección se marca y no se copia', plan?.include?.overCap === true);

  // Una lista que nombra el CLAUDE.md y pasa el tope: no se copia, así que tampoco lo descuenta de las
  // instrucciones. Antes no llegaba por ninguno de los dos lados (01-12-2026).
  await writeFile(path.join(big, '.worktreeinclude'), 'CLAUDE.md\nbig/\n');
  git(big, 'commit', '-q', '-am', 'la lista nombra el CLAUDE.md');
  const named = await include.planCopy(big);
  check('I10 el caso es ese: la lista pasa el tope y tiene el CLAUDE.md (control)',
    named?.include?.overCap === true && named.include.files.some((file) => file.path === 'CLAUDE.md'));
  check('I11 lo que nombra una lista que no se copia va con las instrucciones',
    JSON.stringify(named?.notes.files.map((file) => file.path)) === JSON.stringify(['CLAUDE.md']) && named?.notes.overCap === false,
    JSON.stringify(named?.notes));

  const bigStore = new WorktreeStore(path.join(root, 'appdata', 'worktrees-tope.json'));
  await bigStore.load();
  const bigService = new WorktreeService({ store: bigStore, registry: fakeRegistry(), projectCwd: () => big, findSession: () => null });
  const source = { kind: 'project', projectKey: 'grande' };
  const shown = await bigService.inspect(source);
  check('I12 y el diálogo lo muestra con las instrucciones',
    shown.include?.overCap === true && JSON.stringify(shown.notes.sample) === JSON.stringify(['CLAUDE.md']), JSON.stringify(shown.notes));
  await bigService.create({ source, branch: 'con-notas', base: 'main', mode: 'new', copyNotes: true });
  await bigService.create({ source, branch: 'sin-notas', base: 'main', mode: 'new', copyNotes: false });
  const withNotes = worktreeFolderFor(path.resolve(big), 'con-notas');
  const withoutNotes = worktreeFolderFor(path.resolve(big), 'sin-notas');
  const copied = bigStore.byPath(withNotes)?.copied.map((file) => file.path);
  check('I13 al crear la rama llega el CLAUDE.md, y nada más de esa lista',
    existsSync(path.join(withNotes, 'CLAUDE.md')) && !existsSync(path.join(withNotes, 'big')) && JSON.stringify(copied) === JSON.stringify(['CLAUDE.md']),
    JSON.stringify(copied));
  check('I14 sin la casilla de las instrucciones, no',
    existsSync(path.join(withoutNotes, 'README.md')) && !existsSync(path.join(withoutNotes, 'CLAUDE.md')) && bigStore.byPath(withoutNotes)?.copied.length === 0);
  await bigStore.flush();

  // Con una lista que sí se copia, lo que nombra se cuenta una sola vez: con ella.
  const fits = await makeRepo('lista');
  await writeFile(path.join(fits, '.worktreeinclude'), 'CLAUDE.md\nCHECKLIST.md\n');
  const once = await include.planCopy(fits);
  check('I15 lo que nombra una lista que se copia va con ella, y no otra vez con las instrucciones',
    once?.include?.overCap === false && JSON.stringify(once.include.files.map((file) => file.path)) === JSON.stringify(['CHECKLIST.md', 'CLAUDE.md']) &&
      once.notes.files.length === 0 && once.notes.bytes === 0,
    JSON.stringify(once));
}

// ---------------------------------------------------------------------------
// C. Crear
// ---------------------------------------------------------------------------

const folder = worktreeFolderFor(path.resolve(repo), 'feat/notas');
{
  const tab = await service.create({ source: { kind: 'terminal', terminalId: mainTab.terminalId }, branch: 'feat/notas', base: 'main', mode: 'new', copyNotes: true });
  check('C1 la carpeta existe, al lado y con la / pasada a -', existsSync(folder) && folder.endsWith('feat-notas'));
  check('C2 git la tiene como rama aparte de la principal', git(repo, 'worktree', 'list', '--porcelain').includes('branch refs/heads/feat/notas'));
  check('C3 la pestaña se abre en la carpeta de la rama', tab.cwd === folder && registry.opened.at(-1)?.cwd === folder && registry.opened.at(-1)?.autoTrust === true);
  check('C4 las notas ignoradas llegaron', existsSync(path.join(folder, 'CLAUDE.md')) && existsSync(path.join(folder, 'CHECKLIST.md')) && existsSync(path.join(folder, 'docs', 'a.md')));
  check('C5 la configuración de las CLIs no llegó', !existsSync(path.join(folder, '.claude')) && !existsSync(path.join(folder, '.mcp.json')));
  check('C6 el enlace hacia afuera no llegó', !existsSync(path.join(folder, 'linked')));
  const record = store.byPath(folder);
  check('C7 queda anotada, con la huella de cada nota y las carpetas enteras',
    record !== null && record.createdBranch && record.copied.length === 3 && record.copiedDirs.includes('docs'), JSON.stringify(record?.copiedDirs));
  check('C8 la principal no se tocó', git(repo, 'status', '--porcelain') === '');

  const tries = [
    [{ branch: 'feat/notas', mode: 'new' }, 'worktreeBranchExists'],
    [{ branch: 'a..b', mode: 'new' }, 'worktreeBranchInvalid'],
    [{ branch: 'otra', mode: 'new', base: 'no-existe' }, 'worktreeBaseMissing'],
    [{ branch: 'feat/notas', mode: 'existing' }, 'worktreeBranchInUse'],
    [{ branch: 'no-existe', mode: 'existing' }, 'worktreeBranchMissing'],
  ];
  const wrong = [];
  for (const [request, key] of tries) {
    try {
      await service.create({ source: { kind: 'project', projectKey: 'proyecto' }, base: 'main', copyNotes: true, ...request });
      wrong.push(`${request.branch}: creó`);
    } catch (error) {
      if (!(error instanceof WorktreeError) || error.text.key !== key) wrong.push(`${request.branch}: ${error?.text?.key ?? error}`);
    }
  }
  check('C9 lo que no se puede crear dice por qué y no crea nada', wrong.length === 0 && registry.opened.length === 2, wrong.join(' / '));
}

// ---------------------------------------------------------------------------
// L. A qué proyecto pertenece una carpeta
// ---------------------------------------------------------------------------

{
  const checkout = await readCheckout(path.join(folder, 'docs'));
  check('L1 desde una subcarpeta de la rama se llega a la principal',
    checkout?.linked === true && checkout.mainRoot === path.resolve(repo) && checkout.branch === 'feat/notas', JSON.stringify(checkout));
  check('L2 la misma subcarpeta del lado de la principal', checkout !== null && mainCwdFor(path.join(folder, 'docs'), checkout) === path.join(path.resolve(repo), 'docs'));
  const main = await readCheckout(repo);
  check('L3 la principal es la principal', main?.linked === false && main.branch === 'main');
  check('L4 fuera de git, nada', (await readCheckout(outside)) === null);

  // Un `.git` escrito a mano que apunta a otro repo no se cree.
  const forged = path.join(root, 'falsa');
  await mkdir(forged, { recursive: true });
  await writeFile(path.join(forged, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'feat-notas')}\n`);
  const fake = await readCheckout(forged);
  check('L5 un .git que no apunta de vuelta no hace una rama aparte', fake !== null && fake.linked === false, JSON.stringify(fake));

  const links = new WorktreeLinks(store);
  const link = await links.sessionLink(folder);
  check('L6 la sesión de la rama va al proyecto de la principal, con su rama',
    link?.mainCwd === path.resolve(repo) && link.worktree.branch === 'feat/notas' && link.worktree.exists, JSON.stringify(link));
  check('L7 la carpeta del proyecto no es una rama aparte', (await links.sessionLink(repo)) === null);
  const gone = await links.sessionLink(path.join(root, 'otro.worktrees', 'vieja'));
  check('L8 una carpeta que ya no está se reconoce por la forma de su ruta',
    gone?.mainCwd === path.join(root, 'otro') && gone.worktree.exists === false && gone.worktree.reopenable === false, JSON.stringify(gone));
  const tabLink = await links.tabWorktree(folder);
  check('L9 la pestaña sabe su rama y su principal', tabLink?.linked === true && tabLink.branch === 'feat/notas' && tabLink.mainCwd === path.resolve(repo));

  // La barra: una sesión de la rama cae en el proyecto de la principal.
  const summary = (sessionId, cwd) => ({
    agent: 'claude-code', sessionId, cwd, title: sessionId, titleSource: 'none', updatedAt: 1, sizeBytes: 1,
    archived: false, storage: 'native', partial: false, worktree: null,
  });
  const projects = buildProjects(
    [
      { agent: 'claude-code', group: 'g1', cwd: folder, summary: summary('s1', folder) },
      { agent: 'claude-code', group: 'g2', cwd: repo, summary: summary('s2', repo) },
    ],
    process.platform,
    (cwd) => (cwd === folder ? link : null),
  );
  check('L10 un proyecto, el de la principal, con la rama en su sesión',
    projects.length === 1 && projects[0].cwd === path.resolve(repo) &&
      projects[0].sessions.find((s) => s.sessionId === 's1')?.worktree?.branch === 'feat/notas' &&
      projects[0].sessions.find((s) => s.sessionId === 's2')?.worktree === null,
    JSON.stringify(projects.map((p) => p.cwd)));

  // Las pestañas: la de la rama cae junto a las de su proyecto (§6.8).
  const describe = new Map([
    ['a', { kind: 'agent', cwd: repo, worktree: { mainCwd: repo, branch: 'main', linked: false } }],
    ['b', { kind: 'agent', cwd: outside, worktree: null }],
  ]);
  const index = shared.insertionIndex(['a', 'b'], (id) => describe.get(id), { kind: 'agent', cwd: folder, worktree: { mainCwd: repo, branch: 'feat/notas', linked: true } }, process.platform);
  check('L11 la pestaña de una rama cae junto a las de su proyecto', index === 1, String(index));
}

// ---------------------------------------------------------------------------
// B. El `+` de la barra pregunta en qué rama abrir (29-11-2026)
// ---------------------------------------------------------------------------

{
  const main = path.resolve(repo);
  const listed = await service.folders();
  check('B1 las ramas de la app con su carpeta, por repo, con la rama de la principal',
    listed.length === 1 && listed[0].mainRoot === main && listed[0].mainBranch === 'main' &&
      JSON.stringify(listed[0].worktrees) === JSON.stringify([{ path: folder, branch: 'feat/notas' }]),
    JSON.stringify(listed));

  // Un registro de mentira por caso: lo que no cuenta no viaja, y un repo sin ninguna tampoco.
  const fakeRecord = (overrides) => ({
    id: globalThis.crypto.randomUUID(), mainRoot: main, path: folder, branch: 'feat/notas', base: 'main', createdBranch: true, startCommit: null,
    copyNotes: false, copied: [], copiedDirs: [], createdAt: 0, removedAt: null, endCommit: null, review: null,
    reviewSessions: [], notesAsked: [], movedSessions: [], ...overrides,
  });
  const otherStore = new WorktreeStore(path.join(root, 'appdata', 'worktrees-b.json'));
  await otherStore.load();
  const ghost = await makeRepo('fantasma');
  // Una rama aparte de verdad, con su carpeta, cuyo único registro está quitado: sin el filtro, viajaría.
  const ghostFolder = path.join(`${ghost}.worktrees`, 'quitada');
  git(ghost, 'worktree', 'add', '-q', '-b', 'quitada', ghostFolder);
  for (const record of [
    fakeRecord({}),
    fakeRecord({}), // la misma carpeta dos veces: va una
    fakeRecord({ removedAt: 1 }),
    fakeRecord({ path: path.join(`${main}.worktrees`, 'no-esta') }),
    fakeRecord({ path: path.join(root, 'falsa') }), // su `.git` no apunta de vuelta (L5)
    fakeRecord({ path: main }), // la carpeta principal no es una rama aparte
    fakeRecord({ path: path.join(folder, 'docs') }), // adentro de una rama aparte, pero no es su carpeta
    fakeRecord({ mainRoot: ghost, path: folder }), // la carpeta es de otro repo
    fakeRecord({ mainRoot: ghost, path: ghostFolder, branch: 'quitada', removedAt: 2 }),
  ]) {
    await otherStore.add(record);
  }
  const otherService = new WorktreeService({ store: otherStore, registry: fakeRegistry(), projectCwd: () => null, findSession: () => null });
  const filtered = await otherService.folders();
  check('B2 no viajan una quitada, una sin carpeta, una que no es rama aparte, la principal, una subcarpeta ni la de otro repo; la misma, una vez',
    filtered.length === 1 && filtered[0].mainRoot === main && filtered[0].worktrees.length === 1 && filtered[0].worktrees[0].path === folder,
    JSON.stringify(filtered));
  await otherStore.flush();

  // El menú: la principal primero, después la de la pestaña, y las demás por nombre.
  const repos = [{ mainRoot: main, mainBranch: 'main', worktrees: [
    { path: path.join(`${main}.worktrees`, 'zeta'), branch: 'zeta' },
    { path: folder, branch: 'feat/notas' },
    { path: path.join(`${main}.worktrees`, 'alfa'), branch: 'alfa' },
  ] }];
  const inMain = { kind: 'agent', cwd: main, worktree: { mainCwd: main, branch: 'main', linked: false } };
  const inBranch = { kind: 'agent', cwd: folder, worktree: { mainCwd: main, branch: 'feat/notas', linked: true } };
  const shape = (targets) => targets?.map((target) => `${ui.newSessionTargetLabel(target)}${target.main ? '*' : ''}${target.current ? '@' : ''}`).join(' ') ?? 'null';
  check('B3 desde la principal: la principal (esta pestaña) y las demás por nombre',
    shape(ui.newSessionTargets(inMain, repos, process.platform)) === 'main*@ alfa feat/notas zeta', shape(ui.newSessionTargets(inMain, repos, process.platform)));
  const fromBranch = ui.newSessionTargets(inBranch, repos, process.platform);
  check('B4 desde una rama: la principal, la de la pestaña y las demás',
    shape(fromBranch) === 'main* feat/notas@ alfa zeta' && fromBranch?.[0]?.cwd === main && fromBranch?.[1]?.cwd === folder, shape(fromBranch));
  check('B5 sin ramas de la app en el proyecto, sin pestaña, fuera de git o en una consola: el + de siempre',
    ui.newSessionTargets(inMain, [], process.platform) === null &&
      ui.newSessionTargets(inMain, [{ ...repos[0], worktrees: [] }], process.platform) === null &&
      ui.newSessionTargets(inMain, [{ ...repos[0], mainRoot: ghost }], process.platform) === null &&
      ui.newSessionTargets(null, repos, process.platform) === null &&
      ui.newSessionTargets({ ...inMain, worktree: null }, repos, process.platform) === null &&
      ui.newSessionTargets({ ...inMain, kind: 'shell' }, repos, process.platform) === null);
  const handMade = { kind: 'agent', cwd: path.join(root, 'a-mano'), worktree: { mainCwd: main, branch: 'a-mano', linked: true } };
  check('B6 desde una rama que no creó la app, igual: la principal, la de la pestaña y las de la app',
    shape(ui.newSessionTargets(handMade, repos, process.platform)) === 'main* a-mano@ alfa feat/notas zeta');
  const winRepos = [{ mainRoot: 'D:\\Mi App', mainBranch: null, worktrees: [{ path: 'D:\\Mi App.worktrees\\suelta', branch: null }] }];
  const winTab = { kind: 'agent', cwd: 'd:\\mi app', worktree: { mainCwd: 'd:\\mi app', branch: null, linked: false } };
  check('B7 en Windows el proyecto se reconoce sin mayúsculas, y sin rama se muestra la carpeta',
    shape(ui.newSessionTargets(winTab, winRepos, 'win32')) === 'mi app*@ suelta', shape(ui.newSessionTargets(winTab, winRepos, 'win32')));
  check('B8 lo que dice cada fila al lado de la rama',
    ui.newSessionTargetHint({ main: true, current: true }) === 'carpeta principal, esta pestaña' &&
      ui.newSessionTargetHint({ main: true, current: false }) === 'carpeta principal' &&
      ui.newSessionTargetHint({ main: false, current: true }) === 'esta pestaña' &&
      ui.newSessionTargetHint({ main: false, current: false }) === null);

  const parsed = shared.parseServerMessage(JSON.stringify({ type: 'worktree.folders', repos: [
    { mainRoot: main, mainBranch: 'main', worktrees: [{ path: folder, branch: 'feat/notas' }, { nada: true }] },
    { mainRoot: ghost, mainBranch: 'main', worktrees: [] },
    { nada: true },
  ] }));
  check('B9 el protocolo: un repo sin carpetas o que no se entiende no viaja',
    parsed?.type === 'worktree.folders' && parsed.repos.length === 1 && parsed.repos[0].worktrees.length === 1 &&
      shared.parseServerMessage(JSON.stringify({ type: 'worktree.folders' })) === null,
    JSON.stringify(parsed));

  // El cableado, contra el fuente: el socket manda la lista al conectar y con cada cambio, y los dos + la usan.
  const socketSource = await readFile(new URL('../src/terminal-socket.ts', import.meta.url), 'utf8');
  const appSource = await readFile(new URL('../../web/src/App.tsx', import.meta.url), 'utf8');
  check('B10 el socket manda la lista al conectar, con cada cambio de ramas y cuando una pestaña ve otra rama',
    socketSource.includes('sendWorktreeFolders(socket);') && socketSource.includes("worktrees.on('changed', onWorktreeFoldersChanged);") &&
      /refreshWorktrees\(terminalId\);\s*sendWorktreeFolders\(null\);/.test(socketSource));
  check('B11 la barra, el teléfono y Alt+T preguntan la rama con la misma lista',
    (appSource.match(/newTabTargets=\{newTabTargets\}/g) ?? []).length === 2 && appSource.includes('if (newTabTargets !== null) setBranchMenuRequested(true);'));

  // El `+` de un proyecto de la barra lateral (30-11-2026): el mismo menú, sin pestaña de por medio.
  check('B12 el + de un proyecto: la principal y las demás por nombre, ninguna como "esta pestaña"',
    shape(ui.projectSessionTargets({ cwd: main }, repos, process.platform)) === 'main* alfa feat/notas zeta' &&
      ui.projectSessionTargets({ cwd: main }, repos, process.platform)?.[0]?.cwd === main,
    shape(ui.projectSessionTargets({ cwd: main }, repos, process.platform)));
  check('B13 sin ramas de la app, sin carpeta, en otro repo o en una subcarpeta: el + del proyecto, como siempre',
    ui.projectSessionTargets({ cwd: main }, [], process.platform) === null &&
      ui.projectSessionTargets({ cwd: main }, [{ ...repos[0], worktrees: [] }], process.platform) === null &&
      ui.projectSessionTargets({ cwd: '' }, repos, process.platform) === null &&
      ui.projectSessionTargets({ cwd: ghost }, repos, process.platform) === null &&
      ui.projectSessionTargets({ cwd: path.join(main, 'docs') }, repos, process.platform) === null);
  const winProject = ui.projectSessionTargets({ cwd: 'd:\\mi app\\' }, winRepos, 'win32');
  check('B14 en Windows, sin mayúsculas ni la barra final; la principal abre en la carpeta del proyecto tal como la lista la barra',
    winProject?.length === 2 && winProject[0].cwd === 'd:\\mi app\\' && ui.newSessionTargetLabel(winProject[1]) === 'suelta', JSON.stringify(winProject));
  const sidebarSource = await readFile(new URL('../../web/src/Sidebar.tsx', import.meta.url), 'utf8');
  check('B15 la barra lateral le pasa las ramas a su + y abre en la elegida; con todas en camino se apaga',
    sidebarSource.includes('targets={targets}') && sidebarSource.includes('onOpen={(agent, cwd) => onOpenProject(cwd ?? project.cwd, agent)}') &&
      sidebarSource.includes('targets === null ? openBlocked(project.cwd) : targets.every((target) => target.blocked)') &&
      appSource.includes('newSessionTargets={projectTargets}') && /projectSessionTargets\(project, worktreeFolders, platform\)/.test(appSource));

  // Una conversación nueva en una rama: su agente no tiene de dónde saber cuál es la principal, y ahí está lo que
  // git ignora y no llegó (01-12-2026). Termina en una línea en blanco: el usuario sigue escribiendo debajo.
  const where = `The project's main folder is \`${main}\`: files that git ignores and aren't here (such as .env or local docs) are there. Use them from there when you need them.`;
  const told = `This folder is a separate checkout of the branch \`feat/notas\`. ${where}\n\n`;
  const toldHere = await service.newSessionText(folder);
  check('B16 en la carpeta de una rama de la app, y en una subcarpeta, dice la rama y la principal, y deja dónde seguir escribiendo',
    toldHere === told && (await service.newSessionText(path.join(folder, 'docs'))) === told, String(toldHere));
  check('B16 sin una rama sacada, dice lo demás igual',
    review.branchFolderPrompt(null, main) === `This folder is a separate checkout of this project. ${where}\n\n`, review.branchFolderPrompt(null, main));
  const handMadeFolder = path.join(`${ghost}.worktrees`, 'hecha-a-mano');
  git(ghost, 'worktree', 'add', '-q', '-b', 'hecha-a-mano', handMadeFolder);
  check('B17 el caso es ese: dos ramas aparte de verdad que la app no tiene (control)',
    (await readCheckout(handMadeFolder))?.linked === true && (await readCheckout(ghostFolder))?.linked === true);
  const wrongRepoStore = new WorktreeStore(path.join(root, 'appdata', 'worktrees-otro-repo.json'));
  await wrongRepoStore.load();
  await wrongRepoStore.add(fakeRecord({ mainRoot: ghost }));
  const wrongRepoService = new WorktreeService({ store: wrongRepoStore, registry: fakeRegistry(), projectCwd: () => null, findSession: () => null });
  const untold = [];
  for (const [from, cwd] of [
    [wrongRepoService, folder], // el registro dice que es de otro repo
    [service, repo],
    [service, path.join(repo, 'docs')],
    [service, outside],
    [service, path.join(root, 'falsa')], // su `.git` no apunta de vuelta (L5)
    [service, path.join(root, 'no-existe')],
    [service, handMadeFolder],
    [otherService, ghostFolder], // su único registro está quitado
  ]) {
    if ((await from.newSessionText(cwd)) !== null) untold.push(cwd);
  }
  check('B17 en la principal, fuera de git, con un .git falso, en una hecha a mano o en una quitada, nada', untold.length === 0, untold.join(' '));

  // El cableado: al crear y al abrir queda en su cuadro, sin mandarse. Retomando, en una consola o con un pedido propio, no.
  const createCase = socketSource.match(/case 'worktree\.create': \{[\s\S]*?\r?\n {8}\}\r?\n/)?.[0] ?? '';
  const openCase = socketSource.match(/case 'terminal\.open':\r?\n[\s\S]*?\r?\n {8}case '/)?.[0] ?? '';
  const leaveText = socketSource.match(/const leaveBranchText = async \([\s\S]*?\r?\n {2}\};\r?\n/)?.[0] ?? '';
  check('B18 el texto queda en el cuadro de esa pestaña, sin aviso y sin mandarse, y un fallo no se toma por "no se pudo abrir"',
    leaveText.includes('worktrees.newSessionText(') && leaveText.includes("type: 'composer.prefill'") && /reason: 'requested', requestId \}/.test(leaveText) &&
      leaveText.includes('catch') && !/write\(|submit|deliver/i.test(leaveText),
    `${leaveText.length} caracteres`);
  check('B18 al crear una rama, después de la pestaña',
    /send\(socket, \{ type: 'terminal\.opened', requestId, terminal \}\);\s*void leaveBranchText\(socket, terminal, requestId\);/.test(createCase), `${createCase.length} caracteres`);
  check('B18 al abrir una pestaña de agente que no retoma ni trae su pedido',
    /\} else if \(descriptor\.kind === 'agent' && message\.resumeSessionId === undefined\) \{\s*await leaveBranchText\(socket, descriptor, message\.requestId\);/.test(openCase) &&
      openCase.indexOf("type: 'terminal.opened'") < openCase.indexOf('leaveBranchText('),
    `${openCase.length} caracteres`);
}

// ---------------------------------------------------------------------------
// A. Las ramas que creó la app en otra PC (30-11-2026, §13.17)
// ---------------------------------------------------------------------------

{
  const main = path.resolve(repo);
  const record = store.byPath(folder);
  const moved = (sessionId, movedAt, agent = 'codex') => ({ agent, sessionId, movedAt });
  const peer = (overrides = {}) => ({
    mainRoot: main, path: folder, branch: 'feat/notas', base: 'main', startCommit: null, removed: false, movedSessions: [], returnedSessions: [], ...overrides,
  });

  // Lo que cada PC publica de su registro.
  const own = publishedWorktrees([{ ...record, movedSessions: [moved('s-0', 1)] }, { ...record, removedAt: 9 }]);
  check('A1 se publica la carpeta, la rama, de dónde salió y lo que se le pasó; ni notas, ni revisiones, ni el id con que se actúa',
    own.length === 2 &&
      JSON.stringify(Object.keys(own[0]).sort()) === JSON.stringify(['base', 'branch', 'mainRoot', 'movedSessions', 'path', 'removed', 'returnedSessions', 'startCommit']) &&
      own[0].path === folder && own[0].mainRoot === main && own[0].branch === 'feat/notas' && own[0].base === 'main' &&
      own[0].startCommit !== null && own[0].startCommit === record.startCommit && own[0].movedSessions[0].sessionId === 's-0' &&
      own[0].removed === false && own[1].removed === true,
    JSON.stringify(own));

  // Lo que llega de otra PC se valida entero antes de usarse.
  const roundTrip = parsePeerWorktree(JSON.parse(JSON.stringify(own[0])), process.platform);
  const wrong = [
    { path: 'relativa/x' }, { path: '' }, { path: `${folder}\n` }, { path: `${folder}${'x'.repeat(5_000)}` }, { path: 7 },
    { mainRoot: '../afuera' }, { mainRoot: `${main}\u0000` }, { branch: 'a b' }, { branch: '-x' }, { branch: '' }, { branch: 'a..b' },
    { base: '' }, { base: 'a\u0000b' }, { base: 'x'.repeat(500) }, { movedSessions: 'todas' },
  ].filter((overrides) => parsePeerWorktree({ ...own[0], ...overrides }, process.platform) !== null);
  check('A2 una rama de otra PC se lee igual que se publicó', JSON.stringify(roundTrip) === JSON.stringify(own[0]), JSON.stringify(roundTrip));
  check('A2 con una ruta, un nombre o una lista que no sirven, no entra',
    wrong.length === 0 && parsePeerWorktree(null, process.platform) === null && parsePeerWorktree([], process.platform) === null, JSON.stringify(wrong));
  const loose = parsePeerWorktree({ ...own[0], startCommit: 'HEAD', removed: 'no', movedSessions: [moved('s-9', 3), moved('', 3), moved('s-8', 3, 'otra-cli'), { nada: true }] }, process.platform);
  check('A2 un commit que no es un commit se ignora, una mudanza que no se entiende se descarta sola, y sin decir que sigue se da por quitada',
    loose !== null && loose.startCommit === null && loose.removed === true && loose.movedSessions.length === 1 && loose.movedSessions[0].sessionId === 's-9',
    JSON.stringify(loose));
  check('A2 en Windows, una ruta de otro sistema no entra',
    parsePeerWorktree({ ...own[0], path: '/home/u/app.worktrees/x', mainRoot: '/home/u/app' }, 'win32') === null &&
      parsePeerWorktree({ ...own[0], path: '/home/u/app.worktrees/x', mainRoot: '/home/u/app' }, 'linux') !== null &&
      parsePeerWorktree({ ...own[0], path: 'D:\\app.worktrees\\x', mainRoot: 'D:\\app' }, 'linux') === null);

  // Lo que dijeron las otras PCs, en memoria.
  const peers = new WorktreePeers();
  check('A3 sin nada de otras PCs no hay ramas ni mudanzas', peers.live().length === 0 && peers.movedTo('codex', 's-1') === null && peers.byPath(folder) === null);
  const lists = [
    [peer({ movedSessions: [moved('s-1', 10), moved('s-3', 5)] }), peer({ path: path.join(root, 'quitada'), branch: 'quitada', removed: true, movedSessions: [moved('s-2', 10)] })],
    [peer({ path: path.join(root, 'otra'), branch: 'otra', movedSessions: [moved('s-1', 20)] })],
  ];
  check('A3 set dice si cambió algo', peers.set(lists) === true && peers.set(JSON.parse(JSON.stringify(lists))) === false);
  check('A3 de una conversación pasada dos veces, la última; la de una rama quitada también cuenta; la de otra CLI con ese id, no',
    peers.movedTo('codex', 's-1') === path.join(root, 'otra') && peers.movedTo('codex', 's-2') === path.join(root, 'quitada') &&
      peers.movedTo('codex', 's-3') === folder && peers.movedTo('claude-code', 's-1') === null);
  check('A3 las que siguen, sin la quitada; y por su carpeta, tampoco la quitada',
    peers.live().map((entry) => entry.branch).sort().join(' ') === 'feat/notas otra' && peers.byPath(folder)?.branch === 'feat/notas' &&
      peers.byPath(path.join(root, 'quitada')) === null);
  check('A3 vacía, se olvida todo', peers.set([]) === true && peers.live().length === 0 && peers.movedTo('codex', 's-1') === null);

  // Dónde va una conversación que sólo está en el respaldo: lo de esta PC primero. Una nativa no mira a las otras.
  peers.set([[peer({ movedSessions: [moved('s-1', 10), moved('s-5', 99)] })]]);
  const here = { byPath: () => null, movedTo: (agent, id) => (agent === 'codex' && id === 's-5' ? path.join(root, 'de-aca') : null) };
  const links = new WorktreeLinks(here, peers);
  check('A4 la copia: lo que sabe esta PC, y si no, lo que dice la otra',
    links.copyMovedTo('codex', 's-5') === path.join(root, 'de-aca') && links.copyMovedTo('codex', 's-1') === folder && links.copyMovedTo('codex', 'nadie') === null &&
      new WorktreeLinks(here).copyMovedTo('codex', 's-1') === null);
  check('A4 una conversación nativa de esta PC no la muda otra', links.movedTo('codex', 's-1') === null && links.movedTo('codex', 's-5') === path.join(root, 'de-aca'));

  // El `+`: las ramas de las otras PCs, con las mismas condiciones que las de acá.
  const emptyStore = new WorktreeStore(path.join(root, 'appdata', 'worktrees-a.json'));
  await emptyStore.load();
  const serviceWith = (from, otherPcs, registryA = fakeRegistry()) =>
    new WorktreeService({ store: from, registry: registryA, projectCwd: () => null, findSession: () => null, peers: otherPcs });
  const foldersOf = (otherLists, from = emptyStore) => {
    const otherPcs = new WorktreePeers();
    otherPcs.set(otherLists);
    return serviceWith(from, otherPcs).folders();
  };
  const fromPeer = await foldersOf([[peer()]]);
  check('A5 el + ofrece la rama que creó la app en otra PC, con su carpeta acá',
    JSON.stringify(fromPeer) === JSON.stringify([{ mainRoot: main, mainBranch: 'main', worktrees: [{ path: folder, branch: 'feat/notas' }] }]), JSON.stringify(fromPeer));
  const refused = await foldersOf([[
    peer({ removed: true }),
    peer({ path: path.join(`${main}.worktrees`, 'no-esta') }),
    peer({ path: path.join(root, 'falsa') }), // su `.git` no apunta de vuelta (L5)
    peer({ path: main }),
    peer({ path: path.join(folder, 'docs') }),
    peer({ mainRoot: path.join(root, 'fantasma') }), // la carpeta es de otro repo
  ]]);
  check('A5 no ofrece una quitada allá, una sin carpeta acá, una falsa, la principal, una subcarpeta ni la de otro repo', refused.length === 0, JSON.stringify(refused));
  const otherPc = new WorktreePeers();
  otherPc.set([[peer()]]);
  const gonePc = new WorktreePeers();
  gonePc.set([[peer({ removed: true })]]);
  check('A5 a una conversación nueva en ella le dice dónde está la principal de esta PC; en una quitada allá, no',
    (await serviceWith(emptyStore, otherPc).newSessionText(folder))?.includes(`main folder is \`${main}\``) === true &&
      (await serviceWith(emptyStore, gonePc).newSessionText(folder)) === null);
  const twice = await foldersOf([[peer()], [peer()]], store);
  check('A5 la misma rama en esta PC y en otras dos va una vez', twice.length === 1 && twice[0].worktrees.length === 1, JSON.stringify(twice));

  // Cambios: una rama de otra PC, sin id (no se quita ni se integra desde acá), contra la base de la que salió allá.
  const tip = git(repo, 'rev-parse', 'feat/notas').trim();
  git(repo, 'branch', 'vieja', 'main');
  const rowOf = async (otherLists) => {
    const otherPcs = new WorktreePeers();
    otherPcs.set(otherLists);
    const registryA = fakeRegistry();
    const tab = await registryA.open({ cwd: repo });
    return (await serviceWith(emptyStore, otherPcs, registryA).rows(tab.terminalId)).find((row) => row.branch === 'feat/notas');
  };
  const unknown = await rowOf([]);
  check('A6 (control) sin saber de otra PC, contra la rama de la principal; tampoco dice integrada: no trajo nada, y lo dice el registro de git',
    unknown?.id === null && unknown.integrated === false && unknown.base === 'main', JSON.stringify(unknown));
  const known = await rowOf([[peer({ base: 'vieja', startCommit: tip })]]);
  check('A6 sabiéndolo, no dice integrada: no trajo nada; y se compara con la rama de la que salió',
    known?.id === null && known.integrated === false && known.base === 'vieja', JSON.stringify(known));
  const noBase = await rowOf([[peer({ base: 'no-esta', startCommit: tip })]]);
  check('A6 si esa rama no está acá, con la de la carpeta principal', noBase?.base === 'main' && noBase.integrated === false, JSON.stringify(noBase));

  // Llegó algo de otra PC: las filas guardadas no valen, y la barra, las pestañas y los + se enteran.
  const late = new WorktreePeers();
  const registryLate = fakeRegistry();
  const lateTab = await registryLate.open({ cwd: repo });
  const lateService = serviceWith(emptyStore, late, registryLate);
  const before = (await lateService.rows(lateTab.terminalId)).find((row) => row.branch === 'feat/notas');
  let fired = 0;
  lateService.on('changed', () => {
    fired += 1;
  });
  late.set([[peer({ base: 'vieja', startCommit: tip })]]);
  lateService.peersChanged();
  const after = (await lateService.rows(lateTab.terminalId)).find((row) => row.branch === 'feat/notas');
  check('A7 al llegar la lista de otra PC se avisa una vez y las filas se vuelven a leer',
    fired === 1 && before?.base === 'main' && after?.base === 'vieja', JSON.stringify({ fired, before: before?.base, after: after?.base }));
  git(repo, 'branch', '-D', 'vieja');

  // El cableado, contra el fuente: el respaldo publica lo de acá, y lo de otra PC entra por un solo camino.
  const indexSource = await readFile(new URL('../src/index.ts', import.meta.url), 'utf8');
  check('A8 el arranque engancha las ramas al respaldo: lo que se publica, lo que llega y cada cambio',
    /new WorktreeLinks\(worktreeStore, worktreePeers\)/.test(indexSource) && /peers: worktreePeers/.test(indexSource) &&
      indexSource.includes('list: () => publishedWorktrees(worktreeStore.list())') &&
      indexSource.includes('if (worktreePeers.set(lists)) worktrees.peersChanged();') && indexSource.includes('vault.worktreesChanged();'));
  // Quitar, integrar, revisar y devolver notas siguen saliendo sólo del registro de esta PC.
  const serviceSource = await readFile(new URL('../src/worktrees/service.ts', import.meta.url), 'utf8');
  check('A9 las ramas de otra PC sólo se miran en el + y en el estado de las filas', (serviceSource.match(/deps\.peers\b/g) ?? []).length === 2,
    String((serviceSource.match(/deps\.peers\b/g) ?? []).length));
}

// ---------------------------------------------------------------------------
// S. El estado de cada rama, para Cambios
// ---------------------------------------------------------------------------

{
  await writeFile(path.join(folder, 'nuevo.ts'), 'export {};\n');
  git(folder, 'add', 'nuevo.ts');
  git(folder, 'commit', '-q', '-m', 'trabajo de la rama');
  await writeFile(path.join(folder, 'sin-commit.ts'), 'x\n');
  const tab = registry.tabs.find((candidate) => candidate.cwd === folder);
  const rows = await service.rows(tab.terminalId);
  const row = rows.find((candidate) => candidate.branch === 'feat/notas');
  const main = rows.find((candidate) => candidate.isMain);
  check('S1 la rama: su id, un archivo sin commit, un commit adelante, sin integrar',
    row?.id === store.byPath(folder)?.id && row.changes === 1 && row.ahead === 1 && row.integrated === false && row.isCurrent === true,
    JSON.stringify(row));
  check('S2 la principal se lista, sin id ni comparación', main?.id === null && main.ahead === null && main.isCurrent === false, JSON.stringify(main));
}

// ---------------------------------------------------------------------------
// Q. Quitar
// ---------------------------------------------------------------------------

{
  const record = store.byPath(folder);
  let plan = await service.planRemove(record.id);
  check('Q1 con trabajo sin commit no se quita, y lo dice', plan.uncommittedCount === 1 && plan.uncommitted[0] === 'sin-commit.ts', JSON.stringify(plan.uncommitted));
  let refused = null;
  try {
    await service.remove(record.id, false, () => {});
  } catch (error) {
    refused = error;
  }
  check('Q2 y quitar se niega sin tocar nada', refused instanceof WorktreeError && refused.text.key === 'worktreeUncommitted' && existsSync(folder));
  await rm(path.join(folder, 'sin-commit.ts'));

  // Notas: una cambia sólo en la rama, otra en los dos lados en partes distintas, otra en la misma
  // línea de los dos lados, y una nueva bajo una carpeta copiada.
  await writeFile(path.join(folder, 'CLAUDE.md'), '# Notas\nuna regla\notra regla de la rama\n');
  await writeFile(path.join(folder, 'CHECKLIST.md'), '- [x] uno\n- [ ] dos\n');
  await writeFile(path.join(repo, 'CHECKLIST.md'), '- [ ] uno\n- [ ] dos\n- [ ] tres\n');
  await writeFile(path.join(folder, 'docs', 'a.md'), 'a de la rama\n');
  await writeFile(path.join(repo, 'docs', 'a.md'), 'a de la principal\n');
  await writeFile(path.join(folder, 'docs', 'nuevo.md'), 'nuevo en la rama\n');
  plan = await service.planRemove(record.id);
  check('Q3 vuelven las que cambiaron sólo en la rama, lo nuevo bajo docs/ y la que se junta',
    JSON.stringify(plan.returning) === JSON.stringify(['CHECKLIST.md', 'CLAUDE.md', 'docs/nuevo.md']), plan.returning.join(' '));
  check('Q4 la que cambió en los dos lados en partes distintas se junta (21-10-2026)',
    JSON.stringify(plan.merging) === JSON.stringify(['CHECKLIST.md']), plan.merging.join(' '));
  check('Q4b la que cambió en la misma línea de los dos lados choca', JSON.stringify(plan.conflicts) === JSON.stringify(['docs/a.md']), plan.conflicts.join(' '));
  check('Q5 los comandos se muestran, sin --force', plan.commands.length === 1 && plan.commands[0].includes('worktree remove') && !plan.commands.join(' ').includes('--force'), plan.commands.join(' | '));
  check('Q6 la rama no se borra: tiene un commit sin integrar', plan.deletesBranch === false);
  check('Q7 la pestaña de la rama se nombra', plan.tabs.length === 1 && plan.tabs[0].label === path.basename(folder));
  refused = null;
  try {
    await service.remove(record.id, false, () => {});
  } catch (error) {
    refused = error;
  }
  check('Q8 con notas que chocan no se quita sin elegir perderlas', refused?.text?.key === 'worktreeNotesConflict' && existsSync(folder));
  check('Q9 el pedido al agente nombra las que chocaron, en inglés',
    notesConflictPrompt(repo, plan.conflicts).includes('docs/a.md') && /^Some ignored notes/.test(notesConflictPrompt(repo, plan.conflicts)));

  // La principal ya trajo lo de la rama: no hay nada que salvar, ni que juntar.
  await writeFile(path.join(repo, 'CHECKLIST.md'), '- [x] uno\n- [ ] dos\n- [ ] tres\n');
  await writeFile(path.join(repo, 'docs', 'a.md'), 'a de la principal\na de la rama\n');
  plan = await service.planRemove(record.id);
  check('Q10 si la principal ya tiene lo de la rama, no choca ni vuelve',
    plan.conflicts.length === 0 && !plan.returning.includes('CHECKLIST.md') && !plan.returning.includes('docs/a.md'),
    `${plan.conflicts.join(' ')} / ${plan.returning.join(' ')}`);

  // Otro programa parado en la carpeta (Windows no deja quitarla y git queda a medias).
  if (windows) {
    const holder = spawn(process.execPath, ['-e', "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)"], {
      cwd: path.join(folder, 'docs'),
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    children.push(holder);
    // Windows le abre su carpeta al proceso mientras arranca, después del `spawn`. Sondear en ese
    // momento la renombra y el proceso queda vivo sin tomarla (18 de 20 veces en D:, medido el
    // 20-10-2026): se espera a que el proceso diga que corre, con tope, y se mira una vez.
    await Promise.race([
      new Promise((resolve) => holder.stdout.once('data', resolve)),
      new Promise((_, reject) => setTimeout(() => reject(new Error('el proceso de prueba no arrancó')), 30_000).unref()),
    ]);
    const taken = await folderInUse(folder);
    check('Q11 una carpeta tomada se detecta sin cambiar nada', taken && existsSync(folder));
    // Quitar con la pestaña de la rama adentro: la cierra, la carpeta sigue tomada y contesta con el
    // plan, que nombra al proceso (23-10-2026). El reloj salta para no esperar los 5 s.
    let clock = 0;
    const hurried = new WorktreeService({ store, registry, projectCwd: () => null, findSession: () => null, now: () => (clock += 10_000) });
    const mainChecklist = await readFile(path.join(repo, 'CHECKLIST.md'), 'utf8');
    const closedFirst = [];
    let stillTaken = null;
    try {
      await hurried.remove(record.id, false, (terminalId) => closedFirst.push(terminalId));
    } catch (error) {
      stillTaken = error;
    }
    // Ni este proceso ni el PowerShell que pregunta, que tiene abierta cada ruta mientras la consulta.
    const namesHolder = (holders) =>
      holders.some((each) => each.pid === holder.pid && each.name.toLowerCase() === 'node.exe') &&
      !holders.some((each) => each.pid === process.pid || each.name.toLowerCase() === 'powershell.exe');
    check('Q11b quitar cierra la pestaña y, con la carpeta tomada igual, contesta con el plan que nombra al proceso, sin cambiar nada',
      stillTaken instanceof WorktreeInUseError && stillTaken.text.key === 'worktreeInUse' && closedFirst.length === 1 &&
        stillTaken.plan.tabs.length === 0 && stillTaken.plan.inUse === true && namesHolder(stillTaken.plan.holders) &&
        existsSync(folder) && (await readFile(path.join(repo, 'CHECKLIST.md'), 'utf8')) === mainChecklist,
      JSON.stringify(stillTaken?.plan?.holders ?? stillTaken?.message ?? null));
    registry.tabs.splice(registry.tabs.findIndex((candidate) => candidate.cwd === folder), 1);
    plan = await service.planRemove(record.id);
    check('Q12 sin pestañas de la app adentro, el plan dice que está en uso', plan.inUse === true);
    check('Q12b y nombra al proceso que la tiene, y no a este', namesHolder(plan.holders), JSON.stringify(plan.holders));
    stillTaken = null;
    try {
      await service.remove(record.id, false, () => {});
    } catch (error) {
      stillTaken = error;
    }
    check('Q12c quitar sin pestañas se frena antes de cerrar nada, con el plan que lo nombra',
      stillTaken instanceof WorktreeInUseError && namesHolder(stillTaken.plan.holders) && existsSync(folder));
    // Windows la suelta unos 50 ms después de que el proceso termina (medido): se espera, con tope. Un
    // cmd.exe termina solo cuando muere lo que corre: si ya terminó, no se espera su `exit`.
    const release = async (child) => {
      const exited = child.exitCode !== null || child.signalCode !== null ? null : new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await exited;
      for (let tries = 0; tries < 100 && (await folderInUse(folder)); tries++) await new Promise((resolve) => setTimeout(resolve, 50));
    };
    await release(holder);

    // Algo de paso (un antivirus, un git que termina) que ya la soltó cuando se busca quién la tiene: se
    // mira otra vez y no frena (23-10-2026).
    const passing = spawn(process.execPath, ['-e', "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)"], {
      cwd: path.join(folder, 'docs'),
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    children.push(passing);
    await new Promise((resolve) => passing.stdout.once('data', resolve));
    let searched = false;
    const fleeting = new WorktreeService({
      store, registry, projectCwd: () => null, findSession: () => null,
      folderHolders: async () => {
        searched = true;
        await release(passing);
        return [];
      },
    });
    const fleetingPlan = await fleeting.planRemove(record.id);
    check('Q12e si estaba tomada y al buscar quién ya no hay nadie, se mira otra vez: libre, no frena',
      searched && fleetingPlan.inUse === false && fleetingPlan.holders.length === 0, `${searched} ${fleetingPlan.inUse}`);

    // Un programa parado en la carpeta que lanzó a otro (16-12-2026). El lanzado dice su PID y, con `away`,
    // se va a otra carpeta, como PostgreSQL a la de sus datos cuando lo arranca `pg_ctl start` por un
    // cmd.exe. Muere solo a los 5 minutos por si este chequeo muere sin matarlo: nadie arrastra a su hijo.
    const launch = async (away, file, args, options = {}) => {
      const script = path.join(root, away ? 'away.cjs' : 'stay.cjs');
      await writeFile(script,
        `${away ? 'process.chdir(__dirname); ' : ''}process.stdout.write('ready ' + process.pid + '\\n');\n` +
        'setTimeout(() => process.exit(0), 5 * 60 * 1000); setInterval(() => {}, 1000);\n');
      const parent = spawn(file, args(script), {
        cwd: path.join(folder, 'docs'),
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        ...options,
      });
      children.push(parent);
      const pid = await Promise.race([
        new Promise((resolve) => {
          parent.stdout.setEncoding('utf8');
          parent.stdout.on('data', (chunk) => {
            const ready = /ready (\d+)/.exec(chunk);
            if (ready !== null) resolve(Number(ready[1]));
          });
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('el programa de prueba no arrancó')), 30_000).unref()),
      ]);
      const kill = () => {
        try {
          process.kill(pid);
        } catch {
          // Ya no estaba.
        }
      };
      children.push({ kill });
      // Primero lo lanzado, que puede tener la carpeta, y después quien lo lanzó.
      const stop = async () => {
        kill();
        await release(parent);
      };
      return { parent, pid, stop };
    };
    const cmd = [process.env.ComSpec ?? 'cmd.exe', (script) => ['/d', '/s', '/c', `""${process.execPath}" "${script}""`], { windowsVerbatimArguments: true }];
    const holderOf = (pid) => plan.holders.find((each) => each.pid === pid);

    let launched = await launch(true, ...cmd);
    plan = await service.planRemove(record.id);
    check('Q12f un cmd.exe parado en la carpeta dice qué corre, y lo que corre, que se fue a otra, no se nombra aparte',
      plan.inUse === true && holderOf(launched.parent.pid)?.name.toLowerCase() === 'cmd.exe' &&
        JSON.stringify(holderOf(launched.parent.pid)?.runs) === '["node.exe"]' && holderOf(launched.pid) === undefined,
      JSON.stringify(plan.holders));
    await launched.stop();

    launched = await launch(false, ...cmd);
    plan = await service.planRemove(record.id);
    check('Q12g si lo que corre el cmd.exe también tiene la carpeta, se nombra solo y no se repite',
      holderOf(launched.parent.pid)?.name.toLowerCase() === 'cmd.exe' && holderOf(launched.parent.pid)?.runs === undefined &&
        holderOf(launched.pid)?.name.toLowerCase() === 'node.exe',
      JSON.stringify(plan.holders));
    await launched.stop();

    const spawnAway = (script) => `require('child_process').spawn(process.execPath, [${JSON.stringify(script)}], { stdio: 'inherit' });`;
    launched = await launch(true, process.execPath, (script) => ['-e', `${spawnAway(script)} setInterval(() => {}, 1000);`]);
    plan = await service.planRemove(record.id);
    check('Q12h un programa que no es un intérprete de comandos no suma lo que corre',
      holderOf(launched.parent.pid)?.name.toLowerCase() === 'node.exe' && holderOf(launched.parent.pid)?.runs === undefined &&
        holderOf(launched.pid) === undefined,
      JSON.stringify(plan.holders));
    await launched.stop();
  }

  // Preguntar quién la tiene lanza PowerShell: con la carpeta libre, no se pregunta.
  let asked = 0;
  const counting = new WorktreeService({
    store, registry, projectCwd: () => null, findSession: () => null,
    folderHolders: async () => {
      asked += 1;
      return [];
    },
  });
  const freePlan = await counting.planRemove(record.id);
  check('Q12d con la carpeta libre no se pregunta quién la tiene', freePlan.inUse !== true && freePlan.holders.length === 0 && asked === 0,
    `${freePlan.inUse} ${asked}`);

  // Un enlace de pnpm dentro de la rama, hacia afuera: git no lo borra, y lo que queda se borra sin seguirlo.
  if (windows) {
    await mkdir(path.join(folder, 'node_modules'), { recursive: true });
    await symlink(outside, path.join(folder, 'node_modules', 'pkg'), 'junction');
  }

  const closed = [];
  const folderBefore = service.folderOf(record.id);
  const outcome = await service.remove(record.id, false, (terminalId) => closed.push(terminalId));
  check('Q13 quitada: la carpeta no está y git no la tiene', !existsSync(folder) && !git(repo, 'worktree', 'list', '--porcelain').includes('feat-notas'));
  check('Q14 las notas volvieron a la principal',
    outcome.returned === 2 && (await readFile(path.join(repo, 'CLAUDE.md'), 'utf8')).includes('otra regla de la rama') && existsSync(path.join(repo, 'docs', 'nuevo.md')));
  check('Q15 la rama con trabajo sin integrar se queda', outcome.branchDeleted === false && git(repo, 'branch', '--list', 'feat/notas').trim().length > 0);
  check('Q16 el enlace hacia afuera no se siguió: el testigo sigue', existsSync(path.join(outside, 'testigo.txt')));
  check('Q17 la carpeta <proyecto>.worktrees vacía también se fue', !existsSync(path.dirname(folder)));
  check('Q18 el registro la da por quitada', store.get(record.id)?.removedAt !== null);
  // Con ella se cancela lo programado que se iba a abrir ahi (§6.39), y solo si se quito ahora.
  check('Q18b la carpeta de una rama se dice mientras está, y no después ni de una que no existe',
    folderBefore === record.path && service.folderOf(record.id) === null && service.folderOf('no-existe') === null, `${folderBefore}`);
}

// ---------------------------------------------------------------------------
// V. Volver a abrir, y una rama integrada que se borra
// ---------------------------------------------------------------------------

{
  const record = store.byPath(folder);
  sessions.set('claude-code:sesion-1', { agent: 'claude-code', sessionId: 'sesion-1', cwd: folder });
  const links = new WorktreeLinks(store);
  const link = await links.sessionLink(folder);
  check('V1 la sesión de una rama quitada se puede volver a abrir', link?.worktree.exists === false && link.worktree.reopenable === true, JSON.stringify(link));
  const tab = await service.reopen('claude-code', 'sesion-1');
  check('V2 vuelve en la misma carpeta, con sus notas, y se reanuda',
    existsSync(path.join(folder, 'nuevo.ts')) && existsSync(path.join(folder, 'CLAUDE.md')) && tab.cwd === folder && registry.opened.at(-1)?.resumeSessionId === 'sesion-1' && registry.opened.at(-1)?.autoTrust === true);
  check('V3 el registro la vuelve a dar por viva', store.get(record.id)?.removedAt === null);

  // Una rama sin commits propios está integrada para git: al quitarla se borra con -d.
  const plain = await service.create({ source: { kind: 'project', projectKey: 'proyecto' }, branch: 'limpia', base: 'main', mode: 'new', copyNotes: false });
  const plainRecord = store.byPath(plain.cwd);
  check('V4 sin copiar las notas, no llegan', !existsSync(path.join(plain.cwd, 'CLAUDE.md')) && existsSync(path.join(plain.cwd, 'CHECKLIST.md')));
  const savedRecord = parseWorktreesState(await readFile(path.join(root, 'appdata', 'worktrees.json'), 'utf8')).find((candidate) => candidate.id === plainRecord.id);
  check('V4b el registro anota el commit del que salió la rama, también en disco',
    plainRecord.startCommit === git(repo, 'rev-parse', 'main').trim() && savedRecord?.startCommit === plainRecord.startCommit, String(plainRecord.startCommit));
  // Pero en Cambios no se llama "integrada": no trajo nada (decía "1 sin commit · integrada" en una rama recién creada).
  await writeFile(path.join(plain.cwd, 'a-medias.txt'), 'sin commit\n');
  const plainRows = await service.rows(plain.terminalId);
  const plainRow = plainRows.find((candidate) => candidate.branch === 'limpia');
  check('V4c una rama recién creada no se da por integrada, tampoco con algo sin commit',
    plainRow?.integrated === false && plainRow.ahead === 0 && plainRow.changes === 1 &&
      ui.rowStatusParts(plainRow).join(' · ') === '1 sin commit',
    JSON.stringify(plainRow));
  await rm(path.join(plain.cwd, 'a-medias.txt'));
  const plainPlan = await service.planRemove(plainRecord.id);
  check('V5 una rama integrada se borra, y el plan lo muestra', plainPlan.deletesBranch === true && plainPlan.commands.some((command) => command.includes('branch -d')));
  check('V5b el plan dice que no tiene commits propios, no que está integrada',
    plainPlan.branchUnused === true && shared.parseWorktreeRemovePlan(JSON.parse(JSON.stringify(plainPlan)))?.branchUnused === true);
  // Un registro de antes del arreglo no anotó de dónde salió la rama: lo dice el de git (17-12-2026).
  await store.update(plainRecord.id, { startCommit: null });
  service.changed();
  const legacyRow = (await service.rows(plain.terminalId)).find((candidate) => candidate.branch === 'limpia');
  const legacyPlan = await service.planRemove(plainRecord.id);
  check('V5c sin el commit de salida anotado, tampoco se da por integrada, y se borra igual al quitarla',
    legacyRow?.integrated === false && legacyPlan.deletesBranch === true && legacyPlan.branchUnused === true, JSON.stringify(legacyRow));
  for (const opened of registry.tabs.filter((candidate) => candidate.cwd === plain.cwd)) registry.tabs.splice(registry.tabs.indexOf(opened), 1);
  const plainOutcome = await service.remove(plainRecord.id, false, () => {});
  check('V6 y se borró con -d', plainOutcome.branchDeleted === true && git(repo, 'branch', '--list', 'limpia').trim() === '');

  // "Quitar igual": la nota que chocó se pierde, y lo dice.
  await writeFile(path.join(folder, 'CHECKLIST.md'), 'rama\n');
  await writeFile(path.join(repo, 'CHECKLIST.md'), 'principal\n');
  for (const opened of registry.tabs.filter((candidate) => candidate.cwd === folder)) registry.tabs.splice(registry.tabs.indexOf(opened), 1);
  const forced = await service.remove(record.id, true, () => {});
  check('V7 "quitar igual" quita y cuenta lo que se perdió, sin tocar la principal',
    forced.discarded === 1 && (await readFile(path.join(repo, 'CHECKLIST.md'), 'utf8')) === 'principal\n' && !existsSync(folder));
}

// ---------------------------------------------------------------------------
// K. Una rama integrada que se borra al quitarla se vuelve a abrir igual, y
//    las ramas guardadas (20-10-2026)
// ---------------------------------------------------------------------------

{
  const closeTabsIn = (cwd) => {
    for (const opened of registry.tabs.filter((candidate) => candidate.cwd === cwd)) registry.tabs.splice(registry.tabs.indexOf(opened), 1);
  };
  const commitIn = async (cwd, file) => {
    await writeFile(path.join(cwd, file), `${file}\n`);
    git(cwd, 'add', file);
    git(cwd, 'commit', '-q', '-m', file);
  };
  const linkOf = (cwd) => new WorktreeLinks(store).sessionLink(cwd);

  // Integrada y quitada: la rama se borra, y sus conversaciones se pueden volver a abrir igual.
  const merged = await service.create({ source: { kind: 'project', projectKey: 'proyecto' }, branch: 'integrada', base: 'main', mode: 'new', copyNotes: false });
  const mergedRecord = store.byPath(merged.cwd);
  await commitIn(merged.cwd, 'integrada.txt');
  git(repo, 'merge', '-q', '--ff-only', 'integrada');
  const mergedTip = git(repo, 'rev-parse', 'integrada').trim();
  const mergedPlan = await service.planRemove(mergedRecord.id);
  check('K1 integrada y con commits propios: el plan la borra, sin decir "sin commits propios"',
    mergedPlan.deletesBranch === true && mergedPlan.branchUnused === false && mergedPlan.commands.some((command) => command.includes('branch -d')));
  closeTabsIn(merged.cwd);
  const mergedOutcome = await service.remove(mergedRecord.id, false, () => {});
  const savedMerged = parseWorktreesState(await readFile(path.join(root, 'appdata', 'worktrees.json'), 'utf8')).find((candidate) => candidate.id === mergedRecord.id);
  check('K2 quitada: la rama se borró y el registro anota el commit donde quedó, también en disco',
    mergedOutcome.branchDeleted === true && git(repo, 'branch', '--list', 'integrada').trim() === '' &&
      store.get(mergedRecord.id)?.endCommit === mergedTip && savedMerged?.endCommit === mergedTip,
    String(store.get(mergedRecord.id)?.endCommit));
  const mergedLink = await linkOf(merged.cwd);
  check('K3 sin la rama, su conversación se puede volver a abrir igual',
    mergedLink?.worktree.exists === false && mergedLink.worktree.reopenable === true, JSON.stringify(mergedLink));
  sessions.set('claude-code:sesion-integrada', { agent: 'claude-code', sessionId: 'sesion-integrada', cwd: merged.cwd });
  const reopenedMerged = await service.reopen('claude-code', 'sesion-integrada');
  check('K4 volver a abrirla crea la rama otra vez en ese commit, en la misma carpeta, y reanuda la conversación',
    git(repo, 'rev-parse', 'integrada').trim() === mergedTip && existsSync(path.join(merged.cwd, 'integrada.txt')) &&
      reopenedMerged.cwd === merged.cwd && registry.opened.at(-1)?.resumeSessionId === 'sesion-integrada' &&
      store.get(mergedRecord.id)?.removedAt === null);
  closeTabsIn(merged.cwd);
  const mergedAgain = await service.remove(mergedRecord.id, false, () => {});
  check('K4b quitada otra vez, se vuelve a borrar y se puede volver a abrir',
    mergedAgain.branchDeleted === true && (await linkOf(merged.cwd))?.worktree.reopenable === true);

  // Un registro de antes no sabe dónde quedó; y un commit que git ya limpió no se puede usar.
  await store.update(mergedRecord.id, { endCommit: null });
  const legacyLink = await linkOf(merged.cwd);
  let legacyRefused = null;
  try {
    await service.reopen('claude-code', 'sesion-integrada');
  } catch (error) {
    legacyRefused = error;
  }
  await store.update(mergedRecord.id, { endCommit: 'f'.repeat(40) });
  const cleanedLink = await linkOf(merged.cwd);
  let cleanedRefused = null;
  try {
    await service.reopen('claude-code', 'sesion-integrada');
  } catch (error) {
    cleanedRefused = error;
  }
  check('K4c sin el commit donde quedó, o con uno que el repo ya no tiene, no se ofrece ni se crea nada',
    legacyLink?.worktree.reopenable === false && legacyRefused?.text?.key === 'worktreeBranchMissing' &&
      cleanedLink?.worktree.reopenable === false && cleanedRefused?.text?.key === 'worktreeBranchMissing' &&
      git(repo, 'branch', '--list', 'integrada').trim() === '' && !existsSync(merged.cwd),
    JSON.stringify([legacyLink, cleanedLink]));
  await store.update(mergedRecord.id, { endCommit: mergedTip });

  // Quitada sin integrar: la rama se queda. Integrada después a mano, se puede borrar desde Cambios.
  const kept = await service.create({ source: { kind: 'project', projectKey: 'proyecto' }, branch: 'guardada', base: 'main', mode: 'new', copyNotes: false });
  const keptRecord = store.byPath(kept.cwd);
  await commitIn(kept.cwd, 'guardada.txt');
  closeTabsIn(kept.cwd);
  const keptOutcome = await service.remove(keptRecord.id, false, () => {});
  git(repo, 'merge', '-q', '--ff-only', 'guardada');
  const keptTip = git(repo, 'rev-parse', 'guardada').trim();
  const keptLink = await linkOf(kept.cwd);
  check('K4d quitada sin integrar: la rama se queda y su conversación se puede volver a abrir',
    keptOutcome.branchDeleted === false && !existsSync(kept.cwd) && git(repo, 'branch', '--list', 'guardada').trim().length > 0 &&
      keptLink?.worktree.reopenable === true,
    JSON.stringify(keptLink));

  // Una sin integrar, quitada: la rama se queda siempre (no se pierden sus commits).
  const unmerged = await service.create({ source: { kind: 'project', projectKey: 'proyecto' }, branch: 'sin-integrar', base: 'main', mode: 'new', copyNotes: false });
  const unmergedRecord = store.byPath(unmerged.cwd);
  await commitIn(unmerged.cwd, 'sin-integrar.txt');
  closeTabsIn(unmerged.cwd);
  await service.remove(unmergedRecord.id, false, () => {});

  // `feat/notas`, de Q, también es guardada: se quitó con un commit sin integrar y la rama se quedó (Q15).
  const listed = await service.keptBranches(mainTab.terminalId);
  const listedBranch = (branch) => listed.find((candidate) => candidate.branch === branch);
  check('K5 Cambios lista las guardadas, por nombre, con lo que cada una no integró',
    JSON.stringify(listed.map((candidate) => candidate.branch)) === JSON.stringify(['feat/notas', 'guardada', 'sin-integrar']) &&
      JSON.stringify(listedBranch('guardada')) === JSON.stringify({ id: keptRecord.id, branch: 'guardada', base: 'main', ahead: 0 }) &&
      JSON.stringify(listedBranch('sin-integrar')) === JSON.stringify({ id: unmergedRecord.id, branch: 'sin-integrar', base: 'main', ahead: 1 }),
    JSON.stringify(listed));
  check('K6 la fila dice "Integrada en main" (aparte, en verde desde el 12-12-2026) o cuántos commits faltan',
    ui.keptIntegratedText(listedBranch('guardada')) === 'Integrada en main' && ui.keptStatusText(listedBranch('guardada')) === null &&
      ui.keptStatusText(listedBranch('sin-integrar')) === '1 commit sin integrar' && ui.keptIntegratedText(listedBranch('sin-integrar')) === null &&
      ui.keptStatusText({ ...listedBranch('sin-integrar'), ahead: null }) === null);

  const deletePlan = await service.planDeleteBranch(keptRecord.id);
  check('K7 el plan de borrarla: git branch -d en la carpeta principal, sin nada que lo frene',
    deletePlan.command === 'git branch -d guardada' && path.resolve(deletePlan.folder) === path.resolve(repo) && deletePlan.blocker === null &&
      shared.parseWorktreeDeleteBranchPlan(JSON.parse(JSON.stringify(deletePlan)))?.command === deletePlan.command,
    JSON.stringify(deletePlan));
  const blockedPlan = await service.planDeleteBranch(unmergedRecord.id);
  let refusedDelete = null;
  try {
    await service.deleteKeptBranch(unmergedRecord.id);
  } catch (error) {
    refusedDelete = error;
  }
  check('K8 con commits que la base no tiene no se borra, y el diálogo dice por qué',
    blockedPlan.blocker === 'not-integrated' && refusedDelete?.text?.key === 'worktreeBranchNotIntegrated' &&
      git(repo, 'branch', '--list', 'sin-integrar').trim().length > 0 &&
      ui.deleteBranchBlockerText(blockedPlan).startsWith('Tiene 1 commit que main no tiene'),
    ui.deleteBranchBlockerText(blockedPlan) ?? '');

  // Como una que se guardó antes de que el registro anotara dónde quedaba: borrarla desde Cambios lo anota.
  await store.update(keptRecord.id, { endCommit: null });
  const deleted = await service.deleteKeptBranch(keptRecord.id);
  const afterLink = await linkOf(kept.cwd);
  const afterList = await service.keptBranches(mainTab.terminalId);
  check('K9 borrada: la rama no está y deja de listarse, pero su conversación se puede volver a abrir igual',
    deleted.branch === 'guardada' && git(repo, 'branch', '--list', 'guardada').trim() === '' &&
      JSON.stringify(afterList.map((candidate) => candidate.branch)) === JSON.stringify(['feat/notas', 'sin-integrar']) &&
      store.get(keptRecord.id)?.endCommit === keptTip && afterLink?.worktree.reopenable === true,
    JSON.stringify([afterList, afterLink]));

  // Vuelta a abrir, la guardada está sacada en su carpeta: no se lista ni se borra.
  sessions.set('claude-code:sesion-sin-integrar', { agent: 'claude-code', sessionId: 'sesion-sin-integrar', cwd: unmerged.cwd });
  await service.reopen('claude-code', 'sesion-sin-integrar');
  const reopenedRecord = store.get(unmergedRecord.id);
  const afterReopen = await service.keptBranches(mainTab.terminalId);
  check('K10 vuelta a abrir, deja de ser guardada',
    JSON.stringify(afterReopen.map((candidate) => candidate.branch)) === JSON.stringify(['feat/notas']) && reopenedRecord?.removedAt === null,
    JSON.stringify(afterReopen));
  let gone = null;
  try {
    await service.planDeleteBranch(unmergedRecord.id);
  } catch (error) {
    gone = error;
  }
  check('K11 y no se ofrece borrar la rama de una que está abierta', gone?.text?.key === 'worktreeUnknown');

  // La misma rama abierta otra vez con "Una rama que ya existe": su registro viejo sigue quitado, pero está sacada.
  const again = await service.create({ source: { kind: 'project', projectKey: 'proyecto' }, branch: 'feat/notas', base: 'main', mode: 'existing', copyNotes: false });
  check('K10b una rama guardada que se vuelve a sacar en otra carpeta deja de listarse',
    !(await service.keptBranches(mainTab.terminalId)).some((candidate) => candidate.branch === 'feat/notas'));
  closeTabsIn(again.cwd);
  await service.remove(store.byPath(again.cwd).id, false, () => {});

  // Una rama que la app no creó (la abrió "Una rama que ya existe") nunca se ofrece borrar.
  git(repo, 'branch', 'ajena');
  const foreign = await service.create({ source: { kind: 'project', projectKey: 'proyecto' }, branch: 'ajena', base: 'main', mode: 'existing', copyNotes: false });
  const foreignRecord = store.byPath(foreign.cwd);
  closeTabsIn(foreign.cwd);
  await service.remove(foreignRecord.id, false, () => {});
  let foreignRefused = null;
  try {
    await service.planDeleteBranch(foreignRecord.id);
  } catch (error) {
    foreignRefused = error;
  }
  check('K14 una rama que no creó la app no se lista ni se borra',
    git(repo, 'branch', '--list', 'ajena').trim().length > 0 &&
      !(await service.keptBranches(mainTab.terminalId)).some((candidate) => candidate.branch === 'ajena') &&
      foreignRefused?.text?.key === 'worktreeUnknown');

  // Lo que viaja: un servidor anterior no manda las guardadas.
  const rowsOld = shared.parseServerMessage(JSON.stringify({ type: 'worktree.rows', terminalId: 't', rows: [] }));
  const rowsNew = shared.parseServerMessage(JSON.stringify({ type: 'worktree.rows', terminalId: 't', rows: [], kept: [listedBranch('sin-integrar'), { nada: true }] }));
  check('K12 las guardadas viajan aparte de las filas, y una que no se entiende se descarta',
    rowsOld?.kept === undefined && rowsNew?.kept?.length === 1 && rowsNew.kept[0].branch === 'sin-integrar');
  check('K13 los pedidos de borrar se nombran por el id, sin rutas',
    shared.parseClientMessage(JSON.stringify({ type: 'worktree.planDeleteBranch', requestId: 'r', worktreeId: 'w' }))?.worktreeId === 'w' &&
      shared.parseClientMessage(JSON.stringify({ type: 'worktree.deleteBranch', requestId: 'r' })) === null &&
      shared.parseServerMessage(JSON.stringify({ type: 'worktree.branchDeleted', requestId: 'r', worktreeId: 'w', branch: 'b' }))?.branch === 'b');
}

// ---------------------------------------------------------------------------
// Hito 49: un repo con dos ramas que tocan el mismo archivo, y una base que avanza
// ---------------------------------------------------------------------------

/** Las pestañas del hito 49: cada una con su sesión (Codex nace sin), su actividad y si es de revisión. */
function fakeTeamRegistry() {
  const tabs = [];
  const activity = new Map();
  let count = 0;
  return {
    tabs,
    activity,
    opened: [],
    async open(options) {
      count += 1;
      const agent = options.agent ?? 'claude-code';
      const descriptor = {
        terminalId: `e${count}`,
        kind: options.kind ?? 'agent',
        agent,
        cwd: options.cwd,
        // Codex pone el id él mismo: su pestaña nace sin sesión y la descubre después.
        sessionId: options.resumeSessionId ?? (agent === 'codex' ? '' : `sesion-${count}`),
        label: options.label ?? '',
        resumed: options.resumeSessionId !== undefined,
        createdAt: count,
        alive: true,
        exitCode: null,
        sleeping: false,
        launchedAt: count,
        worktree: null,
        review: options.review === true,
      };
      tabs.push(descriptor);
      this.opened.push(options);
      return descriptor;
    },
    list() {
      return [...tabs];
    },
    get(terminalId) {
      return tabs.find((tab) => tab.terminalId === terminalId) ?? null;
    },
    activityOf(terminalId) {
      return activity.get(terminalId) ?? null;
    },
  };
}

/** Un seguidor de mentira: la conversación del revisor, ya leída. null: no está. */
function fakeFollower(events) {
  return {
    label: 'falso',
    async start() {},
    async poll() {
      return { reset: false, added: [] };
    },
    getState: () => (events === null ? 'not-found' : 'live'),
    getTail: () => ({ events: events ?? [], hasMore: false }),
  };
}

let eventCount = 0;
const say = (role, ...parts) => ({ eventId: `ev${++eventCount}`, role, at: 0, parts, model: null, usage: null, effort: null, durationMs: null });
const said = (value) => ({ kind: 'text', text: value, truncated: false });
const toolCall = { kind: 'tool-call', toolUseId: 'u1', name: 'Bash', input: 'git diff', truncated: false };
const toolResult = { kind: 'tool-result', toolUseId: 'u1', text: 'diff', isError: false, truncated: false };
const looseObjects = (cwd) => Number(/count: (\d+)/.exec(git(cwd, 'count-objects', '-v'))?.[1] ?? '-1');
const tip = (cwd, ref) => git(cwd, 'rev-parse', ref).trim();
const errorKey = async (run) => {
  try {
    await run();
    return 'no falló';
  } catch (error) {
    return error instanceof WorktreeError ? error.text.key : String(error);
  }
};

const team = await makeRepo('equipo');
await writeFile(path.join(team, 'notes.txt'), `${Array.from({ length: 10 }, (_, index) => `linea ${index + 1}`).join('\n')}\n`);
await writeFile(path.join(team, 'viejo.txt'), 'renombrar\n');
git(team, 'add', 'notes.txt', 'viejo.txt');
git(team, 'commit', '-q', '-m', 'notas');
const teamStore = new WorktreeStore(path.join(root, 'appdata', 'worktrees-equipo.json'));
await teamStore.load();
const teamRegistry = fakeTeamRegistry();
const teamSessions = [];
const replies = new Map();
let clock = 1_000_000;
/** Pasado el tiempo de las filas guardadas: la próxima lectura es nueva. */
const tick = () => {
  clock += 10_000;
};
const teamService = new WorktreeService({
  store: teamStore,
  registry: teamRegistry,
  projectCwd: (key) => (key === 'equipo' ? team : null),
  findSession: (agent, sessionId) => teamSessions.find((session) => session.agent === agent && session.sessionId === sessionId) ?? null,
  sessionsUnder: (folder) =>
    teamSessions.filter((session) => {
      const relative = path.relative(path.resolve(folder), path.resolve(session.cwd));
      return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
    }),
  history: () => ({ wholeRead: true, follow: (target) => fakeFollower(replies.get(target.sessionId) ?? null) }),
  now: () => clock,
});
const teamTab = await teamRegistry.open({ cwd: team });
const created = {};
for (const [branch, agent] of [['feat/a', 'codex'], ['feat/b', 'claude-code']]) {
  const tab = await teamService.create({ source: { kind: 'project', projectKey: 'equipo' }, branch, base: 'main', mode: 'new', copyNotes: false, agent });
  created[branch] = { tab, id: teamStore.byPath(tab.cwd).id, folder: tab.cwd };
}
const A = created['feat/a'];
const B = created['feat/b'];
const editLine = async (cwd, line, value) => {
  const lines = (await readFile(path.join(cwd, 'notes.txt'), 'utf8')).split('\n');
  lines[line - 1] = value;
  await writeFile(path.join(cwd, 'notes.txt'), lines.join('\n'));
};
await editLine(A.folder, 2, 'linea 2 de a');
await writeFile(path.join(A.folder, 'a.ts'), 'export const a = 1;\n');
git(A.folder, 'add', '.');
git(A.folder, 'commit', '-q', '-m', 'a: notas y a.ts');
await editLine(B.folder, 9, 'linea 9 de b');
git(B.folder, 'mv', 'viejo.txt', 'nuevo.txt');
git(B.folder, 'add', '.');
git(B.folder, 'commit', '-q', '-m', 'b: notas y renombre');
await editLine(team, 2, 'linea 2 de main');
git(team, 'add', 'notes.txt');
git(team, 'commit', '-q', '-m', 'main avanza');

// ---------------------------------------------------------------------------
// T. La rama contra su base, y contra las otras (hito 49)
// ---------------------------------------------------------------------------

{
  const scratchBefore = (await readdir(os.tmpdir())).filter((name) => name.startsWith('aw-merge-tree-')).sort();
  const objectsBefore = looseObjects(team);
  tick();
  const rows = await teamService.rows(teamTab.terminalId);
  const objectsAfter = looseObjects(team);
  const scratchAfter = (await readdir(os.tmpdir())).filter((name) => name.startsWith('aw-merge-tree-')).sort();
  const rowA = rows.find((row) => row.branch === 'feat/a');
  const rowB = rows.find((row) => row.branch === 'feat/b');
  const main = rows.find((row) => row.isMain);
  check('T1 cuánto avanzó la base y cuánto la rama', rowA?.behind === 1 && rowA.ahead === 1 && rowB?.behind === 1 && rowB.ahead === 1, JSON.stringify({ a: rowA, b: rowB }));
  check('T2 la que choca con la base dice en qué archivo',
    rowA?.merge?.state === 'conflicts' && JSON.stringify(rowA.merge.files) === JSON.stringify(['notes.txt']) && rowA.merge.fileCount === 1, JSON.stringify(rowA?.merge));
  check('T3 la que no choca lo dice', rowB?.merge?.state === 'clean' && rowB.merge.files.length === 0, JSON.stringify(rowB?.merge));
  check('T4 calcular el choque no deja objetos en el repo ni carpetas en la temporal',
    objectsBefore === objectsAfter && objectsBefore >= 0 && JSON.stringify(scratchBefore) === JSON.stringify(scratchAfter),
    `${objectsBefore} -> ${objectsAfter}`);
  check('T5 las dos ramas que tocan el mismo archivo se avisan una a la otra',
    JSON.stringify(rowA?.overlaps) === JSON.stringify([{ branch: 'feat/b', files: ['notes.txt'], fileCount: 1 }]) &&
      JSON.stringify(rowB?.overlaps) === JSON.stringify([{ branch: 'feat/a', files: ['notes.txt'], fileCount: 1 }]),
    JSON.stringify([rowA?.overlaps, rowB?.overlaps]));
  check('T6 la principal no se compara con nada', main?.behind === null && main.merge === null && main.overlaps.length === 0 && main.review === null);
  check('T7 sin revisión pedida, ninguna', rowA?.review === null && rowB?.review === null);

  // Sin `tick()`: lo guardado no venció, pero una punta se movió.
  await writeFile(path.join(A.folder, 'extra.ts'), 'export const extra = 1;\n');
  git(A.folder, 'add', 'extra.ts');
  git(A.folder, 'commit', '-q', '-m', 'a: extra');
  const afterCommit = (await teamService.rows(teamTab.terminalId)).find((row) => row.branch === 'feat/a');
  check('T8 un commit en una rama se ve en la lectura siguiente, sin esperar', afterCommit?.ahead === 2, JSON.stringify(afterCommit?.ahead));
  git(A.folder, 'reset', '-q', '--hard', 'HEAD~1');
}

// ---------------------------------------------------------------------------
// W. Ver cambios
// ---------------------------------------------------------------------------

{
  const changesA = await teamService.changes(A.id);
  check('W1 los commits de la rama, con su asunto, y los archivos que trae',
    changesA.commitCount === 1 && changesA.commits[0]?.subject === 'a: notas y a.ts' && changesA.commits[0].at > 0 &&
      JSON.stringify(changesA.files.map((file) => `${file.kind}:${file.path}`).sort()) === JSON.stringify(['added:a.ts', 'modified:notes.txt']) &&
      changesA.uncommitted === 0,
    JSON.stringify(changesA));
  const changesB = await teamService.changes(B.id);
  const renamed = changesB.files.find((file) => file.kind === 'renamed');
  check('W2 un renombre trae la ruta de antes', renamed?.path === 'nuevo.txt' && renamed.oldPath === 'viejo.txt', JSON.stringify(changesB.files));
  const diff = await teamService.changesDiff(A.id, 'notes.txt');
  check('W3 el diff de un archivo contra la base: lo que la rama quitó y puso',
    diff.lines.some((line) => line.kind === 'removed' && line.text === 'linea 2') && diff.lines.some((line) => line.kind === 'added' && line.text === 'linea 2 de a') &&
      !diff.lines.some((line) => line.text.includes('de main')),
    JSON.stringify(diff.lines.filter((line) => line.kind !== 'context')));
  const renameDiff = await teamService.changesDiff(B.id, 'nuevo.txt');
  check('W4 el de un renombre lo muestra como tal', renameDiff.lines.some((line) => line.text === 'rename from viejo.txt'), JSON.stringify(renameDiff.lines));
  const refused = [await errorKey(() => teamService.changesDiff(A.id, 'README.md')), await errorKey(() => teamService.changesDiff(A.id, '../equipo/notes.txt'))];
  check('W5 un archivo que la rama no cambió no se pide', refused.every((key) => key === 'worktreeFileNotInBranch'), refused.join(' '));
}

// ---------------------------------------------------------------------------
// Y. La revisión de otro agente
// ---------------------------------------------------------------------------

let reviewSession = '';
{
  const plan = await teamService.planReview(A.id);
  check('Y1 el plan: quién trabajó en la rama, el pedido en inglés y cuánto hay que revisar',
    plan.author === 'codex' && plan.prompt === reviewPrompt('feat/a', 'main') && plan.ahead === 1 && plan.uncommitted === 0 && plan.branchBusy === false,
    JSON.stringify(plan));
  teamRegistry.activity.set(A.tab.terminalId, 'busy');
  check('Y2 con la pestaña de la rama trabajando, se avisa', (await teamService.planReview(A.id)).branchBusy === true);
  teamRegistry.activity.set(A.tab.terminalId, 'idle');

  const before = { base: tip(team, 'main'), branch: tip(team, 'feat/a') };
  const { terminal, prompt } = await teamService.requestReview(A.id, 'claude-code');
  reviewSession = terminal.sessionId;
  const record = teamStore.get(A.id);
  check('Y3 la pestaña del revisor: en la carpeta de la rama, de revisión, con su CLI y sin nombre propio',
    terminal.review === true && terminal.cwd === A.folder && terminal.agent === 'claude-code' && terminal.label === '' &&
      teamRegistry.opened.at(-1)?.review === true && prompt === reviewPrompt('feat/a', 'main'));
  check('Y4 queda anotada: qué CLI, qué conversación y en qué commits estaban la base y la rama',
    record.review?.agent === 'claude-code' && record.review.sessionId === reviewSession && record.review.baseCommit === before.base &&
      record.review.branchCommit === before.branch && record.reviewSessions.includes(reviewSession),
    JSON.stringify(record.review));

  teamRegistry.activity.set(terminal.terminalId, 'busy');
  tick();
  let row = (await teamService.rows(teamTab.terminalId)).find((candidate) => candidate.branch === 'feat/a');
  check('Y5 con el revisor trabajando, en curso', row?.review?.state === 'working' && row.review.verdict === null, JSON.stringify(row?.review));
  teamRegistry.activity.set(terminal.terminalId, 'idle');
  tick();
  row = (await teamService.rows(teamTab.terminalId)).find((candidate) => candidate.branch === 'feat/a');
  check('Y6 libre y sin respuesta, todavía nada', row?.review?.state === 'pending', JSON.stringify(row?.review));

  replies.set(reviewSession, [
    say('user', said(prompt)),
    say('assistant', said('Voy a revisar la rama.'), toolCall),
    say('user', toolResult),
    say('assistant', said('1. notes.txt:2 cambia una línea sin test.')),
    say('assistant', said('**Verdict: needs changes**')),
  ]);
  tick();
  row = (await teamService.rows(teamTab.terminalId)).find((candidate) => candidate.branch === 'feat/a');
  check('Y7 contestó: pide cambios, del commit de ahora',
    row?.review?.state === 'done' && row.review.verdict === 'changes' && row.review.stale === false && row.review.terminalId === terminal.terminalId,
    JSON.stringify(row?.review));

  // El autor sigue trabajando: la revisión pasa a ser de un commit anterior.
  await writeFile(path.join(A.folder, 'a.ts'), 'export const a = 2;\n');
  git(A.folder, 'commit', '-q', '-am', 'a: arreglo');
  tick();
  row = (await teamService.rows(teamTab.terminalId)).find((candidate) => candidate.branch === 'feat/a');
  check('Y8 la rama avanzó después del pedido: de un commit anterior', row?.review?.stale === true, JSON.stringify(row?.review));

  // "Mandar a la rama": la respuesta entera, como ficha, en la pestaña del autor (no la del revisor).
  const sent = await teamService.sendReview(A.id);
  check('Y9 mandar a la rama: a la pestaña del autor, sin abrir otra, con la respuesta entera aparte',
    sent.terminal.terminalId === A.tab.terminalId && sent.opened === false && sent.text === sendBackPrompt() &&
      JSON.stringify(sent.pasted) === JSON.stringify(['1. notes.txt:2 cambia una línea sin test.\n\n**Verdict: needs changes**']),
    JSON.stringify(sent));

  // Sin la pestaña del autor: su conversación más reciente, que no sea la del revisor.
  teamRegistry.tabs.splice(teamRegistry.tabs.indexOf(A.tab), 1);
  teamSessions.push(
    { agent: 'codex', sessionId: 'autor-1', cwd: A.folder, updatedAt: 5, sizeBytes: 1, archived: false },
    { agent: 'claude-code', sessionId: reviewSession, cwd: A.folder, updatedAt: 10, sizeBytes: 1, archived: false },
    // §13.17: una que sólo está en el respaldo cae también en la rama; su CLI no la tiene, y retomarla abriría un error.
    { agent: 'claude-code', sessionId: 'solo-en-el-respaldo', cwd: A.folder, updatedAt: 20, sizeBytes: 1, archived: false, storage: 'vault' },
  );
  const reopened = await teamService.sendReview(A.id);
  check('Y10 sin su pestaña, se reanuda la última conversación del autor, nunca la del revisor ni una que sólo está en el respaldo',
    reopened.opened === true && teamRegistry.opened.at(-1)?.resumeSessionId === 'autor-1' && teamRegistry.opened.at(-1)?.agent === 'codex',
    JSON.stringify(teamRegistry.opened.at(-1)));
  A.tab = reopened.terminal;
  teamSessions.splice(teamSessions.findIndex((session) => session.storage === 'vault'), 1);

  // Un revisor que pone el id él mismo (Codex): la conversación se encuentra en su pestaña.
  const codexReview = await teamService.requestReview(A.id, 'codex');
  check('Y11 un revisor sin sesión todavía queda anotado sin ella', teamStore.get(A.id).review?.sessionId === '' && codexReview.terminal.sessionId === '');
  codexReview.terminal.sessionId = 'cx-1';
  replies.set('cx-1', [say('user', said('review')), say('assistant', said('Mirando el diff...'))]);
  teamRegistry.activity.set(codexReview.terminal.terminalId, 'unknown');
  tick();
  row = (await teamService.rows(teamTab.terminalId)).find((candidate) => candidate.branch === 'feat/a');
  check('Y12 la descubre en su pestaña y la anota', teamStore.get(A.id).review?.sessionId === 'cx-1' && teamStore.get(A.id).reviewSessions.includes('cx-1'));
  check('Y13 una CLI que no dice si trabaja, sin veredicto y con la pestaña viva: todavía nada',
    row?.review?.state === 'pending' && row.review.agent === 'codex', JSON.stringify(row?.review));
  replies.set('cx-1', [say('user', said('review')), say('assistant', said('Todo bien.\n\nVerdict: ready to integrate.'))]);
  tick();
  row = (await teamService.rows(teamTab.terminalId)).find((candidate) => candidate.branch === 'feat/a');
  check('Y14 con su veredicto: lista para integrar', row?.review?.state === 'done' && row.review.verdict === 'ready', JSON.stringify(row?.review));

  // Una rama sin nada propio no se revisa, y una sin revisión no tiene qué mandar.
  const fresh = await teamService.create({ source: { kind: 'project', projectKey: 'equipo' }, branch: 'feat/c', base: 'main', mode: 'new', copyNotes: false });
  created['feat/c'] = { tab: fresh, id: teamStore.byPath(fresh.cwd).id, folder: fresh.cwd };
  const nothing = [await errorKey(() => teamService.requestReview(created['feat/c'].id, 'codex')), await errorKey(() => teamService.sendReview(created['feat/c'].id))];
  check('Y15 sin nada que revisar, no se abre nada; sin revisión, nada que mandar',
    nothing[0] === 'worktreeNothingToReview' && nothing[1] === 'worktreeNoReview' && !teamRegistry.opened.some((options) => options.review && options.cwd === fresh.cwd),
    nothing.join(' '));

  // Otro revisor que descubre su conversación, y se cierra antes de que nadie mire Cambios.
  const lateReview = await teamService.requestReview(A.id, 'codex');
  lateReview.terminal.sessionId = 'cx-2';
  await teamService.noteReviewSession(lateReview.terminal.terminalId);
  teamRegistry.tabs.splice(teamRegistry.tabs.indexOf(lateReview.terminal), 1);
  replies.set('cx-2', [say('user', said('review')), say('assistant', said('Nada que agregar.\n\nVerdict: ready to integrate'))]);
  tick();
  row = (await teamService.rows(teamTab.terminalId)).find((candidate) => candidate.branch === 'feat/a');
  check('Y16 la conversación se anota al descubrirla: con la pestaña ya cerrada, la revisión sigue',
    teamStore.get(A.id).review?.sessionId === 'cx-2' && teamStore.get(A.id).reviewSessions.includes('cx-2') &&
      row?.review?.state === 'done' && row.review.verdict === 'ready',
    JSON.stringify(row?.review));
}

// ---------------------------------------------------------------------------
// U. Ponerse al día
// ---------------------------------------------------------------------------

{
  const asked = await teamService.catchUp(A.id);
  check('U1 el pedido de traer la base, con los archivos que van a chocar, a la pestaña del autor',
    asked.text === catchUpPrompt('main', ['notes.txt'], 0) && asked.text.includes('git rebase main') && asked.terminal.terminalId === A.tab.terminalId &&
      asked.opened === false && asked.pasted.length === 0,
    asked.text);
  await writeFile(path.join(A.folder, 'sin-commit.txt'), 'x\n');
  const dirty = await teamService.catchUp(A.id);
  check('U2 con trabajo sin commit, pide primero commitearlo o guardarlo', dirty.text.includes('commit or stash what is not committed yet'));
  await rm(path.join(A.folder, 'sin-commit.txt'));
  check('U3 una rama al día no tiene nada que traer', (await errorKey(() => teamService.catchUp(created['feat/c'].id))) === 'worktreeUpToDate');
}

// ---------------------------------------------------------------------------
// F. Integrar: sólo `merge --ff-only`, en la carpeta de la base
// ---------------------------------------------------------------------------

{
  let plan = await teamService.planIntegrate(B.id);
  check('F1 con la base adelante no se puede: hay que ponerse al día',
    plan.blocker === 'behind' && plan.command === null && plan.behind === 1 && plan.baseFolder === path.resolve(team), JSON.stringify(plan));
  const mainBefore = tip(team, 'main');
  check('F2 integrar se niega y la base no se mueve',
    (await errorKey(() => teamService.integrate(B.id))) === 'worktreeBaseAdvanced' && tip(team, 'main') === mainBefore);

  // Lo que haría el agente de la rama: el rebase, en su terminal.
  git(B.folder, 'rebase', '-q', 'main');
  plan = await teamService.planIntegrate(B.id);
  check('F3 al día: el comando exacto, en la carpeta de la base, con lo que entra',
    plan.blocker === null && plan.command === 'git merge --ff-only feat/b' && plan.ahead === 1 && plan.behind === 0 &&
      plan.baseFolder === path.resolve(team) && plan.files.includes('notes.txt') && plan.files.includes('nuevo.txt') &&
      plan.tabs.some((tab) => tab.terminalId === teamTab.terminalId),
    JSON.stringify(plan));

  // La rama avanza con el diálogo abierto: lo que se integraría ya no es lo que el plan mostró.
  const seenTip = plan.branchCommit;
  await writeFile(path.join(B.folder, 'tarde.txt'), 'tarde\n');
  git(B.folder, 'add', 'tarde.txt');
  git(B.folder, 'commit', '-q', '-m', 'b: tarde');
  check('F14 la rama avanzó después del plan: integrar se niega y la base no se mueve',
    seenTip === tip(team, 'refs/heads/feat/b~1') && (await errorKey(() => teamService.integrate(B.id, seenTip))) === 'worktreeBranchMoved' &&
      tip(team, 'main') === mainBefore,
    String(seenTip));
  git(B.folder, 'reset', '-q', '--hard', 'HEAD~1');

  // Un cambio sin commit en la base, en un archivo que la rama toca: git se negaría.
  await writeFile(path.join(team, 'notes.txt'), 'cambio local\n');
  plan = await teamService.planIntegrate(B.id);
  check('F4 con un cambio local en un archivo que la rama toca, no se ofrece',
    plan.blocker === 'local-changes' && JSON.stringify(plan.localConflicts) === JSON.stringify(['notes.txt']), JSON.stringify(plan.localConflicts));
  check('F5 e integrar se niega sin tocar el cambio local',
    (await errorKey(() => teamService.integrate(B.id))) === 'worktreeLocalChanges' &&
      (await readFile(path.join(team, 'notes.txt'), 'utf8')) === 'cambio local\n' && tip(team, 'main') === mainBefore);
  git(team, 'checkout', '--', 'notes.txt');

  // Un cambio local en otro archivo no estorba, y queda como estaba.
  await writeFile(path.join(team, 'otro.txt'), 'mío\n');
  const outcome = await teamService.integrate(B.id);
  check('F6 integra: la base queda en la punta de la rama, sin commit nuevo',
    outcome.commits === 1 && outcome.base === 'main' && tip(team, 'main') === tip(team, 'feat/b') && tip(team, 'HEAD') === tip(team, 'feat/b') &&
      git(team, 'log', '--format=%P', '-1').trim().split(' ').length === 1,
    JSON.stringify(outcome));
  check('F7 el cambio local en otro archivo sigue ahí, y la principal tiene lo de la rama',
    (await readFile(path.join(team, 'otro.txt'), 'utf8')) === 'mío\n' && existsSync(path.join(team, 'nuevo.txt')) &&
      (await readFile(path.join(team, 'notes.txt'), 'utf8')).includes('linea 9 de b'));
  await rm(path.join(team, 'otro.txt'));
  tick();
  const rowB = (await teamService.rows(teamTab.terminalId)).find((row) => row.branch === 'feat/b');
  check('F8 integrada: sin nada adelante, y quitarla también borra la rama',
    rowB?.integrated === true && rowB.ahead === 0 && (await teamService.planRemove(B.id)).deletesBranch === true, JSON.stringify(rowB));
  check('F9 una rama integrada ya no tiene nada que integrar', (await teamService.planIntegrate(B.id)).blocker === 'nothing');

  // Una etiqueta con el nombre de la rama: el nombre solo nombraría la etiqueta.
  const tagged = await teamService.create({ source: { kind: 'project', projectKey: 'equipo' }, branch: 'feat/d', base: 'main', mode: 'new', copyNotes: false });
  await writeFile(path.join(tagged.cwd, 'd.txt'), 'd\n');
  git(tagged.cwd, 'add', 'd.txt');
  git(tagged.cwd, 'commit', '-q', '-m', 'd');
  git(team, 'tag', 'feat/d', 'main~1');
  const taggedId = teamStore.byPath(tagged.cwd).id;
  // Si el estado de la rama no se lee (la rama leída como `heads/feat/d`), el plan falla: se reporta y se sigue.
  const taggedPlan = await teamService.planIntegrate(taggedId).catch((error) => ({ command: null, failed: error?.text?.key ?? String(error) }));
  check('F10 con una etiqueta del mismo nombre, el comando nombra la rama entera',
    taggedPlan.command === 'git merge --ff-only refs/heads/feat/d', String(taggedPlan.command ?? taggedPlan.failed));
  await teamService.integrate(taggedId).catch(() => undefined);
  check('F11 e integra la rama, no la etiqueta',
    tip(team, 'main') === tip(team, 'refs/heads/feat/d') && tip(team, 'main') !== tip(team, 'refs/tags/feat/d'));

  // Una base que no está sacada en ninguna carpeta: no hay dónde integrar.
  git(team, 'branch', 'otra-base');
  const orphan = await teamService.create({ source: { kind: 'project', projectKey: 'equipo' }, branch: 'feat/e', base: 'otra-base', mode: 'new', copyNotes: false });
  await writeFile(path.join(orphan.cwd, 'e.txt'), 'e\n');
  git(orphan.cwd, 'add', 'e.txt');
  git(orphan.cwd, 'commit', '-q', '-m', 'e');
  const orphanId = teamStore.byPath(orphan.cwd).id;
  plan = await teamService.planIntegrate(orphanId);
  check('F12 una base que no está en ninguna carpeta lo dice', plan.blocker === 'no-base-folder' && plan.baseFolder === null && plan.command === null, JSON.stringify(plan));
  check('F13 e integrar se niega', (await errorKey(() => teamService.integrate(orphanId))) === 'worktreeBaseNotOpen');

  // Una rama que se llama como otra referencia de git, con un stash guardado: `stash` solo nombraría el stash.
  const stashed = await teamService.create({ source: { kind: 'project', projectKey: 'equipo' }, branch: 'stash', base: 'main', mode: 'new', copyNotes: false });
  await writeFile(path.join(stashed.cwd, 's.txt'), 's\n');
  git(stashed.cwd, 'add', 's.txt');
  git(stashed.cwd, 'commit', '-q', '-m', 's');
  await writeFile(path.join(team, 'guardado.txt'), 'g\n');
  git(team, 'add', 'guardado.txt');
  git(team, 'stash', 'push', '-q', '-m', 'guardado');
  const stashedId = teamStore.byPath(stashed.cwd).id;
  const stashedPlan = await teamService.planIntegrate(stashedId);
  check('F15 una rama llamada como otra referencia (stash): el comando nombra la rama entera',
    stashedPlan.command === 'git merge --ff-only refs/heads/stash', String(stashedPlan.command));
  await teamService.integrate(stashedId, stashedPlan.branchCommit ?? undefined).catch(() => undefined);
  check('F16 e integra la rama, no el stash',
    tip(team, 'main') === tip(team, 'refs/heads/stash') && tip(team, 'main') !== tip(team, 'refs/stash') && !existsSync(path.join(team, 'guardado.txt')));
  git(team, 'stash', 'drop', '-q');
}

// ---------------------------------------------------------------------------
// UP. Una rama que alguien subió a la remota de la base, con la base de esta
//     PC atrás (09-12-2026): la fila y el plan lo dicen, sin conectarse
// ---------------------------------------------------------------------------

{
  const remote = path.join(root, 'remoto.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const up = await makeRepo('subida');
  git(up, 'remote', 'add', 'origin', remote);
  git(up, 'push', '-q', '-u', 'origin', 'main');
  const upStore = new WorktreeStore(path.join(root, 'appdata', 'worktrees-subida.json'));
  await upStore.load();
  const upRegistry = fakeTeamRegistry();
  const upService = new WorktreeService({
    store: upStore,
    registry: upRegistry,
    projectCwd: (key) => (key === 'subida' ? up : null),
    findSession: () => null,
    now: () => clock,
  });
  const upTab = await upRegistry.open({ cwd: up });
  const opened = await upService.create({ source: { kind: 'project', projectKey: 'subida' }, branch: 'fase3', base: 'main', mode: 'new', copyNotes: false });
  const upId = upStore.byPath(opened.cwd).id;
  const folder = opened.cwd;
  await writeFile(path.join(folder, 'README.md'), '# prueba\nla fase 3\n');
  await writeFile(path.join(folder, 'fase3.txt'), 'uno\n');
  git(folder, 'add', 'README.md', 'fase3.txt');
  git(folder, 'commit', '-q', '-m', 'fase3: uno');
  const rowsNow = () => upService.rows(upTab.terminalId);
  const fase3 = (rows) => rows.find((entry) => entry.branch === 'fase3');

  tick();
  let row = fase3(await rowsNow());
  check('UP1 sin subir: commits adelante, y nada más',
    row?.ahead === 1 && row.published === null && JSON.stringify(ui.rowStatusParts(row)) === JSON.stringify(['1 commit adelante']), JSON.stringify(row));

  // Subida a otra rama de la remota: la que sigue la base no la tiene.
  git(folder, 'push', '-q', 'origin', 'fase3');
  tick();
  row = fase3(await rowsNow());
  check('UP2 subida a otra rama de la remota, no a la que sigue la base: no lo dice', row?.ahead === 1 && row.published === null, JSON.stringify(row));

  // Lo que hizo un agente el 09-12-2026: la rama, directo al main de la remota. El main de esta PC no se mueve.
  const mainBefore = tip(up, 'main');
  git(folder, 'push', '-q', 'origin', 'fase3:main');
  // Sin `tick()`: ninguna rama local se movió, pero la remota de la base sí.
  const afterPush = await rowsNow();
  row = fase3(afterPush);
  check('UP3 subida a la remota de la base: la fila lo dice en la lectura siguiente, sin esperar, y sigue ofreciendo integrar',
    row?.ahead === 1 && row.integrated === false && row.published === 'origin/main' && tip(up, 'main') === mainBefore &&
      JSON.stringify(ui.rowStatusParts(row)) === JSON.stringify(['1 commit adelante', 'ya en origin/main']) && ui.rowActions(row).integrate,
    JSON.stringify(row));
  check('UP3b la principal no se compara con nada, tampoco con su remota', afterPush.find((entry) => entry.isMain)?.published === null);

  let plan = await upService.planIntegrate(upId);
  check('UP4 el plan dice que sólo pone al día main, con el comando de siempre',
    plan.published === 'origin/main' && plan.blocker === null && plan.command === 'git merge --ff-only fase3' && plan.ahead === 1 &&
      ui.integrateIntroText(plan) === 'origin/main ya tiene este commit: integrar solo pone al día tu main, sin crear commits ni subir nada.',
    JSON.stringify(plan));

  // Como en la principal del usuario: sin commit, lo mismo que la rama ya trae en un archivo que cambia.
  await writeFile(path.join(up, 'README.md'), '# prueba\nla fase 3\n');
  plan = await upService.planIntegrate(upId);
  check('UP5 con un cambio local que estorba, el plan dice las dos cosas: que ya está subida y qué lo impide',
    plan.published === 'origin/main' && plan.blocker === 'local-changes' &&
      ui.integrateIntroText(plan)?.startsWith('origin/main ya tiene este commit') === true && ui.integrateBlockerText(plan)?.includes('README.md') === true,
    JSON.stringify(plan));
  git(up, 'checkout', '--', 'README.md');

  // Un commit más en la rama, sin subir: la remota ya no tiene todo.
  await writeFile(path.join(folder, 'fase3.txt'), 'uno\ndos\n');
  git(folder, 'commit', '-q', '-am', 'fase3: dos');
  row = fase3(await rowsNow());
  check('UP6 con un commit que no se subió, ya no lo dice', row?.ahead === 2 && row.published === null, JSON.stringify(row));
  git(folder, 'reset', '-q', '--hard', 'HEAD~1');

  // Integrar es lo que faltaba: main queda donde ya estaba la remota, y la fila sólo ofrece quitar.
  const outcome = await upService.integrate(upId);
  tick();
  row = fase3(await rowsNow());
  const actions = row === undefined ? null : ui.rowActions(row);
  check('UP7 integrada: main queda en la punta de la remota, y la fila dice sólo eso, sin integrar ni ver cambios',
    outcome.commits === 1 && tip(up, 'main') === tip(up, 'refs/remotes/origin/main') && row?.integrated === true && row.ahead === 0 &&
      row.published === null && JSON.stringify(ui.rowStatusParts(row)) === JSON.stringify([]) && ui.rowIntegrated(row)?.text === 'Integrada en main' &&
      actions !== null && !actions.integrate && !actions.viewChanges && !actions.review,
    JSON.stringify(row));

  // Una base que sigue otra rama local, no una remota: no cuenta, aunque esa rama tenga los commits.
  const other = await upService.create({ source: { kind: 'project', projectKey: 'subida' }, branch: 'fase4', base: 'main', mode: 'new', copyNotes: false });
  await writeFile(path.join(other.cwd, 'fase4.txt'), 'cuatro\n');
  git(other.cwd, 'add', 'fase4.txt');
  git(other.cwd, 'commit', '-q', '-m', 'fase4');
  git(up, 'branch', 'espejo', 'fase4');
  git(up, 'branch', '-q', '--set-upstream-to=espejo', 'main');
  tick();
  const fase4 = (await rowsNow()).find((entry) => entry.branch === 'fase4');
  check('UP8 una base que sigue otra rama local no cuenta como subida', fase4?.ahead === 1 && fase4.published === null, JSON.stringify(fase4));

  tick();
  check('UP9 sin remota, ninguna fila lo dice', (await teamService.rows(teamTab.terminalId)).every((entry) => entry.published === null));

  const oldRow = shared.parseWorktreeRow({ path: 'D:\\x', branch: 'b', id: 'w', base: 'main', isCurrent: false, isMain: false, changes: 0, ahead: 1, integrated: false });
  const newRow = shared.parseWorktreeRow({ ...oldRow, published: 'origin/main' });
  const oldPlan = shared.parseWorktreeIntegratePlan({
    id: 'w', branch: 'b', base: 'main', baseFolder: 'D:\\x', command: 'git merge --ff-only b', ahead: 1, behind: 0, files: [], fileCount: 0,
    review: null, tabs: [], localConflicts: [], branchUncommitted: 0, blocker: null,
  });
  check('UP10 una fila y un plan de un servidor anterior no lo traen, y dicen lo de siempre',
    oldRow?.published === null && newRow?.published === 'origin/main' && oldPlan?.published === null &&
      JSON.stringify(ui.rowStatusParts(oldRow)) === JSON.stringify(['1 commit adelante']) &&
      ui.integrateIntroText(oldPlan) === 'Entra 1 commit en main, sin crear ninguno: main avanza hasta la punta de la rama.' &&
      ui.integrateIntroText({ ...oldPlan, blocker: 'behind' }) === null,
    JSON.stringify([oldRow?.published, oldPlan?.published]));
}

// ---------------------------------------------------------------------------
// CR. Una rama con copia en el servidor (26-12-2026). `git branch -d` no mira
//     la base: compara la rama con la que sigue (su copia, `origin/feat/x`), o
//     con lo que esté sacado en la principal. Con la copia vieja (se puso al
//     día con un rebase después de subirla) se niega aunque la base ya tenga
//     todo: al quitarla, la rama se quedaba sin decir por qué, y "Borrar la
//     rama" daba el error de git
// ---------------------------------------------------------------------------

{
  const remote = path.join(root, 'copia.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const copia = await makeRepo('copia');
  git(copia, 'remote', 'add', 'origin', remote);
  git(copia, 'push', '-q', '-u', 'origin', 'main');
  const crStore = new WorktreeStore(path.join(root, 'appdata', 'worktrees-copia.json'));
  await crStore.load();
  const crRegistry = fakeTeamRegistry();
  const crService = new WorktreeService({
    store: crStore,
    registry: crRegistry,
    projectCwd: (key) => (key === 'copia' ? copia : null),
    findSession: () => null,
    now: () => clock,
  });
  const crTab = await crRegistry.open({ cwd: copia });
  const closeCr = (terminalId) => void crRegistry.tabs.splice(crRegistry.tabs.findIndex((tab) => tab.terminalId === terminalId), 1);
  const commitFile = (cwd, file) => {
    writeFileSync(path.join(cwd, file), `${file}\n`);
    git(cwd, 'add', file);
    git(cwd, 'commit', '-q', '-m', file);
  };
  const branchOf = async (branch) => {
    const tab = await crService.create({ source: { kind: 'project', projectKey: 'copia' }, branch, base: 'main', mode: 'new', copyNotes: false });
    return { tab, cwd: tab.cwd, id: crStore.byPath(tab.cwd).id };
  };
  /** Como la rama del usuario: subida, después puesta al día con un rebase, y con un commit más sin subir. */
  const staleBranch = async (branch) => {
    const made = await branchOf(branch);
    const slug = branch.replace('/', '-');
    commitFile(made.cwd, `${slug}-1.txt`);
    git(made.cwd, 'push', '-q', '-u', 'origin', branch);
    commitFile(copia, `${slug}-main.txt`);
    git(made.cwd, 'rebase', '-q', 'main');
    commitFile(made.cwd, `${slug}-2.txt`);
    return made;
  };
  const integrate = (branch) => git(copia, 'merge', '-q', '--ff-only', branch);
  const local = (branch) => git(copia, 'branch', '--list', branch).trim().length > 0;
  const onServer = (branch) => git(remote, 'branch', '--list', branch).trim().length > 0;
  /** El control de cada caso: qué hace git con `-d` en ese estado. Negarse no cambia nada. */
  const gitRefuses = (branch) => {
    try {
      execFileSync('git', ['branch', '-d', branch], { cwd: copia, encoding: 'utf8', windowsHide: true, stdio: 'pipe' });
      return false;
    } catch {
      return local(branch);
    }
  };

  // Al quitarla: el caso del usuario.
  const vieja = await staleBranch('feat/vieja');
  integrate('feat/vieja');
  const viejaTip = tip(copia, 'feat/vieja');
  const viejaPlan = await crService.planRemove(vieja.id);
  check('CR1 con la copia vieja, git se niega con -d aunque main la tenga entera; el plan muestra el comando que sí la borra',
    gitRefuses('feat/vieja') && viejaPlan.deletesBranch === true && viejaPlan.commands.at(-1) === 'git branch -D feat/vieja',
    viejaPlan.commands.join(' | '));
  const viejaOut = await crService.remove(vieja.id, false, closeCr);
  check('CR2 al quitarla se borra, su copia no se toca, y queda anotado dónde estaba',
    viejaOut.branchDeleted === true && viejaOut.branchKept === null && !local('feat/vieja') && onServer('feat/vieja') &&
      crStore.get(vieja.id)?.endCommit === viejaTip,
    JSON.stringify(viejaOut));

  // Quitada sin integrar, se queda guardada; integrada después, "Borrar la rama".
  const guardada = await staleBranch('feat/guardada');
  const guardadaOut = await crService.remove(guardada.id, false, closeCr);
  integrate('feat/guardada');
  const guardadaPlan = await crService.planDeleteBranch(guardada.id);
  check('CR3 una guardada con la copia vieja: sin nada que lo frene, y con el comando que sí la borra',
    guardadaOut.branchDeleted === false && gitRefuses('feat/guardada') &&
      guardadaPlan.blocker === null && guardadaPlan.command === 'git branch -D feat/guardada',
    JSON.stringify(guardadaPlan));
  const guardadaDone = await crService.deleteKeptBranch(guardada.id).catch((error) => error);
  check('CR3 y se borra, sin tocar su copia', guardadaDone.branch === 'feat/guardada' && !local('feat/guardada') && onServer('feat/guardada'), String(guardadaDone));

  // Donde git ya la borraba, el comando es el de siempre: su control es una red más.
  const alDia = await branchOf('feat/al-dia');
  commitFile(alDia.cwd, 'al-dia.txt');
  git(alDia.cwd, 'push', '-q', '-u', 'origin', 'feat/al-dia');
  integrate('feat/al-dia');
  const alDiaPlan = await crService.planRemove(alDia.id);
  const alDiaOut = await crService.remove(alDia.id, false, closeCr);
  check('CR4 con la copia al día, `git branch -d` como siempre',
    alDiaPlan.commands.at(-1) === 'git branch -d feat/al-dia' && alDiaOut.branchDeleted === true && !local('feat/al-dia'), alDiaPlan.commands.join(' | '));

  // Sin copia, git compara con lo que esté sacado en la principal, que puede no ser la base.
  const fuera = await branchOf('feat/fuera');
  commitFile(fuera.cwd, 'fuera.txt');
  git(copia, 'checkout', '-q', '-b', 'trabajo');
  git(copia, 'branch', '-q', '-f', 'main', 'feat/fuera');
  const fueraPlan = await crService.planRemove(fuera.id);
  const fueraRefused = gitRefuses('feat/fuera');
  const fueraOut = await crService.remove(fuera.id, false, closeCr);
  check('CR5 con otra rama sacada en la principal, git también se niega con -d, y también se borra',
    fueraRefused && fueraPlan.commands.at(-1) === 'git branch -D feat/fuera' && fueraOut.branchDeleted === true && !local('feat/fuera'),
    fueraPlan.commands.join(' | '));
  git(copia, 'checkout', '-q', 'main');
  git(copia, 'branch', '-q', '-D', 'trabajo');

  // La copia que ya no está (se borró en el servidor, y esta PC lo sabe): git vuelve a comparar con la principal.
  const podada = await staleBranch('feat/podada');
  integrate('feat/podada');
  git(copia, 'push', '-q', 'origin', '--delete', 'feat/podada');
  const podadaPlan = await crService.planRemove(podada.id);
  check('CR6 sin la copia, aunque la rama la siga: `-d`, y no se habla de ninguna copia',
    git(copia, 'config', '--get', 'branch.feat/podada.merge').trim() === 'refs/heads/feat/podada' &&
      podadaPlan.commands.at(-1) === 'git branch -d feat/podada' && podadaPlan.remoteCopy === null,
    JSON.stringify(podadaPlan));
  await crService.remove(podada.id, false, closeCr);

  // Lo que `-D` podría perder: el agente commiteó con el plan ya confirmado.
  const carrera = await staleBranch('feat/carrera');
  integrate('feat/carrera');
  const carreraOut = await crService.remove(carrera.id, false, (terminalId) => {
    commitFile(carrera.cwd, 'tarde.txt');
    closeCr(terminalId);
  });
  check('CR7 un commit que entró después del plan no se pierde: la rama se queda, y el resultado dice por qué',
    !existsSync(carrera.cwd) && carreraOut.branchDeleted === false && carreraOut.branchKept?.key === 'worktreeBranchNotIntegrated' &&
      git(copia, 'log', '-1', '--format=%s', 'feat/carrera').trim() === 'tarde.txt',
    JSON.stringify(carreraOut));
  // Lo mismo antes de confirmar: el plan que rehace el servidor ya dice que se queda, y el que vio el usuario no.
  const antes = await staleBranch('feat/antes');
  integrate('feat/antes');
  const antesPlan = await crService.planRemove(antes.id);
  commitFile(antes.cwd, 'antes-tarde.txt');
  const antesOut = await crService.remove(antes.id, false, closeCr);
  check('CR7b uno que entró con el diálogo abierto tampoco se pierde, y el diálogo también dice por qué se quedó',
    antesPlan.deletesBranch === true && antesOut.branchDeleted === false && local('feat/antes') &&
      ui.removedAsPlanned(antesPlan, antesOut, 0) === false && ui.keptBranchReason(antesPlan, antesOut)?.key === 'worktreeBranchNotIntegrated',
    JSON.stringify(antesOut));
  check('CR7b si el plan ya decía que se quedaba, no hay nada que explicar',
    ui.keptBranchReason({ ...antesPlan, deletesBranch: false }, antesOut) === null && ui.keptBranchReason(viejaPlan, viejaOut) === null);
  check('CR7 y sigue en Cambios, entre las guardadas, con lo que falta integrar',
    (await crService.keptBranches(crTab.terminalId)).some((kept) => kept.branch === 'feat/carrera' && kept.ahead === 1));
  const forced = await wtGit.deleteBranch(copia, 'feat/carrera', 'main');
  const noBase = await wtGit.deleteBranch(copia, 'feat/carrera', 'no-existe');
  check('CR8 borrar mira la base ahí mismo: con commits que no tiene, o sin base que mirar, no se corre nada',
    forced.deleted === false && forced.detail === null && noBase.deleted === false && noBase.detail === null && local('feat/carrera'),
    JSON.stringify([forced, noBase]));

  // Otra cosa que no deja borrarla: lo que dice git llega al diálogo.
  const sacada = await branchOf('feat/sacada');
  commitFile(sacada.cwd, 'sacada.txt');
  integrate('feat/sacada');
  const elsewhere = path.join(root, 'copia-otra-carpeta');
  const sacadaOut = await crService.remove(sacada.id, false, (terminalId) => {
    git(copia, 'worktree', 'add', '-q', '-f', elsewhere, 'feat/sacada');
    closeCr(terminalId);
  });
  check('CR9 si git se niega por otra cosa (sacada en otra carpeta), el resultado trae lo que dijo git',
    sacadaOut.branchDeleted === false && local('feat/sacada') && sacadaOut.branchKept?.key === 'worktreeGitFailed' &&
      String(sacadaOut.branchKept.params?.detail).includes('feat/sacada'),
    JSON.stringify(sacadaOut));
  git(copia, 'worktree', 'remove', elsewhere);

  // La copia: por el nombre, y nunca por lo que la rama sigue.
  check('CR10 el plan dice que tiene una copia, y que main todavía no se subió',
    JSON.stringify(viejaPlan.remoteCopy) === JSON.stringify({ name: 'origin/feat/vieja', host: 'origin', base: 'main', basePushed: false }) &&
      JSON.stringify(guardadaPlan.remoteCopy) === JSON.stringify({ name: 'origin/feat/guardada', host: 'origin', base: 'main', basePushed: false }),
    JSON.stringify([viejaPlan.remoteCopy, guardadaPlan.remoteCopy]));
  const sigue = await branchOf('feat/sigue');
  commitFile(sigue.cwd, 'sigue.txt');
  git(copia, 'branch', '-q', '--set-upstream-to=origin/main', 'feat/sigue');
  integrate('feat/sigue');
  // La copia de otra rama cuyo nombre termina igual.
  git(copia, 'push', '-q', 'origin', 'main:refs/heads/otra/feat/sigue');
  const siguePlan = await crService.planRemove(sigue.id);
  check('CR11 una rama que sigue a origin/main no tiene a origin/main por copia, y la de otra con el mismo final tampoco cuenta',
    git(copia, 'for-each-ref', '--format=%(refname)', 'refs/remotes').includes('refs/remotes/origin/otra/feat/sigue') &&
      siguePlan.deletesBranch === true && siguePlan.remoteCopy === null,
    JSON.stringify(siguePlan.remoteCopy));
  await crService.remove(sigue.id, false, closeCr);
  const sinUnir = await staleBranch('feat/sin-unir');
  check('CR11 una que se queda (sin integrar) tampoco habla de su copia', (await crService.planRemove(sinUnir.id)).remoteCopy === null);

  // Subida sin `-u`: la rama no sigue a nadie, y su copia está igual.
  const subida = await branchOf('feat/subida');
  commitFile(subida.cwd, 'subida.txt');
  git(subida.cwd, 'push', '-q', 'origin', 'feat/subida');
  integrate('feat/subida');
  git(copia, 'push', '-q', 'origin', 'main');
  const secret = 'ghp_secreto';
  git(copia, 'remote', 'set-url', 'origin', `https://persona:${secret}@github.com/alguien/algo.git`);
  const subidaPlan = await crService.planRemove(subida.id);
  check('CR12 subida sin -u también cuenta; con main ya subido lo dice, y del servidor sólo viaja el nombre, nunca su dirección ni la clave que trae',
    JSON.stringify(subidaPlan.remoteCopy) === JSON.stringify({ name: 'origin/feat/subida', host: 'GitHub', base: 'main', basePushed: true }) &&
      !JSON.stringify(subidaPlan).includes(secret) && !JSON.stringify(subidaPlan).includes('github.com'),
    JSON.stringify(subidaPlan.remoteCopy));
  const hosts = [
    ['https://github.com/a/b.git', 'GitHub'],
    ['git@github.com:a/b.git', 'GitHub'],
    ['git@github.com-trabajo:a/b.git', 'GitHub'],
    ['ssh://git@ssh.github.com:443/a/b.git', 'GitHub'],
    ['https://token:x-oauth@gitlab.empresa.com/a/b.git', 'GitLab'],
    ['git@bitbucket.org:a/b.git', 'Bitbucket'],
    ['https://empresa@dev.azure.com/empresa/p/_git/r', 'Azure DevOps'],
    ['https://empresa.visualstudio.com/p/_git/r', 'Azure DevOps'],
    ['https://git.empresa.com/github/b.git', null],
    ['https://persona:github@git.empresa.com/a/b.git', null],
    ['D:\\github\\repo.git', null],
    ['D:/github/repo.git', null],
    ['/srv/github/repo.git', null],
    ['', null],
  ];
  const wrongHosts = hosts.filter(([url, expected]) => wtGit.remoteHost(url) !== expected);
  check('CR13 el sitio se reconoce por el servidor de la dirección, no por la ruta, el usuario ni la clave', wrongHosts.length === 0, JSON.stringify(wrongHosts));

  // El pedido para el agente: qué dice y en qué pestaña queda.
  await crService.remove(subida.id, false, closeCr);
  const subidaTip = crStore.get(subida.id)?.endCommit ?? '?';
  const asked = await crService.remoteCopyRequest(subida.id, crTab.terminalId);
  check('CR14 el pedido nombra la rama, su copia y el sitio, y antes de borrarla manda a mirar que la base subida tenga su último commit',
    asked.text.includes('`git push origin --delete feat/subida`') && asked.text.includes('on GitHub (`origin/feat/subida`)') &&
      asked.text.includes('`git fetch origin`') && asked.text.includes('`origin/main`') && asked.text.includes(subidaTip.slice(0, 10)) &&
      asked.text.indexOf('git fetch origin') < asked.text.indexOf('--delete') && asked.text.includes("If it doesn't, don't delete anything and tell me") &&
      asked.text.includes("If something is missing, don't delete it and tell me") && !asked.text.includes(secret),
    asked.text);
  check('CR15 queda en la pestaña que se mira, sin abrir otra', asked.terminal.terminalId === crTab.terminalId && asked.opened === false);
  const inBranch = sinUnir.tab.terminalId;
  check('CR15 también si es la de otra rama del mismo proyecto', (await crService.remoteCopyRequest(subida.id, inBranch)).terminal.terminalId === inBranch);
  const newer = await crRegistry.open({ cwd: copia });
  const reviewer = await crRegistry.open({ cwd: copia, review: true });
  const consola = await crRegistry.open({ cwd: copia, kind: 'shell' });
  const foreign = await crRegistry.open({ cwd: team });
  const fallbacks = [];
  for (const viewed of [reviewer.terminalId, consola.terminalId, foreign.terminalId, 'ya-cerrada', null]) {
    fallbacks.push((await crService.remoteCopyRequest(subida.id, viewed)).terminal.terminalId);
  }
  check('CR16 si la que se mira es de una revisión, una consola, de otro proyecto o ya no está: la más nueva de la carpeta principal',
    fallbacks.every((terminalId) => terminalId === newer.terminalId), fallbacks.join(' '));
  for (const tab of [newer, reviewer, consola, crTab]) closeCr(tab.terminalId);
  const openedBefore = crRegistry.opened.length;
  const freshTarget = await crService.remoteCopyRequest(subida.id, null);
  check('CR16 y sin ninguna ahí, se abre una en la carpeta principal',
    freshTarget.opened === true && crRegistry.opened.length === openedBefore + 1 && freshTarget.terminal.cwd === copia, JSON.stringify(freshTarget.terminal));

  // Lo que ya no corresponde pedir.
  git(copia, 'branch', '-q', 'feat/subida', 'main');
  const stillHere = await errorKey(() => crService.remoteCopyRequest(subida.id, null));
  git(copia, 'branch', '-q', '-D', 'feat/subida');
  git(copia, 'update-ref', '-d', 'refs/remotes/origin/feat/subida');
  check('CR17 con la rama otra vez en esta PC, o sin copia que borrar, no se pide nada',
    stillHere === 'worktreeBranchExists' && (await errorKey(() => crService.remoteCopyRequest(subida.id, null))) === 'worktreeBranchMissing' &&
      (await errorKey(() => crService.remoteCopyRequest(sinUnir.id, null))) === 'worktreeUnknown',
    stillHere);

  // Lo que viaja, y lo que dicen los diálogos.
  const travelled = shared.parseWorktreeRemovePlan(JSON.parse(JSON.stringify(viejaPlan)));
  const badCopy = (remoteCopy) => shared.parseWorktreeRemovePlan({ ...viejaPlan, remoteCopy })?.remoteCopy;
  check('CR18 la copia viaja en los dos planes; de un servidor anterior o mal formada, ninguna, y el plan vale igual',
    travelled?.remoteCopy?.name === 'origin/feat/vieja' && travelled.remoteCopy.basePushed === false &&
      shared.parseWorktreeDeleteBranchPlan(JSON.parse(JSON.stringify(guardadaPlan)))?.remoteCopy?.name === 'origin/feat/guardada' &&
      badCopy(undefined) === null && badCopy({ name: '', host: 'GitHub', base: 'main' }) === null && badCopy({ name: 'origin/x', host: 'GitHub' }) === null &&
      badCopy({ name: 'origin/x', host: 'GitHub', base: 'main', basePushed: 'sí' })?.basePushed === null &&
      shared.parseWorktreeDeleteBranchPlan({ ...guardadaPlan, remoteCopy: undefined })?.remoteCopy === null,
    JSON.stringify(travelled?.remoteCopy));
  check('CR18 por qué se quedó la rama viaja; de un servidor anterior, nada',
    shared.parseWorktreeRemoveOutcome(JSON.parse(JSON.stringify(carreraOut)))?.branchKept?.key === 'worktreeBranchNotIntegrated' &&
      shared.parseWorktreeRemoveOutcome({ branchDeleted: false, returned: 0, discarded: 0 })?.branchKept === null);
  check('CR19 el pedido se nombra por el id y la pestaña que se mira, que puede faltar; sin ruta ni nombre de rama',
    JSON.stringify(shared.parseClientMessage(JSON.stringify({ type: 'worktree.askRemoteCopy', requestId: 'r', worktreeId: 'w', terminalId: 't', branch: 'main' }))) ===
      JSON.stringify({ type: 'worktree.askRemoteCopy', requestId: 'r', worktreeId: 'w', terminalId: 't' }) &&
      JSON.stringify(shared.parseClientMessage(JSON.stringify({ type: 'worktree.askRemoteCopy', requestId: 'r', worktreeId: 'w' }))) ===
        JSON.stringify({ type: 'worktree.askRemoteCopy', requestId: 'r', worktreeId: 'w' }) &&
      shared.parseClientMessage(JSON.stringify({ type: 'worktree.askRemoteCopy', requestId: 'r' })) === null);
  const sources = await Promise.all(
    ['../../web/src/useWorktrees.ts', '../../web/src/WorktreeRemoveDialog.tsx', '../../web/src/WorktreeDeleteBranchDialog.tsx', '../src/terminal-socket.ts'].map((file) =>
      readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), file), 'utf8'),
    ),
  );
  const [hookSource, removeDialog, deleteDialog, socketSource] = sources;
  const removedCase = hookSource.match(/case 'worktree\.removed':[\s\S]*?\r?\n {12}break;/g)?.join('\n') ?? '';
  const deletedCase = hookSource.match(/case 'worktree\.branchDeleted':[\s\S]*?\r?\n {12}break;/g)?.join('\n') ?? '';
  check('CR20 el pedido sale con la casilla marcada y sólo si la rama se borró; sin marcar, no sale ninguno',
    /if \(wanted && message\.outcome\.branchDeleted\) askRemoteCopy\(message\.worktreeId\);/.test(removedCase) &&
      /if \(wanted\) askRemoteCopy\(message\.worktreeId\);/.test(deletedCase) &&
      (hookSource.match(/type: 'worktree\.askRemoteCopy'/g) ?? []).length === 1 && (hookSource.match(/askRemoteCopy: false/g) ?? []).length === 2,
    `${removedCase.length} ${deletedCase.length}`);
  check('CR20 la casilla está en los dos diálogos, y si la rama se quedó, el de quitar dice por qué',
    removeDialog.includes('<WorktreeRemoteCopyCheck') && deleteDialog.includes('<WorktreeRemoteCopyCheck') &&
      removeDialog.includes('serverTextMessage(state.outcome.branchKept)') &&
      hookSource.includes("state: { phase: 'done', outcome: { ...message.outcome, branchKept: keptBranchReason(plan, message.outcome) } }"));
  const askCase = socketSource.match(/case 'worktree\.askRemoteCopy': \{[\s\S]*?\r?\n {8}\}\r?\n/)?.[0] ?? '';
  check('CR21 el socket: el pedido queda en el cuadro, sin mandarse',
    askCase.includes('worktrees.remoteCopyRequest(worktreeId, message.terminalId ?? null)') && askCase.includes("type: 'composer.prefill'") &&
      askCase.includes("reason: 'requested'") && !/write\(|submit|deliver/i.test(askCase),
    `${askCase.length} caracteres`);
}

// ---------------------------------------------------------------------------
// La fila de una rama integrada lo dice en verde y nombrando la base
// (12-12-2026): "integrada" en gris, con Quitar como único botón, no decía si
// el trabajo ya estaba a salvo.
// ---------------------------------------------------------------------------
{
  const fields = { path: 'D:\\x', branch: 'b', id: 'w', base: 'main', isCurrent: false, isMain: false, changes: 0, ahead: 0, integrated: true };
  const parse = (extra) => shared.parseWorktreeRow({ ...fields, ...extra });
  const clean = parse({});
  check('IN1 integrada y sin nada sin commit: "Integrada en main", que quitarla no pierde commits, y no "sin cambios"',
    clean !== null && JSON.stringify(ui.rowStatusParts(clean)) === JSON.stringify([]) &&
      JSON.stringify(ui.rowIntegrated(clean)) === JSON.stringify({ text: 'Integrada en main', safe: 'Quitarla no pierde ningún commit: ya están en main.' }),
    JSON.stringify(clean === null ? null : [ui.rowStatusParts(clean), ui.rowIntegrated(clean)]));
  const dirty = parse({ changes: 1 });
  check('IN2 integrada con un archivo sin commit: lo dice, y no promete que quitarla no pierde nada',
    dirty !== null && JSON.stringify(ui.rowStatusParts(dirty)) === JSON.stringify(['1 sin commit']) &&
      ui.rowIntegrated(dirty)?.text === 'Integrada en main' && ui.rowIntegrated(dirty)?.safe === null,
    JSON.stringify(dirty === null ? null : [ui.rowStatusParts(dirty), ui.rowIntegrated(dirty)]));
  const unread = parse({ changes: null });
  check('IN3 sin poder leer lo que tiene sin commit, tampoco lo promete',
    unread !== null && unread.changes === null && ui.rowIntegrated(unread)?.text === 'Integrada en main' && ui.rowIntegrated(unread)?.safe === null,
    JSON.stringify(unread));
  const foreign = parse({ id: null });
  check('IN4 una que no se quita desde la fila (de otra herramienta o de otra PC): integrada, sin hablar de quitarla',
    foreign !== null && foreign.id === null && ui.rowIntegrated(foreign)?.text === 'Integrada en main' && ui.rowIntegrated(foreign)?.safe === null,
    JSON.stringify(foreign));
  const unused = parse({ integrated: false });
  const ahead = parse({ integrated: false, ahead: 2 });
  check('IN5 sin commits propios o con commits sin integrar no dice integrada: "sin cambios" y "2 commits adelante", como siempre',
    unused !== null && ahead !== null && ui.rowIntegrated(unused) === null && ui.rowIntegrated(ahead) === null &&
      JSON.stringify(ui.rowStatusParts(unused)) === JSON.stringify(['sin cambios']) &&
      JSON.stringify(ui.rowStatusParts(ahead)) === JSON.stringify(['2 commits adelante']),
    JSON.stringify([unused, ahead]));
  const kept = { id: 'k', branch: 'b', base: 'main', ahead: 0 };
  check('IN6 una rama guardada e integrada dice "Integrada en main"; con commits, cuántos faltan; sin base que leer, nada',
    ui.keptIntegratedText(kept) === 'Integrada en main' && ui.keptStatusText(kept) === null &&
      ui.keptIntegratedText({ ...kept, ahead: 3 }) === null && ui.keptStatusText({ ...kept, ahead: 3 }) === '3 commits sin integrar' &&
      ui.keptIntegratedText({ ...kept, ahead: null }) === null && ui.keptStatusText({ ...kept, ahead: null }) === null,
    JSON.stringify([ui.keptIntegratedText(kept), ui.keptStatusText({ ...kept, ahead: 3 })]));
}

// ---------------------------------------------------------------------------
// PD. "Integrada" sólo si la rama trajo algo (17-12-2026). Una que sólo se puso
//     al día queda en el mismo commit que su base, igual que una integrada, y
//     decía "✓ Integrada" con todo su trabajo todavía sin commit
// ---------------------------------------------------------------------------

{
  const day = await makeRepo('al-dia');
  const dayMain = path.resolve(day);
  const dayStore = new WorktreeStore(path.join(root, 'appdata', 'worktrees-al-dia.json'));
  await dayStore.load();
  const dayRegistry = fakeTeamRegistry();
  const daySessions = new Map();
  const serviceWith = (from, peers) =>
    new WorktreeService({
      store: from,
      registry: dayRegistry,
      projectCwd: (key) => (key === 'al-dia' ? day : null),
      findSession: (agent, sessionId) => daySessions.get(`${agent}:${sessionId}`) ?? null,
      now: () => clock,
      ...(peers !== undefined ? { peers } : {}),
    });
  const dayService = serviceWith(dayStore);
  const dayTab = await dayRegistry.open({ cwd: day });
  const folderOf = (branch) => worktreeFolderFor(dayMain, branch);

  /*
    La hora de cada movimiento la pone la prueba (git la toma de
    GIT_COMMITTER_DATE): la regla mira dónde estaba la base en ese momento.
    `step` corre un rato después de lo anterior; `at`, en el mismo segundo.
  */
  let second = Math.floor(Date.now() / 1000) + 60;
  const at = (cwd, ...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_COMMITTER_DATE: `${second} +0000` },
    });
  const step = (cwd, ...args) => {
    second += 10;
    return at(cwd, ...args);
  };
  let files = 0;
  const commitIn = async (cwd, subject) => {
    files += 1;
    await writeFile(path.join(cwd, `f${files}.txt`), `${files}\n`);
    git(cwd, 'add', `f${files}.txt`);
    step(cwd, 'commit', '-q', '-m', subject);
  };
  /** Un commit encima de otro sin sacarlo en ninguna carpeta: lo de otra rama, o lo que llegó de una remota. */
  const putCommit = (ref, subject) =>
    step(day, 'update-ref', ref, at(day, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', subject).trim());
  const follow = (cwd, ref) => step(cwd, 'merge', '-q', '--ff-only', ref);
  const logOf = (ref) => path.join(day, '.git', 'logs', 'refs', ...ref.split('/'));
  git(day, 'remote', 'add', 'origin', path.join(root, 'al-dia-remota.git'));
  git(day, 'update-ref', 'refs/remotes/origin/main', 'main');
  git(day, 'branch', '-q', '--set-upstream-to=origin/main', 'main');

  let lostLog = null;
  // La rama, si está integrada, y cómo llegó a no tener nada que la base no tenga.
  const arrivals = [
    ['dia-merge', false, async (cwd) => {
      await commitIn(day, 'otra tarea');
      follow(cwd, 'main');
    }],
    ['dia-rebase', false, async (cwd) => {
      await commitIn(day, 'otra tarea');
      step(cwd, 'rebase', '-q', 'main');
    }],
    // Lo que pasó: el agente guardó lo suyo en un commit de paso, trajo la base y deshizo ese commit.
    ['deshecho', false, async (cwd) => {
      await commitIn(cwd, 'wip');
      await commitIn(day, 'otra tarea');
      step(cwd, 'rebase', '-q', 'main');
      step(cwd, 'reset', '-q', 'HEAD~1');
    }],
    // La rama va adelante de la base de esta PC, y lo que tomó es de la remota de la base: tampoco es suyo.
    ['dia-remota', false, async (cwd) => {
      putCommit('refs/remotes/origin/main', 'de otra persona');
      follow(cwd, 'origin/main');
      follow(day, 'origin/main');
    }],
    ['dia-otra-remota', false, async (cwd) => {
      putCommit('refs/remotes/otra/main', 'de una remota que la base no sigue');
      step(cwd, 'rebase', '-q', 'otra/main');
      follow(day, 'otra/main');
    }],
    // Al ponerse al día se saltó su commit, que chocaba: lo suyo no está en ningún lado, y menos en la base.
    ['saltado', false, async (cwd) => {
      await writeFile(path.join(cwd, 'README.md'), '# lo de la rama\n');
      step(cwd, 'commit', '-q', '-am', 'trabajo');
      await writeFile(path.join(day, 'README.md'), '# otra tarea\n');
      step(day, 'commit', '-q', '-am', 'otra tarea');
      try {
        step(cwd, 'rebase', '-q', 'main');
      } catch {
        step(cwd, 'rebase', '--skip');
      }
    }],
    ['con-commit', true, async (cwd) => {
      await commitIn(cwd, 'trabajo');
      follow(day, 'con-commit');
    }],
    // Un agente hace las dos cosas en una línea: la base ya lo tiene en el mismo segundo en que nació.
    ['mismo-segundo', true, async (cwd) => {
      await commitIn(cwd, 'trabajo');
      at(day, 'merge', '-q', '--ff-only', 'mismo-segundo');
    }],
    ['rebase-mismo-segundo', true, async (cwd) => {
      await commitIn(cwd, 'trabajo');
      await commitIn(day, 'otra tarea');
      step(cwd, 'rebase', '-q', 'main');
      at(day, 'merge', '-q', '--ff-only', 'rebase-mismo-segundo');
    }],
    ['integrada-y-al-dia', true, async (cwd) => {
      await commitIn(cwd, 'trabajo');
      follow(day, 'integrada-y-al-dia');
      await commitIn(day, 'otra tarea');
      follow(cwd, 'main');
    }],
    // Otra rama que ésta se llevó entera: no hizo ningún commit, pero la base los tiene por ella.
    ['con-otra-adentro', true, async (cwd) => {
      putCommit('refs/heads/parte', 'una parte');
      follow(cwd, 'parte');
      follow(day, 'con-otra-adentro');
    }],
    // Sin el registro de git no se sabe cómo llegó: como antes.
    ['sin-registro', true, async (cwd) => {
      await commitIn(day, 'otra tarea');
      follow(cwd, 'main');
      lostLog = await readFile(logOf('heads/sin-registro'));
      await rm(logOf('heads/sin-registro'));
    }],
  ];
  for (const [branch, , arrive] of arrivals) {
    const opened = await dayService.create({ source: { kind: 'project', projectKey: 'al-dia' }, branch, base: 'main', mode: 'new', copyNotes: false });
    await arrive(opened.cwd);
  }
  /*
    Las que crea un agente con git, sin pasar por la app: dónde nacieron lo dice
    el registro de git. Las dos últimas nacen con un commit de otra rama.
  */
  const byHand = [
    ['a-mano', false, 'main', async () => {}],
    ['a-mano-deshecho', false, 'main', async (cwd) => {
      await commitIn(cwd, 'wip');
      await commitIn(day, 'otra tarea');
      step(cwd, 'rebase', '-q', 'main');
      step(cwd, 'reset', '-q', 'HEAD~1');
    }],
    ['a-mano-con-commit', true, 'main', async (cwd) => {
      await commitIn(cwd, 'trabajo');
      follow(day, 'a-mano-con-commit');
    }],
    ['a-mano-ajena', true, 'otra/tarea', async () => {
      follow(day, 'a-mano-ajena');
    }],
    ['a-mano-soltada', false, 'otra/tarea', async (cwd) => {
      step(cwd, 'reset', '-q', '--hard', 'main');
    }],
  ];
  for (const [branch, , from, arrive] of byHand) {
    putCommit('refs/remotes/otra/tarea', 'de otra rama');
    step(day, 'worktree', 'add', '-q', '-b', branch, folderOf(branch), from);
    await arrive(folderOf(branch));
  }
  const rowsNow = async (from = dayService) => {
    tick();
    return new Map((await from.rows(dayTab.terminalId)).map((row) => [row.branch, row]));
  };
  const dayRows = await rowsNow();
  for (const [branch, integrated] of [...arrivals, ...byHand]) {
    const row = dayRows.get(branch);
    const rest = branch.endsWith('deshecho') ? ['1 sin commit'] : integrated ? [] : ['sin cambios'];
    check(`PD1 ${branch}: ${integrated ? 'integrada' : 'no trajo nada, y no dice integrada'}`,
      row?.ahead === 0 && row.integrated === integrated && (ui.rowIntegrated(row)?.text ?? null) === (integrated ? 'Integrada en main' : null) &&
        JSON.stringify(ui.rowStatusParts(row)) === JSON.stringify(rest),
      JSON.stringify(row));
  }

  await writeFile(logOf('heads/sin-registro'), lostLog);
  check('PD1 sin-registro: no saberlo no se recuerda, y la lectura siguiente lo vuelve a preguntar',
    (await rowsNow()).get('sin-registro')?.integrated === false);

  // La ventana de quitar: la rama se borra igual, porque no pierde ningún commit, pero no porque esté integrada.
  const planOf = (branch) => dayService.planRemove(dayStore.byPath(folderOf(branch)).id);
  const caughtUp = await planOf('dia-merge');
  check('PD2 quitar una que sólo se puso al día: dice que no tiene commits propios, y las casillas vienen marcadas como siempre',
    caughtUp.deletesBranch === true && caughtUp.branchUnused === true && caughtUp.integrated === true &&
      ui.removeFateText(caughtUp).startsWith('No tiene commits propios'),
    ui.removeFateText(caughtUp));
  const undone = await planOf('deshecho');
  check('PD3 con sólo archivos nuevos se pueden perder: tampoco ahí dice que ya está integrada',
    undone.uncommittedCount === 1 && undone.untracked !== null && undone.untracked.stamp !== null && undone.branchUnused === true &&
      ui.removeFateText(undone).startsWith('No tiene commits propios'),
    `${ui.removeFateText(undone)} ${JSON.stringify(undone.untracked)}`);
  const withWork = await planOf('con-commit');
  check('PD4 una que trajo commits, lo de siempre',
    withWork.deletesBranch === true && withWork.branchUnused === false && ui.removeFateText(withWork).startsWith('Ya está integrada'),
    ui.removeFateText(withWork));

  // El registro de git se va con la rama: que no trajo nada queda anotado para cuando se vuelva a abrir.
  for (const branch of ['dia-merge', 'con-commit']) {
    const folder = folderOf(branch);
    const outcome = await dayService.remove(dayStore.byPath(folder).id, false, () => {});
    check(`PD5 ${branch}: al quitarla, la rama se borró`, outcome.branchDeleted === true && git(day, 'branch', '--list', branch).trim() === '');
    daySessions.set(`claude-code:${branch}`, { agent: 'claude-code', sessionId: branch, cwd: folder });
    await dayService.reopen('claude-code', branch);
  }
  // Como al arrancar la app otra vez: con lo que quedó en disco, sin lo que el servicio ya había averiguado.
  const savedStore = new WorktreeStore(path.join(root, 'appdata', 'worktrees-al-dia.json'));
  await savedStore.load();
  const reopened = await rowsNow(serviceWith(savedStore));
  check('PD5 vueltas a abrir y con la app reiniciada, cada una dice lo mismo que antes de quitarla',
    reopened.get('dia-merge')?.integrated === false && reopened.get('con-commit')?.integrated === true,
    JSON.stringify([reopened.get('dia-merge'), reopened.get('con-commit')]));

  // La que creó la app en otra PC (§13.17), con la carpeta y el repo acá.
  const start = git(day, 'rev-parse', 'main').trim();
  at(day, 'worktree', 'add', '-q', '-b', 'de-otra-pc', folderOf('de-otra-pc'), 'main');
  await commitIn(day, 'otra tarea');
  follow(folderOf('de-otra-pc'), 'main');
  const emptyStore = new WorktreeStore(path.join(root, 'appdata', 'worktrees-al-dia-vacio.json'));
  await emptyStore.load();
  const peerRow = async (startCommit) => {
    const peers = new WorktreePeers();
    peers.set([[{
      mainRoot: dayMain, path: folderOf('de-otra-pc'), branch: 'de-otra-pc', base: 'main', startCommit, removed: false, movedSessions: [], returnedSessions: [],
    }]]);
    return (await rowsNow(serviceWith(emptyStore, peers))).get('de-otra-pc');
  };
  const [known, unknown] = [await peerRow(start), await peerRow(null)];
  check('PD6 la de otra PC que sólo se puso al día tampoco dice integrada, se haya anotado allá de dónde salió o no',
    known?.id === null && known.ahead === 0 && known.integrated === false && unknown?.integrated === false, JSON.stringify([known, unknown]));
  await rm(logOf('heads/de-otra-pc'));
  const [told, untold] = [await peerRow(git(day, 'rev-parse', 'de-otra-pc').trim()), await peerRow(null)];
  check('PD6 sin el registro de git, lo dice lo que anotó la otra PC; si tampoco, como antes',
    told?.ahead === 0 && told.integrated === false && untold?.integrated === true, JSON.stringify([told, untold]));

  // Recién clonada, la remota todavía no tiene registro: no se movió, y cuenta donde está.
  const startOf = (branch) => dayStore.byPath(folderOf(branch)).startCommit;
  const brought = async (branch, from = startOf(branch)) => wtGit.branchBroughtCommits(day, 'main', branch, from, await wtGit.refTips(day));
  const bothNow = async () => JSON.stringify([await brought('con-otra-adentro'), await brought('dia-remota')]);
  const withLog = await bothNow();
  await rm(logOf('remotes/origin/main'));
  const withoutLog = await bothNow();
  check('PD7 con la remota de la base recién clonada, sin registro, también se sabe',
    withLog === '[true,false]' && withoutLog === '[true,false]', `${withLog} ${withoutLog}`);
  check('PD8 null si no se sabe: el registro no empieza donde nació la rama, la rama no existe o el commit no está en este repo',
    (await brought('dia-rebase', start)) === null && (await brought('no-existe', start)) === null && (await brought('dia-rebase', 'f'.repeat(40))) === null);
  // Pasados unos meses git borra lo más viejo del registro: ya no se ve dónde nació la que creó otro.
  const whole = await brought('a-mano-con-commit', null);
  const handLog = logOf('heads/a-mano-con-commit');
  const handLines = (await readFile(handLog, 'utf8')).split('\n');
  await writeFile(handLog, handLines.slice(1).join('\n'));
  check('PD8 tampoco se sabe de una que creó otro si su registro ya no llega hasta donde nació',
    handLines.length > 2 && whole === true && (await brought('a-mano-con-commit', null)) === null, String(whole));

  // Lo que git escribe de cada movimiento (medido con 2.56), con el commit al que fue la rama.
  const [here, there] = ['a'.repeat(40), 'b'.repeat(40)];
  const kinds = [
    ['commit: trabajo', 'made'],
    ['commit (amend): merge x: Fast-forward', 'made'],
    ["merge parte: Merge made by the 'ort' strategy.", 'made'],
    ['cherry-pick: un arreglo', 'made'],
    ['revert: Revert "trabajo"', 'made'],
    ['am: un parche', 'made'],
    [`rebase (finish): refs/heads/x onto ${there}`, 'made'],
    [`rebase (finish): refs/heads/x onto ${here}`, 'caught-up'],
    [`pull --rebase origin main (finish): refs/heads/x onto ${here}`, 'caught-up'],
    ['merge main: Fast-forward', 'moved'],
    ['pull origin main: Fast-forward', 'moved'],
    ['cherry-pick: fast-forward', 'moved'],
    ['reset: moving to HEAD~1', 'moved'],
    ['branch: Created from main', 'moved'],
    ['branch: Reset to main', 'moved'],
    ['', 'moved'],
  ];
  const misread = kinds.filter(([text, kind]) => wtGit.moveKind({ commit: here, text }) !== kind);
  check('PD9 qué hizo cada movimiento, por lo que git escribe de él', misread.length === 0, JSON.stringify(misread));
}

// ---------------------------------------------------------------------------
// H. Las notas que cambiaron en los dos lados se juntan, y viajan al integrar
//    (21-10-2026)
// ---------------------------------------------------------------------------

{
  // Sus propias copias de origen, y limpiar sin esperar: las de las otras secciones no se tocan.
  const notesDir = path.join(root, 'copias-de-origen');
  const notesBases = new NoteBases(notesDir, { graceMs: 0 });
  const notesService = new WorktreeService({
    store: teamStore,
    registry: teamRegistry,
    projectCwd: (key) => (key === 'equipo' ? team : null),
    findSession: () => null,
    noteBases: notesBases,
  });
  // Una nota que no es de texto viaja a la rama, pero su copia no se guarda: podría ser una clave.
  await writeFile(path.join(team, 'docs', 'secreto.env'), 'TOKEN=x\n');
  const bitacora = 'intro\nel final del parrafo.\n';
  await writeFile(path.join(team, 'docs', 'bitacora.md'), bitacora);
  const opened = await notesService.create({ source: { kind: 'project', projectKey: 'equipo' }, branch: 'feat/notas-h', base: 'main', mode: 'new', copyNotes: true });
  const H = teamStore.byPath(opened.cwd);
  const baseOf = (file) => H.copied.find((entry) => entry.path === file)?.hash;
  const kept = await readdir(notesDir);
  check('H1 al crear se guarda la copia de origen de cada nota de texto, y de nada más',
    ['CHECKLIST.md', 'CLAUDE.md', 'docs/a.md', 'docs/bitacora.md'].every((file) => kept.includes(baseOf(file))) &&
      baseOf('docs/secreto.env') !== undefined && !kept.includes(baseOf('docs/secreto.env')),
    kept.join(' '));

  // En los dos lados: la lista en partes distintas; la bitácora pegada (la principal alarga el último
  // párrafo y la rama agrega una sección justo debajo, como la de fix/comp); y docs/a.md en la misma línea.
  await writeFile(path.join(opened.cwd, 'CHECKLIST.md'), '- [x] uno\n- [ ] dos\n');
  await writeFile(path.join(team, 'CHECKLIST.md'), '- [ ] uno\n- [ ] dos\n- [ ] tres\n');
  await writeFile(path.join(opened.cwd, 'docs', 'bitacora.md'), `${bitacora}\n## Nueva\nde la rama\n`);
  await writeFile(path.join(team, 'docs', 'bitacora.md'), 'intro\nel final del parrafo, alargado\ncon otra linea.\n');
  await writeFile(path.join(opened.cwd, 'docs', 'a.md'), 'a de la rama\n');
  await writeFile(path.join(team, 'docs', 'a.md'), 'a de la principal\n');
  await writeFile(path.join(opened.cwd, 'h.txt'), 'h\n');
  git(opened.cwd, 'add', 'h.txt');
  git(opened.cwd, 'commit', '-q', '-m', 'h');

  let plan = await notesService.planIntegrate(H.id);
  check('H2 el plan de integrar dice qué notas viajan, cuáles se juntan y cuál se queda',
    plan.blocker === null && JSON.stringify(plan.notes?.returning) === JSON.stringify(['CHECKLIST.md', 'docs/bitacora.md']) &&
      JSON.stringify(plan.notes?.merging) === JSON.stringify(['CHECKLIST.md', 'docs/bitacora.md']) &&
      JSON.stringify(plan.notes?.conflicts) === JSON.stringify(['docs/a.md']) &&
      shared.parseWorktreeIntegratePlan(JSON.parse(JSON.stringify(plan)))?.notes?.merging.length === 2,
    JSON.stringify(plan.notes));
  const outcome = await notesService.integrate(H.id, plan.branchCommit ?? undefined);
  const checklist = await readFile(path.join(team, 'CHECKLIST.md'), 'utf8');
  check('H3 integrar trae los commits y las notas, juntas con lo que cambió en la principal',
    tip(team, 'main') === tip(team, 'feat/notas-h') && outcome.notes?.returned === 2 &&
      JSON.stringify(outcome.notes?.stayed) === JSON.stringify(['docs/a.md']) && checklist === '- [x] uno\n- [ ] dos\n- [ ] tres\n',
    JSON.stringify({ outcome, checklist }));
  const joined = await readFile(path.join(team, 'docs', 'bitacora.md'), 'utf8');
  check('H4 la bitácora: el párrafo alargado de la principal y, debajo, la sección de la rama (git lo daba por choque)',
    joined === 'intro\nel final del parrafo, alargado\ncon otra linea.\n\n## Nueva\nde la rama\n', JSON.stringify(joined));
  check('H5 la que no se puede juntar no se tocó en la principal', (await readFile(path.join(team, 'docs', 'a.md'), 'utf8')) === 'a de la principal\n');

  const branchChecklist = await readFile(path.join(opened.cwd, 'CHECKLIST.md'));
  const syncedBase = include.hashOf(branchChecklist);
  check('H6 lo que viajó pasa a ser el origen de cada nota, con su copia guardada',
    teamStore.get(H.id)?.copied.find((entry) => entry.path === 'CHECKLIST.md')?.hash === syncedBase &&
      (await notesBases.load(syncedBase))?.equals(branchChecklist) === true);
  plan = await notesService.planRemove(H.id);
  check('H7 quitarla después no las trae otra vez: sólo queda la que choca',
    plan.returning.length === 0 && JSON.stringify(plan.conflicts) === JSON.stringify(['docs/a.md']) && plan.deletesBranch === true,
    JSON.stringify(plan));

  // El agente de la rama sigue: lo nuevo se junta contra lo que ya viajó, no contra lo de antes.
  await writeFile(path.join(opened.cwd, 'CHECKLIST.md'), '- [x] uno\n- [x] dos\n');
  await writeFile(path.join(team, 'CHECKLIST.md'), '- [x] uno\n- [ ] dos\n- [ ] tres\n- [ ] cuatro\n');
  plan = await notesService.planRemove(H.id);
  check('H8 lo que la rama cambió después de integrar se junta al quitarla',
    JSON.stringify(plan.merging) === JSON.stringify(['CHECKLIST.md']) && JSON.stringify(plan.conflicts) === JSON.stringify(['docs/a.md']),
    JSON.stringify(plan));
  const removal = await notesService.remove(H.id, true, () => {});
  check('H9 quitada: lo nuevo vuelve junto, y sólo se pierde lo de la que choca, como se eligió',
    removal.returned === 1 && removal.discarded === 1 && removal.branchDeleted === true &&
      (await readFile(path.join(team, 'CHECKLIST.md'), 'utf8')) === '- [x] uno\n- [x] dos\n- [ ] tres\n- [ ] cuatro\n' &&
      (await readFile(path.join(team, 'docs', 'a.md'), 'utf8')) === 'a de la principal\n',
    JSON.stringify(removal));
  check('H10 y sus copias de origen se borran', !(await readdir(notesDir)).includes(syncedBase));

  // Una rama de antes del 21-10-2026 no tiene copias de origen: si una nota cambió en los dos lados, se pregunta como antes.
  const old = await notesService.create({ source: { kind: 'project', projectKey: 'equipo' }, branch: 'feat/vieja-h', base: 'main', mode: 'new', copyNotes: true });
  const oldRecord = teamStore.byPath(old.cwd);
  await rm(path.join(notesDir, oldRecord.copied.find((entry) => entry.path === 'CHECKLIST.md').hash));
  await writeFile(path.join(old.cwd, 'CHECKLIST.md'), `${await readFile(path.join(old.cwd, 'CHECKLIST.md'), 'utf8')}- [ ] de la rama\n`);
  await writeFile(path.join(team, 'CHECKLIST.md'), `- [ ] arriba\n${await readFile(path.join(team, 'CHECKLIST.md'), 'utf8')}`);
  plan = await notesService.planRemove(oldRecord.id);
  check('H11 sin la copia de origen, como antes: cambió en los dos lados y se pregunta',
    JSON.stringify(plan.conflicts) === JSON.stringify(['CHECKLIST.md']) && plan.merging.length === 0, JSON.stringify(plan));
  await notesService.remove(oldRecord.id, true, () => {});

  // Lo que no deja quitar una rama: el pedido de commitear va al cuadro de su agente, sin mandar.
  const pending = await notesService.create({ source: { kind: 'project', projectKey: 'equipo' }, branch: 'feat/commit-h', base: 'main', mode: 'new', copyNotes: false });
  const pendingRecord = teamStore.byPath(pending.cwd);
  await writeFile(path.join(pending.cwd, 'pendiente.txt'), 'p\n');
  const asked = await notesService.commitRequest(pendingRecord.id);
  check('H12 con algo sin commit, el pedido va a la pestaña de la rama, nombra el archivo, en inglés y sin subir nada',
    asked.terminal.cwd === pending.cwd && asked.opened === false && asked.text.includes('pendiente.txt') &&
      /^This branch folder has uncommitted changes/.test(asked.text) && asked.text.includes("Don't push"),
    asked.text);
  await rm(path.join(pending.cwd, 'pendiente.txt'));
  check('H13 sin nada sin commit, lo dice', (await errorKey(() => notesService.commitRequest(pendingRecord.id))) === 'worktreeNothingToCommit');
  await notesService.remove(pendingRecord.id, false, () => {});

  // Quitar falla a mitad de camino: una nota ya se escribió (juntada) y la siguiente no se puede escribir
  // (en la principal hay una carpeta con su nombre). Al reintentar, la primera no se junta otra vez.
  await writeFile(path.join(team, 'docs', 'a-junta.md'), 'intro\nfin.\n');
  const halfway = await notesService.create({ source: { kind: 'project', projectKey: 'equipo' }, branch: 'feat/mitad-h', base: 'main', mode: 'new', copyNotes: false });
  const halfwayRecord = teamStore.byPath(halfway.cwd);
  await writeFile(path.join(halfway.cwd, 'docs', 'a-junta.md'), 'intro\nfin.\n\n## Nueva\n');
  await writeFile(path.join(team, 'docs', 'a-junta.md'), 'intro\nfin, alargado.\n');
  await writeFile(path.join(halfway.cwd, 'docs', 'z-traba.md'), 'nueva en la rama\n');
  await mkdir(path.join(team, 'docs', 'z-traba.md'), { recursive: true });
  const failed = await errorKey(() => notesService.remove(halfwayRecord.id, false, () => {}));
  const juntada = 'intro\nfin, alargado.\n\n## Nueva\n';
  check('H14 quitar falla a mitad: la nota juntada ya está en la principal, y su origen nuevo quedó anotado',
    failed === 'worktreeNotesFailed' && (await readFile(path.join(team, 'docs', 'a-junta.md'), 'utf8')) === juntada &&
      teamStore.get(halfwayRecord.id)?.copied.find((entry) => entry.path === 'docs/a-junta.md')?.hash ===
        include.hashOf(await readFile(path.join(halfway.cwd, 'docs', 'a-junta.md'))) && existsSync(halfway.cwd),
    failed);
  await rm(path.join(team, 'docs', 'z-traba.md'), { recursive: true });
  const retried = await notesService.remove(halfwayRecord.id, false, () => {});
  check('H15 al reintentar, la juntada no vuelve a juntarse (nada repetido) y la otra llega',
    retried.returned === 1 && (await readFile(path.join(team, 'docs', 'a-junta.md'), 'utf8')) === juntada &&
      (await readFile(path.join(team, 'docs', 'z-traba.md'), 'utf8')) === 'nueva en la rama\n' && !existsSync(halfway.cwd),
    JSON.stringify(retried));

  // Un CLAUDE.md versionado no es una nota: lo lleva git. Integrar no avisa que "se queda en la rama".
  git(team, 'add', '-f', 'CLAUDE.md');
  git(team, 'commit', '-q', '-m', 'CLAUDE.md versionado');
  const tracked = await notesService.create({ source: { kind: 'project', projectKey: 'equipo' }, branch: 'feat/versionado-h', base: 'main', mode: 'new', copyNotes: true });
  const trackedRecord = teamStore.byPath(tracked.cwd);
  await writeFile(path.join(tracked.cwd, 'CLAUDE.md'), `${await readFile(path.join(tracked.cwd, 'CLAUDE.md'), 'utf8')}una regla de la rama\n`);
  git(tracked.cwd, 'add', 'CLAUDE.md');
  git(tracked.cwd, 'commit', '-q', '-m', 'regla');
  const trackedRemove = await notesService.planRemove(trackedRecord.id);
  const trackedPlan = await notesService.planIntegrate(trackedRecord.id);
  check('H16 un CLAUDE.md versionado no cuenta como nota, ni al quitar ni al integrar',
    !trackedRemove.conflicts.includes('CLAUDE.md') && !trackedRemove.returning.includes('CLAUDE.md') && trackedPlan.notes === null,
    JSON.stringify({ conflicts: trackedRemove.conflicts, notes: trackedPlan.notes }));
  const trackedOutcome = await notesService.integrate(trackedRecord.id, trackedPlan.branchCommit ?? undefined);
  check('H17 y git lo integra: la principal tiene la regla de la rama, sin aviso de notas',
    trackedOutcome.notes === undefined && (await readFile(path.join(team, 'CLAUDE.md'), 'utf8')).includes('una regla de la rama'));
  await notesService.remove(trackedRecord.id, false, () => {});

  // "Pedirle al agente que las junte" (pedido del usuario el 21-10-2026): el agente junta editando, no copiando,
  // y la rama guarda líneas que la principal ya no tiene. Antes la pregunta no se iba nunca.
  await writeFile(path.join(team, 'docs', 'pedido.md'), '- [ ] tarea\n');
  const asking = await notesService.create({ source: { kind: 'project', projectKey: 'equipo' }, branch: 'feat/pedido-h', base: 'main', mode: 'new', copyNotes: false });
  const askingRecord = teamStore.byPath(asking.cwd);
  const branchVersion = '- [x] tarea (de la rama)\n';
  await writeFile(path.join(asking.cwd, 'docs', 'pedido.md'), branchVersion);
  await writeFile(path.join(team, 'docs', 'pedido.md'), '- [ ] tarea (de la principal)\n');
  plan = await notesService.planRemove(askingRecord.id);
  const askedText = (await notesService.notesRequest(askingRecord.id)).text;
  const savedAsk = parseWorktreesState(await readFile(path.join(root, 'appdata', 'worktrees-equipo.json'), 'utf8'))
    .find((candidate) => candidate.id === askingRecord.id)?.notesAsked;
  check('H18 al pedirle al agente que la junte, se anota cómo estaba en los dos lados, también en disco',
    JSON.stringify(plan.conflicts) === JSON.stringify(['docs/pedido.md']) && askedText.includes('docs/pedido.md') &&
      savedAsk?.length === 1 && savedAsk[0].path === 'docs/pedido.md' && savedAsk[0].branch === include.hashOf(Buffer.from(branchVersion)) &&
      savedAsk[0].main === include.hashOf(Buffer.from('- [ ] tarea (de la principal)\n')),
    JSON.stringify(savedAsk));
  // 07-12-2026: el agente vio que la principal ya tenía todo lo suyo, no cambió nada y quitar volvía a
  // preguntar por la misma nota. El pedido le dice qué hacer entonces: no tocar la principal y copiar su
  // versión sobre la de la rama.
  check('H18b el pedido dice qué hacer si la principal ya tiene todo: no tocarla y copiar su versión sobre la de la rama',
    /already has everything of yours/.test(askedText) && /copy the main folder's version over this folder's copy/.test(askedText),
    askedText);
  plan = await notesService.planRemove(askingRecord.id);
  check('H19 mientras la principal no cambie, el agente no la juntó: se sigue preguntando',
    JSON.stringify(plan.conflicts) === JSON.stringify(['docs/pedido.md']) && plan.resolved.length === 0 && ui.removeAction(plan) === 'ask-notes');
  // Lo que hace el agente con ese pedido si no tiene nada que traer: la principal no cambia desde el pedido y
  // la copia de la rama queda igual a ella. Quitar tiene que pasar, sin "ya la juntó" y sin traer nada.
  const mainAtAsk = await readFile(path.join(team, 'docs', 'pedido.md'));
  await writeFile(path.join(asking.cwd, 'docs', 'pedido.md'), mainAtAsk);
  const equalized = await notesService.planRemove(askingRecord.id);
  const askKept = teamStore.get(askingRecord.id)?.notesAsked?.length === 1;
  await writeFile(path.join(asking.cwd, 'docs', 'pedido.md'), branchVersion);
  check('H19b si el agente no tenía nada que traer y copió la versión de la principal, quitar ya no pregunta ni trae nada',
    askKept && include.hashOf(mainAtAsk) === savedAsk?.[0]?.main && equalized.conflicts.length === 0 && equalized.resolved.length === 0 &&
      !equalized.returning.includes('docs/pedido.md') && ui.removeAction(equalized) === 'remove',
    JSON.stringify({ askKept, conflicts: equalized.conflicts, resolved: equalized.resolved, returning: equalized.returning }));
  // Lo que hace el agente: la junta a su manera en la principal, sin copiar la línea de la rama tal cual.
  const joinedByAgent = '- [x] tarea (de la rama, con lo de la principal)\n';
  await writeFile(path.join(team, 'docs', 'pedido.md'), joinedByAgent);
  plan = await notesService.planRemove(askingRecord.id);
  check('H20 la principal cambió y la rama no: la juntó el agente, no frena y el botón quita',
    plan.conflicts.length === 0 && JSON.stringify(plan.resolved) === JSON.stringify(['docs/pedido.md']) &&
      !plan.returning.includes('docs/pedido.md') && ui.removeAction(plan) === 'remove' &&
      shared.parseWorktreeRemovePlan(JSON.parse(JSON.stringify(plan)))?.resolved.length === 1,
    JSON.stringify(plan));
  await writeFile(path.join(asking.cwd, 'docs', 'pedido.md'), '- [x] tarea (la rama siguió)\n');
  const branchMoved = await notesService.planRemove(askingRecord.id);
  await writeFile(path.join(asking.cwd, 'docs', 'pedido.md'), branchVersion);
  check('H21 si la rama la cambia después del pedido, se vuelve a preguntar',
    JSON.stringify(branchMoved.conflicts) === JSON.stringify(['docs/pedido.md']) && branchMoved.resolved.length === 0);

  // Integrar: la juntada no viaja ni "se queda", y su versión de la rama pasa a ser el origen.
  await writeFile(path.join(asking.cwd, 'pedido.txt'), 'p\n');
  git(asking.cwd, 'add', 'pedido.txt');
  git(asking.cwd, 'commit', '-q', '-m', 'pedido');
  const askPlan = await notesService.planIntegrate(askingRecord.id);
  const askOutcome = await notesService.integrate(askingRecord.id, askPlan.branchCommit ?? undefined);
  check('H22 integrar: la que juntó el agente no viaja ni se queda en la rama, y la principal queda como la dejó',
    JSON.stringify(askPlan.notes?.resolved) === JSON.stringify(['docs/pedido.md']) && askPlan.notes?.conflicts.length === 0 &&
      (askOutcome.notes?.stayed ?? []).length === 0 && (await readFile(path.join(team, 'docs', 'pedido.md'), 'utf8')) === joinedByAgent &&
      teamStore.get(askingRecord.id)?.copied.find((entry) => entry.path === 'docs/pedido.md')?.hash === include.hashOf(Buffer.from(branchVersion)),
    JSON.stringify({ notes: askPlan.notes, outcome: askOutcome }));
  const askRemoval = await notesService.remove(askingRecord.id, false, () => {});
  check('H23 quitada sin preguntar: la nota que juntó el agente queda como estaba',
    askRemoval.discarded === 0 && (await readFile(path.join(team, 'docs', 'pedido.md'), 'utf8')) === joinedByAgent && !existsSync(asking.cwd),
    JSON.stringify(askRemoval));
}

// ---------------------------------------------------------------------------
// X. Quitar perdiendo los archivos nuevos que git no sigue (23-10-2026)
// ---------------------------------------------------------------------------

{
  // Su propio repo y su propio registro: lo que se crea acá no mueve los casos de las otras secciones.
  const nuevos = await makeRepo('nuevos');
  // Una nota ignorada dentro de una carpeta que no se ignora: en la rama, con un archivo nuevo al
  // lado, git lista la carpeta entera como nueva, y la nota tiene que volver antes de borrarla.
  await appendFile(path.join(nuevos, '.gitignore'), 'tools/notas.md\n');
  await appendFile(path.join(nuevos, '.worktreeinclude'), 'tools/notas.md\n');
  git(nuevos, 'add', '.gitignore', '.worktreeinclude');
  git(nuevos, 'commit', '-q', '-m', 'notas de tools');
  await mkdir(path.join(nuevos, 'tools'), { recursive: true });
  await writeFile(path.join(nuevos, 'tools', 'notas.md'), 'una nota\n');
  // El destino de los enlaces, con dos archivos: si el conteo entrara a un enlace, no daría lo mismo.
  const outsideX = path.join(root, 'afuera-x');
  await mkdir(outsideX, { recursive: true });
  await writeFile(path.join(outsideX, 'uno.txt'), 'no me borres\n');
  await writeFile(path.join(outsideX, 'dos.txt'), 'a mí tampoco\n');
  const xStore = new WorktreeStore(path.join(root, 'appdata-nuevos', 'worktrees.json'));
  await xStore.load();
  const xService = new WorktreeService({
    store: xStore,
    registry: fakeRegistry(),
    projectCwd: (key) => (key === 'nuevos' ? nuevos : null),
    findSession: () => null,
    noteBases: new NoteBases(path.join(root, 'copias-nuevos'), { graceMs: 0 }),
  });
  const opened = await xService.create({ source: { kind: 'project', projectKey: 'nuevos' }, branch: 'feat/pruebas', base: 'main', mode: 'new', copyNotes: true });
  const X = xStore.byPath(opened.cwd);
  const wt = opened.cwd;

  // Lo que deja un agente al probar: una carpeta con una subcarpeta y un archivo de sólo lectura, un
  // archivo suelto y, en Windows, una junction hacia afuera adentro y otra suelta (git las lista como
  // carpetas nuevas, medido). Y dos notas que cambiaron en la rama, una de ellas en `tools/`, al lado
  // de un archivo nuevo: tienen que volver igual.
  await mkdir(path.join(wt, '.scratch', 'capturas'), { recursive: true });
  await writeFile(path.join(wt, '.scratch', 'test-user.json'), '{"password":"de prueba"}\n');
  await writeFile(path.join(wt, '.scratch', 'capturas', 'consola.png'), Buffer.alloc(3000));
  await writeFile(path.join(wt, '.scratch', 'solo-lectura.txt'), 'r\n');
  await chmod(path.join(wt, '.scratch', 'solo-lectura.txt'), 0o444);
  await writeFile(path.join(wt, 'extra.txt'), 'suelto\n');
  if (windows) {
    await symlink(outsideX, path.join(wt, '.scratch', 'enlace'), 'junction');
    await symlink(outsideX, path.join(wt, 'enlace-suelto'), 'junction');
  }
  await writeFile(path.join(wt, 'CLAUDE.md'), '# Notas\nuna regla\nla regla de la rama\n');
  check('X0 la nota de tools/ llegó a la rama', (await readFile(path.join(wt, 'tools', 'notas.md'), 'utf8')) === 'una nota\n');
  await writeFile(path.join(wt, 'tools', 'notas.md'), 'una nota\nlo que anotó la rama\n');
  await writeFile(path.join(wt, 'tools', 'correr.sh'), 'echo hola\n');
  // test-user.json, consola.png, solo-lectura.txt, extra.txt y los dos de tools/; en Windows, también los dos enlaces.
  const expectedFiles = windows ? 8 : 6;
  const untouched = () =>
    existsSync(path.join(wt, '.scratch', 'test-user.json')) && existsSync(path.join(wt, '.scratch', 'solo-lectura.txt')) && existsSync(path.join(wt, 'extra.txt'));

  let plan = await xService.planRemove(X.id);
  check('X1 sólo archivos nuevos: el plan dice cuántos archivos son de verdad y cuánto pesan, no "1 archivo"',
    plan.uncommitted.includes('.scratch/') && plan.uncommitted.includes('extra.txt') && plan.uncommitted.includes('tools/') &&
      plan.untracked !== null && plan.untracked.files === expectedFiles && plan.untracked.bytes >= 3000 &&
      plan.untracked.blocked === null && plan.untracked.stamp !== null &&
      plan.returning.includes('tools/notas.md'),
    JSON.stringify({ uncommitted: plan.uncommitted, untracked: plan.untracked, returning: plan.returning }));
  const wire = JSON.parse(JSON.stringify(plan));
  check('X2 viaja la huella, y ninguna ruta de lo que se borra',
    shared.parseWorktreeRemovePlan(wire)?.untracked?.stamp === plan.untracked?.stamp && !('targets' in wire.untracked) &&
      !JSON.stringify(wire).includes('test-user.json'));
  const stamp = plan.untracked.stamp;
  check('X3 sin elegir perderlos no se quita, como antes', (await errorKey(() => xService.remove(X.id, false, () => {}))) === 'worktreeUncommitted' && untouched());
  const closedEarly = [];
  check('X4 con otra huella no se borra nada, y ni se cierran las pestañas',
    (await errorKey(() => xService.remove(X.id, false, (terminalId) => closedEarly.push(terminalId), 'f'.repeat(64)))) === 'worktreeUntrackedChanged' &&
      untouched() && closedEarly.length === 0);

  // Algo cambió adentro de una carpeta que ya se mostró.
  await appendFile(path.join(wt, '.scratch', 'test-user.json'), '\n');
  check('X5 si un archivo cambió después de mirar, no se borra nada',
    (await errorKey(() => xService.remove(X.id, false, () => {}, stamp))) === 'worktreeUntrackedChanged' && untouched());
  plan = await xService.planRemove(X.id);
  check('X5b el plan nuevo trae otra huella', plan.untracked !== null && plan.untracked.stamp !== stamp);

  // Un archivo versionado que cambió es trabajo: no se ofrece perder nada.
  await writeFile(path.join(wt, 'README.md'), '# prueba\ncambio de la rama\n');
  const tracked = await xService.planRemove(X.id);
  check('X6 con un archivo versionado cambiado no se ofrece, y quitar se niega aunque venga la huella',
    tracked.untracked === null && tracked.uncommittedCount === plan.uncommittedCount + 1 &&
      (await errorKey(() => xService.remove(X.id, false, () => {}, plan.untracked.stamp))) === 'worktreeUncommitted' && untouched(),
    JSON.stringify(tracked.uncommitted));
  git(wt, 'checkout', '--', 'README.md');

  // Un repositorio adentro, o el `.git` de otra rama aparte: puede tener commits que no están en otro lado.
  await mkdir(path.join(wt, '.scratch', 'clon'), { recursive: true });
  git(path.join(wt, '.scratch', 'clon'), 'init', '-q');
  const nested = await xService.planRemove(X.id);
  check('X6b con un repositorio de git adentro no se ofrece, dice por qué, y quitar se niega con la huella de antes',
    nested.untracked?.blocked === 'nested-repo' && nested.untracked.stamp === null &&
      (await errorKey(() => xService.remove(X.id, false, () => {}, plan.untracked.stamp))) === 'worktreeUncommitted' && untouched(),
    JSON.stringify(nested.untracked));
  await rm(path.join(wt, '.scratch', 'clon'), { recursive: true, force: true });
  await mkdir(path.join(wt, '.scratch', 'otra-rama'), { recursive: true });
  await writeFile(path.join(wt, '.scratch', 'otra-rama', '.GIT'), 'gitdir: ../no-existe\n');
  check('X6c tampoco con el archivo .git de otra rama aparte, en mayúsculas', (await xService.planRemove(X.id)).untracked?.blocked === 'nested-repo');
  await rm(path.join(wt, '.scratch', 'otra-rama'), { recursive: true, force: true });

  // Algo nuevo que aparece mientras se cierran las pestañas de la rama: el agente escribió a último momento.
  const closed = [];
  const late = await errorKey(() =>
    xService.remove(
      X.id,
      false,
      (terminalId) => {
        closed.push(terminalId);
        writeFileSync(path.join(wt, 'tarde.txt'), 'tarde\n');
      },
      plan.untracked.stamp,
    ),
  );
  check('X7 lo que aparece al cerrar las pestañas también frena, y no se borra nada',
    late === 'worktreeUntrackedChanged' && closed.length === 1 && untouched() && existsSync(path.join(wt, 'tarde.txt')), late);
  await rm(path.join(wt, 'tarde.txt'));

  const capped = await scanUntracked(wt, ['.scratch/'], 2);
  check('X8 con más archivos que el tope no se ofrece: la huella ya no cubriría lo que cambia', capped?.blocked === 'too-many' && capped.stamp === null && capped.targets.length === 0,
    JSON.stringify({ files: capped?.files, blocked: capped?.blocked }));
  if (windows) {
    await symlink(outside, path.join(wt, 'fuera'), 'junction');
    check('X9 una entrada debajo de un enlace hacia afuera no se ofrece', (await scanUntracked(wt, ['fuera/testigo.txt'])) === null);
    await rm(path.join(wt, 'fuera'), { recursive: true });
  }
  const odd = ['../afuera/', '..', '.', './', 'src/..', 'a//b', '.git/', '.GIT/config', 'a\\b', '/'];
  const offered = [];
  for (const entry of odd) if ((await scanUntracked(wt, [entry])) !== null) offered.push(entry);
  check('X9b ninguna ruta rara: .., ., partes vacías, la carpeta de git, barras invertidas', offered.length === 0, offered.join(' '));

  // Ahora sí, con la huella de lo que se mostró.
  plan = await xService.planRemove(X.id);
  const outcome = await xService.remove(X.id, false, () => {}, plan.untracked?.stamp ?? null);
  check('X10 quitada: la carpeta no está, git no la tiene y dice cuántos archivos se perdieron',
    !existsSync(wt) && !git(nuevos, 'worktree', 'list', '--porcelain').includes('feat-pruebas') && outcome.discardedFiles === expectedFiles,
    JSON.stringify(outcome));
  check('X11 los enlaces se borraron sin seguirlos: lo de afuera sigue', existsSync(path.join(outsideX, 'uno.txt')) && existsSync(path.join(outsideX, 'dos.txt')));
  // Las notas vuelven antes de mirar por última vez: ya volvieron en el intento de X7.
  check('X12 las notas que cambiaron en la rama están en la principal, también la de la carpeta nueva, y lo nuevo de al lado no',
    (await readFile(path.join(nuevos, 'CLAUDE.md'), 'utf8')).includes('la regla de la rama') &&
      (await readFile(path.join(nuevos, 'tools', 'notas.md'), 'utf8')) === 'una nota\nlo que anotó la rama\n' &&
      !existsSync(path.join(nuevos, 'tools', 'correr.sh')),
    JSON.stringify(outcome));
  check('X13 sin commits propios, la rama también se borró', outcome.branchDeleted === true && git(nuevos, 'branch', '--list', 'feat/pruebas').trim() === '');

  // Algo que la app copió y la rama no ignora: la principal lo ignora con un `.gitignore` sin commitear.
  const before = { ignore: await readFile(path.join(nuevos, '.gitignore'), 'utf8'), include: await readFile(path.join(nuevos, '.worktreeinclude'), 'utf8') };
  await appendFile(path.join(nuevos, '.gitignore'), 'copia.md\n');
  await appendFile(path.join(nuevos, '.worktreeinclude'), 'copia.md\n');
  await writeFile(path.join(nuevos, 'copia.md'), 'copiada\n');
  const copyTab = await xService.create({ source: { kind: 'project', projectKey: 'nuevos' }, branch: 'feat/copia', base: 'main', mode: 'new', copyNotes: false });
  await writeFile(path.join(nuevos, '.gitignore'), before.ignore);
  await writeFile(path.join(nuevos, '.worktreeinclude'), before.include);
  await rm(path.join(nuevos, 'copia.md'));
  const copyRecord = xStore.byPath(copyTab.cwd);
  await writeFile(path.join(copyTab.cwd, 'nuevo.txt'), 'nuevo\n');
  let other = await xService.planRemove(copyRecord.id);
  check('X14 algo que la app copió y la rama no ignora: no se ofrece, y dice por qué',
    copyRecord.copied.some((file) => file.path === 'copia.md') && other.uncommitted.includes('copia.md') &&
      other.untracked?.blocked === 'copied' && other.untracked.stamp === null,
    JSON.stringify({ uncommitted: other.uncommitted, untracked: other.untracked }));
  await rm(path.join(copyTab.cwd, 'copia.md'));
  other = await xService.planRemove(copyRecord.id);
  check('X15 sin eso, sí se ofrece', other.untracked?.blocked === null && other.untracked.stamp !== null, JSON.stringify(other.untracked));

  // Lo que git no deja quitar sin --force aunque la carpeta esté limpia: no se borra nada antes de intentarlo.
  git(nuevos, 'worktree', 'lock', copyTab.cwd);
  other = await xService.planRemove(copyRecord.id);
  check('X16 bloqueada (git worktree lock): no se ofrece', other.uncommittedCount === 1 && other.untracked === null);
  git(nuevos, 'worktree', 'unlock', copyTab.cwd);
  const subRepo = path.join(root, 'sub-x');
  await mkdir(subRepo, { recursive: true });
  git(subRepo, 'init', '-q', '-b', 'main');
  await writeFile(path.join(subRepo, 's.txt'), 's\n');
  git(subRepo, 'add', '.');
  git(subRepo, 'commit', '-q', '-m', 's');
  git(nuevos, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', subRepo, 'libs/sub');
  git(nuevos, 'commit', '-q', '-m', 'submodulo');
  const subTab = await xService.create({ source: { kind: 'project', projectKey: 'nuevos' }, branch: 'feat/sub', base: 'main', mode: 'new', copyNotes: false });
  const subRecord = xStore.byPath(subTab.cwd);
  await writeFile(path.join(subTab.cwd, 'nuevo.txt'), 'nuevo\n');
  const unloaded = await xService.planRemove(subRecord.id);
  git(subTab.cwd, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init', '-q');
  const loaded = await xService.planRemove(subRecord.id);
  check('X17 con un submódulo sin cargar se ofrece; cargado, git se negaría y no se ofrece',
    unloaded.untracked?.stamp != null && loaded.uncommittedCount === 1 && loaded.untracked === null && (await wtGit.hasLoadedSubmodule(subTab.cwd)) === true,
    JSON.stringify({ unloaded: unloaded.untracked, loaded: loaded.untracked }));

  // Lo que desaparece solo mientras se cierran las pestañas no frena: ya no hay nada que perder.
  const vanishing = await xService.planRemove(copyRecord.id);
  let vanished = null;
  const vanishedError = await errorKey(async () => {
    vanished = await xService.remove(copyRecord.id, false, () => rmSync(path.join(copyTab.cwd, 'nuevo.txt')), vanishing.untracked?.stamp ?? null);
  });
  check('X18 si los archivos nuevos desaparecieron solos al cerrar las pestañas, se quita sin perder nada',
    vanishedError === 'no falló' && vanishing.untracked?.stamp != null && !existsSync(copyTab.cwd) && vanished?.discardedFiles === 0,
    `${vanishedError} ${JSON.stringify(vanished)}`);
}

// ---------------------------------------------------------------------------
// Z. Una ruta de más de 260 caracteres, y una rama que git soltó con la
//    carpeta a medias (23-10-2026)
// ---------------------------------------------------------------------------

{
  // Su propio repo y su propio registro, como X.
  const largo = await makeRepo('largo');
  const zStore = new WorktreeStore(path.join(root, 'appdata-largo', 'worktrees.json'));
  await zStore.load();
  const zRegistry = fakeRegistry();
  const zService = new WorktreeService({
    store: zStore,
    registry: zRegistry,
    projectCwd: (key) => (key === 'largo' ? largo : null),
    findSession: () => null,
    noteBases: new NoteBases(path.join(root, 'copias-largo'), { graceMs: 0 }),
  });
  const open = async (branch) => {
    const tab = await zService.create({ source: { kind: 'project', projectKey: 'largo' }, branch, base: 'main', mode: 'new', copyNotes: false });
    for (const opened of zRegistry.tabs.filter((candidate) => candidate.cwd === tab.cwd)) zRegistry.tabs.splice(zRegistry.tabs.indexOf(opened), 1);
    return { folder: tab.cwd, record: zStore.byPath(tab.cwd) };
  };
  const listedZ = (folder) => git(largo, 'worktree', 'list', '--porcelain').includes(path.basename(folder));
  const branchZ = (branch) => git(largo, 'branch', '--list', branch).trim();
  // Lo que deja git cuando suelta la rama a mitad de borrar: la carpeta sin `.git`, y su registro borrado.
  // En Windows, de verdad: un nombre terminado en punto, que Node crea (rutas `\\?\`) y git no borra ni
  // con `core.longpaths` (medido con git 2.56). En los demás, a mano.
  const releaseHalfway = async (folder) => {
    if (windows) {
      await mkdir(path.join(folder, 'node_modules'), { recursive: true });
      await writeFile(path.join(folder, 'node_modules', 'punto.'), 'x');
      return wtGit.removeWorktree(largo, folder);
    }
    await rm(git(folder, 'rev-parse', '--absolute-git-dir').trim(), { recursive: true });
    await rm(path.join(folder, '.git'));
    return { code: 255, stdout: '', stderr: 'a mano' };
  };

  if (windows) {
    // Como el `node_modules` de Expo que dejó una rama a medias: rutas de 299 caracteres, ignoradas.
    const { folder } = await open('feat/largo');
    let deep = path.join(folder, 'node_modules', 'paquete');
    while (deep.length < 280) deep = path.join(deep, 'una-carpeta-de-nombre-largo');
    await mkdir(deep, { recursive: true });
    const file = path.join(deep, 'Plugin$inlined$beforeRootProject$1.class');
    await writeFile(file, 'x');
    const removed = await wtGit.removeWorktree(largo, folder);
    check('Z1 git borra entera una rama aparte con una ruta de más de 260 caracteres',
      file.length > 260 && existsSync(file) === false && removed.code === 0 && !existsSync(folder) && !listedZ(folder),
      `${file.length} ${removed.code} ${removed.stderr.trim()}`);
  }

  // La que git soltó a medias sigue en Cambios, y quitarla termina el trabajo.
  const half = await open('feat/a-medias');
  const halfway = await releaseHalfway(half.folder);
  check('Z2 el caso: git falla, suelta la rama y deja la carpeta sin .git, con archivos',
    halfway.code !== 0 && !listedZ(half.folder) && existsSync(path.join(half.folder, 'README.md')) && !existsSync(path.join(half.folder, '.git')),
    `${halfway.code} ${halfway.stderr.trim()}`);
  const mainTab = await zRegistry.open({ cwd: largo });
  zService.changed();
  const halfRow = (await zService.rows(mainTab.terminalId)).find((row) => row.branch === 'feat/a-medias');
  check('Z3 sigue en Cambios, con su id, sin preguntarle a git qué tiene sin commit',
    halfRow?.id === half.record.id && halfRow.changes === null && halfRow.integrated !== null, JSON.stringify(halfRow));
  let halfPlan = null;
  const halfPlanError = await errorKey(async () => {
    halfPlan = await zService.planRemove(half.record.id);
  });
  check('Z4 el plan no le pregunta a git ni muestra git worktree remove (ya corrió), sí borrar la rama',
    halfPlan?.uncommittedCount === 0 && halfPlan.deletesBranch === true &&
      !halfPlan.commands.some((command) => command.includes('worktree remove')) && halfPlan.commands.some((command) => command.includes('branch -d')),
    `${halfPlanError} ${halfPlan?.commands.join(' | ')}`);
  let halfOutcome = null;
  const halfError = await errorKey(async () => {
    halfOutcome = await zService.remove(half.record.id, false, () => {});
  });
  check('Z5 quitarla borra lo que quedó y la rama, y el registro la da por quitada',
    !existsSync(half.folder) && branchZ('feat/a-medias') === '' && halfOutcome?.branchDeleted === true && zStore.get(half.record.id)?.removedAt !== null,
    `${halfError} ${JSON.stringify(halfOutcome)}`);

  if (windows) {
    // Lo mismo en un solo paso: git falla al quitar desde la app, y la app termina.
    const direct = await open('feat/directo');
    await mkdir(path.join(direct.folder, 'node_modules'), { recursive: true });
    await writeFile(path.join(direct.folder, 'node_modules', 'punto.'), 'x');
    const directError = await errorKey(async () => {
      direct.outcome = await zService.remove(direct.record.id, false, () => {});
    });
    check('Z6 si git suelta la rama a mitad de borrar al quitarla, la app termina: sin carpeta, sin rama, quitada',
      directError === 'no falló' && !existsSync(direct.folder) && !listedZ(direct.folder) && branchZ('feat/directo') === '' &&
        direct.outcome?.branchDeleted === true && zStore.get(direct.record.id)?.removedAt !== null,
      `${directError} ${JSON.stringify(direct.outcome)}`);
  }

  // Una carpeta que git no conoce pero conserva su `.git`: puede tener trabajo, y no se toca.
  const kept = await open('feat/con-git');
  await writeFile(path.join(kept.folder, 'trabajo.txt'), 'sin commit\n');
  await rm(git(kept.folder, 'rev-parse', '--absolute-git-dir').trim(), { recursive: true });
  zService.changed();
  const keptRows = await zService.rows(mainTab.terminalId);
  const keptError = await errorKey(() => zService.remove(kept.record.id, false, () => {}));
  check('Z7 sin su registro en git pero con su .git: ni se lista ni se borra',
    !listedZ(kept.folder) && existsSync(path.join(kept.folder, '.git')) && !keptRows.some((row) => row.id === kept.record.id) &&
      keptError !== 'no falló' && existsSync(path.join(kept.folder, 'trabajo.txt')) && zStore.get(kept.record.id)?.removedAt === null,
    keptError);
}

// ---------------------------------------------------------------------------
// M. Las piezas puras del hito 49
// ---------------------------------------------------------------------------

{
  const tree = 'a'.repeat(40);
  check('M1 merge-tree: limpio, choca, y lo demás no se sabe',
    JSON.stringify(wtGit.parseMergeTree({ code: 0, stdout: `${tree}\0`, stderr: '' })) === JSON.stringify({ clean: true, files: [] }) &&
      JSON.stringify(wtGit.parseMergeTree({ code: 1, stdout: `${tree}\0a.txt\0b.bin\0a.txt\0`, stderr: '' })) === JSON.stringify({ clean: false, files: ['a.txt', 'b.bin'] }) &&
      wtGit.parseMergeTree({ code: 1, stdout: '', stderr: 'merge-tree: nope - not something we can merge' }) === null &&
      wtGit.parseMergeTree({ code: 128, stdout: '', stderr: 'fatal: refusing to merge unrelated histories' }) === null);
  check('M2 la carpeta de objetos va entre comillas sólo si trae el separador',
    wtGit.alternatesValue('D:\\Agent Explorer\\.git\\objects', 'win32') === 'D:\\Agent Explorer\\.git\\objects' &&
      wtGit.alternatesValue('D:\\a;b\\.git\\objects', 'win32') === '"D:\\\\a;b\\\\.git\\\\objects"' &&
      wtGit.alternatesValue('/x:y/.git/objects', 'linux') === '"/x:y/.git/objects"');
  check('M3 name-status -z, con un renombre que trae dos rutas',
    JSON.stringify(wtGit.parseNameStatusZ('M\0a.txt\0R087\0viejo.txt\0nuevo.txt\0A\0b.txt\0D\0c.txt\0')) ===
      JSON.stringify([
        { path: 'a.txt', oldPath: null, kind: 'modified' },
        { path: 'nuevo.txt', oldPath: 'viejo.txt', kind: 'renamed' },
        { path: 'b.txt', oldPath: null, kind: 'added' },
        { path: 'c.txt', oldPath: null, kind: 'deleted' },
      ]));
  const files = [{ path: 'docs/a.md', oldPath: null, kind: 'added' }, { path: 'nuevo.txt', oldPath: 'viejo.txt', kind: 'renamed' }];
  check('M4 lo local que toca la rama: una carpeta nueva entera y la ruta de antes de un renombre',
    JSON.stringify(overlap.pathsTouching(['docs/', 'viejo.txt', 'otro.txt'], files)) === JSON.stringify(['docs/', 'viejo.txt']));
  check('M5 las ramas que comparten archivos, con tope',
    JSON.stringify(overlap.overlapsFor('a', [{ branch: 'a', files }, { branch: 'b', files: [{ path: 'viejo.txt', oldPath: null, kind: 'modified' }] }, { branch: 'c', files: [] }], 8)) ===
      JSON.stringify([{ branch: 'b', files: ['viejo.txt'], fileCount: 1 }]));
  check('M6 el veredicto: sólo la última línea, con o sin marcado',
    review.readVerdict('bien\nVerdict: ready to integrate') === 'ready' &&
      review.readVerdict('- **`Verdict: needs changes`.**') === 'changes' &&
      review.readVerdict('Verdict: ready to integrate\nPero mirá esto.') === 'none' &&
      review.readVerdict('verdict:   READY TO INTEGRATE') === 'ready' &&
      review.readVerdict('Veredicto: listo') === 'none' && review.readVerdict(null) === 'none');
  check('M6b el veredicto como título o dentro de un bloque de código',
    review.readVerdict('Hallazgos.\n\n## Verdict: needs changes') === 'changes' &&
      review.readVerdict('Hallazgos.\n\n```\nVerdict: ready to integrate\n```\n') === 'ready' &&
      review.readVerdict('```\n```') === 'none');
  check('M7 la última respuesta: lo que dijo después de la última herramienta, entero',
    review.lastReplyText([say('user', said('x')), say('assistant', said('antes'), toolCall), say('user', toolResult), say('assistant', said('uno')), say('assistant', said('dos'))]) === 'uno\n\ndos' &&
      review.lastReplyText([say('user', said('x'))]) === null);
  check('M7b si lo último que dijo vino con una herramienta, eso es la respuesta, no un texto vacío',
    review.lastReplyText([say('user', said('x')), say('assistant', said('Verdict: ready to integrate'), toolCall)]) === 'Verdict: ready to integrate');
  check('M8 los pedidos van en inglés y nombran la rama y la base',
    reviewPrompt('fix-login', 'main').startsWith('Review the work on this branch, `fix-login`, against `main`.') &&
      reviewPrompt('fix-login', 'main').endsWith('`Verdict: ready to integrate` or `Verdict: needs changes`.') &&
      catchUpPrompt('main', [], 0) === "Bring this branch up to date with `main`: run `git rebase main`, resolve any conflicts, run the checks again, and tell me when it's done." &&
      /^A reviewer went over this branch/.test(sendBackPrompt()));
  const candidates = (pairs) => pairs.map(([id, guard]) => ({ id, guard }));
  check('M9 quién revisa por defecto: otra CLI, la que mejor se protege; con una sola, esa',
    shared.defaultReviewer('claude-code', candidates([['claude-code', 'cli'], ['codex', 'cli'], ['opencode', null]])) === 'codex' &&
      shared.defaultReviewer('codex', candidates([['claude-code', 'cli'], ['codex', 'cli']])) === 'claude-code' &&
      shared.defaultReviewer('claude-code', candidates([['claude-code', 'cli'], ['opencode', null], ['pi', 'tools']])) === 'pi' &&
      shared.defaultReviewer('claude-code', candidates([['claude-code', 'cli']])) === 'claude-code' &&
      shared.defaultReviewer(null, candidates([['opencode', null], ['codex', 'cli']])) === 'codex' &&
      shared.defaultReviewer(null, []) === null);

  // La web: lo que dice cada fila, en español.
  const row = {
    id: 'x', path: 'D:\\x', branch: 'feat/a', base: 'main', isCurrent: false, isMain: false, changes: 0, ahead: 1, integrated: false,
    behind: 2, merge: { state: 'conflicts', files: ['App.tsx', 'styles.css'], fileCount: 3 },
    overlaps: [{ branch: 'fix-login', files: ['src/App.tsx'], fileCount: 1 }], review: null,
  };
  check('M10 la fila: la base avanzó, choca, y otra rama toca lo mismo',
    JSON.stringify(ui.rowTeamLines(row)) === JSON.stringify(['main avanzó 2 commits · choca en 3 archivos: App.tsx y styles.css…', 'también lo toca fix-login: App.tsx']),
    JSON.stringify(ui.rowTeamLines(row)));
  check('M11 integrar se apaga con la base adelante o sin nada, con el porqué',
    ui.rowIntegrateBlocker(row) === 'main avanzó: primero ponte al día.' && ui.rowIntegrateBlocker({ ...row, behind: 0, ahead: 0 }) !== null &&
      ui.rowIntegrateBlocker({ ...row, behind: 0 }) === null);
  const summary = { agent: 'codex', state: 'done', verdict: 'changes', stale: true, requestedAt: 0, terminalId: null };
  check('M12 la revisión, en palabras', ui.reviewText(summary, 'Codex') === 'Revisión de Codex: pide cambios (de un commit anterior)' &&
    ui.reviewText({ ...summary, state: 'working', verdict: null, stale: false }, 'Codex') === 'Revisión de Codex: en curso', ui.reviewText(summary, 'Codex'));
  check('M13 cómo arranca cada CLI para revisar',
    ui.reviewGuardText({ readOnlyLaunch: { mode: null, guard: 'cli' } }, 'Codex').includes('solo lectura') &&
      ui.reviewGuardText({ readOnlyLaunch: { mode: null, guard: 'tools' } }, 'Pi').includes('consola') &&
      ui.reviewGuardText({ readOnlyLaunch: null }, 'OpenCode').startsWith('OpenCode puede editar'));
  const actionsOf = (candidate) => Object.entries(ui.rowActions(candidate)).filter(([, on]) => on).map(([name]) => name).sort().join(' ');
  const oldServerRow = { ...row, behind: null, merge: null, overlaps: [], review: null };
  check('M16 las acciones del hito 49 sólo con un servidor que las conoce (el del 48 no manda `behind`)',
    actionsOf(oldServerRow) === '' && actionsOf(row) === 'catchUp integrate review viewChanges' &&
      actionsOf({ ...row, review: { ...summary, stale: false } }) === 'catchUp integrate review sendReview viewChanges' &&
      actionsOf({ ...row, id: null }) === '',
    `${actionsOf(oldServerRow)} | ${actionsOf(row)}`);

  // Sin carpeta temporal donde poner los objetos, el choque no se sabe: no tumba las filas.
  const savedTemp = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
  const missing = path.join(root, 'no-existe', 'temporal');
  Object.assign(process.env, { TEMP: missing, TMP: missing, TMPDIR: missing });
  let noTemp;
  try {
    noTemp = await wtGit.mergeTreeCheck(team, 'main', 'feat/a').then((value) => ({ value }), (error) => ({ error: String(error) }));
  } finally {
    for (const [key, value] of Object.entries(savedTemp)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  check('M14 sin carpeta temporal, el choque queda sin saber y no falla', os.tmpdir() !== missing && noTemp?.value === null, JSON.stringify(noTemp));

  // Una etiqueta con el nombre de la rama sacada: el nombre de la rama sigue siendo el suyo.
  const tagRepo = await mkdtemp(path.join(root, 'etiqueta-'));
  git(tagRepo, 'init', '-q', '-b', 'main');
  git(tagRepo, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(tagRepo, 'tag', 'main');
  check('M15 la rama sacada, con una etiqueta del mismo nombre', (await wtGit.currentBranch(tagRepo)) === 'main', String(await wtGit.currentBranch(tagRepo)));
}

// ---------------------------------------------------------------------------
// P. Las piezas puras
// ---------------------------------------------------------------------------

{
  const buffer = (text) => Buffer.from(text, 'utf8');
  const base = include.hashOf(buffer('a\n'));
  check('P1 sin cambios en la rama, nada', include.noteVerdict(base, buffer('a\n'), buffer('b\n')) === 'unchanged');
  check('P2 cambió sólo en la rama: vuelve', include.noteVerdict(base, buffer('a\nb\n'), buffer('a\n')) === 'return');
  check('P3 no está en la principal: vuelve', include.noteVerdict(null, buffer('nueva\n'), null) === 'return');
  check('P4 en los dos lados: choca', include.noteVerdict(base, buffer('rama\n'), buffer('principal\n')) === 'conflict');
  check('P5 la principal ya tiene cada línea: nada', include.noteVerdict(base, buffer('x\n'), buffer('x\ny\n')) === 'unchanged');
  check('P6 configuración de una CLI, en cualquier nivel',
    include.isCliConfigPath('.claude/settings.json') && include.isCliConfigPath('pkg/.codex/x') && include.isCliConfigPath('sub/opencode.json') && !include.isCliConfigPath('docs/claude.md'));
  const state = parseWorktreesState(JSON.stringify({ version: 2, worktrees: [{ id: 'x' }] }));
  check('P7 un worktrees.json de otra versión se ignora entero', state.length === 0);

  // La web: la etiqueta de rama sólo con ramas aparte abiertas.
  const linkedTab = { terminalId: 'l', worktree: { mainCwd: 'D:\\App', branch: 'feat', linked: true } };
  const mainTab = { terminalId: 'm', worktree: { mainCwd: 'd:\\app', branch: 'main', linked: false } };
  const otherTab = { terminalId: 'o', worktree: { mainCwd: 'D:\\Otra', branch: 'main', linked: false } };
  check('P8 la pestaña de una rama aparte lleva su rama', ui.tabBranch(linkedTab, [linkedTab, mainTab], 'win32') === 'feat');
  check('P9 la principal la lleva sólo con una rama aparte de su proyecto abierta',
    ui.tabBranch(mainTab, [linkedTab, mainTab], 'win32') === 'main' && ui.tabBranch(mainTab, [mainTab, otherTab], 'win32') === null);
  check('P10 fuera de git, nada', ui.tabBranch({ terminalId: 'x', worktree: null }, [linkedTab], 'win32') === null);
  const inspection = { mainRoot: 'D:\\Mi App', parentDir: 'D:\\Mi App.worktrees', separator: '\\', currentBranch: 'main', branches: [{ name: 'main', checkedOut: true }, { name: 'vieja', checkedOut: false }], mainChanges: 0, include: null, notes: { files: 0, bytes: 0, overCap: false, sample: [] } };
  check('P11 el comando que se muestra, con comillas donde hacen falta',
    ui.createCommandPreview(inspection, 'feat/x', 'main', 'new') === 'git worktree add -b feat/x "D:\\Mi App.worktrees\\feat-x" main' &&
      ui.createCommandPreview(inspection, 'vieja', 'main', 'existing') === 'git worktree add "D:\\Mi App.worktrees\\vieja" vieja');
  check('P12 una rama que ya existe se dice antes de crear', ui.createBlocker(inspection, 'vieja', 'new', 'main') !== null && ui.createBlocker(inspection, 'nueva', 'new', 'main') === null);
}

// ---------------------------------------------------------------------------
// J. Juntar las dos versiones de una nota (puro, 21-10-2026)
// ---------------------------------------------------------------------------

{
  const join = (base, main, branch) =>
    mergeNotes.mergeNote(Buffer.from(base, 'latin1'), Buffer.from(main, 'latin1'), Buffer.from(branch, 'latin1'))?.toString('latin1') ?? null;
  check('J1 cambios en partes distintas: van los dos', join('a\nb\nc\nd\ne\n', 'A\nb\nc\nd\ne\n', 'a\nb\nc\nd\nE\n') === 'A\nb\nc\nd\nE\n');
  check('J1b dos líneas vecinas cambiadas, una en cada lado: no chocan', join('a\nb\nc\n', 'A\nb\nc\n', 'a\nB\nc\n') === 'A\nB\nc\n');
  check('J2 pegados no chocan: el párrafo alargado y la sección de abajo, en ese orden',
    join('intro\nfin.\n', 'intro\nfin, alargado.\n', 'intro\nfin.\n\n## Nueva\n') === 'intro\nfin, alargado.\n\n## Nueva\n');
  check('J3 dos agregados en el mismo lugar van los dos, primero el de la principal',
    join('- uno\n', '- uno\n- de la principal\n', '- uno\n- de la rama\n') === '- uno\n- de la principal\n- de la rama\n');
  check('J4 el mismo cambio en los dos lados va una vez', join('a\nb\n', 'a\nB\n', 'a\nB\n') === 'a\nB\n');
  check('J5 la misma línea cambiada distinto en cada lado choca', join('a\nb\n', 'a\nB1\n', 'a\nB2\n') === null);
  check('J6 un agregado adentro de lo que el otro reemplazó choca', join('a\nb\nc\n', 'a\nX\n', 'a\nb\nnueva\nc\n') === null);
  check('J7 una CLI que reescribió con \\n una nota con \\r\\n no la cambió: se junta lo demás, con el fin de línea de la principal',
    join('a\r\nb\r\nc\r\n', 'A\r\nb\r\nc\r\n', 'a\nb\nc\nd\n') === 'A\r\nb\r\nc\r\nd\r\n');
  check('J7b si la que pasó la nota a \\n es la principal, la junta no la devuelve a medias a \\r\\n',
    join('a\r\nb\r\nc\r\nd\r\n', 'A\nb\nc\nd\n', 'a\r\nb\r\nc\r\nD\r\n') === 'A\nb\nc\nD\n');
  check('J8 sin fin de línea al final, lo agregado no se pega a la última línea', join('a\nb', 'a\nb\nc', 'z\na\nb') === 'z\na\nb\nc');
  // Y cuando la última línea sin terminar sale de la principal, que no la cambió, y la rama agrega detrás.
  check('J8b tampoco si la principal agrega arriba y la rama agrega al final', join('a\nb', 'x\na\nb', 'a\nb\nc') === 'x\na\nb\nc');
  const many = (count, prefix) => Array.from({ length: count }, (_, index) => `${prefix}${index}\n`).join('');
  check('J9 pasado el tope de lo que se compara, no se junta: se pregunta',
    mergeNotes.lineChanges(['x\n'], Array.from({ length: 50 }, (_, index) => `${index}\n`), 10) === null &&
      join(many(3000, 'a'), many(3000, 'b'), `${many(3000, 'a')}extra\n`) === null);

  // El cálculo, contra lo que tiene que dar en cualquier caso: con un generador fijo, siempre los mismos.
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const randomLines = () => Array.from({ length: Math.floor(random() * 12) }, () => `${'abcd'[Math.floor(random() * 4)]}\n`);
  let wrongDiff = 0;
  let wrongMerge = 0;
  for (let round = 0; round < 500; round += 1) {
    const a = randomLines();
    const b = randomLines();
    const changes = mergeNotes.lineChanges(a, b);
    if (changes === null || mergeNotes.applyChanges(a, changes).join('') !== b.join('')) wrongDiff += 1;
    if (join(a.join(''), a.join(''), b.join('')) !== b.join('') || join(a.join(''), b.join(''), a.join('')) !== b.join('')) wrongMerge += 1;
  }
  check('J10 aplicar los cambios de una versión hacia otra da la otra (500 al azar)', wrongDiff === 0, String(wrongDiff));
  check('J11 juntar con un lado sin cambios da el otro (500 al azar)', wrongMerge === 0, String(wrongMerge));

  const text = (value) => Buffer.from(value, 'utf8');
  const origin = text('- uno\n- dos\n');
  const originHash = include.hashOf(origin);
  const outcome = include.noteOutcome(originHash, text('- [x] uno\n- dos\n'), text('- uno\n- dos\n- tres\n'), origin);
  check('J12 con la copia de origen, lo que cambió en los dos lados se junta',
    outcome.verdict === 'merge' && outcome.content?.toString('utf8') === '- [x] uno\n- dos\n- tres\n');
  // Con la principal como origen, juntar daría la rama entera y pisaría lo de la principal: tiene que chocar.
  check('J13 una copia que no es la de esa huella no se usa: choca, como antes',
    include.noteVerdict(originHash, text('- [x] uno\n- dos\n'), text('- uno\n- dos\n- tres\n'), text('- uno\n- dos\n- tres\n')) === 'conflict');
  check('J14 si juntas dan la principal, no hay nada que traer',
    include.noteVerdict(originHash, text('- [x] uno\n- dos\n'), text('- [x] uno\n- dos\n- tres\n'), origin) === 'unchanged');
  const asked = { branch: include.hashOf(text('- [x] rama\n')), main: include.hashOf(text('- principal\n')) };
  check('J14b pedida al agente: si la principal cambió y la rama no, la juntó; si no, se sigue preguntando',
    include.noteVerdict(originHash, text('- [x] rama\n'), text('- juntas\n'), null, asked) === 'resolved' &&
      include.noteVerdict(originHash, text('- [x] rama\n'), text('- principal\n'), null, asked) === 'conflict' &&
      include.noteVerdict(originHash, text('- [x] otra\n'), text('- juntas\n'), null, asked) === 'conflict');
  check('J15 se guarda la copia de una nota de texto, nunca de un .env, un binario ni algo enorme',
    keepsNoteBase('docs/a.md', text('a\n')) && keepsNoteBase('NOTAS.TXT', text('a\n')) && !keepsNoteBase('.env', text('A=1\n')) &&
      !keepsNoteBase('docs/clave.env', text('A=1\n')) && !keepsNoteBase('docs/a.md', Buffer.from([97, 0, 98])) &&
      !keepsNoteBase('docs/a.md', Buffer.alloc(NOTE_BASE_MAX_BYTES + 1, 97)));

  const basesDir = path.join(root, 'copias-j');
  const bases = new NoteBases(basesDir, { graceMs: 0 });
  await bases.save('a.md', text('hola\n'));
  await bases.save('b.md', text('chau\n'));
  await bases.save('.env', text('TOKEN=x\n'));
  const hola = include.hashOf(text('hola\n'));
  const chau = include.hashOf(text('chau\n'));
  await writeFile(path.join(basesDir, hola), 'cambiada\n');
  check('J16 una copia que alguien cambió no se usa, y una huella que no es una huella no se busca',
    (await bases.load(hola)) === null && (await bases.load('../worktrees.json')) === null && (await readdir(basesDir)).length === 2);
  await bases.save('a.md', text('hola\n'));
  await writeFile(path.join(basesDir, 'LEEME.txt'), 'no es una copia\n');
  await bases.prune(new Set([hola]));
  check('J17 se vuelve a guardar bien, y limpiar deja sólo las que se nombran, sin tocar lo demás',
    (await bases.load(hola))?.toString('utf8') === 'hola\n' && (await bases.load(chau)) === null && existsSync(path.join(basesDir, 'LEEME.txt')));
  const fresh = new NoteBases(basesDir);
  await fresh.save('c.md', text('recien\n'));
  await fresh.prune(new Set());
  check('J18 lo recién guardado no se limpia: una rama que se está creando todavía no está en el registro',
    (await fresh.load(include.hashOf(text('recien\n'))))?.toString('utf8') === 'recien\n');
  // Una copia vieja que otra rama nueva vuelve a necesitar: guardarla otra vez le renueva la fecha.
  const viejo = include.hashOf(text('compartida\n'));
  await fresh.save('d.md', text('compartida\n'));
  const anHourAgo = new Date(Date.now() - 3_600_000);
  await utimes(path.join(basesDir, viejo), anHourAgo, anHourAgo);
  await fresh.save('e.md', text('compartida\n'));
  await fresh.prune(new Set());
  check('J19 una copia que ya estaba y se vuelve a guardar tampoco se limpia enseguida',
    (await fresh.load(viejo))?.toString('utf8') === 'compartida\n');

  // Juntar otra vez sobre lo ya juntado (si no se llegó a anotar el origen nuevo, o alguien lo pasó a mano):
  // lo de la rama no se repite, en las formas de una nota que crece.
  const once = (base, main, branch) => join(base, join(base, main, branch) ?? '', branch);
  check('J20 juntar otra vez la bitácora y la lista da lo mismo: nada repetido',
    once('intro\nfin.\n', 'intro\nfin, alargado.\n', 'intro\nfin.\n\n## Nueva\n') === 'intro\nfin, alargado.\n\n## Nueva\n' &&
      once('- uno\n', '- uno\n- de la principal\n', '- uno\n- de la rama\n') === '- uno\n- de la principal\n- de la rama\n' &&
      join('- uno\n', '- uno\n- de la rama\n- de la principal\n', '- uno\n- de la rama\n') === '- uno\n- de la rama\n- de la principal\n');

  // Lo que pasó en un proyecto del usuario (06-12-2026): el agente de la rama escribió la misma línea en las dos
  // carpetas, y en la principal otras sesiones cambiaron y agregaron líneas pegadas a ella. Lo de la rama quedaba
  // adentro de un cambio más grande de la principal y se leía como choque: el diálogo pedía juntar algo ya junto.
  const indexBase = '- plan: sin aprobar\n- tope: viejo\n- otra: sin aprobar\n';
  const indexMain = '- plan: aprobado\n- nueva de la principal\n- tope: nuevo\n- otra: aprobada\n- de las dos\n- otra nueva\n';
  const indexBranch = '- plan: aprobado\n- tope: viejo\n- otra: sin aprobar\n- de las dos\n';
  check('J21 lo que la rama cambió y la principal ya tiene, adentro de un cambio suyo más grande, no choca: no hay nada que traer',
    join(indexBase, indexMain, indexBranch) === indexMain &&
      include.noteVerdict(include.hashOf(text(indexBase)), text(indexBranch), text(indexMain), text(indexBase)) === 'unchanged');
  const partBase = '# Índice\n\n- plan: sin aprobar\n- tope: viejo\n\n## Pendiente\n- revisar\n';
  const partMain = '# Índice\n\n- plan: aprobado\n- tope: nuevo\n\n## Pendiente\n- revisar\n';
  const partBranch = '# Índice\n\n- plan: aprobado\n- tope: viejo\n\n## Pendiente\n- revisar\n- de la rama\n';
  const partJoined = '# Índice\n\n- plan: aprobado\n- tope: nuevo\n\n## Pendiente\n- revisar\n- de la rama\n';
  const partOutcome = include.noteOutcome(include.hashOf(text(partBase)), text(partBranch), text(partMain), text(partBase));
  check('J22 y si la rama además escribió algo que la principal no tiene, eso se junta',
    join(partBase, partMain, partBranch) === partJoined && partOutcome.verdict === 'merge' && partOutcome.content?.toString('utf8') === partJoined);
  check('J23 lo de la rama que no está entero en la principal sigue chocando: otra versión, un reemplazo que va más allá, un borrado o sólo una línea en blanco',
    join('- plan: sin aprobar\n- tope: viejo\n', '- plan: aprobado\n- tope: nuevo\n', '- plan: en curso\n- tope: viejo\n') === null &&
      join('a\nb\nc\n', 'X\nY\nb\nc\n', 'X\nc\n') === null &&
      join('a\nb\nc\n', 'X\nY\nc\n', 'a\nc\n') === null &&
      join('a\nb\nc\n', 'X\n\nc\n', '\nb\nc\n') === null);
}

// ---------------------------------------------------------------------------
// D. El diálogo de quitar: un solo botón principal, y siempre hace algo
//    (21-10-2026)
// ---------------------------------------------------------------------------

{
  const plan = {
    id: 'w', branch: 'fix/comp', path: 'D:\\x', commands: [], uncommitted: [], uncommittedCount: 0, untracked: null, tabs: [],
    returning: [], merging: [], conflicts: [], inUse: false, deletesBranch: true, branchUnused: false, createdBranch: true,
  };
  check('D1 sin nada que frene, el botón quita', ui.removeAction(plan) === 'remove');
  check('D2 con algo que frena, el botón lo destraba: commitear, volver a intentar o juntar las notas',
    ui.removeAction({ ...plan, uncommitted: ['a.ts'], uncommittedCount: 1 }) === 'ask-commit' &&
      ui.removeAction({ ...plan, inUse: true }) === 'retry' &&
      ui.removeAction({ ...plan, conflicts: ['CHECKLIST.md'] }) === 'ask-notes' &&
      ui.removeAction({ ...plan, uncommittedCount: 1, conflicts: ['CHECKLIST.md'] }) === 'ask-commit');
  check('D3 qué pasa con la carpeta y con la rama, en cada caso',
    ui.removeFateText(plan).startsWith('Ya está integrada') &&
      ui.removeFateText({ ...plan, branchUnused: true }).startsWith('No tiene commits propios') &&
      ui.removeFateText({ ...plan, deletesBranch: false }).startsWith('Todavía no está integrada') &&
      ui.removeFateText({ ...plan, deletesBranch: false, createdBranch: false }).startsWith('La rama fix/comp ya existía'));
  const fromOld = shared.parseWorktreeRemovePlan(JSON.parse(JSON.stringify({ ...plan, returning: ['a.md'], merging: undefined, createdBranch: undefined })));
  const fromNew = shared.parseWorktreeRemovePlan({ ...plan, returning: ['a.md'], merging: ['a.md', 'otra.md'], createdBranch: false });
  check('D4 el plan de un servidor anterior: ninguna se junta y la rama es de la app; una que se junta tiene que volver',
    fromOld?.merging.length === 0 && fromOld.createdBranch === true &&
      JSON.stringify(fromNew?.merging) === JSON.stringify(['a.md']) && fromNew.createdBranch === false);
  const integratePlan = {
    id: 'w', branch: 'b', base: 'main', baseFolder: 'D:\\x', command: 'git merge --ff-only b', branchCommit: null, ahead: 1, behind: 0,
    files: [], fileCount: 0, review: null, tabs: [], localConflicts: [], branchUncommitted: 0, blocker: null,
  };
  check('D5 el plan de integrar sin notas (un servidor anterior) y con ellas',
    shared.parseWorktreeIntegratePlan(integratePlan)?.notes === null &&
      JSON.stringify(shared.parseWorktreeIntegratePlan({ ...integratePlan, notes: { returning: ['a.md'], conflicts: [] } })?.notes) ===
        JSON.stringify({ returning: ['a.md'], merging: [], resolved: [], conflicts: [] }));
  check('D6 lo que integrar dice de las notas viaja, y sin ellas no aparece',
    shared.parseWorktreeIntegrateOutcome({ commits: 1, base: 'main' })?.notes === undefined &&
      JSON.stringify(shared.parseWorktreeIntegrateOutcome({ commits: 1, base: 'main', notes: { returned: 2, stayed: ['a.md'] } })?.notes) ===
        JSON.stringify({ returned: 2, stayed: ['a.md'] }));
  check('D7 el pedido de commitear nombra los archivos y cuántos más hay, no sube nada y deja como está lo que sobra (23-10-2026)',
    review.commitPrompt(['a.ts', 'b.ts'], 5).includes('a.ts, b.ts and 3 more') && review.commitPrompt(['a.ts'], 1).includes("Don't push") &&
      !review.commitPrompt(['a.ts'], 1).includes('more') && review.commitPrompt(['a.ts'], 1).includes('leave it as it is') &&
      !review.commitPrompt(['a.ts'], 1).includes('discarded'));

  // Los archivos nuevos que se pueden perder (23-10-2026).
  const stampA = 'a'.repeat(64);
  const fresh = { ...plan, uncommitted: ['.scratch/'], uncommittedCount: 1, untracked: { files: 37, bytes: 95_700_000, stamp: stampA, blocked: null } };
  const blockedBy = (blocked) => ({ ...fresh, untracked: { files: 0, bytes: 0, stamp: null, blocked } });
  check('D8 sólo archivos nuevos: el botón sigue siendo commitearlos, y al lado se ofrece perderlos; con un versionado o algo que lo impide, no',
    ui.removeAction(fresh) === 'ask-commit' && ui.offersDiscardFiles(fresh, null) &&
      !ui.offersDiscardFiles({ ...fresh, untracked: null }, null) && !ui.offersDiscardFiles(plan, null) &&
      !ui.offersDiscardFiles(blockedBy('nested-repo'), null) && ui.removeAction(blockedBy('too-many')) === 'ask-commit');
  check('D9 elegido perderlos, sigue lo que falta: quitar, otro programa o las notas; con otra huella, se vuelve a preguntar',
    ui.removeAction(fresh, stampA) === 'remove' && !ui.offersDiscardFiles(fresh, stampA) &&
      ui.removeAction({ ...fresh, inUse: true }, stampA) === 'retry' &&
      ui.removeAction({ ...fresh, conflicts: ['CHECKLIST.md'] }, stampA) === 'ask-notes' &&
      ui.removeAction(fresh, 'b'.repeat(64)) === 'ask-commit' && ui.offersDiscardFiles(fresh, 'b'.repeat(64)));
  const one = { ...fresh, untracked: { ...fresh.untracked, files: 1, bytes: 12 } };
  check('D10 lo que dice de los archivos nuevos: cuántos y cuánto pesan, que se pierden, o por qué no se pueden perder desde acá',
    ui.untrackedText(fresh, null) ===
      'Tiene 37 archivos nuevos sin commit (91.3 MB). Si son trabajo, pídele al agente que los commitee; si no, puedes quitar la rama y perderlos:' &&
      ui.untrackedText(one, null).startsWith('Tiene 1 archivo nuevo sin commit (12 B). Si es trabajo') &&
      ui.untrackedText(fresh, stampA) === 'Se pierden con la rama:' && ui.untrackedText({ ...fresh, untracked: null }, null) === null &&
      ui.untrackedText(blockedBy('too-many'), null).startsWith('Tiene más de 20000 archivos nuevos sin commit: demasiados') &&
      ui.untrackedText(blockedBy('nested-repo'), null).includes('adentro hay un repositorio de git') &&
      ui.untrackedText(blockedBy('copied'), null).includes('se copió de la carpeta principal'),
    `${ui.untrackedText(fresh, null)} / ${ui.untrackedText(one, null)} / ${ui.untrackedText(blockedBy('too-many'), null)}`);
  check('D11 el plan: lo de los archivos nuevos viaja; de un servidor anterior, mal formado o sin nada sin commit, no se ofrece',
    shared.parseWorktreeRemovePlan(JSON.parse(JSON.stringify(fresh)))?.untracked?.stamp === stampA &&
      shared.parseWorktreeRemovePlan({ ...fresh, untracked: undefined })?.untracked === null &&
      shared.parseWorktreeRemovePlan({ ...fresh, untracked: { ...fresh.untracked, stamp: 'main' } })?.untracked === null &&
      shared.parseWorktreeRemovePlan({ ...fresh, uncommitted: [], uncommittedCount: 0 })?.untracked === null);
  const parsedBlock = shared.parseWorktreeRemovePlan(JSON.parse(JSON.stringify(blockedBy('nested-repo'))))?.untracked;
  check('D11b lo que impide perderlos viaja sin huella; uno que no se conoce no se ofrece',
    parsedBlock?.blocked === 'nested-repo' && parsedBlock.stamp === null &&
      shared.parseWorktreeRemovePlan({ ...fresh, untracked: { files: 0, bytes: 0, stamp: stampA, blocked: 'otro' } })?.untracked === null &&
      shared.parseWorktreeRemovePlan({ ...fresh, untracked: { files: 0, bytes: 0, stamp: stampA, blocked: 'copied' } })?.untracked?.stamp === null);
  check('D12 cuántos archivos se perdieron viaja, y un servidor anterior no lo manda: 0',
    shared.parseWorktreeRemoveOutcome({ branchDeleted: true, returned: 0, discarded: 0 })?.discardedFiles === 0 &&
      shared.parseWorktreeRemoveOutcome({ branchDeleted: true, returned: 0, discarded: 0, discardedFiles: 6 })?.discardedFiles === 6);
}

// ---------------------------------------------------------------------------
// O. Quién tiene la carpeta (23-10-2026)
// ---------------------------------------------------------------------------

{
  const line = JSON.stringify({
    complete: true,
    ms: 12,
    holders: [
      { pid: 11, name: 'Code.exe', description: 'Visual Studio Code' },
      { pid: process.pid, name: 'node.exe', description: 'Node.js JavaScript Runtime' },
      { pid: 11, name: 'Code.exe', description: 'Visual Studio Code' },
      { pid: 0, name: 'x.exe', description: null },
      { pid: 12, name: '', description: null },
      { pid: 13, name: 'node.exe', description: '   ' },
    ],
  });
  const parsed = parseHoldersOutput(`ruido de PowerShell\r\n${line}\r\n`, process.pid);
  check('O1 la salida del guion: sin este servidor, sin repetidos y sin lo que no tiene la forma',
    parsed?.complete === true && parsed.self === true &&
      JSON.stringify(parsed.holders) ===
        JSON.stringify([{ pid: 11, name: 'Code.exe', description: 'Visual Studio Code' }, { pid: 13, name: 'node.exe', description: null }]),
    JSON.stringify(parsed));
  const many = JSON.stringify({ complete: false, ms: 4_001, holders: Array.from({ length: 20 }, (_, i) => ({ pid: 100 + i, name: 'a.exe', description: null })) });
  check('O2 con tope, y lo que no se entiende es null',
    parseHoldersOutput(many, 1)?.holders.length === shared.WORKTREE_HOLDERS_MAX && parseHoldersOutput(many, 1)?.complete === false &&
      parseHoldersOutput('', 1) === null && parseHoldersOutput('{"complete":true,"holders":{}}', 1) === null &&
      parseHoldersOutput('{"complete":tru', 1) === null);
  const decoded = (script) => Buffer.from(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/.exec(script)?.[1] ?? '', 'base64').toString('utf8');
  const tricky = "D:\\Carlos\u2019 'x' $(y)\\rama";
  const script = holdersScript(tricky);
  check('O3 la ruta va en base64, larga y entera: ninguna comilla de su nombre entra al guion',
    decoded(script) === `\\\\?\\${tricky}` && !script.includes('Carlos') && decoded(holdersScript('\\\\srv\\share\\x')) === '\\\\?\\UNC\\srv\\share\\x',
    decoded(script));
  // PowerShell lee la entrada con la página de códigos de la consola: una tilde en el C# lo rompería.
  check('O3b el guion va sólo en ASCII', /^[\x00-\x7f]*$/.test(script), [...script].filter((c) => c > '\x7f').join(''));

  const base = {
    id: 'w', branch: 'b', path: 'D:\\x', commands: [], uncommitted: [], uncommittedCount: 0, untracked: null, tabs: [], returning: [],
    merging: [], resolved: [], conflicts: [], inUse: true, holders: [], deletesBranch: false, branchUnused: false, createdBranch: true,
  };
  const code = { pid: 1234, name: 'Code.exe', description: 'Visual Studio Code' };
  check('O4 sin saber quién, la frase de antes; con uno, lo nombra con su ejecutable y su PID',
    ui.inUseText(base) === 'Otro programa tiene la carpeta abierta (un editor, un servidor de desarrollo). Ciérralo y vuelve a intentarlo.' &&
      ui.inUseText({ ...base, holders: [code] }) === 'Visual Studio Code (Code.exe, PID 1234) tiene la carpeta abierta. Ciérralo y vuelve a intentarlo.',
    ui.inUseText({ ...base, holders: [code] }));
  const two = ui.inUseText({ ...base, holders: [code, { ...code, pid: 99 }, { pid: 7, name: 'node.exe', description: 'node' }] });
  check('O5 los procesos de un mismo programa van juntos, y una descripción que repite el ejecutable no se dice',
    two === 'Visual Studio Code (Code.exe, PID 1234 y 99) y node.exe (PID 7) tienen la carpeta abierta. Ciérralos y vuelve a intentarlo.', two);
  const travels = (extra) => shared.parseWorktreeRemovePlan(JSON.parse(JSON.stringify({ ...base, ...extra })));
  check('O6 quién tiene la carpeta viaja; de un servidor anterior, sin estar en uso o mal formado, nadie',
    JSON.stringify(travels({ holders: [code, { pid: -1, name: 'x.exe' }, { pid: 5, name: 'y.exe', description: 'Y' }] })?.holders) ===
      JSON.stringify([code, { pid: 5, name: 'y.exe', description: 'Y' }]) &&
      travels({ holders: undefined })?.holders.length === 0 && travels({ inUse: false, holders: [code] })?.holders.length === 0 &&
      travels({ holders: 'Code.exe' })?.holders.length === 0);

  // Un cmd.exe o un PowerShell dicen también qué corren, junto al PID y sin traducir (16-12-2026).
  const shell = { pid: 23012, name: 'cmd.exe', description: 'Procesador de comandos de Windows' };
  const runsOf = (runs) => shared.parseWorktreeHolder({ ...shell, runs })?.runs;
  check('O7 lo que corre viaja sin repetidos, sin lo que no se entiende y con tope; sin nada, no está',
    JSON.stringify(runsOf(['postgres.exe', ' POSTGRES.EXE ', '', 7, null, 'x'.repeat(256), 'a.exe', 'b.exe', 'c.exe'])) ===
      JSON.stringify(['postgres.exe', 'a.exe', 'b.exe']) &&
      runsOf([]) === undefined && runsOf('postgres.exe') === undefined && runsOf(undefined) === undefined &&
      !('runs' in (shared.parseWorktreeHolder(shell) ?? {})) &&
      JSON.stringify(travels({ holders: [{ ...shell, runs: ['postgres.exe'] }] })?.holders) === JSON.stringify([{ ...shell, runs: ['postgres.exe'] }]),
    JSON.stringify(runsOf(['postgres.exe', ' POSTGRES.EXE ', '', 7, null, 'x'.repeat(256), 'a.exe', 'b.exe', 'c.exe'])));
  const postgres = ui.inUseText({ ...base, holders: [{ ...shell, runs: ['postgres.exe'] }] });
  const shells = ui.inUseText({
    ...base,
    holders: [{ ...shell, runs: ['postgres.exe', 'adb.exe'] }, { ...shell, pid: 40 }, { pid: 7, name: 'pwsh.exe', description: null, runs: ['node.exe'] }],
  });
  check('O8 el diálogo pone lo que corre junto a su PID, también en un grupo y sin descripción',
    postgres === 'Procesador de comandos de Windows (cmd.exe, PID 23012 - postgres.exe) tiene la carpeta abierta. Ciérralo y vuelve a intentarlo.' &&
      shells === 'Procesador de comandos de Windows (cmd.exe, PID 23012 - postgres.exe, adb.exe y 40) y pwsh.exe (PID 7 - node.exe) tienen la carpeta abierta. Ciérralos y vuelve a intentarlo.',
    `${postgres} / ${shells}`);
}

// ---------------------------------------------------------------------------
// E. El protocolo
// ---------------------------------------------------------------------------

{
  const create = shared.parseClientMessage(JSON.stringify({ type: 'worktree.create', requestId: 'r', source: { kind: 'project', projectKey: 'k' }, branch: 'b', base: 'main', mode: 'new', copyNotes: true, agent: 'no-existe' }));
  check('E1 una CLI desconocida se conserva para rechazarla', create?.type === 'worktree.create' && create.unsupportedAgent === 'no-existe' && create.agent === undefined);
  const withPath = shared.parseClientMessage(JSON.stringify({ type: 'worktree.inspect', requestId: 'r', source: { kind: 'path', path: 'C:\\x' } }));
  check('E2 un pedido no puede nombrar una ruta', withPath === null);
  const rows = shared.parseServerMessage(JSON.stringify({ type: 'worktree.rows', terminalId: 't', rows: [{ path: 'D:\\x', branch: 'b', id: null, base: 'main', isCurrent: false, isMain: false, changes: 1, ahead: 2, integrated: false }, { nada: true }] }));
  check('E3 una fila que no se entiende se descarta sola', rows?.type === 'worktree.rows' && rows.rows.length === 1 && rows.rows[0].ahead === 2);
  const descriptor = shared.parseTerminalDescriptor({ terminalId: 't', kind: 'agent', agent: 'claude-code', cwd: 'D:\\x', sessionId: 's', label: '', resumed: false, createdAt: 0, alive: true });
  check('E4 un servidor anterior no manda la rama: null', descriptor?.worktree === null);

  // Hito 49: los pedidos nombran la rama por su id, y sólo `changesDiff` una ruta, que el servidor valida.
  const review = shared.parseClientMessage(JSON.stringify({ type: 'worktree.requestReview', requestId: 'r', worktreeId: 'w', agent: 'no-existe', label: 'x', path: 'C:\\x' }));
  check('E5 pedir revisión con una CLI desconocida se conserva para rechazarla, y nada más viaja',
    review?.type === 'worktree.requestReview' && review.unsupportedAgent === 'no-existe' &&
      JSON.stringify(Object.keys(review).sort()) === JSON.stringify(['agent', 'requestId', 'type', 'unsupportedAgent', 'worktreeId']));
  const simple = ['worktree.changes', 'worktree.planReview', 'worktree.sendReview', 'worktree.catchUp', 'worktree.askCommit', 'worktree.planIntegrate', 'worktree.integrate'];
  check('E6 los pedidos del hito 49 con id y sin él',
    simple.every((type) => shared.parseClientMessage(JSON.stringify({ type, requestId: 'r', worktreeId: 'w' }))?.type === type &&
      shared.parseClientMessage(JSON.stringify({ type, requestId: 'r' })) === null) &&
      shared.parseClientMessage(JSON.stringify({ type: 'worktree.changesDiff', requestId: 'r', worktreeId: 'w' })) === null);
  const oldRow = shared.parseWorktreeRow({ path: 'D:\\x', branch: 'b', id: 'w', base: 'main', isCurrent: false, isMain: false, changes: 0, ahead: 1, integrated: false });
  check('E7 una fila de un servidor del hito 48: sin base, choque, avisos ni revisión',
    oldRow?.behind === null && oldRow.merge === null && oldRow.overlaps.length === 0 && oldRow.review === null);
  const badReview = shared.parseWorktreeRow({ ...oldRow, review: { agent: 'codex', state: 'otro', requestedAt: 0 } });
  check('E8 una revisión con un estado que no se conoce se descarta, la fila no', badReview !== null && badReview.review === null);
  const prefill = shared.parseServerMessage(JSON.stringify({ type: 'composer.prefill', terminalId: 't', text: 'x', reason: 'requested', pasted: ['notas'] }));
  const badPrefill = shared.parseServerMessage(JSON.stringify({ type: 'composer.prefill', terminalId: 't', text: 'x', reason: 'requested', pasted: [1] }));
  check('E9 las fichas de un prellenado viajan, y una que no es texto lo invalida', JSON.stringify(prefill?.pasted) === JSON.stringify(['notas']) && badPrefill === null);
  check('E10 un descriptor sin la marca de revisión no es de revisión', descriptor?.review === false);
  const commit = 'c'.repeat(40);
  const integrate = shared.parseClientMessage(JSON.stringify({ type: 'worktree.integrate', requestId: 'r', worktreeId: 'w', branchCommit: commit }));
  check('E11 integrar lleva la punta que vio el plan, y una que no es un commit lo invalida',
    integrate?.type === 'worktree.integrate' && integrate.branchCommit === commit &&
      shared.parseClientMessage(JSON.stringify({ type: 'worktree.integrate', requestId: 'r', worktreeId: 'w', branchCommit: 'main' })) === null);
  const answered = shared.parseServerMessage(JSON.stringify({ type: 'composer.prefill', terminalId: 't', text: 'x', reason: 'requested', requestId: 'r' }));
  const oldPlan = shared.parseWorktreeIntegratePlan({
    id: 'w', branch: 'b', base: 'main', baseFolder: 'D:\\x', command: 'git merge --ff-only b', ahead: 1, behind: 0, files: ['a'], fileCount: 1,
    review: null, tabs: [], localConflicts: [], branchUncommitted: 0, blocker: null,
  });
  check('E12 el prellenado dice a qué pedido contesta, y el plan de un servidor anterior no trae la punta',
    answered?.type === 'composer.prefill' && answered.requestId === 'r' && oldPlan !== null && oldPlan.branchCommit === null);
  const removeMessage = (extra) =>
    shared.parseClientMessage(JSON.stringify({ type: 'worktree.remove', requestId: 'r', worktreeId: 'w', discardConflicts: false, ...extra }));
  const malformed = [removeMessage({ discardUntracked: 'main' }), removeMessage({ discardUntracked: 1 })];
  check('E13 quitar lleva la huella de los archivos nuevos que vio el plan; una que no es una huella cuenta como ausente (23-10-2026)',
    removeMessage({ discardUntracked: 'c'.repeat(64) })?.discardUntracked === 'c'.repeat(64) &&
      removeMessage({})?.type === 'worktree.remove' && !('discardUntracked' in removeMessage({})) &&
      malformed.every((message) => message?.type === 'worktree.remove' && message.requestId === 'r' && !('discardUntracked' in message)));
}

// ---------------------------------------------------------------------------
// M. Pasar una conversación a una rama aparte (hito 54)
// ---------------------------------------------------------------------------

{
  const moveRepo = await makeRepo('mudanza');
  // Dos cambios sin commit en la carpeta de donde sale: uno de git y uno nuevo.
  await appendFile(path.join(moveRepo, 'README.md'), 'cambio\n');
  await writeFile(path.join(moveRepo, 'otro.ts'), 'export {};\n');
  const moveStore = new WorktreeStore(path.join(root, 'appdata', 'worktrees-mudanza.json'));
  await moveStore.load();
  const events = [];
  let blocker = null;
  let beforePrepare = null;
  const tabs = [];
  /*
    Como `TerminalRegistry.relocate`, que carga node-pty y aca no se importa:
    cierra la CLI, arma la carpeta, muda la pestaña y la vuelve a abrir; si
    armar la carpeta falla, la vuelve a abrir donde estaba. Que el de verdad
    haga eso en ese orden lo mira MV14, en su código.
  */
  const moveRegistry = {
    async open() {
      throw new Error('pasar una conversación no abre pestañas');
    },
    list: () => [...tabs],
    get: (terminalId) => tabs.find((tab) => tab.terminalId === terminalId) ?? null,
    async relocate(terminalId, prepare) {
      const tab = tabs.find((candidate) => candidate.terminalId === terminalId);
      if (tab === undefined) return null;
      if (tab.alive) events.push('cerró');
      let cwd;
      try {
        await beforePrepare?.();
        cwd = await prepare();
      } catch (error) {
        if (tab.alive) events.push('abrió donde estaba');
        throw error;
      }
      tab.cwd = cwd;
      events.push('mudó');
      if (tab.alive) events.push('abrió en la rama');
      return tab;
    },
  };
  const moveService = new WorktreeService({
    store: moveStore,
    registry: moveRegistry,
    projectCwd: () => null,
    findSession: () => null,
    moveBlocker: () => blocker,
  });
  const tabOf = (terminalId, extra = {}) => ({
    terminalId, kind: 'agent', agent: 'claude-code', cwd: moveRepo, sessionId: `conv-${terminalId}`, label: '', resumed: false,
    createdAt: 0, alive: true, exitCode: null, sleeping: false, launchedAt: 1, worktree: null, review: false, ...extra,
  });
  tabs.push(tabOf('m1'), tabOf('m-sin-conv', { sessionId: '' }), tabOf('m-consola', { kind: 'shell', agent: null }));
  const errorKey = async (run) => {
    try {
      await run();
      return 'no falló';
    } catch (error) {
      return error instanceof WorktreeError ? error.text.key : String(error);
    }
  };
  const request = (extra = {}) => ({ terminalId: 'm1', branch: 'mudada', base: 'main', mode: 'new', copyNotes: true, askChanges: true, ...extra });
  const branches = () => git(moveRepo, 'branch', '--list').split('\n').map((line) => line.replace(/^[*+]?\s*/, '').trim()).filter(Boolean);

  const inspected = await moveService.inspect({ kind: 'terminal', terminalId: 'm1' });
  check('MV0 desde la pestaña, lo sin commit de su carpeta, que es lo que no viaja solo',
    inspected.sourceChanges === 2 && inspected.mainChanges === 2, `${inspected.sourceChanges} ${inspected.mainChanges}`);
  const fromProject = await service.inspect({ kind: 'project', projectKey: 'proyecto' });
  check('MV0 desde un proyecto no hay pestaña: null', fromProject.sourceChanges === null);

  const blockedKeys = [];
  for (const reason of ['busy', 'waiting', 'pending']) {
    blocker = reason;
    blockedKeys.push(await errorKey(() => moveService.move(request())));
  }
  blocker = null;
  check('MV1 con el agente trabajando, la CLI esperando o algo esperando al agente, no se cierra nada ni se crea nada',
    JSON.stringify(blockedKeys) === JSON.stringify(['worktreeMoveBusy', 'worktreeMoveWaiting', 'worktreeMovePending']) &&
      events.length === 0 && !branches().includes('mudada'),
    `${blockedKeys.join(' ')} / ${events.join(' ')}`);
  const unavailable = [
    await errorKey(() => moveService.move(request({ terminalId: 'm-sin-conv' }))),
    await errorKey(() => moveService.move(request({ terminalId: 'm-consola' }))),
    await errorKey(() => moveService.move(request({ terminalId: 'no-existe' }))),
  ];
  check('MV2 sin conversación, una consola o una pestaña que no está: no se puede', unavailable.every((key) => key === 'worktreeMoveUnavailable'), unavailable.join(' '));
  const invalid = [
    await errorKey(() => moveService.move(request({ branch: 'main' }))),
    await errorKey(() => moveService.move(request({ branch: 'a..b' }))),
    await errorKey(() => moveService.move(request({ base: 'no-existe' }))),
  ];
  check('MV3 lo que no se puede crear dice por qué antes de cerrar la CLI',
    JSON.stringify(invalid) === JSON.stringify(['worktreeBranchExists', 'worktreeBranchInvalid', 'worktreeBaseMissing']) && events.length === 0,
    `${invalid.join(' ')} / ${events.join(' ')}`);

  // Falla al armar la carpeta (alguien la creó en el medio): la pestaña queda donde estaba, con su CLI.
  const stolen = worktreeFolderFor(path.resolve(moveRepo), 'robada');
  beforePrepare = async () => {
    await mkdir(stolen, { recursive: true });
    await writeFile(path.join(stolen, 'ocupado.txt'), 'x');
  };
  const stolenKey = await errorKey(() => moveService.move(request({ branch: 'robada' })));
  beforePrepare = null;
  check('MV4 si crear la rama falla con la CLI ya cerrada, vuelve a abrirse donde estaba y no queda anotada',
    stolenKey === 'worktreeGitFailed' && JSON.stringify(events) === JSON.stringify(['cerró', 'abrió donde estaba']) &&
      tabs[0].cwd === moveRepo && moveStore.list().length === 0,
    `${stolenKey} / ${events.join(' ')}`);
  events.length = 0;

  const moved = await moveService.move(request());
  const movedFolder = worktreeFolderFor(path.resolve(moveRepo), 'mudada');
  check('MV5 la misma pestaña pasa a la carpeta de la rama: cierra la CLI, crea la rama y la vuelve a abrir ahí',
    moved.terminal.terminalId === 'm1' && moved.terminal.cwd === movedFolder &&
      JSON.stringify(events) === JSON.stringify(['cerró', 'mudó', 'abrió en la rama']) && existsSync(path.join(movedFolder, 'CLAUDE.md')),
    `${moved.terminal.cwd} / ${events.join(' ')}`);
  const record = moveStore.byPath(movedFolder);
  check('MV6 la conversación queda anotada en el registro de la rama, y la barra la busca ahí',
    record?.movedSessions.length === 1 && record.movedSessions[0].agent === 'claude-code' && record.movedSessions[0].sessionId === 'conv-m1' &&
      moveStore.movedTo('claude-code', 'conv-m1') === movedFolder && new WorktreeLinks(moveStore).movedTo('claude-code', 'conv-m1') === movedFolder &&
      moveStore.movedTo('claude-code', 'otra') === null && moveStore.movedTo('codex', 'conv-m1') === null,
    JSON.stringify(record?.movedSessions));
  check('MV7 el pedido nombra lo que quedó sin commit allá, y le exige que todo lo del archivo sea suyo para deshacerlo',
    moved.text !== null && moved.text.includes('README.md') && moved.text.includes('otro.ts') && moved.text.includes(path.resolve(moveRepo)) &&
      moved.text.includes('undo a change only if everything that changed in that file is yours') && !moved.text.includes('commit them'),
    String(moved.text));
  // Dónde está lo que git ignora va primero, y siempre (01-12-2026): después, lo sin commit.
  const moveMain = path.resolve(moveRepo);
  check('MV7 antes dice de qué carpeta viene, que es la principal, y que lo que git ignora está ahí',
    moved.text.startsWith(`You were moved to this branch folder from \`${moveMain}\`, the project's main folder: files that git ignores and aren't here (such as .env or local docs) are there. Use them from there when you need them.\n\n`) &&
      moved.text.indexOf('uncommitted changes') > moved.text.indexOf('when you need them') && moved.text.endsWith('\n\n'),
    JSON.stringify(moved.text));
  check('MV8 la carpeta de donde salió no se tocó: sus cambios siguen ahí', git(moveRepo, 'status', '--porcelain').includes('README.md') &&
    existsSync(path.join(moveRepo, 'otro.ts')));

  // Una segunda mudanza, sin pedido, desde la rama a otra: la última es la que vale.
  events.length = 0;
  const again = await moveService.move(request({ branch: 'segunda', base: 'mudada', askChanges: false }));
  const secondFolder = worktreeFolderFor(path.resolve(moveRepo), 'segunda');
  check('MV9 desde una rama aparte también se puede', again.terminal.cwd === secondFolder && moveStore.movedTo('claude-code', 'conv-m1') === secondFolder);
  check('MV9 sin el pedido queda sólo dónde está todo: la rama de la que viene y la principal, que no es esa',
    again.text === `You were moved to this branch folder from \`${movedFolder}\`. The project's main folder is \`${moveMain}\`: files that git ignores and aren't here (such as .env or local docs) are there. Use them from there when you need them.\n\n`,
    JSON.stringify(again.text));
  const sourceAfter = await moveService.inspect({ kind: 'terminal', terminalId: 'm1' });
  check('MV10 desde una rama aparte, lo sin commit es el de su carpeta, no el de la principal',
    sourceAfter.sourceChanges === 0 && sourceAfter.mainChanges === 2, `${sourceAfter.sourceChanges} ${sourceAfter.mainChanges}`);

  // Lo que se guarda: viaja ida y vuelta, lo mal formado se descarta, un registro anterior no tiene ninguna.
  const saved = parseWorktreesState(await readFile(path.join(root, 'appdata', 'worktrees-mudanza.json'), 'utf8'));
  const savedRecord = saved.find((candidate) => candidate.branch === 'segunda');
  const old = { ...savedRecord };
  delete old.movedSessions;
  const parsedOld = parseWorktreesState(JSON.stringify({ version: 1, worktrees: [old] }));
  const parsedBad = parseWorktreesState(JSON.stringify({
    version: 1,
    worktrees: [{ ...savedRecord, movedSessions: [{ agent: 'no-existe', sessionId: 'x', movedAt: 1 }, { agent: 'codex', sessionId: '', movedAt: 1 }, { agent: 'pi', sessionId: 'p', movedAt: 2 }] }],
  }));
  check('MV11 la anotación se guarda; un registro anterior no tiene ninguna; una mal formada se descarta sola',
    savedRecord?.movedSessions.length === 1 && parsedOld[0]?.movedSessions.length === 0 &&
      JSON.stringify(parsedBad[0]?.movedSessions) === JSON.stringify([{ agent: 'pi', sessionId: 'p', movedAt: 2 }]));

  // La regla de cuándo se puede, la misma en el servidor y en el diálogo.
  check('MV12 trabajando, esperando o con algo pendiente no; libre, sin CLI o sin saber, sí',
    shared.worktreeMoveBlock('busy', false) === 'busy' && shared.worktreeMoveBlock('waiting', false) === 'waiting' &&
      shared.worktreeMoveBlock('idle', true) === 'pending' && shared.worktreeMoveBlock('idle', false) === null &&
      shared.worktreeMoveBlock('offline', false) === null && shared.worktreeMoveBlock(null, false) === null);
  check('MV12 el diálogo lo dice con el texto del servidor, y la base viene en la rama de la carpeta de la pestaña',
    ui.moveBlockText(null) === null && ui.moveBlockText('busy')?.includes('trabajando') === true &&
      ui.moveDefaultBase(inspected, 'main') === 'main' && ui.moveDefaultBase(inspected, 'no-esta') === 'main' &&
      ui.moveDefaultBase({ ...inspected, branches: [{ name: 'main', checkedOut: true }, { name: 'otra', checkedOut: false }] }, 'otra') === 'otra');

  // Cuándo se ofrece el botón: en la barra del hilo y en Cambios, por la pestaña;
  // en la fila de la barra de proyectos (29-10-2026), sólo si está abierta en una.
  // Hito 70: disponible también para CLIs sin moveToWorktree (pasan por continuación), salvo pestañas readOnly.
  const rowRepo = { mainCwd: 'D:\\p', branch: 'main', linked: false };
  const agentTab = { terminalId: 'a', kind: 'agent', agent: 'claude-code', sessionId: 's1', worktree: rowRepo };
  const agyTab = { terminalId: 'b', kind: 'agent', agent: 'antigravity', sessionId: 's2', worktree: rowRepo };
  const rowTabs = [
    agentTab,
    agyTab,
    { terminalId: 'c', kind: 'agent', agent: 'claude-code', sessionId: 's3', worktree: null },
    { terminalId: 'd', kind: 'shell', agent: null, sessionId: '', worktree: rowRepo },
    { terminalId: 'e', kind: 'agent', agent: 'antigravity', sessionId: 's4', worktree: rowRepo, readOnly: true },
  ];
  check('MV17 la pestaña: de agente, con conversación, en un repo de git y no readOnly (también Antigravity/Pi)',
    ui.canMoveToBranch(agentTab) && ui.canMoveToBranch(agyTab) &&
      !ui.canMoveToBranch({ ...agentTab, sessionId: '' }) && !ui.canMoveToBranch({ ...agentTab, worktree: null }) &&
      !ui.canMoveToBranch(rowTabs[3]) && !ui.canMoveToBranch(rowTabs[4]));
  check('MV17 la fila: la pestaña de esa conversación, y nada si está cerrada, no está en un repo o es readOnly',
    ui.moveTabOf(rowTabs, { agent: 'claude-code', sessionId: 's1' })?.terminalId === 'a' &&
      ui.moveTabOf(rowTabs, { agent: 'antigravity', sessionId: 's2' })?.terminalId === 'b' &&
      ui.moveTabOf(rowTabs, { agent: 'claude-code', sessionId: 'cerrada' }) === null &&
      ui.moveTabOf(rowTabs, { agent: 'claude-code', sessionId: 's3' }) === null &&
      ui.moveTabOf(rowTabs, { agent: 'antigravity', sessionId: 's4' }) === null &&
      ui.moveTabOf(rowTabs, { agent: 'codex', sessionId: 's1' }) === null);

  // Hito 70: moveByContinue para CLIs sin moveToWorktree (Antigravity, Pi).
  const agyMoveTab = { terminalId: 'ag1', kind: 'agent', agent: 'antigravity', cwd: moveMain, sessionId: 'agy-s1', label: 'Prueba agy', resumed: false, createdAt: 1, alive: true, exitCode: null, sleeping: false, launchedAt: 1, worktree: null, review: false };
  const roMoveTab = { ...agyMoveTab, terminalId: 'ag-ro', readOnly: true };
  let agyBlock = null;
  const agyService = new WorktreeService({
    store: moveStore,
    registry: {
      open: async () => { throw new Error('moveByContinue no llama registry.open directo'); },
      list: () => [agyMoveTab, roMoveTab],
      get: (id) => (id === 'ag1' ? agyMoveTab : id === 'ag-ro' ? roMoveTab : null),
    },
    projectCwd: () => null,
    findSession: () => null,
    moveBlocker: () => agyBlock,
  });
  // Con agente trabajando: frena antes de llamar continueInto y no crea nada.
  agyBlock = 'busy';
  let continueCalled = 0;
  let blockedKey = '';
  try {
    await agyService.moveByContinue(
      { terminalId: 'ag1', branch: 'agy-ocupada', base: 'main', mode: 'new', copyNotes: false, askChanges: true },
      async () => { continueCalled += 1; return 'ok'; },
    );
  } catch (error) {
    blockedKey = error instanceof WorktreeError ? error.text.key : String(error);
  }
  check('MV70 con el agente trabajando frena antes de leer transcript ni crear rama',
    blockedKey === 'worktreeMoveBusy' && continueCalled === 0 && !existsSync(worktreeFolderFor(moveMain, 'agy-ocupada')),
    `${blockedKey} ${continueCalled}`);
  agyBlock = null;

  // Pestaña readOnly se rechaza.
  let roKey = '';
  try {
    await agyService.moveByContinue(
      { terminalId: 'ag-ro', branch: 'agy-ro', base: 'main', mode: 'new', copyNotes: false, askChanges: false },
      async () => 'ok',
    );
  } catch (error) {
    roKey = error instanceof WorktreeError ? error.text.key : String(error);
  }
  check('MV70 una pestaña de solo lectura no se puede pasar a una rama', roKey === 'worktreeMoveUnavailable', roKey);

  // Si continueInto falla antes de llamar prepare (p. ej. sin turnos), no crea el worktree.
  const noBranchRes = await agyService.moveByContinue(
    { terminalId: 'ag1', branch: 'agy-sin-turnos', base: 'main', mode: 'new', copyNotes: false, askChanges: false },
    async () => ({ ok: false }),
  );
  check('MV70 si la continuacion falla antes de prepare no crea la rama',
    noBranchRes.ok === false && !existsSync(worktreeFolderFor(moveMain, 'agy-sin-turnos')));

  // Camino feliz con cambios sin commit (modificado + nuevo untracked): crea la rama, entrega movedPrompt con esos archivos y NO anota movedSessions.
  await writeFile(path.join(moveMain, 'borrador-nuevo.md'), 'nota suelta\n');
  const agyResult = await agyService.moveByContinue(
    { terminalId: 'ag1', branch: 'agy-rama', base: 'main', mode: 'new', copyNotes: true, askChanges: true },
    async (input) => {
      const prepared = await input.toBranch.prepare();
      return { input, prepared };
    },
  );
  const agyFolder = worktreeFolderFor(moveMain, 'agy-rama');
  const agyRecord = moveStore.byPath(agyFolder);
  check('MV70 crea la rama, pasa movedPrompt con la principal y los archivos sin commit (incluidos nuevos) y deja movedSessions vacio',
    agyResult.input.agent === 'antigravity' && agyResult.input.sessionId === 'agy-s1' &&
      agyResult.prepared.cwd === agyFolder &&
      agyResult.prepared.movedText.includes(`from \`${moveMain}\`, the project's main folder`) &&
      agyResult.prepared.movedText.includes('borrador-nuevo.md') &&
      agyRecord !== null && agyRecord.movedSessions.length === 0 && moveStore.movedTo('antigravity', 'agy-s1') === null,
    JSON.stringify({ cwd: agyResult.prepared.cwd, moved: agyRecord?.movedSessions, text: agyResult.prepared.movedText }));

  // El protocolo: la pestaña por su id, sin rutas, y todo lo demás obligatorio.
  const moveMessage = (extra) =>
    shared.parseClientMessage(JSON.stringify({ type: 'worktree.move', requestId: 'r', terminalId: 't', branch: 'b', base: 'main', mode: 'new', copyNotes: true, askChanges: true, ...extra }));
  check('MV13 pasar una conversación: el pedido entero, y sin una de sus partes no vale',
    JSON.stringify(Object.keys(moveMessage({ path: 'C:\\x' }) ?? {}).sort()) ===
      JSON.stringify(['askChanges', 'base', 'branch', 'copyNotes', 'mode', 'requestId', 'terminalId', 'type']) &&
      moveMessage({ askChanges: undefined }) === null && moveMessage({ mode: 'otro' }) === null && moveMessage({ terminalId: '' }) === null);
  const movedReply = shared.parseServerMessage(JSON.stringify({ type: 'worktree.moved', requestId: 'r', terminal: { terminalId: 't', kind: 'agent', agent: 'claude-code', cwd: 'D:\\x', sessionId: 's', label: '', resumed: true, createdAt: 0, alive: true } }));
  check('MV13 la respuesta trae la misma pestaña', movedReply?.type === 'worktree.moved' && movedReply.terminal.terminalId === 't');
  check('MV13 una inspección de un servidor anterior no trae lo de la pestaña: null',
    shared.parseWorktreeInspection({ ...inspected, sourceChanges: undefined })?.sourceChanges === null);
  check('MV15 el pedido con muchos archivos dice cuántos más',
    review.moveChangesPrompt('D:\\p', ['a.ts', 'b.ts'], 5).includes('a.ts, b.ts and 3 more') && !review.moveChangesPrompt('D:\\p', ['a.ts'], 1).includes('more'));

  // Cambios sigue a la pestaña que se mudó: el `.git` y el estado de la carpeta nueva, no los de la principal.
  const { RepoHub } = await import('../src/repo-hub.ts');
  const hubTab = { terminalId: 'git-1', cwd: moveRepo };
  let onSession = null;
  const repoHub = new RepoHub({
    get: (terminalId) => (terminalId === hubTab.terminalId ? hubTab : null),
    on: (event, listener) => {
      if (event === 'session') onSession = listener;
    },
  });
  const statuses = [];
  repoHub.on('status', (terminalId, status) => statuses.push({ terminalId, status }));
  const first = await repoHub.subscribe('git-1');
  hubTab.cwd = movedFolder;
  onSession?.('git-1');
  const deadline = Date.now() + 15_000;
  while (!statuses.some(({ status }) => status.branch === 'mudada') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  check('MV16 Cambios sigue a la pestaña que se mudó: el estado de la rama, no el de la principal',
    first?.branch === 'main' && statuses.some(({ terminalId, status }) => terminalId === 'git-1' && status.branch === 'mudada'),
    `${first?.branch} -> ${statuses.map(({ status }) => status.branch).join(',')}`);
  repoHub.disposeAll();
}

// ---------------------------------------------------------------------------
// M55. La CLI que pasa la conversación por su API (OpenCode), y el candado de
// la que no publica su estado (Codex) (hito 55)
// ---------------------------------------------------------------------------

{
  const { moveBlockNow } = await import('../src/worktrees/move-block.ts');
  const apiRepo = await makeRepo('mudanza-api');
  const apiStore = new WorktreeStore(path.join(root, 'appdata', 'worktrees-mudanza-api.json'));
  await apiStore.load();
  const events = [];
  const tab = {
    terminalId: 'o1', kind: 'agent', agent: 'opencode', cwd: apiRepo, sessionId: 'ses_mudanza', label: '', resumed: false,
    createdAt: 0, alive: true, exitCode: null, sleeping: false, launchedAt: 1, worktree: null, review: false,
  };
  // Como el de MV, con la pestaña de OpenCode.
  const apiRegistry = {
    async open() {
      throw new Error('pasar una conversación no abre pestañas');
    },
    list: () => [tab],
    get: (terminalId) => (terminalId === tab.terminalId ? tab : null),
    async relocate(terminalId, prepare) {
      if (terminalId !== tab.terminalId) return null;
      events.push('cerró');
      let cwd;
      try {
        cwd = await prepare();
      } catch (error) {
        events.push('abrió donde estaba');
        throw error;
      }
      tab.cwd = cwd;
      events.push('mudó', 'abrió en la rama');
      return tab;
    },
  };
  let can = true;
  let failMove = null;
  let blocker = null;
  const moves = [];
  const mover = {
    label: 'OpenCode',
    async available(target) {
      events.push('preguntó');
      if (can instanceof Error) throw can;
      return can && target.sessionId === 'ses_mudanza';
    },
    async move(target, to) {
      events.push('pasó');
      moves.push({ target, to, folderExisted: existsSync(to) });
      if (failMove !== null) throw failMove;
    },
  };
  const apiService = new WorktreeService({
    store: apiStore,
    registry: apiRegistry,
    projectCwd: () => null,
    findSession: () => null,
    // Desde el hito 55 puede tardar: con Codex lee su historial.
    moveBlocker: async () => blocker,
    sessionMover: (agent) => (agent === 'opencode' ? mover : null),
  });
  const textOf = async (run) => {
    try {
      await run();
      return { key: 'no falló' };
    } catch (error) {
      return error instanceof WorktreeError ? error.text : { key: String(error) };
    }
  };
  const request = (branch) => ({ terminalId: 'o1', branch, base: 'main', mode: 'new', copyNotes: false, askChanges: false });
  const branches = () => git(apiRepo, 'branch', '--list').split('\n').map((line) => line.replace(/^[*+]?\s*/, '').trim()).filter(Boolean);

  can = false;
  const unsupported = await textOf(() => apiService.move(request('vieja')));
  check('MV55.1 una versión de la CLI que no sabe: lo dice, sin cerrar la CLI ni crear la rama',
    unsupported.key === 'worktreeMoveCliUnsupported' && unsupported.params?.cli === 'OpenCode' &&
      JSON.stringify(events) === JSON.stringify(['preguntó']) && !branches().includes('vieja') && apiStore.list().length === 0,
    `${JSON.stringify(unsupported)} / ${events.join(' ')}`);
  events.length = 0;
  can = new Error('the OpenCode server rejected the password');
  const unreachable = await textOf(() => apiService.move(request('sin-serve')));
  check('MV55.2 si no se pudo preguntar: lo dice con el motivo, sin cerrar ni crear nada',
    unreachable.key === 'worktreeMoveCliCheckFailed' && unreachable.params?.detail === 'the OpenCode server rejected the password' &&
      JSON.stringify(events) === JSON.stringify(['preguntó']) && !branches().includes('sin-serve'),
    `${JSON.stringify(unreachable)} / ${events.join(' ')}`);
  can = true;
  events.length = 0;
  blocker = 'busy';
  const busy = await textOf(() => apiService.move(request('ocupada')));
  blocker = null;
  check('MV55.3 el candado que tarda (una promesa) también frena antes de cerrar la CLI',
    busy.key === 'worktreeMoveBusy' && !events.includes('cerró') && !branches().includes('ocupada'), `${busy.key} / ${events.join(' ')}`);

  events.length = 0;
  failMove = new Error("OpenCode didn't move the session: Session not found: ses_mudanza");
  const failed = await textOf(() => apiService.move(request('fallida')));
  failMove = null;
  const failedFolder = worktreeFolderFor(path.resolve(apiRepo), 'fallida');
  check('MV55.4 si la CLI no la pasa: la rama queda creada, la pestaña donde estaba con su CLI, y el error nombra la rama y el motivo',
    failed.key === 'worktreeMoveCliFailed' && failed.params?.branch === 'fallida' && failed.params?.cli === 'OpenCode' &&
      String(failed.params?.detail).includes('Session not found') &&
      JSON.stringify(events) === JSON.stringify(['preguntó', 'cerró', 'pasó', 'abrió donde estaba']) &&
      tab.cwd === apiRepo && branches().includes('fallida'),
    `${JSON.stringify(failed)} / ${events.join(' ')}`);
  check('MV55.4 ... y la conversación no queda anotada en esa rama: la barra la sigue mostrando donde está',
    apiStore.byPath(failedFolder)?.movedSessions.length === 0 && apiStore.movedTo('opencode', 'ses_mudanza') === null);

  events.length = 0;
  moves.length = 0;
  const moved = await apiService.move(request('pasada'));
  const movedFolder = worktreeFolderFor(path.resolve(apiRepo), 'pasada');
  check('MV55.5 en orden: preguntar antes de cerrar, pasarla con la CLI cerrada y la carpeta creada, y recién ahí mudar la pestaña',
    JSON.stringify(events) === JSON.stringify(['preguntó', 'cerró', 'pasó', 'mudó', 'abrió en la rama']) &&
      moves.length === 1 && moves[0].folderExisted && moves[0].to === movedFolder &&
      moves[0].target.cwd === apiRepo && moves[0].target.sessionId === 'ses_mudanza' && moved.terminal.cwd === movedFolder,
    `${events.join(' ')} / ${JSON.stringify(moves)}`);
  check('MV55.6 pasada, queda anotada en la rama como con las demás CLIs',
    apiStore.movedTo('opencode', 'ses_mudanza') === movedFolder, String(apiStore.movedTo('opencode', 'ses_mudanza')));

  // El candado, con la CLI que no publica su estado: lo dice su historial, con un seguidor que se suelta siempre.
  const followerWith = (turn, tool) => {
    const state = { started: 0, closed: 0, launchedAt: null };
    return {
      state,
      follower: {
        start: async () => void state.started++,
        poll: async () => ({ reset: false, added: [], turns: [], plans: [], parts: [] }),
        hasOpenTurn: (launchedAt) => ((state.launchedAt = launchedAt), turn),
        hasOpenToolCall: () => tool,
        close: async () => void state.closed++,
      },
    };
  };
  const working = followerWith(true, false);
  const tooling = followerWith(false, true);
  const free = followerWith(false, false);
  const results = [
    await moveBlockNow({ activity: 'unknown', pending: false, history: { follow: () => working.follower, launchedAt: 42 } }),
    await moveBlockNow({ activity: 'unknown', pending: false, history: { follow: () => tooling.follower, launchedAt: 42 } }),
    await moveBlockNow({ activity: 'unknown', pending: false, history: { follow: () => free.follower, launchedAt: 42 } }),
  ];
  check('MV55.7 sin estado publicado: un turno o una herramienta abiertos desde el lanzamiento es trabajando; si no, se puede',
    JSON.stringify(results) === JSON.stringify(['busy', 'busy', null]) && working.state.launchedAt === 42, JSON.stringify(results));
  check('MV55.7 ... y el seguidor de la consulta se suelta siempre',
    [working, tooling, free].every(({ state }) => state.started === 1 && state.closed === 1));
  const untouched = followerWith(true, true);
  const statusFirst = [
    await moveBlockNow({ activity: 'waiting', pending: false, history: { follow: () => untouched.follower, launchedAt: 1 } }),
    await moveBlockNow({ activity: 'unknown', pending: true, history: { follow: () => untouched.follower, launchedAt: 1 } }),
    await moveBlockNow({ activity: 'busy', pending: false, history: null }),
    await moveBlockNow({ activity: 'idle', pending: false, history: null }),
  ];
  check('MV55.8 lo del Hito 54 decide primero, sin leer nada; sin historial que mirar, es lo de siempre',
    JSON.stringify(statusFirst) === JSON.stringify(['waiting', 'pending', 'busy', null]) && untouched.state.started === 0,
    JSON.stringify(statusFirst));
}

// ---------------------------------------------------------------------------
// VP. Seguir en la carpeta principal al quitar la rama (hito 62)
// ---------------------------------------------------------------------------

{
  const { withReturnedSession } = await import('../src/worktrees/store.ts');
  const backRepo = await makeRepo('vuelta');
  const backMain = path.resolve(backRepo);
  const backStore = new WorktreeStore(path.join(root, 'appdata', 'worktrees-vuelta.json'));
  await backStore.load();
  const events = [];
  const tabs = [];
  const wakes = [];
  const notices = [];
  const blockers = new Map();
  const sessions = new Map();
  let watched = null;
  let clock = 1_000;
  const tabOf = (terminalId, extra = {}) => ({
    terminalId, kind: 'agent', agent: 'claude-code', cwd: backMain, sessionId: `conv-${terminalId}`, label: `pestaña ${terminalId}`,
    resumed: true, createdAt: 0, alive: true, exitCode: null, sleeping: false, launchedAt: 1, worktree: null, review: false, ...extra,
  });
  const find = (terminalId) => tabs.find((tab) => tab.terminalId === terminalId);
  /*
    Como `TerminalRegistry.relocate`: cierra la CLI, arma la carpeta y muda la
    pestaña; si armarla falla, la abre donde estaba. Con `keepClosed` la deja
    dormida, y `wake` la abre después. Que el de verdad haga eso lo miran MV14
    y VP20, en su código.
  */
  const backRegistry = {
    opened: [],
    async open(options) {
      const descriptor = tabOf(`abierta-${backRegistry.opened.length + 1}`, {
        cwd: options.cwd, agent: options.agent ?? 'claude-code', sessionId: options.resumeSessionId ?? 'nueva', label: '',
        resumed: options.resumeSessionId !== undefined, alive: false, sleeping: true, launchedAt: null,
      });
      tabs.push(descriptor);
      backRegistry.opened.push(options);
      return descriptor;
    },
    list: () => [...tabs],
    get: (terminalId) => find(terminalId) ?? null,
    async relocate(terminalId, prepare, options = {}) {
      const tab = find(terminalId);
      if (tab === undefined) return null;
      const hadCli = tab.alive;
      if (hadCli) events.push(`cerró la CLI de ${terminalId}`);
      tab.alive = false;
      let cwd;
      try {
        cwd = await prepare();
      } catch (error) {
        tab.alive = hadCli;
        if (hadCli) events.push(`abrió la CLI de ${terminalId} donde estaba`);
        throw error;
      }
      tab.cwd = cwd;
      events.push(`mudó ${terminalId}`);
      if (hadCli && options.keepClosed === true) tab.sleeping = true;
      else if (hadCli) {
        tab.alive = true;
        events.push(`abrió la CLI de ${terminalId}`);
      }
      return tab;
    },
    async wake(terminalId) {
      const tab = find(terminalId);
      if (tab === undefined) return null;
      tab.alive = true;
      tab.sleeping = false;
      events.push(`abrió la CLI de ${terminalId}`);
      wakes.push({
        terminalId,
        branchGone: watched === null || !existsSync(watched),
        notes: await readFile(path.join(backMain, 'CLAUDE.md'), 'utf8'),
      });
      return tab;
    },
  };
  // Como el socket: cerrar una pestaña la saca del registro.
  const closeTab = (terminalId) => {
    events.push(`cerró ${terminalId}`);
    const at = tabs.findIndex((tab) => tab.terminalId === terminalId);
    if (at >= 0) tabs.splice(at, 1);
  };
  const returning = (terminalIds) => ({
    terminalIds,
    onReturned: (terminal, text) => {
      events.push(`aviso a ${terminal.terminalId}`);
      notices.push({ terminalId: terminal.terminalId, text });
    },
  });
  let can = true;
  let failMove = null;
  const moves = [];
  const mover = {
    label: 'OpenCode',
    async available() {
      events.push('preguntó a OpenCode');
      return can;
    },
    async move(target, to) {
      events.push('OpenCode la pasó');
      moves.push({ target, to });
      if (failMove !== null) throw failMove;
    },
  };
  const backService = new WorktreeService({
    store: backStore,
    registry: backRegistry,
    projectCwd: (key) => (key === 'vuelta' ? backRepo : null),
    findSession: (agent, sessionId) => sessions.get(`${agent}:${sessionId}`) ?? null,
    moveBlocker: async (terminalId) => {
      const block = blockers.get(terminalId);
      return typeof block === 'function' ? block() : (block ?? null);
    },
    sessionMover: (agent) => (agent === 'opencode' ? mover : null),
    // Pi no sabe pasar una conversación de carpeta (moveToWorktree, §3.2.3).
    movesConversations: (agent) => agent !== 'pi',
    now: () => (clock += 1_000),
  });
  const textOf = async (run) => {
    try {
      await run();
      return { key: 'no falló' };
    } catch (error) {
      return error instanceof WorktreeError ? error.text : { key: String(error) };
    }
  };
  const branchOf = async (branch, base = 'main') => {
    await backService.create({ source: { kind: 'project', projectKey: 'vuelta' }, branch, base, mode: 'new', copyNotes: true });
    // La pestaña que abre crear la rama no cuenta: cada caso pone las suyas.
    tabs.length = 0;
    const folder = worktreeFolderFor(backMain, branch);
    return { folder, record: backStore.byPath(folder) };
  };
  const reset = () => {
    events.length = 0;
    notices.length = 0;
    wakes.length = 0;
    moves.length = 0;
  };

  // Una rama que cambia una nota y hace un commit, con pestañas de todo tipo adentro.
  const { folder, record } = await branchOf('vuelve');
  watched = folder;
  await appendFile(path.join(folder, 'CLAUDE.md'), 'regla de la rama\n');
  await writeFile(path.join(folder, 'nuevo.ts'), 'export {};\n');
  git(folder, 'add', 'nuevo.ts');
  git(folder, 'commit', '-q', '-m', 'en la rama');
  tabs.push(
    tabOf('v1', { cwd: folder }),
    tabOf('v2', { cwd: folder, review: true }),
    tabOf('v3', { cwd: folder, agent: 'pi' }),
    tabOf('v4', { cwd: folder, kind: 'shell', agent: null, sessionId: '' }),
    tabOf('v5', { cwd: folder, sessionId: '' }),
    tabOf('v6', { cwd: path.join(folder, 'docs'), alive: false, sleeping: true }),
    tabOf('v7', { cwd: backMain }),
  );
  const flags = (plan) => JSON.stringify(plan.tabs.map((tab) => [tab.terminalId, tab.canReturn, tab.review]));
  const defaults = (plan) => plan.tabs.filter((tab) => shared.returnsByDefault(plan, tab)).map((tab) => tab.terminalId).join(' ');

  const before = await backService.planRemove(record.id);
  check('VP1 cada pestaña de la rama dice si su conversación puede seguir: de agente, con conversación y de una CLI que sabe pasarla',
    flags(before) === JSON.stringify([['v1', true, false], ['v2', true, true], ['v3', false, false], ['v4', false, false], ['v5', false, false], ['v6', true, false]]),
    flags(before));
  check('VP2 vuelven a la principal; sin integrar, ninguna casilla viene marcada',
    before.returnTo === backMain && before.integrated === false && defaults(before) === '',
    `${before.returnTo} ${before.integrated} [${defaults(before)}]`);

  // 17-12-2026: con el nombre que tiene en la barra. Antes, sin uno propio, todas decían la carpeta de la rama.
  const inside = tabs.splice(0);
  tabs.push(
    tabOf('n1', { cwd: folder, label: '' }),
    tabOf('n2', { cwd: path.join(folder, 'docs'), label: '', agent: 'codex' }),
    tabOf('n3', { cwd: folder, label: 'nombre propio' }),
    tabOf('n4', { cwd: folder, label: '' }),
    tabOf('n5', { cwd: folder, label: '' }),
    tabOf('n6', { cwd: folder, label: '', kind: 'shell', agent: null, sessionId: '' }),
    tabOf('n7', { cwd: backMain, label: '' }),
  );
  for (const [key, title, titleSource] of [
    ['claude-code:conv-n1', 'Arregla el scroll de la lista', 'first-message'],
    ['codex:conv-n2', 'Revisa los avisos', 'first-message'],
    ['claude-code:conv-n3', 'su título', 'ai'],
    ['claude-code:conv-n4', 'Sesion sin titulo', 'none'],
    ['claude-code:conv-n7', 'La de la principal', 'custom'],
  ]) sessions.set(key, { title, titleSource });
  const namesOf = (from) => JSON.stringify(from.tabs.map((tab) => tab.label));
  const [removeNames, integrateNames] = [namesOf(await backService.planRemove(record.id)), namesOf(await backService.planIntegrate(record.id))];
  check('VP1 cada conversación se nombra como en la barra: el nombre que le puso el usuario o su título; sin ninguno, y una consola, la carpeta',
    removeNames === JSON.stringify(['Arregla el scroll de la lista', 'Revisa los avisos', 'nombre propio', 'vuelve', 'vuelve', 'vuelve']) &&
      integrateNames === JSON.stringify(['La de la principal']),
    `${removeNames} ${integrateNames}`);
  tabs.splice(0, tabs.length, ...inside);
  sessions.clear();

  git(backRepo, 'merge', '-q', '--ff-only', 'vuelve');
  const plan = await backService.planRemove(record.id);
  check('VP2 integrada, vienen marcadas las que pueden volver, menos la de una revisión',
    plan.integrated === true && plan.deletesBranch === true && defaults(plan) === 'v1 v6', `${plan.integrated} [${defaults(plan)}]`);
  const wire = shared.parseWorktreeRemovePlan(JSON.parse(JSON.stringify(plan)));
  const oldServer = shared.parseWorktreeRemovePlan(
    JSON.parse(JSON.stringify({ ...plan, returnTo: undefined, integrated: undefined, tabs: plan.tabs.map(({ canReturn, review, ...tab }) => tab) })),
  );
  check('VP3 el plan viaja entero; el de un servidor anterior no ofrece ninguna casilla',
    wire !== null && wire.returnTo === backMain && wire.integrated === true && flags(wire) === flags(plan) &&
      oldServer !== null && oldServer.returnTo === null && oldServer.integrated === false && oldServer.tabs.length === plan.tabs.length &&
      ui.returnableTabs(oldServer).length === 0,
    JSON.stringify(oldServer?.tabs));

  const blockedKeys = [];
  for (const reason of ['busy', 'waiting', 'pending']) {
    blockers.set('v6', reason);
    const text = await textOf(() => backService.remove(record.id, false, closeTab, null, returning(['v1', 'v6'])));
    blockedKeys.push(`${text.key}:${text.params?.label}`);
  }
  blockers.clear();
  check('VP4 con el agente de una marcada trabajando, esperando o con algo en cola, no se toca nada, y se dice cuál',
    JSON.stringify(blockedKeys) === JSON.stringify(['worktreeReturnBusy:pestaña v6', 'worktreeReturnWaiting:pestaña v6', 'worktreeReturnPending:pestaña v6']) &&
      events.length === 0 && existsSync(folder) && tabs.length === 7,
    `${blockedKeys.join(' ')} / ${events.join(' | ')}`);
  let asked = 0;
  blockers.set('v1', () => (++asked === 1 ? null : 'busy'));
  const late = await textOf(() => backService.remove(record.id, false, closeTab, null, returning(['v1', 'v6'])));
  blockers.clear();
  check('VP5 se vuelve a mirar justo antes de cerrar su CLI: si empezó a trabajar en el medio, tampoco se toca nada',
    late.key === 'worktreeReturnBusy' && asked === 2 && events.length === 0 && existsSync(folder) && tabs.length === 7,
    `${late.key} ${asked} / ${events.join(' | ')}`);

  // Una sin marcar se cierra como siempre, trabaje o no; las marcadas que no pueden volver, también.
  blockers.set('v2', 'busy');
  const outcome = await backService.remove(record.id, false, closeTab, null, returning(['v1', 'v6', 'v3', 'v4', 'v7', 'no-existe']));
  blockers.clear();
  check('VP6 en orden: las marcadas pasan con la CLI cerrada, se cierran las demás, se quita la rama y recién ahí se abre su CLI y va el aviso',
    JSON.stringify(events) === JSON.stringify([
      'cerró la CLI de v1', 'mudó v1', 'mudó v6',
      'cerró v2', 'cerró v3', 'cerró v4', 'cerró v5',
      'abrió la CLI de v1', 'aviso a v1', 'aviso a v6',
    ]),
    events.join(' | '));
  check('VP6 cada una sigue en la principal (en la misma subcarpeta si existe), con la CLI como estaba; la de afuera, ni se toca',
    find('v1')?.cwd === backMain && find('v1')?.alive === true && find('v6')?.cwd === path.join(backMain, 'docs') &&
      find('v6')?.alive === false && find('v6')?.sleeping === true && find('v7')?.cwd === backMain && tabs.length === 3,
    JSON.stringify(tabs.map((tab) => [tab.terminalId, tab.cwd, tab.alive])));
  check('VP6 su CLI se abre con la rama ya quitada y las notas de vuelta',
    wakes.length === 1 && wakes[0].branchGone && wakes[0].notes.includes('regla de la rama'), JSON.stringify(wakes));
  check('VP6 el resultado cuenta las conversaciones que siguieron, y lo demás es lo de siempre',
    outcome.conversations === 2 && outcome.branchDeleted === true && outcome.returned === 1 && !existsSync(folder), JSON.stringify(outcome));
  const expected =
    `You were moved to \`${backMain}\`, the project's main folder, from the separate branch folder \`${folder}\`. ` +
    "Don't use paths under that folder from now on. Branch `vuelve` was merged into `main`, so its commits are here.\n\n";
  check('VP7 el aviso queda en el cuadro de cada una: dónde está, que no use la carpeta de la rama y que sus commits están ahí',
    notices.length === 2 && notices.every((notice) => notice.text === expected), JSON.stringify(notices.map((notice) => notice.text)));
  check('VP8 quedan anotadas en la rama, y la barra las muestra en la principal',
    backStore.byPath(folder)?.returnedSessions.length === 2 && backStore.movedTo('claude-code', 'conv-v1') === backMain &&
      backStore.movedTo('claude-code', 'conv-v6') === path.join(backMain, 'docs') && backStore.movedTo('claude-code', 'conv-v2') === null &&
      new WorktreeLinks(backStore).movedTo('claude-code', 'conv-v1') === backMain,
    JSON.stringify(backStore.byPath(folder)?.returnedSessions));

  // Sin casillas, lo de siempre: con una lista vacía o sin ella, todo se cierra.
  for (const [branch, request] of [['sin-vuelta', null], ['lista-vacia', returning([])]]) {
    const plain = await branchOf(branch);
    reset();
    tabs.push(tabOf(`${branch}-1`, { cwd: plain.folder }), tabOf(`${branch}-2`, { cwd: plain.folder, kind: 'shell', agent: null, sessionId: '' }));
    const plainOutcome = await backService.remove(plain.record.id, false, closeTab, null, request);
    check(`VP8 ${request === null ? 'sin la lista' : 'con la lista vacía'}, quitar es lo de siempre: se cierra todo y ninguna conversación se muda`,
      JSON.stringify(events) === JSON.stringify([`cerró ${branch}-1`, `cerró ${branch}-2`]) && plainOutcome.conversations === 0 &&
        !existsSync(plain.folder) && plain.record.returnedSessions.length === 0 && backStore.movedTo('claude-code', `conv-${branch}-1`) === null,
      `${events.join(' | ')} / ${JSON.stringify(plainOutcome)}`);
  }

  // OpenCode la pasa por su servidor: si no puede, la que ya pasó queda allá y la rama sigue.
  const failing = await branchOf('falla');
  watched = failing.folder;
  reset();
  tabs.push(tabOf('f1', { cwd: failing.folder }), tabOf('f2', { cwd: failing.folder, agent: 'opencode', sessionId: 'ses_vuelta' }));
  can = false;
  const unsupported = await textOf(() => backService.remove(failing.record.id, false, closeTab, null, returning(['f1', 'f2'])));
  can = true;
  check('VP9 una versión de OpenCode que no sabe pasarla: lo dice antes de tocar nada',
    unsupported.key === 'worktreeMoveCliUnsupported' && unsupported.params?.cli === 'OpenCode' &&
      JSON.stringify(events) === JSON.stringify(['preguntó a OpenCode']) && existsSync(failing.folder) && tabs.length === 2,
    `${JSON.stringify(unsupported)} / ${events.join(' | ')}`);
  reset();
  failMove = new Error('Session not found: ses_vuelta');
  const failed = await textOf(() => backService.remove(failing.record.id, false, closeTab, null, returning(['f1', 'f2'])));
  failMove = null;
  check('VP10 si OpenCode no la pasa: el motivo, la rama sigue, la suya queda donde estaba, y la que ya pasó sigue allá con su CLI y su aviso',
    failed.key === 'worktreeReturnCliFailed' && failed.params?.cli === 'OpenCode' && String(failed.params?.detail).includes('Session not found') &&
      JSON.stringify(events) === JSON.stringify([
        'preguntó a OpenCode', 'cerró la CLI de f1', 'mudó f1', 'cerró la CLI de f2', 'OpenCode la pasó', 'abrió la CLI de f2 donde estaba',
        'abrió la CLI de f1', 'aviso a f1',
      ]) &&
      existsSync(failing.folder) && find('f1')?.cwd === backMain && find('f1')?.alive === true && find('f2')?.cwd === failing.folder &&
      find('f2')?.alive === true && backStore.movedTo('claude-code', 'conv-f1') === backMain && backStore.movedTo('opencode', 'ses_vuelta') === null,
    `${JSON.stringify(failed)} / ${events.join(' | ')}`);
  reset();
  const retried = await backService.remove(failing.record.id, false, closeTab, null, returning(['f2']));
  check('VP10 al volver a intentar, OpenCode la pasa con la CLI cerrada y antes de mudar la pestaña, y la rama se quita',
    JSON.stringify(events) === JSON.stringify(['preguntó a OpenCode', 'cerró la CLI de f2', 'OpenCode la pasó', 'mudó f2', 'abrió la CLI de f2', 'aviso a f2']) &&
      moves.length === 1 && moves[0].target.cwd === failing.folder && moves[0].target.sessionId === 'ses_vuelta' && moves[0].to === backMain &&
      retried.conversations === 1 && !existsSync(failing.folder) && backStore.movedTo('opencode', 'ses_vuelta') === backMain,
    `${events.join(' | ')} / ${JSON.stringify(moves)}`);

  // "Continuar" con la misma CLI en la fila de una conversación de una rama quitada: entera, en la principal.
  const alive = await branchOf('viva');
  reset();
  backRegistry.opened.length = 0;
  sessions.set('claude-code:conv-v2', { agent: 'claude-code', sessionId: 'conv-v2', cwd: folder });
  sessions.set('pi:conv-pi', { agent: 'pi', sessionId: 'conv-pi', cwd: folder });
  sessions.set('claude-code:conv-viva', { agent: 'claude-code', sessionId: 'conv-viva', cwd: alive.folder });
  const back = await backService.returnSession('claude-code', 'conv-v2');
  check('VP11 Continuar con la misma CLI la retoma entera en la principal, con el aviso, y queda anotada',
    back !== null && back.terminal.cwd === backMain && backRegistry.opened.length === 1 && backRegistry.opened[0].cwd === backMain &&
      backRegistry.opened[0].resumeSessionId === 'conv-v2' && backRegistry.opened[0].agent === 'claude-code' && back.text === expected &&
      backStore.movedTo('claude-code', 'conv-v2') === backMain,
    JSON.stringify({ text: back?.text, opened: backRegistry.opened }));
  const none = [
    await backService.returnSession('pi', 'conv-pi'),
    await backService.returnSession('claude-code', 'no-existe'),
    await backService.returnSession('claude-code', 'conv-viva'),
  ];
  check('VP11 si no, null y sigue el resumen: una CLI que no sabe pasarla, una conversación que no está, una rama que sigue en disco',
    none.every((result) => result === null) && backRegistry.opened.length === 1 && backStore.movedTo('claude-code', 'conv-viva') === null,
    JSON.stringify(none));
  sessions.set('opencode:ses_fila', { agent: 'opencode', sessionId: 'ses_fila', cwd: folder });
  can = false;
  const notSupported = await backService.returnSession('opencode', 'ses_fila');
  can = true;
  failMove = new Error('the OpenCode server is not running');
  const refused = await textOf(() => backService.returnSession('opencode', 'ses_fila'));
  failMove = null;
  const afterRefusal = backStore.movedTo('opencode', 'ses_fila');
  moves.length = 0;
  const viaApi = await backService.returnSession('opencode', 'ses_fila');
  check('VP12 con OpenCode: si esta versión no sabe, el resumen; si falla al pasarla, el motivo sin abrir ni anotar nada; si no, la pasa y la abre',
    notSupported === null && refused.key === 'continueReturnFailed' && String(refused.params?.detail).includes('not running') &&
      afterRefusal === null && viaApi?.terminal.cwd === backMain && moves.length === 1 && moves[0].target.cwd === folder &&
      moves[0].to === backMain && backStore.movedTo('opencode', 'ses_fila') === backMain && backRegistry.opened.length === 2,
    `${JSON.stringify(refused)} / ${JSON.stringify(moves)}`);

  // Una que sólo se puso al día, sin ningún commit suyo: no hay nada que se haya integrado (17-12-2026).
  const caughtUp = await branchOf('sin-commits');
  await writeFile(path.join(backRepo, 'otra-tarea.ts'), 'export {};\n');
  git(backRepo, 'add', 'otra-tarea.ts');
  git(backRepo, 'commit', '-q', '-m', 'otra tarea');
  git(caughtUp.folder, 'merge', '-q', '--ff-only', 'main');
  reset();
  tabs.push(tabOf('s1', { cwd: caughtUp.folder }));
  await backService.remove(caughtUp.record.id, false, closeTab, null, returning(['s1']));
  sessions.set('claude-code:conv-s2', { agent: 'claude-code', sessionId: 'conv-s2', cwd: caughtUp.folder });
  const later = await backService.returnSession('claude-code', 'conv-s2');
  const plainNotice =
    `You were moved to \`${backMain}\`, the project's main folder, from the separate branch folder \`${caughtUp.folder}\`. ` +
    "Don't use paths under that folder from now on.\n\n";
  check('VP12b una rama que no trajo commits: ni al quitarla ni al continuarla después, el aviso dice que se integró',
    notices.length === 1 && notices[0].text === plainNotice && later?.text === plainNotice, JSON.stringify([notices[0]?.text, later?.text]));

  // Si la base está sacada en otra rama aparte, vuelven a esa carpeta.
  const baseX = await branchOf('base-x');
  const child = await branchOf('hija', 'base-x');
  const childPlan = await backService.planRemove(child.record.id);
  check('VP13 si la base está sacada en otra carpeta, vuelven a esa', childPlan.returnTo === baseX.folder, String(childPlan.returnTo));

  const notMerged = review.returnedPrompt({ folder: 'D:\\p', main: true, base: 'main' }, { folder: 'D:\\p.worktrees\\x', branch: 'x' }, false);
  const unknown = review.returnedPrompt({ folder: 'D:\\p', main: true, base: 'main' }, { folder: 'D:\\p.worktrees\\x', branch: 'x' }, null);
  const other = review.returnedPrompt({ folder: 'D:\\p.worktrees\\b', main: false, base: 'b' }, { folder: 'D:\\p.worktrees\\x', branch: 'x' }, true);
  check('VP14 sin integrar, el aviso dice que sus commits no están; sin saberlo, nada de ellos; y si no es la principal, nombra su rama',
    notMerged.endsWith('Branch `x` was not merged into `main`: its commits are not in this folder.\n\n') &&
      unknown === "You were moved to `D:\\p`, the project's main folder, from the separate branch folder `D:\\p.worktrees\\x`. Don't use paths under that folder from now on.\n\n" &&
      other.startsWith('You were moved to `D:\\p.worktrees\\b`, the folder of branch `b`, from') && other.includes('was merged into `b`, so'),
    JSON.stringify([notMerged, unknown, other]));

  // Lo que se guarda: viaja ida y vuelta, lo mal formado se descarta, un registro anterior no tiene ninguna.
  await backStore.flush();
  const saved = parseWorktreesState(await readFile(path.join(root, 'appdata', 'worktrees-vuelta.json'), 'utf8'));
  const savedVuelve = saved.find((candidate) => candidate.branch === 'vuelve');
  const legacy = { ...savedVuelve };
  delete legacy.returnedSessions;
  const parsedLegacy = parseWorktreesState(JSON.stringify({ version: 1, worktrees: [legacy] }));
  const parsedBad = parseWorktreesState(JSON.stringify({
    version: 1,
    worktrees: [{
      ...savedVuelve,
      returnedSessions: [
        { agent: 'no-existe', sessionId: 'x', to: 'D:\\p', returnedAt: 1 }, { agent: 'codex', sessionId: 'c', to: '', returnedAt: 1 },
        { agent: 'codex', sessionId: 'c', to: 'D:\\p', returnedAt: 'ayer' }, { agent: 'pi', sessionId: 'p', to: 'D:\\p', returnedAt: 2 },
      ],
    }],
  }));
  check('VP15 la vuelta se guarda; un registro anterior no tiene ninguna; una mal formada se descarta sola',
    savedVuelve?.returnedSessions.map((entry) => entry.sessionId).join(' ') === 'conv-v1 conv-v6 conv-v2 ses_fila' &&
      parsedLegacy[0]?.returnedSessions.length === 0 &&
      JSON.stringify(parsedBad[0]?.returnedSessions) === JSON.stringify([{ agent: 'pi', sessionId: 'p', to: 'D:\\p', returnedAt: 2 }]),
    JSON.stringify(savedVuelve?.returnedSessions));
  const twice = withReturnedSession(withReturnedSession([], { agent: 'codex', sessionId: 'c', to: 'D:\\a', returnedAt: 1 }), { agent: 'codex', sessionId: 'c', to: 'D:\\b', returnedAt: 2 });
  check('VP15 una segunda vuelta de la misma conversación reemplaza a la anterior', twice.length === 1 && twice[0].to === 'D:\\b', JSON.stringify(twice));
  const otherFolder = path.join(`${backMain}.worktrees`, 'otra');
  const latestFile = path.join(root, 'appdata', 'worktrees-ultima.json');
  await writeFile(latestFile, JSON.stringify({
    version: 1,
    worktrees: [
      { ...savedVuelve, id: 'w-a', movedSessions: [{ agent: 'codex', sessionId: 'z', movedAt: 10 }], returnedSessions: [{ agent: 'codex', sessionId: 'z', to: backMain, returnedAt: 20 }] },
      { ...savedVuelve, id: 'w-b', path: otherFolder, branch: 'otra', movedSessions: [{ agent: 'codex', sessionId: 'y', movedAt: 30 }], returnedSessions: [{ agent: 'codex', sessionId: 'y', to: backMain, returnedAt: 25 }] },
    ],
  }));
  const latestStore = new WorktreeStore(latestFile);
  await latestStore.load();
  check('VP16 gana la última mudanza, sea ida o vuelta', latestStore.movedTo('codex', 'z') === backMain && latestStore.movedTo('codex', 'y') === otherFolder,
    `${latestStore.movedTo('codex', 'z')} ${latestStore.movedTo('codex', 'y')}`);

  // Para la otra PC: la vuelta se publica en el respaldo, y allá se valida como todo lo demás.
  const published = publishedWorktrees([savedVuelve]);
  const peerBack = parsePeerWorktree(JSON.parse(JSON.stringify(published[0])), process.platform);
  const foreign = parsePeerWorktree({
    ...published[0],
    returnedSessions: [
      { agent: 'codex', sessionId: 'a', to: 'relativa', returnedAt: 1 },
      { agent: 'codex', sessionId: 'b', to: windows ? '/home/u/app' : 'D:\\app', returnedAt: 1 },
      { agent: 'codex', sessionId: 'c', to: backMain, returnedAt: 1 },
    ],
  }, process.platform);
  const olderPc = parsePeerWorktree({ ...published[0], returnedSessions: undefined }, process.platform);
  check('VP17 la vuelta se publica; de la otra PC, una carpeta relativa o de otro sistema no entra, y una PC anterior no trae ninguna',
    published[0].returnedSessions.length === 4 && JSON.stringify(peerBack) === JSON.stringify(published[0]) &&
      foreign?.returnedSessions.map((entry) => entry.sessionId).join(' ') === 'c' && olderPc?.returnedSessions.length === 0,
    JSON.stringify(foreign?.returnedSessions));
  const otherPcs = new WorktreePeers();
  otherPcs.set([[
    { ...published[0], movedSessions: [{ agent: 'codex', sessionId: 'z', movedAt: 10 }], returnedSessions: [{ agent: 'codex', sessionId: 'z', to: backMain, returnedAt: 20 }] },
    { ...published[0], path: otherFolder, branch: 'otra', movedSessions: [{ agent: 'codex', sessionId: 'z', movedAt: 15 }, { agent: 'codex', sessionId: 'y', movedAt: 30 }], returnedSessions: [] },
  ]]);
  check('VP17 en la otra PC, la que volvió aparece en la principal, y la que se pasó después a otra rama, en esa',
    otherPcs.movedTo('codex', 'z') === backMain && otherPcs.movedTo('codex', 'y') === otherFolder,
    `${otherPcs.movedTo('codex', 'z')} ${otherPcs.movedTo('codex', 'y')}`);

  // La fila de una rama quitada dice si su conversación puede volver entera: sólo de una rama que creó la app en esta PC.
  const linksNow = new WorktreeLinks(backStore);
  const removedLink = await linksNow.sessionLink(folder);
  const liveLink = await linksNow.sessionLink(alive.folder);
  const shapeLink = await linksNow.sessionLink(path.join(`${backMain}.worktrees`, 'a-mano'));
  check('VP18 la de una rama quitada que creó la app vuelve entera; una que sigue, o reconocida sólo por su ruta, no',
    removedLink?.worktree.returnable === true && removedLink.mainCwd === backMain && liveLink?.worktree.returnable === false &&
      shapeLink?.worktree.returnable === false && shared.parseSessionWorktree(JSON.parse(JSON.stringify(removedLink.worktree)))?.returnable === true &&
      shared.parseSessionWorktree({ branch: 'x', exists: false, reopenable: false })?.returnable === false,
    JSON.stringify([removedLink, liveLink, shapeLink]));

  // El diálogo: las casillas, lo que se manda y lo que hace esperar a "Quitar".
  const tabFor = (terminalId, extra = {}) => ({ terminalId, kind: 'agent', label: `pestaña ${terminalId}`, canReturn: true, review: false, ...extra });
  const uiPlan = { ...plan, returnTo: backMain, integrated: true, tabs: [tabFor('a'), tabFor('b', { review: true }), tabFor('c', { canReturn: false }), tabFor('d', { kind: 'shell', canReturn: false })] };
  const noChoices = new Map();
  const ids = (list) => list.map((tab) => tab.terminalId ?? tab).join(' ');
  check('VP19 una casilla por cada una que puede volver; integrada, marcadas menos la revisión; lo demás se cierra',
    ids(ui.returnableTabs(uiPlan)) === 'a b' && ids(ui.returnTabIds(uiPlan, noChoices)) === 'a' && ids(ui.closingTabs(uiPlan, noChoices)) === 'b c d');
  const flipped = new Map([['a', false], ['b', true], ['c', true]]);
  check('VP19 lo que elige el usuario gana; una que no puede volver no se manda aunque se marque',
    ids(ui.returnTabIds(uiPlan, flipped)) === 'b' && ids(ui.closingTabs(uiPlan, flipped)) === 'a c d');
  check('VP19 sin integrar, ninguna viene marcada; sin carpeta a la que volver, ninguna casilla y todo se cierra',
    ui.returnTabIds({ ...uiPlan, integrated: false }, noChoices).length === 0 && ui.returnableTabs({ ...uiPlan, returnTo: null }).length === 0 &&
      ui.closingTabs({ ...uiPlan, returnTo: null }, flipped).length === 4);
  const blockOf = (terminalId) => (terminalId === 'b' ? 'busy' : null);
  const waitText = ui.returnWaitText(uiPlan, flipped, blockOf);
  check('VP19 "Quitar" espera sólo por una marcada con el agente ocupado, con el texto del servidor',
    ui.returnWaitText(uiPlan, noChoices, blockOf) === null && waitText?.includes('pestaña b') === true && waitText.includes('trabajando'),
    String(waitText));

  // El protocolo: las pestañas por su id, y una lista que no se entiende no invalida el pedido.
  const removeMessage = (extra) =>
    shared.parseClientMessage(JSON.stringify({ type: 'worktree.remove', requestId: 'r', worktreeId: 'w', discardConflicts: false, ...extra }));
  check('VP19 quitar: las que siguen viajan por su id; sin la lista, vacía o mal formada, cuenta como ausente y el pedido vale igual',
    JSON.stringify(removeMessage({ returnTabs: ['t1', '', 't2'] })?.returnTabs) === JSON.stringify(['t1', 't2']) &&
      [{}, { returnTabs: [] }, { returnTabs: 'todas' }, { returnTabs: [3] }].every((extra) => {
        const parsed = removeMessage(extra);
        return parsed !== null && parsed.returnTabs === undefined;
      }));
  check('VP19 el resultado trae cuántas siguieron; el de un servidor anterior, ninguna',
    shared.parseWorktreeRemoveOutcome(JSON.parse(JSON.stringify(outcome)))?.conversations === 2 &&
      shared.parseWorktreeRemoveOutcome({ ...outcome, conversations: undefined })?.conversations === 0);

  /*
    05-12-2026: integrar y quitar en una sola ventana. El usuario veía dos
    botones de quitar: el de "Listo" al integrar, que sólo abría el plan de
    quitar, y el "Quitar" de ese plan. Ahora, integrada, la ventana sigue con
    el plan de quitar y un solo botón, y se cierra sola si salió como decía.
  */
  const mergedPlan = { ...uiPlan, branch: 'rama-x', deletesBranch: true, branchUnused: false, createdBranch: true, returning: ['CLAUDE.md'], conflicts: [] };
  // Las que chocan van aparte de las que vuelven (`reviewNotes`): perder una no cuenta como una que volvió.
  const withConflict = { ...mergedPlan, returning: ['CLAUDE.md', 'AGENTS.md'], conflicts: ['notas.md'] };
  const keptPlan = { ...mergedPlan, deletesBranch: false };
  check('VP21 recién integrada, la línea de quitar no repite "ya está integrada"; desde la fila, como siempre',
    ui.removeFateText(mergedPlan, true) === 'Quitarla borra su carpeta y la rama rama-x. Sus conversaciones se pueden volver a abrir desde la barra lateral.' &&
      ui.removeFateText(mergedPlan) === ui.removeFateText(mergedPlan, false) && ui.removeFateText(mergedPlan).startsWith('Ya está integrada') &&
      ui.removeFateText(keptPlan, true) === ui.removeFateText(keptPlan),
    ui.removeFateText(mergedPlan, true));
  const asPlanned = { branchDeleted: true, returned: 1, discarded: 0, discardedFiles: 0, conversations: 1 };
  check('VP21 se cierra sola si salió como decía: la rama, las conversaciones y las notas que vuelven; las que se eligió perder no cuentan',
    ui.removedAsPlanned(mergedPlan, asPlanned, 1) && ui.removedAsPlanned(withConflict, { ...asPlanned, returned: 2, discarded: 1 }, 1) &&
      ui.removedAsPlanned({ ...keptPlan, returning: [] }, { ...asPlanned, branchDeleted: false, returned: 0, conversations: 0 }, 0));
  check('VP21 queda abierta si algo salió distinto: la rama sin borrar, una conversación de menos o una nota que no volvió, aunque se perdiera otra',
    !ui.removedAsPlanned(mergedPlan, { ...asPlanned, branchDeleted: false }, 1) && !ui.removedAsPlanned(mergedPlan, { ...asPlanned, conversations: 0 }, 1) &&
      !ui.removedAsPlanned(mergedPlan, { ...asPlanned, returned: 0 }, 1) && !ui.removedAsPlanned(keptPlan, asPlanned, 1) &&
      !ui.removedAsPlanned(withConflict, { ...asPlanned, returned: 1, discarded: 1 }, 1));

  // El cableado, en su código: la web no se importa entera en un chequeo.
  const webFile = (name) => readFile(new URL(`../../web/src/${name}`, import.meta.url), 'utf8');
  const [hookSource, removeSource, integrateSource, appWeb] = await Promise.all(
    ['useWorktrees.ts', 'WorktreeRemoveDialog.tsx', 'WorktreeIntegrateDialog.tsx', 'App.tsx'].map(webFile),
  );
  const integratedCase = hookSource.match(/case 'worktree\.integrated': \{[\s\S]*?\r?\n {10}\}\r?\n/)?.[0] ?? '';
  const removedCase = hookSource.match(/case 'worktree\.removed':[\s\S]*?\r?\n {12}break;/)?.[0] ?? '';
  check('VP21 integrada, se cierra la ventana de integrar y se abre la de quitar con lo integrado, sin ventana intermedia ni otro botón de quitar',
    integratedCase.includes('setIntegrate(null);') && integratedCase.includes('integratedRef.current(target.worktreeId, target.branch, message.outcome)') &&
      /useWorktreeTeam\(connection, expectTab, setActiveTerminal, \(worktreeId, branch, outcome\) =>\s*openRemove\(worktreeId, branch, outcome\),?\s*\)/.test(appWeb) &&
      !integrateSource.includes("'worktree.integrate.remove'") && !integrateSource.includes("phase === 'done'"),
    `${integratedCase.length} caracteres`);
  check('VP21 la de quitar sigue siendo la de integrar: su título, lo integrado arriba, "Cerrar" y un solo "Quitar la rama aparte"; y se cierra sola si salió como decía',
    removeSource.includes("t('worktree.integrate.title', { branch: dialog.branch, base: merged.base })") &&
      removeSource.includes('{merged !== null && <MergedLines merged={merged} />}') &&
      removeSource.includes("merged === null ? t('worktree.remove.submit') : t('worktree.integrate.remove')") &&
      removeSource.includes("merged === null ? t('common.cancel') : t('common.close')") && removeSource.includes('removeFateText(plan, merged !== null)') &&
      removedCase.includes('removedAsPlanned(plan, message.outcome, returnTabIds(plan, current.returnChoices).length)) return null;'),
    `${removedCase.length} caracteres`);
}

// ---------------------------------------------------------------------------
// G. Ningún comando de git que escriba fuera de worktrees/git.ts (§6.1)
// ---------------------------------------------------------------------------

{
  const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
  const files = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.ts')) files.push(full);
    }
  };
  await walk(srcDir);
  const relative = (file) => path.relative(srcDir, file).split(path.sep).join('/');
  const sources = new Map(await Promise.all(files.map(async (file) => [relative(file), await readFile(file, 'utf8')])));

  const runsGit = [...sources].filter(([, text]) => /execFile\(\s*'git'/.test(text)).map(([name]) => name).sort();
  check('G1 sólo tres archivos lanzan git', JSON.stringify(runsGit) === JSON.stringify(['git-repo.ts', 'memory-bridge.ts', 'worktrees/git.ts']), runsGit.join(' '));

  const WRITES = /'(commit|push|checkout|switch|reset|rebase|merge|stash|cherry-pick|revert|apply|am|gc|prune|update-ref|update-index|clean|restore|tag|config|rm|mv|add|remove|-D|--force|-f)'/g;
  const leaks = [];
  for (const name of ['git-repo.ts', 'memory-bridge.ts']) {
    for (const match of sources.get(name).matchAll(WRITES)) leaks.push(`${name}: ${match[0]}`);
  }
  check('G2 git-repo.ts y memory-bridge.ts sólo leen', leaks.length === 0, leaks.join(' '));

  const own = sources.get('worktrees/git.ts');
  const ownWrites = [...own.matchAll(WRITES)].map((match) => match[1]).sort();
  check('G3 worktrees/git.ts escribe sólo worktree add, worktree remove, branch -d (o -D) y merge --ff-only',
    JSON.stringify(ownWrites) === JSON.stringify(['-D', 'add', 'add', 'merge', 'remove']) && /\['branch', '-d', branch\]/.test(own) &&
      /\['branch', '-D', branch\]/.test(own) && /\['merge', '--ff-only', target\]/.test(own),
    ownWrites.join(' '));
  check('G4 nunca --force, -f, --no-ff ni --squash', !/'--force'|'-f'|'--no-ff'|'--squash'/.test(own));
  // Con -D git no mira nada (26-12-2026): lo que separa a la app de perder commits es esta comprobación, y va justo antes.
  const deletion = own.match(/export async function deleteBranch\([\s\S]*?\r?\n\}\r?\n/)?.[0] ?? '';
  check('G4b -D sale de un solo lugar, y lo corre sólo quien acaba de mirar que la base tiene la rama entera',
    (own.match(/'-D'/g) ?? []).length === 1 && (own.match(/deleteBranchArgs\(/g) ?? []).length === 2 &&
      /if \(\(await isIntegrated\(mainRoot, branch, base\)\) !== true\) return [^\n]*\n\s*const result = await run\(mainRoot, args, \{ write: true \}\);/.test(deletion),
    `${deletion.length} caracteres`);
  check('G5 los cuatro corren por el camino que escribe, y nada más', (own.match(/write: true/g) ?? []).length === 4);
  const callers = [...sources].filter(([name, text]) => name !== 'worktrees/git.ts' && /\b(addWorktree|removeWorktree|deleteBranch|fastForward)\(/.test(text)).map(([name]) => name);
  check('G6 sólo el servicio los llama', JSON.stringify(callers) === JSON.stringify(['worktrees/service.ts']), callers.join(' '));
  // El rebase de ponerse al día lo hace el agente en su terminal, nunca la app (decisión 2 del hito 49).
  const rebasing = [...sources].filter(([, text]) => /'rebase'|"rebase"/.test(text)).map(([name]) => name);
  check('G7 ningún archivo del servidor arma un rebase', rebasing.length === 0, rebasing.join(' '));
  // La remota de una base se lee como la dejó lo último que esta PC subió o trajo (09-12-2026): la app no se conecta a nadie (§2.4).
  const networked = runsGit.filter((name) => /'(fetch|pull|push|ls-remote)'/.test(sources.get(name) ?? ''));
  check('G8 ningún git de la app se conecta a otra máquina: ni fetch, ni pull, ni push, ni ls-remote', networked.length === 0, networked.join(' '));

  /*
    Hito 54. El registro de pestañas carga node-pty y un chequeo no lo importa:
    que `relocate` cierre la CLI antes de crear la rama (así nada empieza un
    turno en el medio) y la vuelva a abrir después, se mira en su código.
  */
  const relocateBody = sources.get('terminal-registry.ts').match(/async relocate\([\s\S]*?\r?\n {2}\}\r?\n/)?.[0] ?? '';
  const order = ['endSessionForRestart(entry)', 'await prepare()', "this.emit('session'", 'this.wake(terminalId)'].map((needle) => relocateBody.indexOf(needle));
  check('MV14 relocate cierra la CLI, arma la carpeta, muda la pestaña y la vuelve a abrir, en ese orden',
    order.every((at) => at >= 0) && order.every((at, index) => index === 0 || at > (order[index - 1] ?? 0)), order.join(' '));
  const moveCase = sources.get('terminal-socket.ts').match(/case 'worktree\.move': \{[\s\S]*?\r?\n {8}\}\r?\n/)?.[0] ?? '';
  check('MV14 el socket: diferencia moveToWorktree de moveByContinue, cierra la pestaña vieja al continuar y deja el texto en el cuadro sin mandarlo',
    moveCase.includes('capabilities.moveToWorktree') && moveCase.includes('moveByContinue') && moveCase.includes('dropTab(terminalId)') &&
      moveCase.includes("type: 'composer.prefill'") && moveCase.includes("reason: 'requested'") &&
      !/write\(|submit|deliver/i.test(moveCase),
    `${moveCase.length} caracteres`);

  /*
    Hito 62. Con `keepClosed`, relocate muda la pestaña y no abre su CLI: la
    deja dormida, y la abre quien la mudó cuando la carpeta está lista (al
    quitar la rama, con las notas ya de vuelta).
  */
  check('VP20 relocate con keepClosed muda la pestaña y la deja dormida, sin abrir su CLI',
    relocateBody.includes('const keepClosed = moved && options.keepClosed === true;') && /sleeping: true/.test(relocateBody) &&
      relocateBody.includes('if (hadCli && entry.session === null && !keepClosed) {'),
    `${relocateBody.length} caracteres`);
  const removeCase = sources.get('terminal-socket.ts').match(/case 'worktree\.remove': \{[\s\S]*?\r?\n {8}\}\r?\n/)?.[0] ?? '';
  check('VP20 el socket: las marcadas por su id, y el aviso queda en su cuadro, sin mandarse',
    removeCase.includes('terminalIds: message.returnTabs,') && removeCase.includes("type: 'composer.prefill'") && removeCase.includes("reason: 'requested'") &&
      !/write\(|submit|deliver/i.test(removeCase),
    `${removeCase.length} caracteres`);
  check('VP20 vuelven las conversaciones de una CLI con la capacidad de "Rama", y de ninguna otra',
    (sources.get('index.ts') ?? '').includes('movesConversations: (agent) => agents.get(agent)?.adapter.capabilities.moveToWorktree === true,'));
  check('VP21 Hito 69: las CLIs sin moveToWorktree (Antigravity, Pi) continúan en la principal por ↪ si continuesConversations está activo',
    (sources.get('index.ts') ?? '').includes('continuesConversations: true,') &&
    (sources.get('worktrees/service.ts') ?? '').includes('returnByContinue: true') &&
    (sources.get('worktrees/service.ts') ?? '').includes('fromRemovedBranch: { cwd: back.to.folder, branch: record.branch }') &&
    removeCase.includes('await index.refreshWorktrees()') &&
    removeCase.includes('fromRemovedBranch: source.fromRemovedBranch'));
}

for (const child of children) child.kill();
await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
console.log(failures === 0 ? '\nTODO OK' : `\n${failures} FALLO(S)`);
process.exit(failures === 0 ? 0 : 1);
